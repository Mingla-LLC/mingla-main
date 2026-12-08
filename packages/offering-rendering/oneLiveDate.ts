/**
 * issue #3281 (one-day-left events) — the date rule every buyer surface shares.
 *
 * A multi-date event cut down to one live (not cancelled) date sells that date
 * like a one-day event: it is chosen for the buyer, there is no day box and the
 * price multiplier is 1. Checkout still receives the date's id, because a
 * multi-date checkout always requires a chosen day (issue_3313_event_day_choice).
 * Zero live dates stays an error. Used by Host web (public page, preview) and
 * Explorer (event screen, ticket sheet) so they cannot disagree.
 */
export interface LiveDateLike {
  id: string;
  cancelled?: boolean | null;
}

export const liveOccurrenceCount = (
  occurrences: readonly LiveDateLike[],
): number => occurrences.filter((o) => o.cancelled !== true).length;

/** The one live date's id, or null when there are none or several. */
export const soleLiveOccurrenceId = (
  occurrences: readonly LiveDateLike[],
): string | null => {
  const live = occurrences.filter((o) => o.cancelled !== true);
  return live.length === 1 ? live[0].id : null;
};
