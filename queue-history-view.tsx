import type { PanelProps } from "@infinitary/contracts";
import { useEffect, useState } from "react";
import type { Run } from "./line.ts";
import type { QueueHistory } from "./queue-history.ts";

export const HISTORY_SETTING = "queue-history.enabled";
type HistoryReading = QueueHistory & { waitingIds: (string | null)[] };

export function useHistorySetting(store: PanelProps["store"]): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let live = true;
    let latest = 0;
    const load = () => {
      const mine = ++latest;
      void store.get(HISTORY_SETTING).then((value) => {
        if (live && mine === latest) setEnabled(value === true);
      }).catch(() => { if (live && mine === latest) setEnabled(false); });
    };
    load();
    const stop = store.subscribe((key) => { if (key === HISTORY_SETTING) load(); });
    return () => { live = false; stop(); };
  }, [store]);
  return enabled;
}

export function QueueHistoryView({ invoke, runs, readAt }: { invoke: PanelProps["invoke"]; runs: Run[]; readAt: number }) {
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<HistoryReading | null | undefined>();
  const waiting = runs.filter((run) => run.state === "waiting");
  const signature = JSON.stringify(waiting.map((run) => run.id ?? null).sort());
  useEffect(() => {
    if (!open) return;
    let active = true;
    let serial = 0;
    const read = () => {
      const mine = ++serial;
      void invoke("queueHistory", null).then((value) => {
        if (active && mine === serial) setHistory((value as HistoryReading | undefined) ?? null);
      }).catch(() => { if (active && mine === serial) setHistory(null); });
    };
    read();
    const timer = setInterval(read, 30_000);
    return () => { active = false; clearInterval(timer); };
  }, [invoke, open, signature]);
  const matches = history && JSON.stringify([...history.waitingIds].sort()) === signature;
  const to = Math.max(history?.to ?? readAt, readAt);
  const points = history ? (matches ? history.points : [...history.points.slice(0, -1), { at: to, waiting: null }, { at: to, waiting: waiting.length }]) : [];
  const max = points.reduce((highest, point) => Math.max(highest, point.waiting ?? 0), 1);
  const span = Math.max(1, to - (history?.from ?? to));
  let path = "";
  let drawing = false;
  for (const point of points) {
    if (point.waiting === null) { drawing = false; continue; }
    const x = Math.max(4, Math.min(596, 4 + (point.at - history!.from) * 592 / span));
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
      {!history.reconciled && <p className="hrq-history-note">The record is incomplete or does not match the queue, so earlier counts are hidden.</p>}
      <div className="hrq-history-plot">
        <div className="hrq-history-scale" aria-hidden="true"><span>{max}</span><span>0</span></div>
        <svg className="hrq-history-chart" viewBox="0 0 600 120" preserveAspectRatio="none" role="img" aria-label={`Recorded waiting history. The current queue has ${waiting.length} waiting runs.`}>
          <path d={path} fill="none" stroke="var(--accent)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          <circle cx="596" cy={110 - waiting.length * 100 / max} r="3" fill="var(--accent)" vectorEffect="non-scaling-stroke" />
        </svg>
      </div>
      <div className="hrq-history-ends"><span>{new Date(history.from).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span><span>{waiting.length} waiting now</span></div>
      {history.reconciled ? <>
        <div className="hrq-history-counts" aria-label="Recorded in the last hour">
          <span><strong>{history.joined}</strong> joined</span><span><strong>{history.started}</strong> started</span><span><strong>{history.left}</strong> left unstarted</span>
        </div>
        <p className="hrq-history-note">{history.hourComplete && matches ? "Last hour" : "Last hour may be incomplete"}. Reconstructed from the journal; missing records may change the history.</p>
      </> : <p className="hrq-history-note">Last-hour counts are unavailable because records may be missing.</p>}
    </>)}
  </section>;
}
