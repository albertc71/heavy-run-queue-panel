import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { rmSync } from "node:fs";
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createPairedServer } from "../paired.server.ts";
import { homeAddress, receiverPaths } from "../receiver.server.ts";
import { serverContext } from "./paired-fixtures.mjs";

// Two computers in temporary folders, for the helper's own installers: each has a home folder, its own services and
// Infinitary's saved files. OpenSSH, ssh-keygen and git are the real ones.

const REPO = new URL("..", import.meta.url).pathname;
const SOURCE = "https://github.com/albertc71/heavy-run-queue-panel";

/** Runs a command and keeps everything it said, whether or not it worked. */
export const command = (program, args, env, input) => new Promise((resolve) => {
  const child = execFile(program, args, { env, timeout: 60_000 }, (error, out, err) => resolve({ code: error ? error.code ?? 1 : 0, out, err }));
  // A command that never reads its input can end before this is written.
  child.stdin.on("error", () => {});
  child.stdin.end(input ?? "");
});

export const freePort = () => new Promise((resolve) => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

/**
 * Stands in for the system's service manager: it starts, restarts and stops the one program a service file names. What
 * it leaves unproven is the real manager's reading of that file, and starting at sign-in. The receiver answers on this
 * computer alone, and its key file sits under a shared temporary folder, which OpenSSH would otherwise refuse.
 */
const MANAGER = `
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
const [, , ...args] = process.argv;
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
if (basename(process.argv[1]).startsWith("systemctl")) {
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

/** Makes Node report macOS, for the one branch that cannot run on Linux otherwise. */
const MAC = `import os from "node:os"; import { syncBuiltinESMExports } from "node:module"; os.platform = () => "darwin"; syncBuiltinESMExports();`;

/** One computer: its home folder and the environment its commands run in. */
export async function computer(t, { mac = false } = {}) {
  const home = await mkdtemp(join(tmpdir(), "queue-computer-"));
  const bin = join(home, "bin");
  await mkdir(bin);
  for (const name of mac ? ["launchctl"] : ["systemctl"]) {
    await writeFile(join(bin, `${name}.mjs`), MANAGER);
    await writeFile(join(bin, name), `#!/usr/bin/env bash\nNODE_OPTIONS= exec "${process.execPath}" "${join(bin, `${name}.mjs`)}" "$@"\n`, { mode: 0o755 });
  }
  await writeFile(join(bin, "mac.mjs"), MAC);
  // The published repository's address leads to a copy of these files, so the shown commands run as they are.
  const env = {
    PATH: `${bin}${delimiter}${process.env.PATH}`, HOME: home, USER: process.env.USER, TMPDIR: home, LANG: "C",
    XDG_RUNTIME_DIR: join(home, "run"),
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.file://${await published()}.insteadOf`, GIT_CONFIG_VALUE_0: SOURCE,
    ...(mac ? { NODE_OPTIONS: `--import=file://${join(bin, "mac.mjs")}` } : {}),
  };
  const services = mac ? [["launchctl", ["bootout"]]] : [["systemctl", ["--user", "disable", "herq-queue-receiver.service"]], ["systemctl", ["--user", "disable", "herq-queue-sender.service"]]];
  t.after(async () => {
    for (const [program, args] of services) await command(join(bin, program), args, env);
    await command("chmod", ["-R", "u+w", home], env);
    await rm(home, { recursive: true, force: true });
  });
  // Its processes and network are this computer's; its firewall is none, whatever this computer has.
  await mkdir(join(home, "root"));
  await symlink("/proc", join(home, "root", "proc"));
  const place = { platform: mac ? "darwin" : "linux", home, env, uid: process.getuid(), root: join(home, "root") };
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
export async function connected(t, { mac = false, holds = [], prepare = async () => {} } = {}) {
  const home = await computer(t);
  const work = await computer(t, { mac });
  await prepare({ home, work });
  const files = await infinitary(work.home, ID, mac ? { data: join(work.home, "Library", "Application Support", "infinitary") } : {});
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
  const said = await both.follow(both.work, nearby((await both.read()).setup.command));
  await both.follow(both.home, lineWith(said, " add "));
  return { ...both, said };
}
