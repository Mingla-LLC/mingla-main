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
  PAYSTACK_REFUND_REFUSED_CODE,
  paystackSourceRefundShouldStop,
} from "./paystackSourceRefundStop.ts";
import { enqueueSourceRefundNotifications } from "./sourceRefundNotifications.ts";
import { resolvePaymentOperationFlagValue } from "./secretBundle.ts";
import { isStripeChargeId } from "./stripeChargeId.ts";
import {
  alertRefundReview,
  askBeforeRetry,
  liveProviderRefund,
  type ProviderRefund,
  recordSourceRefundNews,
  REFUND_CANCELED,
  type RefundToCheck,
  type SourceRefundState,
  stripeRefundState as stripeState,
  stripeRefundTarget,
  type StripeRow,
} from "./sourceRefundProvider.ts";

export type { SourceRefundState };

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
  /** #5022: the part of its share that the venue has from a refund that came back. */
  application_fee_already_reversed_cents?: number | null;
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
  /** The link the guest was last sent to give their details, and since when it waits. */
  attention_generation?: number | null;
  provider_state_at?: string | null;
  last_error_code?: string | null;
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
  providerEventType = "worker_reconciliation",
): Promise<SourceRefundState> {
  const fingerprint = providerOperationId?.slice(-12) ?? "none";
  // #5022: a refund that waited for the guest may wait, or be on its way, again.
  const waited = operation.source_type === "venue_menu_order" &&
      legType === "buyer_refund" &&
      ["needs_attention", "provider_pending"].includes(nextState)
    ? Number(operation.attention_generation ?? 0)
    : 0;
  const round = waited > 0 ? `:g${waited}` : "";
  const recorded = await recordSourceRefundNews(client, {
    p_refund_id: operation.id,
    p_leg_type: legType,
    p_attempt_no: attemptNo,
    p_event_key:
      `runner:${operation.id}:${legType}:${attemptNo}:${nextState}:${fingerprint}${round}`,
    p_provider_event_type: providerEventType,
    p_provider_event_id:
      `worker:${operation.id}:${legType}:${attemptNo}:${fingerprint}`,
    p_next_state: nextState,
    p_amount_observed_cents: amount,
    p_provider_operation_id: providerOperationId,
    p_safe_reason_code: reasonCode,
    // What the runner records is the provider's own answer, just read.
  }, operation.source_type === "venue_menu_order" ? () => Promise.resolve(nextState) : null);
  if (
    // link_due: still waiting for the guest, who has not been sent a link yet.
    (recorded.ignored === true && recorded.link_due !== true) ||
    recorded.review === true ||
    // #5022: the guest and the team are told by the database, on every path,
    // and Stripe writes to the guest itself when it needs them.
    (operation.source_type === "venue_menu_order" &&
      (nextState === "failed_terminal" ||
        (nextState === "needs_attention" && operation.provider === "stripe")))
  ) {
    return (recorded.buyer_state as SourceRefundState | undefined) ?? nextState;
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
  return nextState;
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
  /** #5022: false when an earlier run may already have sent it. */
  firstRun: boolean;
  /** #5022: a new try, or the rest of others: it is sent only if it is still owed. */
  askFirst: boolean;
  /** #5022: Stripe refuses every new refund of this payment (I-5022-CARD-CLOSED-IS-FINAL). */
  cardClosed: boolean;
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
    firstRun: data.first_run !== false,
    askFirst: data.ask_first === true,
    cardClosed: data.card_closed === true,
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
  if (
    failure.kind === "capped" &&
    // #5022: the venue is told at once, and can sort it out.
    !(operation.source_type === "venue_menu_order" &&
      failure.code === PAYSTACK_REFUND_REFUSED_CODE)
  ) {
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

/**
 * #5022: a venue order's refund stops where people can see it: the Till says
 * it did not go through, the team is told, and Admin can try it again.
 */
async function stopVenueOrderRefund(
  client: ServiceClient,
  operation: SourceRefundOperation,
  legType: "buyer_refund" | "application_fee_reversal",
  attemptNo: number,
  reasonCode: string,
): Promise<void> {
  const { data: flagged, error } = await client.rpc(
    "issue_3645_flag_source_refund_stopped",
    { p_refund_id: operation.id, p_safe_reason_code: reasonCode },
  );
  if (error || flagged !== true) {
    throw new Error("source_refund_stop_unavailable");
  }
  await record(
    client,
    operation,
    legType,
    attemptNo,
    "failed_terminal",
    0,
    null,
    reasonCode,
  );
}

/** Stripe looked at the request and said no. Asking again gives the same answer; nothing was sent. */
function stripeRefusedRefund(error: unknown): boolean {
  const row = error && typeof error === "object"
    ? error as Record<string, unknown>
    : {};
  const status = Number(row.statusCode ?? 0);
  return ["StripeInvalidRequestError", "StripePermissionError", "StripeCardError"]
    .includes(String(row.type)) &&
    [400, 402, 403, 404].includes(status) &&
    row.code !== "lock_timeout" && row.code !== "idempotency_key_in_use";
}

/**
 * #5022: an earlier refund of this payment came back, and Stripe takes no other,
 * for any amount. It gives no code, only these words.
 */
function stripeClosedRefunds(error: unknown): boolean {
  return /previous attempt to refund\b.*\bfailed/i.test(String((error as { message?: unknown } | null)?.message ?? ""));
}

/** #5022: has a venue order's refund gone unanswered for a day, however often it was tried? */
async function refundUnansweredTooLong(
  client: ServiceClient,
  operation: SourceRefundOperation,
): Promise<boolean> {
  const stopped = await client.from("source_refund_events").select("created_at")
    .eq("refund_id", operation.id).eq("leg_type", "buyer_refund")
    .eq("to_state", "failed_terminal")
    .order("created_at", { ascending: false }).limit(1);
  if (stopped.error || !Array.isArray(stopped.data)) return false;
  const since = typeof stopped.data[0]?.created_at === "string"
    ? stopped.data[0].created_at
    : "1970-01-01T00:00:00Z";
  const { data, count, error } = await client.from("source_refund_events")
    .select("created_at", { count: "exact" })
    .eq("refund_id", operation.id).eq("event_type", "retry_scheduled")
    .gte("created_at", since)
    .order("created_at", { ascending: true }).limit(1);
  if (error || typeof count !== "number") return false;
  return paystackSourceRefundShouldStop({
    priorRetries: count,
    firstRetryAt: typeof data?.[0]?.created_at === "string"
      ? data[0].created_at
      : null,
    now: new Date(),
  });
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
  if (operation.source_type === "venue_menu_order") {
    return await runVenueOrderRefund(client, operation);
  }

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

/**
 * #5022: a venue order's refund (I-5022-REFUND-SENT-ONCE). The guest first,
 * then Mingla's fee once the guest is sorted: what other refunds did with the fee
 * is only asked after that (I-5022-FEE-NEVER-HOLDS-THE-GUEST). Before any second try the
 * provider is asked what it already did, so no order of events pays twice.
 */
async function runVenueOrderRefund(
  client: ServiceClient,
  operation: SourceRefundOperation,
): Promise<void> {
  // Given back another way: only Mingla's fee is still to go back.
  const settled = operation.buyer_state === "cancelled_no_refund_due";
  let guestSorted = settled || operation.buyer_state === "processed";
  if (!guestSorted) {
    try {
      guestSorted = await sendVenueOrderRefund(client, operation) ===
        "processed";
    } catch (error) {
      if (
        // While it waits for the guest, their link decides when it is over.
        operation.buyer_state === "needs_attention" ||
        !await refundUnansweredTooLong(client, operation)
      ) throw error;
      const attempt = await ensureAttempt(client, operation, "buyer_refund");
      await stopVenueOrderRefund(
        client,
        operation,
        "buyer_refund",
        attempt.attemptNo,
        "refund_unanswered",
      );
      return;
    }
  }
  if (
    guestSorted && operation.fee_reversal_required_cents > 0 &&
    operation.fee_state !== "processed"
  ) {
    // Its share was settled when the guest's refund was recorded as paid (I-5022-FEE-NEVER-OVER-RETURNED).
    const { data: now, error } = await client.from("source_refunds")
      .select("fee_reversal_required_cents,fee_state").eq("id", operation.id).single();
    if (error || !now) throw new Error("source_refund_fee_share_unreadable");
    if (Number(now.fee_reversal_required_cents) <= 0 || now.fee_state === "processed") return;
    await giveBackVenueOrderFee(client, { ...operation, fee_reversal_required_cents: Number(now.fee_reversal_required_cents), fee_state: now.fee_state });
  }
}

/** Null when the fee is proven (or none is due), otherwise why it is not. */
async function venueOrderFeeProblem(
  client: ServiceClient,
  operation: SourceRefundOperation,
): Promise<string | null> {
  if (operation.provider !== "stripe") return null;
  if (!operation.provider_account_reference) return "connected_account_unproven";
  if (operation.fee_reversal_required_cents <= 0) return null;
  try {
    return await proveStripeApplicationFee(client, operation)
      ? null
      : "application_fee_identity_unproven";
  } catch (error) {
    if (!isStripeFeeIdentityPermissionDenied(error)) throw error;
    return "stripe_fee_identity_permission_denied";
  }
}

async function sendVenueOrderRefund(
  client: ServiceClient,
  operation: SourceRefundOperation,
): Promise<SourceRefundState> {
  const active = Math.max(1, operation.active_buyer_attempt_no);
  // An earlier try that stopped may have gone through after all.
  if (active > 1) {
    const live = await liveProviderRefund(operation);
    // Orders have named the try since their second one.
    if (live && (live.attemptNo ?? 1) !== active) {
      if (operation.provider === "paystack" && live.state === "needs_attention") {
        // No link of ours is open for it, so nothing will move it.
        throw new Error("source_refund_earlier_try_waiting");
      }
      return await record(
        client,
        operation,
        "buyer_refund",
        live.attemptNo ?? 1,
        live.state,
        live.amount,
        live.id,
        "earlier_try_reconciled",
      );
    }
  }
  const problem = await venueOrderFeeProblem(client, operation);
  const attempt = await ensureAttempt(client, operation, "buyer_refund");
  // An earlier run of this try may have sent it and lost the answer.
  const sent = operation.provider === "stripe" && !attempt.firstRun &&
      attempt.providerOperationId === null &&
      operation.provider_account_reference
    ? await liveProviderRefund(operation)
    : null;
  if (attempt.cardClosed && !sent && attempt.providerOperationId === null) {
    // The database knows what Stripe would say, so it is not asked. A person closes it.
    await stopVenueOrderRefund(
      client,
      operation,
      "buyer_refund",
      attempt.attemptNo,
      "card_refunds_closed",
    );
    return "failed_terminal";
  }
  if (problem && !sent && attempt.providerOperationId === null) {
    await stopVenueOrderRefund(
      client,
      operation,
      "buyer_refund",
      attempt.attemptNo,
      problem,
    );
    await alertRefundReview(operation.id, "refund_stopped_before_sending");
    return "failed_terminal";
  }
  if (attempt.askFirst && !sent && !await stillDue(client, operation, attempt.attemptNo)) {
    // What was given back since asking counts towards it: the order says what is left.
    await stopVenueOrderRefund(
      client,
      operation,
      "buyer_refund",
      attempt.attemptNo,
      "refund_no_longer_due",
    );
    return "failed_terminal";
  }
  if (operation.provider === "paystack") {
    let refund;
    try {
      // Looks for this try's own refund first, and sends only if there is none.
      refund = await createPaystackRefund({
        transaction: operation.provider_payment_reference,
        expectedTransactionId: paystackExpectedTransaction(operation),
        merchantNote: attempt.merchantNote ??
          `mingla_source_refund:${operation.id}:${attempt.attemptNo}`,
        amountSubunits: operation.buyer_refund_requested_cents,
        currency: operation.currency,
      });
    } catch (error) {
      // Throws unless the refund is stopped.
      await stopPaystackRefundOrThrow(
        client,
        operation,
        attempt.attemptNo,
        error,
      );
      return "failed_terminal";
    }
    const state = await record(
      client,
      operation,
      "buyer_refund",
      attempt.attemptNo,
      paystackRefundCanonicalState(refund.status),
      Number(refund.amount ?? 0),
      refund.id,
      "paystack_verified_refund",
    );
    if (state === "needs_attention" && operation.buyer_state === state) {
      // Still waiting. It is over once the guest can no longer use their link;
      // the database closes the link in that same step.
      const { data: ended, error } = await client.rpc(
        "issue_5022_refund_attention_end",
        {
          p_refund_id: operation.id,
          p_generation: Number(operation.attention_generation ?? 0),
        },
      );
      if (error) throw new Error("source_refund_attention_end_failed");
      if (ended === true) return "failed_terminal";
    }
    return state;
  }

  const stripe = stripeTicketRefund();
  const account = { stripeAccount: operation.provider_account_reference ?? "" };
  let refund: Pick<ProviderRefund, "id" | "amount" | "state" | "canceled"> | null = sent;
  let over: string | null = null;
  if (attempt.providerOperationId) {
    // orch-strict-grep-allow stripe-no-idempotency-key — read-only; Stripe retrievals do not accept idempotency keys
    const row: StripeRow = await stripe.refunds.retrieve(
      attempt.providerOperationId,
      {},
      account,
    ).catch((error: unknown) => {
      // It was being called off, and that has no answer yet either.
      throw operation.last_error_code === CANCEL_UNANSWERED
        ? new Error(CANCEL_UNANSWERED, { cause: error })
        : error;
    });
    over = stripeWaitOver(row, operation);
    const now = over === null
      ? row
      : await cancelStripeRefund(stripe, row, operation, account);
    refund = {
      id: String(now.id),
      amount: Number(now.amount ?? 0),
      state: stripeState(now.status),
      canceled: now.status === "canceled",
    };
  }
  if (over !== null && refund?.state === "failed_terminal") {
    await stopVenueOrderRefund(
      client,
      operation,
      "buyer_refund",
      attempt.attemptNo,
      over,
    );
    return "failed_terminal";
  }
  if (!refund) {
    try {
      const row = await stripe.refunds.create({
        ...stripeRefundTarget(operation.provider_payment_reference),
        amount: operation.buyer_refund_requested_cents,
        reason: "requested_by_customer",
        refund_application_fee: false,
        metadata: {
          source_refund_id: operation.id,
          source_type: operation.source_type,
          ...(operation.refund_kind?.startsWith("venue_till_refund") ||
              attempt.attemptNo > 1
            ? { attempt_no: String(attempt.attemptNo) }
            : {}),
        },
      }, { idempotencyKey: attempt.idempotencyKey, ...account });
      refund = {
        id: String(row.id),
        amount: Number(row.amount ?? 0),
        state: stripeState(row.status),
      };
    } catch (error) {
      if (!stripeRefusedRefund(error)) throw error;
      await stopVenueOrderRefund(
        client,
        operation,
        "buyer_refund",
        attempt.attemptNo,
        stripeClosedRefunds(error) ? "card_refunds_closed" : "stripe_refund_refused",
      );
      return "failed_terminal";
    }
  }
  return await record(
    client,
    operation,
    "buyer_refund",
    attempt.attemptNo,
    refund.state,
    refund.amount,
    refund.id,
    "stripe_verified_refund",
    refund.canceled ? REFUND_CANCELED : undefined,
  );
}

/**
 * I-5022-ASK-BEFORE-TRYING-AGAIN: somebody may have given the money back in the
 * provider's dashboard between the tap and now. A try the provider already
 * holds is not sent again, so there is nothing to ask. Throws, and nothing is
 * sent, when the provider does not answer.
 */
async function stillDue(
  client: ServiceClient,
  operation: SourceRefundOperation,
  attemptNo: number,
): Promise<boolean> {
  const rows = await askBeforeRetry(client, operation.source_id);
  if (rows.some((row) => row.operationId === operation.id && row.attemptNo === attemptNo)) return true;
  const { data, error } = await client.rpc("issue_5022_refund_still_due", {
    p_refund_id: operation.id,
    p_rows: rows,
  });
  if (error) throw new Error(`source_refund_due_check_failed:${error.message}`);
  return data === true;
}

const DAY_MS = 86_400_000;
const LINK_GRACE_MS = 15 * 60_000;

/**
 * Stripe asked the guest for something and wrote to them. Why that is over:
 * its link has ended, or its email never left. Null while it can be answered.
 */
function stripeWaitOver(
  row: StripeRow,
  operation: SourceRefundOperation,
): string | null {
  if (row.status !== "requires_action") return null;
  const asked = row.next_action?.display_details;
  const ends = Number(asked?.expires_at ?? 0) * 1000 ||
    (row.created ? Number(row.created) * 1000 + 45 * DAY_MS : Infinity);
  if (ends <= Date.now()) return "attention_expired";
  const since = Date.parse(operation.provider_state_at ?? "");
  return asked && !asked.email_sent?.email_sent_at &&
      operation.buyer_state === "needs_attention" &&
      Date.now() - since >= LINK_GRACE_MS
    ? "attention_unreachable"
    : null;
}

/** Host says that it is still being checked (I-5022-NO-ANSWER-IS-SAID, issue_5022_refund_checking). */
const CANCEL_UNANSWERED = "refund_cancel_unanswered";

/** Stripe can still pay a refund that waits for the guest, so it is called off there first. */
async function cancelStripeRefund(
  // deno-lint-ignore no-explicit-any
  stripe: any,
  row: StripeRow,
  operation: SourceRefundOperation,
  account: { stripeAccount: string },
): Promise<StripeRow> {
  try {
    return await stripe.refunds.cancel(row.id, {}, {
      idempotencyKey: `source_refund_cancel:${operation.id}:${row.id}`,
      ...account,
    });
  } catch (error) {
    // The guest may have answered in between: what Stripe says now counts.
    // orch-strict-grep-allow stripe-no-idempotency-key — read-only; Stripe retrievals do not accept idempotency keys
    const now: StripeRow | null = await stripe.refunds.retrieve(row.id, {}, account).catch(() => null);
    if (!now || now.status === "requires_action") throw new Error(CANCEL_UNANSWERED, { cause: error });
    return now;
  }
}

/**
 * MINGLA-INVARIANT: I-5022-FEE-SHARES-NEVER-WAIT | issue #5022 | A share of Mingla's fee never waits for another refund's share: each is told apart at Stripe by the refund it was asked for, so once Stripe answers, the sweep alone finishes every one
 * I-5022-FEE-GOES-BACK-ONCE: when another refund of the order came back, what
 * Stripe says it returned of Mingla's fee is what Mingla has written down.
 * A share that another refund has asked for may be there or not: Stripe names
 * its refund. So may this one's own, when two ask at once. One that a person
 * returned names none: it is the refund's it was written down for, or this one's
 * own (ownRow). False when anything else differs: then a person looks.
 */
async function feeWentBackAsRecorded(
  client: ServiceClient,
  refund: { id: string; stripe_application_fee_id?: string | null; fee_reversal_required_cents?: number },
  ownRow?: string,
): Promise<boolean> {
  const written = async () => {
    const { data, error } = await client.rpc("issue_5022_order_fee_returned", { p_refund_id: refund.id });
    if (error) throw new Error(`source_refund_fee_returned_unavailable:${error.message}`);
    return (data ?? null) as { late: boolean; fee: string | null; shares: Record<string, { minor: number; done: boolean }> } | null;
  };
  let mingla = await written();
  if (mingla === null) return true;
  const feeId = refund.stripe_application_fee_id ?? mingla.fee;
  if (typeof feeId !== "string") return false;
  const stripe = stripeTicketRefund();
  // orch-strict-grep-allow stripe-no-idempotency-key — read-only; Stripe retrievals do not accept idempotency keys
  const total = async () => Number((await stripe.applicationFees.retrieve(feeId) as StripeRow).amount_refunded ?? -1);
  try {
    for (let look = 0, before = await total(); look < 4; look += 1) {
      // orch-strict-grep-allow stripe-no-idempotency-key — read-only; Stripe lists do not accept idempotency keys
      const rows = (await stripe.applicationFees.listRefunds(feeId, { limit: 100 })).data as StripeRow[];
      mingla = await written();
      const after = await total();
      if (mingla === null) return true;
      if (after === before) {
        const { late, shares } = mingla;
        const unnamed = await unnamedFeeRows(client, rows);
        const there = new Map(rows.map((row) => [
          String(row.metadata?.source_refund_id ?? (row.id === ownRow ? refund.id : unnamed.get(String(row.id)))),
          Number(row.amount),
        ]));
        return !late && there.size === rows.length && rows.reduce((sum, row) => sum + Number(row.amount), 0) === after &&
          [...there].every(([id, minor]) => minor === (id === refund.id ? refund.fee_reversal_required_cents : shares[id]?.minor)) &&
          Object.entries(shares).every(([id, share]) => !share.done || share.minor === 0 || there.has(id));
      }
      // Another share arrived while this one looked: look again.
      before = after;
    }
  } catch (error) {
    if (!isStripeFeeIdentityPermissionDenied(error)) throw error;
    return false;
  }
  throw new Error("application_fee_shares_moving");
}

/** What Stripe returned of the fee without naming a refund, as when a person did it: the refund it was written down for, if any. */
async function unnamedFeeRows(client: ServiceClient, rows: StripeRow[]): Promise<Map<string, string | undefined>> {
  const ids = rows.filter((row) => !row.metadata?.source_refund_id).map((row) => String(row.id));
  if (ids.length === 0) return new Map();
  const { data, error } = await client.from("source_refund_attempts").select("refund_id,provider_operation_id")
    .eq("leg_type", "application_fee_reversal").in("provider_operation_id", ids);
  if (error) throw new Error("source_refund_fee_attempts_unreadable");
  const written = new Map<string, string>((data ?? []).map((a: { refund_id: string; provider_operation_id: string }) => [a.provider_operation_id, a.refund_id]));
  return new Map(ids.map((id) => [id, written.get(id)]));
}

/**
 * What became of the fee of a refund that is over. One that came back before
 * Stripe's answer about its share was written down: if Stripe returned it, that
 * is written down now. A paid one that asks for none of the fee, as the venue
 * has it from one that came back: is it so at Stripe? If not, a person looks.
 */
export async function checkRefundFee(client: ServiceClient, refund: SourceRefundOperation & RefundToCheck): Promise<void> {
  if (
    refund.provider === "stripe" && refund.buyer_state === "failed_terminal" && refund.stripe_application_fee_id &&
    !["processed", "not_required"].includes(refund.fee_state)
  ) {
    // orch-strict-grep-allow stripe-no-idempotency-key — read-only; Stripe lists do not accept idempotency keys
    const page = await stripeTicketRefund().applicationFees.listRefunds(refund.stripe_application_fee_id, { limit: 100 });
    const share = (page.data as StripeRow[]).find((row) => row.metadata?.source_refund_id === refund.id);
    if (share) await recordFeeShare(client, refund, Math.max(1, Number(refund.active_fee_attempt_no)), share);
    return;
  }
  if (
    refund.provider !== "stripe" || refund.fee_reversal_required_cents !== 0 ||
    !["processed", "cancelled_no_refund_due"].includes(refund.buyer_state)
  ) return;
  const { data: review, error } = await client.rpc("issue_5022_refund_fee_compared", {
    p_refund_id: refund.id,
    p_matches: await feeWentBackAsRecorded(client, refund),
  });
  if (error) throw new Error("source_refund_stop_unavailable");
  if (review === true) await alertRefundReview(refund.id, "fee_returned_differs");
}

/** The look at a refund's fee failed. After a day of that a person looks, and the sweep stops. */
export async function refundFeeUnanswered(client: ServiceClient, refund: SourceRefundOperation & RefundToCheck): Promise<void> {
  if (refund.provider !== "stripe" || refund.buyer_state !== "failed_terminal") return;
  const { data } = await client.rpc("issue_5022_refund_fee_unanswered", { p_refund_id: refund.id, p_due_at: refund.provider_check_due_at });
  if (data === true) await alertRefundReview(refund.id, "fee_unanswered");
}

async function giveBackVenueOrderFee(
  client: ServiceClient,
  operation: SourceRefundOperation,
): Promise<void> {
  const problem = await venueOrderFeeProblem(client, operation);
  const attempt = await ensureAttempt(
    client,
    operation,
    "application_fee_reversal",
  );
  const stop = async (reasonCode: string, words: "fee_not_given_back" | "fee_returned_differs" = "fee_not_given_back"): Promise<void> => {
    await stopVenueOrderRefund(
      client,
      operation,
      "application_fee_reversal",
      attempt.attemptNo,
      reasonCode,
    );
    await alertRefundReview(operation.id, words);
  };
  if (problem) return await stop(problem);
  if (operation.provider === "paystack") {
    // Paystack exposes no fee-refund API: this leg is the ledger's.
    await record(
      client,
      operation,
      "application_fee_reversal",
      attempt.attemptNo,
      "processed",
      operation.fee_reversal_required_cents,
      `paystack-ledger:${operation.id}`,
      "paystack_exact_ledger_allocation",
    );
    return;
  }
  const feeId = operation.stripe_application_fee_id;
  if (!feeId) throw new Error("application_fee_identity_unproven");
  const stripe = stripeTicketRefund();
  let feeRefund: StripeRow | undefined;
  if (!attempt.firstRun || attempt.attemptNo > 1) {
    // orch-strict-grep-allow stripe-no-idempotency-key — read-only; Stripe lists do not accept idempotency keys
    const rows = (await stripe.applicationFees.listRefunds(feeId, { limit: 100 })).data as StripeRow[];
    feeRefund = rows.find((row) =>
      row.metadata?.source_refund_id === operation.id
    );
    if (!feeRefund) {
      // It was asked for before, and since then a person may have returned it:
      // exactly this share is this one's, and anything else is for a person.
      const unnamed = await unnamedFeeRows(client, rows);
      const byHand = rows.filter((row) => unnamed.has(String(row.id)) && !unnamed.get(String(row.id)));
      if (byHand.length > 0) {
        if (
          byHand.length > 1 || Number(byHand[0].amount) !== operation.fee_reversal_required_cents ||
          !await feeWentBackAsRecorded(client, operation, String(byHand[0].id))
        ) {
          return await stop("application_fee_returned_differs", "fee_returned_differs");
        }
        feeRefund = byHand[0];
      }
    }
  }
  if (!feeRefund) {
    if (!await feeWentBackAsRecorded(client, operation)) {
      return await stop("application_fee_returned_differs", "fee_returned_differs");
    }
    try {
      feeRefund = await stripe.applicationFees.createRefund(feeId, {
        amount: operation.fee_reversal_required_cents,
        metadata: {
          source_refund_id: operation.id,
          source_type: operation.source_type,
        },
      }, { idempotencyKey: attempt.idempotencyKey });
    } catch (error) {
      if (!stripeRefusedRefund(error)) throw error;
      return await stop("application_fee_refund_refused");
    }
  }
  if (!feeRefund) throw new Error("application_fee_refund_missing");
  await recordFeeShare(client, operation, attempt.attemptNo, feeRefund);
}

async function recordFeeShare(client: ServiceClient, operation: SourceRefundOperation, attemptNo: number, share: StripeRow): Promise<void> {
  await record(
    client,
    operation,
    "application_fee_reversal",
    attemptNo,
    share.amount === operation.fee_reversal_required_cents
      ? "processed"
      : "needs_attention",
    Number(share.amount ?? 0),
    String(share.id),
    "stripe_verified_application_fee_refund",
  );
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
