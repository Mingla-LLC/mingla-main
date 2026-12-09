import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";

import type {
  EventGuestCapacity,
  OrderFreeTickets,
} from "../services/eventFreeTicketsDisplay";

import { eventFreeTicketsKeys } from "./eventFreeTicketsKeys";

// #4830 page-size pass — the RPC readers load on first use, so host-only
// server reads stay out of the eager web __common chunk. A failed chunk load
// rejects the query like any other read error (the screens' error states).
// useEventOfferUsage and useRefundFreePreview live in their own files, beside
// their only screens (event detail Sales, the refund sheet).
const loadFreeTicketsService = () => import("../services/eventFreeTicketsService");

export { eventFreeTicketsKeys };

/** #4830 — free tickets per order (and outside capacity), from the server. */
export function useEventFreeTickets(
  eventId: string | null,
): UseQueryResult<Map<string, OrderFreeTickets>> {
  const { isAuthReady } = useAuth();
  return useQuery({
    queryKey: eventFreeTicketsKeys.byEvent(eventId ?? "none"),
    queryFn: async () =>
      (await loadFreeTicketsService()).fetchEventFreeTickets(eventId as string),
    enabled: isAuthReady && eventId !== null,
    staleTime: 30_000,
  });
}

/** #4830 F4 — the Guests footer numbers from the server. */
export function useEventGuestCapacity(
  eventId: string | null,
): UseQueryResult<EventGuestCapacity> {
  const { isAuthReady } = useAuth();
  return useQuery({
    queryKey: eventFreeTicketsKeys.guestCapacity(eventId ?? "none"),
    queryFn: async () =>
      (await loadFreeTicketsService()).fetchEventGuestCapacity(eventId as string),
    enabled: isAuthReady && eventId !== null,
    staleTime: 30_000,
  });
}

