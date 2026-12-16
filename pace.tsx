import type { PanelProps } from "@infinitary/contracts";
import { Button, Input } from "@infinitary/ui";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, MENU_EDGE, MENU_RIGHT, MENU_TOP, focusPanel, useMenuPresence } from "./menu-popover.tsx";
import { DEFAULT_SECONDS, PACE_KEY, PACE_MENU, paceSeconds } from "./words.ts";

/** The header's clock lives outside the panel. Its ask opens the controls inside the frame. */
export function PaceMenu({ store, invoke, root, open, askedSeq, onClose, registerHeight }: Pick<PanelProps, "store" | "invoke"> & {
  root: RefObject<HTMLDivElement | null>;
  open: boolean;
  askedSeq: number;
  onClose: (expectedSeq?: number) => boolean;
  registerHeight: (node: HTMLElement | null) => void;
}) {
  const [saved, setSaved] = useState(DEFAULT_SECONDS);
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const reset = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const drawn = useMenuPresence(open, menu);
  const seqRef = useRef(askedSeq);
  seqRef.current = askedSeq;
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

  useLayoutEffect(() => {
    registerHeight(drawn ? menu.current : null);
    return () => registerHeight(null);
  }, [drawn, registerHeight]);

  useLayoutEffect(() => {
    if (askedSeq > 0) {
      setDraft(undefined);
      setFailed(false);
      (isDefault ? reset : field).current?.focus();
    }
  }, [askedSeq]);

  async function choose(seconds: number | undefined, byKey: boolean) {
    if (saving || seconds === undefined) return;
    const seq = seqRef.current;
    setSaving(true);
    setFailed(false);
    try {
      await invoke("pace", { seconds });
      setSaved(seconds);
      if (onClose(seq) && byKey) focusPanel(root.current);
    } catch {
      if (seqRef.current === seq) setFailed(true);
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
      style={{ top: MENU_TOP, right: MENU_RIGHT, maxWidth: `calc(100vw - ${MENU_RIGHT + MENU_EDGE}px)` }}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) onClose();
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
