import assert from "node:assert/strict";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";

// The queue reads the board only while it wants task names and stops details when a task reopens or leaves the queue.
// One board subscription serves every change of the queued tasks, and after any order of queue and board changes every
// listed run shows its task's newest name. Pass a number for other random orders.
const seed = Number(process.argv[2] ?? 1);
const bundle = await build({
  absWorkingDir: import.meta.dirname,
  stdin: { sourcefile: "subscriptions.jsx", resolveDir: import.meta.dirname, loader: "jsx", contents: `
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { useLayoutEffect } from "react";
    import { useTasks } from "../../use-line.ts";

    let root = createRoot(document.getElementById("root"));
    const active = new Set();
    const stopped = [];
    let board = [];
    // While true, a new board subscription gets nothing until the board arrives, as one does before its first answer.
    let held = false;
    let boards = 0;
    let details = 0;
    let renders = [];
    // While true, the board arrives after the next render and before that render's effects and cleanups run.
    let early = false;
    const reads = {
      subscribe(name, args, receive) {
        // The whole board is asked for with the listener second.
        if (typeof args === "function") [args, receive] = [{}, args];
        const read = { name, id: args.id, receive };
        active.add(read);
        if (name === "tasks.board") {
          boards++;
          if (!held) receive({ tasks: board });
        } else {
          details++;
        }
        return () => { active.delete(read); stopped.push(read); };
      },
    };
    const entry = (id, task) => id + " " + task.title + " (" + task.priority + ")";
    // Each name is read by task ID, as the panel reads it, so that a name kept under another task's ID shows as wrong.
    function Queue({ runs, finished }) {
      const tasks = useTasks(reads, runs, finished);
      useLayoutEffect(() => {
        if (!early) return;
        early = false;
        push();
      });
      const ids = [...new Set([...runs, ...(finished ?? [])].map(run => run.taskId))].sort();
      const names = ids.filter(id => tasks.has(id)).map(id => entry(id, tasks.get(id)));
      if (names.length !== tasks.size) names.push("and " + (tasks.size - names.length) + " under no listed run");
      renders.push(names.join(" | "));
      return <output>{names.join(" | ")}</output>;
    }
    const push = () => {
      if (held) return;
      for (const read of [...active]) if (read.name === "tasks.board") read.receive({ tasks: board });
    };
    window.queue = {
      draw: (runs, finished, boardArrivesFirst = false) => {
        renders = [];
        early = boardArrivesFirst;
        flushSync(() => root.render(<Queue runs={runs} finished={finished} />));
      },
      board: tasks => flushSync(() => {
        board = tasks;
        push();
      }),
      hold: () => { held = true; },
      arrive: () => flushSync(() => {
        held = false;
        push();
      }),
      entry,
      opened: () => boards,
      details: () => details,
      firstRender: () => renders[0],
      text: () => document.querySelector("output")?.textContent ?? "",
      lookups: () => [...active].filter(read => read.id !== undefined).map(read => read.id),
      answer: (id, task) => flushSync(() => {
        for (const read of active) if (read.id === id) read.receive({ id, ...task });
      }),
      stopped: () => stopped.filter(read => read.id !== undefined).length,
      lateAt: (index, title) => flushSync(() => {
        const read = stopped.filter(each => each.id !== undefined)[index];
        read.receive({ id: read.id, title });
      }),
      close: () => root.unmount(),
      reopen: () => {
        flushSync(() => root.unmount());
        root = createRoot(document.getElementById("root"));
      },
      reads: () => [...active].map(read => read.id ?? read.name).sort(),
      late: detail => flushSync(() => {
        for (const read of stopped) if (read.id === detail.id) read.receive(detail);
      }),
    };
  ` },
  bundle: true,
  write: false,
  jsx: "automatic",
  alias: { react: "./node_modules/react" },
  define: { "process.env.NODE_ENV": '"production"' },
});

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ offline: true });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });

  const qa = { id: "QA-12", key: "QA-12", title: "Run the browser tests", shortTitle: "Browser tests", priority: 1, status: "active" };
  const web = { id: "WEB-3", key: "WEB-3", title: "Check the new checkout page", shortTitle: "Checkout", priority: 0, status: "active" };
  const demand = { cpu: 3, memoryBytes: 4 * 2 ** 30 };
  const wait = (taskId, id) => ({ id, taskId, state: "waiting", joined: Date.UTC(2025, 0, 1, 17, 2), demand });
  const queues = [[], [wait(qa.id, "d"), wait(qa.id, "e")], [wait(web.id, "f")], [wait(qa.id, "d"), wait(web.id, "f")]];
  const boards = [[], [qa], [web], [qa, web]];
  let cases = 0;
  for (const from of queues) {
    for (const to of queues) {
      for (const before of boards) {
        for (const after of boards) {
          const { copies, opened } = await page.evaluate(({ from, to, before, after }) => {
            queue.board(before);
            queue.draw(from);
            const first = queue.reads();
            const boards = queue.opened();
            queue.draw(to);
            const second = queue.reads();
            queue.board(after);
            return { copies: [first, second, queue.reads()], opened: queue.opened() - boards };
          }, { from, to, before, after });
          const expected = (runs, open) => {
            if (!runs.length) return [];
            const missing = [...new Set(runs.map(run => run.taskId))].filter(id => !open.some(task => task.id === id));
            return ["tasks.board", ...missing].sort();
          };
          assert.deepEqual(copies, [expected(from, before), expected(to, before), expected(to, after)]);
          // Only a queue that had no run asks for the board again.
          assert.equal(opened, !from.length && to.length ? 1 : 0, `board subscriptions opened from ${from.length} to ${to.length} runs`);
          cases++;
        }
      }
    }
  }

  // A stopped detail callback may arrive even after a new detail subscription for the same ID.
  await page.evaluate(({ qa, runs }) => {
    queue.board([]);
    queue.draw(runs);
    queue.board([qa]);
    queue.board([]);
    queue.late({ ...qa, status: "done", title: "Obsolete detail reply" });
  }, { qa, runs: queues[1] });
  await page.waitForFunction(() => document.querySelector("output")?.textContent === "");
  // Orders a model of these rules found, each breaking a copy of the model that left out one step, and one that keeps
  // them all. The model looked up one task off the board where the hook looks up 12, so its two tasks are 13 here.
  const closed = Array.from({ length: 13 }, (_, index) => `WEB-${index + 1}`);
  const ended = ids => ids.map(taskId => ({ taskId }));
  const looked = () => page.evaluate(() => queue.lookups().sort());
  const shown = () => page.evaluate(() => queue.text());
  const sorted = ids => [...ids].sort();
  await page.evaluate(({ finished }) => {
    queue.reopen();
    queue.hold();
    queue.draw([], finished);
  }, { finished: ended(closed) });
  assert.deepEqual(await looked(), [], "a task is looked up before the board has arrived");
  await page.evaluate(() => {
    queue.board([]);
    queue.arrive();
  });
  assert.deepEqual(await looked(), sorted(closed.slice(0, 12)));
  // The oldest of the 13 becomes the newest: the same tasks are wanted, and only which is newer changes.
  const opened = await page.evaluate(() => queue.opened());
  await page.evaluate(({ finished }) => queue.draw([], finished), { finished: ended([closed[12], ...closed.slice(0, 12)]) });
  assert.deepEqual(await looked(), sorted([closed[12], ...closed.slice(0, 11)]), "the newest closed task is not looked up");
  // The stopped lookup of the task that dropped out replies late.
  await page.evaluate(() => queue.lateAt(queue.stopped() - 1, "A reply after its lookup stopped"));
  assert.equal(await shown(), "");
  assert.equal(await page.evaluate(() => queue.opened()), opened, "a change of order asked for the board again");

  // A queue that changes its task before the board arrives keeps its one subscription.
  await page.evaluate(({ first, second }) => {
    queue.draw([]);
    queue.hold();
    queue.draw(first);
    queue.draw(second);
  }, { first: queues[1], second: queues[2] });
  assert.equal(await page.evaluate(() => queue.opened()), opened + 1);
  await page.evaluate(() => queue.arrive());
  await page.evaluate(() => queue.draw([]));

  // The board arrives after the render that takes the last run away, while its subscription is still there.
  await page.evaluate(({ runs }) => queue.draw(runs), { runs: queues[2] });
  const started = await page.evaluate(() => queue.details());
  await page.evaluate(() => queue.draw([], undefined, true));
  assert.equal(await page.evaluate(() => queue.details()), started, "a task is looked up when no run is listed");

  // The keeping order: the board arrives listing one task, and the other one's lookup answers.
  await page.evaluate(({ qa, runs }) => {
    queue.hold();
    queue.draw(runs);
    queue.board([qa]);
    queue.arrive();
    queue.answer("WEB-3", { title: "Check the new checkout page", priority: 0 });
  }, { qa, runs: queues[3] });
  assert.equal(await shown(), "QA-12 Run the browser tests (1) | WEB-3 Check the new checkout page (0)");
  await page.evaluate(() => queue.draw([]));

  // Seeded orders of queue changes, board changes, lookup answers and late replies, checked after every step.
  const orders = 300, steps = 60;
  const reached = await page.evaluate(async ({ seed, orders, steps }) => {
    let state = seed >>> 0;
    const random = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
    };
    const below = count => Math.floor(random() * count);
    const pick = list => list[below(list.length)];
    // A message, not a timer: the browser spaces nested timers 4 ms apart, and React's own work is queued before it.
    const settle = () => new Promise(done => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => { port1.close(); done(); };
      port2.postMessage(null);
    });
    // More tasks than the 12 the panel looks up one by one, so that the cap is met and crossed.
    const pool = Array.from({ length: 24 }, (_, index) => `WEB-${index + 1}`);
    const some = share => pool.filter(() => random() < share);
    const reached = { joins: 0, emptied: 0, promoted: 0, reopened: 0, unarrived: 0, empty: 0, capped: 0, late: 0, answers: 0, renames: 0 };
    let named = 0;
    const task = title => ({ title, priority: below(4) });
    for (let order = 0; order < orders; order++) {
      let running = [], finished = [], board = new Map(some(0.5).map(id => [id, task(`${id} as listed`)])), arrived = true;
      // What the current lookups have answered, and the tasks they look up, kept apart from the hook's own.
      const answered = new Map();
      let wantedLookups = [];
      const rows = () => [...board].map(([id, row]) => ({ id, ...row }));
      queue.draw([], []);
      queue.arrive();
      queue.board(rows());
      await settle();
      const wanted = () => [...new Set([...running, ...finished])].sort();
      for (let step = 0; step < steps; step++) {
        const before = wanted().join();
        const opened = queue.opened();
        const details = queue.details();
        const answeredBefore = new Map(answered);
        let drew = false, reopened = false, event;
        const draw = async () => {
          drew = true;
          const boardFirst = random() < 0.3;
          if (boardFirst && before && !running.length && !finished.length) reached.emptied++;
          queue.draw(running.map((taskId, index) => ({ id: `${taskId}-${index}`, taskId })), finished.map(taskId => ({ taskId })), boardFirst);
        };
        const send = () => queue.board(rows());
        const choice = below(15);
        if (choice === 0) { event = "a run joins"; running = [...running, pick(pool.slice(0, 6))]; await draw(); }
        else if (choice === 1) { event = "a run finishes"; const done = running.shift() ?? pick(pool); finished = [done, ...finished.filter(id => id !== done)]; await draw(); }
        else if (choice === 2) { event = "many runs have finished"; const more = some(0.7); finished = [...more, ...finished.filter(id => !more.includes(id))]; await draw(); }
        else if (choice === 3) { event = "finished runs drop off"; finished = finished.slice(0, below(finished.length + 1)); await draw(); }
        else if (choice === 4) { event = "the queue empties"; running = []; finished = []; await draw(); }
        else if (choice === 5) { event = "a task closes"; board.delete(pick([...board.keys(), pool[0]])); send(); }
        else if (choice === 6) { event = "a task reopens"; const id = pick(pool); board.set(id, task(`${id} reopened ${named++}`)); send(); }
        else if (choice === 7) { event = "a task is renamed"; const id = pick([...board.keys(), pool[0]]); if (board.has(id)) reached.renames++; board.set(id, task(`${id} renamed ${named++}`)); send(); }
        else if (choice === 8) { event = "the board has no rows"; board = new Map(); if (arrived) reached.empty++; send(); }
        else if (choice === 9) { event = "the board lists many tasks"; board = new Map(some(0.6).map(id => [id, task(`${id} listed ${named++}`)])); send(); }
        else if (choice === 10) {
          event = "a lookup answers";
          const lookups = queue.lookups();
          if (lookups.length) {
            const id = pick(lookups), answer = task(`Looked up ${named++}`);
            answered.set(id, answer);
            queue.answer(id, answer);
            reached.answers++;
          }
        } else if (choice === 11) {
          event = "a stopped lookup replies";
          const count = queue.stopped();
          if (count) { queue.lateAt(below(count), `Obsolete reply ${named++}`); reached.late++; }
        } else if (choice === 12) {
          // A board not arrived starts with a queue that has no run, so the next run opens a new subscription.
          event = "the board is slow to arrive";
          running = []; finished = []; await draw(); await settle();
          arrived = false;
          queue.hold();
        } else if (choice === 13 || random() < 0.7) { event = "the board arrives"; arrived = true; queue.arrive(); }
        else {
          // A panel that has just opened has never had a board, which is not the same as one that emptied its own.
          event = "the panel opens anew before the board arrives";
          queue.reopen();
          reopened = true;
          arrived = false;
          queue.hold();
          await draw();
          reached.reopened++;
        }
        await settle();

        const ids = wanted();
        const at = `seed ${seed}, order ${order}, step ${step}, ${event}`;
        const check = (holds, words) => { if (!holds) throw new Error(`${at}: ${words}`); };
        const newSubscription = (!before || reopened) && ids.length > 0;
        check(queue.opened() - opened === (newSubscription ? 1 : 0), `${queue.opened() - opened} board subscriptions opened from [${before}] to [${ids}]`);
        check(queue.reads().filter(read => read === "tasks.board").length === (ids.length ? 1 : 0), `board subscriptions held: ${queue.reads()}`);
        // The newest runs' tasks are looked up first: the line, then the latest finished. At most 6 tasks run here, so
        // every one of the line off the board is among the 12.
        const unlisted = arrived ? [...new Set([...running, ...finished])].filter(id => !board.has(id)) : [];
        const expected = unlisted.slice(0, 12).sort();
        const looked = queue.lookups().sort();
        check(looked.join() === expected.join(), `looks up [${looked}], not [${expected}]`);
        // A lookup that stays wanted is not started again, which would drop its answer.
        const added = expected.filter(id => !wantedLookups.includes(id));
        check(queue.details() - details === added.length, `${queue.details() - details} lookups started for ${added.length} new ones`);
        if (unlisted.length > 12) reached.capped++;
        if (drew && ids.join() === before && added.length) reached.promoted++;
        wantedLookups = expected;
        for (const id of [...answered.keys()]) if (!expected.includes(id)) answered.delete(id);
        const entries = known => ids.filter(id => known(id)).map(id => queue.entry(id, known(id))).join(" | ");
        const names = entries(id => arrived && board.has(id) ? board.get(id) : answered.get(id));
        check(queue.text() === names, `shows "${queue.text()}", not "${names}"`);
        // The first render after a change of runs already names every listed task, with its priority, as a run that has
        // just joined needs, and keeps what the lookups had answered.
        if (drew && !reopened && arrived && before && ids.length) {
          const first = entries(id => board.get(id) ?? answeredBefore.get(id));
          check(queue.firstRender() === first, `first render "${queue.firstRender()}", not "${first}"`);
          if (event === "a run joins") reached.joins++;
        }
        if (!arrived && ids.length) reached.unarrived++;
      }
    }
    return reached;
  }, { seed, orders, steps });
  // An order that never met a case would pass without checking it.
  for (const [name, count] of Object.entries(reached)) assert.ok(count > 0, `no random order reached: ${name}`);

  await page.evaluate(() => queue.close());
  assert.deepEqual(await page.evaluate(() => queue.reads()), []);
  assert.deepEqual(errors, []);
  console.log(`${cases} queue and board transitions, obsolete callbacks, ${orders * steps} steps of ${orders} random orders (seed ${seed}), and unmount passed.`);
  console.log(JSON.stringify(reached));
} finally {
  await browser.close();
}
