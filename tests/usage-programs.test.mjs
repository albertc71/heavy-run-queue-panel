import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createUsageSampler, readLinuxProcPass } from "../proc-usage.ts";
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

  // Only waiting is a real zero, also for a run that sleeps again and again, as one does that looks for something.
  let sleep = linux.start(sandbox);
  linux.advance(1_000);
  assert.deepEqual(await read(), { run: { usedMs: 0, pages: 3 } });
  linux.end(sleep);
  linux.collect(sandbox);
  sleep = linux.start(sandbox);
  linux.advance(1_000);
  assert.deepEqual(await read(), { run: { usedMs: 0, pages: 3 } });
  linux.end(sleep);
  linux.collect(sandbox);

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
// programs of 100 ms each. The CPU used is compared, not its speed, which other work on the computer changes. The
// sampler reads a dash when its checks are too far apart, so it runs at an interval of a minute, and its own clock skips
// that minute between the two checks: the second is due at once, and a slowed computer has a minute to do the work.
test("real programs under setsid and timeout, and short ones, read as the CPU and memory they use", { skip: LINUX_ONLY, timeout: 60_000 }, async (t) => {
  const USE = "const use=ms=>{const from=process.cpuUsage();for(;;){const c=process.cpuUsage(from);if(c.user+c.system>=ms*1000)return}};";
  const program = (work) => `const held=Buffer.alloc(64*2**20,1);${USE}process.stdin.once("data",()=>{${work};console.log("done",held.length)});console.log("ready")`;
  const itself = program("use(400)");
  const short = program(`for(let n=0;n<4;n++)require("child_process").spawnSync(process.execPath,["-e",${JSON.stringify(`${USE}use(100)`)}])`);
  const commands = {
    "its own group": ['"$NODE" -e "$WORK"; true', itself],
    setsid: ['setsid -w "$NODE" -e "$WORK"; true', itself],
    timeout: ['timeout 60 "$NODE" -e "$WORK"; true', itself],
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

  let skippedMs = 0;
  const sampler = createUsageSampler({ readHolds: async () => holds, intervalMs: 60_000, now: () => Date.now() + skippedMs });
  await sampler.sample();
  const done = leaders.map((leader) => once(leader.stdout, "data"));
  for (const leader of leaders) leader.stdin.write("go\n");
  await Promise.all(done);
  skippedMs = 60_000;
  const { runs } = await sampler.sample();
  for (const id of Object.keys(commands)) {
    const { cpu, windowMs, memoryBytes } = runs[id];
    assert.notEqual(cpu, null, `${id}: 400 ms of CPU reads as a dash`);
    const usedMs = cpu * windowMs;
    // A figure is given to 0.01 processor, which is more CPU the longer the checks were apart. Starting node costs the
    // short programs some CPU of their own.
    const halfStepMs = 0.005 * windowMs;
    assert.ok(usedMs >= 370 - halfStepMs && usedMs <= 1_000 + halfStepMs, `${id}: 400 ms of CPU reads as ${Math.round(usedMs)} ms`);
    assert.ok(memoryBytes >= 64 * 2 ** 20, `${id}: 64 MiB in use reads as ${Math.round(memoryBytes / 2 ** 20)} MiB`);
  }
});

// A run can start another inside it: its programs are below both, and their CPU can be collected by either.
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

// A program brings its whole CPU with it when it joins a run, however young it is, and leaves it whole to the parent
// that collects it.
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

  // One that started, worked under a parent outside the run and joined it, all between two checks.
  const young = joined.start(joined.start(null, { group: "own" }), { group: "own" });
  joined.use(young, 420);
  joined.join(young, run);
  joined.advance(1_000);
  assert.deepEqual(await readJoined(), { run: { usedMs: null, pages: 3 } });
  joined.advance(1_000);
  joined.use(young, 70);
  assert.deepEqual(await readJoined(), { run: { usedMs: 70, pages: 3 } });

  // One born in the same clock tick as the leader of the run it joins.
  const outside = joined.start(null, { group: "own" });
  joined.advance(1_000);
  await readJoined();
  const late = joined.start(null, { hold: "late" });
  const twin = joined.start(outside, { group: "own" });
  joined.use(twin, 420);
  joined.join(twin, late);
  joined.advance(1_000);
  assert.deepEqual((await readJoined()).late, { usedMs: null, pages: 2 });

  // The parent collects the child between the scan's readings of the two, whichever it reads first. A child that only
  // waited leaves no doubt either.
  for (const newestFirst of [true, false]) for (const [oldMs, usedMs] of [[420, 10], [0, 0]]) {
    const ended = smallLinux({ newestFirst });
    const parent = ended.start(null, { hold: "run" });
    const child = ended.start(parent, { oldMs });
    const readEnded = ended.sampler();
    await readEnded();
    ended.advance(1_000);
    ended.use(child, usedMs);
    const collectChild = () => {
      ended.end(child);
      ended.collect(parent);
    };
    assert.deepEqual(await readEnded([[1, collectChild]]), { run: { usedMs, pages: 1 } }, `newest first ${newestFirst}, after ${oldMs} ms`);
    ended.advance(1_000);
    assert.deepEqual(await readEnded(), { run: { usedMs: 0, pages: 1 } });
  }
});

// What a program used before it moved and what it used after are one figure to the panel, so neither run can be charged
// for its part, and both would read low without it. A check can have read it in its first run, last time or this time,
// or finds only that its parent is there.
test("a program that moves from one run to another leaves both a dash, and then counts for the new one", { skip: LINUX_ONLY }, async () => {
  for (const seen of ["by the last check", "by this check", "by its parent alone"]) {
    const linux = smallLinux();
    const from = linux.start(null, { hold: "from" });
    const to = linux.start(null, { group: "own", hold: "to" });
    const old = seen === "by the last check" && linux.start(from, { oldMs: 420 });
    const read = linux.sampler();
    await read();
    linux.advance(1_000);
    const moving = old || linux.start(from);
    linux.use(moving, 300);
    const short = linux.start(from);
    linux.use(short, 30);
    // What the first run collects during the check makes the check read both again.
    const move = () => {
      linux.end(short);
      linux.collect(from);
      linux.join(moving, to);
      linux.use(moving, 50);
    };
    const inside = seen === "by this check";
    if (!inside) move();
    assert.deepEqual(await read(inside ? [[4, move]] : []), { from: { usedMs: null, pages: 1 }, to: { usedMs: null, pages: 2 } }, seen);
    linux.advance(1_000);
    linux.use(from, 20);
    linux.use(to, 60);
    linux.use(moving, 70);
    assert.deepEqual(await read(), { from: { usedMs: 20, pages: 1 }, to: { usedMs: 130, pages: 2 } }, seen);
  }

  // The check reads it in the other run once, between readings that find it in its first run and then gone or back.
  for (const back of [false, true]) {
    const linux = smallLinux();
    const from = linux.start(null, { hold: "from" });
    const to = linux.start(null, { group: "own", hold: "to" });
    const worker = linux.start(from, { oldMs: 420 });
    const read = linux.sampler();
    await read();
    linux.advance(1_000);
    const leave = () => {
      linux.use(worker, 400);
      if (back) return linux.join(worker, from);
      linux.end(worker);
      linux.collect(from);
    };
    const left = back ? 2 : 1;
    assert.deepEqual(await read([[3, () => linux.join(worker, to)], [6, leave]]), { from: { usedMs: null, pages: left }, to: { usedMs: null, pages: 1 } }, `back ${back}`);
    linux.advance(1_000);
    linux.use(from, 20);
    linux.use(to, 60);
    assert.deepEqual(await read(), { from: { usedMs: 20, pages: left }, to: { usedMs: 60, pages: 1 } }, `back ${back}`);
  }
});

// A launcher that ends has collected its workers, so its own counters hold theirs already when it is collected in turn.
// A worker it did not collect is still missed.
test("a worker collected by a launcher that is collected in turn counts once", { skip: LINUX_ONLY }, async () => {
  for (const [oldMs, usedMs, collected] of [[420, 400, true], [0, 0, true], [420, 400, false]]) {
    const linux = smallLinux();
    const run = linux.start(null, { hold: "run" });
    const launcher = linux.start(run);
    const middle = linux.start(launcher);
    const worker = linux.start(middle, { oldMs });
    const read = linux.sampler();
    await read();
    linux.advance(1_000);
    linux.use(worker, usedMs);
    if (collected) linux.end(worker);
    else linux.vanish(worker);
    linux.collect(middle);
    linux.end(middle);
    linux.collect(launcher);
    linux.end(launcher);
    // The check reads the run and the ended launcher before the run collects it.
    assert.deepEqual(await read([[2, () => linux.collect(run)]]), { run: { usedMs: collected ? usedMs : null, pages: 1 } }, `${oldMs} ms, collected ${collected}`);
  }
});

// A program is known by its number and birth together, as Linux gives a number out again.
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

  // The run's launcher has ended by the last check. An unrelated program then takes its number, starts a worker and
  // ends while the scan is between the two, so the worker names as its parent a number the run once had.
  const again = smallLinux({ newestFirst: true });
  const waiting = again.start(null, { hold: "run" });
  const launcher = again.start(waiting);
  again.end(launcher);
  const readAgain = again.sampler();
  await readAgain();
  again.advance(1_000);
  again.collect(waiting);
  const other = again.start(null, { group: "own", pid: launcher.pid });
  again.use(again.start(other, { group: "own" }), 420);
  assert.deepEqual(await readAgain([[1, () => again.end(other)]]), { run: { usedMs: 0, pages: 1 } });
});

// A browser that closes ends before its pages do, so nobody in the run collects what they used. Nor does anybody when
// a parent has asked Linux to ignore its children's end, or the parent is outside the run.
test("a program whose last CPU nobody in its run collected leaves a dash and not a low figure", { skip: LINUX_ONLY }, async () => {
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

  const left = linux.start(null, { group: run.pid, oldMs: 420 });
  linux.join(left, run);
  // The second had used no CPU when it was last read, so only its page faults show that nobody collected it. The third
  // had, and a program the run did collect hides its page faults.
  for (const [oldMs, collects] of [[420, false], [0, false], [420, true]]) {
    const ignored = linux.start(run, { oldMs });
    linux.advance(1_000);
    await read();
    linux.advance(1_000);
    linux.use(ignored, 400);
    linux.vanish(ignored);
    if (collects) {
      const quick = linux.start(run);
      linux.use(quick, 20);
      linux.end(quick);
      linux.collect(run);
    }
    assert.deepEqual(await read(), { run: { usedMs: null, pages: 2 } }, `after ${oldMs} ms, ${collects}`);
  }
  linux.advance(1_000);
  linux.use(left, 400);
  linux.end(left);
  assert.deepEqual(await read(), { run: { usedMs: null, pages: 1 } });
  linux.advance(1_000);
  assert.deepEqual(await read(), { run: { usedMs: 0, pages: 1 } });
});

// `setsid` and a daemon's launcher start a program and end at once, which leaves it to a parent outside the run. A
// check reads a run's programs more than once, and can find the launcher only the first time.
test("a program whose launcher ends while a check reads them again stays with its run", { skip: LINUX_ONLY }, async () => {
  const linux = smallLinux();
  const run = linux.start(null, { hold: "run" });
  const launcher = linux.start(run, { oldMs: 30 });
  const read = linux.sampler();
  await read();
  linux.advance(1_000);
  const daemon = linux.start(launcher, { group: "own" });
  linux.use(daemon, 200);
  const end = () => {
    linux.end(launcher);
    linux.collect(run);
  };
  // The first three reads are of all three programs.
  assert.deepEqual(await read([[3, end]]), { run: { usedMs: 200, pages: 2 } });
  linux.advance(1_000);
  linux.use(daemon, 250);
  assert.deepEqual(await read(), { run: { usedMs: 250, pages: 2 } });
});

// A process may open only so many files at once, whatever the number of runs.
test("a check never reads more than 32 files at once, however many runs it reads again", { skip: LINUX_ONLY }, async () => {
  const linux = smallLinux();
  const runs = Array.from({ length: 6 }, (_, n) => {
    const run = linux.start(null, { hold: `run ${n}` });
    return [run, ...Array.from({ length: 39 }, () => linux.start(run))].map((p) => p.pid);
  });
  let open = 0;
  let most = 0;
  let reads = 0;
  const source = {
    ...linux.source,
    read: async (path) => {
      most = Math.max(most, ++open);
      reads++;
      await new Promise((resolve) => setImmediate(resolve));
      open--;
      return linux.source.read(path);
    },
  };
  const { rows } = await readLinuxProcPass(source, (scanned) => runs.map((pids) => scanned.filter((row) => pids.includes(row.pid))));
  assert.equal(rows.length, 240);
  assert.ok(reads >= 480, `${reads} reads`);
  assert.equal(most, 32);
});

test("a run whose programs never stop ending while they are read shows no CPU until they do, and holds up no other", { skip: LINUX_ONLY }, async () => {
  const linux = smallLinux();
  const run = linux.start(null, { hold: "run" });
  const other = linux.start(null, { group: "own", hold: "other" });
  const outer = linux.start(null, { group: "own", hold: "outer" });
  const inner = linux.start(outer, { group: "own", hold: "inner" });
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
  linux.use(inner, 310);
  const rest = { other: { usedMs: 250, pages: 1 }, outer: { usedMs: 0, pages: 1 }, inner: { usedMs: 310, pages: 1 } };
  assert.deepEqual(await read(churn), { run: { usedMs: null, pages: 1 }, ...rest });
  // The churn's own counters are no start to count from either.
  linux.advance(1_000);
  assert.equal((await read()).run.usedMs, null);
  linux.advance(1_000);
  linux.use(run, 70);
  assert.equal((await read()).run.usedMs, 70);
});

/*
 * Bounded check of whose CPU a reading counts, from the ask. A figure is never more than the run's own programs used
 * from the start of the last check to the end of this one, so nothing older and no other run's, and never less than they
 * used between the two, so CPU that nobody in the run collected cannot be left out of it. Two figures in a row never
 * count anything twice or leave anything out between them. Only what a program used that left the run before any check
 * read it may be missing, and one that moves is its first run's until a check reads it in the other. A dash shows only
 * where a program's CPU left the run uncollected, a program joined the run or left it for another, or another run's CPU
 * came or may have come into it.
 *
 * It does not ask for a dash there: a figure within those limits passes. That both runs show one when a program moves is
 * left to the test of such moves above. A run the app no longer holds has no reading to check.
 *
 * One run holds a sandboxed worker, its two parts, and a second run nested below it; an unrelated program stands beside
 * them. Between two checks each of them works, by an amount of its own, and the worker starts a new part, so an event
 * that ends, moves or collects a program always has CPU to lose or to count twice. The other part only waits, so that
 * nothing but its page faults shows whether it was collected. The rest have old CPU that would show if it were charged. A
 * program uses less CPU, or has fewer page faults, between two checks than what it started had before: with more of
 * both, its collector's gain could hide that another had left its CPU with nobody, which the panel cannot see.
 *
 * The rules depend only on the order of events and reads, and three events put a program's work, its end and its
 * collection anywhere around a check or a read, so the sampler itself is run over every such order instead of a model
 * of it: any three events between three checks, and any two with one or both inside the second check, before every
 * read that check makes, with the reads oldest first and newest first. Time stands still during a check, so how the
 * moments of its reads change a rate is left to the test of CPU over time in usage.test.mjs.
 */
const EVENTS = {
  "worker works": (l, p) => l.use(p.worker, 300),
  "part works": (l, p) => l.use(p.part, 500),
  "nested part works": (l, p) => l.use(p.nestedPart, 700),
  "worker starts a part": (l, p) => p.worker.ended || l.use(l.start(p.worker), 900),
  "waiting part ends and is collected": (l, p) => { l.end(p.waiting); l.collect(p.worker); },
  "part moves to the nested run": (l, p) => l.join(p.part, p.nested),
  "waiting part works and ends uncollected": (l, p) => { l.use(p.waiting, 400); l.vanish(p.waiting); },
  "part ends": (l, p) => l.end(p.part),
  "part ends uncollected": (l, p) => l.vanish(p.part),
  "nested part ends": (l, p) => l.end(p.nestedPart),
  "worker collects": (l, p) => l.collect(p.worker),
  "nested run collects": (l, p) => l.collect(p.nested),
  "run collects": (l, p) => l.collect(p.run),
  "worker ends": (l, p) => l.end(p.worker),
  "nested run ends": (l, p) => l.end(p.nested),
  "unrelated joins and works": (l, p) => { l.join(p.unrelated, p.run); l.use(p.unrelated, 1_100); },
};

/** Runs three checks with these events before, inside and after the second; null if that made too few reads for one. */
async function wrongReadings({ before = [], inside = [], after = [], newestFirst = false }) {
  const linux = smallLinux({ newestFirst });
  const run = linux.start(null, { hold: "run" });
  const unrelated = linux.start(null, { group: "own", oldMs: 7_000 });
  const worker = linux.start(run, { group: "own", oldMs: 5_000 });
  const part = linux.start(worker, { oldMs: 2_000 });
  const nested = linux.start(worker, { group: "own", hold: "nested", oldMs: 4_000 });
  const nestedPart = linux.start(nested, { group: "own", oldMs: 1_000 });
  const programs = { run, unrelated, worker, part, nested, nestedPart, waiting: linux.start(worker) };
  const happen = (name) => EVENTS[name](linux, programs);
  const work = () => {
    linux.advance(500);
    [run, unrelated, worker, part, nested, nestedPart].forEach((p, n) => linux.use(p, 10 * 2 ** n));
    if (!worker.ended) linux.use(linux.start(worker), 640);
  };

  const sample = linux.sampler();
  const checks = [];
  const check = async (happens) => {
    linux.advance(500);
    const start = linux.account();
    const runs = await sample(happens);
    checks.push({ start, runs, end: linux.account() });
  };
  await check();
  work();
  before.forEach(happen);
  await check(inside.map(([at, name]) => [at, () => happen(name)]));
  if (linux.waiting()) return null;
  work();
  after.forEach(happen);
  await check();

  const wrong = [];
  let readings = 0;
  // What the readings from one check to another may add up to.
  const compare = (id, usedMs, from, to, label) => {
    const most = to.end.used[id] - from.start.used[id];
    const unread = to.end.unread[id] - from.start.unread[id];
    const least = to.start.used[id] - from.end.used[id] - unread;
    if (usedMs > most || usedMs < least) wrong.push({ label, id, usedMs, least, most });
  };
  for (const id of ["run", "nested"]) {
    const [first, second, third] = checks;
    const reading = (at) => at.runs[id] && at.runs[id].usedMs;
    for (const [from, to] of [[first, second], [second, third]]) {
      const usedMs = reading(to);
      if (usedMs === undefined) continue;
      if (usedMs !== null) {
        readings++;
        compare(id, usedMs, from, to, `check ${checks.indexOf(to) + 1}`);
      } else if (to.end.unclear[id] === from.start.unclear[id]) wrong.push({ label: `check ${checks.indexOf(to) + 1}`, id, usedMs });
    }
    if (typeof reading(second) === "number" && typeof reading(third) === "number") compare(id, reading(second) + reading(third), first, third, "both");
  }
  return { wrong, readings };
}

test("bounded check: a figure counts what a run's own programs used since the last check once, and a dash shows only where that is unclear", { skip: LINUX_ONLY }, async (t) => {
  // Each sampler keeps its readings on a timer for 20 s, which would hold every order's at once.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let checked = 0;
  let readings = 0;
  const wrong = [];
  const tryOrder = async (order) => {
    const found = await wrongReadings(order);
    t.mock.timers.runAll();
    if (!found) return false;
    checked++;
    readings += found.readings;
    if (found.wrong.length) wrong.push({ order, wrong: found.wrong });
    return true;
  };
  const names = Object.keys(EVENTS);
  for (const a of names) for (const b of names) {
    // The order of the reads decides nothing while nothing happens between them.
    for (const c of names) {
      await tryOrder({ before: [a, b, c] });
      await tryOrder({ before: [a, b], after: [c] });
      await tryOrder({ before: [a], after: [b, c] });
      await tryOrder({ after: [a, b, c] });
    }
    for (const newestFirst of [false, true]) {
      // The scan makes no read at the first place where an event does not happen, nor at any later one.
      for (let at = 0; await tryOrder({ before: [a], inside: [[at, b]], newestFirst }); at++);
      for (let at = 0; await tryOrder({ inside: [[at, a]], after: [b], newestFirst }); at++) {
        for (let then = at; await tryOrder({ inside: [[at, a], [then, b]], newestFirst }); then++);
      }
    }
  }
  t.diagnostic(`${checked} orders, ${readings} readings`);
  assert.equal(wrong.length, 0, `${wrong.length} of ${checked} orders read wrong, such as ${JSON.stringify(wrong.slice(0, 3), null, 1)}`);
  assert.ok(readings > 2 * checked, `${readings} readings in ${checked} orders`);
});
