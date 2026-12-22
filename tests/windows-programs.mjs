// Stands in for the programs in Windows' own folder, one per name, for a sender's setup on Linux. PowerShell's does what
// each of the helper's scripts asks for, told apart by a command only that script has. Like Windows, removing the task
// ends nothing by itself. The scripts, Windows' jobs, Task Scheduler, icacls and Windows' own OpenSSH stay unproven here.
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { getconf } from "./proc-fixtures.mjs";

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

const fieldsOf = (pid) => {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  return stat.slice(stat.lastIndexOf(")") + 2).split(" ").map(Number);
};
/**
 * Infinitary's jobs, as the sender's script lists them: here each is a real process group, named by its leader in the
 * file `jobs`. Linux counts time in hundredths of a second, and memory in pages whose size differs between computers.
 */
const seen = new Map();
const jobs = () => {
  const booted = Number(/^btime (\d+)$/m.exec(readFileSync("/proc/stat", "utf8"))[1]);
  const file = join(HOME, "jobs");
  return Object.fromEntries((existsSync(file) ? readFileSync(file, "utf8") : "").split("\n").filter(Boolean).map(Number).map((leader) => {
    if (!seen.has(leader)) seen.set(leader, Date.now());
    let ticks = 0;
    let bytes = 0;
    for (const pid of readdirSync("/proc").map(Number).filter(Boolean)) {
      try {
        const fields = fieldsOf(pid);
        if (fields[2] !== leader) continue;
        ticks += (fields[11] + fields[12]) * 100_000;
        bytes += fields[21] * getconf("PAGESIZE");
      } catch {}
    }
    return [`${leader}-${BigInt((booted + 11_644_473_600) * 100 + fieldsOf(leader)[19]) * 100_000n}`, [ticks, bytes, [], null, seen.get(leader), null]];
  }));
};

const script = args.at(-1);
if (program === "whoami") console.log('"pc\\alex","S-1-5-21-1-2-3-1001"');
else if (program === "icacls") appendFileSync(join(HOME, "icacls"), `${args.join(" ")}\n`);
else if (script.includes("HerqJobs")) {
  for await (const _ of createInterface({ input: process.stdin })) console.log(JSON.stringify(jobs()));
} else if (script.includes("Register-ScheduledTask")) {
  spawn("bash", ["-c", `exec ${HERQ_CONHOST} ${HERQ_ARGUMENTS}`], { cwd: HOME, detached: true, stdio: "ignore" }).unref();
} else if (script.includes("Stop-Process")) {
  for (let left = own(); left.length; left = own()) {
    for (const pid of left) try { process.kill(pid, "SIGKILL"); } catch {}
    execFileSync("sleep", ["0.02"]);
  }
} else if (own().length) console.log("runs");
