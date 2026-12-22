import assert from "node:assert/strict";
import { chmod, mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join } from "node:path";
import test from "node:test";
import { save } from "../helper/receive-queue.mjs";
import { LEASE_MS, parseMessage } from "../paired.ts";
import { createPairedServer } from "../paired.server.ts";
import { covers, firewallOf, homeAddress, openPortCommand, parseReceiverState, readHomeNetworks, readSendAddresses } from "../receiver.server.ts";
import { pairedNotice } from "../words.ts";
import { HOST_KEY, RECEIVED_AT, SEND_TO, homeFolder, message, serverContext, ufwRules } from "./paired-fixtures.mjs";

// The user asked: when someone chooses another computer whose queue is not arriving, say so in one short line with the
// exact command to run and the computer to run it on, name only a cause that is known, and test each setup line.
// Each test sets up a home as its files would be, asks the panel's server and reads the line the panel draws.

const MAC = "mac-b3f1";
const SOURCE = "https://github.com/albertc71/heavy-run-queue-panel";
const FETCH = `d=$(mktemp -d) && git clone -q --depth 1 ${SOURCE} "$d" && `;

async function lineFor(t, prepare, { platform, after = 1_000, outOfReach = false, computerId = MAC } = {}) {
  const home = await homeFolder(t, platform);
  await prepare?.(home);
  const server = createPairedServer(home.place, () => RECEIVED_AT + after);
  const { queue, setup } = await server.read({ computerId }, serverContext().context);
  return pairedNotice({ status: queue.status, setup, label: "MacBook Air", homeLabel: "Workstation", outOfReach });
}

/** Gives this process the network interfaces `interfaces` answers, for the length of one test. */
function onNetworks(t, interfaces) {
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  t.mock.method(os, "networkInterfaces", interfaces);
  syncBuiltinESMExports();
}

const sent = (home, id = MAC) => save(home.paths.queues, id, parseMessage(message(RECEIVED_AT)), () => RECEIVED_AT);

for (const platform of ["win32", "darwin"]) {
  test(`a ${platform} home says it cannot receive a queue yet and gives no command`, async (t) => {
    assert.deepEqual(await lineFor(t, undefined, { platform }), {
      text: "MacBook Air’s queue can’t show here yet: only a Linux home computer can receive it.",
    });
  });
}

test("a home without a receiver is told to install it", async (t) => {
  assert.deepEqual(await lineFor(t), {
    text: "MacBook Air can send its queue here if it is on the same network. Run this on Workstation:",
    command: `${FETCH}bash "$d/helper/install-receiver.sh"`,
  });
});

for (const [name, process] of [["no process file", undefined], ["a process number another program took over", "bash"]]) {
  test(`a receiver that is not running (${name}) is told to start`, async (t) => {
    const line = await lineFor(t, async (home) => {
      await home.receiver({ computers: [MAC] });
      if (process) await home.process(process);
    });
    assert.deepEqual(line, {
      text: "The queue receiver on Workstation isn’t running. Run this on Workstation:",
      command: "systemctl --user restart herq-queue-receiver.service",
    });
  });
}

const receiving = (computers, rest) => async (home) => {
  await home.receiver({ computers });
  await home.process("sshd");
  await rest?.(home);
};

test("a home whose firewall blocks the port is told to open it", async (t) => {
  assert.deepEqual(await lineFor(t, receiving([MAC], (home) => home.ufw())), {
    text: "Workstation’s firewall blocks other computers’ queues. Run this on Workstation:",
    command: "sudo ufw allow 28722/tcp",
  });
});

test("the firewall command opens the port to the home's own network alone when that is known", () => {
  assert.equal(openPortCommand(28722, ["192.0.2.0/24"]), "sudo ufw allow from 192.0.2.0/24 to any port 28722 proto tcp");
});

// A port can be let in by something other than ufw, and a queue that came through shows it.
test("the firewall is not named once a queue came through after its rules were saved", async (t) => {
  const line = (saved) => lineFor(t, receiving([MAC, "linux-9"], async (home) => {
    await home.ufw();
    for (const path of ["ufw/ufw.conf", "default/ufw", "ufw/user.rules"]) {
      await utimes(join(home.place.root, "etc", path), saved / 1_000, saved / 1_000);
    }
    await sent(home, "linux-9");
  }), { after: 60_000 });
  assert.equal((await line(RECEIVED_AT - 1_000)).text, "No queue has arrived from MacBook Air. To see why, run this on Workstation:");
  assert.equal((await line(RECEIVED_AT + 1_000)).text, "Workstation’s firewall blocks other computers’ queues. Run this on Workstation:");
});

// Asked for: count a saved rule as open only when its source covers the network the home is on now, and otherwise show
// the exact ufw command for that network. A home that moved kept the rule, and the queues, of the network it left; one
// that is on both networks still receives through that rule.
const CHECK = "~/.local/libexec/herq-queue-helper/helper/install-receiver.sh check mac-b3f1";
const OPEN_TO_NEW_NETWORK = {
  text: "Workstation’s firewall blocks other computers’ queues. Run this on Workstation:",
  command: "sudo ufw allow from 10.0.0.0/24 to any port 28722 proto tcp",
};
for (const [name, prepare, after, expected] of [
  ["is told to open the port to that one before any queue came", undefined, LEASE_MS, OPEN_TO_NEW_NETWORK],
  ["is told to open the port to that one once no queue arrives any more", (home) => sent(home, "linux-9"), LEASE_MS, OPEN_TO_NEW_NETWORK],
  ["is not told so while another computer's queue still arrives", (home) => sent(home, "linux-9"), LEASE_MS - 1, {
    text: "No queue has arrived from MacBook Air. To see why, run this on Workstation:",
    command: CHECK,
  }],
]) {
  test(`a home whose rule is for one network and which is now on another ${name}`, async (t) => {
    onNetworks(t, () => ({ eth0: [{ address: "10.0.0.7", cidr: "10.0.0.7/24", family: "IPv4", internal: false }] }));
    assert.deepEqual(await lineFor(t, receiving([MAC, "linux-9"], async (home) => {
      await home.ufw({ rules: ufwRules(`allow tcp ${PORT} 0.0.0.0/0 any 192.168.1.0/24 in`) });
      for (const path of ["ufw/ufw.conf", "default/ufw", "ufw/user.rules"]) {
        await utimes(join(home.place.root, "etc", path), RECEIVED_AT / 1_000 - 1, RECEIVED_AT / 1_000 - 1);
      }
      await mkdir(join(home.place.root, "proc/net"), { recursive: true });
      await writeFile(join(home.place.root, "proc/net/route"), ROUTES);
      await prepare?.(home);
    }), { after }), expected);
  });
}

// Asked for: on a home whose default route goes through a VPN, the command lets in the network the other computers are on.
// A rule for one of that home's two networks shows neither an open nor a blocked port, as the other computer may be on
// either, so the panel goes on to the next step.
for (const [name, rules, expected] of [
  ["nothing", [], {
    text: "Workstation’s firewall blocks other computers’ queues. Run this on Workstation:",
    command: "sudo ufw allow from 192.168.1.0/24 to any port 28722 proto tcp && sudo ufw allow from 10.8.0.0/24 to any port 28722 proto tcp",
  }],
  ["the VPN alone", ["10.8.0.0/24"], { text: "No queue has arrived from MacBook Air. To see why, run this on Workstation:", command: CHECK }],
  ["its own network alone", ["192.168.1.0/24"], { text: "No queue has arrived from MacBook Air. To see why, run this on Workstation:", command: CHECK }],
]) {
  test(`a home with a VPN whose firewall lets in ${name} is told ${rules.length ? "to run the check" : "to open the port to its own network and the VPN's"}`, async (t) => {
    onNetworks(t, () => ({
      eth0: [{ address: "192.168.1.20", cidr: "192.168.1.20/24", family: "IPv4", internal: false }],
      wg0: [{ address: "10.8.0.2", cidr: "10.8.0.2/24", family: "IPv4", internal: false }],
    }));
    assert.deepEqual(await lineFor(t, receiving([MAC], async (home) => {
      await home.ufw({ rules: ufwRules(...rules.map((source) => `allow tcp ${PORT} 0.0.0.0/0 any ${source} in`)) });
      await mkdir(join(home.place.root, "proc/net"), { recursive: true });
      await writeFile(join(home.place.root, "proc/net/route"), ROUTES.replace("\t100\t00000000", "\t1000\t00000000"));
      await mkdir(join(home.place.root, "sys/class/net/eth0/device"), { recursive: true });
      await mkdir(join(home.place.root, "sys/class/net/wg0"));
    })), expected);
  });
}

test("a computer that is not allowed yet gets the sender's install command for each system, naming it and the home", async (t) => {
  assert.deepEqual(await lineFor(t, receiving(["linux-9"])), {
    text: "MacBook Air isn’t sending its queue yet. Run this on MacBook Air, then the line it prints on Workstation:",
    command: `${FETCH}node "$d/helper/install-sender.mjs" --computer mac-b3f1 --to alex@workstation.local,192.0.2.10 --port 28722 --host-key '${HOST_KEY}'`,
    windows: `$d = Join-Path $env:TEMP (New-Guid); git clone -q --depth 1 ${SOURCE} $d; if ($?) { node "$d\\helper\\install-sender.mjs" --computer mac-b3f1 --to 'alex@workstation.local,192.0.2.10' --port 28722 --host-key '${HOST_KEY}' }`,
  });
});

test("an allowed computer that never sent names no cause and gets the check", async (t) => {
  assert.deepEqual(await lineFor(t, receiving([MAC])), {
    text: "No queue has arrived from MacBook Air. To see why, run this on Workstation:", command: CHECK,
  });
});

test("a queue that stopped arriving says so, and gives no command when Infinitary cannot reach the computer either", async (t) => {
  const stopped = receiving([MAC], (home) => sent(home));
  assert.deepEqual(await lineFor(t, stopped, { after: 60_000 }), {
    text: "MacBook Air’s queue stopped arriving. To see why, run this on Workstation:", command: CHECK,
  });
  assert.deepEqual(await lineFor(t, stopped, { after: 60_000, outOfReach: true }), {
    text: "MacBook Air’s queue stopped arriving. Infinitary can’t reach MacBook Air either.",
  });
});

test("a queue that arrives gets no setup step", async (t) => {
  const home = await homeFolder(t);
  await receiving([MAC], sent)(home);
  const answer = await createPairedServer(home.place, () => RECEIVED_AT + 1_000).read({ computerId: MAC }, serverContext().context);
  assert.equal(answer.queue.status, "live");
  assert.equal(answer.setup, undefined);
});

// Brief: "Name only a cause HERQ can establish." These are ufw's own saved files, which some systems keep from users.
const PORT = 28722;
const NETWORK = "192.0.2.0/24";
const LAN_RULE = `allow tcp ${PORT} 0.0.0.0/0 any ${NETWORK} in`;
for (const [name, ufw, expected] of [
  ["ufw is not installed", null, "none"],
  ["ufw is off", { enabled: "no" }, "none"],
  ["incoming traffic is allowed by default", { input: "ACCEPT" }, "open"],
  ["no rule names the port", { rules: ufwRules("allow tcp 53317 0.0.0.0/0 any 0.0.0.0/0 in") }, "blocked"],
  ["a rule allows the port from the home network", { rules: ufwRules("allow udp 53 0.0.0.0/0 any 0.0.0.0/0 in", LAN_RULE) }, "open"],
  ["a rule allows a range around the port", { rules: ufwRules("allow tcp 28000:29000 0.0.0.0/0 any 0.0.0.0/0 in") }, "open"],
  ["a rule limits the port", { rules: ufwRules(`limit tcp ${PORT} 0.0.0.0/0 any 0.0.0.0/0 in`) }, "open"],
  ["a rule allows everything from the home network", { rules: ufwRules("allow any any 0.0.0.0/0 any 192.0.2.0/24 in") }, "open"],
  ["a rule allows one address of the home network", { rules: ufwRules("allow any any 0.0.0.0/0 any 192.0.2.20 in") }, "blocked"],
  ["the port is allowed on one network card", { rules: ufwRules(`allow tcp ${PORT} 0.0.0.0/0 any 0.0.0.0/0 in_eth0`) }, "open"],
  ["an app's own rule allows the port", { rules: ufwRules(`allow tcp ${PORT} 0.0.0.0/0 any 0.0.0.0/0 Queues - in`) }, "open"],
  ["a rule with a comment allows the port", { rules: ufwRules(`${LAN_RULE} comment=6f7574`) }, "open"],
  ["the port is only refused", { rules: ufwRules(`deny tcp ${PORT} 0.0.0.0/0 any 0.0.0.0/0 in`) }, "blocked"],
  ["the port is only allowed for UDP", { rules: ufwRules(`allow udp ${PORT} 0.0.0.0/0 any 0.0.0.0/0 in`) }, "blocked"],
  ["the port is only allowed on the way out", { rules: ufwRules(`allow tcp ${PORT} 0.0.0.0/0 any 0.0.0.0/0 out`) }, "blocked"],
]) {
  test(`the firewall counts as ${expected} when ${name}`, async (t) => {
    const home = await homeFolder(t);
    if (ufw) await home.ufw(ufw);
    assert.equal(await firewallOf(PORT, home.place, 0, [NETWORK]), expected);
  });
}

test("the firewall is not named on an unknown network, or once a queue came through a rule for part of the known one", async (t) => {
  const home = await homeFolder(t);
  await home.ufw({ rules: ufwRules(LAN_RULE) });
  assert.equal(await firewallOf(PORT, home.place), "open");
  await home.ufw({ rules: ufwRules(`allow tcp ${PORT} 0.0.0.0/0 any 192.0.2.20 in`) });
  assert.equal(await firewallOf(PORT, home.place, Date.now() + 60_000, [NETWORK]), "open");
});

// The rule, for a ufw that drops by default and no queue since its rules were saved: the port counts as open only when
// the rules let in all of every network the home names, as blocked only when they let in all of none of them, and as
// neither otherwise. On a home that names several, a rule for one interface, destination or source port shows none of
// them let in, as it may be for the VPN alone; on a home that names one, it counts like any other. This tries one to
// three networks with each of five rules for every one of them, beside no other rule or one of four.
test("the port counts as open or blocked only when it is so for every network the home names", async (t) => {
  const home = await homeFolder(t);
  const named = ["192.168.1.0/24", "172.16.5.0/24", "10.8.0.0/24"];
  const from = (source) => `allow tcp ${PORT} 0.0.0.0/0 any ${source} in`;
  const kinds = {
    none: () => [], all: (network) => [from(network)], more: (network) => [from(network.replace(/\d+\.0\/24$/, "0.0/16"))],
    part: (network) => [from(network.replace(/0\/24$/, "20"))], limited: (network) => [`${from(network)}_eth0`],
  };
  // As `ufw allow in on wg0` and its like save them.
  const beside = {
    none: [], elsewhere: [from("203.0.113.0/24")], limitedToInterface: ["allow any any 0.0.0.0/0 any 0.0.0.0/0 in_wg0"],
    limitedToAddress: [`allow tcp ${PORT} 10.8.0.2 any 0.0.0.0/0 in`], limitedToSourcePort: [`allow tcp ${PORT} 0.0.0.0/0 500 0.0.0.0/0 in`],
  };
  const every = (count) => count ? every(count - 1).flatMap((rules) => Object.keys(kinds).map((kind) => [...rules, kind])) : [[]];
  let cases = 0;
  for (const rules of [1, 2, 3].flatMap(every)) for (const [other, tuples] of Object.entries(beside)) {
    const networks = named.slice(0, rules.length);
    const saved = [...tuples, ...rules.flatMap((kind, at) => kinds[kind](networks[at]))];
    await home.ufw({ rules: ufwRules(...saved) });
    const whole = rules.filter((kind) => kind === "all" || kind === "more").length;
    const limited = other.startsWith("limited") || rules.includes("limited");
    const expected = whole === rules.length || (rules.length === 1 && limited) ? "open" : whole || limited ? "unknown" : "blocked";
    assert.equal(await firewallOf(PORT, home.place, 0, networks), expected, `${networks} with ${saved.join(", ")}`);
    cases++;
  }
  assert.equal(cases, 775);
});

// The rule: a saved rule covers the home's network only when every address of that network is inside the rule's source.
// Written in binary, a block of size n is every address that starts with its first n digits, so a source covers a
// network when the network's own digits start with the source's. This tries every source size with every network size
// `homeAddress` gives, the source being the network's own block of that size or differing from it in any one digit.
test("a rule's source covers a network only when it holds every address of it", () => {
  const block = (digits) => digits.padEnd(32, "0").match(/.{8}/g).map((byte) => Number.parseInt(byte, 2)).join(".");
  let cases = 0;
  for (const address of ["11000000101010000000000101100101", "00001010101101010101110010100110"]) {
    for (let own = 8; own <= 30; own++) for (let size = 0; size <= 32; size++) for (let other = 0; other <= size; other++) {
      const digits = [...address.slice(0, size)];
      if (other < size) digits[other] = digits[other] === "0" ? "1" : "0";
      const source = digits.join("");
      // ufw leaves the size out for one address.
      const written = size === 32 ? block(source) : `${block(source)}/${size}`;
      const network = `${block(address.slice(0, own))}/${own}`;
      assert.equal(covers(written, network), address.slice(0, own).startsWith(source), `${written} and ${network}`);
      cases++;
    }
  }
  assert.equal(cases, 25_806);
});

test("a firewall whose rules only an administrator may read is not called blocked", async (t) => {
  const home = await homeFolder(t);
  await home.ufw();
  await chmod(join(home.place.root, "etc/ufw/user.rules"), 0o000);
  assert.equal(await firewallOf(PORT, home.place), "unknown");
  await rm(join(home.place.root, "etc/ufw/user.rules"));
  assert.equal(await firewallOf(PORT, home.place), "unknown");
});

// /proc/net/route as Linux writes it, with a VPN beside the network card.
const ROUTES = `Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT
wg0\t00000000\t00000000\t0001\t0\t0\t900\t00000000\t0\t0\t0
eth0\t00000000\t010200C0\t0003\t0\t0\t100\t00000000\t0\t0\t0
eth0\t000200C0\t00000000\t0001\t0\t0\t100\t00FFFFFF\t0\t0\t0
`;

test("the home's network is the one its first default route uses, or none", () => {
  const card = (address, cidr, over = {}) => ({ address, cidr, family: "IPv4", internal: false, netmask: "", mac: "", ...over });
  const interfaces = {
    eth0: [card("2001:db8::7", "2001:db8::7/64", { family: "IPv6" }), card("192.0.2.77", "192.0.2.77/26")],
    wg0: [card("198.51.100.4", "198.51.100.4/24")],
  };
  assert.deepEqual(homeAddress(ROUTES, interfaces), { address: "192.0.2.77", network: "192.0.2.64/26" });
  assert.equal(homeAddress("Iface\tDestination\n", interfaces), undefined);
  assert.equal(homeAddress(ROUTES, { wg0: interfaces.wg0 }), undefined);
});

// Asked for: on a home whose default route goes through another network, such as a VPN, the sender's command names an
// address the other computer can reach. The rule: whatever the default route goes through, the command names the home's
// address on every network its own network cards are on. The default route's comes first when it is one of those and
// last when it is not, and nothing else is named.
// What Linux lists in /sys/class/net for each: a card has a `device`, and what lies over another names it `lower_`.
const NETWORKS = {
  card: { reachable: true, lists: { "": ["device"] } },
  bridgeOverCard: { reachable: true, lists: { "": ["bridge", "lower_en"], en: ["device", "master"] } },
  vlanOverBond: { reachable: true, lists: { "": ["lower_bond"], bond: ["bonding", "lower_en"], en: ["device", "master"] } },
  containerBridge: { reachable: false, lists: { "": ["bridge", "lower_veth"], veth: ["brport", "master"] } },
  vpn: { reachable: false, lists: { "": [] } },
};
/**
 * Every home with one to three networks of `kinds` and no default route, one, or two of which the first has the lower
 * metric. `address` gives each network's address with its size.
 */
async function* everyHome(t, kinds, address) {
  const { place } = await homeFolder(t);
  const folder = (...names) => mkdir(join(place.root, ...names), { recursive: true });
  const names = [0, 1, 2];
  for (const [kind, { lists }] of Object.entries(kinds)) for (const at of names) for (const [below, parts] of Object.entries(lists)) {
    await folder("sys/class/net", `${kind}${at}${below}`);
    for (const part of parts) await folder("sys/class/net", `${kind}${at}${below}`, part.replace("lower_", `lower_${kind}${at}`));
  }
  await folder("proc/net");
  let interfaces;
  onNetworks(t, () => interfaces);
  const homes = (count) => count ? homes(count - 1).flatMap((home) => Object.keys(kinds).map((kind) => [...home, kind])) : [[]];
  for (const home of [1, 2, 3].flatMap(homes)) {
    const own = home.map((kind, at) => ({ name: `${kind}${at}`, cidr: address(at, kind), reachable: kinds[kind].reachable }));
    interfaces = Object.fromEntries([{ name: "lo", cidr: "127.0.0.1/8", internal: true }, ...own].map(({ name, cidr, internal = false }) =>
      [name, [{ address: "fe80::7", cidr: "fe80::7/64", family: "IPv6", internal }, { address: cidr.split("/")[0], cidr, family: "IPv4", internal }]]));
    const routes = [[], ...own.flatMap((first) => [[first], ...own.filter((other) => other !== first).map((other) => [first, other])])];
    for (const [first, second] of routes) {
      const rows = [[second, 200], [first, 50]].flatMap(([via, metric]) => via ? [`${via.name}\t00000000\t00000000\t0001\t0\t0\t${metric}\t00000000\t0\t0\t0\n`] : []);
      await writeFile(join(place.root, "proc/net/route"), `${ROUTES.split("\n")[0]}\n${rows.join("")}`);
      yield { place, own, first, words: `${home} with a default route through ${first?.name ?? "nothing"}, then ${second?.name ?? "nothing"}` };
    }
  }
}

test("the sender's command names the home on each network of its own cards, whatever the default route goes through", async (t) => {
  let cases = 0;
  for await (const { place, own, first, words } of everyHome(t, NETWORKS, (at) => `10.0.${at}.7/24`)) {
    const named = await readSendAddresses(place);
    const address = ({ cidr }) => cidr.split("/")[0];
    const reachable = own.filter((network) => network.reachable).map(address);
    assert.deepEqual(named.toSorted(), [...new Set([...reachable, ...(first ? [address(first)] : [])])].sort(), words);
    if (first) assert.equal(first.reachable ? named[0] : named.at(-1), address(first), words);
    cases++;
  }
  assert.equal(cases, 1_385);
});

// Asked for: on a home whose default route goes through a VPN and whose firewall is on, the ufw command lets in the
// network the other computers are on. The rule: when the default route goes through one of the home's own network cards,
// the command names that card's network alone, and otherwise the network of every own card and then the default route's,
// each once and nothing else. `vpnOfOne` is a VPN that gives the home an address without a network, as many do.
test("the firewall command names the network of each own card, then the VPN's, when the default route goes through no card", async (t) => {
  const kinds = { ...NETWORKS, vpnOfOne: NETWORKS.vpn };
  const homes = {
    apart: (at, kind) => `10.0.${at}.7/${kind === "vpnOfOne" ? 32 : 24}`,
    // As with a cable and Wi-Fi to one router: the third network is the first one again.
    twice: (at, kind) => `10.0.${at % 2}.${7 + at}/${kind === "vpnOfOne" ? 32 : 24}`,
  };
  const network = ({ cidr }) => cidr.endsWith("/24") ? [cidr.replace(/\d+\/24$/, "0/24")] : [];
  let cases = 0;
  for (const address of Object.values(homes)) for await (const { place, own, first, words } of everyHome(t, kinds, address)) {
    const cards = own.filter((each) => each.reachable).flatMap(network);
    const expected = first?.reachable ? network(first) : [...new Set([...cards, ...(first ? network(first) : [])])];
    assert.deepEqual(await readHomeNetworks(place), expected, `${own.map(({ cidr }) => cidr)}: ${words}`);
    cases++;
  }
  assert.equal(cases, 4_704);
});

test("a receiver's settings with anything a shell would act on give no command", () => {
  const state = { v: 1, port: PORT, queues: "/q", pid: "/p", computers: [MAC], sendTo: SEND_TO };
  assert.equal(parseReceiverState(state).sendTo, SEND_TO);
  for (const sendTo of [`${SEND_TO}; rm -rf ~`, SEND_TO.replace("alex", "$(id)"), SEND_TO.replace("192.0.2.10", "`id`"), `${SEND_TO}\nid`]) {
    assert.equal(parseReceiverState({ ...state, sendTo }), null, sendTo);
  }
});
