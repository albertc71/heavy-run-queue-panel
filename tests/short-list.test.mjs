import assert from "node:assert/strict";
import test from "node:test";
import { shortRows } from "../line.ts";

// Asked for: the rail shows only the waiting rows that fit, never fewer than the next one; the task on screen, when
// further down, takes the last row; the rows shown and the link's number are all the waiting rows.
// Every line up to 7 rows, each one or two lines high, on every panel height up to all of them, with the task on screen at
// every row and at none. The link under the rows is one line. screenshots/short-rail.mjs checks what the rail draws.
test("a short list shows the first rows that fit, and the task on screen", () => {
  let cases = 0;
  for (let total = 0; total <= 7; total++) {
    for (let shape = 0; shape < 2 ** total; shape++) {
      const heights = Array.from({ length: total }, (_, index) => 1 + (shape >> index & 1));
      const sum = (rows) => rows.reduce((lines, row) => lines + heights[row], 0);
      const every = heights.map((_, index) => index);
      for (let room = 0; room <= sum(every) + 1; room++) {
        const all = sum(every) <= room;
        let front = 0;
        while (front < total && sum(every.slice(0, front + 1)) + 1 <= room) front++;
        for (let open = -1; open < total; open++) {
          const shown = shortRows(total, open, all, front, (rows) => sum(rows) + 1 <= room);
          const at = `rows ${heights}, ${room} lines, on screen ${open}: shows ${shown}`;
          cases++;
          if (all) {
            assert.deepEqual(shown, every, at);
            continue;
          }
          // In starting order with no row twice: the first rows of the line, and at most the task's own after them.
          const last = shown.at(-1);
          const apart = open >= 0 && last === open && shown.length > 1 && shown.at(-2) !== open - 1;
          const first = apart ? shown.slice(0, -1) : shown;
          assert.deepEqual(first, every.slice(0, first.length), at);
          assert.ok(total === 0 || shown.includes(0), `${at}: the next one shows`);
          assert.ok(open < 0 || shown.includes(open), `${at}: the task on screen shows`);
          // Only the next one and the task on screen stay when they do not fit.
          const least = new Set(total ? [0, ...(open < 0 ? [] : [open])] : []).size;
          assert.ok(sum(shown) + 1 <= room || shown.length === least, `${at}: what shows fits`);
          const next = every.find((row) => !shown.includes(row));
          if (next !== undefined) assert.ok(sum([...shown, next]) + 1 > room, `${at}: no further row would fit`);
        }
      }
    }
  }
  assert.ok(cases > 10_000, `${cases} cases`);
});
