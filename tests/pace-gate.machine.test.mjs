import assert from "node:assert/strict";
import test from "node:test";
import {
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
//      redraw the surface before the chosen check interval has elapsed (unless the interval is shortened past elapsed
//      time, or a synced check tick runs while synced), even if a standalone timer wakes up early; when the interval
//      elapses in standalone mode (or a synced tick runs while synced), the newest reading is shown; an unavailable
//      reading clears at once and the first fresh reading after none shows at once.
//   2. Property test on pace-derived timing bounds: for every positive check interval whose millisecond value fits in
//      safe integer arithmetic (up to ~285,000 years), 0 <= minSampleGapMs < intervalMs < sampleGapMs < usageFreshMs
//      and trendWindowMs >= max(20_000, 10 * intervalMs), so consecutive on-pace samples keep valid CPU and connected
//      trends, missed samples withhold CPU and break trends, and the server never forgets state before the next poll.

const A = { cpu: 12, memoryBytes: 16, cpuUsed: 4, memoryUsedBytes: 8 };
const B = { cpu: 12, memoryBytes: 16, cpuUsed: 7, memoryUsedBytes: 11 };
const same = (x, y) =>
  x.cpu === y.cpu && x.memoryBytes === y.memoryBytes && x.cpuUsed === y.cpuUsed && x.memoryUsedBytes === y.memoryUsedBytes;

/**
 * Drives createPaceGate as a black box with a simulated screen and host timer, asserting only Rule 1's observable
 * user-facing invariants (never duplicating the gate's internal scheduling or exact effect tags).
 */
function runBlackBox(steps, initialInterval = 5_000, initialSynced = false) {
  const gate = createPaceGate({ intervalMs: initialInterval, same, synced: initialSynced });
  let interval = initialInterval;
  let synced = initialSynced;
  let screen = null;
  let windowStart = null;
  let latest = null;
  let timerDueAt = null;
  let now = 100_000;
  const stats = {
    blocked: 0,
    timerFlushes: 0,
    syncedFlushes: 0,
    earlyStandaloneFlushesBlocked: 0,
    staleClears: 0,
    recoveries: 0,
    bounceBacks: 0,
    shortenedEmits: 0,
    lengthenedWaits: 0,
  };

  const apply = (effect, label) => {
    let emitted = false;
    if (effect.kind === "emit") {
      screen = effect.value;
      windowStart = screen === null ? null : now;
      timerDueAt = null;
      emitted = true;
    } else if (effect.kind === "wait") {
      assert.ok(Number.isFinite(effect.delayMs) && effect.delayMs > 0, `${label}: wait delay is positive`);
      timerDueAt = now + effect.delayMs;
    } else if (effect.kind === "cancel") {
      timerDueAt = null;
    }
    return emitted;
  };

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const label = `step ${i} (${steps.slice(0, i + 1).join(" -> ")})`;
    const prevScreen = screen;
    const prevWindowStart = windowStart;

    if (step === "recvA" || step === "recvB") {
      const value = step === "recvA" ? A : B;
      const hadPendingDiff = prevScreen !== null && latest !== null && !same(prevScreen, latest);
      latest = value;
      const emitted = apply(gate.receive(value, now), label);

      if (prevScreen === null) {
        assert.equal(emitted, true, `${label}: first fresh reading after none shows at once`);
        assert.deepEqual(screen, value, `${label}: screen shows first fresh reading`);
        stats.recoveries++;
      } else if (same(prevScreen, value)) {
        assert.equal(emitted, false, `${label}: duplicate reading never redraws`);
        assert.equal(timerDueAt, null, `${label}: bounce-back cancels wait timer`);
        if (hadPendingDiff) stats.bounceBacks++;
      } else if (synced) {
        assert.equal(emitted, false, `${label}: receive never redraws while synced`);
        assert.deepEqual(screen, prevScreen, `${label}: screen holds while synced`);
        stats.blocked++;
      } else if (now - prevWindowStart < interval) {
        assert.equal(emitted, false, `${label}: receive never redraws before interval elapsed`);
        assert.deepEqual(screen, prevScreen, `${label}: screen holds before interval`);
        assert.ok(timerDueAt !== null && timerDueAt >= prevWindowStart + interval, `${label}: timer waits until interval boundary`);
        stats.blocked++;
      } else {
        assert.equal(emitted, true, `${label}: overdue receive redraws at once`);
        assert.deepEqual(screen, value, `${label}: screen shows overdue reading`);
      }
    } else if (step === "stale") {
      latest = null;
      const emitted = apply(gate.receive(null, now), label);
      assert.equal(screen, null, `${label}: unavailable reading clears screen at once`);
      assert.equal(timerDueAt, null, `${label}: unavailable reading clears wait timer`);
      assert.equal(emitted, prevScreen !== null, `${label}: stale emits only when clearing a shown value`);
      if (prevScreen !== null) stats.staleClears++;
    } else if (step === "stepShort" || step === "stepLong") {
      now += step === "stepShort" ? 2_000 : 5_000;
      if (timerDueAt !== null && now >= timerDueAt) {
        assert.equal(synced, false, `${label}: standalone timer never fires while synced`);
        assert.ok(windowStart !== null && now - windowStart >= interval, `${label}: standalone timer never fires early`);
        const emitted = apply(gate.flush(now), label);
        assert.deepEqual(screen, latest, `${label}: timer flush displays newest reading`);
        if (emitted) stats.timerFlushes++;
      }
      if (!synced && latest !== null && windowStart !== null && now - windowStart >= interval) {
        assert.deepEqual(screen, latest, `${label}: no buffered reading remains stuck past the interval`);
      }
    } else if (step === "flush") {
      if (synced) {
        const emitted = apply(gate.flush(now), label);
        if (screen !== null) windowStart = now;
        assert.deepEqual(screen, latest, `${label}: synced check tick displays newest reading`);
        if (emitted) stats.syncedFlushes++;
        if (prevScreen !== null && latest !== null && same(prevScreen, latest)) {
          assert.equal(emitted, false, `${label}: synced tick with unchanged reading causes no redraw`);
        }
      } else {
        const early = prevWindowStart !== null && now - prevWindowStart < interval;
        const emitted = apply(gate.flush(now), label);
        if (early) {
          assert.equal(emitted, false, `${label}: early standalone flush never redraws before interval elapsed`);
          assert.deepEqual(screen, prevScreen, `${label}: screen holds on early standalone flush`);
          if (prevScreen !== null && latest !== null && !same(prevScreen, latest)) {
            assert.ok(timerDueAt !== null && timerDueAt >= prevWindowStart + interval, `${label}: early standalone flush re-arms remaining wait`);
            stats.earlyStandaloneFlushesBlocked++;
          }
        } else {
          if (screen !== null) windowStart = now;
          assert.deepEqual(screen, latest, `${label}: due standalone flush displays newest reading`);
          if (emitted) stats.timerFlushes++;
        }
      }
    } else if (step === "toggleSync") {
      synced = !synced;
      const emitted = apply(gate.setSynced(synced, now), label);
      if (synced) {
        assert.equal(emitted, false, `${label}: entering synced mode never redraws`);
        assert.equal(timerDueAt, null, `${label}: entering synced mode cancels standalone timer`);
      } else if (prevScreen !== null && latest !== null && !same(prevScreen, latest)) {
        if (now - prevWindowStart >= interval) {
          assert.equal(emitted, true, `${label}: leaving synced mode flushes overdue reading`);
          assert.deepEqual(screen, latest, `${label}: overdue reading shown on unsync`);
        } else {
          assert.equal(emitted, false, `${label}: leaving synced mode holds before interval`);
          assert.ok(timerDueAt !== null && timerDueAt >= prevWindowStart + interval, `${label}: unsync schedules remaining interval`);
        }
      }
    } else if (step === "paceShort" || step === "paceLong") {
      const nextMs = step === "paceShort" ? 2_000 : 10_000;
      interval = nextMs;
      const emitted = apply(gate.setInterval(nextMs, now), label);
      if (synced) {
        assert.equal(emitted, false, `${label}: pace change never redraws while synced`);
        assert.equal(timerDueAt, null, `${label}: pace change arms no standalone timer while synced`);
      } else if (prevScreen !== null && latest !== null && !same(prevScreen, latest)) {
        if (now - prevWindowStart >= nextMs) {
          assert.equal(emitted, true, `${label}: shortening pace past elapsed flushes at once`);
          assert.deepEqual(screen, latest, `${label}: shortened pace shows latest reading`);
          stats.shortenedEmits++;
        } else {
          assert.equal(emitted, false, `${label}: pace change within new interval keeps screen steady`);
          assert.ok(timerDueAt !== null && timerDueAt >= prevWindowStart + nextMs, `${label}: timer respects new interval`);
          if (nextMs === 10_000) stats.lengthenedWaits++;
        }
      }
    }

    if (synced) assert.equal(timerDueAt, null, `${label}: no standalone timer armed while synced`);
    assert.deepEqual(gate.shown(), screen, `${label}: gate.shown matches visible screen`);
  }

  // Liveness check: if a newer reading is buffered in standalone mode, advancing to the interval boundary delivers it.
  if (!synced && screen !== null && latest !== null && !same(screen, latest)) {
    assert.ok(timerDueAt !== null, `final drain (${steps.join(" -> ")}): buffered value must have a timer`);
    now = timerDueAt;
    assert.ok(now - windowStart >= interval, `final drain (${steps.join(" -> ")}): timer waits full interval`);
    apply(gate.flush(now), `final drain (${steps.join(" -> ")})`);
    assert.deepEqual(screen, latest, `final drain (${steps.join(" -> ")}): newest reading delivered at boundary`);
  }

  return stats;
}

test("bounded check: createPaceGate upholds Rule 1 across every 5-step order of receives, stale clears, advances, flushes, sync toggles and live pace changes", () => {
  const actions = ["recvA", "recvB", "stale", "stepShort", "stepLong", "flush", "paceShort", "paceLong", "toggleSync"];
  const length = 5;
  const total = actions.length ** length;
  const totals = {
    blocked: 0,
    timerFlushes: 0,
    syncedFlushes: 0,
    earlyStandaloneFlushesBlocked: 0,
    staleClears: 0,
    recoveries: 0,
    bounceBacks: 0,
    shortenedEmits: 0,
    lengthenedWaits: 0,
  };
  for (const initialSynced of [false, true]) {
    for (let n = 0; n < total; n++) {
      const seq = Array.from({ length }, (_, i) => actions[Math.floor(n / actions.length ** i) % actions.length]);
      const stats = runBlackBox(seq, 5_000, initialSynced);
      for (const key of Object.keys(totals)) totals[key] += stats[key];
    }
  }
  assert.equal(total * 2, 118_098);
  assert.ok(totals.blocked > 10_000 && totals.timerFlushes > 200 && totals.syncedFlushes > 500 && totals.earlyStandaloneFlushesBlocked > 500, `exercised pacing: ${JSON.stringify(totals)}`);
  assert.ok(totals.staleClears > 5000 && totals.recoveries > 5000 && totals.bounceBacks > 200, `exercised edge states: ${JSON.stringify(totals)}`);
  assert.ok(totals.shortenedEmits > 50 && totals.lengthenedWaits > 200, `exercised live pace changes: ${JSON.stringify(totals)}`);
});

const CASES = Number(process.env.PACE_CASES ?? 4_000);
const SEED = 20261218;
// Largest check interval in seconds whose millisecond value still separates intervalMs < sampleGapMs < usageFreshMs in IEEE-754.
const MAX_EXACT_SECONDS = Math.floor((Number.MAX_SAFE_INTEGER - 2_000) / 2_000);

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
  const edges = [
    Number.MIN_VALUE, 0.0001, 0.001, 0.05, 0.5, 1, 2, 5, 10, 15, 30, 60, 300, 3600, 2_147_484,
    MAX_EXACT_SECONDS, Number.MAX_VALUE,
  ];
  let exactChecked = 0;
  let overflowChecked = 0;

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

    if (seconds <= MAX_EXACT_SECONDS) {
      exactChecked++;
      assert.ok(reuse >= 0 && reuse < ms, `case ${i} (${ms}ms): 0 <= reuse(${reuse}) < interval(${ms})`);
      assert.ok(ms < gap && gap < fresh, `case ${i} (${ms}ms): interval(${ms}) < gap(${gap}) < fresh(${fresh})`);
      assert.ok(window >= 20_000 && window >= 10 * ms, `case ${i}: trendWindow(${window}) >= max(20s, 10*interval)`);

      // Real parseLiveUsage behavior at exact freshness and CPU window boundaries for this interval.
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
      overflowChecked++;
      assert.equal(ms, Number.POSITIVE_INFINITY);
      assert.equal(gap, Number.POSITIVE_INFINITY);
      assert.equal(fresh, Number.POSITIVE_INFINITY);
      assert.equal(window, Number.POSITIVE_INFINITY);
    }
  }
  assert.ok(exactChecked >= CASES - 5 && overflowChecked >= 1);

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

    // A poll slowed by 1 s still computes valid CPU and joins the trend.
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
