// Stands in for the programs in Windows' own folder, one per name, for a sender's setup on Linux. PowerShell's does what
// each of the helper's scripts asks for, told apart by a command only that script has. Like Windows, removing the task
// ends nothing by itself. The scripts, Task Scheduler, icacls and Windows' own OpenSSH stay unproven here.
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";

const [, , program, ...args] = process.argv;
const { HOME, HERQ_SENDER, HERQ_ALIAS, HERQ_CONHOST, HERQ_ARGUMENTS } = process.env;

/** This computer's own: another test's sender runs from another folder. */
const own = () => readdirSync("/proc").map(Number).filter((pid) => {
  try {
    const words = readFileSync(`/proc/${pid}/cmdline`, "utf8");
    return pid && readlinkSync(`/proc/${pid}/cwd`).startsWith(HOME) && [HERQ_SENDER, HERQ_ALIAS].some((word) => words.includes(word));
  } catch {
    return false;
  }
});

const script = args.at(-1);
if (program === "whoami") console.log('"pc\\alex","S-1-5-21-1-2-3-1001"');
else if (program === "icacls") appendFileSync(join(HOME, "icacls"), `${args.join(" ")}\n`);
else if (script.includes("Register-ScheduledTask")) {
  spawn("bash", ["-c", `exec ${HERQ_CONHOST} ${HERQ_ARGUMENTS}`], { cwd: HOME, detached: true, stdio: "ignore" }).unref();
} else if (script.includes("Stop-Process")) {
  for (let left = own(); left.length; left = own()) {
    for (const pid of left) try { process.kill(pid, "SIGKILL"); } catch {}
    execFileSync("sleep", ["0.02"]);
  }
} else if (own().length) console.log("runs");
