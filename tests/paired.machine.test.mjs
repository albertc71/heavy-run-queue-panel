import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import crypto, { hash } from "node:crypto";
import fs from "node:fs";
import files from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname } from "node:path";
import test from "node:test";
import { receive, save } from "../helper/receive-queue.mjs";
import { isComputerId, parseSaved, shownCounts, shownQueue } from "../paired.ts";
import { createPairedServer } from "../paired.server.ts";
import { nextStep } from "../receiver.server.ts";
import { pairedNotice, queueCountLabel } from "../words.ts";
import { RECEIVED_AT, SEND_TO, homeFolder, message, running, serverContext, waiting } from "./paired-fixtures.mjs";

// Formal verification rules (another computer's queue on the home). Each comes from the accepted plan's words unless it
// names another source, and each runs the project's real code over every case up to the bound its test states.
//   1. Freshness: a window never draws another computer's runs 25 seconds or more after the home received them, however
//      long the answer took and whichever one clock stopped or was set back; from then on it says the queue is
//      unavailable, never that there are no heavy runs.
//   2. Order (finding from the Windows 11 proof): whatever order two connections of one computer save in, a reader never
//      goes back to an older queue, and never misses one whose sender had its answer before the read began.
//   3. Who writes what: whatever a sender writes, it changes only the queue of the computer its key is bound to.
//   4. Setup line (the user's words: name only a cause that is known): each line names a cause only when it is so, a
//      known cause is always named, and a home that cannot receive gets no command.
//   5. Window isolation: a window draws only the computer it chose, whichever answers arrive for other computers.

const LEASE = 25_000;
/** The numbers two connections send, each in turn: every order of two, equal ones, and a newer one after an older. */
const BOUND = [[[1], [2]], [[1], [1]], [[1, 3], [2]]];

test("1: no window draws a queue 25 seconds or more after the home received it", async (t) => {
  const ID = "mac-b3f1";
  const REAL = [0, 1, 7_000, 12_500, 24_998, 24_999, 25_000, 25_001, 60_000, 90_000_000];
  const SET_BACK = [0, 3_000, 20_000, 24_999, 40_000, 86_400_000];
  let cases = 0;
  let drawn = 0;
  for (const [sent, listed] of [["live", true], ["last-saved", true], ["unreadable", false]]) {
    const home = await homeFolder(t);
    await home.receiver({ computers: [ID] });
    await home.process("sshd");
    const sentAs = { live: {}, "last-saved": { verified: false }, unreadable: { state: "unreadable", runs: [] } }[sent];
    await save(home.paths.queues, ID, message(RECEIVED_AT, sentAs), () => RECEIVED_AT);
    // The home's own clock is set back, or the home slept with its steady clock stopped, between receiving and answering.
    for (const homeSetBack of SET_BACK) for (const homeSteadyStops of [false, true]) {
      if (homeSetBack && homeSteadyStops) continue;
      let elapsed = 0;
      const server = createPairedServer(home.place, () => RECEIVED_AT + elapsed - (elapsed ? homeSetBack : 0), () => homeSteadyStops ? 0 : elapsed);
      const { context } = serverContext();
      await server.read({ computerId: ID }, context);
      for (const answeredAt of REAL) {
        elapsed = answeredAt;
        const answer = await server.read({ computerId: ID }, context);
        // The window asked just before; the time until it draws covers the way back, a frozen page and a sleep.
        for (const drawnAfter of REAL) for (const windowSetBack of SET_BACK) for (const windowSteadyStops of [false, true]) {
          if (windowSetBack && windowSteadyStops) continue;
          const asked = { answer, forId: ID, mono: 500, wall: RECEIVED_AT };
          const mono = windowSteadyStops ? 500 : 500 + drawnAfter;
          const wall = RECEIVED_AT + drawnAfter - windowSetBack;
          const age = answeredAt + drawnAfter;
          const queue = shownQueue(asked, ID, mono, wall);
          const [count] = shownCounts(asked, mono, wall);
          const facts = `${sent}, age ${age}, home set back ${homeSetBack}, window set back ${windowSetBack}`;
          cases++;
          if (age >= LEASE) {
            assert.equal(queue.status, "unavailable", facts);
            assert.equal(count.status, "unavailable", facts);
          }
          if (queue.status === "unavailable" || !listed) {
            assert.equal(queue.runs, undefined, facts);
            assert.doesNotMatch(queueCountLabel(count), /\d/, facts);
          } else {
            assert.deepEqual([queue.status, queue.runs.length], [sent, 2], facts);
            drawn++;
          }
          // With every clock right, a queue that is still current is drawn.
          if (!homeSetBack && !windowSetBack && age < LEASE) assert.equal(queue.status, sent, facts);
        }
      }
    }
  }
  assert.equal(cases, 3 * 7 * 10 * 10 * 7);
  assert.ok(drawn > 1_000, `${drawn} cases drew runs`);
});

/**
 * Node's file calls over one folder in memory. Each program stops before every call until the schedule lets it go on.
 * `fixed` files never change, so reading them is no step. The caller restores the real calls before the test ends: the
 * test runner and the clean-up need them.
 */
function memoryFolder(folder, fixed) {
  // Each program carries its own run of the folder, since one run waits while another is tried.
  const actor = new AsyncLocalStorage();
  const missing = () => Object.assign(new Error("no such file"), { code: "ENOENT" });
  const calls = {
    mkdir: () => undefined,
    // A real folder lists its files in any order, so the newest comes first here.
    readdir: (entries) => [...entries.keys()].sort().reverse(),
    writeFile: (entries, path, text) => void entries.set(basename(path), text),
    rename: (entries, from, to) => {
      if (!entries.has(basename(from))) throw missing();
      entries.set(basename(to), entries.get(basename(from)));
      entries.delete(basename(from));
    },
    rm: (entries, path) => void entries.delete(basename(path)),
    readFile: (entries, path) => {
      if (!entries.has(basename(path))) throw missing();
      return entries.get(basename(path));
    },
  };
  // Replaced by hand: the test runner's own mocks keep every call, which fills memory over this many.
  const real = { ...files };
  const { randomUUID } = crypto;
  const { watch } = fs;
  const { setTimeout } = globalThis;
  for (const [name, act] of Object.entries(calls)) {
    files[name] = (path, ...rest) => {
      if (path !== folder && dirname(path) !== folder) {
        return fixed.has(path) ? Promise.resolve(fixed.get(path)) : Promise.reject(missing());
      }
      const { mine, who } = actor.getStore();
      return new Promise((resolve, reject) => {
        mine.waiting.set(who, () => {
          let result;
          try {
            result = act(mine.files, path, ...rest);
            resolve(result);
          } catch (error) {
            result = error.code;
            reject(error);
          }
          mine.past.set(who, `${mine.past.get(who) ?? ""}${name} ${JSON.stringify(result ?? null)}\n`);
        });
        mine.moved();
      });
    };
  }
  // A random name would make every state look new.
  crypto.randomUUID = () => {
    const { mine, who } = actor.getStore();
    return `${who}-${(mine.past.get(who) ?? "").length}`;
  };
  fs.watch = () => { throw missing(); };
  // A server looks again when a queue's lease ends, which is no step of the schedule. Armed for real, all those looks
  // would come at once after a walk longer than a lease, and open more files than a Mac lets one process hold.
  globalThis.setTimeout = () => ({ unref() {} });
  syncBuiltinESMExports();
  const restore = () => {
    Object.assign(files, real);
    Object.assign(crypto, { randomUUID });
    Object.assign(fs, { watch });
    Object.assign(globalThis, { setTimeout });
    syncBuiltinESMExports();
  };
  /** Starts the programs and gives back the folder with `turn`, which lets one program make its next call. */
  const start = async (programs) => {
    const names = Object.keys(programs);
    const mine = { files: new Map(), waiting: new Map(), past: new Map(), done: new Set(), moved: () => {} };
    const settled = async () => {
      while (names.some((name) => !mine.waiting.has(name) && !mine.done.has(name))) await new Promise((resolve) => { mine.moved = resolve; });
    };
    for (const name of names) {
      actor.run({ mine, who: name }, programs[name]).then(() => { mine.done.add(name); mine.moved(); });
    }
    await settled();
    return {
      files: mine.files,
      past: mine.past,
      ready: () => names.filter((name) => mine.waiting.has(name)),
      async turn(name) {
        const go = mine.waiting.get(name);
        mine.waiting.delete(name);
        go();
        await settled();
      },
    };
  };
  return { start, restore };
}

test("2: two connections of one computer never bring back an older queue or lose an answered one", async (t) => {
  const ID = "mac-b3f1";
  const home = await homeFolder(t);
  await home.receiver({ computers: [ID] });
  const { start, restore } = memoryFolder(home.paths.queues, new Map([[home.paths.state, fs.readFileSync(home.paths.state, "utf8")]]));
  const { context } = serverContext();
  // What a queue is numbered is also when its sender read it, so its runs' times name the message.
  const numberOf = (queue) => queue.runs ? queue.runs[0].joined + 90_000 - RECEIVED_AT : 0;
  let ends = 0;
  let states = 0;

  async function explore(first, second) {
    const seen = new Set();
    const best = Math.max(...first, ...second);
    const visit = async (prefix) => {
      let answered = 0;
      const reads = [];
      const send = (numbers) => async () => {
        for (const number of numbers) {
          const { newest } = await save(home.paths.queues, ID, message(RECEIVED_AT + number), () => RECEIVED_AT);
          answered = Math.max(answered, newest - RECEIVED_AT);
        }
      };
      const folder = await start({
        first: send(first),
        second: send(second),
        reader: async () => {
          const server = createPairedServer(home.place, () => RECEIVED_AT + 1_000, () => 0);
          for (let read = 0; read < 2; read++) {
            const expected = Math.max(answered, ...reads.map(({ shown }) => shown));
            const { queue } = await server.read({ computerId: ID }, context);
            reads.push({ expected, shown: numberOf(queue) });
          }
        },
      });
      for (const name of prefix) await folder.turn(name);
      const path = [...prefix];
      for (;;) {
        for (const { expected, shown } of reads) {
          assert.ok(shown >= expected, `after ${path.join(" ")}: a read showed ${shown} once ${expected} was answered or shown`);
        }
        const key = hash("sha1", JSON.stringify([[...folder.files.keys()].sort(), [...folder.past].sort(), reads, answered]));
        if (seen.has(key)) return;
        seen.add(key);
        const [next, ...others] = folder.ready();
        if (!next) break;
        for (const name of others) await visit([...path, name]);
        path.push(next);
        await folder.turn(next);
      }
      ends++;
      // An older queue may stay beside it until the next one arrives; every reader takes the highest number.
      assert.equal([...folder.files.keys()].sort().at(-1), `${ID}.${RECEIVED_AT + best}.json`, `after ${path.join(" ")}`);
    };
    await visit([]);
    states += seen.size;
  }

  const began = performance.now();
  try {
    for (const [first, second] of BOUND) await explore(first, second);
  } finally {
    restore();
  }
  t.diagnostic(`${states} different states, ${ends} ends, ${Math.round(performance.now() - began)} ms`);
});

test("3: a key's connection changes only the queue of the computer it is bound to", async (t) => {
  // Ids that share a start, differ by case alone or look like the number or the ending of a file name.
  const IDS = ["a", "a1", "a-1", "a_1", "A", "1", "json", "-a", "x".repeat(64)];
  const home = await homeFolder(t);
  await home.receiver({ computers: IDS });
  const folder = home.paths.queues;
  const text = (id) => fs.readdirSync(folder).filter((name) => name.startsWith(`${id}.`)).map((name) => [name, fs.readFileSync(`${folder}/${name}`, "utf8")]);
  let now = RECEIVED_AT;
  let cases = 0;
  for (const id of IDS) await save(folder, id, message(RECEIVED_AT, { runs: [running(`run-${id}`, "MILL-71", RECEIVED_AT)] }), () => now);
  for (const bound of IDS) for (const claimed of IDS) {
    if (claimed === bound) continue;
    now += 10;
    const before = new Map(IDS.map((id) => [id, text(id)]));
    const sent = message(now, { runs: [waiting(`from-${bound}`, "MILL-90", now)] });
    // The message says it is the other computer's, in every place a reader might look.
    const line = JSON.stringify({ ...sent, id: claimed, computerId: claimed, computer: claimed, folder: `../${claimed}`, name: `${claimed}.${now}.json` });
    const said = [];
    await receive({ folder, computerId: bound, input: [Buffer.from(`${line}\n`)], say: (words) => said.push(words), now: () => now });
    assert.equal(said.at(-1), `ok ${now}`);
    for (const id of IDS) if (id !== bound) assert.deepEqual(text(id), before.get(id), `${bound} claimed ${claimed}: ${id} changed`);
    const { queue } = await createPairedServer(home.place, () => now).read({ computerId: bound }, serverContext().context);
    assert.deepEqual(queue.runs.map((run) => run.id), [`from-${bound}`]);
    cases++;
  }
  assert.equal(cases, 72);
  for (const id of ["", ".", "..", "../a", "a/b", "a.1", "a b", "a\n", "x".repeat(65), "é", null, undefined, 1]) assert.equal(isComputerId(id), false, String(id));
});

test("4: a setup line names a cause only when it is so, and always names a known one", async (t) => {
  const { place } = await homeFolder(t);
  const ID = "mac-b3f1";
  const state = (computers) => ({ v: 1, port: 28722, queues: "/q", pid: "/p", sendTo: SEND_TO, computers });
  const [LAN, VPN] = [{ address: "192.0.2.10", via: "eth0", network: "192.0.2.0/24" }, { address: "10.8.0.2", via: "wg0", network: "10.8.0.0/24" }];
  let cases = 0;
  for (const platform of ["linux", "darwin", "win32"]) for (const receiver of [null, state([]), state(["linux-9"]), state([ID])])
    for (const runs of [false, true]) for (const firewall of ["open", "blocked", "unknown", "none"])
      for (const networks of [[], [LAN], [LAN, VPN]]) for (const status of ["waiting", "unavailable"]) for (const outOfReach of [false, true]) {
        const setup = nextStep({ platform, state: receiver, runs, firewall }, ID, place, networks);
        const { text, command = "", windows = "" } = pairedNotice({ status, setup, label: "MacBook Air", homeLabel: "Workstation", outOfReach });
        const facts = JSON.stringify({ platform, receiver: receiver?.computers, runs, firewall, status, outOfReach, text, command, windows });
        const linux = platform === "linux";
        const allowed = !!receiver?.computers.includes(ID);
        // What each line claims, against what makes it so. The home's steps come in the order they have to be done.
        const causes = {
          unsupported: [/only a Linux home/.test(text), !linux],
          noReceiver: [/install-receiver\.sh"$/.test(command), linux && !receiver],
          stopped: [/receiver on Workstation isn’t running/.test(text), linux && !!receiver && !runs],
          blocked: [/firewall blocks/.test(text), linux && !!receiver && runs && firewall === "blocked"],
          notSending: [/isn’t sending its queue yet/.test(text), linux && !!receiver && runs && firewall !== "blocked" && !allowed],
        };
        for (const [cause, [said, so]] of Object.entries(causes)) assert.equal(said, so, `${cause}: ${facts}`);
        const known = Object.values(causes).some(([, so]) => so);
        if (!known) assert.match(text, status === "waiting" ? /^No queue has arrived from MacBook Air\./ : /^MacBook Air’s queue stopped arriving\./, facts);
        // The command runs where the line says, and there is one exactly when there is something to run.
        assert.equal(command !== "", linux && (known || status === "waiting" || !outOfReach), facts);
        // Only the other computer can be one that runs Windows.
        assert.equal(windows !== "", command.includes("install-sender"), facts);
        if (command) assert.match(text, command.includes("install-sender") ? /Run this on MacBook Air/ : /run this on Workstation:$/i, facts);
        assert.doesNotMatch(text, /No heavy runs|Nothing/, facts);
        cases++;
      }
  assert.equal(cases, 3 * 4 * 2 * 4 * 3 * 2 * 2);
});

test("5: a window draws only the computer it chose, whichever answers arrive", async (t) => {
  // Ten computers, as a fleet of Macs, Linux and Windows computers names itself; the panel has no rule for any system.
  const IDS = ["mac-1", "mac-2", "mac-3", "linux-1", "linux-2", "linux-3", "linux-4", "win-1", "win-2", "win-3"];
  const home = await homeFolder(t);
  await home.receiver({ computers: IDS });
  for (const [index, id] of IDS.entries()) {
    // Two of them send nothing, and one is an empty queue: none of those may borrow another's runs.
    if (id === "linux-4" || id === "win-3") continue;
    const runs = id === "mac-3" ? [] : Array.from({ length: index + 1 }, (_, run) => running(`${id}-${run}`, `${id}-task`, RECEIVED_AT));
    await save(home.paths.queues, id, message(RECEIVED_AT, { runs }), () => RECEIVED_AT);
  }
  const { context, writes } = serverContext();
  const server = createPairedServer(home.place, () => RECEIVED_AT + 1);
  const answers = new Map(await Promise.all([null, ...IDS, "gone"].map(async (id) => [id, await server.read({ computerId: id }, context)])));
  let cases = 0;
  for (const shown of [...IDS, "gone"]) for (const [asked, answer] of answers) for (const forId of [shown, asked]) {
    // An answer may be for another computer, or say it is for this one and hold another's queue.
    const queue = shownQueue({ answer, forId, mono: 0, wall: RECEIVED_AT }, shown, 1, RECEIVED_AT + 1);
    if (asked !== shown) assert.equal(queue, null, `${shown} drew the answer about ${asked}`);
    else {
      const sends = shown !== "gone" && shown !== "linux-4" && shown !== "win-3";
      assert.equal(queue.status, sends ? "live" : "waiting");
      assert.deepEqual(queue.runs?.map((run) => run.id), sends ? Array.from({ length: shown === "mac-3" ? 0 : IDS.indexOf(shown) + 1 }, (_, run) => `${shown}-${run}`) : undefined);
    }
    cases++;
  }
  assert.equal(cases, 11 * 12 * 2);
  for (const { counts } of answers.values()) {
    assert.deepEqual(counts.map((count) => count.running), [1, 2, 0, 4, 5, 6, undefined, 8, 9, undefined]);
  }
  assert.ok(writes.every(({ value }) => Buffer.byteLength(JSON.stringify(value)) <= 1_000));
});
