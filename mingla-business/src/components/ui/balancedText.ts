/**
 * #4931 — how short text breaks over lines, so no word is left alone on the last
 * one. Each platform has its own setting; where a browser or system has none, the
 * text wraps as usual. Never a manual line break.
 */
import { Platform, type TextProps, type TextStyle } from "react-native";

// `text-wrap` is a browser style React Native has no name for.
const webWrap = (value: "balance" | "pretty"): TextStyle | null =>
  Platform.OS === "web" ? ({ textWrap: value } as TextStyle) : null;

/** Titles, labels and short lines: lines of about the same length. */
export const balancedStyle = webWrap("balance");
/** Longer text: only the last line is looked after. */
export const prettyStyle = webWrap("pretty");
export const balancedProps: Pick<TextProps, "lineBreakStrategyIOS" | "textBreakStrategy"> =
  Platform.OS === "web" ? {} : { lineBreakStrategyIOS: "push-out", textBreakStrategy: "balanced" };
