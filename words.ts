import type { PanelComputerResources } from "@infinitary/contracts";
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
export const DEFAULT_SECONDS = 5;
export const VIEW_KEY = "view";
/** The header chart button's id in manifest.json, heard as an ask. */
export const VIEW_ASK = "view";
export const VIEW_MENU = "How runs are shown";

export type ViewMode = "room" | "tiles" | "timeline" | "table";
export type ViewWhere = "both" | "list" | "rail";
export type ViewSetting = { view: ViewMode; where: ViewWhere };

export const DEFAULT_VIEW: ViewMode = "room";
export const DEFAULT_WHERE: ViewWhere = "both";

export const VIEW_OPTIONS: { id: ViewMode; label: string; note?: string }[] = [
  { id: "room", label: "Room map", note: "Default" },
  { id: "tiles", label: "Tiles" },
  { id: "timeline", label: "Timeline" },
  { id: "table", label: "Table" },
];

export const WHERE_OPTIONS: { id: ViewWhere; label: string; note?: string }[] = [
  { id: "both", label: "Rail and full list", note: "Default" },
  { id: "list", label: "Full list only" },
  { id: "rail", label: "Rail only" },
];

const VIEW_MODES = new Set<string>(VIEW_OPTIONS.map((option) => option.id));
const VIEW_WHERES = new Set<string>(WHERE_OPTIONS.map((option) => option.id));

export function parseViewSetting(value: unknown): ViewSetting {
  if (!value || typeof value !== "object") return { view: DEFAULT_VIEW, where: DEFAULT_WHERE };
  const record = value as Record<string, unknown>;
  const view = typeof record.view === "string" && VIEW_MODES.has(record.view)
    ? record.view as ViewMode
    : DEFAULT_VIEW;
  const where = typeof record.where === "string" && VIEW_WHERES.has(record.where)
    ? record.where as ViewWhere
    : DEFAULT_WHERE;
  return { view, where };
}

export function activeViewFor(setting: ViewSetting, surface: "rail" | "list"): ViewMode {
  if (setting.view === "table") return "table";
  if (setting.where === "list" && surface === "rail") return "table";
  if (setting.where === "rail" && surface === "list") return "table";
  return setting.view;
}

/** Earlier clocks saved milliseconds. Keep new values in seconds to avoid rounding or overflowing on save. */
export function paceSeconds(value: unknown): number | undefined {
  const seconds = typeof value === "number" ? value / 1000
    : value && typeof value === "object" && "seconds" in value ? value.seconds : undefined;
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

/** Last read at, and only once the reading is over two minutes old. A value never read has no time to show. */
export function staleLabel(at: number | undefined, now: number): string | undefined {
  if (at === undefined || now - at <= 2 * 60_000) return undefined;
  return `Last read at ${clock(at)}`;
}

const round = (n: number) => Math.round(Math.max(0, n) * 100) / 100;
export const round2 = round;
export const gbValue = (bytes: number) => round(bytes / 2 ** 30);
const gb = (bytes: number) => `${gbValue(bytes)} GB`;
export const processorsLabel = (n: number) => `${round(n)} processor${round(n) === 1 ? "" : "s"}`;
const processors = processorsLabel;
export const memoryLabel = gb;

export type CapacityField = "cpu" | "memoryBytes";

export type ComputerSize = { cpu: number; memoryBytes: number };

export function homeComputerSize(value: PanelComputerResources | null | undefined): ComputerSize | null {
  const home = value?.computers.find((computer) => computer.computerId === null);
  if (!home || home.reading.status !== "fresh") return null;
  const cpu = home.reading.observation.cpu.logicalCpus;
  const memoryBytes = home.reading.observation.memory.totalBytes;
  if (!Number.isFinite(cpu) || cpu <= 0 || !Number.isFinite(memoryBytes) || memoryBytes <= 0) return null;
  return { cpu, memoryBytes };
}

export type BarSegment = { run: Run; asked: number; fraction: number };

export type BarLayout = {
  scale: number;
  totalAsked: number;
  scaledToCapacity: boolean;
  overflows: boolean;
  segments: BarSegment[];
};

export function barSegments(runs: Run[], field: CapacityField, capacity: number | null): BarLayout {
  const askOf = (run: Run) => (field === "cpu" ? run.demand.cpu : run.demand.memoryBytes);
  const totalAsked = runs.reduce((sum, run) => sum + askOf(run), 0);
  const scaledToCapacity = capacity !== null && Number.isFinite(capacity) && capacity > 0;
  const scale = scaledToCapacity ? capacity : totalAsked;
  return {
    scale,
    totalAsked,
    scaledToCapacity,
    overflows: scaledToCapacity && totalAsked > scale,
    segments: runs.map((run) => {
      const asked = askOf(run);
      return { run, asked, fraction: scale > 0 ? asked / scale : 0 };
    }),
  };
}

export function wholePercent(part: number, total: number): string {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return "0%";
  return `${Math.round((part / total) * 100)}%`;
}

/** Room kept under block details that make their panel or card taller. */
export const DETAILS_EDGE = 8;

/**
 * Where a block's details box sits, in pixels from the top of the panel or card. height is the
 * panel's or card's own height without the box; blockTop and blockBottom are the block's edges.
 * minHeight is the height to hold the panel or card at so the box fits, or null to leave it as it is;
 * cap means the box is cut to height.
 *
 * The full list's card sits centred on the stage and grows with its document, so any height the box
 * adds moves the whole card, and with it the block under the pointer: the pointer leaves, the box
 * closes, the card shrinks back under the pointer and the box opens again. There, hover and focus
 * details stay inside the card's own height, and only a pinned box too tall for the card, such as one
 * with Ask to start sooner open, grows it, from where it sat. The rail grows downward from a fixed
 * top, so its box goes under the block, or above it when there is room, and the rail grows to fit.
 */
export function detailsSpot({ rail, pinned, height, tipHeight, blockTop, blockBottom, pinnedTop }: {
  rail: boolean;
  pinned: boolean;
  height: number;
  tipHeight: number;
  blockTop: number;
  blockBottom: number;
  pinnedTop: number | null;
}): { top: number; minHeight: number | null; cap: boolean } {
  const below = blockBottom + 6;
  const above = blockTop - tipHeight - 6;
  const grown = (top: number) => ({
    top,
    minHeight: top + tipHeight + DETAILS_EDGE > height ? top + tipHeight + DETAILS_EDGE : null,
    cap: false,
  });
  if (rail) return grown(below + tipHeight > height + 24 && above >= 0 ? above : below);
  if (below + tipHeight <= height) return { top: below, minHeight: null, cap: false };
  if (above >= 0) return { top: above, minHeight: null, cap: false };
  if (tipHeight <= height) {
    // Neither side has room: cover the half of the card away from the block. The box lets the
    // pointer through until it is pinned, so the block under it keeps its hover.
    const top = (blockTop + blockBottom) / 2 < height / 2 ? height - tipHeight : 0;
    return { top, minHeight: null, cap: false };
  }
  if (pinned) return grown(pinnedTop ?? 0);
  return { top: 0, minHeight: null, cap: true };
}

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
  } else if (run.state === "waiting") {
    const ahead = run.aheadAtJoin ?? 0;
    out.push(ahead === 1 ? "One run was ahead when this run joined."
      : ahead > 1 ? `${ahead} runs were ahead when this run joined.` : "No wait reason is available.");
  }
  if (run.tries) out.push(`Asked ${run.tries} times${run.firstAsked ? ` since ${clock(run.firstAsked)}` : ""}.`);
  return out;
}
