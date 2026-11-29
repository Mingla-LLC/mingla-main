/**
 * issue #2229 [raw checkout error tokens] — the ONE place native buyer-facing
 * checkout copy is decided.
 *
 * Native mirror of the web mapper `paidCheckoutErrorMessage`
 * (`mingla-business/src/services/ticketCheckoutService.ts`), established by
 * #2188. It exists because `extractFunctionError` returns the server's machine
 * token verbatim (`edgeFunctionError.ts` → `body.error`) and the consumer
 * screens rendered that straight into a toast — which is how a buyer was shown
 * the literal string `checkout_in_progress`.
 *
 * TWO PROPERTIES ARE LOAD-BEARING:
 *
 *  1. TOTAL. `nativeCheckoutErrorMessage` returns one of the constants below
 *     for EVERY input — every one of the 37 tokens `ticket-checkout-create` can
 *     emit, every unlisted token, every status, `null` and `""`. It can never
 *     return its input, so an unrecognised token can never reach a buyer.
 *
 *  2. EVERY STRING SAYS WHETHER MONEY MOVED (#2188's rule). A buyer must never
 *     be left wondering whether they have been charged. Do not add a constant
 *     here without a charged / not-charged clause.
 *
 * Invariant: I-PROPOSED-NATIVE-CHECKOUT-ERRORS-TOTAL-MAPPER.
 */

// issue #3645 — the token is imported, not spelled out: #2229's reverse-drift
// guard reads every double-quoted token literal in this file and requires the
// server source to spell it the same way, and the server names it through a
// constant too.
import {
  CHECKOUT_BELOW_PROVIDER_MINIMUM,
  decodeProviderMinimum,
  ticketProviderMinimumCopy,
  TICKET_PROVIDER_MINIMUM_FALLBACK_COPY,
} from "@mingla/offering-rendering/ticketProviderMinimum";

export const CHECKOUT_IN_PROGRESS_MESSAGE =
  "You already have a payment open for this order. Reopen it to finish, or try again shortly — you have not been charged twice.";

export const CHECKOUT_UNAVAILABLE_MESSAGE =
  "This sale is no longer available — the organiser may have paused or changed this event. You have not been charged.";

export const CHECKOUT_SIGN_IN_MESSAGE =
  "This sale is restricted. Sign in with an approved Mingla account to complete this purchase. You have not been charged.";

export const CHECKOUT_RESTRICTED_MESSAGE =
  "The organiser has limited this sale to specific Mingla accounts, so this purchase can't be completed here. You have not been charged.";

export const CHECKOUT_UPDATE_APP_MESSAGE =
  "Update the Mingla app to complete this payment. You have not been charged.";

export const CHECKOUT_BOOKINGS_CLOSED_MESSAGE =
  "Bookings for this event are closed. You have not been charged.";

export const CHECKOUT_DATE_UNAVAILABLE_MESSAGE =
  "That date is no longer available — pick another. You have not been charged.";

export const CHECKOUT_DETAILS_INCOMPLETE_MESSAGE =
  "Some of your details are missing or invalid. Check them and try again — you have not been charged.";

export const CHECKOUT_INTAKE_REQUIRED_MESSAGE =
  "This ticket needs a few questions answered before you can pay. You have not been charged.";

export const CHECKOUT_INTAKE_STALE_MESSAGE =
  "The organiser updated this event's questions. Reopen the tickets and answer them again — you have not been charged.";

export const CHECKOUT_ALREADY_RESERVED_MESSAGE =
  "You already have a reservation for this event. Check your tickets — you have not been charged again.";

export const CHECKOUT_NO_HANDOFF_MESSAGE =
  "We couldn't open the secure payment page. You have not been charged — please try again.";

// issue #3281 (bundle 6d) — a held Paystack page could not be checked before
// reopening it, so it was not opened. Byte-identical to the Host app's copy.
export const CHECKOUT_RECHECK_FAILED_MESSAGE =
  "We couldn't check your payment page just now, so we didn't reopen it. Check your connection and try again.";

// issue #3281 (bundle 6d) — the page's session ran out before it could open. A
// held page may already be paid and settling, so this never says "not charged".
// Byte-identical to the Host app's copy.
export const CHECKOUT_PAGE_EXPIRED_MESSAGE =
  "This payment page has expired, so we didn't reopen it. If you already paid, your tickets will arrive here and by email within a few minutes — don't pay again. If you didn't, start the payment again.";

export const CHECKOUT_FAILED_MESSAGE =
  "We couldn't start your payment. You have not been charged — please try again.";

// #4541 R2.10 — the host's questions refused the checkout before any payment
// existed. The cart's questions block shows the translated line beside the
// answers (which stay on screen); these are the toast's words.
export const CHECKOUT_FORM_ANSWERS_REQUIRED_MESSAGE =
  "Answer the required questions to continue. You have not been charged.";

export const CHECKOUT_FORM_ANSWERS_INVALID_MESSAGE =
  "Some answers need another look. You have not been charged.";

export const CHECKOUT_FORM_CHANGED_MESSAGE =
  "The host changed these questions. Check them, then continue — you have not been charged.";

export const CHECKOUT_FORM_CHECK_FAILED_MESSAGE =
  "Questions couldn't load. Try again — you have not been charged.";

export const CHECKOUT_FORM_STASH_FAILED_MESSAGE =
  "Couldn't save your answers. You have not been charged — please try again.";

export const CHECKOUT_BOOKED_START_REQUIRED_MESSAGE =
  "Choose a time within the open hours, then try again — you have not been charged.";

export const CHECKOUT_BOOKED_START_INVALID_MESSAGE =
  "That time is not available for this day. Pick another time — you have not been charged.";

export const CHECKOUT_BOOKED_START_IN_PAST_MESSAGE =
  "That time has already passed. Pick a later time — you have not been charged.";

export const CHECKOUT_BOOKED_START_OFF_GRID_MESSAGE =
  "That time is not on the available schedule. Pick one of the listed times — you have not been charged.";

const BOOKED_START_MESSAGE_BY_TOKEN: Readonly<Record<string, string>> =
  Object.assign(Object.create(null) as Record<string, string>, {
    booked_start_required: CHECKOUT_BOOKED_START_REQUIRED_MESSAGE,
    booked_start_invalid: CHECKOUT_BOOKED_START_INVALID_MESSAGE,
    booked_start_in_past: CHECKOUT_BOOKED_START_IN_PAST_MESSAGE,
    booked_start_off_grid: CHECKOUT_BOOKED_START_OFF_GRID_MESSAGE,
  });

const BOOKED_START_TOKENS_LONGEST_FIRST = Object.keys(
  BOOKED_START_MESSAGE_BY_TOKEN,
).sort((a, b) => b.length - a.length);

/** RPC raise tokens in `detail` or bare `error` — issue #3281 open-daily start. */
export const nativeCheckoutBookedStartRaiseMessage = (
  ...candidates: ReadonlyArray<string | null | undefined>
): string | undefined => {
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || candidate.length === 0) continue;
    for (const token of BOOKED_START_TOKENS_LONGEST_FIRST) {
      if (candidate.includes(token)) return BOOKED_START_MESSAGE_BY_TOKEN[token];
    }
  }
  return undefined;
};

/**
 * issue #3281 — an extra sold out or changed after the quote. Every extras
 * refusal fires inside the create-session RPC before any payment exists.
 */
export const CHECKOUT_EXTRAS_CHANGED_MESSAGE =
  "One of your add-ons changed or sold out. Update your add-ons and try again — you have not been charged.";

/** An extras refusal token in `detail` or bare `error`. */
export const nativeCheckoutExtrasRaiseMessage = (
  ...candidates: ReadonlyArray<string | null | undefined>
): string | undefined =>
  candidates.some(
    (candidate) => typeof candidate === "string" && /\bextras?_[a-z_]+/.test(candidate),
  )
    ? CHECKOUT_EXTRAS_CHANGED_MESSAGE
    : undefined;

/**
 * issue #3645 — the basket's charge after discounts is above zero but below
 * the payment provider's minimum, so the create was refused (422) before any
 * provider was called. The shared fallback sentence, used when the refusal's
 * own floor could not be read.
 */
export const CHECKOUT_BELOW_PROVIDER_MINIMUM_MESSAGE =
  `${TICKET_PROVIDER_MINIMUM_FALLBACK_COPY} You have not been charged.`;

/**
 * issue #3645 — the 422 refusal's copy with the server's own floor in it when
 * the body carries a readable `{ minCents, currency }`; otherwise the fixed
 * CHECKOUT_BELOW_PROVIDER_MINIMUM_MESSAGE. `withCode` is whether the buyer
 * sent a discount code (removing it is then a way out).
 */
export const nativeCheckoutProviderMinimumMessage = (
  body: unknown,
  options: { withCode: boolean },
): string => {
  const minimum = decodeProviderMinimum(body);
  return minimum === undefined
    ? CHECKOUT_BELOW_PROVIDER_MINIMUM_MESSAGE
    : `${ticketProviderMinimumCopy(minimum, options)} You have not been charged.`;
};

// ---------------------------------------------------------------------------
// issue #2264 — the RETURN LEG. Everything above answers "the server refused to
// CREATE the checkout"; everything below answers "the buyer came back from
// Paystack and the server has told us what happened to the charge".
//
// These are the copy for `ticket-checkout-status`'s terminal verdict, which
// #2198 has been sending since 2026-08-18 and the native poll discarded. They
// are a SEPARATE codomain from `nativeCheckoutErrorMessage`'s, because two of
// them deliberately do NOT carry a "you have not been charged" clause:
//
//   • the mismatch string must never claim the buyer was not charged — money
//     provably moved, it just moved for the wrong amount or currency, and the
//     #2188 rule is *state whether money moved*, not *always say it didn't*;
//   • the awaiting string is the honest "we don't know yet" — inventing
//     certainty there is the exact defect #2264 was filed about.
//
// That is why they live in NATIVE_PAYSTACK_RETURN_MESSAGES below rather than in
// NATIVE_CHECKOUT_MESSAGES: the existing walkers over that array assert
// `/not been charged/i` on EVERY member, which is right for create-refusals
// (nothing was ever charged) and wrong for a return-leg verdict.
// ---------------------------------------------------------------------------

/** Paystack said `abandoned`: the page was opened and left without paying. */
export const CHECKOUT_ABANDONED_MESSAGE =
  "You closed the payment page before paying, so no tickets were issued. You have not been charged — reopen the payment page to finish, or start again.";

/** Paystack said `failed` / `reversed`: the charge was attempted and refused. */
export const CHECKOUT_PAYMENT_FAILED_MESSAGE =
  "Your payment didn't go through, so no tickets were issued. You have not been charged — please try again.";

/**
 * The charge succeeded for an amount or currency that is not this order's. The
 * server has already failed the session CLOSED and written the audit row. Money
 * moved — this string must never say otherwise.
 */
export const CHECKOUT_PAYMENT_MISMATCH_MESSAGE =
  "Your payment came back with a different amount or currency than this order, so no tickets were issued. If money left your account, contact support@usemingla.com before paying again.";

/**
 * The ONLY "we don't know yet" case. The poll spent its whole budget without a
 * terminal answer, so the buyer may well have paid and the webhook is simply
 * slow. Replaces the inline string that used to stand in for all three of
 * abandoned / failed / genuinely-pending at once (issue #2264, F-2).
 */
export const CHECKOUT_AWAITING_CONFIRMATION_MESSAGE =
  "Paystack hasn't confirmed this payment yet. If you completed it, your tickets will arrive here and by email within a few minutes — don't pay again. If nothing arrives, contact support@usemingla.com.";

// ---------------------------------------------------------------------------
// The CONFIRMATION verdict — the buyer has paid (or may have) and the server
// has answered whether tickets exist.
//
// A THIRD codomain, deliberately kept out of both arrays above and below:
//   • NATIVE_CHECKOUT_MESSAGES' walkers pin the create-refusal wording
//     ("you have not been charged") on every member — the exact clause this
//     verdict must not carry;
//   • NATIVE_PAYSTACK_RETURN_MESSAGES is pinned as the EXACT codomain of
//     `nativePaystackReturnMessage`, and nothing here is returned by it.
// ---------------------------------------------------------------------------

/**
 * A `checkout_unavailable` refusal on the RETURN leg — `ticket-checkout-status`
 * at HTTP 409 (the sale was revoked, or the payment is being reversed), and the
 * same token at HTTP 200 from #2198's verifier, which is reached ONLY on
 * `paid_reversal_pending`: there, the guest definitely paid.
 *
 * So this arm cannot borrow CHECKOUT_UNAVAILABLE_MESSAGE. That sentence ends
 * "You have not been charged", which is true of the CREATE refusal it was
 * written for and false here. It cannot promise a refund either: #2079 makes
 * two of the three server refusals a NON-EXECUTABLE obligation a person
 * resolves, and that resolution may complete the sale instead of reversing it.
 *
 * What is true on every arm: no tickets, nobody should pay again, and a person
 * can reach us. That is all this says — in the same words the buyer web
 * confirmation screen uses.
 */
export const CHECKOUT_TICKETS_NOT_ISSUED_MESSAGE =
  "We couldn't issue your tickets for this sale. If your payment went through, we're sorting it out and will email you — please don't pay again. Contact support@usemingla.com and we'll pick it up from there.";

/**
 * Every confirmation-verdict string, so a test can walk them. A THIRD array,
 * deliberately outside both pinned ones: NATIVE_CHECKOUT_MESSAGES' walkers
 * require "you have not been charged" on every member, and
 * NATIVE_PAYSTACK_RETURN_MESSAGES is pinned as the EXACT codomain of
 * `nativePaystackReturnMessage`, which never returns this.
 */
export const NATIVE_CONFIRMATION_VERDICT_MESSAGES: readonly string[] = [
  CHECKOUT_TICKETS_NOT_ISSUED_MESSAGE,
];

/** Every constant this module owns, in one place, so a test can walk them. */
export const NATIVE_CHECKOUT_MESSAGES: readonly string[] = [
  CHECKOUT_IN_PROGRESS_MESSAGE,
  CHECKOUT_UNAVAILABLE_MESSAGE,
  CHECKOUT_SIGN_IN_MESSAGE,
  CHECKOUT_RESTRICTED_MESSAGE,
  CHECKOUT_UPDATE_APP_MESSAGE,
  CHECKOUT_BOOKINGS_CLOSED_MESSAGE,
  CHECKOUT_DATE_UNAVAILABLE_MESSAGE,
  CHECKOUT_DETAILS_INCOMPLETE_MESSAGE,
  CHECKOUT_INTAKE_REQUIRED_MESSAGE,
  CHECKOUT_INTAKE_STALE_MESSAGE,
  CHECKOUT_ALREADY_RESERVED_MESSAGE,
  CHECKOUT_NO_HANDOFF_MESSAGE,
  CHECKOUT_FAILED_MESSAGE,
  CHECKOUT_BOOKED_START_REQUIRED_MESSAGE,
  CHECKOUT_BOOKED_START_INVALID_MESSAGE,
  CHECKOUT_BOOKED_START_IN_PAST_MESSAGE,
  CHECKOUT_BOOKED_START_OFF_GRID_MESSAGE,
  CHECKOUT_EXTRAS_CHANGED_MESSAGE,
  CHECKOUT_FORM_ANSWERS_REQUIRED_MESSAGE,
  CHECKOUT_FORM_ANSWERS_INVALID_MESSAGE,
  CHECKOUT_FORM_CHANGED_MESSAGE,
  CHECKOUT_FORM_CHECK_FAILED_MESSAGE,
  CHECKOUT_FORM_STASH_FAILED_MESSAGE,
  CHECKOUT_BELOW_PROVIDER_MINIMUM_MESSAGE,
];

/**
 * issue #2264 — the complete codomain of `nativePaystackReturnMessage`, so a
 * test can walk it the way #2229's tests walk NATIVE_CHECKOUT_MESSAGES.
 *
 * CHECKOUT_UNAVAILABLE_MESSAGE appears in BOTH arrays on purpose: it is the
 * `paid_reversal_pending` arm's copy here (#1930 — the sale moved under the
 * charge) and the `checkout_unavailable` create-refusal there. Same sentence,
 * two rails — which is precisely the flaw the flow now routes around; see the
 * note on that table entry.
 */
export const NATIVE_PAYSTACK_RETURN_MESSAGES: readonly string[] = [
  CHECKOUT_ABANDONED_MESSAGE,
  CHECKOUT_PAYMENT_FAILED_MESSAGE,
  CHECKOUT_PAYMENT_MISMATCH_MESSAGE,
  CHECKOUT_UNAVAILABLE_MESSAGE,
  CHECKOUT_AWAITING_CONFIRMATION_MESSAGE,
];

/**
 * The organiser changed the date/occurrence out from under the buyer. The
 * Experience screen re-opens its picker on these (ORCH-1187 FIX-4b) and must
 * branch on the TOKEN — the mapped copy no longer carries it.
 */
const DATE_UNAVAILABLE_TOKENS: ReadonlySet<string> = new Set([
  "event_no_active_dates",
  "occurrence_not_found",
  "occurrence_not_available",
  "ticket_not_valid_on_chosen_days",
  "occurrence_lookup_failed",
  "event_date_lookup_failed",
]);

/** The buyer (or the request built from their input) is malformed. */
const DETAILS_INCOMPLETE_TOKENS: ReadonlySet<string> = new Set([
  "purchase_terms_required",
  "buyer_name_required",
  "buyer_email_invalid",
  "buyer_phone_required",
  "ticket_lines_required",
  "event_id_required",
  "invalid_json",
  "payment_plan_choice_invalid",
  "method_not_allowed",
]);

/** The intake schema moved under the buyer's answers. */
const INTAKE_STALE_TOKENS: ReadonlySet<string> = new Set([
  "intake_schema_stale",
  "intake_schema_lookup_failed",
]);

/**
 * Map a bounded server token + HTTP status to buyer copy.
 *
 * TOTAL by construction: the final `return` is unconditional, so every
 * unlisted token — and every 5xx, whose tokens are all internal plumbing
 * (`payment_intent_create_failed`, `qr_token_pepper_missing`, …) — lands on
 * CHECKOUT_FAILED_MESSAGE rather than reaching a buyer's screen.
 *
 * Status wins over token where the status is the stronger fact (401/403/426):
 * an auth refusal is an auth refusal whatever the body said.
 */
export const nativeCheckoutErrorMessage = (
  token: string | null,
  status: number | null,
): string => {
  if (status === 401) return CHECKOUT_SIGN_IN_MESSAGE;
  if (token === "checkout_restricted" || status === 403) {
    return CHECKOUT_RESTRICTED_MESSAGE;
  }
  if (token === "upgrade_required" || status === 426) {
    return CHECKOUT_UPDATE_APP_MESSAGE;
  }
  if (token === "checkout_in_progress") return CHECKOUT_IN_PROGRESS_MESSAGE;
  if (token === "checkout_unavailable") return CHECKOUT_UNAVAILABLE_MESSAGE;
  if (token === "bookings_closed") return CHECKOUT_BOOKINGS_CLOSED_MESSAGE;
  if (token !== null && DATE_UNAVAILABLE_TOKENS.has(token)) {
    return CHECKOUT_DATE_UNAVAILABLE_MESSAGE;
  }
  if (token !== null && DETAILS_INCOMPLETE_TOKENS.has(token)) {
    return CHECKOUT_DETAILS_INCOMPLETE_MESSAGE;
  }
  if (token === "intake_form_required") return CHECKOUT_INTAKE_REQUIRED_MESSAGE;
  if (token !== null && INTAKE_STALE_TOKENS.has(token)) {
    return CHECKOUT_INTAKE_STALE_MESSAGE;
  }
  if (token === "free_reservation_already_exists") {
    return CHECKOUT_ALREADY_RESERVED_MESSAGE;
  }
  // issue #3645 — refused before any payment existed (422).
  if (token === CHECKOUT_BELOW_PROVIDER_MINIMUM) {
    return CHECKOUT_BELOW_PROVIDER_MINIMUM_MESSAGE;
  }
  if (token !== null && Object.prototype.hasOwnProperty.call(
    BOOKED_START_MESSAGE_BY_TOKEN,
    token,
  )) {
    return BOOKED_START_MESSAGE_BY_TOKEN[token];
  }
  // #4541 R2.10 — the host's questions refused the checkout (4xx, before the
  // catch-all 409 below). A 5xx stays the generic "couldn't start" copy.
  if (status === null || status < 500) {
    if (token === "form_answers_required") return CHECKOUT_FORM_ANSWERS_REQUIRED_MESSAGE;
    if (token === "form_answers_invalid") return CHECKOUT_FORM_ANSWERS_INVALID_MESSAGE;
    if (token === "form_changed") return CHECKOUT_FORM_CHANGED_MESSAGE;
    if (token === "brand_form_check_failed") return CHECKOUT_FORM_CHECK_FAILED_MESSAGE;
    if (token === "brand_form_stash_failed") return CHECKOUT_FORM_STASH_FAILED_MESSAGE;
  }
  // A 409 whose body we could not read still means "the server refused because
  // of the state of this sale", which is the recoverable in-progress case far
  // more often than not. Mirrors the web comment at ticketCheckoutService.ts.
  if (status === 409) return CHECKOUT_IN_PROGRESS_MESSAGE;
  return CHECKOUT_FAILED_MESSAGE;
};

/**
 * issue #2264 — map `ticket-checkout-status`'s TERMINAL token to buyer copy.
 *
 * The native mirror of the web rail's #2198 arm in `paidCheckoutErrorMessage`
 * (`mingla-business/src/services/ticketCheckoutService.ts`). The four codes are
 * the complete terminal set `resolvePaystackTicketReturn` can emit
 * (`supabase/functions/_shared/paystackTicketReturnVerify.ts` — the `abandoned`
 * / `failed` arm and the `amount_mismatch` / `currency_mismatch` /
 * `paid_reversal_pending` arms).
 *
 * TOTAL by the same construction as `nativeCheckoutErrorMessage`: the final
 * return is unconditional. Rule 5 — an unrecognised code, and `null`, degrade
 * to CHECKOUT_AWAITING_CONFIRMATION_MESSAGE, i.e. "we don't know yet". That is
 * the SAFE direction on a money path: a terminal code invented by a future
 * server version must never become a false certainty about the buyer's money.
 *
 * A LOOKUP TABLE rather than an if-chain, deliberately. #2229's adversarial
 * reverse-drift guard reads every double-quoted `[a-z_]` literal in this file
 * and requires it to be a token `ticket-checkout-create` can still emit. These
 * four are emitted by `ticket-checkout-status` instead, so that guard cannot
 * cover them — and must not be made to think it does. The equivalent
 * reverse-drift property for THESE codes is asserted in
 * `__tests__/issue_2264_checkout_outcome_honesty.test.ts` T-2, which derives
 * them from `paystackTicketReturnVerify.ts` — the file that actually mints
 * them — and fails if the server ever drops one of the arms.
 *
 * Invariant: I-PROPOSED-NATIVE-CHECKOUT-ERRORS-TOTAL-MAPPER (extended, not
 * weakened) + I-PROPOSED-CHECKOUT-STATUS-ANSWER-NOT-DISCARDED.
 */
/**
 * PROTOTYPE-LESS ON PURPOSE (#2264 tester P1-1).
 *
 * A plain object literal carries `Object.prototype`, so a lookup keyed on any
 * inherited member name — the stringify one, the ctor one, the value-of one,
 * the dunder-proto one, and four more — resolves to an INHERITED member: a
 * Function or an object, never a string. `?? fallback` cannot catch them,
 * because a Function is neither `null` nor `undefined`. The
 * first draft of this table did exactly that: eight inputs returned a non-string
 * from a function whose declared return type is `string`, on a money path, and
 * downstream that reaches `toastManager.show(...)` and a `<Text>` child, where a
 * Function child renders NOTHING — a buyer on a failed checkout would be told
 * nothing at all.
 *
 * This repo had already been bitten by this class and had already written it
 * down: #2229's tester-adversarial suite carries a test named `prototype keys
 * resolve as data, not as inherited members` whose comment warns that if the
 * token classes are ever refactored from `Set` to plain objects, the ctor key
 * starts resolving to a function and the mapper silently mis-routes. That is
 * precisely the refactor this table performed, one function further down the
 * same file, out of reach of that pin.
 *
 * Two mechanisms, deliberately, because they fail differently:
 *   1. `Object.create(null)` — the table has NO prototype, so no lookup anywhere
 *      can ever inherit. This protects every future call site, not just the one
 *      below.
 *   2. the own-property guard in the mapper — explicit at the point of use, and
 *      survives someone rebuilding the table as a plain literal.
 */
const PAYSTACK_RETURN_MESSAGE_BY_CODE: Readonly<Record<string, string>> =
  Object.assign(Object.create(null) as Record<string, string>, {
    paystack_charge_abandoned: CHECKOUT_ABANDONED_MESSAGE,
    paystack_charge_failed: CHECKOUT_PAYMENT_FAILED_MESSAGE,
    paystack_payment_mismatch: CHECKOUT_PAYMENT_MISMATCH_MESSAGE,
    // #1930 — `paid_reversal_pending`: current-sale truth moved under the charge.
    //
    // #3500 — this entry is NO LONGER REACHED from the CONSUMER return leg. The
    // flow now classifies a `checkout_unavailable` answer as a REFUSAL before it
    // reaches this mapper (`readCheckoutStatusOnce`), because the sentence this
    // resolves to ends "You have not been charged" — true of the create refusal
    // it was written for, and false for the one guest this arm describes, who
    // has paid. It is kept only as this mapper's totality fallback.
    //
    // KNOWN RESIDUE, left deliberately after a scoped correction was authorised
    // and found to be unconfinable. Repointing THIS line is a three-file change,
    // not a one-line one:
    //   1. the business app mirrors this mapper in
    //      `mingla-business/src/payments/nativeCheckoutFlow.native.ts`, with the
    //      same token, the same sentence and the same defect — and, unlike this
    //      app after #3500, it never reads the 409 at all;
    //   2. TA-2 in `issue_2264_return_leg_hostile_inputs.tester_adversarial`
    //      asserts the two apps route all four codes to the SAME constant, so
    //      this one cannot move on its own;
    //   3. its `consumerConstantName` map and the byte-identical CONSTANTS check
    //      in `native_checkout_flow_parity` would both need the new constant,
    //      and the business file would have to keep its now-dead
    //      CHECKOUT_UNAVAILABLE_MESSAGE declared purely to satisfy that check.
    // Fix both apps together, under [TEST-MOD-APPROVED #3500], or not at all.
    checkout_unavailable: CHECKOUT_UNAVAILABLE_MESSAGE,
  });

export const nativePaystackReturnMessage = (code: string | null): string =>
  (code !== null &&
  Object.prototype.hasOwnProperty.call(PAYSTACK_RETURN_MESSAGE_BY_CODE, code)
    ? PAYSTACK_RETURN_MESSAGE_BY_CODE[code]
    : undefined) ?? CHECKOUT_AWAITING_CONFIRMATION_MESSAGE;
