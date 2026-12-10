import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, type AppStateStatus } from "react-native";
import { useFocusEffect } from "expo-router";
import { useInfiniteQuery, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import {
  fetchGuestRoster,
  fetchGuestRosterAccess,
  GuestRosterError,
  type GuestRosterAccess,
} from "../services/guestRosterService";
import { createGuestRosterRefresher } from "../utils/guestRosterRefresh";
import { supabase } from "../services/supabase";
import { useNetInfoSafe } from "../lib/netinfoSafe";
import type {
  GuestRosterFilter,
  GuestRosterPage,
  GuestRosterSort,
} from "../types/guestRoster";

export const guestRosterKeys = {
  all: ["guest-roster"] as const,
  access: (eventId: string) => ["guest-roster", eventId, "access"] as const,
  list: (
    eventId: string,
    filter: GuestRosterFilter,
    search: string,
    sort: GuestRosterSort,
    dayId: string | null = null,
  ) => ["guest-roster", eventId, filter, search.trim().toLowerCase(), sort, dayId ?? "all-days"] as const,
};

export function useGuestRosterAccess(eventId: string | null): UseQueryResult<GuestRosterAccess> {
  const { isAuthReady, user } = useAuth();
  return useQuery<GuestRosterAccess>({
    queryKey: eventId === null ? (["guest-roster", "access-disabled"] as const) : guestRosterKeys.access(eventId),
    enabled: isAuthReady && user !== null && eventId !== null,
    staleTime: 30_000,
    queryFn: () => {
      if (eventId === null) throw new Error("guest_roster_event_required");
      return fetchGuestRosterAccess(eventId);
    },
  });
}

export function useGuestRoster(input: {
  eventId: string | null;
  enabled: boolean;
  filter: GuestRosterFilter;
  search: string;
  sort: GuestRosterSort;
  /** issue #3281 — one day of a multi-day event, or null for every day. */
  dayId?: string | null;
}) {
  const { isAuthReady, user } = useAuth();
  const queryClient = useQueryClient();
  const network = useNetInfoSafe();
  const isOffline = network?.isConnected === false || network?.isInternetReachable === false;
  const wasOffline = useRef(isOffline);
  const mountNonce = useRef(`${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
  const [now, setNow] = useState(Date.now());
  const dayId = input.dayId ?? null;
  const enabled = input.enabled && isAuthReady && user !== null && input.eventId !== null;
  const queryKey = enabled && input.eventId !== null
    ? guestRosterKeys.list(input.eventId, input.filter, input.search, input.sort, dayId)
    : (["guest-roster", "disabled"] as const);

  const query = useInfiniteQuery({
    queryKey,
    enabled,
    initialPageParam: null as Record<string, unknown> | null,
    staleTime: 15_000,
    refetchInterval: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    queryFn: ({ pageParam }) => {
      if (input.eventId === null) throw new Error("guest_roster_event_required");
      return fetchGuestRoster({
        eventId: input.eventId,
        filter: input.filter,
        search: input.search,
        sort: input.sort,
        dayId,
        cursor: pageParam,
      });
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  // issue #3281 — a refresh REFETCHES the roster instead of resetting it:
  // TanStack v5 reloads the first page, then derives each later cursor from
  // the fresh page before it, so the pages a host loaded with "Load more
  // guests" survive a refresh and never resume from a stale cursor.
  const refetchEvent = useCallback((): Promise<unknown> => {
    if (!enabled || input.eventId === null) return Promise.resolve();
    const eventId = input.eventId;
    return Promise.all([
      queryClient.refetchQueries({
        predicate: (candidate) => candidate.queryKey[0] === "guest-roster" &&
          candidate.queryKey[1] === eventId && candidate.queryKey[2] !== "access",
        type: "active",
      }),
      queryClient.invalidateQueries({ queryKey: guestRosterKeys.access(eventId), exact: true }),
    ]);
  }, [enabled, input.eventId, queryClient]);
  const refetchRef = useRef(refetchEvent);
  refetchRef.current = refetchEvent;

  // issue #3281 — one coalescing owner for every reload trigger (see
  // guestRosterRefresh.ts): a busy door's change events become one refresh.
  const refresher = useMemo(
    () => createGuestRosterRefresher({ run: () => refetchRef.current() }),
    [],
  );
  useEffect(() => () => refresher.dispose(), [refresher]);

  /** A person asked (pull to refresh, Refresh, after an action): no wait. */
  const refreshFromFirstPage = useCallback(() => {
    if (!enabled || input.eventId === null) return;
    refresher.flush();
  }, [enabled, input.eventId, refresher]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  // The poll is the fallback when no change event arrives: it only asks for a
  // refresh when the roster has not refreshed in the last 15 s.
  const dataUpdatedAtRef = useRef(query.dataUpdatedAt);
  dataUpdatedAtRef.current = query.dataUpdatedAt;
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => {
      if (Date.now() - dataUpdatedAtRef.current >= 15_000) refresher.request();
    }, 15_000);
    return () => clearInterval(timer);
  }, [enabled, refresher]);

  useFocusEffect(useCallback(() => { refresher.flush(); }, [refresher]));

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state: AppStateStatus) => {
      if (state === "active") refresher.flush();
    });
    return () => subscription.remove();
  }, [refresher]);

  useEffect(() => {
    if (wasOffline.current && !isOffline && enabled) {
      refresher.flush();
    }
    wasOffline.current = isOffline;
  }, [enabled, refresher, isOffline]);

  useEffect(() => {
    if (!enabled || input.eventId === null) return;
    const channel = supabase
      .channel(`guest-roster-changes-${input.eventId}-${mountNonce.current}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "guest_roster_change_events",
          filter: `event_id=eq.${input.eventId}`,
        },
        () => {
          refresher.request();
        },
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") refresher.request();
      });
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [enabled, input.eventId, refresher]);

  // issue #3281 — "Load more guests" after the roster changed: the cursor is
  // stale (PT409 guest_roster_cursor_stale). Refetch the loaded pages (fresh
  // cursors), then load the next page once more. Any other failure stays the
  // query's next-page error, which the screen shows with a Refresh action.
  const { fetchNextPage } = query;
  const loadMore = useCallback(async (): Promise<void> => {
    const first = await fetchNextPage();
    if (!isStaleCursorError(first.error)) return;
    await refetchRef.current();
    await fetchNextPage();
  }, [fetchNextPage]);

  const pages = query.data?.pages;
  const data = pages === undefined || pages.length === 0 ? undefined : {
    ...pages[0],
    rows: pages.flatMap((page) => page.rows),
    nextCursor: pages.at(-1)?.nextCursor ?? null,
  };
  const lastSuccessfulSyncAt = query.dataUpdatedAt > 0 ? query.dataUpdatedAt : null;
  return {
    ...query,
    data,
    lastSuccessfulSyncAt,
    isStaleTruth: lastSuccessfulSyncAt === null || now - lastSuccessfulSyncAt > 30_000,
    isOffline,
    refreshFromFirstPage,
    loadMore,
  };
}

/** issue #3281 — the roster's stale-cursor refusal (PT409), by its code. */
export const isStaleCursorError = (error: unknown): boolean =>
  error instanceof GuestRosterError
    ? error.code === "guest_roster_cursor_stale"
    : error instanceof Error && error.message.includes("guest_roster_cursor_stale");
