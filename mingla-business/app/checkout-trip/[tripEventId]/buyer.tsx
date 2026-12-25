/**
 * Trip Buyer Details screen. ORCH-0876 [Trip CRUD + Purchase Flow
 * Completion] — mirror of `app/checkout/[eventId]/buyer.tsx` for trips.
 *
 * Route: /checkout-trip/{tripEventId}/buyer
 *
 * Buyer types name + email + required phone + marketing opt-in. Validation
 * runs inline on each field. Continue button disabled until name + email
 * pass validation.
 *
 * On Continue:
 *   - Free order (totals.total === 0) → create server order/tickets and route
 *     to /confirm after durable sales rows exist.
 *   - Paid order → router.push to /checkout-trip/{tripEventId}/payment.
 *
 * Keyboard handling + form structure are 1:1 with event-side buyer.tsx:
 * focused-field scroll delegated to SmartScrollView (DERIVED bottom offset);
 * ORCH-1252 removed the manual double-adjust listener/padding/scroll.
 * Trip-specific swaps: usePublicEventById → usePublicTripById; route
 * literals → /checkout-trip/; event → trip variable name; copy "ticket" →
 * "spot" where buyer-facing.
 *
 * The underlying `biz_ticket_checkout_create_session` RPC accepts the
 * trip's event-row-id as eventId — Tr3 [ORCH-0869] branches on
 * v_event.event_type='trip' server-side. Service `createTicketCheckout`
 * is event_type-agnostic.
 *
 * Per SPEC_ORCH-0876_V2_FULL_PARITY §8.3.
 */

// orch-strict-grep-allow safearea-on-fullscreen-routes — design-intent full-bleed checkout header mirror of /checkout/[eventId]/buyer.tsx; insets.bottom IS applied (bottom dock) for home-indicator clearance; the top status-bar overlap with back arrow / "Your details" header / "2 OF 3" pill is the intended banner-style buyer aesthetic.

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";

// ORCH-1252 — keyboard-driven focused-field scroll is delegated entirely to
// SmartScrollView (native = react-native-keyboard-controller's
// KeyboardAwareScrollView at the wrapper's DERIVED DEFAULT_BOTTOM_OFFSET;
// web = plain RN ScrollView). The
// prior manual keyboard listener + dynamic padding + programmatic scroll
// DOUBLE-adjusted on top of the library's auto-scroll, overshooting the field
// off the top of the screen. useKeyboardIsVisible supplies the minimal
// keyboard-visible boolean retained ONLY to hide the sticky bottom bar
// (returns false on web — no-op there, matching prior web behavior).
//
// #1834 [keyboard-blocks-bank-field] — that offset was documented here as a
// flat `bottomOffset=54` until it was measured on glass. It is now DERIVED in
// src/wrappers/SmartScrollView.native.tsx from three named terms:
//   DONE_BAR_OCCUPIED (KEYBOARD_TOOLBAR_HEIGHT - the library's OPENED_OFFSET —
//   53 on iOS 26+, 42 elsewhere) + INPUT_CHROME_BELOW_TEXT_FRAME (iOS 13.5 /
//   Android 3.16, measured) + MIN_VISIBLE_CLEARANCE (12)
//   => 78.5 iOS 26+ / 67.5 iOS <26 / 57.16 Android.
// 54 budgeted 1pt of visible clearance on iOS 26+, not 12, which put the
// focused field BEHIND the Done bar. Read the wrapper; never re-type a total.
import { ScrollView } from "../../../src/wrappers/SmartScrollView";
import { useKeyboardIsVisible } from "../../../src/wrappers/useKeyboardIsVisible";

import { radius as radiusTokens, space } from "../../../src/constants/designSystem";
import { checkoutStyles, color, materials } from "../../../src/components/checkout/checkoutTheme";
import { usePublicTripById } from "../../../src/hooks/usePublicTripById";
import { useTripIntakeSchemasByEvent } from "../../../src/hooks/useIntakeSchema";
import { formatCurrency } from "../../../src/utils/currency";
import { phoneStartCountryForCurrency } from "../../../src/utils/phoneStartCountryForCurrency";
import { isValidE164, composeE164 } from "../../../src/utils/phone";
// issue #2337 — the trip rail's FREE branch used to render `error.message`
// straight to the guest, so a handled 409 arrived as the literal transport
// string "Edge Function returned a non-2xx status code" (the #2136 defect, still
// live on this route) and a resubmit of a completed free reservation — which
// this rail cannot prove possession for, because it forwards no buyer status
// token — arrived as exactly that. Same mapper as the event rail; no second
// decision path.
import {
  createTicketCheckout,
  FREE_CHECKOUT_ALREADY_RESERVED_MESSAGE,
  freeCheckoutErrorMessage,
  isFreeReservationAlreadyExists,
} from "../../../src/services/ticketCheckoutService";
import { recordConsent } from "../../../src/services/consentService";
import {
  CHECKOUT_MARKETING_NOTICE,
  PURCHASE_PRIVACY_URL,
  PURCHASE_TERMS_DISCLOSURE_TEXT,
  PURCHASE_TERMS_DISCLOSURE_VERSION,
  PURCHASE_TERMS_LABEL_JOINER,
  PURCHASE_TERMS_LABEL_PREFIX,
  PURCHASE_TERMS_LABEL_PRIVACY,
  PURCHASE_TERMS_LABEL_SUFFIX,
  PURCHASE_TERMS_LABEL_TERMS,
  PURCHASE_TERMS_URL,
} from "../../../src/constants/purchaseTermsDisclosure";
import { BUYER_CLAIM_COPY } from "../../../src/constants/buyerClaimCopy";
import { supabase } from "../../../src/services/supabase";

import { Button } from "../../../src/components/ui/Button";
import { GlassCard } from "../../../src/components/ui/GlassCard";
import { Icon } from "../../../src/components/ui/Icon";
import { Input } from "../../../src/components/ui/Input";
import { FieldErrorLine } from "../../../src/components/checkout/FieldErrorLine";
import {
  quoteTotalA11yLabel,
  quoteTotalText,
  QUOTE_NOTICE_ROOM,
  useQuoteFailureNoticeWanted,
  useSteadyQuote,
} from "../../../src/components/checkout/useSteadyQuote";
// issue #4934 — STATIC on purpose: the notice is what an offline buyer sees,
// so it can never depend on fetching a chunk (a lazy chunk failed offline).
import QuoteFailureNotice from "../../../src/components/checkout/QuoteFailureNotice";
import { useRevealedFieldErrors } from "../../../src/hooks/useRevealedFieldErrors";

import {
  useCart,
  useCartQuoteTotals,
} from "../../../src/components/checkout/CartContext";
import { CheckoutOfferingStrip } from "../../../src/components/checkout/CheckoutOfferingStrip";
import { useCheckoutWideLayout } from "../../../src/components/checkout/CheckoutOrderSummary";
import { formatTripCalendarRange } from "../../../src/utils/tripCalendarDates";
import { CheckoutHeader } from "../../../src/components/checkout/CheckoutHeader";
import {
  isContinueDisabled,
  shouldRetryQuoteOnDisabledTap,
  shouldShowConsentHintOnDisabledTap,
} from "../../../src/components/checkout/checkoutConsentGate";
import { tripFunnelTotalSteps } from "./tripFunnelSteps";
// issue #3351 [free trip intake loop] — the SINGLE owner of what comes next.
// This screen holds no predicate of its own over the intake schema query: it
// asks `tripIntakeState` for the facts and `nextTripCheckoutStep` for the
// decision. The old local `hasAnyIntakeSchema` tested intake PRESENCE, which is
// unchanged by answering the form, so a free trip with any question bounced
// between this screen and /intake forever and made zero reservation requests.
import {
  nextTripCheckoutStep,
  tripCounterShape,
  tripIntakeFormDataArray,
  tripIntakeState,
  type TripIntakeState,
} from "./tripCheckoutStepOrder";

import {
  PhoneInput,
  COUNTRIES,
  getCountryByCode,
  type PhoneInputTheme,
} from "@mingla/phone-input";

const TicketQuoteSummary = React.lazy(() =>
  import("../../../src/components/checkout/TicketQuoteSummary").then(
    (module) => ({ default: module.TicketQuoteSummary }),
  ),
);

// #4420 — read per render: the tokens follow the host palette.
const publicBuyerPhoneTheme = (): PhoneInputTheme => ({
  backgroundPrimary: color.canvas,
  textPrimary: color.text1,
  textTertiary: color.text3,
  borderDefault: color.lineStrong,
  borderFocused: color.accent,
  borderError: color.errorLine,
  searchBackground: color.fill.tile,
  rowPressedBackground: color.fill.inset,
  divider: color.fill.pressed,
  accessoryBackground: materials.pane.solidFill,
  accessoryBorder: color.line,
  accent: color.accent,
  errorText: color.errorText,
});

const resolveInitialCountry = (
  existingFullE164: string,
  brandCountry: string | null,
): string => {
  if (existingFullE164.length > 0) {
    const found = [...COUNTRIES]
      .sort((a, b) => b.dialCode.length - a.dialCode.length)
      .find((c) => existingFullE164.startsWith(c.dialCode));
    if (found) return found.code;
  }
  // issue #3380 — the event's own country beats the visitor's locale: a naira
  // event opens on +234 even on a phone set to US English.
  if (brandCountry !== null && COUNTRIES.some((c) => c.code === brandCountry)) {
    return brandCountry;
  }
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale;
    const region = locale.split("-")[1]?.toUpperCase();
    if (region && COUNTRIES.some((c) => c.code === region)) return region;
  } catch {
    // Intl unavailable — fall through.
  }
  return "GB";
};

const splitExistingPhone = (
  existingFullE164: string,
  countryCode: string,
): string => {
  const country = getCountryByCode(countryCode);
  if (!country) return "";
  if (existingFullE164.startsWith(country.dialCode)) {
    return existingFullE164.slice(country.dialCode.length);
  }
  return "";
};

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NAME_MIN_CHARS = 2;

/**
 * issue #3351 [free trip intake loop] — the honest sentence for a schema read
 * that FAILED (after React Query's two retries, so this includes a terminal
 * permission denial). A failed read cannot tell us whether the organiser asks
 * any questions, so the rail fails CLOSED: before this, an unresolved query
 * made the old presence predicate `false`, and a free trip with a required form
 * would have submitted with NO answers and taken the server's 400.
 *
 * This lives here, not in `checkoutErrorCopy.ts`: it describes a client-side
 * read failure, not one of the server's bounded refusal tokens.
 */
/**
 * issue #3351 P2-2 — the primary control is correctly disabled while the intake
 * schema read is in flight, and a control that does nothing without saying why
 * is the dead-tap pattern the Constitution's rule 1 exists to stop. Same voice
 * as the failure sentence below; it makes no claim that anything is held.
 */
const INTAKE_SCHEMA_LOADING_MESSAGE =
  "Checking whether the organiser has any questions for you. Nothing is reserved yet.";

const INTAKE_SCHEMA_UNAVAILABLE_MESSAGE =
  "We could not load this trip's questions, so we cannot hold your spot yet. Go back and reopen this trip to try again — nothing was reserved.";

interface ValidationState {
  nameError: string | null;
  emailError: string | null;
  phoneError: string | null;
  isValid: boolean;
}

const validate = (
  name: string,
  email: string,
  phone: string,
  showErrors: boolean,
): ValidationState => {
  const nameTrim = name.trim();
  const emailTrim = email.trim();
  const phoneTrim = phone.trim();

  const nameValid = nameTrim.length >= NAME_MIN_CHARS;
  const emailValid = EMAIL_REGEX.test(emailTrim);
  const phoneValid = isValidE164(phoneTrim);

  return {
    nameError: showErrors && !nameValid ? "Please enter your full name" : null,
    emailError: showErrors && !emailValid ? "Enter a valid email" : null,
    phoneError:
      showErrors && !phoneValid ? "Enter a valid mobile number" : null,
    isValid: nameValid && emailValid && phoneValid,
  };
};

export default function CheckoutTripBuyerScreen(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{ tripEventId: string }>();
  const tripEventId =
    typeof params.tripEventId === "string" ? params.tripEventId : null;

  const publicTripQuery = usePublicTripById(tripEventId);
  const trip = publicTripQuery.data?.trip ?? null;
  const stripWide = useCheckoutWideLayout();
  // issue #3351 — `intakeFormData` is read here for the first time. Without it
  // this screen could not tell "the organiser asks questions" from "the
  // traveller has answered them", which is the whole defect.
  const {
    lines,
    buyer,
    discountCode,
    quote,
    quoteStatus,
    intakeFormData,
    intakeUploadSessionId,
    setBuyer,
    // issue #4934 — Try again on a captured tap; the contact the quote sends.
    retryQuote,
    commitQuoteContact,
    recordResult,
    checkoutAttemptIdFor,
  } = useCart();
  const totals = useCartQuoteTotals();
  const summaryQuote = useSteadyQuote(quote, quoteStatus);
  const quoteNoticeWanted = useQuoteFailureNoticeWanted();

  const dueTodayCents =
    quote !== null && quote.dueTodayNetCents !== quote.netSubtotalCents
      ? quote.dueTodayNetCents
      : null;

  // ORCH-0880 [Tr5 Traveler Intake Forms] — fetch per-tier intake schemas to
  // decide whether to route Continue → /intake (before /payment) when any
  // cart tier has a schema with ≥1 question. Buyer-anon route per
  // `feedback_anon_buyer_routes.md` — query uses the anon-tolerant
  // `trip_intake_schemas_anon_select` RLS policy from Phase 1 migration §3.
  const intakeSchemasQuery = useTripIntakeSchemasByEvent(tripEventId ?? "", {
    enabled: tripEventId !== null,
  });
  // issue #3351 — the ONE predicate over the schema query on this screen. It
  // reports whether the read has settled, whether any cart tier carries
  // questions, and whether every such tier has a cart-committed answer set at
  // that tier's CURRENT schema_version_id.
  const intakeState = useMemo<TripIntakeState>(
    () =>
      tripIntakeState({
        lines,
        schemas: intakeSchemasQuery.data,
        committed: intakeFormData,
      }),
    [intakeSchemasQuery.data, lines, intakeFormData],
  );

  // issue #3351 — ONE decision, read by the primary control's label, by its
  // disabled state, and by `handleContinue`, so the three can never disagree.
  const detailsDecision = useMemo(
    () =>
      nextTripCheckoutStep("details", {
        isFree: totals.isFree,
        ...intakeState,
      }),
    [totals.isFree, intakeState],
  );

  // ORCH-1178 — the cart step ALWAYS shows now, so the funnel is index → buyer
  // → [intake] → [payment]. (Supersedes the ORCH-1176 bookableTierCount-derived
  // 2|3, which collapsed the single-tier trip to 2 — that collapse is gone.)
  // issue #3351 — the total is now `isFree`-aware: a FREE cart never reaches the
  // payment step, so free+intake is 3 and free+no-intake is 2. Derived from the
  // same `hasIntake` fact the routing turns on, so the counter and the routing
  // can never disagree, and the denominator never moves mid-flow because it does
  // not read `intakeComplete`.
  // issue #3351 P2-1 — the counter reads the FAIL-CLOSED shape, never the raw
  // facts: an unsettled schema read must not shrink the total on a trip that
  // does ask questions. `handleContinue` still reads the raw `intakeState`,
  // because navigation must WAIT for the truth rather than assume it.
  const counterShape = tripCounterShape({
    cartIsFree: totals.isFree,
    cartIsEmpty: totals.isEmpty,
    tiers: trip?.pricingTiers,
    intake: intakeState,
  });
  const totalSteps = tripFunnelTotalSteps(counterShape);
  const [submitting, setSubmitting] = useState<boolean>(false);
  // issue #2689 — synchronous re-entry guard across the consent await + switch.
  // Mirrors checkout/[eventId]/buyer.tsx; freeReservationFiredRef alone does
  // not cover go_intake / go_payment duplicate navigations during consent.
  const submitInFlight = useRef<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const termsAccepted = buyer.termsAccepted === true;
  const [consentHintVisible, setConsentHintVisible] = useState<boolean>(false);
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [sessionUserId, setSessionUserId] = useState<string | null>(null);
  const acceptedGrantRef = useRef<{ userId: string | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve()
      .then(() => supabase.auth?.getSession?.())
      .then((result) => {
        if (cancelled) return;
        const id = result?.data?.session?.user?.id;
        const readyId = typeof id === "string" && id.length > 0 ? id : null;
        setSessionUserId(readyId);
        setAuthReady(true);
      })
      .catch(() => {
        if (!cancelled) {
          setSessionUserId(null);
          setAuthReady(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const toggleTerms = useCallback((): void => {
    if (!authReady) return;
    const next = !(buyer.termsAccepted === true);
    if (next) {
      acceptedGrantRef.current = { userId: sessionUserId };
    } else {
      acceptedGrantRef.current = null;
    }
    setBuyer({ termsAccepted: next });
    if (next) setConsentHintVisible(false);
  }, [authReady, buyer.termsAccepted, sessionUserId, setBuyer]);


  // prettier-ignore -- #3380 source contract keeps the locale fallback auditable.
  const [phoneCountry, setPhoneCountry] = useState<string>(() =>
    resolveInitialCountry(buyer.phone, phoneStartCountryForCurrency(totals.currency)),
  );
  // prettier-ignore -- #3380 source contract keeps the same fallback in both seeds.
  const [phoneLocal, setPhoneLocal] = useState<string>(() =>
    splitExistingPhone(buyer.phone, resolveInitialCountry(buyer.phone, phoneStartCountryForCurrency(totals.currency))),
  );

  const handlePhoneLocalChange = useCallback(
    (next: string): void => {
      setPhoneLocal(next);
      const country = getCountryByCode(phoneCountry);
      const dialCode = country?.dialCode ?? "+44";
      const composed = composeE164(dialCode, next);
      setBuyer({ phone: composed ?? "" });
    },
    [phoneCountry, setBuyer],
  );

  const handlePhoneCountryChange = useCallback(
    (nextIso: string): void => {
      setPhoneCountry(nextIso);
      const country = getCountryByCode(nextIso);
      const dialCode = country?.dialCode ?? "+44";
      const composed = composeE164(dialCode, phoneLocal);
      setBuyer({ phone: composed ?? "" });
    },
    [phoneLocal, setBuyer],
  );

  // ----- Keyboard visibility (ORCH-1252) -----
  // SmartScrollView (KeyboardAwareScrollView, inheriting the wrapper's DERIVED
  // DEFAULT_BOTTOM_OFFSET) is now the SOLE
  // owner of focused-field scrolling — the prior manual listener + dynamic
  // padding + programmatic scroll double-adjusted and overshot the field off the
  // top. All that remains is a single visibility boolean, used ONLY to hide the
  // sticky bottom bar while the keyboard is open. Returns false on web (no-op).
  const keyboardVisible = useKeyboardIsVisible();

  // ----- Validation -----
  const validation = useMemo<ValidationState>(
    () => validate(buyer.name, buyer.email, buyer.phone, false),
    [buyer.name, buyer.email, buyer.phone],
  );
  // #4420 — Constitution 12: an error appears on blur or Continue, never
  // mid-typing, and clears live once the value is valid.
  const fieldErrors = useMemo(
    () => validate(buyer.name, buyer.email, buyer.phone, true),
    [buyer.name, buyer.email, buyer.phone],
  );
  const {
    shows: showsFieldError,
    blur: markFieldBlurred,
    revealAll: revealAllFieldErrors,
  } = useRevealedFieldErrors({
    name: fieldErrors.nameError !== null,
    email: fieldErrors.emailError !== null,
    phone: fieldErrors.phoneError !== null,
  });
  // issue #4934 — leaving the email or phone field is when the price check may
  // send it; typing never re-checks the price.
  const blurField = useCallback(
    (field: "name" | "email" | "phone"): void => {
      markFieldBlurred(field);
      if (field !== "name") commitQuoteContact();
    },
    [markFieldBlurred, commitQuoteContact],
  );
  const visibleErrors = {
    name: showsFieldError("name") ? fieldErrors.nameError : null,
    email: showsFieldError("email") ? fieldErrors.emailError : null,
    phone: showsFieldError("phone") ? fieldErrors.phoneError : null,
  };

  // ----- Defensive guard: cart empty / trip missing -----
  const hasNoLines = lines.length === 0;
  useEffect(() => {
    if (hasNoLines && tripEventId !== null) {
      router.replace(`/checkout-trip/${tripEventId}` as never);
    }
  }, [hasNoLines, tripEventId, router]);

  const handleBack = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
    } else if (tripEventId !== null) {
      router.replace(`/checkout-trip/${tripEventId}` as never);
    }
  }, [router, tripEventId]);

  /**
   * issue #3351 — THE ONE PLACE A FREE TRIP RESERVATION IS CREATED. There is
   * exactly one `createTicketCheckout` call in this file, and nothing about the
   * request is assembled anywhere else, so #3353 relocates ONE call into its
   * shared seam rather than redesigning this rail.
   *
   * It is invoked ONLY from `handleContinue`'s `submit_free` arm — i.e. only
   * from a deliberate buyer tap. Seth's OQ-2 decision: nothing on this route
   * may submit a reservation without a tap, so there is no effect, no timer and
   * no token that can fire this.
   *
   * The single-shot ref is cleared ONLY in the catch. A refusal re-enables the
   * control so a deliberate second tap retries; a success never re-arms it, so
   * a remount cannot resubmit. An automatic retry of a free reservation whose
   * reply was lost is exactly how #2462/#2511 gave guests two orders.
   */
  const freeReservationFiredRef = useRef<boolean>(false);
  const runFreeReservation = useCallback(async (): Promise<void> => {
    if (tripEventId === null) {
      submitInFlight.current = false;
      setSubmitting(false);
      return;
    }
    if (freeReservationFiredRef.current) {
      // Already claimed a free submit this mount; release the #2689 handler
      // guard so a stranded spinner cannot lock the CTA.
      submitInFlight.current = false;
      setSubmitting(false);
      return;
    }
    if (quoteStatus !== "ready" || quote === null) {
      submitInFlight.current = false;
      setSubmitting(false);
      return;
    }
    freeReservationFiredRef.current = true;
    // issue #3351 — the answers the traveller committed on /intake, flattened
    // by the shared helper into the array shape `ticket-checkout-create`
    // matches by `ticket_type_id`. The conditional spread is load-bearing:
    // `ticketCheckoutService` omits `intake_form_data` from the wire body when
    // the array is empty, so a free trip with NO schema sends byte-identically
    // to before this change.
    const intakeArray = tripIntakeFormDataArray(intakeFormData, lines);
    try {
      setSubmitting(true);
      // ORCH-0876: createTicketCheckout is event_type-agnostic — passes
      // the events-row id (here the trip's id). Tr3 RPC branches on
      // v_event.event_type='trip' server-side.
      const result = await createTicketCheckout({
        eventId: tripEventId,
        brandId: trip?.brandId,
        buyer,
        lines,
        discountCode,
        quoteDigest: quote.quoteDigest,
        quoteListDigest: quote.quoteListDigest,
        ...(Platform.OS === "web"
          ? {
              checkoutContractVersion: 2 as const,
              checkoutAttemptId: checkoutAttemptIdFor({
                eventId: tripEventId,
                surface: "web",
              }),
            }
          : {}),
        ...(intakeArray.length > 0 ? { intakeFormData: intakeArray } : {}),
        ...(intakeArray.length > 0 ? { intakeUploadSessionId } : {}),
      });
      if (result.kind !== "free_completed") {
        throw new Error("Free reservation unexpectedly required payment.");
      }
      recordResult({
        orderId: result.orderId,
        ticketIds: result.tickets.map((ticket) => ticket.ticketId),
        checkoutSessionId: result.checkoutSessionId,
        // issue #2323 — see checkout/[eventId]/buyer.tsx. Free reservations
        // reach /confirm with no query string, so the possession proof must
        // ride the order result or the attendance claim can never be minted.
        ...(typeof result.buyerStatusToken === "string" &&
        result.buyerStatusToken.length > 0
          ? { buyerStatusToken: result.buyerStatusToken }
          : {}),
        paidAt: new Date().toISOString(),
        paymentMethod: "free",
        total: result.totalCents / 100,
        totalCents: result.totalCents,
        currency: result.currency,
        paymentStatus: result.paymentStatus,
        notificationStatus: result.notificationStatus,
        buyerContact: result.buyerContact,
        receipt: result.receipt,
        claim: result.claim,
        attachedToAccount: result.attachedToAccount,
        boughtForSomeoneElse: result.boughtForSomeoneElse,
        tickets: result.tickets,
      });
      router.replace(`/checkout-trip/${tripEventId}/confirm` as never);
    } catch (error) {
      freeReservationFiredRef.current = false;
      // issue #2337 — the guest already holds this reservation; saying
      // anything else pushes them to reserve a second time.
      if (isFreeReservationAlreadyExists(error)) {
        setSubmitError(FREE_CHECKOUT_ALREADY_RESERVED_MESSAGE);
        return;
      }
      // issue #3351 — every refusal this rail shows is a mapped sentence. The
      // token `intake_form_required` now maps to one that says the organiser
      // needs answers and that NOTHING was reserved, instead of falling through
      // to "your ticket may already be reserved".
      setSubmitError(freeCheckoutErrorMessage(error));
    } finally {
      submitInFlight.current = false;
      setSubmitting(false);
    }
  }, [
    tripEventId,
    intakeFormData,
    intakeUploadSessionId,
    lines,
    buyer,
    discountCode,
    quote,
    quoteStatus,
    checkoutAttemptIdFor,
    recordResult,
    router,
    trip?.brandId,
  ]);

  const showConsentHint = useCallback((): void => {
    revealAllFieldErrors();
    if (
      shouldShowConsentHintOnDisabledTap({
        fieldsValid: validation.isValid,
        termsAccepted,
      })
    ) {
      setConsentHintVisible(true);
    }
  }, [termsAccepted, validation.isValid, revealAllFieldErrors]);

  const handleContinue = useCallback(async (): Promise<void> => {
    revealAllFieldErrors();
    if (!validation.isValid) return;
    if (!termsAccepted) {
      setConsentHintVisible(true);
      return;
    }
    if (tripEventId === null) return;
    if (quoteStatus !== "ready" || quote === null) return;
    // issue #2689 — claim before the consent network round trip (re-entry window).
    if (submitInFlight.current) return;
    submitInFlight.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const grant = acceptedGrantRef.current;
      const buyerUserId = grant?.userId ?? null;
      const consentResult = await recordConsent({
        source: "checkout",
        disclosureText: PURCHASE_TERMS_DISCLOSURE_TEXT,
        disclosureVersion: PURCHASE_TERMS_DISCLOSURE_VERSION,
        scopes: ["transactional"],
        phone: buyer.phone,
        email: buyer.email,
        countryCode: phoneCountry,
        userId: buyerUserId,
        eventId: tripEventId,
      });
      if (!consentResult.ok) {
        console.error(
          "[checkout-trip-buyer] consent_records write failed (proceeding; checkbox act stands)",
        );
      }
      // #4273: no marketing record is written here any more. Buying opts the
      // buyer in; the order ingest records that grant (purchase_auto_optin)
      // unless they have opted out.
    } catch (consentErr) {
      console.error("[checkout-trip-buyer] consent write threw", consentErr);
    }
    // issue #3351 — ONE switch on the owner's decision. No other navigation and
    // no other create call may live in this handler.
    //
    // issue #2689 — non-submit branches release immediately after navigate (or
    // on wait) so a stack push cannot strand this mounted screen. submit_free
    // releases in runFreeReservation's finally.
    switch (detailsDecision) {
      case "wait":
        // The schema read has not settled (or failed): the control is already
        // disabled, and no request may be issued with unknown questions.
        submitInFlight.current = false;
        setSubmitting(false);
        return;
      case "go_intake":
        router.push(`/checkout-trip/${tripEventId}/intake` as never);
        submitInFlight.current = false;
        setSubmitting(false);
        return;
      case "submit_free":
        await runFreeReservation();
        return;
      case "go_payment":
        router.push(`/checkout-trip/${tripEventId}/payment` as never);
        submitInFlight.current = false;
        setSubmitting(false);
        return;
      case "go_details_finalize":
        // Only the intake screen's exit produces this; unreachable from here.
        submitInFlight.current = false;
        setSubmitting(false);
        return;
      default: {
        const unreachable: never = detailsDecision;
        void unreachable;
        submitInFlight.current = false;
        setSubmitting(false);
        return;
      }
    }
  }, [
    revealAllFieldErrors,
    validation.isValid,
    termsAccepted,
    tripEventId,
    detailsDecision,
    router,
    runFreeReservation,
    buyer.phone,
    buyer.email,
    phoneCountry,
    quote,
    quoteStatus,
  ]);

  // issue #3351 — the label states what the tap actually does. A paid trip with
  // questions used to say "Continue to payment" and open a form instead.
  const continueLabel =
    detailsDecision === "go_intake"
      ? "Continue"
      : totals.isFree
        ? "Reserve free spot"
        : "Continue to payment";

  const continueDisabled =
    !authReady ||
    !intakeState.settled ||
    quoteStatus !== "ready" ||
    isContinueDisabled({
      fieldsValid: validation.isValid,
      termsAccepted,
      submitting,
    });

  // issue #3351 — the schema read failed, so we cannot know whether the
  // organiser asks anything. Say so and keep the control disabled rather than
  // submit with no answers.
  const bannerMessage =
    submitError ??
    (intakeSchemasQuery.isError ? INTAKE_SCHEMA_UNAVAILABLE_MESSAGE : null);

  if (trip === null || hasNoLines) {
    return (
      <View style={styles.host}>
        <CheckoutHeader
          stepIndex={1}
          totalSteps={totalSteps}
          title="Your details"
          onBack={handleBack}
        />
      </View>
    );
  }

  return (
    <View style={styles.host}>
      <CheckoutHeader
        stepIndex={1}
        totalSteps={totalSteps}
        title="Your details"
        onBack={handleBack}
      />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          {
            // issue #4934 — room for the failure notice in the bottom bar,
            // so it never covers the last lines of the form.
            paddingBottom:
              insets.bottom + 140 + (quoteNoticeWanted ? QUOTE_NOTICE_ROOM : 0),
          },
        ]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {/* #4420 wave 2 (§4.1) — phone: the offering this step belongs to. */}
        {trip !== null ? (
          <CheckoutOfferingStrip
            wide={stripWide}
            title={trip.title.trim().length > 0 ? trip.title : "Untitled trip"}
            eyebrow={formatTripCalendarRange(trip.businessTrip.startAt, trip.businessTrip.endAt)}
            byline={publicTripQuery.data?.brand?.name ?? null}
            coverUrl={trip.coverMediaUrl ?? null}
          />
        ) : null}
        {/* Order summary recap */}
        <Pressable
          onPress={handleBack}
          accessibilityRole="button"
          accessibilityLabel="Edit tier selection"
          style={({ pressed }) => [
            styles.summaryWrap,
            pressed && styles.summaryPressed,
          ]}
        >
          <GlassCard variant="base" radius="lg" padding={space[4]}>
            <View style={styles.summaryHeader}>
              <Text style={styles.summaryHeaderText}>Order summary</Text>
              <Text style={styles.summaryEditText}>Edit</Text>
            </View>
            {/* #4420 — the last priced quote stays on screen while typing
                re-quotes, so the summary never collapses under the form. */}
            {summaryQuote.quote !== null ? (
              <React.Suspense fallback={null}>
                <TicketQuoteSummary
                  quote={summaryQuote.quote}
                  compact
                  totalLabel={BUYER_CLAIM_COPY.confirmTotalLabel}
                  totalValue={
                    summaryQuote.quote.buyerTotalCents === 0
                      ? BUYER_CLAIM_COPY.receipt.free
                      : formatCurrency(
                          summaryQuote.quote.buyerTotalCents / 100,
                          summaryQuote.quote.currency,
                        )
                  }
                />
              </React.Suspense>
            ) : null}
          </GlassCard>
        </Pressable>

        {Platform.OS !== "web" && sessionUserId !== null ? (
          <Text
            style={styles.buyerContext}
            testID="business-buyer-recipient-note"
          >
            {BUYER_CLAIM_COPY.bizCheckout.forSomeoneElse}
          </Text>
        ) : null}

        {/* Name */}
        <View style={styles.fieldWrap}>
          <View style={styles.fieldLabelRow}>
            <Text style={styles.fieldLabel}>Full name</Text>
            <Text style={styles.required}>*</Text>
          </View>
          <Input
            value={buyer.name}
            onChangeText={(next) => setBuyer({ name: next })}
            variant="text"
            placeholder="Full name"
            accessibilityLabel="Full name, required"
            onBlur={() => blurField("name")}
          />
          <FieldErrorLine
            message={visibleErrors.name}
            style={styles.errorText}
            testID="checkout-buyer-name-error"
          />
        </View>

        {/* Email */}
        <View style={styles.fieldWrap}>
          <View style={styles.fieldLabelRow}>
            <Text style={styles.fieldLabel}>Email</Text>
            <Text style={styles.required}>*</Text>
          </View>
          <Input
            value={buyer.email}
            onChangeText={(next) => setBuyer({ email: next })}
            variant="email"
            placeholder="Email"
            accessibilityLabel="Email address, required"
            onBlur={() => blurField("email")}
          />
          <FieldErrorLine
            message={visibleErrors.email}
            style={styles.errorText}
            testID="checkout-buyer-email-error"
          />
        </View>

        {/* Phone */}
        <View style={styles.fieldWrap}>
          <View style={styles.fieldLabelRow}>
            <Text style={styles.fieldLabel}>Mobile number</Text>
            <Text style={styles.required}>*</Text>
          </View>
          <PhoneInput
            showDoneAccessory={false}
            value={phoneLocal}
            countryCode={phoneCountry}
            onChangePhone={handlePhoneLocalChange}
            onChangeCountry={handlePhoneCountryChange}
            onBlur={() => blurField("phone")}
            reserveErrorSpace
            error={visibleErrors.phone}
            disabled={false}
            iconRenderer={(name, iconProps) => {
              const iconName =
                name === "chevronDown"
                  ? "chevD"
                  : name === "checkmark"
                    ? "check"
                    : name === "close"
                      ? "close"
                      : "search";
              return (
                <Icon
                  name={iconName}
                  size={iconProps.size}
                  color={iconProps.color}
                />
              );
            }}
            labels={{
              phonePlaceholder: "Mobile number",
              countryButtonAccessibilityLabel: (name) =>
                `Country code, ${name}, tap to change`,
              phoneInputAccessibilityLabel: "Mobile number, required",
              doneButton: "Done",
              pickerTitle: "Select Country",
              pickerSearchPlaceholder: "Search country or dial code",
              pickerCloseAccessibilityLabel: "Close country picker",
            }}
            theme={publicBuyerPhoneTheme()}
          />
        </View>

        <Text style={styles.promise} testID="checkout-claim-promise">
          {BUYER_CLAIM_COPY.checkoutPromise.booking}
        </Text>

        {/* #3859 — purchase acceptance and optional marketing are separate. */}
        <Pressable
          onPress={toggleTerms}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: termsAccepted, disabled: !authReady }}
          aria-checked={termsAccepted}
          accessibilityLabel={PURCHASE_TERMS_DISCLOSURE_TEXT}
          disabled={!authReady}
          style={({ pressed }) => [
            styles.checkboxRow,
            pressed && styles.checkboxRowPressed,
          ]}
        >
          <View
            style={[
              styles.checkboxBox,
              termsAccepted && styles.checkboxBoxChecked,
              consentHintVisible && !termsAccepted && styles.checkboxBoxFlash,
            ]}
          >
            {termsAccepted ? (
              <Icon name="check" size={14} color={color.text1} />
            ) : null}
          </View>
          <Text style={styles.checkboxLabel}>
            {PURCHASE_TERMS_LABEL_PREFIX}
            <Text
              style={styles.checkboxLinkUnderlined}
              onPress={(event) => {
                event.stopPropagation();
                void Linking.openURL(PURCHASE_TERMS_URL);
              }}
              accessibilityRole="link"
              accessibilityLabel="Open Mingla Terms of Service"
            >
              {PURCHASE_TERMS_LABEL_TERMS}
            </Text>
            {PURCHASE_TERMS_LABEL_JOINER}
            <Text
              style={styles.checkboxLinkUnderlined}
              onPress={(event) => {
                event.stopPropagation();
                void Linking.openURL(PURCHASE_PRIVACY_URL);
              }}
              accessibilityRole="link"
              accessibilityLabel="Open Mingla Privacy Policy"
            >
              {PURCHASE_TERMS_LABEL_PRIVACY}
            </Text>
            {PURCHASE_TERMS_LABEL_SUFFIX}
          </Text>
        </Pressable>
        {consentHintVisible && !termsAccepted ? (
          <Text style={styles.consentRequiredHint}>
            Please agree to continue.
          </Text>
        ) : null}
        {/* #4273: buying opts the buyer in to this brand's updates; there is
            no box to tick, only a plain notice. */}
        <Text style={styles.marketingHelper} testID="checkout-marketing-notice">
          {CHECKOUT_MARKETING_NOTICE}
        </Text>
        {bannerMessage !== null ? (
          <Text style={styles.errorText}>{bannerMessage}</Text>
        ) : null}
      </ScrollView>

      {/* Sticky bottom bar */}
      <View
        style={[
          styles.bottomBar,
          { paddingBottom: insets.bottom + space[4] },
          keyboardVisible ? styles.bottomBarHidden : null,
        ]}
      >
        {quoteNoticeWanted ? (
          <QuoteFailureNotice />
        ) : null}
        <View style={styles.totalRow}>
          <Text style={styles.totalLabel}>
            {BUYER_CLAIM_COPY.confirmTotalLabel}
          </Text>
          <Text
            style={styles.totalValue}
            accessibilityLabel={quoteTotalA11yLabel(quoteStatus, summaryQuote)}
          >
            {quoteTotalText(
              quoteStatus,
              summaryQuote,
              totals.isFree
                ? BUYER_CLAIM_COPY.receipt.free
                : formatCurrency(totals.allInTotal, totals.currency),
              (held) =>
                held.buyerTotalCents === 0
                  ? BUYER_CLAIM_COPY.receipt.free
                  : formatCurrency(held.buyerTotalCents / 100, held.currency),
            )}
          </Text>
        </View>
        {/* ORCH-1130 Fix #1 — due-today (deposit) line in the sticky bar under
            pay-over-time; mirrors the order-summary box above. */}
        {dueTodayCents !== null ? (
          <View style={styles.dueTodayRow}>
            <Text style={styles.dueTodayLabel}>Total due today</Text>
            <Text style={styles.dueTodayValue}>
              {formatCurrency(dueTodayCents, totals.currency, true)}
            </Text>
          </View>
        ) : null}
        {/* issue #3351 P2-2 — why the control below is not tappable yet. */}
        {intakeSchemasQuery.isError === false &&
        intakeState.settled === false ? (
          <Text style={styles.pendingNote}>
            {INTAKE_SCHEMA_LOADING_MESSAGE}
          </Text>
        ) : null}
        {/* #4522 W-11 — the hint tap sits OVER the disabled button instead of
            wrapping it: a button inside a button is invalid markup on web. */}
        <View>
          <Button
            label={continueLabel}
            onPress={(): void => {
              commitQuoteContact();
              void handleContinue();
            }}
            variant="primary"
            size="lg"
            fullWidth
            loading={submitting}
            // issue #3351 — `!intakeState.settled` fails the rail CLOSED while the
            // intake schema read is unresolved or failed. Before this, an
            // unresolved read read as "no questions", so a free trip with a
            // required form submitted with no answers and took the server's 400.
            disabled={continueDisabled}
          />
          {continueDisabled ? (
            <Pressable
              onPress={(): void => {
                // issue #4934 (F-5) — only the price is missing and it failed.
                if (
                  shouldRetryQuoteOnDisabledTap({
                    fieldsValid: validation.isValid,
                    termsAccepted,
                    quoteStatus,
                  })
                ) {
                  retryQuote();
                }
                showConsentHint();
              }}
              accessibilityRole="button"
              accessibilityLabel={continueLabel}
              accessibilityState={{ disabled: true }}
              style={StyleSheet.absoluteFill}
              testID="checkout-trip-continue-disabled-hint"
            />
          ) : null}
        </View>
      </View>
    </View>
  );
}

const styles = checkoutStyles(() => StyleSheet.create({
  host: { flex: 1, backgroundColor: color.canvas },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: space[6], paddingTop: space[4] },
  summaryWrap: { marginBottom: space[6] },
  summaryPressed: { opacity: 0.7 },
  // ORCH-0882 — wrap for plan disclosure above order summary
  planDisclosureWrap: { width: "100%", marginBottom: space[6] },
  summaryHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: space[2],
  },
  summaryHeaderText: {
    fontSize: 11,
    fontWeight: "600",
    color: color.text3,
    letterSpacing: 1.4,
  },
  summaryEditText: { fontSize: 12, fontWeight: "600", color: color.accent },
  summaryLine: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 4,
    gap: space[2],
  },
  summaryLineQty: {
    fontSize: 14,
    color: color.text3,
    fontWeight: "500",
    minWidth: 28,
  },
  summaryLineName: {
    flex: 1,
    fontSize: 14,
    color: color.text1,
    fontWeight: "500",
  },
  summaryLineTotal: {
    fontSize: 14,
    color: color.text1,
    fontWeight: "600",
  },
  summaryDivider: {
    marginVertical: space[2],
    height: StyleSheet.hairlineWidth,
    backgroundColor: color.fill.pressed,
  },
  summaryTotalRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
  },
  summaryTotalLabel: {
    fontSize: 13,
    color: color.text3,
    fontWeight: "500",
  },
  summaryTotalValue: {
    fontSize: 17,
    color: color.text1,
    fontWeight: "700",
    letterSpacing: -0.2,
  },
  // ORCH-1130 Fix #1 — due-today (deposit) rows on the order-summary box +
  // sticky bar. Subordinate weight to the full Total so the full price stays
  // the dominant headline number.
  summaryDueTodayRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    marginTop: 6,
  },
  summaryDueTodayLabel: {
    fontSize: 13,
    color: color.accent,
    fontWeight: "600",
  },
  summaryDueTodayValue: {
    fontSize: 15,
    color: color.accent,
    fontWeight: "700",
    letterSpacing: -0.2,
  },
  dueTodayRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    marginBottom: space[2],
  },
  dueTodayLabel: { fontSize: 13, color: color.accentText, fontWeight: "600" },
  dueTodayValue: {
    fontSize: 16,
    color: color.accentText,
    fontWeight: "700",
    letterSpacing: -0.2,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: color.text3,
    letterSpacing: 1.4,
    marginBottom: space[2],
  },
  fieldWrap: { marginBottom: space[4] },
  buyerContext: {
    marginBottom: space[4],
    fontSize: 13,
    lineHeight: 19,
    color: color.text2,
  },
  promise: {
    marginTop: space[1],
    marginBottom: space[2],
    fontSize: 13,
    lineHeight: 19,
    color: color.text2,
  },
  fieldLabelRow: {
    flexDirection: "row",
    alignItems: "baseline",
    marginBottom: 6,
    gap: 4,
  },
  fieldLabel: { fontSize: 13, fontWeight: "500", color: color.text2 },
  required: { fontSize: 13, fontWeight: "600", color: color.danger },
  errorText: {
    marginTop: 6,
    fontSize: 12,
    color: color.danger,
    fontWeight: "500",
  },
  checkboxRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: space[2],
    gap: space[2],
    marginTop: space[1],
  },
  checkboxRowPressed: { opacity: 0.7 },
  checkboxBox: {
    width: 22,
    height: 22,
    borderRadius: radiusTokens.sm,
    borderWidth: 1.5,
    borderColor: color.line,
    backgroundColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  checkboxBoxChecked: {
    backgroundColor: color.accent,
    borderColor: color.accent,
  },
  checkboxLabel: {
    flex: 1,
    fontSize: 14,
    color: color.text2,
    lineHeight: 20,
  },
  checkboxLinkUnderlined: {
    color: color.accent,
    fontWeight: "600",
    textDecorationLine: "underline",
  },
  marketingHelper: {
    marginTop: 2,
    fontSize: 12,
    lineHeight: 18,
    color: color.text3,
  },
  checkboxBoxFlash: {
    borderColor: color.danger,
  },
  consentRequiredHint: {
    marginTop: 6,
    fontSize: 12,
    color: color.danger,
    fontWeight: "500",
  },
  bottomBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: space[4],
    paddingHorizontal: space[6],
    backgroundColor: materials.pane.solidFill,
    borderTopWidth: 1,
    borderTopColor: color.line,
  },
  bottomBarHidden: { transform: [{ translateY: 200 }] },
  // issue #3351 P2-2 — a quiet explanatory note, not an error: it sits above the
  // disabled primary control and reads in the secondary text tone.
  pendingNote: {
    marginBottom: space[2],
    fontSize: 12,
    lineHeight: 17,
    color: color.text3,
    fontWeight: "500",
  },
  totalRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    marginBottom: space[2],
  },
  totalLabel: { fontSize: 13, color: color.text3, fontWeight: "500" },
  totalValue: {
    fontSize: 20,
    color: color.text1,
    fontWeight: "700",
    letterSpacing: -0.3,
  },
}));
