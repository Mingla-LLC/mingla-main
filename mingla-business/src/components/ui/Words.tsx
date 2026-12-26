/** #5022 — sentences whose last word is never left alone on a line. */
import React from "react";
import { PixelRatio, Platform, Text, type TextProps } from "react-native";

/** Where the last few short words of a sentence start: up to `most` letters, so width decides, not the language. Text under `shortest` is left alone. */
export function lastWordsStart(text: string, most = 20, shortest = 24): number {
  if (text.length < shortest) return text.length;
  const words = text.split(" ");
  let tail = (words.pop() as string).length;
  let joined = 1;
  while (words.length > 1 && tail < 12 && tail + words[words.length - 1].length < most) {
    tail += (words.pop() as string).length + 1;
    joined += 1;
  }
  return joined === 1 ? text.length : text.length - tail;
}

/**
 * A sentence that wraps never leaves a scrap alone on its last line: its last
 * few short words hold together.
 */
export function keepLastWords(text: string, most = 20, shortest = 24): string {
  const start = Math.min(lastWordsStart(text, most, shortest), text.lastIndexOf(" ") + 1);
  const ending = text.slice(start).replace(/ /g, "\u00a0").replace(/\bcheck-in/g, "check\u2011in");
  return text.length < shortest ? text : text.slice(0, start) + ending;
}

const PIECE = { display: "inline-block" };
const piece = (...words: React.ReactNode[]): React.ReactNode => React.createElement("span", { style: PIECE }, ...words);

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
      {last > start && last < text.length ? piece(text.slice(start, last), piece(text.slice(last))) : piece(text.slice(start))}
    </>
  );
}

type Word = string | number;

/** Text made only of words: its last few hold together. */
export function Words(props: Omit<TextProps, "children"> & { children: Word | Word[] }): React.ReactElement {
  return <Text {...props}>{wholeEnding([props.children].flat().join(""))}</Text>;
}
