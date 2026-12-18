import type { FocusBox } from "./focus.ts";

/** The box above Running while a project is focused. */
export function FocusBoxView({ box, onToggleShowAll }: { box: FocusBox; onToggleShowAll: () => void }) {
  const { project } = box;
  return (
    <div className="hrq-focus" role="group" aria-label="Focus">
      <div className="hrq-focus-line">
        <span>
          {project.own === 0
            ? <>No <span className="hrq-key">{project.key}</span> runs</>
            : <>Focused on <span className="hrq-key">{project.key}</span> · {project.own} of {project.all} runs</>}
        </span>
        {project.own > 0 && (
          <button type="button" className="hrq-focus-btn" onClick={onToggleShowAll}>
            {project.showingAll ? "Dim others" : "Show all"}
          </button>
        )}
      </div>
    </div>
  );
}
