/**
 * The Waiting list a surface draws: the words beside its heading, and its runs from the top down, in reading order where
 * a row holds several, as in Tiles. A run is its task's key, or how long it waits when the board does not give its task.
 */
export const waitingList = (surface) => surface.evaluate((root) => ({
  words: [...root.querySelectorAll(".hrq-sec-head")].find((head) => head.textContent.startsWith("Waiting"))
    ?.querySelector(".hrq-sec-order")?.textContent.replace(/^· /, "") ?? "",
  keys: [...root.querySelectorAll("button[data-block-key]")]
    .map((row) => ({ label: row.getAttribute("aria-label") ?? "", box: row.getBoundingClientRect() }))
    .filter(({ label }) => label.includes(". Waiting for "))
    .sort((a, b) => a.box.top - b.box.top || a.box.left - b.box.left)
    .map(({ label }) => label.startsWith("Closed task.") ? label.match(/Waiting for ([^.]+)\./)[1] : label.split(".")[0]),
}));
