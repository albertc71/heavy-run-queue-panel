import fs from "node:fs";
import files from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { FINISHED_KEY, LINE_KEY, unpackFinished } from "../line.ts";

// Journal records and a server.ts stand-in shared by the Finished tests. Records are shaped as Infinitary's own
// journal writes them (event names and fields match the journal Infinitary writes).

export const GB = 2 ** 30;
export const MIN = 60_000;
export const readAt = Date.parse("2026-01-15T12:30:00.000Z");
export const demand = (gb) => ({ cpu: 2, memoryBytes: gb * GB });

export const iso = (at) => new Date(at).toISOString();
export const wait = (hold, taskId, at, gb = 4) => ({ at: iso(at), event: "wait", taskId, hold, demand: demand(gb), ahead: 0 });
export const admit = (hold, taskId, at, gb = 4) => ({
  at: iso(at), taskId, hold, demand: demand(gb), capacity: { cpu: 12, memoryBytes: 16 * GB }, running: 1, event: "admit", basis: "capacity",
});
export const exited = (hold, taskId, at, peakBytes, gb = 4) => ({
  at: iso(at), event: "exited", taskId, hold, demand: demand(gb), residentBytes: 100, peakBytes, readings: 12,
  why: "its program exited; the reservation drops to what its processes use",
});
export const release = (hold, taskId, at, peakBytes, gb = 4) => ({
  at: iso(at), event: "release", taskId, hold, demand: demand(gb),
  ...(peakBytes === undefined ? {} : { peakBytes, readings: 12 }), why: "its process group ended",
});
export const lapse = (hold, taskId, at, gb = 4) => ({
  at: iso(at), event: "lapse", taskId, hold, demand: demand(gb),
  why: "no claim collected its admission, so it reserves nothing and waits in its place for its wrapper's next verified claim",
});
export const text = (...lines) => lines.map((line) => JSON.stringify(line)).join("\n") + "\n";

// server.ts, against a temporary data folder holding a journal written as Infinitary writes it.
let serials = 0;
export async function serverOn(t, settings = {}) {
  const data = await files.mkdtemp(join(tmpdir(), "queue-finished-"));
  const load = join(data, "load");
  fs.mkdirSync(load);
  const previous = process.env.INFINITARY_DATA;
  process.env.INFINITARY_DATA = data;
  let server;
  try {
    server = await import(`../server.ts?finished=${++serials}`);
  } finally {
    if (previous === undefined) delete process.env.INFINITARY_DATA;
    else process.env.INFINITARY_DATA = previous;
  }
  const hooks = {};
  const store = new Map(Object.entries(settings).map(([key, value]) => [key, structuredClone(value)]));
  const writes = [];
  const context = {
    db: {
      async get(key) {
        if (key === LINE_KEY) hooks.onLineGet?.();
        return structuredClone(store.get(key));
      },
      async set(key, value) {
        // The store refuses a value over 256 KiB, as the host's does.
        const bytes = Buffer.byteLength(JSON.stringify(value));
        assert.ok(bytes <= 262_144, `${key} is ${bytes} bytes`);
        writes.push({ key, bytes });
        store.set(key, structuredClone(value));
      },
      async delete(key) { writes.push({ key, deleted: true }); store.delete(key); },
    },
    log: () => {},
  };
  const journal = join(load, "journal.jsonl");
  const opened = [];
  const open = files.open;
  t.mock.method(files, "open", async (path, ...args) => {
    opened.push(path);
    return open(path, ...args);
  });
  syncBuiltinESMExports();
  t.after(async () => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    await files.rm(data, { recursive: true, force: true });
  });
  return {
    store, journal, context, hooks, writes,
    /** The finished list the server saved, as a panel reads it. */
    saved: () => unpackFinished(store.get(FINISHED_KEY)),
    writesOf: (key) => writes.filter((write) => write.key === key).length,
    journalReads: () => opened.filter((path) => path === journal).length,
    holds: (runs) => fs.writeFileSync(join(load, "holds.json"), JSON.stringify(runs)),
    write: (body) => fs.writeFileSync(journal, body),
    read: () => server.actions.read(null, context),
  };
}

