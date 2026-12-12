import type { PanelProps } from "@infinitary/contracts";
import { Button } from "@infinitary/ui";
import { useEffect, useRef, useState } from "react";
import { asLineReading, declaredWords } from "./line";
import { type Choice, type Target, requestText, targets } from "./cards/requests";

type Host = Pick<PanelProps, "invoke" | "reads" | "point">;
type Review = "urgent" | "override";
type State = {
  signature: string;
  review: Review | null;
  confirmed: string | null;
  scope: "version" | "task" | null;
  notice: string;
};

const UNCONFIRMED = "Could not confirm this wait. Review again.";

const idle = (signature: string, notice = ""): State =>
  ({ signature, review: null, confirmed: null, scope: null, notice });

// The recheck saves the line before it answers, so the change can arrive first: the notice still shows.
const changed = (old: State, signature: string) => idle(signature, old.review ? UNCONFIRMED : old.notice);

/** Pending drafts by task: a changed line can move a task's buttons to another row meanwhile. */
export function useDrafts() {
  const pending = useRef(new Set<string>());
  const [, redraw] = useState(0);
  return {
    has: (task: string) => pending.current.has(task),
    set(task: string, on: boolean) {
      if (on) pending.current.add(task);
      else pending.current.delete(task);
      redraw(count => count + 1);
    },
  };
}

/**
 * One row's request buttons, and the review or notice drawn under that row. A hook rather than a
 * component: the two render in different table rows, and keying a component by the signature
 * would redraw the row's key and mark, dropping their focus.
 */
export function useRequest(
  target: Target | undefined,
  readAt: number,
  drafts: ReturnType<typeof useDrafts>,
  { invoke, reads, point }: Host,
) {
  const signature = target?.signature ?? "";
  const [stored, setState] = useState(() => idle(signature));
  // Any change to the task or its waits discards the review, before it can be drawn.
  if (stored.signature !== signature) setState(changed(stored, signature));
  const { review, confirmed, scope, notice } = stored.signature === signature ? stored : changed(stored, signature);
  const busy = !!target && drafts.has(target.task.id);
  // A late answer for an earlier set of waits must not touch this one.
  const update = (patch: Partial<State>) =>
    setState(current => current.signature === signature ? { ...current, ...patch } : current);
  const reviewedAt = useRef(readAt);
  const opener = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLDivElement>(null);
  const reviewed = useRef(false);

  function close(message: string) {
    update({ review: null, confirmed: null, scope: null, notice: message });
  }

  // The opener is disabled until the review and draft are over, so focus returns after that draw.
  useEffect(() => {
    if (review) reviewed.current = true;
    if (!reviewed.current || review || busy) return;
    reviewed.current = false;
    const button = opener.current;
    // Only focus that fell to the body returns: not from another control, nor from the app's
    // message field, where an accepted draft puts the keyboard.
    const page = button?.ownerDocument;
    if (page?.hasFocus() && page.activeElement === page.body) button?.focus();
  });

  useEffect(() => {
    if (!review) return;
    heading.current?.focus();
    let live = true;
    let stop: (() => void) | undefined;
    const fail = () => {
      if (!live) return;
      live = false;
      close(UNCONFIRMED);
    };
    // A user can leave the card open between refresh and the final gesture.
    const timer = setTimeout(fail, 60_000);
    async function refresh() {
      try {
        // Both timestamps come from home; the viewing window can have a different clock.
        const line = asLineReading(await invoke("read", null));
        if (!live) return;
        if (!line || !("runs" in line) || line.at < reviewedAt.current) return fail();
        stop = reads.subscribe("tasks.board", { closed: false }, board => {
          if (!live) return;
          const match = targets(board.tasks, line.runs).find(item => item.signature === signature);
          if (!match) return fail();
          update({ confirmed: match.signature });
        });
      } catch {
        fail();
      }
    }
    void refresh();
    return () => {
      live = false;
      clearTimeout(timer);
      stop?.();
    };
  }, [review, signature, invoke, reads]);

  const task = target?.task;
  const waits = target?.waits ?? [];
  const choice: Choice | null = review === "urgent" ? "urgent" : scope;
  const text = target && confirmed && requestText(target, confirmed, choice);
  async function draft() {
    if (!task || !text || drafts.has(task.id)) return;
    drafts.set(task.id, true);
    close("");
    let result: string;
    try {
      // The host only accepts a gesture, not a continuation of the refresh promise.
      const accepted = await point.draft(text);
      result = accepted ? "Draft only. Check the message before sending." : "Draft refused. Review again to retry.";
    } catch {
      result = "Could not confirm the draft. Check the message field.";
    }
    // It reports on the message field, so it holds even if this row's waits have changed.
    setState(current => ({ ...current, notice: result }));
    drafts.set(task.id, false);
  }

  function start(kind: Review, button: HTMLButtonElement) {
    reviewedAt.current = readAt;
    opener.current = button;
    update({ review: kind, notice: "" });
  }

  const note = task && `For ${task.key} and ${waits.length === 1 ? "its one waiting run" : `all ${waits.length} of its waiting runs`}`;
  const button = (kind: Review, label: string) => task && (
    <Button
      variant="secondary"
      size="sm"
      aria-label={`${label} for ${task.key}`}
      note={note}
      disabled={busy || !!review}
      onClick={e => start(kind, e.currentTarget)}
    >
      {label}
    </Button>
  );

  const actions = task && (
    <span className="hrq-actions" role="group" aria-label={`Requests for ${task.key}`}>
      {task.priority === 0 ? <span className="hrq-already">Already urgent</span> : button("urgent", "Request urgent")}
      {button("override", "Review override")}
    </span>
  );

  const below = <>
    {task && review && <div className="hrq-review">
      <div tabIndex={-1} ref={heading} role="status">
        {!confirmed ? `Checking ${task.key}…` : review === "urgent"
          ? `Urgent (P0) applies to ${task.key} until changed. Capacity checks stay on. This does not guarantee the next slot.`
          : `${task.key} · ${waits.length} waiting on the home computer · ${waits.map(declaredWords).join("; ")}`}
      </div>
      {confirmed && review === "override" && <>
        <div className="hrq-risk">Bypassing queue order and capacity checks can overload the computer running the task, slow work or exhaust memory. No start time is guaranteed.</div>
        <fieldset>
          <legend>Apply to all current and later runs of {task.key}</legend>
          <label><input type="radio" name={task.id} checked={scope === "version"} onChange={() => update({ scope: "version" })} /> Current recorded version only</label>
          <label><input type="radio" name={task.id} checked={scope === "task"} onChange={() => update({ scope: "task" })} /> Rest of this task, across versions</label>
        </fieldset>
      </>}
      <div className="hrq-actions">
        <Button size="sm" disabled={!text} onClick={draft}>Draft {review} request</Button>
        <Button variant="secondary" size="sm" onClick={() => close("")}>Cancel</Button>
      </div>
    </div>}
    <div role="status">{notice}</div>
  </>;

  return { actions, below, shown: !!review || !!notice };
}
