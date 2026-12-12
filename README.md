# Heavy-run queue

A side-rail panel for Infinitary that shows this computer's saved heavy runs: what is running,
what is waiting in arrival order, and what each task's waiting runs ask for. It reads the app's
own saved files, shows a snapshot, and never starts, stops, reorders or overrides a run.

<p align="center">
  <img src="docs/clip-rail-sections.webp" alt="The panel on a dark rail: Running 1 with one live run and one dimmed exited run, Arrival order 6 with the first three waiting runs, then Whole line · 3 more, where the pointer comes to rest" width="420">
</p>

The clips below show the panel's features. They are rendered by the panel's own code in a
headless browser, with made-up tasks and times.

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

  <img src="docs/clip-priority-mark.webp" alt="Resting on the Urgent mark of the waiting task OPS-12 shows the label Urgent; resting on the mark of DOC-3 shows Normal; then keyboard focus moves between the marks" width="420">

- **Blocks.** A waiting run can show the latest block the journal recorded for it, with the time
  and the reason: memory pressure, the room available, or no capacity reading. A block is what
  was observed then, not why the run waits now.
- **Tries.** How many times the task asked for a run of that size since it last started one. It
  shows only from two asks on. Resting on a row shows its exit time or its block and tries.

  <img src="docs/clip-rail-rest.webp" alt="Resting on the exited run ENG-44 shows when its program exited; resting on the waiting run DOC-3 shows its recorded memory-pressure block and that its task asked three times" width="420">

- **Whole line.** A card with one row per run: its task key and title, its state, its declared
  processors and memory, its age and its tries. Running runs come first, then exited, then waiting.
  A task at Urgent shows **Already urgent**, and a block sits under its task.

  <img src="docs/clip-whole-line.webp" alt="The Whole line card: a row for each run with its state, declared processors and memory, age and tries; OPS-12 shows Already urgent; blocks sit under their tasks" width="760">

- **Narrow cards.** Each run stacks into its task, then its facts, then its buttons.

  <img src="docs/clip-narrow-card.webp" alt="The Whole line card at about 470 pixels wide: each run stacks into its task, then a line of facts, then its buttons" width="420">

- **Empty and unreadable states.** With no runs in the line, the rail hides itself, and the card
  says there are no heavy runs. If the saved file can't be read, the rail says so.

  <img src="docs/clip-unreadable.webp" alt="The rail when the saved line can't be read: This computer, Can't read this computer's heavy-run line, and a note that its saved file can't be read or has changed shape" width="420">


## Requests from Whole line

Each active task on this computer with a known key, a priority and identified waiting runs gets
two buttons on the row of its first waiting run. They cover all of its waiting runs. Tab to a
button and press Enter or Space. The review opens under that row. The panel rereads the line and
checks the board before it offers a draft. A change to the task, its priority or its waits clears
the review, and a review closes after a minute with a notice to review again.

- **Request urgent** asks for priority 0 (Urgent) on the task until it is changed. Capacity
  checks still apply, and the next slot is not guaranteed. A task already at Urgent shows
  **Already urgent**.

  <img src="docs/clip-request-urgent.webp" alt="Request urgent on DOC-3 opens a review that names its two waiting runs and warns about the change; Draft urgent request puts one line in the message field, which says Draft only" width="760">

- **Review override** lists every waiting declaration. Choose either the current recorded version
  only, or the rest of the task across versions. An override is not a one-run exception. It can
  bypass queue order, processor and memory limits, and missing readings, so the computer running
  the task may slow down or run out of memory. No start time is promised.

  <img src="docs/clip-review-override.webp" alt="Review override on ENG-60 opens a review and Cancel closes it; then the review on DOC-3 shows the bypass warning and the two scope choices, and drafting the rest-of-task override puts its line in the message field" width="760">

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
