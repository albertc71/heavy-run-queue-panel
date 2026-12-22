import {
  type Block, type Finished, type LiveUsage, type Packed, type Run, type RunUsage, asBasis, asDemand, asRuns, asRunUsage, isObject,
  isTime, sections, unpackFinished, usageFreshMs,
} from "./line.ts";

/**
 * Another computer's queue, as its sender writes it, the home's receiver saves it and this panel draws it. The helper
 * scripts import this file too, so the three always agree on the shape.
 */

export const RECEIVER_PORT = 28722;
/** One message, newline left out. The sender leaves out finished runs, then what runs use, then waiting ones, to stay under it. */
export const MESSAGE_LIMIT_BYTES = 256 * 1024;
export const SEND_EVERY_MS = 5_000;
/** The longest time a sent CPU figure may cover. A change sends early with the last reading, so two can be over 5 s apart. */
export const USE_WINDOW_MS = usageFreshMs(SEND_EVERY_MS);
/** A queue is shown as current for at most this long after the home received it. */
export const LEASE_MS = 25_000;
/** A window asks again this long before the lease ends, so a queue still arriving never flickers. */
export const RENEW_BEFORE_MS = 5_000;
/** While nothing arrives, how often an open window looks for the next step or the first queue. */
export const RECHECK_MS = 10_000;
/** Two computers whose clocks differ by less than this are treated as agreeing. */
const CLOCK_SLACK_MS = 2_000;

export const SIGNAL_KEY = "paired-signal:1";
export const SIGNAL_LIMIT_BYTES = 1_000;

const COMPUTER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SAVED_NAME = /^([A-Za-z0-9_-]{1,64})\.([1-9][0-9]{0,15})\.json$/;

export function isComputerId(value: unknown): value is string {
  return typeof value === "string" && COMPUTER_ID.test(value);
}

/**
 * The number is part of the name, so two connections of one computer can never put an older queue in the place of a
 * newer one: each writes its own file and the reader takes the highest number.
 */
export const savedName = (computerId: string, seq: number) => `${computerId}.${seq}.json`;

export function parseSavedName(name: string): { computerId: string; seq: number } | null {
  const match = SAVED_NAME.exec(name);
  const seq = match ? Number(match[2]) : 0;
  return match && isTime(seq) ? { computerId: match[1], seq } : null;
}

export function newestSeq(names: readonly string[], computerId: string): number {
  let newest = 0;
  for (const name of names) {
    const saved = parseSavedName(name);
    if (saved?.computerId === computerId && saved.seq > newest) newest = saved.seq;
  }
  return newest;
}

/** `command-off`: heavy runs are turned off there. The sender has no way to tell and never sends it. */
export type SenderState = "ok" | "incomplete" | "unreadable" | "command-off";
const SENDER_STATES = new Set<unknown>(["ok", "incomplete", "unreadable", "command-off"]);

/** What each running run used when the sender last looked, by run id. */
export type Use = {
  /** When it was read, on the sending computer's clock: a little after sampledAt, as the sender looks once it began a message. */
  at: number;
  runs: Record<string, Omit<RunUsage, "at">>;
  endedLeftOut?: true;
};

export type Message = {
  v: 1;
  /**
   * Orders every message of one computer, whichever connection brings it. It is the sampling time, or one more than the
   * home's newest number once the sender's clock was set back, so it is never below the sampling time.
   */
  seq: number;
  /** When the queue was read, on the sending computer's clock, which the run times are in too. */
  sampledAt: number;
  state: SenderState;
  /** Whether Infinitary was running there, so the saved queue is still being kept up to date. */
  verified: boolean;
  runs: Run[];
  /** Absent while nothing runs, from a system that gives no readings, and from a sender older than this field. */
  use?: Use;
  finished?: Packed;
};

export type Saved = { v: 1; receivedAt: number; message: Message };

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

function asBlock(value: unknown): Block | undefined {
  if (!isObject(value) || !isTime(value.at)) return undefined;
  const free = value.free === null ? null : asDemand(value.free);
  if (value.free !== null && !free) return undefined;
  const pressure = value.pressure === "warning" || value.pressure === "critical" ? value.pressure : undefined;
  return { at: value.at, free, ...(pressure ? { pressure } : {}) };
}

/** The runs of a message, or null when one is not the shape this panel knows. A malformed detail drops that detail alone. */
export function asPairedRuns(value: unknown): Run[] | null {
  const runs = asRuns(value);
  if (!runs) return null;
  return runs.map((run, index) => {
    const raw = (value as Record<string, unknown>[])[index];
    const running = run.state === "running";
    const block = running ? undefined : asBlock(raw.block);
    const basis = running ? asBasis(raw.basis) : undefined;
    return {
      ...run,
      ...(running && isTime(raw.exitedAt) ? { exitedAt: raw.exitedAt } : {}),
      ...(isCount(raw.tries) && raw.tries >= 2 ? { tries: raw.tries } : {}),
      ...(isTime(raw.firstAsked) ? { firstAsked: raw.firstAsked } : {}),
      ...(block ? { block } : {}),
      ...(basis ? { basis } : {}),
    };
  });
}

/** What a sender's own reading says of the runs it sends as running. */
export function useOf(usage: LiveUsage, runs: readonly Run[]): Use | undefined {
  if (!usage.supported || !runs.some((run) => run.state === "running")) return undefined;
  return asUse(usage, runs);
}

/** A malformed reading drops that run's reading alone, and never the queue it came with. */
function asUse(value: unknown, runs: readonly Run[]): Use | undefined {
  if (!isObject(value) || !isTime(value.at) || !isObject(value.runs)) return undefined;
  const { at, runs: readings, endedLeftOut } = value;
  const kept = runs.flatMap(({ id, state }) => {
    const raw = id !== undefined && state === "running" && Object.hasOwn(readings as object, id) ? (readings as Record<string, unknown>)[id] : undefined;
    const reading = isObject(raw) ? asRunUsage({ ...raw, at }, at, USE_WINDOW_MS) : null;
    return reading ? [[id, { cpu: reading.cpu, windowMs: reading.windowMs, memoryBytes: reading.memoryBytes }] as const] : [];
  });
  return { at, runs: Object.fromEntries(kept), ...(endedLeftOut === true ? { endedLeftOut } : {}) };
}

/** Only the fields named here are kept, so nothing else a sender adds reaches the home's files or the panel. */
export function parseMessage(value: unknown): Message | null {
  if (!isObject(value) || value.v !== 1 || !isTime(value.seq) || value.seq < 1 || !isTime(value.sampledAt)) return null;
  // A sender that counts from one again on each connection would put an older queue in the place of a newer one.
  if (value.seq < value.sampledAt) return null;
  if (!SENDER_STATES.has(value.state) || typeof value.verified !== "boolean") return null;
  const runs = asPairedRuns(value.runs);
  if (!runs || (value.finished !== undefined && !unpackFinished(value.finished))) return null;
  const use = asUse(value.use, runs);
  return {
    v: 1,
    seq: value.seq,
    sampledAt: value.sampledAt,
    state: value.state as SenderState,
    verified: value.verified,
    runs,
    ...(use ? { use } : {}),
    ...(value.finished !== undefined ? { finished: value.finished as Packed } : {}),
  };
}

export function parseSaved(value: unknown): Saved | null {
  if (!isObject(value) || value.v !== 1 || !isTime(value.receivedAt)) return null;
  const message = parseMessage(value.message);
  return message && { v: 1, receivedAt: value.receivedAt, message };
}

/**
 * How long a queue received at `receivedAt` may still be shown as current, both on the home's clock. A time ahead of
 * the clock means the clock was set back, so how old the queue is cannot be told and it is not current. `heldMs` is
 * how long the reader has had the queue on a clock nobody sets, which counts too when the home's clock moved back less.
 */
export function leaseLeftMs(receivedAt: number, now: number, heldMs = 0): number {
  const age = now - receivedAt;
  return age < 0 ? 0 : Math.max(0, LEASE_MS - Math.max(age, heldMs));
}

/**
 * `live`: arriving, from a computer where Infinitary runs. `last-saved`: what its Infinitary last saved, not known to
 * be current. `incomplete` and `last-saved-incomplete`: the same two, but not known to be the whole queue. `waiting`:
 * allowed, but nothing has arrived. `unavailable`: it arrived before and stopped.
 */
export type PairedStatus =
  | "live" | "last-saved" | "incomplete" | "last-saved-incomplete" | "unreadable" | "command-off" | "waiting" | "unavailable";

const LISTED = new Set<PairedStatus>(["live", "last-saved", "incomplete", "last-saved-incomplete"]);
/** Whether the status comes with runs to draw. Every other status says why there are none, never that there are none. */
export const listsRuns = (status: PairedStatus) => LISTED.has(status);
export const mayMissRuns = (status: PairedStatus) => status === "incomplete" || status === "last-saved-incomplete";
export const isLastSaved = (status: PairedStatus) => status === "last-saved" || status === "last-saved-incomplete";

const listedStatus = (current: boolean, whole: boolean): PairedStatus =>
  current ? whole ? "live" : "incomplete" : whole ? "last-saved" : "last-saved-incomplete";

export function statusOf(saved: Saved | undefined, remainingMs: number): PairedStatus {
  if (!saved) return "waiting";
  if (remainingMs === 0) return "unavailable";
  const { state, verified } = saved.message;
  if (state === "unreadable" || state === "command-off") return state;
  return listedStatus(verified, state !== "incomplete");
}

/** What to add to the sender's times to read them on the home's clock; kept while it moves less than the slack, so rows do not jitter. */
export function clockOffset(kept: number, saved: Saved): number {
  const offset = saved.receivedAt - saved.message.sampledAt;
  return Math.abs(offset - kept) < CLOCK_SLACK_MS ? kept : offset;
}

export function shiftRuns(runs: Run[], offset: number): Run[] {
  if (offset === 0) return runs;
  const at = (time: number) => Math.max(0, time + offset);
  return runs.map((run) => ({
    ...run,
    joined: at(run.joined),
    ...(run.admitted !== undefined ? { admitted: at(run.admitted) } : {}),
    ...(run.exitedAt !== undefined ? { exitedAt: at(run.exitedAt) } : {}),
    ...(run.firstAsked !== undefined ? { firstAsked: at(run.firstAsked) } : {}),
    ...(run.block ? { block: { ...run.block, at: at(run.block.at) } } : {}),
  }));
}

export function shiftFinished(finished: Packed, offset: number): Packed {
  if (offset === 0) return finished;
  return {
    ...finished,
    base: Math.max(0, finished.base + offset),
    ...(finished.from !== undefined ? { from: Math.max(0, finished.from + offset) } : {}),
  };
}

export type PairedCount = {
  id: string;
  status: PairedStatus;
  /** Left out unless the status comes with runs, so a count of zero always means none. */
  running?: number;
  waiting?: number;
  remainingMs: number;
};

export type PairedQueue = {
  id: string;
  status: PairedStatus;
  /** How long this answer may be shown, from the moment it was asked for. */
  remainingMs: number;
  /** When the home last received this queue; absent while nothing has arrived. */
  receivedAt?: number;
  runs?: Run[];
  /** What the runs use, on the home's clock; absent when the sender gives none. */
  use?: LiveUsage;
  finished?: Packed;
};

export type SetupStep =
  | "home-unsupported" | "install-receiver" | "start-receiver" | "open-firewall" | "install-sender" | "check";
/** The next thing to do for one computer's queue to arrive. No command: there is nothing to run yet. */
export type Setup = {
  step: SetupStep;
  on?: "home" | "paired";
  command?: string;
  /** The command for Windows, on a step for the other computer: nothing here says which system that one runs. */
  windows?: string;
};

/** What server.ts answers a window that has another computer chosen, or its computer menu open. */
export type PairedAnswer = {
  /** Whether any computer may send its queue here. While false the menu draws exactly as without the helper. */
  configured: boolean;
  counts: PairedCount[];
  queue?: PairedQueue;
  setup?: Setup;
};

export function countRuns(runs: Run[]): { running: number; waiting: number } {
  const { live, waiting } = sections(runs);
  return { running: live.length, waiting: waiting.length };
}

type SignalRow = [id: string, status: PairedStatus, running: number, waiting: number];
export type Signal = { v: 1; revision: number; computers: SignalRow[] };

/** Wakes windows when a queue changed. It stays small whatever the queues hold: rows past the limit are left out. */
export function signalOf(revision: number, counts: readonly PairedCount[]): Signal {
  const computers = counts.map(({ id, status, running = 0, waiting = 0 }): SignalRow => [id, status, running, waiting]);
  // Ids are ASCII and the rest are numbers and fixed words, so characters are bytes.
  while (computers.length && JSON.stringify({ v: 1, revision, computers }).length > SIGNAL_LIMIT_BYTES) computers.pop();
  return { v: 1, revision, computers };
}

/** An answer with the clock readings taken when it was asked for. */
export type Asked = { answer: PairedAnswer; forId: string | null; mono: number; wall: number };

/**
 * How long ago an answer was asked for. The larger of the two clocks: the monotonic one can stand still while a
 * computer sleeps, and the wall clock can be set back.
 */
export function askedAgoMs(asked: Asked, mono: number, wall: number): number {
  return Math.max(0, mono - asked.mono, wall - asked.wall);
}

/**
 * The queue a window may draw now, or null when it has no answer for the computer it shows. Past its lease a queue
 * loses its runs, so an old one is never drawn as current and never as empty.
 */
export function shownQueue(asked: Asked | null, computerId: string, mono: number, wall: number): PairedQueue | null {
  const queue = asked?.forId === computerId ? asked.answer.queue : undefined;
  if (!asked || queue?.id !== computerId) return null;
  const left = queue.remainingMs - askedAgoMs(asked, mono, wall);
  if (queue.status === "waiting" || queue.status === "unavailable") return queue;
  if (left > 0) return queue;
  return { id: queue.id, status: "unavailable", remainingMs: 0, ...(queue.receivedAt !== undefined ? { receivedAt: queue.receivedAt } : {}) };
}

/** The counts the computer menu may draw now; the same lease applies to each computer. */
export function shownCounts(asked: Asked | null, mono: number, wall: number): PairedCount[] | null {
  if (!asked?.answer.configured) return null;
  const ago = askedAgoMs(asked, mono, wall);
  return asked.answer.counts.map((count) => count.status === "waiting" || count.status === "unavailable" || count.remainingMs > ago
    ? count
    : { id: count.id, status: "unavailable", remainingMs: 0 });
}

/**
 * When the window has to look again: before the first lease ends while queues arrive, otherwise at the slower pace. What
 * runs use is new in every message and wakes no window, so a window that draws it looks at its check interval.
 */
export function nextAskMs(answer: PairedAnswer, paceMs: number): number {
  const leases = [answer.queue, ...answer.counts].flatMap((item) => item && item.remainingMs > 0 ? [item.remainingMs] : []);
  const drawsUse = answer.queue?.use ? Math.max(SEND_EVERY_MS, paceMs) : Infinity;
  return leases.length ? Math.min(RECHECK_MS * 2, drawsUse, Math.max(1_000, Math.min(...leases) - RENEW_BEFORE_MS)) : RECHECK_MS;
}

export function finishedOf(queue: PairedQueue | null): Finished | undefined {
  return queue && listsRuns(queue.status) ? unpackFinished(queue.finished) : undefined;
}

/** Keeps the times already drawn while a new reading only repeats them a little off, so rows do not jitter. */
function steadyRuns(runs: Run[], before: Run[] | undefined): Run[] {
  const known = new Map(before?.flatMap((run) => run.id ? [[run.id, run] as const] : []));
  const steady = (next: number | undefined, kept: number | undefined) =>
    next !== undefined && kept !== undefined && Math.abs(next - kept) < CLOCK_SLACK_MS ? kept : next;
  return runs.map((run) => {
    const kept = run.id ? known.get(run.id) : undefined;
    if (!kept) return run;
    const admitted = steady(run.admitted, kept.admitted);
    return { ...run, joined: steady(run.joined, kept.joined)!, ...(admitted !== undefined ? { admitted } : {}) };
  });
}

function nativeQueue(entry: unknown, now: number, before: PairedQueue | undefined): PairedQueue | null {
  if (!isObject(entry) || typeof entry.computerId !== "string" || !entry.computerId.trim() || !isObject(entry.load)) return null;
  const { status, runs: listed } = entry.load;
  if ((status !== "fresh" && status !== "unknown") || !Array.isArray(listed)) return null;
  const runs: Run[] = [];
  for (const item of listed) {
    const demand = isObject(item) ? asDemand(item.demand) : null;
    if (!isObject(item) || !demand || typeof item.taskId !== "string" || !item.taskId.trim() || !isCount(item.ageMs)
      || (item.state !== "running" && item.state !== "waiting")) continue;
    runs.push({
      ...(typeof item.id === "string" && item.id ? { id: item.id } : {}),
      taskId: item.taskId,
      state: item.state,
      demand,
      joined: now - item.ageMs,
      ...(item.state === "running" && isCount(item.runningMs) ? { admitted: now - item.runningMs } : {}),
    });
  }
  return {
    id: entry.computerId.trim(),
    status: listedStatus(status === "fresh", runs.length === listed.length),
    remainingMs: LEASE_MS,
    runs: steadyRuns(runs, before?.runs),
  };
}

export type NativeQueues = ReadonlyMap<string, PairedQueue>;
export const NO_NATIVE: NativeQueues = new Map();

/**
 * The queues Infinitary itself shares, when it does: `load` beside a computer's CPU and memory reading, which panels
 * are not given yet. A queue found here is used before anything the helper sent, and needs no helper. Its ages are the
 * owning computer's own, so no clocks are compared.
 */
export function nativeQueues(value: unknown, now: number, before: NativeQueues): NativeQueues {
  const computers = isObject(value) && Array.isArray(value.computers) ? value.computers : [];
  const queues = new Map<string, PairedQueue>();
  for (const entry of computers) {
    const queue = nativeQueue(entry, now, isObject(entry) ? before.get(String(entry.computerId)) : undefined);
    if (queue && !queues.has(queue.id)) queues.set(queue.id, queue);
  }
  if (!queues.size) return NO_NATIVE;
  return JSON.stringify([...queues]) === JSON.stringify([...before]) ? before : queues;
}
