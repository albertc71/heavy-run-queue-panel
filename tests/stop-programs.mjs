// Ends the programs of one test file, once that file has ended. See clean-up.mjs, which starts it with the file's mark.
import { readFileSync, readdirSync } from "node:fs";

const [, , mark] = process.argv;
// Any other text can be in programs of no test file: "undefined", when started without a mark, or "", which is in all.
if (!/^test-file-[0-9a-f]{12}$/.test(mark)) throw new Error("This ends the programs of one test file, and needs its mark");
const read = (pid, file) => { try { return readFileSync(`/proc/${pid}/${file}`, "utf8"); } catch { return ""; } };

/** The programs that carry the mark, and every program below one of them, whatever it carries. */
function marked() {
  const parents = new Map();
  const found = new Set();
  for (const pid of readdirSync("/proc").map(Number).filter((pid) => pid && pid !== process.pid)) {
    const stat = read(pid, "stat");
    parents.set(pid, Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]));
    if ((read(pid, "environ") + read(pid, "cmdline")).includes(mark)) found.add(pid);
  }
  for (let before = 0; before < found.size;) {
    before = found.size;
    for (const [pid, parent] of parents) if (found.has(parent)) found.add(pid);
  }
  return found;
}

// A program can start another and end between the listing and its reading, so one empty look does not say that none is
// left. The limit is for a program that even a kill does not end: this one must not stay with it.
for (let empty = 0, end = Date.now() + 30_000; empty < 3 && Date.now() < end;) {
  const found = marked();
  for (const pid of found) try { process.kill(pid, "SIGKILL"); } catch {}
  empty = found.size ? 0 : empty + 1;
  await new Promise((resolve) => setTimeout(resolve, 50));
}
