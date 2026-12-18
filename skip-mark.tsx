import { SKIPPED_WAIT_TITLE, SKIPPED_WAIT_WORDS } from "./words.ts";

/**
 * Neutral on purpose: urgency is the double arrow alone, and a start that skipped the wait is a fact, not a warning.
 * The row's own label already says it, so the mark is hidden from the reader and carries the hover title.
 */
export function SkipMark() {
  return (
    <span className="hrq-skip" title={SKIPPED_WAIT_TITLE} aria-hidden="true">
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2.5 9.5C4 3.5 10.5 3.5 12.5 9" />
        <path d="M10 8.5 12.5 9.5 13.5 7" />
        <path d="M2 13.5H14" strokeDasharray="2 2" />
      </svg>
      <span className="hrq-skip-words">{SKIPPED_WAIT_WORDS}</span>
    </span>
  );
}
