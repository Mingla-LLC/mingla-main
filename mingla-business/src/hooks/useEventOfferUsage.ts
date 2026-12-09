import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import type { OfferUsage } from "../services/eventFreeTicketsDisplay";

import { eventFreeTicketsKeys } from "./eventFreeTicketsKeys";

// #4830 page-size pass — moved verbatim from useEventFreeTickets.ts so it ships
// in its only screen's chunk, not the eager web __common chunk. The reader loads
// on first use; a failed load rejects the query like any other read error.
const loadFreeTicketsService = () => import("../services/eventFreeTicketsService");

/** #4830 — per ticket type, the latest offer's free tickets given. */
export function useEventOfferUsage(
  eventId: string | null,
): UseQueryResult<Map<string, OfferUsage>> {
  const { isAuthReady } = useAuth();
  return useQuery({
    queryKey: eventFreeTicketsKeys.offerUsage(eventId ?? "none"),
    queryFn: async () =>
      (await loadFreeTicketsService()).fetchEventOfferUsage(eventId as string),
    enabled: isAuthReady && eventId !== null,
    staleTime: 30_000,
  });
}
