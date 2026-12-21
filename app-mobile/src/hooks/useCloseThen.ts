// Enforces I-4969-SHEET-HANDOFF (declared in scripts/sheet-handoff-check.cjs): a native window opened because another closed opens only from the closing surface's onDismissed; no Sheet is a Suspense fallback
import { useRef } from "react";
import { Platform } from "react-native";

export interface CloseThen {
  closeThen: (close: () => void, next: () => void) => void;
  cancel: () => void;
  onNativeDismiss: () => void;
}

/**
 * The hand-off itself, free of React so it is unit-testable. `oneWindowAtATime`
 * says whether this platform has the one-native-window rule (iPhone only).
 */
export function createCloseThen(oneWindowAtATime: () => boolean): CloseThen {
  let pending: (() => void) | null = null;
  return {
    closeThen: (close, next) => {
      if (!oneWindowAtATime()) {
        close();
        next();
        return;
      }
      pending = next;
      close();
    },
    cancel: () => {
      pending = null;
    },
    onNativeDismiss: () => {
      const next = pending;
      pending = null;
      next?.();
    },
  };
}

/**
 * #4969 — "close this sheet, then open that" on iPhone, which shows one native
 * window at a time. `closeThen(close, next)` runs `close` now and `next` only
 * when the closing sheet reports its window really gone: pass `onNativeDismiss`
 * to that sheet (BaseBottomSheet fires it on iOS from the native Modal's own
 * dismissal; a plain RN Modal takes it as `onDismiss`). No timers, no animation
 * frames. `next` runs once; `cancel()` drops it when the sheet is closed another
 * way. Only iPhone has the one-window rule: elsewhere `next` runs right after `close`.
 */
export function useCloseThen(): CloseThen {
  const ref = useRef<CloseThen | null>(null);
  if (ref.current === null) ref.current = createCloseThen(() => Platform.OS === "ios");
  return ref.current;
}
