import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { cleanUp } from "./clean-up.mjs";
import { missing, readText, started, until } from "./helper-fixtures.mjs";
import { LINUX_ONLY } from "./proc-fixtures.mjs";

// Bug: Node skips a test's later clean-up once an earlier step fails. When a test's temporary folder could not be
// removed, the program a later step would have stopped ran on, and three test files never ended.

/** Runs `script` as a test file of its own, and says how it ended: `late` when it had to be stopped. */
const testFile = (script, env = {}) => new Promise((resolve) => {
  // Inside a test run this variable makes Node report to that run instead of in words.
  const own = { ...process.env, NODE_TEST_CONTEXT: undefined, ...env };
  execFile(process.execPath, ["--test-reporter=tap", "--input-type=module", "-e", script], { env: own, timeout: 15_000 },
    (error, out) => resolve({ code: error ? error.code : 0, late: error?.killed ?? false, out }));
});
const beside = (name) => new URL(name, import.meta.url);

/** A temporary folder that goes even when some folder in it may not be written to. */
async function temporary(t) {
  const folder = await mkdtemp(join(tmpdir(), "queue-clean-up-"));
  cleanUp(t, () => rm(folder, { recursive: true, force: true }));
  cleanUp(t, () => new Promise((resolve) => execFile("chmod", ["-R", "u+w", folder], resolve)));
  return folder;
}

const removesAll = process.platform === "win32" || process.getuid() === 0;
test("a test file whose folder cannot be removed ends with that failure, and the program it started ends too", { skip: removesAll && "this account can remove any folder" }, async (t) => {
  const folder = await temporary(t);
  const { code, late, out } = await testFile(`
    import { chmod, mkdir } from "node:fs/promises";
    import { join } from "node:path";
    import test from "node:test";
    import { connection, homeFolder } from "${beside("paired-fixtures.mjs")}";
    test("one", async (t) => {
      const { place, paths } = await homeFolder(t);
      await mkdir(join(place.home, "kept", "inside"), { recursive: true });
      await chmod(join(place.home, "kept"), 0o500);
      console.log(await connection(t, paths.queues, "mac-b3f1").answer());
    });`, { TMPDIR: folder });
  assert.match(out, /^ready 0$/m);
  // Node ends only after the program does, so a file that ended by itself left none.
  assert.deepEqual([late, code], [false, 1], out);
  assert.match(out, /EACCES: permission denied.*kept/);
});

// Formal verification rule, from the same bug: whichever of a test's clean-up steps fail, every step runs, one after the
// other from the last given to the first, and the test fails exactly when a step did.
test("bounded check: every clean-up step runs, whichever of up to four fail, and the test then fails", async () => {
  const KINDS = ["works", "works-later", "throws", "rejects-later"];
  const cases = [];
  for (let some = [[]], steps = 1; steps <= 4; steps++) {
    some = some.flatMap((before) => KINDS.map((kind) => [...before, kind]));
    cases.push(...some);
  }
  const { late, out } = await testFile(`
    import test from "node:test";
    import { cleanUp } from "${beside("clean-up.mjs")}";
    const ran = {};
    for (const name of process.env.CASES.split(",")) test(name, (t) => {
      ran[name] = [];
      for (const [index, kind] of name.split(" ").entries()) cleanUp(t, kind.endsWith("-later") ? async () => {
        await new Promise(setImmediate);
        ran[name].push(index);
        if (kind === "rejects-later") throw new Error(kind);
      } : () => {
        ran[name].push(index);
        if (kind === "throws") throw new Error(kind);
      });
    });
    process.on("exit", () => console.log("ran " + JSON.stringify(ran)));`, { CASES: cases.map((kinds) => kinds.join(" ")).join(",") });
  assert.equal(late, false);
  const ran = JSON.parse(/^ran (.*)$/m.exec(out)[1]);
  const passed = Object.fromEntries([...out.matchAll(/^(ok|not ok) \d+ - (.*)$/gm)].map(([, word, name]) => [name, word === "ok"]));
  for (const kinds of cases) {
    const name = kinds.join(" ");
    assert.deepEqual([ran[name], passed[name]], [[...kinds.keys()].reverse(), !kinds.some((kind) => /throws|rejects/.test(kind))], name);
  }
  assert.equal(cases.length, 340);
});

// Bug: no clean-up step runs when a test run is cancelled from outside. One such run left 20 programs, OpenSSH servers and
// queue senders among them, which went on for hours.

/** Runs `script` as a test file on disk, in a process group of its own, until some other program ends it. */
async function endless(t, folder, script, { words = [], env = {} } = {}) {
  const path = join(folder, `${randomInt(2 ** 40)}.test.mjs`);
  await writeFile(path, script);
  const own = { ...process.env, NODE_TEST_CONTEXT: undefined, ...env };
  const file = spawn(process.execPath, [...words, path], { env: own, detached: true, stdio: ["ignore", "pipe", "ignore"] });
  cleanUp(t, () => file.kill("SIGKILL"));
  return file;
}
/** What is left, once three looks in a row found nothing or after ten seconds: one look can miss a program just started. */
async function remaining(left) {
  let empty = 0;
  let last;
  await until(async () => {
    last = await left();
    empty = last.length ? 0 : empty + 1;
    return empty === 3;
  }, 10_000);
  return last;
}
const HOLD = "await new Promise(() => setInterval(() => {}, 1_000));";
const below = async (pid) => {
  const own = (await readText(`/proc/${pid}/task/${pid}/children`)).split(" ").filter(Boolean).map(Number);
  return [...own, ...(await Promise.all(own.map(below))).flat()];
};

// Formal verification rule, from the same bug: in whichever way a test file ends, every program its tests started ends,
// and no program of another test file does.
const PROGRAMS = {
  "in a session of its own": 'exec sleep "$1"',
  "whose starter has ended": 'setsid sleep "$1" &',
  "without the file's environment, below one that has it": 'env -i sleep "$1"; :',
  "without the file's environment, below one that has the mark in its words": `env -i setsid bash -c 'sleep "$1"; :' "$0" "$1" &`,
  "that ignores what asks it to end": `trap "" TERM INT HUP; sleep "$1"; :`,
  "started while the others are ended": `exec timeout 300 bash -c 'setsid sleep "$1" & while :; do setsid sleep "$1" & sleep 0.05; kill $!; done' "$0" "$1"`,
};
const toGroup = (signal) => ({ end: (file) => process.kill(-file.pid, signal) });
const WAYS = {
  "a termination signal to its group": toGroup("SIGTERM"),
  "an interrupt to its group": toGroup("SIGINT"),
  "a hang-up to its group": toGroup("SIGHUP"),
  "a kill of its group": toGroup("SIGKILL"),
  "a kill of it and of every program below it": {
    // One of them can have ended by itself since they were listed.
    end: async (file) => { for (const pid of [file.pid, ...await below(file.pid)]) try { process.kill(pid, "SIGKILL"); } catch {} },
  },
  "its own exit": { end: (file) => file.kill("SIGUSR2") },
  "a kill of its runner alone": { end: (runner) => runner.kill("SIGKILL"), words: ["--test"] },
};
test("bounded check: every program a test file started ends with it, whichever of seven ways it ends, and another file's go on", { skip: LINUX_ONLY }, async (t) => {
  const folder = await temporary(t);
  const kinds = Object.values(PROGRAMS);
  const run = async (options) => {
    // Its programs all sleep for a time that no other program on this computer names, with the kind as its last digit. It
    // is far longer than all waits here together, so none of them ends by itself while this test looks.
    const time = `300.${randomInt(100_000, 1_000_000)}`;
    const file = await endless(t, folder, `
      import { spawn } from "node:child_process";
      import test from "node:test";
      import { MARK } from "${beside("clean-up.mjs")}";
      process.on("SIGUSR2", () => process.exit());
      test("one", async () => {
        for (const [kind, program] of ${JSON.stringify(kinds)}.entries()) spawn("bash", ["-c", program, MARK, "${time}" + kind], { detached: true, stdio: "ignore" });
        ${HOLD}
      });`, options);
    const left = () => started((word) => word.startsWith(time));
    const all = async () => new Set((await left()).filter(([name]) => name === "sleep").map((words) => words[1])).size === kinds.length;
    return { file, left, all };
  };
  const ways = Object.entries(WAYS);
  const [other, ...runs] = await Promise.all([run(), ...ways.map(([, { words }]) => run({ words }))]);
  for (const { all } of [other, ...runs]) assert.ok(await until(all), "all its programs run");
  for (const [index, [, { end }]] of ways.entries()) await end(runs[index].file);
  for (const [index, [way]] of ways.entries()) assert.deepEqual(await remaining(runs[index].left), [], `after ${way}`);
  assert.ok(await other.all(), "the other file's programs still run");
});

// Bug: started without a mark, as `node --test tests/*.mjs` does, the program that ends a test file's programs would have
// ended every program with "undefined" in its environment or its words.
test("started without a test file's mark, the program that ends programs ends none", { skip: LINUX_ONLY }, async (t) => {
  // Random, so that no other program can have it.
  const word = `no-mark-${randomInt(2 ** 40)}`;
  const program = spawn("sleep", ["300"], { env: { ...process.env, WORD: word }, stdio: "ignore" });
  cleanUp(t, () => program.kill("SIGKILL"));
  const code = await new Promise((resolve) => execFile(process.execPath, [fileURLToPath(beside("stop-programs.mjs")), word], (error) => resolve(error ? error.code : 0)));
  assert.deepEqual([code, program.signalCode], [1, null]);
});

test("a killed test file leaves neither the OpenSSH server nor the sender and receiver of its two computers", { skip: await missing() }, async (t) => {
  const folder = await temporary(t);
  const file = await endless(t, folder, `
    import test from "node:test";
    import { setUp } from "${beside("helper-fixtures.mjs")}";
    test("one", async (t) => {
      await setUp(t);
      console.log("the queue arrives");
      ${HOLD}
    });`, { env: { TMPDIR: folder } });
  const lines = createInterface({ input: file.stdout });
  await Promise.race([once(lines, "line"), once(lines, "close")]);
  const left = async () => (await started((word) => word.includes(`${folder}/queue-computer-`))).map((words) => words.join(" "));
  const running = await left();
  for (const name of ["sshd_config", "queue-sender.mjs", "receive-queue.mjs"]) assert.ok(running.some((words) => words.includes(name)), `${name} runs: ${running}`);
  file.kill("SIGKILL");
  assert.deepEqual(await remaining(left), []);
});
