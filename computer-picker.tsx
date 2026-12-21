import { Button, focusWithRing } from "@infinitary/ui";
import { type KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import {
  type ComputerDotTone,
  type ComputerReadingStatus,
  type ComputerResources,
  type ComputerSummary,
  type MemoryPressure,
  type MeterTone,
  computerDotTone,
  filterComputers,
  fleetAlertCounts,
  hasPairedComputers,
  unknownReadingLabel,
} from "./computers.ts";
import type { Run, RunUsage } from "./line.ts";
import { Check } from "./menu-popover.tsx";
import { StoppedNotice } from "./stopped-view.tsx";
import { TotalBars } from "./usage-views.tsx";

const NO_RUNS: Run[] = [];
const NO_USAGE: Record<string, RunUsage | undefined> = {};
const FILTER_THRESHOLD = 6;

function homePossessive(homeLabel: string): string {
  return homeLabel === "Home computer" ? "the home computer’s" : `${homeLabel}’s`;
}

function homeButtonLabel(homeLabel: string): string {
  return homeLabel === "Home computer" ? "Show home computer’s queue" : `Show ${homeLabel}’s queue`;
}

function homeNameInSentence(homeLabel: string): string {
  return homeLabel === "Home computer" ? "the home computer" : homeLabel;
}

function dotClass(tone: ComputerDotTone): string {
  return tone === "accent" ? "hrq-comp-dot" : `hrq-comp-dot is-${tone}`;
}

function MetricCell({ pct, tone }: { pct: number | null; tone: MeterTone }) {
  if (pct === null) {
    return (
      <span className="hrq-comp-metric">
        <span>—</span>
      </span>
    );
  }
  const toneClass = tone === "danger" ? " is-danger" : tone === "warn" ? " is-warn" : "";
  return (
    <span className={`hrq-comp-metric${toneClass}`}>
      <span>{pct}%</span>
      <span className="hrq-comp-mbar" aria-hidden="true">
        <i style={{ width: `${pct}%` }} />
      </span>
    </span>
  );
}

function Chevron() {
  return (
    <svg className="hrq-comp-chev" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

export function ComputerPicker({
  computers,
  selectedId,
  onSelect,
  open,
  onOpenChange,
  onOpen,
  registerOverlay,
}: {
  computers: readonly ComputerSummary[];
  selectedId: string | null;
  onSelect: (computerId: string | null) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpen?: () => void;
  registerOverlay?: (node: HTMLElement | null) => void;
}) {
  const hasPaired = hasPairedComputers(computers);
  const [query, setQuery] = useState("");
  const queryRef = useRef(query);
  queryRef.current = query;
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dialogId = useId();
  const listboxId = useId();
  const showFilter = computers.length >= FILTER_THRESHOLD;
  const showFilterRef = useRef(showFilter);
  showFilterRef.current = showFilter;

  useEffect(() => {
    if (!hasPaired && open) onOpenChange(false);
  }, [hasPaired, open, onOpenChange]);

  useEffect(() => {
    if (!open || !showFilter) setQuery("");
  }, [open, showFilter]);

  useEffect(() => {
    if (!open) return;
    const target = showFilterRef.current
      ? searchRef.current
      : listRef.current?.querySelector<HTMLButtonElement>('[role="option"][aria-selected="true"]')
        ?? listRef.current?.querySelector<HTMLButtonElement>('[role="option"]');
    target?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (showFilterRef.current && queryRef.current.length > 0) {
        setQuery("");
        searchRef.current?.focus();
        return;
      }
      onOpenChange(false);
      if (triggerRef.current) focusWithRing(triggerRef.current);
    };
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (wrapRef.current?.contains(target)) return;
      onOpenChange(false);
    };
    const onBlur = () => onOpenChange(false);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("blur", onBlur);
    };
  }, [open, onOpenChange]);

  const setPopNode = useCallback((node: HTMLElement | null) => {
    registerOverlay?.(node);
  }, [registerOverlay]);

  if (!hasPaired) return null;

  const active = computers.find((c) => c.id === selectedId)
    ?? computers.find((c) => c.id === null)
    ?? computers[0];
  const alerts = fleetAlertCounts(computers, active.id);
  const visible = showFilter ? filterComputers(computers, query) : computers;
  const trimmedQuery = query.trim();

  const toggle = () => {
    if (open) {
      setQuery("");
      onOpenChange(false);
      return;
    }
    setQuery("");
    onOpen?.();
    onOpenChange(true);
  };

  const pick = (id: string | null, viaKeyboard: boolean) => {
    onSelect(id);
    setQuery("");
    onOpenChange(false);
    const trigger = triggerRef.current;
    if (!trigger) return;
    // Match header menus: ring focus only on keyboard activation so mouse picks leave no stray outline.
    if (viaKeyboard) focusWithRing(trigger);
    else trigger.focus();
  };

  const onDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const options = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])];
    if (options.length === 0) return;
    event.preventDefault();
    const current = options.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown"
      ? (current + 1) % options.length
      : current <= 0 ? options.length - 1 : current - 1;
    options[next].focus();
  };

  const triggerAriaLabel = [
    `Choose computer: ${active.label}${active.id === null ? " (Home)" : ""}`,
    alerts.total > 0 ? `${alerts.total} alert${alerts.total === 1 ? "" : "s"}` : "",
    `${computers.length} computers`,
  ].filter(Boolean).join(", ");

  return (
    <div className="hrq-comp-pick" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className="hrq-comp-trig"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        aria-label={triggerAriaLabel}
        title={active.label}
        onClick={toggle}
      >
        <span className={dotClass(computerDotTone(active))} aria-hidden="true" />
        <span className="hrq-comp-trig-name">{active.label}</span>
        {active.id === null && <span className="hrq-comp-home-tag">Home</span>}
        <span className="hrq-comp-trig-meta">
          {alerts.total > 0 && (
            <span
              className={`hrq-comp-alert-pill${alerts.danger ? " is-danger" : ""}`}
              title={alerts.title}
            >
              <span className={dotClass(alerts.danger ? "danger" : "warn")} aria-hidden="true" />
              {alerts.total}
            </span>
          )}
          <span className="hrq-comp-trig-count">{computers.length}</span>
          <Chevron />
        </span>
      </button>

      {open && (
        <div
          id={dialogId}
          ref={setPopNode}
          className="hrq-comp-pop"
          role="dialog"
          aria-label="Choose computer"
          onKeyDown={onDialogKeyDown}
        >
          {showFilter && (
            <input
              ref={searchRef}
              type="search"
              className="hrq-comp-search"
              value={query}
              placeholder={`Filter ${computers.length} computers…`}
              aria-label="Filter computers"
              onChange={(event) => setQuery(event.target.value)}
            />
          )}
          <div className="hrq-comp-pop-head" aria-hidden="true">
            <span>Computer</span>
            <span>CPU</span>
            <span>RAM</span>
            <span />
          </div>
          {visible.length === 0 ? (
            <div className="hrq-comp-empty" role="status">
              No computers match “{trimmedQuery}”.
            </div>
          ) : (
            <div ref={listRef} id={listboxId} className="hrq-comp-pop-list" role="listbox" aria-label="Computers">
              {visible.map((computer) => {
                const selected = computer.id === active.id;
                const statusNote = computer.status === "unknown"
                  ? ` · ${unknownReadingLabel(computer.unknownReason)}`
                  : computer.memoryPressure === "warning" || computer.memoryPressure === "critical"
                    ? ` · Memory pressure: ${computer.memoryPressure}`
                    : "";
                return (
                  <button
                    key={computer.id ?? "__home__"}
                    type="button"
                    className="hrq-comp-opt"
                    role="option"
                    aria-selected={selected}
                    data-computer-id={computer.id ?? "__home__"}
                    title={`${computer.label}${statusNote}`}
                    onClick={(event) => pick(computer.id, event.detail === 0)}
                  >
                    <span className="hrq-comp-item-main">
                      <span className={dotClass(computerDotTone(computer))} aria-hidden="true" />
                      <span className="hrq-comp-item-name">{computer.label}</span>
                      {computer.id === null && <span className="hrq-comp-home-tag">Home</span>}
                    </span>
                    {computer.status === "unknown" ? (
                      <span className="hrq-comp-item-unknown">{unknownReadingLabel(computer.unknownReason)}</span>
                    ) : (
                      <>
                        <MetricCell pct={computer.cpuPct} tone={computer.cpuTone} />
                        <MetricCell pct={computer.ramPct} tone={computer.ramTone} />
                      </>
                    )}
                    <span className="hrq-comp-check">{selected ? <Check /> : null}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function PairedComputerStatus({ status, unknownReason, memoryPressure }: {
  status: ComputerReadingStatus;
  unknownReason?: string;
  memoryPressure?: MemoryPressure;
}) {
  if (status === "unknown") {
    return <p className="hrq-comp-status" role="status">{unknownReadingLabel(unknownReason)}</p>;
  }
  if (memoryPressure === "warning" || memoryPressure === "critical") {
    return (
      <p className={`hrq-comp-pressure is-${memoryPressure}`} role="status">
        Memory pressure: {memoryPressure}
      </p>
    );
  }
  return null;
}

/** Shown in place of home's queue rows so home runs are never mistaken for the paired computer's. */
export function PairedComputerNotice({ pairedLabel, homeLabel, runningCount, waitingCount, stoppedAt, now, onShowHome }: {
  pairedLabel: string;
  homeLabel: string;
  runningCount: number;
  waitingCount: number;
  /** When home's queue was last read, while the background process is stopped. */
  stoppedAt: number | undefined;
  now: number;
  onShowHome: () => void;
}) {
  const possessive = homePossessive(homeLabel);
  const parts = [
    runningCount > 0 ? `${runningCount} running` : "",
    waitingCount > 0 ? `${waitingCount} waiting` : "",
  ].filter(Boolean);
  return (
    <section className="hrq-comp-notice" aria-label={`${pairedLabel} heavy-run queue status`}>
      <h3 className="hrq-comp-notice-title">Heavy-run queue unavailable for {pairedLabel}</h3>
      <p>Infinitary only shares {possessive} heavy-run queue with panels right now.</p>
      {parts.length > 0 && (
        <p className="hrq-comp-notice-counts">
          {parts.join(", ")} on {homeNameInSentence(homeLabel)}.
        </p>
      )}
      {stoppedAt !== undefined && <StoppedNotice at={stoppedAt} now={now} on={homeNameInSentence(homeLabel)} />}
      <Button size="sm" variant="secondary" onClick={onShowHome}>
        {homeButtonLabel(homeLabel)}
      </Button>
    </section>
  );
}

export function PairedRailView({ paired, homeLabel, runningCount, waitingCount, stoppedAt, now, onShowHome }: {
  paired: {
    id: string;
    label: string;
    resources: ComputerResources | null;
    status: ComputerReadingStatus;
    unknownReason?: string;
    memoryPressure?: MemoryPressure;
  };
  homeLabel: string;
  runningCount: number;
  waitingCount: number;
  /** When home's queue was last read, while the background process is stopped. */
  stoppedAt: number | undefined;
  now: number;
  onShowHome: () => void;
}) {
  return (
    <div className="hrq-paired">
      <TotalBars
        scope="computer"
        visible
        computer={paired.resources}
        runs={NO_RUNS}
        usageByRunId={NO_USAGE}
        computerLabel={paired.label}
      />
      <PairedComputerStatus
        status={paired.status}
        unknownReason={paired.unknownReason}
        memoryPressure={paired.memoryPressure}
      />
      <PairedComputerNotice
        pairedLabel={paired.label}
        homeLabel={homeLabel}
        runningCount={runningCount}
        waitingCount={waitingCount}
        stoppedAt={stoppedAt}
        now={now}
        onShowHome={onShowHome}
      />
    </div>
  );
}
