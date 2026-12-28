import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { shortRows } from "./line.ts";

/*
 * The rail's short waiting list. The panel fills its rail (manifest.json), so the frame's height is the room there is,
 * and the rows past its foot are cut. Rows stay mounted and are cut on the element itself, which is measured and drawn
 * in one go before anything is painted.
 */

/** Less than any waiting row is high, so a panel's height divided by this is more rows than can reach its foot. */
const MIN_ROW_PX = 16;
const ROWS = ":not(.hrq-wait-head, .hrq-wait-total)";

/** The bottom of the panel's content, in the document's own pixels. Menus and details boxes lie over it and do not count. */
function foot(panel: HTMLElement): number {
  for (let child = panel.lastElementChild; child; child = child.previousElementSibling) {
    const { position } = getComputedStyle(child);
    if (position !== "fixed" && position !== "absolute" && child.getClientRects().length) {
      return child.getBoundingClientRect().bottom + window.scrollY;
    }
  }
  return 0;
}

/** Cuts the rows of `list` that do not fit the panel; answers how many it cut, or, opened, whether closing would cut any. */
function cutRows(panel: HTMLElement, list: HTMLElement, link: HTMLElement, open: number, expanded: boolean): number {
  const rows = [...list.children].filter((row): row is HTMLElement => row.matches(ROWS));
  // A subpixel over is not a scroll.
  const room = window.innerHeight + 0.5;
  const bottom = (row: HTMLElement) => row.getBoundingClientRect().bottom + window.scrollY;
  const draw = (shown: (index: number) => boolean) => rows.forEach((row, index) => row.toggleAttribute("data-cut", !shown(index)));
  for (const row of rows) row.removeAttribute("data-moved");
  if (expanded) {
    draw(() => true);
    link.setAttribute("data-cut", "");
    const hidden = foot(panel) > room ? 1 : 0;
    link.toggleAttribute("data-cut", !hidden);
    return hidden;
  }
  let drawn = Math.ceil(room / MIN_ROW_PX);
  let all = false;
  let front = 0;
  for (;;) {
    draw((index) => index < drawn);
    link.setAttribute("data-cut", "");
    all = rows.length <= drawn && foot(panel) <= room;
    if (all) break;
    link.removeAttribute("data-cut");
    const top = rows.slice(0, drawn);
    const below = top.length ? foot(panel) - bottom(top[top.length - 1]) : 0;
    front = top.filter((row) => bottom(row) + below <= room).length;
    // Tiles lie several to a line, so a tall panel can hold more of them than were drawn.
    if (front < top.length || drawn >= rows.length) break;
    drawn *= 2;
  }
  const shown = new Set(shortRows(rows.length, open, all, front, (candidate) => {
    const set = new Set(candidate);
    draw((index) => set.has(index));
    // The row out of its place says which place it has, which can make it taller.
    rows[open].setAttribute("data-moved", "");
    return foot(panel) <= room;
  }));
  draw((index) => shown.has(index));
  rows[open]?.toggleAttribute("data-moved", open >= shown.size);
  link.toggleAttribute("data-cut", shown.size === rows.length);
  return rows.length - shown.size;
}

/**
 * Keeps `list` to the rows that fit while the list is not expanded. `link` opens and closes it and follows it in the
 * panel. Both are measured again after every drawing, and whenever the rail gives the panel another height.
 */
export function useShortList({ area, list, link, active, expanded, onExpand, open, focusRow }: {
  /** The view holding the list, inside the panel. */
  area: RefObject<HTMLElement | null>;
  list: RefObject<HTMLDivElement | null>;
  link: RefObject<HTMLButtonElement | null>;
  /** False on a surface that shows the whole list. */
  active: boolean;
  expanded: boolean;
  onExpand: (expanded: boolean) => void;
  /** The row of the task on screen, or -1. */
  open: number;
  /** Gives a row focus without opening its details over the rows just shown. */
  focusRow: RefObject<(row: HTMLElement) => void>;
}) {
  const [hidden, setHidden] = useState(0);
  const [moved, setMoved] = useState(false);
  const then = useRef<{ row: HTMLElement | null } | "link" | null>(null);
  /** What the rows were last cut for. */
  const last = useRef<{ drawn: Element[]; open: number; expanded: boolean; room: number; foot: number } | null>(null);

  const measure = () => {
    // Not a ref of the panel's own: that one is attached only after its children's first effects.
    const root = area.current?.closest<HTMLElement>(".hrq");
    const rows = list.current;
    const more = link.current;
    if (!active || !root || !rows || !more) {
      last.current = null;
      setMoved(false);
      return setHidden(0);
    }
    // A collapsed panel lays nothing out; it is measured again once it is drawn.
    if (!root.getClientRects().length) return;
    const drawn = [...rows.children, more];
    const room = window.innerHeight;
    const before = last.current;
    // Cutting again for a drawing that changed nothing would repaint the panel on every reading.
    if (!then.current && before && before.open === open && before.expanded === expanded && before.room === room
      && before.drawn.length === drawn.length && drawn.every((element, index) => element === before.drawn[index])
      && before.foot === foot(root)) return;
    const scrolled = window.scrollY;
    const cut = cutRows(root, rows, more, open, expanded);
    // Rows left out for a moment while measuring shorten the document, which would otherwise move the scroll.
    if (window.scrollY !== scrolled) window.scrollTo(window.scrollX, scrolled);
    last.current = { drawn, open, expanded, room, foot: foot(root) };
    setHidden(cut);
    setMoved(!!rows.querySelector(":scope > [data-moved]"));
    const wanted = then.current;
    then.current = null;
    if (wanted === "link") more.focus();
    else if (wanted?.row) focusRow.current(wanted.row);
    else if (rows.contains(document.activeElement) && document.activeElement?.closest("[data-cut]")) more.focus();
  };
  const latest = useRef(measure);
  latest.current = measure;
  const watch = useRef<{ observer: ResizeObserver; seen: WeakSet<Element> } | null>(null);
  useLayoutEffect(() => {
    const again = () => latest.current();
    // Fonts, and parts of the panel that load late, move the rows without a drawing of this view.
    watch.current = { observer: new ResizeObserver(again), seen: new WeakSet() };
    window.addEventListener("resize", again);
    return () => {
      watch.current?.observer.disconnect();
      watch.current = null;
      window.removeEventListener("resize", again);
    };
  }, []);
  useLayoutEffect(() => {
    latest.current();
    const { observer, seen } = watch.current!;
    // Observing an element again reports it again, so each is taken once.
    for (const part of area.current?.closest(".hrq")?.children ?? []) {
      if (seen.has(part)) continue;
      seen.add(part);
      observer.observe(part);
    }
  });

  return {
    hidden,
    /** Whether the open task's row is drawn out of its place. */
    moved,
    expand: () => {
      const first = list.current?.querySelector<HTMLElement>(":scope > [data-cut]");
      then.current = { row: first?.matches("[data-block-key]") ? first : first?.querySelector<HTMLElement>("[data-block-key]") ?? null };
      onExpand(true);
    },
    collapse: () => {
      then.current = "link";
      onExpand(false);
    },
  };
}
