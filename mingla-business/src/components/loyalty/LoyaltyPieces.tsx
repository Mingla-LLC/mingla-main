/**
 * #5022 — pieces every host loyalty screen shares. Text here always wraps: a
 * reward's name, a guest's name or a sum is never cut short.
 */
import React, { useEffect, useRef, useState } from "react";
import { Animated, Image, PixelRatio, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type StyleProp, type ViewStyle } from "react-native";
import type { LoyaltyHostCard, LoyaltyHostProgram } from "@mingla/loyalty-contract";

import { color, radius, space, type } from "../../constants/designSystem";
import { LoyaltyRefusedError, loyaltyProblemWords } from "../../services/loyaltyHostService";
import { ProgramButton, ProgramEmpty, StatusTag, type StatusTagTone } from "../programs/ProgramKit";
import { PROGRAM_CARD_PADDING, PROGRAM_GUTTER } from "../programs/programLayout";
import { ProgramSheet } from "../programs/ProgramSheet";
import { GlassCard } from "../ui/GlassCard";
import { Icon, type IconName } from "../ui/Icon";
import { SheetScrollLayout } from "../ui/SheetScrollLayout";
import { nextToastEntryId, useToastStore } from "../ui/toastStore";
import { keepLastWords, wholeEnding } from "../ui/Words";
import { dealLine, kindName } from "./loyaltyWords";
import { growthThatFits, wordWidth } from "./wordFit";

export function sayDone(message: string): void {
  const id = nextToastEntryId();
  const { upsert, remove } = useToastStore.getState();
  const scale = Math.max(1, PixelRatio.getFontScale());
  upsert({ id, kind: "success", message: keepLastWords(message, 20 / scale, 24 / scale), onDismiss: () => remove(id) });
}

export const PROGRAM_ICON: Record<LoyaltyHostProgram["kind"], IconName> = { visits: "award", points: "star" };

/** Light brand colours get a shade so white words stay readable on them. */
function shadeFor(hex: string | null): number {
  const match = /^#([0-9a-f]{6})$/i.exec(hex ?? "");
  if (match === null) return 0;
  const value = parseInt(match[1], 16);
  const light = (0.299 * (value >> 16) + 0.587 * ((value >> 8) & 255) + 0.114 * (value & 255)) / 255;
  return light > 0.3 ? 0.6 : 0;
}

/** What guests see: the brand, and each program on the card. */
export function CardFace({ card }: { card: LoyaltyHostCard }): React.ReactElement {
  const shown = card.programs.filter((program) => program.stage !== "closed");
  const photo = card.look.photoUrl;
  const { width } = useWindowDimensions();
  return (
    <View
      style={[styles.face, card.look.color ? { backgroundColor: card.look.color } : null]}
      testID="loyalty-card-face"
    >
      {photo ? (
        <Image source={{ uri: photo }} style={StyleSheet.absoluteFill} resizeMode="cover" accessible={false} />
      ) : null}
      <View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: color.canvas, opacity: photo ? 0.66 : shadeFor(card.look.color) },
        ]}
      />
      <Text
        style={styles.faceName}
        accessibilityRole="header"
        maxFontSizeMultiplier={growthThatFits(card.brandName, type.h1.fontSize, width - 2 * PROGRAM_GUTTER - 2 * space[5] - 2)}
      >
        {card.brandName}
      </Text>
      {shown.length === 0 ? (
        <Text style={styles.faceDeal}>{wholeEnding("Your guests’ card. Add a program to fill it.")}</Text>
      ) : (
        shown.map((program, index) => (
          <View key={program.programId} style={[styles.faceProgram, index > 0 ? styles.faceLine : null]}>
            <FaceProgram program={program} />
          </View>
        ))
      )}
    </View>
  );
}

function FaceProgram({ program }: { program: LoyaltyHostProgram }): React.ReactElement {
  const { deal } = program;
  if (deal.kind === "visits") {
    const need = deal.visitsNeeded ?? 0;
    return (
      <>
        <View style={styles.faceHead}>
          <Text style={styles.faceKind}>Visits</Text>
          <Text style={styles.faceDeal}>{wholeEnding(dealLine(deal))}</Text>
        </View>
        <View style={styles.dots} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {Array.from({ length: need }, (_, index) => (
            <View key={index} style={styles.dot} />
          ))}
        </View>
      </>
    );
  }
  return (
    <>
      <View style={styles.faceHead}>
        <Text style={styles.faceKind}>0 points</Text>
        <Text style={styles.faceDeal}>{wholeEnding(dealLine(deal))}</Text>
      </View>
      <View style={styles.bar} />
    </>
  );
}

const wide = (text: string, size: number): number => wordWidth(text) * size;

const TILE_EDGES = 2 * space[4] + 2;

/**
 * Two tiles to a line, or one when a word or a sum wouldn't fit in half of it at
 * the reader's text size. Worked out from the words, so the first draw is right.
 * A sum wider than a whole line gets smaller: money never splits.
 */
export function StatGrid({ items }: { items: { value: string; label: string }[] }): React.ReactElement {
  const { width: screen, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const line = width > 0 ? width : Math.max(0, screen - 2 * PROGRAM_GUTTER);
  const long = (value: string): boolean => value.length > 8;
  const most = Math.max(
    ...items.map(({ value, label }) =>
      Math.max(
        long(value) ? 0 : wide(value, type.stat.fontSize * fontScale),
        ...label.split(" ").map((word) => wide(word, type.small.fontSize * fontScale)),
      ),
    ),
  );
  const single = most > (line - space[2]) / 2 - TILE_EDGES;
  const shrink = (value: string): object | null => {
    const by = (line - TILE_EDGES) / wide(value, type.stat.fontSize * fontScale);
    return by >= 1 ? null : { fontSize: type.stat.fontSize * by, lineHeight: type.stat.lineHeight * by };
  };
  return (
    <View style={styles.grid} onLayout={(event) => setWidth(event.nativeEvent.layout.width)} testID="loyalty-stats">
      {items.map((item) => {
        const alone = single || long(item.value);
        return (
          <GlassCard
            key={item.label}
            variant="base"
            radius="lg"
            padding={space[4]}
            // Side by side, both are as tall as the taller one.
            fillHeight={!alone}
            style={alone ? styles.gridWide : styles.gridCell}
          >
            <View accessible accessibilityLabel={`${item.label}: ${item.value}`}>
              <Text style={[styles.gridValue, shrink(item.value)]}>{item.value}</Text>
              <Text style={styles.gridLabel}>{wholeEnding(item.label, 14, 12)}</Text>
            </View>
          </GlassCard>
        );
      })}
    </View>
  );
}

/** The spinner belongs to a pull. Every other look is quiet, so the page never jumps. */
export function usePull(refetch: () => Promise<unknown>): { refreshing: boolean; onRefresh: () => void } {
  const [refreshing, setRefreshing] = useState(false);
  return {
    refreshing,
    onRefresh: () => {
      setRefreshing(true);
      void refetch().finally(() => setRefreshing(false));
    },
  };
}

/** The words of a row keep at least this much, before its value drops under them. */
const ROW_WORDS = 130;
/** Title, detail and value. */
const ROW_TEXTS = [type.row.fontSize, type.small.fontSize, type.row.fontSize];

export function Row({
  icon,
  leading,
  title,
  detail,
  value,
  tag,
  onPress,
  selected,
  danger = false,
  hint,
  testID,
}: {
  icon?: IconName;
  leading?: React.ReactNode;
  title: string;
  detail?: string | null;
  value?: string;
  tag?: { label: string; tone: StatusTagTone };
  onPress?: () => void;
  /** Turns the row into a tick box. */
  selected?: boolean;
  danger?: boolean;
  hint?: string;
  testID?: string;
}): React.ReactElement {
  const tick = selected !== undefined;
  const { width, fontScale } = useWindowDimensions();
  // Large text stops growing when its longest word fills the row: a name never splits.
  const beside = (tick ? 24 : leading || icon ? 40 : -space[3]) + (onPress && !tick ? 16 + space[3] : 0) + space[3];
  const room = width - 2 * (PROGRAM_GUTTER + PROGRAM_CARD_PADDING) - 2 - beside;
  const most = Math.min(...ROW_TEXTS.map((size, index) => growthThatFits([title, detail ?? "", value ?? ""][index], size, room)));
  const longest = Math.max(...`${title} ${detail ?? ""}`.split(/[\s-]/).map(wordWidth)) * type.row.fontSize * Math.min(fontScale, most);
  const body = (
    <View style={styles.row}>
      {tick ? (
        <View style={[styles.tick, selected ? styles.tickOn : null]}>
          {selected ? <Icon name="check" size={14} color={color.textOnSelected} /> : null}
        </View>
      ) : null}
      {leading ??
        (icon ? (
          <View style={styles.rowIcon}>
            <Icon name={icon} size={20} color={color.text1} />
          </View>
        ) : null)}
      <View style={styles.rowWords}>
        <View style={[styles.rowText, { flexBasis: Math.min(room, Math.max(ROW_WORDS, longest)) }]}>
          <Text style={[styles.rowTitle, danger ? styles.rowDanger : null]} maxFontSizeMultiplier={most}>
            {wholeEnding(title)}
          </Text>
          {detail ? (
            <Text style={styles.rowDetail} maxFontSizeMultiplier={most}>
              {wholeEnding(detail)}
            </Text>
          ) : null}
          {tag ? (
            <View style={styles.rowTag}>
              <StatusTag wrap label={tag.label} tone={tag.tone} />
            </View>
          ) : null}
        </View>
        {value ? (
          <Text style={styles.rowValue} maxFontSizeMultiplier={most}>
            {value}
          </Text>
        ) : null}
      </View>
      {onPress && !tick ? <Icon name="chevR" size={16} color={color.text3} /> : null}
    </View>
  );
  if (!onPress) return <View testID={testID}>{body}</View>;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole={tick ? "checkbox" : "button"}
      accessibilityState={tick ? { checked: selected } : undefined}
      accessibilityLabel={[title, detail, value, tag?.label].filter(Boolean).join(", ")}
      accessibilityHint={hint}
      testID={testID}
      style={({ pressed }) => (pressed ? styles.pressed : null)}
    >
      {body}
    </Pressable>
  );
}

const NOTE = {
  plain: { background: color.fill.tile, words: color.text2, icon: null },
  warn: { background: color.warningTint, words: color.warningText, icon: "flag" },
  stop: { background: color.errorTint, words: color.errorText, icon: "flag" },
  good: { background: color.successTint, words: color.successText, icon: "check" },
} as const;

export function Note({
  tone = "plain",
  children,
  action,
  testID,
}: {
  tone?: keyof typeof NOTE;
  children: string;
  action?: React.ReactNode;
  testID?: string;
}): React.ReactElement {
  const look = NOTE[tone];
  return (
    <View
      style={[styles.note, { backgroundColor: look.background }]}
      testID={testID}
    >
      <View style={styles.noteLine}>
        {look.icon ? <Icon name={look.icon} size={18} color={look.words} /> : null}
        <Text
          style={[styles.noteWords, { color: look.words }]}
          accessibilityLiveRegion={tone === "plain" ? "none" : "polite"}
        >
          {wholeEnding(children)}
        </Text>
      </View>
      {action ?? null}
    </View>
  );
}

/** The most of the screen a problem may take above the page's own button. */
const PINNED_MOST = 0.4;

/**
 * A problem said above the page's pinned button. At the largest text it scrolls
 * by itself, so it never covers the page it is about.
 */
export function PinnedNote({ children }: { children: React.ReactNode }): React.ReactElement {
  const { height } = useWindowDimensions();
  return (
    <MoreScroll style={{ maxHeight: Math.round(height * PINNED_MOST) }} testID="loyalty-pinned-note">
      {children}
    </MoreScroll>
  );
}

/** The bar stops short of round corners. */
const BAR_ENDS = 8;

/** A scroller whose bar stays while there is more: an iPhone's own shows only during a scroll. */
function MoreScroll({
  children,
  style,
  contentStyle,
  topWhen,
  testID,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  /** Back to the top when this changes: there is something new to read there. */
  topWhen?: unknown;
  testID: string;
}): React.ReactElement {
  const scroller = useRef<ScrollView>(null);
  const [size, setSize] = useState({ view: 0, all: 0 });
  const at = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    scroller.current?.scrollTo?.({ y: 0, animated: false });
  }, [topWhen]);
  const over = size.view > 0 ? size.all - size.view : 0;
  const bar = over > 1 ? Math.max(24, (size.view * size.view) / size.all - 2 * BAR_ENDS) : 0;
  return (
    <View style={[styles.more, style]}>
      <ScrollView
        ref={scroller}
        style={styles.moreScroll}
        contentContainerStyle={contentStyle}
        alwaysBounceVertical={false}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={16}
        onScroll={({ nativeEvent }) => at.setValue(nativeEvent.contentOffset.y)}
        onLayout={({ nativeEvent: { layout } }) => setSize((was) => ({ ...was, view: layout.height }))}
        onContentSizeChange={(_, all) => setSize((was) => ({ ...was, all }))}
        testID={testID}
      >
        {children}
      </ScrollView>
      {bar > 0 ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.moreBar,
            {
              height: bar,
              transform: [
                { translateY: at.interpolate({ inputRange: [0, over], outputRange: [BAR_ENDS, size.view - bar - BAR_ENDS], extrapolate: "clamp" }) },
              ],
            },
          ]}
          testID={`${testID}-more`}
        />
      ) : null}
    </View>
  );
}

/** A screen that couldn't load: the server's words, and Try again when trying can help. */
export function Problem({ error, retry }: { error: unknown; retry: () => void }): React.ReactElement {
  const refused = error instanceof LoyaltyRefusedError;
  const final = refused && ["off", "not_allowed", "not_available", "not_signed_in", "too_late"].includes(error.code);
  return (
    <ProgramEmpty
      icon={final ? "award" : "wifiOff"}
      title={final ? "Nothing to show here" : "This didn’t load"}
      body={keepLastWords(loyaltyProblemWords(error), 14)}
      action={final ? undefined : <ProgramButton wrapLabel label="Try again" onPress={retry} testID="loyalty-retry" />}
    />
  );
}

const LARGE_TEXT = 1.3;
const SHORT_PHONE = 750;
/** From here a sheet needs the whole screen to show more than its title. */
const LARGEST_TEXT = 2;
/** A sheet's title is large already, so it grows less than the words under it. */
const TITLE_GROWTH = 1.8;

/** A program sheet: words and fields scroll, buttons stay put. */
export function LoyaltySheet({
  visible,
  onClose,
  title,
  children,
  footer,
  typing = false,
  tall = false,
  short = false,
  topWhen,
  testID,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  footer: React.ReactNode;
  typing?: boolean;
  tall?: boolean;
  /** A question and its buttons, nothing to fill in. */
  short?: boolean;
  /** Back to the top when this changes. */
  topWhen?: unknown;
  testID?: string;
}): React.ReactElement {
  const { width, height, fontScale } = useWindowDimensions();
  // With the keyboard up there may be no room for the buttons and the field
  // above them. The field is what's being used, so the buttons scroll with it.
  const tight = typing && (fontScale > LARGE_TEXT || (!tall && height < SHORT_PHONE));
  const words = (
    <>
      <Text
        style={styles.sheetTitle}
        accessibilityRole="header"
        maxFontSizeMultiplier={Math.min(TITLE_GROWTH, growthThatFits(title, type.h1.fontSize, width - 2 * space[5]))}
      >
        {wholeEnding(title, 14)}
      </Text>
      {children}
    </>
  );
  return (
    <ProgramSheet
      visible={visible}
      onClose={onClose}
      snapPoint={tall || fontScale >= LARGEST_TEXT ? "full" : short ? 0.55 : 0.75}
    >
      {typing ? (
        <SheetScrollLayout footer={tight ? undefined : footer} keyboardAware testID={testID}>
          {words}
          {tight ? <View style={styles.sheetButtons}>{footer}</View> : null}
        </SheetScrollLayout>
      ) : (
        <View style={styles.sheet} testID={testID}>
          <MoreScroll style={styles.sheet} contentStyle={styles.sheetWords} topWhen={topWhen} testID={`${testID ?? "loyalty-sheet"}-scroll`}>
            {words}
          </MoreScroll>
          <View style={styles.sheetFoot}>{footer}</View>
        </View>
      )}
    </ProgramSheet>
  );
}

export const programTitle = (program: LoyaltyHostProgram): string => kindName(program.kind);

export const loyaltyText = StyleSheet.create({
  body: { ...type.body, color: color.text1 },
  soft: { ...type.small, color: color.text2 },
  strong: { ...type.row, color: color.text1 },
  label: { ...type.small, color: color.text2 },
  error: { ...type.caption, color: color.errorText },
});

const styles = StyleSheet.create({
  face: {
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: color.line,
    overflow: "hidden",
    padding: space[5],
    gap: space[3],
    backgroundColor: color.card3,
  },
  faceName: { ...type.h1, color: color.textOnPhoto },
  faceProgram: { gap: space[2] },
  faceLine: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.fill.pager, paddingTop: space[3] },
  faceHead: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", columnGap: space[3], rowGap: 2 },
  faceKind: { ...type.row, color: color.textOnPhoto },
  faceDeal: { ...type.small, color: color.textOnPhoto2, flexShrink: 1 },
  dots: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  dot: { width: 18, height: 18, borderRadius: radius.full, borderWidth: 1.5, borderColor: color.textOnPhoto2 },
  /** Empty, like the dots: a filled one would say the card is full. */
  bar: { height: 10, borderRadius: radius.full, borderWidth: 1.5, borderColor: color.textOnPhoto2 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  gridCell: { flexGrow: 1, flexShrink: 1, flexBasis: "46%", minWidth: 128 },
  /** A long sum gets a line to itself, so its digits never break apart. */
  gridWide: { flexGrow: 1, flexBasis: "100%" },
  gridValue: { ...type.stat, color: color.text1, fontVariant: ["tabular-nums"] },
  gridLabel: { ...type.small, color: color.text2 },
  row: { flexDirection: "row", alignItems: "center", gap: space[3], paddingVertical: space[3], minHeight: 56 },
  rowIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.fill.tile,
  },
  /**
   * The value drops under the words when there isn't room for both. The words
   * must not shrink: a phone reads "grows and shrinks" on the only such child of
   * a row as "starts from nothing", and squeezes it instead of wrapping the row.
   */
  rowWords: { flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space[3], rowGap: 2 },
  rowText: { flexGrow: 1, maxWidth: "100%", gap: 2 },
  rowTitle: { ...type.row, color: color.text1 },
  rowDanger: { color: color.errorText },
  rowDetail: { ...type.small, color: color.text2 },
  rowTag: { flexDirection: "row", paddingTop: 4 },
  rowValue: { ...type.row, color: color.text1 },
  tick: {
    width: 24,
    height: 24,
    borderRadius: radius.xs,
    borderWidth: 1.5,
    borderColor: color.controlOutline,
    alignItems: "center",
    justifyContent: "center",
  },
  tickOn: { backgroundColor: color.paper, borderColor: color.paper },
  pressed: { opacity: 0.85 },
  note: { borderRadius: radius.md, padding: space[4], gap: space[3] },
  noteLine: { flexDirection: "row", gap: space[2], alignItems: "flex-start" },
  noteWords: { ...type.small, flex: 1 },
  more: { flexShrink: 1 },
  moreScroll: { flexGrow: 0, flexShrink: 1 },
  moreBar: { position: "absolute", top: 0, right: 2, width: 4, borderRadius: 2, backgroundColor: color.lineStrong },
  sheet: { flex: 1 },
  sheetWords: { paddingTop: space[1], paddingBottom: space[4], gap: space[3] },
  sheetFoot: { paddingTop: space[3], gap: space[2], borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line },
  sheetTitle: { ...type.h1, color: color.text1 },
  sheetButtons: { gap: space[2], paddingTop: space[2] },
});
