import assert from "node:assert/strict";
import test from "node:test";
import { runNumbers } from "../words.ts";

// Asked for: a run row's CPU and RAM numbers print with the same number of decimals down each column, so they line up.
// Each ask rounds to one decimal, as the readings print: 12 → 12.0, 2.44 → 2.4, 1.95 → 2.0 and 2 → 2.0.

const MiB = 2 ** 20;
const at = 1_797_519_145_299;
const run = (cpu, memoryMiB) => ({
  id: "r", taskId: "t", state: "running", joined: at, admitted: at, demand: { cpu, memoryBytes: memoryMiB * MiB },
});
const printed = (numbers) => numbers.map(({ metric, now, ask }) => `${metric} ${now} / ${ask}`);

test("every ask prints with one decimal, as the readings beside it do", () => {
  // Requests as heavy runs declare them, in whole processors and MiB: the first four as saved on a real queue, the
  // last two the asks that printed 2.44 and 1.95 GB beside 12 and 2 before.
  const rows = [[5, 12_288], [2, 2_048], [2, 512], [1, 384], [4, 2_500], [4, 1_997]]
    .map(([cpu, mib]) => printed(runNumbers(run(cpu, mib), undefined)));
  assert.deepEqual(rows, [
    ["cpu — / 5.0", "ram — / 12.0"],
    ["cpu — / 2.0", "ram — / 2.0"],
    ["cpu — / 2.0", "ram — / 0.5"],
    ["cpu — / 1.0", "ram — / 0.4"],
    ["cpu — / 4.0", "ram — / 2.4"],
    ["cpu — / 4.0", "ram — / 2.0"],
  ]);
});

test("a reading prints beside its ask, each with one decimal", () => {
  const usage = { cpu: 1.234, windowMs: 2_000, memoryBytes: 870 * MiB, at };
  assert.deepEqual(printed(runNumbers(run(4, 2_500), usage)), ["cpu 1.2 / 4.0", "ram 0.8 / 2.4"]);
});

test("an ask written with a half rounds up, as a person reads it", () => {
  // As binary numbers 1.95 and 0.15 sit just under the half, so toFixed alone prints 1.9 and 0.1.
  assert.deepEqual(printed(runNumbers(run(1.95, 1_024), undefined)), ["cpu — / 2.0", "ram — / 1.0"]);
  assert.deepEqual(printed(runNumbers(run(0.15, 1_024), undefined)), ["cpu — / 0.2", "ram — / 1.0"]);
});
