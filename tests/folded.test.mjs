import assert from "node:assert/strict";
import test from "node:test";
import { foldedSummary, keepStart, nextChangeIn } from "../folded.ts";

const MIN = 60_000;
const now = Date.parse("2026-12-18T09:30:00.000Z");
const demand = { cpu: 2, memoryBytes: 2 * 2 ** 30 };
const waiting = (id, taskId, waited) => ({ id, taskId, state: "waiting", joined: now - waited, demand });
const started = (id, taskId, waited, ago) =>
  ({ id, taskId, state: "running", joined: now - ago - waited, admitted: now - ago, demand });
const keys = { a: "APP-7", b: "QA-12", c: "DOC-2" };
const keyOf = (id) => keys[id];
const say = (runs, at = now, kept) => foldedSummary(runs, at, keepStart(kept, runs, at), keyOf);

// Ask: the folded rail's header reads both running and waiting, running first ("2 running · 0 waiting"), and in short
// words ("2 run · 0 wait") where both do not fit beside its buttons; "longest Xm" follows while any run waits.
// The host draws whole parts in order, so the longest wait comes last and is the first part left to hover.
// Chosen (the captain, on the rail-width review): while a start line shows the running count, and a waiting count of
// zero, are said on rest only.
test("the folded rail counts running then waiting runs, then the longest wait", () => {
  const runs = [started("r1", "a", 0, 20 * MIN), started("r2", "c", 0, 5 * MIN),
    waiting("w1", "b", 13 * MIN), waiting("w2", "b", 4 * MIN), waiting("w3", "a", 1 * MIN),
    waiting("w4", "c", 90_000), waiting("w5", "c", 2 * MIN)];
  assert.deepEqual(say(runs), [{ text: "2 run" }, { text: "5 wait", strong: true }, { text: "longest 13m" }]);
  assert.deepEqual(say(runs.slice(0, 5).filter((run) => run.id !== "w1")),
    [{ text: "2 run" }, { text: "2 wait" }, { text: "longest 4m" }]);
});

test("without waiting runs the longest part is left out", () => {
  assert.deepEqual(say([started("r1", "a", 0, 20 * MIN)]), [{ text: "1 run" }, { text: "0 wait" }]);
  assert.deepEqual(say([]), [{ text: "0 run" }, { text: "0 wait" }]);
});

// Ask: the waiting count is strong when the longest current wait passes 10 minutes.
test("waiting is strong only once the longest wait passes ten minutes", () => {
  const strong = (waited) => say([waiting("w", "a", waited)]).find((part) => part.text.endsWith(" wait")).strong === true;
  assert.equal(strong(10 * MIN - 1), false);
  assert.equal(strong(10 * MIN), false);
  assert.equal(strong(10 * MIN + 1), true);
  // A younger run in the same line does not undo it.
  assert.deepEqual(say([waiting("old", "a", 11 * MIN), waiting("new", "b", 2 * MIN)])[1], { text: "2 wait", strong: true });
  assert.deepEqual(say([waiting("w", "a", 75 * MIN)]).at(-1), { text: "longest 1h 15m" });
});

test("a wait under a minute reads as under a minute", () => {
  assert.deepEqual(say([waiting("w", "a", 20_000)]).at(-1), { text: "longest <1m" });
});

// Ask: "Can't read runs" stays as it is.
test("an unreadable reading says only that it cannot be read", () => {
  assert.deepEqual(foldedSummary(null, now, undefined, keyOf), [{ text: "Can't read runs" }]);
});

// Ask: for two minutes after a run starts having waited at least a minute, a line first: task key as lead,
// "started after waiting 13m", tone ok.
test("a start after a long wait leads the summary as a line for two minutes", () => {
  const runs = [started("r1", "b", 13 * MIN, 30_000), waiting("w1", "a", 9 * MIN)];
  assert.deepEqual(say(runs), [
    { line: "started after waiting 13m", lead: "QA-12", tone: "ok" },
    { text: "1 run", onRest: true }, { text: "1 wait" }, { text: "longest 9m" },
  ]);
});

test("the start line ends two minutes after the start and needs a wait of a minute", () => {
  const lines = (waited, ago) => say([started("r1", "b", waited, ago)]).filter((part) => "line" in part).length;
  assert.equal(lines(13 * MIN, 2 * MIN - 1), 1);
  assert.equal(lines(13 * MIN, 2 * MIN), 0);
  assert.equal(lines(MIN, 0), 1);
  assert.equal(lines(MIN - 1, 0), 0);
  assert.equal(lines(0, 10_000), 0);
});

// The saved line lists runs that joined earlier first, so a waiting run often sits ahead of a just-started one.
test("a waiting run listed before a recent start does not hide it", () => {
  const runs = [waiting("w", "a", 13 * MIN), started("r", "b", 4 * MIN, 10_000)];
  assert.equal(say(runs)[0].lead, "QA-12");
  assert.equal(keepStart(undefined, runs, now).taskId, "b");
});

test("a run with no start time has no line", () => {
  assert.equal(say([waiting("w", "a", 13 * MIN)]).filter((part) => "line" in part).length, 0);
});

test("a newer start replaces an older one", () => {
  const runs = [started("r1", "a", 13 * MIN, 90_000), started("r2", "b", 3 * MIN, 20_000)];
  const [first] = say(runs);
  assert.deepEqual(first, { line: "started after waiting 3m", lead: "QA-12", tone: "ok" });
  assert.equal(say(runs).filter((part) => "line" in part).length, 1);
});

test("an ended run that started recently still counts as a start", () => {
  const run = { ...started("r1", "c", 5 * MIN, 40_000), exitedAt: now - 10_000 };
  assert.equal(say([run])[0].lead, "DOC-2");
});

test("a task that cannot be named leads with the placeholder the rail rows use", () => {
  assert.equal(say([started("r1", "gone", 5 * MIN, 1_000)])[0].lead, "Closed task");
});

// Ask: every part stays within 32 characters.
test("every part stays within 32 characters and at most four parts are sent", () => {
  const long = "T".repeat(60) + "-1";
  const runs = [started("r1", "long", 700 * 60 * MIN + 59 * MIN, 1_000), waiting("w", "a", 1234 * 60 * MIN),
    ...Array.from({ length: 5000 }, (_, i) => waiting("x" + i, "a", 5 * MIN))];
  const parts = foldedSummary(runs, now, keepStart(undefined, runs, now), (id) => id === "long" ? long : keys[id]);
  assert.ok(parts.length <= 4);
  for (const part of parts) {
    for (const words of "text" in part ? [part.text] : [part.line, part.lead]) assert.ok(words.length <= 32, words);
  }
  assert.equal(parts[0].line, "started after waiting 700h 59m");
  assert.equal(parts[0].lead.length, 32);
});

test("the summary can next change when a minute of the longest wait passes", () => {
  assert.equal(nextChangeIn([waiting("w", "a", 3 * MIN + 15_000)], now, undefined), 45_000);
  assert.equal(nextChangeIn([started("r", "a", 0, 20 * MIN)], now, undefined), null);
});

test("the summary can next change at ten minutes and when the start line leaves", () => {
  assert.equal(nextChangeIn([waiting("w", "a", 10 * MIN)], now, undefined), 1);
  assert.equal(nextChangeIn([waiting("w", "a", 9 * MIN + 20_000)], now, undefined), 40_000);
  const lone = [started("r", "a", 5 * MIN, 30_000)];
  assert.equal(nextChangeIn(lone, now, keepStart(undefined, lone, now)), 90_000);
  const runs = [started("r", "a", 5 * MIN, 30_000), waiting("w", "b", 3 * MIN + 55_000)];
  assert.equal(nextChangeIn(runs, now, keepStart(undefined, runs, now)), 5_000);
});

// Ask: for two minutes after a run starts having waited a minute, however soon that run ends and leaves the line.
test("a start line outlives its run leaving the line, until two minutes after the start", () => {
  const first = [started("r1", "b", 13 * MIN, 5_000)];
  const kept = keepStart(undefined, first, now);
  const later = now + 20_000;
  const parts = foldedSummary([], later, keepStart(kept, [], later), keyOf);
  assert.deepEqual(parts, [{ line: "started after waiting 13m", lead: "QA-12", tone: "ok" },
    { text: "0 run", onRest: true }, { text: "0 wait", onRest: true }]);
  const over = now - 5_000 + 2 * MIN;
  assert.deepEqual(foldedSummary([], over, keepStart(kept, [], over), keyOf), [{ text: "0 run" }, { text: "0 wait" }]);
  assert.equal(nextChangeIn([], later, kept), 2 * MIN - 5_000 - 20_000);
});

test("a kept start is replaced by a newer one and not by an older one", () => {
  const kept = keepStart(undefined, [started("r1", "a", 13 * MIN, 30_000)], now);
  assert.equal(keepStart(kept, [started("r2", "b", 3 * MIN, 10_000)], now).taskId, "b");
  assert.equal(keepStart(kept, [started("r3", "c", 3 * MIN, 60_000)], now).taskId, "a");
  assert.equal(keepStart(kept, [], now + 2 * MIN), undefined);
});
