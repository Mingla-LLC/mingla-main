/**
 * #5022: one signed money line on Close the day (refunds out, refunds that
 * didn't go through back in). The amount drops under its name when both don't
 * fit; neither is ever cut.
 */
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { color, space, type } from "../../../constants/designSystem";

export interface DayCloseLineProps {
  label: string;
  value: string;
  divider: boolean;
  testID: string;
}

export function DayCloseLine({ label, value, divider, testID }: DayCloseLineProps): React.ReactElement {
  return (
    <View accessible accessibilityLabel={`${label}, ${value}`} style={[styles.line, divider && styles.divider]} testID={testID}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.value}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  line: {
    flexDirection: "row", flexWrap: "wrap", alignItems: "center", alignContent: "center", justifyContent: "space-between", columnGap: space[3], rowGap: 2,
    minHeight: 56, paddingHorizontal: space[4], paddingVertical: space[2],
  },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line },
  label: { ...type.row, color: color.text1, flexShrink: 1 },
  value: { ...type.small, fontWeight: "600", color: color.text1 },
});
