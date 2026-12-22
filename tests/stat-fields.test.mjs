import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readLinuxProcPass } from "../proc-usage.ts";

// Linux process identity and counters come from fixed stat field numbers, not the command name or trailing fields.
test("bounded stat extraction across command names, separators, states and missing fields", {
  skip: process.platform !== "linux" && "requires Linux procfs and getconf",
}, async () => {
  const own = readFileSync("/proc/self/stat", "utf8");
  const tail = own.slice(own.lastIndexOf(")") + 1).trim().split(" ");
  const scale = (key) => Number(execFileSync("getconf", [key], { encoding: "utf8" }));
  const ticks = scale("CLK_TCK");
  const page = scale("PAGESIZE");
  const cases = ["complete", "missing-rss", "bad-rss", "bad-cpu", "bad-collected", "bad-faults", "bad-group", "bad-birth", "missing-birth"];

  for (const name of ["node", "worker) (batch", "worker)\nnext"]) {
    for (const space of [" ", "\t  ", "\u00a0"]) {
      for (const state of ["S", "Z", "X"]) {
        for (const input of cases) {
          const fields = tail.slice();
          for (const [field, value] of [[3, state], [4, "619"], [5, input === "bad-group" ? "?" : "620"],
            [10, input === "bad-faults" ? "-1" : "310"], [11, "47"],
            [14, input === "bad-cpu" ? "-1" : "23"], [15, "7"],
            [16, input === "bad-collected" ? "-1" : "11"], [17, "2"], [22, input === "bad-birth" ? "?" : "00427"],
            [24, input === "bad-rss" ? "-1" : "19"]]) fields[field - 3] = value;
          if (input === "missing-rss") fields.length = 23 - 2;
          if (input === "missing-birth") fields.length = 21 - 2;
          const stat = `621 (${name})${space}${fields.join(space)}\n`;
          const pass = await readLinuxProcPass({
            list: async () => ["621"],
            read: async (path) => path === "/proc/uptime" ? "5.00 10.00\n" : stat,
            clock: () => 0,
          });
          const label = JSON.stringify({ name, space, state, input });
          if (input === "bad-group" || input === "bad-birth" || input === "missing-birth") {
            assert.deepEqual(pass, { rows: null }, label);
            continue;
          }
          const expected = { pid: 621, parent: 619, group: 620, seenAt: 0, started: "linux:00427", bornMs: 427_000 / ticks };
          if (input !== "bad-cpu" && input !== "bad-collected" && input !== "bad-faults") {
            expected.cpuMs = 30_000 / ticks;
            expected.collectedMs = 13_000 / ticks;
            expected.faults = 310;
            expected.collectedFaults = 47;
          }
          if (input !== "missing-rss" && input !== "bad-rss") expected.residentBytes = 19 * page;
          if (state !== "S") expected.exited = true;
          assert.deepEqual(pass, { rows: [expected], bootAt: 5000, began: 0, moved: [] }, label);
        }
      }
    }
  }
});
