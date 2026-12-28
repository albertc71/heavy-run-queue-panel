import type { PanelProps, PanelTaskBoard } from "@infinitary/contracts";
import { Button } from "@infinitary/ui";
import { useEffect, useMemo, useState } from "react";
import { scheduleAfter, type Run, type RunUsage } from "./line.ts";
import { displayedOwnerTotals, type OwnerScopes, ownerTotals } from "./owner-totals.ts";
import { type ComputerResources, type SurfaceName } from "./words.ts";

export type MemoryOwnerHost = Pick<PanelProps, "invoke" | "reads" | "point"> & {
  surface: SurfaceName;
  paceMs: number;
  available: boolean;
  paired?: boolean;
  homeLabel?: string;
};

export function MemoryOwners({ host, computer, runs, usage }: {
  host: MemoryOwnerHost;
  computer: ComputerResources | null;
  runs: Run[];
  usage: Record<string, RunUsage | undefined>;
}) {
  const [scopes, setScopes] = useState<OwnerScopes | { unavailable: string } | null | undefined>();
  const [board, setBoard] = useState<PanelTaskBoard | null>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!host.available || host.paired) return;
    setScopes(undefined);
    setBoard(null);
    let live = true;
    const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), (value) => value.toString(16).padStart(8, "0")).join("");
    let cancelTimer: (() => void) | undefined;
    const stop = host.reads.subscribe("tasks.board", (next) => {
      if (live) setBoard(next);
    });
    const sample = async () => {
      const started = performance.now();
      try {
        const result = await host.invoke<OwnerScopes | { unavailable: string } | null>("memoryOwners", { id, surface: host.surface });
        if (live) setScopes(result);
      } catch {
        if (live) setScopes(null);
      }
      if (live) cancelTimer = scheduleAfter(sample, Math.max(1, host.paceMs - (performance.now() - started)));
    };
    void sample();
    return () => {
      live = false;
      cancelTimer?.();
      stop();
      void host.invoke("memoryOwnersClose", id).catch(() => undefined);
    };
  }, [host.available, host.paired, host.invoke, host.reads, host.surface, host.paceMs]);

  const totals = useMemo(() => {
    if (!scopes || "unavailable" in scopes || !board || !computer || computer.memoryUsedBytes === null) return null;
    const activity: Record<string, "idle" | "working"> = {};
    for (const task of board.tasks) {
      const id = task.id.slice(0, 8);
      if (task.status !== "done" && task.status !== "dropped" && (task.activity === "starting" || task.activity === "running")) activity[id] = "working";
    }
    const runsByTask: Record<string, number> = {};
    for (const run of runs) {
      const bytes = run.id ? usage[run.id]?.memoryBytes : null;
      if (bytes == null) continue;
      const id = run.taskId.slice(0, 8);
      runsByTask[id] = (runsByTask[id] ?? 0) + bytes;
    }
    return ownerTotals(scopes, activity, runsByTask, computer.memoryUsedBytes, computer.memoryBytes);
  }, [scopes, board, computer, runs, usage]);

  if (host.paired) return <p className="hrq-memory-note">Choose {host.homeLabel ?? "the home computer"} to see memory owners.</p>;
  if (!host.available) return <p className="hrq-memory-note">To see memory owners, set CPU and RAM bars to This computer.</p>;
  if (scopes && "unavailable" in scopes) return <p className="hrq-memory-note">{scopes.unavailable}</p>;
  if (scopes === null) return <p className="hrq-memory-note">The memory breakdown could not be read on this computer.</p>;
  if (scopes === undefined || !board) return <p className="hrq-memory-note" role="status">Reading memory owners…</p>;
  if (!totals) return <p className="hrq-memory-note">The memory breakdown could not be read on this computer.</p>;

  const shown = displayedOwnerTotals(totals);
  const gb = (tenths: number) => `${(tenths / 10).toFixed(1)} GB`;
  async function draft() {
    const taken = await host.point.draft("Please do your read-only memory cleanup look on this computer and tell me what could be freed.").catch(() => false);
    setNotice(taken ? "Your message is ready to send." : "The message box did not take it. Try again.");
  }
  const parts = [totals.runs, totals.idle.bytes + totals.working.bytes, totals.infinitary, totals.apps, totals.system, totals.free];
  const colors = ["run", "crew", "infinitary", "apps", "system", "free"];
  return <div className="hrq-memory-owners" role="region" aria-label="Memory owners">
    <div className="hrq-owner-strip" aria-hidden="true">{parts.map((bytes, index) => <span key={colors[index]} className={`hrq-owner-${colors[index]}`} style={{ flexGrow: bytes }} />)}</div>
    <dl>
      <div><dt><i className="hrq-owner-run" />Heavy runs · {runs.length} running</dt><dd>{gb(shown.runs)}</dd></div>
      <div><dt><i className="hrq-owner-crew" />Crew sessions · {totals.idle.count + totals.working.count} open</dt><dd>{gb(shown.crew)}</dd></div>
      <div className="hrq-memory-sub"><dt>Idle · {totals.idle.count}</dt><dd>{gb(shown.idle)}</dd></div>
      <div className="hrq-memory-sub"><dt>Working · {totals.working.count}</dt><dd>{gb(shown.working)}</dd></div>
      <div><dt><i className="hrq-owner-infinitary" />Infinitary</dt><dd>{gb(shown.infinitary)}</dd></div>
      <div><dt><i className="hrq-owner-apps" />Your apps and desktop</dt><dd>{gb(shown.apps)}</dd></div>
      <div><dt><i className="hrq-owner-system" />System</dt><dd>{gb(shown.system)}</dd></div>
      <div><dt><i className="hrq-owner-free" />Free</dt><dd>{gb(shown.free)}</dd></div>
    </dl>
    <Button size="sm" variant="secondary" onClick={() => void draft()}>Ask what can be freed</Button>
    {notice && <p role="status">{notice}</p>}
  </div>;
}
