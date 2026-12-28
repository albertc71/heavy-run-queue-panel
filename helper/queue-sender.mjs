#!/usr/bin/env node
// Sends this computer's heavy-run queue to the home computer over SSH, on every change and every few seconds.
// It reads what Infinitary saves: its queue on a Mac and on Linux, and on Windows its log alone (log-queue.server.ts). For
// the CPU and memory each running run uses it also reads the process table (proc-usage.ts), or on Windows the jobs
// Infinitary puts its runs in (windows-use.mjs). Set up with --placeholder-runs on, it also reads on Linux the command
// line of a run's first program when that is sh, to measure the program Infinitary's helper names (proc-usage.ts).
import { spawn } from "node:child_process";
import { realpathSync, watch } from "node:fs";
import { open, readFile, stat, writeFile } from "node:fs/promises";
import { platform, uptime } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { withJournal, withinWindow } from "../journal.ts";
import { asRuns, packFinished } from "../line.ts";
import { MESSAGE_LIMIT_BYTES, SEND_EVERY_MS, USE_WINDOW_MS, useOf } from "../paired.ts";
import { asHeldIdentities, createUsageSampler } from "../proc-usage.ts";
import { createLogDetails, createLogReader } from "../log-queue.server.ts";
import { NO_SSH, sshTool } from "./windows.mjs";
import { createWindowsUse } from "./windows-use.mjs";

const JOURNAL_LIMIT_BYTES = 1024 * 1024;
/** About 900 finished runs, so a message every few seconds stays light. */
const FINISHED_LIMIT_BYTES = 48 * 1024;
const ANSWER_WITHIN_MS = 15_000;
/** Changes closer together than this go out as one. */
const SEND_GAP_MS = 250;
const READ_LOG_EVERY_MS = 1_000;
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 10_000;
/** A status still not whole after this was never finished: its sender was stopped in the middle, or the disk is full. */
const STATUS_WHOLE_WITHIN_MS = 2_000;
const LOOK_AGAIN_MS = 20;
/** A gap this long between two rounds means the computer slept, and the connection from before it is dead. */
const SLEPT_MS = 20_000;
export const HOST_ALIAS = "herq-queue-home";
/** What ssh says when the home itself answered and does not know this computer's key. */
export const REFUSED = /Permission denied/;
/** What ssh says when another host key than the pinned one answered. */
export const OTHER_KEY = /Host key verification failed|IDENTIFICATION HAS CHANGED/;

const missing = (error) => error.code === "ENOENT";
export const logOf = (data) => join(data, "work", "load", "journal.jsonl");
export const lockOf = (data) => join(data, "work", "running.lock");
export const statusOf = (folder) => join(folder, "status.json");

/**
 * What the sender last said, or null when it said nothing yet. On Windows the sender may write this one file and no
 * other, so it cannot swap a finished one in: a reader can meet the file empty or cut short, and waits for the rest.
 */
export async function readStatus(folder) {
  for (const until = Date.now() + STATUS_WHOLE_WITHIN_MS; ; await wait(LOOK_AGAIN_MS)) {
    const text = await readFile(statusOf(folder), "utf8").catch(() => "null");
    try {
      return JSON.parse(text);
    } catch {
      if (Date.now() > until) return null;
    }
  }
}

/** Infinitary holds its lock while it runs: the process named in it is alive and the file is from since this start. */
export async function infinitaryRuns(lock, startedAt = Date.now() - uptime() * 1000) {
  try {
    const [text, { mtimeMs }] = await Promise.all([readFile(lock, "utf8"), stat(lock)]);
    const pid = Number(text.trim());
    if (!Number.isInteger(pid) || pid <= 0 || mtimeMs < startedAt - 2_000) return false;
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // The process is there but belongs to someone else.
    return error.code === "EPERM";
  }
}

async function journalTail(path) {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const length = Math.min(size, JOURNAL_LIMIT_BYTES);
    const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, size - length);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

const finishedPart = (finished, now) =>
  finished?.runs.length ? { finished: packFinished(withinWindow(finished, now), FINISHED_LIMIT_BYTES).value } : {};

const stampOf = (path) => stat(path, { bigint: true }).then(({ ino, size, mtimeNs }) => `${ino}.${size}.${mtimeNs}`, (error) => error.code);

/** Reads Infinitary's saved queue, and what its running runs use, into what a message carries; unchanged files are not parsed again. */
export function createCollector(data, { placeholderRuns = false } = {}) {
  const load = join(data, "work", "load");
  const holds = join(load, "holds.json");
  const journal = logOf(data);
  let last;
  const usage = createUsageSampler({ readHolds: async () => last.held, intervalMs: SEND_EVERY_MS, maxGapMs: USE_WINDOW_MS });
  usage.setHelperRuns(placeholderRuns);
  return async function collect(now = Date.now()) {
    const stamp = `${await stampOf(holds)} ${await stampOf(journal)}`;
    const verified = await infinitaryRuns(lockOf(data));
    if (last?.stamp !== stamp) {
      let runs = [];
      let held = [];
      try {
        const saved = JSON.parse(await readFile(holds, "utf8"));
        runs = asRuns(saved);
        held = asHeldIdentities(saved);
      } catch (error) {
        // Infinitary writes the file on its first heavy run, so a missing one means none yet.
        if (!missing(error)) runs = null;
      }
      if (!runs) return { state: "unreadable", verified, runs: [] };
      let detailed = { runs };
      try {
        detailed = withJournal(runs, await journalTail(journal), now, Infinity);
      } catch {
        // The journal only adds wait reasons and finished runs. The queue itself is whole without it.
      }
      last = { stamp, held, runs: detailed.runs, finished: detailed.finished };
    }
    const use = useOf(await usage.sample(), last.runs);
    return { state: "ok", verified, runs: last.runs, ...(use ? { use } : {}), ...finishedPart(last.finished, now) };
  };
}

/** One message as a line. A queue too long to send whole keeps its first runs and says it is incomplete. */
export function lineOf(queue, seq, sampledAt) {
  let { state, runs, use, finished } = queue;
  for (;;) {
    const line = JSON.stringify({ v: 1, seq, sampledAt, state, verified: queue.verified, runs, ...(use ? { use } : {}), ...(finished ? { finished } : {}) });
    if (Buffer.byteLength(line) <= MESSAGE_LIMIT_BYTES) return `${line}\n`;
    if (finished) finished = undefined;
    else if (use) use = undefined;
    else {
      state = "incomplete";
      runs = runs.slice(0, Math.floor(runs.length * 0.9));
    }
  }
}

/**
 * The home is pinned by its host key and named by an alias, so any of its addresses will do and none is trusted by
 * itself. ssh runs inside the sender's own folder and gets file names without a path: a Mac's folder has a space in it.
 */
export function sshArguments({ user, port }, host) {
  const options = {
    BatchMode: "yes", ConnectTimeout: 5, ServerAliveInterval: 5, ServerAliveCountMax: 3,
    IdentitiesOnly: "yes", IdentityAgent: "none", PreferredAuthentications: "publickey",
    StrictHostKeyChecking: "yes", UpdateHostKeys: "no", UserKnownHostsFile: "known_hosts", GlobalKnownHostsFile: "/dev/null",
    HostKeyAlias: HOST_ALIAS, ClearAllForwardings: "yes", ControlMaster: "no", ControlPath: "none", LogLevel: "ERROR",
    // The receiver listens on IPv4 alone, while a .local name often answers with an IPv6 address too.
    AddressFamily: "inet",
  };
  return ["-F", "none", "-T", "-i", "id_ed25519", "-p", String(port),
    ...Object.entries(options).flatMap(([name, value]) => ["-o", `${name}=${value}`]), `${user}@${host}`];
}

/** One ssh to the home. Its login shell may print words of its own first, so only the receiver's answers count. */
export function openConnection(config, folder, host) {
  const child = spawn(sshTool("ssh"), sshArguments(config, host), { cwd: folder, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const answers = [];
  let ended = false;
  let said = "";
  let heard = "";
  let wake = () => {};
  const end = () => { ended = true; wake(); };
  const closed = new Promise((resolve) => {
    child.on("error", (error) => {
      said = error.code === "ENOENT" && platform() === "win32" ? NO_SSH : error.message;
      end();
      resolve();
    });
    child.on("close", () => { end(); resolve(); });
  });
  child.stdin.on("error", () => child.kill());
  child.stderr.on("data", (chunk) => { said = `${said}${chunk}`.slice(-1_000); });
  child.stdout.on("data", (chunk) => {
    const lines = `${heard}${chunk}`.slice(-4_096).split("\n");
    heard = lines.pop();
    for (const line of lines) {
      const [, word, number] = /^(ready|ok|old) ([0-9]{1,16})$/.exec(line) ?? [];
      if (word) answers.push({ word, seq: Number(number) });
    }
    wake();
  });
  return {
    /** The next answer, or undefined when the connection ended or none came in time. */
    async answer() {
      const until = Date.now() + ANSWER_WITHIN_MS;
      while (!answers.length && !ended && Date.now() < until) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, until - Date.now());
          wake = () => { clearTimeout(timer); resolve(); };
        });
      }
      return answers.shift();
    },
    send: (line) => child.stdin.write(line),
    ended: () => ended,
    /** Resolves with the last thing ssh said, which names what went wrong. */
    async close() {
      child.stdin.end();
      child.kill();
      await closed;
      return said.trim().split("\n").at(-1);
    },
  };
}

/** Sends over one connection until it ends. `took` is called for every message the home saved. */
async function sendOver({ config, folder, host, queue, stopped, took }) {
  const connection = openConnection(config, folder, host);
  const stop = () => void connection.close();
  stopped.addEventListener("abort", stop, { once: true });
  const first = await connection.answer();
  let seq = first?.word === "ready" ? first.seq : undefined;
  while (seq !== undefined && !connection.ended()) {
    const sampledAt = Date.now();
    // The clock keeps the number rising across restarts; the home's last number does when the clock was set back.
    seq = Math.max(sampledAt, seq + 1);
    connection.send(lineOf(await queue.collect(), seq, sampledAt));
    const reply = await connection.answer();
    if (!reply) break;
    if (reply.word === "ok") took();
    seq = Math.max(seq, reply.seq);
    await wait(SEND_GAP_MS);
    await queue.next(SEND_EVERY_MS - SEND_GAP_MS);
    if (Date.now() - sampledAt > SLEPT_MS) break;
  }
  stopped.removeEventListener("abort", stop);
  return connection.close();
}

/** Wakes whoever waits when something changed, also when it changed just before the wait. */
function createBell() {
  let rang = false;
  let closed = false;
  let wake;
  return {
    ring() { rang = true; wake?.(); },
    async wait(withinMs) {
      if (!rang && !closed) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, withinMs);
          wake = () => { clearTimeout(timer); resolve(); };
        });
      }
      wake = undefined;
      rang = false;
    },
    close() { closed = true; wake?.(); },
  };
}

/** Wakes the sender when Infinitary's queue folder changes. Without the folder the regular send still finds it. */
export function followChanges(folder) {
  const bell = createBell();
  let watcher;
  let closed = false;
  /** Whether a watch began just now. */
  const follow = () => {
    if (watcher || closed) return false;
    try {
      const active = watch(folder, bell.ring);
      const lost = () => { if (watcher === active) watcher = undefined; };
      active.on("error", () => { lost(); active.close(); });
      active.on("close", lost);
      watcher = active;
      return true;
    } catch {
      // Infinitary makes the folder with its first heavy run.
      return false;
    }
  };
  // The watch begins before the first read, and a later one counts as a change: what came before it went unseen.
  follow();
  return {
    async next(withinMs) {
      if (follow()) bell.ring();
      await bell.wait(withinMs);
    },
    close() {
      closed = true;
      watcher?.close();
      bell.close();
    },
  };
}

/**
 * The queue from Infinitary's log, for Windows. It is read every second whether or not the home answers: a trim takes
 * the log's older half, and what the sender has not read by then is lost to it.
 */
export function followLog(data) {
  const readLog = createLogReader(logOf(data));
  const detailsOf = createLogDetails();
  const bell = createBell();
  const usage = createWindowsUse();
  let latest;
  let reading;
  const read = () => reading ??= (async () => {
    const verified = await infinitaryRuns(lockOf(data));
    const log = { ...await readLog(verified), verified };
    if (["text", "state", "verified"].some((key) => log[key] !== latest?.[key])) bell.ring();
    latest = log;
  })().finally(() => { reading = undefined; });
  const timer = setInterval(read, READ_LOG_EVERY_MS);
  return {
    async collect() {
      await read();
      const { at, state, verified, startedAt } = latest;
      const { runs, finished } = detailsOf(latest, Infinity);
      const reading = await usage.sample({ runs, startedAt, loggedAt: at, verified });
      const use = reading && useOf(reading, runs);
      return { state, verified, runs, ...(use ? { use } : {}), ...finishedPart(finished, at) };
    },
    next: bell.wait,
    close() {
      clearInterval(timer);
      usage.close();
      bell.close();
    },
  };
}

/** One reading, for the installer's check. */
export async function readQueue(data) {
  if (platform() !== "win32") return createCollector(data)();
  const verified = await infinitaryRuns(lockOf(data));
  return { ...await createLogReader(logOf(data), 1)(verified), verified };
}

/** Infinitary's queue on this computer: `collect` reads it, and `next` waits for a change. */
function followQueue({ data, placeholderRuns }) {
  if (platform() === "win32") return followLog(data);
  return { collect: createCollector(data, { placeholderRuns }), ...followChanges(join(data, "work", "load")) };
}

/**
 * Sends until stopped, or until Windows turns out to have no ssh. Each round tries every address of the home before it
 * pauses, starting with the one the home last answered on: a name that finds nothing must not hold back the address
 * that works. `tell` hears only when what happens changes.
 */
export async function sendQueue({ config, folder, stopped, tell, send = sendOver }) {
  const queue = followQueue(config);
  stopped.addEventListener("abort", queue.close, { once: true });
  let hosts = config.hosts;
  let pause = RETRY_MIN_MS;
  let last;
  const now = async (state, said) => {
    if (last === `${state} ${said}`) return;
    last = `${state} ${said}`;
    await tell({ state, at: Date.now(), ...(said ? { said } : {}) });
  };
  while (!stopped.aborted) {
    let taken = false;
    let said = "";
    for (const host of hosts) {
      const words = await send({
        config, folder, host, queue, stopped,
        took: () => { if (!taken) void now("connected", ""); taken = true; },
      }) || (taken ? "the connection ended" : "the home computer did not answer");
      if (stopped.aborted) return;
      if (words === NO_SSH) {
        queue.close();
        await now("stopped", NO_SSH);
        return;
      }
      // Another key at one address says more than silence at the next.
      if (taken || !OTHER_KEY.test(said)) said = words;
      // The home's key is pinned, so a refusal comes from the home itself and its other addresses would say the same.
      if (taken || REFUSED.test(words)) {
        hosts = [host, ...config.hosts.filter((other) => other !== host)];
        break;
      }
    }
    await now("retrying", said);
    if (taken) pause = RETRY_MIN_MS;
    await wait(pause, undefined, { signal: stopped }).catch(() => {});
    if (!taken) pause = Math.min(RETRY_MAX_MS, pause * 2);
  }
}

// The command that starts this file may lead through a symbolic link. Only the native call works under --permission,
// where the other one also reads each folder above the file.
if (process.argv[1] && realpathSync.native(import.meta.filename) === realpathSync.native(process.argv[1])) {
  const folder = process.argv[2];
  const stop = new AbortController();
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => { stop.abort(); setTimeout(() => process.exit(0), 200); });
  await sendQueue({
    config: JSON.parse(await readFile(join(folder, "sender.json"), "utf8")),
    folder,
    stopped: stop.signal,
    // The installer's check reads this file: macOS can block the service from the network and still allow a Terminal.
    tell: async (status) => {
      console.error(status.said ? `${status.state}: ${status.said}` : status.state);
      await writeFile(statusOf(folder), JSON.stringify(status), { mode: 0o600 }).catch((error) => console.error(error.message));
    },
  });
}
