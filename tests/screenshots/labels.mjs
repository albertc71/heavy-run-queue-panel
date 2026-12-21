import assert from "node:assert/strict";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";

// Asked for: on a narrow rail the Room map drew the processors bar's striped other-apps block and a run's block without
// their words, although the words fit inside them, because a label was drawn only when its words and their padding fit.
// A label is drawn whenever its words fit inside its block, its padding giving way first, and is hidden only when the
// words themselves do not fit; a drawn label never reaches past its block.
//
// The reading is one a real computer gave: 20 processors with 2.2 in use and 31 GB with 23.7 GB in use, while one run
// that asked for 4 processors and 8.5 GB used 0.07 processors and held 8 GB. The rail widths the host gives, from its
// narrowest at 300 px to 440 px, carry the processors bar's blocks from where their words fit only without their
// padding to where they fit with it.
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

const reading = { singleRun: { key: "SYNC-312", ask: [4, 8.5], use: [0.07, 8] }, logicalCpus: 20, idleFraction: 1 - 2.2 / 20, totalGb: 31, memoryUsedGb: 23.7 };
const widths = Array.from({ length: 71 }, (_, index) => 300 + index * 2);
// Words and boxes have fractional edges; words within this of their block's room are left out of the fit check.
const EDGE = 0.25;

/** Each bar block's shown label: its words' own box (no padding), the room inside the block's border, and whether it is drawn. */
function measure(root) {
  return [...root.querySelectorAll(".hrq-lane")].flatMap((lane, bar) => [...lane.querySelectorAll(".hrq-bar .hrq-seg")].flatMap((seg) => {
    const label = [...seg.querySelectorAll(".hrq-seg-txt")].find((element) => element.getClientRects().length > 0);
    if (!label) return [];
    const style = getComputedStyle(seg);
    const box = seg.getBoundingClientRect();
    const left = box.left + parseFloat(style.borderLeftWidth);
    const right = box.right - parseFloat(style.borderRightWidth);
    const range = document.createRange();
    range.selectNodeContents(label);
    const words = range.getBoundingClientRect();
    return [{
      bar: bar === 0 ? "processors" : "memory",
      striped: seg.classList.contains("other"),
      text: label.textContent,
      room: right - left,
      words: words.width,
      inside: words.left >= left - 0.01 && words.right <= right + 0.01,
      drawn: getComputedStyle(label).color !== "rgba(0, 0, 0, 0)",
    }];
  }));
}

const browser = await chromium.launch();
const errors = [];
const failures = [];
// Widths at which the processors bar draws "other" or the run's key in a block too narrow for the words and their padding.
const tight = { other: 0, key: 0 };
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 1200 }, locale: "en-US", timezoneId: "UTC", offline: true });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.setFixedTime(new Date("2025-01-01T17:15:00Z"));
  await page.setContent('<main id="root"></main>');
  await page.evaluate((flags) => Object.assign(window, flags), reading);
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate(() => window.queueStore.set("view", { view: "room", where: "both" }));
  const rail = page.locator("#rail");
  await rail.locator(".hrq-seg.other").first().waitFor();
  assert.deepEqual(await rail.locator(".hrq-lane-s").allInnerTexts(), ["17.8 free for runs", "6.8 GB free for runs"], "the reading's headings");
  // A label's padding, from the stylesheet, as the memory bar's wide blocks draw it.
  const padding = await rail.evaluate((root) => Object.fromEntries(["run", "other"].map((kind) => {
    const style = getComputedStyle(root.querySelectorAll(".hrq-lane")[1].querySelector(`.hrq-seg.${kind} .hrq-seg-txt`));
    return [kind, parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)];
  })));
  assert.ok(padding.run > 0 && padding.other > 0, `labels have padding: ${JSON.stringify(padding)}`);

  for (const width of widths) {
    await rail.evaluate((root, width) => { root.style.width = `${width}px`; }, width);
    // The panel fits its labels when the rail's size changes, before the next frame is drawn.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    for (const block of await rail.evaluate(measure)) {
      const where = `${width}px ${block.bar} bar "${block.text}" (words ${block.words.toFixed(2)} px, room ${block.room.toFixed(2)} px)`;
      if (block.drawn && !block.inside) failures.push(`${where}: drawn past its block`);
      if (block.words <= block.room - EDGE && !block.drawn) failures.push(`${where}: hidden although its words fit`);
      if (block.words > block.room + EDGE && block.drawn) failures.push(`${where}: drawn although its words do not fit`);
      if (block.striped && !block.drawn && block.text !== "other") failures.push(`${where}: hidden before giving way to "other"`);
      if (block.bar !== "processors" || !block.drawn) continue;
      if (block.text === "other" && block.room < block.words + padding.other) tight.other += 1;
      if (block.text === reading.singleRun.key && block.room < block.words + padding.run) tight.key += 1;
    }
  }
} finally {
  await browser.close();
}

assert.deepEqual(errors, [], "page errors");
assert.deepEqual(failures, [], "bar labels");
// The sweep reaches blocks that hold the words only without their padding, which hid both labels before.
assert.ok(tight.other > 0, "the sweep draws \"other\" in a block too narrow for it with its padding");
assert.ok(tight.key > 0, "the sweep draws the run's key in a block too narrow for it with its padding");
console.log(`Bar labels: ${widths.length} rail widths from ${widths[0]} to ${widths.at(-1)} px; "other" drawn without its padding at ${tight.other}, the run's key at ${tight.key}.`);
