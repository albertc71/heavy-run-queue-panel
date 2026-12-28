import type { PanelProps, PanelTaskBoard } from "@infinitary/contracts";
import { Button } from "@infinitary/ui";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { shownReading, type Run } from "../line.ts";
import type { TaskInfo } from "../use-line.ts";
import { groupDraft, waitingGroups, type Project } from "./group-requests.ts";

type Host = Pick<PanelProps, "invoke" | "reads" | "point">;
const selectedSignature = (target: { task: TaskInfo; signature: string }) => JSON.stringify([target.task.projectId, target.signature]);

export function GroupAsk({ runs, tasks, host, onClose }: { runs: Run[]; tasks: Map<string, TaskInfo>; host: Host; onClose: () => void }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [picked, setPicked] = useState<Map<string, string>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState("");
  const [checking, setChecking] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const active = useRef(true);
  const focused = useRef(false);
  const latest = useRef({ runs, tasks, picked });
  latest.current = { runs, tasks, picked };
  useEffect(() => {
    heading.current?.focus();
    active.current = true;
    const stop = host.reads.subscribe("tasks.board", { closed: false }, (board: PanelTaskBoard) => {
      setProjects(board.projects.map(({ id, name }) => ({ id, name })));
    });
    return () => { active.current = false; stop(); };
  }, [host.reads]);
  const groups = useMemo(() => waitingGroups([...tasks.values()], runs, projects), [tasks, runs, projects]);
  const signatures = new Map(groups.flatMap((group) => group.targets.map((target) => [target.task.id, selectedSignature(target)] as const)));
  const valid = new Map([...picked].filter(([id, signature]) => signatures.get(id) === signature));
  if (valid.size !== picked.size) setPicked(valid);
  useLayoutEffect(() => {
    const node = heading.current;
    if (focused.current && node && node.ownerDocument.hasFocus() && node.ownerDocument.activeElement === node.ownerDocument.body) node.focus();
  });
  const selected = new Set(valid.keys());
  const urgent = groupDraft(groups, selected, "urgent");
  const low = groupDraft(groups, selected, "low");
  const fits = Math.min(urgent.fits, low.fits);
  const overflow = selected.size > 0 && (!urgent.text || !low.text);

  function select(targets: { task: TaskInfo; signature: string }[], checked: boolean) {
    setPicked((previous) => {
      const next = new Map(previous);
      for (const target of targets) {
        if (checked) next.set(target.task.id, selectedSignature(target));
        else next.delete(target.task.id);
      }
      return next;
    });
    setNotice("");
  }

  async function write(priority: "urgent" | "low") {
    if (!selected.size || overflow || checking) return;
    setChecking(true);
    setNotice("Checking the waiting tasks…");
    try {
      const line = shownReading(await host.invoke("read", null));
      if (!line || !("runs" in line)) throw new Error("changed");
      const board = await new Promise<PanelTaskBoard>((resolve, reject) => {
        let stop: (() => void) | undefined;
        const timer = setTimeout(() => { stop?.(); reject(new Error("timeout")); }, 10_000);
        stop = host.reads.subscribe("tasks.board", { closed: false }, (value: PanelTaskBoard) => {
          clearTimeout(timer);
          queueMicrotask(() => stop?.());
          resolve(value);
        });
      });
      const now = latest.current;
      const fresh = waitingGroups(board.tasks, line.runs, board.projects.map(({ id, name }) => ({ id, name })));
      const freshSignatures = new Map(fresh.flatMap((group) => group.targets.map((target) => [target.task.id, selectedSignature(target)] as const)));
      if (selected.size !== now.picked.size || [...valid].some(([id, sig]) => now.picked.get(id) !== sig || freshSignatures.get(id) !== sig)) throw new Error("changed");
      const result = groupDraft(fresh, selected, priority);
      if (!result.text || !active.current) throw new Error("changed");
      const taken = await host.point.draft(result.text);
      setNotice(taken ? "Your message is ready in the message box. Nothing happens until you send it." : "The message box didn't take it. Try again.");
    } catch {
      setNotice("The waiting tasks changed or could not be checked. Review your selection and try again.");
    } finally {
      setChecking(false);
    }
  }

  return <section className="hrq-group-ask" aria-labelledby="hrq-pick-title"
    onFocusCapture={() => { focused.current = true; }}
    onBlurCapture={(event) => { if (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget)) focused.current = false; }}>
    <h3 id="hrq-pick-title" ref={heading} tabIndex={-1}>Pick from waiting</h3>
    <p>Priority covers the whole task, not only its heavy runs.</p>
    {groups.map((group) => {
      const count = group.targets.filter((target) => selected.has(target.task.id)).length;
      const open = expanded.has(group.id);
      return <div key={group.id} className="hrq-pick-project">
        <div className="hrq-pick-row">
          <label><input type="checkbox" checked={count === group.targets.length} ref={(node) => { if (node) node.indeterminate = count > 0 && count < group.targets.length; }} onChange={(event) => select(group.targets, event.target.checked)} /> {group.name}{group.waitingTasks !== group.targets.length && " (eligible tasks)"}</label>
          <span>{group.waitingTasks} {group.waitingTasks === 1 ? "task" : "tasks"}, {group.waitingRuns} {group.waitingRuns === 1 ? "run" : "runs"}</span>
          <Button size="sm" variant="secondary" aria-expanded={open} onClick={() => setExpanded((previous) => { const next = new Set(previous); if (next.has(group.id)) next.delete(group.id); else next.add(group.id); return next; })}>{open ? "Hide tasks" : "Show tasks"}</Button>
        </div>
        {open && <div className="hrq-pick-tasks">{group.targets.map((target) => <label key={target.task.id}><input type="checkbox" checked={selected.has(target.task.id)} onChange={(event) => select([target], event.target.checked)} /> {target.task.key} {target.task.shortTitle || target.task.title}</label>)}</div>}
      </div>;
    })}
    {overflow && <p role="alert">The message is too long. Up to {fits} selected tasks fit in queue order; select fewer.</p>}
    <div className="hrq-buttons">
      <Button size="sm" disabled={!selected.size || overflow || checking} onClick={() => void write("urgent")}>Go first</Button>
      <Button size="sm" variant="secondary" disabled={!selected.size || overflow || checking} onClick={() => void write("low")}>Let others go first</Button>
      <Button size="sm" variant="secondary" disabled={checking} onClick={onClose}>Cancel</Button>
    </div>
    <div role="status" className="hrq-said">{notice}</div>
  </section>;
}
