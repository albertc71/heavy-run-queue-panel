// What each running run uses on Windows. Infinitary puts every run in a Windows job of its own and names the job after
// the number and start time of the run's first program. Its log names no program, so a run is matched to its job by time
// alone. Neither a command line nor Infinitary's saved queue is read.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { SEND_EVERY_MS, USE_WINDOW_MS } from "../paired.ts";
import { system } from "./windows.mjs";

/**
 * Answers each line with every job Infinitary keeps in this sign-in: `{"<number>-<start>":[ticks, bytes, [jobs begun
 * inside it], last time it was not there yet, first time it was, start of the oldest program in it but the first]}`. Ticks are 100 ns of processor time, with ended
 * programs counted. A job that cannot be read stays listed with nulls, since a missing one could give its run another's
 * figures. Between answers it looks for new names ten times a second: Windows keeps no time for when a job was made, and
 * the closer it is known, the fewer jobs could be a run's. The numbers are 64-bit Windows' own layouts.
 */
const SCRIPT = String.raw`$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.ComponentModel; using System.Diagnostics; using System.Runtime.InteropServices; using System.Threading;
public static class HerqJobs {
  const string Named = "Infinitary-group-";
  const int MoreEntries = 0x105, NotFound = 2, MoreData = 234, TooSmall = unchecked((int)0xC0000004);
  [StructLayout(LayoutKind.Sequential)] struct Words { public ushort Length, Room; public IntPtr At; }
  [StructLayout(LayoutKind.Sequential)] struct Place { public int Length; public IntPtr Root, Name; public uint Attributes; public IntPtr Security, Quality; }
  [DllImport("ntdll.dll")] static extern int NtOpenDirectoryObject(out IntPtr folder, uint access, ref Place place);
  [DllImport("ntdll.dll")] static extern int NtQueryDirectoryObject(IntPtr folder, IntPtr buffer, int size, bool single, bool restart, ref uint next, out uint used);
  [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int kind, IntPtr buffer, int size, out int needed);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr OpenJobObjectW(uint access, bool inherit, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, byte[] info, int size, IntPtr used);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  static IntPtr folder;
  static readonly object looking = new object();
  static Dictionary<string, long[]> since = new Dictionary<string, long[]>();
  static long lookedAt;

  static void Open() {
    if (IntPtr.Size != 8) throw new PlatformNotSupportedException();
    string path = "\\Sessions\\" + Process.GetCurrentProcess().SessionId + "\\BaseNamedObjects";
    Words words = new Words { Length = (ushort)(path.Length * 2), Room = (ushort)(path.Length * 2 + 2), At = Marshal.StringToHGlobalUni(path) };
    IntPtr name = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(Words)));
    Marshal.StructureToPtr(words, name, false);
    Place place = new Place { Length = Marshal.SizeOf(typeof(Place)), Name = name, Attributes = 0x40 };
    int status = NtOpenDirectoryObject(out folder, 1, ref place);
    Marshal.FreeHGlobal(name); Marshal.FreeHGlobal(words.At);
    if (status != 0) throw new Win32Exception("The names could not be opened: " + status);
  }

  // All in one call: between two, a new name could move another out of sight.
  static List<string> Names() {
    for (int size = 1 << 20; ; size *= 2) {
      IntPtr buffer = Marshal.AllocHGlobal(size);
      try {
        uint next = 0, used;
        int status = NtQueryDirectoryObject(folder, buffer, size, false, true, ref next, out used);
        if (status == MoreEntries && size < 1 << 26) continue;
        if (status != 0) throw new Win32Exception("The names could not be read: " + status);
        List<string> names = new List<string>();
        for (int at = 0; Marshal.ReadIntPtr(buffer, at + 8) != IntPtr.Zero; at += 32) {
          string name = Marshal.PtrToStringUni(Marshal.ReadIntPtr(buffer, at + 8), (ushort)Marshal.ReadInt16(buffer, at) / 2);
          if (name.StartsWith(Named, StringComparison.Ordinal)) names.Add(name.Substring(Named.Length));
        }
        return names;
      } finally { Marshal.FreeHGlobal(buffer); }
    }
  }

  static long Now() { return (DateTime.UtcNow.Ticks - 621355968000000000L) / 10000; }

  // When each job was last not there and first there, in milliseconds since 1970. The first is 0 for what the first look found.
  static Dictionary<string, long[]> Look() {
    lock (looking) {
      long begun = Now();
      List<string> names = Names();
      long at = Now();
      Dictionary<string, long[]> found = new Dictionary<string, long[]>();
      foreach (string key in names) { long[] known; found[key] = since.TryGetValue(key, out known) ? known : new long[] { lookedAt, at }; }
      since = found; lookedAt = begun;
      return found;
    }
  }

  static void Watch() { while (true) { Thread.Sleep(100); Look(); } }

  static long[] Programs(IntPtr job) {
    for (int count = 256; count < 1 << 20; count *= 4) {
      byte[] list = new byte[8 + 8 * count];
      if (!QueryInformationJobObject(job, 3, list, list.Length, IntPtr.Zero)) {
        if (Marshal.GetLastWin32Error() == MoreData) continue;
        return null;
      }
      long[] programs = new long[BitConverter.ToInt32(list, 4)];
      Buffer.BlockCopy(list, 8, programs, 0, 8 * programs.Length);
      return programs;
    }
    return null;
  }

  // Each program's start time and the memory it holds, by its number.
  static Dictionary<long, long[]> Table() {
    for (int size = 1 << 20; ; size *= 2) {
      IntPtr buffer = Marshal.AllocHGlobal(size);
      try {
        int needed, status = NtQuerySystemInformation(5, buffer, size, out needed);
        if (status == TooSmall && size < 1 << 28) continue;
        if (status != 0) throw new Win32Exception("The programs could not be read: " + status);
        Dictionary<long, long[]> table = new Dictionary<long, long[]>();
        for (int at = 0; ; ) {
          table[Marshal.ReadInt64(buffer, at + 0x50)] = new long[] { Marshal.ReadInt64(buffer, at + 0x20), Marshal.ReadInt64(buffer, at + 0x90) };
          int step = Marshal.ReadInt32(buffer, at);
          if (step == 0) return table;
          at += step;
        }
      } finally { Marshal.FreeHGlobal(buffer); }
    }
  }

  public static string Read() {
    if (folder == IntPtr.Zero) { Open(); Look(); new Thread(Watch) { IsBackground = true }.Start(); }
    Dictionary<string, long[]> times = Look();
    Dictionary<string, long[]> programs = new Dictionary<string, long[]>();
    Dictionary<string, long> ticks = new Dictionary<string, long>();
    Dictionary<long, string> leaders = new Dictionary<long, string>();
    foreach (string key in times.Keys) {
      IntPtr job = OpenJobObjectW(4, false, "Local\\" + Named + key);
      if (job == IntPtr.Zero && Marshal.GetLastWin32Error() == NotFound) continue;
      byte[] spent = new byte[48];
      bool read = job != IntPtr.Zero && QueryInformationJobObject(job, 1, spent, spent.Length, IntPtr.Zero);
      programs[key] = read ? Programs(job) : null;
      ticks[key] = BitConverter.ToInt64(spent, 0) + BitConverter.ToInt64(spent, 8);
      if (job != IntPtr.Zero) CloseHandle(job);
    }
    Dictionary<long, long[]> table = Table();
    foreach (string key in programs.Keys) {
      string[] parts = key.Split('-'); long number, start; long[] row;
      if (parts.Length == 2 && long.TryParse(parts[0], out number) && long.TryParse(parts[1], out start) && table.TryGetValue(number, out row) && row[0] == start) leaders[number] = key;
    }
    List<string> all = new List<string>();
    foreach (string key in programs.Keys) {
      string when = "," + (times[key][0] == 0 ? "null" : times[key][0].ToString()) + "," + times[key][1] + ",";
      if (programs[key] == null) { all.Add("\"" + key + "\":[null,null,[]" + when + "null]"); continue; }
      long bytes = 0, oldest = long.MaxValue; List<string> inside = new List<string>();
      foreach (long number in programs[key]) {
        long[] row; string leads;
        if (table.TryGetValue(number, out row)) { bytes += row[1]; if (!key.StartsWith(number + "-", StringComparison.Ordinal)) oldest = Math.Min(oldest, row[0]); }
        if (leaders.TryGetValue(number, out leads) && leads != key) inside.Add("\"" + leads + "\"");
      }
      all.Add("\"" + key + "\":[" + ticks[key] + "," + bytes + ",[" + string.Join(",", inside.ToArray()) + "]" + when + (oldest == long.MaxValue ? "null" : (oldest / 10000 - 11644473600000L).ToString()) + "]");
    }
    return "{" + string.Join(",", all.ToArray()) + "}";
  }
}
'@
while ($null -ne [Console]::In.ReadLine()) { [Console]::Out.WriteLine([HerqJobs]::Read()) }`;

/** PowerShell's first start after Windows' own can take many seconds. */
const ANSWER_WITHIN_MS = 60_000;
/** Where a policy forbids the script, starting it again and again would only cost processor time. */
const RESTART_AFTER_MS = 60_000;

/** One PowerShell for all readings, since starting it costs far more than a reading. It ends when this process does. */
export function createJobReader() {
  let child;
  let answer = () => {};
  let restartAt = 0;
  const start = () => {
    // Set before the start too, which throws where Windows refuses it outright.
    restartAt = performance.now() + RESTART_AFTER_MS;
    const started = spawn(system("WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", SCRIPT],
      { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    const end = () => {
      if (child !== started) return;
      child = undefined;
      restartAt = performance.now() + RESTART_AFTER_MS;
      answer(null);
    };
    started.on("error", end);
    started.on("close", end);
    started.stdin.on("error", () => started.kill());
    createInterface({ input: started.stdout }).on("line", (line) => {
      try {
        answer(JSON.parse(line));
      } catch {
        started.kill();
      }
    });
    return started;
  };
  return {
    /** Infinitary's jobs now, or null when they cannot be read. Rejects when PowerShell cannot be started. One call at a time. */
    list: () => new Promise((resolve) => {
      if (!child && performance.now() < restartAt) return resolve(null);
      child ??= start();
      const asked = child;
      const timer = setTimeout(() => asked.kill(), ANSWER_WITHIN_MS);
      answer = (jobs) => { clearTimeout(timer); resolve(jobs); };
      child.stdin.write("\n");
    }),
    close() {
      const ending = child;
      child = undefined;
      answer(null);
      ending?.kill();
    },
  };
}

/** Changes closer together than this share one reading, as on the other systems: a short span says little of the CPU. */
const REUSE_MS = SEND_EVERY_MS * 3 / 4;
/** A slow first answer holds back the queue for at most this long, and counts for the next message. */
const HOLD_MESSAGE_MS = 1_000;
/** Infinitary looks for ended runs every 2 seconds, so one that still runs in the log this much later did run then. */
const LOG_LAG_MS = 4_000;
/**
 * Infinitary makes a run's job, saves its queue and writes the run's first line in one step, so the job comes before the line by a save.
 * A save that takes longer than this could leave the run with a shell's job for its own, so the limit is far above the usual.
 */
const JOB_TO_LINE_MS = 5_000;
/**
 * For a job that was there before the first listing: without a limit, every old shell could be a run's. Until its first
 * line a run's job holds its first program and one ask at a time, which ends within this time, and what it runs starts
 * later. A shell's command starts with the shell. The first program's own age says nothing, as a run can go unanswered for long.
 */
const ASK_MS = 2 * 60_000;
/** The PowerShell ends once Infinitary has not run, and no run was listed, for this long. */
const IDLE_MS = 5 * 60_000;
const TICKS_PER_MS = 10_000;
const FILETIME_EPOCH_MS = 11_644_473_600_000n;

const isJob = (key) => /^\d+-\d+$/.test(key);
const bornAt = (key) => Number(BigInt(key.split("-")[1]) / BigInt(TICKS_PER_MS) - FILETIME_EPOCH_MS);

/** Whether every one of these lists can give a key that no other gives. */
function eachHasOne(lists) {
  const giver = new Map();
  const give = (keys, tried) => keys.some((key) => {
    if (tried.has(key)) return false;
    tried.add(key);
    if (giver.has(key) && !give(giver.get(key), tried)) return false;
    giver.set(key, keys);
    return true;
  });
  return lists.every((keys) => give(keys, new Set()));
}

/**
 * What runs use, from the jobs `reader` lists. A run gets a job only when it has the same one in every way to give each
 * run a job of its own: of two that started at one moment, neither has a reading until it can be told which is which.
 */
export function createWindowsUse({ reader = createJobReader(), now = Date.now, clock = () => performance.now() } = {}) {
  /** The last two answers. */
  let lists = [];
  /** The job of each run that was matched. */
  let own = new Map();
  let asking;
  let askedClock = -Infinity;
  let busyClock = clock();

  async function ask() {
    askedClock = clock();
    const askedAt = now();
    const listed = await reader.list();
    if (!listed) return;
    const listedJobs = Object.fromEntries(Object.entries(listed).filter(([key]) => isJob(key)));
    lists = [...lists.slice(-1), { askedAt, at: now(), clock: clock(), jobs: listedJobs }];
  }

  function match(runs, startedAt, loggedAt) {
    const list = lists.findLast(({ at }) => at <= loggedAt - LOG_LAG_MS);
    if (!list) return;
    // A run in the log now was running when this list was made, so its job is in it.
    const taken = new Set(own.values());
    /** The jobs that could be each run's, for the runs that have none yet. One without any has ended, and its last line was lost. */
    const mayBe = new Map(runs.flatMap(({ id }) => {
      const line = startedAt.get(id);
      if (own.has(id) || line === undefined || line > list.askedAt) return [];
      const keys = Object.entries(list.jobs).filter(([key, [, , inside, absentAt, seenAt, oldestOther]]) => !taken.has(key) && bornAt(key) <= line
        && (absentAt === null ? oldestOther === null || oldestOther >= line - ASK_MS : absentAt <= line) && seenAt >= line - JOB_TO_LINE_MS
        // Whatever a run starts begins after its first line, so a job around an older one is the shell that started it.
        && !inside.some((other) => bornAt(other) <= line)).map(([key]) => key);
      return keys.length ? [[id, keys]] : [];
    }));
    const found = [...mayBe].flatMap(([id, keys]) => {
      const others = [...mayBe].flatMap(([other, theirs]) => other === id ? [] : [theirs]);
      const left = keys.filter((key) => eachHasOne(others.map((theirs) => theirs.filter((other) => other !== key))));
      return left.length === 1 ? [[id, left[0]]] : [];
    });
    for (const [id, key] of found) own.set(id, key);
  }

  return {
    /**
     * `startedAt` is the time of each run's first line in the log, and `loggedAt` when the log was read. While
     * Infinitary does not run its log says nothing of what ended, so no run is matched then.
     */
    async sample({ runs, startedAt, loggedAt, verified }) {
      own = new Map([...own].filter(([id]) => runs.some((run) => run.id === id)));
      if (verified || runs.length) busyClock = clock();
      else {
        if (clock() - busyClock > IDLE_MS) reader.close();
        return undefined;
      }
      if (verified) match(runs, startedAt, loggedAt);
      // Also without a run, since what was there before a run starts cannot be that run. A failed listing means no reading, never
      // a stopped queue.
      if (!asking && clock() - askedClock >= REUSE_MS) asking = ask().catch(() => {}).finally(() => { asking = undefined; });
      if (!runs.length) return undefined;
      if (asking) {
        const stop = new AbortController();
        await Promise.race([asking, wait(HOLD_MESSAGE_MS, undefined, { signal: stop.signal }).catch(() => {})]);
        stop.abort();
      }
      const list = lists.at(-1);
      if (!list || clock() - list.clock > USE_WINDOW_MS) return undefined;
      const before = lists.length > 1 ? lists[0] : undefined;
      const spanMs = before ? list.clock - before.clock : 0;
      const readings = runs.flatMap(({ id }) => {
        const [ticks, memoryBytes] = list.jobs[own.get(id)] ?? [];
        if (memoryBytes === undefined) return [];
        const spent = ticks - before?.jobs[own.get(id)]?.[0];
        const known = ticks !== null && spent >= 0 && spanMs > 0 && spanMs <= USE_WINDOW_MS;
        return [[id, { cpu: known ? Math.round(spent / TICKS_PER_MS / spanMs * 100) / 100 : null, windowMs: known ? Math.round(spanMs) : null, memoryBytes }]];
      });
      return { at: list.at, supported: true, runs: Object.fromEntries(readings), history: {} };
    },
    close: () => reader.close(),
  };
}
