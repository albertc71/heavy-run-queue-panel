import type { PanelProps } from "@infinitary/contracts";
import { useEffect, useMemo, useState } from "react";
import { foldedSummary, nextChangeIn } from "./folded.ts";
import type { Run } from "./line.ts";
import type { TaskInfo } from "./use-line.ts";

/**
 * Says what the panel holds on its folded rail. It draws nothing and keeps its own clock, so a start line leaving
 * or a wait passing ten minutes never redraws the panel; while the rail is open no timer runs and the host does not draw
 * the summary.
 */
export function FoldedNews({ summarize, runs, tasks, shown, unreadable, collapsed }: {
  summarize: NonNullable<PanelProps["rail"]>["summarize"] | undefined;
  runs: Run[];
  tasks: Map<string, TaskInfo>;
  /** Whether the panel has anything to say; false clears the summary. */
  shown: boolean;
  unreadable: boolean;
  collapsed: boolean;
}) {
  const [tick, setTick] = useState(0);
  const now = Date.now();
  const parts = useMemo(
    () => shown ? foldedSummary(unreadable ? null : runs, now, (id) => tasks.get(id)?.key) : null,
    // The clock is read when a reading, a task or the rail changes, and again at each tick; it is not a dependency.
    [shown, unreadable, runs, tasks, collapsed, tick],
  );
  const said = parts && JSON.stringify(parts);
  useEffect(() => {
    summarize?.(said ? JSON.parse(said) : null);
  }, [summarize, said]);
  useEffect(() => () => summarize?.(null), [summarize]);

  const wait = collapsed && shown && !unreadable ? nextChangeIn(runs, now) : null;
  useEffect(() => {
    if (wait === null) return;
    const timer = setTimeout(() => setTick((value) => value + 1), wait);
    return () => clearTimeout(timer);
  }, [wait, tick, runs]);
  return null;
}
