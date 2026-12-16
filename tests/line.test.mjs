import assert from "node:assert/strict";
import test from "node:test";
import { byTask, keptReading, longestMs, sections, shownReading } from "../line.ts";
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

test("the pace defaults to 5 seconds and ignores any other number", () => {
  assert.equal(DEFAULT_PACE, 5_000);
  assert.equal(paceMs(undefined), 5_000);
  assert.equal(paceMs(15_000), 15_000);
  assert.equal(paceMs(1_000), 5_000);
});
