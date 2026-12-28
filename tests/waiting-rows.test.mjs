import assert from "node:assert/strict";
import test from "node:test";
import { byTask, startOrder } from "../line.ts";
import { placeInLine, waitingSummary } from "../words.ts";

const GB = 2 ** 30;
const start = Date.parse("2026-01-15T11:48:00.000Z");

// Asked for: the waiting list shows one row per task. Every waiting run belongs to exactly one row, and rows follow the
// order of their first runs. start-order.test.mjs owns the order of the line itself.
test("bounded check: in every line of up to 5 runs, each waiting run is in one row and the rows follow their first runs", () => {
  const kinds = ["A", "B", "C"].flatMap((taskId) => [
    { taskId, state: "waiting", demand: { cpu: 1, memoryBytes: GB } },
    { taskId, state: "running", demand: { cpu: 1, memoryBytes: GB } },
  ]);
  const levels = [0, 2, undefined];
  const boards = levels.flatMap((A) => levels.flatMap((B) => levels.map((C) => ({ A, B, C }))));
  let cases = 0;
  let lines = [[]];
  for (let length = 1; length <= 5; length++) {
    lines = lines.flatMap((line) => kinds.map((kind) => [...line, kind]));
    for (const line of lines) {
      const runs = line.map((kind, index) => ({ ...kind, id: `run-${index}`, joined: start + index }));
      const waiting = runs.filter((run) => run.state === "waiting");
      for (const priorities of boards) {
        const order = startOrder(runs, (id) => priorities[id]).waiting;
        const rows = byTask(order);
        const listed = rows.flatMap((row) => row.runs);
        const firsts = rows.map((row) => order.indexOf(row.runs[0]));
        const broken = listed.length !== waiting.length || waiting.some((run) => !listed.includes(run))
          // One row a task, holding that task's runs alone, in their order.
          || new Set(rows.map((row) => row.taskId)).size !== rows.length
          || rows.some((row) => row.runs.some((run) => run.taskId !== row.taskId))
          || rows.some((row) => row.runs.some((run, i) => i > 0 && order.indexOf(run) <= order.indexOf(row.runs[i - 1])))
          || firsts.some((place, i) => i > 0 && place <= firsts[i - 1]);
        if (broken) assert.fail(`rows ${JSON.stringify(rows.map((row) => [row.taskId, row.runs.map((run) => run.id)]))} for ${JSON.stringify({ runs, priorities })}`);
        cases++;
      }
    }
  }
  assert.equal(cases, (6 + 36 + 216 + 1296 + 7776) * 27);
});

test("an opened run says its place in line", () => {
  assert.deepEqual([0, 1, 2, 3, 10, 11, 12, 20, 21, 110, 111, 121, 151, undefined].map(placeInLine), [
    "Next in line", "2nd in line", "3rd in line", "4th in line", "11th in line", "12th in line", "13th in line", "21st in line",
    "22nd in line", "111th in line", "112th in line", "122nd in line", "152nd in line", "Place unknown",
  ]);
});

// Asked for: the heading reads "Waiting 152 · 60 tasks, next on top, can change".
test("the Waiting heading counts the tasks before it says what the order is", () => {
  assert.equal(waitingSummary("next on top, can change", 152, 60), "60 tasks, next on top, can change");
  assert.equal(waitingSummary("order when last read", 3, 1), "1 task, order when last read");
  assert.equal(waitingSummary(undefined, 152, 60), "60 tasks");
  // Every row is one run, so the count beside the words says it already.
  assert.equal(waitingSummary("next on top, can change", 5, 5), "next on top, can change");
  assert.equal(waitingSummary("next on top, can change", 5), "next on top, can change");
  assert.equal(waitingSummary(undefined, 1, 1), undefined);
});
