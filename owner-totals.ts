export type OwnerScopes = {
  crew: Record<string, number>;
  infinitary: number;
  apps: number;
};

export type OwnerTotals = {
  runs: number;
  idle: { count: number; bytes: number };
  working: { count: number; bytes: number };
  infinitary: number;
  apps: number;
  system: number;
  free: number;
};

type Activity = "idle" | "working";

// Allocate displayed tenths together so rounding cannot make the parts disagree with the bar.
function displayedParts(parts: number[], target: number): number[] {
  const exact = parts.map((bytes) => bytes / 2 ** 30 * 10);
  const ticks = exact.map(Math.floor);
  const order = exact.map((value, index) => ({ index, remainder: value - ticks[index] }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  const extra = target - ticks.reduce((sum, value) => sum + value, 0);
  for (let i = 0; i < extra; i++) ticks[order[i].index]++;
  return ticks;
}

export function displayedOwnerTotals(totals: OwnerTotals) {
  const crew = totals.idle.bytes + totals.working.bytes;
  const used = totals.runs + crew + totals.infinitary + totals.apps + totals.system;
  const tenths = (bytes: number) => Math.round(Number((bytes / 2 ** 30).toFixed(1)) * 10);
  const usedTicks = tenths(used);
  const [runs, crewTicks, infinitary, apps, system] = displayedParts([totals.runs, crew, totals.infinitary, totals.apps, totals.system], usedTicks);
  const [idle, working] = displayedParts([totals.idle.bytes, totals.working.bytes], crewTicks);
  return { runs, crew: crewTicks, idle, working, infinitary, apps, system, free: tenths(used + totals.free) - usedTicks };
}

export function ownerTotals(
  scopes: OwnerScopes,
  activity: Record<string, Activity>,
  runsByTask: Record<string, number>,
  used: number,
  total: number,
): OwnerTotals | null {
  const values = [used, total, scopes.infinitary, scopes.apps, ...Object.values(scopes.crew), ...Object.values(runsByTask)];
  if (values.some((value) => !Number.isSafeInteger(value) || value < 0) || used > total) return null;
  if (Object.entries(runsByTask).some(([id, bytes]) => bytes > 0 && !Object.hasOwn(scopes.crew, id))) return null;
  const runs = Object.values(runsByTask).reduce((sum, bytes) => sum + bytes, 0);
  const idle = { count: 0, bytes: 0 };
  const working = { count: 0, bytes: 0 };
  for (const [id, bytes] of Object.entries(scopes.crew)) {
    const group = activity[id] === "idle" ? idle : activity[id] === "working" ? working : null;
    const runBytes = runsByTask[id] ?? 0;
    if (!group || runBytes > bytes) return null;
    group.count++;
    group.bytes += bytes - runBytes;
  }
  const accounted = runs + idle.bytes + working.bytes + scopes.infinitary + scopes.apps;
  if (!Number.isSafeInteger(accounted) || accounted > used) return null;
  return { runs, idle, working, infinitary: scopes.infinitary, apps: scopes.apps, system: used - accounted, free: total - used };
}
