/**
 * Issue #3645 (bundle C) — the ONE buyer-web reading of a ticket quote's
 * `providerMinimum`: the charge after discounts is above zero but below the
 * payment provider's floor, so the cart shows the breakdown, the shared
 * sentence and no Pay.
 *
 * Every pay surface (event, trip and experience payment steps, and the cart's
 * discount field) reads it through here, so the copy and the "Pay is off"
 * decision cannot drift between them. It is derived from the quote the page
 * holds NOW: when the quote changes, refreshes (the cart drops it to null) or
 * errors, the block goes with it — a stale floor can never stick.
 *
 * The value is decoded again here, not only in the quote service, because a
 * 409 `checkout_review_required` hands the page a quote that never went
 * through `quoteTicketCheckout`.
 */
import type { TicketQuote } from "@mingla/offering-rendering/discountQuote";
import {
  decodeProviderMinimum,
  quoteUsesDiscountCode,
  ticketProviderMinimumCopy,
  type TicketProviderMinimum,
} from "@mingla/offering-rendering/ticketProviderMinimum";

export interface QuoteProviderMinimumBlock {
  minimum: TicketProviderMinimum;
  /** The sentence the buyer reads; names the code only when one applied. */
  copy: string;
}

/** Null when this quote can be paid (or there is no quote). */
export function quoteProviderMinimumBlock(
  quote: TicketQuote | null | undefined,
): QuoteProviderMinimumBlock | null {
  if (quote === null || quote === undefined) return null;
  const minimum = decodeProviderMinimum(quote.providerMinimum);
  if (minimum === undefined) return null;
  return {
    minimum,
    copy: ticketProviderMinimumCopy(minimum, {
      withCode: quoteUsesDiscountCode(quote),
    }),
  };
}
