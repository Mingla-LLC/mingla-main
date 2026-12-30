// @ts-ignore — Deno ESM import
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import type { StripeClient } from "./stripe.ts";
import {
  classifyFeeRefundEvidence,
  listAllFeeRefunds,
} from "./issue2097TicketRefundTruth.ts";
import {
  STRIPE_API_VERSION,
  stripeTicketCheckout,
  stripeTicketRefund,
} from "./stripe.ts";
import { providerRefundState, recordSourceRefundNews } from "./sourceRefundProvider.ts";
import { isStripeChargeId } from "./stripeChargeId.ts";
import { generateIdempotencyKey } from "./idempotency.ts";
import { writeAudit } from "./audit.ts";
import {
  BRAND_PAYMENTS_VIEW_ROLES,
  dispatchNotification,
  formatMoneyCents,
  getBrandTeamUserIdsByRoles,
} from "./stripeEdgeAuth.ts";
// META-ORCH-1074 Sub-A: shared order-finalize triggers (order_paid /
// event_sold_out / low_inventory). Same helper the slow-path edge calls;
// idempotency collapses the confirm-vs-webhook double-fire.
import {
  fireBuyerOrderNotify,
  fireOrderFinalizeNotifications,
  fireRefundProcessedNotification,
  storedHostNetCents,
} from "./businessNotifyTriggers.ts";
// ISSUE-865 WP-B — the single post-finalize ad-conversion hook (CAPI fan-out,
// deduped with the browser pixel on the shared event_id; idempotent + fail-open).
import { fireAdConversion } from "./adConversionFire.ts";
// #4238 W3-5: the host first-sale signals, shared with the Paystack finalize.
import { fireHostFirstTicketSold } from "./hostFirstSale.ts";
// #3682 — auto-follow brand after signed-in purchase (fail-open).
import { autoFollowBrandBestEffort } from "./autoFollowBrand.ts";
import { qrTokenPepper } from "./ticketCheckout.ts";
import { recordTicketProviderTotal } from "./orderMoneyTruth.ts";
import {
  loadStripePaymentCard,
  recordTicketPaymentCard,
} from "./paymentCard.ts";
import {
  isEvidenceHoldCandidate,
  releaseTicketEvidenceHold,
  stripePaymentIntentAmount,
} from "./ticketEvidenceHold.ts";
// ORCH-0869 [Tr3 Installment Payments]: discriminator + handlers for
// installment PaymentIntent events. See SPEC §3.2.3.
import {
  handleInstallmentPaymentFailed,
  handleInstallmentPaymentSucceeded,
  isInstallmentPaymentIntentEvent,
} from "./installmentWebhookHandlers.ts";
import { handleChargeDispute } from "./stripeDisputeHandlers.ts";
import { noteDashboardRefund, REFUND_CANCELED } from "./sourceRefundReads.ts";
import { planV2SchemaAvailable } from "./installments/planV2Schema.ts";
import {
  applyOverpaymentRefundEvent,
  stripeOverpaymentRefundEvent,
} from "./installments/overpaymentRefunds.ts";
import { installmentOpsAlert } from "./installments/installmentOpsAlert.ts";
import type { OrderRefundWebhookOutcome } from "./orderRefundWebhookOutcome.ts";
import {
  applyAdCreditTopUpFromPaymentIntent,
  applyAdCreditWithdrawFromStripeRefund,
  isAdCreditTopUpStripeObject,
} from "./adCreditWebhook.ts";
// ORCH-1054 — partner splits + Stripe Transfer pipeline.
// charge.succeeded → create partner Transfer; charge.refunded + charge.dispute.*
// → reverse partner Transfer; account.updated → populate partner
// external_account_currencies (closes the ORCH-1052 currency-match gate).
import {
  handleApplicationFeeCreated,
  handleChargeReversal,
  handleChargeSucceeded,
  syncPartnerAccountFromEvent,
} from "./partnerSplits.ts";
import {
  getKycRemediationForRequirements,
  mapPayoutFailureCode,
} from "./stripeKycRemediation.ts";
import { type SaidWords, say } from "./push/words.ts";
import { stripePayoutFailedWords } from "./push/moneyWords.ts";
// ORCH-0808 — AppsFlyer S2S poster for revenue + milestone events.
import {
  claimBrandMilestone,
  postAppsFlyerS2SEvent,
  hostMoneyEventValues,
  resolveBrandOwnerUserId,
} from "./appsFlyerS2S.ts";
import {
  handleStayStripeDispute,
  handleStayStripePaymentEvent,
  isStayStripePaymentEvent,
} from "./stayPaymentWebhook.ts";
import {
  handlePayeeStripeDisputeLoss,
  handlePayeeStripeRefund,
  handlePayeeStripeTransferReversed,
  syncPayeeStripeAccount,
} from "./payeeLedger.ts";
// Issue #1790 (SPEC #1788 P-28) — venue menu orders, discriminated by the
// `metadata.mingla_venue_order_id` marker Mingla sets at create. Checked before
// the ticket finalize path so the two money paths never cross; the ticket path
// is byte-unchanged.
import {
  handleVenueOrderStripeEvent,
  isVenueOrderStripeEvent,
} from "./venueOrderWebhook.ts";
// Issue #4271 — Tap to Pay door sales, discriminated by metadata.mingla_door_tap.
import {
  handleDoorTapStripeEvent,
  isDoorTapStripeEvent,
  recordDoorCodeDecline,
} from "./doorTapWebhook.ts";
// Issue #4402 — creator-hire payments (metadata.mingla_kind gig_hold / gig_topup).
import {
  captureGigStripeIntent,
  type GigCaptureOutcome,
  type GigCaptureStore,
  type GigMismatchAlertInput,
  type GigMismatchReason,
  type GigStripeIntentLike,
  isGigPaymentKind,
  notifyGigPaymentMismatch,
  supabaseGigCaptureStore,
} from "./gigPaymentCapture.ts";
import { StripeWebhookRetryableError } from "./stripeWebhookRetry.ts";

export const STRIPE_ROUTED_EVENT_TYPES = [
  "account.updated",
  "account.application.deauthorized",
  "account.external_account.created",
  "account.external_account.updated",
  "account.external_account.deleted",
  "capability.updated",
  "payout.created",
  "payout.paid",
  "payout.failed",
  "payout.canceled",
  "transfer.reversed",
  "charge.refund.updated",
  // ORCH-0787: subscribe to the modern Stripe refund event family for full coverage
  // beyond the legacy charge.refund.updated event. STRIPE_API_VERSION '2026-04-22.dahlia'
  // emits all three under different conditions; the reconciler is idempotent across them.
  "charge.refunded",
  "refund.created",
  "refund.updated",
  "refund.failed",
  "person.created",
  "person.updated",
  "person.deleted",
  "application_fee.created",
  "application_fee.refunded",
  "application_fee.refund.updated",
  "payment_intent.succeeded",
  "payment_intent.payment_failed",
  "payment_intent.canceled",
  // ORCH-0790: web Checkout Sessions emit this when the buyer completes
  // payment on the Stripe-hosted page. We use it to record the
  // PaymentIntent id against our session so the payment_intent.succeeded
  // event arriving shortly after can finalise via the existing path.
  "checkout.session.completed",
  // ORCH-1054 (revises ORCH-0953): charge.succeeded IS now routed. It is the
  // only event that carries the application_fee.id we need to fan-out partner
  // splits via Stripe Transfer (source_transaction = charge.id). The Stripe
  // Connect platform webhook endpoint MUST subscribe to charge.succeeded.
  // charge.failed and payment_intent.processing remain unsubscribed.
  "charge.succeeded",
  // ORCH-0953: charge.failed and payment_intent.processing are NOT routed.
  // The direct-charge model surfaces success/failure via
  // payment_intent.succeeded / payment_intent.payment_failed. Delayed-payment
  // methods are out of Phase 1 scope (see DEC-158 — only
  // card/link/apple_pay/google_pay enabled).
  // ORCH-0953: dispute lifecycle — platform-liable Express direct-charge model
  // (DEC-156) requires explicit dispute observability. Persisted to
  // public.stripe_disputes by handlers in _shared/stripeDisputeHandlers.ts.
  "charge.dispute.created",
  "charge.dispute.updated",
  "charge.dispute.closed",
] as const;

export type RoutedStripeEventType = typeof STRIPE_ROUTED_EVENT_TYPES[number];

export interface StripeWebhookEvent {
  id: string;
  type: string;
  account?: string | null;
  created?: number;
  data: { object: Record<string, unknown> };
}

export interface RouteStripeEventResult {
  processed: boolean;
  eventType: string;
  brandId: string | null;
  /** #4402 — set when a gig PaymentIntent did not match the ledger. */
  gigMismatchReason?: GigMismatchReason;
  refundOutcome?: OrderRefundWebhookOutcome;
}

/** Issue #4402 — injectable seams for the gig arm. */
export interface GigStripeWebhookDeps {
  store: GigCaptureStore;
  requestLateRefund: (contractId: string) => Promise<{ ok: boolean }>;
  notifyMismatch: (input: GigMismatchAlertInput) => Promise<number>;
}

/** A platform PaymentIntent created by gig-hire for a hold or a top-up. */
export function isGigStripeEvent(event: StripeWebhookEvent): boolean {
  // Gig holds are platform PaymentIntents; a connected account's event is
  // never a gig payment, whatever its metadata says (#4402 P3).
  if (event.account) return false;
  const metadata = (event.data?.object as { metadata?: unknown } | undefined)
    ?.metadata as Record<string, unknown> | null | undefined;
  return isGigPaymentKind(metadata?.mingla_kind);
}

/**
 * Issue #4402 — the Stripe backstop for a gig payment. The Host app records
 * it right after the payment sheet; this catches a killed app or a lost
 * network. Same capture core and outcomes as the Paystack arm.
 */
export async function handleGigStripeEvent(
  supabase: SupabaseClient,
  event: StripeWebhookEvent,
  deps: Partial<GigStripeWebhookDeps> = {},
): Promise<{ gigMismatchReason?: GigMismatchReason }> {
  const pi = event.data.object as GigStripeIntentLike;
  const reference = String(pi?.id ?? event.id);
  if (event.type !== "payment_intent.succeeded") {
    await writeAudit(supabase, {
      user_id: null,
      brand_id: null,
      action: "gig.payment_not_completed",
      target_type: "stripe_payment_intent",
      target_id: reference,
      after: { type: event.type, contract_id: pi?.metadata?.contract_id ?? null },
    });
    return {};
  }
  const store = deps.store ?? supabaseGigCaptureStore(supabase);
  let outcome: GigCaptureOutcome;
  try {
    outcome = await captureGigStripeIntent(store, pi);
  } catch (error) {
    // Transient (database) failure: ask Stripe to redeliver.
    throw new StripeWebhookRetryableError(
      `gig_capture_failed:${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (outcome.status === "captured" || outcome.status === "replayed") {
    if (outcome.status === "captured") {
      await writeAudit(supabase, {
        user_id: null,
        brand_id: null,
        action: "gig.payment_captured",
        target_type: "gig_contract",
        target_id: outcome.contractId,
        after: { reference, kind: outcome.kind, source: "stripe-webhook" },
      });
    }
    return {};
  }
  if (outcome.status === "late_capture_refund_due") {
    await writeAudit(supabase, {
      user_id: null,
      brand_id: null,
      action: "gig.payment_late_refund_due",
      target_type: "gig_contract",
      target_id: outcome.contractId,
      after: { reference, kind: outcome.kind, source: "stripe-webhook" },
    });
    if (deps.requestLateRefund) {
      try {
        await deps.requestLateRefund(outcome.contractId);
      } catch (refundError) {
        console.error(
          "[stripe-webhook] gig late refund request failed",
          refundError instanceof Error ? refundError.message : String(refundError),
        );
      }
    }
    return {};
  }
  if (
    outcome.status === "pending" || outcome.status === "not_paid" ||
    outcome.status === "late_replayed"
  ) return {};
  await writeAudit(supabase, {
    user_id: null,
    brand_id: null,
    action: "gig.payment_capture_mismatch",
    target_type: "stripe_payment_intent",
    target_id: reference,
    after: {
      reason: outcome.reason,
      contract_id: outcome.contractId ?? null,
      amount: Number(pi?.amount ?? NaN),
      currency: String(pi?.currency ?? ""),
    },
  });
  await (deps.notifyMismatch ??
    ((input: GigMismatchAlertInput) => notifyGigPaymentMismatch(input)))({
      rail: "stripe",
      source: "stripe-webhook",
      reference,
      reason: outcome.reason,
      contractId: outcome.contractId ?? null,
    });
  return { gigMismatchReason: outcome.reason };
}

function objectString(
  obj: Record<string, unknown>,
  key: string,
): string | null {
  const value = obj[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

// The charge behind a succeeded PaymentIntent. This API version
// (STRIPE_API_VERSION) no longer sends the `charges` list on a PaymentIntent;
// it sends `latest_charge` — an id, or an object when expanded. Reading only
// `charges.data[0]` yields null on every live event, and paid-identity proof
// then refuses a genuine purchase for a "missing" charge. The legacy list is
// kept only as a fallback for older payload shapes.
export function paymentIntentChargeId(
  paymentIntent: Record<string, unknown>,
): string | null {
  const latestCharge = paymentIntent.latest_charge;
  if (typeof latestCharge === "string" && latestCharge.length > 0) {
    return latestCharge;
  }
  if (latestCharge !== null && typeof latestCharge === "object") {
    const expandedId = objectString(
      latestCharge as Record<string, unknown>,
      "id",
    );
    if (expandedId) return expandedId;
  }
  const legacyCharges = paymentIntent.charges as
    | { data?: Array<Record<string, unknown>> }
    | undefined;
  const legacyCharge = legacyCharges?.data?.[0];
  return legacyCharge ? objectString(legacyCharge, "id") : null;
}

function accountIdForEvent(event: StripeWebhookEvent): string | null {
  if (typeof event.account === "string" && event.account.length > 0) {
    return event.account;
  }
  const object = event.data.object;
  if (event.type === "account.updated") return objectString(object, "id");
  return objectString(object, "account");
}

// ORCH-1291 [rsvp-chip-in] — discriminate a voluntary-contribution charge from a
// ticket charge by the metadata marker set at create. Checked BEFORE the ticket
// finalize path so the two money paths never cross (the ticket path is byte-
// unchanged — SC-10). Works on both payment_intent.succeeded (PI metadata) and
// checkout.session.completed (session metadata carries the same marker).
function isRsvpContributionEvent(event: StripeWebhookEvent): boolean {
  const metadata = (event.data.object?.metadata ?? {}) as Record<
    string,
    unknown
  >;
  return metadata.mingla_purpose === "rsvp_contribution";
}

// ORCH-1291 — finalize a voluntary RSVP contribution from the verified webhook
// via finalize_rsvp_contribution (idempotent; NO order/ticket minted). The
// contribution_id comes from the provider-echoed metadata Mingla set at create.
async function handleRsvpContributionEvent(
  supabase: SupabaseClient,
  event: StripeWebhookEvent,
): Promise<string | null> {
  const obj = event.data.object;
  const metadata = (obj?.metadata ?? {}) as Record<string, unknown>;
  const contributionId = typeof metadata.contribution_id === "string"
    ? metadata.contribution_id
    : null;
  if (!contributionId) {
    console.error(
      "[stripe-webhook] rsvp_contribution event missing contribution_id",
    );
    return null;
  }

  const providerRef = objectString(obj, "id"); // PI id or Checkout Session id
  let chargeId: string | null = null;
  let methodType: string | null = null;
  if (event.type === "payment_intent.succeeded") {
    chargeId = paymentIntentChargeId(obj);
    const pmTypes = Array.isArray(obj.payment_method_types)
      ? obj.payment_method_types
      : [];
    methodType = typeof pmTypes[0] === "string" ? pmTypes[0] : null;
  } else if (event.type === "checkout.session.completed") {
    const piField = obj.payment_intent;
    chargeId = typeof piField === "string"
      ? piField
      : piField && typeof piField === "object"
      ? objectString(piField as Record<string, unknown>, "id")
      : null;
  }

  const { data: finalized, error } = await supabase.rpc(
    "issue_1930_finalize_rsvp_contribution",
    {
      p_contribution_id: contributionId,
      p_provider_ref: providerRef,
      p_charge_id: chargeId,
      p_payment_method_type: methodType,
    },
  );
  if (error) {
    throw new Error(`finalize_rsvp_contribution failed: ${error.message}`);
  }
  if (finalized?.outcome === "paid_reversal_pending") return null;

  const { data: row } = await supabase
    .from("event_rsvp_contributions")
    .select("brand_id")
    .eq("id", contributionId)
    .maybeSingle();
  return typeof row?.brand_id === "string" ? row.brand_id : null;
}

function char3(currency: unknown, fallback = "GBP"): string {
  return (typeof currency === "string" && currency.length > 0
    ? currency
    : fallback)
    .trim()
    .toUpperCase()
    .padEnd(3, " ")
    .slice(0, 3);
}

function dateFromUnixSeconds(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return new Date(value * 1000).toISOString().slice(0, 10);
}

function normalizeExternalAccountStatus(status: unknown): string {
  if (status === "verified" || status === "validated") return "verified";
  if (status === "verification_failed") return "verification_failed";
  if (status === "errored") return "errored";
  return "verification_pending";
}

async function brandIdForStripeAccount(
  supabase: SupabaseClient,
  stripeAccountId: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("stripe_connect_accounts")
    .select("brand_id")
    .eq("stripe_account_id", stripeAccountId)
    .maybeSingle();
  if (error) throw new Error(`brand lookup failed: ${error.message}`);
  return data?.brand_id ?? null;
}

async function notifyBrandManagers(
  supabase: SupabaseClient,
  input: {
    brandId: string;
    type: string;
    title: string;
    body: string;
    words?: SaidWords;
    data?: Record<string, unknown>;
    relatedId?: string | null;
    relatedType?: string | null;
    idempotencyKey: string;
    deepLink?: string | null;
    // META-ORCH-1074 Sub-A: optional recipient role-set (default = the 3
    // payments-manager roles). Existing call-sites omit it and stay byte-stable.
    roles?: readonly string[];
  },
): Promise<void> {
  const userIds = await getBrandTeamUserIdsByRoles(
    supabase as never,
    input.brandId,
    input.roles ?? BRAND_PAYMENTS_VIEW_ROLES,
  );
  for (const userId of userIds) {
    await dispatchNotification({
      userId,
      brandId: input.brandId,
      type: input.type,
      title: input.title,
      body: input.body,
      words: input.words,
      data: input.data,
      relatedId: input.relatedId,
      relatedType: input.relatedType,
      idempotencyKey: `${input.idempotencyKey}:${userId}`,
      deepLink: input.deepLink,
    });
  }
}

async function syncAccount(
  supabase: SupabaseClient,
  account: Record<string, unknown>,
  eventId: string,
): Promise<string | null> {
  const stripeAccountId = objectString(account, "id");
  if (!stripeAccountId) throw new Error("account event missing account.id");

  const prior = await supabase
    .from("stripe_connect_accounts")
    .select("brand_id, charges_enabled, payouts_enabled, requirements")
    .eq("stripe_account_id", stripeAccountId)
    .maybeSingle();
  if (prior.error) {
    throw new Error(`account prior lookup failed: ${prior.error.message}`);
  }

  const metadata = account.metadata as Record<string, unknown> | undefined;
  const brandId = prior.data?.brand_id ??
    (typeof metadata?.mingla_brand_id === "string"
      ? metadata.mingla_brand_id
      : null);
  if (!brandId) return null;

  const requirements = (account.requirements ?? {}) as Record<string, unknown>;
  const updatePayload: Record<string, unknown> = {
    brand_id: brandId,
    stripe_account_id: stripeAccountId,
    controller_dashboard_type: "none",
    charges_enabled: account.charges_enabled === true,
    payouts_enabled: account.payouts_enabled === true,
    requirements,
    updated_at: new Date().toISOString(),
  };
  if (typeof account.country === "string") {
    updatePayload.country = account.country.toUpperCase();
  }
  if (typeof account.default_currency === "string") {
    updatePayload.default_currency = account.default_currency.toUpperCase();
  }
  if (account.charges_enabled === true) {
    updatePayload.kyc_stall_reminder_sent_at = null;
  }

  const { error } = await supabase
    .from("stripe_connect_accounts")
    .upsert(updatePayload, { onConflict: "brand_id" });
  if (error) {
    throw new Error(`stripe_connect_accounts upsert failed: ${error.message}`);
  }

  await writeAudit(supabase, {
    user_id: null,
    brand_id: brandId,
    event_id: null, // META-ORCH-1234: Stripe event id (eventId) is not a Mingla event uuid; lives in payment_webhook_events.stripe_event_id
    action: "stripe_connect.account_updated",
    target_type: "stripe_connect_account",
    target_id: stripeAccountId,
    before: prior.data
      ? {
        charges_enabled: prior.data.charges_enabled,
        payouts_enabled: prior.data.payouts_enabled,
        requirements: prior.data.requirements,
      }
      : null,
    after: {
      charges_enabled: account.charges_enabled === true,
      payouts_enabled: account.payouts_enabled === true,
      requirements,
      remediation: getKycRemediationForRequirements(requirements),
    },
  });

  // META-ORCH-1074 Sub-A: notify the brand when payments capability actually
  // TRANSITIONS (restricted ↔ active), not on every account.updated. We key off
  // the prior snapshot's charges_enabled vs the new value. Recipients: owner +
  // finance. Copy branches on data.status (Sub-D §3.8). Idempotent on
  // stripeAccountId:stateHash (the from→to boolean pair) so a re-delivery of
  // the same transition collapses. A brand with no prior row (first sync) is
  // NOT a transition — skip to avoid a spurious "reactivated" on connect.
  {
    const priorCharges = prior.data?.charges_enabled === true;
    const nowCharges = account.charges_enabled === true;
    const hadPriorRow = prior.data !== null && prior.data !== undefined;
    if (hadPriorRow && priorCharges !== nowCharges) {
      try {
        const status = nowCharges ? "reactivated" : "restricted";
        const stateHash = `${priorCharges ? 1 : 0}${nowCharges ? 1 : 0}`;
        const { data: brandRow } = await supabase
          .from("brands")
          .select("name")
          .eq("id", brandId)
          .maybeSingle();
        const brandName = (brandRow?.name as string | null) ?? "Your account";
        await notifyBrandManagers(supabase, {
          brandId,
          type: "business.account_status_changed",
          ...say("business.account_status_changed", status === "restricted" ? "paused" : "back", { brand: `${brandName}` }),
          data: {
            stripeAccountId,
            status,
            chargesEnabled: nowCharges,
            payoutsEnabled: account.payouts_enabled === true,
          },
          relatedId: stripeAccountId,
          relatedType: "stripe_account",
          idempotencyKey:
            `business.account_status_changed:${stripeAccountId}:${stateHash}`,
          deepLink: `mingla-business://payments`,
          roles: ["brand_owner", "finance_manager"],
        });
      } catch (statusNotifyErr) {
        console.warn(
          "[stripe-webhook] business.account_status_changed notify threw (non-fatal):",
          statusNotifyErr instanceof Error
            ? statusNotifyErr.message
            : String(statusNotifyErr),
        );
      }
    }
  }

  // #3645 PR10 — NOTE: `mingla_stripe_connect_activated` means CHARGES-enabled
  // (charge-ready: the brand can sell), NOT payouts-enabled (payout-ready: a bank
  // is attached and money can be sent). Do not read it as "bank added"; the
  // payout-ready signal is `mingla_bank_added` (Paystack) / payouts_enabled.
  //
  // ORCH-0808 — AppsFlyer S2S: fire mingla_stripe_connect_activated exactly
  // once per brand on the first charges_enabled true. Idempotent via
  // brand_appsflyer_milestones.first_activated_at — restriction→un-restriction
  // cycles do NOT re-fire. Never propagates failure to Stripe.
  if (account.charges_enabled === true) {
    try {
      const isFirst = await claimBrandMilestone(
        supabase,
        brandId,
        "first_activated_at",
      );
      if (isFirst) {
        const ownerUserId = await resolveBrandOwnerUserId(supabase, brandId);
        if (ownerUserId) {
          await postAppsFlyerS2SEvent({
            supabase,
            userId: ownerUserId,
            eventName: "mingla_stripe_connect_activated",
            eventValues: {
              brand_id: brandId,
              stripe_account_id: stripeAccountId,
            },
          });
        }
      }
    } catch (afError) {
      console.warn(
        "[stripe-webhook] AppsFlyer connect-activated S2S threw:",
        afError instanceof Error ? afError.message : String(afError),
      );
    }
  }

  return brandId;
}

async function refreshAccountById(
  supabase: SupabaseClient,
  stripe: StripeClient,
  stripeAccountId: string,
  eventId: string,
): Promise<string | null> {
  const brandId = await brandIdForStripeAccount(supabase, stripeAccountId);
  const keyOwner = brandId ?? stripeAccountId;
  // @ts-ignore — Stripe SDK Accounts namespace is runtime-provided.
  const account = await stripe.accounts.retrieve(stripeAccountId, {
    apiVersion: STRIPE_API_VERSION,
    idempotencyKey: generateIdempotencyKey(
      keyOwner,
      "webhook_account_retrieve",
    ),
  });
  return syncAccount(supabase, account as Record<string, unknown>, eventId);
}

async function handleExternalAccount(
  supabase: SupabaseClient,
  event: StripeWebhookEvent,
): Promise<string | null> {
  const stripeAccountId = accountIdForEvent(event);
  if (!stripeAccountId) {
    throw new Error(`${event.type} missing connected account id`);
  }
  const brandId = await brandIdForStripeAccount(supabase, stripeAccountId);
  if (!brandId) return null;

  const external = event.data.object;
  const externalId = objectString(external, "id");
  if (!externalId) throw new Error(`${event.type} missing external_account.id`);

  if (event.type === "account.external_account.deleted") {
    const { error } = await supabase
      .from("stripe_external_accounts")
      .delete()
      .eq("stripe_external_account_id", externalId);
    if (error) {
      throw new Error(`external account delete failed: ${error.message}`);
    }
  } else {
    const { error } = await supabase
      .from("stripe_external_accounts")
      .upsert(
        {
          brand_id: brandId,
          stripe_account_id: stripeAccountId,
          stripe_external_account_id: externalId,
          type: objectString(external, "object") === "card"
            ? "card"
            : "bank_account",
          last4: objectString(external, "last4"),
          currency: char3(external.currency),
          country: (objectString(external, "country") ?? "GB").toUpperCase()
            .slice(0, 2),
          status: normalizeExternalAccountStatus(external.status),
          default_for_currency: external.default_for_currency === true,
          raw_payload: external,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "stripe_external_account_id" },
      );
    if (error) {
      throw new Error(`external account upsert failed: ${error.message}`);
    }

    if (
      normalizeExternalAccountStatus(external.status) === "verification_failed"
    ) {
      await notifyBrandManagers(supabase, {
        brandId,
        type: "stripe.bank_verification_failed",
        ...say("stripe.bank_verification_failed", "all", {}),
        data: {
          stripe_account_id: stripeAccountId,
          external_account_id: externalId,
        },
        relatedId: externalId,
        relatedType: "stripe_external_account",
        idempotencyKey:
          `stripe.bank_verification_failed:${externalId}:${event.id}`,
        deepLink: `mingla-business://brand/${brandId}/payments`,
      });
    }
  }

  await writeAudit(supabase, {
    user_id: null,
    brand_id: brandId,
    event_id: null, // META-ORCH-1234: Stripe event id (event.id) is not a Mingla event uuid; lives in payment_webhook_events.stripe_event_id
    action: `stripe_connect.${event.type}`,
    target_type: "stripe_external_account",
    target_id: externalId,
    after: external,
  });
  return brandId;
}

async function handlePayout(
  supabase: SupabaseClient,
  event: StripeWebhookEvent,
): Promise<string | null> {
  const stripeAccountId = accountIdForEvent(event);
  if (!stripeAccountId) {
    throw new Error(`${event.type} missing connected account id`);
  }
  const brandId = await brandIdForStripeAccount(supabase, stripeAccountId);
  if (!brandId) return null;

  const payout = event.data.object;
  const payoutId = objectString(payout, "id");
  if (!payoutId) throw new Error(`${event.type} missing payout.id`);
  const rawStatus = objectString(payout, "status") ?? "pending";
  const status = rawStatus === "in_transit" ? "in_transit" : rawStatus;
  const releaseLookup = await supabase
    .from("brand_payout_releases")
    .select("id")
    .eq("stripe_payout_id", payoutId)
    .maybeSingle();
  if (releaseLookup.error) {
    throw new Error(
      `payout release lookup failed: ${releaseLookup.error.message}`,
    );
  }
  let releaseId = typeof releaseLookup.data?.id === "string"
    ? releaseLookup.data.id
    : null;
  if (!releaseId) {
    const priorPayout = await supabase
      .from("payouts")
      .select("release_id")
      .eq("stripe_payout_id", payoutId)
      .maybeSingle();
    if (priorPayout.error) {
      throw new Error(
        `prior payout attribution lookup failed: ${priorPayout.error.message}`,
      );
    }
    releaseId = typeof priorPayout.data?.release_id === "string"
      ? priorPayout.data.release_id
      : null;
  }
  const { error } = await supabase.from("payouts").upsert(
    {
      brand_id: brandId,
      stripe_payout_id: payoutId,
      amount_cents: Number(payout.amount ?? 0),
      currency: char3(payout.currency),
      status,
      arrival_date: dateFromUnixSeconds(payout.arrival_date),
      initiated_by: releaseId ? "mingla_release" : "stripe_auto",
      release_id: releaseId,
    },
    { onConflict: "stripe_payout_id" },
  );
  if (error) throw new Error(`payout upsert failed: ${error.message}`);

  if (releaseId && event.type === "payout.paid") {
    const { error: releaseError } = await supabase
      .from("brand_payout_releases")
      .update({
        status: "released",
        released_at: new Date().toISOString(),
        organiser_cash_delivered_cents: Number(payout.amount ?? 0),
        error_message: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", releaseId)
      .eq("stripe_payout_id", payoutId);
    if (releaseError) {
      throw new Error(
        `payout release paid reconcile failed: ${releaseError.message}`,
      );
    }
  }

  if (event.type === "payout.failed") {
    const failureCode = objectString(payout, "failure_code") ?? "unknown";
    const remediation = mapPayoutFailureCode(failureCode);
    if (releaseId) {
      const retryableKyc = [
        "account_closed",
        "account_frozen",
        "bank_account_restricted",
        "bank_ownership_changed",
        "could_not_process",
        "debit_not_authorized",
        "declined",
        "invalid_account_number",
        "incorrect_account_holder_name",
        "incorrect_account_holder_tax_id",
        "incorrect_account_type",
        "incorrect_routing_number",
        "no_account",
      ].includes(failureCode);
      const { data: failureResult, error: releaseError } = await supabase.rpc(
        "record_stripe_payout_webhook_failure",
        {
          p_payout_id: payoutId,
          p_retryable_kyc: retryableKyc,
          p_error_message: `${failureCode}:${remediation}`,
          p_now: new Date().toISOString(),
        },
      );
      if (releaseError) {
        throw new Error(
          `payout release failed reconcile failed: ${releaseError.message}`,
        );
      }
      const reconciliation = failureResult as {
        attempt_cap_reached?: boolean;
        mutated?: boolean;
      } | null;
      // The reconciliation RPC atomically upserts the terminal alert intent.
      // payout-release-sweep is the sole renderer/sender so webhook and
      // synchronous failures converge on one byte-identical provider payload.
      void reconciliation;
    }
    await notifyBrandManagers(supabase, {
      brandId,
      type: "stripe.payout_failed",
      ...stripePayoutFailedWords(failureCode),
      data: {
        stripe_payout_id: payoutId,
        release_id: releaseId,
        failure_code: failureCode,
        remediation,
      },
      relatedId: payoutId,
      relatedType: "payout",
      idempotencyKey: `stripe.payout_failed:${payoutId}:${failureCode}`,
      deepLink: `mingla-business://brand/${brandId}/payments`,
    });
  }

  if (releaseId && event.type === "payout.canceled") {
    // Issue #3645 (18 Nov payments audit, item 10): a canceled payout used to
    // be written `failed` directly, which skipped the alert outbox, so nobody
    // was told a host's money was back in their balance. The same terminal
    // reconcile `payout.failed` uses (non-retryable) now writes `failed` AND
    // queues the ops alert, atomically. Still terminal on purpose: re-claiming
    // under the release's fixed payout idempotency key would replay the
    // canceled payout, and whether to re-send is a person's call.
    const { error: releaseError } = await supabase.rpc(
      "record_stripe_payout_webhook_failure",
      {
        p_payout_id: payoutId,
        p_retryable_kyc: false,
        p_error_message: "stripe_payout_canceled",
        p_now: new Date().toISOString(),
      },
    );
    if (releaseError) {
      throw new Error(
        `payout release canceled reconcile failed: ${releaseError.message}`,
      );
    }
  }

  await writeAudit(supabase, {
    user_id: null,
    brand_id: brandId,
    event_id: null, // META-ORCH-1234: Stripe event id (event.id) is not a Mingla event uuid; lives in payment_webhook_events.stripe_event_id
    action: `stripe_connect.${event.type}`,
    target_type: "payout",
    target_id: payoutId,
    after: payout,
  });

  // ORCH-0808 — AppsFlyer S2S: fire mingla_first_payout exactly once per
  // brand on the first paid payout. Other payout statuses (created, failed,
  // canceled, in_transit) do NOT trigger the milestone. Idempotent via
  // brand_appsflyer_milestones. Never propagates failure to Stripe.
  if (event.type === "payout.paid") {
    // META-ORCH-1074 Sub-A: notify the brand that a payout landed (today only
    // payout.failed notified). Recipients: owner + finance. Idempotent on
    // payoutId. business.* routes to the business OneSignal app automatically.
    const payoutAmountCents = Number(payout.amount ?? 0);
    const payoutCurrency = char3(payout.currency, "USD");
    const arrivalDate = dateFromUnixSeconds(payout.arrival_date);
    await notifyBrandManagers(supabase, {
      brandId,
      type: "business.payout_paid",
      ...say("business.payout_paid", "stripe", { amount: formatMoneyCents(payoutAmountCents, payoutCurrency) }),
      data: {
        payoutId,
        releaseId,
        amountCents: payoutAmountCents,
        currency: payoutCurrency,
        arrivalDate,
      },
      relatedId: payoutId,
      relatedType: "payout",
      idempotencyKey: `business.payout_paid:${payoutId}`,
      deepLink: `mingla-business://payments`,
      roles: ["brand_owner", "finance_manager"],
    });

    try {
      const isFirst = await claimBrandMilestone(
        supabase,
        brandId,
        "first_payout_at",
      );
      if (isFirst) {
        const ownerUserId = await resolveBrandOwnerUserId(supabase, brandId);
        if (ownerUserId) {
          const amountCents = Number(payout.amount ?? 0);
          const currency = char3(payout.currency, "USD");
          await postAppsFlyerS2SEvent({
            supabase,
            userId: ownerUserId,
            eventName: "mingla_first_payout",
            // #4238 W6-2: a payout is the host's money — plain values only.
            eventValues: {
              brand_id: brandId,
              stripe_payout_id: payoutId,
              provider: "stripe",
              ...hostMoneyEventValues("payout", amountCents, currency),
            },
          });
        }
      }
    } catch (afError) {
      console.warn(
        "[stripe-webhook] AppsFlyer first-payout S2S threw:",
        afError instanceof Error ? afError.message : String(afError),
      );
    }
  }

  return brandId;
}

async function handleDeauthorized(
  supabase: SupabaseClient,
  event: StripeWebhookEvent,
): Promise<string | null> {
  const stripeAccountId = accountIdForEvent(event);
  if (!stripeAccountId) {
    throw new Error("account.application.deauthorized missing account id");
  }
  const brandId = await brandIdForStripeAccount(supabase, stripeAccountId);
  if (!brandId) return null;

  const { error } = await supabase
    .from("stripe_connect_accounts")
    .update({
      detached_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("stripe_account_id", stripeAccountId);
  if (error) {
    throw new Error(`deauthorize soft detach failed: ${error.message}`);
  }

  await notifyBrandManagers(supabase, {
    brandId,
    type: "stripe.account_deauthorized",
    ...say("stripe.account_deauthorized", "all", {}),
    data: { stripe_account_id: stripeAccountId },
    relatedId: stripeAccountId,
    relatedType: "stripe_connect_account",
    idempotencyKey:
      `stripe.account_deauthorized:${stripeAccountId}:${event.id}`,
    deepLink: `mingla-business://brand/${brandId}/payments`,
  });

  await writeAudit(supabase, {
    user_id: null,
    brand_id: brandId,
    event_id: null, // META-ORCH-1234: Stripe event id (event.id) is not a Mingla event uuid; lives in payment_webhook_events.stripe_event_id
    action: "stripe_connect.account_deauthorized",
    target_type: "stripe_connect_account",
    target_id: stripeAccountId,
    after: { detached_at: true },
  });
  return brandId;
}

/**
 * #5022: a refund somebody made in the Stripe dashboard. When the payment is a
 * phone order's, it counts towards what its guest has had back. False when it
 * is not.
 */
async function recordOutsideOrderRefund(
  supabase: SupabaseClient,
  refund: Record<string, unknown>,
  account: string | null,
): Promise<boolean> {
  return await noteDashboardRefund(supabase, {
    provider: "stripe",
    paymentReference: objectString(refund, "payment_intent") ?? objectString(refund, "charge"),
    account,
    refundId: objectString(refund, "id"),
    amount: Number(refund.amount ?? 0),
    currency: char3(refund.currency),
    failed: ["failed", "canceled"].includes(String(refund.status)),
    madeAt: Number(refund.created) > 0 ? new Date(Number(refund.created) * 1000).toISOString() : null,
  });
}

/**
 * ORCH-0787: handle refund event family (charge.refund.updated, charge.refunded,
 * refund.created, refund.updated).
 *
 * Reconciles into public.refunds via biz_refund_order_commit_from_webhook:
 *   - Match by stripe_refund_id (idempotent webhook replay).
 *   - Match by metadata.idempotency_key (in-app refund pending, Stripe-acked before commit
 *     RPC fires — race mitigation per SPEC §15 highest-risk implementation detail).
 *   - Otherwise create a new succeeded refund row (dashboard-initiated refund).
 *
 * For detached connected accounts (orphan path), preserves the legacy audit-only
 * behaviour because there is no in-app order to advance.
 */
async function handleRefundEvent(
  supabase: SupabaseClient,
  event: StripeWebhookEvent,
  recordOutcome: (outcome: OrderRefundWebhookOutcome) => void,
): Promise<string | null> {
  // #3281: a charge.refunded object is the Charge, so its id and amount are the
  // charge's, not a refund's. Each Refund reconciles from its own refund.* event;
  // this event only names the brand (the router runs its partner reversal).
  if (event.type === "charge.refunded") {
    const chargeAccountId = accountIdForEvent(event);
    if (!chargeAccountId) return null;
    const { data, error } = await supabase
      .from("stripe_connect_accounts")
      .select("brand_id")
      .eq("stripe_account_id", chargeAccountId)
      .maybeSingle();
    if (error) {
      throw new Error(`refund account lookup failed: ${error.message}`);
    }
    return data?.brand_id ?? null;
  }
  const refund = event.data.object;
  const refundId = objectString(refund, "id");
  if (!refundId) {
    throw new Error(`${event.type} missing refund.id`);
  }
  const paymentIntentId = objectString(refund, "payment_intent");
  const stripeAccountId = accountIdForEvent(event);
  const refundStatus = event.type === "refund.failed"
    ? "failed"
    : objectString(refund, "status") ?? "succeeded";
  const amountCents = Number(refund.amount ?? 0);
  const currency = char3(refund.currency);
  const metadata = (refund.metadata ?? {}) as Record<string, unknown>;
  const sourceRefundId = typeof metadata.source_refund_id === "string"
    ? metadata.source_refund_id
    : null;
  const idempotencyHint = typeof metadata.mingla_idempotency_key === "string"
    ? metadata.mingla_idempotency_key
    : null;
  const orderIdHint = typeof metadata.mingla_order_id === "string"
    ? metadata.mingla_order_id
    : null;
  const ticketRefundIdHint = typeof metadata.mingla_refund_id === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
        .test(metadata.mingla_refund_id)
    ? metadata.mingla_refund_id
    : null;

  // toward #3697 Wave 7c — platform Ads-credit withdraw refunds (no Connect order).
  {
    const adCredit = await applyAdCreditWithdrawFromStripeRefund(supabase, {
      id: refundId,
      status: refundStatus,
      amount: amountCents,
      payment_intent: paymentIntentId,
      metadata,
    });
    if (adCredit.handled) return adCredit.brandId;
  }

  // #1221 typed Venue/RSVP refunds are resolved by immutable operation metadata
  // before every legacy order fallback. Provider evidence must match exactly.
  if (sourceRefundId) {
    const { data: operation, error } = await supabase.from("source_refunds")
      .select(
        "id,source_type,brand_id,provider,currency,buyer_refund_requested_cents,provider_payment_reference,provider_account_reference,active_buyer_attempt_no",
      )
      .eq("id", sourceRefundId).eq("provider", "stripe").maybeSingle();
    if (error || !operation) {
      throw new Error("source_refund_exact_match_missing");
    }
    // The payment may be held by its charge rather than its payment intent.
    const paidBy = isStripeChargeId(operation.provider_payment_reference)
      ? objectString(refund, "charge")
      : paymentIntentId;
    if (
      paidBy !== operation.provider_payment_reference ||
      amountCents !== operation.buyer_refund_requested_cents ||
      currency !== operation.currency ||
      stripeAccountId !== operation.provider_account_reference
    ) {
      throw new Error("source_refund_provider_evidence_mismatch");
    }
    const nextState = refundStatus === "succeeded"
      ? "processed"
      : refundStatus === "requires_action"
      ? "needs_attention"
      : refundStatus === "failed" || refundStatus === "canceled"
      ? "failed_terminal"
      : "provider_pending";
    const attemptHint = Number(metadata.attempt_no);
    await recordSourceRefundNews(supabase, {
      p_refund_id: sourceRefundId,
      p_leg_type: "buyer_refund",
      // #5022: news of an earlier try is about that try.
      p_attempt_no: operation.source_type === "venue_menu_order"
        ? Number.isSafeInteger(attemptHint) && attemptHint > 0 ? attemptHint : 1
        : Number(operation.active_buyer_attempt_no || 1),
      p_event_key: `stripe:${event.id}:buyer_refund`,
      // #5022: called off is not failed (issue_5022_card_refunds_closed).
      p_provider_event_type: refundStatus === "canceled" ? REFUND_CANCELED : event.type,
      p_provider_event_id: event.id,
      p_next_state: nextState,
      p_amount_observed_cents: amountCents,
      p_provider_operation_id: refundId,
      p_safe_reason_code: "stripe_verified_refund_lifecycle",
    }, operation.source_type === "venue_menu_order" ? () => providerRefundState(operation, refundId) : null);
    return String(operation.brand_id);
  }

  // Resolve brand (and detect detached/orphan accounts).
  let brandId: string | null = null;
  let detachedAt: string | null = null;
  if (stripeAccountId) {
    const { data, error } = await supabase
      .from("stripe_connect_accounts")
      .select("brand_id, detached_at")
      .eq("stripe_account_id", stripeAccountId)
      .maybeSingle();
    if (error) {
      throw new Error(`refund account lookup failed: ${error.message}`);
    }
    brandId = data?.brand_id ?? null;
    detachedAt = data?.detached_at ?? null;
  }

  // Detached/orphan account: preserve legacy audit-only behaviour. The
  // BrandStripeOrphanedRefundsSection surfaces these from payment_webhook_events.
  if (brandId && detachedAt) {
    await writeAudit(supabase, {
      user_id: null,
      brand_id: brandId,
      event_id: null, // META-ORCH-1234: Stripe event id (event.id) is not a Mingla event uuid; lives in payment_webhook_events.stripe_event_id
      action: "stripe_connect.detached_refund_updated",
      target_type: "detached_refund",
      target_id: refundId,
      after: refund,
    });
    return brandId;
  }

  // issue #4522 (T3-1 / T3-2) — a refund of a trip overpayment (by its stored
  // refund id or Mingla's metadata), or a refund made in the dashboard on a
  // charge that carries an unreturned overpayment, resolves that overpayment
  // in every status (pending, succeeded, failed); never an orphan. Before the
  // #4522 migrations are applied there is no overpayment to match.
  if (await planV2SchemaAvailable(supabase)) {
    const overpaymentHandled = await applyOverpaymentRefundEvent(
      supabase,
      stripeOverpaymentRefundEvent(refund),
      installmentOpsAlert,
    );
    if (overpaymentHandled) {
      await writeAudit(supabase, {
        user_id: null,
        brand_id: brandId,
        event_id: null, // META-ORCH-1234: Stripe event id (event.id) is not a Mingla event uuid; lives in payment_webhook_events.stripe_event_id
        action: `stripe.${event.type}.overpayment`,
        target_type: "refund",
        target_id: refundId,
        after: refund,
      });
      return brandId;
    }
  }

  if (
    refundStatus === "failed" || refundStatus === "canceled" ||
    ((refundStatus === "pending" || refundStatus === "requires_action") &&
      !ticketRefundIdHint)
  ) {
    const { data: outcome, error } = await supabase.rpc(
      "issue_3645_record_stripe_refund_lifecycle",
      {
        p_provider_refund_id: refundId,
        p_payment_reference: paymentIntentId,
        p_account: stripeAccountId,
        p_currency: currency,
        p_status: refundStatus === "failed" || refundStatus === "canceled"
          ? "failed"
          : "pending",
        p_amount_cents: Number.isSafeInteger(amountCents) &&
            amountCents <= 2147483647
          ? amountCents
          : null,
        p_event_at: Number.isFinite(event.created)
          ? new Date(event.created! * 1000).toISOString()
          : null,
      },
    );
    if (error || !outcome) {
      throw new Error(`stripe_refund_failure_commit_failed: ${error?.message ?? "empty_result"}`);
    }
    const result = outcome as OrderRefundWebhookOutcome;
    if (result.order_id && result.buyer_correction) {
      await fireBuyerOrderNotify(supabase as never, {
        categoryKey: "buyer_refund_failed",
        orderId: result.order_id,
        idempotencyKey: `buyer_refund_failed:${refundId}`,
        extraPayload: result.buyer_correction,
      });
    }
    recordOutcome(result);
  }

  if (refundStatus !== "succeeded") {
    // #5022: one still on its way counts for a phone order, and one that failed no longer does.
    await recordOutsideOrderRefund(supabase, { ...refund, status: refundStatus }, stripeAccountId);
    await writeAudit(supabase, {
      user_id: null,
      brand_id: brandId,
      event_id: null, // META-ORCH-1234: Stripe event id (event.id) is not a Mingla event uuid; lives in payment_webhook_events.stripe_event_id
      action: `stripe.${event.type}.${refundStatus}`,
      target_type: "refund",
      target_id: refundId,
      after: refund,
    });
    return brandId;
  }

  // Find the order by the refund's payment intent. #3281: metadata.mingla_order_id
  // is editable on a dashboard refund, so it never chooses the order; a refund
  // with no payment intent has no verifiable order and is audited as an orphan.
  let orderId: string | null = null;
  if (paymentIntentId) {
    const { data: orderRow, error: orderLookupError } = await supabase
      .from("orders")
      .select("id")
      .eq("stripe_payment_intent_id", paymentIntentId)
      .maybeSingle();
    if (orderLookupError) {
      throw new Error(`order lookup failed: ${orderLookupError.message}`);
    }
    orderId = orderRow?.id ?? null;
  }
  if (orderIdHint && orderId && orderIdHint !== orderId) {
    console.warn(
      "[stripe-webhook] refund order hint does not match its payment; using the payment's order",
    );
  }

  if (!orderId && await recordOutsideOrderRefund(supabase, refund, stripeAccountId)) return brandId;

  if (!orderId) {
    // Truly orphan: no matching order. Audit and let the orphan section surface it.
    await writeAudit(supabase, {
      user_id: null,
      brand_id: brandId,
      event_id: null, // META-ORCH-1234: Stripe event id (event.id) is not a Mingla event uuid; lives in payment_webhook_events.stripe_event_id
      action: `stripe.${event.type}.orphan`,
      target_type: "refund",
      target_id: refundId,
      after: refund,
    });
    return brandId;
  }

  // #2097 ticket refunds have separate buyer-money and Fee Refund truth.
  // A settled buyer Refund quarantines tickets in the shared resolver; this
  // webhook must never collapse a missing Fee Refund object to fabricated zero.
  const { data: truthAttempt, error: truthAttemptError } = await supabase
    .from("ticket_refund_attempts")
    .select("id")
    .eq("buyer_refund_id", refundId)
    .maybeSingle();
  if (truthAttemptError) {
    throw new Error(
      `ticket refund attempt lookup failed: ${truthAttemptError.message}`,
    );
  }
  if (truthAttempt) return brandId;
  // Crash recovery: Stripe may acknowledge the buyer Refund before the edge
  // function durably records its ID. Adopt only the exact local refund + PI,
  // under the same lease fencing; never fall through to the legacy committer.
  if (ticketRefundIdHint && paymentIntentId) {
    const { data: pendingAttempt, error: pendingAttemptError } = await supabase
      .from("ticket_refund_attempts")
      .select("id,buyer_refund_id")
      .eq("refund_id", ticketRefundIdHint)
      .eq("payment_intent_id", paymentIntentId)
      .maybeSingle();
    if (pendingAttemptError) {
      throw new Error(
        `ticket refund adoption lookup failed: ${pendingAttemptError.message}`,
      );
    }
    if (pendingAttempt) {
      if (!pendingAttempt.buyer_refund_id) {
        const owner = crypto.randomUUID();
        const { data: claim, error: claimError } = await supabase.rpc(
          "issue_2097_claim_refund_attempt",
          { p_attempt_id: pendingAttempt.id, p_lease_owner: owner },
        );
        if (claimError) {
          throw new Error(
            `ticket refund adoption claim failed: ${claimError.message}`,
          );
        }
        if (claim?.claimed === true) {
          const { error: adoptError } = await supabase.rpc(
            "issue_2097_record_buyer_refund",
            {
              p_attempt_id: pendingAttempt.id,
              p_lease_owner: owner,
              p_lease_epoch: claim.lease_epoch,
              p_buyer_refund_id: refundId,
              p_buyer_refund_amount_text: String(amountCents),
            },
          );
          if (adoptError) {
            throw new Error(
              `ticket refund adoption failed: ${adoptError.message}`,
            );
          }
        }
      }
      return brandId;
    }
  }

  // Reconcile into public.refunds (UPSERT path + ticket void + status advance).
  // The RPC is SECURITY DEFINER service-role and handles both:
  //   - Match-existing-by-stripe_refund_id (idempotent webhook replay).
  //   - Match-existing-by-metadata.idempotency_key (race: in-app refund pending).
  //   - Create-new-succeeded (dashboard-initiated refund).
  const { error: commitError } = await supabase.rpc(
    "biz_refund_order_commit_from_webhook",
    {
      p_order_id: orderId,
      p_stripe_refund_id: refundId,
      p_amount_cents: amountCents,
      p_currency: currency,
      // #2097: an ordinary Refund has no authoritative application-fee
      // refunded amount. Dashboard-originated legacy reconciliation remains
      // unknown until Application Fee/Fee Refund evidence is resolved.
      p_application_fee_refunded_cents: null,
      p_idempotency_key_hint: idempotencyHint,
    },
  );

  if (commitError) {
    throw new Error(`refund webhook commit failed: ${commitError.message}`);
  }

  const { data: refundRecord, error: refundRecordError } = await supabase
    .from("refunds")
    .select("id,buyer_refund_status")
    .eq("stripe_refund_id", refundId)
    .maybeSingle();
  if (refundRecordError || !refundRecord?.id) {
    throw new Error(
      `refund webhook record lookup failed: ${
        refundRecordError?.message ?? "refund_record_missing"
      }`,
    );
  }
  if (refundRecord.buyer_refund_status === "failed") {
    recordOutcome({ status: "matched", reason: "provider_refund_failed" });
    return brandId;
  }
  const refundRecordId = String(refundRecord.id);

  // META-ORCH-1074 Sub-A: notify the brand that a refund was processed.
  // Recipients: owner + finance. Idempotent on refundId so webhook replays +
  // the refund.* event family (charge.refunded / refund.updated all hit this
  // handler) collapse to one row per recipient. Reads event title for the copy.
  // #4931 F-3: the copy, roles (owner + finance) and key now live in
  // fireRefundProcessedNotification, which Paystack refunds call too. It reads
  // the listing's kind so the notice opens the right dashboard (F-5). Never
  // throws; the key collapses replays to one row per recipient.
  await fireRefundProcessedNotification(supabase as never, {
    brandId,
    orderId,
    refundId,
    amountCents,
    currency,
  });

  // META-ORCH-1161 §7.x — NET-NEW buyer refund PUSH + in-app (+ SMS per the
  // buyer_refund_issued seed) routed through notify-dispatch v2. This is the SINGLE
  // refund chokepoint (in-app + dashboard refunds both reconcile here), idempotent
  // on refundId. The buyer EMAIL stays owned by ticket-confirmation-dispatch — the
  // helper passes contact=phone so the v2 email channel skips (no double-email).
  await fireBuyerOrderNotify(supabase as never, {
    categoryKey: "buyer_refund_issued",
    orderId,
    idempotencyKey: `buyer_refund_issued:${refundId}`,
    extraPayload: {
      amount_cents: amountCents,
      currency,
      refund_record_id: refundRecordId,
    },
  });

  if (stripeAccountId) {
    try {
      const { data: taxRows, error: taxLookupError } = await supabase
        .from("refunds")
        .select(
          "id, stripe_tax_transaction_id, orders!inner(stripe_tax_transaction_id)",
        )
        .eq("stripe_refund_id", refundId)
        .limit(1);
      if (taxLookupError) throw taxLookupError;
      const refundRow = taxRows?.[0] as
        | {
          id?: string;
          stripe_tax_transaction_id?: string | null;
          orders?:
            | { stripe_tax_transaction_id?: string | null }
            | Array<{ stripe_tax_transaction_id?: string | null }>;
        }
        | undefined;
      const joinedOrder = Array.isArray(refundRow?.orders)
        ? refundRow?.orders[0]
        : refundRow?.orders;
      const originalTaxTxId =
        typeof joinedOrder?.stripe_tax_transaction_id === "string"
          ? joinedOrder.stripe_tax_transaction_id
          : null;
      if (
        refundRow?.id && !refundRow.stripe_tax_transaction_id && originalTaxTxId
      ) {
        const stripeForTax = stripeTicketRefund();
        // @ts-ignore — Stripe SDK Tax namespace is runtime-provided.
        const reversal = await stripeForTax.tax.transactions.createReversal(
          {
            mode: "full",
            original_transaction: originalTaxTxId,
            reference: `mingla_refund:${refundRow.id}`,
          },
          {
            stripeAccount: stripeAccountId,
            idempotencyKey: `tax_reversal:${refundRow.id}`,
          },
        );
        await supabase
          .from("refunds")
          .update({
            stripe_tax_transaction_id: String(reversal.id),
            updated_at: new Date().toISOString(),
          })
          .eq("id", refundRow.id)
          .is("stripe_tax_transaction_id", null);
      }
    } catch (taxBackstopErr) {
      console.error(
        "[stripe-webhook] refund tax reversal backstop failed",
        taxBackstopErr instanceof Error
          ? taxBackstopErr.message
          : String(taxBackstopErr),
      );
    }
  }

  // Enqueue buyer notification only if this was a NEW (dashboard-initiated) refund.
  // The in-app refund-order edge function already enqueued one; we detect by checking
  // whether the refund row had a NULL stripe_refund_id before this call — but we
  // can't tell post-hoc. Simpler: idempotency_key on ticket_order_notifications
  // makes the enqueue safe. Use refund:<order>:<stripe_refund_id> — same key as
  // the edge function. ORCH-0788 dispatcher routes by template_key.
  const { data: orderDetail } = await supabase
    .from("orders")
    .select("event_id, buyer_email, currency")
    .eq("id", orderId)
    .maybeSingle();

  if (orderDetail?.buyer_email && orderDetail.buyer_email.length > 0) {
    await supabase.from("ticket_order_notifications").upsert(
      {
        order_id: orderId,
        event_id: orderDetail.event_id,
        channel: "email",
        recipient: orderDetail.buyer_email,
        status: "pending",
        idempotency_key: `refund:${orderId}:${refundId}`,
        attempt_count: 0,
        payload: {
          template_key: "buyer_refund_issued",
          amount_cents: amountCents,
          currency: String(orderDetail.currency ?? currency),
          reason: "Dashboard-initiated refund (Stripe)",
          is_full_refund: false,
          refund_record_id: refundRecordId,
          stripe_refund_id: refundId,
          source: "webhook_reconciliation",
        },
      },
      { onConflict: "idempotency_key" },
    );
    // ORCH-0788: inline-dispatch (inlined fetch instead of
    // dispatchTicketConfirmation import to avoid circular import — this
    // file lives in _shared/ and ticketCheckout.ts also lives in _shared/).
    // Failure is NON-FATAL — sweeper picks up retryable rows.
    const supaUrl = Deno.env.get("SUPABASE_URL");
    const supaKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (supaUrl && supaKey) {
      try {
        await fetch(`${supaUrl}/functions/v1/ticket-confirmation-dispatch`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${supaKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ orderId }),
        });
      } catch (err) {
        console.error(
          "[stripe-webhook] refund dispatch failed (non-fatal)",
          err,
        );
      }
    }
  }

  await writeAudit(supabase, {
    user_id: null,
    brand_id: brandId,
    event_id: null, // META-ORCH-1234: Stripe event id (event.id) is not a Mingla event uuid; lives in payment_webhook_events.stripe_event_id
    action: `stripe.${event.type}.reconciled`,
    target_type: "refund",
    target_id: refundId,
    after: refund,
  });

  return brandId;
}

async function handleApplicationFee(
  supabase: SupabaseClient,
  event: StripeWebhookEvent,
): Promise<string | null> {
  const fee = event.data.object;
  const feeId = objectString(fee, "id");
  if (!feeId) throw new Error(`${event.type} missing application_fee.id`);
  const stripeAccountId = objectString(fee, "account");
  const brandId = stripeAccountId
    ? await brandIdForStripeAccount(supabase, stripeAccountId)
    : null;
  const row = {
    stripe_application_fee_id: feeId,
    stripe_account_id: stripeAccountId,
    brand_id: brandId,
    amount_cents: Number(fee.amount ?? 0),
    currency: char3(fee.currency),
    refunded_amount_cents: Number(fee.amount_refunded ?? 0),
    refunded: fee.refunded === true,
    raw_payload: fee,
    updated_at: new Date().toISOString(),
  };
  const { error } = await supabase
    .from("mingla_revenue_log")
    .upsert(row, { onConflict: "stripe_application_fee_id" });
  if (error) {
    throw new Error(`mingla_revenue_log upsert failed: ${error.message}`);
  }

  await writeAudit(supabase, {
    user_id: null,
    brand_id: brandId,
    event_id: null, // META-ORCH-1234: Stripe event id (event.id) is not a Mingla event uuid; lives in payment_webhook_events.stripe_event_id
    action: `stripe_connect.${event.type}`,
    target_type: "application_fee",
    target_id: feeId,
    after: row,
  });
  return brandId;
}

async function handleApplicationFeeRefund(
  supabase: SupabaseClient,
  stripe: StripeClient,
  event: StripeWebhookEvent,
): Promise<string | null> {
  const feeRefund = event.data.object;
  const metadata = (feeRefund.metadata ?? {}) as Record<string, unknown>;
  const sourceRefundId = typeof metadata.source_refund_id === "string"
    ? metadata.source_refund_id
    : null;
  const feeRefundId = objectString(feeRefund, "id");
  const feeId = objectString(feeRefund, "fee") ??
    objectString(feeRefund, "application_fee");
  const amount = Number(feeRefund.amount ?? 0);
  if (!sourceRefundId) {
    if (!feeRefundId || !feeId) {
      throw new Error("application_fee_refund_identity_missing");
    }
    const { data: attempts, error: attemptError } = await supabase
      .from("ticket_refund_attempts")
      .select(
        "id,status,application_fee_id,application_fee_amount_text,baseline_fee_refund_ids,baseline_amount_refunded_text,currency,connected_account_id,charge_id",
      )
      .eq("application_fee_id", feeId)
      .in("status", ["pending_visibility", "awaiting_application_fee"]);
    if (attemptError) {
      throw new Error(
        `ticket fee attempt lookup failed:${attemptError.message}`,
      );
    }
    if (!attempts?.length) {
      throw new Error("application_fee_refund_source_identity_missing");
    }
    // orch-strict-grep-allow stripe-no-idempotency-key — signed-webhook recovery performs read-only evidence lookup.
    const fee = await stripe.applicationFees.retrieve(feeId);
    const rows = await listAllFeeRefunds(async (startingAfter) => {
      // orch-strict-grep-allow stripe-no-idempotency-key — signed-webhook recovery paginates read-only evidence.
      const page = await stripe.applicationFees.listRefunds(feeId, {
        limit: 100,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      });
      return {
        data: page.data.map((
          row: { id: string; fee: string; amount: number; currency: string },
        ) => ({
          id: String(row.id),
          fee: String(row.fee),
          amount: row.amount,
          currency: String(row.currency),
        })),
        has_more: page.has_more === true,
      };
    });
    const matches = attempts.map((attempt: any) => ({
      attempt,
      decision: classifyFeeRefundEvidence({
        applicationFeeId: feeId,
        currency: attempt.currency,
        originalFeeAmount: attempt.application_fee_amount_text,
        baselineAmountRefunded: attempt.baseline_amount_refunded_text,
        baselineIds: attempt.baseline_fee_refund_ids,
        afterAmountRefunded: fee.amount_refunded,
        afterRefunds: rows,
        listComplete: true,
      }),
    })).filter(({ decision }: any) =>
      decision.status === "succeeded_positive" &&
      decision.feeRefundId === feeRefundId
    );
    if (matches.length !== 1) {
      throw new Error("ticket_fee_refund_attempt_identity_conflict");
    }
    const { attempt, decision } = matches[0];
    if (decision.status !== "pending_visibility") {
      const leaseOwner = crypto.randomUUID();
      const { data: claim, error: claimError } = await supabase.rpc(
        "issue_2097_claim_refund_attempt",
        { p_attempt_id: attempt.id, p_lease_owner: leaseOwner },
      );
      if (claimError) {
        throw new Error(`ticket fee claim failed:${claimError.message}`);
      }
      if (claim?.claimed === true) {
        const { error: finalizeError } = await supabase.rpc(
          "issue_2097_finalize_refund_attempt",
          {
            p_attempt_id: attempt.id,
            p_lease_owner: leaseOwner,
            p_lease_epoch: claim.lease_epoch,
            p_status: decision.status,
            p_fee_refund_id: decision.feeRefundId,
            p_fee_refund_amount_text: decision.status === "succeeded_positive"
              ? decision.amountText
              : decision.observedAmountText,
            p_after_amount_refunded_text: String(fee.amount_refunded),
            p_stripe_event_id: event.id,
          },
        );
        if (finalizeError) {
          throw new Error(
            `ticket fee finalize failed:${finalizeError.message}`,
          );
        }
      }
    }
    return await brandIdForStripeAccount(
      supabase,
      attempt.connected_account_id,
    );
  }
  const { data: operation, error } = await supabase.from("source_refunds")
    .select(
      "id,brand_id,provider,currency,fee_reversal_required_cents,stripe_application_fee_id,active_fee_attempt_no",
    )
    .eq("id", sourceRefundId).eq("provider", "stripe").maybeSingle();
  if (error || !operation) throw new Error("source_refund_exact_match_missing");
  if (
    !feeRefundId ||
    feeId !== operation.stripe_application_fee_id ||
    amount !== operation.fee_reversal_required_cents
  ) {
    throw new Error("source_refund_fee_evidence_mismatch");
  }
  const status = objectString(feeRefund, "status") ?? "succeeded";
  const nextState = status === "succeeded"
    ? "processed"
    : status === "failed" || status === "canceled"
    ? "failed_terminal"
    : "provider_pending";
  const { error: transitionError } = await supabase.rpc(
    "record_source_refund_provider_event",
    {
      p_refund_id: sourceRefundId,
      p_leg_type: "application_fee_reversal",
      p_attempt_no: Number(operation.active_fee_attempt_no || 1),
      p_event_key: `stripe:${event.id}:application_fee_reversal`,
      p_provider_event_type: event.type,
      p_provider_event_id: event.id,
      p_next_state: nextState,
      p_amount_observed_cents: amount,
      p_provider_operation_id: feeRefundId,
      p_safe_reason_code: "stripe_verified_application_fee_refund_lifecycle",
    },
  );
  if (transitionError) {
    throw new Error(
      `source_refund_fee_event_commit_failed:${transitionError.message}`,
    );
  }
  return String(operation.brand_id);
}

async function handleTicketCheckoutPaymentIntent(
  supabase: SupabaseClient,
  event: StripeWebhookEvent,
): Promise<string | null> {
  const paymentIntent = event.data.object;
  const paymentIntentId = objectString(paymentIntent, "id");
  if (!paymentIntentId) {
    throw new Error(`${event.type} missing payment_intent.id`);
  }

  let { data: session, error: sessionError } = await supabase
    .from("ticket_checkout_sessions")
    .select(
      "id, brand_id, event_id, order_id, tax_amount_cents, tax_calculation_id, stripe_checkout_session_id, stripe_payment_intent_id, stripe_account_id, provider_flow, reversal_state, buyer_user_id",
    )
    .eq("stripe_payment_intent_id", paymentIntentId)
    .maybeSingle();
  if (sessionError) {
    throw new Error(
      `ticket checkout session lookup failed: ${sessionError.message}`,
    );
  }
  // ORCH-0790: web Checkout Sessions create the session row BEFORE the
  // PaymentIntent exists, so the initial lookup by PI id misses on the
  // first PI webhook. Fall back to the Mingla checkout session id
  // embedded in the PI metadata, and back-fill stripe_payment_intent_id
  // so subsequent webhooks short-circuit on the PI lookup.
  if (!session) {
    const piMetadata = paymentIntent.metadata as
      | Record<string, unknown>
      | undefined;
    const mingleCheckoutSessionId =
      typeof piMetadata?.mingla_checkout_session_id === "string"
        ? piMetadata.mingla_checkout_session_id
        : null;
    if (mingleCheckoutSessionId) {
      const fallback = await supabase
        .from("ticket_checkout_sessions")
        .select(
          "id, brand_id, event_id, order_id, tax_amount_cents, tax_calculation_id, stripe_checkout_session_id, stripe_payment_intent_id, stripe_account_id, provider_flow, reversal_state, buyer_user_id",
        )
        .eq("id", mingleCheckoutSessionId)
        .maybeSingle();
      if (fallback.error) {
        throw new Error(
          `ticket checkout session metadata lookup failed: ${fallback.error.message}`,
        );
      }
      if (fallback.data) {
        session = fallback.data;
      }
    }
  }
  if (!session) return null;

  if (event.type === "payment_intent.succeeded") {
    const paymentMethodTypes = Array.isArray(paymentIntent.payment_method_types)
      ? paymentIntent.payment_method_types
      : [];
    const methodType = typeof paymentMethodTypes[0] === "string"
      ? paymentMethodTypes[0]
      : objectString(paymentIntent, "payment_method");
    // ORCH-0869 Stage 1b: when the deposit PI metadata carries
    // mingla_installment_plan_root='true', pass the Stripe Customer + saved
    // PaymentMethod IDs through to the finalize RPC so the cron has what it
    // needs to charge installments off-session. Non-installment PIs leave
    // these params NULL/false and the legacy finalize path runs unchanged.
    const piMetadata =
      (paymentIntent.metadata as Record<string, unknown> | undefined) ?? {};
    const isInstallmentPlanRoot =
      piMetadata["mingla_installment_plan_root"] === "true";
    const stripeCustomerId = isInstallmentPlanRoot
      ? objectString(paymentIntent, "customer")
      : null;
    const savedPaymentMethodId = isInstallmentPlanRoot
      ? objectString(paymentIntent, "payment_method")
      : null;
    const observedAccount = typeof event.account === "string"
      ? event.account
      : objectString(session, "stripe_account_id");
    const observedChargeId = paymentIntentChargeId(paymentIntent);
    const hostedCheckoutId = objectString(
      session,
      "stripe_checkout_session_id",
    );
    // Issue #3872 (F3) — what the provider charged, recorded before finalize.
    let providerChargedCents: number | null = null;
    let providerTaxCents: number | null = null;
    if (hostedCheckoutId) {
      if (!observedAccount) {
        throw new Error("ticket hosted Stripe account missing");
      }
      const stripe = stripeTicketCheckout();
      // orch-strict-grep-allow stripe-no-idempotency-key — authenticated read-only relation proof
      const checkoutSession = await stripe.checkout.sessions.retrieve(
        hostedCheckoutId,
        { expand: ["payment_intent"] },
        { stripeAccount: observedAccount },
      );
      const hostedPi = typeof checkoutSession.payment_intent === "string"
        ? checkoutSession.payment_intent
        : checkoutSession.payment_intent?.id ?? null;
      if (hostedPi !== paymentIntentId) {
        const { error: captureError } = await supabase.rpc(
          "issue_2079_capture_ticket_paid_identity_attention",
          {
            p_checkout_session_id: session.id,
            p_observed_provider: "stripe",
            p_payment_reference: paymentIntentId,
            p_paystack_transaction_id: null,
            p_stripe_charge_id: observedChargeId,
            p_observed_account_reference: observedAccount,
            p_reason_code: "paid_provider_checkout_conflict",
          },
        );
        if (captureError) {
          throw new Error(
            `ticket paid identity capture failed: ${captureError.message}`,
          );
        }
        return session.brand_id as string | null;
      }
      const { error: persistError } = await supabase
        .from("ticket_checkout_sessions")
        .update({
          stripe_payment_intent_id: hostedPi,
          updated_at: new Date().toISOString(),
        })
        .eq("id", session.id)
        .is("stripe_payment_intent_id", null);
      if (persistError) {
        throw new Error(
          `ticket hosted Stripe PI persist failed: ${persistError.message}`,
        );
      }
      // The hosted line item is the pre-tax subtotal; Stripe's automatic tax
      // may add tax on top. amount_total is what the buyer paid.
      const hostedTotal = (checkoutSession as Record<string, unknown>)
        .amount_total;
      const hostedDetails = (checkoutSession as Record<string, unknown>)
        .total_details as Record<string, unknown> | null | undefined;
      providerChargedCents = typeof hostedTotal === "number"
        ? hostedTotal
        : null;
      providerTaxCents = typeof hostedDetails?.amount_tax === "number"
        ? hostedDetails.amount_tax as number
        : null;
    }
    // A checkout held only because an earlier signal lacked evidence (this
    // is where Stripe's own retry of this event lands) completes the sale
    // when this event proves it. `released` puts the session back in flight
    // for the ordinary verify + finalize below; any other answer keeps the
    // hold, and the same path continues to the refund.
    const providerAmount = stripePaymentIntentAmount(paymentIntent);
    await recordTicketProviderTotal(supabase, {
      checkoutSessionId: String(session.id),
      provider: "stripe",
      providerTotalCents: providerChargedCents ??
        providerAmount?.amountCents ?? null,
      providerTaxCents,
    });
    if (observedChargeId && observedAccount) {
      const card = await loadStripePaymentCard(() => {
        const stripe = stripeTicketCheckout();
        // orch-strict-grep-allow stripe-no-idempotency-key — read-only card-display retrieval
        return stripe.charges.retrieve(
          observedChargeId,
          {},
          { stripeAccount: observedAccount },
        );
      });
      if (card) {
        await recordTicketPaymentCard(supabase, {
          checkoutSessionId: String(session.id),
          card,
        });
      }
    }
    if (
      isEvidenceHoldCandidate(session) && providerAmount && observedChargeId
    ) {
      const release = await releaseTicketEvidenceHold(supabase, {
        checkoutSessionId: String(session.id),
        provider: "stripe",
        paymentReference: paymentIntentId,
        paystackTransactionId: null,
        stripeChargeId: observedChargeId,
        observedAccountReference: observedAccount,
        amountCents: providerAmount.amountCents,
        currency: providerAmount.currency,
      });
      if (release.outcome === "refund_kept") {
        console.warn(
          "[stripe-webhook] ticket payment hold kept",
          session.id,
          release.reason,
        );
      }
    }
    const { data: identityTruth, error: identityError } = await supabase.rpc(
      "issue_2079_verify_ticket_paid_identity",
      {
        p_checkout_session_id: session.id,
        p_provider: "stripe",
        p_payment_reference: paymentIntentId,
        p_paystack_transaction_id: null,
        p_stripe_charge_id: observedChargeId,
        p_observed_account_reference: observedAccount,
      },
    );
    if (identityError) {
      throw new Error(
        `ticket paid identity capture failed: ${identityError.message}`,
      );
    }
    if (identityTruth?.outcome !== "verified") {
      console.warn(
        "[stripe-webhook] ticket payment identity held for review",
        session.id,
      );
      return session.brand_id as string | null;
    }
    const { data: finalized, error: finalizeError } = await supabase.rpc(
      "biz_ticket_checkout_finalize",
      {
        p_checkout_session_id: session.id,
        p_stripe_payment_intent_id: paymentIntentId,
        p_stripe_charge_id: observedChargeId,
        p_stripe_payment_method_type: methodType,
        p_qr_token_pepper: qrTokenPepper(),
        p_stripe_customer_id_on_connected_account: stripeCustomerId,
        p_saved_payment_method_id: savedPaymentMethodId,
        p_installment_plan_root: isInstallmentPlanRoot,
      },
    );
    if (finalizeError) {
      throw new Error(
        `ticket checkout finalize failed: ${finalizeError.message}`,
      );
    }
    const finalizeOutcome = typeof (finalized as Record<string, unknown> | null)
        ?.outcome === "string"
      ? String((finalized as Record<string, unknown>).outcome)
      : null;
    if (finalizeOutcome === "paid_reversal_pending") {
      // Provider money succeeded after checkout authority closed. The DB has
      // durably minted the reversal; do not dispatch tickets, tax, conversion,
      // or ordinary purchase notifications for this bounded non-final state.
      console.warn(
        "[stripe-webhook] ticket payment entered paid_reversal_pending",
        session.id,
      );
      return session.brand_id as string | null;
    }
    const orderId =
      typeof (finalized as Record<string, unknown> | null)?.orderId === "string"
        ? String((finalized as Record<string, unknown>).orderId)
        : null;
    const taxCalculationId =
      typeof piMetadata.mingla_tax_calculation_id === "string"
        ? piMetadata.mingla_tax_calculation_id
        : (typeof session.tax_calculation_id === "string"
          ? session.tax_calculation_id
          : null);
    if (orderId && taxCalculationId) {
      const connectedAccountId = accountIdForEvent(event);
      if (connectedAccountId) {
        try {
          const stripeForTax = stripeTicketCheckout();
          // @ts-ignore — Stripe SDK Tax namespace is runtime-provided.
          const taxTx = await stripeForTax.tax.transactions
            .createFromCalculation(
              {
                calculation: taxCalculationId,
                reference: paymentIntentId,
                expand: ["line_items"],
              },
              {
                stripeAccount: connectedAccountId,
                idempotencyKey: paymentIntentId,
              },
            );
          await supabase
            .from("orders")
            .update({
              stripe_tax_transaction_id: String(taxTx.id),
              tax_amount_cents: Number(session.tax_amount_cents ?? 0),
              tax_calculation_id: taxCalculationId,
              tax_breakdown: (taxTx as Record<string, unknown>).line_items ??
                null,
              updated_at: new Date().toISOString(),
            })
            .eq("id", orderId);
        } catch (taxCommitErr) {
          console.error(
            "[stripe-webhook] tax.transactions.createFromCalculation failed",
            orderId,
            taxCommitErr instanceof Error
              ? taxCommitErr.message
              : String(taxCommitErr),
          );
        }
      }
    }
    if (orderId) {
      const url = Deno.env.get("SUPABASE_URL");
      const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      if (url && key) {
        await fetch(`${url}/functions/v1/ticket-confirmation-dispatch`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ orderId }),
        });
      }

      // META-ORCH-1074 Sub-A: fire business.order_paid (+ sold_out /
      // low_inventory) from the webhook race-winner. Idempotency-keyed on
      // orderId/eventId so the parallel ticket-checkout-confirm fire collapses
      // to one notification row per recipient. Non-fatal — never fails the
      // webhook. Reads the canonical order totals + ticket count.
      try {
        const brandId = session.brand_id as string | null;
        const eventId = session.event_id as string | null;
        if (brandId && eventId) {
          const { data: orderRow } = await supabase
            .from("orders")
            .select(
              "total_cents, currency, pricing_breakdown, stripe_application_fee_amount_cents",
            )
            .eq("id", orderId)
            .maybeSingle();
          const { count: ticketCount } = await supabase
            .from("tickets")
            .select("id", { count: "exact", head: true })
            .eq("order_id", orderId);
          await fireOrderFinalizeNotifications(supabase as never, {
            brandId,
            eventId,
            orderId,
            totalCents: Number(
              orderRow?.total_cents ?? paymentIntent.amount ?? 0,
            ),
            hostNetCents: storedHostNetCents(
              Number(orderRow?.total_cents ?? paymentIntent.amount ?? 0),
              orderRow?.pricing_breakdown,
              orderRow?.stripe_application_fee_amount_cents,
            ) ?? undefined,
            currency: (orderRow?.currency as string | null) ??
              (typeof paymentIntent.currency === "string"
                ? paymentIntent.currency
                : null),
            qty: ticketCount ?? 0,
          });
        }
      } catch (notifyErr) {
        console.warn(
          "[stripe-webhook] business order-finalize notify threw (non-fatal):",
          notifyErr instanceof Error ? notifyErr.message : String(notifyErr),
        );
      }
    }

    // ISSUE-865 WP-B — ad-conversion CAPI send (Meta/TikTok/Snap/Reddit),
    // deduped with the browser pixel on the shared event_id = orderId. Runs
    // ONLY after finalize committed the sale; idempotent (per-channel status
    // gate collapses the confirm-vs-webhook + replay double-fire) and FAIL-OPEN
    // — a CAPI failure NEVER blocks/reverses the purchase (RT-1). Belt-and-
    // suspenders try/catch: the helper already never throws.
    try {
      if (orderId) {
        // #4238 W1-5: event_time is when Stripe recorded the payment (the
        // event's created second), else the PaymentIntent's; never send time.
        const eventCreated = (event as { created?: unknown }).created;
        const piCreated = paymentIntent.created;
        const paidSeconds = typeof eventCreated === "number"
          ? eventCreated
          : typeof piCreated === "number"
          ? piCreated
          : NaN;
        // #4238 W4-1: a native (Explorer app) order posts af_purchase to
        // AppsFlyer from here; this function already holds the S2S secrets.
        await fireAdConversion(supabase as never, {
          orderId,
          surface: "web",
          eventTimeMs: Number.isFinite(paidSeconds) ? paidSeconds * 1000 : null,
        }, { postAppsFlyer: postAppsFlyerS2SEvent });
      }
    } catch (adConvErr) {
      console.warn(
        "[stripe-webhook] ad-conversion fire threw (non-fatal):",
        adConvErr instanceof Error ? adConvErr.message : String(adConvErr),
      );
    }

    // #3682 — signed-in buyer follows the brand (per-order claim + ON CONFLICT).
    try {
      await autoFollowBrandBestEffort(supabase as never, {
        userId: session.buyer_user_id as string | null,
        brandId: session.brand_id as string | null,
        source: "purchase",
        orderId,
      });
    } catch (followErr) {
      console.warn(
        "[stripe-webhook] auto-follow threw (non-fatal):",
        followErr instanceof Error ? followErr.message : String(followErr),
      );
    }

    // ORCH-0808 — the host's FIRST ticket sale, exactly once per brand
    // (brand_appsflyer_milestones). #4238 W3-5
    // (I-4238-FIRST-SALE-BOTH-PROVIDERS): one helper for Stripe and Paystack — true-first guard, the
    // AppsFlyer mingla_host_first_sale post (W6-2: plain values, never
    // revenue; this function holds the S2S secrets, so it posts now) and the
    // host_first_sale ad conversion. Never propagates failure to Stripe.
    try {
      const eventCreated = (event as { created?: unknown }).created;
      await fireHostFirstTicketSold(supabase as never, {
        brandId: session.brand_id as string | null,
        orderId,
        amountCents: Number(paymentIntent.amount ?? 0),
        currency: char3(paymentIntent.currency, "USD"),
        provider: "stripe",
        eventTimeMs: typeof eventCreated === "number" ? eventCreated * 1000 : null,
      }, { postAppsFlyer: postAppsFlyerS2SEvent });
    } catch (afError) {
      // Belt-and-suspenders: the helper already never throws.
      console.warn(
        "[stripe-webhook] host first-sale signal threw:",
        afError instanceof Error ? afError.message : String(afError),
      );
    }
  } else {
    await supabase
      .from("ticket_checkout_sessions")
      .update({
        status: "failed",
        updated_at: new Date().toISOString(),
        metadata: {
          stripe_webhook_event_id: event.id,
          stripe_event_type: event.type,
        },
      })
      .eq("id", session.id)
      .is("order_id", null);
  }

  return session.brand_id as string | null;
}

// ORCH-0790: handle Stripe Checkout Session completion for the web buyer
// flow. The Checkout Session carries our mingla_checkout_session_id in
// metadata, plus the id of the PaymentIntent Stripe created on the
// connected account. We back-fill stripe_payment_intent_id so the
// PaymentIntent.succeeded event (whichever order it arrives in) can
// resolve our session via the existing handler.
async function handleCheckoutSessionCompleted(
  supabase: SupabaseClient,
  event: StripeWebhookEvent,
): Promise<string | null> {
  const csObject = event.data.object;
  const paymentIntentId = objectString(csObject, "payment_intent");
  const metadata = csObject.metadata as Record<string, unknown> | undefined;
  const mingleCheckoutSessionId =
    typeof metadata?.mingla_checkout_session_id === "string"
      ? metadata.mingla_checkout_session_id
      : null;
  if (!mingleCheckoutSessionId) {
    console.warn(
      "[stripe-webhook] checkout.session.completed missing mingla metadata",
      objectString(csObject, "id"),
    );
    return null;
  }
  const { data: session, error: lookupError } = await supabase
    .from("ticket_checkout_sessions")
    .select("id, brand_id")
    .eq("id", mingleCheckoutSessionId)
    .maybeSingle();
  if (lookupError) {
    throw new Error(
      `checkout.session.completed session lookup failed: ${lookupError.message}`,
    );
  }
  if (!session) return null;
  if (paymentIntentId) {
    await supabase
      .from("ticket_checkout_sessions")
      .update({
        stripe_payment_intent_id: paymentIntentId,
        updated_at: new Date().toISOString(),
      })
      .eq("id", session.id)
      .is("stripe_payment_intent_id", null);
  }

  // ORCH-0804 / I-PROPOSED-BF — persist Stripe Tax data on the order row.
  // session.total_details.amount_tax + session.tax_calculation are
  // Checkout-Session-only fields (NOT on the PaymentIntent), so this is the
  // only webhook handler that can extract them. The orders row is INSERTed
  // by biz_ticket_checkout_finalize RPC (called from
  // handleTicketCheckoutPaymentIntent on payment_intent.succeeded). In
  // typical Stripe event ordering, payment_intent.succeeded fires BEFORE
  // checkout.session.completed, so the order row exists when we get here
  // and the UPDATE-by-payment-intent-id succeeds. If session.completed
  // arrives first (rare race), the UPDATE matches 0 rows and tax data is
  // lost on the orders row — known limitation queued as ORCH-0804-B
  // hardening (persist tax to ticket_checkout_sessions too + have the
  // finalize RPC copy from there).
  if (paymentIntentId) {
    const totalDetails = csObject.total_details as
      | Record<string, unknown>
      | undefined;
    const taxAmountCents = Number(totalDetails?.amount_tax ?? 0);
    const taxCalculationRef = csObject.tax_calculation;
    const taxCalculationId = typeof taxCalculationRef === "string"
      ? taxCalculationRef
      : null;
    if (taxAmountCents > 0 || taxCalculationId !== null) {
      const { error: taxUpdateError } = await supabase
        .from("orders")
        .update({
          tax_amount_cents: taxAmountCents,
          tax_calculation_id: taxCalculationId,
          updated_at: new Date().toISOString(),
        })
        .eq("stripe_payment_intent_id", paymentIntentId);
      if (taxUpdateError) {
        // Non-fatal: log + continue. Tax data can be reconciled later via
        // Stripe Dashboard. Better to surface the brand_id than fail the
        // whole webhook on a tax-persist error.
        console.warn(
          "[stripe-webhook] orders tax UPDATE failed",
          taxUpdateError.message,
          paymentIntentId,
        );
      }
    }
  }

  return session.brand_id as string | null;
}

export async function routeStripeEvent(
  supabase: SupabaseClient,
  stripe: StripeClient,
  event: StripeWebhookEvent,
  gigDeps: Partial<GigStripeWebhookDeps> = {},
): Promise<RouteStripeEventResult> {
  let brandId: string | null = null;
  let gigMismatchReason: GigMismatchReason | undefined;
  const refundRouting: { outcome?: OrderRefundWebhookOutcome } = {};

  switch (event.type) {
    case "account.updated":
      brandId = await syncAccount(supabase, event.data.object, event.id);
      // ORCH-1054: same account.updated event may be a PARTNER account (keyed
      // by partner_stripe_connect_accounts.stripe_account_id) rather than a
      // brand account. syncPartnerAccountFromEvent is a no-op if the account
      // id does not match a partner row. Populates external_account_currencies
      // which closes the ORCH-1052 currency-match invite gate.
      try {
        await syncPartnerAccountFromEvent(supabase, event.data.object);
      } catch (partnerSyncErr) {
        console.error(
          "[stripe-webhook] partner account sync failed (non-fatal)",
          partnerSyncErr instanceof Error
            ? partnerSyncErr.message
            : String(partnerSyncErr),
        );
      }
      try {
        await syncPayeeStripeAccount(supabase, event.data.object);
      } catch (payeeSyncErr) {
        console.error(
          "[stripe-webhook] payee account sync failed (non-fatal)",
          payeeSyncErr instanceof Error
            ? payeeSyncErr.message
            : String(payeeSyncErr),
        );
      }
      break;
    case "account.application.deauthorized":
      brandId = await handleDeauthorized(supabase, event);
      break;
    case "account.external_account.created":
    case "account.external_account.updated":
    case "account.external_account.deleted":
      brandId = await handleExternalAccount(supabase, event);
      break;
    case "capability.updated":
    case "person.created":
    case "person.updated":
    case "person.deleted": {
      const stripeAccountId = accountIdForEvent(event);
      if (stripeAccountId) {
        brandId = await refreshAccountById(
          supabase,
          stripe,
          stripeAccountId,
          event.id,
        );
      }
      break;
    }
    case "payout.created":
    case "payout.paid":
    case "payout.failed":
    case "payout.canceled":
      brandId = await handlePayout(supabase, event);
      break;
    case "transfer.reversed":
      await handlePayeeStripeTransferReversed(supabase, event.data.object);
      break;
    // ORCH-0787: unified refund event family
    case "charge.refund.updated":
    case "charge.refunded":
    case "refund.created":
    case "refund.updated":
    case "refund.failed":
      brandId = await handleRefundEvent(supabase, event, (outcome) => {
        refundRouting.outcome = outcome;
      });
      if (
        event.type !== "charge.refunded" && event.type !== "refund.failed" &&
        refundRouting.outcome?.reason !== "provider_refund_failed"
      ) {
        try {
          await handlePayeeStripeRefund(supabase, stripe, event.data.object);
        } catch (payeeReversalErr) {
          console.error(
            "[stripe-webhook] payee reversal (refund) failed after refund commit",
            payeeReversalErr instanceof Error
              ? payeeReversalErr.message
              : String(payeeReversalErr),
          );
        }
      }
      // ORCH-1054: refund → reverse partner split (TransferReversal if
      // already transferred; mark reversed_pending otherwise). Only
      // charge.refunded carries the application_fee on the charge object;
      // the refund.* family also fires but we only need one trip through
      // the reversal RPC per application_fee_id, and the RPC is idempotent.
      if (event.type === "charge.refunded") {
        try {
          await handleChargeReversal(supabase, stripe, event, "refund");
        } catch (reversalErr) {
          console.error(
            "[stripe-webhook] partner reversal (refund) failed",
            reversalErr instanceof Error
              ? reversalErr.message
              : String(reversalErr),
          );
          // Rethrow so Stripe redelivers the webhook and we retry.
          throw reversalErr;
        }
      }
      break;
    // ORCH-1054: charge.succeeded → partner split fan-out.
    case "charge.succeeded":
      brandId = (await handleChargeSucceeded(supabase, stripe, event)).brandId;
      break;
    case "application_fee.created":
    case "application_fee.refunded":
      brandId = await handleApplicationFee(supabase, event);
      // Issue #3645: the fee id only exists from here on for direct charges
      // (charge.succeeded carries application_fee: null), so the payout
      // partner outcome is recorded now. Throws a retryable error while the
      // ticket order is not finalized yet, so Stripe redelivers.
      if (event.type === "application_fee.created") {
        const outcome = await handleApplicationFeeCreated(supabase, event);
        brandId = brandId ?? outcome.brandId;
      }
      break;
    case "application_fee.refund.updated":
      brandId = await handleApplicationFeeRefund(supabase, stripe, event);
      break;
    case "payment_intent.succeeded":
    case "payment_intent.payment_failed":
    case "payment_intent.canceled":
      if (isStayStripePaymentEvent(event)) {
        brandId = await handleStayStripePaymentEvent(supabase, event);
        break;
      }
      // Issue #4271 — a Tap to Pay door sale (backstop for a lost `complete`).
      if (isDoorTapStripeEvent(event)) {
        brandId = await handleDoorTapStripeEvent(supabase, event);
        break;
      }
      // Issue #1790 — a venue menu order. Handles succeeded (finalize + fee
      // snapshot, idempotent) AND failed/canceled (mark the pending row failed,
      // so the guest's status card can say honestly that nothing was charged).
      if (isVenueOrderStripeEvent(event)) {
        brandId = await handleVenueOrderStripeEvent(supabase, event);
        break;
      }
      // ORCH-1291 [rsvp-chip-in]: a voluntary RSVP contribution is discriminated
      // by metadata.mingla_purpose='rsvp_contribution' and finalized via the
      // contribution RPC (NO order/ticket). Checked FIRST so the ticket path is
      // never entered for a gift (SC-10). Only succeeded finalizes; failed/
      // canceled contribution PIs are a no-op (the pending row is left as-is /
      // was marked failed by the create fn).
      if (isRsvpContributionEvent(event)) {
        if (event.type === "payment_intent.succeeded") {
          brandId = await handleRsvpContributionEvent(supabase, event);
        }
        break;
      }
      // toward #3697 Wave 7c — platform Ads credit top-up (before ticket fallthrough).
      {
        const piObj = event.data?.object as {
          metadata?: Record<string, string> | null;
          id?: string;
          status?: string;
          amount?: number;
          currency?: string;
        } | undefined;
        if (piObj && isAdCreditTopUpStripeObject(piObj)) {
          if (event.type === "payment_intent.succeeded") {
            const applied = await applyAdCreditTopUpFromPaymentIntent(
              supabase,
              piObj,
            );
            if (!applied.applied) {
              throw new Error(
                `ad_credit_top_up_apply_failed:${applied.detail ?? "unknown"}`,
              );
            }
            brandId = applied.brandId;
          }
          break;
        }
      }
      // Issue #4402 — a creator-hire hold or top-up (platform PaymentIntent).
      if (isGigStripeEvent(event)) {
        gigMismatchReason = (await handleGigStripeEvent(supabase, event, gigDeps))
          .gigMismatchReason;
        break;
      }
      // ORCH-0869 [Tr3 Installment Payments]: discriminate by metadata.
      // Installment PIs (created by process-scheduled-installments cron) carry
      // `mingla_installment_id` in metadata. Route to installment handlers
      // instead of the ticket-checkout finalize path.
      if (isInstallmentPaymentIntentEvent(event)) {
        if (event.type === "payment_intent.succeeded") {
          brandId = await handleInstallmentPaymentSucceeded(supabase, event);
        } else if (event.type === "payment_intent.payment_failed") {
          brandId = await handleInstallmentPaymentFailed(supabase, event);
        }
        // payment_intent.canceled for installment PIs: no-op (Tr3 doesn't cancel
        // installment PIs; cancellation is operator-driven via plan cancellation
        // which writes status='cancelled' directly on the ledger row).
      } else {
        // Issue #4271 — a declined card on a door code tells the host. The
        // code stays open: the guest can try again on the same page.
        if (event.type === "payment_intent.payment_failed") {
          await recordDoorCodeDecline(supabase, event);
        }
        brandId = await handleTicketCheckoutPaymentIntent(supabase, event);
      }
      break;
    // ORCH-0790: web Stripe Checkout Session completion. Records the
    // PaymentIntent id against our session so payment_intent.succeeded
    // (whichever order it arrives in) can finalise tickets via the
    // existing handler. Idempotent: re-running this event is a no-op.
    case "checkout.session.completed":
      // ORCH-1291 — a contribution's hosted Checkout completion finalizes the
      // contribution row (idempotent with the payment_intent.succeeded finalize).
      if (isRsvpContributionEvent(event)) {
        brandId = await handleRsvpContributionEvent(supabase, event);
        break;
      }
      // Issue #1790 — the buyer-web venue order completes on the hosted page.
      // Idempotent with the payment_intent.succeeded finalize (whichever wins
      // the race, the second is a no-op early return inside the RPC).
      if (isVenueOrderStripeEvent(event)) {
        brandId = await handleVenueOrderStripeEvent(supabase, event);
        break;
      }
      // toward #3697 Wave 7c — Ads credit Checkout: do NOT credit here.
      // checkout.session.completed is not proof the PI succeeded (async methods).
      // Credit applies only on payment_intent.succeeded (above) or client apply.
      if (
        isAdCreditTopUpStripeObject(
          event.data?.object as {
            metadata?: Record<string, string> | null;
          } | undefined,
        )
      ) {
        break;
      }
      brandId = await handleCheckoutSessionCompleted(supabase, event);
      break;
    case "charge.dispute.created":
    case "charge.dispute.updated":
    case "charge.dispute.closed":
      {
        const stayBrandId = await handleStayStripeDispute(supabase, event);
        brandId = await handleChargeDispute(supabase, event);
        if (stayBrandId) brandId = stayBrandId;
      }
      try {
        await handlePayeeStripeDisputeLoss(
          supabase,
          stripe,
          event.data.object,
        );
      } catch (payeeReversalErr) {
        console.error(
          "[stripe-webhook] payee reversal (dispute) failed after dispute commit",
          payeeReversalErr instanceof Error
            ? payeeReversalErr.message
            : String(payeeReversalErr),
        );
      }
      // ORCH-1054: dispute → reverse partner split (TransferReversal if
      // already transferred; mark reversed_pending otherwise). Only fire
      // on dispute.created; updated/closed don't change the partner-share
      // outcome (the reversal is idempotent in either case).
      if (event.type === "charge.dispute.created") {
        try {
          await handleChargeReversal(supabase, stripe, event, "dispute");
        } catch (reversalErr) {
          console.error(
            "[stripe-webhook] partner reversal (dispute) failed",
            reversalErr instanceof Error
              ? reversalErr.message
              : String(reversalErr),
          );
          throw reversalErr;
        }
      }
      break;
    default:
      await writeAudit(supabase, {
        user_id: null,
        brand_id: null,
        event_id: null, // META-ORCH-1234: Stripe event id (event.id) is not a Mingla event uuid; lives in payment_webhook_events.stripe_event_id
        action: "stripe_connect.webhook_unhandled",
        target_type: "stripe_webhook_event",
        target_id: event.id,
        after: { type: event.type },
      });
      break;
  }

  return {
    processed: true,
    eventType: event.type,
    brandId,
    ...(gigMismatchReason ? { gigMismatchReason } : {}),
    ...(refundRouting.outcome ? { refundOutcome: refundRouting.outcome } : {}),
  };
}
