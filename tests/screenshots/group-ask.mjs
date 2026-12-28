import assert from "node:assert/strict";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";

// The approved default-off picker that only drafts the chosen waiting tasks.
const bundle = await build({ absWorkingDir: import.meta.dirname, entryPoints: ["example.jsx"], bundle: true, write: false, jsx: "automatic", loader: { ".css": "text", ".woff2": "dataurl" }, alias: { "@infinitary/ui": "./ui.jsx", react: "./node_modules/react" }, define: { "process.env.NODE_ENV": '"production"' } });
const browser = await chromium.launch();
try {
  for (const view of ["zen", "room", "tiles", "timeline"]) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 1100 }, offline: true });
    page.setDefaultTimeout(5000);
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
    await list.getByRole("tab", { name: "Rail", exact: true }).click();
    await list.getByRole("button", { name: "Apply to both" }).click();
    await list.getByRole("tab", { name: "Full list", exact: true }).click();
    assert.equal(await toggle.isChecked(), true);
    await list.getByRole("button", { name: "Done customizing" }).click();
    const pick = list.getByRole("button", { name: "Pick", exact: true });
    await pick.focus();
    await page.keyboard.press("Enter");
    assert.match(await list.innerText(), /Priority covers the whole task/);
    const group = list.locator(".hrq-pick-project").filter({ hasText: "project-QA" });
    assert.match(await group.innerText(), /1 task, 2 runs/);
    await group.getByRole("button", { name: "Show tasks for project-QA" }).focus();
    await page.keyboard.press("Enter");
    const task = group.getByRole("checkbox", { name: /QA-12/ });
    await task.focus();
    await page.keyboard.press("Space");
    assert.equal(await task.isChecked(), true);
    await list.getByRole("button", { name: "Let others go first" }).click();
    await list.getByText("Your message is ready in the message box. Nothing happens until you send it.").waitFor();
    assert.deepEqual(await page.evaluate(() => window.drafted), ["Give all project-QA tasks on this computer with a waiting heavy run low priority. Running heavy runs keep going. "]);
    await page.evaluate(async () => {
      const line = await window.queueStore.get(window.lineKey);
      await window.queueStore.set(window.lineKey, { ...line, runs: line.runs.map((run) => run.id === "d" ? { ...run, state: "running", admitted: Date.now() } : run) });
    });
    await group.getByText("1 task, 1 run").waitFor();
    assert.equal(await task.isChecked(), true);
    await task.focus();
    await page.evaluate(async () => {
      const line = await window.queueStore.get(window.lineKey);
      await window.queueStore.set(window.lineKey, { ...line, runs: line.runs.filter((run) => run.id !== "e") });
    });
    await group.waitFor({ state: "detached" });
    assert.equal(await list.getByRole("heading", { name: "Pick from waiting" }).evaluate((node) => document.activeElement === node), true);
    const web = list.locator(".hrq-pick-project").filter({ hasText: "project-WEB" });
    await web.getByRole("checkbox").check();
    assert.equal(await list.getByRole("button", { name: "Go first", exact: true }).isDisabled(), true);
    await web.getByRole("checkbox").uncheck();
    const ops = list.locator(".hrq-pick-project").filter({ hasText: "project-OPS" });
    await ops.getByRole("checkbox").check();
    assert.equal(await list.getByRole("button", { name: "Let others go first" }).isDisabled(), true);
    await ops.getByRole("checkbox").uncheck();
    const api = list.locator(".hrq-pick-project").filter({ hasText: "project-API" });
    await api.getByRole("checkbox").check();
    await list.getByRole("button", { name: "Go first", exact: true }).click();
    await page.waitForFunction(() => window.drafted.length === 2);
    assert.equal((await page.evaluate(() => window.drafted))[1], "Give all project-API tasks on this computer with a waiting heavy run urgent priority. Running heavy runs keep going. ");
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
  const page = await browser.newPage({ viewport: { width: 1200, height: 1100 }, offline: true });
  page.setDefaultTimeout(5000);
  await page.clock.install();
  await page.setContent('<main id="root"></main>');
  await page.evaluate(() => { window.initialStore = { "display.list": { groupAsk: true } }; });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.locator("#rail").getByRole("button", { name: "Show details" }).click();
  const list = page.locator("#list");
  await page.evaluate(async () => {
    const line = await window.queueStore.get(window.lineKey);
    window.readReply = { ...line, incomplete: true };
    await window.queueStore.set(window.lineKey, window.readReply);
  });
  await list.getByRole("button", { name: "Pick", exact: true }).click();
  const qa = list.locator(".hrq-pick-project").filter({ hasText: "project-QA" });
  await qa.getByRole("checkbox").check();
  await list.getByRole("button", { name: "Let others go first" }).click();
  await page.waitForFunction(() => window.drafted.length === 1);
  assert.equal((await page.evaluate(() => window.drafted))[0], "Give QA-12 low priority. Running heavy runs keep going. ");

  await page.evaluate(async () => {
    const line = await window.queueStore.get(window.lineKey);
    delete line.incomplete;
    window.readReply = line;
    await window.queueStore.set(window.lineKey, line);
    window.setBoard([
      { key: "APP-7", priority: 1 }, { key: "DOC-2", priority: 2 }, { key: "QA-12", priority: 1 },
      { key: "WEB-3", priority: 0 }, { key: "API-8", priority: 2 }, { key: "OPS-4", priority: 3 },
      { key: "QA-99", priority: 2, place: { name: "Laptop", where: "on Laptop" } },
    ]);
  });
  await list.getByRole("button", { name: "Let others go first" }).click();
  await page.waitForFunction(() => window.drafted.length === 2);
  assert.equal((await page.evaluate(() => window.drafted))[1], "Give all project-QA tasks on this computer with a waiting heavy run low priority. Running heavy runs keep going. ");

  await page.evaluate(() => { window.holdNextRead = true; });
  await list.getByRole("button", { name: "Let others go first" }).click();
  await list.getByText("Checking the waiting tasks…").waitFor();
  assert.equal(await list.getByRole("button", { name: "Cancel", exact: true }).isEnabled(), true);
  await list.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.evaluate(() => window.releaseRead());
  assert.equal(await page.evaluate(() => window.drafted.length), 2);
  await list.getByRole("button", { name: "Pick", exact: true }).click();
  await list.locator(".hrq-pick-project").filter({ hasText: "project-QA" }).getByRole("checkbox").check();
  for (const [index, name] of ["Go first", "Let others go first"].entries()) {
    const button = list.getByRole("button", { name, exact: true });
    await page.evaluate(() => { window.holdNextRead = true; });
    await button.focus();
    await page.keyboard.press("Enter");
    await list.getByText("Checking the waiting tasks…").waitFor();
    const reads = await page.evaluate(() => window.invoked.filter((item) => item === "read").length);
    assert.equal(await button.evaluate((node) => node.ownerDocument.activeElement === node), true, `${name} keeps focus while checking`);
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => window.invoked.filter((item) => item === "read").length), reads, `${name} does not start a second check`);
    await page.evaluate(async (index) => {
      const line = await window.queueStore.get(window.lineKey);
      const wait = line.runs.find((run) => run.taskId === "QA-12" && run.state === "waiting");
      await window.queueStore.set(window.lineKey, { ...line, runs: [...line.runs, { ...wait, id: `focus-${index}` }] });
    }, index);
    await page.clock.fastForward(60_001);
    await list.getByText("The waiting tasks changed or could not be checked. Review your selection and try again.").waitFor();
    assert.equal(await button.evaluate((node) => node.ownerDocument.activeElement === node), true, `${name} keeps focus after a failed check`);
    assert.equal(await page.evaluate(() => window.drafted.length), 2);
    await page.evaluate(() => window.releaseRead());
  }
  await page.close();
  console.log("Group ask: four views, scope, settings, selection, timeout and cancellation passed");
} finally { await browser.close(); }
