import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_DISPLAY_SETTINGS,
  DEFAULT_SURFACE_DISPLAY,
  DISPLAY_KEYS,
  RUN_DISPLAY_OPTIONS,
  TOTAL_SCOPE_OPTIONS,
  copySurfaceDisplay,
  isDefaultSurfaceDisplay,
  loadDisplaySettings,
  parseSurfaceDisplay,
  saveSurfaceDisplay,
} from "../words.ts";

// Asked for: the rail and the full list each choose their own display style, total, Now / ask table and
// what else they show, with meters and the whole-computer total as defaults.

function allSurfaceConfigs() {
  const configs = [];
  for (const runDisplay of RUN_DISPLAY_OPTIONS.map((o) => o.id)) {
    for (const totalScope of TOTAL_SCOPE_OPTIONS.map((o) => o.id)) {
      for (const showNowAsk of [true, false]) {
        for (const showWaiting of [true, false]) {
          for (const showEnded of [true, false]) {
            for (const showFinished of [true, false]) {
              for (const showNames of [true, false]) {
                for (const showGuide of [true, false]) {
                  configs.push({ runDisplay, totalScope, showNowAsk, showWaiting, showEnded, showFinished, showNames, showGuide });
                }
              }
            }
          }
        }
      }
    }
  }
  return configs;
}

/**
 * The app's store answers each call later, as the panel API does across frames: reads and writes resolve on a
 * later turn, and a write's notification arrives after its promise resolves. Values go through JSON as saved.
 */
function lateStore() {
  const saved = new Map();
  const listeners = new Set();
  const later = () => new Promise((resolve) => setImmediate(resolve));
  return {
    saved,
    async get(key) {
      await later();
      return saved.has(key) ? JSON.parse(saved.get(key)) : undefined;
    },
    async set(key, value) {
      await later();
      saved.set(key, JSON.stringify(value));
      setImmediate(() => listeners.forEach((notify) => notify(key)));
    },
    subscribe(notify) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
  };
}

// Showing finished runs is optional and off by default (the captain's words); every other toggle stays on.
test("defaults use meters, whole-computer total, and every visibility toggle on except finished runs", async () => {
  assert.deepEqual(DEFAULT_SURFACE_DISPLAY, {
    runDisplay: "meters",
    totalScope: "computer",
    showNowAsk: true,
    showWaiting: true,
    showEnded: true,
    showFinished: false,
    showNames: true,
    showGuide: true,
  });
  assert.deepEqual(await loadDisplaySettings(lateStore()), { rail: DEFAULT_SURFACE_DISPLAY, list: DEFAULT_SURFACE_DISPLAY });
  assert.equal(isDefaultSurfaceDisplay(DEFAULT_SURFACE_DISPLAY), true);
  assert.equal(isDefaultSurfaceDisplay({ ...DEFAULT_SURFACE_DISPLAY, showNowAsk: false }), false);
  assert.equal(isDefaultSurfaceDisplay({ ...DEFAULT_SURFACE_DISPLAY, showFinished: true }), false);
});

// Bounded check over every pair of rail and full-list settings (576 x 576 = 331,776 pairs), each saved through the
// write path both menus use, from two frames whose writes interleave on a store that answers late.
test("bounded check: saving one surface never changes the other, whatever both hold", async () => {
  const all = allSurfaceConfigs();
  assert.equal(all.length, 576);
  // The rail's menu and the full list's Customize run in frames of their own, each with its own copy of words.ts.
  const otherFrame = await import("../words.ts?frame=other");
  let checked = 0;
  for (const rail of all) {
    for (const list of all) {
      const store = lateStore();
      await Promise.all([
        saveSurfaceDisplay(store, "rail", rail),
        otherFrame.saveSurfaceDisplay(store, "list", list),
      ]);
      assert.deepEqual(await loadDisplaySettings(store), { rail, list });
      checked++;
    }
  }
  assert.equal(checked, 331_776);
});

test("quick presses on one surface all land, even before the first save's notification redraws the menu", async () => {
  const store = lateStore();
  // Each press sends only what it changes, as the menu does from a drawing that has not reloaded yet.
  await Promise.all([
    saveSurfaceDisplay(store, "list", { runDisplay: "trends" }),
    saveSurfaceDisplay(store, "list", { showNowAsk: false }),
    saveSurfaceDisplay(store, "list", { totalScope: "off" }),
    saveSurfaceDisplay(store, "rail", { showNames: false }),
  ]);
  assert.deepEqual(await loadDisplaySettings(store), {
    rail: { ...DEFAULT_SURFACE_DISPLAY, showNames: false },
    list: { ...DEFAULT_SURFACE_DISPLAY, runDisplay: "trends", showNowAsk: false, totalScope: "off" },
  });

  // Apply to both copies what the chosen surface has stored, including a press still on its way.
  await Promise.all([
    saveSurfaceDisplay(store, "list", { showGuide: false }),
    copySurfaceDisplay(store, "list", "rail"),
  ]);
  const both = await loadDisplaySettings(store);
  assert.deepEqual(both.rail, both.list);
  assert.equal(both.rail.showGuide, false);
});

test("invalid or partial display settings fall back per field to defaults", async () => {
  for (const corrupt of [undefined, null, "", 42, [], "meters"]) {
    const store = lateStore();
    store.saved.set(DISPLAY_KEYS.rail, JSON.stringify(corrupt ?? null));
    store.saved.set(DISPLAY_KEYS.list, JSON.stringify(corrupt ?? null));
    assert.deepEqual(await loadDisplaySettings(store), DEFAULT_DISPLAY_SETTINGS);
  }
  assert.deepEqual(
    parseSurfaceDisplay({
      runDisplay: "sparklines",
      totalScope: "running",
      showNowAsk: false,
      showWaiting: "yes",
      showEnded: 0,
      showFinished: "on",
      showNames: false,
      showGuide: null,
    }),
    {
      runDisplay: "meters",
      totalScope: "running",
      showNowAsk: false,
      showWaiting: true,
      showEnded: true,
      showFinished: false,
      showNames: false,
      showGuide: true,
    },
  );
  assert.equal(parseSurfaceDisplay({ showFinished: true }).showFinished, true);
});
