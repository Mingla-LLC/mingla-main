import { providerRefundState, recordSourceRefundNews } from "./sourceRefundProvider.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { applyAdCreditWithdrawFromPaystackRefund } from "./adCreditWebhook.ts";
import { planV2SchemaAvailable } from "./installments/planV2Schema.ts";
import {
  applyOverpaymentRefundEvent,
  paystackOverpaymentRefundEvent,
} from "./installments/overpaymentRefunds.ts";
import { installmentOpsAlert } from "./installments/installmentOpsAlert.ts";
import type { OrderRefundWebhookOutcome } from "./orderRefundWebhookOutcome.ts";
import { fireRefundProcessedNotification } from "./businessNotifyTriggers.ts";

function text(value: unknown): string {
  return typeof value === "string"
    ? value
    : value === null || value === undefined
    ? ""
    : String(value);
}

function transactionReference(data: Record<string, unknown>): string {
  const direct = text(data.transaction_reference);
  if (direct) return direct;
  if (data.transaction && typeof data.transaction === "object") {
    return text((data.transaction as Record<string, unknown>).reference);
  }
  return "";
}

export async function handlePaystackRefundEvent(
  supabase: SupabaseClient,
  eventName:
    | "refund.pending"
    | "refund.processing"
    | "refund.needs-attention"
    | "refund.processed"
    | "refund.failed",
  data: Record<string, unknown>,
  deps: { notifyRefund: typeof fireRefundProcessedNotification } = {
    notifyRefund: fireRefundProcessedNotification,
  },
): Promise<OrderRefundWebhookOutcome | void> {
  const providerRefundId = text(data.id);
  let merchantNote = text(data.merchant_note);
  let transaction = transactionReference(data);

  if ((!merchantNote || !transaction) && providerRefundId) {
    const { data: attempt, error } = await supabase
      .from("paystack_refund_attempts")
      .select("merchant_note, transaction_reference")
      .eq("provider_refund_id", providerRefundId)
      .maybeSingle();
    if (error) {
      throw new Error(
        `paystack_refund_attempt_lookup_failed: ${error.message}`,
      );
    }
    merchantNote = merchantNote || text(attempt?.merchant_note);
    transaction = transaction || text(attempt?.transaction_reference);
  }
  // issue #4522 (T3-1 / T3-2) — a trip overpayment refund (its stored refund
  // id, or its merchant note mingla_overpay_refund:<id>:<n>), or a refund made
  // in the dashboard on a transaction that carries an unreturned overpayment
  // (often with no merchant note at all), resolves that overpayment; it is
  // never dropped as an unknown marker. Nothing to match before #4522 is applied.
  if (
    (providerRefundId || merchantNote) && transaction &&
    await planV2SchemaAvailable(supabase)
  ) {
    const overpaymentHandled = await applyOverpaymentRefundEvent(
      supabase,
      paystackOverpaymentRefundEvent(
        eventName,
        providerRefundId,
        merchantNote,
        transaction,
        Number(data.amount ?? data.deducted_amount ?? 0),
      ),
      installmentOpsAlert,
    );
    if (overpaymentHandled) return;
  }
  // toward #3697 Wave 7c — Ads-credit withdraw (merchant_note ad_credit_wd:*).
  if (
    await applyAdCreditWithdrawFromPaystackRefund(supabase, eventName, {
      id: providerRefundId || data.id,
      merchant_note: merchantNote,
    })
  ) {
    return;
  }
  // The gig refund workflow records its provider result on its own ledger.
  if (merchantNote.startsWith("gig_refund:")) return;

  // #1221 markers are resolved before every legacy order/trip/venue marker.
  const typedMatch = merchantNote.match(
    /^mingla_source_refund:([0-9a-f-]{36}):([1-9][0-9]*)$/i,
  );
  if (typedMatch) {
    const refundId = typedMatch[1];
    const attemptNo = Number(typedMatch[2]);
    const { data: operation, error: operationError } = await supabase
      .from("source_refunds")
      .select(
        "id,source_type,provider,currency,buyer_refund_requested_cents,provider_payment_reference,provider_account_reference,active_buyer_attempt_no",
      )
      .eq("id", refundId).eq("provider", "paystack").maybeSingle();
    if (operationError || !operation) {
      throw new Error("source_refund_exact_match_missing");
    }
    const observedAmount = Number(data.amount ?? data.deducted_amount ?? 0);
    if (
      transaction !== operation.provider_payment_reference ||
      (observedAmount > 0 &&
        observedAmount !== operation.buyer_refund_requested_cents) ||
      // #5022: a venue order's refund takes late news of an earlier try.
      (operation.source_type !== "venue_menu_order" &&
        attemptNo < Number(operation.active_buyer_attempt_no ?? 0))
    ) {
      throw new Error("source_refund_provider_evidence_mismatch");
    }
    const nextState = eventName === "refund.processed"
      ? "processed"
      : eventName === "refund.needs-attention"
      ? "needs_attention"
      : eventName === "refund.failed"
      ? "failed_terminal"
      : "provider_pending";
    const eventId = `paystack-refund:${
      providerRefundId || merchantNote
    }:${eventName}`;
    await recordSourceRefundNews(supabase, {
      p_refund_id: refundId,
      p_leg_type: "buyer_refund",
      p_attempt_no: attemptNo,
      p_event_key: eventId,
      p_provider_event_type: eventName,
      p_provider_event_id: eventId,
      p_next_state: nextState,
      p_amount_observed_cents: Math.max(0, Math.trunc(observedAmount)),
      p_provider_operation_id: providerRefundId || null,
      p_safe_reason_code: eventName === "refund.failed"
        ? "paystack_verified_failed"
        : "paystack_verified_lifecycle",
    }, operation.source_type === "venue_menu_order"
      ? () => providerRefundState(operation, providerRefundId || null, attemptNo)
      : null);
    return;
  }

  let sourceType: "order" | "venue_reservation";
  let sourceId: string;
  let localRefundId: string | null = null;
  let amountCents = Number(data.amount ?? data.deducted_amount ?? 0);

  const orderMatch = merchantNote.match(
    /^mingla_(?:admin_)?refund:([0-9a-f-]{36})$/i,
  );
  const tripMatch = merchantNote.match(
    /^mingla_trip_refund:([0-9a-f-]{36}):/,
  );
  const venueMatch = merchantNote.match(
    /^mingla_venue_refund:([0-9a-f-]{36})$/i,
  );

  if (orderMatch || tripMatch) {
    localRefundId = (orderMatch ?? tripMatch)?.[1] ?? null;
    const { data: refund, error } = await supabase
      .from("refunds")
      .select("order_id, amount_cents")
      .eq("id", localRefundId)
      .maybeSingle();
    if (error || !refund?.order_id) {
      throw new Error(
        `paystack_refund_local_row_missing: ${error?.message ?? localRefundId}`,
      );
    }
    sourceType = "order";
    sourceId = String(refund.order_id);
    if (!Number.isFinite(amountCents) || amountCents <= 0) {
      amountCents = Number(refund.amount_cents ?? 0);
    }
  } else if (venueMatch) {
    sourceType = "venue_reservation";
    const reservationId = venueMatch[1];
    const { data: checkoutSession, error: checkoutError } = await supabase
      .from("reservation_checkout_sessions")
      .select("id")
      .eq("reservation_id", reservationId)
      .eq("status", "completed")
      .maybeSingle();
    if (checkoutError || !checkoutSession?.id) {
      throw new Error(
        `paystack_reservation_checkout_lookup_failed: ${
          checkoutError?.message ?? reservationId
        }`,
      );
    }
    sourceId = String(checkoutSession.id);
    if (!Number.isFinite(amountCents) || amountCents <= 0) {
      const { data: reservation, error } = await supabase
        .from("reservations")
        .select("fee_cents")
        .eq("id", reservationId)
        .maybeSingle();
      if (error) {
        throw new Error(
          `paystack_reservation_refund_lookup_failed: ${error.message}`,
        );
      }
      amountCents = Number(reservation?.fee_cents ?? 0);
    }
  } else {
    const providerTime = text(data.updatedAt ?? data.updated_at);
    const time = Date.parse(providerTime);
    const madeAt = Date.parse(text(data.createdAt ?? data.created_at));
    const nestedTransaction = data.transaction &&
        typeof data.transaction === "object"
      ? data.transaction as Record<string, unknown>
      : {};
    const { data: outcome, error } = await supabase.rpc(
      "issue_3645_reconcile_paystack_dashboard_refund",
      {
        p_provider_refund_id: providerRefundId,
        p_transaction_reference: transaction,
        p_merchant_note: merchantNote || null,
        p_currency: text(data.currency ?? nestedTransaction.currency) || null,
        p_amount_cents: Number.isSafeInteger(amountCents) &&
            amountCents <= 2147483647
          ? amountCents
          : null,
        p_status: eventName === "refund.processed"
          ? "processed"
          : eventName === "refund.failed"
          ? "failed"
          : "accepted",
        p_event_at: Number.isFinite(time) ? new Date(time).toISOString() : null,
      },
    );
    if (error || !outcome) {
      throw new Error(
        `dashboard_refund_reconciliation_failed: ${
          error?.message ?? "empty_result"
        }`,
      );
    }
    // #5022: no ticket order's payment. A phone order's counts towards what its guest has had back.
    if ((outcome as OrderRefundWebhookOutcome).status === "unmatched") {
      const { data: ofOrder, error: outsideError } = await supabase.rpc("issue_5022_order_outside_refund", {
        p_provider: "paystack",
        p_payment_reference: transaction,
        p_account: null,
        p_provider_refund_id: providerRefundId,
        p_amount_minor: Math.max(0, Math.trunc(amountCents)),
        p_currency: text(data.currency ?? nestedTransaction.currency) || null,
        p_failed: eventName === "refund.failed",
        p_made_at: Number.isFinite(madeAt) ? new Date(madeAt).toISOString() : null,
      });
      if (outsideError) throw new Error(`outside_refund_commit_failed: ${outsideError.message}`);
      if (ofOrder === true) return { status: "matched" };
    }
    return outcome as OrderRefundWebhookOutcome;
  }

  const { error } = await supabase.rpc("record_paystack_refund_outcome", {
    p_source_type: sourceType,
    p_source_id: sourceId,
    p_local_refund_id: localRefundId,
    p_transaction_reference: transaction,
    p_merchant_note: merchantNote,
    p_provider_refund_id: providerRefundId || null,
    p_amount_cents: Math.max(0, Math.trunc(amountCents)),
    p_status: eventName === "refund.processed"
      ? "processed"
      : eventName === "refund.failed"
      ? "failed"
      : "accepted",
    p_error_message: eventName === "refund.failed"
      ? text(data.reason) || "paystack_refund_failed"
      : null,
  });
  if (error) {
    throw new Error(`record_paystack_refund_outcome_failed: ${error.message}`);
  }
  // #4931 F-3: a processed Paystack refund on an order tells the brand's owner
  // and finance, as a Stripe refund does. Keyed on the provider refund id, so a
  // replayed event adds no row. Never throws.
  if (sourceType === "order" && eventName === "refund.processed") {
    await deps.notifyRefund(supabase as never, {
      brandId: null,
      brandFromOrder: true,
      orderId: sourceId,
      refundId: `paystack:${providerRefundId || localRefundId || merchantNote}`,
      amountCents: Math.max(0, Math.trunc(amountCents)),
      currency: text(data.currency) || null,
    });
  }
}
