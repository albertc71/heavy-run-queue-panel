import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { platform } from "node:os";
import { promisify } from "node:util";
import {
  type LiveUsage,
  type RunUsage,
  SAMPLE_GAP_MS,
  SCAN_DEADLINE_MS,
  TREND_WINDOW_MS,
  type UsagePoint,
} from "./line.ts";

const exec = promisify(execFile);

/**
 * Two surfaces polling every two seconds share one scan: a scan that began less than this long ago is reused.
 * Measured from the scan's start, so one surface's two-second polls still start a scan every two seconds when
 * each scan takes a second.
 */
export const MIN_SAMPLE_GAP_MS = 1_500;
/**
 * Birth times come from clock ticks after boot and a boot time each pass estimates from /proc/uptime,
 * so two passes can place one birth a few ticks apart.
 */
const BIRTH_SLACK_MS = 100;
const READ_CONCURRENCY = 32;

/** A running hold and its process group: the group leader's number and birth stamp, as the app saved them. */
export type HeldIdentity = { id: string; pid: number; started: string };

export type ProcRow = {
  pid: number;
  group: number;
  started: string;
  bornMs?: number;
  cpuMs?: number;
  residentBytes?: number;
  exited?: boolean;
};

/** rows is null when the scan could not account for every process. */
export type ProcPass = { rows: ProcRow[] | null; ended: number; beganWall: number };

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object";

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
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
    holds.push({ id: entry.id, pid: entry.pid, started: entry.started });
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

/**
 * One process from /proc/<pid>/stat, without reading arguments or environment.
 * Its birth stamp is `linux:` and stat's field 22, the same stamp the app saves for a hold's leader.
 * Resident memory is field 24 of the same record, so both describe one process even if its number is reused.
 */
function parseLinuxProc(
  pid: number,
  stat: string,
  pageSize: number | undefined,
  ticks: number | undefined,
  bootMs: number | undefined,
): ProcRow | undefined {
  const end = stat.lastIndexOf(")");
  if (end < 0) return undefined;
  const fields = stat.slice(end + 1).trim().split(/\s+/);
  const state = fields[0] ?? "";
  const group = Number(fields[2]);
  const user = Number(fields[11]);
  const system = Number(fields[12]);
  const born = fields[19];
  const residentPages = Number(fields[21]);
  if (!Number.isSafeInteger(group) || group < 0 || !born || !/^\d+$/.test(born)) return undefined;

  const hasTicks = ticks !== undefined && Number.isFinite(ticks) && ticks > 0;
  const cpuMs = hasTicks && Number.isSafeInteger(user) && user >= 0 && Number.isSafeInteger(system) && system >= 0
    ? ((user + system) * 1000) / ticks
    : undefined;
  const bornMs = bootMs !== undefined && hasTicks ? bootMs + (Number(born) * 1000) / ticks : undefined;

  const residentBytes = pageSize !== undefined && Number.isSafeInteger(residentPages) && residentPages >= 0
    ? residentPages * pageSize
    : undefined;

  return {
    pid,
    group,
    started: `linux:${born}`,
    ...(bornMs !== undefined ? { bornMs } : {}),
    ...(cpuMs !== undefined ? { cpuMs } : {}),
    ...(residentBytes !== undefined ? { residentBytes } : {}),
    ...(state.includes("Z") || state.includes("X") ? { exited: true } : {}),
  };
}

function isVanishedError(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === "ENOENT" || code === "ESRCH";
}

export type ProcSource = {
  list: () => Promise<string[]>;
  read: (path: string) => Promise<string>;
  clock: () => number;
  wall: () => number;
};

const liveProc: ProcSource = {
  list: () => readdir("/proc"),
  read: (path) => readFile(path, "utf8"),
  clock: () => performance.now(),
  wall: () => Date.now(),
};

export async function readLinuxProcPass(source: ProcSource = liveProc): Promise<ProcPass> {
  const began = source.clock();
  const beganWall = source.wall();
  const [pageSize, ticks] = await Promise.all([
    readConfigNumber("PAGESIZE"),
    readConfigNumber("CLK_TCK"),
  ]);

  let bootMs: number | undefined;
  try {
    const uptimeSec = Number((await source.read("/proc/uptime")).trim().split(/\s+/)[0]);
    if (Number.isFinite(uptimeSec) && uptimeSec >= 0) bootMs = beganWall - uptimeSec * 1000;
  } catch {
    bootMs = undefined;
  }

  let names: string[];
  try {
    names = await source.list();
  } catch {
    return { rows: null, ended: source.clock(), beganWall };
  }

  const pids = names.filter((name) => /^[0-9]+$/.test(name)).map(Number);
  const rows: ProcRow[] = [];
  let index = 0;
  // A process that is listed but cannot be read could belong to any held group, so no group's sum is complete.
  let incomplete = false;

  const worker = async () => {
    while (index < pids.length && !incomplete) {
      if (source.clock() - began > SCAN_DEADLINE_MS) {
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
      const row = parseLinuxProc(pid, stat, pageSize, ticks, bootMs);
      if (row) rows.push(row);
      else incomplete = true;
    }
  };

  // Every read finishes before the pass returns, so the next pass never overlaps this one.
  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, pids.length) }, worker));
  const ended = source.clock();
  if (incomplete || ended - began > SCAN_DEADLINE_MS) return { rows: null, ended, beganWall };
  return { rows, ended, beganWall };
}

/** Born after the given pass began, allowing for drift in birth times, so that pass may not have seen it. */
function bornSince(row: ProcRow, pass: ProcPass): boolean {
  return row.bornMs !== undefined && row.bornMs + BIRTH_SLACK_MS >= pass.beganWall;
}

/**
 * What the sampler last verified of each hold's group, keyed by hold, leader and birth stamp:
 * the living members' `pid:started`, or false once the leader's number belongs to another program.
 */
export type GroupTrust = Map<string, Set<string> | false>;

const holdKey = (held: HeldIdentity) => `${held.id}:${held.pid}:${held.started}`;
const memberKey = (row: ProcRow) => `${row.pid}:${row.started}`;

export type ComputeUsageInput = {
  holds: HeldIdentity[];
  pass: ProcPass;
  prevPass: ProcPass | null;
  at: number;
  trust: GroupTrust;
};

export function computeGroupUsage({ holds, pass, prevPass, at, trust }: ComputeUsageInput): Record<string, RunUsage> {
  const out: Record<string, RunUsage> = {};
  const none = (): RunUsage => ({ cpu: null, windowMs: null, memoryBytes: null, at });
  if (!pass.rows) {
    for (const held of holds) out[held.id] = none();
    return out;
  }

  const byPid = new Map<number, ProcRow>();
  const byGroup = new Map<number, ProcRow[]>();
  for (const row of pass.rows) {
    byPid.set(row.pid, row);
    const list = byGroup.get(row.group);
    if (list) list.push(row);
    else byGroup.set(row.group, [row]);
  }

  const prevByPid = prevPass?.rows ? new Map(prevPass.rows.map((row) => [row.pid, row])) : null;
  const elapsedMs = prevPass ? pass.ended - prevPass.ended : 0;
  const validWindow = !!prevPass && !!prevByPid && elapsedMs > 0 && elapsedMs <= SAMPLE_GAP_MS;

  for (const held of holds) {
    const key = holdKey(held);
    const known = trust.get(key);
    if (known === false) {
      out[held.id] = none();
      continue;
    }

    const leader = byPid.get(held.pid);
    if (leader && (leader.group !== held.pid || leader.started !== held.started)) {
      trust.set(key, false);
      out[held.id] = none();
      continue;
    }

    const living = (byGroup.get(held.pid) ?? []).filter((row) => !row.exited);
    // Without its leader, the group is still this hold's only if a member the last pass verified is in it now.
    const verified = !!leader || (!!known && living.some((row) => known.has(memberKey(row))));
    if (!verified) {
      out[held.id] = none();
      continue;
    }
    trust.set(key, new Set(living.map(memberKey)));
    if (living.length === 0) {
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

    let cpu: number | null = null;
    if (validWindow && prevPass && prevByPid) {
      let deltaTotal = 0;
      let cpuValid = true;
      for (const row of living) {
        if (row.cpuMs === undefined) {
          cpuValid = false;
          break;
        }
        const prev = prevByPid.get(row.pid);
        if (prev && prev.started === row.started) {
          // Time a process spent before it joined this group is not this run's, however young the process is.
          if (prev.group !== row.group || prev.cpuMs === undefined || row.cpuMs < prev.cpuMs) {
            cpuValid = false;
            break;
          }
          deltaTotal += row.cpuMs - prev.cpuMs;
        } else if (bornSince(row, prevPass)) {
          deltaTotal += row.cpuMs;
        } else {
          cpuValid = false;
          break;
        }
      }
      if (cpuValid) cpu = Math.round((deltaTotal / elapsedMs) * 100) / 100;
    }

    out[held.id] = { cpu, windowMs: cpu === null ? null : Math.round(elapsedMs), memoryBytes, at };
  }

  return out;
}

export function trimTrendHistory(points: UsagePoint[], now: number): UsagePoint[] {
  return points.filter((point) => point.at <= now && now - point.at <= TREND_WINDOW_MS);
}

export type SamplerDeps = {
  platform?: () => string;
  now?: () => number;
  readHolds: () => Promise<HeldIdentity[]>;
  readProcPass?: () => Promise<ProcPass>;
};

type SamplerState = {
  /** Held groups' processes, and processes born during the pass, from the last complete pass. */
  prevPass: ProcPass | null;
  /** The last reading and when the scan that made it began. */
  last: { snapshot: LiveUsage; startedAt: number } | null;
  inFlight: Promise<LiveUsage> | null;
  history: Map<string, UsagePoint[]>;
  trust: GroupTrust;
};

const freshState = (): SamplerState => ({ prevPass: null, last: null, inFlight: null, history: new Map(), trust: new Map() });

function clearReadings(state: SamplerState) {
  state.prevPass = null;
  state.history.clear();
  state.trust.clear();
}

export function createUsageSampler(deps: SamplerDeps) {
  const getPlatform = deps.platform ?? platform;
  const now = deps.now ?? Date.now;
  const readPass = deps.readProcPass ?? readLinuxProcPass;

  // Forgetting replaces the whole state, so a scan that finishes afterwards writes only to the state it began with.
  let state = freshState();
  let forget: ReturnType<typeof setTimeout> | undefined;
  // The last pass, until every read it issued has settled; one stalled past its deadline still holds its reads.
  let reading: Promise<ProcPass> | null = null;

  /** A pass, or an unreadable one once the deadline passes or while an earlier pass still has reads pending. */
  async function boundedPass(): Promise<ProcPass> {
    const wall = now();
    const unreadable: ProcPass = { rows: null, ended: wall, beganWall: wall };
    if (reading) return unreadable;
    const pass = readPass();
    reading = pass;
    const settled = () => {
      if (reading === pass) reading = null;
    };
    pass.then(settled, settled);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<ProcPass>((resolve) => {
      timer = setTimeout(() => resolve(unreadable), SCAN_DEADLINE_MS);
      timer.unref?.();
    });
    try {
      return await Promise.race([pass, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function runSample(s: SamplerState): Promise<LiveUsage> {
    const startedAt = now();
    const finish = (snapshot: LiveUsage) => {
      s.last = { snapshot, startedAt };
      return snapshot;
    };
    if (getPlatform() !== "linux") {
      clearReadings(s);
      return finish({ at: startedAt, supported: false, runs: {}, history: {} });
    }

    const holds = await deps.readHolds();
    if (holds.length === 0) {
      clearReadings(s);
      return finish({ at: startedAt, supported: true, runs: {}, history: {} });
    }

    const pass = await boundedPass();
    const sampledAt = now();
    const activeIds = new Set(holds.map((h) => h.id));
    for (const id of [...s.history.keys()]) {
      if (!activeIds.has(id)) s.history.delete(id);
    }
    const activeKeys = new Set(holds.map(holdKey));
    for (const key of [...s.trust.keys()]) {
      if (!activeKeys.has(key)) s.trust.delete(key);
    }

    const runs = computeGroupUsage({ holds, pass, prevPass: s.prevPass, at: sampledAt, trust: s.trust });
    // Keep held groups' processes for the next CPU delta, not the whole process table. Processes born during this
    // pass stay too: without their row here, a later pass would count one that moved into a held group as a newborn.
    const groups = new Set(holds.map((h) => h.pid));
    s.prevPass = pass.rows
      ? { ...pass, rows: pass.rows.filter((row) => groups.has(row.group) || bornSince(row, pass)) }
      : null;

    const copy: Record<string, UsagePoint[]> = {};
    for (const [id, reading] of Object.entries(runs)) {
      const kept = trimTrendHistory([...(s.history.get(id) ?? []), { at: reading.at, cpu: reading.cpu, memoryBytes: reading.memoryBytes }], sampledAt);
      s.history.set(id, kept);
      copy[id] = kept.map((point) => ({ ...point }));
    }

    return finish({ at: sampledAt, supported: true, runs, history: copy });
  }

  return {
    async sample(): Promise<LiveUsage> {
      // Once no surface has asked for a trend window, nothing it could show is kept, whether or not a scan finished.
      clearTimeout(forget);
      forget = setTimeout(() => {
        state = freshState();
      }, TREND_WINDOW_MS);
      forget.unref?.();

      const s = state;
      if (s.inFlight) return await s.inFlight;
      // A clock set back makes the age negative; that reading is not reused.
      const sinceStart = s.last ? now() - s.last.startedAt : -1;
      if (
        s.last
        && (!s.last.snapshot.supported || Object.keys(s.last.snapshot.runs).length > 0)
        && sinceStart >= 0 && sinceStart < MIN_SAMPLE_GAP_MS
      ) {
        return s.last.snapshot;
      }
      const run: Promise<LiveUsage> = runSample(s).finally(() => {
        if (s.inFlight === run) s.inFlight = null;
      });
      s.inFlight = run;
      return await run;
    },
  };
}
