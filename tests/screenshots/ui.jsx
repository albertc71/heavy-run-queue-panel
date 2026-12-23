import { useSyncExternalStore } from "react";

// Only the host primitives needed by the static examples live here. The panel owns the views.
// As in the host: one stored time that every reader shares and that moves once a minute. A time read anew at each drawing
// would rebuild every row whose age turned over, which the host never does between two minutes.
let minute = Date.now();
let timer;
const readers = new Set();
function subscribeMinute(read) {
  readers.add(read);
  if (!timer) {
    minute = Date.now();
    timer = setInterval(() => { minute = Date.now(); for (const reader of readers) reader(); }, 60_000);
  }
  return () => {
    readers.delete(read);
    if (readers.size) return;
    clearInterval(timer);
    timer = undefined;
  };
}
export const useMinute = () => useSyncExternalStore(subscribeMinute, () => minute);
export const useRestLabel = () => ({});
export const usePopoverPresence = (open) => open;
export const focusWithRing = (element) => element.focus({ focusVisible: true });

export function Empty({ children }) {
  return <span>{children}</span>;
}

export function Button({ variant, size, ...props }) {
  return <button className={`button ${variant ?? "primary"}`} {...props} />;
}

export function Input({ onSend, ...props }) {
  return <input {...props} onKeyDown={(event) => { if (event.key === "Enter") onSend(); }} />;
}

export function MicroLabel({ children, count }) {
  return <span className="micro">{children} <b>{count}</b></span>;
}

export function PanelTaskKeyText({ text }) {
  return <u>{text}</u>;
}

export function StatusDot({ tone, label }) {
  return <span aria-label={label} className={`dot ${tone}`} />;
}

export function TaskPriorityMark({ task: { priority, status } }) {
  if (status !== "active") return null;
  const paths = ["M3 8l5-5 5 5 M3 13l5-5 5 5", "M3 10l5-5 5 5", null, "M3 6l5 5 5-5"];
  return <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke={priority === 0 ? "var(--warn)" : "var(--fg-2)"} strokeWidth="1.5">
    <path d={paths[priority]} />
  </svg>;
}
