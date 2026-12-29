/**
 * #4931 — what sits above the guest chat's messages: any notice, the Broadcast / Open chat switch and
 * its hint. At the largest text sizes it gives way and scrolls, so the message box, + and send stay on
 * screen. It holds no text field, so it is a plain scroller and not the keyboard-aware one.
 */
import React from "react";
import { ScrollView, StyleSheet, useWindowDimensions } from "react-native";

import { isLargeText } from "../../constants/dynamicType";

export const GuestChatTopArea: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const largeText = isLargeText(useWindowDimensions().fontScale);
  return (
    <ScrollView
      style={[styles.area, largeText && styles.areaLargeText]}
      alwaysBounceVertical={false}
      keyboardShouldPersistTaps="handled"
      scrollsToTop={false}
      testID="brand-guests-top"
    >
      {children}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  area: { flexGrow: 0, flexShrink: 1 },
  // A cap, not a flexBasis on the messages: with two areas to shrink and no room for either, Yoga's rounding can give one a huge height.
  areaLargeText: { maxHeight: "40%" },
});
