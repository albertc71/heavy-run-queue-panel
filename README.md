# Heavy-run queue

See this computer’s saved heavy runs on the Infinitary side rail. Open **Whole line** for all
runs, then click a task key for its record and the app’s Run row. The panel shows a snapshot, not
a prediction.

## What it shows

- **Running** counts saved running entries except those with a recorded program exit.
  Exited entries follow as dimmed rows. Rest on one for its exit time.
- **Arrival order** shows up to three waiting runs in saved order. Click a row to open its task.
  Task and record links are available only for tasks listed on the board.
- Each side-rail row starts with its status dot, the task’s priority mark and the task key,
  then the title. Rest on the mark or Tab to it for Urgent, High, Normal or Low.
- **Whole line** keeps a row per run, even when a task has several. It shows declared resources,
  age and repeated requests of the same size.
- In Whole line each task key opens the task’s record, by click or Enter, and resting on it shows
  the app’s summary. The mark before the key is the task’s priority: rest on it or Tab to it for
  Urgent, High, Normal or Low. Priorities update from the board independently of the file read
  time. A run whose task is not on the board has no mark, link or buttons.
- On a narrow card each run stacks: its task, then its facts, then its buttons.
- A timestamped block on a waiting row describes what the journal recorded for that run,
  not why it waits now. Memory pressure and a missing capacity reading are different observations.
  Rest on a waiting rail row for its recorded block and retries, when available.

Infinitary 0.8.18 ranks waits by task priority (urgent first), then least memory already
held by the task, then arrival. The saved line lacks live memory holdings and rank. During
the first five minutes at the front, passing requires equal priority, no more memory held
by the passing task and a measured fit. Priority does not interrupt running work or promise
a start time. See [heavy runs](https://github.com/infinitary-labs/infinitary-apps/blob/v0.8.18/docs/heavy-runs.md).

### Request a change from Whole line

Each active task on the home computer with a known key, priority and identified waiting runs
has one pair of buttons, on the row of its first waiting run. They cover all of its waiting
runs. Tab to a button and press Enter or Space. The review opens under that row. The panel
rereads the line and checks the board before offering a draft. A changed task,
priority or set of waits clears the review. Reviews expire after a minute.

- **Request urgent** asks for task priority 0 until changed. This affects board and card
  order too. Capacity checks still apply; the next slot is not guaranteed. Tasks at P0
  show **Already urgent**.
- **Review override** lists all waiting declarations. Choose the current recorded version
  only or the rest of the task across versions. Neither is a one-run exception. All
  applicable current and later runs could bypass queue order, processor and memory limits,
  pressure or missing readings. The computer running the task may slow down or run out of memory. Process
  verification and task moves still apply. An override cannot promise a start time.

**Cancel** discards the review. **Draft** puts one editable line before your typed text
in the main message field. Review the whole message, then edit, discard or send it yourself.
The first mate must recheck the named wait on receipt. Override requests say to stop rather
than replace another exception or widen scope, including when no requested version exists.
Ask the first mate to withdraw an override to restore checks for later admissions; this
does not stop work already running.

### Historical examples · panel 1.0.0

The video and pictures below use sample tasks and the old layout. Disregard their position,
priority, passing and timing claims; they do not describe the current scheduler.

https://github.com/user-attachments/assets/6fb201d7-1aec-44f5-ba97-e7404c72d479

<p>
  <img src="docs/rail-dark.webp" alt="The panel on the side rail in the dark theme: Running 1 with one live run and one dimmed run marked exited, In line 5 with the first waiting run marked no room, two more waiting runs and a Whole line, 2 more link" width="300">
  <img src="docs/rail-light.webp" alt="The panel on the side rail in the light theme: Running 2 with two runs, In line 5 with the first waiting run marked no room, two more waiting runs and a Whole line, 2 more link" width="300">
</p>

<p align="center">
  <img src="docs/whole-line.webp" alt="Historical panel 1.0.0 showing the former order diagram and seven sample runs" width="800">
</p>

## Status

This panel is a personal panel, not an official part of Infinitary, and it leans on details the
app does not promise to keep:

- It reads the app's saved heavy-run line, `load/holds.json`, and its journal,
  `load/journal.jsonl`, in the app's data folder. Neither file has a published shape. If an
  Infinitary update changes them, the panel says it can't read the line until it is updated.
  If only the journal changes, the panel keeps working without the exited, block and tries details.
- It shows this computer's line only, not other computers the app works with.
- It reads the files once a minute, and on mount, rail expansion or request review.
- It reads the queue and can draft a message. It never starts, stops, reorders or overrides a run.

## Add it to Infinitary

Copy this repository's files into a folder named `heavy-run-queue` in your personal panels
folder, then quit and reopen Infinitary if the panel does not appear on its own. The personal
panels folder is `fleet/personal` in the app's data folder:

| System  | Folder |
| ------- | ------ |
| Windows | `%APPDATA%\infinitary\fleet\personal\heavy-run-queue` |
| macOS   | `~/Library/Application Support/infinitary/fleet/personal/heavy-run-queue` |
| Linux   | `~/.config/infinitary/fleet/personal/heavy-run-queue` |

You only need the panel's own files: `manifest.json`, `panel.tsx`, `server.ts`, `line.ts`,
`use-line.ts`, `request-group.tsx`, `priority-mark.tsx`, `queue.css` and the `cards` folder, plus `LICENSE`, which the MIT license asks
every copy to keep. The `docs` folder and this README can stay out.

Or ask Infinitary to build it for you from these files, for example:

> Build a personal panel named heavy-run-queue from the files in https://github.com/albertc71/heavy-run-queue-panel

### Why it can't be added from its address

Infinitary can add a panel from a git address, but it refuses any added panel that ships a
`server.ts`: a panel added from elsewhere may not run code of its own in the app. This panel gets
its data only through `server.ts`, because no panel read the app offers today serves the heavy-run
line. So it has to live in your personal panels, where its `server.ts` runs as yours.
Infinitary does not check your personal panels' code, so read `server.ts` before you copy it in
or ask for it to be built: it runs inside the app as your own code.

## What it reads

- `load/holds.json` in the app's data folder: each heavy run's task, whether it runs or waits,
  its declared processors and memory, and when it joined and started.
- `load/journal.jsonl` in the same folder, at most its last 1 MiB: when a run's program exited,
  how often a task asked for a run, and the latest block recorded for each current wait.
- From the app: open tasks’ IDs, keys, titles, status, priority and placement.

It keeps its latest reading in its own panel storage and never sends a message itself.

## Files

`panel.tsx` draws the rail, `cards/line.tsx` draws the whole-line card, `server.ts` reads the
files, `line.ts` checks their shape and words what the panel shows, and `use-line.ts` holds the
panel's reads. `priority-mark.tsx` draws the priority marks, `request-group.tsx` handles review and `cards/requests.ts` matches waits and
formats requests. `manifest.json` names the panel, its maker and version, its card, its header
button and its command.

## Checks

Run `node --test tests/*.test.mjs` with Node 24 or later. The tests use no live queue.

## License

[MIT](LICENSE)
