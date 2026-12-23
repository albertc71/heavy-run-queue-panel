import assert from "node:assert/strict";
import test from "node:test";
import { byTask, createPaceClock, keepUnchanged, keptReading, longestMs, parseLiveUsage, sections, shownReading } from "../line.ts";
import { rowAge, staleLabel } from "../words.ts";

const joined = Date.parse("2026-01-15T11:48:00.000Z");
const demand = { cpu: 2, memoryBytes: 2 ** 30 };
const run = (id, taskId, at) => ({ id, taskId, state: "waiting", joined: at, demand });

test("grouping keeps every run in saved order", () => {
  const runs = [run("a1", "A", joined), run("b1", "B", joined + 1), run("a2", "A", joined + 2), run("c1", "C", joined + 3)];
  const groups = byTask(runs);
  assert.deepEqual(groups.map((group) => group.taskId), ["A", "B", "C"]);
  assert.deepEqual(groups[0].runs.map((item) => item.id), ["a1", "a2"]);
  assert.deepEqual(groups.flatMap((group) => group.runs).map((item) => item.id), ["a1", "a2", "b1", "c1"]);
  assert.equal(groups.flatMap((group) => group.runs).length, runs.length);
  const split = sections(runs);
  assert.equal(split.waiting.length, runs.length);
  assert.equal(split.live.length, 0);
});

test("a row's time is the longest wait in the group, shortened", () => {
  const now = joined + 75 * 60_000;
  const runs = [run("late", "A", joined + 60 * 60_000), run("early", "A", joined)];
  assert.equal(longestMs(runs, now), 75 * 60_000);
  assert.equal(rowAge(runs, now), "1h");
});

test("a reading slightly ahead of this window still shows, and a corrupt one does not", () => {
  const ahead = shownReading({ at: Date.now() + 30_000, runs: [run("a", "A", joined)] });
  assert.equal("runs" in ahead, true);
  assert.equal(ahead.runs.length, 1);
  const corrupt = shownReading({ at: "later", runs: [] });
  assert.equal(corrupt.unreadable, true);
  assert.equal(shownReading(null), null);
});

test("Last read at appears only after two minutes", () => {
  const now = joined + 10 * 60_000;
  assert.equal(staleLabel(now - 60_000, now), undefined);
  assert.equal(staleLabel(now - 2 * 60_000, now), undefined);
  assert.match(staleLabel(now - 2 * 60_000 - 1, now), /^Last read at /);
});

// Approved plan: Last read at names when a reading was taken, so a saved value that is not a reading has none.
test("a saved value that is not a reading shows no Last read at", () => {
  const now = joined + 10 * 60_000;
  for (const value of [{ at: "later", runs: [] }, { runs: [] }, "not a reading"]) {
    const shown = shownReading(value);
    assert.equal(shown.unreadable, true);
    assert.equal(staleLabel(shown.at, now), undefined);
  }
  const failed = shownReading({ at: now - 5 * 60_000, unreadable: true });
  assert.match(staleLabel(failed.at, now), /^Last read at /);
});

test("an unchanged line under a minute old is not saved again", () => {
  const now = joined + 10 * 60_000;
  const runs = [run("a", "A", joined)];
  const stored = { at: now - 30_000, runs };
  const next = { at: now, runs };
  assert.equal(keptReading(stored, next), stored);
  assert.equal(keptReading({ at: now - 30_000, runs: [run("b", "B", joined)] }, next), undefined);
  assert.equal(keptReading({ at: now - 30_000, unreadable: true }, next), undefined);
  assert.equal(keptReading(stored, { at: now, unreadable: true }), undefined);
  const unread = { at: now - 30_000, unreadable: true };
  assert.equal(keptReading(unread, { at: now, unreadable: true }), unread);
  assert.equal(keptReading({ at: now - 60_000, runs }, next), undefined);
  assert.equal(keptReading(undefined, next), undefined);
});

// Asked for: each running run's real CPU and memory, never stale numbers shown as current; one malformed run in a
// reply must not stop the other runs drawing on either surface. A run's reading is the reply's own, so it can never
// outlive the reply it came in.
test("a usage reply keeps each well-formed run of its own time and each trend, and drops only the others", () => {
  const now = Date.parse("2026-01-15T12:00:00.000Z");
  const at = now - 1_200;
  const GB = 2 ** 30;
  const good = { cpu: 1.42, windowMs: 2004, memoryBytes: 3 * GB, at };
  const firstReading = { cpu: null, windowMs: null, memoryBytes: GB, at };
  const trend = [{ at: at - 2004, cpu: null, memoryBytes: 3 * GB }, { at, cpu: 1.42, memoryBytes: 3 * GB }];
  const reply = {
    at,
    supported: true,
    runs: {
      good,
      firstReading,
      stale: { ...good, at: now - 6_000 },
      earlier: { ...good, at: at - 1 },
      ahead: { ...good, at: now + 1_000 },
      negative: { ...good, cpu: -0.5 },
      noWindow: { ...good, windowMs: null },
      longWindow: { ...good, windowMs: 9_000 },
      text: { ...good, memoryBytes: "3 GB" },
      missing: null,
    },
    history: {
      good: trend,
      notList: { 0: trend[0] },
      badPoint: [trend[0], { at, cpu: "1.42", memoryBytes: 3 * GB }],
      backwards: [trend[1], trend[0]],
      negative: [{ ...trend[1], memoryBytes: -1 }],
    },
  };
  assert.deepEqual(parseLiveUsage(reply, now), { at, supported: true, runs: { good, firstReading }, history: { good: trend } });

  // The whole reply is dropped when older than two check intervals plus the 1.5 s scan deadline, or ahead of the clock.
  // Default check interval is 5 s (fresh up to 11.5 s, window up to 6.5 s); custom intervals scale the same bounds.
  assert.equal(parseLiveUsage({ ...reply, at: now - 11_500 }, now)?.at, now - 11_500);
  assert.equal(parseLiveUsage({ ...reply, at: now - 11_501 }, now), null);
  assert.equal(parseLiveUsage({ ...reply, at: now - 5_500 }, now, 2_000)?.at, now - 5_500);
  assert.equal(parseLiveUsage({ ...reply, at: now - 5_501 }, now, 2_000), null);
  assert.equal(parseLiveUsage({ ...reply, at: now - 31_500 }, now, 15_000)?.at, now - 31_500);
  assert.equal(parseLiveUsage({ ...reply, at: now - 31_501 }, now, 15_000), null);
  const tenSec = {
    at,
    supported: true,
    runs: {
      ok: { ...good, windowMs: 11_500 },
      tooLong: { ...good, windowMs: 11_501 },
    },
    history: {},
  };
  assert.deepEqual(Object.keys(parseLiveUsage(tenSec, now, 10_000).runs), ["ok"]);
  assert.equal(parseLiveUsage({ ...reply, at: now + 1 }, now), null);
  assert.equal(parseLiveUsage({ ...reply, supported: "yes" }, now), null);
  assert.equal(parseLiveUsage({ ...reply, history: null }, now), null);
  assert.equal(parseLiveUsage(null, now), null);
});

test("createPaceClock stays monotonic across rounding, frozen Date.now, backward steps, and wake-from-sleep jumps", () => {
  let perf = 100.2;
  let wall = 1_700_000_000_000;
  const now = createPaceClock(() => perf, () => wall);
  const t0 = now();
  assert.equal(t0, 100.2);

  // Rapid sub-millisecond reads with 1 ms wall-clock quantization never double-count elapsed time.
  for (let i = 1; i <= 1000; i++) {
    perf = 100.2 + i * 0.3;
    wall = 1_700_000_000_000 + Math.floor(i * 0.3 + 0.8);
    assert.ok(Math.abs(now() - perf) < 1e-9, `step ${i}: follows performance.now() without drift`);
  }
  const afterRounding = now();

  // Frozen wall clock (as in fixed-Date tests) still advances cleanly with performance.now().
  perf += 5_000;
  assert.equal(now() - afterRounding, 5_000);
  const afterFrozen = now();

  // Backward wall-clock jump (NTP step) never rewinds or stalls the clock.
  wall -= 60_000;
  perf += 1_500;
  assert.equal(now() - afterFrozen, 1_500);
  const afterBackward = now();

  // Forward wall-clock jump while performance.now() is paused (system sleep or paused-clock setFixedTime) advances immediately.
  wall += 30_500;
  const afterWake = now();
  assert.ok(Math.abs((afterWake - afterBackward) - 30_500) < 1e-6);

  // Normal progression resumes seamlessly after a wake jump.
  perf += 2_000;
  wall += 2_000;
  assert.ok(Math.abs((now() - afterWake) - 2_000) < 1e-6);
});

// Approved plan for a lighter panel: an unchanged run or task keeps the object drawn before, matched by id, so its row
// stands. A row drawn from a kept object shows what that object holds, so the list given back must always read as the
// newest one. Every pair of lists of up to three items is tried, from two ids and an item without one, each with three
// contents that differ in a nested value and in a field that comes and goes. An id may be there twice.
test("a kept list always reads as the newest one, with the earlier object of each item that did not change", () => {
  const contents = [{ demand: { cpu: 1 } }, { demand: { cpu: 2 } }, { demand: { cpu: 1 }, tries: 2 }];
  const kinds = ["a", "b", undefined].flatMap((id) => contents.map((content) => ({ id, content })));
  const lists = [[]];
  for (let size = 1; size <= 3; size++) lists.push(...lists.filter((list) => list.length === size - 1).flatMap((list) => kinds.map((kind) => [...list, kind])));
  assert.equal(lists.length, 1 + 9 + 81 + 729);
  const read = (list) => list.map(({ id, content }) => ({ ...(id && { id }), ...structuredClone(content) }));
  const names = (list) => list.map(({ id, content }) => `${id} ${contents.indexOf(content)}`);
  const text = lists.map((list) => JSON.stringify(read(list)));
  for (const [i, earlier] of lists.entries()) {
    const prior = read(earlier), held = names(earlier);
    for (const [j, newest] of lists.entries()) {
      const next = read(newest), kept = keepUnchanged(prior, next), what = `${held} then ${names(newest)}`;
      if (JSON.stringify(kept) !== text[j]) assert.fail(`${what} reads ${JSON.stringify(kept)}`);
      if (new Set(kept).size !== kept.length) assert.fail(`${what} gives one object twice`);
      const once = (list) => new Set(list.map(({ id }) => id)).size === list.length;
      if (!once(earlier) || !once(newest)) continue;
      const reused = names(newest).filter((name, at) => newest[at].id && held.includes(name));
      if (kept.filter((item) => prior.includes(item)).length !== reused.length) assert.fail(`${what} keeps other items than ${reused}`);
      if (i === j && newest.every(({ id }) => id) && kept !== prior) assert.fail(`${what} gives a new list for an unchanged one`);
    }
    if (JSON.stringify(prior) !== text[i]) assert.fail(`${held} was changed`);
  }
});
