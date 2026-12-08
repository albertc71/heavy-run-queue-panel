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
  /** A running run's program exited at this time, and no later admit or lapse undid it. */
  exitedAt?: number;
  /** Times this task asked for a run of this size since it last started one; only 2 or more. */
  tries?: number;
  /** When the first of those asks came. */
  firstAsked?: number;
};

export type ReadRun = SavedRun & RunFacts;

/** The latest blocked line for the 1st waiting run: what it met, when, and the passing rule. */
export type Front = {
  hold: string;
  at: number;
  /** Free room the line had then, or null without a fresh reading. */
  capacity: Demand | null;
  /** window: a smaller run that fits may pass; closed: nothing behind the 1st starts. */
  passing?: "window" | "closed";
};

/** What the server writes to the store under `line`. */
export type LineReading = { at: number; runs: ReadRun[]; front?: Front } | { at: number; unreadable: true };

export const LINE_KEY = "line";
export const CARD_ID = "line";
export const CARD_TITLE = "Heavy-run queue · this computer";

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function asDemand(value: unknown): Demand | null {
  if (!value || typeof value !== "object") return null;
  const demand = value as Record<string, unknown>;
  return isNumber(demand.cpu) && isNumber(demand.memoryBytes) ? { cpu: demand.cpu, memoryBytes: demand.memoryBytes } : null;
}

/** One saved entry in the shape the panel relies on, or null when it is not that shape. */
export function asSavedRun(value: unknown): SavedRun | null {
  if (!value || typeof value !== "object") return null;
  const entry = value as Record<string, unknown>;
  const demand = asDemand(entry.demand);
  if (typeof entry.taskId !== "string" || !entry.taskId) return null;
  if (entry.state !== "running" && entry.state !== "waiting") return null;
  if (!demand) return null;
  if (!isNumber(entry.joined)) return null;
  if (entry.admitted !== undefined && !isNumber(entry.admitted)) return null;
  return {
    ...(typeof entry.id === "string" && entry.id ? { id: entry.id } : {}),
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
  for (const entry of value) {
    const run = asSavedRun(entry);
    if (!run) return null;
    runs.push(run);
  }
  return runs;
}

/** The journal's facts on one stored run, each kept only when it is the right shape. */
function asRunFacts(value: Record<string, unknown>, run: SavedRun): RunFacts {
  const facts: RunFacts = {};
  if (run.state === "running" && isNumber(value.exitedAt)) facts.exitedAt = value.exitedAt;
  if (isNumber(value.tries) && Number.isInteger(value.tries) && value.tries >= 2) facts.tries = value.tries;
  if (isNumber(value.firstAsked)) facts.firstAsked = value.firstAsked;
  return facts;
}

function asFront(value: unknown): Front | undefined {
  if (!value || typeof value !== "object") return undefined;
  const front = value as Record<string, unknown>;
  if (typeof front.hold !== "string" || !front.hold || !isNumber(front.at)) return undefined;
  const capacity = front.capacity === null ? null : asDemand(front.capacity);
  if (capacity === null && front.capacity !== null) return undefined;
  const passing = front.passing === "window" || front.passing === "closed" ? front.passing : undefined;
  return { hold: front.hold, at: front.at, capacity, ...(passing && capacity ? { passing } : {}) };
}

/** The store value, or null before the first reading. A bad journal fact is dropped alone. */
export function asLineReading(value: unknown): LineReading | null {
  if (!value || typeof value !== "object") return null;
  const reading = value as Record<string, unknown>;
  if (!isNumber(reading.at)) return null;
  if (reading.unreadable === true) return { at: reading.at, unreadable: true };
  if (!Array.isArray(reading.runs)) return null;
  const runs: ReadRun[] = [];
  for (const entry of reading.runs) {
    const run = asSavedRun(entry);
    if (!run) return null;
    runs.push({ ...run, ...asRunFacts(entry as Record<string, unknown>, run) });
  }
  const front = asFront(reading.front);
  return front ? { at: reading.at, runs, front } : { at: reading.at, runs };
}

export type Reason = "capacity" | "unavailable" | "line";

/** A run with what the line says about it, as the app's own snapshot derives it. */
export type LineRun = ReadRun & {
  /** Its place in the saved order, for a stable React key. */
  index: number;
  /** Waiting runs ahead of it, counted in saved order; 0 for a running run. */
  ahead: number;
  reason: Reason | null;
};

/**
 * Splits the saved line into live running runs, running runs whose program
 * exited, and waiting runs, each in saved order. The 1st waiting run waits for
 * capacity, or for a reading when this computer's reading is unknown; every
 * later one waits for the line.
 */
export function deriveLine(
  runs: ReadRun[],
  hasReading: boolean,
): { running: LineRun[]; exited: LineRun[]; waiting: LineRun[] } {
  const running: LineRun[] = [];
  const exited: LineRun[] = [];
  const waiting: LineRun[] = [];
  runs.forEach((run, index) => {
    if (run.state === "running") {
      (run.exitedAt === undefined ? running : exited).push({ ...run, index, ahead: 0, reason: null });
      return;
    }
    const ahead = waiting.length;
    const reason: Reason = ahead === 0 ? (hasReading ? "capacity" : "unavailable") : "line";
    waiting.push({ ...run, index, ahead, reason });
  });
  return { running, exited, waiting };
}

/** The front's facts when they belong to this 1st waiting run, else undefined. */
export function frontOf(front: Front | undefined, first: LineRun | undefined): Front | undefined {
  return front && first && first.id === front.hold ? front : undefined;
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

/** The word after the title on the 1st waiting row. */
export function firstWord(reason: Reason | null): string | undefined {
  if (reason === "capacity") return "no room";
  if (reason === "unavailable") return "no reading";
  return undefined;
}

/** The free room the 1st met, and when: free 0.25 proc · 0 GB at 4:46 AM. */
export function freeWords(front: Front): string {
  return front.capacity
    ? `free ${demandWords(front.capacity)} at ${timeWords(front.at)}`
    : `no reading at ${timeWords(front.at)}`;
}

/** The 1st run's hover: what it needs, the room it met, and whether smaller runs may pass. */
export function frontRest(run: LineRun, front: Front): string {
  const passing = front.passing === "window" ? "; passing open" : front.passing === "closed" ? "; passing closed" : "";
  return `Needs ${declaredWords(run)}; ${freeWords(front)}${passing}`;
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
