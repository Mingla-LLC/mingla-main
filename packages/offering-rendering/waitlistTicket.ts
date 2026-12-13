/**
 * issue #3281 (bundle 2) — the tier a "Join waitlist" bar opens: the first
 * visible SOLD-OUT tier with a waitlist (the only kind the bar offers one
 * for), never a tier that is still to open or paused.
 *
 * Its own module (not the barrel): only the lazily loaded buyer page calls it,
 * so it stays out of the eager web bundle.
 */
import { ticketIsSoldOut } from "./offeringCta.ts";
import type { PublicTicketProps } from "./types";

export const waitlistTicketFor = <T extends PublicTicketProps>(
  tickets: readonly T[],
): T | undefined =>
  tickets.find(
    (t) => t.visibility !== "hidden" && t.waitlistEnabled && ticketIsSoldOut(t),
  );
