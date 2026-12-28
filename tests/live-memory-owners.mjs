import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { actions, createMemoryOwnerActions } from "../server.ts";
import { readOwnerScopes } from "../memory-owners.ts";
import { ownerTotals } from "../owner-totals.ts";

// This manual harness runs the panel server against local cgroups without storing the readings.
const saved = new Map();
let reads = 0;
const context = {
  db: {
    get: async (key) => saved.get(key),
    set: async (key, value) => saved.set(key, value),
    delete: async (key) => saved.delete(key),
  },
  log() {},
};
const owners = createMemoryOwnerActions(async (path, signal) => {
  reads++;
  return readOwnerScopes(path, signal);
});
assert.equal(await owners.memoryOwnersOpen({ surface: "rail", paceMs: 5000 }, context), null);
assert.equal(reads, 0);
saved.set("display.rail", { showMemoryOwners: true });
const id = await owners.memoryOwnersOpen({ surface: "rail", paceMs: 5000 }, context);
assert.ok(id);
const started = performance.now();
const scopes = await owners.memoryOwners(id, context);
const elapsedMs = performance.now() - started;
assert.ok(scopes && !("unavailable" in scopes), "Linux cgroup readings are unavailable");
assert.equal(reads, 1);
owners.memoryOwnersClose(id);
assert.equal(await owners.memoryOwners(id, context), null);
assert.equal(reads, 1);
saved.set("display.rail", { showMemoryOwners: false });
assert.equal(await owners.memoryOwnersOpen({ surface: "rail", paceMs: 5000 }, context), null);
assert.equal(reads, 1);

const line = await actions.read(null, context);
const usage = await actions.usage(null, context);
assert.ok(line && "runs" in line && usage?.runs, "The live queue or run readings are unavailable");
const byTask = {};
for (const run of line.runs.filter((item) => item.state === "running")) {
  const bytes = run.id && usage.runs[run.id]?.memoryBytes;
  assert.ok(Number.isSafeInteger(bytes) && bytes >= 0, "A running run has no memory reading");
  const id = run.taskId.slice(0, 8);
  byTask[id] = (byTask[id] ?? 0) + bytes;
}
const info = Object.fromEntries((await readFile("/proc/meminfo", "utf8")).split("\n").map((line) => {
  const match = /^(\w+):\s+(\d+)\s+kB$/.exec(line);
  return match ? [match[1], Number(match[2]) * 1024] : ["", 0];
}));
assert.ok(info.MemTotal && Number.isSafeInteger(info.MemAvailable));
const used = info.MemTotal - info.MemAvailable;
// The real host supplies activity through its board; this harness checks arithmetic with stand-in activity only.
const activity = Object.fromEntries(Object.keys(scopes.crew).map((id) => [id, "idle"]));
const total = ownerTotals(scopes, activity, byTask, used, info.MemTotal);
assert.ok(total, "The live cgroup and run readings could not be reconciled");
assert.ok(total.runs + total.idle.bytes + total.working.bytes + total.infinitary + total.apps + total.system === used, "Owner totals do not add up to used memory");
assert.ok(total.free + used === info.MemTotal, "Used and free do not add up to total memory");
console.log(JSON.stringify({
  disabledReads: 0,
  openReads: reads,
  closedReads: 0,
  elapsedMs: Math.round(elapsedMs * 10) / 10,
  partsReconcile: true,
  usedAndFreeReconcile: true,
  crewScopes: Object.keys(scopes.crew).length,
  note: "Crew activity is a stand-in; the installed host supplies the actual board.",
}, null, 2));
