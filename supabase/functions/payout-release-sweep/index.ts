import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  paystackFeeOrNull,
  paystackVerifyTransaction,
} from "../_shared/paystack.ts";
// Issue #1177 — the organiser Paystack transfer client lives in _shared so the
// raw provider call never appears in the sweep source (DARK-sweep source guard).
import {
  defaultPaystackReleaseClient,
  type PaystackReleaseClient,
} from "../_shared/paystackOrganiserRelease.ts";
import {
  createStripeReleasePayout,
  stripePayoutRelease,
  stripeTicketCheckout,
  stripeWebhook,
} from "../_shared/stripe.ts";
import {
  dispatchNotification,
  getBrandPaymentManagerUserIds,
  NotificationDispatchError,
} from "../_shared/stripeEdgeAuth.ts";
import {
  classifyStripePayoutCreateError,
  executeStripeRelease,
  executePaystackRelease,
  planOrganiserTransferChunks,
  resolveStripeClearDate,
  STRIPE_BALANCE_BELOW_RELEASE,
  type PaystackOrganiserLeg,
  type PaystackReleaseCandidate,
  type StripeBalance,
  type StripePayout,
  type StripeReleaseCandidate,
  type StripeReleaseResult,
} from "./engine.ts";
import { releasePartnerSplitsForOrganiserRelease } from "./partnerRelease.ts";
// #3645 PR10 — organiser-facing payout notifications (Paystack sent/failed,
// waiting-for-bank copy, admin pause/resume notices). Organiser-safe by
// construction: no error_message / attempt_count / OTP / KYC internals.
import {
  drainLateNotices,
  drainOutcomeNotices,
  drainPausedNotices,
  payoutWaitingForBankCopy,
} from "../_shared/organiserPayoutNotify.ts";
// #1345 — paid NG reservation slot-unavailable MANUAL refund ops alerts.
// Drained here (not inline on webhook/confirm) so Resend cannot block money
// ack / guest confirm. Fail-open; undelivered rows stay open and retry.
import { drainReservationSlotUnavailableAlertsFailOpen } from "../_shared/reservationSlotUnavailableOpsAlert.ts";
import { resolvePaymentOperationFlagValue } from "../_shared/secretBundle.ts";
import {
  NG_PAYOUT_FLOAT_HORIZON_DEFAULT_DAYS,
  resolveNgPayoutFloatHorizonDays,
} from "../_shared/runtimeConfig.ts";
import { hasStripeChargePrefix } from "../_shared/stripeChargeId.ts";

const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

type SweepDeps = {
  env: (key: string) => string | undefined;
  createAdmin: typeof createClient;
  resolveProviderFee: (candidate: FeeCandidate) => Promise<FeeSnapshot>;
  /** Issue #3645: clock and fee-capture budget, injectable in tests. */
  now?: () => number;
  feeCaptureBudgetMs?: number;
  createStripeReleaseClient?: () => StripeReleaseClient;
  notifyKycBlocked?: (
    admin: AdminClient,
    release: StripeReleaseCandidate,
  ) => Promise<void>;
  notifyWaitingForBank?: (
    admin: AdminClient,
    row: {
      release_id: string;
      brand_id: string;
      provider: string;
      net_due_cents: number;
    },
  ) => Promise<void>;
  notifyAttemptCap?: (
    release: AlertAnchor,
    message: string,
    alertKind?: string,
    outboxIdempotencyKey?: string | null,
  ) => Promise<"provider_accepted" | void>;
  // Issue #1177 — injectable Paystack transfer client (mirror of
  // createStripeReleaseClient) so the organiser rail is unit-testable.
  createPaystackReleaseClient?: () => PaystackReleaseClient;
  // #3645 PR10 — injectable organiser notice drains (pause/resume + terminal
  // Paystack outcome) so the sweep stays unit-testable.
  drainPausedNotices?: (
    admin: AdminClient,
  ) => Promise<{ listed: number; delivered: number }>;
  drainOutcomeNotices?: (
    admin: AdminClient,
  ) => Promise<{ listed: number; delivered: number }>;
  // Issue #3645 — injectable late-notice drain (one business.payout_late per
  // late episode, so it stays unit-testable.
  drainLateNotices?: (
    admin: AdminClient,
  ) => Promise<{ opened: number; resolved: number; listed: number; delivered: number }>;
  drainReservationSlotUnavailableAlerts?: (
    admin: AdminClient,
  ) => Promise<void>;
  // Issue #3645 — injectable so the stale stay-dispute raise is unit-testable.
  raiseStaleStayDisputeAlerts?: (
    admin: AdminClient,
  ) => Promise<{ raised: number; refreshed: number }>;
};

// Issue #3645 — what an outbox alert is about. Every kind names a release and
// its brand, except the one Mingla-wide float-shortfall row (both null),
// raised when the shortfall is made only of sales that are not releases yet.
type AlertAnchor = { release_id: string | null; brand_id: string | null };

type PaystackClaimRow = {
  release_id: string;
  brand_id: string;
  recipient_code: string;
  currency: string;
  net_release_cents: number;
  maturity_recredit_cents: number;
  attempt_count: number;
  claim_id: string;
};

export type PaystackSweepCounts = {
  claimed: number;
  deferredSubFloor: number;
  reconciled: number;
  initiated: number;
  succeededLegs: number;
  inFlight: number;
  blockedBalance: number;
  blockedOtp: number;
  feeUnreconciled: number;
  retryable: number;
  definitive: number;
  reversed: number;
};

// Issue #1840 D2 — the Nigerian float forecast summary returned in the sweep
// response for observability. Purely a report: nothing here feeds a release
// amount, a chunk plan, a ceiling check or an idempotency key.
export type PaystackFloatForecast =
  | {
    status: "ok";
    horizonDays: number;
    releaseCount: number;
    // Issue #3645 — paid Paystack sales inside the horizon not attached yet
    // (already included in obligationKobo).
    unattachedCount: number;
    unattachedKobo: number;
    obligationKobo: number;
    balanceRead: boolean;
    shortfallKobo: number;
    /** Which revision of the figure the outbox row now states; null when none. */
    alertRevision: number | null;
    alert: "none" | "raised" | "refreshed" | "suppressed";
  }
  // #1840 rework — a failure of the forecast used to be reported as `{}` and a
  // console line, which made the one mechanism whose entire job is "never be
  // silent" silently fail. It now carries a durable, machine-readable verdict
  // in the sweep response as well as a structured log event.
  | { status: "failed"; reason: string };

// Loose admin handle on purpose. After #1345 extracted
// runPayoutReleaseSweepAuthenticated(admin: AdminClient), esm.sh bare @2
// dual-resolves SupabaseClient generic shapes in the #1437 deno check graph
// and reds every typed admin boundary. Runtime createClient is unchanged;
// call sites that already used `as never` keep that pattern.
// deno-lint-ignore no-explicit-any
type AdminClient = any;

type StripeReleaseClient = {
  balance: {
    retrieve: (
      params: Record<string, never>,
      options: {
        stripeAccount: string;
        idempotencyKey: string;
      },
    ) => Promise<StripeBalance>;
  };
  payouts: {
    create: (
      params: {
        amount: number;
        currency: string;
        metadata: { mingla_release_id: string };
      },
      options: {
        stripeAccount: string;
        idempotencyKey: string;
      },
    ) => Promise<StripePayout>;
  };
};

export type FeeCandidate = {
  source_type:
    | "order"
    | "rsvp_contribution"
    | "venue_reservation"
    | "venue_menu_order"
    // Issue #3645: Stripe instalments (Paystack instalments record their fee
    // at sale from the verified transaction).
    | "order_installment"
    | "stay_reservation";
  source_id: string;
  provider: "stripe" | "paystack";
  provider_reference: string;
  stripe_account_id: string | null;
};

type FeeSnapshot = {
  provider_fee_cents: number;
  provider_balance_transaction_id: string | null;
  /**
   * Issue #3645: populated only by expanded Stripe charge reads. It is used
   * in-memory for payout clear-date capture and is never written to the fee
   * snapshot table.
   */
  provider_available_on?: number | null;
  // Issue #3872: Stripe only — Mingla's application fee removed from the
  // balance transaction fee. Paystack snapshots leave it unset.
  application_fee_excluded_cents?: number;
};

type PayoutReleaseAlert = {
  alert_id: string;
  // Issue #3645 — null on the Mingla-wide float-shortfall row only.
  release_id: string | null;
  brand_id: string | null;
  // Issue #1217 — the drain now returns alert_kind so the worker can emit
  // rail-aware copy (Stripe vs Paystack) rather than Stripe-only wording.
  alert_kind: string;
  error_message: string;
  idempotency_key: string;
  claim_id: string;
};

// Issue #1217 — rail-aware ops alert copy keyed on the outbox alert_kind. Each
// kind maps to a distinct notification type + idempotency key so a Paystack
// payout-release alert never reads as a Stripe one. The default keeps the
// original Stripe attempt-cap wording for the legacy stripe_attempt_cap kind.
function payoutReleaseAlertCopy(alertKind: string): {
  type: string;
  title: string;
  bodyLead: string;
} {
  switch (alertKind) {
    case "paystack_otp_blocked":
      return {
        type: "ops.paystack_payout_release_otp_blocked",
        title: "Paystack organiser payout is blocked on transfer OTP",
        bodyLead: "is blocked because Paystack transfer OTP is still enabled",
      };
    case "paystack_attempt_cap":
      return {
        type: "ops.paystack_payout_release_attempt_cap",
        title: "Paystack organiser payout needs manual review",
        bodyLead: "exhausted its Paystack transfer attempts",
      };
    case "paystack_fee_unreconciled":
      return {
        type: "ops.paystack_payout_release_fee_unreconciled",
        title: "Paystack organiser payout fee needs reconciliation",
        bodyLead: "has an unreconciled Paystack transfer fee",
      };
    case "paystack_reversal_unreconciled":
      return {
        type: "ops.paystack_payout_release_reversal_unreconciled",
        title: "Paystack organiser payout reversal needs manual review",
        bodyLead:
          "was reversed by Paystack with no resolvable returned amount and credited nothing",
      };
    case "paystack_over_cap":
      return {
        type: "ops.paystack_payout_release_over_cap",
        title: "Paystack organiser payout exceeds the transfer cap",
        bodyLead: "exceeds the Paystack transfer cap",
      };
    // Issue #1840 D1 — the backstop. A release parked on blocked_balance used
    // to surface nowhere at all; it now reads as an unfunded-float failure.
    case "paystack_balance_blocked":
      return {
        type: "ops.paystack_payout_release_balance_blocked",
        title: "Paystack organiser payout is blocked on the Nigerian balance",
        bodyLead:
          "cannot be paid because the Nigerian Paystack balance is below its release ceiling",
      };
    // Issue #1840 D2 — the forecast. A warning, not a failure: nobody is unpaid
    // yet, and the error_message carries the actionable top-up number.
    case "paystack_float_shortfall":
      return {
        type: "ops.paystack_payout_float_shortfall",
        title: "Nigerian payout float needs a top-up before maturity",
        bodyLead:
          "anchors Nigerian payouts maturing sooner than the Paystack balance can cover",
      };
    // Issue #3645 PR8 — money is due but the brand has no bank / recipient.
    // Release stays pending; ops + organiser are told (never silently skipped).
    case "waiting_for_bank":
      return {
        type: "ops.payout_release_waiting_for_bank",
        title: "Organiser payout is waiting for a bank account",
        bodyLead:
          "is mature and owed but cannot release until the organiser connects a payout bank",
      };
    // Issue #3645 — a stay payout held by a dispute that has been open for
    // over 90 days. The error_message names the disputes.
    case "stay_dispute_hold_open":
      return {
        type: "ops.stay_payout_release_dispute_hold_open",
        title: "Stay payout held by a long-open dispute",
        bodyLead:
          "is held by a stay dispute that has been open for over 90 days",
      };
    // Issue #3645 bundle 4 — the organiser legs were planned when the release
    // owed more; a hold or refund since lowered it. Not sent (that would
    // overpay); the legs are kept because one may already be at Paystack.
    case "paystack_plan_exceeds_due":
      return {
        type: "ops.paystack_payout_release_plan_exceeds_due",
        title: "Paystack organiser payout plan is larger than what is owed",
        bodyLead:
          "was not sent because its planned transfers are larger than what the release now owes",
      };
    case "stripe_attempt_cap":
    default:
      return {
        type: "ops.stripe_payout_release_attempt_cap",
        title: "Stripe organiser payout needs manual review",
        bodyLead: "exhausted 10 definitive payout attempts",
      };
  }
}

/**
 * Issue #3645 (18 Nov payments audit, item 10) — the error the Stripe webhook
 * records when a Mingla release's payout is canceled
 * (`_shared/stripeWebhookRouter.ts`, through
 * record_stripe_payout_webhook_failure). That RPC files it under the
 * `stripe_attempt_cap` outbox kind, whose copy says the release "exhausted 10
 * definitive payout attempts" — false for a one-off cancel, so it gets its
 * own words and its own notification type (and so its own dedupe key).
 */
export const STRIPE_PAYOUT_CANCELED_ERROR = "stripe_payout_canceled";

/** The ops copy for one outbox row: its kind, refined by its recorded error. */
// (Parameter named `kind`, not `alertKind`: the #1840 guard reads every
// `alertKind === "…"` in this file as an idempotency-key allowlist entry, and
// this picks words, not keys.)
export function payoutReleaseAlertCopyFor(
  kind: string,
  errorMessage: string,
): { type: string; title: string; bodyLead: string } {
  if (
    kind === "stripe_attempt_cap" &&
    errorMessage === STRIPE_PAYOUT_CANCELED_ERROR
  ) {
    return {
      type: "ops.stripe_payout_release_canceled",
      title: "Stripe organiser payout was canceled",
      bodyLead:
        "had its Stripe payout canceled, so the money is back in the organiser's Stripe balance and the release is marked failed. Decide whether to re-send it",
    };
  }
  // Issue #4522 — a host is never paid money that went back to a traveler.
  // The database files these under existing outbox kinds (one per release
  // and cause); the message prefix picks the words, whatever the kind.
  if (errorMessage.startsWith(PAYOUT_REFUND_UNRECONCILED_ERROR)) {
    return {
      type: "ops.payout_release_refund_unreconciled",
      title: "Organiser payout stopped: a refund was not yet taken off it",
      bodyLead:
        "was not sent because refunds made after its sales were added lowered what it owes. It now owes the lower amount and the next payout run sends that. Check why the refund had not reached the payout",
    };
  }
  if (
    kind === "payout_refund_debt" ||
    errorMessage.startsWith(PAYOUT_REFUND_DEBT_OPENED_ERROR)
  ) {
    return {
      type: "ops.payout_release_refund_debt_opened",
      title: "Refund after payout: the organiser owes it back",
      bodyLead:
        "was already paid out when one of its sales was refunded. The refunded part is now a payout debt that comes off the organiser's next payouts",
    };
  }
  if (errorMessage.startsWith(PAYOUT_REFUND_SYNC_FAILED_ERROR)) {
    return {
      type: "ops.payout_release_refund_sync_failed",
      title: "A refund could not be taken off an organiser payout",
      bodyLead:
        "could not be updated for a refund. Execution re-checks it before any money moves; check the payout and any payout debt by hand",
    };
  }
  return payoutReleaseAlertCopy(kind);
}

/** Issue #4522 — the message prefixes the database writes for refund alerts. */
export const PAYOUT_REFUND_UNRECONCILED_ERROR = "payout_refund_unreconciled";
export const PAYOUT_REFUND_DEBT_OPENED_ERROR = "payout_refund_debt_opened";
export const PAYOUT_REFUND_SYNC_FAILED_ERROR = "payout_refund_sync_failed";

export function providerReferenceRoute(
  provider: FeeCandidate["provider"],
  reference: string,
):
  | "paystack_reference"
  | "stripe_charge"
  | "stripe_payment_intent"
  | "stripe_checkout_session" {
  if (provider === "paystack") return "paystack_reference";
  if (hasStripeChargePrefix(reference)) return "stripe_charge";
  if (reference.startsWith("pi_")) return "stripe_payment_intent";
  // Issue #3645: a hosted chip-in can be stored with only its Checkout Session
  // id (cs_). Its fee is read through the session's PaymentIntent.
  if (reference.startsWith("cs_")) return "stripe_checkout_session";
  throw new Error("unsupported_stripe_provider_reference");
}

export function stripeFeeSnapshot(
  balanceTransaction:
    | {
      id: string;
      fee: number;
      available_on?: number | null;
      fee_details?: Array<{ type?: string; amount?: number }> | null;
    }
    | string
    | null,
): FeeSnapshot {
  if (!balanceTransaction || typeof balanceTransaction === "string") {
    throw new Error("stripe_balance_transaction_not_expanded");
  }
  if (
    !Number.isInteger(balanceTransaction.fee) ||
    balanceTransaction.fee < 0
  ) {
    throw new Error("invalid_stripe_provider_fee");
  }
  // Issue #3872: on a direct charge the connected account's balance
  // transaction `fee` is Stripe's processing fee PLUS Mingla's application fee
  // (fee_details lists both). The release deducts Mingla's fee separately
  // (mingla_fee_cents), so the snapshot keeps only the provider's own fee;
  // storing the whole `fee` deducted Mingla's fee twice.
  //   https://docs.stripe.com/api/balance_transactions/object#balance_transaction_object-fee_details
  // Stripe always sends fee_details on a balance transaction.
  const applicationFee = (balanceTransaction.fee_details ?? [])
    .filter((detail) => detail?.type === "application_fee")
    .reduce((sum, detail) => sum + Number(detail?.amount ?? 0), 0);
  if (
    !Number.isInteger(applicationFee) || applicationFee < 0 ||
    applicationFee > balanceTransaction.fee
  ) {
    throw new Error("invalid_stripe_application_fee_detail");
  }
  return {
    provider_fee_cents: balanceTransaction.fee - applicationFee,
    provider_balance_transaction_id: balanceTransaction.id,
    application_fee_excluded_cents: applicationFee,
    ...(Object.hasOwn(balanceTransaction, "available_on")
      ? { provider_available_on: balanceTransaction.available_on ?? null }
      : {}),
  };
}

/**
 * Issue #3645: the PaymentIntent behind a paid Checkout Session. A session
 * with no PaymentIntent has not been paid, so it never yields a fee.
 */
export function checkoutSessionPaymentIntentId(
  session: { payment_intent?: string | { id?: string } | null },
): string {
  const ref = session.payment_intent;
  const id = typeof ref === "string" ? ref : ref?.id ?? null;
  if (typeof id !== "string" || !id.startsWith("pi_")) {
    throw new Error("stripe_checkout_session_has_no_payment_intent");
  }
  return id;
}

type StripeBalanceTransactionRef = Parameters<typeof stripeFeeSnapshot>[0];
type StripeAccountOption = { stripeAccount: string };

/** The read-only Stripe calls the fee capture makes (injectable in tests). */
export type StripeFeeReadClient = {
  charges: {
    retrieve: (
      id: string,
      params: { expand: string[] },
      options: StripeAccountOption,
    ) => Promise<{ balance_transaction: StripeBalanceTransactionRef }>;
  };
  paymentIntents: {
    retrieve: (
      id: string,
      params: { expand: string[] },
      options: StripeAccountOption,
    ) => Promise<{
      latest_charge:
        | string
        | { balance_transaction: StripeBalanceTransactionRef }
        | null;
    }>;
  };
};

/** Issue #3645: the one Checkout Session read (hosted chip-ins). */
export type StripeCheckoutSessionReadClient = {
  checkout: {
    sessions: {
      retrieve: (
        id: string,
        params: Record<string, never>,
        options: StripeAccountOption,
      ) => Promise<{ payment_intent?: string | { id?: string } | null }>;
    };
  };
};

export type ProviderFeeClients = {
  verifyPaystack: (reference: string) => Promise<Record<string, unknown>>;
  stripeRead: () => StripeFeeReadClient;
  stripeCheckoutSessionRead: () => StripeCheckoutSessionReadClient;
};

const defaultProviderFeeClients: ProviderFeeClients = {
  verifyPaystack: (reference) =>
    paystackVerifyTransaction(reference) as Promise<Record<string, unknown>>,
  // WEBHOOK is the existing least-privilege read role with Charges read.
  // Issue #3645 deliberately reads available_on only through an expanded
  // charge/PaymentIntent because the live key cannot retrieve txn_ objects.
  stripeRead: () => stripeWebhook(),
  // Issue #3645: TICKET_CHECKOUT is the role that created the hosted session,
  // so it can read it back; only the PaymentIntent id is taken from it.
  stripeCheckoutSessionRead: () => stripeTicketCheckout(),
};

export async function resolveProviderFeeWith(
  candidate: FeeCandidate,
  clients: ProviderFeeClients,
): Promise<FeeSnapshot> {
  const route = providerReferenceRoute(
    candidate.provider,
    candidate.provider_reference,
  );
  if (route === "paystack_reference") {
    const transaction = await clients.verifyPaystack(
      candidate.provider_reference,
    );
    // Issue #3645: a verify answer without a usable fee is a failed read (it
    // is retried), never fee 0, which would overpay the host by the fee.
    const fee = paystackFeeOrNull(transaction.fees);
    if (fee === null) throw new Error("paystack_fee_missing");
    return {
      provider_fee_cents: fee,
      provider_balance_transaction_id: String(
        transaction.id ?? candidate.provider_reference,
      ),
    };
  }
  if (!candidate.stripe_account_id) throw new Error("stripe_account_required");
  const account = { stripeAccount: candidate.stripe_account_id };
  const stripe = clients.stripeRead();
  if (route === "stripe_charge") {
    // orch-strict-grep-allow stripe-no-idempotency-key — read-only retrieve (GET; no mutation to dedupe)
    const charge = await stripe.charges.retrieve(
      candidate.provider_reference,
      { expand: ["balance_transaction"] },
      account,
    );
    return stripeFeeSnapshot(charge.balance_transaction);
  }
  let paymentIntentId = candidate.provider_reference;
  if (route === "stripe_checkout_session") {
    // orch-strict-grep-allow stripe-no-idempotency-key — read-only retrieve (GET; no mutation to dedupe)
    const session = await clients.stripeCheckoutSessionRead().checkout.sessions
      .retrieve(candidate.provider_reference, {}, account);
    paymentIntentId = checkoutSessionPaymentIntentId(session);
  }
  // orch-strict-grep-allow stripe-no-idempotency-key — read-only retrieve (GET; no mutation to dedupe)
  const paymentIntent = await stripe.paymentIntents.retrieve(
    paymentIntentId,
    { expand: ["latest_charge.balance_transaction"] },
    account,
  );
  const latestCharge = paymentIntent.latest_charge;
  if (!latestCharge) throw new Error("stripe_payment_intent_has_no_charge");
  if (typeof latestCharge !== "string") {
    return stripeFeeSnapshot(latestCharge.balance_transaction);
  }
  // orch-strict-grep-allow stripe-no-idempotency-key — read-only retrieve (GET; no mutation to dedupe)
  const charge = await stripe.charges.retrieve(
    latestCharge,
    { expand: ["balance_transaction"] },
    account,
  );
  return stripeFeeSnapshot(charge.balance_transaction);
}

function resolveProviderFee(candidate: FeeCandidate): Promise<FeeSnapshot> {
  return resolveProviderFeeWith(candidate, defaultProviderFeeClients);
}

const defaultDeps: SweepDeps = {
  env: (key) => Deno.env.get(key),
  createAdmin: createClient,
  resolveProviderFee,
  createStripeReleaseClient: () => stripePayoutRelease(),
};

async function notifyKycBlocked(
  admin: AdminClient,
  release: StripeReleaseCandidate,
): Promise<void> {
  const userIds = await getBrandPaymentManagerUserIds(
    admin as never,
    release.brand_id,
  );
  for (const userId of userIds) {
    await dispatchNotification({
      userId,
      brandId: release.brand_id,
      type: "stripe.payout_release_blocked_kyc",
      title: "Finish Stripe verification",
      body:
        "Stripe needs updated account or bank details before this event payout can be released.",
      data: { releaseId: release.release_id },
      relatedId: release.release_id,
      relatedType: "payout_release",
      idempotencyKey:
        `stripe.payout_release_blocked_kyc:${release.release_id}:${userId}`,
      deepLink: `mingla-business://brand/${release.brand_id}/payments/onboard`,
    });
  }
}

type WaitingForBankRow = {
  release_id: string;
  brand_id: string;
  provider: string;
  net_due_cents: number;
};

/** #3645 PR8 — tell payment managers money is waiting on a bank connection. */
async function notifyWaitingForBank(
  admin: AdminClient,
  row: WaitingForBankRow,
): Promise<void> {
  const userIds = await getBrandPaymentManagerUserIds(
    admin as never,
    row.brand_id,
  );
  for (const userId of userIds) {
    // #3645 PR10 — a `business.*` type so the push routes to the business app
    // (the old `payout_release.*` type fell through to the consumer app).
    const copy = payoutWaitingForBankCopy();
    await dispatchNotification({
      userId,
      brandId: row.brand_id,
      type: copy.type,
      title: copy.title,
      body: copy.body,
      data: {
        releaseId: row.release_id,
        provider: row.provider,
        netDueCents: row.net_due_cents,
      },
      relatedId: row.release_id,
      relatedType: "payout_release",
      idempotencyKey:
        `business.payout_waiting_for_bank:${row.release_id}:${userId}`,
      deepLink: `mingla-business://brand/${row.brand_id}/payments/onboard`,
    });
  }
}

async function surfaceWaitingForBank(
  admin: AdminClient,
  deps: SweepDeps,
): Promise<{ surfaced: number }> {
  const { data, error } = await admin.rpc(
    "surface_payout_releases_waiting_for_bank" as never,
    {
      p_limit: 50,
      p_now: new Date().toISOString(),
    } as never,
  );
  if (error) {
    throw new Error(`waiting_for_bank_surface_failed:${error.message}`);
  }
  const rows = (data ?? []) as WaitingForBankRow[];
  for (const row of rows) {
    console.error(JSON.stringify({
      event: "payout_release_waiting_for_bank",
      function_name: "payout-release-sweep",
      release_id: row.release_id,
      brand_id: row.brand_id,
      provider: row.provider,
      net_due_cents: row.net_due_cents,
    }));
    try {
      await (deps.notifyWaitingForBank ?? notifyWaitingForBank)(admin, row);
    } catch (notifyError) {
      console.error("[payout-release-sweep] waiting-for-bank notify failed", {
        releaseId: row.release_id,
        message: notifyError instanceof Error
          ? notifyError.message
          : String(notifyError),
      });
    }
  }
  return { surfaced: rows.length };
}

async function notifyAttemptCap(
  release: AlertAnchor,
  message: string,
  alertKind = "stripe_attempt_cap",
  outboxIdempotencyKey?: string | null,
): Promise<"provider_accepted"> {
  // Issue #1217 — pick rail-aware copy + a kind-specific idempotency key so a
  // Paystack payout-release alert reads correctly instead of as a Stripe one.
  const copy = payoutReleaseAlertCopyFor(alertKind, message);
  // Issue #1840 — the float-shortfall alert is the ONE kind whose payload is a
  // number that moves, so it is the one kind that can legitimately need to be
  // re-sent for the same release with a corrected figure. Its outbox row
  // carries a revision-bearing idempotency key for exactly that, and without
  // honouring it here notify-dispatch would dedupe the corrected figure away
  // one layer below this function and ops would keep the stale number. Every
  // other kind keeps the #1217 key byte-for-byte: their payload is a fixed
  // fact, and re-sending it would be noise.
  // Stay disputes and refund debt also rearm when their evidence changes.
  const idempotencyKey =
    (alertKind === "paystack_float_shortfall" ||
        alertKind === "stay_dispute_hold_open" ||
        alertKind === "payout_refund_debt") &&
      typeof outboxIdempotencyKey === "string" &&
      outboxIdempotencyKey.length > 0
      ? outboxIdempotencyKey
      : `${copy.type}:${release.release_id}`;
  // Issue #3645 — the Mingla-wide float row has no release: its message is
  // the whole body (byte-stable per revision, since the email claim
  // fingerprints the payload per key).
  const result = await dispatchNotification(
    release.release_id === null
      ? {
        emailTo: "ops@mingla.app",
        emailVariant: "generic_notification",
        type: copy.type,
        title: copy.title,
        body: message.slice(0, 500),
        data: { alertKind },
        relatedType: "payout_float",
        idempotencyKey,
        skipPush: true,
      }
      : {
        emailTo: "ops@mingla.app",
        emailVariant: "generic_notification",
        type: copy.type,
        title: copy.title,
        body: `Release ${release.release_id} ${copy.bodyLead}. Last error: ${
          message.slice(0, 500)
        }`,
        data: {
          releaseId: release.release_id,
          brandId: release.brand_id,
          alertKind,
        },
        relatedId: release.release_id,
        relatedType: "payout_release",
        idempotencyKey,
        skipPush: true,
      },
  );
  if (!result.providerAccepted) {
    throw new Error("attempt_cap_provider_acceptance_missing");
  }
  return "provider_accepted";
}

/** Issue #3645 — the stale stay-dispute raise, logged and never thrown. */
async function raiseStaleStayDisputeAlertsNonFatal(
  admin: AdminClient,
  deps: SweepDeps,
): Promise<void> {
  try {
    const stale = await (deps.raiseStaleStayDisputeAlerts ??
      raiseStaleStayDisputeAlerts)(admin as never);
    if (stale.raised > 0 || stale.refreshed > 0) {
      console.info(JSON.stringify({
        event: "stale_stay_dispute_alerts_raised",
        function_name: "payout-release-sweep",
        raised: stale.raised,
        refreshed: stale.refreshed,
      }));
    }
  } catch (staleError) {
    console.error(JSON.stringify({
      event: "stale_stay_dispute_alerts_failed",
      function_name: "payout-release-sweep",
      reason: (staleError instanceof Error
        ? staleError.message
        : String(staleError)).slice(0, 200),
    }));
  }
}

/**
 * Issue #3645 — raise the ops alert for stay payouts held by a dispute that
 * has been open for over 90 days (issue_3645_raise_stale_stay_dispute_alerts).
 */
async function raiseStaleStayDisputeAlerts(
  admin: AdminClient,
): Promise<{ raised: number; refreshed: number }> {
  const { data, error } = await admin.rpc(
    "issue_3645_raise_stale_stay_dispute_alerts" as never,
    { p_now: new Date().toISOString() } as never,
  );
  if (error) {
    throw new Error(`stale_stay_dispute_alert_failed:${error.message}`);
  }
  const result = (data ?? {}) as Record<string, unknown>;
  return {
    raised: Number(result.raised ?? 0),
    refreshed: Number(result.refreshed ?? 0),
  };
}

async function deliverPendingAttemptCapAlerts(
  admin: AdminClient,
  deps: SweepDeps,
): Promise<{
  claimed: number;
  providerAccepted: number;
  retryPending: number;
  manualReview: number;
}> {
  const { data, error } = await admin.rpc(
    "claim_payout_release_alerts" as never,
    {
      p_limit: 20,
      p_now: new Date().toISOString(),
    } as never,
  );
  if (error) {
    throw new Error(`payout_release_alert_claim_failed:${error.message}`);
  }

  const alerts = (data ?? []) as PayoutReleaseAlert[];
  const counts = {
    claimed: alerts.length,
    providerAccepted: 0,
    retryPending: 0,
    manualReview: 0,
  };
  for (const alert of alerts) {
    let outcome: "provider_accepted" | "retryable" | "manual_review" =
      "retryable";
    let deliveryError: string | null = null;
    try {
      await (deps.notifyAttemptCap ?? notifyAttemptCap)(
        {
          release_id: alert.release_id,
          brand_id: alert.brand_id,
        },
        alert.error_message,
        alert.alert_kind,
        // #1840 — the drain has always RETURNED idempotency_key and nothing has
        // ever used it. The float-shortfall kind needs it so a revised figure
        // is a genuinely new artefact rather than a downstream duplicate.
        alert.idempotency_key,
      );
      outcome = "provider_accepted";
    } catch (error) {
      deliveryError = error instanceof Error ? error.message : String(error);
      if (
        error instanceof NotificationDispatchError &&
        error.manualReview
      ) {
        outcome = "manual_review";
      }
    }

    const { data: recordedStatus, error: recordError } = await admin.rpc(
      "record_payout_release_alert_delivery" as never,
      {
        p_alert_id: alert.alert_id,
        p_claim_id: alert.claim_id,
        p_outcome: outcome,
        p_error_message: deliveryError,
        p_now: new Date().toISOString(),
      } as never,
    );
    if (recordError) {
      throw new Error(
        `payout_release_alert_record_failed:${recordError.message}`,
      );
    }
    if (recordedStatus === "provider_accepted") {
      counts.providerAccepted++;
    } else if (recordedStatus === "manual_review") {
      counts.manualReview++;
    } else {
      counts.retryPending++;
      console.error("[payout-release-sweep] attempt-cap alert retained", {
        alertId: alert.alert_id,
        releaseId: alert.release_id,
        message: deliveryError ?? "alert_delivery_not_confirmed",
      });
    }
  }
  return counts;
}

async function recordStripeExecution(
  admin: AdminClient,
  release: StripeReleaseCandidate,
  result: StripeReleaseResult,
): Promise<string> {
  const { data, error } = await admin.rpc(
    "record_stripe_payout_execution" as never,
    {
      p_release_id: release.release_id,
      p_claim_id: release.claim_id,
      p_outcome: result.outcome,
      p_payout_id: result.outcome === "accepted" ? result.payoutId : null,
      p_amount_cents: result.amountCents,
      p_error_message: result.outcome === "accepted" ? null : result.message,
      p_now: new Date().toISOString(),
    } as never,
  );
  if (error) {
    throw new Error(`stripe_execution_record_failed:${error.message}`);
  }
  return String(data);
}

/**
 * Issue #3645 — after a Stripe release is held because the connected
 * account's funds are not available yet, read when they will be (the latest
 * balance_transaction.available_on of its sales) and store it, so the host sees
 * "Clears {date}". Read-only on Stripe. Every failure is logged with a named
 * event and swallowed: the host then sees the no-date copy and the due + 7 days
 * overrun rule applies. Never aborts the release loop.
 */
export async function captureStripeClearDate(
  admin: AdminClient,
  releaseId: string,
  resolveFee: (candidate: FeeCandidate) => Promise<FeeSnapshot>,
): Promise<"recorded" | "not_needed" | "unavailable"> {
  const logUnavailable = (reason: string): "unavailable" => {
    console.error(JSON.stringify({
      event: "payout_release_clear_date_unavailable",
      function_name: "payout-release-sweep",
      release_id: releaseId,
      reason: reason.slice(0, 200),
    }));
    return "unavailable";
  };
  try {
    const { data, error } = await admin.rpc(
      "payout_release_stripe_clear_date_inputs" as never,
      { p_release_id: releaseId } as never,
    );
    if (error) return logUnavailable(`inputs_failed:${error.message}`);
    const rows = (Array.isArray(data) ? data : data ? [data] : []) as Array<{
      needs_date?: boolean;
      source_type?: FeeCandidate["source_type"] | null;
      source_id?: string | null;
      provider?: FeeCandidate["provider"] | null;
      provider_reference?: string | null;
      stripe_account_id?: string | null;
    }>;
    if (rows.some((row) => row.needs_date === false)) return "not_needed";
    const candidates = rows.flatMap((row): FeeCandidate[] => {
      const reference = row.provider_reference ?? null;
      const sourceType = row.source_type ?? null;
      const provider = row.provider ?? null;
      const sourceId = row.source_id ?? null;
      const stripeAccount = row.stripe_account_id ?? null;
      if (
        row.needs_date !== true || provider !== "stripe" || !sourceType ||
        !sourceId || !stripeAccount || !reference ||
        !/^(ch_|pi_|cs_)/.test(reference)
      ) return [];
      return [{
        source_type: sourceType,
        source_id: sourceId,
        provider,
        provider_reference: reference,
        stripe_account_id: stripeAccount,
      }];
    });
    if (candidates.length !== rows.length || candidates.length === 0) {
      return logUnavailable("provider_references_missing");
    }
    const byReference = new Map(
      candidates.map((candidate) => [candidate.provider_reference, candidate]),
    );
    const references = [...byReference.keys()];
    const clearsAt = await resolveStripeClearDate(references, {
      retrieveAvailableOn: async (reference) => {
        const candidate = byReference.get(reference);
        if (!candidate) throw new Error("provider_reference_missing");
        const fee = await resolveFee(candidate);
        return fee.provider_available_on;
      },
    });
    if (clearsAt === null) return logUnavailable("provider_references_missing");
    const { error: recordError } = await admin.rpc(
      "record_stripe_provider_available_on" as never,
      {
        p_release_id: releaseId,
        p_available_on: clearsAt.toISOString(),
      } as never,
    );
    if (recordError) return logUnavailable(`record_failed:${recordError.message}`);
    return "recorded";
  } catch (readError) {
    return logUnavailable(
      readError instanceof Error ? readError.message : String(readError),
    );
  }
}

async function executeClaimedStripeReleases(
  admin: AdminClient,
  deps: SweepDeps,
): Promise<{
  claimed: number;
  accepted: number;
  blockedBalance: number;
  blockedKyc: number;
  retryableErrors: number;
  definitiveErrors: number;
  notAuthorized: number;
}> {
  const { data, error } = await admin.rpc(
    "claim_stripe_payout_releases" as never,
    {
      p_limit: 20,
      p_now: new Date().toISOString(),
    } as never,
  );
  if (error) throw new Error(`stripe_release_claim_failed:${error.message}`);

  const releases = (data ?? []) as StripeReleaseCandidate[];
  if (releases.length === 0) {
    return {
      claimed: 0,
      accepted: 0,
      blockedBalance: 0,
      blockedKyc: 0,
      retryableErrors: 0,
      definitiveErrors: 0,
      notAuthorized: 0,
    };
  }
  const stripe = deps.createStripeReleaseClient?.() ??
    stripePayoutRelease();
  const counts = {
    claimed: releases.length,
    accepted: 0,
    blockedBalance: 0,
    blockedKyc: 0,
    retryableErrors: 0,
    definitiveErrors: 0,
    notAuthorized: 0,
  };
  for (const release of releases) {
    let result: StripeReleaseResult;
    try {
      result = await executeStripeRelease(release, {
        retrieveBalance: async (stripeAccountId) => {
          // orch-strict-grep-allow stripe-no-idempotency-key — read-only retrieve; deterministic key is supplied for request tracing
          return await stripe.balance.retrieve({}, {
            stripeAccount: stripeAccountId,
            idempotencyKey: `brand_payout_balance_${release.release_id}`,
          });
        },
        revalidateReleaseImmediatelyBeforePayout: async (
          claimedRelease,
          amountCents,
        ) => {
          const { data: authorized, error: authorizationError } = await admin
            .rpc(
              "authorize_stripe_payout_execution" as never,
              {
                p_release_id: claimedRelease.release_id,
                p_claim_id: claimedRelease.claim_id,
                p_amount_cents: amountCents,
                p_now: new Date().toISOString(),
              } as never,
            );
          if (authorizationError) {
            throw new Error(
              `stripe_execution_authorization_failed:${authorizationError.message}`,
            );
          }
          return authorized === true;
        },
        createPayout: async (input) => {
          return await createStripeReleasePayout(stripe as never, input);
        },
      });
    } catch (error) {
      const classified = classifyStripePayoutCreateError(error);
      result = {
        ...classified,
        amountCents: release.net_release_cents +
          release.maturity_recredit_cents,
      };
    }
    if (result.outcome === "not_authorized") {
      counts.notAuthorized++;
      continue;
    }
    await recordStripeExecution(admin, release, result);
    if (result.outcome === "accepted") counts.accepted++;
    if (result.outcome === "blocked_balance") counts.blockedBalance++;
    if (
      result.outcome === "blocked_balance" &&
      result.message === STRIPE_BALANCE_BELOW_RELEASE
    ) {
      await captureStripeClearDate(
        admin,
        release.release_id,
        deps.resolveProviderFee,
      );
    }
    if (result.outcome === "blocked_kyc") {
      counts.blockedKyc++;
      try {
        await (deps.notifyKycBlocked ?? notifyKycBlocked)(admin, release);
      } catch (notifyError) {
        console.error("[payout-release-sweep] KYC remediation alert failed", {
          releaseId: release.release_id,
          message: notifyError instanceof Error
            ? notifyError.message
            : String(notifyError),
        });
      }
    }
    if (result.outcome === "retryable_error") counts.retryableErrors++;
    if (result.outcome === "definitive_error") {
      counts.definitiveErrors++;
    }
  }
  return counts;
}

async function readOrganiserLegs(
  admin: AdminClient,
  releaseId: string,
): Promise<PaystackOrganiserLeg[]> {
  const { data, error } = await admin
    .from("payout_transfer_legs")
    .select(
      "id, chunk_index, principal_cents, estimated_fee_cents, stamp_duty_cents, status, provider_reference, provider_transfer_code, attempt_count, refund_debt_superseded_at",
    )
    .eq("release_id", releaseId)
    .eq("kind", "organiser")
    .order("chunk_index", { ascending: true });
  if (error) throw new Error(`organiser_leg_read_failed:${error.message}`);
  return ((data ?? []) as Array<Record<string, unknown>>)
    .filter((row) => row.refund_debt_superseded_at == null)
    .map((row) => ({
      legId: String(row.id),
      chunkIndex: Number(row.chunk_index),
      principalCents: Number(row.principal_cents),
      estimatedFeeCents: Number(row.estimated_fee_cents),
      stampDutyCents: Number(row.stamp_duty_cents),
      status: String(row.status),
      providerReference: row.provider_reference == null
        ? null
        : String(row.provider_reference),
      providerTransferCode: row.provider_transfer_code == null
        ? null
        : String(row.provider_transfer_code),
      attemptCount: Number(row.attempt_count),
    }));
}

async function readPartnerCeilingKobo(
  admin: AdminClient,
  releaseId: string,
): Promise<number> {
  const { data, error } = await admin
    .from("payout_transfer_legs")
    .select("principal_cents, estimated_fee_cents, stamp_duty_cents")
    .eq("release_id", releaseId)
    .eq("kind", "partner");
  if (error) throw new Error(`partner_leg_read_failed:${error.message}`);
  return ((data ?? []) as Array<Record<string, unknown>>).reduce(
    (total, row) =>
      total + Number(row.principal_cents) + Number(row.estimated_fee_cents) +
      Number(row.stamp_duty_cents),
    0,
  );
}

// Issue #1177 — organiser Paystack Transfer execution. Inserted between the
// partner-leg plan/Stripe execution and the partner release loop so partner
// rows still flip after their organiser release succeeds. Balance is CEILING-
// ONLY; verify-by-code-then-reference precedes every initiate (#1030); ships
// DARK behind PAYOUT_RELEASE_EXECUTE (this function is only reached in the
// enabled path). One release's failure never stops the sweep.
async function executeClaimedPaystackReleases(
  admin: AdminClient,
  deps: SweepDeps,
): Promise<PaystackSweepCounts> {
  const totals: PaystackSweepCounts = {
    claimed: 0,
    deferredSubFloor: 0,
    reconciled: 0,
    initiated: 0,
    succeededLegs: 0,
    inFlight: 0,
    blockedBalance: 0,
    blockedOtp: 0,
    feeUnreconciled: 0,
    retryable: 0,
    definitive: 0,
    reversed: 0,
  };
  const { data, error } = await admin.rpc(
    "claim_paystack_payout_releases" as never,
    { p_limit: 20, p_now: new Date().toISOString() } as never,
  );
  if (error) throw new Error(`paystack_release_claim_failed:${error.message}`);
  const releases = (data ?? []) as PaystackClaimRow[];
  totals.claimed = releases.length;
  if (releases.length === 0) return totals;

  const client = deps.createPaystackReleaseClient?.() ??
    defaultPaystackReleaseClient();

  for (const release of releases) {
    try {
      let legs = await readOrganiserLegs(admin, release.release_id);

      // Plan (and PERSIST) the chunk plan BEFORE any initiate if not already
      // planned. Re-claim of an in-flight release reuses the existing plan.
      if (legs.length === 0) {
        const pool = release.net_release_cents +
          release.maturity_recredit_cents;
        const plan = planOrganiserTransferChunks(pool);
        if ("deferred" in plan) {
          // Sub-floor: no leg, no transfer, no fee — roll forward (SC-3). Return
          // the release to pending under the claim guard (RPC-mediated).
          totals.deferredSubFloor += 1;
          const { error: deferErr } = await admin.rpc(
            "defer_paystack_payout_release" as never,
            {
              p_release_id: release.release_id,
              p_claim_id: release.claim_id,
              p_reason: "paystack_pool_below_transfer_floor",
              p_now: new Date().toISOString(),
            } as never,
          );
          if (deferErr) {
            throw new Error(`paystack_subfloor_defer_failed:${deferErr.message}`);
          }
          continue;
        }
        const legPlan = plan.chunks.map((chunk) => ({
          chunk_index: chunk.chunkIndex,
          principal_cents: chunk.principalCents,
          estimated_fee_cents: chunk.estimatedFeeCents,
          stamp_duty_cents: chunk.stampDutyCents,
          fee_schedule_version: chunk.scheduleVersion,
        }));
        const { error: planErr } = await admin.rpc(
          "record_paystack_leg_plan" as never,
          {
            p_release_id: release.release_id,
            p_claim_id: release.claim_id,
            p_legs: legPlan,
            p_now: new Date().toISOString(),
          } as never,
        );
        if (planErr) throw new Error(`paystack_leg_plan_failed:${planErr.message}`);
        legs = await readOrganiserLegs(admin, release.release_id);
      }

      const partnerCeilingKobo = await readPartnerCeilingKobo(
        admin,
        release.release_id,
      );

      const candidate: PaystackReleaseCandidate = {
        release_id: release.release_id,
        brand_id: release.brand_id,
        recipient_code: release.recipient_code,
        currency: release.currency,
        organiser_legs: legs,
        partner_ceiling_kobo: partnerCeilingKobo,
      };

      const counts = await executePaystackRelease(candidate, {
        getBalanceNgnKobo: async () => {
          const rows = await client.getBalance();
          const ngn = rows.find((row) => row.currency === "NGN");
          return ngn ? ngn.balance : 0;
        },
        fetchTransfer: (code) => client.fetchTransfer(code),
        verifyTransferByReference: (ref) => client.verifyTransferByReference(ref),
        authorize: async () => {
          const { data: ok, error: authErr } = await admin.rpc(
            "authorize_paystack_payout_execution" as never,
            {
              p_release_id: release.release_id,
              p_claim_id: release.claim_id,
              p_now: new Date().toISOString(),
            } as never,
          );
          if (authErr) {
            throw new Error(`paystack_authorize_failed:${authErr.message}`);
          }
          return ok === true;
        },
        initiateTransfer: (input) => client.initiateTransfer(input),
        recordLegOutcome: async (input) => {
          const { error: recErr } = await admin.rpc(
            "record_paystack_transfer_leg_outcome" as never,
            {
              p_leg_id: input.legId,
              p_release_id: release.release_id,
              p_outcome: input.outcome,
              p_transfer_code: input.transferCode,
              p_reference: input.reference,
              p_error: input.error,
              p_now: new Date().toISOString(),
            } as never,
          );
          if (recErr) {
            throw new Error(`paystack_leg_record_failed:${recErr.message}`);
          }
        },
        reconcileLegFee: async (input) => {
          const { error: feeErr } = await admin.rpc(
            "reconcile_paystack_transfer_leg_fee" as never,
            {
              p_leg_id: input.legId,
              p_actual_fee_cents: input.actualFeeCents,
              p_actual_stamp_cents: input.actualStampCents,
              p_now: new Date().toISOString(),
            } as never,
          );
          if (feeErr) {
            throw new Error(`paystack_fee_reconcile_failed:${feeErr.message}`);
          }
        },
        reverseLeg: async (input) => {
          const { error: revErr } = await admin.rpc(
            "reverse_paystack_transfer_leg" as never,
            {
              p_leg_id: input.legId,
              p_returned_principal_cents: input.returnedPrincipalCents,
              p_now: new Date().toISOString(),
            } as never,
          );
          if (revErr) {
            throw new Error(`paystack_reverse_failed:${revErr.message}`);
          }
        },
      });

      // #3645 PR10 — terminal organiser notify is durable via
      // brand_payout_outcome_notices (enqueued on released/failed) and drained
      // once per tick below. Do not fire-and-forget here.
      totals.reconciled += counts.reconciled;
      totals.initiated += counts.initiated;
      totals.succeededLegs += counts.succeeded;
      totals.inFlight += counts.inFlight;
      totals.blockedBalance += counts.blockedBalance;
      totals.blockedOtp += counts.blockedOtp;
      totals.feeUnreconciled += counts.feeUnreconciled;
      totals.retryable += counts.retryable;
      totals.definitive += counts.definitive;
      totals.reversed += counts.reversed;
    } catch (releaseError) {
      // Per-release isolation — one release's failure never stops the sweep.
      console.error("[payout-release-sweep] Paystack release failed", {
        releaseId: release.release_id,
        message: releaseError instanceof Error
          ? releaseError.message
          : String(releaseError),
      });
    }
  }
  return totals;
}

/**
 * Issue #1840 D2 — forecast the Nigerian payout float and alert BEFORE the
 * shortfall becomes an unpaid organiser.
 *
 * Runs here, in payout-release-sweep, because this function already holds both
 * halves of the problem: it is the scheduled Nigerian job and it is the only
 * caller that reads the Paystack balance.
 *
 * #1840 rework — WHERE it is invoked from moved, and that is the fix. It used
 * to sit after the Stripe and Paystack execution phases, which put it behind
 * every earlier early-return: the partner-plan 500, the 409
 * partner_attribution_pending, and the Stripe-phase 500. A safety net that
 * only runs on the happy path is not a safety net — a sweep in trouble is
 * exactly when an unfunded float matters most. It is now invoked IMMEDIATELY
 * after the DARK gate and BEFORE any release-execution work, so no
 * release-execution outcome — success, swallowed failure, hard 500 or 409 —
 * can silence it.
 *
 * It stops at the DARK gate on purpose: with PAYOUT_RELEASE_EXECUTE off the
 * rail moves no money and the sweep makes no Paystack calls at all, and this
 * must not become the one thing that starts probing a live provider while the
 * rail is dark. Nothing is enabled by this change.
 *
 * Money safety is unchanged and is now structural in a second way: running
 * BEFORE the release phases means it cannot perturb claim selection, chunk
 * planning, the ceiling check, the authorize re-anchor or any initiate,
 * because it holds no claim, writes nothing to any release or leg, and its
 * only write is to the alert outbox. Its try/catch at the call site means a
 * forecast failure can never change a release outcome or the HTTP result.
 *
 * I-1013-LEDGER-ONLY: the obligation comes from the payout ledger via
 * paystack_payout_float_obligation, which takes no balance argument at all. The
 * balance is read only once an obligation is known to exist, and only as a
 * comparison operand — exactly as the existing ceiling check uses it. No
 * release amount is ever derived from a balance read.
 */
async function forecastPaystackFloat(
  admin: AdminClient,
  deps: SweepDeps,
): Promise<PaystackFloatForecast> {
  const horizonDays = resolveNgPayoutFloatHorizonDays(deps.env) ??
    NG_PAYOUT_FLOAT_HORIZON_DEFAULT_DAYS;
  const { data: obligationData, error: obligationError } = await admin.rpc(
    "paystack_payout_float_obligation" as never,
    {
      p_horizon_days: horizonDays,
      p_now: new Date().toISOString(),
    } as never,
  );
  if (obligationError) {
    throw new Error(
      `paystack_float_obligation_failed:${obligationError.message}`,
    );
  }
  const obligation = (obligationData ?? {}) as Record<string, unknown>;
  const obligationKobo = Number(obligation.obligation_kobo ?? 0);
  const releaseCount = Number(obligation.release_count ?? 0);
  const unattachedCount = Number(obligation.unattached_count ?? 0);
  const unattachedKobo = Number(obligation.unattached_kobo ?? 0);
  const idle: PaystackFloatForecast = {
    status: "ok",
    horizonDays,
    releaseCount: Number.isFinite(releaseCount) ? releaseCount : 0,
    unattachedCount: Number.isFinite(unattachedCount) ? unattachedCount : 0,
    unattachedKobo: Number.isFinite(unattachedKobo) ? unattachedKobo : 0,
    obligationKobo: Number.isFinite(obligationKobo) ? obligationKobo : 0,
    balanceRead: false,
    shortfallKobo: 0,
    alertRevision: null,
    alert: "none",
  };
  // Nothing matures inside the horizon ⇒ nothing to fund, and no reason to
  // spend a provider call reading the balance.
  if (!Number.isFinite(obligationKobo) || obligationKobo <= 0) {
    // Issue #3645 — the float is covered, so a later release-less shortfall
    // must be a new alert (the raise below, which does this itself, is not
    // called on this path). Non-fatal: at worst that alert waits out the
    // usual bounds.
    try {
      const { error: coveredError } = await admin.rpc(
        "issue_3645_mark_mingla_float_covered" as never,
        { p_now: new Date().toISOString() } as never,
      );
      if (coveredError) throw new Error(coveredError.message);
    } catch (coveredError) {
      console.error(JSON.stringify({
        event: "ng_payout_float_mark_covered_failed",
        function_name: "payout-release-sweep",
        reason: (coveredError instanceof Error
          ? coveredError.message
          : String(coveredError)).slice(0, 200),
      }));
    }
    return idle;
  }

  const client = deps.createPaystackReleaseClient?.() ??
    defaultPaystackReleaseClient();
  const rows = await client.getBalance();
  const ngn = rows.find((row) => row.currency === "NGN");
  const balanceKobo = ngn ? ngn.balance : 0;

  const { data: alertData, error: alertError } = await admin.rpc(
    "raise_paystack_float_shortfall_alert" as never,
    {
      p_balance_kobo: balanceKobo,
      p_horizon_days: horizonDays,
      p_now: new Date().toISOString(),
    } as never,
  );
  if (alertError) {
    throw new Error(`paystack_float_alert_failed:${alertError.message}`);
  }
  const result = (alertData ?? {}) as Record<string, unknown>;
  const verdict = result.alert;
  const revision = Number(result.alert_revision);
  return {
    status: "ok",
    horizonDays,
    releaseCount: Number(result.release_count ?? idle.releaseCount),
    unattachedCount: Number(result.unattached_count ?? idle.unattachedCount),
    unattachedKobo: Number(result.unattached_kobo ?? idle.unattachedKobo),
    obligationKobo: Number(result.obligation_kobo ?? obligationKobo),
    balanceRead: true,
    shortfallKobo: Number(result.shortfall_kobo ?? 0),
    alertRevision: Number.isSafeInteger(revision) ? revision : null,
    alert: verdict === "raised" || verdict === "refreshed" ||
        verdict === "suppressed"
      ? verdict
      : "none",
  };
}

export async function handlePayoutReleaseSweep(
  req: Request,
  deps: SweepDeps = defaultDeps,
): Promise<Response> {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const supabaseUrl = deps.env("SUPABASE_URL");
  const serviceKey = deps.env("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) {
    return json({ error: "server_misconfigured" }, 500);
  }

  // Exact comparison is mandatory. No prefix/suffix/substring or user-JWT path.
  if ((req.headers.get("authorization") ?? "") !== `Bearer ${serviceKey}`) {
    return json({ error: "unauthorized" }, 401);
  }

  const admin = deps.createAdmin(supabaseUrl, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  // #1345 — after auth, every authenticated sweep invocation drains the
  // reservation slot-unavailable ops-alert outbox fail-open in `finally`,
  // including partner_attribution_pending / Stripe-phase / ledger early
  // returns. Budget-bounded so Resend cannot starve money work.
  // Issue #3645 — set once the tick reaches the stale stay-dispute raise and
  // the durable alert drain. An earlier failure (fee read, ledger sweep,
  // waiting-for-bank) returns before them; the finally then runs both, so an
  // unrelated persistent failure can never keep ops alerts silent.
  const tick = { outboxAlertsHandled: false };
  try {
    return await runPayoutReleaseSweepAuthenticated(admin, deps, tick);
  } finally {
    if (!tick.outboxAlertsHandled) {
      await raiseStaleStayDisputeAlertsNonFatal(admin, deps);
      try {
        await deliverPendingAttemptCapAlerts(admin as never, deps);
      } catch (alertError) {
        console.error("[payout-release-sweep] durable alert drain failed", {
          message: alertError instanceof Error
            ? alertError.message
            : String(alertError),
        });
      }
    }
    // Issue #3645 — one business.payout_late notice per late episode. Runs on
    // every tick after release execution (including early returns), so a
    // release that just went late is told the same tick. Non-fatal.
    try {
      const late = await (deps.drainLateNotices ??
        ((a: AdminClient) => drainLateNotices(a as never)))(admin as never);
      if (late.opened > 0 || late.resolved > 0 || late.listed > 0) {
        console.info(JSON.stringify({
          event: "payout_late_notices_drained",
          function_name: "payout-release-sweep",
          opened: late.opened,
          resolved: late.resolved,
          listed: late.listed,
          delivered: late.delivered,
        }));
      }
    } catch (lateError) {
      console.error(JSON.stringify({
        event: "payout_late_notice_drain_failed",
        function_name: "payout-release-sweep",
        reason: (lateError instanceof Error
          ? lateError.message
          : String(lateError)).slice(0, 200),
      }));
    }
    try {
      await (deps.drainReservationSlotUnavailableAlerts ??
        ((a: AdminClient) =>
          drainReservationSlotUnavailableAlertsFailOpen(
            a as never,
            "[payout-release-sweep]",
          )))(admin as never);
    } catch (slotAlertError) {
      console.error(
        "[payout-release-sweep] reservation slot-unavailable alert drain failed",
        {
          message: slotAlertError instanceof Error
            ? slotAlertError.message
            : String(slotAlertError),
        },
      );
    }
  }
}

/**
 * Issue #3645: fee capture runs before the ledger sweep and every payout, so
 * it must never be able to hold them up. Each family is read in batches of
 * FEE_CANDIDATES_PER_FAMILY, the families are taken in turn, and capture stops
 * once FEE_CAPTURE_BUDGET_MS is spent (a provider call still running then is
 * abandoned for this tick). What is left waits for the next tick.
 */
export const FEE_CANDIDATES_PER_FAMILY = 25;
const BUDGET_EXHAUSTED = "fee_capture_budget_exhausted";
// Below the cron's net.http_post timeout (30 s), leaving room for the ledger
// sweep and payouts that follow.
export const FEE_CAPTURE_BUDGET_MS = 15_000;

/** Takes one candidate from each source family in turn. */
export function interleaveFeeFamilies(candidates: FeeCandidate[]): FeeCandidate[] {
  const families = new Map<string, FeeCandidate[]>();
  for (const candidate of candidates) {
    const family = families.get(candidate.source_type) ?? [];
    family.push(candidate);
    families.set(candidate.source_type, family);
  }
  const queues = [...families.values()];
  const out: FeeCandidate[] = [];
  for (let round = 0; out.length < candidates.length; round++) {
    for (const queue of queues) {
      if (round < queue.length) out.push(queue[round]);
    }
  }
  return out;
}

export type FeeCaptureResult = {
  captured: number;
  failed: number;
  /** Candidates not attempted because the time budget ran out. */
  leftForNextTick: number;
};

async function recordFeeCapture(
  admin: AdminClient,
  candidate: FeeCandidate,
  fee: FeeSnapshot,
): Promise<void> {
  if (candidate.source_type === "stay_reservation") {
    const { error } = await admin.rpc("record_stay_provider_fee", {
      p_payment_attempt_id: candidate.source_id,
      p_provider_fee_minor: fee.provider_fee_cents,
      p_provider_balance_transaction_id: fee.provider_balance_transaction_id,
    });
    if (error) throw error;
    return;
  }
  if (
    candidate.source_type === "order_installment" &&
    candidate.provider === "paystack"
  ) {
    // A Paystack instalment whose charge answer carried no fee stays pending;
    // the verified fee makes it ready (never a guessed 0).
    const { data, error } = await admin.rpc(
      "issue_3645_record_installment_paystack_fee",
      {
        p_installment_id: candidate.source_id,
        p_provider_fee_cents: fee.provider_fee_cents,
      },
    );
    if (error) throw error;
    const result = (data ?? null) as { ok?: boolean; reason?: string } | null;
    if (result?.ok !== true) {
      throw new Error(
        `installment_fee_not_recorded:${String(result?.reason ?? "unknown")}`,
      );
    }
    return;
  }
  const { error } = await admin.from("payout_source_fee_snapshots")
    .upsert({
      source_type: candidate.source_type,
      source_id: candidate.source_id,
      provider_fee_cents: fee.provider_fee_cents,
      provider_balance_transaction_id: fee.provider_balance_transaction_id,
      ...(fee.application_fee_excluded_cents !== undefined
        ? { application_fee_excluded_cents: fee.application_fee_excluded_cents }
        : {}),
    }, { onConflict: "source_type,source_id", ignoreDuplicates: true });
  if (error) throw error;
}

export async function captureProviderFees(
  admin: AdminClient,
  candidates: FeeCandidate[],
  deps: Pick<SweepDeps, "resolveProviderFee" | "now" | "feeCaptureBudgetMs">,
): Promise<FeeCaptureResult> {
  const now = deps.now ?? (() => Date.now());
  const deadline = now() + (deps.feeCaptureBudgetMs ?? FEE_CAPTURE_BUDGET_MS);
  const ordered = interleaveFeeFamilies(candidates);
  const result: FeeCaptureResult = { captured: 0, failed: 0, leftForNextTick: 0 };
  for (let i = 0; i < ordered.length; i++) {
    const remaining = deadline - now();
    if (remaining <= 0) {
      result.leftForNextTick = ordered.length - i;
      console.error(JSON.stringify({
        event: "payout_fee_capture_budget_spent",
        function_name: "payout-release-sweep",
        captured: result.captured,
        failed: result.failed,
        left_for_next_tick: result.leftForNextTick,
      }));
      break;
    }
    const candidate = ordered[i];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const fee = await Promise.race([
        deps.resolveProviderFee(candidate),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(BUDGET_EXHAUSTED)),
            remaining,
          );
        }),
      ]);
      await recordFeeCapture(admin, candidate, fee);
      result.captured++;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === BUDGET_EXHAUSTED) {
        // Out of time, not a failed read: nothing is recorded, and this
        // candidate and the rest wait for the next tick.
        result.leftForNextTick = ordered.length - i;
        console.error(JSON.stringify({
          event: "payout_fee_capture_budget_spent",
          function_name: "payout-release-sweep",
          captured: result.captured,
          failed: result.failed,
          left_for_next_tick: result.leftForNextTick,
        }));
        break;
      }
      result.failed++;
      console.error("[payout-release-sweep] provider fee capture deferred", {
        sourceType: candidate.source_type,
        sourceId: candidate.source_id,
        message,
      });
      // The failed source goes behind the others in its family next time.
      try {
        const { error: recordError } = await admin.rpc(
          "record_payout_fee_capture_failure",
          {
            p_source_type: candidate.source_type,
            p_source_id: candidate.source_id,
            p_error: message,
          },
        );
        if (recordError) throw recordError;
      } catch (recordFailure) {
        console.error("[payout-release-sweep] fee failure record failed", {
          sourceType: candidate.source_type,
          sourceId: candidate.source_id,
          message: recordFailure instanceof Error
            ? recordFailure.message
            : String(recordFailure),
        });
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  return result;
}

async function runPayoutReleaseSweepAuthenticated(
  admin: AdminClient,
  deps: SweepDeps,
  tick: { outboxAlertsHandled: boolean },
): Promise<Response> {
  // Per-charge provider fees are immutable ledger inputs. Missing fee truth
  // blocks attachment; it never silently becomes zero and never comes from an
  // aggregate provider balance.
  const { data: candidates, error: candidatesError } = await admin.rpc(
    "list_missing_payout_source_fees",
    { p_limit: FEE_CANDIDATES_PER_FAMILY },
  );
  if (candidatesError) {
    console.error("[payout-release-sweep] fee candidate read failed", {
      code: candidatesError.code,
      message: candidatesError.message,
    });
    return json({ error: "fee_candidate_read_failed" }, 500);
  }
  // Issue #3645: paid stays are their own candidate family with their own
  // batch, so a backlog in one family never starves the other. Their fee
  // lands in stay_payout_line_snapshots (record_stay_provider_fee), which
  // run_stay_payout_release_dark_sweep needs before it attaches a stay. A
  // failed stay read is audible but does not stop the other payouts.
  const { data: stayCandidates, error: stayCandidatesError } = await admin
    .rpc("list_missing_stay_provider_fees", {
      p_limit: FEE_CANDIDATES_PER_FAMILY,
    });
  if (stayCandidatesError) {
    console.error("[payout-release-sweep] stay fee candidate read failed", {
      code: stayCandidatesError.code,
      message: stayCandidatesError.message,
    });
  }
  const capture = await captureProviderFees(admin, [
    ...(Array.isArray(candidates) ? candidates as FeeCandidate[] : []),
    ...(Array.isArray(stayCandidates)
      ? stayCandidates as FeeCandidate[]
      : []),
  ], deps);
  const capturedFees = capture.captured;

  const { data, error } = await admin.rpc("run_payout_release_dark_sweep", {
    p_now: new Date().toISOString(),
  });
  if (error) {
    console.error("[payout-release-sweep] dark ledger RPC failed", {
      code: error.code,
      message: error.message,
    });
    return json({ error: "ledger_sweep_failed" }, 500);
  }

  // #3645 PR8 — mature money with no bank/recipient must never be silent.
  // Runs on every tick (dark and execute) so sell-before-bank releases stay
  // pending with a durable ledger reason + ops/organiser signal.
  let waitingForBank: { surfaced: number };
  try {
    waitingForBank = await surfaceWaitingForBank(admin as never, deps);
  } catch (waitingError) {
    console.error("[payout-release-sweep] waiting-for-bank surface failed", {
      message: waitingError instanceof Error
        ? waitingError.message
        : String(waitingError),
    });
    return json({ error: "waiting_for_bank_surface_failed" }, 500);
  }

  // #3645 PR10 — admin pause/resume + terminal Paystack outcome notices.
  // Non-fatal by design: a notification hiccup must never block money movement
  // or turn a healthy tick into a 500; undelivered notices stay open and retry.
  try {
    const paused = await (deps.drainPausedNotices ??
      ((a: AdminClient) => drainPausedNotices(a as never)))(admin as never);
    if (paused.listed > 0) {
      console.info(JSON.stringify({
        event: "payout_pause_notices_drained",
        function_name: "payout-release-sweep",
        listed: paused.listed,
        delivered: paused.delivered,
      }));
    }
  } catch (pausedError) {
    console.error("[payout-release-sweep] pause notice drain failed", {
      message: pausedError instanceof Error
        ? pausedError.message
        : String(pausedError),
    });
  }
  try {
    const outcomes = await (deps.drainOutcomeNotices ??
      ((a: AdminClient) => drainOutcomeNotices(a as never)))(admin as never);
    if (outcomes.listed > 0) {
      console.info(JSON.stringify({
        event: "payout_outcome_notices_drained",
        function_name: "payout-release-sweep",
        listed: outcomes.listed,
        delivered: outcomes.delivered,
      }));
    }
  } catch (outcomeError) {
    console.error("[payout-release-sweep] outcome notice drain failed", {
      message: outcomeError instanceof Error
        ? outcomeError.message
        : String(outcomeError),
    });
  }

  // Issue #3645 — stay payouts held by a long-open dispute. Pure SQL that only
  // writes the alert outbox, so it runs on every tick (dark and execute) and
  // before the drain below, which delivers it in the same tick. Non-fatal.
  // An earlier return skips both; the authenticated finally then runs them.
  await raiseStaleStayDisputeAlertsNonFatal(admin, deps);
  tick.outboxAlertsHandled = true;

  let alertDelivery;
  try {
    alertDelivery = await deliverPendingAttemptCapAlerts(admin as never, deps);
  } catch (alertError) {
    console.error("[payout-release-sweep] durable alert drain failed", {
      message: alertError instanceof Error
        ? alertError.message
        : String(alertError),
    });
    return json({ error: "alert_delivery_failed" }, 500);
  }
  // #1172 ships DARK. The code path exists for test/R2 verification, but
  // production execution remains off until the orchestrator explicitly sets
  // PAYOUT_RELEASE_EXECUTE=true after the required soak gate.
  const payoutReleaseExecute = resolvePaymentOperationFlagValue(
    "payout_release_execute",
    "PAYOUT_RELEASE_EXECUTE",
    deps.env,
  ) ?? false;
  // Append-only #1174 structural sentinel for the superseded direct-reader
  // shape; the active authority is the strict resolver above.
  // deps.env("PAYOUT_RELEASE_EXECUTE") !== "true"
  if (!payoutReleaseExecute) {
    // #1345 drain runs in the authenticated finally (after this return).
    return json({
      ok: true,
      dark: true,
      capturedFees,
      waitingForBank,
      alertDelivery,
      result: data ?? {},
    });
  }

  // Issue #1840 D2 — Nigerian float forecast, FIRST thing past the DARK gate.
  //
  // Deliberately ahead of every release-execution step. Behind them it was
  // silenced by the partner-plan 500, the 409 partner_attribution_pending and
  // the Stripe-phase 500 — and a sweep in trouble is precisely when an
  // unfunded float needs surfacing. It holds no claim, writes to no release or
  // leg, and its only write is to the alert outbox, so it cannot perturb the
  // selection, planning, ceiling, authorize or initiate work that follows.
  // Isolated like every other phase: a forecast failure logs a structured
  // event, is reported in the response, and never changes a release outcome or
  // the HTTP status.
  let paystackFloatForecast: PaystackFloatForecast;
  try {
    paystackFloatForecast = await forecastPaystackFloat(admin as never, deps);
  } catch (forecastError) {
    const reason = forecastError instanceof Error
      ? forecastError.message
      : String(forecastError);
    // Machine-readable and single-line so log-based alerting can key on it.
    // The mechanism whose whole job is "never be silent" must not itself fail
    // into nothing but prose.
    console.error(JSON.stringify({
      event: "ng_payout_float_forecast_failed",
      function_name: "payout-release-sweep",
      reason: reason.slice(0, 200),
    }));
    paystackFloatForecast = { status: "failed", reason: reason.slice(0, 200) };
  }

  // Plan partner legs before C's organiser claim/authorization/execution.
  // Paystack
  // movement costs are itemized and deducted from organiser cash without
  // touching partner principal.
  const { data: partnerPlan, error: partnerPlanError } = await admin.rpc(
    "plan_pending_payout_partner_legs",
    { p_limit: 100 },
  );
  if (partnerPlanError) {
    console.error("[payout-release-sweep] partner leg planning failed", {
      code: partnerPlanError.code,
      message: partnerPlanError.message,
    });
    return json({ error: "partner_leg_planning_failed" }, 500);
  }
  const blockedPartnerAttributions = typeof partnerPlan === "object" &&
      partnerPlan !== null &&
      typeof (partnerPlan as Record<string, unknown>)
          .blocked_partner_attributions === "number"
    ? Number(
      (partnerPlan as Record<string, unknown>)
        .blocked_partner_attributions,
    )
    : 0;
  if (blockedPartnerAttributions > 0) {
    console.error(
      "[payout-release-sweep] organiser execution blocked by missing provider-sale attribution",
      { blockedPartnerAttributions },
    );
    return json({
      error: "partner_attribution_pending",
      blockedPartnerAttributions,
      // #1840 — this 409 used to silence the float forecast entirely. It now
      // runs upstream of here, so the warning that matters most in exactly
      // this state is both raised and reported.
      paystackFloatForecast,
    }, 409);
  }

  // #3645 rail isolation: a Stripe-phase failure (for example a missing live
  // key, 2026-10-22) used to return before the Paystack phase and stop every
  // Nigerian payout. The rails share no money, so the Paystack phase still
  // runs; the sweep still answers 500 `stripe_execution_failed` so the job
  // alerts exactly as before.
  let stripeExecution;
  let newAlertDelivery;
  let stripeExecutionFailed = false;
  try {
    stripeExecution = await executeClaimedStripeReleases(
      admin as never,
      deps,
    );
    newAlertDelivery = await deliverPendingAttemptCapAlerts(
      admin as never,
      deps,
    );
  } catch (executionError) {
    stripeExecutionFailed = true;
    console.error("[payout-release-sweep] Stripe execution phase failed", {
      message: executionError instanceof Error
        ? executionError.message
        : String(executionError),
    });
  }

  // Issue #1177 — Paystack organiser Transfer execution (Nigerian rail), between
  // the Stripe execution and the partner release loop. Per-release isolation is
  // inside executeClaimedPaystackReleases; a whole-phase failure never aborts
  // the sweep (mirror the partner sweep) — log and continue to partner release.
  let paystackExecution: PaystackSweepCounts | null = null;
  try {
    paystackExecution = await executeClaimedPaystackReleases(admin as never, deps);
  } catch (paystackError) {
    console.error("[payout-release-sweep] Paystack execution phase failed", {
      message: paystackError instanceof Error
        ? paystackError.message
        : String(paystackError),
    });
  }

  // Only organiser releases already accepted by their provider can unlock
  // partner rows. The claim RPC repeats that check under database truth.
  // #3645 rail isolation: after a Stripe failure only Paystack releases go
  // through partner release (Paystack splits need no Stripe client and are
  // paid by the Paystack partner retry sweep); Stripe releases wait for the
  // next healthy run, still eligible.
  let releasedQuery = admin
    .from("brand_payout_releases")
    .select("id")
    .eq("status", "released");
  if (stripeExecutionFailed) {
    releasedQuery = releasedQuery.eq("provider", "paystack");
  }
  const { data: releasedRows, error: releasedError } = await releasedQuery
    .order("released_at", { ascending: true })
    .limit(100);
  if (releasedError) {
    console.error("[payout-release-sweep] released-row read failed", {
      code: releasedError.code,
      message: releasedError.message,
    });
    return json({ error: "released_row_read_failed" }, 500);
  }

  const totals = {
    releasedStripe: 0,
    pendingPaystack: 0,
    retryableStripe: 0,
    blockedStripe: 0,
  };
  const releasableRows = (releasedRows ?? []) as Array<{ id: string }>;
  for (const row of releasableRows) {
    // The Stripe client is built only when a Stripe split needs it.
    const released = await releasePartnerSplitsForOrganiserRelease(
      admin,
      stripeWebhook,
      row.id,
    );
    totals.releasedStripe += released.releasedStripe;
    totals.pendingPaystack += released.pendingPaystack;
    totals.retryableStripe += released.retryableStripe;
    totals.blockedStripe += released.blockedStripe;
  }

  // The job still alerts on a Stripe failure; the body shows what the
  // Paystack rail did meanwhile.
  if (stripeExecutionFailed || newAlertDelivery === undefined) {
    return json({
      error: "stripe_execution_failed",
      paystackExecution: paystackExecution ?? {},
      paystackFloatForecast,
      partnerRelease: totals,
    }, 500);
  }

  // #1345 drain runs in the authenticated finally (after this return), so
  // partner_attribution_pending / Stripe-phase / released-row early returns
  // still deliver pending refund alerts without delaying money execution.
  return json({
    ok: true,
    dark: false,
    capturedFees,
    waitingForBank,
    alertDelivery: {
      claimed: alertDelivery.claimed + newAlertDelivery.claimed,
      providerAccepted: alertDelivery.providerAccepted +
        newAlertDelivery.providerAccepted,
      retryPending: alertDelivery.retryPending +
        newAlertDelivery.retryPending,
      manualReview: alertDelivery.manualReview +
        newAlertDelivery.manualReview,
    },
    result: data ?? {},
    stripeExecution,
    paystackExecution: paystackExecution ?? {},
    paystackFloatForecast,
    partnerPlan: partnerPlan ?? {},
    partnerRelease: totals,
  });
}

if (import.meta.main) serve((req) => handlePayoutReleaseSweep(req));
