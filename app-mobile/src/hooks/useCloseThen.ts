// MINGLA-INVARIANT: I-4969-SHEET-HANDOFF | issue #4969 | a native window opened because another closed opens only from the closing surface's onDismissed; no Sheet is a Suspense fallback
import { useCallback, useRef } from "react";
import { Platform } from "react-native";

/**
 * #4969 — "close this sheet, then open that" on iPhone, which shows one native
 * window at a time. `closeThen(close, next)` runs `close` now and `next` only
 * when the closing sheet reports its window really gone: pass `onNativeDismiss`
 * to that sheet (BaseBottomSheet fires it on iOS from the native Modal's own
 * dismissal and on Android once it has hidden). No timers, no animation frames.
 * `next` runs once; `cancel()` drops it when the sheet is closed another way.
 * Only iPhone has the one-window rule: elsewhere `next` runs right after `close`.
 */
export function useCloseThen(): {
  closeThen: (close: () => void, next: () => void) => void;
  cancel: () => void;
  onNativeDismiss: () => void;
} {
  const pending = useRef<(() => void) | null>(null);
  const closeThen = useCallback((close: () => void, next: () => void): void => {
    if (Platform.OS !== "ios") {
      close();
      next();
      return;
    }
    pending.current = next;
    close();
  }, []);
  const cancel = useCallback((): void => {
    pending.current = null;
  }, []);
  const onNativeDismiss = useCallback((): void => {
    const next = pending.current;
    pending.current = null;
    next?.();
  }, []);
  return { closeThen, cancel, onNativeDismiss };
}
