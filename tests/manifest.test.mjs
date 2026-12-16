import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PACE_ASK } from "../words.ts";

const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));

// The ask: move the check-pace menu from the rail's bottom row into the panel header.
// Infinitary presses a header button that names no card into the panel as an ask with the
// button's id, so the menu opens only while that id is the one the panel listens for.
test("the header's pace button is pressed into the panel as the ask the menu opens on", () => {
  const button = manifest.header.find((entry) => entry.id === PACE_ASK);
  assert.ok(button, `manifest.json has no header button with the id ${PACE_ASK}`);
  assert.equal(button.emits, undefined);
});
