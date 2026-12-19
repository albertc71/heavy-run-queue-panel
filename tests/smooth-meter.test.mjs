import assert from "node:assert/strict";
import test from "node:test";
import { smoothMeter } from "../words.ts";

// The approved Zen plan requires clamped, threshold-coloured readings and a gap for missing values.
test("bounded smooth meter readings follow the approved bounds and colour bands", () => {
  for (let total = 1; total <= 20; total++) {
    for (let used = -20; used <= 40; used++) {
      const percent = Math.min(100, Math.max(0, used / total * 100));
      assert.deepEqual(smoothMeter(used, total), { percent, tone: percent >= 90 ? "danger" : percent >= 75 ? "warn" : "accent" });
    }
  }
  for (const missing of [null, undefined, NaN, Infinity, -Infinity]) {
    assert.deepEqual(smoothMeter(missing, 10), { percent: null, tone: "gap" });
    assert.deepEqual(smoothMeter(1, missing), { percent: null, tone: "gap" });
  }
  for (const total of [0, -1]) assert.deepEqual(smoothMeter(1, total), { percent: null, tone: "gap" });
});
