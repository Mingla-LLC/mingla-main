/**
 * issue #3281 (bundle 2) — buyer-page helpers for the ticket bar. Their own
 * module (not the barrel): only the lazily loaded buyer page calls them, so
 * they stay out of the eager web bundle.
 */
import { ticketStateWord } from "./offeringCta.ts";
import type { PublicTicketProps } from "./types";

/**
 * The tier a "Join waitlist" bar opens: the first visible tier the bar offers
 * a waitlist for — its card reads "Sold out" (nothing else blocks it) and it
 * has one; never a tier that is still to open, paused, ended or door-only.
 * The same rule as the bar's (offeringCta); a test pins that they agree.
 */
export const waitlistTicketFor = <T extends PublicTicketProps>(
  tickets: readonly T[],
): T | undefined =>
  tickets.find(
    (t) =>
      t.visibility !== "hidden" &&
      t.waitlistEnabled &&
      ticketStateWord(t, false) === "Sold out",
  );

/**
 * Milliseconds until the next tier's sale opens or closes (null when none is
 * ahead), capped below the 32-bit timer limit; the bar and the tier cards
 * read the clock, so the page re-renders then.
 */
export const nextTicketSaleBoundaryDelayMs = (
  tickets: readonly Pick<PublicTicketProps, "saleStartAt" | "saleEndAt">[],
  nowMs: number,
): number | null => {
  let next: number | null = null;
  for (const t of tickets) {
    for (const at of [t.saleStartAt, t.saleEndAt]) {
      const ms = at ? Date.parse(at) : Number.NaN;
      if (ms > nowMs && (next === null || ms < next)) next = ms;
    }
  }
  return next === null ? null : Math.min(2_147_483_000, next - nowMs);
};
