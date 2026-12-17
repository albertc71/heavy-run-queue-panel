import type { PanelProps } from "@infinitary/contracts";
import { Button } from "@infinitary/ui";
import { useEffect, useId, useRef, useState } from "react";
import { shownReading } from "../line.ts";
import { type Choice, type Target, requestText, targets } from "./requests.ts";

type Host = Pick<PanelProps, "invoke" | "reads" | "point">;
type Step = { for: string; open: boolean; confirmed: boolean; choice: Choice | null; notice: string };
const CHANGED = "This task's runs changed. Open it again to check.";
/** Each choice's label, then what it does for waiting runs and for a task whose runs are all running. */
const CHOICES: [Choice, string, string, string][] = [
  ["urgent", "Make this task urgent", "Its runs move ahead of less urgent ones but still wait for room.",
    "Its later runs move ahead of less urgent ones but still wait for room."],
  ["version", "Skip the wait for this version only", "All runs for this version can start even if the computer is full. Later versions wait as usual.",
    "Its later runs for this version can start even if the computer is full."],
  ["task", "Skip the wait until the task ends", "All runs for this task can start even if the computer is full, including runs for later versions.",
    "All its later runs can start even if the computer is full."],
];

/** One task's Ask to start sooner button, and the choice that opens under its runs. */
export function useAsk(target: Target | undefined, { invoke, reads, point }: Host) {
  const signature = target?.signature ?? "";
  // A task's table row and a popup can both be open; a shared radio name would let one clear the other's mark.
  const group = useId();
  const fresh = (notice = ""): Step => ({ for: signature, open: false, confirmed: false, choice: null, notice });
  const [saved, setStep] = useState(fresh);
  // Any change to the task or its waits closes the choice before it can be drawn.
  const step = saved.for === signature ? saved : fresh(saved.open ? CHANGED : saved.notice);
  if (step !== saved) setStep(step);
  const update = (patch: Partial<Step>) => setStep((now) => (now.for === signature ? { ...now, ...patch } : now));
  const opener = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLLegendElement>(null);

  function close(notice = "") {
    setStep(fresh(notice));
    requestAnimationFrame(() => {
      const page = opener.current?.ownerDocument;
      if (page?.hasFocus() && page.activeElement === page.body) opener.current?.focus();
    });
  }

  // Reads the line and the board again, and allows a message only while both still match.
  useEffect(() => {
    if (!step.open) return;
    heading.current?.focus();
    let live = true;
    let stop: (() => void) | undefined;
    const fail = () => {
      if (live) {
        live = false;
        close(CHANGED);
      }
    };
    const timer = setTimeout(fail, 60_000);
    invoke("read", null).then((value) => {
      const line = shownReading(value);
      if (!live) return;
      if (!line || !("runs" in line)) return fail();
      stop = reads.subscribe("tasks.board", { closed: false }, (board) => {
        if (!live) return;
        if (targets(board.tasks, line.runs).some((item) => item.signature === signature)) update({ confirmed: true });
        else fail();
      });
    }).catch(fail);
    return () => {
      live = false;
      clearTimeout(timer);
      stop?.();
    };
  }, [step.open, signature, invoke, reads]);

  const text = target && step.confirmed ? requestText(target, signature, step.choice) : null;
  async function write() {
    if (!text) return;
    close();
    const taken = await point.draft(text).catch(() => false);
    setStep((now) => ({
      ...now,
      notice: taken
        ? "Your message is ready in the message box. Nothing happens until you send it."
        : "The message box didn't take it. Try again.",
    }));
  }

  const button = target && (
    <Button
      ref={opener}
      variant="secondary"
      size="sm"
      aria-label={`Ask to start ${target.task.key} sooner`}
      disabled={step.open}
      onClick={() => update({ open: true, notice: "" })}
    >
      Ask to start sooner
    </Button>
  );
  const later = target?.waits.length === 0;
  const runs = target?.waits.length === 1 ? "its waiting run" : `all ${target?.waits.length} of its waiting runs`;
  const review = (
    <>
      {target && step.open && (
        <fieldset className="hrq-ask">
          <legend tabIndex={-1} ref={heading} role="status">
            <strong>
              {!step.confirmed ? `Checking ${target.task.key}`
                : later ? `How should ${target.task.key}'s later runs start sooner?`
                : `How should ${target.task.key} start sooner?`}
            </strong>
            {" "}{later ? "This run is already running, so this covers only its later runs." : `This covers ${runs}.`}
          </legend>
          {CHOICES.map(([choice, label, waiting, running]) => {
            const off = choice === "urgent" && target.task.priority === 0;
            return (
              <label key={choice}>
                <input
                  type="radio"
                  name={group}
                  disabled={!step.confirmed || off}
                  checked={step.choice === choice}
                  onChange={() => update({ choice })}
                />
                {label}
                <small>{off ? "Already urgent." : later ? running : waiting}</small>
              </label>
            );
          })}
          {(step.choice === "version" || step.choice === "task") && (
            <div className="hrq-risk">The computer may slow down or run out of memory.</div>
          )}
          <div className="hrq-buttons">
            <Button size="sm" disabled={!text} onClick={write}>Write the message</Button>
            <Button size="sm" variant="secondary" onClick={() => close()}>Cancel</Button>
          </div>
        </fieldset>
      )}
      <div role="status" className="hrq-said">{step.notice}</div>
    </>
  );
  return { button, review };
}
