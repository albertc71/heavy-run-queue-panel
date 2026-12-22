import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createUsageSampler, readLinuxProcPass } from "../proc-usage.ts";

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

/*
 * A small Linux: programs use CPU, start others, end, are collected and change group, and the scan reads them through
 * the same /proc files, in this system's own stat format. Memory is one page for each program. Time stands still while
 * a scan reads, so what a program does between two reads of one scan (`during`) has no time of its own. Beside
 * the counters it keeps what each run really used: a program is its starter's run's, unless it leads or joins a held
 * group.
 */
export function smallLinux({ newestFirst = false } = {}) {
  const hz = getconf("CLK_TCK");
  const { name, fields } = ownStat();
  const ticks = (ms) => Math.round((ms * hz) / 1000);
  const own = (from, to) => fields.slice(from - 3, to - 2).join(" ");
  // The fields a program does not set, by their numbers in proc(5): 6 to 13, 18 to 21, 23, and 25 on.
  const [ownTerminal, ownThreads, ownSize, ownRest] = [own(6, 13), own(18, 21), own(23, 23), own(25, fields.length + 2)];
  const programs = new Map();
  const used = {};
  const holds = [];
  let time = 10_000;
  let nextPid = 100;
  let reads = 0;
  let during = [];
  const living = (p) => p && programs.get(p.pid) === p && !p.ended;
  const linux = {
    used,
    advance: (ms) => (time += ms),
    /** `during` is what happens inside the next scan: [before which of its reads, what]. */
    scan(happens = []) {
      reads = 0;
      during = [...happens];
    },
    start(parent, { group, oldMs = 0, hold, pid = nextPid++ } = {}) {
      const p = { pid, parent: parent?.pid ?? 1, group: group ?? parent?.group ?? pid, bornMs: time, ownMs: oldMs, collectedMs: 0, run: parent?.run };
      if (group === "own") p.group = pid;
      programs.set(pid, p);
      if (hold) {
        p.run = hold;
        holds.push({ id: hold, pid, started: `linux:${ticks(p.bornMs)}` });
        used[hold] = 0;
      }
      return p;
    },
    use(p, ms) {
      if (!living(p)) return;
      p.ownMs += ms;
      if (p.run) used[p.run] += ms;
    },
    join(p, leader) {
      if (!living(p)) return;
      p.group = leader.pid;
      p.run = leader.run;
    },
    leave(p) {
      if (living(p)) p.group = p.pid;
    },
    /** Its children go to the first program, as orphans do, which collects those that have ended. */
    end(p) {
      if (!living(p)) return;
      p.ended = true;
      for (const child of programs.values()) {
        if (child.parent !== p.pid) continue;
        child.parent = 1;
        if (child.ended) programs.delete(child.pid);
      }
      if (p.parent === 1) programs.delete(p.pid);
    },
    /** Ends under a parent that ignores its children's end, as one may ask Linux to: nothing collects its CPU. */
    vanish(p) {
      linux.end(p);
      programs.delete(p.pid);
    },
    collect(p) {
      if (!living(p)) return;
      for (const child of programs.values()) {
        if (child.parent !== p.pid || !child.ended) continue;
        p.collectedMs += child.ownMs + child.collectedMs;
        programs.delete(child.pid);
      }
    },
    source: {
      list: async () => [...programs.keys()].sort((a, b) => (newestFirst ? b - a : a - b)).map(String),
      read: async (path) => {
        if (path === "/proc/uptime") return `${(time / 1000).toFixed(2)} 0.00`;
        for (; during.length && during[0][0] <= reads; during.shift()) during[0][1]();
        reads++;
        const p = programs.get(Number(path.split("/")[2]));
        if (!p) throw Object.assign(new Error(`${path} is gone`), { code: "ENOENT" });
        return `${p.pid} ${name} ${p.ended ? "Z" : "S"} ${p.parent} ${p.group} ${ownTerminal} ${ticks(p.ownMs)} 0 `
          + `${ticks(p.collectedMs)} 0 ${ownThreads} ${ticks(p.bornMs)} ${ownSize} ${p.ended ? 0 : 1} ${ownRest}\n`;
      },
      clock: () => time,
    },
    /** The panel's own sampler over this Linux, answering each run's CPU in ms and its memory in pages. */
    sampler() {
      const page = getconf("PAGESIZE");
      const sampler = createUsageSampler({
        platform: () => "linux",
        now: () => time,
        intervalMs: 1_000,
        readHolds: async () => holds.filter((held) => programs.get(held.pid)?.ended === undefined && programs.has(held.pid)),
        readProcPass: (runPrograms) => readLinuxProcPass(linux.source, runPrograms),
      });
      return async (happens) => {
        linux.scan(happens);
        const { runs } = await sampler.sample();
        return Object.fromEntries(Object.entries(runs).map(([id, { cpu, windowMs, memoryBytes }]) =>
          [id, { usedMs: cpu === null ? null : Math.round(cpu * windowMs), pages: memoryBytes === null ? null : memoryBytes / page }]));
      };
    },
  };
  return linux;
}
