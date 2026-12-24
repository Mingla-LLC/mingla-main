// orch-strict-grep-allow orch-0892 — wizard uses a single ScrollView + keyboardShouldPersistTaps; SmartScrollView migration is a deferred keyboard-hygiene follow-up (token in first 3 lines: gate's multiline-import line-finder returns -1)
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
// ORCH-1165: library-backed keyboard-visibility read (gate-clean wrapper).
import { useKeyboardIsVisible } from "../../wrappers/useKeyboardIsVisible";
import { useScrollToTopOnStepChange } from "../../hooks/useScrollToTopOnStepChange";
// orch-strict-grep-allow orch-0892 — META-ORCH-1059 Sub-A rebuilds the experience
// wizard onto a multi-stop itinerary + lifted CreatorStep2When + two-mode pricing.
// Keyboard-input fields sit in a single ScrollView with keyboardShouldPersistTaps;
// SmartScrollView migration deferred to a dedicated keyboard-hygiene follow-up.
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import {
  radius,
  color,
  space,
  type,
} from "../../constants/designSystem";
import { useAuth } from "../../context/AuthContext";
import { useCurrentBrand } from "../../hooks/useCurrentBrand";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import {
  flushGuestPack,
  hasPendingGuestPack,
  releaseGuestPackSession,
  useGuestPackPending,
} from "../../utils/guestPackGate";
// #4548 — the guest pack editor loads with its own chunk. Declared here, not in
// a shared module: a module shared by several lazy screens is hoisted into the
// eager boot chunk, and this one must stay out of it.
const GuestPackEditorLazy = React.lazy(async () => ({
  default: (await import("../event/GuestPackEditor")).GuestPackEditor,
}));

import { useExperienceVenueDefault } from "../../hooks/useExperienceVenueDefault";
import {
  useExperienceDraftAdapter,
  type ExperienceGuestPrivacyState,
} from "../../hooks/useExperienceDraftAdapter";
import { supabase } from "../../services/supabase";
// ORCH-1339 — guest-privacy leaf-write RPC (never the big experience RPCs).
import { setEventGuestPrivacy } from "../../services/businessEvents";
import {
  EXTRA_GUESTS_ERROR,
  asExtraGuestCount,
  isExtraGuestCountError,
} from "../../constants/guestListPrivacy";
// issue #3284 — the one gated write owner for experience refund terms.
import type { RefundPolicy } from "../../services/refundPolicyModel";
import { setOfferingRefundPolicy } from "../../services/refundPolicyWrites";
import {
  firstRefundPolicyError,
  refundPoliciesEqual,
  refundTermsSaveFailureCopy,
} from "../../utils/refundPolicyTerms";
// META-ORCH-1187 [Growth Analytics Hub] — offering-published conversion (SC-6).
import { postHogService } from "../../services/postHogService";
import { captureHostSearchOutcome } from "../../analytics/searchOutcome";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Input } from "../ui/Input";
import type { TurnoutIntelSessionController } from "../intel/TurnoutIntelContext";
import { createDeferredTurnoutIntelProvider } from "../intel/createDeferredTurnoutIntelProvider";
import { useTurnoutFocusTarget } from "../intel/useTurnoutFocusTarget";
import type { TurnoutForecastController } from "../../hooks/useTurnoutForecast";
import type { TurnoutInputSource } from "../../utils/turnoutInput";
import { shouldTrackGatePublishedAnyway } from "../../utils/turnoutGateAnalytics";
import { Stepper } from "../ui/Stepper";
import { GlassCard } from "../ui/GlassCard";
import {
  DESKTOP_BEZEL_MARGIN,
  DESKTOP_WIZARD_FORM_MAX_WIDTH,
  DESKTOP_WIZARD_RAIL_WIDTH,
} from "../../constants/desktopLayout";
import { Toast } from "../ui/Toast";
// #1780 [bundle budget] — the invite surfaces come from their lazy owner, not
// from InvitePeopleStep directly. All four wizards are separate lazy route
// chunks, so a static import hoisted the whole invite cluster into `__common`,
// the boot payload every business-web visitor downloads (ORCH-1083 / #1509).
// See LazyInvitePeopleStep.tsx.
import {
  InvitePeoplePublishConfirmation,
  InvitePeopleStep,
  InvitePlanReviewSummary,
  type InviteNavigationState,
  InvitePlanSummaryBridge,
  PENDING_WIZARD_INVITE_SUMMARY,
  type WizardInvitePlanSummary,
} from "../invites/LazyInvitePeopleStep";
import {
  wizardInviteEstimateFailed,
  wizardInviteListFailed,
  wizardInviteSummaryReady,
} from "../invites/wizardInvitePublishGate";
import type { WizardInvitePlan, WizardInviteQuote } from "../../services/offeringInvitePlanService";
import { useFeatureFlag } from "../../hooks/useFeatureFlag";
import { useWizardHardwareBack } from "../../hooks/useWizardHardwareBack";
import { useUnsavedChangesGuard } from "../../hooks/useUnsavedChangesGuard";
import {
  shouldConfirmLeave,
  UNSAVED_CHANGES_DIALOG,
} from "../../utils/unsavedChangesGuard";
// #4420 — loaded when the discard dialog first opens: ConfirmDialog pulls
// reanimated, which the node render suites that mount this wizard cannot parse.
const LazyConfirmDialog = React.lazy(async () => {
  const mod = await import("../ui/ConfirmDialog");
  return { default: mod.ConfirmDialog };
});
import { CreatorStep2When } from "../event/LazyCreatorStep2When";
import { ExperienceCoverStep } from "./ExperienceCoverStep";
import type { CoverPatch } from "../ui/CoverPicker";
import { DEFAULT_TAKE_RATE_BPS } from "../../constants/pricing";
import type { PricingSwitchOverrides } from "../../services/pricingSwitchesService";
import { useBrandTaxRegistration } from "../../hooks/useBrandTaxRegistration";
import { ExperienceStopsStep } from "./ExperienceStopsStep";
import { ExperiencePricingStep } from "./ExperiencePricingStep";
import { StripeBlockedCard } from "../offering/StripeBlockedCard";
import {
  experienceDraftIsPaid,
  offeringNeedsStripeToPublish,
} from "../offering/publishStripeReadiness";
import { useOrganiserTermsPublishGate } from "../../hooks/useOrganiserTermsPublishGate";
import {
  buildBankSetupReturnPath,
  resolveExperienceWizardInitialStep,
  withBankSetupReturn,
} from "../../utils/bankSetupReturn";
import { payoutGateStatus } from "../../utils/brandPayout";
import {
  emptyPriceOption,
  emptyStop,
  initialWholePriceInput,
  priceOptionEntryIsValid,
  priceOptionsAsSaved,
  priceOptionToPayload,
  stopHasValidatedLocation,
  stopHasValidDescription,
  type ExperienceLocationMode,
  type ExperiencePriceOptionDraft,
  type ExperiencePricingMode,
  type ExperienceStopDraft,
  stopPriceEntryIsValid,
  perStopTotalMinor,
  stopAddressVisibilityPayload,
} from "./experienceWizardTypes";
import {
  adoptSavedTicketIds,
  wholePriceOptionsValid,
  wholePriceTotalMajor,
} from "./experienceWholePrice";
import {
  EXPERIENCE_INTENTS,
  normalizeExperienceIntents,
  type ExperienceIntentId,
} from "../../constants/experienceIntents";

import { EditAfterPublishExperienceBanner } from "./EditAfterPublishExperienceBanner";
import {
  validateLiveExperienceFieldUpdate,
  liveExperienceRejectCopy,
  type LiveExperiencePatch,
  type UpdateLiveExperienceRejectReason,
} from "../../utils/publishedExperienceEditGuards";
import {
  brandPaymentOnboardingRoute,
  EVENT_SPACE_TAKEN_COPY,
  isEventSpaceTakenRefusal,
  describeUserFacingError,
  isOrganiserTermsRefusalMessage,
  liveEditAddsFirstPaid,
  organiserTermsLiveEditSheetCopy,
  organiserTermsUnresolvedCopy,
  organiserTermsUnresolvedEditCopy,
  resolveProviderNeutralPaidPublishGuardCopy,
} from "../../utils/paidPublishGuards";
import type { ExperienceDetail } from "../../services/experienceDetailService";
import {
  useServerCoverAdoption,
  type FetchServerCover,
} from "../../hooks/useServerCoverAdoption";
import type { ServerDraftCover } from "../../utils/draftCoverBase";
import { asEventCoverMediaProvider } from "../../types/eventCoverProvider";
import type { ThemeInput } from "@mingla/offering-rendering";
// Deep import — avoid the package barrel (pulls expo-video via EventCoverMedia
// and breaks Host web render suites that load this wizard).
import { isOpenDailyExperience } from "@mingla/offering-rendering/experienceOpenDaily";
// #3372 — the price-field symbol reads "₦", not "NGN " (#3341 rule).
import { withCurrencyGlyph } from "@mingla/offering-rendering/currencyGlyph";
import {
  priceDecimals,
  priceFallbackDecimals,
} from "@mingla/offering-rendering/priceDecimals";
import {
  normalizeThemeOverrides,
  patchOfferingTheme,
} from "../../services/offeringTheme";
import { PayoutCountryInlinePrompt } from "../brand/PayoutCountryInlinePrompt";
import { currencyCodeOrNull } from "../../utils/currency";
import type { VenueLocation } from "../../services/venueFeaturesService";
import {
  EXPERIENCE_PAYOUT_COUNTRY_PUBLISH_COPY,
  experienceDisplayCurrencySymbol,
  experiencePublishNeedsPayoutCountry,
  isEventCurrencyRequiredRefusal,
} from "../../utils/experiencePublishCurrencyGate";
import { upfrontDraftPayload } from "../../utils/experienceUpfrontDraft";

// #1742 / ORCH-1083 — the gate sheet is needed only at the final publish door.
// Preload its async chunk one step early so opening it remains immediate while
// keeping the entire presentation/recommendation graph out of app startup.
const loadPrePublishGateSheet = async () => {
  const module = await import("../intel/PrePublishIntelligenceSurfaces");
  return { default: module.PrePublishGateSheet };
};
const LazyPrePublishGateSheet = React.lazy(loadPrePublishGateSheet);
// #5023 — City report while the date is being chosen; loads with the step that shows it.
const LazyCityReportWizardCard = React.lazy(async () => ({
  default: (await import("../cityReport/CityReportWizardCard")).CityReportWizardCard,
}));

const LazyTurnoutIntelProvider = createDeferredTurnoutIntelProvider(
  async () => {
    const module = await import("../intel/TurnoutIntelProvider");
    return { default: module.TurnoutIntelRuntime };
  },
);

export interface ExperienceCreatorWizardProps {
  brandId: string;
  onComplete: (newExperienceId: string) => void;
  /**
   * issue #3237 — fired just before `onComplete`, and only when the experience
   * was actually PUBLISHED (never for a draft save or a live edit), so the
   * route can confirm the publish on the manage screen.
   */
  onPublished?: (experienceId: string) => void;
  onCancel?: () => void;
  /** Optional AI-proposal / draft prefill (Layer 6 "Set up & publish"). */
  prefill?: { title?: string; description?: string; wholePriceMajor?: string };
  /**
   * META-ORCH-1059 Sub-B — edit-mode. When set, the wizard does NOT create a
   * new draft; it edits the existing draft row (its events-row id) in place.
   * The dashboard/edit route passes the draft id here so the cover step + the
   * publish/save path target the already-persisted row.
   */
  existingExperienceId?: string;
  /** Initial cover for edit-mode (so the cover step previews the saved cover). */
  initialCover?: CoverPatch;
  /** Full draft seed for edit-mode (stops + modes + pricing + when). */
  initialDraft?: ExperienceWizardInitialDraft;
  /**
   * META-ORCH-1059 Sub-E — LIVE-edit mode. When set, the experience is
   * scheduled/live (not a draft): the wizard shows the buyer-protection banner +
   * required reason, runs the client guard against the loaded experience, and
   * routes the single "Save changes" through biz_update_live_experience instead
   * of biz_publish_experience. Draft edits leave this undefined and keep the
   * existing Publish / Save-as-draft flow unchanged.
   */
  liveExperience?: ExperienceDetail;
  /**
   * issue #3827 — LIVE-edit only. One truthful line under the reason field:
   * whether buyers will be emailed about this change. Supplied by the route,
   * which reads `business_event_buyer_notice_status`; absent = no line.
   */
  liveBuyerNoticeLine?: string | null;
  /**
   * issue #3827 — LIVE-edit only. Turns the `buyer_notice` the save answered
   * with into the success toast, or null when the server scheduled no email.
   * Supplied by the route, so the wizard promises nothing by itself.
   */
  savedToastFor?: (buyerNotice: unknown) => string | null;
  /** Total confirmed (paid) order quantity for the live experience (refund-gate input). */
  liveSoldCount?: number;
  /**
   * #3645 — the step to open on (the edit route's `?step=`), used when the host
   * comes back from bank setup after a full page load. Unknown values start at
   * step 1.
   */
  initialStep?: number;
  /**
   * #4420 — a route-owned card shown at the top of the first step's scroll
   * (the edit route's owner-only "Eligible buyers" card). It used to sit
   * above the wizard header, pushing the stepper down the screen.
   */
  identityTopSlot?: React.ReactNode;
  /**
   * #4514 — a route-owned row shown at the bottom of the Cover step on a live
   * edit (the "Guest questions" row sits after Cover). It saves through its
   * own RPC, not through "Save changes".
   */
  coverBottomSlot?: React.ReactNode;
}


const ExperienceTitleInput: React.FC<{
  value: string;
  onChangeText: (value: string) => void;
}> = ({ value, onChangeText }) => {
  const ref = useRef<TextInput>(null);
  const focus = useCallback(() => ref.current?.focus(), []);
  const highlighted = useTurnoutFocusTarget("name", focus);
  return (
    <Input
      ref={ref}
      variant="text"
      value={value}
      onChangeText={onChangeText}
      placeholder="e.g. Friday Night Jazz Crawl"
      accessibilityLabel="Experience title"
      clearable
      style={highlighted ? styles.intelHighlight : undefined}
    />
  );
};

/** META-ORCH-1059 Sub-B — edit-mode seed for the whole wizard. */
export interface ExperienceWizardInitialDraft {
  title: string;
  description: string;
  /** META-ORCH-1059 CHANGE 2 — curated vibes (MULTI; edit-mode seed). */
  intents: ExperienceIntentId[];
  locationMode: ExperienceLocationMode;
  pricingMode: ExperiencePricingMode;
  stops: ExperienceStopDraft[];
  wholePriceMajor: string;
  /** issue #3281 R2 — optional seed of sellable price options. */
  priceOptions?: ExperiencePriceOptionDraft[];
  isFree: boolean;
  capacity: string;
  unlimited: boolean;
  /** issue #3281 R3 — total | per_day | per_start. */
  capacityScope?: "total" | "per_day" | "per_start";
  /** issue #3281 R3 — start grid minutes. */
  bookingSpacingMinutes?: number;
  /** issue #3281 R3 — min notice minutes. */
  minNoticeMinutes?: number;
  pricingSwitches: PricingSwitchOverrides;
  /** #1022 — seed the theme control from the persisted override columns. */
  themeOverrides?: ThemeInput | null;
  /**
   * issue #3284 — seed the Pricing refund card from `events.refund_policy`
   * (null = no terms). Optional so existing seeds stay valid.
   */
  refundPolicy?: RefundPolicy | null;
  when?: {
    whenMode: "single" | "recurring" | "multi_date";
    date: string | null;
    doorsOpen: string | null;
    endsAt: string | null;
    timezone: string;
    recurrenceRule: import("../../store/draftEventStore").RecurrenceRule | null;
    multiDates: import("../../store/draftEventStore").MultiDateEntry[] | null;
  };
}

type StepIndex = 1 | 2 | 3 | 4 | 5 | 6 | 7;

const LIVE_EDIT_STEPS = [
  { id: "identity", label: "Identity" },
  { id: "stops", label: "Stops" },
  { id: "when", label: "When" },
  { id: "pricing", label: "Pricing" },
  { id: "cover", label: "Cover" },
];

const CREATION_STEPS = [
  ...LIVE_EDIT_STEPS,
  { id: "invite", label: "Invite people" },
  { id: "review", label: "Review" },
];

/**
 * #4490 — the cover the server holds for an experience DRAFT right now. A
 * cover video finishes on the server after its sheet closes; this read lets
 * useServerCoverAdoption bring it back into the wizard (EventCreatorWizard
 * does the same through fetchServerDraftCover, which reads event drafts only).
 * Throws on a read error (the hook retries); null when no longer a draft.
 */
const fetchExperienceDraftCover: FetchServerCover = async (
  draftId: string,
): Promise<ServerDraftCover | null> => {
  const { data, error } = await supabase
    .from("events")
    .select(
      "cover_media_url,cover_media_poster_url,cover_media_type,cover_media_provider,cover_media_source_url,cover_media_credit,cover_media_credit_url,cover_media_alt",
    )
    .eq("id", draftId)
    .eq("event_type", "experience")
    .eq("status", "draft")
    .is("deleted_at", null)
    .maybeSingle();
  if (error !== null) throw error;
  if (data === null) return null;
  const text = (value: unknown): string | null =>
    typeof value === "string" && value.length > 0 ? value : null;
  const type = data.cover_media_type;
  return {
    coverMediaUrl: text(data.cover_media_url),
    coverMediaPosterUrl: text(data.cover_media_poster_url),
    coverMediaType:
      type === "image" || type === "video" || type === "gif" ? type : null,
    coverMediaProvider: asEventCoverMediaProvider(data.cover_media_provider),
    coverMediaSourceUrl: text(data.cover_media_source_url),
    coverMediaCredit: text(data.cover_media_credit),
    coverMediaCreditUrl: text(data.cover_media_credit_url),
    coverMediaAlt: text(data.cover_media_alt),
  };
};

const RPC_ERROR_COPY: Record<string, string> = {
  not_authenticated: "Please sign in again.",
  brand_not_found: "We couldn't find your brand.",
  insufficient_event_permission:
    "You don't have permission to publish for this brand.",
  experience_title_required: "Give your experience a title.",
  experience_description_invalid: "Description must be 10–500 characters.",
  event_currency_unsupported: "That currency isn't supported yet.",
  invalid_mode:
    "Something went wrong with the pricing/location setup. Try again.",
  experience_stop_count_invalid: "An experience needs 1–5 stops.",
  stop_name_required: "Every stop needs a name.",
  stop_description_required: "Every stop needs a short description.",
  experience_intent_required: "Pick the best vibe for this experience.",
  experience_intent_invalid:
    "That vibe isn't recognised. Pick one from the list.",
  stop_address_unvalidated: "Pick each stop's address from the suggestions.",
  stop_too_many_images: "Each stop can have up to 5 photos.",
  experience_price_invalid: "Set a valid price, or mark the experience free.",
  // #4490 — every price is named by the host.
  experience_price_name_required: "Give each price a name.",
  // #4490 — a cover video still finishing on the server.
  cover_media_persist_mismatch:
    "Your cover video is still processing. Try again in a minute.",
  event_date_required: "Pick at least one date.",
  slug_taken:
    "An experience with that name already exists. Try a small variation.",
  experience_not_found:
    "We couldn't find this experience. It may have been deleted.",
  event_not_an_experience: "That isn't an editable experience.",
  // #3281 bundle 6 — publishing again would delete dates that hold bookings.
  experience_dates_have_sales:
    "This experience already has bookings, so it can't be published again from scratch. Edit it from its page instead; your bookings stay as they are.",
  // META-ORCH-1059 Sub-E — live-edit refund-gate + lifecycle copy.
  experience_not_editable_status:
    "This experience can't be edited in its current state.",
  spots_scope_requires_start_time:
    "Per-day spots need one start time per day. Choose \"Per start time\" or widen the start spacing.",
  booking_spacing_invalid: "Choose how often guests can start (15 min to 2 hours).",
  capacity_scope_invalid: "Choose how spots are counted.",
  // #3281 3d — a stop's "Who sees the address" choice was not one of the three.
  stop_address_visibility_invalid:
    "Choose who sees each stop's address: show it, share it after booking, or send it yourself.",
};

/** #3645 — the draft is saved before the host leaves for bank setup. */
export const EXPERIENCE_SAVE_BEFORE_BANK_FAILED_COPY =
  "Couldn't save your draft, so you're still here. Check your connection and try again.";

const currencySymbolFor = (currency: string): string => {
  if (currency === "GBP") return "£";
  if (currency === "EUR") return "€";
  if (currency === "USD") return "$";
  // #3372 — a currency with a local glyph (naira) reads "₦", hugging the amount
  // the way "$" does; any other code keeps "CODE ".
  const glyph = withCurrencyGlyph(currency, currency);
  return glyph !== currency ? glyph : `${currency} `;
};

const EMPTY_COVER: CoverPatch = {
  coverMediaUrl: null,
  coverMediaPosterUrl: null,
  coverMediaType: null,
  coverMediaProvider: null,
  coverMediaSourceUrl: null,
  coverMediaCredit: null,
  coverMediaCreditUrl: null,
  coverMediaAlt: null,
};

export const ExperienceCreatorWizard: React.FC<
  ExperienceCreatorWizardProps
> = ({
  brandId,
  onComplete,
  onPublished,
  onCancel,
  prefill,
  existingExperienceId,
  initialCover,
  initialDraft,
  liveExperience,
  liveSoldCount,
  initialStep,
  identityTopSlot = null,
  coverBottomSlot = null,
  liveBuyerNoticeLine,
  savedToastFor,
}) => {
  const isLiveEdit = liveExperience !== undefined;
  const { user, signOut } = useAuth();
  const brand = useCurrentBrand();
  const { isWideDesktop } = useResponsiveLayout();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // #3645 PR11c — Organiser Terms before first paid listing publish.
  const {
    blockPaidPublishUntilAccepted,
    acceptTermsAfterServerRefusal,
    gateElement: organiserTermsGateElement,
  } = useOrganiserTermsPublishGate(
    brandId,
    // #4677 A — on a live edit the same sheet reads "Accept and save".
    isLiveEdit ? organiserTermsLiveEditSheetCopy(brand?.displayName) : undefined,
  );
  // #4677 A — the live save the terms sheet interrupted, resumed on accept.
  const resumeLiveSaveRef = useRef<() => void>(() => undefined);
  // ORCH-1165: this bare ScrollView has no KAS auto-scroll, so when the Done
  // bar (42pt) is up we add 42pt of bottom padding so the last field clears it.
  const keyboardVisible = useKeyboardIsVisible();
  const taxRegistration = useBrandTaxRegistration(brand?.id ?? null);
  const venueDefault = useExperienceVenueDefault(brandId);
  const scrollRef = useRef<ScrollView>(null);

  // The draft payload still carries a placeholder currency for a brand with
  // none (server behaviour, left alone by #3645). It is never DISPLAYED: a
  // brand with no currency shows no symbol and no currency code.
  const currency = brand?.defaultCurrency ?? "USD";
  const currencySymbol = experienceDisplayCurrencySymbol(
    brand?.defaultCurrency,
    currencySymbolFor,
  );
  const displayCurrency = currencyCodeOrNull(brand?.defaultCurrency);
  // #3645 — set when the server refused a publish for want of a currency even
  // though this client believed the brand had one (stale brand state).
  const [serverCurrencyRefusal, setServerCurrencyRefusal] = useState(false);

  const [step, setStep] = useState<StepIndex>(
    () => resolveExperienceWizardInitialStep(initialStep).start,
  );
  // #3645 — a host returning from bank setup to the Review step (7).
  const resumeReviewRef = useRef<boolean>(
    resolveExperienceWizardInitialStep(initialStep).resumeReview,
  );
  // Each step opens at the top — the ScrollView is shared by every step.
  useScrollToTopOnStepChange(scrollRef, step);
  const [intelGateOpen, setIntelGateOpen] = useState(false);
  useEffect(() => {
    if (step >= 4) void loadPrePublishGateSheet();
  }, [step]);
  const intelControllerRef = useRef<TurnoutForecastController | null>(null);
  const intelSessionRef = useRef<TurnoutIntelSessionController | null>(null);
  const [title, setTitle] = useState(
    initialDraft?.title ?? prefill?.title ?? "",
  );
  const [description, setDescription] = useState(
    initialDraft?.description ?? prefill?.description ?? "",
  );
  // META-ORCH-1059 CHANGE 2 — curated vibes (MULTI; ≥1 required at publish).
  const [intents, setIntents] = useState<ExperienceIntentId[]>(
    initialDraft?.intents ?? [],
  );
  // Toggle a vibe in/out; preserves the canonical EXPERIENCE_INTENTS order.
  const toggleIntent = useCallback((id: ExperienceIntentId): void => {
    setIntents((prev) =>
      prev.includes(id)
        ? prev.filter((x) => x !== id)
        : normalizeExperienceIntents([...prev, id]),
    );
  }, []);

  // Stops + modes
  const [locationMode, setLocationMode] = useState<ExperienceLocationMode>(
    initialDraft?.locationMode ?? "single",
  );
  const [pricingMode, setPricingMode] = useState<ExperiencePricingMode>(
    initialDraft?.pricingMode ?? "whole",
  );
  const [stops, setStops] = useState<ExperienceStopDraft[]>(
    initialDraft?.stops && initialDraft.stops.length > 0
      ? initialDraft.stops
      : [emptyStop()],
  );

  // Pricing
  // #3645 — starts EMPTY (0.00 is the field's placeholder, not its value).
  const [wholePriceMajor, setWholePriceMajor] = useState(() =>
    initialWholePriceInput(
      initialDraft?.wholePriceMajor ?? prefill?.wholePriceMajor,
    ),
  );
  const [isFree, setIsFree] = useState(initialDraft?.isFree ?? false);
  const [capacity, setCapacity] = useState(initialDraft?.capacity ?? "20");
  const [unlimited, setUnlimited] = useState(initialDraft?.unlimited ?? false);
  // issue #3281 R3 — spots scope (default total = legacy).
  const [capacityScope, setCapacityScope] = useState<
    "total" | "per_day" | "per_start"
  >(
    initialDraft?.capacityScope === "per_day" ||
      initialDraft?.capacityScope === "per_start"
      ? initialDraft.capacityScope
      : "total",
  );
  // issue #3281 R3 — start grid + notice (When step chips).
  const [bookingSpacingMinutes, setBookingSpacingMinutes] = useState(
    initialDraft?.bookingSpacingMinutes === 15 ||
      initialDraft?.bookingSpacingMinutes === 30 ||
      initialDraft?.bookingSpacingMinutes === 60 ||
      initialDraft?.bookingSpacingMinutes === 120
      ? initialDraft.bookingSpacingMinutes
      : 30,
  );
  const [minNoticeMinutes, setMinNoticeMinutes] = useState(
    typeof initialDraft?.minNoticeMinutes === "number" &&
      initialDraft.minNoticeMinutes >= 0
      ? initialDraft.minNoticeMinutes
      : 120,
  );
  // issue #3281 R2 — price options (ticket_types). Seed from the draft when
  // present; otherwise one Standard person option mirroring wholePriceMajor.
  const [priceOptions, setPriceOptions] = useState<ExperiencePriceOptionDraft[]>(
    () => {
      if (initialDraft?.priceOptions && initialDraft.priceOptions.length > 0) {
        return initialDraft.priceOptions;
      }
      return [
        emptyPriceOption({
          // #4490 — the host names the price; no forced Standard name.
          name: "",
          priceMajor: initialWholePriceInput(
            initialDraft?.wholePriceMajor ?? prefill?.wholePriceMajor,
          ),
          priceBasis: "person",
        }),
      ];
    },
  );
  const [pricingSwitches, setPricingSwitches] =
    useState<PricingSwitchOverrides>(
    initialDraft?.pricingSwitches ?? {
      passTax: null,
      passMinglaFee: null,
      passServiceFee: null,
    },
  );

  // Keep the lead option's amount in sync with the whole-price / free toggle.
  // Do NOT reset priceBasis — the Pricing step owns the unit selector.
  // #3645 bundle 2C — not on mount for a whole-price seed: it already pairs
  // them, except a saved paid experience whose first option is free (Kids 0
  // beside Adult, made through Ari), which must keep its saved option prices
  // until the host changes the price or the free switch. A per-stop seed
  // still syncs on mount (its whole price is 0 and must match the lead).
  const leadSyncMounted = useRef(initialDraft?.pricingMode !== "whole");
  useEffect(() => {
    if (!leadSyncMounted.current) {
      leadSyncMounted.current = true;
      return;
    }
    setPriceOptions((prev) => {
      if (prev.length === 0) return prev;
      const lead = prev[0];
      const nextMajor = isFree ? "0" : wholePriceMajor;
      if (lead.priceMajor === nextMajor) return prev;
      return [{ ...lead, priceMajor: nextMajor }, ...prev.slice(1)];
    });
  }, [wholePriceMajor, isFree]);

  // issue #3284 — the refund terms (Pricing step). Seeded from the live row in
  // live-edit and from the draft seed in draft-edit; null in create.
  const initialRefundPolicy: RefundPolicy | null =
    liveExperience?.refundPolicy ?? initialDraft?.refundPolicy ?? null;
  const [refundPolicy, setRefundPolicy] = useState<RefundPolicy | null>(
    initialRefundPolicy,
  );
  // What the server holds as far as this wizard knows: the seed, then every
  // value the gated owner confirmed. A save writes the terms only when they
  // differ from this, so an unchanged card never calls the owner (and never
  // needs it to exist), while a retry after a later failure does not re-send.
  const serverRefundPolicyRef = useRef<RefundPolicy | null>(initialRefundPolicy);
  const refundValid = firstRefundPolicyError(refundPolicy) === null;

  /**
   * issue #3284 — write changed refund terms through the gated owner. Returns
   * null when there was nothing to write or the write landed; otherwise the
   * owner's refusal. Never throws.
   */
  const writeRefundPolicyIfChanged = useCallback(
    async (
      targetId: string,
      reason: string | null,
    ): Promise<Extract<
      Awaited<ReturnType<typeof setOfferingRefundPolicy>>,
      { ok: false }
    > | null> => {
      if (refundPoliciesEqual(refundPolicy, serverRefundPolicyRef.current)) {
        return null;
      }
      const result = await setOfferingRefundPolicy(targetId, refundPolicy, reason);
      if (!result.ok) return result;
      serverRefundPolicyRef.current = result.refundPolicy;
      return null;
    },
    [refundPolicy],
  );

  const [submitting, setSubmitting] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [showStepErrors, setShowStepErrors] = useState(false);
  // META-ORCH-1059 Sub-E — live-edit reason + inline rejection message.
  const [liveEditReason, setLiveEditReason] = useState("");
  const [liveEditError, setLiveEditError] = useState<string | null>(null);
  const [invitePlan, setInvitePlan] = useState<WizardInvitePlan | null>(null);
  const [inviteQuote, setInviteQuote] = useState<WizardInviteQuote | null>(null);
  const [inviteConfirmVisible, setInviteConfirmVisible] = useState(false);
  const [inviteNavigation, setInviteNavigation] = useState<InviteNavigationState | null>(null);
  const [checkingInvitePublish, setCheckingInvitePublish] = useState(false);

  // META-ORCH-1059 Sub-B — draft-first lifecycle. A server draft row (and thus
  // an events-row id) is created UP FRONT so the Cover step has a real id for
  // the video-capable picker. In edit-mode the id is the existing draft.
  const [experienceId, setExperienceId] = useState<string | null>(
    existingExperienceId ?? null,
  );
  // #4548 — the guest pack's working copy lives as long as this wizard does.
  useEffect(
    () => () => releaseGuestPackSession(experienceId),
    [experienceId],
  );
  const inviteFlag = useFeatureFlag("business_wizard_invite_selection_v1");
  // #1780 [bundle budget] — the saved selection arrives from the LAZY invite
  // module, not from a hook imported here. All four wizards are separate lazy
  // route chunks, so an eager `useOfferingInvitePlanSummary` import kept that
  // hook and offeringInvitePlanService in `__common`, the payload every
  // business-web visitor downloads. The bridge below calls the same hook with
  // the same inputs on the far side of the chunk and reports each result here;
  // the snapshot has the hook's own shape, so every expression that reads it is
  // unchanged. Until it arrives this is PENDING_WIZARD_INVITE_SUMMARY, which
  // reads as "still loading", so Publish readiness and the rollback step
  // correction stay CLOSED rather than acting on a value we do not have.
  const [persistedInvite, setPersistedInvite] =
    useState<WizardInvitePlanSummary>(PENDING_WIZARD_INVITE_SUMMARY);
  const inviteEnabled = !isLiveEdit && (inviteFlag.data === true ||
    (persistedInvite.plan.data?.selectedCount ?? 0) > 0);
  const inviteRollbackReady = isLiveEdit || (inviteFlag.data === false &&
    !inviteFlag.isPending && !inviteFlag.isFetching && !inviteFlag.isError &&
    persistedInvite.plan.data?.selectedCount === 0 &&
    !persistedInvite.plan.isPending && !persistedInvite.plan.isFetching &&
    !persistedInvite.plan.isError);
  const steps = inviteEnabled ? CREATION_STEPS : LIVE_EDIT_STEPS;
  const finalStep: StepIndex = inviteEnabled ? 7 : 5;
  useEffect(() => {
    if (persistedInvite.plan.data !== undefined) setInvitePlan(persistedInvite.plan.data);
    if (persistedInvite.quote.data !== undefined) setInviteQuote(persistedInvite.quote.data);
  }, [persistedInvite.plan.data, persistedInvite.quote.data]);
  useEffect(() => {
    if (!inviteEnabled) setStep((value) => value > 5 ? 5 : value);
  }, [inviteEnabled]);
  // #3645 — back from bank setup onto Review: land there once the invite step
  // is known to be on (Review does not exist until then).
  useEffect(() => {
    if (inviteEnabled && resumeReviewRef.current) {
      resumeReviewRef.current = false;
      setStep(7);
    }
  }, [inviteEnabled]);
  // #4420 — nobody invited: Publish never waits on the delivery estimate.
  const inviteGateInput = {
    inviteEnabled, plan: invitePlan, quote: inviteQuote, summary: persistedInvite,
  };
  const inviteSummaryReady = wizardInviteSummaryReady(inviteGateInput);
  const inviteEstimateFailed = wizardInviteEstimateFailed(inviteGateInput);
  const inviteListFailed = wizardInviteListFailed(inviteGateInput);
  const invitePublishReady = inviteEnabled ? inviteSummaryReady : inviteRollbackReady;
  const handleInvitePlanChange = useCallback((
    plan: WizardInvitePlan | null,
    quote: WizardInviteQuote | null,
    navigation: InviteNavigationState,
  ) => {
    setInvitePlan(plan);
    setInviteQuote(quote);
    setInviteNavigation(navigation);
  }, []);
  const [creatingDraft, setCreatingDraft] = useState(false);
  const draftCreateInFlight = useRef(false);

  // #1022 B-1 — biz_create_experience and biz_publish_experience write ZERO
  // theme override columns (orchestrator-verified). A publish payload key
  // would persist NOTHING: publish succeeds, no error surfaces, the colour is
  // simply gone. The theme is therefore written client-side, straight to the
  // columns, debounced 400ms and force-flushed at the two moments an id
  // becomes authoritative (draft creation, and publish).
  const [themeOverrides, setThemeOverrides] = useState<ThemeInput | null>(
    normalizeThemeOverrides(initialDraft?.themeOverrides ?? null),
  );
  const themeOverridesRef = useRef<ThemeInput | null>(themeOverrides);
  const themeDirtyRef = useRef(false);
  const themeWriteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    themeOverridesRef.current = themeOverrides;
  }, [themeOverrides]);

  const flushThemeWrite = useCallback(
    async (targetId: string): Promise<void> => {
      if (themeWriteTimerRef.current !== null) {
        clearTimeout(themeWriteTimerRef.current);
        themeWriteTimerRef.current = null;
      }
      if (!themeDirtyRef.current) return;
      try {
        await patchOfferingTheme({
          offeringId: targetId,
          themeOverrides: themeOverridesRef.current,
        });
        themeDirtyRef.current = false;
      } catch {
        // Constitution #3 — never fail silently.
        setToast("Couldn't save your theme. Reopen Theme and try again.");
      }
    },
    [],
  );

  const handleThemeChange = useCallback((next: ThemeInput | null): void => {
    themeDirtyRef.current = true;
    setThemeOverrides(normalizeThemeOverrides(next));
  }, []);

  useEffect(() => {
    if (experienceId === null) return;
    if (!themeDirtyRef.current) return;
    if (themeWriteTimerRef.current !== null) {
      clearTimeout(themeWriteTimerRef.current);
    }
    themeWriteTimerRef.current = setTimeout(() => {
      themeWriteTimerRef.current = null;
      void flushThemeWrite(experienceId);
    }, 400);
    return (): void => {
      if (themeWriteTimerRef.current !== null) {
        clearTimeout(themeWriteTimerRef.current);
        themeWriteTimerRef.current = null;
      }
    };
  }, [experienceId, themeOverrides, flushThemeWrite]);
  const [cover, setCover] = useState<CoverPatch>(initialCover ?? EMPTY_COVER);
  // #4490 — a cover video finishes on the server after its sheet closes.
  // Adopt it on every step change and app foreground (as the event wizard
  // does), so a later save never sends an empty cover over the server's one.
  // A live edit has no draft row to read, so adoption stays off there.
  const handleAdoptServerCover = useCallback(
    (server: ServerDraftCover): void => {
      setCover((prev) => ({ ...prev, ...server }));
    },
    [],
  );
  useServerCoverAdoption({
    draftId: experienceId ?? "d_pending_experience",
    fetchServerCover:
      experienceId !== null && !isLiveEdit ? fetchExperienceDraftCover : undefined,
    localCoverUrl: cover.coverMediaUrl,
    watching: false,
    pulse: step,
    onAdopt: handleAdoptServerCover,
    onReadError: () => setToast("Couldn't refresh your cover. Retrying shortly."),
  });

  // ORCH-1339 (D5) — the two guest-privacy display gates (wizard-owned state;
  // Pricing-step accordion is their single home for create AND edit).
  const [guestPrivacy, setGuestPrivacy] = useState<ExperienceGuestPrivacyState>(
    {
    privateGuestList: false,
    hideRemainingCount: false,
    extraGuestCount: 0,
    },
  );
  // issue #3827 going-box — the stored own-list count. The leaf is sent the
  // count ONLY when it changed, so a privacy-only save still resolves on a
  // server that predates the parameter.
  const storedExtraGuestCountRef = useRef(0);
  const guestPrivacyPatch = useCallback(
    (): Parameters<typeof setEventGuestPrivacy>[1] => ({
      privateGuestList: guestPrivacy.privateGuestList,
      hideRemainingCount: guestPrivacy.hideRemainingCount,
      ...(guestPrivacy.extraGuestCount !== storedExtraGuestCountRef.current
        ? { extraGuestCount: guestPrivacy.extraGuestCount }
        : {}),
    }),
    [guestPrivacy],
  );
  // ORCH-1339 — edit-mode hydration. SPEC §4.5-D routes hydration through the
  // experience mappers, but the edit route's initialDraft is built from
  // experienceDetailService (outside this leg's allowlist), so the wizard
  // self-hydrates the two theme leaves with ONE owner-scoped read (the same
  // events.theme path the RPCs read; RLS: brand members read their own rows).
  // Create mode keeps the false defaults.
  useEffect(() => {
    if (
      existingExperienceId === undefined ||
      existingExperienceId.length === 0
    ) {
      return;
    }
    let cancelled = false;
    void (async (): Promise<void> => {
      const { data, error } = await supabase
        .from("events")
        .select("theme")
        .eq("id", existingExperienceId)
        .maybeSingle();
      if (cancelled || error !== null || data === null) return;
      const theme = data.theme as Record<string, unknown> | null;
      const be = theme?.business_event;
      const beObj =
        be !== null && typeof be === "object"
          ? (be as Record<string, unknown>)
          : {};
      const settings = beObj.settings;
      const s =
        settings !== null && typeof settings === "object"
          ? (settings as Record<string, unknown>)
          : {};
      const storedExtra = asExtraGuestCount(s.extraGuestCount);
      storedExtraGuestCountRef.current = storedExtra;
      setGuestPrivacy({
        privateGuestList: s.privateGuestList === true,
        hideRemainingCount: s.hideRemainingCount === true,
        extraGuestCount: storedExtra,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [existingExperienceId]);

  // #4490 fix 2 (N84) — a venue picked in Where fills the first stop's place
  // (name, address, pin); "Somewhere else" leaves the stops as typed.
  const onVenuePlace = useCallback((venue: VenueLocation | null): void => {
    if (venue === null) return;
    setStops((prev) => {
      if (prev.length === 0) return prev;
      const complete = venue.city !== null && venue.lat !== null && venue.lng !== null;
      const first = prev[0];
      return [
        {
          ...first,
          placeId: venue.placeId,
          placeName: venue.name,
          address: venue.address ?? venue.name,
          city: venue.city,
          countryCode: venue.countryCode,
          lat: complete ? venue.lat : null,
          lng: complete ? venue.lng : null,
          coordinatePrecision: complete ? "approximate" : null,
        },
        ...prev.slice(1),
      ];
    });
  }, []);

  // When-step adapter (feeds the lifted CreatorStep2When). Edit-mode seeds it.
  // ORCH-1339 — the synthetic draft carries the wizard's guest-privacy state.
  const whenAdapter = useExperienceDraftAdapter(
    brandId,
    initialDraft?.when,
    guestPrivacy,
    {
      brandZone: brand?.defaultTimezone ?? null,
      payoutCountry: brand?.payoutCountry ?? brand?.paymentCountry ?? null,
      currency: brand?.defaultCurrency ?? null,
    },
  );

  // Seed stop 1 from the brand venue default (design §2.7): name/address text
  // only; placeId stays null so the brand must confirm a real address pick.
  useEffect(() => {
    if (
      venueDefault.hasPrefill &&
      venueDefault.defaultVenue.trim().length > 0
    ) {
      setStops((prev) => {
        if (prev.length === 0) return prev;
        if (
          prev[0].address.trim().length > 0 ||
          prev[0].placeName.trim().length > 0
        )
          return prev;
        const seeded = [...prev];
        seeded[0] = { ...seeded[0], address: venueDefault.defaultVenue.trim() };
        return seeded;
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [venueDefault.hasPrefill, venueDefault.defaultVenue]);

  const resolvedTotalMajor = useMemo(() => {
    if (isFree) return 0;
    // issue #3281 — a free first option (Kids 0 beside Adult) never makes a
    // paid experience 0: the paid gates and whole_price_cents read this.
    if (pricingMode === "whole") return wholePriceTotalMajor(priceOptions, wholePriceMajor);
    // #3645 bundle 2A — the server's per-stop sum (each stop rounded to minor
    // units first), so "is it paid" and the Terms gate agree with publish.
    return perStopTotalMinor(stops) / 100;
  }, [isFree, pricingMode, stops, wholePriceMajor, priceOptions]);

  // #4677 A — was the live experience already taking money when it loaded?
  // A live edit that makes it paid for the first time asks for the terms.
  const livePaidAtLoadRef = useRef<boolean | null>(null);
  if (livePaidAtLoadRef.current === null) {
    livePaidAtLoadRef.current = experienceDraftIsPaid({ isFree, resolvedTotalMajor });
  }

  const turnoutSource = useMemo<TurnoutInputSource>(
    () => ({
      kind: "experience",
      title,
      intents,
      stops,
      when: whenAdapter.whenState,
      pricingMode,
      resolvedTotalMajor,
      isFree,
      capacity,
      unlimited,
      brandDefaultCurrency: brand?.defaultCurrency ?? null,
    }),
    [
      brand?.defaultCurrency,
      capacity,
      intents,
      isFree,
      pricingMode,
      resolvedTotalMajor,
      stops,
      title,
      unlimited,
      whenAdapter.whenState,
    ],
  );

  // ORCH-1076 Stream B — proactive Stripe gate. A paid experience
  // (!isFree && resolvedTotalMajor > 0, mirroring the ORCH-1075 server
  // predicate across whole + per-stop modes) on a brand that can't yet charge
  // needs Stripe before it can publish. Live-edit experiences keep ONLY the
  // reactive ORCH-1075 catch (D-1: no proactive banner on edit-to-paid). The
  // reactive RPC catch in handleSubmit stays the canonical fail-close.
  const experienceNeedsStripe = useMemo(
    () =>
      !isLiveEdit &&
      offeringNeedsStripeToPublish({
        isPaid: experienceDraftIsPaid({ isFree, resolvedTotalMajor }),
        stripeStatus: payoutGateStatus(brand),
      }),
    [isLiveEdit, isFree, resolvedTotalMajor, brand],
  );

  // #3645 — the Organiser Terms sheet resumes the publish it interrupted. The
  // ref always holds the LATEST beginPublish.
  const resumePublishRef = useRef<() => void>(() => undefined);

  // Per-step Continue gate.
  const stopsValid = useMemo(() => {
    if (stops.length < 1 || stops.length > 5) return false;
    return stops.every((s, i) => {
      if (s.placeName.trim().length === 0) return false;
      // CHANGE 3 — every stop needs a description.
      if (!stopHasValidDescription(s)) return false;
      const needsAddress = locationMode === "per_stop" || i === 0;
      if (needsAddress && !stopHasValidatedLocation(s)) return false;
      return true;
    });
  }, [stops, locationMode]);

  const pricingValid = useMemo(() => {
    if (!unlimited && (parseInt(capacity, 10) || 0) <= 0) return false;
    // issue #3281 R2 — every visible option must be coherent. A name the
    // step does not show is checked as it will be saved (priceOptionsAsSaved).
    if (
      !priceOptionsAsSaved(priceOptions, pricingMode, isFree).every((o) =>
        priceOptionEntryIsValid(o, isFree),
      )
    ) {
      return false;
    }
    if (isFree) return true;
    // #3645 — same rule as the server: a price that rounds to 0 minor units is no price.
    // #3645 bundle 2C — and, as the server checks, some option is priced.
    // issue #3281 — checked over every option, in any order: a free first
    // option beside a paid one no longer blocks Continue.
    if (pricingMode === "whole") return wholePriceOptionsValid(priceOptions);
    // #3645 — per-stop: an EMPTY price means that one stop costs nothing (same
    // as 0), so only something typed that is not a valid amount is invalid.
    // Bundle 2A: but, as for whole price, a paid experience whose stops total
    // 0 is no price (the server refuses it with experience_price_invalid).
    // Marking it free is the way to make the experience free.
    return (
      stops.every((s) => stopPriceEntryIsValid(s.priceMajor)) &&
      perStopTotalMinor(stops) > 0
    );
  }, [
    unlimited,
    capacity,
    isFree,
    pricingMode,
    stops,
    priceOptions,
  ]);

  // issue #3281 — why the Pricing step is not valid, in words (Continue,
  // Publish and Save changes all say it; never a silent block).
  const pricingBlockedReason = useCallback(
    (action: "continuing" | "publishing" | "saving" | "adding add-ons"): string => {
      if (!unlimited && (parseInt(capacity, 10) || 0) <= 0) {
        return `Set how many people can book (or choose unlimited) before ${action}.`;
      }
      if (
        priceOptionsAsSaved(priceOptions, pricingMode, isFree).some(
          (o) => o.name.trim().length === 0,
        )
      ) {
        return `Give each price a name on the Pricing step before ${action}.`;
      }
      return `Set a valid price (or mark it free) before ${action}.`;
    },
    [unlimited, capacity, priceOptions, pricingMode, isFree],
  );

  // #4420 B7 — the existing per-step Continue rule, as a function of the step
  // so the clickable stepper can ask it for every step. No new rule.
  const stepIsValid = useCallback((target: StepIndex): boolean => {
    if (target === 1)
      return (
        title.trim().length > 0 &&
        description.trim().length >= 10 &&
        intents.length > 0
      );
    if (target === 2) return stopsValid;
    if (target === 3) return whenAdapter.isValid;
    // issue #3284 — an invalid refund tier blocks Continue like a bad price.
    if (target === 4) return pricingValid && refundValid;
    return true;
  }, [
    title,
    description,
    intents,
    stopsValid,
    whenAdapter.isValid,
    pricingValid,
    refundValid,
  ]);
  const canContinue = useMemo(() => stepIsValid(step), [stepIsValid, step]);
  // A step is reachable up to the first step the Continue rule rejects.
  const furthestValidIndex = useMemo((): number => {
    for (let index = 0; index < steps.length; index += 1) {
      if (!stepIsValid((index + 1) as StepIndex)) return index;
    }
    return steps.length - 1;
  }, [stepIsValid, steps.length]);

  // #4420 — this wizard keeps every field on screen until Save draft /
  // Publish / Save changes (no field autosave), so closing step 1 with edits
  // asks first. `hasUnsavedEditsRef` is filled below, once the payload exists.
  const hasUnsavedEditsRef = useRef(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const goBack = useCallback((): void => {
    if (step === 6 && inviteNavigation?.phase === "saving") return;
    if (step === 1) {
      if (hasUnsavedEditsRef.current) {
        setDiscardOpen(true);
        return;
      }
      onCancel?.();
    } else setStep((prev) => Math.max(1, prev - 1) as StepIndex);
  }, [inviteNavigation?.phase, onCancel, step]);

  // #3446 — Android back = this wizard's own Back (step > 1) or close (step 1). See I-3446-WIZARD-ANDROID-BACK-IS-STEP-BACK.
  useWizardHardwareBack({
    isFirstStep: step === 1,
    busy: submitting || checkingInvitePublish || creatingDraft,
    exitSurfaced: discardOpen,
    onStepBack: goBack,
    onExit: goBack,
  });

  const buildPayload = useCallback(
    (publish: boolean) => {
      const whenPayload = whenAdapter.toPayloadWhen();
      // issue #3281 R2 — per-stop keeps the single summed ticket (omit options).
      // Free zeroes every emitted option without discarding local drafts. Shared
      // Total spots / Unlimited own capacity on every option.
      const priceOptionsPayload =
        pricingMode === "per_stop"
          ? null
          : priceOptionsAsSaved(priceOptions, pricingMode, isFree).map((opt) => {
              const payload = priceOptionToPayload(opt);
              return {
                ...payload,
                ...(opt.ticketTypeId ? { id: opt.ticketTypeId } : {}),
                price_cents: isFree ? 0 : payload.price_cents,
                capacity: unlimited ? null : parseInt(capacity, 10) || null,
              };
            });
      return {
        title: title.trim(),
        description: description.trim(),
        experience_intents: intents,
        currency,
        location_mode: locationMode,
        pricing_mode: pricingMode,
        whole_price_cents: Math.round(resolvedTotalMajor * 100),
        is_free: isFree,
        capacity: unlimited ? null : parseInt(capacity, 10) || null,
        capacity_scope: capacityScope,
        booking_spacing_minutes: bookingSpacingMinutes,
        min_notice_minutes: minNoticeMinutes,
        pass_tax: pricingSwitches.passTax,
        pass_mingla_fee: pricingSwitches.passMinglaFee,
        pass_service_fee: pricingSwitches.passServiceFee,
        stops: stops.map((s, i) => ({
          // issue #3281 3d — who sees this stop's street. Single location mode
          // sends Stop 1's choice for every stop (the server enforces the
          // same). An older draft without the key sends nothing, so the
          // server keeps the stored value.
          ...stopAddressVisibilityPayload(stops, i, locationMode),
          stop_order: i,
          place_id: s.placeId,
          place_name: s.placeName.trim(),
          address: s.address.trim(),
          city: s.city,
          region: s.region,
          country_code: s.countryCode,
          lat: s.lat,
          lng: s.lng,
          // Issue #1363 — capture precision per stop (exact | approximate | null).
          // NOTE: the biz_publish_experience RPC must be amended to WRITE this to
          // experience_stops.coordinate_precision + drop its place_id guard (see
          // IMPLEMENTATION report gap G1). Passing it here is forward-safe.
          coordinate_precision: s.coordinatePrecision ?? null,
          image_urls: s.imageUrls,
          start_time: s.startTime,
          start_offset_minutes:
            typeof s.startOffsetMinutes === "number"
              ? s.startOffsetMinutes
              : null,
          // #3645 bundle 2A — a free experience sends every stop price as 0.
          price_cents:
            pricingMode === "per_stop" && !isFree
              ? Math.round((parseFloat(s.priceMajor) || 0) * 100)
              : 0,
          ai_description: s.description.trim(),
        })),
        whenMode: whenPayload.whenMode,
        when: whenPayload.when,
        multiDates: whenPayload.multiDates,
        recurrence_rules: whenPayload.recurrence_rules,
        timezone: whenPayload.timezone,
        ...(priceOptionsPayload !== null
          ? { price_options: priceOptionsPayload }
          : {}),
        // META-ORCH-1059 BUG 3 — thread the cover so the RPC persists the 7
        // cover_media_* columns. Pexels/Giphy/Library picks only emit a patch
        // to wizard state; without this the RPC drops the cover entirely.
        cover: {
          coverMediaUrl: cover.coverMediaUrl,
          coverMediaPosterUrl: cover.coverMediaPosterUrl,
          coverMediaType: cover.coverMediaType,
          coverMediaProvider: cover.coverMediaProvider,
          coverMediaSourceUrl: cover.coverMediaSourceUrl,
          coverMediaCredit: cover.coverMediaCredit,
          coverMediaCreditUrl: cover.coverMediaCreditUrl,
          coverMediaAlt: cover.coverMediaAlt,
          // issue #868 [cover-gallery] — ADDITIONAL image/GIF items. biz_publish_experience
          // reads v_cover->'coverGallery' (§M.2). Independent of the cover fields.
          coverGallery: cover.coverGallery ?? [],
        },
      };
    },
    [
      whenAdapter,
      title,
      description,
      intents,
      currency,
      locationMode,
      pricingMode,
      resolvedTotalMajor,
      isFree,
      unlimited,
      capacity,
      capacityScope,
      bookingSpacingMinutes,
      minNoticeMinutes,
      pricingSwitches,
      stops,
      priceOptions,
      cover,
    ],
  );

  // #4420 — dirty = the payload differs from the one the wizard opened with.
  // Until the host first touches the form, the baseline follows the payload,
  // so seeds and late reads (brand currency, venue default) never count.
  const payloadKey = useMemo(
    () => JSON.stringify(buildPayload(false)),
    [buildPayload],
  );
  const payloadBaselineRef = useRef<string | null>(null);
  const formTouchedRef = useRef(false);
  useEffect(() => {
    if (payloadBaselineRef.current === null || !formTouchedRef.current) {
      payloadBaselineRef.current = payloadKey;
    }
  }, [payloadKey]);
  // #4548 — a typed guest pack change counts as an unsaved edit too.
  const guestPackPending = useGuestPackPending(experienceId);
  const hasUnsavedEdits = shouldConfirmLeave({
    dirty:
      (payloadBaselineRef.current !== null &&
        payloadKey !== payloadBaselineRef.current) ||
      guestPackPending,
    busy: submitting,
  });
  hasUnsavedEditsRef.current = hasUnsavedEdits;
  useUnsavedChangesGuard({
    dirty: hasUnsavedEdits,
    onRequestLeave: goBack,
    hardwareBack: false,
  });

  // META-ORCH-1059 Sub-B — create the server draft row up front (returns its
  // events-row id) so the Cover step's video-capable picker has a real id.
  // Idempotent: only creates once; edit-mode short-circuits to the existing id.
  const ensureDraft = useCallback(async (): Promise<string | null> => {
    if (experienceId !== null) return experienceId;
    if (draftCreateInFlight.current) return null;
    draftCreateInFlight.current = true;
    setCreatingDraft(true);
    try {
      const { data, error } = await supabase.rpc("biz_create_experience", {
        p_brand_id: brandId,
        // N129 (#4490): the up-front draft is made when the host leaves
        // Identity, before any price has a name; unnamed seeds would be
        // refused (experience_price_name_required) and the Cover step would
        // wait forever. Prices are written by the save / publish that follows.
        p_payload: upfrontDraftPayload(buildPayload(false)),
        p_publish: false,
      });
      if (error !== null) {
        const code = error.message ?? "";
        throw new Error(
          RPC_ERROR_COPY[code] ?? "Couldn't start your draft. Tap to retry.",
        );
      }
      const result = data as { event?: { id?: string }; tickets?: unknown } | null;
      const newId = result?.event?.id;
      if (typeof newId !== "string") {
        throw new Error("Couldn't start your draft. Tap to retry.");
      }
      // issue #3281 — the draft's starting price row IS the host's first
      // option: keep its id so the next save renames it in place (never a
      // stray "Standard" beside the host's own prices).
      setPriceOptions((prev) => adoptSavedTicketIds(prev, result?.tickets));
      setExperienceId(newId);
      // #1022 — the row now exists; flush any theme picked before it did.
      void flushThemeWrite(newId);
      return newId;
    } catch (e) {
      setToast(
        e instanceof Error
          ? e.message
          : "Couldn't start your draft. Tap to retry.",
      );
      return null;
    } finally {
      draftCreateInFlight.current = false;
      setCreatingDraft(false);
    }
  }, [brandId, buildPayload, experienceId, flushThemeWrite]);

  // issue #3281 — before the Add-ons editor opens on a draft, the options on
  // screen are written to the draft, so "Available with these options" lists
  // exactly what the host sees (saved or not), and each option keeps its row
  // id so later saves edit those rows in place (links survive). A live
  // experience lists its saved options, as before. Never silent: a refusal
  // says why and the editor stays closed.
  const syncOptionsForAddOns = useCallback(async (): Promise<boolean> => {
    if (isLiveEdit) return true;
    if (!pricingValid) {
      setShowStepErrors(true);
      setToast(pricingBlockedReason("adding add-ons"));
      return false;
    }
    const targetId = await ensureDraft();
    if (targetId === null) return false; // ensureDraft already said why.
    try {
      const { data, error } = await supabase.rpc(
        "issue_1719_publish_experience_with_poster",
        { p_event_id: targetId, p_payload: buildPayload(false), p_publish: false },
      );
      if (error !== null) {
        const code = (error.message ?? "").trim();
        setToast(
          RPC_ERROR_COPY[code] ??
            describeUserFacingError(code, {
              screen: "experience_save_draft",
              fallback: "We couldn't save your prices, so add-ons can't open yet. Your edits are still here.",
            }),
        );
        return false;
      }
      const saved = data as { tickets?: unknown } | null;
      if (pricingMode === "whole") {
        setPriceOptions((prev) => adoptSavedTicketIds(prev, saved?.tickets));
      }
      return true;
    } catch (e) {
      setToast(
        describeUserFacingError(e, {
          screen: "experience_save_draft",
          fallback: "We couldn't save your prices, so add-ons can't open yet. Your edits are still here.",
        }),
      );
      return false;
    }
  }, [buildPayload, ensureDraft, isLiveEdit, pricingBlockedReason, pricingMode, pricingValid]);

  const goNext = useCallback((): void => {
    if (step === 6) {
      if (inviteNavigation?.phase === "error") inviteNavigation.retry();
      if (inviteNavigation?.phase !== "ready") return;
    }
    if (!canContinue) {
      setShowStepErrors(true);
      if (step === 3) whenAdapter.setShowErrors(true);
      // issue #3281 — never a silent Continue: the Pricing step also says why
      // in words, in case the field at fault is not on screen.
      if (step === 4) {
        setToast(
          !pricingValid
            ? pricingBlockedReason("continuing")
            : "Fix your refund policy tiers before continuing.",
        );
      }
      return;
    }
    setShowStepErrors(false);
    // Leaving Step 1 (Identity) → ensure the server draft exists so the Cover
    // step (Step 5) has a real events-row id. Fire-and-advance; the Cover step
    // renders a "preparing" state until the id resolves.
    if (step === 1 && experienceId === null) {
      void ensureDraft();
    }
    const advance = (): void =>
      setStep((prev) => Math.min(finalStep, prev + 1) as StepIndex);
    // #4548 — a changed guest pack is saved first; if that fails the host stays
    // on this step with the toast and nothing typed is lost.
    if (hasPendingGuestPack(experienceId)) {
      void flushGuestPack(experienceId).then((result) => {
        if (!result.ok) {
          setToast(result.message);
          return;
        }
        advance();
      });
      return;
    }
    advance();
  }, [
    canContinue,
    ensureDraft,
    experienceId,
    finalStep,
    inviteNavigation,
    pricingBlockedReason,
    pricingValid,
    step,
    whenAdapter,
  ]);

  // #4420 B7 — jump to a reachable step from the stepper. Same guards as
  // Back/Continue: never off Invite people while it is still loading (#1780),
  // never while Publish re-reads the plan, and leaving Identity makes sure
  // the server draft exists exactly as Continue does.
  const goToStep = useCallback((ordinal: number): void => {
    const target = (ordinal + 1) as StepIndex;
    if (target === step || target > finalStep) return;
    if (step === 6 && inviteNavigation?.phase === "saving") return;
    if (checkingInvitePublish) return;
    if (target > step && ordinal > furthestValidIndex) return;
    setShowStepErrors(false);
    if (step === 1 && target > 1 && experienceId === null) {
      void ensureDraft();
    }
    setStep(target);
  }, [checkingInvitePublish, ensureDraft, experienceId, finalStep, furthestValidIndex, inviteNavigation?.phase, step]);

  // #3645 — "Connect bank" carries where the host is, so bank setup brings
  // them straight back to this experience on this step (web and native).
  //
  // The wizard only writes its later steps (stops, dates, pricing) when the
  // host saves or publishes. On the web, hosted bank setup is a full page load,
  // so leaving without saving would bring them back to a half-empty draft. The
  // draft is therefore saved FIRST, and if that save fails the host stays here
  // with the reason instead of losing their work. A live experience is never
  // written by this path: it only navigates.
  const connectBankInFlight = useRef<boolean>(false);
  const handleConnectStripe = useCallback((): void => {
    if (brand === null) return;
    const bankRoute = brandPaymentOnboardingRoute(brand.id);
    if (isLiveEdit) {
      router.push(
        withBankSetupReturn(
          bankRoute,
          experienceId === null
            ? null
            : buildBankSetupReturnPath({ kind: "experience", id: experienceId }),
        ) as never,
      );
      return;
    }
    if (connectBankInFlight.current) return;
    connectBankInFlight.current = true;
    void (async (): Promise<void> => {
      try {
        if (!refundValid) {
          setToast(
            "Fix your refund policy tiers on the Pricing step before connecting a bank.",
          );
          return;
        }
        const targetId = await ensureDraft();
        if (targetId === null) return; // ensureDraft already said why.
        const refundRefusal = await writeRefundPolicyIfChanged(targetId, null);
        if (refundRefusal !== null) {
          setToast(refundTermsSaveFailureCopy(refundRefusal.reason));
          return;
        }
        const { error } = await supabase.rpc(
          "issue_1719_publish_experience_with_poster",
          {
            p_event_id: targetId,
            p_payload: buildPayload(false),
            p_publish: false,
          },
        );
        if (error !== null) {
          setToast(EXPERIENCE_SAVE_BEFORE_BANK_FAILED_COPY);
          return;
        }
        await flushThemeWrite(targetId);
        router.push(
          withBankSetupReturn(
            bankRoute,
            buildBankSetupReturnPath({
              kind: "experience",
              id: targetId,
              step,
            }),
          ) as never,
        );
      } catch {
        setToast(EXPERIENCE_SAVE_BEFORE_BANK_FAILED_COPY);
      } finally {
        connectBankInFlight.current = false;
      }
    })();
  }, [
    brand,
    buildPayload,
    ensureDraft,
    experienceId,
    flushThemeWrite,
    isLiveEdit,
    refundValid,
    router,
    step,
    writeRefundPolicyIfChanged,
  ]);

  // ORCH-1075 — surface the two paid-publish guard reasons as actionable copy
  // and route to Stripe onboarding (Guard A) or the When step (Guard B).
  // Returns true when the raw reason WAS an ORCH-1075 guard (so the caller
  // skips its generic error copy); false otherwise.
  const handlePaidPublishGuard = useCallback(
    (raw: string | null | undefined): boolean => {
      const copy = resolveProviderNeutralPaidPublishGuardCopy(raw);
      if (copy === null) return false;
      setToast(copy.body);
      if (copy.action === "payment_onboarding") {
        handleConnectStripe();
      } else {
        // Guard B — jump to the When step (step 3) and reveal its errors.
        setStep(3);
        setShowStepErrors(true);
        whenAdapter.setShowErrors(true);
      }
      return true;
    },
    [handleConnectStripe, whenAdapter],
  );

  const handleSubmit = useCallback(
    async (publish: boolean): Promise<void> => {
      if (brand === null || user?.id === undefined) return;
      // #3645 — a PAID experience cannot leave draft on a brand with no
      // currency. Stop here, before any RPC, and point at the country prompt on
      // this screen. Draft saves are exempt, and so is a free experience: the
      // server answers for that one (see experiencePublishCurrencyGate).
      if (
        experiencePublishNeedsPayoutCountry({
          publish,
          brandDefaultCurrency: brand.defaultCurrency,
          isPaid: experienceDraftIsPaid({ isFree, resolvedTotalMajor }),
        })
      ) {
        setToast(EXPERIENCE_PAYOUT_COUNTRY_PUBLISH_COPY);
        return;
      }
      if (publish) setServerCurrencyRefusal(false);
      // ORCH-1076 Stream B — proactive Stripe pre-check. A paid experience on a
      // Stripe-unready brand can't publish; surface the blocking toast and
      // return BEFORE the biz_publish_experience RPC. Draft saves
      // (publish=false) are exempt — they never gate. The Publish button is
      // also disabled, so this is the belt-and-suspenders path.
      if (publish && experienceNeedsStripe) {
        setToast("Connect a bank to publish this paid experience.");
        return;
      }
      // #3645 PR11c — paid experiences require current Organiser Terms.
      if (
        publish &&
        blockPaidPublishUntilAccepted(
          experienceDraftIsPaid({ isFree, resolvedTotalMajor }),
          () => resumePublishRef.current(),
        )
      ) {
        return;
      }
      if (
        publish &&
        (intents.length === 0 ||
          !stopsValid ||
          !pricingValid ||
          !whenAdapter.isValid ||
          !refundValid)
      ) {
        setShowStepErrors(true);
        whenAdapter.setShowErrors(true);
        // META-ORCH-1059 BUG 5 — never a silent no-op. Name the specific
        // missing piece so the operator knows WHY publish didn't go through.
        const reason =
          intents.length === 0
            ? "Pick at least one vibe on step 1 before publishing."
            : !stopsValid
              ? "Finish your stops (each needs a name, description, and address) before publishing."
              : !whenAdapter.isValid
                ? "Set the date and time on the When step before publishing."
                : !pricingValid
                  ? pricingBlockedReason("publishing")
                  : "Fix your refund policy tiers on the Pricing step before publishing.";
        setToast(reason);
        return;
      }
      // issue #3284 — a draft save still needs valid terms: the owner would refuse.
      if (!publish && !refundValid) {
        setToast("Fix your refund policy tiers on the Pricing step before saving.");
        return;
      }
      setSubmitting(true);
      try {
        // Ensure the draft row exists (covers the case where the operator
        // jumped straight to publish without leaving Step 1, or a prior
        // ensureDraft failed). Then UPDATE-publish it via biz_publish_experience.
        const targetId = await ensureDraft();
        if (targetId === null) {
          throw new Error("Couldn't save experience. Tap to retry.");
        }
        // issue #3284 — refund terms FIRST, fail closed. The draft row takes them
        // with no reason and no sales gate; a refusal stops the publish (or the
        // draft save) with a visible message, so an experience never goes public
        // without the terms the organiser chose. Unchanged terms make no call.
        const refundRefusal = await writeRefundPolicyIfChanged(targetId, null);
        if (refundRefusal !== null) {
          throw new Error(refundTermsSaveFailureCopy(refundRefusal.reason));
        }
        const { data, error } = await supabase.rpc("issue_1719_publish_experience_with_poster", {
          p_event_id: targetId,
          p_payload: {
            ...buildPayload(publish),
            ...(publish && inviteEnabled && invitePlan?.selectionRevision !== undefined &&
              invitePlan.selectionRevision !== null
              ? {
                  invite_selection_revision: invitePlan.selectionRevision,
                  invite_selection_confirmed: invitePlan.selectedCount > 0,
                }
              : {}),
          },
          p_publish: publish,
        });
        if (error !== null) {
          // META-ORCH-1059 BUG 5 — NEVER fail silently. Prefer mapped copy;
          // otherwise surface the raw reason so the operator sees SOMETHING
          // actionable instead of a no-op publish.
          const code = (error.message ?? "").trim();
          // #3645 — the server says this brand has no currency. Same sentence
          // and the same in-place country prompt as the client guard above,
          // never a trip to bank setup and never the raw code. Checked BEFORE
          // the paid-publish guards, which would route this to bank setup.
          if (publish && isEventCurrencyRequiredRefusal(error)) {
            setServerCurrencyRefusal(true);
            setToast(EXPERIENCE_PAYOUT_COUNTRY_PUBLISH_COPY);
            return;
          }
          // #3645 — the server asks for the Organiser Terms. Offer the
          // acceptance sheet and resume this publish once accepted; never the
          // raw code. Checked before the paid-publish guards and before the
          // fallback below, which would print the code.
          if (publish && isOrganiserTermsRefusalMessage(code)) {
            acceptTermsAfterServerRefusal(
              () => resumePublishRef.current(),
              (reason) => setToast(organiserTermsUnresolvedCopy(reason)),
            );
            return;
          }
          // ORCH-1075 — paid-publish integrity guards (Stripe readiness /
          // past date) get actionable copy + a route, not a raw error.
          if (handlePaidPublishGuard(code)) {
            return;
          }
          // #4490 fix 3 (N101) — the experience takes a venue space that is
          // already hired or blocked then: say so and open Where (step 2).
          if (isEventSpaceTakenRefusal(code)) {
            setToast(EVENT_SPACE_TAKEN_COPY);
            setStep(2);
            return;
          }
          const mapped = RPC_ERROR_COPY[code];
          // #4677 A — never a code on screen: plain words and a reference.
          throw new Error(
            mapped ??
              describeUserFacingError(code, {
                screen: publish ? "experience_publish" : "experience_save_draft",
                fallback: publish
                  ? "We couldn't publish this yet. Nothing was lost — your draft is saved."
                  : "We couldn't save your draft. Your edits are still here.",
              }),
          );
        }
        const result = data as { event?: { id?: string } } | null;
        const savedId = result?.event?.id ?? targetId;
        // #1022 B-1 — write the theme columns AFTER the publish RPC, which
        // touches none of them. Non-blocking, like guest privacy below.
        await flushThemeWrite(savedId);
        // ORCH-1339 — persist the guest-privacy toggles via the leaf-write RPC
        // (NEVER inside biz_publish_experience's payload — COMMS-0029 class).
        // NON-BLOCKING: display prefs never block publish/save (SPEC §4.7).
        try {
          const echo = await setEventGuestPrivacy(savedId, guestPrivacyPatch());
          storedExtraGuestCountRef.current = echo.extraGuestCount;
        } catch (e) {
          setToast(
            isExtraGuestCountError(e)
              ? EXTRA_GUESTS_ERROR
              : "Couldn't save guest privacy — check Settings after publishing.",
          );
        }
        // META-ORCH-1187 — offering-published conversion (SC-6). Only on a real
        // PUBLISH (not a draft save), mirroring biz_publish_experience semantics.
        if (publish) {
          postHogService.capture("offering_published", {
            offering_type: "experience",
            event_id: savedId,
            brand_id: brandId,
            surface: "business_app",
          });
          // #4238 W6-12 — supply funnel event, the experience twin of
          // mingla_event_published, at the same publish-succeeded point.
          // Lazy, never throws (a render test without the native SDK).
          try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { logAppsFlyerEvent } = require("../../services/appsFlyerService") as
              typeof import("../../services/appsFlyerService");
            logAppsFlyerEvent("mingla_experience_published", {
              event_id: savedId,
              brand_id: brandId,
            });
          } catch (e) {
            console.warn("[ExperienceCreatorWizard] mingla_experience_published not logged:", e);
          }
          captureHostSearchOutcome("listing_published", {
            audience: "host",
            page_family: "host_pillar",
            icp: "experience_host",
            action_state: "succeeded",
            content_kind: "experience",
          });
          // issue #3237 — tell the route this was a real publish.
          onPublished?.(savedId);
        }
        onComplete(savedId);
      } catch (e) {
        // #4677 A — one wording owner: plain words, never a code.
        setToast(
          describeUserFacingError(e, {
            screen: publish ? "experience_publish" : "experience_save_draft",
            fallback: "We couldn't save your experience. Your edits are still here.",
          }),
        );
      } finally {
        setSubmitting(false);
      }
    },
    [
      brand,
      brandId,
      pricingBlockedReason,
      blockPaidPublishUntilAccepted,
      acceptTermsAfterServerRefusal,
      buildPayload,
      ensureDraft,
      flushThemeWrite,
      experienceNeedsStripe,
      guestPrivacy,
      handlePaidPublishGuard,
      inviteEnabled,
      invitePlan,
      intents,
      isFree,
      onComplete,
      onPublished,
      pricingValid,
      refundValid,
      resolvedTotalMajor,
      stopsValid,
      user?.id,
      whenAdapter,
      writeRefundPolicyIfChanged,
    ],
  );

  const currentIntelGateKey = useCallback((): string => {
    const controller = intelControllerRef.current;
    return (
      controller?.inputKey ??
      `blocked:${controller?.blockReason ?? "loading"}:${title}:${intents.join(",")}:${stops[0]?.city ?? ""}:${whenAdapter.whenState.date ?? ""}`
    );
  }, [intents, stops, title, whenAdapter.whenState.date]);

  const maybeOpenIntelGate = useCallback((): void => {
    const controller = intelControllerRef.current;
    const reason = controller?.blockReason ?? null;
    const supported =
      reason === null ||
      [
        "missing_title",
        "missing_category",
        "missing_city",
        "missing_date",
        "invalid_date",
        "missing_capacity",
      ].includes(reason);
    if (isLiveEdit || controller === null || !supported) {
      controller?.cancelPending();
      void handleSubmit(true);
      return;
    }
    const key = currentIntelGateKey();
    const claim = intelSessionRef.current?.claimGate(key) ?? "seen";
    if (claim === "active") return;
    if (claim === "seen") {
      controller.cancelPending();
      void handleSubmit(true);
      return;
    }
    setIntelGateOpen(true);
    postHogService.capture("intel_gate_shown", controller.gateAnalyticsProps());
  }, [currentIntelGateKey, handleSubmit, isLiveEdit]);

  const beginPublish = useCallback(async (): Promise<void> => {
    // #4548 — publish saves a changed guest pack first; a failed save keeps the host here.
    const packResult = await flushGuestPack(experienceId);
    if (!packResult.ok) {
      setToast(packResult.message);
      return;
    }
    // #3645 — paid and no currency: stop before terms, invites or any RPC.
    if (
      experiencePublishNeedsPayoutCountry({
        publish: true,
        brandDefaultCurrency: brand?.defaultCurrency,
        isPaid: experienceDraftIsPaid({ isFree, resolvedTotalMajor }),
      })
    ) {
      setToast(EXPERIENCE_PAYOUT_COUNTRY_PUBLISH_COPY);
      return;
    }
    // #3645 PR11c — open Organiser Terms before invite/intel confirm for paid.
    if (
      blockPaidPublishUntilAccepted(
        experienceDraftIsPaid({ isFree, resolvedTotalMajor }),
        () => resumePublishRef.current(),
      )
    ) {
      return;
    }
    if (!inviteEnabled) {
      if (!inviteRollbackReady) {
        setToast("Checking saved invite plans before publishing.");
        return;
      }
      maybeOpenIntelGate();
      return;
    }
    setCheckingInvitePublish(true);
    try {
      const latest = await persistedInvite.refreshAuthoritative();
      setInvitePlan(latest.plan);
      setInviteQuote(latest.quote);
      if (latest.quote === null) {
        if (latest.plan.selectedCount === 0) {
          maybeOpenIntelGate();
        } else {
          setToast("Refresh the invite estimate before publishing.");
        }
        return;
      }
      if (latest.quote.selectionRevision !== latest.plan.selectionRevision ||
          latest.quote.selectionHash !== latest.plan.selectionHash) {
        setToast("Checking the latest invite delivery estimate…");
        return;
      }
      if (latest.plan.selectedCount > 0) {
        setInviteConfirmVisible(true);
        return;
      }
      maybeOpenIntelGate();
    } catch {
      setToast("Refresh the invite estimate before publishing.");
    } finally {
      setCheckingInvitePublish(false);
    }
  }, [brand?.defaultCurrency, maybeOpenIntelGate, persistedInvite, inviteEnabled, inviteRollbackReady,
    inviteFlag.data, blockPaidPublishUntilAccepted, isFree, resolvedTotalMajor, experienceId]);

  useEffect(() => {
    resumePublishRef.current = (): void => {
      void beginPublish();
    };
  }, [beginPublish]);

  const closeIntelGate = useCallback((): void => {
    intelSessionRef.current?.dismissGate(currentIntelGateKey());
    setIntelGateOpen(false);
  }, [currentIntelGateKey]);

  const publishFromIntelGate = useCallback((): void => {
    const controller = intelControllerRef.current;
    if (controller !== null) {
      const gateState = controller.gateState();
      if (shouldTrackGatePublishedAnyway(gateState)) {
        postHogService.capture(
          "intel_gate_published_anyway",
          controller.gateAnalyticsProps(),
        );
      }
      controller.cancelPending();
    }
    closeIntelGate();
    void handleSubmit(true);
  }, [closeIntelGate, handleSubmit]);

  // META-ORCH-1059 Sub-E — live-experience save. Builds the LiveExperiencePatch
  // from the SAME wizard state buildPayload uses, runs the client guard (UX
  // fast-path), then routes through biz_update_live_experience. The server
  // re-validates the refund-gate; the inline error mirrors the server reason.
  const handleLiveSave = useCallback(async (): Promise<void> => {
    if (liveExperience === undefined) return;
    if (brand === null || user?.id === undefined) return;
    // #4548 — Save changes saves a changed guest pack first (its own call).
    const packResult = await flushGuestPack(experienceId);
    if (!packResult.ok) {
      setToast(packResult.message);
      return;
    }
    setLiveEditError(null);

    // Step-level completeness still required for a live experience (published
    // rows must stay valid). Reuse the same publish-readiness checks.
    if (
      intents.length === 0 ||
      !stopsValid ||
      !pricingValid ||
      !whenAdapter.isValid ||
      !refundValid
    ) {
      setShowStepErrors(true);
      whenAdapter.setShowErrors(true);
      const reason =
        intents.length === 0
          ? "Pick at least one vibe on step 1 before saving."
          : !stopsValid
            ? "Finish your stops (each needs a name, description, and address) before saving."
            : !whenAdapter.isValid
              ? "Set the date and time on the When step before saving."
              : !pricingValid
                ? pricingBlockedReason("saving")
                : "Fix your refund policy tiers on the Pricing step before saving.";
      setToast(reason);
      return;
    }

    // Build the guard patch from current wizard state (mirrors buildPayload).
    const resolvedCents = Math.round(resolvedTotalMajor * 100);
    const patch: LiveExperiencePatch = {
      capacity: unlimited ? null : parseInt(capacity, 10) || null,
      capacity_scope: capacityScope,
      is_free: isFree,
      pricing_mode: pricingMode,
      whole_price_cents: resolvedCents,
      stops: stops.map((s) => ({
        placeName: s.placeName.trim(),
        // #3645 bundle 2A — a free experience sends every stop price as 0.
        priceCents:
          pricingMode === "per_stop" && !isFree
            ? Math.round((parseFloat(s.priceMajor) || 0) * 100)
            : 0,
      })),
    };

    // Client guard — UX fast-path.
    const guard = validateLiveExperienceFieldUpdate(
      liveExperience,
      patch,
      liveSoldCount ?? 0,
      liveEditReason,
    );
    if (!guard.ok) {
      const copy = liveExperienceRejectCopy(
        guard.reason,
        guard.affectedOrderCount,
      );
      setLiveEditError(copy);
      setToast(copy);
      return;
    }

    // #4677 A — this edit makes the experience paid for the first time: the
    // Organiser Terms sheet opens here and the save resumes once accepted.
    if (
      blockPaidPublishUntilAccepted(
        liveEditAddsFirstPaid(
          livePaidAtLoadRef.current === true,
          experienceDraftIsPaid({ isFree, resolvedTotalMajor }),
        ),
        () => resumeLiveSaveRef.current(),
      )
    ) {
      return;
    }

    setSubmitting(true);
    try {
      // issue #3284 — changed refund terms go FIRST, through the gated owner with
      // the organiser's reason. Once someone has paid it refuses terms worse for
      // them; on that — or any other refusal — nothing else is sent, and the
      // edited terms stay in the wizard so they can be adjusted and saved again.
      // [TRANSITIONAL] issue #3284 — NON-ATOMIC TAIL: if biz_update_live_experience
      // then fails, its existing error shows and the (never-worse) terms stay
      // saved. Exit condition: biz_update_live_experience takes refund_policy in
      // the same transaction.
      const refundRefusal = await writeRefundPolicyIfChanged(
        liveExperience.id,
        guard.trimmedReason,
      );
      if (refundRefusal !== null) {
        const copy =
          refundRefusal.reason === "refund_policy_downgrade_with_sales"
            ? liveExperienceRejectCopy(
                "refund_policy_downgrade_with_sales",
                refundRefusal.affectedOrderCount ?? liveSoldCount ?? 0,
              )
            : refundTermsSaveFailureCopy(refundRefusal.reason);
        setLiveEditError(copy);
        setToast(copy);
        return;
      }
      // #4334 — the _repick twin asserts the stop pins this payload sends, so
      // a stop re-picked onto the same place's refined coordinates keeps its
      // place id. [TRANSITIONAL] until 20280526004334 is applied the twin is
      // missing (PGRST202) and the plain owner runs. Exit: the migration is live.
      const liveArgs = {
        p_event_id: liveExperience.id,
        p_payload: buildPayload(true),
        p_reason: guard.trimmedReason,
      };
      const repick = await supabase.rpc("biz_repick_update_live_experience", liveArgs);
      const { data, error } =
        repick.error?.code === "PGRST202"
          ? await supabase.rpc("biz_update_live_experience", liveArgs)
          : repick;
      if (error !== null) {
        const code = (error.message ?? "").trim();
        // #4677 A — the server asks for the Organiser Terms: the sheet opens in
        // place and this save resumes once accepted; never the code.
        if (isOrganiserTermsRefusalMessage(code)) {
          acceptTermsAfterServerRefusal(
            () => resumeLiveSaveRef.current(),
            (reason) => setToast(organiserTermsUnresolvedEditCopy(reason)),
          );
          return;
        }
        // ORCH-1075 — paid-edit integrity guards (defense-in-depth: this RPC
        // returns them via data.reason, but a future RAISE path is covered too).
        if (handlePaidPublishGuard(code)) {
          return;
        }
        throw new Error(
          RPC_ERROR_COPY[code] ??
            describeUserFacingError(code, {
              screen: "experience_live_edit",
              fallback: "We couldn't save your changes. Your edits are still here.",
            }),
        );
      }
      const result = data as {
        ok?: boolean;
        reason?: string;
        affected_order_count?: number;
        event?: { id?: string };
        // issue #3827 — what the server decided about emailing buyers.
        buyer_notice?: unknown;
      } | null;
      // #4677 A — the terms refusal can also come back as a structured reason.
      if (
        result !== null &&
        result.ok === false &&
        isOrganiserTermsRefusalMessage(result.reason)
      ) {
        acceptTermsAfterServerRefusal(
          () => resumeLiveSaveRef.current(),
          (reason) => setToast(organiserTermsUnresolvedEditCopy(reason)),
        );
        return;
      }
      // ORCH-1075 — Stripe-readiness / past-date guard (structured return).
      if (
        result !== null &&
        result.ok === false &&
        handlePaidPublishGuard(result.reason)
      ) {
        return;
      }
      // Server-side refund-gate rejection (canonical).
      if (
        result !== null &&
        result.ok === false &&
        typeof result.reason === "string"
      ) {
        const copy = liveExperienceRejectCopy(
          result.reason as UpdateLiveExperienceRejectReason,
          result.affected_order_count,
        );
        setLiveEditError(copy);
        setToast(copy);
        return;
      }
      const savedId = result?.event?.id ?? liveExperience.id;
      // ORCH-1339 — persist the guest-privacy toggles via the leaf-write RPC
      // AFTER the gated live save succeeds. NON-BLOCKING (display prefs).
      try {
        const echo = await setEventGuestPrivacy(savedId, guestPrivacyPatch());
        storedExtraGuestCountRef.current = echo.extraGuestCount;
      } catch (e) {
        setToast(
          isExtraGuestCountError(e)
            ? EXTRA_GUESTS_ERROR
            : "Couldn't save guest privacy — check Settings after publishing.",
        );
      }
      // issue #3827 — an email was scheduled: say so, with the count, and
      // leave it on screen long enough to read before the editor closes.
      const buyerNoticeToast = savedToastFor?.(result?.buyer_notice) ?? null;
      if (buyerNoticeToast !== null) {
        setToast(buyerNoticeToast);
        await new Promise<void>((resolve) => setTimeout(resolve, 1600));
      }
      onComplete(savedId);
    } catch (e) {
      // #4677 A — one wording owner: plain words, never a code.
      setToast(
        describeUserFacingError(e, {
          screen: "experience_live_edit",
          fallback: "We couldn't save your changes. Your edits are still here.",
        }),
      );
    } finally {
      setSubmitting(false);
    }
  }, [
    acceptTermsAfterServerRefusal,
    blockPaidPublishUntilAccepted,
    brand,
    pricingBlockedReason,
    buildPayload,
    capacity,
    experienceId,
    guestPrivacy,
    handlePaidPublishGuard,
    intents,
    isFree,
    liveEditReason,
    liveExperience,
    liveSoldCount,
    onComplete,
    savedToastFor,
    pricingMode,
    pricingValid,
    refundValid,
    resolvedTotalMajor,
    stops,
    stopsValid,
    unlimited,
    user?.id,
    whenAdapter,
    writeRefundPolicyIfChanged,
  ]);

  useEffect(() => {
    resumeLiveSaveRef.current = (): void => {
      void handleLiveSave();
    };
  }, [handleLiveSave]);

  return (
    <LazyTurnoutIntelProvider
      source={turnoutSource}
      brandId={brandId}
      wizard="experience"
      surface="experience_cover"
      previewActive={step === finalStep}
      keyboardVisible={keyboardVisible}
      autoRunEnabled={false}
      controllerRef={intelControllerRef}
      sessionRef={intelSessionRef}
      navigateTo={(targetStep) => {
        setStep((targetStep + 1) as StepIndex);
        requestAnimationFrame(() =>
          scrollRef.current?.scrollTo({ y: 0, animated: true }),
        );
      }}
    >
    <View
      style={styles.host}
      onStartShouldSetResponderCapture={() => {
        formTouchedRef.current = true;
        return false;
      }}
    >
      {isWideDesktop ? (
      <View style={styles.header}>
        <Pressable
          onPress={goBack}
          // #1780 — no stepping back to Invite while Publish re-reads the plan.
          disabled={(step === 6 && inviteNavigation?.phase === "saving") || checkingInvitePublish}
          accessibilityRole="button"
            accessibilityLabel={
              step === 1 ? "Cancel experience creation" : "Back"
            }
          style={styles.backTouch}
        >
            <Icon
              name={step === 1 ? "close" : "chevL"}
              size={18}
              color={color.text2}
            />
        </Pressable>
        {/* #4420 — desktop: the step list lives in the 280 rail beside the
            form (T4 wizard template), as on the trip and RSVP wizards. */}
        <View style={styles.headerTitleCol}>
          <Text style={styles.chromeTitle} numberOfLines={1}>
            {title.trim().length > 0
              ? title
              : existingExperienceId !== undefined
                ? "Untitled experience"
                : "New experience"}
          </Text>
          {brand?.displayName ? (
            <Text style={styles.chromeSub} numberOfLines={1}>
              {brand.displayName}
            </Text>
          ) : null}
        </View>
      </View>
      ) : (
        // #4420 — the phone chrome every wizard shares (mockup
        // experience-create__identity): close, the experience's name over the
        // brand, then the stepper's progress, chips and n / N Steps button.
        // The inline numbered stepper ran off the right edge on a phone.
        <View style={styles.mobileChrome}>
          <View style={styles.chromeRow}>
            <Pressable
          onPress={goBack}
          // #1780 — no stepping back to Invite while Publish re-reads the plan.
          disabled={(step === 6 && inviteNavigation?.phase === "saving") || checkingInvitePublish}
          accessibilityRole="button"
            accessibilityLabel={
              step === 1 ? "Cancel experience creation" : "Back"
            }
          style={styles.backTouch}
        >
            <Icon
              name={step === 1 ? "close" : "chevL"}
              size={18}
              color={color.text2}
            />
        </Pressable>
            <View style={styles.chromeTitleCol}>
              <Text style={styles.chromeTitle} numberOfLines={1}>
                {title.trim().length > 0
                  ? title
                  : existingExperienceId !== undefined
                    ? "Untitled experience"
                    : "New experience"}
              </Text>
              {brand?.displayName ? (
                <Text style={styles.chromeSub} numberOfLines={1}>
                  {brand.displayName}
                </Text>
              ) : null}
            </View>
          </View>
          <Stepper
            layout="chips"
            steps={steps}
            currentIndex={step - 1}
            furthestValidIndex={furthestValidIndex}
            onStepPress={goToStep}
            sheetTitle="Steps"
            testID="experience-wizard-stepper"
          />
        </View>
      )}
      <View style={isWideDesktop ? styles.desktopShell : styles.mobileShell}>
        {isWideDesktop ? (
          <GlassCard
            variant="base"
            padding={space[4]}
            radius="lg"
            style={styles.desktopStepRail}
          >
            <Text style={styles.desktopStepEyebrow}>
              {isLiveEdit ? "Edit experience" : "Create experience"}
            </Text>
            {/* #4420 B7 — the 280 clickable step list (done / current / error / todo). */}
            <Stepper
              layout="list"
              steps={steps}
              currentIndex={step - 1}
              furthestValidIndex={furthestValidIndex}
              onStepPress={goToStep}
              testID="experience-wizard-steps"
            />
          </GlassCard>
        ) : null}
        <View style={isWideDesktop ? styles.desktopFormPane : styles.mobileShell}>
      {/* #1841 re-cover, NOT a new grant: the identical approved reason, moved
          from the file head to the occurrence it was always meant to cover.
          The old marker sat in the first three lines for a REASON — the gate's
          multi-line-import line-finder returned -1 and reported line 0, so the
          allowlist window landed on lines 0-2. #1841 fixed that line-finder and
          made allowlisting per-occurrence, so the marker now lives where the
          approval actually applies. */}
      {/* orch-strict-grep-allow orch-0892 — META-ORCH-1059 Sub-A: the wizard uses a single ScrollView + keyboardShouldPersistTaps, with the ORCH-1165 +42pt Done-bar clearance applied on keyboard-open; SmartScrollView migration deferred to a dedicated keyboard-hygiene follow-up. */}
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={[
          styles.scrollContent,
          // ORCH-1165: +42pt clearance for the Done bar while the keyboard is up.
          keyboardVisible ? { paddingBottom: space[6] + 42 } : null,
        ]}
        keyboardShouldPersistTaps="handled"
      >
        {step === 1 && identityTopSlot !== null ? identityTopSlot : null}
        {isLiveEdit ? (
          <EditAfterPublishExperienceBanner
            reason={liveEditReason}
            onReasonChange={(next) => {
              setLiveEditReason(next);
              if (liveEditError !== null) setLiveEditError(null);
            }}
            errorMessage={liveEditError}
            buyerNoticeLine={liveBuyerNoticeLine ?? null}
          />
        ) : null}
        {step === 1 ? (
          <View style={styles.stepBody}>
            <Text style={styles.title}>Create experience</Text>
            <Text style={styles.label}>Experience title</Text>
              <ExperienceTitleInput value={title} onChangeText={setTitle} />
            <Text style={styles.label}>What&apos;s it about?</Text>
            <TextInput
              value={description}
              onChangeText={(value) => setDescription(value.slice(0, 500))}
              placeholder="10–500 characters."
              placeholderTextColor={color.text4}
              accessibilityLabel="Experience description"
              multiline
              style={styles.textArea}
            />

            {/* META-ORCH-1059 CHANGE 2 — curated vibes picker (MULTI; ≥1 required) */}
            <Text style={styles.label}>Which vibes fit this experience?</Text>
            <Text style={styles.helperBody}>
                Pick every vibe that fits — buyers find your experience under
                each one on the Mingla deck. Choose at least one.
            </Text>
            <View style={styles.intentGrid}>
              {EXPERIENCE_INTENTS.map((opt) => {
                const selected = intents.includes(opt.id);
                return (
                  <Pressable
                    key={opt.id}
                    onPress={() => toggleIntent(opt.id)}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: selected }}
                    accessibilityLabel={`${opt.label} — ${opt.description}`}
                      style={[
                        styles.intentChip,
                        selected && styles.intentChipActive,
                      ]}
                  >
                    <Icon
                      name={selected ? "check" : opt.icon}
                      size={18}
                      color={selected ? color.accent : color.text2}
                    />
                    <View style={styles.intentTextCol}>
                      <Text
                        style={[
                          styles.intentLabel,
                          selected && styles.intentLabelActive,
                        ]}
                      >
                        {opt.label}
                      </Text>
                      <Text style={styles.intentDesc} numberOfLines={1}>
                        {opt.description}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
            {showStepErrors && intents.length === 0 ? (
                <Text style={styles.inlineError}>
                  Pick at least one vibe for this experience.
                </Text>
            ) : null}
          </View>
        ) : null}

        {step === 2 ? (
          // #4490 — "Where: venue and space": link the experience to one of
          // the brand's venues and a space there (lazy; saves on pick).
          // fix 2 (N84): first on the step, and a venue pick fills stop 1's
          // place and address.
          <React.Suspense fallback={null}>
            <View style={styles.venueLink}>
              <LazyEventVenueSpacePicker
                brandId={brandId}
                eventId={experienceId}
                noun="experience"
                hasOtherAddress={(stops[0]?.address ?? "").trim().length > 0}
                addressMissing={(stops[0]?.address ?? "").trim().length === 0}
                onPlace={onVenuePlace}
              />
            </View>
          </React.Suspense>
        ) : null}
        {step === 2 ? (
          <ExperienceStopsStep
            brandId={brandId}
            currencySymbol={currencySymbol}
            stops={stops}
            setStops={setStops}
            locationMode={locationMode}
            setLocationMode={setLocationMode}
            pricingMode={pricingMode}
            showErrors={showStepErrors}
            onToast={setToast}
            brandLocation={brand}
            timeZone={whenAdapter.whenState.timezone}
            useStartOffsets={isOpenDailyExperience({
              isRecurring: whenAdapter.whenState.whenMode === "recurring",
              recurrenceRule: whenAdapter.whenState.recurrenceRule,
            })}
          />
        ) : null}

        {/* #4548 — the guest pack, once the stops and their places are set. The
            server row exists from the moment the host leaves Identity. */}
        {step === 2 ? (
          <React.Suspense fallback={null}>
            <GuestPackEditorLazy
              eventId={experienceId}
              liveEdit={isLiveEdit}
              onShowToast={setToast}
            />
          </React.Suspense>
        ) : null}

        {step === 3 ? (
          <View style={styles.stepBody}>
            <Text style={styles.title}>When does it happen?</Text>
            <CreatorStep2When
              draft={whenAdapter.draftEvent}
              updateDraft={whenAdapter.updateDraft}
              errors={whenAdapter.errors}
              showErrors={whenAdapter.showErrors}
              onShowToast={setToast}
                scrollToBottom={() =>
                  scrollRef.current?.scrollToEnd({ animated: true })
                }
              // META-ORCH-1059 — experiences can recur with no end.
              allowNeverEnds
              // issue #3281 Round 1 — experience-flavoured When copy.
              offeringNoun="experience"
              // issue #3281 Round 3 — spacing + minimum notice (experience only).
              experienceBooking={{
                spacingMinutes: bookingSpacingMinutes,
                minNoticeMinutes: minNoticeMinutes,
                onChangeSpacing: (m) =>
                  setBookingSpacingMinutes(
                    m === 15 || m === 30 || m === 60 || m === 120 ? m : 30,
                  ),
                onChangeMinNotice: setMinNoticeMinutes,
              }}
            />
            {/* #5023 — Stops comes before When, so the place is already known here. */}
            <React.Suspense fallback={null}>
              <LazyCityReportWizardCard
                brandId={brandId}
                place={{
                  city: stops[0]?.city ?? null,
                  countryCode: stops[0]?.countryCode ?? null,
                  lat: stops[0]?.lat ?? null,
                  lng: stops[0]?.lng ?? null,
                  timezone: whenAdapter.whenState.timezone,
                }}
                schedule={whenAdapter.whenState}
                startTime={whenAdapter.whenState.doorsOpen}
              />
            </React.Suspense>
          </View>
        ) : null}

        {step === 4 && brand !== null ? (
          <ExperiencePricingStep
            currencySymbol={currencySymbol}
            currency={displayCurrency}
            pricingMode={pricingMode}
            setPricingMode={setPricingMode}
            stops={stops}
            setStops={setStops}
            wholePriceMajor={wholePriceMajor}
            setWholePriceMajor={setWholePriceMajor}
            priceOptions={priceOptions}
            setPriceOptions={setPriceOptions}
            isFree={isFree}
            setIsFree={setIsFree}
            capacity={capacity}
            setCapacity={setCapacity}
            unlimited={unlimited}
            setUnlimited={setUnlimited}
            capacityScope={capacityScope}
            setCapacityScope={setCapacityScope}
            pricingSwitches={pricingSwitches}
            setPricingSwitches={setPricingSwitches}
            // ORCH-1339 (D5) — guest-privacy accordion (single home, create+edit).
            privateGuestList={guestPrivacy.privateGuestList}
            setPrivateGuestList={(v: boolean) =>
              // Q1 (#3827): private ON also hides the remaining count (locked).
              setGuestPrivacy((prev) =>
                v
                  ? { ...prev, privateGuestList: true, hideRemainingCount: true }
                  : { ...prev, privateGuestList: false },
              )
            }
            extraGuestCount={guestPrivacy.extraGuestCount}
            setExtraGuestCount={(n: number) =>
              setGuestPrivacy((prev) => ({ ...prev, extraGuestCount: n }))
            }
            hideRemainingCount={guestPrivacy.hideRemainingCount}
            setHideRemainingCount={(v: boolean) =>
              setGuestPrivacy((prev) => ({ ...prev, hideRemainingCount: v }))
            }
            // issue #3284 — refund terms (same card in all three modes); the
            // sales warning only in live-edit.
            refundPolicy={refundPolicy}
            setRefundPolicy={setRefundPolicy}
            liveSoldCount={isLiveEdit ? (liveSoldCount ?? 0) : 0}
            addOnsEventId={experienceId}
            addOnsBeforeOpen={syncOptionsForAddOns}
            brandDefaults={{
              passTax: brand.defaultPassTax ?? false,
              passMinglaFee: brand.defaultPassMinglaFee ?? false,
              passServiceFee: brand.defaultPassServiceFee ?? false,
            }}
            takeRateBps={brand.takeRateBpsOverride ?? DEFAULT_TAKE_RATE_BPS}
              paymentProvider={brand.paymentProvider}
              paymentCountry={brand.paymentCountry}
              vatRegistered={
                taxRegistration.data?.hasActiveRegistration === true
              }
              onEditDefaults={() =>
                router.push(`/brand/${brand.id}/pricing-defaults` as never)
              }
              onSetupVat={() =>
                router.push("/connect-tax-registrations" as never)
              }
            showErrors={showStepErrors}
          />
        ) : null}

        {/* ORCH-1076 Stream B — proactive Stripe banner on the Pricing step, at
            the bottom of the step body so the brand sees it the moment they set
            a non-zero price. */}
        {/* #3645 — a price on a brand with no currency asks for the payout
            country here, in place. */}
        {step === 4 ? (
          <View style={styles.stripeBannerWrap}>
            <PayoutCountryInlinePrompt
              brand={brand}
              priced={experienceDraftIsPaid({ isFree, resolvedTotalMajor })}
              testID="experience-pricing-payout-country-prompt"
            />
          </View>
        ) : null}

        {step === 4 && experienceNeedsStripe ? (
          <View style={styles.stripeBannerWrap}>
            <StripeBlockedCard
              title="Bank required for paid experiences"
              body="Connect a bank to publish this paid experience. Free experiences can be published any time."
              ctaLabel="Connect bank"
              onConnectStripe={handleConnectStripe}
              testID="experience-pricing-stripe-blocked"
            />
          </View>
        ) : null}

        {step === 5 ? (
          <ExperienceCoverStep
            brandId={brandId}
            experienceId={experienceId}
            preparingDraft={creatingDraft}
            isLiveEdit={isLiveEdit}
            hasInviteStep={inviteEnabled}
            cover={cover}
            // issue #3373 — the Theme sheet previews this experience. `title` is
            // a string and `whenState` is React state, so neither changes
            // identity between renders and the memoised step stays memoised.
            title={title}
            when={whenAdapter.whenState}
            onCoverChange={setCover}
            onShowToast={setToast}
            themeOverrides={themeOverrides}
            onThemeChange={handleThemeChange}
          />
        ) : null}
        {step === 5 && coverBottomSlot !== null ? coverBottomSlot : null}

        {inviteEnabled && step === 6 ? (
          <InvitePeopleStep eventId={experienceId} brandId={brandId} eventType="experience"
            enabled={inviteEnabled}
            onProtectedFlowExit={onCancel}
            onReauthenticate={async () => {
              await signOut();
              router.replace("/auth");
            }}
            onPlanChange={handleInvitePlanChange} />
        ) : null}

        {inviteEnabled && step === 7 ? (
          <View style={styles.stepBody}>
            <Text style={styles.title}>Review experience</Text>
            <Text style={styles.body}>Check the details and planned invitations before publishing.</Text>
            <View style={styles.reviewCard}>
              <Text style={styles.label}>Experience</Text><Text style={styles.reviewValue}>{title}</Text>
              <Text style={styles.label}>Stops</Text><Text style={styles.reviewValue}>{stops.length}</Text>
              <Text style={styles.label}>Price</Text><Text style={styles.reviewValue}>{isFree ? "Free" : (() => {
                const code = (displayCurrency ?? "").trim().toUpperCase();
                if (code.length === 3) {
                  try {
                    return withCurrencyGlyph(
                      new Intl.NumberFormat(undefined, {
                        style: "currency",
                        currency: code,
                        ...priceDecimals(resolvedTotalMajor),
                      }).format(resolvedTotalMajor),
                      code,
                    );
                  } catch {
                    /* fall through */
                  }
                }
                return `${currencySymbol}${resolvedTotalMajor.toFixed(priceFallbackDecimals(resolvedTotalMajor))}`;
              })()}</Text>
            </View>
            <InvitePlanReviewSummary plan={invitePlan} quote={inviteQuote}
            estimateFailed={inviteEstimateFailed}
            listFailed={inviteListFailed}
            onRetry={() => void persistedInvite.refreshAuthoritative().then((latest) => { setInvitePlan(latest.plan); setInviteQuote(latest.quote); }).catch(() => undefined)} />
          </View>
        ) : null}

        {/* #3645 — the Review step (Invite people on) is where Publish lives,
            so the bank card belongs here too. Before this the button was
            simply disabled with nothing on screen saying why. */}
        {inviteEnabled && step === 7 && experienceNeedsStripe ? (
          <View style={styles.stripeBannerWrap}>
            <StripeBlockedCard
              title="Bank required for paid experiences"
              body="Connect a bank to publish this paid experience. You'll come straight back here."
              ctaLabel="Connect bank"
              onConnectStripe={handleConnectStripe}
              testID="experience-review-stripe-blocked"
            />
          </View>
        ) : null}

        {/* #3645 — a PAID Publish waits for a payout country on a brand with no
            currency, so the prompt is on the publish screen from the start. A
            free experience shows it only once the server has refused for want
            of a currency. Either way the organiser chooses and publishes
            without leaving their draft. */}
        {step === finalStep && !isLiveEdit ? (
          <View style={styles.stripeBannerWrap}>
            <PayoutCountryInlinePrompt
              brand={brand}
              priced={
                serverCurrencyRefusal ||
                experienceDraftIsPaid({ isFree, resolvedTotalMajor })
              }
              force={serverCurrencyRefusal}
              reason={EXPERIENCE_PAYOUT_COUNTRY_PUBLISH_COPY}
              onCountryChosen={() => setServerCurrencyRefusal(false)}
              testID="experience-publish-payout-country-prompt"
            />
          </View>
        ) : null}

        {/* ORCH-1076 Stream B — proactive Stripe banner on the FINAL (Cover)
            step, at the bottom of the scroll body so it sits directly above the
            footer Publish CTA. */}
        {step === 5 && experienceNeedsStripe ? (
          <View style={styles.stripeBannerWrap}>
            <StripeBlockedCard
              title="Bank required for paid experiences"
              body="Connect a bank to publish this paid experience. Free experiences can be published any time."
              ctaLabel="Connect bank"
              onConnectStripe={handleConnectStripe}
              testID="experience-cover-stripe-blocked"
            />
          </View>
        ) : null}
      </ScrollView>
        <View
          style={[styles.footer, { paddingBottom: insets.bottom + space[6] }]}
        >
        {step < finalStep ? (
            <Button
              label={step === 6 ? inviteNavigation?.primaryLabel ?? "Checking…" : "Continue"}
              onPress={goNext}
              variant="primary"
              size="lg"
              loading={step === 6 && inviteNavigation?.phase === "saving"}
              disabled={step === 6 && inviteNavigation?.blocked === true}
            />
        ) : isLiveEdit ? (
          // META-ORCH-1059 Sub-E — live experiences are already published, so
          // there's one "Save changes" action routed through the refund-gate RPC
          // (no Save-as-draft / Publish split — a live experience can't go back
          // to draft).
          <Button
            label="Save changes"
            onPress={() => void handleLiveSave()}
            variant="primary"
            size="lg"
            loading={submitting}
            testID="experience-live-edit-save"
          />
        ) : (
          <View style={styles.footerRow}>
            <Button
              label="Save as draft"
              onPress={() => void handleSubmit(false)}
              variant="secondary"
              size="lg"
              loading={submitting}
              style={styles.footerButton}
            />
            <Button
              label="Publish"
                onPress={() => void beginPublish()}
              variant="primary"
              size="lg"
              loading={submitting || checkingInvitePublish}
              // ORCH-1076 Stream B — disable Publish for a paid experience on a
              // Stripe-unready brand (proactive gate; "Save as draft" stays
              // enabled because drafts are server-exempt).
              disabled={experienceNeedsStripe || !invitePublishReady || checkingInvitePublish}
              style={styles.footerButton}
              testID="experience-footer-publish"
            />
          </View>
        )}
      </View>
        </View>
      </View>
        <Toast
          visible={toast !== null}
          kind="error"
          message={toast ?? ""}
          onDismiss={() => setToast(null)}
        />
        {step >= 4 || intelGateOpen ? (
          <React.Suspense fallback={null}>
            <LazyPrePublishGateSheet
              visible={intelGateOpen}
              onClose={closeIntelGate}
              onPublish={publishFromIntelGate}
            />
          </React.Suspense>
        ) : null}
        <InvitePlanSummaryBridge
          eventId={experienceId}
          enabled={!isLiveEdit}
          quoteWhenEmpty={false}
          onChange={setPersistedInvite}
        />
        <InvitePeoplePublishConfirmation visible={inviteConfirmVisible} eventType="experience"
          plan={invitePlan} quote={inviteQuote} publishing={submitting}
          onClose={() => setInviteConfirmVisible(false)} onConfirm={() => {
            setInviteConfirmVisible(false);
            maybeOpenIntelGate();
          }} />
      {organiserTermsGateElement}
      {discardOpen ? (
        <React.Suspense fallback={null}>
          <LazyConfirmDialog
            visible
            onClose={() => setDiscardOpen(false)}
            onConfirm={() => {
              setDiscardOpen(false);
              onCancel?.();
            }}
            title={UNSAVED_CHANGES_DIALOG.title}
            description={UNSAVED_CHANGES_DIALOG.description}
            confirmLabel={UNSAVED_CHANGES_DIALOG.confirmLabel}
            cancelLabel={UNSAVED_CHANGES_DIALOG.cancelLabel}
            variant="simple"
            destructive
            testID="experience-wizard-discard-dialog"
          />
        </React.Suspense>
      ) : null}
    </View>
    </LazyTurnoutIntelProvider>
  );
};

/** #4490 — the venue/space link (lazy: venue hooks and pickers stay out of the wizard chunk). */
const LazyEventVenueSpacePicker = React.lazy(async () => {
  const mod = await import("../venue/features/EventVenueSpacePicker");
  return { default: mod.EventVenueSpacePicker };
});

const styles = StyleSheet.create({
  venueLink: {
    marginTop: space[4],
  },
  host: { flex: 1, backgroundColor: color.canvas },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    paddingHorizontal: space[6],
    paddingTop: space[6],
    paddingBottom: space[2],
  },
  mobileChrome: {
    paddingHorizontal: space[4],
    paddingTop: space[2],
    paddingBottom: space[3],
    gap: space[3],
  },
  chromeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
  },
  chromeTitleCol: {
    flex: 1,
    minWidth: 0,
  },
  chromeTitle: {
    ...type.h2,
    color: color.text1,
  },
  chromeSub: {
    ...type.caption,
    color: color.text3,
  },
  backTouch: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.full,
    overflow: "hidden",
    backgroundColor: color.fill.inset,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
  },
  // #4420 — the 16pt phone gutter, and one gap between the route card, the
  // live-edit banner and the step body.
  scrollContent: {
    paddingHorizontal: space[4],
    paddingTop: space[2],
    paddingBottom: space[6],
    gap: space[4],
  },
  // ORCH-1076 Stream B — proactive Stripe banner spacing (inherits the
  // scrollContent horizontal padding; only needs top separation).
  stripeBannerWrap: { marginTop: space[4] },
  stepBody: { gap: space[4] },
  title: {
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: type.h1.fontWeight,
    color: color.text1,
  },
  body: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    color: color.text2,
  },
  label: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    fontWeight: "600",
    color: color.text2,
  },
  textArea: {
    minHeight: 120,
    padding: space[4],
    borderRadius: radius.md,
    overflow: "hidden",
    backgroundColor: color.fill.inset,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    color: color.text1,
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    textAlignVertical: "top",
  },
  footer: { padding: space[6] },
  // #4420 — T4 wizard template on desktop: the 280 step rail, then a 720 form
  // pane holding the step scroll and its footer.
  mobileShell: { flex: 1 },
  desktopShell: {
    flex: 1,
    flexDirection: "row",
    gap: space[4],
    paddingHorizontal: DESKTOP_BEZEL_MARGIN,
    paddingBottom: DESKTOP_BEZEL_MARGIN,
  },
  desktopStepRail: {
    width: DESKTOP_WIZARD_RAIL_WIDTH,
    flexShrink: 0,
    alignSelf: "flex-start",
  },
  desktopStepEyebrow: {
    ...type.label,
    textTransform: "uppercase",
    color: color.accent,
    marginBottom: space[3],
  },
  desktopFormPane: {
    flex: 1,
    maxWidth: DESKTOP_WIZARD_FORM_MAX_WIDTH,
    minWidth: 0,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.fill.tableHead,
    overflow: "hidden",
  },
  headerTitleCol: { flex: 1, minWidth: 0 },
  footerRow: { flexDirection: "row", gap: space[2] },
  footerButton: { flex: 1 },
  helperBody: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text3,
  },
  intentGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space[2],
  },
  intentChip: {
    flexBasis: "47%",
    flexGrow: 1,
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  intentChipActive: {
    borderColor: color.accentLine,
    backgroundColor: color.accentLine,
  },
  intentTextCol: { flex: 1 },
  intentLabel: {
    fontSize: type.small.fontSize,
    fontWeight: "600",
    color: color.text2,
  },
  intentLabelActive: { color: color.text1 },
  intentDesc: {
    fontSize: type.caption.fontSize,
    color: color.text3,
    marginTop: 1,
  },
  inlineError: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.danger,
    marginTop: 2,
  },
  reviewCard: { borderRadius: radius.md, borderWidth: 1, borderColor: color.line, padding: space[4], gap: space[1] },
  reviewValue: { ...type.body, color: color.text1, fontWeight: "600" },
  intelHighlight: { borderColor: color.accent, borderWidth: 2 },
});

export default ExperienceCreatorWizard;
