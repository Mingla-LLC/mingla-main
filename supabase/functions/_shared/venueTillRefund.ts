/**
 * #5022: before the venue gives the money back another way, the provider is
 * asked whether the card refund it stopped could still pay the guest.
 */
import {
  alertRefundReview,
  askBeforeRetry,
  liveProviderRefund,
  type ProviderAnswer,
  type ProviderRefund,
  recordSourceRefundNews,
  type RefundPayment,
  RefundRetryUnavailable,
} from "./sourceRefundProvider.ts";

// deno-lint-ignore no-explicit-any
type ServiceClient = any;

/** What the provider holds for a Till payment, before its card refund is sent again. */
export async function askTillRefundProvider(client: ServiceClient, paymentId: string): Promise<ProviderAnswer> {
  const { data, error } = await client.from("venue_till_payments").select("carrier_order_id").eq("id", paymentId).maybeSingle();
  if (error) throw new RefundRetryUnavailable("till_refund_lookup_failed");
  // Paid by card: the order that carries the payment. Other payments have no card refund, and the database says so.
  return data?.carrier_order_id
    ? await askBeforeRetry(client, String(data.carrier_order_id), (id) => alertRefundReview(id, "refund_paid_twice"))
    : [];
}

/** The card refund stopped without a clear answer: only the provider knows whether it was made. */
const NO_CLEAR_ANSWER = [
  "paystack_refund_transaction_state_ambiguous",
  "paystack_refund_duplicate_ambiguous",
  "refund_unanswered",
];

const COLUMNS =
  "id,provider,currency,provider_payment_reference,provider_account_reference,active_buyer_attempt_no,buyer_state,last_error_code";

/**
 * - "stopped": the card refund cannot pay the guest, so the money may be given back.
 * - "alive": the provider still holds it, or paid it. That is now recorded.
 * - "unknown": the provider could not be asked and its last answer was not clear.
 */
export async function stoppedCardRefund(
  client: ServiceClient,
  paymentId: string,
  ask: (payment: RefundPayment) => Promise<ProviderRefund | null> = liveProviderRefund,
): Promise<"stopped" | "alive" | "unknown"> {
  const made = await client.from("venue_till_refunds").select("source_refund_id")
    .eq("payment_id", paymentId).not("source_refund_id", "is", null);
  if (made.error) throw new Error("till_refund_lookup_failed");
  const ids = ((made.data ?? []) as Array<{ source_refund_id: string }>).map((row) => row.source_refund_id);
  if (ids.length === 0) return "stopped";
  const { data, error } = await client.from("source_refunds").select(COLUMNS)
    .in("id", ids).eq("buyer_state", "failed_terminal").limit(1);
  if (error) throw new Error("till_refund_lookup_failed");
  const refund = data?.[0];
  if (!refund) return "stopped"; // Nothing to give back: the database says why.
  let live: ProviderRefund | null;
  try {
    live = await ask(refund);
  } catch {
    return NO_CLEAR_ANSWER.includes(String(refund.last_error_code)) ? "unknown" : "stopped";
  }
  // Paystack waits for bank details that only a link of ours can send, and the
  // link of a refund that did not go through is closed.
  if (!live || (refund.provider === "paystack" && live.state === "needs_attention")) return "stopped";
  const found = live;
  await recordSourceRefundNews(client, {
    p_refund_id: refund.id,
    p_leg_type: "buyer_refund",
    p_attempt_no: found.attemptNo ?? Math.max(1, Number(refund.active_buyer_attempt_no)),
    p_event_key: `till-check:${refund.id}:${found.id}:${found.state}:${refund.active_buyer_attempt_no}`,
    p_provider_event_type: "till_reconciliation",
    p_provider_event_id: found.id,
    p_next_state: found.state,
    p_amount_observed_cents: found.amount,
    p_provider_operation_id: found.id,
    p_safe_reason_code: "provider_status_confirmed",
  }, () => Promise.resolve(found.state));
  return "alive";
}
