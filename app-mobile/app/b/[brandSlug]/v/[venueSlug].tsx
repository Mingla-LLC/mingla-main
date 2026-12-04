/**
 * /b/{brandSlug}/v/{venueSlug} — the CONSUMER-app PUBLIC venue route.
 *
 * #1560 [consumer-adopts-shared], step 4 of #1550 — the step where the fork
 * dies. `src/screens/ConsumerPublicVenueScreen.tsx` (627 lines: its own
 * identity block, its own hours table, its own dead address card, its own
 * four-photo grid, its own reserve pane) is DELETED. This route is now an
 * ADAPTER over `@mingla/brand-rendering/PublicVenueScreen` — the exact module
 * `mingla-business/app/b/[brandSlug]/v/[venueSlug].tsx` mounts. After this,
 * exactly ONE file renders this page on every surface, so forking it again
 * means deliberately creating a new file, which is visible in review.
 *
 * WHAT A PERSON GAINS HERE — all of it things the buyer-web page has had all
 * along and this one never did:
 *   - THE MAP. `lat`/`lng` were already on the wire (`venue_public_view` is
 *     read with `select("*")`) and the old mapper dropped them: there were zero
 *     `lat` references in the whole 627-line screen.
 *   - A TAPPABLE ADDRESS. The old card was a plain `View` carrying the
 *     identical "WHERE YOU'LL BE" label and no `onPress` at all — a dead
 *     affordance (Constitution #1). It is now a Pressable with "Open in maps".
 *   - EVERY PHOTOGRAPH, not `.slice(0, 4)` — and drawn from the same cascade
 *     buyer web uses, so the two surfaces cannot publish different pictures.
 *   - THE BRAND FONT. The old screen resolved a palette and never applied
 *     `fontFamily` anywhere. `loadThemeFont` is a REQUIRED prop of the shared
 *     screen, so that omission does not compile.
 *   - THE PITCH with its "Read more" clamp, and the typical-spend lede.
 *   - A WAY TO BOOK. The old screen gated its reserve CTA on `!isStay`, so a
 *     hotel got nothing at all; what did render said "Find a table" — a fourth
 *     competing reserve string. The wording is now the category profile's ONE
 *     verb and the affordance is the shared sticky bar, present for a Stay too.
 *
 * WHAT STAYS HERE, and why each one is genuinely this app's:
 *   1. DATA — params → one query → one `PublicVenueViewModel`.
 *   2. THE PAYMENT RAIL — `VenueReserveSheet` (native PaymentSheet) and
 *      `ConsumerStayGuestExperience`. A payment-rail fork, not a UX fork; the
 *      buyer surface hands Stripe.js equivalents into the same two slots.
 *   3. ANALYTICS — `postHogService` + `captureVenueOrganicEvent`. The shared
 *      module has no analytics import at all (it emits through `onAnalytics`),
 *      because a direct `captureWeb` call in a package would fire nothing on
 *      native and route around the buyer-web capture policy on web.
 *   4. PLATFORM EFFECTS — the OS share sheet, native ad attribution.
 *
 * ANON-SAFE: data flows ONLY through `venue_public_view` (SECURITY DEFINER,
 * verified-only) via `publicVenueService`; this chain never reads
 * `venue_listings` (orch-1255-public-venue-anon-safe).
 */
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
// #1560 — DEEP specifiers only, never the bare "@mingla/brand-rendering"
// barrel: the barrel re-exports PublicBrandPage, which imports
// lucide-react-native at module scope. Enforced on BOTH venue routes by
// .github/scripts/strict-grep/issue-1550-venue-page-single-owner.mjs.
import { PublicVenueScreen } from "@mingla/brand-rendering/PublicVenueScreen";
import { PublicMenuSections } from "@mingla/brand-rendering/PublicMenuSections";
import {
  classifyPublicVenueRouteState,
  publicVenueRefreshErrorClass,
  PublicVenueRetryAction,
} from "@mingla/brand-rendering/publicVenueRefreshState";
import type {
  PublicVenueActionBarContext,
  PublicVenueAnalyticsEvent,
  PublicVenueBookingSlotContext,
  PublicVenueEntrySlotContext,
  PublicVenueOrderingSlotContext,
  PublicVenueReservationSheetContext,
  PublicVenueThemedContext,
  PublicVenueViewModel,
} from "@mingla/brand-rendering/PublicVenueScreen";
// #4490 Explorer W3 — the shared one-argument tab parser (every `?tab=` the
// buyer web page accepts) and the plan row type for the Plans pane.
import {
  spacePlansFrom,
  venueTabFromParam,
  type VenueFeaturePlanView,
} from "@mingla/brand-rendering/venueFeaturePage";

import { VenueReserveSheet } from "../../../../src/components/expandedCard/VenueReserveSheet";
import { rememberHostedEventRow } from "../../../../src/components/expandedCard/hostedEventContext";
import { ConsumerStayGuestExperience } from "../../../../src/components/stay/ConsumerStayGuestExperience";
import { usePublicVenue } from "../../../../src/hooks/usePublicVenue";
import { usePublicVenueFeatures } from "../../../../src/hooks/usePublicVenueFeatures";
import { VenuePaneBoundary } from "../../../../src/components/venueOffers/venuePaneBoundary";
import type { VenuePaneKind } from "../../../../src/components/venueOffers/venuePaneModel";
// issue #2468 — DEEP specifier (this route never imports a package barrel);
// `import type` is erased, so it adds nothing to the bundle.
import type {
  MapsAppId,
  MapsOpenTarget,
} from "@mingla/offering-rendering/mapsDeepLink";
import { openMapsTarget } from "../../../../src/utils/openMapsTarget";
import { copyAddressText } from "../../../../src/utils/copyAddressText";
import { usePublicStayDetail } from "../../../../src/hooks/useStayGuest";
import { postHogService } from "../../../../src/services/postHogService";
import { captureVenueOrganicEvent } from "../../../../src/services/venueOrganicCaptureService";
import { captureNativeStayRouteAttribution } from "../../../../src/services/nativeAdAttributionService";
import { shareContent } from "../../../../src/services/contentShareAdapter";
import { useConsumerThemeFont } from "../../../../src/theme/useConsumerThemeFont";
import type { ConsumerPublicVenue } from "../../../../src/services/publicVenueService";
import { colors } from "../../../../src/constants/designSystem";
import { reportNonFatal } from "../../../../src/diagnostics/reportNonFatal";
import { useCanonicalShareArrival } from "../../../../src/hooks/useCanonicalShareArrival";
import { useReturnToStartOnSignOut } from "../../../../src/hooks/useReturnToStartOnSignOut";
// DEEP specifier (the #1560 rule above): suites mock the offering barrel.
import { resolveTheme } from "@mingla/offering-rendering/themeResolver";
import {
  VenueMessageBoundary,
  type VenueMessageOpener,
} from "../../../../src/components/brandEnquiry/venueMessageBoundary";
// #4347 wave 4 — leaf modules only (React / types): the Explorer layer itself
// loads lazily below, like the Message add-on.
import {
  getDeckVenueHandoff,
  releaseDeckVenueHandoff,
} from "../../../../src/components/venuePage/deckVenueHandoff";
import { VenueExplorerBoundary } from "../../../../src/components/venuePage/venueExplorerBoundary";
// #4347 rework (A-6) — the state views' Close is static: it is the only way out
// of a page that could not load, so it cannot sit in a chunk that may fail.
import { VenueStateClose } from "../../../../src/components/venuePage/venueStateClose";

// #4111 — the Message add-on loads on mount after first commit, via a deferred
// require (Metro bundles it; jest harnesses without ESM import() can render it).
// Requiring this route therefore pulls in no i18n / React Query / message
// stack; a load failure is caught by VenueMessageBoundary and only hides Message.
const VenueMessageController = React.lazy(async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require("../../../../src/components/brandEnquiry/VenueMessageController") as typeof import("../../../../src/components/brandEnquiry/VenueMessageController");
  return { default: mod.default };
});

/**
 * #4347 wave 4 (decision 4) — the Explorer layer: "When you'd go" and
 * "Experiences here" in the Overview, and, for a venue opened from the deck,
 * the pinned Save · Schedule · Share · Reserve-or-Directions bar in place of
 * the page's own reserve bar. Deferred require for the same reason as the
 * Message add-on: requiring this route must not pull ActionButtons, the
 * calendar stack or i18n into suites that mount it, and a load failure only
 * hides the layer (VenueExplorerBoundary).
 */
const LazyVenueExplorerOverview = React.lazy(async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require("../../../../src/components/venuePage/VenueExplorerLayer") as typeof import("../../../../src/components/venuePage/VenueExplorerLayer");
  return { default: mod.VenueExplorerOverview };
});
const LazyVenueExplorerBar = React.lazy(async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require("../../../../src/components/venuePage/VenueExplorerLayer") as typeof import("../../../../src/components/venuePage/VenueExplorerLayer");
  return { default: mod.VenueExplorerBar };
});
/**
 * #4490 Explorer W3 — the native Entry / Groups / Private hire / By the hour /
 * Plans panes. Deferred require for the same reason as the Explorer layer:
 * the panes pull the in-app browser, analytics and React Query, which suites
 * that mount this route must not load; a load failure shows the pane's own
 * "Try again" line (VenuePaneBoundary), never a blank tab.
 */
const LazyVenueOfferPane = React.lazy(async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require("../../../../src/components/venueOffers/VenueOfferPane") as typeof import("../../../../src/components/venueOffers/VenueOfferPane");
  return { default: mod.VenueOfferPane };
});

/** Mirrors VENUE_EXPLORER_BAR_HEIGHT (pinned bar: 10 + 48 + 1) without importing the layer. */
const EXPLORER_BAR_HEIGHT = 59;

/** This app's ONE analytics surface tag for the public venue page. */
const ANALYTICS_SURFACE = "consumer_native";

/**
 * [TRANSITIONAL] The buyer-web origin, hand-built here as every other consumer
 * share surface does (ConsumerBrandProfileScreen, ConsumerTripDetailScreen,
 * ConsumerEventDetailScreen, SwipeableCards …). #1550 Step 1 was to move the
 * canonical builder into the package; it did not ship, and inventing a
 * one-venue exception here would leave the app with two answers instead of
 * one. Exit condition: the shared `publicVenueUrls` module lands and every
 * consumer share surface adopts it together.
 */
const BUYER_WEB_ORIGIN = "https://host.usemingla.com";

/**
 * Issue #1793 (#1767 Phase 4) — the ordering RENDERERS, behind a lazy boundary
 * that lives HERE, in the host.
 *
 * The rule is the one #1550 wrote and #1791 paid for twice: code-splitting
 * belongs where the bundle is measured, never inside the shared screen. A value
 * import of a cart, a review pane and a status card at this module's scope would
 * put all three in front of every visitor to every venue page — including the
 * overwhelming majority whose venue has ordering switched off, which is the
 * default and will be for most venues most of the time. The factory below runs
 * the first time a guest can actually order.
 */
const LazyOrderingSurface = React.lazy(async () => {
  const mod = await import(
    "../../../../src/components/venueOrdering/ConsumerVenueOrderingSlots"
  );
  return { default: mod.ConsumerVenueOrderingSurface };
});

/** `ConsumerPublicVenue` (this app's read model) → the shared view model. */
const toVenueViewModel = (
  venue: ConsumerPublicVenue,
): PublicVenueViewModel => ({
  id: venue.id,
  brandId: venue.brandId,
  brandSlug: venue.brandSlug,
  brandName: venue.brandName,
  slug: venue.slug,
  name: venue.name,
  address: venue.address,
  city: venue.city,
  lat: venue.lat,
  lng: venue.lng,
  venueCategory: venue.venueCategory,
  coverMediaUrl: venue.coverMediaUrl,
  coverMediaType: venue.coverMediaType,
  theme: venue.theme,
  hours: venue.hours,
  // issue #1562 — the venue's OWN clock, so "open now" is resolved where the
  // venue is rather than where the visitor happens to be standing.
  timezone: venue.timezone,
  galleryPhotoUrls: venue.galleryPhotoUrls,
  pitch: venue.pitch,
  // #4334 — the Google Maps link opens the named place.
  googlePlaceId: venue.googlePlaceId,
});

export default function ConsumerPublicVenueRoute(): React.ReactElement {
  const router = useRouter();
  // #4490 06-W4 fix 2 (W4-D1): the account this page was opened with signed
  // out (forced, mid-checkout): back to the welcome screen instead of sitting
  // on "Loading venue…" with the cache cleared. A kept checkout comes back here
  // after signing in again as the same account.
  useReturnToStartOnSignOut();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{
    brandSlug: string | string[];
    venueSlug: string | string[];
    tab?: string | string[];
    spot?: string | string[];
    src?: string | string[];
    ms?: string | string[];
  }>();
  // #3187 — a shared venue link opens here directly; record its attribution.
  useCanonicalShareArrival(params.ms);
  const brandSlug = Array.isArray(params.brandSlug)
    ? params.brandSlug[0]
    : params.brandSlug;
  const venueSlug = Array.isArray(params.venueSlug)
    ? params.venueSlug[0]
    : params.venueSlug;
  const requestedTab = Array.isArray(params.tab) ? params.tab[0] : params.tab;
  // #1793 (SPEC #1788 P-10) — the printed QR carries
  // `?tab=menu&spot={code}&src=qr`. `spot` is WHERE they are sitting; `src` is
  // HOW they arrived. D-3a keeps them apart on purpose: one is a recorded fact
  // about a table, the other is attribution, and conflating them is how a
  // venue's zone revenue comes to include people who were never in the zone.
  const rawSpot = Array.isArray(params.spot) ? params.spot[0] : params.spot;
  const spotCode = typeof rawSpot === "string" && rawSpot.trim() !== ""
    ? rawSpot.trim()
    : null;
  const rawSrc = Array.isArray(params.src) ? params.src[0] : params.src;
  const entrySource = typeof rawSrc === "string" && rawSrc.trim() !== ""
    ? rawSrc.trim()
    : null;

  const query = usePublicVenue(
    typeof brandSlug === "string" ? brandSlug : null,
    typeof venueSlug === "string" ? venueSlug : null,
  );
  const venue = query.data ?? null;
  // #4490 Explorer W3 — what the venue sells (features, offers, plans,
  // events). The page waits for it, as buyer web does: today's tabs for a
  // moment on a venue that sells entry would land `?tab=entry` on Overview.
  // A failed read falls back to today's page (never worse).
  const featuresQuery = usePublicVenueFeatures(
    typeof brandSlug === "string" ? brandSlug : null,
    typeof venueSlug === "string" ? venueSlug : null,
  );
  const features = featuresQuery.data ?? null;
  const featuresPending = venue !== null && featuresQuery.isLoading;
  const routeState = classifyPublicVenueRouteState({
    hasData: venue !== null,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    isError: query.isError,
  });
  const [coldRetryBusy, setColdRetryBusy] = useState(false);
  const coldRetryGuardRef = useRef(false);
  const refetchVenue = query.refetch;
  const handleRetryVenue = useCallback(async (): Promise<void> => {
    if (coldRetryGuardRef.current) return;
    coldRetryGuardRef.current = true;
    setColdRetryBusy(true);
    try {
      await refetchVenue();
    } catch {
      // TanStack Query owns the visible error state; retry rejection must not
      // escape a press handler as an unhandled promise.
    } finally {
      coldRetryGuardRef.current = false;
      setColdRetryBusy(false);
    }
  }, [refetchVenue]);

  const menuDiagnosticReportedRef = useRef<boolean>(false);
  useEffect(() => {
    if (query.isFetching || venue?.menuState !== "error") {
      if (query.isFetching) menuDiagnosticReportedRef.current = false;
      return;
    }
    if (menuDiagnosticReportedRef.current) return;
    menuDiagnosticReportedRef.current = true;
    reportNonFatal(
      "public-venue.menu-read",
      new Error("public_menu_request_failed"),
      {
        surface: ANALYTICS_SURFACE,
        brand_slug: brandSlug,
        venue_slug: venueSlug,
      },
      ["public-venue-menu-read", ANALYTICS_SURFACE],
    );
  }, [brandSlug, query.isFetching, venue?.menuState, venueSlug]);

  const reportedRefreshErrorRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      routeState !== "populated-error" ||
      venue === null ||
      typeof brandSlug !== "string" ||
      typeof venueSlug !== "string" ||
      query.errorUpdatedAt <= 0
    ) {
      return;
    }
    const transitionKey = `${brandSlug}:${venueSlug}:${query.errorUpdatedAt}`;
    if (reportedRefreshErrorRef.current === transitionKey) return;
    reportedRefreshErrorRef.current = transitionKey;
    reportNonFatal(
      "publicVenue.backgroundRefresh",
      query.error,
      {
        surface: ANALYTICS_SURFACE,
        brand_slug: brandSlug,
        venue_slug: venueSlug,
        error_class: publicVenueRefreshErrorClass(query.error),
      },
      ["publicVenue.backgroundRefresh", ANALYTICS_SURFACE],
    );
  }, [
    brandSlug,
    query.error,
    query.errorUpdatedAt,
    routeState,
    venue,
    venueSlug,
  ]);
  // The Stay branch is DATA off `venue_public_view`, not a re-derived guess;
  // which booking body actually mounts is decided by the category profile
  // inside the shared screen (#1558), never by this compare.
  const isStayVenue = venue?.venueCategory === "stay";
  // Same query key the Stay booking body already uses (`stayGuestKeys.detail`),
  // so React Query serves the Overview's check-in times and the Reservations
  // pane from ONE fetch; disabled for every other category.
  const stayQuery = usePublicStayDetail(venue?.id ?? null, isStayVenue);

  const [reserved, setReserved] = useState(false);
  // issue #1562 mitigation 2 — the guest's live quoted total, reported up from
  // the Reservations tab's booking body. It replaces the "from" rate in the
  // answer bar's SAME price slot, at the same size, the moment dates are
  // chosen; `null` (no quote, expired, consumed) restores the from-rate.
  const [stayQuote, setStayQuote] = useState<
    { totalMinor: string; currencyCode: string } | null
  >(null);
  const stayViewFired = useRef(false);
  const attributionFired = useRef(false);

  useEffect(() => {
    if (attributionFired.current) return;
    if (typeof brandSlug !== "string" || typeof venueSlug !== "string") return;
    attributionFired.current = true;
    void captureNativeStayRouteAttribution({ brandSlug, venueSlug, params });
  }, [brandSlug, params, venueSlug]);

  const brandId = venue?.brandId ?? null;
  const venueId = venue?.id ?? null;
  useEffect(() => {
    if (!isStayVenue || brandId === null || venueId === null) return;
    if (stayViewFired.current) return;
    stayViewFired.current = true;
    postHogService.capture("stay_viewed", {
      surface: ANALYTICS_SURFACE,
      brand_id: brandId,
      venue_id: venueId,
    });
  }, [brandId, isStayVenue, venueId]);

  const venueViewModel = useMemo<PublicVenueViewModel | null>(
    () => (venue === null ? null : toVenueViewModel(venue)),
    [venue],
  );

  /**
   * The shared screen emits three events; this app tags them with its own
   * surface and mirrors each into the organic-engagement capture — exactly the
   * "page_view" / "menu_open" / "reservation_start" wiring the deleted screen
   * carried, now at the one seam that survives.
   */
  const handleAnalytics = useCallback(
    (event: PublicVenueAnalyticsEvent, props: Record<string, unknown>): void => {
      if (brandId === null || venueId === null) return;
      postHogService.capture(event, {
        surface: ANALYTICS_SURFACE,
        brand_id: brandId,
        venue_id: venueId,
        ...props,
      });
      const organic =
        event === "public_venue_menu_viewed"
          ? "menu_open"
          : event === "public_venue_overview_viewed"
            ? "page_view"
            : "reservation_start";
      void captureVenueOrganicEvent({ brandId, venueId }, organic);
    },
    [brandId, venueId],
  );

  const captureVenueFunnel = useCallback(
    (
      event:
        | "venue_availability_result_viewed"
        | "venue_reservation_slot_selected"
        | "venue_reservation_failed",
      resultClass?: "phone_invalid" | "create_failed",
    ): void => {
      if (brandId === null || venueId === null) return;
      postHogService.capture(event, {
        surface: ANALYTICS_SURFACE,
        brand_id: brandId,
        venue_id: venueId,
        ...(resultClass === undefined ? {} : { result_class: resultClass }),
      });
    },
    [brandId, venueId],
  );

  const onAvailabilityResultViewed = useCallback((): void => {
    captureVenueFunnel("venue_availability_result_viewed");
    if (brandId === null || venueId === null) return;
    void captureVenueOrganicEvent({ brandId, venueId }, "availability_shown");
  }, [brandId, captureVenueFunnel, venueId]);

  const onSlotSelected = useCallback(
    (): void => captureVenueFunnel("venue_reservation_slot_selected"),
    [captureVenueFunnel],
  );
  const onReservationFailed = useCallback(
    (resultClass: "phone_invalid" | "create_failed"): void =>
      captureVenueFunnel("venue_reservation_failed", resultClass),
    [captureVenueFunnel],
  );

  // issue #2468 — was a google TEXT search on the venue's address string, which
  // the provider re-geocoded. The shared screen now hands us the venue's stored
  // lat/lng (the same pair its static map is drawn from) and the link is
  // anchored on it.
  const handleOpenMaps = useCallback(
    (target: MapsOpenTarget, app?: MapsAppId): void => {
      // issue #2508 — `app` is the guest's choice from the shared chooser;
      // undefined means nothing was asked (the exact #2468 path).
      openMapsTarget(target, { app });
    },
    [],
  );

  // issue #2508 — the copy-address host effect, beside the maps one. The shared
  // renderer owns the BUTTON; writing the clipboard is the app's job. The text it
  // receives has already cleared the SAME privacy gate as the maps link
  // (`selectVenueMapsTarget`), so a hide-address-until-ticket offering never
  // reaches here — it renders no copy button at all.
  const handleCopyAddress = useCallback(
    (text: string): Promise<void> => copyAddressText(text),
    [],
  );

  const handleClose = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    if (typeof brandSlug !== "string") return;
    router.replace(`/b/${brandSlug}` as never);
  }, [brandSlug, router]);

  const handleOpenBrand = useCallback((): void => {
    if (typeof brandSlug !== "string") return;
    router.push(`/b/${brandSlug}` as never);
  }, [brandSlug, router]);

  const shareUrl =
    venue === null
      ? null
      : `${BUYER_WEB_ORIGIN}/b/${venue.brandSlug}/v/${venue.slug}`;
  // #4111 Wave D (D6) — "Message {Brand}" on the venue page opens the sheet
  // with this venue picked ("At the venue" topics). Signed-out guests get the
  // sign-in step; Explorer never sends anonymously. Absent until the brand is
  // known to take messages, so no dead Message button renders.
  const venueMessageBrand = useMemo(
    () =>
      venue === null
        ? null
        : {
            id: venue.brandId,
            name: venue.brandName,
            slug: venue.brandSlug,
            theme: resolveTheme(venue.theme, null),
          },
    [venue],
  );
  const venueEnquiry = useMemo(
    () =>
      venue === null
        ? null
        : {
            id: venue.id,
            name: venue.name,
            orderingEnabled: false,
            reservationsOnline: venue.reservability.state === "available",
          },
    [venue],
  );
  // The controller is an isolated add-on, mounted after the page's first
  // commit; it hands back an opener only when the brand takes messages.
  const [venueMessageOpener, setVenueMessageOpener] = useState<VenueMessageOpener | null>(null);
  const [venueMessageReady, setVenueMessageReady] = useState(false);
  useEffect(() => {
    setVenueMessageReady(true);
  }, []);
  const handleVenueMessageOpener = useCallback(
    (opener: VenueMessageOpener | null): void => setVenueMessageOpener(opener),
    [],
  );

  const handleShare = useCallback((): void => {
    if (shareUrl === null) return;
    if (venue !== null) void shareContent("venue", { brandSlug:venue.brandSlug, venueSlug:venue.slug });
  }, [shareUrl, venue]);

  const venueName = venue?.name ?? "";

  // #4347 wave 4 — the deck card this page was opened for, if any. Read by
  // place: a page reached from a link or Discover finds none and keeps the
  // shared reserve bar.
  const deckHandoff = useMemo(
    () => getDeckVenueHandoff(venue?.placePoolId ?? null),
    [venue?.placePoolId],
  );
  // #4347 rework (A-2) — the hand-off is for THIS visit only. When the page
  // that used it closes, it is released, so the same venue reached later from
  // a link or Discover gets the shared reserve bar, never the old deck card.
  // Released only if it is still this visit's entry (a newer deck tap wins).
  useEffect(() => {
    if (deckHandoff === null) return undefined;
    return () => releaseDeckVenueHandoff(deckHandoff);
  }, [deckHandoff]);
  // #4347 rework (A-1) — the page claims a host bar only while that bar can
  // render. If the lazy Explorer bar fails (load or render), the boundary
  // reports it here and the page falls back to its own reserve bar, so a
  // failure never leaves the venue without a way to book.
  const [explorerBarFailed, setExplorerBarFailed] = useState(false);
  const explorerVenue = useMemo(
    () =>
      venue === null
        ? null
        : {
            name: venue.name,
            address: venue.address,
            lat: venue.lat,
            lng: venue.lng,
            placePoolId: venue.placePoolId,
            venueCategory: venue.venueCategory,
            hours: venue.hours,
          },
    [venue],
  );
  const handleExplorerError = useCallback(
    (part: string, error: unknown): void => {
      reportNonFatal(
        "public-venue.explorer-layer",
        error instanceof Error ? error : new Error(String(error)),
        { surface: ANALYTICS_SURFACE, part, brand_slug: brandSlug, venue_slug: venueSlug },
        ["public-venue-explorer-layer", ANALYTICS_SURFACE],
      );
      if (part === "action-bar") setExplorerBarFailed(true);
    },
    [brandSlug, venueSlug],
  );
  // #4490 Explorer W3 — "What's on" rows open the event in the app (`/e/…`,
  // `/exp/…`, `/t/…`: the shared parser only lets those paths through).
  const handleOpenEvent = useCallback(
    (href: string): void => {
      if (!/^\/(e|exp|t)\/[^\s/]+\/[^\s/]+$/.test(href)) return;
      // #4490 W7 (b): this row is at a hosted venue, so the event page draws
      // "When you'd go" at the event's start (see hostedEventContext).
      rememberHostedEventRow(href, features?.events, {
        lat: venue?.lat,
        lng: venue?.lng,
        timeZone: venue?.timezone,
        driveTime: deckHandoff?.card?.travelTime ?? null,
      });
      router.push(href as never);
    },
    [router, features, venue, deckHandoff],
  );

  // #4490 Explorer W3 — one native pane per bookable tab; the deck's mode
  // rides along for `venue_tapped_to_book`.
  const paneMode: "solo" | "collab" =
    deckHandoff === null || deckHandoff.currentMode === "solo" ? "solo" : "collab";
  const renderPane = useCallback(
    (
      kind: VenuePaneKind,
      context: PublicVenueEntrySlotContext & { plans?: readonly VenueFeaturePlanView[] },
    ): React.ReactNode =>
      venue === null || typeof brandSlug !== "string" || typeof venueSlug !== "string" ? null : (
        <VenuePaneBoundary
          // W3 fix 3 (W3-N23): one pane instance per tab. The shared page
          // mounts each tab's body in the same slot, so without a key a
          // refused hand-off on Entry stayed on Groups and Private hire.
          key={`venue-pane-${kind}`}
          textColor={context.palette.secondaryText}
          borderColor={context.palette.panelBorder}
          onError={(error) => handleExplorerError(`offer-pane-${kind}`, error)}
        >
          <React.Suspense
            fallback={
              <View style={styles.paneLoading}>
                <ActivityIndicator color={context.palette.secondaryText} />
              </View>
            }
          >
            <LazyVenueOfferPane
              kind={kind}
              context={context}
              brandSlug={brandSlug}
              venueSlug={venueSlug}
              venueId={venue.id}
              timezone={venue.timezone}
              mode={paneMode}
              venueName={venue.name}
              lat={venue.lat}
              lng={venue.lng}
              deckCategory={deckHandoff?.card?.category ?? null}
              venueCategory={venue.venueCategory ?? null}
            />
          </React.Suspense>
        </VenuePaneBoundary>
      ),
    [brandSlug, deckHandoff, handleExplorerError, paneMode, venue, venueSlug],
  );
  const renderEntryBody = useCallback(
    (context: PublicVenueEntrySlotContext): React.ReactNode => renderPane("entry", context),
    [renderPane],
  );
  const renderGroupsBody = useCallback(
    (context: PublicVenueEntrySlotContext): React.ReactNode => renderPane("groups", context),
    [renderPane],
  );
  const renderHireBody = useCallback(
    (context: PublicVenueEntrySlotContext): React.ReactNode => renderPane("hire", context),
    [renderPane],
  );
  const renderHourBody = useCallback(
    (context: PublicVenueEntrySlotContext): React.ReactNode => renderPane("by_the_hour", context),
    [renderPane],
  );
  const renderPlansBody = useCallback(
    (context: PublicVenueEntrySlotContext & { plans: readonly VenueFeaturePlanView[] }): React.ReactNode =>
      renderPane("plans", context),
    [renderPane],
  );

  const handleOpenExperience = useCallback(
    (experience: { brandSlug: string; eventSlug: string }): void => {
      if (!experience.brandSlug || !experience.eventSlug) return;
      router.push(
        `/exp/${encodeURIComponent(experience.brandSlug)}/${encodeURIComponent(experience.eventSlug)}` as never,
      );
    },
    [router],
  );
  const renderExplorerOverview = useCallback(
    (context: PublicVenueThemedContext): React.ReactNode =>
      explorerVenue === null ? null : (
        <VenueExplorerBoundary part="overview" onError={handleExplorerError}>
          <React.Suspense fallback={null}>
            <LazyVenueExplorerOverview
              context={context}
              venue={explorerVenue}
              handoff={deckHandoff}
              onOpenExperience={handleOpenExperience}
            />
          </React.Suspense>
        </VenueExplorerBoundary>
      ),
    [deckHandoff, explorerVenue, handleExplorerError, handleOpenExperience],
  );

  const renderExplorerBar = useCallback(
    (context: PublicVenueActionBarContext): React.ReactNode =>
      explorerVenue === null || deckHandoff === null ? null : (
        <VenueExplorerBoundary part="action-bar" onError={handleExplorerError}>
          <React.Suspense fallback={null}>
            <LazyVenueExplorerBar
              context={context}
              venue={explorerVenue}
              handoff={deckHandoff}
              bottomInset={insets.bottom}
              onShare={handleShare}
              onLeave={handleClose}
            />
          </React.Suspense>
        </VenueExplorerBoundary>
      ),
    [deckHandoff, explorerVenue, handleClose, handleExplorerError, handleShare, insets.bottom],
  );

  /**
   * The Reservations pane body. The Stay body is the native PaymentSheet
   * experience. The table body is a themed prompt whose button raises
   * `VenueReserveSheet` through the SHARED screen's own reducer
   * (`openReservationSheet`) — the sheet's visibility therefore has exactly one
   * owner, and the button reads the same `reserveAction` string as the sticky
   * CTA above it.
   */
  const renderBookingBody = useCallback(
    (context: PublicVenueBookingSlotContext): React.ReactNode => {
      if (context.kind === "stay") {
        return (
          <ConsumerStayGuestExperience
            venueId={context.venueId}
            venueName={venueName}
            brandId={context.brandId}
            palette={context.palette}
            surface={context.surface}
            theme={context.theme}
            onQuoteChange={setStayQuote}
          />
        );
      }
      if (reserved) {
        return (
          <Text
            style={[
              styles.reservedTitle,
              { color: context.palette.primaryText },
            ]}
          >
            Your table is reserved
          </Text>
        );
      }
      return (
        <View style={styles.bookingPrompt}>
          <Text
            style={[styles.promptBody, { color: context.palette.secondaryText }]}
          >
            Choose your party, date, and a real available time.
          </Text>
          <Pressable
            onPress={context.openReservationSheet}
            accessibilityRole="button"
            accessibilityLabel={context.reserveAction}
            style={[styles.promptCta, { backgroundColor: context.palette.accent }]}
          >
            <Text
              style={[styles.promptCtaLabel, { color: context.palette.accentText }]}
            >
              {context.reserveAction}
            </Text>
          </Pressable>
        </View>
      );
    },
    [reserved, venueName],
  );

  /**
   * The reservation-sheet slot. On this surface the modal chrome IS the booking
   * rail: `VenueReserveSheet` is a three-step `BaseBottomSheet` flow and cannot
   * be rendered as an inline pane, so `context.children` is deliberately unused
   * here (the buyer-web host, whose body is an inline form, wraps its children
   * instead). `context.visible` stays the single source of truth.
   */
  const renderReservationSheet = useCallback(
    (context: PublicVenueReservationSheetContext): React.ReactNode => {
      if (venue === null || venue.reservability.state !== "available") {
        return null;
      }
      const reservableVenueId = venue.reservability.venueId;
      return (
        <VenueReserveSheet
          visible={context.visible}
          onClose={context.onClose}
          // W3 fix 4 (W3-N32): headed with the button's own words.
          title={context.title}
          venueId={reservableVenueId}
          brandId={venue.brandId}
          venueName={venue.name}
          currency={venue.reservability.currency}
          countryCode={venue.countryCode}
          // #4490 D-1 / #3729 — the venue's own party cap, its tables block
          // (areas, Pick my table, the group cap), the rooms and its theme.
          partyMax={features?.tables?.partyMax ?? null}
          tables={features?.tables ?? null}
          spacePlans={spacePlansFrom(features)}
          palette={context.palette}
          onAvailabilityResultViewed={onAvailabilityResultViewed}
          onSlotSelected={onSlotSelected}
          onReservationFailed={onReservationFailed}
          onReserved={() => {
            setReserved(true);
            context.onClose();
            postHogService.capture("venue_reservation_completed", {
              surface: ANALYTICS_SURFACE,
              brand_id: venue.brandId,
              venue_id: venue.id,
            });
          }}
        />
      );
    },
    [features, onAvailabilityResultViewed, onReservationFailed, onSlotSelected, venue],
  );


  // #4347 wave 4 — loading, error and not-found are never a dead end: each
  // carries the same Close the page has (back to the deck, or the brand page).
  const stateClose = <VenueStateClose onPress={handleClose} topInset={insets.top} />;

  if (routeState === "cold-loading" || featuresPending) {
    return <StateView title="Loading venue…" loading close={stateClose} />;
  }
  if (routeState === "cold-error") {
    return (
      <StateView
        close={stateClose}
        title="This venue could not load"
        body="Try the link again in a moment."
        retry={
          <PublicVenueRetryAction
            busy={coldRetryBusy}
            accessibleLabel="Try loading the venue again"
            backgroundColor={colors.primary[700]}
            textColor={colors.text.inverse}
            focusColor={colors.text.inverse}
            focusOffset={3}
            fontWeight="700"
            onPress={handleRetryVenue}
          />
        }
      />
    );
  }
  if (venue === null || venueViewModel === null) {
    return (
      <StateView
        title="Venue not found"
        body="This venue is not public."
        close={stateClose}
      />
    );
  }

  return (
    <>
    <PublicVenueScreen
      venue={venueViewModel}
      discoveryPrice={venue.discoveryPrice}
      menu={venue.menu}
      menuLifecycle={{
        state: query.isFetching
          ? venue.menu.length > 0
            ? venue.menuState
            : "loading"
          : venue.menuState,
        isFetching: query.isFetching,
        onRetry: () => query.refetch(),
      }}
      reservable={
        venue.reservability.state === "available"
          ? {
              reservable: true,
              venueId: venue.reservability.venueId,
              currency: venue.reservability.currency,
            }
          : null
      }
      reservabilityState={
        venue.reservability.state === "error" ? "error" : "ready"
      }
      // #1789 (SPEC #1788 P-46) — a scanned table/room QR carries
      // `?tab=menu&spot={code}&src=qr`. #4490 Explorer W3 — every tab the
      // buyer web page accepts (menu, reservations, entry, groups, hire,
      // by_the_hour, plans, rooms, whats_on) through the ONE shared parser.
      // `PublicVenueTabs` falls back to "overview" when the tab is not
      // visible for this venue, so a link never lands on an empty tab.
      initialTab={venueTabFromParam(requestedTab) ?? "overview"}
      features={features}
      onOpenEvent={handleOpenEvent}
      entryBody={renderEntryBody}
      groupsBody={renderGroupsBody}
      hireBody={renderHireBody}
      hourBody={renderHourBody}
      plansBody={renderPlansBody}
      refreshState={
        routeState === "populated-error"
          ? "error"
          : routeState === "populated-refreshing"
            ? "refreshing"
            : "ready"
      }
      refreshErrorVersion={query.errorUpdatedAt}
      onRetryRefresh={handleRetryVenue}
      onRetryReservability={() => {
        void query.refetch();
      }}
      stayState={
        !isStayVenue
          ? undefined
          : stayQuery.isLoading
            ? "loading"
            : stayQuery.isError
              ? "error"
              : stayQuery.data === null || stayQuery.data === undefined
                ? "unavailable"
                : "ready"
      }
      stayDetail={stayQuery.data ?? null}
      stayQuote={stayQuote}
      safeAreaInsets={insets}
      loadThemeFont={useConsumerThemeFont}
      bookingBody={renderBookingBody}
      reservationSheet={renderReservationSheet}
      // #1793 — ONE ordering slot, one lazy chunk. The surface owns its own
      // state, so this route imports nothing of ordering at module scope — which
      // matters because that state reaches the native payment SDK, and a route
      // that pulls a native-only chain at module scope cannot be mounted by the
      // web render suites at all.
      ordering={{
        menuBody: (context: PublicVenueOrderingSlotContext) => (
          <React.Suspense
            fallback={
              /* Never a blank menu pane while the ordering chunk loads —
                 the display-only list IS the honest thing to show. */
              <PublicMenuSections
                groups={context.menu}
                palette={context.palette}
                surface={context.surface}
                theme={context.theme}
              />
            }
          >
            <LazyOrderingSurface
              palette={context.palette}
              surface={context.surface}
              theme={context.theme}
              brandSlug={typeof brandSlug === "string" ? brandSlug : ""}
              venueSlug={typeof venueSlug === "string" ? venueSlug : ""}
              spotCode={spotCode}
              entrySource={entrySource}
              menu={context.menu}
              menuWindows={venue.menuWindows}
              timezone={venue.timezone}
              countryCode={venue.countryCode}
              // W3 fix 4 (W3-N36): ordering owns the Menu tab's bottom edge.
              onBottomBarChange={context.onBottomBarChange}
              // W3 fix 5 (W3-N37): the order bar docks at the Menu tab's edge.
              onOrderBarChange={context.onOrderBarChange}
            />
          </React.Suspense>
        ),
      }}
      onAnalytics={handleAnalytics}
      onShare={handleShare}
      onClose={handleClose}
      onOpenBrand={handleOpenBrand}
      onMessageBrand={venueMessageOpener === null ? undefined : venueMessageOpener.open}
      onOpenMaps={handleOpenMaps}
      onCopyAddress={handleCopyAddress}
      overviewSlot={renderExplorerOverview}
      // #4347 wave 4 — only a venue opened from the deck has the card that
      // Save and Schedule act on; otherwise the page keeps its own reserve bar.
      // A bar that failed to load hands the edge back to that bar (A-1).
      actionBar={deckHandoff === null || explorerBarFailed ? undefined : renderExplorerBar}
      actionBarHeight={EXPLORER_BAR_HEIGHT}
    />
    {venueMessageReady && venueMessageBrand !== null && venueEnquiry !== null ? (
      <VenueMessageBoundary>
        <React.Suspense fallback={null}>
        <VenueMessageController
          brand={venueMessageBrand}
          venue={venueEnquiry}
          onOpener={handleVenueMessageOpener}
        />
        </React.Suspense>
      </VenueMessageBoundary>
    ) : null}
    </>
  );
}

function StateView({
  title,
  body,
  loading = false,
  retry,
  close,
}: {
  title: string;
  body?: string;
  loading?: boolean;
  retry?: React.ReactNode;
  close?: React.ReactNode;
}): React.ReactElement {
  return (
    <View style={styles.state}>
      {close ?? null}
      {loading ? <ActivityIndicator /> : null}
      <Text style={styles.stateTitle}>{title}</Text>
      {body !== undefined ? <Text style={styles.stateBody}>{body}</Text> : null}
      {retry === undefined ? null : (
        <View style={styles.coldRetryWrap}>{retry}</View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bookingPrompt: { gap: 16 },
  promptBody: { fontSize: 14, lineHeight: 21 },
  promptCta: {
    minHeight: 52,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 999,
  },
  promptCtaLabel: { fontSize: 16, fontWeight: "900" },
  reservedTitle: { fontSize: 28, lineHeight: 34, fontWeight: "900" },
  state: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    padding: 24,
    backgroundColor: "#0c0e12",
  },
  stateTitle: {
    color: "#ffffff",
    fontSize: 18,
    fontWeight: "700",
    textAlign: "center",
  },
  stateBody: {
    color: "rgba(255,255,255,0.72)",
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
  },
  coldRetryWrap: {
    marginTop: 6,
  },
  paneLoading: { minHeight: 88, alignItems: "center", justifyContent: "center" },
});
