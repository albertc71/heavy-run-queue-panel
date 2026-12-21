import type { PanelAskVia, PanelProps } from "@infinitary/contracts";
import { focusWithRing, usePopoverPresence } from "@infinitary/ui";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { PACE_ASK, VIEW_ASK } from "./words.ts";

/** The menu's place in the frame: under the header's buttons, its right edge near the panel's. */
export const MENU_TOP = 4;
export const MENU_RIGHT = 10;
export const MENU_EDGE = 8;

export type HeaderMenuId = typeof PACE_ASK | typeof VIEW_ASK;
type OverlayId = HeaderMenuId | "picker";

function overlayNeededHeight(root: HTMLElement, node: HTMLElement | null, fixedTop: boolean): number {
  if (!node) return 0;
  if (fixedTop) return MENU_TOP + node.offsetHeight + MENU_EDGE;
  const rootRect = root.getBoundingClientRect();
  const nodeRect = node.getBoundingClientRect();
  return Math.max(0, Math.ceil(nodeRect.bottom - rootRect.top) + MENU_EDGE);
}

/** Reserves `minHeight` on a surface root while an in-frame anchored overlay (such as the full-list picker dropdown) is open. */
export function useOverlayHeight(root: RefObject<HTMLDivElement | null>, open: boolean) {
  const boxRef = useRef<HTMLElement | null>(null);
  const apply = useCallback(() => {
    const element = root.current;
    if (!element) return;
    const needed = overlayNeededHeight(element, boxRef.current, false);
    element.style.minHeight = needed > 0 ? `${needed}px` : "";
  }, [root]);

  const register = useCallback((node: HTMLElement | null) => {
    boxRef.current = node;
    apply();
  }, [apply]);

  useEffect(() => {
    const node = boxRef.current;
    if (!open || !node) {
      apply();
      return;
    }
    const observer = new ResizeObserver(apply);
    observer.observe(node);
    apply();
    return () => observer.disconnect();
  }, [open, apply]);

  useEffect(() => () => {
    if (root.current) root.current.style.minHeight = "";
  }, [root]);

  return register;
}

/** Closed from the keyboard, focus goes to the panel's first interactive item or foot button. */
export function focusPanel(root: HTMLElement | null) {
  const next = root?.querySelector<HTMLElement>("[data-block-key], .hrq-more");
  if (next) focusWithRing(next);
}

export function Check() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

/** Single owner for header asks, picker mutual exclusion, and panel minHeight across rail overlays. */
export function useHeaderMenus(asks: PanelProps["asks"], root: RefObject<HTMLDivElement | null>) {
  const [state, setState] = useState<{ active: HeaderMenuId | null; seq: number }>({ active: null, seq: 0 });
  const [pickerOpen, setPickerOpenState] = useState(false);
  const stateRef = useRef(state);
  stateRef.current = state;
  const closedByBlur = useRef<{ id: HeaderMenuId | null; at: number }>({ id: null, at: 0 });
  const boxes = useRef<Partial<Record<OverlayId, HTMLElement | null>>>({});
  const heights = useRef<Record<OverlayId, number>>({ [PACE_ASK]: 0, [VIEW_ASK]: 0, picker: 0 });

  const applyHeight = useCallback(() => {
    const element = root.current;
    if (!element) return;
    const needed = Math.max(heights.current[PACE_ASK], heights.current[VIEW_ASK], heights.current.picker);
    element.style.minHeight = needed > 0 ? `${needed}px` : "";
  }, [root]);

  const measureOverlay = useCallback((id: OverlayId) => {
    const element = root.current;
    const node = boxes.current[id] ?? null;
    if (!element || !node) {
      heights.current[id] = 0;
      return;
    }
    heights.current[id] = overlayNeededHeight(element, node, id !== "picker");
  }, [root]);

  const registerHeight = useCallback((id: OverlayId, node: HTMLElement | null) => {
    boxes.current[id] = node;
    if (!node) heights.current[id] = 0;
    else measureOverlay(id);
    applyHeight();
  }, [applyHeight, measureOverlay]);

  const registerPace = useCallback((node: HTMLElement | null) => registerHeight(PACE_ASK, node), [registerHeight]);
  const registerView = useCallback((node: HTMLElement | null) => registerHeight(VIEW_ASK, node), [registerHeight]);
  const registerPicker = useCallback((node: HTMLElement | null) => registerHeight("picker", node), [registerHeight]);

  useEffect(() => {
    const observer = new ResizeObserver(() => {
      for (const id of [PACE_ASK, VIEW_ASK, "picker"] as const) measureOverlay(id);
      applyHeight();
    });
    for (const id of [PACE_ASK, VIEW_ASK, "picker"] as const) {
      const node = boxes.current[id];
      if (node) {
        measureOverlay(id);
        observer.observe(node);
      }
    }
    applyHeight();
    return () => observer.disconnect();
  }, [state.active, pickerOpen, applyHeight, measureOverlay]);

  // One asks listener ensures an early buffered press for either menu is never dropped by the other.
  useEffect(
    () =>
      asks.subscribe((button: string, via: PanelAskVia) => {
        if (button !== PACE_ASK && button !== VIEW_ASK) return;
        setPickerOpenState(false);
        const blurredSame = closedByBlur.current.id === button && Date.now() - closedByBlur.current.at < 400;
        if (via === "click" && (stateRef.current.active === button || blurredSame)) {
          setState((prev) => ({ active: null, seq: prev.seq }));
          return;
        }
        closedByBlur.current = { id: null, at: 0 };
        setState((prev) => ({ active: button, seq: prev.seq + 1 }));
      }),
    [asks],
  );

  useEffect(() => {
    if (!state.active) return;
    const activeId = state.active;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // The menu owns this Escape, so nothing behind it closes as well.
      event.preventDefault();
      event.stopPropagation();
      setState((prev) => ({ active: null, seq: prev.seq }));
      focusPanel(root.current);
    };
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (boxes.current[activeId]?.contains(target)) return;
      setState((prev) => ({ active: null, seq: prev.seq }));
    };
    const onBlur = () => {
      closedByBlur.current = { id: stateRef.current.active, at: Date.now() };
      setState((prev) => ({ active: null, seq: prev.seq }));
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("blur", onBlur);
    };
  }, [state.active, root]);

  useEffect(() => () => {
    if (root.current) root.current.style.minHeight = "";
  }, [root]);

  const closeMenu = useCallback((id: HeaderMenuId, expectedSeq?: number): boolean => {
    const current = stateRef.current;
    if (current.active !== id) return false;
    if (expectedSeq !== undefined && current.seq !== expectedSeq) return false;
    setState((prev) => (
      prev.active === id && (expectedSeq === undefined || prev.seq === expectedSeq)
        ? { active: null, seq: prev.seq }
        : prev
    ));
    return true;
  }, []);

  const setPickerOpen = useCallback((next: boolean) => {
    if (next) setState((prev) => (prev.active === null ? prev : { active: null, seq: prev.seq }));
    setPickerOpenState(next);
  }, []);

  const closePace = useCallback((expectedSeq?: number) => closeMenu(PACE_ASK, expectedSeq), [closeMenu]);
  const closeView = useCallback((expectedSeq?: number) => closeMenu(VIEW_ASK, expectedSeq), [closeMenu]);

  return {
    active: state.active,
    seq: state.seq,
    pickerOpen,
    setPickerOpen,
    menuOpen: state.active !== null || pickerOpen,
    close: { [PACE_ASK]: closePace, [VIEW_ASK]: closeView },
    register: { [PACE_ASK]: registerPace, [VIEW_ASK]: registerView, picker: registerPicker },
  };
}

export function useMenuPresence(open: boolean, menu: RefObject<HTMLDivElement | null>) {
  // The button is the app's, outside this frame, so focus has nowhere to go back to there.
  const noTrigger = useRef<HTMLElement>(null);
  return usePopoverPresence(open, menu, noTrigger);
}
