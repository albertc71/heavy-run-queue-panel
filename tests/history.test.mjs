import assert from "node:assert/strict";
import test from "node:test";
import { withJournal } from "../journal.ts";

// Asked for as part of making the queue panel faster: the read passes over lines about other runs and tasks
// without converting or keeping them when their time is plainly sound, and that must never change what it
// says: the runs, the line count and the time from which the result may be reused.

const demand = { cpu: 3, memoryBytes: 2 ** 30 };
const now = Date.parse("2030-01-01T00:00:00.001Z");
const run = { id: "A", taskId: "K", state: "waiting", joined: now - 55_000, demand };
const iso = at => new Date(at).toISOString();
const line = (event, hold, taskId, at, extra) => JSON.stringify({ event, at: iso(at), hold, taskId, demand, ...extra }) + "\n";

// A NUL in any current name turns the shortcut off, so this extra run makes every line take the full path.
const fullPath = { id: "full\0path", taskId: "full\0path", state: "waiting", joined: 0, demand };
function fully(runs, text, readAt) {
  const result = withJournal([...runs, fullPath], text, readAt);
  assert.deepEqual(result.runs.at(-1), fullPath);
  return { ...result, runs: result.runs.slice(0, -1) };
}
const same = (runs, text, readAt = now) => assert.deepEqual(withJournal(runs, text, readAt), fully(runs, text, readAt), text);

test("lines about other runs are counted without converting each time, unlike on the full path", t => {
  t.mock.method(Date, "now", () => now);
  const other = day => line("release", "Z", "M", Date.parse(day));
  const text = other("2029-12-30T10:00:00.000Z").repeat(300) + other("2029-12-31T10:00:00.000Z").repeat(300)
    + line("wait", "A", "K", run.joined);
  const parse = t.mock.method(Date, "parse");
  const result = withJournal([run], text, now);
  // One for each day among the other lines, one for this run's line and one for the newest time passed over.
  assert.equal(parse.mock.callCount(), 4);
  assert.equal(result.lines, 601);
  assert.equal(result.stableFrom, run.joined);
  parse.mock.resetCalls();
  fully([run], text, now);
  assert.equal(parse.mock.callCount(), 601);
});

test("an earlier ask by another run of the same task is still counted", t => {
  t.mock.method(Date, "now", () => now);
  const [result] = withJournal([run], line("wait", "B", "K", now - 60_000) + line("wait", "A", "K", now - 55_000), now).runs;
  assert.equal(result.tries, 2);
  assert.equal(result.firstAsked, now - 60_000);
});

test("a NUL in a current name keeps every line, so joined exit keys match as before", t => {
  t.mock.method(Date, "now", () => now);
  const odd = { ...run, id: "x\0z", state: "running" };
  // Neither name on this line is current, but joined with NUL the two read the same as the run's own.
  const [result] = withJournal([odd], line("exited", "x", "z\0K", now - 20_000), now).runs;
  assert.equal(result.exitedAt, now - 20_000);
});

test("5,184 dates and times, real and impossible, read the same as on the full path", t => {
  t.mock.method(Date, "now", () => now);
  const other = at => JSON.stringify({ event: "wait", taskId: "M", hold: "Z", at }) + "\n";
  let cases = 0;
  for (const year of ["0000", "0099", "1900", "2000", "2023", "2024", "2029", "2030", "9999"]) {
    for (const month of ["00", "01", "02", "04", "05", "11", "12", "13"]) {
      for (const day of ["00", "01", "27", "28", "29", "30", "31", "32"]) {
        for (const time of ["00:00:00.000", "00:00:00.001", "00:00:00.002", "23:59:59.999", "24:00:00.000",
          "12:60:00.000", "12:59:60.000", "12:00:01.12", "12:00:00.1234"]) {
          const date = `${year}-${month}-${day}T`;
          // The first line makes its date known, when it is one, before the time under test.
          same([run], other(`${date}00:00:00.000Z`) + other(`${date}${time}Z`) + other("2027-05-30T12:33:00.001Z"));
          cases++;
        }
      }
    }
  }
  assert.equal(cases, 5184);
});

test("20,000 generated histories read the same as on the full path", t => {
  t.mock.method(Date, "now", () => now);
  let seed = 512617;
  const below = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed * n / 4294967296);
  };
  const pick = values => values[below(values.length)];
  const names = ["A", "A", "B", "K", "K", "Z", "X", "x\0z", "z\0K", "a\\b", "ģ", "\u{1f682}", "", null, 13, {}, undefined];
  const times = [
    "2028-02-29T23:59:59.999Z", "2029-02-29T23:59:59.999Z", "2029-04-31T00:00:00.000Z", "0000-01-01T00:00:00.000Z",
    "+010000-01-01T01:02:03.000Z", "2029-12-31T24:00:00.000Z", "2030-01-01T00:00:00.001Z", "2029-11-17T22:20:59.999Z",
    "2029-12-31T23:60:00.000Z", "2029-12-31T23:59:60.000Z", "2030-01-01T00:00:00.002Z", "2029-12-31 23:00:00.000Z",
    "invalid", "", undefined, 0,
  ];
  const events = ["wait", "wait", "admit", "blocked", "release", "exited", "lapse", "unknown", null];
  const damaged = ["{", "[", "null", " ", "\r", '{"event":1}'];
  const asked = line("wait", "B", "K", now - 60_000) + line("wait", "A", "K", now - 55_000);
  for (let n = 0; n < 20_000; n++) {
    const runs = n % 7 === 0 ? [] : [run, { ...run, id: "B", state: "running" }];
    let text = n % 4 === 0 ? asked : "";
    for (let i = 0, count = below(21); i < count; i++) {
      const record = {
        event: pick(events),
        at: below(4) ? iso(now - below(200_000_000)) : pick(times),
        taskId: pick(names),
        hold: pick(names),
        demand: pick([demand, demand, { cpu: 1, memoryBytes: 300 }, null]),
        capacity: pick([demand, null, undefined]),
        pressure: pick(["warning", "normal", "critical", undefined]),
        ahead: below(3),
      };
      text += below(17) === 0 ? pick(damaged) + "\n" : JSON.stringify(record) + "\n";
    }
    if (n % 9 === 0) text = text.slice(0, -1 - below(3));
    same(runs, text, now - below(25_000));
  }
});
