import assert from "node:assert/strict";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";

// Asked for (HERQ-95): in the rail's Timeline and Tiles, a long task key, its whole priority mark and, in Tiles, its
// elapsed time stay visible. An urgent task shows no outline, so its double arrow is its only sign of urgency there.
// Every task here is active, so each key has a mark: the double arrow when urgent, a dash when Normal.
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

// Keys come from the review: three urgent waiting runs whose requests are 4, 2 and 3 GB, so the middle tile is the
// narrowest, a Normal task whose key is as long as the longest urgent one, and a running urgent task. WEB-3 is the one
// key that always fit. PLATFORM-12345 is far longer than any key seen so far.
const sets = {
  timeline: { urgent: ["WEB-3", "SHOP-364", "SHOP-1364"], normal: "SHOP-2468", running: "SHOP-98765" },
  tiles: { urgent: ["SHOP-99", "SHOP-12345", "SHOP-1234"], normal: "SHOP-54321", running: "SHOP-98765" },
  extreme: { urgent: ["WEB-3", "PLATFORM-12345", "SHOP-1364"], normal: "PLATFORM-54321", running: "PLATFORM-98765" },
};
// Each key is drawn at these rail widths: the review's three, and the narrowest the host gives.
const widths = [300, 320, 440];
// Each run's wait or run so far, from example.jsx's joined and admitted minutes.
const elapsedOf = (keys) => new Map([[keys.urgent[0], "6m"], [keys.urgent[1], "4m"], [keys.urgent[2], "2m"], [keys.normal, "1m"], [keys.running, "17m"]]);
const EDGE = 0.5;

// Boxes of the key, mark and time against the box that clips them, which is the label or the tile and its container.
function measure(root, view) {
  const box = (element) => {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    return { left, right, top, bottom };
  };
  const rows = view === "tiles"
    ? [...root.querySelectorAll(".hrq-tile")].map((tile) => ({
      holder: tile, holds: tile.querySelector(".hrq-tile-top"), time: tile.querySelector(".hrq-tile-age"),
      outer: tile.parentElement, label: tile.getAttribute("aria-label"),
    }))
    : [...root.querySelectorAll(".hrq-tl-row")].map((row) => {
      const holder = row.querySelector(".hrq-tl-lab");
      return {
        holder, holds: holder, outer: root.querySelector(".hrq-tl"),
        track: row.querySelector(".hrq-trk"), label: row.querySelector("button")?.getAttribute("aria-label"),
      };
    });
  return rows.map(({ holder, holds, time, outer, track, label }) => {
    const key = holds.querySelector(".hrq-key");
    const slot = key.previousElementSibling?.matches(".hrq-priority-slot") ? key.previousElementSibling : null;
    const mark = slot?.querySelector("svg");
    return {
      key: key.textContent, label,
      holder: box(holder), outer: box(outer), keyBox: box(key), markBox: mark ? box(mark) : null,
      markWidth: mark ? mark.getBoundingClientRect().width : 0,
      slotBox: slot ? box(slot) : null,
      timeBox: time ? box(time) : null, timeText: time?.textContent,
      keyClipped: key.scrollWidth > key.clientWidth + 0.5,
      track: track ? box(track) : null,
    };
  });
}

// Asked for (HERQ-356): in a full-list card 300 px wide, each Running row shows its whole task key. Every run asks for
// two-digit CPU and RAM. The longest key's run also reads two-digit CPU use, has run for 25h 13m and skipped the wait,
// and one run's program has ended.
const listKeys = ["HERQ-360", "SHOP-1364", "PLATFORM-98765"];
const lists = [
  { name: "Room map, meters", view: "room", rows: ".hrq-rrow" },
  { name: "Room map, recent trends", view: "room", rows: ".hrq-rrow", display: { runDisplay: "trends" } },
  { name: "Room map, compact", view: "room", rows: ".hrq-rrow", display: { runDisplay: "compact" } },
  { name: "Room map, no run readings", view: "room", rows: ".hrq-rrow", flags: { givesNoReadings: true } },
  { name: "Zen, text", view: "zen", rows: ".hrq-zen-row" },
  { name: "Zen, meters", view: "zen", rows: ".hrq-zen-row", display: { zenUsage: "meters" } },
  { name: "Zen, no run readings", view: "zen", rows: ".hrq-zen-row", flags: { givesNoReadings: true } },
  { name: "Tiles", view: "tiles", rows: ".hrq-tile.run" },
  { name: "Timeline", view: "timeline", rows: ".hrq-tl-row" },
];

// A key is whole when it is not shortened, lies inside the box that holds it and its row, and nothing else in the row is
// drawn over it: a Zen key can outgrow its column and slide under the CPU and RAM text without being clipped.
function measureKeys(elements) {
  return elements.map((row) => {
    const key = row.querySelector(".hrq-key");
    const box = key.getBoundingClientRect();
    const inside = (outer) => box.left >= outer.left - 0.5 && box.right <= outer.right + 0.5;
    const covered = [...row.querySelectorAll("*")].filter((other) => {
      if (other.contains(key) || key.contains(other)) return false;
      const words = [...other.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
      if (!words && !other.matches(".hrq-meter, .hrq-trend, svg")) return false;
      const rect = other.getBoundingClientRect();
      return rect.width > 0 && rect.left < box.right - 0.5 && rect.right > box.left + 0.5 && rect.top < box.bottom - 0.5 && rect.bottom > box.top + 0.5;
    }).map((other) => other.getAttribute("class") || other.tagName);
    return {
      key: key.textContent,
      whole: key.scrollWidth <= key.clientWidth + 0.5 && inside(key.parentElement.getBoundingClientRect()) && inside(row.getBoundingClientRect()),
      covered,
    };
  });
}

const problems = [];
const check = (where, ok, message) => { if (!ok) problems.push(`${where}: ${message}`); };

const browser = await chromium.launch();
try {
  const errors = [];
  for (const [name, keys] of Object.entries(sets)) {
    const views = name === "extreme" ? ["timeline", "tiles"] : [name];
    for (const view of views) {
      const page = await browser.newPage({ viewport: { width: 1200, height: 1200 }, locale: "en-US", timezoneId: "UTC", offline: true });
      page.setDefaultTimeout(5000);
      page.on("pageerror", (error) => errors.push(error.message));
      await page.clock.setFixedTime(new Date("2025-01-01T17:15:00Z"));
      await page.setContent('<main id="root"></main>');
      await page.evaluate((keys) => { window.longKeys = keys; }, keys);
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      const rail = page.locator("#rail");
      await rail.getByRole("button", { name: "Choose how runs are shown" }).click();
      await rail.getByRole("menuitemradio", { name: view === "tiles" ? "Tiles" : "Timeline", exact: true }).click();
      await rail.locator(view === "tiles" ? ".hrq-tile" : ".hrq-tl-row").first().waitFor();
      for (const width of widths) {
        await rail.evaluate((root, width) => { root.style.width = `${width}px`; }, width);
        const where = `${name} ${view} ${width}px`;
        const rows = await rail.evaluate(measure, view);
        const wanted = [...keys.urgent, keys.normal, keys.running];
        const elapsed = elapsedOf(keys);
        check(where, rows.length === wanted.length, `draws ${rows.length} of ${wanted.length} runs`);
        for (const row of rows) {
          const at = `${where} ${row.key}`;
          check(at, wanted.includes(row.key), "draws a key that no task has");
          check(at, row.markBox && row.markWidth > 0, "draws no priority mark");
          if (!row.markBox) continue;
          check(at, row.slotBox && Math.abs(row.slotBox.right - row.slotBox.left - 14) < EDGE, "priority slot is not 14 px");
          // The mark and the key lie inside the box that clips them, and the key itself is not cut short.
          for (const [part, inner] of [["key", row.keyBox], ["mark", row.markBox], ["time", row.timeBox]]) {
            if (!inner) continue;
            check(at, inner.left >= row.holder.left - EDGE && inner.right <= row.holder.right + EDGE, `${part} spans ${inner.left}-${inner.right} outside ${row.holder.left}-${row.holder.right}`);
            check(at, inner.bottom <= row.holder.bottom + EDGE, `${part} ends at ${inner.bottom}, below ${row.holder.bottom}`);
          }
          check(at, !row.keyClipped, "key text is cut short");
          check(at, row.markBox.right <= row.outer.right + EDGE, "mark leaves the chart's box");
          check(at, row.holder.right <= row.outer.right + EDGE, "label or tile leaves its container");
          if (view === "tiles") {
            check(at, row.timeText === elapsed.get(row.key), `elapsed time reads "${row.timeText}", not "${elapsed.get(row.key)}"`);
            check(at, row.timeBox.left >= row.markBox.right - EDGE, "elapsed time overlaps the mark");
            check(at, row.markBox.right <= row.keyBox.left + EDGE, "mark overlaps the key");
          } else {
            check(at, row.markBox.right <= row.keyBox.left + EDGE, "mark overlaps the key");
            check(at, row.track.right - row.track.left >= 80, `lane is ${Math.round(row.track.right - row.track.left)} px wide`);
          }
          // Priority is spoken by the run's own button, not by the quiet mark.
          const urgent = keys.urgent.includes(row.key) || row.key === keys.running;
          check(at, new RegExp(`^${row.key}\\. .*\\. ${urgent ? "Urgent" : "Normal"}\\. (Waiting|Running) for \\d+`).test(row.label ?? ""), `names "${row.label}"`);
        }
        // An urgent mark takes the room of the Normal one, so urgency never moves a key or a lane.
        const urgentWide = rows.find((row) => row.key === keys.urgent[2]);
        const normal = rows.find((row) => row.key === keys.normal);
        check(where, urgentWide && normal && Math.abs(urgentWide.markWidth - normal.markWidth) < EDGE, "urgent and Normal marks differ in width");
        if (view === "timeline") {
          const tracks = rows.map((row) => row.track);
          check(where, tracks.every((track) => Math.abs(track.left - tracks[0].left) < EDGE && Math.abs(track.right - tracks[0].right) < EDGE), "lanes differ in extent");
        } else {
          check(where, urgentWide?.markBox && urgentWide.markBox.right <= urgentWide.keyBox.left + EDGE, "urgent mark is not before its key");
        }
        const sideways = await page.evaluate(() => ({
          page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          rail: [...document.querySelectorAll("#rail, #rail section, #rail section *")]
            .filter((element) => element.scrollWidth > element.clientWidth + 0.5 && ["auto", "scroll"].includes(getComputedStyle(element).overflowX)).length,
        }));
        check(where, sideways.page <= 0, `page scrolls sideways by ${sideways.page} px`);
        check(where, sideways.rail === 0, "an element in the rail scrolls sideways");
      }
      await page.close();
    }
  }
  for (const { name, view, rows, display = {}, flags = {} } of lists) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 1200 }, locale: "en-US", timezoneId: "UTC", offline: true });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date("2025-01-01T17:15:00Z"));
    await page.setContent('<main id="root"></main>');
    await page.evaluate(({ display, flags }) => {
      Object.assign(window, { logicalCpus: 24, totalGb: 64, memoryUsedGb: 40, appCpu: 10.4, docMemoryGb: 11.2 }, flags);
      window.initialStore = { "display.list": display };
    }, { display, flags });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(({ keys, view }) => {
      const GB = 2 ** 30, ago = (minutes) => Date.now() - minutes * 60_000;
      const run = (id, taskId, cpu, gb, minutes, more) => ({ id, taskId, state: "running", joined: ago(minutes + 2), admitted: ago(minutes), demand: { cpu, memoryBytes: gb * GB }, ...more });
      window.setBoard(keys.map((key) => ({ key, priority: 0 })));
      window.queueStore.set(window.lineKey, { at: Date.now(), runs: [
        run("a", keys[2], 12, 16, 25 * 60 + 13, { basis: "override" }),
        run("b", keys[1], 12, 16, 193),
        run("c", keys[0], 12, 16, 12, { exitedAt: ago(3) }),
      ] });
      window.queueStore.set("view", { view, where: "both" });
    }, { keys: listKeys, view });
    await page.locator("#rail").getByRole("button", { name: "Show details" }).click();
    const list = page.locator("#list");
    await list.evaluate((root) => { root.style.width = "300px"; });
    await list.locator(rows).nth(listKeys.length - 1).waitFor();
    const read = await list.locator(rows).evaluateAll(measureKeys);
    const where = `full list ${name} 300px`;
    check(where, read.map((row) => row.key).sort().join() === [...listKeys].sort().join(), `draws ${read.map((row) => row.key).join(", ")}`);
    for (const row of read) {
      check(`${where} ${row.key}`, row.whole, "key is cut or leaves its box");
      check(`${where} ${row.key}`, row.covered.length === 0, `key is drawn under ${row.covered.join(", ")}`);
    }
    await page.close();
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(problems, [], "Keys, marks or times are cut off");
  console.log("Long keys, their marks and times fit in the rail's Timeline and Tiles, and Running rows show whole keys at 300 px.");
} finally {
  await browser.close();
}
