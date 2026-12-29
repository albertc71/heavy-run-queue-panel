import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { LINE_KEY } from "../../line.ts";
import { eased } from "./eased.mjs";
import { checkOverEnd, renderedLines } from "./over-end.mjs";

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
  await page.evaluate(() => { window.closedUrgent = true; });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const rail = page.locator("#rail");
  const list = page.locator("#list");
  const pictures = new Map();
  const uneven = [];

  // The Now / ask and Zen rows stack runs, so each meter column shares a length regardless of its numbers. A tile
  // stacks its own run's CPU and RAM, so its two meters are a column of their own.
  async function meters(frame, name) {
    const columns = await frame.evaluate((root) => {
      const found = {};
      for (const cell of root.querySelectorAll(".hrq-matrix .hrq-cell, .hrq-zen-use .hrq-cell, .hrq-tile .hrq-cell")) {
        const meter = cell.querySelector(".hrq-meter, .hrq-trend");
        const tile = cell.closest(".hrq-tile");
        const column = tile ? `tile ${[...root.querySelectorAll(".hrq-tile")].indexOf(tile) + 1}` : cell.querySelector(".hrq-cell-l").textContent;
        (found[column] ??= []).push(meter.getBoundingClientRect().width);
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

  // Every run's now and ask print one decimal, in every view. Where runs stack, a column's numbers end at one edge,
  // its slashes start at one, and its asks end at one, so decimal points line up. A tile's CPU and RAM rows are a
  // column of their own.
  const unaligned = [];
  async function numbers(frame, name) {
    const columns = await frame.evaluate((root) => {
      const found = {};
      for (const cell of root.querySelectorAll(".hrq-cell")) {
        const number = cell.querySelector(".hrq-math-num");
        if (!number) continue;
        const [now, slash, ask] = ["b", "i", ".hrq-math-ask"].map((part) => number.querySelector(part).firstChild);
        found[cell.dataset.metric] ??= { stacked: [], printed: [] };
        found[cell.dataset.metric].printed.push(now.textContent, ask.textContent);
        const tile = cell.closest(".hrq-tile");
        if (!tile && !cell.closest(".hrq-matrix, .hrq-zen-use, .hrq-tl-couple")) continue;
        // The printed characters' own edges, not their boxes', which may be wider than the text.
        const [nowAt, slashAt, askAt] = [now, slash, ask].map((text) => {
          const range = document.createRange();
          range.selectNodeContents(text);
          return range.getBoundingClientRect();
        });
        const column = tile ? `tile ${[...root.querySelectorAll(".hrq-tile")].indexOf(tile) + 1}` : cell.dataset.metric;
        (found[column] ??= { stacked: [], printed: [] }).stacked.push([nowAt.right, slashAt.left, askAt.right]);
      }
      return found;
    });
    for (const [column, { stacked, printed }] of Object.entries(columns)) {
      const other = printed.filter((text) => !/^(\d+\.\d|—)$/.test(text));
      if (other.length) unaligned.push(`${name} ${column} prints ${other.join(", ")}`);
      for (const [part, edge] of [["now", 0], ["slash", 1], ["ask", 2]]) {
        const edges = stacked.map((row) => row[edge]);
        // Layout rounds fractional tracks by less than half a pixel.
        if (!edges.length || Math.max(...edges) - Math.min(...edges) < 0.5) continue;
        unaligned.push(`${name} ${column} ${part}: ${edges.map((x) => Math.round(x * 10) / 10).join(", ")} px`);
      }
    }
    return Object.values(columns).map(({ stacked }) => stacked.length).filter(Boolean);
  }

  async function capture(frame, name, on = page) {
    await meters(frame, name);
    await numbers(frame, name);
    await on.mouse.move(0, 0);
    const png = await frame.screenshot({ animations: "disabled", omitBackground: true });
    assert.deepEqual(errors, []);
    const webp = execFileSync("magick", ["png:-", "-strip", "-define", "webp:lossless=true", "webp:-"], { input: png });
    pictures.set(`${name}.webp`, webp);
  }

  // HERQ-94 memory-room. The sample computer has 16 GB with 11.4 GB in use; the running runs hold 4.8, 2.4 and 0.4 GB
  // of it and asked for 6, 3 and 1 GB. The third run's program ended, so it holds only the 0.4 GB it still uses:
  // other apps are 3.8 GB, 9.4 GB are held and 2.8 GB are left. Infinitary keeps 1.6 GB of that back, so 1.2 GB are free
  // for runs: a waiting run that asks for 4 GB is 2.8 GB short, and one that asks for 2 GB is 0.8 GB short.
  async function memoryBar(frame, name, { heading, other, free, over = null }) {
    const lanes = frame.locator(".hrq-lane");
    assert.equal(await lanes.nth(1).locator(".hrq-lane-s").innerText(), heading, `${name} memory heading`);
    const bar = lanes.nth(1).locator(".hrq-bar");
    assert.equal(await bar.locator(".hrq-seg.rest").count(), free === null ? 0 : 1);
    assert.equal(await bar.locator(".hrq-seg.other").count(), other === null ? 0 : 1);
    if (other !== null) assert.match(await bar.locator(".hrq-seg.other").getAttribute("aria-label"), new RegExp(`^Other apps: ${other} GB`));
    if (free !== null) assert.equal(await bar.locator(".hrq-seg.rest").getAttribute("aria-label"), `Free memory: ${free} GB`);
    if (other !== null && free !== null) {
      // Block lengths are the memory they stand for.
      const [o, f] = await Promise.all([bar.locator(".hrq-seg.other"), bar.locator(".hrq-seg.rest")].map(async (seg) => (await seg.boundingBox()).width));
      assert.ok(Math.abs(o / f - Number(other) / Number(free)) < 0.08 * (Number(other) / Number(free)), `${name} other ${o}px, free ${f}px`);
    }
    // The ended run's block is sized by the memory it still uses, so its use line fills the block instead of
    // covering the 40% that its use is of its ask.
    const ended = bar.locator(".hrq-seg.run.hrq-ended");
    if (await ended.count()) {
      await eased(bar);
      // The fill is placed inside the block's border, so it is measured against the block's padding box.
      const { fill, inner } = await ended.evaluate((el) => ({
        fill: el.querySelector(".hrq-seg-fill").getBoundingClientRect().width,
        inner: el.clientWidth,
      }));
      assert.ok(Math.abs(fill - inner) <= 1, `${name} ended use line ${fill}px of a ${inner}px block`);
    }
    assert.equal(await bar.evaluate((el) => el.dataset.oneLine ?? "none"), "true", `${name} bar one line`);
    assert.equal(await bar.evaluate((el) => el.dataset.wrap ?? "none"), "none", `${name} bar never wraps`);
    assert.equal(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true, `${name} bar fits without scrolling`);
    if (over) await checkOverEnd(bar, name, over);
    else assert.equal(await bar.locator(".hrq-over").count(), 0, `${name} bar draws no over end`);
  }

  // HERQ-114 processor-room, HERQ-130 processor-asks. The same computer has 12 processors with 7.8 in use; the runs use 3.1,
  // 2.5 and 0.1 of them, so other apps are 2.1 and 4.2 are idle. Infinitary keeps a fifth of those, 0.84, back, so 3.36
  // are free for runs. A block is its run's ask, or its use when larger, and an ended run's use: 4, 2.5 and 0.1. The 2.46
  // after the blocks, other apps and before what is kept back, with APP-7's idle 0.9, make up the 3.36; DOC-2's 0.5 past
  // its ask of 2 is an orange end.
  async function processorBar(frame, name, { heading, other, free, gap = free, hollow = null, label = "other apps", widths = true }) {
    const bar = frame.locator(".hrq-lane").nth(0).locator(".hrq-bar");
    assert.equal(await frame.locator(".hrq-lane").nth(0).locator(".hrq-lane-s").innerText(), heading, `${name} processors heading`);
    assert.equal(await bar.locator(".hrq-seg.rest").count(), gap === null ? 0 : 1, `${name} free block`);
    assert.equal(await bar.locator(".hrq-seg.other").count(), other === null ? 0 : 1, `${name} other apps block`);
    if (other !== null) {
      assert.equal(await bar.locator(".hrq-seg.other").getAttribute("aria-label"), `Other apps: ${other} processors in use outside the running heavy runs`);
      // Only the label that fits is drawn: "other apps" where the block is wide, "other" where it is not.
      assert.equal(await bar.locator(".hrq-seg.other").innerText(), label, `${name} other apps label`);
    }
    if (gap !== null) {
      const idle = hollow === null ? "" : `, ${hollow} of them asked for by running runs but idle`;
      assert.equal(await bar.locator(".hrq-seg.rest").getAttribute("aria-label"), `Free processors: ${free}${idle}`);
      assert.equal(await bar.locator(".hrq-seg.rest").innerText(), "free", `${name} free label`);
    }
    if (widths) {
      // Each block's length is the processors it stands for, out of the 12 that the bar is: the ask, or the use past it.
      const track = await bar.evaluate((el) => el.clientWidth);
      const lengths = await Promise.all(["APP-7", "DOC-2"].map(async (key) => (await bar.locator(".hrq-seg.run", { hasText: key }).boundingBox()).width));
      assert.ok(Math.abs(lengths[0] / track - 4 / 12) < 0.02, `${name} APP-7 block ${lengths[0]}px of ${track}px`);
      assert.ok(Math.abs(lengths[1] / track - 2.5 / 12) < 0.02, `${name} DOC-2 block ${lengths[1]}px of ${track}px`);
      // The gap after the blocks and other apps is what sits left of free, so the two share the room beside the blocks.
      if (other !== null && gap !== null) {
        const [o, f] = await Promise.all([bar.locator(".hrq-seg.other"), bar.locator(".hrq-seg.rest")].map(async (seg) => (await seg.boundingBox()).width));
        assert.ok(Math.abs(o / f - Number(other) / Number(gap)) < 0.08 * (Number(other) / Number(gap)), `${name} other ${o}px, gap ${f}px`);
      }
    }
    // The use line ends where the hollow end begins, and an ended run's block is all use.
    await eased(bar);
    for (const block of await bar.locator(".hrq-seg.run").all()) {
      const { fill, inner, idle, over, key } = await block.evaluate((el) => ({
        fill: el.querySelector(".hrq-seg-fill").getBoundingClientRect().width,
        inner: el.clientWidth,
        idle: el.querySelector(".hrq-seg-idle")?.getBoundingClientRect(),
        over: el.querySelector(".hrq-seg-over")?.getBoundingClientRect(),
        key: el.querySelector(".hrq-seg-txt").textContent,
      }));
      const edge = await block.evaluate((el) => el.getBoundingClientRect().left + el.clientLeft);
      if (key === "APP-7" && widths) {
        assert.ok(Math.abs(fill / inner - 3.1 / 4) < 0.01, `${name} APP-7 use line ${fill}px of ${inner}px`);
        assert.ok(idle && Math.abs(idle.left - edge - fill) <= 1.5, `${name} APP-7 hollow end begins where its use line ends`);
        assert.equal(over, undefined, `${name} APP-7 is within its ask`);
      }
      if (key === "DOC-2" && widths) {
        assert.ok(Math.abs(fill - inner) <= 1, `${name} DOC-2 use line fills its block`);
        assert.ok(over && Math.abs((over.left - edge) / inner - 2 / 2.5) < 0.01, `${name} DOC-2 orange end begins at its ask of 2`);
        assert.equal(idle, undefined, `${name} DOC-2 has no hollow end`);
      }
      if (key === "UI-5") {
        assert.ok(Math.abs(fill - inner) <= 1, `${name} ended use line ${fill}px of a ${inner}px block`);
        assert.ok(!idle && !over, `${name} an ended run's block is all use`);
      }
    }
    assert.equal(await bar.evaluate((el) => el.dataset.wrap ?? "none"), "none", `${name} processors bar does not wrap`);
  }

  // Hovering other apps or free names what each is, and that Infinitary checks memory and starts runs in line order, so
  // neither promises a start. Free's words also say the hollow ends count, because Infinitary counts processors from use.
  async function processorDetails(frame, name, { other, free, hollow }) {
    for (const [segment, amount, words] of [
      [".hrq-seg.other", other, /Processors in use on this computer beyond what the running heavy runs use\./],
      [".hrq-seg.rest", free, new RegExp(`Idle processors: the gap after the blocks and the hollow ends inside them, where ${hollow} asked for are idle\\. Infinitary counts processors from use, so it counts these as free\\. The reserve is already taken out\\. It also checks memory and the line’s order, so a waiting run may still wait\\.`)],
    ]) {
      await frame.locator(".hrq-lane").nth(0).locator(segment).hover();
      const tip = frame.getByRole("status");
      await tip.waitFor();
      assert.match(await tip.innerText(), new RegExp(`^${segment === ".hrq-seg.other" ? "Other apps" : "Free"}\\s+${amount} of this computer’s 12 processors`), name);
      assert.match(await tip.innerText(), words, name);
      assert.doesNotMatch(await tip.innerText(), /will start|starts (in|at|soon|next)|start now/i, `${name} promises no start`);
      const [box, area] = await Promise.all([tip.boundingBox(), frame.boundingBox()]);
      assert.ok(box.x >= area.x - 0.5 && box.x + box.width <= area.x + area.width + 0.5, `${name} details inside the surface`);
    }
    await frame.page().mouse.move(0, 0);
  }

  // A running run whose ask is partly idle says so, and says why the bar counts it as free.
  async function idleHover(frame, name) {
    await frame.locator(".hrq-lane").nth(0).locator(".hrq-seg.run", { hasText: "APP-7" }).hover();
    const tip = frame.getByRole("status");
    await tip.waitFor();
    const text = (await tip.innerText()).replace(/\s+/g, " ");
    assert.match(text, /0\.9 of the 4 processors it asked for are idle\. Infinitary counts processors from use, so the bar shows them as free\./, `${name} APP-7 hover`);
    await frame.page().mouse.move(0, 0);
    // DOC-2 uses more than it asked for, and UI-5's program ended: neither has an idle ask to explain.
    for (const key of ["DOC-2", "UI-5"]) {
      await frame.locator(".hrq-lane").nth(0).locator(".hrq-seg.run", { hasText: key }).hover();
      await frame.getByRole("status").waitFor();
      assert.doesNotMatch(await frame.getByRole("status").innerText(), /asked for are idle/, `${name} ${key} hover`);
      await frame.page().mouse.move(0, 0);
    }
  }

  // The key lines under the bars, while Labels and legend is on: the hollow ends, and what is reserved when it is shown.
  async function keyLines(frame, name, lines) {
    const keys = frame.locator(".hrq-room-keys span");
    assert.deepEqual((await keys.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim()), lines, `${name} key lines`);
    if (lines.length) {
      const box = await frame.locator(".hrq-room-keys").boundingBox();
      const area = await frame.boundingBox();
      assert.ok(box.x >= area.x - 0.5 && box.x + box.width <= area.x + area.width + 0.5, `${name} key lines inside the surface`);
      // Each line stays on one line of its own, and the lines are spaced evenly.
      const rows = await keys.evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return [r.top, r.height]; }));
      for (const [, height] of rows) assert.ok(height < 36, `${name} a key line wraps to ${height}px`);
      for (let i = 1; i < rows.length; i++) {
        assert.ok(Math.abs((rows[i][0] - rows[i - 1][0] - rows[i - 1][1]) - 3) <= 1, `${name} key lines are spaced evenly`);
      }
    }
  }

  // Zen and the Room map keep a task's waiting runs behind its runs button; the other views draw each run.
  async function waitingRun(frame, index) {
    const runs = frame.getByRole("button", { name: "2 runs of QA-12" });
    const named = frame.getByRole("button", { name: /^QA-12\..*Waiting for/ });
    if (!await runs.count()) return named.nth(index);
    if (await runs.getAttribute("aria-expanded") === "false") await runs.click();
    return frame.locator(".hrq-wait-sub, .hrq-zen-sub").and(named).nth(index);
  }

  // What the waiting run's pinned details say about memory, and that its boxes stay inside the details box.
  async function memoryNow(frame, name, { index, heading, key }) {
    await (await waitingRun(frame, index)).click();
    const tip = frame.getByRole("dialog");
    await priorityOrder(frame, `${name} details`);
    const mem = tip.locator(".hrq-mem");
    await mem.waitFor();
    assert.match(await mem.locator(".hrq-mem-h").innerText(), new RegExp(`^Memory now\\s+${heading}$`), name);
    const short = !/fits now/.test(heading);
    assert.equal(await mem.locator(".hrq-mem-h b").evaluate((el) => getComputedStyle(el).color === "rgb(255, 107, 82)"), short, `${name} danger colour`);
    assert.match(await mem.locator(".hrq-mem-key").innerText(), key, name);
    assert.match(await tip.innerText(), /Memory only: Infinitary also checks processors and starts runs in line order/, `${name} says memory is not the only check`);
    assert.doesNotMatch(await tip.innerText(), /will start|starts (in|at|soon|next)|start now/i, `${name} promises no start`);
    const box = await tip.boundingBox();
    const over = mem.locator(".hrq-mem-over");
    assert.equal(await over.count(), short ? 1 : 0, `${name} red end`);
    for (const part of [".hrq-mem-bar", ".hrq-mem-bar .need", ...(short ? [".hrq-mem-over"] : [])]) {
      const rect = await mem.locator(part).boundingBox();
      if (!rect) continue;
      assert.ok(rect.x >= box.x - 0.5 && rect.x + rect.width <= box.x + box.width + 0.5, `${name} ${part} inside the details`);
    }
    if (short) {
      // The shortfall hangs past the bar's end, level with it.
      const [bar, end] = await Promise.all([mem.locator(".hrq-mem-bar").boundingBox(), over.boundingBox()]);
      assert.ok(end.x >= bar.x + bar.width - 0.5 && end.width > 4 && Math.abs(end.height - bar.height) < 1.5, name);
    }
    return mem;
  }

  async function memoryNowBoth(frame, name) {
    await memoryNow(frame, `${name} short`, { index: 0, heading: "2\\.8 GB short", key: /runs hold 9.4 GB\s+other apps 3\.8 GB\s+QA-12 needs 4 GB\s+reserved 1\.6 GB/ });
    await page.keyboard.press("Escape");
    await memoryNow(frame, `${name} second`, { index: 1, heading: "0\\.8 GB short", key: /runs hold 9.4 GB\s+other apps 3\.8 GB\s+QA-12 needs 2 GB\s+reserved 1\.6 GB/ });
    await page.keyboard.press("Escape");
    assert.equal(await frame.getByRole("dialog").count(), 0);
    const opened = frame.getByRole("button", { name: "2 runs of QA-12", expanded: true });
    if (await opened.count()) await opened.click();
  }

  // HERQ-188: every visible priority slot must precede its task key on both surfaces.
  async function priorityOrder(frame, name) {
    const failures = await frame.evaluate((root) => {
      const rows = root.querySelectorAll(".hrq-zen-main, .hrq-rrow-pid, .hrq-wait-task, .hrq-tile-id, .hrq-tl-lab, .hrq-tip-h");
      return [...rows].flatMap((row) => {
        const slot = row.querySelector(".hrq-priority-slot");
        const key = row.querySelector(".hrq-key");
        if (!key) return [];
        if (!slot) return row.matches(".hrq-tip-h") && !row.querySelector(".dot") ? [] : [`${key.textContent}: missing slot`];
        if (!slot.getClientRects().length) return root.id === "rail" && row.matches(".hrq-rrow-pid") ? [] : [`${key.textContent}: hidden slot`];
        const dot = row.querySelector(".dot");
        if (dot && (!dot.getClientRects().length || dot.getBoundingClientRect().right > slot.getBoundingClientRect().left + 0.5)) return [`${key.textContent}: status dot missing or after slot`];
        const a = slot.getBoundingClientRect(), b = key.getBoundingClientRect();
        return a.width !== 14 || a.right > b.left + 0.5 ? [key.textContent] : [];
      });
    });
    assert.deepEqual(failures, [], `${name}: priority slot before key`);
  }

  async function both(view, selector) {
    for (const [id, frame] of [["rail", rail], ["list", list]]) {
      await frame.locator(selector).first().waitFor();
      await frame.getByText("UI-5", { exact: true }).first().waitFor({ state: "attached" });
      assert.match(await frame.innerText(), /QA-12/);
      assert.equal(await frame.getByRole("meter").count(), 2, `${id}-${view} total meters`);
      assert.equal(await frame.getByRole("dialog").count(), 0);
      assert.equal(await frame.locator(".hrq-more").filter({ visible: true }).count(), 0);
      await priorityOrder(frame, `${id}-${view}`);
      await capture(frame, `${id}-${view}`);
      if (view === "room") {
        // The rail has no room for "other apps" in the processors bar's 2.1-processor block, and the list has.
        await processorBar(frame, `${id}-room`, { heading: "3.36 free for runs", other: "2.1", free: "3.36", gap: "2.46", hollow: "0.9", label: id === "rail" ? "other" : "other apps" });
        await memoryBar(frame, `${id}-room`, { heading: "1.2 GB free for runs", other: "3.8", free: "1.2" });
        assert.deepEqual(await frame.locator(".hrq-lane-l").allInnerTexts(), ["processors", "memory"], `${id}-room plain lane labels under This computer`);
        await processorDetails(frame, `${id}-room`, { other: "2.1", free: "3.36", hollow: "0.9" });
        await idleHover(frame, `${id}-room`);
        await keyLines(frame, `${id}-room`, id === "rail"
          ? [
            "Hollow: 0.9 asked but idle, free to Infinitary",
            "Held unused: 1.8 GB · 4.6 GB RAM unused",
          ]
          : [
            "Hollow ends: 0.9 processors asked for but idle. Infinitary counts processors from use, so it counts these as free.",
            "Held memory: 1.8 GB asked but unused (4.6 GB unused on this computer). Runs hold their whole ask, so it is not free.",
          ]);
      }
      await memoryNowBoth(frame, `${id}-${view}`);
    }
  }

  await rail.getByRole("button", { name: "Show details" }).click();
  for (const [id, frame] of [["rail", rail], ["list", list]]) {
    const row = frame.locator(".hrq-zen-row").first();
    await row.waitFor();
    assert.equal(await frame.getByRole("meter").count(), 2, `${id} Zen total meters`);
    await row.hover();
    await frame.getByRole("status").filter({ hasText: "Click to keep this open" }).waitFor();
    await row.click();
    await frame.getByRole("dialog").getByRole("button", { name: "Open task" }).waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await frame.getByRole("dialog").count(), 0);
    const waiting = frame.getByRole("button", { name: /^QA-12\..*Waiting for/ }).first();
    await waiting.click();
    await frame.getByRole("dialog").getByRole("button", { name: "Move to front: QA-12" }).waitFor();
    await page.keyboard.press("Escape");
    await waiting.evaluate((element) => element.blur());
    const tracks = await frame.locator(".hrq-total-track").evaluateAll((elements) => elements.map((el) => ({ x: el.getBoundingClientRect().x, width: el.getBoundingClientRect().width })));
    assert.deepEqual(tracks[0], tracks[1], `${id} total bars align`);
    assert.equal(await frame.locator(".hrq-zen-main").filter({ hasText: "UI-5" }).locator(".hrq-priority-slot").innerHTML(), "", `${id}: closed urgent task has an empty slot`);
    await priorityOrder(frame, `${id}-zen`);
    await capture(frame, `${id}-zen`);
  }
  // HERQ-188: removed saved Table choices fall back to Zen and neither menu offers Table.
  await page.evaluate(() => window.queueStore.set("view", { view: "table", where: "both" }));
  await rail.locator(".hrq-zen-row").first().waitFor();
  await list.locator(".hrq-zen-row").first().waitFor();
  await list.getByRole("button", { name: "Customize", exact: true }).click();
  const listViews = list.getByRole("group", { name: "Queue view" });
  assert.deepEqual(await listViews.getByRole("button").allInnerTexts(), ["Zen", "Room map", "Tiles", "Timeline"], "full-list view choices");
  assert.equal(await listViews.getByRole("button", { name: "Zen", exact: true }).getAttribute("aria-pressed"), "true", "full-list saved Table fallback");
  for (const [name, selector] of [["Room map", ".hrq-seg.rest"], ["Tiles", ".hrq-tile"], ["Timeline", ".hrq-tl-row"], ["Zen", ".hrq-zen-row"]]) {
    await listViews.getByRole("button", { name, exact: true }).click();
    await listViews.locator('button[aria-pressed="true"]').filter({ hasText: name }).waitFor();
    await rail.locator(selector).first().waitFor();
    await list.locator(selector).first().waitFor();
  }
  await list.getByRole("button", { name: "Done customizing" }).click();
  await rail.getByRole("button", { name: "Choose how runs are shown" }).click();
  assert.equal(await rail.getByRole("menuitemradio", { name: "Table", exact: true }).count(), 0);
  assert.equal(await rail.getByRole("menuitemradio", { name: "Zen", exact: false }).getAttribute("aria-checked"), "true");
  // Zen defaults to text; each surface can switch to meters and follows Run use.
  await rail.getByRole("tab", { name: "Rail", exact: true }).click();
  const railZen = rail.getByRole("group", { name: "Rail Zen CPU and RAM" });
  assert.equal(await railZen.getByRole("button", { name: "Text" }).getAttribute("aria-pressed"), "true");
  assert.equal(await rail.locator(".hrq-zen-use .hrq-meter").count(), 0);
  await railZen.getByRole("button", { name: "Meters" }).click();
  await rail.locator(".hrq-zen-use .hrq-meter").first().waitFor();
  assert.match(await rail.locator(".hrq-zen-row").first().locator(".hrq-zen-use").innerText(), /3\.1\s*\/\s*4\.0.*4\.8\s*\/\s*6\.0/s);
  assert.equal(await list.locator(".hrq-zen-use .hrq-meter").count(), 0, "rail choice leaves full list alone");
  await page.keyboard.press("Escape");
  await rail.locator(":focus").evaluateAll((nodes) => nodes.forEach((node) => node.blur()));
  await capture(rail, "rail-zen-meters");
  await list.getByRole("button", { name: "Customize", exact: true }).click();
  const listZen = list.getByRole("group", { name: "Full list Zen CPU and RAM" });
  assert.equal(await listZen.getByRole("button", { name: "Text" }).getAttribute("aria-pressed"), "true");
  await listZen.getByRole("button", { name: "Meters" }).click();
  await list.locator(".hrq-zen-use .hrq-meter").first().waitFor();
  await list.getByRole("button", { name: "Done customizing" }).click();
  await capture(list, "list-zen-meters");
  await list.evaluate((root) => { root.style.width = "500px"; });
  assert.equal(await list.locator(".hrq-zen-row").first().evaluate((row) => {
    const [cpu, ram] = [...row.querySelectorAll(".hrq-zen-use .hrq-cell")].map((cell) => cell.getBoundingClientRect());
    const [cpuNum, ramLabel] = [row.querySelector('.hrq-cell[data-metric="cpu"] .hrq-math-num'), row.querySelector('.hrq-cell[data-metric="ram"] .hrq-cell-l')].map((part) => part.getBoundingClientRect());
    const age = row.querySelector(".hrq-zen-age").getBoundingClientRect();
    return cpu.right <= ram.left + 0.5 && cpuNum.right <= ramLabel.left + 0.5 && (ram.bottom <= age.top || age.bottom <= ram.top);
  }), true, "narrow list meters and age do not overlap");
  await capture(list, "narrow-list-zen-meters");
  await list.evaluate((root) => { root.style.width = ""; });
  await list.getByRole("button", { name: "Customize", exact: true }).click();
  await list.getByRole("group", { name: "Full list run use style" }).getByRole("button", { name: "Recent trends" }).click();
  await list.locator(".hrq-zen-use .hrq-trend").first().waitFor();
  await list.getByRole("group", { name: "Full list run use style" }).getByRole("button", { name: "On hover" }).click();
  await list.locator(".hrq-zen-use .hrq-math.is-compact").first().waitFor();
  await listZen.getByRole("button", { name: "Text" }).click();
  await list.locator(".hrq-zen-use .hrq-trend").first().waitFor({ state: "detached" });
  await list.getByRole("button", { name: "Done customizing" }).click();
  await page.evaluate(async () => { await window.queueStore.set("display.rail", {}); await window.queueStore.set("display.list", {}); });
  await page.evaluate(() => window.queueStore.set("display.rail", { showTotalBars: false }));
  await rail.getByRole("meter").first().waitFor({ state: "detached" });
  assert.equal(await list.getByRole("meter").count(), 2, "hiding rail bars leaves the full list unchanged");
  await page.evaluate(() => window.queueStore.set("display.rail", { totalScope: "running" }));
  await rail.getByRole("region", { name: "Running tasks resource total" }).waitFor();
  await page.evaluate(() => window.queueStore.set("display.rail", {}));
  await page.evaluate(() => window.queueStore.set("view", { view: "room", where: "both" }));
  await both("room", ".hrq-seg.rest");
  await page.evaluate(() => window.queueStore.set("display.rail", { showTotalBars: false }));
  await rail.getByRole("meter").first().waitFor({ state: "detached" });
  assert.deepEqual(await rail.locator(".hrq-lane-l").allInnerTexts(), ["processors · 12", "memory · 16 GB"], "Room map shows lane capacities when bars are hidden");
  await page.evaluate(() => window.queueStore.set("display.rail", {}));
  // The list's guide covers both bars, and the sentence about holds and free keeps its caution against promising a start.
  const guideOf = (frame) => frame.locator("p", { hasText: "Each bar is this computer" }).innerText();
  assert.equal(
    await guideOf(list),
    "Each bar is this computer: 12 processors and 16 GB. On both bars a block is its run’s ask, or its use when larger, or only its use once its program ended; the line inside shows current use, and an orange end shows use past the ask. On the processors bar a hollow end is asked for but idle, which Infinitary counts as free as far as the computer has those processors idle. Free is what is left after the runs, other apps and what Infinitary keeps back, the empty end of each bar; on the processors bar it counts the free part of the hollow ends too. Infinitary also starts runs in line order, so free room is not a promise to start.",
    "the guide covers both bars",
  );
  // Asked for: the Room map has one waiting row a task, next on top, and totals what every waiting run asks.
  for (const frame of [rail, list]) {
    const waiting = frame.getByRole("region", { name: "Waiting requests" });
    const rows = waiting.locator("button[data-block-key]");
    assert.equal(await rows.count(), 4);
    assert.match(await rows.nth(0).innerText(), /WEB-3/);
    assert.match(await rows.nth(1).innerText(), /QA-12/);
    assert.equal(await waiting.getByRole("button", { name: "2 runs of QA-12" }).count(), 1);
    assert.equal(await waiting.getByRole("group", { name: "Total requested: 11 processors, 15 GB" }).count(), 1);
  }
  // A running run's details offer Open task alone, even when its task has a waiting run.
  await rail.getByRole("button", { name: /^DOC-2\..*Running/ }).last().click();
  await rail.getByRole("dialog").getByRole("button", { name: "Open task" }).waitFor();
  assert.equal(await rail.getByRole("button", { name: /^(Move to front|Raise to #|Make urgent|Already urgent|Skip wait|Hide skip)/ }).count(), 0);
  await page.keyboard.press("Escape");
  await rail.getByRole("region", { name: "Waiting requests" }).getByRole("button", { name: /^QA-12\./ }).first().click();
  await rail.getByRole("button", { name: "Skip wait: QA-12" }).click();
  await rail.getByRole("radio", { name: /Skip the wait for this version only/ }).check();
  await rail.locator(".hrq-cost.over").waitFor();
  await capture(rail, "rail-ask");
  await page.keyboard.press("Escape");

  await list.getByRole("button", { name: /^QA-12\./ }).first().click();
  await list.getByRole("dialog").getByRole("button", { name: "Open task" }).waitFor();
  await capture(list, "details");
  await priorityOrder(list, "list run details");
  await list.getByRole("button", { name: "Skip wait: QA-12" }).click();
  await list.getByRole("radio", { name: /Skip the wait for this version only/ }).check();
  await list.locator(".hrq-cost.over").waitFor();
  await capture(list, "ask-sooner");
  await page.keyboard.press("Escape");

  await rail.getByRole("button", { name: "Choose how often to check" }).click();
  await rail.getByRole("spinbutton").waitFor();
  await capture(rail, "pace");
  await page.keyboard.press("Escape");

  for (const [label, selector] of [["Tiles", ".hrq-tile"], ["Timeline", ".hrq-bk"]]) {
    await rail.getByRole("button", { name: "Choose how runs are shown" }).click();
    const item = rail.getByRole("menuitemradio", { name: label, exact: true });
    await item.waitFor();
    if (label === "Tiles") await capture(rail, "view-menu");
    await item.click();
    await both(label.toLowerCase(), selector);
  }

  // Draw uneven asks in Now / ask, Zen, Timeline and Tiles at every width, in both styles that print numbers
  // beside a meter.
  const checked = await browser.newPage({ viewport: { width: 1200, height: 1200 }, locale: "en-US", timezoneId: "UTC", offline: true });
  checked.setDefaultTimeout(5000);
  checked.on("pageerror", (error) => errors.push(error.message));
  await checked.clock.setFixedTime(new Date("2025-01-01T17:15:00Z"));
  await checked.setContent('<main id="root"></main>');
  await checked.evaluate(() => { window.unevenAsks = true; });
  await checked.addScriptTag({ content: bundle.outputFiles[0].text });
  await checked.locator("#rail").getByRole("button", { name: "Show details" }).click();
  for (const [view, selector] of [["room", ".hrq-matrix"], ["zen", ".hrq-zen-use"], ["timeline", ".hrq-tl"], ["tiles", ".hrq-tiles"]]) {
    // A stacked column holds the four runs; each tile holds one run's two rows.
    const stacked = view === "tiles" ? [2, 2, 2, 2] : [4, 4];
    for (const runDisplay of ["meters", "trends"]) {
      await checked.evaluate(async ([view, runDisplay]) => {
        await window.queueStore.set("view", { view, where: "both" });
        for (const surface of ["rail", "list"]) await window.queueStore.set(`display.${surface}`, { runDisplay, zenUsage: "meters" });
      }, [view, runDisplay]);
      for (const [name, id, width] of [["rail", "#rail", 300], ["list", "#list", 800], ["narrow list", "#list", 500]]) {
        const frame = checked.locator(id);
        await frame.evaluate((root, width) => { root.style.width = `${width}px`; }, width);
        await frame.locator(`${selector} ${runDisplay === "trends" ? ".hrq-trend" : ".hrq-meter"}`).first().waitFor();
        await priorityOrder(frame, `${view} ${name}`);
        if (view !== "timeline") assert.deepEqual(await meters(frame, `${view} ${runDisplay} ${name}`), stacked);
        assert.deepEqual(await numbers(frame, `${view} ${runDisplay} ${name}`), stacked);
      }
    }
  }

  const presence = await browser.newPage({ viewport: { width: 1200, height: 1200 }, offline: true });
  presence.on("pageerror", (error) => errors.push(error.message));
  await presence.setContent('<main id="root"></main>');
  await presence.evaluate(() => { window.emptyQueue = true; window.deferSettings = true; });
  await presence.addScriptTag({ content: bundle.outputFiles[0].text });
  await presence.getByText("Nothing running").first().waitFor();
  assert.deepEqual(await presence.evaluate(() => window.railVisibility), [], "empty rail waits for stored settings");
  await presence.evaluate(() => window.releaseSettings());
  await presence.waitForFunction(() => window.railVisibility.length > 0);
  assert.deepEqual(await presence.evaluate(() => window.railVisibility), [[false, "No heavy runs"]]);
  await presence.close();

  // Memory room beside a computer that is nearly full: other apps pass what is left, no memory is free, the bar stays on
  // one line with its outline ending at the computer, the 1.55 GB past it hanging outside as an orange end, and an Over legend line, and the shortfall is the whole ask.
  async function variant(flags) {
    const found = await browser.newPage({ viewport: { width: 1200, height: 1200 }, locale: "en-US", timezoneId: "UTC", offline: true });
    found.setDefaultTimeout(5000);
    found.on("pageerror", (error) => errors.push(error.message));
    await found.clock.setFixedTime(new Date("2025-01-01T17:15:00Z"));
    await found.setContent('<main id="root"></main>');
    await found.evaluate((flags) => Object.assign(window, flags), flags);
    await found.addScriptTag({ content: bundle.outputFiles[0].text });
    await found.evaluate(() => window.queueStore.set("view", { view: "room", where: "both" }));
    await found.locator("#rail").getByRole("button", { name: "Show details" }).click();
    return found;
  }
  const crowded = await variant({ memoryUsedGb: 15.75 });
  for (const [id, frame] of [["rail", crowded.locator("#rail")], ["list", crowded.locator("#list")]]) {
    await frame.locator(".hrq-seg.other").first().waitFor();
    await memoryBar(frame, `crowded ${id}`, { heading: "0 GB free for runs", other: "8.15", free: null, over: { capacity: 16, scale: 17.55 } });
    const capKey = frame.locator(".hrq-cap-key");
    assert.equal(await capKey.count(), 1, `crowded ${id} over legend`);
    assert.equal(
      (await capKey.innerText()).replace(/\s+/g, " ").trim(),
      id === "rail"
        ? "Over 16 GB by 1.55 GB: held + other apps"
        : "Memory held by runs plus other apps reach 17.55 GB, 1.55 GB more than this computer’s 16 GB (15.75 GB in use).",
      `crowded ${id} over legend text`,
    );
    assert.equal(await renderedLines(capKey), 1, `crowded ${id} over legend stays on one line`);
    await frame.getByRole("button", { name: /^QA-12\..*Waiting for/ }).first().click();
    const mem = frame.getByRole("dialog").locator(".hrq-mem");
    await mem.waitFor();
    assert.match(await mem.locator(".hrq-mem-h").innerText(), /^Memory now\s+4 GB short$/);
    assert.equal(await mem.locator(".hrq-mem-over").count(), 1);
    await crowded.keyboard.press("Escape");
  }

  // With Running only total scope the header hides computer capacity, so lane labels append · cap and widen on the full list.
  const runningOnly = await variant({});
  await runningOnly.evaluate(async () => {
    for (const surface of ["rail", "list"]) await window.queueStore.set(`display.${surface}`, { totalScope: "running" });
  });
  for (const [id, frame] of [["rail", runningOnly.locator("#rail")], ["list", runningOnly.locator("#list")]]) {
    await frame.locator(".hrq-lane.has-cap").first().waitFor();
    assert.deepEqual(await frame.locator(".hrq-lane-l").allInnerTexts(), ["processors · 12", "memory · 16 GB"], `running only ${id} lane labels`);
    assert.equal(await frame.locator(".hrq-lane.has-cap").count(), 2, `running only ${id} has-cap on both lanes`);
    if (id === "list") {
      const [col, lefts] = await frame.locator(".hrq-lane").evaluateAll((lanes) => [
        getComputedStyle(lanes[0]).gridTemplateColumns.split(" ")[0],
        lanes.map((lane) => Math.round(lane.querySelector(".hrq-bar").getBoundingClientRect().left)),
      ]);
      assert.equal(col, "112px", "running only list widens label column to 112px");
      assert.equal(lefts[0], lefts[1], "running only list keeps both bars aligned");
    }
  }

  // A total that is not a whole number of GB prints two decimals on "free for runs"; it must stay inside the lane's last column.
  const odd = await variant({ totalGb: 15.38 });
  for (const [id, frame] of [["rail", odd.locator("#rail")], ["list", odd.locator("#list")]]) {
    await frame.locator(".hrq-seg.other").first().waitFor();
    const lane = frame.locator(".hrq-lane").nth(1);
    const summary = lane.locator(".hrq-lane-s");
    assert.equal(await summary.innerText(), "0.64 GB free for runs", `odd ${id} heading`);
    const fits = () => summary.evaluate((el) => {
      const own = el.getBoundingClientRect();
      const box = el.parentElement.getBoundingClientRect();
      return el.scrollWidth <= el.clientWidth && own.right <= box.right + 0.5 && own.left >= box.left - 0.5;
    });
    assert.ok(await fits(), `odd ${id} heading fits its column`);
    await summary.evaluate((el) => { el.textContent = "100.52 GB free for runs"; });
    assert.ok(await fits(), `odd ${id} longest heading fits its column`);
  }

  // Free memory must not depend on the Ended runs setting: with the ended run hidden, the 0.4 GB it still uses moves
  // into other apps and free and the shortfall read as before.
  const hiding = await variant({});
  await hiding.evaluate(async () => {
    for (const surface of ["rail", "list"]) await window.queueStore.set(`display.${surface}`, { showEnded: false });
  });
  for (const [id, frame] of [["rail", hiding.locator("#rail")], ["list", hiding.locator("#list")]]) {
    await frame.getByRole("button", { name: /^UI-5\./ }).first().waitFor({ state: "detached" });
    // The 0.1 processors the ended run still uses move into other apps; free is the same.
    await processorBar(frame, `ended hidden ${id}`, { heading: "3.36 free for runs", other: "2.2", free: "3.36", gap: "2.46", hollow: "0.9", label: id === "rail" ? "other" : "other apps", widths: false });
    await memoryBar(frame, `ended hidden ${id}`, { heading: "1.2 GB free for runs", other: "4.2", free: "1.2" });
    assert.equal(await frame.getByRole("button", { name: /^UI-5\./ }).count(), 0, `${id} hides the ended run`);
    await frame.getByRole("button", { name: /^QA-12\..*Waiting for/ }).first().click();
    const mem = frame.getByRole("dialog").locator(".hrq-mem");
    await mem.waitFor();
    assert.match(await mem.locator(".hrq-mem-h").innerText(), /^Memory now\s+2\.8 GB short$/, `${id} shortfall with the ended run hidden`);
    await hiding.keyboard.press("Escape");
  }

  // With 9.4 GB in use, other apps are 1.8 GB and 3.2 GB are free for runs: the 2 GB ask fits and the 4 GB ask is short.
  const easy = await variant({ memoryUsedGb: 9.4 });
  for (const [id, frame] of [["rail", easy.locator("#rail")], ["list", easy.locator("#list")]]) {
    await frame.locator(".hrq-seg.other").first().waitFor();
    await memoryNow(frame, `easy ${id} short`, { index: 0, heading: "0\\.8 GB short", key: /QA-12 needs 4 GB\s+reserved 1\.6 GB/ });
    await easy.keyboard.press("Escape");
    await memoryNow(frame, `easy ${id} fits`, { index: 1, heading: "fits now", key: /QA-12 needs 2 GB\s+reserved 1\.6 GB/ });
    await easy.keyboard.press("Escape");
  }

  // The skip note blames asks past the computer. With the skipped run asking for 4 GB the asks total 14 of 16 GB, and
  // other apps fill the rest of the memory, so no ask passes the computer and no note is drawn.
  const roomy = await variant({ skippedWait: true, skippedAsk: 4, memoryUsedGb: 15.75 });
  for (const [id, frame] of [["rail", roomy.locator("#rail")], ["list", roomy.locator("#list")]]) {
    await frame.locator(".hrq-seg.other").first().waitFor();
    assert.equal(await frame.locator(".hrq-lane").nth(1).locator(".hrq-lane-s").innerText(), "0 GB free for runs", `${id} nothing is free`);
    assert.equal(await frame.locator(".hrq-skip-note").count(), 0, `${id} skip note stays out when only other apps fill memory`);
  }

  // Without every CPU reading the processors bar keeps what it drew before: the asks and a "no reading" block, headed
  // with the asks' share, and no other apps or free, and the details do not mention them.
  async function processorFallback(frame, name) {
    const lane = frame.locator(".hrq-lane").nth(0);
    assert.equal(await lane.locator(".hrq-lane-s").innerText(), "7 of 12", `${name} processors heading`);
    assert.equal(await lane.locator(".hrq-seg.other").count(), 0, `${name} other apps`);
    assert.equal(await lane.locator(".hrq-seg.rest").count(), 1, `${name} no reading block`);
    assert.equal(await lane.locator(".hrq-seg.rest").innerText(), "no reading", `${name} fallback label`);
    assert.equal(await lane.locator(".hrq-seg.rest").getAttribute("aria-label"), "No reading of the other processors", name);
    await lane.locator(".hrq-seg.rest").hover();
    assert.match(await frame.getByRole("status").innerText(), /^No reading\s+5 processors of this computer’s 12 processors not asked for/, name);
    await frame.page().mouse.move(0, 0);
  }

  // A run without a resident reading leaves other apps unknown, so the bar and the details draw no memory room.
  const unread = await variant({ missingReading: true });
  for (const [id, frame] of [["rail", unread.locator("#rail")], ["list", unread.locator("#list")]]) {
    await frame.locator(".hrq-seg.rest").first().waitFor();
    const lane = frame.locator(".hrq-lane").nth(1);
    assert.equal(await lane.locator(".hrq-lane-s").innerText(), "10 GB of 16 GB", id);
    assert.equal(await lane.locator(".hrq-seg.other").count(), 0);
    assert.equal(await lane.locator(".hrq-seg.rest").innerText(), "no reading");
    // The run has no CPU reading either, so the processors bar keeps its fallback too.
    await processorFallback(frame, `no run reading ${id}`);
    await frame.getByRole("button", { name: /^QA-12\..*Waiting for/ }).first().click();
    await frame.getByRole("dialog").waitFor();
    assert.equal(await frame.locator(".hrq-mem").count(), 0, id);
    await unread.keyboard.press("Escape");
  }

  // Asked for: "no reading" is for a reading that has not come yet. A system that never gives them keeps the old label.
  const without = await variant({ givesNoReadings: true });
  for (const [id, frame] of [["rail", without.locator("#rail")], ["list", without.locator("#list")]]) {
    for (const [index, field] of [[0, "processors"], [1, "memory"]]) {
      const rest = frame.locator(".hrq-lane").nth(index).locator(".hrq-seg.rest");
      await rest.getByText("not asked for", { exact: true }).waitFor();
      assert.equal(await rest.getAttribute("aria-label"), `Not asked for by running ${field}`, id);
      await rest.hover();
      assert.match(await frame.getByRole("status").innerText(), /^Not asked for\s/, `${id} ${field} details`);
      await without.mouse.move(0, 0);
    }
  }

  // One run's CPU reading, or the computer's CPU in use, is missing while every memory reading is here: the processors
  // bar falls back alone and the memory bar keeps its room. A missing reading is never read as zero, which would make
  // other apps or free look larger. The list's guide then explains asks for the processors bar and holds for memory.
  for (const [what, flags] of [["a run's CPU", { missingCpu: true }], ["the computer's CPU in use", { idleFraction: null }]]) {
    const partial = await variant(flags);
    for (const [id, frame] of [["rail", partial.locator("#rail")], ["list", partial.locator("#list")]]) {
      await frame.locator(".hrq-seg.other").first().waitFor();
      await processorFallback(frame, `no ${what} ${id}`);
      await memoryBar(frame, `no ${what} ${id}`, { heading: "1.2 GB free for runs", other: "3.8", free: "1.2" });
    }
    // Under Running only when one bar falls back, both lanes keep has-cap so the bars stay aligned while only the room lane appends · cap.
    await partial.evaluate(async () => {
      await window.queueStore.set("display.list", { totalScope: "running" });
    });
    const partialList = partial.locator("#list");
    await partialList.locator(".hrq-lane.has-cap").first().waitFor();
    assert.deepEqual(await partialList.locator(".hrq-lane-l").allInnerTexts(), ["processors", "memory · 16 GB"], `no ${what} running only labels`);
    assert.equal(await partialList.locator(".hrq-lane.has-cap").count(), 2, `no ${what} running only applies has-cap to both lanes`);
    const lefts = await partialList.locator(".hrq-lane .hrq-bar").evaluateAll((bars) => bars.map((bar) => Math.round(bar.getBoundingClientRect().left)));
    assert.equal(lefts[0], lefts[1], `no ${what} running only keeps both bars aligned`);
    assert.equal(
      await guideOf(partial.locator("#list")),
      "Each bar is this computer: 12 processors and 16 GB. On the processors bar a block’s length is what its run asked for, and the line inside shows current use. On the memory bar a block is its run’s ask, or its use when larger, or only its use once its program ended; the line inside shows current use, and an orange end shows use past the ask. Free is what is left after the runs, other apps and what Infinitary keeps back, the empty end of the memory bar. Infinitary also starts runs in line order, so free room is not a promise to start.",
      `guide without ${what}`,
    );
  }
  assert.equal(
    await guideOf(unread.locator("#list")),
    "Each bar is this computer: 12 processors and 16 GB. A block’s length is what its run asked for, and the line inside shows current use.",
    "the guide keeps its old words when neither bar has room",
  );

  // Other apps shrink to "other" and then to no label as their block narrows: 0.3 of 12 processors is too narrow for either.
  const sliver = await variant({ idleFraction: 0.5 });
  for (const [id, frame] of [["rail", sliver.locator("#rail")], ["list", sliver.locator("#list")]]) {
    await frame.locator(".hrq-seg.other").first().waitFor();
    const other = frame.locator(".hrq-lane").nth(0).locator(".hrq-seg.other");
    assert.equal(await frame.locator(".hrq-lane").nth(0).locator(".hrq-lane-s").innerText(), "4.8 free for runs", id);
    assert.equal(await other.evaluate((el) => el.dataset.mute ?? "none"), "true", `${id} no label fits a 0.3 block`);
    assert.equal(await other.evaluate((el) => getComputedStyle(el).color === "rgba(0, 0, 0, 0)"), true, `${id} the label is not drawn`);
    // The block still names itself to a screen reader and on hover.
    assert.equal(await other.getAttribute("aria-label"), "Other apps: 0.3 processors in use outside the running heavy runs");
  }

  // QA-12 asks from its waiting runs, never from a run of it that is already going.
  const beside = await browser.newPage({ viewport: { width: 1200, height: 1200 }, locale: "en-US", timezoneId: "UTC", offline: true });
  beside.setDefaultTimeout(5000);
  beside.on("pageerror", (error) => errors.push(error.message));
  await beside.clock.setFixedTime(new Date("2025-01-01T17:15:00Z"));
  await beside.setContent('<main id="root"></main>');
  await beside.evaluate(() => { window.runningBesideWait = true; });
  await beside.addScriptTag({ content: bundle.outputFiles[0].text });
  await beside.evaluate(() => window.queueStore.set("view", { view: "room", where: "both" }));
  const side = beside.locator("#rail");
  await side.getByRole("button", { name: "Show details" }).click();
  await side.getByRole("button", { name: /^QA-12\..*Running/ }).last().click();
  await side.getByRole("dialog").getByRole("button", { name: "Open task" }).waitFor();
  assert.equal(await side.getByRole("button", { name: /^(Move to front|Raise to #|Make urgent|Already urgent|Skip wait|Hide skip)/ }).count(), 0);
  await beside.keyboard.press("Escape");
  await side.getByRole("region", { name: "Waiting requests" }).getByRole("button", { name: /^QA-12\./ }).first().click();
  // With QA-12 also running (holding 2 GB), urgent WEB-3 stays ahead at priority 0, while Move to front still shows.
  await side.getByRole("button", { name: "Move to front: QA-12" }).waitFor();
  await side.getByRole("button", { name: "Skip wait: QA-12" }).waitFor();
  // A run that started by skipping the wait carries a neutral mark: on the rail beside its key, in the full list with
  // words after its name. Runs started on capacity or on an idle computer carry nothing.
  const skipPage = await browser.newPage({ viewport: { width: 1200, height: 1200 }, deviceScaleFactor: 2, locale: "en-US", timezoneId: "UTC", offline: true });
  skipPage.setDefaultTimeout(5000);
  skipPage.on("pageerror", (error) => errors.push(error.message));
  await skipPage.clock.setFixedTime(new Date("2025-01-01T17:15:00Z"));
  await skipPage.setContent('<main id="root"></main>');
  await skipPage.evaluate(() => { window.skippedWait = true; });
  await skipPage.addScriptTag({ content: bundle.outputFiles[0].text });
  await skipPage.evaluate(() => window.queueStore.set("view", { view: "room", where: "both" }));
  const skipRail = skipPage.locator("#rail");
  const skipList = skipPage.locator("#list");
  await skipRail.getByRole("button", { name: "Show details" }).click();
  await skipRail.locator(".hrq-matrix .hrq-rrow").first().waitFor();
  await skipList.locator(".hrq-matrix .hrq-rrow").first().waitFor();
  const muted = await skipRail.locator(".hrq-lane-l").first().evaluate((el) => getComputedStyle(el).color);
  for (const [name, frame] of [["rail", skipRail], ["list", skipList]]) {
    const rows = frame.locator(".hrq-matrix .hrq-rrow");
    assert.equal(await rows.locator(".hrq-skip").count(), 1, `${name}: one run skipped the wait`);
    const row = rows.filter({ has: skipPage.locator(".hrq-skip") });
    assert.match(await row.innerText(), /^REL-1/);
    assert.equal(await row.locator(".hrq-skip").getAttribute("title"), "Started by skipping the wait");
    assert.match(await row.getAttribute("aria-label"), /Started by skipping the wait/);
    assert.equal(await row.locator(".hrq-skip").evaluate((el) => getComputedStyle(el).color), muted, `${name}: the mark is neutral grey`);
    // The rail has room for the mark alone; the full list adds the words after the task name.
    const words = await row.locator(".hrq-skip-words").isVisible();
    assert.equal(words, name === "list", `${name}: words after the name`);
    if (name === "list") {
      const [title, mark] = await Promise.all([row.locator(".hrq-rrow-name"), row.locator(".hrq-skip")].map((part) => part.boundingBox()));
      assert.ok(mark.x >= title.x + title.width - 1, "the mark follows the task name");
    }
    assert.equal(await frame.locator(".hrq-skip-note").innerText(), "Asks pass this computer’s memory because REL-1 skipped the wait.");
    assert.equal(await frame.locator(".hrq-skip-note").evaluate((el) => getComputedStyle(el).color), muted, `${name}: the note is muted`);
    // The named key reads as a key, brighter than the muted sentence around it.
    assert.equal(await frame.locator(".hrq-skip-note .hrq-key").innerText(), "REL-1");
    assert.notEqual(await frame.locator(".hrq-skip-note .hrq-key").evaluate((el) => getComputedStyle(el).color), muted, `${name}: the key is brighter than the note`);
    // Urgency stays the double arrow's; the mark adds nothing to the legend.
    assert.deepEqual(await frame.locator(".hrq-legend").allInnerTexts(), name === "list" ? ["Hover over a run for details; click to keep them open."] : []);
  }
  await capture(skipRail, "rail-skipped", skipPage);
  await capture(skipList, "list-skipped", skipPage);
  await skipList.getByRole("button", { name: /^REL-1\..*Running/ }).first().click();
  const started = skipList.getByRole("dialog");
  await started.getByText("by skipping the wait, at 5:11 PM").waitFor();
  assert.equal(await started.locator("dt", { hasText: "Started" }).count(), 1);
  await capture(skipList, "skipped-details", skipPage);
  await skipPage.keyboard.press("Escape");

  // A long task name and an urgent task do not push the mark out of its row or recolour it, in the full list at its
  // wide and narrow widths and on the rail.
  const edge = await browser.newPage({ viewport: { width: 1200, height: 1200 }, deviceScaleFactor: 2, locale: "en-US", timezoneId: "UTC", offline: true });
  edge.setDefaultTimeout(5000);
  edge.on("pageerror", (error) => errors.push(error.message));
  await edge.clock.setFixedTime(new Date("2025-01-01T17:15:00Z"));
  await edge.setContent('<main id="root"></main>');
  await edge.evaluate(() => { window.skippedWait = "urgent-long"; });
  await edge.addScriptTag({ content: bundle.outputFiles[0].text });
  await edge.evaluate(() => window.queueStore.set("view", { view: "room", where: "both" }));
  await edge.locator("#rail").getByRole("button", { name: "Show details" }).click();
  for (const [name, id, width] of [["rail", "#rail", 300], ["list", "#list", 800], ["narrow list", "#list", 500]]) {
    const frame = edge.locator(id);
    await frame.evaluate((root, width) => { root.style.width = `${width}px`; }, width);
    const row = frame.locator(".hrq-matrix .hrq-rrow").filter({ has: edge.locator(".hrq-skip") });
    await row.waitFor();
    const [pid, mark, key] = await Promise.all([".hrq-rrow-pid", ".hrq-skip", ".hrq-key"].map((part) => row.locator(part).first().boundingBox()));
    assert.ok(mark.x >= pid.x - 0.5 && mark.x + mark.width <= pid.x + pid.width + 0.5, `${name}: the mark stays inside its row's task column`);
    assert.ok(mark.x >= key.x + key.width - 0.5, `${name}: the mark follows the key`);
    assert.equal(await row.locator(".hrq-skip-words").isVisible(), name === "list", `${name}: words only where the card is wide`);
    assert.equal(await row.locator(".hrq-skip").evaluate((el) => getComputedStyle(el).color), await frame.locator(".hrq-lane-l").first().evaluate((el) => getComputedStyle(el).color), `${name}: the mark stays grey on an urgent task`);
    // Where marks fit, the urgent task still shows its own double arrow, and the legend is unchanged.
    assert.equal(await row.locator(".hrq-rrow-prio").isVisible(), name !== "rail", `${name}: the priority mark remains visible on the full list`);
    if (name === "list") assert.equal(await frame.locator(".hrq-legend").innerText(), "Hover over a run for details; click to keep them open.");
    await capture(frame, `${name.replace(" ", "-")}-skipped-urgent-long`, edge);
  }

  // HERQ-108 follow-focus. QA is the focused project and QA-12 is on screen: other projects' runs are grey and faint, the box
  // above Running counts the project's runs, and QA-12's rows carry the edge, Finished rows included.
  const following = await browser.newPage({ viewport: { width: 1200, height: 1200 }, deviceScaleFactor: 2, locale: "en-US", timezoneId: "UTC", offline: true });
  following.setDefaultTimeout(5000);
  following.on("pageerror", (error) => errors.push(error.message));
  await following.clock.setFixedTime(new Date("2025-01-01T17:15:00Z"));
  await following.setContent('<main id="root"></main>');
  await following.evaluate(() => Object.assign(window, { focusDemo: true, finishedRuns: "all", focusedProject: "project-QA", shownTask: "QA-12" }));
  await following.addScriptTag({ content: bundle.outputFiles[0].text });
  await following.evaluate(() => window.queueStore.set("view", { view: "room", where: "both" }));
  const followRail = following.locator("#rail");
  const followList = following.locator("#list");
  await followRail.getByRole("button", { name: "Show details" }).click();
  await following.evaluate(async () => {
    for (const surface of ["rail", "list"]) await window.queueStore.set(`display.${surface}`, { showFinished: true });
  });
  await followRail.locator(".hrq-focus").waitFor();
  await followList.locator(".hrq-focus").waitFor();
  assert.equal((await followRail.locator(".hrq-focus").innerText()).replace(/\s+/g, " "), "Focused on QA · 4 of 8 runs Show all");
  await capture(followRail, "rail-focus", following);
  // The full list's Finished section holds 23 rows, so its picture ends under the last row that fits in 1000 px.
  const card = await followList.boundingBox();
  const rows = await followList.locator(".hrq-fin-row").evaluateAll((rows) => rows.map((row) => {
    const rect = row.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom };
  }));
  const last = rows.findLastIndex((row) => row.bottom <= card.y + 1000);
  // Half the gap to the next row, so the last row keeps the room under it that it has between rows.
  const height = card.height <= 1000 ? card.height : (rows[last].bottom + (rows[last + 1]?.top ?? rows[last].bottom)) / 2 - card.y;
  await following.mouse.move(0, 0);
  const top = await following.screenshot({ animations: "disabled", omitBackground: true, clip: { ...card, height } });
  pictures.set("list-focus.webp", execFileSync("magick", ["png:-", "-strip", "-define", "webp:lossless=true", "webp:-"], { input: top }));
  for (const [name, frame] of [["rail", followRail], ["list", followList]]) {
    await frame.locator(".hrq-fin-row").first().click();
    await frame.locator(".hrq-tip.pin").waitFor();
    await priorityOrder(frame, `${name} finished details`);
    await following.keyboard.press("Escape");
  }

  // How far back. A 24 h window on both surfaces: the rail still draws its newest three, the full list draws one
  // row per task with the newest runs of one task open under it, and the rail's menu has the setting under the switch.
  const reaching = await browser.newPage({ viewport: { width: 1200, height: 1500 }, deviceScaleFactor: 2, locale: "en-US", timezoneId: "UTC", offline: true });
  reaching.setDefaultTimeout(5000);
  reaching.on("pageerror", (error) => errors.push(error.message));
  await reaching.clock.setFixedTime(new Date("2025-01-01T17:15:00Z"));
  await reaching.setContent('<main id="root"></main>');
  await reaching.evaluate(() => Object.assign(window, { finishedRuns: "reach" }));
  await reaching.addScriptTag({ content: bundle.outputFiles[0].text });
  await reaching.evaluate(() => window.queueStore.set("view", { view: "room", where: "both" }));
  const reachRail = reaching.locator("#rail");
  const reachList = reaching.locator("#list");
  await reachRail.getByRole("button", { name: "Show details" }).click();
  await reaching.evaluate(async () => {
    for (const surface of ["rail", "list"]) await window.queueStore.set(`display.${surface}`, { showFinished: true, finishedWindow: "24h" });
  });
  await reachList.locator(".hrq-fin-grp").first().waitFor();
  assert.equal((await reachRail.locator(".hrq-fin .hrq-sec-head").innerText()).replace(/\s+/g, " "), "FINISHED 53 · last 24 hours");
  assert.equal((await reachList.locator(".hrq-fin .hrq-sec-head").innerText()).replace(/\s+/g, " "), "FINISHED 53 · last 24 hours");
  await reachRail.getByRole("button", { name: "Choose how runs are shown" }).click();
  await reachRail.getByRole("tab", { name: "Rail" }).click();
  await reachRail.getByText("How far back").waitFor();
  await reaching.mouse.move(0, 0);
  pictures.set("rail-reach-menu.webp", execFileSync("magick", ["png:-", "-strip", "-define", "webp:lossless=true", "webp:-"], { input: await reachRail.screenshot({ animations: "disabled", omitBackground: true }) }));
  await reaching.keyboard.press("Escape");
  await reachList.locator(".hrq-fin-grp").nth(1).click();
  await reaching.mouse.move(0, 0);
  const reachCard = await reachList.boundingBox();
  const reachFrom = (await reachList.locator(".hrq-fin").boundingBox()).y - 8;
  const reachTop = await reaching.screenshot({ animations: "disabled", omitBackground: true, clip: { ...reachCard, y: reachFrom, height: reachCard.y + reachCard.height - reachFrom } });
  pictures.set("list-reach.webp", execFileSync("magick", ["png:-", "-strip", "-define", "webp:lossless=true", "webp:-"], { input: reachTop }));

  assert.deepEqual(errors, []);
  assert.deepEqual(uneven, [], "Meters in one column differ in length");
  assert.deepEqual(unaligned, [], "Numbers in one column print other than one decimal or do not line up");

  await mkdir(output);
  for (const [name, bytes] of pictures) {
    await writeFile(join(output, name), bytes);
    console.log(`${name} (${bytes.length} bytes)`);
  }
} finally {
  await browser.close();
}
