import type { PanelProps, PanelTaskBoard } from "@infinitary/contracts";
import { useEffect, useMemo, useState } from "react";
import { scheduleAfter, type Run, type RunUsage } from "./line.ts";
import { displayedOwnerTotals, type OwnerScopes, ownerTotals } from "./owner-totals.ts";
import { type ComputerResources, type SurfaceName } from "./words.ts";

export type MemoryOwnerHost = Pick<PanelProps, "invoke" | "reads" | "point"> & {
  surface: SurfaceName;
  paceMs: number;
  available: boolean;
  paired?: boolean;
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
    let id: string | null = null;
    let cancelTimer: (() => void) | undefined;
    const stop = host.reads.subscribe("tasks.board", (next) => {
      if (live) setBoard(next);
    });
    const sample = async () => {
      const started = performance.now();
      try {
        const result = await host.invoke<OwnerScopes | { unavailable: string } | null>("memoryOwners", id);
        if (live) setScopes(result);
      } catch {
        if (live) setScopes(null);
      }
      if (live) cancelTimer = scheduleAfter(sample, Math.max(1, host.paceMs - (performance.now() - started)));
    };
    void host.invoke<string | null>("memoryOwnersOpen", { surface: host.surface, paceMs: Number.isFinite(host.paceMs) ? host.paceMs : null }).then((opened) => {
      id = opened;
      if (!live) {
        if (id) void host.invoke("memoryOwnersClose", id).catch(() => undefined);
      } else if (id) {
        void sample();
      } else {
        setScopes(null);
      }
    }).catch(() => { if (live) setScopes(null); });
    return () => {
      live = false;
      cancelTimer?.();
      stop();
      if (id) void host.invoke("memoryOwnersClose", id).catch(() => undefined);
    };
  }, [host.available, host.paired, host.invoke, host.reads, host.surface, host.paceMs]);

  const totals = useMemo(() => {
    if (!scopes || "unavailable" in scopes || !board || !computer || computer.memoryUsedBytes === null) return null;
    const activity: Record<string, "idle" | "working"> = {};
    const seen = new Set<string>();
    for (const task of board.tasks) {
      const id = task.id.slice(0, 8);
      if (seen.has(id) && Object.hasOwn(scopes.crew, id)) return null;
      seen.add(id);
      if (task.activity === "idle" || task.activity === "interrupted" || task.status === "done" || task.status === "dropped") activity[id] = "idle";
      else if (task.activity === "starting" || task.activity === "running") activity[id] = "working";
    }
    const runsByTask: Record<string, number> = {};
    for (const run of runs) {
      const bytes = run.id ? usage[run.id]?.memoryBytes : null;
      if (bytes == null) return null;
      const id = run.taskId.slice(0, 8);
      runsByTask[id] = (runsByTask[id] ?? 0) + bytes;
    }
    return ownerTotals(scopes, activity, runsByTask, computer.memoryUsedBytes, computer.memoryBytes);
  }, [scopes, board, computer, runs, usage]);

  if (host.paired) return <p className="hrq-memory-note">Memory owners are available only on this computer.</p>;
  if (!host.available) return <p className="hrq-memory-note">Memory owners are unavailable in this view.</p>;
  if (scopes && "unavailable" in scopes) return <p className="hrq-memory-note">{scopes.unavailable}</p>;
  if (scopes === null) return <p className="hrq-memory-note">Memory owner readings are unavailable.</p>;
  if (scopes === undefined || !board) return <p className="hrq-memory-note" role="status">Reading memory owners…</p>;
  if (!totals) return <p className="hrq-memory-note">Memory owners are unavailable because the readings could not be reconciled.</p>;

  const shown = displayedOwnerTotals(totals);
  const gb = (tenths: number) => `${(tenths / 10).toFixed(1)} GB`;
  async function draft() {
    const taken = await host.point.draft("Please do your read-only memory cleanup look on this computer and tell me what could be freed.").catch(() => false);
    setNotice(taken ? "Your message is ready to send." : "The message box did not take it. Try again.");
  }
  return <div className="hrq-memory-owners" role="region" aria-label="Memory owners">
    <dl>
      <div><dt>Heavy runs</dt><dd>{gb(shown.runs)}</dd></div>
      <div><dt>Crew sessions · {totals.idle.count + totals.working.count} open</dt><dd>{gb(shown.crew)}</dd></div>
      <div className="hrq-memory-sub"><dt>Idle · {totals.idle.count}</dt><dd>{gb(shown.idle)}</dd></div>
      <div className="hrq-memory-sub"><dt>Working · {totals.working.count}</dt><dd>{gb(shown.working)}</dd></div>
      <div><dt>Infinitary</dt><dd>{gb(shown.infinitary)}</dd></div>
      <div><dt>Your apps and desktop</dt><dd>{gb(shown.apps)}</dd></div>
      <div><dt>System</dt><dd>{gb(shown.system)}</dd></div>
      <div><dt>Free</dt><dd>{gb(shown.free)}</dd></div>
    </dl>
    <button type="button" onClick={() => void draft()}>Ask what can be freed</button>
    {notice && <p role="status">{notice}</p>}
  </div>;
}
