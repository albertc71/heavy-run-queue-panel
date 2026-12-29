import assert from "node:assert/strict";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { eased } from "./eased.mjs";

// Asked for: the panel lagged with a long queue, because the pointer moving, or one run leaving, built every waiting row
// again and each reading laid the whole panel out some twenty times. The approved plan's bounds, with 130 waiting runs:
// at most three rows built when the pointer changes row, only the rows that show something else when a run leaves or joins,
// none on a reading, and at most three layouts a reading while the bars ease.
// Zen and the Room map draw a row for each task, with its runs behind a button; the bounds hold with those rows too.
// Rows kept from an earlier drawing bring two rules that no example settles, so generated queues check them in every view
// on both surfaces, for this computer's queue and a paired one's: a reused row always shows the newest data, and no waiting
// run is missing.
// node redraw.mjs [seed] draws other queues than the fixed ones.
const SEED = Number(process.argv[2] ?? 20250101);
const WAITS = 130;
const VIEWS = ["room", "zen", "tiles", "timeline"];
const SURFACES = ["rail", "list"];
const STEPS = 60;
/** Changes that leave the runs as they are, so no new word of what they use may be needed to draw them. */
const QUIET = new Set(["takes another priority", "takes another name", "takes another key", "a project is focused, or none", "another task is on screen, or none",
  "names are shown or hidden", "runs are drawn compact or not", "rows are tasks or runs"]);
const WAITING = 'button[data-block-key][aria-label*=". Waiting for "]';
const TASK = "task ";
const runKey = (key) => key.replace(TASK, "");

const modules = join(import.meta.dirname, "node_modules");
const bundle = await build({
  absWorkingDir: import.meta.dirname,
  stdin: { sourcefile: "redraw.jsx", resolveDir: import.meta.dirname, loader: "jsx", contents: `
    import { createRoot } from "react-dom/client";
    import Panel from "../../panel.tsx";
    import LineCard from "../../cards/line.tsx";
    import { formatKeptComputer } from "../../computers.ts";
    import { LINE_KEY } from "../../line.ts";
    import { LEASE_MS, SIGNAL_KEY } from "../../paired.ts";
    import { DISPLAY_KEYS, PACE_KEY, VIEW_KEY } from "../../words.ts";
    import frame from "./frame.css";

    const GB = 2 ** 30;
    let reading = { idle: 0.35, used: 21.4 };
    let line, board, paired, pairedQueue, round = 0;
    let app = { openTaskIds: [], shownTaskId: null, litTaskId: null, focusedProjectId: null };
    const saved = new Map([[PACE_KEY, { seconds: 0.01 }]]);
    const listeners = new Set(), resources = new Set(), boards = new Set();
    // As in the host, every read gives objects of its own.
    const store = {
      async get(key) { return structuredClone(saved.get(key)); },
      async set(key, value) { saved.set(key, value); for (const notify of listeners) notify(key); },
      async delete(key) { saved.delete(key); for (const notify of listeners) notify(key); },
      subscribe(notify) { listeners.add(notify); return () => listeners.delete(notify); },
    };
    const current = () => ({ computers: [null, ...paired ? ["other"] : []].map((computerId) => ({ computerId, label: computerId ?? "home", reading: { status: "fresh", memoryUsedBytes: reading.used * GB,
      observation: { cpu: { logicalCpus: 20, idleFraction: reading.idle }, memory: { totalBytes: 32 * GB } } } })) });
    const reads = {
      subscribe(name, args, receive) {
        const take = receive ?? args;
        const [set, value] = name === "computers.resources" ? [resources, current()] : name === "tasks.board" ? [boards, structuredClone(board)] : [];
        if (!set) return () => {};
        set.add(take);
        take(value);
        return () => set.delete(take);
      },
    };
    const usage = (runs) => ({ at: Date.now(), supported: true, history: {}, runs: Object.fromEntries(runs.filter((run) => run.id && run.state === "running").map((run, i) =>
      [run.id, { cpu: 1 + (round * 3 + i) % 5 / 4, windowMs: 1000, memoryBytes: (1 + (round + i) % 4 / 3) * GB, at: Date.now() }])) });
    let held = Promise.resolve(), release;
    const answer = () => ({ configured: true, counts: [{ id: "other", status: "live", remainingMs: LEASE_MS, running: 0, waiting: 0 }],
      queue: { id: "other", status: "live", remainingMs: LEASE_MS, receivedAt: Date.now(), runs: pairedQueue, use: usage(pairedQueue) } });
    const invoke = async (name) => name === "supported" ? true : name === "usage" ? held.then(() => usage(line.runs)) : structuredClone(name === "readPaired" ? answer() : line);
    const props = { store, reads, invoke, point: {}, asks: { subscribe: () => () => {} }, cards: { emit: () => {} } };
    const styles = document.createElement("style");
    styles.textContent = frame;
    document.head.append(styles);

    const shown = new Map();
    const draw = (surface, name = surface) => {
      const article = document.createElement("article"), body = document.createElement("section");
      article.id = surface;
      article.dataset.name = name;
      article.append(body);
      document.getElementById("root").append(article);
      const root = createRoot(body);
      const kept = paired ? formatKeptComputer("other") : undefined;
      const rail = { collapsed: false, kept, show() {}, summarize() {} }, card = { id: "line", data: null, revision: 0, kept };
      const render = () => root.render(surface === "rail" ? <Panel {...props} view={app} rail={rail} /> : <LineCard {...props} view={app} card={card} />);
      render();
      shown.set(name, { root, article, render });
    };
    window.lab = {
      draw,
      close(name) { const { root, article } = shown.get(name); root.unmount(); article.remove(); shown.delete(name); },
      view: (view) => saved.set(VIEW_KEY, { view, where: "both" }),
      // The paired computer holds the generated queue then, and this one a single run that may not be drawn.
      pair() { paired = true; },
      queue(next) {
        if (!paired) { line = next; return store.set(LINE_KEY, next); }
        line = { at: next.at, runs: [{ id: "home", taskId: "t0", state: "waiting", joined: next.at - 60_000, demand: { cpu: 1, memoryBytes: GB } }] };
        pairedQueue = next.runs;
        return Promise.all([store.set(LINE_KEY, line), store.set(SIGNAL_KEY, {})]);
      },
      board(next) { board = next; for (const take of boards) take(structuredClone(board)); },
      app(next) { app = { ...app, ...next }; for (const { render } of shown.values()) render(); },
      // Keeps back what the runs use, which would otherwise come every few milliseconds and draw the bars again whatever changed.
      hold() { held = new Promise((done) => { release = done; }); },
      release() { release?.(); },
      display: (setting) => Promise.all(["rail", "list"].map((surface) => store.set(DISPLAY_KEYS[surface], setting))),
      read() { round++; reading = { idle: 0.3 + round % 5 * 0.07, used: 20 + round % 6 * 0.7 }; for (const take of resources) take(current()); },
    };
  ` },
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: { ".css": "text" },
  nodePaths: [modules],
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [{ name: "count", setup(b) {
    b.onResolve({ filter: /^@infinitary\/ui$/ }, () => ({ path: join(import.meta.dirname, "ui.jsx") }));
    b.onResolve({ filter: /^react$/ }, () => ({ path: join(modules, "react/index.js") }));
    b.onResolve({ filter: /^react\/jsx-runtime$/ }, ({ importer }) => importer === "counted"
      ? { path: join(modules, "react/jsx-runtime.js") } : { path: "counted", namespace: "counted" });
    // Notes the run of every waiting row the panel builds, whether or not the page then changes.
    b.onLoad({ filter: /.*/, namespace: "counted" }, () => ({ resolveDir: import.meta.dirname, contents: `
      import * as real from "react/jsx-runtime";
      window.built = [];
      const note = (make) => (type, props, key) => {
        if (type === "button" && /hrq-wait-row|hrq-zen-row(?!.* is-running)|hrq-tile wait|hrq-sg wait/.test(props.className)) window.built.push(props["data-block-key"]);
        return make(type, props, key);
      };
      export const jsx = note(real.jsx), jsxs = note(real.jsxs), Fragment = real.Fragment;
    ` }));
  } }],
});

const GB = 2 ** 30;
const start = Date.parse("2025-01-01T17:15:00Z");
/** Numbers from 0 to 1 that are the same for the same seed (mulberry32). */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** A queue and its board, and the changes the server and the board make to them. */
function world(seed) {
  const random = seeded(seed);
  const below = (n) => Math.floor(random() * n);
  const pick = (list) => list[below(list.length)];
  // The queue is read at `now`, which runs ahead of the clock the ages follow until that one moves on, once a minute.
  let named = 0, now = start, minute = start, display = { showNames: true };
  const app = { focusedProjectId: null, shownTaskId: null };
  const PROJECTS = ["APP", "WEB", "QA"].map((key) => ({ id: `project-${key}`, key, name: key }));
  const task = (i, project) => ({ projectId: project.id, key: `${project.key}-${i + 1}` });
  const tasks = Array.from({ length: 40 }, (_, i) => ({ id: `t${i}`, ...task(i, pick(PROJECTS)), title: `Check the sample project ${i}`, shortTitle: `Check ${i}`, priority: i % 4, status: "active" }));
  const ask = () => ({ cpu: pick([0.5, 1, 2, 3, 4, 12]), memoryBytes: pick([0.5, 1.25, 2, 4, 10.5]) * GB });
  const joins = (minutes = 0) => ({ id: `r${named++}`, taskId: pick(tasks).id, state: "waiting", joined: now - minutes * 60_000, demand: ask() });
  let runs = [...Array.from({ length: 3 }, () => ({ ...joins(70), state: "running", admitted: now - 50 * 60_000 })),
    // The last ones joined within the Timeline's 15 minutes, so their lanes move with each reading of the queue.
    ...Array.from({ length: WAITS }, (_, i) => joins(90 - i * 0.68))];
  const waiting = () => runs.filter((run) => run.state === "waiting");
  /** Any task, or as often one that a running run is for, which also has a block in the bars. */
  const either = () => pick([pick(tasks), tasks.find((task) => task.id === runs.find((run) => run.state === "running")?.taskId) ?? pick(tasks)]);
  const change = (run, next) => { runs = runs.map((each) => each === run ? { ...each, ...next } : each); };
  const steps = {
    leaves: () => { const gone = pick(waiting()); runs = runs.filter((run) => run !== gone); },
    joins: () => { runs = [...runs, joins()]; },
    "one leaves and one joins": () => { steps.leaves(); steps.joins(); },
    "several leave": () => { runs = runs.filter((run) => run.state !== "waiting" || random() > 0.2); },
    starts: () => change(pick(waiting()), { state: "running", admitted: now }),
    ends: () => { const gone = runs.find((run) => run.state === "running"); runs = runs.filter((run) => run !== gone); },
    "is first but cannot start": () => change(pick(waiting()), { block: { at: now, free: { cpu: below(3), memoryBytes: below(4) * GB } } }),
    "asks again": () => change(pick(waiting()), { tries: 2 + below(5), firstAsked: now - 100 * 60_000 }),
    // A run saved by an older program has no id, so nothing tells whether it is the one drawn before.
    "loses its id": () => change(pick(waiting()), { id: undefined }),
    "is asked for anew under its id": () => change(pick(waiting()), { demand: ask(), taskId: pick(tasks).id }),
    "takes another priority": () => { const task = either(); tasks[tasks.indexOf(task)] = { ...task, priority: below(4) }; },
    "takes another name": () => { const task = either(); tasks[tasks.indexOf(task)] = { ...task, shortTitle: `Named ${named++}` }; },
    "takes another key": () => { const task = either(); tasks[tasks.indexOf(task)] = { ...task, key: `NEW-${named++}` }; },
    "a minute passes": () => { now = minute + 60_000; },
    "a project is focused, or none": () => { app.focusedProjectId = pick([null, ...PROJECTS.map((project) => project.id)]); },
    "another task is on screen, or none": () => { app.shownTaskId = pick([null, pick(tasks).id, pick(waiting()).taskId, pick(waiting()).taskId]); },
    "names are shown or hidden": () => { display = { ...display, showNames: !display.showNames }; },
    "runs are drawn compact or not": () => { display = { ...display, runDisplay: display.runDisplay === "compact" ? "meters" : "compact" }; },
    "rows are tasks or runs": () => { display = { ...display, oneRowPerTask: display.oneRowPerTask === false }; },
    "queue is read again": () => {},
  };
  return {
    steps, pick, below, waiting,
    /** Records that the first waiting run could not start and enables the wait line so readings move it. */
    stuck: () => {
      display = { ...display, showQueueWait: true };
      change(waiting()[0], { demand: { cpu: 18, memoryBytes: 20 * GB }, block: { at: now, free: null } });
    },
    /** Everything the page takes for the next reading of the queue, some seconds after the last one, or at its time when `still`. */
    next(still = false) {
      if (!still) now += 1000 * (1 + below(8));
      const ticks = now - minute >= 60_000;
      if (ticks) minute = now;
      return { line: { at: now, runs }, board: { tasks, projects: PROJECTS }, app, display, now, ticks };
    },
  };
}

const browser = await chromium.launch();
try {
  const errors = [];
  /** One surface in one view, drawn from a queue of its own. */
  async function open(view, surface, seed, paired = false) {
    const page = await browser.newPage({ viewport: { width: surface === "rail" ? 420 : 1000, height: 1000 }, locale: "en-US", timezoneId: "UTC", offline: true });
    page.on("pageerror", (error) => errors.push(`${view} ${surface}: ${error.message}`));
    // Both panels take the same place, since one beside the other would narrow both and change which labels fit.
    await page.setContent('<style>html { overflow-y: scroll; } article { position: absolute; } #list { width: 960px; }</style><main id="root"></main>');
    // The page's time stands still until a step moves it on. The host's minute clock ticks only when a step says so.
    await page.evaluate((at) => {
      const every = setInterval, ticks = [];
      let now = at;
      Date.now = () => now;
      window.setInterval = (tick, ms, ...rest) => ms === 60_000 ? ticks.push(tick) : every(tick, ms, ...rest);
      window.moveTo = (at, minute) => { now = at; if (minute) for (const tick of ticks) tick(); };
    }, start);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const its = world(seed);
    const settle = () => page.evaluate(async () => { for (let i = 0; i < 4; i++) await new Promise((done) => requestAnimationFrame(() => setTimeout(done))); });
    const send = (still) => page.evaluate(async ({ line, board, app, display, now, ticks }) => { moveTo(now, ticks); await lab.display(display); lab.board(board); lab.app(app); await lab.queue(line); }, its.next(still));
    await page.evaluate(([view, paired]) => { lab.view(view); if (paired) lab.pair(); }, [view, paired]);
    await send();
    await page.evaluate((surface) => lab.draw(surface), surface);
    await page.locator(WAITING).first().waitFor();
    await page.evaluate((mark) => { window.TASK = mark; }, TASK);
    await settle();
    /** Each waiting row as the page holds it, by its run's key; a row that stands for a task of several runs says so. */
    const rows = (name = surface) => page.evaluate((rows) => Object.fromEntries([...document.querySelectorAll(rows)].map((button) => {
      // The short list sets its attribute on the row after the drawing, so an equal row can hold it in another order.
      const copy = (button.closest(".hrq-tl-row") ?? button).cloneNode(true);
      for (const each of [copy, ...copy.querySelectorAll("*")]) {
        const held = [...each.attributes].map(({ name, value }) => [name, value]).sort(([a], [b]) => a < b ? -1 : 1);
        for (const name of each.getAttributeNames()) each.removeAttribute(name);
        for (const [name, value] of held) each.setAttribute(name, value);
      }
      return [(button.matches(".hrq-task-head:has(.hrq-runs-toggle) > button") ? TASK : "") + button.dataset.blockKey, copy.outerHTML];
    })), `[data-name=${name}] ${WAITING}`);
    const openTasks = async (name = surface) => {
      await page.evaluate((name) => { for (const button of document.querySelectorAll(`[data-name=${name}] .hrq-runs-toggle[aria-expanded=false]`)) button.click(); }, name);
      await settle();
    };
    /** Everything a surface shows, bars and running rows too, without the ids React numbers by drawing. */
    const whole = (name) => page.evaluate((name) => {
      const copy = document.querySelector(`[data-name=${name}] > section`).cloneNode(true);
      for (const style of copy.querySelectorAll("style")) style.remove();
      // The bars' fit sets some attributes after the drawing, so an equal block can hold them in another order, or an emptied style.
      for (const each of copy.querySelectorAll("*")) {
        const held = [...each.attributes].filter(({ name, value }) => name !== "style" || value).map(({ name, value }) => [name, value]).sort(([a], [b]) => a < b ? -1 : 1);
        for (const name of each.getAttributeNames()) each.removeAttribute(name);
        for (const [name, value] of held) each.setAttribute(name, value);
      }
      return copy.innerHTML.replace(/[«:_]r_?[0-9a-z]+[»:_]/g, "id").replace(/></g, ">\n<").split("\n");
    }, name);
    /** The runs whose rows the panel built while `act` ran. */
    const built = async (act) => { await page.evaluate(() => { window.built.length = 0; }); await act(); await settle(); return page.evaluate(() => [...window.built]); };
    return { page, its, settle, send, rows, openTasks, whole, built };
  }

  const counted = async (view, surface, seed) => {
    const name = `${view} on the ${surface}`;
    const { page, its, settle, send, rows, built } = await open(view, surface, seed);
    const keys = Object.keys(await rows()).map(runKey);
    const at = async (key) => {
      await page.evaluate(([surface, key]) => [...document.querySelectorAll(`#${surface} [data-block-key]`)].find((row) => row.dataset.blockKey === key).dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" })), [surface, key]);
    };
    let most = 0;
    await at(keys[4]);
    await settle();
    const middle = Math.floor(keys.length / 2);
    for (const key of [keys[5], keys[middle], keys[middle + 1]]) {
      const made = await built(() => at(key));
      assert.ok(made.includes(key), `${name}: the row under the pointer is built again to light it`);
      most = Math.max(most, made.length);
    }
    assert.ok(most <= 3, `${name}: the pointer changing row builds ${most} rows, not at most 3`);

    let changedRows = 0;
    for (const step of ["one leaves and one joins", "leaves", "joins"]) {
      const before = await rows();
      const counts = () => page.locator(`[data-name=${surface}] .hrq-runs-toggle`).allInnerTexts();
      const counted = await counts();
      its.steps[step]();
      const made = new Set(await built(() => send()));
      const after = await rows();
      const changed = Object.keys(after).filter((key) => after[key] !== before[key]);
      assert.ok(changed.length > 0 || String(await counts()) !== String(counted) || step === "leaves", `${name}: a run that ${step} changes a row or a task's count`);
      assert.deepEqual([...made].filter((key) => !changed.map(runKey).includes(key)), [], `${name}: ${step} builds only rows that show something else`);
      changedRows += changed.length;
    }

    // An opened task's runs are rows too, under the same bounds.
    const runs = page.locator(`[data-name=${surface}] .hrq-runs-toggle`);
    if (await runs.count()) {
      const sizes = (await runs.allInnerTexts()).map((text) => parseInt(text, 10));
      // Clicked without the mouse: a pointer left resting on the list would hover another row when a reading moves the page.
      await runs.nth(sizes.indexOf(Math.max(...sizes))).dispatchEvent("click");
      await settle();
      const queued = await page.evaluate((surface) => [...document.querySelectorAll(`#${surface} .hrq-wait-sub, #${surface} .hrq-zen-sub`)].map((row) => row.dataset.blockKey), surface);
      assert.ok(queued.length > 3, `${name}: a task opens to its ${queued.length} runs, too few to tell one row from all`);
      await at(queued[0]);
      await settle();
      const made = await built(() => at(queued[1]));
      assert.ok(made.includes(queued[1]) && made.length <= 3, `${name}: the pointer changing between a task's runs builds ${made.length} rows`);
    }

    // The readings below move the free room the line under Waiting states, so it is drawn for them.
    its.stuck();
    await send();
    const lacking = page.locator(`[data-name=${surface}] .hrq-queue-wait`);
    await lacking.waitFor();

    // One reading moves the computer's numbers and, on the next read of them, the running runs' own.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    const layouts = async () => (await cdp.send("Performance.getMetrics")).metrics.find((metric) => metric.name === "LayoutCount").value;
    const totals = () => page.evaluate((surface) => document.querySelector(`#${surface} .hrq-total-value`)?.textContent, surface);
    await eased(page.locator(`#${surface}`));
    const READS = 5;
    let laid = 0;
    const said = new Set([await lacking.innerText()]);
    for (let i = 0; i < READS; i++) {
      const [before, count] = [await totals(), await layouts()];
      const made = await built(() => page.evaluate(() => lab.read()));
      await eased(page.locator(`#${surface}`));
      laid += await layouts() - count;
      if (before !== undefined) assert.notEqual(await totals(), before, `${name}: the reading is drawn`);
      assert.deepEqual(made, [], `${name}: a reading builds no waiting row`);
      said.add(await lacking.innerText());
    }
    assert.ok(said.size > 1, `${name}: the readings change the line under Waiting: ${[...said]}`);
    assert.ok(laid / READS <= 3, `${name}: a reading lays the page out ${laid / READS} times, not at most 3`);
    await page.close();
    return `${name}: ${most} rows for the pointer, ${changedRows} changed rows for three queue changes, ${laid / READS} layouts a reading`;
  };

  const generated = async (view, surface, seed, paired) => {
    const { page, its, settle, send, rows, openTasks, whole } = await open(view, surface, seed, paired);
    const place = `${view} on the ${surface}${paired ? ", paired computer" : ""}`;
    const names = Object.keys(its.steps);
    let reused = 0;
    for (let step = 0; step < STEPS; step++) {
      // Each kind of change comes once by itself, where nothing else can hide a row left as it was, then any one to three together.
      const doing = step < names.length ? [names[step]] : Array.from({ length: 1 + its.below(3) }, () => its.pick(names));
      const label = `${place}, seed ${seed}, step ${step}: ${doing.join(", ")}`;
      const lit = its.below(3) === 0 ? its.pick(Object.keys(await rows())) : undefined;
      const point = (type) => page.evaluate(([surface, key, type]) => [...document.querySelectorAll(`#${surface} [data-block-key]`)].find((row) => row.dataset.blockKey === key)
        ?.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse", relatedTarget: document.body })), [surface, lit && runKey(lit), type]);
      if (lit) await point("pointerover");
      const old = await rows();
      const quiet = !paired && doing.every((each) => QUIET.has(each));
      if (quiet) { await page.evaluate(() => lab.hold()); await settle(); }
      for (const each of doing) if (its.waiting().length > 60 || !/leave/.test(each)) its.steps[each]();
      if (!quiet && its.below(5) === 0) await page.evaluate(() => lab.read());
      // A reading of what runs use is dropped once it is a few seconds old, so while none comes the time stands still.
      await send(quiet);
      await settle();
      if (lit) { await point("pointerout"); await settle(); }
      // Every task is opened, on both panels, so that each waiting run is on the page to be compared.
      await openTasks();

      const all = await whole(surface);
      if (quiet) await page.evaluate(() => lab.release());

      // The same queue drawn from nothing has no earlier row to reuse, so it says what each row must show.
      await page.evaluate((surface) => lab.draw(surface, "fresh"), surface);
      await page.locator(`[data-name=fresh] ${WAITING}`).first().waitFor();
      await settle();
      await openTasks("fresh");
      const [live, fresh] = [await rows(), await rows("fresh")];
      const allFresh = await whole("fresh");
      await page.evaluate(() => lab.close("fresh"));
      const stale = Object.keys(fresh).find((key) => live[key] !== fresh[key]);
      assert.equal(live[stale], fresh[stale], `${label}: the row of ${stale} shows the newest data`);
      assert.deepEqual(Object.keys(live), Object.keys(fresh), `${label}: in the same order`);
      const other = all.findIndex((part, i) => part !== allFresh[i]);
      assert.equal(all[other], allFresh[other], `${label}: the bars, the running rows and the rest show the newest data`);
      assert.equal(all.length, allFresh.length, `${label}: nothing more or less is drawn`);
      const wanted = its.waiting();
      assert.equal(Object.keys(live).filter((key) => !key.startsWith(TASK)).length, wanted.length, `${label}: one row for each waiting run`);
      assert.deepEqual(Object.keys(live).filter((key) => key.startsWith("run:")).sort(), wanted.filter((run) => run.id).map((run) => `run:${run.id}`).sort(), `${label}: no waiting run is missing`);
      reused += Object.keys(live).filter((key) => live[key] === old[key]).length;

      // Each row is laid out alone, so its number columns must still stand under the others' and hold their words.
      const columns = await page.evaluate((surface) => {
        const root = document.getElementById(surface);
        const edges = (selector, cells) => [...root.querySelectorAll(selector)].filter((row) => row.getClientRects().length).map((row) => cells(row).map((cell) => Math.round(cell.getBoundingClientRect().right * 10) / 10).join(" "));
        return {
          // The heading, the rows and the total all end with the CPU and RAM columns, the total without the wait's.
          room: [...new Set([...edges(".hrq-wait-head, .hrq-wait-row", (row) => [...row.children].filter((cell) => !cell.matches(".hrq-wait-runs")).slice(1, 3)), ...edges(".hrq-wait-total", (row) => [...row.children].slice(1))])],
          lanes: [...new Set(edges(".hrq-tl-row", (row) => [row.children[0]]))],
          cut: [...root.querySelectorAll(".hrq-wait-row > span:not(.hrq-wait-task), .hrq-tl-lab .hrq-key")].filter((cell) => cell.scrollWidth > cell.clientWidth + 1 && getComputedStyle(cell).display !== "inline").map((cell) => cell.textContent),
        };
      }, surface);
      assert.ok(columns.room.length <= 1, `${label}: the waiting rows' columns line up: ${columns.room}`);
      assert.ok(columns.lanes.length <= 1, `${label}: the lanes line up: ${columns.lanes}`);
      assert.deepEqual(columns.cut, [], `${label}: every number and key fits its column`);
    }
    assert.ok(reused > 0, `${place}: rows that did not change are there to be reused`);
    await page.close();
    return `${place}: ${STEPS} generated queues, ${reused} unchanged rows, all as a panel drawn from nothing shows them`;
  };

  const places = VIEWS.flatMap((view) => SURFACES.map((surface) => [view, surface]));
  // One at a time: the count of layouts is the renderer's, and pages here share one.
  for (const [i, [view, surface]] of places.entries()) console.log(await counted(view, surface, SEED + i));
  for (const paired of [false, true]) {
    for (const line of await Promise.all(places.map(([view, surface], i) => generated(view, surface, SEED + (paired ? 200 : 100) + i, paired)))) console.log(line);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
