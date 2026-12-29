import type { PanelProps } from "@infinitary/contracts";
import { Button } from "@infinitary/ui";
import { useEffect, useId, useRef, useState } from "react";
import { DEFAULT_PACE_MS, shownReading, startOrder } from "../line.ts";
import { type ComputerResources, type ResourceSync, useComputerResources } from "../use-line.ts";
import { type MemoryRoom, isOld, waitingOrder } from "../words.ts";
import {
  type Choice,
  type FrontRank,
  type SkipCost,
  type Target,
  coveredWaits,
  moveToFrontText,
  predictFrontRank,
  requestText,
  skipCost,
  targets,
} from "./requests.ts";

type Host = Pick<PanelProps, "invoke" | "reads" | "point">;
type SkipChoice = Exclude<Choice, "urgent">;
type Step = {
  for: string;
  skipOpen: boolean;
  confirmed: boolean;
  choice: SkipChoice | null;
  moveChecking: boolean;
  notice: string;
};

const CHANGED = "This task's runs changed. Open it again to check.";
const DRAFT_READY = "Your message is ready in the message box. Nothing happens until you send it.";
const NOT_TAKEN = "The message box didn't take it. Try again.";
const UNKNOWN_RANK: FrontRank = { known: false, current: null, next: null, aheadUrgent: [] };

const SKIP_CHOICES: [SkipChoice, string, string][] = [
  ["version", "Skip the wait for this version only", "All runs for this version can start even if the computer is full. Later versions wait as usual."],
  ["task", "Skip the wait until the task ends", "All runs for this task can start even if the computer is full, including runs for later versions."],
];

const OVER = "More than this computer has: it may slow down or run out of memory.";
const FITS = "Fits in what is free now.";
const WARNING = "The computer may slow down or run out of memory.";

function formatAhead(keys: string[]): string {
  if (keys.length === 1) return keys[0];
  if (keys.length === 2) return `${keys[0]} and ${keys[1]}`;
  if (keys.length === 3) return `${keys[0]}, ${keys[1]} and ${keys[2]}`;
  return `${keys[0]}, ${keys[1]} and ${keys.length - 2} more`;
}

function sameStrings(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function describeFrontRank(key: string, priority: number, rank: FrontRank): {
  note: string;
  warn: boolean;
  label: string | null;
  disabled: boolean;
} {
  if (rank.known && rank.current === 1) {
    return {
      note: `${key} is already #1 in line. Its heavy runs still wait for room.`,
      warn: false,
      label: null,
      disabled: false,
    };
  }
  const ahead = formatAhead(rank.aheadUrgent);
  if (priority === 0) {
    return rank.known && rank.current !== null
      ? {
          note: `${key} is already urgent at #${rank.current}, ${rank.aheadUrgent.length ? `behind urgent ${ahead}` : "not first in line"}.`,
          warn: true,
          label: "Already urgent",
          disabled: true,
        }
      : {
          note: `${key} is already urgent. Its place in line can’t be confirmed right now.`,
          warn: true,
          label: "Already urgent",
          disabled: true,
        };
  }
  if (!rank.known || rank.current === null || rank.next === null || (rank.next === 1 && rank.aheadUrgent.length > 0)) {
    return {
      note: `Order is uncertain right now. Setting urgent puts ${key} ahead of less urgent tasks, still waiting for room.`,
      warn: false,
      label: "Make urgent",
      disabled: false,
    };
  }
  if (rank.next === 1) {
    return {
      note: `Setting urgent moves ${key} from #${rank.current} to #1. Still waits for room.`,
      warn: false,
      label: "Move to front",
      disabled: false,
    };
  }
  const verb = rank.next === rank.current ? `keeps ${key} at #${rank.next}` : `moves ${key} from #${rank.current} to #${rank.next}`;
  return {
    note: `Setting urgent ${verb}, behind urgent ${ahead}. Still waits for room.`,
    warn: false,
    label: `Raise to #${rank.next}`,
    disabled: false,
  };
}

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

/** One task's direct Move to front / Make urgent button and separate Skip wait override chooser. */
export function useAsk(
  target: Target | undefined,
  { invoke, reads, point }: Host,
  /** The memory room to count against, from the computer reading the box takes once its choices are open. */
  roomFor?: (computer: ComputerResources | null) => MemoryRoom | null,
  paceMs: number = DEFAULT_PACE_MS,
  shared?: SharedComputer,
  frontRank?: FrontRank,
) {
  const signature = target?.signature ?? "";
  const rank = frontRank ?? UNKNOWN_RANK;
  // Separate popups need distinct radio names so one cannot clear another's selection.
  const group = useId();
  const fresh = (notice = ""): Step => ({ for: signature, skipOpen: false, confirmed: false, choice: null, moveChecking: false, notice });
  const [saved, setStep] = useState(fresh);
  // Any change to the task or its waits resets open controls before they can be drawn.
  const step = saved.for === signature ? saved : fresh(saved.skipOpen || saved.moveChecking ? CHANGED : saved.notice);
  if (step !== saved) setStep(step);
  const update = (patch: Partial<Step>) => setStep((now) => (now.for === signature ? { ...now, ...patch } : now));
  const skipOpener = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLLegendElement>(null);
  const currentSigRef = useRef(signature);
  currentSigRef.current = signature;
  const moveCheckRef = useRef<{ cancel: () => void } | null>(null);

  function cancelMoveCheck() {
    moveCheckRef.current?.cancel();
    moveCheckRef.current = null;
  }

  useEffect(() => () => cancelMoveCheck(), [signature]);

  function closeSkip(notice = "") {
    setStep(fresh(notice));
    requestAnimationFrame(() => {
      const page = skipOpener.current?.ownerDocument;
      if (page?.hasFocus() && page.activeElement === page.body) skipOpener.current?.focus();
    });
  }

  // Reads the line and the board again while Skip wait is open, allowing a message only while both still match.
  useEffect(() => {
    if (!step.skipOpen) return;
    heading.current?.focus();
    let live = true;
    let stop: (() => void) | undefined;
    const fail = () => {
      if (live) {
        live = false;
        closeSkip(CHANGED);
      }
    };
    const timer = setTimeout(fail, 60_000);
    invoke("read", null).then((value) => {
      const line = shownReading(value);
      if (!live) return;
      if (!line || !("runs" in line)) return fail();
      const sub = reads.subscribe("tasks.board", { closed: false }, (board) => {
        if (!live) return;
        if (targets(board.tasks, line.runs).some((item) => item.signature === signature)) update({ confirmed: true });
        else fail();
      });
      if (live) stop = sub;
      else sub();
    }).catch(fail);
    return () => {
      live = false;
      clearTimeout(timer);
      stop?.();
    };
  }, [step.skipOpen, signature, invoke, reads]);

  function requestMove() {
    if (!target || moveCheckRef.current || target.task.priority === 0 || (rank.known && rank.current === 1)) return;
    const boundSignature = signature;
    const expectedRank = rank;
    let settled = false;
    let aborted = false;
    let stop: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const release = () => {
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      stop?.();
      stop = undefined;
    };
    const cancel = () => {
      aborted = true;
      release();
    };
    const fail = () => {
      if (aborted) return;
      aborted = true;
      release();
      moveCheckRef.current = null;
      if (currentSigRef.current === boundSignature) {
        setStep((now) => (now.for === boundSignature ? fresh(CHANGED) : now));
      }
    };

    moveCheckRef.current = { cancel };
    update({ skipOpen: false, confirmed: false, choice: null, moveChecking: true, notice: `Checking ${target.task.key}…` });
    timer = setTimeout(fail, 60_000);

    invoke("read", null).then((value) => {
      if (aborted) return;
      const line = shownReading(value);
      if (!line || !("runs" in line)) {
        fail();
        return;
      }
      const sub = reads.subscribe("tasks.board", { closed: false }, (board) => {
        if (settled || aborted) return;
        release();
        const freshTarget = targets(board.tasks, line.runs).find((item) => item.signature === boundSignature);
        if (!freshTarget) {
          fail();
          return;
        }
        const byId = new Map(board.tasks.map((row) => [row.id, row]));
        const freshStart = startOrder(line.runs, (id) => byId.get(id)?.priority);
        const freshOrder = waitingOrder({
          count: freshStart.waiting.length,
          unknown: freshStart.unknown,
          old: isOld(line.at, Date.now()),
          incomplete: Boolean(line.incomplete),
        });
        const freshRank = predictFrontRank(freshTarget, line.runs, board.tasks, freshOrder.known);
        if (freshRank.known && freshRank.current === 1) {
          moveCheckRef.current = null;
          setStep((now) => (now.for === boundSignature
            ? { ...now, moveChecking: false, notice: `${freshTarget.task.key} is already #1 in line. Nothing was drafted.` }
            : now));
          return;
        }
        const text = moveToFrontText(freshTarget, boundSignature, freshRank);
        if (!text || text.length > 500 || aborted || currentSigRef.current !== boundSignature) {
          fail();
          return;
        }
        point.draft(text).catch(() => false).then((taken) => {
          if (aborted || currentSigRef.current !== boundSignature) return;
          moveCheckRef.current = null;
          const shiftedBehind = freshRank.known && freshRank.next !== null && freshRank.next > 1 && (
            !expectedRank.known
            || expectedRank.next !== freshRank.next
            || !sameStrings(expectedRank.aheadUrgent, freshRank.aheadUrgent)
          );
          const becameUncertain = !freshRank.known && expectedRank.known;
          const notice = !taken
            ? NOT_TAKEN
            : shiftedBehind
              ? `${freshTarget.task.key} would now land at #${freshRank.next}, behind urgent ${formatAhead(freshRank.aheadUrgent)}. ${DRAFT_READY}`
              : becameUncertain
                ? `Order is uncertain right now, so a general urgent request was drafted. ${DRAFT_READY}`
                : DRAFT_READY;
          setStep((now) => (now.for === boundSignature ? { ...now, moveChecking: false, notice } : now));
        });
      });
      if (settled || aborted) sub();
      else stop = sub;
    }).catch(fail);
  }

  const text = target && step.skipOpen && step.confirmed ? requestText(target, signature, step.choice) : null;
  async function writeSkip() {
    if (!text) return;
    closeSkip();
    const taken = await point.draft(text).catch(() => false);
    setStep((now) => (now.for === signature ? { ...now, notice: taken ? DRAFT_READY : NOT_TAKEN } : now));
  }

  const described = target ? describeFrontRank(target.task.key, target.task.priority, rank) : null;
  const moveButton = target && described?.label && (
    <Button
      size="sm"
      // Step down to secondary while Skip wait is open so Write the message stays the single filled action.
      variant={described.disabled || step.skipOpen ? "secondary" : undefined}
      aria-label={`${described.label}: ${target.task.key}`}
      aria-busy={step.moveChecking || undefined}
      disabled={described.disabled}
      onClick={requestMove}
    >
      {described.label}
    </Button>
  );
  const skipButton = target && (
    <Button
      ref={skipOpener}
      variant="secondary"
      size="sm"
      aria-expanded={step.skipOpen}
      aria-label={step.skipOpen ? `Hide skip: ${target.task.key}` : `Skip wait: ${target.task.key}`}
      onClick={() => {
        if (step.skipOpen) {
          closeSkip();
          return;
        }
        cancelMoveCheck();
        update({ skipOpen: true, moveChecking: false, confirmed: false, choice: null, notice: "" });
      }}
    >
      {step.skipOpen ? "Hide skip" : "Skip wait…"}
    </Button>
  );

  // Reuse the surface's paced reading when already subscribed; otherwise subscribe on open, synced to the surface's checks.
  const ownComputer = useComputerResources(reads, !!target && step.skipOpen && !shared?.active, paceMs, shared?.sync);
  const computer = shared?.active ? shared.value : ownComputer;
  const cost = target && skipCost(computer, coveredWaits(target, step.choice), target.task.key, roomFor?.(computer) ?? null);
  const runs = target?.waits.length === 1 ? "its waiting run" : `all ${target?.waits.length} of its waiting runs`;
  const review = (
    <>
      {target && step.skipOpen && (
        <fieldset className="hrq-ask">
          <legend tabIndex={-1} ref={heading} role="status">
            <strong>
              {step.confirmed ? `Skip capacity checks for ${target.task.key}?` : `Checking ${target.task.key}`}
            </strong>
            {" "}This covers {runs}.
          </legend>
          {SKIP_CHOICES.map(([choice, label, effect]) => (
            <label key={choice}>
              <input
                type="radio"
                name={group}
                disabled={!step.confirmed}
                checked={step.choice === choice}
                onChange={() => update({ choice })}
              />
              {label}
              <small>{effect}</small>
            </label>
          ))}
          {cost
            ? <CostBox cost={cost} />
            : (step.choice === "version" || step.choice === "task") && <div className="hrq-risk">{WARNING}</div>}
          <div className="hrq-buttons">
            <Button size="sm" disabled={!text} onClick={writeSkip}>Write the message</Button>
            <Button size="sm" variant="secondary" onClick={() => closeSkip()}>Cancel</Button>
          </div>
        </fieldset>
      )}
      <div role="status" className="hrq-said">{step.notice}</div>
    </>
  );
  return {
    rankNote: described?.note ?? "",
    rankWarn: described?.warn ?? false,
    moveButton,
    skipButton,
    review,
  };
}
