/**
 * #4832 — kept in its own module (not rsvpHubMetrics) so only the RSVP
 * dashboard route loads it: rsvpHubMetrics is shared by the Hub list and the
 * event service, and anything added there lands in the Host web boot payload.
 */
import { formatRsvpGoingLabel } from "./rsvpHubMetrics";
/**
 * #4832 — what the RSVP dashboard's headcount card and Guests tile say.
 * The detail read's count (fresh on mount) wins, the Hub list row is the
 * fallback, and while neither has a count the card says Loading… or that the
 * count could not load. "No one's responded yet" only shows for a count that
 * actually loaded as 0 — the store app showed it for 2 going guests.
 */
export const rsvpDashboardGoing = (input: {
  detailCount: number | null;
  listCount: number | null;
  loading: boolean;
  kind: "live" | "past";
  capacity: number | null;
}): { count: number | null; title: string; sub: string | null; tileSub: string } => {
  const count = input.detailCount ?? input.listCount;
  if (count === null) {
    return input.loading
      ? { count, title: "Loading…", sub: null, tileSub: "Loading…" }
      : {
          count,
          title: "Couldn't load who's going",
          sub: "Try again in a moment",
          tileSub: "Guest list",
        };
  }
  const label = formatRsvpGoingLabel({
    kind: input.kind,
    goingCount: count,
    capacity: input.capacity,
  });
  if (count === 0 && input.kind !== "past") {
    return { count, title: "No one's responded yet", sub: "0 going", tileSub: label };
  }
  return { count, title: label, sub: "confirmed attending", tileSub: label };
};
