import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, truncate, utimes, writeFile } from "node:fs/promises";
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
  const waitingDir = join(root, "crewmates", taskId, "temp");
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
  const config = join(waitingDir, "desktop.json");
  const source = `setsid bash '${waitScript}' _group $$ 3 run --processors 3 --memory-mib 2400 -- npm run build --no-password -token '${secret}' --config '${config}' <&3 & wait`;
  const waiter = spawn("bash", ["-c", "--", source], { cwd: waitingDir, stdio: ["ignore", "pipe", "inherit", "pipe"] });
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
  const session = join(sessions, "13b3c098-da70-41f8-a5ec-155395038d07.jsonl");
  const sidecar = join(sessions, "13b3c098-da70-41f8-a5ec-155395038d07.served.jsonl");
  const older = join(sessions, "b0a4f137-7082-4b04-9dcd-b8d3d04db746.jsonl");
  await writeFile(older, `${call("git fetch", "Update before building")}\n`);
  await truncate(older, 16 * 1024 * 1024);
  await utimes(older, 1_700_000_000, 1_700_000_000);
  await writeFile(session, `${call(source, "Read for a setup check")}\n`);
  await writeFile(sidecar, `${call(source, "Repeated sidecar is not a tool call source")}\n`);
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
  assert.deepEqual(await read({ ...query, once: true, command: true }), []);
  const command = "npm run build --no-password -token [hidden] --config …/temp/desktop.json";
  const single = { surface: "list", ids: [waits], once: true };
  assert.deepEqual((await read({ ...single, command: true })).map(({ text }) => text), [{ command, folder: "…/temp" }]);
  await writeFile(session, `${call(source, `Build the desktop preview with -token ${secret}`)}\n${call(`${source}; pwd`, "Inspect the current folder")}\n`);
  assert.deepEqual((await read({ ...single, purpose: true })).map(({ text }) => text), [{ purpose: "Build the desktop preview with -token [hidden]" }]);
  assert.deepEqual(await read(), [], "reading one pinned run does not opt the rail into reading the queue");
  saved.set(DISPLAY_KEYS.rail, { showPurpose: "hover", showCommand: "off" });
  assert.deepEqual(await read({ ...query, scope: "rows" }), [], "rows batch never returns hover-only purpose");
  assert.deepEqual(await read(query), [], "omitted scope defaults to rows and hides hover-only purpose");
  assert.deepEqual(await read({ ...query, scope: "hover" }), [], "hover scope refuses multiple IDs");
  assert.deepEqual(await read({ surface: "rail", ids: [waits, waits], scope: "hover" }), [], "hover scope refuses duplicate IDs");
  assert.deepEqual(await read({ surface: "rail", ids: [waits], scope: "invalid" }), [], "invalid scope is rejected");
  assert.deepEqual(await read({ surface: "rail", ids: [waits] }), [], "omitted scope with one ID stays rows-scoped");
  assert.deepEqual((await read({ surface: "rail", ids: [waits], scope: "hover" })).map(({ text }) => text),
    [{ purpose: "Build the desktop preview with -token [hidden]" }]);
  assert.deepEqual((await read({ surface: "rail", ids: [runs], scope: "hover" })).map(({ text }) => text),
    [{ purpose: "Tests", guessed: true }]);

  saved.set(DISPLAY_KEYS.rail, { showCommand: "rows", showPurpose: "hover" });
  assert.deepEqual((await read({ ...query, scope: "rows" })).map(({ id, text }) => ({ id, text })), [
    { id: waits, text: { command, folder: "…/temp" } },
    { id: runs, text: { command: "node --test 'tests/layout with spaces.test.mjs'", folder: "…/packages/desktop" } },
  ], "mixed mode rows batch returns only rows-enabled command");
  assert.deepEqual((await read({ surface: "rail", ids: [waits], scope: "hover" })).map(({ text }) => text),
    [{ command, folder: "…/temp", purpose: "Build the desktop preview with -token [hidden]" }],
    "mixed mode hover read returns both command and purpose");

  // Legacy saved true parses as "rows".
  saved.set(DISPLAY_KEYS.rail, { showPurpose: true });
  assert.deepEqual((await read({ ...query, scope: "rows" })).map(({ text }) => text), [{ purpose: "Build the desktop preview with -token [hidden]" }, { purpose: "Tests", guessed: true }]);
  saved.set(DISPLAY_KEYS.rail, { showCommand: true });
  assert.deepEqual((await read()).map(({ id, text }) => ({ id, text })), [
    { id: waits, text: { command, folder: "…/temp" } },
    { id: runs, text: { command: "node --test 'tests/layout with spaces.test.mjs'", folder: "…/packages/desktop" } },
  ]);
  saved.set(DISPLAY_KEYS.rail, { showCommand: "rows", showPurpose: "rows" });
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

  const launcher = join(waitingDir, "start-desktop.sh");
  await writeFile(session, `${call(source, "Build the preview")}\n${call(launcher, "Start the desktop preview")}\n`);
  await writeFile(launcher, `${source}\n`);
  for (const args of [[launcher, "-c", source], ["--", launcher, "-c", source], ["-C", launcher]]) {
    const caller = spawn("bash", args, { cwd: waitingDir, stdio: ["ignore", "pipe", "inherit", "pipe"] });
    const release = { pipe: caller.stdio[3], exited: once(caller, "exit") };
    releases.push(release);
    const pid = await ready(caller);
    await writeFile(heldFile, JSON.stringify([{ ...waiting, pid, started: await born(pid), caller: { pid: caller.pid, started: await born(caller.pid) } }]));
    assert.equal((await read())[0].text.purpose, "Build", args[0] === "-C" ? "-C is noclobber, not a command option" : "-c after a script is not a shell option");
    release.pipe.end();
    await release.exited;
  }
});
