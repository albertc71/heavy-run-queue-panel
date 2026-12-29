import type { ServerContext } from "@infinitary/contracts";
import { readFile, readlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { parseLinuxProc } from "./proc-usage.ts";
import { findRunPurposes, shellTextKey } from "./run-purpose.server.ts";
import { guessRunPurpose, hideRunText, isShell, shellCommandIndex, showRunArgv } from "./run-text-privacy.server.ts";
import { RUN_TEXT_LIMIT, allowsRunText, type RunText, type RunTextFields, type RunTextReading, type RunTextScope } from "./run-text.ts";
import { DISPLAY_KEYS, parseSurfaceDisplay } from "./words.ts";

type Identity = { pid: number; started: string };
type Hold = Identity & Omit<RunTextReading, "text"> & { caller?: Identity };
type Birth = Identity & { parent: number; group: number };
export type RunTextProc = {
  birth: (pid: number) => Promise<Birth | undefined>;
  argv: (pid: number) => Promise<string[]>;
  cwd: (pid: number) => Promise<string>;
};

const live: RunTextProc = {
  async birth(pid) {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    if (!stat.startsWith(`${pid} (`)) return undefined;
    const row = parseLinuxProc(pid, stat, 0, undefined, undefined);
    return row && !row.exited ? { pid, started: row.started, group: row.group, parent: row.parent ?? 0 } : undefined;
  },
  async argv(pid) {
    const bytes = await readFile(`/proc/${pid}/cmdline`, "utf8");
    return bytes.endsWith("\0") ? bytes.slice(0, -1).split("\0") : [];
  },
  cwd: (pid) => readlink(`/proc/${pid}/cwd`),
};

const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === "object" ? value as Record<string, unknown> : undefined;

function identity(value: unknown): Identity | undefined {
  const obj = record(value);
  if (!obj || typeof obj.pid !== "number" || !Number.isSafeInteger(obj.pid) || obj.pid <= 1
    || typeof obj.started !== "string" || !/^linux:\d+$/.test(obj.started)) return undefined;
  return { pid: obj.pid, started: obj.started };
}

function holdOf(value: unknown): Hold | undefined {
  const obj = record(value);
  const who = identity(obj);
  if (!obj || !who || obj.over || obj.container || obj.exitedAt !== undefined || obj.state !== "waiting" && obj.state !== "running"
    || typeof obj.id !== "string" || !obj.id || typeof obj.taskId !== "string" || !obj.taskId
    || typeof obj.joined !== "number" || !Number.isSafeInteger(obj.joined) || obj.joined < 0) return undefined;
  return { ...who, id: obj.id, taskId: obj.taskId, state: obj.state, joined: obj.joined, caller: identity(obj.caller) };
}

function holdsOf(value: unknown): Map<string, Hold> {
  const holds = new Map<string, Hold>();
  const seen = new Set<string>();
  if (!Array.isArray(value)) return holds;
  for (const entry of value) {
    const hold = holdOf(entry);
    if (!hold) continue;
    if (seen.has(hold.id)) holds.delete(hold.id);
    else holds.set(hold.id, hold);
    seen.add(hold.id);
  }
  return holds;
}

const same = (a: Identity | undefined, b: Identity | undefined) => a?.pid === b?.pid && a?.started === b?.started;
const sameRun = (a: Hold, b: Hold | undefined) => !!b && a.id === b.id && a.taskId === b.taskId && a.joined === b.joined && same(a, b) && same(a.caller, b.caller);
const sameHold = (a: Hold, b: Hold | undefined) => sameRun(a, b) && a.state === b?.state;
const born = (who: Identity) => BigInt(who.started.slice("linux:".length));
const wrapper = (value: string | undefined) => basename(value ?? "") === "infinitary-load-run";

export function payloadOf(argv: string[], hold: Pick<Hold, "state" | "id">): string[] {
  if (hold.state === "running" && basename(argv[0] ?? "") === "infinitary-load-supervisor" && wrapper(argv[1]) && argv[2] === hold.id) {
    return argv.slice(3);
  }
  // The queue records admission before the group leader sees it and execs the supervisor.
  if (!isShell(argv[0]) || !wrapper(argv[1])) return [];
  const start = argv[2] === "_group" ? 5 : argv[2] === "_again" ? 7 : -1;
  if (start < 0 || argv[start] !== "run") return [];
  const sep = argv.indexOf("--", start + 1);
  return sep > start ? argv.slice(sep + 1) : [];
}

function scopePaths(data: string, taskId: string): (word: string) => string {
  const roots = [join(data, "worktrees") + "/", join(data, "crewmates") + "/"];
  return (word) => {
    const root = roots.find((root) => word.startsWith(root));
    if (!root) return word;
    const [dir, ...path] = word.slice(root.length).split("/");
    return (dir === taskId || dir === taskId.slice(0, 8)) && !path.includes("..") ? `…/${path.join("/")}` : word;
  };
}

async function shellCandidates(hold: Hold, lead: Birth, proc: RunTextProc): Promise<string[]> {
  if (!hold.caller || lead.parent !== hold.caller.pid) return [];
  const keys: string[] = [];
  const chain: Birth[] = [lead];
  let child = lead;
  // Do not climb past the tool's shells into its model process or the app's launcher.
  for (let hop = 0; hop < 8 && child.parent > 1; hop++) {
    try {
      const parent = await proc.birth(child.parent);
      if (!parent || hop === 0 && !same(parent, hold.caller) || born(parent) > born(child)) return [];
      const argv = await proc.argv(parent.pid);
      if (!isShell(argv[0])) break;
      const command = argv[shellCommandIndex(argv)];
      const after = await proc.birth(parent.pid);
      if (!same(parent, after) || after?.parent !== parent.parent) return [];
      if (command) keys.unshift(shellTextKey(command));
      chain.push(parent);
      child = parent;
    } catch { break; }
  }
  for (const parent of chain) {
    const after = await proc.birth(parent.pid);
    if (!same(parent, after) || parent.parent !== after?.parent) return [];
  }
  return keys;
}

type Kept = { hold: Hold; command: string; folder?: string; guess?: string; candidates?: string[]; purpose?: string | null };

export function createRunTextServer({ data, platform, readHeld, proc = live, readPurposes = findRunPurposes }: {
  data: string;
  platform: string;
  readHeld?: () => Promise<unknown>;
  proc?: RunTextProc;
  readPurposes?: typeof findRunPurposes;
}) {
  const read = readHeld ?? (async () => JSON.parse(await readFile(join(data, "load", "holds.json"), "utf8")) as unknown);
  const kept = new Map<string, Kept>();
  const prune = (holds: Map<string, Hold>) => {
    for (const [id, entry] of kept) if (!sameRun(entry.hold, holds.get(id))) kept.delete(id);
  };
  let pending = Promise.resolve();

  async function enabled(surface: keyof typeof DISPLAY_KEYS, scope: RunTextScope, context: ServerContext): Promise<RunTextFields> {
    const setting = parseSurfaceDisplay(await context.db.get(DISPLAY_KEYS[surface]));
    return {
      command: allowsRunText(setting.showCommand, scope),
      purpose: allowsRunText(setting.showPurpose, scope),
    };
  }

  async function load(input: unknown, context: ServerContext): Promise<RunTextReading[]> {
    const query = record(input);
    if (platform !== "linux" || !query || query.surface !== "rail" && query.surface !== "list" || !Array.isArray(query.ids)) return [];
    const once = query.once === true;
    let scope: RunTextScope = "rows";
    if (once) {
      if (query.ids.length !== 1) return [];
    } else if (query.scope === "hover") {
      if (query.ids.length !== 1) return [];
      scope = "hover";
    } else if (query.scope !== undefined && query.scope !== "rows") {
      return [];
    }
    const wanted = once
      ? { command: query.command === true, purpose: query.purpose === true }
      : await enabled(query.surface, scope, context);
    if (!wanted.command && !wanted.purpose) return [];
    const ids = new Set(query.ids.slice(0, RUN_TEXT_LIMIT).filter((id): id is string => typeof id === "string"));
    if (!ids.size) return [];
    const holds = holdsOf(await read());
    prune(holds);
    const rows: Kept[] = [];
    for (const id of ids) {
      const hold = holds.get(id);
      if (!hold) continue;
      try {
        const lead = await proc.birth(hold.pid);
        if (!lead || !same(lead, hold) || lead.group !== hold.pid) continue;
        const cached = kept.get(id);
        // Admission execs the same argv in the same group leader. A different identity never inherits the old text.
        let row = cached && { ...cached, hold };
        if (!row) {
          const argv = payloadOf(await proc.argv(hold.pid), hold);
          if (!argv[0]) continue;
          const cwd = await proc.cwd(hold.pid).catch(() => undefined);
          const shorten = scopePaths(data, hold.taskId);
          row = { hold, command: showRunArgv(argv, shorten), folder: cwd && hideRunText(shorten(cwd)), guess: guessRunPurpose(argv) };
        }
        if (wanted.purpose && row.candidates === undefined) row.candidates = await shellCandidates(hold, lead, proc);
        const after = await proc.birth(hold.pid);
        if (!same(lead, after) || after?.group !== hold.pid) continue;
        rows.push(row);
      } catch {
        // A vanished or unreadable process contributes no text. Never log a process read.
      }
    }

    if (wanted.purpose) {
      const tasks = new Map<string, Kept[]>();
      for (const row of rows) if (row.purpose === undefined && row.candidates?.length) {
        const taskRows = tasks.get(row.hold.taskId) ?? [];
        taskRows.push(row);
        tasks.set(row.hold.taskId, taskRows);
      }
      for (const [taskId, taskRows] of tasks) {
        const descriptions = await readPurposes(data, taskId, new Set(taskRows.flatMap((row) => row.candidates ?? [])));
        for (const row of taskRows) row.purpose = row.candidates?.map((key) => descriptions.get(key)).find((text) => text !== undefined) ?? null;
      }
    }

    const current = holdsOf(await read());
    prune(current);
    const still = once ? wanted : await enabled(query.surface, scope, context);
    if (!still.command && !still.purpose) return [];
    const result: RunTextReading[] = [];
    for (const row of rows) {
      const { hold } = row;
      if (!sameHold(hold, current.get(hold.id))) continue;
      const after = await proc.birth(hold.pid).catch(() => undefined);
      if (!same(hold, after) || after?.group !== hold.pid) continue;
      kept.set(hold.id, row);
      const text: RunText = {};
      if (wanted.command && still.command) {
        text.command = row.command;
        if (row.folder) text.folder = row.folder;
      }
      if (wanted.purpose && still.purpose) {
        if (row.purpose) text.purpose = row.purpose;
        else if (row.guess) { text.purpose = row.guess; text.guessed = true; }
      }
      const { id, taskId, joined, state } = hold;
      result.push({ id, taskId, joined, state, text });
    }
    return result;
  }

  return {
    prune: (saved: unknown) => { if (kept.size) prune(holdsOf(saved)); },
    read(input: unknown, context: ServerContext): Promise<RunTextReading[]> {
      // Two open surfaces may ask at once. Never scan more than one task's session files at a time.
      const next = pending.then(() => load(input, context)).catch(() => []);
      pending = next.then(() => undefined);
      return next;
    },
  };
}
