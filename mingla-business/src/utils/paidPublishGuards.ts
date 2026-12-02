/**
 * paidPublishGuards — ORCH-1075 [Paid-publish integrity guards].
 *
 * Single source of truth for the two PUBLISH/EDIT-time rejection reasons the
 * server RPCs raise (Guard A: Stripe readiness; Guard B: past date) and the
 * LOCKED user-facing copy + action they map to (SPEC §3.7). Both publish RPCs
 * (`RAISE EXCEPTION 'reason'` → surfaced on `error.message`) and edit RPCs
 * (`RETURN {ok:false, reason}` → surfaced on `data.reason`) feed through here,
 * so a caller need only pass whichever string it has.
 *
 * Reasons (MUST match the RPC bodies in
 * supabase/migrations/20260911000000_orch_1075_paid_publish_integrity_guards.sql
 * and, for the third reason,
 * supabase/migrations/20270108001014_issue_1014_free_only_publish_currency_relax.sql):
 *   - stripe_charges_disabled → "Finish your payment setup" → route to the
 *     brand's Stripe Connect onboarding (`/brand/{brandId}/payments/onboard`,
 *     the same entry BrandOnboardView uses to reach charges_enabled=true).
 *   - offering_date_past → "Pick a future date" → route to the WHEN/date field.
 *   - event_currency_required (issue #1014) → "Finish your payment setup" →
 *     same payments-onboard route (provider-neutral: it covers Stripe AND the
 *     NG Paystack path per #971). Raised when a MONEY-BEARING transition (any
 *     ticket priced > 0 — online OR door — or money entering a published
 *     free event) hits a brand with no resolvable payout currency.
 *
 * FREE offerings never trigger these reasons (issue #1014: free-only publishes
 * need zero payment setup), so this helper only ever sees them for the money
 * case.
 */

import { draftCurrencyRefusalCopy } from "./draftCurrencyPublishRefusal";
import { reportUserFacingError } from "../diagnostics/userFacingErrorReporter";

export type PaidPublishGuardReason =
  | "stripe_charges_disabled"
  | "offering_date_past"
  | "event_currency_required";

export type PaidPublishGuardAction = "stripe_onboarding" | "edit_date";

/**
 * issue #2333 — `city_required` joins the PROVIDER-NEUTRAL union ONLY. It is
 * deliberately NOT added to `PaidPublishGuardReason` above: that union's whole
 * contract is "money guards", and `city_required` is a location guard. Smuggling
 * it in there would make `detectPaidPublishGuardReason` (used by edit paths that
 * expect a payment problem) start returning a non-payment reason.
 */
export type ProviderNeutralPaidPublishGuardReason =
  | "payment_collection_unavailable"
  | "offering_date_past"
  | "event_currency_required"
  | "city_required";

export type ProviderNeutralPaidPublishGuardAction =
  | "payment_onboarding"
  | "edit_date"
  // issue #2333 — jump to the Where step (wizard index 2).
  | "edit_where";

export interface ProviderNeutralPaidPublishGuardCopy {
  reason: ProviderNeutralPaidPublishGuardReason;
  title: string;
  body: string;
  actionLabel: string;
  action: ProviderNeutralPaidPublishGuardAction;
}

export interface PaidPublishGuardCopy {
  reason: PaidPublishGuardReason;
  /** Locked title (SPEC §3.7). */
  title: string;
  /** Locked body copy in Mingla voice (SPEC §3.7). */
  body: string;
  /** Locked primary action label (SPEC §3.7). */
  actionLabel: string;
  /** Which destination the primary action routes to. */
  action: PaidPublishGuardAction;
}

/** LOCKED copy map (SPEC §3.7). Do not reword without an orchestrator decision. */
const PAID_PUBLISH_GUARD_COPY: Record<
  PaidPublishGuardReason,
  PaidPublishGuardCopy
> = {
  stripe_charges_disabled: {
    reason: "stripe_charges_disabled",
    title: "Finish your payment setup",
    body: "You can't publish a paid listing until your bank payouts are switched on. It takes a couple of minutes.",
    actionLabel: "Finish bank setup",
    action: "stripe_onboarding",
  },
  offering_date_past: {
    reason: "offering_date_past",
    title: "Pick a future date",
    body: "This date has already passed. Choose a date that's still ahead so people can book it.",
    actionLabel: "Edit date",
    action: "edit_date",
  },
  // issue #1014 — LOCKED copy. Do not reword without an orchestrator decision.
  event_currency_required: {
    reason: "event_currency_required",
    title: "Finish your payment setup",
    body: "Paid listings need a payout currency, and that comes from your payment setup. Free listings publish any time.",
    actionLabel: "Set up payments",
    action: "stripe_onboarding",
  },
};

/**
 * Detect an ORCH-1075 paid-publish guard reason from EITHER a publish RPC's
 * raised `error.message` OR an edit RPC's `data.reason`. Returns the matched
 * reason or null. Tolerant of decorated messages (e.g. PostgREST may wrap the
 * raised reason), so we substring-match the known tokens.
 */
export const detectPaidPublishGuardReason = (
  raw: string | null | undefined,
): PaidPublishGuardReason | null => {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (s.length === 0) return null;
  // Exact-first (edit RPC reason), then substring (publish RAISE message).
  if (s === "stripe_charges_disabled" || s.includes("stripe_charges_disabled")) {
    return "stripe_charges_disabled";
  }
  if (s === "offering_date_past" || s.includes("offering_date_past")) {
    return "offering_date_past";
  }
  // issue #1014 — money-bearing transition on a brand with no resolvable
  // payout currency (raised by the publish RPCs + both currency triggers).
  if (s === "event_currency_required" || s.includes("event_currency_required")) {
    return "event_currency_required";
  }
  return null;
};

/** Locked copy for a known reason. */
export const paidPublishGuardCopy = (
  reason: PaidPublishGuardReason,
): PaidPublishGuardCopy => PAID_PUBLISH_GUARD_COPY[reason];

/**
 * Convenience: resolve copy directly from a raw RPC error message / reason
 * string. Returns null when the string is not an ORCH-1075 guard reason (the
 * caller then falls back to its existing generic error mapping).
 */
export const resolvePaidPublishGuardCopy = (
  raw: string | null | undefined,
): PaidPublishGuardCopy | null => {
  const reason = detectPaidPublishGuardReason(raw);
  return reason === null ? null : PAID_PUBLISH_GUARD_COPY[reason];
};

/**
 * #1919 transitional wire adapter for standard event/trip/experience writes.
 * Installed clients still receive `stripe_charges_disabled` until cleanup
 * issue #1922; updated clients immediately collapse both wire inputs into the
 * provider-neutral semantic reason. RSVP, Stay, venue, and checkout retain
 * their existing adapters and are deliberately outside this seam.
 */
export const normalizeProviderNeutralPaidPublishGuardReason = (
  raw: string | null | undefined,
): ProviderNeutralPaidPublishGuardReason | null => {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (s.length === 0) return null;
  // Canonical-first when a decorated message contains both tokens.
  if (s.includes("payment_collection_unavailable")) {
    return "payment_collection_unavailable";
  }
  if (s.includes("stripe_charges_disabled")) {
    return "payment_collection_unavailable";
  }
  if (s.includes("offering_date_past")) return "offering_date_past";
  if (s.includes("event_currency_required")) return "event_currency_required";
  // issue #2333 — `city_required`, raised by business_publish_event_draft and
  // business_patch_event_taxonomy, was the ONE guard nothing here recognised, so it
  // fell through to "Could not save this publish. Try again." for at least two days
  // while a paying customer retried something that could never succeed.
  if (/(?:^|[^a-z0-9_])city_required(?:$|[^a-z0-9_])/.test(s)) {
    return "city_required";
  }
  return null;
};

const PROVIDER_NEUTRAL_PAID_PUBLISH_COPY: Record<
  ProviderNeutralPaidPublishGuardReason,
  ProviderNeutralPaidPublishGuardCopy
> = {
  payment_collection_unavailable: {
    reason: "payment_collection_unavailable",
    title: "Finish your payment setup",
    body: "You can’t publish a paid listing until this brand’s payout account is ready. Finish payment setup, then try again.",
    actionLabel: "Finish payment setup",
    action: "payment_onboarding",
  },
  offering_date_past: {
    reason: "offering_date_past",
    title: PAID_PUBLISH_GUARD_COPY.offering_date_past.title,
    body: PAID_PUBLISH_GUARD_COPY.offering_date_past.body,
    actionLabel: PAID_PUBLISH_GUARD_COPY.offering_date_past.actionLabel,
    action: "edit_date",
  },
  event_currency_required: {
    reason: "event_currency_required",
    title: PAID_PUBLISH_GUARD_COPY.event_currency_required.title,
    body: PAID_PUBLISH_GUARD_COPY.event_currency_required.body,
    actionLabel: PAID_PUBLISH_GUARD_COPY.event_currency_required.actionLabel,
    action: "payment_onboarding",
  },
  // issue #2333 — LOCKED copy (SPEC §4 S4a). Do not reword without an orchestrator
  // decision.
  //
  // WHY THIS POINTS AT AN ADDRESS FIELD, which reads oddly next to the rest of #2333:
  // after migration 20270427002333 an ONLINE host can no longer reach `city_required`
  // at all — the server stopped asking. The remaining producer of this guard is the
  // in_person/hybrid host who FREE-TYPED an address instead of picking a Google Places
  // suggestion, which leaves `city` null (validateWhere's own ORCH-0824 arm says the
  // same thing). For that host the address field IS rendered, so the copy is true and
  // the jump lands somewhere they can act. It also covers the window where an
  // un-updated client meets an un-migrated server.
  city_required: {
    reason: "city_required",
    title: "Add where it's happening",
    body: "We need a city or a venue address before this can go live. Open the Where step and pick the address from the suggestions.",
    actionLabel: "Open Where step",
    action: "edit_where",
  },
};

export const resolveProviderNeutralPaidPublishGuardCopy = (
  raw: string | null | undefined,
): ProviderNeutralPaidPublishGuardCopy | null => {
  const reason = normalizeProviderNeutralPaidPublishGuardReason(raw);
  return reason === null ? null : PROVIDER_NEUTRAL_PAID_PUBLISH_COPY[reason];
};

/**
 * Issue #3645 — the server's rule for "this paid price is a price": it rounds
 * to at least one minor unit (business_publish_event_draft and
 * biz_publish_experience compare round(price * 100) with 0). The wizards use
 * this so they refuse exactly what the server refuses.
 */
export const paidPriceHasMinorUnits = (major: number | null | undefined): boolean =>
  typeof major === "number" && Number.isFinite(major) && Math.round(major * 100) > 0;

/** Issue #3645 — words for the server's paid_ticket_price_required refusal. */
export const PAID_TICKET_PRICE_REQUIRED_COPY =
  "A paid ticket needs a price. Set a price on each paid ticket, or mark it free.";

/**
 * issue #2333 S4b — the LAST-RESORT copy for a server guard NOTHING above
 * recognises. Pinned by DRAFT invariant
 * I-2333-UNMAPPED-SERVER-GUARD-NEVER-INVITES-RETRY.
 *
 * THE CLASS BUG THIS REPLACES: every publish path degraded an unknown typed guard to
 * "Could not save this publish. Try again." `city_required` was live and unpublishable
 * for at least two days while the app told a paying customer to retry something that
 * could never succeed. Every future typed server guard is a silent dead end by default
 * until this is structural — so it lives here, in one tested place, not inline in a
 * component's catch block.
 *
 * Three hard requirements, all exercised by the sibling tests:
 *  1. It must NOT invite a retry. Neither branch contains the word "Try again".
 *  2. It must be safe for an ARBITRARY server string. `error.message` can be a
 *     PostgREST envelope, a constraint name, a 4 KB stack fragment, or markup. Only a
 *     string that is ALREADY a bare snake_case guard token is ever echoed; anything
 *     else is described, never quoted. That is why the shape test is anchored
 *     (`^…$`) rather than a substring search.
 *  3. It must leave a trace an engineer can act on — hence the unconditional
 *     `console.error`, which is inside this function so it cannot be forgotten at a
 *     call site.
 */
/**
 * #4490 fix 3 (N101) — the event takes its venue space and that space is
 * already hired or blocked while it runs (`event_space_taken`, raised when the
 * event goes live or its place changes). Plain words and a way forward: the
 * Where step, where the host picks another space or lets it stay open.
 */
export const EVENT_SPACE_TAKEN_COPY =
  "That space is already hired or blocked then. Pick another space, or let it stay open to others.";

export const isEventSpaceTakenRefusal = (raw: string | null | undefined): boolean =>
  typeof raw === "string" && /(?:^|[^a-z0-9_])event_space_taken(?:$|[^a-z0-9_])/.test(raw);

const UNMAPPED_GUARD_TOKEN_SHAPE = /^[a-z][a-z0-9_]{2,63}$/;

// ---------------------------------------------------------------------------
// issue #4677 A/B — the ONE wording owner for user-facing errors.
//
// Hosts never see a server code. A known code gets its sentence; a human
// sentence a service already wrote passes through; anything else (a code
// nobody mapped, a Postgres or PostgREST message or error object, JSON, a
// stack fragment) gets the caller's plain fallback plus "We've told the team"
// and a short reference the host can quote. That reference is reported
// (Sentry + the report_app_error RPC, through the reporter the app installs at
// its root) so the team can find it. The reference is shown even when the
// report fails.
//
// #4677 P1-1 — only this small synchronous shim is in the boot payload. The
// code → sentence table and the error readers live in ./userFacingErrorWording,
// loaded by the ONE `import()` below as soon as this module is evaluated (long
// before any server answer can fail). Until it has arrived, an error shows the
// plain fallback + reference, and its report waits for the table so it still
// carries the right code. Jest loads it synchronously (no web chunks there).
// ---------------------------------------------------------------------------

type UserFacingErrorWording = typeof import("./userFacingErrorWording");

let wording: UserFacingErrorWording | null = null;
let wordingLoad: Promise<UserFacingErrorWording | null> | null = null;

/** Starts (or joins) loading the wording table; resolves null if it failed. */
export const loadUserFacingErrorWording = (): Promise<UserFacingErrorWording | null> => {
  if (wording !== null) return Promise.resolve(wording);
  if (wordingLoad !== null) return wordingLoad;
  if (process.env.NODE_ENV === "test") {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    wording = require("./userFacingErrorWording") as UserFacingErrorWording;
    return Promise.resolve(wording);
  }
  wordingLoad = import("./userFacingErrorWording").then(
    (m) => (wording = m),
    () => {
      wordingLoad = null; // try again on the next error
      return null;
    },
  );
  return wordingLoad;
};

const wordingNow = (): UserFacingErrorWording | null => {
  if (wording === null) void loadUserFacingErrorWording();
  return wording;
};

/** Test seam: forget the loaded table; `pending` stands in for a load in flight. */
export const __resetUserFacingErrorWordingForTest = (
  pending?: Promise<UserFacingErrorWording>,
): void => {
  wording = null;
  wordingLoad = pending === undefined ? null : pending.then((m) => (wording = m));
};

/** Report names: lower-case words joined by "_" (never ":"; the server key joins on it). */
const reportToken = (value: string): string =>
  value.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64) ||
  "unknown";

const loggedReferences = new Set<string>();

const REFERENCE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
let referenceCounter = 0;

/** A 6-character reference a host can read out (no 0/O, 1/I/L). */
export const newErrorReference = (): string => {
  let bytes: Uint8Array | null = null;
  try {
    // Lazy: keeps lib/secureId out of this pure module's import graph.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { secureRandomBytes } = require("../lib/secureId") as typeof import("../lib/secureId");
    bytes = secureRandomBytes(6);
  } catch {
    bytes = null;
  }
  let out = "";
  if (bytes !== null) {
    for (const byte of bytes) out += REFERENCE_ALPHABET[byte % REFERENCE_ALPHABET.length];
    return out;
  }
  // No secure source: still unique enough to quote (time + a counter).
  referenceCounter = (referenceCounter + 1) % 997;
  let n = Date.now() * 997 + referenceCounter;
  for (let i = 0; i < 6; i++) {
    out = REFERENCE_ALPHABET[n % REFERENCE_ALPHABET.length] + out;
    n = Math.floor(n / REFERENCE_ALPHABET.length);
  }
  return out;
};

/** "We've told the team. Reference ABC123." */
const toldTheTeamLine = (reference: string): string =>
  `We've told the team. Reference ${reference}.`;

/**
 * The same error object (or the same text within a few minutes) shown again
 * on the same screen, e.g. a re-render of an error state, keeps its reference
 * and is reported once, not once per render.
 */
const referenceByCause = new WeakMap<object, Map<string, string>>();
const referenceByText = new Map<string, { reference: string; at: number }>();

const referenceFor = (cause: unknown, screen: string): string => {
  if (cause !== null && typeof cause === "object") {
    let byScreen = referenceByCause.get(cause);
    if (byScreen === undefined) referenceByCause.set(cause, (byScreen = new Map()));
    let reference = byScreen.get(screen);
    if (reference === undefined) byScreen.set(screen, (reference = newErrorReference()));
    return reference;
  }
  const key = `${screen}|${String(cause)}`;
  const now = Date.now();
  const hit = referenceByText.get(key);
  if (hit !== undefined && now - hit.at < 300_000) return hit.reference;
  const reference = newErrorReference();
  referenceByText.set(key, { reference, at: now });
  if (referenceByText.size > 100) referenceByText.delete(referenceByText.keys().next().value!);
  return reference;
};

/**
 * The plain fallback for an error nothing explains: the caller's sentence,
 * "We've told the team", and a reference. Reports the code (never the text).
 */
export const describeReportedError = (input: {
  cause: unknown;
  screen: string;
  fallback: string;
  code?: string;
  /** The caller already logged the raw value (the #2333 guard log). */
  alreadyLogged?: boolean;
}): string => {
  const screen = reportToken(input.screen);
  const reference = referenceFor(input.cause, screen);
  // A bare guard token is its own code (no need to wait for the table).
  const givenCode =
    input.code ??
    (typeof input.cause === "string" && UNMAPPED_GUARD_TOKEN_SHAPE.test(input.cause)
      ? input.cause
      : undefined);
  if (!loggedReferences.has(reference)) {
    loggedReferences.add(reference);
    if (loggedReferences.size > 200) loggedReferences.delete(loggedReferences.values().next().value!);
    const send = (w: UserFacingErrorWording | null): void => {
      try {
        const code = reportToken(givenCode ?? w?.userFacingErrorCode(input.cause) ?? "unrecognised_error");
        if (input.alreadyLogged !== true) {
          console.error(`[#4677] user-facing error on ${screen}: ${code} (${reference})`);
        }
        reportUserFacingError({ reference, code, screen });
      } catch {
        // Reporting must never change what the host sees.
      }
    };
    const w = wordingNow();
    if (w !== null || givenCode !== undefined) send(w);
    else void loadUserFacingErrorWording().then(send);
  }
  const fallback = input.fallback.trim();
  return `${fallback.length > 0 ? fallback : "Something went wrong."} ${toldTheTeamLine(reference)}`;
};

/**
 * issue #4677 A — route EVERY error a host sees through here (strings, Errors
 * and Supabase / PostgREST error objects alike).
 *  - a known code (whole token, in the message, details or hint) → its sentence;
 *  - a sentence a service already wrote for people → as is;
 *  - anything else → `fallback` + "We've told the team. Reference X." (reported).
 */
export const describeUserFacingError = (
  cause: unknown,
  opts: { screen: string; fallback: string },
): string =>
  wordingNow()?.explainedErrorText(cause) ??
  describeReportedError({ cause, screen: opts.screen, fallback: opts.fallback });

// Start loading the table now, long before any server answer can fail.
if (process.env.NODE_ENV !== "test") void loadUserFacingErrorWording();

export const describeUnmappedPublishGuard = (
  raw: string | null | undefined,
  screen = "offering_publish",
): string => {
  const s = typeof raw === "string" ? raw.trim() : "";
  // Issue #3645 — the draft is priced in a currency its brand no longer sells
  // in. These two codes have plain words of their own.
  const currencyCopy = draftCurrencyRefusalCopy(s);
  if (currencyCopy !== null) return currencyCopy;
  // Issue #3645 — the server refuses a paid ticket with no price (or one that
  // rounds to 0). The wizard's own check normally stops this first.
  if (/(?:^|[^a-z0-9_])paid_ticket_price_required(?:$|[^a-z0-9_])/.test(s)) {
    return PAID_TICKET_PRICE_REQUIRED_COPY;
  }
  if (isEventSpaceTakenRefusal(s)) return EVENT_SPACE_TAKEN_COPY;
  // Requirement 3 — always logged, before anything is shown.
  console.error("[#2333] unmapped publish guard", s);
  // #4677 — never a code on screen: plain words, "We've told the team" and a
  // reference; the code goes to reporting.
  return describeReportedError({
    cause: s,
    screen,
    fallback: "We couldn't publish this yet. Nothing was lost — your draft is saved.",
    alreadyLogged: true,
  });
};

/**
 * #2333 edit-context sibling of describeUnmappedPublishGuard.
 *
 * A published-event edit has no draft-preservation contract, so its terminal
 * fallback must describe the operation that actually failed and must not borrow
 * publish/draft claims. The same untrusted-input and engineer-visible logging
 * rules apply. #4677: no code on screen; reported with a reference.
 */
export const describeUnmappedEditGuard = (
  raw: string | null | undefined,
  screen = "event_live_edit",
): string => {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (isEventSpaceTakenRefusal(s)) return EVENT_SPACE_TAKEN_COPY;
  console.error("[#2333] unmapped edit guard", s);
  return describeReportedError({
    cause: s,
    screen,
    fallback:
      "We couldn't save your changes. Your published event was not changed, and your edits are still here.",
    alreadyLogged: true,
  });
};

/**
 * The canonical Stripe Connect onboarding route for a brand — the same entry
 * BrandOnboardView ("Set up payments") drives the brand to so its
 * charges_enabled flips true. Used by the `stripe_onboarding` action.
 */
export const brandStripeOnboardingRoute = (brandId: string): string =>
  `/brand/${brandId}/payments/onboard`;

/** #1919 provider-neutral name for the existing Payments onboarding route. */
export const brandPaymentOnboardingRoute = (brandId: string): string =>
  `/brand/${brandId}/payments/onboard`;

/**
 * Issue #3645 — the Organiser Terms refusal, and the `accept_terms` action.
 *
 * A paid publish by a member who has not accepted the current Organiser Terms
 * is refused by the server with `mingla_tos_not_accepted` (events, trips,
 * experiences and stays). It is not a payment-setup problem and not a date
 * problem, so it is NOT folded into the two unions above: every existing
 * `switch` on their actions stays exhaustive. A publish surface asks
 * `resolveOrganiserTermsRefusalCopy` FIRST; on a match it opens the acceptance
 * sheet (`useOrganiserTermsPublishGate().acceptTermsAfterServerRefusal`) and the
 * refused publish resumes once the terms are accepted. The server code itself is
 * never shown.
 */
export const ORGANISER_TERMS_REFUSAL_CODE = "mingla_tos_not_accepted" as const;

export type PublishRefusalAction =
  | ProviderNeutralPaidPublishGuardAction
  | "accept_terms";

export interface OrganiserTermsRefusalCopy {
  reason: "organiser_terms_required";
  title: string;
  body: string;
  actionLabel: string;
  action: Extract<PublishRefusalAction, "accept_terms">;
}

export const ORGANISER_TERMS_REFUSAL_COPY: OrganiserTermsRefusalCopy = {
  reason: "organiser_terms_required",
  title: "Accept the Organiser Terms",
  body: "Accept the Organiser Terms to publish a paid listing. Your draft is saved.",
  actionLabel: "Review and accept",
  action: "accept_terms",
};

/**
 * Shown when the server keeps asking for the terms although this account
 * already reads as having accepted them, so the sheet has nothing to offer.
 * It does not invite a retry and does not show a code.
 */
export const ORGANISER_TERMS_UNCONFIRMED_COPY =
  "We couldn't confirm your Organiser Terms, so this wasn't published. Your draft is saved. Contact support@usemingla.com and we'll sort it out.";

/**
 * Shown when the server asked for the terms and acceptance could not be read
 * (offline, or the read failed). Nothing was published and nothing is retried
 * automatically; pressing Publish again is the host's choice.
 */
export const ORGANISER_TERMS_UNREADABLE_COPY =
  "We couldn't check your Organiser Terms just now, so this wasn't published. Your draft is saved. Check your connection, then press Publish again.";

/**
 * #4677 A — the live-edit versions: nothing was published or lost; the host's
 * edits are still on screen.
 */
const ORGANISER_TERMS_UNCONFIRMED_EDIT_COPY =
  "We couldn't confirm your Organiser Terms, so your changes weren't saved. Your edits are still here. Contact support@usemingla.com and we'll sort it out.";
const ORGANISER_TERMS_UNREADABLE_EDIT_COPY =
  "We couldn't check your Organiser Terms just now, so your changes weren't saved. Your edits are still here. Check your connection, then press Save changes again.";

export const organiserTermsUnresolvedEditCopy = (
  reason: "already_accepted" | "unreadable" | "unavailable",
): string =>
  reason === "unreadable"
    ? ORGANISER_TERMS_UNREADABLE_EDIT_COPY
    : ORGANISER_TERMS_UNCONFIRMED_EDIT_COPY;

/** #4677 A — the Organiser Terms sheet's words on a live-edit save. */
export const organiserTermsLiveEditSheetCopy = (
  brandName: string | null | undefined,
): { title: string; subtitle: string; ctaLabel: string; dismissLabel: string } => ({
  title: "Accept the Organiser Terms to sell tickets",
  subtitle:
    typeof brandName === "string" && brandName.trim().length > 0
      ? `This is your first paid ticket for ${brandName.trim()}. Accept once and we'll save your changes.`
      : "This is your first paid ticket. Accept once and we'll save your changes.",
  ctaLabel: "Accept and save",
  dismissLabel: "Not now",
});

/**
 * #4677 A — true when a live edit turns a listing with no money into one that
 * takes money (the first paid ticket). The live-edit screens ask for the
 * Organiser Terms before saving in exactly this case; a server refusal on any
 * other save is still caught and opens the same sheet.
 */
export const liveEditAddsFirstPaid = (wasPaid: boolean, isPaidNow: boolean): boolean =>
  isPaidNow && !wasPaid;

/** The sentence for each way a server terms refusal can be left unresolved. */
export const organiserTermsUnresolvedCopy = (
  reason: "already_accepted" | "unreadable" | "unavailable",
): string =>
  reason === "unreadable"
    ? ORGANISER_TERMS_UNREADABLE_COPY
    : ORGANISER_TERMS_UNCONFIRMED_COPY;

/**
 * True when a raw server message (a publish RPC's `error.message`, or the code a
 * Stay publish answers with) is the Organiser Terms refusal. The token is
 * matched whole, so a longer token that merely contains it does not count.
 */
export const isOrganiserTermsRefusalMessage = (raw: unknown): boolean =>
  // #4677 P2-1: a Supabase / PostgREST error object is read too (message,
  // details, hint), so a raw `error` opens the sheet like its message would.
  (typeof raw === "string"
    ? [raw]
    : raw !== null && typeof raw === "object"
      ? [(raw as Record<string, unknown>).message, (raw as Record<string, unknown>).details, (raw as Record<string, unknown>).hint]
      : []
  ).some(
    (t) => typeof t === "string" && /(?:^|[^a-z0-9_])mingla_tos_not_accepted(?:$|[^a-z0-9_])/.test(t),
  );

/** The acceptance copy for a raw server message, or null when it is not this refusal. */
export const resolveOrganiserTermsRefusalCopy = (
  raw: unknown,
): OrganiserTermsRefusalCopy | null =>
  isOrganiserTermsRefusalMessage(raw) ? ORGANISER_TERMS_REFUSAL_COPY : null;

/**
 * The server's test for "this event publish carries money", mirrored: ANY
 * ticket priced above zero, online or door, whatever its free flag says
 * (`business_publish_event_draft` rounds price x 100 and ignores `isFree`).
 * The event creator asks for the Organiser Terms in exactly these cases, so the
 * app and the server never disagree about who must accept.
 */
export const eventPublishCarriesMoney = (
  tickets: readonly { priceGbp: number | null | undefined }[],
): boolean =>
  tickets.some((ticket) => {
    const price = ticket.priceGbp;
    return typeof price === "number" && Number.isFinite(price) && Math.round(price * 100) > 0;
  });
