import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";

import type { EventTicketSplit } from "../services/eventFreeTicketsDisplay";

export const eventTicketSplitKeys = {
  all: ["event-ticket-split"] as const,
  detail: (eventId: string) => [...eventTicketSplitKeys.all, eventId] as const,
};

/** #4830 — per-ticket paid/free split from the server; empty when no free tickets. */
export function useEventTicketSplit(
  eventId: string | null,
): UseQueryResult<Map<string, EventTicketSplit>> {
  const { isAuthReady } = useAuth();
  return useQuery({
    queryKey: eventTicketSplitKeys.detail(eventId ?? "none"),
    // #4830 page-size pass — the reader loads on first use (out of eager __common).
    queryFn: async () =>
      (await import("../services/eventTicketSplitService")).fetchEventTicketSplit(eventId as string),
    enabled: isAuthReady && eventId !== null,
    staleTime: 30_000,
  });
}
