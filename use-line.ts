import type { PanelProps, PanelTaskBoard } from "@infinitary/contracts";
import { useEffect, useRef, useState } from "react";
import { LINE_KEY, type LineReading, asLineReading } from "./line";

/** The saved line as the server last kept it, asking for a fresh read once on open. */
export function useLine(store: PanelProps["store"], invoke: PanelProps["invoke"], collapsed = false): LineReading | null {
  const [line, setLine] = useState<LineReading | null>(null);
  useEffect(() => {
    let live = true;
    let revision = 0;
    const read = () => {
      const current = ++revision;
      void store.get(LINE_KEY).then((value) => {
        if (live && current === revision) setLine(asLineReading(value));
      });
    };
    read();
    const stop = store.subscribe((key) => key === LINE_KEY && read());
    return () => {
      live = false;
      stop();
    };
  }, [store]);

  // The host keeps the rail mounted while collapsed, including on a cold start.
  const mounted = useRef(false);
  useEffect(() => {
    if (mounted.current && collapsed) return;
    mounted.current = true;
    try {
      void Promise.resolve(invoke("read", null)).catch(() => undefined);
    } catch {
      // The background read keeps the line fresh even when this ask is refused.
    }
  }, [invoke, collapsed]);
  return line;
}

type BoardTask = PanelTaskBoard["tasks"][number];
export type TaskInfo = Pick<BoardTask, "id" | "key" | "title" | "status" | "priority" | "place">;

export function useTasks(reads: PanelProps["reads"]): Map<string, TaskInfo> {
  const [tasks, setTasks] = useState<Map<string, TaskInfo>>(() => new Map());
  useEffect(
    () =>
      reads.subscribe("tasks.board", { closed: false }, (board: PanelTaskBoard) => {
        setTasks(new Map(board.tasks.map(({ id, key, title, status, priority, place }) =>
          [id, { id, key, title, status, priority, place }])));
      }),
    [reads],
  );
  return tasks;
}

export function priorityOf(task?: TaskInfo): string | undefined {
  if (task && Number.isInteger(task.priority)) return ["Urgent", "High", "Normal", "Low"][task.priority];
}

/** The clock ages are told by, moved on each minute. */
export function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
