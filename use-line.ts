import type { PanelComputerResources, PanelProps, PanelStore, PanelTaskBoard, PanelTaskDetail } from "@infinitary/contracts";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type ComputerPacer,
  type ComputerPacerSnapshot,
  type ComputerReadingStatus,
  type ComputerSummary,
  type MemoryPressure,
  type PairedReading,
  createComputerPacer,
  formatKeptComputer,
  parseKeptComputer,
  sameComputerResources,
  sameComputerSummaryList,
  samePacerSnapshot,
  samePairedReading,
} from "./computers.ts";
import { type FinishedView, finishedView } from "./finished.ts";
import { type Focus, LAST_VIEWED_KEY, type LastViewed, focusOf, lastViewedUnder, parseLastViewed } from "./focus.ts";
import {
  DEFAULT_PACE_MS,
  type Ended,
  FINISHED_KEY,
  type Finished,
  type FinishedWindowId,
  LINE_KEY,
  type LiveUsage,
  type PaceGateEffect,
  SCAN_DEADLINE_MS,
  type Shown,
  createPaceClock,
  createPaceGate,
  isFreshAt,
  keepUnchanged,
  paceToMs,
  parseLiveUsage,
  type Run,
  sampleGapMs,
  scheduleAfter,
  sections,
  shownReading,
  unpackFinished,
  usageFreshMs,
} from "./line.ts";
import { NO_NATIVE, nativeQueues } from "./paired.ts";
import type { NativeReading } from "./use-paired.ts";
import { askRefused, isStopped } from "./stopped.ts";
import {
  type ComputerResources,
  type ComputerSize,
  DEFAULT_DISPLAY_SETTINGS,
  DEFAULT_SECONDS,
  DEFAULT_VIEW,
  DEFAULT_WHERE,
  DISPLAY_KEYS,
  HELPER_RUNS_KEY,
  type DisplaySettings,
  PACE_KEY,
  VIEW_KEY,
  type ViewSetting,
  homeComputerResources,
  isOld,
  loadDisplaySettings,
  paceSeconds,
  parseViewSetting,
} from "./words.ts";

/**
 * When the queue was last read, while the background process is stopped; undefined while it works. Once the saved queue
 * is old, asks each minute whether the process answers, on a folded rail too, where nothing else calls it.
 */
export function useStopped({ store, invoke }: Pick<PanelProps, "store" | "invoke">, line: Shown | null, now: number): number | undefined {
  const at = line?.at;
  const old = isOld(at, now);
  const [refusedAt, setRefusedAt] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (!old) return;
    let live = true;
    void askRefused({ store, invoke }).then((refused) => {
      if (live && refused !== null) setRefusedAt(refused);
    });
    return () => {
      live = false;
    };
  }, [store, invoke, at, old, now]);
  return isStopped(at, refusedAt, now) ? at : undefined;
}

/** The line as the server last saved it. A time ahead of this window still shows. */
export function useLine({ store, invoke }: Pick<PanelProps, "store" | "invoke">): Shown | null {
  const [line, setLine] = useState<Shown | null>(null);
  useEffect(() => {
    let live = true;
    let prior: Shown | null = null;
    let savedRuns: string | undefined;
    const load = () => {
      void store.get(LINE_KEY).then((value) => {
        if (!live) return;
        const next = shownReading(value);
        // A saved heartbeat can advance the reading time without changing any of the JSON run records.
        if (next && "runs" in next) {
          const serialized = JSON.stringify(next.runs);
          if (prior && "runs" in prior) {
            if (serialized === savedRuns && next.at === prior.at && next.incomplete === prior.incomplete) return;
            // Keeping the old objects keeps every memoized drawing of them.
            next.runs = serialized === savedRuns ? prior.runs : keepUnchanged(prior.runs, next.runs);
          }
          savedRuns = serialized;
        } else {
          savedRuns = undefined;
        }
        prior = next;
        setLine(next);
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

const NO_RUNS: Run[] = [];

/**
 * The finished list the server saved under its own key, read only while a surface shows it. It is saved only when it
 * changes, so a reading of the queue never reaches it, and a saved list equal to the one drawn keeps its object.
 */
export function useFinishedList(store: PanelProps["store"], on: boolean): Finished | undefined {
  const [list, setList] = useState<Finished | undefined>(undefined);
  useEffect(() => {
    if (!on) {
      setList(undefined);
      return;
    }
    let live = true;
    let latest = 0;
    let saved: string | undefined;
    const load = () => {
      const mine = ++latest;
      void store.get(FINISHED_KEY).then((value) => {
        if (!live || mine !== latest) return;
        const next = unpackFinished(value);
        const serialized = next && JSON.stringify(value);
        if (serialized === saved) return;
        saved = serialized;
        setList(next);
      }).catch(() => undefined);
    };
    load();
    const stop = store.subscribe((key) => key === FINISHED_KEY && load());
    return () => {
      live = false;
      stop();
    };
  }, [store, on]);
  return on ? list : undefined;
}

/**
 * The Finished section one surface draws, or null while its option is off or no run ended in its window. It follows
 * the minute clock, so a run leaves the section when its window has passed without another reading.
 */
export function useFinishedView(finished: Finished | undefined, reach: FinishedWindowId, now: number): FinishedView | null {
  // `now` is the host's minute clock, passed whole: rounding it down would list a run the server's own read, at the
  // actual time, had already left out of the same window.
  return useMemo(() => finishedView(finished, now, reach), [finished, reach, now]);
}

/**
 * Asks the server for a reading when a surface turns the Finished option on or changes how far back it reaches,
 * because server.ts collects the runs only for the windows surfaces show and would otherwise wait out its check
 * interval. Settings load after mount from their defaults (off), so a surface mounted with the option saved on also
 * asks once beside the line's own first read.
 */
export function useReadOnEnable(invoke: PanelProps["invoke"], reach: FinishedWindowId | null) {
  const before = useRef(reach);
  useEffect(() => {
    if (reach !== null && reach !== before.current) void invoke("read", null).catch(() => undefined);
    before.current = reach;
  }, [invoke, reach]);
}

export function useRunSections(line: Shown | null) {
  const runs = line && "runs" in line ? line.runs : NO_RUNS;
  return useMemo(() => ({ runs, ...sections(runs) }), [runs]);
}

type BoardTask = PanelTaskBoard["tasks"][number];
export type TaskInfo = Pick<BoardTask, "id" | "key" | "projectId" | "title" | "shortTitle" | "status" | "priority" | "place">;

const pick = ({ id, key, projectId, title, shortTitle, status, priority, place }: BoardTask | PanelTaskDetail): TaskInfo =>
  ({ id, key, projectId, title, shortTitle, status, priority, place });

const NO_TASKS = new Map<string, TaskInfo>();
const NO_ENDED: Ended[] = [];

/**
 * The host allows 32 subscriptions to one panel mount, and the board, the computer and the focus take a few. A day of
 * finished runs can name more closed tasks than that, so only this many closed tasks are looked up one by one, the newest
 * runs' first; the rest stay "Closed task".
 */
export const CLOSED_LOOKUPS = 12;

/**
 * Tasks wanted by the current runs and the finished runs shown, including closed ones. The whole board, which holds the
 * week's closed rows, is read so that most of them need no lookup of their own. One subscription serves every change of
 * the wanted tasks, because the host sends a new one the whole board again.
 */
export function useTasks(reads: PanelProps["reads"], runs: Run[], finished: Ended[] = NO_ENDED): Map<string, TaskInfo> {
  const [tasks, setTasks] = useState(NO_TASKS);
  // Newest first: the tasks in the line, then by the newest finished run, which `finished` lists first. A string, so that
  // it changes when a task joins, leaves or becomes newer than another, and not when the line is only reported again.
  const newestFirst = useMemo(
    () => [...new Set([...runs.map((run) => run.taskId).sort(), ...finished.map((run) => run.taskId)])].join("\n"),
    [runs, finished],
  );
  const wanted = useMemo(() => newestFirst.split("\n").sort().join("\n"), [newestFirst]);
  const ids = useMemo(() => wanted ? wanted.split("\n") : [], [wanted]);
  const wantedNow = useRef({ ids, newestFirst });
  wantedNow.current = { ids, newestFirst };
  // The newest board's rows by id. Undefined until a board arrives, which is not the same as a board with no rows: only
  // a board that arrived can say that a task is off it and needs a lookup.
  const board = useRef<Map<string, BoardTask> | undefined>(undefined);
  const look = useRef(() => {});
  const wanting = ids.length > 0;
  useEffect(() => {
    if (!wanting) {
      setTasks(NO_TASKS);
      return;
    }
    let live = true;
    const lookups = new Map<string, { task?: TaskInfo; stop?: () => void }>();
    let shown = "";
    const show = () => {
      const found: [string, TaskInfo][] = [];
      // By id, not newest first, so that a change of which task is newer alone draws nothing.
      for (const id of wantedNow.current.ids) {
        const listed = board.current?.get(id);
        const task = listed ? pick(listed) : lookups.get(id)?.task;
        if (task) found.push([id, task]);
      }
      const next = JSON.stringify(found);
      if (next !== shown) {
        shown = next;
        setTasks(new Map(found));
      }
    };
    look.current = () => {
      const listed = board.current;
      // A board can arrive after the render that empties the line and before this subscription is cleaned up. The empty
      // string would then split into one task with an empty ID.
      if (!listed || !wantedNow.current.ids.length) return;
      const off = wantedNow.current.newestFirst.split("\n").filter((id) => !listed.has(id));
      const unlisted = new Set(off.slice(0, CLOSED_LOOKUPS));
      // Every stop comes before the first new lookup, so a swap never holds more than the cap.
      for (const [id, lookup] of lookups) {
        if (unlisted.has(id)) continue;
        lookups.delete(id);
        lookup.stop?.();
      }
      for (const id of unlisted) {
        if (lookups.has(id)) continue;
        const lookup: { task?: TaskInfo; stop?: () => void } = {};
        lookups.set(id, lookup);
        lookup.stop = reads.subscribe("tasks.detail", { id }, (task: PanelTaskDetail) => {
          // A stopped lookup writes to its own record, which nothing reads any more, even once the same task is looked up again.
          if (!live) return;
          lookup.task = pick(task);
          show();
        });
      }
      show();
    };
    const stop = reads.subscribe("tasks.board", (next: PanelTaskBoard) => {
      if (!live) return;
      board.current = new Map(next.tasks.map((task) => [task.id, task]));
      look.current();
    });
    return () => {
      live = false;
      board.current = undefined;
      look.current = () => {};
      stop();
      lookups.forEach((lookup) => lookup.stop?.());
    };
  }, [reads, wanting]);
  // Declared after the subscription, so that on the first run there is a `look` to call.
  useEffect(() => look.current(), [newestFirst]);
  // The board comes as new objects each time, so a task that did not change is given back as the object drawn before.
  const drawn = useRef<TaskInfo[]>([]);
  const drawnById = useRef(NO_TASKS);
  return useMemo(() => {
    const current: TaskInfo[] = [];
    for (const id of ids) {
      // A run of a task that just joined needs its priority in this render, before the effect above has looked.
      const listed = tasks.has(id) ? undefined : board.current?.get(id);
      const task = tasks.get(id) ?? (listed && pick(listed));
      if (task) current.push(task);
    }
    const kept = keepUnchanged(drawn.current, current);
    if (kept !== drawn.current) {
      drawn.current = kept;
      drawnById.current = new Map(kept.map((task) => [task.id, task]));
    }
    return drawnById.current;
  }, [ids, tasks]);
}

export const PRIORITY = ["Urgent", "High", "Normal", "Low"];

export function priorityOf(task?: TaskInfo): string | undefined {
  return task && PRIORITY[task.priority];
}

export type { ComputerResources, ComputerSize };

export type SurfacePairedComputer = {
  id: string;
  label: string;
  resources: ComputerResources | null;
  status: ComputerReadingStatus;
  unknownReason?: string;
  memoryPressure?: MemoryPressure;
};

export type SurfaceComputers = {
  hasSnapshot: boolean;
  list: ComputerSummary[];
  hasPaired: boolean;
  effectiveId: string | null;
  isPaired: boolean;
  homeLabel: string;
  paired: SurfacePairedComputer | null;
  /** Queues Infinitary shares itself; null while it shares none. */
  native: NativeReading | null;
  flushFleet: () => void;
};

const EMPTY_PACER_SNAPSHOT: ComputerPacerSnapshot = {
  hasSnapshot: false,
  hasPaired: false,
  effectiveId: null,
  isPaired: false,
  homeLabel: "Home computer",
  pairedLabel: null,
  pairedStatus: null,
};

const sameResources = sameComputerResources;

/**
 * The user's chosen check interval in milliseconds, loaded from the panel store and kept current as PaceMenu
 * saves new choices. Returns null until the first store read settles so per-run polling uses the saved interval
 * from its first call instead of briefly assuming the default.
 */
export function usePaceMs(store: PanelStore): number | null {
  const [paceMs, setPaceMs] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    let latest = 0;
    const load = () => {
      const mine = ++latest;
      void store.get(PACE_KEY).then((value) => {
        if (live && mine === latest) setPaceMs(paceToMs(paceSeconds(value) ?? DEFAULT_SECONDS));
      }).catch(() => {
        if (live && mine === latest) setPaceMs(DEFAULT_PACE_MS);
      });
    };
    load();
    const stop = store.subscribe((key) => key === PACE_KEY && load());
    return () => {
      live = false;
      stop();
    };
  }, [store]);
  return paceMs;
}

// Monotonic clock for pacing intervals: follows performance.now(), reflects wake-from-sleep / forward wall-clock jumps,
// and ignores backward clock steps and fixed-Date test harnesses.
const monotonicNow = createPaceClock();

export type ResourceSync = {
  active: boolean;
  register: (flush: (at: number) => void) => () => void;
};

/**
 * Subscribe to this computer's resources while Room map, totals, or block details need them;
 * clear stale readings as soon as the subscription stops or the host reports them unavailable.
 * Fresh updates after the first reading are paced to `intervalMs` (or flushed on each synced
 * per-run usage check when paired with one) so the host's faster feed never redraws the bars early.
 */
export function useComputerResources(
  reads: PanelProps["reads"],
  active: boolean,
  intervalMs: number = DEFAULT_PACE_MS,
  sync?: ResourceSync,
): ComputerResources | null {
  const [resources, setResources] = useState<ComputerResources | null>(null);
  const intervalRef = useRef(intervalMs);
  intervalRef.current = intervalMs;
  const syncActiveRef = useRef(!!sync?.active);
  syncActiveRef.current = !!sync?.active;
  const controllerRef = useRef<{
    gate: ReturnType<typeof createPaceGate<ComputerResources>>;
    apply: (effect: PaceGateEffect<ComputerResources>) => void;
  } | null>(null);

  useEffect(() => {
    if (!active) {
      setResources(null);
      return;
    }
    let live = true;
    let stopWait: (() => void) | undefined;
    const gate = createPaceGate<ComputerResources>({
      intervalMs: intervalRef.current,
      same: sameResources,
      synced: syncActiveRef.current,
    });
    const clearWait = () => {
      stopWait?.();
      stopWait = undefined;
    };
    const apply = (effect: PaceGateEffect<ComputerResources>) => {
      if (!live) return;
      if (effect.kind === "none") return;
      clearWait();
      if (effect.kind === "cancel") return;
      if (effect.kind === "emit") {
        setResources(effect.value);
        return;
      }
      stopWait = scheduleAfter(() => {
        stopWait = undefined;
        if (live) apply(gate.flush(monotonicNow()));
      }, Math.ceil(effect.delayMs));
    };
    controllerRef.current = { gate, apply };
    const stop = reads.subscribe("computers.resources", (value: PanelComputerResources) => {
      if (live) apply(gate.receive(homeComputerResources(value), monotonicNow()));
    });
    return () => {
      live = false;
      clearWait();
      controllerRef.current = null;
      stop();
      setResources(null);
    };
  }, [reads, active]);

  useEffect(() => {
    const controller = controllerRef.current;
    if (active && controller) controller.apply(controller.gate.setInterval(intervalMs, monotonicNow()));
  }, [active, intervalMs]);

  const synced = !!sync?.active;
  const register = sync?.register;
  useEffect(() => {
    const controller = controllerRef.current;
    if (!active || !controller) return;
    controller.apply(controller.gate.setSynced(synced, monotonicNow()));
    if (!synced || !register) return;
    return register((at) => controller.apply(controller.gate.flush(at)));
  }, [active, synced, register]);

  return active ? resources : null;
}

/** Per-window choice backed by rail.kept/keep rather than the shared PanelStore so switching in one window never flips another. */
export function usePickedRailComputer(rail: PanelProps["rail"]): [string | null, (nextId: string | null) => void] {
  const [pickedId, setPickedId] = useState<string | null>(() => parseKeptComputer(rail?.kept)?.computerId ?? null);
  const selectComputer = useCallback((nextId: string | null) => {
    const formatted = formatKeptComputer(nextId);
    setPickedId(formatted.computerId);
    void rail?.keep?.(formatted)?.catch?.(() => undefined);
  }, [rail]);
  return [pickedId, selectComputer];
}

/**
 * Per-card choice backed by card.kept/keep; card.data applies only on first open or when card.revision
 * advances so paging away from the card and returning never overwrites the card's own pick.
 */
export function usePickedCardComputer(card: PanelProps["card"]): [string | null, (nextId: string | null) => void] {
  const revision = card?.revision ?? 0;
  const [pickedId, setPickedId] = useState<string | null>(() => {
    const kept = parseKeptComputer(card?.kept);
    const fromData = parseKeptComputer(card?.data);
    if (kept !== null && (kept.dataRevision === undefined || kept.dataRevision === revision || fromData === null)) {
      return kept.computerId;
    }
    return fromData?.computerId ?? null;
  });
  const appliedRevision = useRef<number>((() => parseKeptComputer(card?.kept)?.dataRevision ?? revision)());
  useEffect(() => {
    if (!card || revision <= appliedRevision.current) return;
    appliedRevision.current = revision;
    const fromData = parseKeptComputer(card.data);
    if (fromData === null) return;
    setPickedId(fromData.computerId);
    void card.keep?.(formatKeptComputer(fromData.computerId, revision))?.catch?.(() => undefined);
  }, [card, revision, card?.data]);
  const selectComputer = useCallback((nextId: string | null) => {
    const formatted = formatKeptComputer(nextId, card ? revision : undefined);
    setPickedId(formatted.computerId);
    void card?.keep?.(formatted)?.catch?.(() => undefined);
  }, [card, revision]);
  return [pickedId, selectComputer];
}

/**
 * Reads `computers.resources` once for a surface, pacing home and any selected paired computer independently
 * so home queue calculations always bind strictly to home (`computerId === null`) while switching computers
 * shows the newly selected computer's latest reading immediately.
 */
function useSurfaceComputers({ reads, active, selectedId, intervalMs, initialHomeSynced }: {
  reads: PanelProps["reads"];
  active: boolean;
  selectedId: string | null;
  intervalMs: number;
  initialHomeSynced: boolean;
}): {
  home: ComputerResources | null;
  computers: SurfaceComputers;
  bindHomeSync: (synced: boolean, register: (flush: (at: number) => void) => () => void) => (() => void) | undefined;
} {
  const [home, setHome] = useState<ComputerResources | null>(null);
  const [pairedReading, setPairedReading] = useState<PairedReading | null>(null);
  const [fleet, setFleet] = useState<ComputerSummary[]>([]);
  const [snapshot, setSnapshot] = useState<ComputerPacerSnapshot>(EMPTY_PACER_SNAPSHOT);
  const [native, setNative] = useState<NativeReading | null>(null);
  const intervalRef = useRef(intervalMs);
  intervalRef.current = intervalMs;
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const homeSyncedRef = useRef(initialHomeSynced);
  homeSyncedRef.current = initialHomeSynced;

  const controllerRef = useRef<{
    pacer: ComputerPacer;
    applyHome: (effect: PaceGateEffect<ComputerResources>) => void;
    applyPaired: (effect: PaceGateEffect<PairedReading>) => void;
    applyFleet: (effect: PaceGateEffect<ComputerSummary[]>) => void;
    applySnapshot: (next: ComputerPacerSnapshot) => void;
  } | null>(null);

  useEffect(() => {
    if (!active) {
      setHome(null);
      setPairedReading(null);
      setFleet([]);
      setSnapshot(EMPTY_PACER_SNAPSHOT);
      setNative(null);
      return;
    }
    let live = true;
    let stopHomeWait: (() => void) | undefined;
    let stopPairedWait: (() => void) | undefined;
    let stopFleetWait: (() => void) | undefined;
    const pacer = createComputerPacer({
      intervalMs: intervalRef.current,
      homeSynced: homeSyncedRef.current,
      initialSelectedId: selectedRef.current,
    });
    const clearHomeWait = () => { stopHomeWait?.(); stopHomeWait = undefined; };
    const clearPairedWait = () => { stopPairedWait?.(); stopPairedWait = undefined; };
    const clearFleetWait = () => { stopFleetWait?.(); stopFleetWait = undefined; };

    const applyHome = (effect: PaceGateEffect<ComputerResources>) => {
      if (!live || effect.kind === "none") return;
      clearHomeWait();
      if (effect.kind === "cancel") return;
      if (effect.kind === "emit") {
        const next = effect.value;
        setHome((prev) => (prev && next && sameComputerResources(prev, next) ? prev : next));
        return;
      }
      stopHomeWait = scheduleAfter(() => {
        stopHomeWait = undefined;
        if (live) applyHome(pacer.flushHome(monotonicNow()));
      }, Math.ceil(effect.delayMs));
    };

    const applyPaired = (effect: PaceGateEffect<PairedReading>) => {
      if (!live || effect.kind === "none") return;
      clearPairedWait();
      if (effect.kind === "cancel") return;
      if (effect.kind === "emit") {
        const next = effect.value;
        setPairedReading((prev) => (prev && next && samePairedReading(prev, next) ? prev : next));
        return;
      }
      stopPairedWait = scheduleAfter(() => {
        stopPairedWait = undefined;
        if (live) applyPaired(pacer.flushPaired(monotonicNow()));
      }, Math.ceil(effect.delayMs));
    };

    const applyFleet = (effect: PaceGateEffect<ComputerSummary[]>) => {
      if (!live || effect.kind === "none") return;
      clearFleetWait();
      if (effect.kind === "cancel") return;
      if (effect.kind === "emit") {
        const next = effect.value ?? [];
        setFleet((prev) => (sameComputerSummaryList(prev, next) ? prev : next));
        return;
      }
      stopFleetWait = scheduleAfter(() => {
        stopFleetWait = undefined;
        if (live) applyFleet(pacer.flushFleet(monotonicNow()));
      }, Math.ceil(effect.delayMs));
    };

    const applySnapshot = (next: ComputerPacerSnapshot) => {
      if (!live) return;
      setSnapshot((prev) => (samePacerSnapshot(prev, next) ? prev : next));
    };

    controllerRef.current = { pacer, applyHome, applyPaired, applyFleet, applySnapshot };
    const stop = reads.subscribe("computers.resources", (value: PanelComputerResources) => {
      if (!live) return;
      const out = pacer.receive(value, monotonicNow());
      applyHome(out.home);
      applyPaired(out.paired);
      applyFleet(out.fleet);
      applySnapshot(out.snapshot);
      setNative((prev) => {
        const wall = Date.now();
        const queues = nativeQueues(value, wall, prev?.queues ?? NO_NATIVE);
        return queues.size ? { queues, mono: performance.now(), wall } : null;
      });
    });
    return () => {
      live = false;
      clearHomeWait();
      clearPairedWait();
      clearFleetWait();
      controllerRef.current = null;
      stop();
      setHome(null);
      setPairedReading(null);
      setFleet([]);
      setSnapshot(EMPTY_PACER_SNAPSHOT);
      setNative(null);
    };
  }, [reads, active]);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!active || !controller) return;
    const out = controller.pacer.select(selectedId, monotonicNow());
    controller.applyHome(out.home);
    controller.applyPaired(out.paired);
    controller.applySnapshot(out.snapshot);
  }, [active, selectedId]);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!active || !controller) return;
    const out = controller.pacer.setInterval(intervalMs, monotonicNow());
    controller.applyHome(out.home);
    controller.applyPaired(out.paired);
    controller.applyFleet(out.fleet);
  }, [active, intervalMs]);

  const flushFleet = useCallback(() => {
    const controller = controllerRef.current;
    if (!active || !controller) return;
    controller.applyFleet(controller.pacer.flushFleetNow(monotonicNow()));
  }, [active]);

  const bindHomeSync = useCallback((synced: boolean, register: (flush: (at: number) => void) => () => void) => {
    homeSyncedRef.current = synced;
    const controller = controllerRef.current;
    if (!active || !controller) return undefined;
    controller.applyHome(controller.pacer.setHomeSynced(synced, monotonicNow()));
    if (!synced) return undefined;
    return register((at) => controller.applyHome(controller.pacer.flushHome(at)));
  }, [active]);

  const paired = useMemo<SurfacePairedComputer | null>(() => {
    if (!active || !snapshot.isPaired || !snapshot.effectiveId || !snapshot.pairedLabel) return null;
    return {
      id: snapshot.effectiveId,
      label: snapshot.pairedLabel,
      resources: pairedReading?.resources ?? null,
      status: snapshot.pairedStatus ?? "unknown",
      unknownReason: snapshot.pairedUnknownReason,
      memoryPressure: pairedReading?.memoryPressure,
    };
  }, [active, snapshot.isPaired, snapshot.effectiveId, snapshot.pairedLabel, snapshot.pairedStatus, snapshot.pairedUnknownReason, pairedReading]);

  const computers = useMemo<SurfaceComputers>(() => active ? {
    hasSnapshot: snapshot.hasSnapshot,
    list: fleet,
    hasPaired: snapshot.hasPaired,
    effectiveId: snapshot.effectiveId,
    isPaired: snapshot.isPaired,
    homeLabel: snapshot.homeLabel,
    paired,
    native,
    flushFleet,
  } : {
    hasSnapshot: false,
    list: [],
    hasPaired: false,
    effectiveId: null,
    isPaired: false,
    homeLabel: "Home computer",
    paired: null,
    native: null,
    flushFleet,
  }, [active, snapshot, fleet, paired, native, flushFleet]);

  return { home: active ? home : null, computers, bindHomeSync };
}

export function useViewSetting(store: PanelStore, onReady?: (ready: boolean) => void): ViewSetting {
  const [setting, setSetting] = useState<ViewSetting>({ view: DEFAULT_VIEW, where: DEFAULT_WHERE });
  useEffect(() => {
    let live = true;
    const load = () => {
      void store.get(VIEW_KEY).then((value) => {
        if (live) { setSetting(parseViewSetting(value)); onReady?.(true); }
      }).catch(() => {
        if (live) { setSetting({ view: DEFAULT_VIEW, where: DEFAULT_WHERE }); onReady?.(true); }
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

/** Whether this computer can measure placeholder runs at all, and whether the person turned that on. */
export function useHelperRuns(store: PanelStore, invoke: PanelProps["invoke"]): { supported: boolean; on: boolean } {
  const [supported, setSupported] = useState(false);
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    invoke<unknown>("helperRunsSupported", null).then((reply) => {
      if (live) setSupported(reply === true);
    }, () => undefined);
    return () => {
      live = false;
    };
  }, [invoke]);
  useEffect(() => {
    let live = true;
    let latest = 0;
    const load = () => {
      const mine = ++latest;
      void store.get(HELPER_RUNS_KEY).then((value) => {
        if (live && mine === latest) setOn(value === true);
      }).catch(() => undefined);
    };
    load();
    const stop = store.subscribe((key) => key === HELPER_RUNS_KEY && load());
    return () => {
      live = false;
      stop();
    };
  }, [store]);
  return { supported, on };
}

export function useDisplaySettings(store: PanelStore, onReady?: (ready: boolean) => void): DisplaySettings {
  const [settings, setSettings] = useState<DisplaySettings>(DEFAULT_DISPLAY_SETTINGS);
  useEffect(() => {
    let live = true;
    // Notifications can arrive faster than reads answer; only the newest read may draw.
    let latest = 0;
    const load = () => {
      const mine = ++latest;
      void loadDisplaySettings(store).then((value) => {
        if (live && mine === latest) { setSettings(value); onReady?.(true); }
      }).catch(() => {
        if (live && mine === latest) { setSettings(DEFAULT_DISPLAY_SETTINGS); onReady?.(true); }
      });
    };
    load();
    const stop = store.subscribe((key) => (key === DISPLAY_KEYS.rail || key === DISPLAY_KEYS.list) && load());
    return () => {
      live = false;
      stop();
    };
  }, [store]);
  return settings;
}

/**
 * Whether this surface's page is shown, and whether the surface can be seen: the page is shown and the root lies in
 * the viewport. A folded rail, a hidden window or a card scrolled away is not seen. Only the page is known before the
 * surface's first paint: where the root lies arrives after it.
 */
export function useSurfaceVisible(root: RefObject<HTMLElement | null>): { pageShown: boolean; seen: boolean; near: boolean } {
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState !== "hidden");
  // Where the frame can say whether the root is on screen, nothing counts as seen until it does.
  const [inView, setInView] = useState(() => typeof IntersectionObserver === "undefined");
  const [near, setNear] = useState(true);
  useEffect(() => {
    const onChange = () => setPageVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  useEffect(() => {
    const element = root.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const last = entries[entries.length - 1];
      // A folded or zero-height frame can still touch the viewport's edge, which counts as intersecting with no area.
      if (last) setInView(last.isIntersecting && last.intersectionRatio > 0);
    }, {
      // Threshold 0 alone reports only crossing into touching, so moving from an edge touch to a visible sliver, or
      // back, would go unreported. Browsers keep thresholds in single precision, where Number.MIN_VALUE becomes 0,
      // so the second threshold is a millionth of the root's area: still less than one row of any panel.
      threshold: [0, 1e-6],
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [root]);
  useEffect(() => {
    const element = root.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry && entry.boundingClientRect.width > 0 && entry.boundingClientRect.height > 0) setNear(entry.isIntersecting);
    }, { rootMargin: "2000px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [root]);
  return { pageShown: pageVisible, seen: pageVisible && inView, near };
}

/**
 * Asks server.ts for a reading at the user's chosen check interval while active. A reading is shown only while
 * it is fresh for that interval: one older than usageFreshMs(intervalMs), or older than the one shown, is dropped,
 * so a failing or stalled call shows gaps rather than old numbers. Each run's reading and trend is checked before
 * either surface draws it. Never persists readings.
 */
export function useLiveUsage(
  invoke: PanelProps["invoke"],
  active: boolean,
  intervalMs: number | null = DEFAULT_PACE_MS,
  onTick?: (at: number) => void,
): LiveUsage | null {
  const [usage, setUsage] = useState<LiveUsage | null>(null);
  const intervalRef = useRef<number | null>(intervalMs);
  intervalRef.current = intervalMs;
  const onTickRef = useRef(onTick);
  onTickRef.current = onTick;
  const controlsRef = useRef<{
    onPaceChange: (nextMs: number) => void;
  } | null>(null);

  useEffect(() => {
    if (!active) {
      setUsage(null);
      return;
    }
    let live = true;
    let shownAt = Number.NEGATIVE_INFINITY;
    let lastPollAt: number | null = null;
    let lastCommitAt: number | null = null;
    let askedAt: number | null = null;
    let requestSeq = 0;
    let pendingUsage: LiveUsage | null = null;
    let stopPoll: (() => void) | undefined;
    let stopExpiry: (() => void) | undefined;

    const clearPoll = () => {
      stopPoll?.();
      stopPoll = undefined;
    };
    const clearExpiry = () => {
      stopExpiry?.();
      stopExpiry = undefined;
    };

    // Runs on its own timer, so a stalled call cannot keep a reading up; it reads the clock rather than trusting the timer.
    const expire = (graceMs = 0) => {
      clearExpiry();
      const ms = intervalRef.current;
      if (!live || ms === null || shownAt === Number.NEGATIVE_INFINITY) return;
      const now = Date.now();
      if (!isFreshAt(shownAt, now, ms)) {
        if (graceMs > 0) {
          stopExpiry = scheduleAfter(() => expire(0), graceMs);
          return;
        }
        shownAt = Number.NEGATIVE_INFINITY;
        setUsage(null);
        return;
      }
      stopExpiry = scheduleAfter(() => expire(0), shownAt + usageFreshMs(ms) - now + 1);
    };

    const scheduleNext = (delayMs: number) => {
      clearPoll();
      if (!live) return;
      stopPoll = scheduleAfter(poll, Math.max(1, Math.ceil(delayMs)));
    };

    const canCommit = (nowMono: number, ms: number) =>
      lastCommitAt === null || nowMono < lastCommitAt || nowMono - lastCommitAt >= ms;

    const commitTick = (
      nowMono: number,
      nowWall: number,
      next: LiveUsage | null,
      ms: number,
      phaseAt: number = nowMono,
    ): boolean => {
      if (!canCommit(nowMono, ms)) {
        // A skipped tick already refreshed within this interval; hold a newer delayed reply for the next boundary.
        if (next && next.at > shownAt && (!pendingUsage || next.at > pendingUsage.at)) {
          pendingUsage = next;
        }
        return false;
      }
      const candidate = next ?? (pendingUsage && isFreshAt(pendingUsage.at, nowWall, ms) ? pendingUsage : null);
      pendingUsage = null;
      if (candidate && candidate.at > shownAt) {
        shownAt = candidate.at;
        setUsage(candidate);
        expire();
      } else if (shownAt !== Number.NEGATIVE_INFINITY && !isFreshAt(shownAt, nowWall, ms)) {
        expire();
      }
      lastCommitAt = phaseAt;
      onTickRef.current?.(phaseAt);
      return true;
    };

    const poll = () => {
      const ms = intervalRef.current;
      if (!live || ms === null) return;
      const mineMono = monotonicNow();
      const mineWall = Date.now();
      // Guard sub-millisecond timer quantization so a scheduled tick never fires just before the interval boundary.
      if (lastCommitAt !== null && mineMono >= lastCommitAt && mineMono - lastCommitAt < ms) {
        scheduleNext(ms - (mineMono - lastCommitAt));
        return;
      }
      // A call that has not answered within one interval plus scan deadline no longer holds back the next one.
      if (askedAt !== null && mineMono - askedAt < sampleGapMs(ms)) {
        scheduleNext(ms);
        lastPollAt = mineMono;
        commitTick(mineMono, mineWall, null, ms);
        return;
      }
      lastPollAt = mineMono;
      askedAt = mineMono;
      const seq = ++requestSeq;
      scheduleNext(ms);
      void invoke<unknown>("usage", null)
        .then((reply) => {
          if (!live || seq !== requestSeq) return;
          const nowMono = monotonicNow();
          const nowWall = Date.now();
          const currentMs = intervalRef.current ?? ms;
          const next = parseLiveUsage(reply, nowWall, currentMs);
          const initialSync = lastCommitAt === null;
          const reused = next !== null && next.at < mineWall;
          const remaining = reused ? next.at + currentMs - nowWall : 0;
          // Phase-lock only on initial mount when reusing another surface's recent scan; steady-state ticks keep full intervals from nowMono.
          const phaseLock = initialSync && reused && remaining > 0 && remaining < currentMs;
          const phaseAt = phaseLock ? nowMono - (nowWall - next.at) : nowMono;
          const committed = commitTick(nowMono, nowWall, next, currentMs, phaseAt);
          if (committed) {
            if (phaseLock) {
              lastPollAt = phaseAt;
              scheduleNext(remaining);
            } else {
              lastPollAt = nowMono;
              scheduleNext(currentMs);
            }
          }
        })
        .catch(() => {
          if (!live || seq !== requestSeq) return;
          const nowMono = monotonicNow();
          const nowWall = Date.now();
          const currentMs = intervalRef.current ?? ms;
          const committed = commitTick(nowMono, nowWall, null, currentMs);
          if (committed) {
            lastPollAt = nowMono;
            scheduleNext(currentMs);
          }
        })
        .finally(() => {
          if (askedAt === mineMono) askedAt = null;
        });
    };

    controlsRef.current = {
      onPaceChange(nextMs: number) {
        if (!live) return;
        const anchor = lastCommitAt ?? lastPollAt;
        if (anchor === null) {
          poll();
          return;
        }
        const nowMono = monotonicNow();
        const elapsed = nowMono - anchor;
        if (elapsed < 0 || elapsed >= nextMs) {
          // Shortening the pace past the elapsed time refreshes at once, holding the current reading briefly while the call runs.
          expire(SCAN_DEADLINE_MS);
          poll();
          return;
        }
        expire();
        scheduleNext(nextMs - elapsed);
      },
    };

    if (intervalRef.current !== null) poll();

    return () => {
      live = false;
      controlsRef.current = null;
      clearPoll();
      clearExpiry();
    };
  }, [invoke, active]);

  useEffect(() => {
    if (active && intervalMs !== null) controlsRef.current?.onPaceChange(intervalMs);
  }, [active, intervalMs]);

  return active ? usage : null;
}

/**
 * Coordinates the chosen check interval, per-run usage polling and computer-resource readings for one surface
 * so processors, memory, other apps, totals and run rows refresh together on the same schedule.
 */
export function useSurfaceReadings({ reads, invoke, store, usageActive, computerActive, selectedComputerId = null }: {
  reads: PanelProps["reads"];
  invoke: PanelProps["invoke"];
  store: PanelStore;
  usageActive: boolean;
  computerActive: boolean;
  selectedComputerId?: string | null;
}): {
  paceMs: number;
  liveUsage: LiveUsage | null;
  computer: ComputerResources | null;
  resourceSync: ResourceSync;
  computers: SurfaceComputers;
} {
  const loadedPaceMs = usePaceMs(store);
  const paceMs = loadedPaceMs ?? DEFAULT_PACE_MS;
  const flushersRef = useRef(new Set<(at: number) => void>());
  const onUsageTick = useCallback((at: number) => {
    for (const flush of flushersRef.current) flush(at);
  }, []);
  const registerFlush = useCallback((fn: (at: number) => void) => {
    flushersRef.current.add(fn);
    return () => {
      flushersRef.current.delete(fn);
    };
  }, []);
  const { home: computer, computers, bindHomeSync } = useSurfaceComputers({
    reads,
    active: computerActive,
    selectedId: selectedComputerId,
    intervalMs: paceMs,
    initialHomeSynced: usageActive && selectedComputerId === null,
  });
  // Pause home /proc polling while a paired computer is selected (or while restoring a kept paired pick).
  const effectiveUsageActive = usageActive && !computers.isPaired && !(selectedComputerId !== null && !computers.hasSnapshot);
  const liveUsage = useLiveUsage(invoke, effectiveUsageActive, loadedPaceMs, onUsageTick);
  const resourceSync = useMemo<ResourceSync>(
    () => ({ active: effectiveUsageActive, register: registerFlush }),
    [effectiveUsageActive, registerFlush],
  );
  useEffect(() => bindHomeSync(effectiveUsageActive, registerFlush), [bindHomeSync, effectiveUsageActive, registerFlush]);
  return { paceMs, liveUsage, computer, resourceSync, computers };
}

/**
 * Whether this computer gives per-run readings, so a view that is not asking for them, with nothing running or only
 * ended runs, still draws requests alone where readings never come. server.ts answers once per surface; every usage
 * reply says it too.
 */
export function useReadingsSupported(invoke: PanelProps["invoke"], usage: LiveUsage | null): boolean {
  const [known, setKnown] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    invoke<unknown>("supported", null).then((reply) => {
      if (live && typeof reply === "boolean") setKnown(reply);
    }, () => undefined);
    return () => {
      live = false;
    };
  }, [invoke]);
  // Kept once a reply has said it, so the layout holds when readings stop, even if the question above went unanswered.
  const reported = usage?.supported;
  useEffect(() => {
    if (reported !== undefined) setKnown(reported);
  }, [reported]);
  // Until either says, readings are expected, so a computer that gives them never flashes the requests-only layout.
  return usage?.supported ?? known ?? true;
}

const NO_PROJECTS: ReadonlyMap<string, string> = new Map();

/**
 * Project keys by id from the board, read only while a project is focused. Closed tasks never need it: a project's key
 * comes from the board's project list, which is there whatever its tasks are.
 */
export function useProjectKeys(reads: PanelProps["reads"], active: boolean): ReadonlyMap<string, string> {
  const [keys, setKeys] = useState(NO_PROJECTS);
  useEffect(() => {
    if (!active) {
      setKeys(NO_PROJECTS);
      return;
    }
    let live = true;
    let shown = "";
    const stop = reads.subscribe("tasks.board", { closed: false }, (board: PanelTaskBoard) => {
      if (!live) return;
      const next = JSON.stringify(board.projects.map((project) => [project.id, project.key]));
      if (next === shown) return;
      shown = next;
      setKeys(new Map(board.projects.map((project) => [project.id, project.key])));
    });
    return () => {
      live = false;
      stop();
    };
  }, [reads, active]);
  return active ? keys : NO_PROJECTS;
}

/**
 * The last task shown, as the rail saved it, while it still holds under the current focus. Only the rail saves
 * (`save`): the full list's card exists only while open, in the place of the task it was opened from.
 *
 * The saved record is one store key shared by every window and phone drawing the panel, while the focus and the task
 * on screen belong to each of them. So a surface writes only when its own task or focus changes, never because the
 * record differs from what it would write: two surfaces that disagree would otherwise rewrite each other forever.
 * A task shown while a project is focused saves itself. At All projects nothing is saved, so closing a task leaves no
 * edge behind; showing or closing a task at All projects deletes any existing record so a previously focused task does
 * not return when its project is focused again. A change of this surface's own focus with none shown (or to All
 * projects) removes a record saved under another focus, so coming back to that focus does not edge it again; any own
 * focus or task change also clears a stale record saved with `focus: null` by an older version.
 */
export function useLastViewed(store: PanelStore, focusedProjectId: string | null, shownTaskId: string | null, save: boolean): string | null {
  const [saved, setSaved] = useState<LastViewed | null>(null);
  useEffect(() => {
    let live = true;
    let latest = 0;
    const load = () => {
      const mine = ++latest;
      void store.get(LAST_VIEWED_KEY).then((value) => {
        if (live && mine === latest) setSaved((prior) => {
          const next = parseLastViewed(value);
          return prior && next && prior.taskId === next.taskId && prior.focus === next.focus ? prior : next;
        });
      }).catch(() => undefined);
    };
    load();
    const stop = store.subscribe((key) => key === LAST_VIEWED_KEY && load());
    return () => {
      live = false;
      stop();
    };
  }, [store]);
  const savedNow = useRef(saved);
  savedNow.current = saved;
  const before = useRef<{ shown: string | null; focus: string | null } | null>(null);
  useEffect(() => {
    if (!save) {
      before.current = null;
      return;
    }
    const prior = before.current;
    before.current = { shown: shownTaskId, focus: focusedProjectId };
    const record = savedNow.current;
    if (shownTaskId !== null && focusedProjectId !== null) {
      if (record?.taskId !== shownTaskId || record.focus !== focusedProjectId) {
        void store.set(LAST_VIEWED_KEY, { taskId: shownTaskId, focus: focusedProjectId }).catch(() => undefined);
      }
    } else if (prior && record && (
      (prior.focus !== focusedProjectId && (record.focus !== focusedProjectId || record.focus === null))
      || (prior.shown !== shownTaskId && (focusedProjectId === null || prior.focus === null || record.focus === null))
    )) {
      void store.delete(LAST_VIEWED_KEY).catch(() => undefined);
    }
  }, [store, save, shownTaskId, focusedProjectId]);
  return lastViewedUnder(saved, focusedProjectId);
}

/**
 * What one surface dims and edges, following the app's focused project and the task on screen. Show all is this
 * surface's own and lasts until the focus changes. `view` is absent from older hosts and from panels that do not read
 * the board, which then see no focus at all.
 */
export function useFocus({ reads, store, view, runs, tasks, finishedRows, saveLastViewed }: {
  reads: PanelProps["reads"];
  store: PanelStore;
  view: PanelProps["view"] | undefined;
  runs: Run[];
  tasks: Map<string, TaskInfo>;
  finishedRows: readonly Ended[];
  saveLastViewed: boolean;
}): { focus: Focus; toggleShowAll: () => void } {
  const focusedProjectId = view?.focusedProjectId ?? null;
  const shownTaskId = view?.shownTaskId ?? null;
  const projectKeys = useProjectKeys(reads, focusedProjectId !== null);
  const lastViewedTaskId = useLastViewed(store, focusedProjectId, shownTaskId, saveLastViewed);
  const [showAllFor, setShowAllFor] = useState<string | null>(null);
  useEffect(() => {
    if (showAllFor !== null && showAllFor !== focusedProjectId) setShowAllFor(null);
  }, [showAllFor, focusedProjectId]);
  const showAll = focusedProjectId !== null && showAllFor === focusedProjectId;
  const rowTaskIds = useMemo(
    () => new Set([...runs, ...finishedRows].map((run) => run.taskId)),
    [runs, finishedRows],
  );
  const focus = useMemo(() => focusOf({
    focusedProjectId, projectKeys, tasks, runs, rowTaskIds, shownTaskId, lastViewedTaskId, showAll,
  }), [focusedProjectId, projectKeys, tasks, runs, rowTaskIds, shownTaskId, lastViewedTaskId, showAll]);
  const toggleShowAll = useCallback(
    () => setShowAllFor((current) => (current === focusedProjectId ? null : focusedProjectId)),
    [focusedProjectId],
  );
  return { focus, toggleShowAll };
}
