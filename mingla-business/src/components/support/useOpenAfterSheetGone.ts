// #4734: open a second sheet only once the first has really gone.
import { useCallback, useRef } from "react";

/**
 * iOS shows one native modal at a time and drops a second one presented while
 * the first is still dismissing, yet the screen then stays blocked by the
 * dropped one's state. So a button inside a sheet must not close it and open
 * another in the same tick. Call `request()` on the tap, close the first
 * sheet, and pass `onDismissed` to that sheet: it fires once the sheet has
 * really gone (iOS: after UIKit dismissed the modal; Android and web: once it
 * has unmounted) and only then runs `open`. `cancel()` drops the intent when
 * the first sheet is closed any other way (backdrop, back, reopened).
 */
export function useOpenAfterSheetGone(open: () => void): { request: () => void; cancel: () => void; onDismissed: () => void } {
  const wanted = useRef(false);
  const openRef = useRef(open);
  openRef.current = open;
  const request = useCallback((): void => { wanted.current = true; }, []);
  const cancel = useCallback((): void => { wanted.current = false; }, []);
  const onDismissed = useCallback((): void => {
    if (!wanted.current) return;
    wanted.current = false;
    openRef.current();
  }, []);
  return { request, cancel, onDismissed };
}
