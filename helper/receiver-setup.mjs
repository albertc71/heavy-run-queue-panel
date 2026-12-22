// Sets up, checks and removes the home's receiver: an SSH service of its own, run by this account, that lets each
// allowed computer do one thing, which is to send its queue. install-receiver.sh starts it.
import { readFile, readdir, rm, stat } from "node:fs/promises";
import { connect } from "node:net";
import { hostname, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { LEASE_MS, RECEIVER_PORT, isComputerId, newestSeq, parseSaved, savedName } from "../paired.ts";
import { thisPlace } from "../place.server.ts";
import {
  RECEIVER_UNIT, firewallOf, installReceiverCommand, installSenderCommand, installerCommand, parseReceiverState, readHomeAddress,
  readReceiverState, readSendAddresses, receiverPaths, receiverRuns, savedUfwAllows, ufwCommand, windowsSenderCommand,
} from "../receiver.server.ts";
import {
  Stop, findProgram, installScripts, keyPair, must, plainPath, publicKey, removeFolder, removeUnit, run, stableNode, start,
  startUnit, userUnit, writeWhole,
} from "./setup.mjs";

const FILES = [
  "line.ts", "paired.ts", "place.server.ts", "receiver.server.ts",
  "helper/install-receiver.sh", "helper/receiver-setup.mjs", "helper/receive-queue.mjs", "helper/setup.mjs",
];
/** Longer than the sender's longest pause between two tries, which is 10 seconds. */
const FIRST_QUEUE_WITHIN_MS = 15_000;
const START_WITHIN_MS = 5_000;

const place = thisPlace();
const paths = receiverPaths(place);
const own = {
  hostKey: join(paths.config, "host_ed25519"),
  keys: join(paths.config, "authorized_keys"),
  config: join(paths.config, "sshd_config"),
  unit: userUnit(place.home, place.env, RECEIVER_UNIT),
};
const say = (words) => console.log(words);
const exists = (path) => stat(path).then(() => true, () => false);

async function findSshd() {
  const places = ["/usr/sbin", "/usr/bin", "/sbin", "/usr/local/sbin", ...(place.env.PATH ?? "").split(":")];
  const found = await findProgram("sshd", places);
  if (found) return plainPath(found);
  throw new Stop(`OpenSSH's server is missing. Install it, then run this again:
  Ubuntu, Debian:  sudo apt install openssh-server
  Fedora:          sudo dnf install openssh-server
  Arch:            sudo pacman -S openssh
On Ubuntu and Debian this also starts an SSH service on port 22. The queue does not need it: sudo systemctl disable --now ssh.socket ssh.service`);
}

/** OpenSSH ignores a key file that others could change, in any folder above it, and says so only in its log. */
async function checkFolders() {
  for (let folder = dirname(paths.config); ; folder = dirname(folder)) {
    const { mode } = await stat(folder).catch(() => ({ mode: 0 }));
    // A sticky folder, such as /tmp, lets nobody replace what is not theirs, but OpenSSH refuses it all the same.
    if (mode & 0o022) throw new Stop(`Other accounts can write to ${folder}, so OpenSSH would refuse the keys. Run: chmod go-w ${folder}`);
    if (folder === place.home || folder === dirname(folder)) return;
  }
}

/** What answers on the port: an SSH service, something else, or nothing. */
function answering(port) {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    const done = (what) => { socket.destroy(); resolve(what); };
    socket.setTimeout(2_000, () => done("other"));
    socket.once("error", () => done("nothing"));
    socket.once("data", (bytes) => done(bytes.toString("latin1").startsWith("SSH-2.0-") ? "ssh" : "other"));
  });
}

function sshdConfig(port, user, extra) {
  return `# Written by install-receiver.sh. Only the keys in ${own.keys} get in, and each can only send its own queue.
Port ${port}
AddressFamily inet
HostKey "${own.hostKey}"
PidFile "${paths.pid}"
AuthorizedKeysFile "${own.keys}"
AllowUsers ${user}
AuthenticationMethods publickey
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
UsePAM no
StrictModes yes
DisableForwarding yes
PermitTTY no
PermitTunnel no
PermitUserEnvironment no
PermitUserRC no
MaxAuthTries 3
MaxSessions 1
MaxStartups 10:30:30
LoginGraceTime 20
ClientAliveInterval 15
ClientAliveCountMax 2
${extra}`;
}

/**
 * OpenSSH 9.8 and later refuses an address for a while after wrong keys. A computer whose key is not added yet keeps
 * trying, so it would lock itself out, with everything behind its address. No password can be guessed here, so the
 * refusal protects nothing. Older versions do not know the setting and would not start with it.
 */
async function lockoutSetting(sshd) {
  const setting = "PerSourcePenalties no";
  return (await run(sshd, ["-t", "-f", "/dev/null", "-h", own.hostKey, "-o", setting])).ok ? `${setting}\n` : "";
}

const unitText = (sshd) => `[Unit]
Description=Receives other computers' heavy-run queues
StartLimitIntervalSec=0

[Service]
ExecStart=${sshd} -D -e -f "${own.config}"
RuntimeDirectory=herq-queue-helper herq-queue-helper/paired-queues.d
RuntimeDirectoryMode=0700
RuntimeDirectoryPreserve=yes
UMask=0077
NoNewPrivileges=yes
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`;

const KEY_LINE = /^restrict,command="[^"]* ([A-Za-z0-9_-]{1,64})" (ssh-ed25519 [A-Za-z0-9+/=]+)$/;

/** The allowed computers and their keys, from the file OpenSSH itself reads. Lines this helper did not write are left out. */
async function readKeys() {
  const text = await readFile(own.keys, "utf8").catch(() => "");
  return new Map(text.split("\n").flatMap((line) => {
    const [, id, key] = KEY_LINE.exec(line) ?? [];
    return id ? [[id, key]] : [];
  }));
}

/** Each key runs the receiver for its own computer id and nothing else, whatever the sender asks for. */
async function writeKeys(keys) {
  const node = await stableNode();
  const command = `'${node}' '${plainPath(join(paths.scripts, "helper", "receive-queue.mjs"))}' --folder '${plainPath(paths.queues)}'`;
  const lines = [...keys].map(([id, key]) => `restrict,command="${command} ${id}" ${key}`);
  await writeWhole(own.keys, ["# Written by install-receiver.sh. Add and remove computers with it.", ...lines, ""].join("\n"));
}

/** How a sender reaches this computer: by its .local name where that is announced, then by its addresses. */
async function sendTo(port, user) {
  const name = hostname().split(".")[0];
  const announced = await exists(join(place.root, "run/avahi-daemon/pid"));
  const hosts = [...(announced && /^[A-Za-z0-9-]+$/.test(name) ? [`${name}.local`] : []), ...await readSendAddresses(place)];
  if (!hosts.length) throw new Stop("This computer is not on a network. Connect it, then run this again.");
  return `--to ${user}@${hosts.join(",")} --port ${port} --host-key '${await keyPair(own.hostKey)}'`;
}

/** What the panel reads. An install writes it last, so it never names a receiver that is not there. */
async function stateOf(port, keys) {
  const { username } = userInfo();
  const state = parseReceiverState({
    v: 1, port, queues: paths.queues, pid: paths.pid, computers: [...keys.keys()], sendTo: await sendTo(port, username),
  });
  if (!state) throw new Stop(`This account's name has a character the setup cannot use: ${username}`);
  return state;
}
const writeState = (state) => writeWhole(paths.state, JSON.stringify(state, null, 2));

async function installed() {
  const state = await readReceiverState(place);
  if (!state) throw new Stop(`No receiver is installed. Run:\n  ${installReceiverCommand}`);
  return state;
}

async function firewallLine(port, firewall) {
  if (firewall === "blocked") return `This computer's firewall blocks port ${port}. Run:\n  ${ufwCommand(port, (await readHomeAddress(place))?.network)}`;
  if ((await run("systemctl", ["is-active", "firewalld"])).ok) {
    return `If no queue arrives, let port ${port} through this computer's firewall:\n  sudo firewall-cmd --permanent --add-port=${port}/tcp && sudo firewall-cmd --reload`;
  }
  if (firewall === "unknown") return `If no queue arrives, let port ${port} through this computer's firewall:\n  ${ufwCommand(port, (await readHomeAddress(place))?.network)}`;
  return "";
}

/** What closes the port again, for someone who opened it. */
async function closingLines(port) {
  const lines = (words, commands) => commands.length ? [[words, ...new Set(commands)].join("\n  ")] : [];
  const close = (commands) => lines(`If you opened port ${port} for it, close it again:`, commands);
  if ((await run("systemctl", ["is-active", "firewalld"])).ok) {
    return close([`sudo firewall-cmd --permanent --remove-port=${port}/tcp && sudo firewall-cmd --reload`]);
  }
  // Each saved rule in its own words: a home that moved can hold one for every network it was on.
  const rules = await savedUfwAllows(port, place);
  if (rules) {
    const deletions = (portAlone) => rules.filter((rule) => rule.portAlone === portAlone).map((rule) => rule.deletion);
    return [
      ...close(deletions(true)),
      ...lines(`Rules that let in port ${port} and more. Delete one only if nothing else needs it:`, deletions(false)),
    ];
  }
  if (await firewallOf(port, place) === "none") return [];
  return [
    ...close([ufwCommand(port, (await readHomeAddress(place))?.network, "delete allow")]),
    ...lines(`This account cannot read ufw's rules, so that is a guess. List them, then delete each one for port ${port}:`, ["sudo ufw show added"]),
  ];
}

async function install(args) {
  const { username } = userInfo();
  const before = await readReceiverState(place);
  const port = args.length ? Number(args[0] === "--port" && args.length === 2 ? args[1] : Number.NaN) : before?.port ?? RECEIVER_PORT;
  if (!Number.isInteger(port) || port < 1_024 || port > 65_535) throw new Stop("Usage: install-receiver.sh [--port <1024 to 65535>]");
  const sshd = await findSshd();
  await checkFolders();
  for (const path of [paths.config, paths.runtime, paths.scripts]) plainPath(path);
  if (!(before?.port === port && await receiverRuns(before, place)) && await answering(port) !== "nothing") {
    throw new Stop(`Another program uses port ${port}. Choose another one: --port <number>`);
  }
  await installScripts(paths.scripts, FILES);
  const hostKey = await keyPair(own.hostKey);
  const keys = await readKeys();
  const state = await stateOf(port, keys);
  await writeKeys(keys);
  await writeWhole(own.config, sshdConfig(port, username, await lockoutSetting(sshd)));
  await must(sshd, ["-t", "-f", own.config], "OpenSSH does not accept the receiver's settings.");
  await startUnit(own.unit, RECEIVER_UNIT, unitText(sshd));
  for (const until = Date.now() + START_WITHIN_MS; await answering(port) !== "ssh"; await wait(200)) {
    if (Date.now() > until) throw new Stop(`The receiver did not start. To see why, run:\n  journalctl --user -u ${RECEIVER_UNIT} -n 20`);
  }
  await writeState(state);
  say(`The queue receiver is running on port ${port}.\nHost key: ${hostKey}\n`);
  const network = (await readHomeAddress(place))?.network;
  const firewall = await firewallLine(port, await firewallOf(port, place, lastArrival(await received(keys)), network));
  if (firewall) say(`${firewall}\n`);
  say(`On the computer whose queue you want here, run:\n${senderCommands(state.sendTo, undefined, "  ")}`);
}

const senderCommands = (sendTo, computer, indent) => [
  "Mac or Linux:", `  ${installSenderCommand(sendTo, computer)}`, "Windows, in PowerShell:", `  ${windowsSenderCommand(sendTo, computer)}`,
].map((line) => `${indent}${line}`).join("\n");

async function newest(id) {
  const seq = newestSeq(await readdir(paths.queues).catch(() => []), id);
  if (!seq) return undefined;
  return parseSaved(JSON.parse(await readFile(join(paths.queues, savedName(id, seq)), "utf8").catch(() => "null"))) ?? undefined;
}
/** Each allowed computer's newest queue, undefined where none arrived. */
const received = async (keys) => new Map(await Promise.all([...keys.keys()].map(async (id) => [id, await newest(id)])));
const lastArrival = (saved) => Math.max(0, ...[...saved.values()].map((queue) => queue?.receivedAt ?? 0));
const arrives = (saved) => !!saved && Math.abs(Date.now() - saved.receivedAt) < LEASE_MS;

/** A key that was replaced or removed stops at once: OpenSSH checks a key only when a connection starts. */
async function dropConnections(id) {
  await must("systemctl", ["--user", "restart", RECEIVER_UNIT], "The receiver could not be restarted.");
  for (const name of await readdir(paths.queues).catch(() => [])) if (name.startsWith(`${id}.`)) await rm(join(paths.queues, name), { force: true });
}

async function add([id, ...rest]) {
  if (!isComputerId(id) || !rest.length) throw new Stop("Usage: install-receiver.sh add <computer> '<key>'");
  const state = await installed();
  const key = publicKey(rest.join(" "));
  const keys = await readKeys();
  for (const [other, known] of keys) {
    if (known === key && other !== id) throw new Stop(`This key already belongs to ${other}. Each computer needs its own.`);
  }
  const replaced = keys.has(id) && keys.get(id) !== key;
  keys.set(id, key);
  await writeKeys(keys);
  if (replaced) await dropConnections(id);
  await writeState({ ...state, computers: [...keys.keys()] });
  say(`Added ${id}. Waiting for its queue.`);
  for (const until = Date.now() + FIRST_QUEUE_WITHIN_MS; Date.now() < until; await wait(300)) {
    if (arrives(await newest(id))) return say("Its queue has arrived.");
  }
  say(`No queue yet. To see why, run:\n  ${installerCommand(place, `check ${id}`)}`);
  return 1;
}

async function remove([id, ...rest]) {
  if (!isComputerId(id) || rest.length) throw new Stop("Usage: install-receiver.sh remove <computer>");
  const state = await installed();
  const keys = await readKeys();
  keys.delete(id);
  await writeKeys(keys);
  // At once and every time: what comes later could fail, and a second try finds the key already gone.
  await dropConnections(id);
  await writeState({ ...state, computers: [...keys.keys()] });
  say(`${id} can no longer send its queue here.`);
}

async function check([id, ...rest]) {
  if (rest.length || (id !== undefined && !isComputerId(id))) throw new Stop("Usage: install-receiver.sh check [computer]");
  const { port } = await installed();
  const keys = await readKeys();
  const state = await stateOf(port, keys);
  await writeState(state);
  let wrong = 0;
  const line = (right, words) => {
    if (!right) wrong++;
    say(`${right ? "OK " : "Fix"} ${words}`);
  };
  const runs = await receiverRuns(state, place) && await answering(port) === "ssh";
  line(runs, runs ? `The receiver is running on port ${port}.` : `The receiver is not running. Run:\n      systemctl --user restart ${RECEIVER_UNIT}\n    If that does not help: journalctl --user -u ${RECEIVER_UNIT} -n 20`);
  const nodes = (await readFile(own.keys, "utf8").catch(() => "")).match(/command="'([^']+)'/)?.[1];
  if (nodes && !await exists(nodes)) line(false, `The Node this receiver was set up with is gone. Run:\n      ${installReceiverCommand}`);
  const saved = await received(keys);
  const firewall = await firewallOf(port, place, lastArrival(saved), (await readHomeAddress(place))?.network);
  const closed = await firewallLine(port, firewall);
  if (firewall === "blocked") line(false, closed.replaceAll("\n", "\n    "));
  else if (firewall === "open") line(true, `The firewall lets port ${port} through.`);

  const asked = id === undefined ? [...keys.keys()] : [id];
  let arriving = asked.length > 0;
  for (const computer of asked) {
    const queue = saved.get(computer);
    if (keys.has(computer) && arrives(queue)) {
      line(true, `${computer}: its queue arrived ${Math.max(0, Math.round((Date.now() - queue.receivedAt) / 1_000))} seconds ago.`);
      continue;
    }
    arriving = false;
    if (!keys.has(computer)) line(false, `${computer} is not added. On that computer, run:\n${senderCommands(state.sendTo, computer, "      ")}`);
    else line(false, `${computer}: ${queue ? "its queue stopped arriving" : "no queue has arrived"}. On that computer, run:
      Mac:      ~/Library/Application\\ Support/herq-queue-helper/app/helper/install-sender.mjs check
      Linux:    ~/.local/share/herq-queue-helper/app/helper/install-sender.mjs check
      Windows:  node "$env:LOCALAPPDATA\\herq-queue-helper\\app\\helper\\install-sender.mjs" check
    If there is no such file, run this there instead:\n${senderCommands(state.sendTo, computer, "      ")}`);
  }
  if (!asked.length) say(`    No computer is added yet. On the computer whose queue you want here, run:\n${senderCommands(state.sendTo, undefined, "      ")}`);
  // A sender behind a closed port never gets as far as being added, so this may not wait for that.
  if (!arriving && closed && firewall !== "blocked" && firewall !== "open") say(`    ${closed.replaceAll("\n", "\n    ")}`);
  return wrong ? 1 : 0;
}

async function uninstall(args) {
  if (args.length) throw new Stop("Usage: install-receiver.sh uninstall");
  const state = await readReceiverState(place);
  const closing = state ? await closingLines(state.port) : [];
  // The panel stops offering the receiver before anything of it goes.
  await rm(paths.state, { force: true });
  await removeUnit(own.unit, RECEIVER_UNIT);
  for (const folder of [paths.config, paths.runtime, paths.scripts]) await removeFolder(folder);
  say("The queue receiver is removed.");
  for (const lines of closing) say(lines);
}

await start(async ([command = "install", ...args]) => {
  switch (command) {
    case "install": return install(args);
    case "add": return add(args);
    case "remove": return remove(args);
    case "check": return check(args);
    case "uninstall": return uninstall(args);
    default:
      if (command.startsWith("--")) return install([command, ...args]);
      throw new Stop("Usage: install-receiver.sh [--port <number>] | add <computer> '<key>' | remove <computer> | check [computer] | uninstall");
  }
});
