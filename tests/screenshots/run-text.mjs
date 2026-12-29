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
async function draw({ view = "zen", display = {}, narrow = false, film = false, crowded = false, paired = false, holdList = false, omitOnce = false, clipped = false } = {}) {
  const top = await browser.newPage({ viewport: { width: narrow ? 720 : 1440, height: crowded ? 500 : 900 },
    offline: true, ...(film && video ? { recordVideo: { dir: video, size: { width: 1280, height: 800 } } } : {}) });
  top.setDefaultTimeout(5000);
  top.on("pageerror", (error) => errors.push(error.message));
  await top.clock.setFixedTime(new Date(at));
  if (clipped) await top.setContent('<iframe title="Full-height panel" style="width: 1350px; height: 7500px; border: 0"></iframe>');
  const page = clipped ? await (await top.locator("iframe").elementHandle()).contentFrame() : top;
  await page.setContent('<main id="root"></main>');
  const crowd = crowded ? longQueue(at) : null;
  const opts = { view: { view, where: "both" }, ...display, ...(crowd ? { [LINE_KEY]: { at, runs: crowd.runs } } : {}) };
  const samples = crowd ? Object.fromEntries(crowd.runs.map((run) => [run.id, {
    purpose: run.state === "running" ? "Build the desktop preview" : "Check the delivery form in Chromium",
    command: run.state === "running" ? "npm run build:desktop" : "node --test tests/checkout/delivery.test.mjs",
  }])) : texts;
  await page.evaluate(({ opts, samples, paired, at, holdList, omitOnce, clipped }) => {
    window.initialStore = opts;
    window.textReads = [];
    window.cutReads = [];
    window.offscreenReads = [];
    window.readRunText = (input, line, settings = {}) => {
      window.textReads.push(input);
      const cut = [...document.querySelectorAll(`#${input.surface} [data-cut] button[data-block-key], #${input.surface} button[data-cut][data-block-key]`)]
        .map((row) => row.dataset.blockKey.slice(4));
      window.cutReads.push(...input.ids.filter((id) => cut.includes(id)));
      if (clipped && input.surface === "list") {
        const frameTop = window.frameElement.getBoundingClientRect().top;
        for (const row of document.querySelectorAll("#list button[data-run-text]")) {
          const id = row.dataset.blockKey.slice(4);
          const bounds = row.getBoundingClientRect();
          if (input.ids.includes(id) && (bounds.top + frameTop >= window.parent.innerHeight || bounds.bottom + frameTop <= 0)) {
            window.offscreenReads.push(id);
          }
        }
      }
      const answer = line.runs.filter((run) => input.ids.includes(run.id) && samples[run.id]).map((run) => {
        const available = samples[run.id];
        return { id: run.id, taskId: run.taskId, joined: run.joined, state: run.state, text: {
          ...((input.once ? input.command : settings.showCommand) ? { command: available.command, folder: available.folder } : {}),
          ...((input.once ? input.purpose : settings.showPurpose) ? { purpose: available.purpose, guessed: available.guessed } : {}),
        } };
      });
      if (input.surface === "list" && holdList) {
        holdList = false;
        return new Promise((resolve) => { window.releaseRunText = () => resolve(answer.map((row) => ({ ...row, text: {} }))); });
      }
      if (input.surface === "rail" && omitOnce && input.ids.includes("a")) {
        omitOnce = false;
        return answer.filter((run) => run.id !== "a");
      }
      return answer;
    };
    if (paired) {
      window.pairedComputers = [{ computerId: "remote", label: "Paired builder", reading: { status: "unknown", reason: "out-of-reach" } }];
      window.readPaired = ({ computerId }) => ({ configured: true, counts: [], ...(computerId === "remote" ? { queue: {
        id: "remote", status: "live", remainingMs: 60000, receivedAt: at,
        runs: [{ id: "a", taskId: "APP-7", state: "waiting", joined: at - 450000, demand: { cpu: 2, memoryBytes: 2 ** 30 } }],
      } } : {}) });
    }
  }, { opts, samples, paired, at, holdList, omitOnce, clipped });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.addStyleTag({ content: `html #rail { width: 320px } html #list { width: ${narrow ? 300 : 920}px }` });
  if (narrow) await page.addStyleTag({ content: LIGHT });
  if (crowd) await page.evaluate((board) => window.setBoard(board), crowd.board);
  const rail = page.locator("#rail");
  await rail.locator("button[data-block-key]").first().waitFor();
  return { top, page, rail, list: page.locator("#list") };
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
    // HERQ-349’s privacy decision: explain signed-in access from the home queue before every kind of opt-in.
    const sharingNotice = /details can appear on other devices signed in to Infinitary when you view your home queue there/i;
    const { page, rail, list } = await draw();
    const settings = await railMenu(rail);
    await commandBox(settings).waitFor();
    assert.equal(await purposeBox(settings).isChecked(), false);
    assert.equal(await commandBox(settings).isChecked(), false);
    await purposeBox(settings).press("Space");
    const purposeCost = settings.getByRole("group", { name: "Before you turn on run purpose" });
    await purposeCost.getByText(/session files/).waitFor();
    await capture(rail, "purpose-cost");
    await purposeCost.getByText(sharingNotice).waitFor();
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
    await capture(list, "command-cost");
    await commandCost.getByText(sharingNotice).waitFor();
    assert.equal(await commandBox(custom).isChecked(), false);
    assert.equal(await page.evaluate(() => window.textReads.some((input) => input.surface === "list")), false);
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
    await details.getByText(sharingNotice).waitFor();
    assert.equal(await page.evaluate(() => window.textReads.some((input) => input.once)), false);
    await details.getByRole("button", { name: "Show for this run" }).click();
    await checkContains(details, ".hrq-run-text-details pre", texts.a.command);
    await checkContains(details, ".hrq-run-text-details dd", texts.a.purpose);
    assert.equal(await row(list, "a").locator(".hrq-run-lines").count(), 0);
    assert.equal(await page.evaluate(async () => (await window.queueStore.get("display.list")).showCommand), false);
    assert.deepEqual((await page.evaluate(() => window.textReads)).filter((input) => input.once), [{ surface: "list", ids: ["a"], once: true, command: true, purpose: true }]);
    await page.keyboard.press("Escape");
    await details.waitFor({ state: "detached" });
    assert.equal(await row(list, "a").evaluate((button) => button === document.activeElement), true);
    await page.close();
    console.log("Both settings start off; the purpose, command and one-run prompts disclose signed-in access before confirmation; a single pinned read restores focus and writes no setting.");

    const partial = await draw({ display: { "display.list": { showCommand: true } } });
    await partial.rail.getByRole("button", { name: "Show details" }).click();
    const pinned = popup(partial.list);
    await row(partial.list, "f").press("Enter");
    await checkContains(pinned, ".hrq-run-text-details pre", texts.f.command);
    await pinned.getByRole("button", { name: "Read purpose" }).click();
    await pinned.getByText(/session files/).waitFor();
    await pinned.getByRole("button", { name: "Show for this run" }).click();
    await pinned.getByRole("status").filter({ hasText: "No extra details are available" }).waitFor();
    assert.equal(await pinned.getByRole("button", { name: "Hide extra details" }).count(), 0);
    await partial.page.keyboard.press("Escape");
    await pinned.waitFor({ state: "detached" });
    await row(partial.list, "d").press("Enter");
    await pinned.getByRole("button", { name: "Read purpose" }).click();
    await pinned.getByRole("button", { name: "Show for this run" }).click();
    await checkContains(pinned, ".hrq-run-text-details dd", purpose);
    await checkContains(pinned, ".hrq-run-text-details pre", command);
    assert.equal(await pinned.locator(".hrq-run-text-details").count(), 1);
    await partial.page.evaluate(async (key) => {
      const line = await window.queueStore.get(key);
      const runs = line.runs.map((run) => run.id === "d" ? { ...run, state: "running", admitted: Date.now() } : run);
      await window.queueStore.set(key, { ...line, runs });
    }, LINE_KEY);
    await pinned.getByLabel("Running").waitFor();
    await checkContains(pinned, ".hrq-run-text-details dd", purpose);
    await pinned.getByRole("button", { name: "Hide extra details" }).click();
    assert.equal(await pinned.getByText(purpose, { exact: true }).count(), 0);
    assert.deepEqual((await partial.page.evaluate(() => window.textReads)).filter((input) => input.once),
      ["f", "d"].map((id) => ({ surface: "list", ids: [id], once: true, command: false, purpose: true })));
    await partial.page.close();
    console.log("A partial read requests only the missing field, reports no extra text when absent and keeps revealed text with the run through admission.");

    const pending = await draw({ display: { "display.list": { showPurpose: true } }, holdList: true });
    await pending.rail.getByRole("button", { name: "Show details" }).click();
    await pending.page.waitForFunction(() => typeof window.releaseRunText === "function");
    await pending.list.getByRole("button", { name: "2 runs of QA-12" }).press("Enter");
    await row(pending.list, "e").waitFor();
    await pending.page.evaluate(() => window.releaseRunText());
    await checkContains(row(pending.list, "e"), ".hrq-run-lines > span", texts.e.purpose);
    await pending.page.close();
    const missed = await draw({ display: enabled, omitOnce: true });
    await checkContains(row(missed.rail, "a"), ".hrq-run-lines code", texts.a.command);
    assert.equal((await missed.page.evaluate(() => window.textReads)).filter((input) => input.surface === "rail" && input.ids.includes("a")).length, 2);
    await missed.page.close();
    console.log("Rows opened during a pending reply are read, and a run omitted from its first reading is retried.");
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
      const fullCommand = details.locator(".hrq-run-text-details pre");
      assert.equal(await fullCommand.textContent(), command);
      if (view === "room") assert.ok(await fullCommand.evaluate((box) => box.scrollWidth <= box.clientWidth), "the long command wraps on the narrow list");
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

    const clipped = await draw({ crowded: true, clipped: true, display: { "display.list": { showPurpose: true } } });
    await clipped.rail.getByRole("button", { name: "Show details" }).click();
    const first = clipped.list.locator("button[data-run-text]").first();
    await checkContains(first, ".hrq-run-lines > span", "Build the desktop preview");
    const last = clipped.list.locator(".hrq-task-head button[data-run-text]").last();
    const lastRun = await last.evaluate((row) => ({
      id: row.dataset.blockKey.slice(4),
      below: row.getBoundingClientRect().top + window.frameElement.getBoundingClientRect().top > window.parent.innerHeight,
    }));
    assert.ok(lastRun.below, "the last task row is inside the tall frame but below the host viewport");
    assert.ok(!(await clipped.page.evaluate((id) => window.textReads.some((input) => input.surface === "list" && input.ids.includes(id)), lastRun.id)),
      "the offscreen row is not read before scrolling the host");
    const offset = await last.evaluate((row) => row.getBoundingClientRect().top + window.frameElement.getBoundingClientRect().top);
    await clipped.top.evaluate((y) => window.scrollBy(0, y - window.innerHeight / 2), offset);
    await checkContains(last, ".hrq-run-lines > span", "Check the delivery form in Chromium");
    assert.ok(await clipped.page.evaluate((id) => window.textReads.some((input) => input.surface === "list" && input.ids.includes(id)), lastRun.id));
    assert.deepEqual(await clipped.page.evaluate(() => window.offscreenReads), [], "no batch reads rows clipped by the host");
    await clipped.top.close();
    console.log("The full-height frame reads only rows intersecting the host viewport, including rows newly visible after host scrolling.");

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
