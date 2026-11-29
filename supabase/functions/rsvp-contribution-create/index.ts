/**
 * rsvp-contribution-create — ORCH-1291 [rsvp-chip-in] (v1 of META-ORCH-1290).
 *
 * Anon-capable voluntary-gift charge for a chip-in-enabled RSVP event, on BOTH
 * rails (Stripe Connect direct-charge + Paystack NGN). The chip-in is a SECOND,
 * voluntary action AFTER a free RSVP — it never blocks the RSVP.
 *
 * GIFT semantics (SPEC §10 Q-A/Q-B — Seth-locked):
 *   • ZERO transaction tax: taxCents=0, tax_basis='voluntary_contribution'. NO
 *     Stripe Tax call, NO Paystack VAT (the entire raison of the new TaxBasis).
 *   • Organiser absorbs (WYSIWYG): the guest is charged EXACTLY the typed amount
 *     (pass_service_fee=false, pass_mingla_fee=false, Paystack bearer:'subaccount').
 *   • Mingla STILL takes its cut: application_fee_amount = miglaFee (Stripe) /
 *     transaction_charge = miglaFee (Paystack). allInPricingEngine.ts:238.
 *
 * REUSE (Constitution #2 — single money-math owner): the same allInPricingEngine
 * (computeBuyerSubtotal + buildPricingBreakdown) the ticket path uses, at
 * taxCents=0. NO divergent money path. The Stripe/Paystack create shapes mirror
 * ticket-checkout-create; this fn only skips the tax round-trip and writes the
 * event_rsvp_contributions child row instead of an order (NO ticket/QR).
 *
 * verify_jwt=false (config.toml): an optional Authorization bearer resolves the
 * user_id; else an anon buyer with name/email (SC-7). service-role handler.
 *
 * External-API docs (COMMS-0003 / I-PROPOSED-EXTERNAL-API-DOCS-VERIFIED):
 *   • Direct-charge application_fee: https://docs.stripe.com/connect/direct-charges#collect-fees
 *   • PaymentIntent application_fee_amount: https://docs.stripe.com/api/payment_intents/create#create_payment_intent-application_fee_amount
 *   • Checkout Session on connected account: https://docs.stripe.com/connect/direct-charges
 *   • Paystack initialize (amount in subunits): https://paystack.com/docs/api/transaction/#initialize
 *   • Paystack subaccount split + transaction_charge + bearer: https://paystack.com/docs/api/subaccount/
 *   • Paystack channels (NG): https://paystack.com/docs/payments/payment-channels/
 *   • Amounts in minor units: https://docs.stripe.com/currencies
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
// CORS via the shared allow-list (includes x-client-info → passes the ORCH-1205
// preflight gate; NO inline Access-Control-Allow-Headers literal here).
import { corsHeaders } from "../_shared/cors.ts";
import { stripeTicketCheckout } from "../_shared/stripe.ts";
import { resolvePublishableKey } from "../_shared/stripeMode.ts";
import { getPaymentMethodTypes } from "../_shared/stripePaymentMethods.ts";
// ORCH-1291 — the SINGLE all-in money engine, reused at taxCents=0. No hand-rolled
// fee/tax arithmetic in this function.
import {
  buildPricingBreakdown,
  type ComputeAllInInput,
  computeBuyerSubtotal,
  MINGLA_SERVICE_FEE_BPS,
  type PricingBreakdown,
  type PricingRegion,
  type PricingSwitches,
} from "../_shared/allInPricingEngine.ts";
import {
  paystackChannelsForCountry,
  resolveProviderRouting,
} from "../_shared/paymentProvider.ts";
import {
  paystackInitializeTransaction,
  paystackVerifyTransaction,
} from "../_shared/paystack.ts";
import { PRODUCTION_BUSINESS_WEB_ORIGIN } from "../_shared/businessWebOrigin.ts";
import {
  PAYOUT_HOLD_UNREADABLE_ERROR,
  PAYOUT_HOLD_UNREADABLE_STATUS,
  readBrandPayoutHoldStamp,
} from "../_shared/payoutHoldStamp.ts";
import { chargeBelowProviderMinimum } from "../_shared/money/providerMinimums.ts";
import {
  cancelPaymentIntentIfClientAvailable,
  classifyStripeCheckoutSessionCreateFailure,
  classifyStripePaymentIntentCreateFailure,
  serviceClient,
  userIdFromAuthHeader,
} from "../_shared/ticketCheckout.ts";
// ORCH-1295 [chip-in-post-payment-polish] — pure builder for the web return URLs
// (fixes BUG 1: brandSlug was omitted → dead page). Kept in a sibling module so
// it is unit-testable without importing this serve()-on-load entry.
import {
  buildContributionPaystackReturnUrl,
  buildContributionWebReturnUrls,
} from "./returnUrls.ts";
// #1178 [ng-split-removal] — pure Paystack split-field gate (co-located so it is
// unit-testable without importing this serve()-on-load entry).
import { paystackContributionSplitFields } from "./ngPaystackSplit.ts";
// Chip-in → RSVP linkage: the server resolves and verifies rsvp_id (never a raw
// client value). Sibling module so it is unit-testable.
import {
  resolveContributionRsvpId,
  supabaseRsvpLinkReader,
} from "./rsvpLink.ts";

type ContributionSurface = "native" | "web" | "mobile-web";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STRIPE_REGIONS: ReadonlyArray<PricingRegion> = ["GB", "US", "EU", "CH"];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function optionalTrimmed(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function contributionRetryBelongsToBuyer(
  stored: { user_id: string | null; guest_email: string | null },
  userId: string | null,
  guestEmail: string | null,
): boolean {
  if (stored.user_id !== null) {
    return userId !== null && stored.user_id === userId;
  }
  // A caller-supplied email cannot promote an anonymous contribution into an
  // account-held retry. Anonymous identity stays the original normalized email.
  const originalEmail = optionalTrimmed(stored.guest_email)?.toLowerCase();
  return userId === null && originalEmail !== undefined &&
    originalEmail === optionalTrimmed(guestEmail)?.toLowerCase();
}

async function contributionStillAuthorized(
  client: ReturnType<typeof serviceClient>,
  contributionId: string,
  eventId: string,
): Promise<boolean> {
  const { data, error } = await client.rpc(
    "issue_1930_rsvp_contribution_authorized",
    { p_contribution_id: contributionId, p_event_id: eventId },
  );
  return error === null && data === true;
}

type RsvpProviderClaim = {
  outcome:
    | "fresh_claim"
    | "provider_unknown"
    | "existing_ready"
    | "in_progress";
  epoch: number;
  idempotencyKey: string;
  providerObjectId: string | null;
  providerCheckoutId: string | null;
  providerReference: string | null;
};

async function claimRsvpProviderAttempt(
  client: ReturnType<typeof serviceClient>,
  contributionId: string,
  eventId: string,
  flow: "stripe_native" | "stripe_checkout" | "paystack_redirect",
  requestFingerprint: string,
): Promise<RsvpProviderClaim | null> {
  const { data, error } = await client.rpc(
    "issue_1930_claim_rsvp_provider_attempt",
    {
      p_contribution_id: contributionId,
      p_event_id: eventId,
      p_flow: flow,
      p_request_fingerprint: requestFingerprint,
    },
  );
  const outcome = typeof data?.outcome === "string" ? data.outcome : "";
  if (
    error ||
    !["fresh_claim", "provider_unknown", "existing_ready", "in_progress"]
      .includes(outcome)
  ) return null;
  const epoch = Number(data.epoch);
  const idempotencyKey = typeof data.idempotencyKey === "string"
    ? data.idempotencyKey
    : "";
  return Number.isSafeInteger(epoch) && epoch > 0 && idempotencyKey.length > 0
    ? {
      outcome: outcome as RsvpProviderClaim["outcome"],
      epoch,
      idempotencyKey,
      providerObjectId: typeof data.providerObjectId === "string"
        ? data.providerObjectId
        : null,
      providerCheckoutId: typeof data.providerCheckoutId === "string"
        ? data.providerCheckoutId
        : null,
      providerReference: typeof data.providerReference === "string"
        ? data.providerReference
        : null,
    }
    : null;
}

function boundedExistingAttemptResponse(
  claim: RsvpProviderClaim,
  contributionId: string,
): Response | null {
  if (claim.outcome === "fresh_claim" || claim.outcome === "provider_unknown") {
    return null;
  }
  return jsonResponse({
    error: "contribution_in_progress",
    contributionId,
    providerState: claim.outcome === "existing_ready" ? "ready" : "in_progress",
  }, 202);
}

async function commitRsvpProviderAttempt(
  client: ReturnType<typeof serviceClient>,
  contributionId: string,
  epoch: number,
  providerObjectId: string | null,
  providerCheckoutId: string | null,
  providerReference: string | null,
  continuationFingerprint: string,
): Promise<boolean> {
  const { data, error } = await client.rpc(
    "issue_1930_commit_rsvp_provider_attempt",
    {
      p_contribution_id: contributionId,
      p_claimed_epoch: epoch,
      p_provider_object_id: providerObjectId,
      p_provider_checkout_id: providerCheckoutId,
      p_provider_reference: providerReference,
      p_continuation_fingerprint: continuationFingerprint,
    },
  );
  return error === null && data?.outcome === "ready";
}

async function markRsvpProviderUnknown(
  client: ReturnType<typeof serviceClient>,
  contributionId: string,
  epoch: number,
): Promise<void> {
  await client.rpc("issue_1930_mark_rsvp_provider_unknown", {
    p_contribution_id: contributionId,
    p_claimed_epoch: epoch,
  });
}


/**
 * Issue #3645 (18 Nov payments audit, item 7) — a NEW gift below the
 * provider's minimum charge is refused with the same code the host minimum
 * uses (`amount_below_min`), with the provider floor as `minCents` (the host
 * minimum already passed, so it is lower) and `reason: "provider_minimum"` to
 * tell the two apart. The buyer is charged exactly the typed amount
 * (organiser absorbs), so the typed amount IS what the provider sees.
 *
 * A retry of an EXISTING contribution row skips it: that row may already be
 * at the provider (`provider_unknown`), and its recovery path (Paystack
 * verify, Stripe's exact idempotency key) must stay reachable.
 *
 * Clients: Host / buyer web (`rsvpEvents.submitRsvpContribution`) and
 * Explorer (`ConsumerEventDetailScreen.handleChipIn`) read this body into
 * `@mingla/offering-rendering/chipInRefusal`, and the chip-in panel names
 * `minCents` (rounded up to a whole unit) in "Add at least …".
 */
function providerFloorRefusal(
  amountCents: number,
  currency: string,
  existingContribution: unknown,
): Response | null {
  if (existingContribution) return null;
  const floor = chargeBelowProviderMinimum(amountCents, currency);
  if (floor === null) return null;
  return jsonResponse(
    { error: "amount_below_min", minCents: floor, reason: "provider_minimum" },
    422,
  );
}

const CONTRIBUTION_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed" }, 405);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }

  const eventId = typeof body.eventId === "string" ? body.eventId : "";
  // Only a HINT. The persisted rsvp_id comes from resolveContributionRsvpId
  // below, which verifies it belongs to this event and this buyer.
  const claimedRsvpId = optionalTrimmed(body.rsvpId) ?? null;
  const amountCents = Number(body.amountCents);
  const guestName = optionalTrimmed(body.guestName) ?? null;
  const guestEmail = optionalTrimmed(body.guestEmail) ?? null;
  const callerIdempotencyKey = optionalTrimmed(body.callerIdempotencyKey);
  const surface: ContributionSurface = body.surface === "web"
    ? "web"
    : body.surface === "mobile-web"
    ? "mobile-web"
    : "native";

  if (!eventId) return jsonResponse({ error: "event_id_required" }, 400);
  // #4656 — malformed ids are named before any lookup (was a 404 by accident).
  if (!CONTRIBUTION_UUID_PATTERN.test(eventId)) {
    return jsonResponse({ error: "invalid_event_id" }, 400);
  }
  if (claimedRsvpId !== null && !CONTRIBUTION_UUID_PATTERN.test(claimedRsvpId)) {
    return jsonResponse({ error: "invalid_rsvp_id" }, 400);
  }
  if (!callerIdempotencyKey || callerIdempotencyKey.length > 120) {
    return jsonResponse({ error: "idempotency_key_required" }, 400);
  }
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    return jsonResponse({ error: "amount_invalid" }, 400);
  }

  // Optional JWT → user_id (else anon buyer). Anon buyers MUST give an email so
  // the contribution has a reachable identity + a Checkout receipt target.
  const userId = await userIdFromAuthHeader(req);
  if (userId === null && (guestEmail === null || !EMAIL_RE.test(guestEmail))) {
    return jsonResponse({ error: "guest_email_required" }, 400);
  }

  const supabase = serviceClient();

  // Read the event: must be a published RSVP with chip-in enabled.
  const { data: eventRow, error: eventErr } = await supabase
    .from("events")
    .select(
      "id, slug, event_type, brand_id, title, status, visibility, deleted_at, rsvp_contribution_enabled, rsvp_contribution_min_cents, brands(slug, name)",
    )
    .eq("id", eventId)
    .maybeSingle();
  if (eventErr || !eventRow) {
    return jsonResponse({ error: "event_not_found" }, 404);
  }
  if (eventRow.event_type !== "rsvp") {
    return jsonResponse({ error: "not_an_rsvp_event" }, 409);
  }
  if (
    eventRow.deleted_at !== null ||
    !["scheduled", "live"].includes(String(eventRow.status)) ||
    !["public", "hidden"].includes(String(eventRow.visibility))
  ) {
    return jsonResponse({ error: "checkout_unavailable" }, 409);
  }

  const { data: existingContribution } = await supabase
    .from("event_rsvp_contributions")
    .select(
      "id,status,provider,stripe_payment_intent_id,provider_attempt_state,user_id,guest_email,rsvp_id",
    )
    .eq("event_id", eventId)
    .eq("caller_idempotency_key", callerIdempotencyKey)
    .maybeSingle();
  // The unique key is (event_id, caller_idempotency_key), NOT a payer key.
  // Establish ownership before linking, returning row state, or either rail.
  if (
    existingContribution &&
    !contributionRetryBelongsToBuyer(existingContribution, userId, guestEmail)
  ) {
    return jsonResponse({ error: "contribution_retry_identity_mismatch" }, 409);
  }
  if (
    existingContribution &&
    existingContribution.status !== "pending" &&
    !(existingContribution.status === "failed" &&
      existingContribution.provider_attempt_state === "provider_unknown")
  ) {
    return jsonResponse({
      error: "contribution_already_submitted",
      contributionId: existingContribution.id,
    }, 409);
  }
  if (eventRow.rsvp_contribution_enabled !== true) {
    return jsonResponse({ error: "contribution_not_enabled" }, 409);
  }
  const minCents = typeof eventRow.rsvp_contribution_min_cents === "number"
    ? eventRow.rsvp_contribution_min_cents
    : null;
  if (minCents !== null && amountCents < minCents) {
    return jsonResponse({ error: "amount_below_min", minCents }, 422);
  }

  const brandId = String(eventRow.brand_id);

  // #1178 [ng-split-removal] — read the payout-hold cut-over stamp BEFORE the
  // readiness gate. A STAMPED brand (brands.payout_hold_cutover_at IS NOT NULL)
  // settles chip-ins 100% to Mingla main for later event-anchored release
  // (#1177) instead of splitting to the organiser subaccount at charge time, and
  // is admitted through the readiness gates even without a subaccount. Read-only
  // PK lookup. Issue #3645: a failed read refuses (retryable) instead of
  // guessing "unstamped" — the guess split a stamped brand's chip-in at charge
  // time and the payout sweep then paid the organiser again.
  const cutoverStamp = await readBrandPayoutHoldStamp(
    supabase,
    brandId,
    "rsvp-contribution-create",
  );
  if (!cutoverStamp.ok) {
    return jsonResponse(
      { error: PAYOUT_HOLD_UNREADABLE_ERROR },
      PAYOUT_HOLD_UNREADABLE_STATUS,
    );
  }
  const isCutover = cutoverStamp.isCutover;

  // PROVIDER-AWARE readiness gate (fail-close). Reuses pg_brand_can_collect (the
  // same predicate the publish gate uses) — Stripe charges_enabled OR Paystack
  // subaccount. A Paystack brand is NOT blocked by the Stripe-only predicate.
  const { data: canCollect, error: canCollectErr } = await supabase.rpc(
    "pg_brand_can_collect",
    { p_brand_id: brandId },
  );
  if (canCollectErr) {
    console.error(
      "[rsvp-contribution-create] pg_brand_can_collect failed",
      canCollectErr,
    );
    return jsonResponse({ error: "readiness_check_failed" }, 500);
  }
  // #1178 — a STAMPED (cut-over) brand is admitted even if pg_brand_can_collect
  // is false (e.g. no subaccount); it settles to Mingla main. The shared
  // predicate itself is untouched (still governs the publish path).
  if (canCollect !== true && !isCutover) {
    return jsonResponse({ error: "brand_cannot_collect" }, 409);
  }

  // Resolve the brand pricing/provider inputs (the SAME resolver the ticket path
  // uses — provider, connected account, currency, region, take-rate).
  const { data: pricingRows, error: pricingError } = await supabase.rpc(
    "resolve_event_pricing_inputs",
    { p_event_id: eventId },
  );
  if (pricingError || !Array.isArray(pricingRows) || pricingRows.length === 0) {
    console.error(
      "[rsvp-contribution-create] resolve_event_pricing_inputs failed",
      pricingError,
    );
    return jsonResponse({ error: "pricing_config_unavailable" }, 409);
  }
  const pricing = pricingRows[0] as {
    pricing_region: string | null;
    pricing_currency: string | null;
    effective_take_rate_bps: number;
    take_rate_source: "brand_override" | "platform_default";
    stripe_account_id: string | null;
    payment_provider: string | null;
    payment_country: string | null;
    paystack_subaccount_code: string | null;
  };

  const routing = resolveProviderRouting({
    payment_provider: pricing.payment_provider,
    payment_country: pricing.payment_country,
    pricing_currency: pricing.pricing_currency,
  });

  const brandName = ((): string => {
    const joined = (eventRow as Record<string, unknown>).brands as
      | { name?: string | null; slug?: string | null }
      | Array<{ name?: string | null; slug?: string | null }>
      | null;
    const row = Array.isArray(joined) ? joined[0] ?? null : joined;
    return typeof row?.name === "string" && row.name.length > 0
      ? row.name
      : "the host";
  })();

  // ORCH-1295 [chip-in-post-payment-polish] — the brand's URL slug for the web
  // return route `/e/{brandSlug}/{eventSlug}` (BUG 1: ORCH-1291 dropped it). Same
  // object-or-array normalization as brandName above (the `brands(slug, name)`
  // embed at the select). null → the web arm fails closed (never a partial path).
  const brandSlug = ((): string | null => {
    const joined = (eventRow as Record<string, unknown>).brands as
      | { name?: string | null; slug?: string | null }
      | Array<{ name?: string | null; slug?: string | null }>
      | null;
    const row = Array.isArray(joined) ? joined[0] ?? null : joined;
    return typeof row?.slug === "string" && row.slug.length > 0
      ? row.slug
      : null;
  })();

  const contributionId = existingContribution?.id ?? crypto.randomUUID();

  // Link the chip-in to the buyer's RSVP on this event. Before this, the raw
  // body.rsvpId was persisted and no caller sent one, so every contribution
  // was written with rsvp_id NULL: the host guest console could not attach it
  // (or its refund control) to the guest. Exactly-one match or stay unlinked;
  // a failed lookup never blocks the chip-in.
  const rsvpLink = await resolveContributionRsvpId(
    supabaseRsvpLinkReader(supabase),
    {
      eventId,
      userId,
      // A same-account retry may supply a changed email. It must not redirect
      // the original payer's link-guest fallback to that replacement identity.
      guestEmail: existingContribution
        ? existingContribution.guest_email
        : guestEmail,
      claimedRsvpId,
    },
  );
  const rsvpId = rsvpLink.rsvpId;
  console.info(JSON.stringify({
    event: "rsvp_contribution_rsvp_link",
    contributionId,
    linked: rsvpId !== null,
    source: rsvpLink.source,
    claimRejected: rsvpLink.claimRejected,
  }));
  // A retried pending row written before the link existed gets it now. Only
  // ever fills a NULL; never re-points an existing link.
  if (existingContribution && rsvpId !== null) {
    let linkUpdate = supabase
      .from("event_rsvp_contributions")
      .update({ rsvp_id: rsvpId })
      .eq("id", contributionId)
      .eq("event_id", eventId)
      .is("rsvp_id", null);
    // Keep the original identity check true at write time as well: a concurrent
    // account deletion/identity change must not acquire this stale link.
    linkUpdate = existingContribution.user_id === null
      ? linkUpdate.is("user_id", null)
      : linkUpdate.eq("user_id", existingContribution.user_id);
    linkUpdate = existingContribution.guest_email === null
      ? linkUpdate.is("guest_email", null)
      : linkUpdate.eq("guest_email", existingContribution.guest_email);
    const { error: linkErr } = await linkUpdate;
    if (linkErr) {
      console.warn(
        "[rsvp-contribution-create] rsvp link on retry failed (non-fatal)",
        linkErr.message,
      );
    }
  }

  // WYSIWYG gift — FORCE organiser-absorbs regardless of the brand's ticket
  // switches (SPEC §10 Q-B): the buyer is charged EXACTLY the typed amount.
  const switches: PricingSwitches = {
    pass_tax: false,
    pass_mingla_fee: false,
    pass_service_fee: false,
  };

  // =====================================================================
  // PAYSTACK ARM (NGN) — mirrors ticket-checkout-create's Paystack arm.
  // =====================================================================
  if (routing.provider === "paystack") {
    // #2050: old native binaries cannot safely complete the retired Business
    // callback. Fail before persisting a contribution or calling Paystack.
    if (surface === "native" && body.returnContract !== "host_v1") {
      return jsonResponse(
        { error: "upgrade_required", requiredReturnContract: "host_v1" },
        426,
      );
    }
    const psCurrency = (routing.currency || "NGN").toUpperCase();
    if (psCurrency !== "NGN") {
      return jsonResponse({ error: "paystack_currency_must_be_ngn" }, 409);
    }
    // Issue #3645 (audit item 7): refuse a gift the provider cannot charge
    // before any row is written or Paystack is called.
    const psFloor = providerFloorRefusal(
      amountCents,
      psCurrency,
      existingContribution,
    );
    if (psFloor) return psFloor;
    // #1178 [ng-split-removal] — a STAMPED brand needs no subaccount (settles to
    // Mingla main). An UNSTAMPED brand still requires one (byte-identical 409).
    if (!isCutover && !pricing.paystack_subaccount_code) {
      return jsonResponse({ error: "brand_cannot_collect" }, 409);
    }

    const engineInput: ComputeAllInInput = {
      baseCents: amountCents, // engine works in minor units; NGN minor = kobo
      switches,
      region: "NG",
      currency: "NGN",
      effectiveTakeRateBps: pricing.effective_take_rate_bps,
      takeRateSource: pricing.take_rate_source,
      serviceFeeBps: MINGLA_SERVICE_FEE_BPS,
    };
    const subtotal = computeBuyerSubtotal(engineInput);
    // GIFT: NO VAT — taxCents=0 (SPEC §10 Q-A). buyerTotal == amount (absorbed).
    const breakdown: PricingBreakdown = buildPricingBreakdown({
      input: engineInput,
      amountTotalCents: subtotal.buyerSubtotalCents,
      taxCents: 0,
      taxBasis: "voluntary_contribution",
      stripeTaxCalculationId: null,
    });
    // #3645 flat 4.5%: application fee = take-rate + service fee (engine).
    const applicationFeeCents = breakdown.application_fee_amount_cents;
    const buyerTotalCents = breakdown.buyer_total_cents;

    // Unique reference — persisted in stripe_payment_intent_id (UNIQUE) BEFORE
    // calling Paystack (idempotency + retry safety; a retry mints a fresh ref).
    const reference = `mingla_contrib_${contributionId.replaceAll("-", "")}`;

    if (!existingContribution) {
      const { error: insertErr } = await supabase
        .from("event_rsvp_contributions")
        .insert({
          id: contributionId,
          event_id: eventId,
          rsvp_id: rsvpId,
          brand_id: brandId,
          user_id: userId,
          guest_name: guestName,
          guest_email: guestEmail,
          provider: "paystack",
          currency: "NGN",
          amount_cents: amountCents,
          buyer_total_cents: buyerTotalCents,
          application_fee_amount_cents: applicationFeeCents,
          pricing_breakdown: breakdown,
          status: "pending",
          caller_idempotency_key: callerIdempotencyKey,
          stripe_payment_intent_id: reference,
        });
      if (insertErr) {
        console.error(
          "[rsvp-contribution-create] paystack contribution insert failed",
          insertErr,
        );
        return jsonResponse({ error: "contribution_persist_failed" }, 500);
      }
    }
    const paystackClaim = await claimRsvpProviderAttempt(
      supabase,
      contributionId,
      eventId,
      "paystack_redirect",
      `paystack_redirect:${eventId}:${buyerTotalCents}:NGN`,
    );
    if (paystackClaim === null) {
      return jsonResponse({ error: "checkout_unavailable" }, 409);
    }
    const existingAttempt = boundedExistingAttemptResponse(
      paystackClaim,
      contributionId,
    );
    if (existingAttempt !== null) return existingAttempt;

    if (paystackClaim.outcome === "provider_unknown") {
      try {
        const verified = await paystackVerifyTransaction(reference);
        if (String(verified.reference ?? "") !== reference) {
          throw new Error("paystack_reference_mismatch");
        }
        const adopted = await commitRsvpProviderAttempt(
          supabase,
          contributionId,
          paystackClaim.epoch,
          null,
          null,
          reference,
          `paystack_reference:${reference}`,
        );
        if (!adopted) {
          return jsonResponse({ error: "checkout_unavailable" }, 409);
        }
        return jsonResponse({
          error: "contribution_in_progress",
          contributionId,
          providerState: "ready",
        }, 202);
      } catch (verifyError) {
        console.warn(
          "[rsvp-contribution-create] exact Paystack recovery remains unknown",
          verifyError instanceof Error
            ? verifyError.message
            : "provider_unknown",
        );
        return jsonResponse({
          error: "provider_outcome_unknown",
          contributionId,
        }, 202);
      }
    }

    const eventSlug =
      typeof eventRow.slug === "string" && eventRow.slug.length > 0
        ? eventRow.slug
        : eventId;
    const callbackUrl = buildContributionPaystackReturnUrl(
      PRODUCTION_BUSINESS_WEB_ORIGIN,
      brandSlug,
      eventSlug,
      contributionId,
    );
    if (callbackUrl === null) {
      await supabase.from("event_rsvp_contributions")
        .update({ status: "failed", updated_at: new Date().toISOString() })
        .eq("id", contributionId);
      return jsonResponse({ error: "brand_slug_unavailable" }, 500);
    }

    let init: {
      authorization_url: string;
      reference: string;
      access_code: string;
    };
    try {
      if (
        !await contributionStillAuthorized(supabase, contributionId, eventId)
      ) {
        return jsonResponse({ error: "checkout_unavailable" }, 409);
      }
      init = await paystackInitializeTransaction({
        email: guestEmail ?? `${contributionId}@guest.usemingla.com`,
        amountSubunits: buyerTotalCents, // already kobo (minor units)
        currency: "NGN",
        reference,
        callbackUrl,
        channels: paystackChannelsForCountry("NG"),
        metadata: {
          mingla_purpose: "rsvp_contribution",
          contribution_id: contributionId,
          mingla_event_id: eventId,
        },
        // #1178 [ng-split-removal] — split to the brand's subaccount ONLY for an
        // UNSTAMPED brand; Mingla's cut rides as the flat transaction_charge
        // (kobo) and bearer:'subaccount' → the organiser absorbs Paystack's fee
        // (WYSIWYG gift — SPEC §10 Q-B). A STAMPED (cut-over) brand omits all
        // split fields → full settle to Mingla main (Mingla's main balance then
        // bears Paystack's fee; later organiser payout is owned by #1177). The
        // buyer `amountSubunits` is unchanged either way.
        ...paystackContributionSplitFields(
          isCutover,
          pricing.paystack_subaccount_code,
          applicationFeeCents,
        ),
      });
    } catch (err) {
      await markRsvpProviderUnknown(
        supabase,
        contributionId,
        paystackClaim.epoch,
      );
      console.error(
        "[rsvp-contribution-create] paystack initialize failed",
        String((err as Error)?.message ?? err),
      );
      return jsonResponse({
        error: "provider_outcome_unknown",
        contributionId,
      }, 202);
    }

    const paystackCommitted = await commitRsvpProviderAttempt(
      supabase,
      contributionId,
      paystackClaim.epoch,
      null,
      null,
      init.reference,
      `paystack_reference:${init.reference}`,
    );
    if (!paystackCommitted) {
      return jsonResponse({ error: "checkout_unavailable" }, 409);
    }

    return jsonResponse({
      kind: "requires_paystack_redirect",
      contributionId,
      authorizationUrl: init.authorization_url,
      returnUrl: callbackUrl,
      reference: init.reference,
      amountCents,
      buyerTotalCents,
      currency: "NGN",
      pricingBreakdown: breakdown,
    });
  }

  // =====================================================================
  // STRIPE ARM (Connect direct-charge) — mirrors ticket-checkout-create.
  // =====================================================================
  const stripeAccountId = typeof pricing.stripe_account_id === "string" &&
      pricing.stripe_account_id.length > 0
    ? pricing.stripe_account_id
    : null;
  if (!stripeAccountId) {
    return jsonResponse({ error: "brand_cannot_collect" }, 409);
  }

  const region: PricingRegion = STRIPE_REGIONS.includes(
      (pricing.pricing_region ?? "GB") as PricingRegion,
    )
    ? (pricing.pricing_region as PricingRegion)
    : "GB"; // display-only; taxCents=0 for a gift so behaviour is inert.
  // issue #1014 — NEVER fabricate a charge currency. An unresolvable
  // pricing_currency on the Stripe leg fails close with a 409 (the shared
  // RsvpOfferingBody guest panel maps it to its existing "couldn't start"
  // error state). Near-unreachable post-NGN-stamp (pg_brand_can_collect ⇒
  // SCA-synced currency or NGN), but this kills the last USD fabrication.
  if (
    typeof pricing.pricing_currency !== "string" ||
    pricing.pricing_currency.trim().length === 0
  ) {
    return jsonResponse({ error: "brand_currency_unresolved" }, 409);
  }
  const currency = pricing.pricing_currency.toUpperCase();
  const currencyLower = currency.toLowerCase();
  // Issue #3645 (audit item 7): same refusal on the Stripe leg, before any
  // row is written or a Checkout Session / PaymentIntent is created.
  const stripeFloor = providerFloorRefusal(
    amountCents,
    currency,
    existingContribution,
  );
  if (stripeFloor) return stripeFloor;

  const engineInput: ComputeAllInInput = {
    baseCents: amountCents,
    switches,
    region,
    currency,
    effectiveTakeRateBps: pricing.effective_take_rate_bps,
    takeRateSource: pricing.take_rate_source,
    serviceFeeBps: MINGLA_SERVICE_FEE_BPS,
  };
  const subtotal = computeBuyerSubtotal(engineInput);
  // GIFT: NO Stripe Tax round-trip — taxCents=0, buyerTotal == amount (SPEC Q-A).
  const breakdown: PricingBreakdown = buildPricingBreakdown({
    input: engineInput,
    amountTotalCents: subtotal.buyerSubtotalCents,
    taxCents: 0,
    taxBasis: "voluntary_contribution",
    stripeTaxCalculationId: null,
  });
  // #3645 flat 4.5%: application fee = take-rate + service fee (engine).
  const applicationFeeCents = breakdown.application_fee_amount_cents;
  const buyerTotalCents = breakdown.buyer_total_cents;

  // Persist the pending row BEFORE charging (the PI id fills stripe_payment_intent_id).
  if (!existingContribution) {
    const { error: insertErr } = await supabase
      .from("event_rsvp_contributions")
      .insert({
        id: contributionId,
        event_id: eventId,
        rsvp_id: rsvpId,
        brand_id: brandId,
        user_id: userId,
        guest_name: guestName,
        guest_email: guestEmail,
        provider: "stripe",
        currency,
        amount_cents: amountCents,
        buyer_total_cents: buyerTotalCents,
        application_fee_amount_cents: applicationFeeCents,
        pricing_breakdown: breakdown,
        status: "pending",
        caller_idempotency_key: callerIdempotencyKey,
      });
    if (insertErr) {
      console.error(
        "[rsvp-contribution-create] stripe contribution insert failed",
        insertErr,
      );
      return jsonResponse({ error: "contribution_persist_failed" }, 500);
    }
  }

  const metadata = {
    mingla_purpose: "rsvp_contribution",
    contribution_id: contributionId,
    mingla_event_id: eventId,
  };

  // WEB / MOBILE-WEB → hosted Stripe Checkout (redirect). NO automatic_tax — a
  // contribution is a zero-tax gift (SPEC §10 Q-A). unit_amount = the gift.
  if (surface === "web" || surface === "mobile-web") {
    const stripeWebClaim = await claimRsvpProviderAttempt(
      supabase,
      contributionId,
      eventId,
      "stripe_checkout",
      `stripe_checkout:${eventId}:${buyerTotalCents}:${currencyLower}`,
    );
    if (stripeWebClaim === null) {
      return jsonResponse({ error: "checkout_unavailable" }, 409);
    }
    const existingAttempt = boundedExistingAttemptResponse(
      stripeWebClaim,
      contributionId,
    );
    if (existingAttempt !== null) return existingAttempt;
    const eventName =
      typeof eventRow.title === "string" && eventRow.title.length > 0
        ? eventRow.title
        : "this event";
    let successUrl: string;
    let cancelUrl: string;
    if (surface === "web") {
      // ISSUE-927: BUSINESS_WEB_ORIGIN is the canonical secret; the old name
      // is a fallback so its deletion is safely decoupled (same digest).
      const baseUrl = Deno.env.get("BUSINESS_WEB_ORIGIN") ??
        Deno.env.get("MINGLA_PUBLIC_WEB_BASE_URL");
      if (!baseUrl || !/^https:\/\/[^\s]+$/.test(baseUrl)) {
        return jsonResponse({ error: "web_base_url_missing" }, 500);
      }
      // ORCH-1295 [chip-in-post-payment-polish] — BUG 1: build the return URLs as
      // `/e/{brandSlug}/{eventSlug}` (ORCH-1291 dropped brandSlug → dead page).
      // Fail closed if brandSlug is missing rather than strand the guest on a URL
      // with a missing path segment (the pending row is marked failed first).
      const eventSlug =
        typeof eventRow.slug === "string" && eventRow.slug.length > 0
          ? eventRow.slug
          : eventId;
      const returnUrls = buildContributionWebReturnUrls(
        baseUrl,
        brandSlug,
        eventSlug,
      );
      if (returnUrls === null) {
        console.error(
          "[rsvp-contribution-create] cannot build web return URL — brandSlug missing",
          { eventId, brandId },
        );
        await supabase
          .from("event_rsvp_contributions")
          .update({ status: "failed", updated_at: new Date().toISOString() })
          .eq("id", contributionId);
        return jsonResponse({ error: "brand_slug_unavailable" }, 500);
      }
      successUrl = returnUrls.successUrl;
      cancelUrl = returnUrls.cancelUrl;
    } else {
      successUrl =
        `mingla-business://checkout/return?contribution=paid&contrib=${contributionId}`;
      cancelUrl =
        `mingla-business://checkout/return?contribution=cancel&contrib=${contributionId}`;
    }

    let stripeWeb: ReturnType<typeof stripeTicketCheckout>;
    let checkoutSession: { id: string; url: string | null };
    try {
      stripeWeb = stripeTicketCheckout();
      if (
        !await contributionStillAuthorized(supabase, contributionId, eventId)
      ) {
        return jsonResponse({ error: "checkout_unavailable" }, 409);
      }
      const piData: Record<string, unknown> = {
        metadata,
        statement_descriptor_suffix: "MINGLA",
      };
      if (applicationFeeCents > 0) {
        piData.application_fee_amount = applicationFeeCents;
      }
      // @ts-ignore -- Stripe SDK namespace is runtime-provided in Deno.
      // Replaying an exact provider_unknown attempt uses the identical
      // Stripe idempotency key. Stripe returns the original Checkout Session
      // when it accepted the lost request; a second logical key is forbidden.
      checkoutSession = await stripeWeb.checkout.sessions.create(
        {
          mode: "payment",
          currency: currencyLower,
          line_items: [
            {
              price_data: {
                currency: currencyLower,
                unit_amount: buyerTotalCents,
                product_data: { name: `Contribution — ${eventName}` },
              },
              quantity: 1,
            },
          ],
          payment_intent_data: piData,
          // A gift is NOT a taxed sale → automatic_tax intentionally OMITTED.
          ...(guestEmail !== null ? { customer_email: guestEmail } : {}),
          success_url: successUrl,
          cancel_url: cancelUrl,
          metadata,
        },
        {
          idempotencyKey: stripeWebClaim.idempotencyKey,
          stripeAccount: stripeAccountId,
        },
      );
    } catch (err) {
      await markRsvpProviderUnknown(
        supabase,
        contributionId,
        stripeWebClaim.epoch,
      );
      const failure = classifyStripeCheckoutSessionCreateFailure(err);
      console.error(
        "[rsvp-contribution-create] checkout session create failed",
        failure.detail,
      );
      return jsonResponse({
        error: "provider_outcome_unknown",
        contributionId,
        detail: failure.detail,
      }, 202);
    }

    if (!checkoutSession.url) {
      return jsonResponse({ error: "checkout_session_url_missing" }, 502);
    }
    await supabase
      .from("event_rsvp_contributions")
      .update({
        stripe_payment_intent_id: checkoutSession.id,
        updated_at: new Date().toISOString(),
      })
      .eq("id", contributionId);

    const stripeWebCommitted = await commitRsvpProviderAttempt(
      supabase,
      contributionId,
      stripeWebClaim.epoch,
      null,
      checkoutSession.id,
      null,
      `stripe_checkout:${checkoutSession.id}`,
    );
    if (!stripeWebCommitted) {
      try {
        await stripeWeb.checkout.sessions.expire(
          checkoutSession.id,
          {},
          {
            stripeAccount: stripeAccountId,
            idempotencyKey: `${stripeWebClaim.idempotencyKey}:expire`,
          },
        );
      } catch {
        // Durable revocation outbox owns provider reconciliation.
      }
      return jsonResponse({ error: "checkout_unavailable" }, 409);
    }

    return jsonResponse({
      kind: "requires_web_redirect",
      contributionId,
      hostedCheckoutUrl: checkoutSession.url,
      amountCents,
      buyerTotalCents,
      currency,
    });
  }

  // NATIVE → PaymentIntent + Stripe RN PaymentSheet (guest mode; a gift needs no
  // saved Customer). Direct-charge: application_fee_amount + Stripe-Account header.
  const stripeNativeClaim = await claimRsvpProviderAttempt(
    supabase,
    contributionId,
    eventId,
    "stripe_native",
    `stripe_native:${eventId}:${buyerTotalCents}:${currencyLower}`,
  );
  if (stripeNativeClaim === null) {
    return jsonResponse({ error: "checkout_unavailable" }, 409);
  }
  const existingAttempt = boundedExistingAttemptResponse(
    stripeNativeClaim,
    contributionId,
  );
  if (existingAttempt !== null) return existingAttempt;
  let paymentIntent: { id: string; client_secret?: string | null };
  let stripe: ReturnType<typeof stripeTicketCheckout> | null = null;
  try {
    stripe = stripeTicketCheckout();
    if (!await contributionStillAuthorized(supabase, contributionId, eventId)) {
      return jsonResponse({ error: "checkout_unavailable" }, 409);
    }
    const piCreateBody: Record<string, unknown> = {
      amount: buyerTotalCents,
      currency: currencyLower,
      payment_method_types: [...getPaymentMethodTypes()],
      metadata,
    };
    if (applicationFeeCents > 0) {
      piCreateBody.application_fee_amount = applicationFeeCents;
    }
    // @ts-ignore -- Stripe SDK namespace is runtime-provided in Deno.
    // Exact-key replay recovers an accepted-but-lost PaymentIntent without
    // creating a second logical provider attempt.
    paymentIntent = await stripe.paymentIntents.create(
      piCreateBody,
      {
        idempotencyKey: stripeNativeClaim.idempotencyKey,
        stripeAccount: stripeAccountId,
      },
    );
  } catch (err) {
    await markRsvpProviderUnknown(
      supabase,
      contributionId,
      stripeNativeClaim.epoch,
    );
    const failure = classifyStripePaymentIntentCreateFailure(err);
    console.error(
      "[rsvp-contribution-create] payment intent create failed",
      failure.detail,
    );
    return jsonResponse({
      error: "provider_outcome_unknown",
      contributionId,
      detail: failure.detail,
    }, 202);
  }

  const clientSecret = String(paymentIntent.client_secret ?? "");
  const { error: persistErr } = await supabase
    .from("event_rsvp_contributions")
    .update({
      stripe_payment_intent_id: paymentIntent.id,
      updated_at: new Date().toISOString(),
    })
    .eq("id", contributionId);
  if (persistErr) {
    console.error("[rsvp-contribution-create] PI persist failed", persistErr);
    if (stripe !== null) {
      try {
        await cancelPaymentIntentIfClientAvailable(stripe, paymentIntent.id);
      } catch (cancelError) {
        console.error(
          "[rsvp-contribution-create] PI cancel failed",
          cancelError,
        );
      }
    }
    return jsonResponse({ error: "payment_session_persist_failed" }, 500);
  }

  const stripeNativeCommitted = await commitRsvpProviderAttempt(
    supabase,
    contributionId,
    stripeNativeClaim.epoch,
    paymentIntent.id,
    null,
    null,
    `stripe_payment_intent:${paymentIntent.id}`,
  );
  if (!stripeNativeCommitted) {
    if (stripe !== null) {
      try {
        await stripe.paymentIntents.cancel(paymentIntent.id, {}, {
          stripeAccount: stripeAccountId,
          idempotencyKey: `${stripeNativeClaim.idempotencyKey}:cancel`,
        });
      } catch {
        // Durable revocation outbox owns provider reconciliation.
      }
    }
    return jsonResponse({ error: "checkout_unavailable" }, 409);
  }

  return jsonResponse({
    kind: "requires_native_payment",
    contributionId,
    clientSecret,
    paymentIntentId: paymentIntent.id,
    stripeAccountId,
    publishableKey: resolvePublishableKey(),
    amountCents,
    buyerTotalCents,
    currency,
    brandName,
    pricingBreakdown: breakdown,
  });
});
