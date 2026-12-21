import { Button } from "@infinitary/ui";
import {
  type ComputerReadingStatus,
  type ComputerResources,
  type ComputerSummary,
  type MemoryPressure,
  hasPairedComputers,
  unknownReadingLabel,
} from "./computers.ts";
import type { Run, RunUsage } from "./line.ts";
import { TotalBars } from "./usage-views.tsx";

const NO_RUNS: Run[] = [];
const NO_USAGE: Record<string, RunUsage | undefined> = {};

function homePossessive(homeLabel: string): string {
  return homeLabel === "Home computer" ? "the home computer’s" : `${homeLabel}’s`;
}

function homeButtonLabel(homeLabel: string): string {
  return homeLabel === "Home computer" ? "Show home computer’s queue" : `Show ${homeLabel}’s queue`;
}

function homeNameInSentence(homeLabel: string): string {
  return homeLabel === "Home computer" ? "the home computer" : homeLabel;
}

export function ComputerPicker({ computers, selectedId, onSelect }: {
  computers: readonly ComputerSummary[];
  selectedId: string | null;
  onSelect: (computerId: string | null) => void;
}) {
  if (!hasPairedComputers(computers)) return null;
  return (
    <div className="hrq-comp-pick" role="group" aria-label="Computer">
      {computers.map((computer) => (
        <button
          key={computer.id ?? "__home__"}
          type="button"
          aria-pressed={computer.id === selectedId}
          title={computer.label}
          onClick={() => onSelect(computer.id)}
        >
          {computer.label}
        </button>
      ))}
    </div>
  );
}

export function PairedComputerStatus({ status, unknownReason, memoryPressure }: {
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

/** Shown in place of home's queue rows so home runs are never mistaken for the paired computer's. */
export function PairedComputerNotice({ pairedLabel, homeLabel, runningCount, waitingCount, onShowHome }: {
  pairedLabel: string;
  homeLabel: string;
  runningCount: number;
  waitingCount: number;
  onShowHome: () => void;
}) {
  const possessive = homePossessive(homeLabel);
  const parts = [
    runningCount > 0 ? `${runningCount} running` : "",
    waitingCount > 0 ? `${waitingCount} waiting` : "",
  ].filter(Boolean);
  return (
    <section className="hrq-comp-notice" aria-label={`${pairedLabel} heavy-run queue status`}>
      <h3 className="hrq-comp-notice-title">Heavy-run queue unavailable for {pairedLabel}</h3>
      <p>Infinitary only shares {possessive} heavy-run queue with panels right now.</p>
      {parts.length > 0 && (
        <p className="hrq-comp-notice-counts">
          {parts.join(", ")} on {homeNameInSentence(homeLabel)}.
        </p>
      )}
      <Button size="sm" variant="secondary" onClick={onShowHome}>
        {homeButtonLabel(homeLabel)}
      </Button>
    </section>
  );
}

export function PairedRailView({ paired, homeLabel, runningCount, waitingCount, onShowHome }: {
  paired: {
    id: string;
    label: string;
    resources: ComputerResources | null;
    status: ComputerReadingStatus;
    unknownReason?: string;
    memoryPressure?: MemoryPressure;
  };
  homeLabel: string;
  runningCount: number;
  waitingCount: number;
  onShowHome: () => void;
}) {
  return (
    <div className="hrq-paired">
      <TotalBars
        scope="computer"
        visible
        computer={paired.resources}
        runs={NO_RUNS}
        usageByRunId={NO_USAGE}
        computerLabel={paired.label}
      />
      <PairedComputerStatus
        status={paired.status}
        unknownReason={paired.unknownReason}
        memoryPressure={paired.memoryPressure}
      />
      <PairedComputerNotice
        pairedLabel={paired.label}
        homeLabel={homeLabel}
        runningCount={runningCount}
        waitingCount={waitingCount}
        onShowHome={onShowHome}
      />
    </div>
  );
}
