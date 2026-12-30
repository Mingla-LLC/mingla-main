/**
 * #5022: the refunds a provider holds for one payment, as the provider tells
 * it. Nothing here sends money or writes to anybody.
 */
import { getPaystackRefund, listPaystackTransactionRefunds, paystackRefundCanonicalState } from "./paystackRefunds.ts";
import { stripeTicketRefund } from "./stripe.ts";
import { isStripeChargeId } from "./stripeChargeId.ts";

export type SourceRefundState =
  | "queued"
  | "provider_pending"
  | "needs_attention"
  | "processed"
  | "failed_retryable"
  | "failed_terminal"
  /** #5022: the venue gave the money back another way. */
  | "cancelled_no_refund_due";

/** The parts of a refund operation needed to ask its provider about it. */
export interface RefundPayment {
  id: string;
  provider: "stripe" | "paystack";
  currency: string;
  provider_payment_reference: string;
  provider_account_reference: string | null;
}

/** The parts of a Stripe refund this reads (the Deno SDK types are runtime provided). */
export interface StripeRow {
  id: string;
  amount: number;
  /** On an application fee: how much of it went back. */
  amount_refunded?: number;
  status?: string | null;
  created?: number | null;
  metadata?: Record<string, string> | null;
  /** While Stripe waits for the guest: until when, and whether it could write to them. */
  next_action?: {
    display_details?: {
      expires_at?: number | null;
      email_sent?: { email_sent_at?: number | null } | null;
    } | null;
  } | null;
}

/** One refund the provider holds for this operation. */
export interface ProviderRefund {
  id: string;
  amount: number;
  state: SourceRefundState;
  /** Which try made it, when the provider's record says so. */
  attemptNo: number | null;
  /** Stripe called it off, which is not that it failed (see REFUND_CANCELED). */
  canceled?: boolean;
}

/**
 * The event type under which a refund that Stripe called off is written down.
 * One that failed closes the payment to other refunds; one called off does not
 * (issue_5022_card_refunds_closed).
 */
export const REFUND_CANCELED = "refund.canceled";

export function stripeRefundState(status: string | null | undefined): SourceRefundState {
  switch ((status ?? "").toLowerCase()) {
    case "succeeded":
      return "processed";
    case "failed":
    case "canceled":
      return "failed_terminal";
    case "requires_action":
      return "needs_attention";
    default:
      return "provider_pending";
  }
}

/** Stripe names a charge and a payment differently; a refund is asked for by the one we hold. */
export function stripeRefundTarget(reference: string): { charge: string } | { payment_intent: string } {
  return isStripeChargeId(reference) ? { charge: reference } : { payment_intent: reference };
}

export interface PaymentRefund extends ProviderRefund {
  /** The source refund that made it; null when Mingla did not. */
  operationId: string | null;
  /** When the provider made it. */
  madeAt: string | null;
}

/** Every refund of this payment, any try, any state. Throws when it cannot be read. */
async function listProviderRefunds(payment: RefundPayment): Promise<PaymentRefund[]> {
  if (payment.provider === "stripe") {
    if (!payment.provider_account_reference) throw new Error("source_refund_account_missing");
    // orch-strict-grep-allow stripe-no-idempotency-key — read-only; Stripe lists do not accept idempotency keys
    const page = await stripeTicketRefund().refunds.list(
      { ...stripeRefundTarget(payment.provider_payment_reference), limit: 100 },
      { stripeAccount: payment.provider_account_reference },
    );
    if (page.has_more) throw new Error("source_refund_history_incomplete");
    return (page.data as StripeRow[]).map((row) => ({
      id: String(row.id),
      amount: Number(row.amount ?? 0),
      state: stripeRefundState(row.status),
      ...(row.status === "canceled" ? { canceled: true } : {}),
      attemptNo: tryNumber(row.metadata?.attempt_no),
      operationId: row.metadata?.source_refund_id ?? null,
      madeAt: timeOf(Number(row.created) * 1000),
    }));
  }
  const rows = await listPaystackTransactionRefunds({
    transaction: payment.provider_payment_reference,
    currency: payment.currency,
  });
  if (rows === null) throw new Error("source_refund_history_incomplete");
  return rows.map((row) => {
    const ours = row.merchantNote.match(/^mingla_source_refund:([^:]+):(.*)$/i);
    return {
      id: row.id,
      amount: Number.isFinite(row.amount) ? row.amount : 0,
      state: paystackRefundCanonicalState(row.status),
      attemptNo: tryNumber(ours?.[2]),
      operationId: ours?.[1].toLowerCase() ?? null,
      madeAt: timeOf(Date.parse(row.createdAt)),
    };
  });
}

/** Every refund the provider made for this operation. Throws when it cannot be read. */
export async function providerRefundsFor(payment: RefundPayment): Promise<ProviderRefund[]> {
  return (await listProviderRefunds(payment)).filter((row) => row.operationId === payment.id)
    .map(({ operationId: _, madeAt: __, ...row }) => row);
}

function timeOf(milliseconds: number): string | null {
  return Number.isFinite(milliseconds) && milliseconds > 0 ? new Date(milliseconds).toISOString() : null;
}

function tryNumber(value: unknown): number | null {
  return /^[1-9][0-9]{0,5}$/.test(String(value ?? "")) ? Number(value) : null;
}

/** What the provider says now about one of them, by its id, else by the try that made it. */
export async function providerRefundState(
  payment: RefundPayment,
  refundId: string | null,
  attemptNo?: number,
): Promise<SourceRefundState | null> {
  const rows = await providerRefundsFor(payment);
  const row = refundId === null
    ? rows.find((candidate) => candidate.attemptNo === attemptNo)
    : rows.find((candidate) => candidate.id === refundId);
  return row?.state ?? null;
}

/** The refund that has paid the guest, or still can. A paid one wins, then one on its way. */
export async function liveProviderRefund(payment: RefundPayment): Promise<ProviderRefund | null> {
  const live = (await providerRefundsFor(payment)).filter((row) => row.state !== "failed_terminal");
  return live.find((row) => row.state === "processed") ??
    live.find((row) => row.state !== "needs_attention") ?? live[0] ?? null;
}

/** A retry was not sent: the provider did not say what it holds, or rows were busy. Trying again is safe. */
export class RefundRetryUnavailable extends Error {}

// deno-lint-ignore no-explicit-any
type ServiceClient = any;

/** The venue order whose card refund did not go through, when this refund is one. Nothing about the guest is read. */
export async function failedOrderRefund(client: ServiceClient, refundId: string): Promise<string | null> {
  const { data } = await client.from("source_refunds").select("source_type,source_id,buyer_state").eq("id", refundId).maybeSingle();
  return data?.source_type === "venue_menu_order" && data.buyer_state === "failed_terminal" ? String(data.source_id) : null;
}

/** Every refund the provider holds for an order's payment, as the database reads it (issue_5022_order_provider_said). */
export type ProviderAnswer = PaymentRefund[];

/**
 * I-5022-ASK-BEFORE-TRYING-AGAIN: before a venue order's card refund is sent
 * again, its provider says what it has already given back on that payment. Where
 * that disagrees with one of ours (it failed here and still pays the guest
 * there, or a second try was paid as well) it is recorded first. Refunds that
 * Mingla did not make are counted by the database, from the rows returned here.
 * Throws `RefundRetryUnavailable` without a clear answer: then nothing is sent.
 */
export async function askBeforeRetry(
  client: ServiceClient,
  orderId: string,
  onPaidTwice: (refundId: string) => Promise<unknown> = () => Promise.resolve(),
): Promise<ProviderAnswer> {
  try {
    const { data, error } = await client.from("source_refunds")
      .select("id,provider,currency,provider_payment_reference,provider_account_reference,buyer_state,active_buyer_attempt_no")
      .eq("source_type", "venue_menu_order").eq("source_id", orderId).order("requested_at");
    if (error) throw new Error(String(error.message));
    const ours = (data ?? []) as (RefundPayment & { buyer_state: string; active_buyer_attempt_no: number })[];
    if (ours.length === 0) return [];
    const rows = await listProviderRefunds(ours[0]);
    for (const refund of ours) {
      const failed = refund.buyer_state === "failed_terminal";
      const active = Math.max(1, Number(refund.active_buyer_attempt_no));
      const news = rows.filter((row) =>
        row.operationId === refund.id && (failed
          // Paystack waits for bank details that only a link of ours can send,
          // and the link of a refund that did not go through is closed.
          ? row.state !== "failed_terminal" && !(refund.provider === "paystack" && row.state === "needs_attention")
          : row.state === "processed" && (refund.buyer_state === "cancelled_no_refund_due" || (row.attemptNo ?? 1) !== active))
      ).sort((a, b) => Number(b.state === "processed") - Number(a.state === "processed"));
      for (const row of news) {
        const { data: recorded, error: refused } = await callAgain<{ data: { review?: boolean } | null; error: { code?: string; message?: string } | null }>(() =>
          client.rpc("record_source_refund_provider_event", {
            p_refund_id: refund.id,
            p_leg_type: "buyer_refund",
            p_attempt_no: row.attemptNo ?? 1,
            p_event_key: `ask:${refund.id}:${row.id}:${row.state}${failed ? `:${crypto.randomUUID()}` : ""}`,
            p_provider_event_type: "retry_reconciliation",
            p_provider_event_id: row.id,
            p_next_state: row.state,
            p_amount_observed_cents: row.amount,
            p_provider_operation_id: row.id,
            p_safe_reason_code: "provider_status_confirmed",
          })
        );
        if (refused) throw new Error(String(refused.message));
        if (recorded?.review === true) await onPaidTwice(refund.id);
      }
    }
    return rows;
  } catch (caught) {
    const why = caught instanceof Error ? caught.message : String(caught);
    console.warn("refund_retry_provider_unread", { order_id: orderId, error: why });
    throw new RefundRetryUnavailable(why);
  }
}

/** News of a refund that somebody made in the provider's dashboard. */
export interface DashboardRefundNews {
  provider: "stripe" | "paystack";
  paymentReference: string | null;
  account: string | null;
  refundId: string | null;
  amount: number;
  currency: string | null;
  failed: boolean;
  madeAt: string | null;
}

/**
 * When the payment is a phone order's, it counts towards what its guest has
 * had back. News that says it was made or paid may be old, so the provider is
 * asked how it stands now (I-5022-DASHBOARD-REFUND-READ-FIRST). Without a clear
 * answer this throws: nothing is counted, and the webhook is sent again.
 * False when it is no order's payment.
 */
export async function noteDashboardRefund(client: ServiceClient, news: DashboardRefundNews): Promise<boolean> {
  const tell = async (failed: boolean, read: boolean): Promise<string> => {
    const { data, error } = await client.rpc("issue_5022_order_outside_refund", {
      p_provider: news.provider,
      p_payment_reference: news.paymentReference,
      p_account: news.account,
      p_provider_refund_id: news.refundId,
      p_amount_minor: news.amount,
      p_currency: news.currency,
      p_failed: failed,
      p_made_at: news.madeAt,
      p_read: read,
    });
    if (error) throw new Error(`outside_refund_commit_failed: ${error.message}`);
    return String(data);
  };
  let said = await tell(news.failed, false);
  if (said === "ask") {
    const id = String(news.refundId);
    let state: SourceRefundState;
    if (news.provider === "paystack") {
      state = paystackRefundCanonicalState((await getPaystackRefund(id)).status);
    } else {
      const row: StripeRow = await stripeTicketRefund().refunds.retrieve(id, {}, news.account ? { stripeAccount: news.account } : undefined);
      if (!row.status) throw new Error("outside_refund_state_unknown");
      state = stripeRefundState(row.status);
    }
    if (state === "failed_retryable") throw new Error("outside_refund_state_unknown");
    said = await tell(state === "failed_terminal", true);
  }
  return said === "noted";
}

const BUSY = ["40P01", "40001", "55P03", "57014"];

/** Two taps, or a tap and a message, can want the same rows at once: the one that lost asks again. Throws `RefundRetryUnavailable` when it stays busy. */
export async function callAgain<T extends { error: { code?: string; message?: string } | null }>(
  call: () => PromiseLike<T>,
): Promise<T> {
  for (let tries = 1;; tries += 1) {
    const result = await call();
    if (!result.error || !BUSY.includes(String(result.error.code))) return result;
    if (tries === 4) throw new RefundRetryUnavailable(String(result.error.message));
    await new Promise((done) => setTimeout(done, tries * 50 + Math.random() * 100));
  }
}
