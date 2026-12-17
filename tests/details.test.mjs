import assert from "node:assert/strict";
import test from "node:test";
import { detailsSpot } from "../words.ts";

// The full-list card sits centred on the stage and grows with its document. Its block details used to
// make it taller, which moved the card and the block under the pointer, so the details flickered open
// and shut. Asked for: hover and focus details readable without moving the chart or resizing the card,
// with click pinning, Ask to start sooner and the rail kept as they are.

// Every combination on this grid, in pixels: card or panel heights 0-400, details boxes 0-500 tall,
// blocks from the top to the bottom of the card in 10 px steps, at the block heights the views draw.
const HEIGHTS = range(0, 400, 10);
const TIPS = range(0, 500, 10);
const BLOCK_HEIGHTS = [4, 14, 18, 24, 46, 62];
const PINNED_TOPS = [null, 0, 37];

function range(from, to, step) {
  const out = [];
  for (let n = from; n <= to; n += step) out.push(n);
  return out;
}

function* cases() {
  for (const height of HEIGHTS) {
    for (const tipHeight of TIPS) {
      for (const blockHeight of BLOCK_HEIGHTS) {
        for (let blockTop = 0; blockTop + blockHeight <= height; blockTop += 10) {
          for (const pinned of [false, true]) {
            for (const pinnedTop of pinned ? PINNED_TOPS : [null]) {
              yield { height, tipHeight, blockTop, blockBottom: blockTop + blockHeight, pinned, pinnedTop };
            }
          }
        }
      }
    }
  }
}

const covers = (spot, c) => spot.top < c.blockBottom && spot.top + c.tipHeight > c.blockTop;
const roomBelow = (c) => c.blockBottom + 6 + c.tipHeight <= c.height;
const roomAbove = (c) => c.blockTop - 6 - c.tipHeight >= 0;

test("full list: hover and focus details never change the card's height and sit inside it", () => {
  let checked = 0;
  const wrong = [];
  for (const c of cases()) {
    if (c.pinned) continue;
    checked++;
    const spot = detailsSpot({ rail: false, ...c });
    const shown = spot.cap ? c.height : c.tipHeight;
    if (spot.minHeight !== null) wrong.push(["grows the card", c, spot]);
    else if (spot.top < 0 || spot.top + shown > c.height) wrong.push(["reaches outside the card", c, spot]);
    else if (spot.cap !== c.tipHeight > c.height) wrong.push(["cuts a box that fits, or keeps one that does not", c, spot]);
    else if ((roomBelow(c) || roomAbove(c)) && covers(spot, c)) wrong.push(["covers its block when there is room beside it", c, spot]);
  }
  assert.ok(checked > 100_000, `${checked} cases`);
  assert.deepEqual(wrong.slice(0, 3), [], `${wrong.length} of ${checked} cases`);
});

test("full list: a pinned box grows the card only when it is taller than the card, from where it sat", () => {
  let checked = 0;
  const wrong = [];
  for (const c of cases()) {
    if (!c.pinned) continue;
    checked++;
    const spot = detailsSpot({ rail: false, ...c });
    if (spot.cap) wrong.push(["cuts a pinned box", c, spot]);
    else if (c.tipHeight <= c.height) {
      if (spot.minHeight !== null) wrong.push(["grows the card for a box that fits", c, spot]);
      else if (spot.top < 0 || spot.top + c.tipHeight > c.height) wrong.push(["reaches outside the card", c, spot]);
    } else if (spot.top !== (c.pinnedTop ?? 0)) wrong.push(["moves the pinned box", c, spot]);
    else if (spot.minHeight === null || spot.top + c.tipHeight > spot.minHeight) wrong.push(["leaves the box cut off", c, spot]);
  }
  assert.ok(checked > 100_000, `${checked} cases`);
  assert.deepEqual(wrong.slice(0, 3), [], `${wrong.length} of ${checked} cases`);
});

test("rail: the box is never cut off or over its block, and the rail grows to hold it", () => {
  let checked = 0;
  const wrong = [];
  for (const c of cases()) {
    checked++;
    const spot = detailsSpot({ rail: true, ...c });
    const room = spot.minHeight ?? c.height;
    if (spot.cap) wrong.push(["cuts the box", c, spot]);
    else if (spot.top < 0 || spot.top + c.tipHeight > room) wrong.push(["leaves the box cut off", c, spot]);
    else if (covers(spot, c)) wrong.push(["covers its block", c, spot]);
    else if (spot.minHeight !== null && spot.minHeight <= c.height) wrong.push(["holds the rail shorter than it is", c, spot]);
  }
  assert.ok(checked > 100_000, `${checked} cases`);
  assert.deepEqual(wrong.slice(0, 3), [], `${wrong.length} of ${checked} cases`);
});
