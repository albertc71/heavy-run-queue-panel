import assert from "node:assert/strict";
import test from "node:test";
import { blockParts, homeComputerResources, processorBlock, processorHeading, processorRoom } from "../words.ts";

// HERQ-114 processor-room: the Room map's processors bar splits what no run uses into other apps and free, and free is the
// idle processors because Infinitary's line counts idle processors rather than asks.
// HERQ-130 processor-asks: a block is its run's ask, or its use when larger, as the memory bar draws memory; the idle
// part of an ask is hollow inside its block and counted free, so free stays the idle processors.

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

test("with the sample readings 4.2 of 12 processors are free: a 3.3 gap after the blocks and APP-7's 0.9 hollow end", () => {
  const room = processorRoom(runs, usage, resources());
  // Blocks are APP-7's ask of 4, DOC-2's 2.5 in use past its ask of 2, and UI-5's 0.1 in use after it ended.
  assert.deepEqual(room, {
    total: 12, runsUsed: 5.7, runsHeld: 6.6, other: 2.1, hollow: 0.9, hollowFree: 0.9, reserve: 0, reserved: 0, gap: 3.3, free: 4.2,
  });
  assert.equal(processorHeading(room), "4.2 free of 12");
});

test("a block is the run's ask, or its use when larger, and an ended run's block is its use", () => {
  assert.equal(processorBlock(runs[0], usage.a), 4);
  assert.equal(processorBlock(runs[1], usage.b), 2.5);
  assert.equal(processorBlock(runs[2], usage.c), 0.1);
  assert.equal(processorBlock(runs[0], undefined), 4, "no reading yet: the ask");
});

test("free is the idle processors: what the runs use does not change it, only who is using the rest", () => {
  // The same 7.8 in use, with APP-7 down to 0.4: other apps grow and its hollow end with them, so free stays 4.2.
  const room = processorRoom(runs, { ...usage, a: reading(0.4) }, resources());
  assert.deepEqual(room, {
    total: 12, runsUsed: 3, runsHeld: 6.6, other: 4.8, hollow: 3.6, hollowFree: 3.6, reserve: 0, reserved: 0, gap: 0.6, free: 4.2,
  });
});

test("other apps, the gap and free never go below zero", () => {
  // Sampled over different windows, the runs can add up to more than the computer reports in use.
  const skewed = processorRoom(runs, { ...usage, a: reading(5.5) }, resources());
  assert.deepEqual(skewed, {
    total: 12, runsUsed: 8.1, runsHeld: 8.1, other: 0, hollow: 0, hollowFree: 0, reserve: 0, reserved: 0, gap: 3.9, free: 3.9,
  });
  const full = processorRoom(runs, { ...usage, a: reading(10) }, resources());
  assert.deepEqual(full, {
    total: 12, runsUsed: 12.6, runsHeld: 12.6, other: 0, hollow: 0, hollowFree: 0, reserve: 0, reserved: 0, gap: 0, free: 0,
  });
});

test("with no run going, everything in use is other apps and the gap is all that is free", () => {
  assert.deepEqual(processorRoom([], {}, resources()), {
    total: 12, runsUsed: 0, runsHeld: 0, other: 7.8, hollow: 0, hollowFree: 0, reserve: 0, reserved: 0, gap: 4.2, free: 4.2,
  });
});

test("an ended run left out of the shown runs counts among other apps and free does not move", () => {
  const shown = processorRoom(runs, usage, resources());
  const hidden = processorRoom([runs[0], runs[1]], usage, resources());
  assert.deepEqual(hidden, {
    total: 12, runsUsed: 5.6, runsHeld: 6.5, other: 2.2, hollow: 0.9, hollowFree: 0.9, reserve: 0, reserved: 0, gap: 3.3, free: 4.2,
  });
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

// HERQ-130 reserved: Infinitary gives heavy runs four fifths of the idle processors and keeps a fifth back, counted from
// the computer's processors less its CPU in use. The panel's Reserved room switch draws it; off, nothing changes.
test("Reserved room is off unless asked for", () => {
  assert.deepEqual(processorRoom(runs, usage, resources()), processorRoom(runs, usage, resources(), false));
  assert.equal(processorRoom(runs, usage, resources()).reserve, 0);
});

test("with Reserved room on, a fifth of the 4.2 idle processors, 0.84, is kept back and free reads 3.36", () => {
  const room = processorRoom(runs, usage, resources(), true);
  assert.deepEqual(room, {
    total: 12, runsUsed: 5.7, runsHeld: 6.6, other: 2.1, hollow: 0.9, hollowFree: 0.9, reserve: 0.84, reserved: 0.84, gap: 2.46, free: 3.36,
  });
  assert.equal(processorHeading(room), "3.36 free of 12");
});

test("the reserve drawn is never more than the gap, but free still takes the whole reserve out", () => {
  // APP-7 at 0.4 leaves a 0.6 gap, less than the 0.84 reserve: 0.6 is drawn, and free is 4.2 less the whole 0.84.
  const room = processorRoom(runs, { ...usage, a: reading(0.4) }, resources(), true);
  assert.deepEqual(room, {
    total: 12, runsUsed: 3, runsHeld: 6.6, other: 4.8, hollow: 3.6, hollowFree: 3.36, reserve: 0.84, reserved: 0.6, gap: 0, free: 3.36,
  });
});

// HERQ-132 review: a hollow end is drawn from asks and uses alone, so it stays when other apps leave nothing idle, and
// then none of it is free. The heading is still the idle processors.
test("with the computer fully in use the 0.9 hollow end is still drawn but none of it is free", () => {
  const room = processorRoom(runs, usage, resources(0));
  assert.deepEqual(room, {
    total: 12, runsUsed: 5.7, runsHeld: 6.6, other: 6.3, hollow: 0.9, hollowFree: 0, reserve: 0, reserved: 0, gap: 0, free: 0,
  });
});

test("with other apps using most of what is left, only the idle part of the hollow end is free", () => {
  // 11.4 in use: the runs 5.7 and other apps 5.7 leave 0.6 idle, so 0.6 of the 0.9 hollow end is free.
  const room = processorRoom(runs, usage, resources(0.05));
  assert.deepEqual(room, {
    total: 12, runsUsed: 5.7, runsHeld: 6.6, other: 5.7, hollow: 0.9, hollowFree: 0.6, reserve: 0, reserved: 0, gap: 0, free: 0.6,
  });
});

test("a computer with nothing idle keeps nothing back", () => {
  const busy = processorRoom(runs, usage, resources(0), true);
  assert.equal(busy.reserve, 0);
  assert.equal(busy.free, 0);
});

// HERQ-130 processor-asks: inside a running run's block the use line ends where the hollow end begins, and use past the ask
// is an orange end that starts where the ask ended.
test("APP-7's block of 4 holds 3.1 in use and a hollow end from 77.5%", () => {
  const parts = blockParts(4, 3.1, processorBlock(runs[0], usage.a), true);
  assert.deepEqual(parts, { usePct: 77.5, hollowFrom: 77.5, overFrom: null });
});

test("DOC-2's 2.5 in use past its ask of 2 is an orange end from 80% and no hollow end", () => {
  const parts = blockParts(2, 2.5, processorBlock(runs[1], usage.b), true);
  assert.deepEqual(parts, { usePct: 100, hollowFrom: null, overFrom: 80 });
});

test("a memory block keeps its unused part solid, and still grows an orange end past its ask", () => {
  assert.deepEqual(blockParts(6, 4.5, 6, false), { usePct: 75, hollowFrom: null, overFrom: null });
  assert.deepEqual(blockParts(3, 3.6, 3.6, false), { usePct: 100, hollowFrom: null, overFrom: (3 / 3.6) * 100 });
});
