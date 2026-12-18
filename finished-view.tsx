import { MicroLabel, StatusDot } from "@infinitary/ui";
import type { useRunPopover } from "./blocks.tsx";
import {
  type FinishedView,
  RAIL_FINISHED_ROWS,
  longestWaitSentence,
  peakPair,
  peakSentence,
  peakShare,
  ranLabel,
  showAllFinished,
  waitedLabel,
} from "./finished.ts";
import { type Focus, NO_FOCUS, focusClass } from "./focus.ts";
import type { Ended } from "./line.ts";
import type { TaskInfo } from "./use-line.ts";
import { CLOSED_TASK, shortName } from "./words.ts";

/** Keys of finished rows share the popover with run keys, so each starts with what tells them apart. */
export const finishedKey = (run: Ended) => `done:${run.id}`;

/** The runs one surface draws: the rail's newest few, or all of them in the full list. */
export function shownFinished(view: FinishedView | null, wide: boolean): Ended[] {
  return !view ? [] : wide ? view.runs : view.runs.slice(0, RAIL_FINISHED_ROWS);
}

export function finishedAriaLabel(run: Ended, task: TaskInfo | undefined): string {
  const { peak, ask } = peakPair(run);
  const peakText = run.peakBytes === undefined ? "No memory reading" : `Peak ${peak} of ${ask} GB asked`;
  return [task?.key || CLOSED_TASK, task?.title, "Finished", `Ran ${ranLabel(run)}`, `Waited ${waitedLabel(run)}`, peakText]
    .filter(Boolean).join(". ");
}

/**
 * The last hour's ended runs, after Waiting. The rail shows the newest few and a link to the full list; the full list
 * shows every one with its name and wait. Rows open the same details as other runs, without any request to start sooner.
 */
export function FinishedSection({ view, tasks, wide, showNames, activeKey, blockHandlers, onShowAll, focus = NO_FOCUS }: {
  view: FinishedView;
  tasks: Map<string, TaskInfo>;
  wide: boolean;
  showNames: boolean;
  activeKey: string | null;
  blockHandlers: ReturnType<typeof useRunPopover>["blockHandlers"];
  onShowAll?: () => void;
  focus?: Focus;
}) {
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
      {!wide && onShowAll && view.runs.length > rows.length && (
        <button type="button" className="hrq-more" onClick={onShowAll}>{showAllFinished(view.runs.length)}</button>
      )}
    </div>
  );
}
