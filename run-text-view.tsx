import type { PanelProps } from "@infinitary/contracts";
import { Button } from "@infinitary/ui";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Run } from "./line.ts";
import { RUN_TEXT_LIMIT, RUN_TEXT_OPTIONS, type RunText, type RunTextOption, type RunTextReading, runTextKey } from "./run-text.ts";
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
    <div className="hrq-helper">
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
    </div>
  );
}

function ReadingCost({ purpose, once = false }: { purpose: boolean; once?: boolean }) {
  return <ul>
    <li>{once ? "Reads this run’s command line." : "Reads the command line of the runs shown on this Linux computer."}</li>
    {purpose && <li>{once ? "Opens this task’s session files to find what the crewmate said." : "Opens those tasks’ session files to find what the crewmate said."}</li>}
    <li>Hides values with telling names, such as passwords or tokens. A password under an ordinary name can still show.</li>
    <li>Nothing is saved or sent to another computer.</li>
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
  const state = useRef<{ command: boolean; purpose: boolean; rows: Map<string, RunText>; tried: Set<string> } | undefined>(undefined);
  useEffect(() => {
    if (!draws) {
      state.current = undefined;
      setReading(undefined);
      return;
    }
    if (!shown || !area.current) return;
    if (state.current?.command !== command || state.current?.purpose !== purpose) {
      state.current = { command, purpose, rows: new Map(), tried: new Set() };
    }
    const cache = state.current;
    const root = area.current;
    const live = new Map([...runs.values()].flatMap((run) => run.id && run.exitedAt === undefined ? [[runTextKey(run), run.id] as const] : []));
    let pruned = false;
    for (const key of cache.tried) if (!live.has(key)) {
      cache.tried.delete(key);
      pruned = cache.rows.delete(key) || pruned;
    }
    if (pruned) setReading({ command, purpose, rows: new Map(cache.rows) });
    let stopped = false;
    let frame = 0;
    let busy = false;
    const schedule = () => { if (!stopped && !frame && !busy) frame = requestAnimationFrame(() => void update()); };
    async function update() {
      frame = 0;
      const keys = new Set<string>();
      if (activeKey && live.has(activeKey) && !cache.tried.has(activeKey)) keys.add(activeKey);
      if (inline) for (const row of root.querySelectorAll<HTMLElement>("[data-run-text]")) {
        if (keys.size >= RUN_TEXT_LIMIT) break;
        const run = runs.get(row.dataset.blockKey ?? "");
        if (!run?.id || run.exitedAt !== undefined) continue;
        const key = runTextKey(run);
        if (cache.tried.has(key) || !row.getClientRects().length) continue;
        const bounds = row.getBoundingClientRect();
        if (bounds.bottom > 0 && bounds.top < window.innerHeight) keys.add(key);
      }
      if (!keys.size) return;
      busy = true;
      try {
        const ids = [...keys].flatMap((key) => live.get(key) ?? []);
        const result = await invoke<RunTextReading[]>("runText", { surface, ids });
        if (!stopped && Array.isArray(result)) {
          for (const key of keys) cache.tried.add(key);
          for (const row of result) {
            const key = runTextKey(row);
            if (keys.has(key)) cache.rows.set(key, row.text);
          }
          setReading({ command, purpose, rows: new Map(cache.rows) });
        }
      } catch {
        // Retry only after a viewport or queue change. This optional text must not interrupt the line itself.
        return;
      } finally {
        busy = false;
      }
      if (keys.size === RUN_TEXT_LIMIT) schedule();
    }
    const observer = inline ? new MutationObserver(schedule) : undefined;
    observer?.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-cut", "data-run-text"] });
    const sizes = inline ? new ResizeObserver(schedule) : undefined;
    sizes?.observe(root);
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      sizes?.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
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

export function RunTextOnce({ run, text, surface, invoke }: {
  run: Run; text?: RunText; surface: SurfaceName; invoke: PanelProps["invoke"];
}) {
  const [ask, setAsk] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [extra, setExtra] = useState<RunText | null>();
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
      const found = await invoke<RunTextReading[]>("runText", { surface, ids: [run.id], once: true });
      const row = found.find((row) => runTextKey(row) === runTextKey(run));
      setExtra(row && (row.text.command || row.text.purpose) ? row.text : null);
    } catch { setExtra(null); }
    finally { setWaiting(false); }
  }
  const added = extra && {
    command: text?.command ? undefined : extra.command,
    folder: text?.folder ? undefined : extra.folder,
    purpose: text?.purpose ? undefined : extra.purpose,
    guessed: extra.guessed,
  };
  return <div className="hrq-run-text-once">
    <RunTextDetails text={added || undefined} pinned />
    <button ref={trigger} type="button" className="hrq-more" disabled={waiting} aria-expanded={ask || !!extra}
      onClick={() => {
        if (!extra) setAsk(!ask);
        setExtra(undefined);
      }}>
      {waiting ? "Reading run details…" : extra ? "Hide extra details" : "Read command and purpose"}
    </button>
    {extra === null && <small role="status">No extra details are available for this run.</small>}
    {ask && <div className="hrq-cost-ask" role="group" aria-label="Before you read this run">
      <ReadingCost purpose once />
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
