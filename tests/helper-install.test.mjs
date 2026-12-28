import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { createPairedServer } from "../paired.server.ts";
import { readReceiverState } from "../receiver.server.ts";
import { cleanUp } from "./clean-up.mjs";
import {
  ID, RECEIVER, SENDER, assertRealUse, command, computer, connected, freePort, gone, infinitary, lineWith, missing, nearby, readText, setUp, until,
} from "./helper-fixtures.mjs";
import { serverContext } from "./paired-fixtures.mjs";
import { RUNNER_BYTES, placedByHelper } from "./proc-fixtures.mjs";

// The helper's installers, run as the panel and the guide show them, between two temporary homes over real SSH.
// The sources are the accepted plan and the request that came with it: tell people "what command they need to run",
// for "a seamless setup". Service managers are stand-ins; see helper-fixtures.mjs for what that leaves out.

const skip = await missing();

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

// Reported from a paired computer's queue: the panel "doesn't show the actual consumed cpu and ram". The sender runs from
// its own copy of these files, so one missing from that copy would keep it from starting.
test("an installed sender says what a running program uses, and the home's panel gets it", { skip }, async (t) => {
  const { files, read } = await setUp(t);
  const busy = spawn(process.execPath, ["-e", "const end=Date.now()+60000;while(Date.now()<end);"], { detached: true, stdio: "ignore" });
  cleanUp(t, () => busy.kill("SIGKILL"));
  const stat = await readFile(`/proc/${busy.pid}/stat`, "utf8");
  const at = Date.now();
  await files.holds([{
    id: "a", taskId: "MILL-1", joined: at, admitted: at, state: "running", demand: { cpu: 6, memoryBytes: 1024 ** 3 },
    pid: busy.pid, started: `linux:${stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]}`,
  }]);
  await assertRealUse(busy.pid, read);
});

// Asked for: measuring a run that only keeps a place for work done elsewhere is an option, "disabled by default", whose
// cost is said when it is turned on. A paired Linux computer's sender has its own.
test("a sender measures a placed run's work only once asked to, says what that costs, and keeps the choice", { skip }, async (t) => {
  const { files, read, work, follow } = await setUp(t);
  const { hold } = await placedByHelper(t);
  await files.holds([hold]);
  const sent = (fits) => until(async () => {
    const memoryBytes = (await read()).queue.use?.runs.a?.memoryBytes;
    return memoryBytes != null && fits(memoryBytes) && memoryBytes;
  });
  const places = (bytes) => bytes < RUNNER_BYTES;
  const works = (bytes) => bytes > RUNNER_BYTES;
  assert.ok(await sent(places), "as installed, the run reads as the programs keeping its place");

  assert.match(await follow(work, `${SENDER} --placeholder-runs on`), /reads a command line[\s\S]*--placeholder-runs off/);
  assert.ok(await sent(works), "once on, the run reads as the work");

  assert.doesNotMatch(await follow(work, SENDER), /command line/);
  assert.equal(JSON.parse(await readText(join(work.home, ".local/share/herq-queue-helper/sender.json"))).placeholderRuns, true);

  assert.notEqual((await work.sh(`${SENDER} --placeholder-runs yes`)).code, 0);
  await follow(work, `${SENDER} --placeholder-runs off`);
  assert.ok(await sent(places), "off again, the run reads as before");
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

test("setup works where the account's own folder is a symbolic link", { skip }, async (t) => {
  const { read } = await setUp(t, {
    prepare: ({ home, work }) => Promise.all([home, work].map(async (side) => {
      await mkdir(join(side.home, "moved"));
      await symlink(join(side.home, "moved"), join(side.home, ".local"));
    })),
  });
  assert.equal((await read()).queue.status, "live");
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
  // Nothing has to close it, as with freePort: Node skips a test's later clean-up once an earlier one fails.
  const taken = createServer((socket) => socket.end("hello\n")).listen(0, "127.0.0.1").unref();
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
