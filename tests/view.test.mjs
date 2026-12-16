import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_VIEW, DEFAULT_WHERE, activeViewFor, barSegments, homeComputerSize, parseViewSetting, wholePercent } from "../words.ts";

const GB = 2 ** 30;
const joined = Date.parse("2026-12-16T21:00:00.000Z");

// Captain's words (HERQ-35): four views (room map default, tiles, timeline, table) and configurable placement (both default, list only, rail only).
test("missing or invalid saved view choices fall back safely to room map on both surfaces", () => {
  assert.equal(DEFAULT_VIEW, "room");
  assert.equal(DEFAULT_WHERE, "both");

  for (const invalid of [undefined, null, "", "room", "blocks", 42, [], { view: "blocks", where: "everywhere" }, { view: 123, where: null }]) {
    assert.deepEqual(parseViewSetting(invalid), { view: "room", where: "both" });
  }

  assert.deepEqual(parseViewSetting({ view: "tiles", where: "invalid" }), { view: "tiles", where: "both" });
  assert.deepEqual(parseViewSetting({ view: "invalid", where: "rail" }), { view: "room", where: "rail" });

  for (const view of ["room", "tiles", "timeline", "table"]) {
    for (const where of ["both", "list", "rail"]) {
      const parsed = parseViewSetting({ view, where });
      assert.deepEqual(parsed, { view, where });
      assert.equal(activeViewFor(parsed, "rail"), view === "table" || where === "list" ? "table" : view);
      assert.equal(activeViewFor(parsed, "list"), view === "table" || where === "rail" ? "table" : view);
    }
  }
});

// Builder notes (HERQ-35): room map block lengths come from each run's ask over a real computers.resources reading,
// and scale to the sum of asks when no fresh reading is available.
test("room map block lengths derive from a real computer resource reading and fall back to asks without one", () => {
  const realResources = {
    computers: [
      {
        computerId: "remote-1",
        label: "Workstation",
        reading: {
          status: "fresh",
          ageMs: 500,
          observation: {
            status: "sampled",
            epoch: "e1",
            sequence: 1,
            sampleMs: 1000,
            cpu: { logicalCpus: 64, idleFraction: 0.8 },
            memory: { totalBytes: 128 * GB },
          },
        },
      },
      {
        computerId: null,
        label: "this computer",
        reading: {
          status: "fresh",
          ageMs: 900,
          memoryUsedBytes: 18 * GB,
          observation: {
            status: "sampled",
            epoch: "e1",
            sequence: 2,
            sampleMs: 1000,
            cpu: { logicalCpus: 20, idleFraction: 0.5 },
            memory: { totalBytes: 31 * GB },
          },
        },
      },
    ],
  };

  const size = homeComputerSize(realResources);
  assert.deepEqual(size, { cpu: 20, memoryBytes: 31 * GB });

  const runs = [
    { id: "r1", taskId: "A", state: "running", joined, admitted: joined, demand: { cpu: 1, memoryBytes: Math.round(0.78 * GB) } },
    { id: "r2", taskId: "B", state: "running", joined: joined + 1000, admitted: joined + 2000, demand: { cpu: 6, memoryBytes: 6 * GB } },
    { id: "r3", taskId: "C", state: "running", joined: joined + 2000, admitted: joined + 3000, demand: { cpu: 4, memoryBytes: Math.round(4.69 * GB) } },
  ];

  const cpuBars = barSegments(runs, "cpu", size.cpu);
  assert.equal(cpuBars.scaledToCapacity, true);
  assert.equal(cpuBars.overflows, false);
  assert.equal(cpuBars.scale, 20);
  assert.deepEqual(cpuBars.segments.map((s) => s.fraction), [1 / 20, 6 / 20, 4 / 20]);
  assert.equal(wholePercent(runs[1].demand.cpu, size.cpu), "30%");

  const memBars = barSegments(runs, "memoryBytes", size.memoryBytes);
  assert.equal(memBars.scaledToCapacity, true);
  assert.equal(memBars.segments[1].fraction, (6 * GB) / (31 * GB));
  assert.equal(wholePercent(runs[1].demand.memoryBytes, size.memoryBytes), "19%");

  // Unknown or missing home computer reading falls back to total asks.
  assert.equal(homeComputerSize({ computers: [{ computerId: null, label: "this computer", reading: { status: "unknown", reason: "stale" } }] }), null);
  assert.equal(homeComputerSize(null), null);

  const fallbackCpu = barSegments(runs, "cpu", null);
  assert.equal(fallbackCpu.scaledToCapacity, false);
  assert.equal(fallbackCpu.scale, 11);
  assert.deepEqual(fallbackCpu.segments.map((s) => s.fraction), [1 / 11, 6 / 11, 4 / 11]);
});
