import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

/**
 * Tells this test file's programs from all others. Every program its tests start has it in its environment, or in the
 * words it was started with: OpenSSH's server overwrites its environment, so a folder it is given has the mark in its name.
 */
export const MARK = `test-file-${randomBytes(6).toString("hex")}`;

// A run cancelled from outside ends this file before any clean-up step, and a kill lets nothing in it run. So a program
// outside the run waits until this file has ended, in whichever way, and then ends every program with its mark. A runner
// that is killed alone leaves its files running, so this file then has to end first. The program has a session of its own
// and, as the bash that starts it ends at once, no parent in the run: neither a signal to the run's process group nor one
// to every program below the runner reaches it. Only Linux tells it what others carry; on a Mac each program that these
// tests start ends by itself, within 25 seconds.
if (process.platform === "linux") {
  process.env.QUEUE_TEST_FILE = MARK;
  const runner = process.env.NODE_TEST_CONTEXT ? process.ppid : process.pid;
  // read answers over 128 after a second without the end of the pipe, which closes with this file.
  const wait = `{
    while read -r -t 1 _ <&3; [ $? -gt 128 ]; do [ -e /proc/${runner} ] || kill -KILL ${process.pid}; done
    exec "$0" "$@"
  } &`;
  const waiting = spawn("bash", ["-c", wait, process.execPath, fileURLToPath(new URL("stop-programs.mjs", import.meta.url)), MARK],
    // The pipe is the fourth, as Node closes a program's standard input itself once that program, here bash, has ended.
    { detached: true, stdio: ["ignore", "ignore", "ignore", "pipe"] });
  waiting.unref();
  waiting.stdio[3].unref();
}

const given = new WeakMap();

/**
 * Runs `step` once the test has ended, the step given last first, so a program stops before the folder it works in goes.
 * Every step runs, whichever fail, and the test then fails with what they threw. Node's own t.after skips a test's later
 * steps once one fails, and a program that such a step would have stopped can keep the test's file from ending.
 */
export function cleanUp(t, step) {
  if (!given.has(t)) {
    const steps = [];
    given.set(t, steps);
    t.after(async () => {
      const failures = [];
      while (steps.length) {
        try {
          await steps.pop()();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, `${failures.length} clean-up steps failed`);
    });
  }
  given.get(t).push(step);
}
