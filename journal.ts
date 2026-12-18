import { type AdmitBasis, type Block, type Demand, type Run, asBasis, asDemand, isTime } from "./line.ts";

type Entry = {
  at: number;
  event: string;
  taskId?: string;
  hold?: string;
  demand: Demand | null;
  capacity: unknown;
  pressure: unknown;
  ahead?: number;
  basis?: AdmitBasis;
};

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3}Z$/;

/**
 * A damaged time still names its run, so an older block does not come back. A time that does not round-trip is damaged.
 * A line that names none of the current runs or their tasks changes only the line count and the newest time, so
 * when its time is plainly sound it is counted without being converted or kept. Any doubt takes the full path.
 */
function parse(text: string, runs: Run[]): { entries: Entry[]; skipped: number; stableFrom?: number } {
  const entries: Entry[] = [];
  const now = Date.now();
  // Times of this fixed width sort as text.
  const latest = new Date(now).toISOString();
  const holds = new Set(runs.map((run) => run.id));
  const tasks = new Set(runs.map((run) => run.taskId));
  // Exit keys join hold and task with NUL, so a NUL inside a current name could match an unrelated line.
  const separable = !runs.some((run) => run.id?.includes("\0") || run.taskId.includes("\0"));
  let skipped = 0;
  let newestSkipped = "";
  // The last date shown to exist. No time of the fixed pattern starts with the initial value.
  let realDay = "-";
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
    const hold = typeof entry.hold === "string" ? entry.hold : undefined;
    const taskId = typeof entry.taskId === "string" ? entry.taskId : undefined;
    const iso = entry.at;
    if (separable && !(hold && holds.has(hold)) && !(taskId && tasks.has(taskId))
      && typeof iso === "string" && iso.length === latest.length && iso <= latest && ISO_TIME.test(iso)) {
      // The pattern bounds the clock, so only a date not just seen still needs converting.
      if (!iso.startsWith(realDay)) {
        const stamp = Date.parse(iso);
        if (Number.isFinite(stamp) && new Date(stamp).toISOString() === iso) realDay = iso.slice(0, 10);
      }
      if (iso.startsWith(realDay)) {
        skipped++;
        if (iso > newestSkipped) newestSkipped = iso;
        continue;
      }
    }
    const at = typeof iso === "string" ? Date.parse(iso) : Number.NaN;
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
      ...(asBasis(entry.basis) ? { basis: asBasis(entry.basis) } : {}),
      ahead: typeof entry.ahead === "number" && Number.isSafeInteger(entry.ahead) && entry.ahead >= 0 ? entry.ahead : undefined,
    });
  }
  if (stableFrom !== undefined && newestSkipped) stableFrom = Math.max(stableFrom, Date.parse(newestSkipped));
  return { entries, skipped, stableFrom };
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
  const { entries: lines, skipped, stableFrom } = parse(text, runs);
  const last = new Map<string, Entry>();
  const exited = new Map<string, number>();
  // A hold's start is its newest admit with no lapse after it, so a run admitted again after a lapse shows its own
  // basis, not the earlier one's. A wait line does not end it: the app journals a run that starts at once as admit, then wait.
  const started = new Map<string, Entry>();
  for (const entry of lines) {
    if (entry.hold) last.set(entry.hold, entry);
    if (entry.hold && entry.event === "admit") started.set(entry.hold, entry);
    else if (entry.hold && entry.event === "lapse") started.delete(entry.hold);
    if (entry.hold && entry.taskId) {
      const key = `${entry.hold}\0${entry.taskId}`;
      if (entry.event === "exited") exited.set(key, entry.at);
      else if (entry.event === "admit" || entry.event === "lapse") exited.delete(key);
    }
  }
  return {
    lines: lines.length + skipped,
    stableFrom,
    runs: runs.map((run) => {
      if (!run.id) return run;
      const exitedAt = run.state === "running" ? exited.get(`${run.id}\0${run.taskId}`) : undefined;
      const observed = run.state === "waiting" ? last.get(run.id) : undefined;
      const block = blockOf(observed, run, readAt);
      const aheadAtJoin = observed?.event === "wait" && observed.at >= run.joined && observed.at <= readAt
        && sameSize(observed, run) ? observed.ahead : undefined;
      const asked = triesOf(run, lines);
      const admit = run.state === "running" ? started.get(run.id) : undefined;
      const basis = admit?.basis !== undefined && admit.taskId === run.taskId && isTime(admit.at)
        && admit.at >= run.joined && admit.at <= readAt ? admit.basis : undefined;
      return {
        ...run,
        ...(exitedAt !== undefined ? { exitedAt } : {}),
        ...(block ? { block } : {}),
        ...(aheadAtJoin !== undefined ? { aheadAtJoin } : {}),
        ...(basis ? { basis } : {}),
        ...(asked ?? {}),
      };
    }),
  };
}
