import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { friendsKeys } from "./useFriendsQuery";
import { pairingKeys } from "./usePairings";
import { notificationKeys } from "./useNotifications";

type NotificationRow = { id: string; type: string };

/**
 * MINGLA-INVARIANT: I-4943-EXPLORER-NO-FORCED-REQUEST-INTERVAL | issue #4943 |
 * Friend and pair requests are re-read when a request notification arrives or
 * changes state, never on a forced timer. friend_requests is not in the live-update
 * publication, so the notification the server writes for each request is the signal.
 * Gate: src/hooks/__tests__/issue_4943_b11_request_refresh.implementor.render.test.tsx
 *
 * It only watches the cached notifications list, however the row got there (live
 * insert, live update, or a refetch), so it adds no channel and no request itself.
 */
export function useRequestNotificationRefresh(userId: string | undefined): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!userId) return;
    const listKey = notificationKeys.all(userId);
    const rowsNow = (): NotificationRow[] => queryClient.getQueryData<NotificationRow[]>(listKey) ?? [];
    // Rows already here when we start are covered by the lists' own first read.
    // Ids are never forgotten: the list can be trimmed and grown again by scrolling.
    let started = queryClient.getQueryData(listKey) !== undefined;
    const seenTypes = new Map(rowsNow().map((row) => [row.id, row.type]));

    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success") return;
      const [root, owner, ...rest] = event.query.queryKey;
      if (root !== listKey[0] || owner !== userId || rest.length > 0) return;

      let friend = false;
      let pair = false;
      for (const row of rowsNow()) {
        // A settled request keeps its row and changes its type, so compare both.
        if (seenTypes.get(row.id) === row.type) continue;
        seenTypes.set(row.id, row.type);
        if (row.type.startsWith("friend_request_")) friend = true;
        if (row.type.startsWith("pair_request_")) pair = true;
      }
      if (!started) {
        started = true;
        return;
      }
      if (friend) {
        void queryClient.invalidateQueries({ queryKey: friendsKeys.requests(userId) });
        // Issue #4114: a hidden pair request can ride on a friend request.
        void queryClient.invalidateQueries({ queryKey: pairingKeys.incomingHidden(userId) });
      }
      if (pair) void queryClient.invalidateQueries({ queryKey: pairingKeys.prefix });
    });
  }, [queryClient, userId]);
}
