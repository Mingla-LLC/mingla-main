/**
 * #5022 — the pieces every loyalty screen shares: the page with its header and
 * pull to refresh, notes, buttons, rows, and the bottom sheet.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef } from "react";
import {
  ActivityIndicator,
  Keyboard,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WordRow } from "@mingla/offering-rendering/WordRow";

import { usePullToRefresh } from "../../hooks/usePullToRefresh";
import { returnToStart } from "../../hooks/useReturnToStartOnSignOut";
import i18n from "../../i18n";
import { openShellDestination } from "../../services/deepLinkService";
import { KEYBOARD_SCROLL_BOTTOM_OFFSET } from "../../wrappers/keyboardConstants";
import { getUserLocale } from "../../utils/localeUtils";
import { countedKey, lastSeenText, loyaltyDay, oneFullStop, type LoyaltyWords } from "../../utils/loyaltyModel";
import { setPendingFormRoute } from "../forms/formsStartup";
import { BaseBottomSheet } from "../ui/BaseBottomSheet";
import { Icon } from "../ui/Icon";
import { LoyaltyText as Text } from "./loyaltyText";
import { useLoyaltyColors } from "./loyaltyTheme";

export function useLoyaltyWords(): {
  t: (key: string, params?: Record<string, string | number>) => string;
  /** `thisYear` is left out of a date; the phone's own unless a card says. */
  say: (words: LoyaltyWords, thisYear?: number) => string;
  locale: string;
  language: string;
} {
  const { t: translate } = useTranslation("loyalty");
  const t = (key: string, params: Record<string, string | number> = {}): string =>
    oneFullStop(translate(countedKey(key, params, i18n.language), params));
  const locale = getUserLocale();
  const say = ({ key, params, day }: LoyaltyWords, thisYear = new Date().getFullYear()): string =>
    t(key, day === undefined ? params : { ...params, date: loyaltyDay(day, locale, thisYear) });
  return { t, say, locale, language: i18n.language };
}

const ToTop = createContext<() => void>(() => undefined);
/** Back to the top of the page, where what matters right now is. */
export const useLoyaltyTop = (): (() => void) => useContext(ToTop);

export function LoyaltyPage({
  title,
  big = false,
  backTo,
  onRefresh,
  children,
}: {
  title: string;
  /** The list's large heading; the others sit beside the back button. */
  big?: boolean;
  backTo: "/" | "/loyalty";
  onRefresh?: () => Promise<unknown>;
  children: React.ReactNode;
}): React.ReactElement {
  const c = useLoyaltyColors();
  const { t } = useLoyaltyWords();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const pull = usePullToRefresh(onRefresh ?? (async () => undefined));
  const scroll = useRef<ScrollView>(null);
  const toTop = useCallback(() => scroll.current?.scrollTo({ y: 0, animated: false }), []);
  // The page ends under the clock, so words never scroll behind it.
  return (
    <View style={[styles.host, { backgroundColor: c.screen, paddingTop: insets.top }]}>
      <ScrollView
        ref={scroll}
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        contentContainerStyle={[
          styles.content,
          { paddingTop: 18, paddingBottom: insets.bottom + 36 },
        ]}
        refreshControl={
          onRefresh ? (
            <RefreshControl
              refreshing={pull.refreshing}
              tintColor={c.accent}
              onRefresh={pull.onRefresh}
            />
          ) : undefined
        }
      >
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("back")}
            hitSlop={10}
            onPress={() => (router.canGoBack() ? router.back() : router.replace(backTo as never))}
            style={({ pressed }) => [
              styles.back,
              { backgroundColor: c.fill },
              pressed && styles.pressed,
            ]}
          >
            <Icon name="chevron-back" size={22} color={c.text} />
          </Pressable>
          {big ? null : (
            <Text accessibilityRole="header" style={[styles.headerTitle, { color: c.text }]}>
              {title}
            </Text>
          )}
        </View>
        {big ? (
          <Text accessibilityRole="header" style={[styles.bigTitle, { color: c.text }]}>
            {title}
          </Text>
        ) : null}
        <ToTop.Provider value={toTop}>{children}</ToTop.Provider>
      </ScrollView>
    </View>
  );
}

/** Loyalty is off and nothing is kept: the way on is Explore. */
export function LoyaltyOff(): React.ReactElement {
  const { t } = useLoyaltyWords();
  const router = useRouter();
  const explore = (): void => {
    // Home is usually still under this page; a second one on top of it can't run.
    if (!openShellDestination({ kind: "page", page: "home" })) router.replace("/" as never);
  };
  return <LoyaltyMessage title={t("offTitle")} action={{ label: t("offAction"), onPress: explore }} />;
}

/** Empty, error, offline, signed out: a title, a line, and at most one way on. */
export function LoyaltyMessage({
  title,
  body,
  action,
}: {
  title: string;
  body?: string;
  action?: { label: string; onPress: () => void };
}): React.ReactElement {
  const c = useLoyaltyColors();
  return (
    <View style={[styles.box, styles.message, { backgroundColor: c.card, borderColor: c.border }]}>
      <Text accessibilityRole="header" style={[styles.messageTitle, { color: c.text }]}>
        {title}
      </Text>
      {body ? <Text style={[styles.body, { color: c.textSoft }]}>{body}</Text> : null}
      {action ? (
        <LoyaltyButton label={action.label} onPress={action.onPress} style={styles.messageAction} />
      ) : null}
    </View>
  );
}

/** Signed out: the app's sign-in, then back to the screen they were on. */
export function LoyaltySignIn({ path }: { path: string }): React.ReactElement {
  const { t } = useLoyaltyWords();
  const router = useRouter();
  const signIn = (): void => {
    void setPendingFormRoute(path).then(() => returnToStart(router));
  };
  return (
    <LoyaltyMessage title={t("signedOutTitle")} action={{ label: t("signIn"), onPress: signIn }} />
  );
}

/** A quiet fact at the top of a card: closing, paused, last seen. */
export function LoyaltyNote({
  title,
  body,
  live = false,
}: {
  title?: string;
  /** Several lines are read one after the other, not as one. */
  body?: string | string[];
  live?: boolean;
}): React.ReactElement {
  const c = useLoyaltyColors();
  return (
    <View
      accessibilityLiveRegion={live ? "polite" : undefined}
      style={[styles.box, styles.note, { backgroundColor: c.accentTint, borderColor: c.border }]}
    >
      {title ? <Text style={[styles.noteTitle, { color: c.text }]}>{title}</Text> : null}
      {[body ?? []].flat().map((line) => (
        <Text key={line} style={[styles.body, { color: c.text }]}>
          {line}
        </Text>
      ))}
    </View>
  );
}

/** "Offline. As of 3:04 PM", or a refresh that failed over what's on screen. */
export function LoyaltyFreshness({
  online,
  failed,
  updatedAt,
}: {
  online: boolean;
  failed: boolean;
  updatedAt: number;
}): React.ReactElement | null {
  const { t, locale } = useLoyaltyWords();
  if (online && !failed) return null;
  const when = lastSeenText(updatedAt, Date.now(), locale);
  return <LoyaltyNote live body={t(online ? "notFresh" : "offlineSaved", { when })} />;
}

export function LoyaltyButton({
  label,
  spoken,
  onPress,
  quiet = false,
  busy = false,
  disabled = false,
  style,
  testID,
}: {
  label: string;
  spoken?: string;
  onPress: () => void;
  quiet?: boolean;
  busy?: boolean;
  disabled?: boolean;
  style?: object;
  testID?: string;
}): React.ReactElement {
  const c = useLoyaltyColors();
  const color = quiet ? c.text : c.onAccent;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spoken ?? label}
      accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: quiet ? c.fill : c.accent },
        disabled && styles.disabled,
        pressed && styles.pressed,
        style,
      ]}
      testID={testID}
    >
      <Text style={[styles.buttonText, { color }, busy && styles.hidden]}>{label}</Text>
      {busy ? <ActivityIndicator color={color} style={StyleSheet.absoluteFill} /> : null}
    </Pressable>
  );
}

export function LoyaltySection({
  title,
  children,
}: {
  title?: string;
  children: React.ReactNode;
}): React.ReactElement {
  const c = useLoyaltyColors();
  const rows = React.Children.toArray(children);
  return (
    <View style={styles.section}>
      {title ? (
        <Text accessibilityRole="header" style={[styles.sectionTitle, { color: c.textSoft }]}>
          {title}
        </Text>
      ) : null}
      <View style={[styles.box, { backgroundColor: c.card, borderColor: c.border }]}>
        {rows.map((row, index) => (
          <View
            key={index}
            style={index > 0 ? [styles.divider, { borderTopColor: c.border }] : undefined}
          >
            {row}
          </View>
        ))}
      </View>
    </View>
  );
}

/** A label and its answer: side by side when they fit, one under the other when not. */
export function LoyaltyFact({
  label,
  value,
  note,
}: {
  label: string;
  value?: string;
  note?: string;
}): React.ReactElement {
  const c = useLoyaltyColors();
  return (
    <View accessible accessibilityLabel={[value ? `${label}: ${value}` : label, note].filter(Boolean).join(". ")} style={styles.row}>
      <WordRow style={styles.fact}>
        <Text style={[styles.rowTitle, { color: c.text }]}>{label}</Text>
        {value ? <Text style={[styles.body, { color: c.textSoft }]}>{value}</Text> : null}
      </WordRow>
      {note ? <Text style={[styles.body, { color: c.textSoft }]}>{note}</Text> : null}
    </View>
  );
}

/** The page's margins, the box's border and padding, and the arrow with its gap. */
const BESIDE_ARROW = 100;

export function LoyaltyLinkRow({
  title,
  body,
  onPress,
  testID,
}: {
  title: string;
  body?: string;
  onPress: () => void;
  testID?: string;
}): React.ReactElement {
  const c = useLoyaltyColors();
  const room = useWindowDimensions().width - BESIDE_ARROW;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={body ? `${title}. ${body}` : title}
      onPress={onPress}
      style={({ pressed }) => [styles.row, styles.linkRow, pressed && styles.pressed]}
      testID={testID}
    >
      <View style={styles.grow}>
        <Text style={[styles.rowTitle, { color: c.text }]} room={room}>{title}</Text>
        {body ? <Text style={[styles.body, { color: c.textSoft }]} room={room}>{body}</Text> : null}
      </View>
      <Icon name="chevron-forward" size={18} color={c.textSoft} />
    </Pressable>
  );
}

/** Shapes while the first answer is on its way. */
export function LoyaltyLoading({ label }: { label: string }): React.ReactElement {
  const c = useLoyaltyColors();
  return (
    <View accessible accessibilityLabel={label} accessibilityRole="progressbar">
      {[168, 64, 64].map((height, index) => (
        <View key={index} style={[styles.shape, { height, backgroundColor: c.card }]} />
      ))}
    </View>
  );
}

interface TypedField {
  /** Where the field ends, from the top of the sheet's words. Changes as it grows. */
  ends: (y: number) => void;
  focus: () => void;
  blur: () => void;
}
const SheetField = createContext<TypedField | null>(null);

/**
 * Around a field in a LoyaltySheet, as one of its direct children. The sheet
 * makes itself shorter for the keyboard but leaves its scroll where it was, so
 * this keeps the end of the field just above the keyboard: when it is tapped,
 * while the keyboard comes up, and as the words in it grow.
 */
export function LoyaltySheetField({
  children,
}: {
  children: (watch: { onFocus: () => void; onBlur: () => void }) => React.ReactNode;
}): React.ReactElement {
  const sheet = useContext(SheetField);
  const watch = useMemo(
    () => ({ onFocus: () => sheet?.focus(), onBlur: () => sheet?.blur() }),
    [sheet],
  );
  return (
    <View
      onLayout={({ nativeEvent: { layout } }) => sheet?.ends(layout.y + layout.height)}
      testID="loyalty-sheet-field"
    >
      {children(watch)}
    </View>
  );
}

function useFieldAboveKeyboard(visible: boolean): {
  field: TypedField;
  scroll: {
    ref: React.RefObject<never>;
    onLayout: (event: LayoutChangeEvent) => void;
    onContentSizeChange: (width: number, height: number) => void;
  };
} {
  const scroller = useRef<ScrollView | null>(null);
  const now = useRef({ view: 0, all: 0, end: 0, typing: false, moved: false });
  const parts = useMemo(() => {
    const follow = (): void => {
      const { view, all, end, typing, moved } = now.current;
      if (view === 0 || (!typing && !moved)) return;
      const most = Math.max(0, all - view);
      const y = Math.min(most, SHEET_TOP + end + KEYBOARD_SCROLL_BOTTOM_OFFSET - view);
      // Once the keyboard has gone, only what would leave a gap under the sheet's end moves.
      if (typing ? y <= 0 : y < most) return;
      now.current.moved = typing;
      scroller.current?.scrollTo({ y: typing ? y : most, animated: false });
    };
    const put = (next: Partial<typeof now.current>): void => {
      now.current = { ...now.current, ...next };
      follow();
    };
    return {
      field: {
        ends: (end: number) => put({ end }),
        focus: () => put({ typing: true }),
        blur: () => {
          now.current.typing = false;
        },
      },
      scroll: {
        ref: scroller as React.RefObject<never>,
        onLayout: (event: LayoutChangeEvent) => put({ view: event.nativeEvent.layout.height }),
        onContentSizeChange: (_: number, all: number) => put({ all }),
      },
      follow,
    };
  }, []);
  useEffect(() => {
    if (!visible) return undefined;
    now.current = { ...now.current, end: 0, typing: false, moved: false };
    // The sheet puts its words back to the top while it's still moving, so look again once it's still.
    let still: ReturnType<typeof setTimeout> | undefined;
    const shown = Keyboard.addListener("keyboardDidShow", () => {
      clearTimeout(still);
      still = setTimeout(parts.follow, SETTLED_MS);
    });
    return () => {
      clearTimeout(still);
      shown.remove();
    };
  }, [parts, visible]);
  return parts;
}

export function LoyaltySheet({
  visible,
  label,
  onClose,
  children,
}: {
  visible: boolean;
  label: string;
  onClose: () => void;
  children: React.ReactNode;
}): React.ReactElement {
  const c = useLoyaltyColors();
  const insets = useSafeAreaInsets();
  const { field, scroll } = useFieldAboveKeyboard(visible);
  return (
    <BaseBottomSheet
      accessibilityLabel={label}
      backgroundStyle={{ ...sheetEdge, backgroundColor: c.sheet, borderTopColor: c.border }}
      enableDynamicSizing
      enablePanDownToClose
      handleStyle={{ ...sheetHandle, backgroundColor: c.handle }}
      onClose={onClose}
      scrollMode="scroll"
      scrollProps={{
        ...scroll,
        contentContainerStyle: [styles.sheetBody, { paddingBottom: insets.bottom + 24 }],
        keyboardShouldPersistTaps: "handled",
      }}
      snapPoints={["90%"]}
      theme="dark"
      // The keyboard lifts the sheet: its title stops under the clock, not behind it.
      topInset={insets.top + 8}
      visible={visible}
      wrapInRNModal
    >
      <SheetField.Provider value={field}>{children}</SheetField.Provider>
    </BaseBottomSheet>
  );
}

const SHEET_TOP = 6;
const SETTLED_MS = 100;
const sheetEdge = { borderTopLeftRadius: 26, borderTopRightRadius: 26, borderTopWidth: 1 };
const sheetHandle = { borderRadius: 3, height: 5, width: 40 };

const styles = StyleSheet.create({
  host: { flex: 1 },
  content: { paddingHorizontal: 18 },
  header: { alignItems: "center", flexDirection: "row", gap: 12, marginBottom: 16 },
  back: {
    alignItems: "center",
    borderRadius: 21,
    height: 42,
    justifyContent: "center",
    width: 42,
  },
  headerTitle: { flex: 1, fontSize: 20, fontWeight: "700" },
  bigTitle: { fontSize: 34, fontWeight: "800", letterSpacing: -0.6, marginBottom: 16 },
  box: { borderRadius: 18, borderWidth: 1, overflow: "hidden" },
  message: { padding: 20 },
  messageTitle: { fontSize: 20, fontWeight: "700", marginBottom: 6 },
  messageAction: { marginTop: 18 },
  note: { marginBottom: 12, paddingHorizontal: 16, paddingVertical: 13 },
  noteTitle: { fontSize: 16, fontWeight: "700", lineHeight: 22 },
  body: { flexShrink: 1, fontSize: 15, lineHeight: 21 },
  button: {
    alignItems: "center",
    borderRadius: 14,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  buttonText: { fontSize: 16, fontWeight: "700", textAlign: "center" },
  hidden: { opacity: 0 },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.72 },
  section: { marginTop: 20 },
  sectionTitle: { fontSize: 14, fontWeight: "600", marginBottom: 8, marginHorizontal: 4 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth },
  row: { minHeight: 52, justifyContent: "center", paddingHorizontal: 16, paddingVertical: 13 },
  linkRow: { alignItems: "center", flexDirection: "row", gap: 12, justifyContent: "flex-start" },
  grow: { flex: 1, minWidth: 0 },
  fact: {
    columnGap: 16,
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    rowGap: 2,
  },
  rowTitle: { flexShrink: 1, fontSize: 16, fontWeight: "600", lineHeight: 22 },
  shape: { borderRadius: 18, marginBottom: 12 },
  sheetBody: { paddingHorizontal: 18, paddingTop: SHEET_TOP },
});
