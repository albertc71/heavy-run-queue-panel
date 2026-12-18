import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { finishedView } from "../finished.ts";
import { FINISHED_BUDGET_BYTES, FINISHED_KEY, FINISHED_WINDOW_OPTIONS, finishedWindowMs, pack } from "../line.ts";
import { GB, MIN, admit, demand, exited, release, serverOn, text, wait } from "./journal-fixtures.mjs";

// The rule, written before the check: every surface that shows Finished lists exactly the runs that left the queue
// within its own window, each once and newest first, and the list the server saves stays under the store's 256 KiB
// limit on one value, for any journal Infinitary keeps (up to 1 MiB).
//
// Method: a property test. The inputs are whole journals, too many to run every one. Each case is a journal the way
// Infinitary writes it, with the runs it holds that are still in the queue, a random pair of surfaces and a later clock.
// The expected list is worked out by the generator while it writes the journal (each run's own times), never by reading
// the journal back. The seed is fixed; FINISHED_CASES widens the run.

const HOUR = 60 * MIN;
const wall = Date.parse("2026-01-15T12:30:00.000Z");
const CASES = Number(process.env.FINISHED_CASES ?? 40);
const SEED = 20260115;
const JOURNAL_BYTES = 1024 * 1024;
const WINDOWS = FINISHED_WINDOW_OPTIONS.map((option) => ({ id: option.id, ms: finishedWindowMs(option.id) }));

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * One journal and what it holds, from a seed: `lines` as written, `holds` the runs still in the queue, `expected` the runs
 * that ended, each with the times the generator gave it, newest first.
 */
function generate(random, shape) {
  const int = (low, high) => low + Math.floor(random() * (high - low + 1));
  const pick = (list) => list[int(0, list.length - 1)];
  const horizon = shape.horizon ?? pick([2 * HOUR, 30 * HOUR, 60 * 24 * HOUR]);
  const target = shape.bytes ?? int(0, JOURNAL_BYTES - 4096);
  const taskCount = int(1, 40);
  const lefts = new Set();
  // A time that leaves the queue is unique unless a case allows ties, so "newest first" is one order. Some sit on a window's edge, where an off-by-one shows.
  const unique = () => {
    // Minimal-line journals also hold runs that left in the same millisecond.
    if (shape.tiny && lefts.size && random() < 0.1) return [...lefts][Math.floor(random() * lefts.size)];
    for (;;) {
      const edge = random() < 0.15 ? wall - pick(WINDOWS.filter((w) => w.ms !== Infinity)).ms + int(-2, 2) : wall - int(0, horizon);
      if (!lefts.has(edge) && edge <= wall) return lefts.add(edge) && edge;
    }
  };
  const lines = [];
  const holds = [];
  const expected = [];
  let bytes = 0;
  const push = (line) => {
    lines.push(line);
    bytes += JSON.stringify(line).length + 1;
  };
  for (let n = 0; bytes < target; n++) {
    const hold = shape.tiny ? `h${n.toString(36)}` : `${n % 13 === 0 && n > 0 ? "shared-prefix" : random().toString(16).slice(2, 14)}-${n}`;
    const taskId = `t${int(1, taskCount)}`;
    const gb = pick([1, 2, 4, 4, 8, 16]);
    const asked = gb;
    if (shape.tiny) {
      // The shortest lines the server accepts, the most runs a journal of 1 MiB can hold: two lines a run, no wait.
      const end = unique();
      const start = end - int(1000, 3 * HOUR);
      const peak = int(1, 2 ** 40);
      const at = (time) => new Date(time).toISOString();
      push({ at: at(start), event: "admit", hold, taskId, demand: { cpu: 1, memoryBytes: 1 } });
      push({ at: at(end), event: "release", hold, taskId, peakBytes: peak });
      expected.push({ id: hold, taskId, demand: { cpu: 1, memoryBytes: 1 }, admitted: start, stopped: end, left: end, peakBytes: peak });
      continue;
    }
    const kind = pick(["ended", "ended", "ended", "ended", "no-wait", "cancelled", "lapsed", "lapsed-gone", "open", "open-running", "stale", "no-memory"]);
    const left = unique();
    const ran = int(1000, 3 * HOUR);
    const waited = random() < 0.2 ? 0 : int(1000, 3 * HOUR);
    const admitted = left - ran;
    const joined = admitted - waited;
    const exitAt = random() < 0.5 ? left - int(0, ran - 1) : undefined;
    const exitPeak = random() < 0.7 ? int(1, 20 * GB) : undefined;
    const releasePeak = random() < 0.6 ? int(1, 20 * GB) : undefined;
    const peakBytes = releasePeak ?? (exitAt !== undefined ? exitPeak : undefined);
    const waitLine = () => wait(hold, taskId, joined, asked);
    const body = [];
    let record;
    if (kind === "ended" || kind === "no-wait" || kind === "stale") {
      if (kind !== "no-wait") body.push(waitLine());
      body.push(admit(hold, taskId, admitted, asked));
      if (exitAt !== undefined) body.push(exited(hold, taskId, exitAt, exitPeak, asked));
      body.push(release(hold, taskId, left, releasePeak, asked));
      record = {
        id: hold, taskId, demand: demand(asked),
        ...(kind !== "no-wait" ? { joined } : {}), admitted, stopped: exitAt ?? left, left,
        ...(peakBytes !== undefined ? { peakBytes } : {}),
      };
      // The line still lists it, as when a run's release was journaled and its hold was not yet dropped.
      if (kind === "stale") holds.push({ id: hold, taskId, state: "running", demand: demand(asked), joined, admitted });
      else expected.push(record);
    } else if (kind === "lapsed") {
      // Admitted, never collected, admitted again: the second admission is the run's start and the first exit is forgotten.
      const first = joined + Math.floor((admitted - joined) / 2);
      body.push(waitLine(), admit(hold, taskId, first, asked), exited(hold, taskId, first + 1, exitPeak, asked),
        { at: new Date(first + 2).toISOString(), event: "lapse", taskId, hold }, admit(hold, taskId, admitted, asked));
      if (first + 2 < admitted) {
        body.push(release(hold, taskId, left, releasePeak, asked));
        expected.push({
          id: hold, taskId, demand: demand(asked), joined, admitted, stopped: left, left,
          ...(releasePeak !== undefined ? { peakBytes: releasePeak } : {}),
        });
      }
    } else if (kind === "lapsed-gone") {
      body.push(waitLine(), admit(hold, taskId, admitted, asked), { at: new Date(admitted + 1).toISOString(), event: "lapse", taskId, hold },
        release(hold, taskId, left, releasePeak, asked));
    } else if (kind === "cancelled") {
      body.push(waitLine(), release(hold, taskId, left, releasePeak, asked));
    } else if (kind === "no-memory") {
      body.push(waitLine(), admit(hold, taskId, admitted, 0), release(hold, taskId, left, releasePeak, 0));
    } else if (kind === "open") {
      body.push(waitLine());
      holds.push({ id: hold, taskId, state: "waiting", demand: demand(asked), joined });
    } else {
      body.push(waitLine(), admit(hold, taskId, admitted, asked));
      holds.push({ id: hold, taskId, state: "running", demand: demand(asked), joined, admitted });
    }
    for (const line of body) push(line);
  }
  // The journal is in time order; equal times keep the order a run wrote its own lines in.
  const ordered = lines.map((line, index) => ({ line, index })).sort((a, b) => Date.parse(a.line.at) - Date.parse(b.line.at) || a.index - b.index).map((o) => o.line);
  expected.sort((a, b) => b.left - a.left);
  return { lines: ordered, holds, expected };
}

const settingsOf = (random) => {
  const surface = () => ({ showFinished: random() < 0.75, finishedWindow: WINDOWS[Math.floor(random() * WINDOWS.length)].id });
  return { "display.rail": surface(), "display.list": surface() };
};

const compact = (run) => JSON.parse(JSON.stringify(run));
const byteLength = (value) => Buffer.byteLength(JSON.stringify(value));

/**
 * What the server saved, judged without a copy of the format or the search: the saved runs are the newest ones in order
 * (whole groups of runs that ended together), the record vouches from where the rule says, and the whole record of the
 * next group up, sized by the real packing alone, would not have fit under the budget.
 */
function saveIsRight(stored, list, wanted, journalFrom, windowMs, what) {
  const count = wanted.length;
  const kept = list.runs.length;
  assert.ok(kept <= count, `${what}: no more runs than the window holds`);
  assert.ok(kept === 0 || kept === count || wanted[kept - 1].left !== wanted[kept].left, `${what}: runs that ended together are kept or dropped together`);
  const cutoff = (n) => n === count ? journalFrom : Math.max(journalFrom ?? 0, wanted[n].left + 1);
  assert.equal(list.from, cutoff(kept), `${what}: where the saved list starts vouching`);
  assert.ok(byteLength(stored) <= FINISHED_BUDGET_BYTES && byteLength(stored) < 262_144, `${what}: the saved list is ${byteLength(stored)} bytes`);
  if (kept === count) return;
  let next = kept + 1;
  while (next < count && wanted[next - 1].left === wanted[next].left) next++;
  const sizeOfNext = byteLength(pack({ window: windowMs, runs: wanted }, wanted.slice(0, next), cutoff(next)));
  assert.ok(sizeOfNext > FINISHED_BUDGET_BYTES, `${what}: dropped runs that would have fit (${sizeOfNext} bytes with ${next - kept} more)`);
}

async function check(t, random, shape, label) {
  const { lines, holds, expected } = generate(random, shape);
  const settings = settingsOf(random);
  // A journal of minimal lines is the one that can pass the budget, and only the widest window reaches all of it.
  if (shape.tiny) settings["display.rail"] = { showFinished: true, finishedWindow: "all" };
  const showing = Object.values(settings).filter((setting) => setting.showFinished);
  const widest = showing.length ? Math.max(...showing.map((setting) => finishedWindowMs(setting.finishedWindow))) : undefined;
  let now = wall;
  t.mock.method(Date, "now", () => now);
  const s = await serverOn(t, settings);
  s.holds(holds);
  s.write(text(...lines));
  assert.ok(fs.statSync(s.journal).size <= JOURNAL_BYTES, `${label}: the journal is over 1 MiB`);
  await s.read();

  if (widest === undefined) {
    assert.equal(s.store.has(FINISHED_KEY), false, `${label}: nothing is kept while no surface shows Finished`);
    return { trimmed: false, empty: true };
  }
  const journalFrom = lines.length ? Date.parse(lines[0].at) : undefined;
  const view = (list, at, id) => finishedView(list, at, id)?.runs ?? [];
  const listed = (runs, at, window) => runs.filter((run) => run.left >= at - window);
  // The same runs once each with their times, newest first; runs that left together may come in either order.
  const agree = (got, want, what) => {
    assert.deepEqual(got.map((run) => run.left), want.map((run) => run.left), `${what}: the runs, newest first`);
    assert.equal(new Set(got.map((run) => run.id)).size, got.length, `${what}: each run once`);
    const order = (runs) => [...runs].sort((a, b) => b.left - a.left || (a.id < b.id ? -1 : 1));
    const gotOrdered = order(got);
    const wantOrdered = order(want);
    gotOrdered.forEach((run, i) => {
      assert.ok(wantOrdered[i].id.startsWith(run.id), `${what}: ${run.id} is a prefix of ${wantOrdered[i].id}`);
      assert.deepEqual(compact({ ...run, id: 0 }), compact({ ...wantOrdered[i], id: 0 }), `${what}: the run's times, task, ask and peak`);
    });
  };
  // What one read saved follows the rule for the runs of the widest window.
  const saves = (at, what) => {
    const stored = s.store.get(FINISHED_KEY);
    const list = s.saved();
    assert.equal(list.window, widest, `${what}: the record's window is the widest shown`);
    const wanted = expected.filter((run) => run.left >= at - widest);
    saveIsRight(stored, list, wanted, journalFrom, widest, what);
    agree(list.runs, wanted.slice(0, list.runs.length), `${what} saved`);
    return { list, kept: list.runs.length, wanted };
  };

  const first = saves(wall, `${label} first read`);
  const { list: saved, wanted } = first;
  const record = wanted.slice(0, first.kept);
  const trimmed = first.kept < wanted.length;
  // Journals Infinitary keeps in its real lines hold far fewer runs than the budget; only minimal lines can pass it.
  if (!shape.tiny) assert.equal(trimmed, false, `${label}: a journal of ordinary lines fits whole`);
  for (const [key, setting] of Object.entries(settings)) {
    if (!setting.showFinished) continue;
    agree(view(saved, wall, setting.finishedWindow), listed(record, wall, finishedWindowMs(setting.finishedWindow)), `${label} ${key} ${setting.finishedWindow}`);
  }

  // Time passes with no read: a surface's list ages out of its window on the panel's clock alone.
  // Some clocks sit on the moment a run leaves the widest window, where an off-by-one in the reused list shows.
  const ending = wanted.length && widest !== Infinity && random() < 0.4 ? wanted[Math.floor(random() * wanted.length)].left + widest + Math.floor(random() * 3) - 1 : undefined;
  const later = ending ?? wall + Math.floor(random() * 50 * HOUR);
  for (const [key, setting] of Object.entries(settings)) {
    if (!setting.showFinished) continue;
    const window = Math.min(finishedWindowMs(setting.finishedWindow), saved.window);
    agree(view(saved, later, setting.finishedWindow), listed(record, later, window), `${label} ${key} ${setting.finishedWindow} at a later clock`);
  }

  // A surface switched to a wider window before the next read lists only what the record kept, and says so.
  for (const window of WINDOWS) {
    const kept = Math.min(window.ms, saved.window);
    agree(view(saved, wall, window.id), listed(record, wall, kept), `${label} switched to ${window.id}`);
  }

  // And a read at that later time keeps the same rule: the list is rebuilt, or reused and aged, from the same journal.
  now = later;
  await s.read();
  const second = saves(later, `${label} read at a later clock`);
  if (!shape.tiny) assert.equal(second.kept, second.wanted.length, `${label}: a journal of ordinary lines fits whole when read again`);
  return { trimmed, empty: false };
}

test(`${CASES} generated journals up to 1 MiB: each surface lists the runs that left within its window, once, newest first`, async (t) => {
  const random = mulberry32(SEED);
  const seen = { trimmed: 0, empty: 0, big: 0 };
  for (let i = 0; i < CASES; i++) {
    const outcome = await check(t, random, i % 8 === 7 ? { bytes: JOURNAL_BYTES - 4096 } : {}, `case ${i}`);
    seen.trimmed += outcome.trimmed ? 1 : 0;
    seen.empty += outcome.empty ? 1 : 0;
    t.mock.restoreAll();
  }
  assert.ok(seen.empty < CASES, "some cases show Finished on a surface");
});

test("a journal as full as Infinitary keeps it, in its smallest lines over weeks, still saves a list under the limit", async (t) => {
  const random = mulberry32(SEED + 1);
  let trimmed = 0;
  const cases = Math.max(3, Math.round(CASES / 8));
  for (let i = 0; i < cases; i++) {
    const outcome = await check(t, random, { bytes: JOURNAL_BYTES - 2048, horizon: 120 * 24 * HOUR, tiny: true }, `full ${i}`);
    trimmed += outcome.trimmed ? 1 : 0;
    t.mock.restoreAll();
  }
  assert.ok(trimmed > 0 || cases === 0, "at least one journal is large enough to need trimming");
});
