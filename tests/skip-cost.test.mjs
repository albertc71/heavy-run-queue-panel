import assert from "node:assert/strict";
import test from "node:test";
import { coveredWaits, skipCost, targets } from "../cards/requests.ts";

// Asked for (HERQ-94 proposal 4): Ask to start sooner shows memory and processors in use now plus the asks of the
// waiting runs the picked choice covers, against the computer's size, and says so when either passes it.
const GB = 2 ** 30;
const task = { id: "Q", key: "QA-12", title: "Run the browser tests", priority: 1, status: "active" };
const joined = Date.parse("2026-01-15T11:48:00Z");
const run = (id, cpu, gb) => ({ id, taskId: "Q", state: "waiting", joined, demand: { cpu, memoryBytes: gb * GB } });
const waits = [run("d", 3, 4), run("e", 2, 2)];
const computer = (memoryUsed, cpuUsed, extra) => ({
  cpu: 12, memoryBytes: 16 * GB, cpuUsed, memoryUsedBytes: memoryUsed === null ? null : Math.round(memoryUsed * GB), ...extra,
});
const words = (cost) => cost.rows.map((row) => [row.label, row.now, row.caption, row.over]);

test("a computer that cannot hold the covered asks says what passes: the HERQ-94 mock-up's numbers", () => {
  const cost = skipCost(computer(11.4, 7.8), waits, "QA-12");
  assert.equal(cost.verdict, "over");
  assert.deepEqual(words(cost), [
    ["Memory", "17.4 / 16 GB", "11.4 in use + 6 for QA-12", true],
    ["CPU", "12.8 / 12", "7.8 busy + 5 for QA-12", true],
  ]);
  const [memory] = cost.rows;
  // The bar scales to the larger of use plus asks and the computer's size, with the tick at the size.
  assert.ok(Math.abs(memory.tickShare - 16 / 17.4) < 1e-9);
  assert.ok(Math.abs(memory.usedShare + memory.askedShare - 1) < 1e-9);
});

test("one total passed is enough to turn the box over, and one that is not passed stays not over", () => {
  const memoryOnly = skipCost(computer(11.4, 3), waits, "QA-12");
  assert.equal(memoryOnly.verdict, "over");
  assert.deepEqual(memoryOnly.rows.map((row) => row.over), [true, false]);
  const cpuOnly = skipCost(computer(2, 7.8), waits, "QA-12");
  assert.equal(cpuOnly.verdict, "over");
  assert.deepEqual(cpuOnly.rows.map((row) => row.over), [false, true]);
});

test("use plus asks that land exactly on the computer's size fit; a hair more does not print as the size", () => {
  const exact = skipCost(computer(10, 7), waits, "QA-12");
  assert.equal(exact.verdict, "fits");
  assert.deepEqual(words(exact), [
    ["Memory", "16 / 16 GB", "10 in use + 6 for QA-12", false],
    ["CPU", "12 / 12", "7 busy + 5 for QA-12", false],
  ]);
  assert.equal(exact.rows[0].tickShare, 1);
  const hair = skipCost(computer(10.04, 7), waits, "QA-12");
  assert.equal(hair.verdict, "over");
  assert.equal(hair.rows[0].now, "16.1 / 16 GB");
});

test("room on both counts reads as fitting", () => {
  const cost = skipCost(computer(4, 2.5), waits, "QA-12");
  assert.equal(cost.verdict, "fits");
  assert.deepEqual(words(cost), [
    ["Memory", "10 / 16 GB", "4 in use + 6 for QA-12", false],
    ["CPU", "7.5 / 12", "2.5 busy + 5 for QA-12", false],
  ]);
});

test("without a reading of what is in use, nothing claims the runs fit, but asks alone past the size still say more", () => {
  const unread = skipCost(computer(null, null), waits, "QA-12");
  assert.equal(unread.verdict, "unknown");
  assert.deepEqual(words(unread), [
    ["Memory", "6+ / 16 GB", "In use unavailable + 6 for QA-12", false],
    ["CPU", "5+ / 12", "Busy unavailable + 5 for QA-12", false],
  ]);
  assert.equal(skipCost(computer(11.4, null), waits, "QA-12").verdict, "over");
  assert.equal(skipCost(computer(null, 3), waits, "QA-12").verdict, "unknown");
  const big = [run("x", 14, 20)];
  assert.equal(skipCost(computer(null, null), big, "QA-12").verdict, "over");
});

test("there is no box without a computer size or a covered run", () => {
  assert.equal(skipCost(null, waits, "QA-12"), null);
  assert.equal(skipCost(computer(4, 2), [], "QA-12"), null);
});

test("the covered runs follow the picked choice: urgent covers none, both skips cover every wait", () => {
  const [target] = targets([task], waits);
  assert.deepEqual(coveredWaits(target, null), []);
  assert.deepEqual(coveredWaits(target, "urgent"), []);
  assert.deepEqual(coveredWaits(target, "version"), waits);
  assert.deepEqual(coveredWaits(target, "task"), waits);
  const [single] = targets([task], [waits[0]]);
  assert.equal(skipCost(computer(4, 2), coveredWaits(single, "task"), "QA-12").rows[0].caption, "4 in use + 4 for QA-12");
});

// The captain's review choice: the box counts what the running runs hold plus other apps, as Memory now does, so a wait
// that Memory now calls short is not called fitting by the box.
const room = (heldGb, otherGb) => ({
  totalBytes: 16 * GB, heldBytes: heldGb * GB, otherBytes: otherGb * GB, freeBytes: Math.max(0, 16 - heldGb - otherGb) * GB,
});

test("with the memory room the box counts what runs hold plus other apps, not what is in use", () => {
  // 9.4 GB held by running runs whose use is only 7.6 GB, and 3.8 GB used by other apps.
  const cost = skipCost(computer(11.4, 3), [run("d", 3, 4)], "QA-12", room(9.4, 3.8));
  assert.equal(cost.verdict, "over");
  assert.deepEqual(words(cost).slice(0, 1), [["Memory", "17.2 / 16 GB", "13.2 held or in use + 4 for QA-12", true]]);
  const inUse = skipCost(computer(11.4, 3), [run("d", 3, 4)], "QA-12");
  assert.equal(inUse.verdict, "fits", "memory in use alone leaves 4.6 GB, which is what the box said before");
});

test("with the memory room a covered ask that fits in what is free reads as fitting", () => {
  const cost = skipCost(computer(11.4, 3), [run("e", 2, 2)], "QA-12", room(9.4, 3.8));
  assert.equal(cost.verdict, "fits");
  assert.deepEqual(words(cost).slice(0, 1), [["Memory", "15.2 / 16 GB", "13.2 held or in use + 2 for QA-12", false]]);
});

test("without the memory room the box keeps counting memory in use", () => {
  const cost = skipCost(computer(11.4, 7.8), waits, "QA-12", null);
  assert.equal(cost.verdict, "over");
  assert.deepEqual(words(cost), [
    ["Memory", "17.4 / 16 GB", "11.4 in use + 6 for QA-12", true],
    ["CPU", "12.8 / 12", "7.8 busy + 5 for QA-12", true],
  ]);
});
