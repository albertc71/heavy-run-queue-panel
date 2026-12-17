import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  asHeldIdentities,
  computeGroupUsage,
  createUsageSampler,
  parseLinuxProc,
  trimTrendHistory,
} from "../proc-usage.ts";
import { buildTrendShapes, computeRunningTotals, homeComputerResources } from "../words.ts";

const GB = 2 ** 30;

// Bounded check for Rule 2: Running-only totals across every combination up to 4 runs and 5 states (5^4 = 625 cases).
test("bounded check: running-only total sums live runs, withholds on any missing metric, and ignores waiting/ended", () => {
  const joined = 1_700_000_000_000;
  const states = ["live-ok", "live-no-cpu", "live-no-ram", "ended-ok", "waiting-ok"];
  let cases = [[]];
  for (let len = 0; len <= 4; len++) {
    for (const combo of cases) {
      const runs = [];
      const usage = {};
      let expectedCpu = 0;
      let expectedRam = 0;
      let expectedCpuAsked = 0;
      let expectedRamAsked = 0;
      let cpuMissing = false;
      let ramMissing = false;

      combo.forEach((kind, idx) => {
        const id = `run-${idx}`;
        const cpuAsked = idx + 1;
        const ramAsked = (idx + 2) * GB;
        const cpuUse = (idx + 1) * 0.75;
        const ramUse = (idx + 1) * 0.5 * GB;
        const isWaiting = kind === "waiting-ok";
        const isEnded = kind === "ended-ok";
        runs.push({
          id,
          taskId: `T-${idx % 2}`,
          state: isWaiting ? "waiting" : "running",
          joined,
          ...(isWaiting ? {} : { admitted: joined + 1000 }),
          ...(isEnded ? { exitedAt: joined + 5000 } : {}),
          demand: { cpu: cpuAsked, memoryBytes: ramAsked },
        });
        usage[id] = {
          cpu: kind === "live-no-cpu" ? null : cpuUse,
          memoryBytes: kind === "live-no-ram" ? null : ramUse,
          at: joined + 6000,
        };
        if (!isWaiting && !isEnded) {
          expectedCpuAsked += cpuAsked;
          expectedRamAsked += ramAsked;
          if (kind === "live-no-cpu") cpuMissing = true;
          else expectedCpu += cpuUse;
          if (kind === "live-no-ram") ramMissing = true;
          else expectedRam += ramUse;
        }
      });

      const actual = computeRunningTotals(runs, usage);
      assert.equal(actual.cpuAsked, expectedCpuAsked);
      assert.equal(actual.memoryAskedBytes, expectedRamAsked);
      assert.equal(actual.cpuUsed, cpuMissing ? null : Math.round(expectedCpu * 100) / 100);
      assert.equal(actual.memoryUsedBytes, ramMissing ? null : expectedRam);
    }
    cases = cases.flatMap((c) => states.map((s) => [...c, s]));
  }
});

// Bounded check for Rule 1: Process attribution & privacy across leader match, reused PID, zombies, and partial reads.
test("bounded check: attribution enforces group and birth match, never exposes identities or invents zeros", () => {
  const holds = [
    { id: "h1", taskId: "TASK-A", pid: 100, started: "linux:500" },
    { id: "h2", taskId: "TASK-A", pid: 200, started: "linux:600" },
  ];
  const leaderCases = [
    { pid: 100, group: 100, started: "linux:500", cpuMs: 300, residentBytes: 1000, exited: false, valid: true },
    { pid: 100, group: 100, started: "linux:999", cpuMs: 300, residentBytes: 1000, exited: false, valid: false },
    { pid: 100, group: 888, started: "linux:500", cpuMs: 300, residentBytes: 1000, exited: false, valid: false },
    { pid: 100, group: 100, started: "linux:500", cpuMs: 300, residentBytes: 1000, exited: true, valid: true },
    null, // leader reaped
  ];
  const childCases = [
    { pid: 101, group: 100, started: "linux:550", bornTick: 550, bornMs: 5500, cpuMs: 400, residentBytes: 2000, exited: false },
    { pid: 101, group: 100, started: "linux:550", bornTick: 550, bornMs: 5500, cpuMs: undefined, residentBytes: 2000, exited: false },
    { pid: 101, group: 100, started: "linux:550", bornTick: 550, bornMs: 5500, cpuMs: 400, residentBytes: undefined, exited: false },
    { pid: 101, group: 100, started: "linux:200", bornTick: 200, bornMs: 2000, cpuMs: 400, residentBytes: 2000, exited: false },
    { pid: 101, group: 100, started: "linux:550", bornTick: 550, bornMs: 5500, cpuMs: 400, residentBytes: 2000, exited: true },
  ];

  let checked = 0;
  for (const leader of leaderCases) {
    for (const child of childCases) {
      checked++;
      const prevRows = [
        ...(leader ? [{ pid: leader.pid, parent: 1, group: leader.group, started: leader.started, cpuMs: 100, residentBytes: 1000 }] : []),
        { pid: child.pid, parent: 100, group: child.group, started: child.started, bornTick: child.bornTick, bornMs: child.bornMs, cpuMs: 100, residentBytes: 1500 },
        { pid: 200, parent: 1, group: 200, started: "linux:600", cpuMs: 50, residentBytes: 5000 },
      ];
      const currRows = [
        ...(leader ? [{ pid: leader.pid, parent: 1, group: leader.group, started: leader.started, cpuMs: leader.cpuMs, residentBytes: leader.residentBytes, exited: leader.exited }] : []),
        { pid: child.pid, parent: 100, group: child.group, started: child.started, bornTick: child.bornTick, bornMs: child.bornMs, cpuMs: child.cpuMs, residentBytes: child.residentBytes, exited: child.exited },
        { pid: 200, parent: 1, group: 200, started: "linux:600", cpuMs: 550, residentBytes: 7000 },
      ];
      const res = computeGroupUsage({
        holds,
        prevPass: { rows: prevRows, began: 1000, ended: 1000, beganWall: 10000, uptimeSec: 10 },
        pass: { rows: currRows, began: 3000, ended: 3000, beganWall: 12000, uptimeSec: 12 },
        at: 12000,
      });

      // Second run under same task is always isolated and unaffected by h1.
      assert.deepEqual(res.h2, { cpu: 0.25, memoryBytes: 7000, at: 12000 });

      const hasLivingLeader = !!leader && leader.valid && !leader.exited;
      const hasLivingChild = !child.exited && (leader ? leader.valid : child.bornTick >= 500);
      if (!hasLivingLeader && !hasLivingChild) {
        assert.deepEqual(res.h1, { cpu: null, memoryBytes: null, at: 12000 });
      } else {
        const expectedMem = (hasLivingLeader ? 1000 : 0) + (hasLivingChild ? (child.residentBytes ?? NaN) : 0);
        assert.equal(res.h1.memoryBytes, Number.isNaN(expectedMem) ? null : expectedMem);
        if (hasLivingChild && child.cpuMs === undefined) assert.equal(res.h1.cpu, null);
        else assert.equal(res.h1.cpu, (hasLivingLeader ? 0.1 : 0) + (hasLivingChild ? 0.15 : 0));
      }
    }
  }
  assert.equal(checked, 25);
});

// Property test for Rule 4: 20-second trend window pruning and gap breaking (fixed seed, 1,000 cases).
test("property check: trend history retains 20s and breaks SVG paths at gaps and missing readings", () => {
  let seed = 424242;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;

  for (let c = 0; c < 1000; c++) {
    const nowAt = 100_000;
    const count = 1 + Math.floor(rand() * 20);
    const points = [];
    let t = nowAt - 32_000;
    for (let i = 0; i < count; i++) {
      t += 1000 + Math.floor(rand() * 6000);
      if (t > nowAt + 2000) break;
      const missingCpu = rand() < 0.25;
      const missingRam = rand() < 0.25;
      points.push({
        at: t,
        cpu: missingCpu ? null : Math.round(rand() * 80) / 10,
        memoryBytes: missingRam ? null : Math.round(rand() * 8 * GB),
      });
    }
    const trimmed = trimTrendHistory(points, nowAt);
    assert.ok(trimmed.every((p) => p.at <= nowAt && nowAt - p.at <= 20_000));

    const { path } = buildTrendShapes(trimmed, "cpu", 4, nowAt);
    const validRuns = trimmed.filter((p) => p.cpu !== null);
    // Count how many contiguous segments (gaps > 4500ms or null entries split segments).
    let expectedMoves = 0;
    let prevValidAt = null;
    for (const p of trimmed) {
      if (p.cpu === null) {
        prevValidAt = null;
        continue;
      }
      if (prevValidAt === null || p.at - prevValidAt > 4500) expectedMoves++;
      prevValidAt = p.at;
    }
    const actualMoves = (path.match(/M/g) ?? []).length;
    assert.equal(actualMoves, expectedMoves, `case ${c}: valid=${validRuns.length}`);
  }
});

test("coalescing, idle skip, unsupported platform, and privacy checks", async () => {
  let procCalls = 0;
  let holds = [{ id: "h1", taskId: "A", pid: 100, started: "linux:10" }];
  let clock = 10_000;

  const sampler = createUsageSampler({
    platform: () => "linux",
    now: () => clock,
    readHolds: async () => holds,
    readProcPass: async () => {
      procCalls++;
      return {
        began: clock,
        ended: clock,
        beganWall: clock,
        rows: [{ pid: 100, parent: 1, group: 100, started: "linux:10", cpuMs: procCalls * 200, residentBytes: 512 * 1024 * 1024 }],
      };
    },
  });

  // Concurrent calls coalesce into one pass.
  const [a, b] = await Promise.all([sampler.sample(), sampler.sample()]);
  assert.equal(procCalls, 1);
  assert.equal(a.runs.h1.cpu, null);
  assert.equal(a.runs.h1.memoryBytes, 512 * 1024 * 1024);
  assert.deepEqual(a, b);

  // Within 1.5s returns cached without scanning /proc.
  clock += 500;
  await sampler.sample();
  assert.equal(procCalls, 1);

  // Next 2s sample computes CPU delta and keeps no raw PID or birth stamp.
  clock += 2000;
  const second = await sampler.sample();
  assert.equal(procCalls, 2);
  assert.equal(second.runs.h1.cpu, 0.08); // 200ms over 2500ms
  const serialized = JSON.stringify(second);
  assert.equal(serialized.includes("linux:10"), false);
  assert.equal(serialized.includes("pid"), false);

  // Idle (no running holds) skips /proc completely.
  holds = [];
  clock += 2000;
  const idle = await sampler.sample();
  assert.equal(procCalls, 2);
  assert.deepEqual(idle.runs, {});

  // Unsupported platform returns supported: false without calling readProcPass.
  const nonLinux = createUsageSampler({
    platform: () => "darwin",
    now: () => clock,
    readHolds: async () => [{ id: "h1", taskId: "A", pid: 100, started: "10" }],
    readProcPass: async () => {
      throw new Error("should not scan /proc on non-linux");
    },
  });
  const macRes = await nonLinux.sample();
  assert.equal(macRes.supported, false);
  assert.deepEqual(macRes.runs, {});
});

test("homeComputerResources extracts live busy CPUs and memoryUsedBytes without inventing zeros", () => {
  const full = homeComputerResources({
    computers: [{
      computerId: null,
      label: "this computer",
      reading: {
        status: "fresh",
        ageMs: 400,
        memoryUsedBytes: 12 * GB,
        observation: {
          status: "sampled",
          epoch: "e1",
          sequence: 1,
          sampleMs: 1000,
          cpu: { logicalCpus: 16, idleFraction: 0.75 },
          memory: { totalBytes: 32 * GB },
        },
      },
    }],
  });
  assert.deepEqual(full, { cpu: 16, memoryBytes: 32 * GB, cpuUsed: 4, memoryUsedBytes: 12 * GB });

  const missingRam = homeComputerResources({
    computers: [{
      computerId: null,
      label: "this computer",
      reading: {
        status: "fresh",
        ageMs: 400,
        observation: {
          status: "sampled",
          epoch: "e1",
          sequence: 1,
          sampleMs: 1000,
          cpu: { logicalCpus: 8, idleFraction: 0.5 },
          memory: { totalBytes: 16 * GB },
        },
      },
    }],
  });
  assert.deepEqual(missingRam, { cpu: 8, memoryBytes: 16 * GB, cpuUsed: 4, memoryUsedBytes: null });
});

test("asHeldIdentities extracts only valid running holds and drops waiting or malformed entries", () => {
  assert.equal(asHeldIdentities("bad"), null);
  assert.deepEqual(
    asHeldIdentities([
      { id: "r1", taskId: "T-1", state: "running", pid: 42, started: "linux:100", launch: { pid: 43, started: "linux:105" } },
      { id: "r1", taskId: "T-1", state: "running", pid: 44, started: "linux:110" }, // duplicate id
      { id: "w1", taskId: "T-2", state: "waiting", pid: 45, started: "linux:120" },
      { id: "bad", taskId: "T-3", state: "running", pid: -1, started: "linux:130" },
      { id: "bad2", taskId: "T-4", state: "running", pid: 46, started: "" },
    ]),
    [{ id: "r1", taskId: "T-1", pid: 42, started: "linux:100", launch: { pid: 43, started: "linux:105" } }],
  );
});

test("isolated real Linux child workload produces live resident memory and CPU via server.ts", async (t) => {
  if (process.platform !== "linux") return;

  const dataDir = mkdtempSync(join(tmpdir(), "hrq-live-"));
  mkdirSync(join(dataDir, "load"), { recursive: true });
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));

  // Spawn an isolated process in its own process group that allocates ~16 MiB and spins briefly.
  const child = spawn(
    process.execPath,
    ["-e", "const b = Buffer.alloc(16 * 1024 * 1024, 1); setInterval(() => { const t = Date.now(); while (Date.now() - t < 40) {} }, 50);"],
    { detached: true, stdio: "ignore" },
  );
  t.after(() => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {}
  });

  // Read the real birth stamp from /proc/<pid>/stat just as Infinitary's hold writer does.
  await new Promise((r) => setTimeout(r, 80));
  const stat = readFileSync(`/proc/${child.pid}/stat`, "utf8");
  const parsed = parseLinuxProc(child.pid, stat, undefined, undefined, undefined, undefined);
  assert.ok(parsed?.started, "child process stat must parse");

  const runId = "11111111-1111-4111-8111-111111111111";
  writeFileSync(
    join(dataDir, "load", "holds.json"),
    JSON.stringify([
      {
        id: runId,
        taskId: "REAL-1",
        demand: { cpu: 1, memoryBytes: 64 * 1024 * 1024 },
        pid: child.pid,
        started: parsed.started,
        state: "running",
        joined: Date.now() - 1000,
        admitted: Date.now() - 500,
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        taskId: "REAL-2",
        demand: { cpu: 2, memoryBytes: 128 * 1024 * 1024 },
        pid: 999999,
        started: "linux:1",
        state: "waiting",
        joined: Date.now() - 200,
      },
    ]),
  );

  const prevData = process.env.INFINITARY_DATA;
  process.env.INFINITARY_DATA = dataDir;
  let server;
  try {
    server = await import(`../server.ts?live=${Date.now()}`);
  } finally {
    if (prevData === undefined) delete process.env.INFINITARY_DATA;
    else process.env.INFINITARY_DATA = prevData;
  }

  const first = await server.actions.usage();
  assert.equal(first.supported, true);
  assert.ok(first.runs[runId], "running hold must appear");
  assert.equal(first.runs[runId].cpu, null, "first sample has no CPU delta yet");
  assert.ok((first.runs[runId].memoryBytes ?? 0) >= 16 * 1024 * 1024, `expected >= 16 MiB RSS, got ${first.runs[runId].memoryBytes}`);
  assert.equal(first.runs["22222222-2222-4222-8222-222222222222"], undefined, "waiting run must not be measured");

  // Wait past the 1.5s coalesce gap so the second sample measures a real CPU delta.
  await new Promise((r) => setTimeout(r, 1650));
  const second = await server.actions.usage();
  assert.ok(second.runs[runId].cpu !== null && second.runs[runId].cpu > 0, `expected positive CPU delta, got ${second.runs[runId].cpu}`);
  assert.ok((second.history[runId]?.length ?? 0) === 2);
});
