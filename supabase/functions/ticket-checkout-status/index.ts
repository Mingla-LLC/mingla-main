import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { logError, wrapEdgeHandler } from "../_shared/structuredLog.ts";
import {
  jsonResponse,
  serviceClient,
  sha256Hex,
  ticketCorsHeaders,
} from "../_shared/ticketCheckout.ts";
import {
  buildBuyerConfirmationPayload,
  type BuyerConfirmationOrderRow,
} from "../_shared/buyerConfirmationPayload.ts";
import {
  checkoutUnavailableResponse,
  ticketCheckoutPreflight,
} from "../_shared/checkoutSaleTruth.ts";
// issue #2198 [paystack-return-verify] — the NATIVE half of the same defect.
// `nativeCheckoutFlow` polls THIS function ~17 times over ~25s after the
// in-app browser returns from Paystack, then gives up with "We couldn't
// confirm your payment yet." On bank transfer the webhook took 4m 06s, so the
// native buyer was guaranteed that message on a fully paid charge. Verify here
// too; the resolver is a no-op on every non-Paystack session.
import { orderMoneyLinesByToken } from "../_shared/orderMoneyLines.ts";
import { paystackVerifyTransaction } from "../_shared/paystack.ts";
import { resolvePaystackTicketReturn } from "../_shared/paystackTicketReturnVerify.ts";

serve(wrapEdgeHandler("ticket-checkout-status", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: ticketCorsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed" }, 405);
  }

  const body = await req.json().catch(() => ({}));
  const checkoutSessionId = typeof body.checkoutSessionId === "string"
    ? body.checkoutSessionId
    : "";
  const buyerStatusToken = typeof body.buyerStatusToken === "string"
    ? body.buyerStatusToken
    : "";
  if (!checkoutSessionId) {
    return jsonResponse({ error: "checkout_session_required" }, 400);
  }
  if (!buyerStatusToken) {
    return jsonResponse({ error: "buyer_status_token_required" }, 401);
  }

  const supabase = serviceClient();
  const { data: session, error } = await supabase
    .from("ticket_checkout_sessions")
    .select(
      "id, status, order_id, event_id, total_cents, currency, buyer_status_token_hash, revoked_at, reversal_state, stripe_payment_intent_id, expires_at",
    )
    .eq("id", checkoutSessionId)
    .maybeSingle();
  if (error) {
    logError("ticket-checkout-status session lookup failed", error, {
      fn: "ticket-checkout-status",
      checkoutSessionId,
    });
    return jsonResponse({
      error: "status_lookup_failed",
      detail: error.message,
    }, 500);
  }
  if (!session) {
    return jsonResponse({ error: "checkout_session_not_found" }, 404);
  }
  if (session.buyer_status_token_hash !== await sha256Hex(buyerStatusToken)) {
    return jsonResponse({ error: "buyer_status_token_invalid" }, 403);
  }

  // #1930: updated native clients ask for this immediately before presenting
  // PaymentSheet. It narrows stale-secret exposure but is not represented as a
  // server-authorized Stripe confirm; finalize/reversal remains the race owner.
  if (body.preflight === true) {
    const outcome = await ticketCheckoutPreflight(supabase, {
      checkoutSessionId,
      buyerStatusTokenHash: String(session.buyer_status_token_hash),
    });
    if (outcome === "error") {
      console.error(
        "[ticket-checkout-status] preflight admission check failed",
        checkoutSessionId,
      );
      // Issue #3281 (bundle 6c) — the admission check failed, not the sale.
      // Clients treat it as "not allowed now" and keep what they hold.
      return jsonResponse({ error: "checkout_check_failed" }, 503);
    }
    if (outcome !== "present_allowed") {
      return jsonResponse(
        outcome === "forbidden"
          ? { error: "buyer_status_token_invalid" }
          : checkoutUnavailableResponse(),
        outcome === "forbidden" ? 403 : 409,
      );
    }
    // Issue #3281 (bundle 6c) — the session's own seconds left, by the
    // server's clock, so a client reopening a held page it timed itself (for
    // example after the create's expiry read failed) learns the real limit.
    const preflightExpiresMs = typeof session.expires_at === "string"
      ? Date.parse(session.expires_at)
      : NaN;
    return jsonResponse({
      checkoutSessionId,
      status: "present_allowed",
      ...(Number.isFinite(preflightExpiresMs)
        ? {
          expiresInSeconds: Math.max(
            0,
            Math.floor((preflightExpiresMs - Date.now()) / 1000),
          ),
        }
        : {}),
    });
  }

  if (
    session.revoked_at != null ||
    session.reversal_state === "paid_reversal_pending" ||
    session.reversal_state === "paid_reversed"
  ) {
    return jsonResponse(checkoutUnavailableResponse(), 409);
  }

  // issue #2198 — ask Paystack before answering "no order yet". Authoritative
  // verification; the webhook stays a backstop and both remain idempotent
  // against each other (one shared finalize RPC). `not_paystack` short-circuits
  // before any network I/O, so the Stripe/free rails are unchanged.
  let orderId = session.order_id as string | null;
  let sessionStatus = session.status as string;
  if (!orderId) {
    const paystackReturn = await resolvePaystackTicketReturn(
      supabase,
      {
        id: String(session.id),
        stripe_payment_intent_id: session.stripe_payment_intent_id,
      },
      paystackVerifyTransaction,
    );
    if (paystackReturn.kind === "finalized") {
      orderId = paystackReturn.orderId;
      sessionStatus = "paid";
    } else if (paystackReturn.kind === "failed") {
      // Terminal. The bounded token lets the native/web caller say what
      // actually happened instead of spinning to the end of its poll budget.
      return jsonResponse({
        checkoutSessionId,
        status: "failed",
        order: null,
        error: paystackReturn.code,
      });
    }
  }

  if (!orderId) {
    // #2879 / #2947 slice 3 — additive queue fields only when the caller presents
    // the same device token used at join, bound to THIS checkoutSessionId.
    // Never leaks expires_at.
    const queueDeviceToken = typeof body.queueDeviceToken === "string"
      ? body.queueDeviceToken.trim().toLowerCase()
      : "";
    let queueFields: Record<string, unknown> = {};
    if (/^[0-9a-f]{64}$/.test(queueDeviceToken)) {
      const deviceHash = await sha256Hex(queueDeviceToken);
      const { data: entry } = await supabase
        .from("ticket_queue_entries")
        .select(
          "id, ticket_type_id, device_token_hash, admitted_at, released_at, release_reason",
        )
        .eq("checkout_session_id", checkoutSessionId)
        .eq("device_token_hash", deviceHash)
        .maybeSingle();
      if (entry) {
        if (entry.released_at != null) {
          queueFields = {
            queuePosition: null,
            aheadOfYou: null,
            gettingOne: null,
            holdSecondsRemaining: null,
            queueReleased: true,
            releaseReason: entry.release_reason ?? null,
          };
        } else if (entry.admitted_at != null) {
          const { data: holdSession } = await supabase
            .from("ticket_checkout_sessions")
            .select("expires_at")
            .eq("id", checkoutSessionId)
            .maybeSingle();
          const expiresRaw = holdSession?.expires_at;
          let holdSecondsRemaining: number | null = null;
          if (
            typeof expiresRaw === "string" &&
            expiresRaw !== "infinity" &&
            !expiresRaw.startsWith("infinity")
          ) {
            const ms = Date.parse(expiresRaw) - Date.now();
            holdSecondsRemaining = Number.isFinite(ms)
              ? Math.max(Math.ceil(ms / 1000), 0)
              : null;
          }
          queueFields = {
            queuePosition: null,
            aheadOfYou: null,
            gettingOne: null,
            holdSecondsRemaining,
            queueAdmitted: true,
          };
        } else if (typeof entry.ticket_type_id === "string") {
          const { data: state } = await supabase.rpc("issue_2947_queue_state", {
            p_ticket_type_id: entry.ticket_type_id,
            p_device_token_hash: deviceHash,
          });
          if (state && typeof state === "object") {
            const s = state as Record<string, unknown>;
            // Only trust position fields when the RPC still reports this
            // device as queued (not a newer entry for the same device).
            if (s.queued === true) {
              queueFields = {
                queuePosition: s.queuePosition ?? null,
                aheadOfYou: s.aheadOfYou ?? null,
                gettingOne: s.gettingOne ?? null,
                holdSecondsRemaining: null,
              };
            }
          }
        }
      }
    }
    return jsonResponse({
      checkoutSessionId,
      status: sessionStatus,
      order: null,
      ...queueFields,
    });
  }

  // deno-fmt-ignore -- #3281's append-only source contract audits this select literally.
  const { data: orderRow } = await supabase
    .from("orders")
    .select("tax_amount_cents, booked_start_at, buyer_email, buyer_phone_e164, buyer_user_id, purchased_by_user_id, total_cents, buyer_fees_cents, tax_cents, buyer_total_cents, event_date_id")
    .eq("id", orderId)
    .maybeSingle();
  const confirmation = await buildBuyerConfirmationPayload(supabase, {
    orderId,
    eventId: String(session.event_id),
    currency: String(session.currency ?? "GBP"),
    logPrefix: "[ticket-checkout-status]",
    order: (orderRow ?? undefined) as BuyerConfirmationOrderRow | undefined,
  });
  if (confirmation === null) {
    return jsonResponse({ error: "order_payload_failed" }, 500);
  }

  return jsonResponse({
    checkoutSessionId,
    status: sessionStatus,
    order: {
      orderId,
      eventId: session.event_id,
      paymentStatus: "paid",
      totalCents: session.total_cents,
      currency: String(session.currency ?? "GBP").trim(),
      ...confirmation,
      // #3281 — keep the provider-return reload field explicit and auditable.
      bookedStartAt: confirmation.bookedStartAt,
      notificationStatus: "queued",
      // Issue #5022 — list price, named reductions, fees, paid, still due.
      ...await orderMoneyLinesByToken(
        supabase,
        "ticket",
        orderId,
        String(session.buyer_status_token_hash),
      ),
    },
  });
}, {
  onError: (_err, requestId) =>
    jsonResponse({ error: "internal_error", requestId }, 500),
}));
