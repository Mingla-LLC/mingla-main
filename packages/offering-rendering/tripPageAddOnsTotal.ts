/**
 * issue #3281 — the trip page's Total counts the add-ons picked on the page.
 *
 * A buyer who picked a free package and a $5 transfer saw "Total: Free". The
 * page total summed packages only. This adds each picked add-on at its server
 * all-in unit price (`priceAllInCents`, the same figure the picker shows), for
 * packages the buyer has actually selected. Checkout still prices the order.
 *
 * No array spread or destructuring: Explorer's class D payment suites load the
 * offering package with no Babel runtime helpers installed.
 */

import { parsePublicTicketExtras } from "./ticketExtrasCart";

export type TripPageAddOnPicks = Readonly<
  Record<string, ReadonlyArray<{ addOnId: string; quantity: number }>>
>;

/** Σ picked add-on all-in cents per package (only packages with quantity > 0). */
export function tripPageAddOnsCentsByTier(
  tiers: ReadonlyArray<{ ticketTypeId: string; buyerExtras?: unknown }>,
  quantities: Readonly<Record<string, number>>,
  picks: TripPageAddOnPicks | undefined,
): Record<string, number> {
  const out: Record<string, number> = {};
  if (picks === undefined) return out;
  for (const tier of tiers) {
    if (!((quantities[tier.ticketTypeId] ?? 0) > 0)) continue;
    const tierPicks = picks[tier.ticketTypeId];
    if (tierPicks === undefined || tierPicks.length === 0) continue;
    const extras = parsePublicTicketExtras(tier.buyerExtras);
    let cents = 0;
    for (const pick of tierPicks) {
      if (!(pick.quantity > 0)) continue;
      const extra = extras.find((e) => e.id === pick.addOnId);
      if (extra === undefined) continue;
      cents += extra.priceAllInCents * Math.floor(pick.quantity);
    }
    if (cents > 0) out[tier.ticketTypeId] = cents;
  }
  return out;
}
