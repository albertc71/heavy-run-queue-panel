import type { PanelProps, PanelTaskBoard } from "@infinitary/contracts";
import { Button } from "@infinitary/ui";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { shownReading, type Run } from "../line.ts";
import { PriorityMark } from "../priority-mark.tsx";
import { priorityOf, type TaskInfo } from "../use-line.ts";
import { groupDraft, stillWaiting, waitingGroups } from "./group-requests.ts";

type Host = Pick<PanelProps, "invoke" | "reads" | "point">;

export function GroupAsk({ runs, tasks, host, incomplete, onClose }: { runs: Run[]; tasks: Map<string, TaskInfo>; host: Host; incomplete: boolean; onClose: () => void }) {
  const [board, setBoard] = useState<PanelTaskBoard | null>(null);
  const boardRef = useRef<PanelTaskBoard | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState("");
  const [checking, setChecking] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const active = useRef(true);
  const focused = useRef(false);
  const latest = useRef(picked);
  latest.current = picked;
  useEffect(() => {
    heading.current?.focus();
    active.current = true;
    let live = true;
    let seq = -1;
    const stop = host.reads.subscribe("tasks.board", { closed: false }, (next: PanelTaskBoard) => {
      if (!live || (typeof next.seq === "number" && next.seq < seq)) return;
      if (typeof next.seq === "number") seq = next.seq;
      boardRef.current = next;
      setBoard(next);
    });
    return () => { live = false; active.current = false; stop(); };
  }, [host.reads]);
  const groups = useMemo(() => waitingGroups([...tasks.values()], runs, board?.projects ?? [], incomplete), [tasks, runs, board, incomplete]);
  const valid = stillWaiting(groups, picked);
  if (valid.size !== picked.size) setPicked(valid);
  useLayoutEffect(() => {
    const node = heading.current;
    if (focused.current && node && node.ownerDocument.hasFocus() && node.ownerDocument.activeElement === node.ownerDocument.body) node.focus();
  });
  const selected = groups.flatMap((group) => group.targets).filter((target) => valid.has(target.task.id));
  const urgent = groupDraft(groups, valid, "urgent");
  const low = groupDraft(groups, valid, "low");
  const fits = Math.min(urgent.fits, low.fits);
  const overflow = valid.size > 0 && (!urgent.text || !low.text);
  const canUrgent = selected.some((target) => target.task.priority !== 0);
  const canLow = selected.some((target) => target.task.priority !== 3);

  function select(targets: { task: TaskInfo }[], checked: boolean) {
    setPicked((previous) => {
      const next = new Set(previous);
      for (const target of targets) {
        if (checked) next.add(target.task.id);
        else next.delete(target.task.id);
      }
      return next;
    });
    setNotice("");
  }

  async function write(priority: "urgent" | "low") {
    if (!valid.size || overflow || checking || (priority === "urgent" ? !canUrgent : !canLow)) return;
    setChecking(true);
    setNotice("Checking the waiting tasks…");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const value = await Promise.race([
        host.invoke("read", null),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), 60_000); }),
      ]);
      const line = shownReading(value);
      const currentBoard = boardRef.current;
      if (!line || !("runs" in line) || !currentBoard) throw new Error("changed");
      const fresh = waitingGroups(currentBoard.tasks, line.runs, currentBoard.projects, "incomplete" in line);
      const freshTargets = fresh.flatMap((group) => group.targets).filter((target) => valid.has(target.task.id));
      if (valid.size !== latest.current.size || [...valid].some((id) => !latest.current.has(id)) || freshTargets.length !== valid.size) throw new Error("changed");
      if (freshTargets.every((target) => target.task.priority === (priority === "urgent" ? 0 : 3))) throw new Error("changed");
      const result = groupDraft(fresh, valid, priority);
      if (!result.text || !active.current) throw new Error("changed");
      const taken = await host.point.draft(result.text);
      if (active.current) setNotice(taken ? "Your message is ready in the message box. Nothing happens until you send it." : "The message box didn't take it. Try again.");
    } catch {
      if (active.current) setNotice("The waiting tasks changed or could not be checked. Review your selection and try again.");
    } finally {
      if (timer) clearTimeout(timer);
      if (active.current) setChecking(false);
    }
  }

  return <section className="hrq-group-ask" aria-labelledby="hrq-pick-title"
    onFocusCapture={() => { focused.current = true; }}
    onBlurCapture={(event) => { if (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget)) focused.current = false; }}>
    <h3 id="hrq-pick-title" ref={heading} tabIndex={-1}>Pick from waiting</h3>
    <p>Priority covers the whole task, not only its heavy runs.</p>
    {groups.map((group) => {
      const count = group.targets.filter((target) => valid.has(target.task.id)).length;
      const open = expanded.has(group.id);
      const common = group.targets.length === group.waitingTasks && group.targets.every((target) => target.task.priority === group.targets[0].task.priority)
        ? priorityOf(group.targets[0].task) : undefined;
      return <div key={group.id} className="hrq-pick-project">
        <div className="hrq-pick-row">
          <label><input type="checkbox" checked={count === group.targets.length} ref={(node) => { if (node) node.indeterminate = count > 0 && count < group.targets.length; }} onChange={(event) => select(group.targets, event.target.checked)} /> {group.name}{group.waitingTasks !== group.targets.length && ` (${group.targets.length} can be asked for)`}</label>
          <span>{group.waitingTasks} {group.waitingTasks === 1 ? "task" : "tasks"}, {group.waitingRuns} {group.waitingRuns === 1 ? "run" : "runs"}{common && `, ${common.toLowerCase()}`}</span>
          <Button size="sm" variant="secondary" aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} tasks for ${group.name}`} onClick={() => setExpanded((previous) => { const next = new Set(previous); if (next.has(group.id)) next.delete(group.id); else next.add(group.id); return next; })}>{open ? "Hide tasks" : "Show tasks"}</Button>
        </div>
        {open && <div className="hrq-pick-tasks">{group.targets.map((target) => <label key={target.task.id}>
          <input type="checkbox" checked={valid.has(target.task.id)} aria-label={`${target.task.key}, ${target.task.shortTitle || target.task.title}, ${priorityOf(target.task)}`} onChange={(event) => select([target], event.target.checked)} />
          <span className="hrq-priority-slot"><PriorityMark task={target.task} /></span> <span className="hrq-key">{target.task.key}</span> {target.task.shortTitle || target.task.title}
        </label>)}</div>}
      </div>;
    })}
    {overflow && <p role="alert">The first {fits} ticked tasks by project fit in one message. Select fewer.</p>}
    <div className="hrq-buttons">
      <Button size="sm" disabled={!valid.size || overflow || checking || !canUrgent} onClick={() => void write("urgent")}>Go first</Button>
      <Button size="sm" variant="secondary" disabled={!valid.size || overflow || checking || !canLow} onClick={() => void write("low")}>Let others go first</Button>
      <Button size="sm" variant="secondary" onClick={onClose}>Cancel</Button>
    </div>
    <div role="status" className="hrq-said">{notice}</div>
  </section>;
}
