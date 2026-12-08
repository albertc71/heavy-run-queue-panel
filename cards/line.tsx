import type { PanelProps } from "@infinitary/contracts";
import { Empty } from "@infinitary/ui";
import {
  type Front,
  type LineRun,
  UNREADABLE,
  declaredWords,
  deriveLine,
  freeWords,
  frontOf,
  runAge,
  timeWords,
  triesWords,
} from "../line";
import { type TaskName, nameOf, useHasReading, useLine, useMinuteClock, useTaskNames } from "../use-line";
import styles from "./line.css";

const PLACES = ["1st", "2nd", "3rd"];
const SLOTS = [
  { x: 366, w: 124 },
  { x: 232, w: 124 },
  { x: 98, w: 124 },
];
const RUN_BOX = { x: 560, w: 182 };

function Box({ x, w, top, bottom, running }: { x: number; w: number; top: string; bottom: string; running?: boolean }) {
  return (
    <g>
      <rect
        x={x}
        y={78}
        width={w}
        height={60}
        rx={6}
        fill={running ? "var(--ok-dim)" : "var(--bg-1)"}
        stroke={running ? "var(--ok)" : "var(--line-2)"}
      />
      <text x={x + 10} y={103}>
        {top}
      </text>
      <text x={x + 10} y={124} className={running ? "hrq-micro-run" : "hrq-micro"}>
        {bottom}
      </text>
    </g>
  );
}

function Arrow({ from, to }: { from: number; to: number }) {
  return <line x1={from} y1={108} x2={to} y2={108} stroke="var(--fg-2)" markerEnd="url(#hrq-arrow)" />;
}

/** The running box's second line: one run's key and size, or as many keys as fit. */
function runningWords(running: LineRun[], names: Map<string, TaskName>): string {
  if (running.length === 0) return "nothing yet";
  if (running.length === 1) return `${nameOf(names, running[0].taskId).key} · ${declaredWords(running[0])}`;
  const keys = running.map((run) => nameOf(names, run.taskId).key);
  let words = keys[0];
  let used = 1;
  while (used < keys.length && `${words}, ${keys[used]}`.length <= 24) words = `${words}, ${keys[used++]}`;
  return used < keys.length ? `${words} +${keys.length - used}` : words;
}

/** The line's order: the next three in line flowing right into what runs, and how many more wait. */
function Strip({
  running,
  waiting,
  front,
  names,
}: { running: LineRun[]; waiting: LineRun[]; front: Front | undefined; names: Map<string, TaskName> }) {
  const shown = waiting.slice(0, 3);
  const more = waiting.length - shown.length;
  const leftmost = more > 0 ? 8 : shown.length ? SLOTS[shown.length - 1].x : RUN_BOX.x;
  // With the 1st alone in line, the override rises from its left edge, clear of the words under it.
  const overrideFrom = more > 0 ? 48 : shown.length === 1 ? leftmost + 6 : leftmost + 62;
  const first = shown[0];
  return (
    <svg
      className="hrq-strip"
      viewBox="0 0 750 232"
      width="100%"
      role="img"
      aria-label="Line order on this computer: what runs at the right, the next three in line, and how many more wait"
    >
      <defs>
        <marker id="hrq-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 z" fill="var(--fg-2)" />
        </marker>
        <marker id="hrq-arrow-accent" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 z" fill="var(--accent)" />
        </marker>
      </defs>
      <Box
        x={RUN_BOX.x}
        w={RUN_BOX.w}
        top={running.length === 1 ? "Running" : `${running.length} running`}
        bottom={runningWords(running, names)}
        running
      />
      {shown.map((run, place) => {
        const slot = SLOTS[place];
        return (
          <g key={run.index}>
            <Box x={slot.x} w={slot.w} top={`${PLACES[place]} · ${nameOf(names, run.taskId).key}`} bottom={declaredWords(run)} />
            <Arrow from={slot.x + slot.w} to={place === 0 ? RUN_BOX.x - 2 : SLOTS[place - 1].x - 2} />
          </g>
        );
      })}
      {first ? (
        <g>
          <text x={497} y={100} className="hrq-micro">
            when
          </text>
          <text x={497} y={128} className="hrq-micro">
            it fits
          </text>
          {front ? (
            <text x={380} y={156} className="hrq-micro">
              {freeWords(front)}
            </text>
          ) : first.reason === "capacity" || first.reason === "unavailable" ? (
            <text x={380} y={156} className="hrq-micro">
              {first.reason === "capacity" ? "does not fit yet" : "no reading yet"}
            </text>
          ) : null}
        </g>
      ) : null}
      {more > 0 ? (
        <g>
          <rect x={8} y={78} width={80} height={60} rx={6} fill="var(--bg-2)" stroke="var(--line-1)" />
          <text x={18} y={103}>{`+${more} more`}</text>
          <text x={18} y={124} className="hrq-micro">
            in line
          </text>
          <Arrow from={88} to={96} />
        </g>
      ) : null}
      {shown.length > 1 && front?.passing ? (
        <g>
          <text x={40} y={26} className="hrq-soft">
            {front.passing === "window"
              ? `Passing open since ${timeWords(front.at)}: a run that fits may go ahead of the 1st`
              : `Passing closed since ${timeWords(front.at)}: nothing behind the 1st starts until it fits`}
          </text>
          {front.passing === "window" ? (
            <path
              d="M294 78 C 294 40, 640 40, 640 76"
              fill="none"
              stroke="var(--fg-2)"
              strokeDasharray="5 4"
              markerEnd="url(#hrq-arrow)"
            />
          ) : null}
        </g>
      ) : shown.length > 1 ? (
        <g>
          <text x={40} y={26} className="hrq-soft">
            If the 1st does not fit, a run that fits may go first during the 1st's first
          </text>
          <text x={520} y={28} className="hrq-display">
            5 min
          </text>
          <text x={584} y={26} className="hrq-soft">
            at the front
          </text>
          <path
            d="M294 78 C 294 40, 640 40, 640 76"
            fill="none"
            stroke="var(--fg-2)"
            strokeDasharray="5 4"
            markerEnd="url(#hrq-arrow)"
          />
        </g>
      ) : null}
      {first ? (
        <g>
          <path
            d={`M${overrideFrom} 138 L${overrideFrom} 174 L651 174 L651 140`}
            fill="none"
            stroke="var(--accent)"
            strokeWidth={2}
            markerEnd="url(#hrq-arrow-accent)"
          />
          <text x={12} y={198}>
            Override, on your word to the first mate: a task's runs start within seconds, room or not
          </text>
        </g>
      ) : null}
      <text x={12} y={224} className="hrq-micro">
        Task priority: the line never reads it.
      </text>
    </svg>
  );
}

export default function LineCard({ store, invoke, reads }: PanelProps) {
  const line = useLine(store, invoke);
  const names = useTaskNames(reads);
  const hasReading = useHasReading(reads);
  const now = useMinuteClock();

  if (line === null) {
    return (
      <div className="hrq-card">
        <style>{styles}</style>
        <Empty>No reading of the line yet</Empty>
      </div>
    );
  }
  if ("unreadable" in line) {
    return (
      <div className="hrq-card">
        <style>{styles}</style>
        <Empty>{UNREADABLE}</Empty>
        <div className="hrq-note">Its saved file can't be read or has changed shape after an app update.</div>
      </div>
    );
  }
  if (line.runs.length === 0) {
    return (
      <div className="hrq-card">
        <style>{styles}</style>
        <Empty>No heavy runs in line</Empty>
        <div className="hrq-foot">{`Read ${timeWords(line.at)} from this computer's saved line`}</div>
      </div>
    );
  }

  const { running, exited, waiting } = deriveLine(line.runs, hasReading);
  const front = frontOf(line.front, waiting[0]);
  return (
    <div className="hrq-card">
      <style>{styles}</style>
      <Strip running={running} waiting={waiting} front={front} names={names} />
      <table className="hrq-table">
        <thead>
          <tr>
            <th>task</th>
            <th>state</th>
            <th>ahead</th>
            <th>reason</th>
            <th>declared</th>
            <th>age</th>
            <th>tries</th>
          </tr>
        </thead>
        <tbody>
          {[...running, ...exited, ...waiting].map((run) => {
            const name = nameOf(names, run.taskId);
            const isExited = run.exitedAt !== undefined;
            const isRunning = run.state === "running" && !isExited;
            return (
              <tr key={run.index} className={isExited ? "hrq-exited" : undefined}>
                <td title={`${name.key} ${name.title}`}>
                  <span className="hrq-key">{name.key}</span>
                  {name.title === name.key ? null : name.title}
                </td>
                <td className={isRunning ? "hrq-running" : undefined}>{isExited ? "exited" : run.state}</td>
                <td>{run.ahead}</td>
                <td>{run.reason ?? "–"}</td>
                <td>{declaredWords(run)}</td>
                <td title={run.exitedAt !== undefined ? `Exited at ${timeWords(run.exitedAt)}` : undefined}>
                  {runAge(run, now)}
                </td>
                <td>{triesWords(run)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="hrq-foot">
        {`Read ${timeWords(line.at)} from this computer's saved line · age: how long a run has waited or run, or since its program exited · tries: asks since its task last started a run of that size`}
      </div>
    </div>
  );
}
