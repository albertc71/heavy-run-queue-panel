import type { BackgroundTask, ServerContext } from "@infinitary/contracts";
import { readFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { type Demand, latestBlock, LINE_KEY, type LineReading, type ReadRun, type SavedRun, asDemand, asSavedRuns } from "./line";

/** The app's data folder: INFINITARY_DATA when set, else the platform's own place for it. */
function dataFolder(): string {
  const set = process.env.INFINITARY_DATA;
  if (set) return set;
  if (platform() === "win32") return join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "infinitary");
  if (platform() === "darwin") return join(homedir(), "Library", "Application Support", "infinitary");
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "infinitary");
}

/** The app keeps its journal within 1 MiB; a larger file is read from its last 1 MiB. */
const JOURNAL_LIMIT = 1024 * 1024;

/** One journal line, the fields the panel reads; every one but `at` and `event` may be absent. */
type JournalLine = {
  at: number;
  event: string;
  taskId?: string;
  hold?: string;
  demand?: Demand;
  capacity?: Demand | null;
  pressure?: unknown;
};

/** A damaged timestamp must not bring an earlier block back into view. */
function parseJournal(text: string): JournalLine[] {
  const lines: JournalLine[] = [];
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!value || typeof value !== "object") continue;
    const entry = value as Record<string, unknown>;
    const at = typeof entry.at === "string" ? Date.parse(entry.at) : Number.NaN;
    if (typeof entry.event !== "string") continue;
    if (!Number.isFinite(at) || new Date(at).toISOString() !== entry.at || at > Date.now()) {
      if (typeof entry.hold === "string") lines.push({ at: 0, hold: entry.hold, event: "invalid" });
      continue;
    }
    const demand = asDemand(entry.demand);
    const capacity = entry.capacity === null ? null : asDemand(entry.capacity);
    lines.push({
      at,
      event: entry.event,
      ...(typeof entry.taskId === "string" ? { taskId: entry.taskId } : {}),
      ...(typeof entry.hold === "string" ? { hold: entry.hold } : {}),
      ...(demand ? { demand } : {}),
      ...(capacity !== null || entry.capacity === null ? { capacity } : {}),
      pressure: entry.pressure,
    });
  }
  return lines;
}

function sameDemand(a: Demand | undefined, b: Demand): boolean {
  return a !== undefined && a.cpu === b.cpu && a.memoryBytes === b.memoryBytes;
}

/** When a running run's program exited: its latest exited line, unless an admit or lapse for it came later. */
function exitedAt(run: SavedRun, lines: JournalLine[]): number | undefined {
  if (run.state !== "running" || !run.id) return undefined;
  let at: number | undefined;
  for (const line of lines) {
    if (line.hold !== run.id || line.taskId !== run.taskId) continue;
    if (line.event === "exited") at = line.at;
    else if (line.event === "admit" || line.event === "lapse") at = undefined;
  }
  return at;
}

/**
 * How many times this run's task asked for a run of this size since it last
 * started one for another hold: the wait lines up to this run's own latest
 * wait. Only 2 or more counts as tries.
 */
function tries(run: SavedRun, lines: JournalLine[]): { tries: number; firstAsked: number } | undefined {
  if (!run.id) return undefined;
  let own = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].event === "wait" && lines[i].hold === run.id) {
      own = i;
      break;
    }
  }
  if (own < 0) return undefined;
  let count = 0;
  let firstAsked = 0;
  for (let i = own; i >= 0; i--) {
    const line = lines[i];
    if (line.taskId !== run.taskId || !sameDemand(line.demand, run.demand)) continue;
    if (line.event === "admit" && line.hold !== run.id) break;
    if (line.event === "wait") {
      count++;
      firstAsked = line.at;
    }
  }
  return count >= 2 ? { tries: count, firstAsked } : undefined;
}

function withJournal(runs: SavedRun[], lines: JournalLine[], at: number): ReadRun[] {
  return runs.map((run) => {
    const exited = exitedAt(run, lines);
    const block = latestBlock(run, lines, at);
    return { ...run, ...(exited !== undefined ? { exitedAt: exited } : {}), ...tries(run, lines), ...(block ? { block } : {}) };
  });
}

/** The journal's lines, or the words for why there are none to read. */
async function readJournal(folder: string): Promise<{ lines: JournalLine[]; words: string }> {
  try {
    const bytes = await readFile(join(folder, "load", "journal.jsonl"));
    const text = (bytes.length > JOURNAL_LIMIT ? bytes.subarray(bytes.length - JOURNAL_LIMIT) : bytes).toString("utf8");
    const lines = parseJournal(text);
    if (lines.length === 0) return { lines, words: "heavy-run journal has no lines of the expected shape" };
    return { lines, words: "heavy-run journal read" };
  } catch (error) {
    return { lines: [], words: `heavy-run journal could not be read: ${(error as { code?: string }).code ?? String(error)}` };
  }
}

let lastWords = "";
let lastJournalWords = "";

/** Reads this computer's saved heavy-run line and keeps what the panel shows under `line`. */
async function readLine(context: ServerContext): Promise<LineReading> {
  const folder = dataFolder();
  const path = join(folder, "load", "holds.json");
  let reading: LineReading;
  let words: string;
  try {
    const runs = asSavedRuns(JSON.parse(await readFile(path, "utf8")));
    if (runs) {
      const journal = await readJournal(folder);
      if (journal.words !== lastJournalWords) context.log(journal.words);
      lastJournalWords = journal.words;
      const at = Date.now();
      reading = { at, runs: withJournal(runs, journal.lines, at) };
      words = "heavy-run line read";
    } else {
      reading = { at: Date.now(), unreadable: true };
      words = "heavy-run line file is not the expected shape";
    }
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ENOENT") {
      // The app writes holds.json only on the line's first change, so a computer that has never had a heavy run has none.
      reading = { at: Date.now(), runs: [] };
      words = "heavy-run line file not written yet: no heavy runs";
    } else {
      reading = { at: Date.now(), unreadable: true };
      words = `heavy-run line file could not be read: ${code ?? String(error)}`;
    }
  }
  if (words !== lastWords) context.log(words);
  lastWords = words;
  await context.db.set(LINE_KEY, reading);
  return reading;
}

export const actions = {
  read: (_input: unknown, context: ServerContext) => readLine(context),
};

export const background: Record<string, BackgroundTask> = {
  line: { everyMs: 60_000, run: readLine },
};
