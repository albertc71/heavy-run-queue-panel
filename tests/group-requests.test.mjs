import assert from "node:assert/strict";
import test from "node:test";
import { groupDraft, waitingGroups } from "../cards/group-requests.ts";

// HERQ-309: the approved picker names all waiting tasks of a project only when all are selected.
const projects = [{ id: "docs", name: "Documentation" }, { id: "web", name: "Website" }];
const task = (key, projectId, priority = 2) => ({ id: key, key, projectId, priority, status: "active", title: key });
const tasks = [task("DOC-1", "docs"), task("DOC-2", "docs", 1), task("WEB-3", "web")];
const run = (key, n, extra = {}) => ({ id: `${key}-${n}`, taskId: key, state: "waiting", joined: 1700000000000 + n, demand: { cpu: 2, memoryBytes: 2 ** 30 }, ...extra });
const runs = [run("DOC-1", 1), run("DOC-2", 2), run("DOC-2", 3), run("WEB-3", 4)];

test("bounded selection check: drafts cover only the selected waiting tasks", () => {
  const groups = waitingGroups(tasks, runs, projects);
  assert.deepEqual(groups.map((group) => group.targets.map((target) => target.task.key)), [["DOC-2", "DOC-1"], ["WEB-3"]]);
  for (let mask = 0; mask < 8; mask++) {
    const selected = new Set(tasks.filter((_, index) => mask & (1 << index)).map((item) => item.id));
    for (const priority of ["urgent", "low"]) {
      const { text } = groupDraft(groups, selected, priority);
      if (!mask) { assert.equal(text, null); continue; }
      assert.ok(text.length <= 500 && !/[\r\n]/.test(text));
      assert.match(text, /Running heavy runs keep going\.$/);
      assert.ok(text.includes(`${priority} priority`));
      if ((mask & 3) === 3) assert.match(text, /all Documentation tasks with a waiting heavy run/);
      else {
        assert.equal(text.includes("DOC-1"), !!(mask & 1));
        assert.equal(text.includes("DOC-2"), !!(mask & 2));
        assert.doesNotMatch(text, /all Documentation/);
      }
      assert.equal(text.includes("all Website tasks with a waiting heavy run"), !!(mask & 4));
    }
  }
});

test("ineligible and unidentified waits never broaden a project draft", () => {
  const board = [...tasks, { ...task("DOC-4", "docs"), status: "done" }];
  const groups = waitingGroups(board, [...runs, run("DOC-4", 5)], projects);
  assert.deepEqual([groups[0].waitingTasks, groups[0].waitingRuns, groups[0].targets.length], [3, 4, 2]);
  const text = groupDraft(groups, new Set(["DOC-1", "DOC-2"]), "low").text;
  assert.equal(text, "Give DOC-2, DOC-1 low priority. Running heavy runs keep going.");
  const without = waitingGroups(tasks, [...runs, run("MISSING-4", 6)], projects);
  assert.doesNotMatch(groupDraft(without, new Set(["DOC-1", "DOC-2"]), "low").text, /all Documentation/);
  const started = waitingGroups(tasks, runs.map((item) => item.taskId === "DOC-1" ? { ...item, state: "running", admitted: item.joined + 1 } : item), projects);
  assert.equal(started.flatMap((group) => group.targets).some((target) => target.task.id === "DOC-1"), false);
});

test("the approved 500-character limit blocks a draft and reports the fitting prefix", () => {
  const many = Array.from({ length: 90 }, (_, index) => task(`DOC-${index + 1}`, "docs"));
  const groups = waitingGroups(many, many.map((item, index) => run(item.id, index)), projects);
  const selected = new Set(many.slice(0, 89).map((item) => item.id));
  const result = groupDraft(groups, selected, "urgent");
  assert.equal(result.text, null);
  assert.equal(result.fits, 57);
  assert.ok(groupDraft(groups, new Set(many.slice(0, result.fits).map((item) => item.id)), "urgent").text.length <= 500);
  assert.equal(groupDraft(groups, new Set(many.map((item) => item.id)), "urgent").text, "Give all Documentation tasks with a waiting heavy run urgent priority. Running heavy runs keep going.");
});
