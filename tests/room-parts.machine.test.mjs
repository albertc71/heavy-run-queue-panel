import assert from "node:assert/strict";
import test from "node:test";
import { gbValue, homeComputerResources, memoryOverBy, memoryRoom, outlineShare, processorBlock, processorOverBy, processorRoom, trimProcessorBlocks } from "../words.ts";

// The rules, written before the check (HERQ-130, processors blocks as asks):
//   1. No part of the processors bar or the memory bar is ever below zero.
//   2. Whenever the run blocks and other apps fit in the computer, the parts add up to the computer: the blocks, other
//      apps, the gap, the reserve drawn, and on the memory bar free. When they do not fit there is no gap and no reserve
//      drawn.
//   3. On the processors bar, free is the computer's idle processors less the reserve, never below zero, fitting or not:
//      the idle processors are the computer less the runs' use less other apps, with other apps the computer's CPU in
//      use less the runs' use. It is also the gap plus the part of the hollow ends that is free.
//   4. The hollow ends are what the running runs asked for and do not use, whether or not any of it is free.
//   5. Reserved room off draws and takes out nothing.
//   6. (HERQ-149) Unused computer memory and memory held unused by running runs are never negative; unused computer
//      memory is what the computer leaves unused, and held unused memory is what active runs hold above what they use.
//   7. (HERQ-149) Trimming idle asks on an overflowing processors bar never shrinks any run below its live use or grows
//      it past its ask-or-use block. Fitting bars stay untouched. When live use plus other apps fit within capacity,
//      each run trims the same share of its idle ask so the drawn blocks and other apps fill capacity without scaling
//      past it. When raw live use plus other apps exceed capacity, every idle ask trims to zero and the layout scales
//      to live use plus other apps; the renderer gates the over end and the key on two-decimal display.
//   8. (HERQ-193) A bar that passes this computer ends its outline at the computer: the outline is the computer's share of
//      the drawn length, total over scale, and what hangs outside is what is promised past it, held plus other apps (live
//      use plus other apps on the processors bar) less the computer, never below zero and zero while it fits.
//
// Method: a property test with a fixed seed, not a proof or an exhaustive or bounded check. The inputs are real-number
// readings (a computer's CPU and memory in use, each run's use and resident memory) that no finite bound lists, and the
// code is TypeScript arithmetic with rounding, which no spec checker or prover available here reads, so CASES computers
// are generated from the shapes real readings take (2 to 64 processors, 0 to 8 runs, asks above and below use, ended
// runs, a computer that is idle or full). The expected free, hollow and reserve are worked out from the readings the
// generator wrote, never from the room's own sums. CASES widens the run.

const CASES = Number(process.env.ROOM_CASES ?? 4000);
const SEED = 20261218;
const GB = 2 ** 30;
const joined = Date.parse("2026-01-15T11:48:00.000Z");
// Each processors part is rounded to two places, so a sum of five can be off by a few hundredths.
const CPU_TOLERANCE = 0.035;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generate(random) {
  const int = (low, high) => low + Math.floor(random() * (high - low + 1));
  const pick = (list) => list[int(0, list.length - 1)];
  const cpu = pick([2, 4, 8, 12, 16, 20, 32, 64]);
  const totalGb = pick([4, 8, 16, 31, 64]);
  const count = int(0, 8);
  const runs = [];
  const usage = {};
  const hollow = [];
  let runsUse = 0;
  for (let index = 0; index < count; index++) {
    const id = `r${index}`;
    const ended = random() < 0.2;
    const ask = pick([0.5, 1, 2, 3, 4, 6]);
    // Use below the ask, at it, or above it, as live readings fall.
    const use = Math.round(ask * pick([0, 0.1, 0.5, 0.9, 1, 1.25, 2]) * 100) / 100;
    const askGb = pick([0.5, 1, 2, 3, 6]);
    const residentGb = Math.round(askGb * pick([0.1, 0.5, 1, 1.5]) * 100) / 100;
    runs.push({
      id, taskId: id, state: "running", joined, admitted: joined, demand: { cpu: ask, memoryBytes: askGb * GB },
      ...(ended ? { exitedAt: joined + 60_000 } : {}),
    });
    usage[id] = { cpu: use, windowMs: 2000, memoryBytes: residentGb * GB, at: joined };
    hollow.push(ended ? 0 : Math.max(0, ask - use));
    runsUse += use;
  }
  const idleFraction = pick([0, 0.05, 0.35, 0.7, 1]);
  const usedGb = Math.round(totalGb * pick([0.05, 0.3, 0.7, 0.95, 1]) * 100) / 100;
  const computer = homeComputerResources({
    computers: [{
      computerId: null,
      label: "this computer",
      reading: {
        status: "fresh",
        ageMs: 400,
        memoryUsedBytes: usedGb * GB,
        observation: {
          status: "sampled", epoch: "e1", sequence: 1, sampleMs: 1000,
          cpu: { logicalCpus: cpu, idleFraction },
          memory: { totalBytes: totalGb * GB },
        },
      },
    }],
  });
  return { runs, usage, computer, hollow, runsUse, cpuUsed: cpu * (1 - idleFraction), cpu };
}

function check(room, expected, reserveOn, label) {
  const parts = ["runsUsed", "runsHeld", "other", "hollow", "hollowFree", "reserve", "reserved", "gap", "free"];
  for (const part of parts) assert.ok(room[part] >= 0 && Number.isFinite(room[part]), `${label}: ${part} is ${room[part]}`);
  assert.ok(room.reserved <= room.reserve + 1e-9, `${label}: the reserve drawn is within the reserve`);
  assert.ok(room.hollowFree <= room.hollow + CPU_TOLERANCE, `${label}: more of the hollow ends are free than there are`);
  if (!reserveOn) assert.deepEqual([room.reserve, room.reserved], [0, 0], `${label}: off draws nothing`);
  // Rule 3 and 4, worked out from the readings alone, on crowded bars as on fitting ones.
  const other = Math.max(0, expected.cpuUsed - expected.runsUse);
  const idle = Math.max(0, expected.cpu - expected.runsUse - other);
  const reserve = reserveOn ? 0.2 * Math.max(0, expected.cpu - expected.cpuUsed) : 0;
  assert.ok(Math.abs(room.free - Math.max(0, idle - reserve)) <= CPU_TOLERANCE, `${label}: free is ${room.free}, idle ${idle} less reserve ${reserve}`);
  assert.ok(Math.abs(room.hollow - expected.hollowTotal) <= CPU_TOLERANCE, `${label}: hollow ends are ${room.hollow}, runs leave ${expected.hollowTotal} unused`);
  assert.ok(Math.abs(room.free - (room.gap + room.hollowFree)) <= CPU_TOLERANCE, `${label}: free ${room.free} is not gap ${room.gap} plus free hollow ${room.hollowFree}`);
  const fits = room.runsHeld + room.other <= room.total;
  if (fits) {
    const added = room.runsHeld + room.other + room.gap + room.reserved;
    assert.ok(Math.abs(added - room.total) <= CPU_TOLERANCE, `${label}: blocks, other apps, gap and reserve add to ${added}, not ${room.total}`);
  } else {
    assert.equal(room.gap, 0, `${label}: a full bar has no gap`);
    assert.equal(room.reserved, 0, `${label}: and no room to draw a reserve`);
  }
}

test("the processors bar's parts never go below zero, add to the computer when the blocks fit, and free is the idle processors less the reserve", () => {
  const random = mulberry32(SEED);
  let fitted = 0;
  let hollowCases = 0;
  let cappedReserve = 0;
  let crowdedBars = 0;
  let hollowNotFree = 0;
  for (let index = 0; index < CASES; index++) {
    const { runs, usage, computer, hollow, runsUse, cpuUsed, cpu } = generate(random);
    const hollowTotal = hollow.reduce((sum, value) => sum + value, 0);
    for (const reserveOn of [false, true]) {
      const room = processorRoom(runs, usage, computer, reserveOn);
      assert.ok(room, `case ${index}: every reading is here`);
      check(room, { hollowTotal, runsUse, cpuUsed, cpu }, reserveOn, `case ${index} reserve ${reserveOn ? "on" : "off"}`);
      if (room.runsHeld + room.other <= room.total) fitted++;
      if (room.hollow > 0) hollowCases++;
      if (room.runsHeld + room.other > room.total) crowdedBars++;
      if (room.hollowFree < room.hollow - CPU_TOLERANCE) hollowNotFree++;
      if (room.reserve > room.reserved) cappedReserve++;
    }
  }
  // The generator reaches what the rules are about, so a pass is not an empty one.
  assert.ok(fitted > CASES / 2, `${fitted} fitting readings`);
  assert.ok(hollowCases > CASES / 4, `${hollowCases} readings with a hollow end`);
  assert.ok(crowdedBars > 20 && hollowNotFree > 20, `${crowdedBars} crowded bars and ${hollowNotFree} readings with hollow ends that are not all free`);
  assert.ok(cappedReserve > 20, `${cappedReserve} readings with a reserve too big for the gap`);
});

test("trimmed processor blocks stay between live use and raw block, fit capacity whenever live use plus other apps do, and hang the rest outside the outline", () => {
  const random = mulberry32(SEED + 2);
  let trimmedFit = 0;
  let trimmedOver = 0;
  let printedOver = 0;
  let untouched = 0;
  for (let index = 0; index < CASES; index++) {
    const { runs, usage, computer } = generate(random);
    const room = processorRoom(runs, usage, computer, true);
    assert.ok(room, `case ${index}: every reading is here`);
    const result = trimProcessorBlocks(runs, usage, room);
    const label = `case ${index}`;
    const rawSizes = runs.map((run) => processorBlock(run, usage[run.id]));
    const uses = runs.map((run) => usage[run.id].cpu);
    assert.equal(result.sizes.length, runs.length, `${label}: one size per run`);
    for (let i = 0; i < runs.length; i++) {
      assert.ok(result.sizes[i] >= uses[i] - 1e-9, `${label} run ${i}: ${result.sizes[i]} < use ${uses[i]}`);
      assert.ok(result.sizes[i] <= rawSizes[i] + 1e-9, `${label} run ${i}: ${result.sizes[i]} > raw ${rawSizes[i]}`);
    }
    const rawSum = rawSizes.reduce((sum, value) => sum + value, 0);
    const usedSum = uses.reduce((sum, value) => sum + value, 0);
    const drawnSum = result.sizes.reduce((sum, value) => sum + value, 0);
    const hollows = runs.map((run, i) => (run.exitedAt !== undefined ? 0 : Math.max(0, rawSizes[i] - uses[i])));
    const hollowTotal = hollows.reduce((sum, value) => sum + value, 0);
    if (rawSum + room.other <= room.total + 1e-9) {
      untouched++;
      // A bar that fits is zero over, never below it, whatever its asks and other apps fall short by.
      assert.equal(processorOverBy(rawSum + room.other, room.total), 0, `${label}: a fitting bar is ${processorOverBy(rawSum + room.other, room.total)} over`);
      assert.equal(result.overScale, false, `${label}: fitting bar does not scale past capacity`);
      assert.equal(result.scale, room.total, `${label}: fitting bar keeps capacity scale`);
      for (let i = 0; i < runs.length; i++) {
        assert.equal(result.sizes[i], rawSizes[i], `${label} run ${i}: fitting bar leaves block untouched`);
      }
    } else if (usedSum + room.other <= room.total + 1e-9) {
      trimmedFit++;
      const share = hollowTotal > 0 ? Math.min(1, (rawSum + room.other - room.total) / hollowTotal) : 0;
      assert.equal(result.overScale, false, `${label}: hollow overflow fits capacity`);
      assert.equal(result.scale, room.total, `${label}: hollow overflow keeps capacity scale`);
      assert.ok(Math.abs(drawnSum + room.other - room.total) <= 1e-6, `${label}: trimmed sum + other != total`);
      for (let i = 0; i < runs.length; i++) {
        const expectedSize = Math.max(uses[i], rawSizes[i] - hollows[i] * share);
        assert.ok(Math.abs(result.sizes[i] - expectedSize) <= 1e-6, `${label} run ${i}: trimmed proportionally (${result.sizes[i]} vs ${expectedSize})`);
      }
    } else {
      trimmedOver++;
      assert.equal(result.overScale, true, `${label}: live overflow scales past capacity`);
      assert.ok(Math.abs(result.scale - (usedSum + room.other)) <= 1e-6, `${label}: live overflow scales to usedSum + other`);
      for (let i = 0; i < runs.length; i++) {
        assert.ok(Math.abs(result.sizes[i] - uses[i]) <= 1e-6, `${label} run ${i}: live overflow trims hollow to zero`);
      }
      // Rule 8 on the processors bar: live use plus other apps less the computer hangs outside the outline.
      assert.ok(Math.abs(outlineShare(result.scale, room.total) - room.total / (usedSum + room.other)) <= 1e-9, `${label}: outline share ${outlineShare(result.scale, room.total)}`);
      // The end is drawn, and its overage printed, once the two printed amounts (two decimals) differ; that is decided from the
      // generated readings, so a processorOverBy that always says zero fails here instead of skipping the check.
      if (Math.round((usedSum + room.other) * 100) > Math.round(room.total * 100)) {
        printedOver++;
        const printed = processorOverBy(result.scale, room.total);
        assert.ok(printed >= 0.01 && Math.abs(printed - (usedSum + room.other - room.total)) <= 0.0101, `${label}: prints ${printed} over, live use plus other less total is ${usedSum + room.other - room.total}`);
      }
    }
  }
  assert.ok(untouched > 1000 && trimmedFit > 200 && trimmedOver > 200, `${untouched} untouched, ${trimmedFit} trimmed-fit, ${trimmedOver} trimmed-over`);
  assert.ok(printedOver > 100, `${printedOver} live-overflow readings print an overage`);
});

test("the memory bar's parts never go below zero, add to the computer when the blocks fit, and end the outline at the computer with the rest outside", () => {
  const random = mulberry32(SEED + 1);
  let fitted = 0;
  let crowded = 0;
  let heldUnusedCases = 0;
  let overCases = 0;
  for (let index = 0; index < CASES; index++) {
    const { runs, usage, computer } = generate(random);
    const resident = runs.reduce((sum, run) => sum + usage[run.id].memoryBytes, 0);
    const expectedHeld = runs.reduce(
      (sum, run) => sum + (run.exitedAt !== undefined ? usage[run.id].memoryBytes : Math.max(run.demand.memoryBytes, usage[run.id].memoryBytes)),
      0,
    );
    const expectedHeldUnused = Math.max(0, expectedHeld - resident);
    for (const reserveOn of [false, true]) {
      const room = memoryRoom(runs, usage, computer, reserveOn);
      assert.ok(room, `case ${index}: every reading is here`);
      const label = `case ${index} reserve ${reserveOn ? "on" : "off"}`;
      for (const part of ["heldBytes", "otherBytes", "reserveBytes", "reservedBytes", "freeBytes", "ramUnusedBytes", "heldUnusedBytes"]) {
        assert.ok(room[part] >= 0 && Number.isFinite(room[part]), `${label}: ${part} is ${room[part]}`);
      }
      assert.ok(Math.abs(room.ramUnusedBytes - Math.max(0, computer.memoryBytes - computer.memoryUsedBytes)) < 1, `${label}: ramUnusedBytes`);
      assert.ok(Math.abs(room.heldUnusedBytes - expectedHeldUnused) < 1, `${label}: heldUnusedBytes`);
      if (room.heldUnusedBytes > 0) heldUnusedCases++;
      assert.ok(room.reservedBytes <= room.reserveBytes, label);
      if (!reserveOn) assert.deepEqual([room.reserveBytes, room.reservedBytes], [0, 0], `${label}: off draws nothing`);
      // Rule 8, from the readings the generator wrote: held is each run's larger of ask and resident memory, other apps are
      // what the computer uses beyond the runs' resident memory.
      const otherApps = Math.max(0, computer.memoryUsedBytes - resident);
      const promised = expectedHeld + otherApps;
      const outline = outlineShare(promised, computer.memoryBytes);
      if (promised > computer.memoryBytes) {
        overCases++;
        assert.ok(Math.abs(outline - computer.memoryBytes / promised) < 1e-12, `${label}: outline share ${outline}`);
        assert.ok(outline > 0 && outline < 1, `${label}: outline share ${outline} is not a share of the bar`);
        // The panel draws the end, and prints how far past, only once the printed amounts differ; then every surface says
        // at least 0.01 GB, within a printed step of held plus other less total.
        if (gbValue(promised) > gbValue(computer.memoryBytes)) {
          const printed = parseFloat(memoryOverBy(promised, computer.memoryBytes));
          assert.ok(printed >= 0.01 && Math.abs(printed - (promised - computer.memoryBytes) / GB) <= 0.0101, `${label}: prints ${printed} GB over, held plus other less total is ${(promised - computer.memoryBytes) / GB}`);
        }
      } else {
        assert.equal(outline, 1, `${label}: a fitting bar draws its whole outline`);
        assert.equal(memoryOverBy(promised, computer.memoryBytes), "0 GB", `${label}: a fitting bar is ${memoryOverBy(promised, computer.memoryBytes)} over`);
      }
      if (room.heldBytes + room.otherBytes <= room.totalBytes) {
        fitted++;
        const added = room.heldBytes + room.otherBytes + room.reservedBytes + room.freeBytes;
        assert.ok(Math.abs(added - room.totalBytes) < 1, `${label}: parts add to ${added}, not ${room.totalBytes}`);
        // Free is what is left less the reserve, and is zero only when the reserve takes all that is left.
        assert.ok(room.freeBytes === 0 || room.reservedBytes === room.reserveBytes, `${label}: free while the reserve is short`);
      } else {
        crowded++;
        assert.equal(room.freeBytes + room.reservedBytes, 0, `${label}: a full bar has nothing free or reserved`);
      }
    }
  }
  assert.ok(fitted > CASES / 2 && crowded > 20 && heldUnusedCases > CASES / 4, `${fitted} fitting, ${crowded} crowded, ${heldUnusedCases} held unused readings`);
  assert.ok(overCases > 20, `${overCases} readings promise memory past the computer`);
});
