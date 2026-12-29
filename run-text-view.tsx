import type { PanelProps } from "@infinitary/contracts";
import { Button } from "@infinitary/ui";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Run } from "./line.ts";
import { RUN_TEXT_LIMIT, RUN_TEXT_OPTIONS, type RunText, type RunTextFields, type RunTextOption, type RunTextReading, runTextKey, runTextLifetime } from "./run-text.ts";
import type { SurfaceName } from "./words.ts";

export function RunTextToggle({ option, on, saving, ask, onAsk, onSave }: {
  option: RunTextOption;
  on: boolean;
  saving?: boolean;
  ask: boolean;
  onAsk: (ask: RunTextOption | null) => void;
  onSave: (on: boolean) => void;
}) {
  const box = useRef<HTMLInputElement>(null);
  const restore = useRef(false);
  const { label, hint } = RUN_TEXT_OPTIONS[option];
  useLayoutEffect(() => {
    if (!saving && restore.current) {
      restore.current = false;
      box.current?.focus();
    }
  }, [ask, saving]);
  return (
    <>
      <label className="hrq-toggle-row">
        <input ref={box} type="checkbox" checked={on} aria-expanded={on ? undefined : ask} disabled={saving}
          onChange={() => {
            if (on) { restore.current = true; onSave(false); }
            else onAsk(ask ? null : option);
          }} />
        <span><strong>{label}</strong><small>{hint}</small></span>
      </label>
      {ask && !on && (
        <div className="hrq-cost-ask" role="group" aria-label={`Before you turn on ${label.toLowerCase()}`}>
          <strong>Before you turn this on</strong>
          <ReadingCost purpose={option === "showPurpose"} />
          <div>
            <Button size="sm" variant="secondary" disabled={saving} onClick={() => { restore.current = true; onAsk(null); }}>Keep off</Button>
            <Button size="sm" disabled={saving} onClick={() => { restore.current = true; onAsk(null); onSave(true); }}>Turn on</Button>
          </div>
        </div>
      )}
    </>
  );
}

function ReadingCost({ purpose, once = false }: { purpose: boolean; once?: boolean }) {
  return <ul>
    <li>{once ? "Reads this run’s command line." : "Reads the command line of the runs shown on this Linux computer."}</li>
    {purpose && <li>{once ? "Opens this task’s session files to find what the crewmate said." : "Opens those tasks’ session files to find what the crewmate said."}</li>}
    <li>Hides values with telling names, such as passwords or tokens. A password under an ordinary name can still show.</li>
    <li>These details can appear on other devices signed in to Infinitary when you view your home queue there. The panel doesn’t save them.</li>
  </ul>;
}

const empty = new Map<string, RunText>();

export function useRunText({ area, shown, command, purpose, surface, invoke, runs, inline, active }: {
  area: RefObject<HTMLElement | null>;
  shown: boolean;
  command: boolean;
  purpose: boolean;
  surface: SurfaceName;
  invoke: PanelProps["invoke"];
  runs: Map<string, Run>;
  /** When no inline lines are drawn, only the details run needs reading. */
  inline: boolean;
  active: Run | undefined;
}): ReadonlyMap<string, RunText> {
  const [reading, setReading] = useState<{ command: boolean; purpose: boolean; rows: Map<string, RunText> }>();
  const draws = command || purpose;
  const activeKey = active?.id && active.exitedAt === undefined ? runTextKey(active) : undefined;
  const state = useRef<{ command: boolean; purpose: boolean; rows: Map<string, RunText> } | undefined>(undefined);
  useEffect(() => {
    if (!draws || !shown) {
      state.current = undefined;
      setReading(undefined);
      return;
    }
    if (!area.current) return;
    if (state.current?.command !== command || state.current?.purpose !== purpose) {
      state.current = { command, purpose, rows: new Map() };
      setReading(undefined);
    }
    const cache = state.current;
    const root = area.current;
    const live = new Map([...runs.values()].flatMap((run) => run.id && run.exitedAt === undefined ? [[runTextKey(run), run.id] as const] : []));
    let pruned = false;
    for (const key of cache.rows.keys()) if (!live.has(key)) pruned = cache.rows.delete(key) || pruned;
    if (pruned) setReading({ command, purpose, rows: new Map(cache.rows) });
    let stopped = false;
    let frame = 0;
    let busy = false;
    let dirty = false;
    let retry = 0;
    let retried = false;
    const missed = new Set<string>();
    const observed = new Set<Element>();
    const visible = new Set<Element>();
    const unread = (key: string) => !cache.rows.has(key) && !missed.has(key);
    const schedule = () => {
      if (stopped) return;
      if (busy) dirty = true;
      else if (!frame) frame = requestAnimationFrame(() => void update());
    };
    async function update() {
      frame = 0;
      const keys = new Set<string>();
      if (activeKey && live.has(activeKey) && unread(activeKey)) keys.add(activeKey);
      for (const row of visible) {
        if (keys.size >= RUN_TEXT_LIMIT) break;
        if (!(row instanceof HTMLElement) || !root.contains(row) || row.closest("[data-cut]")) continue;
        const run = runs.get(row.dataset.blockKey ?? "");
        if (!run?.id || run.exitedAt !== undefined) continue;
        const key = runTextKey(run);
        if (unread(key)) keys.add(key);
      }
      if (!keys.size) return;
      busy = true;
      try {
        const ids = [...keys].flatMap((key) => live.get(key) ?? []);
        const result = await invoke<RunTextReading[]>("runText", { surface, ids }).catch(() => undefined);
        if (stopped) return;
        let added = false;
        if (Array.isArray(result)) for (const row of result) {
          const key = runTextKey(row);
          if (keys.has(key)) {
            cache.rows.set(key, row.text);
            added = true;
          }
        }
        if (added) setReading({ command, purpose, rows: new Map(cache.rows) });
      } finally {
        if (!stopped) {
          for (const key of keys) if (!cache.rows.has(key)) missed.add(key);
          // Retry a transient hold or exec race once, without spinning on unreadable processes between queue reads.
          if (missed.size && !retried && !retry) retry = window.setTimeout(() => {
            retry = 0;
            retried = true;
            missed.clear();
            schedule();
          }, 500);
        }
        busy = false;
        if (dirty || keys.size === RUN_TEXT_LIMIT) {
          dirty = false;
          schedule();
        }
      }
    }
    // The implicit root clips against the host window too, unlike the full-list frame’s innerHeight.
    const intersection = inline && typeof IntersectionObserver !== "undefined" ? new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (observed.has(entry.target) && entry.isIntersecting && entry.intersectionRatio > 0) visible.add(entry.target);
        else visible.delete(entry.target);
      }
      schedule();
    }, { threshold: [0, 1e-6] }) : undefined;
    function trackRows() {
      if (!intersection) return;
      const rows = new Set(root.querySelectorAll("[data-run-text]"));
      for (const row of observed) if (!rows.has(row)) {
        intersection.unobserve(row);
        observed.delete(row);
        visible.delete(row);
      }
      for (const row of rows) if (!observed.has(row)) {
        observed.add(row);
        intersection.observe(row);
      }
      schedule();
    }
    const mutations = intersection && new MutationObserver(trackRows);
    mutations?.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-cut", "data-run-text", "data-block-key"] });
    trackRows();
    schedule();
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      clearTimeout(retry);
      mutations?.disconnect();
      intersection?.disconnect();
    };
  }, [area, shown, draws, command, purpose, surface, invoke, runs, inline, activeKey]);
  return shown && (command || purpose) && reading?.command === command && reading.purpose === purpose ? reading.rows : empty;
}

export function RunTextLines({ text }: { text?: RunText }) {
  if (!text?.command && !text?.purpose) return null;
  return (
    <span className="hrq-run-lines">
      {text.purpose && <span>{text.purpose.replace(/\s+/g, " ")}</span>}
      {text.command && <code>{text.command.replace(/\s*\n\s*/g, " ")}</code>}
    </span>
  );
}

export function RunTextOnce({ run, fields, extra, onExtra, surface, invoke }: {
  run: Run; fields: RunTextFields; extra?: RunText | null; onExtra: (extra?: RunText | null) => void;
  surface: SurfaceName; invoke: PanelProps["invoke"];
}) {
  const [ask, setAsk] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  useLayoutEffect(() => {
    if (!waiting && restore.current) { restore.current = false; trigger.current?.focus(); }
  }, [ask, waiting]);
  async function show() {
    setAsk(false);
    setWaiting(true);
    restore.current = true;
    try {
      const found = await invoke<RunTextReading[]>("runText", { surface, ids: [run.id], once: true, ...fields });
      const row = found.find((row) => runTextLifetime(row) === runTextLifetime(run));
      const command = fields.command ? row?.text.command : undefined;
      const purpose = fields.purpose ? row?.text.purpose : undefined;
      onExtra(command || purpose ? { command, folder: command ? row?.text.folder : undefined, purpose,
        guessed: purpose ? row?.text.guessed : undefined } : null);
    } catch { onExtra(null); }
    finally { setWaiting(false); }
  }
  const label = fields.command && fields.purpose ? "Read command and purpose" : fields.command ? "Read command" : "Read purpose";
  return <div className="hrq-run-text-once">
    <button ref={trigger} type="button" className="hrq-more" disabled={waiting} aria-expanded={ask || !!extra}
      onClick={() => {
        if (!extra) setAsk(!ask);
        onExtra(undefined);
      }}>
      {waiting ? "Reading run details…" : extra ? "Hide extra details" : label}
    </button>
    {extra === null && <small role="status">No extra details are available for this run.</small>}
    {ask && <div className="hrq-cost-ask" role="group" aria-label="Before you read this run">
      <ReadingCost purpose={fields.purpose} once />
      <div>
        <Button size="sm" variant="secondary" onClick={() => { restore.current = true; setAsk(false); }}>Keep off</Button>
        <Button size="sm" onClick={() => void show()}>Show for this run</Button>
      </div>
    </div>}
  </div>;
}

export function RunTextDetails({ text, pinned }: { text?: RunText; pinned: boolean }) {
  if (!text?.command && !text?.purpose) return null;
  return <dl className="hrq-run-text-details">
    {text.purpose && <><dt>Purpose</dt><dd>{text.purpose}{text.guessed && <small>Guessed from the command</small>}</dd></>}
    {text.command && <><dt>Command</dt><dd><pre tabIndex={pinned ? 0 : undefined} aria-label="Run command">{text.command}</pre></dd></>}
    {text.folder && <><dt>Folder</dt><dd><code>{text.folder}</code></dd></>}
  </dl>;
}
