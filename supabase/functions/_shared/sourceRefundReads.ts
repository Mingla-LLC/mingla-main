/**
 * #5022: the refunds a provider holds for one payment, as the provider tells
 * it. Read only, and it writes to nobody.
 */
import { listPaystackTransactionRefunds, paystackRefundCanonicalState } from "./paystackRefunds.ts";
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

/** Every refund of this payment, any try, any state. `operationId`: the source refund that made it. Throws when it cannot be read. */
async function listProviderRefunds(
  payment: RefundPayment,
): Promise<(ProviderRefund & { operationId: string | null })[]> {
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
      attemptNo: tryNumber(row.metadata?.attempt_no),
      operationId: row.metadata?.source_refund_id ?? null,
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
    };
  });
}

/** Every refund the provider made for this operation. Throws when it cannot be read. */
export async function providerRefundsFor(payment: RefundPayment): Promise<ProviderRefund[]> {
  return (await listProviderRefunds(payment)).filter((row) => row.operationId === payment.id)
    .map(({ operationId: _, ...row }) => row);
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

/** Refunds of this payment that Mingla did not make: somebody made them in the provider's dashboard. */
export async function outsideProviderRefunds(
  payment: RefundPayment,
): Promise<{ id: string; amount: number; failed: boolean }[]> {
  return (await listProviderRefunds(payment)).filter((row) => row.operationId === null)
    .map((row) => ({ id: row.id, amount: row.amount, failed: row.state === "failed_terminal" }));
}
