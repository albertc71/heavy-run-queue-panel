import assert from "node:assert/strict";
import test from "node:test";
import { homeComputerResources, processorHeading, processorRoom } from "../words.ts";

// HERQ-114 processor-room: the Room map's processors bar splits what no run uses into other apps and free. A run's block
// is its live CPU, as the captain chose, because Infinitary's line counts idle processors rather than asks.

const joined = Date.parse("2026-01-15T11:48:00.000Z");

// The sample computer: 12 logical processors, 35% idle, so 7.8 are in use, as the app's computers.resources reply shapes it.
const resources = (idleFraction = 0.35) => homeComputerResources({
  computers: [{
    computerId: null,
    label: "this computer",
    reading: {
      status: "fresh",
      ageMs: 400,
      memoryUsedBytes: 11.4 * 2 ** 30,
      observation: {
        status: "sampled", epoch: "e1", sequence: 1, sampleMs: 1000,
        cpu: { logicalCpus: 12, idleFraction },
        memory: { totalBytes: 16 * 2 ** 30 },
      },
    },
  }],
});

const run = (id, cpu, extra = {}) => ({
  id, taskId: id, state: "running", joined, admitted: joined, demand: { cpu, memoryBytes: 2 ** 30 }, ...extra,
});
const reading = (cpu) => ({ cpu, windowMs: 2000, memoryBytes: 2 ** 30, at: joined });
// APP-7 asks 4 and uses 3.1, DOC-2 asks 2 and uses 2.5, and UI-5 has ended but still uses 0.1.
const runs = [run("a", 4), run("b", 2), run("c", 1, { exitedAt: joined + 60_000 })];
const usage = { a: reading(3.1), b: reading(2.5), c: reading(0.1) };

test("with the sample readings 4.2 of 12 processors are free after the runs' 5.7 and other apps' 2.1", () => {
  const room = processorRoom(runs, usage, resources());
  assert.deepEqual(room, { total: 12, runsUsed: 5.7, other: 2.1, free: 4.2 });
  assert.equal(processorHeading(room), "4.2 free of 12");
});

test("free is the idle processors: what the runs use does not change it, only who is using the rest", () => {
  // The same 7.8 in use, with APP-7 down to 0.4: its block shrinks and other apps grow, so free stays 4.2.
  const room = processorRoom(runs, { ...usage, a: reading(0.4) }, resources());
  assert.deepEqual(room, { total: 12, runsUsed: 3, other: 4.8, free: 4.2 });
});

test("other apps and free never go below zero", () => {
  // Sampled over different windows, the runs can add up to more than the computer reports in use.
  const skewed = processorRoom(runs, { ...usage, a: reading(5.5) }, resources());
  assert.deepEqual(skewed, { total: 12, runsUsed: 8.1, other: 0, free: 3.9 });
  const full = processorRoom(runs, { ...usage, a: reading(10) }, resources());
  assert.deepEqual(full, { total: 12, runsUsed: 12.6, other: 0, free: 0 });
});

test("with no run going, everything in use is other apps", () => {
  assert.deepEqual(processorRoom([], {}, resources()), { total: 12, runsUsed: 0, other: 7.8, free: 4.2 });
});

test("an ended run left out of the shown runs counts among other apps and free does not move", () => {
  const shown = processorRoom(runs, usage, resources());
  const hidden = processorRoom([runs[0], runs[1]], usage, resources());
  assert.deepEqual(hidden, { total: 12, runsUsed: 5.6, other: 2.2, free: 4.2 });
  assert.equal(hidden.free, shown.free);
});

test("a missing reading gives no room instead of being read as zero", () => {
  assert.equal(processorRoom(runs, usage, null), null);
  // An idle share the app could not read leaves the computer's CPU in use unknown.
  assert.equal(processorRoom(runs, usage, resources(Number.NaN)), null);
  const { c, ...withoutC } = usage;
  assert.equal(processorRoom(runs, withoutC, resources()), null, "the ended run has no reading");
  assert.equal(processorRoom(runs, { ...usage, a: { ...usage.a, cpu: null } }, resources()), null, "a missed sample");
  const { id, ...anonymous } = runs[0];
  assert.equal(processorRoom([anonymous, runs[1], runs[2]], usage, resources()), null, "a run without an id has no reading");
});
