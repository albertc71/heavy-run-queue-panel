import { readFile, readdir, stat } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { isObject } from "./line.ts";
import { type Setup, isComputerId, leaseLeftMs } from "./paired.ts";
import { type Place } from "./place.server.ts";

/**
 * What the home's receiver (helper/) left for this panel to read, and what is still missing for another computer's
 * queue to arrive. The installer uses the same facts, so its check and the panel never name different causes.
 */

const SOURCE = "https://github.com/albertc71/heavy-run-queue-panel";
export const RECEIVER_UNIT = "herq-queue-receiver.service";

/** Where the receiver keeps its settings, its scripts and the queues it received. */
export function receiverPaths({ home, env, uid }: Place) {
  const config = join(env.XDG_CONFIG_HOME || join(home, ".config"), "herq-queue-helper");
  const runtime = join(env.XDG_RUNTIME_DIR || `/run/user/${uid}`, "herq-queue-helper");
  const scripts = join(home, ".local", "libexec", "herq-queue-helper");
  return {
    config,
    state: join(config, "receiver.json"),
    scripts,
    installer: join(scripts, "helper", "install-receiver.sh"),
    runtime,
    queues: join(runtime, "paired-queues.d"),
    pid: join(runtime, "sshd.pid"),
  };
}

export type ReceiverState = {
  v: 1;
  port: number;
  /** Where received queues are, as the installer set them up. */
  queues: string;
  pid: string;
  computers: string[];
  /** What the sender's installer needs to reach this home: its address, port and public host key. */
  sendTo: string;
};

// The panel shows this text as part of a command to copy, so nothing a shell would act on may be in it.
const SEND_TO = /^--to [A-Za-z0-9._-]+@[A-Za-z0-9.:,-]+ --port [0-9]{1,5} --host-key 'ssh-ed25519 [A-Za-z0-9+/=]+'$/;

export function parseReceiverState(value: unknown): ReceiverState | null {
  if (!isObject(value) || value.v !== 1 || typeof value.queues !== "string" || typeof value.pid !== "string") return null;
  if (!Number.isInteger(value.port) || (value.port as number) < 1 || (value.port as number) > 65_535) return null;
  if (typeof value.sendTo !== "string" || !SEND_TO.test(value.sendTo) || !Array.isArray(value.computers)) return null;
  return {
    v: 1, port: value.port as number, queues: value.queues, pid: value.pid, sendTo: value.sendTo,
    computers: [...new Set(value.computers.filter(isComputerId))],
  };
}

/** Null when no receiver is installed; its settings file is written last, so a stopped install reads as none. */
export async function readReceiverState(place: Place): Promise<ReceiverState | null> {
  if (place.platform !== "linux") return null;
  try {
    return parseReceiverState(JSON.parse(await readFile(receiverPaths(place).state, "utf8")));
  } catch {
    return null;
  }
}

/** Whether the receiver's own SSH service runs: its process file names a live process that still is an SSH service. */
export async function receiverRuns(state: ReceiverState, { root }: Place): Promise<boolean> {
  try {
    const pid = Number((await readFile(state.pid, "utf8")).trim());
    if (!Number.isInteger(pid) || pid <= 1) return false;
    return (await readFile(join(root, "proc", String(pid), "comm"), "utf8")).trim() === "sshd";
  } catch {
    return false;
  }
}

export type UfwRule = {
  source: string;
  /** Whether the rule is for this port alone, as one opened for the receiver is. */
  portAlone: boolean;
  /** Takes the rule back. */
  deletion: string;
};

/**
 * Each ufw rule that could let the port in. `file` is ufw's own saved rules, one `### tuple ###` line per rule: action,
 * protocol, port, destination, source port, source, two app names when it has any, direction, and a comment.
 */
export function ufwAllows(file: string, port: number): UfwRule[] {
  return file.split("\n").flatMap((line) => {
    const words = /^### tuple ### (.+)$/.exec(line)?.[1].split(" ").filter((word) => !word.startsWith("comment=")) ?? [];
    const [action, protocol, ports, , , source] = words;
    const direction = words.at(-1);
    if (!/^(allow|limit)/.test(action ?? "") || (protocol !== "tcp" && protocol !== "any") || !/^in/.test(direction ?? "")) return [];
    return ports === "any" || ports.split(",").some((part) => {
      const [from, to = from] = part.split(":").map(Number);
      return port >= from && port <= to;
    }) ? [{ source, portAlone: ports === String(port) && words.length < 8, deletion: `sudo ufw delete ${ufwWords(words)}` }] : [];
  });
}

const ANYWHERE = "0.0.0.0/0";
const appName = (saved = "-") => saved === "-" ? "" : saved.includes("%20") ? `'${saved.replaceAll("%20", " ")}'` : saved;

/**
 * A saved incoming rule in the words `ufw show added` gives it, which `ufw delete` takes. ufw finds a rule only when
 * every part but its comment is named: also the logging, the network card and the app.
 */
function ufwWords([action, protocol, ports, to, sourcePort, from, ...rest]: string[]): string {
  const [verb, logging] = action.split("_");
  const card = rest.at(-1)!.slice("in_".length);
  const [toApp, fromApp] = [appName(rest.at(-3)), appName(rest.at(-2))];
  const what = (app: string, port: string) => app ? `app ${app}` : port === "any" ? "" : `port ${port}`;
  const side = (word: string, address: string, named: string) =>
    address === ANYWHERE && !named ? "" : `${word} ${address === ANYWHERE ? "any" : address} ${named}`.trimEnd();
  const [source, target] = [side("from", from, what(fromApp, sourcePort)), side("to", to, what(toApp, ports))];
  const proto = protocol === "any" || toApp || fromApp ? "" : protocol;
  const words = !card && !source && to === ANYWHERE && target
    ? [verb, logging, toApp || (proto ? `${ports}/${proto}` : ports)]
    : [verb, card && `in on ${card}`, logging, source, target || (source || card ? "" : "to any"), proto && `proto ${proto}`];
  return words.filter(Boolean).join(" ");
}

export type Firewall = "open" | "blocked" | "unknown" | "none";

/** One of ufw's settings files, empty when there is none and null when only an administrator may read it. */
const readUfw = ({ root }: Place, path: string) =>
  readFile(join(root, "etc", path), "utf8").catch((error) => error.code === "ENOENT" ? "" : null);

/** The saved ufw rules that could let the port in, or undefined when they cannot be read. */
export async function savedUfwAllows(port: number, place: Place): Promise<UfwRule[] | undefined> {
  const rules = await readUfw(place, "ufw/user.rules");
  return rules ? ufwAllows(rules, port) : undefined;
}

/**
 * What ufw's files say about the port. `blocked` only when ufw is on, drops by default, its readable rules hold no
 * allowance for all of `network` (for anyone, when that is not known) and no queue shows otherwise by coming through
 * since they were saved: something other than ufw may let the port in, or another network this home is also on. On many
 * systems only an administrator may read the rules, and then nothing is claimed.
 */
export async function firewallOf(port: number, place: Place, lastArrival = 0, network?: string, now = Date.now()): Promise<Firewall> {
  const conf = await readUfw(place, "ufw/ufw.conf");
  if (conf === null) return "unknown";
  if (!/^ENABLED=["']?yes/m.test(conf)) return "none";
  const [defaults, rules] = await Promise.all([readUfw(place, "default/ufw"), savedUfwAllows(port, place)]);
  if (defaults && /^DEFAULT_INPUT_POLICY=["']?ACCEPT/m.test(defaults)) return "open";
  if (!rules || !defaults) return "unknown";
  const sources = rules.map(({ source }) => source);
  if (sources.some((source) => !network || covers(source, network))) return "open";
  // Rules for other networks alone explain a queue that came before this home moved, unless it is still arriving.
  const elsewhere = network && sources.length > 0 && !sources.some((source) => covers(network, source));
  if (elsewhere && !leaseLeftMs(lastArrival, now)) return "blocked";
  const saved = await Promise.all(["ufw/ufw.conf", "default/ufw", "ufw/user.rules"].map((path) => stat(join(place.root, "etc", path))));
  return lastArrival > Math.max(...saved.map(({ mtimeMs }) => mtimeMs)) ? "open" : "blocked";
}

const bits = (address: string) => address.split(".").reduce((all, part) => all * 256 + Number(part), 0);
/** Whether every address of `network` is in `source`. Each is an IPv4 address, with its size unless it is one address. */
export function covers(source: string, network: string): boolean {
  const [from, size = "32"] = source.split("/");
  const [base, own = "32"] = network.split("/");
  const span = 2 ** (32 - Number(size));
  return Number(size) <= Number(own) && Math.floor(bits(from) / span) === Math.floor(bits(base) / span);
}
const dotted = (value: number) => [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join(".");

export type HomeAddress = { address: string; /** As `address/size`. */ network: string };

/** This computer's IPv4 address on the network its default route uses, or undefined when there is none. */
export function homeAddress(route: string, interfaces: ReturnType<typeof networkInterfaces>): HomeAddress | undefined {
  const rows = route.split("\n").slice(1).map((line) => line.trim().split(/\s+/));
  const best = rows.filter((row) => row[1] === "00000000" && row[7] === "00000000").sort((a, b) => Number(a[6]) - Number(b[6]))[0];
  const own = best && interfaces[best[0]]?.find((address) => address.family === "IPv4" && !address.internal);
  const size = Number(own?.cidr?.split("/")[1]);
  if (!own || !(size >= 8 && size <= 30)) return undefined;
  const span = 2 ** (32 - size);
  return { address: own.address, network: `${dotted(Math.floor(bits(own.address) / span) * span)}/${size}` };
}

export async function readHomeAddress({ root }: Place): Promise<HomeAddress | undefined> {
  const route = await readFile(join(root, "proc", "net", "route"), "utf8").catch(() => "");
  return homeAddress(route, networkInterfaces());
}

/** Whether a network interface sends through a network card: its own, or one below it, as a bridge, bond or VLAN has. */
async function hasCard(name: string, place: Place): Promise<boolean> {
  const parts = await readdir(join(place.root, "sys/class/net", name)).catch(() => []);
  if (parts.includes("device")) return true;
  const below = parts.filter((part) => part.startsWith("lower_")).map((part) => hasCard(part.slice("lower_".length), place));
  return (await Promise.all(below)).includes(true);
}

/**
 * This computer's IPv4 addresses for another computer to try in turn: those on its own network cards, then the default
 * route's when that leaves through anything else. A VPN's address reaches only computers on the same VPN, and the
 * address of a bridge for containers or virtual machines reaches none, so that one is left out.
 */
export async function readSendAddresses(place: Place): Promise<string[]> {
  const main = (await readHomeAddress(place))?.address;
  const cards = await Promise.all(Object.entries(networkInterfaces()).map(async ([name, addresses = []]) =>
    await hasCard(name, place) ? addresses.filter(({ family }) => family === "IPv4").map(({ address }) => address) : []));
  const own = cards.flat();
  if (!main) return own;
  return own.includes(main) ? [main, ...own.filter((address) => address !== main)] : [...own, main];
}

export const ufwCommand = (port: number, network: string | undefined, verb: "allow" | "delete allow" = "allow") =>
  network ? `sudo ufw ${verb} from ${network} to any port ${port} proto tcp` : `sudo ufw ${verb} ${port}/tcp`;

/** Fetches this repository into a new temporary folder and runs one of its scripts, so it works again on a second try. */
const fetched = (script: string) => `d=$(mktemp -d) && git clone -q --depth 1 ${SOURCE} "$d" && ${script}`;

export const installReceiverCommand = fetched('bash "$d/helper/install-receiver.sh"');
/** Naming the computer lets the sender's installer refuse to run on a different one. */
export const installSenderCommand = (sendTo: string, computerId?: string) =>
  fetched(`node "$d/helper/install-sender.mjs" ${computerId ? `--computer ${computerId} ` : ""}${sendTo}`);
/** The same for PowerShell, which reads the comma between two addresses as a list unless it is quoted. */
export const windowsSenderCommand = (sendTo: string, computerId?: string) =>
  `$d = Join-Path $env:TEMP (New-Guid); git clone -q --depth 1 ${SOURCE} $d; if ($?) { node "$d\\helper\\install-sender.mjs" ${computerId ? `--computer ${computerId} ` : ""}${sendTo.replace(/^--to (\S+)/, "--to '$1'")} }`;

const tilde = (path: string, home: string) => path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
/** The installed copy of the installer, as someone types it. Only characters a shell leaves alone may go unquoted. */
export function installerCommand(place: Place, words: string): string {
  const path = tilde(receiverPaths(place).installer, place.home);
  return `${/^[\w~/.-]+$/.test(path) ? path : `'${receiverPaths(place).installer}'`} ${words}`;
}

export type SetupFacts = {
  platform: string;
  state: ReceiverState | null;
  runs: boolean;
  firewall: Firewall;
};

/**
 * The next step for one computer whose queue is not arriving, home's steps first. Each step names only what the facts
 * show; when they show nothing wrong it is the check, which asks more than a panel can.
 */
export function nextStep(facts: SetupFacts, computerId: string, place: Place, network?: string): Setup {
  const { platform, state, runs, firewall } = facts;
  if (platform !== "linux") return { step: "home-unsupported" };
  if (!state) return { step: "install-receiver", on: "home", command: installReceiverCommand };
  if (!runs) return { step: "start-receiver", on: "home", command: `systemctl --user restart ${RECEIVER_UNIT}` };
  if (firewall === "blocked") return { step: "open-firewall", on: "home", command: ufwCommand(state.port, network) };
  if (!state.computers.includes(computerId)) {
    // An id the receiver could never accept has no command that works.
    return isComputerId(computerId)
      ? {
        step: "install-sender", on: "paired",
        command: installSenderCommand(state.sendTo, computerId), windows: windowsSenderCommand(state.sendTo, computerId),
      }
      : { step: "check", on: "home", command: installerCommand(place, "check") };
  }
  return { step: "check", on: "home", command: installerCommand(place, `check ${computerId}`) };
}

