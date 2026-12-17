/**
 * ConsumerTripDetailScreen — in-app trip detail (ORCH-1016).
 *
 * ORCH-1016 REWORK (operator UX corrections, 2026-05-30):
 *   1. CANONICAL SHEET — the detail body now renders inside the app's shared
 *      `BaseBottomSheet` primitive (the SOLE permitted gorhom consumer, used by
 *      ExpandedBusinessEventSheet + every other detail/expanded surface), not the
 *      prior bespoke full-screen overlay. Same presentation, same drag-handle/
 *      pan-down close, same dark chrome as the rest of the app. `onClose`→`onBack`.
 *   2. SCROLL CLEARS THE BOTTOM NAV — while the sheet is open it sets
 *      `hidesBottomNav`, so the floating GlassBottomNav is hidden and the Reserve
 *      CTA has no nav to clear (just OS safe-area). (Earlier REWORKs tried to
 *      out-pad the nav, then to host the sheet group in a SheetOverlayCarrier RN
 *      Modal above the nav; both are removed — the carrier broke Android scroll
 *      gestures without fixing z-order.)
 *
 * ORCH-1016 ROOT-CAUSE FIX (frozen-scroll; operator on-device "i cant scroll the
 * content of the sheet itself", 2026-05-30; verified on-device iOS + Android):
 *   The populated sheet uses a BARE `scrollMode="scroll"` so BaseBottomSheet's own
 *   gorhom `BottomSheetScrollView` is the DIRECT child of the height-bounded
 *   `BottomSheetContent` — the ONLY structure gorhom constrains to the snap height.
 *   {detailBody} + {reserveFooter} are its two children. Any wrapper (the
 *   `stickyFooter`/`header`/`bodyContainerStyle` props, or injecting a scroll host
 *   one `BottomSheetView` level deeper as the superseded `scrollMode="view"`
 *   approach did) makes gorhom size the sheet to CONTENT → viewport==content →
 *   maxScroll=0 → frozen. The Reserve footer is the second child (pins at the
 *   bottom), not the `stickyFooter` prop. Loading/empty/error states keep
 *   `scrollMode="view"` (short, non-scrolling). Result: day-by-day + policy + tiers
 *   physically scroll, Reserve stays pinned, swipe-down-to-dismiss still works.
 *
 * Anon-read constraint (🔒 COMMS-0009): all data comes from useConsumerTripDetail
 * (anon-direct events/trip_* reads + RPC-sourced brand fields). NEVER `.from('brands')`.
 *
 * Reserve CTA enforcement (🔒 F.3): disabled when bookings_closed OR past deadline,
 * belt-and-suspenders with the feed RPC's WHERE (a deep-linked/stale detail re-enforces).
 *
 * Buyer flow (§F, ORCH-1138 [trip-page-redesign]): Reserve opens the cart
 * (TicketCartSheet) DIRECTLY — seeded at the sole/first sellable tier — skipping
 * the duplicate full detail page the old EBES hop showed. The trip screen owns the
 * SAME usePublicEventTickets + useTripIntakeSchemas + useNativeCheckoutFlow wiring
 * the shared event sheet held, scoped to the trip; the trip's tier `ticket_type_id`s
 * map onto the same `lines` contract; intake answers (when a schema exists — none
 * today) ride the nativeCheckoutFlow `intakeFormData` body key →
 * orders.intake_form_data. The checkout REQUEST is byte-identical to the prior
 * two-tap path (no address / taxCalculationId; venue-sourced tax). The cart renders
 * as a SIBLING BaseBottomSheet root in the same fragment
 * (feedback_rn_sub_sheet_must_render_inside_parent).
 */

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import {
  Animated,
  AccessibilityInfo,
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  UIManager,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import {
  boldFontFamily,
  CoverGalleryPager,
  buildHeroMediaAccessibleLabel,
  buildOfferingHeroSequence,
  CoverGalleryRow,
  createThemePalette,
  dayPhotoViewerRequest,
  EventCoverMedia,
  heroGalleryItems,
  heroPhotoViewerRequest,
  resolveTheme,
  ThemeEntranceAnimation,
  TripOfferingBody,
  TripReserveBar,
  useTripOfferingState,
  // ORCH-1181 — per-package deposit-due-today + the shared installment sub-line
  // copy (identical to business + web). Reuses the same all-in deposit math the
  // cart-level "Due today" reads — never recomputes fees.
  tripTierDepositTodayCents,
  formatTripTierInstallmentNote,
  type PhotoViewerRequest,
  type TripOfferingData,
  type TripPaymentPlanChoice,
  type TripReserveLine,
  type TripTierLike,
} from "@mingla/offering-rendering";
// #3372 — naira reads "₦", not "NGN", on the trip screen (the shared #3341 rule).
// Deep specifier, not the barrel, so suites that mock the barrel stay untouched.
import { withCurrencyGlyph } from "@mingla/offering-rendering/currencyGlyph";
// ORCH-1138 Leg 1C — the shared Direction-A foundation primitives. The consumer
// trip detail converges on the business/web trip page (TripPreview FOUNDATION
// mode) by REUSING these (NOT importing TripPreview, which is business-local).
//
// ORCH-1138 Leg 1C FIX-1/2 (device-regression rework): we COMPOSE the
// Direction-A native look here (pinned cover + OfferingChrome + scrolling body +
// floating reserve) instead of mounting ParallaxCoverShell as the sheet host.
// WHY: ParallaxCoverShell's native branch wraps its ScrollView inside a
// `nativeHost` <View>, so the gorhom `BottomSheetScrollView` injected as its
// `ScrollComponent` is NOT a DIRECT child of gorhom's height-bounded
// `BottomSheetContent` → viewport==content → maxScroll 0 → the sheet body FROZE
// on Seth's device (the exact ORCH-1016/1043 trap; SPEC §4.5 OQ-3 risk
// materialized). Editing ParallaxCoverShell's native branch is forbidden (it
// ships the business/web page — SPEC OQ-4 / DO-NOT-TOUCH packages/*), so we
// compose AROUND it: the gorhom scroll host is a DIRECT child of <BaseBottomSheet>
// and the themed cover/chrome/reserve are absolute sibling direct children.
// #3281 — the chrome is the shared glass header (OfferingChrome in a band that
// turns solid once the cover scrolls away). Deep paths, so the suites that
// mock the barrel stay untouched.
import { OfferingPremiumHeader } from "@mingla/offering-rendering/OfferingPremiumHeader";
import { usePremiumHeaderSolid } from "@mingla/offering-rendering/usePremiumHeaderSolid";

import { Icon } from "../../components/ui/Icon";
import { PresentedByFollowAndMessage } from "../../components/brandEnquiry/PresentedByFollowAndMessage";
// ORCH-1016 REWORK-3 — import the gorhom scroll host re-export from the primitive
// (the SOLE permitted gorhom importer, per
// I-PROPOSED-BASE-BOTTOM-SHEET-SOLE-GORHOM-CONSUMER) and inject it as the
// ParallaxCoverShell's ScrollComponent — gorhom owns the single registered
// scrollable (the exact ORCH-1016/1043 contract, no nested raw ScrollView).
import {
  BaseBottomSheet,
  BottomSheetScrollView,
} from "../../components/ui/BaseBottomSheet";
// ORCH-1138 [trip-page-redesign] — Reserve opens the cart (TicketCartSheet)
// DIRECTLY. The shared ExpandedBusinessEventSheet is NO LONGER imported here
// (it showed buyers a duplicate full detail page); it stays the events/
// experiences detail+checkout sheet, mounted from ExpandedCardModal +
// MessageInterface. The trip screen now owns the same cart + native-checkout
// wiring EBES held, scoped to the trip.
// ORCH-1341 [guest-list-sheet-consumer] — the "Who's going" roster sheet, the
// destination of the ORCH-1340 onSeeWhosGoing affordance on the trip body.
import EventGuestListSheet from "../../components/EventGuestListSheet";
// ORCH-1359 (d) — detail-local peer-profile overlay opened by tapping a named
// guest's name in the sheet (D-B). Reuses the existing ViewFriendProfileScreen
// + the sanctioned in-app open-DM rail (never Linking.openURL — COMMS-0093).
import ViewFriendProfileScreen from "../../components/profile/ViewFriendProfileScreen";
import {
  hasOpenDirectMessageSink,
  openDirectMessageInApp,
} from "../../services/deepLinkService";
import TicketCartSheet, {
  type TicketCartCheckoutPayload,
} from "../../components/expandedCard/TicketCartSheet";
import { NativeCheckoutSentSheet } from "../../components/purchases/NativeCheckoutSentSheet";
import { usePublicEventTickets } from "../../hooks/usePublicEventTickets";
import { useBrandFollowerCount } from "../../hooks/useBrandFollowerCount";
import { useCoverPlaying } from "../../hooks/useCoverPlaying";
// issue #4921 (delta 2): the cover swipes through all media; day photos open full screen.
import { HeroSwipeSurface } from "../../components/offering/HeroSwipeSurface";
import { ImageLightbox } from "../../components/ImageLightbox";
import { useFollowerCountLabels } from "../../hooks/useFollowerCountLabels";
import { useTripIntakeSchemas } from "../../hooks/useTripIntakeSchemas";
import { circleKeys, purchaseKeys, socialProofKeys } from "../../hooks/queryKeys";
// ORCH-1339 — cross-entity social proof (pg_public_social_proof, ORCH-1338).
import { fetchSocialProof } from "../../services/socialProofService";
import { postHogService } from "../../services/postHogService";
import { useAppStore } from "../../store/appStore";
import { runAfterClosingWindowsGone } from "../../store/nativeSurfaceStore";
import {
  type NativeCheckoutOutcome,
  type NativeCheckoutPhase,
  useNativeCheckoutFlow,
} from "../../payments/nativeCheckoutFlow";
import { useNativeCheckoutRecovery } from "../../payments/useNativeCheckoutRecovery";
import { resolveNativeCheckoutLanding } from "../../payments/nativeCheckoutLanding";
import { captureNativePurchaseCompleted } from "../../payments/nativeCheckoutRecovery";
import { activationSessionNow } from "../../services/activationClaim";
import { resolveExplorerCheckoutContact } from "../../payments/explorerCheckoutContact.mjs";
import { toastManager } from "../../components/ui/Toast";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { glass } from "../../constants/designSystem";
import { offeringCoverPlaceholder } from "../../utils/offeringCoverPlaceholder";
import {
  useConsumerTripDetail,
  type ConsumerTripDetail,
} from "../../hooks/useConsumerTripDetail";
import { useEventTheme } from "../../hooks/useEventTheme";
import { useConsumerThemeFont } from "../../theme/useConsumerThemeFont";
import {
  buildConsumerTripOfferingBrand,
  buildConsumerTripOfferingData,
  useConsumerTripGuide,
  type ConsumerTripTierEnrichment,
} from "../../hooks/useConsumerTripOfferingData";
import { ticketsWithTripAddOns } from "./tripCartAddOns";
import type { DiscoverTripRow } from "../../services/tripsDiscoveryService";
import { shareContent } from "../../services/contentShareAdapter";
import type { BusinessEventCard } from "../../types/mergedDiscover";
// issue #3281 S2 — each ticket/package/option's add-ons (flag-gated, off by default).
import {
  publicAddOnsPickSlot,
  type PageAddOnPicks,
} from "../../components/addOns/publicAddOnsSlot";

interface ConsumerTripDetailScreenProps {
  brandSlug: string;
  tripSlug: string;
  seed?: DiscoverTripRow | null;
  /**
   * ORCH-1342 (SPEC §4.8) — the OneLink deferred-funnel landing. Exactly
   * 'guest-list' (route-validated) auto-opens the ORCH-1341 guest-list sheet
   * ONCE after the page settles, iff the guest list is public and non-empty.
   */
  landing?: "guest-list";
  onBack: () => void;
  /**
   * ORCH-1016 REWORK — true when the detail is presented from the in-app
   * Discover overlay where GlassBottomNav is mounted. In that case the whole
   * trip sheet group is hosted above the nav. The cold deep-link route (app/t/...)
   * has no nav and passes false. Default true (the common in-app case).
   */
  tabBarAware?: boolean;
  accountPreferences?: { currency: string; measurementSystem: "Metric" | "Imperial" };
}

const ACCENT = "#FF6B35";

// META-ORCH-1174 Leg A — a null-safe empty body data so useTripOfferingState can
// run unconditionally (Rules of Hooks) before the loading/error early returns.
const EMPTY_TRIP_OFFERING_DATA: TripOfferingData = {
  id: "",
  title: "",
  description: null,
  startAt: null,
  endAt: null,
  durationLabel: null,
  dateRangeLabel: "",
  departureCityCountry: null,
  destinationCityCountry: null,
  destinationText: null,
  spotsLabel: null,
  bookingDeadlineIso: null,
  days: [],
  inclusions: [],
  refundPolicy: null,
  tiers: [],
  currency: "USD",
  destinationLat: null,
  destinationLng: null,
  bookable: true,
  bookingsClosed: false,
};

if (
  Platform.OS === "android" &&
  UIManager.setLayoutAnimationEnabledExperimental !== undefined
) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

// Canonical sheet snap tokens — same as ExpandedBusinessEventSheet (the
// gold-standard detail sheet). Two snaps give a 50% preview + 90% full view.
const SHEET_SNAP_POINTS = glass.bottomSheet.snapPoints as unknown as (
  | string
  | number
)[];
const SHEET_INITIAL_INDEX = 1; // open at the 90% snap (full view)

function formatMoney(cents: number | null, currency: string | null): string | null {
  if (cents === null) return null;
  const code = currency ?? "USD";
  try {
    return withCurrencyGlyph(
      new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: code,
        maximumFractionDigits: 0,
      }).format(cents / 100),
      code,
    );
  } catch {
    return `${(cents / 100).toFixed(0)} ${code}`;
  }
}

// META-ORCH-1174 Leg A — the consumer-local installment projection + schedule/
// money formatters + the inline "HOW YOU PAY" mockup were RETIRED: the shared
// TripOfferingBody renders the §10 box via the package TripPaymentChoice
// (projecting via useTripOfferingState's pure projectTripSchedule). `formatMoney`
// stays only for the bar's aggregate price label.

function deadlineState(detail: ConsumerTripDetail): {
  closed: boolean;
  countdownLabel: string | null;
} {
  if (detail.bookingsClosed) return { closed: true, countdownLabel: null };
  if (detail.bookingDeadline === null) return { closed: false, countdownLabel: null };
  const ms = new Date(detail.bookingDeadline).getTime() - Date.now();
  if (ms <= 0) return { closed: true, countdownLabel: null };
  const days = Math.floor(ms / (24 * 60 * 60 * 1000));
  const hours = Math.floor((ms % (24 * 60 * 60 * 1000)) / (60 * 60 * 1000));
  const label =
    days >= 1
      ? `Bookings close in ${days} day${days === 1 ? "" : "s"}`
      : `Bookings close in ${hours} hour${hours === 1 ? "" : "s"}`;
  return { closed: false, countdownLabel: label };
}

// ORCH-1138 [trip-page-redesign] — the full `tripToBusinessEventCard()` adapter
// (which mapped the trip onto the BusinessEventCard shape ExpandedBusinessEventSheet
// consumed) is DELETED: Reserve no longer routes through EBES, so the only
// remaining consumer of a card-shaped object is `useEventTheme`, which reads ONLY
// `card.eventId`. A minimal `{ eventId: detail.tripId }` theme card is built inline
// at the call site instead. The cart fetches tickets/intake by `eventId === tripId`
// directly via usePublicEventTickets / useTripIntakeSchemas.

export default function ConsumerTripDetailScreen({
  brandSlug,
  tripSlug,
  seed = null,
  landing,
  onBack,
  tabBarAware = true,
  accountPreferences,
}: ConsumerTripDetailScreenProps): React.ReactElement {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { detail, isLoading, isError, refetch } = useConsumerTripDetail(
    brandSlug,
    tripSlug,
    seed,
  );
  const followerCountQuery = useBrandFollowerCount(detail?.brandId ?? null);
  const followerCountLabels = useFollowerCountLabels();
  // ORCH-1138 [trip-page-redesign] — direct-cart state (replaces the old
  // reserveSheetVisible that mounted the duplicate ExpandedBusinessEventSheet
  // detail page). Reserve now seeds + opens TicketCartSheet directly.
  const [cartVisible, setCartVisible] = useState(false);
  const [initialTicketTypeId, setInitialTicketTypeId] = useState<string | null>(
    null,
  );
  const [checkoutInFlight, setCheckoutInFlight] = useState(false);
  // issue #2265 — what the in-flight checkout is doing, driven by the flow's
  // `onPhase` callback and rendered by the cart sheet's CTA.
  const [checkoutPhase, setCheckoutPhase] = useState<NativeCheckoutPhase | null>(
    null,
  );
  const [checkoutTerminalOutcome, setCheckoutTerminalOutcome] =
    useState<NativeCheckoutOutcome | null>(null);
  const terminalSuccessCloseRef = useRef<(() => void) | null>(null);
  const [sentTicket, setSentTicket] = useState<{ buyerFirstName: string | null; orderId?: string } | null>(null);
  // ORCH-1138 — the cart + native-checkout wiring the trip screen now owns
  // (ported from ExpandedBusinessEventSheet, scoped to the trip). The cart
  // fetches its own tickets/intake by eventId === tripId, exactly as EBES did.
  const tripId = detail !== null ? detail.tripId : null;
  const ticketsQuery = usePublicEventTickets(tripId);
  const intakeSchemasQuery = useTripIntakeSchemas(tripId);
  // ORCH-1339 — cross-entity social proof, keyed by the trip's event id
  // (eventId === tripId). Error/missing → data stays undefined → the momentum
  // unit is omitted and the page renders exactly as today.
  const socialProofQuery = useQuery({
    queryKey: socialProofKeys.summary(tripId ?? ""),
    enabled: tripId !== null,
    staleTime: 60 * 1000,
    queryFn: () => fetchSocialProof(tripId as string),
  });
  const socialProofImpressionRef = useRef<boolean>(false);
  useEffect(() => {
    const proof = socialProofQuery.data;
    if (socialProofImpressionRef.current || !proof ||
      // issue #3827 going-box — fire when the box is visible (null-safe;
      // real + the host's own-list guests).
      proof.privateGuestList || proof.goingCount === null ||
      proof.goingCount + (proof.extraGuestCount ?? 0) <= 0) return;
    socialProofImpressionRef.current = true;
    postHogService.capture("social_proof_teaser_impression", {
      surface: "trip_detail",
    });
  }, [socialProofQuery.data]);
  const runNativeCheckout = useNativeCheckoutFlow();
  const queryClient = useQueryClient();
  const user = useAppStore((s) => s.user);
  const profile = useAppStore((s) => s.profile);
  const explorerCheckoutContact = resolveExplorerCheckoutContact({
    authUserId: user?.id,
    authEmail: user?.email,
    profileId: profile?.id,
    profileDisplayName: profile?.display_name,
    profilePhone: profile?.phone,
    profileCountry: profile?.country,
  });
  const handleRecoveredCheckout = useCallback(
    (outcome: NativeCheckoutOutcome): void => {
      if (outcome.outcome === "succeeded") {
        queryClient.invalidateQueries({ queryKey: purchaseKeys.all });
      }
      terminalSuccessCloseRef.current = outcome.outcome === "succeeded"
        ? () => {
          const landing = resolveNativeCheckoutLanding(
            outcome.orderId,
            outcome.attachedToAccount,
          );
          if (landing.kind === "sent") {
            setSentTicket({ buyerFirstName: landing.buyerFirstName, orderId: outcome.orderId });
          } else {
            router.push(landing.href as never);
          }
        }
        : null;
      setCheckoutTerminalOutcome(outcome);
      setCartVisible(true);
    },
    [queryClient, router],
  );
  useNativeCheckoutRecovery({
    accountId: user?.id ?? null,
    eventId: tripId,
    recheckWhen: cartVisible,
    onRecovered: handleRecoveredCheckout,
  });
  // ORCH-1130 — consumer pay-full vs pay-over-time choice. Default "full" (the
  // deliberate non-surprising default; a buyer who does nothing pays the whole
  // price, never a silent partial). Threaded into the reserve flow so the
  // server receives an EXPLICIT choice for plan trips (DISC-1130-A consent fix).
  const [paymentPlanChoice, setPaymentPlanChoice] =
    useState<"full" | "installments">("full");
  // META-ORCH-1174 Leg B3 — the per-package selection (DEC-B/C) + per-package plan
  // choice (DEC-F). The §10 multi-package box steppers write through these; the
  // shared state derives the summed all-in / due-today / selected lines. Reserve
  // seeds the cart with the selected lines via initialQuantities (the cart is still
  // the confirmation step — never auto-charges).
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [planChoiceByTier, setPlanChoiceByTier] = useState<
    Record<string, "full" | "installments">
  >({});
  const [seededQuantities, setSeededQuantities] = useState<
    Record<string, number> | undefined
  >(undefined);
  // issue #3281 — add-ons picked under each chosen package on the page; the
  // cart opens with them beside the seeded quantities.
  const [addOnPicks, setAddOnPicks] = useState<PageAddOnPicks>({});
  const [seededAddOns, setSeededAddOns] = useState<PageAddOnPicks | undefined>(undefined);
  const tripAddOnsSlot = useMemo(
    () =>
      publicAddOnsPickSlot({
        picks: addOnPicks,
        onPick: (ticketId, next) =>
          setAddOnPicks((prev) => {
            if (prev[ticketId] === next) return prev;
            const out: Record<string, PageAddOnPicks[string]> = { ...prev };
            if (next === undefined || next.length === 0) delete out[ticketId];
            else out[ticketId] = next;
            return out;
          }),
      }),
    [addOnPicks],
  );
  const handleChangeQuantity = useCallback(
    (ticketTypeId: string, qty: number): void => {
      setQuantities((prev) => {
        const next = { ...prev };
        if (qty <= 0) delete next[ticketTypeId];
        else next[ticketTypeId] = qty;
        return next;
      });
    },
    [],
  );
  const handleChangePlanChoice = useCallback(
    (ticketTypeId: string, value: "full" | "installments"): void => {
      setPlanChoiceByTier((prev) => ({ ...prev, [ticketTypeId]: value }));
    },
    [],
  );
  // META-ORCH-1174 — the OS reduce-motion preference, threaded into the shared
  // TripOfferingBody (it owns the About collapse animation + the countdown pill).
  const [reduceMotion, setReduceMotion] = useState<boolean>(false);
  // issue #868 [cover-gallery], M.1b — single owner of the shown hero item (shared
  // by the cover pager + the row). Before the early-returns to preserve hook order.
  const [coverIndex, setCoverIndex] = useState<number>(0);
  // issue #4921: the live finger drag of the cover swipe (written by HeroSwipeSurface, drawn by the pager).
  const coverDragX = useRef(new Animated.Value(0)).current;
  // issue #4921: the full-screen photo viewer (null = closed). While it is open the
  // cover video is paused.
  const [photoViewer, setPhotoViewer] = useState<PhotoViewerRequest | null>(null);
  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (mounted) setReduceMotion(value);
    });
    const sub = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      (value: boolean) => setReduceMotion(value),
    );
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);
  // ORCH-1138 Leg 1C — the per-day gallery's one-playing guard now lives INSIDE
  // the shared CountAwareGallery primitive (it owns the active-video state), so
  // the screen no longer hand-rolls an activeVideoKey here.

  // ORCH-1016 — the SheetOverlayCarrier (RN Modal) is removed: it broke Android
  // scroll gestures and did NOT fix the z-order. The sheets now hide the nav
  // directly via `hidesBottomNav`, so this is a passthrough.
  const renderSheetGroup = (sheetGroup: ReactElement): ReactElement => sheetGroup;

  const handleShare = (): void => {
    void shareContent("trip", { brandSlug, eventSlug:tripSlug });
  };

  // ORCH-1138 [trip-page-redesign] — minimal theme `card`. useEventTheme reads
  // ONLY `card.eventId`, so the full tripToBusinessEventCard adapter (deleted with
  // the EBES mount) is no longer needed — a one-field card suffices for theming.
  // Kept named `card` so the existing palette-parity wiring/tests stay intact.
  const card = useMemo<BusinessEventCard | null>(
    () =>
      detail !== null
        ? ({ eventId: detail.tripId } as unknown as BusinessEventCard)
        : null,
    [detail],
  );

  // ORCH-1138 Leg 1C — resolve the SAME brand palette/theme the business/web trip
  // page uses, via the EXISTING anon-safe useEventTheme(card) (reads
  // business_public_events_view — 🔒 COMMS-0009, NEVER .from('brands')). Default
  // theme (MINGLA palette) when the brand set none / on error — never a crash.
  const themeQuery = useEventTheme(card);
  const theme = themeQuery.data ?? resolveTheme(null, null);
  const palette = useMemo(() => createThemePalette(theme), [theme]);
  const boldFamily = boldFontFamily(theme);
  // ORCH-1138 Leg 1C — load the medium + 700-weight BOLD families on demand (the
  // 14 theme faces are deferred out of the boot bundle; a loaded custom font
  // ignores fontWeight on native, so bold text must point fontFamily at the
  // weighted family). Mirrors the business trip route's useThemeFont pair.
  useConsumerThemeFont(theme.fontFamilyValue);
  useConsumerThemeFont(boldFamily);

  // ORCH-1138 Leg 1C — cover-video sound state (only shown when the cover is a
  // video). Default muted (the immersive auto-play default).
  const [muted, setMuted] = useState<boolean>(true);
  // #4921: the sound circle shows only while the cover video is really playing.
  const [coverPlaying, handleCoverPlayingChange] = useCoverPlaying();
  const toggleMute = useCallback(() => setMuted((m) => !m), []);

  // ORCH-1341 — "Who's going" guest-list sheet visibility (declared before the
  // loading/error early returns per the Rules of Hooks).
  const [guestSheetVisible, setGuestSheetVisible] = useState<boolean>(false);
  // ORCH-1359 (d) — the guest whose profile is open as a detail-local overlay
  // (null ⇒ none). Set by the sheet's onOpenProfile (named-name tap); cleared
  // by the overlay's Back → returns to THIS trip detail, never the app shell.
  const [guestProfileUserId, setGuestProfileUserId] = useState<string | null>(
    null,
  );
  const handleSeeWhosGoing = useCallback(
    (): void => {
      postHogService.capture("guest_list_gate_opened", {
        surface: "trip_detail",
      });
      setGuestSheetVisible(true);
    },
    [],
  );
  const handleGuestSheetClose = useCallback(
    (): void => setGuestSheetVisible(false),
    [],
  );

  // ORCH-1342 (SPEC §4.8) — landing auto-open: same one-shot contract as
  // ConsumerEventDetailScreen, against THIS screen's data sources (detail +
  // socialProof). Fires the SAME handler the card's onSeeWhosGoing invokes;
  // opens ONLY under the affordance conditions (D9/D2 — settled socialProof,
  // privateGuestList false, goingCount > 0; T-A4/T-A5); the ref flips on ANY
  // terminal outcome so the sheet never pops later on a refetch.
  const landingHandledRef = useRef<boolean>(false);
  useEffect(() => {
    if (landing !== "guest-list" || landingHandledRef.current) return;
    if (detail === null) return; // wait for the by-slug detail to resolve
    const settled = socialProofQuery.isSuccess || socialProofQuery.isError;
    if (!settled) return;
    landingHandledRef.current = true; // terminal — one-shot, refetch-proof
    const sp = socialProofQuery.data ?? null;
    if (
      socialProofQuery.isSuccess &&
      sp !== null &&
      sp.privateGuestList === false &&
      // issue #3827 going-box — only with somebody REAL to list (null-safe).
      sp.goingCount !== null &&
      sp.goingCount > 0
    ) {
      handleSeeWhosGoing();
    }
  }, [
    landing,
    detail,
    socialProofQuery.isSuccess,
    socialProofQuery.isError,
    socialProofQuery.data,
    handleSeeWhosGoing,
  ]);

  // ORCH-1138 device-rework #3 — float→dock Reserve CTA visibility tracking. These
  // hooks MUST be declared BEFORE any early return (loading/error/not-found) per
  // the Rules of Hooks. The floating pill is visible ONLY while the in-content
  // docked button's TOP has NOT yet entered the viewport bottom: we track the
  // docked card's `y` within the scroll content (onDockLayout), the scroll offset
  // (onScroll) + the viewport height (onLayout). The derived `floatingPillVisible`
  // (computed below, after the early returns) consumes these.
  const [dockTopY, setDockTopY] = useState<number | null>(null);
  const detailScrollRef = useRef<React.ElementRef<typeof BottomSheetScrollView>>(null);
  const [scrollY, setScrollY] = useState<number>(0);
  const [viewportH, setViewportH] = useState<number>(0);
  const handleDockLayout = useCallback((e: LayoutChangeEvent): void => {
    setDockTopY(e.nativeEvent.layout.y);
  }, []);
  // issue #1023 — the details sheet's on-screen top edge, for the full-screen
  // motion's text-safe zone: cover spacer height − seam − scroll offset.
  const motionSheetTop = useRef(new Animated.Value(100000)).current;
  const motionSpacerH = useRef(0);
  const motionScrollY = useRef(0);
  // #3281 — the header turns solid (page-colour band, plain icons, title)
  // once the cover has scrolled away, as on the web page.
  const header = usePremiumHeaderSolid({ safeAreaTop: insets.top, seam: SEAM });
  const { onCoverHeight, onViewportHeight, onContentHeight, onScrollY } = header;
  const syncMotionSheetTop = useCallback((): void => {
    if (motionSpacerH.current > 0) {
      motionSheetTop.setValue(motionSpacerH.current - SEAM - motionScrollY.current);
    }
  }, [motionSheetTop]);
  const handleMotionSpacerLayout = useCallback(
    (e: LayoutChangeEvent): void => {
      motionSpacerH.current = e.nativeEvent.layout.height;
      syncMotionSheetTop();
      onCoverHeight(e.nativeEvent.layout.height);
    },
    [syncMotionSheetTop, onCoverHeight],
  );
  const handleScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>): void => {
      motionScrollY.current = e.nativeEvent.contentOffset.y;
      syncMotionSheetTop();
      setScrollY(e.nativeEvent.contentOffset.y);
      onScrollY(e.nativeEvent.contentOffset.y);
    },
    [syncMotionSheetTop, onScrollY],
  );
  const handleScrollLayout = useCallback((e: LayoutChangeEvent): void => {
    setViewportH(e.nativeEvent.layout.height);
    onViewportHeight(e.nativeEvent.layout.height);
  }, [onViewportHeight]);
  const handleContentSize = useCallback((_w: number, h: number): void => {
    onContentHeight(h);
  }, [onContentHeight]);

  // META-ORCH-1174 — native render is always single-column immersive (the shared
  // TripOfferingBody is mounted with variant="phone"); useResponsiveLayout is no
  // longer read here (the body derives its own layout).

  // META-ORCH-1174 — the plan-tier schedule projection moved into the shared
  // useTripOfferingState (offeringState.projectedSchedule), and the §10 "Choose
  // how you pay" box is rendered by the shared TripOfferingBody. The consumer no
  // longer hand-rolls the projection / mockup.

  // ORCH-1138 [trip-page-redesign] — Reserve opens the cart DIRECTLY. openCart
  // selects the seed tier (the first SELLABLE tier — capacity>0 or unlimited;
  // single-tier trips just use tiers[0]) and opens TicketCartSheet. Free trips
  // take the SAME path — TicketCartSheet's CTA becomes "Get free", no separate
  // branch. NEVER auto-charges: the cart is still the confirmation step
  // (I-PROPOSED-TICKET-CLAIM-CONFIRMATION-REQUIRED preserved).
  const openCart = useCallback((): void => {
    if (detail === null || detail.tiers.length === 0) return;
    const sellable =
      detail.tiers.find(
        (t) =>
          t.isUnlimited || t.quantityTotal === null || t.quantityTotal > 0,
      ) ?? detail.tiers[0];
    setInitialTicketTypeId(sellable.ticketTypeId);
    setCartVisible(true);
  }, [detail]);
  const handleGuestSignIn = useCallback((): void => {
    setGuestSheetVisible(false);
    // #4832 (I-4832-NO-NAVIGATE-UNDER-CLOSING-WINDOW): replacing the route
    // unmounts this screen; do it once the guest sheet's window has gone.
    runAfterClosingWindowsGone(() => router.replace("/"));
  }, [router]);
  const handleGuestAttendanceAction = useCallback((): void => {
    setGuestSheetVisible(false);
    requestAnimationFrame(() => {
      detailScrollRef.current?.scrollTo({
        y: Math.max((dockTopY ?? 360) - 360, 0),
        animated: true,
      });
      AccessibilityInfo.announceForAccessibility("Trip package options are ready.");
    });
  }, [dockTopY]);

  // ORCH-1138 (Seth, 2026-06-15) — SPLIT BUTTONS fast path. "Pay in full" /
  // "Pay over time" open the cart with that choice ALREADY selected, skipping the
  // scroll to the "Choose how you pay" toggle. We set `paymentPlanChoice` FIRST
  // (state batches before paint, so the cart mounts with the matching
  // dueTodayCents and handleBuy reads the matching choice — byte-identical to
  // picking the toggle then Reserve), then reuse openCart's seed+open. NEVER
  // auto-charges (the cart is still the confirmation step).
  const openCartWithChoice = useCallback(
    (choice: "full" | "installments"): void => {
      setPaymentPlanChoice(choice);
      openCart();
    },
    [openCart],
  );

  // META-ORCH-1174 Leg A — the ONE normalized body data + the lifted buy-state.
  // Built null-safe so the hooks run unconditionally (Rules of Hooks — BEFORE the
  // loading/error/not-found early returns). The §10 box + the docked/floating bar
  // all read this state → never diverge. Reserve opens the cart DIRECTLY (the
  // gate-protected straight-to-cart flow, ORCH-1138).
  // META-ORCH-1174 Leg B3 — the per-tier server all-in + description from the SAME
  // tickets source the cart uses (usePublicEventTickets). The §10 box DISPLAYS +
  // SUMS this all-in (WYSIWYP); the description rounds out each package row.
  const tierEnrichment = useMemo<
    Map<string, ConsumerTripTierEnrichment>
  >(() => {
    const map = new Map<string, ConsumerTripTierEnrichment>();
    for (const t of ticketsQuery.data ?? []) {
      map.set(t.id, {
        allInCents:
          typeof t.priceAllInGbp === "number"
            ? Math.round(t.priceAllInGbp * 100)
            : null,
        salePriceCents:
          typeof t.salePriceGbp === "number"
            ? Math.round(t.salePriceGbp * 100)
            : null,
        saleAllInCents:
          typeof t.saleAllInGbp === "number"
            ? Math.round(t.saleAllInGbp * 100)
            : null,
        saleEndsAt: t.saleEndsAt ?? null,
        saleName: t.saleName ?? null,
        saleRemaining: t.saleRemaining ?? null,
        description: t.description ?? null,
      });
    }
    return map;
  }, [ticketsQuery.data]);

  // Issue #2829 W4 — the host's trip guide, added to the shared body.
  const tripGuide = useConsumerTripGuide(detail?.tripId ?? null);
  const offeringData = useMemo<TripOfferingData>(
    () =>
      detail !== null
        ? buildConsumerTripOfferingData(detail, tierEnrichment, tripGuide)
        : EMPTY_TRIP_OFFERING_DATA,
    [detail, tierEnrichment, tripGuide],
  );
  // issue #3281 — the cart's tickets (ticket_types) carry no add-ons; give it
  // each package's add-ons so a pick made on the page reaches the cart.
  const cartExtrasTickets = useMemo(
    () => ticketsWithTripAddOns(ticketsQuery.data, offeringData.tiers),
    [ticketsQuery.data, offeringData.tiers],
  );
  // META-ORCH-1174 Leg B3 — Reserve opens the cart DIRECTLY, seeded with the
  // SELECTED LINES (DEC-B). `lines` carries the §10 multi-package selection; we
  // stash it as initialQuantities so the cart lands pre-populated + editable (the
  // confirmation step, never auto-charged). Empty selection → open un-seeded (the
  // cart's own steppers let the buyer pick — never a dead tap). The split-button
  // `choice` fast path is preserved for a single-package plan trip.
  const onReserveFromBody = useCallback(
    (choice?: TripPaymentPlanChoice, lines?: TripReserveLine[]): void => {
      if (lines !== undefined && lines.length > 0) {
        const seed: Record<string, number> = {};
        for (const l of lines) seed[l.ticketTypeId] = l.quantity;
        setSeededQuantities(seed);
        setSeededAddOns(addOnPicks);
        // If any selected line pays over time, lead the cart with the deposit.
        const anyInstallments = lines.some(
          (l) => l.paymentPlanChoice === "installments",
        );
        setPaymentPlanChoice(anyInstallments ? "installments" : "full");
        openCart();
        return;
      }
      setSeededQuantities(undefined);
      if (choice !== undefined) openCartWithChoice(choice);
      else openCart();
    },
    [addOnPicks, openCart, openCartWithChoice],
  );
  const offeringState = useTripOfferingState({
    data: offeringData,
    paymentPlanChoice,
    quantities,
    planChoiceByTier,
    onReserve: onReserveFromBody,
    // issue #3281 — the Total counts add-ons picked on the page.
    addOnPicks,
  });

  // ORCH-1181 — the per-package installment sub-line shown on each cart tile
  // (parity with the business/web checkout tile). For each PLAN tier whose
  // effective choice is pay-over-time, compute the deposit-due-today off the
  // SAME all-in deposit math the cart-level "Due today" uses
  // (tripTierDepositTodayCents), and format via the SHARED copy formatter. We
  // scale by the buyer's selected quantity (default 1 so the affordance shows on
  // a plan tier even before a row is bumped). Gated on detail.hasPlan so events /
  // experiences / no-plan trips contribute nothing (the map is empty → no notes).
  const installmentNoteByTicketId = useMemo<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    if (detail === null || !detail.hasPlan) return map;
    for (const tier of offeringData.tiers) {
      const hasPlan =
        tier.installmentSchedule !== null &&
        tier.installmentSchedule !== undefined;
      if (!hasPlan) continue;
      // Effective per-tier choice: explicit per-tier map wins, else the cart-level
      // toggle (mirrors useTripOfferingState's effectivePlanByTier).
      const choice =
        planChoiceByTier[tier.ticketTypeId] ?? paymentPlanChoice;
      if (choice !== "installments") continue;
      const qty = Math.max(1, quantities[tier.ticketTypeId] ?? 1);
      const deposit = tripTierDepositTodayCents(
        {
          ticketTypeId: tier.ticketTypeId,
          priceCents: tier.priceCents,
          priceAllInCents: tier.priceAllInCents ?? null,
          saleAllInCents: tier.saleAllInCents ?? null,
          isFree: tier.isFree,
          isUnlimited: tier.isUnlimited,
          ticketsRemaining: tier.ticketsRemaining,
          installmentSchedule: tier.installmentSchedule,
        },
        qty,
      );
      const currency = tier.currency || detail.currency || "USD";
      const note = currency.toUpperCase() === "NGN"
        ? (() => {
            const schedule = tier.installmentSchedule;
            if (schedule === null || schedule === undefined) return null;
            const later = schedule.installments.map((installment) => {
              const due = installment.fixed_date !== undefined
                ? new Date(`${installment.fixed_date}T12:00:00Z`)
                : new Date(
                    Date.now() +
                      (installment.days_after_booking ?? 0) * 24 * 60 * 60 * 1000,
                  );
              const date = new Intl.DateTimeFormat(undefined, {
                day: "numeric",
                month: "short",
              }).format(due);
              return `${installment.pct}% on ${date}`;
            });
            return `${schedule.deposit_pct}% today${
              later.length > 0 ? `, then ${later.join(", ")}` : ""
            }`;
          })()
        : formatTripTierInstallmentNote(
            deposit,
            currency,
            (value, formatCurrency) =>
              (() => {
                try {
                  return withCurrencyGlyph(
                    new Intl.NumberFormat(undefined, {
                      style: "currency",
                      currency: formatCurrency || "USD",
                    }).format(value),
                    formatCurrency,
                  );
                } catch {
                  return `${value.toFixed(2)} ${formatCurrency}`;
                }
              })(),
          );
      if (note !== null) map[tier.ticketTypeId] = note;
    }
    return map;
  }, [detail, offeringData.tiers, planChoiceByTier, paymentPlanChoice, quantities]);

  // ORCH-1182 — the per-tier plan data the cart needs to compute its OWN qty-scaled
  // "Due today" (the cart owns its line quantities via useTicketCart, NOT the §10
  // box `quantities`, so the package-level summedDueTodayCents can't track the cart
  // — see the Step-0 decision). We hand the cart the SAME TripTierLike shape the
  // shared deposit math reads, ONLY for plan tiers this buyer is paying OVER TIME
  // (mirrors installmentNoteByTicketId's gating: detail.hasPlan + effective
  // pay-over-time choice). The cart sums tripTierDepositTodayCents(tier, cartQty)
  // over its live lines → the sticky-bar deposit is qty-correct + self-consistent.
  const planTiersByTicketId = useMemo<Record<string, TripTierLike>>(() => {
    const map: Record<string, TripTierLike> = {};
    if (detail === null || !detail.hasPlan) return map;
    for (const tier of offeringData.tiers) {
      const hasPlan =
        tier.installmentSchedule !== null &&
        tier.installmentSchedule !== undefined;
      if (!hasPlan) continue;
      const choice = planChoiceByTier[tier.ticketTypeId] ?? paymentPlanChoice;
      if (choice !== "installments") continue;
      map[tier.ticketTypeId] = {
        ticketTypeId: tier.ticketTypeId,
        priceCents: tier.priceCents,
        priceAllInCents: tier.priceAllInCents ?? null,
        isFree: tier.isFree,
        isUnlimited: tier.isUnlimited,
        ticketsRemaining: tier.ticketsRemaining,
        installmentSchedule: tier.installmentSchedule,
      };
    }
    return map;
  }, [detail, offeringData.tiers, planChoiceByTier, paymentPlanChoice]);

  // ORCH-1138 — handleBuy ported VERBATIM (behavior) from EBES handleBuy
  // (ExpandedBusinessEventSheet.tsx:313-432), scoped to the trip. Same buyer
  // derivation, same guards, same byte-identical runNativeCheckout request (NO
  // address, NO taxCalculationId — venue-sourced tax per ORCH-1025/1130), same
  // success/cancel/failure toasts + the SAME post-success cache invalidations
  // (businessEventOrders + circle keys, plus the 3× polling loop for paid
  // checkouts) so a trip purchase refreshes the same surfaces (SPEC OQ-1).
  const handleBuy = useCallback(
    async (
      payload: TicketCartCheckoutPayload,
    ): Promise<NativeCheckoutOutcome> => {
      // issue #2265 — handleBuy now RETURNS its outcome so the cart sheet's
      // lifetime can be conditioned on it (dismiss on success, stay open on
      // failure so the recovery affordance lands where the buyer was buying).
      // Every early return is `canceled`, which all callers treat as silent.
      if (checkoutInFlight) return { outcome: "canceled" };
      // #4912 — who is buying, taken before checkout (see claimActivation).
      const claimSession = activationSessionNow();
      if (detail === null) return { outcome: "canceled" };
      if (user === null) {
        toastManager.show("Please sign in to get tickets.", "warning");
        return { outcome: "canceled" };
      }
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      setCheckoutInFlight(true);

      let result: NativeCheckoutOutcome;
      try {
        result = await runNativeCheckout({
          checkoutContractVersion: 2,
          purchaseTermsAccepted: payload.purchaseTermsAccepted,
          accountId: user.id,
          eventId: detail.tripId,
          lines: payload.lines,
          discountCode: payload.discountCode,
          quoteDigest: payload.quoteDigest,
          quoteListDigest: payload.quoteListDigest,
          acceptedTotalCents: payload.totalCents,
          buyer: {
            ...payload.buyer,
            marketingOptIn: payload.marketingOptIn,
          },
          // ORCH-1244 (Apple 4.9) — the on-screen trip title becomes the Apple
          // Pay summary line label (not the bare merchant name "Mingla").
          displayTitle: detail.title,
          // ORCH-1025 — no taxCalculationId, no address: tax is computed
          // server-side from the venue. ORCH-1016 (D2) — per-tier trip intake
          // answers ride intakeFormData; empty array omitted (byte-identical).
          ...(payload.intakeFormData.length > 0
            ? {
              intakeFormData: payload.intakeFormData,
              intakeUploadSessionId: payload.intakeUploadSessionId,
            }
            : {}),
          // #3859 — each selected tier carries its own explicit full-pay or
          // installment choice in payload.lines. No cart-wide scalar can
          // overwrite a mixed trip cart.
          // issue #2265 — feed the cart sheet's pending copy.
          onPhase: setCheckoutPhase,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : "Payment failed.";
        result = { outcome: "failed", message };
      } finally {
        setCheckoutInFlight(false);
        setCheckoutPhase(null);
      }

      if (result.outcome === "succeeded") {
        if (result.provider !== undefined) {
          captureNativePurchaseCompleted({
            orderId: result.orderId,
            eventId: detail.tripId,
            totalCents: payload.totalCents,
            currency: detail.currency ?? undefined,
            provider: result.provider,
            recovered: false,
            claimSession,
          });
        }
        void Haptics.notificationAsync(
          Haptics.NotificationFeedbackType.Success,
        );
        const userId = user.id;
        queryClient.invalidateQueries({
          queryKey: ["businessEventOrders", userId],
        });
        queryClient.invalidateQueries({ queryKey: circleKeys.all });
        queryClient.invalidateQueries({ queryKey: purchaseKeys.all });
        if (payload.totalCents > 0) {
          let attempts = 0;
          const interval = setInterval(() => {
            attempts += 1;
            queryClient.invalidateQueries({
              queryKey: ["businessEventOrders", userId],
            });
            queryClient.invalidateQueries({ queryKey: circleKeys.all });
            if (attempts >= 3) clearInterval(interval);
          }, 1000);
        }
      } else if (result.outcome === "pending") {
        // The server has not finalized an order yet; the recovery panel owns
        // the durable state and keeps retry unavailable.
      } else if (result.outcome === "canceled" || result.outcome === "review") {
        // Silent: user dismissed PaymentSheet.
      } else {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        toastManager.show(result.message, "error");
      }
      return result;
    },
    [
      checkoutInFlight,
      detail,
      user,
      runNativeCheckout,
      paymentPlanChoice,
      queryClient,
    ],
  );

  /**
   * issue #2265 — the cart sheet OWNS the wait.
   *
   * This used to be `setCartVisible(false); void handleBuy(payload);`, which
   * dismissed the sheet synchronously one line BEFORE any work started. The
   * sheet's whole pending treatment — spinner, disabled controls, refused close
   * — was unmounted before it could render a single frame, and the buyer was
   * left on the trip screen with a greyed-out button and no explanation.
   *
   * Now: await the outcome with the sheet up, then dismiss ONLY on success. On
   * failure the sheet stays open so the mapped copy and the buyer's next action
   * land in the buying context they are about to use.
   *
   * Invariant: I-PROPOSED-CHECKOUT-PENDING-SURFACE-SURVIVES.
   */
  const handleCartCheckout = useCallback(
    async (payload: TicketCartCheckoutPayload): Promise<void> => {
      const result = await handleBuy(payload);
      if (result.outcome === "succeeded") {
        terminalSuccessCloseRef.current = () => {
          const landing = resolveNativeCheckoutLanding(
            result.orderId,
            result.attachedToAccount,
            payload.buyer.name,
          );
          if (landing.kind === "sent") {
            setSentTicket({ buyerFirstName: landing.buyerFirstName, orderId: result.orderId });
          } else {
            router.push(landing.href as never);
          }
        };
        setCheckoutTerminalOutcome(result);
      } else if (
        result.outcome === "pending" ||
        result.outcome === "review" ||
        (result.outcome === "failed" && result.retryable !== undefined) ||
        (result.outcome === "canceled" && result.retryable === true)
      ) {
        setCheckoutTerminalOutcome(result);
      }
    },
    [handleBuy, router],
  );

  const handleCartCancel = useCallback((): void => {
    const deferredSuccessClose = terminalSuccessCloseRef.current;
    terminalSuccessCloseRef.current = null;
    setCartVisible(false);
    setInitialTicketTypeId(null);
    setCheckoutTerminalOutcome(null);
    // META-ORCH-1174 Leg B3 — clear the multi-package seed so a later single-tier
    // Reserve doesn't re-seed the prior multi-selection.
    setSeededQuantities(undefined);
    deferredSuccessClose?.();
  }, []);

  // Floating close/share chrome — preserved from the prior overlay, now layered
  // over the sheet body (inside the BaseBottomSheet) instead of the full screen.
  const chrome = (
    <>
      <Pressable
        style={[styles.closeChrome, { top: 8 }]}
        onPress={onBack}
        accessibilityLabel="Close"
        hitSlop={8}
      >
        <Icon name="close" size={24} color="#FFFFFF" />
      </Pressable>
      <Pressable
        style={[styles.shareChrome, { top: 8 }]}
        onPress={handleShare}
        accessibilityLabel="Share"
        hitSlop={8}
      >
        <Icon name="share" size={22} color="#FFFFFF" />
      </Pressable>
    </>
  );

  // ── Loading (cold deep-link) ──
  if (isLoading && detail === null) {
    return renderSheetGroup(
      <BaseBottomSheet
        visible
        onClose={onBack}
        theme="dark"
        snapPoints={SHEET_SNAP_POINTS}
        initialIndex={SHEET_INITIAL_INDEX}
        scrollMode="view"
        hidesBottomNav
        accessibilityLabel="Trip detail"
      >
        <View style={[styles.stateBody, { paddingBottom: insets.bottom + 48 }]}>
          {chrome}
          <ActivityIndicator color={ACCENT} />
        </View>
      </BaseBottomSheet>,
    );
  }

  // ── Error ──
  if (isError && detail === null) {
    return renderSheetGroup(
      <BaseBottomSheet
        visible
        onClose={onBack}
        theme="dark"
        snapPoints={SHEET_SNAP_POINTS}
        initialIndex={SHEET_INITIAL_INDEX}
        scrollMode="view"
        hidesBottomNav
        accessibilityLabel="Trip detail"
      >
        <View style={[styles.stateBody, { paddingBottom: insets.bottom + 48 }]}>
          {chrome}
          <Text style={styles.stateTitle}>Couldn&apos;t load this trip</Text>
          <Pressable style={styles.retryBtn} onPress={() => refetch()}>
            <Text style={styles.retryText}>Try again</Text>
          </Pressable>
        </View>
      </BaseBottomSheet>,
    );
  }

  if (detail === null) {
    return renderSheetGroup(
      <BaseBottomSheet
        visible
        onClose={onBack}
        theme="dark"
        snapPoints={SHEET_SNAP_POINTS}
        initialIndex={SHEET_INITIAL_INDEX}
        scrollMode="view"
        hidesBottomNav
        accessibilityLabel="Trip detail"
      >
        <View style={[styles.stateBody, { paddingBottom: insets.bottom + 48 }]}>
          {chrome}
          <Text style={styles.stateTitle}>Trip not found</Text>
        </View>
      </BaseBottomSheet>,
    );
  }

  // issue #868 [cover-gallery], M.1b — the ADDITIONAL image/GIF items (plain const;
  // detail is non-null past the early-returns). Empty ⇒ single cover, byte-identical.
  const coverGallery = (detail.coverGallery ?? []).filter(
    (g) => typeof g?.url === "string" && g.url.length > 0,
  );
  // issue #4921 — ONE hero sequence (I-4921-ONE-HERO-SEQUENCE): the cover, then
  // the gallery, then the day photos in day order. The row shows from 2 items.
  const heroSequence = buildOfferingHeroSequence({
    cover: { url: detail.coverMediaUrl, type: detail.coverMediaType, alt: detail.coverMediaAlt },
    gallery: coverGallery,
    stopMedia: offeringData.days.map((day, dayIndex) => ({
      stopIndex: dayIndex,
      order: day.ordinal,
      media: day.media,
    })),
  });
  const heroGallery = heroGalleryItems(heroSequence);
  const galleryActive = heroGallery.length >= 1;
  const primaryHeroAccessibleLabel = buildHeroMediaAccessibleLabel({
    subject: detail.title,
    mediaType: detail.coverMediaType,
    position: 1,
    total: heroSequence.length,
    description: detail.coverMediaAlt,
  });
  // issue #868 Pass 3 — the pager OWNS scrolling (settle-guard, BUG 1).
  const selectCoverIndex = (index: number): void => {
    setCoverIndex(index);
  };
  // #4921: one placeholder owner — hue from the id, label = the title.
  const coverPlaceholder = offeringCoverPlaceholder(detail.tripId, detail.title);
  const coverMediaNode = (
    <EventCoverMedia
      accessibleLabel={primaryHeroAccessibleLabel}
      mediaUrl={detail.coverMediaUrl}
      mediaType={detail.coverMediaType}
      hue={coverPlaceholder.hue}
      label={coverPlaceholder.label}
      reportSurface="explorer_trip_sheet"
      onPlayingChange={handleCoverPlayingChange}
      autoplay
      // #4921: the video plays only on page 0 and while no viewer is open; it
      // PAUSES otherwise (the pager keeps it mounted) and resumes from the same frame.
      playbackActive={coverIndex === 0 && photoViewer === null}
      muted={muted}
      loop
      height="100%"
      width="100%"
    />
  );
  const galleryRow = galleryActive ? (
    <CoverGalleryRow
      cover={{ url: detail.coverMediaUrl, type: detail.coverMediaType }}
      gallery={heroGallery}
      activeIndex={coverIndex}
      onSelect={selectCoverIndex}
      palette={palette}
      variant="phone"
    />
  ) : null;
  // A tap on a photo page of the cover opens the viewer over the hero's pictures;
  // a tap on the video page does nothing.
  const handleHeroTap = (): void => {
    const request = heroPhotoViewerRequest(heroSequence, coverIndex);
    if (request !== null) setPhotoViewer(request);
  };
  const handleDayImagePress = (dayIndex: number, imageIndex: number): void => {
    const day = offeringData.days[dayIndex];
    if (day === undefined) return;
    const request = dayPhotoViewerRequest(day, imageIndex);
    if (request !== null) setPhotoViewer(request);
  };

  // META-ORCH-1174 — the shared body data + brand contract (one build), and the
  // bar/box buy-state (offeringState, computed above the early returns). The §10
  // box + the docked/floating bars all read offeringState — never diverge.
  const offeringBrand = buildConsumerTripOfferingBrand(detail);
  // #4111 Wave D (D6) — Follow + Message; Message opens the sheet with this
  // trip picked.
  const presentedByFollow = (
    <PresentedByFollowAndMessage
      brandId={detail.brandId}
      brandName={detail.brandName}
      brandSlug={brandSlug.length > 0 ? brandSlug : null}
      palette={palette}
      theme={theme}
      offering={{
        id: detail.tripId,
        title: detail.title,
        kind: "trip",
        startsAt: null,
        when: "upcoming",
      }}
    />
  );

  // META-ORCH-1174 device-rework #3 — derived float-pill visibility (the hooks
  // dockTopY/scrollY/viewportH + their setters are declared at the TOP of the
  // component, BEFORE the early returns, per the Rules of Hooks).
  const reserveBarClearance = 8;
  const REVEAL_MARGIN = 24;
  const floatingPillVisible =
    dockTopY === null || viewportH === 0
      ? true
      : dockTopY > scrollY + viewportH - REVEAL_MARGIN;

  // META-ORCH-1174 — the DOCKED reserve CTA (shared TripReserveBar variant="docked"),
  // rendered as the LAST scroll child by the shared body (flush, no void). It reads
  // offeringState; onPress → openCart (the gate-protected straight-to-cart flow).
  // The consumer threads its screen-level safeAreaBottom + the gorhom sheet
  // overshoot (≈63 at the 90% snap) so the floating pill clears the home indicator.
  const dockedReserve: ReactElement = (
    <TripReserveBar
      cta={offeringState.cta}
      palette={palette}
      theme={theme}
      kicker={offeringState.barKicker}
      fontFamily={boldFamily}
      onPress={openCart}
      splitCtas={offeringState.splitCtas}
      variant="docked"
      safeAreaBottom={insets.bottom}
      onDockLayout={handleDockLayout}
      testID="orch-1138-consumer-trip-reserve"
    />
  );

  const floatingReserve: ReactElement | null = floatingPillVisible ? (
    <TripReserveBar
      cta={offeringState.cta}
      palette={palette}
      theme={theme}
      kicker={offeringState.barKicker}
      fontFamily={boldFamily}
      onPress={openCart}
      splitCtas={offeringState.splitCtas}
      variant="floating"
      safeAreaBottom={insets.bottom}
      sheetBottomOvershoot={63}
      testID="orch-1138-consumer-trip-reserve"
    />
  ) : null;

  const showMute = detail.coverMediaType === "video" && coverPlaying;
  return renderSheetGroup(
    <>
      <BaseBottomSheet
        visible
        onClose={onBack}
        theme="dark"
        snapPoints={SHEET_SNAP_POINTS}
        initialIndex={SHEET_INITIAL_INDEX}
        scrollMode="view"
        hidesBottomNav
        accessibilityLabel={detail.title}
      >
        {/* (1) pinned cover — absolute sibling BEHIND the scroll (zIndex below
            the scrolling body). EventCoverMedia is gif/video/image-aware and
            renders the hue gradient when no cover (rule 9). */}
        {/* issue #868 — gallery mode: swipeable pager over [cover] ++ gallery
            (page 0 = the EXISTING cover node, UNCHANGED); nativeCover becomes
            pointerEvents:"auto". Empty ⇒ single cover, byte-identical. */}
        <View
          style={styles.nativeCover}
          pointerEvents="none"
        >
          {galleryActive ? (
            <CoverGalleryPager
              coverNode={coverMediaNode}
              gallery={heroGallery}
              activeIndex={coverIndex}
              onActiveIndexChange={setCoverIndex}
              dragX={coverDragX}
              heroAccessibilitySubject={detail.title}
              coverMediaAlt={detail.coverMediaAlt}
              coverMediaType={detail.coverMediaType}
            />
          ) : (
            coverMediaNode
          )}
          <View style={styles.coverScrim} pointerEvents="none" />
        </View>

        {/* (2) the gorhom scroll host — DIRECT child of <BaseBottomSheet>, flex:1,
            so it claims the bounded snap height and SCROLLS. The body slides up
            over the pinned cover via the opaque rounded seam + a cover-height
            spacer. zIndex above the cover, below chrome + reserve. */}
        <BottomSheetScrollView
          ref={detailScrollRef}
          style={styles.nativeScroll}
          contentContainerStyle={[
            styles.nativeScrollContent,
            { paddingBottom: reserveBarClearance },
          ]}
          showsVerticalScrollIndicator={false}
          // ORCH-1138 device-rework #3 — track scroll offset + viewport height so
          // the floating pill hides once the docked CTA (last child) scrolls in.
          onScroll={handleScroll}
          scrollEventThrottle={16}
          onLayout={handleScrollLayout}
          onContentSizeChange={handleContentSize}
          testID="orch-1138-consumer-trip-scroll"
        >
          {/* spacer holding the pinned-cover height (4:5). issue #4921 — the swipe
              lives HERE, in the scroll content (the layer on top of the sheet); the
              pinned cover behind it cannot receive a gesture. A vertical drag still
              moves the sheet. */}
          {galleryActive ? (
            <HeroSwipeSurface
              count={heroSequence.length}
              index={coverIndex}
              onIndexChange={setCoverIndex}
              dragX={coverDragX}
              onTap={handleHeroTap}
              accessibilityLabel={`${detail.title} photos`}
              style={styles.coverSpacer}
              onLayout={handleMotionSpacerLayout}
              testID="issue-4921-hero-swipe"
            />
          ) : (
            <View
              style={styles.coverSpacer}
              onLayout={handleMotionSpacerLayout}
            />
          )}
          <View
            style={[
              styles.nativeBody,
              { backgroundColor: palette.page, borderColor: palette.panelBorder },
            ]}
          >
            {/* issue #868 [cover-gallery] — the beneath-cover card row is the body's
                FIRST child. Null when the gallery is empty. */}
            {galleryRow}
            {/* META-ORCH-1174 Leg A — THE ONE shared TripOfferingBody (sections
                2→11) renders inside this gorhom scroll. The eyebrow+title render
                ONCE in the body's phone leadBlock; the DOCKED reserve CTA is passed
                as dockedReserve so it renders as the LAST body child (flush, no
                void). The §10 box + this docked bar read the SAME offeringState. */}
            <TripOfferingBody
              onDayImagePress={handleDayImagePress}
              addOns={tripAddOnsSlot}
              data={offeringData}
              brand={offeringBrand}
              palette={palette}
              theme={theme}
              presentedByFollow={presentedByFollow}
              presentedByFollowerCount={
                followerCountQuery.isError ? null : followerCountQuery.data
              }
              presentedByFollowerCountLoading={
                followerCountQuery.isPending && !followerCountQuery.isError
              }
              presentedByFollowerCountLabels={followerCountLabels}
              state={offeringState}
              callbacks={{
                onViewBrand: () => {
                  if (brandSlug.length > 0) {
                    router.push(`/b/${brandSlug}` as never);
                  }
                },
                onReserve: onReserveFromBody,
              }}
              variant="phone"
              paymentPlanChoice={paymentPlanChoice}
              onPaymentPlanChoiceChange={setPaymentPlanChoice}
              quantities={quantities}
              onChangeQuantity={handleChangeQuantity}
              planChoiceByTier={planChoiceByTier}
              onChangePlanChoice={handleChangePlanChoice}
              dockedReserve={dockedReserve}
              reduceMotion={reduceMotion}
              // ORCH-1339 — cross-entity social proof (server-gated payload).
              socialProof={socialProofQuery.data ?? null}
              // ORCH-1341 — cluster/link tap opens the guest-list sheet
              // (double-gated per SPEC §4.6; absent ⇒ inert, no dead tap).
              onSeeWhosGoing={
                socialProofQuery.data?.privateGuestList !== true &&
                (socialProofQuery.data?.goingCount ?? 0) > 0
                  ? handleSeeWhosGoing
                  : undefined
              }
              testID="meta-orch-1174-consumer-trip-body"
            />
          </View>
        </BottomSheetScrollView>

        {/* issue #1023 — the theme motion over the WHOLE screen (cover and
            details), as in the approved reference. Above the scroll, below the
            chrome; ignores touches; hidden from screen readers. It fades
            below the details sheet's top edge, which it follows as the page
            scrolls (motionSheetTop). */}
        <View
          style={styles.motionOverlay}
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          testID="issue-1023-motion-overlay"
        >
          <ThemeEntranceAnimation
            theme={theme}
            sessionKey={`trip:${detail.tripId}`}
            pauseButton="none"
            textZoneTop={motionSheetTop}
          />
        </View>

        {/* (3) chrome — #3281 the shared glass header, absolute above the
            cover, the scroll and the motion, padded by the safe-area top:
            frosted circles over the cover, a solid page-colour band with the
            title once it has scrolled away. The motion's pause control sits in
            its icon row. */}
        <OfferingPremiumHeader
          palette={palette}
          theme={theme}
          entranceAnimationKey={`trip:${detail.tripId}`}
          showMute={showMute}
          muted={muted}
          onClose={onBack}
          onShare={handleShare}
          onToggleMute={toggleMute}
          closeAccessibilityLabel="Close"
          solid={header.solid}
          title={detail.title}
          bandOpacity={header.bandOpacity}
          safeAreaTop={insets.top}
          testID="issue-3281-trip-header"
          chromeTestID="orch-1138-consumer-trip-chrome"
        />

        {/* (4) FLOATING reserve PILL — absolute sibling, JUST the button (no
            full-width bar bg), shown ONLY while the docked CTA (last scroll child)
            is off-screen. Hides once the docked button scrolls in → no double bar.
            NOT stickyFooter (would re-freeze the gorhom scroll). */}
        {floatingReserve}
      </BaseBottomSheet>

      {/* issue #4921 — a day photo (or a cover photo) opens full screen. Closing it
          resumes the cover video from the same frame. */}
      <ImageLightbox
        visible={photoViewer !== null}
        images={photoViewer?.images ?? []}
        initialIndex={photoViewer?.index ?? 0}
        title={photoViewer?.title ?? null}
        onClose={() => setPhotoViewer(null)}
      />

      {/* ORCH-1138: Reserve opens the cart DIRECTLY. Do NOT route trips through
          ExpandedBusinessEventSheet — that showed buyers a duplicate detail page
          (Seth, 2026-06-15). EBES stays for events/experiences only. Sibling
          BaseBottomSheet root in the same fragment so it overlays this sheet
          (feedback_rn_sub_sheet_must_render_inside_parent). The checkout request
          preserves the prior cart inputs (same lines/buyer and NO address /
          taxCalculationId; venue-sourced tax, ORCH-1025/1130). #3859 moves
          payment choice authority onto each line so mixed carts stay explicit. */}
      <TicketCartSheet
        visible={cartVisible}
        eventId={detail.tripId}
        tickets={ticketsQuery.data}
        intakeSchemasByTier={intakeSchemasQuery.data}
        fallbackCurrency={detail.currency ?? "USD"}
        initialTicketTypeId={initialTicketTypeId}
        // META-ORCH-1174 Leg B3 — when Reserve fired with a multi-package selection,
        // seed the cart with ALL selected lines (takes precedence over the single
        // initialTicketTypeId). The cart lands pre-populated + editable (the
        // confirmation step). Empty/undefined → single-tier seed (Leg-A behavior).
        initialQuantities={seededQuantities}
        initialAddOns={seededAddOns}
        extrasTickets={cartExtrasTickets}
        buyerName={explorerCheckoutContact.normalized.name}
        buyerEmail={explorerCheckoutContact.normalized.email}
        buyerPhone={explorerCheckoutContact.normalized.phone}
        buyerCountryCode={profile?.id === user?.id ? profile?.country : null}
        brandName={seed?.brandName ?? null}
        buyerUserId={user?.id ?? null}
        isSubmitting={checkoutInFlight}
        pendingPhase={checkoutPhase}
        terminalOutcome={checkoutTerminalOutcome}
        clearFloatingNav={false}
        // ORCH-1182 (supersedes ORCH-1130's qty-1 `dueTodayCents` scalar) — hand
        // the cart the per-tier plan data so IT sums the qty-scaled deposit over
        // its OWN live lines (qty 2 of a €500 / 25% tier = €250 today, not the
        // stale €125 unit deposit). When present the cart shows a "Total" + a
        // "Due today" line; empty (no-plan / pay-in-full) → single all-in line.
        planTiersByTicketId={planTiersByTicketId}
        // ORCH-1181 — per-package installment sub-line on each cart tile (parity
        // with business/web). Empty for events / no-plan / pay-in-full.
        installmentNoteByTicketId={installmentNoteByTicketId}
        onCancel={handleCartCancel}
        onTerminalRetry={() => setCheckoutTerminalOutcome(null)}
        onCheckout={handleCartCheckout}
      />

      <NativeCheckoutSentSheet
        buyerFirstName={sentTicket?.buyerFirstName ?? null}
        orderId={sentTicket?.orderId ?? null}
        onDone={() => setSentTicket(null)}
        visible={sentTicket !== null}
      />

      {/* ORCH-1341 — the "Who's going" guest-list sheet. Sibling root in the
          same fragment; wrapInRNModal z-stacks it above this INLINE detail
          sheet + the floating reserve pill (the ONLY RN-Modal window in this
          context — SPEC §2). Mounted UNCONDITIONALLY with `visible` driving it. */}
      <EventGuestListSheet
        visible={guestSheetVisible}
        onClose={handleGuestSheetClose}
        eventId={detail.tripId}
        goingCount={socialProofQuery.data?.goingCount ?? 0}
        // issue #3827 going-box — header "N going · X on the host's list".
        extraGuestCount={socialProofQuery.data?.extraGuestCount ?? 0}
        onOpenProfile={setGuestProfileUserId}
        gateKind="ticket"
        onSignIn={handleGuestSignIn}
        onAttendanceAction={handleGuestAttendanceAction}
        attendanceActionAvailable
      />

      {/* ORCH-1359 (d) — detail-local peer-profile overlay (D-B). The sheet
          closes BEFORE this mounts (close-before-navigate), so this is NOT a
          modal-over-modal — it renders in the detail tree, absolute-fill above
          the chrome (zIndex 100). Back clears it → the user is right back on
          this trip detail, never the home shell. */}
      {guestProfileUserId !== null ? (
        <View style={styles.guestProfileOverlay}>
          <ViewFriendProfileScreen
            userId={guestProfileUserId}
            // #1669: this overlay already carries the viewer's preference.
            accountPreferences={accountPreferences}
            onBack={() => setGuestProfileUserId(null)}
            onMessage={(userId) => {
              setGuestProfileUserId(null);
              if (hasOpenDirectMessageSink()) openDirectMessageInApp(userId);
            }}
          />
        </View>
      ) : null}
    </>,
  );
}

const SEAM = 28;

const styles = StyleSheet.create({
  // ORCH-1359 (d) — detail-local peer-profile overlay wrapper: absolute-fill
  // above the detail chrome (zIndex 100 > chrome 70), opaque so nothing bleeds.
  guestProfileOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 100,
    backgroundColor: "#ffffff",
  },
  // META-ORCH-1174 Leg A — the native Direction-A composition styles. The forked
  // body styles (leadBlock / metaChip / brand / route / day / band / payMock /
  // about) were RETIRED with the hand-mirrored body — the shared TripOfferingBody
  // owns those now. Only the surface scaffold (cover/scroll/chrome) + the loading
  // / error state styles remain here. Z-order: cover 1 < scroll 2 < reserve 6 <
  // chrome 70.
  nativeCover: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    aspectRatio: 4 / 5,
    zIndex: 1,
    overflow: "hidden",
    backgroundColor: "#000",
  },
  coverScrim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.22)",
  },
  nativeScroll: { zIndex: 2 },
  nativeScrollContent: { flexGrow: 1 },
  coverSpacer: { width: "100%", aspectRatio: 4 / 5 },
  // issue #1023 — full-screen motion: over the cover and the scroll (2), under
  // the floating Buy/Reserve bar (6+), the chrome (70) and overlays (100)
  motionOverlay: { ...StyleSheet.absoluteFillObject, zIndex: 5 },
  nativeBody: {
    zIndex: 2,
    marginTop: -SEAM,
    borderTopLeftRadius: SEAM,
    borderTopRightRadius: SEAM,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingTop: 24,
    paddingHorizontal: 20,
  },
  closeChrome: {
    position: "absolute",
    left: 12,
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.5)",
    zIndex: 10,
  },
  shareChrome: {
    position: "absolute",
    right: 12,
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.5)",
    zIndex: 10,
  },
  stateBody: {
    alignItems: "center",
    justifyContent: "center",
    paddingTop: 64,
    paddingHorizontal: 24,
    gap: 12,
  },
  stateTitle: { fontSize: 17, fontWeight: "600", color: "#FFFFFF", marginTop: 12 },
  retryBtn: {
    marginTop: 16,
    backgroundColor: "rgba(255,255,255,0.08)",
    borderRadius: 22,
    paddingVertical: 12,
    paddingHorizontal: 24,
  },
  retryText: { color: "#FFFFFF", fontSize: 15, fontWeight: "600" },
});
