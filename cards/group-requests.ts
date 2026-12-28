import { startOrder, type Run } from "../line.ts";
import type { TaskInfo } from "../use-line.ts";
import { targets, type Target } from "./requests.ts";

export type Project = { id: string; name: string };
export type Group = { id: string; name: string; targets: Target[]; complete: boolean; waitingTasks: number; waitingRuns: number };

export function waitingGroups(tasks: TaskInfo[], runs: Run[], projects: Project[], incomplete = false): Group[] {
  const eligible = new Map(targets(tasks, runs).map((target) => [target.task.id, target]));
  const board = new Map(tasks.map((task) => [task.id, task]));
  const ordered = startOrder(runs, (id) => board.get(id)?.priority).waiting;
  const unknownProject = ordered.some((run) => !board.get(run.taskId)?.projectId);
  const groups = new Map<string, Group>();
  const seen = new Set<string>();
  for (const run of ordered) {
    const task = board.get(run.taskId);
    const target = eligible.get(run.taskId);
    if (!task || !target || seen.has(task.id)) continue;
    const projectId = task.projectId ?? "";
    seen.add(task.id);
    const project = projects.find((item) => item.id === projectId);
    const name = project?.name ?? "Other tasks";
    let group = groups.get(projectId);
    if (!group) {
      const unique = projects.filter((item) => item.name === name).length === 1;
      const safeName = typeof name === "string" && /^[\p{L}\p{N} ._'-]{1,100}$/u.test(name);
      const allKnown = ordered.every((item) => board.get(item.taskId)?.projectId !== projectId || eligible.has(item.taskId));
      const projectRuns = ordered.filter((item) => (board.get(item.taskId)?.projectId ?? "") === projectId);
      group = { id: projectId, name, targets: [], complete: !!project && unique && safeName && !incomplete && !unknownProject && allKnown,
        waitingTasks: new Set(projectRuns.map((item) => item.taskId)).size, waitingRuns: projectRuns.length };
      groups.set(projectId, group);
    }
    group.targets.push(target);
  }
  return [...groups.values()];
}

export function stillWaiting(groups: Group[], selected: ReadonlySet<string>): Set<string> {
  const eligible = new Set(groups.flatMap((group) => group.targets.map((target) => target.task.id)));
  return new Set([...selected].filter((id) => eligible.has(id)));
}

const suffix = " Running heavy runs keep going. ";
export function groupText(groups: Group[], selected: ReadonlySet<string>, priority: "urgent" | "low"): string | null {
  const items: string[] = [];
  for (const group of groups) {
    const chosen = group.targets.filter((target) => selected.has(target.task.id));
    if (!chosen.length) continue;
    if (group.complete && chosen.length === group.targets.length) items.push(`all ${group.name} tasks on this computer with a waiting heavy run`);
    else items.push(...chosen.map((target) => target.task.key));
  }
  return items.length ? `Give ${items.join(", ")} ${priority} priority.${suffix}` : null;
}

export function groupDraft(groups: Group[], selected: ReadonlySet<string>, priority: "urgent" | "low") {
  const text = groupText(groups, selected, priority);
  if (!text || text.length <= 500) return { text, fits: selected.size };
  const ids = groups.flatMap((group) => group.targets.map((target) => target.task.id)).filter((id) => selected.has(id));
  let fits = 0;
  for (let count = 1; count < ids.length; count++) {
    const candidate = groupText(groups, new Set(ids.slice(0, count)), priority);
    if (candidate && candidate.length <= 500) fits = count;
  }
  return { text: null, fits };
}
