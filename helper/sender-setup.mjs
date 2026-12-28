// Sets up, checks and removes the sender on a Mac, Linux or Windows computer. install-sender.mjs starts it.
import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { isObject } from "../line.ts";
import { isComputerId } from "../paired.ts";
import { dataFolder, thisPlace } from "../place.server.ts";
import { HOST_ALIAS, OTHER_KEY, REFUSED, lockOf, logOf, openConnection, readQueue, readStatus, statusOf } from "./queue-sender.mjs";
import { NO_SSH, lockKey, sshTool, windowsTask } from "./windows.mjs";
import {
  Stop, installScripts, keyPair, must, plainPath, publicKey, removeFolder, removeUnit, run, stableNode, start, startUnit,
  userUnit, writeWhole,
} from "./setup.mjs";

const FILES = [
  "journal.ts", "line.ts", "log-queue.server.ts", "paired.ts", "place.server.ts", "proc-usage.ts",
  "helper/install-sender.mjs", "helper/sender-setup.mjs", "helper/queue-sender.mjs", "helper/setup.mjs",
  "helper/windows.mjs", "helper/windows-use.mjs",
];
const UNIT = "herq-queue-sender.service";
const AGENT = "herq.queue-sender";
/** Long enough for the sender's longest pause and then a try of each address, which ssh gives up after 5 seconds. */
const connectWithinMs = ({ hosts }) => 20_000 + 5_000 * hosts.length;
/** The home's own copy of its installer; its place is the same on every home. */
const HOME_INSTALLER = "~/.local/libexec/herq-queue-helper/helper/install-receiver.sh";

const place = thisPlace();
const mac = place.platform === "darwin";
const windows = place.platform === "win32";
/** Windows neither moves nor removes a folder that some program was started in. Anything else is thrown on. */
const inUse = (error) => {
  if (!windows || !["EACCES", "EBUSY", "EPERM"].includes(error.code)) throw error;
  return true;
};
const programs = () => {
  if (mac) return join(place.home, "Library", "Application Support");
  if (windows) return place.env.LOCALAPPDATA || join(place.home, "AppData", "Local");
  return place.env.XDG_DATA_HOME || join(place.home, ".local", "share");
};
const folder = join(programs(), "herq-queue-helper");
const own = {
  app: join(folder, "app"),
  key: join(folder, "id_ed25519"),
  hosts: join(folder, "known_hosts"),
  config: join(folder, "sender.json"),
  status: statusOf(folder),
  unit: userUnit(place.home, place.env, UNIT),
  agent: join(place.home, "Library", "LaunchAgents", `${AGENT}.plist`),
};
const say = (words) => console.log(words);
const exists = (path) => stat(path).then(() => true, () => false);
const readJson = (path) => readFile(path, "utf8").then(JSON.parse).catch(() => null);

const xml = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const agentText = (words) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${AGENT}</string>
  <key>ProgramArguments</key>
  <array>
${words.map((word) => `    <string>${xml(word)}</string>`).join("\n")}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
</dict>
</plist>
`;
const unitText = (words) => `[Unit]
Description=Sends this computer's heavy-run queue to the home computer
StartLimitIntervalSec=0

[Service]
ExecStart=${words.map((word) => `"${word}"`).join(" ")}
UMask=0077
NoNewPrivileges=yes
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`;

const agent = `gui/${place.uid}/${AGENT}`;
/** launchd removes a service a moment after it says so, and refuses to add one that is still there. */
async function stopAgent() {
  await run("launchctl", ["bootout", agent]);
  for (let tries = 0; tries < 50 && (await run("launchctl", ["print", agent])).ok; tries++) await wait(100);
}

const sender = join(own.app, "helper", "queue-sender.mjs");
const task = windowsTask(sender, HOST_ALIAS);
/** Node itself then refuses the sender every other file, so no mistake here can ever open Infinitary's saved queue. */
const only = ({ data }) => [
  "--permission", "--allow-child-process",
  ...[logOf(data), lockOf(data), join(folder, "*")].map((path) => `--allow-fs-read=${path}`),
  `--allow-fs-write=${own.status}`,
];

async function startService(config) {
  const words = [await stableNode(), sender, folder];
  if (windows) return task.start([words[0], ...only(config), sender, folder]);
  if (!mac) return startUnit(own.unit, UNIT, unitText(words));
  await writeWhole(own.agent, agentText(words), 0o644);
  await stopAgent();
  await run("launchctl", ["enable", agent]);
  await must("launchctl", ["bootstrap", `gui/${place.uid}`, own.agent], "The service could not be started. Run this in Terminal while you are signed in on this Mac.");
}

const serviceRuns = async () => {
  if (windows) return task.runs();
  if (mac) return /^\s*state = running$/m.test((await run("launchctl", ["print", agent])).out);
  return (await run("systemctl", ["--user", "is-active", UNIT])).ok;
};

const lacksSsh = async () => windows && !await exists(sshTool("ssh"));
const ownKey = () => keyPair(own.key, sshTool("ssh-keygen"));
/** This file as its reader starts it again: Windows does not run a script by its path alone. */
const installer = () => {
  const path = join(own.app, "helper", "install-sender.mjs");
  return windows ? `node "${path}"` : `'${path}'`;
};

/** The id the home computer knows this computer by. The file also holds a private key, so nothing else of it is kept. */
async function ownId(data) {
  const id = (await readJson(join(data, "work", "home.json")))?.grant?.deviceId;
  if (isComputerId(id)) return id;
  throw new Stop("Infinitary on this computer is not connected to a home computer. Connect it in Infinitary first, then run this again.");
}

function asConfig(value) {
  if (!isObject(value) || !/^[A-Za-z0-9._-]+$/.test(value.user) || !Array.isArray(value.hosts) || !value.hosts.length) return null;
  if (!value.hosts.every((host) => /^[A-Za-z0-9][A-Za-z0-9.:-]*$/.test(host)) || !Number.isInteger(value.port) || value.port < 1 || value.port > 65_535) return null;
  if (typeof value.data !== "string" || typeof value.computer !== "string") return null;
  const { user, hosts, port, data, computer } = value;
  return { user, hosts, port, data, computer, placeholderRuns: value.placeholderRuns === true };
}

const saved = async () => asConfig(await readJson(own.config));
const HOW = "Copy the whole command from the queue panel on the home computer and run it again.";

async function settings(args) {
  const { values } = parseArgs({
    args, options: Object.fromEntries(["to", "port", "host-key", "computer", "data", "placeholder-runs"].map((name) => [name, { type: "string" }])),
  });
  const asked = values["placeholder-runs"];
  if (asked !== undefined && asked !== "on" && asked !== "off") throw new Stop("--placeholder-runs takes on or off.");
  const before = await saved();
  // Off until asked for, and kept through every later update.
  const placeholderRuns = asked === undefined ? before?.placeholderRuns === true : asked === "on";
  if (placeholderRuns && place.platform !== "linux") throw new Stop("--placeholder-runs works on Linux only.");
  const data = values.data ?? before?.data ?? dataFolder(place);
  const computer = await ownId(data);
  if (values.computer && values.computer !== computer) throw new Stop("This command is for another computer. Run it on the one the queue panel names.");
  if (!values.to && !values.port && !values["host-key"]) {
    if (!before || !await exists(own.hosts)) throw new Stop(HOW);
    return { config: { ...before, data, computer, placeholderRuns }, turnedOn: asked === "on" };
  }
  const [, user, hosts] = /^([^@]+)@(.+)$/.exec(values.to ?? "") ?? [];
  const config = asConfig({ user, hosts: hosts?.split(","), port: Number(values.port), data, computer, placeholderRuns });
  if (!config || !values["host-key"]) throw new Stop(HOW);
  return { config, hostKey: publicKey(values["host-key"]), turnedOn: asked === "on" };
}

/** What the running service last said. Another try from this terminal could fare differently on a Mac. */
async function outcome(withinMs) {
  let status = null;
  for (const until = Date.now() + withinMs; ; await wait(300)) {
    status = await readStatus(folder);
    if (status?.state === "connected" || refused(status) || Date.now() > until) return status;
  }
}
const refused = (status) => REFUSED.test(status?.said ?? "");

/** macOS can keep a background service off the local network while a program in Terminal gets through. */
async function onlyServiceBlocked(config) {
  if (!mac) return false;
  for (const host of config.hosts) {
    const connection = openConnection(config, folder, host);
    const answer = await connection.answer();
    const words = await connection.close();
    if (answer || REFUSED.test(words ?? "")) return true;
  }
  return false;
}

/** The one next step, or nothing when the queue arrives. */
async function nextStep(config, status, mayBeBlocked = true) {
  if (status?.state === "connected") return "";
  const said = status?.said ?? "it gave no answer";
  if (refused(status)) {
    return `Now run this on the home computer:\n  ${HOME_INSTALLER} add ${config.computer} '${await ownKey()}'`;
  }
  if (OTHER_KEY.test(said)) return `The home computer's key has changed. ${HOW}`;
  if (mayBeBlocked && await onlyServiceBlocked(config)) {
    // The home may have become reachable only just now, while the service still pauses. Only one that stays out is blocked.
    const later = await outcome(connectWithinMs(config));
    if (later?.state === "connected" || refused(later)) return nextStep(config, later, false);
    return "macOS keeps the sender off your local network. Allow node in System Settings, Privacy & Security, Local Network.";
  }
  return `Can't reach the home computer: ${said}\nBoth computers have to be on the same network. If they are, run this on the home computer:\n  ${HOME_INSTALLER} check ${config.computer}`;
}

/** What turning it on costs, said when it is asked for. */
const PLACEHOLDER_COST = () => `Placeholder runs are now measured here. What that costs:
  - The sender reads a command line: that of a run's first program, when it is sh. It keeps only one program number from it.
  - It depends on Infinitary's helper script. If an update renames it, these runs read near 0.0 again.
To turn it off again: ${installer()} --placeholder-runs off`;

async function install(args) {
  if (await lacksSsh()) throw new Stop(NO_SSH);
  const { config, hostKey, turnedOn } = await settings(args);
  for (const path of [folder, config.data]) plainPath(path);
  if (await installScripts(own.app, FILES).catch(inUse)) {
    throw new Stop(`Another program is using ${own.app}. Close any window that is open in that folder, then run this again.`);
  }
  await ownKey();
  if (windows) await lockKey(own.key);
  if (hostKey) await writeWhole(own.hosts, `${HOST_ALIAS} ${hostKey}\n`);
  await writeWhole(own.config, JSON.stringify({ v: 1, ...config }, null, 2));
  // Only now, so a setup that stops earlier leaves the old sender running, and before its last status is removed.
  if (windows) await task.stop();
  await rm(own.status, { force: true });
  await startService(config);
  if (turnedOn) say(PLACEHOLDER_COST());
  say("Connecting to the home computer. This can take a minute.");
  const status = await outcome(connectWithinMs(config));
  const step = await nextStep(config, status);
  say(step || "This computer's queue is arriving on the home computer.");
  return step && !refused(status) ? 1 : 0;
}

async function check(args) {
  if (args.length) throw new Stop("Usage: install-sender.mjs check");
  const config = await saved();
  if (!config) throw new Stop(`The sender is not installed. ${HOW}`);
  const queue = await readQueue(config.data);
  const id = await ownId(config.data).catch(() => undefined);
  const runs = await serviceRuns();
  const step = runs ? await nextStep(config, await outcome(0)) : "";
  const lines = [
    // Setting it up again also helps where a restart cannot: its Node may be gone, or a Mac may no longer know the service.
    await lacksSsh() ? [false, NO_SSH] : [runs, runs ? "The sender is running." : `The sender is not running. Start it again with:\n      ${installer()}`],
    [queue.state !== "unreadable", queue.state !== "unreadable" ? "This computer's queue can be read." : "This computer's queue can't be read. An Infinitary update may have changed how it saves it."],
    ...(id === config.computer ? [] : [[false, `This computer is connected to a home computer under another name now. ${HOW}`]]),
    ...(runs ? [[!step, step ? step.replaceAll("\n", "\n    ") : "The queue is arriving on the home computer."]] : []),
  ];
  for (const [right, words] of lines) say(`${right ? "OK " : "Fix"} ${words}`);
  if (!queue.verified) say("    Infinitary is not running here, so the home shows this queue as last saved.");
  return lines.every(([right]) => right) ? 0 : 1;
}

async function uninstall(args) {
  if (args.length) throw new Stop("Usage: install-sender.mjs uninstall");
  const config = await saved();
  if (windows) await task.stop();
  else if (mac) {
    await stopAgent();
    await rm(own.agent, { force: true });
  } else await removeUnit(own.unit, UNIT);
  const held = await removeFolder(folder).catch(inUse);
  say("The sender is removed.");
  if (held) say(`Another program is using its folder. Close any window that is open in it, then delete ${folder}`);
  if (config) say(`To stop allowing it, run this on the home computer:\n  ${HOME_INSTALLER} remove ${config.computer}`);
}

await start(async (args) => {
  if (!mac && !windows && place.platform !== "linux") throw new Stop("Only a Mac, Linux or Windows computer can send its queue.");
  if (!windows && place.uid === 0) throw new Stop("Run this as yourself, without sudo.");
  // This program may have been started in the sender's folder, which Windows then neither moves nor removes.
  if (windows) process.chdir(place.home);
  if (args[0] === "check") return check(args.slice(1));
  if (args[0] === "uninstall") return uninstall(args.slice(1));
  return install(args);
});
