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
    import { useTasks } from "../../use-line.ts";

    let root = createRoot(document.getElementById("root"));
    const active = new Set();
    const stopped = [];
    let board = [];
    // While true, a new board subscription gets nothing until the board arrives, as one does before its first answer.
    let held = false;
    let boards = 0;
    let renders = [];
    const reads = {
      subscribe(name, args, receive) {
        // The whole board is asked for with the listener second.
        if (typeof args === "function") [args, receive] = [{}, args];
        const read = { name, id: args.id, receive };
        active.add(read);
        if (name === "tasks.board") {
          boards++;
          if (!held) receive({ tasks: board });
        }
        return () => { active.delete(read); stopped.push(read); };
      },
    };
    function Queue({ runs, finished }) {
      const names = [...useTasks(reads, runs, finished).values()].map(task => task.title);
      renders.push(names.join(" | "));
      return <output>{names.join(" | ")}</output>;
    }
    const push = () => {
      if (held) return;
      for (const read of [...active]) if (read.name === "tasks.board") read.receive({ tasks: board });
    };
    window.queue = {
      draw: (runs, finished) => {
        renders = [];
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
      opened: () => boards,
      firstRender: () => renders[0],
      text: () => document.querySelector("output")?.textContent ?? "",
      lookups: () => [...active].filter(read => read.id !== undefined).map(read => ({ id: read.id, answer: read.answer })),
      answer: (id, title) => flushSync(() => {
        for (const read of active) if (read.id === id) {
          read.answer = title;
          read.receive({ id, title });
        }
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
    const reached = { joins: 0, reopened: 0, unarrived: 0, empty: 0, capped: 0, late: 0, answers: 0, renames: 0 };
    let named = 0;
    for (let order = 0; order < orders; order++) {
      let running = [], finished = [], board = new Map(some(0.5).map(id => [id, `${id} as listed`])), arrived = true;
      queue.draw([], []);
      queue.arrive();
      queue.board([...board].map(([id, title]) => ({ id, title })));
      await settle();
      const rows = () => [...board].map(([id, title]) => ({ id, title }));
      const wanted = () => [...new Set([...running, ...finished])].sort();
      for (let step = 0; step < steps; step++) {
        const before = wanted().join();
        const opened = queue.opened();
        let delivered = false, drew = false, reopened = false, event;
        const draw = async () => {
          drew = true;
          queue.draw(running.map((taskId, index) => ({ id: `${taskId}-${index}`, taskId })), finished.map(taskId => ({ taskId })));
        };
        const send = () => {
          delivered = arrived;
          queue.board(rows());
        };
        const choice = below(15);
        if (choice === 0) { event = "a run joins"; running = [...running, pick(pool.slice(0, 6))]; await draw(); }
        else if (choice === 1) { event = "a run finishes"; const done = running.shift() ?? pick(pool); finished = [done, ...finished.filter(id => id !== done)]; await draw(); }
        else if (choice === 2) { event = "many runs have finished"; const more = some(0.7); finished = [...more, ...finished.filter(id => !more.includes(id))]; await draw(); }
        else if (choice === 3) { event = "finished runs drop off"; finished = finished.slice(0, below(finished.length + 1)); await draw(); }
        else if (choice === 4) { event = "the queue empties"; running = []; finished = []; await draw(); }
        else if (choice === 5) { event = "a task closes"; board.delete(pick([...board.keys(), pool[0]])); send(); }
        else if (choice === 6) { event = "a task reopens"; const id = pick(pool); board.set(id, `${id} reopened ${named++}`); send(); }
        else if (choice === 7) { event = "a task is renamed"; const id = pick([...board.keys(), pool[0]]); if (board.has(id)) reached.renames++; board.set(id, `${id} renamed ${named++}`); send(); }
        else if (choice === 8) { event = "the board has no rows"; board = new Map(); if (arrived) reached.empty++; send(); }
        else if (choice === 9) { event = "the board lists many tasks"; board = new Map(some(0.6).map(id => [id, `${id} listed ${named++}`])); send(); }
        else if (choice === 10) {
          event = "a lookup answers";
          const lookups = queue.lookups();
          if (lookups.length) { queue.answer(pick(lookups).id, `Looked up ${named++}`); reached.answers++; }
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
        } else if (choice === 13 || random() < 0.7) { event = "the board arrives"; arrived = true; delivered = true; queue.arrive(); }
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
        const lookups = queue.lookups();
        const looked = lookups.map(lookup => lookup.id);
        const unlisted = arrived ? ids.filter(id => !board.has(id)) : [];
        check(new Set(looked).size === looked.length, `one task looked up twice: ${looked}`);
        check(looked.length === Math.min(12, unlisted.length), `${looked.length} lookups for ${unlisted.length} tasks off the board`);
        check(looked.every(id => unlisted.includes(id)), `lookups ${looked} for tasks off the board ${unlisted}`);
        if (unlisted.length > 12) reached.capped++;
        // The newest runs' tasks are looked up first, as of the last change of tasks or board.
        if (before !== ids.join() || delivered) {
          const rank = id => running.includes(id) ? -1 : finished.indexOf(id);
          const left = unlisted.filter(id => !looked.includes(id));
          check(!left.length || Math.max(...looked.map(rank)) <= Math.min(...left.map(rank)), `an older task is looked up before a newer one: ${looked} over ${left}`);
        }
        const names = ids.map(id => arrived && board.has(id) ? board.get(id) : lookups.find(lookup => lookup.id === id)?.answer).filter(Boolean);
        check(queue.text() === names.join(" | "), `shows "${queue.text()}", not "${names.join(" | ")}"`);
        // A run that just joined is named, and so has its priority, in the render that first draws it.
        if (drew && !reopened && arrived && before && ids.length) {
          const first = queue.firstRender().split(" | ");
          check(ids.filter(id => board.has(id)).every(id => first.includes(board.get(id))), `first render "${queue.firstRender()}" lacks a listed task`);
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
