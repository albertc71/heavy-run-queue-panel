import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryOwnerActions } from "../server.ts";

// The optional split must not read cgroups while disabled, and closing cancels an active read.
test("the server gates reads and aborts an in-flight read on close", async () => {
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
  }, { platform: "linux", home: "", env: {}, uid: 1000, root: "/" });
  const writes = [];
  const context = { db: { get: async () => ({ showMemoryOwners: enabled }), set: async (...args) => writes.push(args), delete: async (...args) => writes.push(args) }, log() {} };
  const request = { id: "rail-view", surface: "rail" };
  assert.equal(await actions.memoryOwners(request, context), null);
  assert.equal(calls, 0);
  enabled = true;
  const pending = actions.memoryOwners(request, context);
  await entered;
  assert.equal(calls, 1);
  actions.memoryOwnersClose(request.id);
  assert.equal(signalSeen.aborted, true);
  assert.equal(await pending, null);
  assert.deepEqual(writes, []);

  let answer;
  const slowContext = { db: { get: () => new Promise((resolve) => { answer = resolve; }) }, log() {} };
  const waiting = actions.memoryOwners(request, slowContext);
  actions.memoryOwnersClose(request.id);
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
    assert.deepEqual(await actions.memoryOwners({ id: "list-view", surface: "list" }, context), { unavailable: "The memory breakdown works only on Linux." });
  }
  assert.equal(calls, 0);
});

// The saved setting gates every requested read, even across repeated changes.
test("bounded check: disabled surfaces never start a scope read", async () => {
  const events = ["read", "disable", "enable", "close"];
  for (let number = 0; number < 256; number++) {
    let enabled = false;
    let reads = 0;
    const context = { db: { get: async () => ({ showMemoryOwners: enabled }) }, log() {} };
    const actions = createMemoryOwnerActions(async () => { reads++; return { crew: {}, infinitary: 0, apps: 0 }; }, { platform: "linux", home: "", env: {}, uid: 1000, root: "/" });
    let choices = number;
    for (let step = 0; step < 4; step++) {
      const event = events[choices % events.length];
      choices = Math.floor(choices / events.length);
      if (event === "read") {
        const before = reads;
        await actions.memoryOwners({ id: "rail-view", surface: "rail" }, context);
        assert.equal(reads - before, enabled ? 1 : 0, `Sequence ${number}, step ${step}`);
      } else if (event === "disable") enabled = false;
      else if (event === "enable") enabled = true;
      else actions.memoryOwnersClose("rail-view");
    }
  }
});

// The split explains when Linux cgroup counters cannot be read.
test("an unreadable Linux cgroup returns an explanation", async () => {
  const context = { db: { get: async () => ({ showMemoryOwners: true }) }, log() {} };
  const actions = createMemoryOwnerActions(async () => { throw new Error("unreadable"); }, { platform: "linux", home: "", env: {}, uid: 1000, root: "/" });
  assert.deepEqual(await actions.memoryOwners({ id: "rail-view", surface: "rail" }, context), { unavailable: "The memory breakdown could not be read on this computer." });
});
