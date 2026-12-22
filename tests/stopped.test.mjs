import assert from "node:assert/strict";
import test from "node:test";
import { LINE_KEY } from "../line.ts";
import { askRefused, isStopped } from "../stopped.ts";
import { stoppedLabel, stoppedSummary } from "../words.ts";

const MIN = 60_000;
const now = new Date(2026, 11, 21, 22, 48).getTime();
const plain = (text) => text.replace(/\s+/g, " ");

// Asked for: the panel counts as stopped only when its background process refuses to answer and the saved queue is over
// two minutes old. A computer that slept, a long check interval or a window out of contact must keep its runs. Every pairing of an answered or refused call, what the store then holds, and the reading's age.
test("the queue is called stopped only when a call is refused, the store still holds that reading, and it is over two minutes old", async () => {
  const ages = [-5 * MIN, 0, 2 * MIN - 1, 2 * MIN, 2 * MIN + 1, 41 * MIN, 26 * 60 * MIN];
  const asked = new Set();
  let tried = 0;
  for (const answers of [true, false]) {
    for (const age of ages) {
      for (const unreadable of [true, false]) {
        const at = now - age;
        const shape = unreadable ? { unreadable: true } : { runs: [] };
        const stores = {
          same: async () => ({ at, ...shape }),
          newer: async () => ({ at: at + 1, ...shape }),
          "not a reading": async () => ({ unexpected: true }),
          "out of contact": async () => { throw new Error("no answer"); },
        };
        for (const [holds, get] of Object.entries(stores)) {
          const refused = await askRefused({
            store: { get: (key) => key === LINE_KEY ? get() : undefined },
            invoke: async (action) => {
              asked.add(action);
              if (!answers) throw new Error("refused");
              return true;
            },
          });
          const expected = !answers && holds === "same" && age > 120_000;
          assert.equal(isStopped(at, refused ?? undefined, now), expected, JSON.stringify({ answers, holds, age, unreadable }));
          if (!answers && holds === "out of contact") assert.equal(refused, null, "out of contact leaves the last verdict as it was");
          tried++;
        }
      }
    }
  }
  assert.equal(tried, 112);
  // Found in review: "usage" scans every process, and a working panel with a long check interval is asked each minute.
  assert.deepEqual([...asked], ["supported"], "asking costs no scan");
  assert.equal(isStopped(undefined, undefined, now), false, "a queue never read has not stopped");
});

test("the first reading after a stop ends it, though the refusal came later", () => {
  const before = now - 41 * MIN;
  assert.equal(isStopped(before, before, now), true);
  assert.equal(isStopped(now - 3 * MIN, before, now), false);
});

// Asked for: say when it stopped. A stop lasts until Retry is pressed, so it can be read on another day.
test("the notice says when the queue was last read, with the day once it is another day", () => {
  assert.equal(plain(stoppedLabel(new Date(2026, 11, 21, 22, 7).getTime(), now)), `Stopped. Queue last read at ${time(22, 7)}`);
  assert.match(plain(stoppedLabel(new Date(2026, 11, 20, 22, 7).getTime(), now)), /\b20\b/);
});
const time = (hour, minute) => plain(new Date(2026, 11, 21, hour, minute).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));

test("the folded header says Stopped in place of the counts, in words short enough for the app to draw whole", () => {
  const parts = stoppedSummary(new Date(2026, 10, 20, 22, 7).getTime(), now);
  assert.deepEqual(parts.map(({ strong, onRest }) => ({ strong, onRest })), [{ strong: true, onRest: undefined }, { strong: undefined, onRest: true }]);
  assert.equal(parts[0].text, "Stopped");
  for (const part of parts) assert.ok(part.text.length <= 32, part.text);
});
