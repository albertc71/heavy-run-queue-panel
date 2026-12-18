import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";

// Asked for (HERQ-130 parts processor-asks): a memory block past its ask grows an orange end; a Reserved room switch for
// each surface, off by default, in the rail's menu and Customize, drawn as a dashed block at each bar's end and counted by
// free and by Memory now, carried by Apply to both and put back by Reset.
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
const keyLines = async (frame) => (await frame.locator(".hrq-room-keys span").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());

try {
  // A memory block past its ask grows an orange end that starts where the ask ended, and its use line stays orange.
  // DOC-2 holds 3.6 GB of its 3 GB ask, so other apps are 2.6 GB and 3.4 GB are free.
  const over = await open({ docMemoryGb: 3.6 });
  for (const [id, frame] of [["rail", over.locator("#rail")], ["list", over.locator("#list")]]) {
    assert.deepEqual(await headings(frame), ["4.2 free of 12", "3.4 GB free of 16 GB"], `${id} headings`);
    const block = lane(frame, 1).locator(".hrq-seg.run", { hasText: "DOC-2" });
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
  assert.deepEqual(await headings(list), ["4.2 free of 12", "2.8 GB free of 16 GB"]);
  await page.keyboard.press("Escape");
  assert.deepEqual(await headings(rail), ["3.36 free of 12", "1.2 GB free of 16 GB"]);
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
    "Reserved by Infinitary: 0.84 processors, 1.6 GB",
  ]);
  // The processors bar's gap is 3.3 less the reserve, and free keeps the hollow end: 2.46 and 0.9 make 3.36.
  assert.equal(await lane(rail, 0).locator(".hrq-seg.rest").getAttribute("aria-label"), "Free processors: 3.36, 0.9 of them asked for by running runs but idle");
  await keep(page, rail, "rail-reserved");

  // What each reserved block says on hover, and that the free block says the reserve is already out.
  for (const [index, amount, words] of [
    [0, "0.84 of this computer’s 12 processors", /What Infinitary keeps back from heavy runs: a fifth of the idle processors/],
    [1, "1.6 GB of this computer’s 16 GB", /What Infinitary keeps back from heavy runs: the greater of 512 MB or a tenth of memory/],
  ]) {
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

  // Memory now counts the reserve: QA-12's 2 GB ask fit before and is 0.8 GB short now, and the note drops the margin.
  await rail.getByRole("button", { name: /^QA-12\..*Waiting for/ }).nth(1).click();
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
  // The list's Memory now still reads as before: the switch is per surface.
  await list.getByRole("button", { name: /^QA-12\..*Waiting for/ }).nth(1).click();
  assert.match(await list.getByRole("dialog").locator(".hrq-mem-h").innerText(), /^Memory now\s+fits now$/);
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
  assert.deepEqual(await headings(list), ["3.36 free of 12", "1.2 GB free of 16 GB"]);
  assert.deepEqual(await keyLines(list), [
    "Hollow ends: 0.9 processors asked for but idle. Infinitary counts processors from use, so it counts these as free.",
    "Reserved by Infinitary: 0.84 processors, 1.6 GB",
  ]);
  assert.equal(
    (await list.locator("p", { hasText: "Each bar is this computer" }).innerText()).replace(/\s+/g, " ").includes("Free is what is left after the runs, other apps and the dashed block at the end, which Infinitary keeps back; on the processors bar it counts the hollow ends too. Infinitary also starts runs in line order, so free room is not a promise to start."),
    true,
    "the guide names the dashed block",
  );
  await keep(page, list, "list-reserved");
  // Reset puts the list back, with the switch off; the rail keeps its own until it is reset.
  await list.getByRole("button", { name: "Reset" }).click();
  await list.locator(".hrq-seg.reserved").first().waitFor({ state: "detached" });
  assert.equal((await saved(page, "list")).showReserved, false);
  assert.equal(await rail.locator(".hrq-seg.reserved").count(), 2, "the rail keeps its own setting");
  await listSwitch.check();
  await list.getByRole("button", { name: "Apply to both" }).click();
  assert.equal((await saved(page, "rail")).showReserved, true);
  await page.evaluate(() => window.queueStore.set("display.list", { showReserved: false }));
  await list.locator(".hrq-seg.reserved").first().waitFor({ state: "detached" });
  await list.getByRole("button", { name: "Apply to both" }).click();
  await rail.locator(".hrq-seg.reserved").first().waitFor({ state: "detached" });
  assert.equal((await saved(page, "rail")).showReserved, false, "Apply to both carries the switch off too");
  await page.close();

  // A computer with nothing left to reserve: the reserve is never drawn wider than the gap, and free never goes below zero.
  const crowded = await open({ memoryUsedGb: 15.75 });
  await crowded.evaluate(async () => { for (const surface of ["rail", "list"]) await window.queueStore.set(`display.${surface}`, { showReserved: true }); });
  for (const [id, frame] of [["rail", crowded.locator("#rail")], ["list", crowded.locator("#list")]]) {
    await frame.locator(".hrq-seg.reserved").first().waitFor();
    assert.equal(await lane(frame, 1).locator(".hrq-lane-s").innerText(), "0 GB free of 16 GB", `${id} nothing is free`);
    assert.equal(await lane(frame, 1).locator(".hrq-seg.reserved").count(), 0, `${id} the memory bar has no room for a reserve`);
    assert.equal(await lane(frame, 0).locator(".hrq-seg.reserved").count(), 1, `${id} the processors bar still does`);
    // Only the processors reserve is drawn, so the key line names the reserve Infinitary keeps back, still 1.6 GB of memory.
    assert.deepEqual((await keyLines(frame)).slice(-1), ["Reserved by Infinitary: 0.84 processors, 1.6 GB"], id);
  }
  await crowded.close();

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
