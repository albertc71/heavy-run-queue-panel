# Heavy-run queue

A side-rail panel for Infinitary that shows which heavy runs are going on this computer, which
tasks are waiting and why, and what each waiting run asked for.

<p align="center">
  <img src="docs/rail.png" alt="Heavy-run queue on the side rail: Running 1 with ENG-41 Compile bundle and a dimmed DOC-2 Index search marked ended; Waiting 6 with OPS-12 Full test suite marked ×2 and 14m, WEB-19 Narrow layout, API-8 Release notes, Show all 5 waiting tasks, and the ⋯ menu button" width="320">
</p>

Adding this panel from its git address is refused because it ships `server.ts`, which it needs to
read Infinitary's saved queue files. Paste this sentence into Infinitary instead:

> Build a personal panel named heavy-run-queue from the files in https://github.com/albertc71/heavy-run-queue-panel

## Add it to Infinitary

To add it by hand instead, copy the runtime files into a folder named `heavy-run-queue` in your
personal panels folder (`fleet/personal` inside Infinitary's data folder):

| System  | Folder |
| ------- | ------ |
| Windows | `%APPDATA%\infinitary\fleet\personal\heavy-run-queue` |
| macOS   | `~/Library/Application Support/infinitary/fleet/personal/heavy-run-queue` |
| Linux   | `~/.config/infinitary/fleet/personal/heavy-run-queue` |

Copy `manifest.json`, `panel.tsx`, `server.ts`, `line.ts`, `journal.ts`, `words.ts`, `use-line.ts`,
`pace.tsx`, `priority-mark.tsx`, `queue.css`, the `cards/` folder and `LICENSE`, which the MIT
license asks every copy to keep. The `docs/` and `tests/` folders and this README can stay out.
The panel stays hidden on the rail while nothing runs or waits; if a heavy run is active or
waiting and the panel still does not appear on its own, quit and reopen Infinitary.

Read `server.ts` before you copy it in or ask Infinitary to build it. Infinitary does not check a
personal panel's code, and this one runs inside the app as your own code. It reads two files in
the app's data folder and never sends a message itself.

## Update it

Copy the newer files over the same `heavy-run-queue` folder, then reopen Infinitary if the panel
still shows an older version. If you are updating from 1.0.0, remove `request-group.tsx` and
`cards/line.css`. This version is 1.1.0.

## What it does

- **Running.** Shows `Running` with one row per task and the count of live runs. A task with
  several runs shows a `×N` count and its longest run. A run whose program has ended follows as
  a dimmed row marked `ended`.
- **Waiting.** Shows `Waiting` with one row per task, longest wait first, up to three tasks. A
  task with several waits shows a `×N` count and its longest wait. Any remaining tasks sit behind
  **Show all N waiting tasks**. The panel does not predict who starts next; Infinitary ranks waits
  by task priority, then the least memory the task already holds, then arrival. See
  [heavy runs](https://github.com/infinitary-labs/infinitary-apps/blob/v0.8.19/docs/heavy-runs.md).
- **Rail rows.** Each row shows a status dot, the task's priority mark (`Urgent`, `High`,
  `Normal` or `Low`), its key and a short title. Click a row to open the task. A run whose task
  record cannot be found says `Closed task`, never a raw id; a closed task that resolves keeps
  its key and title and says `closed`. Rest on a priority mark, or Tab to it, to read its name.
- **Notes.** A waiting run can say when it was first in line and why it did not start then: only
  so many processors and GB were free, the computer was low on memory, or Infinitary could not
  tell how much was free. It can also say how many times the task asked (`Asked N times since ...`).
  A note is what was recorded then, not a prediction.
- **Full list.** **Show details** or **Show all N waiting tasks** opens the full list card
  (`Heavy-run queue · this computer`), showing one block per task with what each run `asked for`
  and its `time`. Under 560 pixels wide, those facts stack.

<p align="center">
  <img src="docs/full-list.png" alt="The full list card with Running 1 and Waiting 6 · longest wait first: one block per task showing asked for, time, plain-word notes, a closed task note for ENG-9, and Ask to start sooner buttons" width="760">
</p>

- **How often it checks.** The **⋯** button at the end of the rail's footer opens **How often to
  check** with four choices: **Check every 5 seconds** (`Default`), **Check every 15 seconds**,
  **Check every 30 seconds** and **Check every minute**. A change to the saved line also shows up
  about a second later. **Last read at** appears only when a reading is more than two minutes old.
- **Empty and unreadable states.** If nothing is running or waiting when the panel first reads the
  line, it stays hidden on the rail. After it has shown runs and the line empties, it stays on
  the rail showing `Nothing running` and `Nothing waiting` for two minutes, then hides itself. If
  `holds.json` can't be read or has changed shape, the rail and full list say so.

## Ask to start sooner

Each active task on this computer with a valid key, a priority and identified waiting runs gets one
**Ask to start sooner** button covering all of that task's waiting runs. It opens three explained
choices:

- **Make the task urgent** — its runs go ahead of less urgent ones, and still wait for room
  (disabled with `Already urgent.` when the task is already urgent).
- **Skip the wait for this version of its work** — its runs start even when the computer is full.
- **Skip the wait until the task ends** — every later run of this task starts even when the
  computer is full.

<p align="center">
  <img src="docs/ask-sooner.png" alt="Ask to start sooner opened on OPS-12: three explained choices covering all 2 of its waiting runs, a warning that the computer may slow down or run out of memory, Write the message and Cancel" width="760">
</p>

The panel rereads the line and checks the board before enabling **Write the message**. A change
to the task's eligibility, identity, priority or waiting runs closes the choice (a title edit or a
new recorded work version does not), and an open choice closes after one minute. **Skip the wait
for this version of its work** drafts an override for whatever recorded version the task has when
you send it. **Cancel** discards it; **Write the message** places one editable line at the head of
the main message box, and nothing is sent until you send it.

## Keys and commands

Tab reaches buttons, priority marks and task keys. Enter or Space presses a button, and Enter on
a task key in the full list opens that task's record. In the **⋯** menu, the arrow keys move
between choices, Enter or Space picks one, and Escape closes it.

The panel also answers the header button **Show details** and the command **Show heavy-run details**.

## What it reads

- `load/holds.json` in Infinitary's data folder: each heavy run's task, state, declared
  processors and memory, and when it joined and started.
- `load/journal.jsonl` in the same folder, its last 1 MiB at most, and only while a run is
  saved: when a run's program ended, how often a task asked for a run, and the latest block
  recorded for each waiting run, read in one pass.
- From the app: open tasks on the board (`tasks.board`), and closed tasks by id (`tasks.detail`)
  for key, title, status and priority.

A reading still shows when this window's clock is slightly behind the clock that took it.

## Limits

- Neither file has a published shape. If an Infinitary update changes `holds.json`, the panel
  says it can't read the line until updated. If only `journal.jsonl` changes, the panel keeps
  working without the ended, block and ask-count notes.
- It shows this computer's line only, not other computers the app works with.

## Files and folders

- `manifest.json` — panel name, maker, version (`1.1.0`), reads, card view, header button and command
- `panel.tsx` — side-rail view, 2-minute hide timer and footer
- `pace.tsx` — **⋯** check-pace menu
- `priority-mark.tsx` — `Urgent`, `High`, `Normal` and `Low` marks
- `server.ts` — reads and watches `load/holds.json` and `load/journal.jsonl`
- `journal.ts` — one-pass reader for exit, block and ask-count details
- `line.ts` — reading validation, grouping by task and saved-order sections
- `use-line.ts` — line and task-board/detail subscriptions
- `words.ts` — shared labels, time formatting and pace choices
- `queue.css` — styles for the rail, menu and full-list card
- `cards/` — full-list card and request UI:
  - `cards/line.tsx` — full-list card (`Heavy-run queue · this computer`)
  - `cards/ask.tsx` — **Ask to start sooner** choices and draft flow
  - `cards/requests.ts` — target matching and drafted message text
- `docs/` — README pictures rendered from the panel's own code with made-up tasks (`rail.png`, `full-list.png`, `ask-sooner.png`)
- `tests/` — unit and bounded checks (`journal.test.mjs`, `line.test.mjs`, `requests.test.mjs`)
- `LICENSE` and `README.md`

## Checks

Run `node --test tests/*.test.mjs` with Node 24 or later. The tests use no live queue.

## License

[MIT](LICENSE)
