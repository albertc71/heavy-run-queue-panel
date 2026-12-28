import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { LINE_KEY, startOrder } from "../../line.ts";
import { age, ask1, gbValue, round2 } from "../../words.ts";
import { longQueue } from "./long-queue.mjs";

// Asked for: a long line reads as tasks. In Zen and the Room map, on the rail and in the full list, a task has one
// waiting row, at its first run's place and with that run's ask and wait; a button of its own, "N runs", opens each run's
// place in line, CPU, memory and wait, by keyboard too. Pressing a row still pins its details. The heading counts the
// tasks. "One row per task" starts on, per surface. The full list's Zen rows line up in columns, and the Room map drops
// its reason column, keeping the first run's recorded reason as one line under the heading. Tiles and the Timeline keep a
// shape per run.
// node task-rows.mjs [pictures] also saves what it draws.
const outputDir = process.argv[2];
if (outputDir) await mkdir(outputDir, { recursive: true });

const start = Date.parse("2025-01-01T17:15:00Z");
const { runs, board } = longQueue(start);
const priorities = new Map(board.map((task) => [task.key, task.priority]));
// start-order.test.mjs owns the order itself; here it is the input the rows are read against.
const inLine = startOrder(runs, (id) => priorities.get(id)).waiting;
inLine[0].block = { at: start - 3 * 60_000, free: { cpu: 9, memoryBytes: 2 ** 31 } };
const REASON = "First in line at 5:12 PM, but only 9 processors and 2 GB were free.";
const ofTask = new Map();
inLine.forEach((run, ahead) => ofTask.set(run.taskId, [...ofTask.get(run.taskId) ?? [], { run, ahead }]));
const TASKS = [...ofTask.keys()];
const SEVERAL = TASKS.filter((key) => ofTask.get(key).length > 1);
assert.deepEqual([inLine.length, TASKS.length, Math.max(...[...ofTask.values()].map((list) => list.length))], [152, 60, 18]);
// A task whose runs are far enough apart in the line that their places differ, and near its top.
const OPENED = SEVERAL.find((key) => ofTask.get(key).length === 4);
const place = (ahead) => ahead === 0 ? "Next in line" : `${ahead + 1}${[11, 12, 13].includes((ahead + 1) % 100) ? "th" : ["th", "st", "nd", "rd"][(ahead + 1) % 10] ?? "th"} in line`;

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
  const draw = async (view, { display = {}, width = { rail: 320, list: 800 }, queue = runs } = {}) => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: outputDir ? 2 : 1, locale: "en-US", timezoneId: "UTC", offline: true });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date(start));
    await page.setContent('<main id="root"></main>');
    await page.evaluate((saved) => { window.initialStore = saved; }, {
      [LINE_KEY]: { at: start, runs: queue }, view: { view, where: "both" }, ...display,
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.addStyleTag({ content: `html #rail { width: ${width.rail}px } html #list { width: ${width.list}px }` });
    await page.locator("#rail").getByRole("button", { name: "Show details" }).click();
    await page.evaluate((tasks) => window.setBoard(tasks), board);
    await page.locator("#list button[data-block-key]").first().waitFor();
    return page;
  };
  const heading = (frame) => frame.locator(".hrq-sec-head").filter({ hasText: "Waiting" }).locator(".hrq-sec-order").innerText();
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
  const sideways = (frame) => frame.locator("section").first().evaluate((section) => section.scrollWidth - section.clientWidth);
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
      assert.equal(await heading(frame), "· 60 tasks, next on top, can change", at);
      const drawn = await rows(frame);
      assert.deepEqual(drawn.map((row) => row.key), TASKS, `${at}: one row a task, at its first run's place`);
      assert.deepEqual(drawn.map((row) => row.cells), TASKS.map((key) => cells(ofTask.get(key)[0].run, view, surface)), `${at}: each row shows its first run's ask and wait`);
      const toggles = frame.locator(".hrq-runs-toggle");
      assert.deepEqual(await toggles.evaluateAll((list) => list.map((button) => [button.textContent, button.getAttribute("aria-label"), button.getAttribute("aria-expanded")])),
        SEVERAL.map((key) => [`${ofTask.get(key).length} runs`, `${ofTask.get(key).length} runs of ${key}`, "false"]), `${at}: only a task with several runs has the button`);
      assert.equal(await frame.locator("button button").count(), 0, `${at}: no button inside a button`);
      assert.ok(await sideways(frame) <= 1, `${at} scrolls sideways`);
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

      if (view === "room") {
        assert.deepEqual(await frame.locator(".hrq-wait-first").allInnerTexts(), [REASON], `${at}: the first run's reason`);
        assert.doesNotMatch(await frame.getByRole("region", { name: "Waiting requests" }).innerText(), /ahead|Why it waits/, `${at}: no reason column`);
      } else {
        assert.equal(await frame.locator(".hrq-wait-first").count(), 0, at);
      }
    }

    // Following the app's focus: the task on screen is edged on its row and on each of its opened runs, rows of other
    // projects fade with their button, and nothing moves.
    const list = page.locator("#list");
    await list.getByRole("button", { name: `${ofTask.get(OPENED).length} runs of ${OPENED}` }).click();
    const tops = () => list.locator("button[data-block-key]").evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().top - button.closest("section").getBoundingClientRect().top));
    const before = await tops();
    await page.evaluate(([project, shownTaskId]) => window.setView({ focusedProjectId: project, shownTaskId }), [`project-${OPENED.split("-")[0]}`, OPENED]);
    await list.locator(".hrq-edge").first().waitFor();
    assert.deepEqual(await list.locator("button[data-block-key].hrq-edge .hrq-queued-place, button[data-block-key].hrq-edge .hrq-key").allInnerTexts(),
      [OPENED, ...ofTask.get(OPENED).map(({ ahead }) => place(ahead))], `${view}: the edge`);
    assert.deepEqual(await list.locator(".hrq-runs-toggle.hrq-other").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label").split(" of ")[1])),
      SEVERAL.filter((key) => key.split("-")[0] !== OPENED.split("-")[0]), `${view}: the faded buttons`);
    assert.equal(await list.locator(`button[aria-label^="${OPENED}."] svg`).count(), 1, `${view}: the priority mark`);
    const after = await tops();
    // The focus box above Running moves the whole list; the rows keep their places within it.
    assert.deepEqual(after.map((top) => Math.round(top - after[0])), before.map((top) => Math.round(top - before[0])), `${view}: no row moves`);
    await shot(page, "list", `${view}-focus`);
    await page.close();
  }

  // The columns of the full list's tables, at the card's width and at the narrowest.
  for (const view of ["zen", "room"]) {
    for (const [width, grouped] of [[800, true], [800, false], [320, true], [320, false]]) {
      const page = await draw(view, { width: { rail: 320, list: width }, display: { "display.list": { oneRowPerTask: grouped } } });
      const frame = page.locator("#list");
      const at = `${view} at ${width}px, ${grouped ? "a row a task" : "a row a run"}`;
      const table = await frame.getByRole("region", { name: "Waiting requests" }).evaluate((root) => {
        const shownCells = (row) => [...row.children].filter((cell) => cell.getClientRects().length);
        const head = shownCells(root.querySelector(".hrq-wait-head"));
        const right = head.map((cell) => cell.getBoundingClientRect().right);
        const drift = [...root.querySelectorAll(".hrq-wait-row")].flatMap((row) => shownCells(row).slice(1)
          .map((cell, index) => Math.abs(cell.getBoundingClientRect().right - right[index + 1])));
        const cut = [...root.querySelectorAll(".hrq-wait-row > span:not(.hrq-wait-task), .hrq-wait-task .hrq-key")]
          .filter((cell) => cell.scrollWidth > cell.clientWidth + 1 && cell.getClientRects().length).map((cell) => cell.textContent);
        // A button for runs may cover none of its row's words or numbers.
        const covered = [...root.querySelectorAll(".hrq-runs-toggle")].flatMap((button) => {
          const box = button.getBoundingClientRect();
          return [...button.previousElementSibling.querySelectorAll(".hrq-key, .hrq-title, .hrq-wait-age, :scope > span:not(.hrq-wait-task, .hrq-wait-runs)")]
            .filter((cell) => {
              const other = cell.getBoundingClientRect();
              return box.left < other.right - 0.5 && box.right > other.left + 0.5 && box.top < other.bottom - 0.5 && box.bottom > other.top + 0.5;
            }).map((cell) => `${button.getAttribute("aria-label")} over ${cell.textContent}`);
        });
        return { headings: head.map((cell) => cell.textContent), drift: Math.max(...drift), cut, covered };
      });
      const wide = width >= 560;
      assert.deepEqual(table.headings, ["Asked for", ...wide && grouped ? ["Runs"] : [], "CPU", "RAM · GB", "Wait"], at);
      assert.ok(table.drift < 0.5, `${at}: a column is ${table.drift}px off its heading`);
      assert.deepEqual(table.cut, [], `${at}: cut cells`);
      assert.deepEqual(table.covered, [], at);
      assert.ok(await sideways(frame) <= 1, `${at} scrolls sideways`);
      assert.doesNotMatch(await frame.innerText(), /asks \d/, at);
      assert.equal(await frame.locator(".hrq-runs-toggle").count(), grouped ? SEVERAL.length : 0, at);
      assert.equal((await rows(frame)).length, grouped ? TASKS.length : inLine.length, at);
      assert.equal(await heading(frame), grouped ? "· 60 tasks, next on top, can change" : "· next on top, can change", at);
      await shot(page, "list", `${view}-${width}-${grouped ? "tasks" : "runs"}`);
      await page.close();
    }
  }

  // Tiles and the Timeline draw a shape a run and count no tasks.
  for (const [view, shape] of [["tiles", ".hrq-tile.wait"], ["timeline", ".hrq-tl-row .hrq-sg.wait"]]) {
    const page = await draw(view);
    for (const surface of ["rail", "list"]) {
      const frame = page.locator(`#${surface}`);
      await frame.locator(shape).nth(inLine.length - 1).waitFor({ state: "attached" });
      assert.equal(await frame.locator(".hrq-runs-toggle").count(), 0, `${view} on the ${surface}`);
      assert.equal(await heading(frame), "· next on top, can change", `${view} on the ${surface}`);
    }
    await page.close();
  }

  // The option starts on for both surfaces, and Customize turns it off for one of them alone.
  const page = await draw("zen");
  const list = page.locator("#list");
  await list.getByRole("button", { name: "Customize" }).click();
  const customize = list.getByRole("region", { name: "Customize queue display" });
  for (const [surface, tab, expected] of [["rail", "Rail", { rail: 152, list: 60 }], ["list", "Full list", { rail: 152, list: 152 }]]) {
    await customize.getByRole("tab", { name: tab }).click();
    const box = customize.getByRole("checkbox", { name: /^One row per task/ });
    assert.equal(await box.isChecked(), true, `${tab}: starts on`);
    await box.click();
    await page.waitForFunction(([id, count]) => [...document.querySelectorAll(`#${id} button[data-block-key]`)]
      .filter((row) => row.getAttribute("aria-label").includes(". Waiting for ")).length === count, [surface, expected[surface]]);
    for (const id of ["rail", "list"]) assert.equal((await rows(page.locator(`#${id}`))).length, expected[id], `after ${tab}, on the ${id}`);
    assert.equal(await page.evaluate(async (key) => (await window.queueStore.get(key)).oneRowPerTask, `display.${surface}`), false);
  }
  await page.close();

  // A line whose first run has no record says nothing under its heading.
  const bare = await draw("room", { queue: runs.map(({ block, ...run }) => run) });
  for (const surface of ["rail", "list"]) assert.equal(await bare.locator(`#${surface} .hrq-wait-first`).count(), 0, surface);
  await bare.close();

  assert.deepEqual(errors, []);
  console.log(`152 waiting runs drawn as 60 task rows, ${SEVERAL.length} of them with runs to open.`);
} finally {
  await browser.close();
}
