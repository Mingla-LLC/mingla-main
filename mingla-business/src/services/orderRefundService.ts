/**
 * orderRefundService — ORCH-0787 client-side wrapper for the refund-order edge function.
 *
 * Each call:
 *   - Generates a fresh idempotency key per user gesture (NOT per retry).
 *   - Invokes the edge function via supabase.functions.invoke with the Idempotency-Key header.
 *   - Throws a typed error on failure for the React Query mutation to surface.
 *
 * Caller (RefundSheet) keeps the idempotency key stable across retries within the same
 * sheet-open via a useRef; regenerates on each visible flip.
 */

import { supabase } from "./supabase";
import { randomId } from "../utils/randomId";
import type { OrderRecord } from "../store/orderStore";
// issue #3281 (bundle 5) — type only: the editor hands refundAllEventOrders
// the plan it already made, so this lazy chunk never carries refundAllPlan
// (a module two async chunks share lands in the eager web __common chunk).
import type { RefundAllPlan } from "./refundAllPlan";
import type { RefundAllRequest } from "./businessEvents";

export interface RefundOrderInput {
  orderId: string;
  lines: Array<{
    orderLineItemId: string;
    quantity: number;
    amountCents: number;
  }>;
  reason: string;
  idempotencyKey: string;
}

export interface RefundOrderResult {
  refundId: string;
  orderId: string;
  amountCents: number;
  currency: string;
  status: "pending_visibility" | "succeeded_positive" | "not_applicable";
  stripeRefundId: string | null;
  applicationFeeRefundedCents: number | null;
  applicationFeeRefundStatus: string;
  newPaymentStatus: "partial_refund" | "refunded" | null;
  processedAt: string | null;
  idempotentReplay: boolean;
}

export interface RefundOrderError extends Error {
  code:
    | "permission_denied"
    | "order_not_found"
    | "order_not_refundable"
    | "line_overrefund"
    | "line_item_not_found"
    | "reason_invalid_length"
    | "refund_amount_zero"
    // issue #3281 (bundle 5) — no line above 0 cents was sent.
    | "refund_lines_required"
    | "missing_payment_intent"
    | "stripe_declined"
    // issue #4271 — the refund did not go through and nothing was refunded;
    // the next Send must start a new refund (a new idempotency key).
    | "refund_failed"
    | "commit_failed_after_stripe_success"
    | "idempotency_key_required"
    | "refund_reconciliation_pending"
    | "refund_evidence_conflict"
    // issue #3281 — another refund on the order is still settling.
    | "refund_pending_on_order"
    | "unauthenticated"
    | "internal_error"
    | "network_error";
  detail?: string;
  httpStatus?: number;
  buyerRefundStatus?: string;
  applicationFeeRefundStatus?: string;
  applicationFeeRefundedCents?: number | null;
}

type RefundTruthErrorFields = Pick<
  RefundOrderError,
  | "buyerRefundStatus"
  | "applicationFeeRefundStatus"
  | "applicationFeeRefundedCents"
>;

const refundOrderError = (
  code: RefundOrderError["code"],
  message: string,
  detail?: string,
  httpStatus?: number,
  truth?: RefundTruthErrorFields,
): RefundOrderError => {
  const err = new Error(message) as RefundOrderError;
  err.code = code;
  if (detail !== undefined) err.detail = detail;
  if (httpStatus !== undefined) err.httpStatus = httpStatus;
  if (truth?.buyerRefundStatus !== undefined) {
    err.buyerRefundStatus = truth.buyerRefundStatus;
  }
  if (truth?.applicationFeeRefundStatus !== undefined) {
    err.applicationFeeRefundStatus = truth.applicationFeeRefundStatus;
  }
  if (truth?.applicationFeeRefundedCents !== undefined) {
    err.applicationFeeRefundedCents = truth.applicationFeeRefundedCents;
  }
  return err;
};

const refundLineBody = (
  line: RefundOrderInput["lines"][number],
): RefundAllRequest["lines"][number] => ({
  order_line_item_id: line.orderLineItemId,
  quantity: line.quantity,
  amount_cents: line.amountCents,
});

export const issueOrderRefund = async (
  input: RefundOrderInput,
): Promise<RefundOrderResult> => {
  const body = {
    order_id: input.orderId,
    lines: input.lines.map(refundLineBody),
    reason: input.reason,
  };

  let response: { data: unknown; error: unknown };
  try {
    response = await supabase.functions.invoke("refund-order", {
      body,
      headers: {
        "Idempotency-Key": input.idempotencyKey,
      },
    });
  } catch (err) {
    throw refundOrderError(
      "network_error",
      "Couldn't reach the refund service. Tap to try again.",
      err instanceof Error ? err.message : String(err),
    );
  }

  if (response.error) {
    // supabase-js wraps non-2xx as FunctionsHttpError with the response body accessible
    // via .context. Use duck-typing for RN polyfill safety.
    const ctx = (response.error as { context?: Response }).context;
    let payload: {
      error?: string;
      detail?: string;
      buyer_refund_status?: unknown;
      application_fee_refund_status?: unknown;
      application_fee_refunded_cents?: unknown;
      refund_outcome?: unknown;
    } | null = null;
    if (ctx && typeof ctx.text === "function") {
      try {
        const text = await ctx.text();
        payload = text.length > 0 ? JSON.parse(text) : null;
      } catch {
        payload = null;
      }
    }
    // issue #4271 — a provider refusal the server committed 'failed' is final.
    const code =
      payload?.refund_outcome === "failed"
        ? "refund_failed"
        : (payload?.error ?? "internal_error");
    const detail =
      payload?.detail ?? (response.error as Error).message ?? "Refund failed";
    if (
      code === "refund_reconciliation_pending" ||
      code === "refund_evidence_conflict"
    ) {
      const buyerRefundStatus = String(
        payload?.buyer_refund_status ?? "not_started",
      );
      const applicationFeeRefundStatus = String(
        payload?.application_fee_refund_status ?? "unknown_legacy",
      );
      const buyerTruth =
        buyerRefundStatus === "succeeded"
          ? "The buyer refund was issued."
          : "The buyer money has not moved.";
      const feeTruth =
        code === "refund_reconciliation_pending"
          ? "Mingla is still confirming the Mingla fee refund."
          : "The Mingla fee refund evidence needs review; no amount has been guessed.";
      const rawFeeAmount = payload?.application_fee_refunded_cents;
      const applicationFeeRefundedCents =
        typeof rawFeeAmount === "number" &&
        Number.isSafeInteger(rawFeeAmount) &&
        rawFeeAmount >= 0
          ? rawFeeAmount
          : null;
      throw refundOrderError(
        code,
        `${buyerTruth} ${feeTruth}`,
        detail,
        code === "refund_reconciliation_pending" ? 202 : 409,
        {
          buyerRefundStatus,
          applicationFeeRefundStatus,
          applicationFeeRefundedCents,
        },
      );
    }
    throw refundOrderError(
      code as RefundOrderError["code"],
      userMessageFor(code),
      detail,
    );
  }

  const data = response.data as Record<string, unknown>;
  const feeStatus = String(
    data.application_fee_refund_status ?? data.status ?? "unknown_legacy",
  );
  const buyerRefundStatus = String(
    data.buyer_refund_status ??
      (data.stripe_refund_id == null ? "not_started" : "succeeded"),
  );
  if (["awaiting_application_fee", "pending_visibility"].includes(feeStatus)) {
    throw refundOrderError(
      "refund_reconciliation_pending",
      buyerRefundStatus === "succeeded"
        ? "The buyer refund was issued. Mingla is still confirming the Mingla fee refund."
        : "The buyer money has not moved. Mingla is still preparing the refund.",
      feeStatus,
      202,
      { buyerRefundStatus, applicationFeeRefundStatus: feeStatus },
    );
  }
  if (
    [
      "application_fee_timeout",
      "application_fee_conflict",
      "fee_evidence_unavailable",
      "evidence_conflict",
      "rejected_preflight",
    ].includes(feeStatus)
  ) {
    throw refundOrderError(
      "refund_evidence_conflict",
      buyerRefundStatus === "succeeded"
        ? "The buyer refund was issued. The Mingla fee refund evidence needs review; no amount has been guessed."
        : "The buyer money has not moved. The refund needs review before Mingla can proceed.",
      feeStatus,
      409,
      { buyerRefundStatus, applicationFeeRefundStatus: feeStatus },
    );
  }
  return {
    refundId: String(data.refund_id ?? ""),
    orderId: String(data.order_id ?? input.orderId),
    amountCents: Number(data.amount_cents ?? 0),
    currency: typeof data.currency === "string" && data.currency.length === 3
      ? data.currency
      : (() => { throw refundOrderError("internal_error", "The refund currency is missing. Nothing has been guessed."); })(),
    status: String(
      data.application_fee_refund_status ?? data.status,
    ) as RefundOrderResult["status"],
    stripeRefundId:
      data.stripe_refund_id == null ? null : String(data.stripe_refund_id),
    applicationFeeRefundedCents:
      data.application_fee_refunded_cents == null
        ? null
        : Number(data.application_fee_refunded_cents),
    applicationFeeRefundStatus: feeStatus,
    newPaymentStatus:
      data.new_payment_status as RefundOrderResult["newPaymentStatus"],
    processedAt: data.processed_at == null ? null : String(data.processed_at),
    idempotentReplay: data.idempotent_replay === true,
  };
};

const userMessageFor = (code: string): string => {
  switch (code) {
    case "permission_denied":
      return "You don't have permission to refund this order.";
    case "order_not_found":
      return "Order not found.";
    case "order_not_refundable":
      return "This order can't be refunded in its current state.";
    case "line_overrefund":
      return "You can't refund more tickets than were purchased.";
    case "refund_pending_on_order":
      return "Another refund on this order is still going through. Try again once it finishes.";
    case "line_item_not_found":
      return "One of the ticket lines is missing. Refresh and try again.";
    case "reason_invalid_length":
      return "Refund reason must be 10–200 characters.";
    case "refund_amount_zero":
      return "Refund amount must be greater than zero.";
    // issue #3281 (bundle 5) — every line left is 0 (a free booking).
    case "refund_lines_required":
      return "This order has nothing left to refund.";
    case "missing_payment_intent":
      return "This order has no payment record. It may be a free order.";
    case "stripe_declined":
      return "The refund was declined. Try again in a moment.";
    case "refund_failed":
      return "The refund didn't go through, so nothing was refunded. Tap Send to try again.";
    case "commit_failed_after_stripe_success":
      return "The refund was issued but we couldn't update the app. Refresh to confirm.";
    case "unauthenticated":
      return "You're signed out. Please sign in and try again.";
    case "idempotency_key_required":
      return "Couldn't process the refund. Tap to try again.";
    case "network_error":
      return "Couldn't reach the refund service. Check your connection.";
    default:
      return "Couldn't issue the refund. Tap to try again.";
  }
};

// ============================================================
// ORCH-1047 — "Refund all & proceed" bulk refund
// ============================================================

export interface BulkRefundResult {
  refundedOrderIds: string[];
  failed: Array<{ orderId: string; buyerName: string; error: string }>;
}

/**
 * Full-refund line set for an order — every line's remaining (unrefunded)
 * quantity at its purchase unit price. Mirrors RefundSheet's "full" mode line
 * builder verbatim so the per-line cents match the tested single-refund path.
 */
const fullRefundLines = (order: OrderRecord): RefundOrderInput["lines"] =>
  order.lines
    // #4830 — a free line is never sent (free_line_not_refundable); its
    // tickets are cancelled by the server with the paid ones.
    .filter(
      (l) =>
        l.quantity - l.refundedQuantity > 0 &&
        (l.freeWithOrderLineItemId ?? null) === null,
    )
    .map((l) => ({
      orderLineItemId: l.orderLineItemId ?? "",
      quantity: l.quantity - l.refundedQuantity,
      amountCents: Math.round(
        (l.quantity - l.refundedQuantity) * l.unitPriceGbpAtPurchase * 100,
      ),
    }))
    // issue #3281 (bundle 5) — refund-order drops a 0-cent line (a free add-on
    // a paid order carries); its tickets go with the paid ones.
    .filter((l) => l.amountCents > 0);

/**
 * issue #3281 (bundle 7c) — what refund-all will send, order by order, as the
 * refund RPC takes it. business_preflight_refund_all_save rehearses exactly
 * these, so both come from fullRefundLines.
 */
export const refundAllRequests = (
  plan: Pick<RefundAllPlan, "refundable">,
): RefundAllRequest[] =>
  plan.refundable
    .map((order) => ({
      order_id: order.id,
      lines: fullRefundLines(order).map(refundLineBody),
    }))
    .filter((request) => request.lines.length > 0);

/**
 * Refund every still-live order for an event in full, sequentially (respects
 * Stripe rate limits; each call gets its own idempotency key so a retry of the
 * whole batch doesn't double-charge a refund that already succeeded — failed
 * ones simply re-attempt). Returns which orders refunded and which failed; the
 * caller (EditPublishedScreen "Refund all & proceed") decides whether to apply
 * the schedule change and how to report partial failure.
 *
 * issue #3281 (bundle 5) — only the orders planRefundAll calls refundable
 * (`plan` is planRefundAll's result over the event's orders, made by the
 * caller): guest-list, free and door-sale orders are never sent (refund-order
 * can't refund them), nor are a paid order's £0 lines; their tickets stay
 * valid, so the editor never runs refund-all while any of them is left.
 */
export const refundAllEventOrders = async (
  plan: Pick<RefundAllPlan, "refundable">,
  reason: string,
): Promise<BulkRefundResult> => {
  const result: BulkRefundResult = { refundedOrderIds: [], failed: [] };
  for (const order of plan.refundable) {
    const lines = fullRefundLines(order);
    if (lines.length === 0) continue;
    try {
      await issueOrderRefund({
        orderId: order.id,
        lines,
        reason,
        idempotencyKey: randomId(),
      });
      result.refundedOrderIds.push(order.id);
    } catch (e) {
      result.failed.push({
        orderId: order.id,
        buyerName: order.buyer?.name ?? "Buyer",
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return result;
};
