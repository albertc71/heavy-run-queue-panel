import type { PanelProps } from "@infinitary/contracts";
import { Empty, MicroLabel, StatusDot, useMinute, useRestLabel } from "@infinitary/ui";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { BlockView, FinishedTip, RunDetails, mapRunKeys, runAriaLabel, useRunPopover } from "./blocks.tsx";
import { type Target, taskRequests } from "./cards/requests.ts";
import { type FinishedView } from "./finished.ts";
import { type Focus, focusClass } from "./focus.ts";
import { FocusBoxView } from "./focus-box.tsx";
import { FinishedSection, finishedKey, shownFinished } from "./finished-view.tsx";
import { type Ended, type Group, type LiveUsage, type Run, byTask, openSince, sections } from "./line.ts";
import { FoldedNews } from "./folded-news.tsx";
import { useHeaderMenus } from "./menu-popover.tsx";
import { PaceMenu } from "./pace.tsx";
import { PriorityMark } from "./priority-mark.tsx";
import styles from "./queue.css";
import { RunPair, TotalBars, numberColumns } from "./usage-views.tsx";
import {
  type ComputerResources,
  type ResourceSync,
  type TaskInfo,
  priorityOf,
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
} from "./use-line.ts";
import { ViewMenu } from "./view-menu.tsx";
import {
  CARD_ID,
  CARD_TITLE,
  CLOSED,
  CLOSED_TASK,
  ENDED,
  NOTHING_RUNNING,
  NOTHING_WAITING,
  PACE_ASK,
  READING,
  type SurfaceDisplaySetting,
  UNREADABLE,
  VIEW_ASK,
  activeViewFor,
  age,
  layersTotals,
  memoryLabel,
  notes,
  round2,
  rowAge,
  shortName,
  size,
  staleLabel,
} from "./words.ts";

const ROWS = 3;
const NO_FINISHED: Ended[] = [];
const LINGER = 2 * 60_000;

function TaskRow({ group, task, tone, now, showName, open, mark }: {
  group: Group;
  task?: TaskInfo;
  tone: "ok" | "ring" | "idle";
  now: number;
  showName: boolean;
  open?: () => void;
  /** The focus class of the task: dimmed, or edged as the one on screen. */
  mark?: string;
}) {
  const key = task?.key || CLOSED_TASK;
  const title = shortName(task);
  const closed = task?.status === "done" || task?.status === "dropped";
  const time = [tone === "idle" ? ENDED : rowAge(group.runs, now), closed && CLOSED].filter(Boolean).join(" ");
  const count = group.runs.length > 1 ? `${group.runs.length} runs` : "";
  const lead = group.runs.reduce((best, run) => (openSince(run) < openSince(best) ? run : best));
  const details = tone === "ring" && group.runs.length > 1
    ? group.runs.map((run) => `${size(run.demand)}: ${notes(run).join(" ")}`)
    : notes(lead);
  const hint = useRestLabel([task?.title, ...details].filter(Boolean).join(" · "), { fact: true });
  return (
    <div className={[tone === "idle" ? "hrq-row hrq-ended" : "hrq-row", mark].filter(Boolean).join(" ")}>
      <span className="hrq-mark" onClick={open}>{task && <PriorityMark task={task} />}</span>
      <button
        {...hint}
        type="button"
        className="hrq-run"
        disabled={!open}
        onClick={open}
        aria-label={[key, title, priorityOf(task), count, time, ...details].filter(Boolean).join(". ")}
      >
        <StatusDot tone={tone} label={tone} />
        <span />
        <span className="hrq-key">{key}</span>
        <span className="hrq-title">{showName ? title : ""}</span>
        <span className="hrq-time">{count && <b>×{group.runs.length}</b>} {time}</span>
      </button>
    </div>
  );
}

function RailTable({ runs, tasks, asks, now, readAt, computer: headerComputer, computerActive, resourceSync, display, liveUsage, supported, host, menuOpen, rootRef, finished, openLine, focus, focusBox, paceMs, layeredTotals }: {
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
  host: Pick<PanelProps, "invoke" | "reads" | "point">;
  menuOpen: boolean;
  rootRef: RefObject<HTMLDivElement | null>;
  finished: FinishedView | null;
  openLine: () => void;
  focus: Focus;
  focusBox: ReactNode;
  paceMs: number;
  layeredTotals: boolean;
}) {
  const { reads, point } = host;
  const finishedByKey = useMemo(() => new Map(shownFinished(finished, false).map((run) => [finishedKey(run), run])), [finished]);
  const { live, ended, waiting } = useMemo(() => sections(runs), [runs]);
  const liveGroups = useMemo(() => byTask(live), [live]);
  const endedGroups = useMemo(() => byTask(ended), [ended]);
  const hasRunning = live.length > 0 || (display.showEnded && ended.length > 0);
  const { keysByRun, runsByKey } = useMemo(() => mapRunKeys(runs), [runs]);
  const areaRef = useRef<HTMLDivElement>(null);

  const usageByRun = liveUsage?.runs ?? {};
  const historyByRun = liveUsage?.history ?? {};
  const nowAt = liveUsage?.at ?? readAt;

  const { activeKey, pinned, tipRef, blockHandlers, dismiss } = useRunPopover({
    rail: true,
    menuOpen,
    rootRef,
    areaRef,
    validKey: (key) => (key && (runsByKey.has(key) || finishedByKey.has(key)) ? key : null),
    deps: [runs, tasks, headerComputer?.cpu, headerComputer?.memoryBytes, display, now, finished],
  });
  // Details give each run's share of this computer, read while they are open if the header total does not.
  const detailsComputer = useComputerResources(reads, !computerActive && activeKey !== null, paceMs, resourceSync);
  const computer = computerActive ? headerComputer : detailsComputer;

  const queue = useMemo(() => byTask(waiting), [waiting]);
  const waitingRows = useMemo(() => display.showWaiting ? queue.slice(0, ROWS).map((group) => {
    const task = tasks.get(group.taskId);
    return (
      <TaskRow
        key={`ring-${group.taskId}`}
        group={group}
        task={task}
        tone="ring"
        now={now}
        showName={display.showNames}
        open={task && (() => void point.openTask(task.id))}
        mark={focusClass(focus, group.taskId)}
      />
    );
  }) : null, [queue, tasks, now, display.showNames, display.showWaiting, point, focus]);
  // A task's own row already gives the age of its only run.
  const runAge = (group: Group, run: Run) => {
    if (group.runs.length < 2) return "";
    return run.exitedAt !== undefined ? ENDED : age(now - openSince(run));
  };
  const shownGroups = display.showEnded ? [...liveGroups, ...endedGroups] : liveGroups;
  const columns = {
    ...numberColumns(shownGroups.flatMap((group) => group.runs), usageByRun),
    // An age wraps at its space, so its longest word is the width it reserves.
    "--hrq-age-chars": Math.max(0, ...shownGroups.flatMap((group) =>
      group.runs.flatMap((run) => runAge(group, run).split(" ").map((word) => word.length)))),
  };
  const runningRows = useMemo(() => {
    const renderRunningGroups = (groups: Group[], tone: "ok" | "idle") => groups.map((group) => {
      const task = tasks.get(group.taskId);
      return (
        <div key={`${tone}-${group.taskId}`} className={`hrq-tbl-grp ${focusClass(focus, group.taskId)}`.trimEnd()}>
          <TaskRow
            group={group}
            task={task}
            tone={tone}
            now={now}
            showName={display.showNames}
            open={task && (() => void point.openTask(task.id))}
          />
          {group.runs.map((run) => {
            const blockKey = keysByRun.get(run)!;
            const usage = run.id ? usageByRun[run.id] : undefined;
            const points = run.id ? historyByRun[run.id] : undefined;
            const lit = activeKey === blockKey;
            // TaskRow dims an ended task's own row; each of its runs is dimmed here, so nothing is dimmed twice.
            return (
              <button
                key={blockKey}
                type="button"
                className={`hrq-tbl-use${display.runDisplay === "compact" ? " is-compact" : ""}${tone === "idle" ? " hrq-ended" : ""}${lit ? " lit" : ""}`}
                aria-label={runAriaLabel(run, task, now, usage, supported)}
                {...blockHandlers(blockKey)}
              >
                {supported ? (
                  <RunPair run={run} usage={usage} points={points} nowAt={nowAt} mode={display.runDisplay} paceMs={paceMs} />
                ) : (
                  <span className="hrq-tbl-ask">{round2(run.demand.cpu)} CPU · {memoryLabel(run.demand.memoryBytes)}</span>
                )}
                <span className="hrq-tbl-age">{runAge(group, run)}</span>
              </button>
            );
          })}
        </div>
      );
    });
    return <>
      {renderRunningGroups(liveGroups, "ok")}
      {display.showEnded && renderRunningGroups(endedGroups, "idle")}
    </>;
  }, [liveGroups, endedGroups, keysByRun, tasks, now, readAt, liveUsage, supported, activeKey,
    display.showNames, display.showEnded, display.runDisplay, point, blockHandlers, focus, paceMs]);

  const displayRun = activeKey ? runsByKey.get(activeKey) : undefined;
  const displayFinished = activeKey ? finishedByKey.get(activeKey) : undefined;
  const waitingTasks = queue.length;
  return (
    <div ref={areaRef} className="hrq-tbl-wrap" style={columns}>
      <TotalBars
        scope={display.totalScope}
        visible={display.showTotalBars}
        computer={computer}
        runs={live}
        usageByRunId={usageByRun}
        layered={layeredTotals && display.totalScope === "computer"}
      />
      {focusBox}
      <MicroLabel count={live.length}>Running</MicroLabel>
      {!hasRunning ? <Empty>{NOTHING_RUNNING}</Empty> : runningRows}
      {display.showWaiting ? (
        <>
          <MicroLabel count={waiting.length}>Waiting</MicroLabel>
          {waiting.length === 0 && <Empty>{NOTHING_WAITING}</Empty>}
          {waitingRows}
        </>
      ) : !hasRunning && waiting.length > 0 ? (
        <Empty>Waiting runs hidden ({waiting.length})</Empty>
      ) : null}
      {/* Before the Finished section, so Tab from a pinned run reaches its buttons without passing every finished row. */}
      {displayRun && (
        <div ref={tipRef} className={`hrq-tip${pinned ? " pin" : ""}`} role={pinned ? "dialog" : "status"}>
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
            point={point}
            target={asks.get(displayRun.taskId)}
            askHost={host}
            paceMs={paceMs}
          />
        </div>
      )}
      {display.showWaiting && waitingTasks > ROWS && (
        <button type="button" className="hrq-more" onClick={openLine}>{`Show all ${waitingTasks} waiting tasks`}</button>
      )}
      {finished && (
        <FinishedSection
          view={finished}
          tasks={tasks}
          wide={false}
          showNames={display.showNames}
          activeKey={activeKey}
          blockHandlers={blockHandlers}
          dismiss={dismiss}
          onShowAll={openLine}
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
          wide={false}
          point={point}
          askHost={host}
        />
      )}
    </div>
  );
}

export default function Panel({ store, invoke, reads, asks, rail, cards, point, view }: PanelProps) {
  const line = useLine({ store, invoke });
  const { runs, live, waiting } = useRunSections(line);
  const now = useMinute();
  const [viewReady, setViewReady] = useState(false);
  const [displayReady, setDisplayReady] = useState(false);
  const viewSetting = useViewSetting(store, setViewReady);
  const displaySettings = useDisplaySettings(store, setDisplayReady);
  const display = displaySettings.rail;
  const finishedList = useFinishedList(store, display.showFinished);
  const finished = useFinishedView(finishedList, display.finishedWindow, now);
  // Only the rows the rail draws need their tasks; the rest are in the full list.
  const finishedShown = useMemo(() => finished ? shownFinished(finished, false) : undefined, [finished]);
  const tasks = useTasks(reads, runs, finishedShown);
  useReadOnEnable(invoke, display.showFinished ? display.finishedWindow : null);
  // Only the rail saves the last task shown, for the full list to edge.
  const { focus, toggleShowAll } = useFocus({ reads, store, view, runs, tasks, finishedRows: finishedShown ?? NO_FINISHED, saveLastViewed: true });
  const focusBox = focus.box && <FocusBoxView box={focus.box} onToggleShowAll={toggleShowAll} />;
  const mode = activeViewFor(viewSetting, "rail");
  const unreadable = !!line && "unreadable" in line;

  // `asks` is already the header buttons' presses.
  const requests = useMemo(() => taskRequests(tasks.values(), runs), [tasks, runs]);
  const host = useMemo(() => ({ invoke, reads, point }), [invoke, reads, point]);

  const root = useRef<HTMLDivElement>(null);
  const surface = useSurfaceVisible(root);
  const seen = surface.seen && !rail?.collapsed;
  const computerActive = !unreadable && runs.length > 0 && (mode === "room" || (display.showTotalBars && display.totalScope === "computer"));
  // Readings are asked for while the rail can be seen and shows a live run. The server measures every run still
  // holding its place, so ended runs get readings while a live one is shown beside them, and none without one.
  const { paceMs, liveUsage, computer, resourceSync } = useSurfaceReadings({
    reads,
    invoke,
    store,
    usageActive: !unreadable && live.length > 0 && seen,
    computerActive,
  });
  const supported = useReadingsSupported(invoke, liveUsage);

  // Most runs last seconds, so the panel stays up for two minutes after the last one leaves.
  const visible = unreadable || runs.length > 0;
  const shown = useRef(false);
  const loaded = line !== null;
  // Depend on whether a reading has loaded, not on the reading. A new object arrives on every saved reading, at least once a minute, and would restart the hide timer.
  useEffect(() => {
    if (!rail || !line || !viewReady || !displayReady) return;
    if (visible) {
      shown.current = true;
      rail.show(true);
      return;
    }
    const hide = () => rail.show(false, "No heavy runs");
    if (!shown.current) return hide();
    const timer = setTimeout(hide, LINGER);
    return () => clearTimeout(timer);
  }, [rail, loaded, visible, viewReady, displayReady]);

  const openLine = () => void cards.emit({ id: CARD_ID, view: "line", title: CARD_TITLE, width: "wide" });
  const layeredTotals = layersTotals(mode, display, waiting.length, surface.pageShown && surface.near && !rail?.collapsed);
  const stale = line && !unreadable ? staleLabel(line.at, now) : undefined;
  const menus = useHeaderMenus(asks, root);

  // One tree in every state, so header menus stay open while the first reading arrives.
  return (
    <div className="hrq" ref={root}>
      <style>{styles}</style>
      <FoldedNews
        summarize={rail?.summarize}
        runs={runs}
        tasks={tasks}
        shown={visible}
        unreadable={unreadable}
        collapsed={!!rail?.collapsed}
      />
      <PaceMenu
        store={store}
        invoke={invoke}
        root={root}
        open={menus.active === PACE_ASK}
        askedSeq={menus.active === PACE_ASK ? menus.seq : 0}
        onClose={menus.close[PACE_ASK]}
        registerHeight={menus.register[PACE_ASK]}
      />
      <ViewMenu
        store={store}
        root={root}
        open={menus.active === VIEW_ASK}
        askedSeq={menus.active === VIEW_ASK ? menus.seq : 0}
        onClose={menus.close[VIEW_ASK]}
        registerHeight={menus.register[VIEW_ASK]}
      />
      {!line || unreadable ? <Empty>{line ? UNREADABLE : READING}</Empty> : mode === "table" ? (
        <>
          <RailTable
            runs={runs}
            tasks={tasks}
            asks={requests}
            now={now}
            readAt={line.at ?? now}
            computer={computer}
            computerActive={computerActive}
            resourceSync={resourceSync}
            display={display}
            liveUsage={liveUsage}
            supported={supported}
            host={host}
            menuOpen={menus.menuOpen}
            rootRef={root}
            finished={finished}
            openLine={openLine}
            focus={focus}
            focusBox={focusBox}
            paceMs={paceMs}
            layeredTotals={layeredTotals}
          />
          {stale && <div className="hrq-note">{stale}</div>}
        </>
      ) : (
        <>
          <BlockView
            mode={mode}
            rail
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
            asks={requests}
            askHost={host}
            menuOpen={menus.menuOpen}
            rootRef={root}
            layeredTotals={layeredTotals}
            finished={finished}
            onShowAllFinished={openLine}
            focus={focus}
            focusBox={focusBox}
            paceMs={paceMs}
          />
          {stale && <div className="hrq-note">{stale}</div>}
        </>
      )}
    </div>
  );
}
