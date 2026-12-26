/** #5022 — sentences whose last word is never left alone on a line. */
import React from "react";
import { PixelRatio, Platform, Text, type TextProps } from "react-native";

import { keepLastWords, lastWordsStart } from "../../utils/keepLastWords";

/**
 * The last few words as one piece, up to `most` letters. On the web that piece
 * still wraps between its words when it is wider than the box, and the last two
 * short ones then stay together. A phone would break it inside a word instead,
 * so there larger text holds fewer words together.
 */
export function wholeEnding(text: string, most = 20, shortest = Platform.OS === "web" ? 12 : 24): React.ReactNode {
  if (Platform.OS !== "web") {
    const scale = Math.max(1, PixelRatio.getFontScale());
    return keepLastWords(text, most / scale, shortest / scale);
  }
  const start = lastWordsStart(text, most, shortest);
  if (start === text.length) return text;
  const last = lastWordsStart(text, 12, shortest);
  return (
    <>
      {text.slice(0, start)}
      {last > start && last < text.length
        ? React.createElement("span", { style: PIECE }, text.slice(start, last), React.createElement("span", { style: PIECE }, text.slice(last)))
        : React.createElement("span", { style: PIECE }, text.slice(start))}
    </>
  );
}

const PIECE = { display: "inline-block" };

export function Words({ children, ...rest }: TextProps): React.ReactElement {
  const parts = React.Children.toArray(children);
  const plain = parts.every((part) => typeof part === "string" || typeof part === "number");
  return <Text {...rest}>{plain ? wholeEnding(parts.join("")) : children}</Text>;
}
