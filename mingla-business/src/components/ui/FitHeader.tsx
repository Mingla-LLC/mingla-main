/**
 * #4931 — a screen's top row whose title is never cut.
 *
 * The title sits between the buttons while it fits there. When it does not (large
 * text, a longer language, a narrow phone) it takes a full line of its own under
 * them, where it may wrap between words. If its longest word is still wider than
 * the screen, the size stops at the largest that shows the whole word.
 *
 * It measures; it does not lean on the system's shrink-to-fit, which web lacks.
 */
import React, { useCallback, useEffect, useState } from "react";
import { StyleSheet, Text, View, useWindowDimensions, type LayoutChangeEvent, type TextStyle } from "react-native";

import { space } from "../../constants/designSystem";
import { LARGE_TEXT, balancedProps, balancedStyle } from "./balancedText";

export interface TitleSizes {
  /** The room between the buttons. */
  slot: number;
  /** The whole row. */
  full: number;
  /** The title on one line, at the reader's text size. */
  title: number;
  /** Its longest word at the plain size, before the reader's text size. */
  word: number;
}

/** Where the title goes, and how many times its plain size it may be. */
export function fitTitle(sizes: Partial<TitleSizes>, fontScale: number): { ownLine: boolean; cap: number | null } {
  const { slot, full, title, word } = sizes;
  // Not measured yet: large text starts on its own line, so it does not jump.
  const ownLine = slot === undefined || title === undefined ? fontScale >= LARGE_TEXT : title > slot;
  if (!ownLine || !full || !word) return { ownLine, cap: null };
  const most = Math.floor((full / word) * 100) / 100;
  return { ownLine, cap: fontScale > most ? most : null };
}

/** What a text measures, unseen: what `fitTitle` works from. */
function useFit(): { sizes: Partial<TitleSizes>; measure: (name: keyof TitleSizes) => (event: LayoutChangeEvent) => void } {
  const [sizes, setSizes] = useState<Partial<TitleSizes>>({});
  const measure = useCallback(
    (name: keyof TitleSizes) => (event: LayoutChangeEvent) => {
      const width = Math.ceil(event.nativeEvent.layout.width);
      setSizes((now) => (now[name] === width ? now : { ...now, [name]: width }));
    },
    [],
  );
  return { sizes, measure };
}

function Ruler({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <View
      style={styles.ruler}
      pointerEvents="none"
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={styles.long}>{children}</View>
    </View>
  );
}

const oneWordALine = (text: string): string => text.split(/\s+/).join("\n");

/** A line that wraps between words and never inside one: its size stops at the largest that shows its longest word whole. */
export function FitLine({ text, textStyle, onWord }: {
  text: string;
  textStyle: TextStyle & { fontSize: number };
  /** The width of its longest word, before the reader's text size. */
  onWord?: (width: number) => void;
}): React.ReactElement {
  const { fontScale } = useWindowDimensions();
  const { sizes, measure } = useFit();
  const { cap } = fitTitle({ ...sizes, slot: 0, title: 1 }, fontScale);
  const size = textStyle.fontSize * (cap ?? 1);
  const { word } = sizes;
  useEffect(() => {
    if (word !== undefined) onWord?.(word);
  }, [onWord, word]);
  return (
    <View style={styles.line} onLayout={measure("full")}>
      <Text
        key={cap === null ? "natural" : "capped"}
        allowFontScaling={cap === null}
        {...balancedProps}
        style={[textStyle, balancedStyle, cap !== null && { fontSize: size, lineHeight: Math.ceil(size * 1.35) }]}
      >
        {text}
      </Text>
      <Ruler>
        <Text style={[textStyle, styles.natural]} allowFontScaling={false} onLayout={measure("word")} testID="fit-title-word">
          {oneWordALine(text)}
        </Text>
      </Ruler>
    </View>
  );
}

export interface FitHeaderProps {
  title: string;
  titleStyle: TextStyle & { fontSize: number };
  align?: "left" | "center";
  left: React.ReactNode;
  right?: React.ReactNode;
}

export function FitHeader({ title, titleStyle, align = "left", left, right }: FitHeaderProps): React.ReactElement {
  const { fontScale } = useWindowDimensions();
  const { sizes, measure } = useFit();
  const { ownLine, cap } = fitTitle(sizes, fontScale);
  const size = titleStyle.fontSize * (cap ?? 1);
  const shown = (
    <Text
      key={cap === null ? "natural" : "capped"}
      accessibilityRole="header"
      allowFontScaling={cap === null}
      testID={cap === null ? "fit-title" : "fit-title-capped"}
      {...balancedProps}
      style={[
        titleStyle,
        balancedStyle,
        { textAlign: align },
        ownLine && { lineHeight: undefined },
        cap !== null && { fontSize: size, lineHeight: Math.ceil(size * 1.25) },
      ]}
    >
      {title}
    </Text>
  );
  return (
    <View style={styles.header}>
      <View style={styles.row} onLayout={measure("full")}>
        {left}
        <View style={styles.slot} onLayout={measure("slot")}>{ownLine ? null : shown}</View>
        {right}
      </View>
      {ownLine ? shown : null}
      <Ruler>
        <Text style={[titleStyle, styles.natural]} onLayout={measure("title")} testID="fit-title-line">{title}</Text>
        <Text style={[titleStyle, styles.natural]} allowFontScaling={false} onLayout={measure("word")} testID="fit-title-word">
          {oneWordALine(title)}
        </Text>
      </Ruler>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: space[4], paddingVertical: space[2], gap: space[1] },
  row: { flexDirection: "row", alignItems: "center", gap: space[3] },
  slot: { flex: 1, minWidth: 0 },
  // Takes no room and is never seen; long enough that nothing in it wraps.
  ruler: { position: "absolute", top: 0, left: 0, width: 1, height: 0, overflow: "hidden", opacity: 0 },
  long: { width: 4000, alignItems: "flex-start" },
  natural: { flex: 0 },
  line: { alignSelf: "stretch" },
});
