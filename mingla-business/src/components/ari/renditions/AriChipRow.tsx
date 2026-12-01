import React from "react";
import {
  ScrollView,
  StyleSheet,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import { space } from "../../../constants/designSystem";

/**
 * #4599 A1.1 — chips and choice tiles sit in one row that scrolls sideways;
 * they never wrap to a second row. Lives in its own file because it never
 * hosts a text field (keeps the keyboard gate's plain ScrollView out of
 * files that render inputs).
 */
export const AriChipRow: React.FC<{
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  accessibilityRole?: "radiogroup";
}> = ({ children, style, accessibilityRole }) => (
  <ScrollView
    horizontal
    showsHorizontalScrollIndicator={false}
    contentContainerStyle={[styles.chips, style]}
    accessibilityRole={accessibilityRole}
  >
    {children}
  </ScrollView>
);

const styles = StyleSheet.create({
  chips: { flexDirection: "row", gap: space[2] },
});
