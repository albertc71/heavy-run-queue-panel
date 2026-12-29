import assert from "node:assert/strict";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { LINE_KEY } from "../../line.ts";

// Asked for (HERQ-90): a pinned run keeps keyboard focus on Open task when that run starts, on the rail and in the full
// list. A run that starts keeps its ID, so the button must stay the same element, and a started run offers no request.
const bundle = await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ["example.jsx"],
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: { ".css": "text", ".woff2": "dataurl" },
  alias: { "@infinitary/ui": "./ui.jsx", react: "./node_modules/react" },
  define: { "process.env.NODE_ENV": '"production"' },
});

const browser = await chromium.launch();
try {
  const errors = [];
  for (const [id, withFinished] of [["rail", false], ["list", false], ["rail", true], ["list", true]]) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 1200 }, locale: "en-US", timezoneId: "UTC", offline: true });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date("2025-01-01T17:15:00Z"));
    await page.setContent('<main id="root"></main>');
    // With Finished runs on, its rows come after the waiting rows but the pinned details still come first in Tab order.
    if (withFinished) await page.evaluate(() => { window.finishedRuns = "all"; });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(() => window.queueStore.set("view", { view: "room", where: "both" }));
    // Exercise Room map on both surfaces, with the full list opened from the rail.
    await page.locator("#rail").getByRole("button", { name: "Show details" }).click();
    if (withFinished) {
      await page.evaluate(async () => {
        for (const surface of ["rail", "list"]) await window.queueStore.set(`display.${surface}`, { showFinished: true });
      });
      await page.locator(`#${id} .hrq-fin`).waitFor();
    }
    const frame = page.locator(`#${id}`);
    const dialog = frame.getByRole("dialog");
    const active = () => page.evaluate(() => {
      const element = document.activeElement;
      return { tag: element.tagName, text: element.textContent, marked: element.dataset.marker === "kept" };
    });

    // OPS-4 is the last waiting row, so Tab from it reaches the details that open after it.
    await frame.getByRole("region", { name: "Waiting requests" }).getByRole("button").last().focus();
    await page.keyboard.press("Enter");
    await dialog.getByRole("button", { name: "Move to front: OPS-4" }).waitFor();
    await page.keyboard.press("Tab");
    assert.deepEqual(await active(), { tag: "BUTTON", text: "Open task", marked: false }, `${id}${withFinished ? " with finished runs" : ""}: Tab reaches Open task`);
    await page.evaluate(() => { document.activeElement.dataset.marker = "kept"; });

    // Run h starts with the same ID, as when the queue admits it.
    await page.evaluate(async (key) => {
      const line = await window.queueStore.get(key);
      const runs = line.runs.map((run) => run.id === "h" ? { ...run, state: "running", admitted: Date.now() } : run);
      await window.queueStore.set(key, { ...line, runs });
    }, LINE_KEY);
    await dialog.getByLabel("Running").waitFor();
    assert.equal(await dialog.getByRole("button", { name: /^(Move to front|Raise to #|Make urgent|Already urgent|Skip wait|Hide skip)/ }).count(), 0, `${id}: a started run offers no request`);
    assert.deepEqual(await active(), { tag: "BUTTON", text: "Open task", marked: true }, `${id}: focus stays on the same Open task button`);

    await page.keyboard.press("Enter");
    assert.deepEqual(await page.evaluate(() => window.opened), ["OPS-4"], `${id}: Enter opens the task`);
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
