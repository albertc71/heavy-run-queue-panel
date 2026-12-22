import assert from "node:assert/strict";
import test from "node:test";
import { createUsageSampler, readMacProcPass } from "../proc-usage.ts";

// Asked for: a Mac's heavy runs show "the actual consumed cpu and ram". A Mac gives them through ps alone, which names
// the second a program was born in and never adds an ended program's CPU to its parent's.
//
// Formal verification rule, from that ask and the panel's own words ("CPU used before a program joined a run is never
// counted", "No program counts for two runs"): a Mac run's figure is exactly the CPU its living programs used since the
// last check while they were that run's; a dash stands only at a run's first check, or at the first check of a program
// that worked elsewhere before it joined, or whose parent ended before anything could say where it began.

// Lines as a Mac's ps prints them, in this panel's order of columns: a run's leader, a program it started in a group of
// its own that has run for hours, one that ended and nobody collected, and another account's program.
const TABLE = ` 8291  8290  8291   0:00.03  16064 Ss   Sun Dec 13 11:28:27 2026
 8294  8291  8294 125:07.45 512000 R+   Sun Dec 13 11:28:29 2026
 8297  8291  8291   0:00.00      0 Z    Sun Dec 13 11:28:28 2026
  312     1   312   1:02.10   2800 SsN  Thu Dec  3 08:15:09 2026
`;

test("a Mac's process table gives each program's run, CPU, memory and birth, and one unread line gives nothing", async () => {
  const read = (table) => readMacProcPass({ table: async () => table, clock: () => 500, wall: () => 1_000 });
  const { rows } = await read(TABLE);
  assert.deepEqual(rows.map(({ pid, parent, group, cpuMs, residentBytes, started, exited }) => [pid, parent, group, cpuMs, residentBytes, started, !!exited]), [
    [8291, 8290, 8291, 30, 16_449_536, "Sun Dec 13 11:28:27 2026", false],
    [8294, 8291, 8294, 7_507_450, 524_288_000, "Sun Dec 13 11:28:29 2026", false],
    [8297, 8291, 8291, 0, 0, "Sun Dec 13 11:28:28 2026", true],
    [312, 1, 312, 62_100, 2_867_200, "Thu Dec  3 08:15:09 2026", false],
  ]);
  assert.deepEqual(await read(`${TABLE} 8300 8291\n`), { rows: null });
  assert.deepEqual(await read(""), { rows: null });
});

// The panel's own rule for a run's open details: a new reading never moves the buttons below it, so the sentence about
// what a Mac does not say stays when one read fails or Infinitary's file cannot be read.
test("every reply on a Mac says that ended programs are left out, also after a read that failed", async () => {
  const holds = [{ id: "run", pid: 8291, started: "Sun Dec 13 11:28:27 2026" }];
  let table = TABLE;
  let saved = holds;
  let now = 1_000;
  const sampler = createUsageSampler({
    platform: () => "darwin", now: () => now, intervalMs: 1_000, readHolds: async () => saved,
    readProcPass: () => readMacProcPass({ table: async () => { if (!table) throw new Error("timed out"); return table; }, clock: () => now, wall: () => now }),
  });
  const reply = async (change) => {
    ({ table, saved } = { table: TABLE, saved: holds, ...change });
    now += 1_000;
    const { supported, endedLeftOut, runs } = await sampler.sample();
    return [supported, endedLeftOut, runs.run?.memoryBytes ?? null];
  };
  assert.deepEqual(await reply({}), [true, true, 16_449_536 + 524_288_000]);
  assert.deepEqual(await reply({ table: null }), [true, true, null]);
  assert.deepEqual(await reply({ saved: null }), [true, true, null]);
  assert.deepEqual(await reply({ saved: [] }), [true, true, null]);
});

/** The same numbers for the same seed: mulberry32. */
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
};

const BASE = new Date(2026, 0, 15, 12).getTime();
const stamp = (ms) => {
  const [week, month, , year, clock] = new Date(ms).toString().split(" ");
  return `${week} ${month} ${String(new Date(ms).getDate()).padStart(2)} ${clock} ${year}`;
};
const cpuTime = (ms) => `${Math.floor(ms / 60_000)}:${((ms % 60_000) / 1000).toFixed(2).padStart(5, "0")}`;

/** A small Mac whose programs start, work, end and join a run's group. `sinceMs` is each one's own account since the last check. */
function smallMac() {
  const programs = new Map();
  const leaders = new Set();
  let time = BASE + 5_000;
  let nextPid = 100;
  const living = () => [...programs.values()].filter((p) => !p.ended);
  return {
    leaders, living,
    now: () => time,
    advance: (ms) => { time += ms; },
    start(parent, { own = false, run = parent?.run, kb = 100 } = {}) {
      const pid = nextPid++;
      const p = { pid, parent: parent?.pid ?? 1, group: own ? pid : parent?.group ?? pid, born: time, cpuMs: 0, sinceMs: 0, kb, run };
      programs.set(pid, p);
      return p;
    },
    use(p, ms) { p.cpuMs += ms; p.sinceMs += ms; },
    join(p, leader) { Object.assign(p, { group: leader.pid, run: leader.run, sinceMs: 0, unclear: true }); },
    end(p, left) {
      // One its parent has not collected yet stays in the table, with no CPU or memory to read.
      if (left && p.parent !== 1) p.ended = true;
      else programs.delete(p.pid);
      const lose = (child) => {
        child.run = undefined;
        for (const each of living()) if (each.parent === child.pid) lose(each);
      };
      for (const child of [...programs.values()].filter((each) => each.parent === p.pid)) {
        child.parent = 1;
        if (child.ended) programs.delete(child.pid);
        else if (child.checked) continue;
        // In the run's group, but nothing says it began there; in another one, nothing says whose it was either.
        else if (leaders.has(child.group)) child.unclear = true;
        else lose(child);
      }
    },
    table: () => [...programs.values()].map((p) =>
      `${p.pid} ${p.parent} ${p.group} ${cpuTime(p.ended ? 0 : p.cpuMs)} ${p.ended ? 0 : p.kb} ${p.ended ? "Z" : "S"} ${stamp(p.born)}`).join("\n"),
  };
}

test("property check: a Mac run's figure is what its living programs used since the last check, and a dash shows only where a program's start is unclear", async () => {
  let figures = 0;
  let dashes = 0;
  let endings = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const next = random(seed);
    const one = (list) => list[Math.floor(next() * list.length)];
    const mac = smallMac();
    const app = mac.start();
    const outside = mac.start(app, { own: true });
    const leaders = ["a", "b"].map((run) => mac.start(app, { own: true, run }));
    const holds = leaders.map((p) => ({ id: p.run, pid: p.pid, started: stamp(p.born) }));
    for (const { pid } of leaders) mac.leaders.add(pid);
    const sampler = createUsageSampler({
      platform: () => "darwin", now: mac.now, intervalMs: 1_000, readHolds: async () => holds,
      readProcPass: () => readMacProcPass({ table: async () => mac.table(), clock: mac.now, wall: mac.now }),
    });
    let lastCheck = 0;
    for (let check = 0; check < 8; check++) {
      for (let step = 0; step < 8; step++) {
        mac.advance(100 + Math.floor(next() * 200));
        const p = one(mac.living().filter((each) => each !== app));
        const act = next();
        if (act < 0.4) mac.use(p, 50 * (1 + Math.floor(next() * 10)));
        else if (act < 0.75) mac.start(p, { own: next() < 0.4, kb: 1 + Math.floor(next() * 5_000) });
        else if (act < 0.95 && p !== outside && !leaders.includes(p)) {
          mac.end(p, next() < 0.5);
          endings++;
        } else if (act >= 0.95 && p !== outside && !p.run && !mac.living().some((each) => each.parent === p.pid)) mac.join(p, one(leaders));
      }
      const { runs } = await sampler.sample();
      for (const { run } of leaders) {
        const mine = mac.living().filter((p) => p.run === run);
        const { cpu, windowMs, memoryBytes } = runs[run];
        const facts = `seed ${seed}, check ${check}, run ${run}`;
        assert.equal(memoryBytes, mine.reduce((sum, p) => sum + p.kb * 1024, 0), facts);
        if (cpu === null) {
          assert.ok(check === 0 || mine.some((p) => p.unclear), `${facts}: a dash with nothing unclear`);
          dashes++;
          continue;
        }
        const used = mine.reduce((sum, p) => sum + p.sinceMs, 0);
        assert.equal(windowMs, mac.now() - lastCheck, `${facts}: the time the figure covers`);
        // The figure is rounded to a hundredth of a processor.
        assert.ok(Math.abs(cpu * windowMs - used) <= windowMs * 0.005 + 1, `${facts}: ${cpu} over ${windowMs} ms for ${used} ms used`);
        figures++;
      }
      lastCheck = mac.now();
      for (const p of mac.living()) Object.assign(p, { sinceMs: 0, unclear: false, checked: true });
    }
  }
  assert.ok(figures > 5_000 && dashes > 800 && endings > 2_000, `${figures} figures, ${dashes} dashes, ${endings} endings`);
});
