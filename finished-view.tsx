import { MicroLabel, StatusDot } from "@infinitary/ui";
import { Fragment, useMemo, useState } from "react";
import type { useRunPopover } from "./blocks.tsx";
import {
  type FinishedView,
  RAIL_FINISHED_ROWS,
  type TaskRow,
  TASK_ROW_RUNS,
  finishedByTask,
  longestLabel,
  longestWaitSentence,
  peakPair,
  peakSentence,
  peakShare,
  ranLabel,
  showAllFinished,
  showAllTaskRuns,
  typicalShare,
  waitedLabel,
} from "./finished.ts";
import { type Focus, NO_FOCUS, focusClass } from "./focus.ts";
import type { Ended } from "./line.ts";
import type { TaskInfo } from "./use-line.ts";
import { CLOSED_TASK, ask1, clock, shortName } from "./words.ts";

/** Keys of finished rows share the popover with run keys, so each starts with what tells them apart. */
export const finishedKey = (run: Ended) => `done:${run.id}`;

/**
 * The runs one surface can draw: the rail's newest few, or all of them in the full list. A full list that groups by task
 * draws only the opened tasks' runs, but still answers for the rest: details whose row is not drawn close themselves.
 */
export function shownFinished(view: FinishedView | null, wide: boolean): Ended[] {
  return !view ? [] : wide ? view.runs : view.runs.slice(0, RAIL_FINISHED_ROWS);
}

export function finishedAriaLabel(run: Ended, task: TaskInfo | undefined): string {
  const { peak, ask } = peakPair(run);
  const peakText = run.peakBytes === undefined ? `No memory reading, ${ask} GB asked` : `Peak ${peak} of ${ask} GB asked`;
  return [task?.key || CLOSED_TASK, task?.title, `Finished at ${clock(run.left)}`, `Ran ${ranLabel(run)}`, `Waited ${waitedLabel(run)}`, peakText]
    .filter(Boolean).join(". ");
}

/** The group row's name: the facts its visible cells show, then what pressing it does. */
function groupLabel(key: string, title: string | undefined, row: TaskRow, pair: { peak: string; ask: string }, open: boolean): string {
  const peak = row.typicalPeakBytes === undefined ? `No memory reading, ${pair.ask} GB asked` : `Typical peak ${pair.peak} of ${pair.ask} GB asked`;
  return [
    key, title, `${row.runs.length} finished ${row.runs.length === 1 ? "run" : "runs"}, the last ended at ${clock(row.lastEnded)}`, `Longest wait ${longestLabel(row.longestWaitMs)}`, peak,
    open ? "Press to hide its runs" : "Press to show its newest runs",
  ].filter(Boolean).join(". ");
}

type Opened = ReadonlyMap<string, "newest" | "all">;

/** A task's typical peak against its typical ask, in the columns a run's own numbers take. */
function typicalPair(row: TaskRow): { peak: string; ask: string } {
  return {
    peak: row.typicalPeakBytes === undefined ? "—" : ask1(row.typicalPeakBytes / 2 ** 30),
    ask: ask1(row.typicalAskBytes / 2 ** 30),
  };
}

/** The full list for a window over an hour: one row per task, newest first; a task opens to its newest runs, then to all. */
function TaskRows({ runs, tasks, showNames, activeKey, blockHandlers, dismiss, focus }: {
  runs: Ended[];
  tasks: Map<string, TaskInfo>;
  showNames: boolean;
  activeKey: string | null;
  blockHandlers: ReturnType<typeof useRunPopover>["blockHandlers"];
  dismiss: () => void;
  focus: Focus;
}) {
  const rows = useMemo(() => finishedByTask(runs), [runs]);
  const [opened, setOpened] = useState<Opened>(new Map());
  const toggle = (taskId: string) => {
    // Closing a task removes its run rows, and details open on one of them with them.
    if (opened.has(taskId) && activeKey?.startsWith("done:") && runs.some((run) => run.taskId === taskId && finishedKey(run) === activeKey)) dismiss();
    setOpened((prior) => {
      const next = new Map(prior);
      if (next.has(taskId)) next.delete(taskId);
      else next.set(taskId, "newest");
      return next;
    });
  };
  const showAll = (taskId: string) => setOpened((prior) => new Map(prior).set(taskId, "all"));
  return (
    <div className="hrq-fin-rows is-tasks">
      <div className="hrq-fin-head" aria-hidden="true">
        <span className="hrq-fin-task">Task</span>
        <span>Last ended</span>
        <span>Runs</span>
        <span>Longest wait</span>
        <span className="hrq-fin-peak">Typical peak / ask · GB</span>
      </div>
      {rows.map((row) => {
        const task = tasks.get(row.taskId);
        const key = task?.key || CLOSED_TASK;
        const mode = opened.get(row.taskId);
        const pair = typicalPair(row);
        const share = typicalShare(row);
        const drawn = mode === "all" ? row.runs : mode === "newest" ? row.runs.slice(0, TASK_ROW_RUNS) : [];
        return (
          <Fragment key={row.taskId}>
            <button
              type="button"
              className={`hrq-fin-row hrq-fin-grp${mode ? " open" : ""} ${focusClass(focus, row.taskId)}`.trimEnd()}
              aria-expanded={!!mode}
              aria-label={groupLabel(key, task?.title, row, pair, !!mode)}
              onClick={() => toggle(row.taskId)}
            >
              <span className="hrq-fin-task">
                <i className="hrq-fin-caret" aria-hidden="true" />
                <span className="hrq-key">{key}</span>
                {showNames && task && <span className="hrq-title">{shortName(task)}</span>}
              </span>
              <span className="hrq-fin-time">{clock(row.lastEnded)}</span>
              <span className="hrq-fin-count">{row.runs.length}</span>
              <span className="hrq-fin-time">{longestLabel(row.longestWaitMs)}</span>
              <span className="hrq-fin-use">
                <span className="hrq-fin-bar" aria-hidden="true">
                  {share !== undefined && <i className={share > 1 ? "excess" : undefined} style={{ width: `${Math.min(100, share * 100)}%` }} />}
                </span>
                <span className="hrq-fin-num">{pair.peak} / {pair.ask}</span>
              </span>
            </button>
            {drawn.map((run) => {
              const runKey = finishedKey(run);
              const own = peakPair(run);
              const ownShare = peakShare(run);
              return (
                <button
                  key={runKey}
                  type="button"
                  className={`hrq-fin-row hrq-fin-sub${activeKey === runKey ? " lit" : ""} ${focusClass(focus, run.taskId)}`.trimEnd()}
                  aria-label={finishedAriaLabel(run, task)}
                  {...blockHandlers(runKey)}
                >
                  <span className="hrq-fin-task">
                    <StatusDot tone="idle" label="finished" />
                    <span className="hrq-fin-ran">ran {ranLabel(run)}</span>
                  </span>
                  <span className="hrq-fin-time">{clock(run.left)}</span>
                  <span />
                  <span className="hrq-fin-time">{waitedLabel(run)}</span>
                  <span className="hrq-fin-use">
                    <span className="hrq-fin-bar" aria-hidden="true">
                      {ownShare !== undefined && <i className={ownShare > 1 ? "excess" : undefined} style={{ width: `${Math.min(100, ownShare * 100)}%` }} />}
                    </span>
                    <span className="hrq-fin-num">{own.peak} / {own.ask}</span>
                  </span>
                </button>
              );
            })}
            {mode === "newest" && row.runs.length > drawn.length && (
              <button type="button" className="hrq-more hrq-fin-all" onClick={() => showAll(row.taskId)}>{showAllTaskRuns(row.runs.length, key)}</button>
            )}
          </Fragment>
        );
      })}
    </div>
  );
}

/**
 * Runs that ended within the surface's window, after Waiting. The rail shows the newest few and a link to the full list;
 * the full list shows every one with its name and wait, or, for a window over an hour, one row per task that opens to its
 * runs. Rows open the same details as other runs, without any request to start sooner.
 */
export function FinishedSection({ view, tasks, wide, showNames, activeKey, blockHandlers, dismiss, onShowAll, focus = NO_FOCUS }: {
  view: FinishedView;
  tasks: Map<string, TaskInfo>;
  wide: boolean;
  showNames: boolean;
  activeKey: string | null;
  blockHandlers: ReturnType<typeof useRunPopover>["blockHandlers"];
  dismiss: () => void;
  onShowAll?: () => void;
  focus?: Focus;
}) {
  const grouped = wide && view.longer;
  const rows = shownFinished(view, wide);
  const peak = view.medianPeakPercent === undefined ? undefined : peakSentence(view.medianPeakPercent);
  const longest = wide && view.longestWaitMs !== undefined ? longestWaitSentence(view.longestWaitMs) : undefined;
  return (
    <div role="region" className={`hrq-fin${wide ? " is-wide" : ""}${wide && showNames ? " has-names" : ""}`} aria-label="Finished runs">
      <div className="hrq-sec-head">
        <MicroLabel count={view.runs.length}>Finished</MicroLabel>
        <span className="hrq-sec-order">· {view.span}</span>
      </div>
      {(peak || longest) && (
        <p className="hrq-fin-sum">
          {peak && <>{peak[0]}<b>{peak[1]}</b>{peak[2]}</>}{peak && longest && " "}{longest}
        </p>
      )}
      {grouped ? (
        <TaskRows runs={view.runs} tasks={tasks} showNames={showNames} activeKey={activeKey} blockHandlers={blockHandlers} dismiss={dismiss} focus={focus} />
      ) : (
        <div className="hrq-fin-rows">
          <div className="hrq-fin-head" aria-hidden="true">
            <span className="hrq-fin-task">Task</span>
            <span>Ran</span>
            {wide && <span>Waited</span>}
            <span className="hrq-fin-peak">Peak / ask · GB</span>
          </div>
          {rows.map((run) => {
            const key = finishedKey(run);
            const task = tasks.get(run.taskId);
            const pair = peakPair(run);
            const share = peakShare(run);
            return (
              <button
                key={key}
                type="button"
                className={`hrq-fin-row${activeKey === key ? " lit" : ""} ${focusClass(focus, run.taskId)}`.trimEnd()}
                aria-label={finishedAriaLabel(run, task)}
                {...blockHandlers(key)}
              >
                <span className="hrq-fin-task">
                  <StatusDot tone="idle" label="finished" />
                  <span className="hrq-key">{task?.key || CLOSED_TASK}</span>
                  {wide && showNames && task && <span className="hrq-title">{shortName(task)}</span>}
                </span>
                <span className="hrq-fin-time">{ranLabel(run)}</span>
                {wide && <span className="hrq-fin-time">{waitedLabel(run)}</span>}
                <span className="hrq-fin-use">
                  <span className="hrq-fin-bar" aria-hidden="true">
                    {share !== undefined && <i className={share > 1 ? "excess" : undefined} style={{ width: `${Math.min(100, share * 100)}%` }} />}
                  </span>
                  <span className="hrq-fin-num">{pair.peak} / {pair.ask}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
      {!wide && onShowAll && view.runs.length > rows.length && (
        <button type="button" className="hrq-more" onClick={onShowAll}>{showAllFinished(view.runs.length)}</button>
      )}
    </div>
  );
}
