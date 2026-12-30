import assert from "node:assert/strict";
import test from "node:test";
import { homeComputerResources, memoryRoom, processorRoom, queueWait, queueWaitLines } from "../words.ts";

// HERQ-310 reason line, built as HERQ-323: one line under Waiting says what the next run lacks, such as "Next run needs
// 3.6 GB, 0.2 GB is free for runs". It speaks for the waiting run with the newest recorded block, names memory,
// processors or both, whichever is short, and shows nothing when neither is, when nothing waits or when the numbers are
// unknown. With no running run's program open, Infinitary judges the next run against the whole computer.

const GB = 2 ** 30;
const MB = 2 ** 20;
const joined = Date.parse("2026-01-15T11:48:00.000Z");
const room = (freeBytes) => ({ freeBytes });
const processors = (free) => ({ free });
const waits = (id, demand, blockedAt) => ({
  id, taskId: id, state: "waiting", joined, demand, ...(blockedAt === undefined ? {} : { block: { at: blockedAt, free: null } }),
});
// The newest block of the queue that showed the need: 4 processors and 3.56 GB asked, 0.2 GB free for runs.
const front = waits("front", { cpu: 4, memoryBytes: 3_827_302_400 }, joined + 2000);
const earlier = waits("earlier", { cpu: 8, memoryBytes: 16 * GB }, joined + 1000);

test("the line states the newest blocked run's ask and the free room it is short against", () => {
  assert.deepEqual(queueWait([earlier, front], 2, room(210_430_771), processors(6.56)), { needs: ["3.56 GB"], free: ["0.2 GB"], verb: "is" });
  assert.deepEqual(queueWait([front], 2, room(8 * GB), processors(2.5)), { needs: ["4 processors"], free: ["2.5"], verb: "are" });
  assert.deepEqual(queueWait([front], 2, room(8 * GB), processors(1)), { needs: ["4 processors"], free: ["1"], verb: "is" });
  assert.deepEqual(queueWait([front], 2, room(0), processors(1)), { needs: ["4 processors", "3.56 GB"], free: ["1 processor", "0 GB"], verb: "are" });
  assert.deepEqual(queueWaitLines(queueWait([front], 2, room(0), processors(0.11))), {
    fullText: "Next run needs 4 processors and 3.56 GB, 0.11 processors and 0 GB are free for runs",
    shortNeeds: ["4 CPU", "3.56 GB"],
    shortFree: ["0.11 CPU", "0 GB"],
    tightFree: ["0.11", "0 GB"],
    both: true,
  });
  assert.deepEqual(queueWaitLines(queueWait([front], 2, room(8 * GB), processors(2.5))), {
    fullText: "Next run needs 4 processors, 2.5 are free for runs",
    shortNeeds: ["4 CPU"],
    shortFree: ["2.5"],
    tightFree: ["2.5"],
    both: false,
  });
});

/** A fixed sequence of numbers from 0 up to 1, so a failing case comes back on every run. */
function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// What a number reads as once printed to two decimals, in hundredths.
const hundredths = (value) => Math.round(Number(value.toFixed(2)) * 100);

/** One queue beside one reading of its computer, in the shapes the journal and computers.resources give. */
function generated(random) {
  const whole = (from, to) => from + Math.floor(random() * (to - from + 1));
  const pick = (list) => list[whole(0, list.length - 1)];
  const chance = (share) => random() < share;
  const running = Array.from({ length: pick([0, 1, 1, 2, 3]) }, (_, index) => ({
    id: `r${index}`, taskId: `r${index}`, state: "running", joined, admitted: joined,
    demand: { cpu: whole(1, 4), memoryBytes: whole(256, 6144) * MB },
    ...(chance(0.25) ? { exitedAt: joined + 60_000 } : {}),
  }));
  const usage = Object.fromEntries(running.map((run) => [run.id, { cpu: whole(0, 500) / 100, windowMs: 2000, memoryBytes: whole(0, 6144) * MB, at: joined }]));
  const total = { cpu: pick([4, 8, 12, 20, 24]), memoryBytes: pick([8, 16, 31, 64]) * GB };
  const computer = homeComputerResources({
    computers: [{
      computerId: null,
      reading: {
        status: "fresh", ageMs: 400,
        ...(chance(0.1) ? {} : { memoryUsedBytes: Math.round(random() * total.memoryBytes) }),
        observation: {
          cpu: { logicalCpus: total.cpu, idleFraction: chance(0.1) ? null : random() },
          memory: { totalBytes: total.memoryBytes },
        },
      },
    }],
  });
  const memory = memoryRoom(running, usage, computer);
  const processorsRoom = processorRoom(running, usage, computer);
  // Half the asks sit within two hundredths of what is free, where printing decides whether the two differ.
  const askBytes = () => memory && chance(0.5)
    ? Math.max(MB, Math.round(memory.freeBytes + (whole(-20, 20) / 1000) * GB))
    : whole(256, 24_576) * MB;
  const askCpu = () => processorsRoom && chance(0.5) ? Math.max(1, Math.round(processorsRoom.free) + whole(-1, 1)) : whole(1, 8);
  const times = [1, 2, 3, 4, 5].map((n) => joined + n * 1000);
  const waiting = Array.from({ length: pick([0, 1, 2, 3, 5]) }, (_, index) => waits(`w${index}`,
    { cpu: askCpu(), memoryBytes: askBytes() },
    chance(0.55) ? times.splice(whole(0, times.length - 1), 1)[0] : undefined));
  const live = running.filter((run) => run.exitedAt === undefined).length;
  return { waiting, live, memory, processorsRoom };
}

/** The line's two printed lists read back as numbers, each under what it counts. */
function read(said) {
  const { needs, free } = said;
  assert.equal(free.length, needs.length, `${needs}, ${free}`);
  return Object.fromEntries(needs.map((need, index) => {
    const kind = need.endsWith(" GB") ? "memory" : "processors";
    return [kind, [parseFloat(need), parseFloat(free[index])]];
  }));
}

// Formal verification: the line shows exactly when, with a running run's program still open, the waiting run with the
// newest recorded block asks for more memory or processors than the free room the line states, and it names exactly the
// short ones.
test("in every generated queue and reading, the line shows exactly when its run's ask passes the free room it states", () => {
  const random = mulberry32(323);
  const seen = {};
  const count = (name) => seen[name] = (seen[name] ?? 0) + 1;
  for (let n = 0; n < 20_000; n++) {
    const { waiting, live, memory, processorsRoom } = generated(random);
    const blocked = waiting.filter((run) => run.block).sort((a, b) => b.block.at - a.block.at)[0];
    const short = {};
    if (live > 0 && blocked) {
      const { cpu, memoryBytes } = blocked.demand;
      if (memory && hundredths(memoryBytes / GB) > hundredths(memory.freeBytes / GB)) {
        short.memory = [hundredths(memoryBytes / GB) / 100, hundredths(memory.freeBytes / GB) / 100];
      }
      if (processorsRoom && hundredths(cpu) > hundredths(processorsRoom.free)) {
        short.processors = [cpu, hundredths(processorsRoom.free) / 100];
      }
    }
    const said = queueWait(waiting, live, memory, processorsRoom);
    const at = `case ${n}: ${JSON.stringify({ waiting, live, free: [memory?.freeBytes, processorsRoom?.free] })}`;
    if (Object.keys(short).length === 0) {
      assert.equal(said, null, at);
    } else {
      assert.ok(said, at);
      assert.deepEqual(read(said), short, at);
      assert.equal(said.verb, short.memory && !short.processors ? "is" : !short.memory && short.processors[1] === 1 ? "is" : "are", at);
    }
    if (!waiting.length) count("nothing waiting");
    else if (!blocked) count("no recorded block");
    else if (!live) count("no program open");
    else if (!memory || !processorsRoom) count("a reading missing");
    else count(Object.keys(short).sort().join(" and ") || "neither short");
  }
  // Each kind of case the rule names must have come up many times, or the loop proves little about it.
  for (const name of ["nothing waiting", "no recorded block", "no program open", "a reading missing", "neither short", "memory", "processors", "memory and processors"]) {
    assert.ok(seen[name] >= 200, `${name}: ${seen[name] ?? 0} cases`);
  }
});
