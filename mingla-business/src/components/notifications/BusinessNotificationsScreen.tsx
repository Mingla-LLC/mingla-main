/**
 * BusinessNotificationsScreen — the Host notifications list (#4931).
 *
 * One pane per group: Needs you, Today, Yesterday, This week, Earlier. A tap
 * opens a row in place; a second tap, or its button, goes to its screen. Repeats
 * for one event on one day are one row, and so are "From Mingla" and "Mingla
 * team". Swipe to remove on a phone, a remove button on web, and six seconds to
 * change your mind.
 *
 * Renders only what `useHostInbox` hands it: which rows, and every write, are
 * that hook's.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  BackHandler,
  Platform,
  Pressable,
  RefreshControl,
  SectionList,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useReducedMotion } from "react-native-reanimated";
// Exposed by gesture-handler only as a subpath default export. Native only: web
// branches off before it (ORCH-1211).
import ReanimatedSwipeable from "react-native-gesture-handler/ReanimatedSwipeable";

import { color, radius, space, type } from "../../constants/designSystem";
import type { BusinessNotification } from "../../hooks/useBusinessNotifications";
import type { HostInbox, HostRemoval } from "../../hooks/useHostInbox";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import { useShimmer } from "../../hooks/useShimmer";
import { HapticFeedback } from "../../utils/hapticFeedback";
import { Button } from "../ui/Button";
import { Icon, type IconName } from "../ui/Icon";
import { IconChrome } from "../ui/IconChrome";
import { FitHeader, FitLine } from "../ui/FitHeader";
import { LARGE_TEXT, balancedProps, balancedStyle, prettyStyle } from "../ui/balancedText";
import { HostInboxRow, InboxButton } from "./HostInboxRow";
import { buttonFor, isAnnouncement, stackTarget } from "./hostActions";
import { GROUP_LABEL, NEEDS_YOU_KINDS, buildSections, unsure, type HostItem } from "./hostItems";
import { nextRowTap } from "./rowTap";

type Row = BusinessNotification;

const isWeb = Platform.OS === "web";

/** #4420 — the desktop list column. */
export const NOTIFICATIONS_COLUMN_MAX = 720;
const SNACK_MS = 6_000;
/** After the row has grown. */
const REVEAL_MS = 380;
const REVEAL_MARGIN = 12;
const REMOVE_WIDTH = 88;
const REMOVE_AT = 70;

export const NO_LONGER_HERE = "This update is no longer here";

interface Section {
  key: string;
  title: string;
  data: HostItem[];
}

interface Snack {
  id: number;
  text: string;
  undo?: () => Promise<boolean>;
}

export interface BusinessNotificationsScreenProps {
  inbox: HostInbox;
  /** #4677 D — the brand picked in the top bar (null = none). */
  brandId: string | null;
  brandName: string | null;
  offline: boolean;
  /** Where a link into the list points: "From Mingla", or one announcement in it. */
  arrival?: { update: string | null } | null;
  bottomInset?: number;
  /** "Notifications are off", above the first row. It scrolls with the list. */
  banner?: React.ReactNode;
  onBack: () => void;
  /** Opens a row's screen by the same rules as a push tap. */
  onGo: (row: Row) => Promise<void>;
  onOpenTeam: () => void;
  onOpenSettings: () => void;
}

/**
 * Swipe left to remove, on a phone. Web has a button instead: a mouse has no
 * swipe, and a swipe on a phone's browser goes back.
 */
function SwipeToRemove({ enabled, onRemove, children }: {
  enabled: boolean;
  onRemove: () => void;
  children: React.ReactNode;
}): React.ReactElement {
  if (isWeb) return <>{children}</>;
  return (
    <ReanimatedSwipeable
      enabled={enabled}
      friction={1}
      rightThreshold={REMOVE_AT}
      overshootRight={false}
      dragOffsetFromRightEdge={12}
      renderRightActions={() => (
        <View style={styles.removeArea} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Icon name="trash" size={20} color={color.onDanger} />
        </View>
      )}
      onSwipeableWillOpen={onRemove}
    >
      {children}
    </ReanimatedSwipeable>
  );
}

function QuietRows(): React.ReactElement {
  const { value } = useShimmer();
  return (
    <View
      style={[styles.pane, styles.paneFirst, styles.paneLast, styles.quietPane]}
      accessible
      accessibilityLabel="Loading your notifications"
      accessibilityState={{ busy: true }}
      testID="notifications-loading"
    >
      {[0, 1, 2, 3, 4, 5].map((index) => (
        <Animated.View key={index} style={[styles.quietRow, { opacity: value }]}>
          <View style={styles.quietPicture} />
          <View style={styles.quietWords}>
            <View style={[styles.quietBar, { width: "60%" }]} />
            <View style={[styles.quietBar, { width: "85%" }]} />
          </View>
        </Animated.View>
      ))}
    </View>
  );
}

function MenuRow({ icon, label, onPress, testID }: {
  icon: IconName;
  label: string;
  onPress: () => void;
  testID: string;
}): React.ReactElement {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="menuitem"
      accessibilityLabel={label}
      testID={testID}
      style={({ pressed }) => [styles.menuRow, pressed && styles.menuRowPressed]}
    >
      <View style={styles.menuIcon}>
        <Icon name={icon} size={18} color={color.text1} />
      </View>
      <Text style={styles.menuText}>{label}</Text>
    </Pressable>
  );
}

export function BusinessNotificationsScreen({
  inbox, brandId, brandName, offline, arrival = null, bottomInset = 0, banner,
  onBack, onGo, onOpenTeam, onOpenSettings,
}: BusinessNotificationsScreenProps): React.ReactElement {
  const { query, rows, news, team, waiting, waitingReady, unreadCount, hasMore, loadMore, refresh, markRead } = inbox;
  const { fontScale } = useWindowDimensions();
  const { isWideDesktop } = useResponsiveLayout();
  const reduceMotion = useReducedMotion();
  const large = fontScale >= LARGE_TEXT;

  const [openId, setOpenId] = useState<string | null>(null);
  const [menuTop, setMenuTop] = useState<number | null>(null);
  const [headerBottom, setHeaderBottom] = useState(0);
  const [snack, setSnack] = useState<Snack | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const clock = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(clock);
  }, []);

  // Where nothing can tell whether a row is dealt with, it keeps its place until the list is opened again.
  const kept = useRef(new Set<string>());
  const sections = useMemo<Section[]>(() => {
    // Before the first answer a row could still move to "Needs you", from under a finger.
    if (!waitingReady && !offline) return [];
    for (const row of rows) {
      if (waiting.open.has(row.id)) kept.current.delete(row.id);
      else if (row.read_at === null && !waiting.done.has(row.id) && NEEDS_YOU_KINDS.has(row.type) && !unsure(row, waiting)) kept.current.add(row.id);
    }
    return buildSections({ rows, news, team, waiting, kept: kept.current, brandId, brandName, now })
      .map(({ key, items }) => ({ key, title: GROUP_LABEL[key], data: items }));
  }, [rows, news, team, waiting, waitingReady, offline, brandId, brandName, now]);
  const empty = sections.length === 0;

  // ── The message at the bottom ──
  const snackId = useRef(0);
  const say = useCallback((text: string, undo?: Snack["undo"]): number => {
    snackId.current += 1;
    setSnack({ id: snackId.current, text, undo });
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(text);
    return snackId.current;
  }, []);
  const shownId = snack?.id;
  useEffect(() => {
    if (shownId === undefined) return undefined;
    const timer = setTimeout(() => setSnack(null), SNACK_MS);
    return () => clearTimeout(timer);
  }, [shownId]);

  // ── Removing ──
  const afterRemoval = useCallback((removal: HostRemoval, words: (count: number) => string) => {
    if (!isWeb) HapticFeedback.success();
    const id = say(words(removal.count), removal.undo);
    void removal.settled.then(({ ok, count }) => {
      if (!ok) say("Couldn't remove that. Try again.");
      // The server also cleared read rows this phone had not loaded.
      else setSnack((shown) => (shown?.id === id ? { ...shown, text: words(count), undo: count ? shown.undo : undefined } : shown));
    });
  }, [say]);
  const { remove: removeRows, removeStack, clearRead } = inbox;
  const remove = useCallback((item: HostItem) => {
    if (offline) return;
    setOpenId((id) => (id === item.id ? null : id));
    const removal = item.kind === "news" || item.kind === "team" ? removeStack(item.kind) : removeRows(item.rows);
    afterRemoval(removal, () => "Removed");
  }, [afterRemoval, offline, removeRows, removeStack]);
  const clear = (): void => {
    setMenuTop(null);
    const read = [...rows, ...news, ...team].some((row) => row.read_at !== null && !waiting.open.has(row.id));
    if (!read && !hasMore) {
      say("Nothing read to clear");
      return;
    }
    setOpenId(null);
    afterRemoval(clearRead(), (count) => (count === 0 ? "Nothing read to clear" : `${count} cleared`));
  };
  const undo = async (back: () => Promise<boolean>): Promise<void> => {
    setSnack(null);
    if (!(await back())) say("Couldn't bring that back. Try again.");
  };

  // ── Opening a row, and going to its screen ──
  const going = useRef(false);
  const go = useCallback((row: Row) => {
    if (going.current) return;
    going.current = true;
    if (!offline) void markRead([row.id]);
    void onGo(row).finally(() => {
      going.current = false;
    });
  }, [markRead, offline, onGo]);
  const press = useCallback((item: HostItem) => {
    if (!isWeb) HapticFeedback.buttonPress();
    const target =
      item.kind === "row"
        ? (buttonFor(item.row) === null ? null : item.row)
        : item.kind === "stack" ? stackTarget(item)?.row ?? null : null;
    const next = nextRowTap(openId === item.id, target !== null);
    if (next === "open" && target !== null) {
      go(target);
      return;
    }
    setOpenId(next === "expand" ? item.id : null);
    const unread = item.rows.filter((row) => row.read_at === null).map((row) => row.id);
    if (next === "expand" && unread.length > 0 && !offline) void markRead(unread);
  }, [go, markRead, offline, openId]);
  const fold = useCallback(() => setOpenId(null), []);

  // ── Keeping what was opened in view ──
  const listRef = useRef<SectionList<HostItem, Section>>(null);
  const frameRef = useRef<View>(null);
  const scrolled = useRef(0);
  const rowViews = useRef(new Map<string, View>());
  /** `whole`: just enough to show all of the row, or as much as fits from its heading down. Otherwise its start goes to the top. */
  const reveal = useCallback((view: View | null | undefined, whole: boolean) => {
    frameRef.current?.measureInWindow?.((_x, top, _w, height) => {
      view?.measureInWindow?.((_x2, y, _w2, tall) => {
        const over = y + tall - (top + height - REVEAL_MARGIN);
        // A long open row above it has just folded, so its heading can be above the list.
        const above = y < top;
        const by = whole && !above ? Math.min(over, y - top) : y - top - REVEAL_MARGIN;
        if (whole && !above && by <= 0) return;
        listRef.current?.getScrollResponder()?.scrollTo({ y: scrolled.current + by, animated: !reduceMotion });
      });
    });
  }, [reduceMotion]);
  const wantedView = useRef<View | null>(null);
  const setWanted = useCallback((view: View | null) => {
    wantedView.current = view;
  }, []);
  const [wantedId, setWantedId] = useState<string | null>(null);
  useEffect(() => {
    if (openId === null) return undefined;
    const timer = setTimeout(() => {
      if (wantedView.current !== null) reveal(wantedView.current, false);
      else reveal(rowViews.current.get(openId), true);
    }, REVEAL_MS);
    return () => clearTimeout(timer);
    // The brand can arrive after a row was opened, and its rows come in above.
  }, [openId, brandId, reveal]);

  // ── Arriving from a link to a message from Mingla ──
  const { newsReady, findUpdate } = inbox;
  const arrivedAt = arrival === null ? null : `${arrival.update ?? ""}`;
  const handled = useRef<string | null>(null);
  const looking = useRef<string | null>(null);
  const sectionsRef = useRef(sections);
  sectionsRef.current = sections;
  const goToNews = useCallback(() => {
    const { current } = sectionsRef;
    const sectionIndex = current.findIndex((section) => section.data.some((item) => item.id === "news"));
    if (sectionIndex < 0) return;
    const itemIndex = current[sectionIndex].data.findIndex((item) => item.id === "news") + 1;
    listRef.current?.scrollToLocation?.({ sectionIndex, itemIndex, viewPosition: 0, animated: false });
  }, []);
  const showNews = useCallback((id: string | null) => {
    setWantedId(id);
    setOpenId("news");
    goToNews();
  }, [goToNews]);
  // Another brand has other rows, so what was open folds. The first brand to arrive is not another
  // brand: when the app opens on a link, it can come after the link has opened its row.
  const lastBrand = useRef<string | null>(null);
  const openRef = useRef(openId);
  openRef.current = openId;
  useEffect(() => {
    if (brandId === null || brandId === lastBrand.current) return;
    if (lastBrand.current !== null) setOpenId(null);
    else if (openRef.current === "news") goToNews();
    lastBrand.current = brandId;
  }, [brandId, goToNews]);
  const settled = !query.isLoading && newsReady && waitingReady;
  useEffect(() => {
    if (arrivedAt === null || handled.current === arrivedAt || !settled) return;
    if (arrivedAt === "") {
      handled.current = arrivedAt;
      if (news.length > 0) showNews(null);
      return;
    }
    const held = news.find((row) => isAnnouncement(row, arrivedAt));
    if (held) {
      handled.current = arrivedAt;
      void markRead([held.id]);
      showNews(held.id);
      return;
    }
    if (looking.current === arrivedAt) return;
    looking.current = arrivedAt;
    void findUpdate(arrivedAt).then((found) => {
      // Found: it joins the "From Mingla" rows, and this effect runs again with it.
      if (found === "missing") {
        handled.current = arrivedAt;
        say(NO_LONGER_HERE);
      } else if (found === "failed") {
        handled.current = arrivedAt;
        say("Couldn't open that update. Try again.");
      }
    });
  }, [arrivedAt, settled, news, findUpdate, markRead, say, showNews]);

  const pull = async (): Promise<void> => {
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      setRefreshing(false);
    }
  };

  // The menu closes on Android's Back, and on Escape, like every menu on web.
  const menuOpen = menuTop !== null;
  useEffect(() => {
    if (Platform.OS !== "android" || !menuOpen) return undefined;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      setMenuTop(null);
      return true;
    });
    return () => back.remove();
  }, [menuOpen]);
  useEffect(() => {
    if (!isWeb || !menuOpen || typeof globalThis.addEventListener !== "function") return undefined;
    const onKey = (event: Event): void => {
      if ((event as KeyboardEvent).key === "Escape") setMenuTop(null);
    };
    globalThis.addEventListener("keydown", onKey);
    return () => globalThis.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  // ── Drawing ──
  const renderItem = ({ item, index, section }: { item: HostItem; index: number; section: Section }): React.ReactElement => (
    <View
      ref={(view) => {
        if (view) rowViews.current.set(item.id, view);
        else rowViews.current.delete(item.id);
      }}
      collapsable={false}
      style={[styles.pane, index === 0 && styles.paneFirst, index === section.data.length - 1 && styles.paneLast]}
    >
      <SwipeToRemove enabled={!offline} onRemove={() => remove(item)}>
        <View style={styles.face}>
          <HostInboxRow
            item={item}
            now={now}
            open={openId === item.id}
            divided={index > 0}
            large={large}
            still={isWeb || reduceMotion}
            canRemove={!offline}
            wantedId={item.kind === "news" ? wantedId : null}
            onWanted={setWanted}
            onPress={press}
            onGo={go}
            onFold={fold}
            onRemove={remove}
            onOpenTeam={onOpenTeam}
            onOpenSettings={onOpenSettings}
          />
        </View>
      </SwipeToRemove>
    </View>
  );

  // Not knowing what waits is not "all caught up", and is said above the rows that did load.
  const cannotTell = waitingReady && !waiting.known && !offline;
  const failed = (query.isError || cannotTell) && empty;
  const body = (query.isLoading || !waitingReady) && empty && !offline ? (
    <QuietRows />
  ) : empty && offline ? (
    <View style={styles.center} testID="notifications-offline-empty">
      <Text {...balancedProps} style={[styles.centerTitle, balancedStyle]}>{"You're offline"}</Text>
      <Text {...balancedProps} style={[styles.centerText, prettyStyle]}>Your notifications will show when you are back online.</Text>
    </View>
  ) : failed ? (
    <View style={styles.center} testID="notifications-error">
      <FitLine text="Couldn't load your notifications" textStyle={styles.centerTitle} />
      <InboxButton label="Try again" onPress={() => void pull()} testID="notifications-try-again" />
    </View>
  ) : empty ? (
    <View style={styles.center} testID="notifications-empty">
      <View style={styles.emptyCircle}>
        <Icon name="bell" size={26} color={color.text3} />
      </View>
      <Text {...balancedProps} style={[styles.centerTitle, balancedStyle]}>{"You're all caught up"}</Text>
      <Text {...balancedProps} style={[styles.centerText, prettyStyle]}>
        {"We'll ping you when there's something to act on — a sale, a payout, a dispute, a new review."}
      </Text>
    </View>
  ) : null;

  // Part of the page, so it scrolls with it: at the largest text it can be taller than the screen.
  const above = (
    <>
      {banner}
      {!empty && cannotTell ? (
        <View style={styles.part} accessibilityLiveRegion="polite" testID="notifications-check-failed">
          <FitLine text="Couldn't load your notifications" textStyle={styles.centerTitle} />
          <InboxButton label="Try again" onPress={() => void pull()} testID="notifications-try-again" />
        </View>
      ) : null}
      {!empty && (offline || (query.isError && !cannotTell)) ? (
        <View style={styles.notice} accessibilityLiveRegion="polite" testID="notifications-offline">
          <Icon name={offline ? "wifiOff" : "globe"} size={16} color={color.text2} />
          <Text style={styles.noticeText}>
            {offline ? "You're offline" : "Showing your latest saved notifications."}
          </Text>
        </View>
      ) : null}
    </>
  );

  return (
    <View style={styles.screen}>
      <View style={styles.column}>
        <View onLayout={(event) => {
          const { y, height } = event.nativeEvent.layout;
          setHeaderBottom(y + height);
        }}>
          <FitHeader
            title="Notifications"
            titleStyle={isWideDesktop ? styles.titleWide : styles.title}
            left={<IconChrome icon={isWeb ? "close" : "chevL"} onPress={onBack} accessibilityLabel="Back" />}
            right={
              <>
                {unreadCount > 0 && !offline ? (
                  isWideDesktop ? (
                    <Button
                      label="Mark all read"
                      leadingIcon="check"
                      variant="secondary"
                      size="sm"
                      onPress={() => void inbox.markAllRead()}
                      accessibilityLabel="Mark all notifications as read"
                    />
                  ) : (
                    <IconChrome
                      icon="check"
                      onPress={() => void inbox.markAllRead()}
                      accessibilityLabel="Mark all notifications as read"
                    />
                  )
                ) : null}
                <IconChrome
                  icon="moreH"
                  onPress={() => setMenuTop((top) => (top === null ? headerBottom : null))}
                  accessibilityLabel="More"
                  testID="notifications-more"
                />
              </>
            }
          />
        </View>

        {/* Android's button bar is see-through: the list ends above it. */}
        <View ref={frameRef} collapsable={false} style={[styles.frame, Platform.OS === "android" && { marginBottom: bottomInset }]}>
          <SectionList<HostItem, Section>
            ref={listRef}
            style={styles.list}
            testID="notifications-list"
            sections={sections}
            keyExtractor={(item) => item.id}
            renderItem={renderItem}
            renderSectionHeader={({ section }) => (
              <Text style={styles.sectionHeader} accessibilityRole="header">{section.title.toUpperCase()}</Text>
            )}
            ListHeaderComponent={above}
            ListEmptyComponent={body}
            stickySectionHeadersEnabled={false}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: bottomInset + 88 }}
            scrollEventThrottle={64}
            onScroll={(event) => {
              scrolled.current = event.nativeEvent.contentOffset.y;
            }}
            // The row is further down than has been drawn: go near it, and it is drawn.
            onScrollToIndexFailed={({ index, averageItemLength }) => {
              listRef.current?.getScrollResponder()?.scrollTo({ y: index * averageItemLength, animated: false });
            }}
            onEndReachedThreshold={0.5}
            onEndReached={() => {
              if (hasMore && !offline) void loadMore();
            }}
            refreshControl={
              <RefreshControl refreshing={refreshing} onRefresh={() => void pull()} tintColor={color.text1} />
            }
          />
        </View>

        {snack !== null ? (
          <View
            style={[styles.snack, large && styles.snackLarge, { bottom: Math.max(bottomInset, space[4]) }]}
            accessibilityLiveRegion="polite"
            testID="notifications-snack"
          >
            <Text style={large ? styles.snackTextLarge : styles.snackText}>{snack.text}</Text>
            {snack.undo ? (
              <Pressable
                onPress={() => snack.undo && void undo(snack.undo)}
                accessibilityRole="button"
                accessibilityLabel="Undo"
                testID="notifications-undo"
                style={({ pressed }) => [styles.snackButton, large && styles.snackButtonLarge, pressed && styles.dimmed]}
              >
                <Text style={styles.snackButtonText}>Undo</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {menuTop !== null ? (
          <>
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={() => setMenuTop(null)}
              accessibilityRole="button"
              accessibilityLabel="Close menu"
              testID="notifications-menu-backdrop"
            />
            <View
              style={[styles.menu, { top: menuTop }]}
              accessibilityViewIsModal
              onAccessibilityEscape={() => setMenuTop(null)}
              testID="notifications-menu"
            >
              {offline ? null : (
                <MenuRow icon="trash" label="Clear read" onPress={clear} testID="notifications-clear-read" />
              )}
              <MenuRow
                icon="settings"
                label="Notification settings"
                onPress={() => {
                  setMenuTop(null);
                  onOpenSettings();
                }}
                testID="notifications-settings"
              />
            </View>
          </>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.canvas },
  column: { flex: 1, width: "100%", maxWidth: NOTIFICATIONS_COLUMN_MAX, alignSelf: "center" },
  title: { ...type.h2, color: color.text1 },
  titleWide: { ...type.h1, color: color.text1 },
  frame: { flex: 1, minHeight: 0 },
  list: { flex: 1 },
  sectionHeader: {
    ...type.label,
    color: color.text3,
    marginTop: space[4],
    marginBottom: space[2],
    marginHorizontal: space[4],
  },
  pane: { marginHorizontal: 12, backgroundColor: color.card, overflow: "hidden" },
  paneFirst: { borderTopLeftRadius: 16, borderTopRightRadius: 16 },
  paneLast: { borderBottomLeftRadius: 16, borderBottomRightRadius: 16 },
  face: { backgroundColor: color.card },
  removeArea: {
    width: REMOVE_WIDTH,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.danger,
  },
  quietPane: { marginTop: space[4] },
  quietRow: { minHeight: 60, flexDirection: "row", gap: space[3], paddingVertical: 10, paddingHorizontal: space[4] },
  quietPicture: { width: 40, height: 40, borderRadius: 10, backgroundColor: color.fill.tile },
  quietWords: { flex: 1, justifyContent: "center", gap: space[2] },
  quietBar: { height: 12, borderRadius: radius.xs, backgroundColor: color.fill.tile },
  center: { alignItems: "center", paddingHorizontal: space[7], paddingTop: 72, gap: space[3] },
  part: { alignItems: "center", paddingHorizontal: space[7], paddingVertical: space[3], gap: space[3] },
  centerTitle: { fontSize: 17, lineHeight: 23, fontWeight: "600", color: color.text1, textAlign: "center" },
  centerText: { fontSize: 14, lineHeight: 20, color: color.text2, textAlign: "center" },
  emptyCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.fill.tile,
  },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    marginHorizontal: 12,
    marginTop: space[2],
    paddingHorizontal: space[4],
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: color.fill.inset,
  },
  noticeText: { flexShrink: 1, fontSize: 14, lineHeight: 19, color: color.text2 },
  snack: {
    position: "absolute",
    left: 12,
    right: 12,
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    paddingLeft: space[4],
    paddingRight: space[2],
    paddingVertical: 4,
    borderRadius: 16,
    backgroundColor: color.card3,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
  },
  // Large text: Undo goes under the words, so neither breaks.
  snackLarge: { flexDirection: "column", alignItems: "flex-start", gap: 0, paddingVertical: space[2] },
  snackButtonLarge: { paddingHorizontal: 0 },
  snackTextLarge: { fontSize: 14, lineHeight: 19, color: color.text1 },
  snackText: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 19, color: color.text1 },
  snackButton: { minHeight: 44, minWidth: 44, paddingHorizontal: space[3], alignItems: "center", justifyContent: "center" },
  snackButtonText: { fontSize: 14, lineHeight: 19, fontWeight: "600", color: color.accentText },
  dimmed: { opacity: 0.6 },
  menu: {
    position: "absolute",
    right: space[4],
    maxWidth: "90%",
    minWidth: 220,
    paddingVertical: 6,
    borderRadius: 14,
    backgroundColor: color.card3,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
  },
  menuRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    paddingHorizontal: space[4],
    paddingVertical: 10,
  },
  menuRowPressed: { backgroundColor: color.fill.pressed },
  menuIcon: { flexShrink: 0 },
  menuText: { flexShrink: 1, fontSize: 15, lineHeight: 20, color: color.text1 },
});

export default BusinessNotificationsScreen;
