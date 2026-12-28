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
const entries = [sample(1380, "wait", "old"), sample(1200, "stopped"), sample(1000, "resumed"), sample(100, "admit", "old"), sample(55, "wait", "early"), sample(50, "admit", "early"),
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
let rejectReads = false;
let latestHistory;
page.on("pageerror", (error) => errors.push(error.message));
try {
  await page.clock.setFixedTime(new Date(now));
  await page.setContent('<main id="root"></main>');
  await page.exposeFunction("readQueueHistory", async () => {
    if (rejectReads) return;
    latestHistory = await actions.queueHistory();
    return latestHistory;
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const rail = page.locator("#rail");
  await rail.getByRole("button", { name: "Show details" }).click();
  const list = page.locator("#list");
  await list.getByRole("button", { name: "Customize" }).click();
  const setting = list.getByRole("checkbox", { name: /Waiting history/ });
  assert.equal(await setting.isChecked(), false);
  assert.equal(await list.getByRole("button", { name: "Show waiting history" }).count(), 0);
  await setting.check();
  assert.equal(await page.evaluate(async () => (await window.queueStore.get("display.list")).showHistory), true);
  assert.equal(await rail.getByRole("button", { name: "Show waiting history" }).count(), 0);
  assert.equal(await page.evaluate(() => window.invoked.filter((name) => name === "queueHistory").length), 0);
  if (output) { await mkdir(output, { recursive: true }); await writeFile(join(output, "settings.png"), await list.screenshot({ animations: "disabled" })); }
  await rail.getByRole("button", { name: "Choose how runs are shown" }).click();
  await rail.getByRole("tab", { name: "Rail", exact: true }).click();
  assert.equal(await rail.getByRole("checkbox", { name: /Waiting history/ }).count(), 0);
  await rail.getByRole("tab", { name: "Full list" }).click();
  const menuSetting = rail.getByRole("checkbox", { name: /Waiting history/ });
  assert.equal(await menuSetting.isChecked(), true);
  await rail.getByRole("button", { name: "Reset full list to defaults" }).click();
  assert.equal(await menuSetting.isChecked(), false);
  await menuSetting.check();
  await page.keyboard.press("Escape");
  assert.equal(await setting.isChecked(), true);
  await list.getByRole("button", { name: "Done customizing" }).click();
  await list.getByRole("button", { name: "Show waiting history" }).click();
  await list.getByRole("img", { name: /current queue has 5 waiting runs/ }).waitFor();
  assert.match(await list.locator(".hrq-history").innerText(), /7 joined\s+1 started\s+1 left unstarted/);
  const stamp = (time) => new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(time);
  assert.ok((await list.locator(".hrq-history").innerText()).includes(`Journal records: ${stamp(now - 1380 * minute)} to ${stamp(now - 2 * minute)}`));
  assert.equal(await list.locator(".hrq-history-axis span").count(), 5);
  assert.match(await list.locator(".hrq-history").innerText(), /In the last hour\s+7 joined/);
  const path = list.locator(".hrq-history-chart path");
  const gap = (await path.getAttribute("d")).match(/H([\d.]+) M([\d.]+),90\.0/);
  assert.ok(gap, "the drawn line reaches the stop and resumes after it");
  assert.ok(Math.abs(Number(gap[1]) - 81.2) < 0.3);
  assert.ok(Math.abs(Number(gap[2]) - 167.0) < 0.3);
  assert.match(await list.locator(".hrq-history").innerText(), /5 waiting now/);
  assert.match(await list.locator(".hrq-history").innerText(), /missing records may change the history/);
  if (output) await writeFile(join(output, "history.png"), await list.screenshot({ animations: "disabled" }));
  for (const [stop, resume, endX, resumeX] of [[50, 60, "300.0", "359.2"], [20, 40, "122.4", "240.8"], [80, 90, "477.6", "536.8"]]) {
    await list.getByRole("button", { name: "Hide waiting history" }).click();
    await page.evaluate(({ reading, from, to, stop, resume }) => {
      window.queueHistoryFixture = { ...reading, from, to, recordUntil: to, points: [
        { at: from, waiting: 5 }, { at: from + stop * 60_000, waiting: null },
        { at: from + resume * 60_000, waiting: 5 }, { at: to, waiting: 5 },
      ] };
    }, { reading: latestHistory, from: now - 100 * minute, to: now, stop, resume });
    await list.getByRole("button", { name: "Show waiting history" }).click();
    const expected = `M4.0,10.0 H${endX} M${resumeX},10.0 H596.0 V10.0 `;
    await page.waitForFunction((value) => document.querySelector("#list .hrq-history-chart path")?.getAttribute("d") === value, expected);
    assert.equal(await path.getAttribute("d"), expected);
  }
  await list.getByRole("button", { name: "Hide waiting history" }).click();
  await page.evaluate(() => { delete window.queueHistoryFixture; });
  await list.getByRole("button", { name: "Show waiting history" }).click();
  await page.waitForFunction((value) => document.querySelector("#list .hrq-history-period")?.textContent.includes(value), stamp(now - 1380 * minute));
  await list.evaluate((element) => { element.style.width = "500px"; });
  assert.equal(await list.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), true);
  assert.equal(await list.locator(".hrq-history").evaluate((element) => element.scrollWidth <= element.clientWidth + 1), true);
  if (output) await writeFile(join(output, "history-narrow.png"), await list.screenshot({ animations: "disabled" }));
  await list.evaluate((element) => { element.style.width = "800px"; });
  rejectReads = true;
  await page.clock.setFixedTime(new Date(now + 120 * minute));
  await page.evaluate(async () => {
    window.originalLine = await window.queueStore.get(window.lineKey);
    await window.queueStore.set(window.lineKey, { ...window.originalLine, at: window.originalLine.at + 120 * 60_000, runs: window.originalLine.runs.filter((run) => run.id !== "h") });
  });
  await list.getByRole("img", { name: /current queue has 4 waiting runs/ }).waitFor();
  assert.match(await list.locator(".hrq-history").innerText(), /4 waiting now/);
  const staleNote = list.getByText(/Latest record unavailable or incomplete; showing the last available history/);
  await staleNote.waitFor();
  const staleGap = (await path.getAttribute("d")).match(/H([\d.]+) M596\.0,/);
  const expectedEnd = 4 + 592 * (latestHistory.to - latestHistory.from) / (now + 120 * minute - latestHistory.from);
  assert.ok(staleGap && Math.abs(Number(staleGap[1]) - expectedEnd) < 0.2, "the known line ends at the last good read");
  const hourEnd = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(latestHistory.to);
  assert.match(await list.locator(".hrq-history-hour").innerText(), new RegExp(`^In the hour to ${hourEnd}`));
  if (output) await writeFile(join(output, "history-stale.png"), await list.screenshot({ animations: "disabled" }));
  rejectReads = false;
  await page.clock.setFixedTime(new Date(now));
  await page.evaluate(() => window.queueStore.set(window.lineKey, window.originalLine));
  await staleNote.waitFor({ state: "hidden" });
  await page.evaluate((value) => { window.queueHistoryFixture = { ...value, reconciled: false, points: [] }; }, await actions.queueHistory());
  await page.evaluate(() => window.queueStore.set(window.lineKey, { ...window.originalLine, runs: window.originalLine.runs.filter((run) => run.id !== "h") }));
  await staleNote.waitFor();
  await list.getByRole("img", { name: /current queue has 4 waiting runs/ }).waitFor();
  await page.evaluate(async () => { delete window.queueHistoryFixture; await window.queueStore.set(window.lineKey, window.originalLine); });
  await staleNote.waitFor({ state: "hidden" });
  await list.getByRole("img", { name: /current queue has 5 waiting runs/ }).waitFor();
  await list.getByRole("button", { name: "Hide waiting history" }).click();
  await list.getByRole("button", { name: "Customize" }).click();
  assert.equal(await setting.isChecked(), true);
  await setting.uncheck();
  assert.equal(await page.evaluate(async () => (await window.queueStore.get("display.list")).showHistory), false);
  assert.equal(await list.getByRole("button", { name: "Show waiting history" }).count(), 0);
  await setting.check();
  await list.getByRole("button", { name: "Reset full list to defaults" }).click();
  await setting.waitFor();
  await page.waitForFunction(() => window.queueStore.get("display.list").then((value) => value.showHistory === false));
  assert.equal(await setting.isChecked(), false);
  await setting.check();
  await list.getByRole("button", { name: "Done customizing" }).click();
  await page.evaluate((value) => { window.queueHistoryFixture = { ...value, reconciled: false, hourComplete: false, points: [] }; }, await actions.queueHistory());
  await list.getByRole("button", { name: "Show waiting history" }).click();
  await list.getByText("The record is incomplete or does not match the queue, so history and last-hour counts are unavailable.").waitFor();
  assert.equal(await list.locator(".hrq-history svg").count(), 0);
  if (output) await writeFile(join(output, "history-incomplete.png"), await list.screenshot({ animations: "disabled" }));
  const savedOn = await browser.newPage({ viewport: { width: 1200, height: 1200 }, locale: "en-US", timezoneId: "UTC", offline: true });
  try {
    await savedOn.clock.setFixedTime(new Date(now));
    await savedOn.setContent('<main id="root"></main>');
    await savedOn.evaluate(() => { window.initialStore = { "display.list": { showHistory: true } }; });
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
