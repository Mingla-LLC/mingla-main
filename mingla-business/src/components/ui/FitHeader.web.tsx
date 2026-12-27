/**
 * #4931 — FitHeader and FitLine for web (see FitHeader.tsx, the phones' one).
 *
 * A browser zooms the whole page and has no reader's text size of its own, so a
 * title's size never has to be held back. What is left: a title that does not fit
 * between the buttons takes its own line under them.
 */
import React, { useState } from "react";
import { StyleSheet, Text, View, type LayoutChangeEvent, type TextStyle } from "react-native";

import { space } from "../../constants/designSystem";
import { balancedStyle } from "./balancedText";
import type { FitHeaderProps, TitleSizes } from "./FitHeader";

/** As on the phone, with no reader's text size to hold back. */
export const fitTitle = ({ slot = Infinity, title = 0 }: Partial<TitleSizes>): { ownLine: boolean; cap: number | null } => (
  { ownLine: title > slot, cap: null }
);

export const FitLine = ({ text, textStyle }: { text: string; textStyle: TextStyle }): React.ReactElement => (
  <Text style={[textStyle, balancedStyle]}>{text}</Text>
);

export function FitHeader({ title, titleStyle, align = "left", left, right }: FitHeaderProps): React.ReactElement {
  const [slot, setSlot] = useState<number>();
  const [need, setNeed] = useState<number>();
  const { ownLine } = fitTitle({ slot, title: need });
  const to = (set: (width: number) => void) => (event: LayoutChangeEvent) => set(Math.ceil(event.nativeEvent.layout.width));
  const shown = (
    <Text
      accessibilityRole="header"
      testID="fit-title"
      style={[titleStyle, balancedStyle, { textAlign: align }]}
    >
      {title}
    </Text>
  );
  return (
    <View style={styles.header}>
      <View style={styles.row}>
        {left}
        <View style={styles.slot} onLayout={to(setSlot)}>{ownLine ? null : shown}</View>
        {right}
      </View>
      {ownLine ? shown : null}
      {/* Measures the title on one line; takes no room and is never seen. */}
      <View style={styles.ruler} aria-hidden>
        <Text style={[titleStyle, styles.oneLine]} onLayout={to(setNeed)} testID="fit-title-line">{title}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: space[4], paddingVertical: space[2], gap: space[1] },
  row: { flexDirection: "row", alignItems: "center", gap: space[3] },
  slot: { flex: 1, minWidth: 0 },
  ruler: { position: "absolute", width: 1, height: 0, overflow: "hidden", opacity: 0, pointerEvents: "none" },
  oneLine: { position: "absolute", whiteSpace: "nowrap" } as TextStyle,
});
