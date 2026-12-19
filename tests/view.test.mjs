import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_VIEW, DEFAULT_WHERE, activeViewFor, barSegments, homeComputerSize, parseViewSetting, wholePercent } from "../words.ts";

const GB = 2 ** 30;
const joined = Date.parse("2026-12-16T21:00:00.000Z");

test("missing or invalid saved view choices fall back safely to Zen on both surfaces", () => {
  assert.equal(DEFAULT_VIEW, "zen");
  assert.equal(DEFAULT_WHERE, "both");

  for (const invalid of [undefined, null, "", "room", "blocks", 42, [], { view: "blocks", where: "everywhere" }, { view: 123, where: null }]) {
    assert.deepEqual(parseViewSetting(invalid), { view: "zen", where: "both" });
  }

  assert.deepEqual(parseViewSetting({ view: "tiles", where: "invalid" }), { view: "tiles", where: "both" });
  assert.deepEqual(parseViewSetting({ view: "invalid", where: "rail" }), { view: "zen", where: "rail" });

  const cases = [
    ["zen", "both", "zen", "zen"],
    ["room", "both", "room", "room"],
    ["room", "list", "zen", "room"],
    ["room", "rail", "room", "zen"],
    ["tiles", "both", "tiles", "tiles"],
    ["tiles", "list", "zen", "tiles"],
    ["tiles", "rail", "tiles", "zen"],
    ["timeline", "both", "timeline", "timeline"],
    ["timeline", "list", "zen", "timeline"],
    ["timeline", "rail", "timeline", "zen"],
    ["table", "both", "table", "table"],
    ["table", "list", "table", "table"],
    ["table", "rail", "table", "table"],
  ];

  for (const [view, where, expectedRail, expectedList] of cases) {
    const parsed = parseViewSetting({ view, where });
    assert.deepEqual(parsed, { view, where });
    assert.equal(activeViewFor(parsed, "rail"), expectedRail, `${view}/${where} rail`);
    assert.equal(activeViewFor(parsed, "list"), expectedList, `${view}/${where} list`);
  }
});

test("room map block lengths derive from a computer resource fixture and fall back to asks without a fresh reading", () => {
  const resourceFixture = {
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

  const size = homeComputerSize(resourceFixture);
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

  assert.equal(homeComputerSize({ computers: [{ computerId: null, label: "this computer", reading: { status: "unknown", reason: "stale" } }] }), null);
  assert.equal(homeComputerSize(null), null);

  const fallbackCpu = barSegments(runs, "cpu", null);
  assert.equal(fallbackCpu.scaledToCapacity, false);
  assert.equal(fallbackCpu.scale, 11);
  assert.deepEqual(fallbackCpu.segments.map((s) => s.fraction), [1 / 11, 6 / 11, 4 / 11]);
});
