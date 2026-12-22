/**
 * #4943 B13 group 3 — the Explorer orders live-update manager (my orders, tickets and passes on
 * the private user:<uid> topic), wired to Supabase and the React Query cache. Mounted beside the
 * three postgres_changes subscriptions it runs side by side with (CalendarTab), so both paths
 * cover the same screens while the verdict is measured. Sign-out (SIGNED_OUT) stops it at once.
 * See ../utils/ordersLive.ts.
 */
import { useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';

import { supabase } from '../services/supabase';
import {
  prepareRealtimeAuth,
  readRealtimeFlag,
  setRealtimeAuthToken,
  subscribeRealtimeTokenRefresh,
  userTopicHub,
} from '../services/privateRealtime';
import { postHogService } from '../services/postHogService';
import { circleKeys, purchaseKeys } from './queryKeys';
import {
  ORDERS_LIVE_FLAG,
  acquireOrdersLive,
  ordersLiveListsFor,
  stopOrdersLive,
  type OrdersLiveKind,
  type OrdersLiveList,
} from '../utils/ordersLive';

/**
 * The lists each kind of change touches: the same keys the postgres_changes handlers in
 * useCalendarEntries invalidate. A catch-up never cancels a read already in flight.
 */
export function refreshOrdersLists(
  queryClient: QueryClient,
  userId: string,
  kinds: readonly OrdersLiveKind[],
  reason: 'change' | 'catchup',
): void {
  const opts = { cancelRefetch: reason === 'change' };
  const keyOf: Record<OrdersLiveList, readonly unknown[]> = {
    orders: ['businessEventOrders', userId],
    purchases: purchaseKeys.all,
    circle: circleKeys.all,
    calendar: ['consumerCalendar', userId],
    passes: ['myGoingRsvps', userId],
  };
  for (const list of ordersLiveListsFor(kinds)) {
    void queryClient.invalidateQueries({ queryKey: [...keyOf[list]] }, opts);
  }
}

export function useOrdersLive(userId: string | undefined): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!userId) return;
    const release = acquireOrdersLive({
      userId,
      isEnabled: () => readRealtimeFlag(ORDERS_LIVE_FLAG),
      prepareAuth: prepareRealtimeAuth,
      subscribeTokenRefresh: subscribeRealtimeTokenRefresh,
      setAuthToken: setRealtimeAuthToken,
      openChannel: userTopicHub.acquire,
      refresh: (kinds, reason) => refreshOrdersLists(queryClient, userId, kinds, reason),
      report: (event, props) => postHogService.capture(event, props),
    });
    // Logout clears everything: a SIGNED_OUT (button or server-side) leaves at once.
    const { data: signOutWatch } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') stopOrdersLive();
    });
    return () => {
      signOutWatch.subscription.unsubscribe();
      release();
    };
  }, [userId, queryClient]);
}
