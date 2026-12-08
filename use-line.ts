import type { PanelComputerResources, PanelProps, PanelTaskBoard } from "@infinitary/contracts";
import { useEffect, useState } from "react";
import { LINE_KEY, type LineReading, asLineReading } from "./line";

/** The saved line as the server last kept it, asking for a fresh read once on open. */
export function useLine(store: PanelProps["store"], invoke: PanelProps["invoke"]): LineReading | null {
  const [line, setLine] = useState<LineReading | null>(null);
  useEffect(() => {
    let live = true;
    const read = () =>
      void store.get(LINE_KEY).then((value) => {
        if (live) setLine(asLineReading(value));
      });
    read();
    const stop = store.subscribe((key) => key === LINE_KEY && read());
    try {
      void Promise.resolve(invoke("read", null)).catch(() => undefined);
    } catch {
      // The background read keeps the line fresh even when this ask is refused.
    }
    return () => {
      live = false;
      stop();
    };
  }, [store, invoke]);
  return line;
}

export type TaskName = { key: string; title: string };

/** Open tasks by id, for naming each run by its task's key and title. */
export function useTaskNames(reads: PanelProps["reads"]): Map<string, TaskName> {
  const [names, setNames] = useState<Map<string, TaskName>>(() => new Map());
  useEffect(
    () =>
      reads.subscribe("tasks.board", { closed: false }, (board: PanelTaskBoard) => {
        setNames(new Map(board.tasks.map((task) => [task.id, { key: task.key, title: task.title }])));
      }),
    [reads],
  );
  return names;
}

/** Whether this computer has a CPU and RAM reading; without one the 1st run waits for it. */
export function useHasReading(reads: PanelProps["reads"]): boolean {
  const [has, setHas] = useState(true);
  useEffect(
    () =>
      reads.subscribe("computers.resources", (value: PanelComputerResources) => {
        const home = value.computers.find((computer) => computer.computerId === null);
        setHas(home?.reading.status === "fresh");
      }),
    [reads],
  );
  return has;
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

export function nameOf(names: Map<string, TaskName>, taskId: string): TaskName {
  return names.get(taskId) ?? { key: taskId, title: taskId };
}
