import type { ServerContext } from "@infinitary/contracts";
import { type FSWatcher, watch } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { type LiveUsage, type UsagePoint, scheduleAfter, trendWindowMs } from "./line.ts";
import {
  type PairedAnswer, type PairedCount, type PairedQueue, SEND_EVERY_MS, type Saved, SIGNAL_KEY, type Use, clockOffset, countRuns, leaseLeftMs,
  listsRuns, newestSeq, parseSaved, savedName, shiftFinished, shiftRuns, signalOf, statusOf,
} from "./paired.ts";
import { type Place, thisPlace } from "./place.server.ts";
import { type ReceiverState, firewallOf, nextStep, readHomeNetworks, readReceiverState, receiverRuns } from "./receiver.server.ts";

/** The receiver writes a file and renames it into place, so one short wait gathers both events. */
const WATCH_DELAY_MS = 25;

/** Each run's recent readings, oldest first, on the sender's clock. */
type Trends = Record<string, UsagePoint[]>;
type Kept = { seq: number; saved: Saved; offset: number; trends: Trends; /** When this process took it, on the clock nobody sets. */ since: number };

/** The sender sends each reading once; the home keeps a run's last ones for its trend. A message can repeat the last reading. */
function trendsWith(before: Trends, use: Use | undefined): Trends {
  if (!use) return {};
  return Object.fromEntries(Object.entries(use.runs).map(([id, { cpu, memoryBytes }]) => {
    const earlier = (before[id] ?? []).filter((point) => point.at < use.at && use.at - point.at <= trendWindowMs(SEND_EVERY_MS));
    return [id, [...earlier, { at: use.at, cpu, memoryBytes }]];
  }));
}

/** A sent reading as this panel draws one of its own, on the home's clock. */
function usageOf(use: Use, trends: Trends, offset: number): LiveUsage {
  const at = use.at + offset;
  return {
    at,
    supported: true,
    runs: Object.fromEntries(Object.entries(use.runs).map(([id, reading]) => [id, { ...reading, at }])),
    history: Object.fromEntries(Object.entries(trends).map(([id, points]) => [id, points.map((point) => ({ ...point, at: point.at + offset }))])),
    ...(use.endedLeftOut ? { endedLeftOut: true } : {}),
  };
}

export type PairedServer = {
  read: (input: unknown, context: ServerContext) => Promise<PairedAnswer>;
  /** Looks once and keeps following the received queues, if a receiver is set up; otherwise it does nothing at all. */
  follow: (context: ServerContext) => Promise<void>;
};

/**
 * Serves the queues other computers sent to this home. They stay in memory: the panel's store only gets a small signal
 * when one changed. It opens no network connection and holds no key.
 */
export function createPairedServer(
  place: Place = thisPlace(),
  now: () => number = Date.now,
  mono: () => number = () => performance.now(),
): PairedServer {
  const kept = new Map<string, Kept>();
  let watcher: { folder: string; active: FSWatcher } | undefined;
  let soon: ReturnType<typeof setTimeout> | undefined;
  let stopExpiry: (() => void) | undefined;
  let revision = 0;
  /** What the signal was last written for; null once the store is known to hold none. */
  let signalled: string | null | undefined;
  let refreshing: Promise<unknown> = Promise.resolve();

  /** Takes each allowed computer's highest-numbered file; a queue already taken never gives way to a lower number. */
  async function take(state: ReceiverState): Promise<void> {
    for (const id of kept.keys()) if (!state.computers.includes(id)) kept.delete(id);
    let names: string[];
    try {
      names = await readdir(state.queues);
    } catch {
      return;
    }
    for (const id of state.computers) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const before = kept.get(id);
        const seq = newestSeq(names, id);
        if (seq <= (before?.seq ?? 0)) break;
        try {
          const saved = parseSaved(JSON.parse(await readFile(join(state.queues, savedName(id, seq)), "utf8")));
          if (saved?.message.seq === seq) {
            kept.set(id, {
              seq, saved, offset: clockOffset(before?.offset ?? 0, saved),
              trends: trendsWith(before?.trends ?? {}, saved.message.use), since: mono(),
            });
          }
          break;
        } catch {
          // A newer file took its place between the listing and the read, so list again.
          names = await readdir(state.queues).catch(() => []);
        }
      }
    }
  }

  function countOf(id: string, at: number): PairedCount {
    const own = kept.get(id);
    const remainingMs = own ? leaseLeftMs(own.saved.receivedAt, at, mono() - own.since) : 0;
    const status = statusOf(own?.saved, remainingMs);
    return { id, status, ...(own && listsRuns(status) ? countRuns(own.saved.message.runs) : {}), remainingMs };
  }

  function queueOf(id: string, at: number): PairedQueue {
    const own = kept.get(id);
    const { status, remainingMs } = countOf(id, at);
    if (!own) return { id, status, remainingMs };
    const { receivedAt, message } = own.saved;
    if (!listsRuns(status)) return { id, status, remainingMs, receivedAt };
    return {
      id, status, remainingMs, receivedAt,
      runs: shiftRuns(message.runs, own.offset),
      ...(message.use ? { use: usageOf(message.use, own.trends, own.offset) } : {}),
      ...(message.finished ? { finished: shiftFinished(message.finished, own.offset) } : {}),
    };
  }

  /**
   * Written only when what a window would draw changed, never for a queue that merely arrived again. What runs use is
   * left out: it changes with every message, and a window that draws it asks for it.
   */
  async function signal(context: ServerContext, state: ReceiverState | null): Promise<void> {
    stopExpiry?.();
    stopExpiry = undefined;
    const at = now();
    const ids = state?.computers ?? [];
    if (!ids.length) {
      // After a restart a signal saved by the last run may still be there, so look once before removing.
      if (signalled !== null && (signalled !== undefined || (await context.db.get(SIGNAL_KEY)) !== undefined)) {
        await context.db.delete(SIGNAL_KEY);
      }
      signalled = null;
      return;
    }
    const drawn = JSON.stringify(ids.map((id) => [countOf(id, at).status, kept.get(id)?.offset, kept.get(id)?.saved.message.runs, kept.get(id)?.saved.message.finished]));
    if (drawn !== signalled) {
      signalled = drawn;
      revision = Math.max(revision + 1, at);
      await context.db.set(SIGNAL_KEY, signalOf(revision, ids.map((id) => countOf(id, at))));
    }
    const leases = ids.map((id) => countOf(id, at).remainingMs).filter((left) => left > 0);
    stopExpiry = leases.length ? scheduleAfter(() => void refresh(context), Math.min(...leases) + 1, { unref: true }) : undefined;
  }

  function watchQueues(context: ServerContext, folder: string | undefined) {
    if (watcher && watcher.folder !== folder) {
      const { active } = watcher;
      watcher = undefined;
      active.close();
    }
    if (!folder || watcher) return;
    try {
      // A Mac does not say when the folder is deleted, so nothing would close the watcher and let a process end.
      const active = watch(folder, { persistent: false }, () => {
        // Keep the first deadline: a trailing one could never fire while several computers send.
        soon ??= setTimeout(() => {
          soon = undefined;
          void refresh(context);
        }, WATCH_DELAY_MS);
      });
      const lost = () => { if (watcher?.active === active) watcher = undefined; };
      active.on("error", () => {
        lost();
        active.close();
      });
      active.on("close", lost);
      watcher = { folder, active };
    } catch {
      // The folder appears with the first queue after a restart. The next look tries again.
    }
  }

  /** One look at a time, so a slow read can never put back what a later one replaced. */
  function refresh(context: ServerContext): Promise<ReceiverState | null> {
    const next = refreshing.then(async () => {
      const state = await readReceiverState(place);
      if (state?.computers.length) await take(state);
      else kept.clear();
      watchQueues(context, state?.computers.length ? state.queues : undefined);
      await signal(context, state);
      return state;
    });
    refreshing = next.catch((error) => context.log(`Could not read other computers' queues: ${String(error)}`));
    return next;
  }

  return {
    follow: async (context) => {
      if (place.platform !== "linux") return;
      await refresh(context).catch(() => undefined);
    },
    read: async (input, context) => {
      const computerId = (input as { computerId?: unknown } | null)?.computerId;
      const state = await refresh(context);
      const at = now();
      const counts = (state?.computers ?? []).map((id) => countOf(id, at));
      const answer: PairedAnswer = { configured: counts.length > 0, counts };
      if (typeof computerId !== "string" || !computerId) return answer;
      const queue: PairedQueue = state?.computers.includes(computerId) ? queueOf(computerId, at) : { id: computerId, status: "waiting", remainingMs: 0 };
      if (queue.remainingMs > 0) return { ...answer, queue };
      const lastArrival = Math.max(0, ...[...kept.values()].map(({ saved }) => saved.receivedAt));
      const networks = state ? await readHomeNetworks(place) : [];
      const [runs, firewall] = state
        ? await Promise.all([receiverRuns(state, place), firewallOf(state.port, place, lastArrival, networks, at)])
        : [false, "unknown" as const];
      const setup = nextStep({ platform: place.platform, state, runs, firewall }, computerId, place, networks);
      return { ...answer, queue, setup };
    },
  };
}
