# Heavy-run queue

A side-rail panel for Infinitary that shows the heavy runs on this computer, such as builds and
test suites. It lists what is running, which tasks are waiting for room and why, and what each
waiting run asked for. From the full list you can ask for a waiting task to start sooner.

<p align="center">
  <img src="docs/rail.png" alt="Heavy-run queue on the side rail in its default Room map view, with clock, chart and list buttons in its title row, Running 1 and Waiting 6 bars for processors and memory, and Show details" width="320">
  <img src="docs/view-menu.png" alt="The chart menu shows Room map marked Default and ticked, Tiles, Timeline and Table, then Show in with Rail and full list marked Default and ticked, Full list only and Rail only" width="320">
  <img src="docs/pace.png" alt="The clock menu shows Check every 5 seconds, marked Default and ticked, then a field for a custom number of seconds and a Save button" width="320">
</p>

<p align="center">
  <img src="docs/full-list.png" alt="The full list card in Room map view with Running 1 and Waiting 6, showing processor and memory bars scaled to the computer, plus pinned details for OPS-12 with Open task and Ask to start sooner" width="800">
</p>

<p align="center">
  <img src="docs/ask-sooner.png" alt="Ask to start sooner opened on OPS-12: three explained choices covering all 2 of its waiting runs, a warning that the computer may slow down or run out of memory, Write the message and Cancel" width="800">
</p>

## Add it to Infinitary

Infinitary refuses to add this panel from its git address, because the panel ships `server.ts`,
which it needs to read Infinitary's saved queue files. Paste this sentence into Infinitary
instead:

> Build a personal panel named heavy-run-queue from the files in https://github.com/albertc71/heavy-run-queue-panel

To add it by hand, copy `manifest.json`, `panel.tsx`, `server.ts`, `line.ts`, `journal.ts`,
`words.ts`, `use-line.ts`, `pace.tsx`, `view-menu.tsx`, `menu-popover.tsx`, `blocks.tsx`,
`priority-mark.tsx`, `queue.css`, the `cards/` folder and
`LICENSE` into a folder named `heavy-run-queue` in your personal panels folder, which is
`fleet/personal` inside Infinitary's data folder. The MIT license asks every copy to keep
`LICENSE`. The `docs/` and `tests/` folders and this README can stay out.

| System  | Folder |
| ------- | ------ |
| Windows | `%APPDATA%\infinitary\fleet\personal\heavy-run-queue` |
| macOS   | `~/Library/Application Support/infinitary/fleet/personal/heavy-run-queue` |
| Linux   | `~/.config/infinitary/fleet/personal/heavy-run-queue` |

Read `server.ts` before you copy it in or ask Infinitary to build it. Infinitary does not check
a personal panel's code, and this one runs inside the app as your own code. It reads two files
in Infinitary's data folder and never sends a message itself:

- `load/holds.json`: each heavy run's task, state, declared processors and memory, and when it
  joined the line and started.
- `load/journal.jsonl`: its last 1 MiB at most, read in one pass and only while a run is saved,
  for when a run's program ended, how often a task asked for a run, and the latest block
  recorded for each waiting run.

From the app it reads this computer's processors and memory (`computers.resources`), your open
tasks on the board (`tasks.board`) and closed tasks by id (`tasks.detail`), for each task's key,
title, status and priority. All it keeps is its latest reading of the line, how often to check,
and your chosen view and placement.

The panel stays hidden on the rail while nothing runs or waits. If a heavy run is active or
waiting and the panel still does not appear, quit and reopen Infinitary.

## Update it

Copy the newer files over the same `heavy-run-queue` folder, then reopen Infinitary if the panel
still shows an older version. If you are updating from 1.0.0, remove `request-group.tsx` and
`cards/line.css`. This version is 1.1.0.

## What it does

- **How runs are shown.** The chart button in the panel's title row, between the clock and
  **Show details**, opens **How runs are shown** with four views and a **Show in** placement
  choice:
  - **Room map (default).** Draws processor and memory bars for `Running` and `Waiting`, sized
    by each run's share of this computer's processors and installed memory (`computers.resources`),
    with remaining unallocated capacity shown as `not asked for`. If this computer's size cannot
    be read right now, the bars scale to what the runs asked for and say so.
  - **Tiles.** Draws one block per run, grown by the memory it asked for.
  - **Timeline.** Draws one lane per run over the last 15 minutes, with dashed waiting time,
    filled running time (ended at the recorded exit time when its program ended, and faded at
    the left when started earlier) and diamond markers where a waiting run was first in line
    but could not start.
  - **Table.** Groups runs by task: on the rail, up to three waiting tasks sit above **Show all N
    waiting tasks**, and in the full list each task gets its own block.
  - **Show in.** Choose **Rail and full list** (default), **Full list only**, or **Rail only**
    to pick where the selected block view appears while the other surface keeps the table.
  - **Block details.** Hover over or focus any block in Room map, Tiles or Timeline to see its
    task key, title, priority, running or waiting status, what it asked for, its share of this
    computer (read on demand in Tiles and Timeline while details are open), when it joined and
    started, time in line before starting and any wait note. Click or press Enter on a block
    to keep the details open with **Open task** (for open tasks) and, in the full list,
    **Ask to start sooner**; press Escape or click elsewhere to close.
- **Running and Waiting.** Under `Running`, the count shows live runs; any run whose program has
  ended appears dimmed and marked `ended`. Under `Waiting`, runs stay in arrival order (longest
  wait first). The panel does not predict who starts next: Infinitary ranks waits by task
  priority, then the least memory the task already holds, then arrival (see
  [heavy runs](https://github.com/infinitary-labs/infinitary-apps/blob/v0.8.19/docs/heavy-runs.md)).
  In **Table** view, runs are grouped into one row per task (with a `×N` count for multiple runs),
  and the rail lists up to three waiting tasks behind **Show all N waiting tasks**; in **Room map**,
  **Tiles** and **Timeline**, each run draws its own block.
- **Tasks you can open.** In **Table** view, each row shows the task's priority mark (`Urgent`,
  `High`, `Normal` or `Low`), its key and title (shortened on the rail), and clicking a row or
  task key opens the task when it is on the host board (a closed task retrieved from task details
  still keeps its key and title marked `closed`, even without a board entry to open). In
  **Tiles**, each block shows the priority mark and key (plus a short title in the full list); in
  **Timeline**, each lane lists the key (plus a short title in the full list); in **Room map**,
  blocks show the task key when space allows and show the full title, priority and details on
  hover, focus or click. In block details (**Room map**, **Tiles** and **Timeline**), active
  tasks get **Open task** when pinned while closed records keep their key and title details
  without an open button. A run whose task record cannot be found says `Closed task`, never a raw
  id.
- **Notes on a wait.** A waiting run says when it was first in line and why it did not start
  then, if recorded: only so many processors and GB were free, the computer was low on memory,
  or Infinitary could not tell how much was free. Without a recorded block, the note says how
  many runs were ahead when it joined, if known and above zero. Otherwise it says no wait reason
  is available. It can also say `Asked N times since` a time. Notes show recorded observations,
  not current rank or a prediction.
- **The full list.** **Show details**, the list button in the panel's title row, or **Show all N
  waiting tasks** opens `Heavy-run queue · this computer` in the active view for the full list.
  In Table view, each task gets a block with each run's `asked for` and `running for` or
  `waiting for` time (stacking under 560 pixels wide).
- **Ask to start sooner.** Each active task on this computer with a valid key, a priority and
  identified waiting runs gets one outlined button covering all its waiting runs.
  **Make this task urgent** moves its runs ahead of less urgent ones, but they still wait for
  room. This choice is off if the task is already urgent. **Skip the wait for this version only**
  lets all runs for the current version start even if the computer is full. **Skip the wait
  until the task ends** includes later versions too. **Write the message** puts a short, editable
  request at the start of the message box. Both skip requests say you accept that the computer
  may slow down or run out of memory. Nothing happens until you send the message. **Cancel**
  drops the choice.
- **Checked before you write.** The panel reads the line and the board again before it turns on
  **Write the message**. A change to the task's eligibility, identity, priority or waiting runs
  closes the choice, while a title edit or a new recorded version of its work does not. An open
  choice closes after one minute. **Skip the wait for this version only** asks for
  whatever recorded version the task has when you send the message.
- **How often it checks.** The clock button in the panel's title row, before the chart button
  and **Show details**, opens **How often to check**. Choose **Check every 5 seconds** to use the default, or enter
  any number of seconds above zero and press **Save**. Fractions such as `2.5` work. The
  panel remembers your choice, including an earlier setting of 15, 30 or 60 seconds. The
  clock shows while the panel is open. A change to the saved line also shows up about a
  second later, and **Last read at** appears only when a reading is more than two minutes old.
- **Empty and unreadable.** If nothing is running or waiting when the panel first reads the
  line, it stays hidden. After it has shown runs and the line empties, it shows
  `Nothing running` and `Nothing waiting` for two minutes, then hides itself. If `holds.json`
  can't be read or has changed shape, the rail and the full list say so.

Neither saved file has a published shape. If an Infinitary update changes `holds.json`, the
panel says it can't read the line until the panel is updated; if only `journal.jsonl` changes,
it keeps working without the ended, block and asked notes. It shows this computer's line only,
not other computers Infinitary works with. A reading still shows when this window's clock is
slightly behind the clock that took it.

## Keys and commands

Tab reaches the panel's blocks, buttons, priority marks and task keys. Enter or Space presses a
button or pins a block's details open, and Enter on an open task key in the full list opens that
task's record when it is on the host board. In **How runs are shown**, use Up or Down arrows or Tab to move between views and
placement choices, and Enter or Space to save. In **How often to check**,
use Tab or Shift+Tab to move between the default, the seconds field and **Save**. Enter in the
field saves the interval. Escape closes either menu without saving or closes open block details,
returning focus to the panel.

The panel also answers the command **Show heavy-run details**, which opens the full list.

## Files

The panel is plain TypeScript and CSS. `panel.tsx` draws the rail, `pace.tsx` the
**How often to check** menu, `view-menu.tsx` the **How runs are shown** menu, `menu-popover.tsx`
shared header menu behavior, `blocks.tsx` the Room map, Tiles, Timeline and block details box,
`cards/line.tsx` the full list and `cards/ask.tsx` the **Ask to start sooner** choices, with
their message words in `cards/requests.ts`. `server.ts` reads and watches the two saved files,
`journal.ts` reads the journal in one pass, `line.ts` checks and groups a reading, `use-line.ts`
subscribes to the line, computer size, view settings and your tasks, `priority-mark.tsx` draws
the priority marks, `words.ts` holds shared words, view fallbacks and bar math, and `queue.css`
the styles. `manifest.json` names the panel, its maker and version, its full-list card, its
three title-row buttons, its reads and its command. The pictures in `docs/` are drawn by the
panel's own code with made-up tasks.

The checks in `tests/` use no live queue. Run them with `node --test tests/*.test.mjs` on
Node 24 or later.

## License

[MIT](LICENSE)
