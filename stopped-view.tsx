import type { Run, RunUsage } from "./line.ts";
import { TotalBars } from "./usage-views.tsx";
import { type ComputerResources, STOPPED_STEP, stoppedLabel } from "./words.ts";

const NO_RUNS: Run[] = [];
const NO_USAGE: Record<string, RunUsage | undefined> = {};

/** Stands in place of the runs, or of their counts beside a paired computer, while the background process is stopped. */
export function StoppedNotice({ at, now, on }: { at: number; now: number; on?: string }) {
  return (
    <div className="hrq-stopped">
      <p>{stoppedLabel(at, now, on)}</p>
      <p>{STOPPED_STEP}</p>
    </div>
  );
}

/**
 * The totals beside the notice. Infinitary reads the computer itself, so these stay live. They ignore Running only,
 * whose sums would read as zero with no runs known.
 */
export function StoppedTotals({ computer, computerLabel }: {
  computer: ComputerResources | null;
  computerLabel: string | undefined;
}) {
  return <TotalBars scope="computer" visible computer={computer} runs={NO_RUNS} usageByRunId={NO_USAGE} computerLabel={computerLabel} />;
}
