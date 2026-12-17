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

/** Two surfaces polling every two seconds share one scan: a reading younger than this is reused. */
export const MIN_SAMPLE_GAP_MS = 1_500;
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
 * One process from /proc/<pid>/stat and /proc/<pid>/statm, without reading arguments or environment.
 * Its birth stamp is `linux:` and stat's field 22, the same stamp the app saves for a hold's leader.
 */
function parseLinuxProc(
  pid: number,
  stat: string,
  statm: string | undefined,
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
  if (!Number.isSafeInteger(group) || group < 0 || !born || !/^\d+$/.test(born)) return undefined;

  const hasTicks = ticks !== undefined && Number.isFinite(ticks) && ticks > 0;
  const cpuMs = hasTicks && Number.isSafeInteger(user) && user >= 0 && Number.isSafeInteger(system) && system >= 0
    ? ((user + system) * 1000) / ticks
    : undefined;
  const bornMs = bootMs !== undefined && hasTicks ? bootMs + (Number(born) * 1000) / ticks : undefined;

  let residentBytes: number | undefined;
  if (statm !== undefined && pageSize !== undefined) {
    const pages = Number(statm.trim().split(/\s+/)[1]);
    if (Number.isSafeInteger(pages) && pages >= 0) residentBytes = pages * pageSize;
  }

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
      let statm: string | undefined;
      try {
        statm = await source.read(`/proc/${pid}/statm`);
      } catch (error) {
        if (isVanishedError(error)) continue;
        // Its group is known, so only that group's memory becomes unavailable.
        statm = undefined;
      }
      const row = parseLinuxProc(pid, stat, statm, pageSize, ticks, bootMs);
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

function bornDuringWindow(row: ProcRow, prevPass: ProcPass): boolean {
  return row.bornMs !== undefined && row.bornMs + 100 >= prevPass.beganWall;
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
        // Time a process spent before it joined this group is not this run's, so a member must have been one last pass too.
        if (prev && prev.started === row.started && prev.group === row.group) {
          if (prev.cpuMs === undefined || row.cpuMs < prev.cpuMs) {
            cpuValid = false;
            break;
          }
          deltaTotal += row.cpuMs - prev.cpuMs;
        } else if (bornDuringWindow(row, prevPass)) {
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

export function createUsageSampler(deps: SamplerDeps) {
  const getPlatform = deps.platform ?? platform;
  const now = deps.now ?? Date.now;
  const readPass = deps.readProcPass ?? readLinuxProcPass;

  let prevPass: ProcPass | null = null;
  let lastSnapshot: LiveUsage | null = null;
  let inFlight: Promise<LiveUsage> | null = null;
  let forget: ReturnType<typeof setTimeout> | undefined;
  const history = new Map<string, UsagePoint[]>();
  const trust: GroupTrust = new Map();

  function reset() {
    clearTimeout(forget);
    forget = undefined;
    prevPass = null;
    lastSnapshot = null;
    history.clear();
    trust.clear();
  }

  async function runSample(): Promise<LiveUsage> {
    const at = now();
    if (getPlatform() !== "linux") {
      reset();
      return (lastSnapshot = { at, supported: false, runs: {}, history: {} });
    }

    const holds = await deps.readHolds();
    if (holds.length === 0) {
      reset();
      return (lastSnapshot = { at, supported: true, runs: {}, history: {} });
    }

    const pass = await readPass();
    const sampledAt = now();
    const activeIds = new Set(holds.map((h) => h.id));
    for (const id of [...history.keys()]) {
      if (!activeIds.has(id)) history.delete(id);
    }
    const activeKeys = new Set(holds.map(holdKey));
    for (const key of [...trust.keys()]) {
      if (!activeKeys.has(key)) trust.delete(key);
    }

    const runs = computeGroupUsage({ holds, pass, prevPass, at: sampledAt, trust });
    // Keep only held groups' processes for the next CPU delta, not the whole process table.
    const groups = new Set(holds.map((h) => h.pid));
    prevPass = pass.rows ? { ...pass, rows: pass.rows.filter((row) => groups.has(row.group)) } : null;

    const copy: Record<string, UsagePoint[]> = {};
    for (const [id, reading] of Object.entries(runs)) {
      const kept = trimTrendHistory([...(history.get(id) ?? []), { at: reading.at, cpu: reading.cpu, memoryBytes: reading.memoryBytes }], sampledAt);
      history.set(id, kept);
      copy[id] = kept.map((point) => ({ ...point }));
    }

    return (lastSnapshot = { at: sampledAt, supported: true, runs, history: copy });
  }

  return {
    async sample(): Promise<LiveUsage> {
      clearTimeout(forget);
      try {
        // A clock set back makes the age negative; that snapshot is not reused.
        const ageMs = lastSnapshot ? now() - lastSnapshot.at : -1;
        if (
          lastSnapshot
          && (!lastSnapshot.supported || Object.keys(lastSnapshot.runs).length > 0)
          && ageMs >= 0 && ageMs < MIN_SAMPLE_GAP_MS
        ) {
          return lastSnapshot;
        }
        inFlight ??= runSample().finally(() => {
          inFlight = null;
        });
        return await inFlight;
      } finally {
        // Once no surface asks for a trend window, nothing it could show is kept: not history, trust or the last pass.
        clearTimeout(forget);
        forget = setTimeout(reset, TREND_WINDOW_MS);
        forget.unref?.();
      }
    },
  };
}
