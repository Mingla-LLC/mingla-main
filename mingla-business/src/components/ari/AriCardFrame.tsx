/**
 * #4599 one card ("text first, one card") — the canonical Ari card frame for
 * the older cards that still draw their own body (ResponseCard tool rows,
 * ClarifyingCard, MultiSelectPrompt): card surface, 1 px hairline, radius 16,
 * no glass, no blur, no tint. Colours come from the Ari theme.
 */
import React from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { ariCardTokens, useAriTheme } from "./ariTheme";

export const AriCardFrame: React.FC<{
  style?: StyleProp<ViewStyle>;
  testID?: string;
  children: React.ReactNode;
}> = ({ style, testID = "ari-card-frame", children }) => {
  const theme = useAriTheme();
  return (
    <View
      testID={testID}
      style={[
        styles.frame,
        { backgroundColor: theme.card, borderColor: theme.line },
        style,
      ]}
    >
      {children}
    </View>
  );
};

const styles = StyleSheet.create({
  frame: {
    borderRadius: ariCardTokens.radius,
    borderWidth: ariCardTokens.hairline,
    overflow: "hidden",
  },
});
