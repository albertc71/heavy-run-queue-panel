# Changelog

Notable changes to the Heavy-run queue panel. Released versions are also on the
[releases page](https://github.com/albertc71/heavy-run-queue-panel/releases).

## Unreleased

- Shows each running run's whole task key in a full list about 300 px wide. Where the card is under 400 px inside, the **Room map** puts the key on its own line above its CPU and RAM meters, and **Zen** puts the CPU and RAM text on a second line as the rail does, so rows there are taller and Zen's task names have more room. Wider cards and the side rail are unchanged.
- Replaces **Ask to start sooner** in pinned waiting-run details with a direct **Move to front** button (popup only, zero extra waiting-row controls) that drafts a front-of-queue request through `point.draft` without auto-sending (omitted only when known to be #1, while showing an honest warning note when other urgent tasks are already ahead or order is uncertain), and keeps capacity overrides separate under **Skip wait…** with live capacity checks unchanged. Running, exited, finished, and paired-computer runs stay untouched.
- Replaces the Linux **Run purpose** and **Run command** checkboxes with three-way **Off**, **On hover**, and **Rows and hover** modes on the rail and full list independently (default **Off**; saved `true` values read as **Rows and hover**). **On hover** keeps rows compact and reads only the single hovered, focused, or pinned run (150 ms settle on hover/focus, immediate on pin), with server-side scope checks that keep hover-only purposes out of batch reads and cancel in-flight reads on step-down. Widening modes ask a tailored privacy notice first; stepping down applies immediately and clears cached text.
- Adds separate **Run purpose** and **Run command** options on Linux, both off by default. See a line for each selected field in Zen or the Room map tables, or read the details of one pinned run without changing either option. Both kinds of opt-in explain that commands, folders and purposes from your home queue can appear on other devices signed in to Infinitary. The panel hides recognizable secret values, does not save run text, and does not show it for paired computers’ own queues.
- Shows on the rail only the waiting rows that fit without scrolling, in every view, and always the next one. **Show more tasks** (or **runs**) opens the rest in the same list, and **Show fewer** closes it. The task on screen, when further down the line, takes the last row and says its place. The full list is unchanged. The panel now fills its side of the rail to measure the room, so other panels on that side get less of it.
- Fits the full list's **Finished runs** section inside narrow views down to 300 px wide with no overlapping or cut text across all four views: below 560 px inside, tightens column gaps and stacks the peak-memory bar under the peak/ask figure in task-grouped windows (>1 h) and below 440 px inside in 1 h windows; below 440 px inside, task-grouped windows switch to an aligned three-column two-row layout; below 340 px inside, task titles hide so keys, durations, waits and peak memory fit cleanly while wide cards (>= 560 px inside) and the rail stay unchanged.
- Fits the full list's **Timeline** inside narrow views down to 300 px wide with a readable track: below 400 px inside, lanes size their label column to the widest task key (capped at 55% of the row) and hide task names, while cards from 400 px inside keep the 200 px label column and task names; below 560 px inside, running CPU and RAM rows span the full card width and time axis ticks drop AM/PM; and on both cards and the side rail, any time axis tick that would overlap `now` or a neighboring tick is hidden, leaving wide cards unchanged.
- Fits the full list's **Room map** inside narrow views down to 300 px wide with no cut text and full-width readable bars: below 560 px inside, each Room map bar stacks under its label and heading (matching the rail) and pinned run details switch to a single column; below 400 px inside, the CPU and RAM totals or computer picker take a full row above **Customize**.
- On Linux, checks what runs use with much less processor time. The figures and the rules for counting them are unchanged. A queue change that arrives during a check now shows a few tens of milliseconds later.
- Shows one waiting row for each task in **Zen** and the **Room map**, in the place of its first run in line, so a long queue reads as a list of tasks. A task with more waiting runs has an **N runs** button that opens each run's place, CPU, memory and wait, and the heading counts the tasks. The new **One row per task** setting starts on, and the rail and the full list each keep their own choice. In the full list, Zen's waiting rows are now columns under headings. The Room map no longer says on every row how many runs are ahead, so task names have the width: a run's details still say it.
- Says what the next run lacks, strictly on one line under the **Waiting** heading in every view, such as `Next run needs 3.56 GB, 0.2 GB is free for runs` (shortening to compact wording such as `Needs 4 CPU, 2 GB (0.11 CPU, 0 GB free)` on narrow rails so it never wraps or clips figures). It names memory, processors or both, shows nothing when neither is short, and never says when a run will start. The new **What the queue waits for** setting starts off, and the rail and the full list each keep their own choice. The **Room map** headings and **Memory now** now always take out what Infinitary keeps back, also with **Reserved room** off, so they show the same numbers as the line and read lower than before. With the setting off, a divider on each **Room map** bar marks where the kept room begins, and pointing at the empty end says what it is. The **Room map** no longer prints the first run's recorded reason on the panel: a run's details still do.
- Adds an optional, default-off waiting history to the full list. A press shows the retained queue record, with the last hour's joins, starts and departures; missing records can make it incomplete.
- Adds an optional, default-off picker in the home computer’s full list for drafting one urgent or low-priority request for several waiting tasks or a whole project. Running runs continue, and nothing is sent until you send it.
- Adds **Memory owners**, off by default, to show the Linux memory used by heavy runs, crew sessions, Infinitary, apps and the system, with a draft-only cleanup request.
- Keeps the computer picker, run borders and CPU and RAM totals clear of the scrollbar in every rail view. In **Tiles**, runs on the rail and in the full list wrap to the next row when their numbers need more room.
- Adds **Measure placeholder runs** to the chart button's menu and the full list's **Customize**, off until you turn it on. On Linux, a heavy run that only keeps its place through Infinitary's `scripts/heavy-run-hold.sh` then counts the program doing the work and all it started, instead of reading near 0. Turning it on first says what it costs: the panel reads the command line of each running run's first program, when that program is `sh`, and depends on the helper's name. A paired Linux computer turns it on in [its sender](helper/README.md#placeholder-runs), after the sender is updated.
- Makes the panel quicker when a task joins or leaves the queue. It now takes the task's name from the list it already has, instead of asking Infinitary for the whole task list again. Names and looks stay the same.
- Names a closed task in the full list as soon as its run is among the newest, even when no task joined or left.
- Makes the panel quicker with a long queue. Moving the pointer, or a run leaving or joining, builds again only the rows that change, not every waiting row, and the usage bars slide to a new reading without laying the whole panel out at each step.
- Lists waiting runs in the order they start, next on top, in every view and for a paired computer's queue. They used to be listed by when they joined. More urgent tasks come first, then the task whose running runs hold less memory, then the run that joined first. The heading says that this can change, and says so when a priority is unknown, the queue is old or runs may be missing. A waiting run now says how many runs are ahead of it, not how many were ahead when it joined. Two tasks of one priority that both have runs going can be listed the wrong way round, because Infinitary does not show the panel the memory a run used past its ask.
- Adds a per-window computer picker for the CPU and RAM totals when work computers are paired: a single-row bar with a dropdown showing each computer's status, CPU and RAM, and alerts for other offline or memory-pressured computers, with a filter at 6 or more. A single-computer setup is unchanged (#58, #59).
- Shows another computer's own queue when you choose it in the picker. A Mac, Linux or Windows computer sends it over SSH to a Linux home computer on the same network. Until it arrives, one line gives the next command and the computer to run it on, such as installing a side or opening the firewall. The [helper's guide](helper/README.md) covers setup, checks and removal. On Windows the sender takes the queue from Infinitary's log alone, so the panel sometimes says that this queue may be missing runs or still show ended ones. Receiving on a Mac or Windows home computer is not supported yet.
- Shows the CPU and RAM that runs really use on a Mac, and on a paired Mac, Linux or Windows computer whose queue you chose. The **Room map** then draws that computer's other apps and free room too, instead of **not asked for**. For a paired computer, update the receiver on the home computer first, then the sender on the other one; until then its runs show requests alone. macOS does not say what a program used just before it ended, so CPU there reads low while a run starts many short programs. On a paired Windows computer, a run shows no reading while it cannot be told from another run that started at nearly the same moment, or from a crewmate's shell opened in the few seconds before it. Until every run there has a reading, its other apps and free room are not drawn either. A Windows home computer still shows requests alone.
- On a Windows home computer, reads only Infinitary's log and no longer opens `load/holds.json` or watches its folder. Either could make Infinitary's next save fail, and then no heavy run started until Infinitary restarted. The log does not say everything, so the panel sometimes says that this queue may be missing runs or still show ended ones. That clears by itself as runs start and end.
- Says when the panel's background process has stopped, instead of drawing the last queue it saved as if it were current: the rail, the full list and the folded header drop the old runs and counts, and the rail and list say when the queue was last read and to press the orange dot, then **Retry**, also while a paired computer is picked. The CPU and RAM totals stay live.
- Fixes runs that read 0.0 CPU and RAM, or far too little, while they worked. A run now counts the programs it started in any process group, not only its own, so work in a sandbox or under `timeout` or `setsid` shows, and so does the CPU of programs that start and end between two checks. No program counts for two runs, and CPU used before a program joined a run is never counted. Where that cannot be told, the CPU shows a dash. A program that detaches from its run before a check first sees it is still missed. A run's details say what a reading covers, such as when work done elsewhere for a run that only holds a place is not read.
- Labels the **Room map** block for a reading that has not come yet **no reading** instead of **not asked for**. Computers that give no per-run readings keep the old label.
- Draws a **Room map** bar label whenever its words fit the block, so narrower rails no longer show blank blocks (#61).
- Adds a computer picker picture to the README, refreshes three others and documents the single-computer layout (#60).
- Rewrites the README in plain words at about a third of its length: what the panel does, how to install it, its views, its options, another computer's queue and what it reads.

## 1.4.0 - 2026-12-21

### Views and Room map
- Keeps **Zen** as the default view and removes the redundant **Table** view, leaving four views (**Zen**, **Room map**, **Tiles**, and **Timeline**) (#53).
- Lets each surface show Zen CPU and RAM usage as **Text** (default) or **Meters** (#53).
- Places priority marks before task keys (#53).
- Draws asks past this computer's size on the **Room map** as an orange dashed striped end outside each bar's outline (to the same scale, at least 6 px wide) on both the side rail and full list, replacing the two small ticks. Hovering says how far past the computer the bar goes and what it counts; keeping it open lists the runs it covers and opens each one by mouse or keyboard (#55).

### Fixes
- Keeps a hovered, pinned, or keyboard-focused run's ring inside its own box so rows and tiles along the panel edge keep all four sides, gives Zen rows matching 5 px side padding so times stay clear, and keeps Timeline segments ending a moment before now a pixel short of the edge (#54).

### Docs and tests
- Refreshes the README to picture all four views (adding `docs/rail-room.webp`), clarify the **Rail** and **Full list** tabs and **Show in** placement choices, use exact labels for total scopes (**This computer** and **Running only**), **Zen** usage style (**Text** and **Meters**), **Run use** modes (**Meters**, **Recent trends**, and **On hover**), and **Finished runs** windows (**1 h** default up to **All kept**), describe the Room map overflow end, and list **Up** and **Down** arrow navigation in the view menu (#57).
- Refreshes documentation WebP screenshots and removes `docs/rail-table.webp` (#53).
- Adds offline renderer checks for focus rings (`rings.mjs`) and Room map overflow ends (`over-end.mjs`), and updates Room map pacing heading assertions (#54, #55, #56).

## 1.3.0 - 2026-12-20

### Zen view and smooth resource bars
- Adds **Zen** as the default view on the side rail and full list, with compact running and waiting rows and live run details (#51).
- Replaces text-only CPU and RAM totals with matching smooth bars across all five views (**Zen**, **Room map**, **Tiles**, **Timeline**, and **Table**) (#51).
- Lets each surface show totals for this computer or running runs, or hide them separately (#51).
- Keeps saved display settings and hides an empty rail after settings load (#51).

### Docs
- Updates the README for the five views and matching CPU and RAM total bars (#51).
- Replaces five unreferenced pre-Zen PNG screenshots in `docs/` with current lossless WebP captures (`view-menu.webp`, `pace.webp`, and `ask-sooner.webp`) from the offline screenshot renderer, and refreshes existing WebP views (#51, #52).

## 1.2.0 - 2026-12-19

### Views and layout
- Adds a chart view switch in the panel header to move between **Room map** (default), **Tiles**, **Timeline**, and **Table**, and moves the check-pace menu into the header with custom refresh intervals.
- Keeps Room map bars on one line, shows running requests as asks with idle ends, adds other apps and free room on the processors bar, and clarifies free memory.
- Adds optional **Reserved room** display and lists waiting runs with requests, reasons, and totals; shows the rail's full-list link only when tasks are hidden.
- Shows running and waiting counts, the longest wait, and recent run starts on the folded rail header.

### Live usage and history
- Shows live CPU and memory usage on Linux alongside requests, paced to your chosen check interval, with per-surface display options.
- Adds **Finished runs** (off until switched on) with peak memory and a configurable lookback window set per surface.
- Shows memory room and whether a waiting run fits now in its details.

### Focus and run actions
- Follows the focused project and highlights the task on screen.
- Offers **Ask to start sooner** from pinned waiting run details, shows what skipping the wait would cost, and marks runs that started by skipping the wait.
- Keeps keyboard focus on **Open task** when a pinned run starts.

### Fixes and performance
- Labels the live CPU overflow key on the Room map by drawn CPU use (or use plus other apps when shown) when all idle ends disappear, keeping the asks fallback when live readings are missing and leaving the memory overflow key unchanged.
- Fixes urgent marks, legend copy, timeline scrolling, full task key display, one-decimal alignment, matching meter lengths, and block detail sizing inside the full list.
- Reduces temporary Linux sampling allocations, skips unchanged rows on live updates, parses less journal history, and avoids repainting whole waiting lists when only totals change.

### Docs
- Simplifies the README and refreshes documentation screenshots from fictional tasks.

## 1.1.0 - 2026-12-16

- Groups running and waiting runs by task on the side rail (`×N` count and longest wait) and in the full list (`Heavy-run queue · this computer`).
- Replaces the two request buttons with one **Ask to start sooner** button opening three explained choices; nothing is sent until you send it.
- Adds a **⋯** check-pace menu on the rail (**Check every** 5 seconds by default, or 15 seconds, 30 seconds, or minute), reads about a second after `load/holds.json` changes, skips the journal when nothing runs or waits, and reads `load/journal.jsonl` in one pass.
- Names closed tasks instead of showing raw IDs, keeps readings slightly ahead of the window clock, and hides the rail two minutes after the line empties.

## 1.0.0 - 2026-12-08

First public version of the Heavy-run queue panel for Infinitary.

- The side rail shows the heavy runs going now and the first three waiting in line, with why the first one waits.
- The whole-line card shows the line's order, each run's declared size, the free room the line last found, and a table of every run.
- It only reads the app's saved heavy-run line and journal; it never starts, stops or reorders a run.
