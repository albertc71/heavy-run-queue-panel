# Capture the queue for documentation

From the repository root, with Node 24 or later, npm and ImageMagick 7 (`magick` with WebP support):

```sh
cd tests/screenshots
npm ci --ignore-scripts
npm run browser
npm run capture -- ./pictures
```

The first two npm commands install the tools and Playwright's headless Chromium. For another
capture, run just the last command with a **new** directory name. Its parent must exist. Inspect
the results before copying the pictures you want into `docs/`. The panel and the ordinary Node
tests do not need these tools.

The command writes 26 lossless WebPs at twice display size:

- `rail-{zen,room,tiles,timeline}.webp` and `list-{zen,room,tiles,timeline}.webp`
- `rail-zen-meters.webp`, `list-zen-meters.webp` and `narrow-list-zen-meters.webp` with Zen meters selected
- `rail-ask.webp` with a waiting run pinned on the rail and its request choices open
- `rail-skipped.webp`, `list-skipped.webp` and `skipped-details.webp` with a run that started by skipping the wait, and `rail-`, `list-` and `narrow-list-skipped-urgent-long.webp` with that run urgent and its task name too long for its row
- `rail-focus.webp` and `list-focus.webp` with a project focused and a task on screen
- `rail-reach-menu.webp` with the rail's **How far back** setting at 24 h, and `list-reach.webp` with the full list's one row per task and one task opened
- `pace.webp` and `view-menu.webp` with the two header menus open
- `details.webp` with a waiting run pinned, and `ask-sooner.webp` with the request choices open

`example.jsx` supplies fictional tasks, runs and computer capacity in memory. The capture uses
the repository's rail, full list, menus and queue styles in a fresh offline browser. It never
loads the panel server, reads a live queue or writes a message. The clock, locale, fonts, viewport
and scale are fixed. The surrounding frame, dark theme and shared UI controls are stand-ins for
the host, not a capture of the installed app. Like the host's frame, the stand-in cuts whatever
reaches past the panel's box, outlines and shadows included.

Run `node run-text.mjs [pictures]` for the Linux run text journey. It checks the two independent opt-ins, a one-run read from pinned details, keyboard focus, grouped runs, the short rail, and the paired view. The host reply is a stand-in here; `node --test tests/run-text.machine.test.mjs` exercises the same server action against real Linux processes and disposable session records.

The command also fails, and writes nothing, when the meters in a CPU or RAM column of the Now / ask or Zen
view differ in length, when a tile's CPU and RAM meters differ in length, when a run's
reading or request prints other than one decimal, or when the numbers, slashes or requests of a
column in the Now / ask, Zen or Timeline views, or of a tile's two rows, do not line up. It checks
every captured frame, then draws running asks of different sizes, such as 12, 2.44 and 1.95 GB,
with meters and recent trends on the rail and in the wide and narrow full list.

It also fails when the Room map's processors bar does not read "3.36 free for runs" with run blocks of 4, 2.5 and 0.1 of
12 processors (each run's ask, or its use when larger, and the ended run's use), the hollow end of the first run (0.9
idle) and the orange end of the second drawn inside them, its other-apps (2.1) and free blocks (the 2.46 gap) drawn in
proportion, with "other" on the rail and "other apps" in the list, or when hovering a run, other apps or free does not
say the idle part is free because Infinitary counts processors from use, that the reserve is already taken out, and name
memory and the line's order. It fails when the key line under the bars does not read the hollow sentence (shorter on the rail). It
checks that the list's guide covers both bars, that a missing run CPU or computer CPU in use reads "no reading" and
"7 of 12" while the memory bar keeps its room, that a system without run readings keeps "not asked for", that the ended run, once hidden, moves its 0.1 into other apps with free
unchanged, and that a 0.3-processor other-apps block draws no label.

It also fails when the Room map's memory bar does not read "1.2 GB free for runs" with its other-apps and free
blocks drawn in proportion, when a waiting run's pinned details in Room map, Tiles or Timeline do not say "2.8 GB short"
(4 GB asked) or "0.8 GB short" (2 GB asked) in the danger colour, or "fits now" for the 2 GB ask once memory is freed, with their boxes inside the details, or when they promise a
start. It then draws a nearly full computer, where nothing is free and the bar stays on one line with its outline ending at the computer and the 1.55 GB past it hanging outside as an orange striped end (drawn to scale, at least 6 px wide, with an "Over 16 GB by 1.55 GB" key line),
and a run without a memory reading, where the bar and details leave memory room out, and a total that is not a whole number of GB, where the
heading, even at "100.52 GB free for runs", must stay inside the lane's last column. It also hides the ended run in the Ended runs setting and fails when free memory or the shortfall change. It fails when the skipped-wait note appears because other apps alone fill memory.

It also fails if a priority slot is not 14 px wide or follows its task key in a captured view or run details, except the Room map rail where that slot is hidden. It checks Zen text by default, switching to meters on each surface and following the Run use setting.

Run `node room.mjs` from this directory for the Reserved room and memory-past-ask journeys: a memory block past its
ask is orange from the ask on and counts the run's use; Reserved room is off by default, with a divider before the
empty end of each bar and hover words on it; turning it on in the rail
menu draws the dashed reserved blocks and adds the held-unused and reserved key lines and the hover words; the headings
read "3.36 free for runs" and "1.2 GB free for runs" and Memory now counts the reserve with it off or on; it leaves the
list alone until set there; Labels and
legend off removes the key lines; **Customize**, **Reset** and **Apply to both** carry it; a crowded computer keeps
the reserve inside the bar; live CPU overflow labels drawn CPU use on both surfaces while keeping the memory overflow
key and missing-CPU asks fallback intact, the orange end past the outline on each over-committed bar sits where the bar's scale puts the computer's size and opens a box naming how far past the computer it is when hovered (`over-end.mjs` holds that check), and the full list's Room map fits a 300 px card (dark and light, Running only, Reserved room, over-capacity bars, Customize open, paired picker and pinned details) with stacked full-width bars and no cut text while keeping its inline wide layout at 800 px.

Run `node memory-owners.mjs` from this directory after changing the optional memory breakdown. It checks the default-off setting, opening and closing, the draft, and unsupported and paired fallbacks with an offline host.

Run `node paint.mjs` from this directory after changing what redraws with a new computer reading. It
opens the rail and the full list in the same offline Chromium and checks which graphics layers exist
and which each reading paints again. With long waiting lists, computer totals use two isolated smooth bar rows in every view.
On Room map, a reading that keeps each number's width paints those rows, each lane's heading, other-apps block and free block and the Held unused
key line, nine on the rail and eighteen while the full list is open. Turning **What the queue waits for** on adds the line under Waiting that says what the next run lacks as one layer per surface (ten on the rail, twenty while the full list is open).
A waiting list of 50 runs or more is one more layer on its surface in every view, whatever the totals show; no reading
paints it, and no row has a layer of its own.
It also covers every view, total, waiting-list and visibility choice, that closing, hiding or
shortening a list drops its layers, that Reserved room on adds each bar's reserved block as a layer (the processors
one repaints with a reading, the memory one does not), that a surface scrolled just below the screen keeps them, and that a surface
hidden and shown again holds them in the first layer tree Chromium reports.

Run `node redraw.mjs` from this directory after changing a waiting row, or what the panel keeps from one queue to the
next. With 130 waiting runs, in every view on the rail and in the full list, it checks that the pointer changing row builds
at most three rows, that a run leaving or joining builds only rows that show something else, and that a new computer reading builds
no waiting row and lays the page out at most three times while the bars ease. In Zen and the Room map a row stands for a
task, so it opens one task's runs too, and the generated queues open every task. As in the app, each reading of the queue comes some
seconds after the clock's last minute, so the Timeline's lanes of the last 15 minutes move with it and are built again. The check
then makes 60 changes to a generated queue in each of those eight places, and again with a paired computer's queue: runs leaving,
starting or losing their id, tasks taking another name or priority, a project focused, another task on screen, a minute passing.
After each one it draws the same queue again from nothing beside the first and checks that the two panels read the same, with
their bars and running rows, that no waiting run is missing and that the number columns and lanes line up. Pass a number, as
in `node redraw.mjs 7`, for other queues.

The stand-in page eases its bars for 360 ms and moves its clock once a minute, as the app does. A check that measures a bar waits
for it with `eased.mjs`.

Run `node subscriptions.mjs` from this directory to check subscription cleanup across empty,
replaced and overlapping queues, and tasks leaving and rejoining the board. It uses the same
offline Chromium, with a task-read bridge that can deliver an obsolete reply after unsubscribe.
It replays a few orders that matter, among them a board that has not arrived and a closed task
becoming newer than another, then runs 300 generated orders of queue changes, board changes,
lookup answers and late replies, some with the board arriving while a queue change is still
being drawn. After each step it checks that one board subscription is held while any run is listed
and none otherwise, that no more than 12 closed tasks are looked up, the newest runs' first, and
that each listed run shows its task's newest name. Pass a number, as in `node subscriptions.mjs 7`,
for other orders.

Run `node group-ask.mjs` from this directory to check the default-off group ask and its draft in every full-list view with fictional tasks.

Run `node keyboard.mjs` from this directory to check keyboard focus in the same offline Chromium. On the rail and in
the full list, it focuses the last waiting row of the Room map, presses Enter, then Tab to **Open task**, and lets that
run start with the same ID. **Open task** must stay the same focused button, press Enter must open the task, and the
started run must offer no request. It runs this twice more with **Finished runs** on, where the pinned details must still come before the finished rows in Tab order.

Run `node long-keys.mjs` from this directory to check long task keys in the same offline Chromium. On the rail at 300, 320 and
440 px, in Timeline and in Tiles, it draws urgent waiting runs, a Normal one and a running urgent one, with keys from
`WEB-3` to `PLATFORM-98765`. It fails when a key, its whole priority mark or a tile's elapsed time lies outside the label
or tile that clips it, when a mark overlaps its key, when a Timeline lane is under 80 px wide or the lanes differ in
extent, when the page or the rail scrolls sideways, when an urgent mark takes a different width from a Normal one, or when a
run's own button does not name its priority.
It then draws three running runs in the full list at 300 px, in Zen (text and meters), the Room map in each **Run use**
style, Tiles and Timeline, and in Zen and the Room map without run readings. It fails when a key is cut short, leaves its
row or has other words or a meter drawn over it.

Run `node timeline.mjs` from this directory to check the full list's **Timeline** across narrow, mid-width and wide cards
(300, 320, 400, 438, 500, 598 and 800 px, dark and light) and the 300 px rail. It fails when a card under 400 px inside
spends 200 px on the label column instead of sizing to the widest key, when cards from 400 px inside lose the 200 px label
column or task names, when tracks fall below their readable minimum or misalign, when running CPU/RAM rows (Meters, Recent
trends and uneven asks) clip or fail to span full width below 560 px inside, when time axis ticks overlap each other or
`now` (including `12:12`, `12:13:05` and `12:14` with short, 9-character and 14-character keys on both cards and the 300 px
rail), when long keys (`PLATFORM-98765`) or keys past the 55% cap (`INFRASTRUCTURE-987654`) clip priority marks or collapse
the track, when focused-task highlighting or pinned details overflow at 300 px, or when wide cards (`>= 560 px` inside)
regress from the 200 px label column with visible task names, uncut keys beside long titles, AM/PM axis ticks and
track-aligned usage rows. Pass a new folder name to keep pictures.

Run `node tile-edges.mjs` from this directory to check the right edge of **Tiles** at every whole rail width from 300 to
440 px. The frame clips one device pixel at 4/3 scale to reproduce the missing border beside the scrollbar. With 59
waiting runs and again with a short queue, the check measures tile borders, waiting requests, CPU and RAM totals and
per-run meter values against the visible frame and their tiles. The tile borders and the computer picker in all four
rail views need another device pixel inside the cut for paint rounding, allowing 0.05 CSS px for measurement. In Zen
and the Room map it first opens each task's runs, so the rail still scrolls. The check
also opens the short queue in **Tiles** in the full list at 500 and 800 px. Pass a new folder name to keep pictures.

Run `node labels.mjs` from this directory to check the Room map's bar labels in the same offline Chromium. It draws one
running run that asked for 4 processors and 8.5 GB and uses 0.07 and 8 GB, on a computer with 20 processors (2.2 in use)
and 31 GB (23.7 GB in use), on the rail at every even width from 300 to 440 px, then again with 1.2 processors in use.
It fails when a block hides its label although the words fit inside it, draws words that do not fit or that reach past
its edge, draws them without their padding although the padding fits, or hides the other-apps block's label before
giving way to "other". It also fails when no width draws "other" or the run's key in a block too narrow for the words
with their padding, none draws them with their padding again, or none hides "other".

Run `node rings.mjs` from this directory to check that a run's ring lies inside the panel. In Zen (text and meters),
Room map, Tiles and Timeline with **Finished runs** on, and in Timeline again with one run admitted and another ended a
second before the clock, on the rail at 300, 320 and 440 px and in the full list at 800 and 500 px, it hovers, pins and
keyboard-focuses each run in turn, and works out each of the run's rings from its box, outline width and offset. It
fails when a surface is not drawn at its width, when a click opens no pinned details or Escape leaves them open, when
that run is not the one lit, when its ring lies past the panel's box, which the host's frame cuts, or past a box inside
the panel that cuts what it holds, naming the side, when a Zen row draws no time or the running APP-7 row's time is not
17m, or when a row's time ends less than 2 px from the ring's inner edge. It measures where a ring lies, not how it is
painted, so a Timeline segment's faded start counts as drawn.

Run `node skip-cost.mjs` from this directory to check the cost box in **Skip wait…** on the rail and in the full
list: two override radios only (no urgent radio), **Move to front** stepping down to secondary while open, no box before a choice, the figures and words (memory counted as what runs hold plus other apps) when both totals are passed, when
only the computer's reading changes to leave room, and when what is in use cannot be read, that a changing reading
leaves keyboard focus alone, that **Write the message** drafts the same text, and that **Cancel** and **Hide skip** close without drafting and stop
reading the computer. Pass a new folder name to keep a picture of each state.

Run `node move-to-front.mjs [pictures]` from this directory to check Option B's popup-only **Move to front** button across
all four views on the rail and full list: #1 draft wording when no urgent task waits, honest warning notes and enabled **Move to front**
front-of-queue drafts under urgent ties (including already-urgent non-#1 tasks) and when order is old, incomplete or missing priorities, omission on known #1, fresh read/board signature checks
(including rank shift, becoming #1, duplicate Enter, popup close and 60 s timeout), zero extra waiting-row controls, untouched running/exited
runs, and 300 px narrow dark and light layouts.

Run `node folded.mjs` from this directory to check what the panel says on its folded rail. It drives the real
panel with a recording `rail.summarize` on a paused clock, and checks the counts, the strong waiting part that
leads after 10 minutes, the start line for two minutes, a newer start replacing it and the unreadable
words. It draws the recorded parts in a stand-in for the host's collapsed header, laid out as the host lays it out
beside the title and the list and collapse buttons, with the host's whole-parts rule, and fails when a 349 px rail
does not draw the running and waiting counts whole side by side, two-digit counts included, or when the narrowest
300 px rail does not lead with the running count, or with the strong waiting count once a wait passes 10 minutes. The stand-in's title face is a little wider than the host's, so
its room errs small. Pass a new directory to keep a picture of each state. Set
`BASELINE` to a copy of the panel from before a change to also check that the open panel draws the same HTML.

It also stops the background process behind a folded panel and fails when the header keeps the old counts past two minutes.

Run `node stopped.mjs` from this directory, on Linux, to check what the panel says when its background process stops. It
runs `server.ts` in a process of its own (`queue-server.mjs`) over a temporary data folder with two real programs in it,
draws the rail, the full list and a folded rail, then kills that process and moves the pages' clocks on. It fails when an
old run, count or bar stays, when the last reading's time or the Retry step is missing, also with a paired computer picked,
when a setup line or a guess about another computer's queue stays beside them, when the CPU and RAM totals go, stop
following the computer or read zero under **Running only**, when a stopped panel with an empty saved queue hides,
when a process that still answers behind an old queue is called stopped, or when the queue does not come back once the
process runs again. It also checks that a bar whose first reading has not come reads "no reading". The window, its orange
dot and its Retry are not drawn. Pass a new directory name to keep pictures; set `BASELINE` to a copy of an older panel to
only take the same pictures of it.

Run `node queue-history.mjs` from this directory to check **Waiting history** in the offline full list: it is off by default, remembered when enabled, opens on a press, resets to off, leaves the rail alone, and hides unreconciled history. Pass a new directory name to keep pictures.

Run `node finished.mjs` from this directory to check the **Finished runs** option in the same offline Chromium: it is off until
switched on in the rail's menu or the full list's **Customize**, then shows the section after Waiting in each view with the
newest three runs on the rail, the full list's rows and longest wait, run details with **Open task** and no request, a
**since** time when the journal starts inside the hour, and narrow full-list cards down to 300 px wide (dark and light,
all four views, 1 h ungrouped and 24 h task-grouped collapsed and expanded, pinned details, long keys, closed tasks and
hour-plus durations) with no overlapping or cut text while keeping the 800 px full-list and rail inline layouts unchanged.
Pass a new directory name to keep a picture of each state.

Run `node focus.mjs` from this directory to check how the panel follows the focused project and the task on screen, in the same
offline Chromium. It draws a queue of eight runs across the four views on the rail and in the full list and checks the box's words
and place above Running, that exactly the other projects' runs are dimmed, the accent bar on the shown task alone (computed styles
included), **Show all** and **Dim others** on each surface and their reset when the focus changes, the **No KEY runs** box, a project the
board does not list, no box while only a task is shown with no project focused, nothing saved or edged once a task leaves the screen at All projects (and a legacy `focus: null` record ignored and cleared), a phone with no shown task, the last viewed task saved, edged, replaced and cleared, a phone and a computer window (or two windows) on one store that must write the saved task once each and then stay quiet, and a host that sends no
view. It then draws 60 generated queues in every view, on both surfaces, with no focus, a focus and **Show all**, and fails when
the focus changes any total, bar length, count or row place. Pass a new directory name to keep pictures.

Run `node order.mjs` from this directory to check that the waiting runs read in the order they start, next on top. It
draws six waiting runs whose start order differs from the order they joined, in all four views on the rail and in the full
list, and reads the rows by where they are drawn. It fails when a run is out of place, when a run's details give another
place than its row, or when they do not say when the run joined. It also checks the heading's words when the order
is known, when one or all priorities are unknown, when the queue is old or may be missing runs, with **Labels and legend**
off, that each heading stays on one line on a 300 px rail, and that no run says how many are ahead while the order is not
known. Pass a new directory name to keep pictures.

Run `node task-rows.mjs` from this directory to check the waiting rows that stand for tasks, with 152 generated waiting
runs of 60 tasks. It opens Zen and the Room map on the rail and in the full list and fails when a task does not have one
row at its first run's place with that run's ask and wait, when the heading counts the tasks wrongly, or when a button
opens or closes a task's runs wrongly from the keyboard, or a row does not pin its details. It also checks that the line under Waiting stays hidden until **What the queue waits for** is on, shows what the
next run lacks when turned on, and that the Room map has no reason column, and, dark and light, that the full list's columns line up
with their headings at 320 and 800 px, that no **N runs** button covers words on either surface, and that the heading
splits no count or phrase. It checks that the task on screen, the other projects' rows and the priority marks show as
before, that Tiles and Timeline draw every run, and that **One row per task** starts on and is kept per surface. Pass a
new directory name to keep pictures.

Run `node queue-wait.mjs` from this directory to check the line under the Waiting heading that says what the next run
lacks, on a fictional queue in all four views, on the rail and in the full list, dark and light, at 300, 320 and 800 px. It
fails when the line wraps onto more than one line, clips or drops any figure, does not name memory, processors or both as they are short, or covers other words; when
it shows although nothing is short, nothing waits, no block is recorded, the readings it needs are missing, no program is
open, or the queue is old or may miss runs; when the Room map's headings, its free block, the line and Memory now give different free
room with **Reserved room** off or on; or when **What the queue waits for** does not start off and stay per surface. Pass
a new directory name to keep pictures.

Run `node short-rail.mjs` from this directory to check the rail's short waiting list in the same offline Chromium, with the
page as the rail's frame. In every view and at every height from 240 to 760 px it checks that the rows shown and the link's
number are all the waiting rows and that one more would not fit, then the task on screen far down the line, opening and
closing by pointer and keyboard, a drained or widened line, a stale reading's note, a task's other runs, and the header menus
on a low rail. It takes several minutes. Pass a new directory name to keep pictures.

Run `node pace.mjs` from this directory to check that every reading and redraw path on the rail and the full list
(processors bar, memory bar, other apps, free, reserved, totals, run rows across all four views, Recent trends,
run/room details, Skip wait CostBox, stale clears and waiting-to-running transitions) follows the check
interval chosen in the clock dropdown (default 5 s, custom intervals and reset to Default) rather than refreshing every
1–2 seconds.

Run `node computers.mjs` from this directory to check the per-window popover computer picker when paired work computers are
present: single-computer setups hide the picker, multi-computer setups (2, 4, and 10 computers at 300/320 px rail and 500/800
px full list) render a single compact selector bar with status dot, active name, Home tag, alert pill for other offline or
pressure-warning machines, total count, and chevron; opening the anchored dropdown shows paced CPU and RAM percentages with
micro-bars (unclipped via `minHeight`), filters at 6+ computers with two-step Escape and ArrowUp/ArrowDown keyboard
selection, coordinates mutual exclusion with header menus and `menuOpen` popup suppression, shows the next setup step in
place of a queue that is not arriving, per window and with zero shared-store writes, handles unknown readings, macOS memory
pressure, and removal fallback, and paces routine fleet percentages to the check interval while flushing status changes and
dropdown opens immediately. Pass a new directory name to keep pictures.

Run `node paired.mjs` from this directory to check another computer's queue in place of the home's, on ten fictional Mac,
Linux and Windows computers: its own runs and names in every view, counts in the menu and on the closed bar at 300 px without
overflow, queues that are last saved, incomplete, unreadable or turned off, a queue that stops arriving and comes back, each
setup line with its command and **Copy**, its waiting runs in the order they start, what a Mac's runs use with its other apps and free room, two windows on two computers, and a home whose own queue cannot be read. It also
checks a home queue that may not be whole, as on Windows: the line above its runs, no claim that it is empty, also with
**Finished runs** on, and a rail that stays. Pass a new directory name to keep pictures.
