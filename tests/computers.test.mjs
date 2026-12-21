import assert from "node:assert/strict";
import test from "node:test";
import {
  computerDotTone,
  createComputerPacer,
  filterComputers,
  fleetAlertCounts,
  formatKeptComputer,
  hasPairedComputers,
  homeComputerResources,
  homeComputerSize,
  meterTone,
  parseComputers,
  parseKeptComputer,
  resolveSelectedComputer,
  smoothMeter,
  summarizeComputer,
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

// Stated intent (picker redesign): meterTone owns the 75/90% bands shared with smoothMeter,
// summarizeComputer never turns missing memory into 0%, fleetAlertCounts excludes the active computer,
// and filterComputers matches trimmed case-insensitive substrings in order.
test("meterTone, summarizeComputer, computerDotTone, fleetAlertCounts, and filterComputers follow picker rules", () => {
  assert.equal(meterTone(0), "accent");
  assert.equal(meterTone(74.99), "accent");
  assert.equal(meterTone(75), "warn");
  assert.equal(meterTone(89.99), "warn");
  assert.equal(meterTone(90), "danger");
  assert.equal(meterTone(100), "danger");
  assert.equal(meterTone(null), "gap");
  assert.equal(meterTone(Number.NaN), "gap");
  assert.deepEqual(smoothMeter(15, 20), { percent: 75, tone: "warn" });
  assert.deepEqual(smoothMeter(null, 20), { percent: null, tone: "gap" });

  const entries = parseComputers({
    computers: [
      { computerId: null, label: "home-box", reading: freshReading(20, 0.8, 31, 22.9) },
      { computerId: "mac-air", label: "mac-air", reading: freshReading(8, 0.7, 16, 9.2, "normal") },
      { computerId: "mac-studio", label: "mac-studio", reading: freshReading(24, 1 - 14.2 / 24, 64, 54.8, "warning") },
      { computerId: "linux-build-01", label: "linux-build-01", reading: freshReading(16, 1 - 15.4 / 16, 32, 24.6) },
      { computerId: "win-gpu-rig", label: "win-gpu-rig", reading: unknownReading("out-of-reach") },
      { computerId: "no-mem", label: "no-mem", reading: freshReading(8, 0.5, 16, undefined) },
      { computerId: "mbp-m4-max", label: "mbp-m4-max", reading: freshReading(16, 1 - 11.5 / 16, 48, 44.1, "critical") },
      { computerId: "win-test-vm", label: "win-test-vm", reading: unknownReading("stale") },
    ],
  });
  const summaries = entries.map(summarizeComputer);
  assert.equal(summaries[0].cpuPct, 20);
  assert.equal(summaries[0].ramPct, 74);
  assert.equal(summaries[0].cpuTone, "accent");
  assert.equal(summaries[0].ramTone, "accent");
  assert.equal(summaries[0].alert, "none");
  assert.equal(computerDotTone(summaries[0]), "accent");

  assert.equal(summaries[2].ramPct, 86);
  assert.equal(summaries[2].ramTone, "warn");
  assert.equal(summaries[2].alert, "warning");
  assert.equal(computerDotTone(summaries[2]), "warn");

  // High utilization alone colors the dot without incrementing the offline/pressure alert pill.
  assert.equal(summaries[3].cpuPct, 96);
  assert.equal(summaries[3].cpuTone, "danger");
  assert.equal(summaries[3].ramPct, 77);
  assert.equal(summaries[3].ramTone, "warn");
  assert.equal(summaries[3].alert, "none");
  assert.equal(computerDotTone(summaries[3]), "danger");

  assert.equal(summaries[4].cpuPct, null);
  assert.equal(summaries[4].ramPct, null);
  assert.equal(summaries[4].alert, "unknown");
  assert.equal(computerDotTone(summaries[4]), "offline");

  assert.equal(summaries[5].cpuPct, 50);
  assert.equal(summaries[5].ramPct, null);
  assert.equal(summaries[5].ramTone, "gap");

  const homeAlerts = fleetAlertCounts(summaries, null);
  assert.equal(homeAlerts.total, 4);
  assert.equal(homeAlerts.warning, 1);
  assert.equal(homeAlerts.critical, 1);
  assert.equal(homeAlerts.unknown, 2);
  assert.equal(homeAlerts.danger, true);
  assert.equal(
    homeAlerts.title,
    "mac-studio: Memory pressure: warning; win-gpu-rig: Out of reach; mbp-m4-max: Memory pressure: critical; win-test-vm: Readings are stale",
  );

  // Excluding the lone critical machine downgrades the alert pill from danger to warning.
  const criticalExcluded = fleetAlertCounts(summaries, "mbp-m4-max");
  assert.equal(criticalExcluded.total, 3);
  assert.equal(criticalExcluded.critical, 0);
  assert.equal(criticalExcluded.danger, false);

  assert.deepEqual(filterComputers(summaries, "   ").map((c) => c.label), summaries.map((c) => c.label));
  assert.deepEqual(filterComputers(summaries, "  WIN ").map((c) => c.label), ["win-gpu-rig", "win-test-vm"]);
  assert.deepEqual(filterComputers(summaries, "does-not-exist"), []);
});

// Stated intent (picker redesign): the third fleet pace gate holds routine CPU/RAM percentage ticks
// until intervalMs while flushing structural/status transitions and dropdown opens immediately.
test("createComputerPacer fleet gate paces routine ticks and flushes status changes and dropdown opens immediately", () => {
  // Single-computer setups emit no routine fleet updates and schedule no background fleet timer.
  const singlePacer = createComputerPacer({ intervalMs: 5_000, homeSynced: false });
  const s0 = singlePacer.receive({
    computers: [{ computerId: null, label: "home-box", reading: freshReading(12, 0.5, 16, 10) }],
  }, 10_000);
  assert.equal(s0.fleet.kind, "cancel");
  const s1 = singlePacer.receive({
    computers: [{ computerId: null, label: "home-box", reading: freshReading(12, 0.25, 16, 12) }],
  }, 11_000);
  assert.equal(s1.fleet.kind, "cancel");
  assert.equal(singlePacer.flushFleetNow(11_500).kind, "none");

  const pacer = createComputerPacer({ intervalMs: 5_000, homeSynced: false });
  const payload = (homeIdle, pairedIdle, pairedReading, extra = [], pairedLabel = "MacBook Air") => ({
    computers: [
      { computerId: null, label: "home-box", reading: freshReading(12, homeIdle, 16, 10) },
      { computerId: "mac-air", label: pairedLabel, reading: pairedReading ?? freshReading(8, pairedIdle, 16, 8, "normal") },
      ...extra,
    ],
  });

  const t0 = pacer.receive(payload(0.5, 0.75), 10_000);
  assert.equal(t0.fleet.kind, "emit");
  assert.deepEqual(t0.fleet.value.map((c) => c.cpuPct), [50, 25]);

  // Routine CPU update 1 s later is held by the 5 s fleet gate.
  const t1 = pacer.receive(payload(0.25, 0.5), 11_000);
  assert.equal(t1.fleet.kind, "wait");
  assert.equal(t1.fleet.delayMs, 4_000);
  assert.equal("list" in t1.snapshot, false);

  // Early timer wakeup before 5 s keeps waiting instead of redrawing.
  const early = pacer.flushFleet(12_000);
  assert.equal(early.kind, "wait");
  assert.equal(early.delayMs, 3_000);

  // Opening the dropdown flushes buffered percentages immediately and resets the interval window.
  const opened = pacer.flushFleetNow(12_500);
  assert.equal(opened.kind, "emit");
  assert.deepEqual(opened.value.map((c) => c.cpuPct), [75, 50]);

  // Opening again with nothing buffered emits nothing.
  assert.equal(pacer.flushFleetNow(12_600).kind, "none");

  // Another routine update right after flush waits a full 5 s.
  const t2 = pacer.receive(payload(0.1, 0.25), 13_500);
  assert.equal(t2.fleet.kind, "wait");
  assert.equal(t2.fleet.delayMs, 4_000);

  // Shortening the pace to 2 s flushes at 14_500 (2 s after the 12_500 commit).
  const iv = pacer.setInterval(2_000, 14_000);
  assert.equal(iv.fleet.kind, "wait");
  assert.equal(iv.fleet.delayMs, 500);
  const flushed = pacer.flushFleet(14_500);
  assert.equal(flushed.kind, "emit");
  assert.deepEqual(flushed.value.map((c) => c.cpuPct), [90, 75]);

  // Structural/status changes flush immediately even 100 ms after the last emit.
  const added = pacer.receive(payload(0.1, 0.25, undefined, [{ computerId: "studio", label: "Studio", reading: freshReading(24, 0.5, 64, 32) }]), 14_600);
  assert.equal(added.fleet.kind, "emit");
  assert.equal(added.fleet.value.length, 3);

  const relabeled = pacer.receive(payload(0.1, 0.25, undefined, [{ computerId: "studio", label: "Mac Studio", reading: freshReading(24, 0.5, 64, 32) }]), 14_700);
  assert.equal(relabeled.fleet.kind, "emit");
  assert.equal(relabeled.fleet.value[2].label, "Mac Studio");

  const pressure = pacer.receive(payload(0.1, 0.25, freshReading(8, 0.25, 16, 14, "warning"), [{ computerId: "studio", label: "Mac Studio", reading: freshReading(24, 0.5, 64, 32) }]), 14_800);
  assert.equal(pressure.fleet.kind, "emit");
  assert.equal(pressure.fleet.value[1].memoryPressure, "warning");
  assert.equal(pressure.fleet.value[1].alert, "warning");

  const unknown = pacer.receive(payload(0.1, 0.25, unknownReading("out-of-reach"), [{ computerId: "studio", label: "Mac Studio", reading: freshReading(24, 0.5, 64, 32) }]), 14_900);
  assert.equal(unknown.fleet.kind, "emit");
  assert.equal(unknown.fleet.value[1].status, "unknown");
  assert.equal(unknown.fleet.value[1].cpuPct, null);

  const removed = pacer.receive(payload(0.1, 0.25, unknownReading("stale")), 15_000);
  assert.equal(removed.fleet.kind, "emit");
  assert.equal(removed.fleet.value.length, 2);
  assert.equal(removed.fleet.value[1].unknownReason, "stale");
});
