# Heavy-run queue

A small side-rail panel for Infinitary that shows which heavy runs are going on this computer
and which are waiting in line for room. It answers "what is actually running right now, and why
is my run still waiting?" at a glance, and opens into a card with the whole line.

<p align="center">
  <img src="docs/intro.webp" alt="A short silent preview: the Heavy-run queue panel on the side rail with 2 runs going and 5 in line, the first waiting run's hover with the size it needs and the free room it met, a run's program exiting and its row dimming, the next run moving up, then the whole-line card with its order strip and table" width="800">
</p>

<p align="center"><a href="https://github.com/albertc71/heavy-run-queue-panel/releases/download/v1.0.0/heavy-run-queue-intro.mp4"><b>Watch with sound</b></a> (30 seconds, with background music)</p>

## What it shows

<p>
  <img src="docs/rail-dark.webp" alt="The panel on the side rail in the dark theme: Running 1 with one live run and one dimmed run marked exited, In line 5 with the first waiting run marked no room, two more waiting runs and a Whole line, 2 more link" width="300">
  <img src="docs/rail-light.webp" alt="The panel on the side rail in the light theme: Running 2 with two runs, In line 5 with the first waiting run marked no room, two more waiting runs and a Whole line, 2 more link" width="300">
</p>

On the side rail:

- **Running** counts the runs going now. A run whose program has exited, while the line still
  holds what its processes use, follows them as a dim row marked *exited*; rest on it to see when
  it exited.
- **In line** lists the first three waiting runs. The first one says why it waits: *no room*, or
  *no reading* when the app has no fresh reading of this computer. Rest on it to see the size it
  needs, the free room the line last found and when, and whether a smaller run may pass it.
- A run that has asked two or more times shows how often, and since when, when you rest on it.
- **Whole line** opens the card. Clicking a row opens its task.

<p align="center">
  <img src="docs/whole-line.webp" alt="The whole-line card in the dark theme: an order strip with 2 running at the right, the 1st, 2nd and 3rd waiting runs with their declared sizes, +2 more in line, the free room the 1st met, a note that passing is open, the override path, and a table of all seven runs with task, state, ahead, reason, declared, age and tries" width="800">
</p>

The whole-line card draws the line's order, from the runs waiting on the left to what runs on
the right, with each run's declared processors and memory. Under the first waiting run it gives
the free room the line last found. Above, it says whether a smaller run may go ahead of the first
(passing open) or not (passing closed); without the journal it gives the general rule, that a run
that fits may pass during the first 5 minutes the first waits at the front. Below it, a table lists every run with its task, state,
how many wait ahead of it, why it waits, its declared size, its age and its tries.

The pictures and the video show a made-up line of seven runs with made-up tasks. They are
drawn by this panel's own code with Infinitary's design library, not mocked up.

## Status

This panel is a personal panel, not an official part of Infinitary, and it leans on details the
app does not promise to keep:

- It reads the app's saved heavy-run line, `load/holds.json`, and its journal,
  `load/journal.jsonl`, in the app's data folder. Neither file has a published shape. If an
  Infinitary update changes them, the panel says it can't read the line until it is updated.
  If only the journal changes, the panel keeps working without the exited, block and tries details.
- It shows this computer's line only, not other computers the app works with.
- It reads the files once a minute, and once more when the panel opens.
- It only reads. It never starts, stops, reorders or overrides a run.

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
`use-line.ts`, `queue.css` and the `cards` folder, plus `LICENSE`, which the MIT license asks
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
  how often a task asked for a run, and what the first waiting run met.
- From the app: open tasks' keys and titles, to name each run, and whether this computer has a
  fresh processor and memory reading.

It keeps its latest reading in its own panel storage and sends nothing anywhere.

## Files

`panel.tsx` draws the rail, `cards/line.tsx` draws the whole-line card, `server.ts` reads the
files, `line.ts` checks their shape and words what the panel shows, and `use-line.ts` holds the
panel's reads. `manifest.json` names the panel, its maker and version, its card, its header
button and its command.

## License

[MIT](LICENSE)
