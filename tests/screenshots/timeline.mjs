import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { LIGHT } from "./light-theme.mjs";

// Asked for (HERQ-353): the full list's Timeline keeps a readable track in cards down to 300 px wide instead of
// spending 200 px on a fixed label column, while leaving wide cards (>= 560 px inside) and the side rail unchanged.
const output = process.argv[2];
const pictures = new Map();
const EDGE = 0.75;

const bundle = await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ["example.jsx"],
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: { ".css": "text", ".woff2": "dataurl" },
  alias: { "@infinitary/ui": "./ui.jsx", react: "./node_modules/react" },
  define: { "process.env.NODE_ENV": '"production"' },
});

const settleFrame = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

const keep = async (page, frame, name) => {
  if (!output) return;
  await page.mouse.move(0, 0);
  pictures.set(`${name}.png`, await frame.screenshot({ animations: "disabled" }));
};

function measureTimeline(root) {
  const sec = root.querySelector("section");
  const secR = sec.getBoundingClientRect();
  const rows = [...root.querySelectorAll(".hrq-tl-row")].map((row) => {
    const lab = row.querySelector(".hrq-tl-lab");
    const labR = lab.getBoundingClientRect();
    const key = lab.querySelector(".hrq-key");
    const keyR = key.getBoundingClientRect();
    const slot = lab.querySelector(".hrq-priority-slot");
    const slotR = slot ? slot.getBoundingClientRect() : null;
    const mark = slot?.querySelector("svg");
    const markR = mark ? mark.getBoundingClientRect() : null;
    const name = lab.querySelector(".hrq-tl-name");
    const nameR = name ? name.getBoundingClientRect() : null;
    const trk = row.querySelector(".hrq-trk");
    const trkR = trk.getBoundingClientRect();
    const cpl = row.querySelector(".hrq-tl-couple");
    const cplR = cpl ? cpl.getBoundingClientRect() : null;
    const cells = cpl ? [...cpl.querySelectorAll(".hrq-cell")].map((cell) => {
      const meter = cell.querySelector(".hrq-meter, .hrq-trend");
      const num = cell.querySelector(".hrq-math-num");
      const [now, slash, ask] = num ? ["b", "i", ".hrq-math-ask"].map((sel) => {
        const range = document.createRange();
        range.selectNodeContents(num.querySelector(sel).firstChild);
        return range.getBoundingClientRect();
      }) : [null, null, null];
      return {
        metric: cell.dataset.metric,
        meterW: meter ? meter.getBoundingClientRect().width : 0,
        numRight: num ? num.getBoundingClientRect().right : 0,
        edges: now ? [now.right, slash.left, ask.right] : null,
      };
    }) : [];
    return {
      key: key.textContent,
      labLeft: labR.left,
      labRight: labR.right,
      labW: labR.width,
      keyLeft: keyR.left,
      keyRight: keyR.right,
      keyClipped: key.scrollWidth > key.clientWidth + 0.5,
      slotW: slotR ? slotR.width : 0,
      markLeft: markR ? markR.left : null,
      markRight: markR ? markR.right : null,
      nameVisible: !!nameR && nameR.width > 0 && nameR.height > 0,
      trkLeft: trkR.left,
      trkRight: trkR.right,
      trkW: trkR.width,
      cplLeft: cplR ? cplR.left : null,
      cplRight: cplR ? cplR.right : null,
      cplW: cplR ? cplR.width : null,
      cells,
    };
  });
  const ax = root.querySelector(".hrq-ax");
  const axR = ax.getBoundingClientRect();
  const ticks = [...ax.querySelectorAll(":scope > span")].map((span) => {
    const r = span.getBoundingClientRect();
    return {
      text: span.innerText,
      isEnd: span.classList.contains("hrq-ax-end"),
      visible: r.width > 0 && r.height > 0,
      left: r.left,
      right: r.right,
    };
  }).filter((tick) => tick.visible);

  const overflows = [];
  for (const el of root.querySelectorAll("section *")) {
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || st.color === "rgba(0, 0, 0, 0)") continue;
    if (el.closest("[aria-hidden='true']")) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.right > secR.right + 0.75 || r.left < secR.left - 0.75) {
      overflows.push(`${el.tagName}.${el.className?.toString?.() ?? ""}(L:${(r.left - secR.left).toFixed(1)},R:+${(r.right - secR.right).toFixed(1)})`);
    }
  }
  return {
    secLeft: secR.left,
    secRight: secR.right,
    secW: secR.width,
    scrollW: sec.scrollWidth,
    clientW: sec.clientWidth,
    axLeft: axR.left,
    axRight: axR.right,
    axW: axR.width,
    ticks,
    rows,
    overflows,
  };
}

function assertTimeline(read, at, {
  wide,
  minTrack,
  maxLabel,
  expectMeridian,
  expectTickCount,
  requireKeyClip = [],
  minMeter = 12,
  rail = false,
}) {
  assert.ok(read.scrollW <= read.clientW + 1, `${at}: section scrollWidth ${read.scrollW} > clientWidth ${read.clientW}`);
  assert.deepEqual(read.overflows, [], `${at}: elements overflow the container`);
  assert.ok(read.rows.length > 0, `${at}: draws timeline rows`);

  const firstTrk = read.rows[0];
  assert.ok(Math.abs(read.axLeft - firstTrk.trkLeft) <= EDGE && Math.abs(read.axRight - firstTrk.trkRight) <= EDGE,
    `${at}: axis (${read.axLeft.toFixed(1)}..${read.axRight.toFixed(1)}) does not align with tracks (${firstTrk.trkLeft.toFixed(1)}..${firstTrk.trkRight.toFixed(1)})`);

  const edgesByMetric = { cpu: [], ram: [] };
  for (const row of read.rows) {
    assert.ok(Math.abs(row.trkLeft - firstTrk.trkLeft) <= EDGE && Math.abs(row.trkRight - firstTrk.trkRight) <= EDGE,
      `${at} ${row.key}: track misaligned`);
    assert.ok(row.trkW >= minTrack, `${at} ${row.key}: track width ${row.trkW.toFixed(1)}px < ${minTrack}px`);
    if (wide) {
      assert.ok(Math.abs(row.labW - 200) <= EDGE, `${at} ${row.key}: wide label column ${row.labW.toFixed(1)}px != 200px`);
      assert.equal(row.nameVisible, true, `${at} ${row.key}: wide layout should show task name`);
    } else {
      assert.ok(row.labW <= maxLabel, `${at} ${row.key}: narrow label column ${row.labW.toFixed(1)}px > ${maxLabel}px`);
      assert.equal(row.nameVisible, false, `${at} ${row.key}: narrow layout should hide task name`);
    }
    assert.ok(Math.abs(row.slotW - 14) <= EDGE, `${at} ${row.key}: priority slot width ${row.slotW.toFixed(1)}px != 14px`);
    if (row.markLeft !== null) {
      assert.ok(row.markLeft >= row.labLeft - EDGE && row.markRight <= row.labRight + EDGE, `${at} ${row.key}: priority mark clipped`);
      assert.ok(row.markRight <= row.keyLeft + EDGE, `${at} ${row.key}: priority mark overlaps key`);
    }
    assert.ok(row.keyLeft >= row.labLeft - EDGE && row.keyRight <= row.labRight + EDGE, `${at} ${row.key}: key outside label`);
    if (requireKeyClip.includes(row.key)) {
      assert.equal(row.keyClipped, true, `${at} ${row.key}: over-cap key should truncate with ellipsis`);
    } else {
      assert.equal(row.keyClipped, false, `${at} ${row.key}: key unexpectedly clipped`);
    }
    if (row.cplW !== null) {
      if (wide) {
        assert.ok(Math.abs(row.cplLeft - row.trkLeft) <= 1 && Math.abs(row.cplRight - row.trkRight) <= 1,
          `${at} ${row.key}: wide usage row should align under track`);
      } else {
        // The rail reserves 1.5 px on its right edge (.hrq margin-inline-end) to stay clear of the host clip.
        const rightEdge = rail ? read.secRight - 1.5 : read.secRight;
        assert.ok(Math.abs(row.cplLeft - read.secLeft) <= 1 && Math.abs(row.cplRight - rightEdge) <= 1.25,
          `${at} ${row.key}: narrow usage row (${row.cplLeft.toFixed(1)}..${row.cplRight.toFixed(1)}) should span container (${read.secLeft.toFixed(1)}..${rightEdge.toFixed(1)})`);
      }
      assert.equal(row.cells.length, 2, `${at} ${row.key}: usage row draws CPU and RAM cells`);
      for (const cell of row.cells) {
        assert.ok(cell.meterW >= minMeter, `${at} ${row.key} ${cell.metric}: meter ${cell.meterW.toFixed(1)}px < ${minMeter}px`);
        assert.ok(cell.numRight <= read.secRight + EDGE, `${at} ${row.key} ${cell.metric}: number clips right edge`);
        if (cell.edges) edgesByMetric[cell.metric].push(cell.edges);
      }
    }
  }
  for (const [metric, list] of Object.entries(edgesByMetric)) {
    if (list.length < 2) continue;
    for (const part of [0, 1, 2]) {
      const xs = list.map((row) => row[part]);
      assert.ok(Math.max(...xs) - Math.min(...xs) < EDGE, `${at} ${metric}: usage numbers misaligned (${xs.map((x) => x.toFixed(1)).join(", ")})`);
    }
  }

  const timeTicks = read.ticks.filter((tick) => !tick.isEnd);
  const endTick = read.ticks.find((tick) => tick.isEnd);
  assert.ok(endTick && endTick.text === "now", `${at}: axis ends with "now"`);
  if (expectTickCount !== undefined) {
    assert.equal(timeTicks.length, expectTickCount, `${at}: expected ${expectTickCount} visible time ticks, got ${timeTicks.map((t) => t.text).join(", ")}`);
  }
  for (const tick of timeTicks) {
    const hasMeridian = /\s*[AP]M$/i.test(tick.text);
    assert.equal(hasMeridian, expectMeridian, `${at}: tick "${tick.text}" meridian=${hasMeridian}, expected ${expectMeridian}`);
  }
  for (const tick of read.ticks) {
    assert.ok(tick.left >= read.secLeft - EDGE && tick.right <= read.secRight + EDGE,
      `${at}: axis tick "${tick.text}" (${tick.left.toFixed(1)}..${tick.right.toFixed(1)}) clips container (${read.secLeft.toFixed(1)}..${read.secRight.toFixed(1)})`);
  }
  for (let i = 1; i < read.ticks.length; i++) {
    assert.ok(read.ticks[i - 1].right <= read.ticks[i].left - 1,
      `${at}: axis tick "${read.ticks[i - 1].text}" (${read.ticks[i - 1].right.toFixed(1)}) overlaps "${read.ticks[i].text}" (${read.ticks[i].left.toFixed(1)})`);
  }
}

const browser = await chromium.launch();
try {
  const errors = [];
  const open = async ({ flags = {}, display = {}, theme = "dark", width = 300, time = "2025-01-01T17:15:00Z" } = {}) => {
    const page = await browser.newPage({
      viewport: { width: 1400, height: 1400 },
      deviceScaleFactor: output ? 2 : 1,
      locale: "en-US",
      timezoneId: "UTC",
      offline: true,
    });
    page.setDefaultTimeout(8000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date(time));
    await page.setContent('<main id="root"></main>');
    await page.evaluate(({ flags, display }) => {
      Object.assign(window, flags);
      window.initialStore = { view: { view: "timeline", where: "both" }, ...display };
    }, { flags, display });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    if (theme === "light") await page.addStyleTag({ content: LIGHT });
    await page.locator("#rail").getByRole("button", { name: "Show details" }).click();
    await page.locator("#list .hrq-tl-row").first().waitFor();
    await page.locator("#list").evaluate((el, w) => { el.style.width = `${w}px`; }, width);
    await settleFrame(page);
    return page;
  };

  const std = await open({ width: 300 });
  const rail = std.locator("#rail");
  await rail.evaluate((el) => { el.style.width = "300px"; });
  await settleFrame(std);
  assertTimeline(await rail.evaluate(measureTimeline), "rail 300px default", {
    wide: false, minTrack: 185, maxLabel: 80, expectMeridian: false, expectTickCount: 2, rail: true,
  });

  const list = std.locator("#list");
  for (const [width, wide, minTrack, maxLabel] of [
    [300, false, 170, 80],
    [320, false, 190, 80],
    [400, false, 270, 80],
    [500, false, 370, 80],
    [598, true, 340, 200],
    [800, true, 540, 200],
  ]) {
    await list.evaluate((el, w) => { el.style.width = `${w}px`; }, width);
    await settleFrame(std);
    assertTimeline(await list.evaluate(measureTimeline), `list ${width}px dark`, {
      wide, minTrack, maxLabel, expectMeridian: wide, expectTickCount: 2,
    });
    if ([300, 320, 500, 800].includes(width)) await keep(std, list, `after-timeline-${width}-dark`);
  }

  for (const [width, cols, wide, minTrack, maxLabel] of [[300, 2, false, 170, 80], [800, 4, true, 540, 200]]) {
    await list.evaluate((el, w) => { el.style.width = `${w}px`; }, width);
    await settleFrame(std);
    await list.getByRole("button", { name: /^QA-12\..*Waiting for/ }).first().click();
    const dialog = list.getByRole("dialog");
    await dialog.waitFor();
    await settleFrame(std);
    const dlCols = await dialog.locator(".hrq-tip-dl").evaluate((el) => getComputedStyle(el).gridTemplateColumns.trim().split(/\s+/).length);
    assert.equal(dlCols, cols, `list ${width}px pinned details columns`);
    assertTimeline(await list.evaluate(measureTimeline), `list ${width}px pinned details`, {
      wide, minTrack, maxLabel, expectMeridian: wide, expectTickCount: 2,
    });
    if (width === 300) await keep(std, list, "after-timeline-300-pinned");
    await std.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
  }
  await std.close();

  const light = await open({ width: 300, theme: "light" });
  assertTimeline(await light.locator("#list").evaluate(measureTimeline), "list 300px light", {
    wide: false, minTrack: 170, maxLabel: 80, expectMeridian: false, expectTickCount: 2,
  });
  await keep(light, light.locator("#list"), "after-timeline-300-light");
  await light.close();

  const longKeys = { urgent: ["WEB-3", "PLATFORM-12345", "SHOP-1364"], normal: "PLATFORM-54321", running: "PLATFORM-98765" };
  const pLong = await open({ width: 300, flags: { longKeys } });
  await pLong.locator("#rail").evaluate((el) => { el.style.width = "300px"; });
  await settleFrame(pLong);
  const railLong = await pLong.locator("#rail").evaluate(measureTimeline);
  assert.ok(railLong.rows.some((row) => row.key === "PLATFORM-98765"), "rail draws long key fixture");
  assertTimeline(railLong, "rail 300px long keys", {
    wide: false, minTrack: 120, maxLabel: 145, expectMeridian: false, expectTickCount: 2, rail: true,
  });
  for (const [width, minTrack] of [[300, 110], [320, 130]]) {
    await pLong.locator("#list").evaluate((el, w) => { el.style.width = `${w}px`; }, width);
    await settleFrame(pLong);
    const listLong = await pLong.locator("#list").evaluate(measureTimeline);
    assert.ok(listLong.rows.some((row) => row.key === "PLATFORM-98765"), `list ${width}px draws long key fixture`);
    assertTimeline(listLong, `list ${width}px long keys`, {
      wide: false, minTrack, maxLabel: 145, expectMeridian: false, expectTickCount: 2,
    });
    if (width === 300) await keep(pLong, pLong.locator("#list"), "after-timeline-300-long-keys");
  }
  await pLong.close();

  // 21-character keys exceed the 55% label cap at 300 px, forcing key ellipsis while keeping the track readable.
  const extremeKeys = { urgent: ["WEB-3", "INFRASTRUCTURE-987654", "SHOP-1364"], normal: "APP-9", running: "INFRASTRUCTURE-123456" };
  const pExtreme = await open({ width: 300, flags: { longKeys: extremeKeys } });
  const extremeRead = await pExtreme.locator("#list").evaluate(measureTimeline);
  assert.ok(extremeRead.rows.some((row) => row.key === "INFRASTRUCTURE-987654"), "list 300px draws over-cap key fixture");
  assertTimeline(extremeRead, "list 300px over-cap key", {
    wide: false,
    minTrack: 105,
    maxLabel: 145,
    expectMeridian: false,
    expectTickCount: 2,
    requireKeyClip: ["INFRASTRUCTURE-987654", "INFRASTRUCTURE-123456"],
  });
  await keep(pExtreme, pExtreme.locator("#list"), "after-timeline-300-extreme-key");
  await pExtreme.close();

  // Wide layout keeps the task key unclipped even beside a task name much wider than the 200 px label column.
  const pLongTitle = await open({ width: 800, flags: { skippedWait: "urgent-long" } });
  const longTitleRead = await pLongTitle.locator("#list").evaluate(measureTimeline);
  assert.ok(longTitleRead.rows.some((row) => row.key === "REL-1"), "list 800px draws urgent-long fixture");
  assertTimeline(longTitleRead, "list 800px long task title", {
    wide: true, minTrack: 540, maxLabel: 200, expectMeridian: true, expectTickCount: 2,
  });
  await pLongTitle.close();

  const pTrends = await open({ width: 300, display: { "display.list": { runDisplay: "trends" } } });
  assert.ok(await pTrends.locator("#list .hrq-tl-couple .hrq-trend").count() >= 2, "list 300px draws trends sparklines");
  assertTimeline(await pTrends.locator("#list").evaluate(measureTimeline), "list 300px trends", {
    wide: false, minTrack: 170, maxLabel: 80, expectMeridian: false, expectTickCount: 2, minMeter: 18,
  });
  await keep(pTrends, pTrends.locator("#list"), "after-timeline-300-trends");
  await pTrends.close();

  for (const runDisplay of ["meters", "trends"]) {
    const pUneven = await open({ width: 300, flags: { unevenAsks: true }, display: { "display.list": { runDisplay } } });
    assertTimeline(await pUneven.locator("#list").evaluate(measureTimeline), `list 300px uneven asks ${runDisplay}`, {
      wide: false, minTrack: 170, maxLabel: 80, expectMeridian: false, expectTickCount: 2, minMeter: runDisplay === "trends" ? 18 : 12,
    });
    await pUneven.close();
  }

  const pFocus = await open({ width: 300, flags: { focusDemo: true, focusedProject: "project-QA", shownTask: "QA-12" } });
  const focusList = pFocus.locator("#list");
  await focusList.locator(".hrq-focus").waitFor();
  assert.ok(await focusList.locator(".hrq-edge").count() >= 2, "list 300px focus highlights QA-12 lanes");
  assert.ok(await focusList.locator(".hrq-other").count() >= 2, "list 300px focus dims non-QA lanes");
  assertTimeline(await focusList.evaluate(measureTimeline), "list 300px focus", {
    wide: false, minTrack: 170, maxLabel: 80, expectMeridian: false, expectTickCount: 2,
  });
  await keep(pFocus, focusList, "after-timeline-300-focus");
  await pFocus.close();

  // At 12:13 (and 12:17) the 15-minute window produces three 5-minute ticks whose third sits at 80–87% near "now".
  // Below 400 px inside, the third tick hides so no tick overlaps "now"; wide cards still draw all three with PM.
  for (const time of ["2025-01-01T12:13:00Z", "2025-01-01T12:17:00Z"]) {
    const pThree = await open({ width: 300, time });
    const threeList = pThree.locator("#list");
    assertTimeline(await threeList.evaluate(measureTimeline), `list 300px ${time}`, {
      wide: false, minTrack: 170, maxLabel: 80, expectMeridian: false, expectTickCount: 2,
    });
    if (time.includes("12:13")) await keep(pThree, threeList, "after-timeline-300-noon");
    await threeList.evaluate((el) => { el.style.width = "800px"; });
    await settleFrame(pThree);
    assertTimeline(await threeList.evaluate(measureTimeline), `list 800px ${time}`, {
      wide: true, minTrack: 540, maxLabel: 200, expectMeridian: true, expectTickCount: 3,
    });
    await pThree.close();
  }

  assert.deepEqual(errors, []);
  if (output) {
    await mkdir(output, { recursive: true });
    for (const [name, bytes] of pictures) await writeFile(join(output, name), bytes);
    console.log(`${pictures.size} pictures kept in ${output}`);
  }
  console.log("timeline journey passed");
} finally {
  await browser.close();
}
