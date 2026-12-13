/**
 * ORCH-1150 — pure Hub RSVP metric formatting (no RN import).
 *
 * The Hub event list-card + manage-sheet render "N going" for an RSVP event
 * instead of revenue/tickets-sold (Step 11). Extracted so the label + count
 * math are unit-testable without the react-native render chain. See SPEC §8 step 11.
 */

/**
 * ORCH-1150 Step 12 — the RSVP edit-published "they'll be notified" notice copy.
 * Pure so it's testable without the RN render. SPEC §12.
 */
export const rsvpEditNoticeCopy = (goingCount: number): string =>
  goingCount > 0
    ? `${goingCount} ${goingCount === 1 ? "guest is" : "guests are"} going — they'll be notified if you change the date, time, or place.`
    : "Guests who RSVP will be notified if you change the date, time, or place.";

/** Sum each going+approved guest plus their plus_count (the §4.1c cap formula). */
export const sumRsvpGoingCount = (
  rows: ReadonlyArray<{ plus_count: number | null }>,
): number => rows.reduce((acc, r) => acc + 1 + (r.plus_count ?? 0), 0);

/**
 * The Hub "N going" subtext. Draft → "Not published" (nobody can RSVP yet).
 * A finite capacity shows "N / cap going"; unlimited shows "N going".
 */
export const formatRsvpGoingLabel = (input: {
  kind: "draft" | "live" | "past";
  goingCount: number;
  capacity: number | null;
}): string => {
  if (input.kind === "draft") return "Not published";
  if (input.capacity !== null) {
    return `${input.goingCount} / ${input.capacity} going`;
  }
  return `${input.goingCount} going`;
};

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
