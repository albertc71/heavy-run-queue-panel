import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { LINE_KEY, startOrder } from "../../line.ts";
import { age, ask1, gbValue, round2 } from "../../words.ts";
import { LIGHT } from "./light-theme.mjs";
import { longQueue } from "./long-queue.mjs";

// Asked for: a long line reads as tasks. In Zen and the Room map, on the rail and in the full list, a task has one
// waiting row, at its first run's place and with that run's ask and wait; a button of its own, "N runs", opens each run's
// place in line, CPU, memory and wait, by keyboard too. Pressing a row still pins its details. The heading counts the
// tasks. "One row per task" starts on, per surface. The full list's Zen rows line up in columns, and the Room map drops
// its reason column; "What the queue waits for" starts off and shows what the next run lacks when enabled (queue-wait.mjs owns its cases).
// Tiles and the Timeline keep a shape per run. Proved dark and light, at 320 and 800 px wide.
// node task-rows.mjs [pictures] also saves what it draws.
const outputDir = process.argv[2];
if (outputDir) await mkdir(outputDir, { recursive: true });

const start = Date.parse("2025-01-01T17:15:00Z");
const { runs: queued, board } = longQueue(start);
// The sample panel has live readings for runs "a" and "b", so the two running runs take those names.
const runs = queued.map((run) => ({ ...run, id: { r0: "a", r1: "b" }[run.id] ?? run.id }));
const priorities = new Map(board.map((task) => [task.key, task.priority]));
// start-order.test.mjs owns the order itself; here it is the input the rows are read against.
const inLine = startOrder(runs, (id) => priorities.get(id)).waiting;
inLine[0].block = { at: start - 3 * 60_000, free: { cpu: 9, memoryBytes: 2 ** 31 } };
// The first run asks 3 processors and 3.71 GB, and 3.36 processors are free for runs. The running runs hold 10 GB and
// other apps 4.2 GB of 16 GB, and of the 1.8 GB left 1.6 GB is kept back, so memory alone is short.
const LACKS = "Next run needs 3.71 GB, 0.2 GB is free for runs";
const ofTask = new Map();
inLine.forEach((run, ahead) => ofTask.set(run.taskId, [...ofTask.get(run.taskId) ?? [], { run, ahead }]));
const TASKS = [...ofTask.keys()];
const SEVERAL = TASKS.filter((key) => ofTask.get(key).length > 1);
assert.deepEqual([inLine.length, TASKS.length, Math.max(...[...ofTask.values()].map((list) => list.length))], [152, 60, 18]);
// A task whose runs are far enough apart in the line that their places differ, and near its top.
const OPENED = SEVERAL.find((key) => ofTask.get(key).length === 4);
const MOST = SEVERAL.find((key) => ofTask.get(key).length === 18);
const place = (ahead) => ahead === 0 ? "Next in line" : `${ahead + 1}${[11, 12, 13].includes((ahead + 1) % 100) ? "th" : ["th", "st", "nd", "rd"][(ahead + 1) % 10] ?? "th"} in line`;

// A long wait is the widest thing a row ends in. Every wait shifts alike, so the line keeps its order.
const LONG = runs.map((run) => run.state === "waiting" ? { ...run, joined: run.joined - 130 * 3_600_000 } : run);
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
  const draw = async (view, { display = {}, width = { rail: 320, list: 800 }, queue = runs, theme = "dark" } = {}) => {
    // Tall enough for the rail to list every waiting row, not only those a shorter rail would fit.
    const page = await browser.newPage({ viewport: { width: 1200, height: 4000 }, deviceScaleFactor: outputDir ? 2 : 1, locale: "en-US", timezoneId: "UTC", offline: true });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date(start));
    await page.setContent('<main id="root"></main>');
    await page.evaluate((saved) => { window.initialStore = saved; }, {
      [LINE_KEY]: { at: start, runs: queue }, view: { view, where: "both" }, ...display,
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.addStyleTag({ content: `html #rail { width: ${width.rail}px } html #list { width: ${width.list}px }` });
    if (theme === "light") await page.addStyleTag({ content: LIGHT });
    await page.locator("#rail").getByRole("button", { name: "Show details" }).click();
    await page.evaluate((tasks) => window.setBoard(tasks), board);
    await page.locator("#list button[data-block-key]").first().waitFor();
    await page.evaluate(() => new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 0)));
    return page;
  };
  /** The Waiting heading, whose label and summary must each read whole on one line, and by default beside each other. */
  const heading = async (frame, at, { beside = true } = {}) => {
    const head = await frame.locator(".hrq-sec-head").filter({ hasText: "Waiting" }).evaluate((element) => {
      const lines = (node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const words = [...range.getClientRects()];
        const box = element.getBoundingClientRect();
        return {
          one: Math.max(...words.map((word) => word.top)) < Math.min(...words.map((word) => word.bottom)),
          inside: words.every((word) => word.left >= box.left - 0.5 && word.right <= box.right + 0.5),
        };
      };
      return {
        says: element.textContent.replace(/\s+/g, " ").trim(),
        parts: [...element.children].map(lines),
        both: lines(element),
      };
    });
    assert.ok(head.parts.every((part) => part.one && part.inside), `${at}: the heading splits or cuts a part: ${head.says}`);
    if (beside) assert.equal(head.both.one, true, `${at}: the heading takes two lines: ${head.says}`);
    return head.says;
  };
  /** What is wrong with where a surface's waiting rows and their buttons are drawn. */
  const faults = (frame) => frame.evaluate((root) => {
    const found = [];
    const words = (element) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const boxes = [];
      while (walker.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(walker.currentNode);
        boxes.push(...range.getClientRects());
      }
      return boxes;
    };
    for (const button of root.querySelectorAll(".hrq-runs-toggle")) {
      const box = button.getBoundingClientRect();
      const row = button.previousElementSibling;
      const name = button.getAttribute("aria-label");
      if (words(row).some((word) => box.left < word.right - 0.5 && box.right > word.left + 0.5 && box.top < word.bottom - 0.5 && box.bottom > word.top + 0.5)) found.push(`${name} covers words`);
      // The rail's Zen row keeps room for the button beside its second line, however long that line grows.
      const ask = row.querySelector(".hrq-zen-use");
      if (ask && ask.getBoundingClientRect().right - parseFloat(getComputedStyle(ask).paddingRight) > box.left + 0.5) found.push(`${name} has no room beside the ask`);
    }
    for (const row of root.querySelectorAll('button[data-block-key][aria-label*=". Waiting for "]')) {
      const end = row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight);
      for (const cell of row.querySelectorAll(":scope > span, .hrq-key")) {
        if (!cell.getClientRects().length) continue;
        const clipped = cell.scrollWidth > cell.clientWidth + 1 && getComputedStyle(cell).display !== "inline" && !cell.matches(".hrq-wait-task, .hrq-zen-main");
        if (clipped || cell.getBoundingClientRect().right > end + 0.5) found.push(`cut: ${cell.textContent}`);
      }
    }
    for (const task of root.querySelectorAll(".hrq-task")) {
      const ends = new Set([...task.querySelectorAll(".hrq-queued-ask")].map((ask) => Math.round(ask.getBoundingClientRect().right)));
      if (ends.size > 1) found.push(`one task's asks end at ${[...ends]}`);
    }
    const section = root.querySelector("section");
    if (section.scrollWidth > section.clientWidth + 1) found.push("scrolls sideways");
    return found;
  });
  /** Opens a task with four runs and the one with the most, whose button is the widest. */
  const openTwo = async (frame) => {
    for (const key of [OPENED, MOST]) await frame.getByRole("button", { name: `${ofTask.get(key).length} runs of ${key}` }).click();
  };
  /** What each waiting row shows, top down: its task and its ask and wait, in words. */
  const rows = (frame) => frame.evaluate((root) => [...root.querySelectorAll("button[data-block-key]")]
    .filter((row) => row.getAttribute("aria-label").includes(". Waiting for "))
    .map((row) => ({
      key: row.querySelector(".hrq-key")?.textContent ?? "",
      place: row.querySelector(".hrq-queued-place")?.textContent ?? "",
      cells: row.classList.contains("hrq-wait-row")
        ? [...row.children].slice(1).filter((cell) => !cell.classList.contains("hrq-wait-runs")).map((cell) => cell.textContent)
        : [row.querySelector(".hrq-queued-ask, .hrq-zen-use").textContent, row.querySelector(".hrq-zen-age").textContent],
    })));
  const cells = (run, view, surface) => {
    const waited = age(start - run.joined);
    const one = [ask1(run.demand.cpu), ask1(run.demand.memoryBytes / 2 ** 30)];
    if (view === "zen" && surface === "rail") return [`asks ${one[0]} CPU · ${one[1]} GB`, waited];
    const ask = view === "zen" ? one : [String(round2(run.demand.cpu)), String(gbValue(run.demand.memoryBytes))];
    return [...ask, waited];
  };
  const focused = (page) => page.evaluate(() => ({ name: document.activeElement.getAttribute("aria-label"), expanded: document.activeElement.getAttribute("aria-expanded") }));
  const shot = async (page, surface, name) => {
    if (!outputDir) return;
    const frame = page.locator(`#${surface}`);
    await frame.locator(".hrq-sec-head").filter({ hasText: "Waiting" }).evaluate((element) => element.scrollIntoView({ block: "start" }));
    const box = await frame.boundingBox();
    await page.screenshot({ path: join(outputDir, `${name}-${surface}.png`), animations: "disabled", clip: { x: box.x, y: 0, width: box.width, height: 700 } });
  };

  for (const view of ["zen", "room"]) {
    const page = await draw(view);
    for (const surface of ["rail", "list"]) {
      const at = `${view} on the ${surface}`;
      const frame = page.locator(`#${surface}`);
      assert.equal(await heading(frame, at), "Waiting 152· 60 tasks, next on top, can change", at);
      const drawn = await rows(frame);
      assert.deepEqual(drawn.map((row) => row.key), TASKS, `${at}: one row a task, at its first run's place`);
      assert.deepEqual(drawn.map((row) => row.cells), TASKS.map((key) => cells(ofTask.get(key)[0].run, view, surface)), `${at}: each row shows its first run's ask and wait`);
      const toggles = frame.locator(".hrq-runs-toggle");
      assert.deepEqual(await toggles.evaluateAll((list) => list.map((button) => [button.textContent, button.getAttribute("aria-label"), button.getAttribute("aria-expanded")])),
        SEVERAL.map((key) => [`${ofTask.get(key).length} runs`, `${ofTask.get(key).length} runs of ${key}`, "false"]), `${at}: only a task with several runs has the button`);
      assert.equal(await frame.locator("button button").count(), 0, `${at}: no button inside a button`);
      assert.deepEqual(await faults(frame), [], at);
      await shot(page, surface, `${view}-closed`);

      // By keyboard: Tab from the task's row reaches its button, Enter opens it and Space closes it, and focus stays.
      const own = ofTask.get(OPENED);
      const row = frame.getByRole("button", { name: new RegExp(`^${OPENED}\\. .*Waiting for`) }).first();
      await row.focus();
      await page.keyboard.press("Tab");
      const name = `${own.length} runs of ${OPENED}`;
      assert.deepEqual(await focused(page), { name, expanded: "false" }, at);
      await page.keyboard.press("Enter");
      assert.deepEqual(await focused(page), { name, expanded: "true" }, at);
      const open = (await rows(frame)).filter((drawnRow) => drawnRow.place);
      assert.deepEqual(open.map((drawnRow) => drawnRow.place), own.map(({ ahead }) => place(ahead)), `${at}: each run's place in line`);
      assert.deepEqual(open.map((drawnRow) => drawnRow.cells), own.map(({ run }) => view === "zen" && surface === "rail"
        ? [`${ask1(run.demand.cpu)} CPU · ${ask1(run.demand.memoryBytes / 2 ** 30)} GB`, age(start - run.joined)]
        : cells(run, view, surface)), `${at}: each run's CPU, memory and wait`);
      assert.deepEqual(await faults(frame), [], `${at}, opened`);
      await shot(page, surface, `${view}-opened`);

      // Tab goes on to the runs; pressing one pins its details, which count the runs ahead of it.
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      const dialog = frame.getByRole("dialog");
      assert.match(await dialog.innerText(), new RegExp(`${own[1].ahead} runs are ahead\\.`), `${at}: the second run's details`);
      await dialog.getByRole("button", { name: "Open task" }).waitFor();
      // Closing the task takes that run's row away, and its details with it.
      await frame.getByRole("button", { name }).focus();
      await page.keyboard.press(" ");
      assert.deepEqual(await focused(page), { name, expanded: "false" }, at);
      assert.equal((await rows(frame)).length, TASKS.length, at);
      await dialog.waitFor({ state: "detached" });
      // The task's own row pins its first run's details.
      await row.click();
      assert.match(await frame.getByRole("dialog").innerText(), new RegExp(`${own[0].ahead} runs are ahead\\.`), `${at}: the row's details`);
      await page.keyboard.press("Escape");

      assert.deepEqual(await frame.locator(".hrq-queue-wait").allInnerTexts(), [], `${at}: wait line starts off`);
      if (view === "room") assert.doesNotMatch(await frame.getByRole("region", { name: "Waiting requests" }).innerText(), /ahead|Why it waits/, `${at}: no reason column`);
    }

    // Following the app's focus: the task on screen is edged on its row and on each of its opened runs, rows of other
    // projects fade with their button, and nothing moves.
    for (const surface of ["rail", "list"]) {
      const at = `${view} on the ${surface}`;
      const frame = page.locator(`#${surface}`);
      await frame.getByRole("button", { name: `${ofTask.get(OPENED).length} runs of ${OPENED}` }).click();
      const tops = () => frame.locator("button[data-block-key]").evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().top - button.closest("section").getBoundingClientRect().top));
      const before = await tops();
      await page.evaluate(([project, shownTaskId]) => window.setView({ focusedProjectId: project, shownTaskId }), [`project-${OPENED.split("-")[0]}`, OPENED]);
      await frame.locator(".hrq-edge").first().waitFor();
      assert.deepEqual(await frame.locator("button[data-block-key].hrq-edge .hrq-queued-place, button[data-block-key].hrq-edge .hrq-key").allInnerTexts(),
        [OPENED, ...ofTask.get(OPENED).map(({ ahead }) => place(ahead))], `${at}: the edge`);
      assert.deepEqual(await frame.locator(".hrq-runs-toggle.hrq-other").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label").split(" of ")[1])),
        SEVERAL.filter((key) => key.split("-")[0] !== OPENED.split("-")[0]), `${at}: the faded buttons`);
      assert.equal(await frame.locator(`button[aria-label^="${OPENED}."] svg`).count(), 1, `${at}: the priority mark`);
      const after = await tops();
      // The focus box above Running moves the whole list; the rows keep their places within it.
      assert.deepEqual(after.map((top) => Math.round(top - after[0])), before.map((top) => Math.round(top - before[0])), `${at}: no row moves`);
      await shot(page, surface, `${view}-focus`);
      await page.evaluate(() => window.setView({ focusedProjectId: null, shownTaskId: null }));
      await frame.locator(".hrq-edge").first().waitFor({ state: "detached" });
    }
    await page.close();
  }

  // The columns of the full list's tables, at the card's width and at the narrowest, in both themes, beside the rail at
  // its own width and narrowest.
  for (const theme of ["dark", "light"]) {
    for (const view of ["zen", "room"]) {
      for (const [width, grouped] of [[800, true], [800, false], [320, true], [320, false]]) {
        const rail = width === 800 ? 320 : 300;
        const page = await draw(view, { theme, width: { rail, list: width }, display: { "display.list": { oneRowPerTask: grouped } } });
        const frame = page.locator("#list");
        const side = page.locator("#rail");
        const at = `${view} at ${width}px, ${theme}, ${grouped ? "a row a task" : "a row a run"}`;
        assert.equal(await frame.locator(".hrq-wait-head").evaluate((head) => getComputedStyle(head).color), theme === "light" ? "rgb(108, 120, 145)" : "rgb(129, 144, 174)", `${at}: the theme`);
        assert.equal((await rows(frame)).length, grouped ? TASKS.length : inLine.length, at);
        assert.equal(await frame.locator(".hrq-runs-toggle").count(), grouped ? SEVERAL.length : 0, at);
        assert.equal(await heading(frame, at), grouped ? "Waiting 152· 60 tasks, next on top, can change" : "Waiting 152· next on top, can change", at);
        // The narrowest rail has no room for the summary beside its label.
        assert.equal(await heading(side, `${at}, the rail`, { beside: rail >= 320 }), "Waiting 152· 60 tasks, next on top, can change", at);
        assert.doesNotMatch(await frame.innerText(), /asks \d/, at);
        if (grouped) await openTwo(frame);
        await openTwo(side);
        const table = await frame.getByRole("region", { name: "Waiting requests" }).evaluate((root) => {
          const shownCells = (row) => [...row.children].filter((cell) => cell.getClientRects().length);
          const head = shownCells(root.querySelector(".hrq-wait-head"));
          const right = head.map((cell) => cell.getBoundingClientRect().right);
          const drift = [...root.querySelectorAll(".hrq-wait-row")].flatMap((row) => shownCells(row).slice(1)
            .map((cell, index) => Math.abs(cell.getBoundingClientRect().right - right[index + 1])));
          return { headings: head.map((cell) => cell.textContent), drift: Math.max(...drift) };
        });
        const wide = width >= 560;
        assert.deepEqual(table.headings, ["Asked for", ...wide && grouped ? ["Runs"] : [], "CPU", "RAM · GB", "Wait"], at);
        assert.ok(table.drift < 0.5, `${at}: a column is ${table.drift}px off its heading`);
        assert.deepEqual(await faults(frame), [], at);
        assert.deepEqual(await faults(side), [], `${at}, the rail at ${rail}px`);
        await shot(page, "list", `${view}-${width}-${theme}-${grouped ? "tasks" : "runs"}`);
        await shot(page, "rail", `${view}-${rail}-${theme}-${grouped ? "tasks" : "runs"}`);
        await page.close();
      }
    }
  }

  // After days in line, every wait still ends inside its row.
  for (const view of ["zen", "room"]) {
    const page = await draw(view, { queue: LONG, width: { rail: 300, list: 320 } });
    for (const surface of ["rail", "list"]) {
      const frame = page.locator(`#${surface}`);
      await openTwo(frame);
      assert.deepEqual(await faults(frame), [], `${view} on the ${surface}, long waits`);
      await shot(page, surface, `${view}-long-waits`);
    }
    await page.close();
  }

  // The longest summary, with its count of tasks, moves under its label.
  const unknown = await draw("zen", { width: { rail: 320, list: 320 } });
  await unknown.evaluate((tasks) => window.setBoard(tasks), board.filter((task) => task.key !== MOST));
  for (const surface of ["rail", "list"]) {
    const frame = unknown.locator(`#${surface}`);
    await frame.locator(".hrq-sec-order", { hasText: "priority unknown" }).waitFor();
    assert.equal(await heading(frame, `${surface}, one priority unknown`, { beside: false }), "Waiting 152· 60 tasks, priority unknown for 18, listed last", surface);
    await shot(unknown, surface, "zen-unknown");
  }
  await unknown.close();

  // Tiles and the Timeline draw a shape a run and count no tasks.
  for (const [view, shape, width] of ["tiles", "timeline"].flatMap((view) => [320, 800].map((width) => [view, view === "tiles" ? ".hrq-tile.wait" : ".hrq-tl-row .hrq-sg.wait", width]))) {
    const page = await draw(view, { width: { rail: 320, list: width } });
    for (const surface of ["rail", "list"]) {
      const frame = page.locator(`#${surface}`);
      await frame.locator(shape).nth(inLine.length - 1).waitFor({ state: "attached" });
      assert.equal(await frame.locator(".hrq-runs-toggle").count(), 0, `${view} on the ${surface}`);
      assert.equal(await heading(frame, `${view} on the ${surface}`), "Waiting 152· next on top, can change", `${view} on the ${surface}`);
    }
    await page.close();
  }

  // The option starts on for both surfaces. The rail's view menu turns it off for the rail alone, and the full list's
  // Customize for the full list.
  const page = await draw("zen");
  const rail = page.locator("#rail");
  const list = page.locator("#list");
  const untick = async (surface, inside, expected) => {
    const box = inside.getByRole("checkbox", { name: /^One row per task/ });
    assert.equal(await box.isChecked(), true, `${surface}: starts on`);
    await box.click();
    await page.waitForFunction(([id, count]) => [...document.querySelectorAll(`#${id} button[data-block-key]`)]
      .filter((row) => row.getAttribute("aria-label").includes(". Waiting for ")).length === count, [surface, expected[surface]]);
    for (const id of ["rail", "list"]) assert.equal((await rows(page.locator(`#${id}`))).length, expected[id], `after the ${surface}'s, on the ${id}`);
    assert.equal(await page.evaluate(async (key) => (await window.queueStore.get(key)).oneRowPerTask, `display.${surface}`), false);
  };
  await rail.getByRole("button", { name: "Choose how runs are shown" }).click();
  await rail.getByRole("tab", { name: "Rail" }).click();
  await untick("rail", rail, { rail: 152, list: 60 });
  await page.keyboard.press("Escape");
  await list.getByRole("button", { name: "Customize" }).click();
  const customize = list.getByRole("region", { name: "Customize queue display" });
  await customize.getByRole("tab", { name: "Full list" }).click();
  await untick("list", customize, { rail: 152, list: 152 });
  await page.close();

  // Turning What the queue waits for on shows what the next run lacks without layout faults; without a record, nothing shows.
  const enabledDisplay = { "display.rail": { showQueueWait: true }, "display.list": { showQueueWait: true } };
  const shown = await draw("room", { display: enabledDisplay });
  for (const surface of ["rail", "list"]) {
    const frame = shown.locator(`#${surface}`);
    assert.deepEqual(await frame.locator(".hrq-queue-wait").allInnerTexts(), [LACKS], `${surface}: wait line when enabled`);
    assert.deepEqual(await faults(frame), [], `${surface}: wait line enabled`);
  }
  await shown.close();
  const bare = await draw("room", { display: enabledDisplay, queue: runs.map(({ block, ...run }) => run) });
  for (const surface of ["rail", "list"]) assert.equal(await bare.locator(`#${surface} .hrq-queue-wait`).count(), 0, surface);
  await bare.close();

  assert.deepEqual(errors, []);
  console.log(`152 waiting runs drawn as 60 task rows, ${SEVERAL.length} of them with runs to open.`);
} finally {
  await browser.close();
}
