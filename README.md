# Heavy-run queue

A side-rail panel for Infinitary that shows this computer's saved heavy runs: what is running,
what is waiting in arrival order, and what each task's waiting runs ask for. It reads the app's
own saved files, shows a snapshot, and never starts, stops, reorders or overrides a run.

## Add it to Infinitary

This panel can't be added from its git address. Infinitary mounts no added panel that ships a
`server.ts`, and this one needs its `server.ts` to read the line. Put it in your personal panels
folder instead, or ask Infinitary to build it from these files:

> Build a personal panel named heavy-run-queue from the files in https://github.com/albertc71/heavy-run-queue-panel

Copy the panel's files into a folder named `heavy-run-queue` in the personal panels folder, which
is `fleet/personal` in the app's data folder:

| System  | Folder |
| ------- | ------ |
| Windows | `%APPDATA%\infinitary\fleet\personal\heavy-run-queue` |
| macOS   | `~/Library/Application Support/infinitary/fleet/personal/heavy-run-queue` |
| Linux   | `~/.config/infinitary/fleet/personal/heavy-run-queue` |

You need `manifest.json`, `panel.tsx`, `server.ts`, `line.ts`, `use-line.ts`, `request-group.tsx`,
`priority-mark.tsx`, `queue.css`, the `cards` folder and `LICENSE`, which the MIT license asks
every copy to keep. The `docs` and `tests` folders and this README can stay out. If the panel
does not appear on its own, quit and reopen Infinitary.

Read `server.ts` before you copy it in or ask for it to be built. Infinitary does not check
personal panels' code, and this one runs inside the app as your own code. It reads two files
in the app's data folder and never sends a message itself.

## Update it

Copy the newer files over the same folder, keeping the name `heavy-run-queue`, then reopen
Infinitary if the panel still shows the old version.

## What it does

- **Running.** Runs saved as running that have no recorded program exit. Exited runs follow as
  dimmed rows; rest on one for the time its program exited.
- **Arrival order.** Up to three waiting runs, in saved order. The rest sit behind **Whole line
  · N more**. The panel shows arrival order and does not predict rank. Infinitary ranks waits by
  task priority, then the least memory the task already holds, then arrival. See
  [heavy runs](https://github.com/infinitary-labs/infinitary-apps/blob/v0.8.18/docs/heavy-runs.md).
- **Rail rows.** Each row shows a status dot, the task's priority mark, its key and its title.
  Click a row to open the task. A run whose task is not on the board shows its ID and no link.
- **Priority marks.** Urgent, High, Normal or Low. Rest on the mark, or Tab to it, to read its
  name. Priority and titles update from the board as they change, not on the file read.
- **Whole line.** A card with one row per run: its task key and title, its state, its declared
  processors and memory, its age and its tries. Running runs come first, then exited, then waiting.
- **Blocks.** A waiting run can show the latest block the journal recorded for it, with the time
  and the reason: memory pressure, the room available, or no capacity reading. A block is what
  was observed then, not why the run waits now.
- **Tries.** How many times the task asked for a run of that size since it last started one. It
  shows only from two asks on.
- **Narrow cards.** Each run stacks into its task, then its facts, then its buttons.

## Requests from Whole line

Each active task on this computer with a known key, a priority and identified waiting runs gets
two buttons on the row of its first waiting run. They cover all of its waiting runs. Tab to a
button and press Enter or Space. The review opens under that row. The panel rereads the line and
checks the board before it offers a draft. A change to the task, its priority or its waits clears
the review, and a review closes after a minute with a notice to review again.

- **Request urgent** asks for priority 0 (Urgent) on the task until it is changed. Capacity
  checks still apply, and the next slot is not guaranteed. A task already at Urgent shows
  **Already urgent**.
- **Review override** lists every waiting declaration. Choose either the current recorded version
  only, or the rest of the task across versions. An override is not a one-run exception. It can
  bypass queue order, processor and memory limits, and missing readings, so the computer running
  the task may slow down or run out of memory. No start time is promised.

**Cancel** discards the review. **Draft** puts one editable line at the head of the main message
field, and nothing is sent until you send it. The draft asks Infinitary to recheck the wait first
and to stop if it no longer holds. An override draft says to stop rather than widen its scope or
replace an existing exception.

## Keys and commands

Tab reaches the buttons, marks and task keys. Enter or Space presses a button. Enter on a task
key in Whole line opens that task's record, as a click does.

The panel also answers a header button and a command, both named to open the whole line: the
command is **Open the whole heavy-run line**.

## What it reads

- `load/holds.json` in the app's data folder: each heavy run's task, whether it runs or waits,
  its declared processors and memory, and when it joined and started.
- `load/journal.jsonl` in the same folder, its last 1 MiB at most: when a run's program exited,
  how often a task asked for a run, and the latest block recorded for each waiting run.
- From the app: the open tasks on the board, with their IDs, keys, titles, status, priority and
  placement.

It keeps its latest reading in its own panel storage and reads the files once a minute, on
mount, when the rail expands and when a request review opens.

## Limits

- Neither file has a published shape. If an Infinitary update changes `holds.json`, the panel
  says it can't read the line until it is updated. If only the journal changes, the panel keeps
  working without the exited, block and tries details.
- It shows this computer's line only, not other computers the app works with.

## Files

`panel.tsx` draws the rail, and `cards/line.tsx` draws the Whole line card with `cards/line.css`.
`server.ts` reads the files, `line.ts` checks their shape and words what the panel shows, and
`use-line.ts` holds the panel's reads. `priority-mark.tsx` draws the priority marks,
`request-group.tsx` handles reviews and drafts, and `cards/requests.ts` matches waits to tasks
and words each request. `queue.css` styles the rail, and `manifest.json` names the panel, its
maker and version, its card, its header button and its command.

## Checks

Run `node --test tests/*.test.mjs` with Node 24 or later. The tests use no live queue.

## License

[MIT](LICENSE)
