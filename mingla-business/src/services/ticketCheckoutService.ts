import { supabase } from "./supabase";
// issue #2337 — the free rail's guest copy, its bounded-token mapper and the
// transport-refusal readers live in a dependency-free module so a Deno test can
// drive the REAL edge handler and the REAL mapper in one process. Re-exported
// below so every existing import site is untouched.
import {
  checkoutRefusalRaiseMessage,
  codeOf,
  httpStatusOf,
  readEdgeRefusal,
  type CheckoutRefusal,
} from "./checkoutErrorCopy";
import type {
  BuyerDetails,
  CartLine,
  OrderResult,
} from "../components/checkout/CartContext";
// ISSUE-865 WP-C — thread the first-party ad click_id (captured on the public
// page) into checkout-create so the post-finalize conversion send can link the
// order to its campaign. Web-only source (native returns null → field omitted).
import {
  fireAdInitiateCheckout,
  getStoredAdMatchData,
  getStoredClickAttribution,
  identifyAdBuyer,
} from "../analytics/webAnalytics";
import {
  isCheckoutAttemptId,
  normalizeCheckoutV2Lines,
  TICKET_CHECKOUT_CONTRACT_VERSION,
} from "@mingla/offering-rendering/ticketCheckoutContract";
import type { TicketQuote } from "@mingla/offering-rendering/discountQuote";
import { getStoredReferralVisitorKey } from "./referralAttribution";
import { earlyCheckoutStartFired } from "./unfinishedCheckoutTabState";

type TicketCheckoutCreateLine = Omit<CartLine, "paymentPlanChoice"> & {
  paymentPlanChoice?: CartLine["paymentPlanChoice"];
};

export interface TicketCheckoutCreateInput {
  eventId: string;
  /** #3697 browser-only conversion matching; never forwarded as authority. */
  brandId?: string;
  buyer: BuyerDetails;
  lines: TicketCheckoutCreateLine[];
  /** issue #3827 — bearer proof for hidden private-ticket tiers. */
  ticketLinkToken?: string;
  /**
   * #4928 — the cart attempt's unfinished-checkout key. The server links the new session to the
   * buyer's unfinished record (payment step). Omitted when absent so every other request stays
   * byte-identical.
   */
  unfinishedKey?: string;
  /**
   * issue #2150 — the buyer status token from THIS guest's earlier submit for
   * this event, when the browser still holds one.
   *
   * Sent only so an anonymous guest resubmitting an identical FREE reservation
   * can PROVE the completed reservation is theirs and be handed their existing
   * order and passes back. Without it the server still refuses to mint a
   * duplicate, but declines to disclose the order — email + phone + cart are
   * knowledge, not possession, and must never be enough to obtain someone's QR
   * code. Omitted when absent so every other request stays byte-identical.
   */
  buyerStatusToken?: string;
  /**
   * ORCH-0790 / ORCH-0839-B: discriminator for the checkout surface.
   *  - "native" — DEPRECATED in mingla-business as of ORCH-0839-B (2026-05-14).
   *    Older app builds may still send this; the edge function preserves the
   *    PaymentIntent path for backward compat but mingla-business no longer
   *    requests it.
   *  - "web" — web buyer; redirects via window.location.assign to a Stripe-
   *    hosted Checkout Session and returns to https://.../confirm?cs=...
   *  - "mobile-web" — NEW. mingla-business mobile (iOS + Android) buyer; opens
   *    the Stripe-hosted Checkout Session via
   *    expo-web-browser.openAuthSessionAsync and intercepts the
   *    mingla-business:// return-URL custom scheme.
   */
  surface?: "native" | "web" | "mobile-web";
  /**
   * ORCH-0915 — trip checkout buyer choice for tiers that have a payment
   * plan configured. Omitted by legacy callers/event checkout so the edge/RPC
   * keep their backward-compatible "auto" behavior.
   */
  paymentPlanChoice?: "full" | "installments";
  /**
   * ORCH-0880 [Tr5 Traveler Intake Forms] — per-tier intake answers when the
   * trip has intake schemas. One entry per tier in the cart that has a schema
   * with ≥1 required question; the edge function gates HTTP 400
   * `intake_form_required` (with `missing_question_ids`) and HTTP 409
   * `intake_schema_stale` (with `current_schema_version_id`).
   *
   * Shape mirrors `intakeSchemaService.IntakeFormData`:
   *   { ticket_type_id, schema_version_id, answers: {[questionId]: value} }
   *
   * Typed as `unknown[]` here to avoid a service↔service circular import;
   * callers pass typed `IntakeFormData[]`. Omitting is safe for events +
   * trips without schemas.
   */
  intakeFormData?: unknown[];
  /** #3859 private upload draft; required whenever intakeFormData is present. */
  intakeUploadSessionId?: string;
  /**
   * ORCH-1138 Leg 3 — the chosen experience occurrence's event_dates.id, when
   * the buyer picked a slot from the adaptive Reserve picker
   * (recurring/multi-date/open-daily). The edge fn (ticket-checkout-create)
   * already validates + binds it (investigation Q5). OMITTED on the
   * single/no-date path so the request stays byte-identical to today.
   */
  eventDateId?: string;
  /**
   * issue #2160 [multi-day multi-select] — the days the guest chose on a
   * multi-date EVENT, as a SIBLING of `lines` rather than a per-line field.
   *
   * `lines` keeps its exact wire shape, which is what keeps
   * `order_line_items.total_cents = quantity x unit_price_cents` true in BOTH
   * pricing modes; the server applies the one per-mode multiplier. OMITTED when
   * empty so the request is byte-identical to today for every single-date
   * event, trip, RSVP and experience.
   */
  eventDateIds?: readonly string[];
  /**
   * issue #3281 Round 1 — open-daily booked start (ISO). OMITTED when absent so
   * the request stays byte-identical for slots / no-time paths.
   */
  bookedStartAt?: string;
  /** issue #3281 R2 — block hire end (ISO). Omitted when absent. */
  bookedEndAt?: string;
  /** issue #3281 R2 — guest party size for group / open-daily. Omitted when absent. */
  partySize?: number;
  /** #3859 — opt-in only; omitted callers remain on the legacy v1 rail. */
  checkoutContractVersion?: typeof TICKET_CHECKOUT_CONTRACT_VERSION;
  /** One UUID retained by the cart across one logical create/retry. */
  checkoutAttemptId?: string;
  /**
   * issue #4522 E-3 — the checkout this cart was already handed, when the cart
   * changed since (Back from the provider page, then a different choice). The
   * server closes it before it opens the replacement, or answers
   * `checkout_already_paid` when it was paid. Omitted otherwise.
   */
  supersedesCheckout?: { checkoutSessionId: string; buyerStatusToken: string };
  /**
   * #2879 / #2947 slice 3 — waiting-room opt-in. WEB ONLY.
   * Absent ⇒ today's behaviour exactly (never receive kind queued / waitlist_offered).
   */
  queueContract?: "queue_v1";
  /** 256-bit hex; required when queueContract is sent. */
  queueDeviceToken?: string;
  /** #3872 — normalized buyer-entered code; omitted means automatic pricing only. */
  discountCode?: string | null;
  /** #3872 — quote accepted by the buyer immediately before create. */
  quoteDigest?: string;
  /** #3872 — list-only digest used to classify a create-time 409. */
  quoteListDigest?: string;
}

export interface TicketCheckoutRequiresPayment {
  kind: "requires_payment";
  checkoutSessionId: string;
  buyerStatusToken: string;
  totalCents: number;
  currency: string;
  clientSecret: string;
  paymentIntentId: string;
  publishableKey: string | null;
}

// ORCH-0790: web buyers redirect to a Stripe-hosted Checkout Session page.
// The host app is expected to assign window.location to hostedCheckoutUrl
// and to persist {checkoutSessionId, buyerStatusToken} to sessionStorage
// before redirect so the confirm screen can resume polling after Stripe's
// success_url returns the buyer to /checkout/{eventId}/confirm.
export interface TicketCheckoutRequiresWebRedirect {
  kind: "requires_web_redirect";
  checkoutSessionId: string;
  buyerStatusToken: string;
  hostedCheckoutUrl: string;
  totalCents: number;
  currency: string;
}

export interface TicketCheckoutFreeCompleted {
  kind: "free_completed";
  orderId: string;
  checkoutSessionId: string;
  buyerStatusToken?: string;
  eventId: string;
  paymentStatus: "paid";
  totalCents: number;
  currency: string;
  /** ORCH-0804 — Stripe Tax amount in cents. 0 on free / door sales and on
   * orders where the brand isn't registered for tax in the buyer's
   * jurisdiction. Source: orders.tax_amount_cents persisted by
   * stripeWebhookRouter.handleCheckoutSessionCompleted from
   * session.total_details.amount_tax. */
  taxAmountCents?: number;
  /**
   * issue #3281 — guest-chosen experience start from `orders.booked_start_at`.
   * Confirm/status return this so a provider-return reload can label the
   * booking after the resume payload is cleared.
   */
  bookedStartAt?: string | null;
  /** #4063 — status-token-gated confirmation payload; no client-side receipt math. */
  buyerContact?: OrderResult["buyerContact"];
  receipt?: OrderResult["receipt"];
  claim?: OrderResult["claim"];
  /** issue #3281 3d/3e — see OrderResult.experienceStops. */
  experienceStops?: OrderResult["experienceStops"];
  experienceStopsUnavailable?: OrderResult["experienceStopsUnavailable"];
  attachedToAccount?: OrderResult["attachedToAccount"];
  boughtForSomeoneElse?: OrderResult["boughtForSomeoneElse"];
  tickets: OrderResult["tickets"];
  notificationStatus: OrderResult["notificationStatus"];
}

/**
 * issue #2188 [paid-checkout-redirect] — the Paystack arm of
 * `ticket-checkout-create` (supabase/functions/ticket-checkout-create/index.ts
 * :1225-1236). It has existed since META-ORCH-1076 and every OTHER buyer
 * surface consumes it (PublicEventPage chip-in, stay, venue reservation, the
 * order pad, both native checkout flows) — but it was never added to THIS
 * union, so the event-checkout payment screen could not see it and treated a
 * perfectly good Paystack hand-off as a failure.
 *
 * The redirect field is `authorizationUrl`, NOT Stripe's `hostedCheckoutUrl`.
 * Nothing outside `ticketCheckoutProviderHandoff` below may branch on which
 * one is present (Constitution #2 — one owner per truth).
 */
export interface TicketCheckoutRequiresPaystackRedirect {
  kind: "requires_paystack_redirect";
  checkoutSessionId: string;
  buyerStatusToken: string;
  /** Paystack's hosted payment page. The guest MUST be sent here. */
  authorizationUrl: string;
  /** Where Paystack returns the guest (…/confirm?cs=paystack&csi=…&bst=…). */
  returnUrl: string;
  reference: string;
  totalCents: number;
  currency: string;
}

/**
 * issue #2150 — the reservation already exists and this caller did not prove it
 * is theirs. Deliberately carries NO `orderId`, NO `checkoutSessionId`, NO
 * tickets and NO QR payload: the idempotency key is derived from the event, the
 * buyer's email and phone and the cart, all of which someone who merely KNOWS
 * the guest can type in, so disclosure requires possession of the buyer status
 * token. Nothing was minted — the server declined to tombstone regardless.
 */
export interface TicketCheckoutFreeAlreadyReserved {
  kind: "free_already_reserved";
  eventId: string;
}

/**
 * #2879 / #2947 slice 3 — hold taken, clock not started. HTTP 200.
 * Only returned when the request sent queueContract:"queue_v1".
 */
export interface TicketCheckoutQueued {
  kind: "queued";
  checkoutSessionId: string;
  queueEntryId: string;
  position: number;
  aheadOfYou: number;
  remainingAtJoin: number;
  gettingOne: boolean;
  holdSecondsRemaining: null;
  estimatedWaitSeconds: number;
  buyerStatusToken: string;
}

/**
 * #2879 / #2947 slice 3 — genuinely sold out → waitlist offer. HTTP 200.
 * No session / hold. Only when queueContract:"queue_v1" was sent.
 */
export interface TicketCheckoutWaitlistOffered {
  kind: "waitlist_offered";
  ticketTypeId: string;
  waitlistEntryId: string;
  positionInWaitlist: number;
}

export type TicketCheckoutCreateResult =
  | TicketCheckoutRequiresPayment
  | TicketCheckoutFreeAlreadyReserved
  | TicketCheckoutRequiresWebRedirect
  | TicketCheckoutRequiresPaystackRedirect
  | TicketCheckoutFreeCompleted
  | TicketCheckoutQueued
  | TicketCheckoutWaitlistOffered;

export interface TicketCheckoutStatusResult {
  checkoutSessionId: string;
  status: string;
  order: Omit<TicketCheckoutFreeCompleted, "kind"> | null;
  /** issue #2198 — bounded reason on a terminal Paystack verify result. */
  error?: string | null;
  /** #2947 slice 3 — additive; only when queueDeviceToken was presented. */
  queuePosition?: number | null;
  aheadOfYou?: number | null;
  gettingOne?: boolean | null;
  holdSecondsRemaining?: number | null;
  queueAdmitted?: boolean;
  queueReleased?: boolean;
  releaseReason?: string | null;
}

/**
 * ORCH-0852 — bulletproof confirmation. Shape mirrors TicketCheckoutStatusResult
 * but `status` is a narrower union surfaced from ticket-checkout-confirm.
 * Reuses the same `order` shape so existing render paths interoperate.
 */
export interface TicketCheckoutConfirmResult {
  checkoutSessionId: string;
  status: "paid" | "pending" | "failed" | "expired";
  order: Omit<TicketCheckoutFreeCompleted, "kind"> | null;
  /**
   * issue #2198 — the bounded reason a `failed` confirm carries, derived
   * server-side from Paystack's verify response. Fed straight to
   * `paidCheckoutErrorMessage`, so the buyer is told what happened instead of
   * watching "Confirming your tickets…" forever.
   */
  error?: string | null;
}

export const FINALIZATION_BACKOFF_MS = [
  1000, 1500, 2000, 3000, 4000, 5000,
] as const;

const centsFromMajor = (value: number): number => Math.round(value * 100);

/**
 * issue #2101 [named-buyer checkout] — the stable access-denial tokens the
 * server returns before any session, capacity, provider or free-ticket work.
 * Mapping only: this file adds NO policy logic and NO second decision path.
 *
 * `sign_in_required` (HTTP 401) means the sale is restricted and the caller is
 * anonymous. `checkout_restricted` (HTTP 403) is the single indistinguishable
 * answer for every other access denial, so it never reveals list membership.
 */
export const TICKET_CHECKOUT_ACCESS_ERRORS = [
  "sign_in_required",
  "checkout_restricted",
] as const;

export type TicketCheckoutAccessError =
  (typeof TICKET_CHECKOUT_ACCESS_ERRORS)[number];

/** Supabase function errors are plain objects; the token rides `message`. */
export const ticketCheckoutAccessError = (
  error: unknown,
): TicketCheckoutAccessError | null => {
  const message =
    typeof error === "string"
      ? error
      : typeof (error as { message?: unknown })?.message === "string"
        ? (error as { message: string }).message
        : "";
  for (const token of TICKET_CHECKOUT_ACCESS_ERRORS) {
    if (message.includes(token)) return token;
  }
  return null;
};

/**
 * issue #2136 [free-ticket checkout] / issue #2337 — the guest-facing copy for a
 * free reservation that did not complete, and the mapper that chooses it.
 *
 * MOVED, NOT CHANGED IN OWNERSHIP. The definitions now live in
 * `./checkoutErrorCopy.ts`, which imports nothing, so the Deno suite for
 * `ticket-checkout-create` can exercise the real mapper against the real edge
 * handler's real 409 responses instead of a transcription of them. Re-exported
 * here so `buyer.tsx`, the #2136 suite and the #2150 suite keep importing from
 * exactly where they always did.
 *
 * #2337's rule: the mapper keys on the BOUNDED TOKEN, never on the status
 * alone. `httpStatusOf(error) === 409` used to be the first and only question
 * asked, and 409 is what the server answers for twelve distinct free-rail
 * conflicts — including `free_reservation_already_exists`, which means the guest
 * already HOLDS the ticket they were being told no longer existed.
 */
export {
  FREE_CHECKOUT_ALREADY_RESERVED_MESSAGE,
  FREE_CHECKOUT_CONFLICT_MESSAGE,
  FREE_CHECKOUT_FAILED_MESSAGE,
  FREE_CHECKOUT_INTAKE_STALE_MESSAGE,
  FREE_CHECKOUT_MESSAGES,
  FREE_CHECKOUT_SOLD_OUT_MESSAGE,
  FREE_CHECKOUT_UNAVAILABLE_MESSAGE,
  // issue #2511 — the honest "we do not know" terminal arm.
  FREE_CHECKOUT_UNKNOWN_MESSAGE,
  FREE_RESERVATION_ALREADY_EXISTS_TOKEN,
  freeCheckoutErrorMessage,
  isFreeReservationAlreadyExists,
  TICKET_CAPACITY_EXCEEDED_TOKEN,
} from "./checkoutErrorCopy";
export type { CheckoutRefusal } from "./checkoutErrorCopy";

/**
 * issue #2136 — the server's `free_completed` envelope is only trustworthy when
 * it carries at least one issued ticket. `biz_ticket_checkout_finalize` has an
 * idempotent-replay arm that answers `{outcome,orderId}` with no tickets, and
 * before #2136 the Edge also relabelled a NO-ORDER finalize as `free_completed`.
 * A confirmation screen for a ticket that does not exist is strictly worse than
 * a visible error, so the client refuses the envelope rather than rendering it.
 */
/**
 * issue #2150 — narrow the "you already hold this" answer. Kept separate from
 * `isCompletedFreeOrder` on purpose: this result must never reach the confirm
 * screen, because there is no order payload to render.
 */
export const isFreeAlreadyReserved = (
  result: TicketCheckoutCreateResult,
): result is TicketCheckoutFreeAlreadyReserved =>
  result.kind === "free_already_reserved";

export const isCompletedFreeOrder = (
  result: TicketCheckoutCreateResult,
): result is TicketCheckoutFreeCompleted =>
  result.kind === "free_completed" &&
  typeof result.orderId === "string" &&
  result.orderId.length > 0 &&
  Array.isArray(result.tickets) &&
  result.tickets.length > 0;

/**
 * issue #2188 [paid-checkout-redirect] — THE hand-off resolver.
 *
 * The server answers a paid create with a redirect the guest must follow. WHICH
 * FIELD carries that redirect depends on the brand's provider: Stripe brands
 * send `hostedCheckoutUrl`, Nigerian (Paystack) brands send `authorizationUrl`.
 * This function is the ONLY place in the client allowed to know that. Callers
 * ask "where do I send the guest?" and get one answer or null.
 *
 * WHY IT EXISTS. `app/checkout/[eventId]/payment.tsx` used to hard-require
 * Stripe's shape (`kind !== "requires_web_redirect"` → throw). On a Paystack
 * brand the server had already created the session, already initialised the
 * Paystack transaction and already handed back the authorization URL — and the
 * client threw all of it away and showed an error. The guest then tapped Pay
 * again, which is the 409 in the #2188 edge log: the server correctly refusing
 * a second checkout for a cart that already had one in flight.
 *
 * Returns null ONLY when there is genuinely nowhere to send the guest (a native
 * PaymentSheet envelope, a free order, or a redirect field that came back
 * empty). Null is a real failure and callers must surface it — never retry.
 */
export interface TicketCheckoutProviderHandoff {
  checkoutSessionId: string;
  buyerStatusToken: string;
  /** The provider-hosted payment page. Follow it; do not create again. */
  redirectUrl: string;
}

const usableHandoff = (
  checkoutSessionId: string,
  buyerStatusToken: string,
  redirectUrl: string | null | undefined,
): TicketCheckoutProviderHandoff | null =>
  typeof redirectUrl === "string" &&
  redirectUrl.length > 0 &&
  typeof checkoutSessionId === "string" &&
  checkoutSessionId.length > 0
    ? { checkoutSessionId, buyerStatusToken, redirectUrl }
    : null;

export const ticketCheckoutProviderHandoff = (
  result: TicketCheckoutCreateResult,
): TicketCheckoutProviderHandoff | null => {
  if (result.kind === "requires_web_redirect") {
    return usableHandoff(
      result.checkoutSessionId,
      result.buyerStatusToken,
      result.hostedCheckoutUrl,
    );
  }
  if (result.kind === "requires_paystack_redirect") {
    return usableHandoff(
      result.checkoutSessionId,
      result.buyerStatusToken,
      result.authorizationUrl,
    );
  }
  return null;
};

/**
 * issue #2188 — the shape `invokeOrThrow` throws.
 *
 * `supabase.functions.invoke` reports every handled server refusal as one
 * opaque `FunctionsHttpError` whose `.message` is the literal string
 * "Edge Function returned a non-2xx status code". The HTTP status lives on
 * `.context` (a `Response`) and the bounded token lives in that response's JSON
 * body — and the old `throw new Error(error.message)` discarded BOTH.
 *
 * That single line is why `ticketCheckoutAccessError` was exported but could
 * never fire (recorded during #2136), and why `freeCheckoutErrorMessage`'s
 * `httpStatusOf` always saw null: by the time either ran, the status and the
 * token were already gone. Copy alone could not have fixed that.
 */
export interface TicketCheckoutInvokeError extends Error {
  /** HTTP status of the refusal, when the transport exposed one. */
  status: number | null;
  /** The bounded `error` token from the response body, e.g. `checkout_in_progress`. */
  code: string | null;
  /**
   * issue #2337 — the response body's `detail`, when it carried one.
   *
   * ADDITIVE. It exists for exactly one reason: `ticket-checkout-create`
   * answers a create-session RPC raise as
   * `{error:"checkout_session_failed", detail: sessionError.message}`, and
   * `ticket_capacity_exceeded` — the ONE refusal on the free rail that really
   * does mean "there are no tickets left" — is only visible in that detail.
   * Discarding it is why the client could not tell a sold-out sale from a
   * plumbing failure, and therefore called everything sold out.
   *
   * NEVER RENDERED. It is a raw database message; it is matched against a known
   * constant and nothing else.
   */
  detail: string | null;
  /** #3872 — fresh quote on checkout_review_required; absent otherwise. */
  reviewQuote?: TicketQuote | null;
}

/**
 * issue #2511 item 7 — HOW LONG WE WAIT, AND HOW LONG BEFORE WE TRY AGAIN.
 *
 * There was no timeout at all. A request that never answered left the guest on
 * a spinner indefinitely, on exactly the connections where that is most likely:
 * Nigerian mobile data inside the Instagram in-app browser.
 */
const CHECKOUT_TIMEOUT_MS = 20_000;
const CHECKOUT_RETRY_DELAY_MS = 700;

/**
 * issue #2511 item 7 — IS THIS WORTH TRYING AGAIN?
 *
 * A handled server refusal always carries an HTTP status: `invokeOrThrow` reads
 * it off the `FunctionsHttpError`'s `Response`. A transport failure — DNS, a
 * dropped connection, CORS, our own timeout below — never does. So a NULL status
 * is the discriminator for "we never got an answer".
 *
 * 4xx is a DECISION and is never retried: sold out is still sold out, and
 * hammering it would only produce the same refusal twice. 5xx is retried because
 * it is usually transient and the retry is idempotent anyway.
 */
const isWorthRetrying = (error: unknown): boolean => {
  const status = httpStatusOf(error);
  if (status === null) return true;
  return status >= 500;
};

/**
 * issue #4522 X-3 — the server could not start the payment with the provider
 * (Stripe Checkout Session / PaymentIntent create, Paystack initialize). No
 * payment window was ever handed to the guest.
 */
const PROVIDER_START_FAILURE_CODES: ReadonlySet<string> = new Set([
  "checkout_session_create_failed",
  "payment_intent_create_failed",
  "paystack_initialize_failed",
]);

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * issue #2511 item 7 — a timeout that LOOKS like a transport failure.
 *
 * Deliberately carries no `status`, so it flows through `isWorthRetrying` above
 * and through the copy mappers exactly as a dropped connection does. A guest
 * whose request timed out is in precisely the same position as one whose reply
 * was lost: the reservation may or may not exist, and the honest sentence is the
 * same one.
 *
 * The underlying request is NOT aborted. It may still be completing on the
 * server, and that is fine — the retry below reuses the same idempotency key, so
 * a first attempt that lands is RETURNED by the second, never duplicated.
 */
const withTimeout = async <T>(work: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error("checkout_request_timed_out")),
      CHECKOUT_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

/**
 * issue #2511 item 7 — RETRY ONCE, SAFELY.
 *
 * WHY THIS CANNOT DUPLICATE A RESERVATION. The server derives the idempotency
 * key from the request body alone — `checkoutIdempotencyKey({eventId,
 * buyerEmail, buyerPhoneE164, lines, paymentPlanChoice, eventDateIds})`. Sending
 * the SAME body therefore produces the SAME key, and #2150's exemption returns
 * the already-completed free session rather than minting a second one. So the
 * retry is safe BY CONSTRUCTION, not by hoping the first attempt failed.
 *
 * That is the whole point: before this, a lost reply was a lost sale, and the
 * guest's only recourse was to change a field and submit again — which produced
 * a NEW key and a genuine duplicate. Three guests did exactly that on We Go
 * Again (#2462). Item 6 stopped us lying about it; this stops the loss.
 *
 * ONE retry, not a loop: if the second attempt also cannot reach the server the
 * problem is the connection, and a third request helps nobody while making a
 * thundering herd worse.
 */
const invokeWithRetry = async (
  functionName: string,
  body: Record<string, unknown>,
): Promise<{ data: unknown; error: unknown }> => {
  try {
    return await withTimeout(
      supabase.functions.invoke(functionName, { body }) as Promise<{
        data: unknown;
        error: unknown;
      }>,
    );
  } catch (transportError) {
    if (!isWorthRetrying(transportError)) throw transportError;
    await sleep(CHECKOUT_RETRY_DELAY_MS);
    return await withTimeout(
      supabase.functions.invoke(functionName, { body }) as Promise<{
        data: unknown;
        error: unknown;
      }>,
    );
  }
};

/**
 * issue #2511 item 7 — RETRY IS OPT-IN, PER CALL SITE, ON PURPOSE.
 *
 * The first cut of this change put the retry inside the shared helper, which
 * silently changed `ticket-checkout-confirm` too — the PAID finalize path, which
 * carries its own ORCH-0852 contracts about how a 502 must propagate. CI caught
 * it (`T-0852-ADV-2`, `T-0852-4`). That was an over-reach: the reasoning about
 * idempotency was done for CREATE and applied to everything.
 *
 * So retry is now requested explicitly, and only `ticket-checkout-create` asks
 * for it — the one call whose idempotency key is derived from the request body
 * and is therefore provably safe to repeat. Status, confirm and dispatch keep
 * byte-identical behaviour.
 */
interface InvokeOptions {
  /** Repeat ONCE on a transport failure or 5xx. Safe only where the server
   *  derives an idempotency key from the body. */
  readonly retryOnTransportFailure?: boolean;
  /**
   * issue #4934 — QUOTE ONLY. A client deadline for one side-effect-free price
   * check. Create, status, confirm and dispatch never pass it, so their
   * behaviour is byte-identical.
   */
  readonly timeoutMs?: number;
}

/** issue #4934 — the token a quote that ran past its deadline throws. */
export const QUOTE_TIMED_OUT = "checkout_quote_timed_out";

/**
 * issue #4934 — one request with a hard client deadline. Before this a quote
 * that never answered left the buyer on "Updating…" for good: function POSTs
 * get no time limit from `resilientFetch` (they are not replay-safe), and the
 * quote passed none. The deadline rejects first, then aborts the request so
 * the socket is released. The error carries no `status`, so it reads as a
 * transport failure everywhere else.
 */
const invokeWithDeadline = async (
  functionName: string,
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ data: unknown; error: unknown }> => {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const timedOut = new Error(QUOTE_TIMED_OUT) as Error & { code: string };
      timedOut.name = "TimeoutError";
      timedOut.code = QUOTE_TIMED_OUT;
      reject(timedOut);
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      supabase.functions.invoke(functionName, {
        body,
        signal: controller.signal,
      }) as Promise<{ data: unknown; error: unknown }>,
      deadline,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

const invokeOrThrow = async <T>(
  functionName: string,
  body: Record<string, unknown>,
  options: InvokeOptions = {},
): Promise<T> => {
  const retrying = options.retryOnTransportFailure === true;
  let data: unknown;
  let error: unknown;
  try {
    ({ data, error } = retrying
      ? await invokeWithRetry(functionName, body)
      : options.timeoutMs !== undefined
        ? await invokeWithDeadline(functionName, body, options.timeoutMs)
        : ((await supabase.functions.invoke(functionName, { body })) as {
            data: unknown;
            error: unknown;
          }));
  } catch (transportError) {
    // Both attempts failed to reach the server. Surface it in the shape the
    // mappers already understand: no status, no token — "we do not know".
    throw transportError;
  }
  // issue #2511 — a 5xx comes back as a HANDLED error, not a throw, so the
  // retry decision has to be made here too, not only in the catch above.
  let firstRefusal: CheckoutRefusal | null = null;
  if (
    retrying &&
    error !== null &&
    error !== undefined &&
    isWorthRetrying(error)
  ) {
    // issue #4522 X-3 — a 5xx that NAMES a provider-start failure is the
    // server's answer, not a blip: it has already parked that attempt, so a
    // repeat can only be told "payment in progress" (a window that never
    // opened). Surface the first answer instead; anything else retries as before.
    firstRefusal = await readEdgeRefusal(error);
    if (
      firstRefusal.code === null ||
      !PROVIDER_START_FAILURE_CODES.has(firstRefusal.code)
    ) {
      firstRefusal = null;
      await sleep(CHECKOUT_RETRY_DELAY_MS);
      ({ data, error } = await invokeWithRetry(functionName, body));
    }
  }
  if (error) {
    // issue #2188 — carry the status + bounded token forward. `.message` is
    // deliberately UNCHANGED so no existing caller's behaviour shifts; the new
    // fields are additive and are what the copy mappers read.
    const refusal = firstRefusal ?? (await readEdgeRefusal(error));
    // issue #2511 — `error` is now `unknown` (the retry path widened it), so the
    // framework message is read defensively. The STRING IS UNCHANGED for every
    // shape supabase-js actually produces; #2188's contract that `.message` keeps
    // its original value is preserved exactly.
    const frameworkMessage =
      typeof (error as { message?: unknown }).message === "string"
        ? (error as { message: string }).message
        : String(error);
    const failure = new Error(frameworkMessage) as TicketCheckoutInvokeError;
    failure.status = refusal.status;
    failure.code = refusal.code;
    // issue #2337 — the detail rides along too. Without it the free mapper
    // cannot distinguish `ticket_capacity_exceeded` from any other
    // `checkout_session_failed`, and a sold-out sale and a broken RPC read
    // identically to the guest.
    failure.detail = refusal.detail;
    if (refusal.code === "checkout_review_required") {
      failure.reviewQuote = (refusal.quote ?? null) as TicketQuote | null;
    }
    throw failure;
  }
  return data as T;
};

/**
 * Internal transport reused by the deferred quote chunk. issue #4934: the quote
 * passes `timeoutMs`; nothing else does.
 */
export const invokeTicketCheckoutRequest = <T>(
  body: Record<string, unknown>,
  options: { readonly timeoutMs?: number } = {},
): Promise<T> =>
  invokeOrThrow<T>("ticket-checkout-create", body, {
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  });

/**
 * issue #2188 — the guest-facing copy for a PAID checkout that did not hand off.
 *
 * Pure and total: it never returns a raw framework string, so the buyer can
 * never again be shown "Edge Function returned a non-2xx status code". Every
 * sentence says what happened AND whether money moved — a guest must never be
 * left wondering whether they have been charged.
 *
 * This is the call site `ticketCheckoutAccessError` was written for and never
 * had. The access tokens are matched through it (not re-listed here) so the
 * #2101 contract keeps exactly one owner.
 */
// issue #4522 W-10 — an unfinished payment holds the order for up to 15
// minutes (the session's expiry), so the guest is told that, not "a minute".
export const PAID_CHECKOUT_IN_PROGRESS_MESSAGE =
  "You already have a payment in progress for this order. Finish it in the payment window, or try again in up to 15 minutes — you have not been charged twice.";

export const PAID_CHECKOUT_UNAVAILABLE_MESSAGE =
  "This sale is no longer available — the organizer may have paused or changed this event. You have not been charged.";

export const PAID_CHECKOUT_SIGN_IN_MESSAGE =
  "This sale is restricted. Sign in with an approved Mingla account to complete this purchase. You have not been charged.";

export const PAID_CHECKOUT_RESTRICTED_MESSAGE =
  "The organizer has limited this sale to specific Mingla accounts, so this purchase can't be completed here. You have not been charged.";

export const PAID_CHECKOUT_UPDATE_APP_MESSAGE =
  "Update the Mingla app to complete this payment. You have not been charged.";

export const PAID_CHECKOUT_NO_HANDOFF_MESSAGE =
  "We couldn't open the secure payment page. You have not been charged — please try again.";

export const PAID_CHECKOUT_FAILED_MESSAGE =
  "We couldn't start your payment. You have not been charged — please try again.";

export const PRIVATE_TICKET_LINK_INACTIVE_MESSAGE =
  "This private ticket link is no longer active. You have not been charged — ask the host for a new link.";

export const PRIVATE_TICKET_LINK_FULL_MESSAGE =
  "All tickets available through this private link have been taken. You have not been charged.";

/**
 * issue #2198 [paystack-return-verify] — the RETURN leg's outcomes.
 *
 * #2188's messages all describe a checkout that never handed off. These three
 * describe a checkout that DID reach the provider and came back with an answer,
 * which is a different set of facts and needs different copy. They are matched
 * here, in the one mapper, rather than in a second decision path.
 *
 * The tokens are produced server-side by `ticket-checkout-confirm` /
 * `ticket-checkout-status` from Paystack's OWN verify response
 * (`data.status`) — never from a query parameter.
 */
export const PAID_CHECKOUT_PAYMENT_FAILED_MESSAGE =
  "Your payment didn't go through, so no tickets were issued. You have not been charged — please try again.";

export const PAID_CHECKOUT_PAYMENT_ABANDONED_MESSAGE =
  "You left the payment page before the payment finished, so no tickets were issued. You have not been charged — please try again.";

/**
 * The mismatch case is the ONE where money may genuinely have moved, so it must
 * never say "you have not been charged". The server has already failed the
 * session closed and written an audit row.
 */
export const PAID_CHECKOUT_PAYMENT_MISMATCH_MESSAGE =
  "Your payment came back with a different amount or currency than this order, so no tickets were issued. If money left your account, contact support@usemingla.com before paying again.";

/**
 * Issue #3645 (bundle C) — the create refused as below the provider's minimum.
 * Byte-identical to `ticketProviderMinimumRefusalCopy(undefined, …)` in
 * `@mingla/offering-rendering/ticketProviderMinimum` (a jest test pins them).
 * Not exported and not imported from the package: this module is in the eager
 * web payload, and the package's copy is not (#3493).
 */
const BELOW_PROVIDER_MINIMUM_MESSAGE =
  "This total is below the smallest amount the payment provider can charge. Remove the code or add more tickets. You have not been charged.";

export const paidCheckoutErrorMessage = (error: unknown): string => {
  const code = codeOf(error);
  const status = httpStatusOf(error);

  // #2101 access denials, matched through their single owner.
  const access = ticketCheckoutAccessError(code ?? error);
  if (access === "sign_in_required" || status === 401) {
    return PAID_CHECKOUT_SIGN_IN_MESSAGE;
  }
  if (access === "checkout_restricted" || status === 403) {
    return PAID_CHECKOUT_RESTRICTED_MESSAGE;
  }
  if (code === "upgrade_required" || status === 426) {
    return PAID_CHECKOUT_UPDATE_APP_MESSAGE;
  }
  if (code === "checkout_in_progress") return PAID_CHECKOUT_IN_PROGRESS_MESSAGE;
  if (code === "checkout_unavailable") return PAID_CHECKOUT_UNAVAILABLE_MESSAGE;
  // #3645 — 422, refused before any provider call: nothing was charged, and
  // the basket (not the connection) is what has to change. Web keeps the
  // fixed sentence (this path is only a race: a current quote already turned
  // Pay off and named the floor), so the copy module stays out of the eager
  // payload (#3493). Native names the floor in nativeCheckoutFlow.native.ts.
  if (code === "checkout_below_provider_minimum") {
    return BELOW_PROVIDER_MINIMUM_MESSAGE;
  }
  if (code === "ticket_link_not_active" || code === "ticket_link_invalid") {
    return PRIVATE_TICKET_LINK_INACTIVE_MESSAGE;
  }
  if (code === "ticket_link_full") return PRIVATE_TICKET_LINK_FULL_MESSAGE;
  if (code === "installment_schedule_past_due_at_booking") {
    return "This plan's first payment date has passed. Choose Pay in full.";
  }
  // issue #3281 — booked-start refusals arrive as bare error codes on paid too.
  {
    const bookedStartCopy = checkoutRefusalRaiseMessage(code);
    if (bookedStartCopy !== undefined) return bookedStartCopy;
  }
  // #2198 — the return leg's verified outcomes. Ahead of the bare-409 fallback
  // because these carry a real, specific reason and must never be softened into
  // "wait about a minute and try again".
  if (code === "paystack_charge_failed") {
    return PAID_CHECKOUT_PAYMENT_FAILED_MESSAGE;
  }
  if (code === "paystack_charge_abandoned") {
    return PAID_CHECKOUT_PAYMENT_ABANDONED_MESSAGE;
  }
  if (code === "paystack_payment_mismatch") {
    return PAID_CHECKOUT_PAYMENT_MISMATCH_MESSAGE;
  }
  // A 409 whose body we could not read still means "the server refused because
  // of the state of this sale", which is the recoverable, in-progress case far
  // more often than not — and it is the ONLY one where telling the guest to
  // wait rather than retry immediately is the right instruction.
  if (status === 409) return PAID_CHECKOUT_IN_PROGRESS_MESSAGE;
  // Copy this module already owns must pass through unchanged.
  const message =
    typeof (error as { message?: unknown })?.message === "string"
      ? (error as { message: string }).message
      : "";
  if (
    message === PAID_CHECKOUT_NO_HANDOFF_MESSAGE ||
    message === PAID_CHECKOUT_FAILED_MESSAGE
  ) {
    return message;
  }
  return PAID_CHECKOUT_FAILED_MESSAGE;
};

export const createTicketCheckout = async (
  input: TicketCheckoutCreateInput,
): Promise<TicketCheckoutCreateResult> => {
  const isCheckoutV2 =
    input.checkoutContractVersion === TICKET_CHECKOUT_CONTRACT_VERSION;
  if (isCheckoutV2 && !isCheckoutAttemptId(input.checkoutAttemptId)) {
    throw new Error("checkout_attempt_invalid");
  }
  if (isCheckoutV2 && input.buyer.termsAccepted !== true) {
    throw new Error("purchase_terms_required");
  }
  if (
    (input.intakeFormData?.length ?? 0) > 0 &&
    !isCheckoutAttemptId(input.intakeUploadSessionId)
  ) {
    throw new Error("intake_upload_session_invalid");
  }
  if (isCheckoutV2 && input.paymentPlanChoice !== undefined) {
    throw new Error("checkout_scalar_plan_forbidden");
  }
  const parsedV2Lines = isCheckoutV2
    ? normalizeCheckoutV2Lines(input.lines)
    : null;
  if (parsedV2Lines !== null && !parsedV2Lines.ok) {
    throw new Error("checkout_lines_invalid");
  }
  const v2PlanChoices = parsedV2Lines?.ok
    ? new Map(
        parsedV2Lines.lines.map((line) => [
          line.ticketTypeId,
          line.paymentPlanChoice,
        ]),
      )
    : null;
  const explicitV2PlanChoice = (ticketTypeId: string) => {
    const choice = v2PlanChoices?.get(ticketTypeId);
    if (choice === undefined) throw new Error("checkout_lines_invalid");
    return choice;
  };
  const clickId = getStoredClickAttribution().clickId;
  const matchData = getStoredAdMatchData();
  const referralVisitorKey = getStoredReferralVisitorKey();
  // #3697: TikTok matching receives only browser-hashed values. This remains
  // fire-and-forget so an ad blocker or Web Crypto failure cannot delay pay.
  void identifyAdBuyer?.({
    email: input.buyer.email,
    phone: input.buyer.phone,
  })?.catch(() => undefined);
  const site = await import("../analytics/siteAttribution")
    .then((module) => module.default?.())
    .catch(() => undefined);
  const result = await invokeOrThrow<TicketCheckoutCreateResult>(
    "ticket-checkout-create",
    {
      eventId: input.eventId,
      ...(input.ticketLinkToken !== undefined
        ? { ticketLinkToken: input.ticketLinkToken }
        : {}),
      returnContract: "host_v1",
      ...(isCheckoutV2
        ? {
            checkoutContractVersion: TICKET_CHECKOUT_CONTRACT_VERSION,
            checkoutAttemptId: input.checkoutAttemptId,
            purchaseTermsAccepted: true,
          }
        : {}),
      // issue #4522 E-3 — only when the cart changed after a provider hand-off.
      ...(input.supersedesCheckout !== undefined
        ? { supersedesCheckout: input.supersedesCheckout }
        : {}),
      // #4514 wave 5 (C1) — `brandFormStep: 1` is the capability marker (this
      // client shows the Questions step; mirrors BRAND_FORM_CHECKOUT_STEP in
      // supabase/functions/_shared/brandFormsContract.ts). The step's answers
      // travel top-level, never inside `buyer` (an undefined key is not
      // serialized). Kept inline: it is the only brand form code on the eager
      // path (the bundle budget, #4514 review).
      buyer: { ...input.buyer, brandForm: undefined },
      brandFormStep: 1,
      brandForm: input.buyer.brandForm,
      ...(typeof input.discountCode === "string" &&
      input.discountCode.length > 0
        ? { discountCode: input.discountCode }
        : {}),
      ...(typeof input.quoteDigest === "string" && input.quoteDigest.length > 0
        ? { quoteDigest: input.quoteDigest }
        : {}),
      ...(typeof input.quoteListDigest === "string" &&
      input.quoteListDigest.length > 0
        ? { quoteListDigest: input.quoteListDigest }
        : {}),
      lines: input.lines.map((line) => ({
        ticketTypeId: line.ticketTypeId,
        quantity: line.quantity,
        expectedUnitPriceCents: centsFromMajor(line.unitPrice),
        // issue #3281 PR10 — JSON serialization omits undefined, so uniform
        // carts keep the same wire body while per-date carts forward the map.
        byDate: line.byDate,
        // issue #3281 — extras only on v2, whose attempt id covers them; the
        // v1 idempotency key reads only tickets and quantities.
        addOns: isCheckoutV2 ? line.addOns : undefined,
        addonPaymentMode: isCheckoutV2
          ? line.addonPaymentMode
          : undefined,
        ...(isCheckoutV2
          ? { paymentPlanChoice: explicitV2PlanChoice(line.ticketTypeId) }
          : {}),
      })),
      // ORCH-0790: omit surface when undefined so the edge function applies its
      // own "native" default — older mobile builds never send this field.
      ...(input.surface !== undefined ? { surface: input.surface } : {}),
      ...(!isCheckoutV2 && input.paymentPlanChoice !== undefined
        ? { payment_plan_choice: input.paymentPlanChoice }
        : {}),
      // ORCH-0880 [Tr5 Traveler Intake Forms]: forward per-tier intake answers
      // when present. Edge function gates required-question completeness +
      // schema-version freshness per Phase 2 ticket-checkout-create §164-256.
      // Omit when empty so non-intake flows preserve byte-identical request shape.
      ...(input.intakeFormData !== undefined && input.intakeFormData.length > 0
        ? {
            intake_form_data: input.intakeFormData,
            intake_upload_session_id: input.intakeUploadSessionId,
          }
        : {}),
      // ORCH-1138 Leg 3 — forward the chosen occurrence ONLY when present so the
      // single/no-date checkout request stays byte-identical to today. The edge fn
      // already accepts `eventDateId` (investigation Q5); never sent on the null path.
      ...(input.eventDateId !== undefined && input.eventDateId.length > 0
        ? { eventDateId: input.eventDateId }
        : {}),
      // issue #2160 — forward the chosen day SET only when non-empty, so an empty
      // set produces a request body byte-identical to today. The edge fn
      // validates the set, derives the payout anchor server-side and passes it to
      // the RPC, which owns the pricing mode and the multiplier.
      ...(input.eventDateIds !== undefined && input.eventDateIds.length > 0
        ? { eventDateIds: [...input.eventDateIds] }
        : {}),
      ...(input.bookedStartAt !== undefined && input.bookedStartAt.length > 0
        ? { bookedStartAt: input.bookedStartAt }
        : {}),
      ...(input.bookedEndAt !== undefined && input.bookedEndAt.length > 0
        ? { bookedEndAt: input.bookedEndAt }
        : {}),
      ...(typeof input.partySize === "number" &&
      Number.isFinite(input.partySize) &&
      input.partySize >= 1
        ? { partySize: Math.floor(input.partySize) }
        : {}),
      // ISSUE-865 WP-C — forward the captured ad click_id ONLY when present, so
      // the request stays byte-identical for non-ad traffic. The edge fn persists
      // it on ticket_checkout_sessions.attribution_click_id (WP-B threading).
      ...(clickId !== null ? { attribution_click_id: clickId } : {}),
      // #4928 — forwarded only when present (paid web checkout without a private link).
      ...(typeof input.unfinishedKey === "string" && input.unfinishedKey.length > 0
        ? { unfinishedKey: input.unfinishedKey }
        : {}),
      ...(matchData.fbp !== null ? { fbp: matchData.fbp } : {}),
      ...(matchData.fbc !== null ? { fbc: matchData.fbc } : {}),
      ...(matchData.scid !== null ? { scid: matchData.scid } : {}),
      ...(typeof matchData.ttp === "string" ? { ttp: matchData.ttp } : {}),
      ...(matchData.trackingOptOut === true
        ? { ad_tracking_opt_out: true }
        : {}),
      ...(referralVisitorKey !== null ? { visitorKey: referralVisitorKey } : {}),
      ...(matchData.clientUserAgent !== null
        ? { client_user_agent: matchData.clientUserAgent }
        : {}),
      // #2830 — the public-site token is opaque, short-lived and web-only. It is
      // never treated as buyer authority; checkout binds its digest to the
      // resulting order after the existing money/idempotency decisions succeed.
      ...site,
      // issue #2150 — forward the guest's own buyer status token ONLY when the
      // browser holds one, so a first submit and every paid request stay
      // byte-identical. It is the possession proof that lets an anonymous guest
      // be handed their EXISTING free order back instead of a duplicate.
      ...(input.buyerStatusToken !== undefined &&
      input.buyerStatusToken.length > 0
        ? { buyerStatusToken: input.buyerStatusToken }
        : {}),
      // #2879 / #2947 slice 3 — waiting-room opt-in. Omitted when absent so
      // legacy / native callers stay byte-identical (quiet path).
      ...(input.queueContract === "queue_v1" &&
      typeof input.queueDeviceToken === "string" &&
      input.queueDeviceToken.length > 0
        ? {
            queueContract: "queue_v1" as const,
            queueDeviceToken: input.queueDeviceToken,
          }
        : {}),
    },
    {
      // issue #2511 item 7 — THE ONLY CALL THAT OPTS IN.
      //
      // Safe here and ONLY here: the edge function derives the idempotency key
      // from this body alone, so an identical repeat returns the same reservation
      // instead of minting a second. Status, confirm and dispatch deliberately do
      // NOT opt in — confirm in particular carries ORCH-0852 contracts about how a
      // 502 must propagate, and retrying it would change the paid finalize path.
      retryOnTransportFailure: true,
    },
  );
  const checkoutResult = result as TicketCheckoutCreateResult & {
    checkoutSessionId?: string;
    totalCents?: number;
    currency?: string;
  };
  // #4928 S5 (I-4928-ONE-CHECKOUT-START): skip if started early. When this cart attempt's early
  // InitiateCheckout already fired in this tab (Your details, first valid email), the payment
  // step fires no second browser start. The server pre-marks the channels it already sent.
  const startedEarly = earlyCheckoutStartFired(input.unfinishedKey);
  if (checkoutResult.checkoutSessionId && !startedEarly) {
    fireAdInitiateCheckout(checkoutResult.checkoutSessionId, {
      value:
        typeof checkoutResult.totalCents === "number"
          ? checkoutResult.totalCents / 100
          : undefined,
      currency: checkoutResult.currency,
      contentId: input.eventId,
      brandId: input.brandId,
    });
  }
  return result;
};

export const getTicketCheckoutStatus = async (
  checkoutSessionId: string,
  buyerStatusToken: string,
  opts?: { queueDeviceToken?: string },
): Promise<TicketCheckoutStatusResult> =>
  invokeOrThrow<TicketCheckoutStatusResult>("ticket-checkout-status", {
    checkoutSessionId,
    buyerStatusToken,
    ...(typeof opts?.queueDeviceToken === "string" &&
    opts.queueDeviceToken.length > 0
      ? { queueDeviceToken: opts.queueDeviceToken }
      : {}),
  });

export const preflightTicketCheckout = async (
  checkoutSessionId: string,
  buyerStatusToken: string,
): Promise<boolean> => {
  try {
    const result = await invokeOrThrow<{ status?: string }>(
      "ticket-checkout-status",
      { checkoutSessionId, buyerStatusToken, preflight: true },
    );
    return result.status === "present_allowed";
  } catch {
    return false;
  }
};

/**
 * ORCH-0852 — synchronous confirmation. Replaces `pollTicketCheckoutStatus`
 * on the buyer's success path. The server calls Stripe directly + invokes
 * the idempotent `biz_ticket_checkout_finalize` RPC so the order is
 * guaranteed to exist (or known-pending/failed) by the time this resolves.
 *
 * Callers should treat:
 *  - status === "paid" + order !== null  → render full order
 *  - status === "pending"                → fall through to a Realtime
 *    subscription on ticket_checkout_sessions.order_id; webhook backup
 *    will eventually populate it.
 *  - status === "failed" | "expired"     → surface error state.
 *  - thrown error                        → transient ONLY without a status or
 *    with a 5xx; a 409 `checkout_unavailable` is a definitive refusal.
 *
 * Buyer screens do not apply these rules themselves: they call
 * `awaitTicketConfirmation` below, the one owner of that classification.
 */
export const confirmTicketCheckout = async (
  checkoutSessionId: string,
  buyerStatusToken: string,
): Promise<TicketCheckoutConfirmResult> =>
  invokeOrThrow<TicketCheckoutConfirmResult>("ticket-checkout-confirm", {
    checkoutSessionId,
    buyerStatusToken,
  });

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export const pollTicketCheckoutStatus = async (
  checkoutSessionId: string,
  buyerStatusToken: string,
  statusFetcher = getTicketCheckoutStatus,
  waitFor = wait,
): Promise<TicketCheckoutStatusResult | null> => {
  let latest: TicketCheckoutStatusResult | null = null;
  for (const delayMs of FINALIZATION_BACKOFF_MS) {
    latest = await statusFetcher(checkoutSessionId, buyerStatusToken);
    if (latest.order !== null) return latest;
    await waitFor(delayMs);
  }
  latest = await statusFetcher(checkoutSessionId, buyerStatusToken);
  return latest.order !== null ? latest : null;
};

// ---------------------------------------------------------------------------
// THE PAID RETURN LEG — what a confirm answer MEANS, and how long we keep asking.
//
// ONE owner for all three buyer confirmation screens (event, trip, experience).
// Before this, each screen classified `confirmTicketCheckout` inline and treated
// EVERY thrown error as transient. `ticket-checkout-confirm` refuses a sale that
// was closed or held after payment with HTTP 409 `checkout_unavailable` — a
// definitive answer that arrived as a throw, so the guest sat on "Confirming
// your tickets…" with nothing left that could ever resolve it. `status:
// "expired"` fell into the same wait, and the wait itself had no end: only a
// Realtime subscription that never fires for a refused sale.
//
// TWO refusals, NOT one. They differ by the only fact a guest cares about —
// whether their money moved — so they can never share a sentence:
//
//   • `expired`  — the hosted Checkout Session timed out before the guest paid.
//     Nothing was charged and there is nothing to refund. Safe to try again.
//
//   • a `checkout_unavailable` refusal (thrown 409, or `status: "failed"` with
//     that token at HTTP 200) — reached ONLY after a completed charge or a
//     revoked sale. Read the server before writing copy for it:
//       - ticket-checkout-confirm raises all three of its 409s AFTER
//         `paymentIntent.status === "succeeded"`. Two of them capture a #2079
//         `needs_attention` obligation, which that issue makes deliberately
//         NON-EXECUTABLE — a person resolves it, and it may well end as a
//         completed sale rather than a refund. Only `paid_reversal_pending`
//         queues a refund.
//       - ticket-checkout-status raises its 409 for `revoked_at` (which can
//         predate any payment) as well as `paid_reversal_pending`.
//       - paystackTicketReturnVerify returns this token at HTTP 200 for
//         `paid_reversal_pending`: the guest definitely paid.
//     So "you have not been charged" is false here, and "being refunded in
//     full" is a promise we may not keep. The copy asserts NEITHER.
//
// Screens call `awaitTicketConfirmation` and render its verdict. They do not
// read statuses, codes or tokens themselves.
// ---------------------------------------------------------------------------

/** Title for a checkout that ran out of time before any payment. */
export const TICKETS_EXPIRED_TITLE = "Checkout expired";

/**
 * `status: "expired"` — the hosted Checkout Session timed out. The guest never
 * completed a payment, so this is the one refusal that can safely say so and
 * send them back to try again.
 */
export const TICKETS_EXPIRED_MESSAGE =
  "Your checkout expired before the payment went through, so no tickets were issued. You haven't been charged — you can start again.";

/** Title for a refused sale whose payment is not settled either way. */
export const TICKETS_NOT_ISSUED_TITLE = "Tickets not issued";

/**
 * A `checkout_unavailable` refusal. Money may well have moved, and what happens
 * to it is not decided here — so this claims NO charge outcome and promises NO
 * refund. It tells the guest the two things that are true on every arm: nobody
 * should pay again, and a person can reach us.
 */
export const TICKETS_NOT_ISSUED_MESSAGE =
  "We couldn't issue your tickets for this sale. If your payment went through, we're sorting it out and will email you — please don't pay again. Contact support@usemingla.com and we'll pick it up from there.";

/** Title once the confirmation budget is spent without an answer either way. */
export const TICKETS_STILL_CONFIRMING_TITLE = "Still confirming your tickets";

/**
 * The honest unknown. The payment may well have succeeded and the order may
 * still land (the webhook backup is live), so this never claims a charge
 * outcome — it tells the guest not to pay twice and that the email follows.
 */
export const TICKETS_STILL_CONFIRMING_MESSAGE =
  "This is taking longer than usual. We'll email you as soon as your tickets are confirmed, so there's no need to pay again.";

/** Total time the buyer screen keeps asking before it says "still confirming". */
export const TICKET_CONFIRM_BUDGET_MS = 60_000;

/** Wait between confirm attempts; the last value repeats until the budget ends. */
export const TICKET_CONFIRM_BACKOFF_MS = [
  1000, 2000, 3000, 5000, 8000,
] as const;

/** Return-leg tokens that carry their own, more specific copy (#2198). */
const PAYSTACK_RETURN_FAILURE_CODES: ReadonlySet<string> = new Set([
  "paystack_charge_failed",
  "paystack_charge_abandoned",
  "paystack_payment_mismatch",
]);

export type TicketConfirmAnswer =
  | { readonly kind: "result"; readonly result: TicketCheckoutConfirmResult }
  | { readonly kind: "error"; readonly error: unknown };

export type TicketConfirmPaid = {
  readonly kind: "paid";
  readonly result: TicketCheckoutConfirmResult;
  readonly order: NonNullable<TicketCheckoutConfirmResult["order"]>;
};

export type TicketConfirmClassification =
  | TicketConfirmPaid
  /** A verified payment outcome with its own copy (#2198). Terminal. */
  | { readonly kind: "payment_failed"; readonly message: string }
  /** The checkout timed out before any payment. Nothing was charged. Terminal. */
  | { readonly kind: "expired" }
  /** A `checkout_unavailable` refusal: no tickets, and the payment is not
   *  settled either way. NEVER merged with `expired` — opposite money facts. */
  | { readonly kind: "not_issued" }
  /** No answer yet (pending, transport failure, 5xx). Ask again. */
  | { readonly kind: "pending" }
  /** A refusal that asking again cannot change and that does not say whether
   *  tickets exist (e.g. 403 / 404). Stop asking; do not guess. */
  | { readonly kind: "unanswerable" };

export type TicketConfirmVerdict =
  | TicketConfirmPaid
  | { readonly kind: "payment_failed"; readonly message: string }
  | { readonly kind: "expired" }
  | { readonly kind: "not_issued" }
  | { readonly kind: "still_confirming" }
  | { readonly kind: "cancelled" };

/**
 * Classify ONE confirm answer. Pure and total.
 *
 * ORDER IS THE CONTRACT:
 *   1. a thrown refusal: `checkout_unavailable` / 409 is definitive; no status
 *      (transport) or 5xx is transient; any other status cannot be resolved by
 *      asking again;
 *   2. `paid` with an order is the only success;
 *   3. `expired` is definitive AND provably unpaid — the one refusal allowed to
 *      say "you haven't been charged";
 *   4. `failed` carrying `checkout_unavailable` is the #1930 reversal arm at
 *      HTTP 200: the guest DID pay. It must never reach `paidCheckoutErrorMessage`,
 *      whose copy for that token ("You have not been charged") belongs to the
 *      CREATE leg, where it is true and here is not;
 *   5. `failed` with a Paystack token keeps its #2198 copy;
 *   6. any OTHER `failed` token is a reason we do not recognise. On a money path
 *      the safe direction is "we don't know", never "you weren't charged", so it
 *      joins `not_issued` rather than the create-leg fallback;
 *   7. everything else (pending, `paid` with no order yet) keeps waiting.
 */
export const classifyTicketConfirmAnswer = (
  answer: TicketConfirmAnswer,
): TicketConfirmClassification => {
  if (answer.kind === "error") {
    const status = httpStatusOf(answer.error);
    if (codeOf(answer.error) === "checkout_unavailable" || status === 409) {
      return { kind: "not_issued" };
    }
    if (status === null || status >= 500) return { kind: "pending" };
    return { kind: "unanswerable" };
  }
  const { result } = answer;
  if (result.status === "paid" && result.order !== null) {
    return { kind: "paid", result, order: result.order };
  }
  if (result.status === "expired") return { kind: "expired" };
  if (result.status === "failed") {
    const code = typeof result.error === "string" ? result.error : null;
    if (code !== null && PAYSTACK_RETURN_FAILURE_CODES.has(code)) {
      return {
        kind: "payment_failed",
        message: paidCheckoutErrorMessage({ code }),
      };
    }
    return { kind: "not_issued" };
  }
  return { kind: "pending" };
};

export interface AwaitTicketConfirmationInput {
  readonly checkoutSessionId: string;
  readonly buyerStatusToken: string;
  /** The confirm call. Screens pass `confirmTicketCheckout`. */
  readonly confirm?: (
    checkoutSessionId: string,
    buyerStatusToken: string,
  ) => Promise<TicketCheckoutConfirmResult>;
  readonly waitFor?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly budgetMs?: number;
  readonly backoffMs?: readonly number[];
  /** True once the caller has gone away (unmount). Checked around every await. */
  readonly isCancelled?: () => boolean;
  /** Fired once, on the first answer that is not yet a verdict. */
  readonly onWaiting?: () => void;
}

const CONFIRM_DEADLINE = Symbol("ticket-confirm-deadline");

/**
 * Resolve with the work, or with CONFIRM_DEADLINE if it has not settled within
 * `ms`. A confirm request that never answers must not hold the guest past the
 * budget. The request itself is not aborted — it is idempotent server-side.
 */
const settleWithin = async <T>(
  work: Promise<T>,
  ms: number,
): Promise<T | typeof CONFIRM_DEADLINE> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof CONFIRM_DEADLINE>((resolve) => {
    timer = setTimeout(() => resolve(CONFIRM_DEADLINE), Math.max(0, ms));
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

/**
 * Ask `ticket-checkout-confirm` until it gives a verdict, with backoff, for at
 * most `budgetMs` (60 s). Never calls confirm after the budget is spent.
 *
 * Returns:
 *   - `paid`             → render the order;
 *   - `payment_failed`   → render `message` (#2198 copy);
 *   - `expired`          → render TICKETS_EXPIRED_MESSAGE (safe to try again);
 *   - `not_issued`       → render TICKETS_NOT_ISSUED_MESSAGE (do NOT invite a
 *                          retry: the payment is unsettled);
 *   - `still_confirming` → render TICKETS_STILL_CONFIRMING_MESSAGE, and keep
 *                          any other path (Realtime) open — a later paid answer
 *                          still wins;
 *   - `cancelled`        → the caller went away; render nothing.
 */
export const awaitTicketConfirmation = async (
  input: AwaitTicketConfirmationInput,
): Promise<TicketConfirmVerdict> => {
  const confirm = input.confirm ?? confirmTicketCheckout;
  const waitFor = input.waitFor ?? wait;
  const now = input.now ?? Date.now;
  const budgetMs = input.budgetMs ?? TICKET_CONFIRM_BUDGET_MS;
  const backoff: readonly number[] =
    input.backoffMs !== undefined && input.backoffMs.length > 0
      ? input.backoffMs
      : TICKET_CONFIRM_BACKOFF_MS;
  const isCancelled = input.isCancelled ?? ((): boolean => false);
  const startedAt = now();
  // Elapsed is the larger of the clock and the sum of our own waits, so a clock
  // that stalls (or a test clock that never moves) can never extend the budget.
  let waitedMs = 0;
  const elapsed = (): number => Math.max(now() - startedAt, waitedMs);
  let announcedWaiting = false;

  for (let attempt = 0; ; attempt += 1) {
    if (isCancelled()) return { kind: "cancelled" };
    const remainingMs = budgetMs - elapsed();
    if (remainingMs <= 0) return { kind: "still_confirming" };

    let classification: TicketConfirmClassification;
    try {
      const answer = await settleWithin(
        confirm(input.checkoutSessionId, input.buyerStatusToken),
        remainingMs,
      );
      if (answer === CONFIRM_DEADLINE) {
        return isCancelled()
          ? { kind: "cancelled" }
          : { kind: "still_confirming" };
      }
      classification = classifyTicketConfirmAnswer({
        kind: "result",
        result: answer,
      });
    } catch (error) {
      classification = classifyTicketConfirmAnswer({ kind: "error", error });
    }
    if (isCancelled()) return { kind: "cancelled" };

    if (classification.kind === "unanswerable")
      return { kind: "still_confirming" };
    if (classification.kind !== "pending") return classification;

    if (!announcedWaiting) {
      announcedWaiting = true;
      input.onWaiting?.();
    }
    const delayMs = Math.max(
      1,
      backoff[Math.min(attempt, backoff.length - 1)] ?? 1,
    );
    if (elapsed() + delayMs >= budgetMs) return { kind: "still_confirming" };
    await waitFor(delayMs);
    waitedMs += delayMs;
  }
};

export const resendTicketConfirmation = async (
  orderId: string,
): Promise<void> => {
  await invokeOrThrow("ticket-confirmation-dispatch", { orderId });
};
