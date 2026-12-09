// Issue #4271 — server-side door sale pricing and permission, shared by
// door-pay-code, door-tap-intent and terminal-connection-token.

import { resolveProviderRouting } from "./paymentProvider.ts";
import { payoutHoldStampFromRead } from "./payoutHoldStamp.ts";
import {
  computeDoorMoney,
  doorErrorFromDb,
  doorTaxAddedAtCheckout,
  type DoorPricingRow,
  parseDoorLines,
} from "./doorPay.ts";

// deno-lint-ignore no-explicit-any
type Client = any;

export interface PricedLine {
  ticketTypeId: string;
  name: string;
  quantity: number;
  /** Net per ticket after the online engine's discounts (#4830 pass 1c). */
  unitCents: number;
  listUnitCents?: number;
  lineNetCents?: number;
  discountCents?: number;
  discounts?: unknown[];
  /** #4830: the server's free tickets for this line (display only, £0). */
  freeQuantity?: number;
  offerDiscountId?: string;
  free?: Record<string, unknown>;
}

/**
 * #4830 pass 1c — check and hold a Tap to Pay intent's free tickets under the
 * offer lock, after the intent row is written and before any PaymentIntent
 * exists. Under "block" with no room the intent is closed and the sale is
 * refused with offer_free_no_room, so no card is charged for it.
 */
export async function holdDoorTapFree(
  supabase: Client,
  intentId: string,
): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const { error } = await supabase.rpc("issue_4830_door_tap_hold", {
    p_intent_id: intentId,
  });
  if (!error) return { ok: true };
  const mapped = doorErrorFromDb(error.message);
  const { error: closeError } = await supabase.from("door_tap_intents")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("id", intentId)
    .is("stripe_payment_intent_id", null);
  if (closeError) {
    console.error("[door-pay] tap hold close failed", closeError.message);
  }
  if (mapped.error === "server_error") {
    console.error("[door-pay] tap hold failed", error.message);
  }
  return { ok: false, error: mapped.error, status: mapped.status };
}

export async function canTakeDoorPayment(
  supabase: Client,
  eventId: string,
  actorId: string,
): Promise<boolean> {
  const { data, error } = await supabase.rpc(
    "issue_4271_can_take_door_payment",
    { p_event_id: eventId, p_actor_id: actorId },
  );
  if (error) throw new Error(`door_permission_lookup_failed:${error.message}`);
  return data === true;
}

/**
 * Brand readiness and the pricing switches, shared with door-tap-intent's
 * shape. Returns null when the brand cannot take card money yet.
 */
/** The root Terminal host has a brand and no event: same rule, brand-wide. */
export async function canTakeBrandDoorPayment(
  supabase: Client,
  brandId: string,
  actorId: string,
): Promise<boolean> {
  const { data, error } = await supabase.rpc(
    "issue_4271_can_take_brand_door_payment",
    { p_brand_id: brandId, p_actor_id: actorId },
  );
  if (error) throw new Error(`door_permission_lookup_failed:${error.message}`);
  return data === true;
}

/**
 * #4271 release gate, server half: is Tap to Pay on for this brand on this
 * platform? A missing or unknown platform, or an unanswered question, is no.
 * Money already taken is never gated: `complete` and `cancel` do not call this.
 */
export async function tapToPayReleased(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  brandId: string,
  platform: unknown,
): Promise<boolean> {
  if (platform !== "ios" && platform !== "android") return false;
  const { data, error } = await supabase.rpc("biz_tap_to_pay_release", {
    p_brand_id: brandId,
  });
  if (error) {
    console.error("[door-pay] tap release lookup failed", error.message);
    return false;
  }
  return data?.[platform === "ios" ? "iphone" : "android"] === true;
}

export async function loadDoorPricing(
  supabase: Client,
  eventId: string,
): Promise<
  | {
    pricing: DoorPricingRow;
    provider: "stripe" | "paystack";
    stripeAccountId: string | null;
    paymentCountry: string;
    venueTaxAddress: Record<string, unknown> | null;
  }
  | null
> {
  const { data: rows, error } = await supabase.rpc(
    "resolve_event_pricing_inputs",
    { p_event_id: eventId },
  );
  if (error || !Array.isArray(rows) || rows.length === 0) return null;
  const row = rows[0] as DoorPricingRow & {
    stripe_account_id: string | null;
    payment_provider: string | null;
    payment_country: string | null;
    paystack_subaccount_code: string | null;
  };
  const routing = resolveProviderRouting(row);
  const brandRead = await supabase
    .from("events")
    .select("brands!inner(stripe_charges_enabled,payout_hold_cutover_at)")
    .eq("id", eventId)
    .maybeSingle();
  // Issue #3645: an unreadable brand row is "not ready", never "unstamped".
  const cutoverStamp = payoutHoldStampFromRead(brandRead, "door-pay");
  if (!cutoverStamp.ok) return null;
  const rel = (brandRead.data as { brands?: unknown } | null)?.brands;
  const brand = (Array.isArray(rel) ? rel[0] : rel) as
    | { stripe_charges_enabled?: boolean }
    | undefined;
  if (routing.provider === "paystack") {
    if (!cutoverStamp.isCutover && !row.paystack_subaccount_code) return null;
  } else if (!row.stripe_account_id || brand?.stripe_charges_enabled !== true) {
    return null;
  }
  return {
    pricing: row,
    provider: routing.provider,
    stripeAccountId: routing.provider === "stripe" ? row.stripe_account_id : null,
    paymentCountry: routing.country,
    venueTaxAddress: (row as { venue_tax_address?: Record<string, unknown> | null })
      .venue_tax_address ?? null,
  };
}

/** issue_4271_door_quote_lines + the online-checkout money engine. */
export async function quoteDoorSale(
  supabase: Client,
  input: { eventId: string; eventDateId: string | null; lines: unknown },
): Promise<
  | {
    ok: true;
    brandId: string;
    listSubtotalCents: number;
    discountCents: number;
    lines: PricedLine[];
    money: ReturnType<typeof computeDoorMoney>;
    provider: "stripe" | "paystack";
    stripeAccountId: string | null;
    paymentCountry: string;
  }
  | { ok: false; error: string; status: number }
> {
  const lines = parseDoorLines(input.lines);
  if (lines === null) return { ok: false, error: "invalid_lines", status: 400 };
  const { data: quote, error: quoteError } = await supabase.rpc(
    "issue_4271_door_quote_lines",
    {
      p_event_id: input.eventId,
      p_event_date_id: input.eventDateId,
      p_lines: lines,
    },
  );
  if (quoteError || quote === null || typeof quote !== "object") {
    const mapped = doorErrorFromDb(quoteError?.message);
    return {
      ok: false,
      error: mapped.error === "server_error" ? "invalid_lines" : mapped.error,
      status: 400,
    };
  }
  // #4830 pass 1c: subtotalCents is the net after the online engine's
  // discounts (sale price, automatic, the offer's combine switches), so every
  // fee below is computed on what the guest actually pays for tickets.
  const priced = quote as {
    brandId: string;
    listSubtotalCents?: number;
    discountCents?: number;
    subtotalCents: number;
    lines: PricedLine[];
  };
  const loaded = await loadDoorPricing(supabase, input.eventId);
  if (loaded === null) {
    return { ok: false, error: "stripe_account_not_ready", status: 400 };
  }
  // #4389 I-4389-NO-ZERO-VAT-FALLBACK: no VAT country, no door sale.
  if (loaded.provider === "paystack" && loaded.pricing.vat_country_missing === true) {
    return { ok: false, error: "brand_setup_incomplete", status: 409 };
  }
  // Never take money with the wrong total.
  if (doorTaxAddedAtCheckout(loaded.pricing, loaded.provider)) {
    return { ok: false, error: "door_tax_added_at_checkout", status: 400 };
  }
  const money = computeDoorMoney(
    loaded.pricing,
    loaded.provider,
    Number(priced.subtotalCents),
  );
  if (money.totalCents <= 0) {
    return { ok: false, error: "invalid_lines", status: 400 };
  }
  return {
    ok: true,
    brandId: priced.brandId,
    listSubtotalCents: Number(priced.listSubtotalCents ?? priced.subtotalCents),
    discountCents: Number(priced.discountCents ?? 0),
    lines: priced.lines,
    money,
    provider: loaded.provider,
    stripeAccountId: loaded.stripeAccountId,
    paymentCountry: loaded.paymentCountry,
  };
}

