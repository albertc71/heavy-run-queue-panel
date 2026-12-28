import type { PanelStore } from "@infinitary/contracts";
import { Button } from "@infinitary/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { HELPER_RUNS, HELPER_RUNS_KEY } from "./words.ts";

/** The Measure placeholder runs box and the cost it asks about, for each place that holds the queue's settings. */
export function HelperRunsToggle({ store, on, askedSeq, className }: { store: PanelStore; on: boolean; askedSeq?: number; className: string }) {
  const [showCost, setShowCost] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const takeFocus = useRef(false);
  const seqRef = useRef(askedSeq);
  seqRef.current = askedSeq;

  // The header's menu asked again starts over.
  useEffect(() => {
    setShowCost(false);
    setFailed(false);
  }, [askedSeq]);

  // Saving disables what was pressed, which drops keyboard focus; the box can take it only once it is enabled again.
  useLayoutEffect(() => {
    if (saving || !takeFocus.current) return;
    takeFocus.current = false;
    box.current?.focus();
  }, [saving]);

  async function save(next: boolean) {
    if (saving) return;
    const seq = seqRef.current;
    setSaving(true);
    setFailed(false);
    try {
      await store.set(HELPER_RUNS_KEY, next);
      takeFocus.current = true;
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
    box.current?.focus();
  }

  return (
    <div className={`hrq-helper ${className}`}>
      <label className="hrq-toggle-row">
        <input
          ref={box}
          type="checkbox"
          checked={on}
          aria-expanded={on ? undefined : showCost}
          disabled={saving}
          // Turning it off costs nothing, so only turning it on asks first.
          onChange={() => (on ? void save(false) : setShowCost(!showCost))}
        />
        <span><strong>{HELPER_RUNS.label}</strong><small>{HELPER_RUNS.hint}</small></span>
      </label>
      {showCost && !on && (
        <div className="hrq-cost-ask" role="group" aria-label={HELPER_RUNS.costTitle}>
          <strong>{HELPER_RUNS.costTitle}</strong>
          <ul>{HELPER_RUNS.costs.map((cost) => <li key={cost}>{cost}</li>)}</ul>
          <div>
            <Button size="sm" variant="secondary" disabled={saving} onClick={leaveCost}>{HELPER_RUNS.cancel}</Button>
            <Button size="sm" disabled={saving} onClick={() => void save(true)}>{HELPER_RUNS.confirm}</Button>
          </div>
        </div>
      )}
      {failed && <small role="alert" className="hrq-menu-error">Couldn’t save. Try again.</small>}
    </div>
  );
}
