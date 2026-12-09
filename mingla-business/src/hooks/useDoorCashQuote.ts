import { useQuery } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import { doorBasketKey } from "./useEventDoorSales";

// #4830 page-size pass — moved verbatim from useEventDoorSales.ts so it ships
// in its only screen's chunk, not the eager web __common chunk. The quote read
// loads on first use; a failed load rejects the query, which the screen
// already shows as its quote error state.
const loadDoorQuoteService = () => import("../services/doorQuoteService");

export const doorCashQuoteKeys = {
  all: ["door-cash-quote"] as const,
  quote: (eventId: string, eventDateId: string | null, basket: string) =>
    [...doorCashQuoteKeys.all, eventId, eventDateId ?? "", basket] as const,
};

/** #4830 — the server's door cash / manual total and free tickets. */
export function useDoorCashQuote(input: {
  eventId: string | null;
  eventDateId: string | null;
  lines: { ticketTypeId: string; quantity: number }[];
  enabled: boolean;
}) {
  const { isAuthReady } = useAuth();
  const lines = input.lines.filter((line) => line.quantity > 0);
  const basket = doorBasketKey(lines);
  return useQuery({
    queryKey: doorCashQuoteKeys.quote(input.eventId ?? "", input.eventDateId, basket),
    queryFn: async () =>
      (await loadDoorQuoteService()).quoteDoorCash({
        eventId: input.eventId as string,
        eventDateId: input.eventDateId,
        lines,
      }),
    enabled:
      input.enabled && isAuthReady && input.eventId !== null && input.eventId.length > 0 &&
      basket.length > 0,
    staleTime: 30_000,
    retry: 1,
  });
}
