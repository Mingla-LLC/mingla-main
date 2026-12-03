/**
 * issue #3281 — add-ons picked on the public page, carried into checkout.
 *
 * The public page keeps one list of add-on picks per ticket, package or
 * option (the same `CheckoutAddOnRequest` a cart line carries). The page hands
 * them to checkout on the rail it already uses for the ticket choice (the
 * event `seed` query, the trip `lines` JSON, the experience route params), so
 * checkout opens with the same cart. Checkout fits every pick to what its own
 * line can carry before the first quote; the server prices and limits the
 * order. Nothing here computes a price.
 *
 * The wire format lives in publicAddOnPicksWire.ts.
 *
 * No array spread or destructuring: Explorer's class D payment suites load
 * this file with no Babel runtime helpers installed.
 */

import type { CheckoutAddOnRequest } from "./ticketCheckoutContract";
import {
  fitExtrasToLine,
  parsePublicTicketExtras,
  type PublicTicketExtra,
} from "./ticketExtrasCart.ts";
import { publicAddOnChips } from "./offeringAddOnChips.ts";
import type { PublicAddOnPicks } from "./publicAddOnPicksWire.ts";

export {
  decodeAddOnPicks,
  encodeAddOnPicks,
  type PublicAddOnPicks,
} from "./publicAddOnPicksWire.ts";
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

/**
 * What a checkout line starts with from the page's picks: only add-ons the
 * checkout itself offers on that ticket, each brought down to the line's cap
 * (maxPerTicket × tickets, places left, dates). Undefined when nothing fits.
 */
export function seedLineAddOns(
  requested: readonly CheckoutAddOnRequest[] | undefined,
  checkoutExtras: unknown,
  parentCount: number,
  lineDates: readonly string[],
): CheckoutAddOnRequest[] | undefined {
  if (requested === undefined || requested.length === 0) return undefined;
  const fitted = fitExtrasToLine(
    requested,
    parsePublicTicketExtras(checkoutExtras),
    parentCount,
    lineDates,
  );
  if (fitted === undefined || fitted.length === 0) return undefined;
  return fitted.map((entry) => ({ addOnId: entry.addOnId, quantity: entry.quantity }));
}
