import type { PanelProps } from "@infinitary/contracts";
import { Empty, MicroLabel, StatusDot, useMinute, useRestLabel } from "@infinitary/ui";
import { type RefObject, useEffect, useRef } from "react";
import { BlockView, RunDetails, mapRunKeys, useRunPopover } from "./blocks.tsx";
import { type Group, type LiveUsage, type Run, byTask, openSince, sections } from "./line.ts";
import { useHeaderMenus } from "./menu-popover.tsx";
import { PaceMenu } from "./pace.tsx";
import { PriorityMark } from "./priority-mark.tsx";
import styles from "./queue.css";
import { RunMath, TotalHeader } from "./usage-views.tsx";
import {
  type ComputerResources,
  type TaskInfo,
  priorityOf,
  useComputerResources,
  useDisplaySettings,
  useLine,
  useLiveUsage,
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
  gbValue,
  memoryLabel,
  notes,
  qtyDetail,
  round2,
  rowAge,
  shortName,
  size,
  staleLabel,
} from "./words.ts";

const ROWS = 3;
const LINGER = 2 * 60_000;

function TaskRow({ group, task, tone, now, showName, open }: {
  group: Group;
  task?: TaskInfo;
  tone: "ok" | "ring" | "idle";
  now: number;
  showName: boolean;
  open?: () => void;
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
    <div className={tone === "idle" ? "hrq-row hrq-ended" : "hrq-row"}>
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

function RailTable({ runs, tasks, now, readAt, computer, display, liveUsage, point, menuOpen, rootRef }: {
  runs: Run[];
  tasks: Map<string, TaskInfo>;
  now: number;
  readAt: number;
  computer: ComputerResources | null;
  display: SurfaceDisplaySetting;
  liveUsage: LiveUsage | null;
  point: PanelProps["point"];
  menuOpen: boolean;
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

  const { activeKey, pinned, tipRef, blockHandlers } = useRunPopover({
    rail: true,
    menuOpen,
    rootRef,
    areaRef,
    validKey: (key) => (key && runsByKey.has(key) ? key : null),
    deps: [runs, tasks, computer, display, liveUsage],
  });

  const queue = byTask(waiting);
  const renderRunningGroups = (groups: Group[], tone: "ok" | "idle") => groups.map((group) => {
    const task = tasks.get(group.taskId);
    const key = task?.key || CLOSED_TASK;
    const title = shortName(task);
    const closed = task?.status === "done" || task?.status === "dropped";
    const open = task && (() => void point.openTask(task.id));
    return (
      <div key={`${tone}-${group.taskId}`} className={tone === "idle" ? "hrq-tbl-grp hrq-ended" : "hrq-tbl-grp"}>
        <div className="hrq-row">
          <span className="hrq-mark" onClick={open}>{task && <PriorityMark task={task} />}</span>
          <button
            type="button"
            className="hrq-run"
            disabled={!open}
            onClick={open}
          >
            <StatusDot tone={tone} label={tone} />
            <span />
            <span className="hrq-key">{key}</span>
            <span className="hrq-title">{display.showNames ? title : ""}</span>
            <span className="hrq-time">{tone === "idle" ? ENDED : rowAge(group.runs, now)}{closed ? ` ${CLOSED}` : ""}</span>
          </button>
        </div>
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
              className={`hrq-tbl-use${display.runDisplay === "compact" ? " is-compact" : ""}${lit ? " lit" : ""}`}
              aria-label={`${key} run. Asked for ${size(run.demand)}. ${supported ? `Now ${cpuText} and ${ramText}` : ""}`}
              {...blockHandlers(blockKey)}
            >
              {supported ? (
                <>
                  <span className="hrq-tbl-cell">
                    <i>CPU</i>
                    <RunMath
                      mode={display.runDisplay}
                      value={usage?.cpu ?? null}
                      asked={run.demand.cpu}
                      points={points}
                      metric="cpu"
                      nowAt={nowAt}
                    />
                  </span>
                  <span className="hrq-tbl-cell">
                    <i>RAM</i>
                    <RunMath
                      mode={display.runDisplay}
                      value={usage?.memoryBytes != null ? usage.memoryBytes / 2 ** 30 : null}
                      asked={run.demand.memoryBytes / 2 ** 30}
                      points={points}
                      metric="ram"
                      nowAt={nowAt}
                    />
                  </span>
                </>
              ) : (
                <span className="hrq-tbl-ask">{round2(run.demand.cpu)} CPU · {memoryLabel(run.demand.memoryBytes)}</span>
              )}
              <span className="hrq-tbl-age">
                {group.runs.length > 1 ? (run.exitedAt !== undefined ? ENDED : age(now - openSince(run))) : ""}
              </span>
            </button>
          );
        })}
      </div>
    );
  });

  const displayRun = activeKey ? runsByKey.get(activeKey) : undefined;
  return (
    <div ref={areaRef} className="hrq-tbl-wrap">
      <TotalHeader
        scope={display.totalScope}
        computer={computer}
        runs={runs}
        usageByRunId={usageByRun}
      />
      <MicroLabel count={live.length}>Running</MicroLabel>
      {running.length === 0 ? <Empty>{NOTHING_RUNNING}</Empty> : (
        <>
          {renderRunningGroups(byTask(live), "ok")}
          {display.showEnded && renderRunningGroups(byTask(ended), "idle")}
        </>
      )}
      {display.showWaiting ? (
        <>
          <MicroLabel count={waiting.length}>Waiting</MicroLabel>
          {waiting.length === 0 && <Empty>{NOTHING_WAITING}</Empty>}
          {queue.slice(0, ROWS).map((group) => {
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
              />
            );
          })}
        </>
      ) : running.length === 0 && waiting.length > 0 ? (
        <Empty>Waiting runs hidden ({waiting.length})</Empty>
      ) : null}
      {displayRun && (
        <div ref={tipRef} className={`hrq-tip${pinned ? " pin" : ""}`} role={pinned ? "dialog" : "status"}>
          <RunDetails
            run={displayRun}
            task={tasks.get(displayRun.taskId)}
            now={now}
            computer={computer}
            usage={displayRun.id ? usageByRun[displayRun.id] : undefined}
            supported={supported}
            pinned={pinned}
            rail
            point={point}
          />
        </div>
      )}
    </div>
  );
}

export default function Panel({ store, invoke, reads, asks, rail, cards, point }: PanelProps) {
  const line = useLine({ store, invoke });
  const runs = line && "runs" in line ? line.runs : [];
  const tasks = useTasks(reads, runs.map((run) => run.taskId));
  const now = useMinute();
  const viewSetting = useViewSetting(store);
  const displaySettings = useDisplaySettings(store);
  const display = displaySettings.rail;
  const mode = activeViewFor(viewSetting, "rail");
  const unreadable = !!line && "unreadable" in line;
  const { live, ended, waiting } = sections(runs);

  const hasRunning = live.length + ended.length > 0;
  const railVisible = !rail?.collapsed;
  const liveUsage = useLiveUsage(invoke, !unreadable && hasRunning && railVisible);
  const computer = useComputerResources(
    reads,
    !unreadable && runs.length > 0 && (mode === "room" || display.totalScope === "computer"),
  );

  // Most runs last seconds, so the panel stays up for two minutes after the last one leaves.
  const visible = unreadable || runs.length > 0;
  const shown = useRef(false);
  const loaded = line !== null;
  // Depend on whether a reading has loaded, not on the reading. A new object arrives on every saved reading, at least once a minute, and would restart the hide timer.
  useEffect(() => {
    if (!rail || !line) return;
    if (visible) {
      shown.current = true;
      rail.show(true);
      return;
    }
    const hide = () => rail.show(false, "No heavy runs");
    if (!shown.current) return hide();
    const timer = setTimeout(hide, LINGER);
    return () => clearTimeout(timer);
  }, [rail, loaded, visible]);

  const summary = unreadable ? "Can't read runs" : `${live.length} running · ${waiting.length} waiting`;
  const summarize = rail?.summarize;
  useEffect(() => {
    summarize?.(visible ? [{ text: summary }] : null);
  }, [summarize, visible, summary]);
  useEffect(() => () => summarize?.(null), [summarize]);

  const openLine = () => void cards.emit({ id: CARD_ID, view: "line", title: CARD_TITLE, width: "wide" });
  const queue = byTask(waiting);
  const stale = line && !unreadable ? staleLabel(line.at, now) : undefined;
  const root = useRef<HTMLDivElement>(null);
  const menus = useHeaderMenus(asks, root);

  // One tree in every state, so header menus stay open while the first reading arrives.
  return (
    <div className="hrq" ref={root}>
      <style>{styles}</style>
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
            now={now}
            readAt={line.at ?? now}
            computer={computer}
            display={display}
            liveUsage={liveUsage}
            point={point}
            menuOpen={menus.menuOpen}
            rootRef={root}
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
            computer={computer}
            menuOpen={menus.menuOpen}
            rootRef={root}
          />
          {stale && <div className="hrq-note">{stale}</div>}
        </>
      )}
      <button type="button" className="hrq-more" onClick={openLine}>
        {mode === "table" && display.showWaiting && queue.length > ROWS ? `Show all ${queue.length} waiting tasks` : "Show details"}
      </button>
    </div>
  );
}
