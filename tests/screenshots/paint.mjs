import assert from "node:assert/strict";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";

// Asked for: on long Room maps a new computer reading repaints only the changing CPU and RAM numbers, two on the rail
// and four while the full list is open too, with no layers on short, hidden, turned-off or closed states.
// Asked for (memory room, HERQ-94): the memory bar's other-apps and free blocks and its heading change with the same
// reading, so on those long Room maps they take a layer each as well, three a surface, and the page still paints nothing.
// Asked for (processors room, HERQ-114): the processors bar's heading, other-apps and free blocks change with the same
// reading, so they take a layer each too, six a surface in all. A run's block there is its ask, or its live CPU when larger,
// which a computer reading leaves alone, so the run blocks paint only when the runs' own readings change.
// Asked for (HERQ-149): the Held unused key line updates with every memory reading, so on long Room maps it takes a
// layer of its own too (nine a surface, eighteen while the full list is open, and twenty-two with Reserved room on),
// keeping the page layer unrepainted on every default reading.
// When What the queue waits for is turned on, the line under Waiting states the same reading's free room, so on a long
// list it takes one more layer per surface (ten on the rail, twenty with both open). By default it is off, leaving nine
// layers on the rail and eighteen while the full list is open.
// A surface put away and brought back holds its layers from its first frame, so none has to be added by painting again.
// Asked for (plan for a lighter panel): a long waiting list is one drawing layer of its own in every view, whatever the
// totals show, so scrolling it or changing one row leaves the page alone; no row has a layer; and no reading paints it.
// Chosen: today's spacing stays, so a number that gains or loses a digit may also repaint the text it moves.
// Nearby off-screen surfaces keep their hints; distant ones release them.
// Drives the real rail and full list, and reads from Chromium which layers exist and which of them it repaints.
const bundle = await build({
  absWorkingDir: import.meta.dirname,
  stdin: { sourcefile: "paint.jsx", resolveDir: import.meta.dirname, loader: "jsx", contents: `
    import { createRoot } from "react-dom/client";
    import Panel from "../../panel.tsx";
    import LineCard from "../../cards/line.tsx";
    import { FINISHED_KEY, LINE_KEY, packFinished } from "../../line.ts";
    import { DISPLAY_KEYS, PACE_KEY, VIEW_KEY } from "../../words.ts";
    import frame from "./frame.css";

    const GB = 2 ** 30;
    const start = Date.now();
    Date.now = () => start;
    const tasks = ["APP-7", "DOC-2", "QA-12", "WEB-3", "API-8", "OPS-4"].map((key, i) =>
      ({ id: key, key, title: "Check the sample project " + i, shortTitle: "Check " + i, priority: i % 4, status: "active" }));
    const run = (id, taskId, state, cpu, gb) => ({ id, taskId, state, joined: start - 600_000, demand: { cpu, memoryBytes: gb * GB },
      ...(state === "running" ? { admitted: start - 300_000 } : {}) });
    const running = [run("a", "APP-7", "running", 4, 6), run("b", "DOC-2", "running", 2, 3)];
    // Each waiting run has a task of its own, so that Zen and the Room map draw a row for each.
    const queued = Array.from({ length: 500 }, (_, i) =>
      ({ id: "q" + i, key: "QA-" + (i + 100), title: "Check the sample project " + i, shortTitle: "Check " + i, priority: i % 4, status: "active" }));
    const asks = [[3, 4], [2, 2], [3, 4], [1, 2], [2, 3]];
    // The first waiting run has a recorded block, and asks more memory than any reading below leaves free.
    const lineWith = (waits) => ({ at: start, runs: [...running, ...Array.from({ length: waits }, (_, i) =>
      ({ ...run("w" + i, queued[i].id, "waiting", ...asks[i % 5]), ...(i ? {} : { block: { at: start, free: null } }) }))] });

    // Five runs that left within the hour, from a list the server kept for it.
    const minutes = (n) => start - n * 60_000;
    const finishedRuns = [0, 1, 2, 3, 4].map((i) => ({ id: "fin" + i + "-run", taskId: tasks[i].id, demand: { cpu: 2, memoryBytes: 4 * GB },
      joined: minutes(40 + i * 5), admitted: minutes(38 + i * 5), stopped: minutes(35 + i * 5), left: minutes(35 + i * 5), peakBytes: 2 * GB }));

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
        // The whole board is asked for with the listener second.
        if (name === "tasks.board") (receive ?? args)({ tasks: [...tasks, ...queued] });
        return () => {};
      },
    };
    const use = (cpu, gb) => ({ cpu, windowMs: 1000, memoryBytes: gb * GB, at: start });
    // With 9 GB asked and 7.3 GB resident, free memory is 7 - used + 7.3 GB, so every reading below, and the widths test's, heads the
    // memory bar with one decimal and the heading never changes width.
    const usage = { at: start, supported: true, runs: { a: use(3.1, 4.9), b: use(1.5, 2.4) }, history: {} };
    const invoke = async (name) => name === "supported" ? true : name === "usage" ? usage : saved.get(LINE_KEY);
    const props = { store, reads, invoke, point: {}, asks: { subscribe: () => () => {} }, cards: { emit: () => {} } };
    const rail = (collapsed) => ({ collapsed, show: () => {}, summarize: () => {} });

    const styles = document.createElement("style");
    styles.textContent = frame;
    document.head.append(styles);
    const roots = {};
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
    };
    window.lab = {
      draw,
      close(id) { roots[id].root.unmount(); roots[id].section.remove(); delete roots[id]; },
      waits: (n) => store.set(LINE_KEY, lineWith(n)),
      finished(on) {
        return Promise.all([
          store.set(FINISHED_KEY, packFinished({ from: minutes(90), window: 3_600_000, runs: finishedRuns }).value),
          ...["rail", "list"].map((surface) => store.set(DISPLAY_KEYS[surface], on ? { showFinished: true, finishedWindow: "1h" } : {})),
        ]);
      },
      // A line reading that differs only in its time, as a heartbeat sent every 15 seconds would; the server writes one only about once a minute.
      beat: (n) => store.set(LINE_KEY, { ...lineWith(50), at: start + n * 15_000 }),
      // Gives each Finished section a layer of its own, so Chromium's count says whether that section alone was painted.
      isolateFinished(on) {
        document.getElementById("finished-layers")?.remove();
        if (!on) return;
        const style = document.createElement("style");
        style.id = "finished-layers";
        style.textContent = ".hrq-fin { will-change: transform; }";
        document.head.append(style);
      },
      // Gives every run block, and every over end, a layer of its own, so Chromium's count says whether one of them was painted
      // rather than folding it into the page's own painting.
      isolateOver(on, selector = ".hrq-bar .hrq-seg.run, .hrq-over") {
        document.getElementById("over-layers")?.remove();
        if (!on) return;
        const style = document.createElement("style");
        style.id = "over-layers";
        style.textContent = selector + " { will-change: transform; }";
        document.head.append(style);
      },
      // A change that must repaint a Finished section, to show the count can see one.
      touch() { for (const time of document.querySelectorAll(".hrq-fin-time")) time.textContent += " "; },
      view: (view) => store.set(VIEW_KEY, { view, where: "both" }),
      pace: (seconds) => store.set(PACE_KEY, { seconds }),
      display: (surface, setting) => store.set(DISPLAY_KEYS[surface], setting),
      read(patch) { reading = { ...reading, ...patch }; for (const receive of resources) receive(current()); },
      unhinted(on) {
        document.getElementById("unhinted")?.remove();
        if (!on) return;
        const off = document.createElement("style");
        off.id = "unhinted";
        off.textContent = "* { will-change: auto !important; }";
        document.body.append(off);
      },
      place(id, where) { roots[id].section.style.marginTop = { offscreen: "200000px", below: innerHeight + "px" }[where] ?? ""; },
      hide(ids, on) { for (const id of ids) roots[id].section.style.display = on ? "none" : ""; },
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

  const cdp = await page.context().newCDPSession(page);
  let layers = [];
  let step;
  let trees = [];
  // Chromium counts in each layer how often it has painted that layer's content again. Every tree it sends during a
  // step is read, so a layer that appears or paints only for a moment is still caught.
  cdp.on("LayerTree.layerTreeDidChange", (event) => {
    if (!event.layers) return;
    layers = event.layers;
    trees.push(layers);
    if (!step) return;
    for (const layer of layers) {
      if (!step.counts.has(layer.layerId) || layer.paintCount > step.counts.get(layer.layerId)) step.seen.set(layer.layerId, layer);
    }
  });
  await cdp.send("DOM.enable");
  await cdp.send("LayerTree.enable");

  await page.evaluate(() => lab.view("room"));

  // Long enough for a saved change to be read and drawn, and for the visibility observer to answer a moved surface.
  const settle = () => page.evaluate(async () => {
    const frame = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
    // While a bar eases to its length it holds a layer of its own, which Chromium may report as gone only in a frame after the
    // easing ended, so the frames are counted from there.
    for (let still = 0; still < 6; still++) {
      await frame();
      if (document.getAnimations().some((animation) => animation instanceof CSSTransition)) still = -1;
    }
  });

  /**
   * What a layer draws in a panel, such as "list RAM" for a total or "rail button.hrq-wait-row". "page" is only a layer with
   * no element behind it (the root and the scroller) or an element outside the panels; a layer whose element cannot be read
   * is "unread layer", which no expectation holds, so it fails the check instead of folding into the page's paint.
   */
  async function layerName(layer) {
    if (!layer.backendNodeId) return "page";
    try {
      const { object } = await cdp.send("DOM.resolveNode", { backendNodeId: layer.backendNodeId });
      if (object.className === "CSSPseudoElement") {
        // A pseudo-element has no element to look the panel up from, so it is named by its kind and by the panel under its middle.
        const { node } = await cdp.send("DOM.describeNode", { backendNodeId: layer.backendNodeId });
        const [quad] = (await cdp.send("DOM.getContentQuads", { backendNodeId: layer.backendNodeId })).quads;
        const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
        const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
        const panel = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("article")?.id, [x, y]);
        return `${panel} pseudo ::${node.pseudoType}`;
      }
      const { result } = await cdp.send("Runtime.callFunctionOn", { objectId: object.objectId, returnByValue: true,
        functionDeclaration: `function () {
          const element = this.closest ? this : this.parentElement;
          const panel = element?.closest("article");
          if (!panel) return "page";
          // The processors and memory bars draw the same blocks, so a bar's label tells them apart (ignoring conditional " · cap").
          const bar = element.closest(".hrq-lane")?.querySelector(".hrq-lane-l")?.textContent?.split(" · ")[0];
          return panel.id + " " + (element.matches(".hrq-total-row") ? element.firstElementChild.textContent
            : (bar ? bar + " " : "") + element.localName + "." + [...element.classList].join(".")
              // Every run of a bar shares its classes, so a run block and an over end are told apart by key.
              + (element.matches(".hrq-seg.run, .hrq-over") ? "[" + element.dataset.blockKey + "]" : ""));
        }` });
      return result.value;
    } catch {
      return "unread layer";
    }
  }
  /** Every layer the panels hold, painted or idle. */
  const panelLayers = async (tree = layers) => (await Promise.all(tree.map(layerName))).filter((name) => name !== "page").sort();

  const shown = () => page.evaluate(() => [...document.querySelectorAll(".hrq-total-value")].map((b) => b.textContent));
  // 5.4 and 7.8 of 12 processors in use leave 6.6 and 4.2 idle, 5.28 and 3.36 of them free for runs, so each number
  // changes and keeps its width.
  const readings = [{ idle: 0.55, used: 10.2 * 2 ** 30 }, { idle: 0.35, used: 11.4 * 2 ** 30 }];
  let sent = 0;
  /** What Chromium paints or adds for one computer reading that changes every CPU and RAM number on screen. */
  async function repaintedBy(reading) {
    const before = await shown();
    step = { counts: new Map(layers.map((layer) => [layer.layerId, layer.paintCount])), seen: new Map() };
    await page.evaluate((next) => lab.read(next), reading);
    await settle();
    const painted = [...step.seen.values()];
    step = undefined;
    const after = await shown();
    assert.ok(after.length && after.every((text, i) => text !== before[i]), `every total changes: ${before} -> ${after}`);
    return { names: [...new Set(await Promise.all(painted.map(layerName)))].sort(), before, after };
  }
  /** What Chromium paints for one change made in the page, named as in repaintedBy. */
  async function paintedByChange(change) {
    step = { counts: new Map(layers.map((layer) => [layer.layerId, layer.paintCount])), seen: new Map() };
    await page.evaluate(change);
    await settle();
    const painted = [...step.seen.values()];
    step = undefined;
    return [...new Set(await Promise.all(painted.map(layerName)))].sort();
  }
  /** Four readings that keep each number's width, the first being the first one after whatever changed before. */
  async function repaintedByReadings() {
    await page.mouse.move(0, 0);
    await settle();
    const each = [];
    for (let i = 0; i < 4; i++) each.push((await repaintedBy(readings[sent++ % 2])).names);
    return each;
  }

  /** The panels hold exactly these layers, and the hint adds no layer anywhere else. */
  async function expectLayers(names, state) {
    await settle();
    assert.deepEqual(await panelLayers(), [...names].sort(), `${state}: exactly these layers`);
    if (!names.length) return;
    const hinted = layers.length;
    await page.evaluate(() => lab.unhinted(true));
    await settle();
    assert.deepEqual(await panelLayers(), [], `${state}: no panel layers without the hint`);
    assert.equal(layers.length, hinted - names.length, `${state}: the hint adds these layers only`);
    await page.evaluate(() => lab.unhinted(false));
    await settle();
  }

  // Each bar's heading, other apps, free, and the Held unused key line, as layerName names them.
  const room = (id) => [
    ...["memory", "processors"].flatMap((bar) =>
      [`${id} ${bar} button.hrq-seg.other.is-layered`, `${id} ${bar} button.hrq-seg.rest.is-layered`, `${id} ${bar} span.hrq-lane-s.is-layered`]),
    `${id} span.hrq-held-key.is-layered`,
  ];
  const waitLine = (id) => `${id} p.hrq-queue-wait.is-layered`;
  const rail = ["rail CPU", "rail RAM", ...room("rail")];
  const both = ["list CPU", "list RAM", ...room("list"), ...rail];
  const LISTS = { zen: "hrq-zen-waits", room: "hrq-waits.is-grouped", tiles: "hrq-tiles", timeline: "hrq-tl-waits" };
  // The full list draws Zen's waiting rows as columns, so it is the Room map's table too.
  const listLayer = (id, view = "room") => `${id} div.${id === "list" && view === "zen" ? `${LISTS.room}.` : ""}${LISTS[view]}.is-layered`;
  /** What a surface holds: the layers its readings repaint and its waiting list. */
  const railHeld = [...rail, listLayer("rail")];
  const bothHeld = [...both, listLayer("rail"), listLayer("list")];
  const heldWith = (names) => names === both ? bothHeld : railHeld;
  async function expectTotalsOnly(names, state) {
    const each = await repaintedByReadings();
    assert.deepEqual(each, each.map(() => [...names].sort()), `${state}: each reading repaints those layers only`);
    await expectLayers(heldWith(names), state);
    console.log(`${state}: each reading repainted ${names.length} layers and nothing else (${names.join(", ")}).`);
  }

  // 9.6 processors and 9.9 GB against 10.2 and 10.0: every total gains a digit one way and loses it the other. The bars'
  // headings keep their width: with the reserve taken out, 1.92 and 1.44 processors and 2.8 and 2.7 GB are free.
  const narrow = { idle: 0.2, used: 9.9 * 2 ** 30 };
  const wide = { idle: 0.15, used: 10 * 2 ** 30 };
  async function expectWidthChange(names, state) {
    await page.evaluate((next) => lab.read(next), narrow);
    await settle();
    for (const reading of [wide, narrow]) {
      const painted = await repaintedBy(reading);
      assert.ok(painted.after.every((text, i) => text.length !== painted.before[i].length), `every width changes: ${painted.after}`);
      assert.deepEqual(painted.names.filter((name) => name !== "page"), [...names].sort(), `${state}: a new width repaints no other layer`);
      assert.deepEqual(await panelLayers(), [...heldWith(names)].sort(), `${state}: a new width keeps the same layers`);
    }
    const same = await repaintedBy({ idle: 0.225, used: 8.8 * 2 ** 30 });
    assert.deepEqual(same.names, [...names].sort(), `${state}: the next reading of the same width repaints the numbers alone`);
    await page.evaluate((next) => lab.read(next), readings[(sent - 1) % 2]);
    console.log(`${state}: gaining and losing a digit kept the same ${names.length} layers.`);
  }

  // Under the default 5 s check interval, a computer reading arriving right away must not update totals or repaint any layer.
  await page.evaluate(() => lab.waits(50));
  await page.evaluate(() => lab.draw("rail"));
  await page.waitForFunction(() => document.querySelectorAll("#rail .hrq-wait-row").length === 50);
  await settle();
  const heldBefore = await shown();
  step = { counts: new Map(layers.map((layer) => [layer.layerId, layer.paintCount])), seen: new Map() };
  await page.evaluate((next) => lab.read(next), readings[0]);
  await settle();
  const heldPainted = [...step.seen.values()];
  step = undefined;
  assert.deepEqual(await shown(), heldBefore, "default 5 s pace holds an early computer reading");
  assert.deepEqual(heldPainted, [], "an early computer reading paints zero layers");
  console.log("Default 5 s pace held an early computer reading and painted 0 layers.");
  // Use a 10 ms pace for the layer-isolation sweeps so each reading flushes during settle().
  await page.evaluate(() => lab.pace(0.01));
  await settle();
  await page.evaluate((next) => lab.read(next), readings[1]);
  await settle();

  // The rail alone, then the full list opened beside it, closed and opened again.
  for (const waits of [50, 500]) {
    await page.evaluate((n) => lab.waits(n), waits);
    await page.evaluate(() => lab.draw("rail"));
    await page.waitForFunction((n) => document.querySelectorAll("#rail .hrq-wait-row").length === n, waits);
    await settle();
    await expectTotalsOnly(rail, `${waits} waiting, rail only`);
    await expectWidthChange(rail, `${waits} waiting, rail only`);
    for (const state of ["full list open", "full list opened again"]) {
      await page.evaluate(() => lab.draw("list"));
      await page.waitForFunction((n) => document.querySelectorAll("#list .hrq-wait-row").length === n, waits);
      await settle();
      await expectTotalsOnly(both, `${waits} waiting, ${state}`);
      await expectWidthChange(both, `${waits} waiting, ${state}`);
      await page.evaluate(() => lab.close("list"));
      await settle();
      await expectTotalsOnly(rail, `${waits} waiting, full list closed`);
      await expectWidthChange(rail, `${waits} waiting, full list closed`);
    }
  }

  // Reserved room on: each bar's reserved block is one more layer that follows the reading like the free block. Only the
  // unlayered Reserved key line changes with a reading and repaints the page, so it alone is hidden while the run blocks
  // and layered Held unused line are held to paint nothing on the page.
  await page.evaluate(() => lab.waits(50));
  await page.evaluate(() => lab.draw("list"));
  await page.waitForFunction(() => ["rail", "list"].every((id) => document.querySelectorAll(`#${id} .hrq-wait-row`).length === 50));
  await page.evaluate(() => Promise.all(["rail", "list"].map((id) => lab.display(id, { showReserved: true }))));
  await settle();
  const reserved = (id) => ["memory", "processors"].map((bar) => `${id} ${bar} button.hrq-seg.reserved.is-layered`);
  const withReserved = [...both, ...reserved("rail"), ...reserved("list")];
  const reservedHeld = [...withReserved, listLayer("rail"), listLayer("list")];
  await expectLayers(reservedHeld, "50 waiting, Reserved room on");
  const keyed = await repaintedBy(readings[sent++ % 2]);
  assert.ok(keyed.names.includes("page"), `the key line is the page's own painting: ${keyed.names}`);
  const hideKeys = await page.addStyleTag({ content: ".hrq-reserved-key { display: none !important; }" });
  await settle();
  await expectLayers(reservedHeld, "50 waiting, Reserved room on, key line out of the way");
  await page.mouse.move(0, 0);
  const painted = [];
  for (let i = 0; i < 4; i++) painted.push((await repaintedBy(readings[sent++ % 2])).names);
  // The memory reserve is a share of the computer's memory, which no reading changes, so only the processors one repaints.
  const repainted = withReserved.filter((name) => !name.includes("memory button.hrq-seg.reserved"));
  assert.deepEqual(painted, painted.map(() => [...repainted].sort()), "Reserved room on: each reading repaints those layers and no run block or other part of the page");
  // The reading sees an unlayered block repaint: one run block redrawn on its own is the page painting again.
  step = { counts: new Map(layers.map((layer) => [layer.layerId, layer.paintCount])), seen: new Map() };
  await page.evaluate(() => { document.querySelector("#rail .hrq-seg.run .hrq-seg-txt").style.opacity = "0.9"; });
  await settle();
  const touched = [...new Set(await Promise.all([...step.seen.values()].map(layerName)))];
  step = undefined;
  assert.ok(touched.includes("page"), `a repainted run block is read as the page painting: ${touched}`);
  await page.evaluate(() => { document.querySelector("#rail .hrq-seg.run .hrq-seg-txt").style.opacity = ""; });
  await hideKeys.evaluate((style) => style.remove());
  await page.evaluate(() => Promise.all(["rail", "list"].map((id) => lab.display(id, {}))));
  await page.evaluate(() => lab.close("list"));
  await settle();
  await expectLayers(railHeld, "Reserved room off again, list closed");
  console.log(`Reserved room on added ${withReserved.length - both.length} layers (${reserved("rail").length} per surface), repainted with each reading except the memory reserve and nothing else, and went away when off.`);

  // What the queue waits for on: the line under Waiting takes a layer of its own on each surface, repaints with each
  // reading without painting the page or the waiting list, and goes away when turned off again.
  await page.evaluate(() => lab.waits(50));
  await page.evaluate(() => lab.draw("list"));
  await page.waitForFunction(() => ["rail", "list"].every((id) => document.querySelectorAll(`#${id} .hrq-wait-row`).length === 50));
  await page.evaluate(() => Promise.all(["rail", "list"].map((id) => lab.display(id, { showQueueWait: true }))));
  await settle();
  const withWaitLine = [...both, waitLine("rail"), waitLine("list")];
  const waitLineHeld = [...withWaitLine, listLayer("rail"), listLayer("list")];
  await expectLayers(waitLineHeld, "50 waiting, What the queue waits for on");
  await page.mouse.move(0, 0);
  const waitPainted = [];
  for (let i = 0; i < 4; i++) waitPainted.push((await repaintedBy(readings[sent++ % 2])).names);
  assert.deepEqual(waitPainted, waitPainted.map(() => [...withWaitLine].sort()), "What the queue waits for on: each reading repaints those layers and nothing else");
  await page.evaluate(() => Promise.all(["rail", "list"].map((id) => lab.display(id, {}))));
  await page.evaluate(() => lab.close("list"));
  await settle();
  await expectLayers(railHeld, "What the queue waits for off again, list closed");
  console.log("What the queue waits for on added 2 layers (1 per surface), repainted with each reading without touching the page, and went away when off.");

  // Short lists keep the page's own painting and take no layer.
  await page.evaluate(() => lab.draw("list"));
  for (const waits of [5, 49]) {
    await page.evaluate((n) => lab.waits(n), waits);
    await page.waitForFunction((n) => ["rail", "list"].every((id) => document.querySelectorAll(`#${id} .hrq-wait-row`).length === n), waits);
    await expectLayers([], `${waits} waiting`);
    const each = await repaintedByReadings();
    assert.deepEqual(each, each.map(() => ["page"]), `${waits} waiting: the page repaints`);
    console.log(`${waits} waiting: no layers.`);
  }

  // Bounded check: the waiting list has its own layer exactly when its surface shows it, it has 50 or more runs, the page is
  // shown and the rail is unfolded, in every view and for every total choice. A total bar has its own layer exactly when its surface shows the computer total and
  // the waiting list, that list has 50 or more runs, the page is shown and the rail is unfolded. Far off screen the surface drops its layer hints; nearby surfaces keep them. Every view, total choice and waiting choice at 0, 49, 50 and 51 waits, on both surfaces, each
  // seen, far off screen, on a hidden page and, for the rail, folded. Each state reads the layers Chromium holds.
  const views = ["zen", "room", "tiles", "timeline"];
  const scopes = ["computer", "running", "hidden"];
  const lengths = [{ waits: 0, long: false }, { waits: 49, long: false }, { waits: 50, long: true }, { waits: 51, long: true }];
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
  for (const { waits, long } of lengths) {
    await page.evaluate((n) => lab.waits(n), waits);
    for (const view of views) {
      await page.evaluate((next) => lab.view(next), view);
      for (const totalScope of scopes) {
        // The two surfaces take opposite waiting choices too, so neither can borrow the other's.
        for (const [railWaiting, listWaiting] of [[true, true], [false, false], [true, false], [false, true]]) {
          await page.evaluate(({ totalScope, railWaiting, listWaiting }) => Promise.all([
            lab.display("rail", { totalScope: totalScope === "hidden" ? "computer" : totalScope, showTotalBars: totalScope !== "hidden", showWaiting: railWaiting }),
            lab.display("list", { totalScope: totalScope === "hidden" ? "computer" : totalScope, showTotalBars: totalScope !== "hidden", showWaiting: listWaiting }),
          ]), { totalScope, railWaiting, listWaiting });
          for (const [place, visible] of Object.entries(places)) {
            await restore();
            await visible.apply();
            const state = `${waits} waiting, ${view}, ${totalScope} total, waiting ${railWaiting}/${listWaiting}, ${place}`;
            const layered = (id, showWaiting) => view === "room" && showWaiting && long && visible[id];
            const totals = (id, showWaiting) => showWaiting && long && visible[id] && totalScope === "computer" ? [`${id} CPU`, `${id} RAM`] : [];
            // The bars follow the computer reading whatever the total shows, so they are layered on every long Room map.
            const bars = (id, showWaiting) => layered(id, showWaiting) ? room(id) : [];
            const waitingLayers = (id, showWaiting) => showWaiting && long && visible[id] ? [listLayer(id, view)] : [];
            const expected = [...totals("list", listWaiting), ...totals("rail", railWaiting),
              ...bars("list", listWaiting), ...bars("rail", railWaiting), ...waitingLayers("list", listWaiting), ...waitingLayers("rail", railWaiting)];
            await expectLayers(expected, state);
            if (totalScope === "running") {
              // Running-only totals must be numbers here, or their having no layer would prove nothing.
              for (const id of ["rail", "list"].filter((surface) => visible[surface])) {
                await page.waitForFunction((surface) => {
                  const numbers = [...document.querySelectorAll(`#${surface} .hrq-total-value`)];
                  return numbers.length === 2 && numbers.every((b) => !b.textContent.startsWith("—"));
                }, id);
              }
              await expectLayers(expected, `${state}, numeric`);
            }
            cases++;
          }
        }
      }
    }
  }
  console.log(`${cases} view, total, waiting, length and visibility states on both surfaces held the expected layers.`);

  // Memory promised past the computer: asks of 9 GB and other apps of 7.7 and 8.1 GB on 16 GB, so the memory bar scales to
  // 16.7 and 17.1 GB, its outline ends at 16 and the over end hangs outside. A reading that moves memory repaints the totals,
  // the key line, the bar's outline, its run blocks and its end, which follow the scale; one that leaves memory alone
  // repaints none of the memory bar.
  await restore();
  await page.evaluate(() => Promise.all([lab.view("room"), lab.display("rail", {}), lab.display("list", {})]));
  await page.evaluate(() => lab.waits(50));
  await page.evaluate(() => lab.draw("list"));
  await page.waitForFunction(() => ["rail", "list"].every((id) => document.querySelectorAll(`#${id} .hrq-wait-row`).length === 50));
  const overReadings = [{ idle: 0.02, used: 15 * 2 ** 30 }, { idle: 0.01, used: 15.4 * 2 ** 30 }];
  await page.evaluate((next) => lab.read(next), overReadings[1]);
  await settle();
  assert.equal(await page.locator(".hrq-over").count(), 2, "the memory bar on each surface draws its over end");
  assert.deepEqual(await page.locator("#rail .hrq-over, #list .hrq-over").evaluateAll((els) => els.map((el) => el.closest(".hrq-lane").querySelector(".hrq-lane-l").textContent)), ["memory", "memory"]);
  // Every run block and over end gets a layer of its own for the readings below, so a repaint of one is named instead of
  // folded into the page's painting with the key line.
  await page.evaluate(() => lab.isolateOver(true));
  await settle();
  const overEach = [];
  await page.mouse.move(0, 0);
  for (let i = 0; i < 4; i++) overEach.push((await repaintedBy(overReadings[i % 2])).names);
  // Free blocks and the memory heading do not change here, and the key line, which is unlayered, is the page's own painting.
  const overLayers = (id) => [`${id} CPU`, `${id} RAM`, `${id} memory button.hrq-seg.other.is-layered`, `${id} processors button.hrq-seg.other.is-layered`,
    `${id} processors span.hrq-lane-s.is-layered`, `${id} span.hrq-held-key.is-layered`];
  // Each run of each bar is named by its key, so a repaint of one run cannot hide behind another's. Measured on main with the two
  // ticks in the same fixture, each reading repainted every run block of both bars (a run's width follows the bar's scale, and
  // other apps move it) and the layers above, and it had no over end or outline; the bar past the computer repaints the same
  // runs and layers, plus its end and its outline, which follow the scale too, and it must repaint no more.
  const runKeys = await page.evaluate(() => [...document.querySelectorAll("#rail .hrq-lane")].map((lane) => [...lane.querySelectorAll(".hrq-seg.run")].map((run) => run.dataset.blockKey)));
  assert.deepEqual(runKeys.map((keys) => keys.length), [2, 2], "both bars draw the same two runs");
  const mainNames = ["rail", "list"].flatMap((id) => [...overLayers(id), ...["processors", "memory"].flatMap((bar, i) => runKeys[i].map((key) => `${id} ${bar} button.hrq-seg.run[${key}]`))]);
  // These readings also change how much of its ask a run is drawn to use of the processors. While that fill eases, Chromium
  // moves it on a layer of its own, with one more for the key drawn over it, instead of painting the block at every frame.
  const easing = (id) => [`${id} processors i.hrq-seg-fill`, `${id} processors span.hrq-seg-txt`];
  const overNames = [...mainNames, "page", ...["rail", "list"].flatMap((id) => [...easing(id), `${id} memory button.hrq-over[rest:memoryOver]`, `${id} pseudo ::after`])].sort();
  // Chromium names a layer that squashes the processors bar's own painting after the bar. Main repainted it with these readings when
  // the runs were not isolated and this change does when they are, so it says nothing about a run and is left out of both.
  const squashed = (names) => names.filter((name) => !/ processors div\.hrq-bar$/.test(name));
  assert.deepEqual(overEach.map(squashed), overEach.map(() => overNames), "memory past the computer: each reading repaints each run block main repainted, its layers, the easing fills, the end and the outline, and nothing else");
  // A reading that moves only the processors leaves the memory bar's scale alone: not one of its run blocks nor its end paints.
  const cpuOnly = await paintedByChange(() => lab.read({ idle: 0.03 }));
  assert.deepEqual(cpuOnly.filter((name) => /memory button\.(hrq-over|hrq-seg\.run)|pseudo/.test(name)), [], `a reading that leaves memory alone repaints no memory run block, over end or outline: ${cpuOnly}`);
  await page.evaluate((next) => lab.read(next), overReadings[1]);
  await settle();
  // The count sees a run block or an over end painted again: this change repaints each of them, and nothing else.
  const blockPainted = await paintedByChange(() => { document.querySelector("#list .hrq-lane:has(.hrq-over) .hrq-seg.run .hrq-seg-txt").textContent += " "; });
  assert.ok(blockPainted.includes(`list memory button.hrq-seg.run[${runKeys[1][0]}]`), `a repainted run block is named by its key: ${blockPainted}`);
  const endPainted = await paintedByChange(() => { document.querySelector("#rail .hrq-over-fill").style.opacity = "0.9"; });
  assert.ok(endPainted.includes("rail memory button.hrq-over[rest:memoryOver]"), `a repainted over end is named: ${endPainted}`);
  await page.evaluate(() => { document.querySelector("#rail .hrq-over-fill").style.opacity = ""; });
  await page.evaluate(() => lab.isolateOver(false));
  await settle();
  // No free block is drawn while memory and processors are full, and the memory heading is a layer that no reading here changes.
  const drawn = ["rail", "list"].flatMap((id) => [...overLayers(id), `${id} memory span.hrq-lane-s.is-layered`, `${id} pseudo ::after`, listLayer(id)]);
  await settle();
  assert.deepEqual(await panelLayers(), [...drawn].sort(), "memory past the computer: exactly these layers");
  // Each bar's outline sits over a layered block, so Chromium gives it a layer of its own, which goes with the hint.
  const hinted = layers.length;
  await page.evaluate(() => lab.unhinted(true));
  await settle();
  assert.deepEqual(await panelLayers(), [], "memory past the computer: no panel layers without the hint");
  assert.equal(layers.length, hinted - drawn.length, "memory past the computer: the hint adds these layers and one under each outline");
  await page.evaluate(() => lab.unhinted(false));
  await settle();
  console.log(`Memory past the computer: each reading repainted ${overNames.length - 1} layers and the key line, nothing else.`);
  // Back to a reading that leaves room, as the sections after this one expect.
  await page.evaluate((next) => lab.read(next), readings[1]);
  await settle();

  // A nearby off-screen surface keeps its layers; a distant surface releases them.
  await restore();
  await page.evaluate(() => Promise.all([lab.view("room"), lab.display("rail", {}), lab.display("list", {})]));
  await page.evaluate(() => lab.waits(50));
  for (const [id, other] of [["rail", "list"], ["list", "rail"]]) {
    await page.evaluate((hidden) => lab.hide([hidden], true), other);
    await page.evaluate((surface) => lab.place(surface, "below"), id);
    await settle();
    assert.ok(await page.evaluate((surface) => document.getElementById(surface).getBoundingClientRect().top >= innerHeight, id),
      `${id} is wholly below the screen`);
    // A surface that is not seen asks for no per-run readings, so it draws no room and has none of its layers.
    await expectLayers([`${id} CPU`, `${id} RAM`, listLayer(id)], `${id} just below the screen`);
    await page.evaluate((hidden) => lab.hide([hidden], false), other);
    await restore();
  }
  console.log("A rail and a full list just below the screen kept their layers.");

  // Finished runs: a line reading that differs only in its time redraws nothing in the Finished sections. Each gets a layer
  // of its own here, and Chromium's paint count for that layer is what is read; a change to its text must raise the count.
  await restore();
  await page.evaluate(() => Promise.all([lab.view("room"), lab.display("rail", {}), lab.display("list", {})]));
  await page.evaluate(() => lab.waits(50));
  await page.evaluate(() => lab.finished(true));
  await page.evaluate(() => lab.isolateFinished(true));
  await page.waitForFunction(() => ["rail", "list"].every((id) => document.querySelectorAll(`#${id} .hrq-fin .hrq-fin-row`).length >= 3));
  await settle();
  const finishedNames = (await panelLayers()).filter((name) => name.includes("hrq-fin"));
  assert.equal(finishedNames.length, 2, `each surface's Finished section has its own layer: ${finishedNames}`);
  /** The layers Chromium paints again while `action` runs. */
  async function paintedDuring(action, arg) {
    await settle();
    step = { counts: new Map(layers.map((layer) => [layer.layerId, layer.paintCount])), seen: new Map() };
    await page.evaluate(action, arg);
    await settle();
    const painted = [...step.seen.values()];
    step = undefined;
    return [...new Set(await Promise.all(painted.map(layerName)))].filter((name) => name.includes("hrq-fin")).sort();
  }
  for (let beat = 1; beat <= 3; beat++) {
    assert.deepEqual(await paintedDuring((n) => lab.beat(n), beat), [], `queue reading ${beat} paints no Finished section`);
  }
  assert.deepEqual(await paintedDuring(() => lab.touch()), finishedNames, "a change inside the Finished sections does repaint them");
  await page.evaluate(() => lab.isolateFinished(false));
  await page.evaluate(() => lab.finished(false));
  await restore();
  console.log("Queue readings that differ only in their time repainted no Finished section; a change inside one did.");

  // Shrinking, hiding, losing the reading and closing drop the layers; each way back restores them.
  await restore();
  await page.evaluate(() => Promise.all([lab.view("room"), lab.display("rail", {}), lab.display("list", {})]));
  let subscriptions;
  for (let cycle = 0; cycle < 6; cycle++) {
    await page.evaluate((n) => lab.waits(n), 500);
    await expectLayers(bothHeld, "long");
    subscriptions ??= await page.evaluate(() => lab.subscriptions());
    await page.evaluate(() => lab.waits(5));
    await expectLayers([], "shrunk");
    await page.evaluate(() => lab.waits(500));
    await expectLayers(bothHeld, "long again");
    await page.evaluate(() => lab.page("hidden"));
    await expectLayers([], "hidden");
    await page.evaluate(() => lab.page("visible"));
    await expectLayers(bothHeld, "restored");
    await page.evaluate(() => lab.read({ status: "stale" }));
    await expectLayers([listLayer("rail"), listLayer("list")], "no computer reading");
    await page.evaluate(() => lab.read({ status: "fresh" }));
    await expectLayers(bothHeld, "reading back");
    await page.evaluate(() => lab.close("list"));
    await expectLayers(railHeld, "list closed");
    await page.evaluate(() => lab.draw("list"));
    await expectLayers(bothHeld, "list reopened");
    assert.deepEqual(await page.evaluate(() => lab.subscriptions()), subscriptions, "no added subscriptions");
  }
  // The first layer tree after a return is the one its first frame made. Layers added after that frame would be missing.
  await page.evaluate(() => lab.hide(["rail", "list"], true));
  await expectLayers([], "put away");
  trees = [];
  await page.evaluate(() => lab.hide(["rail", "list"], false));
  await settle();
  // The totals and the list come from what the surface keeps; the bars wait for the per-run readings a
  // surface asks for only once it is seen again, so they take their layers when they arrive, as their blocks do.
  assert.deepEqual(await panelLayers(trees[0]), [...both.filter((name) => !name.includes("is-layered")), listLayer("rail"), listLayer("list")].sort(),
    "a returning surface layers its totals and its waiting list in its first frame");
  await expectLayers(bothHeld, "a returning surface layers its bars once its readings arrive");

  await page.evaluate(() => { lab.close("list"); lab.close("rail"); });
  await expectLayers([], "unmounted");
  assert.deepEqual(await page.evaluate(() => lab.subscriptions()), { store: 0, resources: 0 });
  assert.deepEqual(errors, []);
  console.log("6 shrink, hide, stale, close and reopen cycles kept layers and subscriptions bounded.");
} finally {
  await browser.close();
}
