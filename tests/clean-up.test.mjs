import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cleanUp } from "./clean-up.mjs";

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

const removesAll = process.platform === "win32" || process.getuid() === 0;
test("a test file whose folder cannot be removed ends with that failure, and the program it started ends too", { skip: removesAll && "this account can remove any folder" }, async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "queue-clean-up-"));
  cleanUp(t, () => rm(folder, { recursive: true, force: true }));
  cleanUp(t, () => new Promise((resolve) => execFile("chmod", ["-R", "u+w", folder], resolve)));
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
