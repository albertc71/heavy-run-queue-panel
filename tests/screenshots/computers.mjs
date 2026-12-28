import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { nextStep } from "../../receiver.server.ts";

// Asked for: replace wrapped computer tabs with a single-row popover selector bar and anchored
// dropdown showing status dot, Home tag, alert pill for other offline or pressure-warning machines,
// total count, chevron, and paced CPU/RAM percentages with micro-bars, filter input at 6+ computers,
// keyboard navigation, overlay mutual exclusion, menuOpen popup suppression, per-window independence,
// removal fallback, and home-only queue isolation.
const outputDir = process.argv[2];
if (outputDir) await mkdir(outputDir, { recursive: true });

// A home where no receiver is set up, as server.ts answers it; paired.mjs covers the queues themselves.
const noReceiver = nextStep(
  { platform: "linux", state: null, runs: false, firewall: "none" },
  "mac-air",
  { platform: "linux", home: "/home/ada", env: {}, uid: 1000 },
);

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
          { id: "g", taskId: "API-8", state: "waiting", joined: ago(4), demand: demand(1, 2) },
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
      const freshUsed = (cpu, usedCpu, totalGb, usedGb, memoryPressure) =>
        fresh(cpu, 1 - usedCpu / cpu, totalGb, usedGb, memoryPressure);

      const SAMPLE_FLEET = [
        { computerId: null, label: "home-box", reading: freshUsed(20, 4.0, 31, 22.9) },
        { computerId: "mac-air", label: "mac-air", reading: freshUsed(8, 2.4, 16, 9.2, "normal") },
        { computerId: "mac-studio", label: "mac-studio", reading: freshUsed(24, 14.2, 64, 54.8, "warning") },
        { computerId: "linux-build-01", label: "linux-build-01", reading: freshUsed(16, 15.4, 32, 24.6) },
        { computerId: "win-gpu-rig", label: "win-gpu-rig", reading: { status: "unknown", reason: "out-of-reach" } },
        { computerId: "mac-mini-ci", label: "mac-mini-ci", reading: freshUsed(10, 1.2, 16, 6.4, "normal") },
        { computerId: "dev-workstation-primary", label: "dev-workstation-primary", reading: freshUsed(16, 6.8, 64, 18.2) },
        { computerId: "mbp-m4-max", label: "mbp-m4-max", reading: freshUsed(16, 11.5, 48, 44.1, "critical") },
        { computerId: "ubuntu-arm-02", label: "ubuntu-arm-02", reading: freshUsed(8, 0.6, 16, 3.1) },
        { computerId: "win-test-vm", label: "win-test-vm", reading: { status: "unknown", reason: "stale" } },
      ];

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
      const invoke = async (name, input) => {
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
        if (name === "readPaired") {
          return {
            configured: false,
            counts: [],
            ...(input.computerId === null ? {} : {
              queue: { id: input.computerId, status: "waiting", remainingMs: 0 },
              setup: ${JSON.stringify(noReceiver)},
            }),
          };
        }
        throw new Error("unexpected invoke: " + name);
      };

      const point = { openTask: async () => true, draft: async () => true };
      const askListeners = new Set();
      const asks = {
        subscribe(fn) { askListeners.add(fn); return () => askListeners.delete(fn); },
        onFocus: () => () => {},
      };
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
                  <button
                    key={id}
                    aria-label={label}
                    onClick={() => { for (const fn of askListeners) fn(id, "click"); }}
                  ><Icon name={icon} /></button>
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
        fleet: SAMPLE_FLEET,
        fresh,
        ask(id) { for (const fn of askListeners) fn(id, "click"); },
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
  const openDropdown = async (frame) => {
    const trig = frame.locator(".hrq-comp-trig");
    if ((await trig.getAttribute("aria-expanded")) !== "true") await trig.click();
    await settle();
    await frame.locator(".hrq-comp-pop").waitFor();
  };
  const closeDropdown = async (frame) => {
    const trig = frame.locator(".hrq-comp-trig");
    if ((await trig.getAttribute("aria-expanded")) === "true") await trig.click();
    await settle();
  };
  const pickOption = async (frame, label) => {
    await openDropdown(frame);
    const exact = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
    await frame.locator(".hrq-comp-opt").filter({ has: page.locator(".hrq-comp-item-name", { hasText: exact }) }).click();
    await settle();
  };
  const checkBoxGeometry = async (frame, name, { checkDropdown = false, focusSelector = ".hrq-comp-trig" } = {}) => {
    const target = frame.locator(focusSelector).first();
    await target.evaluate((el) => {
      el.blur();
      el.focus({ focusVisible: true });
    });
    const metrics = await frame.evaluate((rootEl, opts) => {
      const section = rootEl.querySelector(":scope > section");
      const secRect = section.getBoundingClientRect();
      const el = section.querySelector(opts.focusSelector);
      const elRect = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const ow = cs.outlineStyle === "none" ? 0 : parseFloat(cs.outlineWidth) || 0;
      const oo = parseFloat(cs.outlineOffset) || 0;
      const spread = ow + oo;
      const pop = section.querySelector(".hrq-comp-pop");
      const popRect = pop?.getBoundingClientRect();
      const trig = section.querySelector(".hrq-comp-trig");
      const trigRect = trig?.getBoundingClientRect();
      const topBar = section.querySelector(".hrq-card-top.has-picker");
      const custBtn = topBar?.querySelector(":scope > .button");
      return {
        overflowX: section.scrollWidth - section.clientWidth,
        trigHeight: trigRect ? trigRect.height : null,
        hasOutline: cs.outlineStyle !== "none" && ow > 0,
        outline: `${cs.outlineStyle} ${cs.outlineWidth} offset ${cs.outlineOffset}`,
        ringInside:
          elRect.left - spread >= secRect.left - 0.5 &&
          elRect.right + spread <= secRect.right + 0.5 &&
          elRect.top - spread >= secRect.top - 0.5 &&
          elRect.bottom + spread <= secRect.bottom + 0.5,
        popInside: !popRect || (
          popRect.left >= secRect.left - 0.5 &&
          popRect.right <= secRect.right + 0.5 &&
          popRect.top >= secRect.top - 0.5 &&
          popRect.bottom <= secRect.bottom + 0.5
        ),
        inlineWithCustomize: !custBtn || !trigRect || (
          Math.abs(trigRect.top + trigRect.height / 2 - (custBtn.getBoundingClientRect().top + custBtn.getBoundingClientRect().height / 2)) < 4
          && trigRect.right <= custBtn.getBoundingClientRect().left + 0.5
        ),
      };
    }, { focusSelector });
    assert.ok(metrics.overflowX <= 1, `${name}: no horizontal overflow (${metrics.overflowX}px)`);
    assert.ok(metrics.trigHeight !== null && metrics.trigHeight <= 32, `${name}: single-row trigger height (${metrics.trigHeight}px)`);
    assert.equal(metrics.hasOutline, true, `${name}: focus ring is visible (${metrics.outline})`);
    assert.equal(metrics.ringInside, true, `${name}: focus ring stays inside frame (${metrics.outline})`);
    if (checkDropdown) assert.equal(metrics.popInside, true, `${name}: open dropdown stays unclipped inside frame`);
    assert.equal(metrics.inlineWithCustomize, true, `${name}: full-list trigger sits inline beside Customize`);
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

  // Single-computer full list with runs and total bars hidden keeps Customize on the left edge (matching main).
  await page.evaluate(() => window.lab.setDisplay("list", { showTotalBars: false }));
  await settle();
  const custLeftDiff = await list.evaluate((rootEl) => {
    const top = rootEl.querySelector(".hrq-card-top");
    const btn = top.querySelector("button");
    return Math.abs(btn.getBoundingClientRect().left - top.getBoundingClientRect().left);
  });
  assert.ok(custLeftDiff <= 1, `single-computer hidden bars keeps Customize at left edge (diff=${custLeftDiff}px)`);
  await page.evaluate(() => window.lab.setDisplay("list", {}));
  await settle();

  // 2. Fleet at 2, 4, and 10 computers: single-row closed selector bar, alert pill, unclipped dropdown, filter at 6+.
  await page.evaluate(() => {
    window.lab.patchHarness({ railWidth: 300, listWidth: 800 });
    window.lab.pushComputers(window.lab.fleet.slice(0, 2));
  });
  await page.clock.runFor(5000);
  await settle();
  assert.deepEqual(await totalsOf(rail), ["4.0 / 20.0", "22.9 / 31.0 GB"], "rail totals match home-box");
  assert.deepEqual(await totalsOf(list), ["4.0 / 20.0", "22.9 / 31.0 GB"], "list totals match home-box");
  assert.equal(await rail.locator(".hrq-comp-trig-name").innerText(), "home-box");
  assert.equal(await rail.locator(".hrq-comp-home-tag").innerText(), "Home");
  assert.equal(await rail.locator(".hrq-comp-trig-count").innerText(), "2");
  assert.equal(await rail.locator(".hrq-comp-alert-pill").count(), 0, "2 healthy computers: no alert pill");
  await checkBoxGeometry(rail, "rail-300-2");
  await checkBoxGeometry(list, "list-800-2");
  await snap(rail, "after-rail-2");
  await snap(list, "after-list-2");

  // 2 computers: no filter input in dropdown.
  await openDropdown(rail);
  assert.equal(await rail.locator(".hrq-comp-search").count(), 0, "2 computers: no filter input");
  assert.deepEqual(await rail.locator(".hrq-comp-item-name").allInnerTexts(), ["home-box", "mac-air"]);
  await closeDropdown(rail);

  // 4 computers: mac-studio (warning) => alert pill shows 1 (warn, not danger), still no filter input.
  await page.evaluate(() => window.lab.pushComputers(window.lab.fleet.slice(0, 4)));
  await settle();
  assert.equal(await rail.locator(".hrq-comp-trig-count").innerText(), "4");
  assert.equal(await rail.locator(".hrq-comp-alert-pill").innerText(), "1");
  assert.equal(await rail.locator(".hrq-comp-alert-pill.is-danger").count(), 0, "warning only: alert pill is warn, not danger");
  await checkBoxGeometry(rail, "rail-300-4");
  await snap(rail, "after-rail-4");
  await openDropdown(rail);
  assert.equal(await rail.locator(".hrq-comp-search").count(), 0, "4 computers: no filter input");
  await closeDropdown(rail);

  // 10 computers: 4 alerts including critical mbp-m4-max => danger alert pill, filter input shown, unclipped dropdown.
  await page.evaluate(() => window.lab.pushComputers(window.lab.fleet.slice(0, 10)));
  await settle();
  assert.equal(await rail.locator(".hrq-comp-trig-count").innerText(), "10");
  assert.equal(await rail.locator(".hrq-comp-alert-pill.is-danger").innerText(), "4");
  await checkBoxGeometry(rail, "rail-300-10");
  await checkBoxGeometry(list, "list-800-10");
  await snap(rail, "after-rail-10");
  await snap(list, "after-list-10");

  await page.evaluate(() => window.lab.patchHarness({ railWidth: 300, listWidth: 500 }));
  await settle();
  await checkBoxGeometry(list, "list-500-10");
  await snap(list, "after-list-10-500");

  // Open 10-computer dropdown on rail (300 px) and full list (800 px): verify geometry, ARIA roles, metrics, unknown labels, and filter.
  await page.evaluate(() => window.lab.patchHarness({ railWidth: 300, listWidth: 800 }));
  await settle();
  assert.equal(await rail.locator(".hrq-comp-trig").getAttribute("aria-haspopup"), "dialog", "trigger announces dialog popup");
  await openDropdown(rail);
  const dialogId = await rail.locator(".hrq-comp-pop").getAttribute("id");
  assert.ok(dialogId && (await rail.locator(".hrq-comp-trig").getAttribute("aria-controls")) === dialogId, "aria-controls references open dialog");
  assert.equal(await rail.locator(".hrq-comp-search").count(), 1, "10 computers: filter input shown");
  assert.equal(await rail.locator(".hrq-comp-search").evaluate((el) => document.activeElement === el), true, "search input focused on open");
  assert.deepEqual(await rail.locator(".hrq-comp-pop-head span").allInnerTexts(), ["COMPUTER", "CPU", "RAM", ""]);
  assert.equal(await rail.locator(".hrq-comp-opt").first().locator(".hrq-comp-item-name").innerText(), "home-box");
  assert.equal(await rail.locator(".hrq-comp-opt").first().getAttribute("aria-selected"), "true");
  assert.equal(await rail.locator('.hrq-comp-opt[data-computer-id="win-gpu-rig"] .hrq-comp-item-unknown').innerText(), "Out of reach");
  assert.equal(await rail.locator('.hrq-comp-opt[data-computer-id="win-test-vm"] .hrq-comp-item-unknown').innerText(), "Readings are stale");
  assert.equal(await rail.locator('.hrq-comp-opt[data-computer-id="mac-studio"] .hrq-comp-metric.is-warn').count(), 1);
  assert.equal(await rail.locator('.hrq-comp-opt[data-computer-id="linux-build-01"] .hrq-comp-metric.is-danger').count(), 1);
  assert.equal(await rail.locator('.hrq-comp-opt[data-computer-id="mbp-m4-max"] .hrq-comp-metric.is-danger').count(), 1);
  await checkBoxGeometry(rail, "rail-300-10-open", { checkDropdown: true, focusSelector: ".hrq-comp-opt" });
  const staleTruncated = await rail.locator('.hrq-comp-opt[data-computer-id="win-test-vm"] .hrq-comp-item-unknown').evaluate((el) => el.scrollWidth - el.clientWidth);
  assert.ok(staleTruncated <= 1, `Readings are stale fits untruncated on 300px rail (overflow=${staleTruncated}px)`);
  await snap(rail, "after-rail-10-open");

  // Substring filter + empty state + two-step Escape (clear query first, close & restore focus second).
  await rail.locator(".hrq-comp-search").fill("win");
  await settle();
  assert.deepEqual(await rail.locator(".hrq-comp-item-name").allInnerTexts(), ["win-gpu-rig", "win-test-vm"]);
  await snap(rail, "after-rail-10-filtered");
  await rail.locator(".hrq-comp-search").fill("zzz");
  await settle();
  assert.equal(await rail.locator(".hrq-comp-empty").innerText(), "No computers match “zzz”.");
  assert.equal(await rail.locator('[role="listbox"] .hrq-comp-empty').count(), 0, "empty status sits outside role=listbox");
  await page.keyboard.press("Escape");
  await settle();
  assert.equal(await rail.locator(".hrq-comp-pop").count(), 1, "first Escape clears query and keeps dropdown open");
  assert.equal(await rail.locator(".hrq-comp-search").inputValue(), "");
  assert.equal(await rail.locator(".hrq-comp-opt").count(), 10);
  await page.keyboard.press("Escape");
  await settle();
  assert.equal(await rail.locator(".hrq-comp-pop").count(), 0, "second Escape closes dropdown");
  assert.equal(await rail.locator(".hrq-comp-trig").evaluate((el) => document.activeElement === el), true, "focus returns to trigger after Escape");

  // ArrowDown/ArrowUp navigation and Enter selection: select mbp-m4-max (the lone critical computer).
  await openDropdown(rail);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-computer-id")), "win-test-vm");
  await rail.locator(".hrq-comp-search").fill("mbp");
  await settle();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await settle();
  assert.equal(await rail.locator(".hrq-comp-trig-name").innerText(), "mbp-m4-max");
  assert.equal(await rail.locator(".hrq-comp-alert-pill").innerText(), "3", "excluding lone critical leaves 3 alerts");
  assert.equal(await rail.locator(".hrq-comp-alert-pill.is-danger").count(), 0, "alert pill downgrades to warn when critical machine is selected");
  assert.equal(await rail.locator(".hrq-comp-pop").count(), 0, "Enter closes dropdown");
  assert.equal(await rail.locator(".hrq-comp-trig").evaluate((el) => el.matches(":focus-visible")), true, "Enter pick keeps visible focus ring on trigger");
  await rail.getByRole("button", { name: "Show home-box’s queue" }).click();
  await settle();

  // Long active hostname truncates with ellipsis on the 300 px rail without widening the frame.
  await page.evaluate(() => {
    const longFleet = window.lab.fleet.map((entry) =>
      entry.computerId === "dev-workstation-primary"
        ? { ...entry, label: "engineering-linux-workstation-primary-01" }
        : entry);
    window.lab.pushComputers(longFleet);
  });
  await settle();
  await openDropdown(rail);
  await rail.locator(".hrq-comp-search").fill("engineering-linux");
  await settle();
  await rail.locator('.hrq-comp-opt[data-computer-id="dev-workstation-primary"]').click();
  await settle();
  assert.equal(await rail.locator(".hrq-comp-trig-name").innerText(), "engineering-linux-workstation-primary-01");
  assert.equal(await rail.locator(".hrq-comp-trig").evaluate((el) => el.matches(":focus-visible")), false, "mouse pick leaves no forced focus ring on trigger");
  const longCheck = await rail.evaluate((rootEl) => {
    const section = rootEl.querySelector(":scope > section");
    const nameEl = section.querySelector(".hrq-comp-trig-name");
    const cs = getComputedStyle(nameEl);
    return {
      truncated: nameEl.scrollWidth > nameEl.clientWidth,
      textOverflow: cs.textOverflow,
      overflowX: section.scrollWidth - section.clientWidth,
    };
  });
  assert.equal(longCheck.truncated, true, "long active hostname truncates inside 300 px rail trigger");
  assert.equal(longCheck.textOverflow, "ellipsis", "long active hostname uses ellipsis");
  assert.ok(longCheck.overflowX <= 1, `long active hostname does not widen frame (${longCheck.overflowX}px)`);
  await snap(rail, "after-rail-10-long");
  await rail.getByRole("button", { name: "Show home-box’s queue" }).click();
  await page.evaluate(() => window.lab.pushComputers(window.lab.fleet.slice(0, 10)));
  await settle();

  // Open dropdown on full list and capture.
  await openDropdown(list);
  await checkBoxGeometry(list, "list-800-10-open", { checkDropdown: true, focusSelector: ".hrq-comp-opt" });
  await snap(list, "after-list-10-open");
  await closeDropdown(list);

  // Narrow full list (500 px) with open dropdown stays unclipped and inside card.
  await page.evaluate(() => window.lab.patchHarness({ railWidth: 320, listWidth: 500 }));
  await settle();
  await openDropdown(list);
  await checkBoxGeometry(list, "list-500-10-open", { checkDropdown: true, focusSelector: ".hrq-comp-opt" });
  await closeDropdown(list);
  await page.evaluate(() => window.lab.patchHarness({ railWidth: 320, listWidth: 800 }));
  await settle();

  // 3. Overlay mutual exclusion (PaceMenu/ViewMenu vs ComputerPicker) & menuOpen popup suppression on both surfaces.
  await rail.locator(".hrq-zen-row").first().click();
  await settle();
  assert.equal(await rail.getByRole("dialog").count(), 1, "run details popup pinned on rail");
  await openDropdown(rail);
  assert.equal(await rail.locator(".hrq-tip").count(), 0, "menuOpen suppresses run popup on rail");
  await rail.locator(".hrq-zen-row").last().hover({ force: true });
  await settle();
  assert.equal(await rail.locator(".hrq-tip").count(), 0, "menuOpen suppresses hover popup while rail dropdown is open");
  assert.equal(await rail.locator(".hrq-comp-pop").count(), 1);
  const minHeightOpen = await rail.locator(".hrq").evaluate((el) => parseFloat(el.style.minHeight) || 0);
  assert.ok(minHeightOpen > 200, `rail minHeight reserved while dropdown open (${minHeightOpen}px)`);

  // Header menu ask closes computer dropdown and opens PaceMenu.
  await page.evaluate(() => window.lab.ask("pace"));
  await settle();
  assert.equal(await rail.locator(".hrq-comp-pop").count(), 0, "PaceMenu closes computer dropdown");
  assert.equal(await rail.locator(".hrq-pace").count(), 1, "PaceMenu opened");
  // Clicking the exposed left side of the computer trigger closes PaceMenu and opens the computer dropdown.
  await rail.locator(".hrq-comp-trig").click({ position: { x: 16, y: 15 } });
  await settle();
  await rail.locator(".hrq-comp-pop").waitFor();
  assert.equal(await rail.locator(".hrq-pace").count(), 0, "computer dropdown closes PaceMenu");
  assert.equal(await rail.locator(".hrq-comp-pop").count(), 1);
  // Pressing the view header button while the computer dropdown is open switches cleanly to ViewMenu.
  await page.evaluate(() => window.lab.ask("view"));
  await settle();
  assert.equal(await rail.locator(".hrq-comp-pop").count(), 0, "ViewMenu closes computer dropdown");
  assert.equal(await rail.locator(".hrq-view-menu").count(), 1, "ViewMenu opened");
  await page.keyboard.press("Escape");
  await settle();
  assert.equal(await rail.locator(".hrq").evaluate((el) => el.style.minHeight), "", "closing overlays clears rail minHeight");

  // Full list menuOpen suppression (pinned and hovered) & minHeight reservation.
  await list.locator(".hrq-zen-row").first().click();
  await settle();
  assert.equal(await list.locator(".hrq-tip").count(), 1, "run details popup pinned on list");
  await openDropdown(list);
  assert.equal(await list.locator(".hrq-tip").count(), 0, "menuOpen suppresses run popup on list");
  await list.locator(".hrq-zen-row").last().hover({ force: true });
  await settle();
  assert.equal(await list.locator(".hrq-tip").count(), 0, "menuOpen suppresses hover popup while list dropdown is open");
  assert.ok(await list.locator(".hrq-card").evaluate((el) => (parseFloat(el.style.minHeight) || 0) > 200), "list minHeight reserved while dropdown open");
  await closeDropdown(list);
  assert.equal(await list.locator(".hrq-card").evaluate((el) => el.style.minHeight), "", "closing dropdown clears list minHeight");

  // 4. Switch to 2-computer Workstation + MacBook Air feed for home-only queue, Room map, Ask CostBox, paired views, unknown/pressure/fallback.
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.35, 16, 11.4) },
      { computerId: "mac-air", label: "MacBook Air", reading: window.lab.fresh(8, 0.70, 16, 9.2, "normal") },
    ]);
  });
  await page.clock.runFor(5000);
  await settle();

  for (const [name, frame] of [["rail", rail], ["list", list]]) {
    assert.equal(await frame.locator(".hrq-comp-trig-name").innerText(), "Workstation", `${name}: home selected initially`);
    assert.equal(await frame.locator(".hrq-comp-trig-count").innerText(), "2", `${name}: count is 2`);
    assert.equal(await frame.locator(".hrq-total-bars").getAttribute("aria-label"), "Workstation resource total");
  }

  // Room map and Ask-to-start-sooner while home is selected stay bound strictly to Workstation (12 CPUs / 16 GB).
  await page.evaluate(() => window.lab.setView("room"));
  await settle();
  await rail.locator(".hrq-lane-s").first().waitFor();
  // A fifth of the Workstation's 4.2 idle processors is kept back.
  assert.equal(await rail.locator(".hrq-lane-s").nth(0).innerText(), "3.36 free for runs");
  await rail.getByRole("region", { name: "Waiting requests" }).getByRole("button", { name: /^QA-12\./ }).first().click();
  await rail.getByRole("button", { name: "Ask to start QA-12 sooner" }).click();
  await rail.getByRole("radio", { name: /Skip the wait for this version only/ }).check();
  const costText = (await rail.locator(".hrq-cost").innerText()).replace(/\s+/g, " ");
  assert.match(costText, /CPU 10\.8 \/ 12/, "Ask CostBox uses home 12 CPUs, never paired 8 CPUs");
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.lab.setView("zen"));
  await settle();

  // Switch to MacBook Air on rail even when home has totalScope: "running" and showTotalBars: false.
  await page.evaluate(() => window.lab.setDisplay("rail", { showTotalBars: false, totalScope: "running" }));
  await settle();
  assert.equal(await rail.locator(".hrq-total-bars").count(), 0, "home hides total bars when showTotalBars is false");
  await pickOption(rail, "MacBook Air");
  assert.deepEqual(await totalsOf(rail), ["2.4 / 8.0", "9.2 / 16.0 GB"], "paired selection always shows paired CPU/RAM bars");
  assert.equal(await rail.locator(".hrq-total-bars").getAttribute("aria-label"), "MacBook Air resource total");
  assert.equal(await rail.locator(".hrq-zen-row, .hrq-rrow, .hrq-wait-row, .hrq-lane, .hrq-tile, .hrq-tl-row").count(), 0, "zero home queue rows render under paired computer");
  const noticeText = (await rail.locator(".hrq-comp-notice").innerText()).replace(/\s+/g, " ");
  assert.match(noticeText, /^MacBook Air can send its queue here if it is on the same network\. Run this on Workstation: /);
  assert.ok(noticeText.includes(noReceiver.command), "the notice holds the receiver's whole install command");
  assert.doesNotMatch(noticeText, /\d (running|waiting)/, "the home's own runs are not counted under another computer");

  await page.evaluate(() => window.lab.setDisplay("rail", {}));
  await settle();
  await snap(rail, "after-rail-paired");

  await pickOption(list, "MacBook Air");
  assert.deepEqual(await totalsOf(list), ["2.4 / 8.0", "9.2 / 16.0 GB"], "list shows paired CPU/RAM bars");
  assert.equal(await list.locator(".hrq-zen-row, .hrq-rrow, .hrq-wait-row").count(), 0, "list hides home queue rows while paired selected");
  await snap(list, "after-list-paired");

  // Unknown readings, missing memoryUsedBytes (dash, never 0%), memory pressure, and removal fallback.
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.35, 16, 11.4) },
      { computerId: "mac-air", label: "MacBook Air", reading: { status: "unknown", reason: "out-of-reach" } },
    ]);
  });
  await settle();
  assert.deepEqual(await totalsOf(rail), ["—", "—"], "out-of-reach clears paired bars immediately");
  assert.equal(await rail.locator(".hrq-comp-status").innerText(), "Out of reach");
  assert.equal(await rail.locator(".hrq-comp-trig .hrq-comp-dot.is-offline").count(), 1, "trigger dot turns offline when paired machine is out of reach");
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
  await openDropdown(rail);
  const macMetrics = await rail.locator('.hrq-comp-opt[data-computer-id="mac-air"] .hrq-comp-metric').allInnerTexts();
  assert.deepEqual(macMetrics, ["30%", "—"], "dropdown shows dash for missing memoryUsedBytes, never 0%");
  await closeDropdown(rail);

  await page.clock.runFor(5000);
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.35, 16, 11.4) },
      { computerId: "mac-air", label: "MacBook Air", reading: window.lab.fresh(8, 0.50, 16, 14.5, "critical") },
    ]);
  });
  await settle();
  assert.equal(await rail.locator(".hrq-comp-pressure.is-critical").innerText(), "Memory pressure: critical");

  // Removing the last paired computer while the dropdown is open closes it and clears menuOpen/minHeight on both surfaces.
  await openDropdown(rail);
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.35, 16, 11.4) },
    ]);
  });
  await settle();
  assert.equal(await rail.locator(".hrq-comp-pick").count(), 0, "rail picker hides when paired computer leaves");
  assert.equal(await list.locator(".hrq-comp-pick").count(), 0, "list picker hides when paired computer leaves");
  assert.equal(await rail.locator(".hrq-comp-notice").count(), 0, "paired notice clears on fallback");
  assert.ok(await rail.locator(".hrq-zen-row").count() > 0, "home queue rows restored on fallback");
  assert.deepEqual(await totalsOf(rail), ["7.8 / 12.0", "11.4 / 16.0 GB"]);
  assert.equal(await rail.locator(".hrq").evaluate((el) => el.style.minHeight), "", "rail minHeight cleared after last paired leaves");
  await rail.locator(".hrq-zen-row").first().click();
  await settle();
  assert.equal(await rail.locator(".hrq-tip").count(), 1, "rail menuOpen cleared so run details open after last paired leaves");
  await page.keyboard.press("Escape");
  await settle();

  // Repeat with the full-list dropdown open while the last paired computer leaves.
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.35, 16, 11.4) },
      { computerId: "mac-air", label: "MacBook Air", reading: window.lab.fresh(8, 0.70, 16, 9.2, "normal") },
    ]);
  });
  await settle();
  await openDropdown(list);
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.35, 16, 11.4) },
    ]);
  });
  await settle();
  assert.equal(await list.locator(".hrq-comp-pick").count(), 0, "list picker hides when paired computer leaves while open");
  assert.equal(await list.locator(".hrq-card").evaluate((el) => el.style.minHeight), "", "list minHeight cleared after last paired leaves");
  await list.locator(".hrq-zen-row").first().click();
  await settle();
  assert.equal(await list.locator(".hrq-tip").count(), 1, "list menuOpen cleared so run details open after last paired leaves");
  await page.keyboard.press("Escape");
  await settle();

  // Deictic home label ("this computer") normalizes to "Home computer".
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "this computer", reading: window.lab.fresh(12, 0.35, 16, 11.4) },
      { computerId: "mac-air", label: "MacBook Air", reading: window.lab.fresh(8, 0.70, 16, 9.2, "normal") },
    ]);
  });
  await settle();
  await openDropdown(rail);
  assert.deepEqual(await rail.locator(".hrq-comp-item-name").allInnerTexts(), ["Home computer", "MacBook Air"], "picker never shows deictic 'this computer'");
  await closeDropdown(rail);
  await pickOption(rail, "MacBook Air");
  const deicticNotice = (await rail.locator(".hrq-comp-notice").innerText()).replace(/\s+/g, " ");
  assert.match(deicticNotice, /on the same network\. Run this on the home computer: /);
  await rail.getByRole("button", { name: "Show home computer’s queue", exact: true }).click();
  await settle();

  // Restore Workstation + MacBook Air and test return button.
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.35, 16, 11.4) },
      { computerId: "mac-air", label: "MacBook Air", reading: window.lab.fresh(8, 0.70, 16, 9.2, "normal") },
    ]);
  });
  await settle();
  assert.equal(await rail.locator(".hrq-comp-notice").count(), 0, "re-pairing does not auto-jump back after unpairing cleared stale pick");
  await pickOption(rail, "MacBook Air");
  await rail.getByRole("button", { name: "Show Workstation’s queue" }).click();
  await settle();
  assert.equal(await rail.locator(".hrq-comp-notice").count(), 0, "Show Workstation’s queue returns to home");
  assert.deepEqual(await totalsOf(rail), ["7.8 / 12.0", "11.4 / 16.0 GB"]);

  // 5. Per-window independence: two rails and one list on one store keep separate selections with zero store writes.
  await pickOption(list, "Workstation");
  await page.evaluate(() => window.lab.patchHarness({ showRail2: true }));
  await settle();
  const rail2 = page.locator("#rail2");
  await rail2.locator(".hrq-comp-pick").waitFor();

  await page.evaluate(() => window.lab.clearWrites());
  await pickOption(rail2, "MacBook Air");
  assert.deepEqual(await page.evaluate(() => window.storeWrites), [], "picking a computer makes zero writes to shared PanelStore");
  assert.deepEqual(await totalsOf(rail), ["7.8 / 12.0", "11.4 / 16.0 GB"], "window 1 remains on home");
  assert.ok(await rail.locator(".hrq-zen-row").count() > 0, "window 1 keeps home queue");
  assert.deepEqual(await totalsOf(rail2), ["2.4 / 8.0", "9.2 / 16.0 GB"], "window 2 shows paired computer");
  assert.equal(await rail2.locator(".hrq-comp-notice").count(), 1, "window 2 shows paired notice");

  // Remount rail2 with rail.kept and empty home queue.
  await page.evaluate(async () => {
    window.railShown.rail2 = [];
    await window.lab.setLineEmpty(true);
    window.lab.patchHarness({ rail2MountKey: 2 });
  });
  await settle();
  assert.deepEqual(await totalsOf(rail2), ["2.4 / 8.0", "9.2 / 16.0 GB"], "remounted rail2 restores kept paired computer");
  assert.equal(await rail2.locator(".hrq-comp-notice").count(), 1);
  assert.ok(await page.evaluate(() => window.railShown.rail2.some(([shown]) => shown === true)), "rail stays visible while kept paired computer is selected");
  await page.evaluate(async () => {
    await window.lab.setLineEmpty(false);
    window.lab.patchHarness({ showRail2: false });
  });
  await settle();

  // LineCard per-card kept survives remount and honors newer card.revision data.
  await pickOption(list, "MacBook Air");
  assert.deepEqual(await page.evaluate(() => window.cardKept), { computerId: "mac-air", dataRevision: 1 });
  await page.evaluate(() => window.lab.patchHarness({ listMountKey: 2 }));
  await settle();
  assert.deepEqual(await totalsOf(list), ["2.4 / 8.0", "9.2 / 16.0 GB"], "remounted LineCard restores kept paired computer");
  await page.evaluate(() => window.lab.patchHarness({ cardData: { computerId: null }, cardRevision: 2 }));
  await settle();
  assert.deepEqual(await totalsOf(list), ["7.8 / 12.0", "11.4 / 16.0 GB"], "newer card.revision data switches LineCard");

  // 6. Pacing on paired readings, fleet percentages, immediate structural flush, dropdown-open flush, and pausing /proc usage polling.
  await pickOption(rail, "MacBook Air");
  await pickOption(list, "MacBook Air");
  await page.evaluate(() => window.lab.clearUsageCalls());
  assert.deepEqual(await totalsOf(rail), ["2.4 / 8.0", "9.2 / 16.0 GB"]);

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

  await page.clock.runFor(1000);
  await settle();
  assert.deepEqual(await totalsOf(rail), ["6.4 / 8.0", "13.0 / 16.0 GB"], "paired updates at 5 s boundary");
  assert.deepEqual(await totalsOf(list), ["6.4 / 8.0", "13.0 / 16.0 GB"], "list paired updates at 5 s boundary");
  assert.equal(await page.evaluate(() => window.usageCalls), 0, "usage still paused while paired selected");

  // Mid-interval routine tick (+1 s) is buffered; opening dropdown flushes fleet percentages immediately!
  await page.clock.runFor(1000);
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.25, 16, 12.5) },
      { computerId: "mac-air", label: "MacBook Air", reading: window.lab.fresh(8, 0.80, 16, 7.5, "normal") },
    ]);
  });
  await settle();
  // Totals on paired body still hold the paced value while dropdown is closed.
  assert.deepEqual(await totalsOf(rail), ["6.4 / 8.0", "13.0 / 16.0 GB"], "closed body holds reading mid-interval");
  await openDropdown(rail);
  const flushedMetrics = await rail.locator('.hrq-comp-opt[data-computer-id="mac-air"] .hrq-comp-metric').allInnerTexts();
  assert.deepEqual(flushedMetrics, ["20%", "47%"], "opening dropdown flushes buffered fleet percentages immediately");
  await closeDropdown(rail);

  // Mid-interval structural status change (warning pressure on a third computer) updates alert pill immediately!
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.25, 16, 12.5) },
      { computerId: "mac-air", label: "MacBook Air", reading: window.lab.fresh(8, 0.80, 16, 7.5, "normal") },
      { computerId: "studio", label: "Mac Studio", reading: window.lab.fresh(24, 0.5, 64, 52, "warning") },
    ]);
  });
  await settle();
  assert.equal(await rail.locator(".hrq-comp-trig-count").innerText(), "3", "adding a computer flushes immediately");
  assert.equal(await rail.locator(".hrq-comp-alert-pill").innerText(), "1", "new warning alert flushes immediately");

  // Back to 2 computers, return to Workstation -> immediate update + usage polling resumes.
  await page.evaluate(() => {
    window.lab.pushComputers([
      { computerId: null, label: "Workstation", reading: window.lab.fresh(12, 0.25, 16, 12.5) },
      { computerId: "mac-air", label: "MacBook Air", reading: window.lab.fresh(8, 0.80, 16, 7.5, "normal") },
    ]);
  });
  await settle();
  await pickOption(rail, "Workstation");
  assert.deepEqual(await totalsOf(rail), ["9.0 / 12.0", "12.5 / 16.0 GB"], "switching back to home shows latest home reading immediately");
  assert.ok(await page.evaluate(() => window.usageCalls) > 0, "per-run usage polling resumes on return to home");

  await pickOption(rail, "MacBook Air");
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
  console.log("computers journey passed: single-computer hidden, popover bar & dropdown at 2/4/10 computers, filter & keyboard nav, mutual exclusion, menuOpen suppression, pacing & structural flush, per-window independence, hidden-rail gating, and fallback.");
} finally {
  await browser.close();
}
