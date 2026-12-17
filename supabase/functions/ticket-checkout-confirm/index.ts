/**
 * ticket-checkout-confirm — ORCH-0852 bulletproof checkout-confirmation edge.
 *
 * Purpose: own the buyer's checkout success path synchronously, so the client
 * does NOT depend on Stripe webhook arrival timing to know whether an order
 * exists. Resolves the architectural race documented in:
 *   Mingla_Artifacts/reports/INVESTIGATION_ORCH-0852_BUYER_WEB_CONFIRMATION_BROKEN.md
 * and specified in:
 *   Mingla_Artifacts/specs/SPEC_ORCH-0852_BUYER_WEB_CONFIRMATION_BROKEN.md §M-SERVER.
 *
 * Contract:
 *   POST { checkoutSessionId, buyerStatusToken }
 *   → 200 { checkoutSessionId, status, order } on success (order may be null
 *     when status === "pending" — Stripe PI hasn't yet succeeded, rare).
 *   → 400 invalid input
 *   → 403 buyer status token mismatch
 *   → 404 unknown session
 *   → 502 stripe_unavailable when Stripe API throws
 *   → 500 unexpected internal error
 *
 * Flow:
 *   1. Validate inputs + verify buyerStatusToken hash matches session row.
 *   2. Fast-path: if session.order_id is already populated (webhook already
 *      won the race), fetch order + tickets + tax and return immediately.
 *   3. Slow-path: read session.stripe_payment_intent_id + stripe_account_id.
 *      Call stripe.paymentIntents.retrieve(piId, { stripeAccount: acctId }).
 *      - succeeded → call biz_ticket_checkout_finalize RPC (idempotent via
 *        FOR UPDATE + early-return-if-order-exists in the RPC body). Re-read
 *        the session/order and return the same shape as the fast-path.
 *      - processing → return { status: "pending", order: null }. Client falls
 *        through to Realtime subscription.
 *      - other (canceled/failed/etc) → return { status: "failed", order: null }.
 *   4. On any Stripe API throw, return 502. Client falls through to Realtime.
 *
 * Idempotency: safe to call any number of times concurrently against the
 * same session. The finalize RPC uses FOR UPDATE on ticket_checkout_sessions
 * and returns the existing order whenever session.order_id is non-null. The
 * concurrent webhook calls the same RPC and the database serializes them.
 *
 * Auth: anon-tolerant. Access gated by the buyerStatusToken stashed in the
 * client's sessionStorage at checkout-create time (sha256-hash-matched here).
 * verify_jwt: false (see supabase/config.toml registration).
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { stripeTicketCheckout } from "../_shared/stripe.ts";
// issue #2198 [paystack-return-verify] — the Paystack return leg. Verification
// is authoritative; the charge.success webhook stays a backstop. See the module
// header for why this exists and how the two paths stay idempotent.
import { paystackVerifyTransaction } from "../_shared/paystack.ts";
import { resolvePaystackTicketReturn } from "../_shared/paystackTicketReturnVerify.ts";
import {
  jsonResponse,
  qrTokenPepper,
  serviceClient,
  sha256Hex,
  ticketCorsHeaders,
} from "../_shared/ticketCheckout.ts";
import {
  buildBuyerConfirmationPayload,
  type BuyerConfirmationOrderRow,
  type BuyerConfirmationPayload,
} from "../_shared/buyerConfirmationPayload.ts";
import {
  isEvidenceHoldCandidate,
  releaseTicketEvidenceHold,
  stripePaymentIntentAmount,
} from "../_shared/ticketEvidenceHold.ts";
// META-ORCH-1074 Sub-A: fire business.order_paid / event_sold_out /
// low_inventory after a newly-finalized order. Idempotency keys collapse the
// confirm-vs-webhook double-fire to one notification row per recipient.
import {
  fireOrderFinalizeNotifications,
  storedHostNetCents,
} from "../_shared/businessNotifyTriggers.ts";
// ISSUE-865 WP-B — post-finalize ad-conversion hook (idempotent + fail-open).
import { fireAdConversion } from "../_shared/adConversionFire.ts";
// #3682 — auto-follow brand after signed-in purchase (fail-open).
import { autoFollowBrandBestEffort } from "../_shared/autoFollowBrand.ts";
import { classifyStripeCheckoutConfirmationStatus } from "../_shared/ticketCheckoutConfirmationStatus.ts";
import {
  loadStripePaymentCard,
  recordTicketPaymentCard,
} from "../_shared/paymentCard.ts";

interface ConfirmRequest {
  checkoutSessionId: string;
  buyerStatusToken: string;
}

type FinalizeStatus = "paid" | "pending" | "failed" | "expired";

type StripePaymentIntentLike = {
  id?: string;
  status?: string;
  amount?: number;
  amount_received?: number;
  currency?: string;
  payment_method_types?: string[];
  charges?: { data?: Array<{ id?: string }> };
  latest_charge?: string | { id?: string } | null;
  customer?: unknown;
  payment_method?: unknown;
  metadata?: Record<string, unknown>;
};

type StripeCheckoutSessionLike = {
  id?: string;
  status?: string;
  payment_status?: string;
  payment_intent?: string | StripePaymentIntentLike | null;
};

function paymentIntentIdFromCheckoutSession(
  checkoutSession: StripeCheckoutSessionLike,
): string | null {
  const ref = checkoutSession.payment_intent;
  if (typeof ref === "string" && ref.length > 0) return ref;
  if (
    ref !== null &&
    typeof ref === "object" &&
    typeof ref.id === "string" &&
    ref.id.length > 0
  ) {
    return ref.id;
  }
  return null;
}

function expandedPaymentIntentFromCheckoutSession(
  checkoutSession: StripeCheckoutSessionLike,
): StripePaymentIntentLike | null {
  const ref = checkoutSession.payment_intent;
  if (ref !== null && typeof ref === "object") return ref;
  return null;
}

function latestChargeId(paymentIntent: StripePaymentIntentLike): string | null {
  const firstCharge = paymentIntent.charges?.data?.[0]?.id;
  if (typeof firstCharge === "string" && firstCharge.length > 0) {
    return firstCharge;
  }
  const latestCharge = paymentIntent.latest_charge;
  if (typeof latestCharge === "string" && latestCharge.length > 0) {
    return latestCharge;
  }
  if (
    latestCharge !== null &&
    typeof latestCharge === "object" &&
    typeof latestCharge.id === "string" &&
    latestCharge.id.length > 0
  ) {
    return latestCharge.id;
  }
  return null;
}

async function fetchOrderPayload(
  supabase: ReturnType<typeof serviceClient>,
  session: {
    id: string;
    order_id: string;
    event_id: string;
    total_cents: number | null;
    currency: string | null;
  },
): Promise<
  {
    orderId: string;
    checkoutSessionId: string;
    eventId: string;
    paymentStatus: "paid";
    totalCents: number;
    hostNetCents: number | null;
    currency: string;
    taxAmountCents: BuyerConfirmationPayload["taxAmountCents"];
    bookedStartAt: BuyerConfirmationPayload["bookedStartAt"];
    buyerContact: BuyerConfirmationPayload["buyerContact"];
    receipt: BuyerConfirmationPayload["receipt"];
    claim: BuyerConfirmationPayload["claim"];
    attachedToAccount: BuyerConfirmationPayload["attachedToAccount"];
    boughtForSomeoneElse: BuyerConfirmationPayload["boughtForSomeoneElse"];
    tickets: BuyerConfirmationPayload["tickets"];
    notificationStatus: "queued";
  } | null
> {
  // deno-fmt-ignore -- #3281's append-only source contract audits this select literally.
  const { data: orderRow } = await supabase
    .from("orders")
    .select("tax_amount_cents, booked_start_at, buyer_email, buyer_phone_e164, buyer_user_id, purchased_by_user_id, total_cents, buyer_fees_cents, tax_cents, buyer_total_cents, event_date_id, pricing_breakdown, stripe_application_fee_amount_cents")
    .eq("id", session.order_id)
    .maybeSingle();
  const confirmation = await buildBuyerConfirmationPayload(supabase, {
    orderId: session.order_id,
    eventId: session.event_id,
    currency: String(session.currency ?? "USD"),
    logPrefix: "[ticket-checkout-confirm]",
    order: (orderRow ?? undefined) as BuyerConfirmationOrderRow | undefined,
  });
  if (confirmation === null) return null;

  return {
    orderId: session.order_id,
    checkoutSessionId: session.id,
    eventId: session.event_id,
    paymentStatus: "paid",
    totalCents: Number(session.total_cents ?? 0),
    hostNetCents: storedHostNetCents(
      Number(session.total_cents ?? 0),
      orderRow?.pricing_breakdown,
      orderRow?.stripe_application_fee_amount_cents,
    ),
    currency: String(session.currency ?? "USD").trim(),
    ...confirmation,
    notificationStatus: "queued",
  };
}


/**
 * #4931 F-9b: keep `task` running after the response is sent. Uses
 * EdgeRuntime.waitUntil when the runtime has it; otherwise the promise runs
 * unawaited (its own catch reports a failure). Never blocks the buyer.
 */
function keepAliveAfterResponse(
  task: Promise<unknown>,
  runtime: { waitUntil?: (task: Promise<unknown>) => void } | undefined =
    (globalThis as { EdgeRuntime?: { waitUntil?: (task: Promise<unknown>) => void } })
      .EdgeRuntime,
): void {
  if (typeof runtime?.waitUntil === "function") {
    runtime.waitUntil(task);
    return;
  }
  void task;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: ticketCorsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed" }, 405);
  }

  let body: ConfirmRequest;
  try {
    body = (await req.json()) as ConfirmRequest;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }
  const checkoutSessionId = typeof body.checkoutSessionId === "string"
    ? body.checkoutSessionId
    : "";
  const buyerStatusToken = typeof body.buyerStatusToken === "string"
    ? body.buyerStatusToken
    : "";
  if (checkoutSessionId.length === 0) {
    return jsonResponse({ error: "checkout_session_required" }, 400);
  }
  if (buyerStatusToken.length === 0) {
    return jsonResponse({ error: "buyer_status_token_required" }, 401);
  }

  const supabase = serviceClient();

  const { data: session, error: lookupError } = await supabase
    .from("ticket_checkout_sessions")
    .select(
      "id, status, order_id, event_id, total_cents, currency, brand_id, buyer_user_id, buyer_status_token_hash, stripe_checkout_session_id, stripe_payment_intent_id, stripe_account_id, reversal_state",
    )
    .eq("id", checkoutSessionId)
    .maybeSingle();
  if (lookupError) {
    return jsonResponse(
      { error: "session_lookup_failed", detail: lookupError.message },
      500,
    );
  }
  if (!session) {
    return jsonResponse({ error: "checkout_session_not_found" }, 404);
  }
  const expectedHash = await sha256Hex(buyerStatusToken);
  if (session.buyer_status_token_hash !== expectedHash) {
    return jsonResponse({ error: "buyer_status_token_invalid" }, 403);
  }

  // ---- Fast-path: order already finalized (webhook beat us). ----
  if (session.order_id) {
    const order = await fetchOrderPayload(supabase, {
      id: session.id,
      order_id: session.order_id,
      event_id: session.event_id,
      total_cents: session.total_cents,
      currency: session.currency,
    });
    // #3682 — idempotent with webhook via per-order claim; guests skipped.
    void autoFollowBrandBestEffort(supabase as never, {
      userId: session.buyer_user_id as string | null,
      brandId: session.brand_id as string | null,
      source: "purchase",
      orderId: session.order_id as string | null,
    });
    return jsonResponse({
      checkoutSessionId: session.id,
      status: "paid" as FinalizeStatus,
      order,
    });
  }

  // ---- issue #2198: Paystack return leg. ----
  // A Paystack session has NO stripe_account_id and NO stripe_checkout_session_id
  // (both NULL by design — a Paystack brand has no connected account), so every
  // branch of the Stripe slow-path below falls straight through to
  // `{ status: "pending" }` and the buyer waits on the webhook. On bank transfer
  // — a primary Nigerian channel — that measured 4m 06s after the money left.
  //
  // The decision to take this arm comes from the SERVER's provider-attempt row,
  // never from the `?cs=paystack` the client arrived with. The resolver returns
  // `not_paystack` for every Stripe session before any network I/O, so the
  // Stripe path below is byte-for-byte unchanged.
  const paystackReturn = await resolvePaystackTicketReturn(
    supabase,
    {
      id: session.id,
      stripe_payment_intent_id: session.stripe_payment_intent_id,
    },
    paystackVerifyTransaction,
  );
  if (paystackReturn.kind === "failed") {
    // A real reason, not a spinner. The token is mapped to guest-facing copy by
    // #2188's `paidCheckoutErrorMessage`.
    return jsonResponse({
      checkoutSessionId: session.id,
      status: "failed" as FinalizeStatus,
      order: null,
      error: paystackReturn.code,
    });
  }
  if (paystackReturn.kind === "finalized") {
    const { data: paystackSession } = await supabase
      .from("ticket_checkout_sessions")
      .select(
        "id, order_id, event_id, total_cents, currency, brand_id, buyer_user_id",
      )
      .eq("id", session.id)
      .maybeSingle();
    const finalizedOrderId = (paystackSession?.order_id as string | null) ??
      paystackReturn.orderId;
    const order = await fetchOrderPayload(supabase, {
      id: session.id,
      order_id: finalizedOrderId,
      event_id: (paystackSession?.event_id as string) ?? session.event_id,
      total_cents: (paystackSession?.total_cents as number | null) ??
        session.total_cents,
      currency: (paystackSession?.currency as string | null) ??
        session.currency,
    });

    // #3682 — auto-follow after Paystack finalize (shared webhook path also
    // claims; this is belt-and-suspenders for confirm-won races).
    void autoFollowBrandBestEffort(supabase as never, {
      userId: (paystackSession?.buyer_user_id as string | null) ??
        (session.buyer_user_id as string | null),
      brandId: (paystackSession?.brand_id as string | null) ??
        (session.brand_id as string | null),
      source: "purchase",
      orderId: finalizedOrderId,
    });

    // The buyer's email + SMS are dispatched by the resolver on the call that
    // actually minted the order (idempotency-keyed per (order_id, channel), so
    // a webhook landing later still yields ONE email and ONE SMS). Nothing to
    // fan out from here.
    return jsonResponse({
      checkoutSessionId: session.id,
      status: "paid" as FinalizeStatus,
      order,
    });
  }
  if (paystackReturn.kind === "pending") {
    // Paystack says the charge has not (yet) succeeded, or the provider was
    // unreachable. Never mint on a guess — the client keeps polling and the
    // webhook backstop is still live. This is also where a forged
    // `?cs=paystack` on an unpaid session lands: no order, no tickets.
    return jsonResponse({
      checkoutSessionId: session.id,
      status: "pending" as FinalizeStatus,
      order: null,
    });
  }

  // ---- Slow-path: verify Stripe PI status directly, then finalize. ----
  let paymentIntentId = typeof session.stripe_payment_intent_id === "string" &&
      session.stripe_payment_intent_id.length > 0
    ? session.stripe_payment_intent_id
    : null;
  const persistedPaymentIntentId = paymentIntentId;
  const stripeAccountId = session.stripe_account_id;
  let paymentIntentFromCheckoutSession: StripePaymentIntentLike | null = null;
  let hostedRelationConflict = false;

  if (
    typeof stripeAccountId === "string" &&
    stripeAccountId.length > 0 &&
    typeof session.stripe_checkout_session_id === "string" &&
    session.stripe_checkout_session_id.length > 0
  ) {
    try {
      const stripe = stripeTicketCheckout();
      const checkoutSession = await stripe.checkout.sessions.retrieve(
        session.stripe_checkout_session_id,
        { expand: ["payment_intent"] },
        { stripeAccount: stripeAccountId },
      ) as StripeCheckoutSessionLike;

      if (checkoutSession.status === "expired") {
        return jsonResponse({
          checkoutSessionId: session.id,
          status: "expired" as FinalizeStatus,
          order: null,
        });
      }

      if (
        checkoutSession.payment_status !== "paid" &&
        checkoutSession.status !== "complete"
      ) {
        return jsonResponse({
          checkoutSessionId: session.id,
          status: "pending" as FinalizeStatus,
          order: null,
        });
      }

      const hostedPaymentIntentId = paymentIntentIdFromCheckoutSession(
        checkoutSession,
      );
      paymentIntentFromCheckoutSession =
        expandedPaymentIntentFromCheckoutSession(checkoutSession);
      hostedRelationConflict = persistedPaymentIntentId !== null &&
        hostedPaymentIntentId !== null &&
        persistedPaymentIntentId !== hostedPaymentIntentId;
      paymentIntentId = hostedPaymentIntentId;

      if (paymentIntentId !== null) {
        const { error: persistPaymentIntentError } = await supabase
          .from("ticket_checkout_sessions")
          .update({
            stripe_payment_intent_id: paymentIntentId,
            updated_at: new Date().toISOString(),
          })
          .eq("id", session.id)
          .is("stripe_payment_intent_id", null);
        if (persistPaymentIntentError) {
          console.warn(
            "[ticket-checkout-confirm] checkout session PI persist failed",
            session.id,
            persistPaymentIntentError.message,
          );
        }
      }
    } catch (err) {
      console.error(
        "[ticket-checkout-confirm] checkout session retrieve failed",
        session.stripe_checkout_session_id,
        err instanceof Error ? err.message : String(err),
      );
      return jsonResponse({ error: "stripe_unavailable" }, 502);
    }
  }

  if (!paymentIntentId || !stripeAccountId) {
    // No PI tied to the session yet — checkout was created but the buyer
    // never returned from Stripe (or Stripe Checkout Session never minted a
    // PI for them). Surface pending; client subscribes to Realtime.
    return jsonResponse({
      checkoutSessionId: session.id,
      status: "pending" as FinalizeStatus,
      order: null,
    });
  }

  let paymentIntent: StripePaymentIntentLike;
  try {
    if (paymentIntentFromCheckoutSession !== null) {
      paymentIntent = paymentIntentFromCheckoutSession;
    } else {
      const stripe = stripeTicketCheckout();
      // orch-strict-grep-allow stripe-no-idempotency-key — paymentIntents.retrieve
      // is a read-only Stripe API call; idempotency keys are scoped to mutating
      // create/update operations per Stripe API conventions. Retrieve is safe to
      // retry without a key since it returns the same resource verbatim.
      paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId, {
        stripeAccount: stripeAccountId,
      }) as StripePaymentIntentLike;
    }
  } catch (err) {
    console.error(
      "[ticket-checkout-confirm] stripe retrieve failed",
      paymentIntentId,
      err instanceof Error ? err.message : String(err),
    );
    return jsonResponse({ error: "stripe_unavailable" }, 502);
  }

  const piStatus = typeof paymentIntent.status === "string"
    ? paymentIntent.status
    : "";
  const confirmationStatus = classifyStripeCheckoutConfirmationStatus(piStatus);
  if (confirmationStatus === "paid") {
    const paymentMethodType =
      Array.isArray(paymentIntent.payment_method_types) &&
        typeof paymentIntent.payment_method_types[0] === "string"
        ? paymentIntent.payment_method_types[0]
        : null;
    const latestCharge = latestChargeId(paymentIntent);

    if (hostedRelationConflict) {
      const { error: captureError } = await supabase.rpc(
        "issue_2079_capture_ticket_paid_identity_attention",
        {
          p_checkout_session_id: session.id,
          p_observed_provider: "stripe",
          p_payment_reference: paymentIntentId,
          p_paystack_transaction_id: null,
          p_stripe_charge_id: latestCharge,
          p_observed_account_reference: stripeAccountId,
          p_reason_code: "paid_provider_checkout_conflict",
        },
      );
      if (captureError) {
        return jsonResponse({ error: "paid_identity_capture_failed" }, 502);
      }
      return jsonResponse({
        checkoutSessionId: session.id,
        status: "failed" as FinalizeStatus,
        order: null,
        error: "checkout_unavailable",
      }, 409);
    }

    if (latestCharge) {
      const card = await loadStripePaymentCard(() => {
        const stripe = stripeTicketCheckout();
        // orch-strict-grep-allow stripe-no-idempotency-key — read-only card-display retrieval
        return stripe.charges.retrieve(
          latestCharge,
          {},
          { stripeAccount: stripeAccountId },
        );
      });
      if (card) {
        await recordTicketPaymentCard(supabase, {
          checkoutSessionId: session.id,
          card,
        });
      }
    }

    // A checkout held only because an earlier signal lacked evidence (a
    // webhook with no charge id) completes the sale now that Stripe itself
    // proves the payment. `released` puts the session back in flight for the
    // ordinary verify + finalize below; any other answer keeps the hold and
    // this path still ends at the refund.
    const providerAmount = stripePaymentIntentAmount(
      paymentIntent as Record<string, unknown>,
    );
    if (isEvidenceHoldCandidate(session) && providerAmount && latestCharge) {
      try {
        await releaseTicketEvidenceHold(supabase, {
          checkoutSessionId: session.id,
          provider: "stripe",
          paymentReference: paymentIntentId,
          paystackTransactionId: null,
          stripeChargeId: latestCharge,
          observedAccountReference: stripeAccountId,
          amountCents: providerAmount.amountCents,
          currency: providerAmount.currency,
        });
      } catch (err) {
        console.error(
          "[ticket-checkout-confirm] evidence hold release failed",
          session.id,
          err instanceof Error ? err.message : String(err),
        );
        return jsonResponse({ error: "paid_identity_capture_failed" }, 502);
      }
    }

    const { data: identityTruth, error: identityError } = await supabase.rpc(
      "issue_2079_verify_ticket_paid_identity",
      {
        p_checkout_session_id: session.id,
        p_provider: "stripe",
        p_payment_reference: paymentIntentId,
        p_paystack_transaction_id: null,
        p_stripe_charge_id: latestCharge,
        p_observed_account_reference: stripeAccountId,
      },
    );
    if (identityError) {
      return jsonResponse(
        { error: "paid_identity_capture_failed" },
        502,
      );
    }
    if (identityTruth?.outcome !== "verified") {
      return jsonResponse({
        checkoutSessionId: session.id,
        status: "failed" as FinalizeStatus,
        order: null,
        error: "checkout_unavailable",
      }, 409);
    }

    let pepper: string;
    try {
      pepper = qrTokenPepper();
    } catch (err) {
      console.error(
        "[ticket-checkout-confirm] qr_token_pepper unavailable",
        err instanceof Error ? err.message : String(err),
      );
      return jsonResponse({ error: "qr_token_pepper_missing" }, 500);
    }

    // ORCH-0924 ROLLBACK of ORCH-0921 [Trip payment-plan finalize compare-and-correct]:
    // Reverted to the pre-ORCH-0921 5-param shape because the strict customer/PM
    // requirement on installment-plan finalize was producing HTTP 500s when
    // paymentIntent.customer/payment_method came back null from Stripe (which
    // happens for the Checkout Session payment-plan flow because
    // ticket-checkout-create only sets customer_email + setup_future_usage —
    // Stripe creates a Customer but doesn't always attach it to the PI's
    // top-level .customer field). The 500 prevented order creation entirely,
    // which is worse than the silent installment-drop ORCH-0921 was fixing.
    // Real fix is ORCH-0925 [ticket-checkout-create must attach Stripe Customer
    // to plan PIs explicitly] — once it ships, ORCH-0921 can re-ship.
    // orch-strict-grep-allow finalize-no-plan-root — ORCH-0924 rollback of ORCH-0921; real fix is ORCH-0925
    const { data: finalizeResult, error: finalizeError } = await supabase.rpc(
      "biz_ticket_checkout_finalize",
      {
        p_checkout_session_id: session.id,
        p_stripe_payment_intent_id: paymentIntentId,
        p_stripe_charge_id: latestCharge,
        p_stripe_payment_method_type: paymentMethodType,
        p_qr_token_pepper: pepper,
      },
    );
    if (finalizeError) {
      console.error(
        "[ticket-checkout-confirm] finalize RPC failed",
        session.id,
        finalizeError.message,
      );
      return jsonResponse(
        { error: "finalize_failed", detail: finalizeError.message },
        500,
      );
    }
    if (finalizeResult?.outcome === "paid_reversal_pending") {
      return jsonResponse({
        checkoutSessionId: session.id,
        status: "failed" as FinalizeStatus,
        order: null,
        error: "checkout_unavailable",
      }, 409);
    }

    // ORCH-0808 parity: notification dispatch is fired by the webhook path
    // (see stripeWebhookRouter handleTicketCheckoutPaymentIntent). We do
    // NOT fire it again here — the order-notifications table has unique
    // idempotency keys per (order_id, channel) so a second dispatch would
    // be a no-op at the DB level, but skipping avoids an unnecessary HTTP
    // call from this synchronous path. The webhook is still in flight and
    // will handle notifications when it lands.

    // Re-fetch the session to read the just-populated order_id, then build
    // the order payload from the canonical tables.
    const { data: refreshedSession } = await supabase
      .from("ticket_checkout_sessions")
      .select(
        "id, order_id, event_id, total_cents, currency, brand_id, buyer_user_id",
      )
      .eq("id", session.id)
      .maybeSingle();
    if (!refreshedSession || !refreshedSession.order_id) {
      // Finalize succeeded but order_id still null — shouldn't happen given
      // the RPC's UPDATE block. Surface pending; client will pick up via
      // Realtime.
      return jsonResponse({
        checkoutSessionId: session.id,
        status: "pending" as FinalizeStatus,
        order: null,
      });
    }
    const order = await fetchOrderPayload(supabase, {
      id: refreshedSession.id,
      order_id: refreshedSession.order_id,
      event_id: refreshedSession.event_id,
      total_cents: refreshedSession.total_cents,
      currency: refreshedSession.currency,
    });

    // META-ORCH-1074 Sub-A: fire business.order_paid (+ sold_out / low_inventory
    // when capacity warrants). Idempotency-keyed on orderId/eventId so the
    // webhook's parallel fire collapses to one row per recipient.
    //
    // issue #2695 — NOT AWAITED, and the line above used to say "never blocks
    // the buyer's confirmation" while this call was awaited. It blocked. The
    // buyer, standing on the confirmation screen after paying, waited on two
    // database reads and an HTTP fetch that exist to notify the ORGANISER.
    //
    // Same shape as the free rail's email: a comment asserting a property the
    // code did not have. The property is now true.
    //
    // Non-fatal was always the intent and is unchanged — every recipient row is
    // idempotency-keyed, and the Stripe webhook fires the same notifications
    // independently, so a dropped call here costs nothing. The buyer's own
    // confirmation is the response below, which no longer waits for it.
    //
    // #4931 F-9b — still never awaited, but handed to EdgeRuntime.waitUntil
    // when the runtime offers it, so the worker is not torn down before the
    // send. The 10-minute backstop in reconcile-stuck-checkouts catches any
    // order whose notice is still missing.
    keepAliveAfterResponse(
      fireOrderFinalizeNotifications(supabase as never, {
        brandId: (refreshedSession.brand_id as string | null) ?? null,
        eventId: refreshedSession.event_id,
        orderId: refreshedSession.order_id,
        totalCents: Number(refreshedSession.total_cents ?? 0),
        hostNetCents: order?.hostNetCents ?? undefined,
        currency: refreshedSession.currency,
        qty: order?.tickets?.length ?? 0,
      }).catch((notifyErr) => {
        console.warn(
          "[ticket-checkout-confirm] finalize notifications failed (non-fatal)",
          notifyErr instanceof Error ? notifyErr.message : String(notifyErr),
        );
      }),
    );

    // ISSUE-865 WP-B — best-effort ad-conversion CAPI send from the confirm
    // slow-path. FIRE-AND-FORGET (NOT awaited) so the buyer's confirmation is
    // never delayed by the CAPI fan-out — this path IS on the buyer's tap→pay
    // wait. The stripe webhook (stripeWebhookRouter) is the reliable awaited
    // sender; this is an early, non-blocking attempt. Idempotent + fail-open, so
    // a double-fire or a failure is harmless (RT-1 / RT-2). event_id = orderId.
    if (refreshedSession.order_id) {
      void fireAdConversion(supabase as never, {
        orderId: String(refreshedSession.order_id),
        surface: "web",
        // #4238 W1-5: the finalize just committed; that is the action time.
        eventTimeMs: Date.now(),
      }).catch((adConvErr) => {
        console.warn(
          "[ticket-checkout-confirm] ad-conversion fire failed (non-fatal):",
          adConvErr instanceof Error ? adConvErr.message : String(adConvErr),
        );
      });
    }

    // #3682 — signed-in buyer follows the brand after paid finalize (fail-open).
    void autoFollowBrandBestEffort(supabase as never, {
      userId: refreshedSession.buyer_user_id as string | null,
      brandId: refreshedSession.brand_id as string | null,
      source: "purchase",
      orderId: refreshedSession.order_id as string | null,
    });

    return jsonResponse({
      checkoutSessionId: session.id,
      status: "paid" as FinalizeStatus,
      order,
    });
  }

  if (confirmationStatus === "pending") {
    return jsonResponse({
      checkoutSessionId: session.id,
      status: "pending" as FinalizeStatus,
      order: null,
    });
  }

  // canceled / requires_payment_method / requires_confirmation / etc.
  return jsonResponse({
    checkoutSessionId: session.id,
    status: "failed" as FinalizeStatus,
    order: null,
  });
});
