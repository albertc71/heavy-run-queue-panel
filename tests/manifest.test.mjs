import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PACE_ASK, VIEW_ASK } from "../words.ts";

const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));

// The ask: move the check-pace menu from the rail's bottom row into the panel header.
// Infinitary presses a header button that names no card into the panel as an ask with the
// button's id, so the menu opens only while that id is the one the panel listens for.
test("the header's pace button is pressed into the panel as the ask the menu opens on", () => {
  const button = manifest.header.find((entry) => entry.id === PACE_ASK);
  assert.ok(button, `manifest.json has no header button with the id ${PACE_ASK}`);
  assert.equal(button.emits, undefined);
});

// Approved plan (HERQ-35): add a header chart button with id "view" and no emits between the clock and the list button,
// and declare computers.resources in reads for the room map.
test("the header's view button sits between clock and list as a chart ask and reads computer resources", () => {
  const paceIndex = manifest.header.findIndex((entry) => entry.id === PACE_ASK);
  const viewIndex = manifest.header.findIndex((entry) => entry.id === VIEW_ASK);
  const listIndex = manifest.header.findIndex((entry) => entry.id === "line");
  assert.ok(paceIndex >= 0 && viewIndex === paceIndex + 1 && listIndex === viewIndex + 1, "view button must sit between pace and line");
  const button = manifest.header[viewIndex];
  assert.equal(button.icon, "chart");
  assert.equal(button.emits, undefined);
  assert.ok(Array.isArray(manifest.reads) && manifest.reads.includes("computers.resources"));
});
