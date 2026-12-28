import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { OwnerScopes } from "./owner-totals.ts";

type Directory = { name: string; isDirectory(): boolean };
type Files = {
  read(path: string, signal?: AbortSignal): Promise<string>;
  directories(path: string, signal?: AbortSignal): Promise<Directory[]>;
};

const systemFiles: Files = {
  read: (path, signal) => readFile(path, { encoding: "utf8", signal }),
  directories: async (path, signal) => {
    signal?.throwIfAborted();
    const entries = await readdir(path, { withFileTypes: true });
    signal?.throwIfAborted();
    return entries;
  },
};

export function parseOwnerMemory(text: string): number {
  const fields = new Map(text.split("\n").map((line) => {
    const [key, value] = line.trim().split(/\s+/);
    return [key, value] as const;
  }));
  const values = ["anon", "shmem", "kernel"].map((key) => {
    const value = fields.get(key);
    return value && /^\d+$/.test(value) ? Number(value) : NaN;
  });
  if (values.some((value) => !Number.isSafeInteger(value))) throw new Error("Memory counters unavailable");
  const sum = values.reduce((total, value) => total + value, 0);
  if (!Number.isSafeInteger(sum)) throw new Error("Memory counters unavailable");
  return sum;
}

async function memory(path: string, files: Files, signal?: AbortSignal): Promise<number> {
  signal?.throwIfAborted();
  return parseOwnerMemory(await files.read(join(path, "memory.stat"), signal));
}

async function walk(path: string, files: Files, visit: (path: string, name: string) => Promise<boolean>, signal?: AbortSignal): Promise<void> {
  for (const entry of await files.directories(path, signal)) {
    signal?.throwIfAborted();
    if (!entry.isDirectory()) continue;
    const child = join(path, entry.name);
    if (await visit(child, entry.name)) await walk(child, files, visit, signal);
  }
}

/** Read aggregate memory only. Program arguments, environments and individual app names never leave this module. */
export async function readOwnerScopes(userRoot: string, signal?: AbortSignal, files: Files = systemFiles): Promise<OwnerScopes> {
  let crewRoot: string | undefined;
  await walk(userRoot, files, async (path, name) => {
    if (name === "infinitary-crew.slice") {
      if (crewRoot) throw new Error("More than one crew slice");
      crewRoot = path;
      return false;
    }
    return true;
  }, signal);
  if (!crewRoot) throw new Error("Crew slice unavailable");
  const appRoot = join(userRoot, "app.slice");
  const sessionRoot = join(userRoot, "session.slice");
  if (crewRoot.startsWith(`${appRoot}/`) || crewRoot.startsWith(`${sessionRoot}/`)) {
    throw new Error("Crew memory overlaps desktop memory");
  }
  const crew: Record<string, number> = {};
  let infinitary = 0;
  await walk(crewRoot, files, async (path, name) => {
    const match = /^infinitary-task-([0-9a-f]{8})-.+\.scope$/.exec(name);
    if (!match) return true;
    crew[match[1]] = (crew[match[1]] ?? 0) + await memory(path, files, signal);
    return false;
  }, signal);
  await walk(appRoot, files, async (path, name) => {
    if (!/infinitary[^/]*\.(scope|service)$/.test(name)) return true;
    infinitary += await memory(path, files, signal);
    return false;
  }, signal);
  const appsTotal = await memory(appRoot, files, signal) + await memory(sessionRoot, files, signal);
  if (infinitary > appsTotal) throw new Error("Memory counters changed during the read");
  return { crew, infinitary, apps: appsTotal - infinitary };
}
