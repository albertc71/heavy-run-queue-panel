import type { Run } from "./line.ts";

/** The panel-store key where the rail keeps the last task shown under a focused project, so the full list can still edge it. */
export const LAST_VIEWED_KEY = "lastViewed";

/**
 * What the box above Running says. It names only the focused project: the edge on a task's rows says which task is on
 * screen, or was viewed last, without words.
 */
export type FocusBox = {
  /** The focused project: its key, how many of the line's runs are its own, and how many runs the line holds. */
  project: { key: string; own: number; all: number; showingAll: boolean };
};

export type Focus = {
  /** True for a run of another project while the focus dims. Never true for the edged task. */
  dim: (taskId: string) => boolean;
  /** True for the shown task, or the last one viewed under the current focused project while none is shown. */
  edge: (taskId: string) => boolean;
  box: FocusBox | null;
};

export const NO_FOCUS: Focus = { dim: () => false, edge: () => false, box: null };

export type FocusInput = {
  focusedProjectId: string | null;
  /** Project keys by project id, from the board. */
  projectKeys: ReadonlyMap<string, string>;
  /** Tasks the surface knows, by id; only these say which project a run belongs to. */
  tasks: ReadonlyMap<string, { key: string; projectId?: string }>;
  /** Every run in the line, ended ones included: the same runs the totals count. */
  runs: readonly Pick<Run, "taskId">[];
  /** Tasks with a row on this surface, the line's runs and the finished rows it draws. */
  rowTaskIds: ReadonlySet<string>;
  shownTaskId: string | null;
  lastViewedTaskId: string | null;
  /** The surface's own Show all, until the focus changes. */
  showAll: boolean;
};

/**
 * What to dim and edge. It reads the runs and never changes them, so totals, bar lengths and counts stay what
 * the line says; the surfaces only add a class to rows.
 *
 * A run whose task is not known yet, or whose project is not known, is never dimmed: a missing reading is not a
 * different project, and a row that dimmed while tasks loaded would flicker. It still counts in the total.
 */
export function focusOf(input: FocusInput): Focus {
  const { focusedProjectId, projectKeys, tasks, runs, rowTaskIds, shownTaskId, lastViewedTaskId, showAll } = input;
  const projectKey = focusedProjectId === null ? undefined : projectKeys.get(focusedProjectId);
  const project = focusedProjectId !== null && projectKey !== undefined ? { id: focusedProjectId, key: projectKey } : undefined;

  const edgeTaskId = shownTaskId ?? (focusedProjectId !== null ? lastViewedTaskId : null);
  const edgeTask = edgeTaskId !== null && rowTaskIds.has(edgeTaskId) ? tasks.get(edgeTaskId) : undefined;

  let own = 0;
  if (project) {
    for (const run of runs) if (tasks.get(run.taskId)?.projectId === project.id) own++;
  }
  // With none of the project's runs in the line there is nothing to tell apart, so nothing dims.
  const dimming = !!project && !showAll && own > 0;

  const edge = (taskId: string) => edgeTask !== undefined && taskId === edgeTaskId;
  const dim = (taskId: string) => {
    if (!dimming || edge(taskId)) return false;
    const projectId = tasks.get(taskId)?.projectId;
    return projectId !== undefined && projectId !== project.id;
  };

  const box: FocusBox | null = project ? { project: { key: project.key, own, all: runs.length, showingAll: showAll } } : null;
  return { dim, edge, box };
}

/** What the rail saved: the task, and the focus it was shown under. */
export type LastViewed = { taskId: string; focus: string | null };

export function parseLastViewed(value: unknown): LastViewed | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { taskId, focus } = value as Record<string, unknown>;
  if (typeof taskId !== "string" || !taskId) return null;
  if (focus !== null && typeof focus !== "string") return null;
  return { taskId, focus };
}

/**
 * The saved task counts only while a project is focused and only under the focus it was saved under:
 * changing the focus ends it, and at All projects nothing saved stays edged.
 */
export function lastViewedUnder(saved: LastViewed | null, focusedProjectId: string | null): string | null {
  return focusedProjectId !== null && saved !== null && saved.focus === focusedProjectId ? saved.taskId : null;
}

/** The class names a row of this task takes. */
export function focusClass(focus: Focus, taskId: string): string {
  return focus.edge(taskId) ? "hrq-edge" : focus.dim(taskId) ? "hrq-other" : "";
}
