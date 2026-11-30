/**
 * Issue #4490 (follow-up to #3645 D1) — no cash over an open card bill.
 *
 * A Stripe tab bill marked failed (payment_intent.payment_failed) keeps a
 * PaymentIntent the guest can still pay (requires_payment_method). Taking cash
 * while it is open could charge the guest twice, so biz_venue_tab_close
 * refuses `tab_card_bill_open` until that PaymentIntent is cancelled. The edge
 * answers the refusal here: it cancels each such PaymentIntent on the venue's
 * account, stamps the order (issue_4490_mark_card_bill_cancelled), and the
 * caller closes again.
 *
 * It runs only AFTER the close RPC refused with tab_card_bill_open, so the
 * caller's rank, the Till guard and the tab state were already checked by the
 * database: a caller who may not close the tab never cancels anything.
 *
 * Stripe calls are injected so every branch is testable.
 */

// deno-lint-ignore no-explicit-any
type ServiceClient = any;
type Log = (message: string, detail?: Record<string, unknown>) => void;

export const TAB_CARD_BILL_OPEN = "tab_card_bill_open" as const;
export const MARK_CARD_BILL_CANCELLED_RPC = "issue_4490_mark_card_bill_cancelled";

export interface CardBillCancelDeps {
  retrievePaymentIntent: (
    paymentIntentId: string,
    stripeAccountId: string,
  ) => Promise<Record<string, unknown>>;
  cancelPaymentIntent: (
    paymentIntentId: string,
    stripeAccountId: string,
    idempotencyKey: string,
  ) => Promise<Record<string, unknown>>;
}

export type CardBillCancelResult =
  | { ok: true; cancelled: number }
  | { ok: false; code: "tab_bill_paid_by_card" | "internal_error" };

/** Statuses a guest can still pay: cancel them before any cash. */
const PAYABLE = new Set([
  "requires_payment_method",
  "requires_confirmation",
  "requires_action",
]);

/** Statuses where the guest's card payment went through or is going through. */
const PAID_OR_PAYING = new Set(["succeeded", "processing", "requires_capture"]);

export const cardBillCancelKey = (orderId: string): string =>
  `venue_card_bill_cancel:${orderId}`;

interface CardBillRow {
  id: string;
  stripe_payment_intent_id: string | null;
  stripe_account_id: string | null;
  metadata: Record<string, unknown> | null;
}

/**
 * Cancel every open card bill of the tab, then stamp it. `ok:true` means the
 * close may be tried again; `tab_bill_paid_by_card` means the guest's card
 * payment went through (the webhook settles the tab, never cash);
 * `internal_error` is retryable and nothing was closed.
 */
export async function cancelOpenCardBills(
  client: ServiceClient,
  sessionId: string,
  deps: CardBillCancelDeps,
  log: Log = console.error,
): Promise<CardBillCancelResult> {
  const { data, error } = await client
    .from("venue_orders")
    .select("id, stripe_payment_intent_id, stripe_account_id, metadata")
    .eq("session_id", sessionId)
    .eq("money_path", "mingla")
    .eq("provider", "stripe")
    .eq("payment_status", "failed")
    .not("stripe_payment_intent_id", "is", null);
  if (error || !Array.isArray(data)) {
    log("[venue-order-staff] card bill read failed", { sessionId });
    return { ok: false, code: "internal_error" };
  }
  const bills = (data as CardBillRow[]).filter((row) => {
    const metadata = row.metadata ?? {};
    return metadata.tab_settlement === true || metadata.tab_settlement === "true"
      ? !("provider_cancelled_at" in metadata)
      : false;
  });

  let cancelled = 0;
  for (const bill of bills) {
    const paymentIntentId = bill.stripe_payment_intent_id ?? "";
    const account = bill.stripe_account_id ?? "";
    if (paymentIntentId === "" || account === "") {
      log("[venue-order-staff] card bill has no account to cancel on", { orderId: bill.id });
      return { ok: false, code: "internal_error" };
    }
    let status: string;
    try {
      status = String((await deps.retrievePaymentIntent(paymentIntentId, account)).status ?? "");
      if (PAYABLE.has(status)) {
        status = String(
          (await deps.cancelPaymentIntent(paymentIntentId, account, cardBillCancelKey(bill.id)))
            .status ?? "",
        );
      }
    } catch {
      // The cancel may have raced the guest paying: never cash on a guess.
      log("[venue-order-staff] card bill cancel failed", { orderId: bill.id });
      return { ok: false, code: "internal_error" };
    }
    if (PAID_OR_PAYING.has(status)) {
      log("[venue-order-staff] card bill already paid", { orderId: bill.id, status });
      return { ok: false, code: "tab_bill_paid_by_card" };
    }
    if (status !== "canceled") {
      log("[venue-order-staff] card bill not cancelled", { orderId: bill.id, status });
      return { ok: false, code: "internal_error" };
    }
    const { error: stampError } = await client.rpc(MARK_CARD_BILL_CANCELLED_RPC, {
      p_order_id: bill.id,
      p_session_id: sessionId,
    });
    if (stampError) {
      // Cancelled at Stripe; a retry finds it canceled and stamps it.
      log("[venue-order-staff] card bill stamp failed", { orderId: bill.id });
      return { ok: false, code: "internal_error" };
    }
    cancelled += 1;
  }
  return { ok: true, cancelled };
}
