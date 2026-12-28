import assert from "node:assert/strict";
import files from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join } from "node:path";
import test from "node:test";
import { text, wait, admit } from "./journal-fixtures.mjs";

test("HERQ-315 reads waiting history from the journal alone on a Windows home", async (t) => {
  const folder = await files.mkdtemp(join(os.tmpdir(), "queue-history-windows-"));
  t.after(() => files.rm(folder, { recursive: true, force: true }));
  await files.mkdir(join(folder, "load"));
  const at = Date.now();
  const waiting = wait("hold-a", "APP-7", at);
  const blocked = { ...admit("hold-a", "APP-7", at), event: "blocked", basis: undefined, running: 0 };
  await files.writeFile(join(folder, "load", "journal.jsonl"), text(waiting, blocked));
  const previous = process.env.INFINITARY_DATA;
  process.env.INFINITARY_DATA = folder;
  t.mock.method(os, "platform", () => "win32");
  const opened = [];
  const open = files.open;
  t.mock.method(files, "open", async (path, ...args) => {
    opened.push(String(path));
    return open(path, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    if (previous === undefined) delete process.env.INFINITARY_DATA;
    else process.env.INFINITARY_DATA = previous;
  });
  const server = await import("../server.ts?windows-queue-history");
  const history = await server.actions.queueHistory();
  assert.equal(history.reconciled, true);
  assert.deepEqual(history.waitingIds, ["hold-a"]);
  assert.equal(history.points.at(-1).waiting, 1);
  assert.deepEqual(opened, [join(folder, "load", "journal.jsonl")]);
});
