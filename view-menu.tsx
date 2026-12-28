import type { PanelProps } from "@infinitary/contracts";
import { Button } from "@infinitary/ui";
import { type KeyboardEvent, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { Check, MENU_EDGE, MENU_RIGHT, MENU_TOP, focusPanel, useMenuPresence } from "./menu-popover.tsx";
import { SurfaceDisplayEditor } from "./usage-views.tsx";
import { useDisplaySettings, useHelperRuns, useViewSetting } from "./use-line.ts";
import {
  HELPER_RUNS,
  HELPER_RUNS_KEY,
  type SurfaceDisplaySetting,
  type SurfaceName,
  VIEW_KEY,
  VIEW_MENU,
  VIEW_OPTIONS,
  type ViewSetting,
  WHERE_OPTIONS,
  saveSurfaceDisplay,
} from "./words.ts";

type MenuTab = "views" | "rail" | "list";

/** The header's chart button lives outside the panel. Its ask opens view, placement and per-surface display choices. */
export function ViewMenu({ store, invoke, root, open, askedSeq, onClose, registerHeight }: Pick<PanelProps, "store" | "invoke"> & {
  root: RefObject<HTMLDivElement | null>;
  open: boolean;
  askedSeq: number;
  onClose: (expectedSeq?: number) => boolean;
  registerHeight: (node: HTMLElement | null) => void;
}) {
  const setting = useViewSetting(store);
  const displaySettings = useDisplaySettings(store);
  const helperRuns = useHelperRuns(store, invoke);
  const [showCost, setShowCost] = useState(false);
  const helperBox = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<MenuTab>("views");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const drawn = useMenuPresence(open, menu);
  const seqRef = useRef(askedSeq);
  seqRef.current = askedSeq;

  // The same box stays registered across tabs: re-registering it would drop its height when two tabs are equally tall.
  useLayoutEffect(() => {
    registerHeight(drawn ? menu.current : null);
    return () => registerHeight(null);
  }, [drawn, registerHeight]);

  useLayoutEffect(() => {
    if (askedSeq > 0) {
      setTab("views");
      setFailed(false);
      setShowCost(false);
      requestAnimationFrame(() => {
        const target = menu.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"][aria-checked="true"]')
          ?? menu.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"], button');
        target?.focus();
      });
    }
  }, [askedSeq]);

  async function saveView(next: ViewSetting, byKey: boolean) {
    if (saving) return;
    const seq = seqRef.current;
    setSaving(true);
    setFailed(false);
    try {
      await store.set(VIEW_KEY, next);
      if (onClose(seq) && byKey) focusPanel(root.current);
    } catch {
      if (seqRef.current === seq) setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  async function saveDisplay(surface: SurfaceName, patch: Partial<SurfaceDisplaySetting>) {
    if (saving) return;
    const seq = seqRef.current;
    setSaving(true);
    setFailed(false);
    try {
      await saveSurfaceDisplay(store, surface, patch);
    } catch {
      if (seqRef.current === seq) setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  async function saveHelperRuns(on: boolean) {
    if (saving) return;
    const seq = seqRef.current;
    setSaving(true);
    setFailed(false);
    try {
      await store.set(HELPER_RUNS_KEY, on);
      setShowCost(false);
    } catch {
      if (seqRef.current === seq) setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  /** Closes the cost and puts focus back on the box it opened from, as its buttons are gone. */
  function leaveCost() {
    setShowCost(false);
    helperBox.current?.focus();
  }

  function onItemKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = [...(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [])];
    const index = buttons.indexOf(event.currentTarget);
    if (index < 0) return;
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    buttons[(index + step + buttons.length) % buttons.length]?.focus();
  }

  if (!drawn) return null;
  return (
    <div
      ref={menu}
      role="dialog"
      aria-label={VIEW_MENU}
      className="hrq-pace hrq-view-menu"
      style={{ top: MENU_TOP, right: MENU_RIGHT, maxWidth: `calc(100vw - ${MENU_RIGHT + MENU_EDGE}px)` }}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) onClose();
      }}
    >
      <div className="hrq-menu-tabs" role="tablist" aria-label="Configuration area">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "views"}
          onClick={() => setTab("views")}
        >
          Views
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "rail"}
          onClick={() => setTab("rail")}
        >
          Rail
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "list"}
          onClick={() => setTab("list")}
        >
          Full list
        </button>
      </div>

      {tab === "views" ? (
        <>
          <div className="hrq-menu-group" role="group" aria-label="View">
            {VIEW_OPTIONS.map((option) => {
              const checked = setting.view === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={checked}
                  disabled={saving}
                  onKeyDown={onItemKeyDown}
                  onClick={(event) => void saveView({ view: option.id, where: setting.where }, event.detail === 0)}
                >
                  <span>{option.label}{option.note && <small>{option.note}</small>}</span>
                  {checked && <Check />}
                </button>
              );
            })}
          </div>
          <div className="hrq-menu-group hrq-menu-sep" role="group" aria-label="Show in">
            <div className="hrq-menu-label">Show in</div>
            {WHERE_OPTIONS.map((option) => {
              const checked = setting.where === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={checked}
                  disabled={saving}
                  onKeyDown={onItemKeyDown}
                  onClick={(event) => void saveView({ view: setting.view, where: option.id }, event.detail === 0)}
                >
                  <span>{option.label}{option.note && <small>{option.note}</small>}</span>
                  {checked && <Check />}
                </button>
              );
            })}
          </div>
          {helperRuns.supported && (
            <div className="hrq-menu-group hrq-menu-sep hrq-helper">
              <label className="hrq-toggle-row">
                <input
                  ref={helperBox}
                  type="checkbox"
                  checked={helperRuns.on}
                  aria-expanded={helperRuns.on ? undefined : showCost}
                  disabled={saving}
                  // Turning it off costs nothing, so only turning it on asks first.
                  onChange={() => (helperRuns.on ? void saveHelperRuns(false) : setShowCost(!showCost))}
                />
                <span><strong>{HELPER_RUNS.label}</strong><small>{HELPER_RUNS.hint}</small></span>
              </label>
              {showCost && !helperRuns.on && (
                <div className="hrq-cost-ask" role="group" aria-label={HELPER_RUNS.costTitle}>
                  <strong>{HELPER_RUNS.costTitle}</strong>
                  <ul>{HELPER_RUNS.costs.map((cost) => <li key={cost}>{cost}</li>)}</ul>
                  <div>
                    <Button size="sm" variant="secondary" disabled={saving} onClick={leaveCost}>{HELPER_RUNS.cancel}</Button>
                    <Button size="sm" disabled={saving} onClick={() => void saveHelperRuns(true).then(() => helperBox.current?.focus())}>
                      {HELPER_RUNS.confirm}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        <SurfaceDisplayEditor
          surface={tab}
          setting={displaySettings[tab]}
          saving={saving}
          onChange={(patch) => void saveDisplay(tab, patch)}
        />
      )}
      {failed && <small role="alert" className="hrq-menu-error">Couldn’t save. Try again.</small>}
    </div>
  );
}
