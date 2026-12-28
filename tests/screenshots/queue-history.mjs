import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
const output = process.argv[2];
const now = Date.now();
const minute = 60_000;
const sample = (ago, event, hold, extra = {}) => ({ at: new Date(now - ago * minute).toISOString(), event, hold, taskId: "APP-7", ...extra });
const entries = [sample(120, "wait", "old"), sample(100, "admit", "old"), sample(55, "wait", "early"), sample(50, "admit", "early"),
  sample(13, "wait", "d"), sample(9, "wait", "e"), sample(6, "wait", "f"), sample(5, "wait", "left"),
  sample(4, "wait", "g"), sample(3, "release", "left", { why: "it left the line: its caller ended" }), sample(2, "wait", "h")];
const runs = ["d", "e", "f", "g", "h"].map((id) => ({ id, taskId: "APP-7", state: "waiting", joined: now - 13 * minute, demand: { cpu: 2, memoryBytes: 2 ** 30 } }));
const folder = await mkdtemp(join(tmpdir(), "queue-history-journey-"));
await mkdir(join(folder, "load"));
await writeFile(join(folder, "load", "holds.json"), JSON.stringify(runs));
await writeFile(join(folder, "load", "journal.jsonl"), entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
process.env.INFINITARY_DATA = folder;
const { actions } = await import("../../server.ts");
const bundle = await build({ absWorkingDir: import.meta.dirname, entryPoints: ["example.jsx"], bundle: true, write: false, jsx: "automatic",
  loader: { ".css": "text", ".woff2": "dataurl" }, alias: { "@infinitary/ui": "./ui.jsx", react: "./node_modules/react" }, define: { "process.env.NODE_ENV": '"production"' } });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 1200 }, deviceScaleFactor: 2, locale: "en-US", timezoneId: "UTC", offline: true });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  await page.clock.setFixedTime(new Date(now));
  await page.setContent('<main id="root"></main>');
  await page.exposeFunction("readQueueHistory", () => actions.queueHistory());
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const rail = page.locator("#rail");
  await rail.getByRole("button", { name: "Show details" }).click();
  const list = page.locator("#list");
  await list.getByRole("button", { name: "Customize" }).click();
  const setting = list.getByRole("checkbox", { name: /Waiting history/ });
  assert.equal(await setting.isChecked(), false);
  assert.equal(await list.getByRole("button", { name: "Show waiting history" }).count(), 0);
  await setting.check();
  assert.equal(await page.evaluate(() => window.queueStore.get("queue-history.enabled")), true);
  assert.equal(await rail.getByRole("button", { name: "Show waiting history" }).count(), 0);
  assert.equal(await page.evaluate(() => window.invoked.filter((name) => name === "queueHistory").length), 0);
  if (output) { await mkdir(output, { recursive: true }); await writeFile(join(output, "settings.png"), await list.screenshot({ animations: "disabled" })); }
  await list.getByRole("button", { name: "Done customizing" }).click();
  await list.getByRole("button", { name: "Show waiting history" }).click();
  await list.getByRole("img", { name: /current queue has 5 waiting runs/ }).waitFor();
  assert.match(await list.locator(".hrq-history").innerText(), /7 joined\s+1 started\s+1 left unstarted/);
  const stamp = (time) => new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(time);
  assert.ok((await list.locator(".hrq-history").innerText()).includes(`Journal records: ${stamp(now - 120 * minute)} to ${stamp(now - 2 * minute)}`));
  assert.match(await list.locator(".hrq-history").innerText(), /5 waiting now/);
  assert.match(await list.locator(".hrq-history").innerText(), /missing records may change the history/);
  if (output) await writeFile(join(output, "history.png"), await list.screenshot({ animations: "disabled" }));
  await list.evaluate((element) => { element.style.width = "500px"; });
  assert.equal(await list.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), true);
  assert.equal(await list.locator(".hrq-history").evaluate((element) => element.scrollWidth <= element.clientWidth + 1), true);
  if (output) await writeFile(join(output, "history-narrow.png"), await list.screenshot({ animations: "disabled" }));
  await list.evaluate((element) => { element.style.width = "800px"; });
  await page.evaluate(async () => {
    window.originalLine = await window.queueStore.get(window.lineKey);
    await window.queueStore.set(window.lineKey, { ...window.originalLine, runs: window.originalLine.runs.filter((run) => run.id !== "h") });
  });
  await list.getByRole("img", { name: /current queue has 4 waiting runs/ }).waitFor();
  assert.match(await list.locator(".hrq-history").innerText(), /4 waiting now/);
  await page.evaluate(() => window.queueStore.set(window.lineKey, window.originalLine));
  await list.getByRole("img", { name: /current queue has 5 waiting runs/ }).waitFor();
  await list.getByRole("button", { name: "Hide waiting history" }).click();
  await list.getByRole("button", { name: "Customize" }).click();
  assert.equal(await setting.isChecked(), true);
  await setting.uncheck();
  assert.equal(await page.evaluate(() => window.queueStore.get("queue-history.enabled")), false);
  assert.equal(await list.getByRole("button", { name: "Show waiting history" }).count(), 0);
  await setting.check();
  await list.getByRole("button", { name: "Reset full list to defaults" }).click();
  await setting.waitFor();
  await page.waitForFunction(() => window.queueStore.get("queue-history.enabled").then((value) => value === false));
  assert.equal(await setting.isChecked(), false);
  await setting.check();
  await list.getByRole("button", { name: "Done customizing" }).click();
  await page.evaluate((value) => { window.queueHistoryFixture = { ...value, reconciled: false, uncertain: true, hourComplete: false, points: [{ at: Date.now(), waiting: null }, { at: Date.now(), waiting: 5 }] }; }, await actions.queueHistory());
  await list.getByRole("button", { name: "Show waiting history" }).click();
  await list.getByText("The record is incomplete or does not match the queue, so history and last-hour counts are unavailable.").waitFor();
  assert.equal(await list.locator(".hrq-history svg").count(), 0);
  if (output) await writeFile(join(output, "history-incomplete.png"), await list.screenshot({ animations: "disabled" }));
  const savedOn = await browser.newPage({ viewport: { width: 1200, height: 1200 }, locale: "en-US", timezoneId: "UTC", offline: true });
  try {
    await savedOn.clock.setFixedTime(new Date(now));
    await savedOn.setContent('<main id="root"></main>');
    await savedOn.evaluate(() => { window.initialStore = { "queue-history.enabled": true }; });
    await savedOn.exposeFunction("readQueueHistory", () => actions.queueHistory());
    await savedOn.addScriptTag({ content: bundle.outputFiles[0].text });
    await savedOn.locator("#rail").getByRole("button", { name: "Show details" }).click();
    await savedOn.locator("#list").getByRole("button", { name: "Show waiting history" }).waitFor();
    assert.equal(await savedOn.evaluate(() => window.invoked.filter((name) => name === "queueHistory").length), 0);
  } finally {
    await savedOn.close();
  }
  assert.deepEqual(errors, []);
  console.log("Queue history setting, on-demand display and disable journey passed");
} finally {
  await page.close();
  await browser.close();
  await rm(folder, { recursive: true, force: true });
}
