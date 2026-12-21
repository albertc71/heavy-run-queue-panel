import assert from "node:assert/strict";
import test from "node:test";
import {
  createComputerPacer,
  formatKeptComputer,
  hasPairedComputers,
  homeComputerResources,
  homeComputerSize,
  parseComputers,
  parseKeptComputer,
  resolveSelectedComputer,
  unknownReadingLabel,
} from "../computers.ts";

const GB = 2 ** 30;

const freshReading = (cpu, idleFraction, totalGb, usedGb, memoryPressure) => ({
  status: "fresh",
  ageMs: 300,
  ...(usedGb === undefined ? {} : { memoryUsedBytes: Math.round(usedGb * GB) }),
  observation: {
    status: "sampled",
    epoch: "e1",
    sequence: 1,
    sampleMs: 1000,
    cpu: { logicalCpus: cpu, idleFraction },
    memory: {
      totalBytes: totalGb * GB,
      ...(memoryPressure === undefined ? {} : { memoryPressure }),
    },
  },
});

const unknownReading = (reason) => ({ status: "unknown", reason });

// Stated intent (paired computer picker with home-only queue): parse home + paired computers with home first,
// deduplicated IDs, clean label fallbacks, and strict reading validation.
test("parseComputers puts home first, preserves paired order, deduplicates IDs, and validates readings", () => {
  const payload = {
    computers: [
      { computerId: "mac-air", label: "  MacBook Air  ", reading: freshReading(8, 0.7, 16, 9.2, "warning") },
      { computerId: null, label: "Workstation", reading: freshReading(12, 0.35, 16, 11.4) },
      { computerId: "mac-air", label: "Duplicate ignored", reading: freshReading(4, 0.1, 8, 2) },
      { computerId: null, label: "Duplicate home ignored", reading: freshReading(2, 0.5, 4, 1) },
      { computerId: "studio", label: "   ", reading: unknownReading("out-of-reach") },
      { computerId: "   ", label: "Blank id ignored", reading: freshReading(4, 0.5, 8, 4) },
      null,
    ],
  };

  const parsed = parseComputers(payload);
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed.map((c) => [c.id, c.label, c.status]), [
    [null, "Workstation", "fresh"],
    ["mac-air", "MacBook Air", "fresh"],
    ["studio", "studio", "unknown"],
  ]);
  assert.deepEqual(parsed[0].resources, {
    cpu: 12,
    memoryBytes: 16 * GB,
    cpuUsed: 7.8,
    memoryUsedBytes: Math.round(11.4 * GB),
  });
  assert.deepEqual(parsed[1].resources, {
    cpu: 8,
    memoryBytes: 16 * GB,
    cpuUsed: 2.4,
    memoryUsedBytes: Math.round(9.2 * GB),
  });
  assert.equal(parsed[1].memoryPressure, "warning");
  assert.equal(parsed[2].resources, null);
  assert.equal(parsed[2].unknownReason, "out-of-reach");
  assert.equal(hasPairedComputers(parsed), true);

  assert.deepEqual(homeComputerResources(payload), parsed[0].resources);
  assert.deepEqual(homeComputerSize(payload), { cpu: 12, memoryBytes: 16 * GB });
});

// Stated intent: single-computer setups never enable the picker and normalize blank/deictic home labels to "Home computer".
test("single-computer feed normalizes blank and deictic home labels and reports no paired computers", () => {
  for (const label of ["", "   ", "this computer", "This computer", "This Mac", "This PC"]) {
    const parsed = parseComputers({
      computers: [{ computerId: null, label, reading: freshReading(12, 0.5, 16, undefined) }],
    });
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].id, null);
    assert.equal(parsed[0].label, "Home computer", `normalizes ${JSON.stringify(label)}`);
    assert.equal(parsed[0].resources.memoryUsedBytes, null);
    assert.equal(hasPairedComputers(parsed), false);
  }
});

// Stated intent: selecting an unknown paired computer never substitutes home's numbers; removing it falls back to home.
test("resolveSelectedComputer isolates paired unknown readings and falls back to home when absent", () => {
  const computers = parseComputers({
    computers: [
      { computerId: null, label: "Workstation", reading: freshReading(12, 0.25, 32, 20) },
      { computerId: "mac-air", label: "MacBook Air", reading: unknownReading("out-of-reach") },
    ],
  });

  const onPaired = resolveSelectedComputer(computers, "mac-air");
  assert.equal(onPaired.isPaired, true);
  assert.equal(onPaired.effectiveId, "mac-air");
  assert.equal(onPaired.selected.label, "MacBook Air");
  assert.equal(onPaired.selected.resources, null);
  assert.equal(onPaired.home.resources.cpu, 12);

  const onMissing = resolveSelectedComputer(computers, "removed-mac");
  assert.equal(onMissing.isPaired, false);
  assert.equal(onMissing.effectiveId, null);
  assert.equal(onMissing.selected.id, null);
  assert.equal(onMissing.selected.resources.cpu, 12);
});

// Stated intent: plain-English labels for every Infinitary unknown reading reason.
test("unknownReadingLabel maps every contract reason to plain prose", () => {
  assert.equal(unknownReadingLabel("out-of-reach"), "Out of reach");
  assert.equal(unknownReadingLabel("stale"), "Readings are stale");
  assert.equal(unknownReadingLabel("timeout"), "Timed out");
  assert.equal(unknownReadingLabel("unsupported"), "Readings unsupported");
  assert.equal(unknownReadingLabel("missing"), "No reading yet");
  assert.equal(unknownReadingLabel("invalid"), "Readings unreadable");
  assert.equal(unknownReadingLabel("unavailable"), "Readings unavailable");
  assert.equal(unknownReadingLabel(undefined), "Readings unavailable");
});

// Stated intent: per-window kept selection round-trips valid ids/revisions and rejects corrupt payloads safely.
test("parseKeptComputer and formatKeptComputer round-trip valid values and reject corrupt input", () => {
  assert.deepEqual(parseKeptComputer(formatKeptComputer(null)), { computerId: null });
  assert.deepEqual(parseKeptComputer(formatKeptComputer("mac-air")), { computerId: "mac-air" });
  assert.deepEqual(parseKeptComputer(formatKeptComputer("mac-air", 3)), { computerId: "mac-air", dataRevision: 3 });
  assert.deepEqual(parseKeptComputer({ computerId: "  mac-air  ", dataRevision: 0 }), { computerId: "mac-air", dataRevision: 0 });

  for (const bad of [
    null, undefined, "", "mac-air", 42, [], {},
    { computerId: "" }, { computerId: "   " }, { computerId: 123 },
    { computerId: "mac-air", dataRevision: -1 },
    { computerId: "mac-air", dataRevision: 1.5 },
    { computerId: "mac-air", dataRevision: "1" },
  ]) {
    assert.equal(parseKeptComputer(bad), null, `rejects ${JSON.stringify(bad)}`);
  }
});

// Stated intent: paired computer readings pace independently of home, switch immediately, and clear immediately on unknown.
test("createComputerPacer paces paired updates, switches immediately, and clears immediately when paired goes out of reach", () => {
  const pacer = createComputerPacer({ intervalMs: 5_000, homeSynced: false });
  const both = (homeIdle, pairedReading) => ({
    computers: [
      { computerId: null, label: "Workstation", reading: freshReading(12, homeIdle, 16, 10) },
      { computerId: "mac-air", label: "MacBook Air", reading: pairedReading },
    ],
  });

  const t0 = pacer.receive(both(0.5, freshReading(8, 0.75, 16, 8, "normal")), 10_000);
  assert.equal(t0.home.kind, "emit");
  assert.equal(t0.home.value.cpuUsed, 6);
  assert.equal(t0.paired.kind, "none");
  assert.equal(t0.snapshot.hasPaired, true);

  // Mid-interval switch to paired computer immediately emits its latest fresh reading.
  const sw = pacer.select("mac-air", 11_000);
  assert.equal(sw.paired.kind, "emit");
  assert.equal(sw.paired.value.resources.cpuUsed, 2);
  assert.equal(sw.snapshot.isPaired, true);

  // Incoming paired reading 1 s later is held by the 5 s pace gate.
  const t2 = pacer.receive(both(0.25, freshReading(8, 0.25, 16, 12, "warning")), 12_000);
  assert.equal(t2.paired.kind, "wait");
  assert.equal(t2.paired.delayMs, 4_000);

  // Flushing at 5 s emits the newest paired reading with its memoryPressure.
  const flushed = pacer.flushPaired(16_000);
  assert.equal(flushed.kind, "emit");
  assert.equal(flushed.value.resources.cpuUsed, 6);
  assert.equal(flushed.value.memoryPressure, "warning");

  // Going out-of-reach clears paired reading immediately without waiting 5 s.
  const oos = pacer.receive(both(0.25, unknownReading("out-of-reach")), 17_000);
  assert.equal(oos.paired.kind, "emit");
  assert.equal(oos.paired.value, null);
  assert.equal(oos.snapshot.pairedStatus, "unknown");
  assert.equal(oos.snapshot.pairedUnknownReason, "out-of-reach");

  // Returning to home immediately emits home's latest reading (9 busy CPUs from idle 0.25).
  const back = pacer.select(null, 18_000);
  assert.equal(back.home.kind, "emit");
  assert.equal(back.home.value.cpuUsed, 9);
  assert.equal(back.snapshot.isPaired, false);
});
