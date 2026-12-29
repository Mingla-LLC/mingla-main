/**
 * #5022: what the provider itself says about a venue order's card refund.
 *
 * News of a refund can be late, repeated or about an earlier try. When it
 * disagrees with what is recorded, the provider is asked and its answer is
 * what counts. Read only: nothing here sends money.
 */
import { listPaystackTransactionRefunds, paystackRefundCanonicalState } from "./paystackRefunds.ts";
import { apiHealthAlertRecipients } from "./secretBundle.ts";
import { stripeTicketRefund } from "./stripe.ts";
import { isStripeChargeId } from "./stripeChargeId.ts";
import { type OpsAlertEmailInput, sendOpsAlertEmail } from "./stripeOpsAlertEmail.ts";

// deno-lint-ignore no-explicit-any
type ServiceClient = any;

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
}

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

/** Every refund the provider made for this operation, any try, any state. Throws when it cannot be read. */
export async function providerRefundsFor(payment: RefundPayment): Promise<ProviderRefund[]> {
  if (payment.provider === "stripe") {
    if (!payment.provider_account_reference) throw new Error("source_refund_account_missing");
    // orch-strict-grep-allow stripe-no-idempotency-key — read-only; Stripe lists do not accept idempotency keys
    const page = await stripeTicketRefund().refunds.list(
      { ...stripeRefundTarget(payment.provider_payment_reference), limit: 100 },
      { stripeAccount: payment.provider_account_reference },
    );
    if (page.has_more) throw new Error("source_refund_history_incomplete");
    return (page.data as StripeRow[])
      .filter((row) => row.metadata?.source_refund_id === payment.id)
      .map((row) => ({
        id: String(row.id),
        amount: Number(row.amount ?? 0),
        state: stripeRefundState(row.status),
        attemptNo: tryNumber(row.metadata?.attempt_no),
      }));
  }
  const rows = await listPaystackTransactionRefunds({
    transaction: payment.provider_payment_reference,
    currency: payment.currency,
  });
  if (rows === null) throw new Error("source_refund_history_incomplete");
  const note = `mingla_source_refund:${payment.id}:`;
  return rows
    .filter((row) => row.merchantNote.toLowerCase().startsWith(note.toLowerCase()))
    .map((row) => ({
      id: row.id,
      amount: Number.isFinite(row.amount) ? row.amount : 0,
      state: paystackRefundCanonicalState(row.status),
      attemptNo: tryNumber(row.merchantNote.slice(note.length)),
    }));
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

export interface RefundNews {
  p_refund_id: string;
  p_leg_type: "buyer_refund" | "application_fee_reversal";
  p_attempt_no: number;
  p_event_key: string;
  p_provider_event_type: string;
  p_provider_event_id: string;
  p_next_state: SourceRefundState;
  p_amount_observed_cents: number;
  p_provider_operation_id: string | null;
  p_safe_reason_code: string;
}

/**
 * Records one piece of news. When it disagrees with what is recorded,
 * `askProvider` decides: the same answer is recorded as confirmed, another
 * answer means the news was old and changes nothing. An unreachable provider
 * throws, so a webhook is delivered again.
 */
export async function recordSourceRefundNews(
  client: ServiceClient,
  news: RefundNews,
  askProvider: () => Promise<SourceRefundState | null>,
  sendAlert: (input: OpsAlertEmailInput) => Promise<unknown> = sendOpsAlertEmail,
): Promise<Record<string, unknown>> {
  const call = async (args: RefundNews): Promise<Record<string, unknown> | null> => {
    const { data, error } = await client.rpc("record_source_refund_provider_event", args);
    if (error?.message === "refund_confirm_needed") return null;
    if (error) throw new Error(`source_refund_state_commit_failed:${error.message}`);
    return (data ?? {}) as Record<string, unknown>;
  };
  let result = await call(news);
  if (result === null) {
    if (await askProvider() !== news.p_next_state) return { ignored: true };
    result = await call({ ...news, p_safe_reason_code: "provider_status_confirmed" });
    if (result === null) throw new Error("source_refund_state_commit_failed:refund_confirm_needed");
  }
  if (result.review === true) {
    await alertRefundReview(news.p_refund_id, "refund_paid_twice", sendAlert);
  }
  return result;
}

const REVIEW_WORDS = {
  refund_paid_twice: {
    subject: "A guest may have been refunded twice",
    text: "The provider paid a venue card refund after it had already been sorted another way.",
  },
  refund_stopped_before_sending: {
    subject: "A venue card refund was stopped before it was sent",
    text: "Mingla's fee or the venue's account could not be matched with the provider, so nothing was sent. The guest is still owed the money.",
  },
  fee_not_given_back: {
    subject: "Mingla's fee on a refund was not given back",
    text: "The guest's refund is sorted, but the provider refused to return Mingla's fee to the venue.",
  },
} as const;

/** Tells Mingla's team that a person has to look. Admin already lists the refund; a lost email changes nothing. */
export async function alertRefundReview(
  refundId: string,
  kind: keyof typeof REVIEW_WORDS,
  sendAlert: (input: OpsAlertEmailInput) => Promise<unknown> = sendOpsAlertEmail,
): Promise<void> {
  try {
    await sendAlert({
      recipients: apiHealthAlertRecipients(),
      subject: REVIEW_WORDS[kind].subject,
      paragraphs: [REVIEW_WORDS[kind].text, `Refund ${refundId}. Open Refund operations in Mingla Admin.`],
      idempotencyKey: `${kind}:${refundId}`,
    });
  } catch {
    console.warn("source_refund_review_alert_failed", { refund_id: refundId, kind });
  }
}
