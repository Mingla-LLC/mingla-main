/**
 * /t/[brandSlug]/[tripSlug] — public buyer-anon trip detail route.
 * Tr2 (ORCH-0859). ORCH-1138 [trip-page-redesign] rebuilds this onto the shared
 * Direction-A foundation (@mingla/offering-rendering): the cover hero, body-level
 * fixed chrome, brand-themed palette, count-aware galleries, and the responsive
 * desktop two-column sticky booking panel now live in TripPreview's FOUNDATION
 * mode (composed via ParallaxCoverShell). This route resolves the brand theme →
 * palette → surface, owns checkout/share/mute state, and feeds them down.
 *
 * Anon-tolerant per feedback_anon_buyer_routes.md: no useAuth on this page.
 * The "no sign-in redirect" guarantee is enforced at the ROOT layout by the
 * `PUBLIC_BUYER_ROUTE_PREFIXES` allowlist in coldLoadAuthGates.ts (ORCH-1115) —
 * the `/t/` prefix is exempted from the ORCH-1102 unauthenticated redirect, so a
 * logged-out guest with the share link sees this page (NOT the sign-in wall).
 * (Living OUTSIDE app/(tabs)/ is no longer sufficient on its own — ORCH-1102
 * moved the redirect to the root layout that wraps every route.)
 *
 * Lives OUTSIDE app/(tabs)/ — same as /e/, /b/, /checkout/.
 */

// orch-strict-grep-allow safearea-on-fullscreen-routes — design-intent full-bleed cover on the public trip share-link page (mirrors /e/{brandSlug}/{eventSlug}); the buyer-facing banner aesthetic is intentional. TripPreview renders the cover full-bleed to the screen edge by design; status-bar overlap is the chosen look. Per ORCH-0859 [Tr2 Minimum Viable Trip] REWORK 5b operator design ruling 2026-05-17 (QA report §1, pattern parity with screenshot 17-PUBLIC-EVENT-PAGE.png). ORCH-0874 preserves this; ORCH-1138 keeps the full-bleed cover via the ParallaxCoverShell foundation, chrome absolute-positioned over the cover, no SafeScreen wrapping.

// orch-strict-grep-allow fullscreen-route-must-scroll — the three centred `stateHost`
// branches are ActivityIndicator + Text only: there is no control to be stranded from.
// The file's single Pressable is in `ResolvedTripPage`, which renders inside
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
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { space, type, color } from "../../../src/constants/designSystem";
import {
  boldFontFamily,
  createThemePalette,
  resolveOfferingSurface,
  resolveTheme,
  useResponsiveLayout,
  useTripOfferingState,
  TripReserveBar,
  type CtaState,
  type SocialProofSummary,
  type TripPaymentPlanChoice,
  type TripReserveLine,
} from "@mingla/offering-rendering";
import { useThemeFont } from "../../../src/theme/useThemeFont";
import { ShareModal } from "../../../src/components/ui/ShareModal";
import { shareCanonicalPublicPageOnWeb } from "../../../src/utils/shareCanonicalPublicPageOnWeb";
import {
  tripCheckoutPath,
  tripPublicPath,
  tripPublicUrl,
} from "../../../src/constants/publicUrls";
import {
  publicAddOnsPickSlot,
  type PageAddOnPicks,
} from "../../../src/components/addOns/publicAddOnsSlot";
import { withPackageAddOns } from "../../../src/components/trip/tripPackageAddOns";
// issue #2101 [named-buyer checkout] — the platform-resolved route access
// adapter. On web it projects the ONE bounded server eligibility state; on
// native it is a legacy pass-through, so this shared route source compiles to
// unchanged native behavior. Advisory only: the server is authoritative.
// The notice itself mounts in TripCheckoutFlow (the content flow), not here.
import { usePublicTicketCheckoutRouteAccess } from "../../../src/hooks/usePublicTicketCheckoutRouteAccess";
import {
  BuyerConnectionNotice,
  preloadBuyerConnectionNotice,
} from "../../../src/components/buyer/BuyerConnectionNotice";
import { isConnectionFailure } from "../../../src/services/connectionFailure";
import { usePublicTripBySlug } from "../../../src/hooks/usePublicTripBySlug";
import { usePublicTripGuide } from "../../../src/hooks/usePublicTripGuide";
import { useTripTierAllIn } from "../../../src/hooks/useTripTierAllIn";
// ORCH-1339 — cross-entity social proof (pg_public_social_proof, ORCH-1338;
// anon-safe RPC — this is an anon buyer route, ungated per ORCH-1004).
import { useQuery } from "@tanstack/react-query";
import {
  fetchSocialProof,
  socialProofKeys,
} from "../../../src/services/socialProofService";
// META-ORCH-1187 LEG 2 — buyer-web public-offering view capture (web-only).
// ISSUE-865 WP-C — ad click-id capture + PageView/ViewContent pixels (web-only).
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
import { TripPreview } from "../../../src/components/offering/LazyPublicParts";
import { SHOW_PRE_PURCHASE_APP_BOX } from "../../../src/components/event/prePurchaseAppBox";
import { useBrandFollowerCount } from "../../../src/hooks/useBrandFollowerCount";
// ORCH-1342 [web-see-whos-going-funnel] — the buyer-web install gate (DESIGN
// §3). LAZY (ORCH-1083 budget): tap-opened, never boot-path — a static import
// re-enters the eager __common chunk and fails the budget gate.
import type { GuestFunnelEntity } from "../../../src/services/guestFunnelLink";

const SeeWhosGoingGate = React.lazy(
  () => import("../../../src/components/event/SeeWhosGoingGate"),
);
// #4111 D6 — Follow + Message on the organiser row (lazy: reads the viewer
// and loads the message sheet only when needed; this route stays anon).
const PresentedByFollowAndMessage = React.lazy(
  () => import("../../../src/components/brandContact/PresentedByFollowAndMessage"),
);
import {
  buildTripOfferingBrand,
  buildTripOfferingData,
} from "../../../src/components/trip/tripOfferingAdapter";
import {
  collapseTripPlanChoice,
  resolveTripReserveChoice,
} from "../../../src/components/trip/tripCartPlanChoice";
import { recordShareDestination } from "../../../src/analytics/shareDestination";
import {
  captureOfferingCta,
  captureOfferingPageView,
  type OfferingEngagementScope,
} from "../../../src/services/offeringEngagementCapture";
// #3372 — naira shows "₦", not "NGN", on the public trip page (#3341 rule).
import { withCurrencyGlyph } from "@mingla/offering-rendering/currencyGlyph";
// #3645 — the headline price never rounds a .50 price up past the charge.
import {
  priceDecimals,
  priceFallbackDecimals,
} from "@mingla/offering-rendering/priceDecimals";
// issue #3284 — the refund ladder's chunk starts with this page's data fetch.
import { loadOfferingRefundLadder } from "@mingla/offering-rendering/LazyOfferingRefundLadder";
import { accentFill, themeFontFace } from "@mingla/offering-rendering/themeAccentStyle";
import { PublicGlassProvider } from "../../../src/components/offering/PublicGlassProvider";

function PublicTripRouteBody(): React.ReactElement {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{
    brandSlug: string | string[];
    tripSlug: string | string[];
  }>();
  const brandSlug = Array.isArray(params.brandSlug)
    ? params.brandSlug[0]
    : params.brandSlug;
  const tripSlug = Array.isArray(params.tripSlug)
    ? params.tripSlug[0]
    : params.tripSlug;

  const [shareModalVisible, setShareModalVisible] = useState<boolean>(false);
  // ORCH-1138 — cover-video sound state (default muted). The chrome Mute button
  // toggles EventCoverMedia's muted state via this (Q4: no new audio engine).
  const [muted, setMuted] = useState<boolean>(true);
  // ORCH-1130 — the public-page pay-full vs pay-over-time choice. The /t/ route
  // lives OUTSIDE the checkout CartProvider, so the choice is held here and
  // threaded into checkout as a route param on Reserve (the checkout index seeds
  // CartContext.paymentPlanChoice from it). Default "full".
  const [paymentPlanChoice, setPaymentPlanChoice] =
    useState<TripPaymentPlanChoice>("full");

  const query = usePublicTripBySlug(
    typeof brandSlug === "string" ? brandSlug : null,
    typeof tripSlug === "string" ? tripSlug : null,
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

  // META-ORCH-1187 LEG 2 — fire `web_public_offering_viewed` once on mount.
  // Web-only (no-op on native).
  const viewFiredRef = useRef<boolean>(false);
  const parityViewFiredRef = useRef<boolean>(false);
  const adViewContentFiredRef = useRef<boolean>(false);
  useEffect(() => {
    if (viewFiredRef.current) return;
    viewFiredRef.current = true;
    captureWeb("web_public_offering_viewed", {
      offering_type: "trip",
      brand_slug: typeof brandSlug === "string" ? brandSlug : null,
      slug: typeof tripSlug === "string" ? tripSlug : null,
    });
    // ISSUE-865 WP-C — ad click-id capture + consent-gated PageView/ViewContent
    // (web-only, no-op until consent, fail-open).
    captureAdClickIds({
      pageType: "trip",
      brandSlug: typeof brandSlug === "string" ? brandSlug : null,
      entitySlug: typeof tripSlug === "string" ? tripSlug : null,
    });
    fireAdPageView();
  }, [brandSlug, tripSlug]);

  useEffect(() => {
    const payload = query.data;
    if (
      adViewContentFiredRef.current ||
      payload === null ||
      payload === undefined
    ) {
      return;
    }
    const currency = payload.trip.pricingTiers.find(
      (tier) => tier.currency,
    )?.currency;
    const viewContent = buildAdViewContentPayload({
      contentId: payload.trip.id,
      brandId: payload.trip.brandId,
      currency,
      valuesMajor: payload.trip.pricingTiers
        .filter((tier) => tier.currency === currency)
        .map((tier) => tier.priceCents / 100),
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
        kind: "trip",
        entityId: payload.trip.id,
        brandSlug: payload.brand.slug,
        tripSlug: payload.trip.slug,
      },
      state: routeState,
    });
  }, [query.data, routeState]);

  // META-ORCH-1174 Leg B3 — the per-package selection + per-package plan choice
  // (the §10 multi-package box owns the values; the shared state derives the
  // summed all-in / due-today / selected lines). Held here (above the body) so the
  // floating bar + the box read the SAME selection. DEC-B/C/F.
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [planChoiceByTier, setPlanChoiceByTier] = useState<
    Record<string, TripPaymentPlanChoice>
  >({});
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
    (ticketTypeId: string, value: TripPaymentPlanChoice): void => {
      setPlanChoiceByTier((prev) => ({ ...prev, [ticketTypeId]: value }));
    },
    [],
  );

  // META-ORCH-1174 Leg B3 — resolve the server all-in per ticket_type (WYSIWYP) so
  // the §10 box shows what the buyer pays, not the bare base. Keyed on the trip's
  // event id (the trip RPC returns it as `trip.id`).
  const tripEventId =
    query.data?.trip?.id !== undefined && query.data.trip.id.length > 0
      ? query.data.trip.id
      : null;
  const allInQuery = useTripTierAllIn(tripEventId);
  // ORCH-1339 — social proof for the trip's event id. Error/missing → data
  // stays undefined → the momentum unit is omitted (page renders as today).
  const socialProofQuery = useQuery({
    queryKey: socialProofKeys.summary(tripEventId ?? ""),
    enabled: tripEventId !== null,
    staleTime: 60_000,
    queryFn: () => fetchSocialProof(tripEventId as string),
  });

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
      typeof tripSlug === "string"
    ) {
      void shareCanonicalPublicPageOnWeb({
        url: tripPublicUrl({ brandSlug, tripSlug }),
        title: query.data?.trip?.title ?? "Mingla",
        description: query.data?.trip?.description?.slice(0, 200),
      });
      return;
    }
    setShareModalVisible(true);
  }, [brandSlug, query.data?.trip, tripSlug]);

  const handleToggleMute = useCallback((): void => {
    setMuted((m) => !m);
  }, []);

  // #4518 — fetch the designed notice once the page is idle (best effort).
  useEffect(preloadBuyerConnectionNotice, []);

  // #4518 — one notice for a page that could not load (no raw error text).
  // ORCH-0879: supabase-js errors are PostgrestError-shaped objects, not
  // `Error` instances; isConnectionFailure reads them without an instanceof
  // Error gate, so a blocked read still shows the connection notice.
  // Kept on screen while Try again re-reads (the query stays in error until
  // it succeeds), so the buyer sees "Trying again…".
  if (routeState === "error" || (routeState === "loading" && query.isError)) {
    return (
      <View style={styles.noticeHost}>
        <BuyerConnectionNotice
          variant={isConnectionFailure(query.error) ? "connection" : "server"}
          onRetry={() => query.refetch()}
          testID="public-trip-connection-notice"
        />
      </View>
    );
  }

  if (routeState === "loading") {
    return (
      <View style={styles.stateHost}>
        <ActivityIndicator />
        <Text style={styles.stateText}>Loading trip…</Text>
      </View>
    );
  }


  const payload = query.data;
  if (payload === null || payload === undefined) {
    return (
      <View style={styles.stateHost}>
        <Text style={styles.stateTitle}>Trip not found</Text>
        <Text style={styles.stateText}>
          This trip may not be live yet, or the link is wrong.
        </Text>
      </View>
    );
  }

  return (
    <ResolvedTripPage
      payload={payload}
      brandSlug={typeof brandSlug === "string" ? brandSlug : ""}
      tripSlug={typeof tripSlug === "string" ? tripSlug : ""}
      allInByTicketType={allInQuery.data ?? null}
      socialProof={socialProofQuery.data ?? null}
      quantities={quantities}
      onChangeQuantity={handleChangeQuantity}
      planChoiceByTier={planChoiceByTier}
      onChangePlanChoice={handleChangePlanChoice}
      muted={muted}
      onToggleMute={handleToggleMute}
      onClose={handleClose}
      onShare={handleShare}
      paymentPlanChoice={paymentPlanChoice}
      onPaymentPlanChoiceChange={setPaymentPlanChoice}
      shareModalVisible={shareModalVisible}
      onCloseShareModal={() => setShareModalVisible(false)}
      safeAreaTop={insets.top}
      safeAreaBottom={insets.bottom}
      // ORCH-1138 device-rework #3 — the DOCKED Reserve CTA is now the LAST scroll
      // child and carries its OWN safe-area bottom padding, so the scroll content
      // NO LONGER reserves a full bar-sized clearance (that oversized pad was the
      // BLACK VOID Seth flagged). A small tail keeps the last pre-dock content from
      // hiding behind the floating pill at the transition moment.
      contentBottomInset={space[4]}
      router={router}
    />
  );
}

// Split into a child so the theme/palette resolution + hooks run only when a
// payload exists (the early-return state branches above never resolve a theme).
const ResolvedTripPage: React.FC<{
  payload: NonNullable<ReturnType<typeof usePublicTripBySlug>["data"]>;
  brandSlug: string;
  tripSlug: string;
  allInByTicketType: Map<string, number> | null;
  /** ORCH-1339 — route-fetched social proof (props-only into the shared body). */
  socialProof: SocialProofSummary | null;
  quantities: Record<string, number>;
  onChangeQuantity: (ticketTypeId: string, qty: number) => void;
  planChoiceByTier: Record<string, TripPaymentPlanChoice>;
  onChangePlanChoice: (ticketTypeId: string, value: TripPaymentPlanChoice) => void;
  muted: boolean;
  onToggleMute: () => void;
  onClose: () => void;
  onShare: () => void;
  paymentPlanChoice: TripPaymentPlanChoice;
  onPaymentPlanChoiceChange: (value: TripPaymentPlanChoice) => void;
  shareModalVisible: boolean;
  onCloseShareModal: () => void;
  safeAreaTop: number;
  safeAreaBottom: number;
  contentBottomInset: number;
  router: ReturnType<typeof useRouter>;
}> = ({
  payload,
  brandSlug,
  tripSlug,
  allInByTicketType,
  socialProof,
  quantities,
  onChangeQuantity,
  planChoiceByTier,
  onChangePlanChoice,
  muted,
  onToggleMute,
  onClose,
  onShare: onShareRequested,
  paymentPlanChoice,
  onPaymentPlanChoiceChange,
  shareModalVisible,
  onCloseShareModal,
  safeAreaTop,
  safeAreaBottom,
  contentBottomInset,
  router,
}) => {
  const trip = payload.trip;
  const { isDesktop } = useResponsiveLayout();
  // issue #3281 — add-ons picked under each chosen package. They ride the
  // `lines` hand-off to checkout with the package they belong to.
  const [addOnPicks, setAddOnPicks] = useState<PageAddOnPicks>({});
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
  const engagementScope = useMemo<OfferingEngagementScope>(
    () => ({
      brandId: payload.brand.id,
      entityType: "trip",
      entityId: trip.id,
    }),
    [payload.brand.id, trip.id],
  );
  useEffect(() => {
    void captureOfferingPageView(engagementScope);
  }, [engagementScope]);
  // The scope only changes with the trip; a ref keeps the brand link's
  // handler identity unchanged.
  const engagementScopeRef = useRef(engagementScope);
  engagementScopeRef.current = engagementScope;
  // #4037 decision 5 — a share tap is engagement on this page.
  const onShare = useCallback((): void => {
    void captureOfferingCta(engagementScope, "share");
    onShareRequested();
  }, [engagementScope, onShareRequested]);

  // ORCH-1138 — resolve brand theme + per-trip overrides → palette → surface.
  const theme = useMemo(
    () => resolveTheme(payload.brand.theme ?? null, payload.themeOverrides ?? null),
    [payload.brand.theme, payload.themeOverrides],
  );
  const palette = useMemo(() => createThemePalette(theme), [theme]);
  const surface = useMemo(() => resolveOfferingSurface(theme), [theme]);
  const followerCountQuery = useBrandFollowerCount(payload.brand.id);
  const messageOffering = useMemo(
    () => ({
      id: trip.id,
      title: trip.title,
      kind: "trip" as const,
      startsAt: null,
      when:
        trip.status === "ended" || trip.status === "cancelled"
          ? ("past" as const)
          : ("upcoming" as const),
    }),
    [trip.id, trip.status, trip.title],
  );

  // ORCH-1342 [web-see-whos-going-funnel] — the buyer-web install gate (DESIGN
  // §3). Wired WEB-ONLY (SPEC §4.4.1): on business native the prop is not
  // passed → inert cluster (DESIGN §1.5, no dead tap).
  const [gateVisible, setGateVisible] = useState<boolean>(false);
  const gateEntity = useMemo<GuestFunnelEntity>(
    () => ({ entityType: "trip", brandSlug, entitySlug: tripSlug }),
    [brandSlug, tripSlug],
  );
  const gateVariant: "phone_panel" | "desktop_qr" = isDesktop
    ? "desktop_qr"
    : "phone_panel";
  const handleSeeWhosGoingWeb = useCallback((): void => {
    // §4.4.3 (a) — fired on the affordance tap, BEFORE the gate opens.
    captureWeb("see_whos_going_clicked", {
      entity_type: "trip",
      event_id: trip.id,
      variant: gateVariant,
    });
    setGateVisible(true);
  }, [trip.id, gateVariant]);
  const onSeeWhosGoingProp =
    Platform.OS === "web" ? handleSeeWhosGoingWeb : undefined;

  // ORCH-1138 R2 — load the resolved brand font (medium + bold) on demand.
  useThemeFont(theme.fontFamilyValue);
  const boldFamily = boldFontFamily(theme);
  const boldFace = themeFontFace(boldFamily);
  useThemeFont(boldFamily);

  // META-ORCH-1174 Leg A — the ONE normalized body data + brand contract (one
  // build; the SAME object useTripOfferingState reads). The shared body never
  // touches the read hook.
  // Issue #2829 W4 — the trip guide (public read). Loading or failed → no
  // guide sections; the rest of the page never waits on it.
  const guideQuery = usePublicTripGuide(trip.id);
  const data = useMemo(
    () => buildTripOfferingData(trip, payload.bookable !== false, allInByTicketType, guideQuery.data),
    [trip, payload.bookable, allInByTicketType, guideQuery.data],
  );
  const offeringBrand = useMemo(
    () => buildTripOfferingBrand(payload.brand),
    [payload.brand],
  );

  // #3859 — the single-tier desktop layout renders the same payment choice in
  // the package row and the sticky summary. Keep the two existing controls on
  // one value in both directions so the page can never show "Pay in full" beside
  // an installment due-today total (or vice versa). Multi-tier carts keep their
  // independent per-package choices; their sticky summary has no plan selector.
  const soleTierId =
    data.tiers.length === 1 ? data.tiers[0]?.ticketTypeId ?? null : null;
  const handleSynchronizedPaymentPlanChoice = useCallback(
    (value: TripPaymentPlanChoice): void => {
      onPaymentPlanChoiceChange(value);
      if (soleTierId !== null) onChangePlanChoice(soleTierId, value);
    },
    [onChangePlanChoice, onPaymentPlanChoiceChange, soleTierId],
  );
  const handleSynchronizedTierPlanChoice = useCallback(
    (ticketTypeId: string, value: TripPaymentPlanChoice): void => {
      onChangePlanChoice(ticketTypeId, value);
      if (ticketTypeId === soleTierId) onPaymentPlanChoiceChange(value);
    },
    [onChangePlanChoice, onPaymentPlanChoiceChange, soleTierId],
  );

  // META-ORCH-1174 Leg B3 (Seth, ORCH-1138 preserved) — Reserve routes STRAIGHT to
  // the trip checkout chain. DEC-B: the SELECTED LINES ride a JSON `lines` route
  // param `[{ticketTypeId, quantity, paymentPlanChoice?}]` so the checkout index
  // seeds the cart with ALL selected packages (skipping the tier-select step). The
  // single `plan` param stays as the cart-level default (back-compat / single-tier).
  // No address/tax form (venue-sourced, ORCH-1025/1130). When `lines` is empty (a
  // dead-tap-guarded inert CTA never fires, but the split buttons may) the cart
  // opens to pick — never a dead tap.
  // issue #2101 [named-buyer checkout] — one exhaustive route action state for
  // EVERY purchase entry this route owns (desktop control, docked bar, floating
  // pill, split CTAs). `unrestricted` / `allowed` keep today's tappability,
  // copy, selection and navigation byte-compatible.
  const tripAccess = usePublicTicketCheckoutRouteAccess(trip.id);
  // The canonical post-sign-in return target, built ONLY with the canonical
  // path helper — never `tripPublicUrl`, `window.location`, an absolute origin,
  // a raw route param, or a handwritten `/t/...` template. `tripPublicPath`
  // throws on an empty segment, so an empty slug resumes at bare `/auth`.
  const tripSignInResumeHref = useMemo<string>(() => {
    try {
      return `/auth?next=${encodeURIComponent(
        tripPublicPath({ brandSlug, tripSlug }),
      )}`;
    } catch {
      return "/auth";
    }
  }, [brandSlug, tripSlug]);

  const handleTripReserve = useCallback(
    (choice?: TripPaymentPlanChoice, lines?: TripReserveLine[]): void => {
      // issue #2101 — fail closed at the route. `sign_in_required` goes
      // STRAIGHT to sign-in with the canonical `next`; it never opens the
      // checkout chain first. `restricted`, `loading` and `error` no-op, so no
      // checkout route opens and no eligibility is fabricated.
      if (tripAccess.requiresSignIn) {
        // #3187 P2-1 — a share recipient's Reserve intent (no-op off a shared link).
        recordShareDestination("book_trip");
        void captureOfferingCta(engagementScope, "book");
        router.push(tripSignInResumeHref as never);
        return;
      }
      if (tripAccess.blocked) return;
      recordShareDestination("book_trip");
      void captureOfferingCta(engagementScope, "book");
      // #3859 — a package-row Reserve supplies authoritative per-line choices
      // but no scalar choice. Project those lines into the legacy scalar too so
      // the URL never says plan=full while its line payload says installments.
      // Explicit split-button choices still win, and lines remain authoritative
      // inside checkout for mixed carts and recovery.
      if (choice === undefined && lines !== undefined && lines.length > 0) {
        choice = collapseTripPlanChoice(lines);
      }
      const linesParam =
        lines !== undefined && lines.length > 0
          ? { lines: JSON.stringify(withPackageAddOns(lines, addOnPicks)) }
          : {};
      router.push(
        {
          pathname: tripCheckoutPath(trip.id),
          params: { plan: choice ?? paymentPlanChoice, ...linesParam },
        } as never,
      );
    },
    [
      router,
      trip.id,
      addOnPicks,
      paymentPlanChoice,
      tripAccess.requiresSignIn,
      tripAccess.blocked,
      tripSignInResumeHref,
      engagementScope,
    ],
  );

  // META-ORCH-1174 Leg B3 — the ONE lifted buy-state machine (the inline §10 box +
  // the docked/floating/desktop bars ALL read this; they can never diverge). The
  // surface owns the selection (quantities + per-tier plan choice); the hook
  // derives the summed all-in / due-today / selected lines.
  const offeringState = useTripOfferingState({
    data,
    paymentPlanChoice,
    quantities,
    planChoiceByTier,
    onReserve: handleTripReserve,
    // issue #3281 — the Total counts add-ons picked on the page.
    addOnPicks,
  });

  // ORCH-0875 booking-deadline state banner (route-owned; above the body content).
  const deadlineIso = trip.bookingDeadline;
  const isClosed = trip.bookingsClosed === true;
  let countdownLabel: string | null = null;
  if (!isClosed && deadlineIso !== null) {
    const deadlineMs = Date.parse(deadlineIso);
    if (Number.isFinite(deadlineMs)) {
      const diffMs = deadlineMs - Date.now();
      if (diffMs > 0) {
        const days = Math.floor(diffMs / (24 * 60 * 60 * 1000));
        const hours = Math.floor(diffMs / (60 * 60 * 1000));
        const minutes = Math.floor(diffMs / (60 * 1000));
        if (days >= 1) {
          countdownLabel = `Bookings close in ${days} day${days === 1 ? "" : "s"}`;
        } else if (hours >= 1) {
          countdownLabel = `Bookings close in ${hours} hour${hours === 1 ? "" : "s"}`;
        } else if (minutes >= 1) {
          countdownLabel = `Bookings close in ${minutes} minute${minutes === 1 ? "" : "s"}`;
        }
      }
    }
  }

  // ORCH-1138 device-rework #3 — float→dock Reserve CTA visibility tracking.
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

  const handleViewBrand = useCallback((): void => {
    if (brandSlug.length > 0) {
      recordShareDestination("view_brand");
      // #4037 decision 5 — opening the brand is engagement on this page.
      void captureOfferingCta(engagementScopeRef.current, "view_brand");
      router.push(`/b/${brandSlug}` as never);
    }
  }, [router, brandSlug]);

  const isSoldOut = offeringState.isSoldOut;

  // ORCH-1138 — state banner (sold out / closed / deadline) rendered above body.
  const stateBanner = isClosed ? (
    <View style={[styles.banner, { backgroundColor: color.errorTint }]}>
      <Text style={[styles.bannerText, { color: color.errorText }]}>
        Bookings are closed for this trip
      </Text>
    </View>
  ) : isSoldOut ? (
    <View style={[styles.banner, { backgroundColor: palette.card }]}>
      <Text style={[styles.bannerText, { color: palette.secondaryText }]}>SOLD OUT</Text>
    </View>
  ) : countdownLabel !== null ? (
    <View style={[styles.banner, { backgroundColor: palette.accentWash }]}>
      <Text style={[styles.bannerText, { color: palette.accent }]}>{countdownLabel}</Text>
    </View>
  ) : null;

  // ORCH-1138 — desktop sticky-panel Reserve control (phone uses the floating bar).
  // issue #2101 — offering-native unavailability keeps PRIORITY: a sold-out /
  // closed / ended CTA keeps its own copy and can never be made tappable by
  // access eligibility. Only an otherwise-tappable CTA is converted to the
  // bounded restricted/checking state, and `sign_in_required` stays ACTIONABLE
  // (it routes to sign-in, not to checkout).
  const accessGatedCta = useMemo<CtaState>(() => {
    if (!tripAccess.blocked) return offeringState.cta;
    if (offeringState.cta.kind === "unavailable") return offeringState.cta;
    return {
      kind: "unavailable",
      title:
        tripAccess.state === "restricted"
          ? "Restricted sale"
          : "Checking this sale",
      subline: null,
      tappable: false,
    };
  }, [offeringState.cta, tripAccess.blocked, tripAccess.state]);
  const reserveTappable = accessGatedCta.tappable;
  const barPrice = offeringState.barPriceLabel;
  // META-ORCH-1174 Leg B3 — the bars + desktop control fire Reserve with the SAME
  // selected lines the §10 box reads (DEC-B). Empty selection → no lines → the cart
  // opens to pick (never a dead tap; the CTA itself is gated by reserveTappable).
  // ORCH-1180 — collapse the per-package plan choice into the cart-level choice
  // (mirrors the consumer ConsumerTripDetailScreen). If ANY selected line pays over
  // time, the whole cart leads with the deposit; else "full" (NOT "auto", so no
  // installment rows are minted when no package is on a plan — pay-in-full opt-out).
  const reserveSelected = (): void => {
    handleTripReserve(
      resolveTripReserveChoice(
        offeringState.selectedLines,
        paymentPlanChoice,
        planChoiceByTier,
      ),
      offeringState.selectedLines,
    );
  };
  const reserveControl = (
    <View>
      <Pressable
        onPress={reserveTappable ? reserveSelected : undefined}
        disabled={!reserveTappable}
        accessibilityRole="button"
        accessibilityState={{ disabled: !reserveTappable }}
        accessibilityLabel={
          reserveTappable
            ? `Reserve your spot on ${trip.title}`
            : ctaUnavailableLabel(accessGatedCta)
        }
        style={[
          styles.deskReserve,
          reserveTappable
            ? accentFill(palette)
            : { backgroundColor: palette.card, borderColor: palette.panelBorder, borderWidth: 1 },
        ]}
        testID="orch-1138-trip-desk-reserve"
      >
        <Text
          style={[
            styles.deskReserveText,
            { color: reserveTappable ? palette.accentText : palette.tertiaryText },
            boldFace,
          ]}
        >
          {reserveTappable
            ? barPrice === "" || offeringState.cta.kind === "free"
              ? "Reserve my spot"
              : `Reserve · ${barPrice}`
            : ctaUnavailableLabel(accessGatedCta)}
        </Text>
      </Pressable>
      <Text style={[styles.deskReassure, { color: palette.tertiaryText }]}>
        Free to hold · cancel per policy below
      </Text>
    </View>
  );

  // META-ORCH-1174 — the DOCKED Reserve CTA (shared TripReserveBar variant="docked"),
  // rendered by TripPreview as the LAST phone-body child. Reads the SAME state.
  // issue #2101 — when access is blocked the bar must render its DISABLED body,
  // and the split shell must not appear at all: TripReserveBar renders
  // `splitCtas !== undefined ? renderSplitShell(...) : ctaBody`, so passing the
  // split while blocked would replace the disabled body with two live buttons.
  // Both branches are real code paths; the unblocked one is byte-identical to
  // today, including the shared splitCtas the ORCH-1138 contract pins.
  const dockedReserve = !isDesktop ? (
    tripAccess.blocked ? (
      <TripReserveBar
        cta={accessGatedCta}
        palette={palette}
        theme={theme}
        kicker={offeringState.barKicker}
        fontFamily={boldFamily}
        onPress={reserveSelected}
        variant="docked"
        safeAreaBottom={safeAreaBottom}
        onDockLayout={handleDockLayout}
        testID="orch-1117-trip-floating-bar"
      />
    ) : (
      <TripReserveBar
        cta={accessGatedCta}
        palette={palette}
        theme={theme}
        kicker={offeringState.barKicker}
        fontFamily={boldFamily}
        onPress={reserveSelected}
        splitCtas={offeringState.splitCtas}
        variant="docked"
        safeAreaBottom={safeAreaBottom}
        onDockLayout={handleDockLayout}
        testID="orch-1117-trip-floating-bar"
      />
    )
  ) : undefined;

  return (
    <View style={[styles.host, { backgroundColor: palette.page }]}>
      <TripPreview
        trip={trip}
        brand={payload.brand}
        offeringData={data}
        offeringBrand={offeringBrand}
        offeringState={offeringState}
        palette={palette}
        theme={theme}
        muted={muted}
        onToggleMute={onToggleMute}
        onClose={onClose}
        onShare={onShare}
        onViewBrand={handleViewBrand}
        presentedByFollow={
          <React.Suspense fallback={null}>
            <PresentedByFollowAndMessage
              brandId={payload.brand.id}
              brandName={payload.brand.name}
              brandSlug={payload.brand.slug}
              palette={palette}
              theme={theme}
              offering={messageOffering}
              resumePath={`/t/${payload.brand.slug}/${trip.slug}`}
            />
          </React.Suspense>
        }
        presentedByFollowerCount={
          followerCountQuery.isError ? null : (followerCountQuery.data ?? null)
        }
        presentedByFollowerCountLoading={
          followerCountQuery.isPending && !followerCountQuery.isError
        }
        stateBanner={stateBanner}
        paymentPlanChoice={paymentPlanChoice}
        onPaymentPlanChoiceChange={handleSynchronizedPaymentPlanChoice}
        quantities={quantities}
        onChangeQuantity={onChangeQuantity}
        addOnsSlot={tripAddOnsSlot}
        planChoiceByTier={planChoiceByTier}
        onChangePlanChoice={handleSynchronizedTierPlanChoice}
        onReserve={handleTripReserve}
        reserveControl={reserveControl}
        contentBottomInset={contentBottomInset}
        safeAreaTop={safeAreaTop}
        // ORCH-1339 — cross-entity social proof (server-gated payload).
        socialProof={socialProof}
        // ORCH-1342 — web-only "See who's going" → install gate (undefined on
        // business native → inert cluster, DESIGN §1.5).
        onSeeWhosGoing={onSeeWhosGoingProp}
        dockedReserve={dockedReserve}
        onScroll={handleScroll}
        onScrollViewLayout={handleScrollLayout}
        testID="orch-1138-trip-preview"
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
            eventId={trip.id}
            guestSample={socialProof?.sample ?? []}
            palette={palette}
            theme={theme}
          />
        </React.Suspense>
      ) : null}

      {brandSlug.length > 0 && tripSlug.length > 0 ? (
        <ShareModal
          visible={shareModalVisible}
          onClose={onCloseShareModal}
          url={tripPublicUrl({ brandSlug, tripSlug })}
          contentKind="trip"
          title={trip.title}
          description={trip.description?.slice(0, 200)}
        />
      ) : null}

      {/* META-ORCH-1174 — the FLOATING Reserve PILL (phone): shown ONLY while the
          docked CTA is off-screen. The SHARED TripReserveBar (web/business → no
          sheet overshoot). Same state as the docked bar so copy never diverges. */}
      {!isDesktop && floatingPillVisible ? (
        tripAccess.blocked ? (
          <TripReserveBar
            cta={accessGatedCta}
            palette={palette}
            theme={theme}
            kicker={offeringState.barKicker}
            fontFamily={boldFamily}
            onPress={reserveSelected}
            variant="floating"
            safeAreaBottom={safeAreaBottom}
            testID="orch-1117-trip-floating-bar"
          />
        ) : (
          <TripReserveBar
            cta={accessGatedCta}
            palette={palette}
            theme={theme}
            kicker={offeringState.barKicker}
            fontFamily={boldFamily}
            onPress={reserveSelected}
            splitCtas={offeringState.splitCtas}
            variant="floating"
            safeAreaBottom={safeAreaBottom}
            testID="orch-1117-trip-floating-bar"
          />
        )
      ) : null}
    </View>
  );
};

function ctaUnavailableLabel(cta: CtaState): string {
  return cta.kind === "unavailable" ? cta.title : "Booking unavailable";
}

// ORCH-1117 — minor-unit price formatter for the bar (reads priceCents; never
// recomputes fees).
function formatTripPrice(priceCents: number, currency: string): string {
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
  host: {
    flex: 1,
    position: "relative",
  },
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
  bannerText: {
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  deskReserve: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 16,
    paddingVertical: 16,
    marginTop: 18,
  },
  deskReserveText: {
    fontSize: 16,
    fontWeight: "900",
  },
  deskReassure: {
    fontSize: 11,
    textAlign: "center",
    marginTop: 10,
  },
});

// issue #4420 — the Host app's real glass for the shared public page.
export default function PublicTripRoute(): React.ReactElement {
  return (
    <PublicGlassProvider>
      <PublicTripRouteBody />
    </PublicGlassProvider>
  );
}
