import type { PanelProps } from "@infinitary/contracts";
import { Button, Empty, MicroLabel, StatusDot } from "@infinitary/ui";
import { Fragment, type CSSProperties, type FocusEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type SharedComputer, useAsk } from "./cards/ask.tsx";
import { GroupAsk } from "./cards/group-ask.tsx";
import { type FrontRank, type Target, predictFrontRank } from "./cards/requests.ts";
import { type FinishedView, peakShare, ranLabel } from "./finished.ts";
import { type Focus, NO_FOCUS, focusClass } from "./focus.ts";
import { FinishedSection, finishedKey, shownFinished } from "./finished-view.tsx";
import { DEFAULT_PACE_MS, type Ended, type LiveUsage, type Run, type RunUsage, type UsagePoint, byTask, openSince, sections, skippedWait, startOrder, totalDemand } from "./line.ts";
import { PriorityMark } from "./priority-mark.tsx";
import { type LanePart, LaneRow, QueuedRow, RunsToggle, TileBlock, WaitRow, ZenRow, runAriaLabel, runStatusWord, runTone } from "./run-rows.tsx";
import { type RunText, type RunTextFields, runTextKey, runTextLifetime } from "./run-text.ts";
import { RunTextDetails, RunTextLines, RunTextOnce, useRunText } from "./run-text-view.tsx";
import { useShortList } from "./short-list.ts";
import { SkipMark } from "./skip-mark.tsx";
import { RunPair, TotalBars, laneColumns, numberColumns, waitColumns } from "./usage-views.tsx";
import { type ComputerResources, type ResourceSync, type TaskInfo, priorityOf, useComputerResources } from "./use-line.ts";
import {
  CLOSED_TASK,
  ENDED,
  type MemoryRoom,
  type ProcessorRoom,
  NOTHING_RUNNING,
  NOTHING_WAITING,
  type SurfaceDisplaySetting,
  age,
  ask1,
  barSegments,
  blockParts,
  clock,
  detailsSpot,
  footprintBytes,
  holdsOffAsk,
  layersWaiting,
  gbValue,
  memoryFit,
  memoryLabel,
  memoryOverBy,
  memoryOverCounts,
  memoryOverflowKey,
  memoryRoom,
  notes,
  outlineShare,
  placeInLine,
  processorBlock,
  processorOverBy,
  processorHeading,
  processorOverCapacity,
  processorOverflowKey,
  processorRoom,
  processorsLabel,
  qtyDetail,
  type QueueWait,
  queueWait,
  queueWaitLines,
  roomHeading,
  round2,
  SHOW_FEWER,
  shortLabel,
  shortName,
  showMore,
  size,
  skipNoteParts,
  THIS_COMPUTER,
  HELPER_RUNS,
  trimProcessorBlocks,
  waitingOrder,
  waitingSummary,
  wholePercent,
} from "./words.ts";

export type BlockMode = "zen" | "room" | "tiles" | "timeline";
type Host = Pick<PanelProps, "invoke" | "reads" | "point">;
type RestKind = "cpu" | "memoryBytes";

const REST_KEYS = new Set([
  "rest:cpu", "rest:memoryBytes", "rest:memoryOther", "rest:memoryFree", "rest:cpuOther", "rest:cpuFree",
  "rest:cpuReserved", "rest:memoryReserved", "rest:cpuOver", "rest:memoryOver",
]);

/** What a bar's striped other-apps block and free gap draw, in the unit of the bar. */
type DrawnRoom = {
  other: number;
  /** The free part outside the run blocks: the gap, which on the processors bar is at most the heading's free and equals it when no run has an idle hollow end. */
  free: number;
  /** The part of what Infinitary keeps back that takes room at the bar's end, left empty while the surface hides it. */
  reserved: number;
  heading: string;
  otherKey: string;
  freeKey: string;
  reservedKey: string;
  otherAria: string;
  freeAria: string;
  reservedAria: string;
  /** What a run's block measures, which also sets how much of the block the use line fills. */
  sizeOf: (run: Run, usage: RunUsage | undefined) => number;
  /** Capacity shown beside the lane label when the header hides computer totals. */
  capLabel: string;
};

/** How the Room map's blocks read, on the guide above the bars. */
const BLOCK_WORDS = "a block is its run’s ask, or its use when larger, or only its use once its program ended; the line inside shows current use, and an orange end shows use past the ask";

const MINUTE = 60_000;
const FIVE_MINUTES = 5 * MINUTE;
const WINDOW_MINUTES = 15;
const RAIL_TIP_WIDTH = 296;
// Wide enough in the full list to set the facts in two columns, so the box fits inside the card.
const WIDE_TIP_WIDTH = 520;

function inLineText(run: Run): string {
  if (run.admitted === undefined) return `joined at ${clock(run.joined)}`;
  const wait = run.admitted - run.joined;
  return wait < 30_000
    ? `started as soon as it asked, at ${clock(run.joined)}`
    : `${age(wait)}, from ${clock(run.joined)}`;
}

function RunAsk({ target, frontRank, host, room, canOpen, openTask, paceMs = DEFAULT_PACE_MS, sharedComputer }: {
  target?: Target;
  frontRank?: FrontRank;
  host: Host;
  room: MemoryRoom | null;
  canOpen: boolean;
  openTask: () => void;
  paceMs?: number;
  sharedComputer?: SharedComputer;
}) {
  const { rankNote, rankWarn, moveButton, skipButton, review } = useAsk(target, host, () => room, paceMs, sharedComputer, frontRank);
  return (
    <>
      {target && rankNote && <p className={`hrq-rank-note${rankWarn ? " warn" : ""}`}>{rankNote}</p>}
      {(canOpen || moveButton || skipButton) && (
        <div className="hrq-tip-bt">
          {canOpen && <Button size="sm" variant="secondary" onClick={openTask}>Open task</Button>}
          {moveButton}
          {skipButton}
        </div>
      )}
      {target && review}
    </>
  );
}

/** The widest the red end past the bar grows, as a share of the row, so a huge ask never squeezes the bar itself. */
const OVERHANG_MAX = 0.4;
/** The narrowest it shrinks, so a small shortfall still shows. */
const OVERHANG_MIN = 0.06;

/**
 * Memory only, so it never says a run will start: Infinitary also checks processors and starts runs in line order,
 * so a run that fits can still wait behind one ahead of it.
 * The bar is this computer's memory; the dashed box is this run's ask laid after what is taken, and what does not
 * fit hangs past the bar's end.
 */
function MemoryNow({ room, run, name }: { room: MemoryRoom; run: Run; name: string }) {
  const ask = run.demand.memoryBytes;
  const { fits, shortBytes } = memoryFit(room, ask);
  const total = room.totalBytes;
  const share = (bytes: number) => Math.max(0, bytes) / total * 100;
  const heldShare = Math.min(100, share(room.heldBytes));
  const otherShare = Math.min(100 - heldShare, share(room.otherBytes));
  const reservedShare = Math.min(100 - heldShare - otherShare, share(room.reservedBytes));
  const needShare = Math.min(share(ask), Math.max(0, 100 - heldShare - otherShare - reservedShare));
  const overhang = fits ? 0 : Math.min(OVERHANG_MAX, Math.max(OVERHANG_MIN, shortBytes / (total + shortBytes)));
  const heading = fits ? "fits now" : shortLabel(shortBytes);
  const asked = memoryLabel(room.heldBytes);
  const other = memoryLabel(room.otherBytes);
  const needs = memoryLabel(ask);
  // The whole reserve is named even where less than that is left to draw.
  const reserveLabel = memoryLabel(room.reserveBytes);
  return (
    <div
      className="hrq-mem"
      role="img"
      aria-label={`Memory now: ${heading}. Runs hold ${asked}, other apps ${other}, ${name} needs ${needs}, Infinitary reserves ${reserveLabel}. Memory only; processors and the line's order also decide a start.`}
    >
      <div className="hrq-mem-h">
        <span>Memory now</span>
        <b className={fits ? "fits" : "short"}>{heading}</b>
      </div>
      <div className="hrq-mem-row">
        <div className="hrq-mem-bar">
          <i className="held" style={{ width: `${heldShare}%` }} />
          <i className="other" style={{ width: `${otherShare}%` }} />
          {/* A part with no room is left out: its borders do not shrink, and would hang past a full bar. */}
          {needShare > 0 && <i className="need" style={{ width: `${needShare}%` }} />}
          {reservedShare > 0 && <i className="reserved" style={{ marginLeft: "auto", width: `${reservedShare}%` }} />}
        </div>
        {overhang > 0 && <i className="hrq-mem-over" style={{ flexBasis: `${overhang * 100}%` }} />}
      </div>
      <p className="hrq-mem-key">
        <span><i className="held" />runs hold {asked}</span>
        <span><i className="other" />other apps {other}</span>
        <span><i className="need" />{name} needs {needs}</span>
        <span><i className="reserved" />reserved {reserveLabel}</span>
      </p>
      <p className="hrq-tip-nt">
        Memory only: Infinitary also checks processors and starts runs in line order, so a run that fits can still wait.
      </p>
    </div>
  );
}

/** The computer whose queue a view draws, as its details name it in a sentence. */
export const Place = createContext(THIS_COMPUTER);

export function RunDetails({ run, ahead, task, now, computer, computerActive = false, resourceSync, room, processors = null, roomMode = false, usage, supported, endedLeftOut = false, pinned, point, target, frontRank, askHost, paceMs = DEFAULT_PACE_MS, text, readText }: {
  run: Run;
  text?: RunText;
  readText?: { surface: "rail" | "list"; fields: RunTextFields };
  /** How many runs start before this waiting one; left out while that is not known. */
  ahead?: number;
  task?: TaskInfo;
  now: number;
  computer: ComputerResources | null;
  computerActive?: boolean;
  resourceSync?: ResourceSync;
  /** Null when a reading it needs is missing; the bar is then left out instead of guessed. */
  room?: MemoryRoom | null;
  /** The processors bar beside these details; null while a reading it needs is missing. */
  processors?: ProcessorRoom | null;
  /** Whether these details sit beside the Room map, which is where the idle sentence has its place. */
  roomMode?: boolean;
  usage?: RunUsage;
  supported: boolean;
  endedLeftOut?: boolean;
  pinned: boolean;
  point: PanelProps["point"];
  target?: Target;
  frontRank?: FrontRank;
  askHost: Host;
  paceMs?: number;
}) {
  const place = useContext(Place);
  const [extra, setExtra] = useState<RunText | null>();
  const once = pinned && run.id && run.exitedAt === undefined ? readText : undefined;
  const more = once && extra ? extra : undefined;
  const details = more ? {
    command: text?.command ?? more.command,
    folder: text?.folder ?? more.folder,
    purpose: text?.purpose ?? more.purpose,
    guessed: text?.purpose ? text.guessed : more.guessed,
  } : text;
  const key = task?.key || CLOSED_TASK;
  const closed = task?.status === "done" || task?.status === "dropped";
  // tasks.detail can supply a closed record even after it leaves the active host board required by point.openTask.
  const canOpen = !!task && !closed;
  const running = run.state === "running";
  const startedAt = run.admitted ?? run.joined;
  const share = computer
    ? `${wholePercent(run.demand.cpu, computer.cpu)} of processors, ${wholePercent(run.demand.memoryBytes, computer.memoryBytes)} of memory`
    : "Computer size unavailable";

  const cpuNow = usage?.cpu ?? null;
  const ramGbNow = usage?.memoryBytes != null ? usage.memoryBytes / 2 ** 30 : null;
  const ramGbAsked = run.demand.memoryBytes / 2 ** 30;
  const cpuOver = cpuNow !== null && cpuNow > run.demand.cpu;
  const ramOver = usage?.memoryBytes != null && usage.memoryBytes > run.demand.memoryBytes;
  const cpuMeasured = cpuNow !== null && usage?.windowMs != null
    ? `CPU over up to ${(usage.windowMs / 1000).toFixed(1)} s${cpuOver ? ` · ${qtyDetail(cpuNow - run.demand.cpu)} above request` : ""}`
    : "No fresh CPU reading";
  const ramMeasured = ramGbNow !== null
    ? `Memory resident now${ramOver ? ` · ${qtyDetail(ramGbNow - ramGbAsked)} GB above request` : ""}`
    : "No memory reading";

  return (
    <>
      <div className="hrq-tip-h">
        <StatusDot tone={runTone(run)} label={runStatusWord(run)} />
        <span className="hrq-priority-slot">{task && <PriorityMark task={task} />}</span>
        <span className="hrq-key">{key}</span>
        <span className="hrq-tip-st">{runStatusWord(run)}</span>
      </div>
      <p className="hrq-tip-tt">{task?.title ?? CLOSED_TASK}</p>
      <RunTextDetails text={details} pinned={pinned} />
      <dl className="hrq-tip-dl">
        {running && supported && (
          <>
            <dt>CPU now</dt>
            <dd className="hrq-tip-use">
              <b className={cpuNow === null ? "gap" : cpuOver ? "excess" : undefined}>{qtyDetail(cpuNow)}</b>
              <span> / {round2(run.demand.cpu)}</span>
            </dd>
            <dt>RAM now</dt>
            <dd className="hrq-tip-use">
              <b className={ramGbNow === null ? "gap" : ramOver ? "excess" : undefined}>{qtyDetail(ramGbNow)}</b>
              <span> / {round2(ramGbAsked)} GB</span>
            </dd>
          </>
        )}
        <dt>Asked for</dt>
        <dd>{size(run.demand)}</dd>
        <dt>Share</dt>
        <dd>{share}</dd>
        {running ? (
          run.exitedAt !== undefined ? (
            <>
              <dt>Ended</dt>
              <dd>{age(now - run.exitedAt)} ago, at {clock(run.exitedAt)}</dd>
              <dt>Started</dt>
              <dd>
                {skippedWait(run)
                  ? `by skipping the wait, at ${clock(startedAt)}`
                  : run.admitted !== undefined ? clock(run.admitted) : `joined at ${clock(run.joined)}`}
              </dd>
            </>
          ) : (
            <>
              <dt>Running for</dt>
              <dd>{age(now - startedAt)}, since {clock(startedAt)}</dd>
              {skippedWait(run) && (
                <>
                  <dt>Started</dt>
                  <dd>by skipping the wait, at {clock(startedAt)}</dd>
                </>
              )}
            </>
          )
        ) : (
          <>
            <dt>Waiting for</dt>
            <dd>{age(now - run.joined)}, since {clock(run.joined)}</dd>
          </>
        )}
        {running && (
          <>
            <dt>In line first</dt>
            <dd>{inLineText(run)}</dd>
          </>
        )}
        <dt>Priority</dt>
        <dd>{priorityOf(task) ?? "Unknown"}</dd>
      </dl>
      {run.state === "waiting" && room && <MemoryNow room={room} run={run} name={key} />}
      {running && (supported ? (
        // One line each whatever the reading, so a new sample never moves the actions below or flips a pinned box,
        // and the readings above keep their widths, which size the wide box's columns.
        <p className="hrq-tip-nt hrq-tip-live">
          <span>{cpuMeasured}</span>
          <span>{ramMeasured}</span>
        </p>
      ) : (
        <p className="hrq-tip-nt">
          {place === THIS_COMPUTER ? "Per-run CPU and memory readings require Linux or macOS." : `${place} sends its queue without each run’s CPU and memory use.`}
        </p>
      ))}
      {running && supported && (
        // A hold does not say whether its program does the work or only keeps the place while the program that asked does
        // it, and unless the helper's line is followed both can read 0.0. Said for every run, since a low reading alone
        // cannot tell them apart.
        <p className="hrq-tip-nt">Counts the programs this run started. Work it only holds a place for is counted only on Linux, with {place === THIS_COMPUTER ? `${HELPER_RUNS.label} on` : `placeholder runs turned on in the sender on ${place}`} and Infinitary’s helper naming it.{endedLeftOut && " A Mac does not say what a program used just before it ended, so CPU reads low while a run starts many short programs."}</p>
      )}
      {roomMode && running && supported && run.exitedAt === undefined && (
        // The place is held whatever the readings are, even while one is missing: both sentences sit in one cell and at
        // most one is seen, so a reading that crosses the ask, changes how much of the hollow is free or drops out never
        // changes the height above the actions.
        <p className="hrq-tip-nt hrq-tip-stack">
          {[true, false].map((everyFree) => {
            const hollow = processors?.hollow ?? 0;
            const hollowFree = processors?.hollowFree ?? 0;
            const idle = cpuNow === null ? 0 : Math.max(0, run.demand.cpu - cpuNow);
            const shown = !!processors && idle > 0 && (hollowFree >= hollow) === everyFree;
            return (
              <span key={String(everyFree)} aria-hidden={shown ? undefined : true}>
                {round2(idle)} of the {round2(run.demand.cpu)} processors it asked for are idle.
                {everyFree
                  ? " Infinitary counts processors from use, so the bar shows them as free."
                  : ` Infinitary counts processors from use, so the bar counts ${hollowFree > 0 ? `only ${round2(hollowFree)} of the ${round2(hollow)}` : `none of the ${round2(hollow)}`} hollow processors as free now.`}
              </span>
            );
          })}
        </p>
      )}
      {notes(run, ahead).map((line) => (
        <p key={line} className="hrq-tip-nt">{line}</p>
      ))}
      {closed && (
        <p className="hrq-tip-nt">This task is closed, but its run still has a place here.</p>
      )}
      {pinned ? (
        // One RunAsk whatever the run's state, so Open task keeps keyboard focus when this run starts. Only a waiting run
        // can start sooner, so the request controls alone depend on its state.
        <RunAsk
          key={run.taskId}
          target={run.state === "waiting" && run.exitedAt === undefined ? target : undefined}
          frontRank={frontRank}
          host={askHost}
          room={room ?? null}
          canOpen={canOpen}
          openTask={() => { if (canOpen && task) void point.openTask(task.id); }}
          paceMs={paceMs}
          sharedComputer={{ active: computerActive, value: computer, sync: resourceSync }}
        />
      ) : (
        <p className="hrq-tip-nt">Click to keep this open.</p>
      )}
      {/* With row text off, Tab from a pinned run must still reach Open task before the optional read. */}
      {once && (
        <RunTextOnce run={run} fields={once.fields} extra={extra} onExtra={setExtra} surface={once.surface} invoke={askHost.invoke} />
      )}
    </>
  );
}

/** Just now, or how long ago; age() alone says "now", which reads wrongly before "ago". */
const agoText = (ms: number) => (ms < MINUTE ? "just now" : `${age(ms)} ago`);

function finishedWaitText(run: Ended): string {
  if (run.joined === undefined) return "Not in the journal any more";
  const wait = run.admitted - run.joined;
  return wait < 30_000 ? `Started as soon as it asked, at ${clock(run.joined)}` : `${age(wait)}, from ${clock(run.joined)}`;
}

/** A finished run's details. It has left the line, so it never offers a request to start sooner. */
function FinishedDetails({ run, task, now, pinned, point, askHost }: {
  run: Ended;
  task?: TaskInfo;
  now: number;
  pinned: boolean;
  point: PanelProps["point"];
  askHost: Host;
}) {
  const closed = task?.status === "done" || task?.status === "dropped";
  const canOpen = !!task && !closed;
  const share = peakShare(run);
  return (
    <>
      <div className="hrq-tip-h">
        <StatusDot tone="idle" label="finished" />
        <span className="hrq-priority-slot">{task && <PriorityMark task={task} />}</span>
        <span className="hrq-key">{task?.key || CLOSED_TASK}</span>
        <span className="hrq-tip-st">finished</span>
      </div>
      <p className="hrq-tip-tt">{task?.title ?? CLOSED_TASK}</p>
      <dl className="hrq-tip-dl">
        <dt>Asked for</dt>
        <dd>{size(run.demand)}</dd>
        <dt>Peak memory</dt>
        <dd className="hrq-tip-use">
          {share === undefined ? "No memory reading" : (
            <>
              <b className={share > 1 ? "excess" : undefined}>{ask1(run.peakBytes! / 2 ** 30)}</b>
              <span> / {ask1(run.demand.memoryBytes / 2 ** 30)} GB · {Math.round(share * 100)}% of the ask</span>
            </>
          )}
        </dd>
        <dt>Ran</dt>
        <dd>{ranLabel(run)}, from {clock(run.admitted)} to {clock(run.stopped)}</dd>
        <dt>Waited</dt>
        <dd>{finishedWaitText(run)}</dd>
        <dt>Left the line</dt>
        <dd>{agoText(now - run.left)}, at {clock(run.left)}</dd>
        <dt>Priority</dt>
        <dd>{priorityOf(task) ?? "Unknown"}</dd>
      </dl>
      {closed && <p className="hrq-tip-nt">This task is closed.</p>}
      {pinned ? (
        <RunAsk
          target={undefined}
          host={askHost}
          room={null}
          canOpen={canOpen}
          openTask={() => { if (canOpen && task) void point.openTask(task.id); }}
        />
      ) : (
        <p className="hrq-tip-nt">Click to keep this open.</p>
      )}
    </>
  );
}

/** The floating box for a finished row, placed by useRunPopover like the box of any other run. */
export function FinishedTip({ tipRef, run, task, now, pinned, wide, point, askHost }: {
  tipRef: RefObject<HTMLDivElement | null>;
  run: Ended;
  task?: TaskInfo;
  now: number;
  pinned: boolean;
  wide: boolean;
  point: PanelProps["point"];
  askHost: Host;
}) {
  return (
    <div ref={tipRef} className={`hrq-tip${pinned ? " pin" : ""}${wide ? " wide" : ""}`} role={pinned ? "dialog" : "status"}>
      <FinishedDetails run={run} task={task} now={now} pinned={pinned} point={point} askHost={askHost} />
    </div>
  );
}

function RestDetails({ kind, layout, computer, supported, pinned }: {
  kind: RestKind;
  layout: ReturnType<typeof barSegments>;
  computer: ComputerSize;
  /** Whether this computer gives readings, so the block stands for one that has not come rather than for what is left. */
  supported: boolean;
  pinned: boolean;
}) {
  const place = useContext(Place);
  const left = Math.max(0, layout.scale - layout.totalAsked);
  const remaining = kind === "cpu" ? processorsLabel(left) : memoryLabel(left);
  const total = kind === "cpu" ? processorsLabel(computer.cpu) : memoryLabel(computer.memoryBytes);
  return (
    <>
      <div className="hrq-tip-h">
        <span className="hrq-key">{supported ? "No reading" : "Not asked for"}</span>
      </div>
      <p className="hrq-tip-tt">{remaining} of {place}’s {total}{supported && " not asked for"}</p>
      <p className="hrq-tip-nt">
        {supported
          ? "Other apps and free room show here once every reading is in."
          : "Other programs use part of this, and Infinitary keeps some free, so the line has less room."}
      </p>
      {!pinned && <p className="hrq-tip-nt">Click to keep this open.</p>}
    </>
  );
}

/** A covered block no wider than this shows too little of itself to point at, so the end's pinned details open it instead. */
const COVERED_VISIBLE_PX = 2;

/**
 * The room inside a bar block's border and what its label takes with and without its padding, unrounded: whole-pixel
 * widths such as offsetWidth can round words that fit by a few tenths of a pixel to a pixel too wide.
 */
function blockRoom(seg: HTMLElement): number {
  const style = getComputedStyle(seg);
  return seg.getBoundingClientRect().width - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
}
function labelWidths(label: HTMLElement): { padded: number; words: number } {
  const style = getComputedStyle(label);
  // A margin is room the words may not use either, as beside the reserve's divider (queue.css).
  const words = label.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) + parseFloat(style.marginRight);
  // A tight label draws no padding, so its usual padding comes from --hrq-seg-pad (queue.css). Taking data-tight off to
  // measure the padded label and putting it back would lay the block out twice and repaint it on every reading.
  return { words, padded: words + 2 * (parseFloat(style.getPropertyValue("--hrq-seg-pad")) || 0) };
}

const COVERED_REST_LABELS: Record<string, string> = {
  "rest:cpu": "Not asked for",
  "rest:memoryBytes": "Not asked for",
  "rest:cpuOther": "Other apps",
  "rest:memoryOther": "Other apps",
  "rest:cpuFree": "Free",
  "rest:memoryFree": "Free",
  "rest:cpuReserved": "Reserved",
  "rest:memoryReserved": "Reserved",
};

const overAria = (what: "processors" | "memory", scale: number, capacity: number, place: string) =>
  what === "memory"
    ? `Memory past ${place}: ${memoryOverBy(scale, capacity)} more than its ${memoryLabel(capacity)}`
    : `Processors past ${place}: ${processorsLabel(processorOverBy(scale, capacity))} more than its ${processorsLabel(capacity)}`;

/** What the orange end past a bar's outline stands for: how far past this computer the bar is, and what it counts. */
function OverDetails({ kind, scale, memory, processors, computer, held, covered, onOpen, pinned }: {
  kind: RestKind;
  scale: number;
  memory: MemoryRoom | null;
  processors: ProcessorRoom | null;
  computer: ComputerSize;
  held: boolean;
  covered: { key: string; label: string }[];
  onOpen: (key: string) => void;
  pinned: boolean;
}) {
  const place = useContext(Place);
  const cpu = kind === "cpu";
  const capacity = cpu ? processors?.total ?? computer.cpu : memory?.totalBytes ?? computer.memoryBytes;
  const label = cpu ? processorsLabel : memoryLabel;
  const by = cpu ? processorsLabel(processorOverBy(scale, capacity)) : memoryOverBy(scale, capacity);
  const counts = cpu
    ? !processors ? "The running runs’ asks" : round2(processors.other) > 0 ? "Runs’ live CPU use and other apps" : "Runs’ live CPU use"
    : memoryOverCounts(memory, held).subject;
  const verb = cpu ? (counts === "Runs’ live CPU use" ? "reaches" : "reach") : memoryOverCounts(memory, held).verb;
  const head = useRef<HTMLDivElement>(null);
  const focusInList = useRef(false);
  // A reading that uncovers the block whose action has focus removes that button, and focus would fall to the page. It
  // stays in these details instead: on the next action, or on the box itself when none is left.
  useLayoutEffect(() => {
    const tip = head.current?.parentElement;
    if (!focusInList.current || !tip || (tip.ownerDocument.activeElement && tip.ownerDocument.activeElement !== tip.ownerDocument.body)) return;
    const next = tip.querySelector<HTMLElement>(".hrq-over-list button");
    focusInList.current = next !== null;
    if (!next) tip.tabIndex = -1;
    (next ?? tip).focus({ preventScroll: true });
  });
  return (
    <>
      <div className="hrq-tip-h" ref={head}>
        <span className="hrq-key">Past {place}</span>
      </div>
      <p className="hrq-tip-tt">{by} more than its {label(capacity)}</p>
      <p className="hrq-tip-nt">
        {counts} {verb} {label(scale)}.{!cpu && memory ? ` Physical memory in use is lower: ${memoryLabel(memory.totalBytes - memory.ramUnusedBytes)} of ${memoryLabel(capacity)}.` : ""} The outline ends at {place}’s {label(capacity)}, and what is past it hangs outside, drawn to the same scale.
      </p>
      {covered.length > 0 && (pinned ? (
        <div
          className="hrq-over-list"
          role="group"
          aria-label="Covered blocks"
          onFocus={() => { focusInList.current = true; }}
          // A removed button leaves no related target, so only a move to somewhere else ends the claim on focus.
          onBlur={(event) => { if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) focusInList.current = false; }}
        >
          <p className="hrq-tip-nt">The end covers {covered.length === 1 ? "this block" : `these ${covered.length} blocks`}:</p>
          {covered.map((item) => (
            <Button key={item.key} size="sm" variant="secondary" data-covered-key={item.key} onClick={() => onOpen(item.key)}>{item.label}</Button>
          ))}
        </div>
      ) : (
        <p className="hrq-tip-nt">It covers {covered.length === 1 ? "a block" : `${covered.length} blocks`}; keep this open to open {covered.length === 1 ? "it" : "them"}.</p>
      ))}
      {!pinned && <p className="hrq-tip-nt">Click to keep this open.</p>}
    </>
  );
}

/** What the free hover says of the hollow ends: all of them counted, only part of them, or none while other apps use them. */
function hollowInFree(room: ProcessorRoom | null): string {
  if (!room || room.hollow <= 0) return "";
  if (room.hollowFree >= room.hollow) return ` and the hollow ends inside them, where ${round2(room.hollowFree)} asked for are idle`;
  return room.hollowFree > 0
    ? ` and part of the hollow ends inside them: ${round2(room.hollowFree)} of the ${round2(room.hollow)} asked for are idle and free now`
    : `. None of the ${round2(room.hollow)} in the hollow ends is free now`;
}

type RoomKind = "memoryOther" | "memoryFree" | "cpuOther" | "cpuFree" | "memoryReserved" | "cpuReserved";

/** What the striped other-apps block and the free gap of the processors or memory bar stand for, in words. */
function RoomDetails({ kind, memory, processors, pinned }: {
  kind: RoomKind;
  memory: MemoryRoom | null;
  processors: ProcessorRoom | null;
  pinned: boolean;
}) {
  const place = useContext(Place);
  const other = kind === "memoryOther" || kind === "cpuOther";
  const reserved = kind === "memoryReserved" || kind === "cpuReserved";
  const cpu = kind === "cpuOther" || kind === "cpuFree" || kind === "cpuReserved";
  const amount = cpu
    ? processors && `${round2(other ? processors.other : reserved ? processors.reserve : processors.free)} of ${place}’s ${processorsLabel(processors.total)}`
    : memory && `${memoryLabel(other ? memory.otherBytes : reserved ? memory.reserveBytes : memory.freeBytes)} of ${place}’s ${memoryLabel(memory.totalBytes)}`;
  // A reading may go missing while its box is open, and then the bar has drawn the fallback.
  if (!amount) return null;
  return (
    <>
      <div className="hrq-tip-h">
        <span className="hrq-key">{other ? "Other apps" : reserved ? "Reserved" : "Free"}</span>
      </div>
      <p className="hrq-tip-tt">{amount}</p>
      <p className="hrq-tip-nt">
        {reserved
          ? cpu
            ? "What Infinitary keeps back from heavy runs: a fifth of the idle processors, since it gives runs four fifths. It is counted from this panel’s copy of that share, drawn at most as wide as the gap after the blocks, and taken out of free."
            : "What Infinitary keeps back from heavy runs: the greater of 512 MB or a tenth of memory. It is counted from this panel’s copy of that share and taken out of free."
          : other
            ? `${cpu ? "Processors" : "Memory"} in use on ${place} beyond what the running heavy runs use.`
            : cpu
              ? `Idle processors: the gap after the blocks${hollowInFree(processors)}. Infinitary counts processors from use, so it counts ${processors && processors.hollow > processors.hollowFree ? "the idle ones" : "these"} as free.${processors && processors.reserve > 0 ? " The reserve is already taken out." : ""} It also checks memory and the line’s order, so a waiting run may still wait.`
              : `What is left after what the running runs hold, other apps and what Infinitary keeps back. A run holds its request, or its use when larger, or only its use once its program ended.${memory && gbValue(memory.heldUnusedBytes) > 0 ? ` Running runs hold ${memoryLabel(memory.heldUnusedBytes)} more than they use right now, so ${memoryLabel(memory.ramUnusedBytes)} is unused on ${place} even when less is free for new runs.` : ""} Infinitary also checks processors and starts runs in line order, so a waiting run may still wait.`}
      </p>
      {!pinned && <p className="hrq-tip-nt">Click to keep this open.</p>}
    </>
  );
}

function SectionHeading({ name, count, order, action, closes }: { name: string; count: number; order?: string; action?: ReactNode; closes?: boolean }) {
  return (
    <div className={closes ? "hrq-sec-head hrq-sec-closes" : "hrq-sec-head"}>
      <MicroLabel count={count}>{name}</MicroLabel>
      {order && <span className="hrq-sec-order">· {order}</span>}
      {action}
    </div>
  );
}

export function mapRunKeys(runs: Run[]) {
  const keysByRun = new Map<Run, string>();
  const runsByKey = new Map<string, Run>();
  const anonCounts = new Map<string, number>();
  for (const run of runs) {
    let key: string;
    if (run.id) {
      key = `run:${run.id}`;
    } else {
      const sig = `${run.taskId}\0${run.state}\0${run.joined}`;
      const occ = anonCounts.get(sig) ?? 0;
      anonCounts.set(sig, occ + 1);
      key = `anon:${sig}:${occ}`;
    }
    keysByRun.set(run, key);
    runsByKey.set(key, run);
  }
  return { keysByRun, runsByKey };
}

/**
 * The first element in `area` drawn for `key`, compared exactly: an ID-less run's key holds NUL separators, which no
 * selector can match because CSS.escape turns them into U+FFFD.
 */
function drawnFor(area: HTMLElement | null, key: string): HTMLElement | undefined {
  return [...(area?.querySelectorAll<HTMLElement>("[data-block-key]") ?? [])].find((el) => el.dataset.blockKey === key);
}

export function useRunPopover({ rail, menuOpen = false, rootRef, areaRef, validKey, deps }: {
  rail: boolean;
  menuOpen?: boolean;
  rootRef: RefObject<HTMLDivElement | null>;
  areaRef: RefObject<HTMLDivElement | null>;
  validKey: (key: string | null) => string | null;
  deps: unknown[];
}) {
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [pinKey, setPinKey] = useState<string | null>(null);
  const anchorEl = useRef<HTMLElement | null>(null);
  const suppressFocusEl = useRef<HTMLElement | null>(null);
  // The box a block was opened from when that block lies under it (see openKey); Escape returns focus there and the details sit by it.
  const openedFrom = useRef<HTMLElement | null>(null);
  // Set when a button inside the details opens another block's, so its own removal does not drop keyboard focus.
  const focusDetails = useRef(false);
  const tipRef = useRef<HTMLDivElement>(null);
  // Where focus last sat inside the open details, and the covered block its action stood for. A reading that takes the
  // details' block away unmounts the whole box with that action in it; focus is then given back inside the same bar.
  const focusIn = useRef<{ bar: Element | null; key: string | null } | null>(null);
  // Where a pinned box sat before its content grew (Skip wait), so it grows the card from there.
  // It lasts as long as the pin: new samples redraw the box at each check interval and must not move it.
  const pinnedTop = useRef<{ key: string; top: number } | null>(null);

  const validPin = menuOpen ? null : validKey(pinKey);
  const validHover = menuOpen ? null : validKey(hoverKey);
  const activeKey = validPin ?? validHover;
  const pinned = validPin !== null;

  useEffect(() => {
    if (menuOpen) {
      setPinKey(null);
      setHoverKey(null);
      return;
    }
    if (pinKey && !validPin) setPinKey(null);
    if (hoverKey && !validHover) setHoverKey(null);
  }, [menuOpen, pinKey, validPin, hoverKey, validHover]);

  useEffect(() => {
    if (!activeKey) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      const wasPinned = pinned;
      focusIn.current = null;
      const opener = openedFrom.current?.isConnected ? openedFrom.current : anchorEl.current;
      // A reading can cover the block the details opened from, which then leaves the tab order; the end that covers it takes the focus.
      const anchor = opener?.getAttribute("aria-hidden") === "true"
        ? opener.closest(".hrq-bar")?.querySelector<HTMLElement>(".hrq-over") ?? opener
        : opener;
      openedFrom.current = null;
      setPinKey(null);
      setHoverKey(null);
      if (wasPinned && anchor?.isConnected) {
        suppressFocusEl.current = anchor;
        anchor.focus();
        requestAnimationFrame(() => {
          if (suppressFocusEl.current === anchor) suppressFocusEl.current = null;
        });
      }
    };
    const onDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (tipRef.current?.contains(target) || target?.closest?.("[data-block-key]")) return;
      setPinKey(null);
      setHoverKey(null);
    };
    // External header buttons live outside the iframe, so clicking one blurs the window.
    const onBlur = () => {
      setPinKey(null);
      setHoverKey(null);
    };
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    if (pinned) document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
      if (pinned) document.removeEventListener("pointerdown", onDown);
    };
  }, [activeKey, pinned]);

  useEffect(() => {
    const onIn = (event: Event) => {
      const target = event.target as HTMLElement | null;
      focusIn.current = target && tipRef.current?.contains(target)
        ? { bar: (openedFrom.current ?? anchorEl.current)?.closest(".hrq-bar") ?? null, key: target.dataset.coveredKey ?? null }
        : null;
    };
    // Leaving by pointer or window ends the claim, so closing the details by clicking away never pulls focus back.
    const forget = () => { focusIn.current = null; };
    document.addEventListener("focusin", onIn);
    document.addEventListener("pointerdown", forget, true);
    window.addEventListener("blur", forget);
    return () => {
      document.removeEventListener("focusin", onIn);
      document.removeEventListener("pointerdown", forget, true);
      window.removeEventListener("blur", forget);
    };
  }, []);

  // A reading can take the end away with its details while an action in them has focus; the revealed block, or the bar's first
  // visible block, takes the focus.
  useLayoutEffect(() => {
    const lost = focusIn.current;
    const doc = areaRef.current?.ownerDocument;
    if (!lost || tipRef.current || !doc) return;
    focusIn.current = null;
    if (doc.activeElement && doc.activeElement !== doc.body) return;
    const blocks = [...(lost.bar?.isConnected ? lost.bar : areaRef.current!).querySelectorAll<HTMLElement>("button[data-block-key]")]
      .filter((block) => block.getAttribute("aria-hidden") !== "true");
    (blocks.find((block) => block.dataset.blockKey === lost.key) ?? blocks[0])?.focus({ preventScroll: true });
  });

  // After every redraw, whatever changed: details whose block, row or remainder is no longer drawn - hidden by a display
  // choice, ended or gone - close with it instead of staying where it was.
  useLayoutEffect(() => {
    if (!activeKey) return;
    const anchor = anchorEl.current;
    if (anchor?.dataset.blockKey === activeKey && areaRef.current?.contains(anchor) && !anchor.closest("[data-cut]")) return;
    // Admission can keep the run key but replace the waiting button with a running button.
    const again = drawnFor(openedFrom.current?.parentElement ?? areaRef.current, activeKey);
    // A row the short list cut is not on screen, so its details have nothing to sit by.
    anchorEl.current = again && !again.closest("[data-cut]") ? again : null;
    if (!anchorEl.current) {
      setPinKey(null);
      setHoverKey(null);
    }
  });

  // The button that opened these details is gone with the box it was in, so focus moves into the new details, where Tab goes on
  // to their own buttons.
  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!focusDetails.current || !pinned || !tip) return;
    focusDetails.current = false;
    tip.tabIndex = -1;
    tip.focus({ preventScroll: true });
  });

  // Position the floating details box inside the panel/card bounds; detailsSpot says why the full list's card never grows on hover.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const tip = tipRef.current;
    if (!pinned || pinnedTop.current?.key !== activeKey) pinnedTop.current = null;
    if (!activeKey || !root || !tip) return;
    const fit = () => {
      const trigger = anchorEl.current;
      if (!trigger?.isConnected || trigger.dataset.blockKey !== activeKey) return;
      root.style.minHeight = "";
      tip.style.maxHeight = "";
      tip.style.overflow = "";
      const rootRect = root.getBoundingClientRect();
      const at = trigger.getBoundingClientRect();
      const tipWidth = Math.min(rail ? RAIL_TIP_WIDTH : WIDE_TIP_WIDTH, Math.max(200, rootRect.width - 8));
      tip.style.width = `${tipWidth}px`;
      const left = Math.max(0, Math.min(at.left - rootRect.left + Math.min(at.width / 2, 40) - 20, rootRect.width - tipWidth));
      const height = rootRect.height;
      const spot = detailsSpot({
        rail,
        pinned,
        height,
        tipHeight: tip.offsetHeight,
        blockTop: at.top - rootRect.top,
        blockBottom: at.bottom - rootRect.top,
        pinnedTop: pinnedTop.current?.top ?? null,
      });
      if (pinned && spot.minHeight === null && !spot.cap) pinnedTop.current = { key: activeKey, top: spot.top };
      // The box is placed in its own positioned parent, which may start below the root's top.
      const parentRect = (tip.offsetParent ?? root).getBoundingClientRect();
      tip.style.left = `${left - (parentRect.left - rootRect.left)}px`;
      tip.style.top = `${spot.top - (parentRect.top - rootRect.top)}px`;
      if (spot.cap) {
        tip.style.maxHeight = `${height}px`;
        tip.style.overflow = "hidden";
      }
      if (spot.minHeight !== null) root.style.minHeight = `${spot.minHeight}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(tip);
    observer.observe(root);
    return () => {
      observer.disconnect();
      root.style.minHeight = "";
    };
  }, [activeKey, pinned, rail, rootRef, areaRef, ...deps]);

  const interaction = useRef({ pinned, menuOpen });
  useLayoutEffect(() => {
    interaction.current = { pinned, menuOpen };
  }, [pinned, menuOpen]);

  // Waiting rows can keep their handlers across a sample or a pin on another row.
  const blockHandlers = useCallback((blockKey: string) => ({
    "data-block-key": blockKey,
    onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => {
      // A click gives the pointer's place in whole pixels and the events after it need not.
      if (held.current && Math.abs(event.clientX - held.current.x) < 1 && Math.abs(event.clientY - held.current.y) < 1) return;
      held.current = null;
      if (interaction.current.pinned || interaction.current.menuOpen) return;
      anchorEl.current = event.currentTarget;
      setHoverKey(blockKey);
    },
    onPointerLeave: () => {
      if (interaction.current.pinned) return;
      setHoverKey((current) => (current === blockKey ? null : current));
    },
    onFocus: (event: FocusEvent<HTMLElement>) => {
      if (suppressFocusEl.current === event.currentTarget) {
        suppressFocusEl.current = null;
        return;
      }
      if (interaction.current.pinned || interaction.current.menuOpen) return;
      anchorEl.current = event.currentTarget;
      setHoverKey(blockKey);
    },
    onBlur: () => {
      if (interaction.current.pinned) return;
      setHoverKey((current) => (current === blockKey ? null : current));
    },
    onClick: (event: ReactPointerEvent<HTMLButtonElement> | React.MouseEvent<HTMLButtonElement>) => {
      if (interaction.current.menuOpen) return;
      anchorEl.current = event.currentTarget;
      openedFrom.current = null;
      setHoverKey(null);
      setPinKey((current) => (current === blockKey ? null : blockKey));
    },
  }), []);

  // A row that closes with details open on one of its runs, from the keyboard, redraws only itself, so it closes them.
  const dismiss = useCallback(() => {
    openedFrom.current = null;
    setPinKey(null);
    setHoverKey(null);
  }, []);

  /** Keeps a row that moves under the pointer, where it was clicked, from opening its details before the pointer moves. */
  const held = useRef<{ x: number; y: number } | null>(null);
  const holdHover = useCallback((click: { clientX: number; clientY: number }) => {
    held.current = { x: click.clientX, y: click.clientY };
  }, []);

  /** Focus without the details that focusing a row opens. */
  const focusQuietly = useCallback((row: HTMLElement) => {
    suppressFocusEl.current = row;
    row.focus();
    suppressFocusEl.current = null;
  }, []);

  // Pins the details of a block that another box lies over, from that box: the redraw anchors them to the block in the
  // box's own bar, and Escape returns focus to the box, since the block itself is out of the tab order.
  const openKey = useCallback((key: string, from: HTMLElement | null) => {
    anchorEl.current = null;
    openedFrom.current = from;
    focusDetails.current = true;
    setHoverKey(null);
    setPinKey(key);
  }, []);

  return { activeKey, pinned, tipRef, blockHandlers, dismiss, openKey, focusQuietly, holdHover };
}

/** The list drawn before while it holds the same items, so that what depends on it alone stands. */
function useSameItems<T>(items: T[]): T[] {
  const drawn = useRef(items);
  if (items !== drawn.current && (items.length !== drawn.current.length || items.some((item, index) => item !== drawn.current[index]))) {
    drawn.current = items;
  }
  return drawn.current;
}

const WAIT_CHAR_SHRINK_PX = 12;
const WAIT_FIT_MARGIN_PX = 28;

// Each quantity is a span of its own so narrow text never splits a number from its unit.
const waitQuantities = (list: string[], joiner = " and ") =>
  list.map((quantity, index) => <Fragment key={index}>{index > 0 && joiner}<span>{quantity}</span></Fragment>);

// Mounted beside the Waiting heading so view switches and Waiting-runs toggles create a fresh element and re-measure it.
function WaitLine({ lacks, layered }: { lacks: QueueWait; layered: boolean }) {
  const lineRef = useRef<HTMLParagraphElement>(null);
  const copy = queueWaitLines(lacks);
  const kind = copy.both ? "both" : lacks.needs[0].endsWith("GB") ? "ram" : "cpu";
  const fullLen = copy.fullText.length;
  const shortLen = copy.both
    ? `Needs ${copy.shortNeeds.join(", ")} (${copy.shortFree.join(", ")} free)`.length
    : `Next run needs ${copy.shortNeeds[0]}, ${copy.shortFree[0]} free`.length;
  const stateRef = useRef<{
    room: number;
    kind: string;
    fullLen: number;
    shortLen: number;
    fullWidth: number;
    shortWidth: number;
  } | null>(null);
  const latestRef = useRef({ fullText: copy.fullText, kind, fullLen, shortLen });
  latestRef.current = { fullText: copy.fullText, kind, fullLen, shortLen };

  const fit = useCallback((force: boolean) => {
    const line = lineRef.current;
    if (!line) return;
    const room = line.clientWidth;
    if (room <= 0) return;
    const { fullText, kind: nextKind, fullLen: nextFullLen, shortLen: nextShortLen } = latestRef.current;
    const prev = force ? null : stateRef.current;
    const current = line.dataset.fit;
    const sameBoxAndKind = prev !== null && prev.room === room && prev.kind === nextKind;
    // Skip flipping dataset.fit (which forces extra layouts per tick) only when the previously measured wider tier still
    // clears room after subtracting an upper bound on how much shorter text could have shrunk it.
    const fullStillOver = sameBoxAndKind
      && prev.fullWidth - Math.max(0, prev.fullLen - nextFullLen) * WAIT_CHAR_SHRINK_PX - WAIT_FIT_MARGIN_PX > room;

    if (current === "tight" && fullStillOver) {
      const shortStillOver = prev.shortWidth - Math.max(0, prev.shortLen - nextShortLen) * WAIT_CHAR_SHRINK_PX - WAIT_FIT_MARGIN_PX > room;
      if (shortStillOver) {
        if (line.title !== fullText) line.title = fullText;
        return;
      }
    }
    if (current === "short" && fullStillOver) {
      const shortWidth = line.scrollWidth;
      if (shortWidth <= room + 0.5) {
        if (line.title !== fullText) line.title = fullText;
        stateRef.current = { ...prev, shortLen: nextShortLen, shortWidth };
        return;
      }
      line.dataset.fit = "tight";
      if (line.title !== fullText) line.title = fullText;
      stateRef.current = { ...prev, shortLen: nextShortLen, shortWidth };
      return;
    }

    if (current) delete line.dataset.fit;
    const fullWidth = line.scrollWidth;
    if (fullWidth <= room + 0.5) {
      stateRef.current = { room, kind: nextKind, fullLen: nextFullLen, shortLen: nextShortLen, fullWidth, shortWidth: 0 };
      if (line.hasAttribute("title")) line.removeAttribute("title");
      return;
    }
    line.dataset.fit = "short";
    const shortWidth = line.scrollWidth;
    stateRef.current = { room, kind: nextKind, fullLen: nextFullLen, shortLen: nextShortLen, fullWidth, shortWidth };
    if (line.title !== fullText) line.title = fullText;
    if (shortWidth <= room + 0.5) return;
    line.dataset.fit = "tight";
  }, []);

  useLayoutEffect(() => {
    fit(false);
  }, [fit, copy.fullText]);

  useEffect(() => {
    const line = lineRef.current;
    if (!line) return;
    let active = true;
    const observer = new ResizeObserver(() => {
      if (!active || line.clientWidth === stateRef.current?.room) return;
      fit(true);
    });
    observer.observe(line);
    const fonts = line.ownerDocument.fonts;
    if (fonts && fonts.status !== "loaded") {
      void fonts.ready.then(() => {
        if (active) fit(true);
      });
    }
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [fit]);

  return (
    <p ref={lineRef} className={`hrq-queue-wait${layered ? " is-layered" : ""}`}>
      <span className="hrq-qw-full">
        Next run needs <b>{waitQuantities(lacks.needs)}</b>, <em>{waitQuantities(lacks.free)}</em> {lacks.verb} free for runs
      </span>
      <span className="hrq-qw-short">
        {copy.both
          ? <>Needs <b>{waitQuantities(copy.shortNeeds, ", ")}</b> (<em>{waitQuantities(copy.shortFree, ", ")}</em> free)</>
          : <>Next run needs <b>{waitQuantities(copy.shortNeeds, ", ")}</b>, <em>{waitQuantities(copy.shortFree, ", ")}</em> free</>}
      </span>
      <span className="hrq-qw-tight">
        {copy.both
          ? <>Needs <b>{waitQuantities(copy.shortNeeds, ", ")}</b> (<em>{waitQuantities(copy.tightFree, ", ")}</em> free)</>
          : <>Needs <b>{waitQuantities(copy.shortNeeds, ", ")}</b>, <em>{waitQuantities(copy.shortFree, ", ")}</em> free</>}
      </span>
    </p>
  );
}

export function BlockView({ mode, rail, runs, tasks, now, readAt, reads, point, display, liveUsage, supported, computer: parentComputer, computerActive, computerLabel, resourceSync, asks, askHost, menuOpen = false, rootRef, layeredTotals, shown = false, finished = null, onShowAllFinished, focus = NO_FOCUS, focusBox = null, paceMs = DEFAULT_PACE_MS, trendPaceMs = paceMs, trendGapMs, totals = true, incomplete = false, old = false, waitingExpanded = false, onExpandWaiting = () => {}, runTextShown = false }: {
  mode: BlockMode;
  rail: boolean;
  runs: Run[];
  tasks: Map<string, TaskInfo>;
  now: number;
  readAt: number;
  reads: PanelProps["reads"];
  point: PanelProps["point"];
  display: SurfaceDisplaySetting;
  liveUsage: LiveUsage | null;
  supported: boolean;
  computer?: ComputerResources | null;
  computerActive?: boolean;
  computerLabel?: string;
  resourceSync?: ResourceSync;
  asks: Map<string, Target>;
  askHost: Host;
  menuOpen?: boolean;
  rootRef: RefObject<HTMLDivElement | null>;
  layeredTotals?: boolean;
  /** Whether the surface is on or near the screen, so a long waiting list may hold its drawing layer. */
  shown?: boolean;
  /** Only the visible local queue can request process text. */
  runTextShown?: boolean;
  /** The Finished section this surface draws; null while its option is off or nothing ended in the hour. */
  finished?: FinishedView | null;
  onShowAllFinished?: () => void;
  /** Which runs to dim and which task to edge; only classes, never what a row or bar shows or how long it is. */
  focus?: Focus;
  /** The box above Running, drawn by the surface because it owns Show all. */
  focusBox?: ReactNode;
  paceMs?: number;
  /** How often the runs' readings come, and the longest gap between two, where another computer sets both. */
  trendPaceMs?: number;
  trendGapMs?: number;
  /** False where the surface draws the rail's total bars itself. */
  totals?: boolean;
  /** Whether runs may be missing, so a section without any must not say that there are none. */
  incomplete?: boolean;
  /** Whether the queue may have changed since it was read, so its order is the one it had then. */
  old?: boolean;
  /** Whether the rail, which lists only the waiting rows that fit, was asked for the rest. */
  waitingExpanded?: boolean;
  onExpandWaiting?: (expanded: boolean) => void;
}) {
  const place = useContext(Place);
  const parts = useMemo(() => sections(runs), [runs]);
  const live = useSameItems(parts.live);
  const ended = useSameItems(parts.ended);
  const { waiting, unknown } = useMemo(() => startOrder(runs, (taskId) => tasks.get(taskId)?.priority), [runs, tasks]);
  const order = waitingOrder({ count: waiting.length, unknown, old, incomplete });
  // Tiles and the Timeline draw each run's own shape, so only Zen and the Room map give a task one row.
  const grouped = display.oneRowPerTask && (mode === "zen" || mode === "room");
  const taskRows = useMemo(() => grouped ? byTask(waiting) : [], [grouped, waiting]);
  const placeOf = useMemo(() => new Map(waiting.map((run, place) => [run, place])), [waiting]);
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const toggleRuns = useCallback((taskId: string) => setOpened((prior) => {
    const next = new Set(prior);
    if (!next.delete(taskId)) next.add(taskId);
    return next;
  }), []);
  const areaRef = useRef<HTMLDivElement>(null);
  const waitList = useRef<HTMLDivElement>(null);
  const waitLink = useRef<HTMLButtonElement>(null);
  const focusRow = useRef<(row: HTMLElement) => void>(() => {});
  const onScreen = (taskId: string) => focusClass(focus, taskId) === "hrq-edge";
  const openRow = !rail ? -1 : grouped ? taskRows.findIndex((row) => onScreen(row.taskId)) : waiting.findIndex((run) => onScreen(run.taskId));
  const [picking, setPicking] = useState(false);
  const pickButton = useRef<HTMLButtonElement>(null);
  const returnToPick = useRef(false);
  const canPick = !rail && display.groupAsk && asks.size > 0;
  const pickingNow = canPick && picking;
  useEffect(() => { if (!canPick) setPicking(false); }, [canPick]);
  useLayoutEffect(() => {
    if (!pickingNow && returnToPick.current) {
      returnToPick.current = false;
      pickButton.current?.focus();
    }
  }, [pickingNow]);
  const stopPicking = () => { returnToPick.current = true; setPicking(false); };
  const pickingView = pickingNow ? <GroupAsk runs={runs} tasks={tasks} host={askHost} incomplete={incomplete} onClose={stopPicking} /> : null;
  const finishedByKey = useMemo(
    () => new Map(shownFinished(finished, !rail).map((run) => [finishedKey(run), run])),
    [finished, rail],
  );
  const running = useMemo(() => display.showEnded ? [...live, ...ended] : live, [display.showEnded, live, ended]);
  const runningTasks = useSameItems(running.map((run) => tasks.get(run.taskId)));
  const { keysByRun, runsByKey } = useMemo(() => mapRunKeys(runs), [runs]);
  const runningKeys = useSameItems(running.map((run) => keysByRun.get(run)!));
  // The block keys each bar's over end hides, measured from the painted bar (see the fit below); a bar's ends are keyed by `rest:cpuOver` or `rest:memoryOver`.
  const [coveredBy, setCoveredBy] = useState<Record<string, string[]>>({});

  const usageByRun = liveUsage?.runs ?? {};
  const historyByRun = liveUsage?.history ?? {};
  const nowAt = liveUsage?.at ?? readAt;

  // Only Room map draws the rest of this computer; whether it is drawn now is checked after each redraw.
  const validKey = (key: string | null) => {
    if (!key) return null;
    if (REST_KEYS.has(key)) {
      return mode === "room" ? key : null;
    }
    if (key.startsWith("done:")) return finishedByKey.has(key) ? key : null;
    return runsByKey.has(key) ? key : null;
  };

  const { activeKey, pinned, tipRef, blockHandlers, dismiss, openKey, focusQuietly, holdHover } = useRunPopover({
    rail,
    menuOpen,
    rootRef,
    areaRef,
    validKey,
    deps: [mode, runs, tasks, display, supported, now, readAt, parentComputer?.cpu, parentComputer?.memoryBytes, finished],
  });
  focusRow.current = focusQuietly;

  // The enclosing surface passes its paced home computer reading while active; subscribe here only when rendered standalone without one.
  const hasParentComputer = computerActive ?? (mode === "room" || (display.showTotalBars && display.totalScope === "computer"));
  const ownComputer = useComputerResources(reads, !hasParentComputer && activeKey !== null, paceMs, resourceSync);
  const computer = hasParentComputer ? (parentComputer ?? null) : ownComputer;

  const displayRun = activeKey && !activeKey.startsWith("rest:") ? runsByKey.get(activeKey) : undefined;
  const displayFinished = activeKey ? finishedByKey.get(activeKey) : undefined;
  const inlineRunText = mode === "zen" || mode === "room";
  const mayReadText = runTextShown && inlineRunText && (display.showCommand === "rows" || display.showPurpose === "rows");
  const { rowText, detailText } = useRunText({
    area: areaRef, shown: runTextShown, commandMode: display.showCommand, purposeMode: display.showPurpose,
    surface: rail ? "rail" : "list", invoke: askHost.invoke, runs: runsByKey,
    inline: inlineRunText, active: displayRun, pinned,
  });
  const rowTextFor = (run: Run) => run.exitedAt === undefined && rowText.size ? rowText.get(runTextKey(run)) : undefined;
  const detailTextFor = (run: Run) => run.exitedAt === undefined && detailText.size ? detailText.get(runTextKey(run)) : undefined;
  const shortList = useShortList({
    area: areaRef, list: waitList, link: waitLink, active: rail, expanded: waitingExpanded, onExpand: onExpandWaiting, open: openRow, from: [waiting, display, rowText], focusRow,
  });
  const openRun = waitingExpanded || openRow < 0 ? undefined : grouped ? taskRows[openRow].runs[0] : waiting[openRow];
  const openPlace = openRun && placeInLine(order.known ? placeOf.get(openRun) : undefined);
  // Given only once the fit has moved the row; a taller row then moves the panel's foot, which fits it again.
  const placeFor = (run: Run) => shortList.moved && run === openRun ? openPlace : undefined;
  const fewer = waitingExpanded && shortList.hidden > 0;
  const rowCount = grouped ? taskRows.length : waiting.length;
  // Kept in the page while it may be wanted, and cut with the rows when it is not: its height is part of the fit.
  const shortLink = rail && rowCount > 1 ? (
    <button ref={waitLink} type="button" className="hrq-more hrq-wait-more" aria-expanded={waitingExpanded}
      onClick={(event) => { holdHover(event); (waitingExpanded ? shortList.collapse : shortList.expand)(); }}>
      {waitingExpanded ? SHOW_FEWER : showMore(Math.max(1, shortList.hidden), grouped ? "task" : "run")}
    </button>
  ) : null;

  // After Waiting in every view, so a new reading redraws it only when the finished runs, tasks or highlight change.
  const finishedSection = useMemo(() => finished && (
    <FinishedSection
      view={finished}
      tasks={tasks}
      wide={!rail}
      showNames={display.showNames}
      activeKey={activeKey}
      blockHandlers={blockHandlers}
      dismiss={dismiss}
      onShowAll={onShowAllFinished}
      focus={focus}
    />
  ), [finished, tasks, rail, display.showNames, activeKey, blockHandlers, dismiss, onShowAllFinished, focus]);
  const layeredWaits = layersWaiting(display, waiting.length, shown);
  const waitingKey = displayRun?.state === "waiting" ? activeKey : null;
  // The bars and the running rows light nothing for a waiting run, so the pointer moving down the line leaves them be.
  const barKey = waitingKey ? null : activeKey;
  const cpu = computer?.cpu ?? null;
  const memory = computer?.memoryBytes ?? null;
  const cpuAsks = useMemo(() => barSegments(running, "cpu", cpu), [running, cpu]);
  // As the memory bar, the processors bar draws each run's ask, or its use when larger, once every reading is here, and
  // counts the idle part of an ask as free only as far as the computer is idle. When asks plus other apps exceed capacity,
  // trim only excess hollow idle ends so the bar stays at capacity on one line; scale past capacity (the outline then ends
  // at capacity and the over end hangs outside it) only when live use plus other apps exceed capacity at two-decimal display precision.
  const cpuRoom = useMemo(() => processorRoom(running, usageByRun, computer), [running, liveUsage, computer]);
  const cpuTrim = useMemo(
    () => (cpuRoom ? trimProcessorBlocks(running, usageByRun, cpuRoom) : null),
    [running, liveUsage, cpuRoom],
  );
  const cpuRunning = useMemo(() => {
    if (!cpuRoom || !cpuTrim) {
      const overScale = cpuAsks.overflows && processorOverCapacity(cpuAsks.totalAsked, cpu);
      if (!overScale) return { ...cpuAsks, overflows: false, capFraction: null as number | null };
      const capFraction = cpu !== null && cpuAsks.totalAsked > 0 ? outlineShare(cpuAsks.totalAsked, cpu) : null;
      return {
        ...cpuAsks,
        scale: cpuAsks.totalAsked,
        segments: cpuAsks.segments.map((seg) => ({ ...seg, fraction: cpuAsks.totalAsked > 0 ? seg.asked / cpuAsks.totalAsked : 0 })),
        capFraction,
      };
    }
    const overScale = cpuTrim.overScale && processorOverCapacity(cpuTrim.scale, cpuRoom.total);
    const scale = overScale ? cpuTrim.scale : cpuRoom.total;
    const sizeByRun = new Map(running.map((run, index) => [run, cpuTrim.sizes[index]]));
    const layout = barSegments(running, "cpu", scale, (run) => sizeByRun.get(run) ?? processorBlock(run, run.id ? usageByRun[run.id] : undefined));
    return {
      ...layout,
      overflows: overScale,
      capFraction: overScale && scale > 0 ? outlineShare(scale, cpuRoom.total) : null,
    };
  }, [running, cpu, cpuRoom, cpuTrim, cpuAsks, liveUsage]);
  // What the bar and the waiting details draw is the runs this surface shows as running: a hidden ended run's memory
  // then counts among other apps, as the bar has no block to show it as.
  const room = useMemo(() => memoryRoom(running, usageByRun, computer), [running, liveUsage, computer]);
  // Whether the bar counts what some run holds rather than what it asked (see holdsOffAsk).
  const memHeld = useMemo(() => holdsOffAsk(running, usageByRun), [running, liveUsage]);
  const memRunning = useMemo(() => {
    if (!room) {
      const layout = barSegments(running, "memoryBytes", memory);
      const overScale = layout.overflows && (memory === null || gbValue(layout.totalAsked) > gbValue(memory));
      if (!overScale) return { ...layout, overflows: false, capFraction: null as number | null };
      return {
        ...layout,
        scale: layout.totalAsked,
        segments: layout.segments.map((seg) => ({ ...seg, fraction: layout.totalAsked > 0 ? seg.asked / layout.totalAsked : 0 })),
        capFraction: memory && layout.totalAsked > 0 ? outlineShare(layout.totalAsked, memory) : null,
      };
    }
    // A run that resides in more than it asked for takes that much room, so its block grows and the bar still adds up.
    const layout = barSegments(running, "memoryBytes", memory, (run) => footprintBytes(run, run.id ? usageByRun[run.id] : undefined));
    const overScale = gbValue(layout.totalAsked + room.otherBytes) > gbValue(room.totalBytes);
    const scale = overScale ? layout.totalAsked + room.otherBytes : room.totalBytes;
    return {
      ...layout,
      scale,
      overflows: overScale,
      segments: layout.segments.map((seg) => ({ ...seg, fraction: scale > 0 ? seg.asked / scale : 0 })),
      capFraction: overScale && scale > 0 ? outlineShare(scale, room.totalBytes) : null,
    };
  }, [running, memory, room, liveUsage]);
  const hasCpuRest = mode === "room" && running.length > 0 && !cpuRoom && cpuRunning.scaledToCapacity && cpuRunning.totalAsked < cpuRunning.scale;
  const hasMemRest = mode === "room" && running.length > 0 && !room && memRunning.scaledToCapacity && memRunning.totalAsked < memRunning.scale;

  // Both Room map bars always stay on one line; a block's label gives up its padding before it hides, and the other-apps
  // block shortens "other apps" to "other" first.
  useLayoutEffect(() => {
    const area = areaRef.current;
    if (!area || mode !== "room") return;
    const fitBars = () => {
      // The end hides every block with less than COVERED_VISIBLE_PX of itself before the end's painted edge, so the flex gaps
      // and the end's 6 px floor count.
      const covered: Record<string, string[]> = {};
      const focused = area.ownerDocument.activeElement;
      area.querySelectorAll<HTMLElement>(".hrq-bar").forEach((bar) => {
        const over = bar.querySelector<HTMLElement>(".hrq-over");
        if (over?.dataset.blockKey) {
          const from = over.getBoundingClientRect().left;
          const hidden = [...bar.querySelectorAll<HTMLElement>(".hrq-seg[data-block-key]")]
            .filter((seg) => from - seg.getBoundingClientRect().left < COVERED_VISIBLE_PX)
            .map((seg) => seg.dataset.blockKey!);
          // A bar the end covers nothing of stays out of the record, so the first reading of a mounted bar changes no state.
          if (hidden.length > 0) covered[over.dataset.blockKey] = hidden;
          // A reading can carry the end over the block that has focus; focus moves to the end, which is in view and in the tab order.
          if (focused instanceof HTMLElement && bar.contains(focused) && focused !== over && hidden.includes(focused.dataset.blockKey ?? "")) {
            over.focus({ preventScroll: true });
          }
        }
      });
      // Every block is changed, then every block is measured: a change between two measurements would lay the panel out
      // once for each block.
      const segs = [...area.querySelectorAll<HTMLElement>(".hrq-bar .hrq-seg[data-block-key]")].filter((seg) => seg.querySelector(".hrq-seg-txt"));
      // The other-apps block holds a short label too, "other", for when "other apps" is the wider one. Padded
      // "other" is preferred to unpadded "other apps", which would touch the block's edges.
      for (const seg of segs) delete seg.dataset.short;
      const fits = segs.map((seg) => ({ seg, room: blockRoom(seg), label: labelWidths(seg.querySelector<HTMLElement>(".hrq-seg-txt")!) }));
      const short = fits.filter(({ seg, room, label }) => label.padded > room && seg.querySelector(".hrq-seg-short"));
      for (const { seg } of short) seg.dataset.short = "true";
      for (const fit of short) fit.label = labelWidths(fit.seg.querySelector<HTMLElement>(".hrq-seg-short")!);
      for (const { seg, room, label: { padded, words } } of fits) {
        if (words > room) seg.dataset.mute = "true";
        else delete seg.dataset.mute;
        if (words <= room && padded > room) seg.dataset.tight = "true";
        else delete seg.dataset.tight;
      }
      setCoveredBy((current) => (JSON.stringify(current) === JSON.stringify(covered) ? current : covered));
    };
    fitBars();
    const observer = new ResizeObserver(fitBars);
    observer.observe(area);
    // A font can change the label width without changing the area's dimensions.
    area.querySelectorAll(".hrq-bar .hrq-seg-txt").forEach((label) => observer.observe(label));
    return () => observer.disconnect();
  // cpuRoom and room are dependencies because a new reading moves the line between other apps and free, and with it
  // which label of the other-apps block fits. showReserved mounts and unmounts the reserved blocks and their labels.
  }, [mode, rail, running, runningTasks, cpuRunning, memRunning, cpuRoom, room, display.showGuide, display.showReserved]);

  // Only runs that skipped the wait can be blamed for asks past the computer, so an idle start of a large run says nothing.
  const skipNote = useMemo(() => {
    if (mode !== "room") return null;
    const keys: string[] = [];
    for (const run of running) {
      if (!skippedWait(run)) continue;
      const key = tasks.get(run.taskId)?.key || CLOSED_TASK;
      if (!keys.includes(key)) keys.push(key);
    }
    // The note blames a skip for asks past the computer, so it reads the asks alone; the memory bar's own flag also
    // counts other apps and run footprints, which a skip did not cause.
    const memoryAsksPass = barSegments(running, "memoryBytes", memory).overflows;
    return skipNoteParts({ cpu: cpuAsks.overflows, memory: memoryAsksPass }, keys);
  }, [mode, running, tasks, cpuAsks, memory]);

  // A queue that may have changed or may miss runs gives no numbers to state.
  const lacks = display.showWaiting && display.showQueueWait && !old && !incomplete ? queueWait(waiting, live.length, room, cpuRoom) : null;
  // The legend setting hides the everyday words, never the ones that say the order may be wrong.
  const waitingHeading = <>
    <SectionHeading name="Waiting" count={waiting.length} order={waitingSummary(
      display.showGuide || !order.known ? order.words : undefined, waiting.length, grouped ? taskRows.length : undefined,
    )}
      action={canPick && !pickingNow ? <Button ref={pickButton} size="sm" variant="secondary" className="hrq-pick-button" onClick={() => setPicking(true)}>Pick</Button>
        : fewer ? <button type="button" className="hrq-more" onClick={(event) => { holdHover(event); shortList.collapse(); }}>{SHOW_FEWER}</button> : null}
      closes={fewer} />
    {lacks && <WaitLine key={mode} lacks={lacks} layered={layeredWaits} />}
  </>;

  const elapsed = (run: Run) => age(now - openSince(run));
  const usageFor = (run: Run): RunUsage | undefined => (run.id ? usageByRun[run.id] : undefined);
  const historyFor = (run: Run): UsagePoint[] | undefined => (run.id ? historyByRun[run.id] : undefined);

  const nowAsk = useMemo(() => {
    if (mode !== "room" || !display.showNowAsk || running.length === 0) return null;
    // Without per-run readings the table holds requests alone, in the wide layout whatever the chosen style.
    const compact = supported && display.runDisplay === "compact";
    return (
      <div
        className="hrq-matrix"
        role="region"
        aria-label={supported ? "Running usage compared with requests" : "Running requests"}
        style={numberColumns(running, usageByRun)}
      >
        <div className={`hrq-cols${compact ? " is-compact" : ""}`}>
          <span>{!supported ? "Asked for" : compact ? "Task" : <><b>Now</b> / ask</>}</span>
          <span>CPU</span>
          <span>{supported && !compact ? "RAM · GB" : "RAM"}</span>
          <span>Time</span>
        </div>
        {running.map((run) => {
          const blockKey = keysByRun.get(run)!;
          const task = tasks.get(run.taskId);
          const endedRun = run.exitedAt !== undefined;
          const lit = barKey === blockKey;
          const usage = usageFor(run);
          const points = historyFor(run);
          const cls = [
            compact ? "hrq-rrow is-compact" : "hrq-rrow",
            endedRun && "hrq-ended",
            focusClass(focus, run.taskId),
            lit && "lit",
          ].filter(Boolean).join(" ");
          return (
            <button
              key={blockKey}
              type="button"
              className={cls}
              aria-label={runAriaLabel(run, task, elapsed(run), usage, supported)}
              data-run-text={mayReadText && !endedRun ? "" : undefined}
              {...blockHandlers(blockKey)}
            >
              <span className="hrq-rrow-pid">
                <StatusDot tone={runTone(run)} label={runStatusWord(run)} />
                <span className="hrq-priority-slot hrq-rrow-prio">{task && <PriorityMark task={task} />}</span>
                <span className="hrq-key">{task?.key || CLOSED_TASK}</span>
                {display.showNames && (
                  <span className="hrq-rrow-name">{task ? shortName(task) : CLOSED_TASK}</span>
                )}
                {skippedWait(run) && <SkipMark />}
              </span>
              {supported ? (
                <RunPair run={run} usage={usage} points={points} nowAt={nowAt} mode={display.runDisplay} paceMs={trendPaceMs} maxGapMs={trendGapMs} />
              ) : (
                <>
                  <span className="hrq-math-num"><i>{round2(run.demand.cpu)} CPU</i></span>
                  <span className="hrq-math-num"><i>{memoryLabel(run.demand.memoryBytes)}</i></span>
                </>
              )}
              <span className="hrq-rrow-age">{endedRun ? ENDED : elapsed(run)}</span>
              <RunTextLines text={rowTextFor(run)} />
            </button>
          );
        })}
      </div>
    );
  }, [mode, running, runningKeys, runningTasks, now, readAt, liveUsage, supported, barKey, display.showNowAsk,
    display.showNames, display.runDisplay, blockHandlers, focus, trendPaceMs, trendGapMs, rowText, mayReadText]);

  // The waiting rows of Zen and the Room map: a run each, or a task each with its runs under it while opened.
  const waitingRows = (row: (run: Run, key: string, runs: number) => ReactNode, table: boolean, oneDecimal: boolean) => {
    if (!grouped) return waiting.map((run) => row(run, keysByRun.get(run)!, 1));
    return taskRows.map(({ taskId, runs }) => (
      <div className="hrq-task" key={taskId}>
        <div className="hrq-task-head">
          {/* Keyed by its place, so the row keeps keyboard focus when another of the task's runs becomes its first. */}
          {row(runs[0], "first", runs.length)}
          {runs.length > 1 && (
            <RunsToggle taskId={taskId} name={tasks.get(taskId)?.key || CLOSED_TASK} count={runs.length} open={opened.has(taskId)} mark={focusClass(focus, taskId)} onToggle={toggleRuns} />
          )}
        </div>
        {runs.length > 1 && opened.has(taskId) && runs.map((run) => {
          const blockKey = keysByRun.get(run)!;
          return (
            <QueuedRow
              key={blockKey}
              run={run}
              task={tasks.get(taskId)}
              blockKey={blockKey}
              lit={waitingKey === blockKey}
              mark={focusClass(focus, taskId)}
              elapsed={elapsed(run)}
              text={rowTextFor(run)}
              mayReadText={mayReadText}
              ahead={order.known ? placeOf.get(run) : undefined}
              blockHandlers={blockHandlers}
              table={table}
              oneDecimal={oneDecimal}
            />
          );
        })}
      </div>
    ));
  };
  const waitWidths = (asks: { cpu: number; memoryBytes: number }[], oneDecimal: boolean) => waitColumns({
    asks,
    ages: waiting.map(elapsed),
    counts: taskRows.map((row) => row.runs.length).filter((count) => count > 1),
    oneDecimal,
  });
  const waitingTable = (oneDecimal: boolean, total?: { cpu: number; memoryBytes: number }, className = "") => (
    <div
      ref={waitList}
      className={`hrq-waits${grouped ? " is-grouped" : ""}${className}${layeredWaits ? " is-layered" : ""}`}
      role="region"
      aria-label="Waiting requests"
      style={waitWidths(total ? [total, ...waiting.map((run) => run.demand)] : waiting.map((run) => run.demand), oneDecimal)}
    >
      <div className="hrq-wait-head" aria-hidden="true">
        <span>Asked for</span>
        {grouped && <span className="hrq-wait-runs">Runs</span>}
        <span>CPU</span>
        <span>RAM · GB</span>
        <span>Wait</span>
      </div>
      {waitingRows((run, key, runs) => {
        const blockKey = keysByRun.get(run)!;
        return (
          <WaitRow
            key={key}
            run={run}
            task={tasks.get(run.taskId)}
            blockKey={blockKey}
            lit={waitingKey === blockKey}
            mark={focusClass(focus, run.taskId)}
            elapsed={elapsed(run)}
            showNames={display.showNames}
            blockHandlers={blockHandlers}
            place={placeFor(run)}
            text={rowTextFor(run)}
            mayReadText={mayReadText}
            grouped={grouped}
            many={runs > 1}
            oneDecimal={oneDecimal}
          />
        );
      }, true, oneDecimal)}
      {total && (
        <div className="hrq-wait-total" role="group" aria-label={`Total requested: ${size(total)}`}>
          <span>Total requested</span>
          <span>{round2(total.cpu)}</span>
          <span>{gbValue(total.memoryBytes)}</span>
        </div>
      )}
    </div>
  );

  const roomWaiting = useMemo(() => {
    if (mode !== "room" || !display.showWaiting) return null;
    if (!waiting.length) return !incomplete && <Empty>{NOTHING_WAITING}</Empty>;
    return waitingTable(false, totalDemand(waiting));
  }, [mode, waiting, grouped, taskRows, opened, order.known, keysByRun, tasks, now, waitingKey, display.showNames, display.showWaiting, blockHandlers, focus, incomplete, layeredWaits, openPlace, openRun, shortList.moved, rowText, mayReadText]);

  const roomLanes = useMemo(() => {
    if (mode !== "room" || !running.length) return null;
    const showCap = !display.showTotalBars || display.totalScope !== "computer";
    const anyHasCap = showCap && Boolean(cpuRoom || room);
    const lane = (
      label: string,
      layout: ReturnType<typeof barSegments> & { capFraction: number | null },
      field: RestKind,
      hasRemainder: boolean,
      roomShown?: DrawnRoom | null,
    ) => {
      const summary = roomShown ? roomShown.heading : layout.scaledToCapacity
        ? field === "cpu"
          ? `${round2(layout.totalAsked)} of ${round2(cpu ?? layout.scale)}`
          : `${memoryLabel(layout.totalAsked)} of ${memoryLabel(memory ?? layout.scale)}`
        : field === "cpu"
          ? `${round2(layout.totalAsked)} asked`
          : `${memoryLabel(layout.totalAsked)} asked`;
      const restKey = `rest:${field}`;
      // A new computer reading moves other apps, free and the processors reserve, and on a long list only their layers
      // may paint again.
      const layered = !!roomShown && !!layeredTotals;
      // The three parts share the room box by weights that add to one. Flex grows a row only by the share its weights
      // add up to, so weights that sum to less (a fraction of a processor) would leave part of the box blank.
      const roomSum = roomShown ? roomShown.other + roomShown.free + roomShown.reserved : 0;
      const laneHasCap = showCap && !!roomShown;
      // Where the outline ends. The orange end past it is never narrower than 6 px, so the outline gives up a sliver of its
      // length before the end disappears.
      const capLeft = layout.capFraction !== null ? `min(calc(2px + (100% - 4px) * ${layout.capFraction}), calc(100% - 9px))` : null;
      const overKey = `rest:${field === "cpu" ? "cpu" : "memory"}Over`;
      const coveredKeys = new Set(capLeft !== null ? coveredBy[overKey] ?? [] : []);
      const hidden = { tabIndex: -1, "aria-hidden": true as const };
      return (
        <div className={`hrq-lane${anyHasCap ? " has-cap" : ""}`} key={`${label}-${field}`}>
          <span className="hrq-lane-l">
            {laneHasCap ? <>{label} <span className="hrq-lane-cap">{`· ${roomShown!.capLabel}`}</span></> : label}
          </span>
          <div
            className="hrq-bar"
            data-one-line="true"
            data-overflows={layout.overflows ? "true" : undefined}
            data-spill={capLeft !== null ? "true" : undefined}
            style={capLeft !== null ? ({ "--cap-left": capLeft } as CSSProperties) : undefined}
          >
            {layout.segments.map(({ run, fraction }, index) => {
              const blockKey = keysByRun.get(run)!;
              const task = tasks.get(run.taskId);
              const endedRun = run.exitedAt !== undefined;
              const lit = barKey === blockKey;
              const weight = Math.max(0, fraction);
              const usage = usageFor(run);
              const used = field === "cpu" ? usage?.cpu ?? null : usage?.memoryBytes ?? null;
              const asked = field === "cpu" ? run.demand.cpu : run.demand.memoryBytes;
              // A block drawn from room is sized by what its run takes (trimmed on CPU hollow overflow), so the line fills
              // an ended run's block, which is all use, instead of covering its share of the ask.
              const size = roomShown ? roomShown.sizeOf(run, usage) : asked;
              const fillPct = used !== null && size > 0 ? Math.min(100, Math.max(0, (used / size) * 100)) : 0;
              const fillCls = used === null ? "hrq-seg-fill gap" : used > asked ? "hrq-seg-fill excess" : "hrq-seg-fill";
              // Past its ask a block grows by an orange end. On the processors bar the idle part of a running run's ask
              // is hollow, because Infinitary counts processors from use and so counts it free as far as the computer is idle.
              const live = !!roomShown && !endedRun && used !== null;
              const parts = live ? blockParts(asked, used, size, field === "cpu") : null;
              const overPct = parts?.overFrom ?? null;
              const idlePct = parts?.hollowFrom ?? null;
              // A bar block only dims: its length is what the bar counts (use or ask), which no focus may change; the edge is drawn on rows.
              const cls = [
                "hrq-seg run",
                endedRun && "hrq-ended",
                focus.dim(run.taskId) && "hrq-other",
                lit && "lit",
              ].filter(Boolean).join(" ");
              return (
                <button
                  key={blockKey}
                  type="button"
                  className={cls}
                  style={{ flex: `${weight} 1 0` }}
                  aria-label={runAriaLabel(run, task, elapsed(run), usage, supported)}
                  {...(coveredKeys.has(blockKey) ? hidden : {})}
                  {...blockHandlers(blockKey)}
                >
                  {idlePct !== null && <i className="hrq-seg-idle" style={{ left: `${idlePct}%` }} />}
                  {overPct !== null && <i className="hrq-seg-over" style={{ left: `${overPct}%` }} />}
                  <span className="hrq-seg-txt">{task?.key || CLOSED_TASK}</span>
                  {supported && <i className={fillCls} style={{ transform: used === null ? undefined : `scaleX(${fillPct / 100})` }} />}
                </button>
              );
            })}
            {hasRemainder && (
              <button
                type="button"
                className={`hrq-seg rest${barKey === restKey ? " lit" : ""}`}
                style={{ flex: `${Math.max(0, (layout.scale - layout.totalAsked) / layout.scale)} 1 0` }}
                aria-label={supported ? `No reading of the other ${field === "cpu" ? "processors" : "memory"}` : `Not asked for by running ${field === "cpu" ? "processors" : "memory"}`}
                {...(coveredKeys.has(restKey) ? hidden : {})}
                {...blockHandlers(restKey)}
              >
                {display.showGuide && <span className="hrq-seg-txt">{supported ? "no reading" : "not asked for"}</span>}
              </button>
            )}
            {roomShown && roomSum > 0 && (
              // Other apps, free and the reserve trade room with each reading but together hold the same room, so they share one
              // box of a fixed length. Beside the run blocks, a block that grew would change how the flex row shares out
              // its overflow, and every run block would paint again at each reading.
              <div
                className="hrq-room"
                style={{ flex: `${Math.max(0, roomSum / layout.scale)} 1 0` }}
              >
                {roomShown.other > 0 && (
                  <button
                    type="button"
                    className={`hrq-seg other${layered ? " is-layered" : ""}${barKey === roomShown.otherKey ? " lit" : ""}`}
                    style={{ flex: `${roomShown.other / roomSum} 1 0` }}
                    aria-label={roomShown.otherAria}
                    {...(coveredKeys.has(roomShown.otherKey) ? hidden : {})}
                    {...blockHandlers(roomShown.otherKey)}
                  >
                    {display.showGuide && (
                      <>
                        <span className="hrq-seg-txt">other apps</span>
                        <span className="hrq-seg-txt hrq-seg-short">other</span>
                      </>
                    )}
                  </button>
                )}
                {roomShown.free > 0 && (
                  <button
                    type="button"
                    className={`hrq-seg rest${layered ? " is-layered" : ""}${barKey === roomShown.freeKey ? " lit" : ""}`}
                    style={{ flex: `${roomShown.free / roomSum} 1 0` }}
                    aria-label={roomShown.freeAria}
                    {...(coveredKeys.has(roomShown.freeKey) ? hidden : {})}
                    {...blockHandlers(roomShown.freeKey)}
                  >
                    {display.showGuide && <span className="hrq-seg-txt">free</span>}
                  </button>
                )}
                {/* Free has the reserve taken out whether or not the switch draws it. Off, its room is an empty end that
                    still says on hover what is kept back. */}
                {roomShown.reserved > 0 && (
                  <button
                    type="button"
                    className={`hrq-seg ${display.showReserved ? `reserved${layered ? " is-layered" : ""}` : "kept"}${barKey === roomShown.reservedKey ? " lit" : ""}`}
                    style={{ flex: `${roomShown.reserved / roomSum} 1 0` }}
                    aria-label={roomShown.reservedAria}
                    {...(coveredKeys.has(roomShown.reservedKey) ? hidden : {})}
                    {...blockHandlers(roomShown.reservedKey)}
                  >
                    {display.showReserved && display.showGuide && <span className="hrq-seg-txt">reserved</span>}
                  </button>
                )}
              </div>
            )}
            {capLeft !== null && (
              <button
                type="button"
                className={`hrq-over${barKey === overKey ? " lit" : ""}`}
                aria-label={overAria(field === "cpu" ? "processors" : "memory", layout.scale, field === "cpu" ? cpu ?? layout.scale : memory ?? layout.scale, place)}
                {...blockHandlers(overKey)}
              >
                <span className="hrq-over-fill" aria-hidden="true" />
              </button>
            )}
          </div>
          <span className={`hrq-lane-s${layered ? " is-layered" : ""}`}>{summary}</span>
        </div>
      );
    };

    const cpuSizeByRun = cpuTrim ? new Map(running.map((run, index) => [run, cpuTrim.sizes[index]])) : null;
    const cpuDrawn: DrawnRoom | null = cpuRoom && {
      other: cpuRoom.other,
      free: cpuRoom.gap,
      reserved: cpuRoom.reserved,
      heading: processorHeading(cpuRoom),
      otherKey: "rest:cpuOther",
      freeKey: "rest:cpuFree",
      reservedKey: "rest:cpuReserved",
      otherAria: `Other apps: ${processorsLabel(cpuRoom.other)} in use outside the running heavy runs`,
      freeAria: `Free processors: ${round2(cpuRoom.free)}${cpuRoom.hollowFree > 0 ? `, ${round2(cpuRoom.hollowFree)} of them asked for by running runs but idle` : ""}${cpuRoom.hollow > cpuRoom.hollowFree ? `; ${round2(cpuRoom.hollow - cpuRoom.hollowFree)} asked for but idle are not free now` : ""}`,
      reservedAria: `Reserved by Infinitary: ${processorsLabel(cpuRoom.reserve)}`,
      sizeOf: (run, usage) => cpuSizeByRun?.get(run) ?? processorBlock(run, usage),
      capLabel: `${round2(cpuRoom.total)}`,
    };
    const memoryDrawn: DrawnRoom | null = room && {
      other: room.otherBytes,
      free: room.freeBytes,
      reserved: room.reservedBytes,
      heading: roomHeading(room),
      otherKey: "rest:memoryOther",
      freeKey: "rest:memoryFree",
      reservedKey: "rest:memoryReserved",
      otherAria: `Other apps: ${memoryLabel(room.otherBytes)} in use outside the running heavy runs`,
      freeAria: `Free memory: ${memoryLabel(room.freeBytes)}`,
      reservedAria: `Reserved by Infinitary: ${memoryLabel(room.reserveBytes)}`,
      sizeOf: footprintBytes,
      capLabel: memoryLabel(room.totalBytes),
    };

    return <>
      {lane("processors", cpuRunning, "cpu", hasCpuRest, cpuDrawn)}
      {lane("memory", memRunning, "memoryBytes", hasMemRest, memoryDrawn)}
    </>;
  }, [mode, running, cpu, memory, cpuRunning, memRunning, cpuRoom, cpuTrim, room, coveredBy, layeredTotals, hasCpuRest, hasMemRest, runningKeys, runningTasks, now, liveUsage,
    supported, barKey, display.showGuide, display.showReserved, display.showTotalBars, display.totalScope, blockHandlers, focus, place]);

  // Says on the panel why free counts part of the asks, why held memory is not free for new runs, what is reserved,
  // and how far a bar passes this computer when it scales past capacity. Drawn after the lanes, so a new reading changes
  // its text, or removes a line, and never the bars above it.
  const hollowNow = cpuRoom?.hollow ?? 0;
  const hollowFreeNow = cpuRoom?.hollowFree ?? 0;
  const heldUnusedNow = room && gbValue(room.heldUnusedBytes) > 0 ? room.heldUnusedBytes : 0;
  const cpuReserveClipped = Boolean(cpuRoom && cpuRoom.reserve > 0 && cpuRoom.reserved < cpuRoom.reserve - 1e-9);
  const memReserveClipped = Boolean(room && gbValue(room.reserveBytes) > 0 && gbValue(room.reservedBytes) < gbValue(room.reserveBytes));
  const reserveClipped = cpuReserveClipped || memReserveClipped;
  const reservedKey = display.showReserved
    ? [
      cpuRoom && cpuRoom.reserve > 0
        ? rail
          ? reserveClipped
            ? `${round2(cpuRoom.reserve)}${cpuReserveClipped ? ` (${round2(cpuRoom.reserved)} fits)` : " CPU"}`
            : processorsLabel(cpuRoom.reserve)
          : `${processorsLabel(cpuRoom.reserve)}${cpuReserveClipped ? ` (${round2(cpuRoom.reserved)} drawn)` : ""}`
        : null,
      room && gbValue(room.reserveBytes) > 0
        ? rail
          ? `${memoryLabel(room.reserveBytes)}${memReserveClipped ? ` (${gbValue(room.reservedBytes)} fits)` : ""}`
          : `${memoryLabel(room.reserveBytes)}${memReserveClipped ? ` (${memoryLabel(room.reservedBytes)} drawn)` : ""}`
        : null,
    ].filter(Boolean).join(", ")
    : "";
  const cpuCapNote = cpuRunning.capFraction !== null
    ? processorOverflowKey({ rail, scale: cpuRunning.scale, capacity: cpu, room: cpuRoom, place })
    : "";
  const memCapNote = memRunning.capFraction !== null && memory
    ? memoryOverflowKey({ rail, scale: memRunning.scale, capacity: room ? room.totalBytes : memory, room, held: memHeld, place })
    : "";
  const roomKeys = mode === "room" && display.showGuide && (hollowNow > 0 || heldUnusedNow > 0 || reservedKey || cpuCapNote || memCapNote) ? (
    <div className="hrq-note hrq-room-keys">
      {hollowNow > 0 && cpuRoom && (
        <span className="hrq-idle-key">
          <i />
          {hollowFreeNow >= hollowNow
            ? rail
              ? `Hollow: ${round2(hollowNow)} asked but idle, free to Infinitary`
              : `Hollow ends: ${processorsLabel(hollowNow)} asked for but idle. Infinitary counts processors from use, so it counts these as free.`
            : rail
              ? `Hollow: ${round2(hollowNow)} asked but idle, ${hollowFreeNow > 0 ? `${round2(hollowFreeNow)} free` : "none free"}`
              : `Hollow ends: ${processorsLabel(hollowNow)} asked for but idle. Infinitary counts processors from use, and ${hollowFreeNow > 0 ? `${round2(hollowFreeNow)} of these are` : "none of these is"} free now.`}
        </span>
      )}
      {heldUnusedNow > 0 && room && (
        <span className={`hrq-held-key${layeredTotals ? " is-layered" : ""}`}>
          <i />
          {rail
            ? `Held unused: ${memoryLabel(heldUnusedNow)} · ${memoryLabel(room.ramUnusedBytes)} RAM unused`
            : `Held memory: ${memoryLabel(heldUnusedNow)} asked but unused (${memoryLabel(room.ramUnusedBytes)} unused on ${place}). Runs hold their whole ask, so it is not free.`}
        </span>
      )}
      {reservedKey && (
        <span className="hrq-reserved-key">
          <i />
          {rail && reserveClipped ? `Reserved: ${reservedKey}` : `Reserved by Infinitary: ${reservedKey}`}
        </span>
      )}
      {cpuCapNote && (
        <span className="hrq-cap-key">
          <i />
          {cpuCapNote}
        </span>
      )}
      {memCapNote && (
        <span className="hrq-cap-key">
          <i />
          {memCapNote}
        </span>
      )}
    </div>
  ) : null;

  const renderRoom = () => {
    // Trend and compact guidance describe the table's live cells, so it shows only when they are drawn.
    const liveTable = supported && display.showNowAsk && running.length > 0;

    return (
      <>
        {!rail && display.showGuide && running.length > 0 && computer && (
          <p>
            Each bar is {place}: {processorsLabel(computer.cpu)} and {memoryLabel(computer.memoryBytes)}.
            {cpuRoom || room ? (
              <>
                {cpuRoom && room
                  ? ` On both bars ${BLOCK_WORDS}.`
                  : (
                    <>
                      {cpuRoom
                        ? ` On the processors bar ${BLOCK_WORDS}.`
                        : ` On the processors bar a block’s length is what its run asked for${supported ? ", and the line inside shows current use" : ""}.`}
                      {room
                        ? ` On the memory bar ${BLOCK_WORDS}.`
                        : ` On the memory bar a block’s length is what its run asked for${supported ? ", and the line inside shows current use" : ""}.`}
                    </>
                  )}
                {cpuRoom && " On the processors bar a hollow end is asked for but idle, which Infinitary counts as free as far as the computer has those processors idle."}
                {` Free is what is left after the runs, other apps and ${display.showReserved ? "the dashed block at the end, which Infinitary keeps back" : `what Infinitary keeps back, the empty end of ${cpuRoom && room ? "each bar" : cpuRoom ? "the processors bar" : "the memory bar"}`}${cpuRoom ? "; on the processors bar it counts the free part of the hollow ends too" : ""}. Infinitary also starts runs in line order, so free room is not a promise to start.`}
              </>
            ) : (
              <>
                {" "}A block’s length is what its run asked for{supported ? ", and the line inside shows current use" : ""}.
              </>
            )}
          </p>
        )}
        {!computer && running.length > 0 && display.showGuide && (
          <p className="hrq-note">
            {rail
              ? "Computer size can’t be read; bars scale to asks."
              : `${place[0].toUpperCase()}${place.slice(1)}’s size can’t be read right now, so bars scale to what the runs asked for.`}
          </p>
        )}
        {focusBox}
        <SectionHeading name="Running" count={live.length} />
        {running.length === 0 ? !incomplete && <Empty>{NOTHING_RUNNING}</Empty> : (
          <>
            {roomLanes}
            {roomKeys}
            {skipNote && (
              <p className="hrq-note hrq-skip-note">
                Asks pass {place}’s {skipNote.sizes} because{" "}
                {skipNote.named.map(({ before, key }) => (
                  <Fragment key={key}>
                    {before}
                    <span className="hrq-key">{key}</span>
                  </Fragment>
                ))}
                {skipNote.more} skipped the wait.
              </p>
            )}
            {nowAsk}
          </>
        )}
        {display.showWaiting ? (
          <>
            {waitingHeading}
            {pickingNow ? pickingView : <>
              {roomWaiting}
              {shortLink}
            </>}
          </>
        ) : running.length === 0 && waiting.length > 0 ? (
          <Empty>Waiting runs hidden ({waiting.length})</Empty>
        ) : null}
        {pinnedTips}
        {finishedSection}
        {!rail && display.showGuide && (running.length > 0 || (display.showWaiting && waiting.length > 0)) && (
          <div className="hrq-legend">
            <span>
              {liveTable && display.runDisplay === "trends"
                ? "Dashed line in each trend = request."
                : liveTable && display.runDisplay === "compact"
                  ? "Point at a run for exact numbers."
                  : "Hover over a run for details; click to keep them open."}
            </span>
          </div>
        )}
      </>
    );
  };

  /** What a row of any view draws of a run, whichever state it is in. */
  const rowProps = (run: Run, litKey: string | null) => {
    const blockKey = keysByRun.get(run)!;
    return {
      run,
      task: tasks.get(run.taskId),
      blockKey,
      lit: litKey === blockKey,
      mark: focusClass(focus, run.taskId),
      elapsed: elapsed(run),
      showNames: display.showNames,
      blockHandlers,
    };
  };
  /** What a running run's row draws besides, all of which moves with the readings. */
  const useProps = (run: Run) => ({
    supported, runDisplay: display.runDisplay, usage: usageFor(run), points: historyFor(run), nowAt, paceMs: trendPaceMs, maxGapMs: trendGapMs,
  });

  const compactTiles = display.runDisplay === "compact";
  const waitingTiles = useMemo(() => mode === "tiles" && display.showWaiting
    ? waiting.map((run) => <TileBlock key={keysByRun.get(run)} {...rowProps(run, waitingKey)} place={placeFor(run)} compact={compactTiles} />) : null,
  [mode, waiting, keysByRun, tasks, now, waitingKey, focus, display.showWaiting, display.showNames, compactTiles, blockHandlers, openPlace, openRun, shortList.moved]);

  const runningTiles = mode === "tiles"
    ? running.map((run) => <TileBlock key={keysByRun.get(run)} {...rowProps(run, activeKey)} {...useProps(run)} compact={compactTiles} />) : null;

  const renderTiles = () => {
    return (
      <>
        {!rail && display.showGuide && <p>One block per run. A block grows with the memory its run asked for.</p>}
        {focusBox}
        <SectionHeading name="Running" count={live.length} />
        {running.length === 0 ? !incomplete && <Empty>{NOTHING_RUNNING}</Empty> : (
          <div className="hrq-tiles">{runningTiles}</div>
        )}
        {display.showWaiting ? (
          <>
            {waitingHeading}
            {pickingNow ? pickingView : waiting.length === 0 ? !incomplete && <Empty>{NOTHING_WAITING}</Empty> : (
              <>
                <div ref={waitList} className={`hrq-tiles${layeredWaits ? " is-layered" : ""}`}>{waitingTiles}</div>
                {shortLink}
              </>
            )}
          </>
        ) : running.length === 0 && waiting.length > 0 ? (
          <Empty>Waiting runs hidden ({waiting.length})</Empty>
        ) : null}
        {pinnedTips}
        {finishedSection}
        {!rail && display.showGuide && (
          <div className="hrq-legend">
            <span><i className="run" />running</span>
            <span><i className="wait" />waiting</span>
            <span>Hover over a block for its details; click it to keep them open.</span>
          </div>
        )}
      </>
    );
  };

  const end = Math.max(now, readAt);
  const from = end - WINDOW_MINUTES * MINUTE;
  const span = WINDOW_MINUTES * MINUTE;
  const xPct = useCallback((t: number) => Math.max(0, Math.min(100, ((t - from) / span) * 100)), [from, span]);
  const lanePart = useCallback((a: number, b: number): LanePart => {
    const start = Math.max(a, from);
    const finish = Math.min(Math.max(start, b), end);
    const rawLeft = xPct(start);
    if (finish >= end) return { width: `${Math.max(0.8, 100 - rawLeft)}%` };
    const width = Math.max(0.8, ((finish - start) / span) * 100);
    const left = Math.min(rawLeft, Math.max(0, 100 - width));
    // A segment ending just before now, at its 4 px minimum width too, stops a pixel short of the track's right edge,
    // which is the panel's, so the ring it draws a pixel past its box is whole.
    return { left: `min(${left}%, calc(100% - max(${width}%, 4px) - 1px))`, width: `${width}%` };
  }, [from, end, span, xPct]);
  const laneProps = (run: Run) => {
    if (run.state !== "running") {
      const wait = lanePart(run.joined, end);
      const blockedAt = run.block?.at;
      return {
        waitLeft: wait.left, waitWidth: wait.width, waitCut: run.joined < from,
        blockLeft: blockedAt !== undefined && blockedAt >= from && blockedAt <= end ? `${xPct(blockedAt)}%` : undefined,
      };
    }
    const startedAt = run.admitted ?? run.joined;
    const wait = startedAt - run.joined >= 30_000 && startedAt > from ? lanePart(run.joined, startedAt) : undefined;
    const ran = lanePart(startedAt, run.exitedAt ?? end);
    return {
      waitLeft: wait?.left, waitWidth: wait?.width, waitCut: run.joined < from,
      runLeft: ran.left, runWidth: ran.width, runCut: startedAt < from,
    };
  };

  const waitingLanes = useMemo(() => mode === "timeline" && display.showWaiting
    ? waiting.map((run) => <LaneRow key={keysByRun.get(run)} {...rowProps(run, waitingKey)} {...laneProps(run)} place={placeFor(run)} />) : null,
  [mode, waiting, keysByRun, tasks, now, waitingKey, focus, display.showWaiting, display.showNames, blockHandlers, end, lanePart, openPlace, openRun, shortList.moved]);

  const runningLanes = mode === "timeline"
    ? running.map((run) => <LaneRow key={keysByRun.get(run)} {...rowProps(run, activeKey)} {...laneProps(run)} {...useProps(run)} />) : null;

  const axisRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (mode !== "timeline") return;
    const ax = axisRef.current;
    if (!ax) return;
    const fitAxis = () => {
      if (ax.getBoundingClientRect().width === 0) return;
      const endLabel = ax.querySelector<HTMLElement>(".hrq-ax-end");
      if (!endLabel) return;
      const tickSpans = [...ax.querySelectorAll<HTMLElement>(":scope > span:not(.hrq-ax-end)")];
      const endLeft = endLabel.getBoundingClientRect().left;
      const boxes = tickSpans.map((span) => span.getBoundingClientRect());
      let lastRight = -Infinity;
      const gap = 2;
      tickSpans.forEach((span, index) => {
        const box = boxes[index];
        if (box.right > endLeft - gap || box.left < lastRight + gap) {
          if (span.dataset.mute !== "true") span.dataset.mute = "true";
        } else {
          if ("mute" in span.dataset) delete span.dataset.mute;
          lastRight = box.right;
        }
      });
    };
    fitAxis();
    const observer = new ResizeObserver(fitAxis);
    observer.observe(ax);
    ax.querySelectorAll<HTMLElement>(":scope > span").forEach((span) => observer.observe(span));
    return () => observer.disconnect();
  }, [mode, rail, end]);

  const renderTimeline = () => {
    const firstTick = Math.ceil((from + 2 * MINUTE) / FIVE_MINUTES) * FIVE_MINUTES;
    const ticks: number[] = [];
    for (let t = firstTick; t <= end - 2 * MINUTE; t += FIVE_MINUTES) ticks.push(t);

    return (
      <>
        {!rail && display.showGuide && (
          <p>
            One lane per run over the last 15 minutes. A dashed part is time in line, a filled part
            is time running; a lane that fades in started earlier.
          </p>
        )}
        {focusBox}
        <div className="hrq-tl" style={{ ...numberColumns(running, usageByRun), ...laneColumns(display.showWaiting ? [...running, ...waiting] : running, tasks) }}>
          <div className="hrq-tl-sec"><SectionHeading name="Running" count={live.length} /></div>
          {running.length === 0 ? !incomplete && <div className="hrq-tl-sec"><Empty>{NOTHING_RUNNING}</Empty></div> : runningLanes}
          {display.showWaiting && (
            <>
              <div className="hrq-tl-sec">
                {waitingHeading}
              </div>
              {pickingNow ? <div className="hrq-tl-sec">{pickingView}</div> : waiting.length === 0 ? !incomplete && <div className="hrq-tl-sec"><Empty>{NOTHING_WAITING}</Empty></div> : <div ref={waitList} className={`hrq-tl-waits${layeredWaits ? " is-layered" : ""}`}>{waitingLanes}</div>}
            </>
          )}
          <div className="hrq-tl-axis">
            <div className="hrq-ax" ref={axisRef}>
              {ticks.map((t) => {
                const full = clock(t);
                const short = full.replace(/\s*[AP]M$/i, "");
                const suffix = full.slice(short.length);
                return (
                  <span key={t} style={{ left: `${xPct(t)}%` }}>
                    {short}{!rail && suffix && <span className="hrq-ax-mer">{suffix}</span>}
                  </span>
                );
              })}
              <span className="hrq-ax-end" style={{ left: "100%" }}>now</span>
            </div>
          </div>
          {display.showWaiting && !pickingNow && waiting.length > 0 && shortLink}
        </div>
        {pinnedTips}
        {finishedSection}
        {!rail && display.showGuide && (
          <div className="hrq-legend">
            <span><i className="run" />running</span>
            <span><i className="wait" />in line</span>
            <span><i className="blk" />could not start at the front</span>
          </div>
        )}
      </>
    );
  };

  const zenAgeChars = Math.max(0, ...running.map((run) => (run.exitedAt !== undefined ? ENDED : elapsed(run)).length));
  // The rail's Zen rows keep their two lines; the full list's line up in columns.
  const waitingZen = useMemo(() => {
    if (mode !== "zen" || !display.showWaiting || !waiting.length) return null;
    if (!rail) return waitingTable(true, undefined, " hrq-zen-waits");
    return (
      <div ref={waitList} className={`hrq-zen-waits${layeredWaits ? " is-layered" : ""}`} style={waitWidths([], true)}>
        {waitingRows((run, key) => <ZenRow key={key} {...rowProps(run, waitingKey)} text={rowTextFor(run)} mayReadText={mayReadText} place={placeFor(run)} />, false, true)}
      </div>
    );
  }, [mode, rail, waiting, grouped, taskRows, opened, order.known, keysByRun, tasks, now, waitingKey, focus, display.showWaiting, display.showNames, blockHandlers, layeredWaits, openPlace, openRun, shortList.moved, rowText, mayReadText]);
  const renderZen = () => <>
    {focusBox}
    <SectionHeading name="Running" count={live.length} />
    {running.length ? running.map((run) => <ZenRow key={keysByRun.get(run)} {...rowProps(run, activeKey)} {...useProps(run)} text={rowTextFor(run)} mayReadText={mayReadText} meters={display.zenUsage === "meters"} />) : !incomplete && <Empty>{NOTHING_RUNNING}</Empty>}
    {display.showWaiting ? <>{waitingHeading}{pickingNow ? pickingView : waiting.length ? <>{waitingZen}{shortLink}</> : !incomplete && <Empty>{NOTHING_WAITING}</Empty>}</> : !running.length && waiting.length > 0 ? <Empty>Waiting runs hidden ({waiting.length})</Empty> : null}
    {pinnedTips}
    {finishedSection}
  </>;

  const activeRest: RestKind | null = activeKey === "rest:cpu" ? "cpu" : activeKey === "rest:memoryBytes" ? "memoryBytes" : null;
  const overCovered = (kind: RestKind) =>
    (coveredBy[kind === "cpu" ? "rest:cpuOver" : "rest:memoryOver"] ?? []).flatMap((key) => {
      const run = runsByKey.get(key);
      const label = run ? tasks.get(run.taskId)?.key || CLOSED_TASK : COVERED_REST_LABELS[key];
      return label ? [{ key, label }] : [];
    });
  // The end goes when a new reading brings the bar back within the computer, and its open box goes with it.
  const activeOver: RestKind | null = activeKey === "rest:cpuOver" && cpuRunning.capFraction !== null ? "cpu"
    : activeKey === "rest:memoryOver" && memRunning.capFraction !== null ? "memoryBytes" : null;
  const activeRoom: RoomKind | null = activeKey === "rest:memoryOther" ? "memoryOther" : activeKey === "rest:memoryFree" ? "memoryFree"
    : activeKey === "rest:cpuOther" ? "cpuOther" : activeKey === "rest:cpuFree" ? "cpuFree"
    : activeKey === "rest:cpuReserved" ? "cpuReserved" : activeKey === "rest:memoryReserved" ? "memoryReserved" : null;

  // Drawn before the Finished section in the page, so Tab from a pinned run reaches its buttons first.
  const pinnedTips = (
    <>
      {displayRun && (
        <div ref={tipRef} className={`hrq-tip${pinned ? " pin" : ""}${rail ? "" : " wide"}`} role={pinned ? "dialog" : "status"}>
          <RunDetails
            key={`${pinned}:${runTextLifetime(displayRun)}`}
            run={displayRun}
            text={detailTextFor(displayRun)}
            readText={runTextShown && (display.showCommand === "off" || display.showPurpose === "off") ? {
              surface: rail ? "rail" : "list", fields: { command: display.showCommand === "off", purpose: display.showPurpose === "off" },
            } : undefined}
            ahead={order.known && displayRun.state === "waiting" ? waiting.indexOf(displayRun) : undefined}
            task={tasks.get(displayRun.taskId)}
            now={now}
            computer={computer}
            computerActive
            resourceSync={resourceSync}
            room={room}
            processors={cpuRoom}
            roomMode={mode === "room"}
            usage={usageFor(displayRun)}
            supported={supported}
            endedLeftOut={liveUsage?.endedLeftOut}
            pinned={pinned}
            point={point}
            target={asks.get(displayRun.taskId)}
            frontRank={pinned && displayRun.state === "waiting" && displayRun.exitedAt === undefined && asks.has(displayRun.taskId)
              ? predictFrontRank(asks.get(displayRun.taskId)!, runs, tasks.values(), order.known)
              : undefined}
            askHost={askHost}
            paceMs={paceMs}
          />
        </div>
      )}
      {activeRoom && (activeRoom.startsWith("cpu") ? cpuRoom : room) && (
        <div ref={tipRef} className={`hrq-tip${pinned ? " pin" : ""}${rail ? "" : " wide"}`} role={pinned ? "dialog" : "status"}>
          <RoomDetails kind={activeRoom} memory={room} processors={cpuRoom} pinned={pinned} />
        </div>
      )}
      {activeOver && computer && (
        <div ref={tipRef} className={`hrq-tip${pinned ? " pin" : ""}${rail ? "" : " wide"}`} role={pinned ? "dialog" : "status"}>
          <OverDetails
            kind={activeOver}
            scale={activeOver === "cpu" ? cpuRunning.scale : memRunning.scale}
            memory={room}
            processors={cpuRoom}
            computer={computer}
            held={memHeld}
            covered={overCovered(activeOver)}
            onOpen={(key) => openKey(key, drawnFor(areaRef.current, activeKey))}
            pinned={pinned}
          />
        </div>
      )}
      {activeRest && computer && (
        <div ref={tipRef} className={`hrq-tip${pinned ? " pin" : ""}${rail ? "" : " wide"}`} role={pinned ? "dialog" : "status"}>
          <RestDetails kind={activeRest} layout={activeRest === "cpu" ? cpuRunning : memRunning} computer={computer} supported={supported} pinned={pinned} />
        </div>
      )}
    </>
  );

  return (
    <div ref={areaRef} className={`hrq-blocks${rail ? " is-rail" : ""}`} style={mode === "zen" ? { ...numberColumns(running, usageByRun), "--hrq-zen-age-chars": zenAgeChars } as CSSProperties : undefined}>
      {rail && totals && (
        <TotalBars
          scope={display.totalScope}
          visible={display.showTotalBars}
          computer={computer}
          runs={live}
          usageByRunId={usageByRun}
          layered={layeredTotals && display.totalScope === "computer"}
          computerLabel={computerLabel}
          memoryOwners={{ ...askHost, surface: "rail", paceMs, enabled: display.showMemoryOwners, available: shown }}
        />
      )}
      {mode === "zen" && renderZen()}
      {mode === "room" && renderRoom()}
      {mode === "tiles" && renderTiles()}
      {mode === "timeline" && renderTimeline()}
      {displayFinished && (
        <FinishedTip
          tipRef={tipRef}
          run={displayFinished}
          task={tasks.get(displayFinished.taskId)}
          now={now}
          pinned={pinned}
          wide={!rail}
          point={point}
          askHost={askHost}
        />
      )}
    </div>
  );
}
