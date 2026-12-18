import type { PanelSummaryPart } from "@infinitary/contracts";
import { type Run, longestMs, sections } from "./line.ts";
import { CLOSED_TASK, age } from "./words.ts";

/** The host draws at most this many characters of a part's text or lead. */
export const PART_MAX = 32;
/** A start is news only after a wait this long, and for this long after the run started. */
export const NEWS_MIN_WAIT_MS = 60_000;
export const NEWS_LINGER_MS = 2 * 60_000;
/** The waiting part turns strong once the longest wait is over this. */
export const STRONG_WAIT_MS = 10 * 60_000;

const fit = (text: string) => text.length <= PART_MAX ? text : `${text.slice(0, PART_MAX - 1)}…`;

/** The run that started last after a long wait, if that start is recent. Ties go to the later run in the line. */
function newestStart(runs: Run[], now: number): Run | undefined {
  let best: Run | undefined;
  for (const run of runs) {
    const { admitted } = run;
    if (admitted === undefined || admitted - run.joined < NEWS_MIN_WAIT_MS || now - admitted >= NEWS_LINGER_MS) continue;
    if (!best || admitted >= best.admitted!) best = run;
  }
  return best;
}

function startLine(run: Run, key: string): PanelSummaryPart {
  const waited = run.admitted! - run.joined;
  const words = `started after waiting ${age(waited)}`;
  // Hours of waiting can push the line past the cap, so it then gives the hours alone.
  const line = words.length <= PART_MAX ? words : fit(`started after waiting ${age(waited).split(" ")[0]}`);
  return { line, lead: fit(key), tone: "ok" };
}

/**
 * What the folded rail says. `keyOf` names a run's task. `runs` is null when the reading cannot be read,
 * which keeps its words and says nothing else.
 */
export function foldedSummary(
  runs: Run[] | null,
  now: number,
  keyOf: (taskId: string) => string | undefined,
): PanelSummaryPart[] {
  if (!runs) return [{ text: "Can't read runs" }];
  const { live, waiting } = sections(runs);
  const longest = longestMs(waiting, now);
  const parts: PanelSummaryPart[] = [];
  const start = newestStart(runs, now);
  if (start) parts.push(startLine(start, keyOf(start.taskId) || CLOSED_TASK));
  parts.push({ text: `${live.length} running` });
  parts.push({ text: `${waiting.length} waiting`, ...(longest > STRONG_WAIT_MS ? { strong: true } : {}) });
  if (waiting.length > 0) parts.push({ text: `longest ${longest < 60_000 ? "<1m" : age(longest)}` });
  return parts.map((part) => "text" in part ? { ...part, text: fit(part.text) } : part);
}

/**
 * Milliseconds until the summary read at `now` can next differ with no new reading: the minute the longest
 * wait is counted in, the moment it passes ten minutes, or the start line leaving. Null when none can.
 */
export function nextChangeIn(runs: Run[], now: number): number | null {
  const { waiting } = sections(runs);
  const waits: number[] = [];
  const longest = longestMs(waiting, now);
  if (waiting.length > 0) {
    waits.push(60_000 - (longest % 60_000));
    if (longest <= STRONG_WAIT_MS) waits.push(STRONG_WAIT_MS + 1 - longest);
  }
  const start = newestStart(runs, now);
  if (start) waits.push(start.admitted! + NEWS_LINGER_MS - now);
  return waits.length ? Math.max(1, Math.min(...waits)) : null;
}
