/**
 * Issue #5022: a row with words on one side and an amount or a control on the other.
 *
 * At ordinary text it is a plain row in the caller's own styles. With larger text
 * the row stacks: the words get the whole line and the amount or control goes under
 * them, with the picture before and the arrow after kept outside.
 *
 * The first draw is the only draw. Nothing here is measured or kept: a phone can
 * hold on to the box of an earlier, narrower draw and drop the words that don't fit it.
 */
import { Children, cloneElement, type ComponentType, type ReactElement, type ReactNode } from "react";
import { type StyleProp, StyleSheet, Text, type TextProps, type TextStyle, useWindowDimensions, View, type ViewProps, type ViewStyle } from "react-native";

import { wordCap } from "./wordCap";

/** Text larger than this stacks every row. */
export const ROW_STACKS_ABOVE = 1.25;
/** What a picture or an arrow takes from the line, its gap included. */
const BESIDE = 44;

export type WordRowProps = Omit<ViewProps, "children" | "style"> & {
  /** The words first, then the amount or control. */
  children?: ReactNode;
  /** A Pressable's style may be a function of its state. */
  style?: StyleProp<ViewStyle> | ((state: { pressed: boolean }) => StyleProp<ViewStyle>);
  /** What the row is, when it isn't a View: a Pressable. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  as?: ComponentType<any>;
  /** The picture before the words. */
  before?: ReactNode;
  /** The arrow at the end. */
  after?: ReactNode;
  /** Known before the draw: the words need the whole line at any size. */
  stacked?: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [prop: string]: any;
};

const over = (style: unknown, more: object): unknown =>
  typeof style === "function" ? (state: unknown) => [styles.gap, style(state), more] : [styles.gap, style, more];

const wordsOf = (children: ReactNode): string =>
  Children.toArray(children).filter((part) => typeof part === "string" || typeof part === "number").join("");

const capOf = ({ children, style }: TextProps, screen: number, beside: number): number | undefined =>
  wordCap(wordsOf(children), (StyleSheet.flatten(style) as TextStyle | undefined)?.fontSize ?? 14, screen, beside);

/** Words inside a WordRow's own column: in larger text every line shows and a word is never broken. */
export function RowText({ beside = 0, ...props }: TextProps & { beside?: number }): ReactElement {
  const { width, fontScale } = useWindowDimensions();
  return fontScale > ROW_STACKS_ABOVE
    ? <Text {...props} style={[props.style, styles.words]} numberOfLines={undefined} maxFontSizeMultiplier={capOf(props, width, beside)} />
    : <Text {...props} />;
}

export function WordRow({ children, style, as: Box = View, before, after, stacked, ...props }: WordRowProps): ReactElement {
  const { width, fontScale } = useWindowDimensions();
  if (!stacked && fontScale <= ROW_STACKS_ABOVE) return <Box {...props} style={style}>{before}{children}{after}</Box>;

  const beside = (before ? BESIDE : 0) + (after ? BESIDE : 0);
  const lines = Children.toArray(children).map((one, index) => {
    const part = one as ReactElement<{ style?: unknown; children?: ReactNode }>;
    if (part.type === Text || part.type === RowText) {
      const more = part.type === Text ? { numberOfLines: undefined, maxFontSizeMultiplier: capOf(part.props as TextProps, width, beside) } : { beside };
      return cloneElement(part, { style: [part.props.style, styles.line, styles.words], ...more } as object);
    }
    // A control keeps its own shape under the words.
    if (part.type !== View) return <View key={part.key} style={[styles.line, index > 0 && styles.start]}>{part}</View>;
    const sideBySide = (StyleSheet.flatten(part.props.style) as TextStyle | undefined)?.flexDirection === "row";
    return cloneElement(part, { style: [part.props.style, styles.line, index > 0 && (sideBySide ? styles.own : styles.start)] });
  });
  const column = before || after
    ? <>{before}<View style={styles.beside}>{lines}</View>{after}</>
    : lines;
  return <Box {...props} style={over(style, before || after ? styles.row : styles.column)}>{column}</Box>;
}

const styles = StyleSheet.create({
  // Unless the row has its own.
  gap: { rowGap: 2 },
  row: { flexWrap: "nowrap" },
  beside: { flex: 1, minWidth: 0, rowGap: 2 },
  column: { flexDirection: "column", flexWrap: "nowrap", alignItems: "stretch", justifyContent: "flex-start", gap: undefined, columnGap: undefined },
  // A row's own shares mean something else in a column: there they would flatten the line.
  line: { flex: undefined, flexGrow: 0, flexShrink: 0, flexBasis: "auto", minWidth: 0, maxWidth: "100%", width: undefined, alignSelf: "stretch", marginLeft: 0, marginRight: 0 },
  words: { textAlign: "left" },
  start: { alignItems: "flex-start" },
  own: { alignSelf: "flex-start" },
});
