import assert from "node:assert/strict";
import test from "node:test";
import {
  createComputerPacer,
  formatKeptComputer,
  hasPairedComputers,
  homeComputerResources,
  parseComputers,
  parseKeptComputer,
  resolveSelectedComputer,
  sameComputerResources,
  samePairedReading,
} from "../computers.ts";

// Formal verification rules (per-window computer picker with home-only heavy-run queue):
//   1. Bounded check on parseComputers and resolveSelectedComputer: all 0-, 1-, and 2-slot payloads over 25 candidate
//      slot shapes (malformed null slot plus 4 ID shapes including home and blank ID across 6 reading shapes: fresh,
//      partial memoryUsedBytes, invalid bounds, and unknown reasons) and 8 3-slot ID orderings (home first/middle/last,
//      duplicate home, duplicate paired, paired-only without home, and blank ID without home) across all 216
//      reading-state triples, each checked across all 4 window selections. Verifies home always binds strictly to the
//      first valid computerId === null entry's fresh reading (or null when missing/invalid/unknown), never emits a
//      deictic "this computer" home label, selecting a paired computer returns only that paired computer's fresh reading
//      (or null when unknown/invalid, never home's numbers and never zero for a missing reading), and selecting an
//      absent paired computer falls back cleanly to home.
//   2. Bounded check on formatKeptComputer and parseKeptComputer: all 25 valid (id, dataRevision) combinations across
//      5 ID shapes and 5 revision values round-trip cleanly, while all 24 corrupt inputs return null without throwing.
//   3. Bounded check on createComputerPacer: all 1,331 length-3 action sequences across all 11 actions and all 6,561
//      length-4 action sequences across the 9 core actions (7,892 sequences total). Verifies fresh updates never redraw
//      a shown computer before the check interval elapses, switching immediately displays the target computer's latest
//      reading without leaking the previous computer's numbers, and unknown readings or removal clear immediately.

const GB = 2 ** 30;

const HOME_A = { cpu: 12, memoryBytes: 16 * GB, cpuUsed: 6, memoryUsedBytes: 10 * GB };
const HOME_B = { cpu: 12, memoryBytes: 16 * GB, cpuUsed: 9, memoryUsedBytes: 13 * GB };
const PAIRED_A = { resources: { cpu: 8, memoryBytes: 16 * GB, cpuUsed: 2, memoryUsedBytes: 8 * GB }, memoryPressure: "normal" };
const PAIRED_B = { resources: { cpu: 8, memoryBytes: 16 * GB, cpuUsed: 5, memoryUsedBytes: 12 * GB }, memoryPressure: "warning" };

const makeFresh = (res, memoryPressure) => ({
  status: "fresh",
  ageMs: 250,
  ...(res.memoryUsedBytes === null ? {} : { memoryUsedBytes: res.memoryUsedBytes }),
  observation: {
    status: "sampled",
    epoch: "e1",
    sequence: 1,
    sampleMs: 1000,
    cpu: { logicalCpus: res.cpu, idleFraction: res.cpuUsed === null ? Number.NaN : 1 - res.cpuUsed / res.cpu },
    memory: {
      totalBytes: res.memoryBytes,
      ...(memoryPressure ? { memoryPressure } : {}),
    },
  },
});

const READING_SHAPES = [
  { tag: "fresh-home", raw: makeFresh(HOME_A), expected: HOME_A, status: "fresh" },
  { tag: "fresh-paired", raw: makeFresh(PAIRED_A.resources, "warning"), expected: PAIRED_A.resources, status: "fresh" },
  {
    tag: "fresh-no-memused",
    raw: {
      status: "fresh",
      ageMs: 100,
      observation: {
        status: "sampled",
        epoch: "e1",
        sequence: 1,
        sampleMs: 1000,
        cpu: { logicalCpus: 4, idleFraction: 0.5 },
        memory: { totalBytes: 8 * GB },
      },
    },
    expected: { cpu: 4, memoryBytes: 8 * GB, cpuUsed: 2, memoryUsedBytes: null },
    status: "fresh",
  },
  {
    tag: "invalid-zero-cpu",
    raw: {
      status: "fresh",
      ageMs: 100,
      memoryUsedBytes: 1 * GB,
      observation: {
        status: "sampled",
        epoch: "e1",
        sequence: 1,
        sampleMs: 1000,
        cpu: { logicalCpus: 0, idleFraction: 0.5 },
        memory: { totalBytes: 8 * GB },
      },
    },
    expected: null,
    status: "unknown",
  },
  { tag: "unknown-oor", raw: { status: "unknown", reason: "out-of-reach" }, expected: null, status: "unknown" },
  { tag: "unknown-stale", raw: { status: "unknown", reason: "stale" }, expected: null, status: "unknown" },
];

const ID_SHAPES = [null, "mac-a", "mac-b", "   "];
const SELECTIONS = [null, "mac-a", "mac-b", "absent-mac"];

test("bounded check (Rule 1): strict computer isolation, ordering, deduplication, non-deictic home label, and fallback", () => {
  const items = [
    null,
    ...ID_SHAPES.flatMap((computerId) =>
      READING_SHAPES.map((shape) => ({
        item: { computerId, label: computerId === null ? "this computer" : `Label ${computerId}`, reading: shape.raw },
        normId: computerId === null ? null : computerId.trim() || undefined,
        expected: shape.expected,
        status: shape.status,
      })),
    ),
  ];

  // Exhaustively check all 0-, 1-, and 2-slot payloads over the 25 candidate slot shapes, plus 8 3-slot ID orderings
  // (both with home and paired-only without home) across all 6^3 = 216 reading-state triples.
  let checked = 0;

  const verifyPayload = (slotDefs) => {
    const payload = { computers: slotDefs.map((s) => (s === null ? null : s.item)) };
    const parsed = parseComputers(payload);

    // Independent oracle worked out directly from the rule.
    let expectedHome = null;
    const expectedPaired = [];
    const seen = new Set();
    for (const s of slotDefs) {
      if (!s || s.normId === undefined) continue;
      if (s.normId === null) {
        if (expectedHome === null) expectedHome = s;
      } else if (!seen.has(s.normId)) {
        seen.add(s.normId);
        expectedPaired.push(s);
      }
    }
    const expectedOrder = expectedHome ? [expectedHome, ...expectedPaired] : expectedPaired;

    assert.equal(parsed.length, expectedOrder.length);
    for (let i = 0; i < expectedOrder.length; i++) {
      assert.equal(parsed[i].id, expectedOrder[i].normId);
      assert.equal(parsed[i].status, expectedOrder[i].status);
      assert.deepEqual(parsed[i].resources, expectedOrder[i].expected);
      assert.ok(parsed[i].label.length > 0);
      if (parsed[i].id === null) {
        assert.notEqual(parsed[i].label.toLowerCase(), "this computer");
      }
    }
    assert.equal(hasPairedComputers(parsed), expectedPaired.length > 0);
    assert.deepEqual(homeComputerResources(payload), expectedHome ? expectedHome.expected : null);

    for (const pick of SELECTIONS) {
      const resolved = resolveSelectedComputer(parsed, pick);
      assert.deepEqual(resolved.home?.resources ?? null, expectedHome ? expectedHome.expected : null);
      const matchedPaired = pick !== null ? expectedPaired.find((p) => p.normId === pick) : undefined;
      if (matchedPaired) {
        assert.equal(resolved.isPaired, true);
        assert.equal(resolved.effectiveId, matchedPaired.normId);
        assert.deepEqual(resolved.selected?.resources ?? null, matchedPaired.expected);
        if (matchedPaired.expected === null) assert.equal(resolved.selected?.resources, null);
      } else {
        assert.equal(resolved.isPaired, false);
        assert.equal(resolved.effectiveId, null);
        assert.deepEqual(resolved.selected?.resources ?? null, expectedHome ? expectedHome.expected : null);
      }
      checked++;
    }
  };

  verifyPayload([]);
  for (const a of items) {
    verifyPayload([a]);
    for (const b of items) verifyPayload([a, b]);
  }

  // 8 3-slot ID orderings: with home in every position, duplicates, and paired-only / blank-id without home.
  const idPermutations = [
    [null, "mac-a", "mac-b"],
    ["mac-a", null, "mac-b"],
    ["mac-a", "mac-b", null],
    ["mac-a", "mac-a", null],
    [null, null, "mac-a"],
    ["mac-a", "mac-b", "mac-c"],
    ["mac-a", "mac-b", "mac-a"],
    ["mac-a", "   ", "mac-b"],
  ];
  for (const perm of idPermutations) {
    for (const r0 of READING_SHAPES) {
      for (const r1 of READING_SHAPES) {
        for (const r2 of READING_SHAPES) {
          const rs = [r0, r1, r2];
          verifyPayload(perm.map((computerId, idx) => ({
            item: { computerId, label: computerId === null ? "" : `Box ${computerId}`, reading: rs[idx].raw },
            normId: computerId === null ? null : computerId.trim() || undefined,
            expected: rs[idx].expected,
            status: rs[idx].status,
          })));
        }
      }
    }
  }

  const expectedCases = (1 + items.length + items.length ** 2 + idPermutations.length * READING_SHAPES.length ** 3) * SELECTIONS.length;
  assert.equal(checked, expectedCases);
});

test("bounded check (Rule 2): per-window kept selection round-trips valid inputs and rejects corrupt shapes", () => {
  const validIds = [null, "mac-air", "work-2", "node:1/a", "  padded-id  "];
  const validRevs = [undefined, 0, 1, 2, 42];
  let checked = 0;

  for (const id of validIds) {
    for (const rev of validRevs) {
      const saved = formatKeptComputer(id, rev);
      const parsed = parseKeptComputer(saved);
      const expectedId = id === null ? null : id.trim();
      assert.deepEqual(parsed, rev === undefined ? { computerId: expectedId } : { computerId: expectedId, dataRevision: rev });
      checked++;
    }
  }

  const corruptInputs = [
    undefined, null, false, true, 0, 1, -1, Number.NaN, "", "mac-air", [], ["mac-air"], {},
    { computerId: undefined }, { computerId: "" }, { computerId: "   " }, { computerId: 0 }, { computerId: false }, { computerId: {} },
    { computerId: null, dataRevision: -1 },
    { computerId: null, dataRevision: 1.5 },
    { computerId: null, dataRevision: Number.NaN },
    { computerId: null, dataRevision: Number.POSITIVE_INFINITY },
    { computerId: "mac-air", dataRevision: "2" },
    { computerId: "mac-air", dataRevision: null },
  ];
  for (const bad of corruptInputs) {
    assert.equal(parseKeptComputer(bad), null, `corrupt input ${String(bad)} returns null`);
    checked++;
  }
  assert.ok(checked >= 45);
});

const PACER_ACTIONS = [
  "pushHomeA",
  "pushHomeB",
  "pushPairedA",
  "pushPairedB",
  "homeStale",
  "pairedUnknown",
  "pairedRemoved",
  "pickHome",
  "pickPaired",
  "stepShort",
  "stepLong",
];

function buildPayload(homeState, pairedState) {
  const computers = [];
  if (homeState === "A") computers.push({ computerId: null, label: "Workstation", reading: makeFresh(HOME_A) });
  else if (homeState === "B") computers.push({ computerId: null, label: "Workstation", reading: makeFresh(HOME_B) });
  else computers.push({ computerId: null, label: "Workstation", reading: { status: "unknown", reason: "stale" } });

  if (pairedState === "A") computers.push({ computerId: "mac-air", label: "MacBook Air", reading: makeFresh(PAIRED_A.resources, PAIRED_A.memoryPressure) });
  else if (pairedState === "B") computers.push({ computerId: "mac-air", label: "MacBook Air", reading: makeFresh(PAIRED_B.resources, PAIRED_B.memoryPressure) });
  else if (pairedState === "unknown") computers.push({ computerId: "mac-air", label: "MacBook Air", reading: { status: "unknown", reason: "out-of-reach" } });
  return { computers };
}

function expectedHomeOf(state) {
  return state === "A" ? HOME_A : state === "B" ? HOME_B : null;
}
function expectedPairedOf(state) {
  return state === "A" ? PAIRED_A : state === "B" ? PAIRED_B : null;
}

function runPacerSequence(steps) {
  const INTERVAL = 5_000;
  const pacer = createComputerPacer({ intervalMs: INTERVAL, homeSynced: false });
  let now = 100_000;
  let homeState = "A";
  let pairedState = "A";
  let picked = null;
  let homeScreen = null;
  let homeShownAt = null;
  let homeTimerAt = null;
  let pairedScreen = null;
  let pairedShownAt = null;
  let pairedTimerAt = null;

  const applyHome = (effect, label) => {
    if (effect.kind === "none") return false;
    if (effect.kind === "cancel") { homeTimerAt = null; return false; }
    if (effect.kind === "wait") {
      assert.ok(effect.delayMs > 0, `${label}: home wait positive`);
      homeTimerAt = now + effect.delayMs;
      return false;
    }
    homeScreen = effect.value;
    homeShownAt = homeScreen === null ? null : now;
    homeTimerAt = null;
    return true;
  };

  const applyPaired = (effect, label) => {
    if (effect.kind === "none") return false;
    if (effect.kind === "cancel") { pairedTimerAt = null; return false; }
    if (effect.kind === "wait") {
      assert.ok(effect.delayMs > 0, `${label}: paired wait positive`);
      pairedTimerAt = now + effect.delayMs;
      return false;
    }
    pairedScreen = effect.value;
    pairedShownAt = pairedScreen === null ? null : now;
    pairedTimerAt = null;
    return true;
  };

  // Seed initial payload so both computers are present at t = 100_000.
  const init = pacer.receive(buildPayload(homeState, pairedState), now);
  applyHome(init.home, "init");
  applyPaired(init.paired, "init");
  assert.deepEqual(homeScreen, HOME_A);
  assert.equal(pairedScreen, null);

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const label = `step ${i} (${steps.slice(0, i + 1).join(" -> ")})`;
    const prevHome = homeScreen;
    const prevHomeAt = homeShownAt;
    const prevPaired = pairedScreen;
    const prevPairedAt = pairedShownAt;
    const wasPairedActive = picked === "mac-air" && pairedState !== "removed";

    if (step === "pushHomeA" || step === "pushHomeB" || step === "homeStale"
      || step === "pushPairedA" || step === "pushPairedB" || step === "pairedUnknown" || step === "pairedRemoved") {
      if (step === "pushHomeA") homeState = "A";
      else if (step === "pushHomeB") homeState = "B";
      else if (step === "homeStale") homeState = "stale";
      else if (step === "pushPairedA") pairedState = "A";
      else if (step === "pushPairedB") pairedState = "B";
      else if (step === "pairedUnknown") pairedState = "unknown";
      else if (step === "pairedRemoved") pairedState = "removed";

      const out = pacer.receive(buildPayload(homeState, pairedState), now);
      const homeEmitted = applyHome(out.home, label);
      const pairedEmitted = applyPaired(out.paired, label);
      const wantHome = expectedHomeOf(homeState);
      const nowPairedActive = picked === "mac-air" && pairedState !== "removed";
      const wantPaired = nowPairedActive ? expectedPairedOf(pairedState) : null;

      // Home never leaks paired values, clears immediately on stale, and never redraws fresh early.
      if (wantHome === null) {
        assert.equal(homeScreen, null, `${label}: stale home clears immediately`);
      } else if (prevHome !== null && !sameComputerResources(prevHome, wantHome) && now - prevHomeAt < INTERVAL) {
        assert.equal(homeEmitted, false, `${label}: home holds fresh update before interval`);
        assert.deepEqual(homeScreen, prevHome, `${label}: home screen unchanged before interval`);
      }

      // Paired never leaks home values, clears immediately on unknown/removal, and never redraws fresh early.
      if (!nowPairedActive) {
        assert.equal(out.snapshot.isPaired, false, `${label}: fallback to home when paired absent or home selected`);
        assert.equal(pairedScreen, null, `${label}: paired screen cleared when inactive`);
      } else if (wantPaired === null) {
        assert.equal(pairedScreen, null, `${label}: unknown paired clears immediately`);
      } else if (!wasPairedActive) {
        // Paired computer just rejoined while still selected -> shows immediately.
        assert.deepEqual(pairedScreen, wantPaired, `${label}: rejoining paired shows immediately`);
      } else if (prevPaired !== null && !samePairedReading(prevPaired, wantPaired) && now - prevPairedAt < INTERVAL) {
        assert.equal(pairedEmitted, false, `${label}: paired holds fresh update before interval`);
        assert.deepEqual(pairedScreen, prevPaired, `${label}: paired screen unchanged before interval`);
      }
      if (pairedScreen !== null) {
        assert.equal(pairedScreen.resources.cpu, 8, `${label}: paired screen never shows home's 12 CPUs`);
      }
      if (homeScreen !== null) {
        assert.equal(homeScreen.cpu, 12, `${label}: home screen never shows paired's 8 CPUs`);
      }
    } else if (step === "pickHome" || step === "pickPaired") {
      picked = step === "pickPaired" ? "mac-air" : null;
      const out = pacer.select(picked, now);
      applyHome(out.home, label);
      applyPaired(out.paired, label);
      const nowPairedActive = picked === "mac-air" && pairedState !== "removed";
      if (nowPairedActive) {
        assert.equal(out.snapshot.isPaired, true);
        if (!wasPairedActive) {
          assert.deepEqual(pairedScreen, expectedPairedOf(pairedState), `${label}: switching to paired shows latest paired reading immediately`);
        }
      } else {
        assert.equal(out.snapshot.isPaired, false);
        assert.equal(pairedScreen, null, `${label}: switching to home clears paired screen`);
        if (wasPairedActive) {
          assert.deepEqual(homeScreen, expectedHomeOf(homeState), `${label}: returning to home shows latest home reading immediately`);
        }
      }
    } else if (step === "stepShort" || step === "stepLong") {
      now += step === "stepShort" ? 2_000 : 5_000;
      if (homeTimerAt !== null && now >= homeTimerAt) {
        assert.ok(homeShownAt !== null && now - homeShownAt >= INTERVAL, `${label}: home timer never fires early`);
        applyHome(pacer.flushHome(now), label);
        assert.deepEqual(homeScreen, expectedHomeOf(homeState), `${label}: home timer flushes newest home reading`);
      }
      if (pairedTimerAt !== null && now >= pairedTimerAt) {
        assert.ok(pairedShownAt !== null && now - pairedShownAt >= INTERVAL, `${label}: paired timer never fires early`);
        applyPaired(pacer.flushPaired(now), label);
        assert.deepEqual(pairedScreen, expectedPairedOf(pairedState), `${label}: paired timer flushes newest paired reading`);
      }
    }
  }
}

test("bounded check (Rule 3): createComputerPacer holds pacing, switches immediately, and never leaks across computers", () => {
  // Exhaustively explore all length-3 action sequences (11^3 = 1,331) plus every length-4 sequence over the 9 core
  // actions (9^4 = 6,561; 7,892 total) so every interaction of pacing, switches, stale clears, and paired removal runs.
  let sequences = 0;
  for (const a of PACER_ACTIONS) {
    for (const b of PACER_ACTIONS) {
      for (const c of PACER_ACTIONS) {
        runPacerSequence([a, b, c]);
        sequences++;
      }
    }
  }

  const core = ["pushHomeB", "pushPairedB", "homeStale", "pairedUnknown", "pairedRemoved", "pickHome", "pickPaired", "stepShort", "stepLong"];
  for (const a of core) {
    for (const b of core) {
      for (const c of core) {
        for (const d of core) {
          runPacerSequence([a, b, c, d]);
          sequences++;
        }
      }
    }
  }
  assert.equal(sequences, 11 ** 3 + core.length ** 4);
});
