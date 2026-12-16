import type { BackgroundTask, ServerContext } from "@infinitary/contracts";
import { type FSWatcher, watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { journalNote, withJournal } from "./journal.ts";
import { LINE_KEY, type Reading, type Run, asRuns } from "./line.ts";
import { PACE_KEY, paceMs } from "./words.ts";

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

async function readJournal(): Promise<{ text: string; words: string }> {
  try {
    const bytes = await readFile(join(FOLDER, "journal.jsonl"));
    const slice = bytes.length > JOURNAL_LIMIT ? bytes.subarray(bytes.length - JOURNAL_LIMIT) : bytes;
    const text = slice.toString("utf8");
    return { text, words: journalNote(text) };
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
  return { reading: { at, runs: withJournal(runs, journal.text, at) }, lineWords: "heavy-run line read", journalWords: journal.words };
}

function sameRuns(stored: unknown, reading: Reading): boolean {
  if (!stored || typeof stored !== "object") return false;
  const saved = stored as { runs?: unknown; unreadable?: unknown };
  if ("unreadable" in reading) return saved.unreadable === true;
  return saved.unreadable !== true && Array.isArray(saved.runs) && JSON.stringify(saved.runs) === JSON.stringify(reading.runs);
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
  const stored = await context.db.get(LINE_KEY);
  const storedAt = stored && typeof stored === "object" ? (stored as { at?: unknown }).at : undefined;
  const fresh = typeof storedAt === "number" && outcome.reading.at - storedAt < 60_000;
  if (fresh && sameRuns(stored, outcome.reading)) return stored as Reading;
  if (mine !== ticket) return outcome.reading;
  lastLineWords = say(context, lastLineWords, outcome.lineWords);
  if (outcome.journalWords) lastJournalWords = say(context, lastJournalWords, outcome.journalWords);
  await context.db.set(LINE_KEY, outcome.reading);
  return outcome.reading;
}

let watcher: FSWatcher | undefined;
let soon: ReturnType<typeof setTimeout> | undefined;
let paceTimer: ReturnType<typeof setInterval> | undefined;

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

function arm(context: ServerContext, ms: number) {
  if (paceTimer) clearInterval(paceTimer);
  paceTimer = setInterval(() => {
    follow(context);
    void read(context);
  }, ms);
}

export const actions = {
  read: (_input: unknown, context: ServerContext) => read(context),
  pace: async (input: unknown, context: ServerContext) => {
    const ms = paceMs(input);
    await context.db.set(PACE_KEY, ms);
    arm(context, ms);
    return ms;
  },
};

export const background: Record<string, BackgroundTask> = {
  // The host will not run a background task faster than once a minute, so the
  // chosen pace is this process's own timer. This tick starts the watcher, rearms it and reads the line.
  line: {
    everyMs: 60_000,
    run: async (context) => {
      follow(context);
      const saved = paceMs(await context.db.get(PACE_KEY));
      arm(context, saved);
      return read(context);
    },
  },
};
