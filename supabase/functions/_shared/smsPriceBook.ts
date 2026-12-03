import { MAPPED_COUNTRIES, smsMarketingCountry } from "./e164Country.ts";
import { resolveOfferingInviteSmsPriceBook } from "./runtimeConfig.ts";
import { smsProviderForCountry } from "./adapters/smsAdapter.ts";
import {
  type SmsCountrySwitchesSnapshot,
  smsMarketingRouteFromSwitches,
} from "./smsCountrySwitches.ts";

import type { MmsRateV1, SmsRateV1 } from "./smsPriceTable.ts";
export type { MmsRateV1, SmsRateV1 };
/** #4656 — a per-segment SMS rate or a per-message MMS rate (same money shape). */
export type MessageRateV1 = SmsRateV1 | MmsRateV1;

export interface SmsCostInput<T> {
  key: string;
  normalizedPhone: string;
  segments: number;
  target: T;
}

export interface SmsCostAllocation<T> extends SmsCostInput<T> {
  rate: MessageRateV1;
  allocatedCostMinor: number;
}

export function validatedSmsRates(
  now: Date,
  suppliedRaw?: unknown[],
): SmsRateV1[] {
  const raw = suppliedRaw ?? resolveOfferingInviteSmsPriceBook();
  // #4273 — a configured book with no rates prices nothing. Since an unpriced
  // phone is now skipped rather than failing the quote, an empty book would
  // read as "every number is in a country Mingla can't text": fail it closed
  // as a missing book instead.
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("cost_unavailable:sms_rate_book_missing");
  }
  const seen = new Set<string>();
  return raw.map((entry) => {
    const rate = entry as SmsRateV1;
    // #4273 — an entry must price a country Mingla can map, on the route that
    // country actually sends by (smsProviderForCountry), once. A wrong route
    // or a duplicate would silently price nothing or the wrong thing; fail the
    // book closed so the bad entry is found before a quote uses it.
    if (
      typeof rate?.country !== "string" ||
      !MAPPED_COUNTRIES.includes(rate.country) ||
      rate.provider !== smsProviderForCountry(rate.country) ||
      seen.has(rate.country)
    ) throw new Error("cost_unavailable:sms_rate_book_invalid");
    seen.add(rate.country);
    if (
      typeof rate?.rateId !== "string" ||
      (rate.provider !== "twilio" && rate.provider !== "termii") ||
      !/^[A-Z]{2}$/.test(rate.country) || !/^[A-Z]{3}$/.test(rate.currency) ||
      rate.unit !== "sms_segment" ||
      !Number.isSafeInteger(rate.minorNumerator) ||
      rate.minorNumerator <= 0 ||
      !Number.isSafeInteger(rate.minorDenominator) ||
      rate.minorDenominator <= 0 ||
      !Number.isFinite(Date.parse(rate.effectiveAt)) ||
      !Number.isFinite(Date.parse(rate.expiresAt)) ||
      typeof rate.sourceReference !== "string" ||
      rate.sourceReference.length === 0
    ) throw new Error("cost_unavailable:sms_rate_book_invalid");
    if (Date.parse(rate.effectiveAt) > now.getTime()) {
      throw new Error("cost_unavailable:sms_rate_book_not_effective");
    }
    if (Date.parse(rate.expiresAt) <= now.getTime()) {
      throw new Error("cost_unavailable:sms_rate_book_expired");
    }
    return rate;
  });
}

/**
 * #4273 — the honest reason a reachable phone is not texted: its country (or
 * provider route) has no rate in the book, or no country can be read from it.
 * The person is skipped, never a quote failure. An expired, missing, invalid
 * or not-yet-effective BOOK still fails the whole quote (validatedSmsRates).
 */
export const SMS_UNPRICED_COUNTRY = "sms_unpriced_country";

/**
 * #4273 — THE one rule for "can Mingla price (and so text) this phone".
 * Country from the handset; NG routes to Termii, everything else to Twilio.
 * Null = unpriced. The Blast quote, the invite quote and the send guard all
 * call this, so they skip exactly the same numbers.
 * Invariant I-4273-UNPRICED-ONE-RULE is declared beside its proof,
 * supabase/functions/marketing-send/issue_4273_sms_unpriced_country.implementor.test.ts.
 */
export function smsRateForPhone<
  R extends Pick<SmsRateV1, "country" | "provider">,
>(
  normalizedPhone: string | null,
  rates: readonly R[],
  /**
   * #4273 — the country's own SMS switch. A country that is switched off is
   * as unpriced as one with no rate: "can't text their country yet".
   */
  isLive: (country: string) => boolean = () => true,
): R | null {
  if (normalizedPhone === null) return null;
  const country = smsMarketingCountry(normalizedPhone);
  if (country === null || !isLive(country)) return null;
  // #4273 — the ONE provider rule, shared with the adapter's sender choice.
  const provider = smsProviderForCountry(country);
  return rates.find((candidate) =>
    candidate.country === country && candidate.provider === provider
  ) ?? null;
}

/**
 * #4273 — the send-time guard's view of the configured book: every entry with
 * a country and provider, read WITHOUT the date checks (a sealed send must not
 * fail because the book aged after confirm). Null when no book is configured:
 * no quote can be sealed then, so the guard has nothing to protect.
 */
export function configuredSmsRoutes(
  suppliedRaw?: unknown,
): Array<Pick<SmsRateV1, "country" | "provider">> | null {
  const raw = suppliedRaw === undefined
    ? resolveOfferingInviteSmsPriceBook()
    : suppliedRaw;
  if (!Array.isArray(raw)) return null;
  return raw.flatMap((entry) => {
    const rate = entry as Partial<SmsRateV1> | null;
    return typeof rate?.country === "string" &&
        (rate.provider === "twilio" || rate.provider === "termii")
      ? [{ country: rate.country, provider: rate.provider }]
      : [];
  });
}

/**
 * #4273 — can Mingla text this country right now, under this snapshot of
 * public.sms_country_switches / sms_marketing_sender_config? Its own switch
 * must be on (and its sender registered), and it must have a sender route:
 * US/CA the toll-free service, NG Termii, alphanumeric countries the DB
 * marketing service. A null (unreadable) snapshot texts no one. The ONE rule
 * is smsMarketingRouteFromSwitches; this is a thin alias with no env read.
 */
export const smsCountryTextableNow = (
  country: string,
  snap: SmsCountrySwitchesSnapshot | null,
): boolean => smsMarketingRouteFromSwitches(country, snap) !== null;

export interface SmsCostSubtotal {
  currency: string;
  estimatedCostMinor: number;
}

/**
 * #4273 — prices every reachable phone with its own provider rate.
 *
 * A Blast may text numbers priced in different currencies (Termii bills NGN,
 * Twilio bills USD). This function never joins currencies: it returns one
 * subtotal per currency, each computed exactly as a single-currency quote
 * always was (ceil of the exact rational sum, largest-remainder allocation).
 * The ONE place currencies are joined is `buildMarketingBookQuote` with
 * `marketingSmsFx.ts`, which converts with the FX snapshot as of `quotedAt`
 * so a confirm rebuild reproduces the preview byte for byte. The top-level
 * `estimatedCostMinor` / `currency` are set only when there is at most one
 * currency; for a single currency every number is identical to before.
 */
export function allocateSmsCosts<T>(
  inputs: SmsCostInput<T>[],
  now: Date,
  /** #4656 — SMS rates, or MMS rates for picture-text recipients (segments = 1). */
  suppliedRates?: readonly MessageRateV1[],
  /**
   * #4273 — can this country be texted now (switch + sender route), from the
   * caller's snapshot of public.sms_country_switches. Required whenever there
   * is anything to price: absent means the switches could not be read, so the
   * quote fails closed as "SMS pricing unavailable".
   */
  isLive?: (country: string) => boolean,
): {
  allocations: SmsCostAllocation<T>[];
  /** #4273 — inputs whose phone has no rate: skipped, never priced. */
  unpriced: SmsCostInput<T>[];
  subtotals: SmsCostSubtotal[];
  estimatedCostMinor: number | null;
  currency: string | null;
} {
  if (inputs.length === 0) {
    return {
      allocations: [],
      unpriced: [],
      subtotals: [],
      estimatedCostMinor: 0,
      currency: null,
    };
  }
  // #4273 item 10 — prices come from public.sms_country_prices (loadSmsRates);
  // the caller always supplies them. None supplied = no prices: fail closed.
  void now;
  if (suppliedRates === undefined || suppliedRates.length === 0) {
    throw new Error("cost_unavailable:sms_rate_book_missing");
  }
  const rates = suppliedRates;
  // #4273 — no snapshot of the country switches = nothing can be known to be
  // textable: fail closed exactly like a missing price table.
  if (isLive === undefined) {
    throw new Error("cost_unavailable:sms_rate_book_missing");
  }
  const live = isLive;
  const unpriced: SmsCostInput<T>[] = [];
  const fractions = inputs.flatMap((input) => {
    if (!Number.isSafeInteger(input.segments) || input.segments < 1) {
      throw new Error("cost_unavailable:sms_segments_invalid");
    }
    const rate = smsRateForPhone(input.normalizedPhone, rates, live);
    if (rate === null) {
      unpriced.push(input);
      return [];
    }
    return [{
      input,
      rate,
      numerator: BigInt(input.segments) * BigInt(rate.minorNumerator),
      denominator: BigInt(rate.minorDenominator),
    }];
  });
  unpriced.sort((a, b) => a.key.localeCompare(b.key));
  if (fractions.length === 0) {
    return {
      allocations: [],
      unpriced,
      subtotals: [],
      estimatedCostMinor: 0,
      currency: null,
    };
  }
  const currencies = [...new Set(fractions.map((entry) => entry.rate.currency))]
    .sort();
  const allocations: SmsCostAllocation<T>[] = [];
  const subtotals: SmsCostSubtotal[] = [];
  for (const currency of currencies) {
    const group = fractions.filter((entry) => entry.rate.currency === currency);
    let exactNumerator = 0n, exactDenominator = 1n, floorTotal = 0n;
    for (const entry of group) {
      floorTotal += entry.numerator / entry.denominator;
      exactNumerator = exactNumerator * entry.denominator +
        entry.numerator * exactDenominator;
      exactDenominator *= entry.denominator;
    }
    const aggregate = (exactNumerator + exactDenominator - 1n) /
      exactDenominator;
    const groupAllocations = group.map((entry) => ({
      ...entry.input,
      rate: entry.rate,
      allocatedCostMinor: Number(entry.numerator / entry.denominator),
    }));
    let remainder = Number(aggregate - floorTotal);
    group.map((entry, index) => ({
      entry,
      allocation: groupAllocations[index],
    }))
      .sort((left, right) => {
        const l = left.entry.numerator % left.entry.denominator,
          r = right.entry.numerator % right.entry.denominator;
        const comparison = l * right.entry.denominator -
          r * left.entry.denominator;
        return comparison === 0n
          ? left.entry.input.key.localeCompare(right.entry.input.key)
          : comparison > 0n
          ? -1
          : 1;
      }).forEach(({ allocation }) => {
        if (remainder > 0) {
          allocation.allocatedCostMinor += 1;
          remainder -= 1;
        }
      });
    allocations.push(...groupAllocations);
    subtotals.push({ currency, estimatedCostMinor: Number(aggregate) });
  }
  allocations.sort((a, b) => a.key.localeCompare(b.key));
  return {
    allocations,
    unpriced,
    subtotals,
    estimatedCostMinor: subtotals.length === 1
      ? subtotals[0].estimatedCostMinor
      : null,
    currency: subtotals.length === 1 ? subtotals[0].currency : null,
  };
}
