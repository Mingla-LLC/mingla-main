/**
 * #5022: the letters that stand for a person or a brand inside a small fixed
 * picture. The picture doesn't grow with the phone's text size, so they don't
 * either, or they would be cut off. The name is always written beside it.
 */
import React from "react";
import { Text, type TextProps } from "react-native";

export function AvatarLetters(props: TextProps): React.ReactElement {
  return <Text {...props} maxFontSizeMultiplier={1} />;
}
