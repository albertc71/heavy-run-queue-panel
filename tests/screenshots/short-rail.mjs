import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { LINE_KEY, startOrder } from "../../line.ts";
import { PACE_KEY } from "../../words.ts";
import { LIGHT } from "./light-theme.mjs";
import { longQueue } from "./long-queue.mjs";

// Asked for: on the rail, in every view, only the waiting tasks that fit show, never fewer than the next one; the task on
// screen, when further down, takes the last row with its place in line. "Show N more tasks" (runs, when a row is a run)
// opens the rest in the same list, in starting order, and "Show fewer" closes it from the heading or the list's end. When
// one row would be hidden and fits where the link is, it shows instead. The rows that open under a clicked link's
// resting pointer show no details until it moves. The full list is unchanged. Focus moves to the
// first added row, and back to the link, and is never dropped when the link goes. The count settles without flicker or
// loop. A task's other runs open under its row without cutting it.
// The rule checked at every rail height named below: the rows shown plus the link's number are all the waiting rows.
// The page is the rail's frame here: its height is the room, as the app gives it to a panel that fills its rail.
// node short-rail.mjs [pictures] also saves what it draws.
const outputDir = process.argv[2];
if (outputDir) await mkdir(outputDir, { recursive: true });

const start = Date.parse("2025-01-01T17:15:00Z");
const long = longQueue(start);
const priorities = new Map(long.board.map((task) => [task.key, task.priority]));
const VIEWS = ["zen", "room", "tiles", "timeline"];
const TASK_VIEWS = ["zen", "room"];
const running = long.runs.filter((run) => run.state === "running");
const queued = long.runs.filter((run) => run.state === "waiting");
/** The long queue with only its first `count` waiting runs. */
const runsOf = (count) => [...running, ...queued.slice(0, count)];
/** The waiting rows a view draws for these runs, in starting order: each task's first run, or every run. */
function rowsOf(view, runs) {
  const inLine = startOrder(runs, (id) => priorities.get(id)).waiting;
  if (!TASK_VIEWS.includes(view)) return inLine;
  return inLine.filter((run, index) => inLine.findIndex((other) => other.taskId === run.taskId) === index);
}
// The task furthest from the start of the line, and its first run's place.
const all = startOrder(long.runs, (id) => priorities.get(id)).waiting;
const LATE = rowsOf("zen", long.runs).at(-1).taskId;
const PLACE = all.findIndex((run) => run.taskId === LATE) + 1;
const PLACE_WORDS = `${PLACE}${[11, 12, 13].includes(PLACE % 100) ? "th" : ["th", "st", "nd", "rd"][PLACE % 10] ?? "th"} in line`;
assert.ok(PLACE > 60, `the late task starts ${PLACE_WORDS}`);
// Every height a crowded rail has and some a roomy one has, so that each place where one more row fits is crossed.
const HEIGHTS = { from: 240, to: 760 };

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
  const settle = (page) => page.evaluate(async () => {
    for (let frame = 0; frame < 3; frame++) await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
  });
  /** Gives the rail another height, and waits until the panel has been told: the page reads the new height before that. */
  const resize = async (page, height, width = page.viewportSize().width) => {
    if (page.viewportSize().height === height && page.viewportSize().width === width) return;
    await page.evaluate(() => { window.resized = new Promise((done) => window.addEventListener("resize", done, { once: true })); });
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.resized);
    await settle(page);
  };
  const draw = async (view, { waiting = 152, height = 480, theme = "dark", at = start } = {}) => {
    const page = await browser.newPage({ viewport: { width: 320, height }, deviceScaleFactor: outputDir ? 2 : 1, locale: "en-US", timezoneId: "UTC", offline: true });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date(start));
    await page.setContent('<main id="root"></main>');
    await page.evaluate((saved) => { window.initialStore = saved; }, { [LINE_KEY]: { at, runs: runsOf(waiting) }, view: { view, where: "both" }, [PACE_KEY]: { seconds: 0.01 } });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    // The frame holds the panel alone: the rail's heading and padding are the app's, around it, and menus and details are
    // placed against the frame. The app gives a panel its own line height, which sets how high each line is.
    await page.addStyleTag({ content: "html, body { margin: 0; padding: 0 } html #rail { flex: 1; min-width: 0; width: auto; border: 0; padding: 0; border-radius: 0 } #rail > header { display: none } html #rail section { transform: none; overflow: visible } html:root { line-height: 1.55 }" });
    if (theme === "light") await page.addStyleTag({ content: LIGHT });
    await page.evaluate((tasks) => window.setBoard(tasks), long.board);
    await page.locator("#rail .hrq-sec-head").filter({ hasText: "Waiting" }).waitFor();
    await page.locator("#rail .hrq-key").first().waitFor();
    await settle(page);
    // The panel ends 1.5 px short of the frame's usable width, which leaves room for the focus rings at its edge.
    assert.equal(await page.locator("#rail .hrq").evaluate((panel) => Math.round(document.documentElement.clientWidth - panel.getBoundingClientRect().width)), 2, `${view}: the panel fills its frame`);
    return page;
  };

  /** What the rail shows of the waiting line, and whether one row more would also have fitted. */
  const read = (page) => page.evaluate(() => {
    const panel = document.querySelector("#rail .hrq");
    const rows = [...panel.querySelectorAll('button[data-block-key][aria-label*=". Waiting for "]')];
    const drawn = rows.filter((row) => row.getClientRects().length);
    const link = panel.querySelector(".hrq-wait-more");
    const says = link?.getClientRects().length ? link.textContent : null;
    const fits = () => document.scrollingElement.scrollHeight <= window.innerHeight;
    const fitted = fits();
    let oneMore = false;
    // The waiting list is the last of these in every view; Tiles has the running ones in a list of their own.
    const list = [...panel.querySelectorAll(".hrq-zen-waits, .hrq-waits, .hrq-tiles, .hrq-tl-waits")].at(-1);
    const left = says && link.getAttribute("aria-expanded") === "false" ? [...list.children].filter((child) => child.hasAttribute("data-cut")) : [];
    if (left.length) {
      // The only row left out may take the link's place.
      if (left.length === 1) link.setAttribute("data-cut", "");
      left[0].removeAttribute("data-cut");
      oneMore = fits();
      left[0].setAttribute("data-cut", "");
      link.removeAttribute("data-cut");
    }
    return { keys: rows.map((row) => row.dataset.blockKey), drawn: drawn.map((row) => row.dataset.blockKey), says, fitted, oneMore, left: left.length };
  });
  const more = (says) => says === null ? 0 : Number(/^Show (\d+) more (?:task|run)s?$/.exec(says)?.[1]);

  /** The rule and the fit, for a closed list of `total` rows with the row `open` (-1: none) on screen. */
  const check = async (page, view, total, open, at) => {
    const seen = await read(page);
    assert.equal(seen.drawn.length + more(seen.says), total, `${at}: ${seen.drawn.length} rows and the link "${seen.says}" for ${total} waiting`);
    const moved = open >= 0 && open >= seen.drawn.length - 1 && seen.drawn.at(-1) === seen.keys[open];
    const top = seen.drawn.length - (moved ? 1 : 0);
    assert.deepEqual(seen.drawn.slice(0, top), seen.keys.slice(0, top), `${at}: the rows shown are the first in line`);
    if (total) assert.ok(top >= 1, `${at}: the next one shows`);
    if (open >= 0) assert.ok(seen.drawn.includes(seen.keys[open]), `${at}: the task on screen shows`);
    if (seen.says !== null) assert.equal(seen.says.includes(TASK_VIEWS.includes(view) ? "task" : "run"), true, `${at}: ${seen.says}`);
    if (seen.drawn.length > (moved ? 2 : 1)) assert.equal(seen.fitted, true, `${at}: the rail scrolls with ${seen.drawn.length} rows shown`);
    if (seen.says !== null) assert.ok(seen.left > 0, `${at}: the rows left out are found`);
    assert.equal(seen.oneMore, false, `${at}: one more row would fit beside "${seen.says}"`);
    assert.equal(await page.locator(".hrq-tip").count(), 0, `${at}: no details open by themselves`);
    return seen;
  };

  for (const view of VIEWS) {
    const counts = [];
    for (const waiting of [0, 1, 2, 6, 152]) {
      const total = rowsOf(view, runsOf(waiting)).length;
      const page = await draw(view, { waiting });
      const shown = new Set();
      // Six rows can all fit with nothing to spare, where anything reaching past the last one scrolls the rail.
      for (let height = HEIGHTS.from; height <= HEIGHTS.to; height += waiting >= 6 ? 1 : 4) {
        await resize(page, height);
        shown.add((await check(page, view, total, -1, `${view}, ${waiting} waiting, ${height} px`)).drawn.length);
      }
      counts.push(`${waiting} waiting: ${Math.min(...shown)} to ${Math.max(...shown)} rows`);
      await page.close();
    }
    console.log(`${view}, ${HEIGHTS.from} to ${HEIGHTS.to} px: ${counts.join("; ")}.`);
  }

  // The task on screen, far down the line: every height again, with its place in the last row.
  for (const view of VIEWS) {
    const rows = rowsOf(view, long.runs);
    const page = await draw(view);
    await page.evaluate((shownTaskId) => window.setView({ shownTaskId }), LATE);
    await settle(page);
    const open = rows.findIndex((run) => run.taskId === LATE);
    for (let height = HEIGHTS.from; height <= HEIGHTS.to; height += 3) {
      await resize(page, height);
      const at = `${view}, task on screen ${PLACE_WORDS}, ${height} px`;
      const seen = await check(page, view, rows.length, open, at);
      const last = page.locator(`#rail [data-block-key="${seen.drawn.at(-1)}"]`);
      assert.equal(seen.drawn.at(-1), seen.keys[open], `${at}: it takes the last row`);
      const place = page.locator("#rail .hrq-place").filter({ visible: true });
      assert.deepEqual(await place.allInnerTexts(), [PLACE_WORDS], `${at}: its place`);
      assert.match(await last.getAttribute("aria-label"), new RegExp(`\\. ${PLACE_WORDS}$`), `${at}: its spoken place`);
    }
    // Opened, the list has it at its own place, which the order says.
    await page.locator("#rail .hrq-wait-more").click();
    await settle(page);
    const seen = await read(page);
    assert.deepEqual(seen.drawn, seen.keys, `${view}: opened, every row is drawn`);
    assert.equal(seen.drawn.length, rows.length, view);
    assert.equal(await page.locator("#rail .hrq-place").count(), 0, `${view}: opened, no row names its place`);
    // Near the top of the line it moves nowhere.
    await page.locator("#rail .hrq-wait-more").click();
    await page.evaluate((shownTaskId) => window.setView({ shownTaskId }), rows[0].taskId);
    await settle(page);
    await check(page, view, rows.length, 0, `${view}: the next task on screen`);
    assert.equal(await page.locator("#rail .hrq-place").count(), 0, `${view}: the next task needs no place`);
    await page.close();
  }
  console.log(`The task on screen, ${PLACE_WORDS}, took the last row in every view and height, and its own place when opened.`);

  // Opening and closing, by pointer and keyboard, with focus following.
  for (const view of VIEWS) {
    const rows = rowsOf(view, long.runs);
    const page = await draw(view);
    const link = page.locator("#rail .hrq-wait-more");
    const heading = page.locator("#rail .hrq-sec-head").getByRole("button", { name: "Show fewer" });
    const closed = await check(page, view, rows.length, -1, view);
    const focused = () => page.evaluate(() => document.activeElement?.dataset.blockKey ?? document.activeElement?.className);
    const byPointer = [() => link.click(), () => heading.click(), true];
    const byKeys = [async () => { await link.focus(); await page.keyboard.press("Enter"); }, async () => { await link.focus(); await page.keyboard.press(" "); }, false];
    for (const [press, close, pointer] of [byPointer, byKeys]) {
      await press();
      await settle(page);
      // The rows move under a clicked link's resting pointer; the browser says so, to the panel too, only after a moment.
      if (pointer) await page.waitForFunction(() => !document.querySelector("#rail .hrq-wait-more:hover"));
      await settle(page);
      const opened = await read(page);
      assert.deepEqual(opened.drawn, opened.keys, `${view}: every row is drawn`);
      // Keys of run rows are "run:<id>"; a task's row carries its first run's.
      assert.deepEqual(opened.drawn, rows.map((run) => `run:${run.id}`), `${view}: in starting order`);
      assert.equal(await focused(), opened.keys[closed.drawn.length], `${view}: focus is on the first added row`);
      assert.equal(await page.locator(".hrq-tip").count(), 0, `${view}: opening shows no details`);
      assert.equal(await link.innerText(), "Show fewer", `${view}: the list's end closes it`);
      assert.equal(await link.getAttribute("aria-expanded"), "true", view);
      assert.equal(await heading.count(), 1, `${view}: so does the heading`);
      assert.equal(await page.evaluate(() => document.scrollingElement.scrollHeight > window.innerHeight), true, `${view}: the rail scrolls to the rest`);
      // A reading of the queue leaves it open.
      await page.evaluate(([key, value]) => window.queueStore.set(key, value), [LINE_KEY, { at: start, runs: long.runs }]);
      await settle(page);
      assert.equal((await read(page)).drawn.length, rows.length, `${view}: still open after a reading`);
      if (pointer) {
        // Once it moves, entering a row shows its details as ever.
        const under = await page.evaluate(() => document.querySelector("#rail button[data-block-key]:hover")?.dataset.blockKey);
        await page.locator(`#rail [data-block-key="${opened.keys.find((key) => key !== under)}"]`).hover();
        await page.locator(".hrq-tip").waitFor();
        await page.mouse.move(0, 0);
        await page.locator(".hrq-tip").waitFor({ state: "detached" });
      }
      await close();
      await settle(page);
      assert.equal((await read(page)).drawn.length, closed.drawn.length, `${view}: closed again`);
      assert.match(await focused(), /hrq-wait-more/, `${view}: focus is back on the link`);
      assert.equal(await heading.count(), 0, view);
    }

    // Another queue is counted again; a reading that only moves the computer's numbers cuts no row anew.
    await page.mouse.move(0, 0);
    await page.evaluate(([key, value]) => window.queueStore.set(key, value), [LINE_KEY, { at: start, runs: runsOf(6) }]);
    await settle(page);
    await check(page, view, rowsOf(view, runsOf(6)).length, -1, `${view}: the queue fell to 6 runs`);
    await page.evaluate(() => {
      window.cuts = 0;
      new MutationObserver((changes) => { window.cuts += changes.length; })
        .observe(document.querySelector("#rail"), { subtree: true, attributes: true, attributeFilter: ["data-cut", "data-moved"] });
    });
    const totals = () => page.locator("#rail .hrq-total-value").allTextContents().then(String);
    for (const used of [9.5, 10.5, 12.5]) {
      const before = await totals();
      await page.evaluate((used) => window.setResources(used, 0.35), used);
      await page.waitForFunction((before) => String([...document.querySelectorAll("#rail .hrq-total-value")].map((value) => value.textContent)) !== before, before);
      await settle(page);
    }
    assert.equal(await page.evaluate(() => window.cuts), 0, `${view}: a reading that leaves the rows as they are cuts none anew`);

    // The full list lists every row and has no link.
    await page.evaluate(([key, value]) => window.queueStore.set(key, value), [LINE_KEY, { at: start, runs: long.runs }]);
    await page.addStyleTag({ content: "#rail > header { display: block }" });
    await page.locator("#rail").getByRole("button", { name: "Show details" }).click();
    await page.locator('#list button[data-block-key][aria-label*=". Waiting for "]').first().waitFor();
    await settle(page);
    const list = page.locator("#list");
    assert.equal(await list.locator('button[data-block-key][aria-label*=". Waiting for "]').filter({ visible: true }).count(), rows.length, `${view}: the full list draws every row`);
    assert.equal(await list.locator(".hrq-wait-more").count(), 0, `${view}: and no link`);
    await page.close();
  }
  console.log("Opening and closing kept every view's order and focus; a new reading cut no row anew, and the full list listed all.");

  // What changes under a short list.
  const setLine = async (page, runs) => {
    await page.evaluate(([key, value]) => window.queueStore.set(key, value), [LINE_KEY, { at: start, runs }]);
    await settle(page);
  };
  const shownKeys = async (page) => (await read(page)).drawn;
  const focusedKey = (page) => page.evaluate(() => document.activeElement?.dataset.blockKey);
  for (const view of VIEWS) {
    const rows = rowsOf(view, long.runs);
    const firstOf = (runs) => `run:${rowsOf(view, runs)[0].id}`;

    // The line falls to the one run that was furthest down it, whose row was cut.
    let page = await draw(view);
    await setLine(page, [...running, rows.at(-1)]);
    await check(page, view, 1, -1, `${view}: one run left, from the end of the line`);
    await page.close();

    // The link goes while it has keyboard focus: the rail grows until every row fits.
    page = await draw(view, { waiting: 6, height: 240 });
    await page.locator("#rail .hrq-wait-more").focus();
    await resize(page, 900);
    await check(page, view, rowsOf(view, runsOf(6)).length, -1, `${view}: every row fits`);
    assert.equal(await focusedKey(page), firstOf(runsOf(6)), `${view}: the link's focus went to the first row`);
    await page.close();

    // Closing an opened list on a line that has just become short enough to fit whole.
    page = await draw(view);
    await page.locator("#rail .hrq-wait-more").click();
    await settle(page);
    await page.evaluate(([key, value]) => {
      document.querySelector("#rail .hrq-wait-more").click();
      window.queueStore.set(key, value);
    }, [LINE_KEY, { at: start, runs: runsOf(2) }]);
    await settle(page);
    await check(page, view, rowsOf(view, runsOf(2)).length, -1, `${view}: closed on two runs`);
    assert.equal(await focusedKey(page), firstOf(runsOf(2)), `${view}: closing left focus on the first row`);
    await page.close();

    // The heading's "Show fewer" stays on the heading's first line, and its summary is split on neither side of it.
    page = await draw(view);
    await page.locator("#rail .hrq-wait-more").click();
    // 244 px is the app's rail; 232 px leaves room for its 12 px scrollbar.
    for (const width of [320, 244, 232]) {
      await resize(page, 480, width);
      const heading = page.locator("#rail .hrq-sec-head").filter({ hasText: "Waiting" });
      const [label, button] = [await heading.locator(".micro").boundingBox(), await heading.getByRole("button", { name: "Show fewer" }).boundingBox()];
      assert.ok(button.y < label.y + label.height, `${view}, ${width} px wide: Show fewer is ${button.y - label.y} px under its label`);
      const summary = await heading.locator(".hrq-sec-order").boundingBox();
      assert.ok(summary.height < 1.5 * label.height, `${view}, ${width} px wide: the summary takes ${summary.height} px`);
    }
    await page.close();

    // A stale reading's note ends the panel, margin and all.
    page = await draw(view, { at: start - 3_600_000 });
    await page.locator("#rail .hrq > .hrq-note").last().waitFor();
    await settle(page);
    for (let height = 360; height <= 480; height += 1) {
      await resize(page, height);
      await check(page, view, rows.length, -1, `${view}, stale reading, ${height} px`);
    }
    await page.close();

    // A wider rail can take rows without changing how high the shown ones are.
    page = await draw(view);
    for (let width = 320; width <= 640; width += 4) {
      await resize(page, 480, width);
      await check(page, view, rows.length, -1, `${view}, ${width} px wide`);
    }
    await page.close();
  }

  // A cut task loses its other run, and with it what made its row higher.
  for (const view of TASK_VIEWS) {
    const page = await draw(view);
    const rows = rowsOf(view, long.runs);
    const inLine = startOrder(long.runs, (id) => priorities.get(id)).waiting;
    let lost = 0;
    for (let height = 360; height <= 700; height += 2) {
      await resize(page, height);
      const next = rows[(await shownKeys(page)).length];
      const others = inLine.filter((run) => run.taskId === next.taskId && run !== next);
      if (others.length) lost++;
      await setLine(page, long.runs.filter((run) => !others.includes(run)));
      await check(page, view, rows.length, -1, `${view}, ${height} px, the next task down to one run`);
      await setLine(page, long.runs);
    }
    assert.ok(lost, `${view}: at some height the next task had other runs`);
    await page.close();
  }

  // Opening a task's other runs cuts no row: the rail scrolls to them.
  for (const view of TASK_VIEWS) {
    // Tall enough to show a task with several runs.
    const page = await draw(view, { height: 640 });
    const tasks = () => page.evaluate(() => [...document.querySelectorAll("#rail .hrq-task")]
      .filter((task) => task.getClientRects().length).map((task) => task.querySelector("[data-block-key]").dataset.blockKey));
    const closed = await tasks();
    const toggle = page.locator("#rail .hrq-task .hrq-runs-toggle").filter({ visible: true }).last();
    await toggle.focus();
    const unchanged = async (when) => {
      await settle(page);
      assert.deepEqual(await tasks(), closed, `${view}: ${when}`);
    };
    await page.keyboard.press("Enter");
    await unchanged("runs opened");
    assert.equal(await toggle.getAttribute("aria-expanded"), "true", view);
    assert.equal(await page.evaluate(() => document.activeElement?.className.includes("hrq-runs-toggle")), true, `${view}: focus stays on the runs button`);
    assert.equal(await page.evaluate(() => document.scrollingElement.scrollHeight > window.innerHeight), true, `${view}: the rail scrolls to them`);
    await page.locator("#rail .hrq-wait-more").click();
    await settle(page);
    await page.locator("#rail .hrq-wait-more").click();
    await unchanged("the list opened and closed with a task's runs open");
    await toggle.click();
    await unchanged("runs closed again");
    await page.close();
  }

  // On a narrow rail the place in line can take a line of its own, which starts where the ask does.
  {
    const page = await draw("zen");
    await page.evaluate((shownTaskId) => window.setView({ shownTaskId }), LATE);
    await settle(page);
    let wrapped = 0;
    for (let width = 320; width >= 200; width -= 4) {
      await resize(page, 480, width);
      const [ask, place] = await page.locator("#rail [data-moved] .hrq-zen-use > *").evaluateAll((parts) => parts.map((part) => part.getBoundingClientRect().toJSON()));
      if (place.top < ask.bottom - 1) continue;
      wrapped++;
      assert.equal(place.left, ask.left, `${width} px wide: the wrapped place is indented`);
    }
    assert.ok(wrapped, "the place wraps at some width");
    await page.close();
  }
  console.log("A drained or widened line, a stale note, an opened task and a narrow rail all kept the short list right.");

  // The rail is only as tall as its room, so a header menu taller than that scrolls inside itself.
  for (const name of ["Choose how often to check", "Choose how runs are shown"]) {
    const page = await draw("zen", { height: 260 });
    await page.locator(`#rail > header button[aria-label="${name}"]`).dispatchEvent("click");
    const menu = page.locator("#rail .hrq-pace");
    await menu.waitFor();
    await settle(page);
    const last = menu.locator("button, input, label").last();
    await last.scrollIntoViewIfNeeded();
    const [box, end] = [await menu.boundingBox(), await last.boundingBox()];
    assert.ok(box.y >= 0 && box.y + box.height <= 260, `${name}: the menu ends at ${box.y + box.height} px in a 260 px rail`);
    assert.ok(end.y + end.height <= box.y + box.height + 0.5, `${name}: its last control is out of reach`);
    await page.close();
  }

  if (outputDir) {
    for (const view of VIEWS) {
      for (const theme of ["dark", "light"]) {
        for (const [room, height] of [["crowded", 480], ["roomy", 900]]) {
          const page = await draw(view, { height, theme });
          await page.screenshot({ path: join(outputDir, `${view}-${theme}-${room}.png`), animations: "disabled" });
          await page.close();
        }
      }
      for (const waiting of [0, 1, 6]) {
        const page = await draw(view, { waiting, height: 620 });
        await page.screenshot({ path: join(outputDir, `${view}-${waiting}-waiting.png`), animations: "disabled" });
        await page.close();
      }
      const page = await draw(view);
      await page.evaluate((shownTaskId) => window.setView({ shownTaskId }), LATE);
      await settle(page);
      await page.screenshot({ path: join(outputDir, `${view}-on-screen.png`), animations: "disabled" });
      await page.locator("#rail .hrq-wait-more").click();
      await settle(page);
      await page.screenshot({ path: join(outputDir, `${view}-opened-top.png`), animations: "disabled" });
      await page.evaluate(() => window.scrollTo(0, document.scrollingElement.scrollHeight));
      await page.screenshot({ path: join(outputDir, `${view}-opened-end.png`), animations: "disabled" });
      await page.close();
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
