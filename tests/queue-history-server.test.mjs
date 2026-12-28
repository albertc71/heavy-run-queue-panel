import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("HERQ-315 reads history on request without saving another record", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "queue-history-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await mkdir(join(folder, "load"));
  const before = process.env.INFINITARY_DATA;
  process.env.INFINITARY_DATA = folder;
  let server;
  try {
    server = await import(`../server.ts?history=${Date.now()}`);
  } finally {
    if (before === undefined) delete process.env.INFINITARY_DATA;
    else process.env.INFINITARY_DATA = before;
  }
  const now = Date.now();
  const run = { id: "hold-a", taskId: "APP-7", state: "waiting", joined: now - 120_000, demand: { cpu: 2, memoryBytes: 2 ** 30 } };
  await writeFile(join(folder, "load", "holds.json"), JSON.stringify([run]));
  const line = { at: new Date(now - 120_000).toISOString(), event: "wait", taskId: "APP-7", hold: "hold-a", demand: run.demand, ahead: 0 };
  await writeFile(join(folder, "load", "journal.jsonl"), `${JSON.stringify(line)}\n`);
  const history = await server.actions.queueHistory();
  assert.deepEqual(history.waitingIds, ["hold-a"]);
  assert.equal(history.points.at(-1).waiting, 1);
  assert.equal(history.from, now - 120_000);
  assert.equal(history.joined, 1);
  assert.deepEqual((await readdir(join(folder, "load"))).sort(), ["holds.json", "journal.jsonl"]);
  const repeated = Array.from({ length: 4_001 }, (_, index) => JSON.stringify({ ...line, at: new Date(now - 120_000 + index * 10).toISOString() })).join("\n") + "\n";
  await writeFile(join(folder, "load", "journal.jsonl"), repeated);
  const retained = await server.actions.queueHistory();
  assert.equal(retained.points.length, 3);
  assert.equal(retained.from, now - 120_000);
  assert.equal(retained.points.at(-1).waiting, 1);
  await writeFile(join(folder, "load", "journal.jsonl"), Buffer.from([0xff, 0x0a]));
  assert.equal(await server.actions.queueHistory(), undefined);
  await rm(join(folder, "load", "journal.jsonl"));
  assert.equal(await server.actions.queueHistory(), undefined);
});
