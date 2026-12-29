import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { LINE_KEY } from "../../line.ts";
import { LIGHT } from "./light-theme.mjs";
import { longQueue } from "./long-queue.mjs";

// HERQ-348: the two choices are opt-in per surface, add only their own line, and never take the task name or full
// details away. The window, host primitives and replies are disposable; the panel, card, sizing and controls are real.
const [pictures, baseline, video] = process.argv.slice(2);
if (pictures) await mkdir(pictures, { recursive: true });
const at = Date.parse("2026-01-15T12:30:00Z");
const command = "node --test tests/checkout-and-import/browser/checkout-with-a-long-name.test.mjs --test-reporter=spec";
const purpose = "Run the browser checks for returning shoppers and the new checkout form";
const texts = {
  a: { purpose: "Build the desktop app for review", command: "npm run build:desktop", folder: "…/packages/desktop" },
  b: { purpose: "Render", guessed: true, command: "magick guide.png guide.webp", folder: "…/docs" },
  c: { purpose: "Do not show ended text", command: "npm run ended" },
  d: { purpose, command, folder: "…/packages/checkout" },
  e: { purpose: "Tests", guessed: true, command: "node --test tests/checkout/delivery.test.mjs" },
  f: { command: "bash ./bin/check-checkout.sh" },
  g: { purpose: "Run the import smoke tests", command: "pytest tests/test_import.py" },
  h: { command: "sh ./checks.sh" },
};
const bundle = await build({
  absWorkingDir: baseline || import.meta.dirname, entryPoints: ["example.jsx"], bundle: true, write: false,
  jsx: "automatic", loader: { ".css": "text", ".woff2": "dataurl" },
  alias: { "@infinitary/ui": "./ui.jsx", react: "./node_modules/react" },
  define: { "process.env.NODE_ENV": '"production"' },
});
const browser = await chromium.launch();
const errors = [];
const row = (surface, id) => surface.locator(`button[data-block-key="run:${id}"]`).first();
const purposeBox = (scope) => scope.getByRole("checkbox", { name: /^Run purpose/ });
const commandBox = (scope) => scope.getByRole("checkbox", { name: /^Run command/ });
const popup = (scope) => scope.getByRole("dialog");
const railMenu = async (rail) => {
  await rail.getByRole("button", { name: "Choose how runs are shown" }).click();
  await rail.getByRole("tab", { name: "Rail", exact: true }).click();
  return rail.getByRole("group", { name: "Rail display settings" });
};
const listMenu = async (list) => {
  await list.getByRole("button", { name: "Customize", exact: true }).click();
  return list.getByRole("group", { name: "Full list display settings" });
};
async function draw({ view = "zen", display = {}, narrow = false, film = false, crowded = false, paired = false } = {}) {
  const page = await browser.newPage({ viewport: { width: narrow ? 720 : 1440, height: crowded ? 500 : 900 },
    offline: true, ...(film && video ? { recordVideo: { dir: video, size: { width: 1280, height: 800 } } } : {}) });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.setFixedTime(new Date(at));
  await page.setContent('<main id="root"></main>');
  const crowd = crowded ? longQueue(at) : null;
  const opts = { view: { view, where: "both" }, ...display, ...(crowd ? { [LINE_KEY]: { at, runs: crowd.runs } } : {}) };
  const samples = crowd ? Object.fromEntries(crowd.runs.map((run) => [run.id, {
    purpose: run.state === "running" ? "Build the desktop preview" : "Check the delivery form in Chromium",
    command: run.state === "running" ? "npm run build:desktop" : "node --test tests/checkout/delivery.test.mjs",
  }])) : texts;
  await page.evaluate(({ opts, samples, paired, at }) => {
    window.initialStore = opts;
    window.textReads = [];
    window.cutReads = [];
    window.readRunText = (input, line, settings = {}) => {
      window.textReads.push(input);
      const cut = [...document.querySelectorAll(`#${input.surface} [data-cut] button[data-block-key], #${input.surface} button[data-cut][data-block-key]`)]
        .map((row) => row.dataset.blockKey.slice(4));
      window.cutReads.push(...input.ids.filter((id) => cut.includes(id)));
      return line.runs.filter((run) => input.ids.includes(run.id) && samples[run.id]).map((run) => {
        const available = samples[run.id];
        return { id: run.id, taskId: run.taskId, joined: run.joined, state: run.state, text: {
          ...(input.once || settings.showCommand ? { command: available.command, folder: available.folder } : {}),
          ...(input.once || settings.showPurpose ? { purpose: available.purpose, guessed: available.guessed } : {}),
        } };
      });
    };
    if (paired) {
      window.pairedComputers = [{ computerId: "remote", label: "Paired builder", reading: { status: "unknown", reason: "out-of-reach" } }];
      window.readPaired = ({ computerId }) => ({ configured: true, counts: [], ...(computerId === "remote" ? { queue: {
        id: "remote", status: "live", remainingMs: 60000, receivedAt: at,
        runs: [{ id: "a", taskId: "APP-7", state: "waiting", joined: at - 450000, demand: { cpu: 2, memoryBytes: 2 ** 30 } }],
      } } : {}) });
    }
  }, { opts, samples, paired, at });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.addStyleTag({ content: `html #rail { width: 320px } html #list { width: ${narrow ? 300 : 920}px }` });
  if (narrow) await page.addStyleTag({ content: LIGHT });
  if (crowd) await page.evaluate((board) => window.setBoard(board), crowd.board);
  const rail = page.locator("#rail");
  await rail.locator("button[data-block-key]").first().waitFor();
  return { page, rail, list: page.locator("#list") };
}
async function capture(scope, name) {
  if (pictures) await scope.screenshot({ path: join(pictures, `${name}.png`), animations: "disabled" });
}
async function checkContains(scope, selector, expected) {
  await scope.locator(selector).filter({ hasText: expected }).waitFor();
}
const enabled = { "display.rail": { showCommand: true, showPurpose: true }, "display.list": { showCommand: true, showPurpose: true } };

try {
  if (!baseline) {
    const { page, rail, list } = await draw();
    const settings = await railMenu(rail);
    await commandBox(settings).waitFor();
    assert.equal(await purposeBox(settings).isChecked(), false);
    assert.equal(await commandBox(settings).isChecked(), false);
    await purposeBox(settings).press("Space");
    const purposeCost = settings.getByRole("group", { name: "Before you turn on run purpose" });
    await purposeCost.getByText(/session files/).waitFor();
    await capture(rail, "purpose-cost");
    await purposeCost.getByRole("button", { name: "Keep off" }).click();
    assert.equal(await purposeBox(settings).isChecked(), false);
    assert.equal(await purposeBox(settings).evaluate((box) => box === document.activeElement), true);
    assert.deepEqual(await page.evaluate(() => window.textReads), []);
    await purposeBox(settings).press("Space");
    await purposeCost.getByRole("button", { name: "Turn on" }).click();
    await page.waitForFunction(async () => (await window.queueStore.get("display.rail")).showPurpose);
    await page.keyboard.press("Escape");
    await checkContains(row(rail, "a"), ".hrq-run-lines", texts.a.purpose);
    assert.equal(await row(rail, "a").locator(".hrq-run-lines code").count(), 0);
    assert.equal(await row(rail, "c").locator(".hrq-run-lines").count(), 0);
    await rail.getByRole("button", { name: "Show details" }).click();
    const custom = await listMenu(list);
    assert.equal(await purposeBox(custom).isChecked(), false);
    await commandBox(custom).click();
    const commandCost = custom.getByRole("group", { name: "Before you turn on run command" });
    assert.equal(await commandCost.getByText(/session files/).count(), 0);
    await commandCost.getByRole("button", { name: "Turn on" }).click();
    await checkContains(row(list, "a"), ".hrq-run-lines code", texts.a.command);
    assert.equal(await row(list, "a").locator(".hrq-run-lines > span").count(), 0);
    await commandBox(custom).click();
    await row(list, "a").locator(".hrq-run-lines").waitFor({ state: "detached" });
    await list.getByRole("button", { name: "Done customizing", exact: true }).click();
    await row(list, "a").press("Enter");
    const details = popup(list);
    await details.getByRole("button", { name: "Read command and purpose" }).click();
    await capture(list, "one-run-cost");
    await details.getByRole("button", { name: "Show for this run" }).click();
    await checkContains(details, ".hrq-run-text-details pre", texts.a.command);
    await checkContains(details, ".hrq-run-text-details dd", texts.a.purpose);
    assert.equal(await row(list, "a").locator(".hrq-run-lines").count(), 0);
    assert.equal(await page.evaluate(async () => (await window.queueStore.get("display.list")).showCommand), false);
    assert.deepEqual((await page.evaluate(() => window.textReads)).filter((input) => input.once), [{ surface: "list", ids: ["a"], once: true }]);
    await page.keyboard.press("Escape");
    await details.waitFor({ state: "detached" });
    assert.equal(await row(list, "a").evaluate((button) => button === document.activeElement), true);
    await page.close();
    console.log("Both settings start off; confirmed purpose on the rail and command in the list independently; a single pinned read restores focus and writes no setting.");
  }

  for (const view of ["zen", "room", "tiles", "timeline"]) {
    const { page, rail, list } = await draw({ view, display: baseline ? {} : enabled, narrow: view === "room", film: view === "zen" });
    await rail.getByRole("button", { name: "Show details" }).click();
    await row(list, "d").waitFor();
    if (!baseline && (view === "zen" || view === "room")) {
      for (const surface of [rail, list]) {
        await checkContains(row(surface, "d"), ".hrq-run-lines code", command);
        assert.deepEqual(await row(surface, "d").locator(".hrq-run-lines > *").allTextContents(), [purpose, command]);
        assert.ok(await row(surface, "d").locator(".hrq-key").isVisible());
      }
      await list.getByRole("button", { name: "2 runs of QA-12" }).press("Enter");
      await checkContains(row(list, "e"), ".hrq-run-lines code", texts.e.command);
      await list.getByRole("button", { name: "2 runs of QA-12" }).press("Enter");
    } else if (!baseline) {
      assert.equal(await page.locator(".hrq-run-lines").count(), 0);
      assert.deepEqual(await page.evaluate(() => window.textReads), [], "graphical views do not prefetch text while no details are open");
    }
    await capture(rail, `rail-${view}`);
    await capture(list, `list-${view}`);
    await row(list, "d").press("Enter");
    const details = popup(list);
    await details.waitFor();
    if (!baseline) {
      await checkContains(details, ".hrq-run-text-details pre", command);
      assert.equal(await details.locator(".hrq-run-text-details pre").textContent(), command);
      assert.equal(await details.locator(".hrq-run-text-details dd").first().textContent(), purpose);
      assert.equal(await details.locator(".hrq-run-text-details dd").last().textContent(), texts.d.folder);
      const box = await details.boundingBox();
      const card = await list.boundingBox();
      assert.ok(box.x >= card.x && box.x + box.width <= card.x + card.width, "details stay inside the card, with a scrollable command");
    }
    await capture(list, `details-${view}`);
    await page.keyboard.press("Escape");
    await details.waitFor({ state: "detached" });
    assert.equal(await row(list, "d").evaluate((button) => button === document.activeElement), true);
    if (view === "zen") {
      const settings = await listMenu(list);
      if (!baseline) await purposeBox(settings).waitFor();
      await capture(list, "customize");
    }
    const recording = page.video();
    await page.close();
    if (recording) console.log(`Recording: ${await recording.path()}`);
    console.log(`${view}: task rows and keyboard-pinned details checked, including the ${view === "room" ? "300 px light" : "920 px dark"} full list.`);
  }

  if (!baseline) {
    const { page, rail } = await draw({ crowded: true, display: enabled });
    const hidden = rail.getByRole("button", { name: /Show \d+ more tasks/ });
    await hidden.waitFor();
    await rail.locator(".hrq-run-lines code").first().waitFor();
    const shortened = Number((await hidden.textContent()).match(/\d+/)[0]);
    assert.ok(shortened > 20);
    const shown = await rail.locator('.hrq-zen-waits .hrq-task-head button[data-block-key]:visible').count();
    assert.equal(shown + shortened, new Set(longQueue(at).runs.filter((run) => run.state === "waiting").map((run) => run.taskId)).size);
    assert.deepEqual(await page.evaluate(() => window.cutReads), [], "the closed rail fetches no cut waiting row");
    await page.close();

    const pair = await draw({ paired: true, display: enabled });
    await pair.rail.getByRole("button", { name: /Choose computer/ }).click();
    await pair.rail.getByRole("option", { name: /Paired builder/ }).click();
    await pair.rail.getByRole("button", { name: /^Choose computer: Paired builder/ }).waitFor();
    const remote = pair.rail.locator('button[data-block-key="run:a"][aria-label*="Waiting for"]');
    await remote.waitFor();
    assert.equal(await remote.locator(".hrq-run-lines").count(), 0);
    await remote.press("Enter");
    await popup(pair.rail).waitFor();
    assert.equal(await popup(pair.rail).getByRole("button", { name: /read command and purpose/i }).count(), 0);
    assert.equal(await popup(pair.rail).locator(".hrq-run-text-details").count(), 0);
    await pair.page.close();
    console.log("The short rail requests no cut row; a paired run with a matching home ID shows neither home text nor a read option.");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
