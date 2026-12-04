/**
 * BrandOnboardView — Stripe Connect Express onboarding entry point.
 *
 * Per SPEC_BIZ_CYCLE_B2A_STRIPE_CONNECT_ONBOARDING.md §4.5.1.
 *
 * Replaces the Cycle 2 simulated state machine with the real flow:
 *  - Calls brand-stripe-onboard edge fn → Mingla-hosted onboarding URL
 *  - Host web assigns the Mingla-hosted onboarding page (same tab)
 *  - #4389 S-11: on iPhone/Android the secure setup opens as the NATIVE
 *    full-screen component (ConnectOnboardingNative) when the server switch
 *    biz_native_connect_onboarding is on and the native module is linked.
 *  - #4736: a phone NEVER opens a browser (I-4736-PHONE-NO-BROWSER-BANK).
 *    Flag off, module missing, a load error or a timeout show the in-app
 *    failure / paused state (ConnectSetupFailedState) and are reported.
 *  - On dismiss: refreshes status from server; transitions state machine
 *  - DELETED: long-press dev gesture (R-NEW-6 production back-door mitigation)
 *  - DELETED: 1.5s simulated delay (was fake)
 *
 * State machine (9 states + 2 mount bypasses) — expanded from SPEC §4.5.1
 * 6-state proposal per /ui-ux-pro-max design review (IMPL Phase 8 pre-flight):
 *
 *  Mount bypasses:
 *    - checking-status: cached active brand waits for live Stripe confirmation
 *    - already-active: live Stripe status is active; render success + redirect
 *    - permission-denied: caller lacks finance_manager rank
 *
 *  Active states:
 *    idle → starting → in-flight → {
 *      complete-active   (status=active; verified; immediate)
 *      complete-verifying (status=onboarding; awaiting Stripe verification)
 *      needs-information (status=restricted; actionable Stripe requirements)
 *      cancelled         (browser dismissed without completing)
 *      session-expired   (Stripe AccountSession TTL exceeded)
 *      failed-network    (mutation failed before browser opened)
 *      failed-stripe     (terminal Stripe rejection)
 *      email-required    (#3208 — no usable organiser email; Stripe never called)
 *    }
 *
 * Trust signals (per design review):
 *  - "Powered by Stripe" footer in idle state
 *  - "Your bank details go directly to Stripe — Mingla never sees them" reassurance
 *  - Time estimate "Takes about 5 minutes"
 *  - Prerequisites list (tax ID, bank, ID)
 *  - Support email link in in-flight + failed states
 *
 * Accessibility (I-38 + I-39 + I-40 motion):
 *  - accessibilityLabel on every Pressable
 *  - AccessibilityInfo.announceForAccessibility on state changes
 *  - Spinner respects iOS Reduce Motion via existing kit Spinner primitive
 *  - Haptics on state transitions (success/warning/error)
 *
 * Per J-A10 spec §3.6 + B2a SPEC §4.5.1.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
// #1834 [keyboard-blocks-bank-field] — the body ScrollView routes through the
// canonical SmartScrollView wrapper (ORCH-0892-B: native = the keyboard
// library's KeyboardAwareScrollView with the inherited DEFAULT_BOTTOM_OFFSET —
// Done bar + Input chrome + 12 visible clearance, derived per platform in the
// wrapper; web = plain RN ScrollView, a no-op).
// Plain react-native ScrollView subscribes to nothing, so the Nigerian bank
// form's account-number Input sat under the keyboard + Done bar with zero
// scroll on focus. Focused-field avoidance is owned by the wrapper — no
// bespoke KAV plumbing here, and no explicit bottomOffset (forking the
// constant is what breaks the ORCH-1165 clearance invariant).
import { ScrollView } from "../../wrappers/SmartScrollView";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";

import {
  color,
  size,
  space,
  type,
} from "../../constants/designSystem";
import type { Brand } from "../../store/currentBrandStore";
import { useStartBrandStripeOnboarding } from "../../hooks/useStartBrandStripeOnboarding";
import {
  useBrandStripeStatus,
  brandStripeStatusKeys,
} from "../../hooks/useBrandStripeStatus";
import { useQueryClient } from "@tanstack/react-query";
import { useBrandStripeAccountSession } from "../../hooks/useBrandStripeAccountSession";
import { describeUserFacingError } from "../../utils/paidPublishGuards";
// The two "add a bank" strings are restated here on purpose: importing them
// from utils/brandPayoutVisibility makes that module (and the payout breakdown
// it pulls in) shared between two lazily loaded screens, and the bundler then
// moves all of it into the start-up chunk every visitor downloads (+7.9 KB,
// measured). The copy is pinned to its owner by the #3645 bank-setup suite.
const SELLING_ADD_BANK_CTA = "Add bank";
const ADD_BANK_OPEN_FAILED_COPY = "We couldn't open bank setup. Try again.";
const SELLING_ADD_BANK_SUB =
  "You can keep selling. Your money waits until you add a bank.";

import { Button } from "../ui/Button";
import { TapToPayOnboardingCard } from "../door/tap/TapToPayOnboardingCard";
import { GlassCard } from "../ui/GlassCard";
import { Icon } from "../ui/Icon";
import { Spinner } from "../ui/Spinner";
import { BrandStripeCountryPicker } from "./BrandStripeCountryPicker";
import { BRAND_ONBOARD_COPY } from "./brandOnboardCopy";
import { flagEmoji, payoutCountryOption } from "./payoutCountryOptions";
import { MinglaToSAcceptanceGate } from "../onboarding/MinglaToSAcceptanceGate";
import { useAuth } from "../../context/AuthContext";
import {
  classifyStripeOnboardingOutcome,
  deriveStripeOnboardingEntryState,
  type StripeOnboardingOutcome,
  type StripeRequirementsShape,
} from "../../utils/stripeOnboardingOutcome";
import { settleStripeStatus } from "../../utils/stripeStatusSettlement";
import {
  getStripeCountryLockedCopy,
  getStripeCountryReplaceableCopy,
  isStripeCountryPickerLocked,
  mapStripeStatusErrorToViewState,
  classifyBrandOnboardingStartError,
} from "../../utils/brandStripeUiState";
// #1863 — a 403 is a permission boundary, not a transport failure, and not a
// program error. One exported copy pair, shared with the route gate.
// #3208 — the start-onboarding error decision moved into
// `classifyBrandOnboardingStartError`; the no-email copy has one owner.
import {
  BRAND_EMAIL_REQUIRED_SUB,
  BRAND_EMAIL_REQUIRED_TITLE,
} from "../../utils/edgeFunctionErrors";
import {
  BRAND_PAYMENTS_DENIED_BODY,
  BRAND_PAYMENTS_DENIED_TITLE,
} from "../../utils/brandPaymentsPermission";
import { BrandPaystackOnboardView } from "./LazyBrandPaystackOnboardView";
import {
  resolveBankConnectRail,
  resolveBankConnectRailForCountry,
  resolveBankSetupSeedCountry,
} from "../../utils/bankConnectRail";
import {
  healRememberedPayoutCountry,
  rememberBrandPayoutCountry,
} from "../../services/brandPayoutCountryService";
import { SignedInNotFoundNotice } from "../auth/SignedInNotFoundNotice";
// #3259 — names the signed-in account on the settled-null brand branch below.
import { useSwitchAccount } from "../../hooks/useSwitchAccount";
// #3645 — NG country pick must stamp hold cutover via select_provider without
// waiting for bank details (sell-before-bank).
// Two imports from one module on purpose: the first line is pinned verbatim by
// issue_3645_ng_select_provider.source.test.ts (append-only suite).
/* eslint-disable import/no-duplicates */
import { useSelectPaystackProvider } from "../../hooks/useBrandPaystack";
import { useClearPaystackProvider } from "../../hooks/useBrandPaystack";
/* eslint-enable import/no-duplicates */
import { describePayoutCountrySwitchFailure } from "../../utils/payoutCountrySwitchCopy";
import { buildBankSetupWebReturnUrl } from "../../utils/bankSetupReturn";
import {
  buildAccountManagementWebReturnUrl,
  isSafeAccountManagementTargetUrl,
} from "../../utils/accountManagementOpen";
import { refreshAfterBankCountryChange, refreshBrandPaymentState } from "../../hooks/brandPaymentStateRefresh";
// #4389 S-11 — native secure setup behind the server kill switch.
import {
  ConnectOnboardingNative,
  isNativeConnectModuleAvailable,
} from "../stripe/ConnectOnboardingNative";
import {
  decideBrandSetupExit,
  decideConnectOnboardingSurface,
  nativeConnectLoadErrorMessage,
  secureSetupFailureReason,
  unavailableSurfaceReason,
  type NativeConnectExit,
  type SecureSetupFailureReason,
  type SecureSetupSurface,
} from "../stripe/nativeConnectOnboarding";
import { useNativeConnectOnboardingRelease } from "../../hooks/useNativeConnectOnboardingRelease";
// #4736 — the in-app answer when secure setup cannot open on a phone.
import { ConnectSetupFailedState } from "../stripe/ConnectSetupFailedState";
// #4736 (OD-1 b) — Add bank on a phone: the native payouts component in the app.
import { NativePayoutsFlow } from "../stripe/NativePayoutsFlow";
import { secureSetupT } from "../stripe/secureSetupCopy";
import { fetchBrandStripeAccountSession } from "../../services/brandStripeAccountSessionService";
import type { ComputerStopGapKind } from "../stripe/secureSetupCopy";
import { reportSecureSetupFailure } from "./brandSetupAnalytics";
// #4736 S4 — change the bank country from Payments (phones). The sheet is
// required on use (its Sheet primitive must not load with this screen).
import { BankCountryLockedNote } from "./BankCountryLockedNote";
import type { ChangeBankCountrySheetProps } from "./ChangeBankCountrySheet";
const loadChangeBankCountrySheet = (): React.FC<ChangeBankCountrySheetProps> =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require("./ChangeBankCountrySheet") as typeof import("./ChangeBankCountrySheet")).ChangeBankCountrySheet;
import { invalidateBrand } from "../../hooks/useBrandSetupChecklist";
import {
  bankCountryChangeKeys,
  bankCountryChangeView,
  useBankCountryChangeStatus,
  type BankCountryChangeView,
} from "../../hooks/useBankCountryChangeStatus";
import { useNetInfoSafe } from "../../lib/netinfoSafe";

const RETURN_DEEP_LINK = "mingla-business://onboarding-complete" as const;
/** #4736 — the country list's sheet close (240 ms) plus margin. */
export const COUNTRY_LIST_CLOSE_MS = 400;

/** #4736 — what the phone shows instead of a browser. */
interface SecureSetupFailure {
  variant: "failed" | "paused" | "computer";
  surface: SecureSetupSurface;
  computerKind?: ComputerStopGapKind;
}

/** "flag_off" and a missing module are a pause, not something Try again fixes. */
const failureVariantForReason = (reason: SecureSetupFailureReason): "failed" | "paused" =>
  reason === "flag_off" || reason === "native_unavailable" ? "paused" : "failed";
// #3645 — there is NO default country. Bank setup opens on the country the
// host chose (see `resolveBankSetupSeedCountry`) or on nothing at all.
// orch-strict-grep-allow stripe-country-out-of-scope — Nigeria is the Paystack rail, deliberately outside the Stripe allowlist.
const NIGERIA_COUNTRY = "NG" as const;
// META-ORCH-1076 — Nigeria is a Paystack (not Stripe) payout region, surfaced as
// an extra picker option. orch-strict-grep-allow stripe-country-out-of-scope —
// NG routes to Paystack, never the Stripe allowlist.
const PAYSTACK_PICKER_OPTIONS = [
  { code: "NG", name: "Nigeria", currency: "NGN", sublabel: "Bank transfer" },
] as const;
// B2a Path C V3 forensics C-3: was support@mingla.com — domain not Mingla-owned.
const SUPPORT_EMAIL = "support@usemingla.com" as const;
const SUPPORT_MAILTO = `mailto:${SUPPORT_EMAIL}` as const;

// #948 W2 parity: keep the legacy route's web URL guards local so its screen
// graph does not share the bank-first route-only funnel module. These checks
// intentionally mirror the canonical, directly-tested bankConnectFunnel rules.
function buildLegacyWebReturnUrl(origin: string, brandId: string): string {
  const parsedOrigin = new URL(origin);
  if (parsedOrigin.protocol !== "https:") {
    throw new Error("Bank setup requires a secure HTTPS page.");
  }
  return new URL(
    `/brand/${encodeURIComponent(brandId)}/payments`,
    parsedOrigin.origin,
  ).toString();
}

function isSafeLegacyOnboardingUrl(
  onboardingUrl: string,
  expectedOrigin: string,
): boolean {
  try {
    const parsed = new URL(onboardingUrl);
    const origin = new URL(expectedOrigin);
    return (
      parsed.protocol === "https:" &&
      parsed.origin === origin.origin &&
      parsed.pathname === "/connect-onboarding" &&
      (parsed.searchParams.get("session")?.trim().length ?? 0) > 0
    );
  } catch {
    return false;
  }
}

type ViewState =
  | "permission-denied"
  | "checking-status"
  | "settling-status"
  | "already-active"
  | "idle"
  | "starting"
  | "in-flight"
  | "complete-active"
  | "complete-verifying"
  | "needs-information"
  | "cancelled"
  | "session-expired"
  | "failed-network"
  | "failed-stripe"
  // #3208 — no usable organiser email; the server refused before Stripe.
  | "email-required";

export interface BrandOnboardViewProps {
  brand: Brand | null;
  onCancel: () => void;
  onAfterDone: () => void;
  /**
   * #3208 — opens Brand Edit scrolled to CONTACT. Offered only when setup is
   * refused for want of a usable email, since adding a brand contact email is
   * the fix. Optional: without it the state still renders, with support only.
   */
  onEditContact?: () => void;
  /**
   * #3645 — the card-rail country the organiser chose during brand creation.
   * Seeds the country picker ahead of the brand's address country. Ignored
   * unless it is a supported card-rail country.
   */
  initialCountry?: string | null;
  /**
   * #3645 — the creator screen the host came from, already validated by the
   * route (`sanitizeBankSetupReturnPath`). On web it becomes the URL hosted
   * bank setup returns to. Null keeps the payments page.
   */
  returnPath?: string | null;
  /**
   * #3645 — the host arrived BECAUSE they asked for a different country
   * ("Choose a different country" on Payments). The country list opens with
   * nothing chosen, and a brand with a Nigerian address is NOT switched
   * straight back to Nigeria. A brand with a payment account keeps its lock.
   */
  countryChoiceRequested?: boolean;
  /**
   * #4271 — opens Tap to Pay setup for this brand from the "all set" states. The
   * route owns navigation; without it the Tap to Pay card is not shown.
   */
  onOpenTapToPay?: () => void;
  /**
   * #4389 S-11 — where leaving the NATIVE secure setup goes. "finished" (the
   * account reports progress) and "closed-early" (no progress). Without it the
   * screen shows its own outcome states, exactly as after the browser sheet.
   */
  onNativeExit?: (exit: NativeConnectExit) => void;
  /**
   * #4389 — the host came from brand setup's "Get paid" step, which already
   * chose the bank country and took the Organiser Terms. The intro is skipped:
   * the secure setup opens by itself behind a short "Opening secure setup…".
   */
  fromSetup?: boolean;
}

/** Best-effort haptic — silently swallowed if unavailable. */
function fireHaptic(
  kind: "success" | "warning" | "error",
): void {
  try {
    const map = {
      success: Haptics.NotificationFeedbackType.Success,
      warning: Haptics.NotificationFeedbackType.Warning,
      error: Haptics.NotificationFeedbackType.Error,
    } as const;
    void Haptics.notificationAsync(map[kind]);
  } catch {
    // Haptics unavailable on web or simulator — silent skip
  }
}

/** Best-effort screen reader announcement. */
function announceForAccessibility(message: string): void {
  try {
    AccessibilityInfo.announceForAccessibility(message);
  } catch {
    // Skip on platforms without support
  }
}

function coerceRequirements(
  requirements: unknown,
): StripeRequirementsShape | null {
  if (requirements == null || typeof requirements !== "object") return null;
  return requirements as StripeRequirementsShape;
}

export const BrandOnboardView: React.FC<BrandOnboardViewProps> = ({
  brand,
  onCancel,
  onAfterDone,
  onEditContact,
  initialCountry = null,
  returnPath = null,
  countryChoiceRequested = false,
  onOpenTapToPay,
  onNativeExit,
  fromSetup = false,
}) => {
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const onboardMutation = useStartBrandStripeOnboarding();
  const { signedInEmail, onSwitchAccount } = useSwitchAccount();
  const statusQuery = useBrandStripeStatus(brand?.id ?? null);
  // #3645 — as bank setup is left (finished or abandoned), the screen the host
  // lands on re-reads the brand's payment state, so a creator's Publish enables
  // without a manual refresh.
  const brandIdForRefresh = brand?.id ?? null;
  useEffect(
    () => (): void => {
      refreshBrandPaymentState(queryClient, brandIdForRefresh);
    },
    [brandIdForRefresh, queryClient],
  );
  const startInProgressRef = useRef(false);
  // #4389 S-11 — the native secure setup session, when that surface is open.
  const nativeConnect = useNativeConnectOnboardingRelease(brand?.id ?? null);
  const [nativeSession, setNativeSession] = useState<{
    brandId: string;
    clientSecret: string;
    onboardingUrl: string;
  } | null>(null);
  // Set once the native screen reported a load error; cleared by Try again,
  // which mints a fresh session (#4736: never a browser on a phone).
  const nativeLoadFailedRef = useRef(false);
  // #4736 — the in-app failure / paused / computer state, and its reporting facts.
  const [secureSetupFailure, setSecureSetupFailure] = useState<SecureSetupFailure | null>(null);
  const failureAttemptRef = useRef(0);
  const netInfo = useNetInfoSafe();
  const offlineRef = useRef(false);
  offlineRef.current = netInfo?.isConnected === false || netInfo?.isInternetReachable === false;
  const nativeOpenedAtRef = useRef<number | null>(null);
  const initialCountryRail = resolveBankConnectRailForCountry(initialCountry);
  const chosenCountryHint =
    initialCountryRail !== null && initialCountryRail.provider === "stripe"
      ? initialCountryRail.countryCode
      : null;
  // What the brand's ADDRESS resolves to. Used for one thing only: the #3805
  // automatic move to the Nigerian rail for a brand that has chosen nothing.
  // It never seeds the country row.
  const brandRail = resolveBankConnectRail({
    countryCode: chosenCountryHint ?? brand?.countryCode,
    paymentProvider: brand?.paymentProvider,
  });
  // #3645 — the country the row opens on: the explicit hint, then the brand's
  // saved payout country (remembered pick, or what its currency implies), else
  // null = "Choose a country". The payment account's country, once the status
  // query knows it, replaces this (see the seeding effect below).
  const seedRail = brand === null ? null : resolveBankSetupSeedCountry({
    countryHint: chosenCountryHint,
    paymentProvider: brand.paymentProvider,
    defaultCurrency: brand.defaultCurrency,
    addressCountryCode: brand.countryCode,
    payoutCountry: brand.payoutCountry,
  });

  // Mount-time bypass derivation
  const initialState: ViewState = (() => {
    if (brand === null) return "idle"; // not-found rendered separately below
    // Cached active is not enough to show terminal success: brand.stripeStatus
    // lacks live requirements JSONB and detached_at. Confirm through
    // useBrandStripeStatus before rendering "You're all set".
    if (brand.stripeStatus === "active") return "checking-status";
    return "idle";
  })();

  const [viewState, setViewState] = useState<ViewState>(initialState);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // V3 multi-country: brand admin picks country before onboarding starts.
  // #948 W2 — seed from the normalized brand country when Stripe supports it.
  // Missing/unsupported data preserves the existing GB fallback.
  // #3645 — "on the Nigerian rail" is the SAVED brand, not its address.
  const brandOnNigeriaRail = brand?.paymentProvider === "paystack";
  // The brand row's own card-rail status (derived from the brands.stripe_*
  // cache). Anything but "not_connected" — onboarding, restricted, active —
  // means a card-rail account exists.
  const brandRowHasCardAccount =
    brand !== null && (brand.stripeStatus ?? "not_connected") !== "not_connected";
  // A card-rail country the brand chose seeds this row; a brand on the
  // Nigerian rail gets the Nigerian bank form instead (`paystackSelected`).
  // The one case an ADDRESS still shows through is #3805's: a brand that has
  // chosen nothing, has no card-rail account and whose address says Nigeria
  // sees Nigeria in the row with "Continue with Nigeria" (and is switched
  // automatically once it is known to have no account). Everything else with
  // nothing chosen opens on NOTHING: there is no default country.
  const addressSuggestsNigeria =
    seedRail === null &&
    !countryChoiceRequested &&
    brandRail.provider === "paystack" &&
    !brandOnNigeriaRail &&
    !brandRowHasCardAccount;
  const seedCountry: string | null =
    seedRail !== null && seedRail.provider === "stripe"
      ? seedRail.countryCode
      : addressSuggestsNigeria
        ? NIGERIA_COUNTRY
        : null;
  const [selectedCountry, setSelectedCountry] = useState<string | null>(
    seedCountry,
  );
  const [countryTouched, setCountryTouched] = useState(false);
  // Synchronous twin of `countryTouched`: a seeding effect replayed with a
  // stale closure (StrictMode) must not overwrite a pick made in the same pass.
  const countryTouchedRef = useRef(false);
  // V3 ToS gate: must pass before Stripe onboarding can start (per I-PROPOSED-U).
  // Gate component checks brand_team_members.mingla_tos_accepted_at and either
  // (a) auto-fires onPassed if already accepted, or (b) renders a sheet that
  // forces the user to accept before any other interaction is possible.
  const { user } = useAuth();
  const [tosPassed, setTosPassed] = useState(false);
  const handleTosPassed = useCallback((): void => setTosPassed(true), []);
  // #4389 — the terms sheet is up (not accepted): from setup it shows alone.
  const [tosAsking, setTosAsking] = useState(false);
  const handleTosShown = useCallback((): void => setTosAsking(true), []);
  // META-ORCH-1076 — picking Nigeria switches to the inline Paystack bank-details
  // form instantly (no network call — the form's "Connect bank" step commits the
  // provider). The Stripe onboarding path below is never entered for NG, and the
  // form offers "Choose a different country" to return here.
  // #3645 — ALSO invoke select_provider on NG pick so payout_hold_cutover_at is
  // stamped without requiring bank details (charge-ready sell-before-bank).
  // The Nigeria bank form shows only for a brand that IS on the Nigerian rail
  // (or once a pick / the automatic switch below has asked for it). A Nigerian
  // ADDRESS alone no longer drops the organiser on the form as if switched.
  const [paystackSelected, setPaystackSelected] = useState(brandOnNigeriaRail);
  // Pending is owned here and both switches go through `mutateAsync`: a
  // mutation fired from an effect loses its per-call callbacks and its
  // observer's `isPending` under StrictMode's effect replay, which would
  // strand the "Updating your payout country…" spinner.
  const selectMutateAsync = useSelectPaystackProvider().mutateAsync;
  const clearMutateAsync = useClearPaystackProvider().mutateAsync;
  const selectPaystackProvider = useMemo(
    () => ({ mutate: (brandId: string): Promise<void> => selectMutateAsync(brandId) }),
    [selectMutateAsync],
  );
  const clearPaystackProvider = useMemo(
    () => ({ mutate: (brandId: string): Promise<void> => clearMutateAsync(brandId) }),
    [clearMutateAsync],
  );
  const [selectPending, setSelectPending] = useState(false);
  // `isPending` is one render behind; this ref is set the moment a switch is
  // sent so a second pick in the same tick is ignored.
  const railSwitchInFlightRef = useRef(false);
  // Set when the switch to Nigeria failed: the bank form is withheld and
  // `retryable` decides whether "Try again" is offered.
  const [selectFailure, setSelectFailure] = useState<{
    retryable: boolean;
  } | null>(null);
  // The automatic switch for a brand whose address already says Nigeria runs
  // at most once per mount.
  const autoSwitchFiredRef = useRef(false);
  // When the user returns from the Nigeria bank form, re-open the country sheet
  // so they can immediately re-pick (rather than landing on the closed picker).
  // #3645 — also true from the start when the host asked for a different
  // country on Payments: the list opens straight away, nothing chosen.
  const [reopenPickerOnReturn, setReopenPickerOnReturn] = useState(
    countryChoiceRequested,
  );
  // #4736 S4 — "Change" on the saved country (phones): the list opens, and a
  // different pick goes through the confirm sheet (change_country) instead of
  // being applied here.
  const [changingCountry, setChangingCountry] = useState(false);
  const changingCountryRef = useRef(false);
  changingCountryRef.current = changingCountry;
  const [countryChangeTo, setCountryChangeTo] = useState<string | null>(null);
  const [nigeriaChangeLocked, setNigeriaChangeLocked] = useState(false);
  // The country the change starts from: the saved one (Payments Change), or
  // Nigeria when the host leaves the Nigeria form (rework 4, P2-3).
  const [changeFrom, setChangeFrom] = useState<string | null>(null);
  const savedPayoutCountry = changeFrom ?? brand?.payoutCountry ?? null;
  const interceptCountryChangeRef = useRef((countryCode: string): boolean => {
    void countryCode;
    return false;
  });
  // #4736 rework 7 — the pick arrives while the country list's own sheet is
  // still closing. On iOS a second modal presented during that dismissal never
  // shows, so the pick looked ignored (the country stayed). The confirm sheet
  // opens once the list has closed.
  const pendingSheetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => (): void => {
      if (pendingSheetTimer.current !== null) clearTimeout(pendingSheetTimer.current);
    },
    [],
  );
  // #4736 pass 8 — leaving change mode (or picking the saved country again)
  // inside the 400 ms window cancels the pending confirm sheet.
  const cancelPendingSheet = (): void => {
    if (pendingSheetTimer.current !== null) {
      clearTimeout(pendingSheetTimer.current);
      pendingSheetTimer.current = null;
    }
  };
  useEffect(() => {
    if (!changingCountry) cancelPendingSheet();
  }, [changingCountry]);
  interceptCountryChangeRef.current = (countryCode: string): boolean => {
    if (Platform.OS === "web" || !changingCountryRef.current) {
      cancelPendingSheet();
      return false;
    }
    if (savedPayoutCountry === null || countryCode === savedPayoutCountry) {
      cancelPendingSheet();
      return false;
    }
    cancelPendingSheet();
    pendingSheetTimer.current = setTimeout(() => {
      pendingSheetTimer.current = null;
      setCountryChangeTo(countryCode);
    }, COUNTRY_LIST_CLOSE_MS);
    return true;
  };
  const handleCountryChange = useCallback((countryCode: string): void => {
    if (interceptCountryChangeRef.current(countryCode)) return;
    setReopenPickerOnReturn(false);
    countryTouchedRef.current = true;
    setCountryTouched(true);
    // orch-strict-grep-allow stripe-country-out-of-scope — NG routes to the
    // Paystack rail, never Stripe; it is intentionally not in the Stripe allowlist.
    if (countryCode === "NG") {
      if (railSwitchInFlightRef.current) return;
      setPaystackSelected(true);
      setErrorMessage(null);
      setSelectFailure(null);
      if (brand?.id) {
        railSwitchInFlightRef.current = true;
        setSelectPending(true);
        selectPaystackProvider.mutate(brand.id)
          .then(() => {
            setErrorMessage(null);
            void rememberBrandPayoutCountry(brand.id, NIGERIA_COUNTRY);
          })
          .catch((err: unknown) => {
            const failure = describePayoutCountrySwitchFailure(err);
            setErrorMessage(failure.message);
            setSelectFailure(failure);
          })
          .finally(() => {
            railSwitchInFlightRef.current = false;
            setSelectPending(false);
          });
      }
      return;
    }
    setPaystackSelected(false);
    setSelectedCountry(countryCode);
  }, [brand?.id, selectPaystackProvider]);

  // #4736 rework 4 (P2-2) — a detached (or Mingla-deleted) account's country
  // is history, never the brand's: after a country change it must not seed
  // the row or "heal" the saved country back.
  const savedStripeCountry =
    statusQuery.data?.detached_at == null ? statusQuery.data?.country ?? null : null;
  // #3645 — the remembered pick is never authoritative over a real account:
  // once the account's country is known, a different remembered one is
  // corrected (fire-and-forget).
  const brandIdForHeal = brand?.id ?? null;
  const rememberedPayoutCountry = brand?.payoutCountry ?? null;
  useEffect(() => {
    healRememberedPayoutCountry({
      brandId: brandIdForHeal,
      rememberedCountry: rememberedPayoutCountry,
      accountCountry: savedStripeCountry,
    });
  }, [brandIdForHeal, rememberedPayoutCountry, savedStripeCountry]);
  // #3645 — a host who came to choose a different country is not shown the
  // country list until it is known whether the row is locked (a brand with a
  // submitted payment account keeps its country). A status read that is not
  // running (or has answered, or failed) is "known".
  const awaitingLockState = countryChoiceRequested && statusQuery.isLoading;

  // #3645 — the brand's ADDRESS says Nigeria but the saved brand is not on the
  // Nigerian rail yet. Perform the same switch a manual pick does, once — but
  // ONLY when the brand is positively known to have no card-rail account: the
  // brand row says not connected AND the status query has been fetched
  // successfully and reports no account. While that query is loading or has
  // errored nothing is switched, so opening this screen can never move a
  // brand that takes card payments onto the Nigerian rail and naira. (This
  // screen's route is already behind the payments-permission gate.)
  const statusKnownNoCardAccount =
    statusQuery.isFetched &&
    !statusQuery.isError &&
    (statusQuery.data?.stripe_account_id ?? null) === null &&
    (statusQuery.data?.status ?? "not_connected") === "not_connected";
  // #3645 — and ONLY for a brand that has chosen nothing (no hint, no saved
  // payout country): a brand that already picked a country and currency is
  // never moved to naira by its address. Nor when the host came here to pick
  // a different country: that would send them straight back to Nigeria.
  const needsAutoSwitch =
    brand !== null &&
    !countryTouched &&
    !countryChoiceRequested &&
    seedRail === null &&
    brandRail.provider === "paystack" &&
    !brandOnNigeriaRail &&
    !brandRowHasCardAccount &&
    statusKnownNoCardAccount;
  const countryPickerLocked = isStripeCountryPickerLocked({
    stripeAccountId: statusQuery.data?.stripe_account_id ?? null,
    status: statusQuery.data?.status ?? brand?.stripeStatus ?? null,
    detailsSubmitted: statusQuery.data?.details_submitted ?? null,
    chargesEnabled: statusQuery.data?.charges_enabled ?? null,
    payoutsEnabled: statusQuery.data?.payouts_enabled ?? null,
  });
  const countryPickerHelper =
    savedStripeCountry !== null &&
      selectedCountry !== null &&
      savedStripeCountry !== selectedCountry &&
      !countryPickerLocked
      ? getStripeCountryReplaceableCopy(selectedCountry)
      : null;
  const countryPickerWarning = countryPickerLocked
    ? getStripeCountryLockedCopy(savedStripeCountry ?? selectedCountry)
    : null;
  const isCountryLockedError =
    errorMessage?.includes("create a new brand") === true;
  // #4389 — the bank country is the brand's payout_country (chosen in brand
  // setup, locked once a payment account exists). With one saved, the row is a
  // read-only summary, never the picker — unless the host came here to choose
  // a different country.
  // #4736 rework 4 (P1-1) — Change / locked follow the server's one rule.
  // Asked only while a saved country is on screen: the saved-country card
  // (idle, card rail) or the Nigeria form, whose "Choose a different
  // country" follows the same answer (rework 5).
  const countryChangeQuery = useBankCountryChangeStatus(
    brand?.id ?? null,
    Platform.OS !== "web" &&
      brand?.payoutCountry != null &&
      (paystackSelected ||
        (!countryChoiceRequested && selectedCountry !== null && viewState === "idle")),
  );
  const bankCountryChange: BankCountryChangeView = bankCountryChangeView(countryChangeQuery.data);
  const countryFixed =
    brand?.payoutCountry != null && !countryChoiceRequested && !changingCountry && selectedCountry !== null;
  const fixedCountryOption = countryFixed ? payoutCountryOption(selectedCountry) : null;
  // #4389 — from setup the intro is skipped once: the secure setup starts by
  // itself when the country is known and the terms are accepted.
  const [autoStartDone, setAutoStartDone] = useState(false);
  const autoStartPending =
    fromSetup &&
    !autoStartDone &&
    viewState === "idle" &&
    countryFixed &&
    selectedCountry !== NIGERIA_COUNTRY;
  // Started once the account's status is read (its country wins over a stale
  // remembered one) and the terms are accepted.
  const statusSettledForStart = !statusQuery.isLoading;

  useEffect(() => {
    if (countryTouched || countryTouchedRef.current) return;
    if (savedStripeCountry === null) return;
    setSelectedCountry(savedStripeCountry);
  }, [countryTouched, savedStripeCountry]);

  useEffect(() => {
    if (countryTouched || countryTouchedRef.current) return;
    if (savedStripeCountry !== null) return;
    setSelectedCountry(seedCountry);
    setPaystackSelected(brandOnNigeriaRail);
  }, [
    brandOnNigeriaRail,
    seedCountry,
    countryTouched,
    savedStripeCountry,
  ]);

  // Declared AFTER the seeding effects on purpose: effects run in order, and
  // the seed above would otherwise overwrite this pick in the same pass.
  const handleCountryChangeRef = useRef(handleCountryChange);
  handleCountryChangeRef.current = handleCountryChange;
  useEffect(() => {
    if (!needsAutoSwitch || autoSwitchFiredRef.current) return;
    autoSwitchFiredRef.current = true;
    handleCountryChangeRef.current(NIGERIA_COUNTRY);
  }, [needsAutoSwitch]);

  const applyOnboardingOutcome = useCallback(
    (outcome: StripeOnboardingOutcome): void => {
      switch (outcome) {
        case "complete-active":
          setViewState("complete-active");
          setErrorMessage(null);
          fireHaptic("success");
          announceForAccessibility(
            "Onboarding complete. You can publish your offerings and accept payments now.",
          );
          break;
        case "complete-verifying":
          setViewState("complete-verifying");
          setErrorMessage(null);
          fireHaptic("success");
          announceForAccessibility(
            "Submitted. Your details are being verified.",
          );
          break;
        case "needs-information":
          setViewState("needs-information");
          setErrorMessage(
            "A few more details are needed before payments can be enabled. Continue verification to finish the missing steps.",
          );
          fireHaptic("warning");
          announceForAccessibility(
            "More information is needed. Continue verification to finish setup.",
          );
          break;
        case "failed-stripe":
          setViewState("failed-stripe");
          setErrorMessage(
            "This account could not be verified. Contact support if this looks wrong.",
          );
          fireHaptic("error");
          announceForAccessibility("This account could not be verified.");
          break;
        case "session-expired":
          setViewState("session-expired");
          setErrorMessage(null);
          fireHaptic("warning");
          announceForAccessibility(
            "Onboarding session ended. Tap continue setup to retry.",
          );
          break;
      }
    },
    [],
  );

  // Watch status query for in-flight → completion transitions while in browser
  useEffect(() => {
    if (viewState !== "in-flight") return;
    const status = statusQuery.data?.status;
    if (status === "active") {
      applyOnboardingOutcome("complete-active");
    } else if (status === "onboarding") {
      // Brand submitted; Stripe verifying. Don't auto-transition unless browser dismissed.
    } else if (status === "restricted") {
      applyOnboardingOutcome(
        classifyStripeOnboardingOutcome({
          status,
          requirements: coerceRequirements(statusQuery.data?.requirements),
        }),
      );
    }
  }, [
    applyOnboardingOutcome,
    statusQuery.data?.requirements,
    statusQuery.data?.status,
    viewState,
  ]);

  // Cached active must settle through the canonical live status query before
  // terminal success. This keeps live restricted requirements from being hidden
  // behind stale denormalized brand cache.
  useEffect(() => {
    if (viewState !== "checking-status" || brand === null) return;

    if (statusQuery.isError) {
      // #1863 §4.7 — this used to map EVERY error to `failed-network` and tell
      // the user to check their connection. A 403 from `requirePaymentsManager`
      // is a permission boundary: their connection is fine, their role is the
      // problem, and "try again" can never help. The `permission-denied`
      // ViewState below has existed with a correct renderer since B2a and was
      // dead code — nothing set it. This is the wire.
      //
      // Reachable even with the route gate in place: the role cache is 30s
      // stale (`useCurrentBrandRole.ts` STALE_TIME_MS), so a member demoted
      // mid-session passes the client gate and gets a server 403 inside that
      // window. It is also the honest fallback for any future divergence
      // between the mirrored predicate and the SQL.
      if (
        mapStripeStatusErrorToViewState(statusQuery.error) ===
          "permission-denied"
      ) {
        setViewState("permission-denied");
        setErrorMessage(null);
        // "warning", not "error" — a permission boundary is not a program
        // failure.
        fireHaptic("warning");
        announceForAccessibility(BRAND_PAYMENTS_DENIED_TITLE);
        return;
      }
      setViewState("failed-network");
      setErrorMessage(
        "We couldn't confirm your payout status. Check your connection and try again.",
      );
      fireHaptic("error");
      announceForAccessibility("Could not confirm your payout status.");
      return;
    }

    const entryState = deriveStripeOnboardingEntryState({
      cachedStatus: brand.stripeStatus ?? null,
      liveStatus: statusQuery.data?.status ?? null,
      liveStatusLoaded: statusQuery.data != null,
      requirements: coerceRequirements(statusQuery.data?.requirements),
    });

    if (entryState === "checking-status") return;

    if (entryState === "already-active") {
      setViewState("already-active");
      setErrorMessage(null);
      return;
    }

    if (entryState === "idle") {
      setViewState("idle");
      setErrorMessage(null);
      return;
    }

    applyOnboardingOutcome(entryState);
  }, [
    applyOnboardingOutcome,
    brand,
    statusQuery.data,
    statusQuery.error,
    statusQuery.isError,
    viewState,
  ]);

  // ----- Action handlers ------------------------------------------------

  // Refresh status to determine the outcome. The account can lag the return
  // from setup, so settle briefly before deciding what the user sees.
  const settleOutcome = useCallback(
    async (brandId: string): Promise<StripeOnboardingOutcome> => {
      setViewState("settling-status");
      announceForAccessibility("Confirming your payout status.");
      await queryClient.invalidateQueries({
        queryKey: brandStripeStatusKeys.detail(brandId),
      });
      const refreshed = await settleStripeStatus(() => statusQuery.refetch());
      return classifyStripeOnboardingOutcome({
        status: refreshed?.status,
        requirements: coerceRequirements(refreshed?.requirements),
      });
    },
    [queryClient, statusQuery],
  );

  // #4389 P2 — leaving the secure setup from brand setup: refresh_status (the
  // live read F4 uses) decides. Submitted or verifying → F4; anything still
  // due or not started → Get paid with K1. #4389 — no long settle first: one
  // bounded live read, then (if it fails) one status read.
  const decideSetupExit = useCallback(
    async (brandId: string): Promise<NativeConnectExit> => {
      setViewState("settling-status");
      announceForAccessibility(BRAND_ONBOARD_COPY.onboard.checking);
      return decideBrandSetupExit({
        readLive: async () => {
          const { refreshStripeSetupStatus } = await import("../../services/brandSetupService");
          return (await refreshStripeSetupStatus(brandId)).state;
        },
        readStatusOnce: async () => {
          await queryClient.invalidateQueries({
            queryKey: brandStripeStatusKeys.detail(brandId),
          });
          const refreshed = await settleStripeStatus(() => statusQuery.refetch(), { maxAttempts: 1 });
          return classifyStripeOnboardingOutcome({
            status: refreshed?.status,
            requirements: coerceRequirements(refreshed?.requirements),
          });
        },
        onFallback: (reason) =>
          console.warn("[BrandOnboardView] refresh_status after secure setup failed; using one status read", reason),
      });
    },
    [queryClient, statusQuery],
  );

  // #4736 — report once and show the in-app state; a phone never opens a browser.
  const showSecureSetupFailure = useCallback(
    (reason: SecureSetupFailureReason, failure: SecureSetupFailure): void => {
      failureAttemptRef.current += 1;
      const openedAt = nativeOpenedAtRef.current;
      nativeOpenedAtRef.current = null;
      reportSecureSetupFailure({
        surface: failure.surface,
        reason,
        platform: Platform.OS,
        brandId: brand?.id ?? null,
        secondsFromOpen: openedAt === null ? null : (Date.now() - openedAt) / 1000,
        attempt: failureAttemptRef.current,
      });
      setSecureSetupFailure(failure);
      setViewState("idle");
      fireHaptic("warning");
    },
    [brand?.id],
  );

  const handleStart = useCallback(async (): Promise<void> => {
    if (brand === null || selectedCountry === null || startInProgressRef.current) {
      return;
    }
    // #4736 rework 4 (P2-1) — offline on a phone: our own failure state at
    // once, never the web view's raw "net::ERR_INTERNET_DISCONNECTED" page.
    if (Platform.OS !== "web" && offlineRef.current) {
      showSecureSetupFailure("offline", { variant: "failed", surface: "onboarding" });
      return;
    }
    startInProgressRef.current = true;
    setViewState("starting");
    setErrorMessage(null);
    announceForAccessibility("Setting up your payout account.");

    try {
      // #3645 — sent here from a creator: hosted setup returns the browser to
      // that creator screen (finished or left half-way), not to the payments
      // page. No usable creator path keeps the payments page as before.
      const returnUrl =
        Platform.OS === "web"
          ? buildBankSetupWebReturnUrl(window.location.origin, returnPath) ??
            buildLegacyWebReturnUrl(window.location.origin, brand.id)
          : RETURN_DEEP_LINK;
      const result = await onboardMutation.mutateAsync({
        brandId: brand.id,
        returnUrl,
        country: selectedCountry,
      });
      // #3645 — remember the country setup was started in. A display-only
      // convenience: fired, never awaited, so it can neither delay nor block
      // what follows. If the browser leaves first, the pick is corrected from
      // the account's own country the next time a screen reads it.
      void rememberBrandPayoutCountry(brand.id, selectedCountry);

      setViewState("in-flight");
      announceForAccessibility(
        "Complete the form that opened. We will know when you are done.",
      );

      if (Platform.OS === "web") {
        if (
          !isSafeLegacyOnboardingUrl(
            result.onboarding_url,
            window.location.origin,
          )
        ) {
          throw new Error(
            "We got an unexpected bank setup link. Please try again.",
          );
        }
        window.location.assign(result.onboarding_url);
        return;
      }

      // #4389 S-11 — native secure setup when the server switch is on, the
      // native module is linked and it has not failed to load on this screen.
      // #4736 — every other phone case is the in-app failure / paused state.
      const surfaceInput = {
        os: Platform.OS,
        flagLive: nativeConnect.flagLive,
        devForce: nativeConnect.devForce,
        moduleAvailable: isNativeConnectModuleAvailable(),
        loadFailed: nativeLoadFailedRef.current,
      };
      const surface = decideConnectOnboardingSurface(surfaceInput);
      if (surface === "native") {
        nativeOpenedAtRef.current = Date.now();
        setNativeSession({
          brandId: brand.id,
          clientSecret: result.client_secret,
          onboardingUrl: result.onboarding_url,
        });
        return;
      }
      const reason = unavailableSurfaceReason(surfaceInput);
      showSecureSetupFailure(reason, { variant: failureVariantForReason(reason), surface: "onboarding" });
    } catch (err) {
      // #4677 A — one wording owner: never a server code on screen.
      const message = describeUserFacingError(err, {
        screen: "brand_payments_onboard_start",
        fallback: "We couldn't start payment setup.",
      });
      // #3208 — the decision lives in `classifyBrandOnboardingStartError` so it
      // is testable without mounting this screen; see its ORDER note. #1863
      // §4.6 still holds: a 403 is decided before any fallback.
      const failure = classifyBrandOnboardingStartError(err);
      if (failure === "country-locked") {
        // #3645 — the row moves to the account's country instead of keeping
        // the stale one, and the remembered pick is corrected.
        const existing = (err as { existingCountry?: unknown }).existingCountry;
        if (typeof existing === "string") {
          const lockedRail = resolveBankConnectRailForCountry(existing);
          if (lockedRail !== null && lockedRail.provider === "stripe") {
            countryTouchedRef.current = true;
            setCountryTouched(true);
            setSelectedCountry(lockedRail.countryCode);
            healRememberedPayoutCountry({
              brandId: brand.id,
              rememberedCountry: brand.payoutCountry,
              accountCountry: lockedRail.countryCode,
            });
          }
        }
        setViewState("failed-stripe");
        setErrorMessage(message);
        fireHaptic("warning");
        announceForAccessibility(message);
        return;
      }
      if (failure === "permission-denied") {
        setViewState("permission-denied");
        setErrorMessage(null);
        fireHaptic("warning");
        announceForAccessibility(BRAND_PAYMENTS_DENIED_TITLE);
        return;
      }
      if (failure === "email-required") {
        // Not Stripe, not the network: the server refused before calling
        // Stripe. "warning", not "error" — the organiser can fix this.
        setViewState("email-required");
        setErrorMessage(null);
        fireHaptic("warning");
        announceForAccessibility(BRAND_EMAIL_REQUIRED_TITLE);
        return;
      }
      setViewState(failure === "failed-stripe" ? "failed-stripe" : "failed-network");
      setErrorMessage(message);
      fireHaptic("error");
      announceForAccessibility("Onboarding failed. Tap try again.");
    } finally {
      startInProgressRef.current = false;
    }
  }, [
    applyOnboardingOutcome,
    brand,
    nativeConnect.devForce,
    nativeConnect.flagLive,
    onboardMutation,
    returnPath,
    selectedCountry,
    showSecureSetupFailure,
  ]);

  useEffect(() => {
    if (!autoStartPending || !tosPassed || !statusSettledForStart) return;
    setAutoStartDone(true);
    void handleStart();
  }, [autoStartPending, handleStart, statusSettledForStart, tosPassed]);

  // #4389 S-11 — leaving the native secure setup. The account is read the same
  // bounded way as after the browser sheet; progress goes on (F4 in brand
  // setup), no progress is an early close (K1 in brand setup).
  const handleNativeExit = useCallback(async (): Promise<void> => {
    const session = nativeSession;
    setNativeSession(null);
    if (session === null) return;
    if (onNativeExit !== undefined) {
      onNativeExit(await decideSetupExit(session.brandId));
      return;
    }
    try {
      const outcome = await settleOutcome(session.brandId);
      // Outside brand setup the screen shows its own outcome states, exactly
      // as after the browser sheet (needs information included).
      if (outcome !== "session-expired") {
        applyOnboardingOutcome(outcome);
      } else {
        setViewState("cancelled");
        fireHaptic("warning");
        announceForAccessibility("Onboarding cancelled. Your progress is saved.");
      }
    } catch (err) {
      const message = describeUserFacingError(err, {
        screen: "brand_payments_onboard_status",
        fallback: "We couldn't confirm your payout status.",
      });
      setViewState("failed-network");
      setErrorMessage(message);
      fireHaptic("error");
      announceForAccessibility("We couldn't confirm your payout status.");
    }
  }, [applyOnboardingOutcome, decideSetupExit, nativeSession, onNativeExit, settleOutcome]);

  // #4389 S-11 / #4736 — the native screen failed to load (SDK error, timeout
  // or unsafe settings): the host stays in the app on the failure state, and
  // it is reported. Never a browser.
  const handleNativeLoadError = useCallback((event: unknown): void => {
    const session = nativeSession;
    console.warn("[BrandOnboardView] native secure setup failed to load", {
      reason: nativeConnectLoadErrorMessage(event),
    });
    nativeLoadFailedRef.current = true;
    setNativeSession(null);
    if (session === null) return;
    const reason = secureSetupFailureReason(event);
    showSecureSetupFailure(reason, { variant: failureVariantForReason(reason), surface: "onboarding" });
  }, [nativeSession, showSecureSetupFailure]);

  // #4736 — Try again mints a fresh session and opens the native screen again.
  const handleSecureSetupRetry = useCallback((): void => {
    nativeLoadFailedRef.current = false;
    setSecureSetupFailure(null);
    setErrorMessage(null);
    void handleStart();
  }, [handleStart]);

  const handleNativeStepChange = useCallback((step: string): void => {
    console.info("[BrandOnboardView] native secure setup step", {
      brandId: nativeSession?.brandId ?? null,
      step,
    });
  }, [nativeSession?.brandId]);

  const handleTryAgain = useCallback((): void => {
    setViewState("idle");
    setErrorMessage(null);
    announceForAccessibility("Ready to retry onboarding.");
  }, []);

  useEffect(() => {
    if (viewState !== "complete-verifying") return;
    if (statusQuery.data?.status !== "active") return;
    applyOnboardingOutcome("complete-active");
  }, [applyOnboardingOutcome, statusQuery.data?.status, viewState]);

  const handleDone = useCallback((): void => {
    onAfterDone();
  }, [onAfterDone]);

  // #3645 — a brand that can sell but whose payouts are not enabled has
  // nothing left to answer in bank setup, so this screen used to tell it
  // "You're all set" and send it back to a Payments page that said "Add
  // bank". The bank account is entered in payout account management.
  const bankStillNeeded =
    statusQuery.data?.charges_enabled === true &&
    statusQuery.data?.payouts_enabled === false;
  const accountSession = useBrandStripeAccountSession();
  // True when the last attempt to open payout account management failed, for
  // ANY reason: the request, or the browser refusing to open the window (a
  // popup blocker refuses a window opened after a request). Never silent.
  const [addBankFailed, setAddBankFailed] = useState(false);
  const [payoutsOpen, setPayoutsOpen] = useState(false);
  const mintPayoutsSecret = useCallback(async (): Promise<string> => {
    if (brand === null) throw new Error("brand_missing");
    return (await fetchBrandStripeAccountSession(brand.id, "payouts")).clientSecret;
  }, [brand]);
  const handlePayoutsClose = useCallback((): void => {
    setPayoutsOpen(false);
    void statusQuery.refetch();
  }, [statusQuery]);
  const handleAddBank = useCallback(async (): Promise<void> => {
    if (brand === null || accountSession.isPending) return;
    setAddBankFailed(false);
    if (Platform.OS !== "web") {
      // #4736 (OD-1 b) — a phone adds the bank in the native payouts
      // component inside the app (NativePayoutsFlow mints the session).
      setPayoutsOpen(true);
      return;
    }
    try {
      // #3645 — HTTPS Host web: same-tab assign + return URL (popup-safe).
      const webReturnUrl =
        typeof window !== "undefined"
          ? buildAccountManagementWebReturnUrl(window.location.origin, brand.id)
          : null;
      if (webReturnUrl !== null) {
        const result = await accountSession.mutateAsync({
          brandId: brand.id,
          surface: "account_management",
          returnUrl: webReturnUrl,
        });
        if (
          !isSafeAccountManagementTargetUrl(
            result.targetUrl,
            window.location.origin,
          )
        ) {
          throw new Error(
            "We got an unexpected bank setup link. Please try again.",
          );
        }
        window.location.assign(result.targetUrl);
        return;
      }
      // Host web over plain HTTP (local preview only) has no hosted return:
      // a visible failure, never a dead tap (#4736 removed the pop-up here).
      throw new Error("Bank setup requires a secure HTTPS page.");
    } catch {
      setAddBankFailed(true);
      fireHaptic("error");
      announceForAccessibility(ADD_BANK_OPEN_FAILED_COPY);
    }
  }, [accountSession, brand]);

  const handleSupport = useCallback((): void => {
    void Linking.openURL(SUPPORT_MAILTO);
  }, []);

  // ----- Not-found state (brand=null) -----------------------------------

  if (brand === null) {
    return (
      <View style={styles.host}>
        <View style={[styles.topBarRow, { paddingTop: space[2] }]}>
          <View style={styles.topBarSlot}>
            <Button
              label="Cancel"
              onPress={onCancel}
              variant="ghost"
              size="sm"
              accessibilityLabel="Cancel onboarding"
            />
          </View>
          <Text style={styles.topBarTitle}>Set up payments</Text>
          <View style={styles.topBarSlot} />
        </View>
        <View style={styles.notFoundWrap}>
          <GlassCard variant="elevated" padding={space[6]}>
            <Text style={styles.notFoundTitle}>Brand not found</Text>
            {/*
              #3259 — was "doesn't exist or has been removed", which ASSERTS a
              fact the client cannot know.
            */}
            <Text style={styles.notFoundBody}>
              We couldn{"’"}t open that brand.
            </Text>
            {/*
              #3259 — a signed-in reader gets the account named and a way out.
              The client CANNOT tell a deleted brand from an RLS-filtered one
              (`.maybeSingle()` returns `{data: null, error: null}` for both), so
              the copy states both possibilities and asserts neither.
            */}
            <SignedInNotFoundNotice
              variant="restricted"
              signedInEmail={signedInEmail}
              onSwitchAccount={onSwitchAccount}
              testID="brand-onboard-not-found-signed-in-notice"
            />
            <View style={styles.notFoundBtnRow}>
              <Button
                label="Back"
                onPress={onCancel}
                variant="secondary"
                size="md"
                leadingIcon="arrowL"
                accessibilityLabel="Back to account"
              />
            </View>
          </GlassCard>
        </View>
      </View>
    );
  }

  // ----- Render helpers -------------------------------------------------

  const renderTopBar = (opts?: {
    onBack?: () => void;
    backLabel?: string;
  }): React.ReactElement => (
    <View style={[styles.topBarRow, { paddingTop: space[2] }]}>
      <View style={styles.topBarSlot}>
        <Button
          label={opts?.backLabel ?? "Cancel"}
          onPress={opts?.onBack ?? onCancel}
          variant="ghost"
          size="sm"
          accessibilityLabel={opts?.backLabel ?? "Cancel onboarding"}
        />
      </View>
      <Text style={styles.topBarTitle}>Set up payments</Text>
      <View style={styles.topBarSlot} />
    </View>
  );

  // ----- Populated states -----------------------------------------------

  // META-ORCH-1076 — Nigeria selected: render the Paystack bank-details form
  // inline (instant). "Choose a different country" returns to the picker.
  // #3645 PR11c — Organiser Terms gate lives inside BrandPaystackOnboardView
  // (shared with Payments + web bank-connect).
  if (brand !== null && paystackSelected) {
    // #3645 — the top-bar Back LEAVES the screen and sends nothing: leaving is
    // not un-choosing Nigeria and must never undo sell-before-bank. (The name
    // is pinned by paystackOnboardBodyScrolls.971.source.test.ts.) ONLY the
    // explicit "Choose a different country" reverses the pick (clear_provider);
    // the picker comes back once the server has confirmed, and a failed clear
    // is shown while Back still works.
    const backToPicker = onCancel;
    // #4736 rework 4 (P2-3) — on a phone, leaving Nigeria for a card-rail
    // country goes through the same confirm sheet and change_country as every
    // other change (no clear-provider write): the list opens in change mode.
    const startNigeriaCountryChange = (): void => {
      countryTouchedRef.current = true;
      setCountryTouched(true);
      setChangeFrom(NIGERIA_COUNTRY);
      setChangingCountry(true);
      setReopenPickerOnReturn(true);
      setSelectFailure(null);
      setPaystackSelected(false);
      setSelectedCountry(null);
    };
    const chooseDifferentCountry = (): void => {
      if (railSwitchInFlightRef.current) return;
      setErrorMessage(null);
      // #4736 rework 7 (P2-3) — on a phone this NEVER falls through to the
      // clear-provider path. A lock (the server said false) shows the locked
      // note; anything else — changeable, could not check, or no answer yet —
      // opens the list in change mode, so the confirm sheet appears and the
      // server decides at change_country.
      if (Platform.OS !== "web") {
        if (countryChangeQuery.data?.changeable === false && bankCountryChange === "locked") {
          setNigeriaChangeLocked(true);
          return;
        }
        startNigeriaCountryChange();
        return;
      }
      railSwitchInFlightRef.current = true;
      clearPaystackProvider.mutate(brand.id)
        .then(() => {
          countryTouchedRef.current = true;
          setCountryTouched(true);
          setReopenPickerOnReturn(true);
          setSelectFailure(null);
          setPaystackSelected(false);
          // #3645 — nothing chosen: it used to be reset to the United Kingdom.
          setSelectedCountry(null);
          void rememberBrandPayoutCountry(brand.id, null);
        })
        .catch((err: unknown) => {
          setErrorMessage(describePayoutCountrySwitchFailure(err).message);
        })
        .finally(() => {
          railSwitchInFlightRef.current = false;
        });
    };
    // A clear in flight keeps the form mounted (typed bank details survive a
    // failed clear); only the switch TO Nigeria withholds it.
    const railSwitchPending = selectPending;
    return (
      <View style={styles.host}>
        {renderTopBar({ onBack: backToPicker, backLabel: "Back" })}
        {/* #971 [paystack-onboard-scroll] — sibling of ORCH-1403. The Nigeria
            (Paystack) branch of this same /payments/onboard route rendered its
            body in a plain non-scrolling <View style={{ flex:1 }}> — the exact
            non-scrolling shape ORCH-1403 fixed for the Stripe body. On a short
            (~640px) viewport the tall Paystack bank-details card (pick bank →
            10-digit NUBAN → verify → "Connect bank & get paid") overflowed its
            box, pushing the "Connect" action off-screen / colliding headings.
            The wrap lives HERE at the screen owner (not inside
            BrandPaystackOnboardView) because that component's root is a
            content-sized GlassCard: a flex:1 ScrollView nested inside it would
            collapse to height 0, and its OTHER render site (BrandPaymentsView)
            already embeds it inside a parent ScrollView. bodyScroll (flex:1)
            bounds the viewport under the fixed top bar; contentContainerStyle
            styles.body (flexGrow:1 + justifyContent:"center") centers when the
            card fits and SCROLLS when it doesn't. renderTopBar stays OUTSIDE the
            scroll, always legible — exactly as ORCH-1403 kept it. */}
        <ScrollView
          style={styles.bodyScroll}
          contentContainerStyle={[
            styles.body,
            {
              paddingTop: space[4],
              paddingBottom: Math.max(insets.bottom, space[6]),
            },
          ]}
          // #1834 — the Verify/Connect CTAs must fire on the FIRST tap with the
          // keyboard up; without this the tap is consumed dismissing it (a dead
          // tap, Constitution rule 1). Same reason as app/partner/earnings.tsx.
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {errorMessage !== null && !railSwitchPending ? (
            <View
              style={styles.railSwitchError}
              accessibilityRole="alert"
              testID="onboard-rail-switch-error"
            >
              <Text style={styles.railSwitchErrorText}>{errorMessage}</Text>
            </View>
          ) : null}
          {railSwitchPending ? (
            <View
              style={styles.stateBlock}
              accessibilityRole="progressbar"
              accessibilityLabel="Updating your payout country"
              testID="onboard-rail-switching"
            >
              <Spinner size={48} color={color.text1} />
              <Text style={styles.stateSub}>Updating your payout country…</Text>
            </View>
          ) : selectFailure !== null ? (
            <View style={styles.actionsCol}>
              {selectFailure.retryable ? (
                <Button
                  label="Try again"
                  onPress={(): void => handleCountryChange("NG")}
                  variant="primary"
                  size="lg"
                  fullWidth
                  accessibilityLabel="Try updating your payout country again"
                  testID="onboard-rail-retry"
                />
              ) : null}
              <Button
                label="Choose a different country"
                onPress={chooseDifferentCountry}
                variant="secondary"
                size="lg"
                fullWidth
                accessibilityLabel="Choose a different payout country"
                testID="onboard-rail-choose-country"
              />
            </View>
          ) : (
            <>
            {nigeriaChangeLocked ? <BankCountryLockedNote onSupport={handleSupport} /> : null}
            <BrandPaystackOnboardView
              brandId={brand.id}
              brandName={brand.displayName}
              mode="create"
              onConnected={onAfterDone}
              onCancel={chooseDifferentCountry}
              // #4389 — from setup: the form alone (the country was chosen at
              // its own step, so no "Choose a different country" either).
              hideIntro={fromSetup}
              // #4736 S4 — from setup too, a phone can go back and choose a
              // different country (until a bank is attached).
              showChooseCountry={Platform.OS !== "web"}
            />
            </>
          )}
        </ScrollView>
      </View>
    );
  }

  // #4736 S4 — the confirm sheet module loads only when a change is confirmed.
  const ChangeSheet =
    Platform.OS !== "web" && countryChangeTo !== null ? loadChangeBankCountrySheet() : null;

  // #4736 — phones only: the in-app failure / paused / computer state.
  if (secureSetupFailure !== null && Platform.OS !== "web") {
    return (
      <View style={styles.host}>
        {renderTopBar({ onBack: onCancel, backLabel: "Back" })}
        <ScrollView
          style={styles.bodyScroll}
          contentContainerStyle={[
            styles.body,
            { paddingBottom: Math.max(insets.bottom, space[6]) },
          ]}
          showsVerticalScrollIndicator={false}
        >
          <ConnectSetupFailedState
            variant={secureSetupFailure.variant}
            surface={secureSetupFailure.surface}
            computerKind={secureSetupFailure.computerKind}
            attempt={failureAttemptRef.current}
            onRetry={secureSetupFailure.variant === "failed" ? handleSecureSetupRetry : undefined}
            onBack={secureSetupFailure.variant === "computer" ? handleDone : onCancel}
            onSupport={handleSupport}
          />
        </ScrollView>
      </View>
    );
  }

  return (
    <View style={styles.host}>
      {renderTopBar()}

      {/* #4736 S4 — confirm a bank country change (phones). */}
      {ChangeSheet !== null && savedPayoutCountry !== null && countryChangeTo !== null ? (
        <ChangeSheet
          visible
          from={savedPayoutCountry}
          to={countryChangeTo}
          change={async (to) => {
            const { changeBrandPayoutCountry } = await import("../../services/brandSetupService");
            return changeBrandPayoutCountry(brand.id, to);
          }}
          onClose={(): void => setCountryChangeTo(null)}
          onRefused={(): void => {
            setChangingCountry(false);
            setChangeFrom(null);
            void queryClient.invalidateQueries({ queryKey: bankCountryChangeKeys.all });
            invalidateBrand(queryClient, brand.id);
            void statusQuery.refetch();
          }}
          onDone={(to): void => {
            setCountryChangeTo(null);
            setChangingCountry(false);
            setChangeFrom(null);
            // #4736 P3 — brand, payout screen (currency), status, can-change.
            refreshAfterBankCountryChange(queryClient, brand.id);
            setReopenPickerOnReturn(false);
            countryTouchedRef.current = true;
            setCountryTouched(true);
            if (to === NIGERIA_COUNTRY) {
              setPaystackSelected(true);
            } else {
              setPaystackSelected(false);
              setSelectedCountry(to);
            }
            void statusQuery.refetch();
            announceForAccessibility(secureSetupT("countryChange.done", { to: payoutCountryOption(to)?.name ?? to }));
          }}
          onSupport={handleSupport}
        />
      ) : null}

      {/* #4736 (OD-1 b) — Add bank on a phone, inside the app. */}
      {Platform.OS !== "web" ? (
        <NativePayoutsFlow
          open={payoutsOpen}
          title={secureSetupT("secureSetup.payoutsTitle.bank")}
          surface="account_management"
          brandId={brand.id}
          mintSecret={mintPayoutsSecret}
          native={nativeConnect}
          onClose={handlePayoutsClose}
          onSupport={handleSupport}
        />
      ) : null}

      {/* #4389 S-11 — the native secure setup, full screen over this route. */}
      {nativeSession !== null ? (
        <ConnectOnboardingNative
          key={nativeSession.clientSecret}
          brandId={nativeSession.brandId}
          clientSecret={nativeSession.clientSecret}
          onExit={(): void => void handleNativeExit()}
          onLoadError={handleNativeLoadError}
          onStepChange={handleNativeStepChange}
        />
      ) : null}

      {/* ORCH-1403 [connect-bank-heading-collision] — the state content is
          wrapped in a ScrollView, NOT a plain flex:1 View. contentContainerStyle
          carries flexGrow:1 + justifyContent:"center" so short content still
          centers (unchanged look on tall screens) but tall content SCROLLS
          instead of overflowing upward. The old plain View let the idle heading
          paint over the fixed top bar ("Set up payments" / "Cancel") on a ~640px
          viewport — illegible. The fixed top bar above stays outside the scroll
          area, always legible. */}
      <ScrollView
        style={styles.bodyScroll}
        contentContainerStyle={[
          styles.body,
          { paddingBottom: Math.max(insets.bottom, space[6]) },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* #1863 §4.4.1/§4.7 — copy comes from the ONE exported pair, never
            re-typed. The shipped string said "Finance Manager RANK", which is
            exactly what makes a rank-40 event_manager (who DOES outrank finance
            manager at 30) conclude the app is broken, omitted Brand Owner, and
            used "account owner" — a label renamed to brand_owner at ORCH-1047.

            Deliberately NO "Try again" button. `handleTryAgain` sets viewState
            to "idle", which would walk a denied user straight back into the
            bank-connect journey. There is nothing to retry. "Back to payments"
            is the way out — every other terminal state in this component offers
            one, and this one used to be a dead end reachable only by the back
            gesture. */}
        {viewState === "permission-denied" ? (
          <>
            <View style={styles.stateBlock}>
              <View
                style={[styles.stateIconCircle, styles.stateIconCircleFailed]}
              >
                <Icon name="flag" size={32} color={color.errorText} />
              </View>
              <Text
                style={styles.stateTitle}
                accessibilityRole="header"
              >
                {BRAND_PAYMENTS_DENIED_TITLE}
              </Text>
              <Text style={styles.stateSub}>{BRAND_PAYMENTS_DENIED_BODY}</Text>
            </View>
            <View style={styles.actionsCol}>
              <Button
                label="Back to payments"
                onPress={handleDone}
                variant="secondary"
                size="lg"
                fullWidth
                accessibilityLabel="Back to payments"
              />
            </View>
          </>
        ) : null}

        {viewState === "already-active" && bankStillNeeded ? (
          <>
            <View style={styles.stateBlock} testID="onboard-add-bank">
              <View
                style={[styles.stateIconCircle, styles.stateIconCircleSuccess]}
              >
                <Icon name="bank" size={32} color={color.text1} />
              </View>
              <Text style={styles.stateTitle}>Add your bank to get paid</Text>
              <Text style={styles.stateSub}>
                {SELLING_ADD_BANK_SUB}
              </Text>
              {addBankFailed ? (
                <Text
                  style={[styles.stateSub, styles.addBankError]}
                  accessibilityRole="alert"
                  testID="onboard-add-bank-error"
                >
                  {ADD_BANK_OPEN_FAILED_COPY}
                </Text>
              ) : null}
            </View>
            <View style={styles.actionsCol}>
              <Button
                label={accountSession.isPending ? "Opening…" : SELLING_ADD_BANK_CTA}
                onPress={handleAddBank}
                variant="primary"
                size="lg"
                fullWidth
                disabled={accountSession.isPending}
                leadingIcon="bank"
                accessibilityLabel="Add a bank account to get paid"
                testID="onboard-add-bank-cta"
              />
              <Button
                label="Back to payments"
                onPress={handleDone}
                variant="secondary"
                size="md"
                fullWidth
                accessibilityLabel="Back to payments"
              />
            </View>
          </>
        ) : null}

        {viewState === "already-active" && !bankStillNeeded ? (
          <>
            <View style={styles.stateBlock}>
              <View
                style={[styles.stateIconCircle, styles.stateIconCircleSuccess]}
              >
                <Icon name="check" size={32} color={color.text1} />
              </View>
              <Text style={styles.stateTitle}>You{"’"}re all set</Text>
              <Text style={styles.stateSub}>
                Your payout account is active. You can publish your offerings
                and accept payments.
              </Text>
            </View>
            <View style={styles.actionsCol}>
              <TapToPayOnboardingCard brand={brand} onSetUp={onOpenTapToPay} />
              <Button
                label="Done"
                onPress={handleDone}
                variant="primary"
                size="lg"
                fullWidth
                accessibilityLabel="Done"
              />
            </View>
          </>
        ) : null}

        {viewState === "checking-status" ? (
          <View style={styles.stateBlock}>
            <Spinner size={48} color={color.text1} />
            <Text style={styles.stateTitle}>Checking your payout status…</Text>
            <Text style={styles.stateSub}>
              We{"’"}re confirming your account before marking payments
              ready.
            </Text>
          </View>
        ) : null}

        {/* #4389 — after the secure setup: say what is happening and for how long. */}
        {viewState === "settling-status" ? (
          <View style={styles.stateBlock} testID="onboard-settling">
            <Spinner size={48} color={color.text1} />
            <Text style={styles.stateTitle} accessibilityRole="header">
              {BRAND_ONBOARD_COPY.onboard.checking}
            </Text>
            <Text style={styles.stateSub}>{BRAND_ONBOARD_COPY.onboard.checkingSub}</Text>
          </View>
        ) : null}

        {/* V3 ToS gate — Stripe idle path only. Paystack terms live inside
            BrandPaystackOnboardView (#3645 PR11c shared boundary). */}
        {viewState === "idle" && brand !== null && user !== null ? (
          <MinglaToSAcceptanceGate
            brandId={brand.id}
            userId={user.id}
            onPassed={handleTosPassed}
            onShown={handleTosShown}
            subtitle="A quick read before you sell or connect payouts."
          />
        ) : null}

        {/* #4389 — from setup: only a short loading line while the secure
            setup opens (the terms sheet alone if they are not accepted). */}
        {autoStartPending && !tosAsking ? (
          <View style={styles.stateBlock} testID="onboard-opening-secure-setup">
            <Spinner size={48} color={color.text1} />
            <Text style={styles.stateTitle}>{BRAND_ONBOARD_COPY.onboard.opening}</Text>
          </View>
        ) : null}

        {viewState === "idle" && awaitingLockState ? (
          <View style={styles.stateBlock} testID="onboard-awaiting-lock-state">
            <Spinner size={48} color={color.text1} />
            <Text style={styles.stateTitle}>Checking your payout status…</Text>
          </View>
        ) : null}

        {viewState === "idle" && !awaitingLockState && !autoStartPending ? (
          <>
            <View style={styles.stateBlock}>
              <Text style={styles.stateTitle} accessibilityRole="header">
                {BRAND_ONBOARD_COPY.onboard.title}
              </Text>
              <Text style={styles.stateSub}>{BRAND_ONBOARD_COPY.onboard.body}</Text>

              <View style={styles.prereqCard}>
                {fixedCountryOption !== null ? (
                  // #4389 — the saved bank country, read-only.
                  <>
                  <GlassCard variant="base" padding={space[4]}>
                    <View style={styles.countrySummaryRow}>
                      <Text style={styles.countrySummary} testID="onboard-country-summary">
                        {`${flagEmoji(fixedCountryOption.country)} ${fixedCountryOption.name} · ${fixedCountryOption.currency}`}
                      </Text>
                      {Platform.OS !== "web" && bankCountryChange === "change" ? (
                        <Button
                          label={secureSetupT("countryChange.change")}
                          onPress={(): void => {
                            setChangingCountry(true);
                            setReopenPickerOnReturn(true);
                          }}
                          variant="ghost"
                          size="sm"
                          accessibilityLabel={secureSetupT("countryChange.changeA11y", { country: fixedCountryOption.name })}
                          testID="onboard-change-country"
                        />
                      ) : null}
                    </View>
                  </GlassCard>
                  {Platform.OS !== "web" && bankCountryChange === "locked" ? (
                    <BankCountryLockedNote onSupport={handleSupport} />
                  ) : null}
                  </>
                ) : (
                  <BrandStripeCountryPicker
                    value={selectedCountry}
                    onChange={handleCountryChange}
                    disabled={countryPickerLocked}
                    helperText={countryPickerHelper}
                    warningText={countryPickerWarning}
                    extraOptions={PAYSTACK_PICKER_OPTIONS}
                    // Never opened over a locked row (a brand with a payment
                    // account keeps its country).
                    defaultOpen={reopenPickerOnReturn && !countryPickerLocked}
                  />
                )}
              </View>

              {/* #4389 — setup already listed what to have ready. */}
              {!fromSetup ? (
                <GlassCard
                  variant="base"
                  padding={space[4]}
                  style={styles.prereqCard}
                  testID="onboard-have-ready"
                >
                  <Text style={styles.prereqHeader}>{BRAND_ONBOARD_COPY.onboard.haveReady}</Text>
                  <Text style={styles.prereqItem}>{`• ${BRAND_ONBOARD_COPY.onboard.readyId}`}</Text>
                  <Text style={styles.prereqItem}>
                    {`• ${BRAND_ONBOARD_COPY.onboard.readyBank(
                      selectedCountry === null
                        ? null
                        : payoutCountryOption(selectedCountry)?.name ?? null,
                    )}`}
                  </Text>
                  <Text style={styles.prereqItem}>{`• ${BRAND_ONBOARD_COPY.onboard.readyTax}`}</Text>
                </GlassCard>
              ) : null}
            </View>

            <View style={styles.actionsCol}>
              {selectedCountry === NIGERIA_COUNTRY ? (
                // #3645 — Nigeria is showing in the country row but the brand
                // has not been switched (its card-rail status is not known
                // yet). The card-rail setup must never start for Nigeria;
                // confirming goes through the same path as picking it.
                <Button
                  label="Continue with Nigeria"
                  onPress={(): void => handleCountryChange(NIGERIA_COUNTRY)}
                  variant="primary"
                  size="lg"
                  fullWidth
                  accessibilityLabel="Continue with Nigeria as your payout country"
                  testID="onboard-confirm-nigeria"
                />
              ) : (
                <Button
                  label="Set up payments"
                  onPress={handleStart}
                  variant="primary"
                  size="lg"
                  fullWidth
                  disabled={!tosPassed || selectedCountry === null}
                  accessibilityLabel={
                    selectedCountry === null
                      ? "Choose a country first, then set up payments"
                      : tosPassed
                        ? "Start bank setup"
                        : "Accept Mingla terms first to start bank setup"
                  }
                  testID="onboard-start"
                />
              )}
            </View>

            <View style={styles.poweredByRow}>
              <Text style={styles.poweredByText}>
                Your data is encrypted.
              </Text>
            </View>
          </>
        ) : null}

        {viewState === "starting" ? (
          <View style={styles.stateBlock}>
            <Spinner size={48} color={color.text1} />
            <Text style={styles.stateTitle}>Setting up your payout account…</Text>
          </View>
        ) : null}

        {viewState === "in-flight" ? (
          <>
            <View style={styles.stateBlock}>
              <Spinner size={48} color={color.text1} />
              <Text style={styles.stateTitle}>
                {nativeSession !== null || Platform.OS !== "web"
                  ? "Finish secure setup"
                  : "Complete onboarding in the browser"}
              </Text>
              <Text style={styles.stateSub}>
                We{"’"}ll know automatically when you{"’"}re done. If the
                browser closed by accident, tap{" "}
                <Text style={styles.bold}>Continue setup</Text>.
              </Text>
            </View>

            <View style={styles.actionsCol}>
              <Button
                label="Continue setup"
                onPress={handleStart}
                variant="primary"
                size="lg"
                fullWidth
                accessibilityLabel="Continue bank setup"
              />
              <Pressable
                onPress={handleSupport}
                accessibilityLabel="Email Mingla support"
                accessibilityRole="link"
              >
                <Text style={styles.supportLink}>
                  Need help? Email {SUPPORT_EMAIL}
                </Text>
              </Pressable>
            </View>
          </>
        ) : null}

        {viewState === "complete-active" ? (
          <>
            <View style={styles.stateBlock}>
              <View
                style={[styles.stateIconCircle, styles.stateIconCircleSuccess]}
              >
                <Icon name="check" size={32} color={color.text1} />
              </View>
              <Text style={styles.stateTitle}>{"✓"} Set up complete</Text>
              <Text style={styles.stateSub}>
                You can publish your offerings and accept payments now.
              </Text>
            </View>
            <View style={styles.actionsCol}>
              <TapToPayOnboardingCard brand={brand} onSetUp={onOpenTapToPay} />
              <Button
                label="Done"
                onPress={handleDone}
                variant="primary"
                size="lg"
                fullWidth
                accessibilityLabel="Done"
              />
            </View>
          </>
        ) : null}

        {viewState === "complete-verifying" ? (
          <>
            <View style={styles.stateBlock}>
              <View
                style={[styles.stateIconCircle, styles.stateIconCircleSuccess]}
              >
                <Icon name="check" size={32} color={color.text1} />
              </View>
              <Text style={styles.stateTitle}>{"✓"} Submitted</Text>
              <Text style={styles.stateSub}>
                Your details are being verified. We{"’"}ll email you the
                moment it{"’"}s done — usually within minutes.
              </Text>
            </View>
            <View style={styles.actionsCol}>
              <Button
                label="Done"
                onPress={handleDone}
                variant="primary"
                size="lg"
                fullWidth
                accessibilityLabel="Done"
              />
            </View>
          </>
        ) : null}

        {viewState === "needs-information" ? (
          <>
            <View style={styles.stateBlock}>
              <View style={[styles.stateIconCircle, styles.stateIconCircleNeedsInfo]}>
                <Icon name="flag" size={32} color={color.errorText} />
              </View>
              <Text style={styles.stateTitle}>More information needed</Text>
              <Text style={styles.stateSub}>
                {errorMessage ??
                  "A few more details are needed before payments can be enabled."}
              </Text>
            </View>
            <View style={styles.actionsCol}>
              <Button
                label="Continue verification"
                onPress={handleStart}
                variant="primary"
                size="lg"
                fullWidth
                disabled={onboardMutation.isPending}
                accessibilityLabel="Continue verification"
              />
              <Button
                label="Back to payments"
                onPress={handleDone}
                variant="secondary"
                size="md"
                fullWidth
                accessibilityLabel="Back to payments"
              />
            </View>
          </>
        ) : null}

        {viewState === "cancelled" ? (
          <>
            <View style={styles.stateBlock}>
              <View style={[styles.stateIconCircle, styles.stateIconCircleFailed]}>
                <Icon name="flag" size={32} color={color.errorText} />
              </View>
              <Text style={styles.stateTitle}>Onboarding cancelled</Text>
              <Text style={styles.stateSub}>
                You can try again any time. Your account is saved — we{"’"}ll
                pick up where you left off.
              </Text>
            </View>
            <View style={styles.actionsCol}>
              <Button
                label="Continue setup"
                onPress={handleTryAgain}
                variant="primary"
                size="lg"
                fullWidth
                accessibilityLabel="Continue setup"
              />
              <Button
                label="Cancel"
                onPress={onCancel}
                variant="secondary"
                size="md"
                fullWidth
                accessibilityLabel="Cancel onboarding"
              />
            </View>
          </>
        ) : null}

        {viewState === "session-expired" ? (
          <>
            <View style={styles.stateBlock}>
              <View style={[styles.stateIconCircle, styles.stateIconCircleFailed]}>
                <Icon name="flag" size={32} color={color.errorText} />
              </View>
              <Text style={styles.stateTitle}>Onboarding link expired</Text>
              <Text style={styles.stateSub}>
                The bank setup link expired. Tap try again — your progress is
                saved.
              </Text>
            </View>
            <View style={styles.actionsCol}>
              <Button
                label="Try again"
                onPress={handleTryAgain}
                variant="primary"
                size="lg"
                fullWidth
                accessibilityLabel="Retry onboarding"
              />
              <Button
                label="Cancel"
                onPress={onCancel}
                variant="secondary"
                size="md"
                fullWidth
                accessibilityLabel="Cancel onboarding"
              />
            </View>
          </>
        ) : null}

        {viewState === "failed-network" ? (
          <>
            <View style={styles.stateBlock}>
              <View style={[styles.stateIconCircle, styles.stateIconCircleFailed]}>
                <Icon name="flag" size={32} color={color.errorText} />
              </View>
              <Text style={styles.stateTitle}>Couldn{"’"}t reach bank setup</Text>
              <Text style={styles.stateSub}>
                Check your connection and try again. If the problem continues,
                contact support.
              </Text>
            </View>
            <View style={styles.actionsCol}>
              <Button
                label="Try again"
                onPress={handleTryAgain}
                variant="primary"
                size="lg"
                fullWidth
                accessibilityLabel="Retry onboarding"
              />
              <Pressable
                onPress={handleSupport}
                accessibilityLabel="Email Mingla support"
                accessibilityRole="link"
              >
                <Text style={styles.supportLink}>
                  Email {SUPPORT_EMAIL}
                </Text>
              </Pressable>
            </View>
          </>
        ) : null}

        {viewState === "email-required" ? (
          <>
            <View style={styles.stateBlock}>
              <View style={[styles.stateIconCircle, styles.stateIconCircleFailed]}>
                <Icon name="mail" size={32} color={color.errorText} />
              </View>
              <Text style={styles.stateTitle}>{BRAND_EMAIL_REQUIRED_TITLE}</Text>
              <Text style={styles.stateSub}>{BRAND_EMAIL_REQUIRED_SUB}</Text>
            </View>
            <View style={styles.actionsCol}>
              {/* #3208 — deliberately NO "Try again": the same session and the
                  same brand record would be refused identically. */}
              {onEditContact ? (
                <Button
                  label="Add contact email"
                  onPress={onEditContact}
                  variant="primary"
                  size="lg"
                  fullWidth
                  accessibilityLabel="Add a contact email to your brand"
                />
              ) : null}
              <Pressable
                onPress={handleSupport}
                accessibilityLabel="Email Mingla support"
                accessibilityRole="link"
              >
                <Text style={styles.supportLink}>
                  Email {SUPPORT_EMAIL}
                </Text>
              </Pressable>
            </View>
          </>
        ) : null}

        {viewState === "failed-stripe" ? (
          <>
            <View style={styles.stateBlock}>
              <View style={[styles.stateIconCircle, styles.stateIconCircleFailed]}>
                <Icon name="flag" size={32} color={color.errorText} />
              </View>
              <Text style={styles.stateTitle}>
                {isCountryLockedError
                  ? "A payment account is already set up"
                  : "This account couldn't be verified"}
              </Text>
              <Text style={styles.stateSub}>
                {isCountryLockedError
                  ? errorMessage
                  : `${errorMessage ?? "Additional information is needed."} Try again or contact support.`}
              </Text>
            </View>
            <View style={styles.actionsCol}>
              {isCountryLockedError ? null : (
                <Button
                  label="Try again"
                  onPress={handleTryAgain}
                  variant="primary"
                  size="lg"
                  fullWidth
                  accessibilityLabel="Retry onboarding"
                />
              )}
              {isCountryLockedError ? (
                <Button
                  label="Back to payments"
                  onPress={handleDone}
                  variant="primary"
                  size="lg"
                  fullWidth
                  accessibilityLabel="Back to payments"
                />
              ) : null}
              <Pressable
                onPress={handleSupport}
                accessibilityLabel="Email Mingla support"
                accessibilityRole="link"
              >
                <Text style={styles.supportLink}>
                  Email {SUPPORT_EMAIL}
                </Text>
              </Pressable>
            </View>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  host: {
    flex: 1,
  },

  // Custom TopBar --------------------------------------------------------
  topBarRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space[4],
    paddingBottom: space[2],
    minHeight: 56,
  },
  topBarSlot: {
    flexShrink: 0,
    minWidth: 80,
  },
  topBarTitle: {
    flex: 1,
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: type.h1.fontWeight,
    color: color.text1,
    textAlign: "center",
  },

  // Body -----------------------------------------------------------------
  // ORCH-1403 — the scroll VIEWPORT fills the space under the fixed top bar
  // (flex:1). The scroll box, not the content, is bounded to the viewport, so
  // overflow scrolls instead of painting over the top bar.
  bodyScroll: {
    flex: 1,
  },
  // ORCH-1403 — contentContainerStyle for the body ScrollView. flexGrow:1 (was
  // flex:1 on a plain View) lets the content CENTER when it fits a tall screen
  // (unchanged look) but GROW past the viewport and SCROLL on a short screen —
  // killing the heading-over-top-bar overlap at ~640px.
  body: {
    flexGrow: 1,
    paddingHorizontal: space[4],
    justifyContent: "center",
    gap: space[7],
    // #4420 — on desktop the setup task reads as one 560 column (the
    // kit's modal width), not a strip across the whole page. No-op on phones.
    width: "100%",
    maxWidth: size.modal + space[4] * 2,
    alignSelf: "center",
  },
  stateBlock: {
    alignItems: "center",
    gap: space[4],
  },
  stateIconCircle: {
    width: 64,
    height: 64,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  stateIconCircleSuccess: {
    backgroundColor: color.fill.tabOn,
    borderColor: color.lineStrong,
  },
  stateIconCircleNeedsInfo: {
    backgroundColor: color.errorTint,
    borderColor: color.errorLine,
  },
  stateIconCircleFailed: {
    backgroundColor: color.errorTint,
    borderColor: color.errorLine,
  },
  stateTitle: {
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: type.h1.fontWeight,
    letterSpacing: type.h1.letterSpacing,
    color: color.text1,
    textAlign: "center",
  },
  stateSub: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    color: color.text2,
    textAlign: "center",
    paddingHorizontal: space[4],
  },
  addBankError: {
    color: color.errorText,
  },
  bold: {
    fontWeight: "600",
    color: color.text1,
  },
  actionsCol: {
    gap: space[2],
  },
  supportLink: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text3,
    textAlign: "center",
    paddingTop: space[2],
    textDecorationLine: "underline",
  },
  prereqCard: {
    marginTop: space[4],
    width: "100%",
  },
  countrySummaryRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[3],
  },
  countrySummary: {
    flexShrink: 1,
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    fontWeight: "600",
    color: color.text1,
  },
  prereqHeader: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    fontWeight: "700",
    letterSpacing: 1.4,
    color: color.text3,
    marginBottom: space[2],
  },
  prereqItem: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text2,
    paddingVertical: 2,
  },
  poweredByRow: {
    alignItems: "center",
    paddingTop: space[6],
  },
  poweredByText: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text3,
    textAlign: "center",
  },

  // #3645 — failed payout-country switch, shown above the Nigeria bank form.
  railSwitchError: {
    borderWidth: 1,
    borderColor: color.danger,
    backgroundColor: color.errorTint,
    borderRadius: 12,
    paddingHorizontal: space[4],
    paddingVertical: space[2],
  },
  railSwitchErrorText: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text1,
    textAlign: "center",
  },

  // Not-found ------------------------------------------------------------
  notFoundWrap: {
    flex: 1,
    paddingHorizontal: space[4],
    justifyContent: "center",
  },
  notFoundTitle: {
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: type.h1.fontWeight,
    letterSpacing: type.h1.letterSpacing,
    color: color.text1,
    marginBottom: space[1],
  },
  notFoundBody: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text2,
    marginBottom: space[4],
  },
  notFoundBtnRow: {
    flexDirection: "row",
    marginTop: space[2],
  },
});

export default BrandOnboardView;
