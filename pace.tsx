import type { PanelProps } from "@infinitary/contracts";
import { useEffect, useState } from "react";
import { DEFAULT_PACE, PACE_KEY, PACE_LABEL, PACE_NOTE, PACES, paceMs } from "./words.ts";

/** The pace choice, in words. One click changes it; there is no separate save. */
export function PaceControl({ store, invoke }: Pick<PanelProps, "store" | "invoke">) {
  const [ms, setMs] = useState(DEFAULT_PACE);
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

  return (
    <div className="hrq-pace">
      <label>
        {PACE_LABEL}
        <select
          value={ms}
          onChange={(event) => {
            const next = paceMs(Number(event.target.value));
            setMs(next);
            void invoke("pace", next).catch(() => store.get(PACE_KEY).then((value) => setMs(paceMs(value))));
          }}
        >
          {PACES.map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
      </label>
      <span>{PACE_NOTE}</span>
    </div>
  );
}
