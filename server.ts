import type { BackgroundTask, ServerContext } from "@infinitary/contracts";
import { type BigIntStats, type FSWatcher, watch } from "node:fs";
import { isUtf8 } from "node:buffer";
import { open, readFile, stat } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { withJournal } from "./journal.ts";
import { LINE_KEY, type Reading, type Run, asRuns, keptReading } from "./line.ts";
import { type HeldIdentity, asHeldIdentities, createUsageSampler, readingsSupported } from "./proc-usage.ts";
import { DEFAULT_SECONDS, PACE_KEY, paceSeconds } from "./words.ts";

/** Infinitary's data folder: INFINITARY_DATA when set, else this system's own place for it. */
function dataFolder(): string {
  if (process.env.INFINITARY_DATA) return process.env.INFINITARY_DATA;
  if (platform() === "win32") return join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "infinitary");
  if (platform() === "darwin") return join(homedir(), "Library", "Application Support", "infinitary");
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "infinitary");
}

const FOLDER = join(dataFolder(), "load");
const HOLDS = join(FOLDER, "holds.json");
const JOURNAL = join(FOLDER, "journal.jsonl");
const JOURNAL_LIMIT = 1024 * 1024;
const WATCH_DELAY = 25;

type Stamp = BigIntStats | null | undefined;
type Clock = { wall: number; monotonic: number };
type Read = {
  reading: Reading;
  holds: Stamp;
  lineWords: string;
  journal?: Stamp;
  journalWords?: string;
  reused?: { clock: Clock; revision: number };
};
type Enrichment = { journal: BigIntStats; clock: Clock; runs: Run[] };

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

function sameStamp(a: Stamp, b: Stamp): boolean {
  if (!a || !b) return a === b;
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size
    && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function precise(journal: BigIntStats): boolean {
  // Coarse timestamps cannot distinguish two same-size writes in one tick.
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

async function tail(expected: BigIntStats): Promise<{ text: string; complete: boolean } | undefined> {
  const file = await open(JOURNAL, "r");
  try {
    const from = await file.stat({ bigint: true });
    if (!sameStamp(from, expected)) return;
    const length = Number(from.size > BigInt(JOURNAL_LIMIT) ? BigInt(JOURNAL_LIMIT) : from.size);
    const start = from.size - BigInt(length);
    const bytes = Buffer.allocUnsafe(length);
    let filled = 0;
    while (filled < length) {
      const { bytesRead } = await file.read(bytes, filled, length - filled, start + BigInt(filled));
      if (!bytesRead) return;
      filled += bytesRead;
    }
    return { text: bytes.toString("utf8"), complete: start === 0n && isUtf8(bytes) };
  } finally {
    await file.close();
  }
}

async function readLine(mine: number): Promise<Read | undefined> {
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
  const lineWords = "heavy-run line read";
  if (!runs.length) {
    invalidate();
    return { reading: { at, runs }, holds, lineWords };
  }
  let journal: Stamp;
  try {
    journal = await stat(JOURNAL, { bigint: true });
    if (!journal.isFile()) throw new Error("not a regular file");
    const kept = enrichment;
    if (kept && precise(journal) && sameStamp(kept.journal, journal) && sameHolds(runs, kept.runs)
      && continuous(kept.clock, time) && changed === revision) {
      if (mine === ticket) enrichment = { ...kept, clock: time };
      return { reading: { at, runs: kept.runs }, holds, journal, lineWords, journalWords: "heavy-run journal read", reused: { clock: time, revision } };
    }
    invalidate();
    const sample = await tail(journal);
    if (!sample) return;
    const detailed = withJournal(runs, sample.text, at);
    if (mine === ticket && changed === revision && sample.complete && detailed.lines && precise(journal)
      && detailed.stableFrom !== undefined && detailed.stableFrom <= at && continuous(time, clock())) {
      enrichment = { journal, clock: time, runs: detailed.runs };
    }
    return {
      reading: { at, runs: detailed.runs }, holds, journal, lineWords,
      journalWords: detailed.lines ? "heavy-run journal read" : "heavy-run journal has no lines of the expected shape",
    };
  } catch (error) {
    invalidate();
    const code = fileCode(error);
    if (journal === undefined) journal = code === "ENOENT" ? null : await stamp(JOURNAL);
    return { reading: { at, runs }, holds, journal, lineWords, journalWords: `heavy-run journal could not be read: ${code}` };
  }
}

async function stillCurrent(outcome: Read): Promise<boolean> {
  if ("journal" in outcome && !sameStamp(outcome.journal, await stamp(JOURNAL))) return false;
  if (!sameStamp(outcome.holds, await stamp(HOLDS))) return false;
  return !outcome.reused || (outcome.reused.revision === changed && continuous(outcome.reused.clock, clock()));
}

let publishing: Promise<unknown> = Promise.resolve();
let latestPublished = 0;
let lastLineWords = "";
let lastJournalWords = "";

function say(context: ServerContext, previous: string, words: string): string {
  if (words !== previous) context.log(words);
  return words;
}

function publish(context: ServerContext, mine: number, outcome: Read): Promise<void> {
  // Checking tickets alone cannot order asynchronous writes already sent to the store.
  const next = publishing.then(async () => {
    if (mine < latestPublished) return;
    const stored = await context.db.get(LINE_KEY);
    if (!await stillCurrent(outcome)) {
      if (mine === ticket) enrichment = undefined;
      return;
    }
    latestPublished = mine;
    if (keptReading(stored, outcome.reading)) return;
    lastLineWords = say(context, lastLineWords, outcome.lineWords);
    if (outcome.journalWords) lastJournalWords = say(context, lastJournalWords, outcome.journalWords);
    await context.db.set(LINE_KEY, outcome.reading);
  });
  publishing = next.catch(() => {});
  return next;
}

async function readExplicit(context: ServerContext): Promise<Reading> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const mine = ++ticket;
    const outcome = await readLine(mine);
    if (!outcome) continue;
    await publish(context, mine, outcome);
    if (await stillCurrent(outcome)) return outcome.reading;
    if (mine === ticket) enrichment = undefined;
  }
  // Do not let a stale wait authorize a draft when holds never settle.
  return { at: Date.now(), unreadable: true };
}

let refreshing: Promise<void> | undefined;
let pending: ServerContext | undefined;

function refresh(context: ServerContext): Promise<void> {
  pending = context;
  return refreshing ??= (async () => {
    try {
      while (pending) {
        const next = pending;
        pending = undefined;
        try {
          const mine = ++ticket;
          const outcome = await readLine(mine);
          if (outcome) await publish(next, mine, outcome);
        } catch (error) {
          next.log(`Could not refresh the heavy-run queue: ${String(error)}`);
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
    active.on("error", () => active.close());
    active.on("close", () => {
      if (watcher !== active) return;
      watcher = undefined;
      changed++;
      enrichment = undefined;
    });
  } catch {
    // The folder appears with the first heavy run. The next pace tick tries again.
  }
}

function arm(context: ServerContext, seconds: number) {
  if (paceTimer) clearTimeout(paceTimer);
  const period = Math.max(1, Math.round(seconds * 1000));
  function schedule(remaining: number) {
    // Node turns a timeout beyond the signed 32-bit limit into a 1 ms timeout.
    const delay = Math.min(remaining, 2_147_483_647);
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

const usageSampler = createUsageSampler({ readHolds: readRunningIdentities });

export const actions = {
  read: (_input: unknown, context: ServerContext) => readExplicit(context),
  usage: () => usageSampler.sample(),
  supported: () => readingsSupported(),
  pace: async (input: unknown, context: ServerContext) => {
    const seconds = paceSeconds(input);
    if (seconds === undefined) throw new Error("Enter a number of seconds above 0.");
    await context.db.set(PACE_KEY, { seconds });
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
      if (paceTimer) return;
      const saved = await context.db.get(PACE_KEY);
      if (!paceTimer) arm(context, paceSeconds(saved) ?? DEFAULT_SECONDS);
      return refresh(context);
    },
  },
};
