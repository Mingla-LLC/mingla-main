/**
 * #4764 — keep a creator wizard on screen while its draft is being discarded.
 *
 * Discard deletes the draft (local store or server) while the "Discard this
 * RSVP?" dialog is still closing. The creator routes read the draft from that
 * store, so the delete turned the route's draft into `null` and the route
 * swapped the whole wizard for its "Loading…" / "not found" surface, and fired
 * its own missing-draft redirect, under the dialog's native Modal. On Android
 * Fabric that teardown throws `addViewAt: The specified child already has a
 * parent` and Host crashes (device-proven, Samsung A72, 14 Dec 2026, on the
 * live critical-10 OTA and on critical 9).
 *
 * The route raises this latch when a discard starts. While it is up the route
 * keeps rendering the wizard against the last draft it had and skips its
 * missing-draft redirects; the wizard's own exit (after the dialog has
 * dismissed) is the only navigation. A failed discard lowers it again, so the
 * wizard stays exactly as it was.
 */
import { useCallback, useRef, useState } from "react";
import type { MutableRefObject } from "react";

export interface DiscardLatch {
  /** True from the start of a discard until it fails (or the route unmounts). */
  leaving: boolean;
  /** Same value, readable inside effects without re-subscribing. */
  leavingRef: MutableRefObject<boolean>;
  begin: () => void;
  cancel: () => void;
}

export function useDiscardLatch(): DiscardLatch {
  const [leaving, setLeaving] = useState(false);
  const leavingRef = useRef(false);
  const begin = useCallback((): void => {
    leavingRef.current = true;
    setLeaving(true);
  }, []);
  const cancel = useCallback((): void => {
    leavingRef.current = false;
    setLeaving(false);
  }, []);
  return { leaving, leavingRef, begin, cancel };
}

/**
 * The value a creator route renders: the live one, or (only while a discard is
 * in flight) the last one it had, so the wizard is never swapped out from under
 * the closing dialog.
 */
export function heldDuringDiscard<T>(live: T | null, last: T | null, leaving: boolean): T | null {
  if (live !== null) return live;
  return leaving ? last : null;
}

/** Run a discard with the latch up; lower it again if the discard throws. */
export async function withDiscardLatch(latch: Pick<DiscardLatch, "begin" | "cancel">, discard: () => Promise<void> | void): Promise<void> {
  latch.begin();
  try {
    await discard();
  } catch (error) {
    latch.cancel();
    throw error;
  }
}
