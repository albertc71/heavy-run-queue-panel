import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { platform } from "node:os";
import { promisify } from "node:util";
import type { LiveUsage, RunUsage, UsagePoint } from "./line.ts";

const exec = promisify(execFile);

export const SAMPLE_INTERVAL_MS = 2_000;
export const MIN_SAMPLE_GAP_MS = 1_500;
export const TREND_WINDOW_MS = 20_000;
export const MAX_DELTA_GAP_MS = 15_000;
export const PROC_TIMEOUT_MS = 1_500;
const READ_CONCURRENCY = 32;

export type HeldIdentity = {
  id: string;
  taskId: string;
  pid: number;
  started: string;
  launch?: { pid: number; started: string };
};

export type ProcRow = {
  pid: number;
  parent: number;
  group: number;
  started: string;
  bornTick?: number;
  bornMs?: number;
  cpuMs?: number;
  residentBytes?: number;
  exited?: boolean;
};

export type ProcPass = {
  rows: ProcRow[] | null;
  began: number;
  ended: number;
  beganWall: number;
  uptimeSec?: number;
};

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
    if (typeof entry.taskId !== "string" || !entry.taskId.trim()) continue;
    if (!isPositiveInt(entry.pid)) continue;
    if (typeof entry.started !== "string" || !entry.started.trim()) continue;
    if (ids.has(entry.id)) continue;
    ids.add(entry.id);
    const launch = isObject(entry.launch) && isPositiveInt(entry.launch.pid)
      && typeof entry.launch.started === "string" && entry.launch.started.trim()
      ? { pid: entry.launch.pid, started: entry.launch.started }
      : undefined;
    holds.push({
      id: entry.id,
      taskId: entry.taskId,
      pid: entry.pid,
      started: entry.started,
      ...(launch ? { launch } : {}),
    });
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

/** Parse one process from /proc/<pid>/stat and /proc/<pid>/statm without reading args or env. */
export function parseLinuxProc(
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
  const parent = Number(fields[1]);
  const group = Number(fields[2]);
  const user = Number(fields[11]);
  const system = Number(fields[12]);
  const born = fields[19];
  if (
    !Number.isSafeInteger(pid) || pid <= 0
    || !Number.isSafeInteger(parent) || parent < 0
    || !Number.isSafeInteger(group) || group < 0
    || !born || !/^\d+$/.test(born)
  ) return undefined;

  const bornTick = Number(born);
  const hasTicks = ticks !== undefined && Number.isFinite(ticks) && ticks > 0;
  const cpuMs = hasTicks && Number.isSafeInteger(user) && user >= 0 && Number.isSafeInteger(system) && system >= 0
    ? ((user + system) * 1000) / ticks
    : undefined;
  const bornMs = bootMs !== undefined && hasTicks && Number.isFinite(bornTick)
    ? bootMs + (bornTick * 1000) / ticks
    : undefined;

  let residentBytes: number | undefined;
  if (statm !== undefined && pageSize !== undefined && Number.isSafeInteger(pageSize) && pageSize > 0) {
    const pages = Number(statm.trim().split(/\s+/)[1]);
    if (Number.isSafeInteger(pages) && pages >= 0) residentBytes = pages * pageSize;
  }

  return {
    pid,
    parent,
    group,
    started: `linux:${born}`,
    ...(Number.isSafeInteger(bornTick) ? { bornTick } : {}),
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

export async function readLinuxProcPass(): Promise<ProcPass> {
  const began = performance.now();
  const beganWall = Date.now();
  const [pageSize, ticks] = await Promise.all([
    readConfigNumber("PAGESIZE"),
    readConfigNumber("CLK_TCK"),
  ]);

  let uptimeSec: number | undefined;
  try {
    const uptimeText = await readFile("/proc/uptime", "utf8");
    const parsed = Number(uptimeText.trim().split(/\s+/)[0]);
    if (Number.isFinite(parsed) && parsed >= 0) uptimeSec = parsed;
  } catch {
    uptimeSec = undefined;
  }
  const bootMs = uptimeSec !== undefined ? beganWall - uptimeSec * 1000 : undefined;

  let names: string[];
  try {
    names = await readdir("/proc");
  } catch {
    return { rows: null, began, ended: performance.now(), beganWall, uptimeSec };
  }

  const pids = names.filter((name) => /^[0-9]+$/.test(name)).map(Number);
  const rows: ProcRow[] = [];
  let index = 0;
  let timedOut = false;

  const worker = async () => {
    while (index < pids.length) {
      if (performance.now() - began > PROC_TIMEOUT_MS) {
        timedOut = true;
        return;
      }
      const pid = pids[index++];
      let stat: string;
      try {
        stat = await readFile(`/proc/${pid}/stat`, "utf8");
      } catch {
        continue;
      }
      let statm: string | undefined;
      try {
        statm = await readFile(`/proc/${pid}/statm`, "utf8");
      } catch (error) {
        if (isVanishedError(error)) continue;
        // Permission or transient failure on statm leaves residentBytes undefined so partial memory reads stay unavailable.
        statm = undefined;
      }
      const row = parseLinuxProc(pid, stat, statm, pageSize, ticks, bootMs);
      if (row) rows.push(row);
    }
  };

  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, pids.length) }, worker));
  const ended = performance.now();
  if (timedOut) return { rows: null, began, ended, beganWall, uptimeSec };
  return { rows, began, ended, beganWall, uptimeSec };
}

function leaderBornTick(started: string): number | undefined {
  const match = /^linux:(\d+)$/.exec(started);
  if (!match) return undefined;
  const tick = Number(match[1]);
  return Number.isSafeInteger(tick) ? tick : undefined;
}

function bornDuringWindow(row: ProcRow, prevPass: ProcPass): boolean {
  return row.bornMs !== undefined && row.bornMs + 100 >= prevPass.beganWall;
}

export type ComputeUsageInput = {
  holds: HeldIdentity[];
  pass: ProcPass;
  prevPass: ProcPass | null;
  at: number;
  invalidated?: Set<string>;
};

export function computeGroupUsage({ holds, pass, prevPass, at, invalidated }: ComputeUsageInput): Record<string, RunUsage> {
  const out: Record<string, RunUsage> = {};
  if (!pass.rows) {
    for (const held of holds) out[held.id] = { cpu: null, memoryBytes: null, at };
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
  const validWindow = !!prevPass && !!prevByPid && elapsedMs > 0 && elapsedMs <= MAX_DELTA_GAP_MS;

  for (const held of holds) {
    const idKey = `${held.id}:${held.pid}:${held.started}`;
    if (invalidated?.has(idKey)) {
      out[held.id] = { cpu: null, memoryBytes: null, at };
      continue;
    }

    const leader = byPid.get(held.pid);
    if (leader && (leader.group !== held.pid || leader.started !== held.started)) {
      invalidated?.add(idKey);
      out[held.id] = { cpu: null, memoryBytes: null, at };
      continue;
    }

    const members = byGroup.get(held.pid) ?? [];
    const living = members.filter((row) => !row.exited);
    if (living.length === 0) {
      out[held.id] = { cpu: null, memoryBytes: null, at };
      continue;
    }

    // If the leader exited and was reaped, refuse members strictly older than the leader's birth tick.
    if (!leader) {
      const bornTick = leaderBornTick(held.started);
      if (bornTick !== undefined && living.some((row) => row.bornTick !== undefined && row.bornTick < bornTick)) {
        invalidated?.add(idKey);
        out[held.id] = { cpu: null, memoryBytes: null, at };
        continue;
      }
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
          if (prev.cpuMs === undefined) {
            cpuValid = false;
            break;
          }
          const delta = row.cpuMs - prev.cpuMs;
          if (delta < 0) {
            cpuValid = false;
            break;
          }
          deltaTotal += delta;
        } else if (bornDuringWindow(row, prevPass)) {
          deltaTotal += row.cpuMs;
        } else {
          cpuValid = false;
          break;
        }
      }
      if (cpuValid) {
        cpu = Math.round((deltaTotal / elapsedMs) * 100) / 100;
      }
    }

    out[held.id] = { cpu, memoryBytes, at };
  }

  return out;
}

export function trimTrendHistory(
  points: UsagePoint[],
  now: number,
  windowMs = TREND_WINDOW_MS,
): UsagePoint[] {
  return points.filter((point) => point.at <= now && now - point.at <= windowMs);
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
  const history = new Map<string, UsagePoint[]>();
  const invalidated = new Set<string>();

  const cloneHistory = (): Record<string, UsagePoint[]> => {
    const copy: Record<string, UsagePoint[]> = {};
    for (const [id, list] of history) copy[id] = list.map((p) => ({ ...p }));
    return copy;
  };

  async function runSample(): Promise<LiveUsage> {
    const at = now();
    if (getPlatform() !== "linux") {
      prevPass = null;
      history.clear();
      const unsupported: LiveUsage = { at, supported: false, runs: {}, history: {} };
      lastSnapshot = unsupported;
      return unsupported;
    }

    const holds = await deps.readHolds();
    if (holds.length === 0) {
      prevPass = null;
      history.clear();
      invalidated.clear();
      const empty: LiveUsage = { at, supported: true, runs: {}, history: {} };
      lastSnapshot = empty;
      return empty;
    }

    const pass = await readPass();
    const sampledAt = now();
    const activeIds = new Set(holds.map((h) => h.id));
    for (const id of [...history.keys()]) {
      if (!activeIds.has(id)) history.delete(id);
    }

    const runs = computeGroupUsage({ holds, pass, prevPass, at: sampledAt, invalidated });
    prevPass = pass.rows ? pass : null;

    for (const [id, reading] of Object.entries(runs)) {
      const existing = history.get(id) ?? [];
      existing.push({ at: reading.at, cpu: reading.cpu, memoryBytes: reading.memoryBytes });
      history.set(id, trimTrendHistory(existing, sampledAt));
    }

    const result: LiveUsage = {
      at: sampledAt,
      supported: true,
      runs,
      history: cloneHistory(),
    };
    lastSnapshot = result;
    return result;
  }

  return {
    async sample(): Promise<LiveUsage> {
      const current = now();
      if (
        lastSnapshot
        && (!lastSnapshot.supported || Object.keys(lastSnapshot.runs).length > 0)
        && current - lastSnapshot.at < MIN_SAMPLE_GAP_MS
      ) {
        return lastSnapshot;
      }
      if (inFlight) return inFlight;
      inFlight = runSample().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    reset() {
      prevPass = null;
      lastSnapshot = null;
      history.clear();
      invalidated.clear();
    },
  };
}
