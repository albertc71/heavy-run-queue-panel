<div align="center">

# Heavy-run queue

**See which builds and test suites are running on this computer, and what is waiting in line.**

A side-rail panel for Infinitary.

<br>

<img src="docs/rail-zen.webp" alt="The panel on the side rail: CPU and RAM bars, then running and waiting runs" width="320">

<sub>The pictures show made-up tasks.</sub>

</div>

## What it does

- **Running:** see the CPU and memory each run uses now, and what it asked for.
- **Waiting:** the next run is on top, and urgent tasks come first.
- **Why it waits:** click a run to see its details, such as how much memory it is short of.
- **Ask to go sooner:** click a waiting run. **Move to front** asks for it to go first. **Skip wait…** asks for it to start even if the computer is full. Nothing is sent until you send it.

Good to know:

- The order can change. If the top run does not fit, another one may start before it.
- What a run uses can read low, when its work happens outside the run or, on a Mac, when it starts many short programs.
- On Windows, the panel shows what runs asked for but not what they use. It also says at times that it may be missing runs. That clears by itself.

## Install

Infinitary can't add this panel from a Git address, because it has a `server.ts`. Read [what it reads](#privacy), then ask Infinitary:

> Build a personal panel named heavy-run-queue from the files in https://github.com/albertc71/heavy-run-queue-panel

The panel usually hides while nothing is running or waiting. If something is and you still don't see it, quit and reopen Infinitary.

<details>
<summary>Install or update by hand</summary>

Copy the `.ts`, `.tsx` and `.css` files, `manifest.json`, `LICENSE` and the `cards` folder into a folder named `heavy-run-queue`, here:

| System | Folder |
| --- | --- |
| Windows | `%APPDATA%\infinitary\fleet\personal\heavy-run-queue` |
| macOS | `~/Library/Application Support/infinitary/fleet/personal/heavy-run-queue` |
| Linux | `~/.config/infinitary/fleet/personal/heavy-run-queue` |

To update, copy the newer files over the old ones. If the older version still shows, reopen Infinitary. If your copy is from before 1.1.0, also delete `cards/line.css`, and `request-group.tsx` if you have it.

</details>

## Views

The chart button switches the view. **Zen**, pictured above, is the default.

| Room map | Tiles | Timeline |
| :---: | :---: | :---: |
| How much of the computer the runs take | One block for each run | When each run joined and started |
| <img src="docs/rail-room.webp" alt="Room map: processor and memory bars filled by runs and other apps" width="240"> | <img src="docs/rail-tiles.webp" alt="Tiles: a block for each running and waiting run" width="240"> | <img src="docs/rail-timeline.webp" alt="Timeline: a bar for each run on a time axis" width="240"> |

The list button, or the **Show heavy-run details** command, opens the full list:

<p align="center">
  <img src="docs/details.webp" alt="The full list with a waiting run's details open, showing the memory it is short of, Move to front and Skip wait" width="720">
</p>

## Options

These are off until you turn them on. Press the chart button, then **Rail** or **Full list**. Each keeps its own choices.

| Option | What it adds |
| --- | --- |
| **What the queue waits for** | A line saying what the next run is short of |
| **Finished runs** | Runs that ended recently, with their peak memory |
| **Reserved room** | The room Infinitary keeps back from runs, drawn on the **Room map** |
| **Memory owners** | What uses the memory, when you press the RAM bar (Linux) |
| **Run purpose**, **Run command** | What a run is for, and the command it runs (Linux) |
| **Waiting history** | A chart of how many runs were waiting, up to a day back (full list) |
| **Ask for several waiting tasks** | Pick tasks or a project, and write one message to let them go first or later (full list) |

The clock button sets how often the panel checks: every 5 seconds unless you change it.

### Placeholder runs

Some runs only hold a place in line while the work happens elsewhere, so they read near 0. On Linux, turn on **Measure placeholder runs** in the chart button's menu to count that work too. It is off by default, because it reads a command line. A paired Linux computer has [its own setting](helper/README.md#placeholder-runs).

## See another computer's queue

If you have paired computers, pick one in the bar at the top of the panel. You see its CPU and RAM right away. To see its queue too, follow the line the panel shows: it gives you each command and says where to run it.

Your home computer, tagged **Home** in that bar, must run Linux. The other one can run macOS, Linux or Windows. Both must be on the same network and have Git and Node 24 or later. The [helper's guide](helper/README.md) has the rest.

<p align="center">
  <img src="docs/computer-picker.webp" alt="The bar at the top of the panel, open to show the CPU and RAM of six computers" width="280">
</p>

## Privacy

Personal panels run as your own code, and Infinitary does not check what they do. Before you install, read `server.ts`, `proc-usage.ts`, `memory-owners.ts` and the files ending in `.server.ts`.

The panel opens no network connection and sends no message by itself. It reads:

- **The queue:** `load/holds.json` and `load/journal.jsonl` in Infinitary's data folder. On Windows, only the second.
- **From Infinitary:** your tasks and projects, and the CPU and memory of your computers.
- **Programs, on Linux and macOS:** while something runs, the number, parent, group, start time, state, CPU and memory of every program, to find those each run started. On Linux also their names. Never their environment.
- **Command lines, on Linux:** only if you turn on **Run command**, **Run purpose** or **Measure placeholder runs**, or press **Read command** or **Read purpose** in a run's details. A command comes with the folder it runs in. A purpose also comes from that task's session files.
- **Memory by group, on Linux:** how much Infinitary, its sessions and your apps use, only while the **Memory owners** breakdown is open.
- **For paired computers:** the queues they sent, the helper's settings, and this computer's firewall rules and networks, to tell you the next step.

What it reads about programs and their commands stays in memory and is never saved to disk.

Commands can hold secrets. The panel hides passwords and tokens it recognizes, but one under an ordinary name can still show. If you open your home queue on another device signed in to Infinitary, commands can show there too.

The [helper](helper/README.md#what-it-opens) is optional. It sends another computer's queue and what its runs use to your home computer, never commands or file names.

## Development

Run the tests with Node 24 or later:

```sh
node --test tests/*.test.mjs
```

The [screenshot guide](tests/screenshots/README.md) says how to make the pictures again. On Linux, `node tests/live-memory-owners.mjs` checks the memory breakdown against your own computer.

## License

[MIT](LICENSE)
