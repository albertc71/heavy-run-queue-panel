import type { PanelProps } from "@infinitary/contracts";
import { Empty, MicroLabel, Row } from "@infinitary/ui";
import { useEffect } from "react";
import {
  CARD_ID,
  CARD_TITLE,
  UNREADABLE,
  UNREADABLE_NOTE,
  type LineRun,
  deriveLine,
  exitedRest,
  firstWord,
  frontOf,
  frontRest,
  restOf,
  triesRest,
} from "./line";
import styles from "./queue.css";
import { nameOf, useHasReading, useLine, useTaskNames } from "./use-line";

/** How many waiting runs the rail lists before "Whole line": the captain chose 3. */
const RAIL_ROWS = 3;

export default function Panel({ store, invoke, reads, rail, cards, point }: PanelProps) {
  const line = useLine(store, invoke);
  const names = useTaskNames(reads);
  const hasReading = useHasReading(reads);

  const unreadable = line !== null && "unreadable" in line;
  const runs = line && "runs" in line ? line.runs : [];
  const { running, exited, waiting } = deriveLine(runs, hasReading);
  const front = frontOf(line && "runs" in line ? line.front : undefined, waiting[0]);
  const empty = !unreadable && runs.length === 0;

  const loaded = line !== null;
  useEffect(() => {
    if (!rail || !loaded) return;
    if (empty) rail.show(false, "No heavy runs in line");
    else rail.show(true);
  }, [rail, loaded, empty]);

  const summarize = rail?.summarize;
  const summary = unreadable ? "line unreadable" : `${running.length} running · ${waiting.length} waiting`;
  useEffect(() => {
    summarize?.(empty ? null : [{ text: summary }]);
  }, [summarize, summary, empty]);
  useEffect(() => () => summarize?.(null), [summarize]);

  const openLine = () => void cards.emit({ id: CARD_ID, view: "line", title: CARD_TITLE, width: "wide" });

  /** One run's row: a click opens its task; its hover carries what the journal adds. */
  const row = (run: LineRun, tone: "ok" | "ring" | "idle", word: string | undefined, rest: string | undefined) => {
    const name = nameOf(names, run.taskId);
    return (
      <div key={run.index} className={run.exitedAt === undefined ? "hrq-row" : "hrq-row hrq-exited"}>
        <Row
          title={name.title}
          tone={tone}
          word={word}
          trailing={name.key}
          rest={rest}
          ariaLabel={restOf(`Open ${name.key}: ${name.title}`, word, rest)}
          onClick={() => void point.openTask(run.taskId)}
        />
      </div>
    );
  };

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
        <MicroLabel count={waiting.length}>In line</MicroLabel>
        {waiting.length === 0 ? (
          <Empty>Nothing waiting</Empty>
        ) : (
          shown.map((run, place) =>
            row(
              run,
              "ring",
              place === 0 ? firstWord(run.reason) : undefined,
              restOf(place === 0 && front ? frontRest(run, front) : undefined, triesRest(run)),
            ),
          )
        )}
      </div>
      <button type="button" className="hrq-more" onClick={openLine}>
        {rest > 0 ? `Whole line · ${rest} more` : "Whole line"}
      </button>
    </div>
  );
}
