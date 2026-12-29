import assert from "node:assert/strict";
import test from "node:test";
import { moveToFrontText, predictFrontRank, requestRows, requestText, targets, taskRequests } from "../cards/requests.ts";
import { startOrder } from "../line.ts";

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

// Formal verification (HERQ-373 rule a, bounded check): a Move to front draft is produced only for its bound active
// local non-#1 task signature (including non-#1 urgent tasks per card-baf3d741), never after start/leave/change, and
// never contains skip or override wording.
test("Move to front drafts only for the exact bound task signature and never includes skip or override wording", () => {
  const rankShapes = [
    { known: true, current: 2, next: 1, aheadUrgent: [] },
    { known: true, current: 3, next: 2, aheadUrgent: ["WEB-3"] },
    { known: true, current: 1, next: 1, aheadUrgent: [] },
    { known: true, current: null, next: null, aheadUrgent: [] },
    { known: true, current: 3, next: 1, aheadUrgent: ["WEB-3"] },
    { known: false, current: null, next: null, aheadUrgent: [] },
  ];
  let checked = 0;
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
        for (const rank of rankShapes) {
          checked++;
          const drafts = groups.map(group => moveToFrontText(group, review.signature, rank)).filter(Boolean);
          const alreadyFirst = rank.known && (rank.current === null || rank.current === 1);
          const allowed = board === boards[0] && line === lines[0] && !alreadyFirst;
          assert.equal(drafts.length, allowed ? 1 : 0, JSON.stringify({ priority, board, line, rank }));
          if (!allowed) continue;
          const [text] = drafts;
          assert.ok(text.length <= 500 && !/[\r\n]/.test(text));
          assert.doesNotMatch(text, /Compile assets|load-line|override|skip|I accept/i);
          const landsFirst = rank.known && rank.next === 1 && rank.aheadUrgent.length === 0;
          const aheadKind = rank.known && rank.aheadUrgent.length > 0 ? "other waiting urgent tasks" : "other waiting tasks";
          const expected = landsFirst
            ? "If DOC-3 is still waiting, make it urgent so it moves to the front of the queue. Its heavy runs must still wait for room. "
            : priority === 0
              ? `If DOC-3 is still waiting, move it to the front of the queue ahead of ${aheadKind}. Its heavy runs must still wait for room. `
              : `If DOC-3 is still waiting, make it urgent and move it to the front of the queue ahead of ${aheadKind}. Its heavy runs must still wait for room. `;
          assert.equal(text, expected);
        }
      }
    }
  }
  assert.equal(checked, 4 * 13 * 11 * 6);
  // Longest valid task key stays well within point.draft's 500-character limit across urgent-tie wording too.
  const longTask = { id: "L", key: "ABCD-123456789", title: "x".repeat(200), priority: 2, status: "active" };
  const [longTarget] = targets([longTask], [{ ...wait, taskId: "L" }]);
  const longText = moveToFrontText(longTarget, longTarget.signature, rankShapes[1]);
  assert.ok(longText.length < 200 && longText.includes("ABCD-123456789"));
});

// Formal verification (HERQ-373 rule b, seeded property test): predicted landing rank and ahead-urgent keys always
// match the independent queue-order rule (priority, running held memory with last-blocked first, join order) and
// startOrder after setting priority to 0; uncertain orders never claim a rank or front of the queue.
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function independentOrder(runs, priorityOf) {
  const held = new Map();
  let newestBlocked;
  for (const run of runs) {
    if (run.state === "running" && run.exitedAt === undefined) {
      held.set(run.taskId, (held.get(run.taskId) ?? 0) + run.demand.memoryBytes);
    }
    if (run.state === "waiting" && run.block && run.block.at > (newestBlocked?.block.at ?? -1)) {
      newestBlocked = run;
    }
  }
  if (newestBlocked && held.has(newestBlocked.taskId)) {
    held.set(newestBlocked.taskId, Number.MIN_VALUE);
  }
  const known = [];
  const unknown = [];
  for (const [index, run] of runs.entries()) {
    if (run.state !== "waiting") continue;
    const priority = priorityOf(run.taskId);
    if (priority === undefined || ![0, 1, 2, 3].includes(priority)) unknown.push(run);
    else known.push({ run, priority, holding: held.get(run.taskId) ?? 0, index });
  }
  known.sort((a, b) => a.priority - b.priority || a.holding - b.holding || a.index - b.index);
  return { waiting: [...known.map(item => item.run), ...unknown], unknown: unknown.length };
}

test("predicted landing rank matches independent start order across generated queues, urgent ties, held memory and unknown priorities", () => {
  const CASES = Number(process.env.HERQ_FV_CASES || 5000);
  const rand = seeded(0x5eed1703);
  const pick = (items) => items[Math.floor(rand() * items.length)];
  const GB = 2 ** 30;
  for (let i = 0; i < CASES; i++) {
    const taskCount = 1 + Math.floor(rand() * 10);
    const board = Array.from({ length: taskCount }, (_, t) => ({
      id: `T${t}`,
      key: `PRJ-${t + 1}`,
      title: `Task ${t + 1}`,
      priority: rand() < 0.12 ? undefined : pick([0, 0, 1, 2, 3]),
      status: "active",
    }));
    const runCount = 1 + Math.floor(rand() * 16);
    const runs = Array.from({ length: runCount }, (_, r) => {
      const owner = pick(board);
      const state = rand() < 0.35 ? "running" : "waiting";
      const exited = state === "running" && rand() < 0.25;
      const blocked = state === "waiting" && rand() < 0.2;
      return {
        id: `R${i}-${r}`,
        taskId: owner.id,
        state,
        joined: joined + r * 1000,
        ...(state === "running" ? { admitted: joined + r * 1000 + 500 } : {}),
        ...(exited ? { exitedAt: joined + r * 1000 + 800 } : {}),
        ...(blocked ? { block: { at: joined + Math.floor(rand() * 20) * 1000, free: null } } : {}),
        demand: { cpu: pick([1, 2, 4]), memoryBytes: pick([1, 2, 3, 4, 6]) * GB },
      };
    });
    const eligible = targets(board, runs);
    if (!eligible.length) continue;
    const chosen = pick(eligible);
    const byId = new Map(board.map(row => [row.id, row]));
    const prioOf = (id) => {
      const p = byId.get(id)?.priority;
      return p !== undefined && [0, 1, 2, 3].includes(p) ? p : undefined;
    };
    const baseKnown = independentOrder(runs, prioOf).unknown === 0;
    const orderKnown = baseKnown && rand() < 0.85;
    const actual = predictFrontRank(chosen, runs, board, orderKnown);

    if (!baseKnown) {
      // Even if a caller mistakenly passes orderKnown = true, unknown waiting priorities stay uncertain.
      assert.deepEqual(predictFrontRank(chosen, runs, board, true), { known: false, current: null, next: null, aheadUrgent: [] }, `case ${i} forced known`);
    }

    if (!orderKnown) {
      assert.deepEqual(actual, { known: false, current: null, next: null, aheadUrgent: [] }, `case ${i}`);
      const text = moveToFrontText(chosen, chosen.signature, actual);
      const expected = chosen.task.priority === 0
        ? `If ${chosen.task.key} is still waiting, move it to the front of the queue ahead of other waiting tasks. Its heavy runs must still wait for room. `
        : `If ${chosen.task.key} is still waiting, make it urgent and move it to the front of the queue ahead of other waiting tasks. Its heavy runs must still wait for room. `;
      assert.equal(text, expected, `case ${i}`);
      continue;
    }

    const beforeInd = independentOrder(runs, prioOf);
    const afterPrio = (id) => (id === chosen.task.id ? 0 : prioOf(id));
    const afterInd = independentOrder(runs, afterPrio);
    const afterReal = startOrder(runs, afterPrio);
    assert.deepEqual(afterReal.waiting.map(r => r.id), afterInd.waiting.map(r => r.id), `case ${i} startOrder agrees`);

    const expectedCur = beforeInd.waiting.findIndex(r => r.taskId === chosen.task.id) + 1;
    const expectedNext = afterInd.waiting.findIndex(r => r.taskId === chosen.task.id) + 1;
    const expectedAhead = [...new Set(afterInd.waiting.slice(0, expectedNext - 1).map(r => byId.get(r.taskId).key))];
    assert.deepEqual(actual, { known: true, current: expectedCur, next: expectedNext, aheadUrgent: expectedAhead }, `case ${i}`);

    const text = moveToFrontText(chosen, chosen.signature, actual);
    if (expectedCur === 1) {
      assert.equal(text, null, `case ${i}`);
    } else if (expectedNext === 1) {
      assert.equal(expectedAhead.length, 0, `case ${i}`);
      assert.equal(text, `If ${chosen.task.key} is still waiting, make it urgent so it moves to the front of the queue. Its heavy runs must still wait for room. `, `case ${i}`);
    } else {
      assert.ok(expectedAhead.length > 0, `case ${i}`);
      const expected = chosen.task.priority === 0
        ? `If ${chosen.task.key} is still waiting, move it to the front of the queue ahead of other waiting urgent tasks. Its heavy runs must still wait for room. `
        : `If ${chosen.task.key} is still waiting, make it urgent and move it to the front of the queue ahead of other waiting urgent tasks. Its heavy runs must still wait for room. `;
      assert.equal(text, expected, `case ${i}`);
    }
  }
});
