// Enforces I-4969-SHEET-HANDOFF (declared in scripts/sheet-handoff-check.cjs): a native window opened because another closed opens only from the closing surface's onDismissed; no Sheet is a Suspense fallback
import { useCallback, useRef, useState } from "react";

/**
 * #4969 — "close this sheet, then open that" without freezing iPhone.
 *
 * iOS shows one native window at a time. A Sheet keeps its window up for a
 * moment after `visible` turns false so the slide-down can play; anything that
 * presents a window in that moment (another Sheet, the photo picker, a system
 * share, an alert) is refused and the screen is left dimmed and dead.
 *
 * `closeThen(next)` closes the sheet and runs `next` only when the sheet's own
 * `onDismissed` fires (iOS: the native Modal's real dismissal; elsewhere: once
 * unmounted). No timers. `next` runs once. Opening the sheet again before it
 * has gone drops the pending `next`.
 *
 *   const attach = useSheetHandoff();
 *   <Sheet {...attach.sheetProps}>…
 *     onPress={() => attach.closeThen(() => pickFrom("library"))}
 */
export interface SheetHandoff {
  visible: boolean;
  open: () => void;
  close: () => void;
  closeThen: (next: () => void) => void;
  sheetProps: { visible: boolean; onClose: () => void; onDismissed: () => void };
}

export function useSheetHandoff(): SheetHandoff {
  const [visible, setVisible] = useState(false);
  const pending = useRef<(() => void) | null>(null);

  const open = useCallback((): void => {
    pending.current = null;
    setVisible(true);
  }, []);
  const close = useCallback((): void => {
    setVisible(false);
  }, []);
  const closeThen = useCallback((next: () => void): void => {
    pending.current = next;
    setVisible(false);
  }, []);
  const onDismissed = useCallback((): void => {
    const next = pending.current;
    pending.current = null;
    next?.();
  }, []);

  return {
    visible,
    open,
    close,
    closeThen,
    sheetProps: { visible, onClose: close, onDismissed },
  };
}
