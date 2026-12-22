import type { BackgroundTask, ServerContext } from "@infinitary/contracts";
import { type BigIntStats, type FSWatcher, constants, watch } from "node:fs";
import { hash } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { open, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { withJournal, withinWindow } from "./journal.ts";
import { DEFAULT_PACE_MS, FINISHED_KEY, type Finished, LINE_KEY, MAX_TIMEOUT_MS, type Reading, type Run, asRuns, finishedWindowMs, keptReading, paceToMs, packFinished } from "./line.ts";
import { type LogReader, type LogReading, createLogReader } from "./log-queue.server.ts";
import { createPairedServer } from "./paired.server.ts";
import { dataFolder, thisPlace } from "./place.server.ts";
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
/** ms. How soon a change shows on Windows, where nothing may watch the folder. */
const LOG_EVERY = 1_000;
/**
 * On Windows the queue comes from Infinitary's log alone. A program there that has holds.json open, or watches its
 * folder, can make Infinitary's next save fail, and Infinitary then starts no heavy run until it restarts.
 */
const readLog = PLACE.platform === "win32" ? createLogReader(JOURNAL) : undefined;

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
  /** What the log said, where the reading comes from it. */
  log?: LogReading;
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

/** What the log's text told about the runs, so that a log nothing was added to is not gone through again. */
let details: { text: string; count: number; window?: number; runs: Run[]; finished?: Finished } | undefined;

function detailsOf({ text, runs }: LogReading, at: number, window?: number): { runs: Run[]; finished?: Finished } {
  // The same text can only lose runs, so the same count means the same runs.
  if (details?.text === text && details.count === runs.length && details.window === window) {
    return { runs: details.runs, finished: details.finished && withinWindow(details.finished, at) };
  }
  const found = withJournal(runs, text, at, window);
  // A line written after `at` counts only from the next look on.
  details = found.stableFrom !== undefined && found.stableFrom <= at
    ? { text, count: runs.length, window, runs: found.runs, finished: found.finished } : undefined;
  return found;
}

async function readFromLog(read: LogReader, context: ServerContext): Promise<Read> {
  const window = await finishedWanted(context);
  const at = Date.now();
  // Infinitary runs this process, so it is running.
  const log = await read(true);
  const base = { holds: null, log, wanted: window !== undefined };
  if (log.state === "unreadable") return { ...base, reading: { at, unreadable: true }, lineWords: "heavy-run log could not be read" };
  if (log.unwritten) return { ...base, reading: { at, runs: [] }, lineWords: "heavy-run log not written yet: no heavy runs" };
  const { runs, finished } = detailsOf(log, at, window);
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
/** What the log said for the queue published last. A look whose queue was passed over must not count as shown. */
let shownLog: LogReading | undefined;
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
    shownLog = outcome.log;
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

let following = false;

function followLog(read: LogReader, context: ServerContext) {
  if (following) return;
  following = true;
  const next = () => {
    const timer = setTimeout(async () => {
      const { state, text, runs } = await read(true);
      if (state !== shownLog?.state || text !== shownLog.text || runs.length !== shownLog.runs.length) await refresh(context);
      next();
    }, LOG_EVERY);
    timer.unref?.();
  };
  next();
}

function follow(context: ServerContext) {
  if (readLog) return followLog(readLog, context);
  if (watcher) return;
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
  const period = paceToMs(seconds);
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

export const actions = {
  read: (_input: unknown, context: ServerContext) => readExplicit(context),
  usage: async (_input?: unknown, context?: ServerContext) => usageSampler.sample(await resolvePaceMs(context)),
  supported: () => readingsSupported(),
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
