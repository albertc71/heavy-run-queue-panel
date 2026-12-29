import { type CSSProperties, Fragment, useEffect, useState } from "react";
import { MemoryOwners, type MemoryOwnerHost } from "./memory-owners-view.tsx";
import { DEFAULT_PACE_MS, FINISHED_WINDOW_OPTIONS, type Run, type RunUsage, type UsagePoint } from "./line.ts";
import type { TaskInfo } from "./use-line.ts";
import { isRunTextOption } from "./run-text.ts";
import { type RunTextAsk, RunTextModePicker } from "./run-text-view.tsx";
import {
  CLOSED_TASK,
  DEFAULT_SURFACE_DISPLAY,
  RUN_DISPLAY_OPTIONS,
  SURFACE_TOGGLES,
  type SurfaceDisplaySetting,
  type SurfaceName,
  type SurfaceToggleKey,
  TOTAL_SCOPE_OPTIONS,
  type TotalScope,
  type ComputerResources,
  type RunDisplayMode,
  ask1,
  buildTrendShapes,
  computeRunningTotals,
  gbValue,
  isDefaultSurfaceDisplay,
  qty1,
  round2,
  smoothMeter,
  runNumbers,
} from "./words.ts";

export function TotalBars({ scope, visible, computer, runs, usageByRunId, layered, computerLabel, memoryOwners }: {
  scope: TotalScope;
  visible: boolean;
  computer: ComputerResources | null;
  runs: Run[];
  usageByRunId: Record<string, RunUsage | undefined>;
  layered?: boolean;
  computerLabel?: string;
  memoryOwners?: MemoryOwnerHost & { enabled: boolean };
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!memoryOwners?.enabled || !visible) setOpen(false);
  }, [memoryOwners?.enabled, visible]);
  if (!visible) return null;
  const totals = scope === "running" ? computeRunningTotals(runs, usageByRunId) : null;
  const rows = [
    { label: "CPU", used: totals ? totals.cpuUsed : computer?.cpuUsed, total: totals ? totals.cpuAsked : computer?.cpu, unit: "" },
    { label: "RAM", used: totals ? totals.memoryUsedBytes : computer?.memoryUsedBytes, total: totals ? totals.memoryAskedBytes : computer?.memoryBytes, unit: " GB" },
  ];
  const areaLabel = scope === "computer"
    ? (computerLabel ? `${computerLabel} resource total` : "This computer resource total")
    : "Running tasks resource total";
  return <div className={`hrq-total-bars${layered ? " is-layered" : ""}`} role="region" aria-label={areaLabel}>
    {rows.map(({ label, used, total, unit }) => {
      const meter = smoothMeter(used, total);
      const display = (value: number | null | undefined) => qty1(value == null ? value : unit ? value / 2 ** 30 : value);
      const validTotal = total != null && Number.isFinite(total) && total > 0;
      const text = validTotal ? `${display(used)} / ${display(total)}${unit}` : "—";
      return <div className={`hrq-total-row${meter.percent === null ? " is-gap" : ""}`} key={label}>
        <span>{label}</span>
        <div className={`hrq-total-track ${meter.tone}`} role="meter" aria-label={`${label} total`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={meter.percent ?? undefined} aria-valuetext={meter.percent === null ? (validTotal ? `Unavailable of ${display(total)}${unit}` : "Unavailable") : `${display(used)} of ${display(total)}${unit}`}>
          {meter.percent !== null && <span style={{ width: `${meter.percent}%` }} />}
        </div>
        <span className="hrq-total-value">{text}</span>
        {label === "RAM" && memoryOwners?.enabled && <button type="button" className="hrq-total-button" aria-label="Memory owners" aria-expanded={open} onClick={() => setOpen((value) => !value)} />}
      </div>;
    })}
    {open && memoryOwners?.enabled && <MemoryOwners host={{ ...memoryOwners, available: memoryOwners.available && scope === "computer" }} computer={computer} runs={runs} usage={usageByRunId} />}
  </div>;
}

function RunMath({ mode, value, asked, now, ask, points, metric, nowAt, paceMs, maxGapMs }: {
  mode: RunDisplayMode;
  value: number | null;
  asked: number;
  now: string;
  ask: string;
  points?: UsagePoint[];
  metric: "cpu" | "ram";
  nowAt: number;
  paceMs: number;
  maxGapMs?: number;
}) {
  const gap = value === null || !Number.isFinite(value);
  const excess = !gap && value > asked;
  const cls = gap ? "gap" : excess ? "excess" : "";
  const pct = gap || asked <= 0 ? 0 : Math.min(100, Math.max(0, (value / asked) * 100));
  const number = (
    <span className="hrq-math-num">
      <b className={cls || undefined}>{now}</b>
      <i>/ <span className="hrq-math-ask">{ask}</span></i>
    </span>
  );

  if (mode === "trends") {
    const { path, dots } = buildTrendShapes(points ?? [], metric, asked, nowAt, paceMs, maxGapMs);
    return (
      <span className="hrq-math">
        <span className={`hrq-trend${cls ? ` ${cls}` : ""}`} aria-hidden="true">
          <svg viewBox="0 0 60 22" width="100%" height="21" preserveAspectRatio="none">
            <path d="M0 7H60" stroke="var(--fg-3)" strokeWidth="1" strokeDasharray="2 3" fill="none" />
            {path && (
              <path
                d={path}
                vectorEffect="non-scaling-stroke"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinejoin="round"
                fill="none"
              />
            )}
            {dots.map((dot, idx) => (
              <circle key={idx} cx={dot.cx.toFixed(1)} cy={dot.cy.toFixed(1)} r="1.6" fill="currentColor" />
            ))}
          </svg>
        </span>
        {number}
      </span>
    );
  }

  return (
    <span className={`hrq-math${mode === "compact" ? " is-compact" : ""}`}>
      <span className={`hrq-meter${cls ? ` ${cls}` : ""}`} aria-hidden="true">
        <span className="hrq-meter-fill" style={{ transform: `translateX(${pct - 100}%)` }} />
      </span>
      {mode !== "compact" && number}
    </span>
  );
}

/**
 * Each column's longest now and longest ask among a table's runs, in characters of the mono font. Each part reserves
 * its own, so the decimal points and slashes of a column line up whatever the rows print.
 */
export function numberColumns(runs: Run[], usageByRunId: Record<string, RunUsage | undefined>): CSSProperties {
  const rows = runs.map((run) => runNumbers(run, run.id ? usageByRunId[run.id] : undefined));
  const longest = (column: number, part: "now" | "ask") => Math.max(0, ...rows.map((row) => row[column][part].length));
  return {
    "--hrq-cpu-now": longest(0, "now"),
    "--hrq-cpu-ask": longest(0, "ask"),
    "--hrq-ram-now": longest(1, "now"),
    "--hrq-ram-ask": longest(1, "ask"),
  } as CSSProperties;
}

/**
 * The column widths of a waiting list, as the longest text of each in characters. Every row takes its widths from here,
 * so a row lays out alone; columns shared as one grid would lay out every row for a change to one.
 */
export function waitColumns({ asks, ages, counts, oneDecimal }: {
  /** Every ask a CPU or RAM cell prints, the total among them. */
  asks: { cpu: number; memoryBytes: number }[];
  ages: string[];
  /** The runs of each task whose row has a button for them. */
  counts: number[];
  oneDecimal: boolean;
}): CSSProperties {
  const longest = (words: string[]) => Math.max(0, ...words.map((word) => word.length));
  return {
    "--hrq-wait-cpu": longest(asks.map((ask) => String(oneDecimal ? ask1(ask.cpu) : round2(ask.cpu)))),
    "--hrq-wait-ram": longest(asks.map((ask) => String(oneDecimal ? ask1(ask.memoryBytes / 2 ** 30) : gbValue(ask.memoryBytes)))),
    "--hrq-wait-age": longest(ages),
    "--hrq-wait-count": longest(counts.map((count) => `${count} runs`)),
  } as CSSProperties;
}

/** The Timeline's label column on the rail and in narrow cards, as its longest task key in characters of the mono font; each lane lays out alone, as above. */
export function laneColumns(runs: Run[], tasks: Map<string, TaskInfo>): CSSProperties {
  return { "--hrq-lane-key": Math.max(0, ...runs.map((run) => (tasks.get(run.taskId)?.key || CLOSED_TASK).length)) } as CSSProperties;
}

/**
 * A tile stacks its own run's CPU and RAM, so both rows reserve the longer now and the longer ask of the two. Its meters
 * then share a length and its slashes line up. Tiles differ in width by design, so each reserves only its own numbers.
 */
export function pairColumns(run: Run, usage: RunUsage | undefined): CSSProperties {
  const [cpu, ram] = runNumbers(run, usage);
  const now = Math.max(cpu.now.length, ram.now.length);
  const ask = Math.max(cpu.ask.length, ram.ask.length);
  return { "--hrq-cpu-now": now, "--hrq-cpu-ask": ask, "--hrq-ram-now": now, "--hrq-ram-ask": ask } as CSSProperties;
}

/**
 * A run's CPU and RAM, each against what it asked for, in the surface's display style.
 * Each cell carries its CPU or RAM label; a table whose headings name the columns hides them by style.
 */
export function RunPair({ run, usage, points, nowAt, mode, paceMs = DEFAULT_PACE_MS, maxGapMs }: {
  run: Run;
  usage: RunUsage | undefined;
  points: UsagePoint[] | undefined;
  nowAt: number;
  mode: RunDisplayMode;
  /** How often the points come, and the longest gap a trend's line still joins. */
  paceMs?: number;
  maxGapMs?: number;
}) {
  return (
    <>
      {runNumbers(run, usage).map(({ metric, label, ...numbers }) => (
        <span key={metric} className="hrq-cell" data-metric={metric}>
          <span className="hrq-cell-l">{label}</span>
          <RunMath mode={mode} {...numbers} points={points} metric={metric} nowAt={nowAt} paceMs={paceMs} maxGapMs={maxGapMs} />
        </span>
      ))}
    </>
  );
}

/** Sends only what a press changes, so a save never carries other options from an older drawing. */
export function SurfaceDisplayEditor({ surface, setting, saving, runTextSupported, onChange }: {
  surface: SurfaceName;
  setting: SurfaceDisplaySetting;
  saving?: boolean;
  runTextSupported?: boolean;
  onChange: (patch: Partial<SurfaceDisplaySetting>) => void;
}) {
  const [ask, setAsk] = useState<RunTextAsk | null>(null);
  const toggle = (key: SurfaceToggleKey) => {
    onChange({ [key]: !setting[key] });
  };
  const label = surface === "rail" ? "Rail" : "Full list";
  const isDefault = isDefaultSurfaceDisplay(setting);

  return (
    <div className="hrq-disp-ed" role="group" aria-label={`${label} display settings`}>
      <div className="hrq-disp-sec">
        <div className="hrq-menu-label">Zen CPU and RAM</div>
        <div className="hrq-seg-pills" role="group" aria-label={`${label} Zen CPU and RAM`}>
          <button type="button" aria-pressed={setting.zenUsage === "text"} disabled={saving} onClick={() => onChange({ zenUsage: "text" })}>Text</button>
          <button type="button" aria-pressed={setting.zenUsage === "meters"} disabled={saving} onClick={() => onChange({ zenUsage: "meters" })}>Meters</button>
        </div>
      </div>
      <div className="hrq-disp-sec">
        <div className="hrq-menu-label">Run use</div>
        <div className="hrq-seg-pills" role="group" aria-label={`${label} run use style`}>
          {RUN_DISPLAY_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={setting.runDisplay === opt.id}
              disabled={saving}
              onClick={() => onChange({ runDisplay: opt.id })}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="hrq-disp-sec">
        <label className="hrq-toggle-row">
          <input type="checkbox" checked={setting.showTotalBars} disabled={saving} onChange={() => onChange({ showTotalBars: !setting.showTotalBars })} />
          <span><strong>CPU and RAM bars</strong><small>Show resource totals</small></span>
        </label>
        {setting.showTotalBars && <div className="hrq-seg-pills" role="group" aria-label={`${label} total scope`}>
          {TOTAL_SCOPE_OPTIONS.map((opt) => <button key={opt.id} type="button" aria-pressed={setting.totalScope === opt.id} disabled={saving} onClick={() => onChange({ totalScope: opt.id })}>{opt.label}</button>)}
        </div>}
      </div>

      <div className="hrq-disp-sec">
        <div className="hrq-menu-label">Show</div>
        <div className="hrq-toggles">
          {surface === "list" && <label className="hrq-toggle-row">
            <input type="checkbox" checked={setting.groupAsk} disabled={saving} onChange={() => onChange({ groupAsk: !setting.groupAsk })} />
            <span><strong>Ask for several waiting tasks</strong><small>Pick tasks or projects in the full list</small></span>
          </label>}
          {SURFACE_TOGGLES.filter((item) => item.key !== "showHistory" || surface === "list").map((item) => (
            isRunTextOption(item.key) ? runTextSupported && (
              <RunTextModePicker key={item.key} option={item.key} mode={setting[item.key]} surface={surface} saving={saving}
                ask={ask} onAsk={setAsk} onSave={(mode) => onChange({ [item.key]: mode })} />
            ) : <Fragment key={item.key}>
              <label className="hrq-toggle-row">
                <input
                  type="checkbox"
                  checked={setting[item.key]}
                  disabled={saving}
                  onChange={() => toggle(item.key)}
                />
                <span>
                  <strong>{item.label}</strong>
                  <small>{item.hint}</small>
                </span>
              </label>
              {item.key === "showFinished" && setting.showFinished && (
                <div className="hrq-fin-reach">
                  <div className="hrq-menu-label">How far back</div>
                  <div className="hrq-seg-pills" role="group" aria-label={`${label} how far back finished runs reach`}>
                    {FINISHED_WINDOW_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={setting.finishedWindow === opt.id}
                        disabled={saving}
                        onClick={() => onChange({ finishedWindow: opt.id })}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </Fragment>
          ))}
        </div>
      </div>

      {!isDefault && (
        <div className="hrq-disp-foot">
          <button
            type="button"
            className="hrq-reset-btn"
            disabled={saving}
            onClick={() => { setAsk(null); onChange({ ...DEFAULT_SURFACE_DISPLAY }); }}
          >
            Reset {label.toLowerCase()} to defaults
          </button>
        </div>
      )}
    </div>
  );
}
