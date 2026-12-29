import { execFile } from "node:child_process";
import { closeSync, openSync, readSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { platform } from "node:os";
import { promisify } from "node:util";
import {
  DEFAULT_PACE_MS,
  type LiveUsage,
  type RunUsage,
  SCAN_DEADLINE_MS,
  TREND_WINDOW_MS,
  type UsagePoint,
  minSampleGapMs,
  sampleGapMs,
  scheduleAfter,
  trendWindowMs,
} from "./line.ts";

const exec = promisify(execFile);

const READ_CONCURRENCY = 32;
/** How often a scan reads a run's programs again before it gives up placing their ended children's CPU. */
const SETTLE_ROUNDS = 6;
/** How much of the time a rate is measured over may be in doubt. A tenth moves 1.0 processors by the last digit shown. */
const SPAN_DOUBT = 0.1;

/** Per-run readings come from Linux's /proc or a Mac's ps; other systems show requests alone. */
export function readingsSupported(name: string = platform()): boolean {
  return name === "linux" || name === "darwin";
}

/**
 * A running hold and its process group: the group leader's number and birth stamp, as the app saved them. launch is the
 * same for the run's first program, which the app saves once it has seen it.
 */
export type HeldIdentity = { id: string; pid: number; started: string; launch?: { pid: number; started: string } };

/**
 * A program that Infinitary's helper script names as doing a run's work, with its birth stamp, and the programs that
 * have been counted through it: those are the run's only while the name counts.
 */
type Named = { pid: number; started: string; counted: Set<string> };

/** Each run's named program, keyed as trust is; null once its first program turned out to name none. */
export type NamedPrograms = Map<string, Named | null>;

export type ProcRow = {
  pid: number;
  parent?: number;
  group: number;
  started: string;
  /** When the scan read this process's counters, on the scan's own clock. */
  seenAt: number;
  /** When the process was born, in milliseconds on the clock of its pass's bootAt; on a Mac, the latest it can have been. */
  bornMs?: number;
  cpuMs?: number;
  /** All the CPU its ended children had used, which Linux adds when it collects them; absent when it collected none. */
  collectedMs?: number;
  /** The page faults it had, and those its ended children had, which Linux adds with their CPU. */
  faults?: number;
  collectedFaults?: number;
  residentBytes?: number;
  exited?: boolean;
};

/**
 * A scan that accounted for every process. began is on the clock of its rows' seenAt; bootAt is the time since boot
 * the scan read before listing processes, in milliseconds, or null when it could not read it; a Mac says when a process
 * was born by the wall clock, so there both are on that one. moved is each reading that found a run's process in another
 * group than the one before it did; rows can lack the process, or have it back. endedLeftOut: this system never adds an
 * ended process's CPU to its parent's, so what it used after the last pass is in no row.
 */
export type CompletePass = { rows: ProcRow[]; began: number; bootAt: number | null; moved?: ProcRow[]; endedLeftOut?: true };
/** rows is null when the scan could not account for every process. */
export type ProcPass = CompletePass | { rows: null };

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object";

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function asLaunch(value: unknown): HeldIdentity["launch"] {
  if (!isObject(value) || !isPositiveInt(value.pid) || typeof value.started !== "string" || !value.started.trim()) return undefined;
  return { pid: value.pid, started: value.started };
}

/** Extract running holds with their process-group identity. Never exposes PIDs or stamps to panels. */
export function asHeldIdentities(value: unknown): HeldIdentity[] | null {
  if (!Array.isArray(value)) return null;
  const holds: HeldIdentity[] = [];
  const ids = new Set<string>();
  for (const entry of value) {
    if (!isObject(entry)) continue;
    if (entry.state !== "running") continue;
    if (typeof entry.id !== "string" || !entry.id.trim()) continue;
    if (!isPositiveInt(entry.pid)) continue;
    if (typeof entry.started !== "string" || !entry.started.trim()) continue;
    if (ids.has(entry.id)) continue;
    ids.add(entry.id);
    const launch = asLaunch(entry.launch);
    holds.push({ id: entry.id, pid: entry.pid, started: entry.started, ...(launch ? { launch } : {}) });
  }
  return holds;
}

const configCache = new Map<string, Promise<number | undefined>>();

function readConfigNumber(name: "PAGESIZE" | "CLK_TCK"): Promise<number | undefined> {
  let pending = configCache.get(name);
  if (!pending) {
    pending = exec("getconf", [name], { encoding: "utf8", timeout: 1_000 })
      .then(({ stdout }) => {
        const parsed = Number(stdout.trim());
        return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
      })
      .catch(() => undefined)
      .then((value) => {
        if (value === undefined) configCache.delete(name);
        return value;
      });
    configCache.set(name, pending);
  }
  return pending;
}

// Match only fields 3–24 after comm; RSS and the preceding vsize can be absent without losing identity.
const STAT_COUNTERS = /\s*(\S+)\s+(\S+)\s+(\S+)(?:\s+\S+){4}\s+(\S+)\s+(\S+)(?:\s+\S+){2}\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)(?:\s+\S+){4}\s+(\S+)(?:\s+\S+\s+(\S+))?/y;

/**
 * One process from /proc/<pid>/stat, without reading arguments or environment.
 * Its birth stamp is `linux:` and stat's field 22, the same stamp the app saves for a hold's leader.
 * Resident memory is field 24 of the same record, so both describe one process even if its number is reused.
 */
export function parseLinuxProc(
  pid: number,
  stat: string,
  seenAt: number,
  pageSize: number | undefined,
  ticks: number | undefined,
): ProcRow | undefined {
  const end = stat.lastIndexOf(")");
  if (end < 0) return undefined;
  STAT_COUNTERS.lastIndex = end + 1;
  const fields = STAT_COUNTERS.exec(stat);
  if (!fields) return undefined;
  const state = fields[1];
  const parent = Number(fields[2]);
  const group = Number(fields[3]);
  const [faults, childFaults, user, system, childUser, childSystem] = fields.slice(4, 10).map(Number);
  const born = fields[10];
  const residentPages = Number(fields[11]);
  if (!Number.isSafeInteger(group) || group < 0 || !born || !/^\d+$/.test(born)) return undefined;

  const hasTicks = ticks !== undefined && Number.isFinite(ticks) && ticks > 0;
  const counted = hasTicks && [faults, childFaults, user, system, childUser, childSystem].every((n) => Number.isSafeInteger(n) && n >= 0);
  const bornMs = hasTicks ? (Number(born) * 1000) / ticks : undefined;

  const residentBytes = pageSize !== undefined && Number.isSafeInteger(residentPages) && residentPages >= 0
    ? residentPages * pageSize
    : undefined;

  const row: ProcRow = { pid, group, started: `linux:${born}`, seenAt };
  if (Number.isSafeInteger(parent) && parent > 0) row.parent = parent;
  if (bornMs !== undefined) row.bornMs = bornMs;
  if (counted) {
    row.cpuMs = ((user + system) * 1000) / ticks;
    if (childUser + childSystem > 0) row.collectedMs = ((childUser + childSystem) * 1000) / ticks;
    row.faults = faults;
    if (childFaults > 0) row.collectedFaults = childFaults;
  }
  if (residentBytes !== undefined) row.residentBytes = residentBytes;
  if (state.includes("Z") || state.includes("X")) row.exited = true;
  return row;
}

function isVanishedError(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === "ENOENT" || code === "ESRCH";
}

export type ProcSource = {
  list: () => Promise<string[]>;
  read: (path: string) => Promise<string>;
  clock: () => number;
};

// One buffer serves every read: nothing may await between filling it and decoding it.
const procBytes = Buffer.alloc(64 * 1024);

/**
 * Reads on the calling thread: an fs/promises read per process costs several times the processor time in Electron. A
 * read that never answers therefore holds the panel's process, past what SCAN_DEADLINE_MS can end.
 */
export const liveProc: ProcSource = {
  list: async () => readdirSync("/proc"),
  read: async (path) => {
    const file = openSync(path, "r");
    try {
      // One read returns a /proc record whole. One that fills the buffer may go on, so none of it is used.
      const length = readSync(file, procBytes);
      if (length === procBytes.length) throw new Error(`${path} is too long to read`);
      return procBytes.toString("utf8", 0, length);
    } finally {
      closeSync(file);
    }
  },
  clock: () => performance.now(),
};

/**
 * The program a command line names as doing a run's work: only `/bin/sh <path>/heavy-run-hold.sh <number>`, which is
 * how Infinitary's helper keeps a place for work done outside it. Init is never that program.
 */
export function namedByHelper(cmdline: string): number | undefined {
  const [shell, script, number, end, ...rest] = cmdline.split("\0");
  if (shell !== "/bin/sh" || !/(^|\/)heavy-run-hold\.sh$/.test(script ?? "") || !/^[1-9]\d*$/.test(number ?? "")) return undefined;
  // Every argument ends in a NUL, so one empty string follows the last.
  if (end !== "" || rest.length > 0) return undefined;
  const pid = Number(number);
  return Number.isSafeInteger(pid) && pid > 1 ? pid : undefined;
}

/**
 * Looks once at each run's first program, and reads its command line only when that program is `sh`. Only the number
 * the helper's line holds is kept, with the birth stamp of the program that had it then.
 */
async function lookUpNamed(holds: HeldIdentity[], named: NamedPrograms, read: ProcSource["read"]): Promise<void> {
  const identity = async (pid: number) => {
    const stat = await read(`/proc/${pid}/stat`);
    const row = parseLinuxProc(pid, stat, 0, undefined, undefined);
    return row && { name: stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")")), started: row.started };
  };
  await Promise.all(holds.map(async (held) => {
    const key = holdKey(held);
    if (!held.launch || named.has(key)) return;
    try {
      const first = await identity(held.launch.pid);
      // Another program may have the number now, whose command line is none of this run's.
      if (first?.started !== held.launch.started) return;
      // Set before the line is read, so a read that fails is not repeated.
      named.set(key, null);
      if (first.name !== "sh") return;
      const pid = namedByHelper(await read(`/proc/${held.launch.pid}/cmdline`));
      const program = pid === undefined ? undefined : await identity(pid);
      if (pid !== undefined && program) named.set(key, { pid, started: program.started, counted: new Set() });
    } catch {
      // A program that ended or cannot be read names none, and the run reads as its group alone.
    }
  }));
}

/** A scan's programs that belong to runs, in lists that are each read as at one moment. */
export type RunPrograms = (rows: ProcRow[]) => Iterable<ProcRow[]>;

/**
 * `runPrograms` names the programs whose CPU the caller counts by run; without it, a program that ended while the scan
 * read its parent can be in both their counters.
 */
export async function readLinuxProcPass(source: ProcSource = liveProc, runPrograms: RunPrograms = () => []): Promise<ProcPass> {
  const began = source.clock();
  const late = () => source.clock() - began > SCAN_DEADLINE_MS;
  const [pageSize, ticks] = await Promise.all([
    readConfigNumber("PAGESIZE"),
    readConfigNumber("CLK_TCK"),
  ]);
  if (late()) return { rows: null };

  let bootAt: number | null = null;
  try {
    const uptimeSec = Number((await source.read("/proc/uptime")).trim().split(/\s+/)[0]);
    if (Number.isFinite(uptimeSec) && uptimeSec >= 0) bootAt = uptimeSec * 1000;
  } catch {
    bootAt = null;
  }
  if (late()) return { rows: null };

  let names: string[];
  try {
    names = await source.list();
  } catch {
    return { rows: null };
  }

  // Null when a process that is there cannot be read: it could belong to any held group, so no group's sum is complete.
  const readRows = async (pids: number[]): Promise<ProcRow[] | null> => {
    const rows: ProcRow[] = [];
    let index = 0;
    let incomplete = false;
    const worker = async () => {
      while (index < pids.length && !incomplete) {
        if (late()) {
          incomplete = true;
          return;
        }
        const pid = pids[index++];
        let stat: string;
        try {
          stat = await source.read(`/proc/${pid}/stat`);
        } catch (error) {
          if (!isVanishedError(error)) incomplete = true;
          continue;
        }
        const row = parseLinuxProc(pid, stat, source.clock(), pageSize, ticks);
        if (row) rows.push(row);
        else incomplete = true;
      }
    };
    // Every read finishes before the rows return, so the next read never overlaps these.
    await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, pids.length) }, worker));
    return incomplete || late() ? null : rows;
  };

  const rows = await readRows(names.filter((name) => /^[0-9]+$/.test(name)).map(Number));
  if (!rows) return { rows: null };
  const runs = [...runPrograms(rows)];
  const inRuns = new Set(runs.flat());
  const { settled, moved } = await settle(runs, readRows);
  return { rows: [...rows.filter((row) => !inRuns.has(row)), ...settled], began, bootAt, moved };
}

/** A Mac's CPU time is minutes, however many, then seconds to a hundredth. */
const MAC_ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+):(\d+\.\d+)\s+(\d+)\s+(\S+)\s+(\S.*?)\s*$/;
/** ps names the second a process was born in, so it was born up to this much later. */
const MAC_BIRTH_WITHIN_MS = 999;

/** Its birth stamp is ps's own words for it, the same stamp the app saves for a hold's leader on a Mac. */
function parseMacProc(line: string, seenAt: number): ProcRow | undefined {
  const fields = MAC_ROW.exec(line);
  if (!fields) return undefined;
  const [pid, parent, group, minutes, seconds, residentKb] = fields.slice(1, 7).map(Number);
  const [state, started] = fields.slice(7);
  const bornMs = Date.parse(started);
  return {
    pid, group, started, seenAt,
    cpuMs: Math.round((minutes * 60 + seconds) * 1000),
    residentBytes: residentKb * 1024,
    ...(parent > 0 ? { parent } : {}),
    ...(Number.isFinite(bornMs) ? { bornMs: bornMs + MAC_BIRTH_WITHIN_MS } : {}),
    ...(state.includes("Z") ? { exited: true } : {}),
  };
}

export type MacSource = { table: () => Promise<string>; clock: () => number; wall: () => number };

const liveMac: MacSource = {
  // Numbers, times and states alone: never the columns that hold a command, its arguments or its environment.
  table: async () => (await exec("/bin/ps", ["-axo", "pid=,ppid=,pgid=,time=,rss=,stat=,lstart="], {
    env: { ...process.env, LC_ALL: "C" }, encoding: "utf8", timeout: SCAN_DEADLINE_MS, maxBuffer: 16 * 1024 * 1024,
  })).stdout,
  clock: () => performance.now(),
  wall: Date.now,
};

/** ps reads the whole table at nearly one moment, so unlike a scan of /proc its rows need no second reading. */
export async function readMacProcPass(source: MacSource = liveMac): Promise<ProcPass> {
  const began = source.clock();
  const bootAt = source.wall();
  let table: string;
  try {
    table = await source.table();
  } catch {
    return { rows: null };
  }
  const seenAt = source.clock();
  const rows: ProcRow[] = [];
  for (const line of table.split("\n")) {
    if (!line.trim()) continue;
    const row = parseMacProc(line, seenAt);
    // It could belong to any run, so no run's sum would be complete without it.
    if (!row) return { rows: null };
    rows.push(row);
  }
  return rows.length ? { rows, began, bootAt, endedLeftOut: true } : { rows: null };
}

/**
 * Each run's programs as they were at one moment. A scan reads them one after another, so a program can end between
 * its own reading and its parent's, which then holds the same CPU again. They are read until a second reading finds
 * that none has ended or changed group and no CPU went to a parent since the first, which is then the reading kept.
 * Only the page faults that went to a parent are kept from the second: they can be of an idle program that ended after
 * its parent was read and before the scan reached it, and show that it was collected. A run that never settles loses
 * its CPU counters, so neither this pass nor the next counts from them. The runs still open are read together, so a
 * scan never has more than READ_CONCURRENCY files open.
 */
async function settle(runs: ProcRow[][], readRows: (pids: number[]) => Promise<ProcRow[] | null>): Promise<{ settled: ProcRow[]; moved: ProcRow[] }> {
  const settled: ProcRow[] = [];
  const moved: ProcRow[] = [];
  let open = runs;
  for (let round = 0; round < SETTLE_ROUNDS && open.length > 0; round++) {
    const again = await readRows(open.flat().map((row) => row.pid));
    if (!again) continue;
    const byPid = byNumber(again);
    const moving: ProcRow[][] = [];
    for (const programs of open) {
      const next: ProcRow[] = [];
      let changed = false;
      for (const row of programs) {
        const later = byPid.get(row.pid);
        const still = later?.started === row.started;
        if (still) next.push(later);
        if (still && later.group !== row.group) moved.push(later);
        if (!still || later.collectedMs !== row.collectedMs || later.group !== row.group) changed = true;
      }
      if (changed) moving.push(next);
      else settled.push(...programs.map((row, n) => ({ ...row, collectedFaults: next[n].collectedFaults })));
    }
    open = moving;
  }
  settled.push(...open.flat().map(({ cpuMs: _own, collectedMs: _collected, ...row }) => row));
  return { settled, moved };
}

/** All the CPU a process had used when it was read, its collected children's included: what its parent takes on. */
const totalMs = (row: ProcRow) => (row.cpuMs ?? NaN) + (row.collectedMs ?? 0);

/**
 * Born no earlier than the given pass read its bootAt, so that pass may not have seen it. Both times are on one clock,
 * from boot on Linux and the wall clock on a Mac, so every pass places a birth at the same moment, and the pass that
 * keeps a young process's row and the next pass, which counts a process missing from those rows as newborn, decide alike.
 */
function bornSince(row: ProcRow, pass: CompletePass): boolean {
  return row.bornMs !== undefined && pass.bootAt !== null && row.bornMs >= pass.bootAt;
}

/**
 * What the sampler last counted for each hold, keyed by hold, leader and birth stamp: its programs' `pid:started`,
 * or false once the leader's number belongs to another program.
 */
export type GroupTrust = Map<string, Set<string> | false>;

const holdKey = (held: HeldIdentity) => `${held.id}:${held.pid}:${held.started}`;
const memberKey = (row: ProcRow) => `${row.pid}:${row.started}`;
const byNumber = (rows: ProcRow[]) => new Map(rows.map((row) => [row.pid, row]));

/** A program's parent in the same scan. A parent is never the younger one: that is another program with its number. */
function parentOf(row: ProcRow, byPid: Map<number, ProcRow>): ProcRow | undefined {
  const parent = row.parent === undefined ? undefined : byPid.get(row.parent);
  return parent?.bornMs !== undefined && row.bornMs !== undefined && parent.bornMs > row.bornMs ? undefined : parent;
}

const leads = (row: ProcRow, held: HeldIdentity) => row.pid === held.pid && row.group === held.pid && row.started === held.started;

/** Whether a program was counted only through a name that no longer counts, so its run does not keep it. */
function droppedWithName(key: string, held: HeldIdentity, named: NamedPrograms, lapsed: Set<HeldIdentity>): boolean {
  return lapsed.has(held) && !!named.get(holdKey(held))?.counted.has(key);
}

/** The run the last pass counted each program for. */
function lastRuns(holds: HeldIdentity[], trust: GroupTrust, named: NamedPrograms, lapsed: Set<HeldIdentity>): Map<string, HeldIdentity> {
  const last = new Map<string, HeldIdentity>();
  for (const held of holds) {
    for (const key of trust.get(holdKey(held)) || []) if (!droppedWithName(key, held, named, lapsed)) last.set(key, held);
  }
  return last;
}

/** Whether `above` started `below`, or started a program that did, as these rows show. */
function isAbove(above: ProcRow, below: ProcRow, byPid: Map<number, ProcRow>): boolean {
  const passed = new Set<ProcRow>();
  for (let at = parentOf(below, byPid); at && !passed.has(at); at = parentOf(at, byPid)) {
    if (at === above) return true;
    passed.add(at);
  }
  return false;
}

/**
 * The named programs that count for their run now, each while it is still the one that had the number and is above the
 * run's first program. One that two runs name counts for neither, as nothing says which of them its work is. A run whose
 * named program does not count is lapsed.
 */
function namedRoots(holds: HeldIdentity[], byPid: Map<number, ProcRow>, groups: Map<number, HeldIdentity>, named: NamedPrograms) {
  const claimed = new Map<ProcRow, HeldIdentity | null>();
  const lapsed = new Set<HeldIdentity>();
  for (const held of holds) {
    const program = named.get(holdKey(held));
    if (!program) continue;
    lapsed.add(held);
    const row = byPid.get(program.pid);
    const first = held.launch && byPid.get(held.launch.pid);
    if (groups.get(held.pid) !== held || row?.started !== program.started) continue;
    if (first?.started !== held.launch?.started || first?.group !== held.pid || !isAbove(row, first, byPid)) continue;
    claimed.set(row, claimed.has(row) ? null : held);
  }
  const roots = new Map<ProcRow, HeldIdentity>();
  for (const [row, held] of claimed) {
    if (!held) continue;
    roots.set(row, held);
    lapsed.delete(held);
  }
  return { roots, lapsed };
}

/** Each run by its process group's number, but for a run whose leader's number belongs to another program now. */
function heldGroups(holds: HeldIdentity[], byPid: Map<number, ProcRow>, trust: GroupTrust): Map<number, HeldIdentity> {
  const groups = new Map<number, HeldIdentity>();
  for (const held of holds) {
    const leader = byPid.get(held.pid);
    if (trust.get(holdKey(held)) === false || (leader && !leads(leader, held)) || groups.has(held.pid)) continue;
    groups.set(held.pid, held);
  }
  return groups;
}

/**
 * The one run each program counts for: the run whose process group it is in, else the run that names it, else its
 * parent's, so nothing below another run's program is counted twice. A sandbox, `timeout` or `setsid` works in a group of its own, and only its
 * parent says whose it is. One whose parent ended has a new parent outside the run, and stays with the run it was last
 * seen in. One whose parent ended before a scan read them both belongs to no run: the parent's number alone does not
 * say which program had it, as Linux gives numbers out again.
 */
function programsByRun(holds: HeldIdentity[], rows: ProcRow[], trust: GroupTrust, named: NamedPrograms, found: Map<ProcRow, HeldIdentity> = new Map()): Map<ProcRow, HeldIdentity> {
  const byPid = byNumber(rows);
  const groups = heldGroups(holds, byPid, trust);
  const { roots, lapsed } = namedRoots(holds, byPid, groups, named);
  const last = lastRuns(holds, trust, named, lapsed);
  for (const [row, held] of found) if (!droppedWithName(memberKey(row), held, named, lapsed)) last.set(memberKey(row), held);

  const runs = new Map<ProcRow, HeldIdentity | undefined>();
  const byName = new Set<ProcRow>();
  for (const row of rows) {
    const below: ProcRow[] = [];
    let at: ProcRow | undefined = row;
    while (at && !runs.has(at)) {
      // Set before its parent is looked at, so numbers reused during the scan cannot make this loop.
      runs.set(at, groups.get(at.group));
      below.push(at);
      at = groups.has(at.group) ? undefined : parentOf(at, byPid);
    }
    let held = at && runs.get(at);
    let throughName = !!at && byName.has(at);
    for (const program of below.reverse()) {
      const group = groups.get(program.group);
      const root = roots.get(program);
      const starter = held;
      held = group ?? root ?? starter ?? last.get(memberKey(program));
      const counted = held && named.get(holdKey(held))?.counted;
      // A group says whose a program is by itself, and a starter of the same run passes on the way it was counted.
      throughName = !group && (starter && starter === held ? throughName : !!root || !!counted?.has(memberKey(program)));
      if (throughName) {
        byName.add(program);
        counted?.add(memberKey(program));
      } else counted?.delete(memberKey(program));
      runs.set(program, held);
    }
  }
  const owned = new Map<ProcRow, HeldIdentity>();
  for (const [row, held] of runs) if (held) owned.set(row, held);
  return owned;
}

/**
 * The programs that were in their run from birth, as far as these readings show: each run's leader, and those read
 * under a parent in the same run. Another that is in the run's group may have worked elsewhere before it joined. One
 * that moved between the readings can be here for its first run alone, but then both runs are in `Ended.lost`.
 */
function bornInRun(...readings: Map<ProcRow, HeldIdentity>[]): Set<string> {
  const born = new Set<string>();
  for (const runs of readings) {
    const byPid = byNumber([...runs.keys()]);
    for (const [row, held] of runs) {
      const parent = parentOf(row, byPid);
      if (leads(row, held) || (parent && runs.get(parent) === held)) born.add(memberKey(row));
    }
  }
  return born;
}

function groupRows<T>(owners: Map<ProcRow, T>): Map<T, ProcRow[]> {
  const out = new Map<T, ProcRow[]>();
  for (const [row, owner] of owners) {
    const list = out.get(owner);
    if (list) list.push(row);
    else out.set(owner, [row]);
  }
  return out;
}

type Collected = {
  /**
   * All the CPU they had used when the last pass read them, in ms. NaN when one was not this run's then: how much it
   * used before it joined is unknown.
   */
  beforeMs: number;
  /**
   * All the CPU and page faults they had when they were last read, which is the least their collector gains from them.
   * One that collected another before that reading holds the other's already, which then counts once.
   */
  leastMs: number;
  leastFaults: number;
  /** The first and the last of the moments the last pass read them at; Infinity and -Infinity when it read none. */
  firstReadAt: number;
  lastReadAt: number;
};

type Ended = {
  /** What each program should have collected from its run's ended programs. */
  collected: Map<ProcRow, Collected>;
  /** Programs whose collected CPU may include another run's, whose last use nobody read. */
  mixed: Set<ProcRow>;
  /**
   * Runs with a program that ended where none of the run's others could collect it, so its last use is unknown, and
   * both runs of one that moved, as what it used before and after is one figure.
   */
  lost: Set<HeldIdentity>;
};

/**
 * Where the CPU went of each program that ended, or moved to another run, since the last pass or during this scan. The
 * parent an ended one was last read under collects it, or, when that one ended too, may have left it to any parent
 * further up.
 */
function endedSince(
  holds: HeldIdentity[],
  prevPass: CompletePass,
  { rows, moved = [], endedLeftOut }: CompletePass,
  runs: Map<ProcRow, HeldIdentity>,
  trust: GroupTrust,
  named: NamedPrograms,
  found: Map<ProcRow, HeldIdentity>,
): Ended {
  const ended: Ended = { collected: new Map(), mixed: new Set(), lost: new Set() };
  const byPid = byNumber(rows);
  const now = (row: ProcRow) => {
    const same = byPid.get(row.pid);
    return same?.started === row.started ? same : undefined;
  };
  const groups = heldGroups(holds, byPid, trust);
  const last = lastRuns(holds, trust, named, namedRoots(holds, byPid, groups, named).lapsed);
  const prev = new Map(prevPass.rows.map((row) => [memberKey(row), row]));
  const read = [...prevPass.rows, ...found.keys()];
  const readByPid = byNumber(read);
  const collectors = new Map<ProcRow, ProcRow>();
  for (const row of new Map(read.map((each) => [memberKey(each), each])).values()) {
    const current = now(row);
    const before = prev.get(memberKey(row));
    const parent = parentOf(row, readByPid);
    const seen = found.get(row);
    // A run that began since the last pass owns what its group's programs used since then, whoever they counted for. A
    // program no pass read was in its parent's run first, unless it leads one, which it does from its first moment.
    const was = before
      ? groups.get(before.group) ?? last.get(memberKey(row))
      : seen && !leads(row, seen) && parent ? found.get(parent) : undefined;
    const between = moved.filter((each) => memberKey(each) === memberKey(row)).map((each) => groups.get(each.group));
    const owners = new Set([was, seen, ...between, current && runs.get(current)].filter((held) => held !== undefined));
    if (owners.size > 1) for (const held of owners) ended.lost.add(held);
    if (current || endedLeftOut) continue;
    // Undefined for a program of a run that is over, whose parent may be another run's.
    const held = seen ?? was;
    let collector: ProcRow | undefined;
    const passed = new Set<ProcRow>();
    for (let at = parent; at && !passed.has(at); at = parentOf(at, readByPid)) {
      passed.add(at);
      const still = now(at);
      if (still && held && runs.get(still) === held) collector ??= still;
      else if (still) ended.mixed.add(still);
      if (still && at === parent) break;
    }
    if (held && collector) {
      collectors.set(row, collector);
      const sum = ended.collected.get(collector)
        ?? { beforeMs: 0, leastMs: 0, leastFaults: 0, firstReadAt: Infinity, lastReadAt: -Infinity };
      if (before) {
        sum.beforeMs += wasCounted(before, held, trust) ? totalMs(before) : NaN;
        sum.firstReadAt = Math.min(sum.firstReadAt, before.seenAt);
        sum.lastReadAt = Math.max(sum.lastReadAt, before.seenAt);
      }
      ended.collected.set(collector, sum);
    } else if (held && !before?.exited) ended.lost.add(held);
  }

  // Each program under its parent when that one ended too, and else under its collector.
  const below = groupRows(new Map([...collectors].map(([row, collector]) => {
    const parent = parentOf(row, readByPid);
    return [row, parent && collectors.get(parent) === collector ? parent : collector];
  })));
  const leastFrom = (under: ProcRow) => {
    const least = { ms: 0, faults: 0 };
    for (const row of below.get(under) ?? []) {
      const before = prev.get(memberKey(row));
      const own = leastFrom(row);
      least.ms += (row.cpuMs ?? NaN) + Math.max(row.collectedMs ?? 0, (before?.collectedMs ?? 0) + own.ms);
      // A program read before it first ran has no page faults yet, and has one by the time it ends.
      least.faults += Math.max(1, (row.faults ?? 0) + Math.max(row.collectedFaults ?? 0, (before?.collectedFaults ?? 0) + own.faults));
    }
    return least;
  };
  for (const [collector, sum] of ended.collected) {
    const least = leastFrom(collector);
    sum.leastMs = least.ms;
    sum.leastFaults = least.faults;
  }
  return ended;
}

/**
 * The programs a scan has to read as at one moment: each run's by themselves, so one that keeps starting programs
 * holds up no other, or together with those of a run that has the parent of one, which can collect its CPU.
 */
function programsToSettle(runs: Map<ProcRow, HeldIdentity>): Iterable<ProcRow[]> {
  const byPid = byNumber([...runs.keys()]);
  const lists = groupRows(runs);
  for (const [row, held] of runs) {
    const parent = parentOf(row, byPid);
    const own = lists.get(held)!;
    const joined = parent && lists.get(runs.get(parent)!)!;
    if (!joined || joined === own) continue;
    joined.push(...own);
    for (const [run, list] of lists) if (list === own) lists.set(run, joined);
  }
  return new Set(lists.values());
}

/** Whether the last pass counted this process for this run. */
function wasCounted(row: ProcRow, held: HeldIdentity, trust: GroupTrust): boolean {
  const known = trust.get(holdKey(held));
  return row.group === held.pid || (!!known && known.has(memberKey(row)));
}

export type ComputeUsageInput = {
  holds: HeldIdentity[];
  pass: ProcPass;
  prevPass: CompletePass | null;
  at: number;
  trust: GroupTrust;
  /** The programs Infinitary's helper names for runs; none are counted through a name when absent. */
  named?: NamedPrograms;
  /** The run of each program in the scan's first reading; its later readings can find that program's parent gone. */
  found?: Map<ProcRow, HeldIdentity>;
  maxGapMs?: number;
};

export function computeGroupUsage({ holds, pass, prevPass, at, trust, named = new Map(), found = new Map(), maxGapMs = sampleGapMs(DEFAULT_PACE_MS) }: ComputeUsageInput): Record<string, RunUsage> {
  const out: Record<string, RunUsage> = {};
  const none = (): RunUsage => ({ cpu: null, windowMs: null, memoryBytes: null, at });
  if (!pass.rows) {
    for (const held of holds) out[held.id] = none();
    return out;
  }

  const byPid = byNumber(pass.rows);
  const runs = programsByRun(holds, pass.rows, trust, named, found);
  const programs = groupRows(runs);
  const prevByPid = byNumber(prevPass?.rows ?? []);
  const ended = prevPass && endedSince(holds, prevPass, pass, runs, trust, named, found);
  const born = bornInRun(found, runs);

  for (const held of holds) {
    const key = holdKey(held);
    const known = trust.get(key);
    if (known === false) {
      out[held.id] = none();
      continue;
    }

    // A leader in a different group, even an exited one, can disprove the hold's identity.
    const leader = byPid.get(held.pid);
    if (leader && !leads(leader, held)) {
      trust.set(key, false);
      out[held.id] = none();
      continue;
    }

    const mine = programs.get(held) ?? [];
    const living = mine.filter((row) => !row.exited);
    // Without its leader, the group is still this hold's only if a member the last pass verified is in it now.
    const verified = !!leader || (!!known && living.some((row) => row.group === held.pid && known.has(memberKey(row))));
    if (!verified) {
      out[held.id] = none();
      continue;
    }
    if (living.length === 0) {
      trust.set(key, new Set(mine.map(memberKey)));
      out[held.id] = none();
      continue;
    }

    let memoryBytes: number | null = 0;
    for (const row of living) {
      if (row.residentBytes === undefined) {
        memoryBytes = null;
        break;
      }
      memoryBytes += row.residentBytes;
    }

    // Each process's rate is its counters' change over the time between the two reads of them, which a scan makes
    // at different moments; the run's CPU is the sum of those rates and its window the longest of those spans.
    let cpu: number | null = null;
    let windowMs = 0;
    if (prevPass && ended) {
      let rate = 0;
      let cpuValid = !ended.lost.has(held);
      const add = (usedMs: number, spanMs: number) => {
        if (!(spanMs > 0 && spanMs <= maxGapMs)) cpuValid = false;
        rate += usedMs / spanMs;
        windowMs = Math.max(windowMs, spanMs);
      };
      for (const row of mine) {
        // A Mac's ps no longer has the CPU of a program that ended, and reads it as none.
        if (row.exited && pass.endedLeftOut) continue;
        if (row.cpuMs === undefined) {
          cpuValid = false;
          break;
        }
        const prev = prevByPid.get(row.pid);
        let collectedMs = row.collectedMs ?? 0;
        let collectedFaults = row.collectedFaults ?? 0;
        if (prev && prev.started === row.started) {
          // Time a process spent before it joined this run is not this run's, however young the process is.
          if (!wasCounted(prev, held, trust) || prev.cpuMs === undefined || row.cpuMs < prev.cpuMs) {
            cpuValid = false;
            break;
          }
          add(row.cpuMs - prev.cpuMs, row.seenAt - prev.seenAt);
          collectedMs -= prev.collectedMs ?? 0;
          collectedFaults -= prev.collectedFaults ?? 0;
        } else if (bornSince(row, prevPass) && born.has(memberKey(row))) {
          // Its counters were zero when the last pass began, before it was born.
          add(row.cpuMs, row.seenAt - prevPass.began);
        } else {
          cpuValid = false;
          break;
        }
        // Programs that ended since the last pass left their CPU with the parent that collected them, from which what
        // they had used by then is taken out. Linux adds an ended program's counters whole, so a parent that gained
        // less than they last showed did not collect them all, and what the rest used last is unknown. Their page
        // faults tell that also of a program with no CPU to show, as every program that ran has some.
        const from = ended.collected.get(row);
        const missing = from
          ? !(collectedMs >= Math.max(from.beforeMs, from.leastMs) && collectedFaults >= from.leastFaults)
          : !(collectedMs >= 0);
        if (missing || (collectedMs > 0 && ended.mixed.has(row))) {
          cpuValid = false;
          break;
        }
        const newMs = collectedMs - (from?.beforeMs ?? 0);
        if (newMs > 0) {
          // It was used since they were last read, or, by those no pass read, since the last pass began. A slow pass
          // sets the two far apart, and nothing tells which of them used it.
          const known = from !== undefined && from.lastReadAt >= prevPass.began;
          if (known && row.seenAt - from.lastReadAt < (1 - SPAN_DOUBT) * (row.seenAt - prevPass.began)) {
            cpuValid = false;
            break;
          }
          add(newMs, row.seenAt - (known ? from.firstReadAt : prevPass.began));
        }
      }
      if (cpuValid) cpu = Math.round(rate * 100) / 100;
    }

    trust.set(key, new Set(mine.map(memberKey)));
    out[held.id] = { cpu, windowMs: cpu === null ? null : Math.round(windowMs), memoryBytes, at };
  }

  return out;
}

export function trimTrendHistory(points: UsagePoint[], now: number, windowMs: number = TREND_WINDOW_MS): UsagePoint[] {
  return points.filter((point) => point.at <= now && now - point.at <= windowMs);
}

export type SamplerDeps = {
  platform?: () => string;
  now?: () => number;
  readHolds: () => Promise<HeldIdentity[]>;
  readProcPass?: (runPrograms: RunPrograms) => Promise<ProcPass>;
  /** How one record of /proc is read to find the program a run's helper names. */
  readProc?: ProcSource["read"];
  intervalMs?: number;
  /** The longest time one CPU figure may cover, for a caller that does not ask on a steady beat; else sampleGapMs of the interval. */
  maxGapMs?: number;
};

type SamplerState = {
  /** The processes counted for runs, held groups' and those born during the pass, from the last complete pass. */
  prevPass: CompletePass | null;
  /** The last reading and when the scan that made it began. */
  last: { snapshot: LiveUsage; startedAt: number } | null;
  inFlight: Promise<LiveUsage> | null;
  history: Map<string, UsagePoint[]>;
  trust: GroupTrust;
};

const freshState = (): SamplerState => ({ prevPass: null, last: null, inFlight: null, history: new Map(), trust: new Map() });

/**
 * Adds a point to a run's trend and keeps only the trend window that ends at `at`. It replaces a point of the same
 * moment, as when two surfaces ask within one millisecond while a read is stalled: a trend holds one point per moment.
 */
function keepPoint(state: SamplerState, id: string, point: UsagePoint, at: number, windowMs: number): UsagePoint[] {
  const earlier = (state.history.get(id) ?? []).filter((kept) => kept.at !== point.at);
  const kept = trimTrendHistory([...earlier, point], at, windowMs);
  state.history.set(id, kept);
  return kept;
}

function clearReadings(state: SamplerState) {
  state.prevPass = null;
  state.history.clear();
  state.trust.clear();
}

export function createUsageSampler(deps: SamplerDeps) {
  const getPlatform = deps.platform ?? platform;
  const now = deps.now ?? Date.now;
  const readPass = deps.readProcPass
    ?? ((runPrograms: RunPrograms) => getPlatform() === "darwin" ? readMacProcPass() : readLinuxProcPass(liveProc, runPrograms));

  // Forgetting replaces the whole state, so a scan that finishes afterwards writes only to the state it began with.
  let state = freshState();
  let helperRuns = false;
  // Outlives the forgetting of readings, so a run's command line is read once however long no surface asks.
  let named: NamedPrograms = new Map();
  let intervalMs = deps.intervalMs ?? DEFAULT_PACE_MS;
  let stopForget: (() => void) | undefined;

  const armForget = () => {
    stopForget?.();
    stopForget = scheduleAfter(() => {
      stopForget = undefined;
      // Emptied as well as replaced, so nothing still holding the old state keeps its readings past the window.
      clearReadings(state);
      state.last = null;
      state = freshState();
    }, trendWindowMs(intervalMs), { unref: true });
  };

  /**
   * A stage that answers `unread` once SCAN_DEADLINE_MS passes, and while an earlier call's work is still pending:
   * one stalled past its deadline still holds its reads, so no request waits on it or starts more beside it.
   */
  function bounded<T, A extends unknown[]>(stage: (...args: A) => Promise<T>, unread: T): (...args: A) => Promise<T> {
    let pending: Promise<T> | null = null;
    return async (...args) => {
      if (pending) return unread;
      const work = stage(...args);
      pending = work;
      const settled = () => {
        if (pending === work) pending = null;
      };
      work.then(settled, settled);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(unread), SCAN_DEADLINE_MS);
        timer.unref?.();
      });
      try {
        return await Promise.race([work, late]);
      } finally {
        clearTimeout(timer);
      }
    };
  }
  const boundedHolds = bounded<HeldIdentity[] | null, []>(deps.readHolds, null);
  const boundedPass = bounded<ProcPass, [RunPrograms]>(readPass, { rows: null });
  const boundedNamed = bounded<void, [HeldIdentity[], NamedPrograms]>(
    // Not liveProc.read: a command line can wait on its program's memory, and only a read off this thread can be given up.
    (holds, named) => lookUpNamed(holds, named, deps.readProc ?? ((path) => readFile(path, "utf8"))),
    undefined,
  );

  async function runSample(s: SamplerState, sampleIntervalMs: number): Promise<LiveUsage> {
    const startedAt = now();
    const windowMs = trendWindowMs(sampleIntervalMs);
    const finish = (reading: LiveUsage) => {
      // Set by the system and not by the pass, so a failed read never takes the words about it out of open details.
      const snapshot: LiveUsage = getPlatform() === "darwin" ? { ...reading, endedLeftOut: true } : reading;
      s.last = { snapshot, startedAt };
      return snapshot;
    };
    if (!readingsSupported(getPlatform())) {
      clearReadings(s);
      return finish({ at: startedAt, supported: false, runs: {}, history: {} });
    }

    const holds = await boundedHolds();
    if (holds === null) {
      // Without the running holds no run can be named or measured. Each kept trend marks the missed sample and the
      // next reading starts a new CPU baseline, so no line or CPU figure joins the readings on either side of it.
      const at = now();
      s.prevPass = null;
      for (const id of [...s.history.keys()]) keepPoint(s, id, { at, cpu: null, memoryBytes: null }, at, windowMs);
      return finish({ at, supported: true, runs: {}, history: {} });
    }
    if (holds.length === 0) {
      clearReadings(s);
      named.clear();
      return finish({ at: startedAt, supported: true, runs: {}, history: {} });
    }

    // A change of the option replaces this map, so a scan already running finishes with the one it began with.
    const names = named;
    if (helperRuns && getPlatform() === "linux") await boundedNamed(holds, names);
    let found = new Map<ProcRow, HeldIdentity>();
    const pass = await boundedPass((rows) => {
      found = programsByRun(holds, rows, s.trust, names);
      return programsToSettle(found);
    });
    const sampledAt = now();
    const activeIds = new Set(holds.map((h) => h.id));
    for (const id of [...s.history.keys()]) {
      if (!activeIds.has(id)) s.history.delete(id);
    }
    const activeKeys = new Set(holds.map(holdKey));
    for (const kept of [s.trust, names]) {
      for (const key of [...kept.keys()]) if (!activeKeys.has(key)) kept.delete(key);
    }

    const runs = computeGroupUsage({
      holds, pass, prevPass: s.prevPass, at: sampledAt, trust: s.trust, named: names, found, maxGapMs: deps.maxGapMs ?? sampleGapMs(sampleIntervalMs),
    });
    // Keep the runs' processes for the next CPU delta, not the whole process table. Processes born during this pass
    // stay too: without their row here, a later pass would count one that moved into a run as a newborn.
    const groups = new Set(holds.map((h) => h.pid));
    const counted = new Set([...s.trust.values()].flatMap((known) => (known ? [...known] : [])));
    s.prevPass = pass.rows
      ? { ...pass, rows: pass.rows.filter((row) => groups.has(row.group) || counted.has(memberKey(row)) || bornSince(row, pass)) }
      : null;

    const copy: Record<string, UsagePoint[]> = {};
    for (const [id, reading] of Object.entries(runs)) {
      const kept = keepPoint(s, id, { at: reading.at, cpu: reading.cpu, memoryBytes: reading.memoryBytes }, sampledAt, windowMs);
      copy[id] = kept.map((point) => ({ ...point }));
    }

    return finish({ at: sampledAt, supported: true, runs, history: copy });
  }

  return {
    /**
     * Whether a run whose place Infinitary's helper keeps is measured through the program the helper names. Off until
     * the person turns it on. A change forgets every reading, so none made one way is carried into the other.
     */
    setHelperRuns(on: boolean) {
      if (on === helperRuns) return;
      helperRuns = on;
      named = new Map();
      clearReadings(state);
      state = freshState();
    },
    setInterval(nextMs: number) {
      intervalMs = nextMs;
      // Lengthening the check interval must keep prevPass and trust alive until the next poll arrives.
      if (stopForget) armForget();
    },
    async sample(ms?: number): Promise<LiveUsage> {
      if (ms !== undefined) intervalMs = ms;
      // Once no surface has asked for a trend window, nothing it could show is kept, whether or not a scan finished.
      armForget();

      const s = state;
      if (s.inFlight) return await s.inFlight;
      // A clock set back makes the age negative; that reading is not reused.
      const sinceStart = s.last ? now() - s.last.startedAt : -1;
      if (
        s.last
        && (!s.last.snapshot.supported || Object.keys(s.last.snapshot.runs).length > 0)
        && sinceStart >= 0 && sinceStart < minSampleGapMs(intervalMs)
      ) {
        return s.last.snapshot;
      }
      const run: Promise<LiveUsage> = runSample(s, intervalMs).finally(() => {
        if (s.inFlight === run) s.inFlight = null;
      });
      s.inFlight = run;
      return await run;
    },
  };
}
