import type { PanelProps } from "@infinitary/contracts";
import { Button, Empty, PanelTaskKeyText, useMinute } from "@infinitary/ui";
import { Fragment, type RefObject, useRef, useState } from "react";
import { BlockView, RunDetails, mapRunKeys, useRunPopover } from "../blocks.tsx";
import { type Group, type LiveUsage, type Run, byTask, openSince, sections } from "../line.ts";
import { PriorityMark } from "../priority-mark.tsx";
import styles from "../queue.css";
import { RunMath, SurfaceDisplayEditor, TotalHeader } from "../usage-views.tsx";
import {
  type ComputerResources,
  type TaskInfo,
  useComputerResources,
  useDisplaySettings,
  useLine,
  useLiveUsage,
  useTasks,
  useViewSetting,
} from "../use-line.ts";
import {
  CLOSED_TASK,
  DEFAULT_SURFACE_DISPLAY,
  DISPLAY_KEY,
  type DisplaySettings,
  ENDED,
  NOTHING_RUNNING,
  NOTHING_WAITING,
  READING,
  type SurfaceDisplaySetting,
  type SurfaceName,
  UNREADABLE,
  VIEW_KEY,
  VIEW_OPTIONS,
  type ViewSetting,
  WHERE_OPTIONS,
  activeViewFor,
  age,
  gbValue,
  notes,
  qtyDetail,
  round2,
  size,
  staleLabel,
} from "../words.ts";
import { useAsk } from "./ask.tsx";
import { type Target, targets } from "./requests.ts";

type Host = Pick<PanelProps, "invoke" | "reads" | "point">;

function TaskBlock({ group, task, target, now, showName, host }: {
  group: Group;
  task?: TaskInfo;
  target?: Target;
  now: number;
  showName: boolean;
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
        {showName && task?.title ? ` ${task.title}` : ""}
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

function ListTable({ runs, tasks, asks, now, readAt, computer, display, liveUsage, host, rootRef }: {
  runs: Run[];
  tasks: Map<string, TaskInfo>;
  asks: Map<string, Target>;
  now: number;
  readAt: number;
  computer: ComputerResources | null;
  display: SurfaceDisplaySetting;
  liveUsage: LiveUsage | null;
  host: Host;
  rootRef: RefObject<HTMLDivElement | null>;
}) {
  const { live, ended, waiting } = sections(runs);
  const running = display.showEnded ? [...live, ...ended] : live;
  const { keysByRun, runsByKey } = mapRunKeys(runs);
  const areaRef = useRef<HTMLDivElement>(null);

  const supported = liveUsage === null ? true : liveUsage.supported;
  const usageByRun = liveUsage?.runs ?? {};
  const historyByRun = liveUsage?.history ?? {};
  const nowAt = liveUsage?.at ?? readAt;
  const compact = display.runDisplay === "compact";

  const { activeKey, pinned, tipRef, blockHandlers } = useRunPopover({
    rail: false,
    rootRef,
    areaRef,
    validKey: (key) => (key && runsByKey.has(key) ? key : null),
    deps: [runs, tasks, computer, display, liveUsage],
  });

  const renderRunningList = (groups: Group[]) => (
    <ul>
      {groups.map((group) => {
        const task = tasks.get(group.taskId);
        const closed = task?.status === "done" || task?.status === "dropped";
        return (
          <li key={group.taskId} className={group.runs[0].exitedAt === undefined ? "hrq-task hrq-task-live" : "hrq-task hrq-task-live hrq-ended"}>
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
              {display.showNames && task?.title ? ` ${task.title}` : ""}
            </span>
            <div className="hrq-live-runs">
              {group.runs.map((run) => {
                const blockKey = keysByRun.get(run)!;
                const usage = run.id ? usageByRun[run.id] : undefined;
                const points = run.id ? historyByRun[run.id] : undefined;
                const lit = activeKey === blockKey;
                const cpuText = usage?.cpu != null ? `${qtyDetail(usage.cpu)} CPU` : "CPU unavailable";
                const ramText = usage?.memoryBytes != null ? `${qtyDetail(gbValue(usage.memoryBytes))} GB` : "RAM unavailable";
                return (
                  <button
                    key={blockKey}
                    type="button"
                    className={`hrq-rrow${compact ? " is-compact" : ""}${lit ? " lit" : ""}`}
                    aria-label={`${task?.key || CLOSED_TASK} run. Asked for ${size(run.demand)}. ${supported ? `Now ${cpuText} and ${ramText}` : ""}`}
                    {...blockHandlers(blockKey)}
                  >
                    <span className="hrq-rrow-pid">
                      <span className="hrq-key">{run.exitedAt === undefined ? "run" : ENDED}</span>
                    </span>
                    {supported ? (
                      <>
                        <RunMath
                          mode={display.runDisplay}
                          value={usage?.cpu ?? null}
                          asked={run.demand.cpu}
                          points={points}
                          metric="cpu"
                          nowAt={nowAt}
                        />
                        <RunMath
                          mode={display.runDisplay}
                          value={usage?.memoryBytes != null ? usage.memoryBytes / 2 ** 30 : null}
                          asked={run.demand.memoryBytes / 2 ** 30}
                          points={points}
                          metric="ram"
                          nowAt={nowAt}
                        />
                      </>
                    ) : (
                      <>
                        <span className="hrq-math-num"><i>{round2(run.demand.cpu)} CPU</i></span>
                        <span className="hrq-math-num"><i>{round2(gbValue(run.demand.memoryBytes))} GB</i></span>
                      </>
                    )}
                    <span className="hrq-rrow-age">{run.exitedAt === undefined ? age(now - openSince(run)) : ENDED}</span>
                  </button>
                );
              })}
            </div>
            {group.runs.map((run, index) => notes(run).length > 0 && (
              <span key={run.id ?? index} className="hrq-note">
                {group.runs.length > 1 && `${size(run.demand)}: `}{notes(run).join(" ")}
              </span>
            ))}
            {closed && <span className="hrq-note">This task is closed, but its run still has a place here.</span>}
          </li>
        );
      })}
    </ul>
  );

  const waitingList = (groups: Group[]) => (
    <ul>
      {groups.map((group) => (
        <TaskBlock
          key={group.taskId}
          group={group}
          task={tasks.get(group.taskId)}
          target={asks.get(group.taskId)}
          now={now}
          showName={display.showNames}
          host={host}
        />
      ))}
    </ul>
  );

  const displayRun = activeKey ? runsByKey.get(activeKey) : undefined;
  return (
    <div ref={areaRef} className="hrq-tbl-wrap">
      {display.showGuide && (
        <p>Heavy runs, such as builds and test suites, take turns so this computer keeps enough processors and memory free. When there is room, urgent tasks go first, then tasks using the least memory, then the longest wait.</p>
      )}
      <div className="hrq-task hrq-heading hrq-heading-live">
        <h3>Running <b>{live.length}</b></h3>
        {supported ? (
          <>
            <span>CPU</span>
            <span>{compact ? "RAM" : "RAM · GB"}</span>
          </>
        ) : (
          <span className="hrq-size">asked for</span>
        )}
        <span>Time</span>
      </div>
      {running.length ? (
        <>
          {live.length > 0 && renderRunningList(byTask(live))}
          {display.showEnded && ended.length > 0 && renderRunningList(byTask(ended))}
        </>
      ) : <Empty>{NOTHING_RUNNING}</Empty>}
      {display.showWaiting ? (
        <>
          <Heading name="Waiting" count={waiting.length} order={display.showGuide ? "longest wait first" : undefined} time="waiting for" />
          {waiting.length ? waitingList(byTask(waiting)) : <Empty>{NOTHING_WAITING}</Empty>}
        </>
      ) : running.length === 0 && waiting.length > 0 ? (
        <Empty>Waiting runs hidden ({waiting.length})</Empty>
      ) : null}
      {displayRun && (
        <div ref={tipRef} className={`hrq-tip wide${pinned ? " pin" : ""}`} role={pinned ? "dialog" : "status"}>
          <RunDetails
            run={displayRun}
            task={tasks.get(displayRun.taskId)}
            now={now}
            computer={computer}
            usage={displayRun.id ? usageByRun[displayRun.id] : undefined}
            supported={supported}
            pinned={pinned}
            rail={false}
            point={host.point}
            target={asks.get(displayRun.taskId)}
            askHost={host}
          />
        </div>
      )}
    </div>
  );
}

export default function LineCard({ store, invoke, reads, point }: PanelProps) {
  const line = useLine({ store, invoke });
  const runs = line && "runs" in line ? line.runs : [];
  const tasks = useTasks(reads, runs.map((run) => run.taskId));
  const now = useMinute();
  const viewSetting = useViewSetting(store);
  const displaySettings = useDisplaySettings(store);
  const display = displaySettings.list;
  const mode = activeViewFor(viewSetting, "list");
  const unreadable = !!line && "unreadable" in line;
  const { live, ended, waiting } = sections(runs);

  const hasRunning = live.length + ended.length > 0;
  const liveUsage = useLiveUsage(invoke, !unreadable && hasRunning);
  const computer = useComputerResources(
    reads,
    !unreadable && runs.length > 0 && (mode === "room" || display.totalScope === "computer"),
  );

  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [editSurface, setEditSurface] = useState<SurfaceName>("list");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);

  const saveView = async (next: ViewSetting) => {
    if (saving) return;
    setSaving(true);
    setSaveError(false);
    try {
      await store.set(VIEW_KEY, next);
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  const saveDisplay = async (next: DisplaySettings) => {
    if (saving) return;
    setSaving(true);
    setSaveError(false);
    try {
      await store.set(DISPLAY_KEY, next);
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  const asks = new Map(targets(tasks.values(), waiting).map((target) => [target.task.id, target]));
  const stale = line ? staleLabel(line.at, now) : undefined;
  const cardRoot = useRef<HTMLDivElement>(null);
  const usageByRun = liveUsage?.runs ?? {};

  return (
    <div className="hrq-card" ref={cardRoot}>
      <style>{styles}</style>
      {line && !unreadable && (
        <div className="hrq-card-top">
          {runs.length > 0 ? (
            <TotalHeader
              scope={display.totalScope}
              computer={computer}
              runs={runs}
              usageByRunId={usageByRun}
            />
          ) : <span />}
          <Button
            size="sm"
            variant="secondary"
            aria-expanded={customizeOpen}
            onClick={() => setCustomizeOpen((open) => !open)}
          >
            {customizeOpen ? "Done customizing" : "Customize"}
          </Button>
        </div>
      )}

      {customizeOpen && (
        <section className="hrq-customize" aria-label="Customize queue display">
          <div className="hrq-cust-head">
            <div className="hrq-menu-tabs" role="tablist" aria-label="Surface to customize">
              <button
                type="button"
                role="tab"
                aria-selected={editSurface === "list"}
                onClick={() => setEditSurface("list")}
              >
                Full list
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={editSurface === "rail"}
                onClick={() => setEditSurface("rail")}
              >
                Rail
              </button>
            </div>
            <Button
              size="sm"
              variant="secondary"
              disabled={saving}
              onClick={() => {
                const chosen = displaySettings[editSurface];
                void saveDisplay({ rail: { ...chosen }, list: { ...chosen } });
              }}
            >
              Apply to both
            </Button>
          </div>

          <div className="hrq-cust-views">
            <div className="hrq-disp-sec">
              <div className="hrq-menu-label">View</div>
              <div className="hrq-seg-pills" role="group" aria-label="Queue view">
                {VIEW_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={viewSetting.view === opt.id}
                    disabled={saving}
                    onClick={() => void saveView({ view: opt.id, where: viewSetting.where })}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="hrq-disp-sec">
              <div className="hrq-menu-label">Show in</div>
              <div className="hrq-seg-pills" role="group" aria-label="Where block view shows">
                {WHERE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={viewSetting.where === opt.id}
                    disabled={saving}
                    onClick={() => void saveView({ view: viewSetting.view, where: opt.id })}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <SurfaceDisplayEditor
            surface={editSurface}
            setting={displaySettings[editSurface]}
            saving={saving}
            onChange={(nextSurface) => void saveDisplay({ ...displaySettings, [editSurface]: nextSurface })}
            onReset={() => void saveDisplay({ ...displaySettings, [editSurface]: { ...DEFAULT_SURFACE_DISPLAY } })}
          />
          {saveError && <small role="alert" className="hrq-menu-error">Couldn’t save. Try again.</small>}
        </section>
      )}

      {!line ? <Empty>{READING}</Empty> : unreadable ? <Empty>{UNREADABLE}</Empty> : !runs.length ? <Empty>No heavy runs right now</Empty> : mode === "table" ? (
        <ListTable
          runs={runs}
          tasks={tasks}
          asks={asks}
          now={now}
          readAt={line.at ?? now}
          computer={computer}
          display={display}
          liveUsage={liveUsage}
          host={{ invoke, reads, point }}
          rootRef={cardRoot}
        />
      ) : (
        <BlockView
          mode={mode}
          rail={false}
          runs={runs}
          tasks={tasks}
          now={now}
          readAt={line.at ?? now}
          reads={reads}
          point={point}
          display={display}
          liveUsage={liveUsage}
          computer={computer}
          asks={asks}
          askHost={{ invoke, reads, point }}
          rootRef={cardRoot}
        />
      )}
      {stale && <p className="hrq-note">{stale}</p>}
    </div>
  );
}
