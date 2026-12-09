import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { useAuth } from "../context/AuthContext";
import type { RefundFreeOutcome } from "../services/eventFreeTicketsDisplay";

import { eventFreeTicketsKeys } from "./eventFreeTicketsKeys";

// #4830 page-size pass — moved verbatim from useEventFreeTickets.ts so it ships
// in its only screen's chunk, not the eager web __common chunk. The reader loads
// on first use; a failed load rejects the query like any other read error.
const loadFreeTicketsService = () => import("../services/eventFreeTicketsService");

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
    queryFn: async () =>
      (await loadFreeTicketsService()).fetchRefundFreePreview(orderId as string, debouncedLines),
  });
  return { ...query, isDebouncing: immediateKey !== debouncedKey };
}
