import assert from "node:assert/strict";
import fs from "node:fs";
import files from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { finishedRuns, withJournal, withinHour } from "../journal.ts";
import { LINE_KEY, asFinished, keptReading, shownReading } from "../line.ts";
import {
  finishedView,
  longestWaitSentence,
  median,
  peakPair,
  peakSentence,
  ranLabel,
  waitedLabel,
} from "../finished.ts";

// Requirement: keep the last hour's ended runs from the journal read already made, with task, run time (admit to
// exited), wait (joined to admit), memory ask and peak memory (release.peakBytes, else exited.peakBytes). Showing them
// is optional and off by default.

const GB = 2 ** 30;
const MIN = 60_000;
const readAt = Date.parse("2026-01-15T12:30:00.000Z");
const demand = (gb) => ({ cpu: 2, memoryBytes: gb * GB });

// Records shaped as Infinitary's own journal writes them (event names and fields match the journal Infinitary writes).
const iso = (at) => new Date(at).toISOString();
const wait = (hold, taskId, at, gb = 4) => ({ at: iso(at), event: "wait", taskId, hold, demand: demand(gb), ahead: 0 });
const admit = (hold, taskId, at, gb = 4) => ({
  at: iso(at), taskId, hold, demand: demand(gb), capacity: { cpu: 12, memoryBytes: 16 * GB }, running: 1, event: "admit", basis: "capacity",
});
const exited = (hold, taskId, at, peakBytes, gb = 4) => ({
  at: iso(at), event: "exited", taskId, hold, demand: demand(gb), residentBytes: 100, peakBytes, readings: 12,
  why: "its program exited; the reservation drops to what its processes use",
});
const release = (hold, taskId, at, peakBytes, gb = 4) => ({
  at: iso(at), event: "release", taskId, hold, demand: demand(gb),
  ...(peakBytes === undefined ? {} : { peakBytes, readings: 12 }), why: "its process group ended",
});
const text = (...lines) => lines.map((line) => JSON.stringify(line)).join("\n") + "\n";
const finishedOf = (body, runs = [], wanted = true) => withJournal(runs, body, readAt, wanted).finished;

const T = readAt - 30 * MIN;

test("a run that waited, ran and was released keeps its wait, run time, ask and peak", () => {
  const found = finishedOf(text(
    wait("h1", "t1", T, 4),
    admit("h1", "t1", T + 90_000, 4),
    release("h1", "t1", T + 10 * MIN, 1.5 * GB, 4),
  ));
  assert.deepEqual(found, {
    from: T,
    runs: [{
      id: "h1", taskId: "t1", demand: demand(4), joined: T, admitted: T + 90_000,
      stopped: T + 10 * MIN, left: T + 10 * MIN, peakBytes: 1.5 * GB,
    }],
  });
});

test("run time ends when the program exited, and the exited peak fills in only where release has none", () => {
  const body = (releasePeak) => text(
    wait("h1", "t1", T), admit("h1", "t1", T + MIN),
    exited("h1", "t1", T + 5 * MIN, 900_000_000),
    release("h1", "t1", T + 8 * MIN, releasePeak),
  );
  const [fromExit] = finishedOf(body(undefined)).runs;
  assert.equal(fromExit.stopped, T + 5 * MIN);
  assert.equal(fromExit.left, T + 8 * MIN);
  assert.equal(fromExit.peakBytes, 900_000_000);
  const [fromRelease] = finishedOf(body(2_000_000_000)).runs;
  assert.equal(fromRelease.peakBytes, 2_000_000_000);
});

test("no reading anywhere leaves the peak out instead of reporting zero", () => {
  const [run] = finishedOf(text(wait("h1", "t1", T), admit("h1", "t1", T), release("h1", "t1", T + MIN))).runs;
  assert.equal("peakBytes" in run, false);
});

test("a run cancelled while waiting never ran, so it is not finished", () => {
  const found = finishedOf(text(
    wait("h1", "t1", T),
    { ...release("h1", "t1", T + MIN), why: "it left the line: its task cancelled it" },
  ));
  assert.deepEqual(found.runs, []);
});

test("only runs that left the line within the hour are kept, newest first", () => {
  const found = finishedOf(text(
    wait("old", "t0", readAt - 3 * 60 * MIN), admit("old", "t0", readAt - 3 * 60 * MIN),
    release("old", "t0", readAt - 61 * MIN, GB),
    wait("edge", "t1", readAt - 70 * MIN), admit("edge", "t1", readAt - 70 * MIN),
    release("edge", "t1", readAt - 60 * MIN, GB),
    wait("late", "t2", readAt - 20 * MIN), admit("late", "t2", readAt - 20 * MIN),
    release("late", "t2", readAt - 2 * MIN, GB),
    // Started before the hour and still ended inside it: it belongs, with its true run time.
    wait("long", "t3", readAt - 90 * MIN), admit("long", "t3", readAt - 89 * MIN),
    release("long", "t3", readAt - 10 * MIN, GB),
  ));
  assert.deepEqual(found.runs.map((run) => run.id), ["late", "long", "edge"]);
  assert.equal(found.runs[1].stopped - found.runs[1].admitted, 79 * MIN);
});

test("a hold still in the saved line is not finished, and a missing wait record leaves the wait unknown", () => {
  const body = text(admit("h1", "t1", T), release("h1", "t1", T + MIN, GB), admit("h2", "t2", T), release("h2", "t2", T + MIN, GB));
  const running = { id: "h1", taskId: "t1", state: "running", demand: demand(4), joined: T, admitted: T };
  const found = finishedOf(body, [running]);
  assert.deepEqual(found.runs.map((run) => [run.id, run.joined]), [["h2", undefined]]);
});

test("runs are only collected when asked for, so the journal reads as before otherwise", () => {
  const body = text(wait("h1", "t1", T), admit("h1", "t1", T), release("h1", "t1", T + MIN, GB));
  assert.equal("finished" in withJournal([], body, readAt), false);
});

test("the first complete record says where the journal starts, whether or not the file was cut there", () => {
  const body = text(wait("h1", "t1", T), admit("h1", "t1", T + MIN), release("h1", "t1", T + 2 * MIN, GB));
  assert.equal(withJournal([], body, readAt, true).finished.from, T);
  // A cut can land inside a record: that tail is not a record, so the first complete one gives the start.
  assert.equal(withJournal([], body.slice(30), readAt, true).finished.from, T + MIN);
});

test("an admission that lapsed goes back to waiting, so it is not listed when it leaves the line without starting", () => {
  const lapse = (hold, taskId, at) => ({ at: iso(at), event: "lapse", taskId, hold });
  const found = finishedOf(text(
    wait("h1", "t1", T), admit("h1", "t1", T + MIN), exited("h1", "t1", T + 2 * MIN, GB), lapse("h1", "t1", T + 3 * MIN),
    release("h1", "t1", T + 4 * MIN),
    wait("h2", "t2", T), admit("h2", "t2", T + MIN), lapse("h2", "t2", T + 2 * MIN), admit("h2", "t2", T + 3 * MIN),
    release("h2", "t2", T + 5 * MIN, GB),
  ));
  assert.deepEqual(found.runs.map((run) => [run.id, run.admitted]), [["h2", T + 3 * MIN]]);
});

test("the saved list ages: a run more than an hour past drops out without another read", () => {
  const found = finishedOf(text(
    wait("h1", "t1", T), admit("h1", "t1", T), release("h1", "t1", T + MIN, GB),
    wait("h2", "t2", T), admit("h2", "t2", T), release("h2", "t2", T + 25 * MIN, GB),
  ));
  assert.deepEqual(withinHour(found, T + MIN + 61 * MIN).runs.map((run) => run.id), ["h2"]);
  assert.deepEqual(withinHour(found, T + 25 * MIN + 61 * MIN).runs, []);
  assert.equal(withinHour(found, T + 30 * MIN), found);
});

const ended = (id, taskId, over = {}) => ({
  id, taskId, demand: demand(4), joined: T, admitted: T + MIN, stopped: T + 4 * MIN, left: T + 4 * MIN, peakBytes: 1 * GB, ...over,
});

test("the heading, median peak and longest wait are stated from the runs inside the hour", () => {
  const now = readAt;
  const view = finishedView({
    runs: [
      ended("a", "t", { left: now - MIN, peakBytes: 1 * GB }),
      ended("b", "t", { left: now - 5 * MIN, peakBytes: 2 * GB, joined: T, admitted: T + 9 * MIN }),
      ended("c", "t", { left: now - 8 * MIN, peakBytes: undefined }),
      ended("d", "t", { left: now - 62 * MIN, peakBytes: 4 * GB }),
    ],
  }, now);
  assert.equal(view.runs.length, 3);
  // Asks are 4 GB: peaks of 1 and 2 GB are 25% and 50%, median 37.5% -> 38%. The run without a reading is left out.
  assert.equal(view.medianPeakPercent, 38);
  assert.equal(view.longestWaitMs, 9 * MIN);
  assert.equal(view.span, "last hour");
  assert.equal(finishedView({ runs: [ended("d", "t", { left: now - 62 * MIN })] }, now), null);
  assert.equal(finishedView(undefined, now), null);
});

test("without any peak reading no percentage is stated", () => {
  const view = finishedView({ runs: [ended("a", "t", { left: readAt - MIN, peakBytes: undefined })] }, readAt);
  assert.equal(view.medianPeakPercent, undefined);
});

test("a journal that starts inside the hour says since when; one reaching past the hour says last hour", () => {
  const runs = [ended("a", "t", { left: readAt - MIN })];
  const from = readAt - 25 * MIN;
  const clock = new Date(from).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  assert.equal(finishedView({ from, runs }, readAt).span, `since ${clock}`);
  assert.equal(finishedView({ from: readAt - 61 * MIN, runs }, readAt).span, "last hour");
});

test("median takes the middle value, or the mean of the two in the middle", () => {
  assert.equal(median([]), undefined);
  assert.equal(median([5]), 5);
  assert.equal(median([9, 1, 5]), 5);
  assert.equal(median([4, 1, 2, 8]), 3);
});

test("labels read as the mock-ups do", () => {
  assert.equal(ranLabel(ended("a", "t", { admitted: T, stopped: T + 30_000 })), "<1m");
  assert.equal(ranLabel(ended("a", "t", { admitted: T, stopped: T + 11 * MIN })), "11m");
  assert.equal(ranLabel(ended("a", "t", { admitted: T, stopped: T + 65 * MIN })), "1h 5m");
  assert.equal(waitedLabel(ended("a", "t", { joined: T, admitted: T + 20_000 })), "now");
  assert.equal(waitedLabel(ended("a", "t", { joined: T, admitted: T + 2 * MIN })), "2m");
  assert.equal(waitedLabel({ ...ended("a", "t"), joined: undefined }), "—");
  assert.deepEqual(peakPair(ended("a", "t", { peakBytes: 0.9 * GB })), { peak: "0.9", ask: "4.0" });
  assert.deepEqual(peakPair(ended("a", "t", { peakBytes: undefined })), { peak: "—", ask: "4.0" });
  assert.equal(peakSentence(37).join(""), "Peak memory was 37% of what they asked for.");
  assert.equal(longestWaitSentence(9 * MIN), "The longest wait was 9m.");
  assert.equal(longestWaitSentence(20_000), "The longest wait was under a minute.");
});

test("a saved reading carries finished runs only in the shape this panel writes", () => {
  const good = ended("a", "t");
  assert.deepEqual(asFinished({ from: T, runs: [good, { ...good, id: 3 }, { ...good, admitted: "x" }, { ...good, demand: { cpu: 1, memoryBytes: 0 } }] }),
    { from: T, runs: [good] });
  assert.equal(asFinished("nope"), undefined);
  const shown = shownReading({ at: readAt, runs: [], finished: { runs: [good] } });
  assert.deepEqual(shown.finished, { runs: [good] });
  assert.equal("finished" in shownReading({ at: readAt, runs: [] }), false);
  // Runs that match but finished runs that differ is a new reading, so the saved one is not kept.
  const same = { at: readAt, runs: [], finished: { runs: [good] } };
  assert.equal(keptReading(same, { at: readAt + 1000, runs: [], finished: { runs: [good] } }), same);
  assert.equal(keptReading(same, { at: readAt + 1000, runs: [], finished: { runs: [] } }), undefined);
  assert.equal(keptReading(same, { at: readAt + 1000, runs: [] }), undefined);
});

// server.ts, against a temporary data folder holding a journal written as Infinitary writes it.
let serials = 0;
async function serverOn(t, settings = {}) {
  const data = await files.mkdtemp(join(tmpdir(), "queue-finished-"));
  const load = join(data, "load");
  fs.mkdirSync(load);
  const previous = process.env.INFINITARY_DATA;
  process.env.INFINITARY_DATA = data;
  let server;
  try {
    server = await import(`../server.ts?finished=${++serials}`);
  } finally {
    if (previous === undefined) delete process.env.INFINITARY_DATA;
    else process.env.INFINITARY_DATA = previous;
  }
  const hooks = {};
  const store = new Map(Object.entries(settings).map(([key, value]) => [key, structuredClone(value)]));
  const context = {
    db: {
      async get(key) {
        if (key === LINE_KEY) hooks.onLineGet?.();
        return structuredClone(store.get(key));
      },
      async set(key, value) { store.set(key, structuredClone(value)); },
    },
    log: () => {},
  };
  const journal = join(load, "journal.jsonl");
  const opened = [];
  const open = files.open;
  t.mock.method(files, "open", async (path, ...args) => {
    opened.push(path);
    return open(path, ...args);
  });
  syncBuiltinESMExports();
  t.after(async () => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    await files.rm(data, { recursive: true, force: true });
  });
  return {
    store, journal, context, hooks,
    journalReads: () => opened.filter((path) => path === journal).length,
    holds: (runs) => fs.writeFileSync(join(load, "holds.json"), JSON.stringify(runs)),
    write: (body) => fs.writeFileSync(journal, body),
    read: () => server.actions.read(null, context),
  };
}

const wall = Date.parse("2026-01-15T12:30:00.000Z");
const base = wall - 30 * MIN;
const crowd = () => text(...[...Array(40).keys()].flatMap((i) => [
  wait(`h${i}`, `t${i}`, base + i * 1000), admit(`h${i}`, `t${i}`, base + i * 1000), release(`h${i}`, `t${i}`, base + 60_000 + i * 1000, GB),
]));
const waiting = { id: "now", taskId: "tw", state: "waiting", demand: demand(4), joined: base };
const rail = (showFinished) => ({ "display.rail": { showFinished } });

test("with the option off the reading has no finished runs and the journal is converted as before", async (t) => {
  t.mock.method(Date, "now", () => wall);
  const parsed = [];
  const parse = Date.parse;
  t.mock.method(Date, "parse", (value) => (parsed.push(value), parse(value)));
  const s = await serverOn(t);
  s.holds([waiting]);
  s.write(crowd());
  const off = await s.read();
  assert.equal("finished" in off, false);
  const offConversions = parsed.length;
  assert.ok(offConversions < 5, `${offConversions} conversions for 120 lines that name no waiting run`);

  s.store.set("display.rail", { showFinished: true });
  parsed.length = 0;
  const on = await s.read();
  assert.equal(on.finished.runs.length, 40);
  assert.ok(parsed.length >= 120, `${parsed.length} conversions with the option on`);
});

test("either surface turning it on collects the runs, and turning it off removes them again, whatever was cached", async (t) => {
  t.mock.method(Date, "now", () => wall);
  const s = await serverOn(t);
  s.holds([waiting]);
  s.write(crowd());
  assert.equal("finished" in await s.read(), false);
  s.store.set("display.list", { showFinished: true });
  assert.equal((await s.read()).finished.runs.length, 40);
  s.store.set("display.list", { showFinished: false });
  assert.equal("finished" in await s.read(), false);
  s.store.set("display.rail", { showFinished: true });
  assert.equal((await s.read()).finished.runs.length, 40);
});

test("one tail read of the journal gives the finished runs, even with nothing in the line", async (t) => {
  t.mock.method(Date, "now", () => wall);
  const s = await serverOn(t, rail(true));
  s.holds([]);
  s.write(crowd());
  const reading = await s.read();
  assert.deepEqual(reading.runs, []);
  assert.equal(reading.finished.runs.length, 40);
  assert.equal(s.journalReads(), 1);
  // The newest first: the last one written left the line last.
  assert.equal(reading.finished.runs[0].id, "h39");
  assert.equal(reading.finished.from, base, "the first record the journal holds");
});

test("with the option off and nothing in the line the journal is not opened at all", async (t) => {
  t.mock.method(Date, "now", () => wall);
  const s = await serverOn(t);
  s.holds([]);
  s.write(crowd());
  assert.deepEqual(await s.read(), { at: wall, runs: [] });
  assert.equal(s.journalReads(), 0);
});

test("an unchanged journal is reused, and the saved finished runs age out of the hour without a new parse", async (t) => {
  let now = wall;
  t.mock.method(Date, "now", () => now);
  t.mock.method(performance, "now", () => now - wall);
  const parsed = [];
  const parse = Date.parse;
  t.mock.method(Date, "parse", (value) => (parsed.push(value), parse(value)));
  const s = await serverOn(t, rail(true));
  s.holds([]);
  s.write(crowd());
  assert.equal((await s.read()).finished.runs.length, 40);
  // Run i left the line at wall - 29 min + i s. 20 minutes on, the hour still reaches back before all of them.
  parsed.length = 0;
  now = wall + 20 * MIN;
  assert.equal((await s.read()).finished.runs.length, 40);
  // An hour after run 20 left the line, runs 20 to 39 remain.
  now = wall + 31 * MIN + 20_000;
  assert.equal((await s.read()).finished.runs.length, 20);
  assert.deepEqual(parsed, [], "the journal was parsed again though it had not changed");
});

test("a journal cut to its last MiB reports its first complete record as where the hour is covered from", async (t) => {
  t.mock.method(Date, "now", () => wall);
  const s = await serverOn(t, rail(true));
  s.holds([]);
  // Every record is the same length, so which one the cut falls in is arithmetic, not a reading of the code under test.
  const record = (i) => JSON.stringify({ ...wait(`c${String(i).padStart(6, "0")}`, "tc", wall - 40 * MIN + i * 1000), pad: "x".repeat(40) }) + "\n";
  const length = record(100).length;
  assert.equal(record(0).length, length);
  const count = Math.ceil((1024 * 1024) / length) + 500;
  s.write(Array.from({ length: count }, (_, i) => record(i)).join("") + text(
    wait("last", "tl", wall - 10 * MIN), admit("last", "tl", wall - 10 * MIN), release("last", "tl", wall - 9 * MIN, GB),
  ));
  const size = fs.statSync(s.journal).size;
  const start = size - 1024 * 1024;
  const firstWhole = Math.ceil(start / length);
  const reading = await s.read();
  assert.equal(reading.finished.from, wall - 40 * MIN + firstWhole * 1000);
  assert.deepEqual(reading.finished.runs.map((run) => run.id), ["last"]);
});

test("finished runs are kept in the saved reading under the line's own key", async (t) => {
  t.mock.method(Date, "now", () => wall);
  const s = await serverOn(t, rail(true));
  s.holds([]);
  s.write(crowd());
  await s.read();
  assert.equal(s.store.get(LINE_KEY).finished.runs.length, 40);
});

test("a journal append while a read is being saved keeps the finished runs that read found", async (t) => {
  t.mock.method(Date, "now", () => wall);
  const s = await serverOn(t, rail(true));
  s.holds([]);
  s.write(crowd());
  // Infinitary appends to the journal all the time while runs are active; the saved reading is checked after that.
  s.hooks.onLineGet = () => fs.appendFileSync(s.journal, text(wait("later", "tl", wall - MIN)));
  const reading = await s.read();
  assert.equal(reading.finished.runs.length, 40);
  assert.equal(s.store.get(LINE_KEY).finished.runs.length, 40);
});

test("a journal Infinitary has already trimmed, starting inside the hour, says where it starts", async (t) => {
  t.mock.method(Date, "now", () => wall);
  const s = await serverOn(t, rail(true));
  s.holds([]);
  s.write(text(wait("a", "ta", wall - 20 * MIN), admit("a", "ta", wall - 20 * MIN), release("a", "ta", wall - 18 * MIN, GB)));
  const reading = await s.read();
  assert.equal(reading.finished.from, wall - 20 * MIN);
  assert.equal(reading.finished.runs.length, 1);
});
