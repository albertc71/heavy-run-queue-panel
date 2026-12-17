import type { Run, RunUsage, UsagePoint } from "./line.ts";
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

export function TotalHeader({ scope, computer, runs, usageByRunId }: {
  scope: TotalScope;
  computer: ComputerResources | null;
  runs: Run[];
  usageByRunId: Record<string, RunUsage | undefined>;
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
        <span className="hrq-tot-pair">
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

export function RunMath({ mode, value, asked, points, metric, nowAt, showNumber = true }: {
  mode: RunDisplayMode;
  value: number | null;
  asked: number;
  points?: UsagePoint[];
  metric: "cpu" | "ram";
  nowAt: number;
  showNumber?: boolean;
}) {
  const gap = value === null || !Number.isFinite(value);
  const excess = !gap && value > asked;
  const cls = gap ? "gap" : excess ? "excess" : "";
  const pct = gap || asked <= 0 ? 0 : Math.min(100, Math.max(0, (value / asked) * 100));

  if (mode === "trends") {
    const { path, dots } = buildTrendShapes(points ?? [], metric, asked, nowAt);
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
        {showNumber && (
          <span className="hrq-math-num">
            <b className={cls || undefined}>{qty1(value)}</b>
            <i>/ {round2(asked)}</i>
          </span>
        )}
      </span>
    );
  }

  return (
    <span className={`hrq-math${mode === "compact" ? " is-compact" : ""}`}>
      <span className={`hrq-meter${cls ? ` ${cls}` : ""}`} aria-hidden="true">
        <span className="hrq-meter-fill" style={{ width: `${pct}%` }} />
      </span>
      {showNumber && mode !== "compact" && (
        <span className="hrq-math-num">
          <b className={cls || undefined}>{qty1(value)}</b>
          <i>/ {round2(asked)}</i>
        </span>
      )}
    </span>
  );
}

export function RunPair({ run, usage, points, nowAt, mode }: {
  run: Run;
  usage: RunUsage | undefined;
  points: UsagePoint[] | undefined;
  nowAt: number;
  mode: RunDisplayMode;
}) {
  const cpuVal = usage?.cpu ?? null;
  const ramVal = usage?.memoryBytes != null ? usage.memoryBytes / 2 ** 30 : null;
  const ramAsked = run.demand.memoryBytes / 2 ** 30;
  return (
    <>
      <span className="hrq-cell">
        <span className="hrq-cell-l">CPU</span>
        <RunMath
          mode={mode}
          value={cpuVal}
          asked={run.demand.cpu}
          points={points}
          metric="cpu"
          nowAt={nowAt}
        />
      </span>
      <span className="hrq-cell">
        <span className="hrq-cell-l">RAM</span>
        <RunMath
          mode={mode}
          value={ramVal}
          asked={ramAsked}
          points={points}
          metric="ram"
          nowAt={nowAt}
        />
      </span>
    </>
  );
}

export function SurfaceDisplayEditor({ surface, setting, saving, onChange, onReset }: {
  surface: SurfaceName;
  setting: SurfaceDisplaySetting;
  saving?: boolean;
  onChange: (next: SurfaceDisplaySetting) => void;
  onReset?: () => void;
}) {
  const toggle = (key: SurfaceToggleKey) => {
    onChange({ ...setting, [key]: !setting[key] });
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
              onClick={() => onChange({ ...setting, runDisplay: opt.id })}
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
              onClick={() => onChange({ ...setting, totalScope: opt.id })}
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
            <label key={item.key} className="hrq-toggle-row">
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
          ))}
        </div>
      </div>

      {!isDefault && (
        <div className="hrq-disp-foot">
          <button
            type="button"
            className="hrq-reset-btn"
            disabled={saving}
            onClick={() => (onReset ? onReset() : onChange({ ...DEFAULT_SURFACE_DISPLAY }))}
          >
            Reset {label.toLowerCase()} to defaults
          </button>
        </div>
      )}
    </div>
  );
}
