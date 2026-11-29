/**
 * Issue #3645 (bundle C) — the decode half of `ticketProviderMinimum.ts`: the
 * one thing a pay page must know eagerly (is this quote under the provider's
 * floor, so Pay is off), with no copy, no strings and no Intl.
 *
 * Split out for the Host web boot payload (#3493): the buyer pay pages import
 * this tiny module; the sentence (`ticketProviderMinimum.ts`) loads only when
 * a basket is actually under the floor. Every export here is re-exported from
 * `./ticketProviderMinimum.ts`, so existing importers are unchanged.
 *
 * Pure: no React, no supabase, no app imports (I-MOR-0827-PACKAGE-ISOLATION).
 */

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
