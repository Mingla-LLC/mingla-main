// ===========================================================================
// Issue #1790 (SPEC #1788 P-22, P-23, P-29) — venue-order-create.
//
// The SINGLE guest order write path, on the `venue-reservation-create`
// anon-capable pattern: verify_jwt = false, auth OPTIONAL via
// userIdFromAuthHeader, so ONE function serves an authenticated app user AND an
// anonymous web guest.
//
// It NEVER hand-rolls fee/tax math — it imports the shared all-in engine
// through _shared/venueOrderPricing.ts (Constitution #2, the
// orch-1147-allin-single-owner gate family). A price sent by a client is
// IGNORED; if present it is a validation error, not a hint (P-20).
//
// DARK IN THIS PHASE: `venue_ordering_settings.ordering_enabled` defaults FALSE
// for every venue and no surface flips it until #1791's Orders queue exists, so
// gate 3 refuses every real request today. That is the whole rollback story.
//
// Deploy from MERGED origin/main only.
// ===========================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { wrapEdgeHandler } from "../_shared/structuredLog.ts";
import { stripeTicketCheckout } from "../_shared/stripe.ts";
import { resolvePublishableKey } from "../_shared/stripeMode.ts";
import { getPaymentMethodTypes } from "../_shared/stripePaymentMethods.ts";
import {
  classifyStripeCheckoutSessionCreateFailure,
  classifyStripePaymentIntentCreateFailure,
  jsonResponse,
  randomBuyerStatusToken,
  serviceClient,
  sha256Hex,
  ticketCorsHeaders,
  userIdFromAuthHeader,
} from "../_shared/ticketCheckout.ts";
import {
  paystackChannelsForCountry,
  resolveProviderRouting,
} from "../_shared/paymentProvider.ts";
import { paystackInitializeTransaction } from "../_shared/paystack.ts";
import {
  MINGLA_SERVICE_FEE_BPS,
  type PricingRegion,
  type PricingSwitches,
} from "../_shared/allInPricingEngine.ts";
import {
  callDiscountQuoteLines,
  callReleaseDiscountUses,
  callReserveDiscountUses,
  type DiscountQuote,
  normaliseDiscountCode,
} from "../_shared/discountEngine.ts";
import { withDiscounts } from "../_shared/orderMoneyTruth.ts";
import {
  applicationFeeWithReferralShare,
  type ReferrerResolution,
  resolveReferrerFromSupabase,
} from "../_shared/attribution.ts";
import {
  paystackRefusedEmail,
  venueOrderEmailUndeliverable,
} from "../_shared/venueOrderPricing.ts";
import {
  applyVenueDiscountQuote,
  computeVenueOrderMoney,
  priceCart,
  type RequestedLine,
  venueDiscountEngineLines,
  venueDiscountSnapshot,
  type VenueOrderErrorCode,
  venueOrderErrorCopy,
  venueOrderChargeCurrency,
  venueOrderErrorStatus,
  venueOrderProviderFloorRefusal,
  venueOrderRepricedVerdict,
  venueOrderIdempotencyKey,
} from "../_shared/venueOrderPricing.ts";
import { readBrandPayoutHoldStamp } from "../_shared/payoutHoldStamp.ts";
import {
  checkOrderRateLimit,
  findReplayableVenueOrder,
  guestOrderServed,
  insertVenueOrderRow,
  loadMenuSnapshot,
  loadVenueTimezone,
  markVenueOrderFailed,
  resolveOrderContext,
  routeGuestOrder,
  takeVenueOrderStock,
} from "../_shared/venueOrderCore.ts";
import { venueOrderPaystackReference } from "../_shared/venueOrderWebhook.ts";
// Issue #1791 — the T0 leg of the notification triple for the one order shape
// that never reaches a webhook: a zero-total (free) round.
import { fireVenueOrderPlacedForOrder } from "../_shared/venueOrderNotify.ts";
import { venueOrderSplitFields } from "./ngPaystackSplit.ts";
// Issue #3380 — the guest's phone is read WITH the country they chose.
import {
  LEGACY_NANP_REFUSAL,
  legacyNanpGuessAllowed,
  resolveBuyerPhone,
} from "../_shared/buyerPhone.ts";
import {
  resolveVenueOrderPaymentContinuation,
  stripeVenueOrderContinuationDependencies,
} from "../_shared/venueOrderPaymentContinuation.ts";

const ENABLED_PRICING_REGIONS = ["GB", "US", "EU", "CH"] as const;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function clientIp(req: Request): string | null {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || req.headers.get("cf-connecting-ip")?.trim() || null;
}

/**
 * Issue #3380 — the phone refusal keeps its machine code (every client already
 * maps `buyer_phone_required`) but says what is actually wrong with the number
 * the guest typed, instead of asking for a number they already gave.
 */
function failPhone(message: string): Response {
  return jsonResponse(
    { error: "buyer_phone_required", message },
    venueOrderErrorStatus("buyer_phone_required"),
  );
}

/** P-29 — the machine code AND the exact user-visible copy, together. */
function fail(
  code: VenueOrderErrorCode,
  vars: { venue?: string; item?: string; group?: string } = {},
): Response {
  return jsonResponse(
    { error: code, message: venueOrderErrorCopy(code, "guest", vars) },
    venueOrderErrorStatus(code),
  );
}
/**
 * Issue #5022: too few left when a free order took its stock. The same code an
 * item that came off the menu answers, so every installed client shows it.
 */
function failSoldOut(answer: { item: string; left: number }): Response {
  if (answer.left <= 0) return fail("item_not_orderable", { item: answer.item });
  return jsonResponse(
    {
      error: "item_not_orderable",
      message: `Only ${answer.left} ${answer.item} left.`,
      left: answer.left,
    },
    venueOrderErrorStatus("item_not_orderable"),
  );
}

serve(wrapEdgeHandler("venue-order-create", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: ticketCorsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed" }, 405);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail("invalid_json");
  }

  const spotCode = typeof body.spotCode === "string" && body.spotCode.trim()
    ? body.spotCode.trim()
    : null;
  const bodyVenueId =
    typeof body.venueId === "string" && UUID_RE.test(body.venueId)
      ? body.venueId
      : null;
  const bodySessionId =
    typeof body.sessionId === "string" && UUID_RE.test(body.sessionId)
      ? body.sessionId
      : null;
  const surface = body.surface === "web" || body.surface === "mobile-web"
    ? "web"
    : "native";
  const mode = body.mode === "preview" ? "preview" : "create";
  const buyer = (body.buyer ?? {}) as Record<string, unknown>;
  const buyerName = typeof buyer.name === "string" ? buyer.name.trim() : "";
  const buyerEmail = typeof buyer.email === "string"
    ? buyer.email.trim().toLowerCase()
    : "";
  // Issue #3380 — `phoneCountryIso` is the country the guest's picker showed.
  // An E.164 value (every client before this change) passes through unchanged.
  const buyerPhone = resolveBuyerPhone(buyer.phone, buyer.phoneCountryIso);
  const buyerPhoneE164 = buyerPhone.e164;
  const partySizeClaimed = Number.isInteger(body.partySizeClaimed)
    ? Number(body.partySizeClaimed)
    : null;
  const tipBps = Number.isInteger(body.tipBps) ? Number(body.tipBps) : null;
  const tipFlatCents = Number.isInteger(body.tipFlatCents)
    ? Number(body.tipFlatCents)
    : null;
  const clientIdempotencyKey =
    typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
      ? body.idempotencyKey.trim().slice(0, 200)
      : null;
  const entrySource = typeof body.src === "string" && body.src.trim()
    ? body.src.trim().slice(0, 40)
    : null;
  let discountCode: string | null = null;
  if (body.discountCode !== undefined && body.discountCode !== null) {
    if (
      typeof body.discountCode !== "string" || body.discountCode.length > 32
    ) {
      return jsonResponse(
        { error: "invalid_request", detail: "discount_code_invalid" },
        400,
      );
    }
    try {
      discountCode = normaliseDiscountCode(body.discountCode);
    } catch {
      return jsonResponse(
        { error: "invalid_request", detail: "discount_code_invalid" },
        400,
      );
    }
  }
  if (
    body.quoteDigest !== undefined &&
    (typeof body.quoteDigest !== "string" ||
      !/^[0-9a-f]{32}$/.test(body.quoteDigest))
  ) {
    return jsonResponse(
      { error: "invalid_request", detail: "quote_digest_invalid" },
      400,
    );
  }
  const quoteDigest = typeof body.quoteDigest === "string"
    ? body.quoteDigest
    : null;
  if (
    body.visitorKey !== undefined && body.visitorKey !== null &&
    (typeof body.visitorKey !== "string" ||
      !/^[0-9a-f]{64}$/i.test(body.visitorKey))
  ) {
    return jsonResponse(
      { error: "invalid_request", detail: "visitor_key_invalid" },
      400,
    );
  }
  const visitorKey = typeof body.visitorKey === "string"
    ? body.visitorKey.toLowerCase()
    : null;

  // ── P-20 — a price in the request body is a VALIDATION ERROR, not a hint. ──
  const rawLines = Array.isArray(body.lines) ? body.lines : [];
  const PRICE_KEYS = [
    "unitPriceCents",
    "priceCents",
    "lineTotalCents",
    "amountCents",
    "subtotalCents",
    "totalCents",
    "price",
    "amount",
    "discountCents",
    "discountAmount",
    "discountMinor",
    "listSubtotalCents",
    "netSubtotalCents",
  ];
  for (const raw of rawLines as Array<Record<string, unknown>>) {
    for (const key of PRICE_KEYS) {
      if (raw !== null && typeof raw === "object" && key in raw) {
        return fail("order_total_invalid");
      }
    }
  }
  for (const key of PRICE_KEYS) {
    if (key in body) return fail("order_total_invalid");
  }

  const requested: RequestedLine[] = [];
  for (const raw of rawLines as Array<Record<string, unknown>>) {
    const menuItemId = typeof raw?.menuItemId === "string"
      ? raw.menuItemId
      : "";
    if (!UUID_RE.test(menuItemId)) return fail("order_total_invalid");
    const quantity = Number.isInteger(raw?.quantity)
      ? Number(raw.quantity)
      : NaN;
    const modifierIds = Array.isArray(raw?.modifierIds)
      ? (raw.modifierIds as unknown[]).filter((m): m is string =>
        typeof m === "string" && UUID_RE.test(m)
      )
      : [];
    const notes = typeof raw?.notes === "string" && raw.notes.trim()
      ? raw.notes.trim().slice(0, 140)
      : null;
    requested.push({ menuItemId, quantity, modifierIds, notes });
  }
  if (requested.length === 0) return fail("order_total_invalid");

  const userId = await userIdFromAuthHeader(req);
  const supabase = serviceClient();

  // ── Gates 1-3 ────────────────────────────────────────────────────────────
  const resolved = await resolveOrderContext(supabase, {
    spotCode,
    venueId: bodyVenueId,
  });
  if (!resolved.ok) {
    return fail(resolved.failure.code, { venue: resolved.failure.venue });
  }
  // #4691 — the scanned spot's kind decides which feature serves the order
  // (a hotel's own room: Room service; anything else: Table ordering).
  if (!(await guestOrderServed(supabase, resolved.context))) {
    return fail("ordering_disabled", { venue: resolved.context.venueName });
  }
  // #4490 07-D — the ordering mode: a scanned spot may become a counter order.
  const routed = routeGuestOrder(resolved.context, body.pickup === true);
  if (!routed.ok) return fail(routed.code);
  const ctx = routed.context;

  const discountAttemptScopes = discountCode === null ? [] : await Promise.all(
    [
      clientIp(req) ? `ip:${clientIp(req)}` : null,
      buyerEmail.length > 0 ? `email:${buyerEmail}` : null,
      ctx.spotId !== null ? `spot:${ctx.spotId}` : `spot:${ctx.servingVenueId}`,
    ].filter((scope): scope is string => scope !== null).map(sha256Hex),
  );
  if (discountCode !== null) {
    try {
      const attempt = await supabase.rpc("issue_3872_code_attempt", {
        p_scope_hashes: discountAttemptScopes,
        p_record_failure: false,
      });
      if (attempt.error === null && attempt.data === false) {
        return jsonResponse(
          { error: "rate_limited", detail: "code_attempts" },
          429,
        );
      }
      if (attempt.error !== null) {
        console.warn("[venue-order-create] discount limiter failed open", {
          error: attempt.error,
        });
      }
    } catch (error) {
      console.warn("[venue-order-create] discount limiter failed open", {
        error,
      });
    }
  }

  // ── OQ-5 — the limiter. Soft + retryable when exceeded; fail-OPEN when the
  //    limiter itself breaks (structured log inside checkOrderRateLimit).
  const rateScope = ctx.spotId !== null
    ? `spot:${ctx.spotId}`
    : `venue-counter:${ctx.servingVenueId}`;
  if (
    mode === "create" && !(await checkOrderRateLimit(supabase, rateScope, 10))
  ) {
    return fail("too_many_orders");
  }

  // ── Gate 7 — counter pickup ──────────────────────────────────────────────
  if (ctx.spotId === null) {
    if (ctx.settings.counter_pickup_enabled !== true) {
      return fail("counter_pickup_unavailable");
    }
    /*
     * #2830 — a PRICE PREVIEW has no buyer yet, and does not need one.
     *
     * This gate ran before the `mode === "preview"` return below, so every
     * counter-pickup preview failed with `buyer_name_required` — including the
     * website cart, which asks for a price while the guest is still choosing
     * and only collects a name at checkout. The result on gogi's live menu was
     * "We could not price this order just now" on every single add.
     *
     * The requirement is unchanged for `create`: Gate 8 below still validates
     * the full contact triple unconditionally before any order is written.
     * Counter pickup being DISABLED still refuses a preview, because pricing an
     * order that can never be placed would be a lie.
     */
    if (mode === "create" && buyerName.length < 2) {
      return fail("buyer_name_required");
    }
  }

  // ── Gates 4-6 — orderability, modifiers, single currency ─────────────────
  const menu = await loadMenuSnapshot(supabase, {
    brandId: ctx.brandId,
    servingVenueId: ctx.servingVenueId,
    servingMenuId: ctx.servingMenuId,
    menuItemIds: [...new Set(requested.map((line) => line.menuItemId))],
  });
  const cart = priceCart({
    requested,
    itemsById: menu.itemsById,
    groupsByItemId: menu.groupsByItemId,
    modifiersById: menu.modifiersById,
    orderableItemIds: menu.orderableItemIds,
  });
  if (!cart.ok) {
    const failure = cart.failure;
    if (failure.code === "item_not_orderable") {
      return fail("item_not_orderable", { item: failure.item });
    }
    if (failure.code === "modifier_selection_invalid") {
      return fail("modifier_selection_invalid", { group: failure.group });
    }
    return fail(failure.code);
  }

  // ── Gate 9 — pricing. resolve_brand_pricing_inputs needs NO event; it is
  //    venue-scoped and deterministic when the venue is passed explicitly. ────
  const { data: pricingRows, error: pricingError } = await supabase.rpc(
    "resolve_brand_pricing_inputs",
    { p_brand_id: ctx.brandId, p_venue_id: ctx.servingVenueId },
  );
  if (pricingError || !Array.isArray(pricingRows) || pricingRows.length === 0) {
    console.error(
      "[venue-order-create] resolve_brand_pricing_inputs failed",
      pricingError,
    );
    return fail("order_total_invalid");
  }
  const pricing = pricingRows[0] as Record<string, unknown>;
  const settlementCurrency = typeof pricing.pricing_currency === "string"
    ? pricing.pricing_currency.trim().toUpperCase()
    : "";
  if (settlementCurrency.length !== 3) return fail("order_total_invalid");
  // I-PROPOSED-1767-NEVER-CROSS-SUM-CURRENCIES — the menu's currency and the
  // brand's settlement currency must agree, or we would charge in one currency
  // and price in another.
  if (cart.currency !== settlementCurrency) return fail("mixed_currency");

  const routing = resolveProviderRouting({
    payment_provider: pricing.payment_provider as string | null,
    payment_country: pricing.payment_country as string | null,
    pricing_currency: pricing.pricing_currency as string | null,
  });
  const rawRegion = typeof pricing.pricing_region === "string"
    ? pricing.pricing_region.trim().toUpperCase()
    : "";
  const region: PricingRegion = routing.provider === "paystack"
    ? "NG"
    : ((ENABLED_PRICING_REGIONS as readonly string[]).includes(rawRegion)
      ? rawRegion as PricingRegion
      : "GB");
  const switches: PricingSwitches = {
    pass_tax: pricing.pass_tax === true,
    pass_mingla_fee: pricing.pass_mingla_fee === true,
    pass_service_fee: pricing.pass_service_fee === true,
  };

  const venueTimezone = await loadVenueTimezone(
    supabase,
    ctx.servingVenueId,
  );
  const discountEngineLines = venueDiscountEngineLines({
    lines: cart.lines,
    itemsById: menu.itemsById,
    venueId: ctx.servingVenueId,
    timezone: venueTimezone,
  });
  let discountQuote: DiscountQuote;
  try {
    discountQuote = await callDiscountQuoteLines(supabase, {
      brandId: ctx.brandId,
      currency: settlementCurrency,
      lines: discountEngineLines,
      code: discountCode,
      buyer: {
        email: buyerEmail || null,
        phone: buyerPhoneE164,
        userId,
      },
    });
  } catch (error) {
    console.error("[venue-order-create] discount quote failed", error);
    return fail("order_total_invalid");
  }
  if (
    discountCode !== null &&
    discountQuote.codeOutcome.reason === "not_found"
  ) {
    try {
      const recorded = await supabase.rpc("issue_3872_code_attempt", {
        p_scope_hashes: discountAttemptScopes,
        p_record_failure: true,
      });
      if (recorded.error !== null) {
        console.warn("[venue-order-create] discount limiter record failed", {
          error: recorded.error,
        });
      }
    } catch (error) {
      console.warn("[venue-order-create] discount limiter record failed", {
        error,
      });
    }
  }

  // The sitting's remembered tip (P-18 / OQ-2): asked on the FIRST round and
  // remembered thereafter, changeable at any round, never re-asked unprompted.
  let session: Record<string, unknown> | null = null;
  if (bodySessionId !== null) {
    const { data } = await supabase
      .from("venue_order_sessions")
      .select(
        "id, brand_id, venue_id, qr_spot_id, currency, tip_bps_choice, reservation_id, tab_state",
      )
      .eq("id", bodySessionId)
      .maybeSingle();
    if (
      data && String(data.venue_id) === ctx.servingVenueId &&
      // #4490 07-D — a counter order never continues a table sitting.
      !(routed.routedToCounter && data.qr_spot_id !== null) &&
      // Issue #5022 — a sitting that is over takes no more: this order starts
      // a new one. (One whose bill is out refuses the order, below.)
      data.tab_state !== "closed" && data.tab_state !== "voided"
    ) {
      session = data as Record<string, unknown>;
    }
  }
  const effectiveTipBps = tipBps !== null
    ? tipBps
    : (session?.tip_bps_choice === null || session?.tip_bps_choice === undefined
      ? null
      : Number(session.tip_bps_choice));

  const priceDiscountedQuote = (quote: DiscountQuote) => {
    const discountedCart = applyVenueDiscountQuote(cart.lines, quote);
    const compute = (dropTip: boolean) =>
      computeVenueOrderMoney({
        subtotalCents: discountedCart.netSubtotalCents,
        serviceChargeBps: ctx.settings.service_charge_bps,
        // D-9: where a service charge is set, the tip selector DEFAULTS TO NONE
        // rather than stacking. An EXPLICIT tip is always honoured.
        tipBps: dropTip || ctx.settings.tips_enabled === false
          ? null
          : effectiveTipBps,
        tipFlatCents: dropTip || ctx.settings.tips_enabled === false
          ? null
          : tipFlatCents,
        switches,
        region,
        currency: settlementCurrency,
        effectiveTakeRateBps: Number(pricing.effective_take_rate_bps ?? 0),
        takeRateSource:
          (pricing.take_rate_source as "brand_override" | "platform_default") ??
            "platform_default",
        serviceFeeBps: MINGLA_SERVICE_FEE_BPS,
        vatRateBps: pricing.vat_rate_bps === null
          ? 0
          : Number(pricing.vat_rate_bps),
      });
    let money = compute(false);
    const notices: unknown[] = [...quote.notices];
    if (
      quote.discountMinor > 0 &&
      money.totalCents - money.tipCents === 0 &&
      money.tipCents > 0
    ) {
      money = compute(true);
      notices.push({ type: "tip_dropped_free_order" });
    }
    const pricingBreakdown = withDiscounts(money.pricingBreakdown, {
      listSubtotalCents: discountedCart.listSubtotalCents,
      netSubtotalCents: discountedCart.netSubtotalCents,
      discounts: quote.applied.map((entry) => ({
        id: entry.discountId,
        kind: entry.kind,
        name: entry.name,
        code: entry.code,
        amountCents: entry.amountMinor,
      })),
    });
    return { discountedCart, money, notices, pricingBreakdown };
  };
  let pricedDiscount = priceDiscountedQuote(discountQuote);
  let { discountedCart, money, notices, pricingBreakdown } = pricedDiscount;

  const resolveVenueReferral = async (): Promise<ReferrerResolution> =>
    await resolveReferrerFromSupabase(supabase, {
      brandId: ctx.brandId,
      listingKind: "venue",
      listingId: ctx.servingVenueId,
      orderKind: "venue_order",
      buyer: {
        userId,
        emailNorm: buyerEmail || null,
        phoneE164: buyerPhoneE164,
      },
      // Referral member codes and R1 discount codes deliberately share one
      // brand-scoped namespace and therefore one buyer input.
      typedCode: discountCode,
      visitorKey,
      eligibleMinor: discountedCart.netSubtotalCents,
      brandRail: routing.provider,
      currency: settlementCurrency,
      nowIso: new Date().toISOString(),
    });

  // ── mode:"preview" — the cart's totals come from the SERVER. No row, no
  //    provider call, nothing charged. ───────────────────────────────────────
  if (mode === "preview") {
    let referralAttribution: ReferrerResolution;
    try {
      referralAttribution = await resolveVenueReferral();
    } catch (error) {
      console.error("[venue-order-create] referral quote failed", error);
      return fail("internal_error");
    }
    return jsonResponse({
      kind: "preview",
      currency: settlementCurrency,
      listSubtotalCents: discountedCart.listSubtotalCents,
      discountCents: discountedCart.discountCents,
      subtotalCents: money.subtotalCents,
      serviceChargeCents: money.serviceChargeCents,
      serviceChargeLabel: ctx.settings.service_charge_label,
      feeBasisCents: money.feeBasisCents,
      buyerSubtotalCents: money.buyerSubtotalCents,
      taxAmountCents: money.taxAmountCents,
      // Issue #1793 — the ONE combined "Fees & tax" line, computed by the
      // server. The cart renders four lines (items, the venue's own service
      // charge, this, the tip) and adds none of them up: a client that
      // subtracted server numbers to draw this line would be doing money math,
      // which is what P-20 forbids however small the sum.
      feesAndTaxCents: money.feesAndTaxCents,
      tipCents: money.tipCents,
      totalCents: money.totalCents,
      // The venue's own charge, ALWAYS its own labelled line and never folded
      // into the combined one (D-9 / P-19,
      // I-PROPOSED-1767-EVERY-CHARGE-IS-VISIBLE).
      serviceChargeBps: money.serviceChargeBps,
      // What the guest may be asked, so the tip row can render itself without
      // guessing: where a service charge is set the selector defaults to NONE
      // rather than stacking (D-9).
      tipsEnabled: ctx.settings.tips_enabled === true,
      counterPickupEnabled: ctx.settings.counter_pickup_enabled === true,
      // N126 (#4490 07-D): the venue's ordering mode as it is NOW, so a review
      // built before the host changed it shows what this order will do.
      orderMode: ctx.settings.table_service_enabled === false
        ? "counter"
        : ctx.settings.counter_pickup_enabled === true
        ? "both"
        : "table",
      discounts: discountQuote.applied.map((entry) => ({
        id: entry.discountId,
        kind: entry.kind,
        name: entry.name,
        code: entry.code,
        amountCents: entry.amountMinor,
      })),
      codeOutcome: discountQuote.codeOutcome,
      notices,
      quoteDigest: discountQuote.digest,
      pricingBreakdown,
      referralAttribution,
      lines: discountedCart.lines,
    });
  }

  // ── Gate 8 — the contact triple, validated server-side and E.164-normalised.
  //    UNCONDITIONAL, on purpose. A zero-total order still lands as
  //    money_path='mingla' + payment_status='paid' (there is nothing to wait
  //    for), and venue_orders_paid_needs_contact makes that row UNWRITABLE
  //    without all three — so conditioning this on "does money move" would turn
  //    a legitimate free order into an opaque `order_total_invalid` at INSERT
  //    time instead of a clear "we need a phone number" at the gate. It is also
  //    what the ticket path enforces: the guest needs a receipt and a status
  //    link whether or not the number happened to be zero. ──────────────────
  const movesMoney = money.totalCents > 0;
  if (buyerName.length < 2) return fail("buyer_name_required");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyerEmail)) {
    return fail("buyer_email_invalid");
  }
  // N139: a reserved test domain is refused by the provider; say so first.
  if (movesMoney && venueOrderEmailUndeliverable(buyerEmail)) {
    return fail("buyer_email_undeliverable");
  }
  if (buyerPhoneE164 === null) {
    return buyerPhone.message === null
      ? fail("buyer_phone_required")
      : failPhone(buyerPhone.message);
  }
  // Issue #3380 — an app build from before the country picker sends bare
  // national digits. "Ten digits are American" is only believable for a venue
  // in North America; anywhere else it turned a Nigerian mobile into a
  // stranger's US number, so it is refused with a way to fix it.
  if (
    buyerPhone.legacyNanpGuess &&
    !legacyNanpGuessAllowed(pricing.payment_country)
  ) {
    return failPhone(LEGACY_NANP_REFUSAL);
  }

  // ── Gate 9b — charge readiness, BEFORE any row is written. ───────────────
  const stripeAccountId = typeof pricing.stripe_account_id === "string"
    ? pricing.stripe_account_id
    : null;
  const paystackSubaccount =
    typeof pricing.paystack_subaccount_code === "string"
      ? pricing.paystack_subaccount_code
      : null;
  // Issue #3645: a failed stamp read refuses (retryable). Reading it as
  // "unstamped" split a stamped brand's order at charge time and the payout
  // sweep then paid the venue again.
  const cutoverStamp = await readBrandPayoutHoldStamp(
    supabase,
    ctx.brandId,
    "venue-order-create",
  );
  if (!cutoverStamp.ok) return fail("payout_settings_unavailable");
  const isCutover = cutoverStamp.isCutover;
  if (movesMoney) {
    if (routing.provider === "paystack") {
      // #2050: the old native return contract points at the retired Business
      // hostname. Reject it before any order row or Paystack transaction exists.
      if (surface === "native" && body.returnContract !== "host_v1") {
        return jsonResponse(
          { error: "upgrade_required", requiredReturnContract: "host_v1" },
          426,
        );
      }
      if (!isCutover && !paystackSubaccount) {
        return fail("stripe_account_not_ready", { venue: ctx.venueName });
      }
    } else if (!stripeAccountId || pricing.stripe_charges_enabled !== true) {
      return fail("stripe_account_not_ready", { venue: ctx.venueName });
    }
  }

  // ── P-23 layer 1 — idempotency. The client MUST send a per-tap key; the
  //    derived composite is the CRASH-SAFETY FLOOR beneath it. ──────────────
  //    #1819 H-2: the derived fallback used to collapse to the literal "new"
  //    when no sitting existed yet, so two counter-pickup guests ordering the
  //    same thing at the same venue in the same minute derived the SAME key and
  //    the second was handed the first's order. The buyer identity — already
  //    validated above — makes it per-caller while staying deterministic for a
  //    genuine retry.
  const sessionKeyPart = session !== null
    ? String(session.id)
    : (bodySessionId ?? "no-session");
  const idempotencyKey = clientIdempotencyKey ??
    await venueOrderIdempotencyKey(
      {
        scopeId: sessionKeyPart,
        buyerKey: `${buyerEmail}|${buyerPhoneE164}`,
        lines: requested,
        tipBps: effectiveTipBps,
        discountCode,
      },
      sha256Hex,
    );
  {
    // Scoped to the tenant: an unscoped match on a CLIENT-SUPPLIED key returned
    // another brand's order id, total and status (#1819 H-2).
    const existing = await findReplayableVenueOrder(supabase, {
      brandId: ctx.brandId,
      venueId: ctx.servingVenueId,
      idempotencyKey,
    });
    // Issue #5022: a free order whose first request stopped before its stock
    // was taken is finished here; the database gives a repeat the first answer.
    if (
      existing && Number(existing.total_cents) === 0 &&
      existing.payment_status === "pending"
    ) {
      try {
        const stock = await takeVenueOrderStock(supabase, String(existing.id));
        if (stock.kind === "sold_out") return failSoldOut(stock);
        if (stock.kind === "ok") {
          if (!stock.replayed) {
            await fireVenueOrderPlacedForOrder(supabase, String(existing.id));
          }
          existing.payment_status = "paid";
        }
      } catch (err) {
        console.error("[venue-order-create] free order stock failed", err);
        return fail("order_total_invalid");
      }
    }
    if (existing) {
      const continuation = await resolveVenueOrderPaymentContinuation(
        existing,
        surface,
        stripeVenueOrderContinuationDependencies(
          stripeTicketCheckout,
          resolvePublishableKey,
        ),
      );
      if (continuation) {
        return jsonResponse({
          ...continuation,
          orderId: existing.id,
          sessionId: existing.session_id,
          resumed: true,
        });
      }
      // A replayed submit returns the EXISTING order, never a second one. The
      // plaintext status token is held only by the first response — a replay
      // legitimately cannot re-mint it, and saying so is honest.
      return jsonResponse({
        kind: "already_created",
        orderId: String(existing.id),
        totalCents: Number(existing.total_cents),
        currency: String(existing.currency),
        paymentStatus: String(existing.payment_status),
      });
    }
  }

  // Issue #5022 — the table's bill is out: nothing joins the sitting now. After
  // the replay, so an order already placed is never refused; checked again
  // under the sitting's lock when the order is written.
  if (session?.tab_state === "settling") return fail("table_bill_sent");

  // Issue #3645 (18 Nov payments audit, item 7) — the guest pays `totalCents`
  // (items, venue charge, any passed fees and tax, tip; after discounts and
  // after a dropped tip on a free order), so that is what the provider is
  // asked to charge, in the currency it is charged in. Below the provider's
  // minimum, refuse here: AFTER the replay above (a retry of an order that
  // already exists keeps resuming it) and BEFORE the discount reservation,
  // any row write and any provider call. A free order (0) never reaches it.
  if (movesMoney) {
    const refusal = venueOrderProviderFloorRefusal(
      money.totalCents,
      venueOrderChargeCurrency(routing.provider, settlementCurrency),
      "guest",
    );
    if (refusal) return jsonResponse(refusal.body, refusal.status);
  }

  const orderId = crypto.randomUUID();
  let discountUsesReserved = false;
  const releaseDiscountUses = async (): Promise<void> => {
    if (!discountUsesReserved) return;
    try {
      await callReleaseDiscountUses(supabase, "venue_order", orderId);
    } catch (error) {
      console.error("[venue-order-create] discount release failed", error);
    }
  };
  // The guest's "the price changed, look again" answer, with the new quote.
  const checkoutReviewRequired = (
    quote: DiscountQuote,
    reviewed: ReturnType<typeof priceDiscountedQuote>,
    detail: "discount_changed" | "price_changed",
  ): Response =>
    jsonResponse({
      error: "checkout_review_required",
      detail,
      quote: {
        kind: "preview",
        currency: settlementCurrency,
        listSubtotalCents: reviewed.discountedCart.listSubtotalCents,
        discountCents: reviewed.discountedCart.discountCents,
        subtotalCents: reviewed.money.subtotalCents,
        serviceChargeCents: reviewed.money.serviceChargeCents,
        serviceChargeLabel: ctx.settings.service_charge_label,
        feesAndTaxCents: reviewed.money.feesAndTaxCents,
        tipCents: reviewed.money.tipCents,
        totalCents: reviewed.money.totalCents,
        discounts: quote.applied.map((entry) => ({
          id: entry.discountId,
          kind: entry.kind,
          name: entry.name,
          code: entry.code,
          amountCents: entry.amountMinor,
        })),
        codeOutcome: quote.codeOutcome,
        notices: reviewed.notices,
        quoteDigest: quote.digest,
        lines: reviewed.discountedCart.lines,
      },
    }, 409);
  let reviewDetail: "discount_changed" | "price_changed" = "discount_changed";
  if (discountedCart.discountCents > 0) {
    try {
      const reserve = await callReserveDiscountUses(supabase, {
        kind: "venue_order",
        refId: orderId,
        brandId: ctx.brandId,
        currency: settlementCurrency,
        lines: discountEngineLines,
        code: discountCode,
        buyer: {
          email: buyerEmail,
          phone: buyerPhoneE164,
          userId,
        },
        expectedDigest: quoteDigest ?? discountQuote.digest,
        expiresAt: money.totalCents > 0
          ? new Date(Date.now() + 30 * 60 * 1000).toISOString()
          : new Date().toISOString(),
        consume: false,
      });
      if (!reserve.ok) {
        return checkoutReviewRequired(
          reserve.quote,
          priceDiscountedQuote(reserve.quote),
          reserve.quote.listDigest === discountQuote.listDigest
            ? "discount_changed"
            : "price_changed",
        );
      }
      discountUsesReserved = true;
      const checkedListDigest = discountQuote.listDigest;
      discountQuote = reserve.quote;
      pricedDiscount = priceDiscountedQuote(discountQuote);
      ({ discountedCart, money, notices, pricingBreakdown } = pricedDiscount);
      reviewDetail = discountQuote.listDigest === checkedListDigest
        ? "discount_changed"
        : "price_changed";
    } catch (error) {
      console.error("[venue-order-create] discount reserve failed", error);
      return fail("internal_error");
    }
    // #3645 (reviews of #4560 and #4565): the reservation checks the guest's
    // own quoteDigest, not necessarily the quote priced above, so it can hand
    // back a different discount. If that flips the order between free and
    // paid, every gate above (charge readiness, money path, payment state) was
    // decided on the wrong answer: send the guest back to review the new
    // price. A paid total is held to the provider minimum on the final
    // amount. Either way the reserved uses go back first, and both answers
    // come before any row write or provider call.
    const repriced = venueOrderRepricedVerdict(
      movesMoney,
      money.totalCents,
      venueOrderChargeCurrency(routing.provider, settlementCurrency),
    );
    if (repriced.kind !== "proceed") {
      await releaseDiscountUses();
      if (repriced.kind === "refuse") {
        return jsonResponse(repriced.refusal.body, repriced.refusal.status);
      }
      return checkoutReviewRequired(discountQuote, pricedDiscount, reviewDetail);
    }
  }

  let referralAttribution: ReferrerResolution;
  try {
    // Create always re-resolves after discount reservation. The immutable row
    // below freezes exactly the decision whose share enters the provider fee.
    referralAttribution = await resolveVenueReferral();
  } catch (error) {
    console.error("[venue-order-create] referral create failed", error);
    await releaseDiscountUses();
    return fail("internal_error");
  }
  const applicationFeeAmountCents = applicationFeeWithReferralShare(
    money.minglaFeeCents + money.platformServiceFeeCents,
    referralAttribution,
  );

  // ── The sitting. Minted only when the guest did not continue one. ────────
  const mintSitting = async (): Promise<string | null> => {
    const { data: created, error: sessionError } = await supabase
      .from("venue_order_sessions")
      .insert({
        brand_id: ctx.brandId,
        venue_id: ctx.servingVenueId,
        qr_spot_id: ctx.spotId,
        party_size_claimed:
          partySizeClaimed !== null && partySizeClaimed >= 1 &&
            partySizeClaimed <= 100
            ? partySizeClaimed
            : null,
        currency: settlementCurrency,
        tip_bps_choice: tipBps,
      })
      .select("id")
      .single();
    if (sessionError || !created) {
      console.error("[venue-order-create] session insert failed", sessionError);
      return null;
    }
    return String((created as Record<string, unknown>).id);
  };
  let sessionId: string;
  if (session !== null) {
    sessionId = String(session.id);
    const sessionUpdate: Record<string, unknown> = {};
    if (partySizeClaimed !== null && session.party_size_claimed == null) {
      sessionUpdate.party_size_claimed = partySizeClaimed;
    }
    if (tipBps !== null) sessionUpdate.tip_bps_choice = tipBps;
    if (Object.keys(sessionUpdate).length > 0) {
      await supabase.from("venue_order_sessions").update(sessionUpdate).eq(
        "id",
        sessionId,
      );
    }
  } else {
    const minted = await mintSitting();
    if (minted === null) {
      await releaseDiscountUses();
      return fail("internal_error");
    }
    sessionId = minted;
  }

  // Counter pickup mints a server-side code. A client-composed code would
  // collide two guests onto one number.
  let pickupCode: string | null = null;
  if (ctx.spotId === null) {
    const { data: code, error: codeError } = await supabase.rpc(
      "pg_venue_order_next_pickup_code",
      { p_venue_id: ctx.servingVenueId },
    );
    if (codeError || typeof code !== "string") {
      console.error("[venue-order-create] pickup code mint failed", codeError);
      await releaseDiscountUses();
      return fail("internal_error");
    }
    pickupCode = code;
  }

  const buyerStatusToken = randomBuyerStatusToken();
  const guestCancelToken = randomBuyerStatusToken();

  // ── Gate 10 — the row is written BEFORE the provider call, so a charge can
  //    never exist without a row to flip. The atomicity contract. ───────────
  const orderRow: Record<string, unknown> = {
    session_id: sessionId,
    brand_id: ctx.brandId,
    venue_id: ctx.servingVenueId,
    qr_spot_id: ctx.spotId,
    spot_label_at_order: ctx.spotLabel,
    venue_table_id: ctx.venueTableId,
    stay_unit_id: ctx.stayUnitId,
    zone_at_order: ctx.zone,
    reservation_id: session?.reservation_id ?? null,
    source: ctx.spotId !== null ? "guest_qr" : "guest_page",
    entry_source: entrySource,
    pickup_code: pickupCode,
    buyer_user_id: userId,
    buyer_name: buyerName,
    buyer_email: buyerEmail,
    buyer_phone_e164: buyerPhoneE164,
    money_path: "mingla",
    currency: settlementCurrency,
    subtotal_cents: money.subtotalCents,
    list_subtotal_cents: discountedCart.listSubtotalCents,
    discount_cents: discountedCart.discountCents,
    discount_snapshot: venueDiscountSnapshot(discountQuote, settlementCurrency),
    service_charge_bps: money.serviceChargeBps,
    service_charge_cents: money.serviceChargeCents,
    tip_cents: money.tipCents,
    effective_take_rate_bps: Number(pricing.effective_take_rate_bps ?? 0),
    service_fee_bps: MINGLA_SERVICE_FEE_BPS,
    mingla_fee_cents: money.minglaFeeCents,
    platform_service_fee_cents: money.platformServiceFeeCents,
    pass_mingla_fee: switches.pass_mingla_fee,
    pass_service_fee: switches.pass_service_fee,
    pass_tax: switches.pass_tax,
    buyer_subtotal_cents: money.buyerSubtotalCents,
    tax_amount_cents: money.taxAmountCents,
    total_cents: money.totalCents,
    pricing_breakdown: pricingBreakdown,
    referral_attribution_snapshot: referralAttribution,
    provider: routing.provider,
    stripe_account_id: routing.provider === "stripe" ? stripeAccountId : null,
    // Issue #5022: a zero-total order has nothing to charge, but it still has
    // stock to take. It is written as pending and turned paid in the same
    // step that takes the stock (insertVenueOrderRow). total_cents = 0
    // keeps it out of the payout sweep by predicate.
    payment_status: "pending",
    confirmed_at: null,
    buyer_status_token_hash: await sha256Hex(buyerStatusToken),
    guest_cancel_token_hash: `v1:${await sha256Hex(guestCancelToken)}`,
    idempotency_key: idempotencyKey,
    metadata: movesMoney ? {} : { zero_total: true },
    expires_at: movesMoney
      ? new Date(Date.now() + 30 * 60 * 1000).toISOString()
      : null,
  };

  try {
    let added = await insertVenueOrderRow(
      supabase,
      orderRow,
      discountedCart.lines,
      orderId,
    );
    if (
      added.kind === "not_addable" &&
      (added.tabState === "closed" || added.tabState === "voided")
    ) {
      // Issue #5022 — the sitting ended while this order was being priced: it
      // starts a new one, as it would have a moment later.
      const minted = await mintSitting();
      if (minted === null) throw new Error("venue_order_sitting_failed");
      sessionId = minted;
      orderRow.session_id = minted;
      orderRow.reservation_id = null;
      added = await insertVenueOrderRow(
        supabase,
        orderRow,
        discountedCart.lines,
        orderId,
      );
    }
    if (added.kind === "not_addable") {
      await releaseDiscountUses();
      return fail("table_bill_sent");
    }
    // Issue #5022 — a free order takes its stock as it is written; too few
    // left, the database has cancelled it and given its discount uses back.
    if (added.kind === "sold_out") return failSoldOut(added);
  } catch (err) {
    console.error("[venue-order-create] order insert failed", err);
    await releaseDiscountUses();
    return fail("order_total_invalid");
  }

  if (!movesMoney) {
    // Issue #1791 (P-53) — a zero-total order is complete on arrival, so its T0
    // alert fires HERE: there is no webhook coming for it. A free round still
    // has a guest standing at a table waiting for something, and "no money
    // moved" is not a reason for the pass to stay silent.
    await fireVenueOrderPlacedForOrder(supabase, orderId);
    return jsonResponse({
      kind: "free_completed",
      orderId,
      sessionId,
      buyerStatusToken,
      guestCancelToken,
      pickupCode,
      totalCents: 0,
      currency: settlementCurrency,
      pricingBreakdown,
    });
  }

  // ── PAYSTACK ARM (NG). The reference is PERSISTED before the call — Paystack
  //    accepts no idempotency key, so the reference IS the key. ─────────────
  if (routing.provider === "paystack") {
    const reference = venueOrderPaystackReference(orderId);
    const { error: refError } = await supabase
      .from("venue_orders")
      .update({ paystack_reference: reference })
      .eq("id", orderId);
    if (refError) {
      await markVenueOrderFailed(supabase, orderId, refError.message);
      return fail("payment_intent_create_failed");
    }
    // Issue #1793 — the return leg, made REAL.
    //
    // Phase 2 pointed this at `/pay/callback`, which is the sentinel the NATIVE
    // in-app browser watches for and then closes on. On buyer web, though,
    // nothing serves that path: the SPA catch-all rewrites it to the app shell,
    // the client router matches nothing, and a guest who has just paid lands on
    // "Hmm, that's not a real page" with their status token discarded in a
    // query string. Phase 4 is the phase that puts a guest on the other end of
    // this redirect, so it is the phase that has to fix it.
    //
    // It now points at the order's own live status page, which is the same
    // place the hosted-checkout `success_url` goes — ONE landing surface for
    // both providers. The native client passes `${origin}/o/venue/` as its own
    // interception sentinel, so the in-app browser still closes on arrival and
    // the page is never actually fetched there.
    const callbackOrigin = Deno.env.get("BUSINESS_WEB_ORIGIN") ??
      Deno.env.get("MINGLA_PUBLIC_WEB_BASE_URL") ??
      "https://host.usemingla.com";
    const callbackUrl = `${callbackOrigin}/o/venue/${
      encodeURIComponent(orderId)
    }?bst=${encodeURIComponent(buyerStatusToken)}`;
    try {
      const init = await paystackInitializeTransaction({
        email: buyerEmail,
        amountSubunits: money.totalCents,
        currency: "NGN",
        reference,
        callbackUrl,
        channels: paystackChannelsForCountry("NG"),
        metadata: {
          mingla_venue_order_id: orderId,
          mingla_brand_id: ctx.brandId,
          mingla_buyer_email: buyerEmail,
          mingla_discount_ids: discountQuote.applied.map((entry) =>
            entry.discountId
          ).join(","),
        },
        // P-50 — NG partner share is ZERO at launch, so nothing partner-shaped
        // rides here; the subaccount split is the shipped unstamped-brand rail.
        ...venueOrderSplitFields(
          isCutover,
          paystackSubaccount,
          applicationFeeAmountCents,
        ),
      });
      const { data: persistedOrder, error: metadataReadError } = await supabase
        .from("venue_orders")
        .select("metadata")
        .eq("id", orderId)
        .single();
      if (metadataReadError || !persistedOrder) {
        await markVenueOrderFailed(
          supabase,
          orderId,
          metadataReadError?.message ?? "order_metadata_missing",
        );
        return fail("payment_intent_create_failed");
      }
      const persistedMetadata = persistedOrder.metadata !== null &&
          typeof persistedOrder.metadata === "object"
        ? persistedOrder.metadata as Record<string, unknown>
        : {};
      const { error: continuationError } = await supabase
        .from("venue_orders")
        .update({
          metadata: {
            ...persistedMetadata,
            payment_continuation: {
              authorization_url: init.authorization_url,
              reference: init.reference,
            },
          },
        })
        .eq("id", orderId);
      if (continuationError) {
        await markVenueOrderFailed(
          supabase,
          orderId,
          continuationError.message,
        );
        return fail("payment_intent_create_failed");
      }
      return jsonResponse({
        kind: "requires_paystack_redirect",
        orderId,
        sessionId,
        buyerStatusToken,
        guestCancelToken,
        authorizationUrl: init.authorization_url,
        reference: init.reference,
        totalCents: money.totalCents,
        currency: "NGN",
        pricingBreakdown,
      });
    } catch (err) {
      const message = String((err as Error)?.message ?? err);
      await markVenueOrderFailed(supabase, orderId, message);
      // N139: a refused email gets words the guest can act on.
      return fail(
        paystackRefusedEmail(message)
          ? "buyer_email_undeliverable"
          : "payment_intent_create_failed",
      );
    }
  }

  // ── STRIPE WEB → hosted Checkout Session. ────────────────────────────────
  if (surface === "web") {
    const baseUrl = Deno.env.get("BUSINESS_WEB_ORIGIN") ??
      Deno.env.get("MINGLA_PUBLIC_WEB_BASE_URL");
    if (!baseUrl || !/^https:\/\/[^\s]+$/.test(baseUrl)) {
      await markVenueOrderFailed(supabase, orderId, "web_base_url_missing");
      return fail("internal_error");
    }
    try {
      const stripeWeb = stripeTicketCheckout();
      // @ts-ignore -- Stripe SDK namespace is runtime-provided in Deno.
      const checkoutSession = await stripeWeb.checkout.sessions.create({
        mode: "payment",
        currency: settlementCurrency.toLowerCase(),
        line_items: [{
          price_data: {
            currency: settlementCurrency.toLowerCase(),
            unit_amount: money.totalCents,
            product_data: { name: `Order at ${ctx.venueName}` },
          },
          quantity: 1,
        }],
        payment_intent_data: {
          metadata: {
            mingla_venue_order_id: orderId,
            mingla_brand_id: ctx.brandId,
            mingla_buyer_email: buyerEmail,
            mingla_discount_ids: discountQuote.applied.map((entry) =>
              entry.discountId
            ).join(","),
          },
          ...(money.minglaFeeCents + money.platformServiceFeeCents > 0
            ? {
              application_fee_amount: money.minglaFeeCents +
                money.platformServiceFeeCents,
            }
            : {}),
          statement_descriptor_suffix: "MINGLA",
        },
        customer_email: buyerEmail,
        success_url:
          `${baseUrl}/o/venue/${orderId}?bst=${buyerStatusToken}&cs={CHECKOUT_SESSION_ID}`,
        cancel_url:
          `${baseUrl}/o/venue/${orderId}?bst=${buyerStatusToken}&payment=cancelled`,
        metadata: {
          mingla_venue_order_id: orderId,
          mingla_brand_id: ctx.brandId,
          mingla_discount_ids: discountQuote.applied.map((entry) =>
            entry.discountId
          ).join(","),
        },
      }, {
        idempotencyKey: `venue_order_web:${orderId}`,
        stripeAccount: stripeAccountId!,
      });
      if (!checkoutSession.url) {
        await markVenueOrderFailed(
          supabase,
          orderId,
          "checkout_session_url_missing",
        );
        return fail("payment_intent_create_failed");
      }
      await supabase
        .from("venue_orders")
        .update({ stripe_checkout_session_id: checkoutSession.id })
        .eq("id", orderId);
      return jsonResponse({
        kind: "requires_web_redirect",
        orderId,
        sessionId,
        buyerStatusToken,
        guestCancelToken,
        url: checkoutSession.url,
        totalCents: money.totalCents,
        currency: settlementCurrency,
        pricingBreakdown,
      });
    } catch (err) {
      const failure = classifyStripeCheckoutSessionCreateFailure(err);
      await markVenueOrderFailed(supabase, orderId, failure.detail);
      return fail("payment_intent_create_failed");
    }
  }

  // ── STRIPE NATIVE → PaymentIntent on the connected account. ──────────────
  try {
    const stripe = stripeTicketCheckout();
    const piBody: Record<string, unknown> = {
      amount: money.totalCents,
      currency: settlementCurrency.toLowerCase(),
      payment_method_types: [...getPaymentMethodTypes()],
      metadata: {
        mingla_venue_order_id: orderId,
        mingla_brand_id: ctx.brandId,
        mingla_buyer_email: buyerEmail,
        mingla_discount_ids: discountQuote.applied.map((entry) =>
          entry.discountId
        ).join(","),
      },
    };
    // #3645 flat 4.5%: application_fee_amount = take-rate + service fee — a
    // function of the fee basis, which cannot contain a tip. Under direct
    // charges the connected account receives everything else, so the TIP LANDS
    // IN THE VENUE'S BALANCE UNTOUCHED, by arithmetic rather than by policy.
    if (applicationFeeAmountCents > 0) {
      piBody.application_fee_amount = applicationFeeAmountCents;
    }
    // @ts-ignore -- Stripe SDK namespace is runtime-provided in Deno.
    const paymentIntent = await stripe.paymentIntents.create(piBody, {
      idempotencyKey: `venue_order:${orderId}`,
      stripeAccount: stripeAccountId!,
    });
    const { error: persistError } = await supabase
      .from("venue_orders")
      .update({ stripe_payment_intent_id: paymentIntent.id })
      .eq("id", orderId);
    if (persistError) {
      await markVenueOrderFailed(supabase, orderId, persistError.message);
      return fail("payment_intent_create_failed");
    }
    return jsonResponse({
      kind: "requires_payment",
      orderId,
      sessionId,
      buyerStatusToken,
      guestCancelToken,
      clientSecret: String(paymentIntent.client_secret ?? ""),
      paymentIntentId: paymentIntent.id,
      publishableKey: resolvePublishableKey(),
      stripeAccountId,
      totalCents: money.totalCents,
      currency: settlementCurrency,
      pricingBreakdown,
    });
  } catch (err) {
    const failure = classifyStripePaymentIntentCreateFailure(err);
    await markVenueOrderFailed(supabase, orderId, failure.detail);
    return fail("payment_intent_create_failed");
  }
}, {
  onError: (_err, requestId) =>
    jsonResponse({
      error: "internal_error",
      message: venueOrderErrorCopy("internal_error", "guest"),
      requestId,
    }, 500),
}));
