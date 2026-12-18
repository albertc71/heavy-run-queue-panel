# Heavy-run queue

A side-rail panel for Infinitary that shows heavy runs on this computer, such as builds and
test suites. See what is running, what is waiting and what each run asked for. Open a run's
details to prepare a request to start its task sooner, or open the full list for more.

<p align="center">
  <img src="docs/rail-room.webp" alt="Room map on the rail with live Running bars and five waiting rows showing requests, wait reasons and totals" width="320">
</p>

<p align="center">
  <img src="docs/rail-tiles.webp" alt="Tiles view on the side rail, with a block for each running and waiting run" width="260">
  <img src="docs/rail-timeline.webp" alt="Timeline view on the side rail, with a lane for each run" width="260">
  <img src="docs/rail-table.webp" alt="Table view on the side rail, grouping runs by task" width="260">
</p>

<p align="center">
  <img src="docs/details.webp" alt="The full list in Room map view with a waiting run's details pinned open" width="800">
</p>

<p align="center">
  <img src="docs/list-tiles.webp" alt="The full list in Tiles view, with blocks sized by requested memory" width="800">
  <img src="docs/list-timeline.webp" alt="The full list in Timeline view, showing waiting and running intervals" width="800">
</p>

<p align="center">
  <img src="docs/rail-ask.webp" alt="A waiting run's details pinned on the side rail, with the choices to start its task sooner open" width="320">
</p>

<p align="center">
  <img src="docs/rail-reach-menu.webp" alt="The rail's menu with Finished runs on and How far back set to 24 h; the rail's Finished section reads 53 · last 24 hours and still draws its newest three" width="320">
  <img src="docs/list-reach.webp" alt="The full list's Finished section over 24 hours: one row per task with its last ended time, runs, longest wait and typical peak against ask, and the newest runs of one task open under it" width="800">
</p>

<p align="center">
  <img src="docs/rail-focus.webp" alt="The rail while a project is focused: a box above Running reads Focused on QA, 4 of 8 runs, other projects' runs are faint and grey, and the task on screen has an accent bar" width="320">
  <img src="docs/list-focus.webp" alt="The full list with the same focus: the box, faint grey runs of other projects, and the accent bar on the shown task's waiting and finished rows" width="800">
</p>

The pictures use fictional tasks in an offline renderer. The surrounding frame and shared
controls stand in for the Infinitary host.

## Add it to Infinitary

Infinitary cannot add this panel directly from its git address because it includes `server.ts`.
Ask Infinitary instead:

> Build a personal panel named heavy-run-queue from the files in https://github.com/albertc71/heavy-run-queue-panel

To install it by hand, copy the panel's TypeScript and CSS files, `manifest.json`, the `cards/`
folder and `LICENSE` into a folder named `heavy-run-queue` in your personal panels folder. The
`docs/` and `tests/` folders and this README are not needed to run it.

| System | Folder |
| --- | --- |
| Windows | `%APPDATA%\infinitary\fleet\personal\heavy-run-queue` |
| macOS | `~/Library/Application Support/infinitary/fleet/personal/heavy-run-queue` |
| Linux | `~/.config/infinitary/fleet/personal/heavy-run-queue` |

Read `server.ts` and `proc-usage.ts` before installing or asking Infinitary to build it. A personal panel runs as
your own code without Infinitary checking it. This panel reads `load/holds.json` and, while a run is saved or Finished runs is on, up to the last 1 MiB of
`load/journal.jsonl` from Infinitary's data folder. On Linux, while a visible surface has active runs, it reads local `/proc` process status and memory counters at the chosen check interval (default five seconds) for matched running process groups (never command arguments or environments, and never written to disk; what it keeps in memory is dropped after ten intervals, at least 20 seconds, once no surface asks). It also reads this computer's resources and
open or closed task details from the app, and, only while a project is focused, the board's project keys. It keeps its latest line reading, check interval, view, placement, per-surface display options, the finished list while a surface shows Finished runs, and the last task you viewed, with the project that was focused then. It does not send a message by itself.

The panel stays hidden if its first reading is empty. Once it has shown runs, it shows the
empty state for two minutes before hiding. If work is active or waiting and the panel does not
appear, quit and reopen Infinitary.

## Update it

Copy the newer panel files over the same `heavy-run-queue` folder. Reopen Infinitary if the
panel still shows an older version. If updating from 1.0.0, remove `request-group.tsx` and
`cards/line.css`.

## What it does

- **Four views.** The chart button opens **How runs are shown**. Room map, the default, shows
  running requests against this computer's capacity, with live usage inside each block and an
  optional **Now / ask** table below. Each bar splits what no run takes into a striped **other apps** block
  and a **free** gap, and heads it "X free for runs": "2.8 GB free for runs" for memory, "4.2 free for runs" for
  processors. Lane labels stay plain (`processors`, `memory`) while the header shows **This computer**, and append
  the capacity when the header hides it (**Running only** or **No total**). A processors block is its run's ask, or its use when that is larger, as a memory block is; a block's
  idle part, where the run uses less than it asked for, is drawn hollow with a dashed edge and counted free as far as the
  computer has those processors idle, because Infinitary counts processors from use. When asks plus other apps pass the
  computer, both bars stay on one line: the processors bar trims excess hollow idle ends proportionally to stay at capacity
  (scaling past it with edge ticks only if live use plus other apps exceed capacity), and the memory bar scales to promised
  asks plus other apps with edge ticks marking capacity. A run past its ask turns orange from the ask on, on both bars. A narrow
  other-apps block reads "other". **Waiting** lists each run's processor and memory request,
  time in line and recorded reason, if available. The totals below can exceed the computer's
  capacity because the runs don't all need to start at once. Tiles sizes each run by its
  requested memory. Timeline shows waiting and running intervals over the last 15 minutes.
  Table groups runs by task with per-run readings. Choose whether the selected view appears on the rail, in the full
  list, or both.
- **Live CPU, memory and totals.** On Linux, running runs show live processor equivalents and
  resident memory against their requests in three styles (**Meters**, **Recent trends** over the last
  ten check intervals, at least 20 seconds, or **On hover**), and a header total (**This computer**, **Running only**, or **No total**).
  Readings refresh at the chosen check interval on both the rail and the full list. A number shows a dash instead of a guess when two check intervals plus the 1.5-second scan deadline pass without a fresh reading or the scan could
  not read every process, and CPU does after a missed sample. Other systems keep requests and available computer totals at the same interval.
- **Flexible per-surface options.** The **Rail** and **Full list** tabs in **How runs are shown**
  and **Customize** in the full list configure display style, total scope, the **Now / ask table**,
  **Waiting runs**, **Ended runs**, **Finished runs**, **Task names**, **Labels and legend** and **Reserved room** separately for each surface.
  With **Labels and legend** on, key lines under the Room map bars explain the hollow ends, held-but-unused memory
  (against unused memory on this computer), any edge ticks marking capacity, and, with **Reserved room** on, what
  Infinitary keeps back (including how much fits or is drawn when a bar clips its reserve).
- **Run details.** Hover or focus a block or waiting row to see its task, priority, live use versus request, timing
  and recorded wait notes. A running run that uses fewer processors than it asked for adds a sentence saying the
  idle ones are free because Infinitary counts processors from use, and says so only in Room map, naming how much of the hollow is free now when the computer leaves less. A waiting run's details in Room map, Tiles and Timeline add **Memory now**: a bar of the
  memory the running runs hold, other apps and a dashed box the size of this run's ask. Its heading reads
  "N GB short", in the danger colour, with a red hatched end past the bar, or "fits now". It looks at memory
  alone: Infinitary also keeps a share back, which **Memory now** takes out of free when **Reserved room** is on (and names as a safety margin when it is off), checks processors and starts runs in line order, so a run that fits can still wait and it never promises a start. Click or press Enter to pin its details. Open tasks can be opened from
  there, and pinned details of a waiting run offer **Ask to start sooner** for eligible
  tasks, on the rail and in the full list. A running run's details offer **Open task** alone. On the rail, the panel grows to fit the choices. In the
  full list, details open over the chart inside the card, so the card keeps its size and the
  blocks stay still. Only pinned details taller than the card make it taller, from where they sat:
  in a short card, such as one running row with the other sections hidden, or with **Ask to start
  sooner** open. Details shown on hover or focus are cut to the card's height instead.
- **Running and waiting.** Waiting runs appear in arrival order, not predicted start order.
  Infinitary considers priority, memory already held and arrival when scheduling. Ended runs
  appear dimmed. Wait notes describe recorded observations, not current rank or a prediction.
  An urgent task shows a double arrow beside its key and no outline. Timeline labels, Tiles, waiting
  rows, the Table view's task rows and run details carry the mark. Timeline's rail labels and Tiles grow to fit
  a long key, its mark and a tile's elapsed time, without scrolling sideways. Room map's running
  bars show keys alone, and Now / ask rows hide marks where they are narrow, such as on the rail;
  hover or focus a block or row, or read its label, for its priority.
  A run that started because its wait was skipped carries a small grey jump mark after its key in
  Now / ask, titled "Started by skipping the wait". The full list adds "skipped the wait" after the task name,
  and its details say "Started: by skipping the wait, at" the time. When the running asks pass this computer's
  processors or memory, a note under the Room map bars names the runs that skipped. Runs started on capacity or
  on an idle computer show nothing, and the legend is unchanged.
- **Finished runs.** Off by default; turn on **Finished runs** in **How runs are shown** or **Customize**
  for a surface. A **Finished** section then follows Waiting in every view, listing runs that ended recently
  with their run time, wait time and peak memory against what they asked for, and the median peak
  as a share of the ask. While the switch is on, **How far back** appears under it with **1 h**, **6 h**, **12 h**,
  **24 h** and **All kept** (everything the journal still holds). It is 1 h until you choose, is set for each
  surface, and **Apply to both** and **Reset** carry it with the switch. The rail shows the newest three and
  **Show all N finished runs** opens the full list. With 1 h the full list shows every run, with task names, waits and
  the longest wait. With a longer window it shows one row per task, the task that ended a run most recently first,
  with **Last ended**, **Runs**, **Longest wait** and the typical (median) peak against the typical ask; pressing a
  task opens its newest five runs and **Show all N runs of KEY** opens the rest. A run's details open like any other row's, with **Open
  task** and never **Ask to start sooner**. The heading says **last N hours**, or **since** a time (with the weekday
  when it is not today) when the saved list starts inside the window: **All kept** always says since, and a list the
  server had to trim says since instead of claiming more. A list the server has only just begun keeping for a wider
  window shows the shorter window it has collected (**last 6 hours** while it waits to hold 24) until it catches up.
  Infinitary trims its journal itself, so how far back it reaches depends on how busy the queue has been. The sentences
  under the heading cover the whole window, not only the rows drawn. A run that never started is not listed, and
  neither is one whose start was cut off. The server keeps the runs within the widest window any surface shows and each
  surface lists its own part. The list has a key of its own in the panel's store (`finished:1`, about 50 bytes a run, kept
  under 200,000 bytes by dropping the oldest runs, which the heading then says), written only when it changes and
  removed while no surface shows Finished. With the option off, the panel does not read the journal for this, so
  nothing extra is parsed.
- **Follows the focused project and the task on screen.** While a project is focused in the app, a box above
  **Running** reads **Focused on KEY · N of M runs**, counting runs of that project against every run in the line.
  Runs of other projects turn faint and grey in every view (the Room map bars, Now / ask, Waiting, Tiles, Timeline,
  Table and Finished rows); a run whose task or project is not known on the board stays as it is. Totals, bar lengths
  and counts still count every run. **Show all** in the box returns every run to full colour on that surface until the
  focus changes, and then offers **Dim others**. With no run of the project in the line nothing is dimmed and the box reads
  **No KEY runs**. The task on screen gets a 3 px accent bar and a faint accent fill on its rows (hover, pinned and ended
  rows look different); Room map's bars only dim. The box names only the project, so with no project focused there is no box
  and the edge alone marks the task. When no task is on screen, the rail keeps the last one you viewed for as long as the same
  project stays focused, and both surfaces edge it until another task is shown or the focus changes; at All projects
  nothing stays edged once a task leaves the screen. A phone has no task on screen, so it follows the project and edges the last task viewed on a computer when its focus is the same as the one that task was viewed under; each window or phone saves only when its own task or focus changes. The folded rail's header is unchanged.
  This is not keyboard focus.
- **Full list.** The list button in the panel header or the **Show heavy-run details** command
  opens the queue in a larger card. When Table view on the rail has more than three waiting tasks,
  **Show all N waiting tasks** opens it too. In the card, Table view shows each task's runs and
  their requested resources and elapsed times.
- **Ask to start sooner.** For an eligible task, choose to make it urgent, skip the wait for
  the current version, or skip the wait until the task ends. The request
  covers the task's waiting runs; a run that is already running cannot start sooner, so a task whose
  runs are all running has none. Skipping the wait can slow the computer or exhaust memory, so
  either skip choice shows a box with a bar for memory and one for processors: what this computer is using now
  plus what those waiting runs ask for, against its size, with a tick at the size. Memory counts what the running
  runs hold plus other apps, as **Memory now** does, in every view, taking the computer's reading when the choices
  open; it never takes the reserve out, so with **Reserved room** on it can say **Fits in what is free now** where **Memory now**, which does, reads short; the box covers all of the task's waiting runs, so it can read over where one run's **Memory now** reads
  **fits now**. With no fresh reading of every shown run it counts what is in use. The box turns red and
  says **More than this computer has** when either passes it, and says **Fits in what is free now** when both
  fit. Without a fresh reading of what is in use, it keeps the general warning. **Write the message**
  puts an editable request in the message box; nothing is sent until you send it. The panel checks the queue and task again before writing.
- **Folded rail.** While the panel is folded on the rail, its header reads **N run · M wait**,
  as many whole parts as fit; hover it to read them all. The counts use short words so both fit beside the header's
  buttons once the rail is 330 px wide, or 340 px with two-digit counts. The rail is a fifth of the window and at
  least 300 px, so on a narrower rail the second count is left to hover. **M wait**
  turns strong and comes first once the longest wait passes 10 minutes, so even the narrowest rail draws it. For two minutes after a run starts having waited at
  least a minute, a line led by its task key, such as **started after waiting 13m**, comes first, and the running
  count (and a waiting count of zero) is left to hover so the line has room; a newer start replaces it. An
  unreadable queue says **Can't read runs**. Nothing changes while the panel is open.
- **Check interval.** The panel groups queue file notifications for 25 milliseconds before
  checking. If the queue is saved again while the panel reads it, that reading is dropped and the
  panel reads once more straight away, unless it accepted a reading in the last 100 milliseconds.
  The clock button opens **How often to check**, which controls the periodic queue check
  (even when a file notification is missed) as well as live processor, memory, other-apps,
  total and per-run refreshes on both the rail and the full list. The default is five seconds;
  enter any number above zero and save to choose another interval.
- **How processor room is counted.** Other apps are the computer's CPU in use less the running runs' live CPU, never
  below zero. A running run's block is the larger of its ask and its use, and an ended run's is its use. The heading's
  free is the computer's processors less the runs' use less other apps, never below zero, which is the idle
  processors: "4.2 free for runs" with 3.3 left as a gap after the blocks and 0.9 idle inside them, drawn hollow. A hollow
  end is the idle part of a run's ask, counted free only as far as the computer has idle processors: when asks plus other
  apps pass capacity, excess hollow ends trim proportionally to stay on one line at capacity (disappearing completely once
  live use and other apps fill the computer), and if live use plus other apps still pass capacity, the bar scales past it
  with top and bottom edge ticks marking capacity. The key line and hovers still report the full hollow total and how much
  of it is free now.
  Infinitary's line counts processors from what is idle and charges a run's ask only until its first full sample, so
  the hollow part is free to it as far as the computer is idle. A block's use line is drawn from the left, and a run past its ask is orange from the
  ask on; memory blocks keep their unused part solid. Without a reading for the computer's CPU in use or for every
  shown run's CPU, such as on systems other than Linux or after a missed sample, the bar keeps its asks and its **not
  asked for** block. A hidden ended run counts as other apps. Free is not a promise to start: Infinitary keeps a
  share back, also checks memory and starts runs in line order. Both Room map bars always stay on one line. It uses only the readings the panel already takes.
- **Reserved room.** Off by default, set for each surface in the rail menu and in **Customize**, and carried by
  **Apply to both** and **Reset**. On, each bar ends in a dashed block for what Infinitary keeps back from runs,
  at most the gap, free is lessened by it ("3.36 free for runs" and "1.2 GB free for runs" on the sample), and a key line
  says "Reserved by Infinitary" with both amounts, noting how much fits or is drawn when a bar clips its reserve. The panel does not read the reserve; it copies Infinitary's shares
  from its build 0.8.19: memory keeps the larger of 512 MiB and a tenth of the computer's memory, and processors keep a
  fifth of those not in use. A later Infinitary can change them and this panel will not know until it is updated.
- **How memory room is counted.** Other apps are the computer's memory in use less the summed resident memory
  of the running runs, never below zero. Free is the computer's memory less each running run's larger of ask and
  resident memory, less other apps, never below zero. A run whose program ended counts only its resident memory, as
  Infinitary's line drops its reservation to that, so free reads the same with Ended runs shown or hidden. Without a reading for the computer's memory in use or for every
  running run, such as on systems other than Linux, the bar keeps its **not asked for** block and the details leave
  out **Memory now**. It uses only the readings the panel already takes.
- **Unavailable readings.** If the saved queue cannot be read, the panel says so. If the
  computer's capacity is unavailable, Room map scales the Running bars to the requests and explains the
  fallback. A changed journal format can remove historical notes without stopping the queue.

## Keys and commands

Tab reaches blocks, waiting rows, buttons, priority marks and task keys. Enter or Space presses a button or
pins details. In the view menu, use Up or Down or Tab to move between choices and
Enter or Space to select. In the check interval menu, Tab moves between controls and Enter in
the field saves. Escape closes a menu or pinned details and returns focus to the panel.

The **Show heavy-run details** command opens the full list.

## Files

The panel is TypeScript and CSS. `panel.tsx` draws the rail, `blocks.tsx` draws the block views,
`usage-views.tsx` draws totals, meters, sparklines and display editors, `cards/` holds the full list and request choices, `finished.ts` and `finished-view.tsx` work out and draw the Finished section, and `server.ts` with `proc-usage.ts` reads the saved queue and Linux process counters.
`focus.ts` and `focus-box.tsx` work out and draw the focus box, the dimming and the edge. `folded.ts` and `folded-news.tsx` say what the folded rail holds. `manifest.json` declares the panel and its permissions. The [screenshot renderer](tests/screenshots/README.md)
uses fictional data and an offline browser.

Run the checks with `node --test tests/*.test.mjs` on Node 24 or later.

## License

[MIT](LICENSE)
