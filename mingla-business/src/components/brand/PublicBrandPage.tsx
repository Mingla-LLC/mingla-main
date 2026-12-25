import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Linking, Platform } from "react-native";
import { useRouter } from "expo-router";
import Head from "expo-router/head";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  PublicBrandPage as SharedPublicBrandPage,
  type PublicBrand,
  type PublicBrandEvent,
  type PublicBrandExperience,
  type PublicBrandTrip,
  type PublicBrandUpcoming,
  type PublicBrandVenueSummary,
  type PublicMenuGroup,
} from "@mingla/brand-rendering";
import {
  boldFontFamily,
  createThemePalette,
  resolveTheme,
  type ResolvedTheme,
} from "@mingla/offering-rendering";
// #4111 — the page foot and the topic mapping, by DEEP specifier (the sheet
// itself is loaded lazily inside useBrandMessage).
import type { BrandPageFootHandle } from "@mingla/brand-rendering/enquiry/BrandPageFoot";
import {
  enquiryOfferingsFromSections,
  enquiryVenueFromSummary,
} from "@mingla/brand-rendering/enquiry/enquiryPageData";
import { captureWeb } from "../../analytics/webAnalytics";
import { loadCustomLinks } from "@mingla/brand-rendering/customLinksLoader";
import { handleBrandCustomLinkTap } from "./brandCustomLinkTap";
import { recordShareDestination } from "../../analytics/shareDestination";
import {
  captureOfferingCta,
  captureOfferingPageView,
  type OfferingEngagementScope,
} from "../../services/offeringEngagementCapture";

import {
  brandOgImageUrl,
  brandPublicUrl,
  eventPublicPath,
  tripPublicPath,
  venuePublicPath,
} from "../../constants/publicUrls";
import { useAuth } from "../../context/AuthContext";
import { useBrandFollow } from "../../hooks/useBrandFollow";
import { useBrandFollowerCount } from "../../hooks/useBrandFollowerCount";
import type {
  PublicExperienceCard,
  PublicTripCard,
  PublicUpcomingRow,
  PublicVenueDetail,
  PublicEventRecord,
} from "../../services/publicEventsService";
import type { Brand } from "../../store/currentBrandStore";
import { formatDraftDateLine } from "../../utils/eventDateDisplay";
import { shareCanonicalPublicPageOnWeb } from "../../utils/shareCanonicalPublicPageOnWeb";
import { useThemeFont } from "../../theme/useThemeFont";

import {
  useBrandMessage,
  viewerNameFromUser,
} from "../brandContact/useBrandMessage";
import { useStayInLoop } from "../brandContact/useStayInLoop";
import { ShareModal } from "../ui/ShareModal";
import { SimpleConfirmDialog } from "../ui/SimpleConfirmDialog";
import { Toast } from "../ui/Toast";

// #5022 — the loyalty line waits until the page is idle; the page is whole without it.
const BuyerLoyaltyLine = React.lazy(() =>
  new Promise((idle) => (globalThis.requestIdleCallback ?? ((run) => setTimeout(run, 2000)))(idle))
    .then(() => import("../buyer/BuyerLoyaltyLine"))
    .catch(() => ({ default: (): null => null })),
);
// #4111 — the page foot sits below the fold; lazy so it never weighs on the
// shared boot chunk. The ref (focus Email) passes through React.lazy.
const BrandPageFoot = React.lazy(
  () => import("@mingla/brand-rendering/enquiry/BrandPageFoot"),
);

interface PublicBrandPageProps {
  brand: Brand;
  events: PublicEventRecord[];
  // #3426 — mapped and passed through; the shared page renders it on its Past
  // tab when no server `past` feed is supplied (it was discarded before).
  pastEvents?: PublicEventRecord[];
  trips: PublicTripCard[];
  pastTrips?: PublicTripCard[];
  experiences?: PublicExperienceCard[];
  upcoming?: PublicUpcomingRow[];
  upcomingHasMore?: boolean;
  /**
   * #3426 — offerings in progress now (server-decided), top of the Upcoming tab.
   * Already in the shared shape (`@mingla/brand-rendering/brandSectionFeed`
   * maps them), so they pass straight through.
   */
  happeningNow?: PublicBrandUpcoming[];
  /** #3426 — the Past tab rows, most recent first. undefined = no server feed. */
  past?: PublicBrandUpcoming[];
  pastHasMore?: boolean;
  pastLoadState?: "ready" | "loading_more" | "error";
  onLoadMorePast?: () => void;
  venue?: PublicVenueDetail | null;
  /**
   * Issue #1365 — verified venues for the Reservations tab, mapped from the
   * anon-safe venue_public_view by the route.
   */
  venues?: PublicBrandVenueSummary[];
  venuesLoadState?: "loading" | "ready" | "error";
  onRetryVenues?: () => void;
  /** Re-resolve retained public truth before an authenticated follow write. */
  revalidateBeforeFollow?: () => Promise<boolean>;
  /** ORCH-1186-C — DISPLAY-ONLY menu groups (shared shape; passed through). */
  menu?: PublicMenuGroup[];
  resolvedTheme?: ResolvedTheme;
  useDirectionCIdentity?: boolean;
}

const canonicalUrl = (brand: Brand): string => brandPublicUrl(brand.slug);

const mapBrand = (brand: Brand): PublicBrand => ({
  id: brand.id,
  slug: brand.slug,
  displayName: brand.displayName,
  address: brand.address,
  coverHue: brand.coverHue,
  coverMediaUrl: brand.coverMediaUrl,
  coverMediaType: brand.coverMediaType,
  photo: brand.photo,
  bio: brand.bio,
  tagline: brand.tagline,
  links: brand.links,
  contact: brand.contact,
  theme: brand.theme,
});

const mapEvent = (event: PublicEventRecord): PublicBrandEvent => ({
  id: event.id,
  name: event.name,
  brandSlug: event.brandSlug,
  eventSlug: event.eventSlug,
  status: event.status,
  eventType: event.event_type === "rsvp" ? "rsvp" : "event",
  operatorEndedAtUtc: null,
  terminalSource: event.terminalSource,
  masterStartAtUtc: event.masterStartAtUtc ?? null,
  masterEndAtUtc: event.masterEndAtUtc ?? null,
  masterTimezone: event.timezone,
  dateLine: formatDraftDateLine(event),
  venueName: event.venueName,
  format: event.format,
  coverHue: event.coverHue,
  coverMediaUrl: event.coverMediaUrl,
  coverMediaType: event.coverMediaType,
  currency: event.currency,
  // ORCH-1006 Slice 3 — prefer server-computed all-in for "From £X".
  displayPriceCents: event.displayPriceCents ?? null,
  displaySalePriceCents: event.displaySalePriceCents ?? null,
  displayCurrency: event.displayCurrency ?? null,
  tickets: event.tickets.map((ticket) => ({
    priceGbp: ticket.priceGbp,
    currency: ticket.currency,
    isFree: ticket.isFree,
    visibility: ticket.visibility,
  })),
});

const mapTrip = (trip: PublicTripCard): PublicBrandTrip => ({
  id: trip.id,
  slug: trip.slug,
  brandSlug: trip.brandSlug,
  title: trip.title,
  destinationText: trip.destinationText,
  coverMediaUrl: trip.coverMediaUrl,
  coverMediaType: trip.coverMediaType,
  status: trip.status,
  startAt: trip.startAt,
  endAt: trip.endAt,
  timezone: trip.timezone,
  bookingsClosed: trip.bookingsClosed,
  spotsLeft: trip.spotsLeft,
  minPriceCents: trip.minPriceCents,
  currency: trip.currency,
  hasFreeTier: trip.hasFreeTier,
});

const mapExperience = (
  experience: PublicExperienceCard,
): PublicBrandExperience => ({
  experienceId: experience.experienceId,
  brandId: experience.brandId,
  brandSlug: experience.brandSlug,
  brandName: experience.brandName,
  experienceSlug: experience.experienceSlug,
  name: experience.name,
  bio: experience.bio,
  coverMediaUrl: experience.coverMediaUrl,
  // ORCH-1155 — thread the experience cover media type to the shared card.
  coverMediaType: experience.coverMediaType,
  theme: experience.theme,
  venueText: experience.venueText,
  nextOccurrenceAt: experience.nextOccurrenceAt,
  priceFromMinorUnits: experience.priceFromMinorUnits,
  currency: experience.currency,
  isFree: experience.isFree,
  publishedAt: experience.publishedAt,
});

const mapUpcoming = (item: PublicUpcomingRow): PublicBrandUpcoming => ({
  offeringId: item.offeringId,
  brandId: item.brandId,
  brandSlug: item.brandSlug,
  brandName: item.brandName,
  offeringType: item.offeringType,
  offeringSlug: item.offeringSlug,
  name: item.name,
  bio: item.bio,
  coverMediaUrl: item.coverMediaUrl,
  coverMediaType: item.coverMediaType,
  theme: item.theme,
  startsAt: item.startsAt,
  priceFromMinorUnits: item.priceFromMinorUnits,
  currency: item.currency,
  isFree: item.isFree,
  publishedAt: item.publishedAt,
});

export const PublicBrandPage: React.FC<PublicBrandPageProps> = ({
  brand,
  events,
  pastEvents = [],
  trips,
  pastTrips = [],
  experiences = [],
  upcoming = [],
  upcomingHasMore = false,
  happeningNow = [],
  past,
  pastHasMore = false,
  pastLoadState = "ready",
  onLoadMorePast,
  venue = null,
  venues = [],
  venuesLoadState = "ready",
  onRetryVenues,
  revalidateBeforeFollow,
  menu = [],
  resolvedTheme,
  useDirectionCIdentity = false,
}) => {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  // #3682 Wave 2.3 — Follow on buyer web / Host preview. Anon-tolerant: useAuth
  // returns null user; the Follow control still renders and prompts sign-in.
  const brandFollow = useBrandFollow(user?.id ?? null, brand.id);
  const followerCountQuery = useBrandFollowerCount(brand.id);
  const [shareModalVisible, setShareModalVisible] = useState(false);
  const [unfollowOpen, setUnfollowOpen] = useState(false);
  const [signInFollowOpen, setSignInFollowOpen] = useState(false);
  // #4111 — signed-out web Follow scrolls to the foot's "Stay in the loop" box
  // and focuses Email (it replaced #3682's email sheet on this page). After a
  // subscribe request the Follow control shows Pending until confirmed.
  const footRef = useRef<BrandPageFootHandle>(null);
  const [followEmailPending, setFollowEmailPending] = useState(false);
  const [toast, setToast] = useState<{
    visible: boolean;
    message: string;
    kind: "success" | "error" | "info";
  }>({ visible: false, message: "", kind: "info" });
  const theme = useMemo(
    () => resolvedTheme ?? resolveTheme(brand.theme, null),
    [brand.theme, resolvedTheme],
  );
  // ORCH-1083: load this brand's theme font on demand (no longer eager at root).
  useThemeFont(theme.fontFamilyValue);
  // issue #1023 — the bold face for the brand name and headings (native never
  // derives it from fontWeight for a Google family).
  useThemeFont(boldFontFamily(theme));
  const sharedBrand = useMemo(() => mapBrand(brand), [brand]);
  const sharedEvents = useMemo(() => events.map(mapEvent), [events]);
  const sharedPastEvents = useMemo(() => pastEvents.map(mapEvent), [pastEvents]);
  const sharedTrips = useMemo(() => trips.map(mapTrip), [trips]);
  const sharedPastTrips = useMemo(() => pastTrips.map(mapTrip), [pastTrips]);
  const sharedExperiences = useMemo(
    () => experiences.map(mapExperience),
    [experiences],
  );
  const sharedUpcoming = useMemo(() => upcoming.map(mapUpcoming), [upcoming]);
  const palette = useMemo(() => createThemePalette(theme), [theme]);
  const showStayInLoop = Platform.OS === "web" && !user?.id;
  const brandCountryIso = brand.countryCode ?? null;
  const stayInLoop = useStayInLoop({
    brandId: brand.id,
    brandSlug: brand.slug,
    countryIso: brandCountryIso,
    onRequested: () => setFollowEmailPending(true),
  });
  const enquiryOfferings = useMemo(
    () =>
      enquiryOfferingsFromSections({
        happeningNow,
        upcoming: sharedUpcoming,
        past,
      }),
    [happeningNow, past, sharedUpcoming],
  );
  const firstVenue = venues[0] ?? null;
  const enquiryVenue = useMemo(
    () => enquiryVenueFromSummary(firstVenue),
    [firstVenue],
  );
  const messageTarget = useMemo(
    () => ({
      id: brand.id,
      name: brand.displayName,
      slug: brand.slug,
      theme,
      countryIso: brandCountryIso,
    }),
    [brand.displayName, brand.id, brand.slug, brandCountryIso, theme],
  );
  const brandMessage = useBrandMessage({
    brand: messageTarget,
    viewer: { userId: user?.id ?? null, name: viewerNameFromUser(user) },
    entry: "brand_page",
    offerings: enquiryOfferings,
    venue: enquiryVenue,
    resumePath: `/b/${brand.slug}`,
    onBookTable:
      firstVenue === null
        ? undefined
        : () => {
            router.push(
              `${venuePublicPath({ brandSlug: brand.slug, venueSlug: firstVenue.slug })}?tab=reservations` as never,
            );
          },
  });
  const engagementScope = useMemo<OfferingEngagementScope>(
    () => ({ brandId: brand.id, entityType: "brand", entityId: null }),
    [brand.id],
  );
  // The scope only changes with brand.id; a ref keeps handleOpenExternal's
  // identity tied to the website link it compares against.
  const engagementScopeRef = useRef(engagementScope);
  engagementScopeRef.current = engagementScope;
  useEffect(() => {
    void captureOfferingPageView(engagementScope);
  }, [engagementScope]);

  const handleClose = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/" as never);
    }
  }, [router]);

  const handleShare = useCallback((): void => {
    // #4037 decision 5 — a share tap is engagement on the brand page.
    void captureOfferingCta(engagementScopeRef.current, "share");
    if (Platform.OS === "web") {
      void shareCanonicalPublicPageOnWeb({
        url: canonicalUrl(brand),
        title: `${brand.displayName} on Mingla`,
        description: brand.bio?.slice(0, 200) ?? brand.tagline ?? undefined,
      });
      return;
    }
    setShareModalVisible(true);
  }, [brand]);

  // #3187 P2-1 — the brand renderer opens the website, socials, email and phone
  // through this ONE callback (its default is Linking.openURL). Supplying it
  // lets a share recipient's website or call tap be recorded; socials and email
  // have no destination action in the relay, so they record nothing. The open
  // itself is unchanged, except that a failure is now logged instead of dropped.
  const websiteUrl = brand.links?.website;
  const handleOpenExternal = useCallback(
    (url: string): void => {
      if (url.startsWith("tel:")) recordShareDestination("call");
      else if (websiteUrl !== undefined && url === websiteUrl) recordShareDestination("website");
      // issue #4037 — the same two CTAs count toward the host's page traffic.
      if (url.startsWith("tel:")) void captureOfferingCta(engagementScopeRef.current, "call");
      else if (websiteUrl !== undefined && url === websiteUrl) {
        void captureOfferingCta(engagementScopeRef.current, "website");
      }
      void Linking.openURL(url).catch((error: unknown) => {
        console.warn("[public-brand] could not open link", error instanceof Error ? error.message : String(error));
      });
    },
    [websiteUrl],
  );

  // #4737 — a tap on one of the brand's own links. Web records the tap (the
  // renderer's anchor opens it); native opens the in-app browser. Never the
  // website CTA counts (see brandCustomLinkTap.ts).
  // The stored count (the server check keeps stored links valid). The rules
  // are not imported here: they live in the links feature's lazy chunk.
  const customLinkCount = brand.links?.custom?.length ?? 0;
  const handleOpenCustomLink = useCallback(
    (link: { label: string; url: string }, position: number): void => {
      void handleBrandCustomLinkTap(
        {
          brand: { id: brand.id, slug: brand.slug },
          link,
          position,
          linkCount: customLinkCount,
        },
        {
          platform: Platform.OS,
          capture: captureWeb,
          loadRules: loadCustomLinks,
          openBrowser: async (url: string) => {
            const WebBrowser = await import("expo-web-browser");
            return WebBrowser.openBrowserAsync(url);
          },
          openUrl: (url: string) => Linking.openURL(url),
          warn: (message: string, detail: string) => console.warn(message, detail),
        },
      );
    },
    [brand.id, brand.slug, customLinkCount],
  );

  const handleOpenEvent = useCallback(
    (event: PublicBrandEvent): void => {
      recordShareDestination("view_offering");
      void captureOfferingCta(engagementScopeRef.current, "view_offering");
      router.push(
        eventPublicPath({
          brandSlug: event.brandSlug,
          eventSlug: event.eventSlug,
        }) as never,
      );
    },
    [router],
  );

  const handleOpenTrip = useCallback(
    (trip: PublicBrandTrip): void => {
      recordShareDestination("view_offering");
      void captureOfferingCta(engagementScopeRef.current, "view_offering");
      router.push(
        tripPublicPath({
          brandSlug: trip.brandSlug,
          tripSlug: trip.slug,
        }) as never,
      );
    },
    [router],
  );

  const handleOpenExperience = useCallback(
    (experience: PublicBrandExperience): void => {
      recordShareDestination("view_offering");
      void captureOfferingCta(engagementScopeRef.current, "view_offering");
      router.push(
        `/exp/${experience.brandSlug}/${experience.experienceSlug}` as never,
      );
    },
    [router],
  );

  // Issue #1365 — Reservations card tap → the per-venue public page.
  const handleOpenVenue = useCallback(
    (item: PublicBrandVenueSummary): void => {
      recordShareDestination("view_venue");
      void captureOfferingCta(engagementScopeRef.current, "view_venue");
      captureWeb("brand_venue_selected", {
        surface: Platform.OS === "web" ? "buyer_web" : "business_preview",
        brand_id: brand.id,
        venue_id: item.id,
        reservable_state: item.reservationState ?? "error",
        source_tab: "reservations",
      });
      const path = venuePublicPath({
        brandSlug: brand.slug,
        venueSlug: item.slug,
      });
      router.push(
        `${path}${item.reservationState === "available" ? "?tab=reservations" : ""}` as never,
      );
    },
    [brand.id, brand.slug, router],
  );

  const handleOpenUpcoming = useCallback(
    (item: PublicBrandUpcoming): void => {
      recordShareDestination("view_offering");
      void captureOfferingCta(engagementScopeRef.current, "view_offering");
      if (item.offeringType === "trip") {
        router.push(
          tripPublicPath({
            brandSlug: item.brandSlug,
            tripSlug: item.offeringSlug,
          }) as never,
        );
        return;
      }
      if (item.offeringType === "experience") {
        router.push(`/exp/${item.brandSlug}/${item.offeringSlug}` as never);
        return;
      }
      router.push(
        eventPublicPath({
          brandSlug: item.brandSlug,
          eventSlug: item.offeringSlug,
        }) as never,
      );
    },
    [router],
  );

  const showToast = useCallback(
    (message: string, kind: "success" | "error" | "info"): void => {
      setToast({ visible: true, message, kind });
    },
    [],
  );

  // #3682 C7 — Follow tap only follows; Following opens ConfirmDialog (Alert.alert
  // is a silent no-op on react-native-web).
  const handleToggleFollow = useCallback((): void => {
    if (!user?.id) {
      // Web: the foot's "Stay in the loop" box (#4111). Native: sign-in prompt.
      if (Platform.OS === "web") {
        footRef.current?.focusEmail();
        return;
      }
      setSignInFollowOpen(true);
      return;
    }
    const followCurrentBrand = async (): Promise<void> => {
      if (
        revalidateBeforeFollow !== undefined &&
        !(await revalidateBeforeFollow())
      ) {
        throw new Error("brand_revalidation_failed");
      }
      await brandFollow.follow();
    };
    void followCurrentBrand()
      .then(() => {
        showToast(`You're following ${brand.displayName}.`, "success");
        captureWeb("brand_followed", {
          surface: Platform.OS === "web" ? "buyer_web" : "business_preview",
          brand_id: brand.id,
          brand_slug: brand.slug,
          source: "brand_page",
        });
      })
      .catch(() => {
        showToast(
          `Couldn't follow ${brand.displayName}. Try again.`,
          "error",
        );
      });
  }, [
    brand.displayName,
    brand.id,
    brand.slug,
    brandFollow,
    revalidateBeforeFollow,
    showToast,
    user?.id,
  ]);

  const handleFollowingMenu = useCallback((): void => {
    setUnfollowOpen(true);
  }, []);

  const handleConfirmUnfollow = useCallback((): void => {
    const unfollowCurrentBrand = async (): Promise<void> => {
      if (
        revalidateBeforeFollow !== undefined &&
        !(await revalidateBeforeFollow())
      ) {
        throw new Error("brand_revalidation_failed");
      }
      await brandFollow.unfollow();
    };
    void unfollowCurrentBrand()
      .then(() => {
        setUnfollowOpen(false);
        showToast(`Unfollowed ${brand.displayName}.`, "success");
        captureWeb("brand_unfollowed", {
          surface: Platform.OS === "web" ? "buyer_web" : "business_preview",
          brand_id: brand.id,
          brand_slug: brand.slug,
          source: "brand_page",
        });
      })
      .catch(() => {
        showToast("Couldn't update. Try again.", "error");
      });
  }, [
    brand.displayName,
    brand.id,
    brand.slug,
    brandFollow,
    revalidateBeforeFollow,
    showToast,
  ]);

  const pageTitle =
    venue?.isVerifiedVenue === true && venue.city !== null
      ? `${brand.displayName} · ${venue.city} on Mingla`
      : `${brand.displayName} on Mingla`;
  const metaDescription =
    brand.bio?.slice(0, 160) ??
    brand.tagline ??
    (venue?.isVerifiedVenue === true && venue.city !== null
      ? `${brand.displayName} in ${venue.city}`
      : brand.displayName);

  return (
    <>
      {Platform.OS === "web" ? (
        <Head>
          <title>{pageTitle}</title>
          <meta name="description" content={metaDescription} />
          <meta property="og:title" content={pageTitle} />
          <meta
            property="og:description"
            content={
              brand.bio?.slice(0, 200) ?? brand.tagline ?? metaDescription
            }
          />
          <meta property="og:url" content={canonicalUrl(brand)} />
          <meta
            property="og:image"
            content={brandOgImageUrl({
              brandSlug: brand.slug,
              profilePhotoUrl: brand.photo,
            })}
          />
          <meta property="og:type" content="profile" />
          <meta name="twitter:card" content="summary_large_image" />
          <meta name="twitter:title" content={brand.displayName} />
          <meta
            name="twitter:description"
            content={
              brand.bio?.slice(0, 200) ?? brand.tagline ?? brand.displayName
            }
          />
          <meta
            name="twitter:image"
            content={brandOgImageUrl({
              brandSlug: brand.slug,
              profilePhotoUrl: brand.photo,
            })}
          />
          <link rel="canonical" href={canonicalUrl(brand)} />
        </Head>
      ) : null}
      <SharedPublicBrandPage
        brand={sharedBrand}
        useDirectionCIdentity={useDirectionCIdentity}
        events={sharedEvents}
        pastEvents={sharedPastEvents}
        trips={sharedTrips}
        pastTrips={sharedPastTrips}
        experiences={sharedExperiences}
        upcoming={sharedUpcoming}
        upcomingHasMore={upcomingHasMore}
        happeningNow={happeningNow}
        past={past}
        pastHasMore={pastHasMore}
        pastLoadState={pastLoadState}
        menu={menu}
        venues={venues}
        venuesLoadState={venuesLoadState}
        followerCount={
          followerCountQuery.isError ? null : followerCountQuery.data
        }
        followerCountLoading={
          followerCountQuery.isPending && !followerCountQuery.isError
        }
        isFollowing={brandFollow.isFollowing}
        followPending={brandFollow.isPending || followEmailPending}
        followState={
          followEmailPending && !brandFollow.isFollowing
            ? "pending"
            : undefined
        }
        venue={
          venue === null
            ? null
            : {
                isVerifiedVenue: true,
                city: venue.city,
                venueCategory: venue.venueCategory,
              }
        }
        theme={theme}
        chromeTopOffset={insets.top + 8}
        contentBottomInset={insets.bottom + 24}
        foot={
          <>
          {/* #5022 — only when this host has a loyalty card. */}
          <React.Suspense fallback={null}>
            <BuyerLoyaltyLine
              brandId={brand.id}
              eventId={null}
              colors={palette}
            />
          </React.Suspense>
          <React.Suspense fallback={null}>
          <BrandPageFoot
            ref={footRef}
            brandName={brand.displayName}
            palette={palette}
            theme={theme}
            loop={showStayInLoop ? stayInLoop : undefined}
            message={
              brandMessage.available
                ? {
                    onPress: () => brandMessage.open(),
                    replyMinutes: brandMessage.replyMinutes,
                  }
                : undefined
            }
          />
          </React.Suspense>
          </>
        }
        callbacks={{
          onClose: handleClose,
          onShare: handleShare,
          onToggleFollow: handleToggleFollow,
          onFollowingMenu: handleFollowingMenu,
          onOpenEvent: handleOpenEvent,
          onOpenTrip: handleOpenTrip,
          onOpenExperience: handleOpenExperience,
          onOpenUpcoming: handleOpenUpcoming,
          onOpenVenue: handleOpenVenue,
          onOpenExternal: handleOpenExternal,
          onOpenCustomLink: handleOpenCustomLink,
          onRetryVenues,
          onLoadMorePast,
          onReservationsTabViewed: () => {
            captureWeb("brand_reservations_tab_viewed", {
              surface: Platform.OS === "web" ? "buyer_web" : "business_preview",
              brand_id: brand.id,
              venue_count: venues.length,
            });
          },
          // #4111 — desktop side panel Message, only when enquiries are on.
          onMessage: brandMessage.available
            ? () => brandMessage.open()
            : undefined,
        }}
      />
      <ShareModal
        visible={shareModalVisible}
        onClose={() => setShareModalVisible(false)}
        url={canonicalUrl(brand)}
        contentKind="brand"
        title={`${brand.displayName} on Mingla`}
        description={brand.bio?.slice(0, 200) ?? brand.tagline}
      />
      {brandMessage.overlays}
      <SimpleConfirmDialog
        visible={signInFollowOpen}
        onClose={() => setSignInFollowOpen(false)}
        onConfirm={() => {
          setSignInFollowOpen(false);
          const resume = `/b/${brand.slug}`;
          router.push(
            `/auth?next=${encodeURIComponent(resume)}` as never,
          );
        }}
        title={`Sign in to follow ${brand.displayName}`}
        description="Hear about new dates first."
        confirmLabel="Sign in"
        cancelLabel="Not now"
        testID="public-brand-follow-signin"
      />
      <SimpleConfirmDialog
        visible={unfollowOpen}
        onClose={() => setUnfollowOpen(false)}
        onConfirm={handleConfirmUnfollow}
        title={`Following ${brand.displayName}`}
        description="Stop hearing about new dates from this brand."
        confirmLabel="Unfollow"
        cancelLabel="Cancel"
        destructive
        confirmLoading={brandFollow.isPending}
        testID="public-brand-unfollow"
      />
      <Toast
        visible={toast.visible}
        kind={toast.kind}
        message={toast.message}
        onDismiss={() =>
          setToast((prev) => ({ ...prev, visible: false }))
        }
      />
    </>
  );
};
