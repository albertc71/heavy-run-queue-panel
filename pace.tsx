import type { PanelProps } from "@infinitary/contracts";
import { IconButton, MenuPanel, stepMenuFocus, usePopoverPresence } from "@infinitary/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { DEFAULT_PACE, PACE_BUTTON, PACE_DEFAULT, PACE_KEY, PACE_LABEL, PACE_MENU, PACES, paceMs } from "./words.ts";

/** Space between the ⋯ and the menu, and the least room the menu keeps from the frame's edge. */
const GAP = 4;
const EDGE = 8;

const dots = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="5" cy="12" r="1.6" />
    <circle cx="12" cy="12" r="1.6" />
    <circle cx="19" cy="12" r="1.6" />
  </svg>
);

/** The ⋯ at the end of the rail's last line, holding how often the line is checked. A pick saves it. */
export function PaceMenu({ store, invoke }: Pick<PanelProps, "store" | "invoke">) {
  const [ms, setMs] = useState(DEFAULT_PACE);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState({ top: 0, right: EDGE });
  const [room, setRoom] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const drawn = usePopoverPresence(open, menu, trigger);

  const below = () => {
    const button = trigger.current?.getBoundingClientRect();
    return button && { top: Math.ceil(button.bottom + GAP), right: Math.max(EDGE, Math.round(window.innerWidth - button.right)) };
  };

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

  // The panel's frame is only as tall as what it draws, and the menu floats over it.
  // While the menu shows, the panel keeps its whole height free under the ⋯, so the
  // frame grows to hold it instead of cutting it off. A frame shorter than the menu
  // caps its box, so the height is read from its content. A new reading can move
  // the ⋯, so the menu follows it on every draw.
  useLayoutEffect(() => {
    const box = menu.current;
    const next = drawn && box ? Math.ceil(GAP + box.scrollHeight + box.offsetHeight - box.clientHeight + EDGE) : 0;
    setRoom((held) => (held === next ? held : next));
    const at = drawn && below();
    if (at) setAnchor((held) => (held.top === at.top && held.right === at.right ? held : at));
  });

  useLayoutEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]')?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => {
      setOpen(false);
      trigger.current?.focus();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        // The menu owns this Escape, so nothing behind it closes as well.
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      stepMenuFocus(menu.current, event);
    };
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) setOpen(false);
    };
    const onBlur = () => setOpen(false);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("blur", onBlur);
    };
  }, [open]);

  const choose = (next: number) => {
    setMs(next);
    void invoke("pace", next).catch(() => store.get(PACE_KEY).then((value) => setMs(paceMs(value))));
  };

  return (
    <>
      <IconButton
        ref={trigger}
        className="hrq-dots"
        label={PACE_BUTTON}
        size={24}
        tone="quiet"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          // Placed before it opens, so the menu grows from the ⋯ rather than from where it last stood.
          const at = !open && below();
          if (at) setAnchor(at);
          setOpen(!open);
        }}
      >
        {dots}
      </IconButton>
      {drawn && (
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
          style={{ top: anchor.top, right: anchor.right }}
          onPick={(item) => {
            setOpen(false);
            trigger.current?.focus();
            item.onSelect?.();
          }}
        />
      )}
      {room > 0 && <div className="hrq-room" style={{ height: room }} />}
    </>
  );
}
