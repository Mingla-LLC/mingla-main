import { stripeTicketRefund } from "./stripe.ts";
import {
  createPaystackRefund,
  paystackRefundCanonicalState,
  paystackRefundOutcomeStatus,
  reconcilePaystackRefund,
} from "./paystackRefunds.ts";
import {
  classifyPaystackSourceRefundError,
  PAYSTACK_REFUND_CAPPED_CODES,
  paystackSourceRefundShouldStop,
} from "./paystackSourceRefundStop.ts";
import { enqueueSourceRefundNotifications } from "./sourceRefundNotifications.ts";
import { resolvePaymentOperationFlagValue } from "./secretBundle.ts";
import { isStripeChargeId } from "./stripeChargeId.ts";

export type SourceRefundState =
  | "queued"
  | "provider_pending"
  | "needs_attention"
  | "processed"
  | "failed_retryable"
  | "failed_terminal";

export interface SourceRefundOperation {
  id: string;
  source_type:
    | "venue_reservation"
    | "rsvp_contribution"
    | "stay_reservation"
    | "venue_menu_order"
    | "ticket_checkout_session";
  source_id: string;
  subject_id: string;
  brand_id: string;
  provider: "stripe" | "paystack";
  currency: string;
  original_charge_cents: number;
  original_application_fee_cents: number | null;
  buyer_refund_requested_cents: number;
  fee_reversal_required_cents: number;
  buyer_state: SourceRefundState;
  fee_state: SourceRefundState | "not_required";
  active_buyer_attempt_no: number;
  active_fee_attempt_no: number;
  provider_payment_reference: string;
  paystack_transaction_id?: number | string | null;
  stripe_charge_id?: string | null;
  refund_kind?: string | null;
  buyer_notice_code?: string | null;
  attention_recipient_email_override?: string | null;
  attention_recipient_phone_e164_override?: string | null;
  provider_account_reference: string | null;
  stripe_application_fee_id: string | null;
  provider_refund_id: string | null;
}

// deno-lint-ignore no-explicit-any
type ServiceClient = any;

const KILL_SWITCH = "SOURCE_REFUNDS_POST_DISABLED";

export function sourceRefundPostsEnabled(): boolean {
  const postsDisabled = resolvePaymentOperationFlagValue(
    "source_refunds_post_disabled",
    KILL_SWITCH,
  ) ?? true;
  return postsDisabled === false;
}

function stripeState(status: string | null | undefined): SourceRefundState {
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

function nonEmpty(value: string | null | undefined): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

async function record(
  client: ServiceClient,
  operation: SourceRefundOperation,
  legType: "buyer_refund" | "application_fee_reversal",
  attemptNo: number,
  nextState: SourceRefundState,
  amount: number,
  providerOperationId: string | null,
  reasonCode: string,
): Promise<void> {
  const fingerprint = providerOperationId?.slice(-12) ?? "none";
  const { data: recorded, error } = await client.rpc(
    "record_source_refund_provider_event",
    {
      p_refund_id: operation.id,
      p_leg_type: legType,
      p_attempt_no: attemptNo,
      p_event_key:
        `runner:${operation.id}:${legType}:${attemptNo}:${nextState}:${fingerprint}`,
      p_provider_event_type: "worker_reconciliation",
      p_provider_event_id:
        `worker:${operation.id}:${legType}:${attemptNo}:${fingerprint}`,
      p_next_state: nextState,
      p_amount_observed_cents: amount,
      p_provider_operation_id: providerOperationId,
      p_safe_reason_code: reasonCode,
    },
  );
  if (error) {
    throw new Error(`source_refund_state_commit_failed:${error.message}`);
  }
  if (legType === "buyer_refund") {
    let buyerUserId: string | null = null;
    let buyerEmail: string | null = null;
    let buyerPhone: string | null = null;
    let sourceLabel: string;
    switch (operation.source_type) {
      case "venue_reservation": {
        const { data } = await client.from("reservations")
          .select("consumer_user_id,guest_email,guest_phone_e164")
          .eq("id", operation.subject_id).maybeSingle();
        buyerUserId = data?.consumer_user_id ?? null;
        buyerEmail = data?.guest_email ?? null;
        buyerPhone = data?.guest_phone_e164 ?? null;
        sourceLabel = "Venue reservation";
        break;
      }
      case "stay_reservation": {
        const { data } = await client.from("stay_reservation_groups")
          .select("user_id,guest_snapshot")
          .eq("id", operation.subject_id).maybeSingle();
        const guest = data?.guest_snapshot &&
            typeof data.guest_snapshot === "object"
          ? data.guest_snapshot as Record<string, unknown>
          : {};
        buyerUserId = data?.user_id ?? null;
        buyerEmail = typeof guest.email === "string" ? guest.email : null;
        buyerPhone = typeof guest.phone === "string" ? guest.phone : null;
        sourceLabel = "Stay reservation";
        break;
      }
      case "rsvp_contribution": {
        const { data } = await client.from("event_rsvp_contributions")
          .select("user_id,guest_email")
          .eq("id", operation.subject_id).maybeSingle();
        buyerUserId = data?.user_id ?? null;
        buyerEmail = data?.guest_email ?? null;
        sourceLabel = "RSVP contribution";
        break;
      }
      case "venue_menu_order": {
        const { data } = await client.from("venue_orders")
          .select("buyer_user_id,buyer_email,buyer_phone_e164")
          .eq("id", operation.subject_id).maybeSingle();
        buyerUserId = data?.buyer_user_id ?? null;
        buyerEmail = data?.buyer_email ?? null;
        buyerPhone = data?.buyer_phone_e164 ?? null;
        sourceLabel = "Venue order";
        break;
      }
      case "ticket_checkout_session": {
        const { data } = await client.from("ticket_checkout_sessions")
          .select("buyer_user_id,buyer_email,buyer_phone_e164")
          .eq("id", operation.subject_id).maybeSingle();
        buyerUserId = data?.buyer_user_id ?? null;
        buyerEmail = data?.buyer_email ?? null;
        buyerPhone = data?.buyer_phone_e164 ?? null;
        sourceLabel = "Event ticket payment";
        break;
      }
      default:
        throw new Error("source_refund_unknown_source_type");
    }
    // A contact the buyer corrected on this refund wins over the one on the
    // original purchase. The notification recipient resolver reads the same
    // preference, so the keyed recipient fingerprint taken here still matches
    // at send time.
    buyerEmail = nonEmpty(operation.attention_recipient_email_override) ??
      buyerEmail;
    buyerPhone = nonEmpty(operation.attention_recipient_phone_e164_override) ??
      buyerPhone;
    let amountLabel = `${
      (operation.buyer_refund_requested_cents / 100).toFixed(2)
    } ${operation.currency}`;
    try {
      amountLabel = new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: operation.currency,
      }).format(operation.buyer_refund_requested_cents / 100);
    } catch {
      // ISO currency remains explicit; never substitute USD.
    }
    try {
      await enqueueSourceRefundNotifications(client, {
        refundId: operation.id,
        state: nextState,
        eventId: Number(recorded?.source_refund_event_id),
        attentionGeneration: Math.max(
          1,
          Number(recorded?.attention_generation ?? 0),
        ),
        buyerUserId,
        buyerEmail,
        buyerPhone,
        brandId: operation.brand_id,
        amountLabel,
        sourceLabel,
        sourceType: operation.source_type,
        refundKind: operation.refund_kind ?? null,
        noticeCode: operation.buyer_notice_code ?? null,
        fullRefund: operation.buyer_refund_requested_cents > 0 &&
          operation.buyer_refund_requested_cents >=
            operation.original_charge_cents,
      });
    } catch {
      console.warn("source_refund_notification_enqueue_failed");
    }
  }
}

async function ensureAttempt(
  client: ServiceClient,
  operation: SourceRefundOperation,
  legType: "buyer_refund" | "application_fee_reversal",
): Promise<{
  attemptNo: number;
  idempotencyKey: string;
  merchantNote: string | null;
  providerOperationId: string | null;
  reconcileOnly: boolean;
}> {
  const { data, error } = await client.rpc("ensure_source_refund_attempt", {
    p_refund_id: operation.id,
    p_leg_type: legType,
  });
  if (error || !data) {
    throw new Error(
      `source_refund_attempt_prepare_failed:${error?.message ?? "no_data"}`,
    );
  }
  return {
    attemptNo: Number(data.attempt_no),
    idempotencyKey: String(data.idempotency_key),
    merchantNote: data.merchant_note == null
      ? null
      : String(data.merchant_note),
    providerOperationId: data.provider_operation_id == null
      ? null
      : String(data.provider_operation_id),
    reconcileOnly: data.reconcile_only === true,
  };
}

async function reconcileAdoptedPaystackAttempt(params: {
  operation: SourceRefundOperation;
  merchantNote: string;
  providerOperationId: string | null;
}): Promise<{
  id: string | null;
  amount: number;
  status: string;
}> {
  const match = await reconcilePaystackRefund({
    transaction: params.operation.provider_payment_reference,
    expectedTransactionId: params.operation.source_type ===
        "ticket_checkout_session"
      ? Number(params.operation.paystack_transaction_id)
      : undefined,
    merchantNote: params.merchantNote,
    amountSubunits: params.operation.buyer_refund_requested_cents,
    currency: params.operation.currency,
    providerRefundId: params.providerOperationId,
  });
  if (!match) {
    return {
      id: params.providerOperationId,
      amount: 0,
      status: "needs-attention",
    };
  }
  return {
    id: match.id || params.providerOperationId,
    amount: match.amount,
    status: match.status,
  };
}

/** The numeric transaction id late ticket refunds are checked against (#2079). */
function paystackExpectedTransaction(
  operation: SourceRefundOperation,
): number | undefined {
  return operation.source_type === "ticket_checkout_session"
    ? Number(operation.paystack_transaction_id)
    : undefined;
}

/**
 * #3645: a live Paystack refund that an EARLIER attempt of this refund made,
 * found by that attempt's merchant note. A refund Paystack failed or cancelled
 * is not adopted (it moved no money; this attempt may send), unless this
 * attempt already adopted it (`boundRefundId`): then its failure is this
 * attempt's outcome, recorded without sending another refund under an identity
 * the recorder would not take. A read that fails throws, so nothing is sent on
 * an unknown history.
 */
async function adoptPriorPaystackAttemptRefund(
  client: ServiceClient,
  operation: SourceRefundOperation,
  attemptNo: number,
  boundRefundId: string | null,
): Promise<{ id: string; amount: number; status: string } | null> {
  if (!(attemptNo > 1)) return null;
  const { data, error } = await client.from("source_refund_attempts")
    .select("attempt_no,merchant_note")
    .eq("refund_id", operation.id)
    .eq("leg_type", "buyer_refund")
    .lt("attempt_no", attemptNo)
    .order("attempt_no", { ascending: false });
  if (error || !Array.isArray(data)) {
    throw new Error("source_refund_prior_attempts_unreadable");
  }
  for (const row of data as Array<{ merchant_note?: unknown }>) {
    const note = typeof row.merchant_note === "string" ? row.merchant_note : "";
    if (!note) continue;
    const match = await reconcilePaystackRefund({
      transaction: operation.provider_payment_reference,
      expectedTransactionId: paystackExpectedTransaction(operation),
      merchantNote: note,
      amountSubunits: operation.buyer_refund_requested_cents,
      currency: operation.currency,
    });
    if (
      match &&
      (paystackRefundOutcomeStatus(match.status) !== "failed" ||
        (boundRefundId !== null && match.id === boundRefundId))
    ) {
      return { id: match.id, amount: match.amount, status: match.status };
    }
  }
  return null;
}

/**
 * #3645: the capped retries this attempt has already had, and when the first
 * one was scheduled. Retry events carry no attempt id, so "this attempt" is
 * everything since the attempt row was created.
 */
async function cappedPaystackRetryHistory(
  client: ServiceClient,
  operation: SourceRefundOperation,
  attemptNo: number,
): Promise<{ retries: number; firstRetryAt: string | null }> {
  const { data: attemptRow, error: attemptError } = await client
    .from("source_refund_attempts")
    .select("created_at")
    .eq("refund_id", operation.id)
    .eq("leg_type", "buyer_refund")
    .eq("attempt_no", attemptNo)
    .maybeSingle();
  if (attemptError || typeof attemptRow?.created_at !== "string") {
    throw new Error("source_refund_attempt_history_unreadable");
  }
  const { data, count, error } = await client.from("source_refund_events")
    .select("created_at", { count: "exact" })
    .eq("refund_id", operation.id)
    .eq("event_type", "retry_scheduled")
    .in("safe_reason_code", [...PAYSTACK_REFUND_CAPPED_CODES])
    .gte("created_at", attemptRow.created_at)
    .order("created_at", { ascending: true })
    .limit(1);
  if (error || typeof count !== "number") {
    throw new Error("source_refund_retry_history_unreadable");
  }
  const first = Array.isArray(data) && typeof data[0]?.created_at === "string"
    ? data[0].created_at as string
    : null;
  return { retries: count, firstRetryAt: first };
}

/**
 * #3645 (audit item 5): a Paystack refund the runner could not make.
 * - Below the minimum: the adapter will never send it, so it goes to
 *   support review now.
 * - A refusal, or a 409 ambiguity: rethrown as its safe code (the sweep
 *   records it and retries) until the cap, then support review.
 * - Anything else: rethrown unchanged, retried exactly as before.
 * "Support review" is failed_terminal and ops_status needs_review: the buyer
 * and brand are told, Admin lists it with a Retry action, and the claim no
 * longer picks it up. Nothing is stopped until the #3645 migration is applied:
 * its flag function is the proof (a stop under the old claim would be
 * reopened on the next tick).
 */
async function stopPaystackRefundOrThrow(
  client: ServiceClient,
  operation: SourceRefundOperation,
  attemptNo: number,
  error: unknown,
): Promise<void> {
  const failure = classifyPaystackSourceRefundError(error);
  if (failure.kind === "other") throw error;
  if (failure.kind === "capped") {
    let history: { retries: number; firstRetryAt: string | null } | null;
    try {
      history = await cappedPaystackRetryHistory(client, operation, attemptNo);
    } catch {
      history = null;
    }
    if (
      history === null ||
      !paystackSourceRefundShouldStop({
        priorRetries: history.retries,
        firstRetryAt: history.firstRetryAt,
        now: new Date(),
      })
    ) {
      throw new Error(failure.code, { cause: error });
    }
  }
  const { data: flagged, error: flagError } = await client.rpc(
    "issue_3645_flag_source_refund_stopped",
    { p_refund_id: operation.id, p_safe_reason_code: failure.code },
  );
  if (flagError || flagged !== true) {
    throw new Error("source_refund_stop_unavailable", { cause: error });
  }
  console.warn("[source-refund] Paystack refund stopped for support review", {
    refund_id: operation.id,
    source_type: operation.source_type,
    reason: failure.code,
  });
  await record(
    client,
    operation,
    "buyer_refund",
    attemptNo,
    "failed_terminal",
    0,
    null,
    failure.code,
  );
}

function isStripeFeeIdentityPermissionDenied(error: unknown): boolean {
  const row = error && typeof error === "object"
    ? error as Record<string, unknown>
    : {};
  return row.type === "StripePermissionError" ||
    row.statusCode === 401 ||
    row.statusCode === 403;
}

async function proveStripeApplicationFee(
  client: ServiceClient,
  operation: SourceRefundOperation,
): Promise<string | null> {
  if (
    operation.provider !== "stripe" ||
    operation.fee_reversal_required_cents <= 0
  ) return null;
  if (operation.stripe_application_fee_id) {
    return operation.stripe_application_fee_id;
  }
  if (
    !operation.provider_account_reference ||
    operation.original_application_fee_cents === null
  ) return null;
  const stripe = stripeTicketRefund();
  let chargeId = isStripeChargeId(operation.provider_payment_reference)
    ? operation.provider_payment_reference
    : "";
  if (!chargeId && operation.provider_payment_reference.startsWith("pi_")) {
    // orch-strict-grep-allow stripe-no-idempotency-key — read-only identity proof; Stripe retrievals do not accept idempotency keys
    // @ts-ignore Stripe's Deno SDK types are runtime provided.
    const intent = await stripe.paymentIntents.retrieve(
      operation.provider_payment_reference,
      { expand: ["latest_charge"] },
      { stripeAccount: operation.provider_account_reference },
    );
    chargeId = typeof intent.latest_charge === "string"
      ? intent.latest_charge
      : String(intent.latest_charge?.id ?? "");
  }
  if (!isStripeChargeId(chargeId)) return null;
  // orch-strict-grep-allow stripe-no-idempotency-key — read-only identity proof; Stripe retrievals do not accept idempotency keys
  // @ts-ignore Stripe's Deno SDK types are runtime provided.
  const charge = await stripe.charges.retrieve(
    chargeId,
    {},
    { stripeAccount: operation.provider_account_reference },
  );
  if (
    Number(charge.amount ?? -1) !== operation.original_charge_cents ||
    String(charge.currency ?? "").toUpperCase() !== operation.currency
  ) return null;
  const feeId = typeof charge.application_fee === "string"
    ? charge.application_fee
    : String(charge.application_fee?.id ?? "");
  if (!feeId.startsWith("fee_")) return null;
  // Application Fees belong to the platform account even when the charge is direct.
  // orch-strict-grep-allow stripe-no-idempotency-key — read-only identity proof; Stripe retrievals do not accept idempotency keys
  // @ts-ignore Stripe's Deno SDK types are runtime provided.
  const fee = await stripe.applicationFees.retrieve(feeId);
  const feeAccount = typeof fee.account === "string"
    ? fee.account
    : String(fee.account?.id ?? "");
  if (
    feeAccount !== operation.provider_account_reference ||
    String(fee.charge ?? "") !== chargeId ||
    Number(fee.amount ?? -1) !== operation.original_application_fee_cents ||
    String(fee.currency ?? "").toUpperCase() !== operation.currency
  ) return null;
  const { error } = await client.rpc(
    "set_source_refund_stripe_fee_identity",
    {
      p_refund_id: operation.id,
      p_application_fee_id: feeId,
      p_connected_account: operation.provider_account_reference,
      p_fee_amount_cents: operation.original_application_fee_cents,
    },
  );
  if (error) {
    throw new Error(
      `source_refund_fee_identity_commit_failed:${error.message}`,
    );
  }
  operation.stripe_application_fee_id = feeId;
  return feeId;
}

export async function runSourceRefundOperation(
  client: ServiceClient,
  operation: SourceRefundOperation,
): Promise<void> {
  if (!sourceRefundPostsEnabled()) return;

  if (
    operation.provider === "stripe" &&
    operation.fee_reversal_required_cents > 0 &&
    !operation.stripe_application_fee_id
  ) {
    let feeId: string | null;
    try {
      feeId = await proveStripeApplicationFee(client, operation);
    } catch (error) {
      if (!isStripeFeeIdentityPermissionDenied(error)) throw error;
      const attempt = await ensureAttempt(
        client,
        operation,
        "application_fee_reversal",
      );
      await record(
        client,
        operation,
        "application_fee_reversal",
        attempt.attemptNo,
        "needs_attention",
        0,
        null,
        "stripe_fee_identity_permission_denied",
      );
      return;
    }
    if (!feeId) {
      const attempt = await ensureAttempt(
        client,
        operation,
        "application_fee_reversal",
      );
      await record(
        client,
        operation,
        "application_fee_reversal",
        attempt.attemptNo,
        "needs_attention",
        0,
        null,
        "application_fee_identity_unproven",
      );
      return;
    }
  }

  if (operation.buyer_state !== "processed") {
    const attempt = await ensureAttempt(client, operation, "buyer_refund");
    if (operation.provider === "stripe") {
      if (!operation.provider_account_reference) {
        await record(
          client,
          operation,
          "buyer_refund",
          attempt.attemptNo,
          "needs_attention",
          0,
          null,
          "connected_account_unproven",
        );
        return;
      }
      const stripe = stripeTicketRefund();
      if (operation.source_type === "ticket_checkout_session") {
        if (
          !operation.provider_payment_reference.startsWith("pi_") ||
          !isStripeChargeId(operation.stripe_charge_id)
        ) {
          await record(
            client,
            operation,
            "buyer_refund",
            attempt.attemptNo,
            "needs_attention",
            0,
            null,
            "stripe_ticket_identity_incomplete",
          );
          return;
        }
        // @ts-ignore Stripe's Deno SDK types are runtime provided.
        const paymentIntent = await stripe.paymentIntents.retrieve(
          operation.provider_payment_reference,
          { expand: ["latest_charge"] },
          { stripeAccount: operation.provider_account_reference },
        );
        const latestCharge = typeof paymentIntent.latest_charge === "string"
          ? paymentIntent.latest_charge
          : paymentIntent.latest_charge?.id ??
            paymentIntent.charges?.data?.[0]?.id ?? null;
        if (latestCharge !== operation.stripe_charge_id) {
          await record(
            client,
            operation,
            "buyer_refund",
            attempt.attemptNo,
            "needs_attention",
            0,
            null,
            "stripe_ticket_charge_mismatch",
          );
          return;
        }
      }
      // @ts-ignore Stripe's Deno SDK types are runtime provided.
      const refund = await stripe.refunds.create({
        payment_intent: operation.provider_payment_reference,
        amount: operation.buyer_refund_requested_cents,
        reason: "requested_by_customer",
        refund_application_fee: false,
        metadata: {
          source_refund_id: operation.id,
          source_type: operation.source_type,
        },
      }, {
        idempotencyKey: attempt.idempotencyKey,
        stripeAccount: operation.provider_account_reference,
      });
      await record(
        client,
        operation,
        "buyer_refund",
        attempt.attemptNo,
        stripeState(refund.status),
        Number(refund.amount ?? 0),
        String(refund.id),
        "stripe_verified_refund",
      );
    } else {
      const merchantNote = attempt.merchantNote ??
        `mingla_source_refund:${operation.id}:${attempt.attemptNo}`;
      // #3645: a retried attempt (Admin retry_terminal) carries a new
      // merchant note, so the adapter would not see a refund an earlier
      // attempt already made. Adopt that refund instead of sending a
      // second one.
      const prior = attempt.reconcileOnly
        ? null
        : await adoptPriorPaystackAttemptRefund(
          client,
          operation,
          attempt.attemptNo,
          attempt.providerOperationId,
        );
      let refund: { id: string | null; amount: number; status: string };
      if (prior) {
        refund = prior;
      } else if (attempt.reconcileOnly) {
        refund = await reconcileAdoptedPaystackAttempt({
          operation,
          merchantNote,
          providerOperationId: attempt.providerOperationId,
        });
      } else {
        try {
          refund = await createPaystackRefund({
            transaction: operation.provider_payment_reference,
            expectedTransactionId: paystackExpectedTransaction(operation),
            merchantNote,
            amountSubunits: operation.buyer_refund_requested_cents,
            currency: operation.currency,
          });
        } catch (error) {
          // Throws unless the refund is stopped for support review.
          await stopPaystackRefundOrThrow(
            client,
            operation,
            attempt.attemptNo,
            error,
          );
          return;
        }
      }
      await record(
        client,
        operation,
        "buyer_refund",
        attempt.attemptNo,
        paystackRefundCanonicalState(refund.status),
        Number(refund.amount ?? 0),
        refund.id,
        prior
          ? "paystack_prior_attempt_reconciled"
          : attempt.reconcileOnly
          ? "paystack_adopted_attempt_reconciled"
          : "paystack_verified_refund",
      );
      if (
        operation.fee_reversal_required_cents > 0 &&
        operation.fee_state !== "processed"
      ) {
        const feeAttempt = await ensureAttempt(
          client,
          operation,
          "application_fee_reversal",
        );
        // Paystack exposes no fee-refund API. Posting this leg is the exact
        // platform/organizer allocation committed under the source lock.
        await record(
          client,
          operation,
          "application_fee_reversal",
          feeAttempt.attemptNo,
          "processed",
          operation.fee_reversal_required_cents,
          `paystack-ledger:${operation.id}`,
          "paystack_exact_ledger_allocation",
        );
      }
    }
  }

  if (
    operation.provider === "stripe" &&
    operation.fee_reversal_required_cents > 0 &&
    operation.fee_state !== "processed"
  ) {
    if (!operation.stripe_application_fee_id) return;
    const attempt = await ensureAttempt(
      client,
      operation,
      "application_fee_reversal",
    );
    const stripe = stripeTicketRefund();
    // @ts-ignore Stripe's Deno SDK types are runtime provided.
    const feeRefund = await stripe.applicationFees.createRefund(
      operation.stripe_application_fee_id,
      {
        amount: operation.fee_reversal_required_cents,
        metadata: {
          source_refund_id: operation.id,
          source_type: operation.source_type,
        },
      },
      { idempotencyKey: attempt.idempotencyKey },
    );
    await record(
      client,
      operation,
      "application_fee_reversal",
      attempt.attemptNo,
      feeRefund.amount === operation.fee_reversal_required_cents
        ? "processed"
        : "needs_attention",
      Number(feeRefund.amount ?? 0),
      String(feeRefund.id),
      "stripe_verified_application_fee_refund",
    );
  }
}

export function safeSourceRefundSummary(operation: SourceRefundOperation) {
  return {
    refundId: operation.id,
    sourceType: operation.source_type,
    buyerState: operation.buyer_state,
    feeState: operation.fee_state,
    amountCents: operation.buyer_refund_requested_cents,
    currency: operation.currency,
  };
}
