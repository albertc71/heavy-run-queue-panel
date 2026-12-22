import assert from "node:assert/strict";
import { chmod, rm, utimes } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { save } from "../helper/receive-queue.mjs";
import { parseMessage } from "../paired.ts";
import { createPairedServer } from "../paired.server.ts";
import { firewallOf, homeAddress, parseReceiverState, ufwCommand } from "../receiver.server.ts";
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
  assert.equal(ufwCommand(28722, "192.0.2.0/24"), "sudo ufw allow from 192.0.2.0/24 to any port 28722 proto tcp");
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

test("a computer that is not allowed yet gets the sender's install command for each system, naming it and the home", async (t) => {
  assert.deepEqual(await lineFor(t, receiving(["linux-9"])), {
    text: "MacBook Air isn’t sending its queue yet. Run this on MacBook Air, then the line it prints on Workstation:",
    command: `${FETCH}node "$d/helper/install-sender.mjs" --computer mac-b3f1 --to alex@workstation.local,192.0.2.10 --port 28722 --host-key '${HOST_KEY}'`,
    windows: `$d = Join-Path $env:TEMP (New-Guid); git clone -q --depth 1 ${SOURCE} $d; if ($?) { node "$d\\helper\\install-sender.mjs" --computer mac-b3f1 --to 'alex@workstation.local,192.0.2.10' --port 28722 --host-key '${HOST_KEY}' }`,
  });
});

const CHECK = "~/.local/libexec/herq-queue-helper/helper/install-receiver.sh check mac-b3f1";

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
const LAN_RULE = `allow tcp ${PORT} 0.0.0.0/0 any 192.0.2.0/24 in`;
for (const [name, ufw, expected] of [
  ["ufw is not installed", null, "none"],
  ["ufw is off", { enabled: "no" }, "none"],
  ["incoming traffic is allowed by default", { input: "ACCEPT" }, "open"],
  ["no rule names the port", { rules: ufwRules("allow tcp 53317 0.0.0.0/0 any 0.0.0.0/0 in") }, "blocked"],
  ["a rule allows the port from the home network", { rules: ufwRules("allow udp 53 0.0.0.0/0 any 0.0.0.0/0 in", LAN_RULE) }, "open"],
  ["a rule allows a range around the port", { rules: ufwRules("allow tcp 28000:29000 0.0.0.0/0 any 0.0.0.0/0 in") }, "open"],
  ["a rule limits the port", { rules: ufwRules(`limit tcp ${PORT} 0.0.0.0/0 any 0.0.0.0/0 in`) }, "open"],
  ["a rule allows a whole address", { rules: ufwRules("allow any any 0.0.0.0/0 any 192.0.2.20 in") }, "open"],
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
    assert.equal(await firewallOf(PORT, home.place), expected);
  });
}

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

test("a receiver's settings with anything a shell would act on give no command", () => {
  const state = { v: 1, port: PORT, queues: "/q", pid: "/p", computers: [MAC], sendTo: SEND_TO };
  assert.equal(parseReceiverState(state).sendTo, SEND_TO);
  for (const sendTo of [`${SEND_TO}; rm -rf ~`, SEND_TO.replace("alex", "$(id)"), SEND_TO.replace("192.0.2.10", "`id`"), `${SEND_TO}\nid`]) {
    assert.equal(parseReceiverState({ ...state, sendTo }), null, sendTo);
  }
});
