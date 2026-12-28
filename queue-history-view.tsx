import type { PanelProps } from "@infinitary/contracts";
import { useEffect, useState } from "react";
import type { Run } from "./line.ts";
import type { QueueHistory } from "./queue-history.ts";

type HistoryReading = QueueHistory & { waitingIds: (string | null)[] };

export function QueueHistoryView({ invoke, runs, readAt }: { invoke: PanelProps["invoke"]; runs: Run[]; readAt: number }) {
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<HistoryReading | null | undefined>();
  const [readFailed, setReadFailed] = useState(false);
  const waiting = runs.filter((run) => run.state === "waiting");
  const signature = JSON.stringify(waiting.map((run) => run.id ?? null).sort());
  useEffect(() => {
    if (!open) return;
    let active = true;
    let serial = 0;
    const read = () => {
      const mine = ++serial;
      void invoke("queueHistory", null).then((value) => {
        if (!active || mine !== serial) return;
        const next = value as HistoryReading | undefined;
        setReadFailed(!next?.reconciled);
        setHistory((previous) => next?.reconciled ? next : previous?.reconciled ? previous : next ?? null);
      }).catch(() => {
        if (active && mine === serial) {
          setReadFailed(true);
          setHistory((previous) => previous ?? null);
        }
      });
    };
    read();
    const timer = setInterval(read, 30_000);
    return () => { active = false; clearInterval(timer); };
  }, [invoke, open, signature]);
  const matches = history && JSON.stringify([...history.waitingIds].sort()) === signature;
  const to = Math.max(history?.to ?? readAt, readAt);
  const points = history ? (matches ? history.points : [...history.points.slice(0, -1), { at: history.to, waiting: null }, { at: to, waiting: waiting.length }]) : [];
  const max = points.reduce((highest, point) => Math.max(highest, point.waiting ?? 0), 1);
  const span = Math.max(1, to - (history?.from ?? to));
  let path = "";
  let drawing = false;
  for (const point of points) {
    const x = Math.max(4, Math.min(596, 4 + (point.at - history!.from) * 592 / span));
    if (point.waiting === null) {
      if (drawing) path += `H${x.toFixed(1)} `;
      drawing = false;
      continue;
    }
    const y = 110 - point.waiting * 100 / max;
    path += drawing ? `H${x.toFixed(1)} V${y.toFixed(1)} ` : `M${x.toFixed(1)},${y.toFixed(1)} `;
    drawing = true;
  }
  return <section className="hrq-history">
    <button type="button" className="hrq-more" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
      {open ? "Hide waiting history" : "Show waiting history"}
    </button>
    {open && (history === undefined ? <p>Reading waiting history…</p> : history === null ? <p>Waiting history is unavailable.</p> : <>
      <p className="hrq-history-period">Journal records: {new Date(history.from).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} to {new Date(history.recordUntil).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</p>
      {!history.reconciled ? <p className="hrq-history-note">The record is incomplete or does not match the queue, so history and last-hour counts are unavailable.</p> : <>
      <div className="hrq-history-plot">
        <div className="hrq-history-scale" aria-hidden="true"><span>{max}</span><span>0</span></div>
        <svg className="hrq-history-chart" viewBox="0 0 600 120" preserveAspectRatio="none" role="img" aria-label={`Recorded waiting history. The current queue has ${waiting.length} waiting runs.`}>
          <path d={path} fill="none" stroke="var(--accent)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          <circle cx="596" cy={110 - waiting.length * 100 / max} r="3" fill="var(--accent)" vectorEffect="non-scaling-stroke" />
        </svg>
        <div aria-hidden="true" />
        <div className="hrq-history-axis">{[0, 0.25, 0.5, 0.75, 1].map((fraction) => <span key={fraction}>{fraction === 1 ? "Now" : new Date(history.from + span * fraction).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>)}</div>
      </div>
      <p className="hrq-history-current">{waiting.length} waiting now</p>
      <p className="hrq-history-hour">{readFailed ? `In the hour to ${new Date(history.to).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "In the last hour"}{(!history.hourComplete || !matches) && ", may be incomplete"}</p>
      <div className="hrq-history-counts">
        <span><strong>{history.joined}</strong> joined</span><span><strong>{history.started}</strong> started</span><span><strong>{history.left}</strong> left unstarted</span>
      </div>
      <p className="hrq-history-note">{readFailed && "Latest record unavailable or incomplete; showing the last available history. "}Reconstructed from the journal; missing records may change the history.</p>
      </>}
    </>)}
  </section>;
}
