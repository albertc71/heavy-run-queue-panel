import assert from "node:assert/strict";
import test from "node:test";
import {
  SCAN_DEADLINE_MS,
  TREND_SAMPLES,
  TREND_WINDOW_MS,
  createPaceGate,
  minSampleGapMs,
  paceToMs,
  parseLiveUsage,
  sampleGapMs,
  trendWindowMs,
  usageFreshMs,
} from "../line.ts";
import { createUsageSampler, trimTrendHistory } from "../proc-usage.ts";
import { buildTrendShapes } from "../words.ts";

// Formal verification rules (check-interval refresh):
//   1. Bounded check on createPaceGate: once a fresh computer resource reading is shown, incoming fresh readings never
//      redraw the surface before the chosen check interval has elapsed (or the interval is shortened past elapsed time,
//      or a synced check tick runs), and when the interval elapses the newest reading is shown; an unavailable reading
//      clears at once and the first fresh reading after none shows at once.
//   2. Property test on pace-derived timing bounds: for every positive check interval in seconds,
//      0 <= minSampleGapMs < intervalMs < sampleGapMs < usageFreshMs and trendWindowMs >= max(20_000, 10 * intervalMs),
//      so consecutive on-pace samples keep valid CPU and connected trends, missed samples withhold CPU and break
//      trends, and the server never forgets state before the next scheduled sample.

const A = { cpu: 12, memoryBytes: 16, cpuUsed: 4, memoryUsedBytes: 8 };
const B = { cpu: 12, memoryBytes: 16, cpuUsed: 7, memoryUsedBytes: 11 };
const same = (x, y) =>
  x.cpu === y.cpu && x.memoryBytes === y.memoryBytes && x.cpuUsed === y.cpuUsed && x.memoryUsedBytes === y.memoryUsedBytes;

function runSequence(steps, initialInterval = 5_000) {
  const gate = createPaceGate({ intervalMs: initialInterval, same, synced: false });
  // Independent oracle built directly from Rule 1, separate from createPaceGate.
  let interval = initialInterval;
  let synced = false;
  let shown = null;
  let shownAt = null;
  let pending = null;
  let hasPending = false;
  let timerDueAt = null;
  let now = 100_000;
  const stats = { blocked: 0, timerFlushes: 0, syncedFlushes: 0, staleClears: 0, recoveries: 0, bounceBacks: 0, shortenedEmits: 0, lengthenedWaits: 0 };

  const applyEffect = (effect, expected, label) => {
    assert.deepEqual(effect, expected, label);
    if (effect.kind === "cancel" || effect.kind === "emit") timerDueAt = null;
    else if (effect.kind === "wait") timerDueAt = now + effect.delayMs;
  };

  const oracleSchedule = () => {
    if (!hasPending || pending === null || synced) return { kind: "cancel" };
    const elapsed = shownAt === null ? interval : now - shownAt;
    if (elapsed < 0 || elapsed >= interval) {
      shown = pending;
      shownAt = now;
      hasPending = false;
      pending = null;
      return { kind: "emit", value: shown };
    }
    stats.blocked++;
    return { kind: "wait", delayMs: Math.max(1, interval - elapsed) };
  };

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const label = `step ${i} (${steps.slice(0, i + 1).join(" -> ")})`;
    if (step === "recvA" || step === "recvB") {
      const value = step === "recvA" ? A : B;
      let expected;
      if (shown === null) {
        shown = value;
        shownAt = now;
        hasPending = false;
        pending = null;
        stats.recoveries++;
        expected = { kind: "emit", value };
      } else if (same(shown, value)) {
        if (hasPending) stats.bounceBacks++;
        hasPending = false;
        pending = null;
        expected = { kind: "cancel" };
      } else {
        hasPending = true;
        pending = value;
        expected = oracleSchedule();
      }
      applyEffect(gate.receive(value, now), expected, label);
    } else if (step === "stale") {
      hasPending = false;
      pending = null;
      let expected;
      if (shown === null) {
        expected = { kind: "cancel" };
      } else {
        shown = null;
        shownAt = null;
        stats.staleClears++;
        expected = { kind: "emit", value: null };
      }
      applyEffect(gate.receive(null, now), expected, label);
    } else if (step === "stepShort" || step === "stepLong") {
      now += step === "stepShort" ? 2_000 : 5_000;
      if (timerDueAt !== null && now >= timerDueAt) {
        assert.equal(synced, false, `${label}: timer never runs while synced`);
        assert.ok(shownAt !== null && now - shownAt >= interval, `${label}: timer never fires early`);
        const expected = hasPending && pending !== null && (shown === null || !same(shown, pending))
          ? (() => {
            shown = pending;
            shownAt = now;
            hasPending = false;
            pending = null;
            stats.timerFlushes++;
            return { kind: "emit", value: shown };
          })()
          : (() => {
            if (shown !== null) shownAt = now;
            hasPending = false;
            pending = null;
            return { kind: "none" };
          })();
        applyEffect(gate.flush(now), expected, label);
      }
    } else if (step === "flush") {
      let expected;
      if (shown !== null) shownAt = now;
      if (!hasPending || pending === null || (shown !== null && same(shown, pending))) {
        hasPending = false;
        pending = null;
        expected = { kind: "none" };
      } else {
        shown = pending;
        shownAt = now;
        hasPending = false;
        pending = null;
        stats.syncedFlushes++;
        expected = { kind: "emit", value: shown };
      }
      applyEffect(gate.flush(now), expected, label);
    } else if (step === "toggleSync") {
      synced = !synced;
      const expected = oracleSchedule();
      applyEffect(gate.setSynced(synced, now), expected, label);
    } else if (step === "paceShort" || step === "paceLong") {
      const nextMs = step === "paceShort" ? 2_000 : 10_000;
      const wasPending = hasPending && !synced;
      interval = nextMs;
      const expected = oracleSchedule();
      if (wasPending && expected.kind === "emit") stats.shortenedEmits++;
      if (wasPending && expected.kind === "wait" && nextMs === 10_000) stats.lengthenedWaits++;
      applyEffect(gate.setInterval(nextMs, now), expected, label);
    }
    assert.deepEqual(gate.shown(), shown, `${label}: shown state`);
  }
  return stats;
}

test("bounded check: createPaceGate never emits early across every 5-step order of receives, advances, flushes, stale clears and sync toggles", () => {
  const actions = ["recvA", "recvB", "stale", "stepShort", "stepLong", "flush", "toggleSync"];
  const length = 5;
  const total = actions.length ** length;
  const totals = { blocked: 0, timerFlushes: 0, syncedFlushes: 0, staleClears: 0, recoveries: 0, bounceBacks: 0 };
  for (let n = 0; n < total; n++) {
    const seq = Array.from({ length }, (_, i) => actions[Math.floor(n / actions.length ** i) % actions.length]);
    const stats = runSequence(seq);
    for (const key of Object.keys(totals)) totals[key] += stats[key];
  }
  assert.equal(total, 16_807);
  assert.ok(totals.blocked > 1000 && totals.timerFlushes > 100 && totals.syncedFlushes > 100, `exercised pacing: ${JSON.stringify(totals)}`);
  assert.ok(totals.staleClears > 1000 && totals.recoveries > 1000 && totals.bounceBacks > 50, `exercised edge states: ${JSON.stringify(totals)}`);
});

test("bounded check: createPaceGate handles live pace changes across every 5-step order", () => {
  const actions = ["recvA", "recvB", "stale", "stepShort", "stepLong", "paceShort", "paceLong", "toggleSync"];
  const length = 5;
  const total = actions.length ** length;
  let shortenedEmits = 0;
  let lengthenedWaits = 0;
  for (let n = 0; n < total; n++) {
    const seq = Array.from({ length }, (_, i) => actions[Math.floor(n / actions.length ** i) % actions.length]);
    const stats = runSequence(seq);
    shortenedEmits += stats.shortenedEmits;
    lengthenedWaits += stats.lengthenedWaits;
  }
  assert.equal(total, 32_768);
  assert.ok(shortenedEmits > 50 && lengthenedWaits > 200, `exercised live pace changes: shortened=${shortenedEmits}, lengthened=${lengthenedWaits}`);
});

const CASES = Number(process.env.PACE_CASES ?? 4_000);
const SEED = 20261218;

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

test("property check: pace-derived timing bounds preserve ordering, freshness, trend continuity and sampler cadence across positive intervals", async () => {
  const random = mulberry32(SEED);
  const edges = [Number.MIN_VALUE, 0.0001, 0.001, 0.05, 0.5, 1, 2, 5, 10, 15, 30, 60, 300, 3600, 2_147_484, Number.MAX_VALUE];
  let finiteChecked = 0;
  let infiniteChecked = 0;

  for (let i = 0; i < CASES; i++) {
    const seconds = i < edges.length
      ? edges[i]
      : 10 ** (-3 + random() * 9); // 1 ms to 10^6 s
    const ms = paceToMs(seconds);
    assert.ok(ms >= 1, `case ${i} (${seconds}s): paceToMs >= 1`);
    const reuse = minSampleGapMs(ms);
    const gap = sampleGapMs(ms);
    const fresh = usageFreshMs(ms);
    const window = trendWindowMs(ms);

    if (Number.isFinite(ms)) {
      finiteChecked++;
      assert.ok(reuse >= 0 && reuse < ms, `case ${i} (${ms}ms): 0 <= reuse(${reuse}) < interval(${ms})`);
      assert.equal(gap, ms + SCAN_DEADLINE_MS, `case ${i}: sampleGapMs`);
      assert.equal(fresh, 2 * ms + SCAN_DEADLINE_MS, `case ${i}: usageFreshMs`);
      assert.ok(ms < gap && gap < fresh, `case ${i}: interval(${ms}) < gap(${gap}) < fresh(${fresh})`);
      assert.ok(window >= TREND_WINDOW_MS && window >= TREND_SAMPLES * ms, `case ${i}: trendWindow(${window})`);

      // parseLiveUsage enforces exact freshness and windowMs boundaries for this interval.
      const now = 10_000_000_000_000;
      const at = now - fresh;
      const validReply = {
        at,
        supported: true,
        runs: {
          ok: { cpu: 1.5, windowMs: gap, memoryBytes: 1024, at },
          over: { cpu: 1.5, windowMs: gap + 1, memoryBytes: 1024, at },
        },
        history: {},
      };
      const parsed = parseLiveUsage(validReply, now, ms);
      assert.ok(parsed, `case ${i}: fresh at exact boundary`);
      assert.deepEqual(Object.keys(parsed.runs), ["ok"], `case ${i}: accepts gap, rejects gap+1`);
      if (fresh < Number.MAX_SAFE_INTEGER) {
        assert.equal(parseLiveUsage({ ...validReply, at: now - fresh - 1 }, now, ms), null, `case ${i}: drops past fresh`);
      }
      assert.equal(parseLiveUsage({ ...validReply, at: now + 1 }, now, ms), null, `case ${i}: drops future`);
    } else {
      infiniteChecked++;
      assert.equal(ms, Number.POSITIVE_INFINITY);
      assert.equal(gap, Number.POSITIVE_INFINITY);
      assert.equal(fresh, Number.POSITIVE_INFINITY);
      assert.equal(window, Number.POSITIVE_INFINITY);
    }
  }
  assert.ok(finiteChecked >= CASES - 5 && infiniteChecked >= 1);

  // Exercise the real sampler and trend builder across realistic check intervals from 0.5 s to 60 s.
  for (const seconds of [0.5, 1, 2, 5, 10, 15, 30, 60]) {
    const ms = paceToMs(seconds);
    const holds = [{ id: "h1", pid: 100, started: "linux:10" }];
    let clock = 1_000_000;
    let scans = 0;
    const sampler = createUsageSampler({
      platform: () => "linux",
      now: () => clock,
      intervalMs: ms,
      readHolds: async () => holds,
      readProcPass: async () => {
        scans++;
        return {
          began: clock,
          bootAt: clock,
          rows: [{ pid: 100, group: 100, started: "linux:10", seenAt: clock, cpuMs: (clock - 1_000_000) * 0.5, residentBytes: 2 ** 30 }],
        };
      },
    });
    const first = await sampler.sample();
    assert.equal(scans, 1);
    assert.equal(first.runs.h1.cpu, null);

    // A second surface asking just inside minSampleGapMs shares the scan.
    const reuse = minSampleGapMs(ms);
    if (reuse > 0) {
      clock += reuse - 1;
      const shared = await sampler.sample();
      assert.equal(scans, 1, `${seconds}s: shared scan inside reuse gap`);
      assert.equal(shared.at, first.at);
      clock -= reuse - 1;
    }

    // On-pace poll produces valid CPU = 0.5 and connected trend.
    clock += ms;
    const onPace = await sampler.sample();
    assert.equal(scans, 2, `${seconds}s: on-pace poll scans fresh`);
    assert.equal(onPace.runs.h1.cpu, 0.5, `${seconds}s: on-pace CPU`);
    assert.equal(onPace.runs.h1.windowMs, ms, `${seconds}s: on-pace windowMs`);

    // A poll slowed by 1 s (within SCAN_DEADLINE_MS) still computes valid CPU and joins the trend.
    clock += ms + 1_000;
    const slow = await sampler.sample();
    assert.equal(slow.runs.h1.cpu, 0.5, `${seconds}s: slow on-pace CPU`);
    const kept = trimTrendHistory(slow.history.h1, slow.at, trendWindowMs(ms));
    const { path } = buildTrendShapes(kept, "cpu", 2, slow.at, ms);
    assert.equal((path.match(/L/g) ?? []).length, 1, `${seconds}s: consecutive CPU points join`);

    // A missed poll (past sampleGapMs) withholds CPU and breaks the trend.
    clock += sampleGapMs(ms) + 1;
    const missed = await sampler.sample();
    assert.equal(missed.runs.h1.cpu, null, `${seconds}s: missed sample withholds CPU`);
  }
});
