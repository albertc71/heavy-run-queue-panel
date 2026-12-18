import assert from "node:assert/strict";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";

// The queue reads the board only while it wants task names and stops details when a task reopens or leaves the queue.
const bundle = await build({
  absWorkingDir: import.meta.dirname,
  stdin: { sourcefile: "subscriptions.jsx", resolveDir: import.meta.dirname, loader: "jsx", contents: `
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { useTasks } from "../../use-line.ts";

    const root = createRoot(document.getElementById("root"));
    const active = new Set();
    const stopped = [];
    let board = [];
    const reads = {
      subscribe(name, args, receive) {
        // The whole board is asked for with the listener second.
        if (typeof args === "function") [args, receive] = [{}, args];
        const read = { name, id: args.id, receive };
        active.add(read);
        if (name === "tasks.board") receive({ tasks: board });
        return () => { active.delete(read); stopped.push(read); };
      },
    };
    function Queue({ runs }) {
      const names = [...useTasks(reads, runs).values()].map(task => task.title);
      return <output>{names.join(" | ")}</output>;
    }
    window.queue = {
      draw: runs => flushSync(() => root.render(<Queue runs={runs} />)),
      board: tasks => flushSync(() => {
        board = tasks;
        for (const read of [...active]) if (read.name === "tasks.board") read.receive({ tasks });
      }),
      close: () => root.unmount(),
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
          const copies = await page.evaluate(({ from, to, before, after }) => {
            queue.board(before);
            queue.draw(from);
            const first = queue.reads();
            queue.draw(to);
            const second = queue.reads();
            queue.board(after);
            return [first, second, queue.reads()];
          }, { from, to, before, after });
          const expected = (runs, open) => {
            if (!runs.length) return [];
            const missing = [...new Set(runs.map(run => run.taskId))].filter(id => !open.some(task => task.id === id));
            return ["tasks.board", ...missing].sort();
          };
          assert.deepEqual(copies, [expected(from, before), expected(to, before), expected(to, after)]);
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
  await page.evaluate(() => queue.close());
  assert.deepEqual(await page.evaluate(() => queue.reads()), []);
  assert.deepEqual(errors, []);
  console.log(`${cases} queue and board transitions, obsolete callbacks, and unmount passed.`);
} finally {
  await browser.close();
}
