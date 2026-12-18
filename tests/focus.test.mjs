import assert from "node:assert/strict";
import test from "node:test";
import { LAST_VIEWED_KEY, focusClass, focusOf, lastViewedUnder, parseLastViewed } from "../focus.ts";

// Asked for (HERQ-108 part follow-focus): while a project is focused, other projects' runs dim and a box says
// "Focused on KEY · N of M runs"; with none of its runs in the line nothing dims; the shown task, or the last one viewed,
// is edged; totals and counts always count every run. Asked for later: the box names only the project, never the task on
// screen or the last one viewed, so with no project focused there is no box at all.

const project = (key) => `project-${key}`;
const task = (key) => ({ key, projectId: project(key.split("-")[0]) });
// The plan card's queue: eight runs, four of them QA's (QA-9 once, QA-12 twice, QA-15 once).
const tasks = new Map(["APP-7", "QA-9", "UI-5", "QA-12", "WEB-3", "QA-15", "OPS-4"].map((key) => [key, task(key)]));
const runs = ["APP-7", "QA-9", "UI-5", "QA-12", "QA-12", "WEB-3", "QA-15", "OPS-4"].map((taskId) => ({ taskId }));
const keys = new Map(["APP", "QA", "UI", "WEB", "OPS"].map((key) => [project(key), key]));
const base = {
  focusedProjectId: project("QA"), projectKeys: keys, tasks, runs,
  rowTaskIds: new Set(runs.map((run) => run.taskId)), shownTaskId: null, lastViewedTaskId: null, showAll: false,
};
const dimmed = (focus) => [...tasks.keys()].filter((id) => focus.dim(id));

test("a focused project dims every other project's task and says how many of the runs are its own", () => {
  const focus = focusOf(base);
  assert.deepEqual(dimmed(focus), ["APP-7", "UI-5", "WEB-3", "OPS-4"]);
  assert.deepEqual(focus.box, { project: { key: "QA", own: 4, all: 8, showingAll: false } });
});

test("with no project focused nothing dims and there is no box", () => {
  const focus = focusOf({ ...base, focusedProjectId: null });
  assert.deepEqual(dimmed(focus), []);
  assert.equal(focus.box, null);
});

test("a focused project with no run in the line dims nothing and counts zero of its own", () => {
  const focus = focusOf({ ...base, focusedProjectId: project("DOC"), projectKeys: new Map([...keys, [project("DOC"), "DOC"]]) });
  assert.deepEqual(dimmed(focus), []);
  assert.deepEqual(focus.box, { project: { key: "DOC", own: 0, all: 8, showingAll: false } });
});

test("Show all dims nothing and keeps the counts", () => {
  const focus = focusOf({ ...base, showAll: true });
  assert.deepEqual(dimmed(focus), []);
  assert.deepEqual(focus.box, { project: { key: "QA", own: 4, all: 8, showingAll: true } });
});

test("a project the board does not list yet is not dimmed around and gets no box", () => {
  const focus = focusOf({ ...base, projectKeys: new Map() });
  assert.deepEqual(dimmed(focus), []);
  assert.equal(focus.box, null);
});

test("a run whose task is unknown is never dimmed but still counts among all the runs", () => {
  const focus = focusOf({ ...base, runs: [...runs, { taskId: "GONE-1" }], rowTaskIds: new Set([...base.rowTaskIds, "GONE-1"]) });
  assert.equal(focus.dim("GONE-1"), false);
  assert.deepEqual(focus.box.project, { key: "QA", own: 4, all: 9, showingAll: false });
});

test("the task on screen is edged whether or not a project is focused, and the box names only the project", () => {
  for (const focusedProjectId of [project("QA"), null]) {
    const focus = focusOf({ ...base, focusedProjectId, shownTaskId: "QA-12" });
    assert.equal(focus.edge("QA-12"), true);
    assert.equal(focus.edge("QA-9"), false);
    assert.deepEqual(focus.box, focusedProjectId === null ? null : { project: { key: "QA", own: 4, all: 8, showingAll: false } });
  }
});

test("the last task viewed is edged while a project stays focused and no task is on screen, never at All projects", () => {
  const focused = focusOf({ ...base, focusedProjectId: project("QA"), lastViewedTaskId: "QA-12" });
  assert.equal(focused.edge("QA-12"), true);
  assert.equal(focused.edge("QA-9"), false);
  assert.deepEqual(focused.box, { project: { key: "QA", own: 4, all: 8, showingAll: false } });

  const allProjects = focusOf({ ...base, focusedProjectId: null, lastViewedTaskId: "QA-12" });
  assert.equal(allProjects.edge("QA-12"), false);
  assert.equal(allProjects.box, null);
});

test("a task on screen replaces the last one viewed", () => {
  const focus = focusOf({ ...base, shownTaskId: "QA-9", lastViewedTaskId: "QA-12" });
  assert.deepEqual([focus.edge("QA-9"), focus.edge("QA-12")], [true, false]);
});

test("a task with no row on this surface edges nothing", () => {
  const focus = focusOf({ ...base, focusedProjectId: null, shownTaskId: "DOC-2" });
  assert.equal(focus.edge("DOC-2"), false);
  assert.equal(focus.box, null);
});

test("the edge wins over the dim, so the task on screen is never faded", () => {
  const focus = focusOf({ ...base, shownTaskId: "WEB-3" });
  assert.deepEqual([focus.dim("WEB-3"), focus.edge("WEB-3")], [false, true]);
  assert.equal(focusClass(focus, "WEB-3"), "hrq-edge");
  assert.equal(focusClass(focus, "APP-7"), "hrq-other");
  assert.equal(focusClass(focus, "QA-9"), "");
});

test("the last task viewed counts only while a project is focused and under the focus it was saved under", () => {
  const saved = { taskId: "QA-12", focus: project("QA") };
  assert.equal(lastViewedUnder(saved, project("QA")), "QA-12");
  assert.equal(lastViewedUnder(saved, project("APP")), null);
  assert.equal(lastViewedUnder(saved, null), null);
  assert.equal(lastViewedUnder({ taskId: "QA-12", focus: null }, null), null);
  assert.equal(lastViewedUnder({ taskId: "QA-12", focus: null }, project("QA")), null);
  assert.equal(lastViewedUnder(null, null), null);
});

// Two projects and two tasks beside null cover every match/mismatch pair without duplicating equivalent ids.
test("for every combination of focused project, saved last-viewed record, and shown task, no task stays edged at All projects without being on screen", () => {
  const pairTasks = new Map([
    ["t0", { key: "A-0", projectId: "p-a" }],
    ["t1", { key: "B-1", projectId: "p-b" }],
  ]);
  const pairRuns = [{ taskId: "t0" }, { taskId: "t1" }];
  const pairRows = new Set(["t0", "t1"]);
  const pairKeys = new Map([["p-a", "A"], ["p-b", "B"]]);

  const savedCases = [
    [null, null, null],
    [null, { taskId: "t0", focus: null }, null],
    [null, { taskId: "t0", focus: "p-a" }, null],
    [null, { taskId: "t0", focus: "p-b" }, null],
    ["p-a", null, null],
    ["p-a", { taskId: "t0", focus: null }, null],
    ["p-a", { taskId: "t0", focus: "p-a" }, "t0"],
    ["p-a", { taskId: "t0", focus: "p-b" }, null],
    ["p-b", null, null],
    ["p-b", { taskId: "t0", focus: null }, null],
    ["p-b", { taskId: "t0", focus: "p-a" }, null],
    ["p-b", { taskId: "t0", focus: "p-b" }, "t0"],
  ];
  for (const [focusedProjectId, saved, expected] of savedCases) {
    assert.equal(lastViewedUnder(saved, focusedProjectId), expected, `remembered ${focusedProjectId} ${JSON.stringify(saved)}`);
  }

  const edgeCases = [
    [null, null, null, null],
    [null, null, "t0", null],
    [null, "t0", null, "t0"],
    [null, "t0", "t0", "t0"],
    [null, "t1", null, "t1"],
    [null, "t1", "t0", "t1"],
    ["p-a", null, null, null],
    ["p-a", null, "t0", "t0"],
    ["p-a", "t0", null, "t0"],
    ["p-a", "t0", "t0", "t0"],
    ["p-a", "t1", null, "t1"],
    ["p-a", "t1", "t0", "t1"],
    ["p-b", null, null, null],
    ["p-b", null, "t0", "t0"],
    ["p-b", "t0", null, "t0"],
    ["p-b", "t0", "t0", "t0"],
    ["p-b", "t1", null, "t1"],
    ["p-b", "t1", "t0", "t1"],
  ];
  for (const [focusedProjectId, shownTaskId, lastViewedTaskId, expectedEdge] of edgeCases) {
    const focus = focusOf({
      focusedProjectId,
      projectKeys: pairKeys,
      tasks: pairTasks,
      runs: pairRuns,
      rowTaskIds: pairRows,
      shownTaskId,
      lastViewedTaskId,
      showAll: false,
    });
    for (const id of ["t0", "t1"]) {
      assert.equal(focus.edge(id), id === expectedEdge, `focusOf ${focusedProjectId} ${shownTaskId} ${lastViewedTaskId} ${id}`);
      if (focusedProjectId === null && shownTaskId === null) {
        assert.equal(focus.edge(id), false, `no edge at All projects ${lastViewedTaskId} ${id}`);
        assert.equal(focus.dim(id), false, `no dim at All projects ${lastViewedTaskId} ${id}`);
      }
    }
  }
});

test("what the rail saved reads back, and anything else is no saved task", () => {
  assert.equal(LAST_VIEWED_KEY, "lastViewed");
  assert.deepEqual(parseLastViewed({ taskId: "QA-12", focus: project("QA") }), { taskId: "QA-12", focus: project("QA") });
  assert.deepEqual(parseLastViewed({ taskId: "t", focus: null }), { taskId: "t", focus: null });
  for (const bad of [undefined, null, "t", [], {}, { taskId: "" , focus: null }, { taskId: 3, focus: null }, { taskId: "t" }, { taskId: "t", focus: 3 }]) {
    assert.equal(parseLastViewed(bad), null, JSON.stringify(bad));
  }
});

// A seeded loop over queues of every shape the line takes: one project or several, runs of unknown tasks, a focus
// on a project with no run, any task shown or last viewed. The expected answers are counted here by project id, not by
// calling the model's own counting.
test("over 2000 generated queues, exactly the runs of other known projects dim, the counts are the line's own, and the box is the project's alone", () => {
  let seed = 20261218;
  const next = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    // Use the upper bits so even moduli do not lock onto the LCG's alternating low bit.
    return (seed >>> 16) % n;
  };
  const projectIds = ["p-a", "p-b", "p-c", "p-d"];
  for (let round = 0; round < 2000; round++) {
    const known = new Map();
    const count = next(7);
    for (let index = 0; index < count; index++) {
      const id = `t${index}`;
      if (next(5) > 0) known.set(id, { key: `K-${index}`, projectId: projectIds[next(projectIds.length)] });
    }
    const queue = Array.from({ length: next(10) }, () => ({ taskId: `t${next(8)}` }));
    const focused = next(6) === 0 ? null : projectIds[next(projectIds.length)];
    const shown = next(3) === 0 ? `t${next(8)}` : null;
    const last = next(3) === 0 ? `t${next(8)}` : null;
    const showAll = next(4) === 0;
    const focus = focusOf({
      focusedProjectId: focused,
      projectKeys: new Map(projectIds.map((id) => [id, id.toUpperCase()])),
      tasks: known,
      runs: queue,
      rowTaskIds: new Set(queue.map((run) => run.taskId)),
      shownTaskId: shown,
      lastViewedTaskId: last,
      showAll,
    });
    const own = queue.filter((run) => known.get(run.taskId)?.projectId === focused).length;
    // A task on screen takes the edge from the last one viewed; with no project focused nothing saved applies; when the marked task has no row here, nothing is edged.
    const marked = shown ?? (focused !== null ? last : null);
    const edged = marked !== null && known.has(marked) && queue.some((run) => run.taskId === marked) ? marked : null;
    for (let index = 0; index < 8; index++) {
      const id = `t${index}`;
      const other = known.has(id) && known.get(id).projectId !== focused;
      assert.equal(focus.dim(id), focused !== null && !showAll && own > 0 && other && id !== edged, `${round} ${id}`);
      assert.equal(focus.edge(id), id === edged, `${round} edge ${id}`);
    }
    assert.deepEqual(focus.box, focused === null ? null : { project: { key: focused.toUpperCase(), own, all: queue.length, showingAll: showAll } }, String(round));
  }
});
