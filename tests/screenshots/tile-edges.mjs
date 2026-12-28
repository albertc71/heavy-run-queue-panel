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
  run("c1", "WEB-3", 6, 2, 1500), run("c2", "QA-12", 4, 4, 6000), run("c3", "OPS-4", 2, 2, 3000)];

function sweep(rail, { count, running, cut, scrolling }) {
  const section = rail.querySelector("section");
  const tiles = [...section.querySelectorAll(".hrq-tile")];
  const values = [...section.querySelectorAll(".hrq-total-value, .hrq-tile-bot, .hrq-tile-use .hrq-math-num")];
  if (tiles.length !== count || values.length !== 2 + count + running) throw Error("Missing tiles or readings");
  const range = document.createRange();
  const problems = new Map();
  const report = (width, problem) => { if (!problems.has(problem)) problems.set(problem, width); };
  let clearance = Infinity;
  for (let width = 300; width <= 440; width++) {
    rail.style.width = `${width}px`;
    const edge = section.getBoundingClientRect().right - cut;
    if (rail.scrollWidth > rail.clientWidth) report(width, "Rail scrolls sideways");
    if ((rail.scrollHeight > rail.clientHeight) !== scrolling) report(width, "Unexpected scroll state");
    for (const tile of tiles) {
      const space = edge - tile.getBoundingClientRect().right;
      clearance = Math.min(clearance, space);
      if (space < 0) report(width, `${tile.classList.contains("wait") ? "Waiting" : "Running"} border crosses the frame`);
    }
    for (const value of values) {
      range.selectNodeContents(value);
      const words = range.getBoundingClientRect();
      const tile = value.closest(".hrq-tile");
      if (!words.width || words.right > edge || (tile && words.right > tile.getBoundingClientRect().right - parseFloat(getComputedStyle(tile).borderRightWidth))) {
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
try {
  for (const [name, runs, settings] of [["scrolling", long, { longKeys: keys }], ["short", short, { appCpu: 12.4, totalGb: 256 }]]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: scale, offline: true });
    page.on("pageerror", (error) => failures.push(error.message));
    await page.clock.setFixedTime(new Date(start));
    await page.setContent('<main id="root"></main>');
    await page.evaluate((options) => Object.assign(window, options), {
      logicalCpus: 20, idleFraction: 0.025, totalGb: 31, memoryUsedGb: 17.6, ...settings,
      initialStore: { [LINE_KEY]: { at: start, runs }, view: { view: "tiles", where: "rail" } },
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const rail = page.locator("#rail");
    await rail.locator(".hrq-tile-use .hrq-math-num b:not(.gap)").first().waitFor();
    await rail.locator(".hrq-total-row:not(.is-gap)").last().waitFor();
    await page.addStyleTag({ content: `#rail { min-width: 0; max-height: 594px; overflow-y: auto; } #rail > section { clip-path: inset(0 ${cut}px 0 0); }` });
    const running = runs.filter((run) => run.state === "running").length;
    const result = await rail.evaluate(sweep, { count: runs.length, running, cut, scrolling: name === "scrolling" });
    console.log(name, "300–440 px", result);
    if (Object.keys(result.problems).length) failures.push([name, result.problems]);
    if (output) {
      for (const width of [300, 355, 440]) {
        await rail.evaluate((rail, width) => { rail.style.width = `${width}px`; }, width);
        await rail.screenshot({ path: join(output, `${name}-${width}.png`), animations: "disabled" });
      }
      if (name === "scrolling") {
        await rail.evaluate((rail) => { rail.scrollTop = rail.scrollHeight; });
        await rail.screenshot({ path: join(output, "last.png"), animations: "disabled" });
      }
    }
    await page.close();
  }
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
}
