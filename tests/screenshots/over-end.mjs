import assert from "node:assert/strict";

// What a bar that passes this computer draws (HERQ-193): its outline ends at the computer's size, `capacity` of the bar's
// drawn `scale`, and an orange end hangs outside it. The outline is a 2 px edge drawn over the run blocks, a 2 px empty gap
// follows it (the end's own button, so a click there opens the end and no block), and the striped end starts 2 px later and
// is at least 6 px wide up to the bar's edge. Everything is worked out from the bar's own box and read back from what the
// browser painted: the outline's pseudo-element, and which element sits at points across the edge.
export async function checkOverEnd(bar, name, { capacity, scale }) {
  assert.equal(await bar.locator(".hrq-over").count(), 1, `${name} draws one over end`);
  const read = await bar.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const border = parseFloat(style.borderLeftWidth);
    const pad = parseFloat(style.paddingLeft);
    const outline = getComputedStyle(el, "::after");
    const button = el.querySelector(".hrq-over").getBoundingClientRect();
    const fill = el.querySelector(".hrq-over-fill").getBoundingClientRect();
    const at = (x) => {
      const hit = document.elementFromPoint(x, box.top + box.height / 2);
      return !hit ? "nothing" : hit.closest(".hrq-over") ? "over" : hit.closest(".hrq-seg, .hrq-room") ? "block" : "bar";
    };
    const outlineLeft = box.left + border - 1;
    const outlineRight = outlineLeft + parseFloat(outline.width);
    return {
      padLeft: box.left + border,
      padWidth: box.width - 2 * border,
      pad,
      button: { left: button.left, right: button.right },
      fill: { left: fill.left, width: fill.width },
      outline: { content: outline.content, right: outlineRight, edge: outline.borderRightWidth, line: outline.borderTopWidth },
      hits: { inside: at(outlineRight - 8), gap: at(outlineRight + 1), end: at(fill.left + fill.width / 2) },
      blocks: [...el.querySelectorAll(".hrq-seg[data-block-key]")].map((seg) => {
        const rect = seg.getBoundingClientRect();
        const seen = Math.min(rect.right, button.left) - rect.left;
        const hit = seen > 0 ? document.elementFromPoint(rect.left + seen / 2, box.top + box.height / 2) : null;
        return {
          key: seg.dataset.blockKey,
          left: rect.left,
          right: rect.right,
          reach: hit?.closest(".hrq-seg[data-block-key]")?.dataset.blockKey ?? null,
          tabindex: seg.getAttribute("tabindex"),
          hidden: seg.getAttribute("aria-hidden"),
        };
      }),
    };
  });
  // Where the bar's scale puts the computer's size, in the plot between the bar's 2 px padding.
  const capX = read.padLeft + read.pad + (read.padWidth - 2 * read.pad) * (capacity / scale);
  const edge = read.padLeft + read.padWidth + 1;
  const shifted = edge - (capX + 4) < 6;
  assert.ok(read.fill.width >= 6 - 0.5, `${name} over end is ${read.fill.width}px, under 6`);
  assert.ok(Math.abs(read.fill.left + read.fill.width - edge) < 0.6, `${name} over end reaches the bar's edge`);
  assert.equal(read.outline.content, '""', `${name} outline is drawn`);
  assert.equal(read.outline.edge, "2px", `${name} outline ends with a 2 px edge`);
  assert.equal(read.outline.line, "1px", `${name} outline has its 1 px line`);
  assert.ok(Math.abs(read.button.left - read.outline.right) < 0.6, `${name} the end's button starts where the outline ends`);
  assert.ok(Math.abs(read.fill.left - read.outline.right - 2) < 0.6, `${name} 2 px of empty gap between the outline and the end`);
  if (!shifted) {
    assert.ok(Math.abs(read.outline.right - (capX + 2)) < 0.6, `${name} outline ends ${read.outline.right - capX}px from the computer's place, not 2`);
    assert.ok(Math.abs(read.fill.width - (edge - (capX + 4))) < 0.6, `${name} over end is ${read.fill.width}px, drawn to scale ${edge - (capX + 4)}px`);
  }
  assert.deepEqual(read.hits, { inside: "block", gap: "over", end: "over" }, `${name} what sits inside the outline, in the gap and on the end`);
  // A block with under 2 px of itself before the end is under it: no keyboard stop, no screen-reader entry, and the end's
  // pinned details list it. Any other block keeps both, and a point on its visible part reaches it.
  for (const block of read.blocks) {
    const seen = Math.min(block.right, read.button.left) - block.left;
    if (Math.abs(seen - 2) < 0.5) continue;
    assert.equal(block.hidden === "true", seen < 2, `${name} block ${block.key} shows ${seen}px before the end, aria-hidden ${block.hidden}`);
    if (seen < 2) assert.equal(block.tabindex, "-1", `${name} covered block ${block.key} stays in the tab order`);
    else assert.equal(block.reach, block.key, `${name} block ${block.key} shows ${seen}px but a click there reaches ${block.reach}`);
  }
  return read;
}

/** How many lines a key line's words fill, read from the text's own boxes. */
export async function renderedLines(locator) {
  return locator.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el.lastChild);
    return new Set([...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0).map((rect) => Math.round(rect.top))).size;
  });
}

/**
 * Each run block is drawn to the bar's fixed scale: `sizes` (in the units of `scale`) are the runs' blocks in order, and the
 * plot holds the whole scale, so a block is its size over the scale of the room left once the 2 px gaps are out. Checked
* against every block wide enough to hold its own label, so shrinking all of them together fails, which a share of the blocks' own sum would not.
 */
export async function checkBlockScale(bar, name, { sizes, scale }) {
  const read = await bar.evaluate((el) => {
    const style = getComputedStyle(el);
    const parts = [...el.children].filter((child) => !child.classList.contains("hrq-over"));
    const room = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - parseFloat(style.columnGap) * (parts.length - 1);
    return { room, widths: [...el.querySelectorAll(":scope > .hrq-seg.run")].map((seg) => seg.getBoundingClientRect().width) };
  });
  sizes.forEach((size, index) => {
    const expected = (read.room * size) / scale;
    if (expected < 40) return;
    assert.ok(Math.abs(read.widths[index] - expected) <= 1 + expected * 0.02, `${name} block ${index} is ${read.widths[index]}px, drawn to scale it is ${expected}px of ${read.room}px`);
  });
}
