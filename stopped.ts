import type { PanelProps } from "@infinitary/contracts";
import { LINE_KEY, shownReading } from "./line.ts";
import { isOld } from "./words.ts";

/**
 * Asks the background process for readings. Returns the time of the saved queue when the process refused, undefined
 * when it answered, and null when neither is known: a window out of contact with its home is refused too, but then the
 * store does not answer either.
 */
export async function askRefused({ store, invoke }: Pick<PanelProps, "store" | "invoke">): Promise<number | undefined | null> {
  try {
    await invoke("usage", null);
    return undefined;
  } catch {
    try {
      return shownReading(await store.get(LINE_KEY))?.at;
    } catch {
      return null;
    }
  }
}

/**
 * Whether the background process has stopped: it refused while the saved queue was the one from `at`, and that queue is
 * old. A working process can refuse once or, with a long check interval, leave the queue old, but not both. Tying the
 * refusal to `at` lets the first new reading end the stop, however late an earlier refusal arrives.
 */
export function isStopped(at: number | undefined, refusedAt: number | undefined, now: number): at is number {
  return isOld(at, now) && refusedAt === at;
}
