import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { LINE_KEY } from "../../line.ts";
import { LIGHT } from "./light-theme.mjs";

// HERQ-373 (Option B): popup-only Move to front with default-front raise ask, honest landing rank, exact signature
// binding, fresh read/board verification, 60 s timeout, zero row icons, and untouched running/finished/paired runs.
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

const outDir = process.argv[2];
if (outDir) await mkdir(outDir, { recursive: true });

const BASE_TIME = new Date("2025-01-01T17:15:00Z");
const GB = 2 ** 30;
const DRAFT_READY = "Your message is ready in the message box. Nothing happens until you send it.";
const CHANGED = "This task's runs changed. Open it again to check.";
const NO_ACTION = /^(Move to front|Raise to #|Make urgent|Already urgent|Skip wait|Hide skip)/;

async function openPage(browser, { clockInstall = false, board = null, linePatch = null, width = 1200, light = false, view = "room" } = {}) {
  const page = await browser.newPage({
    viewport: { width, height: 1200 },
    deviceScaleFactor: outDir ? 2 : 1,
    locale: "en-US",
    timezoneId: "UTC",
    offline: true,
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  if (clockInstall) {
    await page.clock.install({ time: BASE_TIME });
  } else {
    await page.clock.setFixedTime(BASE_TIME);
  }
  await page.setContent('<main id="root"></main>');
  await page.evaluate((saved) => { window.initialStore = saved; }, { view: { view, where: "both" } });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  if (light) await page.addStyleTag({ content: LIGHT });
  await page.locator("#rail").getByRole("button", { name: "Show details" }).click();
  if (board) await page.evaluate((next) => window.setBoard(next), board);
  if (linePatch) {
    await page.evaluate(async ([key, patch]) => {
      const current = await window.queueStore.get(key);
      const next = { ...current, ...patch };
      window.readReply = next;
      await window.queueStore.set(key, next);
    }, [LINE_KEY, linePatch]);
  }
  await page.locator("#list button[data-block-key]").first().waitFor();
  return { page, errors };
}

const NO_URGENT_BOARD = [
  { key: "APP-7", title: "Build the desktop app", shortTitle: "Desktop build", priority: 1 },
  { key: "DOC-2", title: "Render the guide preview", shortTitle: "Guide preview", priority: 2 },
  { key: "WEB-3", title: "Check the new checkout page", shortTitle: "Checkout", priority: 1 },
  { key: "QA-12", title: "Run the browser tests", shortTitle: "Browser tests", priority: 2 },
  { key: "API-8", title: "Check the import service", shortTitle: "Imports", priority: 2 },
  { key: "OPS-4", title: "Package the sample project", shortTitle: "Packaging", priority: 3 },
];

const TWO_URGENT_BOARD = [
  { key: "APP-7", title: "Build the desktop app", shortTitle: "Desktop build", priority: 1 },
  { key: "DOC-2", title: "Render the guide preview", shortTitle: "Guide preview", priority: 2 },
  { key: "WEB-3", title: "Check the new checkout page", shortTitle: "Checkout", priority: 0 },
  { key: "QA-12", title: "Run the browser tests", shortTitle: "Browser tests", priority: 0 },
  { key: "API-8", title: "Check the import service", shortTitle: "Imports", priority: 2 },
  { key: "OPS-4", title: "Package the sample project", shortTitle: "Packaging", priority: 3 },
];

const waitingOf = (frame, view, id) =>
  view === "room" || (view === "zen" && id === "list")
    ? frame.getByRole("region", { name: "Waiting requests" })
    : view === "zen"
      ? frame.locator(".hrq-zen-waits")
      : view === "tiles"
        ? frame.locator(".hrq-tiles").last()
        : frame.locator(".hrq-tl-waits");

async function checkNoOverflow(container, label) {
  const overflow = await container.evaluate((el) => el.scrollWidth - el.clientWidth);
  assert.ok(overflow <= 1, `${label}: horizontal overflow ${overflow}px`);
  const dialog = container.locator(".hrq-tip.pin");
  const clipped = await dialog.evaluate((el) => {
    const outer = el.getBoundingClientRect();
    return [...el.querySelectorAll("button, .hrq-rank-note")].some((child) => {
      const box = child.getBoundingClientRect();
      return box.right > outer.right + 1 || box.left < outer.left - 1;
    });
  });
  assert.equal(clipped, false, `${label}: button or rank note clips outside popup`);
}

const browser = await chromium.launch();
try {
  const allErrors = [];

  // 1. No urgent task yet: all 4 views on rail and full list show Move to front, draft front-of-queue text, zero row icons.
  for (const view of ["zen", "room", "tiles", "timeline"]) {
    const { page, errors } = await openPage(browser, { board: NO_URGENT_BOARD, view });
    for (const id of ["rail", "list"]) {
      const frame = page.locator(`#${id}`);
      const waiting = waitingOf(frame, view, id);
      // Zero extra buttons inside waiting rows (only row buttons plus the existing "2 runs of QA-12" pill on grouped views).
      const rowExtras = await waiting.locator("button").evaluateAll((btns) =>
        btns.filter((btn) => !btn.hasAttribute("data-block-key") && !/^\d+ runs of /.test(btn.getAttribute("aria-label") ?? "")).length,
      );
      assert.equal(rowExtras, 0, `${view} ${id}: zero extra buttons on waiting rows`);
      const frontIcons = await waiting.locator(".mk-front-btn, [aria-label*='Move to front'], [aria-label*='Raise to #']").count();
      assert.equal(frontIcons, 0, `${view} ${id}: zero row move-to-front icons`);

      await page.evaluate(() => { window.drafted = []; });
      await waiting.getByRole("button", { name: /^QA-12\./ }).first().click();
      const dialog = frame.getByRole("dialog");
      await dialog.getByRole("button", { name: "Move to front: QA-12" }).waitFor();
      assert.match(await dialog.innerText(), /Setting urgent moves QA-12 from #2 to #1\. Still waits for room\./, `${view} ${id}: honest #1 note`);
      const moveBtn = dialog.getByRole("button", { name: "Move to front: QA-12" });
      assert.match(await moveBtn.getAttribute("class"), /\bprimary\b/, `${view} ${id}: Move to front is primary`);
      await moveBtn.click();
      await dialog.getByText(DRAFT_READY).waitFor();
      assert.deepEqual(await page.evaluate(() => window.drafted), [
        "If QA-12 is still waiting, make it urgent so it moves to the front of the queue. Its heavy runs must still wait for room. ",
      ], `${view} ${id}: exact front-of-queue draft`);

      // Check #1 omission on WEB-3 (non-urgent #1).
      await page.keyboard.press("Escape");
      await waiting.getByRole("button", { name: /^WEB-3\./ }).first().click();
      await dialog.getByText("WEB-3 is already #1 in line. Its heavy runs still wait for room.").waitFor();
      assert.equal(await dialog.getByRole("button", { name: /^(Move to front|Raise to #|Make urgent|Already urgent)/ }).count(), 0, `${view} ${id}: omitted on #1`);
      await dialog.getByRole("button", { name: "Open task" }).waitFor();
      await dialog.getByRole("button", { name: "Skip wait: WEB-3" }).waitFor();
      await page.keyboard.press("Escape");
    }
    if (view === "room" && outDir) {
      await page.locator("#rail").getByRole("region", { name: "Waiting requests" }).getByRole("button", { name: /^QA-12\./ }).first().click();
      await page.locator("#rail").getByRole("dialog").getByRole("button", { name: "Move to front: QA-12" }).waitFor();
      await page.locator("#rail").screenshot({ path: join(outDir, "after-rail-move-to-front.png"), animations: "disabled" });
      await page.keyboard.press("Escape");
      await page.locator("#list").getByRole("region", { name: "Waiting requests" }).getByRole("button", { name: /^QA-12\./ }).first().click();
      await page.locator("#list").getByRole("dialog").getByRole("button", { name: "Move to front: QA-12" }).waitFor();
      await page.locator("#list").screenshot({ path: join(outDir, "after-list-move-to-front.png"), animations: "disabled" });
      await page.keyboard.press("Escape");
    }
    allErrors.push(...errors);
    await page.close();
  }

  // 2. Urgent tie scenario (always-ask-front per card-baf3d741): QA-12's runs (d, e) join before WEB-3 (f) with zero
  // running memory, so QA-12 is #1 (omitted), while WEB-3 (#3 urgent), API-8 (#4), and OPS-4 (#5->#4) all keep an
  // enabled Move to front button with honest warning notes and front-of-queue drafts.
  {
    const { page, errors } = await openPage(browser, { board: TWO_URGENT_BOARD });
    const rail = page.locator("#rail");
    const waiting = rail.getByRole("region", { name: "Waiting requests" });
    await waiting.getByRole("button", { name: /^API-8\./ }).first().click();
    const dialog = rail.getByRole("dialog");
    await dialog.getByText(/Setting urgent keeps API-8 at #4, behind urgent QA-12 and WEB-3\. Urgent alone won’t pass them; still waits for room\./).waitFor();
    await dialog.getByRole("button", { name: "Move to front: API-8" }).click();
    await dialog.getByText(DRAFT_READY).waitFor();
    assert.deepEqual(await page.evaluate(() => window.drafted), [
      "If API-8 is still waiting, make it urgent and move it to the front of the queue ahead of other waiting urgent tasks. Its heavy runs must still wait for room. ",
    ]);
    await page.keyboard.press("Escape");

    // OPS-4 improves from #5 to #4 behind QA-12 and WEB-3.
    await page.evaluate(() => { window.drafted = []; });
    await waiting.getByRole("button", { name: /^OPS-4\./ }).first().click();
    await dialog.getByText(/Setting urgent moves OPS-4 from #5 to #4, behind urgent QA-12 and WEB-3\. Urgent alone won’t pass them; still waits for room\./).waitFor();
    await dialog.getByRole("button", { name: "Move to front: OPS-4" }).click();
    await dialog.getByText(DRAFT_READY).waitFor();
    assert.deepEqual(await page.evaluate(() => window.drafted), [
      "If OPS-4 is still waiting, make it urgent and move it to the front of the queue ahead of other waiting urgent tasks. Its heavy runs must still wait for room. ",
    ]);
    if (outDir) await rail.screenshot({ path: join(outDir, "after-rail-urgent-tie.png"), animations: "disabled" });
    await page.keyboard.press("Escape");

    // WEB-3 is already urgent at #3 behind QA-12: keeps warning note AND enabled Move to front button.
    await page.evaluate(() => { window.drafted = []; });
    await waiting.getByRole("button", { name: /^WEB-3\./ }).first().click();
    await dialog.getByText(/WEB-3 is already urgent at #3, behind urgent QA-12\. Urgent alone won’t pass them; still waits for room\./).waitFor();
    const webMoveBtn = dialog.getByRole("button", { name: "Move to front: WEB-3" });
    assert.equal(await webMoveBtn.isDisabled(), false, "already urgent non-#1 keeps Move to front enabled");
    await webMoveBtn.click();
    await dialog.getByText(DRAFT_READY).waitFor();
    assert.deepEqual(await page.evaluate(() => window.drafted), [
      "If WEB-3 is still waiting, move it to the front of the queue ahead of other waiting urgent tasks. Its heavy runs must still wait for room. ",
    ]);
    await page.keyboard.press("Escape");

    // QA-12 is already urgent at #1 -> omitted.
    await waiting.getByRole("button", { name: /^QA-12\./ }).first().click();
    await dialog.getByText("QA-12 is already #1 in line. Its heavy runs still wait for room.").waitFor();
    assert.equal(await dialog.getByRole("button", { name: /^(Move to front|Raise to #|Make urgent|Already urgent)/ }).count(), 0);
    await page.keyboard.press("Escape");

    // Uncertain order: old, incomplete, and unknown priority -> Move to front, no #N, front-of-queue wording, top row NOT omitted.
    for (const [label, patch, board] of [
      ["old", { at: BASE_TIME.getTime() - 3 * 60_000 }, NO_URGENT_BOARD],
      ["incomplete", { at: BASE_TIME.getTime(), incomplete: true }, NO_URGENT_BOARD],
      ["unknown-priority", { at: BASE_TIME.getTime(), incomplete: undefined }, NO_URGENT_BOARD.map((t) => (t.key === "OPS-4" ? { ...t, priority: undefined } : t))],
    ]) {
      await page.evaluate(() => { window.drafted = []; });
      await page.evaluate((next) => window.setBoard(next), board);
      await page.evaluate(async ([key, p]) => {
        const cur = await window.queueStore.get(key);
        const next = { ...cur, ...p };
        if (p.incomplete === undefined) delete next.incomplete;
        window.readReply = { ...next, at: Date.now() };
        await window.queueStore.set(key, next);
      }, [LINE_KEY, patch]);
      await waiting.getByRole("button", { name: /^WEB-3\./ }).first().click();
      await dialog.getByText(/Order is uncertain right now\./).waitFor();
      assert.doesNotMatch(await dialog.innerText(), /#\d/, `${label}: never claims rank number`);
      await dialog.getByRole("button", { name: "Move to front: WEB-3" }).waitFor();
      if (label === "incomplete") {
        await dialog.getByRole("button", { name: "Move to front: WEB-3" }).click();
        await dialog.getByText(DRAFT_READY).waitFor();
        assert.deepEqual(await page.evaluate(() => window.drafted), [
          "If WEB-3 is still waiting, make it urgent and move it to the front of the queue ahead of other waiting tasks. Its heavy runs must still wait for room. ",
        ], "incomplete uses front-of-queue wording without claiming priority 0 alone suffices");
      }
      await page.keyboard.press("Escape");
    }

    // Restore NO_URGENT_BOARD after the uncertain-order loop before checking declined/rejected drafts and read failure.
    await page.evaluate((next) => window.setBoard(next), NO_URGENT_BOARD);
    await page.evaluate(async (key) => {
      window.drafted = [];
      window.draftReturns = false;
      const cur = await window.queueStore.get(key);
      delete cur.incomplete;
      window.readReply = { ...cur, at: Date.now() };
      await window.queueStore.set(key, cur);
    }, LINE_KEY);
    await waiting.getByRole("button", { name: /^QA-12\./ }).first().click();
    await dialog.getByRole("button", { name: "Move to front: QA-12" }).click();
    await dialog.getByText("The message box didn't take it. Try again.").waitFor();
    assert.equal(await dialog.getByText(DRAFT_READY).count(), 0, "declined draft never claims ready");
    await page.evaluate(() => { window.draftReturns = true; });
    await page.keyboard.press("Escape");

    // point.draft rejecting shows the same retry notice without claiming the draft is ready.
    await page.evaluate(() => { window.drafted = []; window.draftThrows = true; });
    await waiting.getByRole("button", { name: /^QA-12\./ }).first().click();
    await dialog.getByRole("button", { name: "Move to front: QA-12" }).click();
    await dialog.getByText("The message box didn't take it. Try again.").waitFor();
    assert.equal(await dialog.getByText(DRAFT_READY).count(), 0, "rejected draft never claims ready");
    await page.keyboard.press("Escape");

    // Read failure reports the change and drafts nothing.
    await page.evaluate(() => { window.drafted = []; window.failNextRead = true; });
    await waiting.getByRole("button", { name: /^QA-12\./ }).first().click();
    await dialog.getByRole("button", { name: "Move to front: QA-12" }).click();
    await dialog.getByText(CHANGED).waitFor();
    assert.deepEqual(await page.evaluate(() => window.drafted), [], "read failure drafts nothing");
    allErrors.push(...errors);
    await page.close();
  }

  // 3. Signature guard, duplicate-click guard, fresh-check rank downgrade, fresh-check #1, popup close, and 60 s timeout.
  {
    const { page, errors } = await openPage(browser, { clockInstall: true, board: NO_URGENT_BOARD });
    const rail = page.locator("#rail");
    const waiting = rail.getByRole("region", { name: "Waiting requests" });
    const dialog = rail.getByRole("dialog");

    // 3a. Double-click / Enter while checking triggers only one read and keeps focus on Move to front.
    await waiting.getByRole("button", { name: /^QA-12\./ }).first().click();
    const moveBtn = dialog.getByRole("button", { name: "Move to front: QA-12" });
    await page.evaluate(() => { window.drafted = []; window.holdNextRead = true; });
    const readsBefore = await page.evaluate(() => window.invoked.filter((n) => n === "read").length);
    await moveBtn.focus();
    await page.keyboard.press("Enter");
    await dialog.getByText("Checking QA-12…").waitFor();
    assert.equal(await moveBtn.evaluate((node) => node.ownerDocument.activeElement === node), true, "keeps focus while checking");
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => window.invoked.filter((n) => n === "read").length), readsBefore + 1, "only one read launched");
    await page.evaluate(() => window.releaseRead());
    await dialog.getByText(DRAFT_READY).waitFor();
    assert.equal((await page.evaluate(() => window.drafted)).length, 1, "single draft on double Enter");

    // 3b. Fresh-check downgrade on API-8 (g joins after f): new urgent WEB-3 appears while checking API-8.
    await page.keyboard.press("Escape");
    await waiting.getByRole("button", { name: /^API-8\./ }).first().click();
    await page.evaluate(() => { window.drafted = []; window.holdNextRead = true; });
    await dialog.getByRole("button", { name: "Move to front: API-8" }).click();
    await dialog.getByText("Checking API-8…").waitFor();
    await page.evaluate(() => {
      window.setBoard([
        { key: "APP-7", title: "Build the desktop app", shortTitle: "Desktop build", priority: 1 },
        { key: "DOC-2", title: "Render the guide preview", shortTitle: "Guide preview", priority: 2 },
        { key: "WEB-3", title: "Check the new checkout page", shortTitle: "Checkout", priority: 0 },
        { key: "QA-12", title: "Run the browser tests", shortTitle: "Browser tests", priority: 2 },
        { key: "API-8", title: "Check the import service", shortTitle: "Imports", priority: 2 },
        { key: "OPS-4", title: "Package the sample project", shortTitle: "Packaging", priority: 3 },
      ]);
      window.releaseRead();
    });
    await dialog.getByText(/API-8 would land at #2 at urgent priority, behind urgent WEB-3\./).waitFor();
    assert.deepEqual(await page.evaluate(() => window.drafted), [
      "If API-8 is still waiting, make it urgent and move it to the front of the queue ahead of other waiting urgent tasks. Its heavy runs must still wait for room. ",
    ], "updated to urgent-tie front wording when urgent task appeared during check");
    await page.keyboard.press("Escape");

    // 3c. Fresh-check becomes #1 while checking API-8 under TWO_URGENT_BOARD: nothing drafted.
    await page.evaluate((b) => window.setBoard(b), TWO_URGENT_BOARD);
    await waiting.getByRole("button", { name: /^API-8\./ }).first().click();
    await page.evaluate(async (key) => {
      window.drafted = [];
      const cur = await window.queueStore.get(key);
      window.readReply = { ...cur, runs: cur.runs.filter((r) => r.taskId !== "WEB-3" && r.taskId !== "QA-12") };
      window.holdNextRead = true;
    }, LINE_KEY);
    await dialog.getByRole("button", { name: "Move to front: API-8" }).click();
    await dialog.getByText("Checking API-8…").waitFor();
    await page.evaluate(() => window.releaseRead());
    await dialog.getByText("API-8 is already #1 in line. Nothing was drafted.").waitFor();
    assert.deepEqual(await page.evaluate(() => window.drafted), [], "no draft when task became #1 during fresh check");
    await page.keyboard.press("Escape");
    await page.evaluate((b) => window.setBoard(b), NO_URGENT_BOARD);
    await waiting.getByRole("button", { name: /^QA-12\./ }).first().click();

    // 3d. Signature mismatches: started, left, priority changed, CPU changed, RAM changed, wait added, wait removed, 60 s timeout, popup closed.
    const mismatches = [
      ["started", (cur) => ({ ...cur, runs: cur.runs.map((r) => (r.id === "d" ? { ...r, state: "running", admitted: Date.now() } : r)) })],
      ["left", (cur) => ({ ...cur, runs: cur.runs.filter((r) => r.taskId !== "QA-12") })],
      ["cpu-changed", (cur) => ({ ...cur, runs: cur.runs.map((r) => (r.id === "d" ? { ...r, demand: { ...r.demand, cpu: 5 } } : r)) })],
      ["ram-changed", (cur, gb) => ({ ...cur, runs: cur.runs.map((r) => (r.id === "d" ? { ...r, demand: { ...r.demand, memoryBytes: 8 * gb } } : r)) })],
      ["wait-added", (cur) => ({ ...cur, runs: [...cur.runs, { ...cur.runs.find((r) => r.id === "e"), id: "e2" }] })],
      ["wait-removed", (cur) => ({ ...cur, runs: cur.runs.filter((r) => r.id !== "e") })],
    ];
    for (const [label, mutate] of mismatches) {
      await page.evaluate(async ([key, fnSrc, gb]) => {
        window.drafted = [];
        const cur = await window.queueStore.get(key);
        const fn = eval(`(${fnSrc})`);
        window.readReply = fn(cur, gb);
        window.holdNextRead = true;
      }, [LINE_KEY, mutate.toString(), GB]);
      await dialog.getByRole("button", { name: "Move to front: QA-12" }).click();
      await dialog.getByText("Checking QA-12…").waitFor();
      await page.evaluate(() => window.releaseRead());
      await dialog.getByText(CHANGED).waitFor();
      assert.deepEqual(await page.evaluate(() => window.drafted), [], `${label}: nothing drafted on signature mismatch`);
    }

    // Priority changed mid-check.
    await page.evaluate(async (key) => {
      window.drafted = [];
      window.readReply = await window.queueStore.get(key);
      window.holdNextRead = true;
    }, LINE_KEY);
    await dialog.getByRole("button", { name: "Move to front: QA-12" }).click();
    await dialog.getByText("Checking QA-12…").waitFor();
    await page.evaluate(() => {
      window.setBoard([
        { key: "APP-7", title: "Build the desktop app", shortTitle: "Desktop build", priority: 1 },
        { key: "DOC-2", title: "Render the guide preview", shortTitle: "Guide preview", priority: 2 },
        { key: "WEB-3", title: "Check the new checkout page", shortTitle: "Checkout", priority: 1 },
        { key: "QA-12", title: "Run the browser tests", shortTitle: "Browser tests", priority: 1 },
        { key: "API-8", title: "Check the import service", shortTitle: "Imports", priority: 2 },
        { key: "OPS-4", title: "Package the sample project", shortTitle: "Packaging", priority: 3 },
      ]);
      window.releaseRead();
    });
    await dialog.getByText(CHANGED).waitFor();
    assert.deepEqual(await page.evaluate(() => window.drafted), [], "priority change drafts nothing");
    await page.evaluate((b) => window.setBoard(b), NO_URGENT_BOARD);

    // Check old fresh reading uses uncertain-order front-of-queue wording too.
    await page.evaluate(async (key) => {
      window.drafted = [];
      const cur = await window.queueStore.get(key);
      window.readReply = { ...cur, at: Date.now() - 3 * 60_000 };
    }, LINE_KEY);
    await dialog.getByRole("button", { name: "Move to front: QA-12" }).click();
    await dialog.getByText(/Order is uncertain right now, so a front-of-queue request was drafted\./).waitFor();
    assert.deepEqual(await page.evaluate(() => window.drafted), [
      "If QA-12 is still waiting, make it urgent and move it to the front of the queue ahead of other waiting tasks. Its heavy runs must still wait for room. ",
    ], "old fresh reading uses uncertain-order front-of-queue wording");

    // 60 s timeout drafts nothing.
    await page.evaluate(async (key) => {
      window.drafted = [];
      window.readReply = await window.queueStore.get(key);
      window.holdNextRead = true;
    }, LINE_KEY);
    await dialog.getByRole("button", { name: "Move to front: QA-12" }).click();
    await dialog.getByText("Checking QA-12…").waitFor();
    await page.clock.fastForward(60_001);
    await dialog.getByText(CHANGED).waitFor();
    await page.evaluate(() => window.releaseRead());
    assert.deepEqual(await page.evaluate(() => window.drafted), [], "timeout drafts nothing");

    // Closing popup while checking cancels cleanly with no late draft.
    await page.evaluate(async (key) => {
      window.drafted = [];
      window.readReply = await window.queueStore.get(key);
      window.holdNextRead = true;
    }, LINE_KEY);
    await dialog.getByRole("button", { name: "Move to front: QA-12" }).click();
    await dialog.getByText("Checking QA-12…").waitFor();
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.releaseRead());
    assert.deepEqual(await page.evaluate(() => window.drafted), [], "closed popup drafts nothing");

    allErrors.push(...errors);
    await page.close();
  }

  // 4. Narrow 300 px rail and 300 px full list (dark and light): buttons wrap cleanly, no clipping or sideways overflow.
  for (const light of [false, true]) {
    const { page, errors } = await openPage(browser, { board: NO_URGENT_BOARD, width: 800, light });
    await page.locator("#rail").evaluate((el) => { el.style.width = "300px"; });
    await page.locator("#list").evaluate((el) => { el.style.width = "300px"; });
    for (const id of ["rail", "list"]) {
      const frame = page.locator(`#${id}`);
      await frame.getByRole("region", { name: "Waiting requests" }).getByRole("button", { name: /^QA-12\./ }).first().click();
      await frame.getByRole("dialog").getByRole("button", { name: "Move to front: QA-12" }).waitFor();
      await checkNoOverflow(frame, `${id} 300px ${light ? "light" : "dark"}`);
      if (outDir && id === "list" && !light) {
        await frame.screenshot({ path: join(outDir, "after-list-300-dark.png"), animations: "disabled" });
      }
      if (outDir && id === "list" && light) {
        await frame.screenshot({ path: join(outDir, "after-list-300-light.png"), animations: "disabled" });
      }
      await page.keyboard.press("Escape");
    }
    allErrors.push(...errors);
    await page.close();
  }

  // 5. Running and exited runs still offer neither Move to front nor Skip wait…
  {
    const { page, errors } = await openPage(browser, { board: NO_URGENT_BOARD });
    const rail = page.locator("#rail");
    for (const pattern of [/^APP-7\./, /^UI-5\./]) {
      await rail.getByRole("button", { name: pattern }).first().click();
      await rail.getByRole("dialog").waitFor();
      assert.equal(await rail.getByRole("dialog").getByRole("button", { name: NO_ACTION }).count(), 0);
      await page.keyboard.press("Escape");
    }
    allErrors.push(...errors);
    await page.close();
  }

  assert.deepEqual(allErrors, []);
  console.log("Move to front: all 4 views, urgent ties, uncertain orders, signature/timeout/race guards, 300px dark/light and untouched runs passed.");
} finally {
  await browser.close();
}
