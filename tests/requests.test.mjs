import assert from "node:assert/strict";
import test from "node:test";
import { requestRows, requestText, targets } from "../cards/requests.ts";

const task = { id: "C", key: "DOC-3", title: "Compile assets", priority: 2, status: "active" };
const joined = Date.parse("2026-01-15T11:48:00Z");
const wait = { id: "C1", taskId: "C", state: "waiting", joined, demand: { cpu: 6, memoryBytes: 2 ** 30 } };
const second = { ...wait, id: "C2", joined: joined + 1000 };

// Whole line requests must bind to the same active local task and all its identified waits.
test("only the reviewed task, priority and waiting holds can produce the chosen draft", () => {
  for (const priority of [0, 1, 2, 3]) {
    const row = { ...task, priority };
    const [review] = targets([row], [wait, second]);
    const boards = [
      [row], [], ...[{ status: "open" }, { status: "done" }, { status: "dropped" },
        { place: { name: "Laptop", where: "on Laptop" } }, { key: "" }, { key: "DOC-3\nother" },
        { key: "DOC-4" }, { id: "B" }, { priority: undefined }, { priority: (priority + 1) % 4 }]
        .map(change => [{ ...row, ...change }]), [row, { ...row, id: "B" }],
    ];
    const lines = [
      [wait, second], [], [wait], [{ ...wait, state: "running" }],
      ...[{ id: undefined }, { id: "C3" }, { joined }, { taskId: "B" }, { state: "running" },
        { demand: { ...wait.demand, cpu: 3 } }, { demand: { ...wait.demand, memoryBytes: 2 ** 31 } }]
        .map(change => [wait, { ...second, ...change }]),
    ];
    for (const board of boards) {
      for (const line of lines) {
        const groups = targets(board, line);
        for (const choice of [null, "urgent", "version", "task"]) {
          const drafts = groups.map(group => requestText(group, review.signature, choice)).filter(Boolean);
          const allowed = board === boards[0] && line === lines[0] && choice && !(choice === "urgent" && priority === 0);
          assert.equal(drafts.length, allowed ? 1 : 0, JSON.stringify({ board, line, choice }));
          if (!allowed) continue;
          const [text] = drafts;
          assert.ok(text.length <= 500 && !/[\r\n]/.test(text));
          assert.match(text, /DOC-3 is active with a heavy run still waiting on the home computer/);
          assert.doesNotMatch(text, /Compile assets/);
          if (choice === "urgent") {
            assert.match(text, /urgent \(P0\).*Keep all capacity checks/);
            assert.doesNotMatch(text, /override/i);
          } else {
            assert.match(text, /only load-line for all current and later heavy runs of DOC-3/);
            assert.match(text, /Never widen the scope or replace an existing exception/);
            assert.equal(text.includes("current recorded version only (stop if none)"), choice === "version");
            assert.equal(text.includes("rest of this task"), choice === "task");
          }
        }
      }
    }
  }
});

// Requested with the in-row buttons: they sit on a task's first waiting row only, and a row's
// buttons draft only for that row's own task, covering all its identified waits.
test("in every short line, only a task's first waiting row drafts, for that task and all its waits", () => {
  const board = [
    { id: "A", key: "DOC-1", title: "Index pages", priority: 1, status: "active" },
    { id: "B", key: "DOC-2", title: "Check links", priority: 3, status: "active" },
    { id: "O", key: "DOC-9", title: "Not started", priority: 2, status: "open" },
  ];
  const kinds = [
    { taskId: "A", state: "waiting", identified: true },
    { taskId: "B", state: "waiting", identified: true },
    { taskId: "B", state: "waiting", identified: false },
    { taskId: "A", state: "running", identified: true },
    { taskId: "O", state: "waiting", identified: true },
  ];
  let lines = [[]];
  for (let length = 0; length <= 5; length++) {
    for (const line of lines) {
      const rows = line.map((kind, i) => ({
        ...(kind.identified ? { id: `run-${i}` } : {}),
        taskId: kind.taskId,
        state: kind.state,
        joined: joined + i,
        demand: wait.demand,
      }));
      const requests = requestRows(board, rows);
      const carried = rows.filter(row => requests.has(row.id));
      const waiting = id => rows.filter(row => row.taskId === id && row.state === "waiting");
      const eligible = ["A", "B"].filter(id => waiting(id).length && waiting(id).every(row => row.id));
      const first = eligible.map(id => waiting(id)[0]).sort((a, b) => a.joined - b.joined);
      const shown = JSON.stringify(rows);
      assert.deepEqual(carried, first, shown);
      assert.equal(requests.size, first.length, shown);
      for (const row of carried) {
        const target = requests.get(row.id);
        assert.equal(target.task.id, row.taskId, shown);
        assert.deepEqual(target.waits, waiting(row.taskId), shown);
        const text = requestText(target, target.signature, "task");
        assert.deepEqual([...new Set(text.match(/DOC-\d/g))], [row.taskId === "A" ? "DOC-1" : "DOC-2"], shown);
      }
    }
    lines = lines.flatMap(line => kinds.map(kind => [...line, kind]));
  }
});
