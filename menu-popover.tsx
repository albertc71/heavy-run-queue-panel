import type { PanelAskVia, PanelProps } from "@infinitary/contracts";
import { focusWithRing, usePopoverPresence } from "@infinitary/ui";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** The menu's place in the frame: under the header's buttons, its right edge near the panel's. */
export const MENU_TOP = 4;
export const MENU_RIGHT = 10;
export const MENU_EDGE = 8;

export type HeaderMenuId = "pace" | "view";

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

/** Single owner for header asks and panel minHeight across both header menus. */
export function useHeaderMenus(asks: PanelProps["asks"], root: RefObject<HTMLDivElement | null>) {
  const [active, setActive] = useState<HeaderMenuId | null>(null);
  const [asked, setAsked] = useState<{ id: HeaderMenuId | null; seq: number }>({ id: null, seq: 0 });
  const activeRef = useRef<HeaderMenuId | null>(active);
  activeRef.current = active;
  const closedByBlur = useRef<{ id: HeaderMenuId | null; at: number }>({ id: null, at: 0 });
  const boxes = useRef<Partial<Record<HeaderMenuId, HTMLElement | null>>>({});
  const heights = useRef<Record<HeaderMenuId, number>>({ pace: 0, view: 0 });

  const applyHeight = useCallback(() => {
    const element = root.current;
    if (!element) return;
    const needed = Math.max(heights.current.pace, heights.current.view);
    element.style.minHeight = needed > 0 ? `${MENU_TOP + needed + MENU_EDGE}px` : "";
  }, [root]);

  const registerHeight = useCallback((id: HeaderMenuId, node: HTMLElement | null) => {
    boxes.current[id] = node;
    if (!node) {
      heights.current[id] = 0;
      applyHeight();
    }
  }, [applyHeight]);

  const registerPace = useCallback((node: HTMLElement | null) => registerHeight("pace", node), [registerHeight]);
  const registerView = useCallback((node: HTMLElement | null) => registerHeight("view", node), [registerHeight]);

  useEffect(() => {
    const observer = new ResizeObserver(() => {
      heights.current.pace = boxes.current.pace?.offsetHeight ?? 0;
      heights.current.view = boxes.current.view?.offsetHeight ?? 0;
      applyHeight();
    });
    for (const id of ["pace", "view"] as const) {
      const node = boxes.current[id];
      if (node) {
        heights.current[id] = node.offsetHeight;
        observer.observe(node);
      }
    }
    applyHeight();
    return () => observer.disconnect();
  }, [active, applyHeight]);

  // One asks listener ensures an early buffered press for either menu is never dropped by the other.
  useEffect(
    () =>
      asks.subscribe((button: string, via: PanelAskVia) => {
        if (button !== "pace" && button !== "view") return;
        const blurredSame = closedByBlur.current.id === button && Date.now() - closedByBlur.current.at < 400;
        if (via === "click" && (activeRef.current === button || blurredSame)) {
          setActive(null);
          return;
        }
        closedByBlur.current = { id: null, at: 0 };
        setActive(button);
        setAsked((prev) => ({ id: button, seq: prev.seq + 1 }));
      }),
    [asks],
  );

  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // The menu owns this Escape, so nothing behind it closes as well.
      event.preventDefault();
      event.stopPropagation();
      setActive(null);
      focusPanel(root.current);
    };
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (boxes.current[active]?.contains(target)) return;
      setActive(null);
    };
    const onBlur = () => {
      closedByBlur.current = { id: activeRef.current, at: Date.now() };
      setActive(null);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("blur", onBlur);
    };
  }, [active, root]);

  useEffect(() => () => {
    if (root.current) root.current.style.minHeight = "";
  }, [root]);

  return {
    active,
    asked,
    menuOpen: active !== null,
    close: () => setActive(null),
    register: { pace: registerPace, view: registerView },
  };
}

export function useMenuPresence(open: boolean, menu: RefObject<HTMLDivElement | null>) {
  // The button is the app's, outside this frame, so focus has nowhere to go back to there.
  const noTrigger = useRef<HTMLElement>(null);
  return usePopoverPresence(open, menu, noTrigger);
}
