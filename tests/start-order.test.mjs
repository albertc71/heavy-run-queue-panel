import assert from "node:assert/strict";
import test from "node:test";
import { startOrder } from "../line.ts";
import { waitingOrder } from "../words.ts";

const GB = 2 ** 30;
const minute = 60_000;
const start = Date.parse("2026-01-15T11:48:00.000Z");

// Asked for: the waiting list shows what runs next, the top item first, from the top down.
test("an urgent run that joined last is on top, then the task that holds nothing, then the one that joined first", () => {
  const demand = { cpu: 2, memoryBytes: 4 * GB };
  const waits = (id, taskId, joinedAfter) => ({ id, taskId, state: "waiting", demand, joined: start + joinedAfter * minute });
  const runs = [
    { ...waits("build", "APP-7", 0), state: "running", admitted: start },
    waits("build-tests", "APP-7", 1), waits("docs", "DOC-2", 2), waits("import", "API-8", 3),
    waits("package", "OPS-4", 4), waits("checkout", "WEB-3", 5),
  ];
  const priorities = { "APP-7": 2, "DOC-2": 2, "API-8": 2, "OPS-4": 3, "WEB-3": 0 };
  assert.deepEqual(startOrder(runs, (id) => priorities[id]).waiting.map(({ id }) => id),
    ["checkout", "docs", "import", "build-tests", "package"]);
});

// The rule Infinitary's own line follows, written out for one pair of waiting runs. `named` is the task of the run its
// log last named as first in line.
function startsBefore(a, b, runs, priorities, named) {
  const [pa, pb] = [priorities[a.taskId], priorities[b.taskId]];
  const joinedFirst = runs.indexOf(a) < runs.indexOf(b);
  if (pa === undefined || pb === undefined) return pa === pb ? joinedFirst : pb === undefined;
  if (pa !== pb) return pa < pb;
  const holds = ({ taskId }) => runs.filter((run) => run.taskId === taskId && run.state === "running" && !run.exitedAt)
    .reduce((sum, run) => sum + run.demand.memoryBytes, 0);
  const [ha, hb] = [holds(a), holds(b)];
  if (a.taskId !== b.taskId && ha > 0 && hb > 0 && [a.taskId, b.taskId].includes(named)) return a.taskId === named;
  return ha === hb ? joinedFirst : ha < hb;
}

test("in every line of up to 4 runs, each waiting run is above exactly the ones that start after it", () => {
  const kinds = ["A", "B", "C"].flatMap((taskId) => [
    { taskId, state: "waiting", demand: { cpu: 1, memoryBytes: GB } },
    { taskId, state: "running", demand: { cpu: 1, memoryBytes: GB } },
    { taskId, state: "running", demand: { cpu: 1, memoryBytes: 2 * GB } },
    { taskId, state: "running", demand: { cpu: 1, memoryBytes: GB }, exitedAt: start + minute },
  ]);
  const levels = [0, 2, undefined];
  const boards = levels.flatMap((A) => levels.flatMap((B) => levels.map((C) => ({ A, B, C }))));
  let cases = 0;
  let lines = [[]];
  for (let length = 1; length <= 4; length++) {
    lines = lines.flatMap((line) => kinds.map((kind) => [...line, kind]));
    for (const line of lines) {
      const plain = line.map((kind, index) => ({ ...kind, id: `run-${index}`, joined: start + index }));
      const waiting = plain.filter((run) => run.state === "waiting");
      for (const first of [undefined, ...waiting]) {
        // An older record for another run must not count.
        const runs = plain.map((run) => run === first ? { ...run, block: { at: start + 9, free: null } }
          : first && run === waiting[0] ? { ...run, block: { at: start + 8, free: null } } : run);
        for (const priorities of boards) {
          const { waiting: drawn, unknown } = startOrder(runs, (id) => priorities[id]);
          const place = new Map(drawn.map((run, index) => [run, index]));
          const waits = runs.filter((run) => run.state === "waiting");
          const right = drawn.length === waits.length && waits.every((run) =>
            place.get(run) === waits.filter((other) => other !== run && startsBefore(other, run, runs, priorities, first?.taskId)).length);
          if (!right || unknown !== waits.filter((run) => priorities[run.taskId] === undefined).length) {
            assert.fail(JSON.stringify({ runs, priorities, drawn: drawn.map(({ id }) => id), unknown }));
          }
          cases++;
        }
      }
    }
  }
  // 27 boards for every line, drawn once with no run named as first and once for each of its waiting runs.
  assert.equal(cases, 27 * [1, 2, 3, 4].reduce((sum, length) => sum + 12 ** length + length * 3 * 12 ** (length - 1), 0));
});

// Asked for: say it once in few words, and when priorities or the queue are missing or old, say that instead.
test("the heading says next on top only for a current, whole queue whose priorities are all known", () => {
  const sure = { count: 5, unknown: 0, old: false, incomplete: false };
  assert.deepEqual(waitingOrder(sure), { words: "next on top, can change", known: true });
  for (const [change, words] of [
    [{ unknown: 2 }, "priority unknown for 2, listed last"],
    [{ unknown: 5 }, "priorities unknown, longest wait first"],
    [{ incomplete: true }, "order uncertain"],
    [{ old: true }, "order when last read"],
    [{ old: true, incomplete: true, unknown: 2 }, "order when last read"],
  ]) {
    assert.deepEqual(waitingOrder({ ...sure, ...change }), { words, known: false });
  }
});
