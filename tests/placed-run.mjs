import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { MARK, cleanUp } from "./clean-up.mjs";

// Apart from proc-fixtures.mjs, which stand-in programs load: loading clean-up.mjs ends, when that process ends, every
// program it started, and a stand-in's programs have to outlive it.

/** The bytes the program that does a placed run's work holds, far more than the programs keeping its place do. */
export const RUNNER_BYTES = 256 * 1024 * 1024;

/**
 * Real programs in the shape an app test keeps a place in: a runner does the work, and below it, in a group of its own
 * led by the line's program, a `sh` script with the name of Infinitary's helper waits with the runner's number. `hold`
 * is what the app saves for such a run. Each waits on a pipe from the one above, so all end with the runner.
 */
export async function placedByHelper(t, { id = "a", busy = true } = {}) {
  const folder = await mkdtemp(join(tmpdir(), `queue-placed-${MARK}-`));
  cleanUp(t, () => rm(folder, { recursive: true, force: true }));
  const script = join(folder, "heavy-run-hold.sh");
  await writeFile(script, "read -r _\n");
  const gate = `const [script, runner] = process.argv.slice(1);
    // Started by naming the shell, as the app starts it: a script run by its own name carries that name, not sh.
    const helper = require("node:child_process").spawn("/bin/sh", [script, runner], { stdio: "inherit" });
    console.log(process.pid, helper.pid);`;
  const work = `const [script, gate] = process.argv.slice(1);
    const held = Buffer.alloc(${RUNNER_BYTES}, 1);
    require("node:child_process").spawn(process.execPath, ["-e", gate, script, String(process.pid)], { detached: true, stdio: ["pipe", "inherit", "inherit"] });
    setInterval(() => { held[0]++; const until = Date.now() + ${busy ? 30 : 0}; while (Date.now() < until) {} }, 50);`;
  const runner = spawn(process.execPath, ["-e", work, script, gate], { stdio: ["ignore", "pipe", "inherit"] });
  cleanUp(t, () => runner.kill("SIGKILL"));
  const { value } = await createInterface({ input: runner.stdout })[Symbol.asyncIterator]().next();
  const [leader, helper] = value.split(" ").map(Number);
  const started = (pid) => {
    const text = readFileSync(`/proc/${pid}/stat`, "utf8");
    return `linux:${text.slice(text.lastIndexOf(")") + 2).split(" ")[19]}`;
  };
  const at = Date.now();
  return {
    runner: runner.pid,
    hold: {
      id, taskId: "MILL-1", joined: at, admitted: at, state: "running", demand: { cpu: 2, memoryBytes: 1024 ** 3 },
      pid: leader, started: started(leader), launch: { pid: helper, started: started(helper) },
    },
  };
}
