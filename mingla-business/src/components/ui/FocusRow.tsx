/**
 * #4931 — the one row a tapped push is about: outlined, and scrolled into view.
 * A screen calls `useFocusRow`, puts `FocusAnchor` first inside its ScrollView
 * and wraps each row in `FocusRow`. With no focus id nothing changes.
 */

import React, { useCallback, useRef } from "react";
import { StyleSheet, View } from "react-native";

import { color, radius } from "../../constants/designSystem";

const SCROLL_DELAY_MS = 150;
const HEADROOM = 80;

interface Scrollable {
  scrollTo: (to: { y: number; animated: boolean }) => void;
}

export interface FocusHandle {
  focusId: string | null;
  scrollRef: React.MutableRefObject<never>;
  anchorRef: React.RefObject<View | null>;
  show: (row: View) => void;
}

export function useFocusRow(focusId: string | null | undefined): FocusHandle {
  const scrollRef = useRef<Scrollable | null>(null);
  const anchorRef = useRef<View>(null);
  const shown = useRef<string | null>(null);
  const id = focusId ?? null;
  const show = useCallback(
    (row: View): void => {
      if (id === null || shown.current === id) return;
      shown.current = id;
      setTimeout(() => {
        anchorRef.current?.measureInWindow((_x, top) => {
          row.measureInWindow((_rowX, y) => {
            scrollRef.current?.scrollTo({ y: Math.max(0, y - top - HEADROOM), animated: true });
          });
        });
      }, SCROLL_DELAY_MS);
    },
    [id],
  );
  return { focusId: id, scrollRef: scrollRef as React.MutableRefObject<never>, anchorRef, show };
}

/** Marks the top of the scrolled content, so a row's offset can be measured. */
export function FocusAnchor({ focus }: { focus: FocusHandle }): React.ReactElement | null {
  if (focus.focusId === null) return null;
  return <View ref={focus.anchorRef} collapsable={false} style={styles.anchor} />;
}

export function FocusRow({
  id,
  focus,
  children,
}: {
  id: string;
  focus: FocusHandle;
  children: React.ReactElement;
}): React.ReactElement {
  const ref = useRef<View>(null);
  if (id !== focus.focusId) return children;
  return (
    <View
      ref={ref}
      collapsable={false}
      onLayout={() => {
        if (ref.current !== null) focus.show(ref.current);
      }}
      style={styles.focused}
      testID={`focus-row-${id}`}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  anchor: { position: "absolute", top: 0, left: 0, width: 1, height: 1 },
  focused: { borderWidth: 2, borderColor: color.accent, borderRadius: radius.lg },
});
