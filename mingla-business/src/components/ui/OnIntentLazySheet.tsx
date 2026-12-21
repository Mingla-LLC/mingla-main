/**
 * #4271 — a sheet whose code loads on intent. Nothing mounts until the sheet is
 * first opened; from then on it stays mounted so closing animates and reopening
 * keeps the sheet's own reset-on-open behaviour.
 *
 * #4969 — native: while the chunk loads NOTHING shows (the chunk resolves on the
 * next tick). A placeholder Sheet here would be a native window swapped for the
 * real sheet's window in one commit, which freezes iOS (I-4969-SHEET-HANDOFF).
 * Web keeps a spinner sheet in `OnIntentLazySheet.web.tsx`: a web Sheet is CSS,
 * not a window.
 *
 * Use it for host-only sheets that would otherwise be hoisted into the eager web
 * __common chunk because more than one route renders them.
 */
import React, { Suspense, useEffect, useState } from "react";

export interface OnIntentSheetProps {
  visible: boolean;
  onClose: () => void;
}

export interface OnIntentLazySheetOptions {
  /** Names the sheet in the preload warning (web: spoken while its code loads). */
  loadingLabel: string;
  /** Fetch the chunk when the host screen mounts, so the first open is prompt. */
  preload?: boolean;
}

export function createOnIntentLazySheet<Props extends OnIntentSheetProps>(
  load: () => Promise<React.ComponentType<Props>>,
  options: OnIntentLazySheetOptions,
): React.FC<Props> {
  const LazySheet = React.lazy(async () => ({ default: await load() }));
  const OnIntentSheet: React.FC<Props> = (props) => {
    const [opened, setOpened] = useState<boolean>(props.visible);
    useEffect(() => {
      if (props.visible) setOpened(true);
    }, [props.visible]);
    useEffect(() => {
      if (options.preload !== true) return;
      load().catch((error: unknown) => {
        // Only a warm-up: opening the sheet loads it again and fails loudly there.
        if (__DEV__) console.warn(`[sheet] preload failed: ${options.loadingLabel}`, error);
      });
    }, []);
    if (!opened && !props.visible) return null;
    return (
      <Suspense fallback={null}>
        <LazySheet {...props} />
      </Suspense>
    );
  };
  return OnIntentSheet;
}
