// Rebuilds Infinitary's heavy-run queue from its log alone, for Windows. There a program that has holds.json open, or
// watches its folder, can make Infinitary's next save fail, and Infinitary then starts no heavy run until it restarts.
// The log is a record Infinitary never depends on, so reading it can stop nothing.
import type { BigIntStats } from "node:fs";
import { open } from "node:fs/promises";
import { withJournal, withinWindow } from "./journal.ts";
import { type Demand, type Finished, type Run, asDemand, isObject, isTime } from "./line.ts";

/** How long Infinitary keeps the place of a waiting run that ended: longer when an app restart ended it. */
const KEPT_PLACE_MS = 2 * 60_000;
const RESTART_PLACE_MS = 24 * 60 * 60_000;
/** What Infinitary leaves out of a line. */
const NORMAL_PRIORITY = 2;
/** Infinitary looks at its line every 2 seconds, and names the run that is first and cannot start. */
const SETTLED_MS = 5_000;
/** A log is as old as its first line until Infinitary trims it for the first time. */
const SAME_AGE_MS = 2_000;
/** Reads that fail in a row before the log counts as unreadable. A single one can meet a trim. */
const FAILED_READS = 5;

const isNamed = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** The size a message can carry, or undefined: the home refuses a whole message over one run of no size. */
function sizeOf(value: unknown): Demand | undefined {
  const demand = asDemand(value);
  return demand && demand.cpu > 0 && demand.memoryBytes > 0 ? demand : undefined;
}

/** A run as the log has told it so far. Its size stays unknown until a line gives one. */
type LogRun = Omit<Run, "id" | "demand" | "state"> & {
  id: string;
  demand: Demand | undefined;
  state: Run["state"];
  priority: number;
  /** When its first line was written. Not `joined`, which a place taken back makes earlier. */
  startedAt?: number;
  lapsed?: boolean;
  diskHeld?: boolean;
};
type KeptPlace = { taskId: string; demand: Demand | undefined; joined: number; left: number };

const priorityOf = ({ priority }: Record<string, unknown>): number =>
  Number.isSafeInteger(priority) ? priority as number : NORMAL_PRIORITY;

const KEPT_PLACE = /^it left the line: its (process group|caller) ended/;
const TOOK_PLACE = /^it took back the place/;

/**
 * The queue as the log tells it, one line at a time. `whole()` is true only while the numbers Infinitary writes beside
 * its runs, how many run and how many wait ahead, agree with the runs rebuilt here. A log that starts part-way, or
 * misses a line, is not whole until they agree again.
 */
export class LogQueue {
  #runs = new Map<string, LogRun>();
  /** Places of runs that left while waiting, which a later run of the same task and size can take back. */
  #places: KeptPlace[] = [];
  #runningAgrees: boolean;
  #waitingAgrees: boolean;
  /** Waiting runs that were here when the numbers disagreed, until a line names or counts them. */
  #doubted = new Set<string>();
  /** Of those, the ones Infinitary counted fewer than. */
  #surplus = new Set<string>();
  /** The run named as first in line; null once it left, undefined while the log has named none. */
  #first: string | null | undefined;
  /** When Infinitary last had a reason to name a new first: the one before left, or a run joined an empty line. */
  #unnamedSince = 0;
  /** While the log starts part-way: the time of its first line, before which a run it does not explain began. */
  #cut: number | null | undefined;

  constructor(fromStart: boolean) {
    this.#runningAgrees = fromStart;
    this.#waitingAgrees = fromStart;
    this.#cut = fromStart ? null : undefined;
    this.#first = fromStart ? null : undefined;
  }

  #running() { return [...this.#runs.values()].filter((run) => run.state === "running" && run.exitedAt === undefined); }
  /** Runs in Infinitary's order. One whose start was never collected keeps its place but is not counted. */
  #waiting() { return [...this.#runs.values()].filter((run) => run.state === "waiting" && !run.lapsed); }

  /** A run left here by mistake, running or waiting, can be why the numbers differ, so both have to agree again. */
  #disagree() {
    this.#runningAgrees = false;
    this.#waitingAgrees = false;
    for (const { id } of this.#waiting()) this.#doubted.add(id);
  }

  #sure(id: string) { this.#doubted.delete(id); this.#surplus.delete(id); }

  #forget(id: string) { this.#runs.delete(id); this.#sure(id); }

  #countRunning(entry: Record<string, unknown>) {
    // Without a reading of the computer Infinitary writes 0, whatever runs.
    if (!isObject(entry.capacity) || !Number.isSafeInteger(entry.running)) return;
    const running = this.#running();
    // Nothing runs, so whatever is left here ended in a line the log lost.
    if (entry.running === 0) for (const { id } of running) this.#forget(id);
    this.#runningAgrees = entry.running === 0 || entry.running === running.length;
  }

  /** Infinitary's order: the more urgent task first, then the task whose runs hold less memory, then who joined first. */
  #ahead(joining: LogRun) {
    const held = new Map<string, number>();
    for (const { taskId, demand } of this.#running()) held.set(taskId, (held.get(taskId) ?? 0) + (demand?.memoryBytes ?? 0));
    const holding = ({ taskId }: LogRun) => held.get(taskId) ?? 0;
    return this.#waiting().filter((run) =>
      (run.priority - joining.priority || holding(run) - holding(joining) || run.joined - joining.joined) <= 0);
  }

  #placeOf(taskId: string, demand: Demand | undefined, at: number) {
    this.#places = this.#places.filter(({ left }) => at - left <= RESTART_PLACE_MS);
    const fits = this.#places.filter((place) => place.taskId === taskId
      && place.demand?.cpu === demand?.cpu && place.demand?.memoryBytes === demand?.memoryBytes);
    // The log does not say which runs an app restart ended. Such a run is looked for only when none left recently, among
    // the newest that left together: an older one more likely lost its place long ago.
    const newest = Math.max(...fits.map(({ left }) => left));
    const [place] = fits.filter(({ left }) => at - left <= KEPT_PLACE_MS || newest - left <= SETTLED_MS)
      .sort((a, b) => a.joined - b.joined);
    if (place) this.#places.splice(this.#places.indexOf(place), 1);
    return place;
  }

  /** With nobody named as first for this long, nothing waits any more. */
  settle(now: number) {
    if (this.#first !== null || now - this.#unnamedSince < SETTLED_MS) return;
    for (const run of this.#waiting()) {
      if (run.diskHeld) continue;
      if (this.#surplus.has(run.id)) this.#forget(run.id);
      else this.#doubted.add(run.id);
    }
    if (!this.#waiting().length) this.#waitingAgrees = true;
  }

  apply(entry: unknown) {
    const at = isObject(entry) && typeof entry.event === "string" && typeof entry.at === "string" ? Date.parse(entry.at) : Number.NaN;
    if (!isObject(entry) || !isTime(at)) {
      this.#disagree();
      return;
    }
    if (this.#cut === undefined) this.#cut = at;
    this.settle(at);
    const { event, hold, taskId } = entry;
    if (!isNamed(hold) || !isNamed(taskId)) return;
    const demand = sizeOf(entry.demand);
    let run = this.#runs.get(hold);
    // The priority is the task's own, so a line about one run tells it for all of them.
    if (event === "wait" || event === "admit" || (event === "blocked" && demand)) {
      const priority = priorityOf(entry);
      for (const other of this.#runs.values()) if (other.taskId === taskId) other.priority = priority;
    }
    const learn = (state: Run["state"]): LogRun => {
      const learned: LogRun = { id: hold, taskId, demand, state, priority: priorityOf(entry), joined: this.#waitingAgrees ? at : this.#cut ?? at };
      this.#runs.set(hold, learned);
      // Its own first line is missing, and others may be too.
      if (event !== "wait") this.#waitingAgrees = false;
      return learned;
    };
    if (event === "admit" || event === "blocked") {
      // Infinitary names only a run that waited until then. If it is listed as running here, the log lost its lapse.
      if (run) Object.assign(run, { state: "waiting", lapsed: false, admitted: undefined, exitedAt: undefined });
      this.#countRunning(entry);
    }
    if (run && demand) run.demand ??= demand;
    this.#sure(hold);
    switch (event) {
      case "wait": {
        if (run) return;
        if (this.#first === null) this.#unnamedSince = at;
        run = learn("waiting");
        run.startedAt = at;
        run.joined = (TOOK_PLACE.test(String(entry.why)) ? this.#placeOf(taskId, demand, at)?.joined : undefined) ?? at;
        const ahead = this.#ahead(run).filter((other) => other !== run);
        if (entry.ahead === ahead.length) {
          for (const { id } of ahead) this.#sure(id);
          this.#waitingAgrees = true;
        } else {
          this.#disagree();
          this.#sure(hold);
          if (Number(entry.ahead) < ahead.length) for (const { id } of ahead) this.#surplus.add(id);
        }
        return;
      }
      case "blocked":
        run ??= learn("waiting");
        run.diskHeld = !demand;
        if (demand) this.#first = hold;
        return;
      case "admit":
        run ??= learn("running");
        Object.assign(run, { state: "running", admitted: at, diskHeld: false });
        break;
      case "exited":
        run ??= learn("running");
        Object.assign(run, { state: "running", exitedAt: at });
        break;
      case "lapse":
        run ??= learn("waiting");
        Object.assign(run, { state: "waiting", lapsed: true, admitted: undefined, exitedAt: undefined });
        return;
      case "release":
        if (run?.state === "waiting" && KEPT_PLACE.test(String(entry.why))) this.#places.push({ taskId, demand, joined: run.joined, left: at });
        this.#forget(hold);
        break;
      default: return;
    }
    if (this.#first === hold) {
      this.#first = null;
      this.#unnamedSince = at;
    }
  }

  whole() {
    return this.#runningAgrees && this.#waitingAgrees && !this.#doubted.size
      && ![...this.#runs.values()].some(({ demand }) => !demand);
  }

  /**
   * The runs a message can carry, in the order they joined, as Infinitary saves them: one that took back a place comes
   * before the runs that joined after it did. One known only from a line without its size is left out, and the queue is
   * not whole.
   */
  runs(): Run[] {
    return [...this.#runs.values()].sort((a, b) => a.joined - b.joined).flatMap(({ id, taskId, state, demand, joined, admitted, exitedAt }) => demand ? [{
      id, taskId, state, demand, joined, ...(admitted !== undefined ? { admitted } : {}), ...(exitedAt !== undefined ? { exitedAt } : {}),
    }] : []);
  }

  startedAt(): Map<string, number> {
    return new Map([...this.#runs.values()].flatMap(({ id, startedAt }) => startedAt === undefined ? [] : [[id, startedAt]]));
  }
}

function parse(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

export type LogReading = {
  /** Taken after the read, so every line in `text` is from before it. */
  at: number;
  state: "ok" | "incomplete" | "unreadable";
  runs: Run[];
  /** When each run's own first line was written, for the runs whose line was read. */
  startedAt: ReadonlyMap<string, number>;
  /** The whole lines of the log, for what else it tells about these runs. */
  text: string;
  /** Whether there is no line yet: Infinitary makes the log with its first heavy run. */
  unwritten: boolean;
};
export type LogReader = (running: boolean, now?: number) => Promise<LogReading>;

/**
 * Follows the log at `path`, one read per call. Only whole lines count, and each once: after a trim the reader goes on
 * behind the last line it took, so the queue is the one it would have had without the trim.
 * `running` says whether Infinitary runs, which it must for a quiet log to mean that nothing waits.
 */
export function createLogReader(path: string, failures = FAILED_READS): LogReader {
  let queue: LogQueue | undefined;
  let text = "";
  let stamp: string | undefined;
  let failed = 0;
  let last: Promise<unknown> = Promise.resolve();

  async function take() {
    const file = await open(path, "r");
    let found: BigIntStats;
    let bytes: Buffer;
    try {
      found = await file.stat({ bigint: true });
      const next = `${found.ino}.${found.size}.${found.mtimeNs}`;
      if (next === stamp) return;
      bytes = await file.readFile();
      stamp = next;
    } finally {
      await file.close();
    }
    const whole = bytes.toString("utf8", 0, bytes.lastIndexOf(10) + 1);
    let added = whole.slice(text.length);
    if (!whole.startsWith(text)) {
      const last = text.slice(text.lastIndexOf("\n", text.length - 2) + 1);
      const at = `\n${whole}`.lastIndexOf(`\n${last}`);
      added = at < 0 ? whole : whole.slice(at + last.length);
      if (at < 0) queue = new LogQueue(false);
    }
    text = whole;
    const lines = added.split("\n").filter((line) => line.trim()).map(parse);
    if (!lines.length) return;
    const [first] = lines;
    queue ??= new LogQueue(Math.abs(Number(found.birthtimeMs) - Date.parse(String(isObject(first) && first.at))) < SAME_AGE_MS);
    for (const line of lines) queue.apply(line);
  }

  async function read(running: boolean, now?: number): Promise<LogReading> {
    try {
      await take();
      failed = 0;
    } catch (error) {
      if (queue || (error as { code?: string }).code !== "ENOENT") failed++;
    }
    const at = now ?? Date.now();
    if (failed >= failures) return { at, state: "unreadable", runs: [], startedAt: new Map(), text: "", unwritten: false };
    if (running) queue?.settle(at);
    return { at, state: queue?.whole() ? "ok" : "incomplete", runs: queue?.runs() ?? [], startedAt: queue?.startedAt() ?? new Map(), text, unwritten: !queue && !failed };
  }

  // Two reads at once would each find the same new lines and count them twice.
  return (running, now) => {
    const next = last.then(() => read(running, now));
    last = next;
    return next;
  };
}

/**
 * What the log's text adds to its runs: why each waits or started, and the runs that finished within `window`. A log
 * nothing was added to is not gone through again.
 */
export function createLogDetails(): (log: LogReading, window?: number) => { runs: Run[]; finished?: Finished } {
  let kept: { text: string; count: number; window?: number; runs: Run[]; finished?: Finished } | undefined;
  return ({ at, text, runs }, window) => {
    // The same text can only lose runs, so the same count means the same runs.
    if (kept?.text === text && kept.count === runs.length && kept.window === window) {
      return { runs: kept.runs, finished: kept.finished && withinWindow(kept.finished, at) };
    }
    const found = withJournal(runs, text, at, window);
    // Lines from after `at`, which a clock that was set back leaves, count only once it has passed them.
    kept = found.stableFrom !== undefined && found.stableFrom <= at
      ? { text, count: runs.length, window, runs: found.runs, finished: found.finished } : undefined;
    return found;
  };
}
