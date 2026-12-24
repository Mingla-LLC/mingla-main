/**
 * #4931 — FocusRow on web: the same outline, scrolled into view once by the
 * browser, so nothing is measured. Keep the export names in step.
 */

import React, { useRef } from "react";
import { View } from "react-native";

import { color, radius } from "../../constants/designSystem";

export interface FocusHandle {
  focusId: string | null;
  shown: React.MutableRefObject<string | null>;
}

export function useFocusRow(focusId: string | null | undefined): FocusHandle {
  return { focusId: focusId ?? null, shown: useRef<string | null>(null) };
}

export function FocusAnchor(_props: { focus: FocusHandle }): null {
  return null;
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
  if (id !== focus.focusId) return children;
  return (
    <View
      ref={(row) => {
        if (row === null || focus.shown.current === id) return;
        focus.shown.current = id;
        (row as unknown as Element).scrollIntoView({ block: "center", behavior: "smooth" });
      }}
      style={{ borderWidth: 2, borderColor: color.accent, borderRadius: radius.lg }}
      testID={`focus-row-${id}`}
    >
      {children}
    </View>
  );
}
