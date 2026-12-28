import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createUsageSampler, namedByHelper } from "../proc-usage.ts";
import { HELPER_RUNS_KEY, PACE_KEY } from "../words.ts";
import { cleanUp } from "./clean-up.mjs";
import { until } from "./helper-fixtures.mjs";
import { serverContext } from "./paired-fixtures.mjs";
import { RUNNER_BYTES, placedByHelper } from "./placed-run.mjs";
import { LINUX_ONLY, smallLinux } from "./proc-fixtures.mjs";

// Asked for: a heavy run that only keeps a place for work done elsewhere shows that work's CPU and memory, as an option
// the person turns on, "disabled by default". Its plan counts only a program that Infinitary's helper script names and
// that started the run; anything else reads as it did before.

const HELPER = ["/bin/sh", "/opt/infinitary/scripts/heavy-run-hold.sh"];

/** A run that keeps a place for `runner`: the line's program, then the helper, which names the runner. */
function placed(linux, runner, { run = "a", name = "sh", argv = [...HELPER, String(runner.pid)] } = {}) {
  const leader = linux.start(runner, { hold: run, group: "own" });
  const helper = linux.start(leader, { name, argv });
  linux.launch(run, helper);
  return { leader, helper };
}

const commandLines = (linux) => linux.asked.filter((path) => path.endsWith("/cmdline"));

test("a placeholder run reads as its own programs until the option is on, then as the named program and all it started", { skip: LINUX_ONLY }, async () => {
  const linux = smallLinux();
  const runner = linux.start();
  const app = linux.start(runner, { group: "own" });
  const { helper } = placed(linux, runner);
  const read = linux.sampler();
  const later = () => {
    linux.advance(1_000);
    linux.use(runner, 100);
    linux.use(app, 400);
    return read();
  };

  await read();
  assert.deepEqual(await later(), { a: { usedMs: 0, pages: 2 } });
  assert.deepEqual(commandLines(linux), []);

  read.setHelperRuns(true);
  assert.deepEqual(await later(), { a: { usedMs: null, pages: 4 } });
  assert.deepEqual(await later(), { a: { usedMs: 500, pages: 4 } });
  assert.deepEqual(await later(), { a: { usedMs: 500, pages: 4 } });
  assert.deepEqual(commandLines(linux), [`/proc/${helper.pid}/cmdline`]);

  read.setHelperRuns(false);
  assert.deepEqual(await later(), { a: { usedMs: null, pages: 2 } });
  assert.deepEqual(await later(), { a: { usedMs: 0, pages: 2 } });
  assert.deepEqual(commandLines(linux), [`/proc/${helper.pid}/cmdline`]);
});

test("an idle placeholder run reads no CPU with the option on", { skip: LINUX_ONLY }, async () => {
  const linux = smallLinux();
  const runner = linux.start();
  placed(linux, runner);
  const bystander = linux.start();
  const read = linux.sampler({ helperRuns: true });

  await read();
  linux.advance(1_000);
  linux.use(bystander, 400);
  assert.deepEqual(await read(), { a: { usedMs: 0, pages: 3 } });
});

const MISMATCHES = [
  ["the helper goes by another name", { argv: (runner) => [HELPER[0], "/opt/infinitary/scripts/heavy-run-keep.sh", String(runner.pid)] }],
  ["another shell runs the script", { argv: (runner) => ["/bin/bash", HELPER[1], String(runner.pid)] }],
  ["the helper names nobody, as for a place in its caller's own group", { argv: () => HELPER }],
  ["the first program is not sh", { name: "node", unread: true }],
  ["the named program has ended", { argv: () => [...HELPER, "99999"] }],
  ["the named program did not start the run", { stranger: true }],
];

for (const [what, { argv, name, unread, stranger }] of MISMATCHES) {
  test(`a placeholder run reads as before when ${what}`, { skip: LINUX_ONLY }, async () => {
    const linux = smallLinux();
    const runner = linux.start();
    const other = linux.start();
    const words = argv?.(runner) ?? [...HELPER, String((stranger ? other : runner).pid)];
    placed(linux, runner, { name, argv: words });
    const read = linux.sampler({ helperRuns: true });

    await read();
    linux.advance(1_000);
    linux.use(runner, 100);
    linux.use(other, 100);
    assert.deepEqual(await read(), { a: { usedMs: 0, pages: 2 } });
    if (unread) assert.deepEqual(commandLines(linux), []);
  });
}

test("a first program whose number went to another program has no command line read", { skip: LINUX_ONLY }, async () => {
  const linux = smallLinux();
  const runner = linux.start();
  const { leader, helper } = placed(linux, runner);
  linux.end(helper);
  linux.collect(leader);
  linux.advance(1_000);
  linux.start(leader, { pid: helper.pid, name: "sh", argv: [...HELPER, String(runner.pid)] });
  const read = linux.sampler({ helperRuns: true });

  assert.deepEqual(await read(), { a: { usedMs: null, pages: 2 } });
  assert.deepEqual(commandLines(linux), []);
});

test("a number the named program left to another program during a scan counts nothing", { skip: LINUX_ONLY }, async () => {
  // Newest first, so the line's program is read with the runner as its parent before the runner's number changes hands.
  const linux = smallLinux({ newestFirst: true });
  const runner = linux.start();
  placed(linux, runner);
  const read = linux.sampler({ helperRuns: true });
  assert.deepEqual(await read(), { a: { usedMs: null, pages: 3 } });

  linux.advance(1_000);
  const reuse = () => {
    linux.end(runner);
    linux.start(undefined, { pid: runner.pid });
  };
  assert.equal((await read([[2, reuse]])).a.pages, 2);
  assert.equal(linux.waiting(), 0);
});

test("once the named program ends, the run keeps what its own group started and lets the rest go", { skip: LINUX_ONLY }, async () => {
  const linux = smallLinux();
  const runner = linux.start();
  linux.start(runner, { group: "own" });
  const { helper } = placed(linux, runner);
  const worker = linux.start(helper);
  // Left the run's group and then lost its parent: it stays with the run it was last seen in.
  linux.start(worker, { group: "own" });
  const read = linux.sampler({ helperRuns: true });
  assert.equal((await read()).a.pages, 6);

  linux.end(worker);
  linux.collect(helper);
  linux.end(runner);
  linux.advance(1_000);

  assert.equal((await read()).a.pages, 3);
});

test("another run keeps its own programs, and a program two runs name counts for neither", { skip: LINUX_ONLY }, async () => {
  for (const [names, pages] of [
    // The inner run's caller is below the outer run's, so each counts its own caller and nothing twice.
    ["each its own caller", { a: 3, b: 3 }],
    ["both the outer caller", { a: 2, b: 2 }],
  ]) {
    const linux = smallLinux();
    const outer = linux.start();
    const inner = linux.start(outer, { group: "own" });
    placed(linux, outer);
    placed(linux, inner, { run: "b", ...(names === "both the outer caller" && { argv: [...HELPER, String(outer.pid)] }) });
    const read = linux.sampler({ helperRuns: true });

    const readings = await read();
    assert.deepEqual({ a: readings.a.pages, b: readings.b.pages }, pages, names);
  }

  // A run that is measured as usual stays itself below a placeholder's caller.
  const linux = smallLinux();
  const caller = linux.start();
  placed(linux, caller);
  const build = linux.start(caller, { hold: "b", group: "own" });
  linux.start(build);
  const readings = await linux.sampler({ helperRuns: true })();
  assert.deepEqual({ a: readings.a.pages, b: readings.b.pages }, { a: 3, b: 2 });
});

test("bounded check: only the helper's own command line names a program", () => {
  const shells = ["/bin/sh", "/bin/bash", "sh", ""];
  const scripts = [
    ["/a/scripts/heavy-run-hold.sh", true], ["heavy-run-hold.sh", true], ["/a/my-heavy-run-hold.sh", false],
    ["/a/heavy-run-hold.sh.bak", false], ["/a/heavy-run-hold.sh/x", false], ["", false],
  ];
  const numbers = [["4242", 4242], ["2", 2], ["1"], ["0"], ["-7"], ["12a"], ["1.5"], [" 12"], ["012"], [""], ["9".repeat(20)]];
  const rests = [[], ["4243"], [""]];
  const line = (words) => words.map((word) => `${word}\0`).join("");
  let cases = 0;
  for (const shell of shells) {
    for (const [script, helper] of scripts) {
      assert.equal(namedByHelper(line([shell, script])), undefined);
      for (const [number, pid] of numbers) {
        for (const rest of rests) {
          cases++;
          const expected = shell === "/bin/sh" && helper && rest.length === 0 ? pid : undefined;
          assert.equal(namedByHelper(line([shell, script, number, ...rest])), expected, JSON.stringify([shell, script, number, ...rest]));
        }
      }
    }
  }
  assert.equal(cases, 4 * 6 * 11 * 3);
  assert.equal(namedByHelper(""), undefined);
});

/*
 * Every small tree of programs: numbers 100 on, each started by init or by one before it, each in its starter's group or
 * a group of its own. Some lead held runs, each run has a first program in its group, and that program's helper line
 * names any program or none.
 */
const FIRST = 100;
function* trees(size) {
  const from = (at, parents) => at === size ? [parents] : [-1, ...parents.keys()].flatMap((parent) => from(at + 1, [...parents, parent]));
  yield* from(0, []);
}
function* grouped(parents, leaders) {
  const from = (at, group) => {
    if (at === parents.length) return [group];
    const own = [...group, at];
    if (leaders.includes(at) || parents[at] === -1) return from(at + 1, own);
    return [...from(at + 1, own), ...from(at + 1, [...group, group[parents[at]]])];
  };
  yield* from(0, []);
}
const product = (lists) => lists.reduce((all, list) => all.flatMap((chosen) => list.map((each) => [...chosen, each])), [[]]);

/** The run that counts each program, worked out from the tree alone. `names` holds what each run's helper names. */
function owners({ parents, group, runs, reused = [], plain = false }) {
  const above = (high, low) => parents[low] !== -1 && (parents[low] === high || above(high, parents[low]));
  const counts = runs.map(({ first, name }) => name !== null && !plain && !reused.includes(first) && !reused.includes(name) && above(name, first));
  const owner = (program) => {
    const led = runs.findIndex(({ leader }) => leader === group[program]);
    if (led >= 0) return led;
    const claims = runs.flatMap(({ name }, run) => counts[run] && name === program ? [run] : []);
    if (claims.length === 1) return claims[0];
    return parents[program] === -1 ? null : owner(parents[program]);
  };
  return parents.map((_, program) => owner(program));
}

/** A panel's sampler over whatever `world` says at each reading; a program's bytes are one bit, so a sum names its programs. */
function reader(helperRuns) {
  let world;
  let time = 0;
  const lines = [];
  const stat = (pid, comm, parent, group, born) => `${pid} (${comm}) S ${parent} ${group} 0 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 ${born} 0 0\n`;
  const sampler = createUsageSampler({
    platform: () => "linux",
    now: () => time,
    intervalMs: 1_000,
    readHolds: async () => world.holds,
    readProcPass: async () => ({ rows: world.rows, began: time, bootAt: null }),
    readProc: async (path) => {
      const pid = Number(path.split("/")[2]);
      if (path.endsWith("/cmdline")) {
        lines.push(pid);
        return [...HELPER, String(world.named.get(pid)), ""].join("\0");
      }
      const row = world.rows.find((each) => each.pid === pid);
      if (!row) throw new Error("gone");
      // A reused number: the program that has it now was born later than the one the app or the line saw.
      const born = Number(row.started.slice("linux:".length)) + (world.reused.includes(pid - FIRST) ? 1 : 0);
      return stat(pid, world.plain ? "node" : "sh", row.parent ?? 1, row.group, born);
    },
  });
  sampler.setHelperRuns(helperRuns);
  return {
    lines,
    async read(next) {
      world = next;
      time += 1_000;
      const { runs } = await sampler.sample();
      return world.holds.map(({ id }) => runs[id].memoryBytes);
    },
  };
}

let serial = 0;
/** What the sampler is given of a tree; `present` leaves programs out, and their children go to init. */
function world({ parents, group, runs, reused = [], plain = false }, { ids, present = () => true } = {}) {
  const rows = parents.flatMap((parent, at) => present(at) ? [{
    pid: FIRST + at, group: FIRST + group[at], started: `linux:${at + 10}`, seenAt: 0, residentBytes: 1 << at,
    ...(parent >= 0 && present(parent) ? { parent: FIRST + parent } : {}),
  }] : []);
  const holds = runs.map(({ leader, first }, run) => ({
    id: ids?.[run] ?? `run-${serial++}`, pid: FIRST + leader, started: `linux:${leader + 10}`,
    launch: { pid: FIRST + first, started: `linux:${first + 10}` },
  }));
  const named = new Map(runs.map(({ first, name }) => [FIRST + first, FIRST + (name ?? -FIRST + 1)]));
  return { rows, holds, named, reused, plain };
}

const bytes = (tree, expected) => tree.runs.map((_, run) => expected.reduce((sum, owner, at) => owner === run ? sum + (1 << at) : sum, 0));

/** Each tree of `size` programs with `count` runs, under every choice of first and named programs. */
function* cases(size, count) {
  const at = [...Array(size).keys()];
  for (const parents of trees(size)) {
    for (const leaders of product(Array(count).fill(at))) {
      if (new Set(leaders).size !== count) continue;
      for (const group of grouped(parents, leaders)) {
        const each = leaders.map((leader) => at.filter((program) => group[program] === leader)
          .flatMap((first) => [null, ...at].map((name) => ({ leader, first, name }))));
        for (const runs of product(each)) yield { parents, group, runs };
      }
    }
  }
}

test("bounded check: each program counts for at most one run, and a named one only while it started the run's first program", { timeout: 120_000 }, async () => {
  const panel = reader(true);
  let tried = 0;
  for (const [size, count] of [[5, 1], [4, 2]]) {
    for (const tree of cases(size, count)) {
      tried++;
      assert.deepEqual(await panel.read(world(tree)), bytes(tree, owners(tree)), JSON.stringify(tree));
    }
  }
  assert.ok(tried > 50_000, `${tried} cases`);
});

test("bounded check: a command line is read only while the option is on, only for a run's first program named sh, and once", { timeout: 120_000 }, async () => {
  const on = reader(true);
  const off = reader(false);
  let tried = 0;
  for (const tree of cases(4, 1)) {
    for (const reused of [[], [0], [1], [2], [3]]) {
      for (const plain of [false, true]) {
        tried++;
        const given = { ...tree, reused, plain };
        const seen = world(given);
        const [{ first }] = tree.runs;
        on.lines.length = 0;
        const expected = bytes(given, owners(given));
        assert.deepEqual(await on.read(seen), expected, JSON.stringify(given));
        assert.deepEqual(await on.read(seen), expected, JSON.stringify(given));
        assert.deepEqual(on.lines, plain || reused.includes(first) ? [] : [FIRST + first], JSON.stringify(given));
        const unnamed = { ...tree, runs: tree.runs.map((run) => ({ ...run, name: null })) };
        assert.deepEqual(await off.read(seen), bytes(tree, owners(unnamed)), JSON.stringify(given));
      }
    }
  }
  assert.deepEqual(off.lines, []);
  assert.ok(tried > 5_000, `${tried} cases`);
});

test("bounded check: when a program ends and a name stops counting, the run reads as with the option off", { timeout: 120_000 }, async () => {
  const on = reader(true);
  const off = reader(false);
  let tried = 0;
  for (const tree of cases(5, 1)) {
    const [{ leader, first, name }] = tree.runs;
    if (name === null) continue;
    for (let gone = 0; gone < 5; gone++) {
      if (gone === leader) continue;
      // The name still counts when its program is left above the first program.
      let at = gone === first ? -1 : tree.parents[first];
      while (at !== -1 && at !== gone && at !== name) at = tree.parents[at];
      if (at === name && name !== gone) continue;
      tried++;
      const before = world(tree);
      const after = world(tree, { ids: before.holds.map(({ id }) => id), present: (program) => program !== gone });
      await on.read(before);
      await off.read(before);
      assert.deepEqual(await on.read(after), await off.read(after), JSON.stringify({ ...tree, gone }));
    }
  }
  assert.ok(tried > 5_000, `${tried} cases`);
});

test("through the panel's server, a real placed run reads as the work only while the saved option is on", { skip: LINUX_ONLY, timeout: 60_000 }, async (t) => {
  const data = await mkdtemp(join(tmpdir(), "queue-placed-data-"));
  cleanUp(t, () => rm(data, { recursive: true, force: true }));
  await mkdir(join(data, "load"));
  const previous = process.env.INFINITARY_DATA;
  process.env.INFINITARY_DATA = data;
  let server;
  try {
    server = await import("../server.ts?placed");
  } finally {
    if (previous === undefined) delete process.env.INFINITARY_DATA;
    else process.env.INFINITARY_DATA = previous;
  }
  const { hold } = await placedByHelper(t);
  await writeFile(join(data, "load", "holds.json"), JSON.stringify([hold]));
  const { context, store } = serverContext({ [PACE_KEY]: { seconds: 1 } });
  const measured = () => until(async () => {
    const reading = (await server.actions.usage(undefined, context)).runs.a;
    return reading.cpu !== null && reading;
  });

  const before = await measured();
  assert.ok(before.memoryBytes < RUNNER_BYTES, `${before.memoryBytes} bytes before the option is on`);
  assert.ok(before.cpu < 0.1, `${before.cpu} processors before the option is on`);

  store.set(HELPER_RUNS_KEY, true);
  const on = await measured();
  assert.ok(on.memoryBytes > RUNNER_BYTES, `${on.memoryBytes} bytes with the option on`);
  // The runner spins for 30 ms of each 50.
  assert.ok(on.cpu > 0.2, `${on.cpu} processors with the option on`);

  store.set(HELPER_RUNS_KEY, false);
  const after = await measured();
  assert.ok(after.memoryBytes < RUNNER_BYTES, `${after.memoryBytes} bytes once it is off again`);
  assert.ok(after.cpu < 0.1, `${after.cpu} processors once it is off again`);
});
