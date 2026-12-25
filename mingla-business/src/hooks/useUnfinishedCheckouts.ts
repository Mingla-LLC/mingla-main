/**
 * #4928 S3 — the Unfinished checkouts page: the top card, the list (50 a page, newest first),
 * Stop reminders and the Message all quote. The event tile (useUnfinishedTileCount), Orders
 * (useRecoveredOrderIds) and the composer (useUnfinishedMessage) have their own hook files, and
 * every call loads the host service on intent, so none of it rides in the shared boot chunk. Reads need marketing manager and up (the server
 * refuses scanners with 42501, so the reads stay disabled below that rank and never fire for them).
 */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type {
  UnfinishedMessageQuote,
  UnfinishedPage,
  UnfinishedPerson,
  UnfinishedSummary,
} from "../services/unfinishedHostService";
import { useAuth } from "../context/AuthContext";
import {
  fetchUnfinishedMessageQuote,
  fetchUnfinishedSummary,
  loadUnfinishedHostService,
  UNFINISHED_STALE_MS as STALE_MS,
  unfinishedKeys,
} from "./unfinishedCheckoutKeys";

export const useUnfinishedSummary = (eventId: string | null, enabled: boolean) => {
  // ORCH-1004: the biz_* host functions check auth.uid(); wait for the restored session.
  const { isAuthReady } = useAuth();
  return useQuery<UnfinishedSummary, Error>({
    queryKey: eventId !== null && enabled ? unfinishedKeys.summary(eventId) : unfinishedKeys.idle(),
    queryFn: () => fetchUnfinishedSummary(eventId as string),
    enabled: isAuthReady && eventId !== null && eventId.length > 0 && enabled,
    staleTime: STALE_MS,
    // Coming back to the tab or the app re-reads once the freshness window has passed.
    refetchOnWindowFocus: true,
  });
};

export const useUnfinishedList = (eventId: string | null, query: string, enabled: boolean) => {
  const { isAuthReady } = useAuth();
  return useInfiniteQuery<UnfinishedPage, Error>({
    queryKey: eventId !== null && enabled ? unfinishedKeys.list(eventId, query) : unfinishedKeys.idle(),
    enabled: isAuthReady && eventId !== null && eventId.length > 0 && enabled,
    staleTime: STALE_MS,
    // Coming back to the tab or the app re-reads once the freshness window has passed.
    refetchOnWindowFocus: true,
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage): string | null => lastPage.nextCursor,
    queryFn: async ({ pageParam }) =>
      (await loadUnfinishedHostService()).listUnfinished(
        eventId as string,
        typeof pageParam === "string" ? pageParam : null,
        query,
      ),
  });
};

/**
 * Stop reminders for one person. On success the person's row is written into every cached page
 * (no refetch race), then the summary and lists are marked stale. `onError` reports to the user.
 */
export const useStopUnfinishedReminders = (
  eventId: string,
  onError: (error: Error) => void,
) => {
  const queryClient = useQueryClient();
  return useMutation<UnfinishedPerson, Error, string>({
    mutationFn: async (id: string) => (await loadUnfinishedHostService()).stopUnfinishedReminders(eventId, id),
    onSuccess: (row) => {
      queryClient.setQueriesData<{ pages: UnfinishedPage[]; pageParams: unknown[] }>(
        { queryKey: unfinishedKeys.lists(eventId) },
        (old) =>
          old === undefined
            ? old
            : {
                ...old,
                pages: old.pages.map((page) => ({
                  ...page,
                  rows: page.rows.map((r) => (r.id === row.id ? row : r)),
                })),
              },
      );
      void queryClient.invalidateQueries({ queryKey: unfinishedKeys.summary(eventId) });
      void queryClient.invalidateQueries({ queryKey: unfinishedKeys.lists(eventId), refetchType: "none" });
    },
    onError,
  });
};

/**
 * #4928 S4 — the counts-only quote for Message all (personId null) or one person: the composer's
 * header chips and methods, and the page's "Message all {n}" with its "{k} unsubscribed" line.
 */
export const useUnfinishedMessageQuote = (eventId: string | null, personId: string | null, enabled: boolean) => {
  const { isAuthReady } = useAuth();
  return useQuery<UnfinishedMessageQuote, Error>({
    queryKey:
      eventId !== null && enabled ? unfinishedKeys.messageQuote(eventId, personId) : unfinishedKeys.idle(),
    queryFn: () => fetchUnfinishedMessageQuote(eventId as string, personId),
    enabled: isAuthReady && eventId !== null && eventId.length > 0 && enabled,
    staleTime: STALE_MS,
    // Coming back to the tab or the app re-reads once the freshness window has passed.
    refetchOnWindowFocus: true,
  });
};
