import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryOwnerActions } from "../server.ts";

// The optional split must not read cgroups while disabled or closed.
test("the server gates reads and aborts an in-flight read on close", { skip: process.platform !== "linux" }, async () => {
  let enabled = false;
  let calls = 0;
  let started;
  const entered = new Promise((resolve) => { started = resolve; });
  let signalSeen;
  const actions = createMemoryOwnerActions(async (_path, signal) => {
    calls++;
    signalSeen = signal;
    started();
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  const context = { db: { get: async () => ({ showMemoryOwners: enabled }) }, log() {} };
  assert.equal(await actions.memoryOwnersOpen({ surface: "rail", paceMs: 5000 }, context), null);
  assert.equal(calls, 0);
  enabled = true;
  const id = await actions.memoryOwnersOpen({ surface: "rail", paceMs: 5000 }, context);
  assert.equal(typeof id, "string");
  assert.equal(calls, 0);
  const pending = actions.memoryOwners(id, context);
  await entered;
  assert.equal(calls, 1);
  actions.memoryOwnersClose(id);
  assert.equal(signalSeen.aborted, true);
  assert.equal(await pending, null);
  assert.equal(await actions.memoryOwners(id, context), null);
  assert.equal(calls, 1);
  const second = await actions.memoryOwnersOpen({ surface: "rail", paceMs: 5000 }, context);
  enabled = false;
  assert.equal(await actions.memoryOwners(second, context), null);
  assert.equal(calls, 1);

  enabled = true;
  const third = await actions.memoryOwnersOpen({ surface: "rail", paceMs: 5000 }, context);
  let answer;
  const slowContext = { db: { get: () => new Promise((resolve) => { answer = resolve; }) }, log() {} };
  const waiting = actions.memoryOwners(third, slowContext);
  actions.memoryOwnersClose(third);
  answer({ showMemoryOwners: true });
  assert.equal(await waiting, null);
  assert.equal(calls, 1);
});

// The split keeps the original figure on macOS and Windows without reading Linux cgroups.
test("unsupported platforms return an explanation without a cgroup read", async () => {
  let calls = 0;
  const reader = async () => { calls++; throw new Error("unexpected cgroup read"); };
  const context = { db: { get: async () => ({ showMemoryOwners: true }) }, log() {} };
  for (const platform of ["darwin", "win32"]) {
    const actions = createMemoryOwnerActions(reader, { platform, home: "", env: {}, uid: 1000, root: "/" });
    const id = await actions.memoryOwnersOpen({ surface: "list", paceMs: 5000 }, context);
    assert.deepEqual(await actions.memoryOwners(id, context), { unavailable: "Memory owners require Linux cgroup v2." });
    actions.memoryOwnersClose(id);
  }
  assert.equal(calls, 0);
});

// The optional split must not read owners while closed or disabled.
test("bounded check: only an enabled open session starts a scope read", async () => {
  const events = ["open", "read", "close", "disable", "enable"];
  for (let number = 0; number < 625; number++) {
    let enabled = false;
    let id = null;
    let reads = 0;
    const context = { db: { get: async () => ({ showMemoryOwners: enabled }) }, log() {} };
    const actions = createMemoryOwnerActions(async () => { reads++; return { crew: {}, infinitary: 0, apps: 0 }; }, { platform: "linux", home: "", env: {}, uid: 1000, root: "/" });
    let choices = number;
    for (let step = 0; step < 4; step++) {
      const event = events[choices % events.length];
      choices = Math.floor(choices / events.length);
      if (event === "open") {
        if (id) actions.memoryOwnersClose(id);
        id = await actions.memoryOwnersOpen({ surface: "rail", paceMs: 5000 }, context);
        assert.equal(id !== null, enabled);
      } else if (event === "read") {
        const before = reads;
        await actions.memoryOwners(id, context);
        assert.equal(reads - before, id && enabled ? 1 : 0, `Sequence ${number}, step ${step}`);
      } else if (event === "close" || event === "disable") {
        if (event === "disable") enabled = false;
        else actions.memoryOwnersClose(id);
        const before = reads;
        await actions.memoryOwners(id, context);
        assert.equal(reads, before, `Sequence ${number}, step ${step}`);
        id = null;
      } else enabled = true;
    }
    if (id) actions.memoryOwnersClose(id);
  }
});

// The split explains when Linux cgroup counters cannot be read.
test("an unreadable Linux cgroup returns an explanation", async () => {
  const context = { db: { get: async () => ({ showMemoryOwners: true }) }, log() {} };
  const actions = createMemoryOwnerActions(async () => { throw new Error("unreadable"); }, { platform: "linux", home: "", env: {}, uid: 1000, root: "/" });
  const id = await actions.memoryOwnersOpen({ surface: "rail", paceMs: 5000 }, context);
  assert.deepEqual(await actions.memoryOwners(id, context), { unavailable: "Linux cgroup memory readings are missing or unreadable." });
  actions.memoryOwnersClose(id);
});
