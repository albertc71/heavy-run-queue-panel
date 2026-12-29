import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { LINE_KEY } from "../line.ts";
import { DISPLAY_KEYS } from "../words.ts";

// HERQ-348: the Linux action reads the intended live command and exact tool description, hides named values,
// and does not write text to the queue store. Processes use the host's observed argv and group shapes without its queue.
test("Linux run details: real procfs, exact session words, redaction, opt-in and no saved run text", { skip: process.platform !== "linux", timeout: 8000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "queue-run-text-"));
  const taskId = "d61a0687";
  const sessions = join(root, "crewmates", taskId, "sessions");
  const waitingDir = join(root, "worktrees", taskId, "packages", "import");
  const runningDir = join(root, "worktrees", taskId, "packages", "desktop");
  const folder = join(root, "load");
  const heldFile = join(folder, "holds.json");
  const waits = "5457700c-a7d1-41ed-9823-2135cb5c81e8";
  const runs = "130f34b8-45aa-42de-9265-7f2b0bf57149";
  const releases = [];
  t.after(async () => {
    await Promise.allSettled(releases.map(async ({ pipe, exited }) => { pipe.end(); await exited; }));
    await rm(root, { recursive: true, force: true });
  });
  await Promise.all([sessions, waitingDir, runningDir, folder].map((dir) => mkdir(dir, { recursive: true })));
  const waitScript = join(waitingDir, "infinitary-load-run");
  const runScript = join(runningDir, "infinitary-load-run");
  await writeFile(waitScript, "printf '%s\\n' \"$$\"; IFS= read -r _\n");
  await writeFile(runScript, "console.log(process.pid); process.stdin.resume();\n");
  const secret = "sample-only-not-a-real-password-2026";
  const source = `setsid bash '${waitScript}' _group $$ 3 run --processors 3 --memory-mib 2400 -- npm run build --token '${secret}' --target desktop <&3 & wait`;
  const waiter = spawn("bash", ["-c", source], { cwd: waitingDir, stdio: ["ignore", "pipe", "inherit", "pipe"] });
  releases.push({ pipe: waiter.stdio[3], exited: once(waiter, "exit") });
  const running = spawn(process.execPath, [runScript, runs, "node", "--test", "tests/layout with spaces.test.mjs"], {
    argv0: "infinitary-load-supervisor", detached: true, cwd: runningDir, stdio: ["pipe", "pipe", "inherit"],
  });
  releases.push({ pipe: running.stdin, exited: once(running, "exit") });
  async function ready(child) {
    const lines = createInterface({ input: child.stdout });
    try { return Number((await once(lines, "line", { signal: t.signal }))[0]); }
    finally { lines.close(); }
  }
  const [leader, runningPid] = await Promise.all([ready(waiter), ready(running)]);
  async function born(pid) {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    return `linux:${stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]}`;
  }
  const waiting = { id: waits, taskId, pid: leader, started: await born(leader), caller: { pid: waiter.pid, started: await born(waiter.pid) },
    state: "waiting", joined: Date.now() - 4000, demand: { cpu: 3, memoryBytes: 2400 * 2 ** 20 } };
  const active = { id: runs, taskId, pid: runningPid, started: await born(runningPid), state: "running", joined: Date.now() - 5000,
    admitted: Date.now() - 4500, demand: { cpu: 2, memoryBytes: 1600 * 2 ** 20 } };
  await writeFile(heldFile, JSON.stringify([waiting, active]));
  const call = (command, description) => JSON.stringify({ type: "message", timestamp: new Date().toISOString(), message: { role: "assistant", content: [{
    type: "toolCall", name: "bash", arguments: { command, description },
  }] } });
  const session = join(sessions, "2026-01-01T12-00-00.session.jsonl");
  await writeFile(session, `${call(source, `Build the desktop preview with token=${secret}`)}\n${call(`${source}; pwd`, "Inspect the current folder")}\n`);
  const before = process.env.INFINITARY_DATA;
  process.env.INFINITARY_DATA = root;
  let server;
  try { server = await import("../server.ts?run-text-machine"); }
  finally {
    if (before === undefined) delete process.env.INFINITARY_DATA;
    else process.env.INFINITARY_DATA = before;
  }
  const saved = new Map();
  const notes = [];
  const context = { db: { get: async (key) => saved.get(key), set: async (key, data) => { saved.set(key, data); } }, log: (line) => notes.push(line) };
  const query = { surface: "rail", ids: [waits, runs] };
  const read = (input = query) => server.actions.runText(input, context);
  assert.deepEqual(await read(), []);
  assert.deepEqual(await read({ ...query, once: true }), []);
  assert.deepEqual((await read({ surface: "list", ids: [waits], once: true })).map(({ text }) => text), [{
    command: "npm run build --token [hidden] --target desktop", folder: "…/packages/import", purpose: "Build the desktop preview with token=[hidden]",
  }]);
  assert.deepEqual(await read(), [], "reading one pinned run does not opt the rail into reading the queue");
  saved.set(DISPLAY_KEYS.rail, { showPurpose: true });
  assert.deepEqual((await read()).map(({ text }) => text), [{ purpose: "Build the desktop preview with token=[hidden]" }, { purpose: "Tests", guessed: true }]);
  saved.set(DISPLAY_KEYS.rail, { showCommand: true });
  assert.deepEqual((await read()).map(({ id, text }) => ({ id, text })), [
    { id: waits, text: { command: "npm run build --token [hidden] --target desktop", folder: "…/packages/import" } },
    { id: runs, text: { command: "node --test 'tests/layout with spaces.test.mjs'", folder: "…/packages/desktop" } },
  ]);
  saved.set(DISPLAY_KEYS.rail, { showCommand: true, showPurpose: true });
  assert.equal((await read())[1].text.purpose, "Tests");
  await server.actions.read(null, context);
  assert.equal(saved.get(LINE_KEY).runs.length, 2);
  assert.ok(!JSON.stringify(saved.get(LINE_KEY)).includes("desktop preview"));
  assert.ok(!JSON.stringify(saved.get(LINE_KEY)).includes("node --test"));
  assert.ok(!notes.join("\n").includes(secret));
  assert.deepEqual(await readdir(folder), ["holds.json"]);
  await writeFile(heldFile, JSON.stringify([{ ...waiting, over: true }, { ...active, started: "linux:1" }]));
  assert.deepEqual(await read(), [], "an ended hold and a stale PID do not return anything from the warm cache");

  await writeFile(session, `${call(source, "Build the preview")}\n${call(source, "Rebuild for the installer")}\n`);
  await writeFile(heldFile, JSON.stringify([waiting]));
  assert.equal((await read())[0].text.purpose, "Build", "conflicting exact descriptions fall back to the fixed program-name guess");
  releases[0].pipe.end();
  await releases[0].exited;
  assert.deepEqual(await read(), [], "a vanished process has no details");
});
