import assert from "node:assert/strict";
import { build } from "esbuild-wasm";
import { chromium } from "playwright";
import { DEFAULT_SURFACE_DISPLAY } from "../../words.ts";

// The optional memory breakdown reads owners only while it is open.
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
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 1200 }, locale: "en-US", timezoneId: "UTC", offline: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.install({ time: new Date("2025-01-01T17:15:00Z") });
  await page.setContent('<main id="root"></main>');
  await page.evaluate(() => {
    const GB = 2 ** 30;
    window.memoryOwnersFleet = true;
    window.memoryOwnersFixture = {
      crew: { "10a12b34": Math.round(5.1 * GB), "30c45d67": Math.round(2.9 * GB) },
      infinitary: Math.round(0.5 * GB), apps: GB,
    };
    window.goodMemoryOwners = window.memoryOwnersFixture;
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const rail = page.locator("#rail");
  await rail.getByRole("meter", { name: "RAM total" }).waitFor();
  assert.equal(await rail.getByRole("button", { name: "Memory owners" }).count(), 0);
  const rowBounds = () => rail.locator(".hrq-total-row").nth(1).evaluate((row) => { const { x, y, width, height } = row.getBoundingClientRect(); const frame = row.closest("#rail").getBoundingClientRect(); return { x: x - frame.x, y: y - frame.y, width, height }; });
  const before = await rowBounds();
  assert.equal(await page.evaluate(() => window.invoked.filter((item) => item === "memoryOwners").length), 0);
  await rail.getByRole("button", { name: "Choose how runs are shown" }).click();
  await rail.getByRole("tab", { name: "Rail", exact: true }).click();
  const option = rail.getByRole("checkbox", { name: /Memory owners/ });
  assert.equal(await option.isChecked(), false);
  await option.check();
  assert.equal(await page.evaluate(async () => (await window.queueStore.get("display.rail")).showMemoryOwners), true);
  assert.equal(await page.evaluate(() => window.invoked.filter((item) => item === "memoryOwners").length), 0);
  await page.keyboard.press("Escape");
  const previousMeter = await rail.getByRole("meter", { name: "RAM total" }).elementHandle();
  await page.evaluate(() => window.remountRail());
  await previousMeter.waitForElementState("hidden");
  await rail.getByRole("button", { name: "Memory owners", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.invoked.filter((item) => item === "memoryOwners").length), 0);
  const after = await rowBounds();
  for (const field of ["x", "y", "width", "height"]) assert.ok(Math.abs(before[field] - after[field]) < 0.5, `The resting RAM row moved in ${field}`);
  const toggle = rail.getByRole("button", { name: "Memory owners", exact: true });
  assert.ok((await toggle.boundingBox()).height >= 24);
  assert.equal(await rail.getByRole("meter", { name: "RAM total" }).count(), 1);
  await toggle.focus();
  await page.keyboard.press("Enter");
  await rail.getByRole("region", { name: "Memory owners" }).waitFor({ timeout: 3000 });
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  assert.equal(await rail.locator(".hrq-owner-strip > span").count(), 6);
  assert.match(await rail.getByRole("region", { name: "Memory owners" }).innerText(), /Heavy runs · 2 running/);
  assert.match(await rail.getByRole("region", { name: "Memory owners" }).innerText(), /Heavy runs[\s\S]*Crew sessions[\s\S]*Infinitary[\s\S]*Your apps and desktop[\s\S]*System[\s\S]*Free/);
  assert.deepEqual(await rail.getByRole("region", { name: "Memory owners" }).locator("dd").allInnerTexts(), ["7.2 GB", "0.8 GB", "0.5 GB", "0.3 GB", "0.5 GB", "1.0 GB", "1.9 GB", "4.6 GB"]);
  assert.equal(await page.evaluate(() => window.invoked.filter((item) => item === "memoryOwners").length), 1);
  await page.clock.fastForward(5000);
  assert.equal(await page.evaluate(() => window.invoked.filter((item) => item === "memoryOwners").length), 2);
  await rail.getByRole("button", { name: "Ask what can be freed" }).click();
  assert.deepEqual(await page.evaluate(() => window.drafted), ["Please do your read-only memory cleanup look on this computer and tell me what could be freed."]);
  await toggle.focus();
  await page.keyboard.press("Space");
  assert.equal(await rail.getByRole("region", { name: "Memory owners" }).count(), 0);
  const afterClose = await page.evaluate(() => window.invoked.filter((item) => item === "memoryOwners").length);
  await page.clock.fastForward(10_000);
  assert.equal(await page.evaluate(() => window.invoked.filter((item) => item === "memoryOwners").length), afterClose);
  await page.evaluate(() => window.setUsage(Date.now(), {}));
  await page.clock.fastForward(5000);
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  await rail.getByRole("region", { name: "Memory owners" }).waitFor({ timeout: 3000 });
  const beforeDisable = await page.evaluate(() => window.invoked.filter((item) => item === "memoryOwners").length);
  await rail.getByRole("button", { name: "Choose how runs are shown" }).click();
  await rail.getByRole("tab", { name: "Rail", exact: true }).click();
  await option.uncheck();
  assert.equal(await page.evaluate(async () => (await window.queueStore.get("display.rail")).showMemoryOwners), false);
  assert.equal(await rail.getByRole("region", { name: "Memory owners" }).count(), 0);
  assert.equal(await page.evaluate(() => window.invoked.filter((item) => item === "memoryOwnersClose").length), 2);
  await page.clock.fastForward(10_000);
  assert.equal(await page.evaluate(() => window.invoked.filter((item) => item === "memoryOwners").length), beforeDisable);

  await page.evaluate(() => { window.memoryOwnersFixture = { unavailable: "The memory breakdown works only on Linux." }; });
  await option.check();
  await page.keyboard.press("Escape");
  await toggle.click();
  await rail.getByText("The memory breakdown works only on Linux.").waitFor();
  assert.equal(await rail.getByRole("button", { name: "Ask what can be freed" }).count(), 0);
  await toggle.click();
  await rail.getByRole("button", { name: "Choose how runs are shown" }).click();
  await rail.getByRole("tab", { name: "Rail", exact: true }).click();
  await rail.getByRole("group", { name: "Rail total scope" }).getByRole("button", { name: "Running only" }).click();
  await page.keyboard.press("Escape");
  await toggle.click();
  await rail.getByText("To see memory owners, set CPU and RAM bars to This computer.").waitFor();
  await toggle.click();
  await rail.getByRole("button", { name: "Choose how runs are shown" }).click();
  await rail.getByRole("tab", { name: "Rail", exact: true }).click();
  await rail.getByRole("group", { name: "Rail total scope" }).getByRole("button", { name: "This computer" }).click();
  await page.keyboard.press("Escape");
  const beforePaired = await page.evaluate(() => window.invoked.filter((item) => item === "memoryOwners").length);
  await rail.locator(".hrq-comp-trig").click();
  await rail.locator('.hrq-comp-opt[data-computer-id="paired"]').click();
  await rail.getByRole("button", { name: "Memory owners" }).click();
  assert.equal(await rail.getByText(/Choose .* to see memory owners\./).count(), 1);
  assert.equal(await page.evaluate(() => window.invoked.filter((item) => item === "memoryOwners").length), beforePaired);

  await page.evaluate(() => { window.memoryOwnersFixture = window.goodMemoryOwners; window.setUsage(Date.now(), {}); });
  await page.getByRole("button", { name: "Show details" }).click();
  const list = page.locator("#list");
  const beforeList = await page.evaluate(() => window.invoked.filter((item) => item === "memoryOwners").length);
  await list.getByRole("button", { name: "Customize", exact: true }).click();
  const listOption = list.getByRole("checkbox", { name: /Memory owners/ });
  assert.equal(await listOption.isChecked(), false);
  await listOption.check();
  await list.getByRole("button", { name: "Done customizing" }).click();
  assert.equal(await page.evaluate(() => window.invoked.filter((item) => item === "memoryOwners").length), beforeList);
  await page.clock.fastForward(5000);
  assert.equal(await page.evaluate(() => window.invoked.filter((item) => item === "memoryOwners").length), beforeList);
  await list.getByRole("button", { name: "Memory owners" }).click();
  await list.getByRole("region", { name: "Memory owners" }).waitFor();
  assert.equal(await page.evaluate(() => window.invoked.filter((item) => item === "memoryOwners").length), beforeList + 1);
  await page.clock.fastForward(5000);
  assert.equal(await page.evaluate(() => window.invoked.filter((item) => item === "memoryOwners").length), beforeList + 2);
  await list.getByRole("button", { name: "Memory owners" }).click();
  await page.clock.fastForward(10_000);
  assert.equal(await page.evaluate(() => window.invoked.filter((item) => item === "memoryOwners").length), beforeList + 2);
  await list.getByRole("button", { name: "Customize", exact: true }).click();
  await listOption.uncheck();
  assert.equal(await page.evaluate(async () => (await window.queueStore.get("display.rail")).showMemoryOwners), true);
  assert.ok((await page.evaluate(() => window.storeWrites)).every(([, key]) => ["display.rail", "display.list"].includes(key)), "Owner readings must not be saved");
  const savedValues = await page.evaluate(() => window.ownerWriteValues);
  const settingFields = Object.keys(DEFAULT_SURFACE_DISPLAY);
  assert.ok(savedValues.every((value) => Object.keys(value).every((key) => settingFields.includes(key)) && Object.values(value).every((item) => typeof item === "string" || typeof item === "boolean")), "Saved values must contain settings, not readings");
  assert.deepEqual(errors, []);
  console.log("Memory owners: opt-in, full-list settings, read gate, draft and fallbacks passed");
} finally {
  await browser.close();
}
