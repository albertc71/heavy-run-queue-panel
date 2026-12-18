import { type CSSProperties, Fragment } from "react";
import { DEFAULT_PACE_MS, FINISHED_WINDOW_OPTIONS, type Run, type RunUsage, type UsagePoint } from "./line.ts";
import {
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
  buildTrendShapes,
  computeRunningTotals,
  gbValue,
  isDefaultSurfaceDisplay,
  qty1,
  round2,
  runNumbers,
} from "./words.ts";

function ComputerIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 3h14v10H2zM9 13v3M6 16h6" />
    </svg>
  );
}

function RunningIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 9h3l2-6 4 12 2-6h3" />
    </svg>
  );
}

export function TotalHeader({ scope, computer, runs, usageByRunId, layered }: {
  scope: TotalScope;
  computer: ComputerResources | null;
  runs: Run[];
  usageByRunId: Record<string, RunUsage | undefined>;
  layered?: boolean;
}) {
  if (scope === "off") return null;

  if (scope === "computer") {
    const cpuNow = computer ? qty1(computer.cpuUsed) : "—";
    const cpuCap = computer ? String(round2(computer.cpu)) : "—";
    const ramNow = computer?.memoryUsedBytes != null ? qty1(gbValue(computer.memoryUsedBytes)) : "—";
    const ramCap = computer ? `${round2(gbValue(computer.memoryBytes))} GB` : "—";
    return (
      <div className="hrq-tot" role="region" aria-label="This computer resource total">
        <span className="hrq-tot-label">
          <ComputerIcon />
          <span>This computer</span>
          <small>· all apps</small>
        </span>
        <span className={`hrq-tot-pair${layered ? " is-layered" : ""}`}>
          <span>
            <i>CPU</i>
            <b className={cpuNow === "—" ? "gap" : undefined}>{cpuNow}</b>
            <em>/ {cpuCap}</em>
          </span>
          <span>
            <i>RAM</i>
            <b className={ramNow === "—" ? "gap" : undefined}>{ramNow}</b>
            <em>/ {ramCap}</em>
          </span>
        </span>
      </div>
    );
  }

  const totals = computeRunningTotals(runs, usageByRunId);
  const cpuNow = qty1(totals.cpuUsed);
  const ramNow = totals.memoryUsedBytes != null ? qty1(gbValue(totals.memoryUsedBytes)) : "—";
  return (
    <div className="hrq-tot" role="region" aria-label="Running tasks resource total">
      <span className="hrq-tot-label">
        <RunningIcon />
        <span>Running only</span>
        <small>· now / asked</small>
      </span>
      <span className="hrq-tot-pair">
        <span>
          <i>CPU</i>
          <b className={totals.cpuUsed === null ? "gap" : undefined}>{cpuNow}</b>
          <em>/ {round2(totals.cpuAsked)}</em>
        </span>
        <span>
          <i>RAM</i>
          <b className={totals.memoryUsedBytes === null ? "gap" : undefined}>{ramNow}</b>
          <em>/ {round2(gbValue(totals.memoryAskedBytes))} GB</em>
        </span>
      </span>
    </div>
  );
}

function RunMath({ mode, value, asked, now, ask, points, metric, nowAt, paceMs }: {
  mode: RunDisplayMode;
  value: number | null;
  asked: number;
  now: string;
  ask: string;
  points?: UsagePoint[];
  metric: "cpu" | "ram";
  nowAt: number;
  paceMs: number;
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
    const { path, dots } = buildTrendShapes(points ?? [], metric, asked, nowAt, paceMs);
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
        <span className="hrq-meter-fill" style={{ width: `${pct}%` }} />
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
export function RunPair({ run, usage, points, nowAt, mode, paceMs = DEFAULT_PACE_MS }: {
  run: Run;
  usage: RunUsage | undefined;
  points: UsagePoint[] | undefined;
  nowAt: number;
  mode: RunDisplayMode;
  paceMs?: number;
}) {
  return (
    <>
      {runNumbers(run, usage).map(({ metric, label, ...numbers }) => (
        <span key={metric} className="hrq-cell" data-metric={metric}>
          <span className="hrq-cell-l">{label}</span>
          <RunMath mode={mode} {...numbers} points={points} metric={metric} nowAt={nowAt} paceMs={paceMs} />
        </span>
      ))}
    </>
  );
}

/** Sends only what a press changes, so a save never carries other options from an older drawing. */
export function SurfaceDisplayEditor({ surface, setting, saving, onChange }: {
  surface: SurfaceName;
  setting: SurfaceDisplaySetting;
  saving?: boolean;
  onChange: (patch: Partial<SurfaceDisplaySetting>) => void;
}) {
  const toggle = (key: SurfaceToggleKey) => {
    onChange({ [key]: !setting[key] });
  };
  const label = surface === "rail" ? "Rail" : "Full list";
  const isDefault = isDefaultSurfaceDisplay(setting);

  return (
    <div className="hrq-disp-ed" role="group" aria-label={`${label} display settings`}>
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
        <div className="hrq-menu-label">Total</div>
        <div className="hrq-seg-pills" role="group" aria-label={`${label} total scope`}>
          {TOTAL_SCOPE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={setting.totalScope === opt.id}
              disabled={saving}
              onClick={() => onChange({ totalScope: opt.id })}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="hrq-disp-sec">
        <div className="hrq-menu-label">Show</div>
        <div className="hrq-toggles">
          {SURFACE_TOGGLES.map((item) => (
            <Fragment key={item.key}>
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
            onClick={() => onChange({ ...DEFAULT_SURFACE_DISPLAY })}
          >
            Reset {label.toLowerCase()} to defaults
          </button>
        </div>
      )}
    </div>
  );
}
