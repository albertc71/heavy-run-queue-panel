import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { LINE_KEY } from "../../line.ts";
import { waitingList } from "./waiting-list.mjs";

// Asked for: the waiting list shows what runs next, the top item first, from the top down, in every view and on both
// surfaces. It says once, in few words, that this can change, and when priorities or the queue are missing or old it
// says that instead. A run's details give its place in this order and still say when it joined.
const outputDir = process.argv[2];
if (outputDir) await mkdir(outputDir, { recursive: true });

const GB = 2 ** 30;
const start = Date.parse("2025-01-01T17:15:00Z");
const run = (id, taskId, minutes, gb, more = {}) => ({
  id, taskId, state: "waiting", joined: start - minutes * 60_000, demand: { cpu: 2, memoryBytes: gb * GB }, ...more,
});
// Infinitary records each run that comes first and cannot start, so the later firsts hold the newer records.
const wasFirst = (minutes) => ({ block: { at: start - minutes * 60_000, free: { cpu: 1, memoryBytes: 2 * GB } } });
const runs = [
  run("r1", "APP-7", 30, 6, { state: "running", admitted: start - 28 * 60_000 }),
  run("r2", "DOC-2", 29, 3, { state: "running", admitted: start - 27 * 60_000 }),
  // In the order they joined. APP-7 and DOC-2 already hold memory, so the others of their priority go first.
  run("w1", "APP-7", 24, 4, wasFirst(24)), run("w2", "OPS-4", 20, 3), run("w3", "DOC-2", 16, 2),
  run("w4", "API-8", 12, 2), run("w5", "QA-12", 8, 4, wasFirst(8)), run("w6", "WEB-3", 3, 4, wasFirst(3)),
];
const STARTS = ["WEB-3", "QA-12", "APP-7", "API-8", "DOC-2", "OPS-4"];
const JOINED = ["APP-7", "OPS-4", "DOC-2", "API-8", "QA-12", "WEB-3"];
const SURE = "next on top, can change";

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
  const draw = async (view, line, { board, display } = {}) => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 1100 }, deviceScaleFactor: outputDir ? 2 : 1, locale: "en-US", timezoneId: "UTC", offline: true });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date(start));
    await page.setContent('<main id="root"></main>');
    await page.evaluate((saved) => { window.initialStore = saved; }, {
      [LINE_KEY]: { at: start, ...line }, view: { view, where: "both" }, ...(display ? { "display.rail": display, "display.list": display } : {}),
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.locator("#rail").getByRole("button", { name: "Show details" }).click();
    if (board) await page.evaluate((tasks) => window.setBoard(tasks), board);
    await page.locator("#list button[data-block-key]").first().waitFor();
    return page;
  };
  const both = async (page, wanted, name) => {
    for (const id of ["rail", "list"]) {
      const surface = page.locator(`#${id}`);
      assert.deepEqual(await waitingList(surface), wanted, `${name} on the ${id}`);
      const wide = await surface.locator("section").first().evaluate((section) => section.scrollWidth - section.clientWidth);
      assert.ok(wide <= 1, `${name} on the ${id} scrolls sideways by ${wide}px`);
      const lines = await surface.locator(".hrq-sec-head").evaluateAll((heads) => heads.map((head) => {
        const words = document.createRange();
        words.selectNodeContents(head);
        const boxes = [...words.getClientRects()];
        return Math.max(...boxes.map((box) => box.top)) < Math.min(...boxes.map((box) => box.bottom));
      }));
      assert.ok(lines.length > 0 && lines.every(Boolean), `${name} on the ${id} breaks a heading over two lines`);
      if (outputDir) await surface.screenshot({ path: join(outputDir, `${name}-${id}.png`), animations: "disabled", omitBackground: true });
    }
  };

  for (const view of ["zen", "room", "tiles", "timeline"]) {
    const page = await draw(view, { runs });
    await both(page, { words: SURE, keys: STARTS }, view);
    if (view === "room") {
      const reasons = [
        "First in line at 5:12 PM, but only 1 processor and 2 GB were free.",
        "One run is ahead. It was first at 5:07 PM, but only 1 processor and 2 GB were free.",
        "2 runs are ahead. It was first at 4:51 PM, but only 1 processor and 2 GB were free.",
        "3 runs are ahead.", "4 runs are ahead.", "5 runs are ahead.",
      ];
      for (const id of ["rail", "list"]) {
        const surface = page.locator(`#${id}`);
        for (const [index, key] of STARTS.entries()) {
          await surface.getByRole("button", { name: new RegExp(`^${key}\\.`) }).last().click();
          const details = (await surface.getByRole("dialog").innerText()).replace(/\s+/g, " ");
          assert.ok(details.includes(reasons[index]), `${id}: ${key}'s details say "${reasons[index]}", not ${details}`);
          await page.keyboard.press("Escape");
        }
      }
    }
    if (view === "zen") {
      for (const id of ["rail", "list"]) {
        const surface = page.locator(`#${id}`);
        await surface.getByRole("button", { name: /^API-8\./ }).click();
        const details = (await surface.getByRole("dialog").innerText()).replace(/\s+/g, " ");
        assert.match(details, /Waiting for 12m, since 5:03 PM/, `${id}: the details say when the run joined`);
        assert.match(details, /3 runs are ahead\./, id);
        assert.doesNotMatch(details, /when this run joined/, id);
        await page.keyboard.press("Escape");
      }
    }
    await page.close();
  }

  const names = Object.fromEntries(STARTS.map((key, index) => [key, [0, 1, 1, 2, 2, 3][index]]));
  const board = (without = []) => Object.entries(names).filter(([key]) => !without.includes(key)).map(([key, priority]) => ({ key, priority }));
  for (const [name, line, more, wanted] of [
    ["one-unknown", { runs }, { board: board(["QA-12"]) }, { words: "priority unknown for 1, listed last", keys: ["WEB-3", "APP-7", "API-8", "DOC-2", "OPS-4", "8m"] }],
    ["none-known", { runs }, { board: [] }, { words: "priorities unknown, oldest first", keys: ["24m", "20m", "16m", "12m", "8m", "3m"] }],
    ["old", { runs, at: start - 3 * 60_000 }, {}, { words: "order when last read", keys: STARTS }],
    ["incomplete", { runs, incomplete: true }, {}, { words: "order uncertain", keys: STARTS }],
    // With Labels and legend off only the everyday words go.
    ["no-legend", { runs }, { display: { showGuide: false } }, { words: "", keys: STARTS }],
    ["old-no-legend", { runs, at: start - 3 * 60_000 }, { display: { showGuide: false } }, { words: "order when last read", keys: STARTS }],
    ["single", { runs: runs.slice(0, 3) }, {}, { words: "", keys: ["APP-7"] }],
  ]) {
    const page = await draw("room", line, more);
    // The longest words have to fit the narrowest rail.
    await page.locator("#rail").evaluate((rail) => { rail.style.width = "300px"; });
    await both(page, wanted, name);
    if (wanted.words && wanted.words !== SURE) assert.doesNotMatch(await page.locator("#root").innerText(), /Next in line|(is|are) ahead\./, `${name} claims no place`);
    await page.close();
  }

  // Three tasks join a queue that is already drawn, and each run takes its place before the board answers for them.
  const live = await draw("zen", { runs: runs.slice(0, 5) });
  await live.evaluate(([key, line]) => {
    window.holdBoard();
    return window.queueStore.set(key, line);
  }, [LINE_KEY, { at: start, runs }]);
  for (const id of ["rail", "list"]) await live.locator(`#${id} button[data-block-key]`).nth(runs.length - 1).waitFor();
  await both(live, { words: SURE, keys: STARTS }, "joined-before-the-board");
  await live.evaluate(() => window.answerBoard());
  await both(live, { words: SURE, keys: STARTS }, "joined-after-the-board");
  assert.deepEqual(errors, []);
  console.log(`Start order drawn in 8 views: ${STARTS.join(", ")} (joined ${JOINED.join(", ")}).`);
} finally {
  await browser.close();
}
