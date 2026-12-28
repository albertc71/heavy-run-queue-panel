import assert from "node:assert/strict";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";

// HERQ-309 approved a default-off picker that only drafts the chosen waiting tasks.
const bundle = await build({ absWorkingDir: import.meta.dirname, entryPoints: ["example.jsx"], bundle: true, write: false, jsx: "automatic", loader: { ".css": "text", ".woff2": "dataurl" }, alias: { "@infinitary/ui": "./ui.jsx", react: "./node_modules/react" }, define: { "process.env.NODE_ENV": '"production"' } });
const browser = await chromium.launch();
try {
  for (const view of ["zen", "room", "tiles", "timeline"]) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 1100 }, offline: true });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent('<main id="root"></main>');
    await page.evaluate((view) => { window.initialStore = { view: { view, where: "both" } }; }, view);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.locator("#rail").getByRole("button", { name: "Show details" }).click();
    const list = page.locator("#list");
    await list.getByRole("button", { name: "Customize" }).click();
    const toggle = list.getByRole("checkbox", { name: /Ask for several waiting tasks/ });
    await toggle.waitFor();
    assert.equal(await toggle.isChecked(), false);
    assert.equal(await list.getByRole("button", { name: "Pick", exact: true }).count(), 0);
    await toggle.check();
    await list.getByRole("button", { name: "Done customizing" }).click();
    const pick = list.getByRole("button", { name: "Pick", exact: true });
    await pick.focus();
    await page.keyboard.press("Enter");
    assert.match(await list.innerText(), /Priority covers the whole task/);
    const group = list.locator(".hrq-pick-project").filter({ hasText: "project-QA" });
    assert.match(await group.innerText(), /1 task, 2 runs/);
    await group.getByRole("button", { name: "Show tasks" }).focus();
    await page.keyboard.press("Enter");
    const task = group.getByRole("checkbox", { name: /QA-12/ });
    await task.focus();
    await page.keyboard.press("Space");
    assert.equal(await task.isChecked(), true);
    await list.getByRole("button", { name: "Let others go first" }).click();
    await list.getByText("Your message is ready in the message box. Nothing happens until you send it.").waitFor();
    assert.deepEqual(await page.evaluate(() => window.drafted), ["Give all project-QA tasks with a waiting heavy run low priority. Running heavy runs keep going."]);
    await page.evaluate(async () => {
      const line = await window.queueStore.get(window.lineKey);
      await window.queueStore.set(window.lineKey, { ...line, runs: line.runs.map((run) => run.id === "d" ? { ...run, state: "running", admitted: Date.now() } : run) });
    });
    await group.getByText("1 task, 1 run").waitFor();
    assert.equal(await task.isChecked(), false);
    await task.focus();
    await page.evaluate(async () => {
      const line = await window.queueStore.get(window.lineKey);
      await window.queueStore.set(window.lineKey, { ...line, runs: line.runs.filter((run) => run.id !== "e") });
    });
    await group.waitFor({ state: "detached" });
    assert.equal(await list.getByRole("heading", { name: "Pick from waiting" }).evaluate((node) => document.activeElement === node), true);
    const web = list.locator(".hrq-pick-project").filter({ hasText: "project-WEB" });
    await web.getByRole("checkbox").check();
    await list.getByRole("button", { name: "Go first", exact: true }).click();
    await page.waitForFunction(() => window.drafted.length === 2);
    assert.equal((await page.evaluate(() => window.drafted))[1], "Give all project-WEB tasks with a waiting heavy run urgent priority. Running heavy runs keep going.");
    const saved = await page.evaluate(() => window.queueStore.get("display.list"));
    assert.equal(saved.groupAsk, true);
    const reopened = await browser.newPage({ viewport: { width: 1200, height: 1100 }, offline: true });
    await reopened.setContent('<main id="root"></main>');
    await reopened.evaluate((saved) => { window.initialStore = { "display.list": saved }; }, saved);
    await reopened.addScriptTag({ content: bundle.outputFiles[0].text });
    await reopened.locator("#rail").getByRole("button", { name: "Show details" }).click();
    await reopened.locator("#list").getByRole("button", { name: "Pick", exact: true }).waitFor();
    await reopened.close();
    await list.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await pick.count(), 1);
    assert.equal(await pick.evaluate((button) => document.activeElement === button), true);
    await list.getByRole("button", { name: "Customize" }).click();
    assert.equal(await toggle.isChecked(), true);
    await toggle.uncheck();
    await list.getByRole("button", { name: "Done customizing" }).click();
    assert.equal(await pick.count(), 0);
    assert.equal((await page.evaluate(() => window.queueStore.get("display.list"))).groupAsk, false);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Group ask: keyboard, remembered setting, draft and started-task selection passed in four views");
} finally { await browser.close(); }
