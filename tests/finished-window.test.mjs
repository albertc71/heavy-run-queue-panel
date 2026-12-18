import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { finishedByTask, finishedView, longestLabel } from "../finished.ts";
import { FINISHED_BUDGET_BYTES, FINISHED_KEY, FINISHED_WINDOW_OPTIONS, finishedWindowMs, pack, packFinished } from "../line.ts";
import { GB, MIN, admit, demand, release, serverOn, text, wait } from "./journal-fixtures.mjs";

// Finished runs reach back as far as the setting says, from 1 h to all the journal keeps, each surface with its own
// window, and the server keeps the widest one.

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

test("a surface's edge is the actual time, not the minute the clock last ticked", () => {
  const edge = wall + 55_000;
  const runs = [ended("a", "t", { left: edge - HOUR }), ended("b", "t", { left: edge - HOUR - 1 })];
  // The list holds 24 h, so the 1 h surface must cut it itself, to the second.
  assert.deepEqual(finishedView(list(runs, { window: 24 * HOUR }), edge, "1h").runs.map((run) => run.id), ["a"]);
  assert.deepEqual(finishedView(list(runs, { window: 24 * HOUR }), edge + 1, "1h"), null);
});

test("the heading names the window, or since when the record starts inside it", () => {
  // Days are the reader's own, so the fixtures are local times and the words come from Intl, whatever the zone or language.
  const at = (day, hour, minute) => new Date(2026, 0, day, hour, minute).getTime();
  const now = at(15, 12, 30);
  const timeOf = (time) => new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" }).format(time);
  const weekdayOf = (time) => new Intl.DateTimeFormat([], { weekday: "short" }).format(time);
  const runs = [ended("a", "t", { left: now - 10 * MIN })];
  const span = (window, from) => finishedView(list(runs, from === undefined ? {} : { from }), now, window).span;
  assert.equal(span("1h", now - 7 * HOUR), "last hour");
  assert.equal(span("6h", now - 7 * HOUR), "last 6 hours");
  assert.equal(span("12h", now - 13 * HOUR), "last 12 hours");
  assert.equal(span("24h", now - 25 * HOUR), "last 24 hours");
  // All kept always says since, even when the record is old, and names the day when it is not today.
  const old = at(12, 8, 5);
  assert.equal(span("all", old), `since ${weekdayOf(old)} ${timeOf(old)}`);
  // Inside the window: the time alone when it is today, with the weekday when it is not.
  const sameDay = at(15, 9, 5);
  const earlier = at(14, 15, 8);
  assert.equal(span("24h", sameDay), `since ${timeOf(sameDay)}`);
  assert.equal(span("24h", earlier), `since ${weekdayOf(earlier)} ${timeOf(earlier)}`);
  // Just past midnight is already another day than the one now is on.
  const lateYesterday = at(14, 23, 59);
  assert.equal(span("24h", lateYesterday), `since ${weekdayOf(lateYesterday)} ${timeOf(lateYesterday)}`);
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
  // Newest first. The rail draws the first three, whose peaks are 10% and 20%; the whole window's median is another number.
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

test("a journal with no usable record saves one stable empty list, not one per read", async (t) => {
  let now = wall;
  t.mock.method(Date, "now", () => now);
  t.mock.method(performance, "now", () => now - wall);
  const s = await serverOn(t, { "display.rail": show("all") });
  s.holds([]);
  for (const body of ["", "not a journal line\n"]) {
    s.write(body);
    const before = s.writesOf(FINISHED_KEY);
    await s.read();
    const written = s.writesOf(FINISHED_KEY);
    assert.ok(written <= before + 1, "at most the first read writes");
    now += 7 * MIN;
    await s.read();
    now += 90 * MIN;
    await s.read();
    assert.equal(s.writesOf(FINISHED_KEY), written, `a journal of ${JSON.stringify(body)} read at three times writes once`);
    assert.deepEqual(s.saved().runs, []);
  }
});

test("the journal is parsed again only when the widest window changes, once", async (t) => {
  // Both clocks stand still together: reuse needs the wall and monotonic clocks to agree, and a pause must not change that.
  t.mock.method(Date, "now", () => wall);
  t.mock.method(performance, "now", () => 0);
  const parsed = [];
  const parse = Date.parse;
  t.mock.method(Date, "parse", (value) => (parsed.push(value), parse(value)));
  const s = await serverOn(t, { "display.rail": show("6h") });
  s.holds([]);
  s.write(text(...flow("a", "ta", wall - 30 * MIN), ...flow("b", "tb", wall - 5 * HOUR), ...flow("c", "tc", wall - 20 * HOUR)));
  await s.read();
  const once = parsed.length;
  assert.ok(once > 0, "the first read parses the journal");
  // The same journal and the same window: a heartbeat of the line parses nothing.
  await s.read();
  assert.equal(parsed.length, once);
  // A window that is not the widest changes nothing for the server.
  s.store.set("display.list", show("1h"));
  await s.read();
  assert.equal(parsed.length, once);
  // The widest window changes: the journal is parsed once more, and the list gains the older run.
  s.store.set("display.rail", show("24h"));
  await s.read();
  assert.equal(parsed.length, 2 * once);
  assert.deepEqual(s.saved().runs.map((run) => run.id), ["a", "b", "c"]);
  await s.read();
  assert.equal(parsed.length, 2 * once);
  // Narrowing the widest window rebuilds too: the older run leaves the saved list.
  s.store.set("display.rail", show("6h"));
  await s.read();
  assert.equal(parsed.length, 3 * once);
  assert.deepEqual(s.saved().runs.map((run) => run.id), ["a", "b"]);
  await s.read();
  assert.equal(parsed.length, 3 * once);
});

test("no list is kept beside a queue read without its journal or holds file, and it returns when they do", async (t) => {
  t.mock.method(Date, "now", () => wall);
  t.mock.method(performance, "now", () => 0);
  const s = await serverOn(t, { "display.rail": show("all") });
  s.holds([]);
  const body = text(...flow("a", "ta", wall - 30 * MIN), ...flow("b", "tb", wall - 5 * HOUR));
  s.write(body);
  await s.read();
  assert.deepEqual(s.saved().runs.map((run) => run.id), ["a", "b"]);
  // The journal goes: the line is read without it, and the list stays out until it can be vouched for again.
  fs.rmSync(s.journal);
  await s.read();
  assert.equal(s.store.has(FINISHED_KEY), false, "journal missing");
  s.write(body);
  await s.read();
  assert.deepEqual(s.saved().runs.map((run) => run.id), ["a", "b"], "journal back");
  // So does a missing holds file, which the line cannot be read without.
  const holdsFile = join(dirname(s.journal), "holds.json");
  fs.rmSync(holdsFile);
  await s.read();
  assert.equal(s.store.has(FINISHED_KEY), false, "holds file missing");
  s.holds([]);
  await s.read();
  assert.deepEqual(s.saved().runs.map((run) => run.id), ["a", "b"], "holds file back");
});

// The boundary is found by packing whole prefixes one run longer each time, never by the search the code under test uses.
function budgetBoundary(runs, from) {
  const cutoff = (count) => count === runs.length ? from : Math.max(from ?? 0, runs[count].left + 1);
  for (let count = 1; count <= runs.length; count++) {
    const prefix = runs.slice(0, count);
    if (Buffer.byteLength(JSON.stringify(pack({ window: Infinity, runs }, prefix, cutoff(count)))) > FINISHED_BUDGET_BYTES) return count - 1;
  }
  assert.fail("the fixture fits the budget");
}
const bulky = (count, tie = []) => {
  const runs = Array.from({ length: count }, (_, i) => {
    const left = wall - i * 100_000_000 - (i % 7);
    return ended(`${(i * 2654435761 % 4294967296).toString(16).padStart(8, "0")}-${i}`, `задача-${i % 50}`, {
      left, stopped: left - 10, admitted: left - 4_000_000_000, joined: left - 8_000_000_000, peakBytes: 100 * GB + i,
    });
  });
  // Runs that ended in the same millisecond as the first of the group.
  for (const i of tie) runs[i] = { ...runs[i], left: runs[tie[0]].left, stopped: runs[tie[0]].left - 10 };
  return runs;
};

test("a list one run past the budget drops exactly the runs that no longer fit, tied runs together", () => {
  const from = wall - 7000 * 100_000_000;
  const plain = bulky(6000);
  const fits = budgetBoundary(plain, from);
  assert.ok(fits > 1000 && fits < 5000, `the fixture straddles the budget at ${fits} runs`);
  const trimmed = packFinished({ from, window: Infinity, runs: plain });
  assert.equal(trimmed.finished.runs.length, fits);
  assert.equal(trimmed.finished.from, plain[fits].left + 1);

  // One run too many: exactly that run goes.
  const oneOver = packFinished({ from, window: Infinity, runs: plain.slice(0, fits + 1) });
  assert.equal(oneOver.finished.runs.length, fits);
  assert.equal(oneOver.finished.from, plain[fits].left + 1);

  // The same list with nine runs that ended together across that boundary, and another pair just after: all nine go.
  const group = Array.from({ length: 9 }, (_, i) => fits - 4 + i);
  const tied = bulky(6000, group);
  for (const i of [fits + 6, fits + 7]) tied[i] = { ...tied[i], left: tied[fits + 6].left };
  const fitsTied = budgetBoundary(tied, from);
  assert.ok(fitsTied > group[0] && fitsTied < group[8], `the boundary falls inside the group, at ${fitsTied} against ${group[0]}-${group[8]}`);
  const dropped = packFinished({ from, window: Infinity, runs: tied });
  assert.equal(dropped.finished.runs.length, group[0]);
  assert.equal(dropped.finished.from, tied[group[0]].left + 1);
  assert.deepEqual(dropped.finished.runs.map((run) => run.id), tied.slice(0, group[0]).map((run) => run.id));
});

test("a list too big for the store drops its oldest runs and vouches only from after them", () => {
  // 6000 runs of long ids, huge numbers and no shared ends cannot fit under the budget.
  const runs = Array.from({ length: 6000 }, (_, i) => {
    const left = wall - i * 100_000_000 - (i % 7);
    return ended(`${(i * 2654435761 % 4294967296).toString(16).padStart(8, "0")}-${i}`, `задача-${i % 50}`, {
      left, stopped: left - 10, admitted: left - 4_000_000_000, joined: left - 8_000_000_000, peakBytes: 100 * GB + i,
    });
  });
  const { value, finished } = packFinished({ from: runs[5999].left - 5, window: Infinity, runs });
  // The store counts UTF-8 bytes of the whole value; these task names take two bytes a letter.
  const json = JSON.stringify(value);
  assert.ok(Buffer.byteLength(json) > json.length);
  assert.ok(Buffer.byteLength(json) <= FINISHED_BUDGET_BYTES, `${Buffer.byteLength(json)} bytes`);
  assert.ok(finished.runs.length < 6000 && finished.runs.length > 1000);
  assert.deepEqual(finished.runs.map((run) => run.id), runs.slice(0, finished.runs.length).map((run) => run.id));
  // It vouches from just after the newest run it dropped, so a heading says since then.
  assert.equal(finished.from, runs[finished.runs.length].left + 1);
  assert.equal(finishedView(finished, wall, "all").span.startsWith("since "), true);
  assert.ok(FINISHED_BUDGET_BYTES < 262_144, "the budget stays under the store's 256 KiB cap on one value");
});
