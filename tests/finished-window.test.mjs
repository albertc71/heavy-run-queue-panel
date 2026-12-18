import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { finishedByTask, finishedView, longestLabel, sinceLabel } from "../finished.ts";
import { FINISHED_BUDGET_BYTES, FINISHED_KEY, FINISHED_WINDOW_OPTIONS, finishedWindowMs, packFinished } from "../line.ts";
import { GB, MIN, admit, demand, release, serverOn, text, wait } from "./journal-fixtures.mjs";

// Asked for (HERQ-118, the captain: "possible to show tasks that finished way earlier than 1 hour and make it
// configurable as well?"): Finished runs reach back as far as the setting says, from 1 h to all the journal keeps, each
// surface with its own window, and the server keeps the widest one.

const HOUR = 60 * MIN;
const wall = Date.parse("2026-01-15T12:30:00.000Z");
const ended = (id, taskId, over = {}) => ({
  id, taskId, demand: demand(4), joined: wall - 3 * HOUR, admitted: wall - 3 * HOUR + MIN, stopped: wall - 3 * HOUR + 4 * MIN,
  left: wall - 3 * HOUR + 4 * MIN, peakBytes: GB, ...over,
});
const list = (runs, over = {}) => ({ window: Infinity, runs, ...over });

test("the five choices are 1, 6, 12 and 24 hours and everything the journal keeps", () => {
  assert.deepEqual(FINISHED_WINDOW_OPTIONS.map((option) => option.label), ["1 h", "6 h", "12 h", "24 h", "All kept"]);
  assert.deepEqual(FINISHED_WINDOW_OPTIONS.map((option) => finishedWindowMs(option.id) / HOUR), [1, 6, 12, 24, Infinity]);
});

test("a surface lists the runs that left within its own window, the edge included", () => {
  const runs = [
    ended("a", "t", { left: wall - 30 * MIN }),
    ended("b", "t", { left: wall - HOUR }),
    ended("c", "t", { left: wall - 5 * HOUR }),
    ended("d", "t", { left: wall - 6 * HOUR }),
    ended("e", "t", { left: wall - 6 * HOUR - 1 }),
    ended("f", "t", { left: wall - 23 * HOUR }),
    ended("g", "t", { left: wall - 40 * HOUR }),
  ];
  const ids = (window) => finishedView(list(runs), wall, window)?.runs.map((run) => run.id);
  assert.deepEqual(ids("1h"), ["a", "b"]);
  assert.deepEqual(ids("6h"), ["a", "b", "c", "d"]);
  assert.deepEqual(ids("12h"), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(ids("24h"), ["a", "b", "c", "d", "e", "f"]);
  assert.deepEqual(ids("all"), ["a", "b", "c", "d", "e", "f", "g"]);
  assert.equal(finishedView(list([ended("x", "t", { left: wall - 2 * HOUR })]), wall, "1h"), null);
});

test("the heading names the window, or since when the record starts inside it", () => {
  const runs = [ended("a", "t", { left: wall - 10 * MIN })];
  const span = (window, from) => finishedView(list(runs, from === undefined ? {} : { from }), wall, window).span;
  assert.equal(span("1h", wall - 7 * HOUR), "last hour");
  assert.equal(span("6h", wall - 7 * HOUR), "last 6 hours");
  assert.equal(span("12h", wall - 13 * HOUR), "last 12 hours");
  assert.equal(span("24h", wall - 25 * HOUR), "last 24 hours");
  // All kept always says since, even when the record is old.
  assert.match(span("all", wall - 25 * HOUR), /^since \w{3} \d{1,2}:\d{2}/);
  // Inside the window: the time alone when it is today, with the weekday when it is not.
  const sameDay = Date.parse("2026-01-15T09:05:00.000Z");
  const earlier = Date.parse("2026-01-14T15:08:00.000Z");
  assert.equal(span("24h", sameDay), sinceLabel(sameDay, wall));
  assert.doesNotMatch(sinceLabel(sameDay, wall), /^since \w{3} /);
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(earlier).getDay()];
  assert.ok(sinceLabel(earlier, wall).startsWith(`since ${weekday} `), sinceLabel(earlier, wall));
  assert.equal(span("24h", earlier), sinceLabel(earlier, wall));
});

test("a saved list collected for less than the window says so instead of claiming more", () => {
  const runs = [ended("a", "t", { left: wall - 10 * MIN }), ended("b", "t", { left: wall - 3 * HOUR })];
  // Switched to 24 h a moment ago: the server has only kept the last 6 hours so far.
  const view = finishedView({ window: 6 * HOUR, from: wall - 30 * HOUR, runs }, wall, "24h");
  assert.equal(view.span, "last 6 hours");
  assert.equal(view.runs.length, 2);
  // And a window of 1 h from a list kept for 24 h is not the 24 h one.
  assert.equal(finishedView(list(runs, { window: 24 * HOUR, from: wall - 30 * HOUR }), wall, "1h").runs.length, 1);
});

test("the sentences and the heading count cover the whole window, not the rows a surface draws", () => {
  // Newest first. The rail draws the first three, whose peaks are 10% and 20%: the median of the whole window is 50%.
  const runs = [
    ended("a", "t", { left: wall - 1 * MIN, peakBytes: 0.4 * GB }),
    ended("b", "t", { left: wall - 2 * MIN, peakBytes: 0.8 * GB }),
    ended("c", "t", { left: wall - 3 * MIN, peakBytes: 0.4 * GB }),
    ended("d", "t", { left: wall - 2 * HOUR, peakBytes: 2 * GB }),
    ended("e", "t", { left: wall - 3 * HOUR, peakBytes: 3 * GB, joined: wall - 8 * HOUR, admitted: wall - 7 * HOUR }),
    ended("f", "t", { left: wall - 4 * HOUR, peakBytes: undefined }),
  ];
  const view = finishedView(list(runs), wall, "24h");
  assert.equal(view.runs.length, 6);
  // Peaks of 10, 20, 10, 50 and 75% of a 4 GB ask: the median is 20%. The run with no reading is left out, not zero.
  assert.equal(view.medianPeakPercent, 20);
  assert.equal(view.longestWaitMs, HOUR);
});

test("one row per task, the task that ended a run most recently first, with its sums", () => {
  const runs = [
    ended("a1", "A", { left: wall - 5 * MIN, peakBytes: 1 * GB, joined: wall - 90 * MIN, admitted: wall - 60 * MIN }),
    ended("b1", "B", { left: wall - 9 * MIN, peakBytes: 3 * GB, demand: demand(8), joined: undefined }),
    ended("a2", "A", { left: wall - 20 * MIN, peakBytes: 3 * GB, joined: wall - 40 * MIN, admitted: wall - 35 * MIN }),
    ended("a3", "A", { left: wall - 40 * MIN, peakBytes: undefined, joined: wall - 41 * MIN, admitted: wall - 41 * MIN + 10_000 }),
    ended("c1", "C", { left: wall - 70 * MIN, peakBytes: 1 * GB }),
  ];
  const rows = finishedByTask(runs);
  assert.deepEqual(rows.map((row) => row.taskId), ["A", "B", "C"]);
  assert.deepEqual(rows[0].runs.map((run) => run.id), ["a1", "a2", "a3"]);
  assert.equal(rows[0].lastEnded, wall - 5 * MIN);
  // A's waits are 30, 5 and under a minute. Its peaks are 1 and 3 GB: the middle is 2 GB, against a 4 GB ask.
  assert.equal(rows[0].longestWaitMs, 30 * MIN);
  assert.equal(rows[0].typicalPeakBytes, 2 * GB);
  assert.equal(rows[0].typicalAskBytes, 4 * GB);
  // B has no recorded wait; C waited from the fixture's start to its admit, a minute.
  assert.equal(rows[1].longestWaitMs, undefined);
  assert.equal(rows[1].typicalAskBytes, 8 * GB);
  assert.equal(longestLabel(rows[1].longestWaitMs), "—");
  assert.equal(longestLabel(20_000), "<1m");
  assert.equal(longestLabel(30 * MIN), "30m");
  assert.equal(longestLabel(2 * HOUR + 27 * MIN), "2h 27m");
  assert.equal(finishedView(list(runs), wall, "24h").longer, true);
  assert.equal(finishedView(list(runs), wall, "1h").longer, false);
});

// server.ts against a temporary data folder, as finished.test.mjs does.
const base = wall - 40 * HOUR;
const flow = (hold, task, left, ranMs = 5 * MIN) => [
  wait(hold, task, left - ranMs - MIN), admit(hold, task, left - ranMs), release(hold, task, left, GB),
];
const show = (window) => ({ showFinished: true, finishedWindow: window });

test("the server keeps the widest window any surface shows, and each surface takes its own part", async (t) => {
  t.mock.method(Date, "now", () => wall);
  const s = await serverOn(t, { "display.rail": show("1h"), "display.list": show("24h") });
  s.holds([]);
  s.write(text(...[30 * MIN, 5 * HOUR, 20 * HOUR, 30 * HOUR].flatMap((ago, i) => flow(`h${i}`, `t${i}`, wall - ago))));
  await s.read();
  assert.deepEqual(s.saved().runs.map((run) => run.id), ["h0", "h1", "h2"]);
  assert.equal(s.saved().window, 24 * HOUR);
  assert.equal(finishedView(s.saved(), wall, "1h").runs.length, 1);
  assert.equal(finishedView(s.saved(), wall, "24h").runs.length, 3);

  // The rail asks for all of it: the same journal is read again for the older run, whatever was cached.
  s.store.set("display.rail", show("all"));
  await s.read();
  assert.deepEqual(s.saved().runs.map((run) => run.id), ["h0", "h1", "h2", "h3"]);
  assert.equal(s.saved().window, Infinity);
  assert.equal(finishedView(s.saved(), wall, "24h").runs.length, 3);
  assert.equal(finishedView(s.saved(), wall, "all").runs.length, 4);

  // A surface with Finished off does not count, however wide its window.
  s.store.set("display.rail", { showFinished: false, finishedWindow: "all" });
  await s.read();
  assert.deepEqual(s.saved().runs.map((run) => run.id), ["h0", "h1", "h2"]);
});

test("the finished list is written only when it changes", async (t) => {
  let now = wall;
  t.mock.method(Date, "now", () => now);
  const s = await serverOn(t, { "display.rail": show("6h") });
  s.holds([]);
  s.write(text(...flow("a", "ta", wall - 30 * MIN), ...flow("b", "tb", wall - 5 * HOUR)));
  await s.read();
  assert.equal(s.writesOf(FINISHED_KEY), 1);
  // The same journal, a heartbeat of the line, and lines that end no run: nothing to save.
  await s.read();
  now += 5_000;
  await s.read();
  fs.appendFileSync(s.journal, text(wait("later", "tl", now - 1000), admit("later", "tl", now - 900)));
  now += 5_000;
  await s.read();
  assert.equal(s.writesOf(FINISHED_KEY), 1);
  // A run that ends is a change, and so is one that ages out of the window.
  fs.appendFileSync(s.journal, text(release("later", "tl", now - 500, GB)));
  await s.read();
  assert.equal(s.writesOf(FINISHED_KEY), 2);
  assert.deepEqual(s.saved().runs.map((run) => run.id), ["later", "a", "b"]);
  now += HOUR;
  await s.read();
  assert.equal(s.writesOf(FINISHED_KEY), 3);
  assert.deepEqual(s.saved().runs.map((run) => run.id), ["later", "a"]);
});

test("a list a previous run left behind is removed once no surface shows Finished", async (t) => {
  t.mock.method(Date, "now", () => wall);
  const s = await serverOn(t);
  s.holds([]);
  s.write(text(...flow("a", "ta", wall - 30 * MIN)));
  s.store.set(FINISHED_KEY, { v: 1 });
  await s.read();
  assert.equal(s.store.has(FINISHED_KEY), false);
  // Nothing is removed twice, and nothing is written.
  await s.read();
  assert.deepEqual(s.writes.filter((write) => write.key === FINISHED_KEY).map((write) => write.deleted), [true]);
});

test("a list too big for the store drops its oldest runs and vouches only from after them", () => {
  // 6000 runs of long ids, huge numbers and no shared ends cannot fit under the budget.
  const runs = Array.from({ length: 6000 }, (_, i) => {
    const left = wall - i * 100_000_000 - (i % 7);
    return ended(`${(i * 2654435761 % 4294967296).toString(16).padStart(8, "0")}-${i}`, `task${i % 50}`, {
      left, stopped: left - 10, admitted: left - 4_000_000_000, joined: left - 8_000_000_000, peakBytes: 100 * GB + i,
    });
  });
  const { value, finished } = packFinished({ from: runs[5999].left - 5, window: Infinity, runs });
  assert.ok(JSON.stringify(value).length <= FINISHED_BUDGET_BYTES);
  assert.ok(finished.runs.length < 6000 && finished.runs.length > 1000);
  assert.deepEqual(finished.runs.map((run) => run.id), runs.slice(0, finished.runs.length).map((run) => run.id));
  // It vouches from just after the newest run it dropped, so a heading says since then.
  assert.equal(finished.from, runs[finished.runs.length].left + 1);
  assert.equal(finishedView(finished, wall, "all").span.startsWith("since "), true);
  assert.ok(FINISHED_BUDGET_BYTES < 262_144, "the budget stays under the store's 256 KiB cap on one value");
});
