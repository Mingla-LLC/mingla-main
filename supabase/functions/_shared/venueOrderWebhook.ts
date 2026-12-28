// ===========================================================================
// Issue #1790 (SPEC #1788 P-28) — venue-order webhook branches.
//
// Co-located as a shared module (the stayPaymentWebhook.ts pattern) so the
// routers stay thin and this logic is unit-testable without importing a
// serve()-on-load entry.
//
// Stripe   — discriminated by `metadata.mingla_venue_order_id`, the same marker
//            shape the RSVP-contribution branch uses
//            (metadata.mingla_purpose === "rsvp_contribution",
//            _shared/stripeWebhookRouter.ts:154). Checked BEFORE the ticket
//            finalize path so the two money paths never cross.
// Paystack — discriminated by the `mingla_vo_` reference prefix, the way the
//            stay arm is discriminated.
//
// BOTH rails converge on ONE database function, pg_venue_order_finalize_payment,
// which is idempotent (FOR UPDATE + early return), gates amount + currency, and
// writes the payout fee snapshot in the SAME transaction as the paid flip. No
// finalize logic is duplicated here.
// ===========================================================================

// deno-lint-ignore-file no-explicit-any

// Issue #1791 — the moment a venue order becomes REAL is the moment staff must
// be told, and this is the only place in the codebase that knows it. `status`
// discriminates the real flip ('finalized') from a webhook replay ('replayed'),
// so a retried delivery cannot re-ring the pass.
import { fireVenueOrderPlacedForOrder } from "./venueOrderNotify.ts";
import { tillChannelFromPaystack } from "./venueTillCard.ts";
import { isMissingTillPaymentColumn } from "./tillMigrationCompat.ts";

type ServiceClient = any;

export interface VenueOrderStripeEvent {
  id: string;
  type: string;
  account?: string | null;
  data: { object: Record<string, unknown> };
}

export interface VenueOrderFinalizeResult {
  matched: boolean;
  status: string;
  orderId?: string;
  brandId?: string | null;
  /** #5022: the order was cancelled before this payment; it is refunded in full. */
  orderCancelled?: boolean;
}

function metadataOf(value: Record<string, unknown>): Record<string, unknown> {
  const metadata = value.metadata;
  return metadata && typeof metadata === "object"
    ? metadata as Record<string, unknown>
    : {};
}

function objectId(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  if (value && typeof value === "object") {
    const id = (value as Record<string, unknown>).id;
    return typeof id === "string" && id.length > 0 ? id : null;
  }
  return null;
}

/** The metadata marker Mingla sets at create. Never inferred from an amount. */
export function venueOrderIdFromStripeEvent(
  event: VenueOrderStripeEvent,
): string | null {
  const value = metadataOf(event.data.object).mingla_venue_order_id;
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function isVenueOrderStripeEvent(event: VenueOrderStripeEvent): boolean {
  return venueOrderIdFromStripeEvent(event) !== null;
}

/**
 * The provider fee, when Stripe actually told us. `balance_transaction` is an
 * ID string unless expanded, and a fee we do not KNOW must stay unknown: a zero
 * placeholder would over-release the venue by exactly the processing cost. The
 * shipped payout-release-sweep fee-capture loop resolves it later
 * (list_missing_payout_source_fees), and until then the money simply waits.
 */
function providerFeeFromCharge(
  charge: Record<string, unknown> | null,
): { feeCents: number | null; balanceTransactionId: string | null } {
  if (charge === null) return { feeCents: null, balanceTransactionId: null };
  const bt = charge.balance_transaction;
  if (bt && typeof bt === "object") {
    const row = bt as Record<string, unknown>;
    const fee = Number(row.fee);
    // Issue #3872: on a direct charge `fee` also contains Mingla's application
    // fee (fee_details type "application_fee"), which the release deducts
    // separately. Keep only the provider's own fee (Stripe always sends
    // fee_details on a balance transaction).
    const details = Array.isArray(row.fee_details) ? row.fee_details : [];
    const applicationFee = details
      .filter((d) => (d as Record<string, unknown>)?.type === "application_fee")
      .reduce((sum, d) => sum + Number((d as Record<string, unknown>).amount ?? 0), 0);
    const providerFee = fee - applicationFee;
    return {
      feeCents: Number.isSafeInteger(providerFee) && providerFee >= 0 &&
          Number.isSafeInteger(applicationFee) && applicationFee >= 0
        ? providerFee
        : null,
      balanceTransactionId: objectId(row.id),
    };
  }
  return { feeCents: null, balanceTransactionId: objectId(bt) };
}

/**
 * #4490 — money the provider took that did not buy what it was billed for: a
 * mismatch (finalize keeps the provider's amount in
 * metadata.provider_money_review), a tab bill paid after its tab was settled, or
 * (#5022) an order paid after it was cancelled (both refunded in full:
 * `lateRefund`). Order and refund ids only, never contact
 * details.
 */
export function logVenueOrderMoneyReview(
  result: VenueOrderFinalizeResult,
  orderId: string,
  provider: "stripe" | "paystack",
  log: (message: string, detail?: Record<string, unknown>) => void = console.error,
): void {
  const r = result as unknown as Record<string, unknown>;
  if (r.status === "amount_or_currency_mismatch") {
    log("[venue-order-webhook] provider money did not match the bill", { orderId, provider });
    return;
  }
  const late = r.lateRefund;
  if (late !== null && typeof late === "object") {
    const refund = late as Record<string, unknown>;
    log(`[venue-order-webhook] payment after the ${
      r.orderCancelled === true ? "order was cancelled" : "tab was settled"
    }; refunded in full`, {
      orderId,
      provider,
      refundId: typeof refund.refundId === "string" ? refund.refundId : null,
      refundReason: typeof refund.reason === "string" ? refund.reason : null,
    });
  }
}

export async function handleVenueOrderStripeEvent(
  client: ServiceClient,
  event: VenueOrderStripeEvent,
): Promise<string | null> {
  const orderId = venueOrderIdFromStripeEvent(event);
  if (orderId === null) return null;
  const object = event.data.object;

  if (
    event.type === "payment_intent.payment_failed" ||
    event.type === "payment_intent.canceled"
  ) {
    // NOTHING has been charged. The row is marked failed so the guest's status
    // card can say so honestly, and so a retry mints a fresh order rather than
    // resurrecting this one. Only a row still pending is touched — a paid order
    // is never un-paid by a late failure event.
    await client
      .from("venue_orders")
      .update({ payment_status: "failed", failed_at: new Date().toISOString() })
      .eq("id", orderId)
      .eq("payment_status", "pending");
    const { data } = await client.from("venue_orders").select("brand_id")
      .eq("id", orderId).maybeSingle();
    return typeof data?.brand_id === "string" ? data.brand_id : null;
  }

  let amountCents: number;
  let currency: string;
  let paymentIntentId: string | null;
  let chargeId: string | null = null;
  let feeCents: number | null = null;
  let balanceTransactionId: string | null = null;

  if (event.type === "payment_intent.succeeded") {
    const charges = object.charges as
      | { data?: Array<Record<string, unknown>> }
      | undefined;
    const latestChargeObject =
      (object.latest_charge && typeof object.latest_charge === "object"
        ? object.latest_charge as Record<string, unknown>
        : null) ?? charges?.data?.[0] ?? null;
    chargeId = objectId(object.latest_charge ?? charges?.data?.[0] ?? null);
    const fee = providerFeeFromCharge(latestChargeObject);
    feeCents = fee.feeCents;
    balanceTransactionId = fee.balanceTransactionId;
    amountCents = Number(object.amount_received ?? object.amount);
    currency = String(object.currency ?? "").toUpperCase();
    paymentIntentId = objectId(object.id);
  } else if (event.type === "checkout.session.completed") {
    amountCents = Number(object.amount_total);
    currency = String(object.currency ?? "").toUpperCase();
    paymentIntentId = objectId(object.payment_intent);
  } else {
    return null;
  }

  if (!Number.isSafeInteger(amountCents) || !/^[A-Z]{3}$/.test(currency)) {
    throw new Error("venue_order_provider_evidence_invalid");
  }

  const { data, error } = await client.rpc("pg_venue_order_finalize_payment", {
    p_order_id: orderId,
    p_provider: "stripe",
    p_paid_amount_cents: amountCents,
    p_currency: currency,
    p_payment_intent_id: paymentIntentId,
    p_charge_id: chargeId,
    p_provider_fee_cents: feeCents,
    p_provider_balance_transaction_id: balanceTransactionId,
  });
  if (error) {
    throw new Error(`venue_order_finalize_failed: ${error.message}`);
  }
  const result = (data ?? {}) as VenueOrderFinalizeResult;
  logVenueOrderMoneyReview(result, orderId, "stripe");
  // Issue #1791 (P-53/P-54) — T0 of the alerting ladder. ONLY on the real flip:
  // 'replayed' means a webhook we already processed came back, and a second
  // "new order" push for one order is how staff learn to ignore them.
  // #5022: an order cancelled before it was paid is no new order.
  if (result.status === "finalized" && result.orderCancelled !== true) {
    await fireVenueOrderPlacedForOrder(client, orderId);
  }
  return typeof result.brandId === "string" ? result.brandId : null;
}

// ---------------------------------------------------------------------------
// Paystack. Paystack accepts no idempotency key, so the bound reference IS the
// key, and it carries a UNIQUE index. A guest order persists it before the
// Paystack call, as the ticket path does. A staff bill (bill to phone, #4490)
// initializes first and binds after, in one conditional write
// (issue_4490_bind_venue_bill_paystack): a transaction that lost the bind is
// never shown, so the bound reference is the only one a guest can pay.
// ---------------------------------------------------------------------------
export const VENUE_ORDER_PAYSTACK_PREFIX = "mingla_vo_";

export function isVenueOrderPaystackReference(reference: unknown): boolean {
  return typeof reference === "string" &&
    reference.startsWith(VENUE_ORDER_PAYSTACK_PREFIX);
}

export function venueOrderPaystackReference(orderId: string): string {
  return `${VENUE_ORDER_PAYSTACK_PREFIX}${orderId}_${
    Date.now().toString(36)
  }`;
}

/**
 * Finalize a verified Paystack charge for a venue order.
 *
 * `verified` is the VERIFY-BY-REFERENCE response, not the webhook body: the
 * webhook body is a hint, the verify call is the truth. Paystack returns the
 * real `fees`, so unlike the Stripe rail the payout fee snapshot lands here.
 */
export async function handleVenueOrderPaystackCharge(
  client: ServiceClient,
  reference: string,
  verified: Record<string, unknown>,
): Promise<VenueOrderFinalizeResult> {
  const lookup = (columns: string) =>
    client
      .from("venue_orders")
      .select(columns)
      .eq("paystack_reference", reference)
      .maybeSingle();
  let { data: order, error: lookupError } = await lookup(
    "id, brand_id, till_payment_id, metadata",
  );
  // [TRANSITIONAL] #4490 O2-T5: before the #4490 migrations reach production
  // there is no till_payment_id; a guest order is then never a Till carrier.
  // Exit: the migrations applied in production (see tillMigrationCompat.ts).
  if (lookupError && isMissingTillPaymentColumn(lookupError)) {
    ({ data: order, error: lookupError } = await lookup("id, brand_id"));
  }
  if (lookupError) {
    throw new Error(`venue_order_paystack_lookup_failed: ${lookupError.message}`);
  }
  if (!order || typeof order.id !== "string") {
    return { matched: false, status: "not_found" };
  }

  const amount = Number(verified.amount);
  const currency = String(verified.currency ?? "").toUpperCase();
  const feesRaw = verified.fees;
  const fees = feesRaw === null || feesRaw === undefined ? null : Number(feesRaw);
  if (!Number.isSafeInteger(amount) || !/^[A-Z]{3}$/.test(currency)) {
    throw new Error("venue_order_provider_evidence_invalid");
  }

  // #4490 spec 08 O2: a Till carrier keeps the verified channel (a bank
  // transfer confirms itself through charge.success) so the finalizer can
  // write it on the Till payment ("Paid by bank transfer").
  if (typeof order.till_payment_id === "string") {
    const channel = tillChannelFromPaystack(verified.channel);
    if (channel !== null) {
      const metadata = (order.metadata ?? {}) as Record<string, unknown>;
      await client.from("venue_orders")
        .update({ metadata: { ...metadata, provider_channel: channel } })
        .eq("id", order.id);
    }
  }

  const { data, error } = await client.rpc("pg_venue_order_finalize_payment", {
    p_order_id: order.id,
    p_provider: "paystack",
    p_paid_amount_cents: amount,
    p_currency: currency,
    p_payment_intent_id: reference,
    p_charge_id: verified.id === undefined || verified.id === null
      ? null
      : String(verified.id),
    p_provider_fee_cents: fees !== null && Number.isSafeInteger(fees) && fees >= 0
      ? fees
      : null,
    p_provider_balance_transaction_id: null,
  });
  if (error) {
    throw new Error(`venue_order_finalize_failed: ${error.message}`);
  }
  const result = (data ?? {}) as VenueOrderFinalizeResult;
  logVenueOrderMoneyReview(result, order.id, "paystack");
  // Issue #1791 — same T0 alert on the Paystack rail, same replay guard. A
  // venue in Lagos must not be the one venue whose queue stays silent.
  // #5022: an order cancelled before it was paid is no new order.
  if (result.status === "finalized" && result.orderCancelled !== true) {
    await fireVenueOrderPlacedForOrder(client, order.id);
  }
  return {
    matched: true,
    status: String(result.status ?? "unknown"),
    orderId: order.id,
    brandId: typeof order.brand_id === "string" ? order.brand_id : null,
  };
}

// ---------------------------------------------------------------------------
// N140 (#4490) — confirm a Paystack venue order ON RETURN.
//
// A menu order used to be confirmed only by the webhook: a guest back from a
// successful payment saw "Payment isn't finished" and was invited to pay
// again until the webhook landed (never, locally). On return the status read
// verifies the transaction by reference (the same verify the webhook uses)
// and, on success, finalizes through the SAME handleVenueOrderPaystackCharge /
// pg_venue_order_finalize_payment path: same amount and currency gate, and
// idempotent with the webhook (FOR UPDATE + early return), so a return racing
// the webhook pays the order once.
// ---------------------------------------------------------------------------

/** What the guest is told while an order is unpaid after a payment start. */
export type VenueOrderReturnCheck = "confirmed" | "in_progress" | "not_paid";

/** Paystack's verify status, in the three words the order page needs. */
export function venueOrderReturnCheckFor(verifyStatus: string): VenueOrderReturnCheck {
  const s = verifyStatus.toLowerCase();
  if (s === "success") return "confirmed";
  if (s === "failed" || s === "abandoned" || s === "reversed") return "not_paid";
  return "in_progress";
}

export async function confirmVenueOrderPaystackOnReturn(
  client: ServiceClient,
  reference: string,
  verify: (reference: string) => Promise<Record<string, unknown>>,
): Promise<VenueOrderReturnCheck> {
  const txn = await verify(reference);
  const check = venueOrderReturnCheckFor(String(txn?.status ?? ""));
  if (check !== "confirmed") return check;
  const outcome = await handleVenueOrderPaystackCharge(client, reference, txn);
  // A mismatch is never "paid": the order stays pending for staff review.
  return outcome.matched && (outcome.status === "finalized" || outcome.status === "replayed")
    ? "confirmed"
    : "in_progress";
}

/** N143 — how long a "still confirming" answer is reused before asking Paystack again. */
export const VENUE_ORDER_RETURN_CHECK_TTL_MS = 30_000;

/**
 * N143 (#4490) — the stored answer to reuse instead of calling Paystack, or
 * null to call. A "not_paid" (declined / abandoned) answer for this reference
 * is final until the guest starts a new payment (a new reference); an
 * "in_progress" answer is reused for 30 s.
 */
/**
 * N143 / N144 (#4490) — what one status read does about Paystack. A guest
 * reopening the payment ("Try again") reuses the order's reference, so the
 * remembered answer is forgotten and Paystack is not asked until they return;
 * otherwise a remembered answer is reused and only a missing one is verified.
 */
export function venueOrderReturnCheckPlan(
  stored: unknown,
  reference: string,
  nowMs: number,
  reopening: boolean,
): { verify: boolean; forget: boolean; answer: VenueOrderReturnCheck | null } {
  if (reopening) {
    return { verify: false, forget: stored !== undefined && stored !== null, answer: "in_progress" };
  }
  const cached = venueOrderCachedReturnCheck(stored, reference, nowMs);
  return cached !== null
    ? { verify: false, forget: false, answer: cached }
    : { verify: true, forget: false, answer: null };
}

export function venueOrderCachedReturnCheck(
  stored: unknown,
  reference: string,
  nowMs: number,
): VenueOrderReturnCheck | null {
  if (stored === null || typeof stored !== "object") return null;
  const s = stored as Record<string, unknown>;
  if (s.reference !== reference) return null;
  if (s.result === "not_paid") return "not_paid";
  const at = typeof s.at === "string" ? Date.parse(s.at) : NaN;
  if (s.result === "in_progress" && Number.isFinite(at) && nowMs - at < VENUE_ORDER_RETURN_CHECK_TTL_MS) {
    return "in_progress";
  }
  return null;
}
