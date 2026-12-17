import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_DISPLAY_SETTINGS,
  DEFAULT_SURFACE_DISPLAY,
  RUN_DISPLAY_OPTIONS,
  TOTAL_SCOPE_OPTIONS,
  isDefaultSurfaceDisplay,
  parseDisplaySettings,
  parseSurfaceDisplay,
} from "../words.ts";

function allSurfaceConfigs() {
  const configs = [];
  for (const runDisplay of RUN_DISPLAY_OPTIONS.map((o) => o.id)) {
    for (const totalScope of TOTAL_SCOPE_OPTIONS.map((o) => o.id)) {
      for (const showNowAsk of [true, false]) {
        for (const showWaiting of [true, false]) {
          for (const showEnded of [true, false]) {
            for (const showNames of [true, false]) {
              for (const showGuide of [true, false]) {
                configs.push({
                  runDisplay,
                  totalScope,
                  showNowAsk,
                  showWaiting,
                  showEnded,
                  showNames,
                  showGuide,
                });
              }
            }
          }
        }
      }
    }
  }
  return configs;
}

test("defaults use meters, whole-computer total, and all visibility toggles enabled", () => {
  assert.deepEqual(DEFAULT_SURFACE_DISPLAY, {
    runDisplay: "meters",
    totalScope: "computer",
    showNowAsk: true,
    showWaiting: true,
    showEnded: true,
    showNames: true,
    showGuide: true,
  });
  assert.deepEqual(DEFAULT_DISPLAY_SETTINGS, {
    rail: DEFAULT_SURFACE_DISPLAY,
    list: DEFAULT_SURFACE_DISPLAY,
  });
  assert.equal(isDefaultSurfaceDisplay(DEFAULT_SURFACE_DISPLAY), true);
  assert.equal(isDefaultSurfaceDisplay({ ...DEFAULT_SURFACE_DISPLAY, showNowAsk: false }), false);
});

// Bounded check over every valid (rail, list) DisplaySettings pair (288 x 288 = 82,944 pairs).
test("bounded check: every pair of rail and full-list display settings round-trips independently", () => {
  const all = allSurfaceConfigs();
  assert.equal(all.length, 288);
  let checked = 0;
  for (const rail of all) {
    for (const list of all) {
      checked++;
      const encoded = JSON.parse(JSON.stringify({ rail, list }));
      const decoded = parseDisplaySettings(encoded);
      assert.deepEqual(decoded.rail, rail);
      assert.deepEqual(decoded.list, list);
    }
  }
  assert.equal(checked, 82_944);
});

test("invalid or partial display settings fall back per field to defaults", () => {
  for (const corrupt of [undefined, null, "", 42, [], { rail: "meters", list: null }]) {
    assert.deepEqual(parseDisplaySettings(corrupt), DEFAULT_DISPLAY_SETTINGS);
  }
  assert.deepEqual(
    parseSurfaceDisplay({
      runDisplay: "sparklines",
      totalScope: "running",
      showNowAsk: false,
      showWaiting: "yes",
      showEnded: 0,
      showNames: false,
      showGuide: null,
    }),
    {
      runDisplay: "meters",
      totalScope: "running",
      showNowAsk: false,
      showWaiting: true,
      showEnded: true,
      showNames: false,
      showGuide: true,
    },
  );
});
