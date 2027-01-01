/**
 * #5022: one row of the notification settings: the words, and the switch or the
 * channel buttons beside them. When a word would have to be broken to fit beside
 * them, as with large text, they go under the words instead.
 */
import React from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";

import { widestWordEm } from "../../utils/loyaltyModel";
import { LoyaltyText } from "../loyalty/loyaltyText";

/** The sheet's margins, the card's border and the row's padding, on both sides. */
const INSETS = 66;
const GAP = 16;
/** Past this the words read better with the whole width. */
const LARGE_TEXT = 1.3;

export function prefRowStacks(words: readonly [text: string, size: number][], controlWidth: number, width: number, fontScale: number): boolean {
  const room = width - INSETS - GAP - controlWidth;
  return fontScale > LARGE_TEXT || words.some(([text, size]) => widestWordEm(text) * size * fontScale > room);
}

export function PrefRow({ label, hint, note, control, controlWidth, testID }: {
  label: string;
  hint?: string | null;
  note?: React.ReactNode;
  control: React.ReactNode;
  controlWidth: number;
  testID?: string;
}): React.ReactElement {
  const { width, fontScale } = useWindowDimensions();
  const stacked = prefRowStacks([[label, styles.label.fontSize], [hint ?? "", styles.hint.fontSize]], controlWidth, width, fontScale);
  return (
    <View style={[styles.row, stacked && styles.rowStacked]} testID={testID}>
      <View style={stacked ? styles.wordsStacked : styles.words}>
        <LoyaltyText style={styles.label}>{label}</LoyaltyText>
        {hint ? <LoyaltyText style={styles.hint}>{hint}</LoyaltyText> : null}
        {note}
      </View>
      {control}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", columnGap: GAP, rowGap: 10, paddingVertical: 12, paddingHorizontal: 16, minHeight: 56 },
  rowStacked: { flexDirection: "column", justifyContent: "flex-start" },
  words: { flex: 1 },
  wordsStacked: { alignSelf: "stretch" },
  label: { fontSize: 15, fontWeight: "500", color: "#111827" },
  hint: { fontSize: 12, color: "#6b7280", marginTop: 2, lineHeight: 16 },
});
