import { TaskPriorityMark } from "@infinitary/ui";
import { type TaskInfo, priorityOf } from "./use-line.ts";

// The app's mark draws nothing for Normal, so this one stands in its place.
function NormalMark() {
  return (
    <span aria-hidden="true" style={{ display: "inline-flex", color: "var(--fg-3)" }}>
      <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M4.5 8.5 11.5 8.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    </span>
  );
}

/** A listed task's priority as a mark; closed work draws none. */
export function PriorityMark({ task }: { task: TaskInfo }) {
  if (task.status === "done" || task.status === "dropped") return null;
  if (priorityOf(task) === "Normal") return task.status === "open" || task.status === "active" ? <NormalMark /> : null;
  return (
    <span aria-hidden="true" style={{ display: "inline-flex", pointerEvents: "none" }}>
      <TaskPriorityMark task={task} focusable={false} />
    </span>
  );
}
