import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { LINE_KEY } from "../../line.ts";
import { LIGHT } from "./light-theme.mjs";

// Asked for (HERQ-310 reason line, built as HERQ-323): under Waiting, in all four views on the rail and in the full list,
// one line says what the next run lacks. It speaks for the waiting run with the newest recorded block, names memory,
// processors or both, stays strictly on one line at every width (shortening wording on narrow rails without clipping or
// hiding figures), and shows nothing when neither is short, when nothing waits or when the numbers are unknown. Room
// map and Memory now state the same free room, with the Reserved room switch off or on, and the Room map's own sentence
// for the first run is gone while the run's details keep it. "What the queue waits for" starts off, per surface. Dark and
// light, at 232, 244, 300, 320 and 800 px, the line is never wrapped or cut. paired.mjs covers another computer's line.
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
const PROCESSORS_SHORT = "Next run needs 4 CPU, 3.36 free";
const BOTH = "Next run needs 4 processors and 4 GB, 3.36 processors and 1.2 GB are free for runs";
const BOTH_SHORT = "Needs 4 CPU, 4 GB (3.36 CPU, 1.2 GB free)";
const CAPTAIN_BOTH = "Next run needs 4 processors and 2 GB, 0.11 processors and 0 GB are free for runs";
const CAPTAIN_BOTH_SHORT = "Needs 4 CPU, 2 GB (0.11 CPU, 0 GB free)";
const CAPTAIN_MEMORY = "Next run needs 2 GB, 0 GB is free for runs";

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
    // Let async display-settings reads settle and fitWaitLine measure before assertions read the DOM.
    await page.evaluate(() => new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 0)));
    return page;
  };
  const said = async (frame) => (await frame.locator(".hrq-queue-wait").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
  const both = async (page, expected, at) => {
    for (const surface of ["rail", "list"]) {
      assert.deepEqual(await said(page.locator(`#${surface}`)), expected === null ? [] : [expected], `${at}, ${surface}`);
    }
  };
  /** The line sits strictly on one line inside its section, under the Waiting heading and above what follows, uncut and with every figure visible. */
  const whole = async (frame, at, expectedNumbers = []) => {
    const faults = await frame.locator(".hrq-queue-wait").evaluate((line, numbers) => {
      const found = [];
      const box = line.getBoundingClientRect();
      const section = line.closest("section").getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(line);
      const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
      if (!rects.length) found.push("empty");
      else if (Math.max(...rects.map((rect) => rect.top)) >= Math.min(...rects.map((rect) => rect.bottom)) - 0.5) {
        found.push("wrapped onto more than one line");
      }
      for (const word of rects) {
        if (word.left < box.left - 0.5 || word.right > box.right + 0.5 || word.bottom > box.bottom + 0.5) found.push("words past the line's box");
      }
      if (box.left < section.left - 0.5 || box.right > section.right + 0.5) found.push("past its section");
      if (line.scrollWidth > line.clientWidth + 1) found.push("cut");
      const quantities = [...line.querySelectorAll("b > span, em > span")].filter((quantity) => quantity.getClientRects().length > 0);
      if (quantities.length < 2) found.push(`too few visible quantities: ${quantities.length}`);
      for (const quantity of quantities) if (quantity.getClientRects().length !== 1) found.push(`split: ${quantity.textContent}`);
      const visible = line.innerText.replace(/\s+/g, " ").trim();
      for (const num of numbers) if (!visible.includes(num)) found.push(`missing figure: ${num}`);
      const head = line.previousElementSibling;
      if (!head?.matches(".hrq-sec-head") || !head.textContent.startsWith("Waiting")) found.push("not right under the Waiting heading");
      else if (box.top < head.getBoundingClientRect().bottom - 0.5) found.push("over the heading");
      const next = line.nextElementSibling;
      if (next && next.getBoundingClientRect().top < box.bottom - 0.5) found.push("under what follows");
      return found;
    }, expectedNumbers);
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
      if (theme === "dark" && view === "zen") {
        await shot(page, "rail", "default-off-zen");
        await shot(page, "list", "default-off-zen");
      }
      if (view === "room") {
        await page.locator("#rail .hrq-seg.rest").first().waitFor();
        assert.deepEqual(await page.locator("#rail .hrq-lane-s").allInnerTexts(), ["3.36 free for runs", "1.2 GB free for runs"], `default off room headings, ${theme}`);
        assert.equal(await page.locator("#rail .hrq-seg.kept").count(), 2, `default off room reserve divider, ${theme}`);
        if (theme === "dark") await shot(page, "rail", "default-off-room");
      }
      await page.close();
    }
  }
  {
    const invalid = await draw({ enabled: false, display: { "display.rail": { showQueueWait: "yes" }, "display.list": { showQueueWait: null } } });
    await both(invalid, null, "invalid saved showQueueWait falls back to off");
    await invalid.close();
  }

  // Each kind of shortage, in each view, dark and light, on both surfaces at 300, 320 and 800 px, strictly on one line.
  for (const view of ["zen", "room", "tiles", "timeline"]) {
    for (const theme of ["dark", "light"]) {
      for (const width of [300, 320, 800]) {
        const page = await draw({ view, theme, width: { rail: width, list: width } });
        const expected = width === 800 ? BOTH : BOTH_SHORT;
        await both(page, expected, `${view}, ${theme}, ${width}px`);
        for (const surface of ["rail", "list"]) {
          const frame = page.locator(`#${surface}`);
          await whole(frame, `${view}, ${theme}, ${width}px, ${surface}`, ["4", "3.36", "1.2 GB"]);
          assert.equal(await frame.locator(".hrq-queue-wait").getAttribute("title"), width === 800 ? null : BOTH, `${view}, ${theme}, ${width}px, ${surface} hover title`);
          await shot(page, surface, `${view}-${theme}-${width}`);
        }
        await page.close();
      }
    }
  }
  for (const [name, options, expectedRail, expectedList = expectedRail] of [
    ["memory short", { runs: [...RUNNING, ...waiting(demand(3, 4))] }, MEMORY],
    ["processors short", { runs: [...RUNNING, ...waiting(demand(4, 1))] }, PROCESSORS, PROCESSORS],
    ["processors short narrow", { runs: [...RUNNING, ...waiting(demand(4, 1))], width: { rail: 300, list: 800 } }, PROCESSORS_SHORT, PROCESSORS],
    ["both short", {}, BOTH_SHORT, BOTH],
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
    assert.deepEqual(await said(page.locator("#rail")), expectedRail === null ? [] : [expectedRail], `${name}, rail`);
    assert.deepEqual(await said(page.locator("#list")), expectedList === null ? [] : [expectedList], `${name}, list`);
    if (expectedRail !== null) await whole(page.locator("#rail"), `${name}, rail`);
    if (expectedList !== null) await whole(page.locator("#list"), `${name}, list`);
    await shot(page, "rail", name.replaceAll(" ", "-"));
    await page.close();
  }

  // Reported 2-line jump vs 1-line case (4 processors and 2 GB, 0.11 processors and 0 GB -> 2 GB, 0 GB): stays strictly
  // on one line with identical height across narrow rail widths (300 and 320 px) and full wording at 800 px.
  for (const railWidth of [300, 320]) {
    const page = await draw({
      runs: [...RUNNING, ...waiting(demand(4, 2))],
      width: { rail: railWidth, list: 800 },
      flags: { memoryUsedGb: 13.0, idleFraction: 0.11 / 0.8 / 12 },
    });
    const railFrame = page.locator("#rail");
    const listFrame = page.locator("#list");
    assert.deepEqual(await said(railFrame), [CAPTAIN_BOTH_SHORT], `both short at ${railWidth}px rail`);
    assert.deepEqual(await said(listFrame), [CAPTAIN_BOTH], `both short at 800px list`);
    assert.equal(await railFrame.locator(".hrq-queue-wait").getAttribute("title"), CAPTAIN_BOTH, `hover keeps full wording at ${railWidth}px`);
    await whole(railFrame, `reported both-short ${railWidth}px rail`, ["4 CPU", "2 GB", "0.11 CPU", "0 GB"]);
    await whole(listFrame, "reported both-short 800px list", ["4 processors", "2 GB", "0.11 processors", "0 GB"]);
    const bothHeight = (await railFrame.locator(".hrq-queue-wait").boundingBox()).height;
    await shot(page, "rail", `reported-both-${railWidth}`);
    if (railWidth === 320) await shot(page, "list", "reported-both-800");
    await page.evaluate(() => window.setResources(13.0, 0.6));
    await page.waitForFunction(() => document.querySelector("#rail .hrq-queue-wait")?.textContent?.includes("is free for runs"));
    assert.deepEqual(await said(railFrame), [CAPTAIN_MEMORY], `memory only at ${railWidth}px rail`);
    await whole(railFrame, `reported memory-only ${railWidth}px rail`, ["2 GB", "0 GB"]);
    const memHeight = (await railFrame.locator(".hrq-queue-wait").boundingBox()).height;
    assert.ok(Math.abs(bothHeight - memHeight) <= 0.5, `same 1-line height at ${railWidth}px: ${bothHeight} vs ${memHeight}`);
    if (railWidth === 320) await shot(page, "rail", "reported-memory-320");
    await page.close();
  }

  // Extreme wide numbers (16 processors, 125.75 GB vs 10.56 processors, 100.97 GB) stay strictly on 1 line at 300 px without dropping any figure.
  {
    const extreme = await draw({
      runs: [...RUNNING, ...waiting(demand(16, 125.75))],
      width: { rail: 300, list: 800 },
      flags: { logicalCpus: 32, totalGb: 256, memoryUsedGb: 127.63, idleFraction: 13.2 / 32 },
    });
    await whole(extreme.locator("#rail"), "extreme figures 300px rail", ["16 CPU", "125.75 GB", "10.56", "100.97 GB"]);
    await whole(extreme.locator("#list"), "extreme figures 800px list", ["16 processors", "125.75 GB", "10.56 processors", "100.97 GB"]);
    await shot(extreme, "rail", "extreme-300");
    await extreme.close();
  }

  // Real app rail inner widths (244 px unscrolled, 232 px scrolled -> 270 px and 258 px outer rail in frame.css):
  // the reported 4 CPU + 2 GB (0.11 CPU, 0 GB free) and 4 CPU + 4 GB (3.36 CPU, 1.2 GB free) cases stay strictly on
  // one line without clipping or dropping figures, and text-overflow: ellipsis stands ready as the final safeguard.
  for (const [innerWidth, outerWidth] of [[244, 270], [232, 258]]) {
    const narrow = await draw({
      runs: [...RUNNING, ...waiting(demand(4, 2))],
      width: { rail: outerWidth, list: 800 },
      flags: { memoryUsedGb: 13.0, idleFraction: 0.11 / 0.8 / 12 },
    });
    const railFrame = narrow.locator("#rail");
    await whole(railFrame, `reported both-short ${innerWidth}px inner rail`, ["4 CPU", "2 GB", "0.11", "0 GB"]);
    assert.equal(await railFrame.locator(".hrq-queue-wait").evaluate((el) => getComputedStyle(el).textOverflow), "ellipsis", `${innerWidth}px ellipsis safeguard`);
    assert.equal(await railFrame.locator(".hrq-queue-wait").getAttribute("title"), CAPTAIN_BOTH, `${innerWidth}px hover full text`);
    if (innerWidth === 232) await shot(narrow, "rail", "reported-both-232-inner");
    await narrow.close();

    const narrowBoth = await draw({ width: { rail: outerWidth, list: 800 } });
    await whole(narrowBoth.locator("#rail"), `both-short ${innerWidth}px inner rail`, ["4 CPU", "4 GB", "3.36", "1.2 GB"]);
    await narrowBoth.close();
  }
  {
    const narrowExtreme = await draw({
      runs: [...RUNNING, ...waiting(demand(16, 125.75))],
      width: { rail: 258, list: 800 },
      flags: { logicalCpus: 32, totalGb: 256, memoryUsedGb: 127.63, idleFraction: 13.2 / 32 },
    });
    const wait = narrowExtreme.locator("#rail .hrq-queue-wait");
    const info = await wait.evaluate((el) => {
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      const section = el.closest("section").getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
      return {
        oneLine: rects.length > 0 && Math.max(...rects.map((rect) => rect.top)) < Math.min(...rects.map((rect) => rect.bottom)) - 0.5,
        insideSection: box.left >= section.left - 0.5 && box.right <= section.right + 0.5,
        textOverflow: style.textOverflow,
        whiteSpace: style.whiteSpace,
        fit: el.dataset.fit,
        title: el.getAttribute("title"),
      };
    });
    assert.equal(info.oneLine, true, "extreme figures on 232px inner rail stay on one line");
    assert.equal(info.insideSection, true, "extreme figures on 232px inner rail never stretch the section");
    assert.equal(info.textOverflow, "ellipsis", "extreme figures on 232px inner rail truncate with ellipsis");
    assert.equal(info.whiteSpace, "nowrap", "extreme figures on 232px inner rail stay nowrap");
    assert.equal(info.fit, "tight", "extreme figures on 232px inner rail choose tightest tier");
    assert.equal(info.title, "Next run needs 16 processors and 125.75 GB, 10.56 processors and 100.97 GB are free for runs");
    await narrowExtreme.close();
  }

  // Switching views (zen -> room -> tiles -> timeline -> zen) and toggling Waiting runs off and on must refit the
  // newly mounted wait line on a narrow rail instead of reverting to clipped full text.
  {
    const remount = await draw({ width: { rail: 320, list: 800 } });
    const railFrame = remount.locator("#rail");
    assert.deepEqual(await said(railFrame), [BOTH_SHORT], "initial zen rail fits compact");
    for (const label of ["Room map", "Tiles", "Timeline", "Zen"]) {
      await railFrame.getByRole("button", { name: "Choose how runs are shown" }).click();
      await railFrame.getByRole("menuitemradio", { name: label }).click();
      await remount.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.deepEqual(await said(railFrame), [BOTH_SHORT], `after switching to ${label}, rail keeps compact 1-line fit`);
      assert.equal(await railFrame.locator(".hrq-queue-wait").getAttribute("title"), BOTH, `after switching to ${label}, hover keeps full text`);
      await whole(railFrame, `view switch to ${label}`, ["4 CPU", "4 GB", "3.36 CPU", "1.2 GB"]);
    }
    await railFrame.getByRole("button", { name: "Choose how runs are shown" }).click();
    await railFrame.getByRole("tab", { name: "Rail" }).click();
    const waitingBox = railFrame.getByRole("checkbox", { name: /^Waiting runs/ });
    await waitingBox.uncheck();
    await railFrame.locator(".hrq-queue-wait").waitFor({ state: "detached" });
    await waitingBox.check();
    await railFrame.locator(".hrq-queue-wait").waitFor();
    await remount.keyboard.press("Escape");
    await remount.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.deepEqual(await said(railFrame), [BOTH_SHORT], "after toggling Waiting runs back on, rail keeps compact 1-line fit");
    assert.equal(await railFrame.locator(".hrq-queue-wait").getAttribute("title"), BOTH, "after toggling Waiting runs back on, hover keeps full text");
    await whole(railFrame, "Waiting runs toggle off/on", ["4 CPU", "4 GB", "3.36 CPU", "1.2 GB"]);
    await remount.close();
  }

  // Same-kind reading that shrinks from shortened wording back into full wording expands cleanly and drops title.
  {
    const expand = await draw({
      runs: [...RUNNING, ...waiting(demand(3, 125.75))],
      width: { rail: 300, list: 800 },
      flags: { totalGb: 256, memoryUsedGb: 127.63, idleFraction: 0.5 },
    });
    const railFrame = expand.locator("#rail");
    assert.deepEqual(await said(railFrame), ["Next run needs 125.75 GB, 100.97 GB free"], "wide memory figures shorten at 300 px");
    assert.equal(await railFrame.locator(".hrq-queue-wait").getAttribute("title"), "Next run needs 125.75 GB, 100.97 GB is free for runs");
    await whole(railFrame, "wide memory figures shortened at 300 px", ["125.75 GB", "100.97 GB"]);
    await expand.evaluate(([key, line]) => window.queueStore.set(key, line), [LINE_KEY, { at: start, runs: [...RUNNING, ...waiting(demand(3, 4))] }]);
    await expand.evaluate(() => window.setResources(228.5, 0.5));
    await expand.waitForFunction(() => document.querySelector("#rail .hrq-queue-wait")?.textContent?.includes("is free for runs"));
    await expand.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.equal(await railFrame.locator(".hrq-queue-wait").getAttribute("title"), null, "shrinking same-kind reading restores full text without title");
    await whole(railFrame, "shrinking same-kind reading expands back to full", ["4 GB"]);
    await expand.close();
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
      assert.deepEqual(await said(frame), [surface === "rail" ? BOTH_SHORT : BOTH], `${at}, ${surface}`);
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
  assert.deepEqual(await said(rail), [BOTH_SHORT], "checking on the rail shows the line");
  assert.deepEqual(await said(list), [], "the full list keeps its own setting");
  assert.equal((await saved("rail")).showQueueWait, true);
  await page.keyboard.press("Escape");
  await shot(page, "rail", "enabled");
  await list.getByRole("button", { name: "Customize" }).click();
  const customize = list.getByRole("region", { name: "Customize queue display" });
  await customize.getByRole("tab", { name: "Full list" }).click();
  const listSwitch = customize.getByRole("checkbox", { name: /What the queue waits for/ });
  assert.equal(await listSwitch.isChecked(), false, "the full list starts with it off");
  await shot(page, "list", "customize");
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
  console.log("queue wait line: starts off per surface, stays strictly on one line when on across four views, dark and light, down to 232 px inner rail width, and hides otherwise.");
} finally {
  await browser.close();
}
