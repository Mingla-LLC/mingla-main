/**
 * #4931 — a tapped push opens on a clear screen: every open sheet and dialog
 * asks to close. Each overlay registers only while it is visible.
 */

import { useEffect, useRef } from "react";

const open = new Set<() => void>();

export function closeAllOverlays(): void {
  for (const close of [...open]) {
    try {
      close();
    } catch (error) {
      console.warn("[closeOverlaysBus] an overlay did not close:", error);
    }
  }
}

export function useCloseOnPushTap(visible: boolean, close: (() => void) | undefined): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!visible) return undefined;
    const entry = (): void => latest.current?.();
    open.add(entry);
    return (): void => {
      open.delete(entry);
    };
  }, [visible]);
}
