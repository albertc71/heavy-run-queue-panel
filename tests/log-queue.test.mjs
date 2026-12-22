import assert from "node:assert/strict";
import files, { appendFile, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LogQueue, createLogReader } from "../log-queue.server.ts";
import { GB, MIN, admit, exited, lapse, release, text, wait } from "./journal-fixtures.mjs";

// The queue of a Windows computer, rebuilt from Infinitary's log. The source is the accepted plan: check the rebuilt
// runs against the numbers in the log, say incomplete when they differ, never show an empty queue instead, and go on
// behind the last line after a trim. The words in `why` are Infinitary's own. log-queue.machine.test.mjs checks the
// same over every order of steps.

const LEFT = "it left the line: its process group ended";
const TOOK = "it took back the place its earlier wait kept";
const at = Date.parse("2026-01-15T12:00:00.000Z");
const second = 1_000;
/** Infinitary counts the runs that run already, without the one that starts. */
const starts = (hold, task, time, running, gb) => ({ ...admit(hold, task, time, gb), running });
const blocked = (hold, task, time, running, gb) => ({ ...starts(hold, task, time, running, gb), event: "blocked", basis: undefined });

function follow(lines, fromStart = true) {
  const queue = new LogQueue(fromStart);
  for (const line of lines) queue.apply(line);
  return queue;
}
const listed = (queue) => queue.runs().map(({ id, state }) => `${id} ${state}`);

test("the log gives each run with its size, its times and whether it runs", () => {
  const queue = follow([
    wait("a", "APP-1", at), starts("a", "APP-1", at, 0),
    wait("b", "APP-2", at + MIN, 12), blocked("b", "APP-2", at + MIN, 1, 12),
    { ...wait("c", "APP-3", at + 2 * MIN), ahead: 1 }, starts("c", "APP-3", at + 2 * MIN, 1),
    exited("a", "APP-1", at + 3 * MIN, GB),
    release("c", "APP-3", at + 4 * MIN, GB),
  ]);
  assert.equal(queue.whole(), true);
  assert.deepEqual(queue.runs(), [
    { id: "a", taskId: "APP-1", state: "running", demand: { cpu: 2, memoryBytes: 4 * GB }, joined: at, admitted: at, exitedAt: at + 3 * MIN },
    { id: "b", taskId: "APP-2", state: "waiting", demand: { cpu: 2, memoryBytes: 12 * GB }, joined: at + MIN },
  ]);
});

for (const [name, back, joined] of [
  ["within 2 minutes keeps the time it first joined", at + 3 * MIN, at + MIN],
  ["that an app restart ended keeps it for a day", at + 20 * 60 * MIN, at + MIN],
  ["after more than a day has none to take", at + 25 * 60 * MIN, at + 25 * 60 * MIN],
]) {
  test(`a run that takes back its place ${name}`, () => {
    const queue = follow([
      wait("a", "APP-1", at), starts("a", "APP-1", at, 0),
      wait("b", "APP-2", at + MIN), blocked("b", "APP-2", at + MIN, 1),
      { ...release("b", "APP-2", at + 2 * MIN), why: LEFT },
      { ...wait("b2", "APP-2", back), why: TOOK },
    ]);
    assert.deepEqual(queue.runs().filter(({ id }) => id === "b2").map((run) => run.joined), [joined]);
    // Its Windows job is as old as its own line, not as the place.
    assert.equal(queue.startedAt().get("b2"), back);
  });
}

// The panel lists runs of one priority in this order, next on top, so a kept place has to show here.
test("a run that takes back its place is listed before the runs that joined after it did", () => {
  const queue = follow([
    wait("a", "APP-1", at), starts("a", "APP-1", at, 0),
    wait("b", "APP-2", at + MIN), blocked("b", "APP-2", at + MIN, 1),
    { ...wait("c", "APP-3", at + 90 * second), ahead: 1 },
    { ...release("b", "APP-2", at + 2 * MIN), why: LEFT },
    { ...wait("b2", "APP-2", at + 3 * MIN), why: TOOK },
  ]);
  assert.deepEqual(listed(queue), ["a running", "b2 waiting", "c waiting"]);
});

test("a lost line is noticed at the next number, and the queue is whole again once the numbers agree", () => {
  const lines = [
    wait("a", "APP-1", at), starts("a", "APP-1", at, 0),
    wait("b", "APP-2", at + MIN), starts("b", "APP-2", at + MIN, 1),
    // Lost: the release of a.
    wait("c", "APP-3", at + 3 * MIN), starts("c", "APP-3", at + 3 * MIN, 1),
  ];
  const queue = follow(lines);
  assert.deepEqual([queue.whole(), listed(queue)], [false, ["a running", "b running", "c running"]]);
  for (const [hold, task] of [["b", "APP-2"], ["c", "APP-3"]]) queue.apply(release(hold, task, at + 4 * MIN));
  queue.apply(wait("d", "APP-4", at + 5 * MIN));
  queue.apply(starts("d", "APP-4", at + 5 * MIN, 0));
  assert.deepEqual([queue.whole(), listed(queue)], [true, ["d running"]]);
});

// Finding from the Windows proof: a queue that only asks for no more runs ahead than it lists missed most lost ends of
// waiting runs.
test("a waiting run whose end was lost is noticed by a lower number ahead, and gone once nothing is first in line", () => {
  const queue = follow([
    wait("a", "APP-1", at), starts("a", "APP-1", at, 0),
    wait("b", "APP-2", at + MIN), blocked("b", "APP-2", at + MIN, 1),
    { ...wait("c", "APP-3", at + 2 * MIN), ahead: 1 },
    // Lost: c leaves the line.
    { ...wait("d", "APP-4", at + 3 * MIN), ahead: 1 },
  ]);
  assert.deepEqual([queue.whole(), listed(queue)], [false, ["a running", "b waiting", "c waiting", "d waiting"]]);
  queue.apply(starts("b", "APP-2", at + 4 * MIN, 1));
  queue.apply(starts("d", "APP-4", at + 4 * MIN, 2));
  queue.settle(at + 4 * MIN + 5 * second);
  assert.deepEqual([queue.whole(), listed(queue)], [true, ["a running", "b running", "d running"]]);
});

// Finding from review: a start that nobody collects for 2 minutes lapses, and the run starts again later.
test("a run that starts again is listed as running, also when the line that put it back in line was lost", () => {
  const queue = follow([
    wait("a", "APP-1", at), starts("a", "APP-1", at, 0),
    // Lost: a lapses.
    starts("a", "APP-1", at + 3 * MIN, 0),
  ]);
  assert.deepEqual([queue.whole(), listed(queue)], [true, ["a running"]]);
});

// Finding from review: only a run that is back in line is named as first.
test("a run whose start lapsed counts among those ahead again once it is named as first in line", () => {
  const queue = follow([
    wait("a", "APP-1", at), starts("a", "APP-1", at, 0),
    wait("b", "APP-2", at + MIN), starts("b", "APP-2", at + MIN, 1),
    lapse("a", "APP-1", at + 2 * MIN),
    blocked("a", "APP-1", at + 3 * MIN, 1),
    { ...wait("c", "APP-3", at + 4 * MIN), ahead: 1 },
  ]);
  assert.deepEqual([queue.whole(), listed(queue)], [true, ["a waiting", "b running", "c waiting"]]);
});

test("a queue with a run of unknown size is not whole and leaves that run out", () => {
  const { demand, ...disk } = blocked("a", "APP-1", at, 0);
  const queue = follow([disk]);
  assert.deepEqual([queue.whole(), queue.runs()], [false, []]);
  queue.apply(starts("a", "APP-1", at + MIN, 0));
  assert.deepEqual(listed(queue), ["a running"]);
});

/** A log as Infinitary keeps it: lines are added at its end, and a trim puts a new file with the newest ones in place. */
async function logFile(t, first = Date.now()) {
  const folder = await mkdtemp(join(tmpdir(), "queue-log-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "journal.jsonl");
  return {
    path, first,
    add: (...lines) => appendFile(path, text(...lines)),
    trimTo: async (...lines) => {
      await writeFile(`${path}.tmp`, text(...lines));
      await rename(`${path}.tmp`, path);
    },
  };
}

test("a trim that drops a running run's start changes nothing for a reader that follows the log", async (t) => {
  const log = await logFile(t);
  const read = createLogReader(log.path);
  const now = log.first;
  const last = starts("b", "APP-2", now + second, 1);
  await log.add(wait("a", "APP-1", now), starts("a", "APP-1", now, 0), wait("b", "APP-2", now + second), last);
  assert.deepEqual([(await read(true)).state, (await read(true)).runs.length], ["ok", 2]);
  await log.trimTo(last, release("b", "APP-2", now + 2 * second));
  const { state, runs } = await read(true);
  assert.deepEqual([state, runs.map(({ id }) => id)], ["ok", ["a"]]);
});

test("a reader that starts on a trimmed log says incomplete until Infinitary's number agrees", async (t) => {
  const log = await logFile(t);
  const read = createLogReader(log.path);
  const now = log.first;
  const seen = async () => {
    const { state, runs } = await read(true);
    return [state, runs.map(({ id }) => id).sort()];
  };
  // The start of a, which still runs, is gone, and at first no line says that anything runs.
  await log.add(release("z", "APP-9", now - 60 * MIN), wait("b", "APP-2", now));
  assert.deepEqual(await seen(), ["incomplete", ["b"]]);
  await log.add(starts("b", "APP-2", now, 1));
  assert.deepEqual(await seen(), ["incomplete", ["b"]]);
  await log.add(exited("a", "APP-1", now + second, GB), wait("c", "APP-3", now + 2 * second), starts("c", "APP-3", now + 2 * second, 1));
  assert.deepEqual(await seen(), ["ok", ["a", "b", "c"]]);
});

test("a missing log is not an empty queue, half a line waits for its rest, and a log that stays unreadable is said to be", async (t) => {
  const log = await logFile(t);
  const read = createLogReader(log.path);
  const { at, ...missing } = await read(true);
  assert.deepEqual(missing, { state: "incomplete", runs: [], startedAt: new Map(), text: "", unwritten: true });
  const line = text(wait("a", "APP-1", log.first));
  await appendFile(log.path, line.slice(0, 40));
  assert.deepEqual((await read(true)).runs, []);
  await appendFile(log.path, line.slice(40));
  assert.deepEqual([(await read(true)).state, (await read(true)).runs.length], ["ok", 1]);
  await rm(log.path);
  const states = [];
  for (let tries = 0; tries < 5; tries++) states.push((await read(true)).state);
  assert.deepEqual(states, ["ok", "ok", "ok", "ok", "unreadable"]);
});

test("a look that begins while a slower one still reads counts every line once", async (t) => {
  const log = await logFile(t);
  const open = files.open;
  const has = Promise.withResolvers();
  const held = Promise.withResolvers();
  let opens = 0;
  t.mock.method(files, "open", async (...args) => {
    const nth = ++opens;
    const file = await open(...args);
    if (nth > 1) return file;
    const close = file.close.bind(file);
    // The first look has the log's first two lines by now.
    file.close = async () => { has.resolve(); await held.promise; await close(); };
    return file;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const read = createLogReader(log.path);
  await log.add(wait("a", "APP-1", log.first), starts("a", "APP-1", log.first, 0));
  const first = read(true);
  await has.promise;
  await log.add(wait("b", "APP-2", log.first + second), starts("b", "APP-2", log.first + second, 1));
  const later = read(true);
  await new Promise(setImmediate);
  // A reader that let the later look start would finish it first.
  if (opens > 1) await later;
  held.resolve();
  await Promise.all([first, later]);
  const { state, runs } = await read(true);
  assert.deepEqual([state, runs.map(({ id }) => id)], ["ok", ["a", "b"]]);
});

test("a log that is there but cannot be read is never taken for one that is not written yet", async (t) => {
  const log = await logFile(t);
  await mkdir(log.path);
  const read = createLogReader(log.path);
  const seen = [];
  for (let tries = 0; tries < 5; tries++) {
    const { state, unwritten } = await read(true);
    seen.push([state, unwritten]);
  }
  assert.deepEqual(seen, [...Array(4).fill(["incomplete", false]), ["unreadable", false]]);
});
