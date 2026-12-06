/**
 * #4734 — the message list every Host chat shares: an `inverted` FlatList
 * (the Explorer's MessageInterface pattern, and #2649's cure for the blank
 * list). The newest row is pinned to the bottom edge by construction, so the
 * keyboard, a growing composer or loading earlier messages cannot hide it.
 *
 * It NEVER uses SmartScrollView's ScrollView (the keyboard-aware one adds a
 * keyboard-height spacer under the content) and NEVER calls scrollToEnd (it
 * would land in that spacer). "Newest" is offset 0 here.
 *
 *   - Opens on the newest message; sending, or a message arriving while you
 *     are at the newest end, follows it.
 *   - While you are scrolled up an incoming message leaves the view alone and
 *     shows a "New message" pill that takes you to it.
 *   - Earlier messages load from `onEndReached` (and a visible button).
 *   - States: loading, error with Retry, empty. Offline is the error state
 *     (there is no connectivity detector in the Host app).
 */
import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";

import { hostChatTokens } from "./hostChatTokens";
import { color, radius, space } from "../../constants/designSystem";
import { Icon } from "../ui/Icon";
import { THREAD_JUMP_DISTANCE, THREAD_NEWEST_THRESHOLD, invertedThreadAction, type HostChatRow } from "./hostChatRows";

/** Where a message sits in the newest-first rows (never a day separator). */
function messageIndex<T>(rows: readonly HostChatRow<T>[], id: string): number {
  return rows.findIndex((row) => row.type !== "day" && row.key === id);
}

export interface HostChatThreadHandle {
  /** Scrolls a message into view (the brand thread's `focus`). */
  scrollToMessage: (id: string) => void;
  /** Back to the newest end. */
  scrollToLatest: (animated?: boolean) => void;
}

export interface HostChatThreadProps<T> {
  /** Rows NEWEST FIRST (buildHostChatRows). */
  rows: readonly HostChatRow<T>[];
  renderRow: (row: HostChatRow<T>) => React.ReactElement | null;
  status: "loading" | "error" | "ready";
  loadingLabel: string;
  errorText?: string;
  retryLabel: string;
  onRetry: () => void;
  /** Shown instead of the list when status is "ready" and there are no rows. */
  empty?: React.ReactNode;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadEarlier?: () => void;
  /** In the reader's language (#4734 retest: no English default). */
  loadEarlierLabel: string;
  /** The newest MESSAGE's id (not a day separator's) and whether you sent it. */
  newestMessageId: string | null;
  newestIsMine: boolean;
  /** The pill words; always the caller's translation (no English default). */
  newMessageLabel: string;
  /**
   * Shown at the oldest end (visually the top), under Load earlier: a
   * thread's own context (the enquiry's "About" card, "Start of the team").
   */
  listTop?: React.ReactNode;
  /** Shown at the newest end (visually the bottom): pending uploads, actions. */
  listBottom?: React.ReactNode;
  /**
   * Scrolls this message into view once it is among the rows (the brand
   * thread's `focus` / Show in chat). A new `focusKey` repeats the request
   * for the same message.
   */
  focusMessageId?: string | null;
  focusKey?: number;
  /** When set, a "Jump to latest" button shows while you are far from the newest end. */
  jumpLabel?: string;
  jumpTestID?: string;
  handleRef?: React.Ref<HostChatThreadHandle>;
  testID?: string;
}

export function HostChatThread<T>({
  rows,
  renderRow,
  status,
  loadingLabel,
  errorText,
  retryLabel,
  onRetry,
  empty,
  hasMore = false,
  loadingMore = false,
  onLoadEarlier,
  loadEarlierLabel,
  newestMessageId,
  newestIsMine,
  newMessageLabel,
  listTop,
  listBottom,
  focusMessageId = null,
  focusKey = 0,
  jumpLabel,
  jumpTestID,
  handleRef,
  testID,
}: HostChatThreadProps<T>): React.ReactElement {
  const listRef = useRef<FlatList<HostChatRow<T>>>(null);
  const offsetRef = useRef(0);
  const seenNewestRef = useRef<string | null>(null);
  const focusedRef = useRef<string | null>(null);
  const [pill, setPill] = useState(false);
  const [far, setFar] = useState(false);

  const scrollToLatest = useCallback((animated = true): void => {
    listRef.current?.scrollToOffset({ offset: 0, animated });
  }, []);

  const scrollToMessage = useCallback(
    (id: string): void => {
      const index = messageIndex(rows, id);
      if (index < 0) return;
      listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
    },
    [rows],
  );

  // `focus`: land on the message once it is among the rows (it may arrive
  // with an older page). Once per request; the list's own newest-end start is
  // left alone when there is no request.
  useEffect(() => {
    if (status !== "ready" || !focusMessageId) return;
    const request = `${focusMessageId}:${focusKey}`;
    if (focusedRef.current === request) return;
    const index = messageIndex(rows, focusMessageId);
    if (index < 0) return;
    focusedRef.current = request;
    listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
  }, [focusKey, focusMessageId, rows, status]);

  useImperativeHandle(handleRef, () => ({ scrollToMessage, scrollToLatest }), [scrollToMessage, scrollToLatest]);

  // A new newest message: follow it, or offer the pill.
  useEffect(() => {
    if (status !== "ready") return;
    const action = invertedThreadAction({
      previousNewestId: seenNewestRef.current,
      newestId: newestMessageId,
      offsetY: offsetRef.current,
      newestIsMine,
    });
    seenNewestRef.current = newestMessageId;
    if (action === "follow") {
      setPill(false);
      scrollToLatest(true);
    } else if (action === "pill") {
      setPill(true);
    }
  }, [newestMessageId, newestIsMine, status, scrollToLatest]);

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const y = event.nativeEvent.contentOffset.y;
    offsetRef.current = y;
    if (y <= THREAD_NEWEST_THRESHOLD) setPill(false);
    const nextFar = y > THREAD_JUMP_DISTANCE;
    setFar((current) => (current === nextFar ? current : nextFar));
  }, []);

  const showNewest = useCallback((): void => {
    setPill(false);
    setFar(false);
    scrollToLatest(true);
  }, [scrollToLatest]);

  const onScrollToIndexFailed = useCallback(
    (info: { index: number; averageItemLength: number }): void => {
      listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
      setTimeout(() => {
        listRef.current?.scrollToIndex({ index: info.index, viewPosition: 0.5, animated: true });
      }, 120);
    },
    [],
  );

  if (status === "loading") {
    return (
      <View style={styles.state} testID={testID ? `${testID}-loading` : undefined}>
        <ActivityIndicator color={color.text2} accessibilityLabel={loadingLabel} />
      </View>
    );
  }
  if (status === "error") {
    return (
      <View style={styles.state} testID={testID ? `${testID}-error` : undefined}>
        <Text style={styles.stateText}>{errorText ?? ""}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={retryLabel} onPress={onRetry} style={styles.chip}>
          <Text style={styles.chipText}>{retryLabel}</Text>
        </Pressable>
      </View>
    );
  }
  const framed = listTop !== undefined || listBottom !== undefined;
  if (rows.length === 0 && !framed) {
    return <View style={styles.state} testID={testID ? `${testID}-empty` : undefined}>{empty ?? null}</View>;
  }
  const earlier = hasMore ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={loadEarlierLabel}
      onPress={onLoadEarlier}
      style={[styles.chip, styles.earlier]}
      testID={testID ? `${testID}-load-earlier` : undefined}
    >
      {loadingMore ? <ActivityIndicator color={color.text2} /> : <Text style={styles.chipText}>{loadEarlierLabel}</Text>}
    </Pressable>
  ) : null;

  return (
    <View style={styles.wrap}>
      <FlatList
        ref={listRef}
        inverted
        data={rows as HostChatRow<T>[]}
        keyExtractor={(row) => row.key}
        renderItem={({ item }) => renderRow(item)}
        style={styles.list}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={64}
        maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: THREAD_NEWEST_THRESHOLD }}
        onEndReached={hasMore && !loadingMore ? onLoadEarlier : undefined}
        onEndReachedThreshold={0.4}
        onScrollToIndexFailed={onScrollToIndexFailed}
        // Inverted: the footer is the oldest end (top), the header the newest (bottom).
        ListFooterComponent={earlier || listTop ? <>{earlier}{listTop}</> : null}
        ListHeaderComponent={listBottom ? <>{listBottom}</> : null}
        ListEmptyComponent={framed && empty ? <>{empty}</> : null}
        testID={testID}
      />
      {pill ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={newMessageLabel}
          onPress={showNewest}
          style={styles.pill}
          testID={testID ? `${testID}-new-message` : undefined}
        >
          <Icon name="chevD" size={14} color={color.ink} />
          <Text style={styles.pillText}>{newMessageLabel}</Text>
        </Pressable>
      ) : far && jumpLabel ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={jumpLabel}
          onPress={showNewest}
          style={styles.pill}
          testID={jumpTestID ?? (testID ? `${testID}-jump-latest` : undefined)}
        >
          <Icon name="chevD" size={14} color={color.ink} />
          <Text style={styles.pillText}>{jumpLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  list: { flex: 1 },
  content: { paddingHorizontal: space[3], paddingVertical: space[3] },
  state: { flex: 1, padding: space[6], alignItems: "center", justifyContent: "center", gap: space[4] },
  stateText: { color: hostChatTokens.textSecondary, fontSize: 14, lineHeight: 20, textAlign: "center" },
  chip: {
    minHeight: 34,
    paddingHorizontal: space[4],
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: hostChatTokens.hairline,
    backgroundColor: hostChatTokens.surfaceRaised,
    alignItems: "center",
    justifyContent: "center",
  },
  chipText: { color: hostChatTokens.textPrimary, fontSize: 13, fontWeight: "600" },
  earlier: { alignSelf: "center", marginVertical: space[3] },
  pill: {
    position: "absolute",
    bottom: space[2],
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    borderRadius: radius.full,
    backgroundColor: color.paper,
  },
  pillText: { fontSize: 12, fontWeight: "700", color: color.ink },
});
