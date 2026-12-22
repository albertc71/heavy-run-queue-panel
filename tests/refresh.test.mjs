import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import files from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LINE_KEY } from "../line.ts";
import { PACE_KEY } from "../words.ts";

// Asked for: a queue panel ten times faster that uses less memory. A quicker refresh still never saves an older queue.
const wall = Date.parse("2026-12-17T11:59:00.000Z");
const demand = { cpu: 2, memoryBytes: 2 * 2 ** 30 };
const wait = { id: "a91a7", taskId: "MILL-71", joined: wall - 5_000, state: "waiting", demand };
const run = { ...wait, id: "c72b5", state: "running", admitted: wall - 4_000 };
const record = (event, hold, at, extra) => JSON.stringify({
  event, at: new Date(at).toISOString(), hold: hold.id, taskId: hold.taskId, demand, ...extra,
}) + "\n";

async function setup(t, { watching = false, exists = true, pace = 5 } = {}) {
  const data = await files.mkdtemp(join(tmpdir(), "queue-refresh-"));
  const load = join(data, "load");
  const holds = join(load, "holds.json");
  const journal = join(load, "journal.jsonl");
  // Stays set, as in pace.test.mjs: every background run looks here for a queue receiver, never in this account's settings.
  process.env.XDG_CONFIG_HOME = data;
  const previous = process.env.INFINITARY_DATA;
  process.env.INFINITARY_DATA = data;
  let server;
  try {
    server = await import(`../server.ts?refresh=${encodeURIComponent(t.name)}`);
  } finally {
    if (previous === undefined) delete process.env.INFINITARY_DATA;
    else process.env.INFINITARY_DATA = previous;
  }
  if (exists) fs.mkdirSync(load);
  let now = wall;
  let elapsed = 0;
  const timers = new Set();
  let watcher;
  t.mock.method(Date, "now", () => now);
  t.mock.method(performance, "now", () => elapsed);
  if (watching) {
    t.mock.method(globalThis, "setTimeout", (fn, ms) => {
      const timer = { fn, ms };
      timers.add(timer);
      return timer;
    });
    t.mock.method(globalThis, "clearTimeout", timer => timers.delete(timer));
    t.mock.method(fs, "watch", (path, listener) => {
      fs.statSync(path);
      watcher = new EventEmitter();
      const active = watcher;
      let closed = false;
      watcher.listener = (...args) => { if (!closed) listener(...args); };
      watcher.close = () => {
        if (closed) return;
        closed = true;
        active.emit("close");
      };
      watcher.fail = () => {
        closed = true;
        active.emit("error", new Error("watch was lost"));
      };
      return watcher;
    });
  }
  const tailReads = [];
  let holdsReads = 0;
  let parsedEvents = 0;
  let journalStamp;
  const stat = files.stat;
  const parse = JSON.parse;
  t.mock.method(JSON, "parse", (source, ...args) => {
    if (typeof source === "string" && source.startsWith('{"event":')) parsedEvents++;
    return parse(source, ...args);
  });
  t.mock.method(files, "stat", async (path, ...args) => {
    const result = await stat(path, ...args);
    return path === journal ? Object.assign(result, journalStamp) : result;
  });
  let interceptClose;
  let interceptHolds;
  const open = files.open;
  t.mock.method(files, "open", async (path, ...args) => {
    if (path === holds) holdsReads++;
    const handle = await open(path, ...args);
    if (path === holds) {
      const close = handle.close.bind(handle);
      // Holds a read once it has the queue and its stamp, before it checks and publishes.
      handle.close = async () => {
        await close();
        await interceptHolds?.();
      };
    }
    if (path === journal) {
      const handleStat = handle.stat.bind(handle);
      handle.stat = async (...args) => Object.assign(await handleStat(...args), journalStamp);
      const read = handle.read.bind(handle);
      const close = handle.close.bind(handle);
      handle.close = async () => {
        await close();
        if (interceptClose) await interceptClose();
      };
      handle.read = async (bytes, offset, length, position) => {
        const result = await read(bytes, offset, length, position);
        tailReads.push({ length, position, bytesRead: result.bytesRead });
        return result;
      };
    }
    return handle;
  });
  syncBuiltinESMExports();
  t.after(async () => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    await files.rm(data, { recursive: true, force: true });
  });

  let latest;
  let interceptGet;
  let interceptSet;
  let onGet;
  const publications = [];
  const logs = [];
  const context = {
    db: {
      async get(key) {
        if (key === PACE_KEY) return { seconds: pace };
        if (key !== LINE_KEY) return undefined;
        if (interceptGet) await interceptGet();
        onGet?.();
        return structuredClone(latest);
      },
      async set(key, value) {
        assert.equal(key, LINE_KEY);
        if (interceptSet) await interceptSet();
        latest = structuredClone(value);
        publications.push(latest);
      },
    },
    log: text => logs.push(text),
  };
  function gate(stage) {
    let reached;
    let release;
    let reject;
    const entered = new Promise(resolve => { reached = resolve; });
    const allowed = new Promise((resolve, fail) => { release = resolve; reject = fail; });
    const pause = () => {
      if (stage === "get") interceptGet = undefined;
      else if (stage === "set") interceptSet = undefined;
      else interceptClose = undefined;
      reached();
      return allowed;
    };
    if (stage === "get") interceptGet = pause;
    else if (stage === "set") interceptSet = pause;
    else interceptClose = pause;
    return { entered, release, reject };
  }
  return {
    load, journal, tailReads, holdsReads: () => holdsReads, publications, logs, gate, timers,
    setClock: at => { now = at; },
    setElapsed: ms => { elapsed = ms; },
    holdReads: fn => { interceptHolds = fn; },
    setStamp: fields => { journalStamp = fields; },
    onGet: fn => { onGet = fn; },
    parsedEvents: () => parsedEvents,
    latest: () => latest,
    read: () => server.actions.read(null, context),
    start: () => server.background.line.run(context),
    setHolds: runs => {
      fs.writeFileSync(holds + ".new", JSON.stringify(runs));
      fs.renameSync(holds + ".new", holds);
    },
    writeJournal: text => fs.writeFileSync(journal, text),
    event: (name = "holds.json", event = "rename") => {
      assert.ok(watcher, "server did not attach a watcher");
      watcher.listener(event, name);
    },
    watcherError: () => {
      assert.ok(watcher, "server did not attach a watcher");
      watcher.fail();
    },
    tick: ms => {
      const timer = [...timers].find(timer => timer.ms === ms);
      assert.ok(timer, `no timer for ${ms} ms`);
      timers.delete(timer);
      return timer.fn();
    },
  };
}

for (const stage of ["get", "set"]) {
  for (const order of [["watch", "pace"], ["pace", "watch"]]) {
    test(`one background read and one latest follow-up: ${order.join(" then ")} during ${stage}`, async t => {
      const c = await setup(t, { watching: true });
      c.setHolds([]);
      await c.start();
      const hold = c.gate(stage);
      c.setHolds([run]);
      c.event();
      const working = c.tick(25);
      await hold.entered;

      c.setHolds([wait]);
      c.event();
      const deadline = [...c.timers].find(timer => timer.ms === 25);
      assert.ok(deadline);
      for (let i = 0; i < 20; i++) c.event("journal.jsonl", "change");
      assert.deepEqual([...c.timers].filter(timer => timer.ms === 25), [deadline]);
      const queued = order.map(kind => c.tick(kind === "watch" ? 25 : 5000));
      c.setHolds([wait, run]);
      assert.equal(c.holdsReads(), 2);
      hold.release();
      await Promise.all([working, ...queued]);
      assert.equal(c.holdsReads(), 3);
      assert.deepEqual(c.latest().runs.map(item => item.id), [wait.id, run.id]);
      assert.deepEqual(c.publications.map(value => value.runs.length), stage === "set" ? [0, 1, 2] : [0, 2]);
      assert.equal([...c.timers].filter(timer => timer.ms === 5000).length, 1);
    });
  }
}

for (const stage of ["get", "set"]) {
  test(`explicit action revalidates holds across an in-flight store ${stage}`, async t => {
    const c = await setup(t);
    c.setHolds([wait]);
    const hold = c.gate(stage);
    const checking = c.read();
    await hold.entered;
    c.setHolds([{ ...wait, state: "running", admitted: wall }]);
    const stillChecking = c.read();
    hold.release();
    const both = await Promise.all([checking, stillChecking]);
    assert.deepEqual(both.map(value => value.runs[0].state), ["running", "running"]);
    assert.equal(c.latest().runs[0].state, "running");
    assert.deepEqual(c.publications.map(value => value.runs[0].state), stage === "set" ? ["waiting", "running"] : ["running"]);
  });
}

test("pace recovers a missing and a lost watcher without polling early on the host minute", async t => {
  const c = await setup(t, { watching: true, exists: false, pace: 9 });
  await c.start();
  assert.deepEqual(c.latest().runs, []);
  fs.mkdirSync(c.load);
  c.setHolds([wait]);
  await c.start();
  assert.deepEqual(c.latest().runs, []);
  await c.tick(9000);
  assert.deepEqual(c.latest().runs, [wait]);
  c.watcherError();
  c.setClock(wall + 59_999);
  await c.tick(9000);
  assert.equal(c.publications.length, 2);
  c.setClock(wall + 60_000);
  c.event();
  await c.tick(25);
  assert.equal(c.latest().at, wall + 60_000);
  assert.equal(c.publications.length, 3);
});

const asked = record("wait", { ...wait, id: "old41" }, wall - 10_000)
  + record("wait", wait, wait.joined)
  + record("exited", run, wall - 2_000);
const blocked = free => record("blocked", wait, wall - 1_000, { capacity: { cpu: free, memoryBytes: 2 ** 30 } });

test("history changing during every store read does not block fresh holds or the heartbeat", async t => {
  const c = await setup(t, { watching: true });
  c.setHolds([wait]);
  c.writeJournal(blocked(1));
  c.onGet(() => fs.appendFileSync(c.journal, record("release", run, wall - 2_000)));
  await c.start();
  assert.deepEqual(c.latest().runs, [wait]);
  c.setClock(wall + 60_000);
  await c.tick(5000);
  assert.deepEqual(c.latest(), { at: wall + 60_000, runs: [wait] });
  const admitted = { ...wait, state: "running", admitted: wall + 60_000 };
  c.setHolds([admitted]);
  const before = c.holdsReads();
  assert.deepEqual((await c.read()).runs, [admitted]);
  assert.equal(c.holdsReads(), before + 1);
  assert.deepEqual(c.publications.map(value => value.runs), [[wait], [wait], [admitted]]);
});

for (const stage of ["get", "set"]) {
  test(`startup reports a store ${stage} failure and pending watcher work still runs`, async t => {
    const c = await setup(t, { watching: true });
    c.setHolds([wait]);
    const hold = c.gate(stage);
    const startup = c.start();
    await hold.entered;
    c.setHolds([wait, run]);
    c.event();
    const pending = c.tick(25);
    const rejected = assert.rejects(startup, /store is unavailable/);
    hold.reject(new Error("store is unavailable"));
    await rejected;
    await pending;
    assert.deepEqual(c.latest().runs, [wait, run]);
    assert.equal(c.publications.length, 1);
  });
}

test("cache agrees with fresh facts on rotation, changed holds, future and partial records, and clock reversal", async t => {
  const c = await setup(t);
  c.setHolds([wait, run]);
  c.writeJournal(asked + blocked(1));
  const expectedWait = {
    ...wait, tries: 2, firstAsked: wall - 10_000,
    block: { at: wall - 1_000, free: { cpu: 1, memoryBytes: 2 ** 30 } },
  };
  const exited = { ...run, exitedAt: wall - 2_000 };
  // Keep both nanosecond fields identical across reads, including a rewrite within the same tick.
  const sameTick = { mtimeNs: 1_797_508_735_012_345_678n, ctimeNs: 1_797_508_735_012_345_678n };
  c.setStamp(sameTick);
  assert.deepEqual((await c.read()).runs, [expectedWait, exited]);
  assert.equal(c.parsedEvents(), 4);
  assert.deepEqual((await c.read()).runs, [expectedWait, exited]);
  assert.equal(c.parsedEvents(), 4);
  const signature = async () => {
    const { dev, ino, size, mtimeNs, ctimeNs } = await files.stat(c.journal, { bigint: true });
    return { dev, ino, size, mtimeNs, ctimeNs };
  };
  const original = await signature();
  const changedWait = { ...expectedWait, block: { ...expectedWait.block, free: { cpu: 0, memoryBytes: 2 ** 30 } } };
  c.writeJournal(asked + blocked(0));
  assert.deepEqual(await signature(), original);
  assert.deepEqual((await c.read()).runs, [changedWait, exited]);
  assert.equal(c.parsedEvents(), 8);

  fs.writeFileSync(c.journal + ".new", asked + blocked(0));
  fs.renameSync(c.journal + ".new", c.journal);
  const rotated = await signature();
  assert.notEqual(rotated.ino, original.ino);
  assert.deepEqual(rotated, { ...original, ino: rotated.ino });
  assert.deepEqual((await c.read()).runs, [changedWait, exited]);
  assert.equal(c.parsedEvents(), 12);
  c.writeJournal(asked + blocked(1));
  assert.deepEqual((await c.read()).runs, [expectedWait, exited]);
  c.setHolds([run, wait]);
  assert.deepEqual((await c.read()).runs, [exited, expectedWait]);

  const future = record("admit", { ...wait, id: "early" }, wall + 2_000);
  const additionalAsk = record("wait", wait, wall + 3_000);
  c.writeJournal(asked + blocked(0) + future + additionalAsk.slice(0, -2));
  assert.deepEqual((await c.read()).runs, [exited, changedWait]);
  const partialReads = c.parsedEvents();
  assert.deepEqual((await c.read()).runs, [exited, changedWait]);
  assert.ok(c.parsedEvents() > partialReads, "a partial record requires a fresh parse");
  fs.appendFileSync(c.journal, additionalAsk.slice(-2));
  const { block, ...beforeFuture } = changedWait;
  assert.deepEqual((await c.read()).runs, [exited, beforeFuture]);
  c.setClock(wall + 4_000);
  assert.deepEqual((await c.read()).runs, [exited, wait]);
  c.setClock(wall - 1_500);
  assert.deepEqual((await c.read()).runs, [exited, beforeFuture]);
  c.setHolds([]);
  const count = c.tailReads.length;
  assert.deepEqual((await c.read()).runs, []);
  assert.equal(c.tailReads.length, count);
  fs.unlinkSync(c.journal);
  c.setHolds([wait]);
  assert.deepEqual((await c.read()).runs, [wait]);
  fs.writeFileSync(join(c.load, "holds.json"), "not json");
  assert.deepEqual(await c.read(), { at: wall - 1500, unreadable: true });
});

test("a slow tail read cannot publish an older queue after a newer explicit read", async t => {
  const c = await setup(t);
  c.setHolds([wait]);
  const futureBlock = { at: wall + 1_000, free: { cpu: 1, memoryBytes: 2 ** 30 } };
  c.writeJournal(record("blocked", wait, futureBlock.at, { capacity: futureBlock.free }));
  const slow = c.gate("close");
  const old = c.read();
  await slow.entered;
  c.setClock(wall + 2_000);
  assert.deepEqual((await c.read()).runs, [{ ...wait, block: futureBlock }]);
  slow.release();
  await old;
  assert.deepEqual(c.publications.map(value => value.runs), [[{ ...wait, block: futureBlock }]]);
});

test("a rotated oversized journal reads only its last MiB", async t => {
  const c = await setup(t);
  c.setHolds([wait]);
  c.writeJournal(asked + blocked(0));
  await c.read();
  c.tailReads.length = 0;
  const limit = 1024 * 1024;
  const history = Array.from({ length: 6_500 }, (_, i) => record("release", {
    ...run, id: `8aec234a-5ce9-4296-a11a-${String(i).padStart(12, "0")}`,
  }, wall - 20_000 + i, { readings: 6, peakBytes: 475_009_024 }));
  const bytes = blocked(1) + history.join("") + asked + blocked(0);
  fs.writeFileSync(c.journal + ".new", bytes);
  fs.renameSync(c.journal + ".new", c.journal);
  const result = await c.read();
  assert.deepEqual(result.runs[0].block, { at: wall - 1_000, free: { cpu: 0, memoryBytes: 2 ** 30 } });
  assert.equal(c.tailReads.reduce((sum, read) => sum + read.bytesRead, 0), limit);
  assert.equal(c.tailReads[0].position, BigInt(Buffer.byteLength(bytes) - limit));
});

// Asked for as part of making the queue panel faster: a save during a background read gets one read at once.
// It never leads to another and is not made within 100 ms of a publication, which bounds the cost.
const queue = version => [{ ...wait, id: `v${version}` }];
const ids = reading => reading.runs.map(item => item.id);

// Every read finds that holds.json was saved again after it read it. The saves stop after ten, so a read that
// keeps starting itself fails the count instead of running without end.
function saveDuringEveryRead(c) {
  let version = 100;
  c.holdReads(() => {
    if (version < 110) c.setHolds(queue(++version));
  });
}

async function idle(t) {
  const c = await setup(t, { watching: true });
  c.setHolds(queue(0));
  await c.start();
  c.setElapsed(1_000);
  return c;
}

const notify = c => {
  c.event();
  return c.tick(25);
};

test("a save during a background read starts one re-read at once, which publishes it", async t => {
  const c = await idle(t);
  let saved = false;
  c.holdReads(() => {
    if (!saved) c.setHolds(queue(2));
    saved = true;
  });
  c.setHolds(queue(1));
  const before = c.holdsReads();
  await notify(c);
  assert.equal(c.holdsReads(), before + 2);
  assert.deepEqual(c.publications.map(ids), [["v0"], ["v2"]]);
  assert.deepEqual([...c.timers].map(timer => timer.ms), [5000]);
});

test("a first read thrown away before anything was published is re-read without a notification", async t => {
  const c = await setup(t, { watching: true });
  c.setHolds(queue(0));
  let saved = false;
  c.holdReads(() => {
    if (!saved) c.setHolds(queue(1));
    saved = true;
  });
  await c.start();
  assert.equal(c.holdsReads(), 2);
  // The pace check joins the reads still running, so they have finished when it returns.
  await c.tick(5000);
  assert.deepEqual(c.publications.map(ids), [["v1"]]);
});

test("a re-read that is thrown away starts no further read until the next notification", async t => {
  const c = await idle(t);
  saveDuringEveryRead(c);
  const before = c.holdsReads();
  await notify(c);
  assert.equal(c.holdsReads(), before + 2);
  await notify(c);
  assert.equal(c.holdsReads(), before + 4);
  assert.deepEqual(c.publications.map(ids), [["v0"]]);
});

test("a read thrown away within 100 ms of a publication waits for the next notification", async t => {
  const c = await idle(t);
  // The pace check finds the stored queue still current, which is a publication that writes nothing.
  await c.tick(5000);
  assert.equal(c.publications.length, 1);
  saveDuringEveryRead(c);
  const before = c.holdsReads();
  c.setElapsed(1_099);
  await notify(c);
  assert.equal(c.holdsReads(), before + 1);
  c.setElapsed(1_100);
  await notify(c);
  assert.equal(c.holdsReads(), before + 3);
});

test("an explicit read retries for itself and never starts a re-read", async t => {
  const c = await idle(t);
  saveDuringEveryRead(c);
  const before = c.holdsReads();
  assert.deepEqual(await c.read(), { at: wall, unreadable: true });
  // Its own three attempts and nothing else.
  assert.equal(c.holdsReads(), before + 3);
  assert.deepEqual(c.publications.map(ids), [["v0"]]);
});

test("every order of saves, notifications, read ends, explicit reads and 100 ms waits keeps the re-read rules", async t => {
  const c = await idle(t);
  const steps = ["save", "notify", "finish", "explicit", "explicitDuringSave", "wait"];
  const length = 5;
  let held, arrived, loop, explicit, savedVersion = 0;
  const save = () => c.setHolds(queue(++savedVersion));
  c.holdReads(() => {
    if (explicit) return explicit();
    return new Promise(release => {
      held = release;
      arrived();
    });
  });
  const nextRead = () => new Promise(resolve => { arrived = resolve; });

  // A bounded check: every order of these steps up to the length runs on the real server, and after each step
  // its reads and publications are compared with the rules below, written apart from it: one read at a time,
  // one refresh waiting, and a re-read only after a first read was thrown away with nothing published for 100 ms.
  let version = 0, time = 1_000, publishedAt = 0, stored = 0;
  let reading, waiting, reads = c.holdsReads();
  const written = [];
  const publish = seen => {
    publishedAt = time;
    if (seen !== stored) written.push(stored = seen);
  };
  const begin = reread => {
    reading = { seen: version, reread, outdated: false };
    reads++;
  };
  const rules = {
    save() { version++; },
    notify() {
      if (reading) waiting = { reread: false };
      else begin(false);
    },
    finish() {
      if (!reading) return;
      const done = reading;
      reading = undefined;
      if (done.outdated) {
        // A newer explicit read already published.
      } else if (done.seen === version) publish(version);
      else if (!done.reread && time - publishedAt >= 100) waiting ??= { reread: true };
      if (waiting) {
        begin(waiting.reread);
        waiting = undefined;
      }
    },
    explicit() {
      reads++;
      publish(version);
      if (reading) reading.outdated = true;
    },
    explicitDuringSave() {
      // Its first attempt is thrown away and its second publishes.
      reads++;
      version++;
      rules.explicit();
    },
    wait() { time += 100; },
  };
  const explicitRead = async during => {
    explicit = during;
    await c.read();
    explicit = undefined;
  };
  const server = {
    save,
    async notify() {
      const next = nextRead();
      const busy = !!held;
      const working = notify(c);
      if (busy) return;
      loop = working;
      await Promise.race([next, loop]);
    },
    async finish() {
      if (!held) return;
      const next = nextRead();
      const release = held;
      held = undefined;
      release();
      await Promise.race([next, loop]);
    },
    explicit: () => explicitRead(() => {}),
    explicitDuringSave() {
      let saved = false;
      return explicitRead(() => {
        if (!saved) save();
        saved = true;
      });
    },
    wait() {},
  };

  let publications = c.publications.length;
  async function step(name, order) {
    rules[name]();
    c.setElapsed(time);
    await server[name]();
    const seen = c.publications.slice(publications).map(value => Number(value.runs[0].id.slice(1)));
    publications = c.publications.length;
    const expected = written.splice(0);
    if (c.holdsReads() !== reads || String(seen) !== String(expected) || !!held !== !!reading) {
      assert.fail(`after ${order.join(", ")}: reads ${c.holdsReads()} of ${reads}, published [${seen}] of [${expected}]`);
    }
  }
  for (let n = 0; n < steps.length ** length; n++) {
    const order = Array.from({ length }, (_, i) => steps[Math.floor(n / steps.length ** i) % steps.length]);
    for (let i = 0; i < order.length; i++) await step(order[i], order.slice(0, i + 1));
    while (reading) await step("finish", [...order, "finish"]);
    time += 1_000;
    c.setElapsed(time);
  }
});
