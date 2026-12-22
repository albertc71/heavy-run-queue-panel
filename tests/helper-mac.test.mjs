import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { MAC_SENDER, gone, missing, readText, setUp, until } from "./helper-fixtures.mjs";

// A Mac's sender, on Linux: Node reports macOS, launchctl is a stand-in, and SSH is real. The sources are the accepted
// plan and the request that came with it: tell people "what command they need to run", for "a seamless setup". What
// macOS itself does with the launch agent and its Local Network setting is left out.

const skip = await missing();

test("a Mac's sender runs as its account's own launch agent, from a folder with a space in its name", { skip }, async (t) => {
  const { work, read, follow } = await setUp(t, { system: "darwin" });
  assert.equal((await read()).queue.status, "live");
  const agent = join(work.home, "Library/LaunchAgents/herq.queue-sender.plist");
  const text = await readFile(agent, "utf8");
  for (const key of ["RunAtLoad", "KeepAlive"]) assert.match(text, new RegExp(`<key>${key}</key>\\s*<true/>`));
  assert.ok(text.includes(`<string>${work.home}/Library/Application Support/herq-queue-helper/app/helper/queue-sender.mjs</string>`));
  assert.match(await follow(work, `${MAC_SENDER} check`), /OK {2}The queue is arriving on the home computer\./);
  await follow(work, `${MAC_SENDER} uninstall`);
  assert.deepEqual([await gone(agent), await gone(join(work.home, "Library/Application Support/herq-queue-helper"))], [true, true]);
});

/** A Mac whose service, unlike a program in Terminal, gets no connection while a file named `blocked` is there. */
async function blocking(t) {
  const both = await setUp(t, {
    system: "darwin",
    prepare: ({ work: { home } }) => writeFile(join(home, "bin", "ssh"), `#!/usr/bin/env bash
PATH="\${PATH#*:}"
# A program in Terminal has these options from the test; the stand-in for launchd starts its services without them.
[ -n "$NODE_OPTIONS" ] && { touch "$HOME/tried"; exec ssh "$@"; }
[ -e "$HOME/blocked" ] && { echo "ssh: connect to host 192.0.2.10 port 28722: No route to host" >&2; exit 255; }
exec ssh "$@"
`, { mode: 0o755 }),
  });
  const { home } = both.work;
  await writeFile(join(home, "blocked"), "");
  await both.follow(both.work, 'launchctl bootout x; launchctl bootstrap x "$HOME/Library/LaunchAgents/herq.queue-sender.plist"');
  assert.ok(await until(async () => /retrying/.test(await readText(join(home, "Library/Application Support/herq-queue-helper/status.json")))));
  await rm(join(home, "tried"), { force: true });
  return { ...both, check: () => both.work.sh(`${MAC_SENDER} check`), blocked: join(home, "blocked"), tried: join(home, "tried") };
}

test("a Mac's check names the Local Network setting when only the service gets no connection", { skip }, async (t) => {
  const { check } = await blocking(t);
  const { code, out } = await check();
  assert.equal(code, 1);
  assert.match(out, /^Fix macOS keeps the sender off your local network\. Allow node in System Settings, Privacy & Security, Local Network\.$/m);
});

test("a Mac's check does not name that setting when the service was only between two tries", { skip }, async (t) => {
  const { check, blocked, tried } = await blocking(t);
  const checking = check();
  assert.ok(await until(async () => !await gone(tried)));
  await rm(blocked);
  const { code, out } = await checking;
  assert.match(out, /^OK {2}The queue is arriving on the home computer\.$/m);
  assert.equal(code, 0);
});
