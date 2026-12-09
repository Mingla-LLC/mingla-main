/**
 * Issue #3872 — the client-safe shape returned by ticket-checkout-create in
 * mode quote and inside a checkout_review_required refusal.
 *
 * Types plus pure decoders. Clients render server values and never recompute
 * a discounted checkout total or a free-ticket count.
 */

import type { TicketQuotePlanV2 } from "./ticketQuotePlanV2Contract";
import type { CheckoutAddOnPaymentMode } from "./ticketCheckoutContract";

export type DiscountCodeReason =
  | "not_found"
  | "paused"
  | "not_started"
  | "ended"
  | "used_up"
  | "buyer_limit"
  | "queue"
  | "not_applicable"
  | "min_subtotal"
  | "incompatible_better_automatic"
  /** #4830: the ticket's Buy X, get Y offer doesn't combine with codes. */
  | "offer_exclusive";

export interface TicketQuoteDiscount {
  discountId: string;
  kind: "code" | "automatic" | "sale_price";
  name: string;
  code: string | null;
  amountMinor: number;
  units: number;
  /** #4624: the discount has a ticket cap, a total-uses or a per-buyer limit. */
  limited?: boolean;
}

/** #4830: why the server gave fewer free tickets than earned (or none). */
export type TicketQuoteFreeReason =
  | "none"
  | "not_enough_paid"
  | "buyer_cap"
  | "offer_cap"
  | "capacity"
  | "ended";

/**
 * #4830 Buy X, get Y free — the server's free tickets for one paid line
 * (issue_4830_free_units). Clients render these numbers, including the
 * "Add N more to get M free" hint, and never compute any of them
 * (I-FREE-UNITS-SERVER-OWNED).
 */
export interface TicketQuoteFree {
  quantity: number;
  earnedQty: number;
  offerName: string;
  buy: number;
  get: number;
  addForNext: number;
  nextFreeQty: number;
  blocked: boolean;
  reason: TicketQuoteFreeReason;
  outsideCapacity: boolean;
}

export interface TicketQuoteLine {
  ticketTypeId: string;
  ticketName: string;
  /** Paid tickets on this line (free ones are in `free.quantity`). */
  quantity: number;
  listUnitCents: number;
  netUnitCents: number;
  lineListCents: number;
  lineNetCents: number;
  discountCents: number;
  discounts: TicketQuoteDiscount[];
  /** #4830: present only when a live offer covers this ticket. */
  free?: TicketQuoteFree;
}

const FREE_REASONS: ReadonlySet<string> = new Set([
  "none",
  "not_enough_paid",
  "buyer_cap",
  "offer_cap",
  "capacity",
  "ended",
]);

const wholeAtLeastZero = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

/**
 * #4830: read a quote line's `free` object exactly as the server sent it.
 * Anything malformed reads as null (show no offer) rather than a guess.
 */
export function decodeTicketQuoteFree(raw: unknown): TicketQuoteFree | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (
    !wholeAtLeastZero(r.quantity) ||
    !wholeAtLeastZero(r.earnedQty) ||
    !wholeAtLeastZero(r.buy) ||
    !wholeAtLeastZero(r.get) ||
    !wholeAtLeastZero(r.addForNext) ||
    !wholeAtLeastZero(r.nextFreeQty) ||
    r.buy < 1 ||
    r.get < 1 ||
    typeof r.offerName !== "string" ||
    typeof r.blocked !== "boolean" ||
    typeof r.outsideCapacity !== "boolean" ||
    typeof r.reason !== "string" ||
    !FREE_REASONS.has(r.reason) ||
    r.quantity > r.earnedQty
  ) {
    return null;
  }
  return {
    quantity: r.quantity,
    earnedQty: r.earnedQty,
    offerName: r.offerName,
    buy: r.buy,
    get: r.get,
    addForNext: r.addForNext,
    nextFreeQty: r.nextFreeQty,
    blocked: r.blocked,
    reason: r.reason as TicketQuoteFreeReason,
    outsideCapacity: r.outsideCapacity,
  };
}

export interface TicketQuoteCodeOutcome {
  status: "none" | "applied" | "rejected";
  reason: DiscountCodeReason | null;
  required: number | null;
  with: string | null;
  replaced: string[];
}

export interface TicketQuoteNotice {
  type: "sale_limited";
  discountId: string;
  lineRef: string;
  /** #4624: tickets left on the cap (one unit per ticket issued, the line qty). */
  remaining: number;
  /**
   * #4624: "code" when a ticket-capped discount code (ends_after_count) has
   * fewer tickets left than the line holds (the line keeps full price);
   * absent on automatic and sale notices. Mirrors issue_3872_discount_apply.
   */
  discountKind?: "code";
}

export interface InstallmentChargeSchedule {
  currency: string;
  payments: Array<{
    ordinal: number;
    dueAt: string;
    buyerTotalCents: number;
    feesCents: number;
    taxCents: number;
  }>;
}

export function decodeInstallmentChargeSchedule(
  value: unknown,
): InstallmentChargeSchedule | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const row = value as Record<string, unknown>;
  if (
    typeof row.currency !== "string" ||
    !/^[A-Za-z]{3}$/.test(row.currency) ||
    !Array.isArray(row.payments) ||
    row.payments.length === 0
  ) return undefined;
  const payments: InstallmentChargeSchedule["payments"] = [];
  const ordinals = new Set<number>();
  for (const item of row.payments) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return undefined;
    }
    const payment = item as Record<string, unknown>;
    if (
      !Number.isInteger(payment.ordinal) || Number(payment.ordinal) < 1 ||
      ordinals.has(Number(payment.ordinal)) ||
      typeof payment.dueAt !== "string" ||
      !Number.isInteger(payment.buyerTotalCents) ||
      !Number.isInteger(payment.feesCents) ||
      !Number.isInteger(payment.taxCents) ||
      Number(payment.buyerTotalCents) < 0 ||
      Number(payment.feesCents) < 0 || Number(payment.taxCents) < 0 ||
      !Number.isFinite(Date.parse(payment.dueAt))
    ) return undefined;
    ordinals.add(Number(payment.ordinal));
    payments.push({
      ordinal: Number(payment.ordinal),
      dueAt: payment.dueAt,
      buyerTotalCents: Number(payment.buyerTotalCents),
      feesCents: Number(payment.feesCents),
      taxCents: Number(payment.taxCents),
    });
  }
  payments.sort((a, b) => a.ordinal - b.ordinal);
  return { currency: row.currency.toUpperCase(), payments };
}

/** Sum only the server-locked charge envelope; this is display math, not repricing. */
export function installmentPlanBuyerTotal(
  depositBuyerTotalCents: unknown,
  schedule: InstallmentChargeSchedule | undefined,
): number | undefined {
  if (
    schedule === undefined || !Number.isInteger(depositBuyerTotalCents) ||
    Number(depositBuyerTotalCents) < 0
  ) return undefined;
  return Number(depositBuyerTotalCents) + schedule.payments.reduce(
    (sum, payment) => sum + payment.buyerTotalCents,
    0,
  );
}

export interface TicketQuote {
  kind: "quote";
  currency: string;
  lines: TicketQuoteLine[];
  listSubtotalCents: number;
  discountCents: number;
  netSubtotalCents: number;
  dueTodayNetCents: number;
  dueTodayListCents: number;
  installmentSchedule: unknown;
  discounts: TicketQuoteDiscount[];
  codeOutcome: TicketQuoteCodeOutcome;
  notices: TicketQuoteNotice[];
  quoteDigest: string;
  quoteListDigest: string;
  feesCents: number;
  taxCents: number | null;
  buyerTotalCents: number;
  calculationId: string | null;
  subtotalCents: number;
  totalCents: number;
  installmentChargeSchedule?: InstallmentChargeSchedule;
  planTotalBuyerCents?: number;
  /** issue #4522 — server availability + schedule for an authored v2 plan. */
  paymentPlanV2?: TicketQuotePlanV2;
  /** issue #4522 — server-accepted add-on choice for a v2 plan. */
  addonPaymentMode?: CheckoutAddOnPaymentMode;
  /** issue #3281 — the extras the server priced; absent before extras shipped. */
  extras?: TicketQuoteExtra[];
  extrasTotalCents?: number;
  /**
   * issue #3645 — set when the charge is above zero but below the payment
   * provider's minimum: the cart shows why and offers no Pay. Read it through
   * `decodeProviderMinimum` (ticketProviderMinimum.ts).
   */
  providerMinimum?: { minCents: number; currency: string };
}

/** issue #3281 — one priced extra on a quote, as issue_3281_price_extras returns it. */
export interface TicketQuoteExtra {
  addOnId: string;
  ticketTypeId: string;
  addOnName: string;
  ticketName: string;
  dayScope: string[] | null;
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
}

export type CheckoutReviewDetail =
  | "discount_changed"
  | "price_changed"
  | "lines"
  | "fingerprint"
  | "discount_code_invalid";

export interface TicketCheckoutReview {
  kind: "review_required";
  detail: CheckoutReviewDetail;
  quote: TicketQuote | null;
  previousTotalCents: number | null;
}

export interface DiscountReasonCopyInput {
  reason: DiscountCodeReason;
  code: string;
  date?: string | null;
  required?: string | null;
  withName?: string | null;
}
