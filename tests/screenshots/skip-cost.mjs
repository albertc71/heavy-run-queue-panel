import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";

// HERQ-373 (Option B): Skip wait… keeps capacity checks separate from Move to front / Raise to #N,
// shows only the two unchecked override radios, tracks live paced computer readings in CostBox,
// keeps keyboard focus stable, and drafts the exact existing override text only on Write the message.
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

const pictures = process.argv[2];
if (pictures) await mkdir(pictures);
const OVER = "More than this computer has: it may slow down or run out of memory.";
const WARNING = "The computer may slow down or run out of memory.";
const browser = await chromium.launch();
try {
  const errors = [];
  for (const id of ["rail", "list"]) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 1200 }, deviceScaleFactor: pictures ? 2 : 1, locale: "en-US", timezoneId: "UTC", offline: true });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date("2025-01-01T17:15:00Z"));
    await page.setContent('<main id="root"></main>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(() => window.queueStore.set("view", { view: "room", where: "both" }));
    await page.locator("#rail").getByRole("button", { name: "Show details" }).click();
    await page.evaluate(() => window.queueStore.set("pace", { seconds: 0.02 }));
    const frame = page.locator(`#${id}`);
    const box = frame.locator(".hrq-cost");
    const text = async () => (await box.innerText()).replace(/\s+/g, " ").trim();
    const where = (what) => `${id}: ${what}`;
    const active = () => page.evaluate(() => document.activeElement.closest("label")?.textContent ?? document.activeElement.tagName);

    const readersBefore = await page.evaluate(() => window.resourceReaders());
    await frame.getByRole("region", { name: "Waiting requests" }).getByRole("button", { name: /^QA-12\./ }).first().click();
    const raiseButton = frame.getByRole("button", { name: "Move to front: QA-12" });
    assert.match(await raiseButton.getAttribute("class"), /\bprimary\b/, where("Move to front is primary when Skip wait is closed"));
    await frame.getByRole("button", { name: "Skip wait: QA-12" }).click();
    await frame.getByText("Skip capacity checks for QA-12?").waitFor();
    assert.deepEqual(
      await page.evaluate(() => ({ tag: document.activeElement.tagName, text: document.activeElement.textContent })),
      { tag: "LEGEND", text: "Skip capacity checks for QA-12? This covers all 2 of its waiting runs." },
      where("the heading takes focus when Skip wait opens"),
    );
    assert.match(await raiseButton.getAttribute("class"), /\bsecondary\b/, where("Move to front steps down to secondary while Skip wait is open"));
    assert.equal(await box.count(), 0, where("no box before a choice"));
    assert.equal(await frame.locator(".hrq-risk").count(), 0, where("no warning before a choice"));
    assert.equal(await frame.getByRole("radio").count(), 2, where("two override choices only, no urgent radio"));

    await frame.getByRole("radio", { name: /Skip the wait for this version only/ }).check();
    await box.waitFor();
    assert.equal(
      await text(),
      `Memory 19.2 / 16 GB 13.2 held or in use + 6 for QA-12 CPU 12.8 / 12 7.8 busy + 5 for QA-12 ${OVER}`,
      where("both totals passed"),
    );
    assert.match(await box.getAttribute("class"), /\bover\b/);
    assert.equal(await frame.locator(".hrq-cost .hrq-risk").count(), 1);
    assert.equal(await frame.getByText("Fits in what is free now.").count(), 0);

    await frame.getByRole("radio", { name: /Skip the wait until the task ends/ }).check();
    assert.equal(await text(), `Memory 19.2 / 16 GB 13.2 held or in use + 6 for QA-12 CPU 12.8 / 12 7.8 busy + 5 for QA-12 ${OVER}`, where("same covered runs"));

    // The box follows the computer while the choices stay open, and the keyboard focus stays where it was.
    await frame.getByRole("radio", { name: /Skip the wait for this version only/ }).focus();
    await page.keyboard.press("Space");
    await page.evaluate(() => window.setResources(3.2, 0.8));
    await frame.getByText("Fits in what is free now.").waitFor();
    assert.equal(
      await text(),
      "Memory 15.4 / 16 GB 9.4 held or in use + 6 for QA-12 CPU 7.4 / 12 2.4 busy + 5 for QA-12 Fits in what is free now.",
      where("room for both"),
    );
    assert.doesNotMatch(await box.getAttribute("class"), /\bover\b/);
    assert.equal(await frame.locator(".hrq-risk").count(), 0, where("no warning while it fits"));
    if (pictures) await frame.locator(".hrq-ask").screenshot({ path: join(pictures, `${id}-fits.png`) });
    assert.match(await active(), /Skip the wait for this version only/, where("a reading does not move the focus"));

    await page.evaluate(() => window.setResources(11.4, 0.35));
    await frame.getByText(OVER).waitFor();

    // Without a reading of what is in use, nothing says the runs fit; the asks alone can still pass the size.
    await page.evaluate(() => window.setResources(null, 0.35));
    await frame.getByText(/In use unavailable/).waitFor();
    assert.equal(
      await text(),
      `Memory 6+ / 16 GB In use unavailable + 6 for QA-12 CPU 12.8 / 12 7.8 busy + 5 for QA-12 ${OVER}`,
      where("memory in use is missing, CPU passes"),
    );
    await page.evaluate(() => window.setResources(null, 0.9));
    await frame.getByText(WARNING).waitFor();
    assert.equal(
      await text(),
      `Memory 6+ / 16 GB In use unavailable + 6 for QA-12 CPU 6.2 / 12 1.2 busy + 5 for QA-12 ${WARNING}`,
      where("unread memory in use is neither over nor fits"),
    );
    assert.equal(await frame.getByText("Fits in what is free now.").count(), 0, where("unread use never fits"));
    assert.equal(await frame.locator(".hrq-cost .hrq-risk").innerText(), WARNING, where("the warning keeps its warning colour"));
    if (pictures) await frame.locator(".hrq-ask").screenshot({ path: join(pictures, `${id}-unread.png`) });
    await page.evaluate(() => window.setResources(11.4, 0.35, "stale"));
    await frame.locator(".hrq-ask > .hrq-risk").waitFor();
    assert.equal(await box.count(), 0, where("no size, no box"));
    assert.equal(await frame.locator(".hrq-ask > .hrq-risk").innerText(), WARNING);
    await page.evaluate(() => window.setResources(11.4, 0.35));
    await box.waitFor();
    if (pictures) await frame.locator(".hrq-ask").screenshot({ path: join(pictures, `${id}-over.png`) });

    // The drafted message is unchanged, and Room map reuses the surface's paced computer reading without adding another.
    await frame.getByRole("button", { name: "Write the message" }).click();
    assert.deepEqual(await page.evaluate(() => window.drafted), [
      "If QA-12 is still waiting with no exception, let all its heavy runs skip the queue for this version only. " +
      "I accept that my computer may slow down or run out of memory. ",
    ], where("the version draft"));
    assert.equal(await page.evaluate(() => window.resourceReaders()), readersBefore, where("no extra reading left open"));

    await frame.getByRole("button", { name: "Skip wait: QA-12" }).click();
    await frame.getByRole("radio", { name: /Skip the wait until the task ends/ }).check();
    await box.waitFor();
    await frame.getByRole("button", { name: "Write the message" }).click();
    assert.deepEqual((await page.evaluate(() => window.drafted)).slice(1), [
      "If QA-12 is still waiting with no exception, let all its heavy runs skip the queue until the task ends. " +
      "I accept that my computer may slow down or run out of memory. ",
    ], where("the until-the-task-ends draft"));

    await frame.getByRole("button", { name: "Skip wait: QA-12" }).click();
    await frame.getByRole("radio", { name: /Skip the wait for this version only/ }).check();
    await box.waitFor();
    assert.equal(await page.evaluate(() => window.resourceReaders()), readersBefore, where("Room map reuses the surface's computer reading"));
    await frame.getByRole("button", { name: "Cancel" }).click();
    await box.waitFor({ state: "detached" });
    assert.equal(await page.getByRole("radio").count(), 0, where("Cancel closes the choices"));
    assert.equal((await page.evaluate(() => window.drafted)).length, 2, where("Cancel drafts nothing"));
    assert.equal(await page.evaluate(() => window.resourceReaders()), readersBefore, where("Cancel keeps the same readers"));

    await frame.getByRole("button", { name: "Skip wait: QA-12" }).click();
    await frame.getByText("Skip capacity checks for QA-12?").waitFor();
    await frame.getByRole("button", { name: "Hide skip: QA-12" }).click();
    await frame.locator(".hrq-ask").waitFor({ state: "detached" });
    assert.equal((await page.evaluate(() => window.drafted)).length, 2, where("Hide skip drafts nothing"));

    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
