import type { PanelProps } from "@infinitary/contracts";
import { Empty, PanelTaskKeyText } from "@infinitary/ui";
import {
  type LineRun,
  blockWords,
  UNREADABLE,
  declaredWords,
  deriveLine,
  readWords,
  runAge,
  timeWords,
  triesWords,
} from "../line";
import { type TaskInfo, useLine, useMinuteClock, useTasks } from "../use-line";
import { PriorityMark } from "../priority-mark";
import { useDrafts, useRequest } from "../request-group";
import { type Target, requestRows } from "./requests";
import styles from "./line.css";

type RowProps = Pick<PanelProps, "invoke" | "reads" | "point"> & {
  run: LineRun;
  task: TaskInfo | undefined;
  target: Target | undefined;
  drafts: ReturnType<typeof useDrafts>;
  readAt: number;
  now: number;
};

function RunRow({ run, task, target, drafts, readAt, now, invoke, reads, point }: RowProps) {
  const { actions, below, shown } = useRequest(target, readAt, drafts, { invoke, reads, point });
  const key = task?.key || run.taskId;
  const isExited = run.exitedAt !== undefined;
  const isRunning = run.state === "running" && !isExited;
  return (
    <>
      <tr className={isExited ? "hrq-exited" : undefined}>
        <td>
          <div className="hrq-line">
            <span className="hrq-who">
              <span className="hrq-mark">{task && <PriorityMark task={task} />}</span>
              <span className="hrq-key">
                {task ? (
                  <PanelTaskKeyText
                    text={key}
                    // Only this row's own task: a key is never looked up across rows.
                    taskOf={written => written === task.key ? task.id : undefined}
                    point={point}
                    look="quiet"
                  />
                ) : key}
              </span>
              <span className="hrq-title">{task?.title}</span>
            </span>
            {actions}
          </div>
          {run.block && <div className="hrq-history">{blockWords(run.block)}</div>}
        </td>
        <td className={isRunning ? "hrq-running" : undefined}>{isExited ? "exited" : run.state}</td>
        <td>{declaredWords(run)}</td>
        <td data-label="age" title={run.exitedAt !== undefined ? `Exited at ${timeWords(run.exitedAt)}` : undefined}>
          {runAge(run, now)}
        </td>
        <td data-label="tries" className={run.tries === undefined ? "hrq-none" : undefined}>{triesWords(run)}</td>
      </tr>
      {/* Stays mounted on a row with buttons, so its notice is announced; a notice outlives them. */}
      {(target || shown) && (
        <tr className={shown ? "hrq-below" : "hrq-below hrq-quiet"}>
          <td colSpan={5}>{below}</td>
        </tr>
      )}
    </>
  );
}

export default function LineCard({ store, invoke, reads, point }: PanelProps) {
  const line = useLine(store, invoke);
  const tasks = useTasks(reads);
  const now = useMinuteClock();
  const drafts = useDrafts();

  if (line === null) {
    return (
      <div className="hrq-card">
        <style>{styles}</style>
        <Empty>No reading of the line yet</Empty>
      </div>
    );
  }
  if ("unreadable" in line) {
    return (
      <div className="hrq-card">
        <style>{styles}</style>
        <Empty>{UNREADABLE}</Empty>
        <div className="hrq-note">Its saved file can't be read or has changed shape after an app update.</div>
      </div>
    );
  }
  if (line.runs.length === 0) {
    return (
      <div className="hrq-card">
        <style>{styles}</style>
        <Empty>No heavy runs in line</Empty>
        <div className="hrq-foot">{readWords(line.at, now)}</div>
      </div>
    );
  }

  const { running, exited, waiting } = deriveLine(line.runs);
  const requests = requestRows(tasks.values(), waiting);
  return (
    <div className="hrq-card">
      <style>{styles}</style>
      <div className="hrq-heading">
        <strong>Arrival order</strong>
        <span className="hrq-foot">{readWords(line.at, now)}</span>
      </div>
      <div>
        Waiting runs appear in saved order. Infinitary ranks them by priority, then least memory held by the task,
        then arrival. Click a task key for its record and Run row. Requests review first and only draft a message you
        send.
      </div>
      <table className="hrq-table">
        <thead>
          <tr>
            <th>task</th>
            <th>state</th>
            <th>declared</th>
            <th>age</th>
            <th>tries</th>
          </tr>
        </thead>
        <tbody>
          {[...running, ...exited, ...waiting].map((run) => (
            <RunRow
              key={run.rowKey}
              run={run}
              task={tasks.get(run.taskId)}
              target={run.id ? requests.get(run.id) : undefined}
              drafts={drafts}
              readAt={line.at}
              now={now}
              invoke={invoke}
              reads={reads}
              point={point}
            />
          ))}
        </tbody>
      </table>
      <div className="hrq-foot">
        Blocks are journal observations, not current status. Age is time waiting, running or since exit.
        Tries count requests since the task last started a run of that size.
      </div>
    </div>
  );
}
