import { type Demand, type Run, longestMs } from "./line.ts";

/** Every word the rail and the card share, in one place. */
export const UNREADABLE = "Can't read this computer's heavy runs. An Infinitary update may have changed how it saves them.";
export const READING = "Reading heavy runs";
export const NOTHING_RUNNING = "Nothing running";
export const NOTHING_WAITING = "Nothing waiting";
export const CLOSED_TASK = "Closed task";
export const CLOSED = "closed";
export const ENDED = "ended";
export const CARD_ID = "line";
export const CARD_TITLE = "Heavy-run queue · this computer";
export const PACE_KEY = "pace";
/** The header button's id in manifest.json, heard as an ask. */
export const PACE_ASK = "pace";
export const PACE_MENU = "How often to check";
export const PACE_LABEL = "Check every";
export const PACE_DEFAULT = "Default";
export const DEFAULT_PACE = 5_000;

/** Choices a person can pick without typing a number, each read after Check every. The first is the default. */
export const PACES = [
  [5_000, "5 seconds"],
  [15_000, "15 seconds"],
  [30_000, "30 seconds"],
  [60_000, "minute"],
] as const;

export function paceMs(value: unknown): number {
  return PACES.some(([ms]) => ms === value) ? (value as number) : DEFAULT_PACE;
}

/** Last read at, and only once the reading is over two minutes old. A value never read has no time to show. */
export function staleLabel(at: number | undefined, now: number): string | undefined {
  if (at === undefined || now - at <= 2 * 60_000) return undefined;
  return `Last read at ${clock(at)}`;
}

const round = (n: number) => Math.round(Math.max(0, n) * 100) / 100;
const gb = (bytes: number) => `${round(bytes / 2 ** 30)} GB`;
const processors = (n: number) => `${round(n)} processor${round(n) === 1 ? "" : "s"}`;

/** 2 processors, 1.76 GB */
export const size = (demand: Demand) => `${processors(demand.cpu)}, ${gb(demand.memoryBytes)}`;

/** now, 4m, 1h 5m */
export function age(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "now";
  const hours = Math.floor(minutes / 60);
  return [hours && `${hours}h`, minutes % 60 && `${minutes % 60}m`].filter(Boolean).join(" ");
}

/** The rail's shorter age: 1h for 1h 15m. */
export const shortAge = (ms: number) => age(ms).split(" ")[0];

export const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** The rail's name: a written short title, otherwise the title's first three words. */
export function shortName(task?: { shortTitle?: string; title?: string }): string {
  const written = task?.shortTitle?.trim();
  if (written) return written;
  return (task?.title ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 3).join(" ");
}

/** The time a rail row shows: the longest wait or run in the group. */
export function rowAge(runs: Run[], now: number): string {
  return shortAge(longestMs(runs, now));
}

/** What is worth knowing about one run, in the order to read it. */
export function notes(run: Run): string[] {
  const out: string[] = [];
  if (run.exitedAt !== undefined) out.push("Its program ended, but others it started are still open and hold its place.");
  if (run.block) {
    const { at, free, pressure } = run.block;
    const why = pressure ? "the computer was low on memory"
      : free ? `only ${processors(free.cpu)} and ${gb(free.memoryBytes)} were free` : "Infinitary could not tell how much was free";
    out.push(`First in line at ${clock(at)}, but ${why}.`);
  }
  if (run.tries) out.push(`Asked ${run.tries} times${run.firstAsked ? ` since ${clock(run.firstAsked)}` : ""}.`);
  return out;
}
