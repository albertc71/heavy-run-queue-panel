import assert from "node:assert/strict";
import fs from "node:fs";
import files from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join } from "node:path";
import test from "node:test";
import { FINISHED_KEY, LINE_KEY, unpackFinished } from "../line.ts";
import { DISPLAY_KEYS } from "../words.ts";
import { GB, admit, release, text, wait } from "./journal-fixtures.mjs";

// The panel's server.ts on a Windows home, the one system where a program that has holds.json open, or watches its
// folder, can make Infinitary's next save fail. Asked for: on Windows the server neither opens holds.json nor watches the
// folder, and the queue still shows, saying so when it may not be whole.
// Formal verification rules, each checked on the real server.ts over every order the first two tests state:
//   1. Whatever the panel asks and whenever its clocks run, the server touches nothing in Infinitary's load folder but the log.
//   2. The saved queue is the one the log told at the last look, and says it may not be whole exactly when the log's
//      numbers disagree. Asks that overlap never leave an older queue saved than the last of them could see.
// Windows' own file sharing is not in here: this shows which files are touched, not what a touch does there.

const { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } = fs;
/** Whether the test itself is at the files: some of Node's own calls go through the ones that are kept. */
let own = false;
const mine = (work) => {
  own = true;
  work();
  own = false;
};
const SECOND = 1_000;
const LOG_EVERY = 1_000;

let imports = 0;

/** A Windows home's data folder, its clock and its timers. Every fs call that names a path in the load folder is kept. */
function windowsHome(t) {
  const data = mkdtempSync(join(os.tmpdir(), "queue-windows-"));
  const load = join(data, "load");
  const log = join(load, "journal.jsonl");
  mkdirSync(load);
  // What these say is wrong on purpose: a queue taken from them would list the run "saved".
  writeFileSync(join(load, "holds.json"), JSON.stringify([{ id: "saved", taskId: "APP-9", state: "waiting", joined: 1, demand: { cpu: 1, memoryBytes: GB } }]));
  writeFileSync(join(load, "crew-jobs.json"), "{}");
  const previous = process.env.INFINITARY_DATA;
  process.env.INFINITARY_DATA = data;
  const home = { log, now: 0, touched: new Set(), timers: new Set() };
  t.mock.method(os, "platform", () => "win32");
  t.mock.method(os, "homedir", () => data);
  t.mock.method(Date, "now", () => home.now);
  t.mock.method(globalThis, "setTimeout", (fn, ms) => {
    const timer = { fn, ms };
    home.timers.add(timer);
    return timer;
  });
  t.mock.method(globalThis, "clearTimeout", (timer) => home.timers.delete(timer));
  for (const module of [fs, files]) for (const [name, real] of Object.entries(module)) {
    if (typeof real !== "function" || /^[A-Z_]/.test(name)) continue;
    t.mock.method(module, name, function (path, ...rest) {
      if (!own && String(path).startsWith(load)) home.touched.add(`${name} ${String(path).slice(load.length + 1) || "the folder"}`);
      return real.call(this, path, ...rest);
    });
  }
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    if (previous === undefined) delete process.env.INFINITARY_DATA;
    else process.env.INFINITARY_DATA = previous;
    rmSync(data, { recursive: true, force: true });
  });
  return home;
}

/** A server that has just started on a home whose log is not there yet. */
async function startOn(home, { settings = {}, turns = () => 0 } = {}) {
  // The server compares the log's first line with the time the file was made, which no clock here sets.
  home.now = Math.round(performance.timeOrigin + performance.now());
  mine(() => rmSync(home.log, { force: true }));
  home.timers.clear();
  const server = await import(`../server.ts?windows=${++imports}`);
  const store = new Map(Object.entries(settings));
  const context = {
    db: {
      get: async (key) => {
        for (let left = turns(); left > 0; left--) await new Promise(setImmediate);
        return structuredClone(store.get(key));
      },
      set: async (key, value) => void store.set(key, structuredClone(value)),
      delete: async (key) => void store.delete(key),
    },
    log: () => {},
  };
  // A look that took its time leaves less than the whole second until the next.
  const clock = () => [...home.timers].find(({ ms }) => ms <= LOG_EVERY);
  return {
    store, clock, armed: false,
    saved: () => store.get(LINE_KEY),
    write: (...lines) => mine(() => appendFileSync(home.log, text(...lines))),
    tick: () => {
      const due = clock();
      assert.ok(due, "a clock looks at the log within a second");
      home.timers.delete(due);
      return due.fn();
    },
    ask: (name, input = null) => server.actions[name](input, context),
    minute: () => server.background.line.run(context),
  };
}

/** What Infinitary writes in three steps, and the queue each leaves. In the second, the line of a run "c" is lost. */
const STEPS = [
  { queue: [], incomplete: undefined },
  {
    lines: (at) => [
      wait("a", "APP-1", at), { ...admit("a", "APP-1", at), running: 0 },
      wait("b", "APP-2", at), { ...admit("b", "APP-2", at), event: "blocked", basis: undefined, running: 1 },
    ],
    queue: ["a running", "b waiting"], incomplete: undefined,
  },
  { lines: (at) => [{ ...wait("d", "APP-4", at), ahead: 2 }], queue: ["a running", "b waiting", "d waiting"], incomplete: true },
  {
    lines: (at) => [
      release("a", "APP-1", at), { ...admit("b", "APP-2", at), running: 0 }, release("d", "APP-4", at),
      wait("e", "APP-5", at), { ...admit("e", "APP-5", at), event: "blocked", basis: undefined, running: 1 },
    ],
    queue: ["b running", "e waiting"], incomplete: undefined,
  },
];
const told = (reading) => ({ queue: reading.runs.map(({ id, state }) => `${id} ${state}`), incomplete: reading.incomplete });
const expected = ({ queue, incomplete }) => ({ queue, incomplete });

/** Everything that makes this server act, and whether it looks at the queue. A clock can only fire once something has started it. */
const ACTS = {
  "a window asks": { run: (server) => server.ask("read"), looks: () => true },
  "run readings and other computers": {
    run: (server) => Promise.all([server.ask("usage"), server.ask("supported"), server.ask("readPaired", { computerId: "mac" })]),
    looks: () => false,
  },
  "a check interval of an hour": { arms: true, run: (server) => server.ask("pace", { seconds: 3_600 }), looks: () => false },
  // Only the first one looks, while no check interval runs yet. One set at the same moment can take that look's place.
  "the host's minute": { arms: true, run: (server) => server.minute(), looks: (server, overlap) => !overlap && !server.armed },
  "the clock": { can: (server) => server.clock(), run: (server) => server.tick(), looks: () => true },
};
const MOVES = Object.keys(ACTS).flatMap((act) => [{ act, writes: false }, { act, writes: true }]);
const ORDERS = MOVES.flatMap((one) => MOVES.flatMap((two) => MOVES.map((three) => [one, two, three])));
const wordsOf = (order) => order.map(({ act, writes }) => `${writes ? "Infinitary writes, " : ""}${act}`).join("; ");

/** Runs one order. `settled` hears the server and the steps written when the last look began, after each act or at the end. */
async function follow(home, order, overlap, settled) {
  let asked = 0;
  // The first two questions to the store take longest, so an ask can look at the log after one that began later.
  const server = await startOn(home, { turns: () => overlap && asked++ < 2 ? 12 : 0 });
  let step = 0;
  let seen;
  const started = [];
  for (const { act, writes } of order) {
    const { can, run, looks, arms } = ACTS[act];
    if (can && !can(server)) {
      // What still runs would start its clocks in the next order's server.
      await Promise.all(started);
      return false;
    }
    if (writes) {
      step++;
      server.write(...STEPS[step].lines(home.now));
      home.now += SECOND;
    }
    if (looks(server, overlap)) seen = step;
    server.armed ||= !!arms;
    const done = run(server);
    if (overlap) {
      started.push(done);
      await new Promise(setImmediate);
    } else {
      await done;
      settled(server, seen, step);
    }
  }
  await Promise.all(started);
  if (overlap) await settled(server, seen, step);
  return true;
}

test("1 and 2: every order of three acts, each with or without a write before it, saves what the log told and touches only the log", async (t) => {
  const home = windowsHome(t);
  let orders = 0;
  let looks = 0;
  for (const order of ORDERS) {
    const done = await follow(home, order, false, (server, seen) => {
      if (seen === undefined) return assert.equal(server.saved(), undefined, wordsOf(order));
      looks++;
      assert.deepEqual(told(server.saved()), expected(STEPS[seen]), wordsOf(order));
    });
    if (done) orders++;
  }
  t.diagnostic(`${orders} orders, ${looks} saved queues compared`);
  assert.deepEqual([...home.touched], ["open journal.jsonl"]);
});

test("1 and 2: after every order of three overlapping acts the saved queue is no older than the last look, the next second brings the newest, and only the log is touched", async (t) => {
  const home = windowsHome(t);
  let orders = 0;
  for (const order of ORDERS) {
    const done = await follow(home, order, true, async (server, seen, step) => {
      if (seen !== undefined) {
        const saved = JSON.stringify(told(server.saved()));
        const allowed = STEPS.slice(seen, step + 1).map((each) => JSON.stringify(expected(each)));
        assert.ok(allowed.includes(saved), `${wordsOf(order)}: saved ${saved}`);
      }
      await server.minute();
      await server.tick();
      assert.deepEqual(told(server.saved()), expected(STEPS[step]), `${wordsOf(order)}; then the clock`);
    });
    if (done) orders++;
  }
  t.diagnostic(`${orders} orders`);
  assert.deepEqual([...home.touched], ["open journal.jsonl"]);
});

const ids = (reading) => reading.runs.map(({ id }) => id);

test("a queue whose first run nobody names for five seconds says it may not be whole, without a new line or a check interval", async (t) => {
  const home = windowsHome(t);
  const server = await startOn(home);
  server.write(wait("a", "APP-1", home.now));
  await server.minute();
  assert.deepEqual([ids(server.saved()), server.saved().incomplete], [["a"], undefined]);
  home.now += 5 * SECOND;
  await server.tick();
  assert.deepEqual([ids(server.saved()), server.saved().incomplete], [["a"], true]);
});

test("a log that stays gone is unreadable, never an empty queue, and the queue comes back with the log", async (t) => {
  const home = windowsHome(t);
  const server = await startOn(home);
  server.write(...STEPS[1].lines(home.now));
  await server.minute();
  renameSync(home.log, `${home.log}.away`);
  const seen = [];
  for (let look = 0; look < 5; look++) {
    await server.tick();
    seen.push("unreadable" in server.saved() ? "unreadable" : ids(server.saved()).join());
  }
  assert.deepEqual(seen, ["a,b", "a,b", "a,b", "a,b", "unreadable"]);
  renameSync(`${home.log}.away`, home.log);
  await server.tick();
  assert.deepEqual(told(server.saved()), expected(STEPS[1]));
});

test("Finished runs come from the log too, and leave with the option", async (t) => {
  const home = windowsHome(t);
  const server = await startOn(home, { settings: { [DISPLAY_KEYS.rail]: { showFinished: true } } });
  server.write({ ...admit("a", "APP-1", home.now), running: 0 }, release("a", "APP-1", home.now, GB));
  home.now += SECOND;
  await server.ask("read");
  assert.deepEqual(server.saved().runs, []);
  const finished = () => unpackFinished(server.store.get(FINISHED_KEY)).runs.map(({ taskId, peakBytes }) => [taskId, peakBytes]);
  assert.deepEqual(finished(), [["APP-1", GB]]);
  home.now += 61 * 60 * SECOND;
  await server.ask("read");
  assert.deepEqual(finished(), [], "a run leaves the list after the hour it shows, without a new line");
  server.store.set(DISPLAY_KEYS.rail, { showFinished: false });
  await server.ask("read");
  assert.equal(server.store.has(FINISHED_KEY), false);
});

test("a line Infinitary writes while a look is under way has its reason in that same look", async (t) => {
  const home = windowsHome(t);
  const server = await startOn(home);
  const { open } = files;
  t.mock.method(files, "open", (...args) => {
    home.now += SECOND;
    server.write(...STEPS[1].lines(home.now));
    return open(...args);
  }, { times: 1 });
  syncBuiltinESMExports();
  const { runs } = await server.ask("read");
  assert.deepEqual(runs.map(({ id, basis }) => [id, basis]), [["a", "capacity"], ["b", undefined]]);
});

test("a log nothing was added to is gone through once, and lines ahead of a clock that was set back count once it has passed them", async (t) => {
  const home = windowsHome(t);
  const server = await startOn(home);
  server.write(...STEPS[1].lines(home.now + SECOND));
  let parsed = 0;
  const parse = JSON.parse;
  t.mock.method(JSON, "parse", (...args) => {
    parsed++;
    return parse(...args);
  });
  const looks = [];
  for (let look = 0; look < 4; look++) {
    const before = parsed;
    const { runs } = await server.ask("read");
    looks.push([parsed > before, runs[0].basis]);
    home.now += SECOND;
  }
  assert.deepEqual(looks, [[true, undefined], [true, "capacity"], [false, "capacity"], [false, "capacity"]]);
});
