import type { PanelStore, PanelSummaryPart } from "@infinitary/contracts";
import { RUN_TEXT_OPTIONS, type RunTextMode, parseRunTextMode } from "./run-text.ts";
export {
  type ComputerResources,
  type ComputerSize,
  homeComputerResources,
  homeComputerSize,
  smoothMeter,
} from "./computers.ts";
import { type ComputerResources, type ComputerSize } from "./computers.ts";
import {
  DEFAULT_FINISHED_WINDOW,
  DEFAULT_PACE_MS,
  DEFAULT_PACE_SECONDS,
  type Demand,
  FINISHED_WINDOW_OPTIONS,
  type FinishedWindowId,
  lastBlocked,
  type Run,
  type RunUsage,
  type UsagePoint,
  longestMs,
  sampleGapMs,
  trendWindowMs,
} from "./line.ts";
import type { PairedCount, PairedStatus, Setup } from "./paired.ts";

/** Every word the rail and the card share, in one place. */
export const UNREADABLE = "Can't read this computer's heavy runs. An Infinitary update may have changed how it saves them.";
export const READING = "Reading heavy runs";
export const NOTHING_RUNNING = "Nothing running";
export const NOTHING_WAITING = "Nothing waiting";
export const CLOSED_TASK = "Closed task";
export const ENDED = "ended";
export const CARD_ID = "line";
export const CARD_TITLE = "Heavy-run queue · this computer";
export const PAIRED_CARD_TITLE = "Heavy-run queue";
/** How block details name the computer whose queue they draw, unless a paired computer's own name is given. */
export const THIS_COMPUTER = "this computer";
export const PACE_KEY = "pace";
/** The header button's id in manifest.json, heard as an ask. */
export const PACE_ASK = "pace";
export const PACE_MENU = "How often to check";
export const DEFAULT_SECONDS = DEFAULT_PACE_SECONDS;
export const VIEW_KEY = "view";
/** The header chart button's id in manifest.json, heard as an ask. */
export const VIEW_ASK = "view";
export const VIEW_MENU = "How runs are shown";

/** Saved as true once the person turns it on; anything else is off, and then no program's command line is read. */
export const HELPER_RUNS_KEY = "helperRuns";
export const HELPER_RUNS = {
  label: "Measure placeholder runs",
  hint: "Runs on this computer that only hold a place",
  costTitle: "Before you turn this on",
  costs: [
    "The panel starts reading a command line: that of a run’s first program, when it is sh. It keeps only one program number from it.",
    "It depends on Infinitary’s helper script. If an update renames it, these runs read near 0.0 again.",
  ],
  confirm: "Turn on",
  cancel: "Keep off",
};

export type ViewMode = "zen" | "room" | "tiles" | "timeline";
export type ViewWhere = "both" | "list" | "rail";
export type ViewSetting = { view: ViewMode; where: ViewWhere };

export type RunDisplayMode = "meters" | "trends" | "compact";
export type TotalScope = "computer" | "running";
export type SurfaceName = "rail" | "list";

export type SurfaceDisplaySetting = {
  showPurpose: RunTextMode;
  showCommand: RunTextMode;
  runDisplay: RunDisplayMode;
  zenUsage: "text" | "meters";
  totalScope: TotalScope;
  showTotalBars: boolean;
  showMemoryOwners: boolean;
  showNowAsk: boolean;
  showWaiting: boolean;
  showEnded: boolean;
  /** Off by default: runs that ended recently, which also makes server.ts read them from the journal. */
  showFinished: boolean;
  /** How far back the Finished section reaches; shown beside the option only while it is on. */
  finishedWindow: FinishedWindowId;
  showNames: boolean;
  showGuide: boolean;
  /** Off by default: what Infinitary keeps back from heavy runs, drawn as a dashed block at the end of the Room map's bars. */
  showReserved: boolean;
  showHistory: boolean;
  groupAsk: boolean;
  /** Off by default: one line under Waiting on what the next run lacks. */
  showQueueWait: boolean;
  /** Zen and Room map give a task one waiting row, however many of its runs wait. */
  oneRowPerTask: boolean;
};

export type DisplaySettings = {
  rail: SurfaceDisplaySetting;
  list: SurfaceDisplaySetting;
};

export const DEFAULT_VIEW: ViewMode = "zen";
export const DEFAULT_WHERE: ViewWhere = "both";
export const DEFAULT_RUN_DISPLAY: RunDisplayMode = "meters";
export const DEFAULT_TOTAL_SCOPE: TotalScope = "computer";

export const DEFAULT_SURFACE_DISPLAY: SurfaceDisplaySetting = {
  showPurpose: "off",
  showCommand: "off",
  runDisplay: DEFAULT_RUN_DISPLAY,
  zenUsage: "text",
  totalScope: DEFAULT_TOTAL_SCOPE,
  showTotalBars: true,
  showMemoryOwners: false,
  showNowAsk: true,
  showWaiting: true,
  showEnded: true,
  showFinished: false,
  finishedWindow: DEFAULT_FINISHED_WINDOW,
  showNames: true,
  showGuide: true,
  showReserved: false,
  showHistory: false,
  groupAsk: false,
  showQueueWait: false,
  oneRowPerTask: true,
};

export const DEFAULT_DISPLAY_SETTINGS: DisplaySettings = {
  rail: { ...DEFAULT_SURFACE_DISPLAY },
  list: { ...DEFAULT_SURFACE_DISPLAY },
};

export const VIEW_OPTIONS: { id: ViewMode; label: string; note?: string }[] = [
  { id: "zen", label: "Zen", note: "Default" },
  { id: "room", label: "Room map" },
  { id: "tiles", label: "Tiles" },
  { id: "timeline", label: "Timeline" },
];

export const WHERE_OPTIONS: { id: ViewWhere; label: string; note?: string }[] = [
  { id: "both", label: "Rail and full list", note: "Default" },
  { id: "list", label: "Full list only" },
  { id: "rail", label: "Rail only" },
];

export const RUN_DISPLAY_OPTIONS: { id: RunDisplayMode; label: string; note?: string }[] = [
  { id: "meters", label: "Meters", note: "Default" },
  { id: "trends", label: "Recent trends" },
  { id: "compact", label: "On hover" },
];

export const TOTAL_SCOPE_OPTIONS: { id: TotalScope; label: string; note?: string }[] = [
  { id: "computer", label: "This computer", note: "Default" },
  { id: "running", label: "Running only" },
];

export type SurfaceToggleKey = "showPurpose" | "showCommand" | "showNowAsk" | "showWaiting" | "showEnded" | "showFinished" | "showNames" | "showGuide" | "showReserved" | "showHistory" | "showMemoryOwners" | "showQueueWait" | "oneRowPerTask";

export const SURFACE_TOGGLES: { key: SurfaceToggleKey; label: string; hint: string }[] = [
  { key: "showNowAsk", label: "Now / ask table", hint: "Per-run use under Room map" },
  { key: "showWaiting", label: "Waiting runs", hint: "Tasks waiting in line" },
  { key: "showQueueWait", label: "What the queue waits for", hint: "What the next run lacks" },
  { key: "oneRowPerTask", label: "One row per task", hint: "Waiting runs in Zen and Room map" },
  { key: "showEnded", label: "Ended runs", hint: "Exited programs holding a place" },
  { key: "showFinished", label: "Finished runs", hint: "Runs that ended recently, with peak memory" },
  { key: "showNames", label: "Task names", hint: "Titles beside task keys" },
  { key: "showPurpose", ...RUN_TEXT_OPTIONS.showPurpose },
  { key: "showCommand", ...RUN_TEXT_OPTIONS.showCommand },
  { key: "showGuide", label: "Labels and legend", hint: "Descriptions, capacities and key" },
  { key: "showReserved", label: "Reserved room", hint: "What Infinitary keeps back from heavy runs" },
  { key: "showHistory", label: "Waiting history", hint: "Runs waiting over the last day, with last-hour counts" },
  { key: "showMemoryOwners", label: "Memory owners", hint: "Press the RAM bar to see what uses memory" },
];

const VIEW_MODES = new Set<string>(VIEW_OPTIONS.map((option) => option.id));
const VIEW_WHERES = new Set<string>(WHERE_OPTIONS.map((option) => option.id));
const RUN_DISPLAY_MODES = new Set<string>(RUN_DISPLAY_OPTIONS.map((option) => option.id));
const TOTAL_SCOPES = new Set<string>(TOTAL_SCOPE_OPTIONS.map((option) => option.id));
const FINISHED_WINDOWS = new Set<string>(FINISHED_WINDOW_OPTIONS.map((option) => option.id));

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

export function parseSurfaceDisplay(value: unknown): SurfaceDisplaySetting {
  if (!value || typeof value !== "object") return { ...DEFAULT_SURFACE_DISPLAY };
  const record = value as Record<string, unknown>;
  return {
    runDisplay: typeof record.runDisplay === "string" && RUN_DISPLAY_MODES.has(record.runDisplay)
      ? record.runDisplay as RunDisplayMode
      : DEFAULT_RUN_DISPLAY,
    showPurpose: parseRunTextMode(record.showPurpose),
    showCommand: parseRunTextMode(record.showCommand),
    zenUsage: record.zenUsage === "meters" ? "meters" : "text",
    totalScope: typeof record.totalScope === "string" && TOTAL_SCOPES.has(record.totalScope)
      ? record.totalScope as TotalScope
      : DEFAULT_TOTAL_SCOPE,
    showTotalBars: record.totalScope === "off" ? false : typeof record.showTotalBars === "boolean" ? record.showTotalBars : true,
    showMemoryOwners: record.showMemoryOwners === true,
    showNowAsk: typeof record.showNowAsk === "boolean" ? record.showNowAsk : DEFAULT_SURFACE_DISPLAY.showNowAsk,
    showWaiting: typeof record.showWaiting === "boolean" ? record.showWaiting : DEFAULT_SURFACE_DISPLAY.showWaiting,
    showEnded: typeof record.showEnded === "boolean" ? record.showEnded : DEFAULT_SURFACE_DISPLAY.showEnded,
    showFinished: typeof record.showFinished === "boolean" ? record.showFinished : DEFAULT_SURFACE_DISPLAY.showFinished,
    finishedWindow: typeof record.finishedWindow === "string" && FINISHED_WINDOWS.has(record.finishedWindow)
      ? record.finishedWindow as FinishedWindowId
      : DEFAULT_FINISHED_WINDOW,
    showNames: typeof record.showNames === "boolean" ? record.showNames : DEFAULT_SURFACE_DISPLAY.showNames,
    showGuide: typeof record.showGuide === "boolean" ? record.showGuide : DEFAULT_SURFACE_DISPLAY.showGuide,
    showReserved: typeof record.showReserved === "boolean" ? record.showReserved : DEFAULT_SURFACE_DISPLAY.showReserved,
    showHistory: typeof record.showHistory === "boolean" ? record.showHistory : DEFAULT_SURFACE_DISPLAY.showHistory,
    showQueueWait: typeof record.showQueueWait === "boolean" ? record.showQueueWait : DEFAULT_SURFACE_DISPLAY.showQueueWait,
    oneRowPerTask: typeof record.oneRowPerTask === "boolean" ? record.oneRowPerTask : DEFAULT_SURFACE_DISPLAY.oneRowPerTask,
    groupAsk: record.groupAsk === true,
  };
}

/** Each surface keeps its display options under a key of its own, so saving one never rewrites the other. */
export const DISPLAY_KEYS: Record<SurfaceName, string> = { rail: "display.rail", list: "display.list" };

type DisplayStore = Pick<PanelStore, "get" | "set">;

export async function loadDisplaySettings(store: Pick<PanelStore, "get">): Promise<DisplaySettings> {
  const [rail, list] = await Promise.all([store.get(DISPLAY_KEYS.rail), store.get(DISPLAY_KEYS.list)]);
  return { rail: parseSurfaceDisplay(rail), list: parseSurfaceDisplay(list) };
}

let displayWrites: Promise<unknown> = Promise.resolve();

/** Writes run one at a time in this frame, each reading what the store holds when its turn comes. */
function queueDisplayWrite(write: () => Promise<void>): Promise<void> {
  const next = displayWrites.then(write);
  displayWrites = next.catch(() => undefined);
  return next;
}

/** Changes only the patched options of one surface, from the stored value rather than a possibly older drawing of it. */
export function saveSurfaceDisplay(store: DisplayStore, surface: SurfaceName, patch: Partial<SurfaceDisplaySetting>): Promise<void> {
  return queueDisplayWrite(async () => {
    const current = parseSurfaceDisplay(await store.get(DISPLAY_KEYS[surface]));
    await store.set(DISPLAY_KEYS[surface], { ...current, ...patch });
  });
}

/** Applying visual options to both surfaces must not opt the destination into reading private text. */
export function copySurfaceDisplay(store: DisplayStore, from: SurfaceName, to: SurfaceName): Promise<void> {
  return queueDisplayWrite(async () => {
    const chosen = parseSurfaceDisplay(await store.get(DISPLAY_KEYS[from]));
    const destination = parseSurfaceDisplay(await store.get(DISPLAY_KEYS[to]));
    await store.set(DISPLAY_KEYS[to], {
      ...chosen, showHistory: destination.showHistory, groupAsk: destination.groupAsk,
      showPurpose: destination.showPurpose, showCommand: destination.showCommand,
    });
  });
}

export function isDefaultSurfaceDisplay(setting: SurfaceDisplaySetting): boolean {
  return (
    setting.zenUsage === DEFAULT_SURFACE_DISPLAY.zenUsage
    && setting.runDisplay === DEFAULT_SURFACE_DISPLAY.runDisplay
    && setting.totalScope === DEFAULT_SURFACE_DISPLAY.totalScope
    && setting.showTotalBars === DEFAULT_SURFACE_DISPLAY.showTotalBars
    && setting.showMemoryOwners === DEFAULT_SURFACE_DISPLAY.showMemoryOwners
    && setting.showNowAsk === DEFAULT_SURFACE_DISPLAY.showNowAsk
    && setting.showWaiting === DEFAULT_SURFACE_DISPLAY.showWaiting
    && setting.showEnded === DEFAULT_SURFACE_DISPLAY.showEnded
    && setting.showFinished === DEFAULT_SURFACE_DISPLAY.showFinished
    && setting.finishedWindow === DEFAULT_SURFACE_DISPLAY.finishedWindow
    && setting.showNames === DEFAULT_SURFACE_DISPLAY.showNames
    && setting.showPurpose === DEFAULT_SURFACE_DISPLAY.showPurpose
    && setting.showCommand === DEFAULT_SURFACE_DISPLAY.showCommand
    && setting.showGuide === DEFAULT_SURFACE_DISPLAY.showGuide
    && setting.showReserved === DEFAULT_SURFACE_DISPLAY.showReserved
    && setting.showHistory === DEFAULT_SURFACE_DISPLAY.showHistory
    && setting.groupAsk === DEFAULT_SURFACE_DISPLAY.groupAsk
    && setting.showQueueWait === DEFAULT_SURFACE_DISPLAY.showQueueWait
    && setting.oneRowPerTask === DEFAULT_SURFACE_DISPLAY.oneRowPerTask
  );
}

export function activeViewFor(setting: ViewSetting, surface: "rail" | "list"): ViewMode {
  if (setting.where === "list" && surface === "rail") return DEFAULT_VIEW;
  if (setting.where === "rail" && surface === "list") return DEFAULT_VIEW;
  return setting.view;
}

/**
 * Waiting runs from which a surface's list counts as long. Offline Chromium timed a computer reading at 2.5 ms p95
 * with 50 waits without the layers and 1.8 ms with them; shorter lists gain too little to hold graphics memory.
 */
const LONG_WAITS = 50;

/**
 * Whether a surface's waiting rows share one drawing layer of their own, in any view: a change to the bars or the details
 * above or over a long list then paints no row again. One layer for the list, never one a row.
 */
export function layersWaiting(display: SurfaceDisplaySetting, waiting: number, shown: boolean): boolean {
  return shown && display.showWaiting && waiting >= LONG_WAITS;
}

/** Long lists isolate changing graphics; nearby surfaces keep their layers to avoid repainting on small scrolls. */
export function layersTotals(mode: ViewMode, display: SurfaceDisplaySetting, waiting: number, shown: boolean): boolean {
  return layersWaiting(display, waiting, shown) && (mode === "room" || (display.showTotalBars && display.totalScope === "computer"));
}

/** Earlier clocks saved milliseconds. Keep new values in seconds to avoid rounding or overflowing on save. */
export function paceSeconds(value: unknown): number | undefined {
  const seconds = typeof value === "number" ? value / 1000
    : value && typeof value === "object" && "seconds" in value ? value.seconds : undefined;
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

/** Whether a reading is over two minutes old. A value never read has no time to be old by. */
export function isOld(at: number | undefined, now: number): at is number {
  return at !== undefined && now - at > 2 * 60_000;
}

/** Last read at, and only once the reading is old. */
export function staleLabel(at: number | undefined, now: number): string | undefined {
  return isOld(at, now) ? `Last read at ${clock(at)}` : undefined;
}

/** A stop lasts until someone presses Retry, so a reading from another day names the day. */
function readTime(at: number, now: number): string {
  return new Date(at).toDateString() === new Date(now).toDateString()
    ? clock(at)
    : `${clock(at)}, ${new Date(at).toLocaleDateString([], { day: "numeric", month: "short" })}`;
}
/** `on` names the home computer where another computer's name is also in view. */
export const stoppedLabel = (at: number, now: number, on?: string) => `Stopped${on ? ` on ${on}` : ""}. Queue last read at ${readTime(at, now)}`;
/** The dot and Retry are Infinitary's own, in the panel's header; no panel can press them. */
export const STOPPED_STEP = "Press the orange dot beside Heavy-run queue, then Retry.";
/** The folded header's words; the time is said on rest, as the title leaves room for a word or two. */
export const stoppedSummary = (at: number, now: number): PanelSummaryPart[] =>
  [{ text: "Stopped", strong: true }, { text: `last read ${readTime(at, now)}`, onRest: true }];

const round = (n: number) => Math.round(Math.max(0, n) * 100) / 100;
export const round2 = round;
export const gbValue = (bytes: number) => round(bytes / 2 ** 30);
export const qty1 = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? "—" : Math.max(0, n).toFixed(1));
/**
 * A request with one decimal, as readings print, so a column's numbers line up. It rounds halves up as the number is
 * written: toFixed reads 1.95 by its binary value, just under 1.95, and would print 1.9.
 */
export const ask1 = (n: number) => (Number.isFinite(n) ? (Math.round(Math.max(0, n) * 10) / 10).toFixed(1) : "—");

/** What a run's CPU and RAM meters compare, the reading if there is one and the request, and how each prints. */
export function runNumbers(run: Run, usage: RunUsage | undefined) {
  const cpu = usage?.cpu ?? null;
  const ram = usage?.memoryBytes != null ? usage.memoryBytes / 2 ** 30 : null;
  const ramAsked = run.demand.memoryBytes / 2 ** 30;
  return [
    { metric: "cpu" as const, label: "CPU", value: cpu, asked: run.demand.cpu, now: qty1(cpu), ask: ask1(run.demand.cpu) },
    { metric: "ram" as const, label: "RAM", value: ram, asked: ramAsked, now: qty1(ram), ask: ask1(ramAsked) },
  ];
}

export const qtyDetail = (n: number | null | undefined) => {
  if (n == null || !Number.isFinite(n)) return "—";
  const clamped = Math.max(0, n);
  return clamped > 0 && clamped < 0.05 ? clamped.toFixed(2) : clamped.toFixed(1);
};
const gb = (bytes: number) => `${gbValue(bytes)} GB`;
export const processorsLabel = (n: number) => `${round(n)} processor${round(n) === 1 ? "" : "s"}`;
const processors = processorsLabel;
export const memoryLabel = gb;

export type CapacityField = "cpu" | "memoryBytes";

export type RunningTotals = {
  cpuUsed: number | null;
  cpuAsked: number;
  memoryUsedBytes: number | null;
  memoryAskedBytes: number;
};

/** Sums live running runs only; waiting and ended runs contribute nothing. Withholds a total if any live reading is missing. */
export function computeRunningTotals(runs: Run[], usageByRunId: Record<string, RunUsage | undefined>): RunningTotals {
  const active = runs.filter((run) => run.state === "running" && run.exitedAt === undefined);
  const cpuAsked = active.reduce((sum, run) => sum + run.demand.cpu, 0);
  const memoryAskedBytes = active.reduce((sum, run) => sum + run.demand.memoryBytes, 0);
  if (active.length === 0) {
    return { cpuUsed: 0, cpuAsked: 0, memoryUsedBytes: 0, memoryAskedBytes: 0 };
  }
  let cpuSum = 0;
  let cpuMissing = false;
  let memSum = 0;
  let memMissing = false;
  for (const run of active) {
    const reading = run.id ? usageByRunId[run.id] : undefined;
    if (!reading || reading.cpu === null || !Number.isFinite(reading.cpu)) cpuMissing = true;
    else cpuSum += reading.cpu;
    if (!reading || reading.memoryBytes === null || !Number.isFinite(reading.memoryBytes)) memMissing = true;
    else memSum += reading.memoryBytes;
  }
  return {
    cpuUsed: cpuMissing ? null : round(cpuSum),
    cpuAsked,
    memoryUsedBytes: memMissing ? null : memSum,
    memoryAskedBytes,
  };
}

export function buildTrendShapes(
  points: UsagePoint[],
  metric: "cpu" | "ram",
  asked: number,
  nowAt: number,
  intervalMs: number = DEFAULT_PACE_MS,
  maxGapMs: number = sampleGapMs(intervalMs),
): { path: string; dots: { cx: number; cy: number }[] } {
  if (asked <= 0 || points.length === 0) return { path: "", dots: [] };
  const windowMs = trendWindowMs(intervalMs);
  const startAt = nowAt - windowMs;
  let path = "";
  const dots: { cx: number; cy: number }[] = [];
  let prevAt: number | null = null;
  let segmentLength = 0;
  let lastPoint: { cx: number; cy: number } | null = null;

  for (const point of points) {
    if (point.at < startAt || point.at > nowAt) continue;
    const raw = metric === "cpu"
      ? point.cpu
      : (point.memoryBytes != null ? point.memoryBytes / 2 ** 30 : null);
    if (raw === null || !Number.isFinite(raw)) {
      if (segmentLength === 1 && lastPoint) dots.push(lastPoint);
      segmentLength = 0;
      prevAt = null;
      continue;
    }
    const cx = Math.max(0, Math.min(60, ((point.at - startAt) / windowMs) * 60));
    const cy = Math.max(2, Math.min(20, 20 - 13 * (raw / asked)));
    const broken = prevAt === null || point.at - prevAt > maxGapMs;
    if (broken) {
      if (segmentLength === 1 && lastPoint) dots.push(lastPoint);
      path += `M${cx.toFixed(1)} ${cy.toFixed(1)} `;
      segmentLength = 1;
    } else {
      path += `L${cx.toFixed(1)} ${cy.toFixed(1)} `;
      segmentLength++;
    }
    lastPoint = { cx, cy };
    prevAt = point.at;
  }

  if (lastPoint) dots.push(lastPoint);
  return { path: path.trim(), dots };
}

export type BarSegment = { run: Run; asked: number; fraction: number };

export type BarLayout = {
  scale: number;
  totalAsked: number;
  scaledToCapacity: boolean;
  overflows: boolean;
  segments: BarSegment[];
};

/** `sizeOf` replaces what a block measures, which is its run's ask unless the Room map draws the processors or memory room. */
export function barSegments(
  runs: Run[],
  field: CapacityField,
  capacity: number | null,
  sizeOf?: (run: Run) => number,
): BarLayout {
  const askOf = sizeOf ?? ((run: Run) => (field === "cpu" ? run.demand.cpu : run.demand.memoryBytes));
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

/**
 * What Infinitary's load line keeps back from heavy runs. These copy `memoryMarginBytes` (the greater of 512 MiB or a
 * tenth of memory) and `IDLE_SHARE` (heavy runs get 0.8 of the idle processors) from Infinitary's
 * src/core/placed/resourceCapacity.ts, build 0.8.22. They are fixed there and the panel's readings do not carry them, so
 * these can drift if Infinitary changes them. Every free room the panel states has them taken out; the Reserved room
 * switch only decides whether the Room map's bars draw them as a block.
 */
export const RESERVED_MEMORY_FLOOR_BYTES = 512 * 1024 ** 2;
export const RESERVED_MEMORY_SHARE = 0.1;
export const RESERVED_PROCESSOR_SHARE = 0.2;

/**
 * How much of this computer's memory is taken and how much is left, from readings the panel already has.
 * Memory only: Infinitary also checks processors before it starts a run, and starts runs in line order, so room here is
 * never a promise that a waiting run starts.
 */
export type MemoryRoom = {
  totalBytes: number;
  /** Each running run's larger of its ask and its resident memory, summed; an ended run counts its resident memory. */
  heldBytes: number;
  /** Memory in use on this computer beyond the running runs' resident memory. */
  otherBytes: number;
  /** What Infinitary keeps back, whole. */
  reserveBytes: number;
  /** The part of the reserve that fits: never more than what is left after the runs and other apps. */
  reservedBytes: number;
  freeBytes: number;
  /** Physical memory unused on this computer (total minus memory in use, never below zero). */
  ramUnusedBytes: number;
  /** Memory held by running runs above their resident memory (never below zero). */
  heldUnusedBytes: number;
};

/**
 * What a running run takes from the computer: its ask, or more when it resides in more than it asked for. A run whose
 * program ended takes only what its processes still use, as Infinitary's line drops its reservation to that, so free
 * memory reads the same whether the surface shows ended runs or not.
 */
export const footprintBytes = (run: Run, usage: RunUsage | undefined): number =>
  run.exitedAt !== undefined
    ? usage?.memoryBytes ?? run.demand.memoryBytes
    : Math.max(run.demand.memoryBytes, usage?.memoryBytes ?? 0);

/**
 * Other apps are the computer's memory in use less the running runs' resident memory, never below zero (a resident
 * set counts shared pages, so the runs can add up to more than the whole). What is left is the total less each run's
 * footprint less other apps, never below zero; free is that less the reserve. Null when any
 * of those readings is missing, so a missing one is never read as zero and never makes other apps look larger.
 */
export function memoryRoom(
  running: Run[],
  usageByRunId: Record<string, RunUsage | undefined>,
  computer: ComputerResources | null,
): MemoryRoom | null {
  if (!computer || computer.memoryUsedBytes === null) return null;
  let resident = 0;
  let held = 0;
  for (const run of running) {
    const usage = run.id ? usageByRunId[run.id] : undefined;
    if (usage?.memoryBytes == null || !Number.isFinite(usage.memoryBytes)) return null;
    resident += usage.memoryBytes;
    held += footprintBytes(run, usage);
  }
  const otherBytes = Math.max(0, computer.memoryUsedBytes - resident);
  const left = Math.max(0, computer.memoryBytes - held - otherBytes);
  const reserveBytes = Math.max(RESERVED_MEMORY_FLOOR_BYTES, computer.memoryBytes * RESERVED_MEMORY_SHARE);
  const reservedBytes = Math.min(left, reserveBytes);
  return {
    totalBytes: computer.memoryBytes,
    heldBytes: held,
    otherBytes,
    reserveBytes,
    reservedBytes,
    freeBytes: left - reservedBytes,
    ramUnusedBytes: Math.max(0, computer.memoryBytes - computer.memoryUsedBytes),
    heldUnusedBytes: Math.max(0, held - resident),
  };
}

/** 2.2 GB free for runs */
export const roomHeading = (room: MemoryRoom) => `${memoryLabel(room.freeBytes)} free for runs`;

/**
 * The processors' share of this computer, from readings the panel already has. A block is its run's ask, or its use
 * when larger, as the memory bar draws memory; the part of an ask a running run leaves idle is hollow inside its block.
 * Infinitary's line counts processors from what is idle and charges a run's ask only until its first full sample, so
 * that hollow part is free as far as the computer has those processors idle: free is the idle processors, whatever the
 * blocks cover, so `hollowFree` can be less than `hollow`. It says nothing of memory or the
 * line's order, so it is never a promise that a waiting run starts.
 */
export type ProcessorRoom = {
  total: number;
  /** The running runs' live CPU, summed. */
  runsUsed: number;
  /** Each running run's ask, or its use when larger, an ended run its use, summed: what the blocks add up to. */
  runsHeld: number;
  /** Processors in use on this computer beyond the running runs' use. */
  other: number;
  /** The hollow ends together: what running runs asked for and do not use. The bar trims excess hollow on overflow. */
  hollow: number;
  /** The part of the hollow ends the heading counts as free: none while other apps use what the runs leave, and less once the reserve is taken out. */
  hollowFree: number;
  /** What Infinitary keeps back, whole. */
  reserve: number;
  /** The part of the reserve that fits: never more than what is left after the blocks and other apps. */
  reserved: number;
  /** What is left after the blocks, other apps and the reserve that fits: the free part outside the blocks. */
  gap: number;
  /**
   * The idle processors less the reserve, never below zero: the heading's number. It is the gap plus the free part of
   * the hollow ends, and the whole reserve comes out of it even where the gap was too small to hold it all.
   */
  free: number;
};

/** A run's processors block: its ask, or its use when larger; a run whose program ended counts only its use. */
export const processorBlock = (run: Run, usage: RunUsage | undefined): number =>
  run.exitedAt !== undefined ? usage?.cpu ?? run.demand.cpu : Math.max(run.demand.cpu, usage?.cpu ?? 0);

/**
 * Other apps are the computer's processors in use less the running runs' use, never below zero (the header and each
 * run are sampled over different windows, so the runs can add up to a little more than the computer). The idle
 * processors are the total less the runs' use less other apps, never below zero. The gap is the total less the blocks
 * less other apps, never below zero; the rest of the idle processors lie inside the blocks. Null when the computer's
 * CPU in use or any run's CPU is missing, so a missing reading is never read as zero. Rounded to two places as the
 * computer's own reading is, so the parts print without sampling noise.
 */
export function processorRoom(
  running: Run[],
  usageByRunId: Record<string, RunUsage | undefined>,
  computer: ComputerResources | null,
): ProcessorRoom | null {
  if (!computer || computer.cpuUsed === null) return null;
  let runsUsed = 0;
  let runsHeld = 0;
  for (const run of running) {
    const usage = run.id ? usageByRunId[run.id] : undefined;
    const cpu = usage?.cpu;
    if (cpu == null || !Number.isFinite(cpu)) return null;
    runsUsed += cpu;
    runsHeld += processorBlock(run, usage);
  }
  const other = Math.max(0, computer.cpuUsed - runsUsed);
  const idle = Math.max(0, computer.cpu - runsUsed - other);
  const left = Math.max(0, computer.cpu - runsHeld - other);
  const reserve = RESERVED_PROCESSOR_SHARE * Math.max(0, computer.cpu - computer.cpuUsed);
  const reserved = Math.min(left, reserve);
  return {
    total: computer.cpu,
    runsUsed: round(runsUsed),
    runsHeld: round(runsHeld),
    other: round(other),
    hollow: round(Math.max(0, runsHeld - runsUsed)),
    hollowFree: round(Math.max(0, Math.max(0, idle - reserve) - Math.max(0, left - reserve))),
    reserve: round(reserve),
    reserved: round(reserved),
    gap: round(left - reserved),
    free: round(Math.max(0, idle - reserve)),
  };
}

/**
 * Where, inside a running run's block of `size`, the use line ends, the hollow end begins and the orange end begins, as
 * percents of the block. The hollow end is the idle part of an ask, drawn only on the processors bar because Infinitary
 * counts processors from use; a memory block keeps its unused part solid because Infinitary holds a run's whole memory
 * ask. The orange end is use past the ask, where the block has grown. Null where a part is not drawn.
 */
export function blockParts(asked: number, used: number, size: number, hollowIdle: boolean) {
  if (!(size > 0)) return { usePct: 0, hollowFrom: null, overFrom: null };
  return {
    usePct: Math.min(100, Math.max(0, (used / size) * 100)),
    hollowFrom: hollowIdle && used < asked && used < size - 1e-9 ? (used / size) * 100 : null,
    overFrom: used > asked ? (asked / size) * 100 : null,
  };
}

export type TrimmedProcessorLayout = {
  /** Drawn block size per run, in the same order as `running`. */
  sizes: number[];
  /** Bar scale: `room.total` when fitting or trimmed to fit, or `drawnSum + room.other` when live use + other exceed capacity. */
  scale: number;
  /** True when raw live CPU use + other apps exceed `room.total`; the renderer gates the over end and the overflow key on `processorOverCapacity`. */
  overScale: boolean;
};

/**
 * Keeps the processors bar on one line at `room.total` whenever live use plus other apps fit, by trimming only
 * running runs' hollow idle ends proportionally. Never shrinks a block below live use or grows it past its raw
 * ask-or-use block. When raw live use plus other apps exceed `room.total`, every hollow end trims to zero and
 * `scale` reports `drawnSum + room.other`; the renderer draws the over end and the overflow key only when
 * `processorOverCapacity` holds at two-decimal display precision.
 */
export function trimProcessorBlocks(
  running: Run[],
  usageByRunId: Record<string, RunUsage | undefined>,
  room: ProcessorRoom,
): TrimmedProcessorLayout {
  const items = running.map((run) => {
    const usage = run.id ? usageByRunId[run.id] : undefined;
    const raw = processorBlock(run, usage);
    const used = usage?.cpu != null && Number.isFinite(usage.cpu) ? Math.max(0, usage.cpu) : raw;
    const hollow = run.exitedAt !== undefined ? 0 : Math.max(0, raw - used);
    return { raw, used, hollow };
  });
  const rawSum = items.reduce((sum, item) => sum + item.raw, 0);
  const hollowTotal = items.reduce((sum, item) => sum + item.hollow, 0);
  const excess = Math.max(0, rawSum + room.other - room.total);
  const trimShare = excess > 0 && hollowTotal > 0 ? Math.min(1, excess / hollowTotal) : 0;
  const sizes = items.map((item) => (trimShare > 0 ? Math.max(item.used, item.raw - item.hollow * trimShare) : item.raw));
  const drawnSum = sizes.reduce((sum, value) => sum + value, 0);
  const overScale = drawnSum + room.other > room.total + 1e-9;
  return {
    sizes,
    scale: overScale ? drawnSum + room.other : room.total,
    overScale,
  };
}

/**
 * The share of a bar's drawn length that its outline takes. The outline ends at this computer, so while the scale passes
 * it the outline is capacity over scale and the rest hangs outside as the over end; a bar that does not pass it keeps
 * its whole outline.
 */
export function outlineShare(scale: number, capacity: number | null): number {
  if (capacity === null || !Number.isFinite(scale) || !Number.isFinite(capacity) || !(capacity > 0) || !(scale > capacity)) return 1;
  return capacity / scale;
}

/**
 * How far past this computer a bar is, as the key, the hover and the accessible name all print it: the difference of
 * the two printed amounts, so a bar drawn over never says zero over and no surface rounds it another way. A bar that fits
 * is zero over, never below.
 */
export const processorOverBy = (scale: number, capacity: number) => Math.max(0, round(round(scale) - round(capacity)));
export const memoryOverBy = (scale: number, capacity: number) => `${Math.max(0, round(gbValue(scale) - gbValue(capacity)))} GB`;

/** 3.36 free for runs */
export const processorHeading = (room: ProcessorRoom) => `${round(room.free)} free for runs`;

/** Whether a processors bar's drawn total exceeds capacity at the two-decimal display precision used for the over end and the overflow key. */
export function processorOverCapacity(scale: number, capacity: number | null): boolean {
  if (capacity === null || !Number.isFinite(scale) || !Number.isFinite(capacity) || !(capacity > 0)) return false;
  return round(scale) > round(capacity);
}

/**
 * Legend line for a processors bar that scales past capacity: the outline ends at the computer and the amount past it
 * hangs outside. With live readings, `trimProcessorBlocks` scales past capacity only after trimming every hollow idle end
 * to zero, so the drawn total is the runs' live CPU use (plus other apps when drawn), not asks. Without live readings,
 * the bar draws running asks.
 */
export function processorOverflowKey({
  rail,
  scale,
  capacity,
  room,
  place = THIS_COMPUTER,
}: {
  rail: boolean;
  scale: number;
  capacity: number | null;
  room: ProcessorRoom | null;
  place?: string;
}): string {
  const total = room ? room.total : capacity;
  if (!processorOverCapacity(scale, total)) return "";
  const limit = round(total!);
  const drawn = round(scale);
  const by = processorOverBy(scale, total!);
  if (!room) {
    return rail ? `Over ${limit} by ${by}: asks` : `Running asks reach ${drawn}, ${by} more than ${place}’s ${limit}.`;
  }
  if (Number.isFinite(room.other) && round(room.other) > 0) {
    return rail
      ? `Over ${limit} by ${by}: CPU use + other apps`
      : `Runs’ CPU use and other apps reach ${drawn}, ${by} more than ${place}’s ${limit}.`;
  }
  return rail
    ? `Over ${limit} by ${by}: CPU use`
    : `Runs’ CPU use reaches ${drawn}, ${by} more than ${place}’s ${limit}.`;
}

/**
 * Whether any run's block is drawn at something other than its ask: a run that resides above it, or ended and holds less.
 * It reads each run, never the sums, because a run over its ask and an ended run under it can cancel in the total.
 */
export function holdsOffAsk(running: Run[], usageByRunId: Record<string, RunUsage | undefined>): boolean {
  return running.some((run) => gbValue(footprintBytes(run, run.id ? usageByRunId[run.id] : undefined)) !== gbValue(run.demand.memoryBytes));
}

/**
 * What a memory bar that scales past this computer counts, as a sentence's subject and its verb: the running runs' asks,
 * or what they hold when `held` (see `holdsOffAsk`), and other apps only while they use something at the printed
 * precision. Without readings the bar counts the running asks alone.
 */
export function memoryOverCounts(room: MemoryRoom | null, held: boolean): { subject: string; verb: string; rail: string } {
  if (!room) return { subject: "Running asks", verb: "reach", rail: "asks" };
  const other = gbValue(room.otherBytes) > 0;
  if (held) {
    return other
      ? { subject: "Memory held by runs plus other apps", verb: "reach", rail: "held + other apps" }
      : { subject: "Memory held by runs", verb: "reaches", rail: "held" };
  }
  return other
    ? { subject: "Promised asks plus other apps", verb: "reach", rail: "asks + other apps" }
    : { subject: "Promised asks", verb: "reach", rail: "asks" };
}

/** Legend line for a memory bar that scales past this computer: what the bar counts and how far past the computer it is. */
export function memoryOverflowKey({
  rail,
  scale,
  capacity,
  room,
  held,
  place = THIS_COMPUTER,
}: {
  rail: boolean;
  scale: number;
  capacity: number;
  room: MemoryRoom | null;
  held: boolean;
  place?: string;
}): string {
  const limit = memoryLabel(capacity);
  const by = memoryOverBy(scale, capacity);
  const counts = memoryOverCounts(room, held);
  if (rail) return `Over ${limit} by ${by}: ${counts.rail}`;
  const inUse = room ? ` (${memoryLabel(room.totalBytes - room.ramUnusedBytes)} in use)` : "";
  return `${counts.subject} ${counts.verb} ${memoryLabel(scale)}, ${by} more than ${place}’s ${limit}${inUse}.`;
}

export type MemoryFit = { fits: boolean; shortBytes: number };

/** Whether a waiting run's memory ask is within what is free now, and by how much it is not. */
export function memoryFit(room: MemoryRoom, askBytes: number): MemoryFit {
  const shortBytes = Math.max(0, askBytes - room.freeBytes);
  return { fits: shortBytes === 0, shortBytes };
}

/** What the next run asks of what it lacks, and the free room for runs it is short against, as each is printed. */
export type QueueWait = { needs: string[]; free: string[]; verb: "is" | "are" };

/** Full and narrow single-line variants of a wait line so narrow rails keep every figure on one line. */
export type QueueWaitLines = {
  fullText: string;
  shortNeeds: string[];
  shortFree: string[];
  tightFree: string[];
  both: boolean;
};

const shortWaitUnit = (quantity: string) => quantity.replace(/\s+processors?$/, " CPU");

export function queueWaitLines(lacks: QueueWait): QueueWaitLines {
  return {
    fullText: `Next run needs ${lacks.needs.join(" and ")}, ${lacks.free.join(" and ")} ${lacks.verb} free for runs`,
    shortNeeds: lacks.needs.map(shortWaitUnit),
    shortFree: lacks.free.map(shortWaitUnit),
    tightFree: lacks.free.map((quantity) => quantity.replace(/\s+processors?$/, "")),
    both: lacks.needs.length > 1,
  };
}

/**
 * Speaks for the waiting run Infinitary last recorded as unable to start, and names processors, memory or both, whichever
 * its ask passes; null when it passes neither. The two compare as printed, so the line never states an ask and a free
 * room that read the same. A room that could not be worked out (null) names nothing of its own. `live` counts the running
 * runs whose program is still open.
 */
export function queueWait(waiting: Run[], live: number, memory: MemoryRoom | null, processorsRoom: ProcessorRoom | null): QueueWait | null {
  // With no running run's program open, Infinitary judges the next run against the whole computer, not what is free now.
  const demand = live > 0 ? lastBlocked(waiting)?.demand : undefined;
  if (!demand) return null;
  const cpu = processorsRoom && round(demand.cpu) > round(processorsRoom.free) ? processorsRoom : null;
  const ram = memory && gbValue(demand.memoryBytes) > gbValue(memory.freeBytes) ? memory : null;
  if (!cpu && !ram) return null;
  const freeCpu = cpu ? round(cpu.free) : 0;
  return {
    needs: [cpu && processorsLabel(demand.cpu), ram && memoryLabel(demand.memoryBytes)].filter((quantity) => quantity !== null),
    // Beside the ask's "processors", processors alone need no unit a second time.
    free: [cpu && (ram ? processorsLabel(freeCpu) : `${freeCpu}`), ram && memoryLabel(ram.freeBytes)].filter((quantity) => quantity !== null),
    verb: cpu && (ram || freeCpu !== 1) ? "are" : "is",
  };
}

/** 1.8 GB short; a shortfall under 0.005 GB still says so instead of rounding to zero. */
export function shortLabel(shortBytes: number): string {
  const value = gbValue(shortBytes);
  return `${value > 0 ? value : "under 0.01"} GB short`;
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
 * with Skip wait open, grows it, from where it sat. The rail grows downward from a fixed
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

/** Why a run waits. `ahead` is how many runs start before it now; left out while that is not known. */
export function waitReason(run: Run, ahead?: number): string {
  const place = ahead === undefined ? "" : ahead === 0 ? "Next in line." : ahead === 1 ? "One run is ahead." : `${ahead} runs are ahead.`;
  if (!run.block) return place || "No wait reason is available.";
  const { at, free, pressure } = run.block;
  const why = pressure ? "the computer was low on memory"
    : free ? `only ${processors(free.cpu)} and ${gb(free.memoryBytes)} were free` : "Infinitary could not tell how much was free";
  return ahead ? `${place} It was first at ${clock(at)}, but ${why}.` : `First in line at ${clock(at)}, but ${why}.`;
}

/**
 * What the Waiting heading says of the order below it, and whether the top run is known to be next. One run has no
 * order to explain.
 */
export function waitingOrder({ count, unknown, old, incomplete }: {
  count: number;
  /** Waiting runs whose task's priority is not known. */
  unknown: number;
  /** The queue is one that may have changed since it was read. */
  old: boolean;
  /** The queue may be missing runs. */
  incomplete: boolean;
}): { words?: string; known: boolean } {
  const known = !old && !incomplete && unknown === 0;
  if (count < 2) return { known };
  if (old) return { words: "order when last read", known };
  if (incomplete) return { words: "order uncertain", known };
  if (unknown === count) return { words: "priorities unknown, oldest first", known };
  if (unknown > 0) return { words: `priority unknown for ${unknown}, listed last`, known };
  return { words: "next on top, can change", known };
}

/** Where a waiting run stands, for a row that lists its task's runs. */
export function placeInLine(ahead: number | undefined): string {
  if (ahead === undefined) return "Place unknown";
  if (ahead === 0) return "Next in line";
  const place = ahead + 1;
  const teen = place % 100 >= 11 && place % 100 <= 13;
  const suffix = teen ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[place % 10] ?? "th");
  return `${place}${suffix} in line`;
}

/** The control under the rail's short waiting list; `noun` is what one of its rows is. */
export const showMore = (hidden: number, noun: "task" | "run"): string => `Show ${hidden} more ${noun}${hidden === 1 ? "" : "s"}`;
export const SHOW_FEWER = "Show fewer";

/**
 * What the Waiting heading says after its count. `tasks` is how many rows hold the runs, given where a task has one row;
 * it is left out while every row is one run, since the count beside it says that already.
 */
export function waitingSummary(words: string | undefined, runs: number, tasks?: number): string | undefined {
  const rows = tasks === undefined || tasks === runs ? undefined : `${tasks} ${tasks === 1 ? "task" : "tasks"}`;
  return [rows, words].filter(Boolean).join(", ") || undefined;
}

/** The mark's hover title and the full list's words for a run that started by skipping the wait. */
export const SKIPPED_WAIT_TITLE = "Started by skipping the wait";
export const SKIPPED_WAIT_WORDS = "skipped the wait";

/**
 * Which of this computer's two sizes the running asks pass, and the runs that skipped the wait, as the note's words:
 * each named key with the text before it, then the closing count. Up to three keys are named, otherwise the first two
 * and "and N more". Neither skipped: no note.
 */
export function skipNoteParts(over: { cpu: boolean; memory: boolean }, keys: string[]): {
  sizes: string;
  named: { before: string; key: string }[];
  more: string;
} | null {
  if ((!over.cpu && !over.memory) || keys.length === 0) return null;
  const many = keys.length > 3;
  const shown = many ? keys.slice(0, 2) : keys;
  return {
    sizes: over.cpu && over.memory ? "processors and memory" : over.cpu ? "processors" : "memory",
    named: shown.map((key, i) => ({
      key,
      before: i === 0 ? "" : i === shown.length - 1 && !many ? " and " : ", ",
    })),
    more: many ? ` and ${keys.length - 2} more` : "",
  };
}

/** What is worth knowing about one run, in the order to read it. */
export function notes(run: Run, ahead?: number): string[] {
  const out: string[] = [];
  if (run.exitedAt !== undefined) out.push("Its program ended, but others it started are still open and hold its place.");
  if (run.block || run.state === "waiting") out.push(waitReason(run, ahead));
  if (run.tries) out.push(`Asked ${run.tries} times${run.firstAsked ? ` since ${clock(run.firstAsked)}` : ""}.`);
  return out;
}

/** The home's name inside a sentence; without a name of its own it is a common noun. */
export const homeInSentence = (homeLabel: string) => homeLabel === "Home computer" ? "the home computer" : homeLabel;
export function homeButtonLabel(homeLabel: string): string {
  return homeLabel === "Home computer" ? "Show home computer’s queue" : `Show ${homeLabel}’s queue`;
}
const capital = (text: string) => `${text[0].toUpperCase()}${text.slice(1)}`;

export type PairedNotice = { text: string; command?: string; /** The same step on Windows, beside `command`. */ windows?: string };

/**
 * One short line for a paired computer without a queue to draw, and the command for the next step. It says only what
 * the home or Infinitary knows; when neither knows the cause it says that nothing arrives and gives the check.
 */
export function pairedNotice({ status, setup, label, homeLabel, outOfReach }: {
  status: PairedStatus;
  setup: Setup | undefined;
  label: string;
  homeLabel: string;
  outOfReach: boolean;
}): PairedNotice {
  const home = homeInSentence(homeLabel);
  if (status === "unreadable") return { text: `Can’t read the heavy runs on ${label}. An Infinitary update there may have changed how it saves them.` };
  if (status === "command-off") return { text: `Heavy runs are turned off on ${label}.` };
  const nothing = status === "waiting" ? `No queue has arrived from ${label}.` : `${label}’s queue stopped arriving.`;
  const step = (words: string): PairedNotice => ({ text: words, ...(setup?.command ? { command: setup.command } : {}), ...(setup?.windows ? { windows: setup.windows } : {}) });
  switch (setup?.step) {
    case "home-unsupported": return { text: `${label}’s queue can’t show here yet: only a Linux home computer can receive it.` };
    case "install-receiver": return step(`${label} can send its queue here if it is on the same network. Run this on ${home}:`);
    case "start-receiver": return step(`The queue receiver on ${home} isn’t running. Run this on ${home}:`);
    case "open-firewall": return step(`${capital(home)}’s firewall blocks other computers’ queues. Run this on ${home}:`);
    case "install-sender": return step(`${label} isn’t sending its queue yet. Run this on ${label}, then the line it prints on ${home}:`);
    case "check":
      return status === "unavailable" && outOfReach
        ? { text: `${nothing} Infinitary can’t reach ${label} either.` }
        : step(`${nothing} To see why, run this on ${home}:`);
    default: return { text: nothing };
  }
}

const PARTLY = "may be missing runs or still show ended ones.";
/** What the home's own queue says above its runs when it is not known to be whole. */
export const INCOMPLETE = `This queue ${PARTLY}`;

/** What a queue that is shown but not known to be current or whole says above its runs; empty for a live one. */
export function pairedCaveat({ status, label, why, none }: {
  status: PairedStatus;
  label: string;
  /** Left out when nothing says why the saved queue is not being kept up to date. */
  why?: "not-running" | "out-of-reach";
  none: boolean;
}): string {
  if (status === "incomplete") return `${label}’s queue ${PARTLY}`;
  if (status !== "last-saved" && status !== "last-saved-incomplete") return "";
  const whole = status === "last-saved";
  const saved = none && whole ? "Last saved with no heavy runs" : "Last saved";
  const since = !why ? `${saved}, so it may have changed since.`
    : `${saved}: Infinitary ${why === "not-running" ? `isn’t running on ${label}` : `can’t reach ${label}`}.`;
  return whole ? since : `${since} The queue ${PARTLY}`;
}

/** A computer's runs in the computer menu, or why there is no count. */
export function queueCountLabel(count: Pick<PairedCount, "status" | "running" | "waiting"> | undefined): string {
  switch (count?.status) {
    case "last-saved": return `last saved ${countWords(count)}`;
    case "incomplete": return `${countWords(count)}, incomplete`;
    case "last-saved-incomplete": return `last saved ${countWords(count)}, incomplete`;
    case "unavailable": return "queue unavailable";
    case "unreadable": return "queue unreadable";
    case "command-off": return "heavy runs off";
    default: return queueNoteLabel(count);
  }
}

/** The same beside the chosen computer's name on the closed bar, where the view below says the rest. */
export function queueNoteLabel(count: Pick<PairedCount, "status" | "running" | "waiting"> | undefined): string {
  switch (count?.status) {
    case "live": return countWords(count);
    case "last-saved":
    case "last-saved-incomplete": return "last saved";
    case "incomplete": return "incomplete";
    case "unavailable": return "unavailable";
    case "unreadable": return "unreadable";
    case "command-off": return "runs off";
    default: return "no queue yet";
  }
}
const countWords = ({ running = 0, waiting = 0 }: Pick<PairedCount, "running" | "waiting">) => `${running} run · ${waiting} wait`;
