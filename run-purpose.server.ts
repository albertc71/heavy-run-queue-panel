import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { hash } from "node:crypto";
import { join } from "node:path";
import { hideRunText } from "./run-text-privacy.server.ts";

const MAX_SESSION_BYTES = 16 * 1024 * 1024;
const MAX_LINE_BYTES = 256 * 1024;

type Entry = Record<string, unknown>;
const record = (value: unknown): Entry | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Entry : undefined;
const allowed = new Set(["bash", "Bash", "exec_command", "shell_command", "functions.bash"]);

function argumentsOf(entry: Entry): Entry[] {
  const payload = record(entry.payload);
  if (entry.type === "response_item" && payload?.type === "function_call" && typeof payload.arguments === "string"
    && typeof payload.name === "string" && allowed.has(payload.name)) {
    try {
      const args = record(JSON.parse(payload.arguments));
      return args ? [args] : [];
    } catch { return []; }
  }
  const message = record(entry.message);
  if (!message || message.role !== "assistant" || entry.isSidechain === true || !Array.isArray(message.content)) return [];
  return message.content.flatMap((part: unknown) => {
    const call = record(part);
    if (!call || typeof call.name !== "string" || !allowed.has(call.name)) return [];
    const args = call.type === "tool_use" ? record(call.input) : call.type === "toolCall" ? record(call.arguments) : undefined;
    return args ? [args] : [];
  });
}

export const shellTextKey = (command: string): string => hash("sha256", command);

/** Reads only the task's own transcript tails, once for all the visible candidates in its batch. */
export async function findRunPurposes(data: string, taskId: string, candidates: Set<string>): Promise<Map<string, string>> {
  const matches = new Map<string, string | null>();
  if (!/^[a-z0-9_-]{1,80}$/i.test(taskId) || !candidates.size) return new Map();
  const sessionFolder = join(data, "crewmates", taskId, "sessions");
  const files: { path: string; modified: number }[] = [];
  try {
    const root = await realpath(data);
    if (await realpath(sessionFolder) !== join(root, "crewmates", taskId, "sessions")) return new Map();
    for (const item of await readdir(sessionFolder, { withFileTypes: true })) {
      if (!item.isFile() || !item.name.endsWith(".jsonl") || item.name.endsWith(".served.jsonl")) continue;
      const path = join(sessionFolder, item.name);
      const stat = await lstat(path).catch(() => undefined);
      if (stat?.isFile()) files.push({ path, modified: stat.mtimeMs });
    }
  } catch { return new Map(); }

  let budget = MAX_SESSION_BYTES;
  for (const { path } of files.sort((a, b) => b.modified - a.modified)) {
    if (budget <= 0) break;
    try {
      const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
      const found = new Map<string, string | null>();
      try {
        const stat = await file.stat();
        if (!stat.isFile() || !stat.size) continue;
        const size = Math.min(stat.size, budget);
        budget -= size;
        const offset = stat.size - size;
        let carry = Buffer.alloc(0);
        let skipping = offset > 0;
        for await (const chunk of file.createReadStream({ start: offset, end: stat.size - 1, autoClose: false })) {
          const bytes = carry.length ? Buffer.concat([carry, chunk]) : chunk;
          let from = 0;
          for (let end; (end = bytes.indexOf(10, from)) >= 0; from = end + 1) {
            if (skipping) { skipping = false; continue; }
            if (end - from > MAX_LINE_BYTES) continue;
            const line = bytes.toString("utf8", from, end);
            if (!line.includes('"description"')) continue;
            let entry: Entry | undefined;
            try { entry = record(JSON.parse(line)); } catch { continue; }
            if (!entry) continue;
            for (const args of argumentsOf(entry)) {
              const command = args.command ?? args.cmd;
              if (typeof command !== "string" || typeof args.description !== "string" || !args.description.trim()) continue;
              const key = shellTextKey(command);
              if (!candidates.has(key)) continue;
              const desc = hideRunText(args.description.trim()).slice(0, 2048);
              const prior = found.get(key);
              found.set(key, prior === undefined || prior === desc ? desc : null);
            }
          }
          carry = skipping ? Buffer.alloc(0) : bytes.subarray(from);
          if (carry.length > MAX_LINE_BYTES) { skipping = true; carry = Buffer.alloc(0); }
        }
      } finally {
        await file.close();
      }
      for (const [key, text] of found) {
        const prior = matches.get(key);
        matches.set(key, prior === undefined || prior === text ? text : null);
      }
    } catch { continue; }
  }
  return new Map([...matches].filter((entry): entry is [string, string] => entry[1] !== null));
}
