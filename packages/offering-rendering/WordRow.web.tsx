/** Issue #5022: WordRow.tsx's rule on the web, where the browser itself knows a text's longest word. */
import React from "react";
import { StyleSheet, View } from "react-native";

import type { WordRowProps } from "./WordRow";

const ROW = { flexDirection: "row" };
const WHOLE = { maxWidth: "100%" };
const WORDS = { minWidth: "min-content", ...WHOLE };
const over = (style: unknown, more: unknown): any => typeof style === "function" ? (state: unknown) => [style(state), more] : [style, more];

export function WordRow({ children, style, as: Box = View, before, after, ...props }: WordRowProps): React.ReactElement {
  const [words, ...beside] = React.Children.toArray(children) as React.ReactElement<WordRowProps>[];
  const boxed = Box !== View || before || after;
  const { alignItems, columnGap, gap } = StyleSheet.flatten(typeof style === "function" ? style({ pressed: false }) : style) ?? {};
  const line = (
    <View {...(boxed ? null : props)} style={[boxed ? { flex: 1, minWidth: 0, alignItems, columnGap: columnGap ?? gap } : style, ROW, { flexWrap: "wrap" }] as any}>
      {words && React.cloneElement(words, { style: over(words.props.style, WORDS) })}
      {beside.map((one) => (one.props?.style ? React.cloneElement(one, { style: over(one.props.style, WHOLE) }) : one))}
    </View>
  );
  return boxed ? <Box {...props} style={over(style, ROW)}>{before}{line}{after}</Box> : line;
}
