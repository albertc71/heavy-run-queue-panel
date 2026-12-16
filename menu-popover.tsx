import type { PanelAskVia, PanelProps } from "@infinitary/contracts";
import { focusWithRing, usePopoverPresence } from "@infinitary/ui";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";

/** The menu's place in the frame: under the header's buttons, its right edge near the panel's. */
export const MENU_TOP = 4;
export const MENU_RIGHT = 10;
export const MENU_EDGE = 8;

/** Closed from the keyboard, focus goes to the panel's first interactive item or foot button. */
export function focusPanel(root: HTMLElement | null) {
  const next = root?.querySelector<HTMLElement>(".hrq-run:enabled, [data-block-key], .hrq-more");
  if (next) focusWithRing(next);
}

export function Check() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

/** Shared open/close, outside-click, Escape, blur debounce and height-fit behavior for header menus. */
export function useHeaderMenu({ asks, askId, root, menu, onOpen }: {
  asks: PanelProps["asks"];
  askId: string;
  root: RefObject<HTMLDivElement | null>;
  menu: RefObject<HTMLDivElement | null>;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState(0);
  // The button is the app's, outside this frame, so focus has nowhere to go back to there.
  const noTrigger = useRef<HTMLElement>(null);
  const drawn = usePopoverPresence(open, menu, noTrigger);
  const openNow = useRef(open);
  openNow.current = open;
  const closedByBlurAt = useRef(0);
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;

  // A press on a header button is outside this frame, so it blurs the frame and closes
  // an open menu before the ask arrives. That click must not reopen the same menu.
  useEffect(
    () =>
      asks.subscribe((button: string, via: PanelAskVia) => {
        if (button !== askId) {
          setOpen(false);
          return;
        }
        if (via === "click" && (openNow.current || Date.now() - closedByBlurAt.current < 400)) {
          setOpen(false);
          return;
        }
        onOpenRef.current?.();
        setOpen(true);
        setAsked((n) => n + 1);
      }),
    [asks, askId],
  );

  // The floating menu doesn't size the frame. Keep room for it on a narrow rail.
  useLayoutEffect(() => {
    const box = menu.current;
    const element = root.current;
    if (!drawn || !box || !element) return;
    const fit = () => { element.style.minHeight = `${MENU_TOP + box.offsetHeight + MENU_EDGE}px`; };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => {
      observer.disconnect();
      element.style.minHeight = "";
    };
  }, [drawn, root, menu]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        // The menu owns this Escape, so nothing behind it closes as well.
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        focusPanel(root.current);
      }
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
  }, [open, root, menu]);

  return { open, setOpen, drawn, asked, openNow };
}
