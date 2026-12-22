import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { receiverPaths } from "../receiver.server.ts";
import { cleanUp } from "./clean-up.mjs";

// A home computer with a receiver's files in a temporary folder, and queues shaped as the sender writes them.

export const GB = 2 ** 30;
/** When the home received a queue in these tests. */
export const RECEIVED_AT = Date.parse("2026-01-15T12:30:00.000Z");
export const RECEIVE_QUEUE = fileURLToPath(new URL("../helper/receive-queue.mjs", import.meta.url));
export const HOST_KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILq9q6FlbzYfjmAGrPJeulvhxMj3USJNAhB5ihsxHoHf";
export const SEND_TO = `--to alex@workstation.local,192.0.2.10 --port 28722 --host-key '${HOST_KEY}'`;

const demand = (cpu, gb) => ({ cpu, memoryBytes: gb * GB });
export const running = (id, taskId, at) => ({ id, taskId, state: "running", demand: demand(6, 8), joined: at - 90_000, admitted: at - 60_000 });
export const waiting = (id, taskId, at) => ({ id, taskId, state: "waiting", demand: demand(4, 6), joined: at - 30_000 });

/** One message, read at `sampledAt` on the sending computer's clock. */
export const message = (sampledAt, over = {}) => ({
  v: 1, seq: sampledAt, sampledAt, state: "ok", verified: true,
  runs: [running("r1", "MILL-71", sampledAt), waiting("w1", "MILL-72", sampledAt)],
  ...over,
});

const RECEIVER_PID = 4242;
/** The part of ufw's own saved rules that holds one tuple per rule, as ufw 0.36 writes it. */
export const ufwRules = (...tuples) => `*filter
:ufw-user-input - [0:0]
### RULES ###
${tuples.map((tuple) => `\n### tuple ### ${tuple}\n-A ufw-user-input -j ACCEPT\n`).join("")}
### END RULES ###
COMMIT
`;

/** A temporary home folder. `receiver` writes what the installer leaves for the panel once a receiver is set up. */
export async function homeFolder(t, platform = "linux") {
  const home = await mkdtemp(join(tmpdir(), "queue-home-"));
  cleanUp(t, () => rm(home, { recursive: true, force: true }));
  const place = { platform, home, env: { XDG_RUNTIME_DIR: join(home, "run") }, uid: 1000, root: join(home, "system") };
  const paths = receiverPaths(place);
  const write = async (path, text) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  };
  return {
    place,
    paths,
    /** Makes the receiver's process file name a live process with this name. */
    async process(name) {
      await write(paths.pid, `${RECEIVER_PID}\n`);
      await write(join(place.root, "proc", String(RECEIVER_PID), "comm"), `${name}\n`);
    },
    async ufw({ enabled = "yes", input = "DROP", rules = ufwRules() } = {}) {
      await write(join(place.root, "etc/ufw/ufw.conf"), `# Set to yes to start on boot.\nENABLED=${enabled}\n\nLOGLEVEL=low\n`);
      await write(join(place.root, "etc/default/ufw"), `IPV6=yes\nDEFAULT_INPUT_POLICY="${input}"\nDEFAULT_OUTPUT_POLICY="ACCEPT"\n`);
      if (rules !== null) await write(join(place.root, "etc/ufw/user.rules"), rules);
    },
    async receiver({ computers = [], port = 28722, ...over } = {}) {
      await mkdir(paths.config, { recursive: true });
      await mkdir(paths.queues, { recursive: true, mode: 0o700 });
      await writeFile(paths.state, JSON.stringify({ v: 1, port, queues: paths.queues, pid: paths.pid, computers, sendTo: SEND_TO, ...over }));
    },
  };
}

/** The panel's store and log, keeping what was written. */
export function serverContext(saved = {}) {
  const store = new Map(Object.entries(saved));
  const writes = [];
  return {
    store,
    writes,
    context: {
      db: {
        get: async (key) => structuredClone(store.get(key)),
        set: async (key, value) => { writes.push({ key, value: structuredClone(value) }); store.set(key, structuredClone(value)); },
        delete: async (key) => { writes.push({ key, deleted: true }); store.delete(key); },
      },
      log: (words) => assert.fail(words),
    },
  };
}

/** One sender connection as the home's SSH service starts it: the receiver's own program, for one computer. */
export function connection(t, folder, computerId, env = {}) {
  const child = spawn(process.execPath, [RECEIVE_QUEUE, "--folder", folder, computerId], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
  cleanUp(t, () => child.kill());
  // A receiver that refused a message is gone before the rest of it is written.
  child.stdin.on("error", () => {});
  let said = "";
  child.stderr.on("data", (chunk) => { said += chunk; });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const closed = new Promise((resolve) => child.on("close", (code) => resolve({ code, said: said.trim() })));
  const answer = async () => (await lines.next()).value;
  return {
    answer,
    write: (text) => child.stdin.write(text),
    send(value) {
      child.stdin.write(`${JSON.stringify(value)}\n`);
      return answer();
    },
    end() {
      child.stdin.end();
      return closed;
    },
    closed,
  };
}
