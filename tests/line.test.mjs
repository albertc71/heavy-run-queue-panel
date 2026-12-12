import assert from "node:assert/strict";
import test from "node:test";
import { asLineReading, deriveLine, latestBlock } from "../line.ts";

const joined = Date.parse("2026-01-15T11:48:00Z");
const readAt = joined + 720_000;
const demand = { cpu: 6, memoryBytes: 2 ** 30 };
const run = { id: "C1", taskId: "C", state: "waiting", joined, demand };
const block = { event: "blocked", hold: "C1", taskId: "C", demand, at: joined + 60_000, capacity: null };

// The arrival-order display must not reuse a block after a hold leaves or rejoins the wait.
test("only the latest matching observation of the current wait survives a cache round trip", () => {
  const events = [
    [block, block.at],
    [{ ...block, at: joined + 120_000, pressure: "critical" }, joined + 120_000],
    [{ ...block, hold: "C2" }, null],
    ...["wait", "admit", "lapse", "release", "exited"].map(event => [{ ...block, event }, undefined]),
    ...[{ at: joined - 1 }, { at: readAt + 1 }, { at: NaN }, { taskId: "B" }, { demand: { ...demand, cpu: 1 } },
      { capacity: {} }, { pressure: "invalid" }].map(change => [{ ...block, ...change }, undefined]),
  ];
  for (const state of ["waiting", "running"]) {
    for (const [first, a] of events) {
      for (const [last, b] of events) {
        const saved = { ...run, state };
        const fact = latestBlock(saved, [first, last], readAt);
        const expected = state === "waiting" ? (b === null ? a ?? undefined : b) : undefined;
        assert.equal(fact?.at, expected);
        const reading = asLineReading({ at: readAt, runs: [{ ...saved, block: fact }], front: block });
        assert.equal(reading.runs[0].block?.at, expected);
      }
    }
  }
});

// The two loadLineOrder examples rank C and Y2 first, unlike their saved order.
test("arrival order keeps separate runs and attaches history to the later wait", () => {
  for (const [first, last] of [["B1", "C1"], ["X2", "Y2"]]) {
    const waits = [first, last].map(id => ({ ...run, id, taskId: id[0] }));
    const history = { ...block, hold: last, taskId: last[0] };
    const runs = waits.map(wait => ({ ...wait, block: history }));
    const { waiting } = deriveLine(asLineReading({ at: readAt, runs }).runs);
    assert.deepEqual(waiting.map(row => [row.id, row.block?.hold]), [[first, undefined], [last, last]]);
  }
});
