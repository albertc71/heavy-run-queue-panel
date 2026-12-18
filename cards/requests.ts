import { type Run, byTask } from "../line.ts";
import type { TaskInfo } from "../use-line.ts";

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
