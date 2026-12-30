<div align="center">

# Heavy-run queue

**See which builds and test suites are running on this computer, and what is waiting in line.**

A personal side-rail panel for Infinitary. It shows what each run uses and why the others are waiting, and helps you ask for a task to start sooner.

<br>

<img src="docs/rail-zen.webp" alt="Zen view on the side rail showing smooth CPU and RAM totals, running usage and waiting runs" width="320">

<sub>Screenshots use fictional tasks from an offline renderer.</sub>

</div>

## What it does

### Views and totals

The chart button in the header switches between four views: **Zen** (the default), **Room map**, **Tiles** and **Timeline**. **Show in** decides whether your choice applies to the rail, the full list or both. The **Rail** and **Full list** tabs hold the settings for each.

The CPU and RAM bars at the top cover **This computer** by default, or **Running only** if you just want the runs. You can hide them on the rail, the full list or both.

In **Zen**, running rows show their use as **Text**. To see bars instead, set **Zen CPU and RAM** to **Meters**. The bars then follow the **Run use** setting (**Meters**, **Recent trends** or **On hover**).

In **Room map**, each bar is this computer. The outline always ends at the computer's size. If what the runs ask for or hold, plus what other apps use, comes to more than that, the extra hangs outside as an orange dashed striped end. Hover it to see how far past the computer it goes and what the bar counts, or keep it open to open the runs it covers.

### What runs next

The waiting list reads from the top down, and the top run is next. This is the same in every view, and for a paired computer's queue. More urgent tasks come first. Between tasks of the same priority, the one whose running runs hold less memory goes first, then the run that joined first.

In **Zen** and **Room map**, each waiting task has one row, in the place of its first run and with that run's ask and wait. The **Waiting** heading counts the runs and the tasks. A task with more than one waiting run also has an **N runs** button, which opens each run's place in line, CPU, memory and wait. Turn **One row per task** off to see a row for every run. The rail and the full list each keep their own choice. **Tiles** and **Timeline** draw each run.

The rail lists only the waiting rows that fit without scrolling, and always the next one. **Show 54 more tasks** under them (**runs**, where a row is a run) opens the rest in the same list, which you then scroll. **Show fewer**, beside the **Waiting** heading or at the end of the list, closes it again. It stays open until then, or until the panel reloads. If the task on screen is further down the line, it takes the last row and says its place, such as **68th in line**. Opening a task's **N runs** keeps the same tasks listed, and you scroll to what it adds. The heading always counts the whole line, and the full list shows every row.

To measure that room, the panel fills its side of the rail, so other panels on the same side get less of it.

The order can change. A new run can join ahead of the others, and when the top run does not fit, another one may start before it.

The panel says so beside the **Waiting** heading when it is not sure of the order:

- A task's priority is unknown. Its runs are listed last.
- The queue is old, or may be missing runs.

One thing it cannot tell you. If a run uses more memory than it asked for, Infinitary counts what it used, and the panel cannot read that number. So two tasks of the same priority that both have runs going may be listed the wrong way round.

### What the next run lacks

Turn on **What the queue waits for** in the rail's view menu or the full list's **Customize** to show one line under the **Waiting** heading saying what the run Infinitary last recorded as unable to start is short of, such as `Next run needs 3.56 GB, 0.2 GB is free for runs`. It starts off, and the rail and the full list each keep their own choice. It stays on a single line at every panel width, using shorter wording such as `Needs 4 CPU, 2 GB (0.11 CPU, 0 GB free)` on narrow rails (with the full sentence on hover) so every figure stays visible without wrapping. It names memory, processors or both. Free for runs is what is left after the running runs, other apps and what Infinitary keeps back: the greater of 512 MiB or a tenth of memory, and a fifth of the idle processors. The **Room map** headings and a run's **Memory now** state the same numbers, with **Reserved room** on or off.

Even when turned on, no line shows when that run is short of neither, or when the panel cannot tell: before Infinitary records a block, while no running run's program is still open, while the readings it needs are missing, and for a queue that is old or may be missing runs. A paired computer's line uses that computer's own numbers. The line never says when a run will start: Infinitary also starts runs in line order and may count memory the panel cannot read.

### Run details

Hover or click a run to see its timing and wait notes. For a waiting run, the details also say when it joined, how many runs are ahead of it and whether its memory fits right now.

On Linux, choose **Off**, **On hover**, or **Rows and hover** independently for **Run purpose** and **Run command** in the rail’s view menu or in the full list’s **Customize**. Both start **Off** on each surface. Earlier saved `true` values are treated as **Rows and hover**; `false` and invalid values are treated as **Off**. **Apply to both** never copies these settings across surfaces. **On hover** keeps rows compact (including the rail’s waiting-task count) and reads only the single run you hover, focus, or pin—waiting 150 ms while unpinned so pointer sweeps avoid queuing session-file scans, and reading immediately when pinned. **Rows and hover** also adds at most one line per field in **Zen** and the **Room map** tables; the first row of a grouped waiting task describes its next run. **Tiles** and **Timeline** show details on hover and pin with no inline lines and no prefetch. Widening a mode (**Off** to **On hover**, **Off** to **Rows and hover**, or **On hover** to **Rows and hover**) shows a tailored notice first; stepping down applies immediately and clears disallowed cached text. In pinned details, **Read command** or **Read purpose** reads any field left **Off** (or **Read command and purpose** if both are **Off**) for just that run without changing the saved mode. The purpose uses the crewmate’s description when the launched shell command matches exactly, or a guess such as **Tests** if the program name gives a clue. Unrecognized or unreadable commands, ended runs, finished runs, and paired queues leave these details out.

If you pin a waiting run on the home computer, **Move to front** drafts a message asking to move the task to the front of the queue while still waiting for room (omitted when known to be #1, and keeping a warning note when other urgent tasks are already ahead or order is uncertain), and **Skip wait…** opens separate capacity-override choices. Nothing is sent until you send it.

When you turn on **Ask for several waiting tasks** under the full list's **Customize**, a **Pick** button appears beside Waiting for this computer's queue. Pick individual tasks or a project, then choose **Go first** or **Let others go first** to draft one message. Priority applies to the whole task; already running heavy runs keep going. Nothing is sent until you send it. The option is off until you turn it on and is remembered. A message that would exceed 500 characters is not drafted; select fewer tasks. Skipping the wait remains a one-task ask.

When a project is focused in Infinitary, runs from other projects dim and the task on screen is highlighted.

Four more things are off until you turn them on. **Finished runs** lists runs that ended recently, going back **1 h** by default and up to **All kept**. **Reserved room** draws what Infinitary keeps back as a block at the end of each **Room map** bar. With it off, a divider marks where that room begins, and pointing at the empty end says what is kept back. **Memory owners** lets you press the RAM bar to see a breakdown and draft a request for a read-only cleanup look. Its displayed amounts round together to the RAM bar's one-decimal total. In the full list's **Customize**, **Waiting history** adds a button that opens a chart of the past queue and recorded arrivals, starts and departures in the last hour. The chart labels the range it can show, which may be shorter than a day or the retained journal. It reconstructs counts from a diagnostic record that can miss events, and leaves gaps when the line stops or all waiting runs leave before it refills. The current count comes from the queue itself. History is read only while open and is not saved.

### Live CPU and memory

On Linux and macOS, the panel compares what each run really uses with what it asked for. It checks every 5 seconds unless you change that with the clock button.

It counts the programs the run started, in any process group. It shows a dash when it can tell that some CPU went uncounted or was not this run's. Some things it cannot see:

- It misses a program that detaches from the run before a check first sees it.
- It cannot read the last CPU of a program that outlives its parent, such as a closing browser's pages.
- A run that only holds a place while another program does the work reads near 0. [Measure placeholder runs](#placeholder-runs), off by default, reads some of these on Linux.
- macOS does not say what a program used just before it ended, so CPU reads low there while a run starts many short programs.

A Windows computer shows real use only as a [paired computer](#see-another-computers-queue). As the home computer it shows requests and computer totals.

#### Placeholder runs

Some heavy runs do their work outside the run and only keep a place in the queue while they do, through Infinitary's `scripts/heavy-run-hold.sh`. To measure the work itself, open the chart button's menu or the full list's **Customize**, tick **Measure placeholder runs** and press **Turn on**. It works on a Linux home computer and is off until you turn it on. Such a run then also counts the program the helper names, and all that program started.

What turning it on costs:

- The panel then reads a command line: that of each running run's first program, when that program is `sh`. It reads it once per run and keeps only the program number from it, in memory.
- It depends on the helper's name and the way it is started. If an Infinitary update changes either, these runs read near 0 again.

The named program is counted only if it started the run, directly or through other programs. To turn it off, untick the box. A paired Linux computer has [its own setting](helper/README.md#placeholder-runs).

### More than one computer

If you have paired work computers, a bar at the top lets you pick which one to look at. It shows the chosen computer's status dot and name, a `Home` tag if it is the home computer, and how many computers there are. A small alert count covers the other computers that are offline or short of memory.

Open the bar to compare CPU and RAM across all of them. With 6 or more computers you also get a filter box. Each window keeps its own choice, so switching in one does not affect the others.

A window shows the queue of the computer it chose once that computer [sends it](#see-another-computers-queue), along with what its runs use where that computer can read it. With only one computer there is no picker on the rail or the full list, and you see that computer's totals and queue, as in the other pictures.

### When folded or stopped

The folded header still shows how many runs are running and waiting. Long waits and recent starts come first.

If the panel's background process stops, the rail, full list and folded header drop the old runs and say so, with the time the queue was last read. Press the orange dot beside the panel's title, then **Retry**, to start it again. The CPU and RAM totals stay live in the meantime.

## Views at a glance

<p align="center">
  <img src="docs/rail-room.webp" alt="Room map view on the side rail showing processor and memory room bars, idle asks, and other apps" width="260">
  <img src="docs/rail-tiles.webp" alt="Tiles view on the side rail with a block for each running and waiting run" width="260">
  <img src="docs/rail-timeline.webp" alt="Timeline view on the side rail showing waiting and running intervals" width="260">
</p>

<p align="center">
  <img src="docs/details.webp" alt="Full list view with a waiting run's details pinned open, showing Memory now, Move to front and Skip wait" width="760">
</p>

<p align="center">
  <img src="docs/computer-picker.webp" alt="Open computer picker dropdown on the side rail showing the active home computer, alert pill, filter box, and paced CPU and RAM percentages across six fictional computers" width="320">
</p>

<details>
<summary>Another screenshot: Skip wait</summary>
<p align="center">
  <img src="docs/rail-ask.webp" alt="A waiting run pinned on the side rail with Move to front, Skip wait capacity-override choices and computer capacity check" width="320">
</p>
</details>

## Install

Because this panel includes `server.ts`, Infinitary cannot add it directly from a Git URL. Ask Infinitary instead:

> Build a personal panel named heavy-run-queue from the files in https://github.com/albertc71/heavy-run-queue-panel

<details>
<summary>Manual install and updates</summary>

Copy the panel's TypeScript and CSS files, `manifest.json`, `cards/`, and `LICENSE` into a folder named `heavy-run-queue` inside your personal panels folder. You don't need `docs/`, `helper/`, `tests/` or this README to run it.

| System | Folder |
| --- | --- |
| Windows | `%APPDATA%\infinitary\fleet\personal\heavy-run-queue` |
| macOS | `~/Library/Application Support/infinitary/fleet/personal/heavy-run-queue` |
| Linux | `~/.config/infinitary/fleet/personal/heavy-run-queue` |

To update, copy the newer files over the same folder, and reopen Infinitary if the older version still shows. If your copy is from before 1.1.0, delete `cards/line.css`, and `request-group.tsx` if you have it.

</details>

The panel stays hidden if the queue is empty when it first looks. It shows anyway if its background process has stopped, if this window kept a paired computer selected in the picker, or if the queue may be missing runs. If work is active or waiting and the panel does not appear, quit and reopen Infinitary.

On Windows the queue comes from Infinitary's log alone, so the panel sometimes says that it may be missing runs or still show ended ones. That clears by itself as runs start and end.

## See another computer's queue

Choose the computer in the picker. While its queue is not arriving, the panel shows one line with the next command and the computer to run it on:

1. On the home computer, install the receiver. If its firewall blocks port 28722, open it.
2. On the other computer, install the sender. It prints one more line to run on the home computer.

For now the home computer has to run Linux. The other one can run macOS, Linux or Windows. Both have to be on the same network, and need Git and Node 24 or later. The [helper's guide](helper/README.md) says how to check it, remove it, and what it opens.

## Privacy and permissions

Personal panels run as your own code without Infinitary checking them. Review `server.ts`, `proc-usage.ts`, `memory-owners.ts` and the files ending in `.server.ts` before installing.

- From Infinitary's data folder, the panel reads `load/holds.json`. While a run is saved, **Finished runs** is on, or waiting history is open, it also reads up to the last 1 MiB of `load/journal.jsonl`.
- On Windows it reads only `load/journal.jsonl` there. Opening `holds.json` or watching its folder can make Infinitary's next save fail, and then no heavy run starts until Infinitary restarts.
- On Linux, while a surface has active runs, it reads every program's `/proc/<pid>/stat` line: its number, name, state, parent, group, start time, and CPU and memory counters. This is how it finds the programs each run started. Between checks it keeps the numbers and counters of those programs, and of any that had just started, in memory only and without names. It never reads environments, and never writes any of this to disk. [Measure placeholder runs](#placeholder-runs), when on, reads the command line of each running run's first program, only when that program is `sh`, once per run, and keeps only the program number the helper's line holds.
- On Linux, after you set **Run command** or **Run purpose** to **On hover** or **Rows and hover**, or confirm reading one run, the panel reads the relevant queue wrapper’s command line and current folder. Batch row reads return only fields set to **Rows and hover** and never scan session files for an **On hover**-only purpose; **On hover** reads accept only one run at a time. Stepping a field down cancels in-flight server reads for that field. **Run purpose** also reads the caller’s shell arguments and a bounded tail of that task’s local session files. It never guesses a description from a nearby tool call. Passwords and tokens in recognizable argument, URL and key formats are hidden on the server. A value under an ordinary name or in an unrecognized format can still show. When you view your home queue from another device signed in to Infinitary, that device can show commands, folders and purposes using the saved display options or a one-run read. The tailored notice before each widening or one-run opt-in explains this. The panel keeps run text in memory, not in the saved queue, the journal or the paired feed; choosing a paired computer’s own queue does not show that computer’s run text.
- On macOS it does the same with the system's `ps`, asking only for every program's number, parent, group, CPU time, memory, state and start time.
- With Memory owners enabled and its split open on Linux, it reads cgroup v2 `memory.stat` counters (`anon`, `shmem` and `kernel`) for crew sessions, Infinitary, apps and the desktop. It keeps only aggregate memory counters in memory, never reads app arguments or environments, and does not save these readings. It stops these reads when the split closes. Other platforms and paired computers keep the single total.
- From Infinitary it reads computer resources (for this computer and any paired work computers), task details, the board’s project keys when a project is focused, and project names while the group picker is open. While the memory split is open, it also uses task IDs and activity from the board to group crew sessions.
- Once a paired computer is chosen or a receiver is installed, it reads the receiver's settings and the queues it received. While a queue is not arriving, it also reads ufw's saved rules, the route table and the list of network interfaces so it can name the next step. It opens no network connection and changes none of these.
- It does not send messages by itself.

The [helper](helper/README.md) is separate and optional. It sends task keys, times, wait reasons, and the CPU and memory runs asked for, use or reached. It never sends commands or file names. It reads command lines only on a Linux computer where you turn on [its placeholder runs setting](helper/README.md#placeholder-runs). On Windows it reads each run's use from the Windows job that Infinitary puts the run in, and never reads a command line.

## Shortcuts and commands

The **Show heavy-run details** command opens the full list card, and so does the list button in the header.

- **Tab** moves between runs and controls.
- **Up** and **Down** move between choices in the view menu or computer dropdown.
- **Enter** or **Space** selects a choice or pins a run's details.
- **Escape** closes menus, dropdowns and pinned details. If you have typed in the computer filter, it clears that first.

## Development

Run the tests (Node 24 or later):

```sh
node --test tests/*.test.mjs
```

To regenerate the documentation pictures from fictional data, see the [screenshot renderer](tests/screenshots/README.md).

On Linux, `node tests/live-memory-owners.mjs` runs a separate manual check against the current computer's cgroups and queue. It prints reconciliation results and timing, not memory readings, and keeps no readings on disk. Its crew activity is a stand-in; it does not test the installed host.

## License

[MIT](LICENSE)
