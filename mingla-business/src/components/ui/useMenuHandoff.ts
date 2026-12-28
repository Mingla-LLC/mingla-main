// Enforces I-4969-SHEET-HANDOFF (declared in scripts/sheet-handoff-check.cjs): a native window opened because another closed opens only from the closing surface's onDismissed; no Sheet is a Suspense fallback
import { useCallback, useRef, useState } from "react";

/**
 * #4764 — a menu sheet whose parent owns `visible` and unmounts it on close.
 *
 * "Share RSVP" closed the menu and opened the share sheet in one tap. iOS still
 * had the menu's window up, refused the share sheet, and the button stayed dead
 * until the app restarted. `leaveThen(next)` slides the menu away while the
 * parent still thinks it is open; only when the sheet has really gone
 * (`onDismissed`) is the parent told to close, and then `next` runs. One choice
 * per opening: a second tap, or a tap outside, cannot drop or repeat it.
 *
 * `useSheetHandoff` is the version for a sheet that owns its own `visible`.
 */
export interface MenuHandoff {
  leaveThen: (next: () => void) => void;
  sheetProps: { visible: boolean; onClose: () => void; onDismissed: () => void };
}

export function useMenuHandoff(visible: boolean, onClose: () => void): MenuHandoff {
  const [leaving, setLeaving] = useState(false);
  const pending = useRef<(() => void) | null>(null);

  const leaveThen = useCallback((next: () => void): void => {
    if (pending.current !== null) return;
    pending.current = next;
    setLeaving(true);
  }, []);
  const close = useCallback((): void => {
    if (pending.current === null) onClose();
  }, [onClose]);
  const onDismissed = useCallback((): void => {
    const next = pending.current;
    if (next === null) return;
    pending.current = null;
    onClose();
    setLeaving(false);
    next();
  }, [onClose]);

  return {
    leaveThen,
    sheetProps: { visible: visible && !leaving, onClose: close, onDismissed },
  };
}
