import { Button, Empty } from "@infinitary/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Place } from "./blocks.tsx";
import { type ComputerReadingStatus, type MemoryPressure, unknownReadingLabel } from "./computers.ts";
import type { Run, RunUsage } from "./line.ts";
import { listsRuns } from "./paired.ts";
import { StoppedNotice } from "./stopped-view.tsx";
import { TotalBars } from "./usage-views.tsx";
import type { MemoryOwnerHost } from "./memory-owners-view.tsx";
import type { SurfacePairedComputer } from "./use-line.ts";
import type { PairedLines } from "./use-paired.ts";
import { homeButtonLabel, homeInSentence, pairedCaveat, pairedNotice } from "./words.ts";

const NO_RUNS: Run[] = [];
const NO_USAGE: Record<string, RunUsage | undefined> = {};
const COPIED_MS = 2_000;

/** A paired computer's own CPU and memory. They come from Infinitary, so they stay whether or not its queue arrives. */
export function PairedTotals({ paired, memoryOwners }: { paired: SurfacePairedComputer; memoryOwners?: MemoryOwnerHost & { enabled: boolean } }) {
  return <TotalBars scope="computer" visible computer={paired.resources} runs={NO_RUNS} usageByRunId={NO_USAGE} computerLabel={paired.label} memoryOwners={memoryOwners} />;
}

function PairedComputerStatus({ status, unknownReason, memoryPressure }: {
  status: ComputerReadingStatus;
  unknownReason?: string;
  memoryPressure?: MemoryPressure;
}) {
  if (status === "unknown") {
    return <p className="hrq-comp-status" role="status">{unknownReadingLabel(unknownReason)}</p>;
  }
  if (memoryPressure === "warning" || memoryPressure === "critical") {
    return (
      <p className={`hrq-comp-pressure is-${memoryPressure}`} role="status">
        Memory pressure: {memoryPressure}
      </p>
    );
  }
  return null;
}

/**
 * Panels run in a frame without clipboard permission, so the text goes through the copy event of this press. A browser
 * that refuses even that leaves the command selected, ready for the keyboard's own copy.
 */
function copyText(text: string): boolean {
  let copied = false;
  const onCopy = (event: ClipboardEvent) => {
    event.clipboardData?.setData("text/plain", text);
    event.preventDefault();
    event.stopImmediatePropagation();
    copied = event.clipboardData !== null;
  };
  document.addEventListener("copy", onCopy, true);
  try {
    return document.execCommand("copy") && copied;
  } finally {
    document.removeEventListener("copy", onCopy, true);
  }
}

function Command({ text, system }: { text: string; system?: string }) {
  const code = useRef<HTMLElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied, text]);
  const copy = () => {
    // Without a selection some browsers do not send the copy event at all.
    if (code.current) window.getSelection()?.selectAllChildren(code.current);
    const done = copyText(text);
    if (done) window.getSelection()?.removeAllRanges();
    setCopied(done);
  };
  return (
    <>
      {system && <p className="hrq-command-system">{system}</p>}
      <div className="hrq-command">
        <code ref={code} tabIndex={0} aria-label={system ? `Command to run, ${system}` : "Command to run"}>{text}</code>
        <Button size="sm" variant="secondary" onClick={copy}>{copied ? "Copied" : "Copy"}</Button>
      </div>
    </>
  );
}

/**
 * A paired computer's queue, or one line on why there is none. The home's runs are never drawn here. `children` draws
 * the runs; the surface leaves it out when it has nothing to draw.
 */
export function PairedQueueView({ paired, homeLabel, lines, stoppedAt, now, onShowHome, totals = false, memoryOwners, children }: {
  paired: SurfacePairedComputer;
  homeLabel: string;
  lines: PairedLines;
  /** When the home's queue was last read, while the panel's background process is stopped. */
  stoppedAt: number | undefined;
  now: number;
  onShowHome: () => void;
  totals?: boolean;
  memoryOwners?: MemoryOwnerHost & { enabled: boolean };
  children?: ReactNode;
}) {
  const { queue, setup, failed } = lines;
  const { label } = paired;
  const outOfReach = paired.status === "unknown" && paired.unknownReason === "out-of-reach";
  const listed = !!queue && listsRuns(queue.status);
  const none = lines.runs.length === 0;
  const caveat = queue && pairedCaveat({
    status: queue.status, label, none,
    // The sender looks for a running Infinitary itself. A queue Infinitary shared comes without that word.
    why: queue.receivedAt !== undefined ? "not-running" : outOfReach ? "out-of-reach" : undefined,
  });
  // The same process reads the queues that arrive, so while it is stopped nothing here knows why this one is missing.
  const stopped = !listed && stoppedAt !== undefined;
  const notice = queue && !listed && !stopped ? pairedNotice({ status: queue.status, setup, label, homeLabel, outOfReach }) : null;
  return (
    <div className="hrq-paired">
      {totals && <PairedTotals paired={paired} memoryOwners={memoryOwners} />}
      <PairedComputerStatus status={paired.status} unknownReason={paired.unknownReason} memoryPressure={paired.memoryPressure} />
      {!queue && !stopped && <p className="hrq-note" role="status">{failed ? `Can’t read ${label}’s queue right now.` : `Reading ${label}’s queue`}</p>}
      {caveat && <p className="hrq-note" role="status">{caveat}</p>}
      {listed && (children ? <Place.Provider value={label}>{children}</Place.Provider>
        : !caveat && <Empty>No heavy runs on {label} right now</Empty>)}
      {(notice || failed || stopped) && (
        <section className="hrq-comp-notice" aria-label={`${label} heavy-run queue status`}>
          {notice && <p className="hrq-comp-notice-text" role="status">{notice.text}</p>}
          {notice?.command && <Command key={notice.command} text={notice.command} system={notice.windows && "Mac or Linux"} />}
          {notice?.windows && <Command key={notice.windows} text={notice.windows} system="Windows, in PowerShell" />}
          {stopped && <StoppedNotice at={stoppedAt} now={now} on={homeInSentence(homeLabel)} />}
          <Button size="sm" variant="secondary" onClick={onShowHome}>{homeButtonLabel(homeLabel)}</Button>
        </section>
      )}
    </div>
  );
}
