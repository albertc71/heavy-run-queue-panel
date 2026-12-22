import assert from "node:assert/strict";
import fs from "node:fs";
import promises, { appendFile, chmod, mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os, { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import test from "node:test";
import { createCollector, followLog, lineOf, readStatus, sendQueue, statusOf } from "../helper/queue-sender.mjs";
import { unpackFinished } from "../line.ts";
import { MESSAGE_LIMIT_BYTES, parseMessage } from "../paired.ts";
import { cleanUp } from "./clean-up.mjs";
import { infinitary, readText, until } from "./helper-fixtures.mjs";
import { GB, MIN, exited, admit, release, text, wait } from "./journal-fixtures.mjs";
import { RECEIVE_QUEUE } from "./paired-fixtures.mjs";

// The sender: what it reads of what Infinitary saves, and how it sends it. The accepted plan is the source of each rule.
// The connection itself runs over real SSH in helper-install.test.mjs.

const ID = "mac-b3f1";
const hold = (id, state, at, over = {}) => ({
  id, taskId: `MILL-${id}`, joined: at - 9 * MIN, state, demand: { cpu: 4, memoryBytes: 6 * GB }, ...(state === "running" ? { admitted: at - 8 * MIN } : {}), ...over,
});

async function sending(t) {
  const home = await mkdtemp(join(tmpdir(), "queue-sender-"));
  cleanUp(t, () => rm(home, { recursive: true, force: true }));
  return { home, files: await infinitary(home, ID) };
}

test("the sender reads runs, wait reasons and finished runs, and nothing else Infinitary saves", async (t) => {
  const { files } = await sending(t);
  const now = Date.now();
  await files.holds([hold("a", "running", now, { command: "npm test", pid: 77 }), hold("b", "waiting", now)]);
  await files.journal(text(
    { at: new Date(now - 9 * MIN).toISOString(), event: "wait", taskId: "MILL-b", hold: "b", demand: { cpu: 4, memoryBytes: 6 * GB }, ahead: 2, free: { cpu: 1, memoryBytes: 2 * GB } },
    admit("z", "MILL-9", now - 30 * MIN), exited("z", "MILL-9", now - 20 * MIN, 3 * GB), release("z", "MILL-9", now - 20 * MIN, 3 * GB),
  ));
  const queue = await createCollector(files.data)(now);
  assert.equal(queue.state, "ok");
  assert.equal(queue.verified, true);
  assert.deepEqual(queue.runs.map(({ id, state }) => [id, state]), [["a", "running"], ["b", "waiting"]]);
  assert.doesNotMatch(JSON.stringify(queue), /npm test|"pid"/);
  assert.deepEqual(unpackFinished(queue.finished).runs.map(({ taskId, peakBytes }) => [taskId, peakBytes]), [["MILL-9", 3 * GB]]);
});

test("a missing queue file is an empty queue, a broken one is unreadable, and a stopped Infinitary is not vouched for", async (t) => {
  const { files } = await sending(t);
  const collect = createCollector(files.data);
  assert.deepEqual(await collect(), { state: "ok", verified: true, runs: [] });
  for (const text of ['[{"taskId":"MILL-1"}]', '[{"taskId":']) {
    await writeFile(join(files.load, "holds.json"), text);
    assert.deepEqual(await collect(), { state: "unreadable", verified: true, runs: [] }, text);
  }
  await files.holds([hold("a", "running", Date.now())]);
  // No process has this number: Linux and macOS stop well below it.
  await files.lock(99_999_999);
  const saved = await collect();
  assert.equal(saved.verified, false);
  assert.equal(saved.runs.length, 1);
});

// Asked for: a reader of the sender's status never takes a half-written file for what the sender said. Every number of
// written bytes is tried, from none to all but one, and the rest follows right after the reader's first look.
test("a status met at any point of its writing is read whole", async (t) => {
  const { home } = await sending(t);
  const cases = [
    { state: "connected", at: 1797926738939 },
    { state: "retrying", at: 1797926738939, said: "ssh: connect to host 192.168.1.20 port 28722: Connexion refusée" },
  ].flatMap((status, index) => {
    const whole = Buffer.from(JSON.stringify(status));
    return Array.from(whole, (_, written) => ({ status, whole, written, folder: join(home, `${index}-${written}`) }));
  });
  const rest = new Map(cases.map(({ folder, whole }) => [statusOf(folder), whole]));
  for (const { folder, whole, written } of cases) {
    await mkdir(folder);
    await writeFile(statusOf(folder), whole.subarray(0, written));
  }
  const { readFile } = promises;
  promises.readFile = async (path, ...options) => {
    const found = await readFile(path, ...options);
    const whole = rest.get(path);
    if (rest.delete(path)) await writeFile(path, whole);
    return found;
  };
  syncBuiltinESMExports();
  cleanUp(t, () => {
    promises.readFile = readFile;
    syncBuiltinESMExports();
  });
  assert.deepEqual(await Promise.all(cases.map(({ folder }) => readStatus(folder))), cases.map(({ status }) => status));
  assert.equal(rest.size, 0);
});

test("a queue over 256 KiB gives up its finished runs first, then its last runs, and says so", () => {
  const at = Date.parse("2026-01-15T12:30:00.000Z");
  const run = (index) => hold(`${index}`.padStart(80, "0"), index < 20 ? "running" : "waiting", at);
  const finished = { v: 1, window: "all", base: at, tasks: ["MILL-9"], sizes: [[1, GB]], runs: Array.from({ length: 900 }, (_, index) => [`f${index}`.padEnd(40, "x"), 0, 0, -index, 0, 1, 1, 1]) };
  const sent = (count) => {
    const line = lineOf({ state: "ok", verified: true, runs: Array.from({ length: count }, (_, index) => run(index)), finished }, at, at);
    assert.ok(line.endsWith("\n") && Buffer.byteLength(line) <= MESSAGE_LIMIT_BYTES + 1, `${count} runs take ${Buffer.byteLength(line)} bytes`);
    return parseMessage(JSON.parse(line));
  };
  assert.deepEqual([sent(10).finished !== undefined, sent(10).state], [true, "ok"]);
  assert.deepEqual([sent(950).finished, sent(950).state, sent(950).runs.length], [undefined, "ok", 950]);
  const cut = sent(3_000);
  assert.equal(cut.state, "incomplete");
  assert.ok(cut.runs.length > 900 && cut.runs.length < 3_000);
  assert.equal(cut.runs.filter((item) => item.state === "running").length, 20, "what runs now is kept");
});

/**
 * Puts a program named ssh first on the PATH that hands the queue to the home's receiver without a network. It keeps
 * the hosts it was asked for; a name ending in .local leads nowhere, and 192.0.2.66 has another host key. The home
 * refuses the first `refusals` tries of each address. The stand-in counts them itself: a key that the test added between
 * two tries would come too early or too late on a computer where programs start slowly.
 */
async function direct(t, home, { refusals = 0 } = {}) {
  const bin = join(home, "bin");
  const folder = join(home, "received");
  await mkdir(bin);
  await writeFile(join(bin, "ssh"), `#!/usr/bin/env bash
fail() { echo "$1" >&2; exit 255; }
host="\${@: -1}"; host="\${host#*@}"
echo "$host" >> "${home}/asked"
case "$host" in
  *.local) fail "ssh: Could not resolve hostname $host";;
  192.0.2.66) fail "Host key verification failed.";;
esac
[ -e "${home}/offline" ] && fail "connect to host: No route to host"
[ "$(grep -cFx "$host" "${home}/asked")" -le ${refusals} ] && fail "alex@$host: Permission denied (publickey)."
echo "Welcome"
exec "${process.execPath}" "${RECEIVE_QUEUE}" --folder "${folder}" ${ID}\n`);
  await chmod(join(bin, "ssh"), 0o755);
  const before = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${before}`;
  cleanUp(t, () => { process.env.PATH = before; });
  const names = () => readdir(folder).then((all) => all.filter((name) => name.endsWith(".json")), () => []);
  const asked = async () => (await readText(join(home, "asked"))).trim().split("\n");
  return { folder, asked, newest: async () => Math.max(0, ...(await names()).map((name) => Number(name.split(".")[1]))) };
}

test("a change reaches the home at once, and the sender says only when its connection changes", async (t) => {
  const { home, files } = await sending(t);
  const received = await direct(t, home);
  await files.holds([hold("a", "waiting", Date.now())]);
  const said = [];
  const stop = new AbortController();
  cleanUp(t, () => stop.abort());
  const config = { user: "alex", hosts: ["192.0.2.10"], port: 28722, data: files.data };
  await writeFile(join(home, "offline"), "");
  const done = sendQueue({ config, folder: home, stopped: stop.signal, tell: async ({ state, said: words }) => { said.push(words ? `${state}: ${words}` : state); } });
  await until(() => said.length);
  await rm(join(home, "offline"));
  assert.ok(await until(received.newest));
  const first = await received.newest();
  const began = Date.now();
  await files.holds([hold("a", "running", Date.now())]);
  assert.ok(await until(async () => await received.newest() > first));
  // Without the watch the next regular message is up to five seconds away.
  assert.ok(Date.now() - began < 2_000, `a change took ${Date.now() - began} ms`);
  stop.abort();
  await done;
  assert.deepEqual(said, ["retrying: connect to host: No route to host", "connected"]);
});

test("a sender whose clock was set back still replaces its last queue", async (t) => {
  const { home, files } = await sending(t);
  const received = await direct(t, home);
  await files.holds([]);
  const ahead = Date.now() + 3_600_000;
  await mkdir(received.folder);
  const older = { v: 1, seq: ahead, sampledAt: ahead, state: "ok", verified: true, runs: [] };
  await writeFile(join(received.folder, `${ID}.${ahead}.json`), JSON.stringify({ v: 1, receivedAt: Date.now(), message: older }));
  const stop = new AbortController();
  cleanUp(t, () => stop.abort());
  const done = sendQueue({ config: { user: "alex", hosts: ["192.0.2.10"], port: 28722, data: files.data }, folder: home, stopped: stop.signal, tell: async () => {} });
  assert.ok(await until(async () => await received.newest() > ahead));
  stop.abort();
  await done;
});

test("an address that leads nowhere holds back neither the one that works nor what it answered", async (t) => {
  const { home, files } = await sending(t);
  // The home's panel shows the refusal's next step, so the key is added there while the sender keeps trying.
  const received = await direct(t, home, { refusals: 2 });
  await files.holds([]);
  const said = [];
  const times = [];
  const stop = new AbortController();
  cleanUp(t, () => stop.abort());
  const config = { user: "alex", hosts: ["home.local", "192.0.2.10"], port: 28722, data: files.data };
  const done = sendQueue({ config, folder: home, stopped: stop.signal, tell: async ({ state, said: words }) => {
    said.push(words ? `${state}: ${words}` : state);
    times.push(performance.now());
  } });
  // The home saves a queue before the sender hears of it, so only the sender's own word ends the wait. The sender gives
  // each of the five answers 15 seconds, and pauses for three between its tries.
  await until(() => said.includes("connected"), 80_000);
  stop.abort();
  await done;
  assert.deepEqual(said, ["retrying: alex@192.0.2.10: Permission denied (publickey).", "connected"]);
  assert.deepEqual(await received.asked(), ["home.local", "192.0.2.10", "192.0.2.10", "192.0.2.10"]);
  assert.ok(await received.newest(), "the queue is at the home");
  const between = times[1] - times[0];
  assert.ok(between >= 2_000, `two more tries took ${Math.round(between)} ms, without a second's pause before each`);
});

test("another host key at one address is what the sender says, not the silence at the next", async (t) => {
  const { home, files } = await sending(t);
  const received = await direct(t, home);
  const said = [];
  const stop = new AbortController();
  cleanUp(t, () => stop.abort());
  const config = { user: "alex", hosts: ["192.0.2.66", "home.local"], port: 28722, data: files.data };
  const done = sendQueue({ config, folder: home, stopped: stop.signal, tell: async ({ state, said: words }) => { said.push(`${state}: ${words}`); } });
  assert.ok(await until(async () => (await received.asked()).length === 4));
  stop.abort();
  await done;
  assert.deepEqual(said, ["retrying: Host key verification failed."]);
});

/** Makes Node report Windows, and returns the name of every file and folder read, opened or watched from then on. */
function onWindows(t) {
  const seen = new Set();
  const before = { platform: os.platform, watch: fs.watch, ...promises };
  os.platform = () => "win32";
  fs.watch = (path, ...rest) => { seen.add(`watched ${basename(path)}`); return before.watch(path, ...rest); };
  for (const name of ["open", "readFile", "stat", "readdir"]) promises[name] = (path, ...rest) => { seen.add(basename(path)); return before[name](path, ...rest); };
  syncBuiltinESMExports();
  cleanUp(t, () => {
    os.platform = before.platform;
    fs.watch = before.watch;
    for (const name of ["open", "readFile", "stat", "readdir"]) promises[name] = before[name];
    syncBuiltinESMExports();
  });
  return seen;
}

test("on Windows the sender reads Infinitary's log each second and never its saved queue, which reading could stop", async (t) => {
  const { files } = await sending(t);
  const now = Date.now();
  await files.holds([hold("saved", "waiting", now)]);
  await files.journal(text(wait("a", "APP-1", now), { ...admit("a", "APP-1", now), running: 0 }));
  const seen = onWindows(t);
  const stop = new AbortController();
  const sent = [];
  let took;
  const send = async ({ queue }) => {
    const { finished, ...message } = await queue.collect();
    sent.push(message);
    if (sent.length === 2) return stop.abort();
    // The first reading counts as a change of its own.
    await queue.next(10_000);
    const began = Date.now();
    await appendFile(join(files.load, "journal.jsonl"), text(wait("b", "APP-2", began), { ...admit("b", "APP-2", began), running: 1 }));
    await queue.next(10_000);
    // The sender takes what `send` throws for a lost connection and tries again, so the check waits for its end.
    took = Date.now() - began;
  };
  await sendQueue({ config: { hosts: ["192.0.2.10"], data: files.data }, folder: files.data, stopped: stop.signal, tell: async () => {}, send });
  assert.deepEqual([sent[0].state, sent[0].verified, sent[0].runs.map(({ id }) => id)], ["ok", true, ["a"]]);
  assert.deepEqual([sent[1].state, sent[1].runs.map(({ id }) => id)], ["ok", ["a", "b"]]);
  assert.deepEqual([...seen].sort(), ["journal.jsonl", "running.lock"]);
  assert.ok(took < 3_000, `a change took ${took} ms`);
});

test("on Windows a trim while the home does not answer loses no run", async (t) => {
  const { files } = await sending(t);
  const now = Date.now();
  const last = { ...admit("b", "APP-2", now), running: 1 };
  await files.journal(text(wait("a", "APP-1", now), { ...admit("a", "APP-1", now), running: 0 }, wait("b", "APP-2", now)));
  onWindows(t);
  const log = followLog(files.data);
  cleanUp(t, log.close);
  await log.next(10_000);
  await appendFile(join(files.load, "journal.jsonl"), text(last));
  await log.next(10_000);
  const path = join(files.load, "journal.jsonl");
  await writeFile(`${path}.tmp`, text(last, release("b", "APP-2", now)));
  await rename(`${path}.tmp`, path);
  const { state, runs } = await log.collect();
  assert.deepEqual([state, runs.map(({ id }) => id)], ["ok", ["a"]]);
});
