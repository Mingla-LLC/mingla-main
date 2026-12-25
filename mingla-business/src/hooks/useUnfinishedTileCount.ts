/**
 * #4928 S3 — the event tile's count (SC-E1): people waiting on a ticketed event, read only for
 * marketing manager and up (never a scanner). The event page's own hook file, so the page carries
 * nothing else of the unfinished-checkout code.
 */
import { useQuery } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import type { UnfinishedSummary } from "../services/unfinishedHostService";
import {
  canReadUnfinished,
  UNFINISHED_STALE_MS,
  fetchUnfinishedSummary,
  unfinishedKeys,
} from "./unfinishedCheckoutKeys";

/**
 * 0 means no tile: nobody waiting, the Mingla switch off, the role still loading or refused,
 * another kind of listing, or the count not loaded yet.
 */
export const useUnfinishedTileCount = (input: {
  eventId: string | null;
  isTicketedEvent: boolean;
  role: { isLoading: boolean; isError: boolean; role: unknown; rank: number };
}): number => {
  // ORCH-1004: the biz_* host functions check auth.uid(); wait for the restored session.
  const { isAuthReady } = useAuth();
  const readable =
    input.isTicketedEvent &&
    !input.role.isLoading &&
    !input.role.isError &&
    input.role.role !== null &&
    canReadUnfinished(input.role.rank);
  const eventId = input.eventId;
  const summary = useQuery<UnfinishedSummary, Error>({
    queryKey: eventId !== null && readable ? unfinishedKeys.summary(eventId) : unfinishedKeys.idle(),
    queryFn: () => fetchUnfinishedSummary(eventId as string),
    enabled: isAuthReady && eventId !== null && eventId.length > 0 && readable,
    staleTime: UNFINISHED_STALE_MS,
    // Coming back to the tab or the app re-reads once the freshness window has passed.
    refetchOnWindowFocus: true,
  });
  return readable && summary.data?.flagOn === true ? summary.data.waiting : 0;
};
