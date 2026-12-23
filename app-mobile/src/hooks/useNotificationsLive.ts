/**
 * #4943 B13 group 1 — the Explorer notifications live-update manager, wired to Supabase and the
 * React Query cache. Mounted once, in RealtimeSubscriptions, so the long-background resume
 * remount (realtimeEpoch, ORCH-0336 / I-RT-BIND-01) leaves and rejoins it like every other
 * channel; the rejoin runs a catch-up read. Sign-out (SIGNED_OUT) stops it at once.
 *
 * The postgres_changes path in useNotifications keeps running beside it; both write through
 * upsertNotificationsInCache, so a notification shows once. See ../utils/notificationsLive.ts.
 */
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';

import { supabase } from '../services/supabase';
import { openPrivateUserChannel, userTopicHub } from '../services/privateRealtime';
import { postHogService } from '../services/postHogService';
import { useAppStore } from '../store/appStore';
import {
  NOTIFICATIONS_LIVE_FLAG,
  acquireNotificationsLive,
  stopNotificationsLive,
  type NotificationsLiveDeps,
} from '../utils/notificationsLive';
import {
  fetchNotificationsByIds,
  fetchNotificationsPage,
  notificationKeys,
  patchNotificationsInCache,
  upsertNotificationsInCache,
  type ServerNotification,
} from './useNotifications';

/** Only an explicit false turns the broadcast path off; missing or unreadable means on. */
export async function readNotificationsLiveFlag(): Promise<boolean> {
  const { data, error } = await supabase
    .from('feature_flags')
    .select('is_enabled')
    .eq('flag_key', NOTIFICATIONS_LIVE_FLAG)
    .maybeSingle<{ is_enabled: boolean }>();
  if (error || !data) return true;
  return data.is_enabled !== false;
}

// The private user:<uid> channel is shared with the Chats list (#4943 B13 group 2): one hub per
// topic, see ../services/privateRealtime.ts.
export { openPrivateUserChannel };

export function useNotificationsLive(userId: string | undefined): void {
  const queryClient = useQueryClient();
  const hasHydrated = useAppStore((s) => s._hasHydrated);

  useEffect(() => {
    if (!hasHydrated || !userId) return;

    const deps: NotificationsLiveDeps<ServerNotification> = {
      app: 'explorer',
      userId,
      isEnabled: readNotificationsLiveFlag,
      prepareAuth: async () => {
        const { data } = await supabase.auth.getSession();
        await supabase.realtime.setAuth(data.session?.access_token ?? null);
      },
      subscribeTokenRefresh: (onToken) => {
        const { data } = supabase.auth.onAuthStateChange((event, session) => {
          if ((event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') && session?.access_token) {
            onToken(session.access_token);
          }
        });
        return () => data.subscription.unsubscribe();
      },
      setAuthToken: (token) => supabase.realtime.setAuth(token),
      openChannel: userTopicHub.acquire,
      fetchPage: (limit) => fetchNotificationsPage(userId, limit),
      fetchByIds: (ids) => fetchNotificationsByIds(userId, ids),
      apply: (rows, path) => {
        const inserted = upsertNotificationsInCache(queryClient, userId, rows);
        if (path === 'broadcast' && inserted.length > 0) {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
        }
        return inserted;
      },
      // An update only patches a row already shown: no insert, no buzz.
      patch: (rows) => patchNotificationsInCache(queryClient, userId, rows),
      remove: (ids) => {
        queryClient.setQueryData<ServerNotification[]>(notificationKeys.all(userId), (old) =>
          old ? old.filter((n) => !ids.includes(n.id)) : old
        );
      },
      resync: () => {
        void queryClient.invalidateQueries({ queryKey: notificationKeys.all(userId) });
      },
      cachedRows: () =>
        (queryClient.getQueryData<ServerNotification[]>(notificationKeys.all(userId)) ?? []).map((n) => ({
          id: n.id,
          created_at: n.created_at,
        })),
      report: (event, props) => postHogService.capture(event, props),
    };

    const release = acquireNotificationsLive(deps);
    // Logout clears everything: a SIGNED_OUT (button or server-side) leaves the channel at once,
    // before RealtimeSubscriptions unmounts.
    const { data: signOutWatch } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') stopNotificationsLive();
    });
    return () => {
      signOutWatch.subscription.unsubscribe();
      release();
    };
  }, [hasHydrated, userId, queryClient]);
}
