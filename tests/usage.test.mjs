import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseLiveUsage } from "../line.ts";
import { asHeldIdentities, computeGroupUsage, createUsageSampler, readLinuxProcPass, trimTrendHistory } from "../proc-usage.ts";
import { buildTrendShapes, computeRunningTotals, homeComputerResources } from "../words.ts";
import { cleanUp } from "./clean-up.mjs";
import { LINUX_ONLY, getconf, ownStat } from "./proc-fixtures.mjs";

// Asked for: each running run's real CPU and memory beside what it asked for, in the queue panel, counting every
// program the run started and no other, never inventing zeros, leaving gaps instead of invented history, and keeping
// 20 seconds.

const GB = 2 ** 30;
// Bounded check: running-only totals across every combination up to 4 runs and 5 states (781 cases).
test("bounded check: running-only total sums live runs, withholds on any missing metric, and ignores waiting/ended", () => {
  const joined = 1_700_000_000_000;
  const states = ["live-ok", "live-no-cpu", "live-no-ram", "ended-ok", "waiting-ok"];
  let cases = [[]];
  let checked = 0;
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
          windowMs: kind === "live-no-cpu" ? null : 2000,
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
      checked++;
    }
    cases = cases.flatMap((c) => states.map((s) => [...c, s]));
  }
  assert.equal(checked, 781);
});

/*
 * Bounded check of attribution within a hold's group. The rule, from the plan: a run's reading counts its group only
 * while that group is verifiably the hold's: its leader is seen with the saved birth stamp, or, after the leader has
 * gone, a member the previous pass verified is still in it. A reused leader number or a leader in another group ends
 * the run's readings. Memory counts living processes; one that exited holds none, but the CPU it used since the last
 * pass is still the run's, and a run with no living process has no reading. A leader that is gone took its last CPU with
 * it, so the run has no CPU reading then, unless the last pass found the leader exited already. CPU counts only time
 * spent in the group, so a process the last pass saw in another group withholds it, however young that process is. Each
 * process's CPU is its counters' change over the time between the two scans' readings of it, which a scan takes at
 * different moments; one born since the last scan read the time since boot counts from that scan's start, when its
 * counters were zero.
 *
 * Every combination of the leader in two consecutive passes (5 x 5) and one child (7) is checked: 175 cases,
 * each beside a second run of the same task whose reading must not change.
 */
const LEADERS = ["match", "reused", "other-group", "zombie", "absent"];
const CHILDREN = ["steady", "no-cpu", "no-ram", "born-between", "joined-old", "joined-young", "exited"];
// Each pass's start on the scan's clock and the time since boot it read, in ms, and when each reading was made.
const PREV = { began: 0, bootAt: 10_000 };
const CURR = { began: 2_000, bootAt: 12_000 };
const READ_AT = { prev: 50_000, curr: 52_000 };
// When each scan read each process: the leader early in both scans, the child late in the first and early in the
// second, so the leader's counters are 2 s apart and the child's 1 s.
const SEEN = { leader: { prev: 100, curr: 2_100 }, child: { prev: 1_200, curr: 2_200 }, other: { prev: 600, curr: 2_600 } };

function leaderRow(state, pass) {
  const base = { pid: 100, group: 100, started: "linux:500", seenAt: SEEN.leader[pass], cpuMs: pass === "prev" ? 100 : 300, residentBytes: 1000 };
  if (state === "match") return base;
  if (state === "reused") return { ...base, started: "linux:999" };
  if (state === "other-group") return { ...base, group: 888 };
  if (state === "zombie") return { ...base, exited: true };
  return null;
}

const young = { started: "linux:1005", bornMs: PREV.bootAt + 50 };

function childRow(state, pass) {
  const base = { pid: 101, group: 100, started: "linux:550", seenAt: SEEN.child[pass], bornMs: 5_500 };
  if (pass === "prev") {
    if (state === "born-between") return null;
    if (state === "joined-old") return { ...base, group: 999, cpuMs: 100, residentBytes: 1500 };
    // Born 50 ms after the last pass read the time since boot, and seen by that pass in another group.
    if (state === "joined-young") return { ...base, ...young, group: 999, cpuMs: 100, residentBytes: 1500 };
    return { ...base, cpuMs: 100, residentBytes: 1500 };
  }
  if (state === "joined-young") return { ...base, ...young, cpuMs: 400, residentBytes: 2000 };
  // The leader started it, so it was in the run from birth.
  if (state === "born-between") return { ...base, parent: 100, started: "linux:1150", bornMs: PREV.bootAt + 500, cpuMs: 400, residentBytes: 2000 };
  if (state === "no-cpu") return { ...base, residentBytes: 2000 };
  if (state === "no-ram") return { ...base, cpuMs: 400 };
  if (state === "exited") return { ...base, cpuMs: 400, residentBytes: 2000, exited: true };
  return { ...base, cpuMs: 400, residentBytes: 2000 };
}

const otherRun = (pass) => ({ pid: 200, group: 200, started: "linux:600", seenAt: SEEN.other[pass], cpuMs: pass === "prev" ? 50 : 550, residentBytes: 7000 });

function rows(leader, child, pass) {
  return [leaderRow(leader, pass), childRow(child, pass), otherRun(pass)].filter(Boolean);
}

// The expected reading, worked out from the rule above for this combination.
function expectedFirstRun(leader1, leader2, child) {
  const none = { cpu: null, windowMs: null, memoryBytes: null, at: READ_AT.curr };
  const broken = (state) => state === "reused" || state === "other-group";
  const seen = (state) => state === "match" || state === "zombie";
  if (broken(leader1) || broken(leader2)) return none;
  const joined = child === "joined-old" || child === "joined-young";
  const childLivedInFirst = child !== "born-between" && !joined;
  const childLivesNow = child !== "exited";
  const verified = seen(leader2) || (seen(leader1) && childLivedInFirst && childLivesNow);
  if (!verified) return none;

  if (leader2 !== "match" && !childLivesNow) return none;
  const members = [];
  if (seen(leader2)) {
    // The leader's CPU counts only if the last pass saw it in this group under the same stamp.
    members.push({ ram: leader2 === "match" ? 1000 : 0, cpuMs: seen(leader1) ? 200 : null, spanMs: SEEN.leader.curr - SEEN.leader.prev });
  }
  const ram = child === "no-ram" ? null : childLivesNow ? 2000 : 0;
  const cpuMs = child === "no-cpu" || joined ? null : child === "born-between" ? 400 : 300;
  members.push({ ram, cpuMs, spanMs: SEEN.child.curr - (child === "born-between" ? PREV.began : SEEN.child.prev) });
  const memoryBytes = members.some((m) => m.ram === null) ? null : members.reduce((sum, m) => sum + m.ram, 0);
  const leaderCpuLost = leader1 === "match" && leader2 === "absent";
  if (leaderCpuLost || members.some((m) => m.cpuMs === null)) return { cpu: null, windowMs: null, memoryBytes, at: READ_AT.curr };
  // Processors in use, to the hundredth, over the longest of the members' spans.
  const cpu = Math.round(members.reduce((sum, m) => sum + m.cpuMs / m.spanMs, 0) * 100) / 100;
  return { cpu, windowMs: Math.max(...members.map((m) => m.spanMs)), memoryBytes, at: READ_AT.curr };
}

test("bounded check: a run counts its group only while that is verified, and never invents a reading", () => {
  const holds = [
    { id: "h1", pid: 100, started: "linux:500" },
    { id: "h2", pid: 200, started: "linux:600" },
  ];
  let checked = 0;
  for (const leader1 of LEADERS) {
    for (const leader2 of LEADERS) {
      for (const child of CHILDREN) {
        const trust = new Map();
        const prevPass = { ...PREV, rows: rows(leader1, child, "prev") };
        computeGroupUsage({ holds, pass: prevPass, prevPass: null, at: READ_AT.prev, trust });
        const res = computeGroupUsage({
          holds,
          pass: { ...CURR, rows: rows(leader2, child, "curr") },
          prevPass,
          at: READ_AT.curr,
          trust,
        });
        const label = `leader ${leader1} then ${leader2}, child ${child}`;
        assert.deepEqual(res.h1, expectedFirstRun(leader1, leader2, child), label);
        assert.deepEqual(res.h2, { cpu: 0.25, windowMs: 2000, memoryBytes: 7000, at: READ_AT.curr }, label);
        checked++;
      }
    }
  }
  assert.equal(checked, 175);
});

/*
 * A /proc built from this test process's own stat line, renumbered into one process group with each process's own
 * resident pages and CPU ticks, so every field the scan reads keeps the format Linux writes. Each process's statm
 * describes the process that took its number after the scan read stat, as when a process exits and its number is
 * reused at once. The scan's clock starts at startAt, reading /proc/uptime moves it by uptimeMs and each other read
 * moves it by readMs, except that a process given seenAt is read on a later turn, at that moment. /proc/uptime gives
 * uptimeSec as the time since boot when given, and this system's own otherwise. reads counts the process reads and
 * lists the listings.
 */
function recordedProc(processes, { readMs = 0, startAt = 0, uptimeMs = 0, uptimeSec } = {}) {
  const { name, fields } = ownStat();
  const ownUptime = readFileSync("/proc/uptime", "utf8");
  const uptime = uptimeSec === undefined ? ownUptime : `${uptimeSec.toFixed(2)} ${ownUptime.split(" ")[1]}`;
  let time = startAt;
  let reads = 0;
  let lists = 0;
  const source = {
    list: async () => {
      lists++;
      return [...processes.map((p) => String(p.pid)), "self", "uptime", "meminfo"];
    },
    read: async (path) => {
      if (path === "/proc/uptime") {
        time += uptimeMs;
        return uptime;
      }
      reads++;
      const [, pid, file] = /^\/proc\/(\d+)\/(stat|statm)$/.exec(path);
      const proc = processes.find((p) => String(p.pid) === pid);
      if (proc?.seenAt === undefined) time += readMs;
      else {
        await new Promise((resolve) => setImmediate(resolve));
        time = proc.seenAt;
      }
      const failure = proc?.fails?.[file];
      if (!proc || failure === "ENOENT") throw Object.assign(new Error(`${path} is gone`), { code: "ENOENT" });
      if (failure === "EACCES") throw Object.assign(new Error(`${path} is not readable`), { code: "EACCES" });
      if (file === "statm") return "90000 77777 1000 100 0 5000 0\n";
      if (failure === "garbled") return `${proc.pid} ${name.slice(0, 4)}`;
      // Fields are numbered from 1 as in proc(5); fields from 3 on follow the name.
      const own = [...fields];
      own[4 - 3] = String(proc.parent ?? 1);
      own[5 - 3] = String(proc.group);
      own[10 - 3] = String(proc.faults ?? 0);
      own[11 - 3] = String(proc.collectedFaults ?? 0);
      own[14 - 3] = String(proc.ticks ?? 0);
      own[15 - 3] = "0";
      own[16 - 3] = String(proc.collectedTicks ?? 0);
      own[17 - 3] = "0";
      own[22 - 3] = String(proc.start);
      own[24 - 3] = String(proc.pages);
      return `${proc.pid} ${name} ${own.join(" ")}\n`;
    },
    clock: () => time,
  };
  return { source, reads: () => reads, lists: () => lists };
}

test("a scan that cannot read a listed process, or takes over 1.5 s, withholds the reading instead of a partial sum", { skip: LINUX_ONLY }, async () => {
  const PAGE_SIZE = getconf("PAGESIZE");
  const holds = [{ id: "h1", pid: 100, started: "linux:500" }];
  const leader = { pid: 100, group: 100, start: 500, pages: 1200 };
  const member = { pid: 101, group: 100, start: 550, pages: 3400 };
  const memoryOf = async (proc) => {
    const pass = await readLinuxProcPass(proc.source);
    return computeGroupUsage({ holds, pass, prevPass: null, at: 50_000, trust: new Map() }).h1.memoryBytes;
  };

  // Each outcome of reading the member, at two reads of 700 ms (1.4 s, within the deadline) and of 800 ms (1.6 s).
  const outcomes = {
    // Memory is each process's own resident pages from the stat record the scan read.
    whole: { member, quick: (1200 + 3400) * PAGE_SIZE },
    // A process that exits during the scan is not this run's any more.
    vanished: { member: { ...member, fails: { stat: "ENOENT" } }, quick: 1200 * PAGE_SIZE },
    // One the scan cannot read, or cannot make sense of, may belong to the group.
    unreadable: { member: { ...member, fails: { stat: "EACCES" } }, quick: null },
    garbled: { member: { ...member, fails: { stat: "garbled" } }, quick: null },
  };
  for (const [name, outcome] of Object.entries(outcomes)) {
    assert.equal(await memoryOf(recordedProc([leader, outcome.member], { readMs: 700 })), outcome.quick, `${name}, quick`);
    assert.equal(await memoryOf(recordedProc([leader, outcome.member], { readMs: 800 })), null, `${name}, slow`);
  }

  // Once the deadline has passed the scan issues no further reads: the third process is never read.
  const slow = recordedProc([leader, member, { pid: 102, group: 100, start: 560, pages: 10 }], { readMs: 800 });
  assert.equal(await memoryOf(slow), null);
  assert.equal(slow.reads(), 2);
  // A scan already past its deadline before listing processes lists and reads none.
  const lateStart = recordedProc([leader, member], { uptimeMs: 1_600 });
  assert.equal(await memoryOf(lateStart), null);
  assert.deepEqual({ lists: lateStart.lists(), reads: lateStart.reads() }, { lists: 0, reads: 0 });
});

// Asked for: processors in use, one busy processor reading as 1. A scan reads processes one after another, so the
// time between its two readings of one process is not the time between the two scans' ends.
test("CPU is each process's counter change over the time between its own two readings, however long each scan took", { skip: LINUX_ONLY }, async () => {
  const ticks = getconf("CLK_TCK");
  const holds = [{ id: "h1", pid: 100, started: "linux:500" }];
  // The leader keeps one processor busy and its child is idle. The first scan reads the leader at 0.1 s and the child
  // at 1.4 s; the second begins at 2 s and reads them at 2.1 s and 2.2 s.
  const leader = { pid: 100, group: 100, start: 500, pages: 10 };
  const child = { pid: 101, group: 100, start: 550, pages: 10, ticks: 0 };
  const first = await readLinuxProcPass(recordedProc([{ ...leader, ticks: 0, seenAt: 100 }, { ...child, seenAt: 1_400 }]).source);
  const second = await readLinuxProcPass(recordedProc([{ ...leader, ticks: 2 * ticks, seenAt: 2_100 }, { ...child, seenAt: 2_200 }], { startAt: 2_000 }).source);
  const { cpu, windowMs } = computeGroupUsage({ holds, pass: second, prevPass: first, at: 52_000, trust: new Map() }).h1;
  assert.deepEqual({ cpu, windowMs }, { cpu: 1, windowMs: 2000 });

  // The child keeps one processor busy from the first scan's reading of it until it ends, and its parent, which the
  // second scan reads at 2.1 s, then holds that CPU. It was used since the child's own reading, not the parent's.
  const busyChild = async (childSeenAt, parentSeenAt, usedTicks) => {
    const idle = { ...leader, ticks: 0 };
    const busy = { ...child, parent: 100, faults: 80 };
    const before = await readLinuxProcPass(recordedProc([{ ...idle, seenAt: parentSeenAt }, { ...busy, seenAt: childSeenAt }]).source);
    const after = await readLinuxProcPass(recordedProc([{ ...idle, collectedTicks: usedTicks, collectedFaults: 80, seenAt: 2_100 }], { startAt: 2_000 }).source);
    const collected = computeGroupUsage({ holds, pass: after, prevPass: before, at: 52_000, trust: new Map() }).h1;
    return { cpu: collected.cpu, windowMs: collected.windowMs };
  };
  assert.deepEqual(await busyChild(100, 1_100, 2 * ticks), { cpu: 1, windowMs: 2000 });
  // Read 1.4 s after the first scan began, it leaves a third of the time in doubt: the parent may as well hold the CPU
  // of a program that started and worked before that reading and was never read itself.
  assert.deepEqual(await busyChild(1_400, 1_400, 0.69 * ticks), { cpu: null, windowMs: null });
});

/*
 * Property check of trends. The rule: a trend keeps at least 20 s and at least 10 check intervals of samples, and its
 * line joins two samples only when both have the reading and they are at most one sample apart (one interval plus a
 * scan that used its whole 1.5 s); a missing reading or a missed sample breaks it. Checked across multiple intervals.
 */
test("property check: trends keep their pace window and break at missing readings and missed samples, for CPU and RAM", () => {
  let seed = 424242;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const INTERVALS = [2_000, 5_000, 15_000];
  const nowAt = 300_000;
  let joinsSeen = 0;
  let breaksAtMissedSamples = 0;

  for (const intervalMs of INTERVALS) {
    const windowMs = Math.max(20_000, 10 * intervalMs);
    const maxGapMs = intervalMs + 1_500;
    const STEPS = [intervalMs, intervalMs, intervalMs, intervalMs + 1_000, maxGapMs, intervalMs * 2, intervalMs * 3];
    for (let c = 0; c < 400; c++) {
      const count = 1 + Math.floor(rand() * 24);
      const points = [];
      const expected = { cpu: { segments: 0, joins: 0 }, ram: { segments: 0, joins: 0 } };
      const previous = { cpu: null, ram: null };
      let t = nowAt - windowMs - Math.floor(rand() * intervalMs * 2);
      for (let i = 0; i < count; i++) {
        if (i > 0) t += STEPS[Math.floor(rand() * STEPS.length)];
        if (t > nowAt + intervalMs * 2) break;
        const point = {
          at: t,
          cpu: rand() < 0.2 ? null : Math.round(rand() * 80) / 10,
          memoryBytes: rand() < 0.2 ? null : Math.round(rand() * 8 * GB),
        };
        points.push(point);
        const inWindow = t <= nowAt && nowAt - t <= windowMs;
        for (const metric of ["cpu", "ram"]) {
          const has = (metric === "cpu" ? point.cpu : point.memoryBytes) !== null;
          if (!inWindow || !has) {
            previous[metric] = null;
            continue;
          }
          if (previous[metric] !== null && t - previous[metric] <= maxGapMs) {
            expected[metric].joins++;
            joinsSeen++;
          } else {
            expected[metric].segments++;
            if (previous[metric] !== null) breaksAtMissedSamples++;
          }
          previous[metric] = t;
        }
      }

      const trimmed = trimTrendHistory(points, nowAt, windowMs);
      const kept = points.filter((p) => p.at <= nowAt && p.at >= nowAt - windowMs);
      assert.deepEqual(trimmed, kept, `interval ${intervalMs} case ${c}: kept points`);

      for (const metric of ["cpu", "ram"]) {
        const { path } = buildTrendShapes(trimmed, metric, 4, nowAt, intervalMs);
        assert.equal((path.match(/M/g) ?? []).length, expected[metric].segments, `interval ${intervalMs} case ${c}: ${metric} segments`);
        assert.equal((path.match(/L/g) ?? []).length, expected[metric].joins, `interval ${intervalMs} case ${c}: ${metric} joins`);
      }
    }
  }
  // The generated cases did exercise both sides of the rule.
  assert.ok(joinsSeen > 1000 && breaksAtMissedSamples > 100);
});

/** A complete scan that began at `at`, read `at` as the time since boot and read every process then. */
function procPass(at, rows) {
  return { began: at, bootAt: at, rows: rows.map((row) => ({ ...row, seenAt: at })) };
}

test("sampler shares one scan between surfaces, skips idle and unsupported hosts, and keeps identities private", async () => {
  let procCalls = 0;
  let holds = [{ id: "h1", pid: 100, started: "linux:10" }];
  let clock = 10_000;

  const sampler = createUsageSampler({
    platform: () => "linux",
    now: () => clock,
    intervalMs: 2_000,
    readHolds: async () => holds,
    readProcPass: async () => {
      procCalls++;
      return procPass(clock, [{ pid: 100, group: 100, started: "linux:10", cpuMs: procCalls * 200, residentBytes: 512 * 1024 * 1024 }]);
    },
  });

  // Concurrent calls from two surfaces coalesce into one pass.
  const [a, b] = await Promise.all([sampler.sample(), sampler.sample()]);
  assert.equal(procCalls, 1);
  assert.equal(a.runs.h1.cpu, null);
  assert.equal(a.runs.h1.memoryBytes, 512 * 1024 * 1024);
  assert.deepEqual(a, b);

  // Within 1.5 s the last reading is shared without scanning /proc.
  clock += 500;
  await sampler.sample();
  assert.equal(procCalls, 1);

  // A clock set back makes the last reading's age negative: it is not reused.
  clock -= 1000;
  await sampler.sample();
  assert.equal(procCalls, 2);
  clock += 1000;

  // The next sample computes a CPU delta over its real window and carries no PID or birth stamp.
  clock += 2000;
  const next = await sampler.sample();
  assert.equal(procCalls, 3);
  assert.equal(next.runs.h1.cpu, 0.07); // 200 ms of CPU over 3,000 ms
  assert.equal(next.runs.h1.windowMs, 3000);
  // Each run carries its reply's time, so a panel drops it with the reply.
  assert.equal(next.runs.h1.at, next.at);
  const serialized = JSON.stringify(next);
  assert.equal(serialized.includes("linux:10"), false);
  assert.equal(serialized.includes("pid"), false);

  // A missed sample leaves a window longer than 3.5 s: its CPU is withheld rather than averaged over the gap.
  clock += 4000;
  const late = await sampler.sample();
  assert.equal(late.runs.h1.cpu, null);
  assert.equal(late.runs.h1.windowMs, null);

  // Idle (no running holds) skips /proc completely.
  holds = [];
  clock += 2000;
  const calls = procCalls;
  const idle = await sampler.sample();
  assert.equal(procCalls, calls);
  assert.deepEqual(idle.runs, {});

  // Unsupported platform returns supported: false without scanning.
  const unsupported = createUsageSampler({
    platform: () => "win32",
    now: () => clock,
    readHolds: async () => [{ id: "h1", pid: 100, started: "linux:10" }],
    readProcPass: async () => {
      throw new Error("should not scan on a system without readings");
    },
  });
  const none = await unsupported.sample();
  assert.equal(none.supported, false);
  assert.deepEqual(none.runs, {});
});

test("sampler forgets its groups, history and last pass after its pace window with no request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const holds = [{ id: "h1", pid: 100, started: "linux:10" }];
  const leader = { pid: 100, group: 100, started: "linux:10", cpuMs: 10, residentBytes: 100 };
  const child = { pid: 101, group: 100, started: "linux:20", cpuMs: 10, residentBytes: 300 };
  const make = (passes, intervalMs = 2_000) => {
    let clock = 10_000;
    const sampler = createUsageSampler({
      platform: () => "linux",
      now: () => clock,
      intervalMs,
      readHolds: async () => holds,
      readProcPass: async () => procPass(clock, passes.shift()),
    });
    return { sampler, advance: (ms) => (clock += ms) };
  };

  // The leader is seen once, then exits; its child carries the group's identity from pass to pass.
  const kept = make([[leader, child], [child], [child]]);
  await kept.sampler.sample();
  kept.advance(2000);
  assert.equal((await kept.sampler.sample()).runs.h1.memoryBytes, 300);
  kept.advance(19_000);
  t.mock.timers.tick(19_000);
  assert.equal((await kept.sampler.sample()).runs.h1.memoryBytes, 300);

  // After 20 s with no request (2 s pace), nothing is kept, so the leaderless group can no longer be vouched for.
  const forgotten = make([[leader, child], [child], [child]]);
  await forgotten.sampler.sample();
  forgotten.advance(2000);
  assert.equal((await forgotten.sampler.sample()).runs.h1.memoryBytes, 300);
  forgotten.advance(20_000);
  t.mock.timers.tick(20_000);
  const after = await forgotten.sampler.sample();
  assert.deepEqual(after.runs.h1, { cpu: null, windowMs: null, memoryBytes: null, at: 32_000 });
  assert.deepEqual(after.history.h1, [{ at: 32_000, cpu: null, memoryBytes: null }]);

  // Lengthening pace from 2 s to 30 s re-arms the forget timer so prevPass survives until the 30 s poll.
  const lengthened = make([[leader, child], [child]], 2_000);
  await lengthened.sampler.sample();
  lengthened.sampler.setInterval(30_000);
  lengthened.advance(30_000);
  t.mock.timers.tick(30_000);
  assert.equal((await lengthened.sampler.sample()).runs.h1.memoryBytes, 300);
});

test("sampler polled every 2 s starts a scan at each poll when scans take 1 s, so every reading after the first has CPU", async () => {
  const holds = [{ id: "h1", pid: 100, started: "linux:10" }];
  let clock = 10_000;
  let scans = 0;
  const sampler = createUsageSampler({
    platform: () => "linux",
    now: () => clock,
    intervalMs: 2_000,
    readHolds: async () => holds,
    readProcPass: async () => {
      scans++;
      const began = clock;
      clock += 1000;
      // The run uses a quarter of one processor: 500 ms of CPU every 2 s.
      return { began, bootAt: began, rows: [{ pid: 100, group: 100, started: "linux:10", seenAt: clock, cpuMs: scans * 500, residentBytes: 4096 }] };
    },
  });

  const cpu = [];
  for (let poll = 0; poll < 5; poll++) {
    clock = 10_000 + poll * 2000;
    cpu.push((await sampler.sample()).runs.h1.cpu);
    // A second surface asking 1.2 s after the scan began shares its reading.
    clock = 10_000 + poll * 2000 + 1200;
    await sampler.sample();
  }
  assert.equal(scans, 5);
  assert.deepEqual(cpu, [null, 0.25, 0.25, 0.25, 0.25]);
});

test("sampler withholds CPU from a process born during the last pass in another group that then joins a run", async () => {
  const holds = [{ id: "h1", pid: 100, started: "linux:10" }];
  const leader = (cpuMs) => ({ pid: 100, group: 100, started: "linux:10", bornMs: 1_000, cpuMs, residentBytes: 100 });
  // Born 50 ms after the first pass read the time since boot, which saw it in another group.
  const child = (group, cpuMs) => ({ pid: 101, group, started: "linux:1005", bornMs: 10_050, cpuMs, residentBytes: 300 });
  const passes = [
    procPass(10_000, [leader(100), child(999, 100)]),
    procPass(12_000, [leader(300), child(100, 400)]),
    procPass(14_000, [leader(500), child(100, 700)]),
  ];
  let clock = 10_000;
  const sampler = createUsageSampler({
    platform: () => "linux",
    now: () => clock,
    intervalMs: 2_000,
    readHolds: async () => holds,
    readProcPass: async () => passes.shift(),
  });

  await sampler.sample();
  clock += 2000;
  const joined = await sampler.sample();
  // Some of the child's 400 ms was spent in another group, so the run's CPU is withheld; its memory still counts.
  assert.deepEqual(joined.runs.h1, { cpu: null, windowMs: null, memoryBytes: 400, at: 12_000 });
  clock += 2000;
  // Once the last pass saw it in the run's group, its time counts: 200 ms + 300 ms over 2 s.
  assert.deepEqual((await sampler.sample()).runs.h1, { cpu: 0.25, windowMs: 2000, memoryBytes: 400, at: 14_000 });
});

// A scan that is slow to start, as when it first asks the system for its clock tick and page size, reads the time since
// boot late. Births are placed against that same reading whichever scan reads them, so a process born before it in
// another group, then moved into the run's group, still cannot bring its earlier CPU time into the run.
test("sampler withholds CPU from a process born in another group before a slow scan read the time since boot", { skip: LINUX_ONLY }, async () => {
  const hz = getconf("CLK_TCK");
  const ticksAt = (sec) => Math.round(sec * hz);
  const holds = [{ id: "h1", pid: 100, started: `linux:${ticksAt(900)}` }];
  const leader = (cpuSec) => ({ pid: 100, group: 100, start: ticksAt(900), pages: 10, ticks: ticksAt(cpuSec) });
  // The first scan begins 1,000 s after boot and reads the time since boot 300 ms later. The child is born 50 ms into
  // that scan, in another group; by the second scan, which starts and reads that time at once, it is in the run's.
  const child = (group, cpuSec) => ({ pid: 101, group, start: ticksAt(1000.05), pages: 10, ticks: ticksAt(cpuSec) });
  const scans = [
    recordedProc([leader(0), child(999, 0.04)], { startAt: 10_000, uptimeSec: 1000.3 }),
    recordedProc([leader(1), child(100, 0.5)], { startAt: 12_000, uptimeSec: 1002 }),
    recordedProc([leader(2), child(100, 1)], { startAt: 14_000, uptimeSec: 1004 }),
  ];
  let clock = 10_000;
  const sampler = createUsageSampler({
    platform: () => "linux",
    now: () => clock,
    intervalMs: 2_000,
    readHolds: async () => holds,
    readProcPass: () => readLinuxProcPass(scans.shift().source),
  });

  await sampler.sample();
  clock = 12_000;
  // Some of the child's half second was spent in another group, so the run's CPU is withheld.
  assert.equal((await sampler.sample()).runs.h1.cpu, null);
  clock = 14_000;
  // Once a scan saw it in the run's group, its time counts: 1 s + 0.5 s over 2 s.
  assert.equal((await sampler.sample()).runs.h1.cpu, 0.75);
});

// A request that waited for a stalled read would hang here, so the test fails after 5 s instead.
test("sampler gives up on a scan or a holds read at 1.5 s, starts none beside a stalled one, and a late answer starts nothing", { timeout: 5_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const holds = [{ id: "h1", pid: 100, started: "linux:10" }];
  const leader = { pid: 100, group: 100, started: "linux:10", cpuMs: 10, residentBytes: 100 };
  const child = { pid: 101, group: 100, started: "linux:20", cpuMs: 10, residentBytes: 300 };
  const none = (at) => ({ cpu: null, windowMs: null, memoryBytes: null, at });
  const noRuns = (at) => ({ at, supported: true, runs: {}, history: {} });
  let clock = 10_000;
  let scans = 0;
  let holdsReads = 0;
  let finishScan;
  let answerHolds;
  let holdsStall = false;
  const sampler = createUsageSampler({
    platform: () => "linux",
    now: () => clock,
    intervalMs: 2_000,
    readHolds: () => {
      holdsReads++;
      return holdsStall ? new Promise((resolve) => (answerHolds = resolve)) : Promise.resolve(holds);
    },
    readProcPass: () => {
      scans++;
      if (scans === 2) return new Promise((resolve) => (finishScan = resolve));
      // The leader is seen by the first scan; it has exited by the third.
      return Promise.resolve(procPass(clock, scans === 3 ? [child] : [leader, child]));
    },
  });

  assert.equal((await sampler.sample()).runs.h1.memoryBytes, 400);

  // The second scan's reads never answer: at 1.5 s the reading is withheld instead of waiting.
  clock += 2000;
  const stalled = sampler.sample();
  await settle();
  t.mock.timers.tick(1500);
  assert.deepEqual((await stalled).runs.h1, none(12_000));

  // While those reads are still pending, no new scan starts beside them.
  clock += 2000;
  assert.equal((await sampler.sample()).runs.h1.memoryBytes, null);
  assert.equal(scans, 2);
  finishScan(procPass(clock, [leader, child]));
  await settle();

  // The read of the running holds never answers: at 1.5 s the request answers with no runs, and scans nothing.
  clock += 2000;
  holdsStall = true;
  const unanswered = sampler.sample();
  await settle();
  t.mock.timers.tick(1500);
  assert.deepEqual(await unanswered, noRuns(16_000));
  // While it is still pending, the next request reads nothing beside it.
  clock += 2000;
  assert.deepEqual(await sampler.sample(), noRuns(18_000));
  assert.equal(holdsReads, 4);
  assert.equal(scans, 2);

  // 20 s after the last request nothing is kept, and the stalled read answering after that starts no scan.
  t.mock.timers.tick(20_000);
  answerHolds(holds);
  await settle();
  assert.equal(scans, 2);

  // The next request reads afresh. The leader has gone, and with nothing kept its child alone cannot show the group
  // is still this run's.
  holdsStall = false;
  clock += 22_000;
  assert.deepEqual((await sampler.sample()).runs.h1, none(40_000));
  assert.equal(scans, 3);
});

// Asked for: gaps instead of invented history, and 20 seconds of it. A request whose read of the running holds times
// out measures nothing, so it is a missed sample like a scan that times out.
test("a holds read that times out is a missed sample: neither CPU nor a trend joins across it, and trends keep 20 s", { timeout: 5_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const holds = [{ id: "h1", pid: 100, started: "linux:10" }];
  let clock = 10_000;
  let scans = 0;
  let stall = false;
  let answerHolds;
  const sampler = createUsageSampler({
    platform: () => "linux",
    now: () => clock,
    intervalMs: 2_000,
    readHolds: () => (stall ? new Promise((resolve) => (answerHolds = resolve)) : Promise.resolve(holds)),
    readProcPass: async () => {
      scans++;
      const began = clock;
      // Each scan reads the run's one process 1.4 s after the first poll and 0.1 s after every later one; the run
      // uses a quarter of one processor.
      clock += scans === 1 ? 1_400 : 100;
      return { began, bootAt: began, rows: [{ pid: 100, group: 100, started: "linux:10", seenAt: clock, cpuMs: clock / 4, residentBytes: 4096 }] };
    },
  });
  const reading = (at, cpu) => ({ at, cpu, memoryBytes: 4096 });
  const gap = (at) => ({ at, cpu: null, memoryBytes: null });

  await sampler.sample();
  // The poll at 12 s times out at 13.5 s, and the other surface asks in that same millisecond.
  stall = true;
  clock = 12_000;
  const missed = sampler.sample();
  await settle();
  clock = 13_500;
  t.mock.timers.tick(1_500);
  await missed;
  await sampler.sample();
  answerHolds(holds);
  await settle();
  stall = false;

  // The poll at 14 s reads the process 2.7 s after the last reading: within one sample's span, but a sample was missed.
  clock = 14_000;
  const after = await sampler.sample();
  assert.equal(after.runs.h1.cpu, null);
  // One gap for the moment both surfaces missed, in a trend a panel accepts at its 2 s interval.
  assert.deepEqual(parseLiveUsage(after, after.at, 2_000).history.h1, [reading(11_400, null), gap(13_500), reading(14_100, null)]);
  // The next poll measures again: 500 ms of CPU over 2 s.
  clock = 16_000;
  assert.equal((await sampler.sample()).runs.h1.cpu, 0.25);

  // From 18 s every holds read stalls; each later poll is a missed sample while it is pending, for 22 s.
  stall = true;
  clock = 18_000;
  const first = sampler.sample();
  await settle();
  clock = 19_500;
  t.mock.timers.tick(1_500);
  await first;
  for (clock = 20_000; clock <= 40_000; clock += 2_000) await sampler.sample();
  answerHolds(holds);
  await settle();
  stall = false;
  clock = 42_000;
  const back = await sampler.sample();
  // 20 s back from the reading at 42.1 s holds only the missed polls from 24 s on.
  const missedPolls = [24_000, 26_000, 28_000, 30_000, 32_000, 34_000, 36_000, 38_000, 40_000].map(gap);
  assert.deepEqual(back.history.h1, [...missedPolls, reading(42_100, null)]);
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
      // A first program the app has not saved, or saved badly, leaves the run without one.
      { id: "r2", taskId: "T-5", state: "running", pid: 47, started: "linux:140", launch: { pid: 0, started: "linux:145" } },
    ]),
    [{ id: "r1", pid: 42, started: "linux:100", launch: { pid: 43, started: "linux:105" } }, { id: "r2", pid: 47, started: "linux:140" }],
  );
});

test("isolated real Linux child workload produces live resident memory and CPU via server.ts", { skip: LINUX_ONLY }, async (t) => {

  const dataDir = mkdtempSync(join(tmpdir(), "hrq-live-"));
  mkdirSync(join(dataDir, "load"), { recursive: true });
  cleanUp(t, () => rmSync(dataDir, { recursive: true, force: true }));

  // An isolated process in its own process group that holds ~16 MiB and spins briefly.
  const child = spawn(
    process.execPath,
    ["-e", "const b = Buffer.alloc(16 * 1024 * 1024, 1); setInterval(() => { const t = Date.now(); while (Date.now() - t < 40) {} }, 50);"],
    { detached: true, stdio: "ignore" },
  );
  cleanUp(t, () => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {}
  });

  // The app saves a Linux hold's leader as `linux:` and field 22 of /proc/<pid>/stat, its start time in clock
  // ticks after boot (proc(5)). Fields 3 onward follow the command name's closing parenthesis.
  await new Promise((r) => setTimeout(r, 80));
  const stat = readFileSync(`/proc/${child.pid}/stat`, "utf8");
  const afterName = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const startTime = afterName[22 - 3];
  assert.match(startTime, /^\d+$/);

  const runId = "11111111-1111-4111-8111-111111111111";
  writeFileSync(
    join(dataDir, "load", "holds.json"),
    JSON.stringify([
      {
        id: runId,
        taskId: "REAL-1",
        demand: { cpu: 1, memoryBytes: 64 * 1024 * 1024 },
        pid: child.pid,
        started: `linux:${startTime}`,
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

  const values = new Map();
  const context = {
    db: {
      get: async (key) => values.get(key),
      set: async (key, value) => values.set(key, structuredClone(value)),
    },
    log() {},
  };

  // Default 5 s pace: first sample measures RSS, a call at 1.65 s shares it, and a call past 3.75 s measures real CPU.
  const first = await server.actions.usage(null, context);
  assert.equal(first.supported, true);
  assert.ok(first.runs[runId], "running hold must appear");
  assert.equal(first.runs[runId].cpu, null, "first sample has no CPU delta yet");
  assert.ok((first.runs[runId].memoryBytes ?? 0) >= 16 * 1024 * 1024, `expected >= 16 MiB RSS, got ${first.runs[runId].memoryBytes}`);
  assert.equal(first.runs["22222222-2222-4222-8222-222222222222"], undefined, "waiting run must not be measured");

  await new Promise((r) => setTimeout(r, 1650));
  const shared = await server.actions.usage(null, context);
  assert.equal(shared.at, first.at, "at default 5 s pace, a call at 1.65 s shares the scan instead of rescanning /proc");

  // Wait across the 5 s check interval (past the 3.75 s shared-reading gap and the old 3.5 s cap) for a ~5 s real CPU delta.
  await new Promise((r) => setTimeout(r, 3350));
  const second = await server.actions.usage(null, context);
  assert.ok(second.runs[runId].cpu !== null && second.runs[runId].cpu > 0, `expected positive CPU delta at 5 s pace, got ${second.runs[runId].cpu}`);
  assert.ok(second.runs[runId].windowMs >= 4500 && second.runs[runId].windowMs <= 6500, `window ${second.runs[runId].windowMs}`);
  assert.equal(second.history[runId]?.length, 2);

  // Switching pace to 2 s via actions.pace shortens the shared-reading gap so a 1.65 s call measures a real CPU delta.
  cleanUp(t, () => server.actions.pace({ seconds: 3600 }, context).catch(() => undefined));
  await server.actions.pace({ seconds: 2 }, context);
  await new Promise((r) => setTimeout(r, 1650));
  const third = await server.actions.usage(null, context);
  assert.ok(third.runs[runId].cpu !== null && third.runs[runId].cpu > 0, `expected positive CPU delta at 2 s pace, got ${third.runs[runId].cpu}`);
  assert.ok(third.runs[runId].windowMs >= 1500 && third.runs[runId].windowMs <= 3500, `window ${third.runs[runId].windowMs}`);
  assert.equal(third.history[runId]?.length, 3);
});
