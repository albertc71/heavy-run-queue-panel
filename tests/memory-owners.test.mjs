import assert from "node:assert/strict";
import test from "node:test";
import { displayedOwnerTotals, ownerTotals } from "../owner-totals.ts";
import { parseOwnerMemory, readOwnerScopes } from "../memory-owners.ts";
import { qty1 } from "../words.ts";

const MiB = 1024 * 1024;

// The memory breakdown subtracts each task's runs from its crew session.
test("memory owners exclude each task's runs and leave the rest in system", () => {
  const scopes = {
    crew: { "10a12b34": 2400 * MiB, "30c45d67": 3500 * MiB },
    infinitary: 800 * MiB,
    apps: 1400 * MiB,
  };
  const result = ownerTotals(scopes, { "10a12b34": "idle", "30c45d67": "working" }, { "10a12b34": 300 * MiB, "30c45d67": 400 * MiB }, 12000 * MiB, 32000 * MiB);
  assert.deepEqual(result, {
    runs: 700 * MiB,
    idle: { count: 1, bytes: 2100 * MiB },
    working: { count: 1, bytes: 3100 * MiB },
    infinitary: 800 * MiB,
    apps: 1400 * MiB,
    system: 3900 * MiB,
    free: 20000 * MiB,
  });
});

// The approved plan requires every displayed part to add to the used figure without double-counting runs.
test("property: owner totals reconcile for varied Linux-shaped readings", () => {
  let seed = 0x314309;
  const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  for (let i = 0; i < 5000; i++) {
    const idleRun = next() % 4000 * MiB, workingRun = next() % 4000 * MiB;
    const idleOwn = next() % 12000 * MiB, workingOwn = next() % 12000 * MiB;
    const infinitary = next() % 8000 * MiB, apps = next() % 12000 * MiB, system = next() % 16000 * MiB, free = next() % 32000 * MiB;
    const scopes = { crew: { "10a12b34": idleRun + idleOwn, "30c45d67": workingRun + workingOwn }, infinitary, apps };
    const used = idleRun + workingRun + idleOwn + workingOwn + infinitary + apps + system;
    const result = ownerTotals(scopes, { "10a12b34": "idle", "30c45d67": "working" }, { "10a12b34": idleRun, "30c45d67": workingRun }, used, used + free);
    assert.ok(result);
    assert.equal(result.idle.bytes, idleOwn);
    assert.equal(result.working.bytes, workingOwn);
    assert.equal(result.runs, idleRun + workingRun);
    assert.equal(result.runs + result.idle.bytes + result.working.bytes + result.infinitary + result.apps + result.system, used);
    assert.equal(result.system, system);
    assert.equal(result.free, free);
    const shown = displayedOwnerTotals(result);
    const barUsed = Math.round(Number(qty1(used / 2 ** 30)) * 10);
    const barTotal = Math.round(Number(qty1((used + free) / 2 ** 30)) * 10);
    assert.equal(shown.runs + shown.crew + shown.infinitary + shown.apps + shown.system, barUsed);
    assert.equal(shown.idle + shown.working, shown.crew);
    assert.equal(barUsed + shown.free, barTotal);
  }
});

// An unread run stays in its session, and a measured run cannot take more than that session.
test("property: run use is capped at its session and unknown activity is idle", () => {
  let seed = 0x71a202;
  const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  for (let i = 0; i < 1000; i++) {
    const bytes = next() % 10000 * MiB;
    const measured = next() % 20000 * MiB;
    const reported = i % 2 === 0;
    const result = ownerTotals({ crew: { "10a12b34": bytes }, infinitary: 0, apps: 0 }, {}, reported ? { "10a12b34": measured } : {}, bytes, bytes);
    assert.ok(result);
    const taken = reported ? Math.min(measured, bytes) : 0;
    assert.equal(result.runs, taken);
    assert.deepEqual(result.idle, { count: 1, bytes: bytes - taken });
  }
});

// The rounded owner rows must add up to the rounded RAM bar, including the crew sub-rows.
test("rounded owner rows reconcile without inventing memory", () => {
  const totals = { runs: 61 * MiB, idle: { count: 1, bytes: 30 * MiB }, working: { count: 1, bytes: 31 * MiB }, infinitary: 61 * MiB, apps: 61 * MiB, system: 61 * MiB, free: 719 * MiB };
  assert.deepEqual(displayedOwnerTotals(totals), { runs: 1, crew: 1, idle: 0, working: 1, infinitary: 1, apps: 0, system: 0, free: 7 });
});

// The approved plan names exactly anon, shmem and kernel as each scope's memory.
test("property: cgroup counters use the full three named values", () => {
  let seed = 0x31457a7;
  for (let i = 0; i < 5000; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const anon = seed;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const shmem = seed;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const kernel = seed;
    assert.equal(parseOwnerMemory(`anon ${anon}\nfile 987654\nshmem ${shmem}\nkernel ${kernel}\n`), anon + shmem + kernel);
  }
  assert.equal(parseOwnerMemory("anon 0\nshmem 0\nkernel 0\n"), 0);
  assert.throws(() => parseOwnerMemory("anon 1\nshmem 2\n"));
});

// Service managers may prefix Infinitary scope names.
test("prefixed Infinitary scopes are excluded from apps and desktop", async () => {
  const entry = (name) => ({ name, isDirectory: () => true });
  const directories = {
    "/user/infinitary.slice/infinitary-crew.slice": ["infinitary-task-10a12b34-a.scope", "infinitary-task-10a12b34-b.scope"],
    "/user/app.slice": ["app-infinitary-desktop.scope", "app-sample.scope"],
  };
  const stat = (anon, shmem, kernel) => `anon ${anon * MiB}\nshmem ${shmem * MiB}\nkernel ${kernel * MiB}\n`;
  const counters = {
    "/user/infinitary.slice/infinitary-crew.slice/infinitary-task-10a12b34-a.scope/memory.stat": stat(100, 20, 30),
    "/user/infinitary.slice/infinitary-crew.slice/infinitary-task-10a12b34-b.scope/memory.stat": stat(20, 5, 5),
    "/user/app.slice/app-infinitary-desktop.scope/memory.stat": stat(40, 10, 10),
    "/user/app.slice/memory.stat": stat(500, 100, 100),
    "/user/session.slice/memory.stat": stat(300, 20, 10),
  };
  const files = {
    async directories(path) { return (directories[path] ?? []).map(entry); },
    async read(path) { assert.ok(Object.hasOwn(counters, path)); return counters[path]; },
  };
  assert.deepEqual(await readOwnerScopes("/user", undefined, files), { crew: { "10a12b34": 180 * MiB }, crewCounts: { "10a12b34": 2 }, infinitary: 60 * MiB, apps: 970 * MiB });
});

// Closing the split aborts a cgroup traversal before it can open the next scope.
test("an aborted scope read does not continue to the next scope", async () => {
  const controller = new AbortController();
  let reads = 0;
  const entry = (name) => ({ name, isDirectory: () => true });
  const files = {
    async directories(path) {
      if (path === "/user") return [entry("infinitary-crew.slice")];
      if (path.endsWith("infinitary-crew.slice")) return [entry("infinitary-task-10a12b34-a.scope"), entry("infinitary-task-30c45d67-b.scope")];
      return [];
    },
    async read() {
      reads++;
      controller.abort();
      return "anon 1000\nshmem 200\nkernel 300\n";
    },
  };
  await assert.rejects(readOwnerScopes("/user", controller.signal, files));
  assert.equal(reads, 1);
});

test("missing activity and excess run use retain the split, but impossible system readings do not", () => {
  const scopes = { crew: { "10a12b34": 300 }, infinitary: 100, apps: 200 };
  assert.deepEqual(ownerTotals(scopes, {}, {}, 900, 1200)?.idle, { count: 1, bytes: 300 });
  assert.deepEqual(ownerTotals(scopes, {}, { "10a12b34": 100 }, 900, 1200)?.idle, { count: 1, bytes: 200 });
  assert.equal(ownerTotals({ ...scopes, crewCounts: { "10a12b34": 2 } }, {}, {}, 900, 1200)?.idle.count, 2);
  assert.equal(ownerTotals(scopes, { "10a12b34": "idle" }, { "10a12b34": 301 }, 900, 1200)?.runs, 300);
  assert.equal(ownerTotals(scopes, { "10a12b34": "idle" }, { "30c45d67": 100 }, 900, 1200)?.runs, 0);
  assert.equal(ownerTotals(scopes, { "10a12b34": "idle" }, {}, 500, 1200), null);
  assert.equal(ownerTotals(scopes, { "10a12b34": "idle" }, {}, 900, 800), null);
});
