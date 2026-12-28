import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createCollector, lineOf } from "../helper/queue-sender.mjs";
import { save } from "../helper/receive-queue.mjs";
import { MESSAGE_LIMIT_BYTES, SEND_EVERY_MS, nextAskMs, parseMessage, useOf } from "../paired.ts";
import { createPairedServer } from "../paired.server.ts";
import { cleanUp } from "./clean-up.mjs";
import { GB, RECEIVED_AT, homeFolder, message, serverContext } from "./paired-fixtures.mjs";

// Reported from a Mac's queue in the panel: "it cannot see other apps bar and free" and "it doesn't show the actual
// consumed cpu and ram". Both are drawn from what each run uses, which the sender has to read and the home has to keep.

const MAC = "mac-b3f1";
const nap = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const ps = (pid, columns) => execFileSync("/bin/ps", ["-o", columns, "-p", String(pid)], { encoding: "utf8", env: { LC_ALL: "C" } }).trim();
/** Linux's ps counts whole seconds, so a test there reads the finer counters ps itself reads. */
async function processorSeconds(pid) {
  if (process.platform !== "linux") return ps(pid, "time=").split(/[-:]/).reduce((sum, part) => sum * 60 + Number(part), 0);
  const stat = await readFile(`/proc/${pid}/stat`, "utf8");
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return (Number(fields[11]) + Number(fields[12])) / Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }));
}

test("a message says how much CPU and memory a real run uses", { skip: !["darwin", "linux"].includes(process.platform) && "no readings here", timeout: 30_000 }, async (t) => {
  // As in the reported run, the leader waits for a busy worker in a separate group. Let the worker announce itself
  // once Node is running so both samples include it, even on a crowded computer.
  const work = "console.log(process.pid); const end = Date.now() + 25_000; while (Date.now() < end) {}";
  const leader = spawn(process.execPath, ["-e", `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(work)}], { detached: true, stdio: "inherit" })`],
    { detached: true, stdio: ["ignore", "pipe", "ignore"] });
  cleanUp(t, () => leader.kill("SIGKILL"));
  const worker = Number(await new Promise((resolve) => leader.stdout.once("data", resolve)));
  cleanUp(t, () => process.kill(worker, "SIGKILL"));
  assert.equal(Number(ps(worker, "pgid=")), worker);
  const folder = await mkdtemp(join(tmpdir(), "run-use-"));
  cleanUp(t, () => rm(folder, { recursive: true, force: true }));
  await mkdir(join(folder, "work", "load"), { recursive: true });
  const stat = process.platform === "linux" ? await readFile(`/proc/${leader.pid}/stat`, "utf8") : "";
  const started = stat ? `linux:${stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]}` : ps(leader.pid, "lstart=");
  await writeFile(join(folder, "work", "running.lock"), String(process.pid));
  const demand = { cpu: 6, memoryBytes: 2 * GB };
  await writeFile(join(folder, "work", "load", "holds.json"), JSON.stringify([
    { id: "run", taskId: "MILL-1", state: "running", demand, pid: leader.pid, started, joined: Date.now() - 2_000, admitted: Date.now() - 1_500 },
  ]));
  const collect = createCollector(folder);
  const spent = async () => await processorSeconds(leader.pid) + await processorSeconds(worker);
  const began = [performance.now(), await spent()];
  // CPU needs two readings a sender interval apart.
  await collect();
  await nap(SEND_EVERY_MS);
  const at = Date.now();
  const line = lineOf(await collect(at), at, at);
  const cpu = (await spent() - began[1]) / ((performance.now() - began[0]) / 1000);
  // A Mac can reclaim idle pages even while a buffer is still allocated. Compare the two programs' resident bytes,
  // not an allocation size, just as the CPU comparison uses the share the worker actually got.
  const leaderBytes = Number(ps(leader.pid, "rss=")) * 1024;
  const workerBytes = Number(ps(worker, "rss=")) * 1024;
  const memoryBytes = leaderBytes + workerBytes;
  const { runs, use } = parseMessage(JSON.parse(line));
  assert.deepEqual(runs.map((run) => [run.id, run.demand]), [["run", demand]]);
  const found = use?.runs.run;
  t.diagnostic(`System: ${cpu.toFixed(2)} CPU, ${leaderBytes} + ${workerBytes} resident bytes; message: ${found?.cpu} CPU, ${found?.memoryBytes} bytes`);
  assert.ok(cpu > 0 && leaderBytes > 0 && workerBytes > 0, "both programs must be resident and the run must use CPU");
  assert.ok(found && Math.abs(found.cpu - cpu) < cpu * 0.35, `the run uses ${cpu.toFixed(2)} CPU; the message says ${found?.cpu}`);
  assert.ok(Math.abs(found.memoryBytes - memoryBytes) < memoryBytes * 0.1, `the run uses ${memoryBytes} bytes; the message says ${found.memoryBytes}`);
  // The helper's guide promises that no command, file name or process number is sent.
  assert.deepEqual(Object.keys(found).sort(), ["cpu", "memoryBytes", "windowMs"]);
  assert.ok(!line.includes(started) && ![leader.pid, worker].some((pid) => line.includes(`${pid},`)), line);
});

/** The home's panel server, and its answer for the Mac after each message that arrives. */
async function home(t) {
  const { paths, place, receiver } = await homeFolder(t);
  await receiver({ computers: [MAC] });
  const { context, writes } = serverContext();
  let now = RECEIVED_AT;
  const server = createPairedServer(place, () => now, () => now);
  return {
    writes,
    async receive(sent, at) {
      now = at;
      await save(paths.queues, MAC, parseMessage(JSON.parse(JSON.stringify(sent))), () => at);
      const { queue } = await server.read({ computerId: MAC }, context);
      return queue;
    },
  };
}

// Formal verification rule, from the same report and the helper's guide: whatever a sender read of its running runs is
// what the home's panel is given for those same runs, on the home's clock; a reading that is missing or malformed costs
// only itself, never the queue.
test("bounded check: every reading of two runs reaches the panel as it was read, and a bad one costs only itself", async (t) => {
  const HOUR = 3_600_000;
  const { receive } = await home(t);
  const good = { cpu: 1.06, windowMs: 5_004, memoryBytes: 1_148_903_751 };
  const READINGS = [
    [good, true], [{ cpu: 0, windowMs: 8_900, memoryBytes: 0 }, true], [{ ...good, cpu: null, windowMs: null }, true],
    [{ cpu: null, windowMs: null, memoryBytes: null }, true],
    [undefined, false], [null, false], [{ ...good, cpu: -1 }, false], [{ ...good, windowMs: 60_000 }, false],
    [{ ...good, windowMs: null }, false], [{ ...good, memoryBytes: "1 GB" }, false],
  ];
  let sampledAt = RECEIVED_AT - HOUR;
  let cases = 0;
  for (const [first, firstKept] of READINGS) for (const [second, secondKept] of READINGS) {
    for (const state of ["running", "waiting"]) for (const endedLeftOut of [true, undefined]) {
      sampledAt += 5_000;
      const base = message(sampledAt).runs;
      const runs = [base[0], { ...base[state === "running" ? 0 : 1], id: "second" }];
      const at = sampledAt + 40;
      const queue = await receive({ ...message(sampledAt, { runs }), use: { at, runs: { r1: first, second, gone: good }, endedLeftOut } }, sampledAt + HOUR);
      const facts = JSON.stringify([first, second, state]);
      assert.equal(queue.status, "live", facts);
      assert.deepEqual(queue.runs.map((run) => run.id), ["r1", "second"], facts);
      const wanted = { ...(firstKept ? { r1: { ...first, at: at + HOUR } } : {}), ...(secondKept && state === "running" ? { second: { ...second, at: at + HOUR } } : {}) };
      assert.deepEqual([queue.use.runs, queue.use.at, queue.use.supported, queue.use.endedLeftOut], [wanted, at + HOUR, true, endedLeftOut], facts);
      cases++;
    }
  }
  assert.equal(cases, 400);
});

test("a computer that gives no readings sends none, and an unreadable one leaves its queue as it was", async (t) => {
  const { receive } = await home(t);
  const { runs } = message(RECEIVED_AT);
  assert.equal(useOf({ at: RECEIVED_AT, supported: false, runs: {}, history: {} }, runs), undefined);
  assert.equal(useOf({ at: RECEIVED_AT, supported: true, runs: {}, history: {} }, [runs[1]]), undefined, "nothing runs");
  for (const [index, use] of [undefined, null, 7, { at: "now", runs: {} }, { at: RECEIVED_AT, runs: 3 }].entries()) {
    const queue = await receive({ ...message(RECEIVED_AT + index), use }, RECEIVED_AT + index);
    assert.deepEqual([queue.runs.length, "use" in queue], [2, false], JSON.stringify(use));
  }
});

// The panel's own setting "Recent trends" draws a run's last readings, and one that ends leaves nothing behind.
test("the home keeps a run's last readings for its trend, once each, and drops an ended run's", async (t) => {
  const { receive, writes } = await home(t);
  const send = (seconds, ids, readAt = seconds) => {
    const at = RECEIVED_AT + seconds * 1_000;
    const [run] = message(RECEIVED_AT).runs;
    const reading = { cpu: readAt / 10, windowMs: 5_000, memoryBytes: GB };
    return receive({ ...message(at, { runs: ids.map((id) => ({ ...run, id })) }), use: { at: RECEIVED_AT + readAt * 1_000, runs: Object.fromEntries(ids.map((id) => [id, reading])) } }, at);
  };
  await send(0, ["a", "b"]);
  await send(5, ["a", "b"]);
  // A change goes out early and repeats the last reading.
  const { use } = await send(6, ["a"], 5);
  assert.deepEqual(use.history, { a: [0, 5].map((s) => ({ at: RECEIVED_AT + s * 1_000, cpu: s / 10, memoryBytes: GB })) });
  for (let seconds = 10; seconds <= 60; seconds += 5) await send(seconds, ["a"]);
  const { use: last } = await send(65, ["a"]);
  // 10 checks of 5 seconds, as the panel's own trends keep.
  assert.deepEqual(last.history.a.map(({ at }) => (at - RECEIVED_AT) / 1_000), [15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65]);
  assert.equal(writes.length, 2, "the store is written when a run ends, not for each reading");
});

// The panel's ask: every reading on it follows the check interval chosen with the clock button. A queue still has to be
// asked for again before its 25 seconds end.
test("a window asks for new readings at its check interval, and no faster than they are sent", () => {
  const counts = [{ id: MAC, status: "live", remainingMs: 25_000 }];
  const queue = { id: MAC, status: "live", remainingMs: 25_000, runs: [], use: { at: RECEIVED_AT, supported: true, runs: {}, history: {} } };
  const asks = (over, paceMs) => nextAskMs({ configured: true, counts, queue: { ...queue, ...over } }, paceMs);
  assert.deepEqual([1_000, 5_000, 12_000, 60_000].map((paceMs) => asks({}, paceMs)), [5_000, 5_000, 12_000, 20_000]);
  assert.equal(asks({ use: undefined }, 5_000), 20_000);
});

test("a message too long to send whole gives up what runs use before any run", () => {
  const [run] = message(RECEIVED_AT).runs;
  const runs = Array.from({ length: 1_400 }, (_, index) => ({ ...run, id: `${index}`.padStart(36, "0") }));
  const use = { at: RECEIVED_AT, runs: Object.fromEntries(runs.map(({ id }) => [id, { cpu: 1.06, windowMs: 5_004, memoryBytes: GB }])) };
  const line = lineOf({ state: "ok", verified: true, runs, use }, RECEIVED_AT, RECEIVED_AT);
  assert.ok(Buffer.byteLength(line) <= MESSAGE_LIMIT_BYTES + 1);
  const sent = parseMessage(JSON.parse(line));
  assert.deepEqual([sent.state, sent.runs.length, sent.use], ["ok", 1_400, undefined]);
});
