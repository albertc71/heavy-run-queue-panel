import type { PanelProps } from "@infinitary/contracts";
import { useEffect, useRef, useState } from "react";
import { asLineReading, declaredWords } from "./line";
import { type Choice, type Target, requestText, targets } from "./cards/requests";

type Props = Pick<PanelProps, "invoke" | "reads" | "point"> & { target: Target; readAt: number };
type Review = "urgent" | "override";

export function RequestGroup({ target, readAt, invoke, reads, point }: Props) {
  const { task, waits, signature } = target;
  const [review, setReview] = useState<Review | null>(null);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [scope, setScope] = useState<"version" | "task" | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const reviewedAt = useRef(readAt);
  const opener = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLDivElement>(null);

  function close(message: string) {
    setReview(null);
    setConfirmed(null);
    setScope(null);
    setNotice(message);
  }

  useEffect(() => {
    if (!review) return;
    heading.current?.focus();
    let live = true;
    let stop: (() => void) | undefined;
    const fail = () => {
      if (!live) return;
      live = false;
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
          setConfirmed(match.signature);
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

  const choice: Choice | null = review === "urgent" ? "urgent" : scope;
  const text = confirmed && requestText(target, confirmed, choice);
  async function draft() {
    if (!text || sending.current) return;
    sending.current = true;
    setBusy(true);
    close("");
    try {
      // The host only accepts a gesture, not a continuation of the refresh promise.
      const accepted = await point.draft(text);
      setNotice(accepted ? "Draft only. Check the message before sending." : "Draft refused. Review again to retry.");
    } catch {
      setNotice("Could not confirm the draft. Check the message field.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function start(kind: Review, button: HTMLButtonElement) {
    reviewedAt.current = readAt;
    opener.current = button;
    setNotice("");
    setReview(kind);
  }

  return (
    <div className="hrq-request" role="group" aria-label={`Requests for ${task.key}`}>
      <div className="hrq-actions">
        <strong>{task.key} · {waits.length} waiting</strong>
        {task.priority === 0 ? <span>Already urgent</span> : (
          <button type="button" disabled={busy || !!review} onClick={e => start("urgent", e.currentTarget)}>Request urgent</button>
        )}
        <button type="button" disabled={busy || !!review} onClick={e => start("override", e.currentTarget)}>Review override</button>
      </div>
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
            <label><input type="radio" name={task.id} checked={scope === "version"} onChange={() => setScope("version")} /> Current recorded version only</label>
            <label><input type="radio" name={task.id} checked={scope === "task"} onChange={() => setScope("task")} /> Rest of this task, across versions</label>
          </fieldset>
        </>}
        <div className="hrq-actions">
          <button type="button" disabled={!text} onClick={draft}>Draft {review} request</button>
          <button type="button" onClick={() => {
            close("");
            const button = opener.current;
            requestAnimationFrame(() => button?.focus());
          }}>Cancel</button>
        </div>
      </div>}
      <div role="status">{notice}</div>
    </div>
  );
}
