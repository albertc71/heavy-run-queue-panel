/** What a run asked for, or what the computer had left. */
export type Demand = { cpu: number; memoryBytes: number };

/** What let a run start, as the journal's admit line records it: room for it, the computer being idle, or a request to skip the wait. */
export type AdmitBasis = "capacity" | "installed" | "override";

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
  /** Why it started, when the journal still holds its admit line; absent for a waiting run or an unread basis. */
  basis?: AdmitBasis;
};

export type Block = { at: number; free: Demand | null; pressure?: "warning" | "critical" };

/** Default check interval in seconds, matching the "Check every 5 seconds (Default)" option. */
export const DEFAULT_PACE_SECONDS = 5;
export const DEFAULT_PACE_MS = DEFAULT_PACE_SECONDS * 1000;
/** Node and Chromium turn a setTimeout delay past the signed 32-bit limit into 1 ms. */
export const MAX_TIMEOUT_MS = 2_147_483_647;
/** A process scan that takes longer is discarded, so a reading never stands for a slower pass. */
export const SCAN_DEADLINE_MS = 1_500;
/** Minimum history window kept for trends and server-side state, and sample count kept at longer intervals. */
export const TREND_WINDOW_MS = 20_000;
export const TREND_SAMPLES = 10;

/** Positive check interval in milliseconds; floors at 1 ms so timers stay positive and preserves Infinity for huge values. */
export function paceToMs(seconds: number): number {
  const ms = Math.round(seconds * 1000);
  return Number.isFinite(ms) ? Math.max(1, ms) : Number.POSITIVE_INFINITY;
}

/**
 * The longest time two consecutive samples can be apart at a given check interval: one interval plus a scan
 * that used its whole deadline. A longer span means a sample was missed, so CPU is withheld and trends break there.
 */
export function sampleGapMs(intervalMs: number = DEFAULT_PACE_MS): number {
  return intervalMs + SCAN_DEADLINE_MS;
}

/** Trends keep at least 20 s and at least 10 check intervals; the server forgets everything after that much silence. */
export function trendWindowMs(intervalMs: number = DEFAULT_PACE_MS): number {
  return Math.max(TREND_WINDOW_MS, TREND_SAMPLES * intervalMs);
}

/** A panel stops showing a reading older than two missed intervals plus a scan deadline, never showing stale numbers as current. */
export function usageFreshMs(intervalMs: number = DEFAULT_PACE_MS): number {
  return 2 * intervalMs + SCAN_DEADLINE_MS;
}

/**
 * Two surfaces polling at the same interval share one scan when a scan began less than three quarters of an
 * interval ago, while one surface's own ticks still start a fresh scan even when a scan takes a second.
 */
export function minSampleGapMs(intervalMs: number = DEFAULT_PACE_MS): number {
  return Math.floor(intervalMs * 0.75);
}

/** Runs `fn` after `remainingMs`, chaining timeouts at MAX_TIMEOUT_MS so huge intervals never wrap to 1 ms. */
export function scheduleAfter(
  fn: () => void,
  remainingMs: number,
  options?: { unref?: boolean },
): () => void {
  let active = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (left: number) => {
    const delay = Math.min(Math.max(0, left), MAX_TIMEOUT_MS);
    timer = setTimeout(() => {
      if (!active) return;
      if (left > delay) {
        arm(left - delay);
        return;
      }
      timer = undefined;
      fn();
    }, delay);
    if (options?.unref) timer.unref?.();
  };
  arm(remainingMs);
  return () => {
    active = false;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
}

export type PaceGateEffect<T> =
  | { kind: "none" }
  | { kind: "cancel" }
  | { kind: "emit"; value: T | null }
  | { kind: "wait"; delayMs: number };

/**
 * Gates host-pushed readings so once a fresh value is shown, newer fresh readings wait for the chosen check interval
 * (or for a synced per-run usage tick when paired with one). Unavailable readings clear at once, and the first fresh
 * reading after none shows at once.
 */
export function createPaceGate<T>({
  intervalMs = DEFAULT_PACE_MS,
  same,
  synced = false,
}: {
  intervalMs?: number;
  same: (a: T, b: T) => boolean;
  synced?: boolean;
}) {
  let interval = intervalMs;
  let isSynced = synced;
  let shown: T | null = null;
  let shownAt: number | null = null;
  let hasPending = false;
  let pending: T | null = null;

  const commit = (value: T, at: number): PaceGateEffect<T> => {
    shown = value;
    shownAt = at;
    hasPending = false;
    pending = null;
    return { kind: "emit", value };
  };

  const schedulePending = (at: number): PaceGateEffect<T> => {
    if (!hasPending || pending === null || isSynced || shownAt === null) return { kind: "cancel" };
    const elapsed = at - shownAt;
    if (elapsed < 0 || elapsed >= interval) return commit(pending, at);
    return { kind: "wait", delayMs: Math.max(1, interval - elapsed) };
  };

  return {
    shown: () => shown,
    receive(next: T | null, at: number): PaceGateEffect<T> {
      if (next === null) {
        hasPending = false;
        pending = null;
        if (shown === null) return { kind: "cancel" };
        shown = null;
        shownAt = null;
        return { kind: "emit", value: null };
      }
      if (shown === null) return commit(next, at);
      if (same(shown, next)) {
        hasPending = false;
        pending = null;
        return { kind: "cancel" };
      }
      hasPending = true;
      pending = next;
      return schedulePending(at);
    },
    /**
     * Commits any buffered reading when the wait timer fires or a synced usage poll finishes.
     * In standalone mode, an early timer wakeup re-arms the remaining wait instead of redrawing early;
     * in synced mode, useLiveUsage paces ticks so computer resources always flush in lockstep with liveUsage.
     */
    flush(at: number): PaceGateEffect<T> {
      if (!isSynced && shownAt !== null) {
        const elapsed = at - shownAt;
        if (elapsed >= 0 && elapsed < interval) {
          return hasPending && pending !== null && (shown === null || !same(shown, pending))
            ? { kind: "wait", delayMs: Math.max(1, interval - elapsed) }
            : { kind: "none" };
        }
      }
      if (shown !== null) shownAt = at;
      if (!hasPending || pending === null) return { kind: "none" };
      if (shown !== null && same(shown, pending)) {
        hasPending = false;
        pending = null;
        return { kind: "none" };
      }
      return commit(pending, at);
    },
    setInterval(nextMs: number, at: number): PaceGateEffect<T> {
      interval = nextMs;
      return schedulePending(at);
    },
    setSynced(nextSynced: boolean, at: number): PaceGateEffect<T> {
      if (isSynced === nextSynced) return { kind: "none" };
      isSynced = nextSynced;
      return schedulePending(at);
    },
  };
}

/**
 * Monotonic pacing clock that advances with performance.now() and also reflects large forward wall-clock jumps
 * (such as wake from system sleep or fixed-clock test jumps) while ignoring 1 ms wall-clock rounding and backward steps.
 */
export function createPaceClock(
  readPerf: () => number = () => performance.now(),
  readWall: () => number = () => Date.now(),
  jumpThresholdMs = 50,
): () => number {
  let prevPerf: number | null = null;
  let baseWall = 0;
  let wallOffset = 0;
  let clockMs = 0;
  return () => {
    const perf = readPerf();
    const wall = readWall();
    if (prevPerf === null) {
      prevPerf = perf;
      baseWall = wall;
      clockMs = perf;
      wallOffset = -perf;
      return clockMs;
    }
    const dPerf = perf - prevPerf;
    prevPerf = perf;
    if (dPerf > 0) clockMs += dPerf;
    const wallElapsed = wall - baseWall;
    const wallAhead = wallElapsed - (clockMs + wallOffset);
    if (wallAhead > jumpThresholdMs) {
      clockMs += wallAhead;
    } else if (wallAhead < 0) {
      wallOffset = wallElapsed - clockMs;
    }
    return clockMs;
  };
}

export type RunUsage = {
  /**
   * Processor equivalents in use: the sum, over the run's programs in any process group, of the CPU time each used
   * since the last check divided by the time that was measured over. It includes what a program that ended since left
   * with the one that collected it, but on a Mac, which does not say, leaves that out (LiveUsage.endedLeftOut). Null when
   * unavailable, and when other parts of it are known to be missing.
   */
  cpu: number | null;
  /** The longest of those times, at most the longest gap its sampler allows between two checks; null with cpu. */
  windowMs: number | null;
  /** Summed resident memory bytes across the run's living programs; null when unavailable. */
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
  /** In-memory recent history per run ID, oldest first. Never saved to disk. */
  history: Record<string, UsagePoint[]>;
  /** CPU leaves out what a program used between the last check and its end, so a run of many short programs reads low. */
  endedLeftOut?: true;
};

/** A run that was admitted and has since left the line, as the journal recorded it. */
export type Ended = {
  /** The hold's id; in a saved record, its shortest prefix of at least 8 characters that no other run in the record shares. */
  id: string;
  taskId: string;
  demand: Demand;
  /** When its task joined the line; absent when the journal tail no longer holds that record. */
  joined?: number;
  admitted: number;
  /** When its program ended: the exited record, otherwise when it left the line. */
  stopped: number;
  /** When it left the line. The window the Finished section keeps counts from this time. */
  left: number;
  /** The most memory it held: the release record's reading, otherwise the exited record's. Absent without a reading. */
  peakBytes?: number;
};

const HOUR_MS = 60 * 60_000;

/** How far back a surface's Finished section reaches. All kept is everything the journal still holds. */
export type FinishedWindowId = "1h" | "6h" | "12h" | "24h" | "all";

export const FINISHED_WINDOW_OPTIONS: { id: FinishedWindowId; label: string; ms: number; note?: string }[] = [
  { id: "1h", label: "1 h", ms: HOUR_MS, note: "Default" },
  { id: "6h", label: "6 h", ms: 6 * HOUR_MS },
  { id: "12h", label: "12 h", ms: 12 * HOUR_MS },
  { id: "24h", label: "24 h", ms: 24 * HOUR_MS },
  { id: "all", label: "All kept", ms: Infinity },
];

export const DEFAULT_FINISHED_WINDOW: FinishedWindowId = "1h";

/** The window in milliseconds; Infinity for All kept. */
export const finishedWindowMs = (id: FinishedWindowId): number =>
  FINISHED_WINDOW_OPTIONS.find((option) => option.id === id)?.ms ?? HOUR_MS;

/**
 * Runs that left the line within `window` before the read, newest first, and what the list vouches for. The server
 * keeps the widest window any surface shows; each surface keeps the part of it that falls inside its own.
 */
export type Finished = {
  /** The earliest time the list vouches for: where the journal starts, or after the oldest run dropped to fit the store. */
  from?: number;
  /** The window these runs were collected for, in milliseconds; Infinity for all the journal holds. */
  window: number;
  runs: Ended[];
};

/** `incomplete`: the runs came from Infinitary's log, and its numbers do not vouch for all of them. */
export type Reading = { at: number; runs: Run[]; incomplete?: true } | { at: number; unreadable: true };

/** The finished runs live under a key of their own, so a queue change never rewrites them. */
export const FINISHED_KEY = "finished:1";

/** Under the panel store's 256 KiB cap on one value, with room for the record's own words. */
export const FINISHED_BUDGET_BYTES = 200_000;

/** A new key, so a reading saved by the previous panel is not drawn as this shape. */
export const LINE_KEY = "line:2";

export const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object";

/** Whether a reading taken at `at` may still be shown at `now`: not ahead of it and within the freshness window for `intervalMs`. */
export function isFreshAt(at: number, now: number, intervalMs: number = DEFAULT_PACE_MS): boolean {
  const ageMs = now - at;
  return ageMs >= 0 && ageMs <= usageFreshMs(intervalMs);
}

const isMetric = (value: unknown): value is number | null =>
  value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0);

/** A run's reading as part of a reply taken at `at`: the sampler stamps every run with its reply's time. */
export function asRunUsage(value: unknown, at: number, maxGapMs: number): RunUsage | null {
  if (!isObject(value) || value.at !== at) return null;
  const { cpu, windowMs, memoryBytes } = value;
  if (!isMetric(cpu) || !isMetric(memoryBytes) || !isMetric(windowMs)) return null;
  // A CPU reading always names its longest measurement span; a longer one than allowed means a check was missed.
  if ((cpu === null) !== (windowMs === null) || (windowMs !== null && windowMs > maxGapMs)) return null;
  return { cpu, windowMs, memoryBytes, at: value.at };
}

function asTrend(value: unknown): UsagePoint[] | null {
  if (!Array.isArray(value)) return null;
  const points: UsagePoint[] = [];
  for (const entry of value) {
    if (!isObject(entry) || typeof entry.at !== "number" || !Number.isFinite(entry.at)) return null;
    if (!isMetric(entry.cpu) || !isMetric(entry.memoryBytes)) return null;
    // Oldest first, one point per sample.
    if (points.length > 0 && entry.at <= points[points.length - 1].at) return null;
    points.push({ at: entry.at, cpu: entry.cpu, memoryBytes: entry.memoryBytes });
  }
  return points;
}

/**
 * A usage reply as a panel may draw it, or null when it is not a fresh reading. A run whose reading is malformed or
 * not from this reply is left out, so it expires with the reply, and a trend that is not a list of readings is
 * dropped, so one bad entry cannot stop the others.
 */
export function parseLiveUsage(value: unknown, now: number, intervalMs: number = DEFAULT_PACE_MS): LiveUsage | null {
  if (!isObject(value) || typeof value.at !== "number" || !isFreshAt(value.at, now, intervalMs)) return null;
  if (typeof value.supported !== "boolean" || !isObject(value.runs) || !isObject(value.history)) return null;
  const maxGapMs = sampleGapMs(intervalMs);
  const runs: Record<string, RunUsage> = {};
  for (const [id, entry] of Object.entries(value.runs)) {
    const reading = asRunUsage(entry, value.at, maxGapMs);
    if (reading) runs[id] = reading;
  }
  const history: Record<string, UsagePoint[]> = {};
  for (const [id, entry] of Object.entries(value.history)) {
    const trend = asTrend(entry);
    if (trend) history[id] = trend;
  }
  return { at: value.at, supported: value.supported, runs, history, ...(value.endedLeftOut === true ? { endedLeftOut: true } : {}) };
}

export function isTime(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 8.64e15;
}

export function asBasis(value: unknown): AdmitBasis | undefined {
  return value === "capacity" || value === "installed" || value === "override" ? value : undefined;
}

/** A run that is running because its wait was skipped. Capacity, installed and unread bases show nothing. */
export function skippedWait(run: Run): boolean {
  return run.state === "running" && run.basis === "override";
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
  if (stored.unreadable === true || !Array.isArray(stored.runs) || stored.incomplete !== reading.incomplete) return;
  return JSON.stringify(stored.runs) === JSON.stringify(reading.runs) ? stored as Reading : undefined;
}

/** A saved reading as the panel draws it. A value that is not a reading was never read, so it has no time. */
export type Shown = Reading | { at?: undefined; unreadable: true };

const isPeak = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/**
 * The saved list. Times are whole milliseconds counted from `base`, the oldest run's end, and each run is one array:
 * id, task and size (indexes into `tasks` and `sizes`), end, end less stop, run time, wait (-1 when the journal lost
 * its start) and peak (-1 without a reading). A run is about 55 bytes against 222 as plain objects.
 */
export type Packed = {
  v: 1;
  window: number | "all";
  from?: number;
  base: number;
  tasks: string[];
  sizes: [number, number][];
  runs: number[][];
};

type Row = [string, number, number, number, number, number, number, number];

/** The shortest prefix length, from 8, at which no two ids of the list share a prefix. */
function idLength(ids: string[]): number {
  const longest = ids.reduce((most, id) => Math.max(most, id.length), 0);
  for (let length = 8; length < longest; length++) {
    if (new Set(ids.map((id) => id.slice(0, length))).size === ids.length) return length;
  }
  return longest;
}

/** Exported so tests can size a whole list without the trimming search. */
export function pack(finished: Finished, runs: Ended[], from: number | undefined): Packed {
  const length = idLength(runs.map((run) => run.id));
  const tasks = new Map<string, number>();
  const sizes = new Map<string, number>();
  const base = runs.length ? runs[runs.length - 1].left : 0;
  const rows = runs.map((run): Row => {
    const size = `${run.demand.cpu}\0${run.demand.memoryBytes}`;
    if (!tasks.has(run.taskId)) tasks.set(run.taskId, tasks.size);
    if (!sizes.has(size)) sizes.set(size, sizes.size);
    return [
      run.id.slice(0, length), tasks.get(run.taskId)!, sizes.get(size)!, run.left - base, run.left - run.stopped,
      run.stopped - run.admitted, run.joined === undefined ? -1 : run.admitted - run.joined, run.peakBytes ?? -1,
    ];
  });
  return {
    v: 1,
    window: Number.isFinite(finished.window) ? finished.window : "all",
    ...(from !== undefined ? { from } : {}),
    base,
    tasks: [...tasks.keys()],
    sizes: [...sizes.keys()].map((key) => key.split("\0").map(Number) as [number, number]),
    runs: rows,
  };
}

/**
 * The list as the store keeps it, and what that list vouches for. A list that would pass the budget drops its oldest
 * runs, never splitting runs that ended together, and then vouches only from just after the newest run it dropped.
 */
export function packFinished(finished: Finished, budgetBytes: number = FINISHED_BUDGET_BYTES): { value: Packed; finished: Finished } {
  const { runs } = finished;
  // The size the store counts is the UTF-8 bytes of the whole value, its cutoff included.
  const encoder = new TextEncoder();
  const candidate = (count: number) => {
    const whole = count === runs.length;
    const from = whole ? finished.from : Math.max(finished.from ?? 0, runs[count].left + 1);
    const kept = whole ? finished : { ...finished, from, runs: runs.slice(0, count) };
    const value = pack(kept, kept.runs, from);
    return { value, finished: kept, bytes: encoder.encode(JSON.stringify(value)).length };
  };
  const all = candidate(runs.length);
  if (all.bytes <= budgetBytes) return all;
  // The largest count that fits, found by halving: the size grows with the count.
  let low = 0;
  let high = runs.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (candidate(middle).bytes <= budgetBytes) low = middle;
    else high = middle - 1;
  }
  // Runs that ended together are kept or dropped together; fewer runs only shrink the list.
  let count = low;
  while (count > 0 && runs[count - 1].left === runs[count].left) count--;
  return candidate(count);
}

/**
 * The finished runs of a saved list, or undefined when it is not a list this panel wrote. One run that is not the shape
 * this panel writes drops that run alone, so a damaged entry never hides the rest. The ids of a saved list are prefixes.
 */
export function unpackFinished(value: unknown): Finished | undefined {
  if (!isObject(value) || value.v !== 1 || !Array.isArray(value.runs) || !Array.isArray(value.tasks) || !Array.isArray(value.sizes)) return undefined;
  const window = value.window === "all" ? Infinity : value.window;
  if (typeof window !== "number" || !(window > 0) || !isTime(value.base)) return undefined;
  const runs: Ended[] = [];
  const seen = new Set<string>();
  for (const row of value.runs) {
    if (!Array.isArray(row) || row.length !== 8) continue;
    const [id, task, size, ended, gap, ran, waited, peak] = row;
    const taskId = typeof task === "number" ? value.tasks[task] : undefined;
    const sized = typeof size === "number" ? value.sizes[size] : undefined;
    const demand = Array.isArray(sized) ? asDemand({ cpu: sized[0], memoryBytes: sized[1] }) : null;
    if (typeof id !== "string" || !id || seen.has(id) || typeof taskId !== "string" || !taskId.trim() || !demand || demand.memoryBytes <= 0) continue;
    if (![ended, gap, ran, waited, peak].every(Number.isSafeInteger) || ran < 0 || waited < -1 || peak < -1) continue;
    const left = value.base + ended;
    const stopped = left - gap;
    const admitted = stopped - ran;
    const joined = waited < 0 ? undefined : admitted - waited;
    if (!isTime(left) || !isTime(stopped) || !isTime(admitted) || (joined !== undefined && !isTime(joined))) continue;
    seen.add(id);
    runs.push({
      id, taskId, demand, ...(joined !== undefined ? { joined } : {}), admitted, stopped, left, ...(peak >= 0 ? { peakBytes: peak } : {}),
    });
  }
  return { ...(isTime(value.from) ? { from: value.from } : {}), window, runs };
}

/**
 * A saved reading to draw. A time ahead of this window still counts: the
 * reading was taken on the home clock. A value that is not a reading does not.
 */
export function shownReading(value: unknown): Shown | null {
  if (value == null) return null;
  if (!isObject(value) || !isTime(value.at)) return { unreadable: true };
  if (value.unreadable === true) return { at: value.at, unreadable: true };
  if (!Array.isArray(value.runs)) return { at: value.at, unreadable: true };
  return { at: value.at, runs: value.runs as Run[], ...(value.incomplete === true ? { incomplete: true } : {}) };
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

/** The memory each task's running runs hold. A run of unknown size counts nothing. */
export function heldByTask(running: { taskId: string; demand: Demand | undefined }[]): Map<string, number> {
  const held = new Map<string, number>();
  for (const { taskId, demand } of running) held.set(taskId, (held.get(taskId) ?? 0) + (demand?.memoryBytes ?? 0));
  return held;
}

/** Infinitary's rule for which of two waiting runs starts first. Runs that tie start in the order they joined. */
export function compareStart(a: { priority: number; holds: number }, b: { priority: number; holds: number }): number {
  return a.priority - b.priority || a.holds - b.holds;
}

/** The waiting run Infinitary most recently recorded as first in line but unable to start. */
export function lastBlocked(waiting: Run[]): Run | undefined {
  let last: Run | undefined;
  for (const run of waiting) if (run.block && run.block.at > (last?.block?.at ?? -1)) last = run;
  return last;
}

/**
 * The waiting runs in the order Infinitary starts them, next first: the more urgent task, then the task whose running
 * runs hold less memory, then the saved order, which is the order they joined. A run whose task has no known priority
 * has no known place, so it goes after the others in saved order, and `unknown` counts such runs.
 *
 * Infinitary counts a run that used more than it asked for by that use, which it neither saves nor shows a panel, so two
 * tasks of one priority that both hold memory can compare the other way round here. The run it last recorded as first
 * but unable to start settles that for the first place: its task then holds the least of them.
 */
export function startOrder(runs: Run[], priorityOf: (taskId: string) => number | undefined): { waiting: Run[]; unknown: number } {
  const { live, waiting } = sections(runs);
  const held = heldByTask(live);
  const first = lastBlocked(waiting);
  if (first && held.has(first.taskId)) held.set(first.taskId, Number.MIN_VALUE);
  const known: { run: Run; priority: number; holds: number }[] = [];
  const unknown: Run[] = [];
  for (const run of waiting) {
    const priority = priorityOf(run.taskId);
    if (priority === undefined) unknown.push(run);
    else known.push({ run, priority, holds: held.get(run.taskId) ?? 0 });
  }
  // The sort is stable, so runs that tie keep their saved order.
  known.sort(compareStart);
  return { waiting: [...known.map(({ run }) => run), ...unknown], unknown: unknown.length };
}

export function totalDemand(runs: Run[]): Demand {
  let cpu = 0;
  let memoryBytes = 0;
  for (const { demand } of runs) {
    cpu += demand.cpu;
    memoryBytes += demand.memoryBytes;
  }
  return { cpu, memoryBytes };
}

/** When the age on a row is counted from. */
export function openSince(run: Run): number {
  return run.exitedAt ?? (run.state === "running" ? run.admitted ?? run.joined : run.joined);
}

/** Whether two values read from JSON hold the same. Many times faster than writing both as text, on every run of a long line. */
function sameContent(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length
    && keys.every((key) => Object.hasOwn(b, key) && sameContent((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/**
 * `next`, with prior's own object for each item prior held under the same id with the same content, so a drawing memoized
 * on that object stands. When nothing changed it is `prior` itself. Each prior object is given back once at most: two
 * items under one id stay two objects, because the drawing tells rows apart by object.
 */
export function keepUnchanged<T extends { id?: string }>(prior: T[], next: T[]): T[] {
  const held = new Map(prior.flatMap((item) => item.id ? [[item.id, item] as const] : []));
  const kept = next.map((item) => {
    const was = item.id ? held.get(item.id) : undefined;
    if (!was || !sameContent(was, item)) return item;
    held.delete(item.id!);
    return was;
  });
  return kept.length === prior.length && kept.every((item, index) => item === prior[index]) ? prior : kept;
}

/** The longest wait or run in a group. The row shows this, not the first run's time. */
export function longestMs(runs: Run[], now: number): number {
  return runs.reduce((max, run) => Math.max(max, now - openSince(run)), 0);
}

/**
 * The rows a short list draws, as places in the line from 0. `all` says every row ends above the panel's foot with no
 * link, `front` how many from the top do with the link under them, and `fits` whether just these rows and the link do.
 * The next row always shows, and so does `open`, the row of the task on screen (-1 when it is not waiting), which takes
 * the last row's place when it is further down.
 */
export function shortRows(total: number, open: number, all: boolean, front: number, fits: (shown: number[]) => boolean): number[] {
  const top = (count: number) => Array.from({ length: count }, (_, index) => index);
  if (all || total === 0) return top(total);
  const count = Math.min(total, Math.max(1, front));
  if (open < count) return top(count);
  let above = count;
  while (above > 1 && !fits([...top(above), open])) above -= 1;
  return [...top(above), open];
}
