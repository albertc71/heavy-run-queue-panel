import type { PanelAskVia, PanelProps } from "@infinitary/contracts";
import { MenuPanel, focusWithRing, stepMenuFocus, usePopoverPresence } from "@infinitary/ui";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DEFAULT_PACE, PACE_ASK, PACE_DEFAULT, PACE_KEY, PACE_LABEL, PACE_MENU, PACES, paceMs } from "./words.ts";

/** The menu's place in the frame: under the header's buttons, its right edge near the panel's. */
const TOP = 4;
const RIGHT = 10;
const EDGE = 8;

/** Closed from the keyboard, focus goes to the panel's first row, or its foot's button. */
function focusPanel(root: HTMLElement | null) {
  const next = root?.querySelector<HTMLElement>(".hrq-run:enabled, .hrq-more");
  if (next) focusWithRing(next);
}

/**
 * How often the line is checked, opened from the header's clock button. The app draws that
 * button and presses it into the panel as an ask, so the menu is drawn here, at the top of
 * the panel's frame. A pick saves it.
 */
export function PaceMenu({ store, invoke, asks, root }: Pick<PanelProps, "store" | "invoke" | "asks"> & {
  root: RefObject<HTMLDivElement | null>;
}) {
  const [ms, setMs] = useState(DEFAULT_PACE);
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState(0);
  const [room, setRoom] = useState(0);
  const menu = useRef<HTMLDivElement>(null);
  // The button is the app's, outside this frame, so focus has nowhere to go back to there.
  const noTrigger = useRef<HTMLElement>(null);
  const drawn = usePopoverPresence(open, menu, noTrigger);
  const openNow = useRef(open);
  openNow.current = open;
  const closedByBlurAt = useRef(0);
  const pickedByKey = useRef(false);

  useEffect(() => {
    let live = true;
    const load = () => {
      void store.get(PACE_KEY).then((value) => {
        if (live) setMs(paceMs(value));
      });
    };
    load();
    const stop = store.subscribe((key) => key === PACE_KEY && load());
    return () => {
      live = false;
      stop();
    };
  }, [store]);

  // A press on the header button is a press outside this frame, so it blurs the frame and
  // closes an open menu before the ask arrives. That click must not open the menu again.
  useEffect(
    () =>
      asks.subscribe((button: string, via: PanelAskVia) => {
        if (button !== PACE_ASK) return;
        if (via === "click" && (openNow.current || Date.now() - closedByBlurAt.current < 400)) {
          setOpen(false);
          return;
        }
        setOpen(true);
        setAsked((n) => n + 1);
      }),
    [asks],
  );

  useLayoutEffect(() => {
    if (asked > 0) menu.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]')?.focus();
  }, [asked]);

  // The panel's frame is only as tall as what it draws, and the menu floats over it. While
  // the menu shows, the panel keeps the menu's whole height, so the frame grows to hold it
  // instead of cutting it off. A frame shorter than the menu caps its box, so the height is
  // read from its content.
  useLayoutEffect(() => {
    const box = menu.current;
    const next = drawn && box ? Math.ceil(TOP + box.scrollHeight + box.offsetHeight - box.clientHeight + EDGE) : 0;
    setRoom((held) => (held === next ? held : next));
  });
  useLayoutEffect(() => {
    const element = root.current;
    if (element) element.style.minHeight = room > 0 ? `${room}px` : "";
  }, [root, room]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        // The menu owns this Escape, so nothing behind it closes as well.
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        focusPanel(root.current);
        return;
      }
      if (event.key === "Enter" || event.key === " ") pickedByKey.current = true;
      stepMenuFocus(menu.current, event);
    };
    const onDown = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) setOpen(false);
    };
    const onBlur = () => {
      closedByBlurAt.current = Date.now();
      setOpen(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("blur", onBlur);
    };
  }, [open, root]);

  const choose = (next: number) => {
    setMs(next);
    void invoke("pace", next).catch(() => store.get(PACE_KEY).then((value) => setMs(paceMs(value))));
  };

  if (!drawn) return null;
  return (
    <MenuPanel
      ref={menu}
      label={PACE_MENU}
      items={PACES.map(([value, words]) => ({
        id: String(value),
        label: `${PACE_LABEL} ${words}`,
        chosen: value === ms,
        ...(value === DEFAULT_PACE ? { detail: PACE_DEFAULT } : {}),
        onSelect: () => choose(value),
      }))}
      style={{ top: TOP, right: RIGHT, transformOrigin: "top right" }}
      onPick={(item) => {
        const byKey = pickedByKey.current;
        pickedByKey.current = false;
        item.onSelect?.();
        setOpen(false);
        if (byKey) focusPanel(root.current);
      }}
    />
  );
}
