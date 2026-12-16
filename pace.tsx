import type { PanelAskVia, PanelProps } from "@infinitary/contracts";
import { Button, Input, focusWithRing, usePopoverPresence } from "@infinitary/ui";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DEFAULT_SECONDS, PACE_ASK, PACE_KEY, PACE_MENU, paceSeconds } from "./words.ts";

/** The menu's place in the frame: under the header's buttons, its right edge near the panel's. */
const TOP = 4;
const RIGHT = 10;
const EDGE = 8;

/** Closed from the keyboard, focus goes to the panel's first row, or its foot's button. */
function focusPanel(root: HTMLElement | null) {
  const next = root?.querySelector<HTMLElement>(".hrq-run:enabled, .hrq-more");
  if (next) focusWithRing(next);
}

function Check() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

/** The header's clock lives outside the panel. Its ask opens the controls inside the frame. */
export function PaceMenu({ store, invoke, asks, root }: Pick<PanelProps, "store" | "invoke" | "asks"> & {
  root: RefObject<HTMLDivElement | null>;
}) {
  const [saved, setSaved] = useState(DEFAULT_SECONDS);
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const reset = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState(0);
  const menu = useRef<HTMLDivElement>(null);
  // The button is the app's, outside this frame, so focus has nowhere to go back to there.
  const noTrigger = useRef<HTMLElement>(null);
  const drawn = usePopoverPresence(open, menu, noTrigger);
  const openNow = useRef(open);
  openNow.current = open;
  const closedByBlurAt = useRef(0);
  const isDefault = saved === DEFAULT_SECONDS;

  useEffect(() => {
    let live = true;
    const load = () => {
      void store.get(PACE_KEY).then((value) => {
        if (live) setSaved(paceSeconds(value) ?? DEFAULT_SECONDS);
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
        setDraft(undefined);
        setFailed(false);
        setOpen(true);
        setAsked((n) => n + 1);
      }),
    [asks],
  );

  useLayoutEffect(() => {
    if (asked > 0) (isDefault ? reset : field).current?.focus();
  }, [asked]);

  // The floating menu doesn't size the frame. Keep room for it when the field
  // wraps on a narrow rail or a validation message adds a line.
  useLayoutEffect(() => {
    const box = menu.current;
    const element = root.current;
    if (!drawn || !box || !element) return;
    const fit = () => { element.style.minHeight = `${TOP + box.offsetHeight + EDGE}px`; };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => {
      observer.disconnect();
      element.style.minHeight = "";
    };
  }, [drawn, root]);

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
  }, [open, root]);

  async function choose(seconds: number | undefined, byKey: boolean) {
    if (saving || seconds === undefined) return;
    setSaving(true);
    setFailed(false);
    try {
      await invoke("pace", { seconds });
      setSaved(seconds);
      setOpen(false);
      if (byKey && openNow.current) focusPanel(root.current);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  if (!drawn) return null;
  const value = draft ?? (isDefault ? "" : String(saved));
  const seconds = paceSeconds({ seconds: Number(value) });
  const invalid = draft !== undefined && seconds === undefined;
  const error = failed ? "Couldn’t save. Try again." : invalid ? "Enter a number above 0." : "";
  return (
    <div
      ref={menu}
      role="dialog"
      aria-label={PACE_MENU}
      className="hrq-pace"
      style={{ top: TOP, right: RIGHT, maxWidth: `calc(100vw - ${RIGHT + EDGE}px)` }}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={reset}
        type="button"
        aria-pressed={isDefault}
        disabled={saving}
        onClick={(event) => void choose(DEFAULT_SECONDS, event.detail === 0)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            field.current?.focus();
          }
        }}
      >
        <span>Check every {DEFAULT_SECONDS} seconds<small>Default</small></span>
        {isDefault && <Check />}
      </button>
      <label>
        <span>Check every</span>
        <Input
          ref={field}
          type="number"
          inputMode="decimal"
          step="any"
          min="0"
          placeholder="X"
          value={value}
          aria-label="Seconds between checks"
          aria-invalid={invalid}
          aria-describedby={error ? "hrq-pace-error" : undefined}
          readOnly={saving}
          style={{ minWidth: 0, padding: "5px 6px", fontSize: "var(--text-sm)", textAlign: "center" }}
          onChange={(event) => {
            setDraft(event.target.value);
            setFailed(false);
          }}
          onSend={() => void choose(seconds, true)}
        />
        <span>seconds{!isDefault && seconds === saved && <Check />}</span>
      </label>
      <div className="hrq-save">
        {error && <small role="alert" id="hrq-pace-error">{error}</small>}
        <Button size="sm" disabled={saving || seconds === undefined} onClick={(event) => void choose(seconds, event.detail === 0)}>
          Save
        </Button>
      </div>
    </div>
  );
}
