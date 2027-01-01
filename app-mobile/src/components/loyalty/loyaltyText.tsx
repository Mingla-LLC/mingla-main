/**
 * #5022 — every word on the loyalty screens goes through here, so four things
 * hold in all 29 languages and at any text size:
 * - A sentence never ends in one or two stray words (the phone's own balancing,
 *   helped by keeping the last words together).
 * - A word that fits on a line of its own is never split: very large text stops
 *   growing where the longest word would no longer fit.
 * - Every line starts on the same side. The app lays all languages out left to
 *   right unless an Arabic or Hebrew phone mirrors the whole screen, and "left"
 *   mirrors with it; without it Android picks a side per line, by its first letter.
 * - The last line is always drawn: see `LastLineRoom`.
 */
import React from "react";
import {
  Platform,
  StyleSheet,
  Text,
  useWindowDimensions,
  type TextProps,
  type TextStyle,
} from "react-native";

import { keepLastWords, widestWordEm } from "../../utils/loyaltyModel";

/** The page's margins plus a box's own padding, on both sides. Words with less, beside a button or a switch, say so with `room`. */
const INSETS = 76;
/** Headings are big already, so they grow a little: more only to stay larger than the words under them. */
const HEADING_SIZE = 24;
const HEADING_GROWTH = 1.2;
/** A little over the largest words a heading stands on (17). */
const OVER_BODY = 18;

/**
 * On an iPhone the words are laid out again inside the space measured for them,
 * and a last line that doesn't fit there is not drawn at all. That space is a
 * difference of two positions in thirds of a point, kept in short decimals, so at
 * some places on a page it comes out a hair (0.0001) too small, in any language.
 * One empty line a point tall under the words is what falls off instead.
 */
const LastLineRoom = (): React.ReactElement => <Text allowFontScaling={false} style={styles.lastLineRoom}>{"\n\u200b"}</Text>;

export function LoyaltyText({ children, style, maxFontSizeMultiplier, room: given, ...props }: TextProps & {
  /** How wide the words' own space is, when it isn't a whole box. */
  room?: number;
}): React.ReactElement {
  const { width, fontScale } = useWindowDimensions();
  const flat: TextStyle = StyleSheet.flatten(style) ?? {};
  const size = flat.fontSize ?? 15;
  const parts = React.Children.toArray(children);
  const words = parts.every((part) => typeof part === "string" || typeof part === "number")
    ? parts.join("")
    : null;
  const room = given ?? Math.max(120, width - INSETS);
  const fits = room / (size * Math.max(1, widestWordEm(words ?? "")));
  // A row beside a button or an amount knows better how much room there is.
  const most = Math.max(1, Math.min(maxFontSizeMultiplier ?? Infinity, size >= HEADING_SIZE ? Math.min(Math.max(HEADING_GROWTH, (OVER_BODY * fontScale) / size), fits) : fits));
  const lineChars = room / (size * Math.min(fontScale, most) * 0.5);
  const shown = words === null ? null : keepLastWords(words, lineChars, given !== undefined);
  const spare = Platform.OS === "ios" && words !== "" && !props.numberOfLines;
  return (
    <Text
      // Spoken without the invisible marks that keep words together, or the line under them.
      accessibilityLabel={shown !== words || spare ? (words ?? undefined) : undefined}
      lineBreakStrategyIOS="standard"
      textBreakStrategy="balanced"
      maxFontSizeMultiplier={most}
      {...props}
      style={[styles.start, style]}
    >
      {spare ? [...(shown === null ? parts : [shown]), <LastLineRoom key="room" />] : (shown ?? children)}
    </Text>
  );
}

const styles = StyleSheet.create({
  start: { textAlign: "left" },
  lastLineRoom: { fontSize: 1, lineHeight: 1 },
});
