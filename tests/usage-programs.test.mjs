import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createUsageSampler } from "../proc-usage.ts";
import { LINUX_ONLY, smallLinux } from "./proc-fixtures.mjs";

// Reported: running tasks do not show the CPU and memory they use. A sandbox, `timeout` and `setsid` work in a process
// group of their own, and a test run starts and ends many short programs between two checks; both read 0.0.
test("a run counts the programs it started in any group, and those that started and ended between two checks", { skip: LINUX_ONLY }, async () => {
  const linux = smallLinux();
  const run = linux.start(null, { hold: "run" });
  const sandbox = linux.start(run, { group: "own", oldMs: 5_000 });
  const read = linux.sampler();
  assert.deepEqual(await read(), { run: { usedMs: null, pages: 2 } });

  linux.advance(500);
  linux.use(sandbox, 300);
  for (let n = 0; n < 4; n++) {
    const short = linux.start(sandbox);
    linux.use(short, 150);
    linux.end(short);
    linux.collect(sandbox);
  }
  linux.advance(500);
  assert.deepEqual(await read(), { run: { usedMs: 900, pages: 2 } });

  // Only waiting is a real zero.
  linux.advance(1_000);
  assert.deepEqual(await read(), { run: { usedMs: 0, pages: 2 } });

  // What a program left running when it ended is still the run's.
  const left = linux.start(sandbox, { group: "own" });
  linux.advance(1_000);
  await read();
  linux.end(sandbox);
  linux.collect(run);
  linux.advance(1_000);
  linux.use(left, 250);
  assert.deepEqual(await read(), { run: { usedMs: 250, pages: 2 } });
});

// The same on this Linux, with real programs. Each holds 64 MiB and, once told to, uses 400 ms of CPU: itself, or in
// programs of 100 ms each. Amounts rather than speeds are compared, so a busy computer changes nothing.
test("real programs under setsid and timeout, and short ones, read as the CPU and memory they use", { skip: LINUX_ONLY, timeout: 20_000 }, async (t) => {
  const USE = "const use=ms=>{const from=process.cpuUsage();for(;;){const c=process.cpuUsage(from);if(c.user+c.system>=ms*1000)return}};";
  const program = (work) => `const held=Buffer.alloc(64*2**20,1);${USE}process.stdin.once("data",()=>{${work};console.log("done",held.length)});console.log("ready")`;
  const itself = program("use(400)");
  const short = program(`for(let n=0;n<4;n++)require("child_process").spawnSync(process.execPath,["-e",${JSON.stringify(`${USE}use(100)`)}])`);
  const commands = {
    "its own group": ['"$NODE" -e "$WORK"; true', itself],
    setsid: ['setsid -w "$NODE" -e "$WORK"; true', itself],
    timeout: ['timeout 15 "$NODE" -e "$WORK"; true', itself],
    "short programs": ['"$NODE" -e "$WORK"; true', short],
  };
  const holds = [];
  const leaders = [];
  for (const [id, [command, WORK]] of Object.entries(commands)) {
    const leader = spawn("bash", ["-c", command], { detached: true, stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, NODE: process.execPath, WORK } });
    // A program ends with its input, whatever group it is in.
    t.after(() => leader.stdin.destroy());
    leaders.push(leader);
    const stat = readFileSync(`/proc/${leader.pid}/stat`, "utf8");
    holds.push({ id, pid: leader.pid, started: `linux:${stat.slice(stat.lastIndexOf(")") + 2).split(" ")[22 - 3]}` });
  }
  await Promise.all(leaders.map((leader) => once(leader.stdout, "data")));

  const sampler = createUsageSampler({ readHolds: async () => holds, intervalMs: 2_000 });
  await sampler.sample();
  const done = leaders.map((leader) => once(leader.stdout, "data"));
  for (const leader of leaders) leader.stdin.write("go\n");
  await Promise.all([...done, delay(1_600)]);
  const { runs } = await sampler.sample();
  for (const id of Object.keys(commands)) {
    const { cpu, windowMs, memoryBytes } = runs[id];
    const usedMs = cpu * windowMs;
    // Starting node costs the short programs some CPU of their own.
    assert.ok(usedMs >= 370 && usedMs <= 1_000, `${id}: 400 ms of CPU reads as ${Math.round(usedMs)} ms`);
    assert.ok(memoryBytes >= 64 * 2 ** 20, `${id}: 64 MiB in use reads as ${Math.round(memoryBytes / 2 ** 20)} MiB`);
  }
});

// Found in review of the first repair: one worker was charged to both of two nested runs.
test("a program below two runs counts for the nearer one alone, and the outer run never takes on its CPU", { skip: LINUX_ONLY }, async () => {
  const linux = smallLinux();
  const outer = linux.start(null, { hold: "outer" });
  const inner = linux.start(outer, { group: "own", hold: "inner", oldMs: 4_000 });
  const worker = linux.start(inner, { group: "own", oldMs: 3_000 });
  const read = linux.sampler();
  await read();
  linux.advance(1_000);
  linux.use(worker, 310);
  linux.use(outer, 20);
  assert.deepEqual(await read(), { outer: { usedMs: 20, pages: 1 }, inner: { usedMs: 310, pages: 2 } });

  // The inner run ends: its parent collects all it ever used, part of it since the last check.
  linux.advance(1_000);
  linux.use(worker, 200);
  linux.end(worker);
  linux.collect(inner);
  linux.end(inner);
  linux.collect(outer);
  assert.deepEqual(await read(), { outer: { usedMs: null, pages: 1 } });
  linux.advance(1_000);
  linux.use(outer, 40);
  assert.deepEqual(await read(), { outer: { usedMs: 40, pages: 1 } });
});

// Found in review of the first repair: 420 ms of CPU from before the last check read as 0.39 and 0.43 processors.
test("CPU from before a program joined a run, or before the last check, is never charged", { skip: LINUX_ONLY }, async () => {
  const joined = smallLinux();
  const run = joined.start(null, { hold: "run" });
  const sibling = joined.start(null, { group: "own", oldMs: 420 });
  const readJoined = joined.sampler();
  await readJoined();
  joined.advance(1_000);
  joined.join(sibling, run);
  assert.deepEqual(await readJoined(), { run: { usedMs: null, pages: 2 } });
  joined.advance(1_000);
  joined.use(sibling, 60);
  assert.deepEqual(await readJoined(), { run: { usedMs: 60, pages: 2 } });

  // The scan reads the child, the parent collects it, and only then the scan reads the parent.
  const ended = smallLinux({ newestFirst: true });
  const parent = ended.start(null, { hold: "run" });
  const child = ended.start(parent, { oldMs: 420 });
  const readEnded = ended.sampler();
  await readEnded();
  ended.advance(1_000);
  ended.use(child, 10);
  const collectChild = () => {
    ended.end(child);
    ended.collect(parent);
  };
  assert.deepEqual(await readEnded([[1, collectChild]]), { run: { usedMs: 10, pages: 1 } });
  ended.advance(1_000);
  assert.deepEqual(await readEnded(), { run: { usedMs: 0, pages: 1 } });
});

// Asked for in review: a program is known by its number and birth together, as Linux gives a number out again.
test("a program is not counted for a run whose new program took its ended parent's number", { skip: LINUX_ONLY }, async () => {
  const linux = smallLinux({ newestFirst: true });
  const run = linux.start(null, { hold: "run" });
  const parent = linux.start(null, { group: "own" });
  linux.start(parent, { oldMs: 420 });
  const read = linux.sampler();
  await read();
  linux.advance(1_000);
  // The scan reads the child, and then finds the run's new program under the number the child gave as its parent.
  const reuse = () => {
    linux.end(parent);
    linux.use(linux.start(run, { pid: parent.pid }), 30);
  };
  assert.deepEqual(await read([[1, reuse]]), { run: { usedMs: 30, pages: 2 } });
});

// Seen on real runs: a browser that closes ends before its pages do, so nobody in the run collects what they used.
test("a program that ended after its parent, out of its run's sight, leaves a dash and not a low figure", { skip: LINUX_ONLY }, async () => {
  const linux = smallLinux();
  const run = linux.start(null, { hold: "run" });
  const browser = linux.start(run, { group: "own", oldMs: 270 });
  const page = linux.start(browser, { oldMs: 1_140 });
  const read = linux.sampler();
  await read();
  linux.advance(1_000);
  linux.use(browser, 50);
  linux.use(page, 400);
  linux.end(browser);
  linux.end(page);
  linux.collect(run);
  assert.deepEqual(await read(), { run: { usedMs: null, pages: 1 } });
  linux.advance(1_000);
  linux.use(run, 80);
  assert.deepEqual(await read(), { run: { usedMs: 80, pages: 1 } });
});

test("a run whose programs never stop ending while they are read shows no CPU until they do", { skip: LINUX_ONLY }, async () => {
  const linux = smallLinux();
  const run = linux.start(null, { hold: "run" });
  const other = linux.start(null, { group: "own", hold: "other" });
  const read = linux.sampler();
  const churn = Array.from({ length: 100 }, (_, n) => [n, () => {
    const short = linux.start(run);
    linux.use(short, 100);
    linux.end(short);
    linux.collect(run);
  }]);
  await read();
  linux.advance(1_000);
  linux.use(other, 250);
  assert.deepEqual(await read(churn), { run: { usedMs: null, pages: 1 }, other: { usedMs: 250, pages: 1 } });
  // The churn's own counters are no start to count from either.
  linux.advance(1_000);
  assert.equal((await read()).run.usedMs, null);
  linux.advance(1_000);
  linux.use(run, 70);
  assert.equal((await read()).run.usedMs, 70);
});

/*
 * Bounded check of whose CPU a reading counts. The rules, from the ask and its review: a run's CPU is never more than
 * its own programs used from the start of the last check to the end of this one, so nothing older, no other run's and
 * nothing twice; and where every program that ended left its CPU with its run, the reading is there and is never less
 * than they used between the two checks.
 *
 * One run holds a sandboxed worker, its part, and a second run nested below it; an unrelated program stands beside them.
 * Each has old CPU that would show if it were charged. Three checks are made, and every order of events is tried: any
 * three between the checks, and any two with one or both inside the second check, before each of its reads, read oldest
 * first and newest first.
 */
const EVENTS = {
  "worker works": { does: (l, p) => l.use(p.worker, 300) },
  "part works": { does: (l, p) => l.use(p.part, 500) },
  "nested part works": { does: (l, p) => l.use(p.nestedPart, 700) },
  "worker starts a part": { does: (l, p) => p.worker.ended || l.use(l.start(p.worker), 900) },
  "part leaves its group": { does: (l, p) => l.leave(p.part) },
  "part ends": { does: (l, p) => l.end(p.part) },
  "part ends uncollected": { strands: true, does: (l, p) => l.vanish(p.part) },
  "nested part ends": { does: (l, p) => l.end(p.nestedPart) },
  "worker collects": { does: (l, p) => l.collect(p.worker) },
  "nested run collects": { does: (l, p) => l.collect(p.nested) },
  "run collects": { does: (l, p) => l.collect(p.run) },
  "worker ends": { strands: true, does: (l, p) => l.end(p.worker) },
  "nested run ends": { strands: true, does: (l, p) => l.end(p.nested) },
  "unrelated joins and works": { strands: true, does: (l, p) => { l.join(p.unrelated, p.run); l.use(p.unrelated, 1_100); } },
};

function* orders() {
  const names = Object.keys(EVENTS);
  // Each event's place: 0 and 2 are before and after the second check, 1 is inside it.
  for (const a of names) for (const b of names) {
    for (const newestFirst of [false, true]) {
      for (const places of [[0, 1], [1, 1], [1, 2]]) for (let at = 0; at < 14; at++) yield { events: [a, b], places, at, newestFirst };
    }
    // The order of the reads decides nothing while nothing happens between them.
    for (const c of names) for (const places of [[0, 0, 0], [0, 0, 2], [0, 2, 2]]) yield { events: [a, b, c], places, at: 0, newestFirst: false };
  }
}

test("bounded check: a run is charged only for what its own programs used since the last check, and for all of it they left", { skip: LINUX_ONLY }, async (t) => {
  // Each sampler keeps its readings on a timer for 20 s, which would hold every order's at once.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let checked = 0;
  let read = 0;
  const wrong = [];
  for (const { events, places, at, newestFirst } of orders()) {
    const linux = smallLinux({ newestFirst });
    const run = linux.start(null, { hold: "run" });
    const unrelated = linux.start(null, { group: "own", oldMs: 7_000 });
    const worker = linux.start(run, { group: "own", oldMs: 5_000 });
    const part = linux.start(worker, { oldMs: 2_000 });
    const nested = linux.start(worker, { group: "own", hold: "nested", oldMs: 4_000 });
    const nestedPart = linux.start(nested, { group: "own", oldMs: 1_000 });
    const programs = { run, unrelated, worker, part, nested, nestedPart };
    const happening = (place) => events.filter((_, n) => places[n] === place).map((name) => () => EVENTS[name].does(linux, programs));
    const strands = events.some((name) => EVENTS[name].strands);

    const sample = linux.sampler();
    let began = { ...linux.used };
    await sample();
    let done = { ...linux.used };
    for (const check of [1, 2]) {
      linux.advance(500);
      for (const happen of happening(check === 1 ? 0 : 2)) happen();
      linux.advance(500);
      const start = { ...linux.used };
      const runs = await sample(check === 1 ? happening(1).map((happen) => [at, happen]) : []);
      for (const [id, { usedMs }] of Object.entries(runs)) {
        const label = { events, places, at, newestFirst, check, id, usedMs };
        if (usedMs === null) {
          if (!strands) wrong.push({ ...label, problem: "no reading" });
          continue;
        }
        read++;
        if (usedMs > linux.used[id] - began[id]) wrong.push({ ...label, problem: "too much", most: linux.used[id] - began[id] });
        if (!strands && usedMs < start[id] - done[id]) wrong.push({ ...label, problem: "too little", least: start[id] - done[id] });
      }
      began = start;
      done = { ...linux.used };
    }
    t.mock.timers.runAll();
    checked++;
  }
  assert.deepEqual(wrong.slice(0, 3), [], `${wrong.length} wrong readings in ${checked} orders`);
  assert.equal(checked, 14 ** 2 * 2 * 3 * 14 + 14 ** 3 * 3);
  assert.ok(read > 0.7 * checked * 4, `${read} readings`);
});
