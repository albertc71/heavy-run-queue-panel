# Heavy-run queue

A side-rail panel for Infinitary that shows this computer's saved heavy runs: what is running,
what is waiting, and what each task's waiting runs ask for. It reads the app's own saved files,
shows a snapshot, and never starts, stops, reorders or overrides a run.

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

You need `manifest.json`, `panel.tsx`, `server.ts`, `line.ts`, `journal.ts`, `words.ts`,
`use-line.ts`, `pace.tsx`, `priority-mark.tsx`, `queue.css`, the `cards` folder and `LICENSE`,
which the MIT license asks every copy to keep. The `docs` and `tests` folders and this README
can stay out. If the panel does not appear on its own, quit and reopen Infinitary.

Read `server.ts` before you copy it in or ask for it to be built. Infinitary does not check
personal panels' code, and this one runs inside the app as your own code. It reads two files
in the app's data folder and never sends a message itself.

## Update it

Copy the newer files over the same folder, keeping the name `heavy-run-queue`, then reopen
Infinitary if the panel still shows the old version. Remove `request-group.tsx` and
`cards/line.css` if a previous copy still has them. This version is 1.1.0.

## What it does

- **Running.** One row per task. A task with several runs shows a count. The time is the longest
  run. A run whose program has ended follows as a dimmed row marked ended.
- **Waiting.** One row per task, longest wait first, up to three tasks. A task with several waits
  shows a count and its longest wait. The rest sit behind **Show all N waiting tasks**. The panel
  does not predict which run starts next. Infinitary ranks waits by task priority, then the least
  memory the task already holds, then arrival. See
  [heavy runs](https://github.com/infinitary-labs/infinitary-apps/blob/v0.8.19/docs/heavy-runs.md).
- **Rail rows.** Each row shows a status dot, the task's priority mark, its key and a short title.
  Click a row to open the task. A run whose task is not on the board says Closed task, never a raw id.
  A closed task keeps its key and title, and says the task is closed.
- **Priority marks.** Urgent, High, Normal or Low. Rest on the mark, or Tab to it, to read its name.
- **Notes.** A waiting run can say when it was first in line and why it did not start then: the
  computer was low on memory, how much was free, or that Infinitary could not tell. It can also say
  how many times the task asked. A note is what was recorded then, not a prediction.
- **Show details.** The full list is one block per task. Each run shows what it asked for and how
  long it has waited. Under 560 pixels wide, those facts stack.
- **How often it checks.** The **⋯** button at the end of the rail's last line opens the
  choices **Check every** 5 seconds, 15 seconds, 30 seconds or minute. 5 seconds is the default,
  the current choice has a check, and one pick changes it. A change to the saved line also shows
  up about a second later. **Last read at** appears only when a reading is over two minutes old.
- **After the line empties.** The panel stays on the rail for two minutes, then hides.
- **Empty and unreadable states.** With no runs, the rail hides itself after those two minutes.
  If the saved file can't be read, the rail says so.

## Ask to start sooner

Each active task on this computer with a known key, a priority and identified waiting runs gets
one button. It covers all of that task's waiting runs. The button opens three choices: make the
task urgent, skip the wait for this version of its work, or skip the wait until the task ends.
Each choice says what it does. A task already at Urgent cannot be made urgent again.

The panel rereads the line and checks the board before it offers a draft. A change to the task,
its priority or its waits closes the choice, and a choice closes after a minute.

**Cancel** discards the choice. **Write the message** puts one editable line at the head of the
main message field, and nothing is sent until you send it. The draft asks Infinitary to recheck
the wait first and to stop if it no longer holds. An override draft says to stop rather than
widen its scope or replace an existing exception.

## Keys and commands

Tab reaches the buttons, marks and task keys. Enter or Space presses a button. Enter on a task
key in the full list opens that task's record, as a click does. In the **⋯** menu, the arrow
keys move between the choices, Enter or Space picks one, and Escape closes it.

The panel also answers a header button, **Show details**, and a command, **Show heavy-run details**.

## What it reads

- `load/holds.json` in the app's data folder: each heavy run's task, whether it runs or waits,
  its declared processors and memory, and when it joined and started.
- `load/journal.jsonl` in the same folder, its last 1 MiB at most, and only while a run is saved:
  when a run's program ended, how often a task asked for a run, and the latest block recorded for
  each waiting run. It is read in one pass.
- From the app: the open tasks on the board, and a closed task by its id, with key, title, status
  and priority.

It checks the saved line once. A reading still shows when this window's clock is a little behind
the clock that took it. It reads again about a second after those files change, and on the pace
you chose.

## Limits

- Neither file has a published shape. If an Infinitary update changes `holds.json`, the panel
  says it can't read the line until it is updated. If only the journal changes, the panel keeps
  working without the ended, block and asked details.
- It shows this computer's line only, not other computers the app works with.

## Files

`panel.tsx` draws the rail. `cards/line.tsx` draws the full list, and `cards/ask.tsx` draws the
choice. `cards/requests.ts` matches waits to tasks and words each request. `server.ts` reads and
watches the files. `journal.ts` adds the journal's details in one pass. `line.ts` checks the saved
line and groups runs by task. `words.ts` holds the shared words, including the pace choices.
`use-line.ts` holds the panel's reads. `pace.tsx` draws the **⋯** menu with the pace choice.
`priority-mark.tsx` draws the priority marks. `queue.css` styles the rail and the list.
`manifest.json` names the panel, its maker and version, its card, its header button and its
command.

## Checks

Run `node --test tests/*.test.mjs` with Node 24 or later. The tests use no live queue.

## License

[MIT](LICENSE)
