import type { PanelProps } from "@infinitary/contracts";
import { Button } from "@infinitary/ui";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Run } from "./line.ts";
import {
  HOVER_READ_DELAY_MS,
  RUN_TEXT_LIMIT,
  RUN_TEXT_MODES,
  RUN_TEXT_OPTIONS,
  type RunText,
  type RunTextFields,
  type RunTextMode,
  type RunTextOption,
  type RunTextReading,
  type RunTextScope,
  runTextKey,
  runTextLifetime,
  runTextModeRank,
} from "./run-text.ts";
import type { SurfaceName } from "./words.ts";

export type RunTextAsk = { option: RunTextOption; to: RunTextMode };

export function RunTextModePicker({ option, mode, surface, saving, ask, onAsk, onSave }: {
  option: RunTextOption;
  mode: RunTextMode;
  surface: SurfaceName;
  saving?: boolean;
  ask: RunTextAsk | null;
  onAsk: (ask: RunTextAsk | null) => void;
  onSave: (mode: RunTextMode) => void;
}) {
  const buttons = useRef<Partial<Record<RunTextMode, HTMLButtonElement | null>>>({});
  const restore = useRef<RunTextMode | null>(null);
  const { label, hint } = RUN_TEXT_OPTIONS[option];
  const surfaceLabel = surface === "rail" ? "Rail" : "Full list";
  const pending = ask?.option === option && runTextModeRank(ask.to) > runTextModeRank(mode) ? ask.to : null;
  const fromHover = mode === "hover" && pending === "rows";
  const askTitle = fromHover ? "Before you show this on rows" : "Before you turn this on";
  const askAria = pending === "hover"
    ? `Before you turn on ${label.toLowerCase()} on hover`
    : fromHover
      ? `Before you show ${label.toLowerCase()} on rows`
      : `Before you turn on ${label.toLowerCase()}`;

  useLayoutEffect(() => {
    if (!saving && restore.current) {
      const target = buttons.current[restore.current];
      restore.current = null;
      target?.focus();
    }
  }, [ask, saving]);

  return (
    <div className="hrq-run-text-ctl">
      <div className="hrq-run-text-head">
        <strong>{label}</strong>
        <small>{hint}</small>
      </div>
      <div className="hrq-seg-pills" role="group" aria-label={`${surfaceLabel} ${label.toLowerCase()}`}>
        {RUN_TEXT_MODES.map((opt) => (
          <button
            key={opt.id}
            ref={(node) => { buttons.current[opt.id] = node; }}
            type="button"
            aria-pressed={mode === opt.id}
            aria-expanded={pending === opt.id ? true : undefined}
            disabled={saving}
            onClick={() => {
              if (opt.id === mode) {
                if (pending !== null) onAsk(null);
                return;
              }
              if (runTextModeRank(opt.id) > runTextModeRank(mode)) {
                onAsk(pending === opt.id ? null : { option, to: opt.id });
              } else {
                restore.current = opt.id;
                onAsk(null);
                onSave(opt.id);
              }
            }}
          >
            {opt.label}
          </button>
        ))}
      </div>
      {pending && (
        <div className="hrq-cost-ask" role="group" aria-label={askAria}>
          <strong>{askTitle}</strong>
          <ReadingCost purpose={option === "showPurpose"} scope={pending} />
          <div>
            <Button size="sm" variant="secondary" disabled={saving} onClick={() => { restore.current = mode; onAsk(null); }}>
              {mode === "hover" ? "Keep on hover" : "Keep off"}
            </Button>
            <Button size="sm" disabled={saving} onClick={() => { restore.current = pending; onAsk(null); onSave(pending); }}>
              {fromHover ? "Show on rows" : "Turn on"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function ReadingCost({ purpose, scope }: { purpose: boolean; scope: "once" | RunTextScope }) {
  const commandLine = scope === "once"
    ? "Reads this run’s command line."
    : scope === "hover"
      ? "Reads the command line only of the run you point at, focus, or pin on this Linux computer."
      : "Reads the command line of the runs shown on this Linux computer.";
  const purposeLine = scope === "once"
    ? "Opens this task’s session files to find what the crewmate said."
    : scope === "hover"
      ? "Opens that task’s session files to find what the crewmate said."
      : "Opens those tasks’ session files to find what the crewmate said.";
  return <ul>
    <li>{commandLine}</li>
    {purpose && <li>{purposeLine}</li>}
    <li>Hides values with telling names, such as passwords or tokens. A password under an ordinary name can still show.</li>
    <li>These details can appear on other devices signed in to Infinitary when you view your home queue there. The panel doesn’t save them.</li>
  </ul>;
}

const empty = new Map<string, RunText>();
const emptyResult: { rowText: ReadonlyMap<string, RunText>; detailText: ReadonlyMap<string, RunText> } = { rowText: empty, detailText: empty };

type CachedEntry = { commandLoaded: boolean; purposeLoaded: boolean; text: RunText };
type CacheState = {
  surface: SurfaceName;
  commandMode: RunTextMode;
  purposeMode: RunTextMode;
  entries: Map<string, CachedEntry>;
  hoverMissed: Set<string>;
};
type ReadingState = {
  surface: SurfaceName;
  commandMode: RunTextMode;
  purposeMode: RunTextMode;
  rowCommand: boolean;
  rowPurpose: boolean;
  rowText: Map<string, RunText>;
  detailText: Map<string, RunText>;
};

function pickText(text: RunText, command: boolean, purpose: boolean): RunText | undefined {
  const out: RunText = {};
  if (command && text.command) {
    out.command = text.command;
    if (text.folder) out.folder = text.folder;
  }
  if (purpose && text.purpose) {
    out.purpose = text.purpose;
    if (text.guessed) out.guessed = true;
  }
  return out.command || out.purpose ? out : undefined;
}

function sameText(a: RunText | undefined, b: RunText | undefined): boolean {
  return a?.command === b?.command && a?.folder === b?.folder && a?.purpose === b?.purpose && a?.guessed === b?.guessed;
}

function buildMap(entries: Map<string, CachedEntry>, command: boolean, purpose: boolean, prev?: Map<string, RunText>): Map<string, RunText> {
  if (!command && !purpose) return empty;
  const next = new Map<string, RunText>();
  for (const [key, entry] of entries) {
    const picked = pickText(entry.text, command, purpose);
    if (picked) next.set(key, picked);
  }
  if (prev && prev.size === next.size) {
    let unchanged = true;
    for (const [key, value] of next) if (!sameText(prev.get(key), value)) { unchanged = false; break; }
    if (unchanged) return prev;
  }
  return next;
}

function clampMap(map: Map<string, RunText>, command: boolean, purpose: boolean): Map<string, RunText> {
  if (!map.size || (!command && !purpose)) return empty;
  const next = new Map<string, RunText>();
  for (const [key, value] of map) {
    const picked = pickText(value, command, purpose);
    if (picked) next.set(key, picked);
  }
  return next;
}

function mergeEntry(entries: Map<string, CachedEntry>, key: string, incoming: RunText, reqCommand: boolean, reqPurpose: boolean) {
  const prev = entries.get(key);
  const text: RunText = { ...prev?.text };
  if (reqCommand) {
    if (incoming.command) {
      text.command = incoming.command;
      if (incoming.folder) text.folder = incoming.folder;
      else delete text.folder;
    } else {
      delete text.command;
      delete text.folder;
    }
  }
  if (reqPurpose) {
    if (incoming.purpose) {
      text.purpose = incoming.purpose;
      if (incoming.guessed) text.guessed = true;
      else delete text.guessed;
    } else {
      delete text.purpose;
      delete text.guessed;
    }
  }
  entries.set(key, {
    commandLoaded: reqCommand || !!prev?.commandLoaded,
    purposeLoaded: reqPurpose || !!prev?.purposeLoaded,
    text,
  });
}

function stripCache(entries: Map<string, CachedEntry>, dropCommand: boolean, dropPurpose: boolean): boolean {
  if (!dropCommand && !dropPurpose) return false;
  let changed = false;
  for (const [key, entry] of entries) {
    const nextText: RunText = { ...entry.text };
    let nextCmd = entry.commandLoaded;
    let nextPurp = entry.purposeLoaded;
    let entryChanged = false;
    if (dropCommand && (nextCmd || nextText.command || nextText.folder)) {
      delete nextText.command;
      delete nextText.folder;
      nextCmd = false;
      entryChanged = true;
    }
    if (dropPurpose && (nextPurp || nextText.purpose || nextText.guessed)) {
      delete nextText.purpose;
      delete nextText.guessed;
      nextPurp = false;
      entryChanged = true;
    }
    if (!nextCmd && !nextPurp && !nextText.command && !nextText.purpose) {
      entries.delete(key);
      changed = true;
    } else if (entryChanged) {
      entries.set(key, { commandLoaded: nextCmd, purposeLoaded: nextPurp, text: nextText });
      changed = true;
    }
  }
  return changed;
}

export function useRunText({ area, shown, commandMode, purposeMode, surface, invoke, runs, inline, active, pinned }: {
  area: RefObject<HTMLElement | null>;
  shown: boolean;
  commandMode: RunTextMode;
  purposeMode: RunTextMode;
  surface: SurfaceName;
  invoke: PanelProps["invoke"];
  runs: Map<string, Run>;
  /** When no inline lines are drawn, only hovered, focused, or pinned runs are read. */
  inline: boolean;
  active: Run | undefined;
  pinned: boolean;
}): { rowText: ReadonlyMap<string, RunText>; detailText: ReadonlyMap<string, RunText> } {
  const [reading, setReading] = useState<ReadingState>();
  const rowCommand = inline && commandMode === "rows";
  const rowPurpose = inline && purposeMode === "rows";
  const detailCommand = commandMode !== "off";
  const detailPurpose = purposeMode !== "off";
  const activeId = active?.id && active.exitedAt === undefined ? active.id : undefined;
  const activeKey = active && activeId ? runTextKey(active) : undefined;
  const cacheRef = useRef<CacheState | undefined>(undefined);
  const readingRef = useRef<ReadingState | undefined>(undefined);
  readingRef.current = reading;
  const liveRef = useRef<Map<string, string>>(new Map());
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;
  const triggerHoverRef = useRef<(() => void) | null>(null);

  const commit = (cache: CacheState) => {
    const prev = readingRef.current;
    const sameContext = prev?.surface === surface && prev.commandMode === commandMode && prev.purposeMode === purposeMode && prev.rowCommand === rowCommand && prev.rowPurpose === rowPurpose;
    const rowText = buildMap(cache.entries, rowCommand, rowPurpose, sameContext ? prev.rowText : undefined);
    const detailText = buildMap(cache.entries, detailCommand, detailPurpose, sameContext ? prev.detailText : undefined);
    if (sameContext && rowText === prev.rowText && detailText === prev.detailText) return;
    setReading({ surface, commandMode, purposeMode, rowCommand, rowPurpose, rowText, detailText });
  };
  // Route async effect completions through the latest commit closure so a view switch cannot commit stale row flags.
  const commitRef = useRef(commit);
  commitRef.current = commit;

  // Keep cache scoped to active modes and prune vanished runs or stepped-down fields before hover/row effects run.
  useEffect(() => {
    if (!shown || (!detailCommand && !detailPurpose)) {
      cacheRef.current = undefined;
      liveRef.current = new Map();
      setReading(undefined);
      return;
    }
    const live = new Map([...runs.values()].flatMap((run) => run.id && run.exitedAt === undefined ? [[runTextKey(run), run.id] as const] : []));
    liveRef.current = live;
    const prev = cacheRef.current;
    if (!prev || prev.surface !== surface) {
      cacheRef.current = { surface, commandMode, purposeMode, entries: new Map(), hoverMissed: new Set() };
      setReading(undefined);
      return;
    }
    const dropCommand = runTextModeRank(commandMode) < runTextModeRank(prev.commandMode);
    const dropPurpose = runTextModeRank(purposeMode) < runTextModeRank(prev.purposeMode);
    const modeChanged = prev.commandMode !== commandMode || prev.purposeMode !== purposeMode;
    prev.commandMode = commandMode;
    prev.purposeMode = purposeMode;
    // Stepping down clears cached entries for that field so prefetched batch text never lingers in hover memory.
    stripCache(prev.entries, dropCommand, dropPurpose);
    if (modeChanged) prev.hoverMissed.clear();
    for (const key of prev.entries.keys()) if (!live.has(key)) prev.entries.delete(key);
    for (const key of prev.hoverMissed) if (!live.has(key)) prev.hoverMissed.delete(key);
    commitRef.current(prev);
  }, [shown, surface, commandMode, purposeMode, rowCommand, rowPurpose, detailCommand, detailPurpose, runs]);

  // Batch visible rows only when inline lines are active and at least one field is in "rows" mode.
  useEffect(() => {
    if (!shown || (!rowCommand && !rowPurpose) || !area.current) return;
    const cache = cacheRef.current;
    if (!cache || cache.surface !== surface) return;
    const root = area.current;
    let stopped = false;
    let frame = 0;
    let busy = false;
    let dirty = false;
    let retry = 0;
    let retried = false;
    const missed = new Set<string>();
    const observed = new Set<Element>();
    const visible = new Set<Element>();
    const unread = (key: string) => {
      if (missed.has(key)) return false;
      const entry = cache.entries.get(key);
      return (rowCommand && !entry?.commandLoaded) || (rowPurpose && !entry?.purposeLoaded);
    };
    const schedule = () => {
      if (stopped) return;
      if (busy) dirty = true;
      else if (!frame) frame = requestAnimationFrame(() => void update());
    };
    async function update() {
      frame = 0;
      const live = liveRef.current;
      const keys = new Set<string>();
      for (const row of visible) {
        if (keys.size >= RUN_TEXT_LIMIT) break;
        if (!(row instanceof HTMLElement) || !root.contains(row) || row.closest("[data-cut]")) continue;
        const run = runs.get(row.dataset.blockKey ?? "");
        if (!run?.id || run.exitedAt !== undefined) continue;
        const key = runTextKey(run);
        if (live.has(key) && unread(key)) keys.add(key);
      }
      if (!keys.size) return;
      busy = true;
      try {
        const ids = [...keys].flatMap((key) => live.get(key) ?? []);
        const result = await invoke<RunTextReading[]>("runText", { surface, ids, scope: "rows" }).catch(() => undefined);
        if (stopped) return;
        if (Array.isArray(result)) {
          for (const row of result) {
            const key = runTextKey(row);
            if (keys.has(key) && liveRef.current.has(key)) mergeEntry(cache.entries, key, row.text, rowCommand, rowPurpose);
          }
          commitRef.current(cache);
        }
      } finally {
        if (!stopped) {
          for (const key of keys) if (unread(key)) missed.add(key);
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
    const intersection = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver((entries) => {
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
  }, [area, shown, rowCommand, rowPurpose, commandMode, purposeMode, surface, invoke, runs]);

  // Single-run hover/focus/pin reads wait 150 ms while unpinned so pointer sweeps avoid scanning session files, and fire immediately when pinned.
  useEffect(() => {
    triggerHoverRef.current = null;
    if (!shown || (!detailCommand && !detailPurpose) || !activeKey || !activeId) return;
    const cache = cacheRef.current;
    if (!cache || cache.surface !== surface) return;
    let stopped = false;
    let timer = 0;
    let retry = 0;
    let retried = false;
    let inFlight = false;
    const needsRead = () => {
      if (retry || cache.hoverMissed.has(activeKey)) return false;
      const entry = cache.entries.get(activeKey);
      return (detailCommand && !entry?.commandLoaded) || (detailPurpose && !entry?.purposeLoaded);
    };
    async function fire() {
      if (timer) { clearTimeout(timer); timer = 0; }
      if (stopped || inFlight || !liveRef.current.has(activeKey) || !needsRead()) return;
      inFlight = true;
      try {
        const result = await invoke<RunTextReading[]>("runText", { surface, ids: [activeId], scope: "hover" }).catch(() => undefined);
        if (stopped || !liveRef.current.has(activeKey)) return;
        if (Array.isArray(result)) {
          for (const row of result) {
            if (runTextKey(row) === activeKey) mergeEntry(cache.entries, activeKey, row.text, detailCommand, detailPurpose);
          }
          commitRef.current(cache);
        }
      } finally {
        inFlight = false;
        if (!stopped && needsRead()) {
          // Defer poisoning hoverMissed until the retry fails so leaving before 500 ms never blocks later reads.
          if (!retried) {
            retry = window.setTimeout(() => {
              retry = 0;
              retried = true;
              void fire();
            }, 500);
          } else {
            cache.hoverMissed.add(activeKey);
          }
        }
      }
    }
    triggerHoverRef.current = () => { void fire(); };
    if (needsRead()) {
      if (pinnedRef.current) void fire();
      else timer = window.setTimeout(() => { timer = 0; void fire(); }, HOVER_READ_DELAY_MS);
    }
    return () => {
      stopped = true;
      triggerHoverRef.current = null;
      clearTimeout(timer);
      clearTimeout(retry);
    };
  }, [shown, surface, commandMode, purposeMode, detailCommand, detailPurpose, invoke, activeKey, activeId]);

  useEffect(() => {
    if (pinned && activeKey) triggerHoverRef.current?.();
  }, [pinned, activeKey]);

  if (!shown || (!detailCommand && !detailPurpose) || !reading || reading.surface !== surface) return emptyResult;
  const cmdDropped = runTextModeRank(commandMode) < runTextModeRank(reading.commandMode);
  const purpDropped = runTextModeRank(purposeMode) < runTextModeRank(reading.purposeMode);
  const rowText = !cmdDropped && !purpDropped && reading.rowCommand === rowCommand && reading.rowPurpose === rowPurpose
    ? reading.rowText
    : clampMap(reading.rowText, rowCommand && commandMode === reading.commandMode, rowPurpose && purposeMode === reading.purposeMode);
  const detailText = !cmdDropped && !purpDropped
    ? reading.detailText
    : clampMap(reading.detailText, detailCommand && !cmdDropped, detailPurpose && !purpDropped);
  return { rowText, detailText };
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
      <ReadingCost purpose={fields.purpose} scope="once" />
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
