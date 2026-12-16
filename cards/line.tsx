import type { PanelProps } from "@infinitary/contracts";
import { Empty, PanelTaskKeyText, useMinute } from "@infinitary/ui";
import { Fragment, useRef } from "react";
import { BlockView } from "../blocks.tsx";
import { type Group, byTask, openSince, sections } from "../line.ts";
import { PriorityMark } from "../priority-mark.tsx";
import styles from "../queue.css";
import { type TaskInfo, useComputerSize, useLine, useTasks, useViewSetting } from "../use-line.ts";
import {
  CLOSED_TASK,
  ENDED,
  NOTHING_RUNNING,
  NOTHING_WAITING,
  READING,
  UNREADABLE,
  activeViewFor,
  age,
  notes,
  size,
  staleLabel,
} from "../words.ts";
import { useAsk } from "./ask.tsx";
import { type Target, targets } from "./requests.ts";

type Host = Pick<PanelProps, "invoke" | "reads" | "point">;

function TaskBlock({ group, task, target, now, host }: {
  group: Group;
  task?: TaskInfo;
  target?: Target;
  now: number;
  host: Host;
}) {
  const { button, review } = useAsk(target, host);
  const closed = task?.status === "done" || task?.status === "dropped";
  return (
    <li className={group.runs[0].exitedAt === undefined ? "hrq-task" : "hrq-task hrq-ended"}>
      <span className="hrq-slot">{task && <PriorityMark task={task} />}</span>
      <span className="hrq-name">
        <span className="hrq-key">
          {task ? (
            <PanelTaskKeyText
              text={task.key}
              taskOf={(key) => (key === task.key ? task.id : undefined)}
              point={host.point}
              look="quiet"
            />
          ) : CLOSED_TASK}
        </span>
        {" "}{task?.title}
      </span>
      {group.runs.map((run, index) => (
        <Fragment key={run.id ?? index}>
          <span className="hrq-size">{size(run.demand)}</span>
          <span className="hrq-time">{run.exitedAt === undefined ? age(now - openSince(run)) : ENDED}</span>
          {index === 0 && <span className="hrq-button">{button}</span>}
        </Fragment>
      ))}
      {group.runs.map((run, index) => notes(run).length > 0 && (
        <span key={run.id ?? index} className="hrq-note">
          {group.runs.length > 1 && `${size(run.demand)}: `}{notes(run).join(" ")}
        </span>
      ))}
      {closed && <span className="hrq-note">This task is closed, but its run still has a place here.</span>}
      {review}
    </li>
  );
}

/** time names what each run's time counts from: its start under Running, joining the line under Waiting. */
function Heading({ name, count, order, time }: { name: string; count: number; order?: string; time: string }) {
  return (
    <div className="hrq-task hrq-heading">
      <h3>{name} <b>{count}</b>{order && <small> · {order}</small>}</h3>
      <span className="hrq-size">asked for</span>
      <span>{time}</span>
    </div>
  );
}

export default function LineCard({ store, invoke, reads, point }: PanelProps) {
  const line = useLine({ store, invoke });
  const runs = line && "runs" in line ? line.runs : [];
  const tasks = useTasks(reads, runs.map((run) => run.taskId));
  const now = useMinute();
  const viewSetting = useViewSetting(store);
  const mode = activeViewFor(viewSetting, "list");
  const unreadable = !!line && "unreadable" in line;
  const computer = useComputerSize(reads, mode === "room" && !unreadable && runs.length > 0);
  const { live, ended, waiting } = sections(runs);
  const asks = new Map(targets(tasks.values(), waiting).map((target) => [target.task.id, target]));
  const stale = line ? staleLabel(line.at, now) : undefined;
  const cardRoot = useRef<HTMLDivElement>(null);

  const list = (groups: Group[], canAsk = false) => (
    <ul>
      {groups.map((group) => (
        <TaskBlock
          key={group.taskId}
          group={group}
          task={tasks.get(group.taskId)}
          target={canAsk ? asks.get(group.taskId) : undefined}
          now={now}
          host={{ invoke, reads, point }}
        />
      ))}
    </ul>
  );
  return (
    <div className="hrq-card" ref={cardRoot}>
      <style>{styles}</style>
      {!line ? <Empty>{READING}</Empty> : "unreadable" in line ? <Empty>{UNREADABLE}</Empty> : !runs.length ? <Empty>No heavy runs right now</Empty> : mode === "table" ? (
        <>
          <p>Heavy runs, such as builds and test suites, take turns so this computer keeps enough processors and memory free. When there is room, urgent tasks go first, then tasks using the least memory, then the longest wait.</p>
          <Heading name="Running" count={live.length} time="running for" />
          {live.length + ended.length ? (
            <>
              {live.length > 0 && list(byTask(live))}
              {ended.length > 0 && list(byTask(ended))}
            </>
          ) : <Empty>{NOTHING_RUNNING}</Empty>}
          <Heading name="Waiting" count={waiting.length} order="longest wait first" time="waiting for" />
          {waiting.length ? list(byTask(waiting), true) : <Empty>{NOTHING_WAITING}</Empty>}
        </>
      ) : (
        <BlockView
          mode={mode}
          rail={false}
          runs={runs}
          tasks={tasks}
          now={now}
          readAt={line.at ?? now}
          computer={computer}
          point={point}
          asks={asks}
          askHost={{ invoke, reads, point }}
          rootRef={cardRoot}
        />
      )}
      {stale && <p className="hrq-note">{stale}</p>}
    </div>
  );
}
