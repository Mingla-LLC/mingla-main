/**
 * Currency formatters — single source of truth for money rendering across
 * mingla-business. ALL currency display passes through this util per
 * Constitution #10 (currency-aware UI).
 *
 * Lifted from inline copies in J-A7 BrandProfileView + J-A11
 * BrandPaymentsView during J-A12 Cycle-2 polish (D-INV-A10-2 watch-point
 * THRESHOLD HIT 2026-04-30 at 2 inline copies).
 *
 * DO NOT add ad-hoc `Intl.NumberFormat` calls for currency outside this
 * file. If a future cycle needs a different currency (USD, EUR, etc.),
 * extend this util with a parameterised function — do NOT inline a new
 * formatter in a component.
 */

// #3341 — the shared glyph rule: naira reads "₦25,000", never "NGN 25,000",
// whatever the engine (Hermes on iOS, some browsers) does with its locale data.
import { withCurrencyGlyph } from "@mingla/offering-rendering/currencyGlyph";

/**
 * Format a numeric GBP value as a locale-aware currency string.
 * Always uses `en-GB` locale + GBP currency + max 2 fraction digits.
 *
 * Use for transaction line items, fee breakdowns, payout/refund rows,
 * and active balances — anywhere pence-level accuracy matters.
 *
 * @example formatGbp(156.20)  → "£156.20"
 * @example formatGbp(0)       → "£0.00"
 * @example formatGbp(8420)    → "£8,420.00"
 */
export const formatGbp = (value: number): string =>
  new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
    maximumFractionDigits: 2,
  }).format(value);

/**
 * Format a numeric GBP headline value: whole pounds once the amount is £100
 * or more (or already whole), exact pence below that (#4557).
 *
 * Use for KPI tiles and headline scan numbers. Never for a single price:
 * a price is always exact (use `formatPrice`).
 *
 * @example formatGbpRound(24180)    → "£24,180"
 * @example formatGbpRound(156.20)   → "£156"
 * @example formatGbpRound(12.40)    → "£12.40"
 * @example formatGbpRound(0.5)      → "£0.50"
 * @example formatGbpRound(0)        → "£0"
 */
export const formatGbpRound = (value: number): string => {
  const digits = headlineFractionDigits(value, "GBP");
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
};

/**
 * #4557 — the headline rounding rule shared by `formatGbpRound` and
 * `formatCurrencyRound`. Totals keep their cents below 100 major units and
 * drop them from 100 up, or when the amount is already whole, so a $0.50 sale
 * never reads "$1" while "$24,180" stays glanceable. Zero-decimal currencies
 * (JPY, KRW, …) never show fraction digits.
 */
const headlineFractionDigits = (major: number, code: string): number =>
  Math.abs(major) >= 100 ? 0 : exactFractionDigits(major, code);

/**
 * #4557 — minor digits only when the amount has them: 0 for whole amounts and
 * zero-decimal currencies, otherwise 2 (so "$0.50", never "$0.5").
 */
const exactFractionDigits = (major: number, code: string): number => {
  if (ZERO_DECIMAL_CURRENCIES.has(code) || !Number.isFinite(major)) return 0;
  return Math.round(Math.abs(major) * 100) % 100 === 0 ? 0 : 2;
};

export interface Money {
  amount: number;
  currency: string;
}

/**
 * Format a numeric count with thousands separators using en-GB locale.
 *
 * @example formatCount(1860) → "1,860"
 * @example formatCount(284)  → "284"
 */
export const formatCount = (value: number): string =>
  value.toLocaleString("en-GB");

/**
 * Format a numeric value in any ISO 4217 currency. Multi-currency aware
 * per Constitution #10 — used by V3 multi-country balance UIs that operate
 * in 12+ currencies (USD, GBP, EUR, CHF, CAD, BGN, CZK, DKK, HUF, ISK,
 * NOK, PLN, RON, SEK).
 *
 * Locale picks a sensible default for each currency (en-GB for GBP, en-US
 * for USD, etc.) so glyph + separator conventions match user expectations
 * without requiring the caller to pass a locale.
 *
 * Pass `minor=true` if `value` is already in minor units (pence/cents/öre);
 * the function divides by the currency's minor-unit factor before formatting.
 *
 * An empty / blank / undefined / invalid currency code can NEVER reach
 * `Intl.NumberFormat` (which throws `RangeError: Currency is invalid` on an
 * empty code). The code is routed through `normalizeCurrency`, which falls
 * back to the default ("GBP") for empty/blank input — so no caller can crash
 * currency formatting (ORCH-1152; Constitution #3 no silent failure, but also
 * no crash). Valid codes format IDENTICALLY to before.
 *
 * @example formatCurrency(156.20, "GBP")      → "£156.20"
 * @example formatCurrency(15620, "GBP", true) → "£156.20"
 * @example formatCurrency(99, "USD")          → "$99.00"
 * @example formatCurrency(8420, "EUR")        → "€8,420.00"
 * @example formatCurrency(0, "")              → "£0.00" (safe fallback, no throw)
 */
export const formatCurrency = (
  value: number,
  currency: string,
  minor = false,
): string => {
  const code = normalizeCurrency(currency);
  const locale = LOCALE_BY_CURRENCY[code] ?? "en-GB";
  const major = minor ? value / minorUnitFactor(code) : value;
  return withCurrencyGlyph(
    new Intl.NumberFormat(locale, {
      style: "currency",
      currency: code,
      maximumFractionDigits: 2,
    }).format(major),
    code,
  );
};

/**
 * Headline variant of formatCurrency, for totals (revenue, spend, budgets).
 *
 * #4557 rounding rule: decimals are dropped only when the amount is whole or
 * is 100 or more in major units; below 100 a non-whole total keeps the
 * currency's normal minor digits, so a $0.50 total reads "$0.50", never "$1".
 * Zero-decimal currencies (JPY) never show decimals. A single price is never
 * a headline: format prices with `formatPrice`, which is always exact.
 *
 * Same empty/blank/invalid-code hardening as `formatCurrency` (ORCH-1152):
 * the code is routed through `normalizeCurrency` so it can never throw.
 *
 * @example formatCurrencyRound(24180, "GBP")  → "£24,180"
 * @example formatCurrencyRound(2418000, "GBP", true) → "£24,180"
 * @example formatCurrencyRound(156.2, "USD")  → "$156"
 * @example formatCurrencyRound(12, "USD")     → "$12"
 * @example formatCurrencyRound(12.4, "USD")   → "$12.40"
 * @example formatCurrencyRound(0.5, "USD")    → "$0.50"
 * @example formatCurrencyRound(0, "")          → "£0" (safe fallback, no throw)
 */
export const formatCurrencyRound = (
  value: number,
  currency: string,
  minor = false,
): string => {
  const code = normalizeCurrency(currency);
  const locale = LOCALE_BY_CURRENCY[code] ?? "en-GB";
  const major = minor ? value / minorUnitFactor(code) : value;
  const digits = headlineFractionDigits(major, code);
  return withCurrencyGlyph(
    new Intl.NumberFormat(locale, {
      style: "currency",
      currency: code,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(major),
    code,
  );
};

/**
 * A single price, shown exactly as entered (#4557): "$35", "₦25,000",
 * "$0.50", "$12.40". Minor digits appear only when the amount is not whole,
 * and then in full. Never rounds a price to a whole unit, at any size.
 *
 * Same empty/blank/invalid-code hardening as `formatCurrency` (ORCH-1152).
 *
 * @example formatPrice(35, "USD")     → "$35"
 * @example formatPrice(0.5, "USD")    → "$0.50"
 * @example formatPrice(12.4, "USD")   → "$12.40"
 * @example formatPrice(156.2, "USD")  → "$156.20"
 * @example formatPrice(25000, "NGN")  → "₦25,000"
 */
export const formatPrice = (
  value: number,
  currency: string,
  minor = false,
): string => {
  const code = normalizeCurrency(currency);
  const locale = LOCALE_BY_CURRENCY[code] ?? "en-GB";
  const major = minor ? value / minorUnitFactor(code) : value;
  const digits = exactFractionDigits(major, code);
  return withCurrencyGlyph(
    new Intl.NumberFormat(locale, {
      style: "currency",
      currency: code,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(major),
    code,
  );
};

export const formatMoney = (
  money: Money,
  options: { rounded?: boolean; minor?: boolean } = {},
): string =>
  options.rounded === true
    ? formatCurrencyRound(money.amount, money.currency, options.minor)
    : formatCurrency(money.amount, money.currency, options.minor);

export const normalizeCurrency = (currency?: string | null): string => {
  const code = currency?.trim().toUpperCase();
  return code !== undefined && code.length > 0 ? code : "GBP";
};

/**
 * Null-safe currency coercion — the sibling of `normalizeCurrency` for the
 * WRITE path and DISPLAY-DECISION path (issue #962).
 *
 * Returns the trimmed, upper-cased ISO 4217 code, or `null` when the input is
 * unset / blank. A pre-bank brand genuinely has NO currency
 * (`brands.default_currency = NULL`, migration 0769 "NULL means not set; do not
 * imply GBP"), so persistence must record null and display surfaces must hide
 * the price ("—") rather than fabricate a code.
 *
 * IMPORTANT — `normalizeCurrency` is the Intl crash-guard ONLY (it returns GBP
 * to avoid `RangeError: Currency is invalid` on an empty code inside
 * `formatCurrency`/`formatCurrencyRound`, ORCH-1152); NEVER use it for
 * persistence or display-gating — use `currencyCodeOrNull` and hide the price
 * when it returns null. Mirrors the already-de-GBP'd `effectiveDraftCurrency`
 * in `moneySummary.ts`.
 *
 * @example currencyCodeOrNull("usd")   → "USD"
 * @example currencyCodeOrNull("  ")     → null
 * @example currencyCodeOrNull(null)     → null
 * @example currencyCodeOrNull(undefined)→ null
 */
export const currencyCodeOrNull = (
  currency?: string | null,
): string | null => {
  const code = currency?.trim().toUpperCase();
  return code !== undefined && code.length > 0 ? code : null;
};

export const majorFromMinor = (value: number, currency: string): number =>
  value / minorUnitFactor(normalizeCurrency(currency));

/**
 * Inverse of `majorFromMinor` — convert a major-unit amount (e.g. 25 dollars)
 * to integer minor units (e.g. 2500 cents), currency-aware (zero-decimal
 * currencies like JPY/KRW round to whole units). Always returns an integer.
 * Negative / non-finite inputs clamp to 0.
 */
export const minorFromMajor = (value: number, currency: string): number => {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * minorUnitFactor(normalizeCurrency(currency)));
};

/** The locale formatCurrency pairs with a currency (issue #4522 balance money). */
export const localeForCurrency = (currency: string): string =>
  LOCALE_BY_CURRENCY[normalizeCurrency(currency)] ?? "en-GB";

/**
 * Sensible-default locale per currency. Avoids requiring callers to know
 * which locale to pair. Defaults to en-GB for unknown codes.
 */
const LOCALE_BY_CURRENCY: Record<string, string> = {
  GBP: "en-GB",
  USD: "en-US",
  CAD: "en-CA",
  // #1180 — without an en-NG mapping, NGN amounts rendered "NGN 1,234.00"
  // instead of "₦1,234.00" (the fallback en-GB locale has no ₦ glyph for the
  // Nigerian payout ledger rows). en-NG gives NG organisers the correct symbol.
  NGN: "en-NG",
  EUR: "en-IE",
  CHF: "de-CH",
  BGN: "bg-BG",
  CZK: "cs-CZ",
  DKK: "da-DK",
  HUF: "hu-HU",
  ISK: "is-IS",
  NOK: "nb-NO",
  PLN: "pl-PL",
  RON: "ro-RO",
  SEK: "sv-SE",
};

/**
 * Minor-unit factor per ISO 4217. Most currencies use 100 (2 decimals);
 * notable exceptions include ISK and HUF (no minor unit in practice — Stripe
 * still uses 100 for HUF, but ISK is 1).
 *
 * Per Stripe docs:
 *   https://docs.stripe.com/currencies#zero-decimal
 */
function minorUnitFactor(currency: string): number {
  return ZERO_DECIMAL_CURRENCIES.has(currency) ? 1 : 100;
}

const ZERO_DECIMAL_CURRENCIES = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "JPY",
  "KMF",
  "KRW",
  "MGA",
  "PYG",
  "RWF",
  "UGX",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
]);
