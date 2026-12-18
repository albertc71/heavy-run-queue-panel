import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";

// Asked for: while the panel is folded on the rail it calls rail.summarize with "N running", "M waiting" (strong once
// the longest wait passes 10 minutes) and "longest Xm" while any run waits; for two minutes after a run starts having
// waited a minute, a line led by its task key comes first; "Can't read runs" stays; nothing changes while it is open.
// Drives the real Panel with a recording rail on a fake clock. The host's folded header is not run: the strip drawn
// from the recorded parts is a stand-in, so nothing here shows how the host fits or animates it.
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
          if (name === "tasks.board") receive({ tasks });
          return () => {};
        },
      };
      const invoke = async (name) => name === "supported" ? false : saved.get(LINE_KEY);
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
        unreadable: () => store.set(LINE_KEY, { at: Date.now(), unreadable: true }),
        // A new computer reading redraws the panel, as it does every few seconds while runs exist.
        read: () => { used += GB / 8; for (const receive of resources) receive(current()); },
        calls: () => calls.at(-1) ?? null,
        count: () => calls.length,
        html: () => body.innerHTML,
        gb: GB,
      };
    ` },
    bundle: true,
    write: false,
    jsx: "automatic",
    loader: { ".css": "text" },
    nodePaths: [join(import.meta.dirname, "node_modules")],
    alias: { "@infinitary/ui": join(import.meta.dirname, "ui.jsx"), react: join(import.meta.dirname, "node_modules/react") },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  return result.outputFiles[0].text;
}

const MIN = 60_000;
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

  // A strip like the host's folded header, drawn from the recorded parts only.
  async function strip(page, name) {
    if (!pictures) return;
    await page.evaluate(() => {
      document.getElementById("strip")?.remove();
      const parts = lab.calls() ?? [];
      const bar = document.createElement("div");
      bar.id = "strip";
      bar.style.cssText = "font:13px Inter,sans-serif;display:flex;gap:8px;align-items:center;justify-content:space-between;width:720px;height:40px;padding:0 16px;margin:8px 0;box-sizing:border-box;border:1px solid #3a3f4b;border-radius:8px;background:#20242c;color:#b7bdc9";
      const left = document.createElement("span");
      left.style.cssText = "display:flex;gap:10px;align-items:center;white-space:nowrap";
      const title = document.createElement("span");
      title.style.cssText = "font:11px 'JetBrains Mono',monospace;letter-spacing:1px";
      title.textContent = "HEAVY-RUN QUEUE";
      const line = parts.find((part) => "line" in part);
      if (line) {
        left.innerHTML = '<i style="width:8px;height:8px;border-radius:4px;background:#4cc38a;display:inline-block"></i>';
        const lead = document.createElement("span");
        lead.style.cssText = "font:12px 'JetBrains Mono',monospace;color:#e6e9ef";
        lead.textContent = line.lead;
        const words = document.createElement("span");
        words.style.color = "#e6e9ef";
        words.textContent = line.line;
        left.append(lead, words);
      } else left.append("› ", title);
      const right = document.createElement("span");
      right.style.cssText = "white-space:nowrap";
      parts.filter((part) => "text" in part).forEach((part, i) => {
        if (i) right.append(" · ");
        const piece = document.createElement(part.strong ? "b" : "span");
        if (part.strong) piece.style.color = "#6aa7ff";
        piece.textContent = part.text;
        right.append(piece);
      });
      bar.append(left, right);
      document.body.prepend(bar);
    });
    await page.locator("#strip").screenshot({ path: join(pictures, `${name}.png`) });
  }

  // Folded: counts, longest wait and the strong rule.
  const folded = await open(root, true);
  const { page } = folded;
  await runs(page, [["r1", "APP-7", "running", 20 * MIN, 0], ["r2", "DOC-2", "running", 5 * MIN, 0],
    ["w1", "QA-12", "waiting", 9 * MIN + 30_000], ["w2", "QA-12", "waiting", 4 * MIN], ["w3", "WEB-3", "waiting", 1 * MIN]]);
  await settle(page);
  assert.deepEqual(await said(page), [{ text: "2 running" }, { text: "3 waiting" }, { text: "longest 9m" }]);
  await strip(page, "folded-waiting");
  await settle(page, 29_000);
  assert.deepEqual(await said(page), [{ text: "2 running" }, { text: "3 waiting" }, { text: "longest 9m" }], "9m59s is still 9m");
  await settle(page, 1_000);
  assert.deepEqual(await said(page), [{ text: "2 running" }, { text: "3 waiting" }, { text: "longest 10m" }], "exactly 10m is not strong");
  await settle(page, 1_000);
  assert.deepEqual(await said(page), [{ text: "2 running" }, { text: "3 waiting", strong: true }, { text: "longest 10m" }], "past 10m is strong, with no new reading");
  await strip(page, "folded-strong");

  // Folded: a start after a wait leads for two minutes, a newer one replaces it, short waits give none.
  await runs(page, [["r1", "APP-7", "running", 20 * MIN, 0], ["r2", "QA-12", "running", 30_000, 13 * MIN],
    ["w2", "QA-12", "waiting", 9 * MIN]]);
  await settle(page);
  assert.deepEqual(await said(page), [{ line: "started after waiting 13m", lead: "QA-12", tone: "ok" },
    { text: "2 running" }, { text: "1 waiting" }, { text: "longest 9m" }]);
  await strip(page, "folded-start");
  await settle(page, 89_000);
  assert.equal((await said(page))[0].line, "started after waiting 13m", "still there 1m59s after the start");
  await settle(page, 1_000);
  assert.deepEqual((await said(page)).map((part) => part.text ?? part.line), ["2 running", "1 waiting", "longest 10m"], "gone two minutes after the start, with no new reading");
  await runs(page, [["r1", "APP-7", "running", 90_000, 13 * MIN], ["r2", "DOC-2", "running", 10_000, 3 * MIN]]);
  await settle(page);
  assert.deepEqual((await said(page))[0], { line: "started after waiting 3m", lead: "DOC-2", tone: "ok" }, "a newer start replaces the older one");
  await settle(page, 2 * MIN);
  await runs(page, [["r3", "WEB-3", "running", 5_000, 59_000]]);
  await settle(page);
  assert.deepEqual(await said(page), [{ text: "1 running" }, { text: "0 waiting" }], "a wait under a minute is no news");

  // Folded: a run that starts after a wait and leaves the line within seconds keeps its line for the two minutes.
  await page.evaluate(() => lab.line([]));
  await settle(page);
  await runs(page, [["r4", "DOC-2", "running", 5_000, 13 * MIN]]);
  await settle(page);
  assert.equal((await said(page))[0].line, "started after waiting 13m");
  await page.evaluate(() => lab.line([]));
  await settle(page, 20_000);
  assert.deepEqual(await said(page), [{ line: "started after waiting 13m", lead: "DOC-2", tone: "ok" }, { text: "0 running" }, { text: "0 waiting" }],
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

  // Folded: a redraw after a change moment but before its timer fires must still read the change.
  const race = await open(root, true);
  await runs(race.page, [["w1", "QA-12", "waiting", 9 * MIN + 30_000]]);
  await settle(race.page);
  assert.equal((await said(race.page))[1].strong, undefined);
  await race.page.clock.setFixedTime(new Date("2026-12-18T09:30:30.500Z"));
  await race.page.evaluate(() => lab.read());
  await settle(race.page);
  assert.deepEqual(await said(race.page), [{ text: "0 running" }, { text: "1 waiting", strong: true }, { text: "longest 10m" }],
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
  console.log("Folded summary: counts, longest wait, strong past 10m, start line for two minutes, replacement and unreadable all held.");
} finally {
  await browser.close();
}
