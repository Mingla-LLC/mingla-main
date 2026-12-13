/**
 * #4832 — one RSVP event's confirmed-attending count, read for the RSVP
 * dashboard only.
 *
 * The store Host app showed "No one's responded yet · 0 going" while 2 guests
 * were going: the dashboard fell back to fetchBusinessEventById's hard-coded 0
 * while the brand list was loading, and nothing re-read it. This read uses the
 * same rule as the Hub list (going + approved, each plus their plus_count),
 * pages past the 1000-row read cap, and throws on a failed read so the screen
 * shows "could not load" instead of a false zero.
 *
 * It lives in its own module, imported only by app/rsvp/[id], so it ships in
 * that route's chunk and not in the Host web boot payload (#3493).
 */
import { useQuery } from "@tanstack/react-query";
import { supabase } from "./supabase";
import { sumRsvpGoingCount } from "../utils/rsvpHubMetrics";

const PAGE_SIZE = 1000;

export const fetchRsvpGoingCount = async (eventId: string): Promise<number> => {
  const rows: Array<{ plus_count: number | null }> = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("event_rsvps")
      .select("plus_count")
      .eq("event_id", eventId)
      .eq("rsvp_status", "going")
      .eq("approval_status", "approved")
      .order("id")
      .range(from, from + PAGE_SIZE - 1);
    if (error !== null) throw error;
    const page = (data ?? []) as Array<{ plus_count: number | null }>;
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
  }
  return sumRsvpGoingCount(rows);
};

export const rsvpGoingCountKey = (eventId: string) =>
  ["rsvp-going-count", eventId] as const;

/** Fresh on every mount; the dashboard also refetches it on focus. */
export const useRsvpGoingCount = (eventId: string | null) =>
  useQuery({
    queryKey: rsvpGoingCountKey(eventId ?? ""),
    queryFn: () => fetchRsvpGoingCount(eventId as string),
    enabled: eventId !== null,
    staleTime: 0,
    refetchOnMount: "always",
  });
