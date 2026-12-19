import type { PanelProps } from "@infinitary/contracts";
import { Button, Empty, PanelTaskKeyText, useMinute } from "@infinitary/ui";
import { Fragment, type ReactNode, type RefObject, useCallback, useMemo, useRef, useState } from "react";
import { BlockView, FinishedTip, RunDetails, mapRunKeys, runAriaLabel, useRunPopover } from "../blocks.tsx";
import type { FinishedView } from "../finished.ts";
import { type Focus, focusClass } from "../focus.ts";
import { FocusBoxView } from "../focus-box.tsx";
import { FinishedSection, finishedKey, shownFinished } from "../finished-view.tsx";
import { type Ended, type Group, type LiveUsage, type Run, byTask, openSince, sections } from "../line.ts";
import { PriorityMark } from "../priority-mark.tsx";
import styles from "../queue.css";
import { RunPair, SurfaceDisplayEditor, TotalBars, numberColumns } from "../usage-views.tsx";
import {
  type ComputerResources,
  type ResourceSync,
  type TaskInfo,
  useComputerResources,
  useDisplaySettings,
  useFinishedList,
  useFinishedView,
  useFocus,
  useLine,
  useReadOnEnable,
  useReadingsSupported,
  useRunSections,
  useSurfaceReadings,
  useSurfaceVisible,
  useTasks,
  useViewSetting,
} from "../use-line.ts";
import {
  CLOSED_TASK,
  ENDED,
  NOTHING_RUNNING,
  NOTHING_WAITING,
  READING,
  type MemoryRoom,
  type SurfaceDisplaySetting,
  type SurfaceName,
  UNREADABLE,
  VIEW_KEY,
  VIEW_OPTIONS,
  type ViewSetting,
  WHERE_OPTIONS,
  activeViewFor,
  age,
  copySurfaceDisplay,
  gbValue,
  layersTotals,
  memoryRoom,
  notes,
  round2,
  saveSurfaceDisplay,
  size,
  staleLabel,
} from "../words.ts";
import { type SharedComputer, useAsk } from "./ask.tsx";
import { type Target, taskRequests } from "./requests.ts";

type Host = Pick<PanelProps, "invoke" | "reads" | "point">;
const NO_FINISHED: Ended[] = [];

function TaskBlock({ group, task, target, roomFor, now, showName, host, mark, paceMs, sharedComputer }: {
  group: Group;
  task?: TaskInfo;
  target?: Target;
  roomFor: (computer: ComputerResources | null) => MemoryRoom | null;
  now: number;
  showName: boolean;
  host: Host;
  mark: string;
  paceMs: number;
  sharedComputer: SharedComputer;
}) {
  const { button, review } = useAsk(target, host, roomFor, paceMs, sharedComputer);
  const closed = task?.status === "done" || task?.status === "dropped";
  return (
    <li className={[group.runs[0].exitedAt === undefined ? "hrq-task" : "hrq-task hrq-ended", mark].filter(Boolean).join(" ")}>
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

function ListTable({ runs, tasks, asks, now, readAt, computer: headerComputer, computerActive, resourceSync, display, liveUsage, supported, host, rootRef, finished, focus, focusBox, paceMs }: {
  runs: Run[];
  tasks: Map<string, TaskInfo>;
  asks: Map<string, Target>;
  now: number;
  readAt: number;
  computer: ComputerResources | null;
  computerActive: boolean;
  resourceSync: ResourceSync;
  display: SurfaceDisplaySetting;
  liveUsage: LiveUsage | null;
  supported: boolean;
  host: Host;
  rootRef: RefObject<HTMLDivElement | null>;
  finished: FinishedView | null;
  focus: Focus;
  focusBox: ReactNode;
  paceMs: number;
}) {
  const { live, ended, waiting } = useMemo(() => sections(runs), [runs]);
  const finishedByKey = useMemo(() => new Map(shownFinished(finished, true).map((run) => [finishedKey(run), run])), [finished]);
  const liveGroups = useMemo(() => byTask(live), [live]);
  const endedGroups = useMemo(() => byTask(ended), [ended]);
  const hasRunning = live.length > 0 || (display.showEnded && ended.length > 0);
  const { keysByRun, runsByKey } = useMemo(() => mapRunKeys(runs), [runs]);
  const areaRef = useRef<HTMLDivElement>(null);

  const usageByRun = liveUsage?.runs ?? {};
  const historyByRun = liveUsage?.history ?? {};
  const nowAt = liveUsage?.at ?? readAt;
  // The tables draw no memory bar and take no computer reading for some totals, so a skip's cost counts what the
  // running runs hold from the reading its own box takes once its choices open.
  const roomFor = useCallback(
    (resources: ComputerResources | null) => memoryRoom(display.showEnded ? [...live, ...ended] : live, usageByRun, resources),
    [display.showEnded, live, ended, liveUsage],
  );
  // Without per-run readings the rows hold requests alone, in the wide layout whatever the chosen style.
  const compact = supported && display.runDisplay === "compact";

  const { activeKey, pinned, tipRef, blockHandlers, dismiss } = useRunPopover({
    rail: false,
    rootRef,
    areaRef,
    validKey: (key) => (key && (runsByKey.has(key) || finishedByKey.has(key)) ? key : null),
    deps: [runs, tasks, headerComputer?.cpu, headerComputer?.memoryBytes, display, now, finished],
  });
  // Details give each run's share of this computer, read while they are open if the header total does not.
  const detailsComputer = useComputerResources(host.reads, !computerActive && activeKey !== null, paceMs, resourceSync);
  const computer = computerActive ? headerComputer : detailsComputer;
  const sharedComputer = useMemo<SharedComputer>(
    () => ({ active: computerActive, value: headerComputer, sync: resourceSync }),
    [computerActive, headerComputer, resourceSync],
  );

  const runningRows = useMemo(() => {
    const renderRunningList = (groups: Group[]) => (
      <ul>
        {groups.map((group) => {
          const task = tasks.get(group.taskId);
          const closed = task?.status === "done" || task?.status === "dropped";
          return (
            <li
              key={group.taskId}
              className={[group.runs[0].exitedAt === undefined ? "hrq-task hrq-task-live" : "hrq-task hrq-task-live hrq-ended", focusClass(focus, group.taskId)].filter(Boolean).join(" ")}
            >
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
                  return (
                    <button
                      key={blockKey}
                      type="button"
                      className={`hrq-rrow${compact ? " is-compact" : ""}${lit ? " lit" : ""}`}
                      aria-label={runAriaLabel(run, task, now, usage, supported)}
                      {...blockHandlers(blockKey)}
                    >
                      <span className="hrq-rrow-pid">
                        <span className="hrq-key">{run.exitedAt === undefined ? "run" : ENDED}</span>
                      </span>
                      {supported ? (
                        <RunPair run={run} usage={usage} points={points} nowAt={nowAt} mode={display.runDisplay} paceMs={paceMs} />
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
    return <>
      {liveGroups.length > 0 && renderRunningList(liveGroups)}
      {display.showEnded && endedGroups.length > 0 && renderRunningList(endedGroups)}
    </>;
  }, [liveGroups, endedGroups, keysByRun, tasks, now, readAt, liveUsage, supported, activeKey,
    display.showNames, display.showEnded, display.runDisplay, compact, host, blockHandlers, focus, paceMs]);

  const waitingList = useMemo(() => !display.showWaiting ? null : waiting.length ? (
    <ul>
      {byTask(waiting).map((group) => (
        <TaskBlock
          key={group.taskId}
          group={group}
          task={tasks.get(group.taskId)}
          target={asks.get(group.taskId)}
          roomFor={roomFor}
          now={now}
          showName={display.showNames}
          host={host}
          mark={focusClass(focus, group.taskId)}
          paceMs={paceMs}
          sharedComputer={sharedComputer}
        />
      ))}
    </ul>
  ) : <Empty>{NOTHING_WAITING}</Empty>, [waiting, tasks, asks, roomFor, now, display.showNames, display.showWaiting, host, focus, paceMs, sharedComputer]);

  const displayRun = activeKey ? runsByKey.get(activeKey) : undefined;
  const displayFinished = activeKey ? finishedByKey.get(activeKey) : undefined;
  const columns = numberColumns(display.showEnded ? [...live, ...ended] : live, usageByRun);
  return (
    <div ref={areaRef} className="hrq-tbl-wrap" style={columns}>
      {display.showGuide && (
        <p>Heavy runs, such as builds and test suites, take turns so this computer keeps enough processors and memory free. When there is room, urgent tasks go first, then tasks using the least memory, then the longest wait.</p>
      )}
      {focusBox}
      <div className={`hrq-task hrq-heading hrq-heading-live${compact ? " is-compact" : ""}`}>
        <h3>Running <b>{live.length}</b></h3>
        {supported ? (
          <>
            <span>CPU</span>
            <span>{compact ? "RAM" : "RAM · GB"}</span>
          </>
        ) : (
          <>
            <span>CPU asked</span>
            <span>RAM asked</span>
          </>
        )}
        <span>Time</span>
      </div>
      {hasRunning ? runningRows : <Empty>{NOTHING_RUNNING}</Empty>}
      {display.showWaiting ? (
        <>
          <Heading name="Waiting" count={waiting.length} order={display.showGuide ? "longest wait first" : undefined} time="waiting for" />
          {waitingList}
        </>
      ) : !hasRunning && waiting.length > 0 ? (
        <Empty>Waiting runs hidden ({waiting.length})</Empty>
      ) : null}
      {/* Before the Finished section, so Tab from a pinned run reaches its buttons without passing every finished row. */}
      {displayRun && (
        <div ref={tipRef} className={`hrq-tip wide${pinned ? " pin" : ""}`} role={pinned ? "dialog" : "status"}>
          <RunDetails
            run={displayRun}
            task={tasks.get(displayRun.taskId)}
            now={now}
            computer={computer}
            computerActive
            resourceSync={resourceSync}
            usage={displayRun.id ? usageByRun[displayRun.id] : undefined}
            supported={supported}
            pinned={pinned}
            point={host.point}
            target={asks.get(displayRun.taskId)}
            askHost={host}
            paceMs={paceMs}
          />
        </div>
      )}
      {finished && (
        <FinishedSection
          view={finished}
          tasks={tasks}
          wide
          showNames={display.showNames}
          activeKey={activeKey}
          blockHandlers={blockHandlers}
          dismiss={dismiss}
          focus={focus}
        />
      )}
      {displayFinished && (
        <FinishedTip
          tipRef={tipRef}
          run={displayFinished}
          task={tasks.get(displayFinished.taskId)}
          now={now}
          pinned={pinned}
          wide
          point={host.point}
          askHost={host}
        />
      )}
    </div>
  );
}

export default function LineCard({ store, invoke, reads, point, view }: PanelProps) {
  const line = useLine({ store, invoke });
  const { runs, live, waiting } = useRunSections(line);
  const now = useMinute();
  const viewSetting = useViewSetting(store);
  const displaySettings = useDisplaySettings(store);
  const display = displaySettings.list;
  const finishedList = useFinishedList(store, display.showFinished);
  const finished = useFinishedView(finishedList, display.finishedWindow, now);
  const tasks = useTasks(reads, runs, finished?.runs);
  useReadOnEnable(invoke, display.showFinished ? display.finishedWindow : null);
  const { focus, toggleShowAll } = useFocus({ reads, store, view, runs, tasks, finishedRows: finished?.runs ?? NO_FINISHED, saveLastViewed: false });
  const focusBox = focus.box && <FocusBoxView box={focus.box} onToggleShowAll={toggleShowAll} />;
  const mode = activeViewFor(viewSetting, "list");
  const unreadable = !!line && "unreadable" in line;

  const cardRoot = useRef<HTMLDivElement>(null);
  const computerActive = !unreadable && runs.length > 0 && (mode === "room" || (display.showTotalBars && display.totalScope === "computer"));
  // Readings are asked for while the card can be seen and shows a live run. The server measures every run still
  // holding its place, so ended runs get readings while a live one is shown beside them, and none without one.
  const { pageShown, seen, near } = useSurfaceVisible(cardRoot);
  const { paceMs, liveUsage, computer, resourceSync } = useSurfaceReadings({
    reads,
    invoke,
    store,
    usageActive: !unreadable && live.length > 0 && seen,
    computerActive,
  });
  const supported = useReadingsSupported(invoke, liveUsage);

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

  const saveDisplay = async (write: () => Promise<void>) => {
    if (saving) return;
    setSaving(true);
    setSaveError(false);
    try {
      await write();
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  const asks = useMemo(() => taskRequests(tasks.values(), runs), [tasks, runs]);
  const host = useMemo(() => ({ invoke, reads, point }), [invoke, reads, point]);
  const stale = line ? staleLabel(line.at, now) : undefined;
  const usageByRun = liveUsage?.runs ?? {};

  return (
    <div className="hrq-card" ref={cardRoot}>
      <style>{styles}</style>
      {line && !unreadable && (
        <div className="hrq-card-top">
          {runs.length > 0 ? (
            <TotalBars
              scope={display.totalScope}
              visible={display.showTotalBars}
              computer={computer}
              runs={live}
              usageByRunId={usageByRun}
              layered={display.totalScope === "computer" && layersTotals(mode, display, waiting.length, pageShown && near)}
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
              onClick={() => void saveDisplay(() => copySurfaceDisplay(store, editSurface, editSurface === "rail" ? "list" : "rail"))}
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
            onChange={(patch) => void saveDisplay(() => saveSurfaceDisplay(store, editSurface, patch))}
          />
          {saveError && <small role="alert" className="hrq-menu-error">Couldn’t save. Try again.</small>}
        </section>
      )}

      {!line ? <Empty>{READING}</Empty> : unreadable ? <Empty>{UNREADABLE}</Empty> : !runs.length && !finished ? <Empty>No heavy runs right now</Empty> : mode === "table" ? (
        <ListTable
          runs={runs}
          tasks={tasks}
          asks={asks}
          now={now}
          readAt={line.at ?? now}
          computer={computer}
          computerActive={computerActive}
          resourceSync={resourceSync}
          display={display}
          liveUsage={liveUsage}
          supported={supported}
          host={host}
          rootRef={cardRoot}
          finished={finished}
          focus={focus}
          focusBox={focusBox}
          paceMs={paceMs}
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
          supported={supported}
          computer={computer}
          computerActive={computerActive}
          resourceSync={resourceSync}
          asks={asks}
          askHost={host}
          rootRef={cardRoot}
          layeredTotals={layersTotals(mode, display, waiting.length, pageShown && near)}
          finished={finished}
          focus={focus}
          focusBox={focusBox}
          paceMs={paceMs}
        />
      )}
      {stale && <p className="hrq-note">{stale}</p>}
    </div>
  );
}
