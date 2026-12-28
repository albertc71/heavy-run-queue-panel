import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { eased } from "./eased.mjs";
import { LIGHT } from "./light-theme.mjs";
import { checkBlockScale, checkOverEnd, renderedLines } from "./over-end.mjs";

// Asked for (HERQ-130 parts processor-asks): a memory block past its ask grows an orange end; a Reserved room switch for
// each surface, off by default, in the rail's menu and Customize, drawn as a dashed block at each bar's end, carried by
// Apply to both and put back by Reset. Free and Memory now take what Infinitary keeps back out with the switch off too
// (HERQ-168, HERQ-310), so off leaves each bar's end empty.
// Pass a new folder to keep a picture of each state: node room.mjs <new-directory>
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
async function open(flags = {}) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 1500 }, deviceScaleFactor: 2, locale: "en-US", timezoneId: "UTC", offline: true });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.setFixedTime(new Date("2025-01-01T17:15:00Z"));
  await page.setContent('<main id="root"></main>');
  await page.evaluate((flags) => Object.assign(window, flags), flags);
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate(() => window.queueStore.set("view", { view: "room", where: "both" }));
  await page.locator("#rail").getByRole("button", { name: "Show details" }).click();
  await page.locator("#list .hrq-seg.other").first().waitFor();
  return page;
}
async function keep(page, frame, name) {
  if (!output) return;
  await page.mouse.move(0, 0);
  pictures.set(`${name}.png`, await frame.screenshot({ animations: "disabled" }));
}
const saved = (page, surface) => page.evaluate((surface) => window.queueStore.get(`display.${surface}`), surface);
const lane = (frame, index) => frame.locator(".hrq-lane").nth(index);
const headings = async (frame) => [await lane(frame, 0).locator(".hrq-lane-s").innerText(), await lane(frame, 1).locator(".hrq-lane-s").innerText()];
// The fixture's warning colour (--warn in frame.css), as the canvas reads it.
const WARN = [255, 165, 75];
/** A computed colour of any form as [r, g, b, a], read back from one canvas pixel. */
const rgba = (page, color) => page.evaluate((color) => {
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  context.clearRect(0, 0, 1, 1);
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  return [...context.getImageData(0, 0, 1, 1).data];
}, color);

/**
 * DOC-2 uses more than it asked for on the processors and the memory bar: its use line is the warning colour, the end past
 * the ask is tinted by it with a warning edge, and APP-7, within its ask, is neither.
 */
async function orangeEnds(page, frame, id) {
  const read = (block) => block.evaluate((el) => {
    const end = el.querySelector(".hrq-seg-over");
    return {
      fill: getComputedStyle(el.querySelector(".hrq-seg-fill")).backgroundColor,
      edge: end && getComputedStyle(end).borderLeftColor,
      tint: end && getComputedStyle(end).backgroundColor,
      block: getComputedStyle(el).backgroundColor,
    };
  });
  for (const index of [0, 1]) {
    const over = await read(lane(frame, index).locator(".hrq-seg.run", { hasText: "DOC-2" }));
    const label = `${id} ${index === 0 ? "processors" : "memory"} bar`;
    assert.deepEqual((await rgba(page, over.fill)).slice(0, 3), WARN, `${label}: the use line is the warning colour`);
    assert.deepEqual((await rgba(page, over.edge)).slice(0, 3), WARN, `${label}: the end past the ask has a warning edge`);
    const [r, g, b, a] = await rgba(page, over.tint);
    const [br, bg, bb] = await rgba(page, over.block);
    assert.ok(a > 0 && r > b && r - br > 40, `${label}: the end past the ask is tinted warm (${r},${g},${b},${a}) against the block's ${br},${bg},${bb}`);
  }
  const calm = await read(lane(frame, 0).locator(".hrq-seg.run", { hasText: "APP-7" }));
  assert.notDeepEqual((await rgba(page, calm.fill)).slice(0, 3), WARN, `${id} a block within its ask is not the warning colour`);
  assert.equal(calm.edge, null, `${id} and has no end past its ask`);
}
// A task's second waiting run is behind its runs button.
async function secondRun(frame) {
  const runs = frame.getByRole("button", { name: "2 runs of QA-12" });
  if (await runs.getAttribute("aria-expanded") === "false") await runs.click();
  return frame.locator(".hrq-wait-sub, .hrq-zen-sub").and(frame.getByRole("button", { name: /^QA-12\./ })).nth(1);
}
const keyLines = async (frame) => (await frame.locator(".hrq-room-keys span").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());

try {
  // A memory block past its ask grows an orange end that starts where the ask ended, and its use line stays orange.
  // DOC-2 holds 3.6 GB of its 3 GB ask, so other apps are 2.6 GB and 3.4 GB are left, 1.8 GB of it free for runs.
  const over = await open({ docMemoryGb: 3.6 });
  for (const [id, frame] of [["rail", over.locator("#rail")], ["list", over.locator("#list")]]) {
    assert.deepEqual(await headings(frame), ["3.36 free for runs", "1.8 GB free for runs"], `${id} headings`);
    const block = lane(frame, 1).locator(".hrq-seg.run", { hasText: "DOC-2" });
    await eased(block);
    const parts = await block.evaluate((el) => {
      const edge = el.getBoundingClientRect().left + el.clientLeft;
      return {
        inner: el.clientWidth,
        overAt: el.querySelector(".hrq-seg-over").getBoundingClientRect().left - edge,
        fill: el.querySelector(".hrq-seg-fill").getBoundingClientRect().width,
        fillOrange: el.querySelector(".hrq-seg-fill").classList.contains("excess"),
        idle: !!el.querySelector(".hrq-seg-idle"),
      };
    });
    assert.ok(Math.abs(parts.overAt / parts.inner - 3 / 3.6) < 0.01, `${id} orange end begins at the ask: ${parts.overAt} of ${parts.inner}px`);
    assert.ok(Math.abs(parts.fill - parts.inner) <= 1 && parts.fillOrange, `${id} use line fills the block and is orange`);
    assert.equal(parts.idle, false, `${id} a memory block draws no hollow end`);
    // Both bars' orange is the same warning colour: the use line and the end past the ask.
    await orangeEnds(over, frame, id);
    // APP-7's memory block keeps its unused part solid: no hollow end and no orange end.
    const solid = await lane(frame, 1).locator(".hrq-seg.run", { hasText: "APP-7" }).evaluate((el) => !el.querySelector(".hrq-seg-idle") && !el.querySelector(".hrq-seg-over"));
    assert.equal(solid, true, `${id} APP-7 memory block is solid`);
  }
  await keep(over, over.locator("#list"), "list-memory-over");
  await over.close();

  // Off by default: no switch on, no dashed block, no second key line; the menus offer the switch unticked.
  const page = await open();
  const rail = page.locator("#rail");
  const list = page.locator("#list");
  for (const frame of [rail, list]) {
    assert.equal(await frame.locator(".hrq-seg.reserved").count(), 0, "no reserved block by default");
    assert.deepEqual((await keyLines(frame)).filter((line) => /^Reserved/.test(line)), [], "no reserved key line by default");
  }
  // Off, chosen over a blank end: a divider on free's edge marks where each bar's reserve begins, with nothing drawn in
  // it, and hovering that end says what is kept back.
  const RESERVES = [
    [0, "0.84 of this computer’s 12 processors", /What Infinitary keeps back from heavy runs: a fifth of the idle processors/],
    [1, "1.6 GB of this computer’s 16 GB", /What Infinitary keeps back from heavy runs: the greater of 512 MB or a tenth of memory/],
  ];
  for (const [index, amount, words] of RESERVES) {
    const end = lane(rail, index).locator(".hrq-seg.kept");
    assert.deepEqual(await end.evaluate((el) => [getComputedStyle(el).borderTopStyle, getComputedStyle(el).backgroundImage, el.textContent]), ["none", "none", ""]);
    assert.match(await lane(rail, index).locator(".hrq-seg.rest").evaluate((el) => getComputedStyle(el).boxShadow), /-1px 0px 0px 0px inset/);
    await end.hover();
    const tip = rail.getByRole("status");
    await tip.waitFor();
    assert.match(await tip.innerText(), new RegExp(`^Reserved\\s+${amount}`));
    assert.match(await tip.innerText(), words);
    await page.mouse.move(0, 0);
  }
  await keep(page, rail, "rail-reserve-off");

  assert.equal(await saved(page, "rail"), undefined);
  await rail.getByRole("button", { name: "Choose how runs are shown" }).click();
  await rail.getByRole("tab", { name: "Rail" }).click();
  const railSwitch = rail.getByRole("checkbox", { name: /Reserved room/ });
  assert.equal(await railSwitch.isChecked(), false);
  assert.match(await rail.getByText("What Infinitary keeps back from heavy runs").innerText(), /^What Infinitary keeps back from heavy runs$/);
  await keep(page, rail, "rail-reserved-menu");

  // On for the rail alone: reserved blocks at the end of each bar, free takes them out, the full list keeps its own setting.
  await railSwitch.check();
  await rail.locator(".hrq-seg.reserved").first().waitFor();
  assert.equal((await saved(page, "rail")).showReserved, true);
  assert.equal(await list.locator(".hrq-seg.reserved").count(), 0, "the full list keeps its own setting");
  assert.deepEqual(await headings(list), ["3.36 free for runs", "1.2 GB free for runs"], "free is the same with the switch off");
  await page.keyboard.press("Escape");
  assert.deepEqual(await headings(rail), ["3.36 free for runs", "1.2 GB free for runs"]);
  assert.equal(await rail.locator(".hrq-seg.reserved").count(), 2);
  for (const [index, share] of [[0, 0.84 / 12], [1, 1.6 / 16]]) {
    const bar = lane(rail, index).locator(".hrq-bar");
    const reserved = bar.locator(".hrq-seg.reserved");
    const [box, track, last] = await Promise.all([reserved.boundingBox(), bar.evaluate((el) => el.clientWidth), bar.locator(".hrq-room").boundingBox()]);
    assert.ok(Math.abs(box.width / track - share) < 0.02, `reserved block ${box.width}px of ${track}px`);
    // It is the last block, at the bar's end, after free.
    assert.ok(box.x + box.width >= last.x + last.width - 1, "the reserved block ends the bar");
    assert.equal(await reserved.getAttribute("aria-label"), index === 0 ? "Reserved by Infinitary: 0.84 processors" : "Reserved by Infinitary: 1.6 GB");
    assert.equal(await reserved.evaluate((el) => getComputedStyle(el).borderTopStyle), "dashed");
  }
  assert.deepEqual(await keyLines(rail), [
    "Hollow: 0.9 asked but idle, free to Infinitary",
    "Held unused: 1.8 GB · 4.6 GB RAM unused",
    "Reserved by Infinitary: 0.84 processors, 1.6 GB",
  ]);
  // The processors bar's gap is 3.3 less the reserve, and free keeps the hollow end: 2.46 and 0.9 make 3.36.
  assert.equal(await lane(rail, 0).locator(".hrq-seg.rest").getAttribute("aria-label"), "Free processors: 3.36, 0.9 of them asked for by running runs but idle");
  assert.equal(await lane(rail, 0).locator(".hrq-seg.rest").evaluate((el) => getComputedStyle(el).boxShadow), "none", "the drawn block needs no divider");
  await keep(page, rail, "rail-reserved");

  // What each reserved block says on hover, and that the free block says the reserve is already out.
  for (const [index, amount, words] of RESERVES) {
    await lane(rail, index).locator(".hrq-seg.reserved").hover();
    const tip = rail.getByRole("status");
    await tip.waitFor();
    assert.match(await tip.innerText(), new RegExp(`^Reserved\\s+${amount}`));
    assert.match(await tip.innerText(), words);
    assert.doesNotMatch(await tip.innerText(), /will start|starts (in|at|soon|next)|start now/i);
    await page.mouse.move(0, 0);
  }
  await lane(rail, 0).locator(".hrq-seg.rest").hover();
  await rail.getByRole("status").waitFor();
  assert.match(await rail.getByRole("status").innerText(), /The reserve is already taken out\./);
  await page.mouse.move(0, 0);

  // Memory now counts the reserve: QA-12's 2 GB ask is 0.8 GB short of the 1.2 GB free.
  await (await secondRun(rail)).click();
  const tip = rail.getByRole("dialog");
  const mem = tip.locator(".hrq-mem");
  await mem.waitFor();
  assert.match(await mem.locator(".hrq-mem-h").innerText(), /^Memory now\s+0\.8 GB short$/);
  assert.match(await mem.locator(".hrq-mem-key").innerText(), /runs hold 9\.4 GB\s+other apps 3\.8 GB\s+QA-12 needs 2 GB\s+reserved 1\.6 GB/);
  assert.match(await tip.innerText(), /Memory only: Infinitary also checks processors and starts runs in line order, so a run that fits can still wait\./);
  assert.doesNotMatch(await tip.innerText(), /safety margin/);
  const [box, bar, reserved] = await Promise.all([tip.boundingBox(), mem.locator(".hrq-mem-bar").boundingBox(), mem.locator(".hrq-mem-bar .reserved").boundingBox()]);
  assert.ok(reserved.x >= bar.x && reserved.x + reserved.width <= bar.x + bar.width + 0.5 && reserved.x + reserved.width >= bar.x + bar.width - 3, "the reserve is the bar's last part");
  assert.ok(bar.x >= box.x - 0.5 && bar.x + bar.width <= box.x + box.width + 0.5, "the bar is inside the details");
  await keep(page, rail, "rail-reserved-memory-now");
  await page.keyboard.press("Escape");
  // The list's Memory now counts the reserve with its switch off.
  await (await secondRun(list)).click();
  assert.match(await list.getByRole("dialog").locator(".hrq-mem-h").innerText(), /^Memory now\s+0\.8 GB short$/);
  assert.match(await list.getByRole("dialog").locator(".hrq-mem-key").innerText(), /reserved 1\.6 GB/);
  await page.keyboard.press("Escape");

  // Labels and legend off: the key lines go, and the blocks stay.
  await rail.getByRole("button", { name: "Choose how runs are shown" }).click();
  await rail.getByRole("tab", { name: "Rail" }).click();
  await rail.getByRole("checkbox", { name: /Labels and legend/ }).uncheck();
  await rail.locator(".hrq-room-keys").waitFor({ state: "detached" });
  assert.equal(await rail.locator(".hrq-seg.reserved").count(), 2, "the blocks stay without the legend");
  assert.equal(await rail.locator(".hrq-seg.reserved .hrq-seg-txt").count(), 0, "and are not labelled");
  await rail.getByRole("checkbox", { name: /Labels and legend/ }).check();
  await rail.locator(".hrq-room-keys").waitFor();
  await page.keyboard.press("Escape");

  // The full list has its own switch in Customize; Apply to both carries it to the rail and Reset puts it back.
  await list.getByRole("button", { name: "Customize" }).click();
  await list.getByRole("tab", { name: "Full list" }).click();
  const listSwitch = list.getByRole("checkbox", { name: /Reserved room/ });
  assert.equal(await listSwitch.isChecked(), false);
  await listSwitch.check();
  await list.locator(".hrq-seg.reserved").first().waitFor();
  assert.deepEqual(await headings(list), ["3.36 free for runs", "1.2 GB free for runs"]);
  assert.deepEqual(await keyLines(list), [
    "Hollow ends: 0.9 processors asked for but idle. Infinitary counts processors from use, so it counts these as free.",
    "Held memory: 1.8 GB asked but unused (4.6 GB unused on this computer). Runs hold their whole ask, so it is not free.",
    "Reserved by Infinitary: 0.84 processors, 1.6 GB",
  ]);
  assert.equal(
    (await list.locator("p", { hasText: "Each bar is this computer" }).innerText()).replace(/\s+/g, " ").includes("Free is what is left after the runs, other apps and the dashed block at the end, which Infinitary keeps back; on the processors bar it counts the free part of the hollow ends too. Infinitary also starts runs in line order, so free room is not a promise to start."),
    true,
    "the guide names the dashed block",
  );
  await keep(page, list, "list-reserved");
  // Reset puts the list back, with the switch off; the rail keeps its own until it is reset.
  await list.getByRole("button", { name: "Reset" }).click();
  await list.locator(".hrq-seg.reserved").first().waitFor({ state: "detached" });
  assert.equal((await saved(page, "list")).showReserved, false);
  assert.equal(await rail.locator(".hrq-seg.reserved").count(), 2, "the rail keeps its own setting");
  // The rail starts off, so Apply to both has a value to copy: its switch, saved setting and bars all have to change.
  await rail.getByRole("button", { name: "Choose how runs are shown" }).click();
  await rail.getByRole("tab", { name: "Rail" }).click();
  await rail.getByRole("checkbox", { name: /Reserved room/ }).uncheck();
  await rail.locator(".hrq-seg.reserved").first().waitFor({ state: "detached" });
  assert.equal((await saved(page, "rail")).showReserved, false);
  await page.keyboard.press("Escape");
  await listSwitch.check();
  await list.locator(".hrq-seg.reserved").first().waitFor();
  assert.equal(await rail.locator(".hrq-seg.reserved").count(), 0, "the rail is off before Apply to both");
  await list.getByRole("button", { name: "Apply to both" }).click();
  await rail.locator(".hrq-seg.reserved").first().waitFor();
  assert.equal((await saved(page, "rail")).showReserved, true, "Apply to both carries the switch on");
  assert.deepEqual(await headings(rail), ["3.36 free for runs", "1.2 GB free for runs"]);
  // And off again: the list goes off, and Apply to both takes the rail's reserve away.
  await listSwitch.uncheck();
  await list.locator(".hrq-seg.reserved").first().waitFor({ state: "detached" });
  assert.equal(await rail.locator(".hrq-seg.reserved").count(), 2, "the rail keeps its reserve until Apply to both");
  await list.getByRole("button", { name: "Apply to both" }).click();
  await rail.locator(".hrq-seg.reserved").first().waitFor({ state: "detached" });
  assert.equal((await saved(page, "rail")).showReserved, false, "Apply to both carries the switch off too");
  await page.close();

  // A computer with little or nothing left to reserve: the reserve is never drawn wider than what is left, and free never
  // goes below zero. 15.75 GB in use leaves nothing to draw (the runs' 9.4 GB and other apps take more than the 16 GB), and
  // 13.95 GB leaves 0.25 GB. Either way the key line and Memory now name the whole 1.6 GB Infinitary keeps back.
  for (const { usedGb, drawableGb } of [{ usedGb: 15.75, drawableGb: 0 }, { usedGb: 13.95, drawableGb: 0.25 }]) {
    const crowded = await open({ memoryUsedGb: usedGb });
    await crowded.evaluate(async () => { for (const surface of ["rail", "list"]) await window.queueStore.set(`display.${surface}`, { showReserved: true }); });
    for (const [id, frame] of [["rail", crowded.locator("#rail")], ["list", crowded.locator("#list")]]) {
      const label = `${id} with ${drawableGb} GB drawable`;
      await frame.locator(".hrq-seg.reserved").first().waitFor();
      assert.equal(await lane(frame, 1).locator(".hrq-lane-s").innerText(), "0 GB free for runs", `${label}: nothing is free`);
      assert.equal(await lane(frame, 1).locator(".hrq-seg.reserved").count(), drawableGb > 0 ? 1 : 0, `${label}: the memory bar's reserve`);
      if (drawableGb > 0) {
        const bar = lane(frame, 1).locator(".hrq-bar");
        const [reserved, track] = await Promise.all([bar.locator(".hrq-seg.reserved").boundingBox(), bar.evaluate((el) => el.clientWidth)]);
        assert.ok(Math.abs(reserved.width / track - drawableGb / 16) < 0.02, `${label}: the memory reserve is ${reserved.width}px of ${track}px`);
      }
      assert.equal(await lane(frame, 0).locator(".hrq-seg.reserved").count(), 1, `${label}: the processors bar still has room`);
      assert.deepEqual((await keyLines(frame)).filter((line) => /^Reserved/.test(line)), [
        id === "rail"
          ? `Reserved: 0.84 CPU, 1.6 GB (${drawableGb} fits)`
          : `Reserved by Infinitary: 0.84 processors, 1.6 GB (${drawableGb} GB drawn)`,
      ], label);
      await (await secondRun(frame)).click();
      const details = frame.getByRole("dialog");
      await details.locator(".hrq-mem").waitFor();
      assert.match(await details.locator(".hrq-mem-key").innerText(), /reserved 1\.6 GB/, `${label}: Memory now names the whole reserve`);
      assert.match(await details.locator(".hrq-mem").getAttribute("aria-label"), /Infinitary reserves 1\.6 GB\. Memory only; processors and the line's order also decide a start\./, label);
      assert.doesNotMatch(await details.innerText(), /safety margin/, label);
      // What is drawn in the bar is what there is room for: nothing past its end, and no outline of a part with no room.
      const bar = details.locator(".hrq-mem-bar");
      const box = await bar.boundingBox();
      for (const part of await bar.locator("i").all()) {
        const rect = await part.boundingBox();
        assert.ok(rect.x >= box.x - 0.5 && rect.x + rect.width <= box.x + box.width + 0.5, `${label}: a part of Memory now's bar hangs past its end`);
      }
      assert.equal(await bar.locator("i.reserved").count(), drawableGb > 0 ? 1 : 0, `${label}: Memory now's reserve drawing`);
      assert.equal(await bar.locator("i.need").count(), 0, `${label}: no room for the run's ask`);
      if (drawableGb > 0) {
        const reserved = await bar.locator("i.reserved").boundingBox();
        assert.ok(Math.abs(reserved.width / box.width - drawableGb / 16) < 0.02, `${label}: Memory now draws only the ${drawableGb} GB left`);
      }
      await crowded.keyboard.press("Escape");
    }
    await crowded.close();
  }

  // Every run uses what it asked for: no hollow end, no key for it, nothing to explain on the run's hover.
  // Memory still holds 1.8 GB unused of 4.6 GB unused OS RAM, so the Held unused key line stays.
  const used = await open({ appCpu: 4 });
  for (const [id, frame] of [["rail", used.locator("#rail")], ["list", used.locator("#list")]]) {
    assert.deepEqual(await headings(frame), ["3.36 free for runs", "1.2 GB free for runs"], id);
    assert.equal(await frame.locator(".hrq-seg-idle").count(), 0, `${id} no hollow end`);
    assert.deepEqual((await keyLines(frame)).filter((line) => /^(Hollow|Reserved)/.test(line)), [], `${id} no hollow or reserved key line`);
    await lane(frame, 0).locator(".hrq-seg.run", { hasText: "APP-7" }).hover();
    await frame.getByRole("status").waitFor();
    assert.doesNotMatch(await frame.getByRole("status").innerText(), /asked for are idle/, `${id} APP-7 hover`);
    assert.equal(await lane(frame, 0).locator(".hrq-seg.rest").getAttribute("aria-label"), "Free processors: 3.36", `${id} free has no hollow to name`);
    await used.mouse.move(0, 0);
  }
  await used.close();

  // The computer fully in use: excess hollow trims away so the bar stays at 12 on one line with no over end, while the key
  // line and hover still explain that the 0.9 idle ask is not free.
  const busy = await open({ idleFraction: 0 });
  for (const [id, frame] of [["rail", busy.locator("#rail")], ["list", busy.locator("#list")]]) {
    assert.equal((await headings(frame))[0], "0 free for runs", id);
    assert.equal(await lane(frame, 0).locator(".hrq-bar").evaluate((el) => el.dataset.oneLine ?? "none"), "true", `${id} busy processors bar stays on one line`);
    assert.equal(await lane(frame, 0).locator(".hrq-bar .hrq-over").count(), 0, `${id} busy processors bar fits at 12 after trim`);
    assert.equal(await lane(frame, 0).locator(".hrq-seg-idle").count(), 0, `${id} APP-7 trims its hollow end when live use fills the computer`);
    assert.deepEqual((await keyLines(frame)).filter((line) => /^Hollow/.test(line)), [id === "rail"
      ? "Hollow: 0.9 asked but idle, none free"
      : "Hollow ends: 0.9 processors asked for but idle. Infinitary counts processors from use, and none of these is free now."], id);
    await lane(frame, 0).locator(".hrq-seg.run", { hasText: "APP-7" }).hover();
    await frame.getByRole("status").waitFor();
    assert.match((await frame.getByRole("status").innerText()).replace(/\s+/g, " "), /0\.9 of the 4 processors it asked for are idle\. Infinitary counts processors from use, so the bar counts none of the 0\.9 hollow processors as free now\./, id);
    await busy.mouse.move(0, 0);
  }
  await busy.close();

  // Details of a running run hold still above Open task: with the details pinned, a reading that crosses the run's ask,
  // changes how much of the hollow end is free, or drops out, changes the sentence and not where the same button sits.
  const pinned = await open();
  // Use a 0.2 s pace so the six rapid reading transitions below complete quickly without waiting 5 s each.
  await pinned.evaluate(() => window.queueStore.set("pace", { seconds: 0.2 }));
  let at = Date.parse("2025-01-01T17:15:00Z");
  for (const id of ["rail", "list"]) {
    const frame = pinned.locator(`#${id}`);
    await lane(frame, 0).locator(".hrq-seg.run", { hasText: "APP-7" }).click();
    const dialog = frame.getByRole("dialog");
    const openTask = dialog.getByRole("button", { name: "Open task" });
    await openTask.waitFor();
    // While a reading is missing the processors bar keeps its ask-sized blocks and reads "no reading", which
    // changes the height of the card. The host centres the full list, so its button is measured within the dialog to
    // isolate the idle paragraph; the rail's is measured in screen coordinates.
    const placed = async () => {
      const box = await openTask.boundingBox();
      const from = id === "list" ? await dialog.boundingBox() : { x: 0, y: 0 };
      return [Math.round(box.x - from.x), Math.round(box.y - from.y)];
    };
    const home = await placed();
    const sentence = async () => (await dialog.locator(".hrq-tip-stack span:not([aria-hidden])").allInnerTexts()).join("").replace(/\s+/g, " ");
    assert.match(await sentence(), /^0\.9 of the 4 processors it asked for are idle\. Infinitary counts processors from use, so the bar shows them as free\.$/, `${id} all of the hollow is free`);
    // Each step moves the clock on, answers the next poll with the reading, and waits for it to be drawn.
    async function step(change, expected, state) {
      if (change.idle !== undefined) await pinned.evaluate((idle) => window.setResources(11.4, idle), change.idle);
      if (change.usage) {
        at += 200;
        await pinned.clock.setFixedTime(new Date(at));
        await pinned.evaluate(([at, usage]) => window.setUsage(at, usage), [at, change.usage]);
      }
      // Counted from here: an ask made before the reading was set does not carry it.
      const before = await pinned.evaluate((id) => window.usageAsked(id), id);
      // The surface's second ask comes a pace after the first was answered and drawn.
      await pinned.waitForFunction(([id, before]) => window.usageAsked(id) >= before + 2, [id, before]);
      await pinned.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))));
      if (expected) assert.match(await sentence(), expected, `${id} ${state}`);
      assert.deepEqual(await placed(), home, `${id} Open task stays where it was: ${state}`);
    }
    await step({ idle: 0 }, /so the bar counts none of the 0\.9 hollow processors as free now\.$/, "none of the hollow is free");
    // A hundredths reading: the idle amount is told to two decimals, as the free amount beside it is.
    await step({ usage: { a: { cpu: 3.94, windowMs: 200 } } }, /^0\.06 of the 4 processors it asked for are idle\. Infinitary counts processors from use, so the bar counts none of the 0\.06 hollow processors as free now\.$/, "a hundredths of the hollow is idle");
    await step({ idle: 0.35, usage: { a: { cpu: 4, windowMs: 200 } } }, /^$/, "the run is at its ask");
    await step({ usage: { a: { cpu: null, windowMs: null } } }, /^$/, "the run's CPU reading drops out");
    await step({ usage: { b: { cpu: null, windowMs: null } } }, /^$/, "another run's CPU reading drops out too");
    await step({ usage: { a: { cpu: 3.1, windowMs: 200 }, b: { cpu: 2.5, windowMs: 200 } } }, /^0\.9 of the 4 processors it asked for are idle\. Infinitary counts processors from use, so the bar shows them as free\.$/, "the readings return");
    await pinned.keyboard.press("Escape");
  }
  await pinned.close();

  // Asks that pass the computer: with cpu_bar=trim, excess hollow idle ends trim to keep the processors bar on one line
  // at capacity 6, with no over end and no wrap. The hollow end that is free is what the computer leaves idle, less what is
  // kept back: 5.4 in use leaves 0.3 idle past the runs' 5.7, a fifth of the 0.6 idle is kept back, and 0.18 is free.
  const small = await open({ logicalCpus: 6, idleFraction: 0.1 });
  for (const [id, frame] of [["rail", small.locator("#rail")], ["list", small.locator("#list")]]) {
    const bar = lane(frame, 0).locator(".hrq-bar");
    assert.equal(await bar.evaluate((el) => el.dataset.oneLine ?? "none"), "true", `${id} the processors bar stays on one line`);
    assert.equal(await bar.evaluate((el) => el.dataset.wrap ?? "none"), "none", `${id} the processors bar never wraps`);
    assert.equal(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true, `${id} nothing runs past the bar`);
    assert.equal(await bar.locator(".hrq-over").count(), 0, `${id} no over end when hollow trimming fits capacity`);
    assert.equal((await headings(frame))[0], "0.18 free for runs", id);
    assert.deepEqual((await keyLines(frame)).filter((line) => /^Hollow/.test(line)), [id === "rail"
      ? "Hollow: 0.9 asked but idle, 0.18 free"
      : "Hollow ends: 0.9 processors asked for but idle. Infinitary counts processors from use, and 0.18 of these are free now."], id);
    // Hovering memory free explains held unused memory vs unused OS RAM.
    await lane(frame, 1).locator(".hrq-seg.rest").hover();
    await frame.getByRole("status").waitFor();
    assert.match((await frame.getByRole("status").innerText()).replace(/\s+/g, " "), /Running runs hold 1\.8 GB more than they use right now, so 4\.6 GB is unused on this computer even when less is free for new runs\./, `${id} memoryFree hover explains held unused`);
    await small.mouse.move(0, 0);
  }
  await small.close();

  // Live CPU overflow alongside memory overflow: 5.7 live CPU use on 5 processors (7 asked, 0 other apps) trims every
  // hollow end to zero, scales past 5 with an over end outside the outline, and labels the CPU key by drawn live use while leaving the
  // memory overflow key and 0 free for runs headings intact.
  const cpuOver = await open({ logicalCpus: 5, memoryUsedGb: 15.75 });
  await cpuOver.evaluate(async () => {
    document.querySelector("#rail").style.width = "300px";
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  for (const [id, frame] of [["rail", cpuOver.locator("#rail")], ["list", cpuOver.locator("#list")]]) {
    const cpuBar = lane(frame, 0).locator(".hrq-bar");
    assert.deepEqual(await headings(frame), ["0 free for runs", "0 GB free for runs"], `${id} live CPU + memory overflow headings`);
    assert.equal(await cpuBar.evaluate((el) => el.dataset.oneLine ?? "none"), "true", `${id} overflowing processors bar stays on one line`);
    assert.equal(await cpuBar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true, `${id} overflowing processors bar has no scrollbar`);
    await checkOverEnd(cpuBar, `${id} overflowing processors bar`, { capacity: 5, scale: 5.7 });
    // Live use, with every hollow end trimmed: APP-7 3.1, DOC-2 2.5 and the ended UI-5 0.1.
    await checkBlockScale(cpuBar, `${id} overflowing processors bar`, { sizes: [3.1, 2.5, 0.1], scale: 5.7 });
    assert.equal(await cpuBar.locator(".hrq-seg-idle").count(), 0, `${id} live CPU overflow trims all hollow ends`);
    assert.equal(await cpuBar.locator(".hrq-seg.other").count(), 0, `${id} live CPU overflow draws no other-apps block`);
    const capKeys = frame.locator(".hrq-cap-key");
    assert.equal(await capKeys.count(), 2, `${id} shows separate CPU and memory overflow keys`);
    assert.deepEqual(
      (await capKeys.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim()),
      id === "rail"
        ? ["Over 5 by 0.7: CPU use", "Over 16 GB by 1.55 GB: held + other apps"]
        : [
            "Runs’ CPU use reaches 5.7, 0.7 more than this computer’s 5.",
            "Memory held by runs plus other apps reach 17.55 GB, 1.55 GB more than this computer’s 16 GB (15.75 GB in use).",
          ],
      `${id} live CPU overflow key identifies drawn live use and preserves memory key`,
    );
    for (const keyEl of await capKeys.all()) {
      assert.equal(await renderedLines(keyEl), 1, `${id} overflow key stays on one line at ${id === "rail" ? 300 : "list"} px`);
    }
    await checkOverEnd(lane(frame, 1).locator(".hrq-bar"), `${id} overflowing memory bar`, { capacity: 16, scale: 17.55 });
    // APP-7 holds its 6 GB ask, DOC-2 its 3 GB and the ended UI-5 the 0.4 GB it still uses.
    await checkBlockScale(lane(frame, 1).locator(".hrq-bar"), `${id} overflowing memory bar`, { sizes: [6, 3, 0.4], scale: 17.55 });
    await keep(cpuOver, frame, `over-${id}`);
    // HERQ-193: the end says how far past this computer each bar is promised, and memory that physical use is lower.
    for (const [index, said] of [[0, /0\.7 processors more than its 5 processors Runs’ live CPU use reaches 5\.7 processors\./], [1, /1\.55 GB more than its 16 GB Memory held by runs plus other apps reach 17\.55 GB\. Physical memory in use is lower: 15\.75 GB of 16 GB\./]]) {
      await lane(frame, index).locator(".hrq-over").hover();
      const tip = frame.locator(".hrq-tip");
      await tip.waitFor();
      assert.match((await tip.innerText()).replace(/\s+/g, " "), said, `${id} ${index === 0 ? "processors" : "memory"} over end hover`);
      await cpuOver.mouse.move(0, 0);
      await tip.waitFor({ state: "detached" });
    }
    await lane(frame, 1).locator(".hrq-seg.run").first().hover();
    assert.match(await frame.locator(".hrq-tip").innerText(), /QA-|DOC-|APP-|WEB-|[A-Z]+-\d+/, `${id} a run block inside the outline still opens its own details`);
    await cpuOver.mouse.move(0, 0);
  }
  await cpuOver.close();

  // 0.02 GB past a 16 GB computer is a share of the bar under a pixel, yet its end stays 6 px wide, and the outline gives up
  // that much of its length rather than the end.
  const sliver = await open({ memoryUsedGb: 14.22 });
  for (const [id, frame] of [["rail", sliver.locator("#rail")], ["list", sliver.locator("#list")]]) {
    await checkOverEnd(lane(frame, 1).locator(".hrq-bar"), `${id} barely over memory bar`, { capacity: 16, scale: 16.02 });
    assert.equal((await lane(frame, 1).locator(".hrq-over").boundingBox()).width >= 5.5, true, `${id} barely over end is at least 6 px`);
    assert.match(await frame.locator(".hrq-cap-key").innerText(), /^Over 16 GB by 0\.02 GB|^Memory held by runs plus other apps reach 16\.02 GB, 0\.02 GB more/, `${id} barely over key`);
  }
  await sliver.close();

  // The case that was reported: 31 GB with 30.17 GB in use and 31.97 GB promised, 0.97 GB over, on a 300 px rail with the ended
  // run hidden so the bar counts asks. The outline ends at 31 of 31.97, the key says so on one line, and the end is where
  // the bar's scale puts the 0.97 GB.
  const reported = await open({ totalGb: 31, memoryUsedGb: 30.17 });
  await reported.evaluate(async () => {
    document.querySelector("#rail").style.width = "300px";
    for (const surface of ["rail", "list"]) await window.queueStore.set(`display.${surface}`, { showEnded: false });
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  for (const [id, frame] of [["rail", reported.locator("#rail")], ["list", reported.locator("#list")]]) {
    await checkOverEnd(lane(frame, 1).locator(".hrq-bar"), `${id} reported 31 GB memory bar`, { capacity: 31, scale: 31.97 });
    const key = frame.locator(".hrq-cap-key");
    assert.equal(
      (await key.innerText()).replace(/\s+/g, " ").trim(),
      id === "rail"
        ? "Over 31 GB by 0.97 GB: asks + other apps"
        : "Promised asks plus other apps reach 31.97 GB, 0.97 GB more than this computer’s 31 GB (30.17 GB in use).",
      `${id} reported case key`,
    );
    assert.equal(await renderedLines(key), 1, `${id} reported case key on one line`);
    await keep(reported, frame, `reported-${id}`);
  }
  await reported.close();

  // A large overage: 9.4 GB held on a 4 GB computer. The outline takes 4 of 9.4 and the runs keep the scale they have, APP-7
  // 6 of the 9.4. DOC-2 and UI-5 lie wholly under the end, so they are out of the tab order and the end's pinned details
  // open them.
  const large = await open({ totalGb: 4, memoryUsedGb: 3.9 });
  await large.evaluate(async () => {
    for (const surface of ["rail", "list"]) await window.queueStore.set(`display.${surface}`, { showNowAsk: false });
  });
  for (const [id, frame] of [["rail", large.locator("#rail")], ["list", large.locator("#list")]]) {
    const bar = lane(frame, 1).locator(".hrq-bar");
    await checkOverEnd(bar, `${id} large overage memory bar`, { capacity: 4, scale: 9.4 });
    await checkBlockScale(bar, `${id} large overage memory bar`, { sizes: [6, 3, 0.4], scale: 9.4 });
    assert.equal((await frame.locator(".hrq-cap-key").innerText()).replace(/\s+/g, " ").trim(),
      id === "rail" ? "Over 4 GB by 5.4 GB: held" : "Memory held by runs reaches 9.4 GB, 5.4 GB more than this computer’s 4 GB (3.9 GB in use).", `${id} large overage key`);
    // The keyboard path: Enter on the end pins its details, Tab reaches the covered run's button, Enter opens that run's details
    // and focus is inside them, not lost with the button; Escape returns it to the end, since the covered block is not in the
    // tab order.
    await bar.locator(".hrq-over").focus();
    await large.keyboard.press("Enter");
    const tip = frame.getByRole("dialog");
    await tip.waitFor();
    assert.match(await tip.innerText(), /5\.4 GB more than its 4 GB/, `${id} large overage details`);
    assert.match(await tip.getByRole("group").innerText(), /The end covers these 2 blocks/, `${id} covered blocks are named`);
    await keep(large, frame, `large-over-${id}`);
    const label = () => large.evaluate(() => document.activeElement?.textContent ?? "");
    let tabs = 0;
    while ((await label()) !== "DOC-2" && tabs++ < 40) await large.keyboard.press("Tab");
    assert.equal(await label(), "DOC-2", `${id} Tab reaches the covered run's button`);
    await large.keyboard.press("Enter");
    const runTip = frame.getByRole("dialog");
    await runTip.getByText("DOC-2").first().waitFor();
    assert.equal(await runTip.getByText("Past this computer").count(), 0, `${id} the covered run's own details replace the end's`);
    assert.equal(await runTip.evaluate((el) => el.contains(document.activeElement)), true, `${id} focus moves into the covered run's details`);
    await large.keyboard.press("Escape");
    await frame.getByRole("dialog").waitFor({ state: "detached" });
    assert.equal(await bar.locator(".hrq-over").evaluate((el) => el === document.activeElement), true, `${id} focus returns to the end`);
    // Tab from the first run in the bar passes the runs inside the outline and none of the covered ones.
    const stops = await lane(frame, 1).locator(".hrq-bar").evaluate((el) => [...el.querySelectorAll("button")].filter((button) => button.tabIndex >= 0).map((button) => button.dataset.blockKey));
    assert.equal(stops.length, 2, `${id} the bar keeps its first run and the end in the tab order, not ${stops}`);
  }
  await large.close();

  // A reading that carries the end over the block with keyboard focus moves focus to the end, which stays visible: on a 9.5 GB
  // computer the three blocks hold 9.4 GB and fit; APP-7 then holding 20 GB puts the end over DOC-2 and UI-5. Escape from the
  // covered block's details then returns to the end, not to the block. A later reading with APP-7 at 7 GB uncovers DOC-2: with
  // focus on its action in the pinned details, focus moves on to the action still listed instead of falling to the page.
  for (const id of ["rail", "list"]) {
    const live = await open({ totalGb: 9.5, memoryUsedGb: 7.6 });
    // Each surface asks for usage once per check, so at the default 5 s pace read()'s wait for two asks takes up to the
    // whole 5 s timeout.
    await live.evaluate(() => window.queueStore.set("pace", { seconds: 0.2 }));
    const frame = live.locator(`#${id}`);
    const bar = lane(frame, 1).locator(".hrq-bar");
    assert.equal(await bar.locator(".hrq-over").count(), 0, `${id} fits before the reading`);
    await bar.locator(".hrq-seg.run").nth(1).focus();
    await live.keyboard.press("Enter");
    await frame.getByRole("dialog").waitFor();
    const read = async (at, bytes) => {
      const asked = await live.evaluate((id) => window.usageAsked(id), id);
      await live.clock.setFixedTime(new Date(at));
      await live.evaluate(([at, bytes]) => window.setUsage(at, { a: { memoryBytes: bytes } }), [at, bytes]);
      await live.waitForFunction(([id, asked]) => window.usageAsked(id) >= asked + 2, [id, asked]);
    };
    const at = Date.parse("2025-01-01T17:15:00Z") + 200;
    // Each reading is one pace after the last. A longer jump would let the shown reading expire first, and the bar drawn
    // without readings takes the end, its details and their focus away.
    await read(at, 20 * 2 ** 30);
    await bar.locator(".hrq-over").waitFor();
    await live.waitForFunction(() => document.activeElement?.classList.contains("hrq-over"));
    assert.equal(await bar.locator(".hrq-seg.run").nth(1).getAttribute("aria-hidden"), "true", `${id} the block that had focus is now covered`);
    await frame.getByRole("dialog").waitFor();
    await live.keyboard.press("Escape");
    await frame.getByRole("dialog").waitFor({ state: "detached" });
    assert.equal(await bar.locator(".hrq-over").evaluate((el) => el === document.activeElement), true, `${id} Escape returns to the end, not the covered block`);
    // The pinned details of the end list DOC-2 and UI-5; focus on DOC-2's action survives its removal from the list.
    await live.keyboard.press("Enter");
    const tip = frame.getByRole("dialog");
    await tip.getByRole("group").waitFor();
    const label = () => live.evaluate(() => document.activeElement?.textContent ?? "");
    let tabs = 0;
    while ((await label()) !== "DOC-2" && tabs++ < 40) await live.keyboard.press("Tab");
    assert.equal(await label(), "DOC-2", `${id} focus is on the covered run's action`);
    await read(at + 200, 7 * 2 ** 30);
    await live.waitForFunction(() => document.querySelector('[role="group"][aria-label="Covered blocks"]')?.querySelectorAll("button").length === 1);
    assert.equal(await label(), "UI-5", `${id} focus moves to the action still listed when its own is removed`);
    assert.equal(await tip.evaluate((el) => el.contains(document.activeElement)), true, `${id} focus stays inside the details`);
    // A reading that brings the bar back within the computer takes the end and its details away with the action that had focus:
    // focus goes to the visible block that the focused action stood for, in the same bar.
    const listed = await live.evaluate(() => document.activeElement?.dataset.coveredKey);
    assert.ok(listed, `${id} the focused action names the covered block`);
    await read(at + 400, 4.8 * 2 ** 30);
    await bar.locator(".hrq-over").waitFor({ state: "detached" });
    await frame.getByRole("dialog").waitFor({ state: "detached" });
    assert.equal(await live.evaluate(() => document.activeElement?.dataset.blockKey ?? document.activeElement?.tagName), listed, `${id} focus goes to the revealed block when the end and its details are gone`);
    assert.equal(await bar.evaluate((el) => el.contains(document.activeElement)), true, `${id} focus stays in the bar`);
    await live.close();
  }

  // The end is never under 6 px, so it can cover the last control although the outline logically ends after it: 5.7 live use on a
  // 5.69 computer is 0.01 over, and the ended UI-5 block (0.1 of 5.7) is the bar's last block. On the rail its 4 px
  // starts before the end, and under 2 px of it show, so it leaves the tab order and the end's pinned details list it.
  const edge = await open({ logicalCpus: 5.69 });
  await edge.evaluate(async () => {
    document.querySelector("#rail").style.width = "300px";
    for (const surface of ["rail", "list"]) await window.queueStore.set(`display.${surface}`, { showNowAsk: false });
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  {
    const frame = edge.locator("#rail");
    const bar = lane(frame, 0).locator(".hrq-bar");
    const read = await checkOverEnd(bar, "rail barely over processors bar", { capacity: 5.69, scale: 5.7 });
    const last = read.blocks.at(-1);
    assert.equal(last.hidden, "true", `the last block shows ${Math.min(last.right, read.button.left) - last.left}px before the end`);
    assert.ok(last.left < read.outline.right, "the last block starts before the outline's end, so a position in the plot does not call it covered");
    await bar.locator(".hrq-over").click();
    const tip = frame.getByRole("dialog");
    await tip.getByRole("button", { name: "UI-5" }).click();
    await frame.getByRole("dialog").getByText("UI-5").first().waitFor();
    await edge.keyboard.press("Escape");
  }
  await edge.close();

  // Missing live CPU reading with asks past capacity keeps the asks-only overflow key on both surfaces.
  const cpuFallback = await open({ logicalCpus: 5, missingCpu: true });
  await cpuFallback.evaluate(async () => {
    document.querySelector("#rail").style.width = "300px";
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  for (const [id, frame] of [["rail", cpuFallback.locator("#rail")], ["list", cpuFallback.locator("#list")]]) {
    assert.equal((await headings(frame))[0], "7 of 5", `${id} missing CPU fallback heading`);
    await checkOverEnd(lane(frame, 0).locator(".hrq-bar"), `${id} missing CPU fallback bar`, { capacity: 5, scale: 7 });
    await checkBlockScale(lane(frame, 0).locator(".hrq-bar"), `${id} missing CPU fallback bar`, { sizes: [4, 2, 1], scale: 7 });
    assert.equal(await renderedLines(frame.locator(".hrq-cap-key")), 1, `${id} missing CPU fallback key on one line`);
    assert.deepEqual(
      (await frame.locator(".hrq-cap-key").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim()),
      id === "rail" ? ["Over 5 by 2: asks"] : ["Running asks reach 7, 2 more than this computer’s 5."],
      `${id} missing CPU fallback keeps asks wording`,
    );
  }
  await cpuFallback.close();

  // Sub-0.01 raw CPU overflows that tie capacity after two-decimal rounding draw neither an over end nor an overflow key:
  // live use 5.004 on 5 (2.404 + 2.5 + 0.1) and missing-reading asks 7 on 6.999.
  for (const [label, flags, expectedHeading] of [
    ["live rounded tie 5.004 on 5", { logicalCpus: 5, appCpu: 2.404 }, "0 free for runs"],
    ["missing-CPU rounded tie 7 on 6.999", { logicalCpus: 6.999, missingCpu: true }, "7 of 7"],
  ]) {
    const tied = await open(flags);
    for (const [id, frame] of [["rail", tied.locator("#rail")], ["list", tied.locator("#list")]]) {
      assert.equal((await headings(frame))[0], expectedHeading, `${id} ${label} heading`);
      assert.equal(await lane(frame, 0).locator(".hrq-bar .hrq-over").count(), 0, `${id} ${label} draws no CPU over end`);
      assert.equal(await frame.locator(".hrq-cap-key").count(), 0, `${id} ${label} draws no overflow key`);
    }
    await tied.close();
  }

  // A remainder of less than one processor: 7.4 processors leave 0.8 after the blocks, a 0.28 gap and a 0.52 reserve. The
  // parts fill their box to its end, so the dashed reserve ends the bar and no part of the box is left blank.
  const tail = await open({ logicalCpus: 7.4 });
  await tail.evaluate(async () => { for (const surface of ["rail", "list"]) await window.queueStore.set(`display.${surface}`, { showReserved: true }); });
  for (const [id, frame] of [["rail", tail.locator("#rail")], ["list", tail.locator("#list")]]) {
    const bar = lane(frame, 0).locator(".hrq-bar");
    await bar.locator(".hrq-seg.reserved").waitFor();
    const box = await bar.locator(".hrq-room").boundingBox();
    const parts = await Promise.all(["rest", "reserved"].map((kind) => bar.locator(`.hrq-seg.${kind}`).boundingBox()));
    // The room box puts 2 px between its parts.
    assert.ok(Math.abs(parts[0].width + parts[1].width + 2 - box.width) <= 1, `${id} gap ${parts[0].width}px and reserve ${parts[1].width}px fill ${box.width}px`);
    assert.ok(Math.abs(parts[1].x + parts[1].width - (box.x + box.width)) <= 1, `${id} the reserve ends the bar's room`);
  }
  await tail.close();

  // Asked for (HERQ-346): the full list's Room map fits a 300 px card (262 px inside) with no cut text and readable
  // bars, while preserving the wide 3-column layout and two-column details box at 800 px.
  const checkRoomCard = async (frame, at, { minBar, stacked = true }) => {
    const read = await frame.evaluate((root) => {
      const sec = root.querySelector("section");
      const card = sec.querySelector(".hrq-card");
      const secR = sec.getBoundingClientRect();
      const lanes = [...card.querySelectorAll(".hrq-lane")].map((el) => {
        const bar = el.querySelector(".hrq-bar").getBoundingClientRect();
        const lab = el.querySelector(".hrq-lane-l").getBoundingClientRect();
        const cap = el.querySelector(".hrq-lane-cap");
        const sum = el.querySelector(".hrq-lane-s");
        const sumR = sum.getBoundingClientRect();
        return {
          barW: bar.width,
          stacked: bar.top >= Math.max(lab.bottom, sumR.bottom) - 1,
          sumCut: sum.scrollWidth > sum.clientWidth + 0.5 || sumR.right > secR.right + 0.5,
          capSplit: cap ? new Set([...cap.getClientRects()].filter((r) => r.width > 0 && r.height > 0).map((r) => Math.round(r.top))).size !== 1 : false,
          overlap: !(lab.right <= sumR.left + 0.5 || lab.bottom <= sumR.top + 0.5),
        };
      });
      const cutLabels = [];
      for (const seg of card.querySelectorAll(".hrq-bar .hrq-seg")) {
        const label = [...seg.querySelectorAll(".hrq-seg-txt")].find((el) => el.getClientRects().length > 0);
        if (!label) continue;
        const labelStyle = getComputedStyle(label);
        if (labelStyle.color === "rgba(0, 0, 0, 0)") continue;
        const segStyle = getComputedStyle(seg);
        const box = seg.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(label);
        const words = range.getBoundingClientRect();
        const left = box.left + parseFloat(segStyle.borderLeftWidth);
        const right = box.right - parseFloat(segStyle.borderRightWidth);
        if (words.left < left - 0.5 || words.right + parseFloat(labelStyle.marginRight) > right + 0.5) {
          cutLabels.push(label.textContent);
        }
      }
      const overflows = [];
      for (const el of card.querySelectorAll("*")) {
        const st = getComputedStyle(el);
        if (st.display === "none" || st.visibility === "hidden" || st.color === "rgba(0, 0, 0, 0)") continue;
        if (el.closest("[aria-hidden='true']")) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.right > secR.right + 0.75 || r.left < secR.left - 0.75) {
          overflows.push(`${el.tagName}.${el.className?.toString?.() ?? ""}(+${(r.right - secR.right).toFixed(1)}px)`);
        }
      }
      return { secW: sec.clientWidth, scrollW: sec.scrollWidth, lanes, cutLabels, overflows };
    });
    assert.ok(read.scrollW <= read.secW + 1, `${at}: section scrollWidth ${read.scrollW} > clientWidth ${read.secW}`);
    assert.deepEqual(read.overflows, [], `${at}: elements overflow the card`);
    assert.deepEqual(read.cutLabels, [], `${at}: bar labels cut past their blocks`);
    assert.equal(read.lanes.length, 2, `${at}: both Room map lanes are drawn`);
    for (const [index, item] of read.lanes.entries()) {
      assert.equal(item.stacked, stacked, `${at}: lane ${index} stacked=${item.stacked}, expected ${stacked}`);
      assert.equal(item.sumCut, false, `${at}: lane ${index} heading is cut`);
      assert.equal(item.capSplit, false, `${at}: lane ${index} capacity split across lines`);
      assert.equal(item.overlap, false, `${at}: lane ${index} label and heading overlap`);
      assert.ok(item.barW >= minBar, `${at}: lane ${index} bar is ${item.barW.toFixed(1)}px, under ${minBar}px`);
    }
  };
  const settleFrame = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

  for (const theme of ["dark", "light"]) {
    const narrow = await open();
    if (theme === "light") await narrow.addStyleTag({ content: LIGHT });
    const list = narrow.locator("#list");
    for (const [width, minBar, stacked] of theme === "dark" ? [[300, 250, true], [320, 270, true], [500, 450, true], [800, 450, false]] : [[300, 250, true]]) {
      await list.evaluate((el, w) => { el.style.width = `${w}px`; }, width);
      await settleFrame(narrow);
      await checkRoomCard(list, `full list ${width}px ${theme}`, { minBar, stacked });
      if (width === 300) {
        const trackWidths = await list.locator(".hrq-total-track").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
        assert.ok(trackWidths.length === 2 && trackWidths.every((w) => w >= 40), `full list 300px ${theme}: total bars stay readable (${trackWidths})`);
        await keep(narrow, list, `list-room-300-${theme}`);
      }
      if (theme === "dark" && (width === 300 || width === 800)) {
        await list.getByRole("button", { name: /^QA-12\..*Waiting for/ }).first().click();
        const dialog = list.getByRole("dialog");
        await dialog.waitFor();
        await settleFrame(narrow);
        const dlCols = await dialog.locator(".hrq-tip-dl").evaluate((el) => getComputedStyle(el).gridTemplateColumns.trim().split(/\s+/).length);
        assert.equal(dlCols, width === 300 ? 2 : 4, `full list ${width}px details columns`);
        await checkRoomCard(list, `full list ${width}px pinned details`, { minBar, stacked });
        if (width === 300) await keep(narrow, list, "list-room-300-pinned");
        await narrow.keyboard.press("Escape");
      }
    }
    if (theme === "dark") {
      await list.evaluate((el) => { el.style.width = "300px"; });
      await settleFrame(narrow);
      await list.getByRole("button", { name: "Customize" }).click();
      await list.locator(".hrq-customize").waitFor();
      await settleFrame(narrow);
      await checkRoomCard(list, "full list 300px customize open", { minBar: 250, stacked: true });
      await keep(narrow, list, "list-room-300-customize");
      await list.getByRole("tab", { name: "Full list" }).click();
      await list.getByRole("checkbox", { name: /Reserved room/ }).check();
      await list.locator(".hrq-seg.reserved").first().waitFor();
      await list.getByRole("button", { name: "Done customizing" }).click();
      await settleFrame(narrow);
      await checkRoomCard(list, "full list 300px reserved room", { minBar: 250, stacked: true });
      await keep(narrow, list, "list-room-300-reserved");
    }
    await narrow.close();
  }

  // Running only (has-cap) with a real 125.75 GB computer that prints a 23-character heading ("100.97 GB free for runs").
  const narrowCap = await open({ totalGb: 125.75, memoryUsedGb: 10.4 });
  await narrowCap.evaluate(async () => {
    document.querySelector("#list").style.width = "300px";
    await window.queueStore.set("display.list", { totalScope: "running" });
  });
  await narrowCap.locator("#list .hrq-lane.has-cap").first().waitFor();
  assert.equal(await lane(narrowCap.locator("#list"), 1).locator(".hrq-lane-s").innerText(), "100.97 GB free for runs", "real non-integer total prints longest heading");
  await settleFrame(narrowCap);
  await checkRoomCard(narrowCap.locator("#list"), "full list 300px Running only longest heading", { minBar: 250, stacked: true });
  await keep(narrowCap, narrowCap.locator("#list"), "list-room-300-running-only");
  await narrowCap.close();

  const narrowOver = await open({ logicalCpus: 5, memoryUsedGb: 15.75 });
  await narrowOver.locator("#list").evaluate((el) => { el.style.width = "300px"; });
  await settleFrame(narrowOver);
  const narrowOverList = narrowOver.locator("#list");
  await checkRoomCard(narrowOverList, "full list 300px over capacity", { minBar: 250, stacked: true });
  await checkOverEnd(lane(narrowOverList, 0).locator(".hrq-bar"), "list 300px overflowing processors bar", { capacity: 5, scale: 5.7 });
  await checkBlockScale(lane(narrowOverList, 0).locator(".hrq-bar"), "list 300px overflowing processors bar", { sizes: [3.1, 2.5, 0.1], scale: 5.7 });
  await checkOverEnd(lane(narrowOverList, 1).locator(".hrq-bar"), "list 300px overflowing memory bar", { capacity: 16, scale: 17.55 });
  await checkBlockScale(lane(narrowOverList, 1).locator(".hrq-bar"), "list 300px overflowing memory bar", { sizes: [6, 3, 0.4], scale: 17.55 });
  await keep(narrowOver, narrowOverList, "list-room-300-overflow");
  await narrowOver.close();

  const narrowPaired = await open({ memoryOwnersFleet: true });
  const narrowPairedList = narrowPaired.locator("#list");
  await narrowPairedList.locator(".hrq-comp-pick").waitFor();
  await narrowPairedList.evaluate((el) => { el.style.width = "300px"; });
  await settleFrame(narrowPaired);
  await checkRoomCard(narrowPairedList, "full list 300px paired computer picker", { minBar: 250, stacked: true });
  const pairedTop = await narrowPairedList.evaluate((root) => {
    const sec = root.querySelector("section").getBoundingClientRect();
    const picker = root.querySelector(".hrq-comp-pick").getBoundingClientRect();
    const customize = root.querySelector(".hrq-card-top > button").getBoundingClientRect();
    return { secW: sec.width, pickerW: picker.width, pickerBottom: picker.bottom, customizeTop: customize.top };
  });
  assert.ok(Math.abs(pairedTop.pickerW - pairedTop.secW) <= 1, `paired picker spans card width (${pairedTop.pickerW}px of ${pairedTop.secW}px)`);
  assert.ok(pairedTop.customizeTop >= pairedTop.pickerBottom - 0.5, `Customize wraps below paired picker (${pairedTop.customizeTop} < ${pairedTop.pickerBottom})`);
  await keep(narrowPaired, narrowPairedList, "list-room-300-paired");
  await narrowPaired.close();

  assert.deepEqual(errors, []);
  if (output) {
    await mkdir(output);
    for (const [name, bytes] of pictures) await writeFile(join(output, name), bytes);
    console.log(`${pictures.size} pictures kept in ${output}`);
  }
  console.log("room journey passed");
} finally {
  await browser.close();
}
