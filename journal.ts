import { type Block, type Demand, type Run, asDemand, isTime } from "./line.ts";

type Entry = {
  at: number;
  event: string;
  taskId?: string;
  hold?: string;
  demand: Demand | null;
  capacity: unknown;
  pressure: unknown;
  ahead?: number;
};

/** A damaged time still names its run, so an older block does not come back. A time that does not round-trip is damaged. */
function parse(text: string): { entries: Entry[]; stableFrom?: number } {
  const entries: Entry[] = [];
  const now = Date.now();
  let stableFrom: number | undefined = text.endsWith("\n") ? 0 : undefined;
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      stableFrom = undefined;
      continue;
    }
    const entry = value && typeof value === "object" ? value as Record<string, unknown> : undefined;
    if (!entry || typeof entry.event !== "string") {
      stableFrom = undefined;
      continue;
    }
    const at = typeof entry.at === "string" ? Date.parse(entry.at) : Number.NaN;
    const hold = typeof entry.hold === "string" ? entry.hold : undefined;
    const taskId = typeof entry.taskId === "string" ? entry.taskId : undefined;
    if (!Number.isFinite(at) || new Date(at).toISOString() !== entry.at || at > now) {
      stableFrom = undefined;
      if (hold) entries.push({ at: 0, event: "invalid", hold, demand: null, capacity: undefined, pressure: undefined });
      continue;
    }
    if (stableFrom !== undefined) stableFrom = Math.max(stableFrom, at);
    entries.push({
      at,
      event: entry.event,
      ...(taskId ? { taskId } : {}),
      ...(hold ? { hold } : {}),
      demand: asDemand(entry.demand),
      capacity: entry.capacity,
      pressure: entry.pressure,
      ahead: typeof entry.ahead === "number" && Number.isSafeInteger(entry.ahead) && entry.ahead >= 0 ? entry.ahead : undefined,
    });
  }
  return { entries, stableFrom };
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

/** Reuse is safe only from the newest event time and only if the scan found no ambiguous lines. */
export function withJournal(runs: Run[], text: string, readAt: number): { runs: Run[]; lines: number; stableFrom?: number } {
  const { entries: lines, stableFrom } = parse(text);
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
  return {
    lines: lines.length,
    stableFrom,
    runs: runs.map((run) => {
      if (!run.id) return run;
      const exitedAt = run.state === "running" ? exited.get(`${run.id}\0${run.taskId}`) : undefined;
      const observed = run.state === "waiting" ? last.get(run.id) : undefined;
      const block = blockOf(observed, run, readAt);
      const aheadAtJoin = observed?.event === "wait" && observed.at >= run.joined && observed.at <= readAt
        && sameSize(observed, run) ? observed.ahead : undefined;
      const asked = triesOf(run, lines);
      return {
        ...run,
        ...(exitedAt !== undefined ? { exitedAt } : {}),
        ...(block ? { block } : {}),
        ...(aheadAtJoin !== undefined ? { aheadAtJoin } : {}),
        ...(asked ?? {}),
      };
    }),
  };
}
