import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { FINISHED_KEY } from "../../line.ts";
import { LIGHT } from "./light-theme.mjs";

// Asked for (HERQ-94 part finished-runs): a Finished section after Waiting in every view of the rail and the full list,
// off by default and switched on in Customize. A row's details offer Open task and never Move to front or Skip wait (HERQ-88).
// Pass a new folder to keep a picture of each state: node finished.mjs <new-directory>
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

const browser = await chromium.launch();
const errors = [];
const pictures = new Map();
async function open(mode, at = "2025-01-01T17:15:00Z") {
  const page = await browser.newPage({ viewport: { width: 1200, height: 1500 }, deviceScaleFactor: 2, locale: "en-US", timezoneId: "UTC", offline: true });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.setFixedTime(new Date(at));
  await page.setContent('<main id="root"></main>');
  await page.evaluate((mode) => { window.finishedRuns = mode; }, mode);
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate(() => window.queueStore.set("view", { view: "room", where: "both" }));
  return page;
}
async function keep(page, frame, name) {
  if (!output) return;
  await page.mouse.move(0, 0);
  pictures.set(`${name}.png`, await frame.screenshot({ animations: "disabled" }));
}
const setView = async (page, view) => {
  await page.evaluate((view) => window.queueStore.set("view", { view, where: "both" }), view);
  const marker = { zen: ".hrq-zen-row", room: ".hrq-lane", tiles: ".hrq-tile.run", timeline: ".hrq-tl-couple" }[view];
  for (const surface of ["rail", "list"]) await page.locator(`#${surface} ${marker}`).first().waitFor();
};
const saved = (page, surface) => page.evaluate((surface) => window.queueStore.get(`display.${surface}`), surface);

try {
  // The option is off until it is switched on, and the data being saved does not show it.
  const page = await open("all");
  const rail = page.locator("#rail");
  await rail.getByRole("button", { name: "Show details" }).click();
  const list = page.locator("#list");
  await rail.locator(".hrq-seg.rest").first().waitFor();
  await list.locator(".hrq-seg.rest").first().waitFor();
  for (const frame of [rail, list]) assert.equal(await frame.locator(".hrq-fin").count(), 0, "off by default");

  // The rail's menu has the switch; turning it on shows the section on the rail alone, and asks the server to read.
  const readsBefore = await page.evaluate(() => window.invoked.filter((name) => name === "read").length);
  await rail.getByRole("button", { name: "Choose how runs are shown" }).click();
  await rail.getByRole("tab", { name: "Rail" }).click();
  const railSwitch = rail.getByRole("checkbox", { name: /Finished runs/ });
  assert.equal(await railSwitch.isChecked(), false);
  await railSwitch.check();
  await rail.locator(".hrq-fin").waitFor();
  assert.equal((await saved(page, "rail")).showFinished, true);
  assert.equal(await list.locator(".hrq-fin").count(), 0, "the full list keeps its own setting");
  assert.equal(await page.evaluate(() => window.invoked.filter((name) => name === "read").length), readsBefore + 1);
  await page.keyboard.press("Escape");

  // Every view of the rail: heading, sentence, the newest three, the link, and the section after Waiting.
  for (const view of ["zen", "room", "tiles", "timeline"]) {
    await setView(page, view);
    const section = rail.locator(".hrq-fin");
    await section.waitFor();
    assert.equal((await section.locator(".hrq-sec-head").innerText()).replace(/\s+/g, " "), "FINISHED 23 · last hour", view);
    assert.equal(await section.locator(".hrq-fin-sum").innerText(), "Peak memory was 37% of what they asked for.", view);
    const rows = section.locator(".hrq-fin-row");
    assert.equal(await rows.count(), 3, view);
    assert.deepEqual(
      await rows.evaluateAll((elements) => elements.map((row) => [row.querySelector(".hrq-key").textContent, row.querySelector(".hrq-fin-time").textContent, row.querySelector(".hrq-fin-num").textContent])),
      [["WEB-3", "3m", "0.9 / 4.0"], ["APP-7", "11m", "5.1 / 6.0"], ["OPS-4", "1m", "0.3 / 3.0"]], view,
    );
    assert.deepEqual(await section.locator(".hrq-more").allInnerTexts(), ["Show all 23 finished runs"], view);
    // The section follows the waiting runs' heading.
    const order = await rail.evaluate((root) => [...root.querySelectorAll(".hrq-sec-head, .hrq-more, .hrq-fin")].map((node) => (node.classList.contains("hrq-fin") ? "finished" : node.innerText.replace(/\s+/g, " ").trim().split(" ")[0])));
    const waitAt = order.findIndex((text) => /^waiting$/i.test(text));
    assert.ok(waitAt >= 0 && order.indexOf("finished") > waitAt, `${view}: ${order.join(" | ")}`);
    // Dim rows for exited runs that still hold a place are as they were.
    assert.ok(await rail.locator(".hrq-ended").count() > 0, `${view}: ended run still dim`);
    await keep(page, rail, `rail-${view}`);
  }

  // A row opens details like any run: hover, then click to keep them, with Open task and no request to start sooner.
  await setView(page, "room");
  const row = rail.locator(".hrq-fin-row").nth(2);
  await row.hover();
  const tip = rail.locator(".hrq-tip");
  await tip.waitFor();
  assert.match(await tip.innerText(), /OPS-4[\s\S]*Peak memory[\s\S]*0\.3 \/ 3\.0 GB · 10% of the ask[\s\S]*Ran[\s\S]*1m[\s\S]*Waited[\s\S]*9m[\s\S]*Click to keep this open/);
  await row.click();
  const dialog = rail.getByRole("dialog");
  await dialog.getByRole("button", { name: "Open task" }).waitFor();
  assert.equal(await dialog.getByRole("button", { name: /^(Move to front|Raise to #|Make urgent|Already urgent|Skip wait|Hide skip)/ }).count(), 0);
  assert.equal(await dialog.getByRole("button", { name: "Open task" }).evaluate((button) => button.matches(":focus")), false);
  // From the last of the three rows, the link to the full list comes first, then the pinned details.
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Show all 23 finished runs");
  await page.keyboard.press("Tab");
  assert.equal(await dialog.getByRole("button", { name: "Open task" }).evaluate((button) => button.matches(":focus")), true, "Tab reaches Open task");
  await keep(page, rail, "rail-details");
  await dialog.getByRole("button", { name: "Open task" }).click();
  assert.deepEqual(await page.evaluate(() => window.opened), ["OPS-4"]);
  await page.keyboard.press("Escape");

  // Show all opens the full list, whose own switch is still off.
  await rail.getByRole("button", { name: "Show all 23 finished runs" }).click();
  await list.locator(".hrq-seg.rest").first().waitFor();
  assert.equal(await list.locator(".hrq-fin").count(), 0);
  await list.getByRole("button", { name: "Customize" }).click();
  await list.getByRole("tab", { name: "Full list" }).click();
  await list.getByRole("checkbox", { name: /Finished runs/ }).check();
  await list.locator(".hrq-fin").waitFor();
  assert.equal((await saved(page, "list")).showFinished, true);
  await list.getByRole("button", { name: "Done customizing" }).click();

  for (const view of ["zen", "room", "tiles", "timeline"]) {
    await setView(page, view);
    const section = list.locator(".hrq-fin");
    await section.waitFor();
    assert.equal((await section.locator(".hrq-sec-head").innerText()).replace(/\s+/g, " "), "FINISHED 23 · last hour", view);
    assert.equal(await section.locator(".hrq-fin-sum").innerText(), "Peak memory was 37% of what they asked for. The longest wait was 9m.", view);
    const rows = section.locator(".hrq-fin-row");
    assert.equal(await rows.count(), 23, view);
    assert.deepEqual(
      await rows.first().evaluate((row) => [row.querySelector(".hrq-key").textContent, row.querySelector(".hrq-title").textContent, ...[...row.querySelectorAll(".hrq-fin-time")].map((cell) => cell.textContent), row.querySelector(".hrq-fin-num").textContent]),
      ["WEB-3", "Checkout", "3m", "now", "0.9 / 4.0"], view,
    );
    assert.equal(await section.locator(".hrq-more").count(), 0, `${view}: the full list has no link to itself`);
    assert.deepEqual(await section.locator(".hrq-fin-head span").allInnerTexts(), ["Task", "Ran", "Waited", "Peak / ask · GB"], view);
    await keep(page, list, `list-${view}`);
  }

  // Pinned details of a run come before the Finished section in the page, so Tab reaches them first.
  for (const [frame, name] of [[list, "list"], [rail, "rail"]]) {
    for (const view of ["zen", "room", "tiles", "timeline"]) {
      await setView(page, view);
      const target = frame.locator('[data-block-key^="run:"]:visible').first();
      await target.waitFor();
      await target.click();
      const pinnedBox = frame.locator(".hrq-tip.pin");
      await pinnedBox.waitFor();
      const before = await pinnedBox.evaluate((box, root) => !!(box.compareDocumentPosition(root.querySelector(".hrq-fin")) & Node.DOCUMENT_POSITION_FOLLOWING), await frame.elementHandle());
      assert.equal(before, true, `${name} ${view}: the pinned run's details come before the Finished section`);
      await page.keyboard.press("Escape");
    }
  }

  // The task of a finished run may also be waiting (QA-12 is). Its finished row still offers no request.
  await setView(page, "room");
  await list.getByRole("button", { name: /^QA-12\..*Finished/ }).first().click();
  const pinned = list.getByRole("dialog");
  await pinned.getByRole("button", { name: "Open task" }).waitFor();
  assert.equal(await pinned.getByRole("button", { name: /^(Move to front|Raise to #|Make urgent|Already urgent|Skip wait|Hide skip)/ }).count(), 0);
  assert.equal(await list.getByRole("button", { name: /^(Move to front|Raise to #|Make urgent|Already urgent|Skip wait|Hide skip)/ }).count(), 0);
  await keep(page, list, "list-details");
  await page.keyboard.press("Escape");

  // Switching both off hides both again.
  await page.evaluate(async () => {
    for (const surface of ["rail", "list"]) await window.queueStore.set(`display.${surface}`, { ...(await window.queueStore.get(`display.${surface}`)), showFinished: false });
  });
  await rail.locator(".hrq-fin").waitFor({ state: "detached" });
  await list.locator(".hrq-fin").waitFor({ state: "detached" });
  await page.close();

  // Apply to both copies the list's settings to the rail; two quick changes both land.
  const second = await open("all");
  await second.locator("#rail").getByRole("button", { name: "Show details" }).click();
  const card = second.locator("#list");
  await card.locator(".hrq-seg.rest").first().waitFor();
  await card.getByRole("button", { name: "Customize" }).click();
  await card.getByRole("tab", { name: "Full list" }).click();
  await card.getByRole("checkbox", { name: /Finished runs/ }).check();
  await card.getByRole("checkbox", { name: /Ended runs/ }).uncheck();
  await second.waitForFunction(async () => {
    const saved = await window.queueStore.get("display.list");
    return saved?.showFinished === true && saved?.showEnded === false;
  });
  assert.equal(await second.locator("#rail .hrq-fin").count(), 0);
  await card.getByRole("button", { name: "Apply to both" }).click();
  await second.locator("#rail .hrq-fin").waitFor();
  assert.deepEqual(await second.evaluate(async () => {
    const saved = await window.queueStore.get("display.rail");
    return [saved.showFinished, saved.showEnded];
  }), [true, false]);
  await second.close();

  // Runs without a peak reading or a wait: no sentence about peaks, a dash, no link; the task is closed.
  const few = await open("few");
  await few.evaluate(async () => { await window.queueStore.set("display.rail", { showFinished: true }); await window.queueStore.set("display.list", { showFinished: true }); });
  const fewRail = few.locator("#rail");
  await fewRail.locator(".hrq-fin").waitFor();
  assert.equal(await fewRail.locator(".hrq-fin .hrq-fin-sum").count(), 0);
  assert.equal(await fewRail.locator(".hrq-fin .hrq-more").count(), 0);
  assert.deepEqual(await fewRail.locator(".hrq-fin-row").evaluateAll((rows) => rows.map((row) => row.querySelector(".hrq-fin-num").textContent)), ["— / 3.0", "— / 4.0"]);
  assert.match(await fewRail.locator(".hrq-fin-row").first().getAttribute("aria-label"), /No memory reading, 3\.0 GB asked$/);
  assert.equal(await fewRail.locator(".hrq-fin-bar i").evaluateAll((bars) => bars.every((bar) => bar.getBoundingClientRect().width === 0)), true);
  await fewRail.getByRole("button", { name: "Show details" }).click();
  const fewList = few.locator("#list");
  await fewList.locator(".hrq-fin").waitFor();
  assert.equal(await fewList.locator(".hrq-fin-sum").innerText(), "The longest wait was under a minute.");
  await fewList.locator(".hrq-fin-row").first().click();
  const closedDetails = fewList.getByRole("dialog");
  await closedDetails.getByText("This task is closed.").waitFor();
  assert.equal(await closedDetails.getByRole("button", { name: "Open task" }).count(), 0);
  await few.close();

  // Without a reading the spoken name still gives the ask the cell shows, on a run (here and on the rail) and on a task row.
  const noPeak = await open("fewlong");
  await noPeak.evaluate(async () => { await window.queueStore.set("display.list", { showFinished: true, finishedWindow: "24h" }); });
  await noPeak.locator("#rail").getByRole("button", { name: "Show details" }).click();
  const noPeakList = noPeak.locator("#list");
  await noPeakList.locator(".hrq-fin-grp").first().waitFor();
  assert.match(await noPeakList.locator(".hrq-fin-grp").first().getAttribute("aria-label"), /No memory reading, 3\.0 GB asked\. Press to show its newest runs$/);
  await noPeakList.locator(".hrq-fin-grp").first().click();
  assert.match(await noPeakList.locator(".hrq-fin-sub").first().getAttribute("aria-label"), /No memory reading, 3\.0 GB asked$/);
  await noPeak.close();

  // How far back: a setting under the switch on each surface, shown only while the switch is on, 1 h until chosen.
  const reach = await open("reach");
  const reachRail = reach.locator("#rail");
  const reachList = reach.locator("#list");
  await reachRail.getByRole("button", { name: "Show details" }).click();
  await reachList.locator(".hrq-seg.rest").first().waitFor();
  const pills = (frame, label) => frame.getByRole("group", { name: `${label} how far back finished runs reach` });
  await reachRail.getByRole("button", { name: "Choose how runs are shown" }).click();
  await reachRail.getByRole("tab", { name: "Rail" }).click();
  assert.equal(await reachRail.getByText("How far back").count(), 0, "not shown while Finished runs is off");
  await reachRail.getByRole("checkbox", { name: /Finished runs/ }).check();
  const railPills = pills(reachRail, "Rail");
  assert.deepEqual(await railPills.getByRole("button").allInnerTexts(), ["1 h", "6 h", "12 h", "24 h", "All kept"]);
  assert.equal(await railPills.getByRole("button", { pressed: true }).innerText(), "1 h");
  await reachRail.locator(".hrq-fin").waitFor();
  assert.equal(await reachRail.locator(".hrq-fin .hrq-sec-head").innerText().then((text) => text.replace(/\s+/g, " ")), "FINISHED 23 · last hour");
  await keep(reach, reachRail, "rail-reach-menu");
  const heading = async (frame) => (await frame.locator(".hrq-fin .hrq-sec-head").innerText()).replace(/\s+/g, " ");
  const expectHeadings = [["6 h", "FINISHED 30 · last 6 hours"], ["12 h", "FINISHED 38 · last 12 hours"], ["24 h", "FINISHED 53 · last 24 hours"], ["All kept", "FINISHED 57 · since Tue 10:15 AM"], ["1 h", "FINISHED 23 · last hour"]];
  const readCount = () => reach.evaluate(() => window.invoked.filter((name) => name === "read").length);
  for (const [label, want] of expectHeadings) {
    const readsBefore = await readCount();
    await railPills.getByRole("button", { name: label, exact: true }).click();
    await reach.waitForFunction((want) => document.querySelector("#rail .hrq-fin .hrq-sec-head")?.innerText.replace(/\s+/g, " ") === want, want);
    assert.equal(await heading(reachRail), want);
    assert.equal(await readCount(), readsBefore + 1, `${label}: one window change asks the server for exactly one read`);
    assert.equal(await reachRail.locator(".hrq-fin-row").count(), 3, `${label}: the rail still draws the newest three`);
  }
  await railPills.getByRole("button", { name: "24 h", exact: true }).click();
  await reachRail.getByRole("button", { name: "Show all 53 finished runs" }).waitFor();
  assert.equal((await saved(reach, "rail")).finishedWindow, "24h");
  assert.equal(await reachList.locator(".hrq-fin").count(), 0, "the full list keeps its own setting");
  await keep(reach, reachRail, "rail-reach-24h");
  await reach.keyboard.press("Escape");

  // The full list: one row per task, newest first, over an hour; pressing a task opens its newest runs, then all of them.
  await reachRail.getByRole("button", { name: "Show all 53 finished runs" }).click();
  await reachList.getByRole("button", { name: "Customize" }).click();
  await reachList.getByRole("tab", { name: "Full list" }).click();
  await reachList.getByRole("checkbox", { name: /Finished runs/ }).check();
  const listPills = pills(reachList, "Full list");
  assert.equal(await listPills.getByRole("button", { pressed: true }).innerText(), "1 h");
  assert.equal(await reachList.locator(".hrq-fin-grp").count(), 0, "1 h keeps one row per run");
  assert.equal(await reachList.locator(".hrq-fin-row").count(), 23);
  await listPills.getByRole("button", { name: "24 h", exact: true }).click();
  await reachList.locator(".hrq-fin-grp").first().waitFor();
  await reachList.getByRole("button", { name: "Done customizing" }).click();
  const groups = reachList.locator(".hrq-fin-grp");
  assert.equal(await groups.count(), 6);
  assert.equal(await heading(reachList), "FINISHED 53 · last 24 hours");
  assert.deepEqual(await reachList.locator(".hrq-fin-head span").allInnerTexts(), ["Task", "Last ended", "Runs", "Longest wait", "Typical peak / ask · GB"]);
  assert.deepEqual(
    (await groups.first().innerText()).split("\n").filter(Boolean),
    ["WEB-3", "Checkout", "5:14 PM", "8", "16m", "1.8 / 4.0"],
  );
  assert.deepEqual(await groups.evaluateAll((rows) => rows.map((row) => row.querySelector(".hrq-key").textContent)), ["WEB-3", "APP-7", "OPS-4", "QA-12", "API-8", "DOC-2"], "the task that ended a run most recently first");
  assert.equal(await groups.first().getAttribute("aria-expanded"), "false");
  await keep(reach, reachList, "list-reach-tasks");
  await groups.first().click();
  assert.equal(await groups.first().getAttribute("aria-expanded"), "true");
  assert.equal(await reachList.locator(".hrq-fin-sub").count(), 5, "the newest five runs of the task");
  const more = reachList.getByRole("button", { name: "Show all 8 runs of WEB-3" });
  assert.equal(await more.count(), 1);
  await keep(reach, reachList, "list-reach-task-open");
  // A run row opens its details like any finished run.
  await reachList.locator(".hrq-fin-sub").first().click();
  await reachList.getByRole("dialog").getByRole("button", { name: "Open task" }).waitFor();
  await reach.keyboard.press("Escape");
  await more.click();
  assert.equal(await reachList.locator(".hrq-fin-sub").count(), 8);
  assert.equal(await more.count(), 0);
  // Closing the task from the keyboard takes the pinned details of one of its runs with it, as a pointer press does.
  await reachList.locator(".hrq-fin-sub").first().click();
  await reachList.getByRole("dialog").waitFor();
  await reach.keyboard.press("Shift+Tab");
  assert.equal(await groups.first().evaluate((row) => row === document.activeElement), true, "Shift+Tab from the run reaches its task");
  await reach.keyboard.press("Enter");
  assert.equal(await reachList.locator(".hrq-fin-sub").count(), 0, "pressing again hides its runs");
  await reachList.getByRole("dialog").waitFor({ state: "detached" });

  // Apply to both carries the window with the switch; Reset puts back 1 h and takes the setting away with the switch.
  await reachList.getByRole("button", { name: "Customize" }).click();
  await reachList.getByRole("tab", { name: "Full list" }).click();
  // The rail is on 24 h; the list moves to 12 h, so Apply to both has a different value to carry.
  await listPills.getByRole("button", { name: "12 h", exact: true }).click();
  await reach.waitForFunction(() => document.querySelector("#list .hrq-fin .hrq-sec-head")?.innerText.replace(/\s+/g, " ") === "FINISHED 38 · last 12 hours");
  assert.equal((await saved(reach, "rail")).finishedWindow, "24h");
  const readsBeforeApply = await readCount();
  await reachList.getByRole("button", { name: "Apply to both" }).click();
  await reach.waitForFunction(() => document.querySelector("#rail .hrq-fin .hrq-sec-head")?.innerText.replace(/\s+/g, " ") === "FINISHED 38 · last 12 hours");
  assert.equal((await saved(reach, "rail")).finishedWindow, "12h");
  assert.equal(await readCount(), readsBeforeApply + 1, "Apply to both changes one window and asks for one read");
  await listPills.getByRole("button", { name: "6 h", exact: true }).click();
  await reachList.getByRole("button", { name: "Reset" }).click();
  await reachList.locator(".hrq-fin").waitFor({ state: "detached" });
  assert.equal(await reachList.getByText("How far back").count(), 0, "Reset turns Finished runs off, so its setting goes with it");
  await reachList.getByRole("checkbox", { name: /Finished runs/ }).check();
  assert.equal(await listPills.getByRole("button", { pressed: true }).innerText(), "1 h", "Reset puts back 1 h");
  assert.equal(await heading(reachList), "FINISHED 23 · last hour");

  // Both surfaces on 24 h: a reading that moves only its time, and one that changes the queue, draw the rest of the panel
  // and leave the Finished sections' own nodes untouched. The last step shows the observer sees a change if there is one.
  // What the browser paints is measured in paint.mjs.
  await reach.evaluate(async () => {
    for (const surface of ["rail", "list"]) await window.queueStore.set(`display.${surface}`, { showFinished: true, finishedWindow: "24h" });
  });
  await reachList.locator(".hrq-fin-grp").first().waitFor();
  await reachRail.locator(".hrq-fin-row").first().waitFor();
  await reach.evaluate(() => {
    window.finRow = document.querySelector("#list .hrq-fin-grp");
    window.railRow = document.querySelector("#rail .hrq-fin-row");
    window.mutations = { inside: 0, outside: 0 };
    new MutationObserver((records) => {
      for (const record of records) {
        const node = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        window.mutations[node?.closest(".hrq-fin") ? "inside" : "outside"] += 1;
      }
    }).observe(document.getElementById("root"), { subtree: true, childList: true, attributes: true, characterData: true });
  });
  const settle = () => reach.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100)))));
  await reach.evaluate(async () => {
    const current = await window.queueStore.get(window.lineKey);
    await window.queueStore.set(window.lineKey, { ...current, at: current.at + 5000 });
  });
  await settle();
  const heartbeat = await reach.evaluate(() => window.mutations);
  assert.ok(heartbeat.outside > 0, "the heartbeat reaches the panel, which draws its ages again");
  assert.equal(heartbeat.inside, 0, "and the Finished sections are not drawn again");
  await reach.evaluate(async () => {
    const current = await window.queueStore.get(window.lineKey);
    const waiting = { id: "z", taskId: "API-8", state: "waiting", joined: current.at - 60_000, demand: { cpu: 1, memoryBytes: 2 * 2 ** 30 } };
    await window.queueStore.set(window.lineKey, { ...current, at: current.at + 10_000, runs: [...current.runs, waiting] });
  });
  await settle();
  const afterQueue = await reach.evaluate(() => window.mutations);
  assert.ok(afterQueue.outside > heartbeat.outside, "a new waiting run is drawn");
  assert.equal(afterQueue.inside, 0, "and the Finished sections are not drawn again");
  assert.equal(await reach.evaluate(() => document.querySelector("#list .hrq-fin-grp") === window.finRow && document.querySelector("#rail .hrq-fin-row") === window.railRow), true);
  await reachList.locator(".hrq-fin-grp").first().click();
  assert.ok((await reach.evaluate(() => window.mutations)).inside > 0, "the observer does see the Finished section change");
  await reach.close();

  // A day of finished runs naming 40 closed tasks: the week's closed rows come with the board, and only a few of the
  // rest are looked up one by one, so the panel stays under the host's 32 subscriptions and the newest runs keep their keys.
  const many = await open("closed");
  await many.evaluate(async () => { await window.queueStore.set("display.list", { showFinished: true, finishedWindow: "24h" }); });
  await many.locator("#rail").getByRole("button", { name: "Show details" }).click();
  const manyList = many.locator("#list");
  await manyList.locator(".hrq-fin-grp").first().waitFor();
  assert.equal(await manyList.locator(".hrq-fin-grp").count(), 40);
  await many.waitForFunction(() => document.querySelectorAll("#list .hrq-fin-grp .hrq-key")[20]?.textContent === "CL-21");
  const rowKeys = await manyList.locator(".hrq-fin-grp .hrq-key").allInnerTexts();
  assert.deepEqual(rowKeys.slice(0, 21), Array.from({ length: 21 }, (_, index) => `CL-${index + 1}`), "the newest 21 keep their keys");
  assert.ok(rowKeys.slice(21).every((key) => key === "Closed task"), "the oldest are left as closed tasks");
  const asked = await many.evaluate(() => window.detailsAsked);
  // The line's own closed task (UI-5) and the eleven newest older ones fill the twelve lookups.
  assert.deepEqual([...new Set(asked)].sort(), ["UI-5", ...Array.from({ length: 11 }, (_, index) => `CL-${index + 11}`)].sort(), "twelve lookups, the newest runs' tasks");
  assert.ok(await many.evaluate(() => window.readsMost) <= 32, "within the host's subscriptions");
  assert.deepEqual(errors, []);
  await many.close();

  // The clock has seconds on it and the saved list holds 24 hours: a rail on 1 hour is cut at the actual time, so the run
  // that left an hour and 30 seconds ago is not listed there, while a surface on 24 hours lists both.
  const edge = await open("edge", "2025-01-01T17:15:55Z");
  await edge.evaluate(async () => {
    await window.queueStore.set("display.rail", { showFinished: true, finishedWindow: "1h" });
    await window.queueStore.set("display.list", { showFinished: true, finishedWindow: "24h" });
  });
  await edge.locator("#rail .hrq-fin").waitFor();
  await edge.locator("#rail").getByRole("button", { name: "Show details" }).click();
  await edge.locator("#list .hrq-fin").waitFor();
  assert.equal(await edge.locator("#rail .hrq-fin-row").count(), 1, "the rail on 1 hour lists the run inside it only");
  assert.equal(await edge.locator("#list .hrq-fin-grp").count(), 2, "the list on 24 hours lists both");
  // A screen reader hears what the cells show: the end time of a run, and a task row's longest wait and typical peak.
  assert.match(await edge.locator("#rail .hrq-fin-row").getAttribute("aria-label"), /Finished at 4:45 PM\. Ran 3m\./);
  const groupName = await edge.locator("#list .hrq-fin-grp").first().getAttribute("aria-label");
  assert.match(groupName, /1 finished run, the last ended at 4:45 PM\. Longest wait <1m\. Typical peak 0\.9 of 4\.0 GB asked\. Press to show its newest runs$/);
  await edge.close();

  // A list the server had to trim, or has kept for less time than the setting asks, says since when instead of claiming a day.
  const trimmed = await open("trimmed");
  await trimmed.evaluate(async () => { await window.queueStore.set("display.rail", { showFinished: true, finishedWindow: "24h" }); });
  await trimmed.locator("#rail .hrq-fin").waitFor();
  assert.equal((await trimmed.locator("#rail .hrq-sec-head").last().innerText()).replace(/\s+/g, " "), "FINISHED 40 · since 3:49 AM");
  await keep(trimmed, trimmed.locator("#rail"), "rail-since-trimmed");
  await trimmed.close();

  // A journal cut inside the hour says since when.
  const cut = await open("cut");
  await cut.evaluate(async () => { await window.queueStore.set("display.rail", { showFinished: true }); });
  await cut.locator("#rail .hrq-fin").waitFor();
  assert.equal((await cut.locator("#rail .hrq-sec-head").last().innerText()).replace(/\s+/g, " "), "FINISHED 9 · since 4:50 PM");
  await keep(cut, cut.locator("#rail"), "rail-since");
  await cut.close();

  // Runs that left more than an hour ago are not shown, and no heading stands without a run.
  const old = await open("old");
  await old.evaluate(async () => { await window.queueStore.set("display.rail", { showFinished: true }); });
  await old.locator("#rail .hrq-seg.rest").first().waitFor();
  assert.equal(await old.locator("#rail .hrq-fin").count(), 0);
  await old.close();

  // With nothing saved for it, the option does nothing even when on.
  const none = await open(undefined);
  await none.evaluate(async () => { await window.queueStore.set("display.rail", { showFinished: true }); });
  await none.locator("#rail .hrq-seg.rest").first().waitFor();
  assert.equal(await none.locator("#rail .hrq-fin").count(), 0);
  await none.close();

  // Asked for (HERQ-351): in narrow full-list cards down to 300 px wide (262 px inside), Finished runs columns fit with
  // no overlapping or cut text across all four views and both 1 h ungrouped and >1 h task-grouped windows, while wide
  // 800 px cards and the rail keep their inline layouts.
  const settleFrame = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const checkFinishedLayout = async (frame, at, { grouped, stackedBar, twoRow, showTitles }) => {
    const read = await frame.evaluate((root, opts) => {
      const sec = root.querySelector("section");
      const secR = sec.getBoundingClientRect();
      const fin = root.querySelector(".hrq-fin");
      const finR = fin.getBoundingClientRect();
      const faults = [];
      if (finR.left < secR.left - 0.75 || finR.right > secR.right + 0.75) {
        faults.push(`section edge exceeded (${finR.left.toFixed(1)}..${finR.right.toFixed(1)} vs ${secR.left.toFixed(1)}..${secR.right.toFixed(1)})`);
      }
      if (fin.scrollWidth > fin.clientWidth + 1) {
        faults.push(`finished scrollWidth ${fin.scrollWidth} > clientWidth ${fin.clientWidth}`);
      }
      const textBoxes = (el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const rects = [];
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (!node.textContent.trim()) continue;
          const parent = node.parentElement;
          if (!parent || parent.matches(".hrq-title") || getComputedStyle(parent).display === "none") continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const rect of range.getClientRects()) {
            if (rect.width > 0 && rect.height > 0) rects.push({ text: node.textContent.trim(), rect });
          }
        }
        return rects;
      };
      const head = fin.querySelector(".hrq-fin-head");
      const headTexts = [...head.querySelectorAll("span")]
        .filter((el) => getComputedStyle(el).display !== "none" && el.getBoundingClientRect().width > 0)
        .map((el) => el.textContent.trim());
      const rows = [head, ...fin.querySelectorAll(".hrq-fin-row")];
      let barChecked = 0;
      let titleChecked = 0;
      for (const [ri, row] of rows.entries()) {
        const rowR = row.getBoundingClientRect();
        if (rowR.left < secR.left - 0.75 || rowR.right > secR.right + 0.75) {
          faults.push(`row ${ri} crosses card edge`);
        }
        const cells = [...row.children].flatMap((child) => getComputedStyle(child).display === "contents" ? [...child.children] : [child]);
        const boxes = [];
        for (const cell of cells) {
          if (getComputedStyle(cell).display === "none") continue;
          const r = cell.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          if (r.left < secR.left - 0.75 || r.right > secR.right + 0.75) {
            faults.push(`row ${ri} cell "${cell.textContent.trim()}" outside card`);
          }
          for (const t of textBoxes(cell)) {
            if (t.rect.left < r.left - 1 || t.rect.right > r.right + 1) {
              faults.push(`row ${ri} text "${t.text}" overflows cell`);
            }
            if (t.rect.left < secR.left - 0.75 || t.rect.right > secR.right + 0.75) {
              faults.push(`row ${ri} text "${t.text}" outside card`);
            }
          }
          for (const sub of [cell, ...cell.querySelectorAll("*")]) {
            if (sub.matches(".hrq-title") || getComputedStyle(sub).display === "none") continue;
            if (sub.scrollWidth > sub.clientWidth + 1 && getComputedStyle(sub).display !== "inline") {
              faults.push(`row ${ri} clipped "${sub.textContent.trim()}" (${sub.scrollWidth} > ${sub.clientWidth})`);
            }
          }
          boxes.push({ text: cell.textContent.trim() || cell.className, r });
        }
        for (let a = 0; a < boxes.length; a++) {
          for (let b = a + 1; b < boxes.length; b++) {
            const ox = Math.min(boxes[a].r.right, boxes[b].r.right) - Math.max(boxes[a].r.left, boxes[b].r.left);
            const oy = Math.min(boxes[a].r.bottom, boxes[b].r.bottom) - Math.max(boxes[a].r.top, boxes[b].r.top);
            if (ox > 0.5 && oy > 0.5) {
              faults.push(`row ${ri} overlap "${boxes[a].text}" vs "${boxes[b].text}"`);
            }
          }
        }
        if (ri > 0) {
          const bar = row.querySelector(".hrq-fin-bar");
          const num = row.querySelector(".hrq-fin-num");
          if (bar && num) {
            const barR = bar.getBoundingClientRect();
            const numR = num.getBoundingClientRect();
            barChecked++;
            if (barR.width < 36) faults.push(`row ${ri} bar too narrow (${barR.width.toFixed(1)}px)`);
            if (opts.stackedBar) {
              if (barR.top < numR.bottom - 0.5) faults.push(`row ${ri} bar not stacked below peak figure`);
            } else if (barR.right > numR.left + 0.5) {
              faults.push(`row ${ri} inline bar crosses peak figure`);
            }
          }
          const title = row.querySelector(".hrq-title");
          if (title) {
            titleChecked++;
            const shown = getComputedStyle(title).display !== "none" && title.getBoundingClientRect().width > 0;
            if (shown !== opts.showTitles) faults.push(`row ${ri} title visibility=${shown}, expected ${opts.showTitles}`);
          }
          if (opts.grouped) {
            const firstR = row.children[0].getBoundingClientRect();
            const secondR = row.children[1].getBoundingClientRect();
            const isTwoRow = secondR.top >= firstR.bottom - 0.5;
            if (isTwoRow !== opts.twoRow) faults.push(`row ${ri} twoRow=${isTwoRow}, expected ${opts.twoRow}`);
          }
        }
      }
      for (const moreBtn of fin.querySelectorAll(".hrq-fin-all")) {
        const mr = moreBtn.getBoundingClientRect();
        if (mr.left < secR.left - 0.75 || mr.right > secR.right + 0.75 || moreBtn.scrollWidth > moreBtn.clientWidth + 1) {
          faults.push(`Show all button clipped (${moreBtn.textContent})`);
        }
      }
      return { faults, headTexts, barChecked, titleChecked };
    }, { grouped, stackedBar, twoRow, showTitles });
    assert.deepEqual(read.faults, [], `${at}: ${read.faults.slice(0, 5).join("; ")}`);
    assert.deepEqual(
      read.headTexts,
      grouped ? ["Task", "Last ended", "Runs", "Longest wait", "Typical peak / ask · GB"] : ["Task", "Ran", "Waited", "Peak / ask · GB"],
      `${at}: expected visible headers`,
    );
    assert.ok(read.barChecked > 0, `${at}: checked no peak bars`);
    assert.ok(read.titleChecked > 0, `${at}: checked no task titles`);
  };

  // 1 h ungrouped Finished runs: all four views at 300 px dark, plus 300 px light, 320, 380, 500 and 800 px in Room map.
  for (const theme of ["dark", "light"]) {
    const narrow1h = await open("all");
    if (theme === "light") await narrow1h.addStyleTag({ content: LIGHT });
    await narrow1h.evaluate(async () => {
      await window.queueStore.set("display.rail", { showFinished: true });
      await window.queueStore.set("display.list", { showFinished: true });
    });
    await narrow1h.locator("#rail").getByRole("button", { name: "Show details" }).click();
    const list1h = narrow1h.locator("#list");
    await list1h.locator(".hrq-fin-row").first().waitFor();
    const widths = theme === "dark"
      ? [[300, true, false], [320, true, false], [380, true, true], [500, false, true], [800, false, true]]
      : [[300, true, false]];
    for (const [width, stackedBar, showTitles] of widths) {
      await list1h.evaluate((el, w) => { el.style.width = `${w}px`; }, width);
      await settleFrame(narrow1h);
      if (theme === "dark" && width === 300) {
        for (const view of ["zen", "room", "tiles", "timeline"]) {
          await setView(narrow1h, view);
          await settleFrame(narrow1h);
          await checkFinishedLayout(list1h, `1h list 300px ${view} dark`, { grouped: false, stackedBar, twoRow: false, showTitles });
        }
        await setView(narrow1h, "room");
        await settleFrame(narrow1h);
        // Pinned finished-run details and focus ring stay inside the 300 px card.
        const firstRow = list1h.locator(".hrq-fin-row").first();
        await firstRow.evaluate((el) => el.focus({ focusVisible: true }));
        const ringOverflow = await list1h.evaluate((root) => {
          const cardR = root.querySelector(".hrq-card").getBoundingClientRect();
          const row = root.querySelector(".hrq-fin-row");
          const st = getComputedStyle(row);
          const w = st.outlineStyle === "none" ? 0 : parseFloat(st.outlineWidth);
          const off = parseFloat(st.outlineOffset);
          const r = row.getBoundingClientRect();
          return {
            drawn: w > 0,
            left: cardR.left - (r.left - w - off),
            right: (r.right + w + off) - cardR.right,
          };
        });
        assert.ok(ringOverflow.drawn && ringOverflow.left <= 0.5 && ringOverflow.right <= 0.5,
          `1h list 300px focus ring cut: ${JSON.stringify(ringOverflow)}`);
        await firstRow.click();
        const details = list1h.getByRole("dialog");
        await details.getByRole("button", { name: "Open task" }).waitFor();
        await settleFrame(narrow1h);
        const detOverflow = await list1h.evaluate((root) => {
          const secR = root.querySelector("section").getBoundingClientRect();
          const box = root.querySelector(".hrq-tip.pin");
          const br = box.getBoundingClientRect();
          const btn = [...box.querySelectorAll("button")].find((b) => b.textContent.trim() === "Open task").getBoundingClientRect();
          const rowR = root.querySelector(".hrq-fin-row").getBoundingClientRect();
          return { boxRight: br.right - secR.right, btnRight: btn.right - secR.right, rowRight: rowR.right - secR.right, scroll: box.scrollWidth - box.clientWidth };
        });
        assert.ok(detOverflow.boxRight <= 0.75 && detOverflow.btnRight <= 0.75 && detOverflow.rowRight <= 0.75 && detOverflow.scroll <= 1,
          `1h list 300px pinned details overflow: ${JSON.stringify(detOverflow)}`);
        await narrow1h.keyboard.press("Escape");
      } else {
        await checkFinishedLayout(list1h, `1h list ${width}px ${theme}`, { grouped: false, stackedBar, twoRow: false, showTitles });
      }
      if (width === 300) await keep(narrow1h, list1h, `list-fin-1h-300-${theme}`);
    }
    // Rail at 300 px keeps its 4-track inline bar beside the peak figure.
    if (theme === "dark") {
      const rail1h = narrow1h.locator("#rail");
      await rail1h.evaluate((el) => { el.style.width = "300px"; });
      await settleFrame(narrow1h);
      const railOk = await rail1h.evaluate((root) => {
        const row = root.querySelector(".hrq-fin-row");
        const bar = row.querySelector(".hrq-fin-bar").getBoundingClientRect();
        const num = row.querySelector(".hrq-fin-num").getBoundingClientRect();
        return bar.width >= 36 && bar.right <= num.left + 0.5 && root.querySelector(".hrq-fin").scrollWidth <= root.querySelector(".hrq-fin").clientWidth + 1;
      });
      assert.equal(railOk, true, "rail 300px Finished runs keeps inline bar without overflow");
    }
    await narrow1h.close();
  }

  // >1 h grouped Finished runs (24 h): collapsed and expanded across 300 (dark & light), 320, 380, 500 and 800 px.
  for (const theme of ["dark", "light"]) {
    const narrow24h = await open("reach");
    if (theme === "light") await narrow24h.addStyleTag({ content: LIGHT });
    await narrow24h.evaluate(async () => {
      await window.queueStore.set("display.list", { showFinished: true, finishedWindow: "24h" });
    });
    await narrow24h.locator("#rail").getByRole("button", { name: "Show details" }).click();
    const list24h = narrow24h.locator("#list");
    await list24h.locator(".hrq-fin-grp").first().waitFor();
    const widths = theme === "dark"
      ? [[300, true, true, false], [320, true, true, false], [380, true, true, true], [500, true, false, true], [800, false, false, true]]
      : [[300, true, true, false]];
    for (const [width, stackedBar, twoRow, showTitles] of widths) {
      await list24h.evaluate((el, w) => { el.style.width = `${w}px`; }, width);
      await settleFrame(narrow24h);
      await checkFinishedLayout(list24h, `24h list ${width}px ${theme} collapsed`, { grouped: true, stackedBar, twoRow, showTitles });
      await list24h.locator(".hrq-fin-grp").first().click();
      await list24h.locator(".hrq-fin-sub").first().waitFor();
      await settleFrame(narrow24h);
      await checkFinishedLayout(list24h, `24h list ${width}px ${theme} expanded`, { grouped: true, stackedBar, twoRow, showTitles });
      if (width === 300) {
        await keep(narrow24h, list24h, `list-fin-24h-300-${theme}`);
        if (theme === "dark") {
          await list24h.locator(".hrq-fin-sub").first().click();
          const subDetails = list24h.getByRole("dialog");
          await subDetails.getByRole("button", { name: "Open task" }).waitFor();
          await settleFrame(narrow24h);
          const subOverflow = await list24h.evaluate((root) => {
            const secR = root.querySelector("section").getBoundingClientRect();
            const box = root.querySelector(".hrq-tip.pin");
            return { right: box.getBoundingClientRect().right - secR.right, scroll: box.scrollWidth - box.clientWidth };
          });
          assert.ok(subOverflow.right <= 0.75 && subOverflow.scroll <= 1, `24h sub-row 300px details overflow: ${JSON.stringify(subOverflow)}`);
          await narrow24h.keyboard.press("Escape");
        }
      }
      await list24h.locator(".hrq-fin-grp").first().click();
      await list24h.locator(".hrq-fin-sub").first().waitFor({ state: "detached" });
    }
    await narrow24h.close();
  }

  // Narrow 300 px stress cases: long keys, Closed task, hour-plus ran/waited durations, large peak/ask and missing peaks.
  const stress = await open("all");
  await stress.locator("#rail").getByRole("button", { name: "Show details" }).click();
  const stressList = stress.locator("#list");
  await stress.evaluate(async (finKey) => {
    const GB = 2 ** 30;
    const now = Date.now();
    const min = 60_000;
    window.setBoard([
      { key: "PLATFORM-98765", title: "Platform release build", shortTitle: "Platform build", priority: 1 },
      { key: "SHOP-1364", title: "Checkout stress test", shortTitle: "Checkout stress", priority: 2 },
    ]);
    const runs = [
      { id: "s1", taskId: "PLATFORM-98765", demand: { cpu: 4, memoryBytes: Math.round(125.8 * GB) }, joined: now - 132 * min, admitted: now - 67 * min, stopped: now - 2 * min, left: now - 2 * min, peakBytes: Math.round(100.5 * GB) },
      { id: "s2", taskId: "UNKNOWN-CLOSED", demand: { cpu: 2, memoryBytes: 4 * GB }, joined: now - 90 * min, admitted: now - 25 * min, stopped: now - 5 * min, left: now - 5 * min, peakBytes: Math.round(4.4 * GB) },
      { id: "s3", taskId: "SHOP-1364", demand: { cpu: 2, memoryBytes: 3 * GB }, joined: now - 20 * min, admitted: now - 20 * min, stopped: now - 10 * min, left: now - 10 * min },
    ];
    await window.queueStore.set(finKey, window.packFinished({ from: now - 24 * 60 * min, window: Infinity, runs }));
    await window.queueStore.set("display.list", { showFinished: true, finishedWindow: "1h" });
  }, FINISHED_KEY);
  await stressList.locator(".hrq-fin-row").first().waitFor();
  await stressList.evaluate((el) => { el.style.width = "300px"; });
  await settleFrame(stress);
  assert.deepEqual(await stressList.locator(".hrq-fin-row .hrq-key").allInnerTexts(), ["PLATFORM-98765", "Closed task", "SHOP-1364"], "stress case draws all three keys");
  assert.match(await stressList.locator(".hrq-fin").innerText(), /1h 5m[\s\S]*100\.5 \/ 125\.8/, "stress case draws hour-plus duration and large peak/ask");
  await checkFinishedLayout(stressList, "1h list 300px long keys and durations", { grouped: false, stackedBar: true, twoRow: false, showTitles: false });
  await keep(stress, stressList, "list-fin-stress-1h-300");
  await stress.evaluate(async () => { await window.queueStore.set("display.list", { showFinished: true, finishedWindow: "24h" }); });
  await stressList.locator(".hrq-fin-grp").first().waitFor();
  await stressList.locator(".hrq-fin-grp").first().click();
  await stressList.locator(".hrq-fin-sub").first().waitFor();
  await settleFrame(stress);
  assert.deepEqual(await stressList.locator(".hrq-fin-grp .hrq-key").allInnerTexts(), ["PLATFORM-98765", "Closed task", "SHOP-1364"], "24h stress case draws all three task groups");
  await checkFinishedLayout(stressList, "24h list 300px long keys and durations", { grouped: true, stackedBar: true, twoRow: true, showTitles: false });
  await keep(stress, stressList, "list-fin-stress-24h-300");
  await stress.close();

  assert.deepEqual(errors, []);
  if (output) {
    await mkdir(output);
    for (const [name, bytes] of pictures) await writeFile(join(output, name), bytes);
    console.log(`${pictures.size} pictures kept in ${output}`);
  }
  console.log("finished journey passed");
} finally {
  await browser.close();
}
