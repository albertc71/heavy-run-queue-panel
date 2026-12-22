import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { FINISHED_KEY, packFinished } from "../../line.ts";
import { SIGNAL_KEY } from "../../paired.ts";
// Ends every program started here, however this script itself ends.
import "../clean-up.mjs";

// Reported: the bars sometimes read "not asked for" with no other-apps block. The panel's background process had been
// stopped, and the panel went on drawing the last queue it saved. Asked for: while it is stopped, hide the old runs on the
// rail, in the full list and in the folded header, say when the queue was last read and what to press, and keep the CPU
// and RAM totals; during a short gap while it works, say "no reading".
// Runs server.ts as its own process over a data folder with real processes in it, and kills it. The window around the
// panel, its orange dot and its Retry are Infinitary's and are not drawn. Linux only, as run readings are.
// Usage: node stopped.mjs [new-pictures-dir]; BASELINE=<copy of the panel from before> only takes the same pictures of it.
const pictures = process.argv[2] && resolve(process.argv[2]);
if (pictures) await mkdir(pictures);
const baseline = !!process.env.BASELINE;
const panelRoot = baseline ? resolve(process.env.BASELINE) : join(import.meta.dirname, "..", "..");
const GB = 2 ** 30;
const MIN = 60_000;

const bundle = await build({
  absWorkingDir: import.meta.dirname,
  stdin: { sourcefile: "stopped.jsx", resolveDir: import.meta.dirname, loader: "jsx", contents: `
    import { createRoot } from "react-dom/client";
    import Panel from ${JSON.stringify(join(panelRoot, "panel.tsx"))};
    import LineCard from ${JSON.stringify(join(panelRoot, "cards/line.tsx"))};
    import frame from "./frame.css";
    import inter from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2";
    import mono from "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2";

    const tasks = [["APP-7", "Desktop build", 1], ["DOC-2", "Guide preview", 2], ["QA-12", "Browser tests", 1]]
      .map(([key, shortTitle, priority]) => ({ id: key, key, projectId: key.split("-")[0], title: shortTitle, shortTitle, priority, status: "active" }));
    const listeners = new Set();
    window.storeChanged = (key) => { for (const notify of listeners) notify(key); };
    const store = {
      get: async (key) => (await window.hostStore("get", key)) ?? undefined,
      set: (key, value) => window.hostStore("set", key, value),
      delete: (key) => window.hostStore("delete", key),
      subscribe(notify) { listeners.add(notify); return () => listeners.delete(notify); },
    };
    const invoke = async (action, input) => {
      const reply = await window.hostInvoke(action, input);
      if (!reply.ok) throw new Error(reply.error);
      return reply.result;
    };
    const watchers = new Set();
    let idle = 0.7;
    let paired = [];
    const reading = (logicalCpus, idleFraction, totalGb, usedGb) => ({ status: "fresh", ageMs: 400, memoryUsedBytes: usedGb * ${GB},
      observation: { cpu: { logicalCpus, idleFraction }, memory: { totalBytes: totalGb * ${GB} } } });
    const computer = () => ({ computers: [{ computerId: null, label: "Workstation", reading: reading(20, idle, 31, 14.2) }, ...paired] });
    window.pair = (on) => {
      paired = on ? [{ computerId: "laptop", label: "Laptop", reading: reading(8, 0.75, 16, 9.2) }] : [];
      for (const receive of watchers) receive(computer());
    };
    window.setIdle = (next) => { idle = next; for (const receive of watchers) receive(computer()); };
    const reads = {
      subscribe(name, args, receive) {
        if (name === "computers.resources") { watchers.add(args); args(computer()); return () => watchers.delete(args); }
        if (name === "tasks.board") (receive ?? args)({ tasks, projects: [] });
        return () => {};
      },
    };
    window.summaries = [];
    window.shows = [];
    const railOf = (collapsed) => ({ collapsed, show: (...said) => window.shows.push(said), summarize: (parts) => window.summaries.push(parts) });
    const open = railOf(false);
    const folded = railOf(true);
    const props = { store, reads, invoke, point: {}, asks: { subscribe: () => () => {} }, cards: { emit: () => {} } };
    const only = window.surface;
    (async () => {
      document.fonts.add(await new FontFace("Inter", \`url(\${inter})\`, { weight: "100 900" }).load());
      document.fonts.add(await new FontFace("JetBrains Mono", \`url(\${mono})\`).load());
      createRoot(document.getElementById("root")).render(<>
        <style>{frame}</style>
        {only === "list"
          ? <article id="list"><header>Heavy-run queue · this computer</header><section><LineCard {...props} /></section></article>
          : <aside id="rail"><header>Heavy-run queue</header><section><Panel {...props} rail={only === "folded" ? folded : open} /></section></aside>}
      </>);
    })();
  ` },
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: { ".css": "text", ".woff2": "dataurl" },
  nodePaths: [join(import.meta.dirname, "node_modules")],
  alias: { "@infinitary/ui": join(import.meta.dirname, "ui.jsx"), react: join(import.meta.dirname, "node_modules/react") },
  define: { "process.env.NODE_ENV": '"production"' },
});

const data = await mkdtemp(join(tmpdir(), "queue-stopped-"));
await mkdir(join(data, "load"));
const saved = new Map([["pace", { seconds: 1 }]]);
const pages = new Set();
const store = (op, key, value) => {
  if (op === "get") return saved.get(key);
  if (op === "set") saved.set(key, value);
  else saved.delete(key);
  for (const page of pages) void page.evaluate((changed) => window.storeChanged?.(changed), key).catch(() => {});
};

// The app's side of the background process: calls reach it while it runs and are refused once it has ended.
const REFUSED = "Its background work ended on its own, so the app stopped it; Retry it from its panel once it is fixed.";
let server;
async function start() {
  const child = fork(join(import.meta.dirname, "queue-server.mjs"), {
    // A receiver installed on the computer this runs on would change the setup line.
    env: { ...process.env, INFINITARY_DATA: data, XDG_CONFIG_HOME: data, XDG_RUNTIME_DIR: data },
  });
  const waiting = new Map();
  const ready = Promise.withResolvers();
  let calls = 0;
  child.on("message", (message) => {
    if (message.type === "store") child.send({ type: "stored", ask: message.ask, value: store(message.op, message.key, message.value) });
    else if (message.type === "ready") ready.resolve();
    else {
      waiting.get(message.call)(message.error ? { ok: false, error: message.error } : { ok: true, result: message.result });
      waiting.delete(message.call);
    }
  });
  const gone = new Promise((done) => child.on("exit", () => {
    server = undefined;
    ready.reject(new Error("the server process ended before it was ready"));
    for (const answer of waiting.values()) answer({ ok: false, error: REFUSED });
    done();
  }));
  await ready.promise;
  server = {
    invoke: (action, input) => new Promise((answer) => {
      waiting.set(++calls, answer);
      child.send({ type: "invoke", call: calls, action, input });
    }),
    kill: () => { child.kill("SIGKILL"); return gone; },
  };
}
const invoke = (action, input) => server ? server.invoke(action, input) : { ok: false, error: REFUSED };

const programs = [];
async function program() {
  const child = spawn("sleep", ["600"], { detached: true, stdio: "ignore" });
  programs.push(child);
  await new Promise((done, fail) => child.once("spawn", done).once("error", fail));
  const stat = await readFile(`/proc/${child.pid}/stat`, "utf8");
  // Field 22 of the whole record is the 20th after the program's name.
  return { pid: child.pid, started: `linux:${stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]}` };
}
const holds = (runs) => writeFile(join(data, "load", "holds.json"), JSON.stringify(runs));

// The pages run in a zone where it is about midday, so moving their clocks on never reaches another day, which the panel
// would name beside the time. Etc/GMT names count hours west, so Etc/GMT-5 is five hours ahead.
const ahead = 12 - new Date().getUTCHours();
const ZONE = ahead === 0 ? "Etc/GMT" : `Etc/GMT${ahead > 0 ? "-" : "+"}${Math.abs(ahead)}`;
const browser = await chromium.launch();
const errors = [];
async function open(surface) {
  const page = await browser.newPage({ viewport: { width: surface === "list" ? 900 : 460, height: 760 }, deviceScaleFactor: 2, locale: "en-US", timezoneId: ZONE, offline: true });
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeFunction("hostStore", store);
  await page.exposeFunction("hostInvoke", invoke);
  // Runs at the real pace from the real time, and can be moved on past the two minutes.
  await page.clock.install();
  await page.addInitScript((name) => { window.surface = name; }, surface);
  await page.goto("about:blank");
  await page.setContent('<main id="root"></main>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  pages.add(page);
  return page;
}
const close = async (page) => { pages.delete(page); await page.close(); };
const picture = async (page, name) => {
  if (pictures) await page.locator("#rail, #list").screenshot({ path: join(pictures, `${name}.png`) });
};
const words = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
const lastRead = () => new Date(saved.get("line:2").at)
  .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: ZONE }).replace(/\s+/g, " ");
// Picks a paired computer in the panel's own picker, whose queue the panel cannot read.
async function pickLaptop(page) {
  await page.evaluate(() => window.pair(true));
  await page.locator(".hrq-comp-trig").click();
  await page.locator(".hrq-comp-opt", { hasText: "Laptop" }).click();
  await page.locator(".hrq-comp-notice").waitFor();
}
const drawnRuns = (page) => page.getByText(/APP-7|DOC-2|QA-12/).count();

try {
  const joined = Date.now() - 12 * MIN;
  const running = (id, taskId, at, cpu, gb, { pid, started }) =>
    ({ id, taskId, pid, started, state: "running", joined: at, admitted: at + MIN, demand: { cpu, memoryBytes: gb * GB } });
  const queue = [
    running("r1", "APP-7", joined, 6, 6, await program()),
    running("r2", "DOC-2", joined + 4 * MIN, 4, 4, await program()),
    { id: "w1", taskId: "QA-12", state: "waiting", joined: joined + 9 * MIN, demand: { cpu: 3, memoryBytes: 4 * GB } },
  ];
  await holds(queue);
  await start();
  saved.set("view", { view: "room", where: "both" });

  // A run's processors need two readings, so a panel that opens has none for about a second.
  const rail = await open("rail");
  const lane = rail.locator(".hrq-lane").first();
  await lane.locator(".hrq-seg.rest").waitFor();
  await picture(rail, "gap-rail");
  if (!baseline) {
    assert.equal(await words(lane.locator(".hrq-seg.rest")), "no reading");
    assert.equal(await words(lane.locator(".hrq-lane-s")), "10 of 20", "the asks keep their size and heading");
    assert.equal(await lane.locator(".hrq-seg.other").count(), 0, "other apps are not guessed from a missing reading");
  }
  await lane.locator(".hrq-seg.other").waitFor();
  await picture(rail, "working-rail");
  if (!baseline) assert.equal(await rail.getByText("no reading").count(), 0, "both bars have their readings");

  const list = await open("list");
  await list.locator(".hrq-seg.other").first().waitFor();
  const folded = await open("folded");
  const counts = () => folded.evaluate(() => window.summaries.at(-1));
  await folded.waitForFunction(() => window.summaries.at(-1)?.length === 2);
  assert.deepEqual(await counts(), [{ text: "2 run" }, { text: "1 wait" }]);

  // A working process behind an old saved queue is a computer that slept or a long check interval, never a stop.
  const slept = await open("rail");
  await slept.locator(".hrq-seg.run").first().waitFor();
  await slept.clock.fastForward(5 * MIN);
  await slept.getByText(/^Last read at/).waitFor();
  await slept.waitForTimeout(400);
  assert.ok(await drawnRuns(slept) > 0, "a process that answers keeps its runs");
  assert.equal(await slept.getByText(/^Stopped/).count(), 0);
  await close(slept);

  const setup = await open("rail");
  if (!baseline) {
    await pickLaptop(setup);
    await setup.locator(".hrq-command").waitFor();
  }

  await server.kill();
  await rail.waitForTimeout(500);
  assert.ok(await drawnRuns(rail) > 0, "a refusal alone, before two minutes, hides nothing");
  for (const page of [rail, list, folded, setup]) await page.clock.fastForward(4 * MIN);
  if (baseline) {
    await rail.waitForTimeout(500);
    await picture(rail, "stopped-rail");
    await picture(list, "stopped-list");
    for (const [name, page] of [["rail", rail], ["list", list]]) {
      await pickLaptop(page);
      await picture(page, `stopped-paired-${name}`);
    }
    console.log("Baseline pictures taken; folded header:", JSON.stringify(await counts()));
  } else {
    const notice = `Stopped. Queue last read at ${lastRead()} Press the orange dot beside Heavy-run queue, then Retry.`;
    for (const [name, page] of [["rail", rail], ["list", list]]) {
      await page.locator(".hrq-stopped").waitFor();
      assert.equal(await words(page.locator(".hrq-stopped")), notice, name);
      assert.equal(await drawnRuns(page), 0, `${name}: no old run is drawn`);
      assert.equal(await page.locator(".hrq-lane, .hrq-note").count(), 0, `${name}: no bar or second last-read line`);
      const totals = page.getByRole("region", { name: "This computer resource total" });
      assert.equal(await words(totals), "CPU 6.0 / 20.0 RAM 14.2 / 31.0 GB", `${name}: totals stay`);
      await picture(page, `stopped-${name}`);
      await page.evaluate(() => window.setIdle(0.5));
      await totals.getByText("10.0 / 20.0").waitFor();
    }
    await folded.waitForFunction(() => window.summaries.at(-1)?.[0].text === "Stopped");
    assert.deepEqual((await counts()).map((part) => ({ ...part, text: part.text.replace(/\s+/g, " ") })),
      [{ text: "Stopped", strong: true }, { text: `last read ${lastRead()}`, onRest: true }]);

    // Found in review: with a paired computer picked, the stopped queue's counts left and nothing said why. The same
    // process reads the queues other computers send, so a setup line or "no queue yet" would name a cause nobody knows.
    const pairedNotice = `${notice.replace("Stopped.", "Stopped on Workstation.")} Show Workstation’s queue`;
    await setup.locator(".hrq-stopped").waitFor();
    assert.equal(await words(setup.locator(".hrq-comp-notice")), pairedNotice, "the setup line leaves");
    await close(setup);
    saved.set(SIGNAL_KEY, { v: 1, revision: 1, computers: [["laptop", "live", 1, 0]] });
    for (const [name, page] of [["rail", rail], ["list", list]]) {
      await pickLaptop(page);
      const said = page.locator(".hrq-comp-notice");
      await picture(page, `stopped-paired-${name}`);
      assert.equal(await words(said), pairedNotice, `${name}: the paired view says home's queue stopped, and no more`);
      assert.equal(await said.getByText(/running|waiting/).count(), 0, `${name}: no old count beside it`);
      assert.equal(await words(page.locator(".hrq-total-bars")), "CPU 2.0 / 8.0 RAM 9.2 / 16.0 GB", `${name}: the paired computer's totals stay`);
      await page.locator(".hrq-comp-trig").click();
      assert.deepEqual(await page.locator(".hrq-comp-item-queue").allInnerTexts(), ["stopped", "queue unavailable"], `${name}: the menu counts nothing`);
      await page.evaluate(() => window.pair(false));
      await said.waitFor({ state: "detached" });
      await page.locator(".hrq-stopped").waitFor();
    }
    saved.delete(SIGNAL_KEY);
    await pickLaptop(folded);
    await folded.waitForTimeout(300);
    assert.equal((await counts())[0].text, "Stopped", "the folded header says so for a paired computer too");
    await folded.evaluate(() => window.pair(false));

    // Running only sums the runs shown, and none are; its zeros would read as an idle computer.
    const display = { totalScope: "running", showFinished: true };
    saved.set("display.rail", display);
    saved.set("display.list", display);
    const left = Date.now() - 5 * MIN;
    saved.set(FINISHED_KEY, packFinished({ from: left - 90 * MIN, window: 60 * MIN, runs: [
      { id: "f1", taskId: "APP-7", demand: { cpu: 2, memoryBytes: 2 * GB }, joined: left - 3 * MIN, admitted: left - 2 * MIN, stopped: left, left },
    ] }).value);
    for (const page of [rail, list]) {
      await page.evaluate(() => { window.storeChanged("display.rail"); window.storeChanged("display.list"); });
      await page.waitForTimeout(300);
      assert.equal(await words(page.locator(".hrq-total-bars")), "CPU 10.0 / 20.0 RAM 14.2 / 31.0 GB", "the computer's totals, not zeros");
      assert.equal(await drawnRuns(page), 0, "finished runs are not drawn beside a stopped queue");
    }
    saved.delete("display.rail");
    saved.delete("display.list");
    for (const page of [rail, list]) await page.evaluate(() => { window.storeChanged("display.rail"); window.storeChanged("display.list"); });

    // The saved queue was empty when the process stopped: without the notice the rail would hide with nothing said.
    const full = saved.get("line:2");
    saved.set("line:2", { at: Date.now() - 10 * MIN, runs: [] });
    const empty = await open("rail");
    await empty.locator(".hrq-stopped").waitFor();
    await empty.waitForFunction(() => window.shows.at(-1)?.[0] === true);
    await close(empty);
    saved.set("line:2", full);

    // Retry starts the process again. The page clocks are four minutes ahead, so move the reading to their time.
    await start();
    for (const [name, page] of [["rail", rail], ["list", list]]) {
      const reading = saved.get("line:2");
      saved.set("line:2", { ...reading, at: await page.evaluate(() => Date.now()) });
      await page.evaluate(() => window.storeChanged("line:2"));
      await page.locator(".hrq-stopped").waitFor({ state: "detached" });
      await page.locator(".hrq-seg.run").first().waitFor();
      assert.ok(await drawnRuns(page) > 0, `${name}: the queue is back without reopening`);
    }
    await folded.evaluate(() => window.storeChanged("line:2"));
    await folded.waitForFunction(() => window.summaries.at(-1)?.[0].text === "2 run");
    console.log("Stopped state: rail, full list and folded header hide the old runs, keep live totals, and recover; short gaps read \"no reading\".");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server?.kill();
  for (const child of programs) child.kill();
  await rm(data, { recursive: true, force: true });
}
