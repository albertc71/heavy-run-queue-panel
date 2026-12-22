import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { extname } from "node:path";
import test from "node:test";

// Infinitary's panel compiler writes each script to its path with the extension swapped for .mjs, and a stylesheet
// to its full name plus .mjs, so two scripts that differ only by extension overwrite each other's output.
const SCRIPT_EXTENSIONS = [".tsx", ".ts", ".jsx", ".js", ".mjs"];
const NOT_INSTALLED = new Set(["docs", "helper", "tests", ".git"]);

function installedFiles(dir = new URL("../", import.meta.url), prefix = "") {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      return NOT_INSTALLED.has(entry.name) ? [] : installedFiles(new URL(`${entry.name}/`, dir), `${prefix}${entry.name}/`);
    }
    return entry.isFile() ? [`${prefix}${entry.name}`] : [];
  });
}

// Bug: folded.ts and folded.tsx both compiled to folded.mjs, so a panel installed from these files failed to import
// with "./folded.mjs does not provide an export named 'foldedSummary'".
test("no two installed panel files compile to the same module", () => {
  const byOutput = new Map();
  for (const path of installedFiles()) {
    const ext = extname(path);
    if (!SCRIPT_EXTENSIONS.includes(ext)) continue;
    const output = `${path.slice(0, -ext.length)}.mjs`;
    byOutput.set(output, [...(byOutput.get(output) ?? []), path].sort());
  }
  assert.ok(byOutput.has("panel.mjs") && byOutput.has("cards/line.mjs"), "the walk reached the panel and its cards");
  assert.deepEqual([...byOutput.values()].filter((paths) => paths.length > 1), []);
});
