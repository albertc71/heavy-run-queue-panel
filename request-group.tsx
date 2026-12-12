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
  busy: boolean;
};

const idle = (signature: string): State =>
  ({ signature, review: null, confirmed: null, scope: null, notice: "", busy: false });

/**
 * One row's request buttons, and the review or notice drawn under that row. A hook rather than a
 * component: the two render in different table rows, and keying a component by the signature
 * would redraw the row's key and mark, dropping their focus.
 */
export function useRequest(target: Target | undefined, readAt: number, { invoke, reads, point }: Host) {
  const signature = target?.signature ?? "";
  const [stored, setState] = useState(() => idle(signature));
  // Any change to the task or its waits discards the review, before it can be drawn.
  if (stored.signature !== signature) setState(idle(signature));
  const { review, confirmed, scope, notice, busy } = stored.signature === signature ? stored : idle(signature);
  // A late answer for an earlier set of waits must not touch this one.
  const update = (patch: Partial<State>) =>
    setState(current => current.signature === signature ? { ...current, ...patch } : current);
  const sending = useRef<string | null>(null);
  const reviewedAt = useRef(readAt);
  const opener = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLDivElement>(null);
  const restore = useRef(false);

  function close(message: string) {
    update({ review: null, confirmed: null, scope: null, notice: message });
  }

  // The opener is disabled until the review and draft are over, so focus returns after that draw.
  useEffect(() => {
    if (!restore.current || review || busy) return;
    restore.current = false;
    const button = opener.current;
    // An accepted draft puts the keyboard in the app's message field; leave it there.
    if (button?.ownerDocument.hasFocus()) button.focus();
  });

  useEffect(() => {
    if (!review) return;
    heading.current?.focus();
    let live = true;
    let stop: (() => void) | undefined;
    const fail = () => {
      if (!live) return;
      live = false;
      restore.current = true;
      close("Could not confirm this wait. Review again.");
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

  if (!target) return { actions: null, below: null, shown: false };

  const { task, waits } = target;
  const choice: Choice | null = review === "urgent" ? "urgent" : scope;
  const text = confirmed && requestText(target, confirmed, choice);
  async function draft() {
    if (!text || sending.current === signature) return;
    sending.current = signature;
    close("");
    update({ busy: true });
    let notice: string;
    try {
      // The host only accepts a gesture, not a continuation of the refresh promise.
      const accepted = await point.draft(text);
      notice = accepted ? "Draft only. Check the message before sending." : "Draft refused. Review again to retry.";
    } catch {
      notice = "Could not confirm the draft. Check the message field.";
    }
    sending.current = null;
    restore.current = true;
    update({ notice, busy: false });
  }

  function start(kind: Review, button: HTMLButtonElement) {
    reviewedAt.current = readAt;
    opener.current = button;
    restore.current = false;
    update({ review: kind, notice: "" });
  }

  const note = `For ${task.key} and ${waits.length === 1 ? "its one waiting run" : `all ${waits.length} of its waiting runs`}`;
  const button = (kind: Review, label: string) => (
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

  const actions = (
    <span className="hrq-actions" role="group" aria-label={`Requests for ${task.key}`}>
      {task.priority === 0 ? <span className="hrq-already">Already urgent</span> : button("urgent", "Request urgent")}
      {button("override", "Review override")}
    </span>
  );

  const below = <>
    {review && <div className="hrq-review">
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
        <Button variant="secondary" size="sm" onClick={() => {
          restore.current = true;
          close("");
        }}>Cancel</Button>
      </div>
    </div>}
    <div role="status">{notice}</div>
  </>;

  return { actions, below, shown: !!review || !!notice };
}
