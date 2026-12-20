import assert from "node:assert/strict";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { LINE_KEY } from "../../line.ts";

// Asked for (HERQ-191): a hovered, pinned or focused run's ring is drawn whole, the rail's running row's right side and
// time included. The host draws the panel in a frame of its own, which cuts whatever reaches past the panel's box, so a
// ring that lies past the panel, or past a box inside it that cuts what it holds, loses that side.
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

// The rail at the narrowest width the host gives, the stand-in's own and about the width of the rail where the cut
// ring was seen; the full list wide and narrow.
const surfaces = [["rail", 300], ["rail", 320], ["rail", 440], ["list", 800], ["list", 500]];
// A run admitted or ended a second before the clock ends a segment a fraction of a pixel short of the Timeline's right
// edge, which is the panel's; the ended run ran five seconds, narrower than a segment's least width.
const views = [["zen", "text"], ["zen", "meters"], ["room"], ["tiles"], ["timeline"], ["timeline", null, "a second ago"]];
// A time closer than this to the ring's inner edge reads as touching it.
const CLEAR = 2;
const EDGE = 0.5;

// The ring of each block that is lit or focused, against the panel's box and each box between that cuts what it holds.
// One run can be drawn in several blocks, such as its Room map row and bar blocks, which share its key and light together.
function rings(surface, { edge, key }) {
  const root = surface.querySelector(".hrq, .hrq-card");
  const insideBorder = (element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      left: rect.left + parseFloat(style.borderLeftWidth), right: rect.right - parseFloat(style.borderRightWidth),
      top: rect.top + parseFloat(style.borderTopWidth), bottom: rect.bottom - parseFloat(style.borderBottomWidth),
    };
  };
  const found = [];
  for (const element of root.querySelectorAll("[data-block-key]:is(.lit, :focus-visible)")) {
    const style = getComputedStyle(element);
    const width = style.outlineStyle === "none" ? 0 : parseFloat(style.outlineWidth);
    const offset = parseFloat(style.outlineOffset);
    const rect = element.getBoundingClientRect();
    const ring = { left: rect.left - width - offset, right: rect.right + width + offset, top: rect.top - width - offset, bottom: rect.bottom + width + offset };
    const cuts = [];
    // The panel's box is the host's frame, which cuts every side.
    const clips = [{ by: "panel", box: root.getBoundingClientRect(), x: true, y: true }];
    for (let holder = element.parentElement; holder && holder !== root; holder = holder.parentElement) {
      const holds = getComputedStyle(holder);
      const x = holds.overflowX !== "visible";
      const y = holds.overflowY !== "visible";
      if (x || y) clips.push({ by: holder.className, box: insideBorder(holder), x, y });
    }
    for (const { by, box, x, y } of width ? clips : []) {
      if (x && ring.left < box.left - edge) cuts.push(`left by ${by} (${(box.left - ring.left).toFixed(1)} px)`);
      if (x && ring.right > box.right + edge) cuts.push(`right by ${by} (${(ring.right - box.right).toFixed(1)} px)`);
      if (y && ring.top < box.top - edge) cuts.push(`top by ${by} (${(box.top - ring.top).toFixed(1)} px)`);
      if (y && ring.bottom > box.bottom + edge) cuts.push(`bottom by ${by} (${(ring.bottom - box.bottom).toFixed(1)} px)`);
    }
    // A row's time is its last word on the right, so it ends clear of the ring's inner edge there. Hidden text has no
    // edge to measure, so a time counts only when it is drawn.
    const time = element.querySelector(".hrq-zen-age, .hrq-wait-age, .hrq-tile-age");
    const range = document.createRange();
    if (time) range.selectNodeContents(time);
    const words = time ? range.getBoundingClientRect() : null;
    const shown = !!time?.textContent && words.width > 0 && time.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    found.push({
      target: element.dataset.blockKey === key, lit: element.classList.contains("lit"),
      focused: element.matches(":focus-visible"), drawn: width > 0, cuts, zen: element.matches(".hrq-zen-row"),
      time: shown ? time.textContent : null, space: shown && width ? rect.right + offset - words.right : null,
    });
  }
  return found;
}

// Each problem lists the runs it was found on, so one cut shared by a whole view reads as one line.
const problems = new Map();
const problem = (what, run) => problems.set(what, [...(problems.get(what) ?? []), run]);
const browser = await chromium.launch();
let measured = 0;
try {
  const errors = [];
  for (const [view, zenUsage, moved] of views) {
    // Wide enough for the widest rail beside the wide list, so neither shrinks below the width it is measured at.
    const page = await browser.newPage({ viewport: { width: 1400, height: 1600 }, locale: "en-US", timezoneId: "UTC", offline: true });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date("2025-01-01T17:15:00Z"));
    await page.setContent('<main id="root"></main>');
    // Finished runs add rows of their own under the waiting ones, the last rows the panel draws.
    await page.evaluate(() => { window.finishedRuns = "all"; });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(async ({ view, zenUsage }) => {
      await window.queueStore.set("view", { view, where: "both" });
      for (const surface of ["rail", "list"]) await window.queueStore.set(`display.${surface}`, { showFinished: true, ...(zenUsage ? { zenUsage } : {}) });
    }, { view, zenUsage });
    if (moved) {
      await page.evaluate(async (key) => {
        const line = await window.queueStore.get(key);
        const now = Date.now();
        const runs = line.runs.map((run) => run.id === "h" ? { ...run, state: "running", admitted: now - 1_000 }
          : run.id === "b" ? { ...run, admitted: now - 6_000, exitedAt: now - 1_000 } : run);
        await window.queueStore.set(key, { ...line, runs });
      }, LINE_KEY);
    }
    await page.locator("#rail").getByRole("button", { name: "Show details" }).click();
    for (const [id, width] of surfaces) {
      const where = `${id} ${width}px ${view}${zenUsage ? ` ${zenUsage}` : ""}${moved ? `, ${moved}` : ""}`;
      const surface = page.locator(`#${id}`);
      const drawn = await surface.evaluate((root, width) => {
        root.style.width = `${width}px`;
        return root.getBoundingClientRect().width;
      }, width);
      assert.ok(Math.abs(drawn - width) < EDGE, `${where}: the surface is drawn ${drawn} px wide`);
      await surface.locator(".hrq-fin").waitFor();
      if (moved) {
        await surface.locator(".hrq-tl-row", { hasText: "OPS-4" }).locator(".hrq-sg.run").waitFor();
        await surface.locator(".hrq-tl-row", { hasText: "DOC-2" }).locator(".hrq-sg.run.hrq-ended").waitFor();
      }
      const count = await surface.locator("[data-block-key]").count();
      assert.ok(count > 0, `${where}: draws no runs`);
      for (let index = 0; index < count; index++) {
        const block = surface.locator("[data-block-key]").nth(index);
        const box = await block.boundingBox();
        if (!box || !box.width || !box.height) continue;
        const key = await block.getAttribute("data-block-key");
        const run = (await block.getAttribute("aria-label"))?.split(".")[0] ?? key;
        for (const state of ["hovered", "pinned", "focused"]) {
          if (state === "hovered") {
            await page.mouse.move(0, 0);
            await block.hover({ force: true });
          } else if (state === "pinned") {
            // Away from the run, only its pin keeps it lit.
            await block.click({ force: true });
            await page.mouse.move(0, 0);
            if (await surface.getByRole("dialog").count() !== 1) problem(`${where} pinned: opens no pinned details`, run);
          } else {
            await block.evaluate((element) => element.focus({ focusVisible: true }));
          }
          const found = await surface.evaluate(rings, { edge: EDGE, key });
          const own = found.filter((ring) => ring.target);
          if (!own.some((ring) => (state === "focused" ? ring.focused : ring.lit))) problem(`${where} ${state}: is not ${state === "focused" ? "focused" : "lit"}`, run);
          if (found.some((ring) => !ring.target)) problem(`${where} ${state}: another run is lit or focused too`, run);
          for (const ring of own) {
            measured++;
            if (!ring.drawn) problem(`${where} ${state}: draws no ring`, run);
            for (const cut of ring.cuts) problem(`${where} ${state}: ring crosses its ${cut}`, run);
            if (ring.zen && ring.time === null) problem(`${where} ${state}: draws no time`, run);
            // APP-7 started 17 minutes before the fixed clock, as in the rail where the ring was seen cut beside 17m.
            if (ring.zen && run === "APP-7" && ring.time !== "17m") problem(`${where} ${state}: time reads ${ring.time}`, run);
            if (ring.space !== null && ring.space < CLEAR - EDGE) problem(`${where} ${state}: time ends ${ring.space.toFixed(1)} px from the ring`, run);
          }
          if (state === "pinned") {
            await page.keyboard.press("Escape");
            if (await surface.getByRole("dialog").count()) problem(`${where} pinned: details stay pinned after Escape`, run);
          }
          if (state === "focused") await block.evaluate((element) => element.blur());
        }
      }
    }
    await page.close();
  }
  assert.deepEqual(errors, []);
  assert.ok(measured > 0, "measured no rings");
  const found = [...problems].map(([what, runs]) => `${what}: ${[...new Set(runs)].join(", ")}`);
  assert.ok(!found.length, `A run's ring or time is cut off by the panel or a box inside it:\n${found.join("\n")}`);
  console.log(`${measured} rings drawn whole inside the panel on the rail and the full list.`);
} finally {
  await browser.close();
}
