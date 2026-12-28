import type { BackgroundTask, ServerContext } from "@infinitary/contracts";
import { type BigIntStats, type FSWatcher, constants, watch } from "node:fs";
import { hash, randomUUID } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { open, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { withJournal, withinWindow } from "./journal.ts";
import { DEFAULT_PACE_MS, FINISHED_KEY, type Finished, LINE_KEY, MAX_TIMEOUT_MS, type Reading, type Run, asRuns, finishedWindowMs, keptReading, paceToMs, packFinished } from "./line.ts";
import { type LogReader, createLogDetails, createLogReader } from "./log-queue.server.ts";
import { createPairedServer } from "./paired.server.ts";
import { queueHistory } from "./queue-history.ts";
import { dataFolder, thisPlace } from "./place.server.ts";
import { readOwnerScopes } from "./memory-owners.ts";
import { type HeldIdentity, asHeldIdentities, createUsageSampler, readingsSupported } from "./proc-usage.ts";
import { DEFAULT_SECONDS, DISPLAY_KEYS, PACE_KEY, paceSeconds, parseSurfaceDisplay } from "./words.ts";

const PLACE = thisPlace();
const FOLDER = join(dataFolder(PLACE), "load");
const HOLDS = join(FOLDER, "holds.json");
const JOURNAL = join(FOLDER, "journal.jsonl");
const JOURNAL_LIMIT = 1024 * 1024;
const WATCH_DELAY = 25;
/** ms. A thrown-away background read is repeated at once only after this long without a publication. */
const REREAD_QUIET = 100;
/** ms. The longest check interval on Windows, where nothing may watch the folder. */
const LOG_EVERY = 1_000;
/**
 * On Windows the queue comes from Infinitary's log alone. A program there that has holds.json open, or watches its
 * folder, can make Infinitary's next save fail, and Infinitary then starts no heavy run until it restarts.
 */
const readLog = PLACE.platform === "win32" ? createLogReader(JOURNAL) : undefined;
const detailsOf = createLogDetails();

type Stamp = BigIntStats | null | undefined;
type Clock = { wall: number; monotonic: number };
type History = {
  journal: BigIntStats;
  runs: Run[];
  reused?: { clock: Clock; revision: number };
};
type Read = {
  reading: Reading;
  holds: Stamp;
  lineWords: string;
  history?: History;
  journalWords?: string;
  finished?: Finished;
  /** Whether a surface showed Finished when the line was read; absent where the journal was never asked for. */
  wanted?: boolean;
};
type Enrichment = { journal: BigIntStats; digest: string; clock: Clock; runs: Run[]; finished?: Finished; window?: number };

let enrichment: Enrichment | undefined;
let changed = 0;
let ticket = 0;

function fileCode(error: unknown): string {
  return (error as { code?: string }).code ?? String(error);
}

async function stamp(path: string): Promise<Stamp> {
  try {
    return await stat(path, { bigint: true });
  } catch (error) {
    return fileCode(error) === "ENOENT" ? null : undefined;
  }
}

/** On Windows even stat opens the file. No reading comes from it there, so none goes out of date with it. */
const holdsNow = (): Promise<Stamp> => readLog ? Promise.resolve(null) : stamp(HOLDS);

function sameStamp(a: Stamp, b: Stamp): boolean {
  if (!a || !b) return a === b;
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size
    && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function precise(journal: BigIntStats): boolean {
  // A coarse stamp is not useful for reuse, even before checking the bytes.
  return journal.ino !== 0n && journal.mtimeNs % 1_000_000n !== 0n && journal.ctimeNs % 1_000_000n !== 0n;
}

function sameHolds(a: Run[], b: Run[]): boolean {
  return a.length === b.length && a.every((run, i) => {
    const kept = b[i];
    return run.id === kept.id && run.taskId === kept.taskId && run.state === kept.state
      && run.joined === kept.joined && run.admitted === kept.admitted
      && run.demand.cpu === kept.demand.cpu && run.demand.memoryBytes === kept.demand.memoryBytes;
  });
}

function clock(): Clock {
  return { wall: Date.now(), monotonic: performance.now() };
}

function continuous(before: Clock, after: Clock): boolean {
  const elapsed = after.wall - before.wall;
  return elapsed >= 0 && Math.abs(elapsed - (after.monotonic - before.monotonic)) <= 5;
}

async function tail(): Promise<{ journal: BigIntStats; bytes: Buffer; uncut: boolean } | undefined> {
  const file = await open(JOURNAL, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const journal = await file.stat({ bigint: true });
    if (!journal.isFile()) throw new Error("not a regular file");
    const length = Number(journal.size > BigInt(JOURNAL_LIMIT) ? BigInt(JOURNAL_LIMIT) : journal.size);
    const start = journal.size - BigInt(length);
    const bytes = Buffer.allocUnsafe(length);
    let filled = 0;
    while (filled < length) {
      const { bytesRead } = await file.read(bytes, filled, length - filled, start + BigInt(filled));
      if (!bytesRead) return;
      filled += bytesRead;
    }
    return { journal, bytes, uncut: start === 0n };
  } finally {
    await file.close();
  }
}

/**
 * The widest window any surface shows its Finished section for, in milliseconds (Infinity: all the journal holds), or
 * undefined while none shows it. Then the journal is read and parsed exactly as without it.
 */
async function finishedWanted(context: ServerContext): Promise<number | undefined> {
  try {
    const [rail, list] = await Promise.all([context.db.get(DISPLAY_KEYS.rail), context.db.get(DISPLAY_KEYS.list)]);
    const shown = [parseSurfaceDisplay(rail), parseSurfaceDisplay(list)].filter((display) => display.showFinished);
    return shown.length ? Math.max(...shown.map((display) => finishedWindowMs(display.finishedWindow))) : undefined;
  } catch {
    return undefined;
  }
}

async function readFromLog(read: LogReader, context: ServerContext): Promise<Read> {
  const window = await finishedWanted(context);
  // Infinitary runs this process, so it is running.
  const log = await read(true);
  const { at } = log;
  const base = { holds: null, wanted: window !== undefined };
  if (log.state === "unreadable") return { ...base, reading: { at, unreadable: true }, lineWords: "heavy-run log could not be read" };
  if (log.unwritten) return { ...base, reading: { at, runs: [] }, lineWords: "heavy-run log not written yet: no heavy runs" };
  const { runs, finished } = detailsOf(log, window);
  const incomplete = log.state === "incomplete";
  return {
    ...base, ...(finished ? { finished } : {}),
    reading: { at, runs, ...(incomplete ? { incomplete } : {}) },
    lineWords: incomplete ? "heavy-run log read, but the queue may not be whole" : "heavy-run log read",
  };
}

async function readLine(mine: number, context: ServerContext): Promise<Read> {
  if (readLog) return readFromLog(readLog, context);
  const time = clock();
  const at = time.wall;
  const revision = changed;
  const invalidate = () => {
    if (mine === ticket) enrichment = undefined;
  };
  let holds: Stamp;
  let saved: string;
  try {
    const file = await open(HOLDS, "r");
    try {
      holds = await file.stat({ bigint: true });
      saved = await file.readFile("utf8");
    } finally {
      await file.close();
    }
  } catch (error) {
    invalidate();
    const code = fileCode(error);
    if (holds === undefined) holds = code === "ENOENT" ? null : await stamp(HOLDS);
    // The app writes this file on its first heavy run, so a missing file means none yet.
    if (code === "ENOENT") return { reading: { at, runs: [] }, holds, lineWords: "heavy-run line file not written yet: no heavy runs" };
    return { reading: { at, unreadable: true }, holds, lineWords: `heavy-run line file could not be read: ${code}` };
  }
  let runs: Run[] | null;
  try {
    runs = asRuns(JSON.parse(saved));
  } catch {
    runs = null;
  }
  if (!runs) {
    invalidate();
    return { reading: { at, unreadable: true }, holds, lineWords: "heavy-run line file is not the expected shape" };
  }
  const base: Read = { reading: { at, runs }, holds, lineWords: "heavy-run line read" };
  // Asked after the line is read, so the line's own read still starts at once.
  const window = await finishedWanted(context);
  const wanted = window !== undefined;
  base.wanted = wanted;
  // Runs that ended are in the journal, not in the line, so the Finished section reads it even while the line is empty.
  if (!runs.length && !wanted) {
    invalidate();
    return base;
  }
  try {
    const sample = await tail();
    if (!sample) {
      invalidate();
      return { ...base, journalWords: "heavy-run journal changed during the read" };
    }
    const { journal, bytes } = sample;
    const eligible = sample.uncut && bytes.length > 0 && precise(journal) && changed === revision;
    // Even nanosecond stamps may be identical across two writes in the same filesystem tick.
    const digest = eligible ? hash("sha256", bytes) : undefined;
    const kept = enrichment;
    if (kept && digest === kept.digest && kept.window === window && sameStamp(kept.journal, journal)
      && sameHolds(runs, kept.runs) && continuous(kept.clock, time)) {
      if (mine === ticket) enrichment = { ...kept, clock: time };
      // Nothing was written, but time has gone on: runs that left before the window drop out of the saved list.
      const finished = kept.finished && withinWindow(kept.finished, at);
      return {
        ...base, ...(finished ? { finished } : {}), journalWords: "heavy-run journal read",
        history: { journal, runs: kept.runs, reused: { clock: time, revision } },
      };
    }
    invalidate();
    const detailed = withJournal(runs, bytes.toString("utf8"), at, window);
    if (mine === ticket && digest && isUtf8(bytes) && detailed.lines
      && detailed.stableFrom !== undefined && detailed.stableFrom <= at && continuous(time, clock())) {
      enrichment = {
        journal, digest, clock: time, runs: detailed.runs, window,
        ...(detailed.finished ? { finished: detailed.finished } : {}),
      };
    }
    return {
      ...base, ...(detailed.finished ? { finished: detailed.finished } : {}), history: { journal, runs: detailed.runs },
      journalWords: detailed.lines ? "heavy-run journal read" : "heavy-run journal has no lines of the expected shape",
    };
  } catch (error) {
    invalidate();
    return { ...base, journalWords: `heavy-run journal could not be read: ${fileCode(error)}` };
  }
}

let publishing: Promise<unknown> = Promise.resolve();
let latestPublished = 0;
// Monotonic, so a wall clock change neither holds back nor forces a re-read.
let publishedAt = -Infinity;
let lastLineWords = "";
let lastJournalWords = "";

function say(context: ServerContext, previous: string, words: string): string {
  if (words !== previous) context.log(words);
  return words;
}

/** The finished list as last saved (JSON), null once removed, undefined until this server has saved or removed it. */
let savedFinished: string | null | undefined;

/**
 * The finished list has a key of its own, written only when its saved form differs from the last one written: a queue
 * change or journal append that ends no run, and does not age one out, writes nothing. The key is removed whenever there
 * is no list to vouch for, as the line reading carries none then: while no surface shows Finished, and while the journal
 * or holds file cannot be read, so a list is never shown beside a queue that was read without it.
 */
async function saveFinished(context: ServerContext, outcome: Read): Promise<void> {
  const finished = outcome.wanted === false ? undefined : outcome.finished;
  if (!finished) {
    // After a restart a list saved by the last run may still be there, so look once before removing.
    if (savedFinished !== null && (savedFinished !== undefined || (await context.db.get(FINISHED_KEY)) !== undefined)) {
      await context.db.delete(FINISHED_KEY);
    }
    savedFinished = null;
    return;
  }
  const { value } = packFinished(finished);
  const json = JSON.stringify(value);
  if (json === savedFinished) return;
  await context.db.set(FINISHED_KEY, value);
  savedFinished = json;
}

/** `moved` is called when the read is thrown away because holds.json is no longer the file it read. */
function publish(context: ServerContext, mine: number, outcome: Read, moved?: () => void): Promise<Reading | undefined> {
  // Checking tickets alone cannot order asynchronous writes already sent to the store.
  const next = publishing.then(async () => {
    if (mine < latestPublished) return;
    const stored = await context.db.get(LINE_KEY);
    const history = outcome.history;
    const [holds, journal] = await Promise.all([holdsNow(), history && stamp(JOURNAL)]);
    if (!sameStamp(holds, outcome.holds)) {
      if (mine === ticket) enrichment = undefined;
      moved?.();
      return;
    }
    let { reading, journalWords } = outcome;
    if (history) {
      const { reused } = history;
      if (sameStamp(history.journal, journal) && (!reused || (reused.revision === changed && continuous(reused.clock, clock())))) {
        reading = { at: reading.at, runs: history.runs };
      } else {
        // A journal append must not prevent a new holds snapshot or the saved-reading heartbeat. A run that left the
        // line stays finished whatever is appended after this read, so the finished list is saved either way.
        if (mine === ticket) enrichment = undefined;
        journalWords = "heavy-run journal changed during the read";
      }
    }
    latestPublished = mine;
    if (!keptReading(stored, reading)) {
      lastLineWords = say(context, lastLineWords, outcome.lineWords);
      if (journalWords) lastJournalWords = say(context, lastJournalWords, journalWords);
      await context.db.set(LINE_KEY, reading);
    }
    await saveFinished(context, outcome);
    publishedAt = performance.now();
    return reading;
  });
  publishing = next.catch(() => {});
  return next;
}

async function readExplicit(context: ServerContext): Promise<Reading> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const mine = ++ticket;
    const outcome = await readLine(mine, context);
    const published = await publish(context, mine, outcome);
    if (sameStamp(outcome.holds, await holdsNow())) return published ?? outcome.reading;
    if (mine === ticket) enrichment = undefined;
  }
  // Do not let a stale wait authorize a draft when holds never settle.
  return { at: Date.now(), unreadable: true };
}

type Startup = { resolve: () => void; reject: (error: unknown) => void };
let refreshing: Promise<void> | undefined;
let pending: { context: ServerContext; startup?: Startup; reread?: boolean } | undefined;

function refresh(context: ServerContext, startup?: Startup): Promise<void> {
  pending = { context, startup: startup ?? pending?.startup };
  return refreshing ??= (async () => {
    try {
      while (pending) {
        const next = pending;
        pending = undefined;
        try {
          const mine = ++ticket;
          const outcome = await readLine(mine, next.context);
          await publish(next.context, mine, outcome, () => {
            // Saves at a steady rate can land inside every read that waits out WATCH_DELAY first; one begun at once
            // has more of the gap before the next. A re-read never earns another; a pending refresh serves instead.
            if (!next.reread && performance.now() - publishedAt >= REREAD_QUIET) pending ??= { context: next.context, reread: true };
          });
          next.startup?.resolve();
        } catch (error) {
          if (next.startup) next.startup.reject(error);
          else next.context.log(`Could not refresh the heavy-run queue: ${String(error)}`);
        }
      }
    } finally {
      refreshing = undefined;
    }
  })();
}

let watcher: FSWatcher | undefined;
let soon: ReturnType<typeof setTimeout> | undefined;
let paceTimer: ReturnType<typeof setTimeout> | undefined;

function follow(context: ServerContext) {
  if (readLog || watcher) return;
  try {
    const active = watch(FOLDER, (event, name) => {
      if (watcher !== active) return;
      if (event === "rename" && name === "load") active.close();
      else if (name && name !== "holds.json" && name !== "journal.jsonl") return;
      changed++;
      enrichment = undefined;
      // Keep the first deadline: a trailing debounce could never fire during steady writes.
      soon ??= setTimeout(() => {
        soon = undefined;
        return refresh(context);
      }, WATCH_DELAY);
    });
    watcher = active;
    function lost() {
      if (watcher !== active) return;
      watcher = undefined;
      changed++;
      enrichment = undefined;
    }
    active.on("error", () => {
      lost();
      active.close();
    });
    active.on("close", lost);
  } catch {
    // The folder appears with the first heavy run. The next pace tick tries again.
  }
}

function arm(context: ServerContext, seconds: number) {
  if (paceTimer) clearTimeout(paceTimer);
  const period = Math.min(paceToMs(seconds), readLog ? LOG_EVERY : Infinity);
  function schedule(remaining: number) {
    // Node turns a timeout beyond the signed 32-bit limit into a 1 ms timeout.
    const delay = Math.min(remaining, MAX_TIMEOUT_MS);
    const timer = setTimeout(async () => {
      if (remaining > delay) return schedule(remaining - delay);
      const started = Date.now();
      try {
        follow(context);
        await refresh(context);
      } catch (error) {
        context.log(`Could not refresh the heavy-run queue: ${String(error)}`);
      } finally {
        // Don't overlap a slow read or undo a pace change made while it was running.
        if (paceTimer === timer) schedule(Math.max(1, period - (Date.now() - started)));
      }
    }, delay);
    timer.unref?.();
    paceTimer = timer;
  }
  schedule(period);
}

async function readRunningIdentities(): Promise<HeldIdentity[]> {
  try {
    const saved = await readFile(HOLDS, "utf8");
    return asHeldIdentities(JSON.parse(saved)) ?? [];
  } catch {
    return [];
  }
}

const paired = createPairedServer();
const usageSampler = createUsageSampler({ readHolds: readRunningIdentities });
let currentPaceMs: number | undefined;

async function resolvePaceMs(context?: ServerContext): Promise<number> {
  if (currentPaceMs !== undefined) return currentPaceMs;
  if (!context) return DEFAULT_PACE_MS;
  try {
    const saved = await context.db.get(PACE_KEY);
    // Keep a newer pace saved by actions.pace while this read was in flight.
    if (currentPaceMs === undefined) {
      currentPaceMs = paceToMs(paceSeconds(saved) ?? DEFAULT_SECONDS);
      usageSampler.setInterval(currentPaceMs);
    }
  } catch {
    return DEFAULT_PACE_MS;
  }
  return currentPaceMs ?? DEFAULT_PACE_MS;
}

async function readQueueHistory() {
  async function once() {
    try {
      let text: string;
      let runs: Run[] | null;
      let at: number;
      if (readLog) {
        const log = await readLog(true);
        if (log.state !== "ok") return;
        ({ text, runs, at } = log);
      } else {
        const file = await open(HOLDS, "r");
        let holds: BigIntStats;
        try {
          holds = await file.stat({ bigint: true });
          runs = asRuns(JSON.parse(await file.readFile("utf8")));
        } finally {
          await file.close();
        }
        if (!runs) return;
        const sample = await tail();
        if (!sample || !sameStamp(holds, await holdsNow()) || !sameStamp(sample.journal, await stamp(JOURNAL))) return;
        const start = sample.uncut ? 0 : sample.bytes.indexOf(10) + 1;
        if (!sample.uncut && start === 0) return;
        const bytes = sample.bytes.subarray(start);
        if (!isUtf8(bytes)) return;
        text = bytes.toString("utf8");
        at = Date.now();
      }
      const history = queueHistory(text, runs, at);
      return history && { ...history, waitingIds: runs.filter((run) => run.state === "waiting").map((run) => run.id ?? null) };
    } catch {
      return;
    }
  }
  let last: Awaited<ReturnType<typeof once>> = undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    last = await once();
    if (last?.reconciled) return last;
  }
  return last;
}

type OwnerSession = { surface: "rail" | "list"; controller?: AbortController; timer?: ReturnType<typeof setTimeout>; leaseMs: number };
export function createMemoryOwnerActions(reader = readOwnerScopes, place = PLACE) {
  const ownerSessions = new Map<string, OwnerSession>();
  function closeOwnerSession(id: string): void {
    const session = ownerSessions.get(id);
    if (!session) return;
    ownerSessions.delete(id);
    session.controller?.abort();
    if (session.timer) clearTimeout(session.timer);
  }
  function renewOwnerSession(id: string, session: OwnerSession): void {
    if (session.timer) clearTimeout(session.timer);
    function schedule(remaining: number) {
      const delay = Math.min(remaining, MAX_TIMEOUT_MS);
      session.timer = setTimeout(() => {
        if (remaining > delay) schedule(remaining - delay);
        else closeOwnerSession(id);
      }, delay);
      session.timer.unref?.();
    }
    schedule(session.leaseMs);
  }
  return {
    memoryOwnersOpen: async (input: unknown, context: ServerContext) => {
      const request = input && typeof input === "object" ? input as { surface?: unknown; paceMs?: unknown } : {};
      const surface = request.surface === "rail" || request.surface === "list" ? request.surface : null;
      if (!surface || !parseSurfaceDisplay(await context.db.get(DISPLAY_KEYS[surface])).showMemoryOwners) return null;
      const pace = request.paceMs === null ? Number.MAX_SAFE_INTEGER
        : typeof request.paceMs === "number" && Number.isFinite(request.paceMs) && request.paceMs > 0 ? request.paceMs : DEFAULT_PACE_MS;
      const id = randomUUID();
      const session: OwnerSession = { surface, leaseMs: Math.max(60_000, Math.min(Number.MAX_SAFE_INTEGER, pace * 2 + 10_000)) };
      ownerSessions.set(id, session);
      renewOwnerSession(id, session);
      return id;
    },
    memoryOwnersClose: (input: unknown) => {
      if (typeof input === "string") closeOwnerSession(input);
    },
    memoryOwners: async (input: unknown, context: ServerContext) => {
      const id = typeof input === "string" ? input : "";
      const session = ownerSessions.get(id);
      if (!session) return null;
      if (!parseSurfaceDisplay(await context.db.get(DISPLAY_KEYS[session.surface])).showMemoryOwners || ownerSessions.get(id) !== session) {
        closeOwnerSession(id);
        return null;
      }
      if (place.platform !== "linux") return { unavailable: "Memory owners require Linux cgroup v2." };
      renewOwnerSession(id, session);
      session.controller?.abort();
      const controller = new AbortController();
      session.controller = controller;
      const uid = place.uid;
      try {
        return await reader(join(place.root, `sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service`), controller.signal);
      } catch {
        if (controller.signal.aborted) return null;
        return { unavailable: "Linux cgroup memory readings are missing or unreadable." };
      } finally {
        if (session.controller === controller) session.controller = undefined;
      }
    },
  };
}

export const actions = {
  read: (_input: unknown, context: ServerContext) => readExplicit(context),
  queueHistory: () => readQueueHistory(),
  usage: async (_input?: unknown, context?: ServerContext) => usageSampler.sample(await resolvePaceMs(context)),
  supported: () => readingsSupported(),
  ...createMemoryOwnerActions(),
  readPaired: (input: unknown, context: ServerContext) => paired.read(input, context),
  pace: async (input: unknown, context: ServerContext) => {
    const seconds = paceSeconds(input);
    if (seconds === undefined) throw new Error("Enter a number of seconds above 0.");
    await context.db.set(PACE_KEY, { seconds });
    currentPaceMs = paceToMs(seconds);
    usageSampler.setInterval(currentPaceMs);
    arm(context, seconds);
  },
};

export const background: Record<string, BackgroundTask> = {
  // The host calls this at startup and every minute. Only the first call starts
  // the clock: later calls must neither reset a long interval nor poll early.
  line: {
    everyMs: 60_000,
    run: async (context) => {
      follow(context);
      // The queues other computers send have a watcher and a clock of their own; this only finds a receiver set up since.
      void paired.follow(context);
      if (paceTimer) return;
      const saved = await context.db.get(PACE_KEY);
      if (paceTimer) return;
      const seconds = paceSeconds(saved) ?? DEFAULT_SECONDS;
      currentPaceMs = paceToMs(seconds);
      usageSampler.setInterval(currentPaceMs);
      arm(context, seconds);
      return new Promise<void>((resolve, reject) => void refresh(context, { resolve, reject }));
    },
  },
};
