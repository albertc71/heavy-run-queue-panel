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
const purposeGroup = (scope) => scope.getByRole("group", { name: /^(Rail|Full list) run purpose$/ });
const commandGroup = (scope) => scope.getByRole("group", { name: /^(Rail|Full list) run command$/ });
const pill = (group, label) => group.getByRole("button", { name: label, exact: true });
const isPressed = async (group, label) => (await pill(group, label).getAttribute("aria-pressed")) === "true";
const popup = (scope) => scope.getByRole("dialog");
const hoverTip = (scope) => scope.locator(".hrq-tip");
const railMenu = async (rail) => {
  await rail.getByRole("button", { name: "Choose how runs are shown" }).click();
  await rail.getByRole("tab", { name: "Rail", exact: true }).click();
  return rail.getByRole("group", { name: "Rail display settings" });
};
const listMenu = async (list) => {
  await list.getByRole("button", { name: "Customize", exact: true }).click();
  return list.getByRole("group", { name: "Full list display settings" });
};
async function fitsWithin(group) {
  return group.evaluate((el) => {
    const bounds = el.getBoundingClientRect();
    const buttons = [...el.querySelectorAll("button")];
    return el.scrollWidth <= el.clientWidth + 1 && buttons.every((btn) => {
      const r = btn.getBoundingClientRect();
      return r.right <= bounds.right + 1 && r.left >= bounds.left - 1 && r.height <= 32;
    });
  });
}
async function draw({ view = "zen", display = {}, narrow = false, film = false, crowded = false, paired = false, finished = false, holdList = false, holdBatchOnce = false, holdHoverOnce = false, omitOnce = false, omitListHoverOnce = false, clipped = false } = {}) {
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
  await page.evaluate(({ opts, samples, paired, finished, at, holdList, holdBatchOnce, holdHoverOnce, omitOnce, omitListHoverOnce, clipped }) => {
    window.initialStore = opts;
    if (finished) window.finishedRuns = "all";
    window.textReads = [];
    window.cutReads = [];
    window.offscreenReads = [];
    const parseMode = (v) => v === true ? "rows" : (v === "off" || v === "hover" || v === "rows" ? v : "off");
    window.readRunText = (input, line, settings = {}) => {
      window.textReads.push(input);
      if (!input.once) {
        if (input.scope === "hover" && input.ids.length !== 1) return [];
        if (input.scope !== undefined && input.scope !== "rows" && input.scope !== "hover") return [];
      }
      const scope = input.scope === "hover" && input.ids.length === 1 ? "hover" : "rows";
      const cmdMode = parseMode(settings.showCommand);
      const purpMode = parseMode(settings.showPurpose);
      const allowCmd = input.once ? !!input.command : (cmdMode === "rows" || (scope === "hover" && cmdMode === "hover"));
      const allowPurp = input.once ? !!input.purpose : (purpMode === "rows" || (scope === "hover" && purpMode === "hover"));
      if (!allowCmd && !allowPurp) return [];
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
          ...(allowCmd ? { command: available.command, folder: available.folder } : {}),
          ...(allowPurp ? { purpose: available.purpose, guessed: available.guessed } : {}),
        } };
      });
      if (input.surface === "list" && holdList) {
        holdList = false;
        return new Promise((resolve) => { window.releaseRunText = () => resolve(answer.map((row) => ({ ...row, text: {} }))); });
      }
      if (input.surface === "list" && holdBatchOnce && scope === "rows") {
        holdBatchOnce = false;
        return new Promise((resolve) => { window.releaseBatch = () => resolve(answer); });
      }
      if (input.surface === "list" && holdHoverOnce && scope === "hover") {
        holdHoverOnce = false;
        return new Promise((resolve) => { window.releaseHover = () => resolve(answer); });
      }
      if (input.surface === "rail" && omitOnce && input.ids.includes("a")) {
        omitOnce = false;
        return answer.filter((run) => run.id !== "a");
      }
      if (input.surface === "list" && omitListHoverOnce && scope === "hover" && input.ids.includes("d")) {
        omitListHoverOnce = false;
        return [];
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
  }, { opts, samples, paired, finished, at, holdList, holdBatchOnce, holdHoverOnce, omitOnce, omitListHoverOnce, clipped });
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
const enabled = { "display.rail": { showCommand: "rows", showPurpose: "rows" }, "display.list": { showCommand: "rows", showPurpose: "rows" } };

try {
  if (!baseline) {
    // HERQ-349 / HERQ-371: every widening explains signed-in access before reading; step-downs apply immediately.
    const sharingNotice = /details can appear on other devices signed in to Infinitary when you view your home queue there/i;
    const { page, rail, list } = await draw();
    const settings = await railMenu(rail);
    await commandGroup(settings).waitFor();
    assert.equal(await isPressed(purposeGroup(settings), "Off"), true);
    assert.equal(await isPressed(commandGroup(settings), "Off"), true);
    assert.equal(await fitsWithin(purposeGroup(settings)), true, "rail run purpose pills fit on one line inside 268 px");
    assert.equal(await fitsWithin(commandGroup(settings)), true, "rail run command pills fit on one line inside 268 px");
    await capture(rail, "rail-menu-off");

    // Off -> On hover confirmation for Run purpose.
    await pill(purposeGroup(settings), "On hover").press("Enter");
    const purposeHoverCost = settings.getByRole("group", { name: "Before you turn on run purpose on hover" });
    await purposeHoverCost.getByText(/only of the run you point at, focus, or pin/i).waitFor();
    await purposeHoverCost.getByText(/session files/).waitFor();
    await purposeHoverCost.getByText(sharingNotice).waitFor();
    await capture(rail, "purpose-hover-cost");
    await purposeHoverCost.getByRole("button", { name: "Keep off" }).click();
    assert.equal(await isPressed(purposeGroup(settings), "Off"), true);
    assert.equal(await pill(purposeGroup(settings), "Off").evaluate((btn) => btn === document.activeElement), true);
    assert.deepEqual(await page.evaluate(() => window.textReads), []);

    // Switching pending widening options replaces the open notice without leaving two notices open.
    await pill(purposeGroup(settings), "On hover").press("Enter");
    await purposeHoverCost.waitFor();
    await pill(purposeGroup(settings), "Rows and hover").press("Enter");
    await settings.getByRole("group", { name: "Before you turn on run purpose" }).getByText(/runs shown on this Linux computer/i).waitFor();
    assert.equal(await settings.locator(".hrq-cost-ask").count(), 1, "switching modes replaces the notice in place");
    await pill(commandGroup(settings), "On hover").press("Enter");
    const cmdNotice = settings.getByRole("group", { name: "Before you turn on run command on hover" });
    await cmdNotice.waitFor();
    assert.equal(await cmdNotice.getByText(/session files/).count(), 0);
    assert.equal(await settings.locator(".hrq-cost-ask").count(), 1, "opening the other field replaces the first notice");
    await cmdNotice.getByRole("button", { name: "Keep off" }).click();

    await pill(purposeGroup(settings), "On hover").press("Enter");
    await purposeHoverCost.getByRole("button", { name: "Turn on" }).click();
    await page.waitForFunction(async () => (await window.queueStore.get("display.rail")).showPurpose === "hover");

    // On hover -> Rows and hover confirmation for Run purpose.
    await pill(purposeGroup(settings), "Rows and hover").press("Enter");
    const purposeRowsCost = settings.getByRole("group", { name: "Before you show run purpose on rows" });
    await purposeRowsCost.getByText(/runs shown on this Linux computer/i).waitFor();
    await purposeRowsCost.getByText(/session files/).waitFor();
    await purposeRowsCost.getByText(sharingNotice).waitFor();
    await capture(rail, "purpose-rows-cost");
    await purposeRowsCost.getByRole("button", { name: "Keep on hover" }).click();
    assert.equal(await isPressed(purposeGroup(settings), "On hover"), true);
    assert.equal(await pill(purposeGroup(settings), "On hover").evaluate((btn) => btn === document.activeElement), true);

    await page.keyboard.press("Escape");
    assert.equal(await rail.locator(".hrq-run-lines").count(), 0, "On hover adds no inline lines");
    assert.deepEqual(await page.evaluate(() => window.textReads), [], "On hover sends no prefetch batch");

    // 150 ms hover sweep debounce: sweeping a -> b -> d within 150 ms sends only d after settling.
    await row(rail, "a").hover();
    await page.waitForTimeout(40);
    await row(rail, "b").hover();
    await page.waitForTimeout(40);
    await row(rail, "d").hover();
    assert.deepEqual(await page.evaluate(() => window.textReads), [], "sweep cancels intermediate timers before 150 ms");
    await checkContains(hoverTip(rail), ".hrq-run-text-details dd", purpose);
    assert.deepEqual(await page.evaluate(() => window.textReads), [{ surface: "rail", ids: ["d"], scope: "hover" }]);
    await capture(rail, "rail-hover-only");

    // Clicking pins immediately (0 ms) without waiting 150 ms.
    const beforePin = await page.evaluate(() => window.textReads.length);
    await row(rail, "a").click();
    await page.waitForTimeout(20);
    const pinReads = await page.evaluate((start) => window.textReads.slice(start), beforePin);
    assert.deepEqual(pinReads, [{ surface: "rail", ids: ["a"], scope: "hover" }], "pinned click reads immediately");
    await checkContains(popup(rail), ".hrq-run-text-details dd", texts.a.purpose);
    assert.equal(await row(rail, "a").locator(".hrq-run-lines").count(), 0);
    await page.keyboard.press("Escape");

    // Widening On hover -> Rows and hover adds inline lines; stepping down to On hover and Off applies immediately.
    const railSettings2 = await railMenu(rail);
    await pill(purposeGroup(railSettings2), "Rows and hover").click();
    await railSettings2.getByRole("group", { name: "Before you show run purpose on rows" }).getByRole("button", { name: "Show on rows" }).click();
    await page.waitForFunction(async () => (await window.queueStore.get("display.rail")).showPurpose === "rows");
    await page.keyboard.press("Escape");
    await checkContains(row(rail, "a"), ".hrq-run-lines", texts.a.purpose);
    assert.equal(await row(rail, "a").locator(".hrq-run-lines code").count(), 0);
    assert.equal(await row(rail, "c").locator(".hrq-run-lines").count(), 0);

    const railSettings3 = await railMenu(rail);
    await pill(purposeGroup(railSettings3), "On hover").click();
    assert.equal(await isPressed(purposeGroup(railSettings3), "On hover"), true, "step-down needs no confirmation");
    await row(rail, "a").locator(".hrq-run-lines").waitFor({ state: "detached" });
    await page.keyboard.press("Escape");
    // Stepping down Rows and hover -> On hover clears prefetched batch cache for non-hovered rows (b re-reads on hover).
    const readsBeforeHoverB = await page.evaluate(() => window.textReads.length);
    await row(rail, "b").hover();
    await checkContains(hoverTip(rail), ".hrq-run-text-details dd", texts.b.purpose);
    assert.deepEqual(await page.evaluate((start) => window.textReads.slice(start), readsBeforeHoverB),
      [{ surface: "rail", ids: ["b"], scope: "hover" }], "stepping down to On hover clears batch cache before re-reading");
    assert.equal(await row(rail, "b").locator(".hrq-run-lines").count(), 0);
    await page.mouse.move(0, 0);

    const railSettings4 = await railMenu(rail);
    await pill(purposeGroup(railSettings4), "Off").click();
    assert.equal(await isPressed(purposeGroup(railSettings4), "Off"), true);
    await page.keyboard.press("Escape");
    // Stepping down to Off clears cached hover details immediately without further reads.
    const readsAfterOff = await page.evaluate(() => window.textReads.length);
    await row(rail, "d").hover();
    await page.waitForTimeout(200);
    assert.equal(await hoverTip(rail).locator(".hrq-run-text-details").count(), 0, "step-down to Off clears cached hover details");
    assert.equal(await page.evaluate(() => window.textReads.length), readsAfterOff, "Off sends no hover reads");
    await page.mouse.move(0, 0);

    // Full list Run command: cancel On hover notice with Keep off, confirm Rows and hover directly, step down to Off, then test pinned one-run read.
    await rail.getByRole("button", { name: "Show details" }).click();
    const custom = await listMenu(list);
    assert.equal(await isPressed(purposeGroup(custom), "Off"), true);
    assert.equal(await isPressed(commandGroup(custom), "Off"), true);
    await pill(commandGroup(custom), "On hover").click();
    const cmdHoverCost = custom.getByRole("group", { name: "Before you turn on run command on hover" });
    assert.equal(await cmdHoverCost.getByText(/session files/).count(), 0);
    await cmdHoverCost.getByText(sharingNotice).waitFor();
    await capture(list, "command-hover-cost");
    await cmdHoverCost.getByRole("button", { name: "Keep off" }).click();
    await pill(commandGroup(custom), "Rows and hover").click();
    const commandCost = custom.getByRole("group", { name: "Before you turn on run command" });
    assert.equal(await commandCost.getByText(/session files/).count(), 0);
    await capture(list, "command-cost");
    await commandCost.getByText(sharingNotice).waitFor();
    assert.equal(await isPressed(commandGroup(custom), "Off"), true);
    assert.equal(await page.evaluate(() => window.textReads.some((input) => input.surface === "list")), false);
    await commandCost.getByRole("button", { name: "Turn on" }).click();
    await checkContains(row(list, "a"), ".hrq-run-lines code", texts.a.command);
    assert.equal(await row(list, "a").locator(".hrq-run-lines > span").count(), 0);
    await pill(commandGroup(custom), "Off").click();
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
    assert.equal(await page.evaluate(async () => (await window.queueStore.get("display.list")).showCommand), "off");
    assert.deepEqual((await page.evaluate(() => window.textReads)).filter((input) => input.once), [{ surface: "list", ids: ["a"], once: true, command: true, purpose: true }]);
    await page.keyboard.press("Escape");
    await details.waitFor({ state: "detached" });
    assert.equal(await row(list, "a").evaluate((button) => button === document.activeElement), true);
    await page.close();
    console.log("Off/On hover/Rows and hover start Off; widening prompts disclose signed-in access; 150 ms hover debounce and 0 ms pin read work; step-downs clear immediately; pinned one-run read restores focus.");

    // Mixed mode: command on rows, purpose on hover.
    const mixed = await draw({ display: { "display.list": { showCommand: "rows", showPurpose: "hover" } } });
    await mixed.rail.getByRole("button", { name: "Show details" }).click();
    await checkContains(row(mixed.list, "d"), ".hrq-run-lines code", command);
    assert.equal(await row(mixed.list, "d").locator(".hrq-run-lines > span").count(), 0, "hover-only purpose never leaks onto inline rows");
    const rowBatch = await mixed.page.evaluate(() => window.textReads.filter((input) => input.surface === "list"));
    assert.ok(rowBatch.length > 0 && rowBatch.every((input) => input.scope === "rows"), "inline batch uses scope rows");
    await row(mixed.list, "d").press("Enter");
    const mixedTip = popup(mixed.list);
    await checkContains(mixedTip, ".hrq-run-text-details pre", command);
    await checkContains(mixedTip, ".hrq-run-text-details dd", purpose);
    assert.equal(await row(mixed.list, "d").locator(".hrq-run-lines > span").count(), 0, "hover fetch still never leaks purpose onto inline row");
    assert.equal(await mixedTip.getByRole("button", { name: /Read (command|purpose)/ }).count(), 0);
    await capture(mixed.list, "list-mixed");
    await mixed.page.close();
    console.log("Mixed mode (command rows, purpose hover) keeps purpose off inline rows and shows both in details.");

    const partial = await draw({ display: { "display.list": { showCommand: "rows", showPurpose: "off" } } });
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

    const pending = await draw({ display: { "display.list": { showPurpose: "rows" } }, holdList: true });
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

    // On hover on Full list (Zen) and Room map (300 px light, both Rail and Full list).
    const roomHover = await draw({ view: "room", narrow: true, display: { "display.rail": { showCommand: "hover", showPurpose: "hover" }, "display.list": { showCommand: "hover", showPurpose: "hover" } } });
    await roomHover.rail.getByRole("button", { name: "Show details" }).click();
    await row(roomHover.list, "d").waitFor();
    assert.equal(await roomHover.page.locator(".hrq-run-lines").count(), 0, "On hover adds no inline lines in Room map");
    assert.deepEqual(await roomHover.page.evaluate(() => window.textReads), [], "On hover prefetches nothing in Room map");
    await row(roomHover.list, "d").hover();
    await checkContains(hoverTip(roomHover.list), ".hrq-run-text-details pre", command);
    await checkContains(hoverTip(roomHover.list), ".hrq-run-text-details dd", purpose);
    assert.deepEqual(await roomHover.page.evaluate(() => window.textReads), [{ surface: "list", ids: ["d"], scope: "hover" }]);
    await capture(roomHover.list, "list-room-hover");
    await roomHover.page.mouse.move(0, 0);
    await row(roomHover.rail, "a").press("Enter");
    await checkContains(popup(roomHover.rail), ".hrq-run-text-details pre", texts.a.command);
    assert.equal(await roomHover.page.locator(".hrq-run-lines").count(), 0);
    await roomHover.page.close();

    // In-flight step-down: stepping down while a rows batch or hover request is pending discards the late reply.
    const inflightBatch = await draw({ display: { "display.list": { showPurpose: "rows" } }, holdBatchOnce: true });
    await inflightBatch.rail.getByRole("button", { name: "Show details" }).click();
    await inflightBatch.page.waitForFunction(() => typeof window.releaseBatch === "function");
    const batchCustom = await listMenu(inflightBatch.list);
    await pill(purposeGroup(batchCustom), "Off").click();
    await inflightBatch.page.evaluate(() => window.releaseBatch());
    await inflightBatch.page.waitForTimeout(50);
    assert.equal(await inflightBatch.list.locator(".hrq-run-lines").count(), 0, "late rows batch reply after step-down adds no inline lines");
    await row(inflightBatch.list, "d").hover();
    await inflightBatch.page.waitForTimeout(200);
    assert.equal(await hoverTip(inflightBatch.list).locator(".hrq-run-text-details").count(), 0, "late rows batch reply does not populate hover cache");
    await inflightBatch.page.close();

    const inflightHover = await draw({ display: { "display.list": { showCommand: "hover" } }, holdHoverOnce: true });
    await inflightHover.rail.getByRole("button", { name: "Show details" }).click();
    await row(inflightHover.list, "d").press("Enter");
    await inflightHover.page.waitForFunction(() => typeof window.releaseHover === "function");
    // Step down through the shared store so the pinned popover stays open during the late reply.
    await inflightHover.page.evaluate(() => window.queueStore.set("display.list", { showCommand: "off" }));
    await inflightHover.page.evaluate(() => window.releaseHover());
    await inflightHover.page.waitForTimeout(50);
    await popup(inflightHover.list).waitFor();
    assert.equal(await popup(inflightHover.list).locator(".hrq-run-text-details").count(), 0, "late hover reply after step-down shows no details");
    await inflightHover.page.close();

    // Leaving before the 500 ms hover retry must not poison later hovers or pins (hover-missed-poisoning regression).
    const retryHover = await draw({ display: { "display.list": { showCommand: "hover" } }, omitListHoverOnce: true });
    await retryHover.rail.getByRole("button", { name: "Show details" }).click();
    await row(retryHover.list, "d").hover();
    await retryHover.page.waitForFunction(() => window.textReads.some((input) => input.surface === "list" && input.scope === "hover" && input.ids.includes("d")));
    await retryHover.page.waitForTimeout(20);
    await retryHover.page.mouse.move(0, 0);
    await retryHover.page.waitForTimeout(40);
    await row(retryHover.list, "d").hover();
    await checkContains(hoverTip(retryHover.list), ".hrq-run-text-details pre", command);
    await retryHover.page.close();

    // Hover completing after switching Tiles -> Zen must not wipe inline rows (hover-stale-commit-view-switch regression).
    const viewSwitch = await draw({ view: "tiles", display: { "display.list": { showCommand: "rows", showPurpose: "hover" } }, holdHoverOnce: true });
    await viewSwitch.rail.getByRole("button", { name: "Show details" }).click();
    await row(viewSwitch.list, "d").press("Enter");
    await viewSwitch.page.waitForFunction(() => typeof window.releaseHover === "function");
    // Switch the shared view setting so d stays pinned with its hover request in flight across Tiles -> Zen.
    await viewSwitch.page.evaluate(() => window.queueStore.set("view", { view: "zen", where: "both" }));
    await checkContains(row(viewSwitch.list, "d"), ".hrq-run-lines code", command);
    await viewSwitch.page.evaluate(() => window.releaseHover());
    await viewSwitch.page.waitForTimeout(50);
    await checkContains(row(viewSwitch.list, "d"), ".hrq-run-lines code", command);
    assert.equal(await row(viewSwitch.list, "d").locator(".hrq-run-lines > span").count(), 0);
    await viewSwitch.page.close();
    console.log("Rows opened during a pending reply are read; omitted runs retry; leaving before a hover retry does not poison later reads; in-flight step-downs and Tiles->Zen switches keep rows intact; Room map On hover stays compact.");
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
      await row(list, "a").hover();
      assert.deepEqual(await page.evaluate(() => window.textReads), [], `${view}: unpinned hover waits 150 ms`);
      await checkContains(hoverTip(list), ".hrq-run-text-details pre", texts.a.command);
      await checkContains(hoverTip(list), ".hrq-run-text-details dd", texts.a.purpose);
      assert.deepEqual(await page.evaluate(() => window.textReads), [{ surface: "list", ids: ["a"], scope: "hover" }], `${view}: unpinned hover fetches only hovered run`);
      await page.mouse.move(0, 0);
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
      if (view === "tiles" || view === "timeline") {
        assert.deepEqual(await page.evaluate(() => window.textReads), [
          { surface: "list", ids: ["a"], scope: "hover" },
          { surface: "list", ids: ["d"], scope: "hover" },
        ], "graphical view fetches only hovered and pinned runs");
      }
    }
    await capture(list, `details-${view}`);
    await page.keyboard.press("Escape");
    await details.waitFor({ state: "detached" });
    assert.equal(await row(list, "d").evaluate((button) => button === document.activeElement), true);
    if (view === "zen" || view === "room") {
      const settings = await listMenu(list);
      if (!baseline) {
        await purposeGroup(settings).waitFor();
        assert.equal(await fitsWithin(purposeGroup(settings)), true, `${view} list run purpose pills fit`);
        assert.equal(await fitsWithin(commandGroup(settings)), true, `${view} list run command pills fit`);
      }
      await capture(list, view === "room" ? "customize-narrow-light" : "customize");
    }
    const recording = page.video();
    await page.close();
    if (recording) console.log(`Recording: ${await recording.path()}`);
    console.log(`${view}: task rows and keyboard-pinned details checked, including the ${view === "room" ? "300 px light" : "920 px dark"} full list.`);
  }

  if (!baseline) {
    const waitCount = async (rail) => rail.locator('.hrq-zen-waits .hrq-task-head button[data-block-key]:visible').count();
    const offRail = await draw({ crowded: true, display: {} });
    const offCount = await waitCount(offRail.rail);
    await offRail.page.close();

    const hoverRail = await draw({ crowded: true, display: { "display.rail": { showCommand: "hover", showPurpose: "hover" } } });
    const hoverCount = await waitCount(hoverRail.rail);
    assert.equal(hoverCount, offCount, "On hover preserves the rail waiting-task fit count");
    assert.deepEqual(await hoverRail.page.evaluate(() => window.textReads), []);
    await hoverRail.page.close();

    const { page, rail } = await draw({ crowded: true, display: enabled });
    const hidden = rail.getByRole("button", { name: /Show \d+ more tasks/ });
    await hidden.waitFor();
    await rail.locator(".hrq-run-lines code").first().waitFor();
    const shortened = Number((await hidden.textContent()).match(/\d+/)[0]);
    assert.ok(shortened > 20);
    const shown = await waitCount(rail);
    assert.ok(shown < hoverCount, "Rows and hover fits fewer waiting tasks than On hover");
    assert.equal(shown + shortened, new Set(longQueue(at).runs.filter((run) => run.state === "waiting").map((run) => run.taskId)).size);
    assert.deepEqual(await page.evaluate(() => window.cutReads), [], "the closed rail fetches no cut waiting row");
    await page.close();

    const clipped = await draw({ crowded: true, clipped: true, display: { "display.list": { showPurpose: "rows" } } });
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

    const finishedPage = await draw({ finished: true, display: { "display.list": { showFinished: true, showCommand: "rows", showPurpose: "rows" } } });
    await finishedPage.rail.getByRole("button", { name: "Show details" }).click();
    const doneRow = finishedPage.list.locator('button[data-block-key^="done:"]').first();
    await doneRow.waitFor();
    assert.equal(await doneRow.locator(".hrq-run-lines").count(), 0, "finished rows show no inline lines");
    await doneRow.press("Enter");
    await popup(finishedPage.list).waitFor();
    assert.equal(await popup(finishedPage.list).locator(".hrq-run-text-details").count(), 0, "finished details show no run text");
    assert.equal(await popup(finishedPage.list).getByRole("button", { name: /Read (command|purpose)/i }).count(), 0, "finished details show no read button");
    assert.equal(await finishedPage.page.evaluate(() => window.textReads.some((input) => input.ids.some((id) => /^f\d+$/.test(id)))), false, "finished runs are never requested");
    await finishedPage.page.close();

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
    console.log(`The short rail keeps ${hoverCount} waiting tasks in On hover (same as Off) vs ${shown} in Rows and hover, requests no cut row, and excludes finished and paired queues.`);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
