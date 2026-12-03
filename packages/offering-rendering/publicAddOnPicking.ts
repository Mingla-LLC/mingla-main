/**
 * issue #3281 — the public page picker's half of the add-on picks: replacing
 * one ticket's picks and the add-ons a buyer may pick on the page. Only the
 * page's picker (OfferingAddOnsPicker, in the on-use add-ons chunk) imports
 * it; the checkout half (seedLineAddOns, the wire format) is
 * publicAddOnPicks.ts.
 *
 * No array spread or destructuring: Explorer's class D payment suites load
 * the picker with no Babel runtime helpers installed.
 */

import type { CheckoutAddOnRequest } from "./ticketCheckoutContract";
import { parsePublicTicketExtras, type PublicTicketExtra } from "./ticketExtrasCart.ts";
import { publicAddOnChips } from "./offeringAddOnChips.ts";
import type { PublicAddOnPicks } from "./publicAddOnPicksWire.ts";

/** The picks with one ticket's list replaced; an empty list drops the ticket. */
export function withTicketPicks(
  picks: PublicAddOnPicks,
  ticketId: string,
  next: readonly CheckoutAddOnRequest[] | undefined,
): Record<string, readonly CheckoutAddOnRequest[]> {
  const out: Record<string, readonly CheckoutAddOnRequest[]> = {};
  for (const id of Object.keys(picks)) {
    if (id !== ticketId) out[id] = picks[id];
  }
  if (next !== undefined && next.length > 0) out[ticketId] = next;
  return out;
}

/**
 * The add-ons a buyer may pick on the public page for one ticket: what the
 * reader sent and the host shows on the page (show_on_public_page). Hidden
 * ones are still offered at checkout.
 */
export function publicPickableExtras(raw: unknown): PublicTicketExtra[] {
  const shown = new Set(publicAddOnChips(raw).map((chip) => chip.id));
  return parsePublicTicketExtras(raw).filter((extra) => shown.has(extra.id));
}
