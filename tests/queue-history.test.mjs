import assert from "node:assert/strict";
import test from "node:test";
import { queueHistory } from "../queue-history.ts";

const now = Date.parse("2026-01-15T12:30:00.000Z");
const minute = 60_000;
const event = (minutes, event, hold, extra = {}) => ({ at: new Date(now - minutes * minute).toISOString(), event, taskId: "APP-7", hold, ...extra });
const text = (lines) => `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
const waiting = (id, joined) => ({ id, taskId: "APP-7", state: "waiting", joined: now - joined * minute, demand: { cpu: 2, memoryBytes: 2 ** 30 } });

test("HERQ-315 counts holds once and retains waits already present at the record's start", () => {
  const history = queueHistory(text([
    event(120, "blocked", "old"),
    event(50, "wait", "new"), event(49, "wait", "new"),
    event(40, "admit", "old"),
    event(30, "wait", "left"), event(20, "release", "left", { why: "it left the line: its caller ended" }),
  ]), [waiting("new", 50), waiting("unseen", 180)], now);
  assert.equal(history.from, now - 120 * minute);
  assert.deepEqual([history.joined, history.started, history.left], [2, 1, 1]);
  assert.equal(history.points[0].waiting, 2);
  assert.equal(history.points.at(-1).waiting, 2);
  assert.equal(history.hourComplete, true);
});

test("HERQ-315 counts a place taken back after restart at its new hold's wait line", () => {
  const history = queueHistory(text([
    event(120, "blocked", "old"),
    event(60, "release", "old", { why: "it left the line: its caller ended" }),
    event(59, "wait", "new"),
  ]), [waiting("new", 180)], now);
  assert.equal(history.reconciled, true);
  assert.equal(history.joined, 1);
  assert.deepEqual(history.points.map((point) => point.waiting), [1, 0, null, 1, 1]);
  assert.equal(history.points[2].at, now - 60 * minute);
});

test("HERQ-315 bounded invariant: a restarted hold enters at its new wait line", () => {
  for (const oldAt of [120, 180, 300]) {
    for (const newAt of [1, 20, 59]) {
      const history = queueHistory(text([
        event(oldAt, "blocked", "old"),
        event(60, "release", "old", { why: "it left the line: its caller ended" }),
        event(newAt, "wait", "new"),
      ]), [waiting("new", oldAt + 60)], now);
      assert.equal(history.reconciled, true);
      assert.deepEqual(history.points.map((point) => point.waiting), [1, 0, null, 1, 1]);
      assert.equal(history.joined, 1);
    }
  }
});

test("HERQ-315 marks stopped intervals and withholds history when the current queue cannot be reconciled", () => {
  const journal = text([
    event(100, "wait", "one"),
    event(50, "stopped", undefined, { why: "could not save" }),
    event(40, "resumed", undefined, { why: "saved again" }),
    event(30, "blocked", "one"),
  ]);
  const history = queueHistory(journal, [waiting("one", 100)], now);
  assert.equal(history.hourComplete, false);
  assert.deepEqual(history.points.filter((point) => point.waiting === null).map((point) => point.at), [now - 50 * minute]);
  assert.ok(history.points.some((point) => point.at === now - 40 * minute && point.waiting === 1));
  const missing = queueHistory(journal, [waiting("another", 5)], now);
  assert.equal(missing.reconciled, false);
  assert.deepEqual(missing.points, []);
});

test("HERQ-315 keeps recorded hold changes while a stop gap is open", () => {
  const history = queueHistory(text([
    event(100, "wait", "one"), event(50, "stopped", undefined), event(45, "wait", "two"), event(40, "resumed", undefined),
  ]), [waiting("one", 100), waiting("two", 45)], now);
  assert.equal(history.reconciled, true);
  assert.equal(history.hourComplete, false);
  assert.equal(history.points.at(-1).waiting, 2);
  assert.deepEqual(history.points.filter((point) => point.at >= now - 50 * minute && point.at <= now - 40 * minute), [
    { at: now - 50 * minute, waiting: null }, { at: now - 40 * minute, waiting: 2 },
  ]);
});

test("HERQ-315 draws an empty queue at zero when runs start, including until it refills", () => {
  const history = queueHistory(text([
    event(80, "wait", "old"), event(60, "admit", "old"), event(30, "wait", "new"),
  ]), [waiting("new", 30)], now);
  assert.deepEqual(history.points.map((point) => point.waiting), [0, 1, 0, 1, 1]);
  assert.equal(history.points[3].at, now - 30 * minute);
});

test("HERQ-315 labels a short or damaged record as incomplete", () => {
  const history = queueHistory(`${text([event(20, "wait", "a")])}{broken\n`, [waiting("a", 20)], now);
  assert.equal(history.from, now - 20 * minute);
  assert.equal(history.hourComplete, false);
  assert.equal(history.reconciled, false);
  assert.deepEqual(history.points, []);
  assert.equal(queueHistory("", [], now), undefined);
});

test("HERQ-315 bounded invariant: the last point matches every queue snapshot of three holds", () => {
  const ids = ["a", "b", "c"];
  for (let journalMask = 0; journalMask < 8; journalMask++) {
    for (let queueMask = 0; queueMask < 8; queueMask++) {
      const lines = [event(120, "refuse", undefined)];
      for (let i = 0; i < ids.length; i++) if (journalMask & (1 << i)) lines.push(event(50 - i, "wait", ids[i]));
      const runs = ids.filter((_, i) => queueMask & (1 << i)).map((id) => waiting(id, 50));
      const history = queueHistory(text(lines), runs, now);
      assert.equal(history.reconciled, journalMask === queueMask);
      if (history.reconciled) assert.equal(history.points.at(-1).waiting, runs.length);
      else assert.deepEqual(history.points, []);
    }
  }
});

test("HERQ-315 bounded invariant: repeated wait records never add a second hold", () => {
  for (let count = 1; count <= 6; count++) {
    for (let repeats = 1; repeats <= 5; repeats++) {
      const lines = [event(120, "blocked", "initial")];
      const runs = [waiting("initial", 180)];
      for (let i = 0; i < count; i++) {
        for (let n = 0; n < repeats; n++) lines.push(event(50 - i - n / 10, "wait", `run-${i}`));
        runs.push(waiting(`run-${i}`, 50 - i));
      }
      const result = queueHistory(text(lines), runs, now);
      assert.equal(result.joined, count);
      assert.equal(result.points.at(-1).waiting, count + 1);
      assert.equal(Math.max(...result.points.map((point) => point.waiting ?? 0)), count + 1);
    }
  }
});
