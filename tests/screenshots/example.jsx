import inter from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2";
import mono from "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2";
import { createRoot } from "react-dom/client";
import { useState } from "react";
import Panel from "../../panel.tsx";
import LineCard from "../../cards/line.tsx";
import { FINISHED_KEY, LINE_KEY, paceToMs, packFinished } from "../../line.ts";
import { DEFAULT_SECONDS, PACE_KEY, paceSeconds } from "../../words.ts";
import manifest from "../../manifest.json";
import styles from "./frame.css";

const GB = 2 ** 30;
const ago = (minutes) => Date.now() - minutes * 60_000;
const demand = (cpu, gb) => ({ cpu, memoryBytes: gb * GB });
// A task's project is its key's prefix, as Infinitary builds keys.
const projectOf = (key) => `project-${key.split("-")[0]}`;
const task = (key, title, shortTitle, priority, status = "active") =>
  ({ id: key, key, projectId: projectOf(key), title, shortTitle, priority, status });

const tasks = [
  task("APP-7", "Build the desktop app", "Desktop build", 1),
  task("DOC-2", "Render the guide preview", "Guide preview", 2),
  task("QA-12", "Run the browser tests", "Browser tests", 1),
  task("WEB-3", "Check the new checkout page", "Checkout", 0),
  task("API-8", "Check the import service", "Imports", 2),
  task("OPS-4", "Package the sample project", "Packaging", 3),
];
// long-keys.mjs sets this to draw urgent waiting runs, one normal run and one running urgent run with the given keys.
const longKeys = window.longKeys;
if (longKeys) {
  tasks.length = 0;
  longKeys.urgent.forEach((key, index) => tasks.push(task(key, `Long key ${index + 1}`, `Long ${index + 1}`, 0)));
  tasks.push(task(longKeys.normal, "Ordinary task", "Ordinary", 2));
  tasks.push(task(longKeys.running, "Running long key", "Running long", 0));
}
const ownerTaskIds = { "APP-7": "10a12b34-0000-4000-8000-000000000001", "DOC-2": "30c45d67-0000-4000-8000-000000000002" };
if (window.memoryOwnersFixture) {
  for (const [key, id] of Object.entries(ownerTaskIds)) {
    const item = tasks.find((entry) => entry.id === key);
    item.id = id;
    item.activity = key === "APP-7" ? "running" : "idle";
  }
}
// labels.mjs sets this to draw one running run alone, { key, ask: [cpu, gb], use: [cpu, gb] }, beside the computer that
// logicalCpus, idleFraction, totalGb and memoryUsedGb describe.
const singleRun = window.singleRun;
if (singleRun) tasks.push(task(singleRun.key, "Package the release", "Release package", 2));
// capture.mjs sets this to draw a run that started by skipping the wait beside two that did not. "urgent-long" makes
// its task urgent and gives it a name too long for its row.
const skipped = window.skippedWait;
if (skipped) {
  tasks.push(skipped === "urgent-long"
    ? task("REL-1", "Build and sign the release installers for every desktop platform", "Build and sign the release installers for every desktop platform", 0)
    : task("REL-1", "Build the release installers", "Release build", 1));
}
// focus.mjs and capture.mjs set this to draw the plan's queue for following the app's focus: three QA tasks among others.
const focusDemo = window.focusDemo;
if (focusDemo) {
  tasks.push(task("QA-9", "Run the unit tests", "Unit tests", 2), task("QA-15", "Check the import screens", "Import screens", 2));
}
const swap = focusDemo ? { "DOC-2": "QA-9", "API-8": "QA-15" } : {};
const closed = task("UI-5", "Compare the layouts", "Layout check", window.closedUrgent ? 0 : 2, "done");
// finished.mjs "closed" mode: 40 closed tasks each with one finished run, the newest ten closed within the week (the whole
// board lists them) and the rest longer ago (only a lookup of their own finds them).
const closedMode = window.finishedRuns === "closed";
const closedTasks = closedMode ? Array.from({ length: 40 }, (_, index) => task(`CL-${index + 1}`, `Closed work ${index + 1}`, `Closed ${index + 1}`, 2, "done")) : [];
const closedWeek = closedTasks.slice(0, 10);
const closedOlder = new Map(closedTasks.slice(10).map((entry) => [entry.id, entry]));
// capture.mjs sets this to check meter lengths beside running asks that print to different lengths.
const uneven = window.unevenAsks;
// capture.mjs sets this to check that a running run of a task that also waits still offers no request.
const mixed = window.runningBesideWait;
// capture.mjs sets these to draw memory room beside a computer that is nearly full, without a run's memory reading,
// and with a total that is not a whole number of GB, which prints the longest headings.
const memoryUsedGb = window.memoryUsedGb ?? 11.4;
const missingReading = window.missingReading;
// finished.mjs sets this to say what the server saved for Finished: "all" (a journal that reaches back past the hour, 23
// runs within it), "cut" (a journal whose first record is 25 minutes ago), "old" (none within the hour), "few" (two runs
// without a peak or a wait), "reach" (the 23 and 34 older ones over 30 hours, from a journal that starts 31 hours ago and
// is kept whole), or "trimmed" (the same, trimmed to the newest 40 runs of 24 hours, which vouch from the oldest of them).
const finishedMode = window.finishedRuns;
const ended = (id, taskId, gb, peak, ran, waited, left) => ({
  id, taskId: swap[taskId] ?? taskId, demand: demand(2, gb), joined: ago(left + ran + waited), admitted: ago(left + ran), stopped: ago(left),
  left: ago(left), peakBytes: Math.round(peak * GB),
});
// The first six are the HERQ-94 mock-up's rows. The rest make 23, with 37% for the median share of the ask.
const endedRuns = [
  ended("f1", "WEB-3", 4, 0.9, 3, 0, 1),
  ended("f2", "APP-7", 6, 5.1, 11, 2, 3),
  ended("f3", "OPS-4", 3, 0.3, 1, 9, 6),
  ended("f4", "QA-12", 4, 1.4, 4, 1, 9),
  ended("f5", "API-8", 2, 0.4, 2, 0, 12),
  ended("f6", "DOC-2", 3, 2.2, 6, 3, 16),
  ...[0.05, 0.12, 0.18, 0.22, 0.28, 0.31, 0.33, 0.37, 0.42, 0.5, 0.55, 0.61, 0.68, 0.74, 0.8, 0.9, 1.02].map((share, index) =>
    ended(`g${index}`, tasks[index % tasks.length].id, 4, 4 * share, 2 + (index % 5), index % 4, 20 + index * 2)),
];
// "few": two runs with no peak reading, no wait, and one of a closed task.
const fewRuns = [
  { ...ended("g1", "UI-5", 3, 0, 4, 0, 2), peakBytes: undefined },
  { ...ended("g2", "WEB-3", 4, 0, 2, 0, 5), peakBytes: undefined },
];
// Runs older than the hour: the same tasks again and again, each ending a few at a time, and four past a day.
const olderRuns = Array.from({ length: 34 }, (_, index) => {
  const gap = index < 30 ? 70 + index * 46 : 25 * 60 + (index - 30) * 90;
  const task = ["APP-7", "QA-12", "WEB-3", "DOC-2", "API-8", "OPS-4"][(index * 5 + (index >> 2)) % 6];
  const ask = [4, 6, 3, 2, 8][index % 5];
  return ended(`o${index}`, task, ask, ask * (0.15 + ((index * 37) % 80) / 100), 3 + (index % 9) * 2, index % 3 === 0 ? 0 : (index * 7) % 25, gap);
});
const fullRecord = [...endedRuns, ...olderRuns];
const recorded = {
  all: { from: ago(90), window: 60 * 60_000, runs: endedRuns },
  cut: { from: ago(25), window: 60 * 60_000, runs: endedRuns.filter((run) => run.left > ago(25)) },
  old: { from: ago(90), window: 60 * 60_000, runs: endedRuns.map((run) => ({ ...run, left: ago(75) })) },
  few: { from: ago(90), window: 60 * 60_000, runs: fewRuns },
  fewlong: { from: ago(31 * 60), window: 24 * 60 * 60_000, runs: fewRuns },
  reach: { from: ago(31 * 60), window: Infinity, runs: fullRecord },
  trimmed: { from: fullRecord[39].left, window: Infinity, runs: fullRecord.slice(0, 40) },
  // A list kept for 24 hours whose second run left an hour and 30 seconds before the clock, which has seconds on it.
  edge: { from: ago(31 * 60), window: 24 * 60 * 60_000, runs: [ended("e1", "WEB-3", 4, 0.9, 3, 0, 30), ended("e2", "APP-7", 4, 0.9, 3, 0, 60.5)] },
  closed: { from: ago(31 * 60), window: Infinity, runs: closedTasks.map((entry, index) => ended(`c${index}`, entry.id, 4, 1, 3, 0, 70 + index * 20)) },
}[finishedMode];

// capture.mjs sets this to leave the processors bar without a run's CPU reading while every memory reading stays,
// and sets idleFraction (null for no reading) to move the computer's CPU in use, which the header and other apps take.
const missingCpu = window.missingCpu;
const line = {
  at: Date.now(),
  runs: uneven ? [
    { id: "a", taskId: "APP-7", state: "running", joined: ago(9), admitted: ago(8), demand: demand(5, 12) },
    { id: "b", taskId: "DOC-2", state: "running", joined: ago(7), admitted: ago(6), demand: demand(4, 2.44) },
    { id: "c", taskId: "QA-12", state: "running", joined: ago(5), admitted: ago(4), demand: demand(4, 1.95) },
    { id: "d", taskId: "DOC-2", state: "running", joined: ago(3), admitted: ago(2), demand: demand(2, 2) },
  ] : [
    { id: "a", taskId: "APP-7", state: "running", joined: ago(19), admitted: ago(17), demand: demand(4, 6), ...(skipped ? { basis: "installed" } : {}) },
    { id: "b", taskId: swap["DOC-2"] ?? "DOC-2", state: "running", joined: ago(10), admitted: ago(7), demand: demand(2, 3), ...(skipped ? { basis: "capacity" } : {}) },
    { id: "c", taskId: "UI-5", state: "running", joined: ago(14), admitted: ago(12), exitedAt: ago(3), demand: demand(1, 1) },
    { id: "d", taskId: "QA-12", state: "waiting", joined: ago(13), demand: demand(3, 4),
      block: { at: ago(10), free: demand(1, 2) }, tries: 3, firstAsked: ago(24) },
    { id: "e", taskId: "QA-12", state: "waiting", joined: ago(9), demand: demand(2, 2) },
    { id: "f", taskId: "WEB-3", state: "waiting", joined: ago(6), demand: demand(3, 4) },
    { id: "g", taskId: swap["API-8"] ?? "API-8", state: "waiting", joined: ago(4), demand: demand(1, 2) },
    { id: "h", taskId: "OPS-4", state: "waiting", joined: ago(2), demand: demand(2, 3) },
    ...(skipped ? [{ id: "r", taskId: "REL-1", state: "running", joined: ago(5), admitted: ago(4), demand: demand(4, window.skippedAsk ?? 8), basis: "override" }] : []),
    ...(mixed ? [{ id: "i", taskId: "QA-12", state: "running", joined: ago(20), admitted: ago(18), demand: demand(2, 2) }] : []),
  ],
};
if (longKeys) {
  // The middle request asks for 2 GB, so its tile is the narrowest.
  line.runs = [
    { id: "r", taskId: longKeys.running, state: "running", joined: ago(19), admitted: ago(17), demand: demand(2, 3) },
    { id: "f", taskId: longKeys.urgent[0], state: "waiting", joined: ago(6), demand: demand(3, 4) },
    { id: "g", taskId: longKeys.urgent[1], state: "waiting", joined: ago(4), demand: demand(1, 2) },
    { id: "h", taskId: longKeys.urgent[2], state: "waiting", joined: ago(2), demand: demand(2, 3) },
    { id: "n", taskId: longKeys.normal, state: "waiting", joined: ago(1), demand: demand(1, 2) },
  ];
}
if (singleRun) line.runs = [{ id: "s", taskId: singleRun.key, state: "running", joined: ago(20), admitted: ago(19), demand: demand(...singleRun.ask) }];
if (window.memoryOwnersFixture) for (const run of line.runs) run.taskId = ownerTaskIds[run.taskId] ?? run.taskId;
const observation = uneven
  ? { cpu: { logicalCpus: 20, idleFraction: 0.9 }, memory: { totalBytes: 31 * GB } }
  : { cpu: { logicalCpus: window.logicalCpus ?? 12, idleFraction: 0.35 }, memory: { totalBytes: (window.totalGb ?? 16) * GB } };
const resourceReading = (memoryUsedGb, idleFraction, status = "fresh") => ({
  computers: [{
    computerId: null,
    reading: {
      status, ageMs: 400,
      ...(memoryUsedGb === null ? {} : { memoryUsedBytes: Math.round(memoryUsedGb * GB) }),
      observation: { ...observation, cpu: { ...observation.cpu, idleFraction } },
    },
  }, ...(window.memoryOwnersFleet ? [{
    computerId: "paired", label: "Paired computer", reading: {
      status: "fresh", ageMs: 400, memoryUsedBytes: 9 * GB,
      observation: { cpu: { logicalCpus: 8, idleFraction: 0.75 }, memory: { totalBytes: 16 * GB } },
    },
  }] : []), ...(window.pairedComputers ?? [])],
});
let resources = resourceReading(memoryUsedGb, window.idleFraction === undefined ? observation.cpu.idleFraction : window.idleFraction);
// skip-cost.mjs moves what the computer is doing and counts who is still reading it.
const watchers = new Set();
window.resourceReaders = () => watchers.size;
window.setResources = (memoryUsedGb, idleFraction, status) => {
  resources = resourceReading(memoryUsedGb, idleFraction, status);
  for (const receive of watchers) receive(resources);
};
window.drafted = [];

const nowAt = Date.now();
const trend = (cpuSeries, ramSeries) => cpuSeries.map((cpu, idx) => ({
  at: nowAt - (cpuSeries.length - 1 - idx) * 5000,
  cpu,
  memoryBytes: ramSeries[idx] == null ? null : Math.round(ramSeries[idx] * GB),
}));
const use = (cpu, gb) => ({ cpu, windowMs: 5000, memoryBytes: Math.round(gb * GB), at: nowAt });
let liveUsage = longKeys ? {
  at: nowAt,
  supported: true,
  runs: { r: use(1.5, 2.1) },
  history: {},
} : singleRun ? {
  at: nowAt,
  supported: true,
  runs: { s: use(...singleRun.use) },
  history: {},
} : uneven ? {
  at: nowAt,
  supported: true,
  runs: { a: use(0, 0.02), b: use(0, 0.01), c: use(0.1, 0.4), d: use(0, 0.8) },
  history: {},
} : {
  at: nowAt,
  supported: true,
  runs: {
    // room.mjs sets appCpu to put APP-7 at its ask or below it, and logicalCpus to size the computer under the asks.
    a: { cpu: window.appCpu ?? 3.1, windowMs: 5000, memoryBytes: Math.round(4.8 * GB), at: nowAt },
    // room.mjs sets docMemoryGb to 3.6 to draw DOC-2 using more memory than its 3 GB ask, as it already does for CPU.
    b: { cpu: 2.5, windowMs: 5000, memoryBytes: Math.round((window.docMemoryGb ?? 2.4) * GB), at: nowAt },
    // UI-5's program ended but its processes still use a little, so the processors bar can split.
    c: { cpu: 0.1, windowMs: 5000, memoryBytes: Math.round(0.4 * GB), at: nowAt },
    ...(skipped ? { r: { cpu: 3.4, windowMs: 5000, memoryBytes: Math.round(3.8 * GB), at: nowAt } } : {}),
  },
  history: {
    a: trend([2.1, 2.5, 2.8, 3.4, 3.0, 2.7, 2.9, 3.2, 3.5, 3.3, 3.1], [4.1, 4.3, 4.4, 4.7, 4.9, 4.8, 4.6, 4.7, 4.9, 4.8, 4.8]),
    b: trend([1.1, 1.4, 1.8, 2.2, 2.6, 2.3, 1.9, 2.1, 2.4, 2.7, 2.5], [1.6, 1.8, 2.0, 2.3, 2.5, 2.4, 2.1, 2.2, 2.3, 2.4, 2.4]),
    c: trend([0.7, 0.5, 0.4, 0.3, 0.2, null, null, null, null, null, null], [0.9, 0.8, 0.7, 0.6, 0.5, 0.5, 0.4, 0.4, 0.4, 0.4, 0.4]),
  },
};

// What server.ts answers on a system that gives no run readings.
if (window.givesNoReadings) liveUsage = { at: nowAt, supported: false, runs: {}, history: {} };
if (missingReading) delete liveUsage.runs.b;
if (missingCpu) liveUsage.runs.a = { ...liveUsage.runs.a, cpu: null, windowMs: null };

// focus.mjs counts the writes two surfaces on one store make.
window.storeWrites = [];
window.ownerWriteValues = [];
const saved = new Map([
  [LINE_KEY, window.emptyQueue ? { ...line, runs: [] } : line],
  ...(recorded ? [[FINISHED_KEY, packFinished(recorded).value]] : []),
  ...(window.initialStore ? Object.entries(window.initialStore) : []),
]);
const listeners = new Set();
let releaseSettings;
const settingsGate = window.deferSettings ? new Promise((resolve) => { releaseSettings = resolve; }) : Promise.resolve();
window.releaseSettings = () => releaseSettings?.();
window.railVisibility = [];
const store = {
  async get(key) {
    if (window.deferSettings && (key === "view" || key === "display.rail" || key === "display.list")) await settingsGate;
    return saved.get(key);
  },
  async set(key, value) {
    window.storeWrites.push(["set", key]);
    if (window.memoryOwnersFixture) window.ownerWriteValues.push(value);
    saved.set(key, value);
    for (const notify of listeners) notify(key);
  },
  async delete(key) {
    window.storeWrites.push(["delete", key]);
    saved.delete(key);
    for (const notify of listeners) notify(key);
  },
  subscribe(notify) {
    listeners.add(notify);
    return () => listeners.delete(notify);
  },
};
const boardListeners = new Set();
// order.mjs holds back what a new board subscription hears, since the app's answer takes time to arrive.
let boardHeld = false;
window.holdBoard = () => { boardHeld = true; };
window.answerBoard = () => {
  boardHeld = false;
  for (const send of boardListeners) send();
};
const board = () => ({
  tasks,
  projects: [...new Set(tasks.map((entry) => entry.projectId))].map((id) => ({ id, key: id.replace("project-", ""), name: id })),
});
window.setBoard = (next) => {
  tasks.length = 0;
  tasks.push(...next.map((entry) => ({ ...task(entry.key, entry.title ?? entry.key, entry.shortTitle ?? entry.key, "priority" in entry ? entry.priority : 2, entry.status), ...(entry.place ? { place: entry.place } : {}) })));
  for (const send of boardListeners) send();
};
// finished.mjs counts the read subscriptions the panel holds; the host refuses more than 32 to one mount.
const FRAME_MAX_SUBSCRIPTIONS = 32;
window.readsOpen = 0;
window.readsMost = 0;
window.detailsAsked = [];
const reads = {
  subscribe(name, args, receive) {
    // A read with no arguments passes its listener second, as the host's does.
    if (typeof args === "function") [args, receive] = [undefined, args];
    if (window.readsOpen >= FRAME_MAX_SUBSCRIPTIONS) throw new Error("too many subscriptions");
    window.readsOpen += 1;
    window.readsMost = Math.max(window.readsMost, window.readsOpen);
    let open = true;
    const release = (stop) => () => {
      if (!open) return;
      open = false;
      window.readsOpen -= 1;
      stop?.();
    };
    if (name === "computers.resources") {
      const listener = args ?? receive;
      watchers.add(listener);
      listener(resources);
      return release(() => watchers.delete(listener));
    } else if (name === "tasks.board") {
      // focus.mjs swaps the board and the focus; the board answers again, as the app's does on a change. Asked for without
      // its closed rows it leaves out the week's closed work; asked for whole it holds it.
      const whole = args === undefined;
      const send = () => receive(whole ? { ...board(), tasks: [...board().tasks, ...closedWeek] } : board());
      boardListeners.add(send);
      if (!boardHeld) send();
      return release(() => boardListeners.delete(send));
    }
    // A task that is not there is a read that fails: the listener is never called.
    else if (name === "tasks.detail") {
      window.detailsAsked.push(args.id);
      if (args.id === closed.id) receive(closed);
      else if (closedOlder.has(args.id)) receive(closedOlder.get(args.id));
    } else throw new Error(`Unexpected read: ${name}`);
    return release();
  },
};
// room.mjs answers the panel's next poll with new readings. A reading is shown only when it is no later than the clock and
// later than the one before, so the caller moves the clock to `at` first. `patch` maps run ids to fields to change.
window.setUsage = (at, patch) => {
  const runs = Object.fromEntries(Object.entries(liveUsage.runs).map(([id, reading]) => [id, { ...reading, ...patch[id], at }]));
  liveUsage = { ...liveUsage, at, runs };
};
// Asks of one surface: both draw on this page at their own times, so a total cannot say which has the new reading.
window.usageAsked = (surface) => window.asksBy[surface];
// finished.mjs reads which commands the panel sent.
window.invoked = [];
window.asksBy = { rail: 0, list: 0 };
const invokeFrom = (surface) => (name, input) => {
  if (name === "usage") window.asksBy[surface]++;
  return invoke(name, input);
};
const railInvoke = invokeFrom("rail");
const listInvoke = invokeFrom("list");
async function invoke(name, input) {
  window.invoked.push(name);
  if (name === "runText" && window.readRunText) return window.readRunText(input, saved.get(LINE_KEY), saved.get(`display.${input.surface}`));
  if (name === "readPaired" && window.readPaired) return window.readPaired(input);
  if (name === "read") {
    if (window.failNextRead) {
      window.failNextRead = false;
      throw new Error("read failed");
    }
    if (window.holdNextRead) {
      window.holdNextRead = false;
      return new Promise((resolve) => { window.releaseRead = () => resolve(window.readReply ?? line); });
    }
    return window.readReply ?? line;
  }
  if (name === "queueHistory" && window.queueHistoryFixture) return window.queueHistoryFixture;
  if (name === "queueHistory" && window.readQueueHistory) return window.readQueueHistory();
  if (name === "usage") {
    const ms = paceToMs(paceSeconds(saved.get(PACE_KEY)) ?? DEFAULT_SECONDS);
    return {
      ...liveUsage,
      runs: Object.fromEntries(Object.entries(liveUsage.runs).map(([id, reading]) => [
        id,
        reading.windowMs == null ? reading : { ...reading, windowMs: Math.min(reading.windowMs, ms) },
      ])),
    };
  }
  if (name === "supported") return liveUsage.supported;
  if (name === "memoryOwnersClose" && window.memoryOwnersFixture) return null;
  if (name === "memoryOwners" && window.memoryOwnersFixture) return window.memoryOwnersFixture;
  // The pictures show a Linux home computer, which can measure placeholder runs.
  if (name === "helperRunsSupported") return true;
  throw new Error(`Unexpected command: ${name}`);
}

// focus.mjs saves finished lists the way the server does.
window.packFinished = (finished) => packFinished(finished).value;
window.lineKey = LINE_KEY;

// capture.mjs saves display settings here as the view menu would.
window.queueStore = store;

// keyboard.mjs reads the tasks opened here.
window.opened = [];
const point = {
  openTask: async (id) => { window.opened.push(id); },
  draft: async (text) => {
    window.drafted.push(text);
    if (window.draftThrows) {
      window.draftThrows = false;
      throw new Error("draft rejected");
    }
    return window.draftReturns ?? true;
  },
};

let press;
const asks = { subscribe(listener) { press = listener; return () => { press = undefined; }; } };
const icons = {
  clock: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 6v6l4 2",
  chart: "M3 3v18h18 M8 17v-4 M13 17V5 M18 17V9",
  list: "M3 6h1 M8 6h13 M3 12h1 M8 12h13 M3 18h1 M8 18h13",
  down: "M6 9l6 6 6-6",
};
function Icon({ name }) {
  return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d={icons[name]} /></svg>;
}

function Example() {
  const [card, show] = useState(null);
  const [railVersion, setRailVersion] = useState(0);
  window.remountRail = () => setRailVersion((version) => version + 1);
  // focus.mjs sets what the app says is focused and on screen. Phones send the project and no task.
  const [view, setView] = useState({ openTaskIds: [], shownTaskId: window.shownTask ?? null, litTaskId: null, focusedProjectId: window.focusedProject ?? null });
  window.setView = (patch) => setView((current) => ({ ...current, ...patch }));
  const props = { store, reads, invoke, point, asks, ...(window.noView ? {} : { view }), ...(window.deferSettings ? { rail: { show: (...args) => window.railVisibility.push(args) } } : {}), cards: { emit: show } };
  // A second window or a phone draws the panel on the same store with a focus and a task of its own.
  const [otherView, setOtherView] = useState({ openTaskIds: [], shownTaskId: null, litTaskId: null, focusedProjectId: null });
  window.setOtherView = (patch) => setOtherView((current) => ({ ...current, ...patch }));
  return <>
    <style>{styles}</style>
    <aside id="rail">
      <header>{manifest.title}
        {manifest.header.map(({ id, label, icon, emits }) => (
          <button key={id} aria-label={label} onClick={() => emits ? show(manifest.cards[emits]) : press(id, "click")}>
            <Icon name={icon} />
          </button>
        ))}
        <Icon name="down" />
      </header>
      <section><Panel key={railVersion} {...props} invoke={railInvoke} /></section>
    </aside>
    {window.twoRails && <aside id="rail2" style={{ width: 320 }}><section><Panel {...props} view={otherView} /></section></aside>}
    {card && <article id="list">
      <header>{card.title}<span>×</span></header>
      <section><LineCard {...props} invoke={listInvoke} /></section>
    </article>}
  </>;
}

// The panel measures labels on mount to hide ones that do not fit in a bar.
async function mount() {
  document.fonts.add(await new FontFace("Inter", `url(${inter})`, { weight: "100 900" }).load());
  document.fonts.add(await new FontFace("JetBrains Mono", `url(${mono})`).load());
  createRoot(document.getElementById("root")).render(<Example />);
}

mount();
