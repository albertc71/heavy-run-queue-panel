import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { readStatus } from "../helper/queue-sender.mjs";
import { readReceiverState, ufwAllows } from "../receiver.server.ts";
import { ufwRules } from "./paired-fixtures.mjs";
import { ID, RECEIVER, SENDER, command, connected, gone, lineWith, missing, readText, setUp, until } from "./helper-fixtures.mjs";

// The helper's checks and its removal, run as the guide shows them, on two temporary homes joined over real SSH.
// The sources are the accepted plan and the request that came with it: tell people "what command they need to run",
// for "a seamless setup". Service managers are stand-ins; see helper-fixtures.mjs for what that leaves out.

const skip = await missing();

/** Runs one line where only it sees what `change` does to the system's own folders and, when asked, no network. */
const apart = (env, change, line, ...unshare) =>
  command("unshare", ["--map-current-user", "--keep-caps", "--mount", ...unshare, "bash", "-c", `${change} && exec bash -c "$0"`, line], env);
/** No network, and no service that announces this computer's name. */
const offline = (env, line) => apart(env, "mount -t tmpfs none /run", line, "--net");
const cannotSetApart = skip || ((await offline(process.env, "true")).code ? "this account cannot give a program its own network" : false);

/** A network whose system has 20 ports to give out. */
const FEW_PORTS = "export PATH=$PATH:/usr/sbin:/sbin && ip link set lo up && echo 40000 40019 > /proc/sys/net/ipv4/ip_local_port_range";
const cannotLimitPorts = cannotSetApart || ((await apart(process.env, FEW_PORTS, "true", "--net")).code ? "this account cannot choose which ports its own network gives out" : false);

// Bug: a test closed the port it had picked, so another program could be given it before the receiver started. Here the
// system is asked for every port it has to give, before something listens on the picked one and after that stopped.
test("the system gives nobody else the port a test picked, before its receiver starts or while it restarts", { skip: cannotLimitPorts }, async () => {
  const script = `
    import { once } from "node:events";
    import { createServer } from "node:net";
    import { freePort } from "${new URL("helper-fixtures.mjs", import.meta.url)}";
    const listen = async (port) => { const server = createServer().listen(port, "127.0.0.1"); await once(server, "listening"); return server; };
    const everyFreePort = async () => {
      const servers = [];
      try { for (;;) servers.push(await listen(0)); } catch (error) { if (error.code !== "EADDRINUSE") throw error; }
      const given = servers.map((server) => server.address().port);
      for (const server of servers) server.close();
      return given;
    };
    const port = await freePort();
    const before = await everyFreePort();
    (await listen(port)).close();
    console.log(JSON.stringify({ port, before, after: await everyFreePort() }));`;
  const { out, err } = await apart({ ...process.env, SCRIPT: script }, FEW_PORTS, 'node --input-type=module -e "$SCRIPT"', "--net");
  assert.match(out, /^{/, err);
  const { port, before, after } = JSON.parse(out);
  for (const given of [before, after]) {
    // The other two are the picked port and the far end of the connection that holds it.
    assert.deepEqual([given.includes(port), given.length], [false, 18], `${port} among ${given}`);
  }
});

test("each check says what is wrong and the command that puts it right", { skip }, async (t) => {
  const { home, work, follow } = await setUp(t);
  const check = async (side, words) => {
    const { code, out } = await side.sh(`${words} check`);
    return { code, fixes: out.split("\n").filter((line) => line.startsWith("Fix")), out };
  };
  assert.deepEqual([(await check(home, RECEIVER)).code, (await check(work, SENDER)).code], [0, 0]);

  // A stopped service, on each side: the check's own command starts it again.
  for (const [side, words, service, start] of [[home, RECEIVER, "herq-queue-receiver.service", "systemctl --user restart"], [work, SENDER, "herq-queue-sender.service", "install-sender.mjs"]]) {
    await follow(side, `systemctl --user disable --now ${service}`);
    const { code, fixes, out } = await check(side, words);
    assert.equal(code, 1);
    assert.match(fixes[0], /not running/);
    await follow(side, lineWith(out, start));
    assert.equal((await check(side, words)).fixes.some((line) => /not running/.test(line)), false);
  }

  // A computer whose key was taken away: both sides give the command that adds it again, and the sender's check says
  // nothing of the home that sounds as if the removal had not worked.
  await follow(home, `${RECEIVER} remove ${ID}`);
  assert.match((await check(home, RECEIVER)).out, /No computer is added yet/);
  const refused = await until(async () => {
    const { out } = await check(work, SENDER);
    return lineWith(out, " add ") && out;
  });
  assert.doesNotMatch(refused, /^OK .*home computer/m);
  await follow(home, lineWith(refused, " add "));
  assert.ok(await until(async () => (await check(work, SENDER)).code === 0));

  // A home that was set up anew has another key, which the sender must not accept by itself.
  await follow(home, `rm ~/.config/herq-queue-helper/host_ed25519* && systemctl --user disable herq-queue-receiver.service && ${RECEIVER} --port $(sed -n 's/^Port //p' ~/.config/herq-queue-helper/sshd_config)`);
  assert.ok(await until(async () => /The home computer's key has changed/.test((await check(work, SENDER)).out)));
});

test("the sender's check gives a command that also works when the Node it used is gone", { skip }, async (t) => {
  const { work, follow } = await setUp(t, {
    prepare: async ({ work: { home, env } }) => {
      await mkdir(join(home, "node"));
      await copyFile(process.execPath, join(home, "node", "node"));
      env.PATH = `${join(home, "node")}${delimiter}${env.PATH}`;
    },
  });
  await follow(work, "systemctl --user disable --now herq-queue-sender.service");
  await rm(join(work.home, "node"), { recursive: true });
  const { code, out } = await work.sh(`${SENDER} check`);
  assert.equal(code, 1);
  assert.match(await follow(work, lineWith(out, "install-sender.mjs")), /This computer's queue is arriving on the home computer\./);
});

test("removing a computer ends its open connection, also while the home is on no network", { skip: cannotSetApart }, async (t) => {
  const { home, work } = await setUp(t);
  const says = (state) => until(async () => (await readStatus(join(work.home, ".local/share/herq-queue-helper")))?.state === state, 5_000);
  // The home has the queue a moment before the sender hears so.
  assert.ok(await says("connected"));
  const removed = await offline(home.env, `${RECEIVER} remove ${ID}`);
  assert.deepEqual([removed.code, removed.out.trim()], [0, `${ID} can no longer send its queue here.`], removed.err);
  assert.ok(await says("retrying"), "the removed computer still sends over its open connection");
  assert.deepEqual([(await readReceiverState(home.place)).computers, await readdir(home.paths.queues)], [[], []]);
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

const commandsIn = (text, prefix) => text.split("\n").map((line) => line.trim()).filter((line) => line.startsWith(prefix));
// Debian's openssh-server package makes the folder /etc/ufw too, on a computer without ufw.
const hasUfw = !(await gone("/etc/default/ufw"));
/** ufw is on and its rules are out of reach, as on the many systems where only an administrator may read them. */
const HIDDEN_RULES = "mount -t tmpfs none /etc/ufw && echo ENABLED=yes > /etc/ufw/ufw.conf";
const cannotHideRules = cannotSetApart || (!hasUfw && "this computer has no ufw");

/** A home on a network of its own, which its default route goes through. */
const ON_LAN = "mount -t tmpfs none /run && export PATH=$PATH:/usr/sbin:/sbin && ip link set lo up"
  + " && ip link add lan0 type dummy && ip addr add 192.168.1.20/24 dev lan0 && ip link set lan0 up && ip route add default dev lan0 metric 100"
  // It is no real network card, so the system's own list of them is replaced by one in which it is.
  + " && mount -t tmpfs none /sys/class/net && mkdir -p /sys/class/net/lan0/device";
/** The same home with a VPN that its default route goes through. */
const WITH_VPN = `${ON_LAN} && ip link add vpn0 type dummy && ip addr add 10.0.0.7/24 dev vpn0 && ip link set vpn0 up && ip route add default dev vpn0 && mkdir /sys/class/net/vpn0`;
const cannotMakeVpn = cannotSetApart || ((await apart(process.env, WITH_VPN, "true", "--net")).code ? "this account cannot make network interfaces" : false);
/** The same home on a second network through another card, as with a cable and Wi-Fi to different routers. */
const ON_TWO = `${ON_LAN} && ip link add lan1 type dummy && ip addr add 192.168.50.20/24 dev lan1 && ip link set lan1 up && ip route add default dev lan1 metric 200 && mkdir -p /sys/class/net/lan1/device`;
/** Asked for: the command lets in each network whose address the sender's command names, with a VPN and without one. */
const HOMES = [
  ["on one network", ON_LAN, (port) => `sudo ufw allow from 192.168.1.0/24 to any port ${port} proto tcp`],
  ["on two networks", ON_TWO, (port) => `sudo ufw allow from 192.168.1.0/24 to any port ${port} proto tcp && sudo ufw allow from 192.168.50.0/24 to any port ${port} proto tcp`],
  ["with a VPN", WITH_VPN, (port) => `sudo ufw allow from 192.168.1.0/24 to any port ${port} proto tcp && sudo ufw allow from 10.0.0.0/24 to any port ${port} proto tcp`],
];
const cannotMakeHomes = cannotMakeVpn || cannotHideRules;

for (const [name, networks, opening] of HOMES) test(`a home ${name} whose firewall rules cannot be read names the port to open before any computer is added`, { skip: cannotMakeHomes }, async (t) => {
  const { home, port, read } = await connected(t);
  const run = async (line) => (await apart(home.env, `${networks} && ${HIDDEN_RULES}`, line, "--net")).out;
  // A sender behind the closed port is sent to the first check, which is about a computer the home does not know.
  for (const line of [`${(await read()).setup.command} --port ${port}`, `${RECEIVER} check ${ID}`, `${RECEIVER} check`]) {
    assert.equal(lineWith(await run(line), "sudo ufw"), opening(port), line);
  }
});

// Asked for: a saved rule counts as open only when its source covers the network the home is on now.
for (const [name, networks, opening] of HOMES) test(`a home ${name} whose firewall lets in another network alone is told to open the port to its own`, { skip: cannotMakeHomes }, async (t) => {
  const { home, port, read } = await connected(t);
  const rules = `${networks} && ${HIDDEN_RULES} && echo 'DEFAULT_INPUT_POLICY="DROP"' > /etc/ufw/default && mount --bind /etc/ufw/default /etc/default/ufw`
    + ` && echo '### tuple ### allow tcp ${port} 0.0.0.0/0 any 203.0.113.0/24 in' > /etc/ufw/user.rules`;
  for (const line of [`${(await read()).setup.command} --port ${port}`, `${RECEIVER} check`]) {
    const { out } = await apart(home.env, rules, line, "--net");
    const [, shown] = /This computer's firewall blocks port \d+\. Run:\n +(.*)\n/.exec(out) ?? [];
    assert.equal(shown, opening(port), `${line}\n${out}`);
  }
});

// Asked for: on such a home the sender's install command names an address the other computer can reach.
test("a home whose default route is a VPN gives its own network's address before the VPN's", { skip: cannotMakeVpn }, async (t) => {
  const { home, port, read } = await connected(t);
  const { code, out, err } = await apart(home.env, WITH_VPN, `${(await read()).setup.command} --port ${port}`, "--net");
  assert.equal(code, 0, err);
  for (const shown of [lineWith(out, "install-sender.mjs"), (await read()).setup.command]) assert.match(shown, / --to [^@ ]+@192\.168\.1\.20,10\.0\.0\.7 /);
});

// Asked for: uninstall names each saved rule that lets the port in. Where the rules cannot be read it can only guess, so
// it also gives the command that lists them.
for (const [firewall, change, unshare, prefix, opens, undone, unfit] of [
  ["firewalld", hasUfw ? "mount -t tmpfs none /etc/ufw" : "true", [], "sudo firewall-cmd", / --add-port=(\d+)\/tcp /, (opening) => [opening.replace("--add-port", "--remove-port")], cannotSetApart],
  ...HOMES.map(([name, networks]) => [
    `ufw (${name})`, `${networks} && ${HIDDEN_RULES}`, ["--net"], "sudo ufw", / to any port (\d+) /,
    (opening) => [...opening.split(" && ").map((line) => line.replace("ufw allow", "ufw delete allow")), "sudo ufw show added"], cannotMakeHomes,
  ]),
]) {
  test(`removing a receiver gives the ${firewall} command that takes back the one its setup gave`, { skip: unfit }, async (t) => {
    const { home, port, read } = await connected(t);
    if (firewall === "firewalld") await writeFile(join(home.home, "firewalld"), "");
    const said = async (line) => commandsIn((await apart(home.env, change, line, ...unshare)).out, prefix);
    const [opening] = await said(`${(await read()).setup.command} --port ${port}`);
    assert.equal(opens.exec(opening)?.[1], String(port), opening);
    assert.deepEqual(await said(`${RECEIVER} uninstall`), undone(opening));
  });
}

/** The real ufw as an administrator runs it, on the saved rules in one folder. It is off, so it only edits those. */
const UFW = ["--map-root-user", "--mount", "--net", "bash", "-c", 'mount -t tmpfs none /run && mount --bind "$0" /etc/ufw && PATH="$PATH:/usr/sbin" exec "$@"'];
const cannotRunUfw = cannotHideRules || ((await command("unshare", [...UFW, "/etc/ufw", "ufw", "version"], process.env)).code ? "ufw is missing" : false);
async function savedRules(t, ...tuples) {
  const folder = await mkdtemp(join(tmpdir(), "queue-ufw-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await mkdir(join(folder, "applications.d"));
  // ufw refuses to start without its own rules files, and reads nothing from them here.
  const files = { "ufw.conf": "ENABLED=no\nLOGLEVEL=low\n", "user.rules": ufwRules(...tuples), "user6.rules": "", "before.rules": "", "before6.rules": "", "after.rules": "", "after6.rules": "" };
  for (const [name, text] of Object.entries(files)) await writeFile(join(folder, name), text);
  return folder;
}

// Asked for: a delete command for each saved rule that lets the receiver's port in, so that running it closes the port
// also after the home changed networks. A rule that opens more than the port may serve something else.
test("a home that moved is given a command for each saved rule of its port, which the real ufw takes", { skip: cannotRunUfw }, async (t) => {
  const { home, port, read, follow } = await connected(t);
  const [ssh, oldNetwork, newNetwork, several, lan] = [
    "allow tcp 22 0.0.0.0/0 any 0.0.0.0/0 in", `allow tcp ${port} 0.0.0.0/0 any 192.168.1.0/24 in comment=5175657565`, `allow tcp ${port} 0.0.0.0/0 any 10.0.0.0/24 in`,
    `allow tcp 443,${port} 0.0.0.0/0 any 0.0.0.0/0 in`, "allow any any 0.0.0.0/0 any 192.168.1.0/24 in",
  ];
  const folder = await savedRules(t, ssh, oldNetwork, newNetwork, several, lan);
  await writeFile(join(home.home, "bin", "sudo"), `#!/usr/bin/env bash\nexec unshare ${UFW.map((word) => `'${word}'`).join(" ")} '${folder}' "$@"\n`, { mode: 0o755 });
  const left = async () => [...(await readText(join(folder, "user.rules"))).matchAll(/^### tuple ### (.*)$/gm)].map(([, tuple]) => tuple);

  await follow(home, `${(await read()).setup.command} --port ${port}`);
  const { out } = await apart(home.env, `mount --bind '${folder}' /etc/ufw`, `${RECEIVER} uninstall`);
  const [own, wider] = out.split(`Rules that let in port ${port} and more.`).map((part) => commandsIn(part, "sudo ufw"));
  for (const line of own) await follow(home, line);
  assert.deepEqual(await left(), [ssh, several, lan], out);
  for (const line of wider) await follow(home, line);
  assert.deepEqual(await left(), [ssh], out);
});

// The rule: a saved rule's delete command names that rule in the words ufw itself has for it, whatever parts the rule
// has. `ufw show added` is ufw's own list of those words. This tries every combination of the parts below, and an app
// name in place of either port. ufw never holds two rules that differ in the action or logging alone, so each of those
// gets a list of its own.
test("every kind of saved rule is deleted in ufw's own words for it", { skip: cannotRunUfw }, async (t) => {
  const [ANY, PORT] = ["0.0.0.0/0", 28722];
  const every = (...parts) => parts.reduce((all, part) => all.flatMap((words) => part.map((word) => [...words, word])), [[]]).map((words) => words.join(" "));
  const [to, from] = [[ANY, "192.0.2.10", "192.0.2.0/24"], [ANY, "198.51.100.7", "198.51.100.0/24"]];
  const ports = [`tcp ${PORT}`, "tcp 28000:29000", `tcp 22,${PORT}`, "tcp any", `any ${PORT}`, "any any"];
  const [names, direction] = [["Queues", "My%20Queues"], ["in", "in_eth0"]];
  const rules = [
    ...every(ports, to, ["any", "500"], from, direction),
    ...every([`tcp ${PORT}`], to, ["any", "500"], from, names, ["-"], direction),
    ...every([`tcp ${PORT}`, "tcp any"], to, [PORT], from, ["-"], names, direction),
    ...every([`tcp ${PORT}`], to, [PORT], from, names, names, direction),
  ];
  const cases = await Promise.all(every(["allow", "limit"], ["", "_log", "_log-all"]).map(async (action) => {
    const saved = rules.map((rule) => `${action.replace(" ", "")} ${rule}`);
    const { out, err } = await command("unshare", [...UFW, await savedRules(t, ...saved), "ufw", "show", "added"], process.env);
    const own = out.split("\n").filter((line) => line.startsWith("ufw "));
    assert.deepEqual(ufwAllows(ufwRules(...saved), PORT).map(({ deletion }) => deletion), own.map((line) => `sudo ufw delete ${line.slice("ufw ".length)}`), err);
    return own.length;
  }));
  assert.deepEqual(cases, Array(6).fill(432));
});
