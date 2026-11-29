/**
 * Issue #3645 (bundle C) — a ticket basket whose charge, after its discounts,
 * is above zero but below the payment provider's minimum charge (for example
 * ₦60 when the floor is ₦100).
 *
 * `ticket-checkout-create` reports it two ways, both carrying the server's own
 * floor (clients never look it up in a table of their own):
 *   - the quote succeeds and gains `providerMinimum: { minCents, currency }`,
 *     so the cart shows the breakdown, this sentence, and no Pay;
 *   - a create that gets past an older client is refused with 422
 *     `{ error: "checkout_below_provider_minimum", minCents, currency }`
 *     before any provider is called.
 *
 * Pure: no React, no supabase, no app imports (I-MOR-0827-PACKAGE-ISOLATION).
 */
import { withCurrencyGlyph } from "./currencyGlyph.ts";

/** The create refusal's error token (and the quote field's reason). */
export const CHECKOUT_BELOW_PROVIDER_MINIMUM =
  "checkout_below_provider_minimum" as const;

export interface TicketProviderMinimum {
  /** The provider's floor, minor units of `currency`. */
  minCents: number;
  /** ISO 4217, upper case: the currency the provider charges in. */
  currency: string;
}

/**
 * Reads `providerMinimum` from a quote, or `{ minCents, currency }` from a
 * refusal body. A missing or malformed value is dropped, never guessed.
 */
export function decodeProviderMinimum(
  value: unknown,
): TicketProviderMinimum | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const { minCents, currency } = value as {
    minCents?: unknown;
    currency?: unknown;
  };
  if (
    typeof minCents !== "number" || !Number.isSafeInteger(minCents) ||
    minCents <= 0
  ) {
    return undefined;
  }
  if (typeof currency !== "string") return undefined;
  const code = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return undefined;
  return { minCents, currency: code };
}

/** "₦100.00", "£0.30", "€0.50": the floor as the buyer reads it. */
export function providerMinimumAmountText(
  minimum: TicketProviderMinimum,
): string {
  let formatted: string;
  try {
    formatted = new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency: minimum.currency,
    }).format(minimum.minCents / 100);
  } catch {
    formatted = `${minimum.currency} ${(minimum.minCents / 100).toFixed(2)}`;
  }
  return withCurrencyGlyph(formatted, minimum.currency);
}

/** True when the buyer typed a code: removing it is then the way out. */
export function quoteUsesDiscountCode(
  quote: { discounts?: ReadonlyArray<{ kind?: unknown }> | null } | null,
): boolean {
  return Array.isArray(quote?.discounts) &&
    quote.discounts.some((discount) => discount?.kind === "code");
}

/**
 * The one sentence the cart, the checkout pages and the refusal show. A sale
 * price or an automatic discount has no code to remove, so it only says to
 * add tickets.
 */
export function ticketProviderMinimumCopy(
  minimum: TicketProviderMinimum,
  options: { withCode: boolean },
): string {
  const amount = providerMinimumAmountText(minimum);
  return options.withCode
    ? `With this code the total is below ${amount}, the smallest amount the payment provider can charge. Remove the code or add more tickets.`
    : `This total is below ${amount}, the smallest amount the payment provider can charge. Add more tickets to continue.`;
}

/** Shown when the server's floor could not be read from the refusal. */
export const TICKET_PROVIDER_MINIMUM_FALLBACK_COPY =
  "This total is below the smallest amount the payment provider can charge. Remove the code or add more tickets.";

/** Every paid-rail refusal says whether money moved; this one never did. */
const NOT_CHARGED = "You have not been charged.";

/**
 * The create-time refusal (422 `checkout_below_provider_minimum`): the cart
 * sentence, or the fallback when the floor could not be read, plus that the
 * buyer was not charged (the server refuses before any provider call).
 */
export function ticketProviderMinimumRefusalCopy(
  minimum: TicketProviderMinimum | undefined,
  options: { withCode: boolean },
): string {
  const lead = minimum === undefined
    ? TICKET_PROVIDER_MINIMUM_FALLBACK_COPY
    : ticketProviderMinimumCopy(minimum, options);
  return `${lead} ${NOT_CHARGED}`;
}

/**
 * The door-pay guest: the host made the code, so the guest can neither add
 * tickets nor remove a code. Only a new code from the host can be paid.
 */
export function doorCodeProviderMinimumCopy(
  minimum: TicketProviderMinimum | undefined,
): string {
  const amount = minimum === undefined
    ? "the smallest amount the payment provider can charge"
    : `${providerMinimumAmountText(minimum)}, the smallest amount the payment provider can charge`;
  return `This code's total is below ${amount}, so it can't be paid. Ask the host for a new code. ${NOT_CHARGED}`;
}
