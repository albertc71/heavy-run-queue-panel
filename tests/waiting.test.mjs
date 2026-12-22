import assert from "node:assert/strict";
import test from "node:test";
import { startOrder, totalDemand } from "../line.ts";

// Room map's waiting list counts requests, not tasks or fractions of computer capacity.
test("one task's waiting runs keep the order they joined, and the total counts each request once", () => {
  const MiB = 2 ** 20;
  const start = Date.parse("2026-01-15T11:48:00.000Z");
  const small = { cpu: 2, memoryBytes: 768 * MiB };
  const large = { cpu: 8, memoryBytes: 8192 * MiB };

  function check(runs, waitingIds, smallCount, largeCount) {
    const { waiting } = startOrder(runs, () => 2);
    assert.deepEqual(waiting.map((run) => run.id), waitingIds);
    assert.deepEqual(totalDemand(waiting), {
      cpu: smallCount * small.cpu + largeCount * large.cpu,
      memoryBytes: smallCount * small.memoryBytes + largeCount * large.memoryBytes,
    });
    if (runs.length === 6) return;

    const joined = start + runs.length * 1000;
    const next = { id: `run-${runs.length}`, taskId: "QA-12", joined };
    const active = { ...next, state: "running", admitted: joined, demand: large };
    const queued = { ...next, state: "waiting" };
    check([...runs, active], waitingIds, smallCount, largeCount);
    check([...runs, { ...active, exitedAt: joined + 500 }], waitingIds, smallCount, largeCount);
    check([...runs, { ...queued, demand: small }], [...waitingIds, next.id], smallCount + 1, largeCount);
    check([...runs, { ...queued, demand: large }], [...waitingIds, next.id], smallCount, largeCount + 1);
  }

  check([], [], 0, 0);
});
