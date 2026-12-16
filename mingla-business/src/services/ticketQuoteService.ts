import type { TicketQuote } from "@mingla/offering-rendering/discountQuote";
import {
  decodeInstallmentChargeSchedule,
  installmentPlanBuyerTotal,
} from "@mingla/offering-rendering/discountQuote";
import { withDecodedFree } from "@mingla/offering-rendering/ticketOffer";
import { decodeProviderMinimum } from "@mingla/offering-rendering/ticketProviderMinimumDecode";

import type {
  BuyerDetails,
  CartLine,
} from "../components/checkout/CartContext";
import {
  QUOTE_TIMED_OUT,
  invokeTicketCheckoutRequest,
} from "./ticketCheckoutService";

type TicketQuoteLineInput = Omit<CartLine, "paymentPlanChoice"> & {
  paymentPlanChoice?: CartLine["paymentPlanChoice"];
};

export interface TicketQuoteInput {
  eventId: string;
  buyer: BuyerDetails;
  lines: TicketQuoteLineInput[];
  ticketLinkToken?: string;
  surface: "web" | "mobile-web" | "native";
  paymentPlanChoice?: "full" | "installments";
  eventDateId?: string;
  eventDateIds?: readonly string[];
  bookedStartAt?: string;
  bookedEndAt?: string;
  partySize?: number;
  discountCode?: string | null;
  queued?: boolean;
}

/**
 * issue #4934 — the client deadline for ONE price check. Production edge logs
 * put p99 at 6.7 s; past 10 s the buyer is better served by one quiet retry and
 * then a clear message than by a longer wait.
 */
export const QUOTE_TIMEOUT_MS = 10_000;
/** issue #4934 — quiet retries after a network failure or timeout. */
export const QUOTE_QUIET_RETRIES = 1;
/** issue #4934 — the pause before the quiet retry. */
export const QUOTE_RETRY_DELAY_MS = 1_000;

/**
 * issue #4934 — why a price check failed, in the terms the buyer's screen needs:
 *  - "timeout": the request ran past `QUOTE_TIMEOUT_MS`;
 *  - "network": no HTTP answer at all (transport failure), or a 5xx;
 *  - "rate_limited": 429, or the `rate_limited` token (too many code tries);
 *  - "extras": an extra was refused (issue #3281 owns that copy and link);
 *  - "refused": any other 4xx.
 * Only "timeout" and "network" are retried quietly.
 */
export type QuoteFailureKind =
  | "timeout"
  | "network"
  | "rate_limited"
  | "extras"
  | "refused";

const EXTRAS_TOKEN = /extras?_/;

export const classifyQuoteFailure = (error: unknown): QuoteFailureKind => {
  const failure = (typeof error === "object" && error !== null ? error : {}) as {
    name?: unknown;
    code?: unknown;
    status?: unknown;
    detail?: unknown;
  };
  const code = typeof failure.code === "string" ? failure.code : null;
  const detail = typeof failure.detail === "string" ? failure.detail : null;
  const status = typeof failure.status === "number" ? failure.status : null;
  if (
    code === QUOTE_TIMED_OUT ||
    failure.name === "TimeoutError" ||
    failure.name === "AbortError"
  ) {
    return "timeout";
  }
  if (status === 429 || code === "rate_limited") return "rate_limited";
  if (EXTRAS_TOKEN.test(code ?? "") || EXTRAS_TOKEN.test(detail ?? "")) {
    return "extras";
  }
  if (status === null || status >= 500) return "network";
  return "refused";
};

/** issue #4934 — the kinds a quiet retry can help. */
export const isQuietlyRetried = (kind: QuoteFailureKind): boolean =>
  kind === "network" || kind === "timeout";

/**
 * The buyer exactly as the quote request sends it. issue #4934: exported so the
 * query key is built from what is SENT, not from what is typed. A half-typed
 * email sends the same placeholder as an empty one, so it must not re-quote.
 */
export const quoteBuyer = (buyer: BuyerDetails): BuyerDetails => ({
  ...buyer,
  // Quote mode intentionally runs before the contact step. These non-deliverable
  // placeholders satisfy the edge's shared request-shape validation; once the
  // guest supplies contact details, that identity is included in the next quote
  // so per-buyer limits remain server-authoritative before create.
  name: buyer.name.trim().length >= 2 ? buyer.name : "Mingla guest",
  email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyer.email)
    ? buyer.email
    : "quote@usemingla.invalid",
  phone: /^\+[1-9]\d{7,14}$/.test(buyer.phone) ? buyer.phone : "+12025550123",
});

/**
 * #3872 — side-effect-free ticket quote. The edge owns all discount, plan,
 * fee and tax arithmetic; this client only shapes the request and renders the
 * returned minor-unit values. The module stays behind the checkout route's
 * deferred quote controller so it does not tax first boot.
 */
export const quoteTicketCheckout = async (
  input: TicketQuoteInput,
): Promise<TicketQuote> => {
  const buyer = quoteBuyer(input.buyer);
  const quote = await invokeTicketCheckoutRequest<TicketQuote>(
    {
      mode: "quote",
      eventId: input.eventId,
      buyer,
      lines: input.lines.map((line) => ({
        ticketTypeId: line.ticketTypeId,
        quantity: line.quantity,
        expectedUnitPriceCents: Math.round(line.unitPrice * 100),
        // issue #3281 — undefined drops out of the JSON for uniform carts.
        byDate: line.byDate,
        // issue #3281 — extras ride their ticket's line; absent keeps the body.
        addOns: line.addOns,
        // issue #4522 — one cart choice copied onto its add-on lines.
        addonPaymentMode: line.addonPaymentMode,
      })),
      surface: input.surface,
      ...(input.ticketLinkToken !== undefined && input.ticketLinkToken.length > 0
        ? { ticketLinkToken: input.ticketLinkToken }
        : {}),
      ...(input.paymentPlanChoice !== undefined
        ? { payment_plan_choice: input.paymentPlanChoice }
        : {}),
      ...(input.eventDateId !== undefined && input.eventDateId.length > 0
        ? { eventDateId: input.eventDateId }
        : {}),
      ...(input.eventDateIds !== undefined && input.eventDateIds.length > 0
        ? { eventDateIds: [...input.eventDateIds] }
        : {}),
      ...(input.bookedStartAt !== undefined && input.bookedStartAt.length > 0
        ? { bookedStartAt: input.bookedStartAt }
        : {}),
      ...(input.bookedEndAt !== undefined && input.bookedEndAt.length > 0
        ? { bookedEndAt: input.bookedEndAt }
        : {}),
      ...(typeof input.partySize === "number" && input.partySize >= 1
        ? { partySize: Math.floor(input.partySize) }
        : {}),
      ...(typeof input.discountCode === "string" && input.discountCode.length > 0
        ? { discountCode: input.discountCode }
        : {}),
      ...(input.queued === true ? { queueContract: "queue_v1" } : {}),
    },
    // issue #4934 — never wait on one price check for ever.
    { timeoutMs: QUOTE_TIMEOUT_MS },
  );
  const schedule = decodeInstallmentChargeSchedule(
    quote.installmentChargeSchedule,
  );
  const paymentPlanV2 =
    quote.paymentPlanV2 === undefined
      ? undefined
      : await import(
          "@mingla/offering-rendering/ticketQuotePlanV2Contract"
        ).then(({ decodeTicketQuotePlanV2 }) =>
          decodeTicketQuotePlanV2(quote.paymentPlanV2),
        );
  // issue #4522 S-1 — the wire carries JSON null when the cart has no add-on
  // choice; only a non-null value outside today | spread is refused.
  const rawAddonPaymentMode: unknown = quote.addonPaymentMode;
  const addonPaymentModeField =
    rawAddonPaymentMode === undefined
      ? ({ ok: true, mode: undefined } as const)
      : await import(
          "@mingla/offering-rendering/ticketQuotePlanV2Contract"
        ).then(({ readTicketQuoteAddOnPaymentModeField }) =>
          readTicketQuoteAddOnPaymentModeField(rawAddonPaymentMode),
        );
  if (!addonPaymentModeField.ok) {
    throw new Error("addon_payment_mode_invalid");
  }
  const addonPaymentMode = addonPaymentModeField.mode;
  // Issue #3645 (bundle C) — the server's own provider floor when this charge
  // is above zero but under it; a missing or malformed value is dropped, so a
  // stale or garbled field can never hold Pay off.
  const providerMinimum = decodeProviderMinimum(quote.providerMinimum);
  const planTotalBuyerCents = installmentPlanBuyerTotal(
    quote.buyerTotalCents,
    schedule,
  );
  // #4830: each line's `free` is read exactly as the server sent it; a
  // malformed one reads as no offer (never a guess).
  return {
    ...withDecodedFree(quote),
    ...(schedule === undefined
      ? { installmentChargeSchedule: undefined }
      : { installmentChargeSchedule: schedule }),
    ...(paymentPlanV2 === undefined
      ? { paymentPlanV2: undefined }
      : { paymentPlanV2 }),
    ...(addonPaymentMode === undefined
      ? { addonPaymentMode: undefined }
      : { addonPaymentMode }),
    providerMinimum,
    planTotalBuyerCents,
  };
};
