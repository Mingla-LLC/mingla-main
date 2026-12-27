/**
 * useNotifications — Server-synced notification hook with Supabase Realtime.
 *
 * Replaces the old useInAppNotifications hook (AsyncStorage-based).
 * Uses React Query for fetching/caching and Supabase Realtime for live updates.
 */
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useIsRestoring, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { supabase } from '../services/supabase';
import * as Haptics from 'expo-haptics';
import { mixpanelService } from '../services/mixpanelService';
import { clearNotificationBadge } from '../services/oneSignalService';
import { circleKeys } from './queryKeys';
import { notePostgresNotification } from '../utils/notificationsLive';
import {
  INBOX_PAGE,
  INBOX_READ_MAX,
  InboxLedger,
  NEWS_LIMIT,
  NEWS_STACK,
  PAYMENT_KINDS,
  REQUEST_KINDS,
  asRead,
  isExplorerNotificationType,
  isWaitingRequest,
  mergeRows,
  newestFirst,
  placeOf,
} from '../utils/notificationInbox';

export { isExplorerNotificationType };

// ── Types ────────────────────────────────────────────────────────────────────

export interface ServerNotification {
  id: string;
  user_id: string;
  type: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  actor_id: string | null;
  related_id: string | null;
  related_type: string | null;
  is_read: boolean;
  read_at: string | null;
  push_sent: boolean;
  created_at: string;
  expires_at: string | null;
  // #4931 — filled when the row is saved. Absent on rows cached by an older version.
  /** The line under the title while the row is closed, in the person's language. */
  short_line?: string | null;
  picture_url?: string | null;
  /** Empty: the row stands alone and counts. 'mingla_news': the From Mingla row. */
  stack?: string | null;
  deleted_at?: string | null;
  in_app_suppressed_at?: string | null;
}

/** #4931 — rows taken out of the list, and the way back. */
export interface NotificationRemoval {
  /** The rows that left the list at once. */
  count: number;
  /** ok is false when nothing was removed and the rows are back. */
  settled: Promise<{ ok: boolean; count: number }>;
  /** Brings back exactly what was removed. False when it could not. */
  undo: () => Promise<boolean>;
}

export interface UseNotificationsOptions {
  /**
   * Runs after a collaboration invite is accepted or declined from notification actions.
   * Use this to refresh the home pill bar (it does not follow React Query alone).
   */
  onCollaborationInviteResolved?: () => void | Promise<void>;
}

export interface UseNotificationsReturn {
  /** Rows that stand alone, newest first. */
  notifications: ServerNotification[];
  /** The latest "From Mingla" rows. They never count. */
  news: ServerNotification[];
  unreadCount: number;
  /** Part of the list is not here yet: the rows that stand alone, From Mingla, or both. */
  isLoading: boolean;
  /** Part of the list could not be loaded, so what is here is not all of it. */
  isError: boolean;

  // Mutations
  markAsRead: (notificationId: string) => Promise<void>;
  markAllAsRead: () => Promise<void>;
  markNewsRead: () => Promise<void>;
  removeNotifications: (ids: string[]) => NotificationRemoval;
  /** Removes every read row of this app, except a request still waiting. */
  clearRead: () => NotificationRemoval;
  /** Removes the whole "From Mingla" row. */
  removeNews: () => NotificationRemoval;

  // Pagination
  hasMore: boolean;
  loadMore: () => Promise<void>;

  // Refresh
  refresh: () => Promise<void>;

  // Answers. Each rejects when the request still waits, so the row can offer Try again.
  acceptFriendRequest: (requestId: string, notificationId: string) => Promise<void>;
  declineFriendRequest: (requestId: string, notificationId: string) => Promise<void>;
  acceptPairRequest: (requestId: string, notificationId: string) => Promise<void>;
  declinePairRequest: (requestId: string, notificationId: string) => Promise<void>;
  acceptCollaborationInvite: (inviteId: string, notificationId: string) => Promise<void>;
  declineCollaborationInvite: (inviteId: string, notificationId: string) => Promise<void>;

  // Action state tracking
  pendingActions: Set<string>;
}

// ── Query key factory ────────────────────────────────────────────────────────

// `all` holds a FLAT array of rows. #4943's friend-request watcher reads it, so paging must not
// change its shape.
export const notificationKeys = {
  all: (userId: string) => ['notifications', userId] as const,
  news: (userId: string) => ['notifications-news', userId] as const,
  unreadCount: (userId: string) => ['notifications', 'unread', userId] as const,
};

// ── What happened since a read started (one per signed-in person) ────────────

let ledger: { userId: string; book: InboxLedger<ServerNotification> } | null = null;

function ledgerOf(userId: string): InboxLedger<ServerNotification> {
  if (ledger?.userId !== userId) ledger = { userId, book: new InboxLedger<ServerNotification>() };
  return ledger.book;
}

type Lists = (rows: ServerNotification[], place: 'list' | 'news') => ServerNotification[];

/** Change both cached lists. A list that has not loaded yet is left alone. */
function changeLists(queryClient: QueryClient, userId: string, change: Lists): void {
  queryClient.setQueryData<ServerNotification[]>(notificationKeys.all(userId), (old) => (old ? change(old, 'list') : old));
  queryClient.setQueryData<ServerNotification[]>(notificationKeys.news(userId), (old) => (old ? change(old, 'news') : old));
}

function heldRows(queryClient: QueryClient, userId: string): ServerNotification[] {
  return [
    ...(queryClient.getQueryData<ServerNotification[]>(notificationKeys.all(userId)) ?? []),
    ...(queryClient.getQueryData<ServerNotification[]>(notificationKeys.news(userId)) ?? []),
  ];
}

function takeOut(queryClient: QueryClient, userId: string, ids: string[]): void {
  if (ids.length === 0) return;
  changeLists(queryClient, userId, (rows) => rows.filter((n) => !ids.includes(n.id)));
}

/** Put rows in the list they belong to, and out of the other one. */
function putIn(queryClient: QueryClient, userId: string, rows: ServerNotification[]): void {
  if (rows.length === 0) return;
  const ids = new Set(rows.map((r) => r.id));
  changeLists(queryClient, userId, (held, place) => {
    const next = mergeRows(held.filter((n) => !ids.has(n.id)), rows.filter((r) => placeOf(r) === place));
    return place === 'news' ? next.slice(0, NEWS_LIMIT) : next;
  });
}

/** The server deleted, removed or hid these rows. */
export function removeNotificationsFromCache(queryClient: QueryClient, userId: string, ids: string[]): void {
  for (const id of ids) ledgerOf(userId).gone(id);
  takeOut(queryClient, userId, ids);
}

const COLLABORATION_INVITE_NOTIFICATION_TYPE = 'collaboration_invite_received';

/**
 * A request was answered. The database settles its row in the same step, so read the row again and
 * show what it says now. It never deletes anything.
 */
async function rereadRows(queryClient: QueryClient, userId: string, ids: string[]): Promise<ServerNotification[]> {
  const rows = await fetchNotificationsByIds(userId, ids);
  const found = new Set(rows.map((r) => r.id));
  removeNotificationsFromCache(queryClient, userId, ids.filter((id) => !found.has(id)));
  patchNotificationsInCache(queryClient, userId, rows);
  return rows;
}

async function settleRows(queryClient: QueryClient, userId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  try {
    await rereadRows(queryClient, userId, ids);
  } catch (error) {
    console.warn('[useNotifications] could not re-read an answered request:', error);
    await queryClient.invalidateQueries({ queryKey: notificationKeys.all(userId) });
  }
}

/** A plan invite was answered outside the bell. */
export function settleCollaborationInviteNotifications(
  userId: string,
  queryClient: QueryClient,
  opts: { sessionId: string; inviteId?: string }
): Promise<void> {
  const ids = heldRows(queryClient, userId).filter((n) => {
    if (n.type !== COLLABORATION_INVITE_NOTIFICATION_TYPE) return false;
    const about = [n.related_id, n.data?.sessionId, n.data?.inviteId];
    return about.includes(opts.sessionId) || (opts.inviteId !== undefined && about.includes(opts.inviteId));
  }).map((n) => n.id);
  return settleRows(queryClient, userId, ids);
}

/** A friend or pair request was answered outside the bell (useFriends, usePairings). */
export function settleNotificationByEntity(
  userId: string,
  queryClient: QueryClient,
  opts: { relatedId: string; type: string }
): Promise<void> {
  const ids = heldRows(queryClient, userId)
    .filter((n) => n.type === opts.type && n.related_id === opts.relatedId)
    .map((n) => n.id);
  return settleRows(queryClient, userId, ids);
}

// ── Is it all here? ──────────────────────────────────────────────────────────

type ListPart = 'ready' | 'loading' | 'failed';

/**
 * One of the two reads, each judged on its own so the other's rows never stand in for it. Rows
 * already on screen beat a failed refresh; an empty answer counts only when a read gave it.
 */
function partOf(rows: number, held: boolean, failed: boolean, coming: boolean): ListPart {
  if (rows > 0) return 'ready';
  if (held) return failed ? 'failed' : 'ready';
  // Never read, and nothing is on its way: it failed, or the read is held back for want of a network.
  return coming ? 'loading' : 'failed';
}

// ── Fetch functions ──────────────────────────────────────────────────────────

type Cursor = { created_at: string; id: string };

/** Rows that stand alone, newest first. Rows made in the same instant are told apart by id. */
async function fetchNotifications(
  userId: string,
  limit: number = INBOX_PAGE,
  cursor?: Cursor
): Promise<ServerNotification[]> {
  let query = supabase
    .from('notifications')
    .select('*')
    .eq('user_id', userId)
    .not('type', 'like', 'stripe.%')
    .not('type', 'like', 'business.%')
    .not('type', 'like', 'admin.%')
    .is('stack', null)
    .is('deleted_at', null)
    .is('in_app_suppressed_at', null)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit);

  if (cursor) {
    query = query.or(
      `created_at.lt."${cursor.created_at}",and(created_at.eq."${cursor.created_at}",id.lt."${cursor.id}")`
    );
  }

  const { data, error } = await query;

  if (error) {
    console.warn('[useNotifications] Fetch error:', error.message);
    throw error;
  }

  return (data ?? []) as ServerNotification[];
}

/** Requests and payments older than the first page that still need the person. */
async function fetchOlderNeedsYou(userId: string, before: Cursor): Promise<ServerNotification[]> {
  const older = (kinds: readonly string[], unreadOnly: boolean) => {
    const query = supabase
      .from('notifications')
      .select('*')
      .eq('user_id', userId)
      .not('type', 'like', 'stripe.%')
      .not('type', 'like', 'business.%')
      .not('type', 'like', 'admin.%')
      .in('type', [...kinds])
      .is('stack', null)
      .is('deleted_at', null)
      .is('in_app_suppressed_at', null)
      .lt('created_at', before.created_at)
      .order('created_at', { ascending: false })
      .limit(INBOX_PAGE);
    return unreadOnly ? query.eq('is_read', false) : query;
  };
  const answers = await Promise.all([older(REQUEST_KINDS, false), older(PAYMENT_KINDS, true)]);
  return answers.flatMap(({ data, error }) => {
    if (error) throw error;
    return (data ?? []) as ServerNotification[];
  });
}

/** The list as far as it was loaded, corrected for what happened while it was read. */
async function readList(userId: string): Promise<ServerNotification[]> {
  const book = ledgerOf(userId);
  const since = book.start();
  let whole = false;
  try {
    const limit = Math.min(INBOX_READ_MAX, Math.max(INBOX_PAGE, book.window?.size ?? 0));
    const page = await fetchNotifications(userId, limit);
    const oldest = page[page.length - 1] ?? null;
    const complete = page.length < limit;
    const extra = complete || !oldest ? [] : await fetchOlderNeedsYou(userId, oldest);
    book.window = { size: page.length, oldest, complete };
    whole = true;
    return book.reconcile(mergeRows(page, extra), since, 'list');
  } finally {
    book.finish(since, whole);
  }
}

async function readNews(userId: string): Promise<ServerNotification[]> {
  const book = ledgerOf(userId);
  const since = book.start();
  try {
    const { data, error } = await supabase
      .from('notifications')
      .select('*')
      .eq('user_id', userId)
      .not('type', 'like', 'stripe.%')
      .not('type', 'like', 'business.%')
      .not('type', 'like', 'admin.%')
      .eq('stack', NEWS_STACK)
      .is('deleted_at', null)
      .is('in_app_suppressed_at', null)
      .order('created_at', { ascending: false })
      .limit(NEWS_LIMIT);
    if (error) throw error;
    return book.reconcile((data ?? []) as ServerNotification[], since, 'news').slice(0, NEWS_LIMIT);
  } finally {
    book.finish(since, false);
  }
}

/** Every "From Mingla" id, for removing the whole row. */
async function fetchNewsIds(userId: string): Promise<string[]> {
  const ids: string[] = [];
  let before: string | null = null;
  for (;;) {
    let query = supabase
      .from('notifications')
      .select('id')
      .eq('user_id', userId)
      .eq('stack', NEWS_STACK)
      .not('type', 'like', 'stripe.%')
      .not('type', 'like', 'business.%')
      .not('type', 'like', 'admin.%')
      .is('deleted_at', null)
      .order('id', { ascending: false })
      .limit(INBOX_READ_MAX);
    if (before) query = query.lt('id', before);
    const { data, error } = await query;
    if (error) throw error;
    const page = ((data ?? []) as { id: string }[]).map((r) => r.id);
    ids.push(...page);
    if (page.length < INBOX_READ_MAX) return ids;
    before = page[page.length - 1];
  }
}

/**
 * #4943 B13 — catch-up read for the notifications live-update manager: the newest `limit` rows
 * of the list (newest first), which it reconciles with the cache by id on every join and rejoin.
 * Same Explorer filter as fetchNotifications.
 */
export function fetchNotificationsPage(userId: string, limit: number): Promise<ServerNotification[]> {
  return fetchNotifications(userId, limit);
}

/** #4943 B13 — the rows a broadcast named (it carries ids only), From Mingla rows included. */
export async function fetchNotificationsByIds(
  userId: string,
  ids: string[]
): Promise<ServerNotification[]> {
  if (ids.length === 0) return [];
  const { data, error } = await supabase
    .from('notifications')
    .select('*')
    .eq('user_id', userId)
    .not('type', 'like', 'stripe.%')
    .not('type', 'like', 'business.%')
    .not('type', 'like', 'admin.%')
    .is('deleted_at', null)
    .is('in_app_suppressed_at', null)
    .in('id', ids);
  if (error) throw error;
  return (data ?? []) as ServerNotification[];
}

/**
 * #4943 B13 — upsert rows into the notification list cache, deduped by id and kept newest first.
 * Both live paths (postgres_changes and the private broadcast) and catch-up write through this,
 * so a notification delivered twice shows once. Returns the ids that were not in the list before.
 * #4931: Host rows never enter, and From Mingla rows go to their own list.
 */
export function upsertNotificationsInCache(
  queryClient: QueryClient,
  userId: string,
  rows: ServerNotification[]
): string[] {
  const book = ledgerOf(userId);
  const shown = rows.map((row) => book.arrived(row)).filter((row): row is ServerNotification => row !== null);
  const list = shown.filter((row) => placeOf(row) === 'list');
  const held = new Set((queryClient.getQueryData<ServerNotification[]>(notificationKeys.all(userId)) ?? []).map((n) => n.id));
  putIn(queryClient, userId, shown);
  // A list nobody has read is never made out of live rows: it would pass for the whole of it, and
  // would wipe a failed read's words. It is read instead; a read already on its way keeps the row.
  for (const [queryKey, place] of [
    [notificationKeys.all(userId), 'list'],
    [notificationKeys.news(userId), 'news'],
  ] as const) {
    if (queryClient.getQueryData(queryKey) === undefined && shown.some((row) => placeOf(row) === place)) {
      void queryClient.invalidateQueries({ queryKey });
    }
  }
  return list.filter((row) => !held.has(row.id)).map((row) => row.id);
}

/**
 * #4943 B13 — rows the server changed (an `updated` broadcast or a postgres UPDATE). Not a new
 * notification, so no buzz. #4931: a row that left the list comes back when it was restored on
 * another device or got a new message, but only within the part of the list that has loaded.
 */
export function patchNotificationsInCache(
  queryClient: QueryClient,
  userId: string,
  rows: ServerNotification[]
): void {
  if (rows.length === 0) return;
  const book = ledgerOf(userId);
  const held = new Set(heldRows(queryClient, userId).map((n) => n.id));
  const oldest = book.window && !book.window.complete ? book.window.oldest : null;
  const news = queryClient.getQueryData<ServerNotification[]>(notificationKeys.news(userId)) ?? [];
  const loaded = (row: ServerNotification): boolean => {
    if (held.has(row.id)) return true;
    if (placeOf(row) === 'news') {
      return news.length < NEWS_LIMIT || Date.parse(row.created_at) >= Date.parse(news[news.length - 1].created_at);
    }
    return isWaitingRequest(row) || (book.window !== null && (oldest === null || newestFirst(row, oldest) <= 0));
  };
  const hidden = rows.filter((row) => placeOf(row) === 'hidden').map((row) => row.id);
  const shown = rows.map((row) => book.arrived(row)).filter((row): row is ServerNotification => row !== null);
  takeOut(queryClient, userId, hidden);
  putIn(queryClient, userId, shown.filter(loaded));
}

/** The answer already went through; a failed refresh of the plans must not read as a failed answer. */
async function refreshSessions(onResolved: (() => void | Promise<void>) | undefined): Promise<void> {
  try {
    await onResolved?.();
  } catch (error) {
    console.warn('[useNotifications] could not refresh plans after an answer:', error);
  }
}

// ── Hook ─────────────────────────────────────────────────────────────────────

export function useNotifications(
  userId: string | undefined,
  options?: UseNotificationsOptions
): UseNotificationsReturn {
  const queryClient = useQueryClient();
  const [hasMore, setHasMore] = useState(false);
  const [pendingActions, setPendingActions] = useState<Set<string>>(new Set());
  const realtimeChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const onCollaborationInviteResolvedRef = useRef(options?.onCollaborationInviteResolved);
  onCollaborationInviteResolvedRef.current = options?.onCollaborationInviteResolved;

  // ── The two lists ──
  const {
    data: cached,
    dataUpdatedAt,
    isError: listFailed,
    fetchStatus: listFetch,
    refetch,
  } = useQuery<ServerNotification[]>({
    queryKey: notificationKeys.all(userId ?? ''),
    queryFn: () => readList(userId!),
    enabled: !!userId,
    staleTime: 30_000, // 30 seconds
    refetchOnWindowFocus: false,
  });
  const {
    data: cachedNews,
    isError: newsFailed,
    fetchStatus: newsFetch,
    refetch: refetchNews,
  } = useQuery<ServerNotification[]>({
    queryKey: notificationKeys.news(userId ?? ''),
    queryFn: () => readNews(userId!),
    enabled: !!userId,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });

  // A cache saved by an older version can still hold Host rows.
  const notifications = useMemo(() => (cached ?? []).filter((n) => placeOf(n) === 'list'), [cached]);
  const news = useMemo(() => (cachedNews ?? []).filter((n) => placeOf(n) === 'news'), [cachedNews]);

  // Saved rows are still being brought back: nothing has been asked yet.
  const restoring = useIsRestoring();
  const parts: ListPart[] = !userId ? [] : [
    partOf(notifications.length, cached !== undefined, listFailed, restoring || listFetch === 'fetching'),
    partOf(news.length, cachedNews !== undefined, newsFailed, restoring || newsFetch === 'fetching'),
  ];
  const isLoading = parts.includes('loading');
  const isError = parts.includes('failed');

  // Logout clears everything, including what this phone still remembers about the list.
  useEffect(() => {
    if (!userId) ledger = null;
  }, [userId]);

  useEffect(() => {
    if (userId) setHasMore(ledgerOf(userId).window?.complete === false);
  }, [userId, dataUpdatedAt]);

  // ── Unread count: rows that stand alone ──
  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.is_read).length,
    [notifications]
  );

  // ── Realtime subscription ──
  useEffect(() => {
    if (!userId) return;

    const channel = supabase
      .channel(`notifications_realtime_${userId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          const newNotification = payload.new as ServerNotification;
          // #4931: this channel carries every row of the person; the Host app's stay out.
          if (!newNotification?.id || !isExplorerNotificationType(newNotification.type)) return;
          // #4943 B13 side by side: record that postgres_changes delivered it (timing only).
          notePostgresNotification(userId, newNotification.id);
          const inserted = upsertNotificationsInCache(queryClient, userId, [newNotification]);
          // Haptic feedback for a notification shown for the first time
          if (inserted.length > 0) {
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch((e) => console.warn('[useNotifications] Haptic feedback failed:', e));
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          const updated = payload.new as ServerNotification;
          if (!updated?.id || !isExplorerNotificationType(updated.type)) return;
          patchNotificationsInCache(queryClient, userId, [updated]);
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'DELETE',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          const deletedId = (payload.old as { id?: string })?.id;
          if (deletedId) removeNotificationsFromCache(queryClient, userId, [deletedId]);
        }
      )
      .subscribe();

    realtimeChannelRef.current = channel;

    return () => {
      supabase.removeChannel(channel);
      realtimeChannelRef.current = null;
    };
  }, [userId, queryClient]);

  // ── Read ──

  /** `ids` null marks every row of this app. The server never touches the Host app's rows. */
  const read = useCallback(
    async (ids: string[] | null) => {
      if (!userId) return;
      const book = ledgerOf(userId);
      const marked = heldRows(queryClient, userId)
        .filter((n) => !n.is_read && (ids === null || ids.includes(n.id)))
        .map((n) => n.id);
      book.reading(marked);
      changeLists(queryClient, userId, (rows) => rows.map((n) => (marked.includes(n.id) ? asRead(n) : n)));

      const list = queryClient.getQueryData<ServerNotification[]>(notificationKeys.all(userId));
      // Note: OneSignal RN SDK v5 doesn't expose setBadgeCount for non-zero values.
      // Badge increments via push payload; clearAll resets to 0 when all are read.
      // A list that did not load may hold unread rows: only reading everything clears the badge then.
      if (ids === null || list?.some((n) => !n.is_read && placeOf(n) === 'list') === false) clearNotificationBadge();

      const { error } = await supabase.rpc('inbox_read_v1', { p_app: 'explorer', p_ids: ids });
      book.readDone(marked, !error);
      if (error) {
        console.warn('[useNotifications] mark read error:', error.message);
        void queryClient.invalidateQueries({ queryKey: notificationKeys.all(userId) });
        void queryClient.invalidateQueries({ queryKey: notificationKeys.news(userId) });
      }
    },
    [userId, queryClient]
  );

  const markAsRead = useCallback((notificationId: string) => read([notificationId]), [read]);
  const markAllAsRead = useCallback(() => read(null), [read]);
  const markNewsRead = useCallback(async () => {
    const unread = news.filter((n) => !n.is_read).map((n) => n.id);
    if (unread.length > 0) await read(unread);
  }, [news, read]);

  // ── Remove, and Undo ──

  const remove = useCallback(
    (rows: ServerNotification[], serverIds: () => Promise<string[] | null>): NotificationRemoval => {
      if (!userId) return { count: 0, settled: Promise.resolve({ ok: true, count: 0 }), undo: async () => true };
      const book = ledgerOf(userId);
      const ids = rows.map((r) => r.id);
      book.removing(ids);
      takeOut(queryClient, userId, ids);

      let removed: string[] = [];
      const settled = (async (): Promise<{ ok: boolean; count: number }> => {
        try {
          const { data, error } = await supabase.rpc('inbox_remove_v1', { p_app: 'explorer', p_ids: await serverIds() });
          if (error) throw error;
          removed = (data ?? []) as string[];
          book.removalDone([...new Set([...ids, ...removed])]);
          takeOut(queryClient, userId, removed);
          return { ok: true, count: removed.length };
        } catch (error) {
          console.warn('[useNotifications] remove error:', error);
          book.back(rows);
          putIn(queryClient, userId, rows);
          // It may have gone through all the same: show what the table says.
          void queryClient.invalidateQueries({ queryKey: notificationKeys.all(userId) });
          void queryClient.invalidateQueries({ queryKey: notificationKeys.news(userId) });
          return { ok: false, count: 0 };
        }
      })();

      const undo = async (): Promise<boolean> => {
        const { ok } = await settled;
        if (!ok || removed.length === 0) return ok;
        const { data, error } = await supabase.rpc('inbox_restore_v1', { p_app: 'explorer', p_ids: removed });
        if (error) {
          console.warn('[useNotifications] undo error:', error.message);
          return false;
        }
        const back = new Set((data ?? []) as string[]);
        const mine = rows.filter((r) => back.has(r.id));
        book.back(mine);
        putIn(queryClient, userId, mine);
        void queryClient.invalidateQueries({ queryKey: notificationKeys.all(userId) });
        void queryClient.invalidateQueries({ queryKey: notificationKeys.news(userId) });
        return true;
      };

      return { count: rows.length, settled, undo };
    },
    [userId, queryClient]
  );

  const removeNotifications = useCallback(
    (ids: string[]) => remove([...notifications, ...news].filter((n) => ids.includes(n.id)), async () => ids),
    [notifications, news, remove]
  );

  const clearRead = useCallback(
    () => remove([...notifications, ...news].filter((n) => n.is_read && !isWaitingRequest(n)), async () => null),
    [notifications, news, remove]
  );

  const removeNews = useCallback(() => remove(news, () => fetchNewsIds(userId!)), [news, remove, userId]);

  // ── Pagination ──

  const loadingMoreRef = useRef(false);
  const loadMore = useCallback(async () => {
    if (!userId || loadingMoreRef.current) return;
    const book = ledgerOf(userId);
    const from = book.window;
    if (!from || from.complete || !from.oldest) return;
    loadingMoreRef.current = true;
    const since = book.start();
    try {
      const page = await fetchNotifications(userId, INBOX_PAGE, from.oldest);
      // A refresh finished meanwhile: it owns the window now.
      if (book.window !== from) return;
      const complete = page.length < INBOX_PAGE;
      book.window = { size: from.size + page.length, oldest: page[page.length - 1] ?? from.oldest, complete };
      putIn(queryClient, userId, book.reconcile(page, since, 'list'));
      setHasMore(!complete);
    } catch (err) {
      console.warn('[useNotifications] loadMore error:', err);
    } finally {
      book.finish(since, false);
      loadingMoreRef.current = false;
    }
  }, [userId, queryClient]);

  // ── Refresh ──

  const refresh = useCallback(async () => {
    if (!userId) return;
    await Promise.all([refetch(), refetchNews()]);
  }, [userId, refetch, refetchNews]);

  // ── Answering a request ──

  const answeringRef = useRef<Set<string>>(new Set());

  /**
   * One answer at a time per row: a second tap, on either button, does nothing while the first is
   * on its way. Whatever comes back, the row is read again. Settled or gone means it is answered,
   * here or elsewhere. Still waiting after a failure means it failed, and the row stays.
   */
  const answer = useCallback(
    async (notificationId: string, send: (uid: string) => Promise<void>) => {
      if (!userId || answeringRef.current.has(notificationId)) return;
      answeringRef.current.add(notificationId);
      setPendingActions(new Set(answeringRef.current));
      try {
        try {
          await send(userId);
        } catch (failure) {
          let row: ServerNotification | undefined;
          try {
            row = (await rereadRows(queryClient, userId, [notificationId]))[0];
          } catch {
            throw failure;
          }
          if (row && isWaitingRequest(row)) throw failure;
          return;
        }
        await settleRows(queryClient, userId, [notificationId]);
      } finally {
        answeringRef.current.delete(notificationId);
        setPendingActions(new Set(answeringRef.current));
      }
    },
    [userId, queryClient]
  );

  const acceptFriendRequestAction = useCallback(
    (requestId: string, notificationId: string) => answer(notificationId, async () => {
      const { acceptFriendRequest } = await import('../services/friendsService');
      await acceptFriendRequest(requestId);
      // Invalidate friends + pairings cache (RPC may reveal hidden pair requests)
      queryClient.invalidateQueries({ queryKey: ['friends'] });
      queryClient.invalidateQueries({ queryKey: ['pairings'] });
      queryClient.invalidateQueries({ queryKey: circleKeys.all });
      mixpanelService.trackFriendRequestAccepted({ requestId, senderName: '' });
    }),
    [answer, queryClient]
  );

  const declineFriendRequestAction = useCallback(
    (requestId: string, notificationId: string) => answer(notificationId, async () => {
      const { error } = await supabase
        .from('friend_requests')
        .update({ status: 'declined' })
        .eq('id', requestId)
        // Accepted elsewhere a moment ago: declining must not undo it.
        .eq('status', 'pending');
      if (error) throw error;
      queryClient.invalidateQueries({ queryKey: ['friends'] });
    }),
    [answer, queryClient]
  );

  const acceptPairRequestAction = useCallback(
    (requestId: string, notificationId: string) => answer(notificationId, async () => {
      const { acceptPairRequest: acceptPairSvc } = await import('../services/pairingService');
      await acceptPairSvc(requestId);
      queryClient.invalidateQueries({ queryKey: ['pairings'] });
      queryClient.invalidateQueries({ queryKey: circleKeys.all });
      mixpanelService.trackPairRequestAccepted({ sender_name: '' });
    }),
    [answer, queryClient]
  );

  const declinePairRequestAction = useCallback(
    (requestId: string, notificationId: string) => answer(notificationId, async () => {
      const { declinePairRequest: declinePairSvc } = await import('../services/pairingService');
      await declinePairSvc(requestId);
      queryClient.invalidateQueries({ queryKey: ['pairings'] });
    }),
    [answer, queryClient]
  );

  // Uses the shared service that handles the FULL acceptance flow: invite status, participant,
  // session activation, board creation.
  const acceptCollaborationInviteAction = useCallback(
    (inviteId: string, notificationId: string) => answer(notificationId, async (uid) => {
      const { acceptCollaborationInvite } = await import('../services/collaborationInviteService');
      const result = await acceptCollaborationInvite({ userId: uid, inviteId });
      if (!result.success) throw new Error(result.error ?? 'invite not accepted');
      mixpanelService.trackCollaborationSessionJoined({
        session_id: result.sessionId ?? inviteId,
        session_name: result.sessionName ?? '',
      });
      // Invalidate all session-related caches so the pill bar and board views refresh
      queryClient.invalidateQueries({ queryKey: ['collaboration'] });
      queryClient.invalidateQueries({ queryKey: ['boards'] });
      await refreshSessions(onCollaborationInviteResolvedRef.current);
    }),
    [answer, queryClient]
  );

  const declineCollaborationInviteAction = useCallback(
    (inviteId: string, notificationId: string) => answer(notificationId, async (uid) => {
      const { declineCollaborationInvite } = await import('../services/collaborationInviteService');
      const result = await declineCollaborationInvite({ userId: uid, inviteId });
      if (!result.success) throw new Error(result.error ?? 'invite not declined');
      queryClient.invalidateQueries({ queryKey: ['collaboration'] });
      await refreshSessions(onCollaborationInviteResolvedRef.current);
    }),
    [answer, queryClient]
  );

  return {
    notifications,
    news,
    unreadCount,
    isLoading,
    isError,
    markAsRead,
    markAllAsRead,
    markNewsRead,
    removeNotifications,
    clearRead,
    removeNews,
    hasMore,
    loadMore,
    refresh,
    acceptFriendRequest: acceptFriendRequestAction,
    declineFriendRequest: declineFriendRequestAction,
    acceptPairRequest: acceptPairRequestAction,
    declinePairRequest: declinePairRequestAction,
    acceptCollaborationInvite: acceptCollaborationInviteAction,
    declineCollaborationInvite: declineCollaborationInviteAction,
    pendingActions,
  };
}
