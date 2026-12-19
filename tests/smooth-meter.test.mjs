import assert from "node:assert/strict";
import test from "node:test";
import { smoothMeter } from "../words.ts";

// The approved Zen plan sets these colour boundaries and clamps readings to the meter track.
test("smooth meters use the approved boundary colours and clamp values", () => {
  for (const [used, total, percent, tone] of [
    [0, 100, 0, "accent"], [74, 100, 74, "accent"], [75, 100, 75, "warn"],
    [89, 100, 89, "warn"], [90, 100, 90, "danger"], [100, 100, 100, "danger"],
    [1, 8, 12.5, "accent"], [-1, 10, 0, "accent"], [15, 10, 100, "danger"],
  ]) assert.deepEqual(smoothMeter(used, total), { percent, tone });
});

test("bounded meter readings remain within the track and use the approved bands", () => {
  for (let total = 1; total <= 20; total++) {
    for (let used = -20; used <= 40; used++) {
      const result = smoothMeter(used, total);
      assert.ok(result.percent >= 0 && result.percent <= 100);
      if (used <= 0) assert.equal(result.percent, 0);
      else if (used >= total) assert.equal(result.percent, 100);
      else assert.ok(Math.abs(result.percent * total - used * 100) < 1e-10);
      const tone = used * 100 >= total * 90 ? "danger" : used * 100 >= total * 75 ? "warn" : "accent";
      assert.equal(result.tone, tone);
    }
  }
  for (const missing of [null, undefined, NaN, Infinity, -Infinity]) {
    assert.deepEqual(smoothMeter(missing, 10), { percent: null, tone: "gap" });
    assert.deepEqual(smoothMeter(1, missing), { percent: null, tone: "gap" });
  }
  for (const total of [0, -1]) assert.deepEqual(smoothMeter(1, total), { percent: null, tone: "gap" });
});
