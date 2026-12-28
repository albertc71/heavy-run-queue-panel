import assert from "node:assert/strict";
import test from "node:test";
import { groupDraft, stillWaiting, waitingGroups } from "../cards/group-requests.ts";

// The approved picker names all waiting tasks of a project only when all are selected.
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
      assert.match(text, /Running heavy runs keep going\. $/);
      assert.ok(text.includes(`${priority} priority`));
      if ((mask & 3) === 3) assert.match(text, /all Documentation tasks on this computer with a waiting heavy run/);
      else {
        assert.equal(text.includes("DOC-1"), !!(mask & 1));
        assert.equal(text.includes("DOC-2"), !!(mask & 2));
        assert.doesNotMatch(text, /all Documentation/);
      }
      assert.equal(text.includes("all Website tasks on this computer with a waiting heavy run"), !!(mask & 4));
    }
  }
});

test("ineligible and unidentified waits never broaden a project draft", () => {
  const board = [...tasks, { ...task("DOC-4", "docs"), status: "done" }];
  const groups = waitingGroups(board, [...runs, run("DOC-4", 5)], projects);
  assert.deepEqual([groups[0].waitingTasks, groups[0].waitingRuns, groups[0].targets.length], [3, 4, 2]);
  const text = groupDraft(groups, new Set(["DOC-1", "DOC-2"]), "low").text;
  assert.equal(text, "Give DOC-2, DOC-1 low priority. Running heavy runs keep going. ");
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
  assert.equal(groupDraft(groups, new Set(many.map((item) => item.id)), "urgent").text, "Give all Documentation tasks on this computer with a waiting heavy run urgent priority. Running heavy runs keep going. ");
});

// The approved picker's 500-character limit includes the space left for a person to continue the draft.
test("the trailing space counts at exactly 500 characters", () => {
  const keys = Array.from({ length: 57 }, (_, index) => index === 56 ? "DOC-570" : `DOC-${index + 1}`);
  const atLimit = keys.map((key) => task(key, "docs"));
  const groups = waitingGroups(atLimit, atLimit.map((item, index) => run(item.id, index)), projects, true);
  const text = groupDraft(groups, new Set(keys), "urgent").text;
  assert.equal(text.length, 500);
  assert.ok(text.endsWith(" "));

  const tooLong = [...keys.slice(0, -1), "DOC-5700"].map((key) => task(key, "docs"));
  const over = waitingGroups(tooLong, tooLong.map((item, index) => run(item.id, index)), projects, true);
  assert.equal(groupDraft(over, new Set(tooLong.map((item) => item.id)), "urgent").text, null);
});

// The approved picker clears a tick only when the task no longer has an eligible waiting run.
test("bounded queue changes retain exactly the selected tasks that still wait", () => {
  const scenarios = [
    { board: tasks, line: runs, remains: ["DOC-1", "DOC-2", "WEB-3"] },
    { board: tasks, line: [...runs, run("DOC-2", 8)], remains: ["DOC-1", "DOC-2", "WEB-3"] },
    { board: tasks, line: runs.map((item) => item.id === "DOC-2-2" ? { ...item, state: "running", admitted: item.joined + 1 } : item), remains: ["DOC-1", "DOC-2", "WEB-3"] },
    { board: tasks, line: runs.filter((item) => item.taskId !== "DOC-2"), remains: ["DOC-1", "WEB-3"] },
    { board: tasks.map((item) => item.id === "DOC-2" ? { ...item, priority: 3 } : item), line: runs, remains: ["DOC-1", "DOC-2", "WEB-3"] },
    { board: tasks.map((item) => item.id === "DOC-2" ? { ...item, status: "done" } : item), line: runs, remains: ["DOC-1", "WEB-3"] },
  ];
  for (const scenario of scenarios) for (let mask = 0; mask < 8; mask++) {
    const picked = tasks.filter((_, index) => mask & (1 << index)).map((item) => item.id);
    const result = stillWaiting(waitingGroups(scenario.board, scenario.line, projects), new Set(picked));
    assert.deepEqual([...result].sort(), picked.filter((id) => scenario.remains.includes(id)).sort());
  }
});

// The approved picker requires a project draft to name only selected home-computer work, even if a queue may be incomplete.
test("incomplete queues use keys, and project wording stays on this computer", () => {
  const selected = new Set(["DOC-1", "DOC-2"]);
  const incomplete = waitingGroups(tasks, runs, projects, true);
  assert.equal(groupDraft(incomplete, selected, "low").text, "Give DOC-2, DOC-1 low priority. Running heavy runs keep going. ");
  const paired = [...tasks, { ...task("DOC-4", "docs"), place: { name: "Laptop", where: "on Laptop" } }];
  const home = waitingGroups(paired, runs, projects);
  assert.equal(groupDraft(home, selected, "low").text, "Give all Documentation tasks on this computer with a waiting heavy run low priority. Running heavy runs keep going. ");
});
