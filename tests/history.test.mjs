import assert from "node:assert/strict";
import test from "node:test";
import { withJournal } from "../journal.ts";

// Asked for as part of making the queue panel faster: the read passes over lines about other runs and tasks
// without converting or keeping them when their time is plainly sound, and that must never change what it
// says: the runs, the line count and the time from which the result may be reused. Every expected value here
// is worked out from the lines put in, never from another read.

const demand = { cpu: 3, memoryBytes: 2 ** 30 };
const now = Date.parse("2030-01-01T00:00:00.001Z");
const run = { id: "A", taskId: "K", state: "waiting", joined: now - 55_000, demand };
const running = { id: "R", taskId: "E", state: "running", joined: now - 90_000, admitted: now - 80_000, demand };
const iso = at => new Date(at).toISOString();
const line = (event, hold, taskId, at, extra) => JSON.stringify({ event, at: iso(at), hold, taskId, demand, ...extra }) + "\n";

test("converting times does not grow with the number of lines about other runs", t => {
  t.mock.method(Date, "now", () => now);
  const parse = t.mock.method(Date, "parse");
  const other = day => line("release", "Z", "M", now - day * 86_400_000);
  const conversions = each => {
    const text = other(3).repeat(each) + other(2).repeat(each) + line("wait", "A", "K", run.joined);
    parse.mock.resetCalls();
    const result = withJournal([run], text, now);
    const calls = parse.mock.callCount();
    assert.equal(result.lines, 2 * each + 1);
    assert.equal(result.stableFrom, run.joined);
    return calls;
  };
  assert.equal(conversions(300), conversions(3));
});

test("a NUL in a current name keeps every line, so joined exit keys match as before", t => {
  t.mock.method(Date, "now", () => now);
  const odd = { ...run, id: "x\0z", state: "running" };
  // Neither name on this line is current, but joined with NUL the two read the same as the run's own.
  const [result] = withJournal([odd], line("exited", "x", "z\0K", now - 20_000), now).runs;
  assert.equal(result.exitedAt, now - 20_000);
});

test("5,184 dates and times, real and impossible, keep a result reusable only when every time is sound", t => {
  t.mock.method(Date, "now", () => now);
  const other = at => JSON.stringify({ event: "wait", taskId: "M", hold: "Z", at }) + "\n";
  const lengths = { "01": 31, "02": 28, "04": 30, "05": 31, "11": 30, "12": 31 };
  const leap = ["0000", "2000", "2024"];
  const clocks = ["00:00:00.000", "00:00:00.001", "00:00:00.002", "23:59:59.999"];
  const later = "2027-05-30T12:33:00.001Z";
  let cases = 0;
  for (const year of ["0000", "0099", "1900", "2000", "2023", "2024", "2029", "2030", "9999"]) {
    for (const month of ["00", "01", "02", "04", "05", "11", "12", "13"]) {
      for (const day of ["00", "01", "27", "28", "29", "30", "31", "32"]) {
        for (const clock of [...clocks, "24:00:00.000", "12:60:00.000", "12:59:60.000", "12:00:01.12",
          "12:00:00.1234"]) {
          const length = month === "02" && leap.includes(year) ? 29 : lengths[month] ?? 0;
          const realDate = day >= "01" && Number(day) <= length;
          // The first line makes its date known, when it is one, before the time under test.
          const first = `${year}-${month}-${day}T00:00:00.000Z`;
          const tested = `${year}-${month}-${day}T${clock}Z`;
          // Times of one width sort as text, and none may be after the clock the read sees.
          const sound = realDate && clocks.includes(clock) && first <= iso(now) && tested <= iso(now);
          assert.deepEqual(withJournal([run], other(first) + other(tested) + other(later), now), {
            runs: [run],
            lines: 3,
            stableFrom: sound ? Math.max(Date.parse(first), Date.parse(tested), Date.parse(later)) : undefined,
          }, tested);
          cases++;
        }
      }
    }
  }
  assert.equal(cases, 5184);
});

// Histories of the current runs, each with what a read of it says about them.
const free = { cpu: 1, memoryBytes: 2 ** 30 };
const own = [
  {
    lines: [["wait", "A", "K", now - 55_000, { ahead: 2 }], ["blocked", "A", "K", now - 30_000, { capacity: free }]],
    waiting: { block: { at: now - 30_000, free } },
  },
  {
    // Another run of the same task asked first.
    lines: [["wait", "B", "K", now - 60_000], ["wait", "A", "K", now - 55_000, { ahead: 3 }]],
    waiting: { aheadAtJoin: 3, tries: 2, firstAsked: now - 60_000 },
  },
  {
    // That other run then started, which ends the count.
    lines: [["wait", "C", "K", now - 70_000], ["admit", "C", "K", now - 60_000], ["wait", "A", "K", now - 55_000, { ahead: 1 }]],
    waiting: { aheadAtJoin: 1 },
  },
  {
    // A later line for this hold under another task still ends its block.
    lines: [["blocked", "A", "K", now - 40_000, { capacity: free }], ["release", "A", "M", now - 35_000]],
  },
  {
    lines: [["admit", "R", "E", now - 80_000], ["exited", "R", "E", now - 45_000]],
    running: { exitedAt: now - 45_000 },
  },
];

test("20,000 histories with other runs' lines between their own say the same about the current runs", t => {
  t.mock.method(Date, "now", () => now);
  let seed = 512617;
  const below = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed * n / 4294967296);
  };
  const pick = values => values[below(values.length)];
  // None of these is a current hold or task.
  const names = ["B2", "a", "k", "AA", "Z", "x\0z", "z\0K", "a\\b", "ģ", "\u{1f682}", "", null, 13, {}, undefined];
  const sound = ["2028-02-29T23:59:59.999Z", "0000-01-01T00:00:00.000Z", "2029-11-17T22:20:59.999Z", "2030-01-01T00:00:00.001Z"];
  const unsound = [
    "2029-02-29T23:59:59.999Z", "2029-04-31T00:00:00.000Z", "+010000-01-01T01:02:03.000Z", "2029-12-31T24:00:00.000Z",
    "2030-01-01T00:00:00.002Z", "2029-12-31T23:60:00.000Z", "2029-12-31T23:59:60.000Z", "2029-12-31 23:00:00.000Z",
    "invalid", "", undefined, 0,
  ];
  const broken = ["{", "[", "null", '{"event":1}', JSON.stringify({ event: null, at: iso(now - 1), hold: "Z" })];
  for (let n = 0; n < 20_000; n++) {
    const history = own[n % own.length];
    let text = "", lines = 0, newest = 0, reusable = true;
    const soundLine = at => {
      lines++;
      newest = Math.max(newest, Date.parse(at));
    };
    const others = () => {
      for (let i = 0, count = below(5); i < count; i++) {
        const kind = below(12);
        if (kind === 0) {
          text += `${pick(broken)}\n`;
          reusable = false;
        } else if (kind === 1) {
          // A blank line says nothing.
          text += pick([" \n", "\r\n", "\n"]);
        } else {
          const hold = pick(names);
          const at = kind < 4 ? pick(unsound) : kind < 6 ? pick(sound) : iso(now - below(200_000_000));
          text += JSON.stringify({
            event: pick(["wait", "admit", "blocked", "release", "exited", "lapse", "unknown"]), at, hold,
            taskId: pick(names), demand: pick([demand, null]), capacity: pick([free, null, undefined]), ahead: below(3),
          }) + "\n";
          if (kind >= 4) soundLine(at);
          else {
            reusable = false;
            // An unsound time still counts when its line names a hold.
            if (typeof hold === "string" && hold) lines++;
          }
        }
      }
    };
    others();
    for (const [event, hold, taskId, at, extra] of history.lines) {
      text += line(event, hold, taskId, at, extra);
      soundLine(iso(at));
      others();
    }
    if (n % 9 === 0) {
      // A save still being written: a complete last line with no newline, or part of one.
      if (below(2)) text = text.trimEnd();
      else text += line("wait", "Z", "M", now - 1).slice(0, 20);
      reusable = false;
    }
    const current = n % 7 === 0 ? [] : [run, running];
    const runs = current.length ? [{ ...run, ...history.waiting }, { ...running, ...history.running }] : [];
    assert.deepEqual(withJournal(current, text, now), { runs, lines, stableFrom: reusable ? newest : undefined }, text);
  }
});
