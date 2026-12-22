import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";

// Asked for: while the panel is folded on the rail it calls rail.summarize with the running count, then the waiting
// count (strong once the longest wait passes 10 minutes), in words short enough that both fit beside the header's
// buttons ("2 run · 0 wait"), and no longest wait; for two minutes after a run starts having waited a minute, a line
// led by its task key comes first; "Can't read runs" stays; nothing changes while it is open.
// Drives the real Panel with a recording rail on a fake clock. The host's folded header is not run: the strip drawn
// from the recorded parts is a stand-in laid out as the host lays it out, so it shows which parts fit, not how the
// host animates them.
// Usage: node folded.mjs [pictures-dir]; BASELINE=<copy of the panel before the change> also compares the open panel.
const pictures = process.argv[2] && resolve(process.argv[2]);
if (pictures) mkdirSync(pictures);
const root = join(import.meta.dirname, "..", "..");

async function bundle(panelRoot) {
  const result = await build({
    absWorkingDir: import.meta.dirname,
    stdin: { sourcefile: "folded.jsx", resolveDir: import.meta.dirname, loader: "jsx", contents: `
      import { createRoot } from "react-dom/client";
      import Panel from ${JSON.stringify(join(panelRoot, "panel.tsx"))};
      import { LINE_KEY } from ${JSON.stringify(join(panelRoot, "line.ts"))};
      import frame from "./frame.css";
      import inter from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2";
      import mono from "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2";

      const GB = 2 ** 30;
      const tasks = ["APP-7", "DOC-2", "QA-12", "WEB-3"].map((key, i) =>
        ({ id: key, key, title: "Check the sample project " + i, shortTitle: "Check " + i, priority: 2, status: "active" }));
      const saved = new Map();
      const listeners = new Set();
      const store = {
        async get(key) { return saved.get(key); },
        async set(key, value) { saved.set(key, value); for (const notify of listeners) notify(key); },
        subscribe(notify) { listeners.add(notify); return () => listeners.delete(notify); },
      };
      const resources = new Set();
      let used = 8 * GB;
      const current = () => ({ computers: [{ computerId: null, reading: { status: "fresh", memoryUsedBytes: used,
        observation: { cpu: { logicalCpus: 12, idleFraction: 0.5 }, memory: { totalBytes: 16 * GB } } } }] });
      const reads = {
        subscribe(name, args, receive) {
          if (name === "computers.resources") { resources.add(args); args(current()); return () => resources.delete(args); }
          // The whole board is asked for with the listener second.
          if (name === "tasks.board") (receive ?? args)({ tasks });
          return () => {};
        },
      };
      let refuses = false;
      const invoke = async (name) => {
        if (refuses) throw new Error("the background process has ended");
        return name === "supported" ? false : saved.get(LINE_KEY);
      };
      const calls = [];
      const rail = (collapsed) => ({ collapsed, show: () => {}, summarize: (parts) => calls.push(parts) });
      const props = { store, reads, invoke, point: {}, asks: { subscribe: () => () => {} }, cards: { emit: () => {} } };
      const styles = document.createElement("style");
      styles.textContent = frame;
      document.head.append(styles);
      const host = document.getElementById("root");
      const body = document.createElement("section");
      host.append(body);
      const mount = createRoot(body);
      window.lab = {
        draw: (collapsed) => mount.render(<Panel {...props} rail={rail(collapsed)} />),
        line: (runs) => store.set(LINE_KEY, { at: Date.now(), runs }),
        stop: () => { refuses = true; },
        unreadable: () => store.set(LINE_KEY, { at: Date.now(), unreadable: true }),
        // A new computer reading redraws the panel, as it does every few seconds while runs exist.
        read: () => { used += GB / 8; for (const receive of resources) receive(current()); },
        calls: () => calls.at(-1) ?? null,
        count: () => calls.length,
        html: () => body.innerHTML,
        fonts: async () => {
          document.fonts.add(await new FontFace("Inter", \`url(\${inter})\`, { weight: "100 900" }).load());
          document.fonts.add(await new FontFace("JetBrains Mono", \`url(\${mono})\`).load());
        },
        gb: GB,
      };
    ` },
    bundle: true,
    write: false,
    jsx: "automatic",
    loader: { ".css": "text", ".woff2": "dataurl" },
    nodePaths: [join(import.meta.dirname, "node_modules")],
    alias: { "@infinitary/ui": join(import.meta.dirname, "ui.jsx"), react: join(import.meta.dirname, "node_modules/react") },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  return result.outputFiles[0].text;
}

const MIN = 60_000;
// A rail is a fifth of the window and never under 300 px; 349 px is the rail of a window about 1745 px wide.
const RAIL = 349;
const NARROWEST = 300;
const browser = await chromium.launch();
try {
  const open = async (panelRoot, collapsed) => {
    const page = await browser.newPage({ viewport: { width: 760, height: 520 }, deviceScaleFactor: 2, offline: true });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // Paused, so the clock moves only when a step moves it.
    await page.clock.install({ time: new Date("2026-12-18T09:29:50.000Z") });
    await page.clock.pauseAt(new Date("2026-12-18T09:30:00.000Z"));
    await page.setContent('<main id="root"></main>');
    await page.addScriptTag({ content: await bundle(panelRoot) });
    await page.evaluate(() => lab.fonts());
    await page.evaluate((folded) => lab.draw(folded), collapsed);
    return { page, errors };
  };
  // Real time lets saved readings and React's own scheduler finish; the paused clock does not move meanwhile.
  const settle = async (page, ms = 0) => {
    if (ms) await page.clock.runFor(ms);
    await page.waitForTimeout(60);
  };
  const runs = (page, wanted) => page.evaluate((spec) => {
    const at = Date.now();
    const demand = { cpu: 2, memoryBytes: 2 * lab.gb };
    lab.line(spec.map(([id, taskId, state, ago, waited]) => state === "waiting"
      ? { id, taskId, state, joined: at - ago, demand }
      : { id, taskId, state, joined: at - ago - waited, admitted: at - ago, demand }));
  }, wanted);
  const said = (page) => page.evaluate(() => lab.calls());

  // A stand-in for the host's collapsed panel header, drawn from the recorded parts only, laid out as the host lays it
  // out (SidePanelChrome): the panel is the rail less 12 px each side; the header has 16 px before the title, 8 px
  // after the collapse button and 8 px gaps; the uppercase 11 px title, tracked 0.09em; the summary's room; the 24 px
  // list button and the 24 px collapse button. Like the host (SaidParts), without a line it draws whole parts in
  // order, never an onRest part, measured in 11 px mono with a dot of "·" and 4 px each side between two of them, and
  // leaves out the first part that does not fit with every part after it; with a line, the line takes the title's
  // place, every part not said on rest is drawn whole and the line takes the cut. The title is set in Inter, a little
  // wider than the host's own face, so the room here errs small.
  async function strip(page, name, rail = RAIL) {
    const drawn = await page.evaluate((railWidth) => {
      document.getElementById("strip")?.remove();
      const parts = lab.calls() ?? [];
      const texts = parts.filter((part) => "text" in part);
      const line = parts.find((part) => "line" in part);
      const strip = document.createElement("div");
      strip.id = "strip";
      strip.style.cssText = `box-sizing:border-box;width:${railWidth}px;padding:0 12px;margin:8px 0;background:#0a0e18`;
      const header = document.createElement("header");
      header.style.cssText = "display:flex;align-items:center;gap:8px;padding:8px 8px 8px 16px;color:#98a5bf";
      const compact = document.createElement("span");
      const summary = document.createElement("span");
      summary.style.cssText = "font:11px 'JetBrains Mono',monospace;color:#8190ae;white-space:nowrap";
      const button = (mark) => {
        const box = document.createElement("span");
        box.style.cssText = "flex:none;box-sizing:border-box;width:24px;height:24px;display:inline-grid;place-items:center;border:1px solid #303d5c;border-radius:12px;font:11px monospace;color:#8190ae";
        box.textContent = mark;
        return box;
      };
      if (line) {
        compact.style.cssText = "display:flex;align-items:center;gap:8px;min-width:0;flex:1";
        const dot = document.createElement("i");
        dot.style.cssText = "width:8px;height:8px;border-radius:4px;background:#4cc38a;flex:none";
        const lead = document.createElement("span");
        lead.style.cssText = "font:11px 'JetBrains Mono',monospace;color:#e6e9ef;flex:none";
        lead.textContent = line.lead;
        const words = document.createElement("span");
        words.style.cssText = "font:12.5px Inter,sans-serif;color:#e6e9ef;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
        words.textContent = line.line;
        summary.style.flex = "none";
        compact.append(dot, lead, words, summary);
        header.append(compact);
      } else {
        compact.style.cssText = "min-width:0;flex:1;overflow-x:clip;text-overflow:ellipsis;white-space:nowrap;text-align:end";
        const title = document.createElement("span");
        title.style.cssText = "font:500 11px Inter,sans-serif;letter-spacing:0.09em;text-transform:uppercase;white-space:nowrap";
        title.textContent = "Heavy-run queue";
        compact.append(summary);
        header.append(title, compact);
      }
      header.append(button("≡"), button("^"));
      strip.append(header);
      document.body.prepend(strip);
      const measure = document.createElement("canvas").getContext("2d");
      measure.font = "11px 'JetBrains Mono', monospace";
      const wide = (text) => measure.measureText(text).width;
      const dot = wide("·") + 8;
      const room = compact.clientWidth;
      const shown = new Set();
      let used = null;
      for (const [i, part] of texts.entries()) {
        if (part.onRest) continue;
        if (line) { shown.add(i); continue; }
        const next = used === null ? wide(part.text) : used + dot + wide(part.text);
        if (used !== null && next > room + 0.5) break;
        used = next;
        shown.add(i);
      }
      for (const [i, part] of texts.entries()) {
        if (!shown.has(i)) continue;
        if (summary.childNodes.length) {
          const between = document.createElement("span");
          between.style.margin = "0 4px";
          between.textContent = "·";
          summary.append(between);
        }
        const piece = document.createElement(part.strong ? "b" : "span");
        if (part.strong) piece.style.cssText = "font-weight:inherit;color:#e9edf7";
        piece.textContent = part.text;
        summary.append(piece);
      }
      return texts.filter((_, i) => shown.has(i)).map((part) => part.text);
    }, rail);
    if (pictures) await page.locator("#strip").screenshot({ path: join(pictures, `${name}.png`) });
    return drawn;
  }

  // Folded: counts and the strong rule.
  const folded = await open(root, true);
  const { page } = folded;
  await runs(page, [["r1", "APP-7", "running", 20 * MIN, 0], ["r2", "DOC-2", "running", 5 * MIN, 0],
    ["w1", "QA-12", "waiting", 9 * MIN + 30_000], ["w2", "QA-12", "waiting", 4 * MIN], ["w3", "WEB-3", "waiting", 1 * MIN]]);
  await settle(page);
  assert.deepEqual(await said(page), [{ text: "2 run" }, { text: "3 wait" }]);
  assert.deepEqual(await strip(page, "folded-waiting"), ["2 run", "3 wait"], "both counts are drawn whole beside the buttons");
  assert.equal((await strip(page, "folded-waiting-300", NARROWEST))[0], "2 run", "on the narrowest rail the running count leads");
  await settle(page, 29_000);
  assert.deepEqual(await said(page), [{ text: "2 run" }, { text: "3 wait" }], "9m59s is not strong");
  await settle(page, 1_000);
  assert.deepEqual(await said(page), [{ text: "2 run" }, { text: "3 wait" }], "exactly 10m is not strong");
  await settle(page, 1_000);
  assert.deepEqual(await said(page), [{ text: "3 wait", strong: true }, { text: "2 run" }], "past 10m is strong and leads, with no new reading");
  assert.deepEqual(await strip(page, "folded-strong"), ["3 wait", "2 run"], "the strong waiting count is drawn first");
  assert.equal((await strip(page, "folded-strong-300", NARROWEST))[0], "3 wait", "on the narrowest rail the strong waiting count leads");

  // Folded: two-digit counts still fit side by side.
  await runs(page, [...Array.from({ length: 12 }, (_, i) => ["r" + i, "APP-7", "running", (i + 1) * MIN, 0]),
    ...Array.from({ length: 10 }, (_, i) => ["w" + i, "QA-12", "waiting", (i + 1) * 30_000])]);
  await settle(page);
  assert.deepEqual(await said(page), [{ text: "12 run" }, { text: "10 wait" }]);
  assert.deepEqual(await strip(page, "folded-two-digits"), ["12 run", "10 wait"], "two-digit counts are drawn whole side by side");

  // Folded: a start after a wait leads for two minutes, a newer one replaces it, short waits give none.
  await runs(page, [["r1", "APP-7", "running", 20 * MIN, 0], ["r2", "QA-12", "running", 30_000, 13 * MIN],
    ["w2", "QA-12", "waiting", 9 * MIN]]);
  await settle(page);
  assert.deepEqual(await said(page), [{ line: "started after waiting 13m", lead: "QA-12", tone: "ok" },
    { text: "2 run", onRest: true }, { text: "1 wait" }]);
  assert.deepEqual(await strip(page, "folded-start"), ["1 wait"], "the running count is not drawn beside a start line");
  await settle(page, 89_000);
  assert.equal((await said(page))[0].line, "started after waiting 13m", "still there 1m59s after the start");
  await settle(page, 1_000);
  assert.deepEqual((await said(page)).map((part) => part.text ?? part.line), ["1 wait", "2 run"], "gone two minutes after the start, with no new reading, the wait now past 10m leading");
  await runs(page, [["r1", "APP-7", "running", 90_000, 13 * MIN], ["r2", "DOC-2", "running", 10_000, 3 * MIN]]);
  await settle(page);
  assert.deepEqual((await said(page))[0], { line: "started after waiting 3m", lead: "DOC-2", tone: "ok" }, "a newer start replaces the older one");
  await settle(page, 2 * MIN);
  await runs(page, [["r3", "WEB-3", "running", 5_000, 59_000]]);
  await settle(page);
  assert.deepEqual(await said(page), [{ text: "1 run" }, { text: "0 wait" }], "a wait under a minute is no news");
  assert.deepEqual(await strip(page, "folded-running"), ["1 run", "0 wait"], "both counts are drawn with nothing waiting");

  // Folded: a run that starts after a wait and leaves the line within seconds keeps its line for the two minutes.
  await page.evaluate(() => lab.line([]));
  await settle(page);
  await runs(page, [["r4", "DOC-2", "running", 5_000, 13 * MIN]]);
  await settle(page);
  assert.equal((await said(page))[0].line, "started after waiting 13m");
  await page.evaluate(() => lab.line([]));
  await settle(page, 20_000);
  assert.deepEqual(await said(page), [{ line: "started after waiting 13m", lead: "DOC-2", tone: "ok" },
    { text: "0 run", onRest: true }, { text: "0 wait", onRest: true }],
    "the line stays after its run left the line, with the task already off the board");
  await strip(page, "folded-start-run-gone");
  await settle(page, 95_000);
  assert.equal(await said(page), null, "the summary clears when the line ends and nothing is left to say");

  // Folded: an unreadable reading and an empty line.
  await page.evaluate(() => lab.unreadable());
  await settle(page);
  assert.deepEqual(await said(page), [{ text: "Can't read runs" }]);
  await strip(page, "folded-unreadable");
  assert.deepEqual(folded.errors, []);
  await page.close();

  // Asked for: once the background process has stopped the header says so in place of the old counts, though a folded
  // panel asks for no readings of its own.
  const ended = await open(root, true);
  await runs(ended.page, [["r1", "APP-7", "running", 5_000, 13 * MIN], ["w1", "QA-12", "waiting", 9 * MIN]]);
  await settle(ended.page);
  await ended.page.evaluate(() => lab.stop());
  await settle(ended.page, 2 * MIN);
  assert.deepEqual((await said(ended.page)).map((part) => part.text), ["1 wait", "1 run"], "a queue two minutes old still counts");
  await settle(ended.page, 2 * MIN);
  const [word, when] = await said(ended.page);
  assert.deepEqual([word, when.onRest], [{ text: "Stopped", strong: true }, true]);
  assert.match(when.text, /^last read /);
  assert.deepEqual(await strip(ended.page, "folded-stopped"), ["Stopped"]);
  assert.deepEqual(await strip(ended.page, "folded-stopped-300", NARROWEST), ["Stopped"], "it fits the narrowest rail");
  assert.deepEqual(ended.errors, []);
  await ended.page.close();

  // Folded: a redraw after a change moment but before its timer fires must still read the change.
  const race = await open(root, true);
  await runs(race.page, [["w1", "QA-12", "waiting", 9 * MIN + 30_000]]);
  await settle(race.page);
  assert.equal((await said(race.page))[0].strong, undefined);
  await race.page.clock.setFixedTime(new Date("2026-12-18T09:30:30.500Z"));
  await race.page.evaluate(() => lab.read());
  await settle(race.page);
  assert.deepEqual(await said(race.page), [{ text: "1 wait", strong: true }, { text: "0 run" }],
    "a redraw at 10m00.5s says so before any timer fires");
  assert.deepEqual(race.errors, []);
  await race.page.close();

  // Open: the panel is the same as before the change, however the clock and the news move.
  if (process.env.BASELINE) {
    const shots = [];
    for (const panelRoot of [resolve(process.env.BASELINE), root]) {
      const { page: panel, errors } = await open(panelRoot, false);
      const seen = [];
      await runs(panel, [["r1", "APP-7", "running", 20 * MIN, 0], ["r2", "QA-12", "running", 30_000, 13 * MIN],
        ["w2", "QA-12", "waiting", 9 * MIN]]);
      await settle(panel);
      seen.push(await panel.evaluate(() => lab.html()));
      await settle(panel, 3 * MIN);
      seen.push(await panel.evaluate(() => lab.html()));
      assert.deepEqual(errors, []);
      shots.push(seen);
      await panel.close();
    }
    assert.deepEqual(shots[1], shots[0], "the open panel draws the same HTML as before the change");
    console.log("The open panel's HTML matches the baseline at the start and three minutes later.");
  }
  console.log("Folded summary: both counts fit at a 349 px rail, strong and first past 10m, start line for two minutes, replacement, unreadable and stopped all held.");
} finally {
  await browser.close();
}
