import { TaskPriorityMark, useRestLabel } from "@infinitary/ui";
import { type TaskInfo, priorityOf } from "./use-line.ts";

// The app's mark draws nothing for Normal, so this one stands in its place.
function NormalMark({ focusable, quiet }: { focusable: boolean; quiet: boolean }) {
  const rest = useRestLabel(quiet ? undefined : "Normal", { fact: true });
  return (
    <span
      {...(quiet ? { "aria-hidden": true } : { ...rest, tabIndex: focusable ? 0 : undefined, role: "img", "aria-label": "Normal" })}
      style={{ display: "inline-flex", color: "var(--fg-3)" }}
    >
      <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M4.5 8.5 11.5 8.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    </span>
  );
}

/** A listed task's priority as a mark; closed work draws none. */
export function PriorityMark({ task, focusable = true, quiet = false }: {
  task: TaskInfo;
  focusable?: boolean;
  quiet?: boolean;
}) {
  if (task.status === "done" || task.status === "dropped") return null;
  if (priorityOf(task) !== "Normal") {
    if (quiet) {
      return (
        <span aria-hidden="true" style={{ display: "inline-flex", pointerEvents: "none" }}>
          <TaskPriorityMark task={task} focusable={false} />
        </span>
      );
    }
    return <TaskPriorityMark task={task} focusable={focusable} />;
  }
  return task.status === "open" || task.status === "active"
    ? <NormalMark focusable={focusable} quiet={quiet} />
    : null;
}
