/** Waits until no bar inside `frame` still eases to its length, so that what is measured next is where it ends. */
export const eased = (frame) => frame.evaluate(async (root) => {
  const easing = () => root.getAnimations({ subtree: true }).some((animation) => animation instanceof CSSTransition);
  while (easing()) await new Promise((next) => requestAnimationFrame(next));
});
