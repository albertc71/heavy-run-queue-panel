import type { BackgroundTask, ServerContext } from "@infinitary/contracts";
import { type FSWatcher, watch } from "node:fs";
import { readFile } from "node:fs/promises";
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
const JOURNAL_LIMIT = 1024 * 1024;

type Read = { reading: Reading; lineWords: string; journalWords?: string };

async function readJournal(): Promise<{ text: string; words?: string }> {
  try {
    const bytes = await readFile(join(FOLDER, "journal.jsonl"));
    const slice = bytes.length > JOURNAL_LIMIT ? bytes.subarray(bytes.length - JOURNAL_LIMIT) : bytes;
    return { text: slice.toString("utf8") };
  } catch (error) {
    return { text: "", words: `heavy-run journal could not be read: ${(error as { code?: string }).code ?? String(error)}` };
  }
}

async function readLine(): Promise<Read> {
  const at = Date.now();
  let saved: string;
  try {
    saved = await readFile(join(FOLDER, "holds.json"), "utf8");
  } catch (error) {
    const code = (error as { code?: string }).code;
    // The app writes this file on its first heavy run, so a missing file means none yet.
    if (code === "ENOENT") return { reading: { at, runs: [] }, lineWords: "heavy-run line file not written yet: no heavy runs" };
    return { reading: { at, unreadable: true }, lineWords: `heavy-run line file could not be read: ${code ?? String(error)}` };
  }
  let runs: Run[] | null;
  try {
    runs = asRuns(JSON.parse(saved));
  } catch {
    runs = null;
  }
  if (!runs) return { reading: { at, unreadable: true }, lineWords: "heavy-run line file is not the expected shape" };
  if (runs.length === 0) return { reading: { at, runs }, lineWords: "heavy-run line read" };
  const journal = await readJournal();
  const detailed = withJournal(runs, journal.text, at);
  return {
    reading: { at, runs: detailed.runs },
    lineWords: "heavy-run line read",
    journalWords: journal.words ?? (detailed.lines === 0
      ? "heavy-run journal has no lines of the expected shape"
      : "heavy-run journal read"),
  };
}

let ticket = 0;
let lastLineWords = "";
let lastJournalWords = "";

function say(context: ServerContext, previous: string, words: string): string {
  if (words !== previous) context.log(words);
  return words;
}

async function read(context: ServerContext): Promise<Reading> {
  const mine = ++ticket;
  const outcome = await readLine();
  if (mine !== ticket) return outcome.reading;
  const kept = keptReading(await context.db.get(LINE_KEY), outcome.reading);
  if (kept) return kept;
  if (mine !== ticket) return outcome.reading;
  lastLineWords = say(context, lastLineWords, outcome.lineWords);
  if (outcome.journalWords) lastJournalWords = say(context, lastJournalWords, outcome.journalWords);
  await context.db.set(LINE_KEY, outcome.reading);
  return outcome.reading;
}

let watcher: FSWatcher | undefined;
let soon: ReturnType<typeof setTimeout> | undefined;
let paceTimer: ReturnType<typeof setTimeout> | undefined;

/** Reads again a second after the app changes the line, so a burst of changes is one read. */
function follow(context: ServerContext) {
  if (watcher) return;
  try {
    watcher = watch(FOLDER, () => {
      soon ??= setTimeout(() => {
        soon = undefined;
        void read(context);
      }, 1000);
    });
    watcher.on("error", () => {
      watcher?.close();
      watcher = undefined;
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
        await read(context);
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
    const saved = await readFile(join(FOLDER, "holds.json"), "utf8");
    return asHeldIdentities(JSON.parse(saved)) ?? [];
  } catch {
    return [];
  }
}

const usageSampler = createUsageSampler({ readHolds: readRunningIdentities });

export const actions = {
  read: (_input: unknown, context: ServerContext) => read(context),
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
      return read(context);
    },
  },
};
