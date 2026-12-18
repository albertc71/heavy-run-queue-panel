import type { PanelProps } from "@infinitary/contracts";
import { Button } from "@infinitary/ui";
import { useEffect, useId, useRef, useState } from "react";
import { DEFAULT_PACE_MS, shownReading } from "../line.ts";
import { type ComputerResources, type ResourceSync, useComputerResources } from "../use-line.ts";
import type { MemoryRoom } from "../words.ts";
import { type Choice, type SkipCost, type Target, coveredWaits, requestText, skipCost, targets } from "./requests.ts";

type Host = Pick<PanelProps, "invoke" | "reads" | "point">;
type Step = { for: string; open: boolean; confirmed: boolean; choice: Choice | null; notice: string };
const CHANGED = "This task's runs changed. Open it again to check.";
const CHOICES: [Choice, string, string][] = [
  ["urgent", "Make this task urgent", "Its runs move ahead of less urgent ones but still wait for room."],
  ["version", "Skip the wait for this version only", "All runs for this version can start even if the computer is full. Later versions wait as usual."],
  ["task", "Skip the wait until the task ends", "All runs for this task can start even if the computer is full, including runs for later versions."],
];

const OVER = "More than this computer has: it may slow down or run out of memory.";
const FITS = "Fits in what is free now.";
const WARNING = "The computer may slow down or run out of memory.";

/** What a skip would add to what this computer is already doing, against its size. */
function CostBox({ cost }: { cost: SkipCost }) {
  const percent = (share: number) => `${Math.min(100, share * 100)}%`;
  return (
    <div className={cost.verdict === "over" ? "hrq-cost over" : "hrq-cost"}>
      {cost.rows.map((row) => (
        <div key={row.label} className={row.over ? "hrq-cost-row over" : "hrq-cost-row"}>
          <span className="hrq-cost-name">{row.label}</span>
          <span className="hrq-cost-bar" aria-hidden="true">
            <i className="used" style={{ width: percent(row.usedShare) }} />
            <i className="asked" style={{ left: percent(row.usedShare), width: percent(row.askedShare) }} />
            <i className="tick" style={{ left: percent(row.tickShare) }} />
          </span>
          <span className="hrq-cost-now">{row.now}</span>
          <small className="hrq-cost-for">{row.caption}</small>
        </div>
      ))}
      <div role="status" className={cost.verdict === "fits" ? "hrq-fits" : "hrq-risk"}>
        {cost.verdict === "over" ? OVER : cost.verdict === "fits" ? FITS : WARNING}
      </div>
    </div>
  );
}

/**
 * Shared paced computer reading from the enclosing surface. When `active` is true, Ask reuses `value` directly
 * so CostBox stays on the same timestamp as MemoryNow and the bars instead of opening a second unsynced reading.
 */
export type SharedComputer = {
  active: boolean;
  value: ComputerResources | null;
  sync?: ResourceSync;
};

/** One task's Ask to start sooner button, and the choice that opens under its runs. */
export function useAsk(
  target: Target | undefined,
  { invoke, reads, point }: Host,
  /** The memory room to count against, from the computer reading the box takes once its choices are open. */
  roomFor?: (computer: ComputerResources | null) => MemoryRoom | null,
  paceMs: number = DEFAULT_PACE_MS,
  shared?: SharedComputer,
) {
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
  // Reuse the surface's paced reading when already subscribed; otherwise subscribe on open, synced to the surface's checks.
  const ownComputer = useComputerResources(reads, !!target && step.open && !shared?.active, paceMs, shared?.sync);
  const computer = shared?.active ? shared.value : ownComputer;
  const cost = target && skipCost(computer, coveredWaits(target, step.choice), target.task.key, roomFor?.(computer) ?? null);
  const runs = target?.waits.length === 1 ? "its waiting run" : `all ${target?.waits.length} of its waiting runs`;
  const review = (
    <>
      {target && step.open && (
        <fieldset className="hrq-ask">
          <legend tabIndex={-1} ref={heading} role="status">
            <strong>
              {step.confirmed ? `How should ${target.task.key} start sooner?` : `Checking ${target.task.key}`}
            </strong>
            {" "}This covers {runs}.
          </legend>
          {CHOICES.map(([choice, label, effect]) => {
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
                <small>{off ? "Already urgent." : effect}</small>
              </label>
            );
          })}
          {cost
            ? <CostBox cost={cost} />
            : (step.choice === "version" || step.choice === "task") && <div className="hrq-risk">{WARNING}</div>}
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
