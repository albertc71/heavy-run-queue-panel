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

function waitNotes(ahead, ...entries) {
  const { runs } = withJournal([run], entries.map((entry) => JSON.stringify(entry)).join("\n"), readAt);
  return notes(runs[0], ahead);
}

// Asked for: the number ahead when a run joined read as its present place, so a wait says its place in the drawn order.
test("a waiting run says how many runs start before it, whatever its log line counted when it joined", () => {
  const joinedBehind = { ...wait, ahead: 3 };
  assert.deepEqual(waitNotes(0, joinedBehind), ["Next in line."]);
  assert.deepEqual(waitNotes(1, joinedBehind), ["One run is ahead."]);
  assert.deepEqual(waitNotes(4, joinedBehind), ["4 runs are ahead."]);
  assert.deepEqual(waitNotes(undefined, joinedBehind), [unavailable]);
});

// PERS-27: explain each wait in plain words using the recorded reason.
test("a recorded block says why the run could not start, and that it was first only then once others are ahead", () => {
  const blocked = { ...wait, event: "blocked", at: new Date(joined + 60_000).toISOString() };
  for (const [reading, why] of [
    [{ capacity: { cpu: 2, memoryBytes: 3 * 2 ** 30 } }, "but only 2 processors and 3 GB were free\\.$"],
    [{ capacity: null, pressure: "warning" }, "but the computer was low on memory\\.$"],
    [{ capacity: null }, "but Infinitary could not tell how much was free\\.$"],
  ]) {
    for (const [ahead, place] of [[undefined, "^First in line at [^,]+, "], [0, "^First in line at [^,]+, "], [2, "^2 runs are ahead\\. It was first at [^,]+, "]]) {
      const result = waitNotes(ahead, wait, { ...blocked, ...reading });
      assert.equal(result.length, 1);
      assert.match(result[0], new RegExp(place + why));
    }
  }
});
