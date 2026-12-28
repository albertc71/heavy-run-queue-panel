import assert from "node:assert/strict";
import files from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { text, wait } from "./journal-fixtures.mjs";

test("HERQ-315 retries a queue snapshot saved before its journal line", async (t) => {
  const folder = await files.mkdtemp(join(tmpdir(), "queue-history-retry-"));
  const load = join(folder, "load");
  const journal = join(load, "journal.jsonl");
  await files.mkdir(load);
  const at = Date.now() - 10_000;
  const line = wait("hold-a", "APP-7", at);
  await files.writeFile(join(load, "holds.json"), JSON.stringify([
    { id: "hold-a", taskId: "APP-7", state: "waiting", joined: at, demand: line.demand },
  ]));
  await files.writeFile(journal, text({ at: new Date(at - 1_000).toISOString(), event: "refuse" }));
  const previous = process.env.INFINITARY_DATA;
  process.env.INFINITARY_DATA = folder;
  const server = await import("../server.ts?history-retry");
  let journalOpens = 0;
  const open = files.open;
  t.mock.method(files, "open", async (path, ...args) => {
    if (String(path) === journal && ++journalOpens === 2) await files.appendFile(journal, text(line));
    return open(path, ...args);
  });
  syncBuiltinESMExports();
  t.after(async () => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    if (previous === undefined) delete process.env.INFINITARY_DATA;
    else process.env.INFINITARY_DATA = previous;
    await files.rm(folder, { recursive: true, force: true });
  });
  const history = await server.actions.queueHistory();
  assert.equal(journalOpens, 2);
  assert.equal(history.reconciled, true);
  assert.deepEqual(history.waitingIds, ["hold-a"]);
  assert.equal(history.points.at(-1).waiting, 1);
});
