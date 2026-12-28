import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { LINE_KEY } from "../../line.ts";

// The reported Tiles rail lost the last pixel of the right-hand borders beside the scrollbar.
// Model that cut at the frame, not on the tiles: the frame clips totals and single-tile rows too.
const output = process.argv[2];
if (output) await mkdir(output, { recursive: true });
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

const start = Date.parse("2025-01-01T17:15:00Z");
const run = (id, taskId, minutes, cpu, mib, running = false) => ({
  id, taskId, joined: start - minutes * 60_000, demand: { cpu, memoryBytes: mib * 2 ** 20 },
  ...(running ? { state: "running", admitted: start - minutes * 60_000 } : { state: "waiting" }),
});
const keys = { running: "SHOP-9876", urgent: ["SHOP-364", "SHOP-365", "SHOP-366"], normal: "SHOP-2468" };
const asks = [[2, 1024], [2, 1500], [2, 1500], [3, 3072], [4, 4096], [4, 6144], [2, 3000]];
const long = [run("r", keys.running, 3, 5, 3500, true), ...Array.from({ length: 59 }, (_, i) =>
  run(`w${i}`, keys.urgent[i] ?? keys.normal, [245, 220, 209][i] ?? 630 - 5 * i, ...asks[i % asks.length]))];
// Short keys leave the request or the meter, rather than the top line, to set the width a tile needs.
const short = [run("a", "APP-7", 17, 16, 131072, true), run("b", "DOC-2", 7, 2, 131072, true),
  run("c1", "WEB-3", 6, 12, 1500), run("c2", "QA-12", 4, 4, 12288), run("c3", "OPS-4", 2, 2, 3000)];
const pairedComputers = [{ computerId: "builder", label: "Builder", reading: { status: "unknown", reason: "out-of-reach" } }];

function sweep(surface, { count, running, cut, scrolling, widths }) {
  const section = surface.querySelector("section");
  const picker = section.querySelector(".hrq-comp-trig");
  if (scrolling && !picker) throw Error("Missing computer picker");
  const tiles = [...section.querySelectorAll(".hrq-tile")];
  const values = [...section.querySelectorAll(".hrq-total-value, .hrq-tile-bot, .hrq-tile-use .hrq-math-num")];
  if (tiles.length !== count || values.length !== 2 + count + running) throw Error("Missing tiles or readings");
  // Chromium can paint a rounded border past its box. Leave another device pixel (0.75 CSS px at
  // this scale) inside the rail cut, allowing 0.05 CSS px for fractional layout measurements.
  const borderRoom = Math.max(0, cut - 0.05);
  const range = document.createRange();
  const problems = new Map();
  const report = (width, problem) => { if (!problems.has(problem)) problems.set(problem, width); };
  let clearance = Infinity;
  for (const width of widths) {
    surface.style.width = `${width}px`;
    const edge = section.getBoundingClientRect().right - cut;
    if (surface.scrollWidth > surface.clientWidth) report(width, "Surface scrolls sideways");
    if ((surface.scrollHeight > surface.clientHeight) !== scrolling) report(width, "Unexpected scroll state");
    if (picker) {
      const space = edge - picker.getBoundingClientRect().right;
      clearance = Math.min(clearance, space);
      if (space < borderRoom) report(width, "Computer picker border lacks clearance");
    }
    for (const tile of tiles) {
      const space = edge - tile.getBoundingClientRect().right;
      clearance = Math.min(clearance, space);
      if (space < borderRoom) report(width, `${tile.classList.contains("wait") ? "Waiting" : "Running"} border lacks clearance`);
    }
    for (const value of values) {
      range.selectNodeContents(value);
      const words = range.getBoundingClientRect();
      const tile = value.closest(".hrq-tile");
      const inside = tile ? tile.getBoundingClientRect().right - parseFloat(getComputedStyle(tile).borderRightWidth) : edge;
      if (!words.width || words.right > Math.min(edge, inside)) {
        report(width, `Clipped ${value.textContent}`);
      }
    }
  }
  return { clearance, problems: Object.fromEntries(problems) };
}

const scale = 4 / 3;
const cut = 1 / scale;
const browser = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"], args: [`--force-device-scale-factor=${scale}`] });
const failures = [];
const railWidths = Array.from({ length: 141 }, (_, i) => 300 + i);
async function check(surface, name, runs, scrolling) {
  const list = name === "list";
  const widths = list ? [500, 800] : railWidths;
  const running = runs.filter((run) => run.state === "running").length;
  const result = await surface.evaluate(sweep, { count: runs.length, running, cut: list ? 0 : cut, scrolling, widths });
  console.log(name, widths.length, "widths", result);
  if (Object.keys(result.problems).length) failures.push([name, result.problems]);
  if (!output) return;
  for (const width of list ? widths : [300, 355, 440]) {
    await surface.evaluate((root, width) => { root.style.width = `${width}px`; }, width);
    await surface.screenshot({ path: join(output, `${name}-${width}.png`), animations: "disabled" });
  }
}

try {
  for (const [name, runs, settings] of [["scrolling", long, { longKeys: keys, pairedComputers }], ["short", short, { appCpu: 12.4, totalGb: 256 }]]) {
    // The rail scrolls in its own box below; the page is tall so that no waiting tile is left off a short rail.
    const page = await browser.newPage({ viewport: { width: 1440, height: 4000 }, deviceScaleFactor: scale, offline: true });
    page.on("pageerror", (error) => failures.push(error.message));
    await page.clock.setFixedTime(new Date(start));
    await page.setContent('<main id="root"></main>');
    await page.evaluate((options) => Object.assign(window, options), {
      logicalCpus: 20, idleFraction: 0.025, totalGb: 31, memoryUsedGb: 17.6, ...settings,
      initialStore: { [LINE_KEY]: { at: start, runs }, view: { view: "tiles", where: "both" } },
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const rail = page.locator("#rail");
    await rail.locator(".hrq-tile-use .hrq-math-num b:not(.gap)").first().waitFor();
    await rail.locator(".hrq-total-row:not(.is-gap)").last().waitFor();
    await page.addStyleTag({ content: `#rail { min-width: 0; max-height: 632px; overflow-y: auto; } #rail > section { clip-path: inset(0 ${cut}px 0 0); }` });
    await check(rail, name, runs, name === "scrolling");
    if (name === "scrolling") {
      if (output) {
        await rail.evaluate((rail) => { rail.scrollTop = rail.scrollHeight; });
        await rail.screenshot({ path: join(output, "last.png"), animations: "disabled" });
        await rail.evaluate((rail) => { rail.scrollTop = 0; });
      }
      for (const [view, rows] of [["zen", ".hrq-zen-waits"], ["room", ".hrq-waits"], ["timeline", ".hrq-tl-waits"]]) {
        await page.evaluate((view) => window.queueStore.set("view", { view, where: "both" }), view);
        await rail.locator(rows).waitFor();
        // Zen and the Room map give a task one row, too few to scroll this queue until its runs are opened.
        await rail.evaluate((rail) => { for (const button of rail.querySelectorAll(".hrq-runs-toggle[aria-expanded=false]")) button.click(); });
        await check(rail, view, [], true);
      }
    } else {
      await rail.getByRole("button", { name: "Show details" }).click();
      const list = page.locator("#list");
      await list.locator(".hrq-tile-use .hrq-math-num b:not(.gap)").first().waitFor();
      await check(list, "list", runs, false);
    }
    await page.close();
  }
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
}
