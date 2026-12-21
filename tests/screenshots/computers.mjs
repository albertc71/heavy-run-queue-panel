import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";

// Asked for: when paired work computers exist in computers.resources, show a per-window computer
// picker on the rail and full list so any window can view a computer's CPU and RAM totals
// (including unknown/out-of-reach status and macOS memory pressure) without switching other
// windows, while keeping the heavy-run queue strictly home-only with an honest notice when a
// paired computer is selected and leaving single-computer setups unchanged.
const outputDir = process.argv[2];
if (outputDir) await mkdir(outputDir, { recursive: true });

const bundle = await build({
  absWorkingDir: import.meta.dirname,
  stdin: {
    sourcefile: "computers-journey.jsx",
    resolveDir: import.meta.dirname,
    loader: "jsx",
    contents: `
      import inter from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2";
      import mono from "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2";
      import { createRoot } from "react-dom/client";
      import { useState } from "react";
      import Panel from "../../panel.tsx";
      import LineCard from "../../cards/line.tsx";
      import { LINE_KEY } from "../../line.ts";
      import { DISPLAY_KEYS, PACE_KEY, VIEW_KEY } from "../../words.ts";
      import manifest from "../../manifest.json";
      import frame from "./frame.css";

      const GB = 2 ** 30;
      const start = Date.now();
      const ago = (m) => start - m * 60_000;
      const demand = (cpu, gb) => ({ cpu, memoryBytes: gb * GB });
      const tasks = [
        { id: "APP-7", key: "APP-7", projectId: "project-APP", title: "Build the desktop app", shortTitle: "Desktop build", priority: 1, status: "active" },
        { id: "DOC-2", key: "DOC-2", projectId: "project-DOC", title: "Render the guide preview", shortTitle: "Guide preview", priority: 2, status: "active" },
        { id: "QA-12", key: "QA-12", projectId: "project-QA", title: "Run the browser tests", shortTitle: "Browser tests", priority: 1, status: "active" },
        { id: "WEB-3", key: "WEB-3", projectId: "project-WEB", title: "Check the new checkout page", shortTitle: "Checkout", priority: 0, status: "active" },
        { id: "API-8", key: "API-8", projectId: "project-API", title: "Check the import service", shortTitle: "Imports", priority: 2, status: "active" },
      ];
      const fullLine = () => ({
        at: Date.now(),
        runs: [
          { id: "a", taskId: "APP-7", state: "running", joined: ago(19), admitted: ago(17), demand: demand(4, 6) },
          { id: "b", taskId: "DOC-2", state: "running", joined: ago(10), admitted: ago(7), demand: demand(2, 3) },
          { id: "d", taskId: "QA-12", state: "waiting", joined: ago(13), demand: demand(3, 4),
            block: { at: ago(10), free: demand(1, 2) }, tries: 3, firstAsked: ago(24) },
          { id: "f", taskId: "WEB-3", state: "waiting", joined: ago(6), demand: demand(3, 4) },
          { id: "g", taskId: "API-8", state: "waiting", joined: ago(4), demand: demand(1, 2), aheadAtJoin: 2 },
        ],
      });

      const saved = new Map([[LINE_KEY, fullLine()]]);
      const storeListeners = new Set();
      window.storeWrites = [];
      const store = {
        async get(key) { return saved.get(key); },
        async set(key, value) {
          window.storeWrites.push(["set", key, value]);
          saved.set(key, value);
          for (const fn of storeListeners) fn(key);
        },
        async delete(key) {
          window.storeWrites.push(["delete", key]);
          saved.delete(key);
          for (const fn of storeListeners) fn(key);
        },
        subscribe(fn) { storeListeners.add(fn); return () => storeListeners.delete(fn); },
      };

      const fresh = (cpu, idleFraction, totalGb, usedGb, memoryPressure) => ({
        status: "fresh",
        ageMs: 300,
        ...(usedGb === undefined ? {} : { memoryUsedBytes: Math.round(usedGb * GB) }),
        observation: {
          status: "sampled",
          epoch: "e1",
          sequence: 1,
          sampleMs: 1000,
          cpu: { logicalCpus: cpu, idleFraction },
          memory: { totalBytes: totalGb * GB, ...(memoryPressure ? { memoryPressure } : {}) },
        },
      });

      let currentResources = {
        computers: [
          { computerId: null, label: "Workstation", reading: fresh(12, 0.35, 16, 11.4) },
        ],
      };
      const resourceListeners = new Set();
      const reads = {
        subscribe(name, args, receive) {
          if (typeof args === "function") [args, receive] = [undefined, args];
          if (name === "computers.resources") {
            resourceListeners.add(receive);
            receive(currentResources);
            return () => resourceListeners.delete(receive);
          }
          if (name === "tasks.board") {
            receive({
              tasks,
              projects: [...new Set(tasks.map((t) => t.projectId))].map((id) => ({ id, key: id.replace("project-", ""), name: id })),
            });
            return () => {};
          }
          return () => {};
        },
      };

      window.usageCalls = 0;
      const invoke = async (name) => {
        if (name === "read") return saved.get(LINE_KEY);
        if (name === "supported") return true;
        if (name === "usage") {
          window.usageCalls += 1;
          const now = Date.now();
          return {
            at: now,
            supported: true,
            runs: {
              a: { cpu: 3.1, windowMs: 5000, memoryBytes: Math.round(4.8 * GB), at: now },
              b: { cpu: 2.5, windowMs: 5000, memoryBytes: Math.round(2.4 * GB), at: now },
            },
            history: {},
          };
        }
        throw new Error("unexpected invoke: " + name);
      };

      const point = { openTask: async () => true, draft: async () => true };
      const asks = { subscribe: () => () => {}, onFocus: () => () => {} };
      const view = { openTaskIds: [], shownTaskId: null, litTaskId: null, focusedProjectId: null };
      const icons = {
        clock: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 6v6l4 2",
        chart: "M3 3v18h18 M8 17v-4 M13 17V5 M18 17V9",
        list: "M3 6h1 M8 6h13 M3 12h1 M8 12h13 M3 18h1 M8 18h13",
        down: "M6 9l6 6 6-6",
      };
      function Icon({ name }) {
        return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d={icons[name]} /></svg>;
      }

      let setHarnessState;
      window.railKept = { rail: null, rail2: null };
      window.cardKept = null;
      window.railShown = { rail: [], rail2: [] };
      window.emittedCards = [];

      function App() {
        const [state, setState] = useState({
          railWidth: 320,
          listWidth: 800,
          showRail: true,
          showList: true,
          showRail2: false,
          railMountKey: 1,
          rail2MountKey: 1,
          listMountKey: 1,
          cardData: null,
          cardRevision: 1,
        });
        setHarnessState = setState;

        const makeRail = (name) => ({
          collapsed: false,
          kept: window.railKept[name],
          keep: async (val) => { window.railKept[name] = val; },
          show: (...args) => { window.railShown[name].push(args); },
          summarize: () => {},
          refuse: () => {},
        });
        const card = {
          id: "line",
          data: state.cardData,
          revision: state.cardRevision,
          kept: window.cardKept,
          keep: async (val) => { window.cardKept = val; },
        };
        const cards = {
          emit: async (payload) => { window.emittedCards.push(payload); return "line"; },
          close: async () => {},
          open: async () => [],
        };
        const base = { store, reads, invoke, point, asks, view, cards };

        return <>
          <style>{frame}</style>
          {state.showRail && (
            <aside id="rail" style={{ width: state.railWidth }}>
              <header>{manifest.title}
                {manifest.header.map(({ id, label, icon }) => (
                  <button key={id} aria-label={label}><Icon name={icon} /></button>
                ))}
                <Icon name="down" />
              </header>
              <section><Panel key={state.railMountKey} {...base} rail={makeRail("rail")} /></section>
            </aside>
          )}
          {state.showRail2 && (
            <aside id="rail2" style={{ width: 320 }}>
              <header>{manifest.title}<Icon name="down" /></header>
              <section><Panel key={state.rail2MountKey} {...base} rail={makeRail("rail2")} /></section>
            </aside>
          )}
          {state.showList && (
            <article id="list" style={{ width: state.listWidth }}>
              <header>{manifest.cards.line.title}<span>×</span></header>
              <section><LineCard key={state.listMountKey} {...base} card={card} /></section>
            </article>
          )}
        </>;
      }

      window.lab = {
        pushComputers(computers) {
          currentResources = { computers };
          for (const fn of resourceListeners) fn(currentResources);
        },
        fresh,
        setLineEmpty(empty) {
          return store.set(LINE_KEY, empty ? { at: Date.now(), runs: [] } : fullLine());
        },
        setView(v) { return store.set(VIEW_KEY, { view: v, where: "both" }); },
        setDisplay(surface, setting) { return store.set(DISPLAY_KEYS[surface], setting); },
        setPace(seconds) { return store.set(PACE_KEY, { seconds }); },
        patchHarness(patch) { setHarnessState((prev) => ({ ...prev, ...patch })); },
        clearWrites() { window.storeWrites = []; },
        clearUsageCalls() { window.usageCalls = 0; },
        resourceReaders() { return resourceListeners.size; },
      };

      async function mount() {
        document.fonts.add(await new FontFace("Inter", \`url(\${inter})\`, { weight: "100 900" }).load());
        document.fonts.add(await new FontFace("JetBrains Mono", \`url(\${mono})\`).load());
        createRoot(document.getElementById("root")).render(<App />);
      }
      mount();
    `,
  },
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
  const page = await browser.newPage({
    viewport: { width: 1400, height: 1200 },
    deviceScaleFactor: 2,
    locale: "en-US",
    timezoneId: "UTC",
    offline: true,
  });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));

  const startMs = Date.parse("2025-01-01T17:15:00Z");
  await page.clock.install({ time: new Date(startMs) });
  await page.clock.pauseAt(new Date(startMs));
  await page.setContent('<main id="root"></main>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });

  const settle = async () => {
    await page.clock.runFor(0);
    await page.evaluate(async () => {
      for (let i = 0; i < 4; i++) {
        await new Promise((resolve) => {
          const ch = new MessageChannel();
          ch.port1.onmessage = () => resolve();
          ch.port2.postMessage(null);
        });
      }
    });
  };

  const rail = page.locator("#rail");
  const list = page.locator("#list");
  const totalsOf = async (frame) => frame.locator(".hrq-total-value").allInnerTexts();
  const snap = async (frame, name) => {
    if (!outputDir) return;
    await page.mouse.move(0, 0);
    await settle();
    await frame.screenshot({ path: join(outputDir, `${name}.png`), animations: "disabled", omitBackground: true });
  };

  await settle();
  await rail.locator(".hrq-total-value").first().waitFor();
  await list.locator(".hrq-total-value").first().waitFor();

  // 1. Single-computer setup: no picker renders, ARIA label stays "This computer resource total", totals match home.
  assert.equal(await rail.locator(".hrq-comp-pick").count(), 0, "single computer: no picker on rail");
  assert.equal(await list.locator(".hrq-comp-pick").count(), 0, "single computer: no picker on list");
  assert.equal(await rail.locator(".hrq-total-bars").getAttribute("aria-label"), "This computer resource total");
  assert.equal(await list.locator(".hrq-total-bars").getAttribute("aria-label"), "This computer resource total");
  assert.deepEqual(await totalsOf(rail), ["7.8 / 12.0", "11.4 / 16.0 GB"]);
  assert.deepEqual(await totalsOf(list), ["7.8 / 12.0", "11.4 / 16.0 GB"]);

  // 2. Multi-computer feed: picker renders on rail and list; switching shows paired CPU/RAM + honest notice and hides home queue.
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.35, 16, 11.4) },
      { computerId: "mac-air", label: "MacBook Air", reading: window.lab.fresh(8, 0.70, 16, 9.2, "normal") },
    ]);
  });
  await settle();

  for (const [name, frame] of [["rail", rail], ["list", list]]) {
    const buttons = frame.locator(".hrq-comp-pick button");
    assert.deepEqual(await buttons.allInnerTexts(), ["Workstation", "MacBook Air"], `${name}: picker lists home then paired`);
    assert.equal(await buttons.nth(0).getAttribute("aria-pressed"), "true", `${name}: home selected initially`);
    assert.equal(await buttons.nth(1).getAttribute("aria-pressed"), "false", `${name}: paired unselected initially`);
    assert.equal(await frame.locator(".hrq-total-bars").getAttribute("aria-label"), "Workstation resource total");
  }

  await snap(rail, "after-rail");
  await snap(list, "after-list");

  // Room map and Ask-to-start-sooner while home is selected stay bound strictly to Workstation (12 CPUs / 16 GB), never MacBook Air (8 CPUs).
  await page.evaluate(() => window.lab.setView("room"));
  await settle();
  await rail.locator(".hrq-lane-s").first().waitFor();
  assert.equal(await rail.locator(".hrq-lane-s").nth(0).innerText(), "4.2 free for runs");
  await rail.getByRole("region", { name: "Waiting requests" }).getByRole("button").first().click();
  await rail.getByRole("button", { name: "Ask to start QA-12 sooner" }).click();
  await rail.getByRole("radio", { name: /Skip the wait for this version only/ }).check();
  const costText = (await rail.locator(".hrq-cost").innerText()).replace(/\s+/g, " ");
  assert.match(costText, /CPU 10\.8 \/ 12/, "Ask CostBox uses home 12 CPUs, never paired 8 CPUs");
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.lab.setView("zen"));
  await settle();

  // Switch to MacBook Air on rail even when home has totalScope: "running" and showTotalBars: false!
  await page.evaluate(() => window.lab.setDisplay("rail", { showTotalBars: false, totalScope: "running" }));
  await settle();
  assert.equal(await rail.locator(".hrq-total-bars").count(), 0, "home hides total bars when showTotalBars is false");
  await rail.getByRole("button", { name: "MacBook Air", exact: true }).click();
  await settle();
  assert.deepEqual(await totalsOf(rail), ["2.4 / 8.0", "9.2 / 16.0 GB"], "paired selection always shows paired CPU/RAM bars");
  assert.equal(await rail.locator(".hrq-total-bars").getAttribute("aria-label"), "MacBook Air resource total");
  assert.equal(await rail.locator(".hrq-zen-row, .hrq-rrow, .hrq-wait-row, .hrq-lane, .hrq-tile, .hrq-tl-row").count(), 0, "zero home queue rows render under paired computer");
  const noticeText = (await rail.locator(".hrq-comp-notice").innerText()).replace(/\s+/g, " ");
  assert.match(noticeText, /Heavy-run queue unavailable for MacBook Air/);
  assert.match(noticeText, /Infinitary only shares Workstation’s heavy-run queue with panels right now\./);
  assert.match(noticeText, /2 running, 3 waiting on Workstation\./);

  await page.evaluate(() => window.lab.setDisplay("rail", {}));
  await settle();
  await snap(rail, "after-rail-paired");

  // Also switch list to MacBook Air and capture after-list-paired.
  await list.getByRole("button", { name: "MacBook Air", exact: true }).click();
  await settle();
  assert.deepEqual(await totalsOf(list), ["2.4 / 8.0", "9.2 / 16.0 GB"], "list shows paired CPU/RAM bars");
  assert.equal(await list.locator(".hrq-zen-row, .hrq-rrow, .hrq-wait-row").count(), 0, "list hides home queue rows while paired selected");
  await snap(list, "after-list-paired");

  // Keyboard focus ring on picker buttons stays strictly inside frame on 300 px rail and 500 px card, with zero horizontal overflow even with long names.
  await page.evaluate(() => {
    window.lab.patchHarness({ railWidth: 300, listWidth: 500 });
    window.lab.pushComputers([
      { computerId: null, label: "engineering-linux-workstation-primary-01", reading: window.lab.fresh(12, 0.35, 16, 11.4) },
      { computerId: "mac-air", label: "developer-macbook-air-portable-m3-max", reading: window.lab.fresh(8, 0.70, 16, 9.2, "normal") },
    ]);
  });
  await settle();
  for (const [name, id] of [["rail-300", "rail"], ["list-500", "list"]]) {
    const frame = page.locator(`#${id}`);
    const firstBtn = frame.locator(".hrq-comp-pick button").first();
    await firstBtn.focus();
    const metrics = await frame.evaluate((el) => {
      const section = el.querySelector(":scope > section");
      const secRect = section.getBoundingClientRect();
      const btn = el.querySelector(".hrq-comp-pick button");
      const btnRect = btn.getBoundingClientRect();
      const cs = getComputedStyle(btn);
      const ow = parseFloat(cs.outlineWidth) || 0;
      const oo = parseFloat(cs.outlineOffset) || 0;
      const spread = ow + oo;
      return {
        overflowX: section.scrollWidth - section.clientWidth,
        ringInside:
          btnRect.left - spread >= secRect.left - 0.5 &&
          btnRect.right + spread <= secRect.right + 0.5 &&
          btnRect.top - spread >= secRect.top - 0.5 &&
          btnRect.bottom + spread <= secRect.bottom + 0.5,
      };
    });
    assert.ok(metrics.overflowX <= 1, `${name}: no horizontal overflow (${metrics.overflowX}px)`);
    assert.equal(metrics.ringInside, true, `${name}: picker focus ring stays inside frame`);
  }
  await page.evaluate(() => {
    window.lab.patchHarness({ railWidth: 320, listWidth: 800 });
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.35, 16, 11.4) },
      { computerId: "mac-air", label: "MacBook Air", reading: window.lab.fresh(8, 0.70, 16, 9.2, "normal") },
    ]);
  });
  await settle();

  // 3. Unknown readings (out-of-reach, stale, missing), missing memoryUsedBytes, macOS memoryPressure, and removal fallback.
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.35, 16, 11.4) },
      { computerId: "mac-air", label: "MacBook Air", reading: { status: "unknown", reason: "out-of-reach" } },
    ]);
  });
  await settle();
  assert.deepEqual(await totalsOf(rail), ["—", "—"], "out-of-reach clears paired bars immediately without showing home numbers");
  assert.equal(await rail.locator(".hrq-comp-status").innerText(), "Out of reach");
  await snap(rail, "after-rail-paired-unknown");

  for (const [reason, expectedText] of [["stale", "Readings are stale"], ["missing", "No reading yet"]]) {
    await page.evaluate((r) => {
      window.lab.pushComputers([
        { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.35, 16, 11.4) },
        { computerId: "mac-air", label: "MacBook Air", reading: { status: "unknown", reason: r } },
      ]);
    }, reason);
    await settle();
    assert.deepEqual(await totalsOf(rail), ["—", "—"]);
    assert.equal(await rail.locator(".hrq-comp-status").innerText(), expectedText);
  }

  // Fresh paired reading with missing memoryUsedBytes + warning pressure, then critical pressure.
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.35, 16, 11.4) },
      { computerId: "mac-air", label: "MacBook Air", reading: window.lab.fresh(8, 0.70, 16, undefined, "warning") },
    ]);
  });
  await settle();
  assert.deepEqual(await totalsOf(rail), ["2.4 / 8.0", "— / 16.0 GB"], "missing memoryUsedBytes shows dash, never 0.0");
  assert.equal(await rail.locator(".hrq-comp-pressure.is-warning").innerText(), "Memory pressure: warning");

  await page.clock.runFor(5000);
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.35, 16, 11.4) },
      { computerId: "mac-air", label: "MacBook Air", reading: window.lab.fresh(8, 0.50, 16, 14.5, "critical") },
    ]);
  });
  await settle();
  assert.equal(await rail.locator(".hrq-comp-pressure.is-critical").innerText(), "Memory pressure: critical");

  // Removing paired computer from computers.resources falls back cleanly to home and hides picker.
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.35, 16, 11.4) },
    ]);
  });
  await settle();
  assert.equal(await rail.locator(".hrq-comp-pick").count(), 0, "picker hides when paired computer leaves");
  assert.equal(await rail.locator(".hrq-comp-notice").count(), 0, "paired notice clears on fallback");
  assert.ok(await rail.locator(".hrq-zen-row").count() > 0, "home queue rows restored on fallback");
  assert.deepEqual(await totalsOf(rail), ["7.8 / 12.0", "11.4 / 16.0 GB"]);

  // A deictic home label ("this computer") must never appear in the picker; it normalizes to "Home computer".
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "this computer", reading: window.lab.fresh(12, 0.35, 16, 11.4) },
      { computerId: "mac-air", label: "MacBook Air", reading: window.lab.fresh(8, 0.70, 16, 9.2, "normal") },
    ]);
  });
  await settle();
  assert.deepEqual(await rail.locator(".hrq-comp-pick button").allInnerTexts(), ["Home computer", "MacBook Air"], "picker never shows deictic 'this computer'");
  await rail.getByRole("button", { name: "MacBook Air", exact: true }).click();
  await settle();
  const deicticNotice = (await rail.locator(".hrq-comp-notice").innerText()).replace(/\s+/g, " ");
  assert.match(deicticNotice, /Infinitary only shares the home computer’s heavy-run queue with panels right now\./);
  assert.equal(await rail.getByRole("button", { name: "Show home computer’s queue", exact: true }).count(), 1);
  await rail.getByRole("button", { name: "Show home computer’s queue", exact: true }).click();
  await settle();

  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.35, 16, 11.4) },
      { computerId: "mac-air", label: "MacBook Air", reading: window.lab.fresh(8, 0.70, 16, 9.2, "normal") },
    ]);
  });
  await settle();

  // Restore both computers and test "Show Workstation’s queue" button.
  assert.equal(await rail.locator(".hrq-comp-notice").count(), 0, "re-pairing does not auto-jump back after unpairing cleared stale pick");
  await rail.getByRole("button", { name: "MacBook Air", exact: true }).click();
  await settle();
  await rail.getByRole("button", { name: "Show Workstation’s queue" }).click();
  await settle();
  assert.equal(await rail.locator(".hrq-comp-notice").count(), 0, "Show Workstation’s queue returns to home");
  assert.deepEqual(await totalsOf(rail), ["7.8 / 12.0", "11.4 / 16.0 GB"]);

  // 4. Per-window independence: two rails on one store keep separate selections with zero store writes; kept survives remount.
  await list.getByRole("button", { name: "Workstation", exact: true }).click();
  await settle();
  await page.evaluate(() => {
    window.lab.patchHarness({ showRail2: true });
  });
  await settle();
  const rail2 = page.locator("#rail2");
  await rail2.locator(".hrq-comp-pick").waitFor();

  await page.evaluate(() => window.lab.clearWrites());
  await rail2.getByRole("button", { name: "MacBook Air", exact: true }).click();
  await settle();

  assert.deepEqual(await page.evaluate(() => window.storeWrites), [], "picking a computer makes zero writes to shared PanelStore");
  assert.deepEqual(await totalsOf(rail), ["7.8 / 12.0", "11.4 / 16.0 GB"], "window 1 remains on home");
  assert.ok(await rail.locator(".hrq-zen-row").count() > 0, "window 1 keeps home queue");
  assert.deepEqual(await totalsOf(rail2), ["2.4 / 8.0", "9.2 / 16.0 GB"], "window 2 shows paired computer");
  assert.equal(await rail2.locator(".hrq-comp-notice").count(), 1, "window 2 shows paired notice");

  // Remount rail2 with its rail.kept and an empty home queue: keeps MacBook Air selected and keeps rail visible!
  await page.evaluate(async () => {
    window.railShown.rail2 = [];
    await window.lab.setLineEmpty(true);
    window.lab.patchHarness({ rail2MountKey: 2 });
  });
  await settle();
  assert.deepEqual(await totalsOf(rail2), ["2.4 / 8.0", "9.2 / 16.0 GB"], "remounted rail2 restores kept paired computer");
  assert.equal(await rail2.locator(".hrq-comp-notice").count(), 1);
  assert.ok(
    await page.evaluate(() => window.railShown.rail2.some(([shown]) => shown === true)),
    "rail stays visible while a kept paired computer is selected even when home queue is empty",
  );
  await page.evaluate(async () => {
    await window.lab.setLineEmpty(false);
    window.lab.patchHarness({ showRail2: false });
  });
  await settle();

  // LineCard per-card kept survives remount and honors newer card.revision data.
  await list.getByRole("button", { name: "MacBook Air", exact: true }).click();
  await settle();
  assert.deepEqual(await page.evaluate(() => window.cardKept), { computerId: "mac-air", dataRevision: 1 });
  await page.evaluate(() => window.lab.patchHarness({ listMountKey: 2 }));
  await settle();
  assert.deepEqual(await totalsOf(list), ["2.4 / 8.0", "9.2 / 16.0 GB"], "remounted LineCard restores kept paired computer");
  await page.evaluate(() => window.lab.patchHarness({ cardData: { computerId: null }, cardRevision: 2 }));
  await settle();
  assert.deepEqual(await totalsOf(list), ["7.8 / 12.0", "11.4 / 16.0 GB"], "newer card.revision data switches LineCard");

  // 5. Pacing on paired readings, immediate switch, and pausing /proc usage polling while paired is selected.
  await rail.getByRole("button", { name: "MacBook Air", exact: true }).click();
  await list.getByRole("button", { name: "MacBook Air", exact: true }).click();
  await settle();
  await page.evaluate(() => window.lab.clearUsageCalls());
  assert.deepEqual(await totalsOf(rail), ["2.4 / 8.0", "9.2 / 16.0 GB"]);

  // Push paired readings every 1 s across 4 s under default 5 s pace -> bars hold AND zero usage polls run!
  for (const [idle, mem] of [[0.50, 10.0], [0.40, 11.0], [0.30, 12.0], [0.20, 13.0]]) {
    await page.clock.runFor(1000);
    await page.evaluate(([i, m]) => {
      window.lab.pushComputers([
        { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.20, 16, 13.0) },
        { computerId: "mac-air", label: "MacBook Air", reading: window.lab.fresh(8, i, 16, m, "normal") },
      ]);
    }, [idle, mem]);
    await settle();
    assert.deepEqual(await totalsOf(rail), ["2.4 / 8.0", "9.2 / 16.0 GB"], `paired holds before 5 s (idle=${idle})`);
  }
  assert.equal(await page.evaluate(() => window.usageCalls), 0, "zero per-run usage polls while paired computer is selected");

  // At 5 s boundary: paired bars update once to the newest reading (6.4 / 8.0, 13.0 / 16.0 GB).
  await page.clock.runFor(1000);
  await settle();
  assert.deepEqual(await totalsOf(rail), ["6.4 / 8.0", "13.0 / 16.0 GB"], "paired updates at 5 s boundary");
  assert.deepEqual(await totalsOf(list), ["6.4 / 8.0", "13.0 / 16.0 GB"], "list paired updates at 5 s boundary");
  assert.equal(await page.evaluate(() => window.usageCalls), 0, "usage still paused while paired selected");

  // Push fresh readings for both mid-interval (+1 s) and switch back to Workstation -> immediate update + usage polling resumes!
  await page.clock.runFor(1000);
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.25, 16, 12.5) },
      { computerId: "mac-air", label: "MacBook Air", reading: window.lab.fresh(8, 0.80, 16, 7.5, "normal") },
    ]);
  });
  await settle();
  await rail.getByRole("button", { name: "Workstation", exact: true }).click();
  await settle();
  assert.deepEqual(await totalsOf(rail), ["9.0 / 12.0", "12.5 / 16.0 GB"], "switching back to home shows latest home reading immediately");
  assert.ok(await page.evaluate(() => window.usageCalls) > 0, "per-run usage polling resumes on return to home");

  // Switch back to MacBook Air mid-interval -> shows latest paired reading (1.6 / 8.0, 7.5 / 16.0 GB) immediately!
  await rail.getByRole("button", { name: "MacBook Air", exact: true }).click();
  await settle();
  assert.deepEqual(await totalsOf(rail), ["1.6 / 8.0", "7.5 / 16.0 GB"], "switching to paired mid-interval shows latest reading immediately");

  // Custom 2 s pace updates paired readings at 2 s boundary, not 1 s.
  await page.evaluate(() => window.lab.setPace(2));
  await settle();
  await page.clock.runFor(1000);
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.25, 16, 12.5) },
      { computerId: "mac-air", label: "MacBook Air", reading: window.lab.fresh(8, 0.50, 16, 10.5, "normal") },
    ]);
  });
  await settle();
  assert.deepEqual(await totalsOf(rail), ["1.6 / 8.0", "7.5 / 16.0 GB"], "custom 2 s pace holds at 1 s");
  await page.clock.runFor(1000);
  await settle();
  assert.deepEqual(await totalsOf(rail), ["4.0 / 8.0", "10.5 / 16.0 GB"], "custom 2 s pace refreshes at 2 s");

  // Subscription count stays 1 per mounted surface (2 total for rail + list).
  assert.equal(await page.evaluate(() => window.lab.resourceReaders()), 2, "one computers.resources subscription per surface");

  // Hidden rail with an empty queue holds zero computers.resources subscriptions, subscribes when runs appear,
  // stays subscribed through the two-minute linger, and unsubscribes once rail.show(false) hides it.
  await page.evaluate(async () => {
    window.railKept.rail = null;
    window.railShown.rail = [];
    await window.lab.setLineEmpty(true);
    window.lab.patchHarness({ showList: false, railMountKey: 2 });
  });
  await settle();
  assert.equal(await page.evaluate(() => window.lab.resourceReaders()), 0, "hidden empty rail holds zero computers.resources subscriptions");
  assert.ok(await page.evaluate(() => window.railShown.rail.some(([shown]) => shown === false)), "empty rail calls rail.show(false)");

  await page.evaluate(() => window.lab.setLineEmpty(false));
  await settle();
  assert.equal(await page.evaluate(() => window.lab.resourceReaders()), 1, "active rail subscribes to computers.resources");

  await page.evaluate(async () => {
    window.railShown.rail = [];
    await window.lab.setLineEmpty(true);
  });
  await settle();
  assert.equal(await page.evaluate(() => window.lab.resourceReaders()), 1, "lingering rail stays subscribed during two-minute grace period");
  await page.clock.runFor(2 * 60_000 + 50);
  await settle();
  assert.ok(await page.evaluate(() => window.railShown.rail.some(([shown]) => shown === false)), "linger expiry calls rail.show(false)");
  assert.equal(await page.evaluate(() => window.lab.resourceReaders()), 0, "hidden rail after linger drops computers.resources subscription");

  assert.deepEqual(errors, []);
  console.log("computers journey passed: single-computer unchanged, paired picker & home-only queue, unknown/pressure/fallback, per-window independence, hidden-rail subscription gating, and pacing.");
} finally {
  await browser.close();
}
