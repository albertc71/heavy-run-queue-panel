import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { save } from "../../helper/receive-queue.mjs";
import { FINISHED_KEY, packFinished } from "../../line.ts";
import { SIGNAL_KEY } from "../../paired.ts";
import { createPairedServer } from "../../paired.server.ts";
import { receiverPaths } from "../../receiver.server.ts";
import { DISPLAY_KEYS, PACE_KEY } from "../../words.ts";
import { SEND_TO } from "../paired-fixtures.mjs";
import { waitingList } from "./waiting-list.mjs";

// Asked for: choosing another computer shows that computer's own heavy runs, or one short line saying why its queue is
// not there with the exact command for the next step; its CPU and RAM stay; nothing new shows at home or with one
// computer. The panel's own server answers here from a home folder on disk, so every answer drawn is a real one.
const outputDir = process.argv[2];
if (outputDir) await mkdir(outputDir, { recursive: true });

const GB = 2 ** 30;
const MIN = 60_000;
const start = Date.parse("2025-01-01T17:15:00Z");
let now = start;

const folder = await mkdtemp(join(tmpdir(), "queue-journey-"));
const place = { platform: "linux", home: folder, env: { XDG_RUNTIME_DIR: join(folder, "run") }, uid: 1000, root: join(folder, "system") };
const paths = receiverPaths(place);
const write = async (path, text) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
};
/** What the installer leaves on the home: its settings, its process and the folder for queues. */
const installReceiver = async (computers) => {
  await mkdir(paths.queues, { recursive: true });
  await write(paths.pid, "4242\n");
  await write(join(place.root, "proc/4242/comm"), "sshd\n");
  await write(paths.state, JSON.stringify({ v: 1, port: 28722, queues: paths.queues, pid: paths.pid, computers, sendTo: SEND_TO }));
};
/** One queue as a computer's sender delivers it, read on that computer's own clock. */
const deliver = (id, runs, { behind = 0, ...over } = {}) => {
  const at = now - behind;
  const shifted = runs.map((run) => ({ ...run, joined: run.joined - behind, ...(run.admitted ? { admitted: run.admitted - behind } : {}) }));
  return save(paths.queues, id, { v: 1, seq: at, sampledAt: at, state: "ok", verified: true, runs: shifted, ...over }, () => now);
};
const run = (id, taskId, state, minutes, cpu, gb) => ({
  id, taskId, state, demand: { cpu, memoryBytes: gb * GB }, joined: now - minutes * MIN, ...(state === "running" ? { admitted: now - (minutes - 1) * MIN } : {}),
});

const bundle = await build({
  absWorkingDir: import.meta.dirname,
  stdin: {
    sourcefile: "paired-journey.jsx",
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
      import { VIEW_KEY } from "../../words.ts";
      import manifest from "../../manifest.json";
      import frame from "./frame.css";

      const GB = 2 ** 30;
      const ago = (minutes) => Date.now() - minutes * 60_000;
      const demand = (cpu, gb) => ({ cpu, memoryBytes: gb * GB });
      const task = (id, shortTitle, priority = 2) => ({ id, key: id, projectId: "project-" + id.split("-")[0], title: shortTitle, shortTitle, priority, status: "active" });
      const tasks = [
        task("APP-7", "Desktop build"), task("QA-12", "Browser tests"),
        task("IOS-31", "iPhone build"), task("IOS-34", "Screen snapshots"), task("MAC-9", "Notarize the app"),
        task("SRV-5", "Load test", 1), task("WIN-2", "Installer build"), task("DOC-2", "Guide preview"),
      ];
      const homeLine = () => ({
        at: Date.now(),
        runs: [
          { id: "h1", taskId: "APP-7", state: "running", joined: ago(19), admitted: ago(17), demand: demand(4, 6) },
          { id: "h2", taskId: "QA-12", state: "waiting", joined: ago(13), demand: demand(3, 4) },
        ],
      });

      const saved = new Map([[LINE_KEY, homeLine()]]);
      const listeners = new Set();
      window.panelWrites = [];
      const put = (key, value) => {
        if (value === undefined) saved.delete(key); else saved.set(key, value);
        for (const fn of listeners) fn(key);
      };
      const store = {
        get: async (key) => saved.get(key),
        set: async (key, value) => { window.panelWrites.push(key); put(key, value); },
        delete: async (key) => { window.panelWrites.push(key); put(key, undefined); },
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      };

      const fresh = (cpu, usedCpu, totalGb, usedGb, memoryPressure) => ({
        status: "fresh", ageMs: 300, memoryUsedBytes: Math.round(usedGb * GB),
        observation: {
          status: "sampled", epoch: "e1", sequence: 1, sampleMs: 1000, cpu: { logicalCpus: cpu, idleFraction: 1 - usedCpu / cpu },
          memory: { totalBytes: totalGb * GB, ...(memoryPressure ? { memoryPressure } : {}) },
        },
      });
      const FLEET = [
        { computerId: null, label: "Workstation", reading: fresh(20, 4, 31, 22.9) },
        { computerId: "mac-air", label: "MacBook Air", reading: fresh(8, 2.4, 16, 9.2, "normal") },
        { computerId: "mac-studio", label: "mac-studio", reading: fresh(24, 14.2, 64, 54.8, "normal") },
        { computerId: "linux-build-01", label: "linux-build-01", reading: fresh(16, 15.4, 32, 24.6) },
        { computerId: "win-gpu-rig", label: "win-gpu-rig", reading: { status: "unknown", reason: "out-of-reach" } },
        { computerId: "mac-mini-ci", label: "mac-mini-ci", reading: fresh(10, 1.2, 16, 6.4, "normal") },
        { computerId: "dev-primary", label: "engineering-linux-workstation-primary-01", reading: fresh(16, 6.8, 64, 18.2) },
        { computerId: "mbp-m4-max", label: "mbp-m4-max", reading: fresh(16, 11.5, 48, 40.1, "normal") },
        { computerId: "ubuntu-arm-02", label: "ubuntu-arm-02", reading: fresh(8, 0.6, 16, 3.1) },
        { computerId: "win-test-vm", label: "win-test-vm", reading: fresh(4, 0.4, 8, 3.2) },
      ];
      let resources = { computers: FLEET.slice(0, 1) };
      const resourceListeners = new Set();
      const reads = {
        subscribe(name, args, receive) {
          if (typeof args === "function") receive = args;
          if (name === "computers.resources") {
            resourceListeners.add(receive);
            receive(resources);
            return () => resourceListeners.delete(receive);
          }
          if (name === "tasks.board") {
            receive({ tasks, projects: [...new Set(tasks.map((item) => item.projectId))].map((id) => ({ id, key: id.replace("project-", ""), name: id })) });
          }
          return () => {};
        },
      };

      window.pairedAsks = [];
      const invoke = async (name, input) => {
        if (name === "read") return saved.get(LINE_KEY);
        if (name === "supported") return false;
        if (name === "usage") return { at: Date.now(), supported: false, runs: {}, history: {} };
        if (name === "readPaired") { window.pairedAsks.push(input.computerId); return window.askServer(input); }
        throw new Error("unexpected invoke: " + name);
      };

      window.openedTasks = [];
      window.summaries = {};
      window.railShown = {};
      window.emitted = [];
      const point = { openTask: async (id) => { window.openedTasks.push(id); return true; }, draft: async () => true };
      const asks = { subscribe: () => () => {}, onFocus: () => () => {} };
      const view = { openTaskIds: [], shownTaskId: null, litTaskId: null, focusedProjectId: null };
      const down = <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M6 9l6 6 6-6" /></svg>;
      const kept = {};

      let patch;
      function App() {
        const [state, setState] = useState({ width: 300, second: false, collapsed: false, card: 1 });
        patch = setState;
        const cards = {
          emit: async (payload) => { window.emitted.push(payload); setState((was) => ({ ...was, title: payload.title, card: was.card + 1 })); return "line"; },
          close: async () => {}, open: async () => [],
        };
        const base = { store, reads, invoke, point, asks, view, cards };
        const rail = (name) => (
          <aside id={name} style={{ width: state.width }}>
            <header>{manifest.title}{down}</header>
            <section hidden={state.collapsed}><Panel {...base} rail={{
              collapsed: state.collapsed, kept: kept[name] ?? null, keep: async (value) => { kept[name] = value; },
              show: (on) => { window.railShown[name] = on; }, summarize: (parts) => { window.summaries[name] = parts; }, refuse: () => {},
            }} /></section>
          </aside>
        );
        return <>
          <style>{frame}</style>
          {rail("rail")}
          {state.second && rail("rail2")}
          <article id="list" style={{ width: 800 }}>
            <header><span id="title">{state.title ?? manifest.cards.line.title}</span><span>×</span></header>
            <section><LineCard {...base} card={{ id: "line", data: null, revision: state.card, kept: kept.card ?? null, keep: async (value) => { kept.card = value; } }} /></section>
          </article>
        </>;
      }

      window.lab = {
        put,
        fleet(count) { resources = { computers: FLEET.slice(0, count) }; for (const fn of resourceListeners) fn(resources); },
        homeRuns(change) { put(LINE_KEY, { ...homeLine(), ...change }); },
        view(mode) { put(VIEW_KEY, { view: mode, where: "both" }); },
        patch(change) { patch((was) => ({ ...was, ...change })); },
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
  const page = await browser.newPage({ viewport: { width: 1500, height: 1200 }, deviceScaleFactor: 2, locale: "en-US", timezoneId: "UTC", offline: true });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.install({ time: new Date(start) });
  await page.clock.pauseAt(new Date(start));

  // The home's server looks at the received queues in real time and keeps only the newest reading of each look, while
  // this page's seconds pass faster. `taken` is how many of the counted readings its last finished look could take: a
  // look asks for the platform before it reads the folder, and for the time after.
  let sent = 0;
  let inReach = 0;
  let taken = 0;
  const server = createPairedServer(
    { ...place, get platform() { inReach = sent; return place.platform; } },
    () => { taken = inReach; return now; },
    () => now - start,
  );
  const context = {
    db: {
      get: async () => undefined,
      set: (key, value) => page.evaluate(([name, saved]) => window.lab.put(name, saved), [key, value]),
      delete: (key) => page.evaluate((name) => window.lab.put(name, undefined), key),
    },
    log: (words) => errors.push(words),
  };
  let answering = true;
  await page.exposeFunction("askServer", (input) => answering ? server.read(input, context) : new Promise(() => {}));
  await page.setContent('<main id="root"></main><textarea id="paste" style="position:fixed;right:0;bottom:0"></textarea>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });

  const settle = async () => {
    await page.clock.runFor(0);
    await page.evaluate(async () => {
      for (let turn = 0; turn < 4; turn++) await new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => resolve();
        channel.port2.postMessage(null);
      });
    });
  };
  /** The page's and the home's clocks move together, a second at a time, as open windows would live through it. */
  const pass = async (ms) => {
    for (let left = ms; left > 0; left -= 1_000) {
      now += Math.min(1_000, left);
      await page.clock.runFor(Math.min(1_000, left));
      await settle();
    }
  };
  /** Waits for an answer from the server, which arrives in its own time. */
  const until = async (read, wanted, words) => {
    let found;
    for (let turn = 0; turn < 100; turn++) {
      await settle();
      found = await read();
      if (typeof wanted === "function" ? wanted(found) : JSON.stringify(found) === JSON.stringify(wanted)) return found;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.deepEqual(found, wanted, words);
    assert.fail(`${words}: ${JSON.stringify(found)}`);
  };
  const rail = page.locator("#rail");
  const rail2 = page.locator("#rail2");
  const list = page.locator("#list");
  const picture = async (frame, name) => {
    if (!outputDir) return;
    await page.mouse.move(0, 0);
    await settle();
    await frame.screenshot({ path: join(outputDir, `${name}.png`), animations: "disabled", omitBackground: true });
  };
  const open = async (frame) => {
    if ((await frame.locator(".hrq-comp-trig").getAttribute("aria-expanded")) !== "true") await frame.locator(".hrq-comp-trig").click();
    await frame.locator(".hrq-comp-pop").waitFor();
  };
  const pick = async (frame, id) => {
    await open(frame);
    await frame.locator(`.hrq-comp-opt[data-computer-id="${id ?? "__home__"}"]`).click();
    await settle();
  };
  // Neither waits for the element, so a line that never shows fails here instead of after many waits.
  const notice = async (frame) => (await frame.locator(".hrq-comp-notice-text").allInnerTexts())[0] ?? "";
  const command = async (frame) => (await frame.locator(".hrq-command code").allInnerTexts())[0] ?? "";
  const words = (frame) => frame.locator(":scope > section").innerText();
  const overflow = (frame) => frame.evaluate((root) => [...root.querySelectorAll(":scope > section, .hrq-comp-trig, .hrq-comp-opt, .hrq-comp-item-queue, .hrq-command, .hrq-comp-notice")]
    .filter((item) => item.scrollWidth - item.clientWidth > 1).map((item) => `${item.className || item.tagName}: ${item.scrollWidth} in ${item.clientWidth}`));
  const HOME_WORDS = /Desktop build|Browser tests/;

  // 1. One computer, then the home's own queue with others connected: no new words, no question to the server, no write.
  await until(() => words(rail), (text) => HOME_WORDS.test(text), "the home's queue shows");
  const alone = await words(rail);
  await page.evaluate(() => window.lab.fleet(10));
  await pass(12_000);
  assert.equal(await rail.locator(".hrq-comp-trig-queue").count(), 0, "no queue note before any computer sends");
  assert.equal(await page.locator(".hrq-comp-notice").count(), 0);
  assert.deepEqual(await page.evaluate(() => window.pairedAsks), [], "the home's own queue asks nothing more");
  assert.match(alone, HOME_WORDS);

  // 2. No receiver: one line, the exact command and its Copy, with the computer's own CPU and memory kept.
  await pick(rail, "mac-air");
  await until(() => notice(rail), "MacBook Air can send its queue here if it is on the same network. Run this on Workstation:", "the first step names the home");
  const install = await command(rail);
  assert.match(install, /helper\/install-receiver\.sh"$/);
  assert.deepEqual(await rail.locator(".hrq-total-value").allInnerTexts(), ["2.4 / 8.0", "9.2 / 16.0 GB"]);
  assert.doesNotMatch(await words(rail), HOME_WORDS, "the home's runs never stand in for another computer's");
  assert.doesNotMatch(await words(rail), /No heavy runs/);
  assert.deepEqual(await overflow(rail), []);
  await picture(rail, "setup-receiver");
  await rail.getByRole("button", { name: "Copy" }).click();
  await until(() => rail.locator(".hrq-command button").innerText(), "Copied", "Copy says it did");
  await page.locator("#paste").focus();
  await page.keyboard.press("ControlOrMeta+V");
  assert.equal(await page.locator("#paste").inputValue(), install, "Copy puts the whole command on the clipboard");
  await pass(3_000);
  assert.equal(await rail.locator(".hrq-command button").innerText(), "Copy");

  // 3. The receiver is there and this computer is not allowed yet: the next line is for the other computer.
  await installReceiver(["linux-build-01"]);
  await pass(11_000);
  await until(() => notice(rail), "MacBook Air isn’t sending its queue yet. Run this on MacBook Air, then the line it prints on Workstation:", "the next step moves on by itself");
  // Nothing at home says which system the other computer runs, so each has its own command and Copy.
  const shown = await rail.locator(".hrq-comp-notice").innerText();
  assert.match(shown, /Mac or Linux\n+d=.*install-sender\.mjs" --computer mac-air --to .*\nCopy\n+Windows, in PowerShell\n+\$d = .*install-sender\.mjs" --computer mac-air --to '/);
  await rail.getByRole("button", { name: "Copy" }).last().click();
  await until(() => rail.locator(".hrq-command button").allInnerTexts(), ["Copy", "Copied"], "only the pressed Copy says it did");
  await page.locator("#paste").fill("");
  await page.keyboard.press("ControlOrMeta+V");
  assert.match(await page.locator("#paste").inputValue(), /^\$d = Join-Path .*install-sender\.mjs" --computer mac-air --to '[^']+' .* \}$/);
  await pass(3_000);
  assert.deepEqual(await overflow(rail), []);
  await picture(rail, "setup-sender");

  // 4. A blocked firewall and a stopped receiver are named, with their own commands.
  await write(join(place.root, "etc/ufw/ufw.conf"), "ENABLED=yes\n");
  await write(join(place.root, "etc/default/ufw"), 'DEFAULT_INPUT_POLICY="DROP"\n');
  await write(join(place.root, "etc/ufw/user.rules"), "### RULES ###\n");
  await pass(11_000);
  await until(() => notice(rail), "Workstation’s firewall blocks other computers’ queues. Run this on Workstation:", "a blocked port is named");
  assert.equal(await command(rail), "sudo ufw allow 28722/tcp");
  await picture(rail, "setup-firewall");
  await rm(paths.pid);
  await pass(11_000);
  await until(() => notice(rail), "The queue receiver on Workstation isn’t running. Run this on Workstation:", "a stopped receiver is named");
  assert.equal(await command(rail), "systemctl --user restart herq-queue-receiver.service");

  // 5. Ten computers send, each in its own state. Three clocks are off, as computers' clocks are.
  const macRuns = () => [
    run("m1", "IOS-31", "running", 12, 6, 7), run("m2", "IOS-34", "waiting", 8, 4, 6), run("m3", "MAC-9", "waiting", 3, 2, 4),
  ];
  const linuxRuns = () => [run("l1", "SRV-5", "running", 30, 14, 20)];
  const everyone = async () => {
    await deliver("mac-air", macRuns(), { behind: 65 * MIN });
    await deliver("mac-studio", [], { state: "unreadable" });
    await deliver("linux-build-01", linuxRuns(), { behind: -20_000 });
    await deliver("win-gpu-rig", [run("w1", "WIN-2", "running", 5, 8, 12)], { state: "incomplete", behind: 9_000 });
    await deliver("dev-primary", [run("d1", "DOC-2", "running", 7, 4, 8), run("d2", "SRV-5", "waiting", 2, 4, 8)], { verified: false });
    await deliver("mbp-m4-max", Array.from({ length: 123 }, (_, index) => run(`b${index}`, "IOS-34", index < 11 ? "running" : "waiting", 9, 2, 3)));
    await deliver("ubuntu-arm-02", []);
    await deliver("win-test-vm", [], { state: "command-off" });
  };
  const SENDING = ["mac-air", "mac-studio", "linux-build-01", "win-gpu-rig", "mac-mini-ci", "dev-primary", "mbp-m4-max", "ubuntu-arm-02", "win-test-vm"];
  await write(join(place.root, "etc/ufw/user.rules"), "### RULES ###\n\n### tuple ### allow tcp 28722 0.0.0.0/0 any 0.0.0.0/0 in\n");
  await installReceiver(SENDING);
  await everyone();
  await pass(11_000);
  await until(() => rail.locator(".hrq-comp-trig-queue").innerText(), "1 run · 2 wait", "the closed bar counts the chosen computer's runs");
  const mac = await words(rail);
  assert.match(mac, /iPhone build/);
  assert.match(mac, /Screen snapshots/);
  assert.match(mac, /11m/, "times are right though the Mac's clock is an hour behind");
  assert.doesNotMatch(mac, HOME_WORDS);
  assert.equal(await rail.locator(".hrq-comp-notice").count(), 0);
  assert.deepEqual(await overflow(rail), []);
  await picture(rail, "rail-queue");

  await open(rail);
  const rows = async () => Object.fromEntries(await rail.locator(".hrq-comp-opt").evaluateAll((items) => items.map((item) => [
    item.querySelector(".hrq-comp-item-name").textContent, item.querySelector(".hrq-comp-item-queue").textContent,
  ])));
  await until(rows, {
    Workstation: "1 run · 1 wait",
    "MacBook Air": "1 run · 2 wait",
    "mac-studio": "queue unreadable",
    "linux-build-01": "1 run · 0 wait",
    "win-gpu-rig": "1 run · 0 wait, incomplete",
    "mac-mini-ci": "no queue yet",
    "engineering-linux-workstation-primary-01": "last saved 1 run · 1 wait",
    "mbp-m4-max": "11 run · 112 wait",
    "ubuntu-arm-02": "0 run · 0 wait",
    "win-test-vm": "heavy runs off",
  }, "every row of the menu says how its queue is");
  assert.deepEqual(await overflow(rail), [], "ten rows and their counts fit 300 px");
  await picture(rail, "rail-menu");

  // 6. Each state in its own words, and never the home's runs or an empty queue in place of a missing one.
  const states = {
    "mac-studio": /Can’t read the heavy runs on mac-studio\./,
    "win-gpu-rig": /win-gpu-rig’s queue may be missing runs or still show ended ones\.[^]*Installer build/,
    "mac-mini-ci": /No queue has arrived from mac-mini-ci\. To see why, run this on Workstation:/,
    "dev-primary": /Last saved: Infinitary isn’t running on engineering-linux-workstation-primary-01\.[^]*Guide preview/,
    "win-test-vm": /Heavy runs are turned off on win-test-vm\./,
    "ubuntu-arm-02": /No heavy runs on ubuntu-arm-02 right now/,
    "mbp-m4-max": /Screen snapshots/,
  };
  for (const [id, wanted] of Object.entries(states)) {
    await pick(rail, id);
    const text = await until(() => words(rail), (found) => wanted.test(found), `${id} says how its queue is`);
    assert.doesNotMatch(text, HOME_WORDS, `${id} shows none of the home's runs`);
    if (id !== "ubuntu-arm-02") assert.doesNotMatch(text, /No heavy runs/, id);
    assert.deepEqual(await overflow(rail), [], id);
    // One name is longer than any narrow rail, and one computer has 123 runs. The other names stay whole beside the note.
    const cut = await rail.locator(".hrq-comp-trig-name").evaluate((name) => name.scrollWidth > name.clientWidth);
    assert.equal(cut, id === "dev-primary" || id === "mbp-m4-max", `${id}: its name on the closed bar`);
    if (["win-gpu-rig", "dev-primary", "mac-mini-ci"].includes(id)) await picture(rail, `state-${id}`);
  }

  // Its Infinitary is closed while its queue is not known to be whole: both are said, also when nothing is left to list.
  const closed = { state: "incomplete", verified: false, behind: 9_000 };
  await pick(rail, "win-gpu-rig");
  await pass(1_000);
  await deliver("win-gpu-rig", [], closed);
  await until(() => words(rail), (text) => /Last saved: Infinitary isn’t running on win-gpu-rig\. The queue may be missing runs or still show ended ones\./.test(text) && !/no heavy runs/i.test(text), "a closed computer's queue that is not whole says both");
  await pass(1_000);
  await deliver("win-gpu-rig", [run("w1", "WIN-2", "running", 5, 8, 12), run("w2", "DOC-2", "waiting", 4, 8, 12)], closed);
  await until(() => words(rail), (text) => /still show ended ones\.[^]*Installer build/.test(text), "its runs show below the same line");
  assert.deepEqual(await overflow(rail), []);
  await picture(rail, "state-win-gpu-rig-closed");
  await open(rail);
  assert.equal((await rows())["win-gpu-rig"], "last saved 1 run · 1 wait, incomplete");
  assert.deepEqual(await overflow(rail), [], "the longest count fits 300 px");
  await picture(rail, "rail-menu-closed");
  await page.keyboard.press("Escape");

  // 7. Two windows on two computers and the full list at home: each keeps its own.
  await page.evaluate(() => window.lab.patch({ second: true }));
  await settle();
  await pick(rail, "mac-air");
  await pick(rail2, "linux-build-01");
  await everyone();
  await until(() => words(rail), (text) => /iPhone build/.test(text) && !/Load test/.test(text), "the first window shows the Mac");
  await until(() => words(rail2), (text) => /Load test/.test(text) && !/iPhone build/.test(text), "the second window shows the Linux computer");
  assert.match(await words(list), HOME_WORDS);
  assert.equal(await list.locator(".hrq-comp-trig-name").innerText(), "Workstation");
  await page.evaluate(() => window.lab.patch({ second: false }));

  // 8. In every view: no "this computer" for another one, and its pinned details open the task but ask for nothing.
  for (const mode of ["room", "tiles", "timeline", "zen"]) {
    await page.evaluate((view) => window.lab.view(view), mode);
    await everyone();
    await until(() => rail.locator(`.hrq-comp-trig-queue`).innerText(), "1 run · 2 wait", mode);
    assert.doesNotMatch(await rail.locator(".hrq-paired").evaluate((element) => `${element.innerText} ${[...element.querySelectorAll("[aria-label], [title]")].map((item) => `${item.getAttribute("aria-label")} ${item.title}`).join(" ")}`), /this computer/i, mode);
    assert.deepEqual(await overflow(rail), [], mode);
    await picture(rail, `view-${mode}`);
    if (mode !== "room") continue;
    await rail.locator(".hrq-seg.rest").first().hover();
    await until(() => rail.innerText(), (text) => /of MacBook Air’s 8 processors/.test(text), "the free part is the Mac's own");
    await page.mouse.move(0, 0);
    await settle();
  }
  await rail.locator(".hrq-zen-row").last().click();
  const details = rail.getByRole("dialog");
  await details.waitFor();
  assert.equal(await details.getByRole("button", { name: /^(Move to front|Raise to #|Make urgent|Already urgent|Skip wait|Hide skip)/ }).count(), 0, "a run on another computer cannot be asked to start from here");
  await details.getByRole("button", { name: /^Open/ }).click();
  assert.equal((await page.evaluate(() => window.openedTasks)).length, 1);
  await page.keyboard.press("Escape");

  // Its waiting runs read from the next one down too, by this home's priorities and its own order, and a queue its
  // computer saved last says that instead of what starts next.
  const joined = [run("m1", "IOS-31", "running", 12, 6, 7), run("m2", "IOS-31", "waiting", 9, 4, 6), run("m3", "MAC-9", "waiting", 8, 2, 4), run("m4", "SRV-5", "waiting", 3, 2, 4)];
  const FIRST_DOWN = ["SRV-5", "MAC-9", "IOS-31"];
  for (const mode of ["room", "tiles", "timeline", "zen"]) {
    await page.evaluate((view) => window.lab.view(view), mode);
    for (const [verified, said] of [[true, "next on top, can change"], [false, "order when last read"]]) {
      await pass(1_000);
      await deliver("mac-air", joined, { behind: 65 * MIN, verified });
      await until(() => waitingList(rail), { words: said, keys: FIRST_DOWN }, `${mode}, ${verified ? "current" : "last saved"}`);
      assert.deepEqual(await overflow(rail), [], mode);
      await picture(rail, `order-${mode}-${verified ? "current" : "last-saved"}`);
    }
  }
  await pass(1_000);
  await everyone();
  await until(() => rail.locator(".hrq-comp-trig-queue").innerText(), "1 run · 2 wait", "the Mac's own queue again");

  // 9. A waiting run starts there, and shows as running here without a press.
  const started = macRuns();
  now += 1_000;
  await page.clock.runFor(1_000);
  await deliver("mac-air", started.map((item) => item.id === "m2" ? { ...item, state: "running", admitted: now } : item), { behind: 65 * MIN });
  await until(() => rail.locator(".hrq-comp-trig-queue").innerText(), "2 run · 1 wait", "a start there shows here");

  // 10. The queue stops arriving: within its 25 seconds the runs go, and the words say so. Then it comes back.
  await pass(24_000);
  assert.match(await words(rail), /iPhone build/, "a queue under 25 seconds old still shows");
  await pass(2_000);
  await until(() => notice(rail), "MacBook Air’s queue stopped arriving. To see why, run this on Workstation:", "a lost queue says so");
  assert.equal(await command(rail), "~/.local/libexec/herq-queue-helper/helper/install-receiver.sh check mac-air");
  assert.doesNotMatch(await words(rail), /iPhone build|No heavy runs/);
  assert.equal(await rail.locator(".hrq-comp-trig-queue").innerText(), "unavailable");
  assert.deepEqual(await rail.locator(".hrq-total-value").allInnerTexts(), ["2.4 / 8.0", "9.2 / 16.0 GB"], "its CPU and memory stay");
  await picture(rail, "queue-stopped");
  await everyone();
  await until(() => rail.locator(".hrq-comp-trig-queue").innerText(), "1 run · 2 wait", "the queue comes back by itself");

  // The panel's server stops answering, as it does while the home is busy or asleep: the window's own clocks end the queue.
  answering = false;
  await pass(24_000);
  assert.match(await words(rail), /iPhone build/);
  await pass(2_000);
  await until(() => notice(rail), "MacBook Air’s queue stopped arriving.", "a queue nobody renews ends by itself");
  assert.doesNotMatch(await words(rail), /iPhone build|No heavy runs/);
  answering = true;
  await everyone();
  await until(() => rail.locator(".hrq-comp-trig-queue").innerText(), "1 run · 2 wait", "the queue comes back once the server answers");

  // 11. The home's own file cannot be read; the other computer's queue still shows.
  await page.evaluate(() => window.lab.homeRuns({ unreadable: true }));
  await everyone();
  await until(() => words(rail), (text) => /iPhone build/.test(text), "another computer's queue needs nothing from the home's file");
  await page.evaluate(() => window.lab.homeRuns());

  // 12. The full list on another computer: its own title and rows, wide.
  await pick(list, "mac-air");
  await everyone();
  await until(() => words(list), (text) => /iPhone build/.test(text) && !HOME_WORDS.test(text), "the full list shows the Mac");
  await until(() => page.locator("#title").innerText(), "Heavy-run queue", "its title does not say this computer");
  await picture(list, "list-queue");
  await list.locator(".hrq-comp-trig").click();
  await settle();
  await picture(list, "list-menu");
  await page.keyboard.press("Escape");

  // 13. Reported from a Mac: "it cannot see other apps bar and free" and "it doesn't show the actual consumed cpu and
  // ram". Its sender reads what its runs use, and the panel here draws that as it does the home's own.
  const using = (runs, more = {}) => ({ use: { at: now - 65 * MIN, runs, endedLeftOut: true }, behind: 65 * MIN, ...more });
  const use = (cpu, gb) => ({ cpu, windowMs: 5_000, memoryBytes: gb * GB });
  await page.evaluate(() => { document.activeElement.blur(); window.lab.view("room"); });
  await pass(1_000);
  await deliver("mac-air", macRuns(), using({ m1: use(1.3, 3.1) }));
  // Nothing else changed, so a window that had no readings finds them when it next renews the queue.
  await pass(20_000);
  for (const [frame, name] of [[rail, "rail"], [list, "list"]]) {
    const text = await until(() => words(frame), (found) => /other apps/i.test(found) && /free/i.test(found), `the ${name} draws the Mac's other apps and free room`);
    assert.doesNotMatch(text, /not asked for/, name);
    assert.match(text, /1\.3/, `the ${name} says what the run uses`);
    assert.deepEqual(await overflow(frame), [], name);
    await picture(frame, `use-${name}`);
  }
  // The next reading shows after the panel's 5 seconds, though no run started, ended or changed.
  await pass(1_000);
  await deliver("mac-air", macRuns(), using({ m1: use(2.2, 3.6) }));
  await pass(5_000);
  await until(() => words(rail), (text) => /2\.2/.test(text) && !/1\.3/.test(text), "a new reading shows by itself");
  // What the queue waits for starts off; when enabled, a paired computer's line uses that computer's own figures or stays
  // out. The Mac's 16 GB less the 7 GB its run holds, 5.6 GB of other apps and 1.6 GB kept back leave 1.8 GB for runs.
  const blockedRuns = () => macRuns().map((item) => item.id === "m2" ? { ...item, block: { at: now - 66 * MIN, free: null } } : item);
  const waitsFor = async (frame) => (await frame.locator(".hrq-queue-wait").allInnerTexts()).map((text) => text.replace(/\s+/g, " "));
  const setQueueWait = (on) => page.evaluate(([keys, value]) => { for (const key of keys) window.lab.put(key, value); }, [Object.values(DISPLAY_KEYS), on ? { showQueueWait: true } : undefined]);
  await pass(1_000);
  // Deliver a distinct CPU figure (2.3) beside blockedRuns so both surfaces prove this delivery rendered before checking default-off.
  await deliver("mac-air", blockedRuns(), using({ m1: use(2.3, 3.6) }));
  await pass(5_000);
  for (const [frame, name] of [[rail, "rail"], [list, "list"]]) {
    await until(() => words(frame), (text) => /2\.3/.test(text) && !/2\.2/.test(text), `the ${name} rendered the blocked Mac delivery`);
    assert.deepEqual(await waitsFor(frame), [], `the ${name} hides the Mac's wait line by default`);
  }
  await setQueueWait(true);
  for (const [frame, name] of [[rail, "rail"], [list, "list"]]) {
    await until(() => waitsFor(frame), ["Next run needs 6 GB, 1.8 GB is free for runs"], `the ${name} states the Mac's own figures`);
  }
  await picture(rail, "use-queue-wait");
  await pass(1_000);
  await deliver("mac-air", blockedRuns(), { behind: 65 * MIN });
  for (const [frame, name] of [[rail, "rail"], [list, "list"]]) await until(() => waitsFor(frame), [], `the ${name} states no figures the Mac did not send`);
  await setQueueWait(false);
  await pass(1_000);
  await deliver("mac-air", macRuns(), using({ m1: use(2.2, 3.6) }));
  await pass(5_000);
  await until(() => words(rail), (text) => /2\.2/.test(text), "the Mac's readings return before opening details");
  await rail.locator(".hrq-seg").first().click();
  assert.match(await rail.getByRole("dialog").innerText(), /A Mac does not say what a program used just before it ended/);
  await picture(rail, "use-details");
  await page.keyboard.press("Escape");
  // With Recent trends the line follows the Mac's beat, whatever this window's own check interval: its readings come 5
  // seconds apart, or up to 11.5 after one that went out early, and join into one line across 50 seconds of width.
  const trends = (on) => page.evaluate(([keys, value]) => { for (const key of keys) window.lab.put(key, value); }, [Object.values(DISPLAY_KEYS), on ? { runDisplay: "trends" } : undefined]);
  await trends(true);
  for (const seconds of [2, 30]) {
    await page.evaluate(([key, value]) => window.lab.put(key, value), [PACE_KEY, { seconds }]);
    // The last gap is that of a reading after one that went out early.
    for (const gap of [5_000, 5_000, 5_000, 5_000, 8_000]) {
      await pass(gap);
      await deliver("mac-air", macRuns(), using({ m1: use(2.2, 3.6) }));
      sent += 1;
      await until(() => taken, sent, "the home's server takes each reading before the next one replaces it");
    }
    await pass(1_000);
    for (const [frame, name] of [[rail, "rail"], [list, "list"]]) {
      // Readings from before this part, over 11.5 seconds earlier, stand apart from its line.
      const span = async () => (await frame.locator(".hrq-trend path:not([stroke-dasharray])").evaluateAll((lines) => lines.map((line) => line.getAttribute("d"))))
        .map((d) => [...d.slice(d.lastIndexOf("M")).matchAll(/[ML]([\d.]+)/g)].map(([, x]) => Number(x)));
      await until(span, (lines) => lines.length === 2 && lines.every((x) => x.length >= 5 && x.at(-1) - x[0] > 24), `the ${name} joins both trends at ${seconds} s`);
      await picture(frame, `use-trends-${name}-${seconds}`);
    }
  }
  await trends(false);
  await page.evaluate((key) => window.lab.put(key, undefined), PACE_KEY);
  // One run without a reading of its own costs only itself.
  await pass(1_000);
  await deliver("mac-air", macRuns().map((item) => item.id === "m2" ? { ...item, state: "running", admitted: now } : item), using({ m1: use(2.2, 3.6) }));
  await until(() => words(rail), (text) => /no reading/.test(text) && /2\.2/.test(text), "the other run keeps its reading");
  await picture(rail, "use-one-without");
  // A sender that gives no readings, such as one from before this, shows what its runs asked for, as it did.
  await pass(1_000);
  await deliver("mac-air", macRuns(), { behind: 65 * MIN });
  await until(() => words(rail), (text) => /not asked for/.test(text) && !/other apps/i.test(text), "without readings the asks stand alone");
  await page.evaluate(() => window.lab.view("zen"));

  // 14. Folded, the header counts the chosen computer's runs and names it, without the last computer's news.
  await pick(rail, "linux-build-01");
  await everyone();
  await page.evaluate(() => window.lab.patch({ collapsed: true }));
  const folded = () => page.evaluate(() => window.summaries.rail?.map((part) => part.text ?? part.line) ?? []);
  await until(folded, ["1 run", "0 wait", "linux-build-01"], "the folded header is about the chosen computer");
  await pass(26_000);
  await until(folded, ["queue unavailable", "linux-build-01"], "a lost queue has no counts when folded either");

  // 15. A Windows home's queue comes from Infinitary's log, which may not vouch for all of it. Asked for: say so in one
  // short line, and never call such a queue empty. A queue that is whole shows no such line.
  await page.evaluate(() => window.lab.patch({ collapsed: false }));
  await pick(rail, null);
  await pick(list, null);
  const home = async (change) => {
    await page.evaluate((patch) => window.lab.homeRuns(patch), change);
    await settle();
  };
  const PARTLY = "This queue may be missing runs or still show ended ones.";
  /** Longer than the two minutes a rail with nothing to show stays, with a new reading each minute. */
  const lingers = async (change) => {
    for (let minute = 0; minute < 3; minute++) {
      await home(change);
      await pass(50_000);
    }
  };
  /** With Finished runs on the views are drawn without any other run, and only a whole queue may call a section empty. */
  const withFinishedRuns = async () => {
    const left = now - 2 * MIN;
    const { value: finished } = packFinished({ window: Infinity, runs: [
      { id: "f1", taskId: "DOC-2", demand: { cpu: 2, memoryBytes: 3 * GB }, joined: left - 9 * MIN, admitted: left - 8 * MIN, stopped: left, left },
    ] });
    const show = (value, display) => page.evaluate(([entries]) => { for (const [key, saved] of entries) window.lab.put(key, saved); },
      [[[FINISHED_KEY, value], ...Object.values(DISPLAY_KEYS).map((key) => [key, display])]]);
    const inEveryView = async (empty, whose) => {
      for (const mode of ["room", "tiles", "timeline", "zen"]) {
        await page.evaluate((view) => window.lab.view(view), mode);
        for (const frame of [rail, list]) {
          const text = await until(() => words(frame), (found) => found.includes("DOC-2"), `${whose} finished run shows in ${mode}`);
          assert.deepEqual(text.match(/nothing running|nothing waiting|no heavy runs/gi) ?? [], empty, `${whose} queue in ${mode}: ${text}`);
          assert.deepEqual(await overflow(frame), []);
        }
      }
    };
    await show(finished, { showFinished: true });
    await inEveryView([], "an incomplete home");
    await picture(rail, "home-incomplete-finished-rail");
    await picture(list, "home-incomplete-finished-list");
    await home({ runs: [] });
    await inEveryView(["Nothing running", "Nothing waiting"], "a whole home");
    await deliver("win-gpu-rig", [], { state: "incomplete", finished });
    for (const frame of [rail, list]) await pick(frame, "win-gpu-rig");
    await inEveryView([], "another computer's incomplete");
    await picture(rail, "paired-incomplete-finished-rail");
    for (const frame of [rail, list]) await pick(frame, null);
    await show(undefined, undefined);
  };
  for (const computers of [10, 1]) {
    await page.evaluate((count) => window.lab.fleet(count), computers);
    await home({});
    for (const frame of [rail, list]) assert.ok(!(await words(frame)).includes(PARTLY), "a whole queue says nothing more");
    await home({ incomplete: true });
    for (const frame of [rail, list]) {
      const text = await words(frame);
      assert.ok(text.includes(PARTLY) && text.indexOf(PARTLY) < text.indexOf("Desktop build"), `above the runs: ${text}`);
      assert.deepEqual(await overflow(frame), []);
    }
    await picture(rail, `home-incomplete-rail-${computers}`);
    await picture(list, `home-incomplete-list-${computers}`);
    if (computers > 1) {
      await open(rail);
      assert.equal((await rows()).Workstation, "1 run · 1 wait, incomplete");
      await picture(rail, "home-incomplete-menu");
      await page.keyboard.press("Escape");
    }
    await lingers({ runs: [], incomplete: true });
    for (const frame of [rail, list]) {
      const text = await words(frame);
      assert.ok(text.includes(PARTLY), text);
      assert.doesNotMatch(text, /no heavy runs|nothing running/i);
    }
    assert.equal(await page.evaluate(() => window.railShown.rail), true, "the rail stays while runs may be missing");
    await until(folded, ["0 run · 0 wait, incomplete"], "the folded header does not say there are none");
    await picture(rail, `home-incomplete-none-rail-${computers}`);
    await picture(list, `home-incomplete-none-list-${computers}`);
    if (computers > 1) await withFinishedRuns();
    await lingers({ runs: [] });
    assert.match(await words(list), /No heavy runs right now/);
    assert.equal(await page.evaluate(() => window.railShown.rail), false, "a whole empty queue hides the rail as before");
  }

  const writes = await page.evaluate(() => window.panelWrites);
  assert.ok(!writes.includes(SIGNAL_KEY), "a window never writes another computer's signal");
  assert.deepEqual(errors, []);
  console.log("paired queues: setup lines, ten computers' states, windows, views, loss and recovery, and a home queue that may not be whole all held");
} finally {
  await browser.close();
  await rm(folder, { recursive: true, force: true });
}
