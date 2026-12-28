// A fictional line the size of the one that showed the need: 152 waiting runs from 60 tasks, one of them holding 18,
// most holding one. Asks, waits and priorities take the shapes a queue on a 24-thread computer had.
const GB = 2 ** 30;
const MINUTE = 60_000;
const COUNTS = [18, 15, 12, 9, 5, 5, 5, 4, 4, 4, 3, 3, 3, 3, 3, ...Array(11).fill(2), ...Array(34).fill(1)];
const ASKS = [[2, 2.54], [1, 1.17], [1, 0.39], [4, 4], [2, 1.46], [3, 1.76], [2, 0.88], [4, 3.42], [1, 1.46], [2, 2.5],
  [3, 2.44], [8, 2.93], [6, 8], [2, 3], [4, 4.88], [1, 0.98], [3, 3.71], [4, 8.5], [4, 3.56], [5, 4.88]];
const PREFIXES = ["WEB", "API", "DOC", "APP", "OPS", "QA"];
const TITLES = [
  "Keep a copy of a newer save that a restore replaces", "Make the full browser run pass its offline step",
  "Fix the command timeout that fails under load", "Bring the sample folder up to date", "Check the checkout page",
  "Name the file when a saved setting is damaged", "Run the import tests on a slow disk", "Package the desktop build",
];

/** The waiting runs, in the order they joined, after two running runs, and the board that names their tasks. */
export function longQueue(at) {
  const board = COUNTS.map((_, index) => ({
    key: `${PREFIXES[index % PREFIXES.length]}-${101 + index}`,
    title: TITLES[index % TITLES.length],
    shortTitle: TITLES[index % TITLES.length],
    // Mostly one priority, so that the wait settles the order, with a few urgent and a few low.
    priority: [2, 2, 1, 2, 2, 3, 2, 2, 0, 2][index % 10],
    status: "active",
  }));
  // Each task's runs are spread down the line, as tasks that ask again and again leave them.
  const owners = [];
  const left = [...COUNTS];
  for (let turn = 0; owners.length < 152; turn++) {
    const task = (turn * 37) % COUNTS.length;
    if (left[task] > 0) {
      left[task] -= 1;
      owners.push(task);
    }
  }
  const demand = (cpu, gb) => ({ cpu, memoryBytes: Math.round(gb * GB) });
  const running = [1, 4].map((task, index) => ({
    id: `r${index}`, taskId: board[task].key, state: "running", joined: at - (640 + index) * MINUTE,
    admitted: at - (12 + index * 9) * MINUTE, demand: demand(4, 6 - index * 2),
  }));
  const waiting = owners.map((task, index) => ({
    id: `w${index}`, taskId: board[task].key, state: "waiting", joined: at - (611 - index * 4) * MINUTE,
    demand: demand(...ASKS[(index * 7 + task) % ASKS.length]),
  }));
  return { runs: [...running, ...waiting], board };
}
