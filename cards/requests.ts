import { type Run, byTask } from "../line.ts";
import type { TaskInfo } from "../use-line.ts";
import { type ComputerResources, type MemoryRoom, gbValue, round2 } from "../words.ts";

export type Choice = "urgent" | "version" | "task";
export type Target = { task: TaskInfo; waits: Run[]; signature: string };

/** A task asks only while one of its runs waits; a task whose runs all run has nothing a request could speed up. */
export function targets(tasks: Iterable<TaskInfo>, runs: Run[]): Target[] {
  const board = Array.from(tasks);
  const result: Target[] = [];
  for (const { taskId: id, runs: own } of byTask(runs)) {
    const waits = own.filter(run => run.state === "waiting");
    if (!waits.length) continue;
    const task = board.find(row => row.id === id);
    if (!task || task.status !== "active" || task.place !== undefined || ![0, 1, 2, 3].includes(task.priority)) continue;
    if (typeof task.key !== "string" || !/^[A-Z0-9]{2,4}-[0-9]{1,9}$/.test(task.key)) continue;
    if (board.some(row => row !== task && (row.id === id || row.key === task.key))) continue;
    if (waits.some(run => !run.id?.trim() || run.admitted !== undefined)) continue;
    // Bind a review to every wait, not its table position or volatile journal observations.
    const holds = waits.map(run => [run.id, run.joined, run.demand.cpu, run.demand.memoryBytes]);
    const signature = JSON.stringify([id, task.key, task.priority, holds]);
    result.push({ task, waits, signature });
  }
  return result;
}

/** A popup or a task's rows look their request up by their own run's task, never by position. */
export function taskRequests(tasks: Iterable<TaskInfo>, runs: Run[]): Map<string, Target> {
  return new Map(targets(tasks, runs).map(target => [target.task.id, target]));
}

/** Keyed by the run that carries a task's buttons: its first waiting row. */
export function requestRows(tasks: Iterable<TaskInfo>, runs: Run[]): Map<string, Target> {
  // targets() drops a task with an unidentified wait.
  return new Map(targets(tasks, runs).map(target => [target.waits[0].id!, target]));
}

export function requestText(target: Target, reviewed: string, choice: Choice | null): string | null {
  if (target.signature !== reviewed || !choice) return null;
  const { key, priority } = target.task;
  if (choice === "urgent") {
    return priority === 0 ? null : `If ${key} is still waiting, make it urgent. Its heavy runs must still wait for room. `;
  }
  const scope = choice === "version" ? "for this version only" : "until the task ends";
  return `If ${key} is still waiting with no exception, let all its heavy runs skip the queue ${scope}. ` +
    "I accept that my computer may slow down or run out of memory. ";
}

/**
 * The waiting runs a choice would let skip the queue. Making a task urgent still waits for room, so it covers none.
 * Both skip choices cover every waiting run: a run carries no version, so "this version only" cannot name a smaller set.
 */
export function coveredWaits(target: Target, choice: Choice | null): Run[] {
  return choice === "version" || choice === "task" ? target.waits : [];
}

/** One bar of the cost box: shares of the bar's scale, which is the larger of use plus asks and the computer's size. */
export type CostRow = {
  label: "Memory" | "CPU";
  /** "17.4 / 16 GB": use plus asks, then the computer's size. */
  now: string;
  /** "11.4 in use + 6 for QA-12" */
  caption: string;
  over: boolean;
  /** Whether the reading of what is in use is known; without it only the asks are drawn. */
  measured: boolean;
  usedShare: number;
  askedShare: number;
  tickShare: number;
};

/**
 * "over": a total is passed. "fits": both are within the computer, from readings of what is in use now.
 * "unknown": no reading, so nothing says the runs fit.
 */
export type SkipCost = { rows: CostRow[]; verdict: "over" | "fits" | "unknown" };

const trim1 = (n: number) => String(Math.round(Math.max(0, n) * 10) / 10);
/** One decimal, rounded up when the sum is over the total, so a figure never prints as the total while the box says more. */
const sum1 = (sum: number, total: number, over: boolean) =>
  over && trim1(sum) === trim1(total) ? String(Math.ceil(sum * 10) / 10) : trim1(sum);

function costRow(
  label: CostRow["label"],
  used: number | null,
  asked: number,
  total: number,
  words: { total: string; use: string; key: string },
): CostRow {
  const sum = (used ?? 0) + asked;
  const over = round2(sum) > round2(total);
  const scale = Math.max(sum, total);
  const figure = sum1(sum, total, over);
  return {
    label,
    now: `${used === null ? `${figure}+` : figure} / ${words.total}`,
    caption: used === null
      ? `${words.use[0].toUpperCase()}${words.use.slice(1)} unavailable + ${trim1(asked)} for ${words.key}`
      : `${trim1(used)} ${words.use} + ${trim1(asked)} for ${words.key}`,
    over,
    measured: used !== null,
    usedShare: (used ?? 0) / scale,
    askedShare: asked / scale,
    tickShare: total / scale,
  };
}

/**
 * Memory and processors in use now plus the asks of the runs a choice covers, against this computer's size. Null when
 * no run is covered, as for Make this task urgent, where nothing is said, or the computer's size is unknown, where only the general warning can be said.
 * With the memory room, memory counts what the running runs hold plus other apps, as Memory now does, but never takes
 * out the reserve that Memory now takes out when Reserved room is on, so the two can differ then; without the room (a
 * reading is missing) it counts the computer's memory in use.
 */
export function skipCost(
  computer: ComputerResources | null,
  covered: Run[],
  key: string,
  room: MemoryRoom | null = null,
): SkipCost | null {
  if (!computer || !covered.length) return null;
  const memoryAsked = covered.reduce((sum, run) => sum + run.demand.memoryBytes, 0);
  const cpuAsked = covered.reduce((sum, run) => sum + run.demand.cpu, 0);
  const memory = costRow(
    "Memory",
    room ? gbValue(room.heldBytes + room.otherBytes) : computer.memoryUsedBytes === null ? null : gbValue(computer.memoryUsedBytes),
    gbValue(memoryAsked),
    gbValue(computer.memoryBytes),
    { total: `${round2(gbValue(computer.memoryBytes))} GB`, use: room ? "held or in use" : "in use", key },
  );
  const cpu = costRow("CPU", computer.cpuUsed, cpuAsked, computer.cpu, {
    total: String(round2(computer.cpu)), use: "busy", key,
  });
  const rows = [memory, cpu];
  const verdict = rows.some((row) => row.over) ? "over" : rows.every((row) => row.measured) ? "fits" : "unknown";
  return { rows, verdict };
}
