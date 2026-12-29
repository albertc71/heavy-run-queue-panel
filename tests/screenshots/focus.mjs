import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { FINISHED_KEY, LINE_KEY } from "../../line.ts";

// Asked for (HERQ-108 part follow-focus): the rail and the full list follow the app's focused project and the task on
// screen. Other projects' runs dim in every view, a box above Running says how many runs are the project's, the task on
// screen is edged, and focus never changes totals, bar lengths or counts. Asked for later: the box names only the
// project, never the task on screen or the last one viewed, so with no project focused there is no box.
// Pass a new folder to keep a picture of each state: node focus.mjs <new-directory>
const output = process.argv[2];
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

const VIEWS = ["zen", "room", "tiles", "timeline"];
const QA = "project-QA";
const browser = await chromium.launch();
const errors = [];
const pictures = new Map();

async function open(flags = {}, { drawsFinished = true } = {}) {
  // Tall enough for the rail to list every waiting row, so no short list moves the task on screen.
  const page = await browser.newPage({ viewport: { width: 1200, height: 4000 }, deviceScaleFactor: 2, locale: "en-US", timezoneId: "UTC", offline: true });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.setFixedTime(new Date("2025-01-01T17:15:00Z"));
  await page.setContent('<main id="root"></main>');
  await page.evaluate((flags) => Object.assign(window, flags), flags);
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate(() => window.queueStore.set("view", { view: "room", where: "both" }));
  await page.locator("#rail").getByRole("button", { name: "Show details" }).click();
  await page.evaluate(async () => {
    for (const surface of ["rail", "list"]) await window.queueStore.set(`display.${surface}`, { showFinished: true });
  });
  if (drawsFinished) {
    await page.locator("#rail .hrq-fin").waitFor();
    await page.locator("#list .hrq-fin").waitFor();
  }
  return page;
}
// The panel draws a new view in a task React's scheduler posts as a page message, and a DevTools call such as the next
// drawing can run before that task. A message posted from the page after it arrives after the render, and a second one
// after the effects that render posts in turn.
const setMode = async (page, view) => {
  await page.evaluate((view) => window.queueStore.set("view", { view, where: "both" }), view);
  for (let message = 0; message < 2; message++) {
    await page.evaluate(() => new Promise((done) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => done();
      channel.port2.postMessage(null);
    }));
  }
};
const setApp = (page, patch) => page.evaluate((patch) => window.setView(patch), patch);
const lastViewed = (page) => page.evaluate(() => window.queueStore.get("lastViewed"));
const norm = (text) => text.replace(/\s+/g, " ").trim();
async function keep(page, frame, name) {
  if (!output) return;
  await page.mouse.move(0, 0);
  pictures.set(`${name}.png`, await frame.screenshot({ animations: "disabled" }));
}

/** Every task key drawn on a surface, with whether the row it sits in is dimmed or edged. */
const readRows = (frame) => frame.evaluate((root) => {
  const found = [];
  for (const el of root.querySelectorAll(".hrq-key, .hrq-seg-txt")) {
    if (el.closest(".hrq-focus, .hrq-tip, .hrq-legend, .hrq-skip-note")) continue;
    const text = el.textContent.trim();
    if (!/^[A-Z]+-\d+$/.test(text)) continue;
    found.push({ key: text, dim: !!el.closest(".hrq-other"), edge: !!el.closest(".hrq-edge") });
  }
  return found;
});
const projectOf = (key) => key.split("-")[0];
const expectBox = async (frame, text, where = "") => {
  const id = await frame.evaluate((root) => root.id);
  await frame.page().waitForFunction(([id, text]) => document.querySelector(`#${id} .hrq-focus`)?.innerText.replace(/\s+/g, " ").trim() === text, [id, text])
    .catch(() => undefined);
  assert.equal(await boxText(frame), text, where);
};
const boxText = async (frame) => (await frame.locator(".hrq-focus").count()) ? norm(await frame.locator(".hrq-focus").innerText()) : null;
/** Waits until the surface draws these tasks edged, then checks every row: each of their rows is edged, and no other. */
const expectEdged = async (frame, keys, where = "") => {
  await frame.page().waitForFunction(([id, keys]) => {
    const seen = new Set();
    for (const el of document.querySelectorAll(`#${id} .hrq-key, #${id} .hrq-seg-txt`)) {
      if (el.closest(".hrq-focus, .hrq-tip, .hrq-legend, .hrq-skip-note")) continue;
      const text = el.textContent.trim();
      if (!/^[A-Z]+-\d+$/.test(text)) continue;
      if (!!el.closest(".hrq-edge") !== keys.includes(text)) return false;
      seen.add(text);
    }
    return keys.every((key) => seen.has(key));
  }, [await frame.evaluate((root) => root.id), keys]).catch(() => undefined);
  const rows = await readRows(frame);
  for (const key of keys) assert.ok(rows.some((row) => row.key === key), `${where}: ${key} has a row`);
  for (const { key, edge } of rows) assert.equal(edge, keys.includes(key), `${where}: ${key} edge`);
};

try {
  // The plan's queue: eight runs, four of them QA's, QA-12 on screen, QA focused.
  const page = await open({ focusDemo: true, finishedRuns: "all" });
  const rail = page.locator("#rail");
  const list = page.locator("#list");
  await rail.locator(".hrq-seg.rest").first().waitFor();

  // With nothing focused and nothing on screen the panel draws as it always did.
  for (const frame of [rail, list]) {
    assert.equal(await frame.locator(".hrq-focus, .hrq-other, .hrq-edge").count(), 0, "no focus, no marks");
  }
  assert.equal(await lastViewed(page), undefined, "nothing is saved until a task is shown");

  await setApp(page, { focusedProjectId: QA, shownTaskId: "QA-12" });
  for (const view of VIEWS) {
    await setMode(page, view);
    for (const [name, frame] of [["rail", rail], ["list", list]]) {
      const where = `${view} ${name}`;
      await frame.locator(".hrq-focus").waitFor();
      await expectBox(frame, "Focused on QA · 4 of 8 runs Show all", where);
      const rows = await readRows(frame);
      assert.ok(rows.length >= 8, `${where}: rows drawn (${rows.length})`);
      for (const { key, dim, edge } of rows) {
        assert.equal(dim, projectOf(key) !== "QA", `${where}: ${key} dim`);
        assert.equal(edge, key === "QA-12", `${where}: ${key} edge`);
      }
      assert.ok(rows.some((row) => row.edge), `${where}: the task on screen is edged`);
      assert.ok(rows.some((row) => row.dim), `${where}: other projects dim`);
      // The box sits above Running.
      const order = await frame.evaluate((root) => [...root.querySelectorAll(".hrq-focus, .hrq-sec-head, .micro")].map((node) => node.classList.contains("hrq-focus") ? "box" : node.textContent.trim().split(/\s/)[0].toLowerCase()));
      assert.deepEqual(order.slice(0, 2), ["box", "running"], `${where}: ${order.join(",")}`);
    }
    await keep(page, rail, `rail-focus-${view}`);
    await keep(page, list, `list-focus-${view}`);
  }

  // The edge is a 3 px accent bar and a faint fill, unlike the hover fill and the ended runs' fade.
  await setMode(page, "room");
  const edged = rail.locator(".hrq-wait-row.hrq-edge").first();
  const style = await edged.evaluate((el) => {
    const css = getComputedStyle(el);
    return { shadow: css.boxShadow, fill: css.backgroundColor, opacity: css.opacity };
  });
  assert.match(style.shadow, /inset/);
  assert.match(style.shadow, /3px/);
  assert.match(style.fill, /^color\(srgb|^rgba\(/, `a fill that is not solid: ${style.fill}`);
  assert.equal(style.opacity, "1");
  const ended = await rail.locator(".hrq-rrow.hrq-ended").first().evaluate((el) => getComputedStyle(el).opacity);
  assert.notEqual(ended, style.opacity, "an ended row's fade is not the edge");
  const dimmed = await rail.locator(".hrq-wait-row.hrq-other").first().evaluate((el) => {
    const css = getComputedStyle(el);
    return { opacity: Number(css.opacity), filter: css.filter };
  });
  assert.ok(dimmed.opacity < 0.5 && /grayscale/.test(dimmed.filter), `faint and grey: ${JSON.stringify(dimmed)}`);

  // Show all is each surface's own, and leaves every saved setting alone.
  const savedSettings = () => page.evaluate(async () => JSON.stringify(await Promise.all(["display.rail", "display.list", "view"].map((key) => window.queueStore.get(key)))));
  const savedBefore = await savedSettings();
  await rail.getByRole("button", { name: "Show all", exact: true }).click();
  assert.equal(await rail.locator(".hrq-other").count(), 0, "Show all on the rail");
  await expectBox(rail, "Focused on QA · 4 of 8 runs Dim others");
  assert.ok(await list.locator(".hrq-other").count() > 0, "the full list still dims");
  assert.equal(await list.getByRole("button", { name: "Show all", exact: true }).count(), 1);
  assert.equal(await savedSettings(), savedBefore, "Show all saves nothing");
  await keep(page, rail, "rail-show-all");
  await rail.getByRole("button", { name: "Dim others" }).click();
  assert.ok(await rail.locator(".hrq-other").count() > 0, "Dim others dims again");

  // Show all lasts until the focus changes; coming back to the project dims again.
  await rail.getByRole("button", { name: "Show all", exact: true }).click();
  await setApp(page, { focusedProjectId: "project-APP" });
  await rail.getByText("Focused on").waitFor();
  await expectBox(rail, "Focused on APP · 1 of 8 runs Show all");
  assert.ok(await rail.locator(".hrq-other").count() > 0, "a new focus dims again");
  await setApp(page, { focusedProjectId: QA });
  await expectBox(rail, "Focused on QA · 4 of 8 runs Show all", "Show all did not survive a change of focus");
  assert.ok(await rail.locator(".hrq-other").count() > 0);

  // With no run of the project in the line, nothing dims and the box says so. DOC has a task and no run.
  await setApp(page, { focusedProjectId: "project-DOC", shownTaskId: null });
  await rail.getByText("No DOC runs").waitFor();
  for (const frame of [rail, list]) {
    assert.equal(await frame.locator(".hrq-other").count(), 0);
    await expectBox(frame, "No DOC runs");
    assert.equal(await frame.locator(".hrq-focus-btn").count(), 0, "nothing to show");
  }
  await keep(page, rail, "rail-no-runs");
  // A project the board does not list has no key to name, so the box is not drawn at all.
  await setApp(page, { focusedProjectId: "project-NONE" });
  await page.waitForFunction(() => !document.querySelector("#rail .hrq-focus"));
  assert.equal(await list.locator(".hrq-focus, .hrq-other").count(), 0);

  // A phone is told the project and no task: rows dim, nothing is edged, and the box reads as with a task shown.
  await setApp(page, { focusedProjectId: QA, shownTaskId: null });
  for (const frame of [rail, list]) {
    await frame.getByText("Focused on").waitFor();
    await expectBox(frame, "Focused on QA · 4 of 8 runs Show all");
    assert.equal(await frame.locator(".hrq-edge").count(), 0);
    assert.ok(await frame.locator(".hrq-other").count() > 0);
  }

  // The rail saves the last task shown, under the focus it was shown under.
  await setApp(page, { shownTaskId: "QA-12" });
  await page.waitForFunction(() => window.queueStore.get("lastViewed").then((value) => value?.taskId === "QA-12"));
  assert.deepEqual(await lastViewed(page), { taskId: "QA-12", focus: QA });
  // Opening the full list takes the task off the screen; both surfaces keep it edged, and the box still names only the
  // project.
  await setApp(page, { shownTaskId: null });
  for (const frame of [rail, list]) {
    await expectEdged(frame, ["QA-12"]);
    await expectBox(frame, "Focused on QA · 4 of 8 runs Show all");
    assert.equal(await frame.getByText(/is the (task on screen|last task you viewed)/).count(), 0);
  }
  await keep(page, rail, "rail-last-viewed");
  await keep(page, list, "list-last-viewed");
  // Another task shown replaces it.
  await setApp(page, { shownTaskId: "WEB-3" });
  await page.waitForFunction(() => window.queueStore.get("lastViewed").then((value) => value?.taskId === "WEB-3"));
  await expectEdged(rail, ["WEB-3"]);
  assert.equal(await rail.locator(".hrq-other").filter({ hasText: "WEB-3" }).count(), 0, "the task on screen is not faded");
  await setApp(page, { shownTaskId: null });
  await expectEdged(rail, ["WEB-3"], "the last task viewed stays edged");
  // A change of focus ends it: nothing is edged, the saved task is removed, and coming back does not bring it back.
  await setApp(page, { focusedProjectId: "project-APP" });
  await rail.getByText("Focused on").filter({ hasText: "APP" }).waitFor();
  await page.waitForFunction(() => window.queueStore.get("lastViewed").then((value) => value === undefined));
  for (const frame of [rail, list]) {
    await expectBox(frame, "Focused on APP · 1 of 8 runs Show all");
    assert.equal(await frame.locator(".hrq-edge").count(), 0);
  }
  await setApp(page, { focusedProjectId: QA });
  await rail.getByText("Focused on").filter({ hasText: "QA" }).waitFor();
  assert.equal(await rail.locator(".hrq-edge").count(), 0, "the saved task did not come back");
  // Switching from a focused project with a saved lastViewed record to All projects deletes it, both with no task shown
  // and while a task stays on screen.
  await setApp(page, { focusedProjectId: QA, shownTaskId: "QA-12" });
  await page.waitForFunction(() => window.queueStore.get("lastViewed").then((value) => value?.taskId === "QA-12" && value.focus === "project-QA"));
  await setApp(page, { focusedProjectId: null, shownTaskId: null });
  await page.waitForFunction(() => window.queueStore.get("lastViewed").then((value) => value === undefined));
  for (const [name, frame] of [["rail", rail], ["list", list]]) {
    await expectEdged(frame, [], `left QA for All projects with no task ${name}`);
    assert.equal(await frame.locator(".hrq-focus").count(), 0, `${name}: no box`);
  }
  await setApp(page, { focusedProjectId: QA, shownTaskId: "QA-12" });
  await page.waitForFunction(() => window.queueStore.get("lastViewed").then((value) => value?.taskId === "QA-12" && value.focus === "project-QA"));
  await setApp(page, { focusedProjectId: null });
  await page.waitForFunction(() => window.queueStore.get("lastViewed").then((value) => value === undefined));
  // With no project focused (All projects), the task on screen is still edged and no box is drawn, so Running comes
  // first. Nothing is saved for All projects, so once it leaves the screen nothing stays edged.
  for (const [name, frame] of [["rail", rail], ["list", list]]) {
    const where = `task-only ${name}`;
    await expectEdged(frame, ["QA-12"], where);
    assert.equal(await frame.locator(".hrq-focus").count(), 0, `${where}: no box`);
    assert.equal(await frame.locator(".hrq-other").count(), 0, `${where}: nothing dims`);
    const first = await frame.evaluate((root) => root.querySelector(".hrq-sec-head, .micro")?.textContent.trim().split(/\s/)[0].toLowerCase());
    assert.equal(first, "running", `${where}: Running comes first`);
    await keep(page, frame, `${name}-task-only`);
  }
  assert.equal(await lastViewed(page), undefined, "nothing is saved at All projects");
  await setApp(page, { shownTaskId: null });
  for (const [name, frame] of [["rail", rail], ["list", list]]) {
    const where = `last-viewed-no-focus ${name}`;
    await expectEdged(frame, [], where);
    assert.equal(await frame.locator(".hrq-focus").count(), 0, `${where}: no box`);
    assert.equal(await frame.locator(".hrq-other").count(), 0, `${where}: nothing dims`);
    const first = await frame.evaluate((root) => root.querySelector(".hrq-sec-head, .micro")?.textContent.trim().split(/\s/)[0].toLowerCase());
    assert.equal(first, "running", `${where}: Running comes first`);
    await keep(page, frame, `${name}-last-viewed-no-focus`);
  }
  // Viewing and closing a task that sits in the rail's three Finished rows (OPS-4) at All projects edges it only while open.
  await setApp(page, { shownTaskId: "OPS-4" });
  for (const [name, frame] of [["rail", rail], ["list", list]]) {
    await expectEdged(frame, ["OPS-4"], `rail finished OPS-4 shown ${name}`);
    assert.ok(await frame.locator(".hrq-fin-row.hrq-edge").count() > 0, `${name}: OPS-4 Finished row edged while shown`);
  }
  assert.equal(await lastViewed(page), undefined, "OPS-4 is not saved at All projects");
  await setApp(page, { shownTaskId: null });
  for (const [name, frame] of [["rail", rail], ["list", list]]) {
    await expectEdged(frame, [], `rail finished OPS-4 closed ${name}`);
    assert.equal(await frame.locator(".hrq-fin-row.hrq-edge").count(), 0, `${name}: OPS-4 Finished row cleared after close`);
  }
  // A task with no row in the line edges nothing and draws no box.
  await setApp(page, { shownTaskId: "DOC-2" });
  for (const frame of [rail, list]) {
    await expectEdged(frame, [], "a task with no row");
    assert.equal(await frame.locator(".hrq-focus").count(), 0);
  }
  await page.close();

  // Mounting a fresh page with a legacy focus: null record already in the store must ignore it without writing on mount,
  // leave the rail's Finished row OPS-4 unhighlighted, and clear the stale record on the first own task change.
  const legacy = await open({ focusDemo: true, finishedRuns: "all", initialStore: { lastViewed: { taskId: "OPS-4", focus: null } } });
  const legacyRail = legacy.locator("#rail");
  const legacyList = legacy.locator("#list");
  const legacyWrites = () => legacy.evaluate(() => window.storeWrites.filter(([, key]) => key === "lastViewed").map(([op]) => op));
  await legacy.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await legacyWrites(), [], "no lastViewed write on mount");
  assert.deepEqual(await lastViewed(legacy), { taskId: "OPS-4", focus: null }, "legacy record untouched on mount");
  for (const [name, frame] of [["rail", legacyRail], ["list", legacyList]]) {
    const where = `legacy-mount ${name}`;
    await expectEdged(frame, [], where);
    assert.equal(await frame.locator(".hrq-fin-row.hrq-edge").count(), 0, `${where}: Finished row OPS-4 stays unhighlighted`);
    assert.equal(await frame.locator(".hrq-focus").count(), 0, `${where}: no box`);
    assert.equal(await frame.locator(".hrq-other").count(), 0, `${where}: nothing dims`);
  }
  await keep(legacy, legacyRail, "rail-legacy-null-focus");
  await keep(legacy, legacyList, "list-legacy-null-focus");
  await setApp(legacy, { shownTaskId: "OPS-4" });
  await legacy.waitForFunction(() => window.queueStore.get("lastViewed").then((value) => value === undefined));
  assert.deepEqual(await legacyWrites(), ["delete"], "first task change deletes the stale legacy record");
  await expectEdged(legacyRail, ["OPS-4"], "shown task still edged while clearing legacy record");
  await setApp(legacy, { shownTaskId: null });
  await expectEdged(legacyRail, [], "nothing edged after closing task");
  assert.equal(await legacyRail.locator(".hrq-fin-row.hrq-edge").count(), 0, "OPS-4 Finished row unhighlighted after close");
  await legacy.close();

  // Viewing another task at All projects clears a prior focused-project record so focusing that project later does not
  // resurrect its old task edge (both post-mount show->close and closing a task that was already shown on mount).
  for (const mountShown of [null, "WEB-3"]) {
    const stale = await open({
      focusDemo: true,
      finishedRuns: "all",
      shownTask: mountShown,
      initialStore: { lastViewed: { taskId: "OPS-4", focus: "project-OPS" } },
    });
    const staleRail = stale.locator("#rail");
    const staleList = stale.locator("#list");
    await stale.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    if (mountShown === null) {
      for (const frame of [staleRail, staleList]) await expectEdged(frame, [], "stale project record ignored at All projects");
      await setApp(stale, { shownTaskId: "WEB-3" });
      await stale.waitForFunction(() => window.queueStore.get("lastViewed").then((value) => value === undefined));
      assert.equal(await lastViewed(stale), undefined, "showing WEB-3 at All projects deletes the stale project record");
      for (const frame of [staleRail, staleList]) await expectEdged(frame, ["WEB-3"], "WEB-3 edged while clearing stale project record");
    } else {
      for (const frame of [staleRail, staleList]) await expectEdged(frame, ["WEB-3"], "mount-shown WEB-3 edged at All projects");
    }
    await setApp(stale, { shownTaskId: null });
    await stale.waitForFunction(() => window.queueStore.get("lastViewed").then((value) => value === undefined));
    assert.equal(await lastViewed(stale), undefined, `closing WEB-3 at All projects leaves no record (mountShown=${mountShown})`);
    for (const frame of [staleRail, staleList]) await expectEdged(frame, [], "nothing edged after closing WEB-3 at All projects");
    await setApp(stale, { focusedProjectId: "project-OPS" });
    for (const frame of [staleRail, staleList]) {
      await expectBox(frame, "Focused on OPS · 1 of 8 runs Show all", `mountShown=${mountShown}`);
      await expectEdged(frame, [], `OPS-4 must not resurrect (mountShown=${mountShown})`);
      assert.equal(await frame.locator(".hrq-fin-row.hrq-edge").count(), 0, `OPS-4 Finished row stays unhighlighted (mountShown=${mountShown})`);
    }
    await stale.close();
  }

  // The full list's task rows, and the runs under one, dim with their task like every other row, and QA-12 is edged.
  const reach = await open({ focusDemo: true, finishedRuns: "reach" });
  await reach.evaluate(async () => { await window.queueStore.set("display.list", { showFinished: true, finishedWindow: "24h" }); });
  await setApp(reach, { focusedProjectId: QA, shownTaskId: "QA-12" });
  const reachList = reach.locator("#list");
  await reachList.locator(".hrq-fin-grp").first().waitFor();
  const dimOf = (frame) => frame.locator(".hrq-fin-grp").evaluateAll((rows) => rows.map((row) => [row.querySelector(".hrq-key").textContent, row.classList.contains("hrq-other"), row.classList.contains("hrq-edge")]));
  const groupDims = await dimOf(reachList);
  assert.ok(groupDims.length >= 6);
  for (const [key, dim, edge] of groupDims) {
    assert.equal(dim, !key.startsWith("QA-"), `${key} task row dims with its project`);
    assert.equal(edge, key === "QA-12", `${key} task row edge`);
  }
  await reachList.locator(".hrq-fin-grp").filter({ hasText: "APP-7" }).click();
  const subs = await reachList.locator(".hrq-fin-sub").evaluateAll((rows) => rows.map((row) => row.classList.contains("hrq-other")));
  assert.ok(subs.length > 0 && subs.every(Boolean), "the runs under another project's task dim too");
  await keep(reach, reachList, "list-reach-focus");
  await reach.close();

  // A host that sends no view at all, as an older one, draws no focus and nothing breaks.
  const bare = await open({ focusDemo: true, finishedRuns: "all", noView: true });
  assert.equal(await bare.locator("#rail .hrq-focus, #rail .hrq-other, #rail .hrq-edge, #list .hrq-focus").count(), 0);
  await bare.close();

  // One store, two surfaces: a window or a phone with a focus and a task of its own. Each saves only when its own task or
  // focus changes, so surfaces that disagree settle after a write each instead of rewriting each other for ever.
  const pair = await open({ focusDemo: true, finishedRuns: "all", twoRails: true });
  const saves = (page) => page.evaluate(() => window.storeWrites.filter(([, key]) => key === "lastViewed").map(([op]) => op));
  const quiet = async (page, message) => {
    const before = (await saves(page)).length;
    await page.waitForTimeout(1500);
    assert.equal((await saves(page)).length, before, message);
  };
  await pair.evaluate(() => { window.storeWrites.length = 0; });
  // A computer shows a task under a focus; a phone has another focus and no task. The phone's focus is set first: a focus
  // change after the computer's save removes that record by design, so setting it second races the save's arrival.
  await pair.evaluate(() => window.setOtherView({ focusedProjectId: "project-APP", shownTaskId: null }));
  await setApp(pair, { focusedProjectId: QA, shownTaskId: "QA-12" });
  await pair.waitForFunction(() => window.queueStore.get("lastViewed").then((value) => value?.taskId === "QA-12"));
  await quiet(pair, "a phone with another focus and a computer showing a task settle");
  assert.deepEqual(await saves(pair), ["set"], "one save, no delete from the phone");
  assert.deepEqual(await lastViewed(pair), { taskId: "QA-12", focus: QA });
  // The phone's focus matches the saved one: it edges that task, though it shows none itself.
  await pair.evaluate(() => window.setOtherView({ focusedProjectId: "project-QA" }));
  await expectEdged(pair.locator("#rail2"), ["QA-12"]);
  await expectBox(pair.locator("#rail2"), "Focused on QA · 4 of 8 runs Show all");
  await quiet(pair, "a phone whose focus matches the saved one writes nothing");
  assert.deepEqual(await saves(pair), ["set"]);
  // Two windows showing different tasks each save once, and then neither rewrites the other.
  await pair.evaluate(() => window.setOtherView({ shownTaskId: "WEB-3" }));
  await pair.waitForFunction(() => window.queueStore.get("lastViewed").then((value) => value?.taskId === "WEB-3"));
  await quiet(pair, "two windows showing different tasks settle");
  assert.equal((await saves(pair)).length, 2, "one more save, by the window that changed");
  await pair.close();

  // The machine check. Over generated queues of every shape, focus changes only classes and the box: totals, section
  // counts, row counts, bar lengths and every other drawn value stay what they are with no focus.
  const generated = await open({}, { drawsFinished: false });
  const cases = await checkGeneratedQueues(generated);
  await generated.close();
  console.log(`focus never changed totals, bar lengths or counts across ${cases.queues} queues, ${cases.snapshots} drawings`);

  assert.deepEqual(errors, []);
  if (output) {
    await mkdir(output);
    for (const [name, bytes] of pictures) await writeFile(join(output, name), bytes);
    console.log(`${pictures.size} pictures kept in ${output}`);
  }
  console.log("focus journey passed");
} finally {
  await browser.close();
}

/** No focus, no task on screen, and no last task viewed, which would otherwise stay edged from the case before. */
async function resetApp(page) {
  await setApp(page, { focusedProjectId: null, shownTaskId: null });
  await page.evaluate(() => window.queueStore.delete("lastViewed"));
  await page.waitForFunction(() => !document.querySelector("#rail .hrq-focus") && !document.querySelector("#list .hrq-focus"));
}

/** Two drawings are the same, or the error names where they first differ. */
function same(actual, expected, message) {
  if (actual === expected) return;
  let at = 0;
  while (actual[at] === expected[at]) at++;
  assert.fail(`${message}\nfirst difference at ${at}:\n  with focus: ${actual.slice(Math.max(0, at - 120), at + 160)}\n  without:    ${expected.slice(Math.max(0, at - 120), at + 160)}`);
}

function generator(seed) {
  return (n) => {
    seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
    seed = (seed ^ (seed >>> 13)) >>> 0;
    return seed % n;
  };
}

async function checkGeneratedQueues(page) {
  const GB = 2 ** 30;
  const next = generator(20261218);
  const PROJECTS = ["QA", "APP", "WEB", "OPS"];
  const now = Date.parse("2025-01-01T17:15:00Z");
  const ago = (minutes) => now - minutes * 60_000;
  const QUEUES = 60;
  let snapshots = 0;

  for (let round = 0; round < QUEUES; round++) {
    // Tasks across one to four projects, some closed, one with a project of its own and no run.
    const projects = PROJECTS.slice(0, 1 + next(4));
    const tasks = Array.from({ length: 2 + next(8) }, (_, index) => ({
      key: `${projects[next(projects.length)]}-${index + 1}`,
      status: next(6) === 0 ? "done" : "active",
      priority: next(4),
    }));
    const unknown = next(4) === 0 ? "GONE-9" : null;
    const runs = [];
    const count = next(11);
    for (let index = 0; index < count; index++) {
      const taskId = unknown && next(5) === 0 ? unknown : tasks[next(tasks.length)].key;
      const demand = { cpu: 1 + next(6), memoryBytes: Math.round((0.5 + next(24) / 2) * GB) };
      const state = next(3) === 0 ? "running" : "waiting";
      runs.push(state === "running"
        ? { id: `r${index}`, taskId, state, joined: ago(20), admitted: ago(15 - next(10)), demand, ...(next(4) === 0 ? { exitedAt: ago(1 + next(4)) } : {}) }
        : { id: `r${index}`, taskId, state, joined: ago(1 + next(15)), demand });
    }
    const ended = Array.from({ length: next(8) }, (_, index) => {
      const demand = { cpu: 2, memoryBytes: Math.round((1 + next(8)) * GB) };
      return {
        id: `f${index}`, taskId: tasks[next(tasks.length)].key, demand, joined: ago(50), admitted: ago(45), stopped: ago(20 + index),
        left: ago(20 + index), peakBytes: Math.round(demand.memoryBytes * (next(12) / 10)),
      };
    });
    const line = { at: now, runs };
    await page.evaluate(async ({ tasks, line, key, ended, finishedKey }) => {
      window.setBoard(tasks);
      await window.queueStore.set(key, line);
      if (ended.length) await window.queueStore.set(finishedKey, window.packFinished({ from: line.at - 90 * 60_000, window: 60 * 60_000, runs: ended }));
      else await window.queueStore.delete(finishedKey);
    }, { tasks, line, key: LINE_KEY, ended, finishedKey: FINISHED_KEY });

    // The focus a case takes: a project of the line, a project with no run, or none; a task shown or not.
    const focusId = next(5) === 0 ? null : `project-${projects[next(projects.length)]}`;
    const shown = next(2) === 0 ? tasks[next(tasks.length)].key : null;
    const listedProjects = new Set(tasks.map((task) => projectOf(task.key)));
    const rowKeys = new Set([...runs, ...ended].map((run) => run.taskId));
    const known = new Map(tasks.map((task) => [task.key, projectOf(task.key)]));
    const own = runs.filter((run) => known.get(run.taskId) === (focusId ?? "").replace("project-", "")).length;
    // The rail draws only its newest three finished rows, so a task with just an older one has no row there.
    const rowsOn = {
      rail: new Set([...runs, ...ended.slice(0, 3)].map((run) => run.taskId)),
      list: rowKeys,
    };
    // The full list draws only "No heavy runs right now" for an empty line, with no views to focus.
    // The box names only the project, so a task shown with no project focused draws none.
    const boxExpected = (surface) => !(surface === "list" && !runs.length && !ended.length) && focusId !== null && listedProjects.has(focusId.replace("project-", ""));

    for (const view of VIEWS) {
      await resetApp(page);
      await setMode(page, view);
      const bare = await drawings(page);
      await setApp(page, { focusedProjectId: focusId, shownTaskId: shown });
      await page.waitForFunction(
        (expected) => !!document.querySelector("#rail .hrq-focus") === expected.rail && !!document.querySelector("#list .hrq-focus") === expected.list,
        { rail: boxExpected("rail"), list: boxExpected("list") },
      ).catch(async (error) => {
        const boxes = await page.evaluate(() => [...document.querySelectorAll(".hrq-focus")].map((box) => `${box.closest("#rail, #list").id}: ${box.innerText}`));
        throw new Error(`queue ${round} ${view}: focus ${focusId}, shown ${shown}, expected box ${boxExpected("rail")}/${boxExpected("list")}, drawn ${JSON.stringify(boxes)}, tasks ${JSON.stringify(tasks.map((task) => task.key))}, runs ${JSON.stringify(runs.map((run) => run.taskId))}`, { cause: error });
      });
      const focused = await drawings(page);
      // Show all, where the box offers it.
      for (const frame of ["#rail", "#list"]) {
        const button = page.locator(`${frame} .hrq-focus-btn`);
        if (await button.count()) await button.click();
      }
      const all = await drawings(page);
      for (const frame of ["#rail", "#list"]) {
        const button = page.locator(`${frame} .hrq-focus-btn`);
        if (await button.count()) await button.click();
      }
      await resetApp(page);

      for (const surface of ["rail", "list"]) {
        const where = `queue ${round} ${view} ${surface}`;
        same(focused[surface].plain, bare[surface].plain, `${where}: focus changed what is drawn`);
        same(all[surface].plain, bare[surface].plain, `${where}: Show all changed what is drawn`);
        assert.deepEqual(focused[surface].sizes, bare[surface].sizes, `${where}: focus changed a length`);
        assert.deepEqual(all[surface].sizes, bare[surface].sizes, `${where}: Show all changed a length`);
        assert.deepEqual(focused[surface].counts, bare[surface].counts, `${where}: focus changed a count`);
        assert.equal(all[surface].dimmed, 0, `${where}: Show all left a row dimmed`);
        // The marks themselves follow the focus: a row dims exactly when its task is of a known other project.
        for (const { key, dim } of focused[surface].rows) {
          const project = known.get(key);
          const expectDim = focusId !== null && own > 0 && project !== undefined && `project-${project}` !== focusId && key !== (shown !== null && rowsOn[surface].has(shown) ? shown : null);
          assert.equal(dim, expectDim, `${where}: ${key}`);
        }
      }
      snapshots += 6;
    }
  }
  return { queues: QUEUES, snapshots };
}

/**
 * What a surface draws, with the focus's own additions removed: its html without the box or the marks, every drawn
 * length, and the count of each kind of row, section and total.
 */
async function drawings(page) {
  const out = {};
  for (const surface of ["rail", "list"]) {
    out[surface] = await page.locator(`#${surface}`).evaluate((root) => {
      const clone = root.cloneNode(true);
      // The box moves everything below it down, so a details box open under the pointer sits lower; it is not a length.
      clone.querySelectorAll(".hrq-focus, .hrq-tip").forEach((box) => box.remove());
      // Clicking Show all can move the pointer over a run as the box changes the layout.
      clone.querySelectorAll(".lit").forEach((el) => el.classList.remove("lit"));
      clone.querySelectorAll(".hrq-other, .hrq-edge").forEach((el) => el.classList.remove("hrq-other", "hrq-edge", "hrq-edge-cont"));
      const rows = [];
      for (const el of root.querySelectorAll(".hrq-key, .hrq-seg-txt")) {
        if (el.closest(".hrq-focus, .hrq-tip, .hrq-legend, .hrq-skip-note")) continue;
        const text = el.textContent.trim();
        if (/^[A-Z]+-\d+$/.test(text)) rows.push({ key: text, dim: !!el.closest(".hrq-other") });
      }
      const sizeOf = (el) => { const rect = el.getBoundingClientRect(); return [Math.round(rect.width * 100) / 100, Math.round(rect.height * 100) / 100]; };
      const sizes = [...root.querySelectorAll(".hrq-seg, .hrq-tile, .hrq-sg, .hrq-trk, .hrq-meter, .hrq-fin-bar, .hrq-rrow, .hrq-wait-row, .hrq-fin-row")].map(sizeOf);
      const counts = {};
      for (const selector of [".hrq-zen-row", ".hrq-seg.run", ".hrq-rrow", ".hrq-wait-row", ".hrq-tile", ".hrq-tl-row", ".hrq-fin-row", ".hrq-total-bars", ".hrq-wait-total", ".hrq-sec-head", ".micro"]) {
        counts[selector] = root.querySelectorAll(selector).length;
      }
      const totals = [...root.querySelectorAll(".hrq-total-bars, .hrq-wait-total, .hrq-lane-s, .hrq-sec-head, .micro, .hrq-fin-sum")].map((el) => el.textContent.replace(/\s+/g, " ").trim());
      return {
        plain: clone.innerHTML,
        sizes,
        counts: { ...counts, totals },
        rows,
        dimmed: root.querySelectorAll(".hrq-other").length,
      };
    });
  }
  return out;
}
