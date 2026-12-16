import assert from "node:assert/strict";
import test from "node:test";
import { byTask, longestMs, needsJournal, sections, shownReading } from "../line.ts";
import { DEFAULT_PACE, paceMs, rowAge, staleLabel } from "../words.ts";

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

test("the pace defaults to 5 seconds and ignores any other number", () => {
  assert.equal(DEFAULT_PACE, 5_000);
  assert.equal(paceMs(undefined), 5_000);
  assert.equal(paceMs(15_000), 15_000);
  assert.equal(paceMs(1_000), 5_000);
  assert.equal(needsJournal([]), false);
  assert.equal(needsJournal([run("a", "A", joined)]), true);
});
