import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createUsageSampler, readLinuxProcPass } from "../proc-usage.ts";
import { MARK, cleanUp } from "./clean-up.mjs";

/** Tests that read Linux's /proc, or this system's page size and clock tick, run only there. */
export const LINUX_ONLY = process.platform !== "linux" && "reads Linux's /proc";

const configured = new Map();
export function getconf(name) {
  if (!configured.has(name)) configured.set(name, Number(execFileSync("getconf", [name], { encoding: "utf8" })));
  return configured.get(name);
}

let stat;
/** This process's stat record: its name in brackets, and the fields after it, numbered from 3 in proc(5). */
export function ownStat() {
  if (!stat) {
    const text = readFileSync("/proc/self/stat", "utf8").trim();
    stat = { name: text.slice(text.indexOf("("), text.lastIndexOf(")") + 1), fields: text.slice(text.lastIndexOf(")") + 2).split(" ") };
  }
  return stat;
}

/** The bytes the program that does a placed run's work holds, far more than the programs keeping its place do. */
export const RUNNER_BYTES = 256 * 1024 * 1024;

/**
 * Real programs in the shape an app test keeps a place in: a runner does the work, and below it, in a group of its own
 * led by the line's program, a `sh` script with the name of Infinitary's helper waits with the runner's number. `hold`
 * is what the app saves for such a run. Each waits on a pipe from the one above, so all end with the runner.
 */
export async function placedByHelper(t, { id = "a", busy = true } = {}) {
  const folder = await mkdtemp(join(tmpdir(), `queue-placed-${MARK}-`));
  cleanUp(t, () => rm(folder, { recursive: true, force: true }));
  const script = join(folder, "heavy-run-hold.sh");
  await writeFile(script, "read -r _\n");
  const gate = `const [script, runner] = process.argv.slice(1);
    // Started by naming the shell, as the app starts it: a script run by its own name carries that name, not sh.
    const helper = require("node:child_process").spawn("/bin/sh", [script, runner], { stdio: "inherit" });
    console.log(process.pid, helper.pid);`;
  const work = `const [script, gate] = process.argv.slice(1);
    const held = Buffer.alloc(${RUNNER_BYTES}, 1);
    require("node:child_process").spawn(process.execPath, ["-e", gate, script, String(process.pid)], { detached: true, stdio: ["pipe", "inherit", "inherit"] });
    setInterval(() => { held[0]++; const until = Date.now() + ${busy ? 30 : 0}; while (Date.now() < until) {} }, 50);`;
  const runner = spawn(process.execPath, ["-e", work, script, gate], { stdio: ["ignore", "pipe", "inherit"] });
  cleanUp(t, () => runner.kill("SIGKILL"));
  const { value } = await createInterface({ input: runner.stdout })[Symbol.asyncIterator]().next();
  const [leader, helper] = value.split(" ").map(Number);
  const started = (pid) => {
    const text = readFileSync(`/proc/${pid}/stat`, "utf8");
    return `linux:${text.slice(text.lastIndexOf(")") + 2).split(" ")[19]}`;
  };
  const at = Date.now();
  return {
    runner: runner.pid,
    hold: {
      id, taskId: "MILL-1", joined: at, admitted: at, state: "running", demand: { cpu: 2, memoryBytes: 1024 ** 3 },
      pid: leader, started: started(leader), launch: { pid: helper, started: started(helper) },
    },
  };
}

/*
 * A small Linux: programs use CPU, start others, end, are collected and change group, and the scan reads them through
 * the same /proc files, in this system's own stat format. Memory is one page for each program. Time stands still while
 * a scan reads, so what a program does between two reads of one scan (`during`) has no time of its own. Beside
 * the counters it keeps each run's own account, which the scan never sees. `used` is the CPU its programs really used: a
 * program is its starter's run's, unless it leads a held group or a scan has read it in one it joined, and no run's once
 * it lost its parent before any scan read the two. `unread` is the part of that whose program left the run before any
 * scan did. `unclear` counts the times a scan cannot tell what the run used: CPU left it without one of its programs
 * collecting it, a program joined it or left it for another run, or another run's CPU came into it, or may have for all
 * that shows, as when that run's program ended after its parent did.
 * A program has this process's name and no command line unless it is started with its own; `asked` lists every path
 * read, and what the sampler reads to find a run's named program is not a scan's read.
 */
export function smallLinux({ newestFirst = false } = {}) {
  const hz = getconf("CLK_TCK");
  const { name, fields } = ownStat();
  const ticks = (ms) => Math.round((ms * hz) / 1000);
  const own = (from, to) => fields.slice(from - 3, to - 2).join(" ");
  // The fields a program does not set, by their numbers in proc(5): 6 to 9, 12 and 13, 18 to 21, 23, and 25 on.
  const [ownTerminal, ownMajor, ownThreads, ownSize, ownRest] = [own(6, 9), own(12, 13), own(18, 21), own(23, 23), own(25, fields.length + 2)];
  const programs = new Map();
  const used = {};
  const unread = {};
  const unclear = {};
  const holds = [];
  const asked = [];
  let time = 10_000;
  let nextPid = 100;
  let reads = 0;
  let scans = 0;
  let during = [];
  const living = (p) => p && programs.get(p.pid) === p && !p.ended;
  const openHolds = () => holds.filter((held) => living(programs.get(held.pid)));
  const inHeldGroup = (p) => holds.some((held) => held.pid === p.group);
  const blur = (run) => run && unclear[run]++;
  const detach = (p) => {
    if (p.run) unread[p.run] += p.ownMs + p.collectedMs;
    p.run = undefined;
  };
  /** Ends for good with none of its run's programs collecting it. */
  const leaveUncollected = (p) => {
    programs.delete(p.pid);
    blur(p.run);
    if (p.leftBy !== p.run) blur(p.leftBy);
    if (!p.known) detach(p);
  };
  const find = (path) => {
    const p = programs.get(Number(path.split("/")[2]));
    if (!p) throw Object.assign(new Error(`${path} is gone`), { code: "ENOENT" });
    return p;
  };
  const record = (p) => `${p.pid} ${p.name ? `(${p.name})` : name} ${p.ended ? "Z" : "S"} ${p.parent} ${p.group} ${ownTerminal} `
    + `${p.faults} ${p.collectedFaults} ${ownMajor} ${ticks(p.ownMs)} 0 ${ticks(p.collectedMs)} 0 ${ownThreads} ${ticks(p.bornMs)} `
    + `${ownSize} ${p.ended ? 0 : 1} ${ownRest}\n`;
  const linux = {
    asked,
    /** Saves a run's first program, as the app does once it has seen it. */
    launch(run, p) {
      holds.find((held) => held.id === run).launch = { pid: p.pid, started: `linux:${ticks(p.bornMs)}` };
    },
    /** Each run's account so far. */
    account: () => ({ used: { ...used }, unread: { ...unread }, unclear: { ...unclear } }),
    advance: (ms) => (time += ms),
    /** `during` is what happens inside the next scan: [before which of its reads, what], in order. */
    scan(happens = []) {
      scans++;
      reads = 0;
      during = [...happens];
    },
    /** How much of it has not happened, as the scan made fewer reads. */
    waiting: () => during.length,
    start(parent, { group, oldMs = 0, hold, pid = nextPid++, name, argv } = {}) {
      const p = { pid, parent: parent?.pid ?? 1, group: group ?? parent?.group ?? pid, bornMs: time, ownMs: oldMs, collectedMs: 0, faults: 100, collectedFaults: 0, run: parent?.run, name, argv };
      if (group === "own") p.group = pid;
      programs.set(pid, p);
      if (hold) {
        p.run = hold;
        holds.push({ id: hold, pid, started: `linux:${ticks(p.bornMs)}` });
        used[hold] = unread[hold] = unclear[hold] = 0;
      }
      return p;
    },
    use(p, ms) {
      if (!living(p)) return;
      p.ownMs += ms;
      p.faults++;
      if (p.run) used[p.run] += ms;
    },
    join(p, leader) {
      if (!living(p) || !living(leader)) return;
      p.group = leader.pid;
      p.joins = leader.run;
      [p.run, p.joins].forEach(blur);
    },
    /** Its children go to the first program, as orphans do, which collects those that have ended. */
    end(p) {
      if (!living(p)) return;
      p.ended = true;
      if (p.parent !== 1 && holds.some((held) => held.pid === p.pid)) {
        // The app drops a run's hold with its leader, whose programs are then of the run their parents are in.
        const over = p.run;
        const parentRun = (left) => programs.get(left.parent)?.run;
        for (const left of [...programs.values()].filter((each) => each.run === over && parentRun(each) && parentRun(each) !== over)) {
          left.run = parentRun(left);
          [over, left.run].forEach(blur);
        }
      }
      for (const child of programs.values()) {
        if (child.parent !== p.pid) continue;
        child.parent = 1;
        child.leftBy = p.run;
        if (child.ended) leaveUncollected(child);
        else if (!child.known && !inHeldGroup(child)) detach(child);
      }
      if (p.parent === 1) leaveUncollected(p);
    },
    /** Ends under a parent that ignores its children's end, as one may ask Linux to: nothing collects its CPU. */
    vanish(p) {
      if (!living(p)) return;
      linux.end(p);
      if (programs.has(p.pid)) leaveUncollected(p);
    },
    collect(p) {
      if (!living(p)) return;
      for (const child of programs.values()) {
        if (child.parent !== p.pid || !child.ended) continue;
        p.collectedMs += child.ownMs + child.collectedMs;
        p.collectedFaults += child.faults + child.collectedFaults;
        if (child.run !== p.run) [child.run, p.run].forEach(blur);
        programs.delete(child.pid);
      }
    },
    source: {
      list: async () => [...programs.keys()].sort((a, b) => (newestFirst ? b - a : a - b)).map(String),
      read: async (path) => {
        asked.push(path);
        if (path === "/proc/uptime") return `${(time / 1000).toFixed(2)} 0.00`;
        for (; during.length && during[0][0] <= reads; during.shift()) during[0][1]();
        reads++;
        const p = find(path);
        if (openHolds().some((held) => held.id === p.joins)) p.run = p.joins;
        p.joins = undefined;
        // A program is known by itself once a scan has read it in the group of a run, or together with its parent.
        p.readIn = scans;
        if (inHeldGroup(p) || programs.get(p.parent)?.readIn === scans) p.known = true;
        for (const child of programs.values()) if (child.parent === p.pid && child.readIn === scans) child.known = true;
        return record(p);
      },
      clock: () => time,
    },
    /**
     * The panel's own sampler over this Linux, answering each run's CPU in ms and its memory in pages. Its option to
     * follow the helper's line is off, as it is in the panel, until `helperRuns` or `setHelperRuns` turns it on.
     */
    sampler({ helperRuns = false } = {}) {
      const page = getconf("PAGESIZE");
      const sampler = createUsageSampler({
        platform: () => "linux",
        now: () => time,
        intervalMs: 1_000,
        readHolds: async () => openHolds(),
        readProcPass: (runPrograms) => readLinuxProcPass(linux.source, runPrograms),
        readProc: async (path) => {
          asked.push(path);
          const p = find(path);
          return path.endsWith("/cmdline") ? (p.argv ?? []).map((word) => `${word}\0`).join("") : record(p);
        },
      });
      sampler.setHelperRuns(helperRuns);
      const read = async (happens) => {
        linux.scan(happens);
        const { runs } = await sampler.sample();
        return Object.fromEntries(Object.entries(runs).map(([id, { cpu, windowMs, memoryBytes }]) =>
          [id, { usedMs: cpu === null ? null : Math.round(cpu * windowMs), pages: memoryBytes === null ? null : memoryBytes / page }]));
      };
      read.setHelperRuns = sampler.setHelperRuns;
      return read;
    },
  };
  return linux;
}
