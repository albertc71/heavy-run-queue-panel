import assert from "node:assert/strict";
import test from "node:test";
import { createWindowsUse } from "../helper/windows-use.mjs";

// Asked for: a paired Windows computer's runs show the CPU and RAM they really use. Infinitary's log names no program
// there, so the sender matches each run to its Windows job by time. The jobs here are made up; the PowerShell that lists
// the real ones runs on Windows alone.

const SECOND = 1_000;
const START = Date.parse("2026-01-15T12:30:00.000Z");
const FILETIME_EPOCH_MS = 11_644_473_600_000;
const MB = 2 ** 20;

/**
 * A Windows computer whose clock moves only when told. A program group is born, gets its job at `made`, and ends at
 * `end`; a run's first line is written `save` after its job is made, and its last one `lag` after its end. Each uses its own
 * `cpu`, and as many MB as its `size` says, so a reading tells whose it is. A shell's command begins
 * with it, and what a run runs begins at its first line. Since the first listing, the names are looked
 * at ten times a second.
 */
function computer(groups, beside = {}) {
  let at = START;
  const time = (seconds) => START + seconds * SECOND;
  const keys = new Map(groups.map((group) => [group, `${group.number}-${BigInt(time(group.born) + FILETIME_EPOCH_MS) * 10_000n}`]));
  const keyOf = (group) => keys.get(group);
  const LOOK_MS = 100;
  let openedAt;
  /** The looks around a time: the last one before it and the first one from it on. */
  const seenAround = (made) => {
    const looks = Math.ceil((made - openedAt) / LOOK_MS);
    return looks > 0 ? [openedAt + (looks - 1) * LOOK_MS, openedAt + looks * LOOK_MS] : [null, openedAt];
  };
  const there = ({ made, end = Infinity }) => time(made) <= at && at < time(end);
  const reader = {
    list: async () => {
      openedAt ??= at;
      return { ...beside, ...Object.fromEntries(groups.filter(there).map((group) => [keyOf(group), [
      (at - time(group.made)) * 10_000 * (group.cpu ?? 0), group.size * MB,
      groups.filter((other) => other.inside === group.number && there(other)).map(keyOf),
        ...seenAround(time(group.made)), group.id ? time(group.made + (group.save ?? 0)) <= at ? time(group.made + (group.save ?? 0)) : null : time(group.born),
      ]])) };
    },
    close() {},
  };
  const use = createWindowsUse({ reader, now: () => at, clock: () => at });
  return {
    /** What the sender would send `seconds` after the start, by run id. */
    async sampleAt(seconds) {
      at = time(seconds);
      const listed = groups.filter(({ id, made, end = Infinity, lag = 2, save = 0 }) => id && time(made + save) <= at && at < time(end + lag));
      // Jobs come in no order, so the runs' own must not help to tell them apart.
      const runs = listed.map(({ id }) => ({ id, state: "running" })).reverse();
      const startedAt = new Map(listed.map(({ id, made, save = 0 }) => [id, time(made + save)]));
      const sent = await use.sample({ runs, startedAt, loggedAt: at, verified: true });
      // Without runs the listing is not waited for, and here it must end before the clock moves on.
      if (!runs.length) await new Promise(setImmediate);
      return sent?.runs ?? {};
    },
  };
}
const sizes = (runs) => Object.fromEntries(Object.entries(runs).map(([id, { memoryBytes }]) => [id, memoryBytes / MB]));

test("a run's CPU covers the time since the last reading, and its memory is what its job holds now", async () => {
  const { sampleAt } = computer([
    { number: 40, born: -600, made: -600, size: 9 },
    { number: 100, born: 0.5, made: 1, size: 300, cpu: 1.5, id: "build", inside: 40 },
  ]);
  await sampleAt(2);
  assert.deepEqual(await sampleAt(7), { build: { cpu: 1.5, windowMs: 5_000, memoryBytes: 300 * MB } });
});

test("runs already running when the sender starts are read too, beside shells that are no run", async () => {
  const { sampleAt } = computer([
    { number: 40, born: -900, made: -900, size: 9 },
    { number: 41, born: -81, made: -81, size: 8 },
    { number: 100, born: -80, made: -79, size: 300, id: "build", inside: 41 },
    { number: 101, born: -40, made: -39, size: 200, id: "test" },
  ]);
  await sampleAt(0);
  assert.deepEqual(sizes(await sampleAt(5)), { build: 300, test: 200 });
});

test("two runs that started at one moment have no reading until one of them ends", async () => {
  const { sampleAt } = computer([
    { number: 100, born: 0.2, made: 1, size: 300, id: "build", end: 12 },
    { number: 101, born: 0.3, made: 1.05, size: 200, id: "test" },
  ]);
  for (const seconds of [0, 2, 7]) assert.deepEqual(await sampleAt(seconds), {}, `after ${seconds} s`);
  for (const seconds of [12.5, 17.5]) await sampleAt(seconds);
  assert.deepEqual(sizes(await sampleAt(22.5)), { test: 200 });
});

test("a run has its reading beside programs that began shortly before or after it", async () => {
  const run = { number: 100, born: 30.5, made: 31, size: 300, id: "build" };
  const beside = async (other, times) => {
    const { sampleAt } = computer([other, run]);
    let last;
    for (const seconds of times) last = await sampleAt(seconds);
    return sizes(last).build;
  };
  assert.equal(await beside({ number: 40, born: 2, made: 2, size: 9 }, [25, 30, 35, 40]), 300, "a shell from before");
  assert.equal(await beside({ number: 101, born: 33, made: 34, size: 200, id: "test" }, [25, 30, 35, 40]), 300, "a run that began after its line");
  assert.equal(await beside({ number: 101, born: 30.4, made: 32.5, size: 200, id: "test" }, [25, 30, 35, 40]), 300, "a run that was let in later");
});

// Found on Windows 11: of nine runs that began within seconds of each other, six had no reading while they ran.
test("a run that starts moments after two others has its reading, though those two cannot be told apart", async () => {
  const { sampleAt } = computer([
    { number: 100, born: 0.2, made: 1.03, size: 300, id: "build" },
    { number: 101, born: 0.3, made: 1.06, size: 200, id: "test" },
    { number: 102, born: 0.4, made: 1.32, size: 100, id: "lint" },
    { number: 103, born: 0.5, made: 1.64, size: 50, id: "docs" },
  ]);
  await sampleAt(0);
  await sampleAt(4);
  assert.deepEqual(sizes(await sampleAt(9)), { lint: 100, docs: 50 });
});

// The helper's guide: the queue is sent on every change. Windows' first PowerShell can take many seconds to answer.
test("jobs that are slow to come hold the queue back for a second at most", async () => {
  const use = createWindowsUse({ reader: { list: () => new Promise(() => {}), close() {} } });
  const began = performance.now();
  assert.equal(await use.sample({ runs: [{ id: "build" }], startedAt: new Map(), loggedAt: Date.now(), verified: true }), undefined);
  assert.ok(performance.now() - began < 1_500);
});

// The helper's guide: the queue is sent on every change. What runs use is only added to it.
test("a listing that fails, or names a job that is no program's, never stops the queue", async () => {
  const failing = createWindowsUse({ reader: { list: async () => { throw new Error("spawn UNKNOWN"); }, close() {} } });
  assert.equal(await failing.sample({ runs: [{ id: "build" }], startedAt: new Map(), loggedAt: Date.now(), verified: true }), undefined);
  const { sampleAt } = computer([{ number: 100, born: 0.5, made: 1, size: 300, id: "build" }], { "of-another-kind": [0, MB, [], null, START, null] });
  await sampleAt(2);
  assert.deepEqual(sizes(await sampleAt(7)), { build: 300 });
});

// Formal verification rule, from "each run shows the CPU and RAM it actually uses": a reading a run is given is always
// its own, never another run's or a shell's, however they start, overlap and end.
test("bounded check: no order of two runs and a shell gives a run another's reading", async () => {
  const LIVES = [1, 6, 60];
  let cases = 0;
  let given = 0;
  for (const first of [0, 2.4]) for (const asks of [0.2, 3, 130]) for (const life of LIVES) {
    for (const after of [-3, -1, -0.15, 0, 0.05, 1, 3]) for (const otherAsks of [0.2, 3]) for (const otherLife of LIVES) {
      // The last shell waited behind the first run's slow save, so its job came just after that run's line.
      for (const save of [0, 2]) for (const shell of [undefined, -0.5, 0.5, 2, "waited"]) for (const shellLife of shell === undefined ? [0] : [1.5, 60]) {
        for (const inside of shell === undefined ? [undefined] : [undefined, 40]) for (const lookFrom of [0, 20]) {
          const made = 5 + first + Math.min(asks, 3);
          const line = made + save;
          const opened = shell === "waited" ? { born: line - 0.3, made: line + 0.04 } : { born: 5 + first + shell, made: 5 + first + shell };
          const groups = [
            { number: 100, born: made - asks, made, end: line + life, size: 100, id: "a", inside, save },
            { number: 101, born: 5 + first + after, made: 5 + first + after + otherAsks, end: 5 + first + after + otherAsks + otherLife, size: 101, id: "b", save: 0.5 },
            ...(shell === undefined ? [] : [{ number: 40, ...opened, end: opened.made + shellLife, size: 40 }]),
          ];
          const { sampleAt } = computer(groups);
          // The queue is sent every 5 seconds, and here also on a change 1 second later.
          for (const seconds of [0, 5, 6, 10, 11, 15, 16, 20, 21, 25].map((later) => lookFrom + later)) {
            for (const [id, size] of Object.entries(sizes(await sampleAt(seconds)))) {
              if (size !== { a: 100, b: 101 }[id]) assert.fail(`${id} got the reading of ${size} at ${seconds} s: ${JSON.stringify(groups)}`);
              given++;
            }
          }
          cases++;
        }
      }
    }
  }
  assert.equal(cases, 2 * 3 * 2 * 3 * 7 * 2 * 3 * 2 * (1 + 4 * 2 * 2));
  assert.ok(given > cases, `only ${given} readings in ${cases} orders`);
});
