import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { LINE_KEY } from "../../line.ts";
import { LIGHT } from "./light-theme.mjs";

// Asked for (HERQ-310 reason line, built as HERQ-323): under Waiting, in all four views on the rail and in the full list,
// one line says what the next run lacks. It speaks for the waiting run with the newest recorded block, names memory,
// processors or both, and shows nothing when neither is short, when nothing waits or when the numbers are unknown. Room
// map and Memory now state the same free room, with the Reserved room switch off or on, and the Room map's own sentence
// for the first run is gone while the run's details keep it. "What the queue waits for" starts off, per surface. Dark and
// light, at 300, 320 and 800 px, the line is never cut. paired.mjs covers another computer's line.
// node queue-wait.mjs [pictures] also saves what it draws.
const outputDir = process.argv[2];
if (outputDir) await mkdir(outputDir, { recursive: true });

const start = Date.parse("2025-01-01T17:15:00Z");
const GB = 2 ** 30;
const ago = (minutes) => start - minutes * 60_000;
const demand = (cpu, gb) => ({ cpu, memoryBytes: gb * GB });
// example.jsx's computer has 12 processors with 7.8 in use and 16 GB with 11.4 GB in use, and these two runs use 5.6
// processors and 7.2 GB of it: 3.36 processors and 1.2 GB are free for runs once what Infinitary keeps back is out.
const RUNNING = [
  { id: "a", taskId: "APP-7", state: "running", joined: ago(19), admitted: ago(17), demand: demand(4, 6) },
  { id: "b", taskId: "DOC-2", state: "running", joined: ago(10), admitted: ago(7), demand: demand(2, 3) },
];
const blocked = (at) => ({ at, free: demand(1, 1) });
// The older record asks for what fits, so a line that spoke for it would be missing.
const waiting = (front) => [
  { id: "d", taskId: "QA-12", state: "waiting", joined: ago(13), demand: demand(1, 1), block: blocked(ago(12)) },
  { id: "f", taskId: "WEB-3", state: "waiting", joined: ago(6), demand: front, block: blocked(ago(2)) },
  { id: "g", taskId: "API-8", state: "waiting", joined: ago(4), demand: demand(1, 1) },
];
const unrecorded = (runs) => runs.map(({ block, ...run }) => run);
const MEMORY = "Next run needs 4 GB, 1.2 GB is free for runs";
const PROCESSORS = "Next run needs 4 processors, 3.36 are free for runs";
const BOTH = "Next run needs 4 processors and 4 GB, 3.36 processors and 1.2 GB are free for runs";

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
  const draw = async ({ runs = [...RUNNING, ...waiting(demand(4, 4))], view = "zen", width = { rail: 320, list: 800 }, theme = "dark", flags = {}, line = {}, display = {}, enabled = true } = {}) => {
    const page = await browser.newPage({ viewport: { width: 1700, height: 1500 }, deviceScaleFactor: outputDir ? 2 : 1, locale: "en-US", timezoneId: "UTC", offline: true });
    page.setDefaultTimeout(8000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date(start));
    await page.setContent('<main id="root"></main>');
    const savedDisplay = enabled
      ? {
        ...display,
        "display.rail": { showQueueWait: true, ...display["display.rail"] },
        "display.list": { showQueueWait: true, ...display["display.list"] },
      }
      : display;
    await page.evaluate(({ flags, saved }) => Object.assign(window, flags, { initialStore: saved }), {
      flags, saved: { [LINE_KEY]: { at: start, runs, ...line }, view: { view, where: "both" }, ...savedDisplay },
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.addStyleTag({ content: `html #rail { width: ${width.rail}px } html #list { width: ${width.list}px }` });
    if (theme === "light") await page.addStyleTag({ content: LIGHT });
    await page.locator("#rail").getByRole("button", { name: "Show details" }).click();
    await page.locator("#list .hrq-sec-head").first().waitFor();
    // Readings reach the bars a moment after the first drawing; the totals say when they have.
    await page.locator("#list .hrq-total-value").first().filter({ hasText: "/" }).waitFor();
    return page;
  };
  const said = async (frame) => (await frame.locator(".hrq-queue-wait").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
  const both = async (page, expected, at) => {
    for (const surface of ["rail", "list"]) {
      assert.deepEqual(await said(page.locator(`#${surface}`)), expected === null ? [] : [expected], `${at}, ${surface}`);
    }
  };
  /** The line sits whole inside its section, under the Waiting heading and above what follows, with no number split. */
  const whole = async (frame, at) => {
    const faults = await frame.locator(".hrq-queue-wait").evaluate((line) => {
      const found = [];
      const box = line.getBoundingClientRect();
      const section = line.closest("section").getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(line);
      for (const word of range.getClientRects()) {
        if (word.left < box.left - 0.5 || word.right > box.right + 0.5 || word.bottom > box.bottom + 0.5) found.push("words past the line's box");
      }
      if (box.left < section.left - 0.5 || box.right > section.right + 0.5) found.push("past its section");
      if (line.scrollWidth > line.clientWidth + 1) found.push("cut");
      const quantities = [...line.querySelectorAll("b > span, em > span")];
      if (!quantities.length) found.push("no quantity of its own");
      for (const quantity of quantities) if (quantity.getClientRects().length !== 1) found.push(`split: ${quantity.textContent}`);
      const head = line.previousElementSibling;
      if (!head?.matches(".hrq-sec-head") || !head.textContent.startsWith("Waiting")) found.push("not right under the Waiting heading");
      else if (box.top < head.getBoundingClientRect().bottom - 0.5) found.push("over the heading");
      const next = line.nextElementSibling;
      if (next && next.getBoundingClientRect().top < box.bottom - 0.5) found.push("under what follows");
      return found;
    });
    assert.deepEqual(faults, [], at);
  };
  const shot = async (page, surface, name) => {
    if (!outputDir) return;
    const frame = page.locator(`#${surface}`);
    await page.mouse.move(0, 0);
    await frame.screenshot({ path: join(outputDir, `${name}-${surface}.png`), animations: "disabled" });
  };

  // Off by default in every view, dark and light, even when the next run is short of both; Room map keeps its free room and reserve divider.
  for (const view of ["zen", "room", "tiles", "timeline"]) {
    for (const theme of ["dark", "light"]) {
      const page = await draw({ view, theme, enabled: false });
      await both(page, null, `default off, ${view}, ${theme}`);
      if (view === "room") {
        await page.locator("#rail .hrq-seg.rest").first().waitFor();
        assert.deepEqual(await page.locator("#rail .hrq-lane-s").allInnerTexts(), ["3.36 free for runs", "1.2 GB free for runs"], `default off room headings, ${theme}`);
        assert.equal(await page.locator("#rail .hrq-seg.kept").count(), 2, `default off room reserve divider, ${theme}`);
      }
      await page.close();
    }
  }
  {
    const invalid = await draw({ enabled: false, display: { "display.rail": { showQueueWait: "yes" }, "display.list": { showQueueWait: null } } });
    await both(invalid, null, "invalid saved showQueueWait falls back to off");
    await invalid.close();
  }

  // Each kind of shortage, in each view, dark and light, on both surfaces at both widths.
  for (const view of ["zen", "room", "tiles", "timeline"]) {
    for (const theme of ["dark", "light"]) {
      for (const width of [300, 320, 800]) {
        const page = await draw({ view, theme, width: { rail: width, list: width } });
        await both(page, BOTH, `${view}, ${theme}, ${width}px`);
        for (const surface of ["rail", "list"]) {
          await whole(page.locator(`#${surface}`), `${view}, ${theme}, ${width}px, ${surface}`);
          await shot(page, surface, `${view}-${theme}-${width}`);
        }
        await page.close();
      }
    }
  }
  for (const [name, options, expected] of [
    ["memory short", { runs: [...RUNNING, ...waiting(demand(3, 4))] }, MEMORY],
    ["processors short", { runs: [...RUNNING, ...waiting(demand(4, 1))] }, PROCESSORS],
    ["both short", {}, BOTH],
    ["neither short", { runs: [...RUNNING, ...waiting(demand(3, 1))] }, null],
    ["no journal record", { runs: [...RUNNING, ...unrecorded(waiting(demand(4, 4)))] }, null],
    ["nothing waiting", { runs: RUNNING }, null],
    ["a run without a reading", { flags: { missingReading: true } }, null],
    ["a queue last read three minutes ago", { line: { at: ago(3) } }, null],
    ["a queue that may miss runs", { line: { incomplete: true } }, null],
    // Infinitary judges the next run against the whole computer when no program is open, so nothing is short.
    ["only an ended run left", { runs: [{ ...RUNNING[0], exitedAt: ago(3) }, ...waiting(demand(4, 4))] }, null],
    // A run that skipped the wait holds 12 GB, more than the computer had: nothing is free, not less than nothing.
    ["a run that skipped the wait", { runs: [{ ...RUNNING[0], demand: demand(4, 12), basis: "override" }, RUNNING[1], ...waiting(demand(3, 4))] },
      "Next run needs 4 GB, 0 GB is free for runs"],
  ]) {
    const page = await draw(options);
    await both(page, expected, name);
    await shot(page, "rail", name.replaceAll(" ", "-"));
    await page.close();
  }

  // A reading that leaves room for the ask takes the line away, and one that takes the room brings it back.
  const moving = await draw({ runs: [...RUNNING, ...waiting(demand(3, 4))] });
  await both(moving, MEMORY, "before the reading");
  await moving.evaluate(() => window.setResources(6.4, 0.35));
  for (const surface of ["rail", "list"]) await moving.locator(`#${surface} .hrq-queue-wait`).waitFor({ state: "detached" });
  await moving.evaluate(() => window.setResources(11.4, 0.35));
  for (const surface of ["rail", "list"]) await moving.locator(`#${surface} .hrq-queue-wait`).waitFor();
  await both(moving, MEMORY, "after the next reading");
  await moving.close();

  // One free number: the Room map's headings and blocks, Memory now and the line, with Reserved room off and on.
  for (const showReserved of [false, true]) {
    const at = `Reserved room ${showReserved ? "on" : "off"}`;
    const page = await draw({ view: "room", display: showReserved ? { "display.rail": { showReserved }, "display.list": { showReserved } } : {} });
    for (const surface of ["rail", "list"]) {
      const frame = page.locator(`#${surface}`);
      await frame.locator(".hrq-seg.rest").first().waitFor();
      assert.deepEqual(await frame.locator(".hrq-lane-s").allInnerTexts(), ["3.36 free for runs", "1.2 GB free for runs"], `${at}, ${surface} headings`);
      assert.match(await frame.locator(".hrq-lane").nth(1).locator(".hrq-seg.rest").getAttribute("aria-label"), /1\.2 GB/, `${at}, ${surface} free block`);
      assert.deepEqual(await said(frame), [BOTH], `${at}, ${surface}`);
      assert.doesNotMatch(await frame.getByRole("region", { name: "Waiting requests" }).innerText(), /First in line at/, `${at}, ${surface}: the Room map's own sentence is gone`);
      // Off, the reserve keeps its room at each bar's end with no block drawn, so free is drawn at its true size.
      assert.equal(await frame.locator(".hrq-seg.reserved").count(), showReserved ? 2 : 0, `${at}, ${surface}`);
      assert.equal(await frame.locator(".hrq-seg.kept").count(), showReserved ? 0 : 2, `${at}, ${surface}`);
      if (!showReserved) {
        // The divider ends the free block, and a drawn "free" stays clear of its 1 px line.
        const gaps = await frame.locator(".hrq-seg.rest .hrq-seg-txt").evaluateAll((labels) => labels
          .filter((label) => getComputedStyle(label).color !== "rgba(0, 0, 0, 0)")
          .map((label) => {
            const range = document.createRange();
            range.selectNodeContents(label);
            return label.parentElement.getBoundingClientRect().right - range.getBoundingClientRect().right;
          }));
        assert.ok(gaps.length && gaps.every((gap) => gap >= 2.75), `${at}, ${surface}: "free" touches the divider: ${gaps}`);
      }
      for (const [index, share] of [[0, 0.84 / 12], [1, 1.6 / 16]]) {
        const bar = frame.locator(".hrq-lane").nth(index).locator(".hrq-bar");
        const end = bar.locator(showReserved ? ".hrq-seg.reserved" : ".hrq-seg.kept");
        const [box, track] = await Promise.all([end.boundingBox(), bar.evaluate((element) => element.clientWidth)]);
        assert.ok(Math.abs(box.width / track - share) < 0.02, `${at}, ${surface}: the reserve's end is ${box.width}px of ${track}px`);
      }
    }
    const rail = page.locator("#rail");
    await rail.getByRole("button", { name: /^WEB-3\..*Waiting for/ }).first().click();
    const dialog = rail.getByRole("dialog");
    assert.match(await dialog.locator(".hrq-mem-h").innerText(), /^Memory now\s+2\.8 GB short$/, at);
    assert.match(await dialog.locator(".hrq-mem-key").innerText(), /needs 4 GB\s+reserved 1\.6 GB/, at);
    assert.match(await dialog.innerText(), /First in line at 5:13 PM, but only 1 processor and 1 GB were free\./, `${at}: the run's details keep its reason`);
    await shot(page, "rail", `room-details-reserved-${showReserved ? "on" : "off"}`);
    await page.keyboard.press("Escape");
    await page.close();
  }

  // The option starts off, each surface keeps its own choice, Apply to both carries it, and Reset restores off.
  const page = await draw({ enabled: false });
  const rail = page.locator("#rail");
  const list = page.locator("#list");
  const saved = (surface) => page.evaluate((surface) => window.queueStore.get(`display.${surface}`), surface);
  await both(page, null, "starts off on both surfaces");
  await rail.getByRole("button", { name: "Choose how runs are shown" }).click();
  await rail.getByRole("tab", { name: "Rail" }).click();
  const railSwitch = rail.getByRole("checkbox", { name: /What the queue waits for/ });
  assert.equal(await railSwitch.isChecked(), false, "the rail starts with it off");
  await shot(page, "rail", "option-menu");
  await railSwitch.check();
  await rail.locator(".hrq-queue-wait").waitFor();
  assert.deepEqual(await said(rail), [BOTH], "checking on the rail shows the line");
  assert.deepEqual(await said(list), [], "the full list keeps its own setting");
  assert.equal((await saved("rail")).showQueueWait, true);
  await page.keyboard.press("Escape");
  await list.getByRole("button", { name: "Customize" }).click();
  const customize = list.getByRole("region", { name: "Customize queue display" });
  await customize.getByRole("tab", { name: "Full list" }).click();
  const listSwitch = customize.getByRole("checkbox", { name: /What the queue waits for/ });
  assert.equal(await listSwitch.isChecked(), false, "the full list starts with it off");
  await listSwitch.check();
  await list.locator(".hrq-queue-wait").waitFor();
  assert.deepEqual(await said(list), [BOTH], "checking on the full list shows the line");
  assert.equal((await saved("list")).showQueueWait, true);
  await customize.getByRole("tab", { name: "Rail" }).click();
  await customize.getByRole("checkbox", { name: /What the queue waits for/ }).uncheck();
  await rail.locator(".hrq-queue-wait").waitFor({ state: "detached" });
  assert.equal((await saved("rail")).showQueueWait, false);
  assert.deepEqual(await said(list), [BOTH], "the full list stays on");
  await customize.getByRole("tab", { name: "Full list" }).click();
  await customize.getByRole("button", { name: "Apply to both" }).click();
  await rail.locator(".hrq-queue-wait").waitFor();
  assert.equal((await saved("rail")).showQueueWait, true);
  await customize.getByRole("tab", { name: "Rail" }).click();
  await customize.getByRole("button", { name: "Reset rail to defaults" }).click();
  await rail.locator(".hrq-queue-wait").waitFor({ state: "detached" });
  assert.equal((await saved("rail")).showQueueWait, false);
  assert.deepEqual(await said(list), [BOTH], "resetting the rail leaves the full list on");
  await customize.getByRole("tab", { name: "Full list" }).click();
  await customize.getByRole("button", { name: "Reset full list to defaults" }).click();
  await list.locator(".hrq-queue-wait").waitFor({ state: "detached" });
  assert.equal((await saved("list")).showQueueWait, false);
  await page.close();

  assert.deepEqual(errors, []);
  console.log("queue wait line: what is short is named in four views, dark and light, at 300, 320 and 800 px, and nothing otherwise.");
} finally {
  await browser.close();
}
