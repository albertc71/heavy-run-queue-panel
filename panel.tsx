import type { PanelProps } from "@infinitary/contracts";
import { Empty, MicroLabel, StatusDot, useRestLabel } from "@infinitary/ui";
import { type ReactNode, useEffect } from "react";
import {
  CARD_ID,
  CARD_TITLE,
  UNREADABLE,
  UNREADABLE_NOTE,
  type LineRun,
  deriveLine,
  exitedRest,
  blockWords,
  readWords,
  restOf,
  triesRest,
} from "./line";
import { PriorityMark } from "./priority-mark";
import styles from "./queue.css";
import { priorityOf, useLine, useMinuteClock, useTasks } from "./use-line";

/** How many waiting runs the rail lists before "Whole line": the captain chose 3. */
const RAIL_ROWS = 3;

// A non-interactive Row drops its rest handlers, but journal facts still need a focus target.
function History({ words, label, children }: { words: string; label: string; children: ReactNode }) {
  const rest = useRestLabel(words, { fact: true });
  return (
    <div {...rest} tabIndex={0} role="group" aria-label={label} aria-description={words}>
      {children}
    </div>
  );
}

type RailRowProps = {
  id: string;
  title: string;
  tone: "ok" | "ring" | "idle";
  word: string | undefined;
  rest: string | undefined;
  label: string;
  onOpen: (() => void) | undefined;
};

// The app's Row has no place before its title, so this draws the dot, mark slot and key there.
function RailRow({ id, title, tone, word, rest, label, onOpen }: RailRowProps) {
  const hint = useRestLabel(onOpen ? rest : undefined, { fact: true });
  const body = (
    <>
      <StatusDot tone={tone} label={tone} />
      <span />
      <span className="hrq-id">{id}</span>
      <span className="hrq-title">
        {title}
        {word && <span className="hrq-word"> {word}</span>}
      </span>
    </>
  );
  if (!onOpen) return <div className="hrq-run">{body}</div>;
  return (
    <button {...hint} type="button" className="hrq-run" aria-label={label} onClick={onOpen}>
      {body}
    </button>
  );
}

export default function Panel({ store, invoke, reads, rail, cards, point }: PanelProps) {
  const line = useLine(store, invoke, rail?.collapsed);
  const tasks = useTasks(reads);
  const now = useMinuteClock();

  const unreadable = line !== null && "unreadable" in line;
  const runs = line && "runs" in line ? line.runs : [];
  const { running, exited, waiting } = deriveLine(runs);
  const empty = line !== null && !unreadable && runs.length === 0;

  const loaded = line !== null;
  useEffect(() => {
    if (!rail || !loaded) return;
    if (empty) rail.show(false, "No heavy runs in line");
    else rail.show(true);
  }, [rail, loaded, empty]);

  const summarize = rail?.summarize;
  const summary = unreadable ? "line unreadable" : `${running.length} running · ${waiting.length} waiting`;
  useEffect(() => {
    summarize?.(!loaded || empty ? null : [{ text: summary }]);
  }, [summarize, summary, empty, loaded]);
  useEffect(() => () => summarize?.(null), [summarize]);

  const openLine = () => void cards.emit({ id: CARD_ID, view: "line", title: CARD_TITLE, width: "wide" });

  /** Only tasks listed on the board can be opened through the host. */
  const row = (run: LineRun, tone: "ok" | "ring" | "idle", word: string | undefined, rest: string | undefined) => {
    const task = tasks.get(run.taskId);
    const key = task?.key || run.taskId;
    const title = task?.title ?? "";
    const open = task && (() => void point.openTask(task.id));
    const content = (
      <RailRow
        id={key}
        title={title}
        tone={tone}
        word={word}
        rest={rest}
        label={restOf(`Open ${key}: ${title}`, priorityOf(task), word, rest) ?? key}
        onOpen={open}
      />
    );
    return (
      <div key={run.rowKey} className={run.exitedAt === undefined ? "hrq-row" : "hrq-row hrq-exited"}>
        {task && (
          // Over the row's empty column rather than inside its button: the mark is a stop of its own.
          <span className="hrq-mark" onClick={open}>
            <PriorityMark task={task} />
          </span>
        )}
        {!task && rest ? <History words={rest} label={restOf(key, word) ?? key}>{content}</History> : content}
      </div>
    );
  };

  if (!line) return <Empty>No reading of the line yet</Empty>;

  if (unreadable) {
    return (
      <div className="hrq">
        <style>{styles}</style>
        <MicroLabel>This computer</MicroLabel>
        <Empty>{UNREADABLE}</Empty>
        <div className="hrq-note">{UNREADABLE_NOTE}</div>
      </div>
    );
  }

  const shown = waiting.slice(0, RAIL_ROWS);
  const rest = waiting.length - shown.length;

  return (
    <div className="hrq">
      <style>{styles}</style>
      <div className="hrq-group">
        <MicroLabel count={running.length}>Running</MicroLabel>
        {running.length === 0 ? <Empty>Nothing running</Empty> : null}
        {running.map((run) => row(run, "ok", undefined, triesRest(run)))}
        {exited.map((run) => row(run, "idle", "exited", exitedRest(run)))}
      </div>
      <div className="hrq-group">
        <MicroLabel count={waiting.length}>Arrival order</MicroLabel>
        {waiting.length === 0 ? (
          <Empty>Nothing waiting</Empty>
        ) : (
          shown.map((run) =>
            row(run, "ring", undefined, restOf(run.block && blockWords(run.block), triesRest(run))),
          )
        )}
      </div>
      <div className="hrq-note">{readWords(line.at, now)}</div>
      <button type="button" className="hrq-more" onClick={openLine}>
        {rest > 0 ? `Whole line · ${rest} more` : "Whole line"}
      </button>
    </div>
  );
}
