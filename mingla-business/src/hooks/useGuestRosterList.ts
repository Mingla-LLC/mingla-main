import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, type AppStateStatus } from "react-native";
import { useFocusEffect } from "expo-router";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import { fetchGuestRoster, GuestRosterError } from "../services/guestRosterService";
import { supabase } from "../services/supabase";
import { useNetInfoSafe } from "../lib/netinfoSafe";
import { createGuestRosterRefresher } from "../utils/guestRosterRefresh";
import { joinHostRealtime } from "../realtime/lazyRealtime";
import type { DoorLive } from "../realtime/doorLive";
import type { GuestRosterFilter, GuestRosterSort } from "../types/guestRoster";
import { brandFormKeys } from "./brandFormKeys";
import { guestRosterKeys } from "./useGuestRoster";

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
    // A stale cursor is never retried in place: the same cursor stays stale.
    // A refresh recovers it from page 1 (refetchEvent), Load more through loadMore.
    retry: (failureCount, error) => !isStaleCursorError(error) && failureCount < 3,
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
  //
  // At a busy door a change event can land between page 1 and page 2 of a
  // refresh, so page 2's cursor is stale (PT409). The refresh then runs again
  // from page 1 with fresh cursors (twice at most). While a refresh runs the
  // screen does not show "may be out of date" for a stale cursor it is about
  // to recover; a refresh that still fails after that shows it as before.
  const [recovering, setRecovering] = useState(false);
  const queryKeyRef = useRef<readonly unknown[]>(queryKey);
  queryKeyRef.current = queryKey;
  const refetchEvent = useCallback(async (): Promise<void> => {
    if (!enabled || input.eventId === null) return;
    const eventId = input.eventId;
    const refetchList = () => queryClient.refetchQueries({
      predicate: (candidate) => candidate.queryKey[0] === "guest-roster" &&
        candidate.queryKey[1] === eventId && candidate.queryKey[2] !== "access",
      type: "active",
    // issue #3281 — never cancel a "Load more guests" in flight; the
    // refresh waits for it and then reloads every loaded page.
    }, { cancelRefetch: false });
    void queryClient.invalidateQueries({ queryKey: guestRosterKeys.access(eventId), exact: true });
    setRecovering(true);
    try {
      await refetchList();
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const state = queryClient.getQueryState(queryKeyRef.current);
        if (state?.status !== "error" || !isStaleCursorError(state.error)) return;
        await refetchList();
      }
    } finally {
      setRecovering(false);
    }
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
    // #4931: Approve, Deny and Remove change who is asked and who answered ("a of n answered").
    void queryClient.invalidateQueries({ queryKey: brandFormKeys.rosterAnswers(input.eventId) });
  }, [enabled, input.eventId, queryClient, refresher]);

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

  // #4943 B13 group 4 — the private event:<id>:roster broadcast beside postgres_changes (see
  // ../realtime/doorLive.ts). Both paths, every (re)join catch-up and the poll land in the same
  // coalescing refresher, which re-reads the server's roster: a message is never counted as a
  // check-in, so a door phone back from offline never double-counts one.
  // The manager loads on intent with the Host realtime chunk (#4888, ../realtime/lazyRealtime.ts),
  // so the door code stays out of the eager web bundle; until it loads, postgres rows refresh as before.
  const doorLiveRef = useRef<DoorLive | null>(null);
  useEffect(() => {
    const eventId = input.eventId;
    if (!enabled || eventId === null) return;
    return joinHostRealtime((rt) => {
      const { live, release } = rt.startDoorLive({
        eventId,
        kind: "roster",
        onChange: () => refresher.request(),
        onCatchUp: () => refresher.request(),
        // Opening the screen just read the roster: the first join does not read it again.
        isFresh: () =>
          dataUpdatedAtRef.current > 0 && Date.now() - dataUpdatedAtRef.current < rt.DOOR_LIVE_FRESH_MS,
      });
      doorLiveRef.current = live;
      return () => {
        if (doorLiveRef.current === live) doorLiveRef.current = null;
        release();
      };
    });
  }, [enabled, input.eventId, refresher]);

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
        (payload: { new?: { id?: unknown } | null }) => {
          // #4943 B13 — a change the broadcast already announced is not refreshed for twice.
          const id = payload?.new?.id;
          const live = doorLiveRef.current;
          if (live !== null && (typeof id === "number" || typeof id === "string") && !live.notePostgres(String(id))) return;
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
    // A stale-cursor refresh that is still recovering is not "out of date".
    isRefetchError: query.isRefetchError && !(recovering && isStaleCursorError(query.error)),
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
