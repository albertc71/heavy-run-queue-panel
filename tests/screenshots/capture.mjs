import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";

const output = process.argv[2];
if (!output) throw new Error("Usage: npm run capture -- <new-directory>");

const bundle = await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ["example.jsx"],
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: { ".css": "text", ".woff2": "dataurl" },
  // Imports from the panel live above this tool's private node_modules.
  alias: { "@infinitary/ui": "./ui.jsx", react: "./node_modules/react" },
  define: { "process.env.NODE_ENV": '"production"' },
});

const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 1200 }, deviceScaleFactor: 2,
    locale: "en-US", timezoneId: "UTC", offline: true,
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.setFixedTime(new Date("2025-01-01T17:15:00Z"));
  await page.setContent('<main id="root"></main>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const rail = page.locator("#rail");
  const list = page.locator("#list");
  const pictures = new Map();
  const uneven = [];

  // The tables stack a run per row, so the meters of a column must share a length whatever their numbers print.
  async function meters(frame, name) {
    const columns = await frame.evaluate((root) => {
      const found = {};
      for (const cell of root.querySelectorAll(".hrq-matrix .hrq-cell, .hrq-tbl-use .hrq-cell, .hrq-live-runs .hrq-cell")) {
        const meter = cell.querySelector(".hrq-meter, .hrq-trend");
        (found[cell.querySelector(".hrq-cell-l").textContent] ??= []).push(meter.getBoundingClientRect().width);
      }
      return found;
    });
    for (const [metric, widths] of Object.entries(columns)) {
      // Layout rounds fractional tracks by less than half a pixel.
      if (Math.max(...widths) - Math.min(...widths) < 0.5) continue;
      uneven.push(`${name} ${metric}: ${widths.map((width) => Math.round(width * 10) / 10).join(", ")} px`);
    }
    return Object.values(columns).map((widths) => widths.length);
  }

  async function capture(frame, name) {
    await meters(frame, name);
    await page.mouse.move(0, 0);
    const png = await frame.screenshot({ animations: "disabled", omitBackground: true });
    assert.deepEqual(errors, []);
    const webp = execFileSync("magick", ["png:-", "-strip", "-define", "webp:lossless=true", "webp:-"], { input: png });
    pictures.set(`${name}.webp`, webp);
  }

  async function both(view, selector) {
    for (const [id, frame] of [["rail", rail], ["list", list]]) {
      await frame.locator(selector).first().waitFor();
      await frame.getByText("UI-5", { exact: true }).first().waitFor({ state: "attached" });
      assert.match(await frame.innerText(), /QA-12/);
      assert.equal(await frame.getByRole("dialog").count(), 0);
      await capture(frame, `${id}-${view}`);
    }
  }

  await rail.locator("section").getByRole("button", { name: "Show details" }).click();
  await both("room", ".hrq-seg.rest");
  // Room map lists each wait, even when two requests belong to the same task.
  for (const frame of [rail, list]) {
    const waiting = frame.getByRole("region", { name: "Waiting requests" });
    const rows = waiting.getByRole("button");
    assert.equal(await rows.count(), 5);
    assert.match(await rows.nth(0).innerText(), /QA-12.*only 1 processor and 2 GB were free/s);
    assert.match(await rows.nth(1).innerText(), /QA-12.*One run was ahead/s);
    assert.equal(await waiting.getByRole("group", { name: "Total requested: 11 processors, 15 GB" }).count(), 1);
  }
  await rail.getByRole("button", { name: /^DOC-2\..*Running/ }).last().click();
  await rail.getByRole("button", { name: "Ask to start DOC-2 sooner" }).click();
  await rail.getByRole("radio", { name: /Skip the wait for this version only/ }).check();
  await rail.locator(".hrq-risk").waitFor();
  await capture(rail, "rail-ask");
  await page.keyboard.press("Escape");

  await list.getByRole("button", { name: /^QA-12\./ }).first().click();
  await list.getByRole("dialog").getByRole("button", { name: "Open task" }).waitFor();
  await capture(list, "details");
  await page.keyboard.press("Escape");

  await rail.getByRole("button", { name: "Choose how often to check" }).click();
  await rail.getByRole("spinbutton").waitFor();
  await capture(rail, "pace");
  await page.keyboard.press("Escape");

  for (const [label, selector] of [["Tiles", ".hrq-tile"], ["Timeline", ".hrq-bk"], ["Table", ".hrq-time"]]) {
    await rail.getByRole("button", { name: "Choose how runs are shown" }).click();
    const item = rail.getByRole("menuitemradio", { name: label, exact: true });
    await item.waitFor();
    if (label === "Tiles") await capture(rail, "view-menu");
    await item.click();
    await both(label.toLowerCase(), selector);
  }

  await list.getByRole("button", { name: "Ask to start QA-12 sooner" }).click();
  await list.getByRole("radio", { name: /Skip the wait for this version only/ }).check();
  await list.locator(".hrq-risk").waitFor();
  await capture(list, "ask-sooner");

  // Draws the uneven asks in both tables, at every table width, in both styles that print numbers beside a meter.
  const checked = await browser.newPage({ viewport: { width: 1200, height: 1200 }, locale: "en-US", timezoneId: "UTC", offline: true });
  checked.setDefaultTimeout(5000);
  checked.on("pageerror", (error) => errors.push(error.message));
  await checked.clock.setFixedTime(new Date("2025-01-01T17:15:00Z"));
  await checked.setContent('<main id="root"></main>');
  await checked.evaluate(() => { window.unevenAsks = true; });
  await checked.addScriptTag({ content: bundle.outputFiles[0].text });
  await checked.locator("#rail section").getByRole("button", { name: "Show details" }).click();
  for (const [view, table] of [["room", ".hrq-matrix"], ["table", ".hrq-tbl-wrap"]]) {
    for (const runDisplay of ["meters", "trends"]) {
      await checked.evaluate(async ([view, runDisplay]) => {
        await window.queueStore.set("view", { view, where: "both" });
        for (const surface of ["rail", "list"]) await window.queueStore.set(`display.${surface}`, { runDisplay });
      }, [view, runDisplay]);
      for (const [name, id, width] of [["rail", "#rail", 300], ["list", "#list", 800], ["narrow list", "#list", 500]]) {
        const frame = checked.locator(id);
        await frame.evaluate((root, width) => { root.style.width = `${width}px`; }, width);
        await frame.locator(`${table} ${runDisplay === "trends" ? ".hrq-trend" : ".hrq-meter"}`).first().waitFor();
        assert.deepEqual(await meters(frame, `${view} ${runDisplay} ${name}`), [4, 4]);
      }
    }
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(uneven, [], "Meters in one column differ in length");

  await mkdir(output);
  for (const [name, bytes] of pictures) {
    await writeFile(join(output, name), bytes);
    console.log(`${name} (${bytes.length} bytes)`);
  }
} finally {
  await browser.close();
}
