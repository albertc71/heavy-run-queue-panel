import { constants } from "node:fs";
import { open, readdir, realpath } from "node:fs/promises";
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
  let budget = MAX_SESSION_BYTES;
  try {
    const root = await realpath(data);
    if (await realpath(sessionFolder) !== join(root, "crewmates", taskId, "sessions")) return new Map();
    const files = await readdir(sessionFolder, { withFileTypes: true });
    for (const item of files.filter((item) => item.isFile() && item.name.endsWith(".jsonl")).sort((a, b) => b.name.localeCompare(a.name))) {
      if (budget <= 0) break;
      const file = await open(join(sessionFolder, item.name), constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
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
              const prior = matches.get(key);
              matches.set(key, prior === undefined || prior === desc ? desc : null);
            }
          }
          carry = skipping ? Buffer.alloc(0) : bytes.subarray(from);
          if (carry.length > MAX_LINE_BYTES) { skipping = true; carry = Buffer.alloc(0); }
        }
      } finally {
        await file.close();
      }
    }
  } catch {
    // An unreadable or moving session is not a basis for attributing its words to a run.
    return new Map();
  }
  return new Map([...matches].filter((entry): entry is [string, string] => entry[1] !== null));
}
