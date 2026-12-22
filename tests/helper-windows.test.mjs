import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readStatus } from "../helper/queue-sender.mjs";
import { cleanUp } from "./clean-up.mjs";
import { ID, RECEIVER, computer, connected, gone, infinitary, lineWith, missing, nearby, readText, setUp, until } from "./helper-fixtures.mjs";
import { GB, admit, text, wait } from "./journal-fixtures.mjs";

// A Windows computer's sender, on Linux: Node reports Windows, the programs in Windows' own folder are stand-ins
// (windows-programs.mjs), and SSH is real. The sources are the accepted plan and the request that came with it: no
// administrator, everything in the account's own folder, Infinitary's log as the only source, and "what command they
// need to run", said simply.

const skip = await missing();
const folderOf = (home) => join(home, "AppData", "Local", "herq-queue-helper");
const installerOf = (home) => join(folderOf(home), "app", "helper", "install-sender.mjs");
/** The words each program running now was started with, where one of them fits. */
const started = async (fits) => (await Promise.all((await readdir("/proc")).filter(Number)
  .map(async (pid) => (await readText(`/proc/${pid}/cmdline`)).split("\0"))))
  .filter((words) => words.some(fits));
/** Two runs in the log, and in the saved queue one that must never arrive: reading that file can stop Infinitary. */
const queued = async (files) => {
  const now = Date.now();
  await files.holds([{ id: "saved", taskId: "APP-9", joined: now, state: "waiting", demand: { cpu: 1, memoryBytes: 1 } }]);
  await files.journal(text(
    wait("a", "APP-1", now), { ...admit("a", "APP-1", now), running: 0 },
    wait("b", "APP-2", now, 12), { ...admit("b", "APP-2", now, 12), event: "blocked", basis: undefined, running: 1 },
  ));
};

test("a Windows computer's queue arrives from Infinitary's log, checks itself and leaves nothing running once removed", { skip }, async (t) => {
  const { work, files, port, read, follow, said } = await setUp(t, { system: "win32" });
  // The queue arrived with the log still empty; now runs start.
  await queued(files);
  const arrived = await until(async () => {
    const { queue } = await read();
    return queue.status === "live" && queue.runs.length === 2 && queue;
  });
  assert.ok(arrived, "both runs arrive");
  assert.deepEqual(arrived.runs.map(({ id, state }) => `${id} ${state}`), ["a running", "b waiting"]);

  const folder = folderOf(work.home);
  const key = (await readText(join(folder, "id_ed25519.pub"))).trim();
  assert.ok(lineWith(said, " add ").endsWith(` add ${ID} '${key}'`));
  assert.equal(await readText(join(work.home, "icacls")), `${join(folder, "id_ed25519")} /reset
${join(folder, "id_ed25519")} /inheritance:r /grant:r *S-1-5-21-1-2-3-1001:F\n`);

  // The sender's Node and its ssh.
  assert.equal((await started((word) => word.startsWith(folder) || word === String(port))).length, 2);
  const check = `node "${installerOf(work.home)}" check`;
  assert.match(await follow(work, check), /^OK {2}The sender is running\.\nOK {2}This computer's queue can be read\.\nOK {2}The queue is arriving on the home computer\.$/m);
  assert.match(await follow(work, `node "${installerOf(work.home)}" uninstall`), /^The sender is removed\./);
  assert.equal(await gone(folder), true);
  assert.deepEqual(await started((word) => word.startsWith(folder) || word === String(port)), []);
});

// Asked for: a paired Windows computer shows the CPU and RAM each run uses, as a Mac and Linux do.
test("a Windows computer's runs arrive with what their programs really use", { skip }, async (t) => {
  const { work, files, read } = await setUp(t, { system: "win32" });
  // The run asks for 6 processors and 2 GB, keeps a processor busy and holds 300 MB.
  const run = spawn(process.execPath, ["-e", "const b=Buffer.alloc(300*2**20,1);while(b[0]);"], { detached: true, stdio: "ignore" });
  cleanUp(t, () => run.kill("SIGKILL"));
  await writeFile(join(work.home, "jobs"), `${run.pid}\n`);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const now = Date.now();
  const demand = { cpu: 6, memoryBytes: 2 * GB };
  await files.journal(text({ ...wait("a", "APP-1", now), demand }, { ...admit("a", "APP-1", now), demand, running: 0 }));
  // On a busy computer the run gets less than one processor, so what Linux says it used in the same time is the answer.
  // Linux counts it in hundredths of a second.
  const counters = [];
  const count = async () => {
    const stat = await readText(`/proc/${run.pid}/stat`);
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ").map(Number);
    counters.push({ at: Date.now(), seconds: (fields[11] + fields[12]) / 100, bytes: fields[21] * 4_096 });
  };
  const use = await until(async () => {
    await count();
    const { runs, at } = (await read()).queue.use ?? {};
    return runs?.a?.cpu != null && { ...runs.a, at };
  }, 25_000);
  assert.ok(use, "a reading arrives");
  const nearest = (at) => counters.reduce((best, each) => Math.abs(each.at - at) < Math.abs(best.at - at) ? each : best);
  const [from, to] = [nearest(use.at - use.windowMs), nearest(use.at)];
  const used = (to.seconds - from.seconds) / ((to.at - from.at) / 1000);
  assert.ok(used > 0 && Math.abs(use.cpu - used) < 0.1, `the run used ${used.toFixed(2)} processors; the panel is given ${use.cpu}`);
  const held = counters.at(-1).bytes;
  assert.ok(held > 300 * 2 ** 20 && Math.abs(use.memoryBytes - held) < held * 0.1, `the run holds ${held} bytes; the panel is given ${use.memoryBytes}`);
});

// The helper's guide: step 2 again updates the sender, and its own check gives the installed script as the repair.
test("setting a Windows sender up again, by the panel's command or its own script, keeps its key and leaves one sender", { skip }, async (t) => {
  const { work, port, read, follow, command } = await setUp(t, { system: "win32" });
  const folder = folderOf(work.home);
  const key = await readText(join(folder, "id_ed25519"));
  for (const again of [command, `node "${installerOf(work.home)}"`]) {
    const before = (await read()).queue.receivedAt;
    assert.match(await follow(work, again), /^This computer's queue is arriving on the home computer\.$/m);
    assert.ok(await until(async () => (await read()).queue.receivedAt > before), "a new queue arrives");
    assert.equal(await readText(join(folder, "id_ed25519")), key);
    // The sender's Node and its ssh.
    assert.equal((await started((word) => word.startsWith(folder) || word === String(port))).length, 2);
  }
});

// Reading of Windows 11: it neither moves nor removes a folder that some program was started in. Setup then left no
// sender at all, and removal left the private key and no script to try again with.
for (const [move, held] of [["the old scripts away", "^rename .*/app$"], ["the new scripts in", "^rename .*\\.new$"]]) {
  test(`a setup that Windows does not let move ${move} says what to close and leaves the old sender running`, { skip }, async (t) => {
    const { work, port, read } = await setUp(t, { system: "win32" });
    const folder = folderOf(work.home);
    const files = async () => (await readdir(folder, { recursive: true })).sort();
    const before = await files();
    const { code, err } = await work.sh(`HELD='${held}' node "${installerOf(work.home)}"`);
    const { receivedAt } = (await read()).queue;
    assert.deepEqual([code, err.trim()], [1, `Another program is using ${join(folder, "app")}. Close any window that is open in that folder, then run this again.`]);
    assert.deepEqual(await files(), before);
    assert.equal((await started((word) => word.startsWith(folder) || word === String(port))).length, 2);
    assert.ok(await until(async () => (await read()).queue.receivedAt > receivedAt), "the queue still arrives");
  });
}

for (const [place, left] of [["app/helper", ["app", "app/helper"]], ["herq-queue-helper", []]]) {
  test(`removing a Windows sender while a window is open in ${place} removes all but that folder and names it`, { skip }, async (t) => {
    const { work, port, follow } = await setUp(t, { system: "win32" });
    const folder = folderOf(work.home);
    assert.equal(await follow(work, `HELD='^rmdir .*/${place}$' node "${installerOf(work.home)}" uninstall`), `The sender is removed.
Another program is using its folder. Close any window that is open in it, then delete ${folder}
To stop allowing it, run this on the home computer:
  ${RECEIVER} remove ${ID}
`);
    assert.deepEqual((await readdir(folder, { recursive: true })).sort(), left);
    assert.deepEqual(await started((word) => word.startsWith(folder) || word === String(port)), []);
  });
}

test("the sender on Windows can open no file of Infinitary's but its log and its lock", { skip }, async (t) => {
  const { work } = await setUp(t, { system: "win32" });
  const [words] = await started((word) => word === join(folderOf(work.home), "app", "helper", "queue-sender.mjs"));
  const data = join(work.home, "AppData", "Roaming", "infinitary", "work");
  assert.equal(words.includes("--permission"), true);
  assert.deepEqual(words.filter((word) => word.startsWith("--allow-fs")), [
    `--allow-fs-read=${join(data, "load", "journal.jsonl")}`, `--allow-fs-read=${join(data, "running.lock")}`,
    `--allow-fs-read=${join(folderOf(work.home), "*")}`, `--allow-fs-write=${join(folderOf(work.home), "status.json")}`,
  ]);
});

const NO_SSH = "This computer has no OpenSSH client. To add it, run this in PowerShell as an administrator: Add-WindowsCapability -Online -Name OpenSSH.Client~~~~0.0.1.0";

test("without Windows' OpenSSH client the setup stops with the one command that adds it, and installs nothing", { skip }, async (t) => {
  const work = await computer(t, { system: "win32" });
  await infinitary(work.home, ID, { data: join(work.home, "AppData", "Roaming", "infinitary") });
  await rm(join(work.home, "Windows", "System32", "OpenSSH", "ssh.exe"));
  const { code, out, err } = await work.sh(`node "${fileURLToPath(new URL("../helper/install-sender.mjs", import.meta.url))}"`);
  assert.deepEqual([code, out, err], [1, "", `${NO_SSH}\n`]);
  assert.equal(await gone(folderOf(work.home)), true);
});

test("a sender whose OpenSSH client was removed stops, and its check gives the command that adds it", { skip }, async (t) => {
  const both = await connected(t, { system: "win32" });
  await both.follow(both.home, `${(await both.read()).setup.command} --port ${both.port}`);
  await both.follow(both.work, nearby((await both.read()).setup.command));
  await rm(join(both.work.home, "Windows", "System32", "OpenSSH", "ssh.exe"));
  const status = await until(async () => {
    const found = await readStatus(folderOf(both.work.home));
    return found?.state === "stopped" && found;
  });
  assert.equal(status.said, NO_SSH);
  const { code, out } = await both.work.sh(`node "${installerOf(both.work.home)}" check`);
  assert.equal(code, 1);
  assert.ok(out.startsWith(`Fix ${NO_SSH}\n`), out);
});
