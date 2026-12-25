/**
 * ConsumerExperienceDetailScreen — ORCH-1138 Leg 3 (consumer EXPERIENCE detail).
 *
 * The NEW foundation-based consumer experience detail. Replaces the deck's
 * ExpandedBusinessEventSheet (EBES) hop for the EXPERIENCE flow: the deck
 * experience card + the venue "experiences here" row now open THIS screen
 * directly (ExpandedCardModal repoints), and Reserve runs the ADAPTIVE
 * occurrence flow (ORCH-1072): >1 bookable → the ExperienceOccurrencePicker →
 * TicketCartSheet; ===1 → auto-select that occurrence → cart; 0 → cart with no
 * eventDateId. Checkout is byte-identical to the prior EBES experience path
 * (the eventDateId rides ONLY when a slot is selected).
 *
 * Structurally mirrors the SHIPPED ConsumerEventDetailScreen 1:1:
 *   - Body inside the shared `BaseBottomSheet` (scrollMode="view", hidesBottomNav,
 *     the SOLE gorhom consumer) with the gorhom `BottomSheetScrollView` as a
 *     DIRECT child (the LOAD-BEARING ORCH-1016/1043 scroll structure — never
 *     re-wrap; never mount ParallaxCoverShell as the sheet host).
 *   - The Direction-A native look is COMPOSED AROUND the scroll (pinned cover +
 *     OfferingChrome + float→dock ConsumerEventReserveBar).
 *   - Adds the EXPERIENCE-specific itinerary section (real authored stops) +
 *     vibe chips (when the card carries them) beneath the brand chip.
 *
 * Anon-read constraint (🔒 COMMS-0009): theme via useEventTheme(card) reads the
 * anon-safe business_public_events_view (NEVER `.from('brands')`). NO
 * `.from('brands')`. I-MOR-0827-PACKAGE-ISOLATION: no import from
 * mingla-business/src.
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
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import {
  boldFontFamily,
  buildOfferingHeroSequence,
  computeOfferingVariant,
  CoverGalleryPager,
  buildHeroMediaAccessibleLabel,
  CoverGalleryRow,
  createThemePalette,
  EventCoverMedia,
  ExperienceOfferingBody,
  heroGalleryItems,
  heroPhotoViewerRequest,
  isOpenDailyExperience,
  offeringSurfaceStyles,
  resolveOfferingCta,
  resolveTheme,
  stopPhotoViewerRequest,
  ThemeEntranceAnimation,
  TripReserveBar,
  type CtaState,
  type PhotoViewerRequest,
  type PublicEventProps,
  type PublicTicketProps,
} from "@mingla/offering-rendering";
import {
  OfferingChrome,
  useResponsiveLayout,
} from "@mingla/offering-rendering";
import {
  buildExperienceOfferingDataFromSeed,
  buildExperienceOfferingBrandFromSeed,
} from "../../hooks/useConsumerExperienceOfferingData";
import {
  useConsumerExperienceDetail,
  type ConsumerExperienceOccurrence,
} from "../../hooks/useConsumerExperienceDetail";
import { experienceSeatsLabel } from "@mingla/offering-rendering/experienceR3";
// #4969 — the ONE ended verdict (I-4969-ONE-ENDED-RULE), by deep specifier.
import {
  isOccurrenceBookable,
  nextOfferingEndDelayMs,
  offeringAcquisitionState,
  offeringTerminalEndAtUtc,
  offeringTerminalWindow,
  type OfferingCurrencyFacts,
} from "@mingla/offering-rendering/offeringCurrency";
import { OfferingEndedHeroVeil } from "@mingla/offering-rendering/OfferingEndedState";
import {
  eventAcquisitionNoticeCopy,
  type EventAcquisitionState,
} from "@mingla/offering-rendering/eventAcquisitionLifecycle";
import { ExperienceEndedBar } from "./ExperienceEndedBar";
import { openFindSimilarExperiences } from "./findSimilarExperiences";
import { checkoutRefusalMessage } from "../../components/expandedCard/cartAcquisitionRefusal";
import { color2FromColumn } from "@mingla/offering-rendering/themeResolver";

import { Icon } from "../../components/ui/Icon";
import { PresentedByFollowAndMessage } from "../../components/brandEnquiry/PresentedByFollowAndMessage";
import { LoyaltyOfferLine, loyaltyLineColors } from "../../components/loyalty/LoyaltyOfferLine";
import {
  BaseBottomSheet,
  BottomSheetScrollView,
} from "../../components/ui/BaseBottomSheet";
// ORCH-1341 [guest-list-sheet-consumer] — the "Who's going" roster sheet, the
// destination of the ORCH-1340 onSeeWhosGoing affordance on the experience body.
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
import {
  ExperienceOccurrencePicker,
  type ExperienceOccurrence,
} from "../../components/expandedCard/ExperienceOccurrencePicker";
import {
  ExperienceReservePicker,
  type ExperienceReserveSelection,
} from "../../components/expandedCard/ExperienceReservePicker";
// ORCH-1153 WS2 — open-daily detection is now the SHARED rule-based predicate
// isOpenDailyExperience (@mingla/offering-rendering), the single owner across all
// surfaces. The prior occurrence-density heuristic (utils/experienceOpenDaily
// isOpenDailyModel) is retired here (kept only for its Deno test + the unused
// medianConsecutiveGapMs export); it no longer drives the consumer picker.
// ORCH-1183 — the experience reserve bar is CONVERGED onto the shared
// <TripReserveBar> (the single-price reserve/floating bar; no split, no
// installments) — the SAME bar the buyer-web /exp/ route uses. The prior fork
// (ConsumerEventReserveBar) is retired from the experience screen.
import { useConsumerThemeFont } from "../../theme/useConsumerThemeFont";
import { usePublicEventTickets } from "../../hooks/usePublicEventTickets";
import { useBrandFollowerCount } from "../../hooks/useBrandFollowerCount";
import { useFollowerCountLabels } from "../../hooks/useFollowerCountLabels";
import { useEventTheme } from "../../hooks/useEventTheme";
import { useCoverPlaying } from "../../hooks/useCoverPlaying";
// issue #4921 (delta 2): the cover swipes through all media; stop photos open full screen.
import { HeroSwipeSurface } from "../../components/offering/HeroSwipeSurface";
import { ImageLightbox } from "../../components/ImageLightbox";
import { circleKeys, purchaseKeys, socialProofKeys } from "../../hooks/queryKeys";
// ORCH-1339 — cross-entity social proof (pg_public_social_proof, ORCH-1338).
import { fetchSocialProof } from "../../services/socialProofService";
import { postHogService } from "../../services/postHogService";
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
import { useAppStore } from "../../store/appStore";
import { runAfterClosingWindowsGone } from "../../store/nativeSurfaceStore";
import { currencyName, formatDisplayPrice } from "../../components/utils/formatters";
import { useTranslation } from "react-i18next";
// #1708 — the same two pieces the place sheet uses. Open-Meteo needs no key and
// no login; the travel figure is haversine and is labelled as an estimate.
import { weatherService, type WeatherData } from "../../services/weatherService";
import { onTheNightFacts } from "./onTheNight";
import { experienceBarKicker } from "./experienceBarKicker";
import { shareContent } from "../../services/contentShareAdapter";
import { useRecommendationsOptional } from "../../contexts/RecommendationsContext";
import { glass } from "../../constants/designSystem";
import { offeringCoverPlaceholder } from "../../utils/offeringCoverPlaceholder";
import {
  applyFreshExperienceOptions,
  ticketsWithPageAddOns,
} from "./freshExperienceOptions";
import {
  cartCountsAfterPicker,
  pagePartyCounts,
  pickerStartFromPage,
  type PagePartyCounts,
} from "./pagePartyCounts";
import type { BusinessEventCard } from "../../types/mergedDiscover";
import { CircleAlert } from "lucide-react-native";
import { AccentLucideIcon } from "@mingla/offering-rendering/LucideIcons";
import { themeFontFace } from "@mingla/offering-rendering/themeAccentStyle";
// #3281 — the glass header that turns solid once the cover scrolls away (deep
// paths, so the suites that mock the barrel stay untouched).
import { OfferingPremiumHeader } from "@mingla/offering-rendering/OfferingPremiumHeader";
import { usePremiumHeaderSolid } from "@mingla/offering-rendering/usePremiumHeaderSolid";
// issue #3281 S2 — each ticket/package/option's add-ons (flag-gated, off by default).
import {
  publicAddOnsPickSlot,
  type PageAddOnPicks,
} from "../../components/addOns/publicAddOnsSlot";

const ACCENT = "#FF6B35";

// ORCH-1157 Round-8 [cross-type time audit] — device-locale-aware per-stop time
// from an HH:MM[:SS] authored start_time (rule 9). PREVIOUSLY forced 12h AM/PM
// ("7:00 PM") regardless of the device clock — a 24h-clock device still saw
// "7:00 PM". Now matches the RSVP doors treatment: device on 12h → "7:00 PM",
// device on 24h → "19:00", always carrying minutes. The `locale` param exists
// ONLY so tests can pin a clock (undefined → device locale on Hermes / OS locale
// on buyer web). Real-data-only: malformed / out-of-range → null (never fabricate).
const formatStartTime = (
  raw: string | null | undefined,
  locale?: string,
): string | null => {
  if (typeof raw !== "string" || raw.length === 0) return null;
  const m = raw.match(/^(\d{1,2}):(\d{2})/);
  if (m === null) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min)) return null;
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  try {
    // Decide the device 12h/24h clock the same way the RSVP doors helper does.
    const is24h =
      new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions()
        .hour12 === false;
    // Synthetic local instant at the authored clock time; no tz shift applied so
    // the displayed HH:MM equals the authored clock value (these are wall-clock
    // stop times, not tz-bearing instants).
    const d = new Date(2000, 0, 1, h, min, 0);
    if (Number.isNaN(d.getTime())) return null;
    return new Intl.DateTimeFormat(locale, {
      hour: is24h ? "2-digit" : "numeric",
      minute: "2-digit",
    })
      .format(d)
      .replace(/\bam\b/i, "AM")
      .replace(/\bpm\b/i, "PM");
  } catch {
    return null;
  }
};

const SHEET_SNAP_POINTS = glass.bottomSheet.snapPoints as unknown as (
  | string
  | number
)[];
const SHEET_INITIAL_INDEX = 1; // open at the 90% snap (full view)

interface ConsumerExperienceDetailScreenProps {
  /** The deck/venue card seed. null on a cold deep-link (capped, mirror event). */
  seed?: BusinessEventCard | null;
  /**
   * ORCH-1342 (SPEC §4.8) — the OneLink deferred-funnel landing. Exactly
   * 'guest-list' (route-validated) auto-opens the ORCH-1341 guest-list sheet
   * ONCE after the page settles, iff the guest list is public and non-empty.
   */
  landing?: "guest-list";
  onBack: () => void;
  tabBarAware?: boolean;
}

// Build the PublicEventProps the SHARED CTA machine reads (variant/CTA only).
// #4969: `acquisitionState` comes from the shared verdict (dates' END + fresh
// status), never a hard-coded "published, not ended".
const cardToPublicEvent = (
  card: BusinessEventCard,
  tickets: PublicTicketProps[],
  acquisitionState: EventAcquisitionState | undefined,
): PublicEventProps => ({
  id: card.eventId,
  name: card.title,
  brandId: card.brandId,
  brandSlug: card.brandSlug,
  eventSlug: card.eventSlug,
  description: card.description ?? "",
  dateLine: "",
  dateSubline: null,
  datesList: [],
  status: "published",
  endedAt: null,
  ...(acquisitionState !== undefined ? { acquisitionState } : {}),
  format: card.format,
  venueName: card.venueName,
  address: card.address,
  hideAddressUntilTicket: card.hideAddressUntilTicket,
  coverHue: card.coverHue,
  coverMediaUrl: card.coverMediaUrl,
  coverMediaType:
    card.coverMediaType === "image" ||
    card.coverMediaType === "video" ||
    card.coverMediaType === "gif"
      ? card.coverMediaType
      : null,
  coverCredit: null,
  tickets,
  currency: card.currency,
  // ORCH-1157 [rsvp-public-redesign] — PublicEventProps now requires partyTypes
  // (default-safe). The experience CTA machine reads only variant/CTA, not chips,
  // so this is inert here; passed through for one consistent shape.
  partyTypes: card.partyTypes ?? [],
});

export default function ConsumerExperienceDetailScreen({
  seed = null,
  landing,
  onBack,
  tabBarAware = true,
}: ConsumerExperienceDetailScreenProps): React.ReactElement {
  void tabBarAware;
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const queryClient = useQueryClient();
  const user = useAppStore((s) => s.user);
  // #1708 — the viewer's resolved position. Absent (permission denied, or the
  // public web page) → no travel row at all, which is the honest outcome.
  // #4630 (retest D-1): /exp/{brand}/{slug} is a root stack screen OUTSIDE the
  // RecommendationsProvider (it wraps app/index.tsx only), so the strict hook
  // threw on every open since #1709. The optional hook returns null there; no
  // provider means no position: no travel row, as with a denied permission.
  const viewerLocation = useRecommendationsOptional()?.userLocation ?? null;
  const profile = useAppStore((s) => s.profile);
  const { t, i18n } = useTranslation(["cards"]);
  const explorerCheckoutContact = resolveExplorerCheckoutContact({
    authUserId: user?.id,
    authEmail: user?.email,
    profileId: profile?.id,
    profileDisplayName: profile?.display_name,
    profilePhone: profile?.phone,
    profileCountry: profile?.country,
  });

  const [cartVisible, setCartVisible] = useState<boolean>(false);
  const [initialTicketTypeId, setInitialTicketTypeId] = useState<string | null>(
    null,
  );
  const [checkoutInFlight, setCheckoutInFlight] = useState<boolean>(false);
  // issue #2265 — what the in-flight checkout is doing, driven by the flow's
  // `onPhase` callback and rendered by the cart sheet's CTA.
  const [checkoutPhase, setCheckoutPhase] = useState<NativeCheckoutPhase | null>(
    null,
  );
  const [checkoutTerminalOutcome, setCheckoutTerminalOutcome] =
    useState<NativeCheckoutOutcome | null>(null);
  const terminalSuccessCloseRef = useRef<(() => void) | null>(null);
  const [sentTicket, setSentTicket] = useState<{ buyerFirstName: string | null; orderId?: string } | null>(null);
  const [muted, setMuted] = useState<boolean>(true);
  // #4921: the sound circle shows only while the cover video is really playing.
  const [coverPlaying, handleCoverPlayingChange] = useCoverPlaying();
  // issue #868 [cover-gallery], M.1b — single owner of the shown hero item (shared
  // by the cover pager + the row). Before the early-returns to preserve hook order.
  const [coverIndex, setCoverIndex] = useState<number>(0);
  // issue #4921: the live finger drag of the cover swipe (written by HeroSwipeSurface, drawn by the pager).
  const coverDragX = useRef(new Animated.Value(0)).current;
  // issue #4921: the full-screen photo viewer (null = closed). While it is open the
  // cover video is paused.
  const [photoViewer, setPhotoViewer] = useState<PhotoViewerRequest | null>(null);

  // ORCH-1341 — "Who's going" guest-list sheet visibility (declared before the
  // loading/error early returns per the Rules of Hooks).
  const [guestSheetVisible, setGuestSheetVisible] = useState<boolean>(false);
  // ORCH-1359 (d) — the guest whose profile is open as a detail-local overlay
  // (null ⇒ none). Set by the sheet's onOpenProfile (named-name tap); cleared
  // by the overlay's Back → returns to THIS experience detail, never the shell.
  const [guestProfileUserId, setGuestProfileUserId] = useState<string | null>(
    null,
  );
  const handleSeeWhosGoing = useCallback(
    (): void => {
      postHogService.capture("guest_list_gate_opened", {
        surface: "experience_detail",
      });
      setGuestSheetVisible(true);
    },
    [],
  );
  const handleGuestSheetClose = useCallback(
    (): void => setGuestSheetVisible(false),
    [],
  );

  // ORCH-1072 adaptive occurrence state (ported from EBES).
  const [occurrencePickerVisible, setOccurrencePickerVisible] =
    useState<boolean>(false);
  // ORCH-1138 rework (§4.C.6) — the open-daily restaurant picker (date → time →
  // party-size). Distinct from the flat ORCH-1072 slot picker.
  const [reservePickerVisible, setReservePickerVisible] =
    useState<boolean>(false);
  const [selectedEventDateId, setSelectedEventDateId] = useState<string | null>(
    null,
  );
  const [selectedBookedStartAt, setSelectedBookedStartAt] = useState<
    string | null
  >(null);
  const [selectedBookedEndAt, setSelectedBookedEndAt] = useState<string | null>(
    null,
  );
  const [selectedPartySize, setSelectedPartySize] = useState<number | null>(
    null,
  );
  const [selectedQuantity, setSelectedQuantity] = useState<number>(1);
  // issue #3281 — counts per option and the add-ons picked under each, set
  // on the page; Reserve opens the cart with them (frozen per opening).
  const [optionQuantities, setOptionQuantities] = useState<Record<string, number>>({});
  const [addOnPicks, setAddOnPicks] = useState<PageAddOnPicks>({});
  const [seededQuantities, setSeededQuantities] = useState<Record<string, number> | undefined>(undefined);
  const [seededAddOns, setSeededAddOns] = useState<PageAddOnPicks | undefined>(undefined);
  // issue #3281 — an open-daily experience keeps the page's counts for its
  // picker: the picker opens on them and the cart keeps them (pagePartyCounts).
  const [openDailyPageCounts, setOpenDailyPageCounts] = useState<Record<string, number> | undefined>(undefined);
  const pagePartyRef = useRef<{
    counts: PagePartyCounts | undefined;
    start: { optionId: string; party: number } | undefined;
  }>({ counts: undefined, start: undefined });
  const experienceAddOnsSlot = useMemo(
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
        quantityOf: (ticketId) => optionQuantities[ticketId] ?? 0,
        onQuantityChange: (ticketId, next) =>
          setOptionQuantities((prev) => {
            const out = { ...prev };
            if (next <= 0) delete out[ticketId];
            else out[ticketId] = next;
            return out;
          }),
      }),
    [addOnPicks, optionQuantities],
  );

  // float→dock CTA visibility tracking (mirror the event screen 1:1).
  const [dockTopY, setDockTopY] = useState<number | null>(null);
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

  const eventId = seed?.eventId ?? null;
  const ticketsQuery = usePublicEventTickets(eventId);
  const themeQuery = useEventTheme(seed);
  const runNativeCheckout = useNativeCheckoutFlow();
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
    eventId,
    recheckWhen: cartVisible,
    onRecovered: handleRecoveredCheckout,
  });
  // ORCH-1339 — cross-entity social proof, keyed by the experience's event id.
  // Error/missing → data stays undefined → the momentum unit is omitted and
  // the page renders exactly as today.
  const socialProofQuery = useQuery({
    queryKey: socialProofKeys.summary(eventId ?? ""),
    enabled: eventId !== null,
    staleTime: 60 * 1000,
    queryFn: () => fetchSocialProof(eventId as string),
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
      surface: "experience_detail",
    });
  }, [socialProofQuery.data]);

  // ORCH-1342 (SPEC §4.8) — landing auto-open: same one-shot contract as
  // ConsumerEventDetailScreen, against THIS screen's data sources (the route-
  // synthesized seed + socialProof). Fires the SAME handler the card's
  // onSeeWhosGoing invokes; opens ONLY under the affordance conditions (D9/D2
  // — settled socialProof, privateGuestList false, goingCount > 0; T-A4/T-A5);
  // the ref flips on ANY terminal outcome so the sheet never pops on refetch.
  const landingHandledRef = useRef<boolean>(false);
  useEffect(() => {
    if (landing !== "guest-list" || landingHandledRef.current) return;
    if (seed === null) return; // the /exp/ route resolves the seed by slug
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
    seed,
    socialProofQuery.isSuccess,
    socialProofQuery.isError,
    socialProofQuery.data,
    handleSeeWhosGoing,
  ]);

  // ORCH-1187 FIX-3(a) (Seth device, open-daily misclassified as fixed-slot): the
  // deck SEED can be STALE — it may lack isRecurring/recurrenceRule and carry
  // already-ENDED occurrences (the cached deck supply). That made an open-daily
  // restaurant render "{N} upcoming dates" with a PAST "Next", and beginBooking
  // skipped the day→time→party wizard. We re-fetch FRESH detail by slug via the
  // SAME canonical anon RPC the cold /exp/ route + buyer-web use
  // (pg_public_experience_by_slug), keyed on the seed's brandSlug+experienceSlug,
  // and PREFER the fresh isRecurring/recurrence + occurrences below. The seed
  // still drives the instant first paint (no blank flash); fresh values override
  // when they arrive. Mirrors ConsumerTripDetailScreen's useConsumerTripDetail.
  const freshDetailQuery = useConsumerExperienceDetail(
    seed?.brandSlug ?? null,
    seed?.eventSlug ?? null,
  );
  const freshDetail = freshDetailQuery.detail;
  const followerCountQuery = useBrandFollowerCount(
    freshDetail?.brandId ?? seed?.brandId ?? null,
  );
  const followerCountLabels = useFollowerCountLabels();

  // ORCH-1138 rework (§4.C.5) — the seed's anon-safe brandTheme (COMMS-0009) is
  // the SYNCHRONOUS fallback so the page renders themed immediately and never
  // flashes the default palette before useEventTheme settles. resolveTheme reads
  // {color, font, animation} from the brand input + {*_override} as the override.
  const seedTheme = useMemo(() => {
    const bt = seed?.brandTheme ?? null;
    if (bt === null) return resolveTheme(null, null);
    // issue #1023 — the gradient's second stop only when its first stop is
    // this level's colour (a gradient is one unit).
    return resolveTheme(
      {
        color: bt.color ?? undefined,
        color2: color2FromColumn(bt.color, bt.gradient),
        font: bt.font ?? undefined,
        animation: bt.animation ?? undefined,
      },
      {
        color: bt.color_override ?? undefined,
        color2: color2FromColumn(bt.color_override, bt.gradient_override),
        font: bt.font_override ?? undefined,
        animation: bt.animation_override ?? undefined,
      },
    );
  }, [seed?.brandTheme]);
  const theme = themeQuery.data ?? seedTheme;
  const palette = useMemo(() => createThemePalette(theme), [theme]);
  const surface = useMemo(() => offeringSurfaceStyles(palette), [palette]);
  const boldFamily = boldFontFamily(theme);
  const boldFace = themeFontFace(boldFamily);
  useConsumerThemeFont(theme.fontFamilyValue);
  useConsumerThemeFont(boldFamily);

  const { isDesktop } = useResponsiveLayout();
  void isDesktop;

  const toggleMute = useCallback(() => setMuted((m) => !m), []);

  // ORCH-1155 [public-brand-page] — brand chip "View" opens /b/{brandSlug}.
  const handleViewBrand = useCallback((): void => {
    if (typeof seed?.brandSlug === "string" && seed.brandSlug.length > 0) {
      router.push(`/b/${seed.brandSlug}` as never);
    }
  }, [router, seed?.brandSlug]);

  const handleShare = useCallback((): void => {
    const slug = seed?.brandSlug;
    const evSlug = seed?.eventSlug;
    if (slug !== undefined && evSlug !== undefined) {
      void shareContent("experience", { brandSlug:slug, eventSlug:evSlug });
    }
  }, [seed?.brandSlug, seed?.eventSlug]);

  const tickets = ticketsQuery.data ?? [];

  // ORCH-1072 — the experience's bookable upcoming occurrences. Sold-out ones
  // (remaining === 0) are excluded from the auto-select / single-occurrence
  // logic but still shown disabled in the picker.
  //
  // ORCH-1187 FIX-3(a)/FIX-4(a): PREFER the FRESH by-slug RPC occurrences over
  // the (possibly stale) deck seed once they arrive, and FILTER any occurrence
  // whose endAt has already passed (endAt > now) — mirroring the server's
  // `event_dates` end_at filter — so the reserve picker only ever offers live,
  // future, bookable slots and the cart never submits an eventDateId that the
  // server will 422 as occurrence_not_available. The seed still drives the first
  // paint (instant, no blank flash) until the fresh fetch resolves.
  // #4969 (items 6 + 7) — the shared ended verdict. Fresh detail (every date,
  // fresh status) is authoritative once it lands; until then the seed's dates
  // are a snapshot (a recurring snapshot is never ended from dates alone).
  const [endingClockMs, setEndingClockMs] = useState<number>(() => Date.now());
  const currencyFacts: { facts: OfferingCurrencyFacts; source: "fresh" | "snapshot" } | null =
    useMemo(() => {
      if (freshDetail !== null) {
        return {
          source: "fresh",
          facts: {
            status: freshDetail.status,
            isRecurring: freshDetail.isRecurring,
            occurrences: freshDetail.occurrences.map((o) => ({
              id: o.eventDateId,
              startAt: o.startAt,
              endAt: o.endAt,
            })),
          },
        };
      }
      if (seed === null) return null;
      return {
        source: "snapshot",
        facts: {
          isRecurring: seed.isRecurring === true,
          masterDateUtc: seed.masterDateUtc,
          masterEndAtUtc: seed.masterEndAtUtc ?? null,
          nextStartAtUtc: seed.nextStartAtUtc ?? null,
          nextEndAtUtc: seed.nextEndAtUtc ?? null,
          upcomingOccurrences: (seed.upcomingOccurrences ?? []).map((o) => ({
            id: o.eventDateId,
            startAt: o.startAt,
            endAt: o.endAt,
          })),
        },
      };
    }, [freshDetail, seed]);
  const acquisitionState: EventAcquisitionState | null = useMemo(
    () =>
      currencyFacts === null
        ? null
        : offeringAcquisitionState(currencyFacts.facts, endingClockMs, currencyFacts.source),
    [currencyFacts, endingClockMs],
  );
  const isEnded = acquisitionState?.kind === "ended";
  // Re-check exactly when the last date ends while the page is open.
  useEffect(() => {
    if (currencyFacts === null || isEnded) return;
    const delay = nextOfferingEndDelayMs([currencyFacts.facts], Date.now());
    if (delay === null) return;
    const timer = setTimeout(() => setEndingClockMs(Date.now()), delay + 50);
    return () => clearTimeout(timer);
  }, [currencyFacts, isEnded]);
  const endedAtLine: string | null = useMemo(() => {
    if (!isEnded || currencyFacts === null) return null;
    const endIso = offeringTerminalEndAtUtc(currencyFacts.facts);
    if (endIso === null) return null;
    try {
      return new Intl.DateTimeFormat(i18n.language, {
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
        timeZone: freshDetail?.timezone ?? seed?.timezone ?? undefined,
      }).format(new Date(endIso));
    } catch {
      return null;
    }
  }, [isEnded, currencyFacts, i18n.language, freshDetail?.timezone, seed?.timezone]);
  // #4969 (design E) — the ended date row: "Fri 18 Dec · 8:45 – 9:45 PM" (last date).
  const endedWhenLine: string | null = useMemo(() => {
    if (!isEnded || currencyFacts === null) return null;
    const window = offeringTerminalWindow(currencyFacts.facts);
    if (window === null) return null;
    const timeZone = freshDetail?.timezone ?? seed?.timezone ?? undefined;
    try {
      const day = new Intl.DateTimeFormat(i18n.language, {
        weekday: "short",
        day: "numeric",
        month: "short",
        timeZone,
      }).format(new Date(window.endAtUtc));
      const time = new Intl.DateTimeFormat(i18n.language, {
        hour: "numeric",
        minute: "2-digit",
        timeZone,
      });
      const startMs = Date.parse(window.startAtUtc);
      const endMs = Date.parse(window.endAtUtc);
      const end = time.format(new Date(endMs));
      return endMs - startMs > 60_000
        ? `${day} · ${time.format(new Date(startMs))} – ${end}`
        : `${day} · ${end}`;
    } catch {
      return null;
    }
  }, [isEnded, currencyFacts, i18n.language, freshDetail?.timezone, seed?.timezone]);

  const occurrences: ExperienceOccurrence[] = useMemo(() => {
    const fresh: ConsumerExperienceOccurrence[] | null =
      freshDetail !== null ? freshDetail.occurrences : null;
    const raw: ExperienceOccurrence[] =
      fresh !== null
        ? fresh.map((o) => ({
            eventDateId: o.eventDateId,
            startAt: o.startAt,
            endAt: o.endAt,
            capacity: null,
            sold: 0,
            remaining: o.remaining,
          }))
        : Array.isArray(seed?.upcomingOccurrences)
          ? seed.upcomingOccurrences
          : [];
    // #4969: one bookability rule (END-based, the server's rule) from the
    // shared adapter; `endingClockMs` re-runs this when a date ends on screen.
    return raw.filter((o) => isOccurrenceBookable(o, endingClockMs));
  }, [freshDetail, seed?.upcomingOccurrences, endingClockMs]);
  const bookableOccurrences = useMemo(
    () => occurrences.filter((o) => o.remaining === null || o.remaining > 0),
    [occurrences],
  );
  // ORCH-1153 WS2 — open-daily (restaurant) vs flat slots, from the SHARED
  // rule-based detector (same owner the buyer-web /exp/ page uses) so the SAME
  // experience classifies IDENTICALLY across surfaces.
  //
  // ORCH-1187 FIX-3(a): PREFER the FRESH by-slug RPC's isRecurring/recurrenceRule
  // over the deck seed (which can be stale / lack the recurrence fields →
  // misclassified an open-daily restaurant as fixed-slot). The seed's fields are
  // the synchronous fallback until the fresh fetch lands. undefined on both (cold
  // payload) → false → flat slot list (safe default, no fabrication).
  const openDaily = useMemo(
    () =>
      isOpenDailyExperience(
        freshDetail !== null
          ? {
              isRecurring: freshDetail.isRecurring,
              recurrenceRule: freshDetail.recurrenceRule,
            }
          : {
              isRecurring: seed?.isRecurring === true,
              recurrenceRule: seed?.recurrenceRule ?? null,
            },
      ),
    [
      freshDetail,
      seed?.isRecurring,
      seed?.recurrenceRule,
    ],
  );
  // The event-level remaining caps the open-daily party stepper (soonest slot).
  const eventRemaining = useMemo<number | null>(() => {
    const first = bookableOccurrences[0] ?? occurrences[0];
    return first?.remaining ?? null;
  }, [bookableOccurrences, occurrences]);

  // The SINGLE buy-state (resolveOfferingCta — one owner).
  const offeringCta: CtaState = useMemo(() => {
    if (seed === null) {
      return {
        kind: "unavailable",
        title: "Open from the app",
        subline: null,
        tappable: false,
      };
    }
    // #4969: only a DEFINITE ended/cancelled is forwarded (absence of dates is
    // not an ending — the forwardableAcquisitionState principle).
    const publicEvent = cardToPublicEvent(
      seed,
      tickets,
      acquisitionState !== null &&
        (acquisitionState.kind === "ended" || acquisitionState.kind === "cancelled")
        ? acquisitionState
        : undefined,
    );
    return resolveOfferingCta({
      variant: computeOfferingVariant(publicEvent, false),
      bookable: true,
      tickets,
      currency: seed.currency,
      // ORCH-1153 WS2 (I-PROPOSED-1153-RESERVE-VERB) — experiences read "Reserve"
      // on EVERY surface (paid + free), matching buyer-web/business. Without
      // these the consumer rendered the generic "Buy ticket" / "Get free ticket".
      buyVerb: "Reserve",
      freeVerb: "Reserve",
      // issue #3281 — the lowest paid option, never "From Free" beside paid.
      paidFloor: true,
    });
  }, [seed, tickets, acquisitionState]);

  // Reserve seeds the sellable tier + runs the adaptive occurrence step
  // (ORCH-1072 beginBooking, ported from EBES).
  const beginBooking = useCallback((): void => {
    // #4969: an ended experience never opens the cart (the bar is not even a
    // button then; this guards every other caller, e.g. the guest sheet).
    if (isEnded) return;
    if (tickets.length === 0) return;
    // issue #3281 — the page's counts seed every chosen option (an open-daily
    // party is chosen in its wizard instead); the add-ons ride either way.
    const pageSeed: Record<string, number> = {};
    for (const id of Object.keys(optionQuantities)) {
      if ((optionQuantities[id] ?? 0) > 0) pageSeed[id] = optionQuantities[id];
    }
    setSeededQuantities(!openDaily && Object.keys(pageSeed).length > 0 ? pageSeed : undefined);
    setOpenDailyPageCounts(openDaily && Object.keys(pageSeed).length > 0 ? pageSeed : undefined);
    setSeededAddOns(addOnPicks);
    const sellable =
      tickets.find(
        (t) =>
          t.visibility !== "hidden" &&
          t.availableAt !== "door" &&
          (t.isUnlimited || (t.capacity ?? 0) > 0),
      ) ??
      tickets.find((t) => t.visibility !== "hidden") ??
      tickets[0];
    if (sellable === undefined) return;
    setInitialTicketTypeId(sellable.id);
    setSelectedQuantity(1);
    // ORCH-1187 FIX-3(b): branch on openDaily FIRST. An open-daily (restaurant)
    // experience ALWAYS opens the 3-step day→time→party wizard, matching the
    // business/web rule `usesPicker = openDaily || bookable.length > 1`. Without
    // this, an open-daily experience with a single materialized occurrence fell
    // through to the auto-select-and-cart path and never showed the wizard.
    if (openDaily) {
      setSelectedEventDateId(null);
      setReservePickerVisible(true);
      return;
    }
    if (bookableOccurrences.length > 1) {
      setSelectedEventDateId(null);
      // ORCH-1138 rework — discrete recurring/multi → the flat slot list.
      setOccurrencePickerVisible(true);
      return;
    }
    // #4969 (RC-2): the cart NEVER opens without a date. Zero bookable dates
    // means every date has ended (the ended state shows) or every date is full
    // (the sold-out word shows) — tell the guest which, never a dead cart.
    if (bookableOccurrences.length === 0) {
      toastManager.info(
        occurrences.length > 0
          ? t("cards:experienceEnded.allFull", { defaultValue: "Every date is full right now." })
          : t("cards:experienceEnded.noDates", { defaultValue: "No dates are open right now." }),
      );
      return;
    }
    setSelectedEventDateId(bookableOccurrences[0].eventDateId);
    setCartVisible(true);
  }, [isEnded, tickets, bookableOccurrences, occurrences, openDaily, optionQuantities, addOnPicks, t]);
  const handleGuestSignIn = useCallback((): void => {
    setGuestSheetVisible(false);
    // #4832 (I-4832-NO-NAVIGATE-UNDER-CLOSING-WINDOW): replacing the route
    // unmounts this screen; do it once the guest sheet's window has gone.
    runAfterClosingWindowsGone(() => router.replace("/"));
  }, [router]);
  const handleGuestAttendanceAction = useCallback((): void => {
    setGuestSheetVisible(false);
    requestAnimationFrame(() => beginBooking());
  }, [beginBooking]);

  const handleOccurrenceSelect = useCallback((eventDateId: string): void => {
    setSelectedEventDateId(eventDateId);
    setSelectedBookedStartAt(null);
    setSelectedBookedEndAt(null);
    setSelectedPartySize(null);
    setSelectedQuantity(1);
    // sheet-handoff-ok: the date picker and the cart are both inline BaseBottomSheets (no native window to wait for)
    setOccurrencePickerVisible(false);
    setCartVisible(true);
  }, []);
  const handleOccurrenceCancel = useCallback((): void => {
    setOccurrencePickerVisible(false);
  }, []);

  // ORCH-1138 rework (§4.C.6) — the open-daily picker confirms with the chosen
  // occurrence + party size; party-size = cart quantity (I-1), NO new line item.
  const handleReserveConfirm = useCallback(
    (sel: ExperienceReserveSelection): void => {
      setSelectedEventDateId(sel.eventDateId);
      setSelectedBookedStartAt(
        typeof sel.startAt === "string" && sel.startAt.length > 0
          ? sel.startAt
          : null,
      );
      setSelectedBookedEndAt(
        typeof sel.bookedEndAt === "string" && sel.bookedEndAt.length > 0
          ? sel.bookedEndAt
          : null,
      );
      setSelectedPartySize(
        typeof sel.partySize === "number" &&
          Number.isFinite(sel.partySize) &&
          sel.partySize >= 1
          ? Math.floor(sel.partySize)
          : null,
      );
      if (
        typeof sel.ticketTypeId === "string" &&
        sel.ticketTypeId.length > 0
      ) {
        setInitialTicketTypeId(sel.ticketTypeId);
      }
      setSelectedQuantity(sel.quantity >= 1 ? Math.floor(sel.quantity) : 1);
      // issue #3281 — the page's per-option counts stand unless the buyer
      // changed the option or the party in the picker.
      setSeededQuantities(
        cartCountsAfterPicker(pagePartyRef.current.counts, pagePartyRef.current.start, {
          ticketTypeId: sel.ticketTypeId,
          partySize: sel.partySize,
        }),
      );
      // sheet-handoff-ok: the reserve picker and the cart are both inline BaseBottomSheets (no native window to wait for)
      setReservePickerVisible(false);
      setCartVisible(true);
    },
    [],
  );
  const handleReserveCancel = useCallback((): void => {
    setReservePickerVisible(false);
  }, []);

  // handleBuy — same byte-identical runNativeCheckout request as the EBES
  // experience path: NO address, NO taxCalculationId, NO paymentPlanChoice;
  // the eventDateId rides ONLY when a slot is selected.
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
      if (seed === null) return { outcome: "canceled" };
      if (user === null) {
        toastManager.show("Please sign in to reserve.", "warning");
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
          eventId: seed.eventId,
          lines: payload.lines,
          discountCode: payload.discountCode,
          quoteDigest: payload.quoteDigest,
          quoteListDigest: payload.quoteListDigest,
          acceptedTotalCents: payload.totalCents,
          buyer: {
            ...payload.buyer,
            marketingOptIn: payload.marketingOptIn,
          },
          // ORCH-1244 (Apple 4.9) — the on-screen experience title becomes the
          // Apple Pay summary line label (not the bare merchant name "Mingla").
          displayTitle: seed.title,
          ...(payload.intakeFormData.length > 0
            ? { intakeFormData: payload.intakeFormData }
            : {}),
          // #4541 R2.10 — the host's questions: marker and answers.
          ...(payload.brandFormStep === 1 ? { brandFormStep: 1 as const } : {}),
          ...(payload.brandForm !== undefined ? { brandForm: payload.brandForm } : {}),
          // ORCH-1072 — thread the chosen occurrence; omitted on the null path →
          // request byte-identical to a one-off / no-date experience.
          ...(selectedEventDateId !== null
            ? { eventDateId: selectedEventDateId }
            : {}),
          ...(selectedBookedStartAt !== null
            ? { bookedStartAt: selectedBookedStartAt }
            : {}),
          ...(selectedBookedEndAt !== null
            ? { bookedEndAt: selectedBookedEndAt }
            : {}),
          ...(selectedPartySize !== null
            ? { partySize: selectedPartySize }
            : {}),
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
            eventId: seed.eventId,
            totalCents: payload.totalCents,
            currency: seed.currency,
            provider: result.provider,
            recovered: false,
            claimSession,
          });
        }
        void Haptics.notificationAsync(
          Haptics.NotificationFeedbackType.Success,
        );
        // issue #2265 — `onBack()` MOVED to handleCartCheckout, so navigation
        // happens strictly AFTER the sheet is dismissed. Navigating out from
        // under a still-visible sheet is the failure mode this ordering exists
        // to prevent (SC-11).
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
        // The server has not finalized an order yet; the durable recovery
        // panel owns the state and prevents another provider attempt.
      } else if (result.outcome === "canceled" || result.outcome === "review") {
        // Silent: user dismissed PaymentSheet.
      } else {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        // ORCH-1187 FIX-4(b): the server rejects an occurrence whose end_at has
        // already passed (or that no longer belongs to the event) with a 422
        // carrying error="occurrence_not_available" / "occurrence_not_found".
        // Re-open the reserve picker so the buyer immediately picks another
        // (live) slot — never the generic "Payment failed." dead-end. The happy
        // path is unchanged.
        //
        // issue #2229: this used to sniff the RAW TOKEN out of the toast copy.
        // result.message is now mapped buyer copy and no longer carries the
        // token, so the branch reads result.token — the same fact, from the
        // field that actually carries it. The tokens stay named HERE, at the
        // branch, because this is a behavioural decision (re-open the picker),
        // not a copy decision.
        const isStaleOccurrence =
          result.token === "occurrence_not_available" ||
          result.token === "occurrence_not_found";
        if (isStaleOccurrence) {
          // ORCH-1187's sentence, plus the #2188 money clause every buyer-facing
          // checkout string must carry.
          toastManager.show(
            "That time just passed — pick another. You have not been charged.",
            "warning",
          );
          // Drop the stale selection + invalidate the fresh detail so the picker
          // re-materializes with live, future slots, then re-open the right one.
          setSelectedEventDateId(null);
          setSelectedBookedStartAt(null);
          freshDetailQuery.refetch();
          if (openDaily) {
            setReservePickerVisible(true);
          } else {
            setOccurrencePickerVisible(true);
          }
        } else if (result.token === "event_no_active_dates") {
          // #4969: every date has ended since the page opened. Say so (not
          // "Payment failed") and re-read, so the page flips to its ended state.
          toastManager.show(checkoutRefusalMessage(result.token, result.message), "warning");
          freshDetailQuery.refetch();
        } else {
          toastManager.show(checkoutRefusalMessage(result.token, result.message), "error");
        }
      }
      return result;
    },
    [
      checkoutInFlight,
      seed,
      user,
      runNativeCheckout,
      selectedEventDateId,
      selectedBookedStartAt,
      selectedBookedEndAt,
      selectedPartySize,
      queryClient,
      openDaily,
      freshDetailQuery,
    ],
  );

  /**
   * issue #2265 — the cart sheet OWNS the wait.
   *
   * This used to be `setCartVisible(false); void handleBuy(payload);`, which
   * dismissed the sheet synchronously one line BEFORE any work started. The
   * sheet's whole pending treatment — spinner, disabled controls, refused close
   * — was unmounted before it could render a single frame, and the buyer was
   * left on the experience screen with a greyed-out button and no explanation.
   *
   * Now: await the outcome with the sheet up, then dismiss ONLY on success, and
   * navigate strictly after the dismissal. On failure the sheet stays open — and
   * that is also what keeps the ORCH-1187 stale-occurrence recovery visible,
   * since the re-opened picker now appears over the cart the buyer was using.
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
    deferredSuccessClose?.();
  }, []);

  /**
   * #1708 — RIGHT NOW, for the experience's own location.
   *
   * Seth's decision after the routing correction: a business experience keeps its
   * OWN page (it has ticketing, occurrence pickers, a guest list and a reserve
   * flow a place sheet has no business carrying) and what crosses over from the
   * place sheet is the INTELLIGENCE.
   *
   * Same two services the place sheet uses. Every row is independently optional
   * and NOTHING is fabricated: no coordinates -> no weather; no viewer position
   * -> no travel row, which is exactly the state the public web page is in
   * permanently.
   *
   * issue #3321 — these hooks live ABOVE the seed/ticket-loading early returns.
   * They used to sit below them, so the render after tickets finished loading
   * called more hooks than the loading render and React threw "Rendered more
   * hooks than during the previous render" on the first open of an experience.
   */
  // The experience's own coordinates: its geo point, or its first stop's. Both
  // may be absent, and then there is no weather row — never a placeholder one.
  const rightNowLat =
    seed?.locationGeo?.lat ?? (seed?.experienceStops?.[0] as { lat?: number | null } | undefined)?.lat ?? null;
  const rightNowLng =
    seed?.locationGeo?.lng ?? (seed?.experienceStops?.[0] as { lng?: number | null } | undefined)?.lng ?? null;
  const [rightNowForecast, setRightNowForecast] = useState<WeatherData | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (rightNowLat == null || rightNowLng == null) {
      setRightNowForecast(null);
      return () => { cancelled = true; };
    }
    weatherService
      .getWeatherForecast(rightNowLat, rightNowLng)
      .then((w) => {
        if (!cancelled) setRightNowForecast(w ?? null);
      })
      .catch(() => {
        // Non-fatal. A missing row is the honest outcome; a placeholder is not.
        if (!cancelled) setRightNowForecast(null);
      });
    return () => { cancelled = true; };
  }, [rightNowLat, rightNowLng]);

  /*
    #4347 wave 3 — "ON THE NIGHT". When the experience has a time (the picked
    slot, else the next occurrence, else its master date) the block answers
    for THAT time: the hourly forecast at it (hidden when the 3-day forecast
    does not reach it), the estimated drive, and when to leave. The typical
    crowd row stays hidden: a host stop carries no category, and the generic
    curve would be a guess (Constitution 9). Without a time it is today's
    "Right now". The shared body only renders the words it is handed.
  */
  const nightAt: Date | null = useMemo(() => {
    const picked =
      selectedBookedStartAt ??
      occurrences.find((o) => o.eventDateId === selectedEventDateId)?.startAt ??
      occurrences[0]?.startAt ??
      seed?.masterDateUtc ??
      null;
    if (typeof picked !== "string") return null;
    const at = new Date(picked);
    return Number.isNaN(at.getTime()) ? null : at;
  }, [selectedBookedStartAt, selectedEventDateId, occurrences, seed?.masterDateUtc]);

  const rightNow = useMemo(
    () =>
      onTheNightFacts({
        at: nightAt,
        now: new Date(),
        forecast: rightNowForecast,
        timeZone: seed?.timezone ?? null,
        viewer: viewerLocation ?? null,
        place: rightNowLat != null && rightNowLng != null ? { lat: rightNowLat, lng: rightNowLng } : null,
        language: i18n?.language ?? "en",
        t,
      }),
    [nightAt, rightNowForecast, seed?.timezone, viewerLocation, rightNowLat, rightNowLng, i18n?.language, t],
  );

  const chrome = (
    <View
      style={[styles.nativeChrome, { top: insets.top + 12 }]}
      pointerEvents="box-none"
    >
      <OfferingChrome
        palette={palette}
        showMute={false}
        muted={muted}
        onClose={onBack}
        onShare={handleShare}
        onToggleMute={toggleMute}
        closeAccessibilityLabel="Close"
        testID="orch-1138-consumer-experience-chrome"
      />
    </View>
  );

  // ── Cold deep-link cap (mirror event) — no seed ──
  if (seed === null) {
    return (
      <BaseBottomSheet
        visible
        onClose={onBack}
        theme="dark"
        snapPoints={SHEET_SNAP_POINTS}
        initialIndex={SHEET_INITIAL_INDEX}
        scrollMode="view"
        hidesBottomNav
        accessibilityLabel="Experience detail"
      >
        <View style={[styles.stateBody, { paddingBottom: insets.bottom + 48 }]}>
          {chrome}
          <Text style={styles.stateTitle}>Open this experience from the app</Text>
          <Text style={styles.stateSub}>
            Find it on your Discover deck to see details and reserve.
          </Text>
          <Pressable style={styles.retryBtn} onPress={onBack}>
            <Text style={styles.retryText}>Back</Text>
          </Pressable>
        </View>
      </BaseBottomSheet>
    );
  }

  if (ticketsQuery.isLoading) {
    return (
      <BaseBottomSheet
        visible
        onClose={onBack}
        theme="dark"
        snapPoints={SHEET_SNAP_POINTS}
        initialIndex={SHEET_INITIAL_INDEX}
        scrollMode="view"
        hidesBottomNav
        accessibilityLabel="Experience detail"
      >
        <View style={[styles.stateBody, { paddingBottom: insets.bottom + 48 }]}>
          {chrome}
          <ActivityIndicator color={ACCENT} />
        </View>
      </BaseBottomSheet>
    );
  }

  const coverMediaType =
    seed.coverMediaType === "image" ||
    seed.coverMediaType === "video" ||
    seed.coverMediaType === "gif"
      ? seed.coverMediaType
      : null;
  const showMute = coverMediaType === "video" && coverPlaying;

  // ORCH-1183 — build the SHARED ExperienceOfferingBody contract from the deck/venue
  // SEED (the existing discover→experience open). The ONE ticket's server all-in
  // (priceAllInCents from usePublicEventTickets) → the body's combined all-in price.
  const sellableTicket = tickets.find(
    (t) => t.visibility !== "hidden" && t.availableAt !== "door",
  );
  // usePublicEventTickets / PublicTicketProps carry MAJOR-unit price + all-in
  // (priceGbp / priceAllInGbp); the shared body works in CENTS → ×100. Free → null.
  const sellablePriceCents =
    sellableTicket !== undefined && typeof sellableTicket.priceGbp === "number"
      ? Math.round(sellableTicket.priceGbp * 100)
      : 0;
  const sellableAllInCents =
    sellableTicket !== undefined &&
    typeof sellableTicket.priceAllInGbp === "number" &&
    sellableTicket.priceAllInGbp > 0
      ? Math.round(sellableTicket.priceAllInGbp * 100)
      : null;
  const offeringData = buildExperienceOfferingDataFromSeed(seed, {
    ticket:
      sellableTicket !== undefined
        ? {
            ticketTypeId: sellableTicket.id,
            name: sellableTicket.name,
            priceCents: sellablePriceCents,
            priceAllInCents: sellableTicket.isFree ? null : sellableAllInCents,
            salePriceCents:
              typeof sellableTicket.salePriceGbp === "number"
                ? Math.round(sellableTicket.salePriceGbp * 100)
                : null,
            saleAllInCents:
              typeof sellableTicket.saleAllInGbp === "number"
                ? Math.round(sellableTicket.saleAllInGbp * 100)
                : null,
            saleEndsAt: sellableTicket.saleEndsAt ?? null,
            saleName: sellableTicket.saleName ?? null,
            saleRemaining: sellableTicket.saleRemaining ?? null,
            currency: sellableTicket.currency ?? seed.currency,
            isFree: sellableTicket.isFree || sellablePriceCents === 0,
            isUnlimited: sellableTicket.isUnlimited === true,
            ticketsRemaining: sellableTicket.capacity,
            quantityTotal: sellableTicket.capacity,
          }
        : null,
    occurrences: occurrences.map((o) => ({
      eventDateId: o.eventDateId,
      startAt: o.startAt,
      endAt: o.endAt,
      remaining: o.remaining,
      capacity: o.capacity,
    })),
    bookable: offeringCta.tappable || offeringCta.kind !== "unavailable",
    // issue #3284 — section 10 refund terms come ONLY from the fresh by-slug read
    // (the deck seed carries none). Before it arrives they stay unknown → hidden.
    refundPolicyState: freshDetail?.refundPolicyState,
    // #4969: the live shared verdict (a date can end while the page is open).
    offeringClosed:
      acquisitionState === null
        ? freshDetail?.offeringClosed
        : acquisitionState.kind === "ended" || acquisitionState.kind === "cancelled",
  });
  // ORCH-1187 FIX-3(a): the seed adapter derives openDaily from the (possibly
  // stale) SEED recurrence fields. Override with the screen's fresh-preferred
  // `openDaily` (and the already-fresh+filtered `occurrences` above) so the
  // shared body's adaptive availability banner reads "Open daily" rather than
  // "{N} upcoming dates" with a past "Next" — the exact Seth-device symptom.
  offeringData.openDaily = openDaily;
  // issue #3281 R2 — prefer fresh by-slug options when the public payload emits
  // them; every option (and the one-ticket case) keeps its add-ons.
  applyFreshExperienceOptions(offeringData, freshDetail);
  // issue #3281 R3 — merge spacing / notice / scope / stop offsets / seats from
  // the fresh by-slug detail (seed adapter does not carry these fields).
  if (freshDetail !== null) {
    if (
      freshDetail.capacityScope === "total" ||
      freshDetail.capacityScope === "per_day" ||
      freshDetail.capacityScope === "per_start"
    ) {
      offeringData.capacityScope = freshDetail.capacityScope;
    }
    if (typeof freshDetail.spacingMinutes === "number") {
      offeringData.spacingMinutes = freshDetail.spacingMinutes;
    }
    if (typeof freshDetail.minNoticeMinutes === "number") {
      offeringData.minNoticeMinutes = freshDetail.minNoticeMinutes;
    }
    if (Array.isArray(freshDetail.stops) && freshDetail.stops.length > 0) {
      offeringData.stops = freshDetail.stops.map((s) => ({
        id: s.id,
        stopOrder: s.stopOrder,
        placeName: s.placeName,
        address: s.address,
        description: s.description,
        startTime: s.startTime,
        ...(typeof s.startOffsetMinutes === "number"
          ? { startOffsetMinutes: s.startOffsetMinutes }
          : {}),
        // issue #3281 3d — the stop's own address choice + area line.
        ...(s.addressVisibility !== undefined
          ? { addressVisibility: s.addressVisibility }
          : {}),
        ...(s.areaLine !== undefined ? { areaLine: s.areaLine } : {}),
        lat: s.lat,
        lng: s.lng,
        media: (s.imageUrls ?? []).map((url) => ({
          url,
          type: "image" as const,
        })),
      }));
    }
    if (
      freshDetail.capacityScope === "per_day" ||
      freshDetail.capacityScope === "per_start"
    ) {
      const t = offeringData.ticket;
      if (t !== null) {
        offeringData.seatsLabel = experienceSeatsLabel({
          capacityScope: freshDetail.capacityScope,
          occurrences: occurrences.map((o) => ({
            startAt: o.startAt,
            endAt: o.endAt,
            remaining: o.remaining,
          })),
          ticketRemaining: t.ticketsRemaining,
          quantityTotal: t.quantityTotal,
          isUnlimited: t.isUnlimited,
        });
      }
    }
  }
  // issue #3281 — the cart sheet's own ticket read has no add-ons; hand it the
  // page's, or every add-on picked on the page is dropped at checkout.
  const cartExtrasTickets = ticketsWithPageAddOns(ticketsQuery.data, offeringData);
  // issue #3281 — the reserve picker's options, and where it opens from the page.
  const reservePickerOptions =
    Array.isArray(offeringData.options) && offeringData.options.length > 0
      ? offeringData.options
      : offeringData.ticket !== null
        ? [offeringData.ticket]
        : undefined;
  const pageCountsForParty =
    openDailyPageCounts !== undefined && reservePickerOptions !== undefined
      ? pagePartyCounts(openDailyPageCounts, reservePickerOptions)
      : undefined;
  const pickerStart = pickerStartFromPage(pageCountsForParty, reservePickerOptions ?? []);
  pagePartyRef.current = { counts: pageCountsForParty, start: pickerStart };
  // issue #868 [cover-gallery], M.1b — the ADDITIONAL image/GIF items come from the
  // by-slug detail RPC (freshDetail); the deck seed is thumbnail-only.
  const coverGallery = (freshDetail?.coverGallery ?? []).filter(
    (g) => typeof g?.url === "string" && g.url.length > 0,
  );
  // issue #3321 — name the hero from what this screen actually renders. #2774
  // read an undeclared `detail` here (copied from the trip screen), which threw
  // on every open. The heading, the sheet name and <EventCoverMedia> all come
  // from the SEED, so the subject and the media type do too. Only the by-slug
  // detail carries an alt, and it describes ITS cover: use it only while that
  // cover is the one on screen, never as a description of a different picture.
  const heroSubject = seed.title;
  const heroCoverAlt =
    freshDetail !== null && freshDetail.coverMediaUrl === seed.coverMediaUrl
      ? freshDetail.coverMediaAlt
      : null;
  // issue #4921 — ONE hero sequence: the cover, then the gallery, then the stop
  // photos in stop order (I-4921-ONE-HERO-SEQUENCE). The row shows from 2 items.
  const heroSequence = buildOfferingHeroSequence({
    cover: { url: seed.coverMediaUrl, type: coverMediaType, alt: heroCoverAlt },
    gallery: coverGallery,
    stopMedia: offeringData.stops.map((stop, stopIndex) => ({
      stopIndex,
      order: stop.stopOrder,
      media: stop.media,
    })),
  });
  const heroGallery = heroGalleryItems(heroSequence);
  const galleryActive = heroGallery.length >= 1;
  const primaryHeroAccessibleLabel = buildHeroMediaAccessibleLabel({
    subject: heroSubject,
    mediaType: coverMediaType,
    position: 1,
    total: heroSequence.length,
    description: heroCoverAlt,
  });
  // issue #868 Pass 3 — the pager OWNS scrolling (settle-guard, BUG 1).
  const selectCoverIndex = (index: number): void => {
    setCoverIndex(index);
  };
  // #4921: one placeholder owner — hue from the id, label = the title.
  const coverPlaceholder = offeringCoverPlaceholder(seed.eventId, seed.title);
  const coverMediaNode = (
    <EventCoverMedia
      accessibleLabel={primaryHeroAccessibleLabel}
      mediaUrl={seed.coverMediaUrl}
      mediaType={coverMediaType}
      hue={coverPlaceholder.hue}
      label={coverPlaceholder.label}
      reportSurface="explorer_experience_sheet"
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
      cover={{ url: seed.coverMediaUrl, type: coverMediaType }}
      gallery={heroGallery}
      activeIndex={coverIndex}
      onSelect={selectCoverIndex}
      palette={palette}
      variant="phone"
    />
  ) : null;
  // A tap on a photo page of the cover opens the same viewer over the hero's
  // pictures; a tap on the video page does nothing.
  const handleHeroTap = (): void => {
    const request = heroPhotoViewerRequest(heroSequence, coverIndex);
    if (request !== null) setPhotoViewer(request);
  };
  const handleStopImagePress = (stopIndex: number, imageIndex: number): void => {
    const stop = offeringData.stops[stopIndex];
    if (stop === undefined) return;
    const request = stopPhotoViewerRequest(stop, stopIndex, imageIndex);
    if (request !== null) setPhotoViewer(request);
  };
  const offeringBrand = buildExperienceOfferingBrandFromSeed(seed);
  // #4111 Wave D (D6) — Follow + Message; Message opens the sheet with this
  // experience picked.
  const presentedByFollow = (
    <>
      <PresentedByFollowAndMessage
        brandId={offeringBrand.id}
        brandName={offeringBrand.name}
        brandSlug={seed.brandSlug ?? null}
        palette={palette}
        theme={theme}
        offering={{
          id: seed.eventId,
          title: seed.title,
          kind: "experience",
          startsAt: null,
          when: "upcoming",
        }}
      />
      {/* #5022 — only when this experience counts toward the host's loyalty card. */}
      <LoyaltyOfferLine
        brandId={offeringBrand.id}
        eventId={seed.eventId}
        colors={loyaltyLineColors(palette)}
      />
    </>
  );

  // State banner driven by the resolved CTA (one owner — resolveOfferingCta).
  // #4969: an ended experience shows the shared past-event notice copy.
  const stateBanner =
    isEnded && acquisitionState !== null && acquisitionState.kind === "ended"
      ? {
          title: t("cards:experienceEnded.title", { defaultValue: "This has ended" }),
          subline: eventAcquisitionNoticeCopy(
            acquisitionState,
            "event",
            seed?.brandName ?? "",
          ).body,
        }
      : offeringCta.kind === "unavailable"
        ? { title: offeringCta.title, subline: offeringCta.subline }
        : null;
  const stateBannerNode: ReactElement | null =
    stateBanner !== null ? (
      <View
        style={[
          styles.stateBanner,
          { backgroundColor: palette.accentWash, borderColor: palette.panelBorder },
        ]}
        testID="orch-1138-consumer-experience-state-banner"
      >
        <AccentLucideIcon Icon={CircleAlert} size={16} palette={palette} />
        <View style={styles.stateBannerTextCol}>
          <Text
            style={[styles.stateBannerTitle, { color: palette.primaryText, ...boldFace }]}
          >
            {stateBanner.title}
          </Text>
          {stateBanner.subline !== null ? (
            <Text style={[styles.stateBannerSub, { color: palette.tertiaryText }]}>
              {stateBanner.subline}
            </Text>
          ) : null}
        </View>
      </View>
    ) : null;

  // #4347 — the host's price, converted for THIS viewer. The bar's price stays
  // the host's own money (what checkout charges); when the viewer's currency
  // differs, the kicker says "≈ $74 · charged in naira at checkout". Consumer
  // side only: the shared body and the web /exp page are unchanged. #3281 —
  // it converts the amount the bar priced (experienceBarKicker).
  const barKicker = experienceBarKicker({
    cta: offeringCta,
    eventCurrency: seed?.currency ?? null,
    viewerCurrency: profile?.currency ?? null,
    formatPrice: formatDisplayPrice,
    currencyName,
    t,
  });
  const REVEAL_MARGIN = 24;
  const floatingPillVisible =
    dockTopY === null || viewportH === 0
      ? true
      : dockTopY > scrollY + viewportH - REVEAL_MARGIN;
  // ORCH-1187 FIX-1 (Seth device, black band below the experience page): the
  // prior `SHEET_BOTTOM_OVERSHOOT + 8` (=71) scroll-content paddingBottom sat
  // BELOW the docked TripReserveBar (which already self-pads its own safe area),
  // exposing the gorhom sheet's dark #0c0e12 background → a black band at the
  // bottom of the page. Match the consumer TRIP page EXACTLY: an 8pt clearance,
  // no extra overshoot pad on the scroll content. The float→dock overshoot is
  // applied ONLY on the FLOATING pill's `sheetBottomOvershoot` prop below (the
  // SAME pattern as ConsumerTripDetailScreen), so the floating pill still clears
  // the home indicator without padding the scroll content into the dark seam.
  const SHEET_BOTTOM_OVERSHOOT = 63;
  const reserveBarClearance = 8;

  // #4969 (D3): ended → "This has ended · <day>, <time>" + Find similar (and
  // "More from <brand>"), never Reserve or a price.
  // Plain function: this runs after the seed===null early return (no hooks here).
  const handleFindSimilar = (): void => {
    openFindSimilarExperiences({
      intents: freshDetail?.intents ?? seed?.experienceIntents ?? [],
      close: onBack,
    });
  };
  const endedBar = (variant: "docked" | "floating"): ReactElement => (
    <ExperienceEndedBar
      variant={variant}
      endedAtLine={endedAtLine}
      brandName={seed?.brandName ?? null}
      onFindSimilar={handleFindSimilar}
      onMoreFromBrand={
        typeof seed?.brandSlug === "string" && seed.brandSlug.length > 0
          ? handleViewBrand
          : null
      }
      safeAreaBottom={insets.bottom}
      sheetBottomOvershoot={variant === "floating" ? SHEET_BOTTOM_OVERSHOOT : 0}
      onDockLayout={variant === "docked" ? handleDockLayout : undefined}
    />
  );

  const dockedReserve: ReactElement = isEnded ? endedBar("docked") : (
    <TripReserveBar
      cta={offeringCta}
      palette={palette}
      theme={theme}
      kicker={barKicker}
      fontFamily={boldFamily}
      onPress={beginBooking}
      variant="docked"
      safeAreaBottom={insets.bottom}
      onDockLayout={handleDockLayout}
      testID="orch-1138-consumer-experience-reserve"
    />
  );
  const floatingReserve: ReactElement | null = !floatingPillVisible
    ? null
    : isEnded
      ? endedBar("floating")
      : (
    <TripReserveBar
      cta={offeringCta}
      palette={palette}
      theme={theme}
      kicker={barKicker}
      fontFamily={boldFamily}
      onPress={beginBooking}
      variant="floating"
      safeAreaBottom={insets.bottom}
      sheetBottomOvershoot={SHEET_BOTTOM_OVERSHOOT}
      testID="orch-1138-consumer-experience-reserve"
    />
  );

  return (
    <>
      <BaseBottomSheet
        visible
        onClose={onBack}
        theme="dark"
        snapPoints={SHEET_SNAP_POINTS}
        initialIndex={SHEET_INITIAL_INDEX}
        scrollMode="view"
        hidesBottomNav
        // ORCH-1194 — INLINE host (the #600 wrapInRNModal is reverted). The deck
        // experience card now opens via the /exp/ ROUTE (ExpandedCardModal navigates),
        // where gorhom measures the full screen correctly (same as trips + the cold
        // deep-link) — so the inline sheet fills, no band, the reserve bar floats, and
        // the picker/cart open as normal siblings (no nested-modal cart failure).
        accessibilityLabel={seed.title}
      >
        {/* (1) pinned cover — absolute sibling BEHIND the scroll. issue #868 —
            gallery mode: swipeable pager over [cover] ++ gallery (page 0 = the
            EXISTING cover node, UNCHANGED); nativeCover → pointerEvents:"auto".
            Empty ⇒ single cover, byte-identical. */}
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
              heroAccessibilitySubject={heroSubject}
              coverMediaAlt={heroCoverAlt}
              coverMediaType={coverMediaType}
            />
          ) : (
            coverMediaNode
          )}
          {/* #4969 (design E): an ended experience's hero is greyed and dimmed. */}
          {isEnded ? <OfferingEndedHeroVeil /> : null}
          <View style={styles.coverScrim} pointerEvents="none" />
        </View>

        {/* (2) the gorhom scroll host — DIRECT child of <BaseBottomSheet>. */}
        <BottomSheetScrollView
          style={styles.nativeScroll}
          contentContainerStyle={[
            styles.nativeScrollContent,
            { paddingBottom: reserveBarClearance },
          ]}
          showsVerticalScrollIndicator={false}
          onScroll={handleScroll}
          scrollEventThrottle={16}
          onLayout={handleScrollLayout}
          onContentSizeChange={handleContentSize}
          testID="orch-1138-consumer-experience-scroll"
        >
          {/* issue #4921 — the swipe lives HERE, on the spacer inside the scroll
              content (the layer on top of the sheet, where row taps already work).
              The pinned cover behind it cannot receive a gesture (the sheet's
              scroll content sits in front of it). A vertical drag still moves the
              sheet. */}
          {galleryActive ? (
            <HeroSwipeSurface
              count={heroSequence.length}
              index={coverIndex}
              onIndexChange={setCoverIndex}
              dragX={coverDragX}
              onTap={handleHeroTap}
              accessibilityLabel={`${seed.title} photos`}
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
            {/* ORCH-1183 — the ONE shared, shell-agnostic body. The deck/venue SEED
                is mapped into the ExperienceOfferingData contract above; the body
                renders the SAME sections on every surface (lead/meta/vibes/brand/
                about/itinerary[shared StopSpine — per-stop VIDEO preserved]/map/
                price). The DOCKED reserve bar rides as the LAST body child. */}
            <ExperienceOfferingBody
              onStopImagePress={handleStopImagePress}
              addOns={experienceAddOnsSlot}
              pickOnPage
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
              callbacks={{ onReserve: beginBooking, onViewBrand: handleViewBrand }}
              variant="phone"
              formatStopTime={(iso: string | null) => formatStartTime(iso)}
              stateBanner={stateBannerNode}
              endedWhenLine={endedWhenLine}
              dockedReserve={dockedReserve}
              // ORCH-1339 — cross-entity social proof (server-gated payload).
              // #1708 — Right now: weather, travel and busyness for this location.
              // Fetched HERE, not in the package: I-MOR-0827 forbids the shared
              // body reaching into an app's services, and it is also what lets
              // the web page supply weather without a viewer position.
              rightNow={rightNow}
              socialProof={socialProofQuery.data ?? null}
              // ORCH-1341 — cluster/link tap opens the guest-list sheet
              // (double-gated per SPEC §4.6; absent ⇒ inert, no dead tap).
              onSeeWhosGoing={
                socialProofQuery.data?.privateGuestList !== true &&
                (socialProofQuery.data?.goingCount ?? 0) > 0
                  ? handleSeeWhosGoing
                  : undefined
              }
              testID="orch-1183-consumer-experience-body"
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
            sessionKey={`experience:${seed.eventId}`}
            pauseButton="none"
            textZoneTop={motionSheetTop}
          />
        </View>

        {/* (3) chrome — #3281 the shared glass header, absolute above the
            cover, the scroll and the motion: frosted circles over the cover,
            a solid page-colour band with the title once it has scrolled away.
            The motion's pause control sits in its icon row. */}
        <OfferingPremiumHeader
          palette={palette}
          theme={theme}
          entranceAnimationKey={`experience:${seed.eventId}`}
          showMute={showMute}
          muted={muted}
          onClose={onBack}
          onShare={handleShare}
          onToggleMute={toggleMute}
          closeAccessibilityLabel="Close"
          solid={header.solid}
          title={seed.title}
          bandOpacity={header.bandOpacity}
          safeAreaTop={insets.top}
          testID="issue-3281-experience-header"
          chromeTestID="orch-1138-consumer-experience-chrome"
        />

        {/* (4) FLOATING reserve PILL — shown while the docked CTA is off-screen */}
        {floatingReserve}
      </BaseBottomSheet>

      {/* issue #4921 — a stop photo (or a cover photo) opens full screen. Closing it
          resumes the cover video from the same frame. */}
      <ImageLightbox
        visible={photoViewer !== null}
        images={photoViewer?.images ?? []}
        initialIndex={photoViewer?.index ?? 0}
        title={photoViewer?.title ?? null}
        onClose={() => setPhotoViewer(null)}
      />

      {/* ORCH-1072 occurrence picker (DISCRETE recurring/multi) — selection only;
          sibling root in the same fragment
          (feedback_rn_sub_sheet_must_render_inside_parent). */}
      <ExperienceOccurrencePicker
        visible={occurrencePickerVisible}
        occurrences={occurrences}
        timezone={seed.timezone}
        onCancel={handleOccurrenceCancel}
        onSelect={handleOccurrenceSelect}
      />

      {/* ORCH-1138 rework (§4.C.6) — OPEN-DAILY restaurant picker (date → time →
          party-size). Party-size → cart quantity (I-1); byte-identical checkout. */}
      <ExperienceReservePicker
        visible={reservePickerVisible}
        mode="open-daily"
        occurrences={occurrences}
        timezone={seed.timezone}
        palette={palette}
        fontFamily={boldFamily}
        eventRemaining={eventRemaining}
        unitAllInCents={
          sellableTicket !== undefined && !sellableTicket.isFree
            ? (sellableAllInCents ?? sellablePriceCents)
            : null
        }
        currency={sellableTicket?.currency ?? seed.currency ?? null}
        spacingMinutes={offeringData.spacingMinutes ?? 30}
        minNoticeMinutes={offeringData.minNoticeMinutes ?? 120}
        eventId={seed.eventId}
        capacityScope={offeringData.capacityScope ?? "total"}
        options={reservePickerOptions}
        initialOptionId={pickerStart?.optionId ?? null}
        initialParty={pickerStart?.party ?? null}
        onCancel={handleReserveCancel}
        onConfirm={handleReserveConfirm}
      />

      {/* Reserve opens the cart DIRECTLY (NEVER EBES). Byte-identical request
          to the prior EBES experience path; the eventDateId rides only when a
          slot was selected (selectedEventDateId). */}
      <TicketCartSheet
        visible={cartVisible}
        brandFormQuestions
        eventId={seed.eventId}
        tickets={ticketsQuery.data}
        extrasTickets={cartExtrasTickets}
        fallbackCurrency={seed.currency}
        initialTicketTypeId={initialTicketTypeId}
        initialQuantity={selectedQuantity}
        initialQuantities={seededQuantities}
        initialAddOns={seededAddOns}
        buyerName={explorerCheckoutContact.normalized.name}
        buyerEmail={explorerCheckoutContact.normalized.email}
        buyerPhone={explorerCheckoutContact.normalized.phone}
        buyerCountryCode={profile?.id === user?.id ? profile?.country : null}
        brandName={seed?.brandName ?? null}
        buyerUserId={user?.id ?? null}
        isSubmitting={checkoutInFlight}
        pendingPhase={checkoutPhase}
        terminalOutcome={checkoutTerminalOutcome}
        quoteEventDateId={selectedEventDateId}
        quoteBookedStartAt={selectedBookedStartAt}
        quoteBookedEndAt={selectedBookedEndAt}
        quotePartySize={selectedPartySize}
        clearFloatingNav={false}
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
        eventId={seed.eventId}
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
          this experience detail, never the home shell. */}
      {guestProfileUserId !== null ? (
        <View style={styles.guestProfileOverlay}>
          <ViewFriendProfileScreen
            userId={guestProfileUserId}
            onBack={() => setGuestProfileUserId(null)}
            onMessage={(userId) => {
              setGuestProfileUserId(null);
              if (hasOpenDirectMessageSink()) openDirectMessageInApp(userId);
            }}
          />
        </View>
      ) : null}
    </>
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
  // ORCH-1183 — the screen now owns ONLY the gorhom scaffold (cover/scroll/body/
  // chrome) + the state banner node + the cold-deep-link state body. All section
  // visuals (lead/meta/vibes/brand/about/itinerary[StopSpine]/map/price) moved to
  // the shared <ExperienceOfferingBody>; their styles were retired with the body.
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
  nativeChrome: { position: "absolute", left: 16, right: 16, zIndex: 70 },
  stateBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 16,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  stateBannerTextCol: { flexShrink: 1 },
  stateBannerTitle: { fontSize: 14, fontWeight: "800" },
  stateBannerSub: { fontSize: 12, marginTop: 1 },
  stateBody: {
    alignItems: "center",
    justifyContent: "center",
    paddingTop: 64,
    paddingHorizontal: 24,
    gap: 12,
  },
  stateTitle: {
    fontSize: 17,
    fontWeight: "600",
    color: "#FFFFFF",
    marginTop: 12,
    textAlign: "center",
  },
  stateSub: { fontSize: 14, color: "rgba(255,255,255,0.7)", textAlign: "center" },
  retryBtn: {
    marginTop: 16,
    backgroundColor: "rgba(255,255,255,0.08)",
    borderRadius: 22,
    paddingVertical: 12,
    paddingHorizontal: 24,
  },
  retryText: { color: "#FFFFFF", fontSize: 15, fontWeight: "600" },
});
