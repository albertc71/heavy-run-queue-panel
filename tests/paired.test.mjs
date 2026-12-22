import assert from "node:assert/strict";
import { mkdir, readFile, readdir, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { save } from "../helper/receive-queue.mjs";
import { SIGNAL_KEY, nativeQueues, parseMessage, signalOf } from "../paired.ts";
import { createPairedServer } from "../paired.server.ts";
import { pairedCaveat, queueCountLabel } from "../words.ts";
import { GB, RECEIVED_AT, connection, homeFolder, message, running, serverContext, waiting } from "./paired-fixtures.mjs";

// Another computer's queue: what a sender may send, what the home saves and what the panel's server answers.
// The paired view's accepted plan is the source of each rule unless a test names another one.
// How long a queue counts as current, and which of two connections wins, are checked in paired.machine.test.mjs.

const MAC = "mac-b3f1";
const WINDOWS = "win_77c0";
/** A receiver that should have ended the connection would otherwise keep its test waiting for good. */
const ENDS = { timeout: 10_000 };

/** The home's panel server a moment after a queue arrived. */
async function serverWith(t, queues, { computers = Object.keys(queues), after = 1_000 } = {}) {
  const home = await homeFolder(t);
  await home.receiver({ computers });
  for (const [id, sent] of Object.entries(queues)) await save(home.paths.queues, id, parseMessage(sent), () => RECEIVED_AT);
  const { context, store, writes } = serverContext();
  const server = createPairedServer(home.place, () => RECEIVED_AT + after);
  return { home, store, writes, read: (computerId) => server.read({ computerId }, context) };
}

// Plan: "Show the paired computer's own running and waiting runs", with wait and run times that are right on the home.
test("a chosen computer's queue comes with its own runs, their times moved to the home's clock", async (t) => {
  const hourBehind = RECEIVED_AT - 3_600_000;
  const { read } = await serverWith(t, { [MAC]: message(hourBehind) });
  const { queue } = await read(MAC);
  assert.equal(queue.status, "live");
  assert.deepEqual(queue.runs, [running("r1", "MILL-71", RECEIVED_AT), waiting("w1", "MILL-72", RECEIVED_AT)]);
});

// Plan: running and waiting counts in every row of the computer menu, and none for a computer whose queue is not there.
test("every allowed computer gets its own counts, and one that sent nothing gets none", async (t) => {
  const none = message(RECEIVED_AT, { runs: [] });
  const { read } = await serverWith(t, { [MAC]: message(RECEIVED_AT), [WINDOWS]: none }, { computers: [MAC, WINDOWS, "linux-9"] });
  const { configured, counts } = await read(null);
  assert.equal(configured, true);
  assert.deepEqual(counts, [
    { id: MAC, status: "live", running: 1, waiting: 1, remainingMs: 24_000 },
    { id: WINDOWS, status: "live", running: 0, waiting: 0, remainingMs: 24_000 },
    { id: "linux-9", status: "waiting", remainingMs: 0 },
  ]);
});

// Plan: explicit notices for each state, never "No heavy runs" for a queue that could not be read.
for (const [sent, status, listed] of [
  [{ state: "incomplete" }, "incomplete", true],
  [{ verified: false }, "last-saved", true],
  [{ state: "incomplete", verified: false }, "last-saved-incomplete", true],
  [{ state: "unreadable", runs: [] }, "unreadable", false],
  [{ state: "command-off", runs: [] }, "command-off", false],
]) {
  test(`a queue sent as ${JSON.stringify(sent)} is answered as ${status}${listed ? "" : ", without an empty list of runs"}`, async (t) => {
    const { read } = await serverWith(t, { [MAC]: message(RECEIVED_AT, sent) });
    const { queue, counts } = await read(MAC);
    assert.equal(queue.status, status);
    assert.equal(queue.runs?.length, listed ? 2 : undefined);
    assert.equal(counts[0].running, listed ? 1 : undefined);
  });
}

// Plan: a queue that is not known to be whole says so and is never an empty one, also while its Infinitary is closed.
test("a last saved queue that is not whole says both, and never that there were no heavy runs", async (t) => {
  const { read } = await serverWith(t, { [WINDOWS]: message(RECEIVED_AT, { state: "incomplete", verified: false, runs: [] }) });
  const { queue: { status }, counts: [count] } = await read(WINDOWS);
  assert.equal(pairedCaveat({ status, label: "Office PC", why: "not-running", none: true }),
    "Last saved: Infinitary isn’t running on Office PC. The queue may be missing runs or still show ended ones.");
  assert.equal(queueCountLabel(count), "last saved 0 run · 0 wait, incomplete");
});

// Plan: HERQ's store holds only a small signal, under 1 KiB, and never a queue.
test("the store gets one small signal without runs, and only when what a window draws changed", async (t) => {
  const home = await homeFolder(t);
  await home.receiver({ computers: [MAC] });
  const { context, writes } = serverContext();
  const server = createPairedServer(home.place, () => RECEIVED_AT + 1_000);
  await save(home.paths.queues, MAC, message(RECEIVED_AT), () => RECEIVED_AT);
  await server.read({ computerId: MAC }, context);
  await save(home.paths.queues, MAC, { ...message(RECEIVED_AT), seq: RECEIVED_AT + 500 }, () => RECEIVED_AT + 500);
  await server.read({ computerId: MAC }, context);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].key, SIGNAL_KEY);
  assert.deepEqual(writes[0].value.computers, [[MAC, "live", 1, 1]]);
  await save(home.paths.queues, MAC, message(RECEIVED_AT + 900, { runs: [] }), () => RECEIVED_AT + 900);
  await server.read({ computerId: MAC }, context);
  assert.deepEqual(writes[1].value.computers, [[MAC, "live", 0, 0]]);
  assert.ok(writes[1].value.revision > writes[0].value.revision);
});

test("the signal stays under 1 KiB with the longest ids a home can allow", () => {
  const counts = Array.from({ length: 40 }, (_, index) => ({ id: `${index}`.padEnd(64, "x"), status: "last-saved", running: 999, waiting: 999, remainingMs: 1 }));
  const signal = signalOf(RECEIVED_AT, counts);
  assert.ok(Buffer.byteLength(JSON.stringify(signal)) <= 1_000);
  assert.ok(signal.computers.length >= 8);
});

// Brief: "Show nothing new to people with one computer or on the home's own queue."
test("a home without a receiver writes nothing, and a signal left by an earlier one is removed once", async (t) => {
  const { place } = await homeFolder(t);
  const fresh = serverContext();
  const server = createPairedServer(place, () => RECEIVED_AT);
  await server.follow(fresh.context);
  assert.deepEqual(await server.read({ computerId: null }, fresh.context), { configured: false, counts: [] });
  assert.deepEqual(fresh.writes, []);

  const left = serverContext({ [SIGNAL_KEY]: signalOf(1, []) });
  const later = createPairedServer(place, () => RECEIVED_AT);
  await later.follow(left.context);
  await later.follow(left.context);
  assert.deepEqual(left.writes, [{ key: SIGNAL_KEY, deleted: true }]);
});

// Plan: prefer the queue Infinitary shares itself once panels are given it, so the helper can go away.
test("a queue Infinitary shares is read from the computer's reading, and a queue it cannot vouch for is last saved", () => {
  const load = (status) => ({
    status,
    runs: [
      { id: "a", taskId: "MILL-71", state: "running", demand: { cpu: 6, memoryBytes: 8 * GB }, ageMs: 90_000, runningMs: 60_000 },
      { id: "b", taskId: "MILL-72", state: "waiting", demand: { cpu: 4, memoryBytes: 6 * GB }, ageMs: 30_000 },
    ],
  });
  const partly = load("unknown");
  delete partly.runs[1].demand;
  const queues = nativeQueues({ computers: [
    { computerId: MAC, load: load("fresh") }, { computerId: WINDOWS, load: load("unknown") }, { computerId: "partly", load: partly }, { computerId: "old" },
  ] }, RECEIVED_AT, new Map());
  assert.deepEqual([...queues.keys()], [MAC, WINDOWS, "partly"]);
  assert.deepEqual(queues.get(MAC).runs, [running("a", "MILL-71", RECEIVED_AT), waiting("b", "MILL-72", RECEIVED_AT)]);
  assert.equal(queues.get(MAC).status, "live");
  assert.equal(queues.get(WINDOWS).status, "last-saved");
  assert.equal(queues.get("partly").status, "last-saved-incomplete");
});

// Finding from the Windows 11 proof: a second connection with the same key and a lower number replaced the newest
// queue with an empty one until the next reading.
test("a second connection cannot replace the newest queue with an older one", ENDS, async (t) => {
  const home = await homeFolder(t);
  await home.receiver({ computers: [MAC] });
  const folder = home.paths.queues;
  const first = connection(t, folder, MAC);
  assert.equal(await first.answer(), "ready 0");
  assert.equal(await first.send(message(RECEIVED_AT)), `ok ${RECEIVED_AT}`);

  const second = connection(t, folder, MAC);
  assert.equal(await second.answer(), `ready ${RECEIVED_AT}`);
  assert.equal(await second.send(message(RECEIVED_AT - 5_000, { runs: [] })), `old ${RECEIVED_AT}`);
  // Counting from one on each connection is what the proof's sender did.
  second.write(`${JSON.stringify(message(RECEIVED_AT, { seq: 1, runs: [] }))}\n`);
  assert.deepEqual(await second.closed, { code: 65, said: "message not understood" });

  assert.deepEqual(await readdir(folder), [`${MAC}.${RECEIVED_AT}.json`]);
  const saved = JSON.parse(await readFile(join(folder, `${MAC}.${RECEIVED_AT}.json`), "utf8"));
  assert.equal(saved.message.runs.length, 2);
  assert.equal((await first.end()).code, 0);
});

// Plan: a sender's key can only send its queue, at most 256 KiB at a time, into files only this account can read.
test("the receiver refuses a command, a message over 256 KiB and one it does not know", ENDS, async (t) => {
  const { paths } = await homeFolder(t);
  const asked = connection(t, paths.queues, MAC, { SSH_ORIGINAL_COMMAND: "cat .ssh/id_ed25519" });
  assert.deepEqual(await asked.closed, { code: 65, said: "this key can only send a queue" });

  for (const [text, said] of [
    ["x".repeat(256 * 1024 + 1), "message too large"],
    ["not a queue\n", "message not understood"],
    [`${JSON.stringify(message(RECEIVED_AT, { runs: [{ taskId: "MILL-71" }] }))}\n`, "message not understood"],
  ]) {
    const sender = connection(t, paths.queues, MAC);
    await sender.answer();
    sender.write(text);
    assert.deepEqual(await sender.closed, { code: 65, said });
  }
  assert.deepEqual(await readdir(paths.queues), []);
});

test("a received queue keeps only the fields the panel knows, in a file only this account can read", async (t) => {
  const { paths } = await homeFolder(t);
  const sender = connection(t, paths.queues, MAC);
  await sender.answer();
  const sent = message(RECEIVED_AT);
  await sender.send({ ...sent, computerId: WINDOWS, token: "extra", runs: sent.runs.map((run) => ({ ...run, command: "npm test", pid: 4242 })) });
  await sender.end();
  const [name] = await readdir(paths.queues);
  const path = join(paths.queues, name);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")).message, sent);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal((await stat(paths.queues)).mode & 0o777, 0o700);
});

// Plan: atomic writes. A receiver stopped halfway leaves a part of up to 256 KiB in storage that memory backs.
test("a part a stopped receiver left is cleared by the next connection, and one still being written stays", async (t) => {
  const { paths } = await homeFolder(t);
  const [old, fresh, other] = [`.${MAC}.old.part`, `.${MAC}.new.part`, `.${WINDOWS}.old.part`];
  await mkdir(paths.queues, { recursive: true });
  for (const name of [old, fresh, other]) await writeFile(join(paths.queues, name), "{");
  const hourAgo = Date.now() / 1_000 - 3_600;
  for (const name of [old, other]) await utimes(join(paths.queues, name), hourAgo, hourAgo);
  await connection(t, paths.queues, MAC).answer();
  assert.deepEqual((await readdir(paths.queues)).sort(), [fresh, other].sort());
});
