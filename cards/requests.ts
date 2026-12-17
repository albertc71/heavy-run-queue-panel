import { type Run, byTask } from "../line.ts";
import type { TaskInfo } from "../use-line.ts";

export type Choice = "urgent" | "version" | "task";
/** No waits means every run of the task is already running, so a request covers only its later runs. */
export type Target = { task: TaskInfo; waits: Run[]; signature: string };

export function targets(tasks: Iterable<TaskInfo>, runs: Run[]): Target[] {
  const board = Array.from(tasks);
  const result: Target[] = [];
  for (const { taskId: id, runs: own } of byTask(runs)) {
    const task = board.find(row => row.id === id);
    if (!task || task.status !== "active" || task.place !== undefined || ![0, 1, 2, 3].includes(task.priority)) continue;
    if (typeof task.key !== "string" || !/^[A-Z0-9]{2,4}-[0-9]{1,9}$/.test(task.key)) continue;
    if (board.some(row => row !== task && (row.id === id || row.key === task.key))) continue;
    // Bind a review to every run it speaks for, not its table position or wait notes.
    const hold = (run: Run) => [run.id, run.joined, run.demand.cpu, run.demand.memoryBytes];
    const waits = own.filter(run => run.state === "waiting");
    let holds: unknown[];
    if (waits.length) {
      if (waits.some(run => !run.id?.trim() || run.admitted !== undefined)) continue;
      holds = waits.map(hold);
    } else {
      // Once every program has ended, leftover processes hold places but the task runs nothing.
      if (own.some(run => !run.id?.trim()) || own.every(run => run.exitedAt !== undefined)) continue;
      // A lapsed admission can be granted again to the same hold, so its time is bound too.
      holds = ["running", ...own.map(run => [...hold(run), run.admitted, run.exitedAt !== undefined])];
    }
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
  return new Map(targets(tasks, runs).flatMap(target => target.waits.length ? [[target.waits[0].id!, target]] : []));
}

export function requestText(target: Target, reviewed: string, choice: Choice | null): string | null {
  if (target.signature !== reviewed || !choice) return null;
  const { key, priority } = target.task;
  const waiting = target.waits.length > 0;
  if (choice === "urgent") {
    if (priority === 0) return null;
    return waiting
      ? `If ${key} is still waiting, make it urgent. Its heavy runs must still wait for room. `
      : `If ${key} is still running heavy runs, make it urgent so its later heavy runs go ahead of less urgent ones. ` +
        "They must still wait for room. ";
  }
  const scope = choice === "version" ? "for this version only" : "until the task ends";
  const ask = waiting
    ? `If ${key} is still waiting with no exception, let all its heavy runs skip the queue ${scope}. `
    : `If ${key} has no exception, let its later heavy runs skip the queue ${scope}. `;
  return ask + "I accept that my computer may slow down or run out of memory. ";
}
