import assert from "node:assert/strict";
import test from "node:test";
import { barSegments, footprintBytes, holdsOffAsk, homeComputerResources, memoryFit, memoryOverBy, memoryOverflowKey, memoryRoom, outlineShare, processorOverBy, roomHeading, shortLabel } from "../words.ts";

// HERQ-94 memory-room: the Room map's memory bar splits what no run asked for into other apps and free, and a waiting
// run's details say how far its ask is from fitting. Memory only; the app also checks processors and starts runs in line order.
// HERQ-168 and HERQ-310: free for runs is always what is left after the margin Infinitary keeps back, whether or not the
// Reserved room switch draws it, so the Room map, Memory now and the queue's reason line state one number.

const GB = 2 ** 30;
const joined = Date.parse("2026-01-15T11:48:00.000Z");
// A tenth of 16 GB.
const KEPT = 16 * GB * 0.1;

// A computer of 16 GB unless a test says otherwise, with the memory in use each test gives (most use 11.5 GB), as the
// app's computers.resources reply shapes it. Sizes are multiples of a quarter GB, so their sums are exact in binary;
// a sum with the 1.6 GB kept back is not, so those compare with a tolerance of a byte.
const resources = (usedGb, totalGb = 16) => homeComputerResources({
  computers: [{
    computerId: null,
    label: "this computer",
    reading: {
      status: "fresh",
      ageMs: 400,
      ...(usedGb === undefined ? {} : { memoryUsedBytes: usedGb * GB }),
      observation: {
        status: "sampled", epoch: "e1", sequence: 1, sampleMs: 1000,
        cpu: { logicalCpus: 12, idleFraction: 0.35 },
        memory: { totalBytes: totalGb * GB },
      },
    },
  }],
});

const run = (id, askGb) => ({
  id, taskId: id, state: "running", joined, admitted: joined, demand: { cpu: 2, memoryBytes: askGb * GB },
});
const reading = (gb) => ({ cpu: 1, windowMs: 2000, memoryBytes: gb * GB, at: joined });
const runs = [run("a", 6), run("b", 3), run("c", 1)];
const usage = { a: reading(4.75), b: reading(2.5), c: reading(0.5) };

test("other apps are memory in use less the runs' resident memory, and free is what remains after asks and other apps", () => {
  const room = memoryRoom(runs, usage, resources(11.5));
  assert.deepEqual(room, {
    totalBytes: 16 * GB,
    heldBytes: 10 * GB,
    otherBytes: 3.75 * GB,
    reserveBytes: KEPT,
    reservedBytes: KEPT,
    freeBytes: 2.25 * GB - KEPT,
    ramUnusedBytes: 4.5 * GB,
    heldUnusedBytes: 2.25 * GB,
  });
  assert.equal(roomHeading(room), "0.65 GB free for runs");
});

test("a run that resides in more than it asked for takes that much room", () => {
  const room = memoryRoom(runs, { ...usage, b: reading(3.5) }, resources(12.5));
  // Resident 4.75 + 3.5 + 0.5 = 8.75, so other apps are 12.5 - 8.75; the second run holds 3.5, not its ask of 3.
  assert.deepEqual(room, {
    totalBytes: 16 * GB,
    heldBytes: 10.5 * GB,
    otherBytes: 3.75 * GB,
    reserveBytes: KEPT,
    reservedBytes: KEPT,
    freeBytes: 1.75 * GB - KEPT,
    ramUnusedBytes: 3.5 * GB,
    heldUnusedBytes: 1.75 * GB,
  });
});

test("other apps and free never go below zero", () => {
  // Shared pages make the runs' resident memory add up to more than the computer reports in use.
  const shared = memoryRoom(runs, usage, resources(5));
  assert.equal(shared.otherBytes, 0);
  assert.equal(shared.freeBytes, 6 * GB - KEPT);
  const crowded = memoryRoom(runs, usage, resources(15.75));
  assert.equal(crowded.otherBytes, 8 * GB);
  assert.equal(crowded.freeBytes, 0);
});

test("with no run going, everything in use is other apps", () => {
  assert.deepEqual(memoryRoom([], {}, resources(5)), {
    totalBytes: 16 * GB,
    heldBytes: 0,
    otherBytes: 5 * GB,
    reserveBytes: KEPT,
    reservedBytes: KEPT,
    freeBytes: 11 * GB - KEPT,
    ramUnusedBytes: 11 * GB,
    heldUnusedBytes: 0,
  });
});

test("a missing reading gives no room instead of being read as zero", () => {
  assert.equal(memoryRoom(runs, usage, null), null);
  assert.equal(memoryRoom(runs, usage, resources(undefined)), null);
  const { c, ...withoutC } = usage;
  assert.equal(memoryRoom(runs, withoutC, resources(11.5)), null);
  assert.equal(memoryRoom(runs, { ...usage, c: { ...usage.c, memoryBytes: null } }, resources(11.5)), null);
  const { id, ...anonymous } = runs[0];
  assert.equal(memoryRoom([anonymous, runs[1], runs[2]], usage, resources(11.5)), null);
});

test("a waiting run's ask is short by what free memory lacks, and fits at exactly what is free", () => {
  const room = memoryRoom(runs, usage, resources(11.5));
  const free = 2.25 * GB - KEPT;
  assert.deepEqual(memoryFit(room, 4 * GB), { fits: false, shortBytes: 4 * GB - free });
  assert.equal(shortLabel(1.75 * GB), "1.75 GB short");
  assert.deepEqual(memoryFit(room, free), { fits: true, shortBytes: 0 });
  assert.deepEqual(memoryFit(room, free / 2), { fits: true, shortBytes: 0 });
  assert.deepEqual(memoryFit(memoryRoom(runs, usage, resources(15.75)), GB), { fits: false, shortBytes: GB });
});

test("a shortfall too small to print is still called short", () => {
  assert.equal(shortLabel(GB / 1000), "under 0.01 GB short");
});

test("the memory bar's blocks, other apps and free add up to the whole computer", () => {
  const over = { ...usage, b: reading(3.5) };
  const computer = resources(12.5);
  const room = memoryRoom(runs, over, computer);
  const bar = barSegments(runs, "memoryBytes", computer.memoryBytes, (run) => footprintBytes(run, over[run.id]));
  // 6, 3.5 and 1 GB of 16, as the run that resides in 3.5 GB takes that much.
  assert.deepEqual(bar.segments.map((segment) => segment.fraction), [6 / 16, 3.5 / 16, 1 / 16]);
  const drawn = bar.totalAsked + room.otherBytes + room.reservedBytes + room.freeBytes;
  assert.ok(Math.abs(drawn - computer.memoryBytes) < 1);
  assert.equal(bar.overflows, false);
});

test("an ended run holds what it still uses, so free is the same whether the surface shows it or not", () => {
  // HERQ-94 memory-room: free must not change with the Ended runs display setting. Run c ended and still resides in 0.5 GB.
  const ended = { ...run("c", 1), exitedAt: joined + 60_000 };
  const shown = memoryRoom([runs[0], runs[1], ended], usage, resources(11.5));
  const hidden = memoryRoom([runs[0], runs[1]], usage, resources(11.5));
  assert.deepEqual(shown, {
    totalBytes: 16 * GB,
    heldBytes: 9.5 * GB,
    otherBytes: 3.75 * GB,
    reserveBytes: KEPT,
    reservedBytes: KEPT,
    freeBytes: 2.75 * GB - KEPT,
    ramUnusedBytes: 4.5 * GB,
    heldUnusedBytes: 1.75 * GB,
  });
  assert.deepEqual(hidden, {
    totalBytes: 16 * GB,
    heldBytes: 9 * GB,
    otherBytes: 4.25 * GB,
    reserveBytes: KEPT,
    reservedBytes: KEPT,
    freeBytes: 2.75 * GB - KEPT,
    ramUnusedBytes: 4.5 * GB,
    heldUnusedBytes: 1.75 * GB,
  });
  assert.equal(footprintBytes(ended, usage.c), 0.5 * GB);
});

// HERQ-130 reserved: Infinitary keeps back the greater of 512 MiB or a tenth of memory from heavy runs.
test("the reserve comes out with no switch asked: with 4.25 GB left, 2.65 GB are free for runs", () => {
  assert.equal(roomHeading(memoryRoom(runs, usage, resources(9.5))), "2.65 GB free for runs");
});

test("a tenth of 16 GB, 1.6 GB, is kept back with no switch asked, and 2.25 GB left reads 0.65 GB free", () => {
  const room = memoryRoom(runs, usage, resources(11.5));
  assert.equal(room.reserveBytes, 1.6 * GB);
  assert.equal(room.reservedBytes, 1.6 * GB);
  assert.ok(Math.abs(room.freeBytes - 0.65 * GB) < 1, "2.25 GB less 1.6 GB");
  assert.equal(room.heldBytes, 10 * GB);
  assert.equal(room.otherBytes, 3.75 * GB);
});

test("the reserve is at least 512 MiB, so a small computer keeps 0.5 GB back, not a tenth", () => {
  // 4 GB would keep 0.4 GB by a tenth; the 512 MiB floor takes over.
  const room = memoryRoom([], {}, resources(1, 4));
  assert.equal(room.reserveBytes, 0.5 * GB);
  assert.equal(room.freeBytes, 2.5 * GB);
});

test("the reserve drawn is never more than what is left, and free never goes below zero", () => {
  // 0.25 GB is left after the runs and other apps, less than the 1.6 GB reserve.
  const room = memoryRoom(runs, usage, resources(11.5 + 2));
  assert.equal(room.reserveBytes, 1.6 * GB);
  assert.equal(room.reservedBytes, 0.25 * GB);
  assert.equal(room.freeBytes, 0);
});

test("a waiting run's 2 GB ask is within the 2.25 GB left and still short of what is free for runs", () => {
  // Memory now agrees with the bar by counting what Infinitary keeps back: 0.65 GB are free of the 2.25 GB left.
  const fit = memoryFit(memoryRoom(runs, usage, resources(11.5)), 2 * GB);
  assert.equal(fit.fits, false);
  assert.ok(Math.abs(fit.shortBytes - 1.35 * GB) < 1);
});

test("a run past its ask holds its use, and the bar still adds up with the reserve", () => {
  const over = { ...usage, b: reading(3.5) };
  const computer = resources(12.5);
  const room = memoryRoom(runs, over, computer);
  const bar = barSegments(runs, "memoryBytes", computer.memoryBytes, (run) => footprintBytes(run, over[run.id]));
  assert.ok(Math.abs(bar.totalAsked + room.otherBytes + room.reservedBytes + room.freeBytes - computer.memoryBytes) < 1);
});

// HERQ-149 memory_copy=heading-and-key: unused OS RAM and held-but-unused ask memory explain 0 GB free for runs.
test("held unused memory and unused OS RAM expose the gap between 7.1 GB unused and 0 GB free for runs", () => {
  const five = [run("a", 1), run("b", 10.5), run("c", 1.2), run("d", 1), run("e", 2.3)];
  const fiveUse = { a: reading(0.2), b: reading(7.3), c: reading(0.4), d: reading(0.4), e: reading(1.1) };
  const room = memoryRoom(five, fiveUse, resources(23.9, 31));
  assert.equal(Math.round(room.ramUnusedBytes / GB * 10) / 10, 7.1);
  assert.equal(Math.round(room.heldUnusedBytes / GB * 10) / 10, 6.6);
  assert.equal(room.freeBytes, 0);
  assert.equal(roomHeading(room), "0 GB free for runs");
});

// The Room map's over-limit mark: the outline ends at the computer, and the key, hover and accessible name all print how far
// past it a bar is from the same printed amounts. A 31 GB computer with 30.17 GB in use and 31.97 GB promised is 0.97 GB over.
const roomOf = (held, other) => ({ totalBytes: 31 * GB, heldBytes: held * GB, otherBytes: other * GB, ramUnusedBytes: 0.83 * GB });

test("memoryOverflowKey says how far past this computer memory is, and names what the bar counts", () => {
  const scale = 31.97 * GB;
  const asks = roomOf(9, 22.97);
  assert.equal(memoryOverflowKey({ rail: true, scale, capacity: 31 * GB, room: asks, held: false }), "Over 31 GB by 0.97 GB: asks + other apps");
  assert.equal(
    memoryOverflowKey({ rail: false, scale, capacity: 31 * GB, room: asks, held: false }),
    "Promised asks plus other apps reach 31.97 GB, 0.97 GB more than this computer’s 31 GB (30.17 GB in use).",
  );
  // A run that resides above its ask, or ended and still holds memory, makes the bar count held memory.
  const held = roomOf(9.4, 22.57);
  assert.equal(memoryOverflowKey({ rail: true, scale, capacity: 31 * GB, room: held, held: true }), "Over 31 GB by 0.97 GB: held + other apps");
  assert.equal(
    memoryOverflowKey({ rail: false, scale, capacity: 31 * GB, room: held, held: true }),
    "Memory held by runs plus other apps reach 31.97 GB, 0.97 GB more than this computer’s 31 GB (30.17 GB in use).",
  );
  // Other apps that use nothing at the printed precision are not named.
  const alone = roomOf(32, 0.001);
  assert.equal(memoryOverflowKey({ rail: true, scale: 32 * GB, capacity: 31 * GB, room: alone, held: false }), "Over 31 GB by 1 GB: asks");
  assert.equal(
    memoryOverflowKey({ rail: false, scale: 32 * GB, capacity: 31 * GB, room: alone, held: false }),
    "Promised asks reach 32 GB, 1 GB more than this computer’s 31 GB (30.17 GB in use).",
  );
  assert.equal(memoryOverflowKey({ rail: true, scale, capacity: 31 * GB, room: null, held: false }), "Over 31 GB by 0.97 GB: asks");
  assert.equal(
    memoryOverflowKey({ rail: false, scale, capacity: 31 * GB, room: null, held: false }),
    "Running asks reach 31.97 GB, 0.97 GB more than this computer’s 31 GB.",
  );
});

test("holdsOffAsk reads each run, so a run over its ask and an ended run under it do not cancel", () => {
  // A 10 GB ask that uses 12 GB and an ended 7 GB ask that still holds 5 GB add up to the 17 GB asked.
  const pair = [run("a", 10), { ...run("b", 7), exitedAt: joined }];
  const use = { a: reading(12), b: reading(5) };
  assert.equal(pair.reduce((sum, r) => sum + footprintBytes(r, use[r.id]), 0), 17 * GB);
  assert.equal(holdsOffAsk(pair, use), true);
  assert.equal(holdsOffAsk([run("a", 10), run("b", 7)], { a: reading(9), b: reading(7) }), false);
  // A difference below the printed precision is not a difference.
  assert.equal(holdsOffAsk([run("a", 10)], { a: reading(10.0001) }), false);
});

test("how far past the computer a bar is never prints zero once the bar is drawn over", () => {
  // 30.996 GB prints 31 and 30.994 GB prints 30.99, so a bar drawn over by that little says 0.01, not 0.
  assert.equal(memoryOverBy(30.996 * GB, 30.994 * GB), "0.01 GB");
  assert.equal(memoryOverBy(31.97 * GB, 31 * GB), "0.97 GB");
  // The processors read the same way: 5.006 prints 5.01 and 5.004 prints 5.
  assert.equal(processorOverBy(5.006, 5.004), 0.01);
  assert.equal(processorOverBy(5.7, 5), 0.7);
});

test("outlineShare ends the outline at the computer's share of the drawn length", () => {
  assert.equal(outlineShare(32 * GB, 16 * GB), 0.5);
  assert.equal(outlineShare(16 * GB, 16 * GB), 1);
  assert.equal(outlineShare(8 * GB, 16 * GB), 1);
  assert.equal(outlineShare(8 * GB, null), 1);
  assert.equal(outlineShare(Number.NaN, 16 * GB), 1);
});
