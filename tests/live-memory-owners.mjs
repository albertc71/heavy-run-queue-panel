import assert from "node:assert/strict";
import fs from "node:fs";
import files, { readFile, readdir } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

let fileWrites = 0;
const blockedWrite = () => { fileWrites++; throw new Error("Unexpected filesystem write"); };
for (const name of ["writeFile", "appendFile", "mkdir", "rename", "rm", "unlink", "truncate"]) {
  files[name] = blockedWrite;
  fs[name] = blockedWrite;
  if (`${name}Sync` in fs) fs[`${name}Sync`] = blockedWrite;
}
const writing = (flags) => typeof flags === "string" ? /[wa+]/.test(flags) : typeof flags === "number" && !!(flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND));
const open = files.open;
files.open = (path, flags, ...rest) => writing(flags) ? blockedWrite() : open(path, flags, ...rest);
const openSync = fs.openSync;
fs.openSync = (path, flags, ...rest) => writing(flags) ? blockedWrite() : openSync(path, flags, ...rest);
const openCallback = fs.open;
fs.open = (path, flags, ...rest) => writing(flags) ? blockedWrite() : openCallback(path, flags, ...rest);
fs.createWriteStream = blockedWrite;
syncBuiltinESMExports();
const { actions, createMemoryOwnerActions } = await import("../server.ts");
const { parseOwnerMemory, readOwnerScopes } = await import("../memory-owners.ts");
const { ownerTotals } = await import("../owner-totals.ts");
const { LINE_KEY } = await import("../line.ts");

// The harness keeps store writes in memory so it can inspect them without persisting owner readings.
const saved = new Map();
let reads = 0;
const writes = [];
const context = {
  db: {
    get: async (key) => saved.get(key),
    set: async (key, value) => { const copy = structuredClone(value); writes.push({ key, value: copy }); saved.set(key, copy); },
    delete: async (key) => { writes.push({ key, value: undefined }); saved.delete(key); },
  },
  log() {},
};
const owners = createMemoryOwnerActions(async (path, signal) => {
  reads++;
  return readOwnerScopes(path, signal);
});
const request = { id: "rail-proof", surface: "rail" };
const beforeDisabled = reads;
assert.equal(await owners.memoryOwners(request, context), null);
const disabledReads = reads - beforeDisabled;
assert.equal(disabledReads, 0);
saved.set("display.rail", { showMemoryOwners: true });
const uid = process.getuid();
const root = `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service`;
const crewRoot = join(root, "infinitary.slice/infinitary-crew.slice");
const crewStat = join(crewRoot, "memory.stat");
async function taskIds(path, ids = new Set()) {
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const match = /^infinitary-task-([0-9a-f]{8})-.+\.scope$/.exec(entry.name);
    if (match) ids.add(match[1]);
    else await taskIds(join(path, entry.name), ids);
  }
  return ids;
}
const tasksBefore = await taskIds(crewRoot);
const crewBefore = parseOwnerMemory(await readFile(crewStat, "utf8"));
const started = performance.now();
const beforeOpen = reads;
const scopes = await owners.memoryOwners(request, context);
const elapsedMs = performance.now() - started;
const openReads = reads - beforeOpen;
const crewAfter = parseOwnerMemory(await readFile(crewStat, "utf8"));
const tasksAfter = await taskIds(crewRoot);
assert.ok(scopes && !("unavailable" in scopes), "Linux cgroup readings are unavailable");
const stableTasks = [...tasksBefore].filter((id) => tasksAfter.has(id));
assert.ok(stableTasks.length > 0, "No stable crew sessions were available to check");
assert.ok(stableTasks.every((id) => Object.hasOwn(scopes.crew, id)), "The reading missed a stable crew session");
assert.equal(openReads, 1);
owners.memoryOwnersClose(request.id);
assert.equal(writes.length, 0);
assert.equal(fileWrites, 0);

const line = await actions.read(null, context);
const usage = await actions.usage(null, context);
assert.ok(line && "runs" in line && usage?.runs, "The live queue or run readings are unavailable");
assert.deepEqual(writes.map(({ key }) => key), [LINE_KEY]);
assert.ok(isDeepStrictEqual(writes[0].value, line), "The saved queue differs from the returned reading");
const containsOwnerReading = (value) => value !== null && typeof value === "object"
  && (isDeepStrictEqual(value, scopes) || isDeepStrictEqual(value, scopes.crew) || Object.values(value).some(containsOwnerReading));
assert.ok(!containsOwnerReading(writes[0].value), "The queue contains an owner reading");
const afterQueueWrites = writes.length;
const afterQueueFileWrites = fileWrites;
const refreshedScopes = await owners.memoryOwners(request, context);
assert.ok(refreshedScopes && !("unavailable" in refreshedScopes), "The second owner reading is unavailable");
owners.memoryOwnersClose(request.id);
assert.equal(writes.length, afterQueueWrites);
assert.equal(fileWrites, afterQueueFileWrites);
const byTask = {};
for (const run of line.runs.filter((item) => item.state === "running")) {
  const bytes = run.id && usage.runs[run.id]?.memoryBytes;
  if (!Number.isSafeInteger(bytes) || bytes < 0) continue;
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
const namedCrew = total.runs + total.idle.bytes + total.working.bytes;
assert.ok(namedCrew <= Math.max(crewBefore, crewAfter), "Named crew exceeds both independent crew-slice readings");
assert.equal(writes.length, afterQueueWrites);
assert.equal(fileWrites, 0);
console.log(JSON.stringify({ disabledReads, openReads, storeWriteKeys: writes.map(({ key }) => key), writesAfterRefresh: writes.length - afterQueueWrites, fileWrites, elapsedMs: Math.round(elapsedMs * 10) / 10, crewTasks: Object.keys(scopes.crew).length, stableTasksChecked: stableTasks.length, independentCrewBound: "passed", note: "Crew activity is a stand-in; the installed host supplies the actual board." }, null, 2));
