import { type Block, type Demand, type Run, asDemand, isTime } from "./line.ts";

type Entry = {
  at: number;
  event: string;
  taskId?: string;
  hold?: string;
  demand: Demand | null;
  capacity: unknown;
  pressure: unknown;
};

/**
 * One pass over the journal text. A damaged time still names its run, so an
 * older block does not come back. A time that does not round-trip is damaged,
 * matching the reader this replaces.
 */
function parse(text: string): Entry[] {
  const entries: Entry[] = [];
  const now = Date.now();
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
    if (typeof entry.event !== "string") continue;
    const at = typeof entry.at === "string" ? Date.parse(entry.at) : Number.NaN;
    const hold = typeof entry.hold === "string" ? entry.hold : undefined;
    const taskId = typeof entry.taskId === "string" ? entry.taskId : undefined;
    if (!Number.isFinite(at) || new Date(at).toISOString() !== entry.at || at > now) {
      if (hold) entries.push({ at: 0, event: "invalid", hold, demand: null, capacity: undefined, pressure: undefined });
      continue;
    }
    entries.push({
      at,
      event: entry.event,
      ...(taskId ? { taskId } : {}),
      ...(hold ? { hold } : {}),
      demand: asDemand(entry.demand),
      capacity: entry.capacity,
      pressure: entry.pressure,
    });
  }
  return entries;
}

function blockOf(entry: Entry | undefined, run: Run, readAt: number): Block | undefined {
  if (!entry || entry.event !== "blocked" || !run.id || entry.hold !== run.id || entry.taskId !== run.taskId) return;
  if (!isTime(entry.at) || entry.at < run.joined || entry.at > readAt) return;
  if (!entry.demand || entry.demand.cpu !== run.demand.cpu || entry.demand.memoryBytes !== run.demand.memoryBytes) return;
  const { at, capacity, pressure } = entry;
  if (pressure === "warning" || pressure === "critical") {
    return capacity === null ? { at, free: null, pressure } : undefined;
  }
  if (pressure !== undefined && pressure !== "normal") return;
  if (capacity === null) return { at, free: null };
  const free = asDemand(capacity);
  return free ? { at, free } : undefined;
}

function sameSize(line: Entry, run: Run): boolean {
  return line.taskId === run.taskId && !!line.demand
    && line.demand.cpu === run.demand.cpu && line.demand.memoryBytes === run.demand.memoryBytes;
}

/**
 * Asks for this size since another run of it last started. The walk starts at
 * this run's latest ask even when that ask was a different size, so a start
 * of another run still ends the count.
 */
function triesOf(run: Run, lines: Entry[]): { tries: number; firstAsked: number } | undefined {
  if (!run.id) return;
  let own = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].event === "wait" && lines[i].hold === run.id) {
      own = i;
      break;
    }
  }
  if (own < 0) return;
  let count = 0;
  let firstAsked = 0;
  for (let i = own; i >= 0; i--) {
    const line = lines[i];
    if (!sameSize(line, run)) continue;
    if (line.event === "admit" && line.hold !== run.id) break;
    if (line.event === "wait") {
      count++;
      firstAsked = line.at;
    }
  }
  return count >= 2 ? { tries: count, firstAsked } : undefined;
}

/** What the journal adds to each run. The text is scanned once; each run then reads that scan. */
export function withJournal(runs: Run[], text: string, readAt: number): Run[] {
  const lines = parse(text);
  const last = new Map<string, Entry>();
  const exited = new Map<string, number>();
  for (const entry of lines) {
    if (entry.hold) last.set(entry.hold, entry);
    if (entry.hold && entry.taskId) {
      const key = `${entry.hold}\0${entry.taskId}`;
      if (entry.event === "exited") exited.set(key, entry.at);
      else if (entry.event === "admit" || entry.event === "lapse") exited.delete(key);
    }
  }
  return runs.map((run) => {
    if (!run.id) return run;
    const exitedAt = run.state === "running" ? exited.get(`${run.id}\0${run.taskId}`) : undefined;
    const block = run.state === "waiting" ? blockOf(last.get(run.id), run, readAt) : undefined;
    const asked = triesOf(run, lines);
    return {
      ...run,
      ...(exitedAt !== undefined ? { exitedAt } : {}),
      ...(block ? { block } : {}),
      ...(asked ?? {}),
    };
  });
}

/** The last line for this hold, and a block only when that line is a block of this wait. */
export function latestBlock(run: Run, lines: Entry[], readAt: number): Block | undefined {
  if (!run.id || run.state !== "waiting") return;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].hold === run.id) return blockOf(lines[i], run, readAt);
  }
}
