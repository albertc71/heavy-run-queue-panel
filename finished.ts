import { type Ended, type Finished, type FinishedWindowId, finishedWindowMs } from "./line.ts";
import { age, ask1, clock } from "./words.ts";

/** The finished runs one surface draws, with the facts its heading and sentence state. */
export type FinishedView = {
  /** Newest first, only those that left the line within the surface's window before `now`. */
  runs: Ended[];
  /** "last hour", "last 6 hours", or "since 2:35 PM" (with the weekday when not today) when the record starts inside the window. */
  span: string;
  /** Whether the window passes an hour, which gives the full list one row per task. */
  longer: boolean;
  /** Whole percent: the median, over runs with a peak reading, of peak memory against the memory asked for. */
  medianPeakPercent?: number;
  /** The longest time a run waited between joining the line and starting. */
  longestWaitMs?: number;
};

/** The rail shows the newest of them; the full list shows all. */
export const RAIL_FINISHED_ROWS = 3;

const WAIT_MINUTE = 60_000;

export function peakShare(run: Ended): number | undefined {
  return run.peakBytes === undefined ? undefined : run.peakBytes / run.demand.memoryBytes;
}

export function median(values: number[]): number | undefined {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function waitedMs(run: Ended): number | undefined {
  return run.joined === undefined ? undefined : Math.max(0, run.admitted - run.joined);
}

const HOUR = 60 * WAIT_MINUTE;

/** since 2:35 PM today; since Thu 4:08 AM on another day. */
export function sinceLabel(from: number, now: number): string {
  const day = (at: number) => new Date(at).toDateString();
  return day(from) === day(now) ? `since ${clock(from)}` : `since ${new Date(from).toLocaleDateString([], { weekday: "short" })} ${clock(from)}`;
}

/**
 * Null when no run ended in the window, so a surface draws nothing. The window is the surface's own, cut to what the
 * saved list was collected for: a list the server has not yet widened says so in its heading instead of claiming more.
 * Every sentence counts the whole window, not only the rows a surface draws.
 */
export function finishedView(finished: Finished | undefined, now: number, setting: FinishedWindowId = "1h"): FinishedView | null {
  if (!finished) return null;
  const window = Math.min(finishedWindowMs(setting), finished.window);
  const since = now - window;
  const runs = finished.runs.filter((run) => run.left >= since);
  if (!runs.length) return null;
  const share = median(runs.flatMap((run) => peakShare(run) ?? []));
  const waits = runs.flatMap((run) => waitedMs(run) ?? []);
  // A list cut inside the window cannot vouch for the part before its first line; all kept always starts where the record does.
  const from = finished.from ?? (window === Infinity ? runs[runs.length - 1].left : undefined);
  const hours = window / HOUR;
  return {
    runs,
    span: from !== undefined && from > since ? sinceLabel(from, now) : hours === 1 ? "last hour" : `last ${hours} hours`,
    longer: window > HOUR,
    ...(share !== undefined ? { medianPeakPercent: Math.round(share * 100) } : {}),
    ...(waits.length ? { longestWaitMs: Math.max(...waits) } : {}),
  };
}

/** One task's finished runs in the window, as the full list's task row sums them. */
export type TaskRow = {
  taskId: string;
  /** Newest first. */
  runs: Ended[];
  lastEnded: number;
  longestWaitMs?: number;
  /** The middle peak over the runs that have one, and the middle ask over all of them, in bytes. */
  typicalPeakBytes?: number;
  typicalAskBytes: number;
};

/** One row per task, the task that ended a run most recently first. `runs` is newest first. */
export function finishedByTask(runs: Ended[]): TaskRow[] {
  const groups = new Map<string, Ended[]>();
  for (const run of runs) {
    const listed = groups.get(run.taskId);
    if (listed) listed.push(run);
    else groups.set(run.taskId, [run]);
  }
  return [...groups].map(([taskId, listed]) => {
    const waits = listed.flatMap((run) => waitedMs(run) ?? []);
    const peaks = listed.flatMap((run) => run.peakBytes ?? []);
    return {
      taskId,
      runs: listed,
      lastEnded: listed[0].left,
      ...(waits.length ? { longestWaitMs: Math.max(...waits) } : {}),
      ...(peaks.length ? { typicalPeakBytes: median(peaks) } : {}),
      typicalAskBytes: median(listed.map((run) => run.demand.memoryBytes)) as number,
    };
  });
}

/** The share of its typical ask a task's typical peak was; the bar's length. */
export const typicalShare = (row: TaskRow): number | undefined =>
  row.typicalPeakBytes === undefined ? undefined : row.typicalPeakBytes / row.typicalAskBytes;

/** 3m, 1h 5m, and <1m for a run that ended within its first minute. */
export function ranLabel(run: Ended): string {
  const ms = run.stopped - run.admitted;
  return ms < WAIT_MINUTE ? "<1m" : age(ms);
}

/** <1m, 2m, 1h 5m; a dash when no run of the task has a recorded wait. A task row's longest wait never says "now". */
export function longestLabel(ms: number | undefined): string {
  return ms === undefined ? "—" : ms < WAIT_MINUTE ? "<1m" : age(ms);
}

/** now, 2m; a dash when the journal no longer holds when the run joined. */
export function waitedLabel(run: Ended): string {
  const ms = waitedMs(run);
  return ms === undefined ? "—" : age(ms);
}

/** The sentence in three parts, so the number can be drawn strong: Peak memory was 37% of what they asked for. */
export const peakSentence = (percent: number) => ["Peak memory was ", `${percent}%`, " of what they asked for."] as const;

export function longestWaitSentence(ms: number): string {
  return ms < WAIT_MINUTE ? "The longest wait was under a minute." : `The longest wait was ${age(ms)}.`;
}

/** 0.9 / 4.0 in GB, with a dash for a peak that was not read. */
export function peakPair(run: Ended): { peak: string; ask: string } {
  return {
    peak: run.peakBytes === undefined ? "—" : ask1(run.peakBytes / 2 ** 30),
    ask: ask1(run.demand.memoryBytes / 2 ** 30),
  };
}

export const showAllFinished = (count: number) => `Show all ${count} finished runs`;

/** How many of a task's newest runs its row opens to before Show all. */
export const TASK_ROW_RUNS = 5;

export const showAllTaskRuns = (count: number, key: string) => `Show all ${count} runs of ${key}`;
