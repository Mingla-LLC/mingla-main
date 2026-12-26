// Issue #4271 — door-tap-intent. Tap to Pay at the door.
//
// create:   the server prices the sale (same engine as online checkout) and
//           creates a card_present PaymentIntent as a direct charge on the
//           brand's connected account, with Mingla's flat fee as
//           application_fee_amount. Idempotent on clientRequestId.
//             https://docs.stripe.com/terminal/payments/collect-card-payment
//             (payment_method_types must include card_present; capture_method
//             automatic authorizes and captures in one step)
// complete: the server retrieves the PaymentIntent from Stripe and records the
//           sale only when Stripe says it succeeded (biz_door_tap_record).
//           stripe-webhook payment_intent.succeeded with metadata
//           mingla_door_tap backstops a lost `complete`.
//
// verify_jwt = false at the gateway; the bearer is verified in code and the
// caller must be allowed to take door money for the event.
//
// #4490 spec 08 O2 — scope "till": the same native flow pays a Till payment.
// venue-till `pay_tap_start` makes the pending payment and its carrier venue
// order (priced by the server); create here starts the card_present
// PaymentIntent for the carrier's total (direct charge on the connected
// account, automatic capture, application fee = the carrier's Mingla fees),
// metadata mingla_venue_order_id = carrier so the venue-order webhook also
// finds it. complete records it through issue_4490_till_tap_record (the
// finalizer's amount gate); the webhook for the same PaymentIntent then
// answers "replayed". Idempotency keys till_tap:<clientRequestId>,
// till_tap_cancel:<clientRequestId>, till_tap_sweep_cancel:<intentId>.
// Event scope is unchanged.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { wrapEdgeHandler } from "../_shared/structuredLog.ts";
import {
  jsonResponse,
  serviceClient,
  ticketCorsHeaders,
  userIdFromAuthHeader,
} from "../_shared/ticketCheckout.ts";
import { stripeTicketCheckout } from "../_shared/stripe.ts";
import { resolveBuyerPhone } from "../_shared/buyerPhone.ts";
import {
  canTakeBrandDoorPayment,
  canTakeDoorPayment,
  holdDoorTapFree,
  loadDoorPricing,
  quoteDoorSale,
  tapToPayReleased,
} from "../_shared/doorPayServer.ts";
import {
  ensureBrandTerminalLocation,
  ensureTerminalLocation,
  loadBrandTapContext,
  loadTapContext,
  tapContextStatus,
  terminalAddressFor,
} from "../_shared/doorTerminal.ts";
import { doorErrorFromDb, isUuid } from "../_shared/doorPay.ts";
import {
  handleTillCancel,
  handleTillComplete,
  handleTillCreate,
  handleTillLocation,
  handleTillSeen,
  sweepTillUnfinished,
} from "./tillScope.ts";
import { dispatchNotification } from "../_shared/stripeEdgeAuth.ts";

export interface DoorTapIntentDeps {
  // deno-lint-ignore no-explicit-any
  serviceClient: () => any;
  userIdFromAuthHeader: (req: Request) => Promise<string | null>;
  // deno-lint-ignore no-explicit-any
  stripe: () => any;
  /** Test seam: the sweep's bearer. */
  serviceRoleKey?: () => string | undefined;
  /** Test seam: the host's push. */
  notify?: typeof dispatchNotification;
}

const defaultDeps: DoorTapIntentDeps = {
  serviceClient,
  userIdFromAuthHeader,
  stripe: stripeTicketCheckout,
};

type Body = Record<string, unknown>;

/** Longest buyer name a door sale keeps (biz_door_sale_record's rule). */
export const DOOR_BUYER_NAME_MAX = 120;

/**
 * True when the text holds U+0000 or a lone UTF-16 surrogate (a high surrogate
 * not followed by a low one, or a low one not preceded by a high one). Postgres
 * text cannot store either, so PostgREST fails converting the JSON and the
 * request would be a 500 that echoes part of the value in the database logs.
 * Valid pairs (emoji and other astral characters) pass.
 */
function hasUnstorableText(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit === 0) return true;
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : -1;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i++; // a valid pair: skip its low half
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return true;
    }
  }
  return false;
}

/**
 * The host-typed buyer name for a tap, by the cash door sale's rule: trimmed,
 * empty or missing is none, at most 120 characters. Anything that is not a
 * string, or that holds U+0000 or a lone surrogate, is refused. Never logged.
 */
export function doorTapBuyerName(
  raw: unknown,
): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (hasUnstorableText(trimmed)) return { ok: false };
  if (Array.from(trimmed).length > DOOR_BUYER_NAME_MAX) return { ok: false };
  return { ok: true, value: trimmed };
}

// deno-lint-ignore no-explicit-any
type Client = any;

/**
 * #3281 — whether this sale's date or event was cancelled after the tap was
 * priced. "unknown" when the database can't say: the caller then neither charges
 * nor cancels anything.
 */
async function doorSaleClosed(
  supabase: Client,
  eventId: string,
  eventDateId: string | null,
): Promise<"open" | "date" | "event" | "unknown"> {
  const { data, error } = await supabase.rpc("issue_3281_door_sale_closed", {
    p_event_id: eventId,
    p_event_date_id: eventDateId,
  });
  if (error) {
    console.error("[door-tap-intent] sale closed check failed", error.message);
    return "unknown";
  }
  return data === null || data === undefined ? "open" : data === "date" ? "date" : "event";
}

/**
 * A new key each minute. Stripe answers a repeated key with the first saved
 * result, a failure included, for at least 24 hours: with one fixed key a single
 * bad answer would leave the payment chargeable however often we retried.
 * Cancelling twice moves no money, and callers read the payment first.
 */
const stopKey = (intentId: string): string =>
  `door_tap_sweep_cancel:${intentId}:${Math.floor(Date.now() / 60_000)}`;

/**
 * Stops a tap whose sale is closed and answers why, never with the client
 * secret. Null when Stripe already has the money or is moving it: the caller
 * goes on, so the payment is recorded. A cancel Stripe refuses leaves the row
 * `created`, and the sweep tries again.
 */
async function refuseClosedSale(
  supabase: Client,
  // deno-lint-ignore no-explicit-any
  stripe: any,
  closed: "date" | "event",
  // deno-lint-ignore no-explicit-any
  pi: any,
  intent: { id: string; stripeAccountId: string },
): Promise<Response | null> {
  if (pi?.status === "succeeded" || pi?.status === "processing") return null;
  try {
    if (pi?.status !== "canceled") {
      // @ts-ignore -- Stripe SDK namespace is runtime-provided in Deno.
      await stripe.paymentIntents.cancel(pi.id, {}, {
        stripeAccount: intent.stripeAccountId,
        idempotencyKey: stopKey(intent.id),
      });
    }
    const { error } = await supabase.from("door_tap_intents")
      .update({ status: "cancelled", updated_at: new Date().toISOString() })
      .eq("id", intent.id)
      .is("order_id", null);
    if (error) throw new Error(error.message);
  } catch (stopError) {
    console.error(
      "[door-tap-intent] closed sale not stopped yet; the sweep retries",
      intent.id,
      stopError instanceof Error ? stopError.message : "unknown",
    );
  }
  return jsonResponse(
    { error: closed === "date" ? "ticket_not_valid_on_chosen_days" : "door_event_unavailable" },
    400,
  );
}

async function handleCreate(
  body: Body,
  actorId: string,
  deps: DoorTapIntentDeps,
): Promise<Response> {
  const eventId = body.eventId;
  const eventDateId = body.eventDateId ?? null;
  const clientRequestId = body.clientRequestId;
  if (
    !isUuid(eventId) || !isUuid(clientRequestId) ||
    (eventDateId !== null && !isUuid(eventDateId))
  ) {
    return jsonResponse({ error: "invalid_lines" }, 400);
  }
  let buyerPhone: string | null = null;
  if (typeof body.buyerPhone === "string" && body.buyerPhone.trim() !== "") {
    const phone = resolveBuyerPhone(body.buyerPhone, body.phoneCountryIso);
    if (phone.e164 === null || phone.legacyNanpGuess) {
      return jsonResponse({ error: "buyer_phone_invalid", message: phone.message }, 400);
    }
    buyerPhone = phone.e164;
  }
  const name = doorTapBuyerName(body.buyerName);
  if (!name.ok) return jsonResponse({ error: "buyer_name_invalid" }, 400);
  const buyerName = name.value;
  const supabase = deps.serviceClient();
  if (!(await canTakeDoorPayment(supabase, eventId, actorId))) {
    return jsonResponse({ error: "door_access_denied" }, 400);
  }
  const tap = await loadTapContext(supabase, eventId);
  if (!tap.ok) return jsonResponse({ error: tap.error }, tapContextStatus(tap.error));
  if (!(await tapToPayReleased(supabase, tap.brandId, body.platform))) {
    return jsonResponse({ error: "tap_not_available", reason: "not_released" }, 400);
  }
  const stripe = deps.stripe();

  // Replay: same clientRequestId, same PaymentIntent (never a second charge).
  const { data: existing } = await supabase
    .from("door_tap_intents")
    .select(
      "id, event_date_id, stripe_payment_intent_id, stripe_account_id, stripe_location_id, total_cents, currency, fee_cents, subtotal_cents",
    )
    .eq("event_id", eventId)
    .eq("client_request_id", clientRequestId)
    .maybeSingle();
  if (existing?.stripe_payment_intent_id) {
    // orch-strict-grep-allow stripe-no-idempotency-key — read-only retrieve (GET; no mutation to dedupe)
    // @ts-ignore -- Stripe SDK namespace is runtime-provided in Deno.
    const pi = await stripe.paymentIntents.retrieve(
      existing.stripe_payment_intent_id,
      {},
      { stripeAccount: existing.stripe_account_id },
    );
    // #3281: the date or event may have been cancelled since the first call.
    const closed = await doorSaleClosed(supabase, eventId, existing.event_date_id ?? null);
    if (closed === "unknown") return jsonResponse({ error: "server_error" }, 500);
    if (closed !== "open") {
      const refused = await refuseClosedSale(supabase, stripe, closed, pi, {
        id: existing.id,
        stripeAccountId: existing.stripe_account_id,
      });
      if (refused !== null) return refused;
    }
    return jsonResponse({
      paymentIntentId: pi.id,
      clientSecret: pi.client_secret,
      totalCents: existing.total_cents,
      subtotalCents: existing.subtotal_cents,
      feeCents: existing.fee_cents,
      currency: existing.currency,
      stripeAccountId: existing.stripe_account_id,
      locationId: existing.stripe_location_id,
    });
  }

  const quote = await quoteDoorSale(supabase, {
    eventId,
    eventDateId: eventDateId as string | null,
    lines: body.lines,
  });
  if (!quote.ok) return jsonResponse({ error: quote.error }, quote.status);
  if (quote.provider !== "stripe" || quote.stripeAccountId === null) {
    return jsonResponse({ error: "tap_not_available" }, 400);
  }
  const pricing = await loadDoorPricing(supabase, eventId);
  // #4389 — the host's T1 address counts at the door too (it used to be read
  // only with no event in view, so Charge kept asking for it).
  const address = terminalAddressFor({
    tapLocationAddress: tap.tapLocationAddress,
    venueTaxAddress: pricing?.venueTaxAddress ?? null,
    brandAddress: tap.brandAddress,
    brandCity: tap.brandCity,
    country: tap.country,
  });
  if (address === null) {
    return jsonResponse({ error: "tap_not_available", reason: "address_missing" }, 400);
  }
  const locationId = await ensureTerminalLocation(supabase, stripe, {
    brandId: tap.brandId,
    brandName: tap.brandName,
    stripeAccountId: quote.stripeAccountId,
    country: tap.country,
    address,
  });
  if (locationId === null) {
    return jsonResponse({ error: "tap_not_available", reason: "address_missing" }, 400);
  }

  const intentRow = {
    brand_id: quote.brandId,
    event_id: eventId,
    event_date_id: eventDateId,
    client_request_id: clientRequestId,
    lines: quote.lines,
    currency: quote.money.currency,
    subtotal_cents: quote.money.subtotalCents,
    fee_cents: quote.money.feeCents,
    total_cents: quote.money.totalCents,
    application_fee_cents: quote.money.applicationFeeCents,
    stripe_account_id: quote.stripeAccountId,
    stripe_location_id: locationId,
    buyer_phone_e164: buyerPhone,
    // Always written, like buyer_phone_e164, so a re-price retry clears a stale
    // name. The buyer_name migration is applied to production before this
    // function deploys, so the column always exists when this runs.
    buyer_name: buyerName,
    created_by: actorId,
  };
  // An earlier attempt stored the intent but never reached Stripe: re-price it.
  const { data: intent, error: intentError } = existing
    ? await supabase.from("door_tap_intents")
      // #4830: a retry after a refused hold re-opens the uncharged intent.
      .update({ ...intentRow, status: "created", updated_at: new Date().toISOString() })
      .eq("id", existing.id)
      .is("stripe_payment_intent_id", null)
      .select("id")
      .single()
    : await supabase.from("door_tap_intents")
      .insert(intentRow)
      .select("id")
      .single();
  if (intentError || !intent) {
    console.error("[door-tap-intent] intent insert failed", intentError?.message);
    return jsonResponse({ error: "server_error" }, 500);
  }

  // #4830: the offer's free tickets are checked and held under the offer lock
  // before any charge exists (block with no room refuses here, uncharged).
  const held = await holdDoorTapFree(supabase, intent.id);
  if (!held.ok) return jsonResponse({ error: held.error }, held.status);

  const piBody: Record<string, unknown> = {
    amount: quote.money.totalCents,
    currency: quote.money.currency.toLowerCase(),
    payment_method_types: ["card_present"],
    capture_method: "automatic",
    metadata: {
      mingla_door_tap: "1",
      mingla_door_tap_intent_id: intent.id,
      mingla_event_id: eventId,
      mingla_brand_id: quote.brandId,
    },
  };
  // #3645 flat 4.5%: application fee = take rate + platform service fee.
  if (quote.money.applicationFeeCents > 0) {
    piBody.application_fee_amount = quote.money.applicationFeeCents;
  }
  // @ts-ignore -- Stripe SDK namespace is runtime-provided in Deno.
  const pi = await stripe.paymentIntents.create(piBody, {
    stripeAccount: quote.stripeAccountId,
    idempotencyKey: `door_tap:${clientRequestId}`,
  });
  const { error: piStoreError } = await supabase
    .from("door_tap_intents")
    .update({ stripe_payment_intent_id: pi.id, updated_at: new Date().toISOString() })
    .eq("id", intent.id);
  if (piStoreError) {
    console.error("[door-tap-intent] payment intent store failed", piStoreError.message);
    return jsonResponse({ error: "server_error" }, 500);
  }
  // #3281: a cancel that landed between the quote and the line above found no
  // payment to stop, so look once more before the phone can charge a card.
  const closed = await doorSaleClosed(supabase, eventId, eventDateId as string | null);
  if (closed === "unknown") return jsonResponse({ error: "server_error" }, 500);
  if (closed !== "open") {
    const refused = await refuseClosedSale(supabase, stripe, closed, pi, {
      id: intent.id,
      stripeAccountId: quote.stripeAccountId,
    });
    if (refused !== null) return refused;
  }
  return jsonResponse({
    paymentIntentId: pi.id,
    clientSecret: pi.client_secret,
    totalCents: quote.money.totalCents,
    subtotalCents: quote.money.subtotalCents,
    feeCents: quote.money.feeCents,
    currency: quote.money.currency,
    stripeAccountId: quote.stripeAccountId,
    locationId,
  });
}

/**
 * Setup step: connect the phone's reader before the first sale. Creates or
 * reuses the brand's Terminal Location for its country. With no event in view
 * (the root host) `brandId` stands in, using the brand's own address only.
 */
async function handleLocation(
  body: Body,
  actorId: string,
  deps: DoorTapIntentDeps,
): Promise<Response> {
  const eventId = body.eventId;
  const supabase = deps.serviceClient();
  if (!isUuid(eventId) && isUuid(body.brandId)) {
    const brandId = body.brandId as string;
    if (!(await canTakeBrandDoorPayment(supabase, brandId, actorId))) {
      return jsonResponse({ error: "door_access_denied" }, 400);
    }
    const tap = await loadBrandTapContext(supabase, brandId);
    if (!tap.ok) return jsonResponse({ error: tap.error }, tapContextStatus(tap.error));
    if (!(await tapToPayReleased(supabase, tap.brandId, body.platform))) {
      return jsonResponse({ error: "tap_not_available", reason: "not_released" }, 400);
    }
    const brandLocationId = await ensureBrandTerminalLocation(supabase, deps.stripe(), tap);
    if (brandLocationId === null) {
      return jsonResponse({ error: "tap_not_available", reason: "address_missing" }, 400);
    }
    return jsonResponse({ locationId: brandLocationId });
  }
  if (!isUuid(eventId)) return jsonResponse({ error: "invalid_request" }, 400);
  if (!(await canTakeDoorPayment(supabase, eventId, actorId))) {
    return jsonResponse({ error: "door_access_denied" }, 400);
  }
  const tap = await loadTapContext(supabase, eventId);
  if (!tap.ok) return jsonResponse({ error: tap.error }, tapContextStatus(tap.error));
  if (!(await tapToPayReleased(supabase, tap.brandId, body.platform))) {
    return jsonResponse({ error: "tap_not_available", reason: "not_released" }, 400);
  }
  const pricing = await loadDoorPricing(supabase, eventId);
  if (pricing === null || pricing.stripeAccountId === null) {
    return jsonResponse({ error: "stripe_account_not_ready" }, 400);
  }
  const address = terminalAddressFor({
    tapLocationAddress: tap.tapLocationAddress,
    venueTaxAddress: pricing.venueTaxAddress,
    brandAddress: tap.brandAddress,
    brandCity: tap.brandCity,
    country: tap.country,
  });
  if (address === null) {
    return jsonResponse({ error: "tap_not_available", reason: "address_missing" }, 400);
  }
  const locationId = await ensureTerminalLocation(supabase, deps.stripe(), {
    brandId: tap.brandId,
    brandName: tap.brandName,
    stripeAccountId: pricing.stripeAccountId,
    country: tap.country,
    address,
  });
  if (locationId === null) {
    return jsonResponse({ error: "tap_not_available", reason: "address_missing" }, 400);
  }
  return jsonResponse({ locationId });
}

/**
 * The host switched to a pay code instead: cancel the unpaid PaymentIntent on
 * the connected account. Idempotent; a succeeded payment is never cancelled.
 *   https://docs.stripe.com/api/payment_intents/cancel
 */
async function handleCancel(
  body: Body,
  actorId: string,
  deps: DoorTapIntentDeps,
): Promise<Response> {
  const paymentIntentId = body.paymentIntentId;
  if (
    typeof paymentIntentId !== "string" || !/^pi_[A-Za-z0-9]+$/.test(paymentIntentId) ||
    !isUuid(body.clientRequestId)
  ) {
    return jsonResponse({ error: "invalid_request" }, 400);
  }
  const supabase = deps.serviceClient();
  const { data: intent, error } = await supabase
    .from("door_tap_intents")
    .select("id, event_id, client_request_id, stripe_account_id, status, order_id")
    .eq("stripe_payment_intent_id", paymentIntentId)
    .maybeSingle();
  if (error) return jsonResponse({ error: "server_error" }, 500);
  if (!intent || intent.client_request_id !== body.clientRequestId) {
    return jsonResponse({ error: "not_found" }, 404);
  }
  if (!(await canTakeDoorPayment(supabase, intent.event_id, actorId))) {
    return jsonResponse({ error: "door_access_denied" }, 400);
  }
  if (intent.order_id || intent.status === "recorded") {
    return jsonResponse({ error: "payment_succeeded" }, 409);
  }
  const stripe = deps.stripe();
  // orch-strict-grep-allow stripe-no-idempotency-key — read-only retrieve (GET; no mutation to dedupe)
  // @ts-ignore -- Stripe SDK namespace is runtime-provided in Deno.
  const pi = await stripe.paymentIntents.retrieve(
    paymentIntentId,
    {},
    { stripeAccount: intent.stripe_account_id },
  );
  if (pi?.status === "succeeded") {
    return jsonResponse({ error: "payment_succeeded" }, 409);
  }
  if (pi?.status !== "canceled") {
    // @ts-ignore -- Stripe SDK namespace is runtime-provided in Deno.
    await stripe.paymentIntents.cancel(paymentIntentId, {}, {
      stripeAccount: intent.stripe_account_id,
      idempotencyKey: `door_tap_cancel:${body.clientRequestId}`,
    });
  }
  await supabase.from("door_tap_intents")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("id", intent.id)
    .is("order_id", null);
  return jsonResponse({ status: "cancelled" });
}

/** The host saw how this tap ended. Same auth as cancel. */
async function handleSeen(
  body: Body,
  actorId: string,
  deps: DoorTapIntentDeps,
): Promise<Response> {
  const paymentIntentId = body.paymentIntentId;
  if (
    typeof paymentIntentId !== "string" || !/^pi_[A-Za-z0-9]+$/.test(paymentIntentId) ||
    !isUuid(body.clientRequestId)
  ) {
    return jsonResponse({ error: "invalid_request" }, 400);
  }
  const supabase = deps.serviceClient();
  const { data: intent, error } = await supabase
    .from("door_tap_intents")
    .select("id, event_id, client_request_id")
    .eq("stripe_payment_intent_id", paymentIntentId)
    .maybeSingle();
  if (error) return jsonResponse({ error: "server_error" }, 500);
  if (!intent || intent.client_request_id !== body.clientRequestId) {
    return jsonResponse({ error: "not_found" }, 404);
  }
  if (!(await canTakeDoorPayment(supabase, intent.event_id, actorId))) {
    return jsonResponse({ error: "door_access_denied" }, 400);
  }
  const { error: updateError } = await supabase.from("door_tap_intents")
    .update({ outcome_seen_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("id", intent.id)
    .is("outcome_seen_at", null);
  if (updateError) return jsonResponse({ error: "server_error" }, 500);
  return jsonResponse({ status: "seen" });
}

// The host app never waits for a tap on an intent older than 10 minutes, counted
// from the intent's creation (TAP_READY_LIMIT_MS in mingla-business
// tapToPayFlow.ts): it shows the host the sale was cancelled, and a retry makes a
// fresh intent. Sweeping only after 15 minutes means a screen
// that is still waiting for a tap is never cancelled or pushed about, unless its
// date or event was cancelled (#3281).
export const UNFINISHED_AFTER_MS = 15 * 60 * 1000;
const UNFINISHED_WITHIN_MS = 24 * 60 * 60 * 1000;

/**
 * Apple 5.12: a sale that ended while the app was closed. Every 5 minutes, for
 * tap intents nobody saw an outcome for: money that landed is recorded (no push);
 * anything else is cancelled at Stripe first, and only then is the host told no
 * money was taken. A step that can't be confirmed leaves the row for the next run.
 *
 * #3281: a cancelled date or event wakes this at once, and its unfinished taps are
 * stopped whatever their age, seen or not, because the sale they pay for is gone.
 */
async function handleSweepUnfinished(
  req: Request,
  deps: DoorTapIntentDeps,
): Promise<Response> {
  const expected = (deps.serviceRoleKey ?? (() => Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")))();
  if (!expected || req.headers.get("authorization") !== `Bearer ${expected}`) {
    return jsonResponse({ error: "not_authorized" }, 401);
  }
  const supabase = deps.serviceClient();
  const stripe = deps.stripe();
  const notify = deps.notify ?? dispatchNotification;
  const now = Date.now();
  const { data: rows, error } = await supabase
    .from("door_tap_intents")
    .select(
      "id, brand_id, event_id, stripe_payment_intent_id, stripe_account_id, created_by, events(title)",
    )
    .eq("status", "created")
    .not("event_id", "is", null)
    .lt("created_at", new Date(now - UNFINISHED_AFTER_MS).toISOString())
    .gt("created_at", new Date(now - UNFINISHED_WITHIN_MS).toISOString())
    .is("outcome_seen_at", null)
    .is("unfinished_notified_at", null)
    .not("stripe_payment_intent_id", "is", null)
    .limit(100);
  if (error) {
    console.error("[door-tap-intent] sweep read failed", error.message);
    return jsonResponse({ error: "server_error" }, 500);
  }
  // A failure here must not stop the other taps' sweep; it is reported at the end.
  const { data: closedRows, error: closedError } = await supabase.rpc(
    "issue_3281_door_taps_to_stop",
    { p_limit: 100 },
  );
  if (closedError) {
    console.error("[door-tap-intent] sweep closed sales read failed", closedError.message);
  }
  const closedSales = ((closedError ? null : closedRows) ?? []) as Array<Record<string, unknown>>;
  const closedIds = new Set(closedSales.map((row) => row.id));
  const unfinished = [
    ...closedSales.map((row) => ({ ...row, events: { title: row.event_title } })),
    ...((rows ?? []) as Array<Record<string, unknown>>).filter((row) => !closedIds.has(row.id)),
  ] as Array<Record<string, unknown>>;
  const tally = { recorded: 0, notified: 0, skipped: 0, failed: 0 };
  for (const row of unfinished) {
    const paymentIntentId = row.stripe_payment_intent_id as string;
    const stripeAccount = row.stripe_account_id as string;
    try {
      // orch-strict-grep-allow stripe-no-idempotency-key — read-only retrieve (GET; no mutation to dedupe)
      // @ts-ignore -- Stripe SDK namespace is runtime-provided in Deno.
      const pi = await stripe.paymentIntents.retrieve(
        paymentIntentId,
        { expand: ["latest_charge"] },
        { stripeAccount },
      );
      if (pi?.status === "succeeded") {
        const card = cardPresentDetails(pi);
        const { error: recordError } = await supabase.rpc("biz_door_tap_record", {
          p_payment_intent_id: paymentIntentId,
          p_charge_id: card.chargeId,
          p_amount_received_cents: Number(pi.amount_received ?? pi.amount ?? 0),
          p_card_brand: card.brand,
          p_card_last4: card.last4,
        });
        if (recordError) throw new Error(recordError.message);
        tally.recorded += 1;
        // Nobody saw this tap end (the app was closed, or the host closed the
        // sale on "We don't know yet"): tell them the card was charged, so they
        // don't take the money again.
        if (await tellHostPaidUnseen(supabase, notify, row)) tally.notified += 1;
        continue;
      }
      // Being processed right now: only Stripe's answer can say no money moved.
      if (pi?.status === "processing") {
        tally.skipped += 1;
        continue;
      }
      if (pi?.status !== "canceled") {
        // @ts-ignore -- Stripe SDK namespace is runtime-provided in Deno.
        await stripe.paymentIntents.cancel(paymentIntentId, {}, {
          stripeAccount,
          idempotencyKey: stopKey(row.id as string),
        });
      }
      const nowIso = new Date().toISOString();
      // One write ends the tap and claims the push: a run that overlaps this one,
      // or a host who has already seen how the tap ended, leaves nothing to claim.
      const { data: claimed, error: updateError } = await supabase.from("door_tap_intents")
        .update({ status: "cancelled", unfinished_notified_at: nowIso, updated_at: nowIso })
        .eq("id", row.id)
        .is("order_id", null)
        .is("outcome_seen_at", null)
        .is("unfinished_notified_at", null)
        .select("id");
      if (updateError) throw new Error(updateError.message);
      if (Array.isArray(claimed) && claimed.length === 0) {
        // Nobody to tell, but the row must still end or every run reads it again.
        const { error: stopError } = await supabase.from("door_tap_intents")
          .update({ status: "cancelled", updated_at: nowIso })
          .eq("id", row.id)
          .is("order_id", null);
        if (stopError) throw new Error(stopError.message);
        continue;
      }
      const rel = row.events as { title?: string } | Array<{ title?: string }> | null;
      const eventTitle = (Array.isArray(rel) ? rel[0]?.title : rel?.title) ?? "your event";
      const message = closedIds.has(row.id)
        ? doorTapSaleClosedBody(eventTitle)
        : `A Tap to Pay sale for ${eventTitle} wasn't approved. No money was taken. Open door sales to take it again.`;
      await notify({
        userId: row.created_by as string,
        brandId: row.brand_id as string,
        type: "business.door_tap_not_completed",
        title: "Door payment not finished",
        body: message,
        data: { eventId: row.event_id, eventTitle },
        relatedId: row.id as string,
        relatedType: "door_tap_intent",
        idempotencyKey: `door_tap_not_completed:${row.id}`,
        deepLink: `mingla-business://event/${row.event_id}/door`,
      });
      tally.notified += 1;
    } catch (rowError) {
      tally.failed += 1;
      console.error(
        "[door-tap-intent] sweep row failed",
        row.id,
        rowError instanceof Error ? rowError.message : "unknown",
      );
    }
  }
  // A tap recorded by the app's retrieve, the webhook or finalize after the host
  // stopped watching (closed on "We don't know yet", or the app went away) is
  // never seen: tell the host it was paid, once.
  const { data: recordedRows, error: recordedError } = await supabase
    .from("door_tap_intents")
    .select("id, brand_id, event_id, created_by, events(title)")
    .eq("status", "recorded")
    .not("event_id", "is", null)
    .lt("created_at", new Date(now - UNFINISHED_AFTER_MS).toISOString())
    .gt("created_at", new Date(now - UNFINISHED_WITHIN_MS).toISOString())
    .is("outcome_seen_at", null)
    .is("unfinished_notified_at", null)
    .limit(100);
  if (recordedError) {
    console.error("[door-tap-intent] sweep recorded read failed", recordedError.message);
    return jsonResponse({ swept: tally, error: "server_error" }, 500);
  }
  for (const row of (recordedRows ?? []) as Array<Record<string, unknown>>) {
    try {
      if (await tellHostPaidUnseen(supabase, notify, row)) tally.notified += 1;
    } catch (rowError) {
      tally.failed += 1;
      console.error(
        "[door-tap-intent] sweep paid notice failed",
        row.id,
        rowError instanceof Error ? rowError.message : "unknown",
      );
    }
  }
  // #4490 O2: Till taps nobody saw end (their own rows, their own words).
  const till = await sweepTillUnfinished(supabase, stripe, notify, now);
  tally.recorded += till.recorded;
  tally.notified += till.notified;
  tally.skipped += till.skipped;
  tally.failed += till.failed;
  if (closedError) return jsonResponse({ swept: tally, error: "server_error" }, 500);
  return jsonResponse({ swept: tally });
}

/**
 * B13 with paid wording (#4271 retest 4 P3-C): a door tap that was charged and
 * recorded while nobody was looking. Claims the row first (unfinished_notified_at)
 * so a second sweep never sends it again. False when another run already did.
 */
async function tellHostPaidUnseen(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  notify: NonNullable<DoorTapIntentDeps["notify"]>,
  row: Record<string, unknown>,
): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const { data: claimed, error: claimError } = await supabase.from("door_tap_intents")
    .update({ unfinished_notified_at: nowIso, updated_at: nowIso })
    .eq("id", row.id)
    .is("outcome_seen_at", null)
    .is("unfinished_notified_at", null)
    .select("id");
  if (claimError) throw new Error(claimError.message);
  if (Array.isArray(claimed) && claimed.length === 0) return false;
  const rel = row.events as { title?: string } | Array<{ title?: string }> | null;
  const eventTitle = (Array.isArray(rel) ? rel[0]?.title : rel?.title) ?? "your event";
  await notify({
    userId: row.created_by as string,
    brandId: row.brand_id as string,
    type: "business.door_tap_paid_unseen",
    title: "Door card payment went through",
    body: doorTapPaidUnseenBody(eventTitle),
    data: { eventId: row.event_id, eventTitle },
    relatedId: row.id as string,
    relatedType: "door_tap_intent",
    idempotencyKey: `door_tap_paid_unseen:${row.id}`,
    deepLink: `mingla-business://event/${row.event_id}/door`,
  });
  return true;
}

/** The paid-unseen push body; the same words as the app's template. */
export const doorTapPaidUnseenBody = (eventTitle: string): string =>
  `A Tap to Pay payment for ${eventTitle} went through. It's recorded in door sales. Don't take this payment again.`;

/** #3281: the push for a tap stopped because its date or event was cancelled. */
export const doorTapSaleClosedBody = (eventTitle: string): string =>
  `A Tap to Pay sale for ${eventTitle} was stopped because it's no longer on sale. No money was taken.`;

/** The card brand and last four of a succeeded card_present charge. */
export function cardPresentDetails(
  // deno-lint-ignore no-explicit-any
  pi: any,
): { chargeId: string | null; brand: string | null; last4: string | null } {
  const charge = pi?.latest_charge;
  if (charge && typeof charge === "object") {
    const card = charge.payment_method_details?.card_present ?? null;
    return {
      chargeId: typeof charge.id === "string" ? charge.id : null,
      brand: typeof card?.brand === "string" ? card.brand : null,
      last4: typeof card?.last4 === "string" ? card.last4 : null,
    };
  }
  return {
    chargeId: typeof charge === "string" ? charge : null,
    brand: null,
    last4: null,
  };
}

async function handleComplete(
  body: Body,
  actorId: string,
  deps: DoorTapIntentDeps,
): Promise<Response> {
  if (body.clientError === "offline_pin_required") {
    return jsonResponse({ error: "offline_pin_required" }, 400);
  }
  const paymentIntentId = body.paymentIntentId;
  if (
    typeof paymentIntentId !== "string" || !/^pi_[A-Za-z0-9]+$/.test(paymentIntentId) ||
    !isUuid(body.clientRequestId)
  ) {
    return jsonResponse({ error: "payment_not_succeeded" }, 400);
  }
  const supabase = deps.serviceClient();
  const { data: intent, error } = await supabase
    .from("door_tap_intents")
    .select("id, event_id, client_request_id, stripe_account_id")
    .eq("stripe_payment_intent_id", paymentIntentId)
    .maybeSingle();
  if (error) return jsonResponse({ error: "server_error" }, 500);
  if (!intent || intent.client_request_id !== body.clientRequestId) {
    return jsonResponse({ error: "payment_not_succeeded" }, 400);
  }
  if (!(await canTakeDoorPayment(supabase, intent.event_id, actorId))) {
    return jsonResponse({ error: "door_access_denied" }, 400);
  }
  const stripe = deps.stripe();
  // orch-strict-grep-allow stripe-no-idempotency-key — read-only retrieve (GET; no mutation to dedupe)
  // @ts-ignore -- Stripe SDK namespace is runtime-provided in Deno.
  const pi = await stripe.paymentIntents.retrieve(
    paymentIntentId,
    { expand: ["latest_charge"] },
    { stripeAccount: intent.stripe_account_id },
  );
  if (
    pi?.status !== "succeeded" ||
    pi?.metadata?.mingla_door_tap_intent_id !== intent.id
  ) {
    return jsonResponse({ error: "payment_not_succeeded", status: pi?.status ?? null }, 409);
  }
  const card = cardPresentDetails(pi);
  const { data: recorded, error: recordError } = await supabase.rpc(
    "biz_door_tap_record",
    {
      p_payment_intent_id: paymentIntentId,
      p_charge_id: card.chargeId,
      p_amount_received_cents: Number(pi.amount_received ?? pi.amount ?? 0),
      p_card_brand: card.brand,
      p_card_last4: card.last4,
    },
  );
  if (recordError) {
    const mapped = doorErrorFromDb(recordError.message);
    console.error("[door-tap-intent] record failed", recordError.message);
    return jsonResponse({ error: mapped.error }, mapped.status);
  }
  return jsonResponse(recorded);
}

export const createDoorTapIntentHandler = (
  deps: DoorTapIntentDeps = defaultDeps,
): (req: Request) => Promise<Response> =>
  wrapEdgeHandler("door-tap-intent", async (req) => {
    if (req.method === "OPTIONS") {
      return new Response("ok", { headers: ticketCorsHeaders });
    }
    if (req.method !== "POST") return jsonResponse({ error: "invalid_request" }, 405);
    let body: Body;
    try {
      const parsed = await req.json();
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        return jsonResponse({ error: "invalid_request" }, 400);
      }
      body = parsed as Body;
    } catch {
      return jsonResponse({ error: "invalid_request" }, 400);
    }
    if (body.action === "sweep_unfinished") return await handleSweepUnfinished(req, deps);
    const actorId = await deps.userIdFromAuthHeader(req);
    if (actorId === null) return jsonResponse({ error: "door_access_denied" }, 401);
    if (body.scope === "till") {
      switch (body.action) {
        case "create":
          return await handleTillCreate(
            body,
            actorId,
            deps,
            (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim(),
          );
        case "complete":
          return await handleTillComplete(body, actorId, deps);
        case "location":
          return await handleTillLocation(body, actorId, deps);
        case "cancel":
          return await handleTillCancel(body, actorId, deps);
        case "seen":
          return await handleTillSeen(body, actorId, deps);
        default:
          return jsonResponse({ error: "invalid_request" }, 400);
      }
    }
    switch (body.action) {
      case "create":
        return await handleCreate(body, actorId, deps);
      case "complete":
        return await handleComplete(body, actorId, deps);
      case "location":
        return await handleLocation(body, actorId, deps);
      case "cancel":
        return await handleCancel(body, actorId, deps);
      case "seen":
        return await handleSeen(body, actorId, deps);
      default:
        return jsonResponse({ error: "invalid_request" }, 400);
    }
  }, {
    onError: (_err, requestId) =>
      jsonResponse({ error: "server_error", requestId }, 500),
  });

if (import.meta.main) {
  serve(createDoorTapIntentHandler());
}
