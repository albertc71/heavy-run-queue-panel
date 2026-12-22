import assert from "node:assert/strict";
import { appendFile, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LogQueue, createLogReader } from "../helper/log-queue.mjs";
import { GB, MIN, admit, exited, lapse, release, text, wait } from "./journal-fixtures.mjs";

// Formal verification rules (a Windows computer's queue, rebuilt from Infinitary's log). Each comes from the accepted
// plan's words: rebuild the runs, check them against the running and ahead numbers, say incomplete when they disagree or
// a trim drops an active start, never an empty queue. Each runs the project's real code over every order of steps up to
// the bound its test states.
//   1. Whole log: a queue called whole lists exactly the runs Infinitary holds, with the times they joined and ended.
//   2. A log that starts part-way: a queue called whole lists every running run and nothing that left. Missing can only
//      be a run that has waited since before the log's first line and that no later line names.
//   3. One lost line, whichever: a queue is not called whole when a line counts another number of running runs than are
//      listed, or more or fewer runs ahead of a new one than the listed waiting runs that go before it. Infinitary does
//      not count a run whose start lapsed until that run asks again, so here it goes before nobody until a line names it.
//   4. Trims: a reader that follows the log lists the same runs, and calls them whole at the same moments, as if the log
//      had never been trimmed.

const START = Date.parse("2026-01-15T12:00:00.000Z");
/** Room for the large run alone, or for two or three smaller ones. */
const ROOM_GB = 8;
/** Three tasks. Two runs of one size take each other's places, and the small run can pass the large one. */
const ASKS = [{ task: "APP-1", gb: 4 }, { task: "APP-1", gb: 4 }, { task: "APP-2", gb: 6 }, { task: "APP-3", gb: 2 }];

/**
 * A small stand-in for Infinitary's line, written from how it decides: the task whose runs hold less memory goes first,
 * then who joined first. The first that finds no room is named as blocked, once, and smaller runs may pass it. A run
 * that leaves while it waits keeps its place for 2 minutes, for the next run of its task and size. A start that nobody
 * collects for 2 minutes lapses: the run is back in its place, but out of the order until it asks again, which no line
 * tells.
 */
class Line {
  held = [];
  lines = [];
  /** What is held once each line is written: a reader can come between two lines of one step. */
  after = [];
  now = START;
  joinedCount = 0;
  places = [];
  named;

  live(task) { return this.held.filter((run) => run.state === "running" && !run.exitedAt && (!task || run.task === task)); }
  using(task) { return this.live(task).reduce((sum, run) => sum + run.gb, 0); }
  ranked() {
    return this.held.filter((run) => run.state === "waiting" && !run.lapsed).sort((a, b) => this.using(a.task) - this.using(b.task) || a.joined - b.joined);
  }

  write(line) {
    this.lines.push(line);
    this.after.push(this.held.map((run) => ({ ...run })));
  }

  pass() {
    let first;
    for (const run of this.ranked()) {
      const line = { ...admit(run.id, run.task, this.now, run.gb), running: this.live().length };
      if (this.using() + run.gb <= ROOM_GB && (!first || this.using(run.task) <= this.using(first.task))) {
        run.state = "running";
        this.write(line);
      } else if (!first) {
        first = run;
        if (this.named !== run.id) this.write({ ...line, event: "blocked", basis: undefined });
      }
    }
    this.named = first?.id;
  }

  steps() {
    const all = [];
    if (this.joinedCount < 4) ASKS.forEach((_, slot) => { if (!this.held.some((run) => run.slot === slot)) all.push(["ask", slot]); });
    for (const run of this.held) {
      if (run.state === "waiting") all.push(["leave", run.slot], ...(run.lapsed ? [["rejoin", run.slot]] : []));
      else all.push(...(run.exitedAt ? [] : [["exit", run.slot]]), ["lapse", run.slot], ["end", run.slot]);
    }
    return all;
  }

  take([step, slot]) {
    this.now += step === "lapse" ? 2 * MIN : 1_000;
    const run = this.held.find((each) => each.slot === slot);
    if (step === "ask") {
      const { task, gb } = ASKS[slot];
      const [place] = this.places.filter((left) => left.task === task && left.gb === gb && this.now - left.at < 2 * MIN).sort((a, b) => a.joined - b.joined);
      this.places = this.places.filter((left) => left !== place);
      const joining = { id: `h${this.joinedCount++}`, slot, task, gb, state: "waiting", joined: place?.joined ?? this.now };
      this.held.push(joining);
      this.write({
        ...wait(joining.id, task, this.now, gb), ahead: this.ranked().indexOf(joining),
        ...(place ? { why: "it took back the place its earlier wait kept" } : {}),
      });
    } else if (step === "exit") {
      run.exitedAt = this.now;
      this.write(exited(run.id, run.task, this.now, GB, run.gb));
    } else if (step === "lapse") {
      Object.assign(run, { state: "waiting", lapsed: true, exitedAt: undefined });
      this.write(lapse(run.id, run.task, this.now, run.gb));
    } else if (step === "rejoin") {
      run.lapsed = false;
    } else {
      this.held = this.held.filter((other) => other !== run);
      if (step === "leave") this.places.push({ ...run, at: this.now });
      const why = "its process group ended";
      this.write({ ...release(run.id, run.task, this.now, undefined, run.gb), why: step === "leave" ? `it left the line: ${why}` : why });
    }
    this.pass();
  }
}

/** How many of the listed runs Infinitary's order puts before `joining`: `Line.ranked`'s rule, on what the queue tells. */
function listedBefore(runs, joining, lapsed) {
  const using = (task) => running(runs).filter((run) => run.taskId === task).reduce((sum, run) => sum + run.demand.memoryBytes, 0);
  return runs.filter((run) => run.state === "waiting" && run.id !== joining.id && !lapsed.has(run.id)
    && (using(run.taskId) - using(joining.taskId) || run.joined - joining.joined) <= 0).length;
}

const told = ({ id, task, state, joined, exitedAt }) => `${id} ${task} ${state} ${joined} ${exitedAt ?? ""}`;
const names = (runs) => runs.map((run) => told({ ...run, task: run.taskId ?? run.task })).sort();
const running = (runs) => runs.filter((run) => run.state === "running" && run.exitedAt === undefined);

/** Every order of `length` steps: its lines, what is held after each line, and each step's time and the lines so far. */
function* orders(length, taken = []) {
  const line = new Line();
  const steps = taken.map((step) => {
    line.take(step);
    return { until: line.lines.length, now: line.now };
  });
  if (taken.length === length) yield { taken, lines: line.lines, after: line.after, steps };
  else for (const step of line.steps()) yield* orders(length, [...taken, step]);
}
const factsOf = (taken, rest) => `${taken.map((step) => step.join(" ")).join(", ")}; ${rest}`;

test("1 and 2: a queue called whole lists the runs that are held, on every log of 6 steps from every line on", (t) => {
  let logs = 0;
  let whole = 0;
  let seen = 0;
  let missed = 0;
  for (const { taken, lines, after } of orders(6)) {
    logs++;
    for (let from = 0; from < lines.length; from++) {
      const queue = new LogQueue(from === 0);
      const named = new Set();
      for (let next = from; next < lines.length; next++) {
        queue.apply(lines[next]);
        named.add(lines[next].hold);
        seen++;
        if (!queue.whole()) continue;
        whole++;
        const held = after[next];
        const facts = factsOf(taken, `from line ${from}, after line ${next + 1}`);
        const runs = queue.runs();
        if (from === 0) {
          assert.deepEqual(names(runs), names(held), facts);
          continue;
        }
        assert.deepEqual(running(runs).map(({ id }) => id).sort(), running(held).map(({ id }) => id).sort(), facts);
        const known = new Set(runs.map(({ id }) => id));
        assert.ok(runs.every(({ id }) => held.some((run) => run.id === id)), facts);
        for (const run of held.filter(({ id }) => !known.has(id))) {
          assert.ok(lines.findIndex(({ hold }) => hold === run.id) < from && !named.has(run.id), `${facts}: ${run.id} is missing`);
          missed++;
        }
      }
    }
  }
  t.diagnostic(`${logs} logs, ${seen} queues, ${whole} called whole, ${missed} runs missing that waited since before the log`);
  assert.ok(whole > 10_000 && whole < seen);
});

test("3: whichever line is lost, a queue whose runs differ from the line's numbers is not whole, on every log of 6 steps", (t) => {
  let cases = 0;
  const other = { running: 0, "more ahead": 0, "fewer ahead": 0 };
  for (const { taken, lines } of orders(6)) for (let lost = 0; lost < lines.length; lost++) {
    const queue = new LogQueue(true);
    const lapsed = new Set();
    lines.forEach((line, index) => {
      if (index === lost) return;
      queue.apply(line);
      if (line.event === "lapse") lapsed.add(line.hold);
      else lapsed.delete(line.hold);
      if (index < lost || (line.running ?? line.ahead) === undefined) return;
      cases++;
      const runs = queue.runs();
      let differs;
      if (line.event === "wait") {
        const before = listedBefore(runs, runs.find(({ id }) => id === line.hold), lapsed);
        if (line.ahead !== before) differs = line.ahead > before ? "more ahead" : "fewer ahead";
      // A line that starts a run counts those before it.
      } else if (running(runs).length !== line.running + (line.event === "admit" ? 1 : 0)) differs = "running";
      if (!differs) return;
      other[differs]++;
      assert.ok(!queue.whole(), factsOf(taken, `without line ${lost}, at line ${index}: ${differs}`));
    });
  }
  t.diagnostic(`${cases} numbers after a lost line; other than the runs listed: ${JSON.stringify(other)}`);
  assert.ok(Object.values(other).every((count) => count > 0), JSON.stringify(other));
});

test("4: a reader that follows a log through a trim tells the same as without the trim, on every log of 4 steps", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "queue-trims-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  // A quiet log is settled against the clock, so the reader is told each step's time.
  const same = ({ state, runs }) => ({ state, runs: names(runs) });
  const one = async ({ taken, lines, steps }, name) => {
    for (let trimmed = 0; trimmed < steps.length; trimmed++) for (const early of [false, true]) {
      const paths = [join(folder, `${name}.${trimmed}.${early}.kept`), join(folder, `${name}.${trimmed}.${early}.trimmed`)];
      const [kept, cut] = paths.map((path) => createLogReader(path));
      let written = 0;
      for (const [index, { until, now }] of steps.entries()) {
        const added = lines.slice(written, until);
        for (const path of paths) await appendFile(path, text(...added));
        written = until;
        if (index === trimmed) {
          // Infinitary trims right after it adds a line. The reader may not have seen that step's lines yet.
          if (!early) await cut(true, now);
          const from = Math.max(0, until - added.length - (early ? 1 : 0));
          await writeFile(`${paths[1]}.tmp`, text(...lines.slice(from, until)));
          await rename(`${paths[1]}.tmp`, paths[1]);
        }
        assert.deepEqual(same(await cut(true, now)), same(await kept(true, now)), factsOf(taken, `trimmed at step ${trimmed + 1}${early ? ", unread" : ""}, read at step ${index + 1}`));
      }
      for (const path of paths) await rm(path);
    }
  };
  const all = [...orders(4)];
  for (let next = 0; next < all.length; next += 16) await Promise.all(all.slice(next, next + 16).map((order, index) => one(order, `${next + index}`)));
  t.diagnostic(`${all.length} logs, each trimmed at 4 steps, before and after the reader saw that step`);
});
