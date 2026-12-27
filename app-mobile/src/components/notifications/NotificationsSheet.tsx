/**
 * The Explorer notifications list (#4931).
 *
 * A tap opens a row in place and marks it read; a second tap, or the row's
 * button, goes to the screen. Nothing is removed by a tap. Rows, wording and
 * destinations live beside this file: NotificationRow and notificationActions.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type SectionList,
} from 'react-native';
import { useNetInfo } from '@react-native-community/netinfo';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { colors, glass } from '../../constants/designSystem';
import { useA11yPreferences } from '../../hooks/useA11yPreferences';
import type { NotificationRemoval, ServerNotification, UseNotificationsReturn } from '../../hooks/useNotifications';
import { parseDeepLink, typeFallbackDestination, type Destination } from '../../services/deepLinkService';
import { resolvePushDestination } from '../../services/push/pushTarget';
import { needsYou } from '../../utils/notificationInbox';
import { isFinalRefusal, pairLimitOf } from '../../utils/pairLimit';
import { BaseBottomSheet } from '../ui/BaseBottomSheet';
import { Icon, type IconName } from '../ui/Icon';
import { goneItem } from './goneItem';
import { MINGLA_ORANGE, NotificationRow, QUIET_TEXT, SOFT_TEXT, useRowTitle, type Answer, type FailedAnswer } from './NotificationRow';
import {
  buttonName,
  destinationOf,
  groupRows,
  requestOf,
  settledAnswer,
  tapData,
  type BellGroup,
  type BellItem,
  type ButtonName,
} from './notificationActions';

const friendsSheet = glass.discover.friendsSheet;
const SHEET_SNAP_POINTS = ['88%'];
const SNACK_MS = 6000;
/** Just after the row has finished growing. */
const REVEAL_MS = 420;
const REVEAL_MARGIN = 16;
/** From this text size on, the time goes under the title and buttons stack. */
const LARGE_TEXT = 1.35;

const resolve = (data: Record<string, unknown>): Destination | null =>
  resolvePushDestination(data, { parseDeepLink, typeFallbackDestination });

const buttonOf = (row: ServerNotification): ButtonName | null => {
  const dest = destinationOf(row, resolve);
  return dest ? buttonName(dest, row) : null;
};

interface Snack {
  id: number;
  text: string;
  undo?: () => Promise<boolean>;
}

export interface NotificationsSheetProps {
  visible: boolean;
  onClose: () => void;
  inbox: UseNotificationsReturn;
  /** Opens a row's screen. Gets the data the way a push tap would. */
  onNavigate: (data: Record<string, unknown>) => void;
  onOpenSettings: () => void;
  /** Accept hit this person's free pair limit: opens the plan page the Friends screen opens. */
  onOpenPairingPlan: () => void;
}

function HeaderButton({ icon, label, onPress, testID, expanded }: {
  icon: IconName;
  label: string;
  onPress: () => void;
  testID: string;
  expanded?: boolean;
}): React.ReactElement {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.headerButton, pressed && styles.dimmed]}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      testID={testID}
    >
      <Icon name={icon} size={20} color={SOFT_TEXT} />
    </Pressable>
  );
}

export default function NotificationsSheet({
  visible, onClose, inbox, onNavigate, onOpenSettings, onOpenPairingPlan,
}: NotificationsSheetProps): React.ReactElement {
  const { t } = useTranslation(['notifications', 'common', 'connections']);
  const insets = useSafeAreaInsets();
  const { height: windowHeight, fontScale } = useWindowDimensions();
  const large = fontScale >= LARGE_TEXT;
  const { reduceMotion } = useA11yPreferences();
  const isOffline = useNetInfo().isConnected === false;
  const titleOf = useRowTitle();

  const { notifications: rows, news, isLoading, unreadCount, hasMore, loadMore, refresh } = inbox;
  const notifications = useMemo(() => [...rows, ...news], [rows, news]);
  // Part of the list is missing. Offline has its own words.
  const isError = inbox.isError && !isOffline;

  const [openId, setOpenId] = useState<string | null>(null);
  const [menuTop, setMenuTop] = useState<number | null>(null);
  const [snack, setSnack] = useState<Snack | null>(null);
  const [answering, setAnswering] = useState<Record<string, Answer>>({});
  const [failed, setFailed] = useState<Record<string, FailedAnswer>>({});
  const [now, setNow] = useState(() => Date.now());
  const [refreshing, setRefreshing] = useState(false);

  // ── Opening and closing the sheet ──
  const pinned = useRef(new Set<string>());
  useEffect(() => {
    if (!visible) return undefined;
    setNow(Date.now());
    const clock = setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      clearInterval(clock);
      pinned.current = new Set();
      setOpenId(null);
      setMenuTop(null);
      setSnack(null);
      setFailed({});
    };
  }, [visible]);

  // A row that needed the person keeps its place until the list opens again.
  const sections = useMemo<BellGroup[]>(() => {
    if (visible) for (const row of rows) if (needsYou(row)) pinned.current.add(row.id);
    return groupRows(rows, news, new Date(now), pinned.current);
  }, [rows, news, now, visible]);

  // ── The message at the bottom ──
  const snackId = useRef(0);
  const say = useCallback((text: string, undo?: Snack['undo']): number => {
    snackId.current += 1;
    setSnack({ id: snackId.current, text, undo });
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(text);
    return snackId.current;
  }, []);
  const snackShown = snack?.id;
  useEffect(() => {
    if (snackShown === undefined) return undefined;
    const timer = setTimeout(() => setSnack(null), SNACK_MS);
    return () => clearTimeout(timer);
  }, [snackShown]);

  const undo = useCallback(async (back: () => Promise<boolean>) => {
    setSnack(null);
    if (!(await back())) say(t('notifications:actions.failed'));
  }, [say, t]);

  // ── Removing ──
  const afterRemoval = useCallback((removal: NotificationRemoval, words: (count: number) => string) => {
    const id = say(words(removal.count), removal.undo);
    void removal.settled.then(({ ok, count }) => {
      if (!ok) say(t('notifications:removed.failed'));
      // The server also cleared read rows this phone had not loaded.
      else if (count !== removal.count) setSnack((shown) => (shown?.id === id ? { ...shown, text: words(count) } : shown));
    });
  }, [say, t]);

  const { removeNotifications, removeNews, clearRead } = inbox;
  const remove = useCallback((item: BellItem) => {
    if (isOffline) return;
    setOpenId((id) => (id === item.id ? null : id));
    afterRemoval(item.news ? removeNews() : removeNotifications([item.id]), () => t('notifications:removed.one'));
  }, [afterRemoval, isOffline, removeNews, removeNotifications, t]);

  const clearAllRead = useCallback(() => {
    setMenuTop(null);
    // With part of the list missing, only the server knows whether anything read is left.
    if (!hasMore && !isLoading && !inbox.isError && !notifications.some((n) => n.is_read && !requestOf(n))) {
      say(t('notifications:removed.nothing'));
      return;
    }
    setOpenId(null);
    afterRemoval(clearRead(), (count) => (
      count === 0 ? t('notifications:removed.nothing') : t('notifications:removed.count', { count })
    ));
  }, [afterRemoval, clearRead, hasMore, inbox.isError, isLoading, notifications, say, t]);

  // ── Going to a row's screen ──
  const going = useRef(false);
  const go = useCallback(async (row: ServerNotification) => {
    const dest = destinationOf(row, resolve);
    if (!dest || going.current) return;
    going.current = true;
    try {
      const gone = isOffline || requestOf(row) ? null : await goneItem(dest);
      if (gone) {
        say(t(`notifications:push.${gone}`));
        return;
      }
      onClose();
      onNavigate(tapData(row));
    } finally {
      going.current = false;
    }
  }, [isOffline, onClose, onNavigate, say, t]);

  // ── Tapping a row ──
  const { markAsRead, markNewsRead } = inbox;
  const press = useCallback((item: BellItem) => {
    const { row } = item;
    if (openId === item.id) {
      if (!item.news && destinationOf(row, resolve)) void go(row);
      else setOpenId(null);
      return;
    }
    if (!isOffline) {
      if (item.news) void markNewsRead();
      else if (!row.is_read) void markAsRead(row.id);
    }
    // A request is answered on the closed row; its body opens the person or the plan.
    if (requestOf(row)) void go(row);
    else setOpenId(item.id);
  }, [go, isOffline, markAsRead, markNewsRead, openId]);

  // The row's button may have grown past the bottom of the list.
  const listRef = useRef<SectionList<BellItem, BellGroup>>(null);
  const rowRefs = useRef(new Map<string, View>());
  useEffect(() => {
    if (!openId) return undefined;
    const timer = setTimeout(() => {
      rowRefs.current.get(openId)?.measureInWindow?.((_x, y, _width, height) => {
        const bottom = windowHeight - insets.bottom - REVEAL_MARGIN;
        if (y + height <= bottom) return;
        const sectionIndex = sections.findIndex((group) => group.data.some((item) => item.id === openId));
        if (sectionIndex < 0) return;
        const fits = height < windowHeight * 0.6;
        listRef.current?.scrollToLocation({
          sectionIndex,
          // Row 0 of a section is its header.
          itemIndex: sections[sectionIndex].data.findIndex((item) => item.id === openId) + 1,
          viewPosition: fits ? 1 : 0,
          viewOffset: fits ? -(REVEAL_MARGIN + insets.bottom) : 0,
          animated: !reduceMotion,
        });
      });
    }, REVEAL_MS);
    return () => clearTimeout(timer);
    // Only when a row opens: a live row must not scroll the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId]);

  // ── Answering a request ──
  const locked = useRef(new Set<string>());
  const answer = useCallback(async (row: ServerNotification, choice: Answer) => {
    const request = requestOf(row);
    // The second of two fast taps lands before the buttons are drawn locked.
    if (!request || isOffline || locked.current.has(row.id)) return;
    locked.current.add(row.id);
    const send = {
      friend: { accept: inbox.acceptFriendRequest, decline: inbox.declineFriendRequest },
      pair: { accept: inbox.acceptPairRequest, decline: inbox.declinePairRequest },
      plan: { accept: inbox.acceptCollaborationInvite, decline: inbox.declineCollaborationInvite },
    }[request.kind][choice];
    const without = <T,>(all: Record<string, T>): Record<string, T> => {
      const { [row.id]: _done, ...rest } = all;
      return rest;
    };
    setAnswering((all) => ({ ...all, [row.id]: choice }));
    setFailed(without);
    try {
      await send(request.id, row.id);
    } catch (error) {
      const limit = pairLimitOf(error, row.user_id);
      if (limit === 'mine') {
        onOpenPairingPlan();
        return;
      }
      if (limit === 'theirs') {
        const name = typeof row.data?.senderName === 'string' ? row.data.senderName.trim() : '';
        say(t('connections:fs_friends_pair_waiting', { name: name || t('connections:af_this_friend') }));
        return;
      }
      console.warn('[NotificationsSheet] answer failed:', error);
      setFailed((all) => ({ ...all, [row.id]: { answer: choice, again: !isFinalRefusal(error) } }));
      AccessibilityInfo.announceForAccessibility(t('notifications:actions.failed'));
    } finally {
      locked.current.delete(row.id);
      setAnswering(without);
    }
  }, [inbox, isOffline, onOpenPairingPlan, say, t]);

  // A settled row says its result aloud: the button that had the focus is gone.
  const wasWaiting = useRef(new Set<string>());
  useEffect(() => {
    for (const row of rows) {
      if (requestOf(row)) wasWaiting.current.add(row.id);
      else if (wasWaiting.current.delete(row.id) && visible && settledAnswer(row)) {
        AccessibilityInfo.announceForAccessibility(titleOf({ id: row.id, row }));
      }
    }
  }, [rows, titleOf, visible]);

  const pull = useCallback(async () => {
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      setRefreshing(false);
    }
  }, [refresh]);

  // ── Drawing ──
  const renderItem = ({ item, index }: { item: BellItem; index: number }): React.ReactElement => (
    <View
      ref={(view) => {
        if (view) rowRefs.current.set(item.id, view);
        else rowRefs.current.delete(item.id);
      }}
      collapsable={false}
    >
      <NotificationRow
        item={item}
        now={now}
        open={openId === item.id}
        divided={index > 0}
        large={large}
        reduceMotion={reduceMotion}
        offline={isOffline}
        answering={answering[item.id] ?? null}
        failed={failed[item.id] ?? null}
        button={item.news ? null : buttonOf(item.row)}
        newsButton={buttonOf}
        onPress={() => press(item)}
        onGo={(row) => void go(row)}
        onFold={() => setOpenId(null)}
        onRemove={() => remove(item)}
        onAnswer={(choice) => void answer(item.row, choice)}
      />
    </View>
  );

  const renderSectionHeader = ({ section }: { section: BellGroup }): React.ReactElement => (
    <Text
      accessibilityRole="header"
      style={[styles.sectionHeader, section === sections[0] && styles.sectionHeaderFirst]}
    >
      {t(`notifications:dateGroups.${section.name}`)}
    </Text>
  );

  const renderSkeleton = (count = 6): React.ReactElement => (
    <View
      style={styles.skeletonContainer}
      testID="notifications-loading"
      accessible
      accessibilityState={{ busy: true }}
      accessibilityLabel={t('common:loading')}
    >
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={styles.skeletonRow}>
          <View style={styles.skeletonPicture} />
          <View style={styles.skeletonWords}>
            <View style={styles.skeletonTitle} />
            <View style={styles.skeletonLine} />
          </View>
        </View>
      ))}
    </View>
  );

  const retryButton = (
    <Pressable
      style={({ pressed }) => [styles.retryButton, (pressed || refreshing) && styles.dimmed]}
      onPress={() => void pull()}
      disabled={refreshing}
      accessibilityRole="button"
      accessibilityState={{ busy: refreshing, disabled: refreshing }}
      testID="notifications-retry"
    >
      <Text style={styles.retryButtonText}>{t('notifications:errorState.tryAgain')}</Text>
    </Pressable>
  );
  const failure = (style: object): React.ReactElement => (
    <View style={style} testID="notifications-error">
      <Text style={styles.centerTitle}>{t('notifications:errorState.title')}</Text>
      {retryButton}
    </View>
  );

  // ORCH-1336: nothing above the list may grow. Anything here that does would split
  // the sheet with it and push the rows down.
  const renderBody = () => {
    if (notifications.length === 0) {
      if (isLoading) return renderSkeleton();
      if (isError) return failure(styles.centerState);
      if (isOffline) {
        return (
          <View style={styles.centerState} testID="notifications-offline-empty">
            <Text style={styles.centerTitle}>{t('notifications:offline.banner')}</Text>
          </View>
        );
      }
      return (
        <View style={styles.centerState} testID="notifications-empty">
          <View style={styles.emptyIconCircle}>
            <Icon name="notifications-outline" size={26} color={SOFT_TEXT} />
          </View>
          <Text style={styles.centerTitle}>{t('notifications:emptyState.title')}</Text>
          <Text style={styles.centerText}>{t('notifications:emptyState.subtitle')}</Text>
        </View>
      );
    }

    // What loaded stays below; these say it is not all of it.
    if (isError) return failure(styles.partState);
    if (isLoading && !isOffline) return renderSkeleton(2);
    if (!(isOffline && notifications.length > 0)) {
      return null;
    }
    return (
      <View style={styles.offlineBanner} testID="notifications-offline-banner-wrap">
        <Icon name="cloud-offline-outline" size={16} color={SOFT_TEXT} />
        <Text style={styles.offlineBannerText}>{t('notifications:offline.banner')}</Text>
      </View>
    );
  };

  // Rows to show. With none, the body draws its own words instead.
  const isPopulated = notifications.length > 0;

  const moreRef = useRef<View>(null);
  const openMenu = (): void => {
    moreRef.current?.measureInWindow((_x, y, _width, height) => setMenuTop(y + height));
  };

  const header = (
    <View style={styles.header}>
      {/* One long word in some languages: it gets smaller rather than break in the middle. */}
      <Text
        style={[styles.headerTitle, large && styles.headerTitleAlone]}
        accessibilityRole="header"
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.3}
      >
        {t('notifications:header.title')}
      </Text>
      <View style={styles.headerButtons}>
        {unreadCount > 0 && !isOffline ? (
          <HeaderButton
            icon="checkmark-done"
            label={t('notifications:header.markAllRead')}
            onPress={() => void inbox.markAllAsRead()}
            testID="notifications-mark-all"
          />
        ) : null}
        <View ref={moreRef} collapsable={false}>
          <HeaderButton
            icon="ellipsis-horizontal"
            label={t('notifications:header.more')}
            onPress={openMenu}
            expanded={menuTop !== null}
            testID="notifications-more"
          />
        </View>
        <HeaderButton icon="close" label={t('common:close')} onPress={onClose} testID="notifications-close" />
      </View>
    </View>
  );

  const menuItem = (icon: IconName, label: string, onPress: () => void, testID: string): React.ReactElement => (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.menuItem, pressed && styles.menuItemPressed]}
      accessibilityRole="menuitem"
      accessibilityLabel={label}
      testID={testID}
    >
      <Icon name={icon} size={18} color="#FFFFFF" />
      <Text style={styles.menuText}>{label}</Text>
    </Pressable>
  );

  const overlay = menuTop === null && snack === null ? null : (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {snack ? (
        <View
          style={[styles.snack, { bottom: Math.max(insets.bottom, 22) }]}
          accessibilityLiveRegion="polite"
          testID="notifications-snack"
        >
          <Text style={styles.snackText}>{snack.text}</Text>
          {snack.undo ? (
            <Pressable
              onPress={() => void undo(snack.undo as () => Promise<boolean>)}
              style={({ pressed }) => [styles.snackButton, pressed && styles.dimmed]}
              accessibilityRole="button"
              testID="notifications-undo"
            >
              <Text style={styles.snackButtonText}>{t('notifications:actions.undo')}</Text>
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
            accessibilityLabel={t('common:close')}
            testID="notifications-menu-backdrop"
          />
          <View style={[styles.menu, { top: menuTop }]} accessibilityViewIsModal onAccessibilityEscape={() => setMenuTop(null)}>
            {isOffline ? null : menuItem('checkmark-done', t('notifications:actions.clearRead'), clearAllRead, 'notifications-clear-read')}
            {menuItem('settings-outline', t('notifications:actions.settings'), () => {
              setMenuTop(null);
              onOpenSettings();
            }, 'notifications-settings')}
          </View>
        </>
      ) : null}
    </View>
  );

  // Android's Back closes the menu first, then the list.
  const closeMenu = (): boolean => {
    if (menuTop === null) return false;
    setMenuTop(null);
    return true;
  };

  return (
    <BaseBottomSheet
      visible={visible}
      onClose={onClose}
      onBack={closeMenu}
      theme="dark"
      // ORCH-1064: its own window, above the bottom bar, so the list can scroll.
      wrapInRNModal={true}
      snapPoints={SHEET_SNAP_POINTS}
      backgroundStyle={styles.sheetBackground}
      handleStyle={styles.handle}
      accessibilityLabel={t('notifications:header.title')}
      scrollMode="sectionlist"
      scrollProps={
        isPopulated
          ? {
              sections,
              ref: listRef,
              keyExtractor: (item: BellItem) => item.id,
              renderItem,
              renderSectionHeader,
              stickySectionHeadersEnabled: false,
              showsVerticalScrollIndicator: false,
              // Room for the message at the bottom under the last row.
              contentContainerStyle: { paddingBottom: Math.max(insets.bottom, 16) + 64 },
              onEndReached: () => {
                if (hasMore && !isOffline) void loadMore();
              },
              onEndReachedThreshold: 0.3,
              refreshControl: (
                <RefreshControl refreshing={refreshing} onRefresh={() => void pull()} tintColor={QUIET_TEXT} />
              ),
            }
          : undefined
      }
      header={header}
      overlay={overlay}
    >
      {renderBody()}
    </BaseBottomSheet>
  );
}

const styles = StyleSheet.create({
  // Solid on every phone: Android draws see-through sheets with a visible edge.
  sheetBackground: {
    backgroundColor: friendsSheet.sheetBg,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
  },
  handle: { width: 36, height: 4, borderRadius: 2, backgroundColor: 'rgba(255, 255, 255, 0.24)' },
  dimmed: { opacity: 0.6 },
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    paddingTop: 6,
    paddingBottom: 6,
    paddingStart: 16,
    paddingEnd: 8,
  },
  headerTitle: {
    flexGrow: 1,
    flexShrink: 1,
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '700',
    letterSpacing: -0.3,
    color: '#FFFFFF',
  },
  headerTitleAlone: { width: '100%', lineHeight: undefined, paddingEnd: 8 },
  headerButtons: { flexDirection: 'row', marginStart: 'auto' },
  headerButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  sectionHeader: {
    paddingTop: 14,
    paddingBottom: 6,
    paddingHorizontal: 16,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
    color: QUIET_TEXT,
  },
  sectionHeaderFirst: { paddingTop: 4 },
  offlineBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: friendsSheet.fieldBg,
  },
  offlineBannerText: { flexShrink: 1, fontSize: 14, lineHeight: 19, color: SOFT_TEXT },
  centerState: { alignItems: 'center', paddingHorizontal: 32, paddingTop: 72, gap: 6 },
  partState: { alignItems: 'center', paddingHorizontal: 16, paddingTop: 4, paddingBottom: 10 },
  emptyIconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    marginBottom: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: friendsSheet.ghostButtonBg,
  },
  centerTitle: { fontSize: 17, lineHeight: 23, fontWeight: '600', color: '#FFFFFF', textAlign: 'center' },
  centerText: { fontSize: 14, lineHeight: 20, color: SOFT_TEXT, textAlign: 'center' },
  retryButton: {
    minHeight: 44,
    marginTop: 12,
    paddingHorizontal: 20,
    paddingVertical: 11,
    borderRadius: 22,
    justifyContent: 'center',
    backgroundColor: colors.accent,
  },
  retryButtonText: { fontSize: 15, lineHeight: 20, fontWeight: '600', color: '#FFFFFF' },
  skeletonContainer: { paddingTop: 8 },
  skeletonRow: { flexDirection: 'row', gap: 12, minHeight: 60, paddingVertical: 10, paddingHorizontal: 16 },
  skeletonPicture: { width: 40, height: 40, borderRadius: 10, backgroundColor: friendsSheet.fieldBg },
  skeletonWords: { flex: 1, justifyContent: 'center', gap: 8 },
  skeletonTitle: { width: '62%', height: 12, borderRadius: 6, backgroundColor: friendsSheet.fieldBg },
  skeletonLine: { width: '40%', height: 10, borderRadius: 5, backgroundColor: friendsSheet.cardBg },
  snack: {
    position: 'absolute',
    start: 12,
    end: 12,
    minHeight: 52,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    paddingStart: 16,
    paddingEnd: 6,
    borderRadius: 16,
    backgroundColor: '#33363E',
  },
  snackText: { flexGrow: 1, flexShrink: 1, paddingVertical: 12, fontSize: 14, lineHeight: 19, color: '#FFFFFF' },
  snackButton: { minHeight: 44, minWidth: 44, paddingHorizontal: 12, justifyContent: 'center', alignItems: 'center' },
  snackButtonText: { fontSize: 14, lineHeight: 19, fontWeight: '600', color: MINGLA_ORANGE },
  menu: {
    position: 'absolute',
    end: 12,
    maxWidth: '90%',
    minWidth: 200,
    paddingVertical: 4,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: friendsSheet.segmentActiveBg,
  },
  menuItem: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  menuItemPressed: { backgroundColor: 'rgba(255, 255, 255, 0.05)' },
  menuText: { flexShrink: 1, fontSize: 15, lineHeight: 20, color: '#FFFFFF' },
});
