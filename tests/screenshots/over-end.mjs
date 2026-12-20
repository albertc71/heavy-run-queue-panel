import assert from "node:assert/strict";

// What a bar that passes this computer draws (HERQ-193): its outline ends at the computer's size, `capacity` of the
// bar's drawn `scale`, and the orange end hangs outside it, at least 6 px wide, up to the bar's edge. It starts 4 px
// after the point where the bar's scale puts the computer's size. Positions are worked out from the bar's own box.
export async function checkOverEnd(bar, name, { capacity, scale }) {
  const ends = bar.locator(".hrq-over");
  assert.equal(await ends.count(), 1, `${name} draws one over end`);
  const { padding, end, pad } = await bar.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const border = parseFloat(style.borderLeftWidth);
    const over = el.querySelector(".hrq-over").getBoundingClientRect();
    return {
      padding: { left: box.left + border, width: box.width - 2 * border },
      end: { left: over.left, right: over.right, width: over.width },
      pad: parseFloat(style.paddingLeft),
    };
  });
  const outlineEnd = padding.left + pad + (padding.width - 2 * pad) * (capacity / scale);
  const gap = end.left - outlineEnd;
  const expectedWidth = padding.left + padding.width + 1 - (outlineEnd + 4);
  assert.ok(end.width >= 6 - 0.5, `${name} over end is ${end.width}px, under 6`);
  // The end is pushed right only when the true outline end would leave it under 6 px.
  if (expectedWidth >= 6) {
    assert.ok(Math.abs(gap - 4) < 0.6, `${name} over end starts ${gap}px after the outline's end, not 4`);
    assert.ok(Math.abs(end.width - expectedWidth) < 0.6, `${name} over end is ${end.width}px, drawn to scale ${expectedWidth}px`);
  }
  assert.ok(Math.abs(end.right - (padding.left + padding.width + 1)) < 0.6, `${name} over end reaches the bar's edge`);
}
