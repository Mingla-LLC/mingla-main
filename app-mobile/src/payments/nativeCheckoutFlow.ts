/**
 * nativeCheckoutFlow — consumer-side glue between Stripe PaymentSheet
 * (via @mingla/payments-native) and the ticket-checkout-create edge
 * function.
 *
 * Per META-ORCH-0827 Pass 2 Step 9. This file is per-app glue (not in the
 * package) because it depends on app-mobile's supabase client + edge
 * function error util — those stay per-app per DEC-PASS2-4.
 *
 * Flow:
 *   1. Caller passes eventId + ticketLines + buyer info (from auth profile)
 *   2. Invoke ticket-checkout-create with surface: "native"
 *   3. Branch on response.kind:
 *      - free_completed → return {outcome: "succeeded", orderId}
 *      - requires_payment → initPaymentSheet → presentPaymentSheet → return outcome
 *      - requires_web_redirect → should not happen on native; treat as failure
 */

import {
  isStripeGooglePayTestEnv,
  useStripePaymentSheet,
} from "@mingla/payments-native";
import {
  createCheckoutAttemptTracker,
  isCheckoutAttemptId,
  TICKET_CHECKOUT_CONTRACT_VERSION,
} from "@mingla/offering-rendering/ticketCheckoutContract";
import type {
  CheckoutReviewDetail,
  TicketCheckoutReview,
  TicketQuote,
} from "@mingla/offering-rendering/discountQuote";
import { initStripe } from "@stripe/stripe-react-native";
// META-ORCH-1076 [Paystack Africa] — in-app browser for the Paystack hosted
// checkout redirect (the pre-ORCH-0849 hosted-checkout primitive). The buyer
// pays on Paystack's page; we never parse payment state from the redirect URL —
// we poll ticket-checkout-status, which is driven by the verified charge.success
// webhook (the source of truth).
//   https://paystack.com/docs/guides/using_the_paystack_checkout_in_a_mobile_webview/
import * as WebBrowser from "expo-web-browser";

import { supabase } from "../services/supabase";
import {
  clearUnfinishedKey,
  peekUnfinishedKey,
} from "../services/unfinishedCheckoutService";
import { checkoutAdTrackingFields } from "./checkoutAdTracking";
import {
  extractFunctionError,
  extractFunctionErrorFields,
} from "../utils/edgeFunctionError";
import { buildApplePayCartItems } from "./applePayCartItem";
// issue #2229 [raw checkout error tokens] — the ONE owner of native buyer copy.
// extractFunctionError returns the server's MACHINE TOKEN; nothing here may put
// that on a screen.
import {
  CHECKOUT_AWAITING_CONFIRMATION_MESSAGE,
  CHECKOUT_DETAILS_INCOMPLETE_MESSAGE,
  CHECKOUT_NO_HANDOFF_MESSAGE,
  CHECKOUT_PAGE_EXPIRED_MESSAGE,
  CHECKOUT_RECHECK_FAILED_MESSAGE,
  CHECKOUT_TICKETS_NOT_ISSUED_MESSAGE,
  CHECKOUT_UPDATE_APP_MESSAGE,
  nativeCheckoutBookedStartRaiseMessage,
  nativeCheckoutErrorMessage,
  nativeCheckoutExtrasRaiseMessage,
  nativeCheckoutProviderMinimumMessage,
  nativePaystackReturnMessage,
} from "./checkoutErrorMessages";
import { CHECKOUT_BELOW_PROVIDER_MINIMUM } from "@mingla/offering-rendering/ticketProviderMinimum";
// #4541 R2.10 — pure store (no React, no native modules).
import { forgetCheckoutForm, reportCheckoutFormRefusal } from "../components/forms/checkoutFormRefusal";
import {
  clearNativeCheckoutRecoveryFor,
  createNativeCheckoutRecoveryPointer,
  isNativeCheckoutRecoveryAvailable,
  NATIVE_CHECKOUT_PENDING_BODY,
  NATIVE_CHECKOUT_PENDING_TITLE,
  persistNativeCheckoutRecovery,
  reconcileNativeCheckout,
  recoverNativeCheckout,
  type NativeCheckoutOutcome,
} from "./nativeCheckoutRecovery";

export type { NativeCheckoutOutcome } from "./nativeCheckoutRecovery";

// issue #3281 (bundle 6d) — the held-page store and the Android return wait
// are shared with the Host app (packages/payments-native), so both apps keep
// one implementation of: one page per cart, the server's own session expiry,
// wall-clock-and-monotonic elapsed time, and a sign-out generation.
import {
  waitForPaymentPageClosed,
  type AppStateLike,
} from "@mingla/payments-native/paymentPageReturn";
import {
  clearAllHeldHandoffs as clearSharedHeldHandoffs,
  clearHeldHandoff,
  dropHeldHandoff,
  handoffClockNow,
  handoffGeneration,
  handoffLifetimeMs,
  holdHandoff,
  isHandoffLive,
  monotonicNow,
  readHeldHandoff,
  tightenHandoffLifetime,
  type HeldPaystackHandoff,
} from "@mingla/payments-native/paystackHeldHandoff";

/**
 * issue #2265 — what the flow is doing RIGHT NOW, so the surface the buyer
 * committed on can say it out loud instead of going silent for 25 seconds.
 *
 * Emitted through `NativeCheckoutInput.onPhase`. Optional everywhere: a caller
 * that does not pass `onPhase` gets byte-identical behaviour to before.
 */
export type NativeCheckoutPhase =
  /** ticket-checkout-create is in flight (all rails). */
  | "creating"
  /** About to present the Paystack hosted-checkout browser. */
  | "opening_payment_page"
  /** About to present the Stripe PaymentSheet. */
  | "presenting_sheet"
  /** Browser closed; polling ticket-checkout-status for the verdict. */
  | "confirming_payment";

/**
 * Fire a phase at the caller WITHOUT letting the caller break the money path.
 * A listener that throws is a caller bug; it must never abort a checkout.
 */
const emitPhase = (
  onPhase: ((phase: NativeCheckoutPhase) => void) | undefined,
  phase: NativeCheckoutPhase,
): void => {
  if (onPhase === undefined) return;
  try {
    onPhase(phase);
  } catch (err) {
    console.warn("[nativeCheckoutFlow] onPhase listener threw", err);
  }
};

export interface NativeCheckoutInput {
  /** #3859 — omitted callers stay on the legacy v1 request contract. */
  checkoutContractVersion?: typeof TICKET_CHECKOUT_CONTRACT_VERSION;
  /** #3859 — explicit purchase-terms act; required by checkout v2. */
  purchaseTermsAccepted?: boolean;
  /** Signed-in Explorer account that owns v2 restart recovery. */
  accountId?: string;
  eventId: string;
  /** #3872 — normalized code and the exact server quote the buyer accepted. */
  discountCode?: string | null;
  quoteDigest?: string;
  quoteListDigest?: string;
  acceptedTotalCents?: number;
  lines: Array<{
    ticketTypeId: string;
    quantity: number;
    paymentPlanChoice?: "full" | "installments";
    byDate?: Record<string, number>;
    /** issue #3281 — extras on this ticket; the server prices them. */
    addOns?: Array<{ addOnId: string; quantity: number }>;
  }>;
  buyer: {
    name: string;
    email: string;
    phone: string;
    marketingOptIn?: boolean;
    // ORCH-1006 Surface 6: the buyer no longer types a billing address (tax is
    // sourced at the venue server-side). Optional + forwarded only when present
    // for backward compatibility with any non-native caller.
    address?: {
      line1: string;
      line2?: string;
      city: string;
      state?: string;
      postal: string;
      country: string;
    };
  };
  idempotencyKey?: string;
  taxCalculationId?: string | null;
  // ORCH-1072: the chosen experience occurrence (event_dates.id). Forwarded to
  // ticket-checkout-create so a recurring/multi-date experience books the right
  // date. Omitted for events/trips/one-off → request shape byte-identical.
  eventDateId?: string | null;
  // #2230: chosen multi-day EVENT occurrences. The existing singular field
  // above remains the experience authority and is deliberately untouched.
  eventDateIds?: readonly string[] | null;
  /** issue #3281 — open-daily booked start (ISO). Omitted when absent. */
  bookedStartAt?: string | null;
  /** issue #3281 R2 — block hire end (ISO). Omitted when absent. */
  bookedEndAt?: string | null;
  /** issue #3281 R2 — guest party size. Omitted when absent. */
  partySize?: number | null;
  // ORCH-1016: trip intake answers ride the existing ticket-checkout-create body
  // key → orders.intake_form_data. The key is already supported server-side
  // (ticket-checkout-create reads it for trip checkouts); this just forwards it
  // from the native consumer path. No new edge-fn contract.
  intakeFormData?: Array<{
    ticket_type_id: string;
    schema_version_id: string;
    answers: Record<string, unknown>;
  }>;
  /** #3859 private upload draft; required whenever intakeFormData is sent. */
  intakeUploadSessionId?: string;
  /**
   * #4541 R2.10 — the brand form capability marker (C1): sent for events and
   * experiences once the cart's questions read succeeded (including "no
   * form"), so this build's orders stop completing as "to answer".
   */
  brandFormStep?: 1;
  /** #4541 R2.10 — answers to the page's live form, only when there are any. */
  brandForm?: {
    formId: string;
    versionId: string;
    answers: Record<string, string | string[] | null>;
  };
  // ORCH-1130 [public trip page payment-structure] / DISC-1130-A consent fix —
  // the buyer's explicit pay-full vs pay-over-time choice for a plan trip.
  // Forwarded as the `payment_plan_choice` body key (already accepted by
  // ticket-checkout-create). When the trip has a plan the caller MUST pass an
  // explicit "full" | "installments" — NEVER omit, or the server defaults to
  // 'auto' (deposit-only) with no buyer consent. No-plan trips omit the key →
  // request shape stays byte-identical (the edge-fn default path is untouched).
  paymentPlanChoice?: "full" | "installments";
  // ORCH-1244 (Apple Guideline 4.9) — the on-screen product name (event / trip /
  // experience title) the caller is purchasing. Becomes the Apple Pay summary
  // line label so the sheet shows the PRODUCT, not the bare company name. The
  // calling detail screen always has this (it's the title on screen). Optional
  // for back-compat; an empty/missing value falls back to "Ticket" — NEVER
  // "Mingla". Client-only: NOT sent to the edge function.
  displayTitle?: string;
  /**
   * issue #2265 — progress callback so the surface the buyer committed on (the
   * consumer cart sheet) can say what it is waiting for instead of going
   * silent. Optional; client-only, NOT sent to the edge function; a listener
   * that throws is swallowed by `emitPhase` so it can never abort a checkout.
   */
  onPhase?: (phase: NativeCheckoutPhase) => void;
}

type CheckoutCreateResponse =
  | {
      kind: "free_completed";
      orderId: string;
      buyerStatusToken?: string;
      attachedToAccount?: boolean;
    }
  | {
      kind: "requires_payment";
      checkoutSessionId: string;
      buyerStatusToken: string;
      totalCents: number;
      subtotalCents: number;
      taxCents: number;
      taxBreakdown: unknown[];
      currency: string;
      clientSecret: string;
      paymentIntentId: string;
      publishableKey: string | null;
      // ORCH-0844 — Connect direct-charge mobile config. The PI lives on
      // a connected account (ORCH-0843 direct-charge shape); the mobile
      // Stripe SDK MUST be re-initialised with this stripeAccountId before
      // initPaymentSheet, otherwise the SDK's mid-sheet confirm hits Stripe
      // under the platform context and the client_secret is rejected with
      // a 404 (manifests on iOS 26 as native RCTPromiseResolveBlock firing
      // twice → "tried to resolve a promise more than once" bridge warning).
      // customerId + customerEphemeralKeySecret are paired-or-absent: when
      // the edge function's Connect-scoped Customer/ephemeralKey creation
      // fails, both are null and the mobile sheet falls back to guest mode.
      stripeAccountId: string;
      customerId: string | null;
      customerEphemeralKeySecret: string | null;
    }
  | {
      kind: "requires_web_redirect";
      checkoutSessionId: string;
      buyerStatusToken: string;
      hostedCheckoutUrl: string | null;
      totalCents: number;
      currency: string;
    }
  // META-ORCH-1076 [Paystack Africa] — Nigerian (NGN) brands. The buyer is sent
  // to Paystack's hosted checkout in an in-app browser, then we poll the server
  // for the finalized order (driven by the verified charge.success webhook).
  | {
      kind: "requires_paystack_redirect";
      checkoutSessionId: string;
      buyerStatusToken: string;
      authorizationUrl: string;
      returnUrl: string;
      reference: string;
      /** issue #3281 (bundle 6c server) — seconds left on the session. */
      expiresInSeconds?: number;
      totalCents: number;
      currency: string;
    };

const MERCHANT_DISPLAY_NAME = "Mingla";

// META-ORCH-1076 — bounded poll for the Paystack order (webhook is the truth;
// the redirect is unreliable). ~25s budget at 1.5s intervals.
const PAYSTACK_POLL_INTERVAL_MS = 1500;
const PAYSTACK_POLL_MAX_ATTEMPTS = 17;

/**
 * issue #2264 — the three things the server can actually tell us, kept
 * DISTINCT. The prior `Promise<string | null>` collapsed "the buyer never paid"
 * and "no order yet" into the same `null`, which is the whole defect.
 */
type PaystackPollOutcome =
  /** The order exists. The only success. */
  | { kind: "finalized"; orderId: string; attachedToAccount?: boolean }
  /** Money/order exists, but issued tickets are not yet server-visible. */
  | { kind: "order_pending" }
  /** The server reached a terminal verdict; `code` is its bounded token. */
  | { kind: "terminal"; code: string | null }
  /**
   * The server REFUSED the sale with `checkout_unavailable` — at HTTP 409 (the
   * session was revoked, or the payment is being reversed) or at HTTP 200 via
   * #2198's verifier, which emits that token ONLY for `paid_reversal_pending`.
   * No tickets will be issued, and what happens to the money is decided by the
   * #2079 refund machinery, not here. Terminal.
   */
  | { kind: "refused"; code: string | null }
  /** The budget ran out with no answer either way. */
  | { kind: "timeout" };

/** What ONE `ticket-checkout-status` read told us. */
type CheckoutStatusReading =
  | Exclude<PaystackPollOutcome, { kind: "timeout" }>
  /** issue #3281 (bundle 6d) — the server answered: not settled yet. */
  | { kind: "pending" }
  /** No usable answer: a thrown call, an HTTP error other than 409, no body. */
  | { kind: "no_answer" };

/**
 * Ask `ticket-checkout-status` once and say what the answer means.
 *
 * A 409 arrives as `error` with `data` null, so reading only `data` turned the
 * server's definitive refusal into "no answer yet" and the buyer waited out the
 * whole budget for a sale that had already been refused.
 */
async function readCheckoutStatusOnce(
  checkoutSessionId: string,
  buyerStatusToken: string,
  requireIssuedTicket: boolean,
): Promise<CheckoutStatusReading> {
  let data:
    | {
        status?: string;
        order: {
          orderId: string;
          tickets?: unknown[];
          attachedToAccount?: boolean;
        } | null;
        error?: string;
      }
    | null
    | undefined;
  let error: unknown = null;
  try {
    // #2264 — the response type MUST declare `status` and `error`. The
    // previous generic named only `order`, so TypeScript hid the very fields
    // the server was sending.
    ({ data, error } = await supabase.functions.invoke<{
      status?: string;
      order: {
        orderId: string;
        tickets?: unknown[];
        attachedToAccount?: boolean;
      } | null;
      error?: string;
    }>("ticket-checkout-status", {
      body: { checkoutSessionId, buyerStatusToken },
    }));
  } catch (err) {
    // Transport failure is NOT an answer. Keep polling within the budget —
    // the buyer may well have paid and the webhook is still the truth.
    console.warn("[nativeCheckoutFlow] checkout-status poll failed", err);
    data = null;
    error = null;
  }
  // A finalized order OUTRANKS any status string: if the order exists, the
  // money moved and the tickets are real, whatever else the body says.
  const orderId = data?.order?.orderId;
  const attachedToAccount = data?.order?.attachedToAccount;
  if (orderId) {
    if (
      !requireIssuedTicket ||
      (Array.isArray(data?.order?.tickets) && data.order.tickets.length > 0)
    ) {
      return {
        kind: "finalized",
        orderId,
        ...(typeof attachedToAccount === "boolean"
          ? { attachedToAccount }
          : {}),
      };
    }
    return { kind: "order_pending" };
  }
  // #2264 — the server ALREADY answered this. ticket-checkout-status runs
  // #2198's Paystack verify on every poll and returns
  // { status:"failed", order:null, error:"paystack_charge_abandoned" } at HTTP 200
  // for a buyer who left without paying. Reading only `order` is what made the
  // app tell an unpaid buyer "we couldn't confirm your payment" after 25 seconds.
  // Do not narrow this response type again.
  // Invariant: I-PROPOSED-CHECKOUT-STATUS-ANSWER-NOT-DISCARDED.
  if (data?.status === "failed") {
    const code = data.error ?? null;
    // #2264 — `checkout_unavailable` at HTTP 200 is #2198's `paid_reversal_pending`
    // arm: the guest paid and the sale moved under the charge. It is a REFUSAL,
    // not an ordinary terminal reason, and the difference is not cosmetic — the
    // terminal arm below deliberately KEEPS the held Paystack page so the buyer
    // can reopen and finish. Reopening a page for a sale being reversed invites
    // a second payment, which is the harm this issue exists to stop.
    if (code === "checkout_unavailable") return { kind: "refused", code };
    return { kind: "terminal", code };
  }
  // A 409 is the server refusing the sale (revoked, or the payment is being
  // reversed). Read the status off error.context BEFORE extractFunctionError:
  // that helper CONSUMES the Response body and a body can only be read once.
  if (error != null) {
    const status =
      (error as { context?: { status?: number } })?.context?.status ?? null;
    // issue #3281 (bundle 6d) — 403 (not this buyer's token) and 404 (no
    // such session) are definitive too: the session cannot be paid here.
    if (status === 409 || status === 403 || status === 404) {
      const raw = await extractFunctionError(error, "");
      return { kind: "refused", code: raw.length > 0 ? raw : null };
    }
  }
  if (error == null && typeof data?.status === "string") {
    return { kind: "pending" };
  }
  return { kind: "no_answer" };
}

// META-ORCH-1076 — poll ticket-checkout-status until the order finalizes.
// NEVER fabricates success — only a real order_id produces `finalized`.
async function pollPaystackOrder(
  checkoutSessionId: string,
  buyerStatusToken: string,
  requireIssuedTicket: boolean,
  /**
   * issue #3281 (bundle 6d) — the page may still be open (Android split
   * screen). Paystack says `abandoned` / `failed` from initialize onward, so
   * those are not answers then: only an order, a refusal or a mismatch (money
   * moved) end the wait.
   */
  pageMayBeOpen = false,
): Promise<PaystackPollOutcome> {
  for (let attempt = 0; attempt < PAYSTACK_POLL_MAX_ATTEMPTS; attempt++) {
    const reading = await readCheckoutStatusOnce(
      checkoutSessionId,
      buyerStatusToken,
      requireIssuedTicket,
    );
    const stillPaying =
      pageMayBeOpen &&
      reading.kind === "terminal" &&
      reading.code !== "paystack_payment_mismatch";
    if (
      reading.kind !== "no_answer" &&
      reading.kind !== "pending" &&
      !stillPaying
    ) {
      return reading;
    }
    await new Promise((resolve) => setTimeout(resolve, PAYSTACK_POLL_INTERVAL_MS));
  }
  return { kind: "timeout" };
}

/**
 * issue #2227 [paystack payment page] — ONE create per checkout, structurally.
 *
 * The Paystack page this cart was already sent to, held IN MEMORY for the app's
 * lifetime so the buyer's next tap on the SAME cart re-opens the page they were
 * already given instead of asking the server for a second checkout (which the
 * server correctly refuses with 409 `checkout_in_progress`). This is the native
 * shape of what #2188 (`39b5147e9`) built on web against a cart fingerprint.
 *
 * MEMORY ONLY — never AsyncStorage, never a persisted store. A Paystack
 * authorization URL is a bearer capability to a payment page; persisting it
 * would leave a live payment link on disk after the app closes.
 *
 * Keyed by eventId (so a refusal for THIS event can find it) and matched on a
 * fingerprint of what is actually being bought, so a held URL can only ever be
 * replayed for the SAME purchase. Change the tickets, the buyer, the day or the
 * payment-plan choice and the fingerprint moves, the held URL stops matching,
 * and a fresh create runs — correct, because that is a different purchase with
 * a different server-side idempotency key.
 */
// issue #3281 (bundle 6d) — the held pages now live in the shared store
// (packages/payments-native/paystackHeldHandoff.ts): per event AND per
// purchase fingerprint, bounded by the server's own seconds left (14 minutes
// at most), timed on the wall clock and the monotonic clock, and dropped on
// sign-out through a generation that stale continuations respect.

// #3859 — one in-memory UUID is retained through an unchanged logical retry,
// rotated when canonical checkout input changes, and cleared on success/sign-out.
const checkoutAttemptTracker = createCheckoutAttemptTracker();

const normalizedEventDateIds = (
  input: NativeCheckoutInput,
): string[] => [...new Set(
  (input.eventDateIds ?? []).filter((id) => typeof id === "string" && id.length > 0),
)];

const checkoutFingerprint = (input: NativeCheckoutInput): string => {
  const eventDateIds = normalizedEventDateIds(input);
  return JSON.stringify({
    eventId: input.eventId,
    eventDateId: input.eventDateId ?? null,
    ...(eventDateIds.length > 0 ? { eventDateIds } : {}),
    email: input.buyer.email.trim().toLowerCase(),
    phone: input.buyer.phone.trim(),
    lines: input.lines.map((line) => [
      ...(line.paymentPlanChoice === undefined
        ? [line.ticketTypeId, line.quantity]
        : [line.ticketTypeId, line.quantity, line.paymentPlanChoice]),
      ...(line.byDate !== undefined ? [line.byDate] : []),
      // issue #3281 — other extras are another cart.
      ...(line.addOns !== undefined ? [line.addOns] : []),
    ]),
    paymentPlanChoice: input.paymentPlanChoice ?? null,
    purchaseTermsAccepted: input.purchaseTermsAccepted === true,
    discountCode: input.discountCode?.trim().toUpperCase() ?? null,
    quoteDigest: input.quoteDigest ?? null,
    intakeFormData: input.intakeFormData ?? null,
    idempotencyKey: input.idempotencyKey ?? null,
    ...(input.bookedStartAt !== undefined &&
        input.bookedStartAt !== null &&
        input.bookedStartAt.length > 0
      ? { bookedStartAt: input.bookedStartAt }
      : {}),
    ...(input.bookedEndAt !== undefined &&
        input.bookedEndAt !== null &&
        input.bookedEndAt.length > 0
      ? { bookedEndAt: input.bookedEndAt }
      : {}),
    ...(typeof input.partySize === "number" &&
    Number.isFinite(input.partySize) &&
    input.partySize >= 1
      ? { partySize: Math.floor(input.partySize) }
      : {}),
  });
};

/**
 * issue #2253 (absorbed into #2264) — THE single-flight guard.
 *
 * The flow refuses a second concurrent checkout ON ITS OWN, independent of any
 * caller's guard. Before this, the only concurrency state in this file was
 * `heldPaystackHandoffs`, which is a Paystack REPLAY cache consulted only on
 * the `requires_paystack_redirect` path — the free and Stripe rails reached
 * `ticket-checkout-create` with nothing stopping a second concurrent call, and
 * the three screen-level `checkoutInFlight` flags were the only thing between a
 * double tap and two checkouts. "Every caller remembers" is not a contract on a
 * money path, and #2265's fix rewrites exactly those callers.
 *
 * ONE checkout at a time per app instance — deliberately NOT "one per cart". A
 * buyer with two events open must not be able to start two checkouts either.
 *
 * Invariant: I-PROPOSED-NATIVE-CHECKOUT-SINGLE-FLIGHT.
 */
let activeCheckoutFingerprint: string | null = null;
let singleFlightSeq = 0;

/**
 * issue #2227 QA F-3 — Constitution #6, *logout clears everything*.
 *
 * A Paystack authorization URL is a BEARER CAPABILITY to a live payment page,
 * scoped to one buyer (the fingerprint carries their email and phone). The
 * header above refuses to put it on disk for exactly that reason; memory that
 * outlives the session it belongs to is the same argument one step weaker. So
 * every hold — for every event — dies with the session.
 *
 * Called from `performPrivateAuthCleanup`, which is the single funnel for
 * sign-out, account switch and JWT expiry.
 *
 * #2253 — the in-flight guard is cleared here too. A sign-out that lands while
 * a checkout is mid-flight must not strand the guard and deaden every later
 * buy tap for the life of the process.
 */
/**
 * #4928 — the unfinished-checkout key for this event, only when the cart sheet started a record
 * (TicketCartSheet → startUnfinished). Omitted otherwise, so the create body is byte-identical.
 */
export const unfinishedKeyField = (
  eventId: string,
): { unfinishedKey?: string } => {
  const key = peekUnfinishedKey(eventId);
  return key !== undefined ? { unfinishedKey: key } : {};
};

export const clearAllHeldHandoffs = (): void => {
  // issue #3281 (bundle 6d) — also bumps the shared sign-out generation, so a
  // checkout still in flight can no longer hold, open, report or clear
  // anything for the account that just left.
  clearSharedHeldHandoffs();
  checkoutAttemptTracker.reset();
  activeCheckoutFingerprint = null;
};

/**
 * Send the buyer to Paystack, then poll the server for the finalized order.
 *
 * Used both for a freshly created checkout AND for replaying a held one, so
 * both paths get identical browser handling and identical polling.
 *
 * issue #3281 (bundle 6d) — `generation` is the sign-out generation captured
 * before this checkout's first network call: once it moves, nothing below may
 * hold, clear or report for the account that left. Recovery-pointer clears
 * only ever delete THIS session's pointer.
 */
/** react-native's AppState, or undefined if it cannot be loaded here. */
const appStateForPaymentPage = () => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rn = require("react-native") as { AppState?: AppStateLike };
    return rn.AppState ?? undefined;
  } catch {
    return undefined;
  }
};

async function followPaystackHandoff(
  eventId: string,
  handoff: HeldPaystackHandoff,
  generation: number,
  onPhase?: (phase: NativeCheckoutPhase) => void,
  includeProvider = false,
): Promise<NativeCheckoutOutcome> {
  const clearPointer = async () => {
    if (includeProvider) {
      await clearNativeCheckoutRecoveryFor(handoff.checkoutSessionId);
    }
  };
  // Every caller checks this first; checked here too so no path can open a
  // page for an account that has left.
  if (handoffGeneration() !== generation) return { outcome: "canceled" };
  // issue #3281 (bundle 6d) — the session can run out between being held (or
  // re-checked) and here. An expired page is never opened; only THIS cart's
  // page is dropped. The pointer is cleared: nothing was opened against it.
  if (!isHandoffLive(handoff)) {
    dropHeldHandoff(eventId, handoff.fingerprint, generation);
    await clearPointer();
    return { outcome: "failed", message: CHECKOUT_PAGE_EXPIRED_MESSAGE };
  }
  emitPhase(onPhase, "opening_payment_page");
  let opened: WebBrowser.WebBrowserResult;
  try {
    // #2227 — DO NOT change this back to openAuthSessionAsync with an https redirect.
    // The server's returnUrl is https://host.usemingla.com/..., and expo-web-browser
    // >= 15 selects ASWebAuthenticationSession(callback: .https(...)) on iOS >= 17.4,
    // which REQUIRES a `webcredentials:` Associated Domain the app does not have.
    // iOS destroys the session in <100ms and logs it as "cancelled by user", so the
    // buyer never sees Paystack. Proven 2026-08-18; see issue #2227.
    // Invariant: I-PROPOSED-NATIVE-BROWSER-NO-HTTPS-AUTHSESSION.
    opened = await WebBrowser.openBrowserAsync(handoff.authorizationUrl);
  } catch (err) {
    // #2227 F-2 — openBrowserAsync throws only for an invalid URL or an
    // unavailable module, i.e. states in which the page was PROVABLY never
    // shown. The buyer cannot have paid, so do NOT walk into a 25-second poll
    // they cannot win: tell them now.
    console.warn("[nativeCheckoutFlow] paystack browser did not open", err);
    await clearPointer();
    return { outcome: "failed", message: CHECKOUT_NO_HANDOFF_MESSAGE };
  }

  // iOS refuses to present when another in-app browser session is already open.
  // Same fact as a throw: the buyer never saw Paystack. Never poll on it.
  if (opened.type === WebBrowser.WebBrowserResultType.LOCKED) {
    await clearPointer();
    return { outcome: "failed", message: CHECKOUT_NO_HANDOFF_MESSAGE };
  }

  // issue #3281 (bundle 6d) — on Android `openBrowserAsync` returns `opened`
  // while the buyer is still on the page: wait until they are back.
  // This app's own AppState is passed in: the shared module cannot resolve
  // react-native from packages/ in every runner. Loaded only when needed
  // (`opened`, i.e. Android), so the flow module itself never loads it.
  const pageReturn = await waitForPaymentPageClosed(opened, {
    appState: opened.type === "opened" ? appStateForPaymentPage() : undefined,
  });
  if (handoffGeneration() !== generation) return { outcome: "canceled" };

  // Any other resolution (dismiss / cancel / opened) is indistinguishable from
  // "the buyer closed the page after paying", so the server decides — the
  // webhook is the truth source and the poll is what waits for it.
  //
  // #2264 F-6 — this poll runs ONLY after the browser has closed, and that
  // ordering is load-bearing. Paystack reports a transaction as `abandoned` from
  // initialize onward, before the buyer has typed anything, so a poll running
  // concurrently with an OPEN browser would tell a paying buyer they walked away.
  // #2250's auto-close needs a concurrent poll: when it lands, it must ignore the
  // terminal token until the browser is confirmed closed.
  // Invariant: I-PROPOSED-PAYSTACK-ABANDONED-ONLY-AFTER-BROWSER-CLOSES.
  emitPhase(onPhase, "confirming_payment");
  const poll = await pollPaystackOrder(
    handoff.checkoutSessionId,
    handoff.buyerStatusToken,
    includeProvider,
    pageReturn === "unconfirmed",
  );
  if (handoffGeneration() !== generation) return { outcome: "canceled" };
  if (poll.kind === "finalized") {
    clearHeldHandoff(eventId, generation);
    await clearPointer();
    return {
      outcome: "succeeded",
      orderId: poll.orderId,
      attachedToAccount: poll.attachedToAccount,
      ...(includeProvider ? { provider: "paystack" as const } : {}),
    };
  }
  if (poll.kind === "order_pending") {
    // A real order without issued tickets is not success. It is also unsafe to
    // reopen the provider page: money may already have moved. Keep the minimal
    // recovery pointer so restart/server reconciliation can finish the booking.
    clearHeldHandoff(eventId, generation);
    return {
      outcome: "pending",
      title: NATIVE_CHECKOUT_PENDING_TITLE,
      message: NATIVE_CHECKOUT_PENDING_BODY,
    };
  }
  // issue #3281 (bundle 6d) — a mismatch means money moved and the server
  // failed the session: reopening this page would invite a second payment.
  if (poll.kind === "terminal" && poll.code === "paystack_payment_mismatch") {
    dropHeldHandoff(eventId, handoff.fingerprint, generation);
    await clearPointer();
    return {
      outcome: "failed",
      message: nativePaystackReturnMessage(poll.code),
      token: poll.code,
    };
  }
  // #2264 — the held page is DELIBERATELY kept on both remaining arms. The
  // terminal branch performs no database write (proven from production
  // `updated_at`), so the session is still live and the Paystack page is still
  // payable: re-opening the page the buyer already has is the cheapest recovery
  // and is exactly what CHECKOUT_ABANDONED_MESSAGE promises them. Calling
  // clearHeldHandoff here would make that sentence a lie and force a second
  // create the server would refuse with 409 `checkout_in_progress`.
  if (poll.kind === "terminal") {
    await clearPointer();
    return {
      outcome: "failed",
      message: nativePaystackReturnMessage(poll.code),
      token: poll.code,
    };
  }
  // The server refused the sale itself. Unlike an abandoned page, the held
  // page is NOT a way back — re-opening it would ask the buyer to pay into a
  // refused checkout, possibly a second time — so it is released and the next
  // tap starts fresh.
  if (poll.kind === "refused") {
    dropHeldHandoff(eventId, handoff.fingerprint, generation);
    await clearPointer();
    return {
      outcome: "failed",
      message: CHECKOUT_TICKETS_NOT_ISSUED_MESSAGE,
      token: poll.code,
    };
  }
  if (includeProvider) {
    return {
      outcome: "pending",
      title: NATIVE_CHECKOUT_PENDING_TITLE,
      message: NATIVE_CHECKOUT_PENDING_BODY,
    };
  }
  return {
    outcome: "failed",
    message: CHECKOUT_AWAITING_CONFIRMATION_MESSAGE,
    token: null,
  };
}

/**
 * issue #3281 (bundle 6d) — before a HELD page is reopened, ask the server
 * whether it may still be paid (mirror of the Host app's re-check, 6b/6c).
 * Returns null when it may; otherwise the outcome to show, having dropped the
 * page when the answer was definitive.
 *
 *   1. One status read: an order that already finalized is the success it is;
 *      an order without issued tickets is pending (and keeps the recovery
 *      pointer so a restart can finish it); a refusal or a mismatch drops the
 *      page; no usable answer keeps the page but does not open it.
 *   2. The #1930 preflight: a sale paused or cancelled since (409) is not
 *      reopened but kept; a session that is gone or not this buyer's (403/404)
 *      drops the page; the server's own seconds left (60 s or less) drop it as
 *      expired; anything else keeps it closed.
 */
async function revalidateHeldHandoff(
  eventId: string,
  handoff: HeldPaystackHandoff,
  generation: number,
  requireIssuedTicket: boolean,
  includeProvider: boolean,
  persistPointer: () => Promise<boolean>,
): Promise<NativeCheckoutOutcome | null> {
  const reading = await readCheckoutStatusOnce(
    handoff.checkoutSessionId,
    handoff.buyerStatusToken,
    requireIssuedTicket,
  );
  if (handoffGeneration() !== generation) return { outcome: "canceled" };
  const clearPointer = async () => {
    if (includeProvider) {
      await clearNativeCheckoutRecoveryFor(handoff.checkoutSessionId);
    }
  };
  if (reading.kind === "finalized") {
    clearHeldHandoff(eventId, generation);
    await clearPointer();
    return {
      outcome: "succeeded",
      orderId: reading.orderId,
      attachedToAccount: reading.attachedToAccount,
      ...(includeProvider ? { provider: "paystack" as const } : {}),
    };
  }
  if (reading.kind === "order_pending") {
    // Money moved; tickets are not out yet. Never reopen the page, and keep a
    // recovery pointer so a restart can finish the booking. The page is only
    // released once the pointer is safely written: if the write fails, the
    // held page stays as the way back to this session (its next re-check
    // answers "pending" again; it is never reopened while an order exists).
    if (includeProvider && !(await persistPointer())) {
      if (handoffGeneration() !== generation) return { outcome: "canceled" };
      return {
        outcome: "pending",
        title: NATIVE_CHECKOUT_PENDING_TITLE,
        message: NATIVE_CHECKOUT_PENDING_BODY,
      };
    }
    clearHeldHandoff(eventId, generation);
    return {
      outcome: "pending",
      title: NATIVE_CHECKOUT_PENDING_TITLE,
      message: NATIVE_CHECKOUT_PENDING_BODY,
    };
  }
  if (reading.kind === "refused") {
    dropHeldHandoff(eventId, handoff.fingerprint, generation);
    await clearPointer();
    return {
      outcome: "failed",
      message: CHECKOUT_TICKETS_NOT_ISSUED_MESSAGE,
      token: reading.code,
    };
  }
  if (
    reading.kind === "terminal" &&
    reading.code === "paystack_payment_mismatch"
  ) {
    dropHeldHandoff(eventId, handoff.fingerprint, generation);
    await clearPointer();
    return {
      outcome: "failed",
      message: nativePaystackReturnMessage(reading.code),
      token: reading.code,
    };
  }
  // No usable answer: the preflight checks admission, not payment, so it
  // cannot stand in for this read. Keep the page; do not open it.
  if (reading.kind === "no_answer") {
    return { outcome: "failed", message: CHECKOUT_RECHECK_FAILED_MESSAGE };
  }
  let preflight: {
    data: { status?: string; expiresInSeconds?: unknown } | null;
    error: unknown;
  };
  // How old the page was when we asked: the server's seconds left are counted
  // from no earlier than this, so the tightened deadline can only be early.
  const askedAt = handoffClockNow();
  try {
    preflight = await supabase.functions.invoke<{
      status?: string;
      expiresInSeconds?: unknown;
    }>("ticket-checkout-status", {
      body: {
        checkoutSessionId: handoff.checkoutSessionId,
        buyerStatusToken: handoff.buyerStatusToken,
        preflight: true,
      },
    });
  } catch (err) {
    console.warn("[nativeCheckoutFlow] held page preflight failed", err);
    return { outcome: "failed", message: CHECKOUT_RECHECK_FAILED_MESSAGE };
  }
  if (handoffGeneration() !== generation) return { outcome: "canceled" };
  if (preflight.error == null && preflight.data?.status === "present_allowed") {
    // The server's own seconds left: a hold timed on this device can be
    // longer than the real session (a failed expiry read, a reused session).
    // The hold is shortened to match, and the caller checks it again before
    // writing the recovery pointer and right before opening the page.
    tightenHandoffLifetime(handoff, preflight.data.expiresInSeconds, askedAt);
    if (!isHandoffLive(handoff)) {
      dropHeldHandoff(eventId, handoff.fingerprint, generation);
      return { outcome: "failed", message: CHECKOUT_PAGE_EXPIRED_MESSAGE };
    }
    return null;
  }
  const status =
    (preflight.error as { context?: { status?: number } } | null)?.context
      ?.status ?? null;
  // A refusal here proves only that the page will not reopen, not that no
  // earlier payment went through (one can settle between the status read
  // and this check), so the copy never says "not charged".
  if (status === 403 || status === 404) {
    // The session is gone or is not this buyer's: THIS cart's page is spent
    // (bundle 6d: other carts' pages for the event are not this session's).
    dropHeldHandoff(eventId, handoff.fingerprint, generation);
    await clearPointer();
    return { outcome: "failed", message: CHECKOUT_TICKETS_NOT_ISSUED_MESSAGE };
  }
  if (status === 409) {
    // Not admitted right now (paused, cancelled, or the provider attempt is
    // not ready). Kept, not opened: every later tap re-checks first. A failed
    // check is a 503 and falls to the copy below.
    return { outcome: "failed", message: CHECKOUT_TICKETS_NOT_ISSUED_MESSAGE };
  }
  return { outcome: "failed", message: CHECKOUT_RECHECK_FAILED_MESSAGE };
}

async function preflightPaymentSheet(
  checkoutSessionId: string,
  buyerStatusToken: string,
  failClosedOnTransport = false,
): Promise<boolean> {
  try {
    const { data, error } = await supabase.functions.invoke<{ status?: string }>(
      "ticket-checkout-status",
      { body: { checkoutSessionId, buyerStatusToken, preflight: true } },
    );
    return error == null && data?.status === "present_allowed";
  } catch (error) {
    if (failClosedOnTransport) return false;
    throw error;
  }
}

export const useNativeCheckoutFlow = (): ((
  input: NativeCheckoutInput,
) => Promise<NativeCheckoutOutcome>) => {
  const { initPaymentSheet, presentPaymentSheet, isPaymentSheetSupported } =
    useStripePaymentSheet();

  return async (input: NativeCheckoutInput): Promise<NativeCheckoutOutcome> => {
    if (!isPaymentSheetSupported) {
      return {
        outcome: "failed",
        message: "Native payment is not available on this device.",
      };
    }

    const fingerprint = checkoutFingerprint(input);

    // issue #2253 — SINGLE FLIGHT. A second concurrent checkout — any cart, any
    // event — is refused here, before a single edge function is invoked. It
    // resolves `canceled` rather than `failed` because all three consumer
    // screens already treat `canceled` as silent, which is exactly right for a
    // tap that must simply do nothing.
    // Invariant: I-PROPOSED-NATIVE-CHECKOUT-SINGLE-FLIGHT.
    if (activeCheckoutFingerprint !== null) {
      return { outcome: "canceled" };
    }
    // issue #3281 (bundle 6d) — the claim is unique to THIS checkout, so a
    // checkout that outlived a sign-out never releases a newer one's claim.
    singleFlightSeq += 1;
    const claim = `${singleFlightSeq}:${fingerprint}`;
    activeCheckoutFingerprint = claim;
    // Captured before the first network call (recovery included): once a
    // sign-out moves it, nothing this checkout learns belongs to whoever is
    // signed in now.
    const generation = handoffGeneration();
    try {
      const result = await runCheckout(input, fingerprint, generation);
      if (handoffGeneration() !== generation) return { outcome: "canceled" };
      if (
        input.checkoutContractVersion === TICKET_CHECKOUT_CONTRACT_VERSION &&
        (result.outcome === "succeeded" || result.outcome === "review")
      ) {
        checkoutAttemptTracker.reset();
      }
      // #4541 — a booked event's typed questions and any refusal are done with.
      if (result.outcome === "succeeded") forgetCheckoutForm(input.eventId);
      return result;
    } finally {
      // Cleared on EVERY path, including a throw, or the buy control is dead
      // for the life of the process — but only if the claim is still ours.
      if (activeCheckoutFingerprint === claim) activeCheckoutFingerprint = null;
    }
  };

  /**
   * The checkout itself. Split out ONLY so the single-flight `try/finally`
   * above can wrap the entire body without re-indenting 200 lines of payment
   * code — behaviour is byte-identical to inlining it.
   */
  async function runCheckout(
    input: NativeCheckoutInput,
    fingerprint: string,
    generation: number,
  ): Promise<NativeCheckoutOutcome> {
    const onPhase = input.onPhase;

    if (
      input.checkoutContractVersion === TICKET_CHECKOUT_CONTRACT_VERSION &&
      typeof input.accountId === "string" &&
      input.accountId.length > 0
    ) {
      const recovered = await recoverNativeCheckout({
        accountId: input.accountId,
        eventId: input.eventId,
      });
      if (handoffGeneration() !== generation) return { outcome: "canceled" };
      if (recovered !== null) return recovered;
    }

    // issue #2227 — if this exact cart has already been handed a Paystack page,
    // RE-OPEN THAT ONE. The server refuses a second create for a cart with a
    // live provider attempt (409 `checkout_in_progress`) and it is right to;
    // re-following the URL we were already given is what the buyer actually
    // wants, and it is what makes "Reopen it to finish" true without a second
    // control. Structurally: one checkout produces exactly one create call
    // (#2188's property, carried onto native).
    const heldForCart = readHeldHandoff(input.eventId, fingerprint);
    if (heldForCart !== null) {
      const isV2 =
        input.checkoutContractVersion === TICKET_CHECKOUT_CONTRACT_VERSION;
      if (isV2 && (!input.accountId || !isNativeCheckoutRecoveryAvailable())) {
        return {
          outcome: "failed",
          message:
            "Update Mingla before paying so your booking can be recovered safely.",
        };
      }
      const persistPointer = async (): Promise<boolean> => {
        if (!isV2) return true;
        if (handoffGeneration() !== generation) return false;
        const written = await persistNativeCheckoutRecovery(
          createNativeCheckoutRecoveryPointer({
            checkoutSessionId: heldForCart.checkoutSessionId,
            buyerStatusToken: heldForCart.buyerStatusToken,
            accountId: input.accountId as string,
            eventId: input.eventId,
            provider: "paystack",
          }),
        );
        // A sign-out that landed during the write (its purge may already
        // have run): remove THIS pointer, never leave it for the next account.
        if (handoffGeneration() !== generation) {
          await clearNativeCheckoutRecoveryFor(heldForCart.checkoutSessionId);
          return false;
        }
        return written;
      };
      // issue #3281 (bundle 6d) — ask the server first: a sale refused, paused
      // or already paid since the page was held is never reopened.
      const refused = await revalidateHeldHandoff(
        input.eventId,
        heldForCart,
        generation,
        isV2,
        isV2,
        persistPointer,
      );
      if (handoffGeneration() !== generation) return { outcome: "canceled" };
      if (refused !== null) return refused;
      // Then the deadline, BEFORE a recovery pointer is written: a page that
      // will not open must not leave a pointer that answers "pending" forever.
      if (!isHandoffLive(heldForCart)) {
        dropHeldHandoff(input.eventId, heldForCart.fingerprint, generation);
        return { outcome: "failed", message: CHECKOUT_PAGE_EXPIRED_MESSAGE };
      }
      if (!(await persistPointer())) {
        if (handoffGeneration() !== generation) return { outcome: "canceled" };
        return {
          outcome: "failed",
          message:
            "Payment could not start safely. Try again after reopening Mingla.",
        };
      }
      // The replay path skips `ticket-checkout-create` entirely, so it never
      // emits "creating" — `followPaystackHandoff` opens with
      // "opening_payment_page", which is the honest first phase here.
      return await followPaystackHandoff(
        input.eventId,
        heldForCart,
        generation,
        onPhase,
        isV2,
      );
    }

    let checkoutAttemptId: string | undefined;
    if (input.checkoutContractVersion === TICKET_CHECKOUT_CONTRACT_VERSION) {
      if (input.purchaseTermsAccepted !== true) {
        return {
          outcome: "failed",
          message: CHECKOUT_DETAILS_INCOMPLETE_MESSAGE,
        };
      }
      // V2 has no scalar escape hatch: malformed or missing line choices fail
      // before ticket-checkout-create can reach a provider.
      if (input.paymentPlanChoice !== undefined) {
        return {
          outcome: "failed",
          message: CHECKOUT_TICKETS_NOT_ISSUED_MESSAGE,
        };
      }
      if (
        (input.intakeFormData?.length ?? 0) > 0 &&
        !isCheckoutAttemptId(input.intakeUploadSessionId)
      ) {
        return {
          outcome: "failed",
          message: CHECKOUT_TICKETS_NOT_ISSUED_MESSAGE,
        };
      }
      try {
        checkoutAttemptId = checkoutAttemptTracker.idFor({
          eventId: input.eventId,
          purchaseTermsAccepted: true,
          buyer: {
            name: input.buyer.name,
            email: input.buyer.email,
            phone: input.buyer.phone,
            marketingOptIn: true, // #4273: buying opts in
          },
          providerInput: { surface: "native" },
          discountCode: input.discountCode ?? null,
          lines: input.lines.map((line) => ({
            ticketTypeId: line.ticketTypeId,
            quantity: line.quantity,
            paymentPlanChoice: line.paymentPlanChoice as
              | "full"
              | "installments",
            ...(line.byDate !== undefined ? { byDate: line.byDate } : {}),
            ...(line.addOns !== undefined ? { addOns: line.addOns } : {}),
          })),
          eventDateId: input.eventDateId ?? null,
          eventDateIds: normalizedEventDateIds(input),
          bookedStartAt: input.bookedStartAt ?? null,
          intakeFormData: input.intakeFormData ?? [],
        });
      } catch {
        return {
          outcome: "failed",
          message: CHECKOUT_TICKETS_NOT_ISSUED_MESSAGE,
        };
      }
    }

    // 1. Create the checkout session on the server.
    emitPhase(onPhase, "creating");
    // issue #3281 (bundle 6d) — taken BEFORE the create: the server starts the
    // session's clock when it writes the row, so a hold timed from here can
    // only be shorter than the session.
    const requestedAt = Date.now();
    const requestedAtMono = monotonicNow();
    const { data, error } = await supabase.functions.invoke<CheckoutCreateResponse>(
      "ticket-checkout-create",
      {
        body: {
          eventId: input.eventId,
          surface: "native",
          returnContract: "host_v1",
          // #4928 — links this session to the buyer's unfinished checkout, only when the cart
          // started one (omitted otherwise, so the request is byte-identical).
          ...unfinishedKeyField(input.eventId),
          // #4238 P1-4: the "share usage data" switch rides the checkout so the
          // server's af_purchase post honours it (session ad_tracking_opt_out).
          ...checkoutAdTrackingFields(),
          ...(input.checkoutContractVersion === TICKET_CHECKOUT_CONTRACT_VERSION
            ? {
              checkoutContractVersion: TICKET_CHECKOUT_CONTRACT_VERSION,
              checkoutAttemptId,
              purchaseTermsAccepted: true,
              discountCode: input.discountCode ?? null,
              quoteDigest: input.quoteDigest,
              quoteListDigest: input.quoteListDigest,
            }
            : {}),
          buyer: {
            name: input.buyer.name,
            email: input.buyer.email,
            phone: input.buyer.phone,
            marketingOptIn: true, // #4273: buying opts in
            // Forwarded only if a caller still supplies one (edge fn ignores it
            // — tax is venue-sourced, SPEC §B.1).
            ...(input.buyer.address ? { address: input.buyer.address } : {}),
          },
          lines:
            input.checkoutContractVersion === TICKET_CHECKOUT_CONTRACT_VERSION
              ? input.lines.map((line) => ({
                ticketTypeId: line.ticketTypeId,
                quantity: line.quantity,
                paymentPlanChoice: line.paymentPlanChoice,
                ...(line.byDate !== undefined ? { byDate: line.byDate } : {}),
                ...(line.addOns !== undefined ? { addOns: line.addOns } : {}),
              }))
              : input.lines,
          // ORCH-1016: trip intake answers → orders.intake_form_data.
          ...(input.intakeFormData && input.intakeFormData.length > 0
            ? {
              intake_form_data: input.intakeFormData,
              intake_upload_session_id: input.intakeUploadSessionId,
            }
            : {}),
          ...(input.taxCalculationId ? { taxCalculationId: input.taxCalculationId } : {}),
          // #4541 R2.10 — the questions marker and answers (omitted by trips
          // and by a cart whose questions read failed).
          ...(input.brandFormStep === 1 ? { brandFormStep: 1 } : {}),
          ...(input.brandFormStep === 1 && input.brandForm !== undefined
            ? { brandForm: input.brandForm }
            : {}),
          // ORCH-1072: forward the chosen occurrence only when present — the
          // edge fn validates it (future + belongs to event + not sold out) and
          // persists it; absent → unchanged single-date path.
          ...(input.eventDateId ? { eventDateId: input.eventDateId } : {}),
          // ⚠️ DELETE THIS AND every Explorer pass mints undated, admitting on
          // any day and inflating every day's roster (#2230 F-3/F-4). Omitted
          // entirely for the existing single-date / experience request shape.
          ...(normalizedEventDateIds(input).length > 0
            ? { eventDateIds: normalizedEventDateIds(input) }
            : {}),
          ...(input.bookedStartAt !== undefined &&
              input.bookedStartAt !== null &&
              input.bookedStartAt.length > 0
            ? { bookedStartAt: input.bookedStartAt }
            : {}),
          ...(input.bookedEndAt !== undefined &&
              input.bookedEndAt !== null &&
              input.bookedEndAt.length > 0
            ? { bookedEndAt: input.bookedEndAt }
            : {}),
          ...(typeof input.partySize === "number" &&
          Number.isFinite(input.partySize) &&
          input.partySize >= 1
            ? { partySize: Math.floor(input.partySize) }
            : {}),
          // ORCH-1130 / DISC-1130-A — forward the explicit pay-full vs
          // pay-over-time choice for plan trips. Omitted when absent (no-plan
          // trips) → byte-identical request, edge-fn default 'auto' path
          // untouched for the 99% non-plan case.
          ...(input.checkoutContractVersion !== TICKET_CHECKOUT_CONTRACT_VERSION &&
              input.paymentPlanChoice
            ? { payment_plan_choice: input.paymentPlanChoice }
            : {}),
          ...(input.idempotencyKey !== undefined
            ? { idempotencyKey: input.idempotencyKey }
            : {}),
        },
      },
    );

    // #4928 — the session now carries this attempt's unfinished record; a later cart is a new
    // attempt (the server folds it into the same person's live record by account).
    if (!error) clearUnfinishedKey(input.eventId);

    // Signed out while the create was in flight: whatever it answered belongs
    // to the account that left. Never present, hold, persist or open it.
    if (handoffGeneration() !== generation) return { outcome: "canceled" };

    if (error) {
      // issue #2229 — read the HTTP status off error.context BEFORE
      // extractFunctionError: that helper CONSUMES the Response body and a body
      // can only be read once. Status is a property, not the stream.
      const status =
        (error as { context?: { status?: number } })?.context?.status ?? null;
      const { token: rawToken, detail: refusalDetail, body: refusalBody } =
        await extractFunctionErrorFields(error, "");
      const token = rawToken.length > 0 ? rawToken : null;
      if (status === 409 && token === "checkout_review_required") {
        const reviewDetails = new Set<CheckoutReviewDetail>([
          "discount_changed",
          "price_changed",
          "lines",
          "fingerprint",
          "discount_code_invalid",
        ]);
        const detail = reviewDetails.has(refusalDetail as CheckoutReviewDetail)
          ? (refusalDetail as CheckoutReviewDetail)
          : "price_changed";
        const quote = (refusalBody?.quote ?? null) as TicketQuote | null;
        const review: TicketCheckoutReview = {
          kind: "review_required",
          detail,
          quote,
          previousTotalCents:
            typeof input.acceptedTotalCents === "number"
              ? input.acceptedTotalCents
              : null,
        };
        return { outcome: "review", review };
      }
      // issue #3645 — the charge after discounts is below the payment
      // provider's minimum: refused (422) before any provider was called. Say
      // the server's own floor when the body carries it; otherwise the fixed
      // sentence the mapper owns.
      if (token === CHECKOUT_BELOW_PROVIDER_MINIMUM) {
        return {
          outcome: "failed",
          message: nativeCheckoutProviderMinimumMessage(refusalBody, {
            withCode:
              typeof input.discountCode === "string" &&
              input.discountCode.trim().length > 0,
          }),
          token,
        };
      }
      // #4541 R2.10 — a refusal by the host's questions is explained in the
      // cart's questions block, beside the answers (nothing was charged).
      const formRefused = reportCheckoutFormRefusal(
        input.eventId,
        token,
        refusalDetail,
        refusalBody,
      );
      if (formRefused && refusalDetail === "brand_form_step_invalid") {
        console.warn("[nativeCheckout] brand form marker refused");
        return { outcome: "failed", message: CHECKOUT_UPDATE_APP_MESSAGE, token };
      }
      const raiseCopy = nativeCheckoutBookedStartRaiseMessage(
        refusalDetail,
        token,
      );
      // #2227 QA F-1 — NO held page is offered back here. The refusal path has
      // no access to the cart fingerprint that the replay path above matches
      // on, so anything handed back from here could be the page for a DIFFERENT
      // cart (page A for 1x GA, offered to a cart now holding 3x VIP) — the
      // exact hazard the fingerprint exists to prevent. The replay above is the
      // ONLY way a held page is ever re-opened, and it is fingerprint-gated.
      // If a resume affordance is ever wanted on this path it gets built
      // against the fingerprint from the start, with its own spec.
      return {
        outcome: "failed",
        // issue #3281 — an extra that sold out after the quote is refused
        // before any payment exists; say so instead of the generic 409 copy.
        message:
          raiseCopy ??
          nativeCheckoutExtrasRaiseMessage(token, refusalDetail) ??
          nativeCheckoutErrorMessage(token, status),
        token,
      };
    }

    if (!data) {
      return {
        outcome: "failed",
        message: "Empty checkout response from server.",
      };
    }

    // 2a. Free ticket — already finalized on server.
    if (data.kind === "free_completed") {
      clearHeldHandoff(input.eventId, generation);
      return {
        outcome: "succeeded",
        orderId: data.orderId,
        ...(typeof data.attachedToAccount === "boolean"
          ? { attachedToAccount: data.attachedToAccount }
          : {}),
        ...(input.checkoutContractVersion === TICKET_CHECKOUT_CONTRACT_VERSION
          ? { provider: "free" as const }
          : {}),
      };
    }

    // 2b. Native payment required — present Stripe PaymentSheet.
    if (data.kind === "requires_payment") {
      if (
        input.checkoutContractVersion === TICKET_CHECKOUT_CONTRACT_VERSION &&
        (!input.accountId || !isNativeCheckoutRecoveryAvailable())
      ) {
        return {
          outcome: "failed",
          message: "Update Mingla before paying so your booking can be recovered safely.",
        };
      }
      const recoveryPointer =
        input.checkoutContractVersion === TICKET_CHECKOUT_CONTRACT_VERSION
          ? createNativeCheckoutRecoveryPointer({
            checkoutSessionId: data.checkoutSessionId,
            buyerStatusToken: data.buyerStatusToken,
            accountId: input.accountId as string,
            eventId: input.eventId,
          })
          : null;
      if (
        recoveryPointer !== null &&
        !await persistNativeCheckoutRecovery(recoveryPointer)
      ) {
        return {
          outcome: "failed",
          message: "Payment could not start safely. Try again after reopening Mingla.",
        };
      }
      // issue #3281 (bundle 6d) — a sign-out during the write: remove THIS
      // pointer and present nothing for the account that left.
      if (handoffGeneration() !== generation) {
        if (recoveryPointer !== null) {
          await clearNativeCheckoutRecoveryFor(data.checkoutSessionId);
        }
        return { outcome: "canceled" };
      }
      // ORCH-0844 — Connect direct-charge: re-initialise the native Stripe
      // SDK for THIS PaymentIntent's connected account. Without this, the
      // SDK's mid-PaymentSheet confirm call hits Stripe under the platform
      // context and the client_secret (bound to the connected account via
      // ORCH-0843 { stripeAccount } request option) is rejected with a 404.
      // On iOS 26 the 404 manifests as the native RCTPromiseResolveBlock
      // firing twice, which RN's TurboModule bridge logs as "tried to
      // resolve a promise more than once".
      //
      // We re-pass merchantIdentifier + urlScheme because initStripe
      // REPLACES the prior SDK config (it does NOT merge). Values mirror
      // the StripeProvider mount at app-mobile/app/_layout.tsx:72-75; if
      // either changes, both call sites must change together. We skip
      // the re-init if either field is missing (defensive — the edge
      // function should always send them on requires_payment, but a
      // future non-Connect platform-direct PI shape falls through cleanly).
      if (data.publishableKey && data.stripeAccountId) {
        try {
          await initStripe({
            publishableKey: data.publishableKey,
            stripeAccountId: data.stripeAccountId,
            merchantIdentifier: "merchant.com.mingla.app.v2",
            urlScheme: "com.mingla.app.v2",
          });
        } catch (error) {
          if (recoveryPointer === null) throw error;
          await clearNativeCheckoutRecoveryFor(data.checkoutSessionId);
          return {
            outcome: "failed",
            message: "Payment could not start safely. Review your booking and try again.",
          };
        }
      } else {
        console.warn(
          "[nativeCheckoutFlow] requires_payment missing publishableKey or stripeAccountId — skipping per-PI initStripe; PaymentSheet confirm may fail with 404 if PI is on a connected account",
          {
            hasPublishableKey: Boolean(data.publishableKey),
            hasStripeAccountId: Boolean(data.stripeAccountId),
          },
        );
      }

      let initResult: Awaited<ReturnType<typeof initPaymentSheet>>;
      try {
        initResult = await initPaymentSheet({
        merchantDisplayName: MERCHANT_DISPLAY_NAME,
        paymentIntentClientSecret: data.clientSecret,
        // ORCH-0829-B: returnURL is required by Stripe for any payment
        // method that redirects (Apple Pay, iDEAL, Klarna, etc.). Without
        // it, Stripe SDK logs a warning and those methods are silently
        // hidden from the PaymentSheet. Scheme matches `app.json:scheme`
        // and the iOS bundle id (`com.mingla.app.v2`). Path segment
        // `stripe-redirect` is arbitrary; Stripe just needs SOME URL to
        // navigate back to.
        returnURL: "com.mingla.app.v2://stripe-redirect",
        // ORCH-0844 A-3 — Connect direct-charge Customer + ephemeralKey.
        // Both are paired-or-absent per the edge function contract; when
        // either is null the sheet opens in guest mode (no saved-PM UI),
        // which is the intentional non-fatal fallback for transient
        // Stripe customers-API failures.
        ...(data.customerId && data.customerEphemeralKeySecret
          ? {
              customerId: data.customerId,
              customerEphemeralKeySecret: data.customerEphemeralKeySecret,
            }
          : {}),
        // ORCH-0849 HOTFIX (2026-05-15): explicit applePay + googlePay
        // config blocks are REQUIRED for the wallet buttons to render in
        // PaymentSheet. Setting the merchant identifier on initStripe
        // (StripeNativeProvider) only registers the binding; the actual
        // per-sheet exposure of Apple Pay / Google Pay happens HERE. Per
        // Stripe React Native docs:
        //   https://docs.stripe.com/payments/accept-a-payment?platform=react-native
        // "To accept Apple Pay or Google Pay, you must enable them in
        // your PaymentSheet configuration."
        // merchantCountryCode is the country where the platform is based
        // (Mingla is a US-incorporated LLC; connected accounts use
        // direct charges with Stripe-Account header, so the platform
        // country is what Stripe checks for the wallet eligibility).
        // ORCH-1244 (Apple Guideline 4.9): pass an explicit cartItems whose
        // label is the PRODUCT (event/trip/experience title) so the Apple Pay
        // summary line shows the product, not the bare company name "Mingla".
        // Without this, Stripe defaults the total line's label to
        // merchantDisplayName ("Mingla") — the violation Apple flagged. Empty
        // title → "Ticket" fallback, never the merchant name.
        applePay: {
          merchantCountryCode: "US",
          cartItems: buildApplePayCartItems(
            input.displayTitle,
            data.totalCents,
            "Ticket",
          ),
        },
        googlePay: {
          merchantCountryCode: "US",
          testEnv: isStripeGooglePayTestEnv(data.publishableKey),
          currencyCode: data.currency.trim().toLowerCase(),
        },
        });
      } catch (error) {
        if (recoveryPointer === null) throw error;
        await clearNativeCheckoutRecoveryFor(data.checkoutSessionId);
        return {
          outcome: "failed",
          message: "Couldn't open payment sheet.",
        };
      }
      if (initResult.error) {
        if (recoveryPointer !== null) await clearNativeCheckoutRecoveryFor(data.checkoutSessionId);
        return {
          outcome: "failed",
          message:
            initResult.error.localizedMessage ??
            initResult.error.message ??
            "Couldn't open payment sheet.",
        };
      }

      // #1930: this is a final Mingla status check, not authorization of the
      // Stripe SDK's later confirm. A closure can still race after this point;
      // server finalize/reversal remains authoritative.
      if (
        !await preflightPaymentSheet(
          data.checkoutSessionId,
          data.buyerStatusToken,
          recoveryPointer !== null,
        )
      ) {
        if (recoveryPointer !== null) await clearNativeCheckoutRecoveryFor(data.checkoutSessionId);
        return {
          outcome: "failed",
          message: "This sale is no longer available.",
        };
      }
      // issue #3281 (bundle 6d) — the SDK set-up and preflight are awaits a
      // sign-out can land in; never present the old account's payment sheet.
      if (handoffGeneration() !== generation) {
        if (recoveryPointer !== null) {
          await clearNativeCheckoutRecoveryFor(data.checkoutSessionId);
        }
        return { outcome: "canceled" };
      }
      emitPhase(onPhase, "presenting_sheet");
      let presentResult: Awaited<ReturnType<typeof presentPaymentSheet>>;
      try {
        presentResult = await presentPaymentSheet();
      } catch (error) {
        if (
          input.checkoutContractVersion === TICKET_CHECKOUT_CONTRACT_VERSION &&
          recoveryPointer !== null
        ) {
          emitPhase(onPhase, "confirming_payment");
          return await reconcileNativeCheckout(
            recoveryPointer,
            "payment_completed",
          );
        }
        throw error;
      }
      if (
        input.checkoutContractVersion === TICKET_CHECKOUT_CONTRACT_VERSION &&
        recoveryPointer !== null
      ) {
        emitPhase(onPhase, "confirming_payment");
        const reconciled = await reconcileNativeCheckout(
          recoveryPointer,
          presentResult.error?.code === "Canceled"
            ? "payment_canceled"
            : "payment_completed",
        );
        if (reconciled.outcome === "succeeded") {
          clearHeldHandoff(input.eventId, generation);
        }
        return reconciled;
      }

      // Legacy v1 behavior remains unchanged until its callers migrate.
      if (presentResult.error) {
        if (presentResult.error.code === "Canceled") return { outcome: "canceled" };
        return {
          outcome: "failed",
          message:
            presentResult.error.localizedMessage ??
            presentResult.error.message ??
            "Payment failed.",
        };
      }
      clearHeldHandoff(input.eventId, generation);
      return { outcome: "succeeded", orderId: data.checkoutSessionId };
    }

    // 2c. META-ORCH-1076 — Paystack (NGN). Open Paystack's hosted checkout in
    // an in-app browser, then poll the server for the finalized order.
    if (data.kind === "requires_paystack_redirect") {
      const isV2 =
        input.checkoutContractVersion === TICKET_CHECKOUT_CONTRACT_VERSION;
      if (isV2) {
        if (!input.accountId || !isNativeCheckoutRecoveryAvailable()) {
          return {
            outcome: "failed",
            message:
              "Update Mingla before paying so your booking can be recovered safely.",
          };
        }
        const pointer = createNativeCheckoutRecoveryPointer({
          checkoutSessionId: data.checkoutSessionId,
          buyerStatusToken: data.buyerStatusToken,
          accountId: input.accountId,
          eventId: input.eventId,
          provider: "paystack",
        });
        if (!(await persistNativeCheckoutRecovery(pointer))) {
          return {
            outcome: "failed",
            message:
              "Payment could not start safely. Try again after reopening Mingla.",
          };
        }
        // A sign-out that landed during the write: remove THIS pointer.
        if (handoffGeneration() !== generation) {
          await clearNativeCheckoutRecoveryFor(data.checkoutSessionId);
          return { outcome: "canceled" };
        }
      }
      // Hold the page BEFORE opening it: if the browser cannot present, or the
      // buyer closes it and taps again, the next tap re-opens THIS page instead
      // of creating a second checkout the server would refuse.
      //
      // `data.returnUrl` is deliberately NOT passed to the browser — see the
      // protective comment on followPaystackHandoff. The server still needs it
      // for Paystack's own callback_url and for the buyer-web rail; it is only
      // the NATIVE redirect-interception argument that was fatal.
      const handoff: HeldPaystackHandoff = {
        fingerprint,
        authorizationUrl: data.authorizationUrl,
        checkoutSessionId: data.checkoutSessionId,
        buyerStatusToken: data.buyerStatusToken,
        cachedAt: requestedAt,
        cachedAtMono: requestedAtMono,
        // issue #3281 (bundle 6d) — the server's own seconds left (6c),
        // bounded by 14 minutes; missing on older servers.
        lifetimeMs: handoffLifetimeMs(data.expiresInSeconds),
      };
      holdHandoff(input.eventId, handoff);
      return await followPaystackHandoff(
        input.eventId,
        handoff,
        generation,
        onPhase,
        isV2,
      );
    }

    // 2d. Web redirect from a native client is a server/client mismatch.
    return {
      outcome: "failed",
      message: "Unexpected web checkout response on native client.",
    };
  }
};
