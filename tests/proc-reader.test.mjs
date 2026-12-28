import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { liveProc, readLinuxProcPass } from "../proc-usage.ts";
import { cleanUp } from "./clean-up.mjs";
import { LINUX_ONLY } from "./proc-fixtures.mjs";

// Asked for: the check of running programs reads /proc with less processor time, giving the same figures as the
// fs/promises reads it replaces, reading each record into one 64 KB buffer and never using a cut one.

const BUFFER_BYTES = 64 * 1024;
const readBefore = (path) => readFile(path, "utf8");

function folder(t) {
  const made = mkdtempSync(join(tmpdir(), "queue-proc-"));
  cleanUp(t, () => rmSync(made, { recursive: true, force: true }));
  return made;
}

const openUnder = (path) => readdirSync("/proc/self/fd").filter((fd) => {
  try {
    return readlinkSync(`/proc/self/fd/${fd}`).startsWith(path);
  } catch {
    return false;
  }
});

test("bounded check: every record up to the buffer's size reads as fs/promises read it, and none of a fuller one", { skip: LINUX_ONLY }, async (t) => {
  const file = join(folder(t), "stat");
  // This process's own record, and letters of two and three bytes so that lengths also end inside one.
  const record = `${readFileSync("/proc/self/stat", "utf8")}é☃`;
  const most = Buffer.from(record.repeat(Math.ceil((BUFFER_BYTES + 1) / Buffer.byteLength(record)))).subarray(0, BUFFER_BYTES + 1);
  writeFileSync(file, most);
  // Longest first, as truncating a file then gives each shorter length.
  for (let length = most.length; length >= 0; length--) {
    truncateSync(file, length);
    if (length >= BUFFER_BYTES) {
      // No code: the scan takes ENOENT and ESRCH for a program that is gone, and withholds on anything else.
      await assert.rejects(liveProc.read(file), (error) => error.code === undefined && /too long/.test(error.message), `${length} bytes`);
    } else {
      const [now, before] = [await liveProc.read(file), await readBefore(file)];
      if (now !== before) assert.fail(`${length} bytes read differently`);
    }
  }
  // A count: a reader that never closes leaves one per length, too many for assert to set out side by side.
  assert.equal(openUnder(file).length, 0, "files left open");
});

test("a record that is gone or cannot be read fails with the system's own code and leaves no file open", { skip: LINUX_ONLY }, async (t) => {
  const made = folder(t);
  await assert.rejects(liveProc.read(join(made, "gone")), { code: "ENOENT" });
  // Linux numbers no process this high.
  await assert.rejects(liveProc.read("/proc/999999999/stat"), { code: "ENOENT" });
  // Root opens a file whatever its mode says.
  if (process.getuid() !== 0) {
    const locked = join(made, "locked");
    writeFileSync(locked, "1 (locked) S\n");
    chmodSync(locked, 0o000);
    await assert.rejects(liveProc.read(locked), { code: "EACCES" });
  }
  // A folder opens and then fails to read, as a process can end between the two.
  await assert.rejects(liveProc.read(made), { code: "EISDIR" });
  assert.deepEqual(openUnder(made), []);
});

test("real programs with unusual names give the scan the same records and rows as fs/promises reads gave", { skip: LINUX_ONLY }, async (t) => {
  const made = folder(t);
  const sleep = readdirSync("/usr/bin").includes("sleep") ? "/usr/bin/sleep" : "/bin/sleep";
  const stateOf = (pid) => {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return { name: stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")")), state: stat[stat.lastIndexOf(")") + 2] };
  };
  const until = async (met) => {
    while (!met()) await new Promise((resolve) => setImmediate(resolve));
  };
  const start = (file, args, options) => {
    const child = spawn(file, args, options);
    cleanUp(t, async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const ended = once(child, "exit");
      child.kill("SIGKILL");
      await ended;
    });
    return child;
  };

  // Stopped, so that no program's record changes between the two reads of it.
  const pids = [];
  for (const name of ["sleep", "worker) (batch", "two  words", "line\nbreak", "naïve ☃", "(("]) {
    const link = join(made, name);
    symlinkSync(sleep, link);
    // It runs under the name it was started by.
    const child = start(link, ["600"], { argv0: "sleep", stdio: "ignore" });
    await once(child, "spawn");
    child.kill("SIGSTOP");
    await until(() => stateOf(child.pid).state === "T");
    pids.push(child.pid);
  }
  // A program that ended under a parent which never collects it.
  const parent = start("sh", ["-c", "read line <&3 & echo $!; exec sleep 600"], { stdio: ["ignore", "pipe", "ignore", "pipe"] });
  const [printed] = await once(createInterface({ input: parent.stdout }), "line");
  const ended = Number(printed);
  await until(() => stateOf(parent.pid).name === "sleep");
  parent.stdio[3].end();
  await until(() => stateOf(ended).state === "Z");
  parent.kill("SIGSTOP");
  await until(() => stateOf(parent.pid).state === "T");
  pids.push(parent.pid, ended);

  const listed = new Set(await liveProc.list());
  for (const pid of pids) {
    assert.ok(listed.has(String(pid)), `${pid} is listed`);
    const path = `/proc/${pid}/stat`;
    assert.equal(await liveProc.read(path), await readBefore(path));
  }

  // Each scan lists these programs alone and its clock stands still, so how crowded the computer is cannot run it past
  // the scan's deadline. The kernel may page a stopped program out between two scans; the records above compare memory.
  const rowsOf = async (read) => {
    const { rows } = await readLinuxProcPass({ list: async () => pids.map(String), read, clock: () => 0 });
    // A scan's rows come in the order its reads finish.
    return rows.map(({ residentBytes: _residentBytes, ...row }) => row).sort((a, b) => a.pid - b.pid);
  };
  const now = await rowsOf(liveProc.read);
  assert.deepEqual(now, await rowsOf(readBefore));
  assert.deepEqual(now.map((row) => row.pid), pids.toSorted((a, b) => a - b));
  assert.equal(now.find((row) => row.pid === ended).exited, true);
});
