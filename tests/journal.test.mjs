import assert from "node:assert/strict";
import test from "node:test";
import { latestBlock, withJournal } from "../journal.ts";
import { byTask } from "../line.ts";

const joined = Date.parse("2026-01-15T11:48:00.000Z");
const readAt = joined + 720_000;
const demand = { cpu: 6, memoryBytes: 2 ** 30 };
const run = { id: "C1", taskId: "C", state: "waiting", joined, demand };
const block = { event: "blocked", hold: "C1", taskId: "C", demand, at: joined + 60_000, capacity: null };

// Moved from line.test.mjs. The half that checked the saved copy a second time is dropped:
// the panel no longer re-checks a reading the server already checked.
test("only the latest matching observation of the current wait survives", () => {
  const events = [
    [block, block.at],
    [{ ...block, at: joined + 120_000, pressure: "critical" }, joined + 120_000],
    [{ ...block, hold: "C2" }, null],
    ...["wait", "admit", "lapse", "release", "exited"].map((event) => [{ ...block, event }, undefined]),
    ...[{ at: joined - 1 }, { at: readAt + 1 }, { at: NaN }, { taskId: "B" }, { demand: { ...demand, cpu: 1 } },
      { capacity: {} }, { pressure: "invalid" }].map((change) => [{ ...block, ...change }, undefined]),
  ];
  for (const state of ["waiting", "running"]) {
    for (const [first, a] of events) {
      for (const [last, b] of events) {
        const saved = { ...run, state };
        const fact = latestBlock(saved, [first, last], readAt);
        const expected = state === "waiting" ? (b === null ? a ?? undefined : b) : undefined;
        assert.equal(fact?.at, expected);
      }
    }
  }
});

const iso = (at) => new Date(at).toISOString();
const text = (lines) => lines.map((line) => JSON.stringify({ ...line, at: iso(line.at) })).join("\n");

// The facts below are today's rules, typed out, not read back from the reader.
test("journal details match today's reader", () => {
  const asked = withJournal([run], text([
    { event: "wait", hold: "C1", taskId: "C", demand, at: joined },
    { event: "wait", hold: "C1", taskId: "C", demand, at: joined + 60_000 },
    { event: "blocked", hold: "C1", taskId: "C", demand, at: joined + 120_000, capacity: null, pressure: "warning" },
  ]), readAt);
  assert.equal(asked[0].tries, 2);
  assert.equal(asked[0].firstAsked, joined);
  assert.deepEqual(asked[0].block, { at: joined + 120_000, free: null, pressure: "warning" });

  // An admit of this same run does not wipe earlier asks. A later wait still counts them.
  const again = withJournal([{ ...run, id: "C1" }], text([
    { event: "wait", hold: "C1", taskId: "C", demand, at: joined },
    { event: "admit", hold: "C1", taskId: "C", demand, at: joined + 30_000 },
    { event: "wait", hold: "C1", taskId: "C", demand, at: joined + 60_000 },
  ]), readAt);
  assert.equal(again[0].tries, 2);
  assert.equal(again[0].firstAsked, joined);

  // A later ask of a different size does not hide a start that already ended this size's count.
  const otherSize = { cpu: 2, memoryBytes: 2 ** 30 };
  const stopped = withJournal([run], text([
    { event: "wait", hold: "C1", taskId: "C", demand, at: joined },
    { event: "wait", hold: "C1", taskId: "C", demand, at: joined + 30_000 },
    { event: "admit", hold: "C2", taskId: "C", demand, at: joined + 60_000 },
    { event: "wait", hold: "C1", taskId: "C", demand: otherSize, at: joined + 90_000 },
  ]), readAt);
  assert.equal(stopped[0].tries, undefined);
  assert.equal(stopped[0].firstAsked, undefined);

  // An admit of another run of this size stops the count, so this run's one ask is not shown.
  const other = withJournal([{ ...run, id: "C2" }], text([
    { event: "wait", hold: "C1", taskId: "C", demand, at: joined },
    { event: "admit", hold: "C1", taskId: "C", demand, at: joined + 30_000 },
    { event: "wait", hold: "C2", taskId: "C", demand, at: joined + 60_000 },
  ]), readAt);
  assert.equal(other[0].tries, undefined);

  const running = { ...run, state: "running", admitted: joined + 30_000 };
  const ended = withJournal([running], text([
    { event: "admit", hold: "C1", taskId: "C", demand, at: joined + 30_000 },
    { event: "exited", hold: "C1", taskId: "C", demand, at: joined + 90_000 },
  ]), readAt);
  assert.equal(ended[0].exitedAt, joined + 90_000);

  const resumed = withJournal([running], text([
    { event: "exited", hold: "C1", taskId: "C", demand, at: joined + 90_000 },
    { event: "admit", hold: "C1", taskId: "C", demand, at: joined + 120_000 },
  ]), readAt);
  assert.equal(resumed[0].exitedAt, undefined);

  // A later line for the hold, and a damaged time, both keep an older block from coming back.
  const cleared = withJournal([run], text([
    { event: "blocked", hold: "C1", taskId: "C", demand, at: joined + 60_000, capacity: null },
    { event: "wait", hold: "C1", taskId: "C", demand, at: joined + 90_000 },
  ]), readAt);
  assert.equal(cleared[0].block, undefined);
  const damaged = withJournal([run], [
    JSON.stringify({ event: "blocked", hold: "C1", taskId: "C", demand, at: iso(joined + 60_000), capacity: null }),
    JSON.stringify({ event: "blocked", hold: "C1", taskId: "C", demand, at: "not-a-time", capacity: null }),
  ].join("\n"), readAt);
  assert.equal(damaged[0].block, undefined);
});

test("arrival order keeps separate runs and attaches history to the later wait", () => {
  for (const [first, last] of [["B1", "C1"], ["X2", "Y2"]]) {
    const waits = [first, last].map((id) => ({ ...run, id, taskId: id[0] }));
    const detailed = withJournal(waits, text([
      { event: "blocked", hold: last, taskId: last[0], demand, at: joined + 60_000, capacity: null },
    ]), readAt);
    assert.deepEqual(byTask(detailed).map((group) => group.taskId), [first[0], last[0]]);
    assert.deepEqual(detailed.map((row) => [row.id, row.block?.at]), [[first, undefined], [last, joined + 60_000]]);
  }
});
