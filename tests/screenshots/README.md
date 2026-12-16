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

The command writes 12 lossless WebPs at twice display size:

- `rail-{room,tiles,timeline,table}.webp` and `list-{room,tiles,timeline,table}.webp`
- `pace.webp` and `view-menu.webp` with the two header menus open
- `details.webp` with a waiting run pinned, and `ask-sooner.webp` with the request choices open

`example.jsx` supplies fictional tasks, runs and computer capacity in memory. The capture uses
the repository's rail, full list, menus and queue styles in a fresh offline browser. It never
loads the panel server, reads a live queue or writes a message. The clock, locale, fonts, viewport
and scale are fixed. The surrounding frame, dark theme and shared UI controls are stand-ins for
the host, not a capture of the installed app.
