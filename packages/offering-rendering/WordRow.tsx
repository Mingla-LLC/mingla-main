/**
 * Issue #5022: the one rule for words beside an amount or a control.
 *
 * The first child is the words; the rest are what sits beside them. The words
 * are never narrower than their longest word at the phone's text size: when
 * there isn't room, what's beside them goes on the next line. A word too long
 * for a whole line stops growing there, so nothing is broken in two or cut.
 *
 * A phone ignores the starting width of a row's only child that both grows and
 * shrinks, and lets it squeeze to a letter a line. So the words never shrink.
 *
 * An icon before the row or an arrow after it stays outside, in a plain row.
 * WordRow.web.tsx asks the browser for the same thing.
 */
import React, { useState } from "react";
import { type LayoutChangeEvent, type PressableProps, type StyleProp, StyleSheet, type TextStyle, useWindowDimensions, View, type ViewStyle } from "react-native";

import { growthThatFits, longestWord, wordWidth } from "./wordFit";

/** Longer words than this keep at least this much, in letters' sizes, so a name isn't one word a line. */
const COMFORT = 8;
/** What a screen keeps clear on both sides, until the row is measured. */
const MARGINS = 64;

type Node = React.ReactNode;
type Kids = Node | ((state: unknown) => Node);
type Props = { children?: Kids; style?: unknown; size?: unknown; maxFontSizeMultiplier?: number | null };

const flat = (style: unknown): TextStyle =>
  StyleSheet.flatten((typeof style === "function" ? style({ pressed: false }) : style) as TextStyle) ?? {};
/** The child's own style with `more` on top, also when it is one that answers to being pressed. */
const over = (style: unknown, more: unknown): unknown =>
  typeof style === "function" ? (state: unknown) => [style(state), more] : [style, more];

const kidsOf = (node: React.ReactElement<Props>, state: unknown = { pressed: false }): Node => {
  const kids = typeof node.props.children === "function" ? node.props.children(state) : node.props.children;
  return React.isValidElement<Props>(kids) && kids.type === React.Fragment ? kidsOf(kids) : kids;
};
const px = (...sizes: unknown[]): number => {
  const first = sizes.find((size) => size !== undefined && size !== null);
  return typeof first === "number" ? first : 0;
};
const sides = (style: TextStyle): number =>
  px(style.paddingLeft, style.paddingHorizontal, style.padding) + px(style.paddingRight, style.paddingHorizontal, style.padding);

function wordsIn(node: Node): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(wordsIn).join("");
  return React.isValidElement<Props>(node) ? wordsIn(kidsOf(node)) : "";
}

const hasWords = (node: Node): boolean =>
  typeof node === "string" || typeof node === "number" ||
  (Array.isArray(node) ? node.some(hasWords) : React.isValidElement<Props>(node) && node.type === React.Fragment && hasWords(kidsOf(node)));

/** Caps every text at the size where its longest word fills `room`, and says how much room the words need. */
function fit(node: Node, room: number, scale: number): { node: Node; width: number } {
  if (Array.isArray(node)) {
    const each = node.map((one) => fit(one, room, scale));
    return { node: each.map((one) => one.node), width: Math.max(0, ...each.map((one) => one.width)) };
  }
  if (!React.isValidElement<Props>(node)) return { node, width: 0 };
  const kids = kidsOf(node);
  const style = flat(node.props.style);
  if (kids === undefined || kids === null) return { node, width: 0 };
  if (hasWords(kids)) {
    const raw = wordsIn(kids);
    const text = style.textTransform === "uppercase" ? raw.toUpperCase() : raw;
    const size = (style.fontSize ?? 14) + (style.letterSpacing ?? 0) / 0.62;
    const most = Math.min(growthThatFits(text, size, room), node.props.maxFontSizeMultiplier ?? Infinity);
    return {
      node: React.cloneElement(node, { maxFontSizeMultiplier: most }),
      width: Math.max(longestWord(text), Math.min(COMFORT, wordWidth(text))) * size * Math.min(scale, most),
    };
  }
  // What stands beside the words inside the same box takes its own room: an icon, a photo, a gap.
  const inRow = style.flexDirection === "row" && Array.isArray(kids)
    ? React.Children.toArray(kids).reduce<number>((sum, one, index) => {
      const props = React.isValidElement<Props>(one) ? one.props : {};
      return sum + px(flat(props.style).width, props.size) + (index > 0 ? px(style.columnGap, style.gap) : 0);
    }, 0)
    : 0;
  const taken = sides(style) + inRow;
  const inside = (state?: unknown) => fit(kidsOf(node, state), room - taken, scale);
  const now = inside();
  const next = typeof node.props.children === "function" ? (state: unknown) => inside(state).node : now.node;
  return {
    node: Array.isArray(next) ? React.cloneElement(node, undefined, ...next) : React.cloneElement(node, undefined, next as Node),
    width: now.width === 0 ? 0 : now.width + taken,
  };
}

export interface WordRowProps extends Omit<PressableProps, "children" | "style"> {
  children?: Node;
  style?: StyleProp<ViewStyle> | ((state: { pressed: boolean }) => StyleProp<ViewStyle>);
  /** What the whole row is, when it isn't a plain box: Pressable. */
  as?: React.ElementType;
  /** An icon or a photo of a fixed size, before everything. */
  before?: Node;
  /** An arrow or a small control that always stays at the end. */
  after?: Node;
}

export function WordRow({ children, style, onLayout, as, before, after, ...props }: WordRowProps): React.ReactElement {
  const { width: screen, fontScale } = useWindowDimensions();
  const [measured, setMeasured] = useState(0);
  const own = flat(style);
  const boxed = Boolean(as || before || after);
  const Box = as ?? View;
  const room = Math.max(80, (measured || screen - MARGINS) - (boxed ? 0 : sides(own)));
  const [words, ...beside] = (React.Children.toArray(children) as Node[]).map((child) => {
    const { node, width } = fit(child, room, fontScale);
    return { child: node as React.ReactElement<Props>, width };
  });
  const kept = flat(words?.child.props.style);
  const grows = Number(kept.flexGrow ?? kept.flex ?? 0) > 0 || own.justifyContent === "space-between";
  const line = (
    <View
      {...(boxed ? null : props)}
      onLayout={(event: LayoutChangeEvent) => {
        setMeasured(event.nativeEvent.layout.width);
        if (!boxed) onLayout?.(event);
      }}
      style={[{ rowGap: 2 }, boxed ? { flex: 1, minWidth: 0, columnGap: own.columnGap ?? own.gap, alignItems: own.alignItems } : (style as ViewStyle), styles.wrap]}
    >
      {words && React.cloneElement(words.child, {
        style: over(words.child.props.style, [
          styles.whole,
          grows
            ? { flexGrow: 1, flexBasis: Math.min(room, Math.ceil(Math.max(words.width || COMFORT * 16 * fontScale, px(kept.flexBasis)))) }
            : { flexGrow: 0, flexBasis: "auto" },
        ]),
      })}
      {beside.map(({ child }) =>
        // A control keeps its own shape; plain text and boxes may fill the line, never more.
        React.isValidElement(child) && typeof child.props.style === "object"
          ? React.cloneElement(child, { style: over(child.props.style, styles.whole) })
          : child
      )}
    </View>
  );
  return boxed ? <Box {...props} onLayout={onLayout} style={over(style, styles.row)}>{before}{line}{after}</Box> : line;
}

const styles = StyleSheet.create({
  row: { flexDirection: "row" },
  wrap: { flexDirection: "row", flexWrap: "wrap" },
  whole: { flexShrink: 0, minWidth: 0, maxWidth: "100%" },
});
