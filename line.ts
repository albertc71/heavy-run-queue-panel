/** What a run asked for, or what the computer had left. */
export type Demand = { cpu: number; memoryBytes: number };

/** One run, as the server read and checked it. */
export type Run = {
  id?: string;
  taskId: string;
  state: "running" | "waiting";
  demand: Demand;
  joined: number;
  admitted?: number;
  /** Its program ended at this time, but processes it left still hold its place. */
  exitedAt?: number;
  /** Times its task asked for a run of this size since one last started; only 2 or more. */
  tries?: number;
  firstAsked?: number;
  /** When it was first in line but could not start, and why. */
  block?: Block;
  /** Runs ranked ahead when this wait joined, not its current place. */
  aheadAtJoin?: number;
};

export type Block = { at: number; free: Demand | null; pressure?: "warning" | "critical" };

/** Each visible surface asks for a reading this often while it shows running work. */
export const SAMPLE_INTERVAL_MS = 2_000;
/** A process scan that takes longer is discarded, so a reading never stands for a slower pass. */
export const SCAN_DEADLINE_MS = 1_500;
/**
 * The longest time two consecutive samples can be apart: one interval plus a scan that used its
 * whole deadline. A longer span means a sample was missed, so its CPU is withheld and trends break there.
 */
export const SAMPLE_GAP_MS = SAMPLE_INTERVAL_MS + SCAN_DEADLINE_MS;
/** Trends keep this much history, and the server forgets everything once nobody asked for this long. */
export const TREND_WINDOW_MS = 20_000;
/** A panel stops showing a reading this old: two missed samples, so it never shows stale numbers as current. */
export const USAGE_FRESH_MS = 5_000;

export type RunUsage = {
  /** Processor equivalents averaged over windowMs; null when unavailable. */
  cpu: number | null;
  /** The span cpu averages over, at most SAMPLE_GAP_MS; null with cpu. */
  windowMs: number | null;
  /** Summed resident memory bytes across living group processes; null when unavailable. */
  memoryBytes: number | null;
  /** Epoch ms when this run was sampled. */
  at: number;
};

export type UsagePoint = {
  at: number;
  cpu: number | null;
  memoryBytes: number | null;
};

export type LiveUsage = {
  at: number;
  supported: boolean;
  runs: Record<string, RunUsage>;
  /** In-memory 20-second history per run ID, oldest first. Never saved to disk. */
  history: Record<string, UsagePoint[]>;
};

export type Reading = { at: number; runs: Run[] } | { at: number; unreadable: true };

/** A new key, so a reading saved by the previous panel is not drawn as this shape. */
export const LINE_KEY = "line:2";

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object";

export function isTime(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 8.64e15;
}

export function asDemand(value: unknown): Demand | null {
  if (!isObject(value) || !Number.isFinite(value.cpu) || !Number.isSafeInteger(value.memoryBytes)) return null;
  return { cpu: value.cpu as number, memoryBytes: value.memoryBytes as number };
}

/** The app's saved line, or null when it is not the shape this panel knows. */
export function asRuns(value: unknown): Run[] | null {
  if (!Array.isArray(value)) return null;
  const runs: Run[] = [];
  const ids = new Set<string>();
  for (const entry of value) {
    const demand = isObject(entry) ? asDemand(entry.demand) : null;
    if (!isObject(entry) || !demand || demand.cpu <= 0 || demand.memoryBytes <= 0) return null;
    if (typeof entry.taskId !== "string" || !entry.taskId.trim() || !isTime(entry.joined)) return null;
    if (entry.state !== "running" && entry.state !== "waiting") return null;
    if (entry.admitted !== undefined && !isTime(entry.admitted)) return null;
    const id = typeof entry.id === "string" && entry.id.trim() ? entry.id : undefined;
    if (id && ids.has(id)) return null;
    if (id) ids.add(id);
    runs.push({
      ...(id ? { id } : {}),
      taskId: entry.taskId,
      state: entry.state,
      demand,
      joined: entry.joined,
      ...(isTime(entry.admitted) ? { admitted: entry.admitted } : {}),
    });
  }
  return runs;
}

/**
 * The stored reading when its runs match and it is under a minute old.
 * Otherwise the new reading is saved, so Last read at stays within a minute of a real read.
 */
export function keptReading(stored: unknown, reading: Reading): Reading | undefined {
  if (!isObject(stored) || !isTime(stored.at) || reading.at - stored.at >= 60_000) return;
  if ("unreadable" in reading) return stored.unreadable === true ? stored as Reading : undefined;
  if (stored.unreadable === true || !Array.isArray(stored.runs)) return;
  return JSON.stringify(stored.runs) === JSON.stringify(reading.runs) ? stored as Reading : undefined;
}

/** A saved reading as the panel draws it. A value that is not a reading was never read, so it has no time. */
export type Shown = Reading | { at?: undefined; unreadable: true };

/**
 * A saved reading to draw. A time ahead of this window still counts: the
 * reading was taken on the home clock. A value that is not a reading does not.
 */
export function shownReading(value: unknown): Shown | null {
  if (value == null) return null;
  if (!isObject(value) || !isTime(value.at)) return { unreadable: true };
  if (value.unreadable === true) return { at: value.at, unreadable: true };
  if (!Array.isArray(value.runs)) return { at: value.at, unreadable: true };
  return { at: value.at, runs: value.runs as Run[] };
}

export type Group = { taskId: string; runs: Run[] };

/** Runs by task, each group at its first run's place, so the saved order stays. */
export function byTask(runs: Run[]): Group[] {
  const groups = new Map<string, Run[]>();
  for (const run of runs) {
    const listed = groups.get(run.taskId);
    if (listed) listed.push(run);
    else groups.set(run.taskId, [run]);
  }
  return [...groups].map(([taskId, listed]) => ({ taskId, runs: listed }));
}

export function sections(runs: Run[]) {
  return {
    live: runs.filter((run) => run.state === "running" && run.exitedAt === undefined),
    ended: runs.filter((run) => run.exitedAt !== undefined),
    waiting: runs.filter((run) => run.state === "waiting"),
  };
}

/** When the age on a row is counted from. */
export function openSince(run: Run): number {
  return run.exitedAt ?? (run.state === "running" ? run.admitted ?? run.joined : run.joined);
}

/** The longest wait or run in a group. The row shows this, not the first run's time. */
export function longestMs(runs: Run[], now: number): number {
  return runs.reduce((max, run) => Math.max(max, now - openSince(run)), 0);
}
