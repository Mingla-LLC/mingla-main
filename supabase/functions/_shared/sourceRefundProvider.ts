/**
 * #5022: what the provider itself says about a venue order's card refund.
 *
 * News of a refund can be late, repeated or about an earlier try. When it
 * disagrees with what is recorded, the provider is asked and its answer is
 * what counts. Read only: nothing here sends money.
 */
import { apiHealthAlertRecipients } from "./secretBundle.ts";
import { providerRefundsFor, REFUND_CANCELED, type RefundPayment, type SourceRefundState } from "./sourceRefundReads.ts";
import { type OpsAlertEmailInput, sendOpsAlertEmail } from "./stripeOpsAlertEmail.ts";

export * from "./sourceRefundReads.ts";

// deno-lint-ignore no-explicit-any
type ServiceClient = any;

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
 * Records one piece of news. When news of a venue order's refund disagrees with
 * what is recorded, `askProvider` decides: the same answer is recorded as
 * confirmed, another answer means the news was old and changes nothing. An
 * unreachable provider throws, so a webhook is delivered again, and the sweep
 * asks as well (`checkSourceRefund`). Other refunds pass no `askProvider`.
 */
export async function recordSourceRefundNews(
  client: ServiceClient,
  news: RefundNews,
  askProvider: (() => Promise<SourceRefundState | null>) | null,
  sendAlert: (input: OpsAlertEmailInput) => Promise<unknown> = sendOpsAlertEmail,
): Promise<Record<string, unknown>> {
  const call = async (args: RefundNews): Promise<Record<string, unknown>> => {
    const { data, error } = await client.rpc(
      askProvider ? "issue_5022_record_refund_news" : "record_source_refund_provider_event",
      args,
    );
    if (error) throw new Error(`source_refund_state_commit_failed:${error.message}`);
    return (data ?? {}) as Record<string, unknown>;
  };
  let result = await call(news);
  if (askProvider && result.confirm_needed === true) {
    if (await askProvider() !== news.p_next_state) return { ignored: true };
    result = await call({ ...news, p_safe_reason_code: "provider_status_confirmed" });
  }
  if (result.review === true) {
    await alertRefundReview(news.p_refund_id, "refund_paid_twice", sendAlert);
  }
  return result;
}

/** A refund whose news disagreed with what was recorded (`provider_check_due_at`). */
export interface RefundToCheck extends RefundPayment {
  buyer_state: string;
  active_buyer_attempt_no: number;
  provider_check_due_at: string;
  fee_reversal_required_cents?: number;
  stripe_application_fee_id?: string | null;
}

/**
 * The provider's own answer for every try of this refund is recorded, the ones
 * that failed first. False while the provider is not done with one that is
 * recorded as ended: it is asked again later.
 */
export async function checkSourceRefund(
  client: ServiceClient,
  refund: RefundToCheck,
  sendAlert: (input: OpsAlertEmailInput) => Promise<unknown> = sendOpsAlertEmail,
): Promise<boolean> {
  const rows = await providerRefundsFor(refund);
  let done = true;
  for (const row of [...rows].sort((a, b) => Number(b.state === "failed_terminal") - Number(a.state === "failed_terminal"))) {
    if (!["processed", "failed_terminal"].includes(row.state)) {
      done = refund.buyer_state !== "processed" && done;
      // Paystack waits for bank details that only a link of ours can send, and
      // the link of a refund that did not go through is closed.
      if (refund.buyer_state !== "failed_terminal" || (refund.provider === "paystack" && row.state === "needs_attention")) continue;
    }
    await recordSourceRefundNews(client, {
      p_refund_id: refund.id,
      p_leg_type: "buyer_refund",
      p_attempt_no: row.attemptNo ?? Math.max(1, Number(refund.active_buyer_attempt_no)),
      p_event_key: `check:${refund.id}:${row.id}:${row.state}:${refund.provider_check_due_at}`,
      p_provider_event_type: row.canceled ? REFUND_CANCELED : "sweep_reconciliation",
      p_provider_event_id: row.id,
      p_next_state: row.state,
      p_amount_observed_cents: row.amount,
      p_provider_operation_id: row.id,
      p_safe_reason_code: "provider_status_confirmed",
    }, () => Promise.resolve(row.state), sendAlert);
  }
  return done;
}

const FEE_ONLY = "This is only about Mingla's fee. The guest may still be owed money: check the order, and sort that separately.";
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
    text: `The provider refused to return Mingla's fee on a refund to the venue. ${FEE_ONLY}`,
  },
  fee_unanswered: {
    subject: "Mingla's fee on a refund needs a look",
    text: `A refund came back, and the provider has not said for a day whether Mingla's fee went back to the venue with it. Compare the two in Stripe. ${FEE_ONLY}`,
  },
  fee_returned_differs: {
    subject: "Mingla's fee on a refund needs a look",
    text: `An earlier refund of this order came back. What the provider returned of Mingla's fee is not what Mingla recorded, so no more was sent. The venue may be owed part of the fee. ${FEE_ONLY}`,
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
