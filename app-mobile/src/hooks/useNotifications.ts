/**
 * useNotifications — Server-synced notification hook with Supabase Realtime.
 *
 * Replaces the old useInAppNotifications hook (AsyncStorage-based).
 * Uses React Query for fetching/caching and Supabase Realtime for live updates.
 */
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useQuery, useQueryClient, useMutation, type QueryClient } from '@tanstack/react-query';
import { supabase } from '../services/supabase';
import * as Haptics from 'expo-haptics';
import { mixpanelService } from '../services/mixpanelService';
import { clearNotificationBadge } from '../services/oneSignalService';
import { circleKeys } from './queryKeys';
import { notePostgresNotification } from '../utils/notificationsLive';

/** #4943 B13 — the types the Explorer list shows (the same filter as fetchNotifications). */
export function isExplorerNotificationType(type: string | null | undefined): boolean {
  const t = type ?? '';
  return !(t.startsWith('stripe.') || t.startsWith('business.') || t.startsWith('admin.'));
}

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
}

export interface UseNotificationsOptions {
  /**
   * Runs after a collaboration invite is accepted or declined from notification actions.
   * Use this to refresh the home pill bar (it does not follow React Query alone).
   */
  onCollaborationInviteResolved?: () => void | Promise<void>;
}

export interface UseNotificationsReturn {
  notifications: ServerNotification[];
  unreadCount: number;
  isLoading: boolean;
  isError: boolean;

  // Mutations
  markAsRead: (notificationId: string) => Promise<void>;
  markAllAsRead: () => Promise<void>;
  deleteNotification: (notificationId: string) => Promise<void>;
  clearAll: () => Promise<void>;

  // Pagination
  hasMore: boolean;
  loadMore: () => Promise<void>;

  // Refresh
  refresh: () => Promise<void>;

  // Actions (for button handlers in notification cards)
  acceptFriendRequest: (requestId: string, notificationId: string) => Promise<void>;
  declineFriendRequest: (requestId: string, notificationId: string) => Promise<void>;
  acceptPairRequest: (requestId: string, notificationId: string) => Promise<void>;
  declinePairRequest: (requestId: string, notificationId: string) => Promise<void>;
  acceptCollaborationInvite: (inviteId: string, notificationId: string) => Promise<void>;
  declineCollaborationInvite: (inviteId: string, notificationId: string) => Promise<void>;
  acceptLinkRequest: (linkId: string, notificationId: string) => Promise<void>;
  declineLinkRequest: (linkId: string, notificationId: string) => Promise<void>;

  // Action state tracking
  pendingActions: Set<string>;
}

// ── Constants ────────────────────────────────────────────────────────────────

const PAGE_SIZE = 50;
const INITIAL_FETCH_LIMIT = 100;

// ── Query key factory ────────────────────────────────────────────────────────

export const notificationKeys = {
  all: (userId: string) => ['notifications', userId] as const,
  unreadCount: (userId: string) => ['notifications', 'unread', userId] as const,
};

const COLLABORATION_INVITE_NOTIFICATION_TYPE = 'collaboration_invite_received';

/**
 * Deletes in-app notification rows for a collaboration invite after the user
 * accepted or declined via another surface (e.g. home session pill), so the
 * modal does not keep showing Join / Decline.
 */
export async function dismissCollaborationInviteNotifications(
  userId: string,
  queryClient: QueryClient,
  opts: { sessionId: string; inviteId?: string }
): Promise<void> {
  const key = notificationKeys.all(userId);
  const list = queryClient.getQueryData<ServerNotification[]>(key) ?? [];
  const matching = list.filter((n) => {
    if (n.type !== COLLABORATION_INVITE_NOTIFICATION_TYPE) return false;
    const d = (n.data || {}) as Record<string, unknown>;
    const related = String(n.related_id ?? '');
    const dataSession = String(d.sessionId ?? '');
    const dataInvite = String(d.inviteId ?? '');
    if (opts.inviteId && (related === opts.inviteId || dataInvite === opts.inviteId)) return true;
    if (opts.sessionId && (related === opts.sessionId || dataSession === opts.sessionId)) return true;
    return false;
  });

  let ids = matching.map((m) => m.id);

  if (ids.length === 0) {
    const orParts: string[] = [];
    if (opts.inviteId) orParts.push(`related_id.eq.${opts.inviteId}`);
    if (opts.sessionId) orParts.push(`related_id.eq.${opts.sessionId}`);
    if (orParts.length === 0) return;

    const { data: fromDb, error: fetchErr } = await supabase
      .from('notifications')
      .select('id')
      .eq('user_id', userId)
      .eq('type', COLLABORATION_INVITE_NOTIFICATION_TYPE)
      .or(orParts.join(','));

    if (fetchErr) {
      console.warn('[useNotifications] dismissCollaborationInviteNotifications fetch:', fetchErr.message);
      await queryClient.invalidateQueries({ queryKey: key });
      return;
    }
    ids = (fromDb ?? []).map((r) => r.id);
    if (ids.length === 0 && opts.sessionId) {
      const { data: byDataSession, error: dsErr } = await supabase
        .from('notifications')
        .select('id')
        .eq('user_id', userId)
        .eq('type', COLLABORATION_INVITE_NOTIFICATION_TYPE)
        .filter('data->>sessionId', 'eq', opts.sessionId);
      if (dsErr) {
        console.warn('[useNotifications] dismissCollaborationInviteNotifications data filter:', dsErr.message);
        await queryClient.invalidateQueries({ queryKey: key });
        return;
      }
      ids = (byDataSession ?? []).map((r) => r.id);
    }
  }

  if (ids.length === 0) return;
  const { error } = await supabase.from('notifications').delete().in('id', ids);
  if (error) {
    console.warn('[useNotifications] dismissCollaborationInviteNotifications:', error.message);
    await queryClient.invalidateQueries({ queryKey: key });
    return;
  }

  queryClient.setQueryData<ServerNotification[]>(
    key,
    (old = []) => old.filter((n) => !ids.includes(n.id))
  );
}

/**
 * Dismiss notification(s) matching a specific entity by related_id and type.
 * Call from out-of-sheet action handlers (useFriends, usePairings, etc.)
 * after the entity is resolved, so the notification sheet updates instantly
 * without waiting for the DB trigger's Realtime DELETE event.
 */
export async function dismissNotificationByEntity(
  userId: string,
  queryClient: QueryClient,
  opts: { relatedId: string; type: string }
): Promise<void> {
  const key = notificationKeys.all(userId);
  const list = queryClient.getQueryData<ServerNotification[]>(key) ?? [];

  // Find matching notification(s) in cache
  const matching = list.filter(
    (n) => n.type === opts.type && n.related_id === opts.relatedId
  );

  let ids = matching.map((m) => m.id);

  // If not in cache (e.g., cache stale or paginated out), query DB
  if (ids.length === 0) {
    const { data, error } = await supabase
      .from('notifications')
      .select('id')
      .eq('user_id', userId)
      .eq('type', opts.type)
      .eq('related_id', opts.relatedId);

    if (error || !data || data.length === 0) return;
    ids = data.map((r) => r.id);
  }

  // Delete from DB (fire-and-forget — the DB trigger will also clean up)
  supabase
    .from('notifications')
    .delete()
    .in('id', ids)
    .then(({ error }) => {
      if (error) console.warn('[dismissNotificationByEntity]', error.message);
    });

  // Optimistic cache removal (instant UX)
  queryClient.setQueryData<ServerNotification[]>(
    key,
    (old = []) => old.filter((n) => !ids.includes(n.id))
  );
}

// ── Fetch functions ──────────────────────────────────────────────────────────

async function fetchNotifications(
  userId: string,
  limit: number = INITIAL_FETCH_LIMIT,
  cursor?: string
): Promise<ServerNotification[]> {
  let query = supabase
    .from('notifications')
    .select('*')
    .eq('user_id', userId)
    .not('type', 'like', 'stripe.%')
    .not('type', 'like', 'business.%')
    .not('type', 'like', 'admin.%')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (cursor) {
    query = query.lt('created_at', cursor);
  }

  const { data, error } = await query;

  if (error) {
    console.warn('[useNotifications] Fetch error:', error.message);
    throw error;
  }

  return (data ?? []) as ServerNotification[];
}

/**
 * #4943 B13 — catch-up read for the notifications live-update manager: the newest `limit` rows
 * of the list (newest first), which it reconciles with the cache by id on every join and rejoin.
 * Same Explorer filter as fetchNotifications.
 */
export function fetchNotificationsPage(userId: string, limit: number): Promise<ServerNotification[]> {
  return fetchNotifications(userId, limit);
}

/** #4943 B13 — the rows a broadcast named (it carries ids only). Same Explorer filter. */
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
    .in('id', ids);
  if (error) throw error;
  return (data ?? []) as ServerNotification[];
}

/**
 * #4943 B13 — upsert rows into the notification list cache, deduped by id and kept newest first.
 * Both live paths (postgres_changes and the private broadcast) and catch-up write through this,
 * so a notification delivered twice shows once. Returns the ids that were not in the list before.
 */
export function upsertNotificationsInCache(
  queryClient: QueryClient,
  userId: string,
  rows: ServerNotification[]
): string[] {
  const inserted: string[] = [];
  if (rows.length === 0) return inserted;
  queryClient.setQueryData<ServerNotification[]>(notificationKeys.all(userId), (old = []) => {
    const byId = new Map(old.map((n) => [n.id, n] as const));
    for (const row of rows) {
      if (!byId.has(row.id)) inserted.push(row.id);
      byId.set(row.id, row);
    }
    return [...byId.values()].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  });
  return inserted;
}

/**
 * #4943 B13 — replace rows the list already holds (an `updated` broadcast). Never adds a row: an
 * update for a notification the list has not loaded is not a new notification.
 */
export function patchNotificationsInCache(
  queryClient: QueryClient,
  userId: string,
  rows: ServerNotification[]
): void {
  if (rows.length === 0) return;
  const byId = new Map(rows.map((r) => [r.id, r] as const));
  queryClient.setQueryData<ServerNotification[]>(notificationKeys.all(userId), (old) =>
    old ? old.map((n) => byId.get(n.id) ?? n) : old
  );
}

// ── Hook ─────────────────────────────────────────────────────────────────────

export function useNotifications(
  userId: string | undefined,
  options?: UseNotificationsOptions
): UseNotificationsReturn {
  const queryClient = useQueryClient();
  const [hasMore, setHasMore] = useState(true);
  const [pendingActions, setPendingActions] = useState<Set<string>>(new Set());
  const realtimeChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const onCollaborationInviteResolvedRef = useRef(options?.onCollaborationInviteResolved);
  onCollaborationInviteResolvedRef.current = options?.onCollaborationInviteResolved;

  // ── Main query ──
  const {
    data: notifications = [],
    isLoading,
    isError,
    refetch,
  } = useQuery<ServerNotification[]>({
    queryKey: notificationKeys.all(userId ?? ''),
    queryFn: () => fetchNotifications(userId!),
    enabled: !!userId,
    staleTime: 30_000, // 30 seconds
    refetchOnWindowFocus: false,
  });

  // ── Unread count (derived) ──
  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.is_read).length,
    [notifications]
  );

  // ── Realtime subscription ──
  useEffect(() => {
    if (!userId) return;

    const channel = supabase
      .channel(`feed:notifications_realtime_${userId}`, { config: { private: true } })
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
          // #4943 B13 side by side: record that postgres_changes delivered it (timing only).
          if (isExplorerNotificationType(newNotification?.type)) {
            notePostgresNotification(userId, newNotification.id);
          }
          let isNew = false;
          queryClient.setQueryData<ServerNotification[]>(
            notificationKeys.all(userId),
            (old = []) => {
              // Deduplicate (the private broadcast may have delivered it first)
              if (old.some((n) => n.id === newNotification.id)) return old;
              isNew = true;
              return [newNotification, ...old];
            }
          );
          // Haptic feedback for a notification shown for the first time
          if (isNew) {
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
          queryClient.setQueryData<ServerNotification[]>(
            notificationKeys.all(userId),
            (old = []) => old.map((n) => (n.id === updated.id ? updated : n))
          );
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
          if (!deletedId) return;
          queryClient.setQueryData<ServerNotification[]>(
            notificationKeys.all(userId),
            (old = []) => old.filter((n) => n.id !== deletedId)
          );
        }
      )
      .subscribe();

    realtimeChannelRef.current = channel;

    return () => {
      supabase.removeChannel(channel);
      realtimeChannelRef.current = null;
    };
  }, [userId, queryClient]);

  // ── Mutations ──

  const markAsRead = useCallback(
    async (notificationId: string) => {
      if (!userId) return;
      // Optimistic update
      queryClient.setQueryData<ServerNotification[]>(
        notificationKeys.all(userId),
        (old = []) =>
          old.map((n) =>
            n.id === notificationId
              ? { ...n, is_read: true, read_at: new Date().toISOString() }
              : n
          )
      );

      // Update iOS badge count to match new unread count
      const cached = queryClient.getQueryData<ServerNotification[]>(notificationKeys.all(userId));
      const unreadCount = cached?.filter(n => !n.is_read).length ?? 0;
      if (unreadCount === 0) {
        clearNotificationBadge();
      }
      // Note: OneSignal RN SDK v5 doesn't expose setBadgeCount for non-zero values.
      // Badge increments via push payload; clearAll resets to 0 when all are read.

      const { error } = await supabase
        .from('notifications')
        .update({ is_read: true, read_at: new Date().toISOString() })
        .eq('id', notificationId);
      if (error) {
        console.warn('[useNotifications] markAsRead error:', error.message);
        queryClient.invalidateQueries({ queryKey: notificationKeys.all(userId) });
      }
    },
    [userId, queryClient]
  );

  const markAllAsRead = useCallback(async () => {
    if (!userId) return;
    // Optimistic update
    queryClient.setQueryData<ServerNotification[]>(
      notificationKeys.all(userId),
      (old = []) =>
        old.map((n) => ({ ...n, is_read: true, read_at: n.read_at ?? new Date().toISOString() }))
    );
    // Reset iOS badge count (Block 3 Pass 2 — hardened 2026-03-21)
    clearNotificationBadge();
    const { error } = await supabase
      .from('notifications')
      .update({ is_read: true, read_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('is_read', false);
    if (error) {
      console.warn('[useNotifications] markAllAsRead error:', error.message);
      queryClient.invalidateQueries({ queryKey: notificationKeys.all(userId) });
    }
  }, [userId, queryClient]);

  const deleteNotification = useCallback(
    async (notificationId: string) => {
      if (!userId) return;
      // Optimistic update
      queryClient.setQueryData<ServerNotification[]>(
        notificationKeys.all(userId),
        (old = []) => old.filter((n) => n.id !== notificationId)
      );
      const { error } = await supabase
        .from('notifications')
        .delete()
        .eq('id', notificationId);
      if (error) {
        console.warn('[useNotifications] deleteNotification error:', error.message);
        queryClient.invalidateQueries({ queryKey: notificationKeys.all(userId) });
      }
    },
    [userId, queryClient]
  );

  const clearAll = useCallback(async () => {
    if (!userId) return;
    // Optimistic update
    queryClient.setQueryData<ServerNotification[]>(
      notificationKeys.all(userId),
      () => []
    );
    const { error } = await supabase
      .from('notifications')
      .delete()
      .eq('user_id', userId);
    if (error) {
      console.warn('[useNotifications] clearAll error:', error.message);
      queryClient.invalidateQueries({ queryKey: notificationKeys.all(userId) });
    }
  }, [userId, queryClient]);

  // ── Pagination ──

  const loadMore = useCallback(async () => {
    if (!userId || !hasMore || notifications.length === 0) return;
    const lastItem = notifications[notifications.length - 1];
    try {
      const moreItems = await fetchNotifications(userId, PAGE_SIZE, lastItem.created_at);
      if (moreItems.length < PAGE_SIZE) {
        setHasMore(false);
      }
      if (moreItems.length > 0) {
        queryClient.setQueryData<ServerNotification[]>(
          notificationKeys.all(userId),
          (old = []) => {
            const existingIds = new Set(old.map((n) => n.id));
            const newItems = moreItems.filter((n) => !existingIds.has(n.id));
            return [...old, ...newItems];
          }
        );
      }
    } catch (err) {
      console.warn('[useNotifications] loadMore error:', err);
    }
  }, [userId, hasMore, notifications, queryClient]);

  // ── Refresh ──

  const refresh = useCallback(async () => {
    if (!userId) return;
    setHasMore(true);
    await refetch();
  }, [userId, refetch]);

  // ── Action helpers ──

  const addPendingAction = useCallback((notificationId: string) => {
    setPendingActions((prev) => new Set(prev).add(notificationId));
  }, []);

  const removePendingAction = useCallback((notificationId: string) => {
    setPendingActions((prev) => {
      const next = new Set(prev);
      next.delete(notificationId);
      return next;
    });
  }, []);

  // ── Accept/Decline Friend Request ──

  const acceptFriendRequestAction = useCallback(
    async (requestId: string, notificationId: string) => {
      if (!userId) return;
      addPendingAction(notificationId);
      try {
        // Use atomic RPC — creates bidirectional friends rows, triggers pair visibility, etc.
        const { error } = await supabase.rpc('accept_friend_request_atomic', {
          p_request_id: requestId,
        });
        if (error) throw error;

        // Invalidate friends + pairings cache (RPC may reveal hidden pair requests)
        queryClient.invalidateQueries({ queryKey: ['friends'] });
        queryClient.invalidateQueries({ queryKey: ['pairings'] });
        queryClient.invalidateQueries({ queryKey: circleKeys.all });
        // Track in Mixpanel
        mixpanelService.trackFriendRequestAccepted({
          requestId,
          senderName: '',
        });
        // Delete the notification
        await deleteNotification(notificationId);
      } catch (err) {
        // Entity already resolved (accepted/declined elsewhere) — clear stale notification.
        console.warn('[useNotifications] acceptFriendRequest: entity likely already resolved, clearing notification:', err);
        await deleteNotification(notificationId);
      } finally {
        removePendingAction(notificationId);
      }
    },
    [userId, queryClient, deleteNotification, addPendingAction, removePendingAction]
  );

  const declineFriendRequestAction = useCallback(
    async (requestId: string, notificationId: string) => {
      if (!userId) return;
      addPendingAction(notificationId);
      try {
        const { error } = await supabase
          .from('friend_requests')
          .update({ status: 'declined' })
          .eq('id', requestId);
        if (error) throw error;

        queryClient.invalidateQueries({ queryKey: ['friends'] });
        await deleteNotification(notificationId);
      } catch (err) {
        console.warn('[useNotifications] declineFriendRequest: entity likely already resolved, clearing notification:', err);
        await deleteNotification(notificationId);
      } finally {
        removePendingAction(notificationId);
      }
    },
    [userId, queryClient, deleteNotification, addPendingAction, removePendingAction]
  );

  // ── Accept/Decline Pair Request ──

  const acceptPairRequestAction = useCallback(
    async (requestId: string, notificationId: string) => {
      if (!userId) return;
      addPendingAction(notificationId);
      try {
        // Use the same service function as the existing code
        const { acceptPairRequest: acceptPairSvc } = await import('../services/pairingService');
        const result = await acceptPairSvc(requestId);
        queryClient.invalidateQueries({ queryKey: ['pairings'] });
        queryClient.invalidateQueries({ queryKey: circleKeys.all });
        // Fire-and-forget notification to the sender
        try {
          const senderId = result?.pairedWithUserId
            || notifications.find(n => n.id === notificationId)?.actor_id;
          if (senderId && userId) {
            const { trackedInvoke } = await import('../services/supabase');
            trackedInvoke('send-pair-accepted-notification', {
              body: { accepterId: userId, senderId, requestId },
            }).catch(err => console.warn('[useNotifications] pair accepted notification failed:', err));
          }
        } catch (notifyErr) {
          console.warn('[useNotifications] pair accepted notification setup failed:', notifyErr);
        }
        // Track in Mixpanel
        mixpanelService.trackPairRequestAccepted({
          sender_name: '',
        });
        await deleteNotification(notificationId);
      } catch (err) {
        console.warn('[useNotifications] acceptPairRequest: entity likely already resolved, clearing notification:', err);
        await deleteNotification(notificationId);
      } finally {
        removePendingAction(notificationId);
      }
    },
    [userId, queryClient, deleteNotification, addPendingAction, removePendingAction, notifications]
  );

  const declinePairRequestAction = useCallback(
    async (requestId: string, notificationId: string) => {
      if (!userId) return;
      addPendingAction(notificationId);
      try {
        const { declinePairRequest: declinePairSvc } = await import('../services/pairingService');
        await declinePairSvc(requestId);
        queryClient.invalidateQueries({ queryKey: ['pairings'] });
        await deleteNotification(notificationId);
      } catch (err) {
        console.warn('[useNotifications] declinePairRequest: entity likely already resolved, clearing notification:', err);
        await deleteNotification(notificationId);
      } finally {
        removePendingAction(notificationId);
      }
    },
    [userId, queryClient, deleteNotification, addPendingAction, removePendingAction]
  );

  // ── Accept/Decline Collaboration Invite ──
  // Uses the shared service that handles the FULL acceptance flow:
  // invite status → participant upsert → session activation → board creation → preferences seed.
  // The old implementation only updated the invite status, which caused the session to vanish
  // from the pill bar (invite no longer 'pending', but user never added as participant).

  const acceptCollaborationInviteAction = useCallback(
    async (inviteId: string, notificationId: string) => {
      if (!userId) return;
      addPendingAction(notificationId);
      try {
        const { acceptCollaborationInvite } = await import('../services/collaborationInviteService');
        const result = await acceptCollaborationInvite({ userId, inviteId });
        if (!result.success) {
          // Invite already processed — still clear the stale notification
          await deleteNotification(notificationId);
          return;
        }

        mixpanelService.trackCollaborationSessionJoined({
          session_id: result.sessionId ?? inviteId,
          session_name: result.sessionName ?? '',
        });

        // Invalidate all session-related caches so the pill bar and board views refresh
        queryClient.invalidateQueries({ queryKey: ['collaboration'] });
        queryClient.invalidateQueries({ queryKey: ['boards'] });
        const onResolved = onCollaborationInviteResolvedRef.current;
        if (onResolved) {
          await Promise.resolve(onResolved());
        }
        await deleteNotification(notificationId);
      } catch (err) {
        console.warn('[useNotifications] acceptCollaborationInvite: entity likely already resolved, clearing notification:', err);
        await deleteNotification(notificationId);
      } finally {
        removePendingAction(notificationId);
      }
    },
    [userId, queryClient, deleteNotification, addPendingAction, removePendingAction]
  );

  const declineCollaborationInviteAction = useCallback(
    async (inviteId: string, notificationId: string) => {
      if (!userId) return;
      addPendingAction(notificationId);
      try {
        const { declineCollaborationInvite } = await import('../services/collaborationInviteService');
        const result = await declineCollaborationInvite({ userId, inviteId });
        if (!result.success) {
          // Invite already processed — still clear the stale notification
          await deleteNotification(notificationId);
          return;
        }

        queryClient.invalidateQueries({ queryKey: ['collaboration'] });
        const onResolved = onCollaborationInviteResolvedRef.current;
        if (onResolved) {
          await Promise.resolve(onResolved());
        }
        await deleteNotification(notificationId);
      } catch (err) {
        console.warn('[useNotifications] declineCollaborationInvite: entity likely already resolved, clearing notification:', err);
        await deleteNotification(notificationId);
      } finally {
        removePendingAction(notificationId);
      }
    },
    [userId, queryClient, deleteNotification, addPendingAction, removePendingAction]
  );

  // ── Accept/Decline Link Request ──
  // Link requests don't exist in the current codebase, but stub for future use.

  const acceptLinkRequestAction = useCallback(
    async (linkId: string, notificationId: string) => {
      if (!userId) return;
      addPendingAction(notificationId);
      try {
        const { error } = await supabase
          .from('link_requests')
          .update({ status: 'accepted' })
          .eq('id', linkId);
        if (error) throw error;

        queryClient.invalidateQueries({ queryKey: ['links'] });
        await deleteNotification(notificationId);
      } catch (err) {
        console.warn('[useNotifications] acceptLinkRequest: entity likely already resolved, clearing notification:', err);
        await deleteNotification(notificationId);
      } finally {
        removePendingAction(notificationId);
      }
    },
    [userId, queryClient, deleteNotification, addPendingAction, removePendingAction]
  );

  const declineLinkRequestAction = useCallback(
    async (linkId: string, notificationId: string) => {
      if (!userId) return;
      addPendingAction(notificationId);
      try {
        const { error } = await supabase
          .from('link_requests')
          .update({ status: 'declined' })
          .eq('id', linkId);
        if (error) throw error;

        queryClient.invalidateQueries({ queryKey: ['links'] });
        await deleteNotification(notificationId);
      } catch (err) {
        console.warn('[useNotifications] declineLinkRequest: entity likely already resolved, clearing notification:', err);
        await deleteNotification(notificationId);
      } finally {
        removePendingAction(notificationId);
      }
    },
    [userId, queryClient, deleteNotification, addPendingAction, removePendingAction]
  );

  return {
    notifications,
    unreadCount,
    isLoading,
    isError,
    markAsRead,
    markAllAsRead,
    deleteNotification,
    clearAll,
    hasMore,
    loadMore,
    refresh,
    acceptFriendRequest: acceptFriendRequestAction,
    declineFriendRequest: declineFriendRequestAction,
    acceptPairRequest: acceptPairRequestAction,
    declinePairRequest: declinePairRequestAction,
    acceptCollaborationInvite: acceptCollaborationInviteAction,
    declineCollaborationInvite: declineCollaborationInviteAction,
    acceptLinkRequest: acceptLinkRequestAction,
    declineLinkRequest: declineLinkRequestAction,
    pendingActions,
  };
}
