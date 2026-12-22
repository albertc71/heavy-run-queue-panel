import type { PanelProps } from "@infinitary/contracts";
import { useEffect, useRef, useState } from "react";
import { type Start, foldedSummary, keepStart, nextChangeIn } from "./folded.ts";
import type { Run } from "./line.ts";
import type { TaskInfo } from "./use-line.ts";
import { stoppedSummary } from "./words.ts";

/**
 * Says what the panel holds on its folded rail. It draws nothing and keeps its own clock, so a start line leaving
 * or a wait passing ten minutes never redraws the panel; while the rail is open no timer runs and the host does not
 * draw the summary. A start is kept here, not read from the line each time, because its run usually ends and leaves
 * the line within seconds, and the line still has two minutes to say.
 */
export function FoldedNews({ summarize, runs, tasks, shown, unreadable, stoppedAt, collapsed, computer, noQueue }: {
  summarize: NonNullable<PanelProps["rail"]>["summarize"] | undefined;
  runs: Run[];
  tasks: Map<string, TaskInfo>;
  /** Whether the panel has anything to say beyond a recent start; false clears the summary. */
  shown: boolean;
  unreadable: boolean;
  /** When the queue was last read, while the background process is stopped. */
  stoppedAt: number | undefined;
  collapsed: boolean;
  /** The paired computer these runs are on; left out for the home's own. */
  computer?: string;
  /** Said in place of plain counts while there is no queue to count, or an empty one may be missing runs. */
  noQueue?: string;
}) {
  const [tick, setTick] = useState(0);
  const kept = useRef<Start>();
  // The board forgets a task once its runs leave the line, but its start line still needs the key.
  const keyed = useRef<{ taskId: string; key: string }>();
  // The parts and the timer come from this one reading of the clock, so a render between two changes cannot skip one.
  const now = Date.now();
  kept.current = keepStart(kept.current, runs, now);
  const start = unreadable ? undefined : kept.current;
  const key = start && tasks.get(start.taskId)?.key;
  if (start && key) keyed.current = { taskId: start.taskId, key };
  const keyOf = (id: string) => tasks.get(id)?.key ?? (keyed.current?.taskId === id ? keyed.current.key : undefined);
  const parts = stoppedAt !== undefined ? stoppedSummary(stoppedAt, now)
    : shown || start ? foldedSummary(unreadable ? null : runs, now, start, keyOf, computer, noQueue) : null;
  const said = parts && JSON.stringify(parts);
  useEffect(() => {
    summarize?.(said ? JSON.parse(said) : null);
  }, [summarize, said]);
  useEffect(() => () => summarize?.(null), [summarize]);

  const wait = collapsed && parts && !unreadable ? nextChangeIn(runs, now, start) : null;
  useEffect(() => {
    if (wait === null) return;
    const timer = setTimeout(() => setTick((value) => value + 1), wait);
    return () => clearTimeout(timer);
  }, [wait, tick]);
  return null;
}
