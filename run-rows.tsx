import { StatusDot } from "@infinitary/ui";
import { type CSSProperties, memo } from "react";
import type { useRunPopover } from "./blocks.tsx";
import { type Run, type RunUsage, type UsagePoint, skippedWait } from "./line.ts";
import { PriorityMark } from "./priority-mark.tsx";
import type { RunText } from "./run-text.ts";
import { RunTextLines } from "./run-text-view.tsx";
import { SkipMark } from "./skip-mark.tsx";
import { RunPair, pairColumns } from "./usage-views.tsx";
import { type TaskInfo, priorityOf } from "./use-line.ts";
import { CLOSED_TASK, ENDED, type RunDisplayMode, SKIPPED_WAIT_TITLE, ask1, gbValue, memoryLabel, placeInLine, qty1, qtyDetail, round2, shortName, size } from "./words.ts";

/*
 * One row of each view. A long line makes a hundred or more of these, and most of what happens in the panel (the pointer
 * moving, a reading, one run leaving) changes a few, so each is memoized on what it draws. Every prop is therefore plain
 * text or a number, or an object its owner keeps while its content stands (see keepUnchanged): a prop built anew at
 * each drawing would rebuild every row again.
 */

type RowProps = {
  run: Run;
  task: TaskInfo | undefined;
  blockKey: string;
  lit: boolean;
  /** The class the app's focus gives the row. */
  mark: string;
  /** How long the run has been running, waiting or over. */
  elapsed: string;
  showNames: boolean;
  text?: RunText;
  mayReadText?: boolean;
  blockHandlers: ReturnType<typeof useRunPopover>["blockHandlers"];
  /** A waiting run's place in line, given to the one row a short list draws out of its place. */
  place?: string;
};

/** What the row of a run with readings draws besides; a waiting row takes none, so that no reading can rebuild it. */
type UseProps = {
  supported?: boolean;
  runDisplay?: RunDisplayMode;
  usage?: RunUsage;
  points?: UsagePoint[];
  nowAt?: number;
  paceMs?: number;
  maxGapMs?: number;
};

export function runAriaLabel(run: Run, task: TaskInfo | undefined, elapsed: string, usage?: RunUsage, supported = true): string {
  const key = task?.key || CLOSED_TASK;
  const title = task?.title || CLOSED_TASK;
  const priority = priorityOf(task) ?? "Unknown";
  const status = run.exitedAt !== undefined
    ? `${ENDED} ${elapsed} ago`
    : `${run.state === "running" ? "Running" : "Waiting"} for ${elapsed}`;
  const asked = `Asked for ${size(run.demand)}`;
  const skipped = skippedWait(run) ? `. ${SKIPPED_WAIT_TITLE}` : "";
  if (run.state !== "running" || !supported) return `${key}. ${title}. ${priority}. ${status}. ${asked}${skipped}`;
  const cpuText = usage?.cpu != null ? `${qtyDetail(usage.cpu)} processors` : "CPU unavailable";
  const ramText = usage?.memoryBytes != null ? `${qtyDetail(gbValue(usage.memoryBytes))} GB resident` : "RAM unavailable";
  return `${key}. ${title}. ${priority}. ${status}. ${asked}${skipped}. Now ${cpuText} and ${ramText}`;
}

export function runStatusWord(run: Run): string {
  if (run.exitedAt !== undefined) return ENDED;
  return run.state;
}

export function runTone(run: Run): "ok" | "ring" | "idle" {
  if (run.exitedAt !== undefined) return "idle";
  return run.state === "running" ? "ok" : "ring";
}

const placed = (label: string, place: string | undefined) => place ? `${label}. ${place}` : label;

const classes = (...names: (string | false)[]) => names.filter(Boolean).join(" ");

/** A run's ask in a table's CPU and RAM columns: Zen's always with one decimal, the Room map's as short as it prints. */
function askCells(run: Run, oneDecimal: boolean) {
  return (
    <>
      <span>{oneDecimal ? ask1(run.demand.cpu) : round2(run.demand.cpu)}</span>
      <span>{oneDecimal ? ask1(run.demand.memoryBytes / 2 ** 30) : gbValue(run.demand.memoryBytes)}</span>
    </>
  );
}

/**
 * A waiting run of the Room map, or of Zen in the full list. It says nothing of its place in line, so that one run
 * leaving the front rebuilds no row behind it.
 */
export const WaitRow = memo(function WaitRow({ run, task, blockKey, lit, mark, elapsed, showNames, text, mayReadText, blockHandlers, place, grouped, many = false, oneDecimal = false }: RowProps & {
  /** Whether the table has one row per task, which gives it a Runs column. */
  grouped: boolean;
  /** Whether its task has other waiting runs, whose button the row makes room for. */
  many?: boolean;
  oneDecimal?: boolean;
}) {
  return (
    <button
      type="button"
      className={classes("hrq-wait-row", many && "has-runs", lit && "lit", mark)}
      aria-label={placed(runAriaLabel(run, task, elapsed), place)}
      data-run-text={mayReadText ? "" : undefined}
      {...blockHandlers(blockKey)}
    >
      <span className="hrq-wait-task">
        <StatusDot tone="ring" label="waiting" />
        <span className="hrq-priority-slot">{task && <PriorityMark task={task} />}</span>
        <span className="hrq-key">{task?.key || CLOSED_TASK}</span>
        {task && showNames && <span className="hrq-title">{shortName(task)}</span>}
      </span>
      {grouped && <span className="hrq-wait-runs" />}
      {askCells(run, oneDecimal)}
      <span className="hrq-wait-age">{elapsed}</span>
      {place && <span className="hrq-place">{place}</span>}
      <RunTextLines text={text} />
    </button>
  );
});

/**
 * Opens a task's one row to each of its waiting runs. It is a button of its own beside the row, which pressing still
 * opens the first run's details.
 */
export const RunsToggle = memo(function RunsToggle({ taskId, name, count, open, mark, onToggle }: {
  taskId: string;
  name: string;
  count: number;
  open: boolean;
  mark: string;
  onToggle: (taskId: string) => void;
}) {
  return (
    <button
      type="button"
      className={classes("hrq-runs-toggle", open && "open", mark === "hrq-other" && mark)}
      aria-expanded={open}
      aria-label={`${count} runs of ${name}`}
      onClick={() => onToggle(taskId)}
    >
      {count} runs
      <i className="hrq-fin-caret" aria-hidden="true" />
    </button>
  );
});

/** One run of an opened task: its place in line, ask and wait, in the columns of the rows around it. */
export const QueuedRow = memo(function QueuedRow({ run, task, blockKey, lit, mark, elapsed, text, mayReadText, blockHandlers, ahead, table, oneDecimal = false }: Omit<RowProps, "showNames"> & {
  /** How many runs start before it; left out while that is not known. */
  ahead?: number;
  /** Whether the rows around it are a table's, rather than the rail's two lines of Zen. */
  table: boolean;
  oneDecimal?: boolean;
}) {
  const place = placeInLine(ahead);
  return (
    <button
      type="button"
      className={classes(table ? "hrq-wait-row hrq-wait-sub" : "hrq-zen-row hrq-zen-sub", lit && "lit", mark)}
      aria-label={`${runAriaLabel(run, task, elapsed)}. ${place}`}
      data-run-text={mayReadText ? "" : undefined}
      {...blockHandlers(blockKey)}
    >
      <span className="hrq-queued-place">{place}</span>
      {table ? (
        <>
          <span className="hrq-wait-runs" />
          {askCells(run, oneDecimal)}
        </>
      ) : (
        <span className="hrq-queued-ask">{ask1(run.demand.cpu)} CPU · {ask1(run.demand.memoryBytes / 2 ** 30)} GB</span>
      )}
      <span className={table ? "hrq-wait-age" : "hrq-zen-age"}>{elapsed}</span>
      <RunTextLines text={text} />
    </button>
  );
});

/** A running or waiting run of Zen. */
export const ZenRow = memo(function ZenRow({ run, task, blockKey, lit, mark, elapsed, showNames, text, mayReadText, blockHandlers, place, supported = false, meters = false, runDisplay = "meters", usage, points, nowAt = 0, paceMs, maxGapMs }: RowProps & UseProps & { meters?: boolean }) {
  const running = run.state === "running";
  const ended = run.exitedAt !== undefined;
  const metered = running && supported && meters;
  const cpuOver = usage?.cpu != null && usage.cpu > run.demand.cpu;
  const memoryOver = usage?.memoryBytes != null && usage.memoryBytes > run.demand.memoryBytes;
  return (
    <button
      type="button"
      className={classes("hrq-zen-row", running && "is-running", mark, lit && "lit", ended && "hrq-ended")}
      aria-label={placed(runAriaLabel(run, task, elapsed, usage, supported), place)}
      data-run-text={mayReadText && !ended ? "" : undefined}
      {...blockHandlers(blockKey)}
    >
      <span className="hrq-zen-main">
        <StatusDot tone={runTone(run)} label={runStatusWord(run)} />
        <span className="hrq-priority-slot">{task && <PriorityMark task={task} />}</span>
        <span className="hrq-key">{task?.key || CLOSED_TASK}</span>
        {showNames && <span className="hrq-zen-title">{task ? shortName(task) : CLOSED_TASK}</span>}
        {skippedWait(run) && <SkipMark />}
      </span>
      <span className="hrq-zen-age">{ended ? ENDED : elapsed}</span>
      <span className={classes("hrq-zen-use", metered && "is-meter")}>
        {metered ? (
          <RunPair run={run} usage={usage} points={points} nowAt={nowAt} mode={runDisplay} paceMs={paceMs} maxGapMs={maxGapMs} />
        ) : running && supported ? (
          <>
            <span className={cpuOver ? "hrq-zen-over" : ""}>{qty1(usage?.cpu)} CPU</span> ·{" "}
            <span className={memoryOver ? "hrq-zen-over" : ""}>{qty1(usage?.memoryBytes == null ? null : usage.memoryBytes / 2 ** 30)} GB</span>
          </>
        ) : (
          <span>asks {ask1(run.demand.cpu)} CPU · {ask1(run.demand.memoryBytes / 2 ** 30)} GB</span>
        )}
        {place && <span className="hrq-place">{place}</span>}
      </span>
      <RunTextLines text={text} />
    </button>
  );
});

/** A running or waiting run of Tiles. */
export const TileBlock = memo(function TileBlock({ run, task, blockKey, lit, mark, elapsed, showNames, blockHandlers, place, compact, supported = false, runDisplay = "meters", usage, points, nowAt = 0, paceMs, maxGapMs }: RowProps & UseProps & { compact: boolean }) {
  const running = run.state === "running";
  const ended = run.exitedAt !== undefined;
  const hasUse = running && supported;
  return (
    <button
      type="button"
      className={classes("hrq-tile", running ? "run" : "wait", hasUse && "has-use", compact && "is-compact", ended && "hrq-ended", mark, lit && "lit")}
      style={{ flexGrow: Math.max(0.25, gbValue(run.demand.memoryBytes)), flexShrink: 1, flexBasis: 0 }}
      aria-label={placed(runAriaLabel(run, task, elapsed, usage, supported), place)}
      {...blockHandlers(blockKey)}
    >
      <span className="hrq-tile-top">
        <span className="hrq-tile-id">
          <StatusDot tone={runTone(run)} label={runStatusWord(run)} />
          <span className="hrq-priority-slot">{task && <PriorityMark task={task} />}</span>
          <span className="hrq-key">{task?.key || CLOSED_TASK}</span>
        </span>
        <span className="hrq-tile-age">{ended ? ENDED : elapsed}</span>
      </span>
      {showNames && <span className="hrq-tile-name">{task ? shortName(task) : CLOSED_TASK}</span>}
      {hasUse ? (
        <span className="hrq-tile-use" style={pairColumns(run, usage)}>
          <RunPair run={run} usage={usage} points={points} nowAt={nowAt} mode={runDisplay} paceMs={paceMs} maxGapMs={maxGapMs} />
        </span>
      ) : (
        <span className="hrq-tile-bot">
          <span>{round2(run.demand.cpu)} CPU · {memoryLabel(run.demand.memoryBytes)}</span>
          {place && <span className="hrq-place">{place}</span>}
        </span>
      )}
    </button>
  );
});

/** One part of a lane, as CSS lengths. Without `left` it reaches now, the lane's right edge. */
export type LanePart = { left?: string; width: string };

const lanePlace = (left: string | undefined, width: string): { style: CSSProperties; "data-now"?: true } =>
  left === undefined ? { style: { right: 0, width }, "data-now": true } : { style: { left, width } };

/** A running or waiting run of the Timeline. The parts' places come as text, since a new object would rebuild the lane. */
export const LaneRow = memo(function LaneRow({
  run, task, blockKey, lit, mark, elapsed, showNames, blockHandlers, place,
  waitLeft, waitWidth, waitCut, runLeft, runWidth, runCut, blockLeft,
  supported = false, runDisplay = "meters", usage, points, nowAt = 0, paceMs, maxGapMs,
}: RowProps & UseProps & {
  waitLeft?: string;
  /** Left out when the run hardly waited, or its wait ended before the window. */
  waitWidth?: string;
  /** Whether the part began before the window. */
  waitCut: boolean;
  runLeft?: string;
  /** Left out for a waiting run. */
  runWidth?: string;
  runCut?: boolean;
  /** Where the run last could not start at the front; left out when that is outside the window. */
  blockLeft?: string;
}) {
  const ended = run.exitedAt !== undefined;
  const running = run.state === "running";
  const label = placed(runAriaLabel(run, task, elapsed, usage, supported), place);
  // The lane's parts each carry the class; only the label draws the edge's bar.
  const cell = mark === "hrq-edge" ? "hrq-edge hrq-edge-cont" : mark;
  return (
    <div className="hrq-tl-row">
      <span className={classes("hrq-tl-lab", ended && "hrq-ended", mark)}>
        <StatusDot tone={runTone(run)} label={runStatusWord(run)} />
        <span className="hrq-priority-slot">{task && <PriorityMark task={task} />}</span>
        <span className="hrq-key">{task?.key || CLOSED_TASK}</span>
        {showNames && <span className="hrq-tl-name">{task ? shortName(task) : CLOSED_TASK}</span>}
      </span>
      <div className={classes("hrq-trk", cell)}>
        {waitWidth !== undefined && (
          <button
            type="button"
            className={classes("hrq-sg wait", waitCut && "cut", ended && "hrq-ended", lit && "lit")}
            {...lanePlace(waitLeft, waitWidth)}
            aria-label={label}
            {...blockHandlers(blockKey)}
          />
        )}
        {runWidth !== undefined && (
          <button
            type="button"
            className={classes("hrq-sg run", !!runCut && "cut", ended && "hrq-ended", lit && "lit")}
            {...lanePlace(runLeft, runWidth)}
            aria-label={label}
            {...blockHandlers(blockKey)}
          />
        )}
        {blockLeft !== undefined && <span className="hrq-bk" style={{ left: blockLeft }} />}
        <span className="hrq-now" />
      </div>
      {running && supported && (
        <button
          type="button"
          className={classes("hrq-tl-couple", ended && "hrq-ended", cell, lit && "lit")}
          aria-label={label}
          {...blockHandlers(blockKey)}
        >
          <RunPair run={run} usage={usage} points={points} nowAt={nowAt} mode={runDisplay} paceMs={paceMs} maxGapMs={maxGapMs} />
        </button>
      )}
      {place && <span className="hrq-place">{place}</span>}
    </div>
  );
});
