<div align="center">

# Heavy-run queue

**See which builds and test suites are running on this computer — and what is waiting in line.**

A personal side-rail panel for Infinitary that shows live resource usage, wait reasons, and quick ways to ask a task to start sooner.

<br>

<img src="docs/rail-zen.webp" alt="Zen view on the side rail showing smooth CPU and RAM totals, running usage and waiting runs" width="320">

<sub>Screenshots use fictional tasks from an offline renderer.</sub>

</div>

## What it does

- **Four views** — Switch between **Zen** (default), **Room map**, **Tiles**, and **Timeline** using the chart button in the header. Choose **Show in** for the rail, full list, or both, and tune each surface under the **Rail** and **Full list** tabs.
- **CPU and RAM totals** — Matching smooth bars show **This computer** (default) or **Running only**; hide them separately on the rail and full list.
- **Paired computer picker** — When paired work computers are connected, a single-row selector bar shows the active computer's status dot, name, `Home` tag, an alert pill counting other offline or pressure-warning machines, and the total count. Open the dropdown to compare paced CPU and RAM percentages across the fleet (with a filter input at 6 or more computers) and switch per window without affecting other windows. Each window shows the queue of the computer it chose, and what its runs use where that computer can read it, once that computer [sends it](#see-another-computers-queue). With only one computer, the picker is hidden on both the rail and the full list, and the panel shows that computer's totals and queue, as in the other pictures.
- **Zen usage style** — Choose **Text** (default) or **Meters** on running rows, separately for the rail and full list. Meters follow the **Run use** setting (**Meters**, **Recent trends**, or **On hover**).
- **Room map** — Each bar is this computer. When what runs ask or hold, plus other apps where they use any, passes what this computer has, the outline still ends at the computer's size and the amount past it hangs outside as an orange dashed striped end; hover it for how far past the computer it is and what the bar counts, or keep it open to open the runs it covers.
- **Live CPU and memory** — On Linux and macOS, see real usage against each run's request (checked every 5 seconds by default; adjustable with the clock button). It counts the programs the run started, in any process group, and shows a dash when it can tell that some CPU went uncounted or was not this run's. It misses a program that detaches from the run before a check first sees it, and cannot read the last CPU of one that outlives its parent, such as a closing browser's pages. A run that only holds a place while another program does the work reads near 0, because Infinitary does not say which program that is. macOS does not say what a program used just before it ended, so there CPU reads low while a run starts many short programs. A Windows computer shows real use only as a [paired computer](#see-another-computers-queue); as the home computer it shows requests and computer totals.
- **Run details & Ask to start sooner** — Hover or click any run for timing, wait notes, and whether its memory fits now. Pinned waiting runs let you draft a request to mark a task urgent or skip the wait (nothing is sent until you send it).
- **Follows your focus** — When a project is focused in Infinitary, runs from other projects dim and the task on screen is highlighted.
- **Optional history & reserve** — Turn on **Finished runs** to review recent completed runs (**1 h** default, up to **All kept**) and **Reserved room** to show the headroom Infinitary keeps back.
- **Says when it has stopped** — If the panel's background process stops, the rail, full list and folded header drop the old runs and say so, with the time the queue was last read. Press the orange dot beside the panel's title, then **Retry**, to start it again. CPU and RAM totals stay live.
- **Compact when folded** — Shows running and waiting counts on the collapsed header, surfacing long waits and recent starts first.

## Views at a glance

<p align="center">
  <img src="docs/rail-room.webp" alt="Room map view on the side rail showing processor and memory room bars, idle asks, and other apps" width="260">
  <img src="docs/rail-tiles.webp" alt="Tiles view on the side rail with a block for each running and waiting run" width="260">
  <img src="docs/rail-timeline.webp" alt="Timeline view on the side rail showing waiting and running intervals" width="260">
</p>

<p align="center">
  <img src="docs/details.webp" alt="Full list view with a waiting run's details pinned open, showing Memory now and Ask to start sooner" width="760">
</p>

<p align="center">
  <img src="docs/computer-picker.webp" alt="Open computer picker dropdown on the side rail showing the active home computer, alert pill, filter box, and paced CPU and RAM percentages across six fictional computers" width="320">
</p>

<details>
<summary>More screenshots — Ask to start sooner</summary>
<p align="center">
  <img src="docs/rail-ask.webp" alt="A waiting run pinned on the side rail with Ask to start sooner choices and computer capacity check" width="320">
</p>
</details>

## Install

Because this panel includes `server.ts`, Infinitary cannot add it directly from a Git URL. Ask Infinitary instead:

> Build a personal panel named heavy-run-queue from the files in https://github.com/albertc71/heavy-run-queue-panel

<details>
<summary>Manual install and updates</summary>

Copy the panel's TypeScript and CSS files, `manifest.json`, `cards/`, and `LICENSE` into a folder named `heavy-run-queue` inside your personal panels folder. (`docs/`, `helper/`, `tests/`, and this README are not needed to run it.)

| System | Folder |
| --- | --- |
| Windows | `%APPDATA%\infinitary\fleet\personal\heavy-run-queue` |
| macOS | `~/Library/Application Support/infinitary/fleet/personal/heavy-run-queue` |
| Linux | `~/.config/infinitary/fleet/personal/heavy-run-queue` |

To update, copy the newer files over the same folder and reopen Infinitary if the older version still shows. If updating from 1.0.0, remove `request-group.tsx` and `cards/line.css`.

</details>

The panel stays hidden while the queue is empty on its first reading, unless its background process has stopped, this window kept a paired computer selected in the picker, or the queue may be missing runs. If work is active or waiting and it does not appear, quit and reopen Infinitary.

On Windows the queue comes from Infinitary's log alone, so the panel sometimes says that it may be missing runs or still show ended ones. That clears by itself as runs start and end.

## See another computer's queue

Choose the computer in the picker. While its queue is not arriving, the panel shows one line with the next command and the computer to run it on:

1. **Home computer** — install the receiver. If its firewall blocks port 28722, open it.
2. **The other computer** — install the sender. It prints one more line to run on the home computer.

The home computer has to run Linux for now. The other one can run macOS, Linux or Windows. Both have to be on the same network, and need Git and Node 24 or later. The [helper's guide](helper/README.md) says how to check it, remove it, and what it opens.

## Privacy and permissions

Personal panels run as your own code without Infinitary checking them. Review `server.ts`, `proc-usage.ts` and the files ending in `.server.ts` before installing.

- Reads `load/holds.json` and, while a run is saved or **Finished runs** is on, up to the last 1 MiB of `load/journal.jsonl` from Infinitary's data folder.
- On Windows, reads only `load/journal.jsonl` there. Opening `holds.json` or watching its folder can make Infinitary's next save fail, and then no heavy run starts until Infinitary restarts.
- On Linux, while a surface has active runs, reads every program's `/proc/<pid>/stat` line: its number, name, state, parent, group, start time, and CPU and memory counters. This finds the programs each run started. Between checks it keeps, in memory only, the numbers and counters of those programs and of any that had just started, but no names. It never reads command arguments or environments, and never writes any of this to disk.
- On macOS, does the same with the system's `ps`, asking only for every program's number, parent, group, CPU time, memory, state and start time.
- Reads computer resources (this computer and any paired work computers), task details, and (when a project is focused) the board's project keys from Infinitary.
- Once a paired computer is chosen, or a receiver is installed, reads the receiver's settings and the queues it received. While a queue is not arriving it also reads ufw's saved rules, the route table and the list of network interfaces, to name the next step. It opens no network connection and changes none of these.
- Does not send messages by itself.

The [helper](helper/README.md) is separate and optional. It sends task keys, times, wait reasons, and the CPU and memory runs asked for, use or reached; never commands or file names. On Windows it reads each run's use from the Windows job that Infinitary puts the run in, and never a command line.

## Shortcuts and commands

- **Show heavy-run details** command (or the list button) opens the full list card.
- **Tab** moves between runs and controls; **Up** or **Down** moves between choices in the view menu or computer dropdown; **Enter** or **Space** selects or pins details; **Escape** clears a computer filter query first, then closes menus, dropdowns, or pinned details.

## Development

Run the tests (Node 24 or later):

```sh
node --test tests/*.test.mjs
```

See the [screenshot renderer](tests/screenshots/README.md) to regenerate documentation pictures from fictional data.

## License

[MIT](LICENSE)
