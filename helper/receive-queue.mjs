#!/usr/bin/env node
// Takes one computer's queue over one SSH connection and saves the newest message for the home's panel.
// The home's authorized_keys file runs it for a sender's key, with that key's computer id: the id comes from there
// alone, so a sender can only ever write its own computer's queue. It runs nothing and reads nothing a sender names.
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { join } from "node:path";
import { MESSAGE_LIMIT_BYTES, isComputerId, newestSeq, parseMessage, parseSavedName, savedName } from "../paired.ts";

const STALE_PART_MS = 60_000;

/** Where received queues go when the key's line names no folder; other systems always name one. */
function defaultFolder() {
  if (process.platform !== "linux") return undefined;
  return join(process.env.XDG_RUNTIME_DIR || `/run/user/${userInfo().uid}`, "herq-queue-helper", "paired-queues.d");
}

/**
 * Saves one message under its own number. The number is checked again in the file's name by every reader, so two
 * connections of one computer cannot undo each other: an older message lands in a file nobody picks.
 */
export async function save(folder, computerId, message, now = Date.now) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const newest = newestSeq(await readdir(folder), computerId);
  if (message.seq <= newest) return { saved: false, newest };
  const part = join(folder, `.${computerId}.${randomUUID()}.part`);
  try {
    await writeFile(part, JSON.stringify({ v: 1, receivedAt: now(), message }), { mode: 0o600, flag: "wx" });
    await rename(part, join(folder, savedName(computerId, message.seq)));
  } catch (error) {
    await rm(part, { force: true });
    throw error;
  }
  for (const name of await readdir(folder)) {
    const other = parseSavedName(name);
    // Only lower numbers go: another connection may have saved a newer one since the listing above.
    if (other?.computerId === computerId && other.seq < message.seq) await rm(join(folder, name), { force: true });
  }
  return { saved: true, newest: message.seq };
}

/** A receiver stopped between writing and renaming leaves its part behind. */
async function clearParts(folder, computerId) {
  for (const name of await readdir(folder)) {
    if (!name.startsWith(`.${computerId}.`) || !name.endsWith(".part")) continue;
    const path = join(folder, name);
    const age = await stat(path).then(({ mtimeMs }) => Date.now() - mtimeMs, () => 0);
    if (age > STALE_PART_MS) await rm(path, { force: true });
  }
}

/** Yields each line's bytes and throws as soon as one passes the limit, so an endless line never fills memory. */
export async function* limitedLines(input, limit = MESSAGE_LIMIT_BYTES) {
  let parts = [];
  let size = 0;
  for await (const chunk of input) {
    let start = 0;
    for (;;) {
      const end = chunk.indexOf(10, start);
      const piece = chunk.subarray(start, end < 0 ? chunk.length : end);
      size += piece.length;
      if (size > limit) throw new Error("message too large");
      parts.push(piece);
      if (end < 0) break;
      yield Buffer.concat(parts);
      parts = [];
      size = 0;
      start = end + 1;
    }
  }
}

/** Answers `ready <newest>` first, then `ok <seq>` or `old <newest>` for each message; anything else ends the connection. */
export async function receive({ folder, computerId, input, say, now }) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await clearParts(folder, computerId);
  say(`ready ${newestSeq(await readdir(folder), computerId)}`);
  for await (const line of limitedLines(input)) {
    let message = null;
    try {
      message = parseMessage(JSON.parse(line.toString("utf8")));
    } catch {
      // Not JSON: refused below like any other message this panel does not know.
    }
    if (!message) throw new Error("message not understood");
    const { saved, newest } = await save(folder, computerId, message, now);
    say(`${saved ? "ok" : "old"} ${newest}`);
  }
}

async function main(args) {
  const folderAt = args.indexOf("--folder");
  const folder = folderAt >= 0 ? args.splice(folderAt, 2)[1] : defaultFolder();
  const [computerId] = args;
  if (args.length !== 1 || !isComputerId(computerId) || !folder) throw new Error("usage: receive-queue.mjs [--folder <folder>] <computer id>");
  if (process.env.SSH_ORIGINAL_COMMAND) throw new Error("this key can only send a queue");
  await receive({ folder, computerId, input: process.stdin, say: (line) => process.stdout.write(`${line}\n`) });
}

// Node gives this file's real path, while the command that starts it may lead through a symbolic link.
if (process.argv[1] && import.meta.filename === realpathSync(process.argv[1])) {
  main(process.argv.slice(2)).then(() => process.exit(0), (error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(65);
  });
}
