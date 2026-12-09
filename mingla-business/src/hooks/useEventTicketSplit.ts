import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import {
  fetchEventTicketSplit,
  type EventTicketSplit,
} from "../services/eventTicketSplitService";

export const eventTicketSplitKeys = {
  all: ["event-ticket-split"] as const,
  detail: (eventId: string) => [...eventTicketSplitKeys.all, eventId] as const,
};

/** #4830 — per-ticket paid/free split from the server; empty when no free tickets. */
export function useEventTicketSplit(
  eventId: string | null,
): UseQueryResult<Map<string, EventTicketSplit>> {
  return useQuery({
    queryKey: eventTicketSplitKeys.detail(eventId ?? "none"),
    queryFn: () => fetchEventTicketSplit(eventId as string),
    enabled: eventId !== null,
    staleTime: 30_000,
  });
}
