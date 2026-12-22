// What the receiver's and the sender's installers share.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, cp, lstat, mkdir, readdir, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { platform } from "node:os";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";

const SOURCE = resolve(import.meta.dirname, "..");

/** Ends an installer with a message for the person running it, instead of a stack. */
export class Stop extends Error {}

export async function start(main) {
  try {
    process.exitCode = await main(process.argv.slice(2)) ?? 0;
  } catch (error) {
    if (!(error instanceof Stop) && !error.code?.startsWith?.("ERR_PARSE_ARGS")) throw error;
    console.error(error.message);
    process.exitCode = 1;
  }
}

export function run(command, args, options) {
  return new Promise((done) => execFile(command, args, { timeout: 30_000, windowsHide: true, ...options }, (error, out, err) =>
    done({ ok: !error, out: out.trim(), err: err.trim() || error?.message || "" })));
}

export async function must(command, args, words, options) {
  const result = await run(command, args, options);
  if (!result.ok) throw new Stop(`${words}\n${result.err || result.out}`);
  return result.out;
}

/** A path goes into a shell command, a service file and ssh's settings, which each quote these characters differently. */
export function plainPath(path) {
  if ((platform() === "win32" ? /["`$%\n]/ : /["'`\\$%#\n]/).test(path)) throw new Stop(`This folder's name has a character the setup cannot use: ${path}`);
  return path;
}

export async function findProgram(name, places = (process.env.PATH ?? "").split(delimiter)) {
  for (const place of places) {
    const path = join(place, name);
    if (place && await lstat(path).then(() => true, () => false)) return path;
  }
  return undefined;
}

/**
 * The path to this Node that is most likely to stay after an update. Version managers keep one folder per version and
 * delete it when they update, beside a link named for the major version; a package manager keeps a link on the PATH.
 */
export async function stableNode(node = process.execPath, version = process.versions.node) {
  const real = await realpath(node);
  const same = (path) => realpath(path).then((found) => found === real, () => false);
  const major = version.split(".")[0];
  const parts = real.split(sep);
  const candidates = [parts.map((part) => part === version ? major : part === `v${version}` ? `v${major}` : part).join(sep)];
  for (const place of (process.env.PATH ?? "").split(delimiter)) if (place && !place.includes(version)) candidates.push(join(place, basename(real)));
  for (const path of candidates) if (path !== real && await same(path)) return plainPath(path);
  return plainPath(real);
}

/** Readers see the old file or the whole new one, never a part. */
export async function writeWhole(path, text, mode = 0o600) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const part = `${path}.${randomUUID()}.part`;
  await writeFile(part, text, { mode, flag: "wx" });
  await rename(part, path);
}

/**
 * The installed scripts' folders are read-only, which would also stop their removal. A folder Windows holds for some
 * program is refused only once everything else is gone.
 */
export async function removeFolder(path) {
  if (!await lstat(path).then((found) => found.isDirectory(), () => false)) return;
  await chmod(path, 0o700);
  let refused;
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const inner = join(path, entry.name);
    await (entry.isDirectory() ? removeFolder(inner) : rm(inner, { force: true })).catch((error) => { refused ??= error; });
  }
  if (refused) throw refused;
  await rmdir(path);
}

/**
 * Copies the scripts beside their target and swaps the whole folder in, so an update never mixes two versions. One that
 * fails puts the old folder back and removes its copy.
 */
export async function installScripts(target, files) {
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const next = `${target}.${randomUUID()}.new`;
  const old = `${target}.${randomUUID()}.old`;
  let moved = false;
  try {
    await mkdir(join(next, "helper"), { recursive: true, mode: 0o700 });
    for (const file of files) {
      await cp(join(SOURCE, file), join(next, file));
      await chmod(join(next, file), 0o500);
    }
    await chmod(join(next, "helper"), 0o500);
    await chmod(next, 0o500);
    await rename(target, old).then(() => { moved = true; }, (error) => { if (error.code !== "ENOENT") throw error; });
    await rename(next, target);
  } catch (error) {
    if (moved) await rename(old, target);
    await removeFolder(next);
    throw error;
  }
  await removeFolder(old);
}

/** Makes a key pair at `path` unless one is there, and returns its public half. */
export async function keyPair(path, keygen = "ssh-keygen") {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  if (!await lstat(path).then(() => true, () => false)) {
    await must(keygen, ["-q", "-t", "ed25519", "-N", "", "-C", "", "-f", path], "The key could not be made.");
  }
  return publicKey(await must(keygen, ["-y", "-f", path], "The key could not be read."));
}

/** An Ed25519 public key without its comment. Its bytes are checked, so nothing else can reach the home's key file. */
export function publicKey(text) {
  const [, body] = /^ssh-ed25519 ([A-Za-z0-9+/]+={0,2})(?: [^\n]*)?$/.exec(text.trim()) ?? [];
  const bytes = Buffer.from(body ?? "", "base64");
  const name = "ssh-ed25519";
  const right = bytes.length === 4 + name.length + 4 + 32 && bytes.readUInt32BE(0) === name.length
    && bytes.toString("latin1", 4, 4 + name.length) === name && bytes.readUInt32BE(4 + name.length) === 32;
  if (!right) throw new Stop("That is not an Ed25519 public key. It starts with ssh-ed25519.");
  return `${name} ${bytes.toString("base64")}`;
}

export const userUnit = (home, env, name) => join(env.XDG_CONFIG_HOME || join(home, ".config"), "systemd", "user", name);

export async function startUnit(path, name, text) {
  await writeWhole(path, text, 0o644);
  await must("systemctl", ["--user", "daemon-reload"], "This account's services could not be reached.");
  await must("systemctl", ["--user", "enable", name], "The service could not be set to start by itself.");
  await must("systemctl", ["--user", "restart", name], "The service could not be started.");
}

export async function removeUnit(path, name) {
  await run("systemctl", ["--user", "disable", "--now", name]);
  await rm(path, { force: true });
  await run("systemctl", ["--user", "daemon-reload"]);
}
