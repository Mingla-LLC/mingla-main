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
 * The wire format lives in publicAddOnPicksWire.ts; what the page's picker
 * itself needs (withTicketPicks, publicPickableExtras) lives in
 * publicAddOnPicking.ts, so the checkout routes that import this file do not
 * pull the add-on chips into the Host web boot payload.
 *
 * No array spread or destructuring: Explorer's class D payment suites load
 * this file with no Babel runtime helpers installed.
 */

import type { CheckoutAddOnRequest } from "./ticketCheckoutContract";
import {
  fitExtrasToLine,
  parsePublicTicketExtras,
} from "./ticketExtrasCart.ts";

export {
  decodeAddOnPicks,
  encodeAddOnPicks,
  type PublicAddOnPicks,
} from "./publicAddOnPicksWire.ts";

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
