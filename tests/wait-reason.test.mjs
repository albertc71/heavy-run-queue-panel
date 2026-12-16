import assert from "node:assert/strict";
import test from "node:test";
import { withJournal } from "../journal.ts";
import { notes } from "../words.ts";

const joined = Date.parse("2026-01-15T11:48:00.000Z");
const readAt = joined + 120_000;
const demand = { cpu: 4, memoryBytes: 8 * 2 ** 30 };
const run = { id: "b1e4086a", taskId: "837fd841", state: "waiting", joined, demand };
const wait = { event: "wait", hold: run.id, taskId: run.taskId, demand, at: new Date(joined).toISOString() };
const unavailable = "No wait reason is available.";

function waitNotes(...entries) {
  const { runs } = withJournal([run], entries.map((entry) => JSON.stringify(entry)).join("\n"), readAt);
  return notes(runs[0]);
}

// PERS-27: explain each wait in plain words using the recorded reason, not a live rank.
test("a waiting run shows its recorded place at joining or says the reason is unavailable", () => {
  assert.deepEqual(waitNotes(), [unavailable]);
  assert.deepEqual(waitNotes({ ...wait, ahead: 1 }), ["One run was ahead when this run joined."]);
  assert.deepEqual(waitNotes({ ...wait, ahead: 3 }), ["3 runs were ahead when this run joined."]);

  const mismatches = [
    { hold: "b1e4086b" }, { taskId: "837fd842" }, { demand: { ...demand, cpu: 2 } },
    { at: new Date(joined - 1).toISOString() }, { at: new Date(readAt + 1).toISOString() },
    { event: "lapse" },
  ];
  for (const ahead of [0, 1, 3, -1, 1.5, "3", undefined]) {
    for (const mismatch of mismatches) {
      assert.equal(waitNotes({ ...wait, ahead, ...mismatch })[0], unavailable);
    }
  }
  for (const ahead of [0, -1, 1.5, "3", undefined]) {
    assert.deepEqual(waitNotes({ ...wait, ahead }), [unavailable]);
  }
  assert.deepEqual(waitNotes({ ...wait, ahead: 3 }, {
    ...wait, event: "lapse", at: new Date(joined + 60_000).toISOString(),
  }), [unavailable]);
});

test("a later block explains why a wait could not start instead of restating its initial place", () => {
  const blocked = { ...wait, event: "blocked", at: new Date(joined + 60_000).toISOString() };
  for (const [reading, sentenceEnd] of [
    [{ capacity: { cpu: 2, memoryBytes: 3 * 2 ** 30 } }, /but only 2 processors and 3 GB were free\.$/],
    [{ capacity: null, pressure: "warning" }, /but the computer was low on memory\.$/],
    [{ capacity: null }, /but Infinitary could not tell how much was free\.$/],
  ]) {
    const result = waitNotes({ ...wait, ahead: 3 }, { ...blocked, ...reading });
    assert.equal(result.length, 1);
    assert.match(result[0], sentenceEnd);
  }
});
