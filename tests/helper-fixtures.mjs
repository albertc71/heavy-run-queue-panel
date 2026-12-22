import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { rmSync } from "node:fs";
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPairedServer } from "../paired.server.ts";
import { homeAddress, receiverPaths } from "../receiver.server.ts";
import { MARK, cleanUp } from "./clean-up.mjs";
import { serverContext } from "./paired-fixtures.mjs";
import { getconf } from "./proc-fixtures.mjs";

// Two computers in temporary folders, for the helper's own installers: each has a home folder, its own services and
// Infinitary's saved files. OpenSSH, ssh-keygen and git are the real ones.

const REPO = fileURLToPath(new URL("..", import.meta.url));
const SOURCE = "https://github.com/albertc71/heavy-run-queue-panel";

/** Runs a command and keeps everything it said, whether or not it worked. */
export const command = (program, args, env, input) => new Promise((resolve) => {
  const child = execFile(program, args, { env, timeout: 60_000 }, (error, out, err) => resolve({ code: error ? error.code ?? 1 : 0, out, err }));
  // A command that never reads its input can end before this is written.
  child.stdin.on("error", () => {});
  child.stdin.end(input ?? "");
});

/**
 * A free port that stays this test file's own until its process ends. The system gives a port nobody uses to any program
 * that asks for a free one, also in the moment before the receiver starts or while it restarts, so a connection stays
 * open on it here. Linux still lets OpenSSH listen there: nobody else listens, and both sides set SO_REUSEADDR, as Node
 * always does. Only a program that asks for this very number could still take it. Neither end keeps the process running,
 * so none has to be closed: Node skips a test's later clean-up once an earlier one fails.
 */
export const freePort = () => new Promise((resolve) => {
  const server = createServer((held) => {
    held.unref();
    server.close();
    resolve(held.localPort);
  }).listen(0, "127.0.0.1", () => connect(server.address().port, "127.0.0.1").unref());
});

/**
 * Stands in for the system's service manager: it starts, restarts and stops the one program a service file names. What
 * it leaves unproven is the real manager's reading of that file, and starting at sign-in. The receiver answers on this
 * computer alone, and its key file sits under a shared temporary folder, which OpenSSH would otherwise refuse.
 */
const MANAGER = `
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [, , program, ...args] = process.argv;
const pids = join(process.env.HOME, "services");
mkdirSync(pids, { recursive: true });
const pidOf = (name) => { try { return Number(readFileSync(join(pids, name), "utf8")); } catch { return 0; } };
const alive = (name) => { const pid = pidOf(name); try { return pid > 0 && (process.kill(pid, 0), true); } catch { return false; } };
const below = (pid) => {
  try {
    const own = readFileSync("/proc/" + pid + "/task/" + pid + "/children", "utf8").trim().split(" ").filter(Boolean).map(Number);
    return own.flatMap((child) => [child, ...below(child)]);
  } catch { return []; }
};
const stop = (name) => {
  const pid = pidOf(name);
  // systemd ends every process of a service, so OpenSSH's open connections, each in a session of its own, go too.
  if (alive(name)) {
    for (const each of [pid, ...below(pid)]) try { process.kill(each, "SIGTERM"); } catch {}
    while (alive(name)) spawnSync("sleep", ["0.02"]);
  }
  rmSync(join(pids, name), { force: true });
};
const start = (name, program, words) => {
  stop(name);
  const child = spawn(program, words, { detached: true, stdio: "ignore" });
  writeFileSync(join(pids, name), String(child.pid));
  child.unref();
};
if (program === "systemctl") {
  if (args[0] !== "--user") process.exit(args[1] === "firewalld" && existsSync(join(process.env.HOME, "firewalld")) ? 0 : 3);
  const [, verb] = args;
  const name = args.at(-1);
  if (verb === "is-active") process.exit(alive(name) ? 0 : 3);
  if (verb === "disable") stop(name);
  if (verb === "restart") {
    const unit = readFileSync(join(process.env.HOME, ".config/systemd/user", name), "utf8");
    const line = /^ExecStart=(.*)$/m.exec(unit)[1];
    for (const folder of /^RuntimeDirectory=(.*)$/m.exec(unit)?.[1].split(" ") ?? []) mkdirSync(join(process.env.XDG_RUNTIME_DIR, folder), { recursive: true, mode: 0o700 });
    const local = line.includes("sshd") ? " -o ListenAddress=127.0.0.1 -o StrictModes=no" : "";
    start(name, "bash", ["-c", "exec " + line + local]);
  }
} else {
  const label = "herq.queue-sender";
  if (args[0] === "print") { if (!alive(label)) process.exit(113); console.log("\\tstate = running"); }
  if (args[0] === "bootout") { if (!alive(label)) process.exit(3); stop(label); }
  if (args[0] === "bootstrap") {
    const words = [...readFileSync(args[2], "utf8").split("<array>")[1].split("</array>")[0].matchAll(/<string>(.*)<\\/string>/g)].map(([, word]) => word.replaceAll("&amp;", "&"));
    start(label, words[0], words.slice(1));
  }
}
`;

/** Makes Node report another system, for the branches that cannot run on Linux otherwise. */
/** HELD names what Windows refuses because some program is in it: a pattern for the call and its path. */
const reports = (system) => `import os from "node:os"; import fs from "node:fs/promises"; import { syncBuiltinESMExports } from "node:module";
os.platform = () => "${system}";
if (process.env.HELD) for (const name of ["rename", "rmdir"]) {
  const real = fs[name];
  fs[name] = async (path, ...rest) => {
    if (new RegExp(process.env.HELD).test(name + " " + path)) throw Object.assign(new Error("EPERM: operation not permitted, " + name), { code: "EPERM" });
    return real(path, ...rest);
  };
}
syncBuiltinESMExports();`;

const WINDOWS_PROGRAMS = join(REPO, "tests", "windows-programs.mjs");
const ownNode = (...words) => `GIVEN_OPTIONS="$NODE_OPTIONS" NODE_OPTIONS= exec ${[process.execPath, ...words].map((word) => `"${word}"`).join(" ")} "$@"`;
/** Windows' own programs by their place in its System32 folder. Its OpenSSH is this computer's. */
const WINDOWS = {
  // The sender may read nothing but what it needs, and here that includes what makes Node report Windows.
  "conhost.exe": 'shift; NODE_OPTIONS="$GIVEN_OPTIONS --allow-fs-read=$HOME/bin/*" exec "$@"',
  "OpenSSH/ssh.exe": 'exec ssh "$@"',
  "OpenSSH/ssh-keygen.exe": 'exec ssh-keygen "$@"',
  "whoami.exe": ownNode(WINDOWS_PROGRAMS, "whoami"),
  "icacls.exe": ownNode(WINDOWS_PROGRAMS, "icacls"),
  "WindowsPowerShell/v1.0/powershell.exe": ownNode(WINDOWS_PROGRAMS, "powershell"),
};
const SERVICES = {
  linux: { bin: "systemctl", stop: [["systemctl", ["--user", "disable", "herq-queue-receiver.service"]], ["systemctl", ["--user", "disable", "herq-queue-sender.service"]]] },
  darwin: { bin: "launchctl", stop: [["launchctl", ["bootout"]]] },
};
const INFINITARY_DATA = { linux: ".config", darwin: "Library/Application Support", win32: "AppData/Roaming" };

/** One computer: its home folder and the environment its commands run in. */
export async function computer(t, { system = "linux" } = {}) {
  const home = await mkdtemp(join(tmpdir(), `queue-computer-${MARK}-`));
  const bin = join(home, "bin");
  await mkdir(bin);
  const programs = system === "win32"
    ? Object.entries(WINDOWS).map(([name, line]) => [join(home, "Windows", "System32", name), line])
    : [[join(bin, SERVICES[system].bin), ownNode(join(bin, "manager.mjs"), SERVICES[system].bin)]];
  await writeFile(join(bin, "manager.mjs"), MANAGER);
  for (const [path, line] of programs) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `#!/usr/bin/env bash\n${line}\n`, { mode: 0o755 });
  }
  await writeFile(join(bin, "system.mjs"), reports(system));
  // The published repository's address leads to a copy of these files, so the shown commands run as they are.
  const env = {
    PATH: `${bin}${delimiter}${process.env.PATH}`, HOME: home, USER: process.env.USER, TMPDIR: home, LANG: "C",
    XDG_RUNTIME_DIR: join(home, "run"),
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.file://${await published()}.insteadOf`, GIT_CONFIG_VALUE_0: SOURCE,
    ...(system === "linux" ? {} : { NODE_OPTIONS: `--import=file://${join(bin, "system.mjs")}` }),
    ...(system === "win32" ? {
      SystemRoot: join(home, "Windows"), APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"),
    } : {}),
  };
  cleanUp(t, async () => {
    if (system === "win32") await command(programs.at(-1)[0], ["Stop-Process"], { ...env, HERQ_SENDER: "queue-sender.mjs", HERQ_ALIAS: "HostKeyAlias=" });
    else for (const [program, args] of SERVICES[system].stop) await command(join(bin, program), args, env);
    await command("chmod", ["-R", "u+w", home], env);
    await rm(home, { recursive: true, force: true });
  });
  // Its processes and network are this computer's; its firewall is none, whatever this computer has.
  await mkdir(join(home, "root"));
  await symlink("/proc", join(home, "root", "proc"));
  const place = { platform: system, home, env, uid: process.getuid(), root: join(home, "root") };
  return { home, env, place, paths: receiverPaths(place), sh: (line) => command("bash", ["-c", line], env) };
}

let repository;
/** The files as someone would clone them, with their present content, committed once per test run. */
function published() {
  repository ??= (async () => {
    const folder = await mkdtemp(join(tmpdir(), "queue-published-"));
    process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
    await cp(REPO, folder, { recursive: true, filter: (path) => !/\/(\.git|node_modules|docs|tests)$/.test(path) });
    // Whoever clones gets the modes git recorded, which are not the disk's where git is told to ignore those.
    const { out } = await command("git", ["-C", REPO, "ls-files", "--stage"], process.env);
    for (const [, mode, path] of out.matchAll(/^(\d+) \S+ 0\t(helper\/.*)$/gm)) await chmod(join(folder, path), mode === "100755" ? 0o755 : 0o644);
    const git = (...args) => command("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], process.env);
    await git("init", "-q");
    await git("add", "-A");
    await git("commit", "-q", "-m", "files");
    return folder;
  })();
  return repository;
}

/** Infinitary's own files on a paired computer: its id at the home, its lock and its saved queue. */
export async function infinitary(home, deviceId, { data = join(home, ".config", "infinitary") } = {}) {
  const work = join(data, "work");
  await mkdir(join(work, "load"), { recursive: true });
  await writeFile(join(work, "home.json"), JSON.stringify({ version: 1, grant: { deviceId, privateKey: "never-read-this" }, name: "Workstation", joinedAt: 1 }));
  await writeFile(join(work, "running.lock"), `${process.pid}\n`);
  return {
    data,
    load: join(work, "load"),
    holds: (runs) => writeFile(join(work, "load", "holds.json"), JSON.stringify(runs)),
    journal: (text) => writeFile(join(work, "load", "journal.jsonl"), text),
    lock: (pid) => writeFile(join(work, "running.lock"), `${pid}\n`),
  };
}

export const until = async (read, within = 15_000) => {
  for (const end = Date.now() + within; ;) {
    const found = await read();
    if (found || Date.now() > end) return found;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

export const readText = (path) => readFile(path, "utf8").catch(() => "");

/** The words each program running now was started with, where one of them fits. Linux only. */
export const started = async (fits) => (await Promise.all((await readdir("/proc")).filter(Number)
  .map(async (pid) => (await readText(`/proc/${pid}/cmdline`)).split("\0"))))
  .filter((words) => words.some(fits));

export const ID = "4b1c9a52-7d2e-4f0a-9a3e-0c5d8b6f1e27";
export const RECEIVER = "~/.local/libexec/herq-queue-helper/helper/install-receiver.sh";
export const SENDER = "~/.local/share/herq-queue-helper/app/helper/install-sender.mjs";
export const MAC_SENDER = "~/Library/Application\\ Support/herq-queue-helper/app/helper/install-sender.mjs";

/** Why this computer cannot run both sides here, or false. */
export const missing = async () => {
  if (process.platform !== "linux") return "the receiver runs on Linux";
  for (const [program, args] of [["ssh", ["-V"]], ["git", ["--version"]]]) if ((await command(program, args, process.env)).code) return `${program} is missing`;
  if (!(await Promise.all(["/usr/sbin/sshd", "/usr/bin/sshd"].map((path) => lstat(path).then(() => true, () => false)))).includes(true)) return "OpenSSH's server is missing";
  return !homeAddress(await readText("/proc/net/route"), networkInterfaces()) && "this computer is on no network";
};

/** The receiver here answers on this computer alone, so a command's address is swapped for that one. */
export const nearby = (shown) => shown.replace(/--to ([^@ ]+)@\S+/, "--to $1@127.0.0.1");
export const lineWith = (text, words) => text.split("\n").find((line) => line.includes(words))?.trim();
export const gone = (path) => lstat(path).then(() => false, () => true);

/** Both computers with the queue arriving. */
export async function connected(t, { system = "linux", holds = [], prepare = async () => {} } = {}) {
  const home = await computer(t);
  const work = await computer(t, { system });
  await prepare({ home, work });
  const files = await infinitary(work.home, ID, { data: join(work.home, INFINITARY_DATA[system], "infinitary") });
  await files.holds(holds);
  const port = await freePort();
  const { context } = serverContext();
  const server = createPairedServer(home.place);
  const read = () => server.read({ computerId: ID }, context);
  const follow = async (side, line) => {
    const result = await side.sh(line);
    assert.equal(result.code, 0, `${line}\n${result.out}${result.err}`);
    return result.out;
  };
  return { home, work, files, port, read, follow };
}

export async function setUp(t, options) {
  const both = await connected(t, options);
  await both.follow(both.home, `${(await both.read()).setup.command} --port ${both.port}`);
  const command = nearby((await both.read()).setup.command);
  const said = await both.follow(both.work, command);
  await both.follow(both.home, lineWith(said, " add "));
  return { ...both, said, command };
}

/**
 * Waits until the home's panel is given the CPU of run `a`, and compares that reading with what Linux counted for the
 * run's one program in the same seconds. A crowded computer can give a program any share of a processor, so nothing else
 * says what a right reading is. The sender must not know the run long before this is called: a reading's seconds have to
 * be counted here too.
 */
export async function assertRealUse(pid, read) {
  const counters = [];
  const count = async () => {
    const stat = await readText(`/proc/${pid}/stat`);
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ").map(Number);
    // Linux counts time in hundredths of a second, and memory in pages whose size differs between computers.
    counters.push({ at: Date.now(), seconds: (fields[11] + fields[12]) / 100, bytes: fields[21] * getconf("PAGESIZE") });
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
  // The panel's figure is rounded to a hundredth, which is much of a small share. Half of a small share still has to fail.
  const slack = Math.max(0.02, used * 0.1);
  assert.ok(used > 0 && Math.abs(use.cpu - used) < slack, `the run used ${used.toFixed(2)} processors; the panel is given ${use.cpu}`);
  assert.ok(Math.abs(use.memoryBytes - to.bytes) < to.bytes * 0.1, `the run holds ${to.bytes} bytes; the panel is given ${use.memoryBytes}`);
  return use;
}
