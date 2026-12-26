/**
 * #5022 — pieces every host loyalty screen shares. Text here always wraps: a
 * reward's name, a guest's name or a sum is never cut short.
 */
import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { LoyaltyHostCard, LoyaltyHostProgram } from "@mingla/loyalty-contract";

import { color, radius, space, type } from "../../constants/designSystem";
import { LoyaltyRefusedError, loyaltyProblemWords } from "../../services/loyaltyHostService";
import { ProgramButton, ProgramEmpty, StatusTag, type StatusTagTone } from "../programs/ProgramKit";
import { PROGRAM_GUTTER } from "../programs/programLayout";
import { ProgramSheet } from "../programs/ProgramSheet";
import { GlassCard } from "../ui/GlassCard";
import { Icon, type IconName } from "../ui/Icon";
import { SheetScrollLayout } from "../ui/SheetScrollLayout";
import { nextToastEntryId, useToastStore } from "../ui/toastStore";
import { keepLastWords, wholeEnding } from "../ui/Words";
import { dealLine, kindName } from "./loyaltyWords";

export function sayDone(message: string): void {
  const id = nextToastEntryId();
  const { upsert, remove } = useToastStore.getState();
  upsert({ id, kind: "success", message, onDismiss: () => remove(id) });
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
      <Text style={styles.faceName} accessibilityRole="header">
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

/** Letters and numbers as shares of their size: rounded up, so nothing is ever a hair too wide. */
const wide = (text: string, size: number): number =>
  [...text].reduce((sum, letter) => sum + (/[.,:’' ]/.test(letter) ? 0.32 : /[mwMW₦%]/.test(letter) ? 0.9 : 0.62), 0) * size;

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
              <Text style={styles.gridLabel}>{item.label}</Text>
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
        <View style={styles.rowText}>
          <Text style={[styles.rowTitle, danger ? styles.rowDanger : null]}>{wholeEnding(title)}</Text>
          {detail ? <Text style={styles.rowDetail}>{wholeEnding(detail)}</Text> : null}
          {tag ? (
            <View style={styles.rowTag}>
              <StatusTag label={tag.label} tone={tag.tone} />
            </View>
          ) : null}
        </View>
        {value ? <Text style={styles.rowValue}>{value}</Text> : null}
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
  testID?: string;
}): React.ReactElement {
  return (
    <ProgramSheet visible={visible} onClose={onClose} snapPoint={tall ? "full" : short ? 0.55 : 0.75}>
      <SheetScrollLayout footer={footer} keyboardAware={typing} testID={testID}>
        <Text style={styles.sheetTitle} accessibilityRole="header">
          {title}
        </Text>
        {children}
      </SheetScrollLayout>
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
  /** The value drops under the words when there isn't room for both. */
  rowWords: { flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space[3], rowGap: 2 },
  rowText: { flexGrow: 1, flexShrink: 1, flexBasis: 130, gap: 2 },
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
  sheetTitle: { ...type.h1, color: color.text1 },
});
