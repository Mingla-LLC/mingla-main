import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { logError, wrapEdgeHandler } from "../_shared/structuredLog.ts";
import { fireBuyerPurchaseConfirmationPush } from "../_shared/businessNotifyTriggers.ts";
// ISSUE-865 WP-B — post-finalize ad-conversion hook (idempotent + fail-open).
// persistAttributionClickId (WP-C, P2-1): the DECOUPLED, fail-open threading
// write — attribution capture is never on the fatal checkout-creation path.
import {
  fireAdCheckoutStart,
  fireAdConversion,
  persistCheckoutAdContext,
  persistCheckoutSurface,
} from "../_shared/adConversionFire.ts";
// #3682 — auto-follow brand after signed-in free reservation (fail-open).
import { autoFollowBrandBestEffort } from "../_shared/autoFollowBrand.ts";
import { STRIPE_API_VERSION, stripeTicketCheckout } from "../_shared/stripe.ts";
import { resolvePublishableKey } from "../_shared/stripeMode.ts";
import { getPaymentMethodTypes } from "../_shared/stripePaymentMethods.ts";
// ORCH-0869 [Tr3 Installment Payments] — separate-line import so the
// ORCH-0849 R-2 regex (single-symbol braces) keeps matching above.
import { getInstallmentPaymentMethodTypes } from "../_shared/stripePaymentMethods.ts";
import {
  cancelPaymentIntentIfClientAvailable,
  checkoutIdempotencyKey,
  classifyStripeCheckoutSessionCreateFailure,
  classifyStripePaymentIntentCreateFailure,
  dispatchTicketConfirmation,
  jsonResponse,
  normalizePhoneE164,
  qrTokenPepper,
  randomBuyerStatusToken,
  serviceClient,
  sha256Hex,
  ticketCorsHeaders,
  userIdFromAuthHeader,
} from "../_shared/ticketCheckout.ts";
import {
  buildQueuedEnvelope,
  buildWaitlistOfferedEnvelope,
  computeGettingOne,
  estimatedWaitSeconds,
  parseQueueContract,
} from "../_shared/ticketQueueV1.ts";
import {
  type CheckoutV2Line,
  isCheckoutAttemptId,
  TICKET_CHECKOUT_CONTRACT_VERSION,
} from "../../../packages/offering-rendering/ticketCheckoutContract.ts";
import {
  canonicalCheckoutV2FingerprintInput,
  checkoutV2IdempotencyKey,
  normalizeCheckoutV2ServerLines,
} from "../../../packages/offering-rendering/ticketCheckoutServerContract.ts";
import {
  computeMultiLineInstallmentPlan,
  type InstallmentTemplate,
  MultiLineInstallmentError,
} from "../_shared/installments/computeMultiLineInstallmentPlan.ts";
// ORCH-1006 [Universal all-in pricing engine] — shared money engine.
// Slice 2 wires in the full engine: the gross-up (computeBuyerSubtotal), the
// canonical breakdown assembler (buildPricingBreakdown), the region→behaviour
// map (taxBehaviorForRegion), and the service-fee default (MINGLA_SERVICE_FEE_BPS).
// The engine is the SINGLE owner of the all-in math (Constitution #2); this
// edge function never hand-rolls tax/fee arithmetic.
import {
  buildPricingBreakdown,
  type ComputeAllInInput,
  computeBuyerSubtotal,
  computeConfigVat,
  inclusiveVatDivisorForRegion,
  MINGLA_SERVICE_FEE_BPS,
  type PricingBreakdown,
  type PricingRegion,
  type PricingSwitches,
  type TaxBasis,
  taxBehaviorForRegion,
} from "../_shared/allInPricingEngine.ts";
// META-ORCH-1076 [Paystack Africa] — provider routing + the Paystack
// transaction client (additive; the Stripe arm below is byte-for-byte
// unchanged and never imports these). The Paystack arm activates ONLY when
// resolveProviderRouting(...).provider === "paystack".
import {
  paystackChannelsForCountry,
  resolveProviderRouting,
} from "../_shared/paymentProvider.ts";
import {
  paystackInitializeTransaction,
  paystackVerifyTransaction,
} from "../_shared/paystack.ts";
import { resolvePaystackTicketReturn } from "../_shared/paystackTicketReturnVerify.ts";
import {
  parseSupersedeRequest,
  type SupersedeDeps,
  supersedeHeldCheckout,
  supersedeOpenBuyerCheckouts,
} from "./supersedeCheckout.ts";
import { planV2SchemaAvailable } from "../_shared/installments/planV2Schema.ts";
// Issue #3872 — explicit order totals written from the breakdown whose total is
// the provider amount, on every path (hosted, native, Paystack, free).
import {
  freeCheckoutBreakdown,
  hostedCheckoutBreakdown,
  persistTicketSessionMoneyTruth,
  withDiscounts,
} from "../_shared/orderMoneyTruth.ts";
import { normaliseDiscountCode } from "../_shared/discountEngine.ts";
import {
  applicationFeeWithReferralShare,
  emptyReferrerResolution,
  referralShareForPayment,
  type ReferrerResolution,
  resolveReferrerFromSupabase,
} from "../_shared/attribution.ts";
import { buildBuyerConfirmationPayload } from "../_shared/buyerConfirmationPayload.ts";
import {
  checkoutUnavailableResponse,
  claimTicketProviderAttempt,
  commitTicketProviderAttempt,
  markTicketProviderUnknown,
  type TicketAttemptClaim,
} from "../_shared/checkoutSaleTruth.ts";
import { PRODUCTION_BUSINESS_WEB_ORIGIN } from "../_shared/businessWebOrigin.ts";
// Issue #2101 [named-buyer checkout] — the ONE edge adapter for the sole
// database decision owner. Enforced BEFORE any session, capacity, provider or
// free-ticket work, and re-decided inside the database on every value-moving
// path so a direct Edge/RPC call cannot bypass it.
import {
  ticketCheckoutAccessDecision,
  ticketCheckoutAccessDenial,
  ticketCheckoutAccessDenialFromDbMessage,
} from "../_shared/ticketCheckoutAccess.ts";
// #1178 [ng-split-removal] — pure Paystack split-field gate (co-located so it is
// unit-testable without importing this serve()-on-load entry).
import { paystackTicketSplitFields } from "./ngPaystackSplit.ts";
import {
  REPLAY_EXTRAS_COLUMNS,
  replayedSessionExtras,
} from "./replayedSessionExtras.ts";
import {
  brandFormRefusal,
  checkoutFormPayload,
  isCheckoutBrandFormRefusal,
  isCheckFunctionMissing,
  outcomeOf,
  reportBrandFormCheckFailOpen,
  parseCheckoutBrandForm,
  releaseUnpaidSession,
  stashBrandFormOrRelease,
} from "./brandFormCheckout.ts";
// Issue #3645 — each later Paystack payment priced at checkout by the deposit's
// engine, shown to the buyer, persisted on the session and charged unchanged.
import {
  computePaystackInstallmentCharges,
  installmentChargePlanJson,
  installmentChargeScheduleEnvelope,
  type PaystackInstallmentCharge,
  PaystackInstallmentPricingError,
  scheduledInstallmentsFrom,
} from "../_shared/installments/paystackInstallmentPricing.ts";
// #3645 — event_type → buyer-web surface path (trip / experience / event),
// shared by the Paystack callback_url and the Stripe success/cancel URLs.
// #4238 W1-5: moved to _shared so the server ad events build the same
// checkout URL (event_source_url) from one owner.
import { buyerWebSurfacePath } from "../_shared/buyerWebSurfacePath.ts";
import { capacityEventDateIdFromError } from "./capacityEventDateId.ts";
import { expectedSessionLineQuantity } from "./checkoutSessionLines.ts";
import { resolveSitesAttributionPepper } from "../_shared/sitesSecurity.ts";
import {
  hashTicketLinkToken,
  resolveOfferingInviteTokenPepper,
  TICKET_LINK_TOKEN,
} from "../_shared/ticketLinkToken.ts";
import {
  checkoutSelectionUsesTripInstallments,
  TRIP_INSTALLMENT_CAPABILITY_UNAVAILABLE,
} from "../../../packages/offering-rendering/tripInstallmentCapability.ts";
import { resolveIntakeUploadSessionId } from "./intakeUploadSession.ts";
import {
  addOnsRideContractPlan,
  checkoutQuotePlanChoice,
  parseTripPlanV2ContractPlan,
  tierRowsCarryPlanV2,
  type TripPlanV2ContractPlan,
} from "./tripPlanV2Contract.ts";
import { formatMoneyCents } from "../_shared/stripeEdgeAuth.ts";
import {
  addOnLineDescriptions,
  hostedLineDescription,
  paystackAddOnCustomFields,
} from "./addOnLineDescriptions.ts";
// issue #4557 — the hosted line names the ticket and the event.
import { eventTitleFromRow, hostedLineItemName } from "./hostedLineItemName.ts";
// Issue #4271 — door pay code: the guest pays a host-made code on their phone.
import {
  doorChargeMatchesCode,
  type DoorPayCheckoutContext,
  doorPayStripeUrls,
  doorStripeExpiresAt,
  isDoorCheckoutRequest,
  linkDoorPaySession,
  resolveDoorPayCheckout,
} from "./doorPayCheckout.ts";
import { doorPayReturnUrl } from "../_shared/doorPay.ts";
// Issue #4624 item 5a — capped-discount holds cover the payment window.
import { normaliseBasketLines } from "./basketLines.ts";
import { linkUnfinishedCheckout } from "./unfinishedLink.ts";
import {
  cappedDiscountPageEndsMs,
  discountPageExpiresAtSec,
  extendCappedDiscountHold,
  NO_DISCOUNT_HOLD,
  sessionHasCappedDiscount,
} from "./discountHold.ts";
// Issue #3645 (bundle C) — a discounted charge under the provider minimum.
import {
  CHECKOUT_BELOW_PROVIDER_MINIMUM,
  logTicketFloorRefusal,
  sessionHasNoProviderLink,
  ticketCreateProviderMinimum,
  ticketFloorChargeCents,
  type TicketFloorPricingRow,
  ticketProviderMinimum,
} from "./providerFloor.ts";
import {
  PAYOUT_HOLD_UNREADABLE_ERROR,
  PAYOUT_HOLD_UNREADABLE_STATUS,
  payoutHoldStampFromRead,
} from "../_shared/payoutHoldStamp.ts";
import {
  assertVatCountryResolved,
  BRAND_SETUP_INCOMPLETE,
  vatCountryMissing,
} from "../_shared/vatCountryGuard.ts";

const CHECKOUT_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * #4656 — a lookup failure is logged with its Postgres code; the raw Postgres
 * message never reaches the buyer. Response codes are unchanged.
 */
function logLookupFailure(
  message: string,
  error: { message?: string; code?: string } | null,
): void {
  logError(message, String(error?.message ?? "unknown"), {
    fn: "ticket-checkout-create",
    pg_code: typeof error?.code === "string" ? error.code : null,
  });
}

async function siteAttributionDigest(value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(resolveSitesAttributionPepper()).buffer,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)),
  );
  return Array.from(signed)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function checkoutClientIp(req: Request): string | null {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim() || null;
  return req.headers.get("cf-connecting-ip") ?? req.headers.get("x-real-ip");
}

function scheduleCheckoutAdStart(promise: Promise<unknown>): void {
  const runtime = (globalThis as unknown as {
    EdgeRuntime?: { waitUntil: (work: Promise<unknown>) => void };
  }).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(promise);
  else void promise;
}

async function persistSiteAttributionToken(
  // deno-lint-ignore no-explicit-any
  client: any,
  checkoutSessionId: string,
  value: unknown,
): Promise<void> {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) return;
  try {
    const { error } = await client.from("ticket_checkout_sessions").update({
      site_attribution_token_digest: await siteAttributionDigest(value),
    }).eq("id", checkoutSessionId).is("order_id", null)
      .is("site_attribution_token_digest", null);
    if (error) {
      console.error(
        "[ticket-checkout-create] site attribution binding skipped",
      );
    }
  } catch {
    // Attribution never changes checkout availability or payment correctness.
    console.error("[ticket-checkout-create] site attribution binding skipped");
  }
}

/**
 * issue #2579 — fire-and-forget refusal telemetry.
 *
 * `raiseToken` is NOT resolved here. issue #2579: this file used to carry its
 * own nineteen-token list and collapse anything outside it to `unknown_token`
 * BEFORE calling the RPC — which meant the RPC's own sixty-seven-token allowlist
 * was unreachable on the only path that matters, and a real past-event refusal
 * arrived already destroyed. Two allowlists is one more than the number of
 * places a fact can live and stay true.
 *
 * The raw message goes to the RPC and the RPC does the matching: exact first
 * (an edge refusal sends a bare token), then longest-first embedded match (a
 * Postgres error arrives with the token inside it). Anything unrecognised is
 * still KEPT as `unknown_token` rather than dropped, which is the property that
 * made every gap in this system findable.
 */

/** Narrow enough for qty/tier helpers; avoids Record index-signature fights
 * with CheckoutV2Line / CheckoutLine interface shapes under deno check. */
type CheckoutLineFields = {
  ticketTypeId?: unknown;
  quantity?: unknown;
};

const firstTicketTypeId = (
  lines: ReadonlyArray<CheckoutLineFields>,
): string | null => {
  for (const line of lines) {
    const id = line?.ticketTypeId;
    if (typeof id === "string" && id.length > 0) return id;
  }
  return null;
};

const totalRequestedQuantity = (
  lines: ReadonlyArray<CheckoutLineFields>,
): number | null => {
  let total = 0;
  let saw = false;
  for (const line of lines) {
    const q = Number(line?.quantity);
    if (Number.isFinite(q)) {
      total += q;
      saw = true;
    }
  }
  return saw ? total : null;
};

/**
 * #2947 slice 3 — idempotent waitlist enrollment (sold-out / released hold).
 * Honours waitlist_enabled; returns null when the tier is ineligible.
 */
const enrollWaitlistOffer = async (
  // deno-lint-ignore no-explicit-any
  client: any,
  args: {
    eventId: string;
    ticketTypeId: string;
    email: string | null;
    phone: string | null;
    name: string | null;
    qty: number;
    source: "buyer_web" | "buyer_app";
  },
): Promise<
  { waitlistEntryId: string; positionInWaitlist: number } | null
> => {
  const { data: eligible } = await client
    .from("ticket_types")
    .select("id")
    .eq("id", args.ticketTypeId)
    .eq("event_id", args.eventId)
    .eq("waitlist_enabled", true)
    .is("deleted_at", null)
    .maybeSingle();
  if (!eligible) return null;

  const { data: wlInserted, error: wlErr } = await client
    .from("waitlist_entries")
    .insert({
      event_id: args.eventId,
      ticket_type_id: args.ticketTypeId,
      email: args.email,
      phone: args.phone,
      name: args.name,
      qty_requested: args.qty,
      status: "waiting",
      source: args.source,
      consent_at: new Date().toISOString(),
    })
    .select("id, created_at")
    .maybeSingle();

  let waitlistEntryId: string | null = typeof wlInserted?.id === "string"
    ? wlInserted.id
    : null;
  let createdAt: string | null = typeof wlInserted?.created_at === "string"
    ? wlInserted.created_at
    : null;

  if (wlErr?.code === "23505" || (!wlInserted && wlErr === null)) {
    let q = client
      .from("waitlist_entries")
      .select("id, created_at")
      .eq("ticket_type_id", args.ticketTypeId)
      .in("status", ["waiting", "invited"])
      .limit(1);
    if (args.email) q = q.ilike("email", args.email);
    else if (args.phone) q = q.eq("phone", args.phone);
    const { data: existing } = await q.maybeSingle();
    waitlistEntryId = typeof existing?.id === "string" ? existing.id : null;
    createdAt = typeof existing?.created_at === "string"
      ? existing.created_at
      : null;
  } else if (wlErr) {
    console.error("[ticket-checkout-create] waitlist insert failed", wlErr);
    return null;
  }

  if (!waitlistEntryId || !createdAt) return null;

  const { count: aheadCount } = await client
    .from("waitlist_entries")
    .select("id", { count: "exact", head: true })
    .eq("ticket_type_id", args.ticketTypeId)
    .in("status", ["waiting", "invited"])
    .lt("created_at", createdAt);

  return {
    waitlistEntryId,
    positionInWaitlist: (aheadCount ?? 0) + 1,
  };
};

const recordCheckoutRefusal = async (
  // deno-lint-ignore no-explicit-any
  client: any,
  input: {
    eventId: string;
    ticketTypeId: string | null;
    message: string | undefined;
    quantity: number | null;
    surface: string;
    phoneE164: string | null;
    email: string | null;
  },
): Promise<void> => {
  // issue #2579 — BOUNDED, so the caller can safely `await` this.
  //
  // Awaiting is what finally made the log record at all: `waitUntil` did NOT
  // hold the isolate open here — six real refusals at the deployed endpoint
  // produced zero rows, and the platform logs showed a fresh isolate booted and
  // shut down per request without ever opening an HTTP call. But an unbounded
  // await would let a slow database turn a refusal into a hang, which is what
  // fire-and-forget was protecting against. A short race keeps BOTH: the write
  // reliably lands, and a refusal is never delayed beyond this budget.
  //
  // `ReturnType<typeof setTimeout>`, not `number`: local Deno resolves this to
  // the web global, CI resolves it through the Supabase types to Node's
  // `Timeout`. Hard-coding `number` type-checks on one and not the other.
  const TIMEOUT_MS = 1_500;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // issue #2579 — INSPECT THE RESULT. supabase-js `.rpc()` DOES NOT THROW on
    // a database error: it RESOLVES with `{ data, error }`. Awaiting it and
    // discarding the value therefore succeeds no matter what happened, and the
    // `catch` below can never run.
    //
    // That is the whole reason four fixes in a row failed to make this log
    // record. Every one of them was correct about something — the allowlist WAS
    // incomplete, the edge WAS collapsing the token, the write WAS abandoned at
    // the response — and every one of them was verified against a call that
    // reported success while the row was being rejected. Adding a `console.error`
    // to the catch produced NOTHING, which is what finally proved the error was
    // never an exception at all.
    const outcome = await Promise.race([
      client.rpc("issue_2579_record_checkout_refusal", {
        p_event_id: input.eventId.length > 0 ? input.eventId : null,
        p_ticket_type_id: input.ticketTypeId,
        // RAW. The RPC owns the allowlist; see the note above.
        p_raise_token: input.message ?? null,
        p_quantity_requested: input.quantity,
        p_surface: input.surface,
        // FULL E.164 in; the RPC stores the dial code only. Extraction lives
        // there because the migration's probe runs in CI and a new edge test
        // file would run in no lane.
        p_buyer_phone_e164: input.phoneE164,
        p_buyer_email: input.email,
      }),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), TIMEOUT_MS);
      }),
    ]);
    const rpcError = (outcome as { error?: unknown } | undefined)?.error;
    if (rpcError) {
      console.error(
        "[ticket-checkout-create] refusal log REJECTED by the database",
        { token: input.message, surface: input.surface, rpcError },
      );
    }
  } catch (error) {
    // issue #2579 — SWALLOWED, BUT NEVER SILENT.
    //
    // The refusal never turns into a failed checkout: that property is
    // non-negotiable and is why this catch exists at all. But the ORIGINAL
    // catch also said nothing, and that is how a telemetry system that had
    // recorded NOTHING for its entire life still looked healthy. Three
    // successive fixes were reasoned out from indirect evidence — platform
    // logs that disagreed with each other between queries — because the one
    // component that knew exactly what went wrong was refusing to say.
    //
    // A swallowed error is a decision not to fail. It is not a decision not to
    // tell anyone.
    console.error(
      "[ticket-checkout-create] refusal log write failed",
      { token: input.message, surface: input.surface, error },
    );
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

/**
 * issue #2579 — the ONE place a refusal leaves this function.
 *
 * The first cut of this recorded only refusals raised by the session RPC. Fired
 * at the deployed endpoint with a past event, it logged NOTHING: that refusal
 * exits at `event_no_active_dates`, one of TWENTY-FIVE early returns that never
 * reach the RPC. A log that covers one class of refusal while reading as
 * complete is the defect this issue exists to fix, wearing a new hat.
 *
 * So refusals go out through here. Same response, byte for byte — `jsonResponse`
 * is untouched and still shared by 94 other functions — with the recording
 * attached on the way past. A future author adding a refusal writes `refuse(…)`
 * and is logged automatically; the alternative was hand-maintaining 25 call
 * sites, which is the treadmill this codebase keeps tripping over.
 *
 * Fire-and-forget, exactly as before: never awaited, errors swallowed. A
 * telemetry fault must never become a buyer's failed checkout.
 */

type CheckoutLine = {
  ticketTypeId: string;
  quantity: number;
  /** issue #3281 PR10 — optional per-date quantities. */
  byDate?: Record<string, number>;
};

/** issue #3281 — the database's extras refusals, returned by these names. */
const EXTRAS_REFUSALS = [
  "extras_invalid",
  "extra_not_available",
  "extra_quantity_above_max",
  "extra_not_on_chosen_days",
  "extra_capacity_exceeded",
  "extras_need_paid_ticket",
  "extras_not_on_installments",
] as const;
/**
 * issue #4522 — the database's v2 trip-plan refusals, returned by these names.
 * `installment_plan_unavailable` here means the booking date only allows paying
 * in full (the client refreshes its quote); the others are stale-client inputs.
 */
const PLAN_V2_REFUSALS = [
  "installment_plan_unavailable",
  "addon_payment_mode_invalid",
  "payment_plan_v2_unavailable",
] as const;
type CheckoutMode = "create" | "preview" | "quote";
// ORCH-1006 Slice 2 (SPEC §B.6): the BuyerAddress type + parseBuyerAddress +
// validateBuyerAddress are REMOVED. Tax is sourced at the VENUE (SPEC §B.1),
// never the buyer — the buyer never types an address in the native flow. The
// tax basis is events.venue_tax_address from resolve_event_pricing_inputs.
// (The web hosted-Checkout path collects the address on Stripe's hosted page
// via automatic_tax and never used these helpers — removal is native-only.)
type TaxCalculationSummary = {
  id: string;
  amount_total: number;
  tax_breakdown: unknown[];
};
type TaxLineItem = {
  ticketTypeId: string;
  ticketName: string;
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
};
type StripeTaxFailure = {
  error: "tax_calculation_failed" | "tax_country_unsupported";
  detail: string;
  httpStatus: number;
};
type PaymentPlanChoice = "auto" | "full" | "installments";
// ORCH-0839-B (2026-05-14): widened to include "mobile-web" for the
// mingla-business mobile hosted-Checkout pivot. "web" continues to emit
// https://… success_url/cancel_url; "mobile-web" emits the
// mingla-business://checkout/return custom-scheme deep link the native app
// intercepts via expo-web-browser.openAuthSessionAsync. "native" remains
// for backward compat with older mingla-business builds (PaymentIntent
// path below). Decision-gate probe (2026-05-14) confirmed Stripe accepts
// the custom scheme — see Mingla_Artifacts/reports/IMPLEMENTATION_ORCH-
// 0839-B_STRIPE_HOSTED_CHECKOUT_PIVOT.md §3.
type CheckoutSurface = "native" | "web" | "mobile-web";

function isCheckoutLine(value: unknown): value is CheckoutLine {
  const row = value as Partial<CheckoutLine> & { byDate?: unknown };
  if (
    typeof row.ticketTypeId !== "string" ||
    row.ticketTypeId.length === 0 ||
    !Number.isInteger(row.quantity) ||
    Number(row.quantity) <= 0
  ) {
    return false;
  }
  if (row.byDate === undefined) return true;
  if (row.byDate === null || typeof row.byDate !== "object" ||
    Array.isArray(row.byDate)) {
    return false;
  }
  for (const [key, qty] of Object.entries(row.byDate as Record<string, unknown>)) {
    if (typeof key !== "string" || key.length === 0) return false;
    if (!Number.isInteger(qty) || Number(qty) < 0) return false;
  }
  return true;
}

function optionalTrimmed(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

// ORCH-1006 Slice 2 (SPEC §B.6): parseBuyerAddress / validateBuyerAddress
// DELETED — the native flow no longer captures or validates a buyer address.
// Tax is venue-sourced (events.venue_tax_address). See the type comment above.

function classifyStripeTaxCalculationFailure(err: unknown): StripeTaxFailure {
  const record = err as
    | {
      code?: unknown;
      type?: unknown;
      param?: unknown;
      message?: unknown;
      raw?: {
        code?: unknown;
        type?: unknown;
        param?: unknown;
        message?: unknown;
      };
    }
    | null
    | undefined;
  const code = String(record?.code ?? record?.raw?.code ?? "").toLowerCase();
  const type = String(record?.type ?? record?.raw?.type ?? "").toLowerCase();
  const param = String(record?.param ?? record?.raw?.param ?? "").toLowerCase();
  const detail = record?.message ?? record?.raw?.message;
  const message = typeof detail === "string" ? detail : String(err);
  const normalized = `${code} ${type} ${param} ${message}`.toLowerCase();
  if (
    normalized.includes("country_unsupported") ||
    normalized.includes("unsupported country") ||
    normalized.includes("country is not supported") ||
    (param.includes("country") && normalized.includes("not supported"))
  ) {
    return {
      error: "tax_country_unsupported",
      detail: message,
      httpStatus: 422,
    };
  }
  return { error: "tax_calculation_failed", detail: message, httpStatus: 502 };
}

function normalizeTaxLineItemsForCurrentCharge(input: {
  lineItems: TaxLineItem[];
  isInstallmentPlan: boolean;
  totalCents: number;
}): TaxLineItem[] {
  const sum = input.lineItems.reduce(
    (total, line) => total + line.totalCents,
    0,
  );
  if (
    !input.isInstallmentPlan ||
    input.totalCents <= 0 ||
    sum === input.totalCents
  ) {
    return input.lineItems;
  }
  return [{
    ticketTypeId: "installment-deposit",
    ticketName: "Installment deposit",
    quantity: 1,
    unitPriceCents: input.totalCents,
    totalCents: input.totalCents,
  }];
}

// ORCH-0880 [Tr5 Traveler Intake Forms] — answer-empty predicate. Mirror of
// `intakeSchemaService.isAnswerEmpty` in `mingla-business/src/services/`.
// Per Constitution #13 (exclusion consistency) the answer-empty rule MUST
// behave identically in DB (validate_trip_intake_schema) + client validator +
// edge fn (this) so all 3 layers agree on what "missing required answer"
// means.
function isIntakeAnswerEmpty(type: string, answer: unknown): boolean {
  if (answer === undefined || answer === null) return true;
  switch (type) {
    case "short_text":
    case "long_text":
    case "single_choice":
    case "date":
    case "number":
      return typeof answer !== "string" || answer.trim().length === 0;
    case "multi_choice":
      return !Array.isArray(answer) || answer.length === 0;
    case "file_upload":
      return !Array.isArray(answer) || answer.length === 0;
    default:
      return true;
  }
}

/**
 * #4238 P1-1: where post-response ad work runs. On the edge runtime it is
 * handed to `EdgeRuntime.waitUntil` (the same injectable global seam as
 * scheduleCheckoutAdStart), so the buyer's response is never delayed. With no
 * runtime to hold the work (Deno tests, a local `deno serve`), the returned
 * promise is awaited by the handler, so the work is neither cut off nor left
 * running after the request has been answered. Kept off
 * TicketCheckoutCreateDeps, whose three members the #1929 contract pins.
 */
export function scheduleAdWorkDefault(
  work: Promise<unknown>,
): Promise<void> | void {
  const runtime = (globalThis as unknown as {
    EdgeRuntime?: { waitUntil: (work: Promise<unknown>) => void };
  }).EdgeRuntime;
  if (runtime?.waitUntil) {
    runtime.waitUntil(work);
    return;
  }
  return work.then(() => undefined, () => undefined);
}

export interface TicketCheckoutCreateDeps {
  userIdFromAuthHeader: typeof userIdFromAuthHeader;
  serviceClient: typeof serviceClient;
  paystackInitializeTransaction: typeof paystackInitializeTransaction;
}

const defaultDeps: TicketCheckoutCreateDeps = {
  userIdFromAuthHeader,
  serviceClient,
  paystackInitializeTransaction,
};

/**
 * issue #2670 — the real emitter, kept reachable under a second name.
 *
 * The handler below SHADOWS `jsonResponse` with a recording version. Shadowing
 * rather than editing call sites is deliberate: five of those sites are pinned
 * by CI gates as literal source text, and a guard that silently stops matching
 * is worse than the bug it watches for. Every exit records; not one call site
 * changes a character.
 */
const emitJsonResponse = jsonResponse;

export const createTicketCheckoutCreateHandler = (
  deps: TicketCheckoutCreateDeps = defaultDeps,
): (req: Request) => Promise<Response> =>
  wrapEdgeHandler("ticket-checkout-create", async (req) => {
    // issue #2670 — RECORD EVERY REFUSAL, AT THE ONE PLACE THEY ALL LEAVE.
    //
    // #2579 made the log record, and it recorded 6 of 51 exits. The other 45
    // returned in silence — including `bookings_closed`, `intake_form_required`,
    // `pricing_config_unavailable` and every payment-rail failure. Read that log
    // and you would conclude the problem is event dates, because event dates was
    // one of the few things it could see. A partial log that reads as complete is
    // worse than no log.
    //
    // The fix is NOT a recorder at 45 call sites. That is the treadmill this
    // issue already fell off three times with its allowlist, and it would go
    // stale the first time someone adds exit 52. Instead `jsonResponse` is
    // shadowed for the whole handler body: every existing `return jsonResponse(
    // { error: ... }, 4xx)` now records on its way out, no call site is edited,
    // and a new exit written next year is covered the day it is written.
    //
    // Mutable bag rather than a closure over the `const`s below, because the
    // first two exits (`method_not_allowed`, `invalid_json`) run BEFORE those
    // bindings exist and reading them there would throw. The bag is always
    // initialised; the values fill in as they become known.
    const refusal: {
      // deno-lint-ignore no-explicit-any
      client: any;
      eventId: string;
      lines: Record<string, unknown>[];
      surface: string;
      phoneE164: string | null;
      email: string | null;
    } = {
      client: null,
      eventId: "",
      lines: [],
      surface: "unknown",
      phoneE164: null,
      email: null,
    };

    const jsonResponse = async (
      body: Record<string, unknown>,
      status = 200,
    ): Promise<Response> => {
      const token = typeof body.error === "string" ? body.error : null;
      // NOT lazily constructed. #1929 requires an invalid request to die BEFORE
      // the service client, the auth bootstrap or any network object exists, and
      // its adversarial test asserts exactly that. Building a client here to log
      // `method_not_allowed` would have broken a security boundary to record two
      // reasons that are malformed requests rather than buyers being turned away.
      // So those two exits stay unrecorded, deliberately and by name.
      if (token !== null && status >= 400 && refusal.client !== null) {
        try {
          await recordCheckoutRefusal(refusal.client, {
            eventId: refusal.eventId,
            ticketTypeId: firstTicketTypeId(refusal.lines),
            message: token,
            quantity: totalRequestedQuantity(refusal.lines),
            surface: refusal.surface,
            phoneE164: refusal.phoneE164,
            email: refusal.email,
          });
        } catch (error) {
          console.error(
            "[ticket-checkout-create] refusal recording skipped",
            { token, error },
          );
        }
      }
      return emitJsonResponse(body, status);
    };

    // The three-dependency factory is the established import-safe provider
    // harness. Its injected Paystack adapter owns the provider boundary during
    // unit tests; production always uses the database claim/commit authority.
    const productionProviderAuthority = deps.paystackInitializeTransaction ===
      defaultDeps.paystackInitializeTransaction;
    if (req.method === "OPTIONS") {
      return new Response("ok", { headers: ticketCorsHeaders });
    }
    if (req.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed" }, 405);
    }

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400);
    }

    // Issue #4271 — a door pay code replaces the basket with the code's lines
    // (the server priced them when the host made the code) and forces web.
    let doorPay: DoorPayCheckoutContext | null = null;
    if (isDoorCheckoutRequest(body)) {
      const resolvedDoor = await resolveDoorPayCheckout(
        deps.serviceClient(),
        body,
      );
      if (!resolvedDoor.ok) {
        return jsonResponse(resolvedDoor.body, resolvedDoor.status);
      }
      doorPay = resolvedDoor.door;
      body = resolvedDoor.body;
    }

    // Issue #3827 — the bearer token is optional for every existing checkout,
    // but when supplied it must be the exact short opaque shape. It is hashed
    // before the database call and is never logged or persisted.
    const ticketLinkToken = body.ticketLinkToken === undefined
      ? null
      : typeof body.ticketLinkToken === "string" &&
          TICKET_LINK_TOKEN.test(body.ticketLinkToken)
      ? body.ticketLinkToken
      : "invalid";
    if (ticketLinkToken === "invalid") {
      return jsonResponse({ error: "ticket_link_invalid" }, 400);
    }

    // issue #2579 — hoisted from below the validation block. Every refusal from
    // here down is a BUYER being turned away, and each one is now recorded; the
    // recorder needs a client, so the client has to exist before the first of
    // them rather than eighty lines later. Construction only — no I/O, no
    // behaviour change to anything downstream, which still uses this same
    // binding.
    const supabase = deps.serviceClient();
    refusal.client = supabase;
    const eventId = typeof body.eventId === "string" ? body.eventId : "";
    refusal.eventId = eventId;
    // ORCH-0839-B: three-way discriminator. Unknown values fall through to
    // "native" to preserve backward compat with older mingla-business builds
    // that send no surface field (older builds: omitted → "native").
    const surface: CheckoutSurface = body.surface === "web"
      ? "web"
      : body.surface === "mobile-web"
      ? "mobile-web"
      : "native";
    refusal.surface = surface;
    const buyer = (body.buyer ?? {}) as Record<string, unknown>;
    const buyerName = typeof buyer.name === "string" ? buyer.name.trim() : "";
    const buyerEmail = typeof buyer.email === "string"
      ? buyer.email.trim().toLowerCase()
      : "";
    const buyerPhoneE164 = normalizePhoneE164(buyer.phone);
    refusal.phoneE164 = buyerPhoneE164;
    refusal.email = buyerEmail;
    const marketingOptIn = buyer.marketingOptIn === true;
    // ORCH-1006 Slice 2 (SPEC §B.6): no buyer-address parse. Tax is venue-sourced.
    // issue #2579 — what is known about this attempt when it is refused.
    // Read lazily by `refuse`, so a refusal late in the function carries more
    // than one raised early. Deliberately a getter bundle rather than a
    // snapshot: taking a copy here would record `surface` as "unknown" on every
    // refusal after it, which is the shape of a log that looks populated and
    // answers nothing.
    const requestedContractVersion = body.checkoutContractVersion;
    if (
      requestedContractVersion !== undefined &&
      requestedContractVersion !== TICKET_CHECKOUT_CONTRACT_VERSION
    ) {
      return jsonResponse({ error: "checkout_contract_version_invalid" }, 400);
    }
    const isCheckoutV2 = requestedContractVersion ===
      TICKET_CHECKOUT_CONTRACT_VERSION;
    // #4514 wave 5 — the brand form fields (capability marker + answers). A
    // door sale is exempt (C9): its body is rebuilt from the code and never
    // carries them, and the check below is skipped for it by name.
    const parsedBrandForm = parseCheckoutBrandForm(body);
    if (isCheckoutBrandFormRefusal(parsedBrandForm)) {
      return jsonResponse(parsedBrandForm.body, parsedBrandForm.status);
    }
    let checkoutAttemptId: string | null = null;
    let checkoutV2Lines: CheckoutV2Line[] | null = null;
    if (isCheckoutV2) {
      if (body.payment_plan_choice !== undefined) {
        return jsonResponse({ error: "checkout_scalar_plan_forbidden" }, 400);
      }
      if (!isCheckoutAttemptId(body.checkoutAttemptId)) {
        return jsonResponse({ error: "checkout_attempt_invalid" }, 400);
      }
      const parsedLines = normalizeCheckoutV2ServerLines(body.lines);
      if (!parsedLines.ok) {
        return jsonResponse({ error: parsedLines.error }, 400);
      }
      if (body.purchaseTermsAccepted !== true) {
        return jsonResponse({ error: "purchase_terms_required" }, 400);
      }
      checkoutAttemptId = body.checkoutAttemptId;
      checkoutV2Lines = parsedLines.lines;
    }
    // Issue #4624 — normalise basket lines: one line per ticket type, merged
    // when the copies differ only in quantity, refused when they can't be.
    // Checkout v2's parser already refuses repeats.
    const basket = normaliseBasketLines(
      Array.isArray(body.lines) ? body.lines.filter(isCheckoutLine) : [],
    );
    if (!basket.ok) {
      return jsonResponse({ error: basket.error }, 400);
    }
    const lines = checkoutV2Lines ?? basket.lines;
    // Refusal telemetry stores opaque JSON rows; cast at the boundary so
    // typed CheckoutV2Line / CheckoutLine arrays type-check under deno check.
    refusal.lines = lines as Record<string, unknown>[];

    // #2879 / #2947 slice 3 — opt-in waiting room. Absent queueContract ⇒ today's
    // behaviour exactly (never emit kind queued / waitlist_offered).
    const queueParse = parseQueueContract(body);
    if (!queueParse.ok) {
      return jsonResponse({ error: queueParse.error }, 400);
    }
    // SPEC: persist sha256hex(raw token) only — never the raw device secret.
    const queueOptIn = queueParse.optedIn === true;
    const queueDeviceTokenHash = queueParse.optedIn
      ? await sha256Hex(queueParse.rawDeviceToken)
      : null;
    // Multi-tier carts stay on the quiet path even if a client sent the
    // contract: rejecting them would break previously valid purchases on
    // unarmed events. Queue engagement is single-tier only (#2947).
    let queueEngaged = false;
    if (queueOptIn) {
      const distinctTiers = new Set(
        lines
          .map((line) =>
            typeof line.ticketTypeId === "string" ? line.ticketTypeId : ""
          )
          .filter((id) => id.length > 0),
      );
      if (distinctTiers.size === 1) {
        const queueTierId = [...distinctTiers][0]!;
        const { data: engagedData, error: engagedErr } = await supabase.rpc(
          "issue_2947_queue_engaged",
          { p_ticket_type_id: queueTierId },
        );
        if (engagedErr) {
          console.error(
            "[ticket-checkout-create] issue_2947_queue_engaged failed",
            engagedErr,
          );
          return jsonResponse({ error: "checkout_session_failed" }, 409);
        }
        queueEngaged = engagedData === true;
      }
    }

    // issue #2694 — hoisted out of the #2150 branch. TWO possession checks now
    // read it: that branch, and the replay arm after finalize. One derivation,
    // one source of truth — two copies would be two things to keep in step, and
    // the one that drifted would be a disclosure gate that stopped matching.
    const presentedStatusToken = typeof body.buyerStatusToken === "string"
      ? body.buyerStatusToken.trim()
      : "";
    const presentedStatusTokenHash = presentedStatusToken.length > 0
      ? await sha256Hex(presentedStatusToken)
      : "";

    // issue #2579 — THE ONE PLACE A REFUSAL LEAVES THIS FUNCTION.
    //
    // The first cut recorded only refusals raised by the session RPC. Fired at
    // the deployed endpoint with a past event, it logged NOTHING: that refusal
    // exits at `event_no_active_dates`, one of twenty-five early returns that
    // never reach the RPC. A log covering one class of refusal while reading as
    // complete is the defect this issue exists to fix, wearing a new hat.
    //
    // Same response as before, byte for byte — `jsonResponse` is untouched and
    // still shared by 94 other functions — with the recording attached on the
    // way past. A future author writes `refuse(...)` and is logged for free;
    // hand-maintaining 25 call sites is the treadmill this repo keeps tripping
    // over.
    //
    // A closure, not a module function, so it reads the LIVE bindings: a
    // refusal late in the function carries more context than one raised early,
    // without threading a context object through eighty lines.
    //
    // Fire-and-forget, unchanged: never awaited, errors swallowed. Telemetry
    // must never turn a refusal into a failed checkout.
    const refuse = async (
      body: { error: string; [k: string]: unknown },
      status: number,
    ): Promise<Response> => {
      // issue #2670 — recording moved OUT of here and into the shadowed
      // `jsonResponse` above, which every exit goes through. This helper now
      // adds nothing but is kept so its seventeen call sites stay byte-identical
      // to what the CI gates and the #2579 regression test already pin.
      return await jsonResponse(body, status);
    };
    const mode: CheckoutMode = body.mode === "preview"
      ? "preview"
      : body.mode === "quote"
      ? "quote"
      : "create";
    const quoteMode = mode === "quote" || mode === "preview";
    let discountCode: string | null = null;
    if (body.discountCode !== undefined && body.discountCode !== null) {
      if (
        typeof body.discountCode !== "string" ||
        body.discountCode.length > 32
      ) {
        return jsonResponse(
          { error: "invalid_request", detail: "discount_code_invalid" },
          400,
        );
      }
      try {
        discountCode = normaliseDiscountCode(body.discountCode);
      } catch {
        return jsonResponse(
          { error: "invalid_request", detail: "discount_code_invalid" },
          400,
        );
      }
    }
    const quoteDigest = typeof body.quoteDigest === "string" &&
        /^[0-9a-f]{32}$/.test(body.quoteDigest)
      ? body.quoteDigest
      : null;
    const quoteListDigest = typeof body.quoteListDigest === "string"
      ? body.quoteListDigest
      : null;
    if (
      body.visitorKey !== undefined && body.visitorKey !== null &&
      (typeof body.visitorKey !== "string" ||
        !/^[0-9a-f]{64}$/i.test(body.visitorKey))
    ) {
      return jsonResponse(
        { error: "invalid_request", detail: "visitor_key_invalid" },
        400,
      );
    }
    const visitorKey = typeof body.visitorKey === "string"
      ? body.visitorKey.toLowerCase()
      : null;
    // ORCH-1072: OPTIONAL chosen experience occurrence (event_dates.id). When a
    // recurring/multi-date experience is booked, the consumer Book sheet sends the
    // picked date here so the order records WHICH occurrence was booked. Validated
    // below (future + belongs to this event); persisted to the PI + order metadata.
    // When ABSENT, every downstream branch is byte-identical to today — events,
    // trips, and one-off experiences are completely unaffected (no behavior change).
    const eventDateId = typeof body.eventDateId === "string" &&
        body.eventDateId.length > 0
      ? body.eventDateId
      : null;
    // issue #3281 — optional open-daily start (ISO). Shape-checked here; the
    // RPC owns meaning (window / grid / past / required-when-flagged). Absent
    // => byte-identical to today for every slots / legacy / pre-OTA client.
    const bookedStartRaw = typeof body.bookedStartAt === "string"
      ? body.bookedStartAt.trim()
      : "";
    let bookedStartAt: string | null = null;
    if (bookedStartRaw.length > 0) {
      const parsed = Date.parse(bookedStartRaw);
      if (Number.isNaN(parsed)) {
        return refuse({ error: "booked_start_invalid" }, 422);
      }
      bookedStartAt = new Date(parsed).toISOString();
    }
    // issue #3281 R2 — block hire end + group party size (optional; legacy NULL).
    const bookedEndRaw = typeof body.bookedEndAt === "string"
      ? body.bookedEndAt.trim()
      : "";
    let bookedEndAt: string | null = null;
    if (bookedEndRaw.length > 0) {
      const parsedEnd = Date.parse(bookedEndRaw);
      if (Number.isNaN(parsedEnd)) {
        return refuse({ error: "booked_length_invalid" }, 422);
      }
      bookedEndAt = new Date(parsedEnd).toISOString();
    }
    const partySizeRaw = body.partySize;
    let partySize: number | null = null;
    if (typeof partySizeRaw === "number" && Number.isFinite(partySizeRaw)) {
      partySize = Math.trunc(partySizeRaw);
    } else if (
      typeof partySizeRaw === "string" && partySizeRaw.trim().length > 0
    ) {
      const n = Number.parseInt(partySizeRaw.trim(), 10);
      if (!Number.isFinite(n)) {
        return refuse({ error: "booked_party_invalid" }, 422);
      }
      partySize = n;
    }
    // issue #2160 [multi-day multi-select] — the SET of days the guest chose,
    // as a sibling of `lines` rather than a per-line field (SPEC amendment §1).
    // De-duplicated here; ORDERED and validated server-side below. Absent or
    // empty => every downstream branch is byte-identical to today, which is
    // what every single-date event, experience, trip and RSVP sends.
    const eventDateIds: string[] = Array.isArray(body.eventDateIds)
      ? Array.from(
        new Set(
          body.eventDateIds.filter(
            (value): value is string =>
              typeof value === "string" && value.length > 0,
          ),
        ),
      )
      : [];
    const clientTaxCalculationId = typeof body.taxCalculationId === "string" &&
        body.taxCalculationId.length > 0
      ? body.taxCalculationId
      : null;
    let paymentPlanChoice: PaymentPlanChoice = "auto";
    if (isCheckoutV2) paymentPlanChoice = "full";
    if (!isCheckoutV2 && body.payment_plan_choice !== undefined) {
      if (
        body.payment_plan_choice !== "full" &&
        body.payment_plan_choice !== "installments"
      ) {
        {
          return jsonResponse({ error: "payment_plan_choice_invalid" }, 400);
        }
      }
      paymentPlanChoice = body.payment_plan_choice;
    }
    // issue #4522 — how add-ons on a v2 trip plan are paid ("today" joins the
    // deposit, "spread" rides the plan rows). Inert while the server switch is
    // off. It rides the cart lines (`addonPaymentMode`) so no RPC signature
    // changes; absent => every RPC call below is byte-identical to today.
    let addonPaymentMode: "today" | "spread" | null = null;
    if (body.addonPaymentMode !== undefined && body.addonPaymentMode !== null) {
      if (
        body.addonPaymentMode !== "today" && body.addonPaymentMode !== "spread"
      ) {
        return jsonResponse({ error: "addon_payment_mode_invalid" }, 400);
      }
      addonPaymentMode = body.addonPaymentMode;
    }
    // The quote and the session RPCs read the choice from the lines; every
    // other use of `lines` (idempotency, intake, capability) is unchanged.
    const rpcLines = addonPaymentMode === null
      ? lines
      : lines.map((line) => ({ ...line, addonPaymentMode }));

    if (!eventId) return refuse({ error: "event_id_required" }, 400);
    // #4656 — a malformed id is named before any lookup can raise 22P02.
    if (
      !CHECKOUT_UUID_PATTERN.test(eventId) ||
      (eventDateId !== null && !CHECKOUT_UUID_PATTERN.test(eventDateId))
    ) {
      return refuse({ error: "invalid_event_id" }, 400);
    }
    if (buyerName.length < 2) {
      return refuse({ error: "buyer_name_required" }, 400);
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyerEmail)) {
      return refuse({ error: "buyer_email_invalid" }, 400);
    }
    if (buyerPhoneE164 === null) {
      return refuse({ error: "buyer_phone_required" }, 400);
    }
    if (lines.length === 0) {
      return refuse({ error: "ticket_lines_required" }, 400);
    }
    // ORCH-1006 Slice 2 (SPEC §B.6): native create/preview no longer gate on a
    // buyer address. The address-required + address-invalid gates are DELETED —
    // tax is sourced at the venue, so the buyer never supplies an address.

    const userId = await deps.userIdFromAuthHeader(req);

    // ── Issue #2101 [named-buyer checkout] — the FIRST authority. It runs for
    // every surface (web, mobile-web, native) BEFORE the event-date read, the
    // capacity/pricing work, the session RPC, the provider call and the
    // free-ticket path, so a denied request produces ZERO checkout session,
    // attempt, ticket, outbox, Stripe, Paystack or free-entitlement effect.
    //
    // The ONLY identity input is `userId`, derived from the bearer token by
    // `userIdFromAuthHeader`. Nothing in `body` may supply buyer authority: the
    // typed buyer name/email/phone above are contact fields for the receipt and
    // are never consulted here.
    //
    // Default is unchanged: an event with no policy row, or mode
    // 'unrestricted', returns `allowed_unrestricted` and this block is a no-op.
    let accessDecision: Awaited<
      ReturnType<typeof ticketCheckoutAccessDecision>
    >;
    try {
      accessDecision = await ticketCheckoutAccessDecision(supabase, {
        eventId,
        buyerUserId: userId,
      });
    } catch (accessError) {
      // Fail CLOSED — never read a transport failure as "unrestricted".
      console.error(
        "[ticket-checkout-create] issue-2101 access decision unavailable",
        accessError,
      );
      return jsonResponse({ error: "checkout_restricted" }, 403);
    }
    const accessDenial = ticketCheckoutAccessDenial(accessDecision);
    if (accessDenial !== null) {
      return jsonResponse({ error: accessDenial.error }, accessDenial.status);
    }

    // ORCH-0792: reject checkout against events with no current/future date.
    // Pairs with the publish-RPC fix that writes event_dates and the
    // constraint trigger trg_events_enforce_master_date. See
    // Mingla_Artifacts/specs/SPEC_ORCH-0792_EVENTS_WITHOUT_DATES.md §5.1.
    const { count: futureDateCount, error: futureDateErr } = await supabase
      .from("event_dates")
      .select("id", { count: "exact", head: true })
      .eq("event_id", eventId)
      // issue #3281 — a cancelled date is not a date this event still has.
      .eq("status", "active")
      .gt("end_at", new Date().toISOString());
    if (futureDateErr !== null) {
      logLookupFailure("[ticket-checkout-create] event_dates lookup failed", futureDateErr);
      return jsonResponse({ error: "event_date_lookup_failed" }, 500);
    }
    if ((futureDateCount ?? 0) === 0) {
      // issue #3281 — upcoming dates exist but every one is cancelled: answer
      // with the occurrence token so the buyer apps clear the chosen date and
      // refresh (their re-pick path). Absent or ended dates keep the old answer.
      const { count: cancelledUpcomingCount, error: cancelledErr } =
        await supabase
          .from("event_dates")
          .select("id", { count: "exact", head: true })
          .eq("event_id", eventId)
          .eq("status", "cancelled")
          .gt("end_at", new Date().toISOString());
      if (cancelledErr !== null) {
        logLookupFailure("[ticket-checkout-create] cancelled event_dates lookup failed", cancelledErr);
        return jsonResponse({ error: "event_date_lookup_failed" }, 500);
      }
      if ((cancelledUpcomingCount ?? 0) > 0) {
        return refuse({ error: "occurrence_not_available" }, 422);
      }
      return refuse({ error: "event_no_active_dates" }, 422);
    }

    // ORCH-1072: validate the chosen experience occurrence when one was supplied.
    // The occurrence MUST belong to this event AND still be in the future. A
    // mismatched / past / sold-out occurrence is rejected with 422 so the buyer
    // re-picks (the Book sheet shows sold-out occurrences disabled, but this is
    // the authoritative last line of defense — Supabase RLS-bypassing service
    // client read, https://supabase.com/docs/reference/javascript/select). When
    // eventDateId is null this whole block is skipped → unchanged path.
    if (eventDateId !== null) {
      const { data: occRow, error: occErr } = await supabase
        .from("event_dates")
        .select("id, end_at, status")
        .eq("id", eventDateId)
        .eq("event_id", eventId)
        .maybeSingle();
      if (occErr !== null) {
        logLookupFailure("[ticket-checkout-create] occurrence lookup failed", occErr);
        return jsonResponse({ error: "occurrence_lookup_failed" }, 500);
      }
      if (occRow === null) {
        // Not an occurrence of THIS event (or deleted) → unbookable.
        return refuse({ error: "occurrence_not_found" }, 422);
      }
      if (
        typeof occRow.end_at === "string" &&
        new Date(occRow.end_at).getTime() <= Date.now()
      ) {
        // The chosen occurrence already ended → unbookable.
        return refuse({ error: "occurrence_not_available" }, 422);
      }
      if ((occRow as { status?: unknown }).status !== "active") {
        // issue #3281 — the chosen occurrence was cancelled → unbookable.
        return refuse({ error: "occurrence_not_available" }, 422);
      }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // issue #2160 — VALIDATE THE CHOSEN DAY SET AND DERIVE THE ANCHOR.
    // ═══════════════════════════════════════════════════════════════════════
    // ONE batched read, never N round trips. Every id must belong to THIS event
    // and must not have ended, else 422 — the same contract the single
    // `eventDateId` above already uses, so the client handles it already.
    //
    // The database re-validates all of this under the event lock (create-session
    // §B DELTA 3) and again at finalize (issue_1930_ticket_session_authorized).
    // This layer exists to give the guest a specific 422 instead of a generic
    // checkout failure, not to be the authority.
    // The SERVER-DERIVED anchor. Stays null on every path that sends no day
    // set, which is what keeps every ORCH-1072 write site below byte-identical.
    let anchorEventDateId: string | null = null;
    const orderedEventDateIds: string[] = [];

    // issue #3281 many-dates — all-days pass binds every upcoming occurrence
    // before validation / idempotency (ignore client day list).
    {
      const { data: passRow, error: passRowErr } = await supabase
        .from("events")
        .select("is_multi_date, is_recurring, multi_date_pricing_mode")
        .eq("id", eventId)
        .maybeSingle();
      if (passRowErr !== null) {
        logLookupFailure("[ticket-checkout-create] allDaysPass mode lookup failed", passRowErr);
        return jsonResponse({ error: "occurrence_lookup_failed" }, 500);
      }
      const allDaysPass = passRow !== null &&
        typeof passRow === "object" &&
        (passRow as { is_multi_date?: unknown }).is_multi_date === true &&
        (passRow as { is_recurring?: unknown }).is_recurring !== true &&
        (passRow as { multi_date_pricing_mode?: unknown })
            .multi_date_pricing_mode === "all_days";
      if (
        allDaysPass &&
        lines.some((line) => {
          const byDate = (line as { byDate?: Record<string, number> }).byDate;
          return byDate != null && Object.keys(byDate).length > 0;
        })
      ) {
        // Per-date quantities have no meaning under an all-days pass; refuse
        // rather than mint entitlements that ignore the buyer's byDate map.
        return refuse({ error: "by_date_not_supported_for_all_days" }, 422);
      }
      if (allDaysPass) {
        const { data: passDates, error: passDatesErr } = await supabase
          .from("event_dates")
          .select("id, end_at")
          .eq("event_id", eventId)
          // issue #3281 — a pass covers the dates still on, not cancelled ones.
          .eq("status", "active")
          .gt("end_at", new Date().toISOString())
          .order("start_at", { ascending: true });
        if (passDatesErr !== null) {
          logLookupFailure("[ticket-checkout-create] allDaysPass dates lookup failed", passDatesErr);
          return jsonResponse({ error: "occurrence_lookup_failed" }, 500);
        }
        const rows = (Array.isArray(passDates) ? passDates : []) as Array<{
          id?: unknown;
          end_at?: unknown;
        }>;
        const upcoming = rows
          .map((r) => r.id)
          .filter((id): id is string =>
            typeof id === "string" && id.length > 0
          );
        if (upcoming.length === 0) {
          return refuse({ error: "occurrence_not_available" }, 422);
        }
        // Re-read mode after expanding: if the host flipped away from all_days
        // before we bind, fall through to the normal client day-set path.
        const { data: passConfirm, error: passConfirmErr } = await supabase
          .from("events")
          .select("multi_date_pricing_mode")
          .eq("id", eventId)
          .maybeSingle();
        if (passConfirmErr !== null) {
          logLookupFailure("[ticket-checkout-create] allDaysPass reconfirm failed", passConfirmErr);
          return jsonResponse({ error: "occurrence_lookup_failed" }, 500);
        }
        if (
          (passConfirm as { multi_date_pricing_mode?: unknown } | null)
            ?.multi_date_pricing_mode !== "all_days"
        ) {
          // Mode changed — do not keep a server-expanded day set.
        } else {
          orderedEventDateIds.push(...upcoming);
          // Same as #2160 multi-select: latest-ENDING day is the payout/refund
          // anchor so money does not mature while a later day is still open.
          let latestEnd = Number.NEGATIVE_INFINITY;
          for (const row of rows) {
            if (typeof row.id !== "string" || row.id.length === 0) continue;
            const end = typeof row.end_at === "string"
              ? new Date(row.end_at).getTime()
              : Number.NEGATIVE_INFINITY;
            if (end >= latestEnd) {
              latestEnd = end;
              anchorEventDateId = row.id;
            }
          }
        }
      }
    }
    if (orderedEventDateIds.length === 0 && eventDateIds.length > 0) {
      const { data: occRows, error: occSetErr } = await supabase
        .from("event_dates")
        .select("id, end_at, status")
        .eq("event_id", eventId)
        .in("id", eventDateIds)
        .order("start_at", { ascending: true });
      if (occSetErr !== null) {
        logLookupFailure("[ticket-checkout-create] occurrence set lookup failed", occSetErr);
        return jsonResponse({ error: "occurrence_lookup_failed" }, 500);
      }
      const rows = (occRows ?? []) as Array<
        { id: string; end_at: string | null; status?: string | null }
      >;
      if (rows.length !== eventDateIds.length) {
        // At least one id is not an occurrence of THIS event (or was deleted).
        return refuse({ error: "occurrence_not_found" }, 422);
      }
      if (
        rows.some((row) =>
          (typeof row.end_at === "string" &&
            new Date(row.end_at).getTime() <= Date.now()) ||
          // issue #3281 — a cancelled day cannot be bought.
          row.status !== "active"
        )
      ) {
        return refuse({ error: "occurrence_not_available" }, 422);
      }
      orderedEventDateIds.push(...rows.map((row) => row.id));

      // THE ANCHOR IS SERVER-AUTHORITATIVE — the client cannot nominate it.
      // It is the LATEST-**ENDING** chosen occurrence (D-2 /
      // I-PROPOSED-2160-B), and the top-level `eventDateId` body field is
      // IGNORED whenever a day set is present.
      //
      // WHY LATEST-ENDING AND NOT FIRST. `orders.event_date_id` is the payout
      // and refund anchor: `resolve_payout_live_occurrence` keys off it and the
      // NG release will not mature until `ed.end_at + interval '3 days' <=
      // now()`. Anchoring on the first day would release the organiser's money
      // while day 2 was still unattended and still refundable.
      let latestEnd = Number.NEGATIVE_INFINITY;
      for (const row of rows) {
        const end = typeof row.end_at === "string"
          ? new Date(row.end_at).getTime()
          : Number.NEGATIVE_INFINITY;
        if (end >= latestEnd) {
          latestEnd = end;
          anchorEventDateId = row.id;
        }
      }
    }

    // ORCH-0875 [Tr4 Refund Tiers + Booking Deadline] — bookings-closed gate.
    // I-PROPOSED-TR4-BOOKING-DEADLINE-RESPECTED-AT-CHECKOUT (DRAFT) — last line
    // of defense. UI close banner + cron auto-close are defense-in-depth, not
    // enforcement. Trip-only effect (event_type='trip'); single-event flow
    // unchanged. Returns 403 with structured error so buyer-anon-web UI can
    // render the "Bookings closed" banner per DESIGN §4.4.
    const { data: tripGateRow, error: tripGateErr } = await supabase
      .from("events")
      .select("event_type, bookings_closed, booking_deadline")
      .eq("id", eventId)
      .maybeSingle();
    if (tripGateErr !== null) {
      logLookupFailure("[ticket-checkout-create] bookings_closed gate lookup failed", tripGateErr);
      return jsonResponse({ error: "event_lookup_failed" }, 500);
    }
    if (
      tripGateRow?.event_type === "trip" &&
      (tripGateRow.bookings_closed === true ||
        (typeof tripGateRow.booking_deadline === "string" &&
          new Date(tripGateRow.booking_deadline).getTime() <= Date.now()))
    ) {
      return jsonResponse(
        {
          error: "bookings_closed",
          detail: "Bookings closed",
          deadline: tripGateRow.booking_deadline ?? null,
        },
        403,
      );
    }
    const { data: referralEventRow, error: referralEventError } = await supabase
      .from("events")
      .select("brand_id, title")
      .eq("id", eventId)
      .maybeSingle();
    if (referralEventError !== null) {
      logLookupFailure(
        "[ticket-checkout-create] referral brand lookup failed",
        referralEventError,
      );
      return jsonResponse({ error: "event_lookup_failed" }, 500);
    }
    const eventBrandId = typeof referralEventRow?.brand_id === "string"
      ? referralEventRow.brand_id
      : null;
    // issue #4557 — the event's title, read once here for the hosted payment
    // line and the buyer's purchase push. No session RPC returns it.
    const eventTitle = eventTitleFromRow(referralEventRow);

    // ═══════════════════════════════════════════════════════════════════════
    // issue #3313 — A LONE eventDateId ON AN EVENT BECOMES THE DAY SET.
    // ═══════════════════════════════════════════════════════════════════════
    // The session RPC now refuses a checkout with no day on an event whose
    // guest must pick one (`event_date_choice_required`: a multi-date event, or
    // a recurring event with more than one night ahead). The business app's
    // native checkout forwards only the single legacy `eventDateId`, so on an
    // EVENT that field is the guest's chosen day: it was validated above
    // (ORCH-1072: belongs to this event, not yet ended), and treating it as a
    // one-day set gives the pass its day row and the order its payout anchor.
    // Events: lone eventDateId becomes the day set (issue #3313).
    if (
      tripGateRow?.event_type === "event" &&
      orderedEventDateIds.length === 0 &&
      eventDateId !== null
    ) {
      orderedEventDateIds.push(eventDateId);
      anchorEventDateId = eventDateId;
    }
    // issue #3281 — a named booked start needs its singular occurrence in the
    // day set so validate sees the window. Gate on bookedStartAt only (no
    // event-type allowlist) so orch1072's pin holds and no-start experience
    // requests keep the pre-deploy reservation identity.
    if (
      bookedStartAt !== null &&
      orderedEventDateIds.length === 0 &&
      eventDateId !== null
    ) {
      orderedEventDateIds.push(eventDateId);
      anchorEventDateId = eventDateId;
    }
    // issue #3281 R3 — fixed-slot scoped counters need the day when the client
    // sent only eventDateId. Read capacity_scope in a separate select so the
    // #3313 tripGate select pin stays byte-identical; do not name event_type.
    // For per_start fixed slots, also bind the occurrence opening as bookedStart
    // so create-session's slot counter has a key (pickers omit bookedStartAt).
    if (
      (orderedEventDateIds.length === 0 || bookedStartAt === null) &&
      eventDateId !== null
    ) {
      const { data: scopeRow } = await supabase
        .from("events")
        .select("capacity_scope, is_recurring, recurrence_rules")
        .eq("id", eventId)
        .maybeSingle();
      const scope = scopeRow && typeof scopeRow === "object"
        ? (scopeRow as { capacity_scope?: unknown }).capacity_scope
        : null;
      if (
        orderedEventDateIds.length === 0 &&
        (scope === "per_day" || scope === "per_start")
      ) {
        orderedEventDateIds.push(eventDateId);
        anchorEventDateId = eventDateId;
      }
      const rules = scopeRow && typeof scopeRow === "object"
        ? (scopeRow as { recurrence_rules?: unknown }).recurrence_rules
        : null;
      const isRecurring = scopeRow && typeof scopeRow === "object"
        ? (scopeRow as { is_recurring?: unknown }).is_recurring === true
        : false;
      const openDaily = isRecurring &&
        rules !== null &&
        typeof rules === "object" &&
        !Array.isArray(rules) &&
        (rules as { preset?: unknown }).preset === "daily" &&
        (rules as { termination?: { kind?: unknown } }).termination?.kind ===
          "never";
      if (
        bookedStartAt === null &&
        scope === "per_start" &&
        !openDaily
      ) {
        const { data: occBind } = await supabase
          .from("event_dates")
          .select("start_at")
          .eq("id", eventDateId)
          .eq("event_id", eventId)
          .maybeSingle();
        if (
          occBind !== null &&
          typeof (occBind as { start_at?: unknown }).start_at === "string"
        ) {
          bookedStartAt = new Date(
            (occBind as { start_at: string }).start_at,
          ).toISOString();
        }
      }
    }

    // #3872: resolve the private-link capability before quote/create diverge.
    // The raw token never reaches SQL, logs or persistence.
    let ticketLinkHash: string | null = null;
    if (ticketLinkToken !== null) {
      try {
        const pepper = await resolveOfferingInviteTokenPepper();
        ticketLinkHash = await hashTicketLinkToken(
          ticketLinkToken,
          pepper.bytes,
        );
      } catch {
        return jsonResponse({ error: "ticket_link_not_active" }, 409);
      }
    }

    // #3872 TC-25: the limiter protects both quote and create attempts. It is
    // fail-open because a limiter outage must not become a checkout outage.
    const discountAttemptScopes = discountCode === null
      ? []
      : await Promise.all(
        [
          checkoutClientIp(req) ? `ip:${checkoutClientIp(req)}` : null,
          userId ? `user:${userId}` : null,
          buyerEmail.length > 0 ? `email:${buyerEmail}` : null,
        ].filter((scope): scope is string => scope !== null).map(sha256Hex),
      );
    if (discountCode !== null) {
      try {
        const attempt = await supabase.rpc("issue_3872_code_attempt", {
          p_scope_hashes: discountAttemptScopes,
          p_record_failure: false,
        });
        if (attempt.error === null && attempt.data === false) {
          return jsonResponse(
            { error: "rate_limited", detail: "code_attempts" },
            429,
          );
        }
        if (attempt.error !== null) {
          console.warn(
            "[ticket-checkout-create] discount limiter failed open",
            {
              error: attempt.error,
            },
          );
        }
      } catch (error) {
        console.warn("[ticket-checkout-create] discount limiter failed open", {
          error,
        });
      }
    }

    const recordUnknownDiscountAttempt = async (
      quote: Record<string, unknown>,
    ): Promise<void> => {
      const codeOutcome = quote.codeOutcome as
        | { reason?: unknown }
        | null
        | undefined;
      if (discountCode === null || codeOutcome?.reason !== "not_found") return;
      try {
        const recorded = await supabase.rpc("issue_3872_code_attempt", {
          p_scope_hashes: discountAttemptScopes,
          p_record_failure: true,
        });
        if (recorded.error !== null) {
          console.warn(
            "[ticket-checkout-create] discount limiter record failed",
            {
              error: recorded.error,
            },
          );
        }
      } catch (error) {
        console.warn(
          "[ticket-checkout-create] discount limiter record failed",
          {
            error,
          },
        );
      }
    };

    // issue #4522 W-4 / S-1 — a v2 create's review quote prices its lines' own
    // plan choice (its session scalar is "full" by contract).
    const quotePaymentPlanChoice = checkoutQuotePlanChoice(
      isCheckoutV2,
      checkoutV2Lines,
      paymentPlanChoice,
    );
    const loadTicketQuote = async (): Promise<Record<string, unknown>> => {
      // Issue #4271 — a door code's lines are priced by the door rule: the
      // wrapper unlocks the code's own in-person-only tiers for this one
      // call. Every other checkout keeps the online rule.
      if (doorPay !== null) {
        const { data, error } = await supabase.rpc(
          "issue_4271_door_ticket_quote",
          {
            p_door_pay_code_id: doorPay.codeId,
            p_event_id: eventId,
            p_lines: lines,
            p_event_date_ids: orderedEventDateIds.length > 0
              ? orderedEventDateIds
              : null,
            p_booked_start_at: bookedStartAt,
            p_booked_end_at: bookedEndAt,
            p_booked_party_size: partySize,
            p_payment_plan_choice: quotePaymentPlanChoice,
            p_discount_code: discountCode,
            p_buyer_email: buyerEmail,
            p_buyer_phone_e164: buyerPhoneE164,
            p_buyer_user_id: userId,
            p_queued: queueEngaged,
          },
        );
        if (error !== null || data === null || typeof data !== "object") {
          throw new Error(error?.message ?? "ticket_quote_failed");
        }
        return data as Record<string, unknown>;
      }
      const { data, error } = await supabase.rpc("issue_3872_ticket_quote", {
        p_event_id: eventId,
        p_lines: rpcLines,
        p_event_date_ids: orderedEventDateIds.length > 0
          ? orderedEventDateIds
          : null,
        p_booked_start_at: bookedStartAt,
        p_booked_end_at: bookedEndAt,
        p_booked_party_size: partySize,
        p_payment_plan_choice: quotePaymentPlanChoice,
        p_discount_code: discountCode,
        p_buyer_email: buyerEmail,
        p_buyer_phone_e164: buyerPhoneE164,
        p_buyer_user_id: userId,
        p_link_token_hash: ticketLinkHash,
        p_queued: queueEngaged,
      });
      if (error !== null || data === null || typeof data !== "object") {
        throw new Error(error?.message ?? "ticket_quote_failed");
      }
      return data as Record<string, unknown>;
    };

    const buildTicketQuoteEnvelope = async (
      quote: Record<string, unknown>,
    ): Promise<Record<string, unknown>> => {
      const dueTodayNetCents = Number(quote.dueTodayNetCents ?? 0);
      const { data: pricingRows, error: pricingError } = await supabase.rpc(
        "resolve_event_pricing_inputs",
        { p_event_id: eventId },
      );
      if (
        pricingError !== null || !Array.isArray(pricingRows) ||
        pricingRows.length === 0
      ) {
        throw new Error(pricingError?.message ?? "pricing_config_unavailable");
      }
      const pricing = pricingRows[0] as {
        pass_tax: boolean;
        pass_mingla_fee: boolean;
        pass_service_fee: boolean;
        pricing_region: string | null;
        pricing_currency: string | null;
        venue_tax_address: Record<string, unknown> | null;
        effective_take_rate_bps: number;
        take_rate_source: "brand_override" | "platform_default";
        stripe_account_id: string | null;
        payment_provider: string | null;
        payment_country: string | null;
        vat_rate_bps: number | null;
      };
      const provider = resolveProviderRouting(pricing);
      const currency =
        (pricing.pricing_currency ?? String(quote.currency ?? ""))
          .trim().toUpperCase();
      if (currency.length === 0) throw new Error("pricing_currency_missing");
      const switches: PricingSwitches = {
        pass_tax: pricing.pass_tax,
        pass_mingla_fee: pricing.pass_mingla_fee,
        pass_service_fee: pricing.pass_service_fee,
      };
      const stripeRegion = ["GB", "US", "EU", "CH"].includes(
          (pricing.pricing_region ?? "").trim().toUpperCase(),
        )
        ? (pricing.pricing_region!.trim().toUpperCase() as PricingRegion)
        : "GB";
      const region: PricingRegion = provider.provider === "paystack"
        ? "NG"
        : stripeRegion;
      const allInInput: ComputeAllInInput = {
        baseCents: dueTodayNetCents,
        switches,
        region,
        currency,
        effectiveTakeRateBps: pricing.effective_take_rate_bps,
        takeRateSource: pricing.take_rate_source,
        serviceFeeBps: MINGLA_SERVICE_FEE_BPS,
      };
      const subtotal = computeBuyerSubtotal(allInInput);
      const installmentQuote = quote.installmentSchedule !== null &&
          typeof quote.installmentSchedule === "object" &&
          !Array.isArray(quote.installmentSchedule)
        ? quote.installmentSchedule as Record<string, unknown>
        : null;
      const eligibleMinor = Number(
        installmentQuote?.fullPriceCents ?? quote.netSubtotalCents ??
          dueTodayNetCents,
      );
      const referralInput = {
        brandId: eventBrandId ?? "00000000-0000-4000-8000-000000000000",
        listingKind: "event",
        listingId: eventId,
        orderKind: "ticket",
        buyer: {
          userId,
          emailNorm: buyerEmail || null,
          phoneE164: buyerPhoneE164,
        },
        typedCode: discountCode,
        visitorKey,
        eligibleMinor,
        brandRail: provider.provider,
        currency,
        nowIso: new Date().toISOString(),
      } as const;
      const referralAttribution = eventBrandId === null
        ? emptyReferrerResolution(referralInput)
        : await resolveReferrerFromSupabase(supabase, referralInput);
      let taxCents: number | null = quoteMode && surface !== "native"
        ? null
        : 0;
      let buyerTotalCents = subtotal.buyerSubtotalCents;
      let calculationId: string | null = null;

      if (provider.provider === "paystack") {
        // #4389 — never 0% VAT for a brand with no VAT country.
        assertVatCountryResolved(pricing, provider.provider);
        const configuredVat = computeConfigVat(
          subtotal.buyerSubtotalCents,
          pricing.vat_rate_bps ?? 0,
          switches.pass_tax,
        );
        taxCents = configuredVat.taxCents;
        buyerTotalCents = configuredVat.buyerTotalCents;
      } else if (
        surface === "native" && dueTodayNetCents > 0 && switches.pass_tax &&
        pricing.venue_tax_address !== null &&
        pricing.stripe_account_id !== null &&
        ["GB", "US", "EU", "CH"].includes(
          (pricing.pricing_region ?? "").trim().toUpperCase(),
        )
      ) {
        try {
          const stripe = stripeTicketCheckout();
          // @ts-ignore -- Stripe Tax is supplied by the runtime SDK.
          const registrations = await stripe.tax.registrations.list(
            { status: "active" },
            { stripeAccount: pricing.stripe_account_id },
          );
          if (
            Array.isArray(registrations?.data) && registrations.data.length > 0
          ) {
            const behavior = taxBehaviorForRegion(region);
            // @ts-ignore -- Stripe Tax is supplied by the runtime SDK.
            const calculation = await stripe.tax.calculations.create(
              {
                currency: currency.toLowerCase(),
                line_items: [{
                  amount: subtotal.buyerSubtotalCents,
                  reference: eventId.slice(0, 500),
                  tax_code: "txcd_50010001",
                  tax_behavior: behavior,
                }],
                customer_details: {
                  // deno-lint-ignore no-explicit-any
                  address: pricing.venue_tax_address as any,
                  address_source: "billing" as const,
                },
              },
              { stripeAccount: pricing.stripe_account_id },
            );
            buyerTotalCents = Number(
              calculation.amount_total ?? subtotal.buyerSubtotalCents,
            );
            taxCents = behavior === "inclusive"
              ? buyerTotalCents - Math.round(
                buyerTotalCents / inclusiveVatDivisorForRegion(region),
              )
              : Math.max(0, buyerTotalCents - subtotal.buyerSubtotalCents);
            calculationId = String(calculation.id ?? "") || null;
          }
        } catch (error) {
          console.warn("[ticket-checkout-create] quote tax degraded", {
            error,
          });
          taxCents = 0;
          buyerTotalCents = subtotal.buyerSubtotalCents;
          calculationId = null;
        }
      }

      // Issue #3645 — a Paystack plan shows each later payment as its all-in
      // naira amount (Stripe envelopes are unchanged: the field is absent).
      let paystackPlanFields: Record<string, unknown> = {};
      if (provider.provider === "paystack") {
        const later = scheduledInstallmentsFrom(installmentQuote);
        if (later !== null) {
          let charges: PaystackInstallmentCharge[];
          try {
            charges = computePaystackInstallmentCharges({
              installments: later,
              switches,
              effectiveTakeRateBps: pricing.effective_take_rate_bps,
              takeRateSource: pricing.take_rate_source,
              vatRateBps: pricing.vat_rate_bps ?? 0,
            });
          } catch (error) {
            if (error instanceof PaystackInstallmentPricingError) {
              throw new Error(error.code);
            }
            throw error;
          }
          paystackPlanFields = {
            installmentChargeSchedule: installmentChargeScheduleEnvelope(
              charges,
              new Map(later.map((l) => [l.ordinal, l.dueAt])),
            ),
            planTotalBuyerCents: buyerTotalCents +
              charges.reduce((sum, c) => sum + c.buyerTotalCents, 0),
          };
        }
      }

      // Issue #3645 (bundle C) — the quote still succeeds so the cart shows the
      // breakdown; a charge under the provider floor carries the floor, and
      // the cart offers no Pay. Same amount the create path compares.
      const providerMinimum = ticketProviderMinimum(
        ticketFloorChargeCents({
          provider: provider.provider === "paystack" ? "paystack" : "stripe",
          buyerSubtotalCents: subtotal.buyerSubtotalCents,
          vatRateBps: pricing.vat_rate_bps ?? null,
          passTax: switches.pass_tax,
        }),
        currency,
      );

      return {
        kind: "quote",
        ...quote,
        ...(providerMinimum === null ? {} : { providerMinimum }),
        currency,
        feesCents: subtotal.buyerSubtotalCents - dueTodayNetCents,
        taxCents,
        buyerTotalCents,
        calculationId,
        subtotalCents: dueTodayNetCents,
        totalCents: buyerTotalCents,
        referralAttribution,
        ...paystackPlanFields,
      };
    };

    // Preview is now an alias of quote. This branch precedes intake, plan
    // capability, session, inventory and every payment-provider create call.
    if (quoteMode) {
      try {
        const quote = await loadTicketQuote();
        await recordUnknownDiscountAttempt(quote);
        return jsonResponse(await buildTicketQuoteEnvelope(quote));
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        if (detail === "installment_amount_below_minimum") {
          return jsonResponse({ error: "installment_amount_below_minimum" }, 409);
        }
        // issue #4522 — v2 plan refusals keep their own names for client copy.
        const planV2Refusal = PLAN_V2_REFUSALS.find((token) =>
          detail.includes(token)
        );
        if (planV2Refusal !== undefined) {
          return jsonResponse(
            { error: planV2Refusal },
            planV2Refusal === "addon_payment_mode_invalid" ? 400 : 409,
          );
        }
        if (detail.includes("discount_code_invalid")) {
          return jsonResponse(
            { error: "invalid_request", detail: "discount_code_invalid" },
            400,
          );
        }
        // issue #3281 — a date cancelled after the checks above (or a day
        // set the database refuses) keeps its own token so the buyer re-picks.
        if (detail.includes("occurrence_not_available")) {
          return refuse({ error: "occurrence_not_available" }, 422);
        }
        return jsonResponse({ error: "checkout_quote_failed", detail }, 409);
      }
    }

    const checkoutReviewResponse = async (
      fixedDetail?: "lines" | "fingerprint" | "discount_code_invalid",
    ): Promise<Response> => {
      let freshQuote: Record<string, unknown> | null = null;
      try {
        freshQuote = await buildTicketQuoteEnvelope(await loadTicketQuote());
      } catch {
        // Invalid event/line inputs intentionally return quote:null.
      }
      const detail = fixedDetail ??
        (quoteListDigest !== null &&
            freshQuote?.quoteListDigest === quoteListDigest
          ? "discount_changed"
          : "price_changed");
      return await refuse({
        error: "checkout_review_required",
        detail,
        quote: freshQuote,
      }, 409);
    };

    // ORCH-0880 [Tr5 Traveler Intake Forms] — per-tier intake gate.
    // I-PROPOSED-TR5-INTAKE-REQUIRED-BLOCKS-CHECKOUT (DRAFT) — for each tier
    // in the buyer's cart, look up trip_intake_schemas. If a tier has schema
    // with ≥1 required question, the body MUST include intake_form_data for
    // that tier with all required questions answered AND a schema_version_id
    // matching the current row.
    // Body shape per SPEC §15.4 + intakeSchemaService.IntakeFormData:
    //   intake_form_data: [
    //     { ticket_type_id, schema_version_id, answers: {[questionId]: value} }
    //   ]
    // Trip-only effect; single-event flow unchanged (no event-side intake forms).
    let canonicalIntakeFormData: unknown[] = [];
    const intakeBody = Array.isArray(body.intake_form_data)
      ? (body.intake_form_data as Array<Record<string, unknown>>)
      : [];
    if (tripGateRow?.event_type === "trip") {
      // Pull schemas for every ticket_type_id present in the cart.
      const ticketTypeIds = Array.from(
        new Set(lines.map((line) => line.ticketTypeId)),
      );
      if (ticketTypeIds.length > 0) {
        const { data: schemaRows, error: schemaErr } = await supabase
          .from("trip_intake_schemas")
          .select("ticket_type_id, schema, schema_version_id")
          .eq("event_id", eventId)
          .in("ticket_type_id", ticketTypeIds);
        if (schemaErr !== null) {
          logLookupFailure("[ticket-checkout-create] intake schema lookup failed", schemaErr);
          return jsonResponse({ error: "intake_schema_lookup_failed" }, 500);
        }

        for (const row of schemaRows ?? []) {
          const schema = row.schema as
            | {
              questions?: Array<
                { id?: string; type?: string; required?: boolean }
              >;
            }
            | null;
          const schemaVersionId = row.schema_version_id as string;
          const ticketTypeId = row.ticket_type_id as string;
          if (schema === null || !Array.isArray(schema.questions)) continue;

          const requiredQuestionIds = schema.questions
            .filter((q) => q.required === true && typeof q.id === "string")
            .map((q) => q.id as string);

          const submitted = intakeBody.find(
            (entry) => entry.ticket_type_id === ticketTypeId,
          ) as
            | { schema_version_id?: string; answers?: Record<string, unknown> }
            | undefined;

          // Required gate: if schema has required questions, body MUST contain
          // intake_form_data for this tier with all required questions answered.
          if (requiredQuestionIds.length > 0) {
            const answers = submitted?.answers ?? {};
            const missingIds: string[] = [];
            for (const q of schema.questions) {
              if (q.required !== true || typeof q.id !== "string") continue;
              const value = answers[q.id];
              if (isIntakeAnswerEmpty(q.type ?? "", value)) {
                missingIds.push(q.id);
              }
            }
            if (missingIds.length > 0) {
              return jsonResponse(
                {
                  error: "intake_form_required",
                  ticket_type_id: ticketTypeId,
                  missing_question_ids: missingIds,
                },
                400,
              );
            }
          }

          // Schema-version freshness check: if buyer submitted intake_form_data
          // for this tier, the schema_version_id MUST match the current row
          // (planner may have edited schema mid-checkout, invalidating answers).
          if (
            submitted !== undefined &&
            submitted.schema_version_id !== schemaVersionId
          ) {
            return jsonResponse(
              {
                error: "intake_schema_stale",
                ticket_type_id: ticketTypeId,
                current_schema_version_id: schemaVersionId,
                submitted_schema_version_id: submitted.schema_version_id ??
                  null,
              },
              409,
            );
          }
        }
      }
    }

    // #4514 wave 5 — I-4514-CHECKOUT-FORM-BEFORE-PAYMENT. A required, live form
    // on the page with the capability marker: missing or invalid answers are
    // refused HERE, before the session RPC, any snapshot, provider object or
    // free order. No marker: the order completes and the buyer is "to answer".
    // The off switch (inside SQL) checks nothing. Door pay is exempt (C9).
    // Without the marker there is nothing to refuse and nothing to keep, so an
    // older client's request makes no extra database call at all.
    // The check and the stash take the buyer's own credentials (the bearer's
    // user and the private ticket link hash), so they apply the SAME visibility
    // rule as the checkout form read the Details step used (OP-5 included).
    let brandFormFailedOpen = false;
    let brandFormCheckOutcome: string | null = null;
    if (doorPay === null && parsedBrandForm.capable) {
      const formCheck = await supabase.rpc("brand_form_checkout_check", {
        p_event_id: eventId,
        p_capable: parsedBrandForm.capable,
        p_form: checkoutFormPayload(parsedBrandForm),
        p_buyer_user_id: userId,
        p_ticket_link_hash: ticketLinkHash,
      });
      if (formCheck.error) {
        const refusal = brandFormRefusal(formCheck.error);
        if (refusal !== null) {
          return jsonResponse(refusal.body, refusal.status);
        }
        if (isCheckFunctionMissing(formCheck.error)) {
          // [TRANSITIONAL] fail-open while brand_form_checkout_check is not in
          // PostgREST's schema: there can be no form yet. Exit: remove once
          // 20281120034514 is in the production migration ledger and PostgREST
          // is reloaded. Raised as an ops alert, never a silent console line.
          brandFormFailedOpen = true;
          reportBrandFormCheckFailOpen(formCheck.error);
        } else {
          console.error("[ticket-checkout-create] brand form check failed", {
            error: formCheck.error.message,
          });
          return jsonResponse({ error: "brand_form_check_failed" }, 409);
        }
      } else {
        brandFormCheckOutcome = outcomeOf(formCheck.data);
      }
    }

    // #3859 — capability preflight before the session RPC and before provider
    // I/O. Public readers remove unsupported plans, but a stale client can
    // still replay `auto`/`installments`; selected tier metadata is therefore
    // re-read here. Unknown/read-error capability fails closed. Full pay does
    // not enter this branch and remains byte-for-byte on its existing path.
    let selectedTripTierRows: Array<{
      ticket_type_id: string;
      // issue #4522 — `payment_plan` is the v2 plan shape.
      tier_metadata:
        | { installments?: InstallmentTemplate; payment_plan?: unknown }
        | null;
    }> = [];
    const selectionRequestsInstallments = isCheckoutV2
      ? checkoutV2Lines!.some((line) =>
        line.paymentPlanChoice === "installments"
      )
      : paymentPlanChoice !== "full";
    if (
      tripGateRow?.event_type === "trip" &&
      selectionRequestsInstallments
    ) {
      const selectedTicketTypeIds = Array.from(
        new Set(lines.map((line) => line.ticketTypeId)),
      );
      const { data: selectedTierRows, error: selectedTierError } =
        await supabase
          .from("trip_pricing_tiers")
          .select("ticket_type_id, tier_metadata")
          .eq("event_id", eventId)
          .in("ticket_type_id", selectedTicketTypeIds);
      if (selectedTierError !== null) {
        return refuse(
          { error: TRIP_INSTALLMENT_CAPABILITY_UNAVAILABLE },
          409,
        );
      }
      selectedTripTierRows =
        (selectedTierRows ?? []) as typeof selectedTripTierRows;
      if (
        (isCheckoutV2 && selectionRequestsInstallments) ||
        (!isCheckoutV2 && checkoutSelectionUsesTripInstallments(
          paymentPlanChoice,
          selectedTierRows ?? [],
        ))
      ) {
        const { data: installmentsSupported, error: capabilityError } =
          await supabase.rpc("pg_trip_installments_supported", {
            p_event_id: eventId,
          });
        if (capabilityError !== null || installmentsSupported !== true) {
          return refuse(
            { error: TRIP_INSTALLMENT_CAPABILITY_UNAVAILABLE },
            409,
          );
        }
      }
    }
    if (
      isCheckoutV2 && selectionRequestsInstallments &&
      tripGateRow?.event_type !== "trip"
    ) {
      return refuse({ error: "installment_plan_unavailable" }, 409);
    }

    // issue #2696 — DERIVED ONLY. The caller no longer supplies this.
    //
    // The edge used to accept `body.idempotencyKey` verbatim, with no
    // validation of any kind — not a prefix, not a length, not a relationship
    // to the event being bought. That key is the sole lookup for an existing
    // session (`WHERE idempotency_key=p_idempotency_key`, unscoped), so a
    // caller-supplied string could resolve a session belonging to a DIFFERENT
    // event, and to a different person.
    //
    // NO CLIENT HAS EVER SENT IT. Both native flows only forward an optional
    // field nothing populates, and the web service does not pass one at all —
    // verified across `mingla-business` and `app-mobile`. The branch was dead
    // for honest traffic and live only for someone probing it. The service's own
    // comment already described the intended model: "the server derives the
    // idempotency key from the request body alone."
    //
    // WHAT IT ENABLED, with no secret required. Disclosure still needs the
    // victim's 256-bit token, so this was never a route to someone's pass. But
    // naming any sellable public event, a caller could learn whether a completed
    // free reservation existed for a given email+phone+cart — INCLUDING on
    // private events and events outside their sale window, which would have
    // refused them outright if named honestly. And on an in-flight session it
    // reached far enough to overwrite a stranger's `buyer_status_token_hash`,
    // killing their checkout on an event the caller could not otherwise touch.
    //
    // The derived key embeds the event id, so deriving it always is the fix: a
    // request for event B can no longer be answered with event A's session. All
    // 179 live sessions already satisfy that relationship, so nothing legitimate
    // changes.
    const baseIdempotencyKey = isCheckoutV2
      ? checkoutV2IdempotencyKey({
        eventId,
        checkoutAttemptId: checkoutAttemptId!,
      })
      : checkoutIdempotencyKey({
        eventId,
        buyerEmail,
        buyerPhoneE164,
        lines,
        paymentPlanChoice,
        // issue #2160 — day-aware. Empty => string-identical to today's key.
        eventDateIds: orderedEventDateIds,
        // issue #3281 — start-aware. Absent => string-identical to today's key.
        bookedStartAt,
        // issue #3281 R2 — end + party. Absent => string-identical to start-only.
        bookedEndAt,
        partySize,
        discountCode,
      });
    // Issue #4271 — a session belongs to one code: the same buyer and basket on
    // another code is another session, never a replay of the first.
    const idempotencyKey = doorPay !== null
      ? `${baseIdempotencyKey}:door:${doorPay.codeId}`
      : baseIdempotencyKey;
    const buyerStatusToken = randomBuyerStatusToken();

    const resolvedAttempt = isCheckoutV2
      ? await supabase.rpc(
        "issue_3859_resolve_checkout_attempt",
        {
          p_event_id: eventId,
          p_checkout_attempt_id: checkoutAttemptId,
        },
      )
      : { data: null, error: null };
    // issue #4522 E-3 — one cart, one payable checkout. A buyer back from the
    // provider page with a CHANGED cart names the checkout they were handed;
    // it is closed (a card page expired at the provider first) before this
    // one is opened. A replay of the same attempt (resolvedAttempt.data) is
    // never closed.
    const supersedeRequest = parseSupersedeRequest(body.supersedesCheckout);
    // Pass 5 (F-1) — on a fresh v2 attempt every open provider page of the
    // same buyer (email + phone) for this event is closed first, whether or
    // not the browser still named it; a held checkout of another buyer is
    // never closed or answered for (F-2). A paid one needs nothing: the new
    // purchase goes on as its own checkout.
    if (
      isCheckoutV2 && tripGateRow?.event_type === "trip" &&
      resolvedAttempt.error === null && resolvedAttempt.data === null
    ) {
      const supersedeBuyer = { email: buyerEmail, phoneE164: buyerPhoneE164 };
      const supersedeDeps: SupersedeDeps = {
        planV2Ready: () => planV2SchemaAvailable(supabase),
        sha256Hex,
        expireStripeCheckout: async (input) => {
          // @ts-ignore — Stripe SDK namespace runtime-provided in Deno.
          await stripeTicketCheckout().checkout.sessions.expire(
            input.checkoutSessionId,
            {},
            {
              stripeAccount: input.stripeAccountId,
              idempotencyKey: input.idempotencyKey,
            },
          );
        },
        retrieveStripeCheckout: async (input) => {
          // orch-strict-grep-allow stripe-no-idempotency-key — read-only retrieve (GET; no mutation to dedupe)
          // @ts-ignore — Stripe SDK namespace runtime-provided in Deno.
          const read = await stripeTicketCheckout().checkout.sessions.retrieve(
            input.checkoutSessionId,
            {},
            { stripeAccount: input.stripeAccountId },
          );
          return {
            status: typeof read?.status === "string" ? read.status : null,
            paymentStatus: typeof read?.payment_status === "string"
              ? read.payment_status
              : null,
          };
        },
        resolvePaystackReturn: (session: { id: string; stripe_payment_intent_id: string | null }) =>
          resolvePaystackTicketReturn(
            supabase,
            session,
            paystackVerifyTransaction,
          ),
      };
      const superseded = supersedeRequest === null
        ? null
        : await supersedeHeldCheckout(
          supabase,
          eventId,
          supersedeRequest,
          supersedeDeps,
          supersedeBuyer,
        );
      const swept = superseded?.kind === "unavailable"
        ? superseded
        : await supersedeOpenBuyerCheckouts(
          supabase,
          eventId,
          supersedeBuyer,
          supersedeDeps,
          null,
        );
      if ("kind" in swept && swept.kind === "unavailable") {
        console.error(
          "[ticket-checkout-create] held checkout not closed",
          swept.reason,
        );
        return jsonResponse(
          { error: "checkout_replace_unavailable", detail: swept.reason },
          503,
        );
      }
    }
    const ticketLinkSessionCall = resolvedAttempt.error === null &&
        resolvedAttempt.data === null && ticketLinkHash !== null
      ? await supabase.rpc(
        "biz_ticket_link_checkout_create_session",
        {
          p_token_hash: ticketLinkHash,
          p_event_id: eventId,
          p_buyer_user_id: userId,
          p_buyer_name: buyerName,
          p_buyer_email: buyerEmail,
          p_buyer_phone_e164: buyerPhoneE164,
          p_marketing_opt_in: marketingOptIn,
          p_lines: rpcLines,
          p_idempotency_key: idempotencyKey,
          p_expires_at: queueEngaged
            ? "infinity"
            : new Date(Date.now() + 15 * 60 * 1000).toISOString(),
          p_application_fee_amount_cents: 0,
          p_payment_plan_choice: paymentPlanChoice,
          p_event_date_ids: orderedEventDateIds.length > 0
            ? orderedEventDateIds
            : null,
          p_booked_start_at: bookedStartAt,
          p_booked_end_at: bookedEndAt,
          p_booked_party_size: partySize,
          p_discount_code: discountCode,
          p_expected_quote_digest: quoteDigest,
        },
      )
      : null;
    // Issue #4271 — a door code's session is created inside the door wrapper
    // (same create-session, with the code's door-only tiers unlocked).
    const doorSessionCall = resolvedAttempt.error === null &&
        resolvedAttempt.data === null && ticketLinkSessionCall === null &&
        doorPay !== null
      ? await supabase.rpc(
        "issue_4271_door_checkout_create_session",
        {
          p_door_pay_code_id: doorPay.codeId,
          p_event_id: eventId,
          p_buyer_user_id: userId,
          p_buyer_name: buyerName,
          p_buyer_email: buyerEmail,
          p_buyer_phone_e164: buyerPhoneE164,
          p_marketing_opt_in: marketingOptIn,
          p_lines: lines,
          p_idempotency_key: idempotencyKey,
          p_expires_at: queueEngaged
            ? "infinity"
            : new Date(Date.now() + 15 * 60 * 1000).toISOString(),
          p_application_fee_amount_cents: 0,
          p_payment_plan_choice: paymentPlanChoice,
          p_event_date_ids: orderedEventDateIds.length > 0
            ? orderedEventDateIds
            : null,
          p_booked_start_at: bookedStartAt,
          p_booked_end_at: bookedEndAt,
          p_booked_party_size: partySize,
          p_discount_code: discountCode,
          p_expected_quote_digest: quoteDigest,
        },
      )
      : null;
    // The literal call indentation is pinned by the append-only slice-1 source
    // regression that proves capability refusal still precedes session I/O.
    // deno-fmt-ignore
    const sessionCall = resolvedAttempt.error !== null ||
        resolvedAttempt.data !== null
      ? resolvedAttempt
      : ticketLinkSessionCall !== null
      ? ticketLinkSessionCall
      : doorSessionCall !== null
      ? doorSessionCall
      : await supabase.rpc(
      "biz_ticket_checkout_create_session",
      {
          p_event_id: eventId,
          p_buyer_user_id: userId,
          p_buyer_name: buyerName,
          p_buyer_email: buyerEmail,
          p_buyer_phone_e164: buyerPhoneE164,
          p_marketing_opt_in: marketingOptIn,
          p_lines: rpcLines,
          p_idempotency_key: idempotencyKey,
          // Queued holds use the 'infinity' carrier (slice 2). Quiet / unarmed
          // path keeps the 15-minute clock byte-identical to today.
          p_expires_at: queueEngaged
            ? "infinity"
            : new Date(Date.now() + 15 * 60 * 1000).toISOString(),
          p_application_fee_amount_cents: 0,
          p_payment_plan_choice: paymentPlanChoice,
          // issue #2160 — the chosen day set. The RPC owns validation, the
          // event's pricing mode and the per-mode multiplier; this is a
          // passthrough. `null` when empty so the call is byte-identical to
          // today for every non-multi-day checkout.
          p_event_date_ids: orderedEventDateIds.length > 0
            ? orderedEventDateIds
            : null,
          // issue #3281 — optional booked start. RPC validates; null omits.
          p_booked_start_at: bookedStartAt,
          // issue #3281 R2 — block end + group party (null = legacy person path).
          p_booked_end_at: bookedEndAt,
          p_booked_party_size: partySize,
          p_discount_code: discountCode,
          p_expected_quote_digest: quoteDigest,
      },
      );
    const sessionResult: unknown = sessionCall.data;
    const sessionError: { message?: string } | null = sessionCall.error;

    if (sessionError || !sessionResult) {
      console.error(
        "[ticket-checkout-create] session RPC failed",
        sessionError,
      );
      if (sessionError?.message?.includes("checkout_quote_changed")) {
        return await checkoutReviewResponse();
      }
      if (sessionError?.message?.includes("discount_code_invalid")) {
        return await checkoutReviewResponse("discount_code_invalid");
      }
      // Issue #4624 — the database refuses a session with two lines for one
      // ticket type; the basket is normalised above, so this is a backstop.
      if (sessionError?.message?.includes("checkout_lines_duplicate")) {
        return jsonResponse({ error: "checkout_lines_duplicate" }, 400);
      }
      // ═══ issue #2579 — RECORD THE REFUSAL, BECAUSE NOTHING ELSE DOES ═══
      //
      // The RPC refuses by RAISE, which rolls its transaction back, so no
      // session row survives to say what happened. Nothing reaches the logs
      // either: a search of every retained edge-log row found ZERO occurrences
      // of any refusal token. That absence is why the We Go Again report cost a
      // multi-day forensic pass instead of one query.
      //
      // THIS MUST NEVER AFFECT THE BUYER. It is deliberately not awaited and
      // its failure is swallowed: a telemetry outage that turned a refusal into
      // a 500 would be far worse than the blindness it fixes. The response
      // below is emitted on exactly the same path whether this succeeds or not.
      await recordCheckoutRefusal(supabase, {
        eventId,
        ticketTypeId: firstTicketTypeId(lines),
        message: sessionError?.message,
        quantity: totalRequestedQuantity(lines),
        surface,
        phoneE164: buyerPhoneE164,
        email: buyerEmail,
      });
      if (sessionError?.message?.includes("payment_plan_choice_invalid")) {
        {
          return jsonResponse({ error: "payment_plan_choice_invalid" }, 400);
        }
      }
      if (
        sessionError?.message?.includes(
          TRIP_INSTALLMENT_CAPABILITY_UNAVAILABLE,
        )
      ) {
        return jsonResponse(
          { error: TRIP_INSTALLMENT_CAPABILITY_UNAVAILABLE },
          409,
        );
      }
      // Issue #2101 — the database re-decides under the event -> brand lock. If
      // the policy or membership changed between the Edge decision above and
      // the session RPC, the stable bounded contract is returned, not a generic
      // 409, and no session exists.
      // issue #3313 — the guest has to pick which date they are coming to. The
      // database refused before reserving anything; say so specifically (the
      // same 422 family as the other day refusals) instead of a generic 409.
      if (sessionError?.message?.includes("event_date_choice_required")) {
        return jsonResponse({ error: "event_date_choice_required" }, 422);
      }
      if (
        [
          "link_not_found",
          "link_revoked",
          "link_expired",
          "event_unavailable",
          "event_ended",
          "tier_unavailable",
        ]
          .some((token) => sessionError?.message?.includes(token))
      ) {
        return jsonResponse({ error: "ticket_link_not_active" }, 409);
      }
      if (sessionError?.message?.includes("link_full")) {
        return jsonResponse({ error: "ticket_link_full" }, 409);
      }
      if (
        ["link_tier_mismatch", "not_a_private_ticket_link"]
          .some((token) => sessionError?.message?.includes(token))
      ) {
        return jsonResponse({ error: "ticket_link_invalid" }, 400);
      }
      // issue #3281 — booked-start refusals (stable names for client copy).
      for (
        const token of [
          "booked_start_required",
          "booked_start_invalid",
          "booked_start_in_past",
          "booked_start_off_grid",
        ] as const
      ) {
        if (sessionError?.message?.includes(token)) {
          return jsonResponse({ error: token }, 422);
        }
      }
      // issue #3281 — a day-limited ticket off the chosen dates.
      if (sessionError?.message?.includes("ticket_not_valid_on_chosen_days")) {
        return jsonResponse({ error: "ticket_not_valid_on_chosen_days" }, 422);
      }
      // issue #4522 — v2 plan refusals, by stable name for client copy.
      const planV2Refusal = PLAN_V2_REFUSALS.find((token) =>
        sessionError?.message?.includes(token)
      );
      if (planV2Refusal !== undefined) {
        return jsonResponse(
          { error: planV2Refusal },
          planV2Refusal === "addon_payment_mode_invalid" ? 400 : 409,
        );
      }
      // issue #3281 — extras refusals, by stable name for client copy.
      const extrasRefusal = EXTRAS_REFUSALS.find((token) =>
        sessionError?.message?.includes(token)
      );
      if (extrasRefusal !== undefined) {
        return jsonResponse(
          { error: extrasRefusal },
          extrasRefusal === "extra_capacity_exceeded" ? 409 : 422,
        );
      }
      const dbAccessDenial = ticketCheckoutAccessDenialFromDbMessage(
        sessionError?.message,
      );
      if (dbAccessDenial !== null) {
        return jsonResponse(
          { error: dbAccessDenial.error },
          dbAccessDenial.status,
        );
      }
      // #2947 rule 2 — sold out belongs to the waitlist, never the queue.
      if (
        queueOptIn &&
        typeof sessionError?.message === "string" &&
        sessionError.message.includes("ticket_capacity_exceeded")
      ) {
        const tierId = firstTicketTypeId(lines);
        const qty = totalRequestedQuantity(lines) ?? 1;
        if (!tierId) {
          return jsonResponse(
            { error: "checkout_session_failed", detail: sessionError?.message },
            409,
          );
        }
        const enrolled = await enrollWaitlistOffer(supabase, {
          eventId,
          ticketTypeId: tierId,
          email: buyerEmail || null,
          phone: buyerPhoneE164 || null,
          name: buyerName || null,
          qty,
          source: surface === "native" ? "buyer_app" : "buyer_web",
        });
        if (enrolled) {
          return jsonResponse(
            buildWaitlistOfferedEnvelope({
              ticketTypeId: tierId,
              waitlistEntryId: enrolled.waitlistEntryId,
              positionInWaitlist: enrolled.positionInWaitlist,
            }),
          );
        }
        // Waitlist disabled or enrollment failed — keep today's sold-out token.
        {
          const eventDateId = capacityEventDateIdFromError(sessionError);
          return jsonResponse(
            {
              error: "ticket_capacity_exceeded",
              detail: sessionError?.message,
              ...(eventDateId != null ? { eventDateId } : {}),
            },
            409,
          );
        }
      }
      if (
        typeof sessionError?.message === "string" &&
        sessionError.message.includes("ticket_capacity_exceeded")
      ) {
        const eventDateId = capacityEventDateIdFromError(sessionError);
        return jsonResponse(
          {
            error: "ticket_capacity_exceeded",
            detail: sessionError.message,
            ...(eventDateId != null ? { eventDateId } : {}),
          },
          409,
        );
      }
      if (
        typeof sessionError?.message === "string" &&
        sessionError.message.includes("by_date_not_supported_for_all_days")
      ) {
        return refuse({ error: "by_date_not_supported_for_all_days" }, 422);
      }
      // issue #3281 — the database refused a cancelled or past date.
      if (
        typeof sessionError?.message === "string" &&
        sessionError.message.includes("occurrence_not_available")
      ) {
        return refuse({ error: "occurrence_not_available" }, 422);
      }
      return jsonResponse(
        { error: "checkout_session_failed", detail: sessionError?.message },
        409,
      );
    }

    let session = sessionResult as Record<string, unknown>;
    await recordUnknownDiscountAttempt(session);
    const checkoutSessionId = String(session.checkoutSessionId ?? "");
    // issue #4522 E-4 — a replayed attempt's session comes from
    // issue_3859_resolve_checkout_attempt, which predates add-ons and carries
    // no extras. Read them from the session (as the create returned them), or
    // the replay prices the cart without its add-ons, its contract
    // fingerprint differs from the first call's and an unchanged add-on cart
    // is sent to "Please review your order".
    if (
      resolvedAttempt.error === null && resolvedAttempt.data !== null &&
      session.extrasTotalCents === undefined && checkoutSessionId.length > 0
    ) {
      const replayed = await replayedSessionExtras(() =>
        supabase.from("ticket_checkout_session_add_on_items")
          .select(REPLAY_EXTRAS_COLUMNS)
          .eq("checkout_session_id", checkoutSessionId)
          .order("ticket_add_on_id", { ascending: true })
      );
      if (replayed === null) {
        return jsonResponse({ error: "checkout_contract_unavailable" }, 409);
      }
      session = { ...session, ...replayed };
    }
    // Issue #4271 — one code pays once: a paid, cancelled or expired code
    // refuses the session under the code's row lock.
    if (doorPay !== null) {
      const linked = await linkDoorPaySession(
        supabase,
        doorPay,
        checkoutSessionId,
      );
      if (!linked.ok) {
        return jsonResponse(
          { error: "door_code_unavailable", status: linked.status },
          409,
        );
      }
    }
    let checkoutV2Fingerprint: string | null = null;
    let checkoutListSubtotalCents = Number(
      session.listSubtotalCents ?? session.totalCents ?? 0,
    );
    const checkoutDiscounts: Array<{
      id: string;
      kind: string;
      name: string;
      code: string | null;
      amountCents: number;
    }> = [];
    const discountById = new Map<string, typeof checkoutDiscounts[number]>();
    const collectDiscount = (entry: Record<string, unknown>): void => {
      const id = String(entry.discountId ?? entry.id ?? "");
      if (id.length === 0) return;
      const amount = Number(
        entry.amountMinor ?? entry.amountCents ?? entry.lineMinor ?? 0,
      );
      const prior = discountById.get(id);
      if (prior) {
        prior.amountCents += Number.isFinite(amount) ? amount : 0;
        return;
      }
      const normalized = {
        id,
        kind: String(entry.kind ?? "automatic"),
        name: String(entry.name ?? "Discount"),
        code: typeof entry.code === "string" ? entry.code : null,
        amountCents: Number.isFinite(amount) ? amount : 0,
      };
      discountById.set(id, normalized);
      checkoutDiscounts.push(normalized);
    };
    if (Array.isArray(session.discounts)) {
      for (const entry of session.discounts) {
        if (entry && typeof entry === "object") {
          collectDiscount(entry as Record<string, unknown>);
        }
      }
    } else {
      const storedItems = Array.isArray(session.lineItems)
        ? session.lineItems
        : Array.isArray(session.items)
        ? session.items
        : [];
      for (const item of storedItems) {
        if (!item || typeof item !== "object") continue;
        const applied = (item as Record<string, unknown>).applied;
        if (!Array.isArray(applied)) continue;
        for (const entry of applied) {
          if (entry && typeof entry === "object") {
            collectDiscount(entry as Record<string, unknown>);
          }
        }
      }
    }
    const checkoutDiscountIds = checkoutDiscounts.map((entry) => entry.id);
    const checkoutDiscountMetadata = checkoutDiscountIds.join(",").slice(
      0,
      500,
    );

    if (intakeBody.length > 0) {
      const intakeUploadSessionId = resolveIntakeUploadSessionId(
        body.intake_upload_session_id,
      );
      if (intakeUploadSessionId === null) {
        return jsonResponse({ error: "intake_upload_claim_invalid" }, 409);
      }
      const attached = await supabase.rpc("issue_3859_attach_intake_snapshot", {
        p_checkout_session_id: checkoutSessionId,
        p_event_id: eventId,
        p_buyer_user_id: userId,
        p_upload_session_id: intakeUploadSessionId,
        p_checkout_claim_key: idempotencyKey,
        p_checkout_attempt_id: isCheckoutV2 ? checkoutAttemptId : null,
        p_lines: lines,
        p_intake_form_data: intakeBody,
      });
      if (attached.error !== null || !Array.isArray(attached.data)) {
        const stale = attached.error?.message?.includes("intake_schema_stale");
        return jsonResponse(
          {
            error: stale
              ? "intake_schema_stale"
              : "intake_upload_claim_invalid",
          },
          409,
        );
      }
      canonicalIntakeFormData = attached.data;
    }

    // #4514 wave 5 — stash the answers against this session BEFORE any quote
    // bind, free finalization or provider I/O. The trigger
    // brand_form_finalize_checkout_answers makes them the order's response in
    // the same transaction that gives the session its order (paid and free).
    // If this write fails the reply is 409 and payment never starts.
    if (doorPay === null && parsedBrandForm.capable && !brandFormFailedOpen) {
      // #4541 R1.13: the stash step and the session release on refusal live in
      // brandFormCheckout.ts.
      const stashRefusal = await stashBrandFormOrRelease(supabase, {
        checkoutSessionId,
        eventId,
        parsed: parsedBrandForm,
        buyerUserId: userId,
        ticketLinkHash,
        checkOutcome: brandFormCheckOutcome,
      }, jsonResponse);
      if (stashRefusal !== null) return stashRefusal;
    }

    // #3859 checkout-v2 binds the normalized client intent to the canonical
    // server quote before any free finalization or provider I/O. The legacy
    // path never enters this block and remains byte-for-byte on its scalar
    // contract until the versioned clients ship in slice 4B.
    if (isCheckoutV2) {
      const sessionItems = Array.isArray(session.lineItems)
        ? session.lineItems as Array<Record<string, unknown>>
        : [];
      const requestedById = new Map(
        checkoutV2Lines!.map((line) => [line.ticketTypeId, line]),
      );

      const { data: contractSessionRow, error: contractSessionError } =
        await supabase.from("ticket_checkout_sessions")
          .select("created_at, multi_date_pricing_mode_snapshot")
          .eq("id", checkoutSessionId)
          .eq("event_id", eventId)
          .maybeSingle();
      // issue #3281 — the session's own dates and mode, so a replay is judged
      // by what was reserved rather than by the event's current settings.
      const { count: sessionDayCount, error: sessionDaysError } = await supabase
        .from("ticket_checkout_session_event_dates")
        .select("event_date_id", { count: "exact", head: true })
        .eq("checkout_session_id", checkoutSessionId);
      if (
        contractSessionError !== null ||
        sessionDaysError !== null ||
        typeof contractSessionRow?.created_at !== "string"
      ) {
        return jsonResponse({ error: "checkout_contract_unavailable" }, 409);
      }
      const sessionDayScope = {
        dayCount: sessionDayCount ?? 0,
        pricingMode: contractSessionRow.multi_date_pricing_mode_snapshot ??
          null,
      };

      const canonicalLines = sessionItems.map((item) => {
        const ticketTypeId = String(item.ticketTypeId ?? "");
        const requested = requestedById.get(ticketTypeId);
        return {
          ticketTypeId,
          quantity: Number(item.quantity),
          unitPriceCents: Number(item.unitPriceCents),
          listUnitPriceCents: Number(
            item.listUnitPriceCents ?? item.unitPriceCents,
          ),
          totalCents: Number(item.totalCents),
          paymentPlanChoice: requested?.paymentPlanChoice ?? "full" as const,
          ...(requested?.byDate !== undefined
            ? { byDate: requested.byDate }
            : {}),
          // issue #3281 — the extras asked for are part of the attempt's identity.
          ...(requested?.addOns !== undefined
            ? { addOns: requested.addOns }
            : {}),
          // issue #3281 S5 — so is how they ride a v2 plan (absent keeps
          // every fingerprint and RPC body byte-identical).
          ...(requested?.addonPaymentMode !== undefined
            ? { addonPaymentMode: requested.addonPaymentMode }
            : {}),
          expectedQuantity: requested === undefined
            ? undefined
            : expectedSessionLineQuantity(requested, sessionDayScope),
        };
      });
      const canonicalLineSetIsExact =
        canonicalLines.length === checkoutV2Lines!.length &&
        canonicalLines.every((line) =>
          requestedById.has(line.ticketTypeId) &&
          line.expectedQuantity === line.quantity &&
          Number.isInteger(line.quantity) && line.quantity > 0 &&
          Number.isInteger(line.unitPriceCents) && line.unitPriceCents >= 0 &&
          line.totalCents === line.unitPriceCents * line.quantity
        );
      if (!canonicalLineSetIsExact) {
        return await checkoutReviewResponse("lines");
      }


      const tierByTicketType = new Map(
        selectedTripTierRows.map((
          row,
        ) => [row.ticket_type_id, row.tier_metadata]),
      );
      // issue #4522 — a package with a v2 plan is planned by the database, so
      // the money math has one owner. NULL (switch off, or no v2 line) keeps
      // the legacy planner below, byte for byte.
      let planV2: TripPlanV2ContractPlan | null = null;
      if (tierRowsCarryPlanV2(selectedTripTierRows)) {
        const { data: planV2Data, error: planV2Error } = await supabase.rpc(
          "issue_4522_checkout_v2_plan",
          {
            p_checkout_session_id: checkoutSessionId,
            p_lines: canonicalLines.map((line) => ({
              ticketTypeId: line.ticketTypeId,
              paymentPlanChoice: line.paymentPlanChoice,
              ...(line.addonPaymentMode !== undefined
                ? { addonPaymentMode: line.addonPaymentMode }
                : {}),
            })),
          },
        );
        if (planV2Error !== null) {
          if (planV2Error.message?.includes("installment_plan_unavailable")) {
            return refuse({ error: "installment_plan_unavailable" }, 409);
          }
          return jsonResponse({ error: "checkout_contract_unavailable" }, 409);
        }
        try {
          planV2 = parseTripPlanV2ContractPlan(planV2Data);
        } catch {
          return jsonResponse({ error: "checkout_contract_unavailable" }, 409);
        }
      }
      let computedPlan: ReturnType<typeof computeMultiLineInstallmentPlan>;
      try {
        computedPlan = planV2 ?? computeMultiLineInstallmentPlan({
          bookedAt: new Date(contractSessionRow.created_at),
          lines: canonicalLines.map((line) => ({
            ticketTypeId: line.ticketTypeId,
            lineTotalCents: line.totalCents,
            paymentPlanChoice: line.paymentPlanChoice,
            template: tierByTicketType.get(line.ticketTypeId)?.installments ??
              null,
          })),
        });
      } catch (error) {
        if (error instanceof MultiLineInstallmentError) {
          return refuse({ error: error.code }, 409);
        }
        throw error;
      }
      if (computedPlan.hasInstallments && computedPlan.dueTodayCents <= 0) {
        return refuse({ error: "installment_deposit_invalid" }, 409);
      }
      try {
        checkoutListSubtotalCents = planV2 !== null
          ? planV2.dueTodayListCents
          : computeMultiLineInstallmentPlan({
            bookedAt: new Date(contractSessionRow.created_at),
            lines: canonicalLines.map((line) => ({
              ticketTypeId: line.ticketTypeId,
              lineTotalCents: line.listUnitPriceCents * line.quantity,
              paymentPlanChoice: line.paymentPlanChoice,
              template:
                tierByTicketType.get(line.ticketTypeId)?.installments ?? null,
            })),
          }).dueTodayCents;
      } catch (error) {
        if (error instanceof MultiLineInstallmentError) {
          return refuse({ error: error.code }, 409);
        }
        throw error;
      }

      // issue #3281 — the session priced the extras. Without a plan they are
      // paid today in full. On a v2 plan they ride it only when the database
      // planned them (#3281 S5, add_on_rollout.plan_enabled): `spread` add-on
      // cents already sit on the rows, the rest join today's charge.
      const extrasTotalCents = Number(session.extrasTotalCents ?? 0);
      if (!Number.isInteger(extrasTotalCents) || extrasTotalCents < 0) {
        return await checkoutReviewResponse("lines");
      }
      const addOnsOnPlan = addOnsRideContractPlan(
        planV2,
        extrasTotalCents,
        computedPlan.hasInstallments,
      );
      if (addOnsOnPlan === "refuse") {
        return refuse({ error: "extras_not_on_installments" }, 422);
      }
      const addOnScheduledCents = addOnsOnPlan === "on_plan" && planV2 !== null
        ? planV2.addOnScheduledCents
        : 0;
      checkoutListSubtotalCents += extrasTotalCents - addOnScheduledCents;
      const dueTodayCents = computedPlan.dueTodayCents + extrasTotalCents -
        addOnScheduledCents;
      const fullPriceCents = canonicalLines.reduce(
        (sum, line) => sum + line.totalCents,
        0,
      ) + extrasTotalCents;
      const currency = String(session.currency ?? "").trim().toUpperCase();
      const installmentSchedule = computedPlan.hasInstallments
        ? {
          fullPriceCents,
          // issue #3281 S5 — with add-ons on the plan, today's charge is the
          // deposit (today add-ons included); otherwise unchanged.
          depositCents: addOnsOnPlan === "on_plan"
            ? dueTodayCents
            : computedPlan.dueTodayCents,
          currency,
          installments: computedPlan.scheduled,
          // issue #4522 — v2 schedule facts (absent for legacy plans).
          ...(planV2 !== null ? planV2.summary : {}),
        }
        : null;
      checkoutV2Fingerprint = await sha256Hex(
        canonicalCheckoutV2FingerprintInput({
          eventId,
          checkoutAttemptId: checkoutAttemptId!,
          purchaseTermsAccepted: true,
          buyer: {
            userId,
            name: buyerName,
            email: buyerEmail,
            phoneE164: buyerPhoneE164,
            marketingOptIn,
          },
          providerInput: { surface },
          lines: canonicalLines.map((
            { expectedQuantity: _ignored, ...line },
          ) => line),
          eventDateId: anchorEventDateId ?? eventDateId,
          eventDateIds: orderedEventDateIds,
          bookedStartAt,
          bookedEndAt,
          partySize,
          discountCode,
          intakeFormData: canonicalIntakeFormData,
          quote: {
            currency,
            fullPriceCents,
            dueTodayCents,
            installmentSchedule,
          },
        }),
      );

      const { data: boundContract, error: bindError } = await supabase.rpc(
        "issue_3859_bind_checkout_contract",
        {
          p_checkout_session_id: checkoutSessionId,
          p_event_id: eventId,
          p_idempotency_key: idempotencyKey,
          p_checkout_attempt_id: checkoutAttemptId,
          p_checkout_fingerprint: checkoutV2Fingerprint,
          // Session units, which the line check above matched to the request.
          p_lines: canonicalLines.map((line) => ({
            ticketTypeId: line.ticketTypeId,
            quantity: line.quantity,
            paymentPlanChoice: line.paymentPlanChoice,
            ...(line.byDate !== undefined ? { byDate: line.byDate } : {}),
            ...(line.addOns !== undefined ? { addOns: line.addOns } : {}),
            // issue #3281 S5 — the bind re-plans the add-ons with this choice.
            ...(line.addonPaymentMode !== undefined
              ? { addonPaymentMode: line.addonPaymentMode }
              : {}),
          })),
          p_due_today_cents: dueTodayCents,
          p_full_price_cents: fullPriceCents,
          p_installment_schedule: installmentSchedule,
        },
      );
      if (bindError !== null || boundContract === null) {
        const detail = bindError?.message ?? "checkout_contract_bind_failed";
        if (
          detail.includes("checkout_fingerprint_conflict") ||
          detail.includes("checkout_lines_conflict")
        ) {
          return await checkoutReviewResponse("fingerprint");
        }
        return jsonResponse({ error: "checkout_contract_unavailable" }, 409);
      }
      const bound = boundContract as Record<string, unknown>;
      session = {
        ...session,
        totalCents: bound.totalCents,
        subtotalCents: bound.totalCents,
        listSubtotalCents: checkoutListSubtotalCents,
        installmentSchedule: bound.installmentSchedule,
      };
    }

    // #2947 slice 3 — after intake + v2 contract bind, join the room.
    // Still waiting ⇒ HTTP 200 kind:"queued". Admitted ⇒ fall through.
    // Released / duplicate ⇒ waitlist or checkout_in_progress; unregistered
    // holds are failed so infinity stock is not stranded.
    if (queueEngaged && queueDeviceTokenHash && checkoutSessionId) {
      const { error: tokenErr } = await supabase
        .from("ticket_checkout_sessions")
        .update({
          buyer_status_token_hash: await sha256Hex(buyerStatusToken),
          updated_at: new Date().toISOString(),
        })
        .eq("id", checkoutSessionId)
        .is("order_id", null);
      if (tokenErr) {
        console.error(
          "[ticket-checkout-create] queue path status token persist failed",
          tokenErr,
        );
        await releaseUnpaidSession(
          supabase,
          checkoutSessionId,
          "buyer_status_token_persist_failed",
        );
        return jsonResponse({
          error: "checkout_session_failed",
          detail: "buyer_status_token_persist_failed",
        }, 409);
      }
      const { data: joinData, error: joinErr } = await supabase.rpc(
        "issue_2947_queue_join",
        {
          p_checkout_session_id: checkoutSessionId,
          p_device_token_hash: queueDeviceTokenHash,
        },
      );
      const joinMsg = typeof joinErr?.message === "string"
        ? joinErr.message
        : "";
      const joinPastQueue = joinMsg.includes(
        "issue_2947_session_not_queued_hold",
      );
      if ((joinErr || !joinData) && !joinPastQueue) {
        console.error("[ticket-checkout-create] queue join failed", joinErr);
        await releaseUnpaidSession(
          supabase,
          checkoutSessionId,
          joinErr?.message ?? "queue_join_failed",
        );
        return jsonResponse({
          error: "checkout_session_failed",
          detail: joinErr?.message ?? "queue_join_failed",
        }, 409);
      }
      if (!joinPastQueue && joinData) {
        const join = joinData as Record<string, unknown>;
        if (join.duplicate === true) {
          // Same device already waiting on another hold — release this one.
          await releaseUnpaidSession(
            supabase,
            checkoutSessionId,
            "queue_duplicate_device",
          );
          return jsonResponse({ error: "checkout_in_progress" }, 409);
        }
        if (join.released === true) {
          const tierId = firstTicketTypeId(lines)!;
          const qty = totalRequestedQuantity(lines) ?? 1;
          const enrolled = await enrollWaitlistOffer(supabase, {
            eventId,
            ticketTypeId: tierId,
            email: buyerEmail || null,
            phone: buyerPhoneE164 || null,
            name: buyerName || null,
            qty,
            source: surface === "native" ? "buyer_app" : "buyer_web",
          });
          if (enrolled) {
            return jsonResponse(
              buildWaitlistOfferedEnvelope({
                ticketTypeId: tierId,
                waitlistEntryId: enrolled.waitlistEntryId,
                positionInWaitlist: enrolled.positionInWaitlist,
              }),
            );
          }
          return jsonResponse({ error: "checkout_unavailable" }, 409);
        }
        if (join.admitted !== true) {
          const tierId = firstTicketTypeId(lines)!;
          const cartQty = totalRequestedQuantity(lines) ?? 1;
          const { data: entryRow } = await supabase
            .from("ticket_queue_entries")
            .select("id")
            .eq("checkout_session_id", checkoutSessionId)
            .maybeSingle();
          const { data: tierRow } = await supabase
            .from("ticket_types")
            .select("quantity_total, sold_count, held_count")
            .eq("id", tierId)
            .maybeSingle();
          const total = Number(tierRow?.quantity_total ?? 0);
          const sold = Number(tierRow?.sold_count ?? 0);
          const held = Number(tierRow?.held_count ?? 0);
          // remaining AFTER this hold is already counted in held_count.
          // gettingOne uses the queue RPC's guarantee when present; otherwise
          // ahead + cart vs remaining-at-join including this hold.
          const remainingAtJoin = Math.max(total - sold - held + cartQty, 0);
          const aheadOfYou = Number(join.aheadOfYou ?? 0);
          const position = Number(join.queuePosition ?? aheadOfYou + 1);
          const { data: limitsRows } = await supabase.rpc(
            "issue_2947_queue_tier_limits",
            { p_ticket_type_id: tierId },
          );
          const limits = Array.isArray(limitsRows) ? limitsRows[0] : limitsRows;
          const rate = Number(
            (limits as Record<string, unknown> | null)
              ?.admission_rate_per_sec ?? 1,
          );
          const gettingOne = typeof join.gettingOne === "boolean"
            ? join.gettingOne
            : computeGettingOne(aheadOfYou, cartQty, remainingAtJoin);
          return jsonResponse(
            buildQueuedEnvelope({
              checkoutSessionId,
              queueEntryId: typeof entryRow?.id === "string"
                ? entryRow.id
                : checkoutSessionId,
              position,
              aheadOfYou,
              remainingAtJoin,
              gettingOne,
              estimatedWaitSeconds: estimatedWaitSeconds(aheadOfYou, rate),
              buyerStatusToken,
            }),
          );
        }
        // admitted === true → fall through (clock started).
      }
    }

    // ===================================================================
    // issue #2150 [duplicate free tickets on resubmit] — IDEMPOTENT REPLAY
    // OF AN ALREADY-COMPLETED FREE RESERVATION.
    // ===================================================================
    // Post-#2150 the session RPC no longer tombstones a completed ZERO-TOTAL
    // session; it returns that session verbatim, carrying `status:
    // 'free_completed'` and the `orderId` it already minted. That status is
    // unreachable from a fresh mint (the base RPC only ever answers
    // `pending_free` / `requires_payment` / `awaiting_web_redirect`), so this
    // branch is entered by exactly one thing: an identical free reservation
    // being submitted again after the first one COMPLETED — a refresh, a
    // back-navigation, a second tab.
    //
    // WHY IT SITS HERE, ABOVE THE STATUS-TOKEN UPDATE. The UPDATE below
    // overwrites `buyer_status_token_hash` with a freshly minted token's hash.
    // Running it first would (a) destroy the very hash the possession check
    // compares against, making the check unfalsifiable, and (b) silently
    // invalidate the REAL guest's token from their first submit, breaking
    // their `ticket-checkout-status` polling. A completed reservation's token
    // is never re-minted.
    //
    // A CONCURRENT double-tap does NOT arrive here: while the first request is
    // still in flight the session is `pending_free`, so the RPC's pre-existing
    // in-flight arm returns it with `orderId` NULL and the normal free arm
    // below runs (finalize is idempotent under its own row lock). That path is
    // untouched and needs no token.
    //
    // Nothing is re-run on this branch: no `biz_ticket_checkout_finalize`, no
    // `dispatchTicketConfirmation`, no `fireAdConversion`. The order, its
    // tickets, its two `ticket_order_notifications` rows and its ad conversion
    // were all created by the FIRST submit, and `notification-retry-sweeper`
    // owns redelivery of anything that failed to send.
    if (
      String(session.status ?? "") === "free_completed" &&
      String(session.orderId ?? "").length > 0
    ) {
      const replayedOrderId = String(session.orderId);
      // DISCLOSURE REQUIRES PROOF OF POSSESSION, NOT PROOF OF KNOWLEDGE.
      // The idempotency key is derived from the event, the buyer's email and
      // phone and the cart — all of which someone who knows the guest can type
      // into the form. Handing that caller the order and its QR payloads would
      // let them attend on the guest's pass, which `biz_ticket_scan` then marks
      // `used`, and the guest is refused at the door as a `duplicate`. That is
      // a denial of admission which did not exist before this issue.
      //
      // A signed-in session is proven by the JWT; an ANONYMOUS session must
      // present the buyer status token — the same secret that already gates
      // `ticket-checkout-status`. The database owns the decision so it is
      // provable against real rows rather than only against a fake.
      const { data: replayAuthorized, error: replayAuthError } = await supabase
        .rpc("issue_2150_free_replay_disclosure_authorized", {
          p_session_id: checkoutSessionId,
          p_buyer_user_id: userId,
          p_buyer_status_token_hash: presentedStatusTokenHash,
        });
      if (replayAuthError || replayAuthorized !== true) {
        // FAIL CLOSED ON DISCLOSURE, FAIL SAFE ON STATE. No order id, no
        // ticket, no QR payload leaves here — and NOTHING was minted, because
        // the RPC declined to tombstone regardless of who asked. Falling back
        // to tombstone-and-mint would hand this caller nothing but would hand
        // the GUEST a duplicate order, pass and confirmation, which is the
        // whole defect. The bounded token tells an honest client that the
        // reservation already exists without confirming anything about it.
        if (replayAuthError) {
          console.error(
            "[ticket-checkout-create] free replay authorization failed",
            checkoutSessionId,
            replayAuthError.message,
          );
        }
        return refuse({ error: "free_reservation_already_exists" }, 409);
      }
      const replayedConfirmation = await buildBuyerConfirmationPayload(
        supabase,
        {
          orderId: replayedOrderId,
          eventId: String(session.eventId ?? eventId),
          currency: String(session.currency ?? ""),
          logPrefix: "[ticket-checkout-create replay]",
        },
      );
      if (replayedConfirmation === null) {
        return jsonResponse({ error: "order_payload_failed" }, 500);
      }
      if (replayedConfirmation.tickets.length === 0) {
        // The RPC only returns a completed free session when a live ticket
        // exists for its order, so an empty canonical read-back is a real
        // inconsistency and must never be reported as a completed checkout.
        console.error(
          "[ticket-checkout-create] free replay order has no tickets",
          checkoutSessionId,
          replayedOrderId,
        );
        return jsonResponse(checkoutUnavailableResponse(), 409);
      }
      return jsonResponse({
        kind: "free_completed",
        orderId: replayedOrderId,
        checkoutSessionId,
        eventId: String(session.eventId ?? eventId),
        paymentStatus: "paid",
        totalCents: Number(session.totalCents ?? 0),
        currency: String(session.currency ?? ""),
        notificationStatus: "queued",
        ...replayedConfirmation,
        buyerPhoneE164,
        // Echoed, never re-minted: the caller proved possession WITH this
        // token, so returning it keeps their status polling working. A
        // signed-in caller who presented none simply gets none.
        ...(presentedStatusToken.length > 0
          ? { buyerStatusToken: presentedStatusToken }
          : {}),
      });
    }

    // ORCH-1072: persist the chosen occurrence onto the checkout session row's
    // metadata (validated above) so the booked event_date is recorded with the
    // session → order. Merged into the SAME UPDATE that writes the status token
    // (no extra round-trip). When eventDateId is null the metadata key is omitted
    // → byte-identical write to today (events/trips/one-off).
    const sessionUpdate: Record<string, unknown> = {
      buyer_status_token_hash: await sha256Hex(buyerStatusToken),
      updated_at: new Date().toISOString(),
    };
    // issue #2160 — `event_date_id` now carries the ANCHOR (the latest-ENDING
    // chosen day) whenever a day set was sent, and the client's top-level
    // `eventDateId` otherwise. `orders.event_date_id` therefore lands with NO
    // finalize change and the payout/refund control planes are untouched.
    //
    // `event_date_ids` is written for OBSERVABILITY ONLY. NOTHING may read it
    // as authority — `ticket_checkout_session_event_dates` (written by the RPC
    // under the event lock) is the authority, and `ticket_event_dates` is the
    // authority for what a pass admits.
    if (eventDateId !== null) {
      const existingMeta =
        typeof session.metadata === "object" && session.metadata !== null
          ? (session.metadata as Record<string, unknown>)
          : {};
      sessionUpdate.metadata = { ...existingMeta, event_date_id: eventDateId };
    }
    // ══ issue #2160 — THE ANCHOR OVERRIDES; IT DOES NOT REPLACE ════════════
    // The ORCH-1072 block above is left BYTE-IDENTICAL: its exact shape is
    // frozen by source pins T-A1/T-A4/T-A5 in
    // orch1072_experience_occurrence_checkout.test.ts and the experience
    // surface depends on it. #2160 writes AFTER it and therefore wins, which is
    // precisely the spec's rule — when a day set is present the client's
    // top-level `eventDateId` is IGNORED and the anchor is server-authoritative.
    //
    // The anchor is the LATEST-ENDING chosen day, so `orders.event_date_id`
    // lands with NO finalize change and the payout/refund control planes stay
    // untouched: a two-day order's money matures after the SECOND day ends,
    // never while day 2 is still unattended and still refundable.
    //
    // `event_date_ids` is OBSERVABILITY ONLY. Nothing may read it as authority —
    // `ticket_checkout_session_event_dates` (written by the RPC under the event
    // lock) is the authority for what was chosen, and `ticket_event_dates` is
    // the authority for what a pass admits.
    if (orderedEventDateIds.length > 0 && anchorEventDateId !== null) {
      const existingMeta =
        typeof session.metadata === "object" && session.metadata !== null
          ? (session.metadata as Record<string, unknown>)
          : {};
      sessionUpdate.metadata = {
        ...existingMeta,
        ...((sessionUpdate.metadata as Record<string, unknown> | undefined) ??
          {}),
        event_date_id: anchorEventDateId,
        event_date_ids: orderedEventDateIds,
      };
    }
    // issue #2689 — NEVER RE-MINT THE TOKEN OF A SESSION THAT ALREADY HAS AN
    // ORDER. `.is("order_id", null)` is the whole fix, and it is load-bearing.
    //
    // The note above says a concurrent double-tap "does NOT arrive here" and is
    // harmless because finalize is idempotent. Production disproved the second
    // half. When a duplicate enters the in-flight arm, this UPDATE blocks on the
    // session row lock that finalize holds, and lands AFTER finalize committed —
    // overwriting `buyer_status_token_hash` with a token that request is about to
    // throw away, because it goes on to refuse. The winner's token, already
    // returned to their browser, is silently dead.
    //
    // PROVEN on order c3f481a5: `attendance_identity_claim_armed_at` is NULL —
    // alone among five — so that guest's pass never reached the app and even
    // their email lacked its claim link. The row keeps the fingerprint: an
    // `updated_at` EARLIER than its own `completed_at`, which only a second
    // create can produce. Two such rows exist.
    //
    // The paid rail loses more: the overwritten hash makes
    // `ticket-checkout-confirm` answer 403 `buyer_status_token_invalid` when the
    // buyer returns from Stripe. Money and tickets are correct; the buyer simply
    // cannot be shown them.
    //
    // A session with an `order_id` is finished. Its token is the guest's
    // possession proof and belongs to whoever completed it. Nobody else re-mints
    // it — not a duplicate, not a retry, not a second tab.
    const { error: statusTokenError } = await supabase
      .from("ticket_checkout_sessions")
      .update(sessionUpdate)
      .eq("id", checkoutSessionId)
      .is("order_id", null);
    if (statusTokenError) {
      console.error(
        "[ticket-checkout-create] buyer status token persist failed",
        statusTokenError,
      );
      return jsonResponse(
        {
          error: "checkout_session_failed",
          detail: "buyer_status_token_persist_failed",
        },
        409,
      );
    }

    // ISSUE-865 WP-C threading — DECOUPLED, best-effort, FAIL-OPEN (P2-1 rework).
    // The attribution_click_id write MUST NEVER sit on the fatal checkout-creation
    // path (it is written AFTER the fatal status-token UPDATE + its 409 guard, in
    // its own error-swallowing helper). If the column is absent (edge fns deployed
    // before migration 20270106000865 applies) OR the write fails for ANY reason,
    // attribution is simply skipped — the checkout completes normally. For non-ad
    // traffic (attributionClickId null) the helper no-ops → byte-identical.
    const attributionClickId = typeof body.attribution_click_id === "string" &&
        body.attribution_click_id.length > 0
      ? body.attribution_click_id
      : null;
    await persistCheckoutAdContext(supabase as never, checkoutSessionId, {
      clickId: attributionClickId,
      fbp: typeof body.fbp === "string" ? body.fbp : null,
      fbc: typeof body.fbc === "string" ? body.fbc : null,
      scid: typeof body.scid === "string" ? body.scid : null,
      ttp: typeof body.ttp === "string" ? body.ttp : null,
      trackingOptOut: body.ad_tracking_opt_out === true,
      clientIpAddress: checkoutClientIp(req),
      clientUserAgent: req.headers.get("user-agent") ??
        (typeof body.client_user_agent === "string"
          ? body.client_user_agent
          : null),
    });
    // #4238 W4-1 (D20): the finalize-time conversion reads this to keep a
    // native app purchase off the website ad lanes. Own fail-open write.
    await persistCheckoutSurface(supabase as never, checkoutSessionId, surface);
    // #4928 S1: the buyer's unfinished checkout moves to the payment step. Fail-open no-op
    // without an unfinishedKey.
    await linkUnfinishedCheckout(
      supabase as never,
      body.unfinishedKey,
      eventId,
      checkoutSessionId,
    );
    scheduleCheckoutAdStart(
      fireAdCheckoutStart(supabase as never, checkoutSessionId),
    );
    await persistSiteAttributionToken(
      supabase,
      checkoutSessionId,
      body.site_attribution_token,
    );

    const totalCents = Number(session.totalCents ?? 0);
    // ORCH-1034 — the session/ticket currency (ticket → event currency). This is
    // the LEGACY charge-currency source; post-migration the AUTHORITATIVE charge
    // currency is the brand's settlement currency (pricing.pricing_currency,
    // resolved below). We keep this only as a same-currency cross-check + the
    // zero-amount/free-path display fallback before pricing is resolved.
    const sessionCurrency = String(session.currency ?? "GBP").toLowerCase();

    // Resolve the provider before free/paid diverge. Referral attribution is
    // frozen at create because its share is part of the provider application
    // fee; retries reuse the database winner rather than re-crediting someone.
    const { data: providerProbeRows, error: providerProbeError } =
      await supabase
        .rpc(
          "resolve_event_pricing_inputs",
          { p_event_id: eventId },
        );
    const providerProbeAvailable = providerProbeError === null &&
      Array.isArray(providerProbeRows) && providerProbeRows.length > 0;
    if (
      !providerProbeAvailable && totalCents > 0
    ) {
      console.error(
        "[ticket-checkout-create] provider pricing lookup failed",
        providerProbeError,
      );
      return jsonResponse({ error: "pricing_config_unavailable" }, 409);
    }
    const providerProbe = (providerProbeAvailable ? providerProbeRows[0] : {
      payment_provider: "stripe",
      payment_country: null,
      pricing_currency: session.currency ?? "GBP",
    }) as {
      payment_provider: string | null;
      payment_country: string | null;
      pricing_currency: string | null;
      [key: string]: unknown;
    };
    const providerRouting = resolveProviderRouting(providerProbe);
    const installmentSnapshot = session.installmentSchedule !== null &&
        typeof session.installmentSchedule === "object" &&
        !Array.isArray(session.installmentSchedule)
      ? session.installmentSchedule as Record<string, unknown>
      : null;
    const fullPlanMinor = Number(installmentSnapshot?.fullPriceCents);
    const referralEligibleMinor = Number.isSafeInteger(fullPlanMinor) &&
        fullPlanMinor >= 0
      ? fullPlanMinor
      : totalCents;
    let referralAttribution: ReferrerResolution;
    try {
      const createBrandId = typeof session.brandId === "string"
        ? session.brandId
        : eventBrandId;
      const referralInput = {
        brandId: createBrandId ?? "00000000-0000-4000-8000-000000000000",
        listingKind: "event",
        listingId: eventId,
        orderKind: "ticket",
        buyer: {
          userId,
          emailNorm: buyerEmail || null,
          phoneE164: buyerPhoneE164,
        },
        typedCode: discountCode,
        visitorKey,
        eligibleMinor: referralEligibleMinor,
        brandRail: providerRouting.provider,
        currency: (providerProbe.pricing_currency ?? session.currency ?? "")
          .toString().toUpperCase(),
        nowIso: new Date().toISOString(),
      } as const;
      const resolvedReferral = createBrandId === null
        ? emptyReferrerResolution(referralInput)
        : await resolveReferrerFromSupabase(supabase, referralInput);
      if (createBrandId === null) {
        // A pre-R2 session envelope has no brand context and therefore cannot
        // carry a referral decision. Preserve a non-crediting snapshot.
        referralAttribution = resolvedReferral;
      } else {
        const frozen = await supabase.rpc(
          "issue_3872_freeze_ticket_referral_snapshot",
          {
            p_checkout_session_id: checkoutSessionId,
            p_event_id: eventId,
            p_snapshot: resolvedReferral,
          },
        );
        if (
          frozen.error !== null || frozen.data === null ||
          typeof frozen.data !== "object"
        ) {
          throw new Error(
            frozen.error?.message ?? "referral_snapshot_freeze_failed",
          );
        }
        referralAttribution = frozen.data as ReferrerResolution;
      }
    } catch (error) {
      console.error(
        "[ticket-checkout-create] referral create failed",
        error,
      );
      return jsonResponse({ error: "referral_attribution_unavailable" }, 409);
    }

    // ORCH-1006 Slice 2 (SPEC §C.4): the native-preview "addressMissing" early
    // return is DELETED. Preview now always computes the full venue-sourced all-in
    // with NO buyer address (WYSIWYP) — it flows through the same engine path as
    // create below, so the cart sticky bar shows the exact PaymentSheet total.

    // ORCH-0869 [Tr3 Installment Payments]: when the session RPC returns an
    // installmentSchedule (trip with payment plan), the deposit PI must save
    // the buyer's PaymentMethod off-session for the cron to charge future
    // installments. This is a NO-OP until Stage 1b RPC amendment lands —
    // until then session.installmentSchedule is always undefined.
    // Stage 1b: `biz_ticket_checkout_create_session` amended to return
    // installmentSchedule from trip_pricing_tiers.tier_metadata.installments.
    const isInstallmentPlan = session.installmentSchedule !== null &&
      session.installmentSchedule !== undefined;
    const referralShareOnCurrentPayment = referralShareForPayment(
      referralAttribution,
      0,
      Math.min(totalCents, referralAttribution.eligibleMinor),
    );

    if (totalCents === 0) {
      // issue #2694 — THE PRE-GATE STAYS, and this comment is why.
      //
      // It looks redundant: `biz_ticket_checkout_finalize` already handles an
      // already-finalized session correctly, above its own sale-truth gate. So
      // the obvious change is to delete this call and branch on finalize's
      // outcome instead — which is exactly what was first proposed here.
      //
      // THAT WOULD HAVE BEEN THE WORST POSSIBLE CHANGE. On a concurrent
      // duplicate the session RPC's in-flight arm returns a stale
      // `pending_free`, so the #2150 possession branch above is skipped — by
      // design; that path is documented as needing no token. This gate is then
      // the ONLY thing between the caller and finalize's already-finalized arm,
      // and it decides by timing: pass, and the edge reads the winner's tickets
      // and renders their QR images for whoever asked; fail, and the guest who
      // owns them is told the sale is gone.
      //
      // A coin flip between disclosing a stranger's pass and lying to its
      // owner. Deleting the gate removes the coin and always discloses. Nothing
      // else stands behind it — no JWT is required, no code is sent to the
      // buyer, and the targeting key is taken verbatim from the request body.
      //
      // So the gate stays, and the replay case is now handled properly below:
      // finalize reports `replayed`, and a replay must PROVE POSSESSION exactly
      // as the #2150 branch does before anything is disclosed.
      const { data: freeAuthorized, error: freeAuthError } = await supabase.rpc(
        "issue_1930_ticket_session_authorized",
        { p_session_id: checkoutSessionId, p_event_id: eventId },
      );
      if (freeAuthError || freeAuthorized !== true) {
        return jsonResponse(checkoutUnavailableResponse(), 409);
      }
      let qrPepper: string;
      try {
        qrPepper = qrTokenPepper();
      } catch {
        return refuse({ error: "qr_token_pepper_missing" }, 500);
      }
      // Issue #3872 (F2) — free orders carry the same explicit totals (all zero)
      // and a breakdown recording the event's pricing configuration. Best
      // effort: a pricing-config read failure never blocks a free ticket.
      {
        const freePricing = providerProbe as {
          pass_tax?: boolean;
          pass_mingla_fee?: boolean;
          pass_service_fee?: boolean;
          pricing_region?: string | null;
          pricing_currency?: string | null;
          payment_provider?: string | null;
          effective_take_rate_bps?: number;
          take_rate_source?: "brand_override" | "platform_default";
        };
        const freeRegionRaw = (freePricing?.pricing_region ?? "").trim()
          .toUpperCase();
        const freeRegion: PricingRegion = freePricing?.payment_provider ===
            "paystack"
          ? "NG"
          : (["GB", "US", "EU", "CH"].includes(freeRegionRaw)
            ? freeRegionRaw as PricingRegion
            : "GB");
        await persistTicketSessionMoneyTruth(
          supabase,
          checkoutSessionId,
          withDiscounts(
            freeCheckoutBreakdown({
              region: freeRegion,
              currency: String(
                freePricing?.pricing_currency ?? session.currency ?? "",
              ).toLowerCase(),
              switches: {
                pass_tax: freePricing?.pass_tax === true,
                pass_mingla_fee: freePricing?.pass_mingla_fee === true,
                pass_service_fee: freePricing?.pass_service_fee === true,
              },
              effectiveTakeRateBps: Number(
                freePricing?.effective_take_rate_bps ?? 0,
              ),
              takeRateSource: freePricing?.take_rate_source ??
                "platform_default",
            }),
            {
              listSubtotalCents: checkoutListSubtotalCents,
              discounts: checkoutDiscounts,
            },
          ),
          undefined,
          checkoutListSubtotalCents,
        );
      }
      const { data: finalized, error: finalizeError } = await supabase.rpc(
        "biz_ticket_checkout_finalize",
        {
          p_checkout_session_id: checkoutSessionId,
          p_stripe_payment_intent_id: null,
          p_stripe_charge_id: null,
          p_stripe_payment_method_type: "free",
          p_qr_token_pepper: qrPepper,
        },
      );
      if (finalizeError || !finalized) {
        console.error(
          "[ticket-checkout-create] free finalize failed",
          finalizeError,
        );
        return jsonResponse(
          { error: "checkout_finalize_failed", detail: finalizeError?.message },
          409,
        );
      }
      // issue #2136 [free-ticket checkout] — BRANCH ON THE OUTCOME, NOT ON
      // OBJECT TRUTHINESS.
      //
      // `biz_ticket_checkout_finalize` always resolves to a jsonb envelope, so
      // the `!finalized` guard above can only ever catch a transport failure.
      // `{"outcome":"unavailable"}` and `{"outcome":"paid_reversal_pending"}`
      // are BOTH truthy objects that describe a finalize which created NO
      // order — and until this change they fell straight through into a 200
      // labelled `free_completed`. The guest was told a ticket that does not
      // exist had been reserved. Only `outcome === 'finalized'` may be
      // reported as a completed free checkout.
      const finalizedRecord = finalized as Record<string, unknown>;
      const finalizeOutcome = typeof finalizedRecord.outcome === "string"
        ? finalizedRecord.outcome
        : "";
      // issue #2694 — A REPLAY MUST PROVE POSSESSION BEFORE ANYTHING IS SHOWN.
      //
      // `replayed === true` means this call minted NOTHING: the order already
      // existed and finalize simply handed it back. That is the arm a
      // concurrent duplicate lands on, and it is reached WITHOUT the #2150
      // possession branch above, because the session still read `pending_free`
      // when it was loaded.
      //
      // So the same proof #2150 demands is demanded here, from the same
      // function, with the same fail-closed shape. An honest guest re-submitting
      // holds their token and is served; anyone else is refused, and the refusal
      // discloses nothing — not the order id, not a ticket, not a QR payload.
      //
      // Checked on the BOOLEAN, never on the absence of a `tickets` key. The two
      // arms did already differ in shape, but hanging a disclosure decision on a
      // missing field is exactly the kind of implicit contract that stops being
      // true without anybody noticing.
      if (finalizedRecord.replayed === true) {
        const { data: replayOk, error: replayErr } = await supabase.rpc(
          "issue_2150_free_replay_disclosure_authorized",
          {
            p_session_id: checkoutSessionId,
            p_buyer_user_id: userId,
            p_buyer_status_token_hash: presentedStatusTokenHash,
          },
        );
        if (replayErr || replayOk !== true) {
          if (replayErr) {
            console.error(
              "[ticket-checkout-create] replay authorization failed",
              checkoutSessionId,
              replayErr.message,
            );
          }
          // FAIL CLOSED ON DISCLOSURE, FAIL SAFE ON STATE — the #2150 shape.
          // Nothing was minted by this call, so nothing is undone; the caller is
          // simply told the reservation exists without being shown it.
          return refuse({ error: "free_reservation_already_exists" }, 409);
        }
      }
      if (finalizeOutcome === "unavailable") {
        // The sale lost current truth between session-create and finalize (or
        // the session vanished). Nothing was minted and nothing was charged.
        console.error(
          "[ticket-checkout-create] free finalize unavailable",
          checkoutSessionId,
        );
        return jsonResponse(checkoutUnavailableResponse(), 409);
      }
      if (finalizeOutcome === "paid_reversal_pending") {
        // Mirrors the paid path's handling verbatim in shape:
        // ticket-checkout-confirm/index.ts returns HTTP 409 with the bounded
        // `checkout_unavailable` token for this exact outcome. The database
        // owns the reversal/revocation bookkeeping; the Edge only reports the
        // bounded state. Post-#2136 a free session cannot reach this outcome
        // (the no-value arm answers `unavailable` instead) — it is kept as an
        // explicit handled branch so a future contract change surfaces here
        // rather than as a fake success.
        console.error(
          "[ticket-checkout-create] free finalize reversal-pending",
          checkoutSessionId,
          String(finalizedRecord.reversalReason ?? ""),
        );
        return jsonResponse(checkoutUnavailableResponse(), 409);
      }
      if (finalizeOutcome !== "finalized") {
        console.error(
          "[ticket-checkout-create] free finalize unknown outcome",
          checkoutSessionId,
          finalizeOutcome,
        );
        return jsonResponse(
          {
            error: "checkout_finalize_failed",
            detail: finalizeOutcome.length > 0
              ? `unexpected_outcome:${finalizeOutcome}`
              : "missing_outcome",
          },
          409,
        );
      }
      const orderId = String(finalizedRecord.orderId ?? "");
      if (orderId.length === 0) {
        console.error(
          "[ticket-checkout-create] free finalize returned no order",
          checkoutSessionId,
        );
        return jsonResponse(
          { error: "checkout_finalize_failed", detail: "order_missing" },
          409,
        );
      }
      const freeConfirmation = await buildBuyerConfirmationPayload(supabase, {
        orderId,
        eventId: String(finalizedRecord.eventId ?? eventId),
        currency: String(finalizedRecord.currency ?? session.currency ?? ""),
        logPrefix: "[ticket-checkout-create free]",
      });
      if (freeConfirmation === null) {
        return jsonResponse({ error: "order_payload_failed" }, 500);
      }
      if (freeConfirmation.tickets.length === 0) {
        console.error(
          "[ticket-checkout-create] free finalize order has no tickets",
          checkoutSessionId,
          orderId,
        );
        return jsonResponse(
          { error: "checkout_finalize_failed", detail: "tickets_missing" },
          409,
        );
      }
      // issue #2694 — NOT ON A REPLAY. The order, its tickets, its two
      // `ticket_order_notifications` rows and its ad conversion were all created
      // by the FIRST submit. Re-dispatching would send the guest a second
      // confirmation for one reservation, and re-firing the conversion would
      // double-count it. This is the same rule the #2150 replay branch already
      // states; it now also holds on the path that reaches finalize.
      if (finalizedRecord.replayed !== true) {
        // issue #2695 — NOT AWAITED. The buyer is told they are in as soon as
        // the ticket exists; the email and SMS follow on their own.
        //
        // Measured over 34 real purchases: the buyer waited 5 670 ms at p50, of
        // which 3 774 ms — 66% — was this call rendering and sending an email TO
        // THEM. They watched a spinner while a message about the thing that had
        // already succeeded went out. That dead time is also what made people tap
        // twice, which is #2689.
        //
        // SAFE BECAUSE THE WORK IS ALREADY DURABLE, not because the fetch is
        // reliable. `issue_1930_ticket_checkout_finalize_base` inserts both
        // `ticket_order_notifications` rows INSIDE its own transaction, before
        // this call exists. Dispatch consumes rows; it does not create them. The
        // worst case is a LATE email, never a lost one:
        // `orch_0788_notification_retry_sweeper` runs every 5 minutes and
        // collects a `pending` row once it is 5 minutes old.
        //
        // That backstop had NEVER fired in production — no `pending` row has ever
        // existed — and its own contract suite was red on main and registered in
        // no CI lane. #2695 repaired and registered it FIRST, and added the
        // behavioural case for the never-attempted arm this now depends on.
        // Leaning on an unguarded backstop would have been the same mistake in a
        // new place.
        //
        // Un-awaited work does complete on this runtime: 145 of 145 orders in ten
        // days carry an `ad_conversions` row written by the `void`ed call below,
        // landing seconds AFTER the response was emitted.
        void dispatchTicketConfirmation(orderId).catch((dispatchErr) => {
          // Never silent. The #2579 lesson: a swallowed error is a decision not
          // to FAIL, not a decision not to TELL ANYONE.
          console.error(
            "[ticket-checkout-create] confirmation dispatch failed (sweeper will retry)",
            orderId,
            dispatchErr instanceof Error
              ? dispatchErr.message
              : String(dispatchErr),
          );
        });

        // issue #2695 — the buyer's PUSH, which the free rail never fired. The
        // paid rail gets it via `fireOrderFinalizeNotifications`; the free rail
        // called nothing, so a signed-in guest reserving a free ticket got no
        // push and no in-app row.
        //
        // SCOPED to the buyer's push rather than calling
        // `fireOrderFinalizeNotifications` wholesale, which would ALSO start
        // firing the organiser's `business.order_paid` and the capacity alerts —
        // none of which have ever fired for a free order (2 rows lifetime against
        // 147). Notifying organisers about every free RSVP is a product decision,
        // not a side effect of a latency fix. Filed, not smuggled.
        //
        // HONEST SCOPE: this reaches 9 of 142 free buyers. The other 133 are
        // ANONYMOUS and have no account to push to — the helper returns early for
        // them. For those buyers the confirmation SCREEN is the immediate
        // notification, which is precisely what the change above makes ~3.8s
        // faster, and the email remains their durable copy.
        void fireBuyerPurchaseConfirmationPush(supabase as never, {
          orderId,
          eventId,
          brandId: typeof session.brandId === "string" ? session.brandId : null,
          eventTitle,
        }).catch((pushErr) => {
          console.warn(
            "[ticket-checkout-create] buyer confirmation push failed (non-fatal)",
            pushErr instanceof Error ? pushErr.message : String(pushErr),
          );
        });

        // #4931 N2 — the host's "Free ticket" notice (owner, admins and event
        // managers; finance never, O4), grouped per listing in 10-minute
        // spells (O3). The server decides who hears it and skips a door,
        // comp or paid order. NOT AWAITED, like the two calls above; a failure
        // is logged and never touches the buyer's ticket.
        void Promise.resolve(
          supabase.rpc("issue_4931_enqueue_free_ticket_notice", {
            p_order_id: orderId,
          }),
        ).then(({ error: freeNoticeErr }) => {
          if (freeNoticeErr) {
            console.warn(
              "[ticket-checkout-create] free ticket host notice failed (non-fatal)",
              orderId,
              freeNoticeErr.message,
            );
          }
        }).catch((freeNoticeErr: unknown) => {
          console.warn(
            "[ticket-checkout-create] free ticket host notice threw (non-fatal)",
            freeNoticeErr instanceof Error
              ? freeNoticeErr.message
              : String(freeNoticeErr),
          );
        });
      }
      // ISSUE-865 WP-B — ad-conversion CAPI send for the FREE-order path (its own
      // finalize; no webhook backup). FIRE-AND-FORGET (NOT awaited) so the buyer's
      // create response is never delayed — this path is on the buyer's tap→confirm
      // wait. Idempotent + fail-open; value_cents = 0 for a free RSVP. event_id
      // = orderId.
      if (finalizedRecord.replayed !== true) {
        // #4238 W1-5: the free order finalized now; that is the action time.
        // #4238 P1-1: scheduled through the injectable seam (waitUntil on the
        // edge runtime), never a bare `void` that outlives the request.
        const freeAdWork = fireAdConversion(supabase as never, {
          orderId,
          surface: "web",
          eventTimeMs: Date.now(),
        })
          .catch(
            (adConvErr) => {
              console.warn(
                "[ticket-checkout-create] ad-conversion fire failed (non-fatal):",
                adConvErr instanceof Error
                  ? adConvErr.message
                  : String(adConvErr),
              );
            },
          );
        const freeAdPending = scheduleAdWorkDefault(freeAdWork);
        if (freeAdPending) await freeAdPending;
        // #3682 — free RSVP auto-follow from the persisted session buyer, not
        // the request auth uid (idempotency can reuse another session).
        void (async () => {
          const { data: followSession } = await supabase
            .from("ticket_checkout_sessions")
            .select("buyer_user_id, brand_id")
            .eq("id", checkoutSessionId)
            .maybeSingle();
          await autoFollowBrandBestEffort(supabase as never, {
            userId: (followSession?.buyer_user_id as string | null) ?? null,
            brandId: (followSession?.brand_id as string | null) ??
              (typeof session.brandId === "string" ? session.brandId : null),
            source: "rsvp",
            orderId,
          });
        })();
      }
      // issue #2136 — the envelope is spread FIRST and every field the buyer
      // contract (`TicketCheckoutFreeCompleted`) declares is then written
      // explicitly, so the idempotent-replay arm — which answers only
      // `{outcome,orderId}` — can no longer produce `tickets: undefined`,
      // `totalCents: NaN` or a missing currency on the confirm screen.
      return jsonResponse({
        kind: "free_completed",
        ...finalizedRecord,
        orderId,
        checkoutSessionId,
        eventId: String(finalizedRecord.eventId ?? eventId),
        paymentStatus: "paid",
        totalCents: Number(finalizedRecord.totalCents ?? totalCents),
        currency: String(finalizedRecord.currency ?? session.currency ?? ""),
        notificationStatus: String(
          finalizedRecord.notificationStatus ?? "queued",
        ),
        ...freeConfirmation,
        buyerPhoneE164,
        // issue #2694 — ON A REPLAY, ECHO WHAT THEY PROVED WITH.
        //
        // `buyerStatusToken` here is freshly minted every request, but the
        // status-token UPDATE carries `.is("order_id", null)` (#2689), so on a
        // completed session it no-ops and this token's hash was NEVER STORED.
        // Returning it would hand the guest a key that opens nothing: status
        // polling, the attendance claim and any future replay would all fail
        // against a hash that does not exist.
        //
        // They reached this line by presenting a token that matched, so echo
        // that one back. It is the one the row actually holds.
        buyerStatusToken: finalizedRecord.replayed === true
          ? presentedStatusToken
          : buyerStatusToken,
      });
    }

    // Issue #3645 (bundle C) — a paid basket whose charge, after its discounts,
    // is under the provider's minimum is refused here, once for every rail
    // (web Stripe, native Stripe, Paystack, door pay): before the capped-
    // discount hold is stretched, before any provider-attempt claim and before
    // any provider call. The session is released at once (status failed,
    // expires now), so its seats and any capped-code use come back for the
    // corrected basket instead of staying held. A current cart never gets
    // here: its quote carried `providerMinimum` and it offered no Pay.
    {
      const floorProvider = providerRouting.provider === "paystack"
        ? "paystack" as const
        : "stripe" as const;
      const floorPricing = providerProbe as unknown as TicketFloorPricingRow;
      const floorCurrency = floorProvider === "paystack"
        ? (providerRouting.currency || "NGN")
        : String(floorPricing.pricing_currency ?? sessionCurrency);
      // Two Paystack refusals keep winning, as the quote's own order has
      // them: an old native binary still gets 426 upgrade_required, and a
      // brand with no VAT country still gets brand_setup_incomplete (its VAT,
      // and so its floor amount, is not known). Both refuse before any
      // provider call, in the Paystack arm below.
      const paystackRefusesFirst = floorProvider === "paystack" &&
        ((surface === "native" && body.returnContract !== "host_v1") ||
          vatCountryMissing(
            providerProbe as unknown as Parameters<typeof vatCountryMissing>[0],
            "paystack",
          ));
      const belowFloor = paystackRefusesFirst
        ? null
        : ticketCreateProviderMinimum({
          provider: floorProvider,
          baseCents: totalCents,
          pricing: floorPricing,
          chargeCurrency: floorCurrency,
          serviceFeeBps: MINGLA_SERVICE_FEE_BPS,
        });
      // A replayed session that already has a provider attempt, a payment
      // reference or an order (only possible for a checkout opened before
      // this check shipped) keeps the existing replay and payment-state path:
      // refusing it would tell a buyer who may have paid that nothing was
      // charged. An unreadable row is treated the same way (never refuse on a
      // guess); the provider then answers as it did before.
      const floorRefusable = belowFloor !== null &&
        await sessionHasNoProviderLink(supabase, checkoutSessionId);
      if (belowFloor !== null && floorRefusable) {
        logTicketFloorRefusal({
          eventId,
          provider: floorProvider,
          baseCents: totalCents,
          minimum: belowFloor,
          hasDiscount: checkoutDiscounts.length > 0,
        });
        await releaseUnpaidSession(
          supabase,
          checkoutSessionId,
          CHECKOUT_BELOW_PROVIDER_MINIMUM,
        );
        return refuse({
          error: CHECKOUT_BELOW_PROVIDER_MINIMUM,
          minCents: belowFloor.minCents,
          currency: belowFloor.currency,
        }, 422);
      }
    }

    // Issue #4624 item 5a (D-5a) — every paid rail (web Stripe, native Stripe,
    // Paystack) reaches here before its provider object exists. A capped
    // discount's hold is stretched to cover the payment page (door code end, or
    // Stripe's 30-minute floor) plus a 2-minute margin, and the web page then
    // closes at the same time. No capped discount: nothing moves and the page
    // keeps today's 24 hours. A failed extend fails closed, before any provider
    // call, so no payment can outlive an unextended hold.
    const discountPageEndsMs = cappedDiscountPageEndsMs(
      doorPay !== null ? doorStripeExpiresAt(doorPay) : null,
    );
    // Only a basket that holds a capped discount makes the call (P2-2).
    const discountHold = sessionHasCappedDiscount(session)
      ? await extendCappedDiscountHold(
        supabase,
        checkoutSessionId,
        discountPageEndsMs,
      )
      : NO_DISCOUNT_HOLD;
    if (!discountHold.ok) {
      console.error(
        "[ticket-checkout-create] capped discount hold extend failed",
        discountHold.detail,
      );
      return jsonResponse(
        {
          error: "checkout_session_create_failed",
          detail: "discount_hold_extend_failed",
        },
        500,
      );
    }

    // ===================================================================
    // META-ORCH-1076 [Paystack Africa] — PAYSTACK ARM (NGN), additive branch.
    // ===================================================================
    // The provider row above is shared by free, Paystack and Stripe so the
    // referral snapshot and the provider object cannot disagree on rail. If
    // this is a Paystack brand, run the entire
    // Paystack flow and return; otherwise fall through to the untouched Stripe
    // arm. The Paystack arm runs BEFORE the Stripe-specific stripe_account_not_ready
    // gate because a Paystack brand has no connected account (stripeAccountId is
    // NULL by design — the session RPC, post-migration, sets it NULL for Paystack).
    if (providerRouting.provider === "paystack") {
      // #2050 hard-host cutover: an old native binary would wait for
      // the retired hostname after Paystack. Refuse only that unsafe rail,
      // before Paystack is initialized; Stripe and browser checkout are intact.
      if (surface === "native" && body.returnContract !== "host_v1") {
        return jsonResponse(
          { error: "upgrade_required", requiredReturnContract: "host_v1" },
          426,
        );
      }
      // Full Paystack create flow. All-in math via the SAME engine
      // (computeBuyerSubtotal + computeConfigVat); finalize is deferred to
      // paystack-webhook → biz_ticket_checkout_finalize (no order minted here).
      const pricing = (providerProbe as unknown) as {
        pass_tax: boolean;
        pass_mingla_fee: boolean;
        pass_service_fee: boolean;
        pricing_region: string | null;
        pricing_currency: string | null;
        effective_take_rate_bps: number;
        take_rate_source: "brand_override" | "platform_default";
        payment_provider: string | null;
        payment_country: string | null;
        paystack_subaccount_code: string | null;
        vat_rate_bps: number | null;
      };

      // #4389 I-4389-NO-ZERO-VAT-FALLBACK — no VAT country, no checkout.
      if (vatCountryMissing(pricing, "paystack")) {
        return jsonResponse({ error: BRAND_SETUP_INCOMPLETE }, 409);
      }

      // Currency must be NGN (Phase 1 = Nigeria only). Fail clean otherwise.
      const psCurrency = (providerRouting.currency || "NGN").toUpperCase();
      if (psCurrency !== "NGN") {
        console.error(
          "[ticket-checkout-create] paystack brand with non-NGN currency",
          { eventId, currency: psCurrency },
        );
        return jsonResponse(
          {
            error: "pricing_config_unavailable",
            detail: "paystack_currency_must_be_ngn",
          },
          409,
        );
      }

      const psSwitches: PricingSwitches = {
        pass_tax: pricing.pass_tax,
        pass_mingla_fee: pricing.pass_mingla_fee,
        pass_service_fee: pricing.pass_service_fee,
      };
      // region "NG" → exclusive VAT, computed in-engine (no Stripe round-trip).
      const psEngineInput: ComputeAllInInput = {
        baseCents: totalCents, // engine works in minor units; NGN minor unit = kobo
        switches: psSwitches,
        region: "NG",
        currency: "NGN",
        effectiveTakeRateBps: pricing.effective_take_rate_bps,
        takeRateSource: pricing.take_rate_source,
        serviceFeeBps: MINGLA_SERVICE_FEE_BPS,
      };
      const psSubtotal = computeBuyerSubtotal(psEngineInput);
      const { taxCents: psTaxCents, buyerTotalCents: psBuyerTotalCents } =
        computeConfigVat(
          psSubtotal.buyerSubtotalCents,
          pricing.vat_rate_bps ?? 0,
          psSwitches.pass_tax,
        );
      // Issue #4271 — a door code charges exactly what it showed.
      if (doorPay !== null && !doorChargeMatchesCode(doorPay, psBuyerTotalCents)) {
        return refuse({ error: "door_code_unavailable", status: "failed" }, 409);
      }
      const psBreakdown: PricingBreakdown = withDiscounts(
        buildPricingBreakdown({
          input: psEngineInput,
          amountTotalCents: psBuyerTotalCents,
          taxCents: psTaxCents,
          taxBasis: "config_vat",
          stripeTaxCalculationId: null,
        }),
        {
          listSubtotalCents: checkoutListSubtotalCents,
          discounts: checkoutDiscounts,
        },
      );
      // #3645 flat 4.5%: application fee = take-rate + service fee (engine).
      const psApplicationFeeCents = applicationFeeWithReferralShare(
        psBreakdown.application_fee_amount_cents,
        { shareMinor: referralShareOnCurrentPayment },
      );

      // Issue #3645 — a payment plan: the deposit above is charged now (any
      // method); each later payment's all-in price is locked here, before any
      // provider claim, and persisted with the reference below.
      let psInstallmentCharges: PaystackInstallmentCharge[] | null = null;
      let psPlanDueAt = new Map<number, string>();
      if (isInstallmentPlan) {
        try {
          const later = scheduledInstallmentsFrom(session.installmentSchedule);
          if (later === null) throw new PaystackInstallmentPricingError("installment_amount_invalid");
          psPlanDueAt = new Map(later.map((l) => [l.ordinal, l.dueAt]));
          psInstallmentCharges = computePaystackInstallmentCharges({
            installments: later,
            switches: psSwitches,
            effectiveTakeRateBps: pricing.effective_take_rate_bps,
            takeRateSource: pricing.take_rate_source,
            vatRateBps: pricing.vat_rate_bps ?? 0,
          });
        } catch (error) {
          if (error instanceof PaystackInstallmentPricingError) {
            return refuse({ error: error.code }, 409);
          }
          throw error;
        }
      }

      // #1178 [ng-split-removal] — read the payout-hold cut-over stamp for this
      // event's brand. A STAMPED brand (brands.payout_hold_cutover_at IS NOT NULL)
      // settles 100% to Mingla's main balance for later event-anchored release
      // (#1177) instead of splitting to the organiser subaccount at charge time.
      // The buyer `amount` (amountSubunits) is untouched either way.
      // Issue #3645: a failed read refuses BEFORE any provider attempt is
      // claimed. Guessing "unstamped" split a stamped brand's sale at charge
      // time and the payout sweep then paid the organiser again.
      const cutoverStamp = payoutHoldStampFromRead(
        await supabase
          .from("events")
          .select("brands!inner(payout_hold_cutover_at)")
          .eq("id", eventId)
          .maybeSingle(),
        "ticket-checkout-create",
      );
      if (!cutoverStamp.ok) {
        return jsonResponse(
          { error: PAYOUT_HOLD_UNREADABLE_ERROR },
          PAYOUT_HOLD_UNREADABLE_STATUS,
        );
      }
      const isCutover = cutoverStamp.isCutover;

      // #1930: one deterministic Paystack identity for the logical checkout.
      // Network ambiguity never rotates this reference to escape provider truth.
      const psRequestFingerprint = await sha256Hex(JSON.stringify({
        checkoutSessionId,
        eventId,
        ...(checkoutV2Fingerprint !== null
          ? { checkoutFingerprint: checkoutV2Fingerprint }
          : {}),
        amount: psBuyerTotalCents,
        currency: psCurrency,
        applicationFee: psApplicationFeeCents,
        flow: "paystack_redirect",
        // Issue #3645 — plan terms are part of the logical checkout identity.
        ...(psInstallmentCharges !== null
          ? {
            installmentCharges: psInstallmentCharges.map((c) => [
              c.ordinal,
              c.buyerTotalCents,
              c.applicationFeeCents,
            ]),
          }
          : {}),
      }));
      let psClaim: TicketAttemptClaim;
      try {
        psClaim = productionProviderAuthority
          ? await claimTicketProviderAttempt(supabase, {
            checkoutSessionId,
            eventId,
            provider: "paystack",
            flow: "paystack_redirect",
            requestFingerprint: psRequestFingerprint,
          })
          : { outcome: "fresh_claim", attemptId: checkoutSessionId, epoch: 1 };
      } catch {
        return jsonResponse(checkoutUnavailableResponse(), 409);
      }
      if (psClaim.outcome !== "fresh_claim") {
        return jsonResponse(
          psClaim.outcome === "revoked" || psClaim.outcome === "flow_conflict"
            ? checkoutUnavailableResponse()
            : { error: "checkout_in_progress" },
          409,
        );
      }
      const psReference = `mingla_${checkoutSessionId}`;
      const { error: psPersistError } = await supabase
        .from("ticket_checkout_sessions")
        .update({
          stripe_payment_intent_id: psReference,
          stripe_application_fee_amount_cents: psApplicationFeeCents,
          total_cents: psBuyerTotalCents, // the all-in NGN total the buyer is charged (kobo)
          status: "awaiting_web_redirect",
          // Issue #3645 — the locked price of every later payment.
          ...(psInstallmentCharges !== null
            ? { installment_charge_plan: installmentChargePlanJson(psInstallmentCharges) }
            : {}),
          updated_at: new Date().toISOString(),
        })
        .eq("id", checkoutSessionId);
      if (psPersistError) {
        console.error(
          "[ticket-checkout-create] paystack reference persist failed",
          psPersistError,
        );
        return jsonResponse(
          {
            error: "checkout_session_failed",
            detail: "paystack_reference_persist_failed",
          },
          409,
        );
      }
      // Issue #3872 (F2/F3) — the explicit totals and the breakdown come from
      // psBreakdown, whose buyer_total_cents IS psBuyerTotalCents (the amount
      // Paystack is initialized with below). Finalize copies them to the order.
      await persistTicketSessionMoneyTruth(
        supabase,
        checkoutSessionId,
        psBreakdown,
        undefined,
        checkoutListSubtotalCents,
      );

      // Callback the in-app browser intercepts. The buyer never parses payment
      // state from this URL — the client polls ticket-checkout-status, driven by
      // the verified charge.success webhook (the source of truth). We pass a
      // per-transaction callback_url to the real Host confirmation surface with
      // the session id + status token so the success screen can resolve.
      //   https://paystack.com/docs/payments/accept-payments/ (callback_url)
      const callbackSurface = buyerWebSurfacePath(tripGateRow?.event_type);
      const callbackUrl =
        `${PRODUCTION_BUSINESS_WEB_ORIGIN}/${callbackSurface}/${eventId}/confirm?cs=paystack&csi=${
          encodeURIComponent(checkoutSessionId)
        }&bst=${encodeURIComponent(buyerStatusToken)}`;

      // Issue #4271 — a door code returns to its own pay page.
      const providerCallbackUrl = doorPay !== null
        ? doorPayReturnUrl(PRODUCTION_BUSINESS_WEB_ORIGIN, doorPay.code)
        : callbackUrl;

      // Channels: NG = card|bank|ussd|bank_transfer — NEVER mobile_money
      // (Ghana-only). https://paystack.com/docs/payments/payment-channels/
      const psChannels = paystackChannelsForCountry("NG");

      // amount = psBuyerTotalCents, ALREADY in kobo (the engine works in minor
      // units; NGN minor unit is kobo). DO NOT multiply by 100 again — the
      // proof-slice harness multiplies because it takes MAJOR units; this branch
      // passes the already-minor engine total. (SC-7.)
      //   https://paystack.com/docs/api/transaction/#initialize
      let psInit: {
        authorization_url: string;
        reference: string;
        access_code: string;
      };
      try {
        psInit = await deps.paystackInitializeTransaction({
          email: buyerEmail,
          amountSubunits: psBuyerTotalCents,
          currency: "NGN",
          reference: psReference,
          callbackUrl: providerCallbackUrl,
          channels: psChannels,
          metadata: {
            mingla_checkout_session_id: checkoutSessionId,
            mingla_event_id: eventId,
            mingla_buyer_email: buyerEmail,
            ...(checkoutDiscountMetadata.length > 0
              ? { mingla_discount_ids: checkoutDiscountMetadata }
              : {}),
            // issue #2160 — how many days this reservation covers. Omitted for
            // every one-day reservation → byte-identical Paystack metadata.
            ...(orderedEventDateIds.length > 1
              ? { mingla_event_date_count: String(orderedEventDateIds.length) }
              : {}),
            // Issue #3645 — a payment-plan deposit.
            ...(psInstallmentCharges !== null
              ? {
                mingla_installment_plan_root: "true",
                mingla_installment_count: String(psInstallmentCharges.length),
              }
              : {}),
            // issue #3281 — one "Add-on: {name} × {qty}" field per add-on;
            // absent for a cart without add-ons (byte-identical metadata).
            ...((): { custom_fields?: ReturnType<typeof paystackAddOnCustomFields> } => {
              const fields = paystackAddOnCustomFields(
                addOnLineDescriptions(session.extras),
              );
              return fields.length === 0 ? {} : { custom_fields: fields };
            })(),
          },
          // #1178 [ng-split-removal] — split to the organiser subaccount ONLY for
          // an UNSTAMPED brand that has a subaccount (pass it + the flat Mingla
          // take, transaction_charge in kobo). A STAMPED (cut-over) brand — OR any
          // brand with no subaccount — omits all split fields and settles 100% to
          // the main Mingla account (event-anchored release is #1177). Either way
          // the buyer is charged the same all-in total (amountSubunits unchanged).
          //   https://paystack.com/docs/api/subaccount/
          ...paystackTicketSplitFields(
            isCutover,
            pricing.paystack_subaccount_code,
            psApplicationFeeCents,
          ),
        });
      } catch (err) {
        if (productionProviderAuthority) {
          await markTicketProviderUnknown(supabase, {
            attemptId: String(psClaim.attemptId),
            claimedEpoch: Number(psClaim.epoch),
          }).catch(() => undefined);
        } else {
          // Preserve the established injected-provider harness contract. The
          // production path remains provider_unknown because a timed-out
          // Paystack initialize may still have created a chargeable object.
          await supabase.from("ticket_checkout_sessions").update({
            status: "failed",
            failed_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }).eq("id", checkoutSessionId);
        }
        console.error(
          "[ticket-checkout-create] paystack initialize failed",
          String((err as Error)?.message ?? err),
        );
        return jsonResponse(
          {
            error: "paystack_initialize_failed",
            detail: String((err as Error)?.message ?? err),
          },
          502,
        );
      }

      const psCommit = productionProviderAuthority
        ? await commitTicketProviderAttempt(supabase, {
          attemptId: String(psClaim.attemptId),
          claimedEpoch: Number(psClaim.epoch),
          providerReference: psReference,
          continuationFingerprint: await sha256Hex(psInit.authorization_url),
        }).catch(() => "revoked" as const)
        : "ready" as const;
      if (psCommit !== "ready") {
        return jsonResponse(checkoutUnavailableResponse(), 409);
      }

      // Issue #3281 (bundle 6c) — the session's own expiry. A retry can reuse
      // an older session row, which keeps its original `expires_at`, so a
      // client timing its held page from its own clock could outlive it. Sent
      // as an ISO time and as seconds left by the server's clock (a phone whose
      // clock is off misreads a time, not a duration). Best effort: a failed
      // read, or a queued hold's `infinity`, sends neither, and clients keep
      // their own shorter bound.
      // The Paystack page already exists and is committed here, so nothing in
      // this read may turn the answer into an error.
      let psExpiresMs = NaN;
      try {
        const { data: psExpiryRow } = await supabase
          .from("ticket_checkout_sessions")
          .select("expires_at")
          .eq("id", checkoutSessionId)
          .maybeSingle();
        if (typeof psExpiryRow?.expires_at === "string") {
          psExpiresMs = Date.parse(psExpiryRow.expires_at);
        }
      } catch {
        psExpiresMs = NaN;
      }
      const psExpiry = Number.isFinite(psExpiresMs)
        ? {
          expiresAt: new Date(psExpiresMs).toISOString(),
          expiresInSeconds: Math.max(
            0,
            Math.floor((psExpiresMs - Date.now()) / 1000),
          ),
        }
        : {};

      return jsonResponse({
        kind: "requires_paystack_redirect",
        checkoutSessionId,
        buyerStatusToken,
        authorizationUrl: psInit.authorization_url,
        ...psExpiry,
        returnUrl: providerCallbackUrl,
        reference: psInit.reference,
        // buyer_total is the inclusive all-in NGN total (kobo).
        totalCents: psBuyerTotalCents,
        currency: "NGN",
        pricingBreakdown: psBreakdown,
        // Issue #3645 — the locked amounts of the later payments.
        ...(psInstallmentCharges !== null
          ? {
            installmentChargeSchedule: installmentChargeScheduleEnvelope(
              psInstallmentCharges,
              psPlanDueAt,
            ),
          }
          : {}),
      });
    }
    // ===================================================================
    // END META-ORCH-1076 Paystack arm. Stripe arm below is UNCHANGED.
    // ===================================================================

    const stripeAccountId = typeof session.stripeAccountId === "string"
      ? session.stripeAccountId
      : null;
    if (!stripeAccountId) {
      return refuse({ error: "stripe_account_not_ready" }, 409);
    }

    // ORCH-1006 [Universal all-in pricing engine] — resolve the brand/event
    // pricing config (3 pass/absorb switches + region/currency + venue tax
    // basis + the CONFIGURABLE Mingla take-rate, global default with per-brand
    // override) for this event. One single-row read via the resolver RPC
    // (standalone, no clobber of the big session RPC). Replaces ORCH-0843's
    // hardcoded 1.5% application-fee constant (DEC: take-rate is now
    // operator-tunable in the admin /pricing screen; stored as integer basis
    // points; migration default = 150 bps = today's 1.5% → zero economic
    // change at migration). resolve_event_pricing_inputs is GRANTed to
    // service_role; this edge function runs service-role.
    const { data: pricingRows, error: pricingError } = await supabase.rpc(
      "resolve_event_pricing_inputs",
      { p_event_id: eventId },
    );
    if (
      pricingError || !Array.isArray(pricingRows) || pricingRows.length === 0
    ) {
      console.error(
        "[ticket-checkout-create] resolve_event_pricing_inputs failed",
        pricingError,
      );
      return jsonResponse(
        { error: "pricing_config_unavailable", detail: pricingError?.message },
        409,
      );
    }
    const pricing = pricingRows[0] as {
      pass_tax: boolean;
      pass_mingla_fee: boolean;
      pass_service_fee: boolean;
      pricing_region: string | null;
      pricing_currency: string | null;
      venue_tax_address: Record<string, unknown> | null;
      pricing_locked: boolean;
      effective_take_rate_bps: number;
      take_rate_source: "brand_override" | "platform_default";
    };
    // ORCH-1034 [de-GBP-ify the currency layer] — the AUTHORITATIVE charge currency
    // is the brand's settlement currency (brands.pricing_currency, aligned to
    // default_currency = the Stripe-synced settlement currency by the ORCH-1034
    // migration). Charging in the connected account's settlement currency means
    // presentment == settlement ⇒ ZERO Stripe FX. Doc:
    //   https://docs.stripe.com/connect/charges  (on_behalf_of settlement)
    //   https://docs.stripe.com/currencies        (presentment vs settlement)
    // For populated rows pricing_currency already equals the session/ticket
    // currency; on mismatch we PREFER pricing_currency (the post-migration
    // authority) and warn. If pricing_currency is somehow NULL at charge time
    // (should be impossible for a Stripe-ready brand post-migration), fail clean
    // rather than silently charging GBP.
    const settlementCurrencyRaw = typeof pricing.pricing_currency === "string"
      ? pricing.pricing_currency.trim()
      : "";
    if (settlementCurrencyRaw.length === 0) {
      console.error(
        "[ticket-checkout-create] pricing_currency missing for charge",
        { eventId },
      );
      return jsonResponse(
        {
          error: "pricing_config_unavailable",
          detail: "pricing_currency_missing",
        },
        409,
      );
    }
    const currency = settlementCurrencyRaw.toLowerCase();
    if (sessionCurrency !== currency) {
      console.warn(
        "[ticket-checkout-create] session/ticket currency != settlement currency; preferring settlement",
        { eventId, sessionCurrency, settlementCurrency: currency },
      );
    }

    // META-ORCH-1236 [live-currency fix] — DEFENSE-IN-DEPTH, WARN-ONLY currency
    // cross-check. The DB trigger tg_sync_brand_stripe_cache now guarantees
    // brands.pricing_currency == upper(brands.default_currency) (the active Stripe
    // connected-account settlement currency), so a mismatch here should be
    // unreachable. We assert it anyway against the already-synced
    // brands.default_currency mirror — NO extra Stripe round-trip on the checkout
    // hot path (no stripe.accounts.retrieve). Charging in the connected account's
    // settlement currency means presentment == settlement => zero Stripe FX:
    //   https://docs.stripe.com/connect/charges
    //   https://docs.stripe.com/api/payment_intents/create  (PaymentIntent currency)
    // Behavior: log a warning if pricing_currency disagrees with the account's
    // default_currency; do NOT hard-block (the trigger makes this a regression
    // tripwire, not a fix — blocking risks a false-positive outage). The existing
    // pricing_currency_missing fail-close above is untouched.
    {
      const { data: brandCcyRow } = await supabase
        .from("events")
        .select("brands!inner(default_currency)")
        .eq("id", eventId)
        .maybeSingle();
      const accountCurrencyRaw = (() => {
        const brandRel = (brandCcyRow as
          | {
            brands?: { default_currency?: string | null } | {
              default_currency?: string | null;
            }[];
          }
          | null)?.brands;
        const brand = Array.isArray(brandRel) ? brandRel[0] : brandRel;
        return typeof brand?.default_currency === "string"
          ? brand.default_currency.trim().toLowerCase()
          : "";
      })();
      if (accountCurrencyRaw.length > 0 && accountCurrencyRaw !== currency) {
        console.warn(
          "[ticket-checkout-create] META-ORCH-1236: settlement currency != connected-account default_currency (trigger regression?)",
          {
            eventId,
            pricingCurrency: currency,
            accountCurrency: accountCurrencyRaw,
          },
        );
      }
    }

    // ORCH-1034 — region follows the seller. The engine's taxBehaviorForRegion
    // now maps GB/EU/CH→inclusive, US→exclusive (no GB-throw). If pricing_region
    // is NULL or NOT in the enabled allowlist, we degrade to flat-absorb BEFORE
    // the engine is ever asked for a behavior, so the engine NEVER throws on a
    // real checkout (regression guard — see SPEC §5.C item 2 + the latent-throw
    // finding in INVESTIGATION_ORCH-1034_TAX_TIE_IN.md §3 PROVE-2).
    const ENABLED_PRICING_REGIONS = ["GB", "US", "EU", "CH"] as const;
    const rawRegion = typeof pricing.pricing_region === "string"
      ? pricing.pricing_region.trim().toUpperCase()
      : "";
    const regionIsEnabled = (ENABLED_PRICING_REGIONS as readonly string[])
      .includes(rawRegion);
    const pricingRegion = (regionIsEnabled ? rawRegion : "GB") as PricingRegion;
    // When the region is unknown/unmapped, force flat-absorb downstream (the tax
    // block below honors this flag and never calls taxBehaviorForRegion on it).
    const regionUnmappedForceFlatAbsorb = !regionIsEnabled;
    const pricingSwitches: PricingSwitches = {
      pass_tax: pricing.pass_tax,
      pass_mingla_fee: pricing.pass_mingla_fee,
      pass_service_fee: pricing.pass_service_fee,
    };

    // ORCH-1006 Slice 2 (SPEC §C.3 steps 2-4) — the all-in gross-up. The engine
    // is the single owner of the money math; it computes the buyer subtotal
    // (base + passed Mingla fee + passed service fee) BEFORE tax. The same
    // deterministic result feeds preview, create, and the PI amount so the
    // PaymentSheet shows the exact all-in the buyer was quoted (WYSIWYP).
    const engineInput: ComputeAllInInput = {
      baseCents: totalCents,
      switches: pricingSwitches,
      region: pricingRegion,
      currency,
      effectiveTakeRateBps: pricing.effective_take_rate_bps,
      takeRateSource: pricing.take_rate_source,
      serviceFeeBps: MINGLA_SERVICE_FEE_BPS,
    };
    const buyerSubtotal = computeBuyerSubtotal(engineInput);
    // Issue #4271 — a door code charges exactly what it showed.
    if (
      doorPay !== null &&
      !doorChargeMatchesCode(doorPay, buyerSubtotal.buyerSubtotalCents)
    ) {
      return refuse({ error: "door_code_unavailable", status: "failed" }, 409);
    }
    // #3645 flat 4.5%: application_fee_amount = miglaFeeCents + serviceFeeCents,
    // ALWAYS (independent of pass/absorb — the switch only changes the
    // buyer-facing gross-up, not what Mingla collects). Mingla pays card
    // processing out of this cut (fees_collector: application). Direct-charge:
    // https://docs.stripe.com/api/payment_intents/create#create_payment_intent-application_fee_amount
    // https://docs.stripe.com/connect/direct-charges#collect-fees
    // Integer basis-point math (no float; invariant I-PROPOSED-TAKE-RATE-BPS-INTEGER).
    // Omitted from the Stripe body when it rounds to zero (existing >0 guard kept).
    // deno-fmt-ignore -- ORCH-0843 audits this exact take-rate + service-fee expression.
    const applicationFeeAmountCents = applicationFeeWithReferralShare(
      buyerSubtotal.miglaFeeCents + buyerSubtotal.serviceFeeCents,
      { shareMinor: referralShareOnCurrentPayment },
    );

    // ORCH-0843 — persist the computed fee on the session row so the refund
    // flow (refund-order) can read it back via biz_refund_order and decide
    // whether to pass refund_application_fee:true. The finalize RPC copies
    // ticket_checkout_sessions.stripe_application_fee_amount_cents into
    // orders.stripe_application_fee_amount_cents (migrations 20260515000013
    // lines 555-568). #2097 makes this the fail-closed money-truth boundary:
    // no hosted Checkout or native PaymentIntent may be created when it fails.
    const { error: feePersistError } = await supabase
      .from("ticket_checkout_sessions")
      .update({
        stripe_application_fee_amount_cents: applicationFeeAmountCents,
        updated_at: new Date().toISOString(),
      })
      .eq("id", checkoutSessionId);
    if (feePersistError) {
      console.error(
        "[ticket-checkout-create] application fee persistence failed",
      );
      return jsonResponse({ error: "application_fee_persistence_failed" }, 503);
    }

    // ORCH-0790: web buyer flow uses Stripe Checkout Sessions (hosted page +
    // redirect). Native flow continues to use PaymentIntent + Stripe RN
    // PaymentSheet below.
    // ORCH-0839-B (2026-05-14): "mobile-web" surface joins this branch — same
    // hosted-Checkout API call, only success_url / cancel_url differ. Native
    // PaymentIntent path below stays for backward compat with older mingla-
    // business builds (untouched by this pivot).
    // ORCH-0843 (2026-05-15): flipped to DIRECT-CHARGE shape per DEC-154
    // (amended Path B). The charge object now lives on the connected
    // account (Stripe-Account header via the third-arg `stripeAccount`
    // request option); transfer_data.destination is gone; Mingla's
    // platform cut routes via application_fee_amount; the buyer's card
    // statement is suffixed with "MINGLA" via statement_descriptor_suffix
    // (Stripe's Checkout API only accepts `_suffix` at this level; a true
    // "MINGLA*" prefix requires one-time account-level config in Stripe
    // Dashboard on Mingla's main platform account).
    // DO NOT re-introduce transfer_data.destination — see INVESTIGATION_
    // ORCH-0843 + SPEC_ORCH-0843. CI gate
    // orch-0843-stripe-direct-charges-only.mjs enforces.
    if (surface === "web" || surface === "mobile-web") {
      let successUrl: string;
      let cancelUrl: string;
      if (surface === "web") {
        // ISSUE-927: BUSINESS_WEB_ORIGIN is the canonical secret; the old name
        // is a fallback so its deletion is safely decoupled (same digest).
        const baseUrl = Deno.env.get("BUSINESS_WEB_ORIGIN") ??
          Deno.env.get("MINGLA_PUBLIC_WEB_BASE_URL");
        if (!baseUrl || !/^https:\/\/[^\s]+$/.test(baseUrl)) {
          console.error(
            "[ticket-checkout-create] BUSINESS_WEB_ORIGIN (or the legacy MINGLA_PUBLIC_WEB_BASE_URL) not set or invalid",
          );
          return refuse({ error: "web_base_url_missing" }, 500);
        }
        // ORCH-0911: branch buyer-web confirm/payment URLs on event_type.
        // #3645: experience rows return to /checkout-experience (was /checkout).
        const surfacePath = buyerWebSurfacePath(tripGateRow?.event_type);
        // ORCH-0928 v2 (2026-05-23) — query-string recovery params for
        // confirm.tsx. v3 dual-format hack reverted 2026-05-23 ~12:50 UTC
        // after live-fire confirmed the fragment portion triggers Expo
        // Router URL mangling that defeats BOTH v1 and v2 client recovery.
        // Query-string-only is the correct stable shape — v2 client reads
        // csi+bst from `search` via URLSearchParams. v1 client (still live
        // on production pending Vercel rate-limit reset OR plan upgrade)
        // cannot recover from this format and stays on loading hero;
        // production buyers are broken until Vercel deploys v2 client.
        successUrl =
          `${baseUrl}/${surfacePath}/${eventId}/confirm?cs={CHECKOUT_SESSION_ID}&csi=${checkoutSessionId}&bst=${buyerStatusToken}`;
        cancelUrl = `${baseUrl}/${surfacePath}/${eventId}/payment`;
        // Issue #4271 — a door code (always surface web) returns the guest to
        // its own pay page, which polls door-pay-code until the webhook
        // finalizes the order. Same validated origin as every web checkout
        // (ISSUE-927: one canonical BUSINESS_WEB_ORIGIN read).
        if (doorPay !== null) {
          ({ successUrl, cancelUrl } = doorPayStripeUrls(baseUrl, doorPay));
        }
      } else {
        // ORCH-0839-B: mobile-hosted Checkout returns to the native app via a
        // custom-scheme deep link. expo-web-browser.openAuthSessionAsync
        // intercepts this URL inside the in-app browser session and resolves
        // with type:"success" + the full URL (so the app can read `cs` from
        // the query string). The scheme `mingla-business` is registered in
        // mingla-business/app.config.js; reusing it for /checkout/return is
        // safe because /onboarding-complete and /checkout/return have
        // disjoint route handlers (and there is no in-app Linking listener —
        // the in-app browser session intercepts before the OS even tries to
        // wake the host app). Decision-gate probe 2026-05-14 confirmed Stripe
        // accepts this custom scheme on checkout.sessions.create.
        successUrl =
          `mingla-business://checkout/return?cs={CHECKOUT_SESSION_ID}&eventId=${eventId}&status=success`;
        cancelUrl =
          `mingla-business://checkout/return?cs={CHECKOUT_SESSION_ID}&eventId=${eventId}&status=cancel`;
      }
      // issue #4557 — "<ticket type> — <event title>", or "<n> tickets — …"
      // across several types (was "Tickets — Tickets": no RPC returns a name).
      // Over several dates a line's quantity is units, so no count is shown.
      const hostedLineName = hostedLineItemName(
        eventTitle,
        Array.isArray(session.lineItems) ? session.lineItems : session.items,
        orderedEventDateIds.length,
      );

      // Issue #3872 (F2/F3) — the hosted branch used to return before any
      // breakdown was written, and the session kept total_cents = base while the
      // line item below bills buyerSubtotal.buyerSubtotalCents. Record the
      // breakdown and explicit totals from that SAME variable before the
      // provider call; Stripe's automatic tax (if any) is reconciled from the
      // paid Checkout Session in the webhook.
      const hostedBreakdownWithoutDiscounts = hostedCheckoutBreakdown(
        engineInput,
        buyerSubtotal.buyerSubtotalCents,
      );
      const hostedBreakdown = withDiscounts(
        hostedBreakdownWithoutDiscounts,
        {
          listSubtotalCents: checkoutListSubtotalCents,
          discounts: checkoutDiscounts,
        },
      );
      await persistTicketSessionMoneyTruth(
        supabase,
        checkoutSessionId,
        hostedBreakdown,
        undefined,
        checkoutListSubtotalCents,
      );

      let stripeWeb: ReturnType<typeof stripeTicketCheckout>;
      let checkoutSession: { id: string; url: string | null };
      const webRequestFingerprint = await sha256Hex(JSON.stringify({
        checkoutSessionId,
        eventId,
        ...(checkoutV2Fingerprint !== null
          ? { checkoutFingerprint: checkoutV2Fingerprint }
          : {}),
        amount: buyerSubtotal.buyerSubtotalCents,
        currency,
        applicationFee: applicationFeeAmountCents,
        flow: "stripe_checkout",
      }));
      const webClaim = await claimTicketProviderAttempt(supabase, {
        checkoutSessionId,
        eventId,
        provider: "stripe",
        flow: "stripe_checkout",
        requestFingerprint: webRequestFingerprint,
      }).catch(() => null);
      if (
        webClaim === null || webClaim.outcome === "revoked" ||
        webClaim.outcome === "flow_conflict"
      ) {
        return jsonResponse(checkoutUnavailableResponse(), 409);
      }
      if (
        webClaim.outcome === "provider_unknown" ||
        webClaim.outcome === "in_progress"
      ) {
        return refuse({ error: "checkout_in_progress" }, 409);
      }
      try {
        stripeWeb = stripeTicketCheckout();
        // @ts-ignore -- Stripe SDK namespace is runtime-provided in Deno.
        // ORCH-0804 / I-PROPOSED-BF — Stripe Tax enablement.
        // Under DIRECT charges the Stripe-Account header (set on the
        // request-options below) alone designates the connected account
        // (brand) as merchant of record — automatic_tax.liability MUST be
        // OMITTED (ORCH-0843 REWORK; Stripe rejects the liability block on
        // direct charges with 400 StripeInvalidRequestError, see
        // https://docs.stripe.com/tax/connect/direct-charges). Stripe
        // Checkout auto-collects the buyer's billing address on the new
        // Customer (created when customer_creation: "always" is set for
        // installment plans, per ORCH-0925) when automatic_tax is enabled,
        // so jurisdiction lookup works without a customer_update
        // block. (ORCH-0811 removed customer_update: it requires an
        // existing `customer` id and Stripe rejects the request with "You
        // cannot use customer_update without setting customer" when paired
        // with customer_email.) The strict-grep gates
        // orch-0804-stripe-tax-enabled-on-checkout (enabled: true) and
        // orch-0843-stripe-direct-charges-only (T-G6: no liability block)
        // enforce these params at CI time.
        const piData: Record<string, unknown> = {
          // Metadata replicated on the PI so the existing webhook router
          // (handleTicketCheckoutPaymentIntent) can resolve our session
          // via metadata fallback when the session was created without a
          // pre-known PI id.
          metadata: {
            mingla_checkout_session_id: checkoutSessionId,
            mingla_event_id: eventId,
            mingla_buyer_email: buyerEmail,
            ...(checkoutDiscountMetadata.length > 0
              ? { mingla_discount_ids: checkoutDiscountMetadata }
              : {}),
            // ORCH-0869 [Tr3 Installment Payments]: mark deposit PI as
            // installment-plan-root so finalize RPC (Stage 1b) can write the
            // installment_plan_root=true flag on the orders row + create
            // child order_installments rows.
            ...(isInstallmentPlan
              ? { mingla_installment_plan_root: "true" }
              : {}),
          },
          // ORCH-0869: save the PaymentMethod for off-session installment charges.
          // Cron in process-scheduled-installments uses the saved PM via the
          // connected-account Customer (ORCH-0844 ephemeralKey path).
          ...(isInstallmentPlan ? { setup_future_usage: "off_session" } : {}),
          // ORCH-0843 — `statement_descriptor_suffix` appends "MINGLA" to the
          // creator account's default descriptor on the buyer's card statement
          // (Stripe truncates the combined string to 22 chars). Per Stripe's
          // Checkout API, only `_suffix` is valid at this level — a true
          // platform "MINGLA*" prefix is a one-time account-level config in
          // the Stripe Dashboard (Settings → Public details → Statement
          // descriptor on Mingla's main platform account) that prepends to
          // every connected-account charge automatically.
          statement_descriptor_suffix: "MINGLA",
        };
        if (applicationFeeAmountCents > 0) {
          // ORCH-0843 — Mingla's platform cut routes via application_fee_amount.
          // Omitted (not set to 0) when fee rounds to zero on tiny orders.
          piData.application_fee_amount = applicationFeeAmountCents;
        }
        checkoutSession = webClaim.outcome === "existing_ready" &&
            typeof webClaim.providerCheckoutId === "string"
          ? await stripeWeb.checkout.sessions.retrieve(
            webClaim.providerCheckoutId,
            { stripeAccount: stripeAccountId },
          )
          : await stripeWeb.checkout.sessions.create(
            {
              mode: "payment",
              currency,
              line_items: [
                {
                  price_data: {
                    currency,
                    // ORCH-1147 (D-1 / I-PROPOSED-1147-WEB-CHARGE-BILLS-FEE-GROSSED-SUBTOTAL,
                    // DRAFT) — bill the fee-grossed PRE-TAX subtotal
                    // (buyerSubtotal.buyerSubtotalCents = base + passed Mingla fee +
                    // passed service fee), NOT the bare base `totalCents`, so the web
                    // charge matches the native fee gross-up. The hosted Checkout
                    // Session has automatic_tax.enabled below — Stripe ADDS tax on
                    // top of this line item; billing the tax-inclusive
                    // buyer_total_cents here would DOUBLE-tax. Pre-tax subtotal is
                    // the correct basis. (OQ-1: corrects the dispatch's shorthand
                    // "bill buyer_total_cents" for the WEB hosted-Checkout path.)
                    unit_amount: buyerSubtotal.buyerSubtotalCents,
                    // Issue #4271 — Stripe's automatic tax sits inside a door
                    // code's total: the page never charges more than the code
                    // showed. Exclusive passed tax refuses the code earlier.
                    ...(doorPay !== null
                      ? { tax_behavior: "inclusive" as const }
                      : {}),
                    product_data: {
                      name: hostedLineName,
                      // issue #3281 — the discount note, then one
                      // "Add-on: {name} × {qty}" per add-on; omitted when
                      // there is neither (byte-identical to before).
                      ...((): { description?: string } => {
                        const description = hostedLineDescription(
                          checkoutListSubtotalCents > totalCents
                            ? `Includes ${
                              checkoutDiscounts.map((entry) => entry.name)
                                .join(", ")
                            } (−${
                              formatMoneyCents(
                                checkoutListSubtotalCents - totalCents,
                                currency,
                              )
                            })`
                            : null,
                          addOnLineDescriptions(session.extras),
                        );
                        return description === undefined ? {} : { description };
                      })(),
                    },
                  },
                  quantity: 1,
                },
              ],
              payment_intent_data: piData,
              // ORCH-0843 REWORK — Under DIRECT charges (Stripe-Account header
              // set on the request-options below), Stripe Tax for Platforms uses
              // the Stripe-Account header alone to designate the connected
              // account as merchant of record. The legacy
              // `liability: { type: "account", account: <id> }` shape is for
              // destination/separate-transfer charges only and is REJECTED with
              // 400 StripeInvalidRequestError on direct-charge calls. See
              // https://docs.stripe.com/tax/connect/direct-charges — under
              // direct charges the connected account is the merchant of record
              // implicitly; do NOT include automatic_tax.liability. This block
              // replaces the SPEC §3.1.3 "PRESERVED VERBATIM" claim which was
              // SUPERSEDED by ORCH-0843 REWORK after QA caught the 400 in live.
              automatic_tax: { enabled: true },
              // ORCH-0925 — installment plans MUST attach a Stripe Customer so
              // the cron `process-scheduled-installments` can later charge the
              // saved PaymentMethod off-session via `customer + payment_method`.
              // Stripe's default `customer_creation: "if_required"` for
              // `mode: "payment"` does NOT create a Customer just because
              // `customer_email` is set — `setup_future_usage: "off_session"`
              // alone saves the PM but leaves it orphaned (no Customer attached),
              // which the cron cannot charge. Setting `customer_creation: "always"`
              // forces Stripe to create the Customer + attach the PM post-checkout
              // so `paymentIntent.customer` resolves to a real `cus_xxx`. Full-pay
              // checkouts are unaffected (default remains `"if_required"`).
              // ORCH-0811 customer_update note retained: customer_update would
              // require a pre-existing `customer` id (which we don't have at
              // create time), so it stays omitted; `automatic_tax.enabled: true`
              // collects billing address on the new Customer for tax jurisdiction.
              ...(isInstallmentPlan
                ? { customer_creation: "always" as const }
                : {}),
              customer_email: buyerEmail,
              success_url: successUrl,
              cancel_url: cancelUrl,
              // Issue #4271 — a door code's page closes with the code (at
              // least Stripe's 30-minute floor), never the 24-hour default.
              // Issue #4624 (D-5a) — a capped discount's page closes with its
              // extended hold.
              ...(doorPay !== null
                ? { expires_at: doorStripeExpiresAt(doorPay) }
                : discountHold.extended
                ? {
                  expires_at: discountPageExpiresAtSec(
                    discountHold.pageEndsMs,
                  ),
                }
                : {}),
              metadata: {
                mingla_checkout_session_id: checkoutSessionId,
                mingla_event_id: eventId,
                ...(checkoutDiscountMetadata.length > 0
                  ? { mingla_discount_ids: checkoutDiscountMetadata }
                  : {}),
              },
            },
            {
              idempotencyKey: `ticket_checkout_web:${checkoutSessionId}`,
              // ORCH-0843 — direct-charge: Stripe-Account header routes the
              // charge object to the connected account. Replaces destination-
              // charge transfer_data.destination from ORCH-0790.
              stripeAccount: stripeAccountId,
            },
          );
      } catch (err) {
        if (webClaim.outcome === "fresh_claim") {
          await markTicketProviderUnknown(supabase, {
            attemptId: String(webClaim.attemptId),
            claimedEpoch: Number(webClaim.epoch),
          }).catch(() => undefined);
        }
        const failure = classifyStripeCheckoutSessionCreateFailure(err);
        console.error(
          "[ticket-checkout-create] checkout session create failed",
          failure.detail,
        );
        // Persist only the bounded classifier detail. A create timeout is
        // provider-ambiguous, so the attempt remains provider_unknown and the
        // sale must not be terminally failed or assigned a guessed identity.
        await supabase
          .from("ticket_checkout_sessions")
          .update({
            failure_reason: failure.detail,
            updated_at: new Date().toISOString(),
          })
          .eq("id", checkoutSessionId)
          .is("stripe_payment_intent_id", null);
        return jsonResponse(
          { error: "checkout_session_create_failed", detail: failure.detail },
          failure.httpStatus,
        );
      }

      if (!checkoutSession.url) {
        return refuse({ error: "checkout_session_url_missing" }, 502);
      }

      if (webClaim.outcome === "fresh_claim") {
        const webCommit = await commitTicketProviderAttempt(supabase, {
          attemptId: String(webClaim.attemptId),
          claimedEpoch: Number(webClaim.epoch),
          providerCheckoutId: checkoutSession.id,
          continuationFingerprint: await sha256Hex(checkoutSession.url),
        }).catch(() => "revoked" as const);
        if (webCommit !== "ready") {
          try {
            await stripeWeb.checkout.sessions.expire(checkoutSession.id, {
              idempotencyKey: `ticket_checkout_expire:${checkoutSessionId}`,
              stripeAccount: stripeAccountId,
            });
          } catch {
            // Durable revocation outbox owns reconciliation/retry.
          }
          return jsonResponse(checkoutUnavailableResponse(), 409);
        }
      }

      const { error: persistWebError } = await supabase
        .from("ticket_checkout_sessions")
        .update({
          status: "awaiting_web_redirect",
          stripe_checkout_session_id: checkoutSession.id,
          updated_at: new Date().toISOString(),
        })
        .eq("id", checkoutSessionId);
      if (persistWebError) {
        logLookupFailure("[ticket-checkout-create] checkout session persist failed", persistWebError);
        return jsonResponse({ error: "checkout_session_persist_failed" }, 500);
      }

      return jsonResponse({
        kind: "requires_web_redirect",
        checkoutSessionId,
        buyerStatusToken,
        hostedCheckoutUrl: checkoutSession.url,
        totalCents,
        // ORCH-1034 — report the settlement (charge) currency, not the legacy
        // session/ticket currency with a GBP fallback.
        currency: currency.toUpperCase(),
      });
    }

    let nativeClaim: TicketAttemptClaim | null = null;
    if (mode === "create") {
      nativeClaim = await claimTicketProviderAttempt(supabase, {
        checkoutSessionId,
        eventId,
        provider: "stripe",
        flow: "stripe_native",
        requestFingerprint: await sha256Hex(JSON.stringify({
          checkoutSessionId,
          eventId,
          ...(checkoutV2Fingerprint !== null
            ? { checkoutFingerprint: checkoutV2Fingerprint }
            : {}),
          totalCents,
          currency,
          applicationFee: applicationFeeAmountCents,
          flow: "stripe_native",
        })),
      }).catch(() => null);
      if (
        nativeClaim === null || nativeClaim.outcome === "revoked" ||
        nativeClaim.outcome === "flow_conflict"
      ) {
        return jsonResponse(checkoutUnavailableResponse(), 409);
      }
      if (
        nativeClaim.outcome === "provider_unknown" ||
        nativeClaim.outcome === "in_progress"
      ) {
        return refuse({ error: "checkout_in_progress" }, 409);
      }
    }

    // ORCH-0844 (2026-05-15) + ORCH-0925 (2026-05-22) — Connect direct-charge
    // mobile config + Customer attachment for installment plans.
    //
    // For full-pay flows this is non-fatal mobile config: PaymentSheet falls
    // back to guest mode (null customer fields) on failure. For installment
    // plans (ORCH-0925) this is FATAL: off-session installment charges require
    // a real Customer with the saved PM attached, so missing customer/PM here
    // means the cron `process-scheduled-installments` cannot charge later and
    // the booking silently loses revenue. We attach `customer: customerId` to
    // the deposit PI for installment plans so `setup_future_usage: "off_session"`
    // correctly binds the PM to the Customer. Full-pay PIs do NOT receive
    // `customer` (preserves existing behavior + Stripe Tax direct-charge shape).
    //
    // Block must run BEFORE paymentIntents.create so customerId is available
    // for piCreateBody construction.
    let customerId: string | null = null;
    let customerEphemeralKeySecret: string | null = null;
    let customerProvisioningError: unknown = null;
    try {
      const stripeForCustomer = stripeTicketCheckout();
      // 3.2.3.a — Idempotent customer lookup by email on the CONNECTED ACCOUNT.
      // The { stripeAccount } request option scopes the search to that account.
      // orch-strict-grep-allow stripe-no-idempotency-key — read-only search; idempotency-key on Stripe search calls is rejected by the API (search is a query, not a mutation).
      const searchResult = await stripeForCustomer.customers.search(
        {
          query: `email:'${buyerEmail.replace(/'/g, "\\'")}'`,
          limit: 1,
        },
        { stripeAccount: stripeAccountId },
      );
      let customer = searchResult.data[0] ?? null;

      if (customer === null) {
        // 3.2.3.b — Idempotent creation by email-hashed idempotency-key.
        const customerIdemKey =
          `mingla_customer:${stripeAccountId}:${await sha256Hex(buyerEmail)}`;
        customer = await stripeForCustomer.customers.create(
          {
            email: buyerEmail,
            metadata: {
              mingla_buyer_email: buyerEmail,
              mingla_origin: "ticket_checkout_create_native",
            },
          },
          {
            idempotencyKey: customerIdemKey,
            stripeAccount: stripeAccountId,
          },
        );
      }
      customerId = customer.id;

      // 3.2.3.c — EphemeralKey for the mobile SDK, scoped to the connected
      // account. apiVersion is the platform's pinned STRIPE_API_VERSION;
      // ahead-of-SDK versions are non-fatal — the sheet still loads.
      const ephemeralKeyIdemKey =
        `mingla_ephkey:${stripeAccountId}:${customerId}:${Date.now()}`;
      const ephemeralKey = await stripeForCustomer.ephemeralKeys.create(
        { customer: customerId },
        {
          apiVersion: STRIPE_API_VERSION,
          stripeAccount: stripeAccountId,
          idempotencyKey: ephemeralKeyIdemKey,
        },
      );
      customerEphemeralKeySecret = String(ephemeralKey.secret ?? "");
      if (customerEphemeralKeySecret.length === 0) {
        // defensive: empty secret — treat as failure (paired-or-absent invariant).
        customerId = null;
        customerEphemeralKeySecret = null;
      }
    } catch (customerErr) {
      customerProvisioningError = customerErr;
      customerId = null;
      customerEphemeralKeySecret = null;
    }

    // ORCH-0925 — for installment plans, customer+PM is FATAL (off-session
    // cron charge cannot proceed without it). For full-pay, fall back to
    // guest-mode PaymentSheet (preserves ORCH-0844 behavior).
    if (isInstallmentPlan && customerId === null) {
      console.error(
        "[ticket-checkout-create] installment plan customer provisioning failed",
        customerProvisioningError instanceof Error
          ? customerProvisioningError.message
          : customerProvisioningError,
      );
      await supabase
        .from("ticket_checkout_sessions")
        .update({
          status: "failed",
          failed_at: new Date().toISOString(),
          failure_reason: "installment_customer_provisioning_failed",
          updated_at: new Date().toISOString(),
        })
        .eq("id", checkoutSessionId);
      return jsonResponse(
        {
          error: "installment_customer_provisioning_failed",
          detail: customerProvisioningError instanceof Error
            ? customerProvisioningError.message
            : "unknown",
        },
        502,
      );
    }
    if (!isInstallmentPlan && customerProvisioningError !== null) {
      // Full-pay: log and continue in guest mode (ORCH-0844 behavior preserved).
      console.warn(
        "[ticket-checkout-create] customer+ephemeralKey creation failed; continuing in guest mode",
        customerProvisioningError instanceof Error
          ? customerProvisioningError.message
          : customerProvisioningError,
      );
    }

    // ORCH-1006 Slice 2 — the tax calc now uses ONE line item whose amount is the
    // engine-grossed-up buyer subtotal (SPEC §C.3 step 5), so the per-tier
    // tax-line decomposition (rawTaxLineItems / normalizeTaxLineItemsForCurrentCharge)
    // is no longer used on the calc path. The installment-deposit normalisation is
    // preserved implicitly: buyerSubtotal is derived from totalCents, which the
    // session RPC already sets to the deposit amount for installment plans.

    let taxCalculation: TaxCalculationSummary | null = null;
    if (clientTaxCalculationId !== null && !isInstallmentPlan) {
      try {
        const stripeForExistingTax = stripeTicketCheckout();
        // @ts-ignore -- Stripe SDK Tax namespace is runtime-provided in Deno.
        const existing = await stripeForExistingTax.tax.calculations.retrieve(
          clientTaxCalculationId,
          {},
          { stripeAccount: stripeAccountId },
        );
        const expiresAt = Number(existing.expires_at ?? 0);
        if (existing?.id && expiresAt > Math.floor(Date.now() / 1000)) {
          taxCalculation = {
            id: String(existing.id),
            amount_total: Number(existing.amount_total ?? totalCents),
            tax_breakdown: Array.isArray(existing.tax_breakdown)
              ? existing.tax_breakdown
              : [],
          };
        }
      } catch {
        taxCalculation = null;
      }
    }

    // ORCH-1006 Slice 2 — venue-sourced tax with degrade-not-fail (SPEC §B/§C.2).
    // The tax basis is taxBehaviorForRegion(region) (GB→"inclusive"), NOT a
    // hardcoded literal; the customer address is the VENUE (venue_tax_address),
    // NOT the buyer; and ANY failure degrades to flat brand-absorbed pricing
    // (one clean number) rather than failing the session (SPEC §B.4, T-02/T-10).
    let taxBasis: TaxBasis = "venue_resolved";
    // ORCH-1034 — tax_behavior is a thin per-region DISPLAY flag (GB/EU/CH →
    // "inclusive", US → "exclusive"); Stripe Tax owns the AMOUNT. pricingRegion
    // is guaranteed to be an enabled region here (the unmapped case was coerced
    // to "GB" + flagged regionUnmappedForceFlatAbsorb), so this never throws.
    const taxBehavior = taxBehaviorForRegion(pricingRegion);
    // Tax is computed on the grossed-up buyer subtotal so the all-in is internally
    // consistent (SPEC §C.3 step 5). For inclusive (GB), Stripe returns
    // amount_total === sum(line amounts) === buyerSubtotal (VAT extracted inside).
    const taxAmountCents = buyerSubtotal.buyerSubtotalCents;

    if (taxCalculation === null) {
      // SPEC §B.5 / §C.2 — registration gate. Stripe Tax only collects where the
      // connected account has an active registration; if none, degrade (don't
      // charge tax the brand can't remit). Probe BEFORE the calc.
      // Doc: https://docs.stripe.com/api/tax/registrations/list
      let hasActiveRegistration = false;
      if (
        pricing.pass_tax && pricing.venue_tax_address &&
        !regionUnmappedForceFlatAbsorb
      ) {
        try {
          const stripeForReg = stripeTicketCheckout();
          // @ts-ignore -- Stripe SDK Tax namespace is runtime-provided in Deno.
          const regs = await stripeForReg.tax.registrations.list(
            { status: "active" },
            { stripeAccount: stripeAccountId },
          );
          hasActiveRegistration = Array.isArray(regs?.data) &&
            regs.data.length > 0;
        } catch (regErr) {
          // Probe failure → treat as unregistered (degrade). Non-fatal.
          console.error(
            "[ticket-checkout-create] tax registration probe failed (degrade)",
            regErr instanceof Error ? regErr.message : regErr,
          );
          hasActiveRegistration = false;
        }
      }

      if (
        !pricing.pass_tax || !pricing.venue_tax_address ||
        regionUnmappedForceFlatAbsorb
      ) {
        // Brand absorbs tax, no resolved venue, OR an unmapped pricing_region
        // (ORCH-1034 degrade-not-throw) → flat-absorb (SPEC §B.4).
        taxCalculation = {
          id: "",
          amount_total: taxAmountCents,
          tax_breakdown: [],
        };
        taxBasis = "unresolved_flat_absorb";
      } else if (!hasActiveRegistration) {
        // Unregistered brand → cannot collect tax → flat-absorb (decision #2).
        taxCalculation = {
          id: "",
          amount_total: taxAmountCents,
          tax_breakdown: [],
        };
        taxBasis = "unresolved_flat_absorb";
      } else {
        try {
          const stripeForTax = stripeTicketCheckout();
          // @ts-ignore -- Stripe SDK Tax namespace is runtime-provided in Deno.
          // SPEC §B.3 — venue address as customer_details.address (NOT buyer);
          // tax_behavior per region (NOT hardcoded); line amount = buyer subtotal.
          // Doc: https://docs.stripe.com/api/tax/calculations/create
          const fresh = await stripeForTax.tax.calculations.create(
            {
              currency,
              line_items: [
                {
                  amount: taxAmountCents,
                  reference: eventId.slice(0, 500),
                  // ORCH-0955 admissions/event tax code — retained.
                  tax_code: "txcd_50010001",
                  tax_behavior: taxBehavior,
                },
              ],
              customer_details: {
                // deno-lint-ignore no-explicit-any
                address: pricing.venue_tax_address as any,
                // SPEC §B.3 — admissions tax is sourced at the supplied (venue)
                // address regardless of source label; "billing" is retained.
                address_source: "billing" as const,
              },
              expand: ["tax_breakdown"],
            },
            { stripeAccount: stripeAccountId },
          );
          taxCalculation = {
            id: String(fresh.id),
            amount_total: Number(fresh.amount_total ?? taxAmountCents),
            tax_breakdown: Array.isArray(fresh.tax_breakdown)
              ? fresh.tax_breakdown
              : [],
          };
          taxBasis = "venue_resolved";
        } catch (taxErr) {
          // SPEC §B.4 / regression note — degrade-not-fail. A tax-calc throw
          // (unsupported country, network, etc.) must NOT block the buyer with a
          // failed session; it degrades to flat brand-absorbed (one clean
          // number). Contrast with today's session status:"failed" (DELETED).
          const failure = classifyStripeTaxCalculationFailure(taxErr);
          console.error(
            "[ticket-checkout-create] tax calculation degraded to flat-absorb",
            failure.detail,
          );
          taxCalculation = {
            id: "",
            amount_total: taxAmountCents,
            tax_breakdown: [],
          };
          taxBasis = failure.error === "tax_country_unsupported"
            ? "country_unsupported_flat_absorb"
            : "calc_failed_flat_absorb";
        }
      }
    }

    // ORCH-1006 — derive the canonical breakdown from the engine (single source
    // of truth, SPEC §C.5). For inclusive (GB), tax is the VAT portion extracted
    // from inside amount_total (NOT amount_total − base, which is the exclusive-
    // only formula and a REAL BUG for inclusive — fixed here). For flat-absorb,
    // taxCents = 0. Doc inclusive semantics:
    // https://docs.stripe.com/tax/products-prices-tax-codes-tax-behavior
    let taxCents: number;
    if (taxBasis !== "venue_resolved") {
      taxCents = 0;
    } else if (taxBehavior === "inclusive") {
      // ORCH-1034 — inclusive VAT is inside the total: extract the display VAT
      // portion using the SELLER region's divisor (GB/EU 1.20, CH 1.081), NOT a
      // hardcoded GB `/1.2`. Stripe Tax owns the authoritative amount; this is a
      // deterministic re-derivation of the inclusive split for the persisted
      // breakdown so the receipt is self-consistent. Doc (tax_behavior inclusive):
      // https://docs.stripe.com/tax/products-prices-tax-codes-tax-behavior
      const divisor = inclusiveVatDivisorForRegion(pricingRegion);
      taxCents = taxCalculation.amount_total -
        Math.round(taxCalculation.amount_total / divisor);
    } else {
      // Exclusive (future US): tax is added on top of the subtotal.
      taxCents = Math.max(0, taxCalculation.amount_total - taxAmountCents);
    }

    const pricingBreakdown: PricingBreakdown = withDiscounts(
      buildPricingBreakdown({
        input: engineInput,
        amountTotalCents: taxCalculation.amount_total,
        taxCents,
        taxBasis,
        stripeTaxCalculationId: taxCalculation.id.length > 0
          ? taxCalculation.id
          : null,
      }),
      {
        listSubtotalCents: checkoutListSubtotalCents,
        discounts: checkoutDiscounts,
      },
    );

    await supabase
      .from("ticket_checkout_sessions")
      .update({
        tax_calculation_id: taxCalculation.id.length > 0
          ? taxCalculation.id
          : null,
        tax_amount_cents: taxCents,
        // ORCH-1006 §A.3/§C.6 — the canonical money record. finalize copies it to
        // orders.pricing_breakdown (FLAG: the live biz_ticket_checkout_finalize
        // does not yet copy this column — see the implementor report follow-up).
        pricing_breakdown: pricingBreakdown,
        updated_at: new Date().toISOString(),
      })
      .eq("id", checkoutSessionId);
    // Issue #3872 (F3) — the PaymentIntent below is created for
    // pricingBreakdown.buyer_total_cents; the explicit totals come from the same
    // breakdown, so orders.buyer_total_cents is the charged amount (the session's
    // total_cents stays the ticket base, its legacy meaning).
    await persistTicketSessionMoneyTruth(
      supabase,
      checkoutSessionId,
      pricingBreakdown,
      undefined,
      checkoutListSubtotalCents,
    );

    let paymentIntent: {
      id: string;
      client_secret?: string | null;
    };
    let stripe: ReturnType<typeof stripeTicketCheckout> | null = null;
    try {
      stripe = stripeTicketCheckout();
      // ORCH-0843 — direct-charge shape for the native PaymentIntent path.
      // PaymentIntent is created on the connected account via the Stripe-
      // Account header (third-arg request option `stripeAccount`). The
      // platform-level "MINGLA*" prefix on the buyer's card statement is
      // handled via the connected account's account-level default in Stripe
      // Dashboard (operator config) — NOT via PI statement_descriptor_suffix
      // (which is a separate suffix mechanism). See SPEC §3.1.2.
      // ORCH-0849: payment_method_types sourced from
      // _shared/stripePaymentMethods.ts curated allowlist (Card + Link).
      // Apple Pay + Google Pay surface through the `card` type when the
      // mobile SDK initialises with merchantIdentifier / Google Pay plugin
      // — they are NOT valid payment_method_types values. Phase 2 methods
      // (Cash App Pay, Klarna/Afterpay, ACH/SEPA, regional redirects) remain
      // forbidden — each needs its own ORCH proving redirect-flow / delayed-
      // method plumbing. Invariant I-PROPOSED-STRIPE-PM-METHOD-ALLOWLIST.
      // CI gates: i-stripe-pm-method-allowlist.mjs (allowlist) +
      // orch-0837-regression-check.mjs T-C1 (still bans
      // automatic_payment_methods: enabled: true).
      const piCreateBody: Record<string, unknown> = {
        // ORCH-1006 §C.4 — the inclusive all-in buyer total from the engine
        // breakdown (NOT the raw exclusive amount_total). For GB inclusive this
        // equals the buyer subtotal; for flat-absorb it is the subtotal too.
        amount: pricingBreakdown.buyer_total_cents,
        currency,
        // ORCH-0869 [Tr3 Installment Payments]: when deposit is installment-
        // plan-root, save PM for off-session installment charges.
        ...(isInstallmentPlan
          ? { setup_future_usage: "off_session" as const }
          : {}),
        // ORCH-0925: installment plans MUST attach a Stripe Customer so the
        // saved PM binds to the Customer (cron later charges off-session via
        // {customer, payment_method}). customerId is provisioned earlier in
        // this handler (FATAL on failure for installment plans). Full-pay PIs
        // do NOT receive a customer field (preserves ORCH-0843 direct-charge
        // shape + ORCH-0844 guest-mode fallback).
        ...(isInstallmentPlan && customerId !== null
          ? { customer: customerId }
          : {}),
        payment_method_types: [...getPaymentMethodTypes()],
        metadata: {
          mingla_checkout_session_id: checkoutSessionId,
          mingla_event_id: eventId,
          mingla_buyer_email: buyerEmail,
          mingla_tax_calculation_id: taxCalculation.id,
          ...(checkoutDiscountMetadata.length > 0
            ? { mingla_discount_ids: checkoutDiscountMetadata }
            : {}),
          // ORCH-0869: deposit PI marker for finalize RPC discrimination.
          ...(isInstallmentPlan
            ? { mingla_installment_plan_root: "true" }
            : {}),
          // ORCH-1072: record the booked experience occurrence on the PaymentIntent
          // (Stripe metadata is a free-form string map — keys ≤40 chars, values
          // ≤500 chars: https://docs.stripe.com/api/metadata). Omitted when null →
          // PI metadata byte-identical for events/trips/one-off experiences.
          ...(eventDateId !== null
            ? { mingla_event_date_id: eventDateId }
            : {}),
          // issue #2160 — spread AFTER the ORCH-1072 key above, so the ANCHOR
          // wins on a multi-day cart while that frozen shape stays literally
          // intact. `mingla_event_date_count` lets a reconciliation tell a
          // two-day order from a one-day one without a join. Both omitted when
          // no day set was sent → PI metadata byte-identical for events, trips
          // and one-off experiences.
          ...(orderedEventDateIds.length > 0 && anchorEventDateId !== null
            ? {
              mingla_event_date_id: anchorEventDateId,
              ...(orderedEventDateIds.length > 1
                ? {
                  mingla_event_date_count: String(orderedEventDateIds.length),
                }
                : {}),
            }
            : {}),
        },
      };
      // ORCH-0869 [Tr3] installment plans MUST be card-only because off_session
      // confirms require a saved PaymentMethod and only `card` is supported in
      // the saved-PM + auto-charge pipeline for v1 (SPEC H-2; Link off_session
      // semantics excluded). Replace the default full-allowlist after the base
      // body is constructed so the ORCH-0849 R-3 gate still sees the literal
      // `payment_method_types: [...getPaymentMethodTypes()]` pattern above on a
      // non-comment line, AND every value still flows through the SAME
      // _shared/stripePaymentMethods.ts allowlist (the installment helper is a
      // .filter(m => m === "card") of MINGLA_PM_ALLOWLIST, not a fresh literal).
      if (isInstallmentPlan) {
        piCreateBody.payment_method_types = [
          ...getInstallmentPaymentMethodTypes(),
        ];
      }
      if (applicationFeeAmountCents > 0) {
        // ORCH-0843 — Mingla's platform cut on direct charges.
        piCreateBody.application_fee_amount = applicationFeeAmountCents;
      }
      // @ts-ignore -- Stripe SDK namespace is runtime-provided in Deno.
      paymentIntent = nativeClaim?.outcome === "existing_ready" &&
          typeof nativeClaim.providerObjectId === "string"
        ? await stripe.paymentIntents.retrieve(nativeClaim.providerObjectId, {
          stripeAccount: stripeAccountId,
        })
        : await stripe.paymentIntents.create(
          piCreateBody,
          {
            idempotencyKey: `ticket_checkout:${checkoutSessionId}`,
            // ORCH-0843 — direct-charge: Stripe-Account header. Replaces
            // destination-charge transfer_data.destination.
            stripeAccount: stripeAccountId,
          },
        );
    } catch (err) {
      if (nativeClaim?.outcome === "fresh_claim") {
        await markTicketProviderUnknown(supabase, {
          attemptId: String(nativeClaim.attemptId),
          claimedEpoch: Number(nativeClaim.epoch),
        }).catch(() => undefined);
      }
      const failure = classifyStripePaymentIntentCreateFailure(err);
      console.error(
        "[ticket-checkout-create] payment intent create failed",
        failure.detail,
      );
      // Preserve the structured, non-secret diagnostic without converting an
      // ambiguous provider result into a final failed sale. Exact-key recovery
      // remains owned by provider_unknown reconciliation.
      await supabase
        .from("ticket_checkout_sessions")
        .update({
          failure_reason: failure.detail,
          updated_at: new Date().toISOString(),
        })
        .eq("id", checkoutSessionId)
        .is("stripe_payment_intent_id", null);
      return jsonResponse(
        { error: "payment_intent_create_failed", detail: failure.detail },
        failure.httpStatus,
      );
    }

    const clientSecret = String(paymentIntent.client_secret ?? "");
    if (nativeClaim?.outcome === "fresh_claim") {
      const nativeCommit = await commitTicketProviderAttempt(supabase, {
        attemptId: String(nativeClaim.attemptId),
        claimedEpoch: Number(nativeClaim.epoch),
        providerObjectId: paymentIntent.id,
        continuationFingerprint: await sha256Hex(clientSecret),
      }).catch(() => "revoked" as const);
      if (nativeCommit !== "ready") {
        if (stripe !== null) {
          try {
            await stripe.paymentIntents.cancel(paymentIntent.id, {}, {
              idempotencyKey: `ticket_checkout_cancel:${checkoutSessionId}`,
              stripeAccount: stripeAccountId,
            });
          } catch {
            // Durable revocation outbox owns reconciliation/retry.
          }
        }
        return jsonResponse(checkoutUnavailableResponse(), 409);
      }
    }
    const { error: persistPaymentError } = await supabase
      .from("ticket_checkout_sessions")
      .update({
        status: "processing_payment",
        stripe_payment_intent_id: paymentIntent.id,
        stripe_client_secret_last4: clientSecret.slice(-4),
        stripe_payment_intent_client_secret_hash: await sha256Hex(clientSecret),
        updated_at: new Date().toISOString(),
      })
      .eq("id", checkoutSessionId);
    if (persistPaymentError) {
      console.error(
        "[ticket-checkout-create] payment intent persist failed",
        persistPaymentError,
      );
      if (stripe !== null) {
        try {
          await cancelPaymentIntentIfClientAvailable(stripe, paymentIntent.id);
        } catch (cancelError) {
          console.error(
            "[ticket-checkout-create] payment intent cancel failed",
            cancelError,
          );
        }
      }
      return jsonResponse(
        {
          error: "payment_session_persist_failed",
          detail: persistPaymentError.message,
        },
        500,
      );
    }

    return jsonResponse({
      kind: "requires_payment",
      checkoutSessionId,
      buyerStatusToken,
      // ORCH-1006 §C.4 — buyer_total is the inclusive all-in (= PI amount).
      totalCents: pricingBreakdown.buyer_total_cents,
      subtotalCents: totalCents,
      taxCents,
      taxBreakdown: taxCalculation.tax_breakdown,
      // ORCH-1034 — settlement (charge) currency, not the legacy GBP-fallback.
      // This is the currency the buyer's card is actually charged in (PI currency).
      currency: currency.toUpperCase(),
      clientSecret,
      paymentIntentId: paymentIntent.id,
      // ORCH-1006 §C.4 — canonical breakdown for the receipt/confirmation.
      pricingBreakdown,
      // ORCH-1238 — fail-closed mode-validated resolver. Throws (→ 500 via the
      // wrapEdgeHandler onError envelope) rather than ever returning a pk whose
      // prefix mismatches MINGLA_STRIPE_MODE.
      publishableKey: resolvePublishableKey(),
      // ORCH-0844 NEW: Connect direct-charge mobile config.
      // stripeAccountId is the connected account the PI lives on (above).
      // customerId / customerEphemeralKeySecret are paired-or-absent:
      // both populated (Customer ready), or both null (guest mode).
      stripeAccountId,
      customerId,
      customerEphemeralKeySecret,
    });
  }, {
    onError: (_err, requestId) =>
      jsonResponse({ error: "internal_error", requestId }, 500),
  });

if (import.meta.main) {
  serve(createTicketCheckoutCreateHandler());
}
