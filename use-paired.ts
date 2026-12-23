import type { PanelProps, PanelStore } from "@infinitary/contracts";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { type Finished, type Run, keepUnchanged, scheduleAfter } from "./line.ts";
import {
  type Asked, type NativeQueues, type PairedAnswer, type PairedCount, type PairedQueue, RECHECK_MS, SIGNAL_KEY, type Setup,
  countRuns, finishedOf, listsRuns, nextAskMs, shownCounts, shownQueue,
} from "./paired.ts";

/** Timers can stand still while a computer sleeps, so the lease is compared with the clocks at least this often. */
const LEASE_CHECK_MS = 1_000;
const NO_RUNS: Run[] = [];
const NO_COUNTS: ReadonlyMap<string, PairedCount> = new Map();

/** Queues Infinitary shared itself, with the clock readings taken when they came. */
export type NativeReading = { queues: NativeQueues; mono: number; wall: number };

export type PairedLines = {
  /** Whether any computer may send its queue here, so the computer menu shows counts. */
  configured: boolean;
  /** A computer's count for the menu; undefined while its queue has never come. */
  countOf: (id: string) => PairedCount | undefined;
  /** The chosen computer's queue; null until the first answer about that computer. */
  queue: PairedQueue | null;
  /** The next step while its queue is not arriving. */
  setup: Setup | undefined;
  /** Whether the panel's own server gave no answer. */
  failed: boolean;
  runs: Run[];
  finished: Finished | undefined;
};

const nativeAsked = (native: NativeReading, id: string | null): Asked => {
  const queue = id === null ? undefined : native.queues.get(id);
  return {
    answer: {
      configured: true,
      counts: [...native.queues.values()].map(({ id: of, status, remainingMs, runs = [] }) => ({ id: of, status, remainingMs, ...countRuns(runs) })),
      ...(queue ? { queue } : {}),
    },
    forId: id,
    mono: native.mono,
    wall: native.wall,
  };
};

/**
 * Other computers' queues for one window. It asks only while a paired computer is chosen or the computer menu is open,
 * so the home's own queue costs nothing more. Each window asks for its own choice and keeps its own answer.
 */
export function usePairedLines({ invoke, store, selectedId, menuOpen, hasPaired, native, paceMs }: {
  invoke: PanelProps["invoke"];
  store: PanelStore;
  selectedId: string | null;
  menuOpen: boolean;
  hasPaired: boolean;
  native: NativeReading | null;
  paceMs: number;
}): PairedLines {
  const [asked, setAsked] = useState<Asked | null>(null);
  const [failed, setFailed] = useState(false);
  const [signalled, setSignalled] = useState(false);
  const [, checkLease] = useReducer((count: number) => count + 1, 0);
  const isNative = selectedId !== null && !!native?.queues.has(selectedId);
  const active = menuOpen || (selectedId !== null && !isNative);

  // The menu keeps room for the counts from its first drawing, before any answer.
  useEffect(() => {
    if (!hasPaired) {
      setSignalled(false);
      return;
    }
    let live = true;
    const look = () => void store.get(SIGNAL_KEY).then((value) => { if (live) setSignalled(!!value); }, () => undefined);
    look();
    const stop = store.subscribe((key) => { if (key === SIGNAL_KEY) look(); });
    return () => { live = false; stop(); };
  }, [store, hasPaired]);

  useEffect(() => {
    if (!active) {
      // Counts from the last time the menu was open would first draw as an ended lease.
      setAsked(null);
      return;
    }
    setFailed(false);
    let live = true;
    let latest = 0;
    let applied = 0;
    let stopNext: (() => void) | undefined;
    const askIn = (ms: number) => {
      stopNext?.();
      stopNext = scheduleAfter(ask, ms);
    };
    const ask = () => {
      if (document.visibilityState === "hidden") return stopNext?.();
      const mine = ++latest;
      // The age counts from before the request, so time spent on the way never makes a queue look newer.
      const mono = performance.now();
      const wall = Date.now();
      askIn(RECHECK_MS);
      void Promise.resolve(invoke("readPaired", { computerId: selectedId })).then((value) => {
        if (!live || mine < applied) return;
        applied = mine;
        const answer = value as PairedAnswer;
        setAsked({ answer, forId: selectedId, mono, wall });
        setFailed(false);
        if (mine === latest) askIn(nextAskMs(answer, paceMs));
      }).catch(() => { if (live && mine === latest) setFailed(true); });
    };
    ask();
    const stopStore = store.subscribe((key) => { if (key === SIGNAL_KEY) ask(); });
    document.addEventListener("visibilitychange", ask);
    for (const event of ["focus", "pageshow", "online"]) window.addEventListener(event, ask);
    return () => {
      live = false;
      stopNext?.();
      stopStore();
      document.removeEventListener("visibilitychange", ask);
      for (const event of ["focus", "pageshow", "online"]) window.removeEventListener(event, ask);
    };
  }, [active, selectedId, invoke, store, paceMs]);

  const mono = performance.now();
  const wall = Date.now();
  const nativeAnswer = useMemo(() => native?.queues.size ? nativeAsked(native, selectedId) : null, [native, selectedId]);
  const source = isNative ? nativeAnswer : asked;
  const queue = selectedId === null ? null : shownQueue(source, selectedId, mono, wall);
  const sent = shownCounts(asked, mono, wall);
  const shared = shownCounts(nativeAnswer, mono, wall);
  const counted = JSON.stringify([sent, shared]);
  const counts = useMemo(
    () => sent || shared ? new Map([...sent ?? [], ...shared ?? []].map((count) => [count.id, count])) : NO_COUNTS,
    [counted],
  );

  const leased = (!!queue && queue.remainingMs > 0) || [...counts.values()].some((count) => count.remainingMs > 0);
  useEffect(() => {
    if (!leased) return;
    const timer = setInterval(checkLease, LEASE_CHECK_MS);
    return () => clearInterval(timer);
  }, [leased]);

  const refused = failed && !queue;
  const listed = queue && listsRuns(queue.status) ? queue.runs ?? NO_RUNS : NO_RUNS;
  // Each answer brings new objects for every run, also for those that did not change.
  const drawn = useRef(NO_RUNS);
  const runs = useMemo(() => drawn.current = keepUnchanged(drawn.current, listed), [listed]);
  const finished = useMemo(() => finishedOf(queue), [queue]);
  return {
    configured: signalled || !!sent || !!shared,
    // Without an answer nobody can say that none ever came.
    countOf: (id) => counts.get(id) ?? (refused ? { id, status: "unavailable", remainingMs: 0 } : undefined),
    queue,
    // A lease that ended here may still wait for the server's word on why.
    setup: queue && !listsRuns(queue.status) && asked?.forId === selectedId ? asked.answer.setup : undefined,
    failed: refused,
    runs,
    finished,
  };
}
