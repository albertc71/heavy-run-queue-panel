import assert from "node:assert/strict";
import test from "node:test";
import { withJournal } from "../journal.ts";
import { skippedWait } from "../line.ts";
import { skipNoteParts } from "../words.ts";

// HERQ-94 part skipped-wait: a run that started by skipping the wait is marked, and a run started on capacity,
// on an idle computer or on an unread basis is not. The basis is the journal admit line's own field.

const joined = Date.parse("2026-01-15T11:48:00.000Z");
const readAt = joined + 600_000;
const demand = { cpu: 2, memoryBytes: 2097152000 };
const capacity = { cpu: 14.95, memoryBytes: 15030209740 };
const run = (id, taskId = "3661bcc2", extra = {}) => ({ id, taskId, state: "running", joined, admitted: joined + 20_000, demand, ...extra });
// The shape the app writes: the same fields as a line of this computer's journal.
const line = (event, hold, at, extra = {}) =>
  JSON.stringify({ at: new Date(at).toISOString(), taskId: "3661bcc2", hold, demand, capacity, running: 1, event, ...extra });
const basisOf = (runs, lines) => withJournal(runs, lines.join("\n"), readAt).runs.map((r) => r.basis);

test("each running run carries the basis of its own admit line", () => {
  const runs = [run("a"), run("b"), run("c"), run("d")];
  assert.deepEqual(basisOf(runs, [
    line("admit", "a", joined + 20_000, { basis: "override" }),
    line("admit", "b", joined + 21_000, { basis: "installed" }),
    line("admit", "c", joined + 22_000, { basis: "capacity", passed: 1 }),
    // An admit line from before the panel knew the field says nothing.
    line("admit", "d", joined + 23_000),
  ]), ["override", "installed", "capacity", undefined]);
});

test("a basis that is not one of the three, or belongs to another task or an earlier life of the hold, is left out", () => {
  const cases = [
    line("admit", "a", joined + 20_000, { basis: "forced" }),
    line("admit", "a", joined + 20_000, { basis: 1 }),
    line("admit", "a", joined + 20_000, { basis: "override", taskId: "other" }),
    line("admit", "a", joined - 1, { basis: "override" }),
    line("admit", "a", readAt + 1, { basis: "override" }),
  ];
  for (const admit of cases) assert.deepEqual(basisOf([run("a")], [admit]), [undefined], admit);
});

test("a waiting run has no basis, and a hold that lapsed loses it until it is admitted again", () => {
  const admit = line("admit", "a", joined + 20_000, { basis: "override" });
  assert.deepEqual(basisOf([run("a", "3661bcc2", { state: "waiting", admitted: undefined })], [admit]), [undefined]);
  assert.deepEqual(basisOf([run("a")], [admit, line("lapse", "a", joined + 60_000)]), [undefined]);
  assert.deepEqual(basisOf([run("a")], [admit, line("lapse", "a", joined + 60_000), line("admit", "a", joined + 90_000, { basis: "capacity" })]), ["capacity"]);
  // Another hold's lines never change this run.
  assert.deepEqual(basisOf([run("a")], [admit, line("lapse", "b", joined + 60_000), line("wait", "b", joined + 61_000)]), ["override"]);
  // A run that starts at once is journaled as admit, then wait, a few milliseconds apart.
  assert.deepEqual(basisOf([run("a")], [admit, line("wait", "a", joined + 20_003, { ahead: 1 })]), ["override"]);
});

test("only a running run that skipped the wait counts as skipped", () => {
  assert.equal(skippedWait(run("a", "t", { basis: "override" })), true);
  for (const basis of ["capacity", "installed", undefined]) assert.equal(skippedWait(run("a", "t", { basis })), false);
  assert.equal(skippedWait(run("a", "t", { state: "waiting", basis: "override" })), false);
});

// The words the note prints between "because" and "skipped the wait", as blocks.tsx joins the parts.
const named = (note) => note.named.map(({ before, key }) => before + key).join("") + note.more;

test("the note names the sizes the asks pass and the runs that skipped, and is silent without both", () => {
  assert.equal(skipNoteParts({ cpu: false, memory: true }, ["REL-1"]).sizes, "memory");
  assert.equal(skipNoteParts({ cpu: true, memory: false }, ["REL-1"]).sizes, "processors");
  assert.equal(skipNoteParts({ cpu: true, memory: true }, ["REL-1"]).sizes, "processors and memory");
  assert.equal(skipNoteParts({ cpu: false, memory: false }, ["REL-1"]), null);
  assert.equal(skipNoteParts({ cpu: false, memory: true }, []), null);
});

test("one to three skipped runs are named in full, as a sentence list", () => {
  const over = { cpu: false, memory: true };
  assert.equal(named(skipNoteParts(over, ["REL-1"])), "REL-1");
  assert.equal(named(skipNoteParts(over, ["REL-1", "APP-7"])), "REL-1 and APP-7");
  assert.equal(named(skipNoteParts(over, ["A-1", "B-2", "C-3"])), "A-1, B-2 and C-3");
});

test("four or more skipped runs are named as two keys and a count", () => {
  const over = { cpu: false, memory: true };
  assert.equal(named(skipNoteParts(over, ["A-1", "B-2", "C-3", "D-4"])), "A-1, B-2 and 2 more");
  assert.equal(named(skipNoteParts(over, ["A-1", "B-2", "C-3", "D-4", "E-5"])), "A-1, B-2 and 3 more");
});
