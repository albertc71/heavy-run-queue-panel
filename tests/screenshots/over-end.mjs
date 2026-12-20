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
      blocks: [...el.querySelectorAll(".hrq-seg[data-block-key]")].map((seg) => ({
        left: seg.getBoundingClientRect().left,
        tabindex: seg.getAttribute("tabindex"),
        hidden: seg.getAttribute("aria-hidden"),
      })),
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
  // A block that starts at or past the outline is under the end: no keyboard stop, no screen-reader entry.
  for (const block of read.blocks) {
    const past = block.left >= read.outline.right - 0.5;
    assert.equal(block.hidden === "true", past, `${name} block at ${block.left} aria-hidden ${block.hidden}, outline ends ${read.outline.right}`);
    if (past) assert.equal(block.tabindex, "-1", `${name} covered block at ${block.left} stays in the tab order`);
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
