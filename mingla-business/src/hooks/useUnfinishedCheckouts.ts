/**
 * #4928 S3 — the host's unfinished checkouts: the tile's count, the page (50 a page, newest first),
 * Stop reminders and Orders' "After reminder" ids. Reads need marketing manager and up (the server
 * refuses scanners with 42501, so the reads stay disabled below that rank and never fire for them).
 */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  getRecoveredOrderIds,
  getUnfinishedSummary,
  listUnfinished,
  stopUnfinishedReminders,
  type UnfinishedPage,
  type UnfinishedPerson,
  type UnfinishedSummary,
} from "../services/unfinishedCheckoutService";
import {
  getUnfinishedMessageQuote,
  sendUnfinishedMessage,
  type UnfinishedMessageInput,
  type UnfinishedMessageQuote,
  type UnfinishedMessageResult,
} from "../services/unfinishedMessageService";
import { useAuth } from "../context/AuthContext";
import { BRAND_ROLE_RANK } from "../utils/brandRole";
import { unfinishedKeys } from "./unfinishedCheckoutKeys";

const STALE_MS = 60_000;

/** The rank that opens a ticketed event's Unfinished page (server: biz_* host functions). */
export const canReadUnfinished = (rank: number): boolean => rank >= BRAND_ROLE_RANK.marketing_manager;
/** The rank that may Stop reminders (the rank that edits the event). */
export const canStopUnfinishedReminders = (rank: number): boolean => rank >= BRAND_ROLE_RANK.event_manager;

export const useUnfinishedSummary = (eventId: string | null, enabled: boolean) => {
  // ORCH-1004: the biz_* host functions check auth.uid(); wait for the restored session.
  const { isAuthReady } = useAuth();
  return useQuery<UnfinishedSummary, Error>({
    queryKey: eventId !== null && enabled ? unfinishedKeys.summary(eventId) : unfinishedKeys.idle(),
    queryFn: () => getUnfinishedSummary(eventId as string),
    enabled: isAuthReady && eventId !== null && eventId.length > 0 && enabled,
    staleTime: STALE_MS,
    refetchOnWindowFocus: true,
  });
};

/**
 * The event tile's count (SC-E1): people waiting on a ticketed event, read only for marketing
 * manager and up (never a scanner). 0 means no tile: nobody waiting, the Mingla switch off, the
 * role still loading or refused, another kind of listing, or the count not loaded yet.
 */
export const useUnfinishedTileCount = (input: {
  eventId: string | null;
  isTicketedEvent: boolean;
  role: { isLoading: boolean; isError: boolean; role: unknown; rank: number };
}): number => {
  const readable =
    input.isTicketedEvent &&
    !input.role.isLoading &&
    !input.role.isError &&
    input.role.role !== null &&
    canReadUnfinished(input.role.rank);
  const summary = useUnfinishedSummary(input.eventId, readable);
  return readable && summary.data?.flagOn === true ? summary.data.waiting : 0;
};

export const useUnfinishedList = (eventId: string | null, query: string, enabled: boolean) => {
  const { isAuthReady } = useAuth();
  return useInfiniteQuery<UnfinishedPage, Error>({
    queryKey: eventId !== null && enabled ? unfinishedKeys.list(eventId, query) : unfinishedKeys.idle(),
    enabled: isAuthReady && eventId !== null && eventId.length > 0 && enabled,
    staleTime: STALE_MS,
    refetchOnWindowFocus: true,
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage): string | null => lastPage.nextCursor,
    queryFn: ({ pageParam }) =>
      listUnfinished(eventId as string, typeof pageParam === "string" ? pageParam : null, query),
  });
};

export const useRecoveredOrderIds = (eventId: string | null, enabled: boolean) => {
  const { isAuthReady } = useAuth();
  return useQuery<string[], Error>({
    queryKey: eventId !== null && enabled ? unfinishedKeys.recoveredOrders(eventId) : unfinishedKeys.idle(),
    queryFn: () => getRecoveredOrderIds(eventId as string),
    enabled: isAuthReady && eventId !== null && eventId.length > 0 && enabled,
    staleTime: STALE_MS,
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
    mutationFn: (id: string) => stopUnfinishedReminders(eventId, id),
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
    queryFn: () => getUnfinishedMessageQuote(eventId as string, personId),
    enabled: isAuthReady && eventId !== null && eventId.length > 0 && enabled,
    staleTime: STALE_MS,
    refetchOnWindowFocus: true,
  });
};

/**
 * #4928 S4 — sends a Message / Message all. The caller keeps ONE clientRequestId per compose
 * session and passes it on every try, so a retry continues the same send (never a second one).
 * Once it settles (a failure may come after some people were messaged) the summary, the lists
 * (statuses and timelines) and every quote of the event are stale. `onError` reports to the user.
 */
export const useSendUnfinishedMessage = (eventId: string, onError: (error: Error) => void) => {
  const queryClient = useQueryClient();
  return useMutation<UnfinishedMessageResult, Error, UnfinishedMessageInput>({
    mutationFn: (input) => sendUnfinishedMessage(input),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: unfinishedKeys.summary(eventId) });
      void queryClient.invalidateQueries({ queryKey: unfinishedKeys.lists(eventId) });
      void queryClient.invalidateQueries({ queryKey: unfinishedKeys.messageQuotes(eventId) });
    },
    onError,
  });
};
