/**
 * #4928 S4 — the Message composer's reads and send. The composer route's own hook file: the quote
 * loads the host service on intent (as the page's does), and the send goes through
 * unfinishedMessageService, which only the composer loads.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import type { UnfinishedMessageQuote } from "../services/unfinishedHostService";
import {
  sendUnfinishedMessage,
  type UnfinishedMessageInput,
  type UnfinishedMessageResult,
} from "../services/unfinishedMessageService";
import {
  fetchUnfinishedMessageQuote,
  UNFINISHED_STALE_MS,
  unfinishedKeys,
} from "./unfinishedCheckoutKeys";

/** The counts-only quote for Message all (personId null) or one person: chips and methods. */
export const useUnfinishedMessageQuote = (eventId: string | null, personId: string | null, enabled: boolean) => {
  // ORCH-1004: biz_marketing_unfinished_quote_v1 checks auth.uid(); wait for the restored session.
  const { isAuthReady } = useAuth();
  return useQuery<UnfinishedMessageQuote, Error>({
    queryKey:
      eventId !== null && enabled ? unfinishedKeys.messageQuote(eventId, personId) : unfinishedKeys.idle(),
    queryFn: () => fetchUnfinishedMessageQuote(eventId as string, personId),
    enabled: isAuthReady && eventId !== null && eventId.length > 0 && enabled,
    staleTime: UNFINISHED_STALE_MS,
    // Coming back to the tab or the app re-reads once the freshness window has passed.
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
