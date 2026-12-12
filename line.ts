/** What a run declared, or what the line had left to give. */
export type Demand = { cpu: number; memoryBytes: number };

/** One heavy run as this computer's saved line keeps it, the fields the panel shows. */
export type SavedRun = {
  /** The run's hold id, when the saved line names it; the journal's lines name it too. */
  id?: string;
  taskId: string;
  state: "running" | "waiting";
  demand: Demand;
  joined: number;
  admitted?: number;
};

/** What the line's journal adds to a run, each fact optional and checked on its own. */
export type RunFacts = {
  block?: Block;
  /** A running run's program exited at this time, and no later admit or lapse undid it. */
  exitedAt?: number;
  /** Times this task asked for a run of this size since it last started one; only 2 or more. */
  tries?: number;
  /** When the first of those asks came. */
  firstAsked?: number;
};

export type ReadRun = SavedRun & RunFacts;

export type Block = {
  hold: string;
  taskId: string;
  demand: Demand;
  at: number;
  capacity: Demand | null;
  pressure?: "warning" | "critical";
};

export type LineReading = { at: number; runs: ReadRun[] } | { at: number; unreadable: true };

export const LINE_KEY = "line";
export const CARD_ID = "line";
export const CARD_TITLE = "Heavy-run queue · this computer";

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function timestamp(value: unknown): value is number {
  return isNumber(value) && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
}

export function asDemand(value: unknown): Demand | null {
  if (!value || typeof value !== "object") return null;
  const demand = value as Record<string, unknown>;
  if (!isNumber(demand.cpu) || !isNumber(demand.memoryBytes) || !Number.isSafeInteger(demand.memoryBytes)) return null;
  return { cpu: demand.cpu, memoryBytes: demand.memoryBytes };
}

/** One saved entry in the shape the panel relies on, or null when it is not that shape. */
export function asSavedRun(value: unknown): SavedRun | null {
  if (!value || typeof value !== "object") return null;
  const entry = value as Record<string, unknown>;
  const demand = asDemand(entry.demand);
  if (typeof entry.taskId !== "string" || !entry.taskId.trim()) return null;
  if (entry.state !== "running" && entry.state !== "waiting") return null;
  if (!demand || demand.cpu <= 0 || demand.memoryBytes <= 0) return null;
  if (!timestamp(entry.joined)) return null;
  if (entry.admitted !== undefined && !timestamp(entry.admitted)) return null;
  return {
    ...(typeof entry.id === "string" && entry.id.trim() ? { id: entry.id } : {}),
    taskId: entry.taskId,
    state: entry.state,
    demand,
    joined: entry.joined,
    ...(isNumber(entry.admitted) ? { admitted: entry.admitted } : {}),
  };
}

/** The whole saved file: an array whose every entry has the shape, or null. */
export function asSavedRuns(value: unknown): SavedRun[] | null {
  if (!Array.isArray(value)) return null;
  const runs: SavedRun[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const run = asSavedRun(entry);
    if (!run || (run.id && seen.has(run.id))) return null;
    if (run.id) seen.add(run.id);
    runs.push(run);
  }
  return runs;
}

/** The journal's facts on one stored run, each kept only when it is the right shape. */
function asRunFacts(value: Record<string, unknown>, run: SavedRun, at: number): RunFacts {
  const facts: RunFacts = {};
  if (
    run.state === "running" && timestamp(value.exitedAt) &&
    value.exitedAt >= (run.admitted ?? run.joined) && value.exitedAt <= at
  ) {
    facts.exitedAt = value.exitedAt;
  }
  if (isNumber(value.tries) && Number.isInteger(value.tries) && value.tries >= 2) facts.tries = value.tries;
  if (timestamp(value.firstAsked) && value.firstAsked <= at) facts.firstAsked = value.firstAsked;
  return facts;
}

function asBlock(value: unknown, run: SavedRun, readAt: number): Block | undefined {
  if (!value || typeof value !== "object" || run.state !== "waiting" || !run.id) return;
  const { hold, taskId, at, capacity, demand, pressure } = value as Record<string, unknown>;
  if (hold !== run.id || taskId !== run.taskId || !timestamp(at) || at < run.joined || at > readAt) return;
  const asked = asDemand(demand);
  if (!asked || asked.cpu !== run.demand.cpu || asked.memoryBytes !== run.demand.memoryBytes) return;
  const fact = { hold, taskId, at, demand: asked };
  if (pressure === "warning" || pressure === "critical") {
    if (capacity === null) return { ...fact, capacity, pressure };
    return;
  }
  if (pressure !== undefined && pressure !== "normal") return;
  if (capacity === null) return { ...fact, capacity };
  const room = asDemand(capacity);
  if (room) return { ...fact, capacity: room };
}

/** The last entry for this hold supersedes earlier blocks, even on a lapse or an unreadable observation. */
export function latestBlock(run: SavedRun, lines: { hold?: string; event: string }[], readAt: number) {
  if (!run.id || run.state !== "waiting") return;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.hold === run.id) return line.event === "blocked" ? asBlock(line, run, readAt) : undefined;
  }
}

export function asLineReading(value: unknown): LineReading | null {
  if (!value || typeof value !== "object") return null;
  const reading = value as Record<string, unknown>;
  const at = reading.at;
  if (!timestamp(at) || at > Date.now()) return null;
  const entries = reading.runs;
  const saved = asSavedRuns(entries);
  if (reading.unreadable === true || !saved || !Array.isArray(entries)) return { at, unreadable: true };
  const runs = saved.map((run, i) => {
    const block = asBlock(entries[i].block, run, at);
    return { ...run, ...asRunFacts(entries[i], run, at), ...(block ? { block } : {}) };
  });
  return { at, runs };
}

export type LineRun = ReadRun & { rowKey: string };

export function deriveLine(runs: ReadRun[]) {
  const running: LineRun[] = [];
  const exited: LineRun[] = [];
  const waiting: LineRun[] = [];
  runs.forEach((run, index) => {
    const group = run.state === "waiting" ? waiting : run.exitedAt === undefined ? running : exited;
    group.push({ ...run, rowKey: JSON.stringify([run.taskId, run.id ?? index]) });
  });
  return { running, exited, waiting };
}

/** How long a run has waited, or has run: now, 4m, 1h 5m. */
export function ageWords(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

/** The table's age: how long a run has waited or run, or how long ago its program exited. */
export function runAge(run: LineRun, now: number): string {
  if (run.exitedAt !== undefined) {
    const since = ageWords(now - run.exitedAt);
    return since === "now" ? "now" : `${since} ago`;
  }
  if (run.state === "running") return ageWords(now - (run.admitted ?? run.joined));
  return ageWords(now - run.joined);
}

/** A clock time in this computer's own words: 4:41 AM. */
export function timeWords(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** A size: 2 proc · 1.95 GB; room below zero reads 0. */
export function demandWords(demand: Demand): string {
  const gb = Math.round((Math.max(0, demand.memoryBytes) / 2 ** 30) * 100) / 100;
  const cpu = Math.round(Math.max(0, demand.cpu) * 100) / 100;
  return `${cpu} proc · ${gb} GB`;
}

/** What a run declared: 2 proc · 1.95 GB. */
export function declaredWords(run: SavedRun): string {
  return demandWords(run.demand);
}

export function blockWords(block: Block): string {
  const reason = block.pressure ? `memory pressure (${block.pressure})`
    : block.capacity ? `${demandWords(block.capacity)} available` : "no capacity reading";
  return `Blocked ${new Date(block.at).toLocaleString()}: ${reason}`;
}

export function readWords(at: number, now: number): string {
  const age = ageWords(now - at);
  return `Read ${timeWords(at)} · ${age === "now" ? "under 1m ago" : `${age} ago`}`;
}

/** A run's tries in the card's table: 19 since 8:20 PM. */
export function triesWords(run: ReadRun): string {
  if (run.tries === undefined) return "–";
  return run.firstAsked === undefined ? `${run.tries}` : `${run.tries} since ${timeWords(run.firstAsked)}`;
}

/** A run's tries on its rail row's hover: Asked 19 times since 8:20 PM. */
export function triesRest(run: ReadRun): string | undefined {
  if (run.tries === undefined) return undefined;
  return run.firstAsked === undefined
    ? `Asked ${run.tries} times`
    : `Asked ${run.tries} times since ${timeWords(run.firstAsked)}`;
}

/** An exited run's hover. */
export function exitedRest(run: ReadRun): string | undefined {
  if (run.exitedAt === undefined) return undefined;
  return `Its program exited at ${timeWords(run.exitedAt)}; the line now holds only what its processes still use`;
}

/** Hover words joined into one line, or undefined when there are none. */
export function restOf(...parts: (string | undefined)[]): string | undefined {
  const kept = parts.filter((part): part is string => Boolean(part));
  return kept.length ? kept.join(". ") : undefined;
}

export const UNREADABLE = "Can't read this computer's heavy-run line";
export const UNREADABLE_NOTE = "Its saved file can't be read or has changed shape";
