/**
 * Issue #4490 (follow-up to #3645 D1) — a bill-to-phone bill goes to the
 * payment provider ONCE.
 *
 * A waiter's retried tab close, or a second "Send bill" on one order, used to
 * re-price an order already on the Mingla rail and call the provider again:
 *   - Paystack: a second timestamped reference replaced the first. The webhook
 *     finds a venue order by `paystack_reference`, so a guest who paid the
 *     earlier link was charged and the order never turned paid.
 *   - Stripe: the same idempotency key with changed parameters failed and the
 *     live bill was marked failed; after 24 hours a second PaymentIntent.
 *
 * Now:
 *   - billToPhone reads the order FIRST: one already pending on the Mingla rail
 *     is resumed before any re-price or fresh pricing check, so neither a
 *     changed setting nor an older `issue_3645_tab_send_bill` can rewrite it;
 *     the reprice's own `resume` answer covers a send racing this one;
 *   - Paystack is initialized first and then bound in ONE conditional write
 *     (reference, status token and link, only while no reference is bound):
 *     of two concurrent sends exactly one binds, the other hands back that
 *     bill, and a link that was never bound is never shown, so it cannot be
 *     paid. A crash before the bind leaves nothing bound: the retry sends again;
 *   - a resume hands back the provider object the order already has (the
 *     stored Paystack link, the same PaymentIntent), never a new one, and never
 *     marks the order failed.
 *
 * Only a staff bill is resumed (`metadata.settlement_method = 'bill_to_phone'`,
 * no Stripe Checkout Session): a guest's own online order is never handed to a
 * pad or given a second payment object.
 *
 * Provider calls are injected (`VenueBillDeps`) so every branch is testable.
 */
import {
  resolveBoundVenueOrderPaymentContinuation,
  type VenueOrderContinuationDependencies,
  type VenueOrderContinuationRow,
} from "./venueOrderPaymentContinuation.ts";
import { mergedVenueOrderMetadata } from "./venueOrderCore.ts";

// deno-lint-ignore no-explicit-any
type ServiceClient = any;
type Log = (message: string, detail?: Record<string, unknown>) => void;

/** The staff refusal when a bill is already out and cannot be handed back. */
export const BILL_ALREADY_SENT = "bill_already_sent" as const;

/** The atomic Paystack bind (20281212004490). */
export const BIND_PAYSTACK_RPC = "issue_4490_bind_venue_bill_paystack";

/**
 * Stripe keeps an idempotency key for 24 hours. Past that, re-creating "the
 * same" PaymentIntent from the row could make a second one, so a bill with no
 * PaymentIntent bound that long after `metadata.bill_sent_at` is not
 * re-created.
 */
export const STRIPE_IDEMPOTENCY_SAFE_MS = 23 * 60 * 60 * 1000;

export type VenueBillRefusal =
  | typeof BILL_ALREADY_SENT
  | "transition_not_allowed"
  | "tab_bill_not_sendable"
  | "internal_error";

export type VenueBillSendResult =
  | {
    ok: true;
    provider: "paystack";
    /** true when this request handed back a bill that was already out. */
    resumed: boolean;
    authorizationUrl: string;
    /** null on a resume: the guest's link carries the token it was sent with. */
    buyerStatusToken: string | null;
    totalCents: number;
    currency: string;
  }
  | {
    ok: true;
    provider: "stripe";
    resumed: boolean;
    paymentIntentId: string;
    clientSecret: string;
    stripeAccountId: string;
    buyerStatusToken: string | null;
    totalCents: number;
    currency: string;
  }
  | { ok: false; code: VenueBillRefusal };

export interface VenueBillDeps extends VenueOrderContinuationDependencies {
  createPaymentIntent: (
    body: Record<string, unknown>,
    options: { idempotencyKey: string; stripeAccount: string },
  ) => Promise<Record<string, unknown>>;
  paymentMethodTypes: () => readonly string[];
  /**
   * Initialize the Paystack transaction for this bill. The caller owns the
   * callback URL (it carries `buyerStatusToken`) and the split.
   */
  initializePaystack: (bill: VenueBillPaystackInput) => Promise<{ authorization_url: string }>;
  newPaystackReference: (orderId: string) => string;
  newBuyerStatusToken: () => string;
  sha256Hex: (value: string) => Promise<string>;
  /** Describe a PaymentIntent create failure for `failure_reason`. */
  describeStripeFailure: (error: unknown) => string;
  /** Stripe first send only: mark the order failed (today's behaviour). */
  markFailed: (orderId: string, reason: string) => Promise<void>;
}

export interface VenueBillPaystackInput {
  orderId: string;
  brandId: string;
  reference: string;
  buyerStatusToken: string;
  totalCents: number;
  buyerEmail: string;
  applicationFeeCents: number;
}

export const venueBillIdempotencyKey = (orderId: string): string =>
  `venue_order:${orderId}`;

/**
 * The PaymentIntent body. The first send builds it from the priced money and a
 * resume from the stored row; both hold the same values, so the idempotency
 * key always sees the same parameters.
 */
export function venueBillPaymentIntentBody(input: {
  orderId: string;
  brandId: string;
  totalCents: number;
  currency: string;
  buyerEmail: string;
  applicationFeeCents: number;
  paymentMethodTypes: readonly string[];
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    amount: input.totalCents,
    currency: input.currency.toLowerCase(),
    payment_method_types: [...input.paymentMethodTypes],
    metadata: {
      mingla_venue_order_id: input.orderId,
      mingla_brand_id: input.brandId,
      mingla_buyer_email: input.buyerEmail,
    },
  };
  // #3645 flat 4.5%: application fee = take-rate + platform service fee.
  if (input.applicationFeeCents > 0) {
    body.application_fee_amount = input.applicationFeeCents;
  }
  return body;
}

/** The order columns a resume reads. */
export const VENUE_BILL_ROW_COLUMNS =
  "id, brand_id, money_path, provider, payment_status, total_cents, currency, " +
  "expires_at, buyer_email, mingla_fee_cents, " +
  "platform_service_fee_cents, stripe_payment_intent_id, " +
  "stripe_checkout_session_id, stripe_account_id, paystack_reference, metadata";

interface VenueBillRow extends VenueOrderContinuationRow {
  money_path: string;
  buyer_email: string | null;
  mingla_fee_cents: number | null;
  platform_service_fee_cents: number | null;
}

/** A pending staff bill on the Mingla rail: the only order a pad resumes. */
function isResumableStaffBill(row: VenueBillRow | null): row is VenueBillRow {
  if (row === null) return false;
  const metadata = row.metadata !== null && typeof row.metadata === "object"
    ? row.metadata as Record<string, unknown>
    : {};
  return row.money_path === "mingla" &&
    row.payment_status === "pending" &&
    metadata.settlement_method === "bill_to_phone" &&
    row.stripe_checkout_session_id === null;
}

/**
 * True when the order is pending on the Mingla rail with a provider object
 * already bound (a Paystack reference, a PaymentIntent or a Checkout
 * Session): billToPhone then resumes before any fresh pricing check or
 * re-price, so neither a changed setting nor an older
 * `issue_3645_tab_send_bill` can rewrite a bill that is out. An order on the
 * rail with nothing bound goes through the reprice, whose `resume` answer
 * sends it. A read failure answers false (the reprice still guards).
 */
export async function venueBillAlreadyOut(
  client: ServiceClient,
  orderId: string,
): Promise<boolean> {
  try {
    const { data, error } = await client
      .from("venue_orders")
      .select(
        "money_path, payment_status, paystack_reference, " +
          "stripe_payment_intent_id, stripe_checkout_session_id",
      )
      .eq("id", orderId)
      .maybeSingle();
    if (error || data === null || typeof data !== "object") return false;
    const row = data as Record<string, unknown>;
    return row.money_path === "mingla" && row.payment_status === "pending" &&
      (row.paystack_reference != null || row.stripe_payment_intent_id != null ||
        row.stripe_checkout_session_id != null);
  } catch {
    return false;
  }
}

/**
 * Bind a Paystack transaction that was just initialized: reference, the
 * status token its callback carries, and the link a resume hands back, in one
 * write, only while the order is pending on the rail with no reference.
 * "lost" means another send bound first: that send owns the bill.
 */
export async function bindVenueBillPaystack(
  client: ServiceClient,
  input: { orderId: string; reference: string; tokenHash: string; authorizationUrl: string },
  log: Log = console.error,
): Promise<"bound" | "lost" | "error"> {
  // The function refuses anything else; the fallback write must too.
  if (
    !PAYSTACK_CHECKOUT.test(input.authorizationUrl) ||
    !input.reference.startsWith(`mingla_vo_${input.orderId}_`) ||
    !/^[0-9a-f]{64}$/.test(input.tokenHash)
  ) {
    log("[venue-order-staff] paystack bind refused a malformed link", {
      orderId: input.orderId,
    });
    return "error";
  }
  const { data, error } = await client.rpc(BIND_PAYSTACK_RPC, {
    p_order_id: input.orderId,
    p_reference: input.reference,
    p_token_hash: input.tokenHash,
    p_authorization_url: input.authorizationUrl,
  });
  if (!error) return data === true ? "bound" : "lost";
  if (!isMissingFunction(error, BIND_PAYSTACK_RPC)) {
    log("[venue-order-staff] paystack bind failed", { orderId: input.orderId });
    return "error";
  }
  // [TRANSITIONAL] #4490: before 20281212004490 is applied, the same
  // conditional write through PostgREST (its metadata merge is read, then
  // write). Exit: the migration applied in production.
  const metadata = await mergedVenueOrderMetadata(client, input.orderId, {
    payment_continuation: {
      authorization_url: input.authorizationUrl,
      reference: input.reference,
    },
  });
  const { data: rows, error: updateError } = await client
    .from("venue_orders")
    .update({
      paystack_reference: input.reference,
      buyer_status_token_hash: input.tokenHash,
      metadata,
    })
    .eq("id", input.orderId)
    .eq("money_path", "mingla")
    .eq("payment_status", "pending")
    .is("paystack_reference", null)
    .select("id");
  if (updateError) {
    log("[venue-order-staff] paystack bind failed", { orderId: input.orderId });
    return "error";
  }
  return Array.isArray(rows) && rows.length === 1 ? "bound" : "lost";
}

/** PGRST202, or a missing-function error that names THIS function. */
function isMissingFunction(error: unknown, name: string): boolean {
  if (error === null || typeof error !== "object") return false;
  const e = error as Record<string, unknown>;
  if (e.code === "PGRST202") return true;
  const message = typeof e.message === "string" ? e.message : "";
  return message.includes(name) && message.includes("does not exist");
}

const PAYSTACK_CHECKOUT = /^https:\/\/checkout\.paystack\.com\//;

/**
 * Paystack: initialize, then bind. Used by the first send and by a resume of
 * an order on the rail that has no reference bound yet.
 */
export async function sendVenueBillPaystack(
  client: ServiceClient,
  input: {
    orderId: string;
    brandId: string;
    totalCents: number;
    buyerEmail: string;
    applicationFeeCents: number;
    buyerStatusToken: string;
    resumed: boolean;
    refusal: "transition_not_allowed" | "tab_bill_not_sendable";
  },
  deps: VenueBillDeps,
  log: Log = console.error,
): Promise<VenueBillSendResult> {
  const reference = deps.newPaystackReference(input.orderId);
  let authorizationUrl: string;
  try {
    const init = await deps.initializePaystack({
      orderId: input.orderId,
      brandId: input.brandId,
      reference,
      buyerStatusToken: input.buyerStatusToken,
      totalCents: input.totalCents,
      buyerEmail: input.buyerEmail,
      applicationFeeCents: input.applicationFeeCents,
    });
    authorizationUrl = String(init.authorization_url ?? "");
  } catch (err) {
    if (input.resumed) {
      // A resume never fails the bill: the send that moved it onto the rail
      // may still be initializing, and failing the order would make its bind
      // lose a bill no guest has seen. The pad retries.
      log("[venue-order-staff] paystack initialize failed on a resume", {
        orderId: input.orderId,
      });
      return { ok: false, code: "internal_error" };
    }
    // Only an order with nothing bound is marked failed (today's behaviour);
    // a bill another send bound meanwhile is live and is handed back.
    const failed = await markUnboundPaystackBillFailed(
      client,
      input.orderId,
      String((err as Error)?.message ?? err),
    );
    if (failed) return { ok: false, code: "internal_error" };
    return await resumeVenueBill(client, input.orderId, input.refusal, deps, log, {
      sendIfUnbound: false,
    });
  }

  const bind = await bindVenueBillPaystack(client, {
    orderId: input.orderId,
    reference,
    tokenHash: await deps.sha256Hex(input.buyerStatusToken),
    authorizationUrl,
  }, log);
  if (bind === "lost") {
    // Another send bound first. This link was never bound, so it is never
    // shown and cannot be paid; that send's bill is handed back instead.
    log("[venue-order-staff] paystack bind lost; unbound transaction left unshown", {
      orderId: input.orderId,
      reference,
    });
    return await resumeVenueBill(client, input.orderId, input.refusal, deps, log, {
      sendIfUnbound: false,
    });
  }
  if (bind === "error") return { ok: false, code: "internal_error" };
  return {
    ok: true,
    provider: "paystack",
    resumed: input.resumed,
    authorizationUrl,
    buyerStatusToken: input.buyerStatusToken,
    totalCents: input.totalCents,
    currency: "NGN",
  };
}

/**
 * Mark a Paystack bill failed only while no reference is bound to it, so a
 * failed initialize never fails a bill another send bound. True when marked.
 */
async function markUnboundPaystackBillFailed(
  client: ServiceClient,
  orderId: string,
  reason: string,
): Promise<boolean> {
  const { data, error } = await client
    .from("venue_orders")
    .update({
      payment_status: "failed",
      failed_at: new Date().toISOString(),
      metadata: await mergedVenueOrderMetadata(client, orderId, {
        failure_reason: reason.slice(0, 500),
      }),
    })
    .eq("id", orderId)
    .eq("payment_status", "pending")
    .is("paystack_reference", null)
    .select("id");
  return !error && Array.isArray(data) && data.length === 1;
}

function isStripeIdempotencyError(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const e = error as Record<string, unknown>;
  return e.type === "StripeIdempotencyError" ||
    e.rawType === "idempotency_error" ||
    e.code === "idempotency_key_in_use";
}

/** Stripe, first send: create the PaymentIntent and bind it. */
export async function sendVenueBillStripe(
  client: ServiceClient,
  input: {
    orderId: string;
    brandId: string;
    totalCents: number;
    currency: string;
    buyerEmail: string;
    applicationFeeCents: number;
    stripeAccountId: string;
    buyerStatusToken: string;
    refusal: "transition_not_allowed" | "tab_bill_not_sendable";
  },
  deps: VenueBillDeps,
  log: Log = console.error,
): Promise<VenueBillSendResult> {
  let intent: Record<string, unknown>;
  try {
    intent = await deps.createPaymentIntent(
      venueBillPaymentIntentBody({
        orderId: input.orderId,
        brandId: input.brandId,
        totalCents: input.totalCents,
        currency: input.currency,
        buyerEmail: input.buyerEmail,
        applicationFeeCents: input.applicationFeeCents,
        paymentMethodTypes: deps.paymentMethodTypes(),
      }),
      {
        idempotencyKey: venueBillIdempotencyKey(input.orderId),
        stripeAccount: input.stripeAccountId,
      },
    );
  } catch (err) {
    if (isStripeIdempotencyError(err)) {
      // Another send holds this key (in flight, or with other parameters):
      // its PaymentIntent is the bill. Never marked failed.
      log("[venue-order-staff] bill send met an existing key", { orderId: input.orderId });
      return { ok: false, code: BILL_ALREADY_SENT };
    }
    await deps.markFailed(input.orderId, deps.describeStripeFailure(err));
    return { ok: false, code: "internal_error" };
  }
  const bound = await bindPaymentIntent(client, input.orderId, String(intent.id ?? ""), log);
  // Never report a PaymentIntent the row does not hold: a retry under the
  // same key returns it and binds it.
  if (bound === "error") return { ok: false, code: "internal_error" };
  if (bound === "taken") {
    return await resumeVenueBill(client, input.orderId, input.refusal, deps, log, {
      sendIfUnbound: false,
    });
  }
  return {
    ok: true,
    provider: "stripe",
    resumed: false,
    paymentIntentId: String(intent.id ?? ""),
    clientSecret: String(intent.client_secret ?? ""),
    stripeAccountId: input.stripeAccountId,
    buyerStatusToken: input.buyerStatusToken,
    totalCents: input.totalCents,
    currency: input.currency,
  };
}

/**
 * Bind the PaymentIntent while none is bound. "taken" means one is bound
 * already (another send of the same key); the caller hands that one back.
 */
async function bindPaymentIntent(
  client: ServiceClient,
  orderId: string,
  paymentIntentId: string,
  log: Log,
): Promise<"bound" | "taken" | "error"> {
  if (paymentIntentId === "") return "error";
  const { data, error } = await client
    .from("venue_orders")
    .update({ stripe_payment_intent_id: paymentIntentId })
    .eq("id", orderId)
    .is("stripe_payment_intent_id", null)
    .select("id");
  if (error) {
    log("[venue-order-staff] payment intent bind failed", { orderId });
    return "error";
  }
  return Array.isArray(data) && data.length === 1 ? "bound" : "taken";
}

/**
 * billToPhone after its reprice: hand back the bill (`resume`, from the row's
 * own money, never this request's) or send it for the first time.
 */
export async function sendVenueBill(
  client: ServiceClient,
  input: {
    resume: boolean;
    provider: "paystack" | "stripe";
    orderId: string;
    brandId: string;
    totalCents: number;
    currency: string;
    buyerEmail: string;
    applicationFeeCents: number;
    stripeAccountId: string | null;
    buyerStatusToken: string;
    refusal: "transition_not_allowed" | "tab_bill_not_sendable";
  },
  deps: VenueBillDeps,
  log: Log = console.error,
): Promise<VenueBillSendResult> {
  if (input.resume) {
    return await resumeVenueBill(client, input.orderId, input.refusal, deps, log);
  }
  if (input.provider === "paystack") {
    return await sendVenueBillPaystack(client, {
      orderId: input.orderId,
      brandId: input.brandId,
      totalCents: input.totalCents,
      buyerEmail: input.buyerEmail,
      applicationFeeCents: input.applicationFeeCents,
      buyerStatusToken: input.buyerStatusToken,
      resumed: false,
      refusal: input.refusal,
    }, deps, log);
  }
  if (input.stripeAccountId === null) return { ok: false, code: "internal_error" };
  return await sendVenueBillStripe(client, {
    orderId: input.orderId,
    brandId: input.brandId,
    totalCents: input.totalCents,
    currency: input.currency,
    buyerEmail: input.buyerEmail,
    applicationFeeCents: input.applicationFeeCents,
    stripeAccountId: input.stripeAccountId,
    buyerStatusToken: input.buyerStatusToken,
    refusal: input.refusal,
  }, deps, log);
}

/**
 * Hand back the bill a pending staff bill already has. Never re-prices, never
 * binds a second Paystack reference or PaymentIntent, never marks the order
 * failed. Money in the answer is the row's. `refusal` is the code for an order
 * that is not a pending staff bill on the rail (`tab_bill_not_sendable` on a
 * tab, `transition_not_allowed` for one order). `sendIfUnbound: false` (the
 * early resume, and after this request's own Paystack send lost or failed)
 * never initializes Paystack or creates a PaymentIntent.
 */
export async function resumeVenueBill(
  client: ServiceClient,
  orderId: string,
  refusal: "transition_not_allowed" | "tab_bill_not_sendable",
  deps: VenueBillDeps,
  log: Log = console.error,
  options: { sendIfUnbound: boolean } = { sendIfUnbound: true },
): Promise<VenueBillSendResult> {
  const { data, error } = await client
    .from("venue_orders")
    .select(VENUE_BILL_ROW_COLUMNS)
    .eq("id", orderId)
    .maybeSingle();
  if (error) {
    log("[venue-order-staff] bill resume read failed", { orderId });
    return { ok: false, code: "internal_error" };
  }
  const row = data as VenueBillRow | null;
  if (!isResumableStaffBill(row)) return { ok: false, code: refusal };
  const totalCents = Number(row.total_cents);
  const applicationFeeCents = Number(row.mingla_fee_cents ?? 0) +
    Number(row.platform_service_fee_cents ?? 0);

  // A Stripe retrieve that throws is "try again", not "already sent".
  let retrieveThrew = false;
  const probe: VenueBillDeps = {
    ...deps,
    retrievePaymentIntent: async (id, account) => {
      try {
        return await deps.retrievePaymentIntent(id, account);
      } catch (err) {
        retrieveThrew = true;
        throw err;
      }
    },
  };

  if (row.provider === "paystack") {
    if (row.paystack_reference === null) {
      if (!options.sendIfUnbound) return { ok: false, code: refusal };
      // On the rail with nothing bound (a send that stopped before its bind,
      // or one still initializing): nothing is out, so this request sends it
      // from the row, through the same bind.
      return await sendVenueBillPaystack(client, {
        orderId,
        brandId: row.brand_id,
        totalCents,
        buyerEmail: String(row.buyer_email ?? ""),
        applicationFeeCents,
        buyerStatusToken: deps.newBuyerStatusToken(),
        resumed: true,
        refusal,
      }, deps, log);
    }
    const bound = await resolveBoundVenueOrderPaymentContinuation(row, "native", probe);
    if (bound?.kind === "requires_paystack_redirect") {
      log("[venue-order-staff] bill resumed", { orderId, provider: "paystack" });
      return {
        ok: true,
        provider: "paystack",
        resumed: true,
        authorizationUrl: bound.authorizationUrl,
        buyerStatusToken: null,
        totalCents,
        currency: row.currency,
      };
    }
    // A reference with no stored link: a bill sent before links were stored.
    log("[venue-order-staff] bill out, cannot be handed back", {
      orderId,
      provider: "paystack",
      reason: "no_stored_link",
    });
    return { ok: false, code: BILL_ALREADY_SENT };
  }

  if (row.provider === "stripe" && row.stripe_account_id) {
    if (row.stripe_payment_intent_id !== null) {
      const bound = await resolveBoundVenueOrderPaymentContinuation(row, "native", probe);
      if (bound?.kind === "requires_payment") {
        log("[venue-order-staff] bill resumed", { orderId, provider: "stripe" });
        return {
          ok: true,
          provider: "stripe",
          resumed: true,
          paymentIntentId: bound.paymentIntentId,
          clientSecret: bound.clientSecret,
          stripeAccountId: bound.stripeAccountId,
          buyerStatusToken: null,
          totalCents,
          currency: row.currency,
        };
      }
      if (retrieveThrew) return { ok: false, code: "internal_error" };
      // Processing, succeeded, cancelled, or not this order's: never a second.
      return { ok: false, code: BILL_ALREADY_SENT };
    }
    // On the rail with no PaymentIntent bound (a send that stopped before the
    // id was written, or one still in flight): the same key and the same
    // parameters, from the row, return that send's PaymentIntent, while Stripe
    // still holds the key.
    if (!options.sendIfUnbound) return { ok: false, code: refusal };
    // Anchored on when the bill was first sent (written once, with the move
    // onto the rail), never updated_at, which every later write moves.
    const sentAtRaw = (row.metadata as Record<string, unknown> | null)?.bill_sent_at;
    const sentAt = typeof sentAtRaw === "string" ? Date.parse(sentAtRaw) : NaN;
    const now = (deps.now ?? Date.now)();
    if (!Number.isFinite(sentAt) || now - sentAt > STRIPE_IDEMPOTENCY_SAFE_MS) {
      log("[venue-order-staff] bill out, cannot be handed back", {
        orderId,
        provider: "stripe",
        reason: "no_payment_intent_bound",
      });
      return { ok: false, code: BILL_ALREADY_SENT };
    }
    let intent: Record<string, unknown>;
    try {
      intent = await deps.createPaymentIntent(
        venueBillPaymentIntentBody({
          orderId,
          brandId: row.brand_id,
          totalCents,
          currency: row.currency,
          buyerEmail: String(row.buyer_email ?? ""),
          applicationFeeCents,
          paymentMethodTypes: deps.paymentMethodTypes(),
        }),
        {
          idempotencyKey: venueBillIdempotencyKey(orderId),
          stripeAccount: row.stripe_account_id,
        },
      );
    } catch (err) {
      // Never marked failed here: the other send's PaymentIntent may be live.
      log("[venue-order-staff] bill resume create failed", {
        orderId,
        idempotency: isStripeIdempotencyError(err),
      });
      return {
        ok: false,
        code: isStripeIdempotencyError(err) ? BILL_ALREADY_SENT : "internal_error",
      };
    }
    const metadata = intent.metadata as Record<string, unknown> | undefined;
    if (
      Number(intent.amount) !== totalCents ||
      metadata?.mingla_venue_order_id !== orderId ||
      String(intent.client_secret ?? "") === ""
    ) {
      return { ok: false, code: BILL_ALREADY_SENT };
    }
    const bound = await bindPaymentIntent(client, orderId, String(intent.id ?? ""), log);
    if (bound === "error") return { ok: false, code: "internal_error" };
    if (bound === "taken") {
      return await resumeVenueBill(client, orderId, refusal, deps, log, { sendIfUnbound: false });
    }
    return {
      ok: true,
      provider: "stripe",
      resumed: true,
      paymentIntentId: String(intent.id ?? ""),
      clientSecret: String(intent.client_secret ?? ""),
      stripeAccountId: row.stripe_account_id,
      buyerStatusToken: null,
      totalCents,
      currency: row.currency,
    };
  }

  return { ok: false, code: refusal };
}
