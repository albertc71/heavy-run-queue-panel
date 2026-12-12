import type { PanelProps } from "@infinitary/contracts";
import { Empty } from "@infinitary/ui";
import {
  blockWords,
  UNREADABLE,
  declaredWords,
  deriveLine,
  readWords,
  runAge,
  timeWords,
  triesWords,
} from "../line";
import { priorityOf, useLine, useMinuteClock, useTasks } from "../use-line";
import { RequestGroup } from "../request-group";
import { targets } from "./requests";
import styles from "./line.css";

export default function LineCard({ store, invoke, reads, point }: PanelProps) {
  const line = useLine(store, invoke);
  const tasks = useTasks(reads);
  const now = useMinuteClock();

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
  const groups = targets(tasks.values(), waiting);
  return (
    <div className="hrq-card">
      <style>{styles}</style>
      <div className="hrq-heading">
        <strong>Arrival order</strong>
        <span className="hrq-foot">{readWords(line.at, now)}</span>
      </div>
      <div>
        Waiting runs appear in saved order. Infinitary ranks them by priority, then least memory held by the task,
        then arrival. Open a task’s record for its Run row.
      </div>
      <table className="hrq-table">
        <thead>
          <tr>
            <th>task</th>
            <th>state</th>
            <th>priority</th>
            <th>declared</th>
            <th>age</th>
            <th>tries</th>
          </tr>
        </thead>
        <tbody>
          {[...running, ...exited, ...waiting].map((run) => {
            const task = tasks.get(run.taskId);
            const key = task?.key || run.taskId;
            const isExited = run.exitedAt !== undefined;
            const isRunning = run.state === "running" && !isExited;
            return (
              <tr key={run.rowKey} className={isExited ? "hrq-exited" : undefined}>
                <td>
                  <span className="hrq-key">{key}</span>
                  {task?.title}
                  {task && (
                    <div>
                      <button
                        type="button"
                        className="hrq-record"
                        aria-label={`Open record for ${key}`}
                        onClick={() => void point.openRecord(task.id)}
                      >
                        Open record
                      </button>
                    </div>
                  )}
                  {run.block && <div className="hrq-history">{blockWords(run.block)}</div>}
                </td>
                <td className={isRunning ? "hrq-running" : undefined}>{isExited ? "exited" : run.state}</td>
                <td>{priorityOf(task) ?? "–"}</td>
                <td>{declaredWords(run)}</td>
                <td title={run.exitedAt !== undefined ? `Exited at ${timeWords(run.exitedAt)}` : undefined}>
                  {runAge(run, now)}
                </td>
                <td>{triesWords(run)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="hrq-foot">
        Blocks are journal observations, not current status. Age is time waiting, running or since exit.
        Tries count requests since the task last started a run of that size.
      </div>
      {groups.length > 0 && <>
        <div><strong>Task requests</strong> · Review first. Only you can send the editable message to the first mate.</div>
        {groups.map(target => (
          <RequestGroup key={target.signature} target={target} readAt={line.at} invoke={invoke} reads={reads} point={point} />
        ))}
      </>}
    </div>
  );
}
