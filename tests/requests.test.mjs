import assert from "node:assert/strict";
import test from "node:test";
import { requestRows, requestText, targets, taskRequests } from "../cards/requests.ts";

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
          assert.ok(text.length <= 170 && !/[\r\n]/.test(text));
          assert.match(text, /^If DOC-3 is still waiting/);
          assert.doesNotMatch(text, /Compile assets|load-line|override/i);
          if (choice === "urgent") {
            assert.match(text, /make it urgent\. Its heavy runs must still wait for room\. $/);
            assert.doesNotMatch(text, /skip|I accept/);
          } else {
            assert.match(text, /with no exception, let all its heavy runs skip the queue/);
            assert.equal(text.includes("for this version only"), choice === "version");
            assert.equal(text.includes("until the task ends"), choice === "task");
            assert.match(text, /I accept that my computer may slow down or run out of memory\. $/);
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

const running = { ...wait, state: "running", admitted: joined + 500 };
const other = { ...running, id: "C2", joined: joined + 1000 };
const ended = { ...other, exitedAt: joined + 5000 };

// A request can only speed up a waiting run, so a task whose runs are all running or ended offers none anywhere.
test("a task whose runs are all running or ended has no request, and one with a waiting run keeps its words", () => {
  for (const line of [[running], [running, other], [running, ended], [ended], [running, { ...other, id: undefined }]]) {
    assert.deepEqual(targets([task], line), [], JSON.stringify(line));
    assert.equal(taskRequests([task], line).size, 0);
    assert.equal(requestRows([task], line).size, 0);
  }
  const mixed = taskRequests([task], [running, { ...wait, id: "C3" }]).get("C");
  assert.deepEqual(mixed.waits.map(run => run.id), ["C3"]);
  assert.match(requestText(mixed, mixed.signature, "task"), /^If DOC-3 is still waiting with no exception/);
  assert.match(requestText(mixed, mixed.signature, "urgent"), /^If DOC-3 is still waiting, make it urgent/);
});

// A wrong binding could let another task skip the memory check. Popups and tables look a request up by their run's task,
// so that lookup is tried for every run of every short line, covering which tasks offer a request and which waits it binds.
// Which popups show a button is not checked here.
test("in every short line, the request found for a run's task names only that task and binds all its waiting runs", () => {
  const board = [
    { id: "A", key: "DOC-1", title: "Index pages", priority: 1, status: "active" },
    { id: "B", key: "DOC-2", title: "Check links", priority: 3, status: "active" },
    { id: "O", key: "DOC-9", title: "Not started", priority: 2, status: "open" },
  ];
  const kinds = [
    { taskId: "A", state: "waiting" },
    { taskId: "A", state: "waiting", unidentified: true },
    { taskId: "A", state: "running" },
    { taskId: "A", state: "running", unidentified: true },
    { taskId: "A", state: "running", exitedAt: joined + 9000 },
    { taskId: "B", state: "running" },
    { taskId: "B", state: "waiting" },
    { taskId: "O", state: "running" },
    { taskId: "O", state: "waiting" },
  ];
  const keys = { A: "DOC-1", B: "DOC-2" };
  let lines = [[]];
  for (let length = 0; length <= 4; length++) {
    for (const line of lines) {
      const rows = line.map(({ unidentified, ...kind }, i) => ({
        ...kind,
        ...(unidentified ? {} : { id: `run-${i}` }),
        joined: joined + i,
        demand: wait.demand,
      }));
      const requests = taskRequests(board, rows);
      const shown = JSON.stringify(rows);
      for (const run of rows) {
        const waits = rows.filter(row => row.taskId === run.taskId && row.state === "waiting");
        const offered = run.taskId !== "O" && waits.length > 0 && waits.every(row => row.id);
        const request = requests.get(run.taskId);
        assert.equal(Boolean(request), offered, shown);
        if (!request) continue;
        assert.equal(request.task.id, run.taskId, shown);
        assert.deepEqual(request.waits, waits, shown);
        const text = requestText(request, request.signature, "task");
        assert.deepEqual(text.match(/DOC-\d/g), [keys[run.taskId]], shown);
        for (const held of waits) {
          const moved = rows.map(row => row === held ? { ...row, demand: { ...row.demand, cpu: 3 } } : row);
          const after = taskRequests(board, moved).get(run.taskId);
          assert.equal(requestText(after, request.signature, "task"), null, shown);
        }
      }
    }
    lines = lines.flatMap(line => kinds.map(kind => [...line, kind]));
  }
});
