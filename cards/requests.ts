import type { ReadRun } from "../line";
import type { TaskInfo } from "../use-line";

export type Choice = "urgent" | "version" | "task";
export type Target = { task: TaskInfo; waits: ReadRun[]; signature: string };

export function targets(tasks: Iterable<TaskInfo>, runs: ReadRun[]): Target[] {
  const board = Array.from(tasks);
  const groups = new Map<string, ReadRun[]>();
  for (const run of runs) {
    if (run.state !== "waiting") continue;
    const waits = groups.get(run.taskId) ?? [];
    waits.push(run);
    groups.set(run.taskId, waits);
  }
  const result: Target[] = [];
  for (const [id, waits] of groups) {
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

/** Keyed by the run that carries a task's buttons: its first waiting row. */
export function requestRows(tasks: Iterable<TaskInfo>, runs: ReadRun[]): Map<string, Target> {
  // targets() keeps the saved order and drops a task with an unidentified wait.
  return new Map(targets(tasks, runs).map(target => [target.waits[0].id!, target]));
}

export function requestText(target: Target, reviewed: string, choice: Choice | null): string | null {
  if (target.signature !== reviewed || !choice) return null;
  const { key, priority } = target.task;
  const check = `Recheck that ${key} is active with a heavy run still waiting on the home computer. If not, stop. `;
  if (choice === "urgent") {
    if (priority === 0) return null;
    return check + `Set ${key} to urgent (P0). Keep all capacity checks. Report the result. `;
  }
  const scope = choice === "version"
    ? "on its current recorded version only (stop if none)"
    : "for the rest of this task";
  return check + `Override only load-line for all current and later heavy runs of ${key} ${scope}. ` +
    "I accept slowdown and out-of-memory risks. Never widen the scope or replace an existing exception. " +
    "If another exception stands, stop and tell me. Report the result. ";
}
