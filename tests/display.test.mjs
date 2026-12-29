import assert from "node:assert/strict";
import test from "node:test";
import { FINISHED_WINDOW_OPTIONS } from "../line.ts";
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
// what else they show, with meters and the whole-computer total as defaults. Each also chooses how far back its
// Finished runs reach, 1 h until changed. Each also chooses whether to draw the room Infinitary keeps back, off until
// switched on (HERQ-130), and whether a task has one waiting row, on until switched off.

function allSurfaceConfigs() {
  const configs = [];
  const windows = FINISHED_WINDOW_OPTIONS.map((option) => option.id);
  for (const runDisplay of RUN_DISPLAY_OPTIONS.map((o) => o.id)) {
    for (const totalScope of TOTAL_SCOPE_OPTIONS.map((o) => o.id)) {
      for (const showTotalBars of [true, false]) {
      for (const showNowAsk of [true, false]) {
        for (const showWaiting of [true, false]) {
          for (const showEnded of [true, false]) {
            for (const showFinished of [true, false]) {
              for (const showNames of [true, false]) {
                for (const showGuide of [true, false]) {
                  // Each configuration takes one window; across the pairs below every window meets every other, without multiplying them by five.
                  const finishedWindow = windows[configs.length % windows.length];
                  // The reserved-room switch is taken the same way, one value each, so every other option meets both values.
                  const showReserved = configs.length % 3 === 0;
                  const showHistory = configs.length % 5 === 0;
                  const groupAsk = configs.length % 2 === 0;
                  const showMemoryOwners = configs.length % 7 === 0;
                  const oneRowPerTask = configs.length % 11 === 0;
                  const showQueueWait = configs.length % 13 === 0;
                  const modes = ["off", "hover", "rows"];
                  const showPurpose = modes[Math.floor(configs.length / 7) % 3];
                  const showCommand = modes[Math.floor(configs.length / 11) % 3];
                  configs.push({ runDisplay, zenUsage: configs.length % 2 ? "meters" : "text", totalScope, showTotalBars, showMemoryOwners, showNowAsk, showWaiting, showEnded, showFinished, finishedWindow, showNames, showGuide, showReserved, showHistory, groupAsk, showQueueWait, oneRowPerTask, showPurpose, showCommand });
                }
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

test("defaults use meters, whole-computer total, and default-off optional sections", async () => {
  assert.deepEqual(DEFAULT_SURFACE_DISPLAY, {
    // HERQ-348 / HERQ-371: neither run text reading starts on.
    showPurpose: "off",
    showCommand: "off",
    runDisplay: "meters",
    zenUsage: "text",
    totalScope: "computer",
    showTotalBars: true,
    showMemoryOwners: false,
    showNowAsk: true,
    showWaiting: true,
    showEnded: true,
    showFinished: false,
    finishedWindow: "1h",
    showNames: true,
    showGuide: true,
    showReserved: false,
    showHistory: false,
    groupAsk: false,
    showQueueWait: false,
    oneRowPerTask: true,
  });
  assert.deepEqual(await loadDisplaySettings(lateStore()), { rail: DEFAULT_SURFACE_DISPLAY, list: DEFAULT_SURFACE_DISPLAY });
  assert.equal(isDefaultSurfaceDisplay(DEFAULT_SURFACE_DISPLAY), true);
  assert.equal(isDefaultSurfaceDisplay({ ...DEFAULT_SURFACE_DISPLAY, showTotalBars: false }), false);
  assert.equal(isDefaultSurfaceDisplay({ ...DEFAULT_SURFACE_DISPLAY, showNowAsk: false }), false);
  assert.equal(isDefaultSurfaceDisplay({ ...DEFAULT_SURFACE_DISPLAY, showFinished: true }), false);
  assert.equal(isDefaultSurfaceDisplay({ ...DEFAULT_SURFACE_DISPLAY, finishedWindow: "6h" }), false);
  assert.equal(isDefaultSurfaceDisplay({ ...DEFAULT_SURFACE_DISPLAY, showReserved: true }), false);
  assert.equal(isDefaultSurfaceDisplay({ ...DEFAULT_SURFACE_DISPLAY, showHistory: true }), false);
  assert.equal(isDefaultSurfaceDisplay({ ...DEFAULT_SURFACE_DISPLAY, groupAsk: true }), false);
  assert.equal(isDefaultSurfaceDisplay({ ...DEFAULT_SURFACE_DISPLAY, oneRowPerTask: false }), false);
  assert.equal(isDefaultSurfaceDisplay({ ...DEFAULT_SURFACE_DISPLAY, showQueueWait: true }), false);
  for (const mode of ["hover", "rows"]) {
    assert.equal(isDefaultSurfaceDisplay({ ...DEFAULT_SURFACE_DISPLAY, showPurpose: mode }), false);
    assert.equal(isDefaultSurfaceDisplay({ ...DEFAULT_SURFACE_DISPLAY, showCommand: mode }), false);
  }
  assert.deepEqual(FINISHED_WINDOW_OPTIONS.map((option) => option.label), ["1 h", "6 h", "12 h", "24 h", "All kept"]);
});

// Bounded check over every pair of the 768 configurations on the rail and the full list (589,824 pairs), each saved
// through the write path both menus use, from two frames whose writes interleave on a store that answers late. Each
// configuration carries one of the five reach windows, so all 25 window pairs occur across the pairs, but any one
// configuration is checked with its own window only.
test("bounded check: saving one surface never changes the other, whatever both hold", async () => {
  const all = allSurfaceConfigs();
  assert.equal(all.length, 768);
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
  assert.equal(checked, 589_824);
});

test("quick presses on one surface all land, even before the first save's notification redraws the menu", async () => {
  const store = lateStore();
  // Each press sends only what it changes, as the menu does from a drawing that has not reloaded yet.
  await Promise.all([
    saveSurfaceDisplay(store, "list", { runDisplay: "trends" }),
    saveSurfaceDisplay(store, "list", { zenUsage: "meters" }),
    saveSurfaceDisplay(store, "list", { showNowAsk: false }),
    saveSurfaceDisplay(store, "list", { showTotalBars: false }),
    saveSurfaceDisplay(store, "rail", { showNames: false }),
  ]);
  assert.deepEqual(await loadDisplaySettings(store), {
    rail: { ...DEFAULT_SURFACE_DISPLAY, showNames: false },
    list: { ...DEFAULT_SURFACE_DISPLAY, runDisplay: "trends", zenUsage: "meters", showNowAsk: false, showTotalBars: false },
  });

  // Apply to both copies what the chosen surface has stored, including a press still on its way.
  await Promise.all([
    saveSurfaceDisplay(store, "list", { showGuide: false }),
    copySurfaceDisplay(store, "list", "rail"),
  ]);
  const both = await loadDisplaySettings(store);
  assert.deepEqual(both.rail, both.list);
  assert.equal(both.rail.showGuide, false);

  // The approved full-list group-ask setting must not silently change when Apply to both is pressed.
  await saveSurfaceDisplay(store, "list", { groupAsk: true });
  await copySurfaceDisplay(store, "rail", "list");
  assert.equal((await loadDisplaySettings(store)).list.groupAsk, true);
  await copySurfaceDisplay(store, "list", "rail");
  assert.equal((await loadDisplaySettings(store)).rail.groupAsk, false);
  await saveSurfaceDisplay(store, "list", { showHistory: true });
  await copySurfaceDisplay(store, "rail", "list");
  const listOnly = await loadDisplaySettings(store);
  assert.equal(listOnly.list.groupAsk, true);
  assert.equal(listOnly.list.showHistory, true);
  await copySurfaceDisplay(store, "list", "rail");
  const copied = await loadDisplaySettings(store);
  assert.equal(copied.rail.groupAsk, false);
  assert.equal(copied.rail.showHistory, false);

  // How far back is one of those options: it stays on its surface until Apply to both, and Reset puts it back to 1 h.
  await saveSurfaceDisplay(store, "list", { showFinished: true, finishedWindow: "24h" });
  assert.equal((await loadDisplaySettings(store)).rail.finishedWindow, "1h");
  await copySurfaceDisplay(store, "list", "rail");
  assert.equal((await loadDisplaySettings(store)).rail.finishedWindow, "24h");
  await saveSurfaceDisplay(store, "rail", { ...DEFAULT_SURFACE_DISPLAY });
  assert.deepEqual((await loadDisplaySettings(store)).rail, DEFAULT_SURFACE_DISPLAY);
  assert.equal((await loadDisplaySettings(store)).list.finishedWindow, "24h");

  // Reserved room is per surface too: Apply to both carries it and Reset turns it off.
  await saveSurfaceDisplay(store, "list", { showReserved: true });
  assert.equal((await loadDisplaySettings(store)).rail.showReserved, false);
  await copySurfaceDisplay(store, "list", "rail");
  assert.equal((await loadDisplaySettings(store)).rail.showReserved, true);
  await saveSurfaceDisplay(store, "rail", { ...DEFAULT_SURFACE_DISPLAY });
  assert.equal((await loadDisplaySettings(store)).rail.showReserved, false);
  assert.equal((await loadDisplaySettings(store)).list.showReserved, true);

  // What the queue waits for starts off per surface: Apply to both carries it and Reset turns it off.
  await saveSurfaceDisplay(store, "list", { showQueueWait: true });
  assert.equal((await loadDisplaySettings(store)).rail.showQueueWait, false);
  await copySurfaceDisplay(store, "list", "rail");
  assert.equal((await loadDisplaySettings(store)).rail.showQueueWait, true);
  await saveSurfaceDisplay(store, "rail", { ...DEFAULT_SURFACE_DISPLAY });
  assert.equal((await loadDisplaySettings(store)).rail.showQueueWait, false);
  assert.equal((await loadDisplaySettings(store)).list.showQueueWait, true);
});

test("HERQ-315 keeps waiting history list-only when applying shared settings", async () => {
  const store = lateStore();
  await saveSurfaceDisplay(store, "list", { showHistory: true });
  await copySurfaceDisplay(store, "list", "rail");
  assert.equal((await loadDisplaySettings(store)).rail.showHistory, false);
  await copySurfaceDisplay(store, "rail", "list");
  assert.equal((await loadDisplaySettings(store)).list.showHistory, true);
  await saveSurfaceDisplay(store, "list", { ...DEFAULT_SURFACE_DISPLAY });
  assert.equal((await loadDisplaySettings(store)).list.showHistory, false);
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
      showTotalBars: true,
      showNowAsk: false,
      showWaiting: "yes",
      showEnded: 0,
      showFinished: "on",
      finishedWindow: "a week",
      showNames: false,
      showGuide: null,
      showReserved: "yes",
      showQueueWait: "yes",
      oneRowPerTask: "no",
      showPurpose: "on",
      showCommand: 1,
    }),
    { ...DEFAULT_SURFACE_DISPLAY, totalScope: "running", showNowAsk: false, showNames: false },
  );
  assert.equal(parseSurfaceDisplay({ oneRowPerTask: false }).oneRowPerTask, false);
  assert.equal(parseSurfaceDisplay({ showQueueWait: true }).showQueueWait, true);
  assert.equal(parseSurfaceDisplay({ showQueueWait: false }).showQueueWait, false);
  assert.equal(parseSurfaceDisplay({ zenUsage: "meters" }).zenUsage, "meters");
  assert.equal(parseSurfaceDisplay({ zenUsage: "bars" }).zenUsage, "text");
  assert.equal(parseSurfaceDisplay({ showFinished: true }).showFinished, true);
  assert.equal(parseSurfaceDisplay({ showReserved: true }).showReserved, true);
  assert.equal(parseSurfaceDisplay({ groupAsk: true }).groupAsk, true);
  assert.equal(parseSurfaceDisplay({ showMemoryOwners: true }).showMemoryOwners, true);
  for (const mode of ["off", "hover", "rows"]) {
    assert.equal(parseSurfaceDisplay({ showPurpose: mode }).showPurpose, mode);
    assert.equal(parseSurfaceDisplay({ showCommand: mode }).showCommand, mode);
  }
  assert.equal(parseSurfaceDisplay({ showPurpose: true }).showPurpose, "rows");
  assert.equal(parseSurfaceDisplay({ showCommand: true }).showCommand, "rows");
  for (const invalid of [false, "on", "all", "ROWS", "", 1, 0, null, undefined, [], {}]) {
    assert.equal(parseSurfaceDisplay({ showPurpose: invalid }).showPurpose, "off");
    assert.equal(parseSurfaceDisplay({ showCommand: invalid }).showCommand, "off");
  }
  for (const id of ["1h", "6h", "12h", "24h", "all"]) assert.equal(parseSurfaceDisplay({ finishedWindow: id }).finishedWindow, id);
  // A saved value that is not one of the five choices reads as 1 h, including ones another version might write.
  for (const odd of ["3d", "", 6, null, ["6h"]]) assert.equal(parseSurfaceDisplay({ finishedWindow: odd }).finishedWindow, "1h");
});

test("approved legacy off setting remains hidden and preserves explicit scope choices", () => {
  assert.equal(parseSurfaceDisplay({ totalScope: "off" }).showTotalBars, false);
  assert.equal(parseSurfaceDisplay({ totalScope: "off" }).totalScope, "computer");
  assert.deepEqual(parseSurfaceDisplay({ totalScope: "running", showTotalBars: false }), { ...DEFAULT_SURFACE_DISPLAY, totalScope: "running", showTotalBars: false });
});

// HERQ-371: Apply to both never copies run-text modes across surfaces for any of the 81 (rail, list) mode pairs.
test("bounded check: Apply to both preserves destination run-text modes across all 81 pairs", async () => {
  const modes = ["off", "hover", "rows"];
  const pairs = [];
  for (const showPurpose of modes) for (const showCommand of modes) pairs.push({ showPurpose, showCommand });
  let checked = 0;
  for (const rail of pairs) {
    for (const list of pairs) {
      const store = lateStore();
      await saveSurfaceDisplay(store, "rail", { ...rail, showNames: false });
      await saveSurfaceDisplay(store, "list", { ...list, showNames: true });
      await copySurfaceDisplay(store, "rail", "list");
      let loaded = await loadDisplaySettings(store);
      assert.deepEqual([loaded.list.showPurpose, loaded.list.showCommand, loaded.list.showNames], [list.showPurpose, list.showCommand, false]);
      await copySurfaceDisplay(store, "list", "rail");
      loaded = await loadDisplaySettings(store);
      assert.deepEqual([loaded.rail.showPurpose, loaded.rail.showCommand, loaded.rail.showNames], [rail.showPurpose, rail.showCommand, false]);
      checked++;
    }
  }
  assert.equal(checked, 81);
});
