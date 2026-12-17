import assert from "node:assert/strict";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";

// Asked for: on long Room maps a new computer reading repaints only the changing CPU and RAM numbers, two on the rail
// and four while the full list is open too, with no layers on short, hidden, turned-off or closed states.
// Drives the real rail and full list, and reads from Chromium which layers exist and which of them it repaints.
const bundle = await build({
  absWorkingDir: import.meta.dirname,
  stdin: { sourcefile: "paint.jsx", resolveDir: import.meta.dirname, loader: "jsx", contents: `
    import { createRoot } from "react-dom/client";
    import Panel from "../../panel.tsx";
    import LineCard from "../../cards/line.tsx";
    import { LINE_KEY } from "../../line.ts";
    import { DISPLAY_KEYS, LONG_WAITS, VIEW_KEY } from "../../words.ts";
    import frame from "./frame.css";

    const GB = 2 ** 30;
    const start = Date.now();
    Date.now = () => start;
    const tasks = ["APP-7", "DOC-2", "QA-12", "WEB-3", "API-8", "OPS-4"].map((key, i) =>
      ({ id: key, key, title: "Check the sample project " + i, shortTitle: "Check " + i, priority: i % 4, status: "active" }));
    const run = (id, taskId, state, cpu, gb) => ({ id, taskId, state, joined: start - 600_000, demand: { cpu, memoryBytes: gb * GB },
      ...(state === "running" ? { admitted: start - 300_000 } : {}) });
    const running = [run("a", "APP-7", "running", 4, 6), run("b", "DOC-2", "running", 2, 3)];
    const asks = [[3, 4], [2, 2], [3, 4], [1, 2], [2, 3]];
    const lineWith = (waits) => ({ at: start, runs: [...running, ...Array.from({ length: waits }, (_, i) =>
      run("w" + i, tasks[2 + i % 4].id, "waiting", ...asks[i % 5]))] });

    const saved = new Map([[LINE_KEY, lineWith(5)]]);
    const listeners = new Set();
    const store = {
      async get(key) { return saved.get(key); },
      async set(key, value) { saved.set(key, value); for (const notify of listeners) notify(key); },
      subscribe(notify) { listeners.add(notify); return () => listeners.delete(notify); },
    };
    const resources = new Set();
    let reading = { idle: 0.35, used: 11.4 * GB, status: "fresh" };
    const current = () => ({ computers: [{ computerId: null, reading: { status: reading.status, memoryUsedBytes: reading.used,
      observation: { cpu: { logicalCpus: 12, idleFraction: reading.idle }, memory: { totalBytes: 16 * GB } } } }] });
    const reads = {
      subscribe(name, args, receive) {
        if (name === "computers.resources") { resources.add(args); args(current()); return () => resources.delete(args); }
        if (name === "tasks.board") receive({ tasks });
        return () => {};
      },
    };
    const invoke = async (name) => name === "supported" ? true : name === "usage" ? null : saved.get(LINE_KEY);
    const props = { store, reads, invoke, point: {}, asks: { subscribe: () => () => {} }, cards: { emit: () => {} } };
    const rail = (collapsed) => ({ collapsed, show: () => {}, summarize: () => {} });

    const styles = document.createElement("style");
    styles.textContent = frame;
    document.head.append(styles);
    const roots = {};
    const open = { list: false, rail: false };
    const draw = (id, collapsed = false) => {
      if (!roots[id]) {
        const section = document.createElement("article");
        section.id = id;
        const body = document.createElement("section");
        section.append(body);
        // The rail stays first, as in the example page.
        document.getElementById("root")[id === "rail" ? "prepend" : "append"](section);
        roots[id] = { section, root: createRoot(body) };
      }
      roots[id].root.render(id === "rail" ? <Panel {...props} rail={rail(collapsed)} /> : <LineCard {...props} />);
      open[id] = true;
    };
    window.lab = {
      LONG_WAITS,
      draw,
      close(id) { roots[id].root.unmount(); roots[id].section.remove(); delete roots[id]; open[id] = false; },
      waits: (n) => store.set(LINE_KEY, lineWith(n)),
      view: (view) => store.set(VIEW_KEY, { view, where: "both" }),
      display: (surface, setting) => store.set(DISPLAY_KEYS[surface], setting),
      read(patch) { reading = { ...reading, ...patch }; for (const receive of resources) receive(current()); },
      place(id, where) { roots[id].section.style.marginTop = where === "offscreen" ? "200000px" : ""; },
      page(state) {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
        document.dispatchEvent(new Event("visibilitychange"));
      },
      subscriptions: () => ({ store: listeners.size, resources: resources.size }),
    };
  ` },
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: { ".css": "text" },
  nodePaths: [join(import.meta.dirname, "node_modules")],
  alias: { "@infinitary/ui": "./ui.jsx", react: "./node_modules/react" },
  define: { "process.env.NODE_ENV": '"production"' },
});

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 2, offline: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setContent('<main id="root"></main>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const long = await page.evaluate(() => lab.LONG_WAITS);

  const cdp = await page.context().newCDPSession(page);
  let layers = [];
  // Chromium counts in each layer how often it has painted that layer's content again.
  cdp.on("LayerTree.layerTreeDidChange", (event) => { if (event.layers) layers = event.layers; });
  await cdp.send("DOM.enable");
  await cdp.send("LayerTree.enable");

  // Long enough for a saved change to be read and drawn, and for the visibility observer to answer a moved surface.
  const settle = () => page.evaluate(async () => {
    for (let i = 0; i < 6; i++) await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
  });

  /** The surface and label of the total a layer draws, such as "list RAM"; other layers read as "page". */
  async function layerName(layer) {
    if (!layer?.backendNodeId) return "page";
    try {
      const { object } = await cdp.send("DOM.resolveNode", { backendNodeId: layer.backendNodeId });
      const { result } = await cdp.send("Runtime.callFunctionOn", { objectId: object.objectId, returnByValue: true,
        functionDeclaration: `function () {
          return this.matches?.(".hrq-tot-pair b")
            ? this.closest("article").id + " " + this.previousElementSibling.textContent : "page";
        }` });
      return result.value;
    } catch {
      return "page";
    }
  }
  const totalLayers = async () => (await Promise.all(layers.map(layerName))).filter((name) => name !== "page").sort();

  const shown = () => page.evaluate(() => [...document.querySelectorAll(".hrq-tot-pair b")].map((b) => b.textContent));
  const readings = [{ idle: 0.5, used: 10.2 * 2 ** 30 }, { idle: 0.35, used: 11.4 * 2 ** 30 }];
  /** What Chromium repaints for new computer readings that change every CPU and RAM number on screen. */
  async function repaintedByReadings() {
    await page.mouse.move(0, 0);
    for (const reading of readings) await page.evaluate((next) => lab.read(next), reading);
    await settle();
    const counts = new Map(layers.map((layer) => [layer.layerId, layer.paintCount]));
    for (const reading of [...readings, ...readings]) {
      const before = await shown();
      await page.evaluate((next) => lab.read(next), reading);
      await settle();
      const after = await shown();
      assert.ok(after.length && after.every((text, i) => text !== before[i]), `every total changes: ${before} -> ${after}`);
    }
    const repainted = layers.filter((layer) => layer.paintCount > (counts.get(layer.layerId) ?? 0));
    return [...new Set(await Promise.all(repainted.map(layerName)))].sort();
  }

  const rail = ["rail CPU", "rail RAM"];
  const both = ["list CPU", "list RAM", ...rail];
  async function expectTotalsOnly(names, state) {
    assert.deepEqual(await totalLayers(), names, `${state}: one layer per total on screen`);
    assert.deepEqual(await repaintedByReadings(), names, `${state}: only those layers repaint`);
    console.log(`${state}: ${names.length} numbers repainted and nothing else (${names.join(", ")}).`);
  }

  // The rail alone, then the full list opened beside it, closed and opened again.
  for (const waits of [long, 500]) {
    await page.evaluate((n) => lab.waits(n), waits);
    await page.evaluate(() => lab.draw("rail"));
    await page.waitForFunction((n) => document.querySelectorAll("#rail .hrq-wait-row").length === n, waits);
    await settle();
    await expectTotalsOnly(rail, `${waits} waiting, rail only`);
    for (const state of ["full list open", "full list opened again"]) {
      await page.evaluate(() => lab.draw("list"));
      await page.waitForFunction((n) => document.querySelectorAll("#list .hrq-wait-row").length === n, waits);
      await settle();
      await expectTotalsOnly(both, `${waits} waiting, ${state}`);
      await page.evaluate(() => lab.close("list"));
      await settle();
      await expectTotalsOnly(rail, `${waits} waiting, full list closed`);
    }
  }

  // Short lists keep the page's own painting and take no layer.
  await page.evaluate(() => lab.draw("list"));
  for (const waits of [5, long - 1]) {
    await page.evaluate((n) => lab.waits(n), waits);
    await page.waitForFunction((n) => ["rail", "list"].every((id) => document.querySelectorAll(`#${id} .hrq-wait-row`).length === n), waits);
    await settle();
    assert.deepEqual(await totalLayers(), [], `${waits} waiting: no layers`);
    assert.deepEqual(await repaintedByReadings(), ["page"], `${waits} waiting: the page repaints`);
    console.log(`${waits} waiting: no layers.`);
  }

  // Bounded check: a number has its own layer exactly when its surface draws Room map, shows the computer total and
  // the waiting list, that list is long and the surface can be seen. Every view, total choice, waiting choice and length
  // around the limit, on both surfaces, each seen, scrolled away, on a hidden page and, for the rail, folded.
  const views = ["room", "tiles", "timeline", "table"];
  const scopes = ["computer", "running", "off"];
  const lengths = [0, long - 1, long, long + 1];
  const hinted = () => page.evaluate(() => Object.fromEntries(["rail", "list"].map((id) =>
    [id, [...document.querySelectorAll(`#${id} .hrq-tot-pair b`)].filter((b) => getComputedStyle(b).willChange === "transform").length])));
  const places = {
    seen: { rail: true, list: true, apply: async () => {} },
    "rail scrolled away": { rail: false, list: true, apply: () => page.evaluate(() => lab.place("rail", "offscreen")) },
    "list scrolled away": { rail: true, list: false, apply: () => page.evaluate(() => lab.place("list", "offscreen")) },
    "page hidden": { rail: false, list: false, apply: () => page.evaluate(() => lab.page("hidden")) },
    "rail folded": { rail: false, list: true, apply: () => page.evaluate(() => lab.draw("rail", true)) },
  };
  const restore = () => page.evaluate(() => {
    lab.place("rail", "");
    lab.place("list", "");
    lab.page("visible");
    lab.draw("rail", false);
  });
  let cases = 0;
  for (const waits of lengths) {
    await page.evaluate((n) => lab.waits(n), waits);
    for (const view of views) {
      await page.evaluate((next) => lab.view(next), view);
      for (const totalScope of scopes) {
        // The two surfaces take opposite waiting choices too, so neither can borrow the other's.
        for (const [railWaiting, listWaiting] of [[true, true], [false, false], [true, false], [false, true]]) {
          await page.evaluate(({ totalScope, railWaiting, listWaiting }) => Promise.all([
            lab.display("rail", { totalScope, showWaiting: railWaiting }),
            lab.display("list", { totalScope, showWaiting: listWaiting }),
          ]), { totalScope, railWaiting, listWaiting });
          for (const [place, visible] of Object.entries(places)) {
            await restore();
            await visible.apply();
            await settle();
            const expected = (id, showWaiting) =>
              view === "room" && totalScope === "computer" && showWaiting && waits >= long && visible[id] ? 2 : 0;
            assert.deepEqual(await hinted(), { rail: expected("rail", railWaiting), list: expected("list", listWaiting) },
              `${waits} waiting, ${view}, ${totalScope} total, waiting ${railWaiting}/${listWaiting}, ${place}`);
            cases++;
          }
        }
      }
    }
  }
  console.log(`${cases} view, total, waiting, length and visibility states on both surfaces passed.`);

  // Shrinking, hiding, losing the reading and closing drop the layers; each way back restores them.
  await restore();
  await page.evaluate(() => Promise.all([lab.view("room"), lab.display("rail", {}), lab.display("list", {})]));
  const layersAt = async (names, state) => {
    await settle();
    assert.deepEqual(await totalLayers(), names, state);
  };
  let subscriptions;
  for (let cycle = 0; cycle < 6; cycle++) {
    await page.evaluate((n) => lab.waits(n), 500);
    await layersAt(both, "long");
    subscriptions ??= await page.evaluate(() => lab.subscriptions());
    await page.evaluate(() => lab.waits(5));
    await layersAt([], "shrunk");
    await page.evaluate(() => lab.waits(500));
    await layersAt(both, "long again");
    await page.evaluate(() => lab.page("hidden"));
    await layersAt([], "hidden");
    await page.evaluate(() => lab.page("visible"));
    await layersAt(both, "restored");
    await page.evaluate(() => lab.read({ status: "stale" }));
    await layersAt([], "no computer reading");
    await page.evaluate(() => lab.read({ status: "fresh" }));
    await layersAt(both, "reading back");
    await page.evaluate(() => lab.close("list"));
    await layersAt(rail, "list closed");
    await page.evaluate(() => lab.draw("list"));
    await layersAt(both, "list reopened");
    assert.deepEqual(await page.evaluate(() => lab.subscriptions()), subscriptions, "no added subscriptions");
  }
  await page.evaluate(() => { lab.close("list"); lab.close("rail"); });
  await layersAt([], "unmounted");
  assert.deepEqual(await page.evaluate(() => lab.subscriptions()), { store: 0, resources: 0 });
  assert.deepEqual(errors, []);
  console.log("6 shrink, hide, stale, close and reopen cycles kept layers and subscriptions bounded.");
} finally {
  await browser.close();
}
