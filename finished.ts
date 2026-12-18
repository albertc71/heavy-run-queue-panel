import { type Ended, FINISHED_WINDOW_MS, type Finished } from "./line.ts";
import { age, ask1, clock } from "./words.ts";

/** The finished runs one surface draws, with the facts its heading and sentence state. */
export type FinishedView = {
  /** Newest first, only those that left the line within the hour before `now`. */
  runs: Ended[];
  /** "last hour", or "since 2:35 PM" when the journal tail starts inside the hour. */
  span: string;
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

/** Null when no run ended in the hour, so a surface draws nothing. */
export function finishedView(finished: Finished | undefined, now: number): FinishedView | null {
  if (!finished) return null;
  const since = now - FINISHED_WINDOW_MS;
  const runs = finished.runs.filter((run) => run.left >= since);
  if (!runs.length) return null;
  const share = median(runs.flatMap((run) => peakShare(run) ?? []));
  const waits = runs.flatMap((run) => waitedMs(run) ?? []);
  return {
    runs,
    // A journal that is cut inside the hour cannot vouch for the part before its first line.
    span: finished.from !== undefined && finished.from > since ? `since ${clock(finished.from)}` : "last hour",
    ...(share !== undefined ? { medianPeakPercent: Math.round(share * 100) } : {}),
    ...(waits.length ? { longestWaitMs: Math.max(...waits) } : {}),
  };
}

/** 3m, 1h 5m, and <1m for a run that ended within its first minute. */
export function ranLabel(run: Ended): string {
  const ms = run.stopped - run.admitted;
  return ms < WAIT_MINUTE ? "<1m" : age(ms);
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
