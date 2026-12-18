import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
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

/** Per-run readings come from Linux's /proc; other systems show requests alone. */
export function readingsSupported(name: string = platform()): boolean {
  return name === "linux";
}

/** A running hold and its process group: the group leader's number and birth stamp, as the app saved them. */
export type HeldIdentity = { id: string; pid: number; started: string };

export type ProcRow = {
  pid: number;
  group: number;
  started: string;
  /** When the scan read this process's counters, on the scan's own clock. */
  seenAt: number;
  /** When the process was born, in milliseconds after boot. */
  bornMs?: number;
  cpuMs?: number;
  residentBytes?: number;
  exited?: boolean;
};

/**
 * A scan that accounted for every process. began is on the clock of its rows' seenAt; bootAt is the time since boot
 * the scan read before listing processes, in milliseconds, or null when it could not read it.
 */
export type CompletePass = { rows: ProcRow[]; began: number; bootAt: number | null };
/** rows is null when the scan could not account for every process. */
export type ProcPass = CompletePass | { rows: null };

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

// Match only fields 3–24 after comm; RSS and the preceding vsize can be absent without losing identity.
const STAT_COUNTERS = /\s*(\S+)\s+\S+\s+(\S+)(?:\s+\S+){8}\s+(\S+)\s+(\S+)(?:\s+\S+){6}\s+(\S+)(?:\s+\S+\s+(\S+))?/y;

/**
 * One process from /proc/<pid>/stat, without reading arguments or environment.
 * Its birth stamp is `linux:` and stat's field 22, the same stamp the app saves for a hold's leader.
 * Resident memory is field 24 of the same record, so both describe one process even if its number is reused.
 */
function parseLinuxProc(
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
  const group = Number(fields[2]);
  const user = Number(fields[3]);
  const system = Number(fields[4]);
  const born = fields[5];
  const residentPages = Number(fields[6]);
  if (!Number.isSafeInteger(group) || group < 0 || !born || !/^\d+$/.test(born)) return undefined;

  const hasTicks = ticks !== undefined && Number.isFinite(ticks) && ticks > 0;
  const cpuMs = hasTicks && Number.isSafeInteger(user) && user >= 0 && Number.isSafeInteger(system) && system >= 0
    ? ((user + system) * 1000) / ticks
    : undefined;
  const bornMs = hasTicks ? (Number(born) * 1000) / ticks : undefined;

  const residentBytes = pageSize !== undefined && Number.isSafeInteger(residentPages) && residentPages >= 0
    ? residentPages * pageSize
    : undefined;

  const row: ProcRow = { pid, group, started: `linux:${born}`, seenAt };
  if (bornMs !== undefined) row.bornMs = bornMs;
  if (cpuMs !== undefined) row.cpuMs = cpuMs;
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

const liveProc: ProcSource = {
  list: () => readdir("/proc"),
  read: (path) => readFile(path, "utf8"),
  clock: () => performance.now(),
};

export async function readLinuxProcPass(source: ProcSource = liveProc): Promise<ProcPass> {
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

  const pids = names.filter((name) => /^[0-9]+$/.test(name)).map(Number);
  const rows: ProcRow[] = [];
  let index = 0;
  // A process that is listed but cannot be read could belong to any held group, so no group's sum is complete.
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

  // Every read finishes before the pass returns, so the next pass never overlaps this one.
  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, pids.length) }, worker));
  if (incomplete || late()) return { rows: null };
  return { rows, began, bootAt };
}

/**
 * Born no earlier than the given pass read the time since boot, so that pass may not have seen it. Both times count
 * from boot, so every pass places a birth at the same moment, and the pass that keeps a young process's row and the
 * next pass, which counts a process missing from those rows as newborn, decide alike.
 */
function bornSince(row: ProcRow, pass: CompletePass): boolean {
  return row.bornMs !== undefined && pass.bootAt !== null && row.bornMs >= pass.bootAt;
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
  prevPass: CompletePass | null;
  at: number;
  trust: GroupTrust;
  maxGapMs?: number;
};

export function computeGroupUsage({ holds, pass, prevPass, at, trust, maxGapMs = sampleGapMs(DEFAULT_PACE_MS) }: ComputeUsageInput): Record<string, RunUsage> {
  const out: Record<string, RunUsage> = {};
  const none = (): RunUsage => ({ cpu: null, windowMs: null, memoryBytes: null, at });
  if (!pass.rows) {
    for (const held of holds) out[held.id] = none();
    return out;
  }

  const groups = new Set<number>();
  for (const held of holds) groups.add(held.pid);

  const leaders = new Map<number, ProcRow>();
  const livingByGroup = new Map<number, ProcRow[]>();
  const memberPids = prevPass ? new Set<number>() : null;
  for (const row of pass.rows) {
    // A leader in a different group, even an exited one, can disprove the hold's identity.
    if (groups.has(row.pid)) leaders.set(row.pid, row);
    if (!groups.has(row.group) || row.exited) continue;
    const list = livingByGroup.get(row.group);
    if (list) list.push(row);
    else livingByGroup.set(row.group, [row]);
    memberPids?.add(row.pid);
  }

  const prevByPid = new Map<number, ProcRow>();
  if (prevPass && memberPids?.size) {
    // Match by PID before checking the old group; migration is not a birth.
    for (const row of prevPass.rows) if (memberPids.has(row.pid)) prevByPid.set(row.pid, row);
  }

  for (const held of holds) {
    const key = holdKey(held);
    const known = trust.get(key);
    if (known === false) {
      out[held.id] = none();
      continue;
    }

    const leader = leaders.get(held.pid);
    if (leader && (leader.group !== held.pid || leader.started !== held.started)) {
      trust.set(key, false);
      out[held.id] = none();
      continue;
    }

    const living = livingByGroup.get(held.pid) ?? [];
    // Without its leader, the group is still this hold's only if a member the last pass verified is in it now.
    const verified = !!leader || (!!known && living.some((row) => known.has(memberKey(row))));
    if (!verified) {
      out[held.id] = none();
      continue;
    }
    const members = new Set<string>();
    for (const row of living) members.add(memberKey(row));
    trust.set(key, members);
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

    // Each process's rate is its counters' change over the time between the two reads of them, which a scan makes
    // at different moments; the group's CPU is the sum of those rates and its window the longest of those spans.
    let cpu: number | null = null;
    let windowMs = 0;
    if (prevPass) {
      let rate = 0;
      let cpuValid = true;
      for (const row of living) {
        if (row.cpuMs === undefined) {
          cpuValid = false;
          break;
        }
        const prev = prevByPid.get(row.pid);
        let usedMs: number;
        let sinceAt: number;
        if (prev && prev.started === row.started) {
          // Time a process spent before it joined this group is not this run's, however young the process is.
          if (prev.group !== row.group || prev.cpuMs === undefined || row.cpuMs < prev.cpuMs) {
            cpuValid = false;
            break;
          }
          usedMs = row.cpuMs - prev.cpuMs;
          sinceAt = prev.seenAt;
        } else if (bornSince(row, prevPass)) {
          // Its counters were zero when the last pass began, before it was born.
          usedMs = row.cpuMs;
          sinceAt = prevPass.began;
        } else {
          cpuValid = false;
          break;
        }
        const spanMs = row.seenAt - sinceAt;
        if (!(spanMs > 0 && spanMs <= maxGapMs)) {
          cpuValid = false;
          break;
        }
        rate += usedMs / spanMs;
        windowMs = Math.max(windowMs, spanMs);
      }
      if (cpuValid) cpu = Math.round(rate * 100) / 100;
    }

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
  readProcPass?: () => Promise<ProcPass>;
  intervalMs?: number;
};

type SamplerState = {
  /** Held groups' processes, and processes born during the pass, from the last complete pass. */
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
  const readPass = deps.readProcPass ?? readLinuxProcPass;

  // Forgetting replaces the whole state, so a scan that finishes afterwards writes only to the state it began with.
  let state = freshState();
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
  function bounded<T>(stage: () => Promise<T>, unread: T): () => Promise<T> {
    let pending: Promise<T> | null = null;
    return async () => {
      if (pending) return unread;
      const work = stage();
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
  const boundedHolds = bounded<HeldIdentity[] | null>(deps.readHolds, null);
  const boundedPass = bounded<ProcPass>(readPass, { rows: null });

  async function runSample(s: SamplerState, sampleIntervalMs: number): Promise<LiveUsage> {
    const startedAt = now();
    const windowMs = trendWindowMs(sampleIntervalMs);
    const finish = (snapshot: LiveUsage) => {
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

    const runs = computeGroupUsage({
      holds, pass, prevPass: s.prevPass, at: sampledAt, trust: s.trust, maxGapMs: sampleGapMs(sampleIntervalMs),
    });
    // Keep held groups' processes for the next CPU delta, not the whole process table. Processes born during this
    // pass stay too: without their row here, a later pass would count one that moved into a held group as a newborn.
    const groups = new Set(holds.map((h) => h.pid));
    s.prevPass = pass.rows
      ? { ...pass, rows: pass.rows.filter((row) => groups.has(row.group) || bornSince(row, pass)) }
      : null;

    const copy: Record<string, UsagePoint[]> = {};
    for (const [id, reading] of Object.entries(runs)) {
      const kept = keepPoint(s, id, { at: reading.at, cpu: reading.cpu, memoryBytes: reading.memoryBytes }, sampledAt, windowMs);
      copy[id] = kept.map((point) => ({ ...point }));
    }

    return finish({ at: sampledAt, supported: true, runs, history: copy });
  }

  return {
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
