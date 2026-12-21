import assert from "node:assert/strict";
import { chmod, lstat, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPairedServer } from "../paired.server.ts";
import { homeAddress, readReceiverState } from "../receiver.server.ts";
import { command, computer, freePort, infinitary, readText, until } from "./helper-fixtures.mjs";
import { serverContext } from "./paired-fixtures.mjs";

// The helper's installers, run as the panel and the guide show them, between two temporary homes over real SSH.
// The sources are the accepted plan and the request that came with it: tell people "what command they need to run",
// for "a seamless setup". Service managers are stand-ins; see helper-fixtures.mjs for what that leaves out.

const ID = "4b1c9a52-7d2e-4f0a-9a3e-0c5d8b6f1e27";
const RECEIVER = "~/.local/libexec/herq-queue-helper/helper/install-receiver.sh";
const SENDER = "~/.local/share/herq-queue-helper/app/helper/install-sender.mjs";
const MAC_SENDER = "~/Library/Application\\ Support/herq-queue-helper/app/helper/install-sender.mjs";

const missing = async () => {
  if (process.platform !== "linux") return "the receiver runs on Linux";
  for (const [program, args] of [["ssh", ["-V"]], ["git", ["--version"]]]) if ((await command(program, args, process.env)).code) return `${program} is missing`;
  if (!(await Promise.all(["/usr/sbin/sshd", "/usr/bin/sshd"].map((path) => lstat(path).then(() => true, () => false)))).includes(true)) return "OpenSSH's server is missing";
  return !homeAddress(await readText("/proc/net/route"), networkInterfaces()) && "this computer is on no network";
};
const skip = await missing();

/** The receiver here answers on this computer alone, so a command's address is swapped for that one. */
const nearby = (shown) => shown.replace(/--to ([^@ ]+)@\S+/, "--to $1@127.0.0.1");
const lineWith = (text, words) => text.split("\n").find((line) => line.includes(words))?.trim();
const gone = (path) => lstat(path).then(() => false, () => true);

/** Both computers with the queue arriving. */
async function connected(t, { mac = false, holds = [] } = {}) {
  const home = await computer(t);
  const work = await computer(t, { mac });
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

async function setUp(t, options) {
  const both = await connected(t, options);
  await both.follow(both.home, `${(await both.read()).setup.command} --port ${both.port}`);
  const said = await both.follow(both.work, nearby((await both.read()).setup.command));
  await both.follow(both.home, lineWith(said, " add "));
  return { ...both, said };
}

test("following the panel's commands one by one brings the other computer's queue in", { skip }, async (t) => {
  const at = Date.now() - 60_000;
  const { home, work, port, read, follow } = await connected(t, {
    holds: [{ id: "a", taskId: "MILL-1", joined: at, admitted: at, state: "running", demand: { cpu: 2, memoryBytes: 1024 ** 3 } }],
  });
  const first = (await read()).setup;
  assert.deepEqual([first.step, first.on], ["install-receiver", "home"]);
  const installed = await follow(home, `${first.command} --port ${port}`);
  const second = (await read()).setup;
  assert.deepEqual([second.step, second.on], ["install-sender", "paired"]);
  assert.ok(second.command.includes(` --computer ${ID} `));
  // The receiver's installer prints the same command for any computer, so nobody needs the panel for it.
  assert.equal(lineWith(installed, "install-sender.mjs"), second.command.replace(` --computer ${ID}`, ""));
  const third = lineWith(await follow(work, nearby(second.command)), " add ");
  assert.match(await follow(home, third), /Its queue has arrived\./);
  const { queue, setup } = await read();
  assert.deepEqual([queue.status, queue.runs.map(({ taskId }) => taskId), setup], ["live", ["MILL-1"], undefined]);
});

test("the sender's command refuses to run on a computer the panel did not name", { skip }, async (t) => {
  const { home, port, read, follow } = await connected(t);
  await follow(home, `${(await read()).setup.command} --port ${port}`);
  const other = await computer(t);
  await infinitary(other.home, "another-computer");
  const result = await other.sh(nearby((await read()).setup.command));
  assert.equal(result.code, 1);
  assert.match(result.err, /This command is for another computer/);
  assert.equal(await gone(join(other.home, ".local/share/herq-queue-helper")), true);
});

test("each check says what is wrong and the command that puts it right", { skip }, async (t) => {
  const { home, work, follow } = await setUp(t);
  const check = async (side, words) => {
    const { code, out } = await side.sh(`${words} check`);
    return { code, fixes: out.split("\n").filter((line) => line.startsWith("Fix")), out };
  };
  assert.deepEqual([(await check(home, RECEIVER)).code, (await check(work, SENDER)).code], [0, 0]);

  // A stopped service, on each side: the check's own command starts it again.
  for (const [side, words, service] of [[home, RECEIVER, "herq-queue-receiver.service"], [work, SENDER, "herq-queue-sender.service"]]) {
    await follow(side, `systemctl --user disable --now ${service}`);
    const { code, fixes, out } = await check(side, words);
    assert.equal(code, 1);
    assert.match(fixes[0], /not running/);
    await follow(side, lineWith(out, "systemctl --user restart"));
    assert.equal((await check(side, words)).fixes.some((line) => /not running/.test(line)), false);
  }

  // A computer whose key was taken away: both sides give the command that adds it again.
  await follow(home, `${RECEIVER} remove ${ID}`);
  assert.match((await check(home, RECEIVER)).out, /No computer is added yet/);
  const refused = await until(async () => {
    const { out } = await check(work, SENDER);
    return lineWith(out, " add ");
  });
  await follow(home, refused);
  assert.ok(await until(async () => (await check(work, SENDER)).code === 0));

  // A home that was set up anew has another key, which the sender must not accept by itself.
  await follow(home, `rm ~/.config/herq-queue-helper/host_ed25519* && systemctl --user disable herq-queue-receiver.service && ${RECEIVER} --port $(sed -n 's/^Port //p' ~/.config/herq-queue-helper/sshd_config)`);
  assert.ok(await until(async () => /The home computer's key has changed/.test((await check(work, SENDER)).out)));
});

test("a sender's key can only send that computer's queue, and wrong keys lock nobody out", { skip }, async (t) => {
  const { home, work, port, follow } = await setUp(t);
  const folder = join(work.home, ".local/share/herq-queue-helper");
  await follow(work, "systemctl --user disable herq-queue-sender.service");
  const { env } = work;
  const user = process.env.USER;
  const known = ["-F", "none", "-p", String(port), "-o", `UserKnownHostsFile=${join(folder, "known_hosts")}`, "-o", "HostKeyAlias=herq-queue-home", "-o", "BatchMode=yes", "-o", "IdentityAgent=none", "-o", "IdentitiesOnly=yes"];
  const right = [...known, "-i", join(folder, "id_ed25519")];
  const to = `${user}@127.0.0.1`;

  const mark = join(home.home, "made-by-a-command");
  const asked = await command("ssh", [...right, to, `touch ${mark}`], env);
  assert.deepEqual([asked.code, /this key can only send a queue/.test(asked.err), await gone(mark)], [65, true, true]);
  const terminal = await command("ssh", ["-tt", ...right, to], env);
  assert.match(terminal.err, /PTY allocation request failed/);
  // The forwarded port would reach the receiver itself, which greets everyone who connects.
  const through = await command("ssh", [...right, "-W", `127.0.0.1:${port}`, to], env);
  assert.deepEqual([through.code === 0, through.out.includes("SSH-2.0")], [false, false]);
  await writeFile(join(work.home, "batch"), `get ${join(home.home, ".config/herq-queue-helper/receiver.json")} ${join(work.home, "taken")}\n`);
  await command("sftp", ["-F", "none", "-P", String(port), ...right.slice(4), "-b", join(work.home, "batch"), to], env);
  assert.equal(await gone(join(work.home, "taken")), true);

  // Seen first in a test from Windows 11: OpenSSH 9.8 and later refuses an address for a while after repeated failures.
  await command("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", join(work.home, "wrong")], env);
  for (let tries = 0; tries < 12; tries++) {
    const wrong = await command("ssh", [...known, "-i", join(work.home, "wrong"), to], env);
    assert.match(wrong.err, /Permission denied \(publickey\)/);
  }
  const after = await command("ssh", [...right, to], env, "");
  assert.match(after.out, /^ready \d+$/m);
});

test("each computer needs a key of its own, and nothing but a key reaches the home's key file", { skip }, async (t) => {
  const { home, port, read, follow } = await connected(t);
  await follow(home, `${(await read()).setup.command} --port ${port}`);
  const keys = join(home.home, ".config/herq-queue-helper/authorized_keys");
  const publicKey = async (name) => {
    await command("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "someone@example.invalid", "-f", join(home.home, name)], home.env);
    return (await readText(join(home.home, `${name}.pub`))).trim();
  };
  const one = await publicKey("one");
  // Adding then waits for a first queue, which never comes here. The key is in place before that.
  assert.match((await home.sh(`timeout 3 ${RECEIVER} add first-1 '${one}'`)).out, /Added first-1/);
  for (const bad of ["ssh-rsa AAAA", `${one}\nssh-ed25519 AAAA`, `command="id" ${one}`, one.replace("AAAAC3", "AAAAC4"), one]) {
    const { code, err } = await home.sh(`${RECEIVER} add second-2 '${bad}'`);
    assert.deepEqual([code, /not an Ed25519 public key|already belongs to first-1/.test(err)], [1, true], bad);
  }
  const lines = (await readText(keys)).split("\n").filter((line) => line && !line.startsWith("#"));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^restrict,command="'[^' ]+' '[^']+receive-queue\.mjs' --folder '[^']+' first-1" ssh-ed25519 [A-Za-z0-9+/=]+$/);
  assert.doesNotMatch(lines[0], /example\.invalid/);
  assert.equal((await stat(keys)).mode & 0o777, 0o600);
});

test("an install that cannot work says why and leaves nothing for the panel to believe", { skip }, async (t) => {
  const home = await computer(t);
  const { command: install } = (await createPairedServer(home.place).read({ computerId: ID }, serverContext().context)).setup;
  const taken = createServer((socket) => socket.end("hello\n")).listen(0, "127.0.0.1");
  t.after(() => taken.close());
  await until(() => taken.address());
  const busy = await home.sh(`${install} --port ${taken.address().port}`);
  assert.deepEqual([busy.code, busy.err.trim()], [1, `Another program uses port ${taken.address().port}. Choose another one: --port <number>`]);
  await chmod(home.home, 0o777);
  const open = await home.sh(`${install} --port ${await freePort()}`);
  await chmod(home.home, 0o700);
  assert.equal(open.code, 1);
  assert.match(open.err, new RegExp(`Run: chmod go-w ${home.home}`));
  assert.equal(await readReceiverState(home.place), null);
});

test("removing both sides leaves nothing of them behind", { skip }, async (t) => {
  const { home, work, follow } = await setUp(t);
  assert.match(await follow(work, `${SENDER} uninstall`), new RegExp(`install-receiver\\.sh remove ${ID}`));
  await follow(home, `${RECEIVER} uninstall`);
  for (const side of [home, work]) {
    const { out } = await side.sh("find ~/.config ~/.local ~/run ~/services -name '*herq*' 2>/dev/null; ls ~/services");
    assert.equal(out, "");
  }
  // Infinitary's own files on the sending computer stay.
  assert.deepEqual((await readdir(join(work.home, ".config/infinitary/work"))).sort(), ["home.json", "load", "running.lock"]);
});

test("a Mac's sender runs as its account's own launch agent, from a folder with a space in its name", { skip }, async (t) => {
  const { work, read, follow } = await setUp(t, { mac: true });
  assert.equal((await read()).queue.status, "live");
  const agent = join(work.home, "Library/LaunchAgents/herq.queue-sender.plist");
  const text = await readFile(agent, "utf8");
  for (const key of ["RunAtLoad", "KeepAlive"]) assert.match(text, new RegExp(`<key>${key}</key>\\s*<true/>`));
  assert.ok(text.includes(`<string>${work.home}/Library/Application Support/herq-queue-helper/app/helper/queue-sender.mjs</string>`));
  assert.match(await follow(work, `${MAC_SENDER} check`), /OK {2}The queue is arriving on the home computer\./);
  await follow(work, `${MAC_SENDER} uninstall`);
  assert.deepEqual([await gone(agent), await gone(join(work.home, "Library/Application Support/herq-queue-helper"))], [true, true]);
});
