/**
 * Issue #3645 (bundle C) — a paid ticket basket whose charge, after its
 * discounts, is above zero but below the payment provider's minimum charge.
 *
 * Before this, the amount reached Paystack or Stripe and failed there, and the
 * buyer read a generic "couldn't start checkout". Every other paid flow already
 * refused it first (chip-ins, venue orders, bill-to-phone, reservations:
 * `_shared/money/providerMinimums.ts`); tickets were the one gap, because the
 * publish-time price rule (#3355) never sees a discount.
 *
 * The amount compared is the one the arm charges, computed the same way in the
 * quote and the create path so they cannot disagree:
 *   - Paystack: the all-in subtotal plus the configured VAT (exact; Paystack
 *     is initialized with this amount);
 *   - Stripe: the all-in subtotal BEFORE tax. Web Checkout bills it and adds
 *     automatic tax on top; native adds the Stripe Tax calculation on top.
 *     Tax never lowers the charge, so a pre-tax amount at or above the floor
 *     always clears it. The other direction is deliberately conservative:
 *     where tax is added on top (US), a basket just under the floor before
 *     tax is refused even if tax would lift it over. That needs a Stripe Tax
 *     call the quote does not always make, and it is a few cents wide.
 * An installment plan compares what is charged today.
 *
 * Pure: no client, no fetch.
 */
import {
  computeBuyerSubtotal,
  computeConfigVat,
  type ComputeAllInInput,
  type PricingSwitches,
} from "../_shared/allInPricingEngine.ts";
import { chargeBelowProviderMinimum } from "../_shared/money/providerMinimums.ts";

export const CHECKOUT_BELOW_PROVIDER_MINIMUM =
  "checkout_below_provider_minimum" as const;

export interface TicketProviderMinimum {
  minCents: number;
  currency: string;
}

/** What the provider floor is compared with, from the charge's own inputs. */
export function ticketFloorChargeCents(input: {
  provider: "paystack" | "stripe";
  buyerSubtotalCents: number;
  vatRateBps: number | null;
  passTax: boolean;
}): number {
  if (input.provider !== "paystack") return input.buyerSubtotalCents;
  return computeConfigVat(
    input.buyerSubtotalCents,
    input.vatRateBps ?? 0,
    input.passTax,
  ).buyerTotalCents;
}

/**
 * The provider floor when `0 < chargeCents < floor` in `chargeCurrency`; null
 * when the charge is free, at or above the floor, or the currency has no known
 * floor (left open rather than guessed).
 */
export function ticketProviderMinimum(
  chargeCents: number,
  chargeCurrency: string,
): TicketProviderMinimum | null {
  const minCents = chargeBelowProviderMinimum(chargeCents, chargeCurrency);
  if (minCents === null) return null;
  return { minCents, currency: chargeCurrency.trim().toUpperCase() };
}

/** The pricing row fields the create-path check reads (resolve_event_pricing_inputs). */
export interface TicketFloorPricingRow {
  pass_tax: boolean;
  pass_mingla_fee: boolean;
  pass_service_fee: boolean;
  pricing_currency: string | null;
  effective_take_rate_bps: number;
  take_rate_source: "brand_override" | "platform_default";
  vat_rate_bps?: number | null;
}

/**
 * The create-path check, run once before the capped-discount hold extend, the
 * provider-attempt claim and any provider call. `baseCents` is the session's
 * due-today base (after discounts and the plan bind); the fee switches and
 * take rate are the same pricing row both arms charge with.
 */
export function ticketCreateProviderMinimum(input: {
  provider: "paystack" | "stripe";
  baseCents: number;
  pricing: TicketFloorPricingRow;
  /** Paystack charges in its routed currency (NGN); Stripe in pricing_currency. */
  chargeCurrency: string;
  serviceFeeBps: number;
}): TicketProviderMinimum | null {
  if (!Number.isFinite(input.baseCents) || input.baseCents <= 0) return null;
  const switches: PricingSwitches = {
    pass_tax: input.pricing.pass_tax,
    pass_mingla_fee: input.pricing.pass_mingla_fee,
    pass_service_fee: input.pricing.pass_service_fee,
  };
  const engineInput: ComputeAllInInput = {
    baseCents: input.baseCents,
    switches,
    // computeBuyerSubtotal reads neither region nor currency.
    region: input.provider === "paystack" ? "NG" : "GB",
    currency: input.chargeCurrency.trim().toUpperCase(),
    effectiveTakeRateBps: input.pricing.effective_take_rate_bps,
    takeRateSource: input.pricing.take_rate_source,
    serviceFeeBps: input.serviceFeeBps,
  };
  const { buyerSubtotalCents } = computeBuyerSubtotal(engineInput);
  return ticketProviderMinimum(
    ticketFloorChargeCents({
      provider: input.provider,
      buyerSubtotalCents,
      vatRateBps: input.pricing.vat_rate_bps ?? null,
      passTax: input.pricing.pass_tax,
    }),
    input.chargeCurrency,
  );
}

/** The minimal client surface `sessionHasNoProviderLink` reads with. */
export interface FloorSessionReadClient {
  // deno-lint-ignore no-explicit-any
  from(table: string): any;
}

/**
 * True only when the session row was read and has no provider attempt, no
 * payment reference (card intent or Paystack reference, hosted checkout) and
 * no order. Any read failure answers false, so the floor never refuses a
 * session whose payment state it could not see.
 */
export async function sessionHasNoProviderLink(
  client: FloorSessionReadClient,
  checkoutSessionId: string,
): Promise<boolean> {
  try {
    const { data, error } = await client
      .from("ticket_checkout_sessions")
      .select(
        "order_id, provider_attempt_id, stripe_payment_intent_id, stripe_checkout_session_id",
      )
      .eq("id", checkoutSessionId)
      .maybeSingle();
    if (error || data === null || typeof data !== "object") return false;
    const row = data as Record<string, unknown>;
    return row.order_id == null && row.provider_attempt_id == null &&
      row.stripe_payment_intent_id == null &&
      row.stripe_checkout_session_id == null;
  } catch {
    return false;
  }
}

/**
 * The refusal leaves the session released and no provider object, so this
 * structured warning is the trace ops reads. No buyer email, phone or name.
 */
export function logTicketFloorRefusal(input: {
  eventId: string;
  provider: "paystack" | "stripe";
  baseCents: number;
  minimum: TicketProviderMinimum;
  hasDiscount: boolean;
}): void {
  console.warn("[ticket-checkout-create] checkout_below_provider_minimum", {
    eventId: input.eventId,
    provider: input.provider,
    currency: input.minimum.currency,
    baseCents: input.baseCents,
    minCents: input.minimum.minCents,
    hasDiscount: input.hasDiscount,
  });
}
