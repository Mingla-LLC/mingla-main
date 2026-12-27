/**
 * Issue #5022: WordRow.tsx's rule on the web, where the browser itself knows a
 * text's longest word. Every visitor downloads this first, so it stays small.
 */
import { Children, cloneElement, createElement, type ReactElement } from "react";
import { View } from "react-native";

import type { WordRowProps } from "./WordRow";

const ROW = { flexDirection: "row" };
/** The line keeps the row's own gap and lining up. */
const LINE = { flexDirection: "row", flex: 1, flexWrap: "wrap", minWidth: 0, alignItems: "inherit", justifyContent: "inherit", columnGap: "inherit" } as object;
const WHOLE = { minWidth: "min-content", maxWidth: "100%" };
const over = (style: unknown, more: unknown): any => typeof style === "function" ? (state: unknown) => [style(state), more] : [style, more];

export function WordRow(props: WordRowProps): ReactElement {
  const parts = Children.toArray(props.children) as ReactElement<WordRowProps>[];
  return createElement(
    props.as ?? View,
    { ...props, style: over(props.style, ROW) } as object,
    props.before,
    createElement(View, { style: LINE }, ...parts.map((one) => cloneElement(one, { style: over(one.props.style, WHOLE) }))),
    props.after,
  );
}
