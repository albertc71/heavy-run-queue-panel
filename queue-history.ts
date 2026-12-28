import type { Run } from "./line.ts";

const DAY = 24 * 60 * 60_000;
const HOUR = 60 * 60_000;

type Event = { at: number; event: string; hold?: string; why?: string };
export type HistoryPoint = { at: number; waiting: number } | { at: number; waiting: null };
export type QueueHistory = {
  from: number;
  to: number;
  recordUntil: number;
  points: HistoryPoint[];
  joined: number;
  started: number;
  left: number;
  hourComplete: boolean;
  reconciled: boolean;
};

/** Reconstruct only what the retained, diagnostic journal can describe; it is not a complete audit log. */
export function queueHistory(text: string, runs: Run[], now: number): QueueHistory | undefined {
  const lines: Event[] = [];
  let damaged = !text.endsWith("\n");
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    try {
      const value = JSON.parse(raw);
      const at = typeof value?.at === "string" ? Date.parse(value.at) : NaN;
      if (!Number.isFinite(at) || at > now || typeof value?.event !== "string") {
        damaged = true;
        continue;
      }
      lines.push({ at, event: value.event, ...(typeof value.hold === "string" && value.hold ? { hold: value.hold } : {}),
        ...(typeof value.why === "string" ? { why: value.why } : {}) });
    } catch {
      damaged = true;
    }
  }
  if (!lines.length) return;
  if (lines.some((line, index) => index > 0 && line.at < lines[index - 1].at)) damaged = true;
  lines.sort((a, b) => a.at - b.at);
  const first = lines[0].at;
  if (lines[lines.length - 1].at < now - DAY) return;
  const from = Math.max(first, now - DAY);
  const earliest = new Map<string, Event>();
  for (const line of lines) {
    if (line.hold && !earliest.has(line.hold) && ["wait", "blocked", "admit", "lapse", "release"].includes(line.event)) earliest.set(line.hold, line);
  }
  const waiting = new Set<string>();
  for (const [id, line] of earliest) {
    if (line.event === "blocked" || line.event === "admit" || (line.event === "release" && line.why?.startsWith("it left the line:"))) waiting.add(id);
  }
  for (const run of runs) {
    if (run.state === "waiting" && run.id && run.joined < first && !earliest.has(run.id)) waiting.add(run.id);
  }
  const joined = new Set<string>(), started = new Set<string>(), left = new Set<string>();
  let stopped = false;
  let hourStopped = false;
  let emptiedByLeaving = false;
  let atFrom = waiting.size;
  const points: HistoryPoint[] = [];
  for (const line of lines) {
    if (line.at >= from && !points.length) points.push({ at: from, waiting: stopped ? null : atFrom });
    const previous = stopped ? null : waiting.size;
    const wasEmpty = waiting.size === 0;
    if (line.event === "stopped") stopped = true;
    else if (line.event === "resumed") stopped = false;
    if (line.at >= now - HOUR && (stopped || line.event === "resumed")) hourStopped = true;
    if (line.hold) {
      const id = line.hold;
      if (line.event === "wait") {
        if (!waiting.has(id) && line.at >= now - HOUR) joined.add(id);
        waiting.add(id);
      } else if (line.event === "lapse") waiting.add(id);
      else if (line.event === "admit") {
        if (waiting.has(id) && line.at >= now - HOUR) started.add(id);
        waiting.delete(id);
      } else if (line.event === "release") {
        if (waiting.has(id) && line.why?.startsWith("it left the line:") && line.at >= now - HOUR) left.add(id);
        waiting.delete(id);
      }
    }
    if (!wasEmpty && waiting.size === 0) emptiedByLeaving = line.event === "release" && !!line.why?.startsWith("it left the line:");
    const refilledAfterLeaving = wasEmpty && waiting.size > 0 && emptiedByLeaving;
    if (wasEmpty && waiting.size > 0) emptiedByLeaving = false;
    atFrom = waiting.size;
    const value = stopped ? null : waiting.size;
    if (line.at >= from && value !== previous) {
      if (refilledAfterLeaving) points.push({ at: points.at(-1)?.at ?? line.at, waiting: null });
      points.push({ at: line.at, waiting: value });
    }
  }
  if (!points.length) points.push({ at: from, waiting: stopped ? null : atFrom });
  const current = runs.filter((run) => run.state === "waiting");
  const currentIds = new Set(current.flatMap((run) => run.id ? [run.id] : []));
  const mismatch = currentIds.size !== current.length || currentIds.size !== waiting.size || [...currentIds].some((id) => !waiting.has(id));
  const reconciled = !mismatch && !damaged;
  if (!reconciled) points.length = 0;
  else {
    if (stopped) points.push({ at: now, waiting: null });
    points.push({ at: now, waiting: current.length });
  }
  return { from, to: now, recordUntil: lines[lines.length - 1].at, points, joined: joined.size, started: started.size, left: left.size,
    hourComplete: first <= now - HOUR && !damaged && !hourStopped && !stopped && !mismatch, reconciled };
}
