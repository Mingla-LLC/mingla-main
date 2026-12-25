/**
 * J-C2 — Buyer Details screen.
 *
 * Route: /checkout/{eventId}/buyer
 *
 * Buyer types name + email + required phone + marketing opt-in. Validation
 * runs inline on each field. Continue button disabled until name + email
 * pass validation.
 *
 * On Continue:
 *   - Free order (totals.total === 0) → create server order/tickets and route
 *     to /confirm after durable sales rows exist.
 *   - Paid order → router.push to /checkout/{eventId}/payment.
 *
 * Keyboard handling: focused-field scroll is delegated to SmartScrollView
 * (KeyboardAwareScrollView, at the wrapper's DERIVED DEFAULT_BOTTOM_OFFSET).
 * ORCH-1252 removed the prior
 * manual keyboard-driven padding + scroll, which double-adjusted on top of the
 * library and overshot the field off the top of the screen.
 * Memory rule: keyboard never blocks an Input.
 *
 * Per Cycle 8 spec §4.5 + §4.7.
 */

// orch-strict-grep-allow safearea-on-fullscreen-routes — design-intent full-bleed checkout header: insets.bottom IS applied (line 409 + 582) for home-indicator clearance; the top status-bar overlap with back arrow / "Your details" header / "2 OF 3" pill is the intended banner-style buyer aesthetic. Per ORCH-0859 [Tr2 Minimum Viable Trip] REWORK 5b operator design ruling 2026-05-17 (QA report §1) + pixel verification on iPhone 17 Pro Max sim (screenshot 19-CHECKOUT-BUYER.png).

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Animated,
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

import { radius as radiusTokens, space, edge } from "../../../src/constants/designSystem";
import { eventPublicPath } from "../../../src/constants/publicUrls";
import { checkoutStyles, color, materials } from "../../../src/components/checkout/checkoutTheme";
import { usePublicEventById } from "../../../src/hooks/usePublicEvents";
// ORCH-1162 Bug 3 — brand-accent for the checkout CTA, matching the public page.
import {
  resolveCheckoutBrandAccent,
  resolveCheckoutBrandAccentGradient,
} from "../../../src/utils/checkoutBrandAccent";
import { formatCurrency } from "../../../src/utils/currency";
import { phoneStartCountryForCurrency } from "../../../src/utils/phoneStartCountryForCurrency";
import {
  composeE164,
  isValidE164,
  phoneEntryHint,
} from "../../../src/utils/phone";
import {
  createTicketCheckout,
  FREE_CHECKOUT_ALREADY_RESERVED_MESSAGE,
  FREE_CHECKOUT_FAILED_MESSAGE,
  freeCheckoutErrorMessage,
  isCompletedFreeOrder,
  isFreeAlreadyReserved,
  isFreeReservationAlreadyExists,
} from "../../../src/services/ticketCheckoutService";
import { queueContractOptInFields } from "../../../src/services/queueDeviceToken";
// issue #2150 — the buyer status token has to OUTLIVE this component for an
// anonymous guest to prove a completed free reservation is theirs after a
// refresh or a back-navigation. The existing ORCH-0789/0790 sessionStorage
// helper already carries exactly this field for the paid redirect round-trip;
// the free path reuses it rather than inventing a second storage shape.
import {
  readCheckoutResumePayload,
  writeCheckoutResumePayload,
} from "../../../src/components/checkout/checkoutPersistence";
// META-ORCH-1161 Sub-A.2 — bundled-mandatory consent (DEC-186): shared writer +
// verbatim disclosure copy + the §2 T&C sheet.
import { recordConsent } from "../../../src/services/consentService";
import {
  useUnfinishedCheckoutSave,
  type UnfinishedFieldStatus,
} from "../../../src/hooks/useUnfinishedCheckoutSave";
// #4928 S2 — the welcome-back banner after a Finish booking link restored this cart.
import {
  fireUnfinishedEarlyCheckoutStart,
  forgetResumeWelcome,
  readResumeWelcome,
  resumeWelcomeCopy,
  type UnfinishedSaveAnswer,
} from "../../../src/services/unfinishedCheckoutService";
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
  type CheckoutBrandFormAnswers,
  useCart,
  useCartQuoteTotals,
} from "../../../src/components/checkout/CartContext";
import { CheckoutOfferingStrip } from "../../../src/components/checkout/CheckoutOfferingStrip";
import { useCheckoutWideLayout } from "../../../src/components/checkout/CheckoutOrderSummary";
import { resolveChosenDaysLine } from "../../../src/utils/eventDateDisplay";
import { withZoneName } from "../../../src/utils/offeringZoneClock";
import { CheckoutHeader } from "../../../src/components/checkout/CheckoutHeader";
import {
  isContinueDisabled,
  shouldRetryQuoteOnDisabledTap,
  shouldShowConsentHintOnDisabledTap,
} from "../../../src/components/checkout/checkoutConsentGate";

// ORCH-0847 Phase B — country-picker phone input shared with app-mobile
// auth onboarding. Replaces the prior single-text-field phone Input which
// only validated US-shaped 10/11-digit numbers client-side.
import {
  PhoneInput,
  COUNTRIES,
  getCountryByCode,
  type PhoneInputTheme,
} from "@mingla/phone-input";

// ORCH-0847 Phase B — dark-mode theme tokens for the public buyer form's
// phone field. mingla-business renders on a dark canvas (`#0c0e12`); the
// package's default LIGHT-mode tokens would be unreadable here. Values
// mirror mingla-business's designSystem (`glass`, `text`, `semantic`,
// `accent` from `src/constants/designSystem.ts`).
const TicketQuoteSummary = React.lazy(() =>
  import("../../../src/components/checkout/TicketQuoteSummary").then(
    (module) => ({ default: module.TicketQuoteSummary }),
  ),
);

// #4514 wave 5 — the Questions step loads through the ONE forms lazy owner, so
// none of it is in the eager bundle. Tickets › Details › Questions › Payment.
const CheckoutQuestionsStep = React.lazy(() =>
  import("../../../src/components/checkout/intake/formRenderingPrimitives").then(
    (module) => ({ default: module.CheckoutQuestionsStep }),
  ),
);
// #4514 wave 5 — the refusals that reopen the Questions step. Only these: a
// server failure of the check or the stash (brand_form_check_failed /
// brand_form_stash_failed) is the normal retryable error and never opens a step
// the buyer cannot finish. Inline in each route on purpose: a shared module
// would land in the eager bundle (the #4514 bundle budget).
const FORM_REFUSAL = /^(form_answers_required|form_answers_invalid|form_changed)$/;
const formRefusalOf = (code: unknown): string | null =>
  typeof code === "string" && FORM_REFUSAL.test(code) ? code : null;
/** The `questions` param payment sets: the real refusal code ("1" from an older link). */
const questionsParamRefusal = (param: unknown): string | null =>
  param === "1" ? "form_answers_required" : formRefusalOf(param);
const BRAND_FORM_SERVER_FAILURE = /^brand_form_(check|stash)_failed$/;
const FORM_STEP_NAMES = ["Tickets", "Details", "Questions", "Payment"] as const;

// #4420 — read per render: the tokens follow the host palette.
const publicBuyerPhoneTheme = (): PhoneInputTheme => ({
  backgroundPrimary: color.canvas,
  fieldBackground: color.fill.input,
  textPrimary: color.text1,
  textTertiary: color.text3,
  borderDefault: color.lineStrong,
  borderFocused: edge.ringInputFocus.borderColor,
  borderError: edge.ringError.borderColor,
  searchBackground: color.fill.tile,
  rowPressedBackground: color.fill.inset,
  divider: color.line,
  accessoryBackground: materials.chrome.glassFill,
  accessoryBorder: color.line,
  accent: color.text1,
  errorText: color.errorText,
});

/**
 * Resolves the initial country ISO-2 code for the phone field per SPEC Q1
 * (locale-first). Order:
 *   1. If buyer.phone is already set (resume case), parse the leading dial
 *      code and use that country.
 *   2. Device locale via `Intl.DateTimeFormat().resolvedOptions().locale` —
 *      e.g., "en-GB" → "GB". expo-localization is not a mingla-business dep
 *      today; Intl works without it.
 *   3. Brand country (forward-prepared — not yet exposed on PublicBrandProps).
 *   4. Fallback to "GB" matching the mingla-business GBP default.
 */
const resolveInitialCountry = (
  existingFullE164: string,
  brandCountry: string | null,
): string => {
  if (existingFullE164.length > 0) {
    // Sort by descending dialCode length so "+1268" matches before "+1".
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

// issue #3281 — kept here, not in a shared module, so it stays out of the
// eager chunk; the tickets step says which extra changed.
const EXTRAS_CHANGED_MESSAGE =
  "One of your add-ons changed. Go back to your tickets to update it.";
const NAME_MIN_CHARS = 2;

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
  // ORCH-0847 Phase B — phone now stored as full E.164 (PhoneInput composes
  // dial code + local digits). Validate the composed value directly.
  const phoneValid = isValidE164(phoneTrim);

  return {
    nameError: showErrors && !nameValid ? "Please enter your full name" : null,
    emailError: showErrors && !emailValid ? "Enter a valid email" : null,
    phoneError:
      showErrors && !phoneValid ? "Enter a valid mobile number" : null,
    isValid: nameValid && emailValid && phoneValid,
  };
};

/**
 * #4928 — the "Saved" mark beside a field label once its value is saved for this checkout, or
 * "Not saved yet" when a save failed (it retries in the background). Always a word, never colour
 * only; a screen reader hears "{Field} saved" politely, once per field.
 */
const SavedTick = ({
  status,
  field,
  testID,
}: {
  status: UnfinishedFieldStatus;
  field: string;
  testID: string;
}): React.ReactElement | null => {
  const opacity = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (status === "idle") {
      opacity.setValue(0);
      return;
    }
    Animated.timing(opacity, {
      toValue: 1,
      duration: 200,
      useNativeDriver: Platform.OS !== "web",
    }).start();
  }, [opacity, status]);
  if (status === "idle") return null;
  const saved = status === "saved";
  return (
    <Animated.Text
      style={[styles.savedTick, saved ? null : styles.savedTickPending, { opacity }]}
      accessibilityLiveRegion="polite"
      accessibilityLabel={saved ? `${field} saved` : `${field} not saved yet`}
      testID={testID}
    >
      {saved ? "\u2713 Saved" : "Not saved yet"}
    </Animated.Text>
  );
};

export default function CheckoutBuyerScreen(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{
    eventId: string;
    ticketLink?: string;
    /** #4514 wave 5 — set by payment when the server asked for the questions. */
    questions?: string;
  }>();
  const eventId = typeof params.eventId === "string" ? params.eventId : null;
  const ticketLinkToken =
    typeof params.ticketLink === "string" && params.ticketLink.length > 0
      ? params.ticketLink
      : null;
  // #4928 S2 — set by the cart step when a Finish booking link restored this cart.
  const [resumeWelcome] = useState(() => readResumeWelcome(eventId));
  // Shown once: going back to the cart and returning shows the normal step.
  useEffect(() => {
    forgetResumeWelcome(eventId);
  }, [eventId]);

  const publicEventQuery = usePublicEventById(eventId);
  const stripWide = useCheckoutWideLayout();
  const event = publicEventQuery.data?.event ?? null;
  const brand = publicEventQuery.data?.brand ?? null;
  // ORCH-1162 Bug 3 — CTA brand accent (matches the public page button).
  const ctaAccent =
    event !== null
      ? (resolveCheckoutBrandAccent({
          brandTheme: brand?.theme ?? null,
          eventThemeOverrides: event.themeOverrides ?? null,
        }) ?? undefined)
      : undefined;
  // issue #1023 — the CTA wears the theme gradient (D-6 reversed).
  const ctaAccentGradient =
    event !== null
      ? resolveCheckoutBrandAccentGradient({
          brandTheme: brand?.theme ?? null,
          eventThemeOverrides: event.themeOverrides ?? null,
        })
      : null;
  // issue #2135 [multi-date public day picker] — `eventDateId` is the occurrence
  // the guest chose on the public page, seeded into the cart by the cart step.
  // null on every single-date checkout, which keeps the request byte-identical.
  // issue #2337 — `result` is read for its buyer status token, NOT for its
  // order. It is the possession proof this app session already holds from an
  // earlier free reservation, and presenting it is what lets the server hand
  // the guest their EXISTING reservation back instead of refusing to disclose
  // it. See the `heldToken` fallback below.
  const {
    lines,
    buyer,
    discountCode,
    quote,
    quoteStatus,
    quoteErrorCode,
    setBuyer,
    // issue #4934 — Try again on a captured tap; the contact the quote sends.
    retryQuote,
    commitQuoteContact,
    recordResult,
    // Aliased: the free branch below declares its own `result` for the create
    // response, and the two are different things.
    result: cartResult,
    eventDateId,
    eventDateIds,
    checkoutAttemptIdFor,
    unfinishedKey,
  } = useCart();
  const totals = useCartQuoteTotals();
  const summaryQuote = useSteadyQuote(quote, quoteStatus);
  const quoteNoticeWanted = useQuoteFailureNoticeWanted();
  const [submitting, setSubmitting] = useState<boolean>(false);
  /**
   * issue #2689 — SYNCHRONOUS re-entry guard, not a second copy of `submitting`.
   *
   * `setSubmitting` is a state update: React batches it, so two taps inside the
   * same tick both read the OLD value and both proceed. A ref changes on the
   * assignment itself, which is what makes the second tap a no-op rather than a
   * second checkout. Explorer already does exactly this
   * (`app-mobile/src/payments/nativeCheckoutFlow.ts` `activeCheckoutFingerprint`),
   * and Explorer is the surface that CANNOT produce this bug.
   */
  const submitInFlight = useRef<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // #4514 wave 5 — what the page's brand form asks of this checkout.
  const [formProbe, setFormProbe] = useState<string>("loading");
  const [formRefusal, setFormRefusal] = useState<string | null>(
    questionsParamRefusal(params.questions),
  );
  const [questionsOpen, setQuestionsOpen] = useState<boolean>(
    questionsParamRefusal(params.questions) !== null,
  );
  const hasFormStep =
    formProbe === "required" || formProbe === "optional" || formRefusal !== null;

  // #3859 — purchase acceptance and optional marketing are independent.
  const termsAccepted = buyer.termsAccepted === true;
  // Shown after the buyer taps a disabled Pay button with fields valid but the
  // box unchecked — never a silent dead tap (DESIGN §S3.4).
  const [consentHintVisible, setConsentHintVisible] = useState<boolean>(false);
  // Auth settles before acceptance so the audit record binds to the principal
  // that was present when the buyer checked the required purchase box.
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


  // ORCH-0847 Phase B — country-aware phone state. `buyer.phone` in CartContext
  // stores the FULL E.164 string (e.g., "+447700900000"). The PhoneInput
  // component manages country code + local digits separately; we compose
  // them into the full E.164 on every change and write back to the cart.
  // prettier-ignore -- #3380 source contract keeps the locale fallback auditable.
  const [phoneCountry, setPhoneCountry] = useState<string>(() =>
    resolveInitialCountry(buyer.phone, phoneStartCountryForCurrency(totals.currency)),
  );
  // prettier-ignore -- #3380 source contract keeps the same fallback in both seeds.
  const [phoneLocal, setPhoneLocal] = useState<string>(() =>
    splitExistingPhone(buyer.phone, resolveInitialCountry(buyer.phone, phoneStartCountryForCurrency(totals.currency))),
  );

  // #4928 — save as they type (web, paid carts, no private ticket link, Mingla switch on).
  // Only a valid value is ever handed over; the record starts on the first saved field.
  const unfinished = useUnfinishedCheckoutSave({
    eligible:
      Platform.OS === "web" &&
      ticketLinkToken === null &&
      !totals.isEmpty &&
      !totals.isPending &&
      !totals.isUnavailable &&
      !totals.isFree,
    eventId,
    unfinishedKey,
    eventDateId,
    eventDateIds,
    lines,
    phoneCountry,
    // #4928 S5: the early checkout start (handleUnfinishedSaved, beside the submit handler).
    // Called after a save returns, so the binding below is set by then.
    onSaved: (answer, sent) => handleUnfinishedSaved(answer, sent.name, sent.email),
  });
  const unfinishedChange = unfinished.change;
  const handleNameChange = useCallback(
    (next: string): void => {
      setBuyer({ name: next });
      const trimmed = next.trim();
      unfinishedChange("name", trimmed.length >= NAME_MIN_CHARS ? trimmed : null);
    },
    [setBuyer, unfinishedChange],
  );
  const handleEmailChange = useCallback(
    (next: string): void => {
      setBuyer({ email: next });
      const trimmed = next.trim();
      unfinishedChange("email", EMAIL_REGEX.test(trimmed) ? trimmed : null);
    },
    [setBuyer, unfinishedChange],
  );

  const handlePhoneLocalChange = useCallback(
    (next: string): void => {
      setPhoneLocal(next);
      const country = getCountryByCode(phoneCountry);
      const dialCode = country?.dialCode ?? "+44";
      const composed = composeE164(dialCode, next);
      setBuyer({ phone: composed ?? "" });
      unfinishedChange(
        "phone",
        composed !== null && isValidE164(composed) ? composed : null,
      );
    },
    [phoneCountry, setBuyer, unfinishedChange],
  );

  const handlePhoneCountryChange = useCallback(
    (nextIso: string): void => {
      setPhoneCountry(nextIso);
      const country = getCountryByCode(nextIso);
      const dialCode = country?.dialCode ?? "+44";
      const composed = composeE164(dialCode, phoneLocal);
      setBuyer({ phone: composed ?? "" });
      unfinishedChange(
        "phone",
        composed !== null && isValidE164(composed) ? composed : null,
      );
    },
    [phoneLocal, setBuyer, unfinishedChange],
  );

  // ----- Keyboard visibility (ORCH-1252) ---------------------------
  // SmartScrollView (KeyboardAwareScrollView, inheriting the wrapper's DERIVED
  // DEFAULT_BOTTOM_OFFSET) is now the SOLE
  // owner of focused-field scrolling — the prior manual listener + dynamic
  // padding + programmatic scroll double-adjusted and overshot the field off the
  // top. All that remains is a single visibility boolean, used ONLY to hide the
  // sticky bottom bar while the keyboard is open. Returns false on web (no-op).
  const keyboardVisible = useKeyboardIsVisible();

  // ----- Validation ----------------------------------------------------
  const validation = useMemo<ValidationState>(
    () =>
      validate(
        buyer.name,
        buyer.email,
        buyer.phone,
        false, // we render per-field errors below using individual touched flags
      ),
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
  const visibleErrors = useMemo<{
    name: string | null;
    email: string | null;
    phone: string | null;
  }>(() => {
    const v = fieldErrors;
    // issue #2462 — when the phone field IS failing, say why. `validate` only
    // sees the composed E.164, which is "" for every failure and so cannot tell
    // a wrong country from a wrong length. The raw dial code and digits are in
    // scope here, so the specific sentence is resolved at the point of display.
    // This is the other half of the composeE164 fix: refusing a Nigerian number
    // typed under the wrong flag is only an improvement if the guest is told it
    // is the FLAG that is wrong, not the digits they keep correctly retyping.
    const phoneHint =
      v.phoneError === null
        ? null
        : phoneEntryHint(
            getCountryByCode(phoneCountry)?.dialCode ?? "+44",
            phoneLocal,
          );
    return {
      name: showsFieldError("name") ? v.nameError : null,
      email: showsFieldError("email") ? v.emailError : null,
      phone: showsFieldError("phone") ? phoneHint : null,
    };
  }, [
    fieldErrors,
    showsFieldError,
    // issue #2462 — the hint reads the RAW dial code and digits, so it must
    // recompute when either changes. `buyer.phone` alone is not enough: it is
    // "" for every failing input, so switching the country flag on a rejected
    // number would leave the old sentence on screen — on the one field whose
    // message is telling them to switch the country flag.
    phoneCountry,
    phoneLocal,
  ]);

  // ----- Defensive guard: cart empty / event missing ----------------
  const hasNoLines = lines.length === 0;
  useEffect(() => {
    if (hasNoLines && eventId !== null) {
      router.replace(`/checkout/${eventId}` as never);
    }
  }, [hasNoLines, eventId, router]);

  // ----- Handlers ---------------------------------------------------
  // #4514 P3-C — the Questions step's way out once a Try again has failed.
  const handleBackToEvent = useCallback((): void => {
    if (event !== null) {
      router.replace(eventPublicPath({ brandSlug: event.brandSlug, eventSlug: event.eventSlug }) as never);
    } else if (eventId !== null) {
      router.replace(`/checkout/${eventId}` as never);
    }
  }, [router, event, eventId]);

  const handleBack = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
    } else if (eventId !== null) {
      router.replace(`/checkout/${eventId}` as never);
    }
  }, [router, eventId]);

  // META-ORCH-1161 Sub-A.2 (DEC-186) — surface why the Pay button is greyed when
  // the buyer taps it while it is disabled. Marks every field touched (so any
  // field error renders) and, when the only missing thing is the consent box,
  // flashes the box + shows the "Please agree to continue." helper. The Pay
  // button stays VISUALLY disabled (DESIGN §S3.4) but the tap is captured by a
  // Pressable overlay below — never a silent dead tap (Constitution Rule 1).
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
  }, [validation.isValid, termsAccepted, revealAllFieldErrors]);

  // #4928 S5 (D8-C): the browser half of the early InitiateCheckout, once per cart attempt, when
  // the save says so, ads are allowed and the person is not a test. Its eventID is the save's id,
  // which the server's send also uses; the payment step then fires no second start.
  const handleUnfinishedSaved = useCallback(
    (answer: UnfinishedSaveAnswer, name: string | null, email: string | null): void => {
      if (eventId === null) return;
      fireUnfinishedEarlyCheckoutStart({
        answer,
        unfinishedKey,
        eventId,
        brandId: event?.brandId ?? brand?.id,
        value: totals.subtotal,
        currency: totals.currency,
        name,
        email,
      });
    },
    [eventId, unfinishedKey, event?.brandId, brand?.id, totals.subtotal, totals.currency],
  );

  const handleContinue = useCallback(async (
    // #4514 wave 5 — the Questions step's answers (undefined: no step shown).
    formAnswers?: CheckoutBrandFormAnswers | null,
  ): Promise<void> => {
    // Mark all fields touched so any validation errors render
    revealAllFieldErrors();
    if (!validation.isValid) return;
    // META-ORCH-1161 Sub-A.2 (DEC-186) — the bundled consent box is mandatory.
    // Fields valid but box unchecked → surface the helper (no dead tap).
    if (!termsAccepted) {
      setConsentHintVisible(true);
      return;
    }
    if (eventId === null || quote === null || quoteStatus !== "ready") return;
    // issue #2689 — CLAIM THE SUBMIT BEFORE ANY AWAIT. This is the whole bug.
    //
    // `setSubmitting(true)` used to live below the consent write, which is a
    // network round trip. For its full duration — measured at 2.0s and 2.7s in
    // production — the button stayed enabled, unspinnered and re-entrant, so the
    // screen carried NO evidence that the first tap had registered. People tapped
    // again, exactly as anyone would. Every buyer shown a failure had tapped
    // twice; every buyer shown success had tapped once. 5 of 8, all holding a
    // valid ticket they were told they did not have.
    //
    // The consent write is documented as non-blocking, and it is — for
    // CORRECTNESS. It was fully blocking for FEEDBACK. Someone reasoned about
    // the failure case and never about the waiting case.
    if (submitInFlight.current) return;
    submitInFlight.current = true;
    setSubmitting(true);
    setSubmitError(null);

    // #3859 — purchase acceptance records transactional scope only. Optional
    // marketing is a second affirmative act and therefore a second audit write.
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
        // #3524 — the route param we already hold. The server resolves the host
        // from it, so the legal record says WHICH business the buyer agreed to
        // hear from instead of recording the grant Mingla-globally. Nothing else
        // on this path changes: the write still happens before the order exists
        // and is still non-blocking (#2689's ordering and submitInFlight guard).
        eventId,
      });
      if (!consentResult.ok) {
        console.error(
          "[checkout-buyer] consent_records write failed (proceeding; checkbox act stands)",
        );
      }
      // #4273: no marketing record is written here any more. Buying opts the
      // buyer in; the order ingest records that grant (purchase_auto_optin)
      // unless they have opted out.
    } catch (consentErr) {
      console.error("[checkout-buyer] consent write threw", consentErr);
    }

    if (totals.isFree) {
      try {
        // issue #2135 — forward the chosen occurrence ONLY when present, the
        // same shape the paid path uses. Without this a free multi-date guest
        // picks a day, sees it on the page and in the cart, and still lands an
        // order with `event_date_id = NULL` — which silently books them onto the
        // master date and makes per-day guest counts wrong for the whole event.
        // issue #2150 — present the buyer status token from THIS guest's
        // earlier submit for this event, when the tab still holds one. It is
        // the only thing that distinguishes the guest resubmitting from
        // someone who merely knows their email and phone, so without it the
        // server refuses to hand back the order and its QR payloads (it still
        // refuses to mint a duplicate either way).
        // Same web-scoped accessor shape `payment.tsx` uses for this helper.
        // On native `sessionStorage` is simply absent and the helpers no-op.
        const storage =
          Platform.OS === "web"
            ? (globalThis as unknown as { sessionStorage?: Storage })
                .sessionStorage
            : undefined;
        // issue #2337 — TWO sources of possession, in order.
        //
        // `sessionStorage` is WEB-ONLY and per-tab: `Platform.OS === "web"`
        // above means `storage` is `undefined` on iOS and Android, so a native
        // guest could NEVER present a token, and every native resubmit of a
        // completed free reservation was refused with
        // `free_reservation_already_exists` — the 409 that #2337 was rendering
        // as "this free ticket is no longer available".
        //
        // The cart's own `result` already carries the token (#2323 put it
        // there), it survives navigation inside this app session on EVERY
        // platform, and it is the same secret the storage copy holds. Present
        // it when there is no stored one, and the server hands the guest their
        // existing reservation back — which is how "take them to it" actually
        // happens: the replay answers `free_completed` with the real passes and
        // the flow below routes to /confirm.
        //
        // The SERVER decides whether the token belongs to this reservation
        // (`issue_2150_free_replay_disclosure_authorized` compares its hash
        // against THIS session's). A token from some other event simply fails
        // that comparison, so the client never has to guess at identity.
        const heldToken =
          readCheckoutResumePayload(storage, eventId)?.buyerStatusToken ??
          cartResult?.buyerStatusToken ??
          "";
        // #2879 / #2947 slice 3 — web only, single-tier carts only. Multi-tier
        // stays on the quiet path; native 1.1.6 must never opt in (SPEC Q3).
        const distinctTiers = new Set(lines.map((l) => l.ticketTypeId));
        const queueOptIn =
          Platform.OS === "web" &&
          distinctTiers.size === 1 &&
          ticketLinkToken === null
            ? queueContractOptInFields(lines[0]?.ticketTypeId, {
                enabled: true,
              })
            : {};
        const result = await createTicketCheckout({
          eventId,
          brandId: event?.brandId ?? brand?.id,
          ...(ticketLinkToken !== null ? { ticketLinkToken } : {}),
          buyer:
            formAnswers === undefined ? buyer : { ...buyer, brandForm: formAnswers },
          lines,
          discountCode,
          quoteDigest: quote.quoteDigest,
          quoteListDigest: quote.quoteListDigest,
          // issue #2689 — SAY WHICH SURFACE THIS IS. Omitting it made the edge
          // apply its back-compat fallback, which labels anything unrecognised
          // "native" — so every free WEB claim was recorded as native. That is
          // what sent the first triage of this issue to Explorer, the one app
          // that CANNOT produce the bug, while the real defect sat in this file.
          // The user agents said mobile Safari all along; our own telemetry
          // disagreed. The fallback stays for older builds; this build stops
          // relying on it.
          surface: Platform.OS === "web" ? "web" : "native",
          // issue #3281 — every surface claims through contract v2, so a free
          // native order carries its extras and dates like buyer web does.
          checkoutContractVersion: 2 as const,
          checkoutAttemptId: checkoutAttemptIdFor({
            eventId,
            surface: Platform.OS === "web" ? "web" : "native",
            ticketLinkToken,
          }),
          ...(heldToken.length > 0 ? { buyerStatusToken: heldToken } : {}),
          ...(eventDateId !== null ? { eventDateId } : {}),
          // issue #2160 — forward the chosen day SET. Empty => byte-identical
          // request. The server derives the payout anchor and applies the
          // event's pricing mode; the client never nominates either.
          ...(eventDateIds.length > 0 ? { eventDateIds } : {}),
          ...queueOptIn,
        });
        // #2947 slice 3 — waiting-room / waitlist outcomes (web opt-in only).
        if (result.kind === "queued") {
          if (storage !== undefined) {
            try {
              writeCheckoutResumePayload(storage, eventId, {
                checkoutSessionId: result.checkoutSessionId,
                buyerStatusToken: result.buyerStatusToken,
                lines,
                buyer,
              });
            } catch {
              // Best-effort; queue screen still has query params + device token.
            }
          }
          router.replace(
            `/checkout/${eventId}/queue?ahead=${result.aheadOfYou}&wait=${result.estimatedWaitSeconds}&gettingOne=${result.gettingOne ? "1" : "0"}` as never,
          );
          return;
        }
        if (result.kind === "waitlist_offered") {
          router.replace(
            `/checkout/${eventId}/waitlist?position=${result.positionInWaitlist}` as never,
          );
          return;
        }
        // issue #2150 — the guest already holds this reservation and this
        // request could not prove it is theirs. NOT an error: nothing failed
        // and nothing was duplicated. Tell them the truth and stop — there is
        // deliberately no order payload to take to the confirm screen.
        if (isFreeAlreadyReserved(result)) {
          setSubmitError(FREE_CHECKOUT_ALREADY_RESERVED_MESSAGE);
          return;
        }
        if (result.kind !== "free_completed") {
          throw new Error("Free checkout unexpectedly required payment.");
        }
        // issue #2136 [free-ticket checkout] — the envelope is only a
        // confirmation if it actually carries an order AND its issued tickets.
        // `result.tickets.map(...)` used to run unguarded, so a server envelope
        // with no tickets threw a raw TypeError into the guest's face. Refusing
        // the envelope is deliberate: navigating to the confirm screen for a
        // ticket that was never minted would hide the failure instead.
        if (!isCompletedFreeOrder(result)) {
          throw new Error(FREE_CHECKOUT_FAILED_MESSAGE);
        }
        // issue #2150 — persist the buyer status token so a refresh or a
        // back-navigation can still PROVE this reservation belongs to this
        // guest. Without this the token exists only in the in-flight response
        // and every legitimate resubmit would be indistinguishable from an
        // attacker who knows the guest's email and phone. Best-effort: a
        // storage failure must never fail a reservation that already exists.
        if (
          storage !== undefined &&
          typeof result.buyerStatusToken === "string" &&
          result.buyerStatusToken.length > 0
        ) {
          try {
            writeCheckoutResumePayload(storage, eventId, {
              checkoutSessionId: result.checkoutSessionId,
              buyerStatusToken: result.buyerStatusToken,
              lines,
              buyer,
            });
          } catch (persistErr) {
            console.error(
              "[checkout-buyer] #2150 status-token persist failed (proceeding)",
              persistErr,
            );
          }
        }
        recordResult({
          orderId: result.orderId,
          ticketIds: result.tickets.map((ticket) => ticket.ticketId),
          checkoutSessionId: result.checkoutSessionId,
          // issue #2323 — carry the possession proof onto the order. The free
          // path lands on /confirm with NO query string, so the confirm screen
          // has no other way to reach the buyer status token and could never
          // mint the attendance claim link. Measured: 9 of 9 free production
          // orders had `attendance_identity_claim_armed_at` NULL.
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
        router.replace(`/checkout/${eventId}/confirm` as never);
      } catch (error) {
        // issue #2337 — the server said the guest ALREADY HOLDS this
        // reservation and this request could not prove it is theirs.
        //
        // This arm exists because `isFreeAlreadyReserved(result)` above is
        // unreachable: it narrows a 200 envelope with `kind:
        // "free_already_reserved"`, and `ticket-checkout-create` has never
        // emitted one — it answers HTTP 409 `free_reservation_already_exists`,
        // which THROWS, landing here. So #2150's copy was never once shown; the
        // status-keyed mapper turned it into "this free ticket is no longer
        // available", which is the #2337 report.
        //
        // Told the truth in the ONE place a guest can act on it, and never
        // handed an order it did not prove it owns. The route to the pass is
        // the possession fallback above, not a disclosure here.
        if (isFreeReservationAlreadyExists(error)) {
          setSubmitError(FREE_CHECKOUT_ALREADY_RESERVED_MESSAGE);
          return;
        }
        // #4514 wave 5 — the server wants the page's questions answered (or
        // saw another version): reopen the step with the answers kept.
        // Only the three form refusals: a server failure of the check or the
        // stash is the normal retryable error below, never a dead-end step.
        const formCode = formRefusalOf((error as { code?: string } | null)?.code);
        if (formCode !== null) {
          setFormRefusal(formCode);
          setQuestionsOpen(true);
          return;
        }
        // issue #2136 — never render a raw runtime string. #2337 — and never
        // render a claim the server did not make: `freeCheckoutErrorMessage` is
        // total AND keys on the bounded token, so an unidentified 409 says
        // something true and non-specific rather than "sold out".
        // issue #3281 — an extra changed after the quote; the tickets step
        // names which one.
        if (/^extras?_/.test((error as { code?: string } | null)?.code ?? "")) {
          setSubmitError(EXTRAS_CHANGED_MESSAGE);
          return;
        }
        // #4514 — a server failure of the form check or stash happened before
        // any reservation: the normal retryable error, never the step.
        if (BRAND_FORM_SERVER_FAILURE.test((error as { code?: string } | null)?.code ?? "")) {
          setSubmitError(FREE_CHECKOUT_FAILED_MESSAGE);
          return;
        }
        setSubmitError(freeCheckoutErrorMessage(error));
      } finally {
        submitInFlight.current = false;
        setSubmitting(false);
      }
      return;
    }
    // issue #2689 — the PAID rail had no guard at all: it awaited the consent
    // write and then navigated, so a second tap during that same dead window ran
    // a second consent write and a second push. The guard above now covers both
    // rails.
    //
    // RELEASED IMMEDIATELY AFTER THE PUSH, deliberately. The whole defect lives
    // in the window BEFORE navigation — the seconds when the screen looks idle
    // and the guest taps again. Once /payment is on screen there is no button
    // here to press. Holding the guard past this point would only strand a guest
    // who navigates back on a permanently dead button, which is a worse bug than
    // the one being fixed: a stack push leaves this screen MOUNTED, so the ref
    // would survive the return.
    if (ticketLinkToken === null) {
      // Preserve the canonical paid-checkout navigation seam. Besides keeping
      // ordinary buyers byte-for-behaviour compatible, #2689's source-order
      // guard proves this push remains after the synchronous submit claim.
      router.push(`/checkout/${eventId}/payment` as never);
      submitInFlight.current = false;
      setSubmitting(false);
      return;
    }
    router.push(
      `/checkout/${eventId}/payment?ticketLink=${encodeURIComponent(ticketLinkToken)}` as never,
    );
    submitInFlight.current = false;
    setSubmitting(false);
  }, [
    validation.isValid,
    revealAllFieldErrors,
    termsAccepted,
    phoneCountry,
    eventId,
    totals.isFree,
    discountCode,
    quote,
    quoteStatus,
    lines,
    buyer,
    // issue #2135 — the chosen occurrence is read inside this handler.
    eventDateId,
    eventDateIds,
    // issue #2337 — the handler reads the cart's held buyer status token.
    cartResult,
    ticketLinkToken,
    checkoutAttemptIdFor,
    brand?.id,
    event?.brandId,
    recordResult,
    router,
  ]);

  const finalLabel = totals.isFree
    ? "Reserve free ticket"
    : "Continue to payment";
  // #4514 wave 5 — with a Questions step, Details only continues to it.
  const continueLabel = hasFormStep ? "Continue" : finalLabel;

  // #4514 wave 5 — Details › Questions: the same field and terms checks as
  // the final submit, then the step opens; without a form, submit as before.
  const handleDetailsContinue = useCallback((): void => {
    commitQuoteContact();
    if (!hasFormStep) {
      void handleContinue();
      return;
    }
    revealAllFieldErrors();
    if (!validation.isValid) return;
    if (!termsAccepted) {
      setConsentHintVisible(true);
      return;
    }
    setQuestionsOpen(true);
  }, [commitQuoteContact, hasFormStep, handleContinue, revealAllFieldErrors, validation.isValid, termsAccepted]);

  const handleQuestionsContinue = useCallback(
    (answers: CheckoutBrandFormAnswers | null): void => {
      setFormRefusal(null);
      setBuyer({ brandForm: answers });
      void handleContinue(answers);
    },
    [setBuyer, handleContinue],
  );

  // META-ORCH-1161 Sub-A.2 (DEC-186) — single source of the Pay-button gate so
  // the visual disabled state, the pointer-events pass-through, and the
  // tap-capture overlay all agree.
  const continueDisabled =
    !authReady ||
    quoteStatus !== "ready" ||
    isContinueDisabled({
      fieldsValid: validation.isValid,
      termsAccepted,
      submitting,
    });

  if (event === null || hasNoLines) {
    // Render an empty shell — useEffect above redirects on the next tick.
    return (
      <View style={styles.host}>
        <CheckoutHeader
          stepIndex={1}
          totalSteps={3}
          title="Your details"
          onBack={handleBack}
        />
      </View>
    );
  }

  if (questionsOpen && eventId !== null) {
    return (
      <View style={styles.host}>
        <CheckoutHeader
          stepIndex={2}
          totalSteps={4}
          stepNames={FORM_STEP_NAMES}
          title="A few questions"
          onBack={() => setQuestionsOpen(false)}
        />
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[
            styles.scrollContent,
            { paddingBottom: insets.bottom + space[6] },
          ]}
          keyboardShouldPersistTaps="handled"
        >
          <React.Suspense fallback={null}>
            <CheckoutQuestionsStep
              eventId={eventId}
              ticketLinkToken={ticketLinkToken}
              visible
              value={buyer.brandForm ?? null}
              onChange={(next) => setBuyer({ brandForm: next })}
              onProbe={setFormProbe}
              refusal={formRefusal}
              onContinue={handleQuestionsContinue}
              continueLabel={finalLabel}
              submitting={submitting}
              submitError={submitError}
              onBackToEvent={handleBackToEvent}
            />
          </React.Suspense>
        </ScrollView>
      </View>
    );
  }

  return (
    <View style={styles.host}>
      <CheckoutHeader
        stepIndex={1}
        totalSteps={hasFormStep ? 4 : 3}
        {...(hasFormStep ? { stepNames: FORM_STEP_NAMES } : {})}
        title="Your details"
        onBack={handleBack}
      />
      {eventId !== null ? (
        <React.Suspense fallback={null}>
          <CheckoutQuestionsStep
            eventId={eventId}
            ticketLinkToken={ticketLinkToken}
            visible={false}
            value={null}
            onChange={() => undefined}
            onProbe={setFormProbe}
            refusal={null}
            onContinue={() => undefined}
            continueLabel={finalLabel}
            submitting={false}
          />
        </React.Suspense>
      ) : null}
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
        {resumeWelcome !== null ? (
          <View
            style={styles.resumeWelcome}
            testID="issue-4928-resume-welcome"
            accessibilityLiveRegion="polite"
          >
            <Icon name="check" size={16} color={color.success} />
            <Text style={styles.resumeWelcomeText}>
              {resumeWelcomeCopy(resumeWelcome.firstName, resumeWelcome.trimmed === true)}
            </Text>
          </View>
        ) : null}
        {/* #4420 wave 2 (§4.1) — phone: the offering this step belongs to. */}
        <CheckoutOfferingStrip
          wide={stripWide}
          title={event.name.trim().length > 0 ? event.name : "Untitled event"}
          eyebrow={withZoneName(
            resolveChosenDaysLine(
              event,
              publicEventQuery.data?.occurrences ?? [],
              eventDateIds,
            ),
            event.timezone,
          )}
          byline={brand?.displayName ?? null}
          coverUrl={event.coverMediaUrl ?? null}
        />
        {/* Order summary recap */}
        <Pressable
          onPress={handleBack}
          accessibilityRole="button"
          accessibilityLabel="Edit ticket selection"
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
            <SavedTick
              status={unfinished.statuses.name}
              field="Full name"
              testID="checkout-buyer-name-saved"
            />
          </View>
          <Input
            value={buyer.name}
            onChangeText={handleNameChange}
            variant="text"
            placeholder="Full name"
            accessibilityLabel="Full name, required"
            onBlur={() => {
              blurField("name");
              unfinished.blur("name");
            }}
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
            <SavedTick
              status={unfinished.statuses.email}
              field="Email"
              testID="checkout-buyer-email-saved"
            />
          </View>
          <Input
            value={buyer.email}
            onChangeText={handleEmailChange}
            variant="email"
            placeholder="Email"
            accessibilityLabel="Email address, required"
            onBlur={() => {
              blurField("email");
              unfinished.blur("email");
            }}
          />
          <FieldErrorLine
            message={visibleErrors.email}
            style={styles.errorText}
            testID="checkout-buyer-email-error"
          />
        </View>

        {/* Phone — ORCH-0847 Phase B PhoneInput with country picker */}
        <View style={styles.fieldWrap}>
          <View style={styles.fieldLabelRow}>
            <Text style={styles.fieldLabel}>Mobile number</Text>
            <Text style={styles.required}>*</Text>
            <SavedTick
              status={unfinished.statuses.phone}
              field="Mobile number"
              testID="checkout-buyer-phone-saved"
            />
          </View>
          <PhoneInput
            showDoneAccessory={false}
            value={phoneLocal}
            countryCode={phoneCountry}
            onChangePhone={handlePhoneLocalChange}
            onChangeCountry={handlePhoneCountryChange}
            onBlur={() => {
              blurField("phone");
              unfinished.blur("phone");
            }}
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
          {BUYER_CLAIM_COPY.checkoutPromise.ticket}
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
            !authReady && styles.checkboxRowPressed,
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
        {submitError !== null ? (
          <Text style={styles.errorText}>{submitError}</Text>
        ) : null}
        {/* issue #3281 — the quote refused an extra (it sold out, say), so the
            button stays off; say why and take the guest back to change it. */}
        {quoteStatus === "error" && /extras?_/.test(quoteErrorCode ?? "") ? (
          <Text
            style={styles.errorText}
            accessibilityRole="button"
            testID="issue-3281-extras-changed"
            onPress={(): void =>
              router.replace(
                // The tickets step reads the chosen dates from its route.
                `/checkout/${eventId}?${new URLSearchParams({
                  ...(eventDateIds.length > 0
                    ? { eventDateIds: eventDateIds.join(",") }
                    : eventDateId !== null
                      ? { eventDateId }
                      : {}),
                  ...(ticketLinkToken !== null
                    ? { ticketLink: ticketLinkToken }
                    : {}),
                }).toString()}` as never,
              )
            }
          >
            {EXTRAS_CHANGED_MESSAGE}
          </Text>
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
        {/* META-ORCH-1161 Sub-A.2 (DEC-186) — the Pay button stays VISUALLY
            greyed until fields are valid AND the consent box is checked, but a
            tap on the greyed button is CAPTURED by this Pressable overlay and
            surfaces the "Please agree to continue." helper + checkbox flash
            (DESIGN §S3.4 — never a silent dead tap). When the button is
            enabled, the inner Button claims the touch responder and its own
            onPress fires; the outer onPress is a no-op while enabled. */}
        <Pressable
          onPress={
            continueDisabled
              ? (): void => {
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
                }
              : undefined
          }
          accessibilityRole="button"
          accessibilityLabel={continueLabel}
          accessibilityElementsHidden={false}
        >
          <View pointerEvents={continueDisabled ? "none" : "auto"}>
            <Button
              label={continueLabel}
              onPress={handleDetailsContinue}
              variant="primary"
              accentColor={ctaAccent}
              accentGradient={ctaAccentGradient}
              size="lg"
              fullWidth
              loading={submitting}
              disabled={continueDisabled}
            />
          </View>
        </Pressable>
      </View>
    </View>
  );
}

const styles = checkoutStyles(() => StyleSheet.create({
  host: {
    flex: 1,
    backgroundColor: color.canvas,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: space[6],
    paddingTop: space[4],
  },
  // Order summary recap
  summaryWrap: {
    marginBottom: space[6],
  },
  summaryPressed: {
    opacity: 0.7,
  },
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
  summaryEditText: {
    fontSize: 12,
    fontWeight: "600",
    color: color.accent,
  },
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
  // Section label
  sectionLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: color.text3,
    letterSpacing: 1.4,
    marginBottom: space[2],
  },
  // Field wrappers
  fieldWrap: {
    marginBottom: space[4],
  },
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
  // ORCH-0847 Phase B — labeled field header with required asterisk.
  fieldLabelRow: {
    flexDirection: "row",
    alignItems: "baseline",
    marginBottom: 6,
    gap: 4,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: "500",
    color: color.text2,
  },
  required: {
    fontSize: 13,
    fontWeight: "600",
    color: color.danger,
  },
  // #4928 S2 — "Back from a reminder" (design §1): the success wash with a check.
  resumeWelcome: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space[2],
    backgroundColor: color.successTint,
    borderColor: color.success,
    borderWidth: 1,
    borderRadius: radiusTokens.md,
    paddingHorizontal: space[3],
    paddingVertical: space[2] + 2,
    marginBottom: space[4],
  },
  resumeWelcomeText: {
    flex: 1,
    color: color.successText,
    fontSize: 13,
    lineHeight: 18,
  },
  // #4928 — "Saved" / "Not saved yet" beside a field label.
  savedTick: {
    marginLeft: "auto",
    fontSize: 12,
    fontWeight: "500",
    color: color.text2,
  },
  savedTickPending: {
    fontWeight: "400",
  },
  errorText: {
    marginTop: 6,
    fontSize: 12,
    color: color.danger,
    fontWeight: "500",
  },
  // Checkbox row
  checkboxRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: space[2],
    gap: space[2],
    marginTop: space[1],
  },
  checkboxRowPressed: {
    opacity: 0.7,
  },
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
  // META-ORCH-1161 Sub-A.2 — underlined "terms and conditions" link on the dark
  // checkout canvas (warm-orange + underline = two non-color affordances).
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
  // Red flash on the box when the buyer taps a disabled Pay with the box
  // unchecked (DESIGN §S3.4 — never a silent dead tap).
  checkboxBoxFlash: {
    borderColor: color.danger,
  },
  consentRequiredHint: {
    marginTop: 6,
    fontSize: 12,
    color: color.danger,
    fontWeight: "500",
  },
  // Sticky bottom bar
  bottomBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: space[4],
    paddingHorizontal: space[6],
    backgroundColor: materials.chrome.glassFill,
    borderTopWidth: 1,
    borderTopColor: color.line,
  },
  // When keyboard is up, hide the absolute-positioned bottom bar
  // so it doesn't sit between focused input and keyboard.
  // SmartScrollView (KeyboardAwareScrollView) brings the focused field
  // into view above the keyboard.
  bottomBarHidden: {
    transform: [{ translateY: 200 }],
  },
  totalRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    marginBottom: space[2],
  },
  totalLabel: {
    fontSize: 13,
    color: color.text3,
    fontWeight: "500",
  },
  totalValue: {
    fontSize: 20,
    color: color.text1,
    fontWeight: "700",
    letterSpacing: -0.3,
  },
}));
