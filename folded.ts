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

/** A run's start after a long wait. It outlives the run: most runs end within seconds of starting. */
export type Start = { taskId: string; admitted: number; waited: number };

const recent = (start: Start, now: number) => now - start.admitted < NEWS_LINGER_MS;

/** The run that started last after a long wait, if that start is recent. Ties go to the later run in the line. */
export function newestStart(runs: Run[], now: number): Start | undefined {
  let best: Start | undefined;
  for (const { admitted, joined, taskId } of runs) {
    if (admitted === undefined || admitted - joined < NEWS_MIN_WAIT_MS) continue;
    if (!best || admitted >= best.admitted) best = { taskId, admitted, waited: admitted - joined };
  }
  return best && recent(best, now) ? best : undefined;
}

/** The start to say: the newer of the one kept from earlier readings and the newest in this one, while recent. */
export function keepStart(kept: Start | undefined, runs: Run[], now: number): Start | undefined {
  const found = newestStart(runs, now);
  const newest = found && (!kept || found.admitted >= kept.admitted) ? found : kept;
  return newest && recent(newest, now) ? newest : undefined;
}

/**
 * What the folded rail says. `keyOf` names a task. `runs` is null when the reading cannot be read,
 * which keeps its words and says nothing else.
 */
export function foldedSummary(
  runs: Run[] | null,
  now: number,
  start: Start | undefined,
  keyOf: (taskId: string) => string | undefined,
  computer?: string,
  noQueue?: string,
): PanelSummaryPart[] {
  // On rest only: the room beside the title is taken by the counts.
  const named: PanelSummaryPart[] = computer ? [{ text: fit(computer), onRest: true }] : [];
  if (noQueue) return [{ text: fit(noQueue) }, ...named];
  if (!runs) return [{ text: "Can't read runs" }];
  const { live, waiting } = sections(runs);
  const longest = longestMs(waiting, now);
  const parts: PanelSummaryPart[] = [];
  const news = start !== undefined && recent(start, now);
  if (news) parts.push({ line: `started after waiting ${age(start.waited)}`, lead: fit(keyOf(start.taskId) || CLOSED_TASK), tone: "ok" });
  // The host draws whole parts in order in the room the title, the list button and the collapse button leave, and
  // leaves out the first part that does not fit and every part after it. On a 349 px rail that room is 115 px:
  // "2 running · 0 waiting" needs 141 and "12 run · 10 wait" 106, so the counts use the short words to fit side by
  // side. A rail under about 330 px still fits only the first, so the strong waiting count leads once a wait passes
  // ten minutes, and the running count leads otherwise. While a start line shows, the running count, and a waiting
  // count of zero, are said on rest only, to leave the line its room.
  const strong = longest > STRONG_WAIT_MS;
  const run: PanelSummaryPart = { text: `${live.length} run`, ...(news ? { onRest: true } : {}) };
  const wait: PanelSummaryPart = {
    text: `${waiting.length} wait`,
    ...(strong ? { strong: true } : {}),
    ...(news && waiting.length === 0 ? { onRest: true } : {}),
  };
  parts.push(...(strong ? [wait, run] : [run, wait]));
  // The host takes at most three parts, and a start line already names its task.
  if (parts.length < 3) parts.push(...named);
  return parts.map((part) => "text" in part ? { ...part, text: fit(part.text) } : part);
}

/**
 * Milliseconds until the summary read at `now` can next differ with no new reading: the longest wait passing ten
 * minutes, or the start line leaving. Null when neither can.
 */
export function nextChangeIn(runs: Run[], now: number, start: Start | undefined): number | null {
  const { waiting } = sections(runs);
  const waits: number[] = [];
  const longest = longestMs(waiting, now);
  if (waiting.length > 0 && longest <= STRONG_WAIT_MS) waits.push(STRONG_WAIT_MS + 1 - longest);
  if (start && recent(start, now)) waits.push(start.admitted + NEWS_LINGER_MS - now);
  return waits.length ? Math.max(1, Math.min(...waits)) : null;
}
