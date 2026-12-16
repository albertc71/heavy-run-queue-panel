import type { PanelProps } from "@infinitary/contracts";
import { Empty, MicroLabel, StatusDot, useMinute, useRestLabel } from "@infinitary/ui";
import { useEffect, useRef } from "react";
import { BlockView } from "./blocks.tsx";
import { type Group, byTask, openSince, sections } from "./line.ts";
import { useHeaderMenus } from "./menu-popover.tsx";
import { PaceMenu } from "./pace.tsx";
import { PriorityMark } from "./priority-mark.tsx";
import styles from "./queue.css";
import { type TaskInfo, priorityOf, useComputerSize, useLine, useTasks, useViewSetting } from "./use-line.ts";
import { ViewMenu } from "./view-menu.tsx";
import {
  CARD_ID,
  CARD_TITLE,
  CLOSED,
  CLOSED_TASK,
  ENDED,
  NOTHING_RUNNING,
  NOTHING_WAITING,
  READING,
  UNREADABLE,
  activeViewFor,
  notes,
  rowAge,
  shortName,
  staleLabel,
} from "./words.ts";

const ROWS = 3;
const LINGER = 2 * 60_000;

function TaskRow({ group, task, tone, now, open }: {
  group: Group;
  task?: TaskInfo;
  tone: "ok" | "ring" | "idle";
  now: number;
  open?: () => void;
}) {
  const key = task?.key || CLOSED_TASK;
  const title = shortName(task);
  const closed = task?.status === "done" || task?.status === "dropped";
  const time = [tone === "idle" ? ENDED : rowAge(group.runs, now), closed && CLOSED].filter(Boolean).join(" ");
  const count = group.runs.length > 1 ? `${group.runs.length} runs` : "";
  const lead = group.runs.reduce((best, run) => (openSince(run) < openSince(best) ? run : best));
  const hint = useRestLabel([task?.title, ...notes(lead)].filter(Boolean).join(" · "), { fact: true });
  return (
    <div className={tone === "idle" ? "hrq-row hrq-ended" : "hrq-row"}>
      <span className="hrq-mark" onClick={open}>{task && <PriorityMark task={task} />}</span>
      <button
        {...hint}
        type="button"
        className="hrq-run"
        disabled={!open}
        onClick={open}
        aria-label={[key, title, priorityOf(task), count, time, ...notes(lead)].filter(Boolean).join(". ")}
      >
        <StatusDot tone={tone} label={tone} />
        <span />
        <span className="hrq-key">{key}</span>
        <span className="hrq-title">{title}</span>
        <span className="hrq-time">{count && <b>×{group.runs.length}</b>} {time}</span>
      </button>
    </div>
  );
}

export default function Panel({ store, invoke, reads, asks, rail, cards, point }: PanelProps) {
  const line = useLine({ store, invoke });
  const runs = line && "runs" in line ? line.runs : [];
  const tasks = useTasks(reads, runs.map((run) => run.taskId));
  const now = useMinute();
  const viewSetting = useViewSetting(store);
  const mode = activeViewFor(viewSetting, "rail");
  const unreadable = !!line && "unreadable" in line;
  const computer = useComputerSize(reads, mode === "room" && !unreadable && runs.length > 0);
  const { live, ended, waiting } = sections(runs);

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
  const rows = (groups: Group[], tone: "ok" | "ring" | "idle") => groups.map((group) => {
    const task = tasks.get(group.taskId);
    return (
      <TaskRow
        key={`${tone}-${group.taskId}`}
        group={group}
        task={task}
        tone={tone}
        now={now}
        open={task && (() => void point.openTask(task.id))}
      />
    );
  });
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
        open={menus.active === "pace"}
        askedSeq={menus.asked.id === "pace" ? menus.asked.seq : 0}
        onClose={menus.close}
        registerHeight={menus.register.pace}
      />
      <ViewMenu
        store={store}
        root={root}
        open={menus.active === "view"}
        askedSeq={menus.asked.id === "view" ? menus.asked.seq : 0}
        onClose={menus.close}
        registerHeight={menus.register.view}
      />
      {!line || unreadable ? <Empty>{line ? UNREADABLE : READING}</Empty> : mode === "table" ? (
        <>
          <MicroLabel count={live.length}>Running</MicroLabel>
          {live.length + ended.length === 0 && <Empty>{NOTHING_RUNNING}</Empty>}
          {rows(byTask(live), "ok")}
          {rows(byTask(ended), "idle")}
          <MicroLabel count={waiting.length}>Waiting</MicroLabel>
          {waiting.length === 0 && <Empty>{NOTHING_WAITING}</Empty>}
          {rows(queue.slice(0, ROWS), "ring")}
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
            computer={computer}
            point={point}
            menuOpen={menus.menuOpen}
            rootRef={root}
          />
          {stale && <div className="hrq-note">{stale}</div>}
        </>
      )}
      <button type="button" className="hrq-more" onClick={openLine}>
        {mode === "table" && queue.length > ROWS ? `Show all ${queue.length} waiting tasks` : "Show details"}
      </button>
    </div>
  );
}
