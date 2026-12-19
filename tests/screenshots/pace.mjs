import assert from "node:assert/strict";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { paceToMs } from "../../line.ts";
import { createUsageSampler } from "../../proc-usage.ts";
import { DEFAULT_SECONDS, paceSeconds } from "../../words.ts";

// Asked for (check-interval refresh): every reading and redraw path on the rail and full list — processors bar, memory bar,
// other apps, free, reserved, header totals, run rows (Room map Now/ask, Table, Tiles, Timeline), Recent trends,
// RunDetails/RoomDetails/MemoryNow and Ask-to-start-sooner CostBox — must refresh at the Check every N seconds
// interval chosen in the clock dropdown (default 5 s), not every 1-2 s.
const bundle = await build({
  absWorkingDir: import.meta.dirname,
  stdin: {
    sourcefile: "pace-journey.jsx",
    resolveDir: import.meta.dirname,
    loader: "jsx",
    contents: `
      import { createRoot } from "react-dom/client";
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
        { id: "APP-7", key: "APP-7", projectId: "p1", title: "Build the desktop app", shortTitle: "Desktop build", priority: 1, status: "active" },
        { id: "DOC-2", key: "DOC-2", projectId: "p2", title: "Render the guide preview", shortTitle: "Guide preview", priority: 2, status: "active" },
        { id: "QA-12", key: "QA-12", projectId: "p3", title: "Run the browser tests", shortTitle: "Browser tests", priority: 1, status: "active" },
      ];
      const runningLine = () => ({
        at: Date.now(),
        runs: [
          { id: "a", taskId: "APP-7", state: "running", joined: ago(19), admitted: ago(17), demand: demand(4, 6) },
          { id: "b", taskId: "DOC-2", state: "running", joined: ago(10), admitted: ago(7), demand: demand(2, 3) },
          { id: "d", taskId: "QA-12", state: "waiting", joined: ago(5), demand: demand(3, 4), aheadAtJoin: 0 },
        ],
      });
      const waitingOnlyLine = () => ({
        at: Date.now(),
        runs: [
          { id: "d", taskId: "QA-12", state: "waiting", joined: ago(5), demand: demand(3, 4), aheadAtJoin: 0 },
        ],
      });

      const saved = new Map([[LINE_KEY, runningLine()]]);
      const listeners = new Set();
      const store = {
        async get(key) { return saved.get(key); },
        async set(key, value) { saved.set(key, value); for (const fn of listeners) fn(key); },
        async delete(key) { saved.delete(key); for (const fn of listeners) fn(key); },
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      };

      const resourceListeners = new Set();
      let currentRes = {
        computers: [{
          computerId: null,
          label: "this computer",
          reading: {
            status: "fresh", ageMs: 200, memoryUsedBytes: Math.round(10.0 * GB),
            observation: { status: "sampled", epoch: "e1", sequence: 1, sampleMs: 1000, cpu: { logicalCpus: 12, idleFraction: 0.5 }, memory: { totalBytes: 16 * GB } },
          },
        }],
      };
      const reads = {
        subscribe(name, args, receive) {
          if (typeof args === "function") [args, receive] = [undefined, args];
          if (name === "computers.resources") {
            resourceListeners.add(receive);
            receive(currentRes);
            return () => resourceListeners.delete(receive);
          }
          if (name === "tasks.board") {
            receive({ tasks, projects: [{ id: "p1", key: "APP", name: "APP" }, { id: "p2", key: "DOC", name: "DOC" }, { id: "p3", key: "QA", name: "QA" }] });
            return () => {};
          }
          return () => {};
        },
      };

      window.usageCalls = [];
      window.inFlightUsage = 0;
      async function invoke(name, input) {
        if (name === "read") return saved.get(LINE_KEY);
        if (name === "supported") return true;
        if (name === "pace") {
          const seconds = await window.hostPace(input);
          await store.set(PACE_KEY, { seconds });
          return;
        }
        if (name === "usage") {
          const now = Date.now();
          window.usageCalls.push(now - start);
          const running = (saved.get(LINE_KEY)?.runs ?? []).filter((r) => r.state === "running").map((r) => r.id);
          window.inFlightUsage++;
          try {
            return await window.hostUsage(now, saved.get(PACE_KEY) ?? null, running);
          } finally {
            window.inFlightUsage--;
          }
        }
        throw new Error("unexpected " + name);
      }

      window.lab = {
        pushResource(idleFraction, usedGb, status = "fresh") {
          currentRes = {
            computers: [{
              computerId: null,
              label: "this computer",
              reading: status === "fresh" ? {
                status: "fresh", ageMs: 200, memoryUsedBytes: Math.round(usedGb * GB),
                observation: { status: "sampled", epoch: "e1", sequence: 2, sampleMs: 1000, cpu: { logicalCpus: 12, idleFraction }, memory: { totalBytes: 16 * GB } },
              } : { status: "unknown", reason: "stale" },
            }],
          };
          for (const fn of resourceListeners) fn(currentRes);
        },
        setLine(kind) { return store.set(LINE_KEY, kind === "waiting" ? waitingOnlyLine() : runningLine()); },
        setView(view) { return store.set(VIEW_KEY, { view, where: "both" }); },
        setDisplay(surface, setting) { return store.set(DISPLAY_KEYS[surface], setting); },
        clearLog() { window.usageCalls = []; },
      };

      let press;
      const asks = { subscribe(fn) { press = fn; return () => { press = undefined; }; } };
      const point = { openTask: async () => {}, draft: async () => true };

      function App() {
        const props = { store, reads, invoke, point, asks, cards: { emit: () => {} } };
        return <>
          <style>{frame}</style>
          <aside id="rail">
            <header>{manifest.title}
              {manifest.header.map(({ id, label }) => (
                <button key={id} aria-label={label} onClick={() => press?.(id, "click")}>{id}</button>
              ))}
            </header>
            <section><Panel {...props} /></section>
          </aside>
          <article id="list">
            <header>Heavy-run queue · this computer</header>
            <section><LineCard {...props} /></section>
          </article>
        </>;
      }
      createRoot(document.getElementById("root")).render(<App />);
    `,
  },
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: { ".css": "text" },
  nodePaths: [join(import.meta.dirname, "node_modules")],
  alias: { "@infinitary/ui": "./ui.jsx", react: "./node_modules/react" },
  define: { "process.env.NODE_ENV": '"production"' },
});

const GB = 2 ** 30;
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1200 }, offline: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const startMs = Date.parse("2026-12-18T18:00:00Z");
  let serverClock = startMs;
  let lastProcClock = startMs;
  let cpuA = 0;
  let cpuB = 0;
  let profile = { rateA: 2.0, gbA: 4.0, rateB: 1.0, gbB: 2.0 };
  let activeIds = ["a", "b"];
  let procScans = 0;

  const sampler = createUsageSampler({
    platform: () => "linux",
    now: () => serverClock,
    readHolds: async () => activeIds.map((id, i) => ({ id, pid: 100 + i, started: "linux:10" })),
    readProcPass: async () => {
      procScans++;
      const dt = Math.max(0, serverClock - lastProcClock);
      cpuA += dt * profile.rateA;
      cpuB += dt * profile.rateB;
      lastProcClock = serverClock;
      return {
        began: serverClock,
        bootAt: serverClock,
        rows: [
          { pid: 100, group: 100, started: "linux:10", seenAt: serverClock, cpuMs: cpuA, residentBytes: Math.round(profile.gbA * GB) },
          { pid: 101, group: 101, started: "linux:10", seenAt: serverClock, cpuMs: cpuB, residentBytes: Math.round(profile.gbB * GB) },
        ],
      };
    },
  });

  let usageGate = null;
  let usageGateWaiters = 0;
  const holdNextUsage = (limit = Infinity) => {
    let release;
    const promise = new Promise((resolve) => { release = resolve; });
    const gate = { promise, release, remaining: limit };
    usageGate = gate;
    return () => {
      if (usageGate === gate) usageGate = null;
      gate.release();
    };
  };
  const releaseHeldUsage = () => {
    const gate = usageGate;
    usageGate = null;
    gate?.release();
  };

  await page.exposeFunction("hostPace", (input) => {
    const seconds = paceSeconds(input);
    if (seconds === undefined) throw new Error("Enter a number of seconds above 0.");
    sampler.setInterval(paceToMs(seconds));
    return seconds;
  });
  await page.exposeFunction("hostUsage", async (now, storedPace, runningIds) => {
    let sampleNow = now;
    const gate = usageGate;
    if (gate && gate.remaining > 0) {
      gate.remaining--;
      usageGateWaiters++;
      await gate.promise;
      sampleNow = await page.evaluate(() => Date.now());
    }
    serverClock = sampleNow;
    activeIds = runningIds;
    const ms = paceToMs(paceSeconds(storedPace) ?? DEFAULT_SECONDS);
    return sampler.sample(ms);
  });

  await page.clock.install({ time: new Date(startMs) });
  await page.clock.pauseAt(new Date(startMs));
  await page.setContent('<main id="root"></main>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });

  // Wait for any in-flight Node bridge usage call and flush React's MessageChannel commit queue without advancing fake time.
  const settle = async (allowInFlight = false) => {
    await page.clock.runFor(0);
    if (!allowInFlight) await page.waitForFunction(() => window.inFlightUsage === 0);
    await page.evaluate(async () => {
      for (let i = 0; i < 3; i++) {
        await new Promise((resolve) => {
          const channel = new MessageChannel();
          channel.port1.onmessage = () => resolve();
          channel.port2.postMessage(null);
        });
      }
    });
  };
  await page.evaluate(() => lab.setView("room"));
  await settle();
  await page.locator("#rail .hrq-total-value").first().waitFor();

  // Advance one 5 s cycle so both runs have their first CPU delta too (first pass only has memory).
  await page.clock.runFor(5000);
  await settle();
  await page.locator("#rail .hrq-seg.other").first().waitFor();
  await page.locator("#list .hrq-seg.other").first().waitFor();

  const snapshot = async () => {
    const dom = await page.evaluate(() => {
      const read = (id) => {
        const el = document.getElementById(id);
        return {
          totals: [...el.querySelectorAll(".hrq-total-value")].map((b) => b.textContent.split(" / ")[0]),
          lanes: [...el.querySelectorAll(".hrq-lane")].map((lane) => ({
            label: lane.querySelector(".hrq-lane-l")?.textContent,
            heading: lane.querySelector(".hrq-lane-s")?.textContent,
            otherFlex: lane.querySelector(".hrq-seg.other")?.style.flex ?? null,
            freeFlex: lane.querySelector(".hrq-seg.rest")?.style.flex ?? null,
            reservedFlex: lane.querySelector(".hrq-seg.reserved")?.style.flex ?? null,
            fills: [...lane.querySelectorAll(".hrq-seg.run .hrq-seg-fill")].map((f) => f.style.width),
          })),
          rows: [...el.querySelectorAll(".hrq-matrix .hrq-rrow, .hrq-tbl-use, .hrq-live-runs .hrq-rrow, .hrq-tile.run, .hrq-tl-couple, .hrq-zen-row.is-running")].map((r) =>
            r.classList.contains("hrq-zen-row") ? [...r.querySelectorAll(".hrq-zen-use span")].map((b) => b.textContent.split(" ")[0]) : [...r.querySelectorAll(".hrq-math-num b")].map((b) => b.textContent)
          ),
          keys: [...el.querySelectorAll(".hrq-room-keys span")].map((s) => s.textContent.trim()),
        };
      };
      return { rail: read("rail"), list: read("list"), calls: [...window.usageCalls] };
    });
    return { ...dom, scans: procScans };
  };

  // 1. Default 5 s cadence (with Reserved room on to verify reserved blocks too):
  await page.evaluate(() => Promise.all(["rail", "list"].map((s) => lab.setDisplay(s, { showReserved: true }))));
  await settle();
  await page.locator("#rail .hrq-seg.reserved").first().waitFor();
  await page.locator("#list .hrq-seg.reserved").first().waitFor();

  await page.clock.runFor(5000);
  await settle();
  await page.evaluate(() => lab.clearLog());
  const base = await snapshot();
  assert.deepEqual(base.rail.totals, ["6.0", "10.0"]);
  assert.deepEqual(base.list.totals, ["6.0", "10.0"]);
  assert.equal(base.rail.lanes[0].heading, "4.8 free of 12");
  assert.equal(base.rail.lanes[1].heading, "1.4 GB free of 16 GB");

  // Push changing host resources every 1.5 s and change run usage profile — NOTHING may move before 5 s!
  profile = { rateA: 3.5, gbA: 5.0, rateB: 2.5, gbB: 2.8 };
  for (const [step, idle, used] of [[1500, 0.25, 13.0], [1500, 0.70, 9.0], [1500, 0.20, 13.5]]) {
    await page.clock.runFor(step);
    await page.evaluate(([i, u]) => lab.pushResource(i, u), [idle, used]);
    await settle();
    const during = await snapshot();
    assert.deepEqual(during.rail, base.rail, `rail must not update before 5 s (idle=${idle})`);
    assert.deepEqual(during.list, base.list, `list must not update before 5 s (idle=${idle})`);
    assert.equal(during.scans, base.scans, "no extra /proc scan before 5 s");
    assert.deepEqual(during.calls, [], "no usage invoke before 5 s");
  }

  // Advance across the 5 s boundary: BOTH surfaces refresh ONCE together with the newest values!
  await page.clock.runFor(500);
  await settle();
  const at5 = await snapshot();
  assert.equal(at5.scans, base.scans + 1, "two surfaces share one /proc scan at 5 s");
  assert.deepEqual(at5.rail.totals, ["9.6", "13.5"], "rail header totals updated at 5 s");
  assert.deepEqual(at5.list.totals, ["9.6", "13.5"], "list header totals updated at 5 s");
  assert.equal(at5.rail.lanes[0].heading, "1.92 free of 12", "rail processors bar updated at 5 s");
  assert.equal(at5.list.lanes[0].heading, "1.92 free of 12", "list processors bar updated at 5 s");
  assert.equal(at5.rail.lanes[1].heading, "0 GB free of 16 GB", "rail memory bar updated at 5 s");
  assert.equal(at5.list.lanes[1].heading, "0 GB free of 16 GB", "list memory bar updated at 5 s");
  assert.deepEqual(at5.rail.rows, [["3.5", "5.0"], ["2.5", "2.8"]], "rail run rows updated at 5 s");
  assert.deepEqual(at5.list.rows, [["3.5", "5.0"], ["2.5", "2.8"]], "list run rows updated at 5 s");

  // Push changing host resources across 5-10 s as well: nothing moves before 10 s, then both refresh together at 10 s.
  await page.evaluate(() => lab.clearLog());
  profile = { rateA: 2.4, gbA: 4.2, rateB: 1.4, gbB: 2.2 };
  for (const [step, idle, used] of [[1500, 0.45, 11.2], [1500, 0.30, 12.6], [1500, 0.55, 10.4]]) {
    await page.clock.runFor(step);
    await page.evaluate(([i, u]) => lab.pushResource(i, u), [idle, used]);
    await settle();
    const duringSecond = await snapshot();
    assert.deepEqual(duringSecond.rail, at5.rail, `rail must hold between 5 s and 10 s (idle=${idle})`);
    assert.deepEqual(duringSecond.list, at5.list, `list must hold between 5 s and 10 s (idle=${idle})`);
    assert.equal(duringSecond.scans, at5.scans, "no extra /proc scan between 5 s and 10 s");
    assert.deepEqual(duringSecond.calls, [], "no usage invoke between 5 s and 10 s");
  }
  await page.clock.runFor(500);
  await settle();
  const at10Default = await snapshot();
  assert.equal(at10Default.scans, at5.scans + 1, "two surfaces share one /proc scan at 10 s");
  assert.deepEqual(at10Default.rail.totals, ["5.4", "10.4"], "rail header totals updated at 10 s");
  assert.deepEqual(at10Default.list.totals, ["5.4", "10.4"], "list header totals updated at 10 s");
  assert.deepEqual(at10Default.rail.rows, [["2.4", "4.2"], ["1.4", "2.2"]], "rail run rows updated at 10 s");
  assert.deepEqual(at10Default.list.rows, [["2.4", "4.2"], ["1.4", "2.2"]], "list run rows updated at 10 s");

  // 2. Open the clock dropdown, save custom "10" seconds, and verify 10 s cadence + valid CPU + connected trends:
  await page.locator("#rail").getByRole("button", { name: "Choose how often to check" }).click();
  await page.locator("#rail .hrq-pace").waitFor();
  assert.equal(await page.locator("#rail .hrq-pace button").first().getAttribute("aria-pressed"), "true", "5 s default ticked");
  await page.locator("#rail .hrq-pace input").fill("10");
  await page.locator("#rail .hrq-pace").getByRole("button", { name: "Save" }).click();
  await page.locator("#rail .hrq-pace").waitFor({ state: "detached" });
  await settle();

  profile = { rateA: 1.5, gbA: 3.5, rateB: 1.0, gbB: 2.0 };
  await page.evaluate(() => lab.clearLog());
  const base10 = await snapshot();
  // Push host changes across 9 s (crossing old 2 s and 5 s marks!) — ZERO updates on rail or full list.
  for (const [step, idle, used] of [[2000, 0.60, 10.0], [3000, 0.40, 11.5], [4000, 0.50, 10.5]]) {
    await page.clock.runFor(step);
    await page.evaluate(([i, u]) => lab.pushResource(i, u), [idle, used]);
    await settle();
    const cur = await snapshot();
    assert.deepEqual(cur.rail, base10.rail, `rail must hold steady across ${step} ms under 10 s pace`);
    assert.deepEqual(cur.list, base10.list, `list must hold steady across ${step} ms under 10 s pace`);
    assert.equal(cur.scans, base10.scans, "no /proc scan before 10 s");
  }
  // At 10 s: ONE synchronized refresh with valid CPU (not dashes!) over the 10 s window.
  await page.clock.runFor(1000);
  await settle();
  const at10 = await snapshot();
  assert.equal(at10.scans, base10.scans + 1, "one shared /proc scan at 10 s");
  assert.deepEqual(at10.rail.totals, ["6.0", "10.5"]);
  assert.deepEqual(at10.list.totals, ["6.0", "10.5"]);
  assert.deepEqual(at10.rail.rows, [["1.5", "3.5"], ["1.0", "2.0"]], "10 s CPU delta stays valid (not dashes)");
  assert.deepEqual(at10.list.rows, [["1.5", "3.5"], ["1.0", "2.0"]]);

  // RunDetails reports the real 10.0 s window and RoomDetails reflects the paced other-apps reading.
  await page.locator("#rail .hrq-lane").first().locator(".hrq-seg.run", { hasText: "APP-7" }).click();
  assert.match(await page.locator("#rail").getByRole("dialog").innerText(), /CPU over up to 10\.0 s/, "RunDetails names 10.0 s window");
  await page.keyboard.press("Escape");
  await page.locator("#list .hrq-lane").first().locator(".hrq-seg.other").hover();
  assert.match(await page.locator("#list").getByRole("status").innerText(), /Other apps\s+3\.5 of this computer’s 12 processors/, "RoomDetails shows paced other-apps reading");
  await page.mouse.move(0, 0);

  // Recent trends at 10 s pace keep connected lines (L commands in SVG path) across consecutive 10 s samples.
  await page.evaluate(() => Promise.all(["rail", "list"].map((s) => lab.setDisplay(s, { runDisplay: "trends" }))));
  await settle();
  await page.clock.runFor(10_000);
  await settle();
  const trendPaths = await page.evaluate(() =>
    [...document.querySelectorAll(".hrq-trend path[stroke='currentColor']")].map((p) => p.getAttribute("d") ?? "")
  );
  assert.ok(trendPaths.length >= 4 && trendPaths.every((d) => /L/.test(d)), `10 s trends stay connected: ${JSON.stringify(trendPaths)}`);

  // Change dropdown to 2 s and confirm faster 2 s refresh works immediately.
  await page.evaluate(() => Promise.all(["rail", "list"].map((s) => lab.setDisplay(s, {}))));
  await page.locator("#rail").getByRole("button", { name: "Choose how often to check" }).click();
  await page.locator("#rail .hrq-pace input").fill("2");
  await page.locator("#rail .hrq-pace").getByRole("button", { name: "Save" }).click();
  await page.locator("#rail .hrq-pace").waitFor({ state: "detached" });
  await settle();
  const base2 = await snapshot();
  profile = { rateA: 3.0, gbA: 4.6, rateB: 1.8, gbB: 2.5 };
  await page.clock.runFor(1000);
  await page.evaluate(() => lab.pushResource(0.35, 11.2));
  await settle();
  assert.deepEqual((await snapshot()).rail, base2.rail, "2 s pace still holds at 1 s");
  await page.clock.runFor(1000);
  await settle();
  const at2 = await snapshot();
  assert.deepEqual(at2.rail.totals, ["7.8", "11.2"], "2 s pace refreshes at 2 s");
  assert.deepEqual(at2.list.totals, ["7.8", "11.2"], "list refreshes at 2 s");
  assert.deepEqual(at2.rail.rows, [["3.0", "4.6"], ["1.8", "2.5"]]);

  // Reset to Default (5 s) from the dropdown.
  await page.locator("#rail").getByRole("button", { name: "Choose how often to check" }).click();
  await page.locator("#rail .hrq-pace button").first().click();
  await page.locator("#rail .hrq-pace").waitFor({ state: "detached" });
  await settle();
  await page.clock.runFor(5000);
  await settle();
  const back5 = await snapshot();
  await page.evaluate(() => lab.pushResource(0.45, 10.8));
  await page.clock.runFor(3000);
  await settle();
  assert.deepEqual((await snapshot()).rail, back5.rail, "reset to Default holds past 3 s");
  await page.clock.runFor(2000);
  await settle();
  assert.deepEqual((await snapshot()).rail.totals, ["6.6", "10.8"], "reset to Default updates at 5 s");

  // 3. Check Table, Tiles, Timeline and Zen views on both rail and full list:
  for (const view of ["table", "tiles", "timeline", "zen"]) {
    await page.evaluate((v) => lab.setView(v), view);
    await settle();
    const beforeView = await snapshot();
    profile = { rateA: 2.2, gbA: 4.1, rateB: 1.2, gbB: 2.1 };
    await page.evaluate(() => lab.pushResource(0.55, 9.8));
    await page.clock.runFor(3000);
    await settle();
    assert.deepEqual((await snapshot()).rail, beforeView.rail, `${view} rail holds before 5 s`);
    assert.deepEqual((await snapshot()).list, beforeView.list, `${view} list holds before 5 s`);
    await page.clock.runFor(2000);
    await settle();
    const afterView = await snapshot();
    assert.deepEqual(afterView.rail.totals, ["5.4", "9.8"], `${view} rail totals update at 5 s`);
    assert.deepEqual(afterView.list.totals, ["5.4", "9.8"], `${view} list totals update at 5 s`);
    assert.deepEqual(afterView.rail.rows, [["2.2", "4.1"], ["1.2", "2.1"]], `${view} rail run rows update at 5 s`);
    assert.deepEqual(afterView.list.rows, [["2.2", "4.1"], ["1.2", "2.1"]], `${view} list run rows update at 5 s`);
    profile = { rateA: 3.1, gbA: 4.9, rateB: 1.9, gbB: 2.6 };
    await page.evaluate(() => lab.pushResource(0.30, 12.0));
    await page.clock.runFor(5000);
    await settle();
  }

  // 3b. Details and Ask under non-"computer" totalScope (detailsComputer in Table, ownComputer in Tiles, inline CostBox):
  await page.evaluate(() => Promise.all([
    lab.setView("table"),
    lab.setDisplay("rail", { totalScope: "running" }),
    lab.setDisplay("list", { totalScope: "running" }),
  ]));
  await settle();
  // Table view inline Ask-to-start-sooner CostBox opens its own synced subscription when totalScope is "running".
  await page.locator("#list").getByRole("button", { name: "Ask to start QA-12 sooner" }).click();
  await page.locator("#list").getByRole("radio", { name: /Skip the wait for this version only/ }).check();
  const tableCost = page.locator("#list .hrq-cost");
  await tableCost.waitFor();
  const tableCostBefore = await tableCost.innerText();
  assert.match(tableCostBefore, /8\.4 busy/, "Table CostBox renders initial computer reading immediately on open");
  await page.clock.runFor(2000);
  await page.evaluate(() => lab.pushResource(0.80, 7.0));
  await settle();
  assert.equal(await tableCost.innerText(), tableCostBefore, "Table CostBox (totalScope=running) holds before 5 s");
  await page.clock.runFor(3000);
  await settle();
  assert.match(await tableCost.innerText(), /2\.4 busy/, "Table CostBox updates in sync at 5 s");
  await page.locator("#list").getByRole("button", { name: "Cancel" }).click();

  // Table view RunDetails on both rail and full list (detailsComputer under totalScope "running") shows computer Share immediately.
  for (const [id, sel] of [["rail", ".hrq-tbl-use"], ["list", ".hrq-live-runs .hrq-rrow"]]) {
    const frame = page.locator(`#${id}`);
    await frame.locator(sel).first().click();
    assert.match(await frame.getByRole("dialog").innerText(), /33% of processors, 38% of memory/, `${id} Table detailsComputer renders Share`);
    await page.keyboard.press("Escape");
  }

  // Tiles view with total bars hidden (ownComputer in BlockView): waiting run MemoryNow renders on open and holds until 5 s.
  await page.evaluate(() => Promise.all([
    lab.setView("tiles"),
    lab.setDisplay("rail", { showTotalBars: false }),
    lab.setDisplay("list", { showTotalBars: false }),
  ]));
  await settle();
  for (const id of ["rail", "list"]) {
    const frame = page.locator(`#${id}`);
    await page.evaluate(() => lab.pushResource(0.30, 12.0));
    await page.clock.runFor(5000);
    await settle();
    await frame.locator(".hrq-tile.wait").first().click();
    const tilesMem = frame.locator(".hrq-mem");
    await tilesMem.waitFor();
    const tilesMemBefore = await tilesMem.innerText();
    await page.clock.runFor(2000);
    await page.evaluate(() => lab.pushResource(0.80, 7.0));
    await settle();
    assert.equal(await tilesMem.innerText(), tilesMemBefore, `${id} Tiles ownComputer MemoryNow holds before 5 s`);
    await page.clock.runFor(3000);
    await settle();
    assert.notEqual(await tilesMem.innerText(), tilesMemBefore, `${id} Tiles ownComputer MemoryNow updates at 5 s`);
    await page.keyboard.press("Escape");
  }
  await page.evaluate(() => Promise.all(["rail", "list"].map((s) => lab.setDisplay(s, {}))));

  // 4. Ask to start sooner CostBox opened MID-INTERVAL keeps the same paced reading as MemoryNow and the bars:
  await page.evaluate(() => lab.setView("room"));
  await settle();
  for (const id of ["rail", "list"]) {
    const frame = page.locator(`#${id}`);
    // Establish a known paced reading on a 5 s boundary: 8.4 busy CPUs (idle 0.30), 12.0 GB RAM.
    await page.evaluate(() => lab.pushResource(0.30, 12.0));
    await page.clock.runFor(5000);
    await settle();
    assert.deepEqual((await snapshot())[id].totals, ["8.4", "12.0"], `${id} baseline before mid-interval ask`);
    // Advance 2 s mid-interval and push a very different host reading (2.4 busy, 7.0 GB) BEFORE opening CostBox.
    await page.clock.runFor(2000);
    await page.evaluate(() => lab.pushResource(0.80, 7.0));
    await settle();
    assert.deepEqual((await snapshot())[id].totals, ["8.4", "12.0"], `${id} bars still hold 8.4 / 12.0 at 2 s`);
    // Open Ask to start sooner mid-interval: CostBox MUST show the same paced 8.4 busy reading (matching MemoryNow), NOT 2.4 busy!
    await frame.getByRole("region", { name: "Waiting requests" }).getByRole("button").first().click();
    await frame.getByRole("button", { name: "Ask to start QA-12 sooner" }).click();
    await frame.getByRole("radio", { name: /Skip the wait for this version only/ }).check();
    const cost = frame.locator(".hrq-cost");
    const memNow = frame.locator(".hrq-mem");
    await cost.waitFor();
    const costBefore = await cost.innerText();
    const memBefore = await memNow.innerText();
    assert.match(costBefore, /8\.4 busy/, `${id} mid-interval CostBox shares the surface's paced reading instead of mixing in unpaced 2.4 busy`);
    // Advance 1 more s (to 3 s) with another push: both CostBox and MemoryNow still hold.
    await page.clock.runFor(1000);
    await page.evaluate(() => lab.pushResource(0.85, 6.5));
    await settle();
    assert.equal(await cost.innerText(), costBefore, `${id} CostBox holds before 5 s`);
    assert.equal(await memNow.innerText(), memBefore, `${id} MemoryNow holds before 5 s`);
    // At 5 s: CostBox, MemoryNow, and the Room map bars all refresh together to 1.8 busy / 6.5 GB!
    await page.clock.runFor(2000);
    await settle();
    assert.match(await cost.innerText(), /1\.8 busy/, `${id} CostBox updates in sync at 5 s`);
    assert.notEqual(await memNow.innerText(), memBefore, `${id} MemoryNow updates in sync at 5 s`);
    assert.deepEqual((await snapshot())[id].totals, ["1.8", "6.5"], `${id} bars update in sync with CostBox at 5 s`);
    await page.keyboard.press("Escape");
  }

  // Stale computer reading clears immediately (never held for 5 s), and fresh recovers immediately.
  await page.evaluate(() => lab.pushResource(0.30, 12.0, "stale"));
  await settle();
  assert.deepEqual((await snapshot()).rail.totals, ["—", "—"], "stale clears rail immediately");
  assert.deepEqual((await snapshot()).list.totals, ["—", "—"], "stale clears list immediately");
  await page.evaluate(() => lab.pushResource(0.40, 11.0, "fresh"));
  await settle();
  assert.deepEqual((await snapshot()).rail.totals, ["7.2", "11.0"], "fresh recovers rail immediately");
  assert.deepEqual((await snapshot()).list.totals, ["7.2", "11.0"], "fresh recovers list immediately");

  // 5. Waiting-only -> running mid-interval transition stays synchronized (no double tick at old 5 s mark):
  await page.evaluate(() => lab.setLine("waiting"));
  await settle();
  await page.evaluate(() => lab.pushResource(0.50, 10.0));
  await page.clock.runFor(5000);
  await settle();
  assert.deepEqual((await snapshot()).rail.totals, ["6.0", "10.0"]);
  await page.clock.runFor(2000);
  await page.evaluate(() => lab.pushResource(0.25, 13.0));
  await settle();
  assert.deepEqual((await snapshot()).rail.totals, ["6.0", "10.0"], "waiting-only holds before 5 s");
  // Now a run starts running at t + 2.5 s -> initial poll runs at once and syncs computer; next tick is +5 s (not +2.5 s!).
  await page.clock.runFor(500);
  await page.evaluate(() => lab.setLine("running"));
  await settle();
  const afterStart = await snapshot();
  assert.deepEqual(afterStart.rail.totals, ["9.0", "13.0"], "transition to running flushes fresh reading once");
  await page.evaluate(() => lab.pushResource(0.75, 8.5));
  await page.clock.runFor(3000);
  await settle();
  assert.deepEqual((await snapshot()).rail.totals, ["9.0", "13.0"], "no stray double-tick after waiting -> running transition");
  await page.clock.runFor(2000);
  await settle();
  assert.deepEqual((await snapshot()).rail.totals, ["3.0", "8.5"], "synced tick updates at 5 s after transition");

  // 6. Delayed usage reply and skipped tick respect the 1 s interval (never redrawing 200 ms apart):
  await page.locator("#rail").getByRole("button", { name: "Choose how often to check" }).click();
  await page.locator("#rail .hrq-pace input").fill("1");
  await page.locator("#rail .hrq-pace").getByRole("button", { name: "Save" }).click();
  await page.locator("#rail .hrq-pace").waitFor({ state: "detached" });
  await settle();
  // Establish clean 1 s boundary baseline: CPU=1.2 (idle 0.90), RAM=8.0 GB.
  profile = { rateA: 1.5, gbA: 3.5, rateB: 1.0, gbB: 2.0 };
  await page.evaluate(() => lab.pushResource(0.90, 8.0));
  await page.clock.runFor(1000);
  await settle();
  const baseDelay = await snapshot();
  assert.deepEqual(baseDelay.rail.totals, ["1.2", "8.0"], "1 s baseline rail");
  assert.deepEqual(baseDelay.list.totals, ["1.2", "8.0"], "1 s baseline list");

  // t=50 ms: push CPU=2.4 (idle 0.80, RAM 9.0); still held.
  await page.clock.runFor(50);
  await page.evaluate(() => lab.pushResource(0.80, 9.0));
  await settle();
  assert.deepEqual((await snapshot()).rail, baseDelay.rail, "CPU=2 held at 50 ms");

  // Hold the 1,000 ms poll until 2,200 ms while changing run usage profile.
  profile = { rateA: 3.8, gbA: 5.4, rateB: 2.2, gbB: 2.7 };
  usageGateWaiters = 0;
  holdNextUsage();
  await page.clock.runFor(950); // t=1,000 ms: poll issued and held
  await settle(true);
  assert.ok(usageGateWaiters >= 1, "1,000 ms usage poll is held in flight");
  assert.deepEqual((await snapshot()).rail, baseDelay.rail, "bars stay on CPU=1 while 1,000 ms poll is in flight");

  // t=2,000 ms: skipped tick flushes CPU=2.4 once on both surfaces.
  await page.clock.runFor(1000);
  await settle(true);
  const at2000 = await snapshot();
  assert.deepEqual(at2000.rail.totals, ["2.4", "9.0"], "skipped tick at 2,000 ms flushes CPU=2 on rail");
  assert.deepEqual(at2000.list.totals, ["2.4", "9.0"], "skipped tick at 2,000 ms flushes CPU=2 on list");

  // t=2,050 ms: push CPU=3.6 (idle 0.70, RAM 10.0); must stay buffered.
  await page.clock.runFor(50);
  await page.evaluate(() => lab.pushResource(0.70, 10.0));
  await settle(true);
  assert.deepEqual((await snapshot()).rail, at2000.rail, "CPU=3 held at 2,050 ms");

  // t=2,200 ms: release delayed 1,000 ms reply — neither computer nor delayed run usage may redraw 200 ms after 2,000 ms!
  await page.clock.runFor(150);
  releaseHeldUsage();
  await settle();
  const at2200 = await snapshot();
  assert.deepEqual(at2200.rail, at2000.rail, "delayed reply at 2,200 ms must not redraw rail 200 ms after skipped tick");
  assert.deepEqual(at2200.list, at2000.list, "delayed reply at 2,200 ms must not redraw list 200 ms after skipped tick");

  // Still steady at t=2,950 ms, then refreshes cleanly together at t=3,000 ms (full 1 s after 2,000 ms).
  await page.clock.runFor(750);
  await settle();
  assert.deepEqual((await snapshot()).rail, at2000.rail, "rail holds through 2,950 ms");
  assert.deepEqual((await snapshot()).list, at2000.list, "list holds through 2,950 ms");
  await page.clock.runFor(50); // t=3,000 ms
  await settle();
  const at3000 = await snapshot();
  assert.deepEqual(at3000.rail.totals, ["3.6", "10.0"], "rail refreshes to CPU=3 at 3,000 ms");
  assert.deepEqual(at3000.list.totals, ["3.6", "10.0"], "list refreshes to CPU=3 at 3,000 ms");
  assert.deepEqual(at3000.rail.rows, [["3.8", "5.4"], ["2.2", "2.7"]], "rail run rows refresh together at 3,000 ms");
  assert.deepEqual(at3000.list.rows, [["3.8", "5.4"], ["2.2", "2.7"]], "list run rows refresh together at 3,000 ms");

  // Late reply within 1 interval (4,000 ms poll released at 4,600 ms) also holds the next refresh for a full 1 s (5,600 ms, not 5,000 ms).
  await page.clock.runFor(50); // t=3,050 ms
  await page.evaluate(() => lab.pushResource(0.60, 11.0));
  await settle();
  holdNextUsage();
  await page.clock.runFor(950); // t=4,000 ms
  await settle(true);
  await page.clock.runFor(600); // t=4,600 ms
  releaseHeldUsage();
  await settle();
  const at4600 = await snapshot();
  assert.deepEqual(at4600.rail.totals, ["4.8", "11.0"], "late reply within interval commits at 4,600 ms");
  assert.deepEqual(at4600.list.totals, ["4.8", "11.0"], "list commits late reply at 4,600 ms");
  await page.clock.runFor(50); // t=4,650 ms
  await page.evaluate(() => lab.pushResource(0.50, 12.0));
  await page.clock.runFor(850); // t=5,500 ms (past old 5,000 ms schedule, only 900 ms after 4,600 ms)
  await settle();
  assert.deepEqual((await snapshot()).rail, at4600.rail, "no early redraw at 5,000-5,500 ms after 4,600 ms commit");
  assert.deepEqual((await snapshot()).list, at4600.list, "list holds until 5,600 ms after 4,600 ms commit");
  await page.clock.runFor(100); // t=5,600 ms
  await settle();
  assert.deepEqual((await snapshot()).rail.totals, ["6.0", "12.0"], "rail refreshes 1 full second after 4,600 ms commit");
  assert.deepEqual((await snapshot()).list.totals, ["6.0", "12.0"], "list refreshes 1 full second after 4,600 ms commit");

  // 6b. Delayed reply inside minSampleGapMs (400 ms after skipped tick, 600 ms before next tick) causes a steady-state reused scan:
  // both surfaces must still flush computer resources and schedule a full 1 s interval (not backdated to the reused scan).
  await page.clock.runFor(50);
  await page.evaluate(() => lab.pushResource(0.40, 12.5));
  await settle();
  profile = { rateA: 2.9, gbA: 4.4, rateB: 1.6, gbB: 2.3 };
  holdNextUsage();
  await page.clock.runFor(950); // poll held
  await settle(true);
  await page.clock.runFor(1000); // skipped tick flushes 7.2 / 12.5
  await settle(true);
  const atReuseSkip = await snapshot();
  assert.deepEqual(atReuseSkip.rail.totals, ["7.2", "12.5"]);
  await page.clock.runFor(50);
  await page.evaluate(() => lab.pushResource(0.30, 13.2));
  await settle(true);
  await page.clock.runFor(350); // 400 ms after skipped tick (600 ms before next tick < 750 ms minSampleGapMs)
  releaseHeldUsage();
  await settle();
  assert.deepEqual((await snapshot()).rail, atReuseSkip.rail, "delayed reply at +400 ms does not redraw early");
  assert.deepEqual((await snapshot()).list, atReuseSkip.list, "list holds on delayed reply at +400 ms");
  await page.clock.runFor(600); // next tick: server reuses the +400 ms scan!
  await settle();
  const atReusedTick = await snapshot();
  assert.deepEqual(atReusedTick.rail.totals, ["8.4", "13.2"], "reused steady-state tick flushes computer totals on rail");
  assert.deepEqual(atReusedTick.list.totals, ["8.4", "13.2"], "reused steady-state tick flushes computer totals on list");
  assert.deepEqual(atReusedTick.rail.rows, [["2.9", "4.4"], ["1.6", "2.3"]], "reused steady-state tick shows run rows on rail");
  assert.deepEqual(atReusedTick.list.rows, [["2.9", "4.4"], ["1.6", "2.3"]], "reused steady-state tick shows run rows on list");
  // Next tick must stay a full 1,000 ms later (not 400 ms later from the reused scan's timestamp).
  await page.clock.runFor(50);
  await page.evaluate(() => lab.pushResource(0.20, 14.0));
  await page.clock.runFor(850); // +900 ms after tick (past +400 ms backdated schedule)
  await settle();
  assert.deepEqual((await snapshot()).rail, atReusedTick.rail, "reused steady-state tick schedules a full 1 s interval on rail");
  assert.deepEqual((await snapshot()).list, atReusedTick.list, "reused steady-state tick schedules a full 1 s interval on list");
  await page.clock.runFor(100); // +1,000 ms
  await settle();
  assert.deepEqual((await snapshot()).rail.totals, ["9.6", "14.0"], "rail updates 1 full second after reused steady-state tick");
  assert.deepEqual((await snapshot()).list.totals, ["9.6", "14.0"], "list updates 1 full second after reused steady-state tick");

  // 6c. Superseded stalled reply (past sampleGapMs = 2,500 ms) is dropped by requestSeq even when arriving while the superseding poll is in flight.
  usageGateWaiters = 0;
  const releaseStalled = holdNextUsage(2); // Hold call #1 (rail + list) past sampleGapMs.
  await page.clock.runFor(1000); // t+1,000: call #1 held
  await settle(true);
  assert.equal(usageGateWaiters, 2, "both surfaces hold stalled call #1");
  await page.clock.runFor(1000); // t+2,000: skipped (1,000 < 2,500)
  await settle(true);
  await page.clock.runFor(1000); // t+3,000: skipped (2,000 < 2,500), lastCommitAt = t+3,000
  await settle(true);
  profile = { rateA: 3.3, gbA: 4.7, rateB: 1.7, gbB: 2.4 };
  await page.evaluate(() => lab.pushResource(0.55, 10.6));
  const releaseSuperseding = holdNextUsage(2); // Hold superseding call #2 briefly in flight while obsolete call #1 finishes.
  await page.clock.runFor(1000); // t+4,000: 3,000 >= 2,500 -> call #2 supersedes call #1 and is now in flight
  await settle(true);
  assert.equal(usageGateWaiters, 4, "both surfaces start superseding call #2");
  const beforeSupersede = await snapshot();
  assert.deepEqual(beforeSupersede.rail.totals, ["9.6", "14.0"], "computer totals still held while superseding call #2 is in flight");
  await page.clock.runFor(50); // t+4,050: obsolete call #1 resolves while call #2 is still in flight (1,050 ms after lastCommitAt)
  releaseStalled();
  await settle(true);
  assert.deepEqual((await snapshot()).rail, beforeSupersede.rail, "superseded stalled reply causes 0 redraws on rail while superseding poll is in flight");
  assert.deepEqual((await snapshot()).list, beforeSupersede.list, "superseded stalled reply causes 0 redraws on list while superseding poll is in flight");
  await page.clock.runFor(150); // t+4,200: superseding call #2 finishes and commits cleanly!
  releaseSuperseding();
  await settle();
  const atSuperseded = await snapshot();
  assert.deepEqual(atSuperseded.rail.totals, ["5.4", "10.6"], "superseding poll commits on rail");
  assert.deepEqual(atSuperseded.list.totals, ["5.4", "10.6"], "superseding poll commits on list");
  await page.clock.runFor(50);
  await page.evaluate(() => lab.pushResource(0.75, 8.8));
  await page.clock.runFor(950); // t+5,200: next normal tick 1 full second after t+4,200 commit
  await settle();
  assert.deepEqual((await snapshot()).rail.totals, ["3.0", "8.8"], "normal tick resumes cleanly after superseded reply");

  // 6d. Mid-interval stale recovery stays synced with the next on-pace useLiveUsage tick (no missed computer flush).
  await page.clock.runFor(400);
  await page.evaluate(() => lab.pushResource(0.75, 8.8, "stale"));
  await settle();
  assert.deepEqual((await snapshot()).rail.totals, ["—", "—"], "mid-interval stale clears immediately");
  await page.clock.runFor(100);
  await page.evaluate(() => lab.pushResource(0.90, 8.0, "fresh"));
  await settle();
  assert.deepEqual((await snapshot()).rail.totals, ["1.2", "8.0"], "mid-interval fresh recovers immediately");
  await page.clock.runFor(100);
  await page.evaluate(() => lab.pushResource(0.80, 9.0, "fresh"));
  await settle();
  assert.deepEqual((await snapshot()).rail.totals, ["1.2", "8.0"], "post-recovery update waits for next synced tick");
  await page.clock.runFor(400); // reaches exact 1,000 ms tick!
  await settle();
  assert.deepEqual((await snapshot()).rail.totals, ["2.4", "9.0"], "synced tick after mid-interval stale recovery flushes computer together with usage");
  assert.deepEqual((await snapshot()).list.totals, ["2.4", "9.0"], "list flushes computer together with usage after stale recovery");

  // 6e. Lengthening pace while a poll is in flight measures elapsed from lastCommitAt (not in-flight poll start).
  holdNextUsage();
  await page.clock.runFor(1000); // t+1,000: poll issued and held (lastCommitAt is t+0)
  await settle(true);
  await page.clock.runFor(200); // t+1,200: lengthen pace from 1 s to 3 s while 1,000 ms poll is in flight
  await page.locator("#rail").getByRole("button", { name: "Choose how often to check" }).click();
  await page.locator("#rail .hrq-pace input").fill("3");
  await page.locator("#rail .hrq-pace").getByRole("button", { name: "Save" }).click();
  await page.locator("#rail .hrq-pace").waitFor({ state: "detached" });
  await settle(true);
  const beforeLengthened = await snapshot();
  await page.clock.runFor(300); // t+1,500: release held 1,000 ms poll — must NOT redraw at 1.5 s under new 3 s pace!
  releaseHeldUsage();
  await settle();
  assert.deepEqual((await snapshot()).rail, beforeLengthened.rail, "held poll released after lengthening to 3 s does not redraw at 1.5 s");
  await page.clock.runFor(50);
  await page.evaluate(() => lab.pushResource(0.50, 10.5));
  await page.clock.runFor(1350); // t+2,900: still steady
  await settle();
  assert.deepEqual((await snapshot()).rail, beforeLengthened.rail, "lengthened 3 s pace holds through 2.9 s");
  await page.clock.runFor(100); // t+3,000: refreshes at exact 3 s from lastCommitAt (NOT 4 s from in-flight poll start!)
  await settle();
  assert.deepEqual((await snapshot()).rail.totals, ["6.0", "10.5"], "lengthened 3 s pace refreshes at 3.0 s from lastCommitAt on rail");
  assert.deepEqual((await snapshot()).list.totals, ["6.0", "10.5"], "lengthened 3 s pace refreshes at 3.0 s from lastCommitAt on list");

  assert.deepEqual(errors, []);
  console.log("pace journey passed: default 5 s, custom 10 s / 2 s / reset, all views, trends, CostBox, stale recovery, transitions and delayed replies.");
} finally {
  await browser.close();
}
