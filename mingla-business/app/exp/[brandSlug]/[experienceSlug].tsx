/**
 * /exp/[brandSlug]/[experienceSlug] — public buyer-anon experience detail route.
 * META-ORCH-1059 Sub-C → ORCH-1138 Leg 3 rebuilds this onto the shared
 * Direction-A foundation (@mingla/offering-rendering), mirroring /t/ (Leg 1) +
 * /e/ (Leg 2): the parallax cover hero + body-level fixed chrome + brand-themed
 * palette + count-aware per-stop galleries + vibe chips + the float→dock
 * "Reserve" CTA + the responsive desktop two-column sticky panel now live in
 * ExperiencePreview's FOUNDATION mode. This route resolves the brand theme →
 * palette → surface, owns the share/mute/picker state, and wires the ADAPTIVE
 * reservation flow (single → straight to cart; multi/recurring → slot picker →
 * cart; open-daily → date + time-in-window + party-size → cart).
 *
 * Anon-tolerant per feedback_anon_buyer_routes.md: no useAuth on this page.
 * The "no sign-in redirect" guarantee is enforced at the ROOT layout by the
 * `PUBLIC_BUYER_ROUTE_PREFIXES` allowlist in coldLoadAuthGates.ts (ORCH-1115).
 *
 * The verb is "Reserve" everywhere (SPEC SC-4). ONE CTA — experiences have NO
 * pay-in-full/pay-over-time split (SC-5). The picker adds the chosen occurrence
 * via the EXISTING eventDateId checkout path; the request stays byte-identical
 * to today on the single/no-date path (SC-3).
 */

// orch-strict-grep-allow safearea-on-fullscreen-routes — design-intent full-bleed cover on the public experience share-link page (mirrors /t/{brandSlug}/{tripSlug}); the buyer-facing banner aesthetic is intentional. The ParallaxCoverShell renders the cover full-bleed to the screen edge by design; chrome absolute-positions over the cover. Per META-ORCH-1059 Sub-C + ORCH-1138 Leg 3 foundation parity.

// orch-strict-grep-allow fullscreen-route-must-scroll — the three centred `stateHost`
// branches are ActivityIndicator + Text only: there is no control to be stranded from.
// The file's single Pressable is in `ResolvedExperiencePage`, which renders inside
// ParallaxCoverShell's ScrollView, not in any centred branch (#2211).
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { experiencePrefill, matchExperienceDate, type ExperiencePrefill } from "../../../src/sites/experiencePrefill";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { space, type, color } from "../../../src/constants/designSystem";
import {
  boldFontFamily,
  createThemePalette,
  resolveOfferingSurface,
  resolveTheme,
  type CtaState,
  type SocialProofSummary,
} from "@mingla/offering-rendering";
import { premiumDesktopBarDockStyle } from "@mingla/offering-rendering/offeringFrameMetrics";
import { useResponsiveLayout } from "@mingla/offering-rendering";
// Deep import — avoid the package barrel (pulls expo-video via EventCoverMedia).
import { isOpenDailyExperience } from "@mingla/offering-rendering/experienceOpenDaily";
import { useThemeFont } from "../../../src/theme/useThemeFont";
import { ShareModal } from "../../../src/components/ui/ShareModal";
import { shareCanonicalPublicPageOnWeb } from "../../../src/utils/shareCanonicalPublicPageOnWeb";
import { TripReserveBar } from "../../../src/components/trip/TripReserveBar";
import {
  experienceCheckoutPath,
  encodeCartSeed,
  experiencePublicPath,
  experiencePublicUrl,
} from "../../../src/constants/publicUrls";
// issue #2101 [named-buyer checkout] — the platform-resolved route access
// adapter (web projects the ONE bounded server eligibility state; native is a
// legacy pass-through). The notice mounts in ExperienceCheckoutFlow, not here.
import { usePublicTicketCheckoutRouteAccess } from "../../../src/hooks/usePublicTicketCheckoutRouteAccess";
import {
  BuyerConnectionNotice,
  preloadBuyerConnectionNotice,
} from "../../../src/components/buyer/BuyerConnectionNotice";
import { isConnectionFailure } from "../../../src/services/connectionFailure";
import { usePublicExperienceBySlug } from "../../../src/hooks/usePublicExperience";
// ORCH-1339 — cross-entity social proof (pg_public_social_proof, ORCH-1338;
// anon-safe RPC — this is an anon buyer route, ungated per ORCH-1004).
import { useQuery } from "@tanstack/react-query";
import {
  fetchSocialProof,
  socialProofKeys,
} from "../../../src/services/socialProofService";
// META-ORCH-1187 LEG 2 — buyer-web public-offering view capture (web-only).
// toward #3697 Wave 0a — ad click-id capture on experience landings (web-only).
import {
  captureAdClickIds,
  captureWeb,
  fireAdPageView,
  fireAdViewContent,
} from "../../../src/analytics/webAnalytics";
import {
  captureBuyerWebPublicPageViewed,
  resolveBuyerWebPublicLifecycle,
} from "../../../src/analytics/publicParityWebAdapter";
import { buildAdViewContentPayload } from "../../../src/analytics/adViewContentPayload";
import { ExperiencePreview } from "../../../src/components/experience/ExperiencePreview";
import {
  publicAddOnsPickSlot,
  type PageAddOnPicks,
} from "../../../src/components/addOns/publicAddOnsSlot";
import { encodeAddOnPicks } from "@mingla/offering-rendering/publicAddOnPicksWire";
import { SHOW_PRE_PURCHASE_APP_BOX } from "../../../src/components/event/prePurchaseAppBox";
import { useBrandFollowerCount } from "../../../src/hooks/useBrandFollowerCount";
// ORCH-1342 [web-see-whos-going-funnel] — the buyer-web install gate (DESIGN
// §3). LAZY (ORCH-1083 budget): tap-opened, never boot-path — a static import
// re-enters the eager __common chunk and fails the budget gate.
import type { GuestFunnelEntity } from "../../../src/services/guestFunnelLink";
import { recordShareDestination } from "../../../src/analytics/shareDestination";
import {
  captureOfferingCta,
  captureOfferingPageView,
  type OfferingEngagementScope,
} from "../../../src/services/offeringEngagementCapture";
// issue #3284 — the refund ladder's chunk starts with this page's data fetch.
import { loadOfferingRefundLadder } from "@mingla/offering-rendering/LazyOfferingRefundLadder";

// #5022 — the loyalty line waits until the page is idle; the page is whole without it.
const BuyerLoyaltyLine = React.lazy(() =>
  new Promise((idle) => (globalThis.requestIdleCallback ?? ((run) => setTimeout(run, 2000)))(idle))
    .then(() => import("../../../src/components/buyer/BuyerLoyaltyLine"))
    .catch(() => ({ default: (): null => null })),
);
const SeeWhosGoingGate = React.lazy(
  () => import("../../../src/components/event/SeeWhosGoingGate"),
);
// #4111 D6 — Follow + Message on the organiser row (lazy: reads the viewer
// and loads the message sheet only when needed; this route stays anon).
const PresentedByFollowAndMessage = React.lazy(
  () => import("../../../src/components/brandContact/PresentedByFollowAndMessage"),
);
import {
  ExperienceReservePicker,
  fetchExperienceSlotAvailability,
  type ExperienceReserveMode,
  type ExperienceReserveSelection,
} from "../../../src/components/experience/ExperienceReservePicker";
// issue #4420 — the inline "Book a time" picker shares the sheet's state rules.
import { ExperienceInlinePicker } from "@mingla/offering-rendering/ExperienceInlinePicker";
import { useExperienceReserveState } from "@mingla/offering-rendering/useExperienceReserveState";
import {
  experienceShortDayLabel,
  experienceStartTimeLabel,
} from "@mingla/offering-rendering/experienceReserveModel";
import { formatExperienceMinute } from "@mingla/offering-rendering/experienceTimeZone";
import { experienceSelectionRouteParams } from "@mingla/offering-rendering/experienceReserveModel";
import { OfferingGlassBar } from "@mingla/offering-rendering/OfferingGlassBar";
import type {
  PublicExperience,
  PublicExperienceDate,
} from "../../../src/services/publicExperienceService";
// #3372 — naira shows "₦", not "NGN", on the public experience page (#3341 rule).
import { withCurrencyGlyph } from "@mingla/offering-rendering/currencyGlyph";
// #3645 — the headline price never rounds a .50 price up past the charge.
import {
  priceDecimals,
  priceFallbackDecimals,
} from "@mingla/offering-rendering/priceDecimals";
import { accentFill, themeFontFace } from "@mingla/offering-rendering/themeAccentStyle";
import { PublicGlassProvider } from "../../../src/components/offering/PublicGlassProvider";
import {
  isOccurrenceBookable,
  isOfferingEnded,
  nextOfferingEndDelayMs,
  offeringAcquisitionState,
  type OfferingCurrencyFacts,
} from "@mingla/offering-rendering/offeringCurrency";

// #4969 (items 6 + 7) — the ONE ended verdict (I-4969-ONE-ENDED-RULE): the END
// of the last date, the server's rule, through the shared adapter. A class that
// has started but not finished is still bookable (checkout sells until end_at).
function experienceCurrencyFacts(experience: PublicExperience): OfferingCurrencyFacts {
  return {
    status: experience.status,
    isRecurring: experience.whenMode === "recurring",
    occurrences: experience.dates.map((d) => ({
      id: d.id,
      startAt: d.startAt,
      endAt: d.endAt,
    })),
  };
}

// ORCH-1138 Leg 3 — the bookable occurrences: dates that have not ENDED with
// remaining > 0 (or unlimited). Mirrors the ORCH-1072 deck signal.
function bookableDates(
  dates: ReadonlyArray<PublicExperienceDate>,
  nowMs: number,
): PublicExperienceDate[] {
  return dates.filter((d) => {
    const hasStock =
      d.ticketsRemaining === null || d.ticketsRemaining > 0;
    return isOccurrenceBookable(d, nowMs) && hasStock;
  });
}

// ORCH-1138 Leg 3 (§4.5 / OQ-5) — "open daily within hours": a recurring
// experience whose recurrence repeats daily forever (preset=daily + never). The
// adaptive Reserve opens the restaurant-style date + time-in-window + party flow.
// ORCH-1153 WS2: delegates to the SHARED rule-based detector (one owner across
// buyer-web + business iOS/Android + the app-mobile consumer). whenMode ===
// 'recurring' is the page's is_recurring proxy. Net behaviour identical on web.
function isOpenDaily(experience: PublicExperience): boolean {
  return isOpenDailyExperience({
    isRecurring: experience.whenMode === "recurring",
    recurrenceRule: experience.recurrenceRule,
  });
}

function PublicExperienceRouteBody(): React.ReactElement {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{
    brandSlug: string | string[];
    experienceSlug: string | string[];
    // #4453 milestone 5 — a Mingla website's pre-fill (re-validated; bad values ignored).
    date?: string | string[];
    slot?: string | string[];
    guests?: string | string[];
  }>();
  const sitePrefill = useMemo(() => experiencePrefill(params), [params]);
  const brandSlug = Array.isArray(params.brandSlug)
    ? params.brandSlug[0]
    : params.brandSlug;
  const experienceSlug = Array.isArray(params.experienceSlug)
    ? params.experienceSlug[0]
    : params.experienceSlug;

  const [shareModalVisible, setShareModalVisible] = useState<boolean>(false);
  const [muted, setMuted] = useState<boolean>(true);

  const query = usePublicExperienceBySlug(
    typeof brandSlug === "string" ? brandSlug : null,
    typeof experienceSlug === "string" ? experienceSlug : null,
  );
  const routeState = resolveBuyerWebPublicLifecycle({
    hasData: query.data !== null && query.data !== undefined,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    isError: query.isError,
    isStale: query.isStale,
  });
  // issue #3284 — start the refund ladder's chunk in the same mount that starts the
  // page data fetch above, so when the data lands the body usually paints the
  // ladder on its first frame. Nothing waits on it: if the data wins, the body
  // shows the ladder's reserved space until the chunk arrives. Never at module
  // evaluation, so no other route fetches it.
  useEffect(() => {
    loadOfferingRefundLadder().catch(() => undefined);
  }, []);
  // ORCH-1339 — social proof keyed by the resolved experience's event id.
  // Error/missing → data stays undefined → the momentum unit is omitted (page
  // renders as today).
  const experienceEventId =
    query.data?.experience?.id !== undefined && query.data.experience.id.length > 0
      ? query.data.experience.id
      : null;
  const socialProofQuery = useQuery({
    queryKey: socialProofKeys.summary(experienceEventId ?? ""),
    enabled: experienceEventId !== null,
    staleTime: 60_000,
    queryFn: () => fetchSocialProof(experienceEventId as string),
  });

  // META-ORCH-1187 LEG 2 — fire `web_public_offering_viewed` once on mount.
  // Web-only (no-op on native). toward #3697: also capture first-party ad clicks.
  const viewFiredRef = useRef<boolean>(false);
  const parityViewFiredRef = useRef<boolean>(false);
  const adViewContentFiredRef = useRef<boolean>(false);
  useEffect(() => {
    if (viewFiredRef.current) return;
    viewFiredRef.current = true;
    captureWeb("web_public_offering_viewed", {
      offering_type: "experience",
      brand_slug: typeof brandSlug === "string" ? brandSlug : null,
      slug: typeof experienceSlug === "string" ? experienceSlug : null,
    });
    captureAdClickIds({
      pageType: "experience",
      brandSlug: typeof brandSlug === "string" ? brandSlug : null,
      entitySlug: typeof experienceSlug === "string" ? experienceSlug : null,
    });
    fireAdPageView();
  }, [brandSlug, experienceSlug]);

  useEffect(() => {
    const payload = query.data;
    if (
      adViewContentFiredRef.current ||
      payload === null ||
      payload === undefined
    ) {
      return;
    }
    const tickets =
      payload.experience.options ??
      (payload.experience.ticket ? [payload.experience.ticket] : []);
    const currency = tickets.find((ticket) => ticket.currency)?.currency;
    const viewContent = buildAdViewContentPayload({
      contentId: payload.experience.id,
      brandId: payload.experience.brandId,
      currency,
      valuesMajor: tickets
        .filter((ticket) => ticket.currency === currency)
        .map((ticket) => ticket.priceAllInGbp ?? ticket.priceCents / 100),
    });
    if (viewContent === null) return;
    adViewContentFiredRef.current = true;
    fireAdViewContent(viewContent);
  }, [query.data]);

  useEffect(() => {
    const payload = query.data;
    if (
      parityViewFiredRef.current ||
      payload === null ||
      payload === undefined
    ) {
      return;
    }
    parityViewFiredRef.current = true;
    void captureBuyerWebPublicPageViewed({
      target: {
        kind: "experience",
        entityId: payload.experience.id,
        brandSlug: payload.experience.brandSlug,
        experienceSlug: payload.experience.slug,
      },
      state: routeState,
    });
  }, [query.data, routeState]);

  const handleClose = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
    } else if (typeof brandSlug === "string" && brandSlug.length > 0) {
      router.replace(`/b/${brandSlug}` as never);
    } else {
      router.replace("/" as never);
    }
  }, [router, brandSlug]);

  // #1968 — public web is already the destination, so it shares the canonical
  // URL directly. Native retains the existing custom Mingla share sheet.
  // #3187 — the canonical URL needs only the route params, so web never falls
  // through to the native sheet while the page query is unresolved. Title and
  // description degrade; the URL does not.
  const handleShare = useCallback((): void => {
    if (
      Platform.OS === "web" &&
      typeof brandSlug === "string" &&
      typeof experienceSlug === "string"
    ) {
      void shareCanonicalPublicPageOnWeb({
        url: experiencePublicUrl({ brandSlug, experienceSlug }),
        title: query.data?.experience?.title ?? "Mingla",
        description: query.data?.experience?.description?.slice(0, 200) ?? undefined,
      });
      return;
    }
    setShareModalVisible(true);
  }, [brandSlug, experienceSlug, query.data?.experience]);
  const handleToggleMute = useCallback((): void => {
    setMuted((m) => !m);
  }, []);

  // #4518 — fetch the designed notice once the page is idle (best effort).
  useEffect(preloadBuyerConnectionNotice, []);

  // #4518 — one notice for a page that could not load (no raw error text).
  // Kept on screen while Try again re-reads (the query stays in error until
  // it succeeds), so the buyer sees "Trying again…".
  if (routeState === "error" || (routeState === "loading" && query.isError)) {
    return (
      <View style={styles.noticeHost}>
        <BuyerConnectionNotice
          variant={isConnectionFailure(query.error) ? "connection" : "server"}
          onRetry={() => query.refetch()}
          testID="public-experience-connection-notice"
        />
      </View>
    );
  }

  if (routeState === "loading") {
    return (
      <View style={styles.stateHost}>
        <ActivityIndicator />
        <Text style={styles.stateText}>Loading experience…</Text>
      </View>
    );
  }


  const payload = query.data;
  if (payload === null || payload === undefined) {
    return (
      <View style={styles.stateHost}>
        <Text style={styles.stateTitle}>Experience not found</Text>
        <Text style={styles.stateText}>
          This experience may not be live yet, or the link is wrong.
        </Text>
      </View>
    );
  }

  return (
    <ResolvedExperiencePage
      sitePrefill={sitePrefill}
      payload={payload}
      brandSlug={typeof brandSlug === "string" ? brandSlug : ""}
      experienceSlug={typeof experienceSlug === "string" ? experienceSlug : ""}
      socialProof={socialProofQuery.data ?? null}
      muted={muted}
      onToggleMute={handleToggleMute}
      onClose={handleClose}
      onShare={handleShare}
      shareModalVisible={shareModalVisible}
      onCloseShareModal={() => setShareModalVisible(false)}
      safeAreaTop={insets.top}
      contentBottomInset={space[4]}
      router={router}
    />
  );
}

const ResolvedExperiencePage: React.FC<{
  payload: NonNullable<ReturnType<typeof usePublicExperienceBySlug>["data"]>;
  brandSlug: string;
  experienceSlug: string;
  /** ORCH-1339 — route-fetched social proof (props-only into the shared body). */
  socialProof: SocialProofSummary | null;
  muted: boolean;
  onToggleMute: () => void;
  onClose: () => void;
  onShare: () => void;
  shareModalVisible: boolean;
  onCloseShareModal: () => void;
  safeAreaTop: number;
  contentBottomInset: number;
  router: ReturnType<typeof useRouter>;
  /** #4453 milestone 5 — a Mingla website's pre-fill. */
  sitePrefill: ExperiencePrefill;
}> = ({
  sitePrefill,
  payload,
  brandSlug,
  experienceSlug,
  socialProof,
  muted,
  onToggleMute,
  onClose,
  onShare,
  shareModalVisible,
  onCloseShareModal,
  safeAreaTop,
  contentBottomInset,
  router,
}) => {
  const experience = payload.experience;
  const brand = payload.brand;
  const { isDesktop } = useResponsiveLayout();
  const engagementScope = useMemo<OfferingEngagementScope>(
    () => ({
      brandId: brand.id,
      entityType: "experience",
      entityId: experience.id,
    }),
    [brand.id, experience.id],
  );
  useEffect(() => {
    void captureOfferingPageView(engagementScope);
  }, [engagementScope]);

  // ORCH-1138 Leg 3 — resolve brand theme + per-experience overrides → palette.
  const theme = useMemo(
    () => resolveTheme(brand.theme ?? null, experience.themeOverrides ?? null),
    [brand.theme, experience.themeOverrides],
  );
  const palette = useMemo(() => createThemePalette(theme), [theme]);
  const messageOffering = useMemo(
    () => ({
      id: experience.id,
      title: experience.title,
      kind: "experience" as const,
      startsAt: null,
      // #4969: past from the shared verdict (dates' END + status).
      when: ((): "past" | "upcoming" => {
        const kind = offeringAcquisitionState(
          experienceCurrencyFacts(experience),
          Date.now(),
          "fresh",
        ).kind;
        return kind === "ended" || kind === "cancelled" ? "past" : "upcoming";
      })(),
    }),
    [experience],
  );
  const surface = useMemo(() => resolveOfferingSurface(theme), [theme]);
  const followerCountQuery = useBrandFollowerCount(brand.id);

  // ORCH-1342 [web-see-whos-going-funnel] — the buyer-web install gate (DESIGN
  // §3). Wired WEB-ONLY (SPEC §4.4.1): on business native the prop is not
  // passed → inert cluster (DESIGN §1.5, no dead tap).
  const [gateVisible, setGateVisible] = useState<boolean>(false);
  const gateEntity = useMemo<GuestFunnelEntity>(
    () => ({ entityType: "experience", brandSlug, entitySlug: experienceSlug }),
    [brandSlug, experienceSlug],
  );
  const gateVariant: "phone_panel" | "desktop_qr" = isDesktop
    ? "desktop_qr"
    : "phone_panel";
  const handleSeeWhosGoingWeb = useCallback((): void => {
    // §4.4.3 (a) — fired on the affordance tap, BEFORE the gate opens.
    captureWeb("see_whos_going_clicked", {
      entity_type: "experience",
      event_id: experience.id,
      variant: gateVariant,
    });
    setGateVisible(true);
  }, [experience.id, gateVariant]);
  const onSeeWhosGoingProp =
    Platform.OS === "web" ? handleSeeWhosGoingWeb : undefined;
  useThemeFont(theme.fontFamilyValue);
  const boldFamily = boldFontFamily(theme);
  const boldFace = themeFontFace(boldFamily);
  useThemeFont(boldFamily);

  // float→dock Reserve pill visibility (mirror the trip route 1:1).
  const [dockTopY, setDockTopY] = useState<number | null>(null);
  const [scrollY, setScrollY] = useState<number>(0);
  const [viewportH, setViewportH] = useState<number>(0);
  const handleDockLayout = useCallback((e: LayoutChangeEvent): void => {
    setDockTopY(e.nativeEvent.layout.y);
  }, []);
  const handleScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>): void => {
      setScrollY(e.nativeEvent.contentOffset.y);
    },
    [],
  );
  const handleScrollLayout = useCallback((e: LayoutChangeEvent): void => {
    setViewportH(e.nativeEvent.layout.height);
  }, []);
  const REVEAL_MARGIN = 24;
  const floatingPillVisible =
    dockTopY === null || viewportH === 0
      ? true
      : dockTopY > scrollY + viewportH - REVEAL_MARGIN;

  // adaptive reservation state
  const [pickerVisible, setPickerVisible] = useState<boolean>(false);
  // #4969: END-based through the shared adapter; re-checked when the last
  // date ends while the page is open.
  const [endingClockMs, setEndingClockMs] = useState<number>(() => Date.now());
  const currencyFacts = useMemo(
    () => experienceCurrencyFacts(experience),
    [experience],
  );
  const isEnded = isOfferingEnded(currencyFacts, endingClockMs, "fresh");
  // #4969 (P3-1): the dates the page may offer are the ones that have not
  // ENDED (isOccurrenceBookable, the same verdict as Explorer and the server),
  // so an open-daily experience never lists a past day as a tappable date.
  // Every reader below (date strip, inline picker, Reserve sheet, website
  // prefill, straight-to-cart) takes this list, never experience.dates.
  const currentDates = useMemo(
    () => experience.dates.filter((d) => isOccurrenceBookable(d, endingClockMs)),
    [experience.dates, endingClockMs],
  );
  // Each date as its own facts, so the clock ticks at the END of every date
  // shown (a day drops off the strip the moment it ends), not only the last.
  const dateEndFacts = useMemo<OfferingCurrencyFacts[]>(
    () => experience.dates.map((d) => ({ occurrences: [{ id: d.id, startAt: d.startAt, endAt: d.endAt }] })),
    [experience.dates],
  );
  useEffect(() => {
    if (isEnded) return;
    const delay = nextOfferingEndDelayMs(dateEndFacts, Date.now());
    if (delay === null) return;
    const timer = setTimeout(() => setEndingClockMs(Date.now()), delay + 50);
    return () => clearTimeout(timer);
  }, [dateEndFacts, isEnded, endingClockMs]);
  // #4453 milestone 5 — a website link naming a date (and slot) opens the
  // picker ONCE with that occurrence chosen, so the hand-off lands pre-filled.
  const sitePrefillDate = useMemo(
    () => matchExperienceDate(currentDates, sitePrefill, experience.timezone),
    [currentDates, experience.timezone, sitePrefill],
  );
  const sitePrefillOpened = useRef(false);
  useEffect(() => {
    if (sitePrefillOpened.current || !sitePrefillDate) return;
    sitePrefillOpened.current = true;
    setPickerVisible(true);
  }, [sitePrefillDate]);
  const ticket = experience.ticket;
  const isSoldOut =
    ticket !== null &&
    !ticket.isUnlimited &&
    ticket.quantityTotal !== null &&
    ticket.ticketsRemaining !== null &&
    ticket.ticketsRemaining <= 0;

  const openDaily = isOpenDaily(experience);
  const bookable = useMemo(
    () => bookableDates(currentDates, endingClockMs),
    [currentDates, endingClockMs],
  );
  // The picker opens when there's >1 bookable occurrence OR it's open-daily;
  // exactly 1 / 0 → straight to cart (auto-select the single occurrence).
  const reserveMode: ExperienceReserveMode = openDaily ? "open-daily" : "slots";
  const usesPicker = openDaily || bookable.length > 1;
  const insetsBottom = useSafeAreaInsets().bottom;

  // ---- price + CTA (single CTA — no split, SC-5) ----
  // ORCH-1147/1153 WS3: display the SERVER all-in (fetchTierAllInCents →
  // pg_public_event_tier_allin → ticket.priceAllInGbp), never the bare base under
  // the "All-in, taxes included" caption (the WYSIWYP breach). priceAllInGbp is in
  // MAJOR units (publicExperienceService.ts: allInCents / 100) whereas priceCents
  // is MINOR units; formatExpPrice divides by 100 (expects cents), so the all-in
  // must be ×100 back to cents before formatting. Falls back to priceCents when
  // the all-in is absent (RPC miss) or 0 — so an absorb-fee brand where
  // all-in === base renders identically to today (no 100× / wrong-field regression).
  const expDisplayCents: number | null =
    ticket === null
      ? null
      : typeof ticket.priceAllInGbp === "number" && ticket.priceAllInGbp > 0
        ? Math.round(ticket.priceAllInGbp * 100)
        : ticket.priceCents;
  const expBasisLabel = (() => {
    const basis = ticket?.priceBasis;
    if (basis === "group") return "per group";
    if (basis === "block") {
      const n =
        typeof ticket?.blockMinutes === "number" && ticket.blockMinutes > 0
          ? ticket.blockMinutes
          : 60;
      return `per ${n} min`;
    }
    return "per person";
  })();
  const expPrice =
    expDisplayCents !== null && expDisplayCents > 0
      ? `${formatExpPrice(expDisplayCents, ticket!.currency)} ${expBasisLabel}`
      : ticket !== null
        ? "Free"
        : "";
  const expCta: CtaState = isEnded
    ? { kind: "unavailable", title: "Ended", subline: null, tappable: false }
    : isSoldOut
      ? { kind: "unavailable", title: "Sold out", subline: null, tappable: false }
      : !experience.bookable
        ? {
            kind: "unavailable",
            title: "Booking unavailable",
            subline: "The organizer is finishing payment setup.",
            tappable: false,
          }
        : ticket === null
          ? {
              kind: "unavailable",
              title: "Not on sale yet",
              subline: null,
              tappable: false,
            }
          : expPrice === "Free"
            ? { kind: "free", label: "Reserve", tappable: true }
            : {
                kind: "buy",
                label: "Reserve",
                price: usesPicker ? `From ${expPrice}` : expPrice,
                tappable: true,
              };
  const barKicker =
    expPrice === "Free" || expPrice === "" ? null : "All-in, taxes included";

  // issue #4420 — ONE option list for the Reserve sheet and the inline picker.
  const reserveOptions = useMemo(
    () => (

          Array.isArray(experience.options) && experience.options.length > 0
            ? experience.options.map((opt) => ({
                ticketTypeId: opt.ticketTypeId,
                name: opt.name,
                priceCents: opt.priceCents,
                priceAllInCents:
                  typeof opt.priceAllInGbp === "number" && opt.priceAllInGbp > 0
                    ? Math.round(opt.priceAllInGbp * 100)
                    : null,
                currency: opt.currency,
                isFree: opt.isFree,
                isUnlimited: opt.isUnlimited,
                ticketsRemaining: opt.ticketsRemaining,
                quantityTotal: opt.quantityTotal,
                ...(opt.priceBasis !== undefined
                  ? { priceBasis: opt.priceBasis }
                  : {}),
                ...(opt.blockMinutes !== undefined
                  ? { blockMinutes: opt.blockMinutes }
                  : {}),
                ...(opt.minBlocks !== undefined
                  ? { minBlocks: opt.minBlocks }
                  : {}),
                ...(opt.maxBlocks !== undefined
                  ? { maxBlocks: opt.maxBlocks }
                  : {}),
                ...(opt.groupMax !== undefined ? { groupMax: opt.groupMax } : {}),
              }))
            : ticket !== null
              ? [
                  {
                    ticketTypeId: ticket.ticketTypeId,
                    name: ticket.name,
                    priceCents: ticket.priceCents,
                    priceAllInCents: expDisplayCents,
                    currency: ticket.currency,
                    isFree: ticket.isFree,
                    isUnlimited: ticket.isUnlimited,
                    ticketsRemaining: ticket.ticketsRemaining,
                    quantityTotal: ticket.quantityTotal,
                    ...(ticket.priceBasis !== undefined
                      ? { priceBasis: ticket.priceBasis }
                      : {}),
                    ...(ticket.blockMinutes !== undefined
                      ? { blockMinutes: ticket.blockMinutes }
                      : {}),
                    ...(ticket.minBlocks !== undefined
                      ? { minBlocks: ticket.minBlocks }
                      : {}),
                    ...(ticket.maxBlocks !== undefined
                      ? { maxBlocks: ticket.maxBlocks }
                      : {}),
                    ...(ticket.groupMax !== undefined
                      ? { groupMax: ticket.groupMax }
                      : {}),
                  },
                ]
              : undefined
    ),
    [experience.options, ticket, expDisplayCents],
  );
  // issue #4420 — the inline "Book a time" picker's state (the same rules as
  // the sheet: useExperienceReserveState). The glass bar reads its selection.
  const inlineReserve = useExperienceReserveState({
    mode: reserveMode,
    dates: currentDates,
    timezone: experience.timezone,
    eventRemaining: ticket?.ticketsRemaining ?? null,
    unitAllInCents: expDisplayCents,
    currency: ticket?.currency ?? null,
    options: reserveOptions,
    spacingMinutes: experience.spacingMinutes ?? 30,
    minNoticeMinutes: experience.minNoticeMinutes ?? 120,
    eventId: experience.id,
    capacityScope: experience.capacityScope ?? "total",
    fetchSlotAvailability: fetchExperienceSlotAvailability,
    slotFetchEnabled: usesPicker,
  });
  const inlineSelection = inlineReserve.selection;
  // issue #3281 — add-ons picked under the option being booked. Only where
  // the page has a picker (a count to read); otherwise the list stays
  // read-only and checkout offers them.
  const [addOnPicks, setAddOnPicks] = useState<PageAddOnPicks>({});
  const inlinePickOptionId = inlineReserve.selectedOption?.ticketTypeId ?? null;
  const inlinePickQuantity =
    inlineSelection?.quantity ??
    (inlineReserve.isGroupOption || inlineReserve.isBlockOption ? 1 : inlineReserve.party);
  // issue #3281 — no time picker: the buyer sets how many of each option on
  // the page (the slot draws the stepper), then picks add-ons under it.
  const [optionQuantities, setOptionQuantities] = useState<Record<string, number>>({});
  const optionMax = useMemo(() => {
    const out: Record<string, number> = {};
    for (const o of reserveOptions ?? []) {
      out[o.ticketTypeId] =
        o.isUnlimited || o.ticketsRemaining === null
          ? 12
          : Math.max(0, Math.min(12, o.ticketsRemaining));
    }
    return out;
  }, [reserveOptions]);
  const experienceAddOnsSlot = useMemo(
    () =>
      !usesPicker
        ? publicAddOnsPickSlot({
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
            maxQuantityOf: (ticketId) => optionMax[ticketId] ?? 12,
          })
        : publicAddOnsPickSlot({
            picks: addOnPicks,
            onPick: (ticketId, next) =>
              setAddOnPicks((prev) => {
                if (prev[ticketId] === next) return prev;
                const out: Record<string, PageAddOnPicks[string]> = { ...prev };
                if (next === undefined || next.length === 0) delete out[ticketId];
                else out[ticketId] = next;
                return out;
              }),
            quantityOf: (ticketId) =>
              ticketId === inlinePickOptionId ? inlinePickQuantity : 0,
          }),
    [addOnPicks, usesPicker, inlinePickOptionId, inlinePickQuantity, optionQuantities, optionMax],
  );
  const inlineSummary = useMemo((): string | null => {
    const date = inlineReserve.selectedDate;
    if (inlineSelection === null || date === null) return null;
    const tz = experience.timezone;
    if (reserveMode === "slots") {
      return [experienceShortDayLabel(date.startAt, tz), experienceStartTimeLabel(date.startAt, tz)]
        .filter((p) => p.length > 0)
        .join(" · ");
    }
    const parts = [experienceShortDayLabel(date.startAt, tz)];
    if (inlineReserve.selectedMinute !== null) {
      parts.push(formatExperienceMinute(inlineReserve.selectedMinute));
    }
    parts.push(
      `${inlineReserve.party} ${inlineReserve.party === 1 ? "person" : "people"}`,
    );
    return parts.filter((p) => p.length > 0).join(" · ");
  }, [
    inlineSelection,
    inlineReserve.selectedDate,
    inlineReserve.selectedMinute,
    inlineReserve.party,
    experience.timezone,
    reserveMode,
  ]);

  // issue #2101 [named-buyer checkout] — one exhaustive route action state for
  // EVERY purchase entry this route owns (desktop control, docked bar, floating
  // pill, adaptive picker). `unrestricted` / `allowed` keep today's price,
  // quantity, picker and route-param behavior byte-compatible.
  const experienceAccess = usePublicTicketCheckoutRouteAccess(experience.id);
  // Canonical post-sign-in return target, built ONLY with the canonical path
  // helper. `experiencePublicPath` throws on an empty segment, so an empty slug
  // constructs NO `next` and resumes at bare `/auth`.
  const experienceSignInResumeHref = useMemo<string>(() => {
    try {
      return `/auth?next=${encodeURIComponent(
        experiencePublicPath({ brandSlug, experienceSlug }),
      )}`;
    } catch {
      return "/auth";
    }
  }, [brandSlug, experienceSlug]);

  // ---- straight-to-cart routing (with optional eventDateId + quantity) ----
  const goToCart = useCallback(
    (selection?: ExperienceReserveSelection): void => {
      // issue #2101 — fail closed at the route, before any checkout navigation.
      if (experienceAccess.requiresSignIn) {
        // #3187 P2-1 — a share recipient's Reserve intent (no-op off a shared link).
        recordShareDestination("book_experience");
        void captureOfferingCta(engagementScope, "book");
        router.push(experienceSignInResumeHref as never);
        return;
      }
      if (experienceAccess.blocked) return;
      recordShareDestination("book_experience");
      void captureOfferingCta(engagementScope, "book");
      const routeParams: Record<string, string> = {};
      if (selection !== undefined) {
        // issue #3281 — the pick's date, start, option and quantity always
        // ride, so checkout opens with the chosen option in the cart.
        Object.assign(routeParams, experienceSelectionRouteParams(selection));
        // The add-ons picked under the chosen option ride the same hand-off
        // (`addOns=`).
        const pickedOn = usesPicker
          ? (selection.ticketTypeId ?? ticket?.ticketTypeId ?? null)
          : null;
        const picked =
          pickedOn !== null ? encodeAddOnPicks({ [pickedOn]: addOnPicks[pickedOn] ?? [] }) : "";
        if (picked.length > 0) {
          routeParams.addOns = picked;
          if (selection.ticketTypeId === undefined && pickedOn !== null) {
            routeParams.ticketTypeId = pickedOn;
          }
        }
      }
      // issue #3281 — no time picker: the counts and add-ons set under each
      // option on the page ride the same `seed` / `addOns` pair the event
      // checkout reads, so checkout opens with the same cart.
      if (!usesPicker) {
        const seed = encodeCartSeed(optionQuantities);
        if (seed.length > 0) {
          routeParams.seed = seed;
          const chosenPicks: Record<string, PageAddOnPicks[string]> = {};
          for (const id of Object.keys(optionQuantities)) {
            if ((optionQuantities[id] ?? 0) > 0 && addOnPicks[id] !== undefined) {
              chosenPicks[id] = addOnPicks[id];
            }
          }
          const picked = encodeAddOnPicks(chosenPicks);
          if (picked.length > 0) routeParams.addOns = picked;
        }
      }
      router.push(
        {
          pathname: experienceCheckoutPath(experience.id),
          params: routeParams,
        } as never,
      );
    },
    [
      router,
      experience.id,
      addOnPicks,
      optionQuantities,
      usesPicker,
      ticket,
      experienceAccess.requiresSignIn,
      experienceAccess.blocked,
      experienceSignInResumeHref,
      engagementScope,
    ],
  );

  // Reserve tap — ADAPTIVE (SC-3): >1 / open-daily → picker; ===1 auto-select;
  // 0 / single → straight to cart with NO eventDateId (byte-identical).
  const handleReserve = useCallback((): void => {
    // issue #2101 — an anonymous named-buyer state goes STRAIGHT to sign-in
    // rather than exposing a stale picker selection; restricted / loading /
    // error no-op so the picker cannot open at all.
    if (experienceAccess.requiresSignIn) {
      recordShareDestination("book_experience");
      void captureOfferingCta(engagementScope, "book");
      router.push(experienceSignInResumeHref as never);
      return;
    }
    if (experienceAccess.blocked) return;
    // issue #4420 — a complete inline pick goes straight to checkout with the
    // same hand-off the sheet builds.
    if (usesPicker && inlineSelection !== null) {
      goToCart(inlineSelection);
      return;
    }
    if (usesPicker) {
      setPickerVisible(true);
      return;
    }
    if (bookable.length === 1) {
      goToCart({ eventDateId: bookable[0].id, quantity: 1 });
      return;
    }
    goToCart(); // single / no-date supply → no eventDateId
  }, [
    usesPicker,
    inlineSelection,
    bookable,
    goToCart,
    router,
    experienceAccess.requiresSignIn,
    experienceAccess.blocked,
    experienceSignInResumeHref,
    engagementScope,
  ]);

  const handlePickerConfirm = useCallback(
    (selection: ExperienceReserveSelection): void => {
      setPickerVisible(false);
      goToCart(selection);
    },
    [goToCart],
  );

  const handleViewBrand = (): void => {
    if (brandSlug.length > 0) {
      recordShareDestination("view_brand");
      // #4037 decision 5 — opening the brand is engagement on this page.
      void captureOfferingCta(engagementScope, "view_brand");
      router.push(`/b/${brandSlug}` as never);
    }
  };

  // #4037 decision 5 — a share tap is engagement on this page.
  const handleShareTap = (): void => {
    void captureOfferingCta(engagementScope, "share");
    onShare();
  };

  // state banner (sold out / ended / unavailable) rendered above the body.
  const stateBanner = isEnded ? (
    <View style={[styles.banner, { backgroundColor: palette.card }]}>
      <Text style={[styles.bannerText, { color: palette.secondaryText }]}>
        THIS EXPERIENCE HAS ENDED
      </Text>
    </View>
  ) : isSoldOut ? (
    <View style={[styles.banner, { backgroundColor: palette.card }]}>
      <Text style={[styles.bannerText, { color: palette.secondaryText }]}>
        SOLD OUT
      </Text>
    </View>
  ) : !experience.bookable ? (
    <View style={[styles.banner, { backgroundColor: palette.card }]}>
      <Text style={[styles.bannerText, { color: palette.secondaryText }]}>
        BOOKING UNAVAILABLE RIGHT NOW
      </Text>
    </View>
  ) : null;

  // ORCH-1186 Fix 1 — the open-daily/availability strip moved INTO the shared
  // ExperienceOfferingBody (one adaptive banner, all cases, every surface). The
  // route no longer injects `availabilityBlock`.

  // desktop sticky-panel Reserve control (phone uses the floating bar).
  // issue #2101 — offering-native unavailability keeps PRIORITY; only an
  // otherwise-tappable CTA is converted to the bounded restricted/checking
  // state. `sign_in_required` stays ACTIONABLE (it routes to sign-in).
  const accessGatedExpCta = useMemo<CtaState>(() => {
    if (!experienceAccess.blocked) return expCta;
    if (expCta.kind === "unavailable") return expCta;
    return {
      kind: "unavailable",
      title:
        experienceAccess.state === "restricted"
          ? "Restricted sale"
          : "Checking this sale",
      subline: null,
      tappable: false,
    };
  }, [expCta, experienceAccess.blocked, experienceAccess.state]);
  const reserveTappable = accessGatedExpCta.tappable;
  const reserveControl = (
    <View>
      <Pressable
        onPress={reserveTappable ? handleReserve : undefined}
        disabled={!reserveTappable}
        accessibilityRole="button"
        accessibilityState={{ disabled: !reserveTappable }}
        accessibilityLabel={
          reserveTappable
            ? `Reserve your spot on ${experience.title}`
            : ctaUnavailableLabel(accessGatedExpCta)
        }
        style={[
          styles.deskReserve,
          reserveTappable
            ? accentFill(palette)
            : { backgroundColor: palette.card, borderColor: palette.panelBorder, borderWidth: 1 },
        ]}
        testID="orch-1138-experience-desk-reserve"
      >
        <Text
          style={[
            styles.deskReserveText,
            { color: reserveTappable ? palette.accentText : palette.tertiaryText },
            boldFace,
          ]}
        >
          {reserveTappable
            ? expPrice === "Free" || expPrice === ""
              ? "Reserve"
              : `Reserve · ${expCta.kind === "buy" ? expCta.price : expPrice}`
            : ctaUnavailableLabel(accessGatedExpCta)}
        </Text>
      </Pressable>
      <Text style={[styles.deskReassure, { color: palette.tertiaryText }]}>
        Free to hold · all-in, taxes included
      </Text>
    </View>
  );

  // issue #4420 — the inline "Book a time" picker, only where a choice exists
  // (several occurrences or open daily) and the experience can be booked.
  const inlinePickerShown = usesPicker && reserveTappable;
  const reservePicker = inlinePickerShown ? (
    <View nativeID="experience-book-a-time">
      <ExperienceInlinePicker
        state={inlineReserve}
        mode={reserveMode}
        dates={currentDates}
        timezone={experience.timezone}
        palette={palette}
        theme={theme}
        currency={ticket?.currency ?? null}
      />
    </View>
  ) : undefined;
  // issue #4420 — the glass bar: nothing picked → "From …" · Choose a time
  // (web scrolls to the picker, native opens the Reserve sheet); a complete
  // pick → the total · the day, time and people · Continue (straight to
  // checkout with the shared hand-off).
  const handleChooseTime = useCallback((): void => {
    if (Platform.OS === "web" && typeof document !== "undefined") {
      const el = document.getElementById("experience-book-a-time");
      if (el !== null && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
    }
    handleReserve();
  }, [handleReserve]);
  const glassBar = (() => {
    if (accessGatedExpCta.kind === "unavailable") {
      return {
        title: accessGatedExpCta.title,
        subtitle: accessGatedExpCta.subline,
        cta: null as string | null,
        onPress: undefined as (() => void) | undefined,
      };
    }
    if (inlinePickerShown && inlineSelection !== null) {
      return {
        title: inlineReserve.total ?? (expPrice.length > 0 ? expPrice : "Reserve"),
        subtitle: inlineSummary,
        cta: "Continue",
        onPress: handleReserve,
      };
    }
    if (inlinePickerShown) {
      return {
        title: accessGatedExpCta.kind === "buy" ? accessGatedExpCta.price : "Free",
        subtitle: barKicker,
        cta: "Choose a time",
        onPress: handleChooseTime,
      };
    }
    return {
      title: accessGatedExpCta.kind === "buy" ? accessGatedExpCta.price : "Free",
      subtitle: barKicker,
      cta: accessGatedExpCta.kind === "buy" || accessGatedExpCta.kind === "free"
        ? accessGatedExpCta.label
        : "Reserve",
      onPress: handleReserve,
    };
  })();

  // DOCKED Reserve CTA — LAST phone-body child (single CTA, no split).
  const dockedReserve = !isDesktop ? (
    <TripReserveBar
      cta={accessGatedExpCta}
      palette={palette}
      theme={theme}
      surface={surface}
      kicker={barKicker}
      fontFamily={boldFamily}
      onPress={handleReserve}
      variant="docked"
      onDockLayout={handleDockLayout}
      testID="orch-1138-experience-reserve-bar"
    />
  ) : undefined;

  return (
    <View style={[styles.host, { backgroundColor: palette.page }]}>
      <ExperiencePreview
        experience={experience}
        brand={brand}
        palette={palette}
        theme={theme}
        muted={muted}
        onToggleMute={onToggleMute}
        onClose={onClose}
        onShare={handleShareTap}
        onViewBrand={handleViewBrand}
        presentedByFollow={
          <>
          <React.Suspense fallback={null}>
            <PresentedByFollowAndMessage
              brandId={brand.id}
              brandName={brand.name}
              brandSlug={brand.slug}
              palette={palette}
              theme={theme}
              offering={messageOffering}
              resumePath={`/exp/${brand.slug}/${experience.slug}`}
            />
          </React.Suspense>
          {/* #5022 — only when this experience counts toward the host's loyalty card. */}
          <React.Suspense fallback={null}>
            <BuyerLoyaltyLine
              brandId={brand.id}
              eventId={experience.id}
              colors={palette}
            />
          </React.Suspense>
          </>
        }
        presentedByFollowerCount={
          followerCountQuery.isError ? null : (followerCountQuery.data ?? null)
        }
        presentedByFollowerCountLoading={
          followerCountQuery.isPending && !followerCountQuery.isError
        }
        stateBanner={stateBanner}
        reserveControl={reserveControl}
        contentBottomInset={contentBottomInset}
        safeAreaTop={safeAreaTop}
        // ORCH-1339 — cross-entity social proof (server-gated payload).
        socialProof={socialProof}
        // ORCH-1342 — web-only "See who's going" → install gate (undefined on
        // business native → inert cluster, DESIGN §1.5).
        onSeeWhosGoing={onSeeWhosGoingProp}
        dockedReserve={dockedReserve}
        reservePicker={reservePicker}
        addOnsSlot={experienceAddOnsSlot}
        addOnsPickOnPage={!usesPicker}
        onScroll={handleScroll}
        onScrollViewLayout={handleScrollLayout}
        testID="orch-1138-experience-preview"
      />

      {/* ORCH-1342 — the ONE web install gate. Conditionally rendered so the
          lazy chunk fetches ONLY on the first open (hidden ⇒ nothing in the
          tree — the COMMS-0084 no-residue posture holds by construction). */}
      {SHOW_PRE_PURCHASE_APP_BOX && gateVisible ? (
        <React.Suspense fallback={null}>
          <SeeWhosGoingGate
            visible={gateVisible}
            onClose={() => setGateVisible(false)}
            entity={gateEntity}
            eventId={experience.id}
            guestSample={socialProof?.sample ?? []}
            palette={palette}
            theme={theme}
          />
        </React.Suspense>
      ) : null}

      {brandSlug.length > 0 && experienceSlug.length > 0 ? (
        <ShareModal
          visible={shareModalVisible}
          onClose={onCloseShareModal}
          url={experiencePublicUrl({ brandSlug, experienceSlug })}
          contentKind="experience"
          title={experience.title}
          description={experience.description?.slice(0, 200) ?? undefined}
        />
      ) : null}

      {/* issue #4420 — the GLASS BAR (phone: shown while the docked CTA is
          off-screen; desktop: bottom-right). It names the next step and
          updates live with the inline pick. */}
      {isDesktop || floatingPillVisible ? (
        <View
          style={
            // issue #4420 audit — desktop docks the bar in the left flyer
            // column, never over the right column's text.
            isDesktop
              ? premiumDesktopBarDockStyle(22 + insetsBottom)
              : [styles.glassWrap, { bottom: 12 + insetsBottom }]
          }
          pointerEvents="box-none"
        >
          <OfferingGlassBar
            palette={palette}
            theme={theme}
            title={glassBar.title}
            subtitle={glassBar.subtitle}
            ctaLabel={glassBar.cta}
            onPress={glassBar.onPress}
            testID="orch-1138-experience-reserve-bar"
            actionTestID="orch-1138-experience-reserve-bar-action"
          />
        </View>
      ) : null}

      {/* ADAPTIVE Reserve picker (slots / open-daily) — selection only. */}
      <ExperienceReservePicker
        visible={pickerVisible}
        mode={reserveMode}
        initialDateId={sitePrefillDate?.id ?? null}
        initialParty={sitePrefill.guests}
        dates={currentDates}
        timezone={experience.timezone}
        palette={palette}
        fontFamily={boldFamily}
        eventRemaining={ticket?.ticketsRemaining ?? null}
        unitAllInCents={expDisplayCents}
        currency={ticket?.currency ?? null}
        spacingMinutes={experience.spacingMinutes ?? 30}
        minNoticeMinutes={experience.minNoticeMinutes ?? 120}
        eventId={experience.id}
        capacityScope={experience.capacityScope ?? "total"}
        options={reserveOptions}
        onCancel={() => setPickerVisible(false)}
        onConfirm={handlePickerConfirm}
      />
    </View>
  );
};

function ctaUnavailableLabel(cta: CtaState): string {
  return cta.kind === "unavailable" ? cta.title : "Booking unavailable";
}

function formatExpPrice(priceCents: number, currency: string): string {
  try {
    return withCurrencyGlyph(
      new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: currency || "USD",
        ...priceDecimals(priceCents / 100),
      }).format(priceCents / 100),
      currency,
    );
  } catch {
    return `${(priceCents / 100).toFixed(priceFallbackDecimals(priceCents / 100))} ${currency}`;
  }
}

const styles = StyleSheet.create({
  host: { flex: 1, position: "relative" },
  stateHost: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: space[7],
    gap: space[4],
    backgroundColor: color.canvas,
  },
  noticeHost: {
    flex: 1,
    backgroundColor: color.canvas,
  },
  stateTitle: {
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: type.h1.fontWeight,
    color: color.text1,
    textAlign: "center",
  },
  stateText: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    color: color.text2,
    textAlign: "center",
  },
  banner: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: 999,
  },
  bannerText: { fontSize: 13, fontWeight: "800", letterSpacing: 0.3 },
  deskReserve: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 16,
    paddingVertical: 16,
    marginTop: 18,
  },
  deskReserveText: { fontSize: 16, fontWeight: "900" },
  deskReassure: { fontSize: 11, textAlign: "center", marginTop: 10 },
  // issue #4420 — the glass bar wrappers (phone gutter; desktop in the flyer column).
  glassWrap: {
    position: "absolute",
    left: 12,
    right: 12,
    zIndex: 6,
  },
});

// issue #4420 — the Host app's real glass for the shared public page.
export default function PublicExperienceRoute(): React.ReactElement {
  return (
    <PublicGlassProvider>
      <PublicExperienceRouteBody />
    </PublicGlassProvider>
  );
}
