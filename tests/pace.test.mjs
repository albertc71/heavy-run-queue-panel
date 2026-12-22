import assert from "node:assert/strict";
import { mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LINE_KEY } from "../line.ts";
import { DEFAULT_SECONDS, PACE_KEY, paceSeconds } from "../words.ts";

// A server binds its queue folder on import. Leave the load folder absent so it never watches a live queue.
async function clock(t, initial) {
  const folder = mkdtempSync(join(tmpdir(), "queue-pace-"));
  t.after(() => rmdirSync(folder));
  // Unlike its queue folder, the server looks up the queue receiver's settings on every background run, and a run can
  // outlast its test. This stays set so that none of them reads the receiver installed for this account.
  process.env.XDG_CONFIG_HOME = folder;
  const previous = process.env.INFINITARY_DATA;
  process.env.INFINITARY_DATA = folder;
  let server;
  try {
    server = await import(`../server.ts?clock=${encodeURIComponent(t.name)}`);
  } finally {
    if (previous === undefined) delete process.env.INFINITARY_DATA;
    else process.env.INFINITARY_DATA = previous;
  }
  const values = new Map([[PACE_KEY, initial]]);
  let reads = 0;
  const context = {
    db: {
      get: async key => {
        if (key === LINE_KEY) reads++;
        return values.get(key);
      },
      set: async (key, value) => values.set(key, JSON.parse(JSON.stringify(value))),
    },
    log() {},
  };
  const timers = new Set();
  t.mock.method(globalThis, "setTimeout", (run, ms) => {
    const timer = { run, ms };
    timers.add(timer);
    return timer;
  });
  t.mock.method(globalThis, "clearTimeout", timer => timers.delete(timer));
  t.mock.method(Date, "now", () => 123456789);
  return {
    save: seconds => server.actions.pace({ seconds }, context),
    background: () => server.background.line.run(context),
    saved: () => values.get(PACE_KEY),
    reads: () => reads,
    tick: async expected => {
      assert.equal(timers.size, 1);
      const [timer] = timers;
      assert.equal(timer.ms, expected);
      timers.delete(timer);
      await timer.run();
    },
  };
}

test("a missing setting starts at five seconds and the earlier millisecond presets still load", async t => {
  assert.equal(DEFAULT_SECONDS, 5);
  const c = await clock(t);
  await c.background();
  assert.equal(c.reads(), 1);
  await c.tick(5000);
  assert.equal(c.reads(), 2);
  for (const seconds of [5, 15, 30, 60]) assert.equal(paceSeconds(seconds * 1000), seconds);
});

test("invalid seconds cannot replace the saved interval or restart its timer", async t => {
  const c = await clock(t, 30000);
  await c.background();
  for (const value of [undefined, null, "", "5", NaN, Infinity, -Infinity, 0, -0.1]) {
    await assert.rejects(c.save(value), /above 0/);
    assert.equal(c.saved(), 30000);
  }
  await c.tick(30000);
  assert.equal(c.reads(), 2);
});

test("a positive interval in seconds comes back unchanged after save and reload", async t => {
  const c = await clock(t);
  let seed = 337;
  const next = () => seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  for (let i = 0; i < 10000; i++) {
    const seconds = (1 + next() / 2 ** 32) * 2 ** (next() % 2098 - 1074);
    await c.save(seconds);
    assert.equal(paceSeconds(c.saved()), seconds);
  }
});

test("a new interval replaces the timer, even across minute callbacks and Node’s timeout limit", async t => {
  const c = await clock(t, { seconds: 90 });
  await c.background();
  await c.background();
  assert.equal(c.reads(), 1);
  await c.tick(90000);
  assert.equal(c.reads(), 2);
  await c.save(2.5);
  await c.tick(2500);
  assert.equal(c.reads(), 3);
  await c.save(2147484);
  await c.tick(2147483647);
  assert.equal(c.reads(), 3);
  await c.tick(353);
  assert.equal(c.reads(), 4);
  await c.save(Number.MAX_VALUE);
  await c.tick(2147483647);
  assert.equal(c.reads(), 4);
  await c.save(Number.MIN_VALUE);
  await c.tick(1);
  assert.equal(c.reads(), 5);
});
