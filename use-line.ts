import type { PanelComputerResources, PanelProps, PanelStore, PanelTaskBoard, PanelTaskDetail } from "@infinitary/contracts";
import { useEffect, useState } from "react";
import { LINE_KEY, type LiveUsage, type Shown, shownReading } from "./line.ts";
import {
  type ComputerResources,
  type ComputerSize,
  DEFAULT_DISPLAY_SETTINGS,
  DEFAULT_VIEW,
  DEFAULT_WHERE,
  DISPLAY_KEY,
  type DisplaySettings,
  VIEW_KEY,
  type ViewSetting,
  homeComputerResources,
  parseDisplaySettings,
  parseViewSetting,
} from "./words.ts";

/** The line as the server last saved it. A time ahead of this window still shows. */
export function useLine({ store, invoke }: Pick<PanelProps, "store" | "invoke">): Shown | null {
  const [line, setLine] = useState<Shown | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => {
      void store.get(LINE_KEY).then((value) => {
        if (live) setLine(shownReading(value));
      });
    };
    load();
    const stop = store.subscribe((key) => key === LINE_KEY && load());
    // The background read keeps the line fresh even when this ask is refused.
    void invoke("read", null).catch(() => undefined);
    return () => {
      live = false;
      stop();
    };
  }, [store, invoke]);
  return line;
}

type BoardTask = PanelTaskBoard["tasks"][number];
export type TaskInfo = Pick<BoardTask, "id" | "key" | "title" | "shortTitle" | "status" | "priority" | "place">;

const pick = ({ id, key, title, shortTitle, status, priority, place }: BoardTask | PanelTaskDetail): TaskInfo =>
  ({ id, key, title, shortTitle, status, priority, place });

/** The tasks of these ids, closed ones included. Other tasks' changes redraw nothing. */
export function useTasks(reads: PanelProps["reads"], ids: string[]): Map<string, TaskInfo> {
  const [tasks, setTasks] = useState<Map<string, TaskInfo>>(() => new Map());
  const wanted = [...new Set(ids)].sort().join("\n");
  useEffect(() => {
    const found = new Map<string, TaskInfo>();
    const closed = new Map<string, () => void>();
    const open = new Set<string>();
    let shown = "";
    const show = () => {
      const next = JSON.stringify([...found]);
      if (next !== shown) {
        shown = next;
        setTasks(new Map(found));
      }
    };
    const stop = reads.subscribe("tasks.board", { closed: false }, (board: PanelTaskBoard) => {
      open.clear();
      const listed = new Map(board.tasks.map((task) => [task.id, task]));
      for (const id of listed.keys()) open.add(id);
      for (const id of wanted ? wanted.split("\n") : []) {
        const task = listed.get(id);
        if (task) found.set(id, pick(task));
        // The board lists open work only, so a closed task's name is read once by its id.
        else if (!closed.has(id)) {
          found.delete(id);
          closed.set(id, reads.subscribe("tasks.detail", { id }, (task: PanelTaskDetail) => {
            if (!open.has(id)) {
              found.set(id, pick(task));
              show();
            }
          }));
        }
      }
      show();
    });
    return () => {
      stop();
      closed.forEach((end) => end());
    };
  }, [reads, wanted]);
  return tasks;
}

export const PRIORITY = ["Urgent", "High", "Normal", "Low"];

export function priorityOf(task?: TaskInfo): string | undefined {
  return task && PRIORITY[task.priority];
}

export type { ComputerResources, ComputerSize };

/**
 * Subscribe to this computer's resources while Room map, totals, or block details need them;
 * clear stale readings as soon as the subscription stops.
 */
export function useComputerResources(reads: PanelProps["reads"], active: boolean): ComputerResources | null {
  const [resources, setResources] = useState<ComputerResources | null>(null);
  useEffect(() => {
    if (!active) {
      setResources(null);
      return;
    }
    const stop = reads.subscribe("computers.resources", (value: PanelComputerResources) => {
      const next = homeComputerResources(value);
      setResources((prev) => (
        prev && next
        && prev.cpu === next.cpu
        && prev.memoryBytes === next.memoryBytes
        && prev.cpuUsed === next.cpuUsed
        && prev.memoryUsedBytes === next.memoryUsedBytes
          ? prev : next
      ));
    });
    return () => {
      stop();
      setResources(null);
    };
  }, [reads, active]);
  return active ? resources : null;
}

export function useComputerSize(reads: PanelProps["reads"], active: boolean): ComputerSize | null {
  const resources = useComputerResources(reads, active);
  return resources ? { cpu: resources.cpu, memoryBytes: resources.memoryBytes } : null;
}

export function useViewSetting(store: PanelStore): ViewSetting {
  const [setting, setSetting] = useState<ViewSetting>({ view: DEFAULT_VIEW, where: DEFAULT_WHERE });
  useEffect(() => {
    let live = true;
    const load = () => {
      void store.get(VIEW_KEY).then((value) => {
        if (live) setSetting(parseViewSetting(value));
      }).catch(() => {
        if (live) setSetting({ view: DEFAULT_VIEW, where: DEFAULT_WHERE });
      });
    };
    load();
    const stop = store.subscribe((key) => key === VIEW_KEY && load());
    return () => {
      live = false;
      stop();
    };
  }, [store]);
  return setting;
}

export function useDisplaySettings(store: PanelStore): DisplaySettings {
  const [settings, setSettings] = useState<DisplaySettings>(() => parseDisplaySettings(undefined));
  useEffect(() => {
    let live = true;
    const load = () => {
      void store.get(DISPLAY_KEY).then((value) => {
        if (live) setSettings(parseDisplaySettings(value));
      }).catch(() => {
        if (live) setSettings(DEFAULT_DISPLAY_SETTINGS);
      });
    };
    load();
    const stop = store.subscribe((key) => key === DISPLAY_KEY && load());
    return () => {
      live = false;
      stop();
    };
  }, [store]);
  return settings;
}

const LIVE_SAMPLE_MS = 2_000;

/** Polls server.ts every 2s only while a visible surface has running runs. Never persists readings. */
export function useLiveUsage(invoke: PanelProps["invoke"], active: boolean): LiveUsage | null {
  const [usage, setUsage] = useState<LiveUsage | null>(null);
  useEffect(() => {
    if (!active) {
      setUsage(null);
      return;
    }
    let live = true;
    let inFlight = false;
    const poll = () => {
      if (inFlight || !live) return;
      inFlight = true;
      void invoke<LiveUsage>("usage", null)
        .then((next) => {
          if (live && next && typeof next === "object" && "runs" in next) setUsage(next);
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight = false;
        });
    };
    poll();
    const timer = setInterval(poll, LIVE_SAMPLE_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [invoke, active]);
  return active ? usage : null;
}
