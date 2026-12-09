import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { useAuth } from "../context/AuthContext";

import {
  fetchEventFreeTickets,
  fetchEventGuestCapacity,
  fetchEventOfferUsage,
  fetchRefundFreePreview,
  type EventGuestCapacity,
  type OfferUsage,
  type OrderFreeTickets,
  type RefundFreeOutcome,
} from "../services/eventFreeTicketsService";

export const eventFreeTicketsKeys = {
  all: ["event-free-tickets"] as const,
  byEvent: (eventId: string) => [...eventFreeTicketsKeys.all, "event", eventId] as const,
  offerUsage: (eventId: string) => [...eventFreeTicketsKeys.all, "offer-usage", eventId] as const,
  guestCapacity: (eventId: string) =>
    [...eventFreeTicketsKeys.all, "guest-capacity", eventId] as const,
  refundPreview: (orderId: string, linesKey: string) =>
    [...eventFreeTicketsKeys.all, "refund-preview", orderId, linesKey] as const,
};

/** #4830 — free tickets per order (and outside capacity), from the server. */
export function useEventFreeTickets(
  eventId: string | null,
): UseQueryResult<Map<string, OrderFreeTickets>> {
  const { isAuthReady } = useAuth();
  return useQuery({
    queryKey: eventFreeTicketsKeys.byEvent(eventId ?? "none"),
    queryFn: () => fetchEventFreeTickets(eventId as string),
    enabled: isAuthReady && eventId !== null,
    staleTime: 30_000,
  });
}

/** #4830 — per ticket type, the latest offer's free tickets given. */
export function useEventOfferUsage(
  eventId: string | null,
): UseQueryResult<Map<string, OfferUsage>> {
  const { isAuthReady } = useAuth();
  return useQuery({
    queryKey: eventFreeTicketsKeys.offerUsage(eventId ?? "none"),
    queryFn: () => fetchEventOfferUsage(eventId as string),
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
    queryFn: () => fetchEventGuestCapacity(eventId as string),
    enabled: isAuthReady && eventId !== null,
    staleTime: 30_000,
  });
}

/**
 * #4830 — what a refund of these lines does to the order's free tickets
 * (D-2), from the server's own plan. Debounced like useRefundPreview; off
 * when the order has no free line.
 */
export function useRefundFreePreview(
  orderId: string | null,
  lines: Array<{ orderLineItemId: string; quantity: number }>,
  hasFreeLines: boolean,
): UseQueryResult<RefundFreeOutcome[], Error> & { isDebouncing: boolean } {
  const { isAuthReady } = useAuth();
  const immediateKey = JSON.stringify(lines);
  const [debouncedKey, setDebouncedKey] = useState(immediateKey);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedKey(immediateKey), 250);
    return () => clearTimeout(timer);
  }, [immediateKey]);
  const debouncedLines = useMemo(
    () => JSON.parse(debouncedKey) as Array<{ orderLineItemId: string; quantity: number }>,
    [debouncedKey],
  );
  const query = useQuery<RefundFreeOutcome[], Error>({
    queryKey: eventFreeTicketsKeys.refundPreview(orderId ?? "disabled", debouncedKey),
    enabled:
      isAuthReady &&
      orderId !== null &&
      hasFreeLines &&
      debouncedLines.every((line) => line.orderLineItemId.length > 0 && line.quantity > 0),
    staleTime: 0,
    retry: false,
    queryFn: () => fetchRefundFreePreview(orderId as string, debouncedLines),
  });
  return { ...query, isDebouncing: immediateKey !== debouncedKey };
}
