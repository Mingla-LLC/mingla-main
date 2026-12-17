/**
 * TripPreview — buyer-eye preview of a Trip. Used in:
 *   - Public buyer-anon route /t/{brandSlug}/{tripSlug} (FOUNDATION mode —
 *     ORCH-1138 Direction A: immersive parallax cover + body-level fixed chrome
 *     + brand-themed palette + responsive desktop two-column sticky panel).
 *   - Wizard Step 5 review-before-publish (LEGACY mode — the framed inline
 *     preview; no shell, no chrome, no palette).
 *
 * Tr2 (ORCH-0859) → rebuilt by ORCH-1138 onto the shared @mingla/offering-
 * rendering foundation. The mode is chosen by whether `palette` is provided:
 *   palette PRESENT → FOUNDATION mode (ParallaxCoverShell-composed full page).
 *   palette ABSENT  → LEGACY mode (the prior inline framed render, byte-stable
 *                     for the wizard Step-5 caller — TripCreatorStep5Review).
 *
 * Anon-tolerant: this component does NOT call useAuth. The public route passes
 * the Trip + Brand payload from usePublicTripBySlug + the resolved palette/theme
 * + chrome handlers; the wizard caller passes the in-flight draft Trip +
 * currentBrand with NO palette.
 *
 * Constitution rule 9 — renders ONLY real model fields: per-day items
 * (ordinal/date/title/narrative/media), inclusions, route legs, destination map
 * (only when lat/lng present). NO timed stops, NO trip-level gallery, NO brand
 * bio, NO placeholder map.
 */

import React from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";

// ORCH-1138 device-rework #3 — scroll/layout handler aliases for the float→dock
// Reserve CTA, forwarded to ParallaxCoverShell.
type ParallaxScrollHandler = (
  event: NativeSyntheticEvent<NativeScrollEvent>,
) => void;
type ParallaxLayoutHandler = (event: LayoutChangeEvent) => void;

import {
  radius as radiusTokens,
  color,
  space,
  type,
  scrim,
} from "../../constants/designSystem";
import {
  boldFontFamily,
  createThemePalette,
  formatTripDateRange,
  offeringSurfaceStyles,
  type ResolvedTheme,
  type ThemePalette,
} from "@mingla/offering-rendering";
// META-ORCH-1174 Leg A — the FOUNDATION mode now renders the ONE shared
// TripOfferingBody (sections 2→11) inside ParallaxCoverShell. The forked inline
// body parts (DayByDay / RefundLadder / MetaChip / route block / map / payment
// mockup) are RETIRED here in favor of the shared package components.
import {
  ParallaxCoverShell,
  useResponsiveLayout,
  TripOfferingBody,
  dayPhotoViewerRequest,
  type PhotoViewerRequest,
  FollowerCountLine,
  TripOfferingPaymentChoice,
  normalizeCityCountry,
  type SocialProofSummary,
  type TripOfferingBrand,
  type TripOfferingCallbacks,
  type TripOfferingData,
  type TripOfferingState,
  type TripPaymentPlanChoice,
  type TripReserveLine,
} from "@mingla/offering-rendering";
// issue #3281 S2 — each ticket/package/option's add-ons (EXPO_PUBLIC_FF_EXTRAS_ENABLED; off = no slot).
import { publicAddOnsSlot } from "../addOns/publicAddOnsSlot";
import type { OfferingAddOnsSlot } from "@mingla/offering-rendering/OfferingAddOnsBlock";
import { EventCoverMedia } from "../ui/EventCoverMedia";
// issue #4921 (delta 2): a day photo opens full screen (Host preview + buyer web).
import { OfferingPhotoViewer } from "../media/LazyOfferingPhotoViewer";
import { Icon } from "../ui/Icon";
import { CollapsibleDescription } from "../offering/CollapsibleDescription";
import type {
  Trip,
  TripDay,
  TripInclusion,
  TripPricingTier,
} from "../../services/tripsService";
import type { BrandStripeStatus } from "../../store/currentBrandStore";
// #3372 — naira shows "₦", not "NGN", in the trip preview (#3341 rule).
import { withCurrencyGlyph } from "@mingla/offering-rendering/currencyGlyph";
import { accentFill, themeFontFace } from "@mingla/offering-rendering/themeAccentStyle";
// #4518 — trip day pictures take the picture road (one fallback).
import { OfferingRoutedImage } from "@mingla/offering-rendering/useOfferingImageUri";

export interface TripPreviewBrand {
  id: string;
  slug: string;
  name: string;
  bio?: string | null;
  coverMediaUrl?: string | null;
  /**
   * ORCH-1138 FIX-3 — the brand cover's media type + hue so the "Presented by"
   * chip renders gif/video covers via the media-aware EventCoverMedia and a clean
   * themed hue fallback when there's no cover (instead of a broken <Image> alt).
   * OPTIONAL + additive (anon-tolerant): callers that don't pass them get the hue
   * fallback. null ⇒ no cover.
   */
  coverMediaType?: "image" | "video" | "gif" | null;
  coverHue?: number | null;
  /**
   * ORCH-1076 Stream B — brand Stripe-readiness, threaded ONLY from the
   * authenticated trip creator route (app/trip/[id]/edit.tsx) so the wizard can
   * proactively gate a paid trip's Publish. OPTIONAL + additive: the public
   * buyer-anon /t/{slug} route never passes it (and never publishes), so this
   * keeps TripPreviewBrand anon-tolerant.
   */
  stripeStatus?: BrandStripeStatus | null;
  /** #1919 / #3645 provider-neutral payout fields used only by authenticated authoring. */
  paymentProvider?: "stripe" | "paystack";
  paystackSubaccountCode?: string | null;
  /** #3645 — active Paystack recipient (detail/hook); payout-ready without subaccount. */
  hasPaystackRecipient?: boolean | null;
  /** #3645 — NG hold-rail stamp; charge-ready without a bank when set. */
  payoutHoldCutoverAt?: string | null;
  /** #3645 — Stripe charges_enabled cache (charge-ready when true). */
  chargesEnabled?: boolean | null;
  /** #3645 — Stripe payouts_enabled cache (payout-ready when true). */
  payoutsEnabled?: boolean | null;
}

export interface TripPreviewProps {
  trip: Trip;
  brand: TripPreviewBrand;
  /** When true, render the legacy "Reserve my spot" CTA. False for wizard preview. */
  showCta?: boolean;
  /** Optional body padding override for framed parent surfaces like the wizard. */
  contentPadding?: number;
  /** Fired when buyer taps the legacy CTA. Required when showCta=true. */
  onReserveTap?: () => void;
  testID?: string;
  /** Business public-web #1615 identity overlay; absent preserves preview/consumer hosts. */
  useDirectionCIdentity?: boolean;

  // ===================== ORCH-1138 FOUNDATION mode (all OPTIONAL) =====================
  /**
   * The resolved brand palette (from createThemePalette). PRESENT ⇒ FOUNDATION
   * mode: TripPreview composes the immersive ParallaxCoverShell. ABSENT ⇒ LEGACY
   * inline render (wizard preview), unchanged.
   */
  palette?: ThemePalette;
  /** Resolved theme (font + entrance animation). Required in FOUNDATION mode. */
  theme?: ResolvedTheme;
  /** Cover-video sound state. */
  muted?: boolean;
  onToggleMute?: () => void;
  /** Chrome close/share handlers (route owns them). */
  onClose?: () => void;
  onShare?: () => void;
  /** sold-out / closed / deadline pill, rendered above the body content. */
  stateBanner?: React.ReactNode | null;
  /**
   * META-ORCH-1174 Leg A — the SHARED normalized body data + brand contract,
   * built by the route via tripOfferingAdapter (one build, the SAME object the
   * route's useTripOfferingState read). Required in FOUNDATION mode.
   */
  offeringData?: TripOfferingData;
  offeringBrand?: TripOfferingBrand;
  /**
   * META-ORCH-1174 Leg A — the SHARED lifted buy-state (useTripOfferingState).
   * Required in FOUNDATION mode: the inline §10 box + the docked/desktop bars all
   * read it so they can never diverge. Built by the route.
   */
  offeringState?: TripOfferingState;
  /** The live pay-full/pay-over-time toggle value (route owns the useState). */
  paymentPlanChoice?: TripPaymentPlanChoice;
  onPaymentPlanChoiceChange?: (value: TripPaymentPlanChoice) => void;
  /**
   * META-ORCH-1174 Leg B3 — the per-package selection + per-package plan choice
   * (route owns the useState; the shared §10 box steppers write through these). The
   * box + the bars read the SAME selection via offeringState.
   */
  quantities?: Record<string, number>;
  onChangeQuantity?: (ticketTypeId: string, qty: number) => void;
  /** issue #3281 — the add-ons slot; omitted: the read-only list. */
  addOnsSlot?: OfferingAddOnsSlot | null;
  planChoiceByTier?: Record<string, TripPaymentPlanChoice>;
  onChangePlanChoice?: (ticketTypeId: string, value: TripPaymentPlanChoice) => void;
  /**
   * META-ORCH-1174 Leg A/B3 — the §10 reserve action (route push to checkout). The
   * `choice` is set when the split buttons fire; `lines` carries the selected
   * packages (DEC-B) when the box/bar fires the multi-select Reserve.
   */
  onReserve?: (choice?: TripPaymentPlanChoice, lines?: TripReserveLine[]) => void;
  /** Desktop sticky-panel Reserve control + reassurance (route-owned). */
  reserveControl?: React.ReactNode;
  /** Brand "View" tap → brand page (route-owned). */
  onViewBrand?: () => void;
  /** #3682 — route-owned Follow control and public aggregate. */
  presentedByFollow?: React.ReactNode;
  presentedByFollowerCount?: number | null;
  presentedByFollowerCountLoading?: boolean;
  /** Floating-bar clearance (phone). */
  contentBottomInset?: number;
  /** Native safe-area top inset for the chrome. */
  safeAreaTop?: number;
  /**
   * ORCH-1339 — passthrough of the pg_public_social_proof payload (route-
   * fetched) into the shared body's momentum unit. FOUNDATION mode only;
   * null/absent → no unit (wizard previews pass nothing — honest zero-state).
   */
  socialProof?: SocialProofSummary | null;
  /**
   * ORCH-1342 — passthrough of the "See who's going" tap into the shared
   * body's momentum cluster (mirrors the socialProof passthrough; FOUNDATION
   * mode only). The route wires it WEB-ONLY; absent ⇒ inert cluster
   * (DESIGN §1.5, no dead tap).
   */
  onSeeWhosGoing?: () => void;
  /**
   * ORCH-1138 device-rework #3 — the DOCKED Reserve CTA (TripReserveBar
   * variant="docked"), rendered as the LAST child of the PHONE body so it sits
   * flush beneath "Choose how you pay" (no black void). Route-owned (carries the
   * route's CTA state + onPress). Phone-only; desktop uses the sticky panel.
   */
  dockedReserve?: React.ReactNode;
  /**
   * ORCH-1138 device-rework #3 — scroll-awareness passthrough so the route can
   * hide its floating Reserve pill once the docked CTA scrolls in. Forwarded to
   * ParallaxCoverShell's phone/native Scroll.
   */
  onScroll?: ParallaxScrollHandler;
  onScrollViewLayout?: ParallaxLayoutHandler;
}

// ORCH-1016 — date range from the shared @mingla/offering-rendering helper so the
// consumer card/detail and this preview/public page format identically.

function formatPrice(tier: TripPricingTier | undefined): string {
  if (tier === undefined) return "Pricing TBD";
  if (tier.priceCents === 0) return "Free";
  try {
    const major = tier.priceCents / 100;
    return withCurrencyGlyph(
      new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: tier.currency || "USD",
      }).format(major),
      tier.currency,
    );
  } catch {
    return `${(tier.priceCents / 100).toFixed(2)} ${tier.currency}`;
  }
}

// META-ORCH-1174 Leg A — `deriveDuration` + `mediaToGalleryItems` + the itinerary
// collapse thresholds moved into the shared @mingla/offering-rendering package
// (tripOfferingAdapter / DayByDay). FOUNDATION mode no longer hand-rolls them.

export const TripPreview: React.FC<TripPreviewProps> = ({
  trip,
  brand,
  showCta = false,
  contentPadding = space[6],
  onReserveTap,
  testID,
  useDirectionCIdentity = false,
  palette,
  theme,
  muted = true,
  onToggleMute,
  onClose,
  onShare,
  stateBanner = null,
  offeringData,
  offeringBrand,
  offeringState,
  paymentPlanChoice = "full",
  onPaymentPlanChoiceChange,
  quantities,
  onChangeQuantity,
  addOnsSlot = publicAddOnsSlot,
  planChoiceByTier,
  onChangePlanChoice,
  onReserve,
  reserveControl,
  onViewBrand,
  presentedByFollow,
  presentedByFollowerCount,
  presentedByFollowerCountLoading = false,
  contentBottomInset = 0,
  safeAreaTop = 0,
  socialProof = null,
  onSeeWhosGoing,
  dockedReserve,
  onScroll,
  onScrollViewLayout,
}) => {
  // FOUNDATION mode requires palette + theme + chrome handlers + the shared state.
  if (
    palette !== undefined &&
    theme !== undefined &&
    onClose !== undefined &&
    onShare !== undefined &&
    onToggleMute !== undefined &&
    offeringData !== undefined &&
    offeringBrand !== undefined &&
    offeringState !== undefined &&
    onReserve !== undefined &&
    onPaymentPlanChoiceChange !== undefined
  ) {
    return (
      <FoundationTripPreview
        trip={trip}
        brand={brand}
        useDirectionCIdentity={useDirectionCIdentity}
        data={offeringData}
        offeringBrand={offeringBrand}
        palette={palette}
        theme={theme}
        muted={muted}
        onToggleMute={onToggleMute}
        onClose={onClose}
        onShare={onShare}
        stateBanner={stateBanner}
        offeringState={offeringState}
        paymentPlanChoice={paymentPlanChoice}
        onPaymentPlanChoiceChange={onPaymentPlanChoiceChange}
        quantities={quantities}
        onChangeQuantity={onChangeQuantity}
        addOnsSlot={addOnsSlot}
        planChoiceByTier={planChoiceByTier}
        onChangePlanChoice={onChangePlanChoice}
        onReserve={onReserve}
        reserveControl={reserveControl}
        onViewBrand={onViewBrand}
        presentedByFollow={presentedByFollow}
        presentedByFollowerCount={presentedByFollowerCount}
        presentedByFollowerCountLoading={presentedByFollowerCountLoading}
        contentBottomInset={contentBottomInset}
        safeAreaTop={safeAreaTop}
        socialProof={socialProof}
        onSeeWhosGoing={onSeeWhosGoing}
        dockedReserve={dockedReserve}
        onScroll={onScroll}
        onScrollViewLayout={onScrollViewLayout}
        testID={testID}
      />
    );
  }

  // ===================== LEGACY mode (wizard Step-5 preview) =====================
  return (
    <LegacyTripPreview
      trip={trip}
      brand={brand}
      showCta={showCta}
      contentPadding={contentPadding}
      onReserveTap={onReserveTap}
      testID={testID}
      theme={theme}
    />
  );
};

// =====================================================================
// FOUNDATION mode — Direction A immersive page (ORCH-1138)
// =====================================================================

const FoundationTripPreview: React.FC<{
  trip: Trip;
  brand: TripPreviewBrand;
  useDirectionCIdentity: boolean;
  data: TripOfferingData;
  offeringBrand: TripOfferingBrand;
  palette: ThemePalette;
  theme: ResolvedTheme;
  muted: boolean;
  onToggleMute: () => void;
  onClose: () => void;
  onShare: () => void;
  stateBanner: React.ReactNode | null;
  offeringState: TripOfferingState;
  paymentPlanChoice: TripPaymentPlanChoice;
  onPaymentPlanChoiceChange: (value: TripPaymentPlanChoice) => void;
  quantities?: Record<string, number>;
  onChangeQuantity?: (ticketTypeId: string, qty: number) => void;
  /** issue #3281 — the add-ons slot; omitted: the read-only list. */
  addOnsSlot?: OfferingAddOnsSlot | null;
  planChoiceByTier?: Record<string, TripPaymentPlanChoice>;
  onChangePlanChoice?: (ticketTypeId: string, value: TripPaymentPlanChoice) => void;
  onReserve: (choice?: TripPaymentPlanChoice, lines?: TripReserveLine[]) => void;
  reserveControl?: React.ReactNode;
  onViewBrand?: () => void;
  presentedByFollow?: React.ReactNode;
  presentedByFollowerCount?: number | null;
  presentedByFollowerCountLoading: boolean;
  contentBottomInset: number;
  safeAreaTop: number;
  /** ORCH-1339 — route-fetched social proof for the shared body's momentum unit. */
  socialProof?: SocialProofSummary | null;
  /** ORCH-1342 — web-only "See who's going" tap (absent ⇒ inert cluster). */
  onSeeWhosGoing?: () => void;
  dockedReserve?: React.ReactNode;
  onScroll?: ParallaxScrollHandler;
  onScrollViewLayout?: ParallaxLayoutHandler;
  testID?: string;
}> = ({
  trip,
  brand,
  useDirectionCIdentity,
  data,
  offeringBrand,
  palette,
  theme,
  muted,
  onToggleMute,
  onClose,
  onShare,
  stateBanner,
  offeringState,
  paymentPlanChoice,
  onPaymentPlanChoiceChange,
  quantities,
  onChangeQuantity,
  addOnsSlot = publicAddOnsSlot,
  planChoiceByTier,
  onChangePlanChoice,
  onReserve,
  reserveControl,
  onViewBrand,
  presentedByFollow,
  presentedByFollowerCount,
  presentedByFollowerCountLoading,
  contentBottomInset,
  safeAreaTop,
  socialProof = null,
  onSeeWhosGoing,
  dockedReserve,
  onScroll,
  onScrollViewLayout,
  testID,
}) => {
  const { isDesktop } = useResponsiveLayout();
  // issue #4921 — the full-screen photo viewer (null = closed).
  const [photoViewer, setPhotoViewer] = React.useState<PhotoViewerRequest | null>(null);
  const surface = offeringSurfaceStyles(palette);
  // ORCH-1138 Leg-1 (native-parity fix #2) — the BOLD (700-weight) loaded family.
  const boldFamily = boldFontFamily(theme);
  const boldFace = themeFontFace(boldFamily);

  const callbacks: TripOfferingCallbacks = { onViewBrand, onReserve };
  const duration = data.durationLabel;
  const destinationCityCountry = data.destinationCityCountry;

  const coverType =
    trip.coverMediaType === "video"
      ? "video"
      : trip.coverMediaType === "gif"
        ? "gif"
        : trip.coverMediaUrl !== null
          ? "image"
          : null;

  // ---- desktop sticky booking panel (brand chip + payment toggle + reserve) ----
  const brandChip = (
    <Pressable
      onPress={onViewBrand}
      accessibilityRole="button"
      accessibilityLabel={`View ${brand.name}`}
      style={[styles.brandRow, surface.card]}
    >
      <View style={styles.brandTile}>
        <EventCoverMedia
          mediaUrl={brand.coverMediaUrl ?? null}
          mediaType={brand.coverMediaType ?? null}
          hue={brand.coverHue ?? undefined}
          label=""
          radius={999}
          autoplay
          playbackActive
          muted
          loop
          height="100%"
          width="100%"
        />
      </View>
      <View style={styles.brandTextCol}>
        <Text style={[styles.brandKicker, surface.tertiaryText]}>Presented by</Text>
        <Text style={[styles.brandName, surface.primaryText, boldFace]}>
          {brand.name}
        </Text>
        <FollowerCountLine
          count={presentedByFollowerCount}
          loading={presentedByFollowerCountLoading}
          palette={palette}
          variant="presentedBy"
          testID="trip-preview-brand-follower-count"
        />
      </View>
      <Text style={[styles.brandCta, { color: palette.accent }]}>View</Text>
    </Pressable>
  );

  const stickyPanel = isDesktop ? (
    <View style={[styles.deskPanel, surface.cardStrong]}>
      <View style={[styles.deskAccent, accentFill(palette)]} />
      <View style={styles.deskInner}>
        {brandChip}
        {offeringState.projectedSchedule !== null ? (
          <View style={styles.deskPayWrap}>
            <TripOfferingPaymentChoice
              schedule={offeringState.projectedSchedule}
              currency={data.currency}
              depositPct={0}
              value={paymentPlanChoice}
              onChange={onPaymentPlanChoiceChange}
              palette={palette}
              fontFamily={boldFamily}
            />
          </View>
        ) : null}
        {reserveControl}
      </View>
    </View>
  ) : null;

  // issue #4420 — the cover identity: dates · length · departure eyebrow, the
  // title in the host font, and "Presented by <brand>".
  const coverIdentity = {
    eyebrow: [
      data.dateRangeLabel,
      duration,
      data.departureCityCountry !== null ? `From ${data.departureCityCountry}` : null,
    ],
    title: trip.title,
    presenter: brand.name.trim().length > 0 ? { name: brand.name, photo: null } : null,
  };

  // issue #4921 — the day photos follow the cover and the gallery in the hero row
  // (the one owner is offeringHeroSequence.ts), the same order as Explorer.
  const heroStopMedia = data.days.map((day, dayIndex) => ({
    stopIndex: dayIndex,
    order: day.ordinal,
    media: day.media,
  }));
  const handleDayImagePress = (dayIndex: number, imageIndex: number): void => {
    const day = data.days[dayIndex];
    if (day === undefined) return;
    const request = dayPhotoViewerRequest(day, imageIndex);
    if (request !== null) setPhotoViewer(request);
  };

  return (
    <>
    <ParallaxCoverShell
      // issue #4420 — the Seth-approved premium public-page frame.
      frame="premium"
      coverIdentity={coverIdentity}
      palette={palette}
      theme={theme}
      coverMediaUrl={trip.coverMediaUrl}
      coverMediaType={coverType}
      // issue #868 [cover-gallery] — ADDITIONAL image/GIF gallery items.
      galleryImages={trip.coverGallery}
      heroStopMedia={heroStopMedia}
      heroAccessibilitySubject={trip.title}
      coverMediaAlt={trip.coverMediaAlt}
      entranceAnimationKey={`trip:${trip.id}`}
      muted={muted}
      onToggleMute={onToggleMute}
      showMute={coverType === "video"}
      onClose={onClose}
      onShare={onShare}
      hideCloseOnWeb
      directionCIdentity={useDirectionCIdentity ? {
        title: trip.title,
        meta: [duration, destinationCityCountry].filter(Boolean).join(" · "),
      } : undefined}
      stateBanner={stateBanner}
      stickyPanel={stickyPanel}
      contentBottomInset={contentBottomInset}
      safeAreaTop={safeAreaTop}
      onScroll={onScroll}
      onScrollViewLayout={onScrollViewLayout}
      testID={testID}
    >
      <TripOfferingBody
        addOns={addOnsSlot}
        data={data}
        brand={offeringBrand}
        palette={palette}
        theme={theme}
        state={offeringState}
        callbacks={callbacks}
        presentedByFollow={presentedByFollow}
        presentedByFollowerCount={presentedByFollowerCount}
        presentedByFollowerCountLoading={presentedByFollowerCountLoading}
        variant={isDesktop ? "desktop" : "phone"}
        onDayImagePress={handleDayImagePress}
        paymentPlanChoice={paymentPlanChoice}
        onPaymentPlanChoiceChange={onPaymentPlanChoiceChange}
        quantities={quantities}
        onChangeQuantity={onChangeQuantity}
        planChoiceByTier={planChoiceByTier}
        onChangePlanChoice={onChangePlanChoice}
        dockedReserve={!isDesktop ? dockedReserve : undefined}
        identityOnCover
        // ORCH-1339 — cross-entity social proof (route-fetched, props-only).
        socialProof={socialProof}
        // ORCH-1342 — web-only "See who's going" → install gate (route-wired).
        onSeeWhosGoing={onSeeWhosGoing}
        testID="meta-orch-1174-trip-body"
      />
    </ParallaxCoverShell>
    <OfferingPhotoViewer request={photoViewer} onClose={() => setPhotoViewer(null)} />
    </>
  );
};

// =====================================================================
// LEGACY mode — the prior framed inline preview (wizard Step-5), unchanged.
// =====================================================================

const LegacyTripPreview: React.FC<{
  trip: Trip;
  brand: TripPreviewBrand;
  showCta: boolean;
  contentPadding: number;
  onReserveTap?: () => void;
  testID?: string;
  /**
   * #1022 — the RESOLVED theme (brand + offering override). OPTIONAL and
   * additive: absent ⇒ the byte-stable prior render with the fixed platform
   * accent. Present ⇒ the accent-bearing elements repaint, so the wizard's
   * review step shows the theme the Theme row above it claims.
   *
   * NOTE this does NOT flip the mode: the FOUNDATION fork requires `palette`
   * AND the chrome handlers, so passing `theme` alone stays LEGACY.
   */
  theme?: ResolvedTheme;
}> = ({ trip, brand, showCta, contentPadding, onReserveTap, testID, theme }) => {
  // #1022 A/F-12 (Trip leg) — the themed accent, or the platform default when
  // no theme is supplied (every pre-existing caller).
  const legacyAccent =
    theme !== undefined ? createThemePalette(theme).accent : color.accent;
  const includedItems = trip.inclusions.filter((i) => i.kind === "included");
  const excludedItems = trip.inclusions.filter((i) => i.kind === "excluded");
  // Issue #3801 — every package the host authored, in authored order. This
  // layout used to read `pricingTiers[0]` and so showed one package of three.
  const tiers = trip.pricingTiers;
  // ORCH-1138 [trip-page-redesign] — same "City, Country" standardization on the
  // wizard Step-5 review meta-rows (same data, same "addresses too long"
  // complaint). This LEGACY layout is a vertical icon meta-row list (NOT the
  // side-by-side same-line block), so only Fix-1 (shorten) applies here.
  const legacyDeparture = normalizeCityCountry(
    trip.businessTrip.departureLocationText,
  );
  const legacyDestination = normalizeCityCountry(
    trip.businessTrip.destinationLocationText,
  );
  // ORCH-1119 — one-playing guard for per-day gallery videos.
  const [activeVideoKey, setActiveVideoKey] = React.useState<string | null>(
    null,
  );

  // ORCH-1299 — narrow the wide `coverMediaType: string | null` to the media
  // component's union (mirrors FoundationTripPreview) so a VIDEO cover renders.
  const coverType =
    trip.coverMediaType === "video"
      ? "video"
      : trip.coverMediaType === "gif"
        ? "gif"
        : trip.coverMediaUrl !== null
          ? "image"
          : null;

  return (
    <View style={styles.legacyHost} testID={testID}>
      {/* ORCH-1299 — the trip cover on this review/checkout preview was a raw
          Image, so a VIDEO cover (Bunny …/play_{720,1080}p.mp4) rendered empty. Render
          it through the shared, media-aware EventCoverMedia (image / gif / video
          / empty hue fallback), matching the legacyCover box (full-width, 220,
          square). Calm still poster — no autoplay in a checkout summary. */}
      <EventCoverMedia
        mediaUrl={trip.coverMediaUrl}
        mediaType={coverType}
        label={`Cover for ${trip.title}`}
        radius={0}
        height={220}
        width="100%"
        muted
        autoplay={false}
        playbackActive={false}
        showAudioControl={false}
      />

      <View style={[styles.legacyBody, { padding: contentPadding }]}>
        <Text style={styles.legacyTitle}>{trip.title}</Text>
        <Text style={styles.legacyBrandByline}>by {brand.name}</Text>

        <View style={styles.legacyMetaRow}>
          <Icon name="calendar" size={16} color={legacyAccent} />
          <Text style={styles.legacyMetaText}>
            {formatTripDateRange(
              trip.businessTrip.startAt,
              trip.businessTrip.endAt,
            )}
          </Text>
        </View>
        {legacyDeparture !== null ? (
          <View style={styles.legacyMetaRow}>
            <Icon name="send" size={16} color={legacyAccent} />
            <Text style={styles.legacyMetaText} numberOfLines={1}>
              Leaving from {legacyDeparture}
            </Text>
          </View>
        ) : null}
        {legacyDestination !== null ? (
          <View style={styles.legacyMetaRow}>
            <Icon name="location" size={16} color={legacyAccent} />
            <Text style={styles.legacyMetaText} numberOfLines={1}>
              {legacyDestination}
            </Text>
          </View>
        ) : null}
        {trip.businessTrip.capacity !== null ? (
          <View style={styles.legacyMetaRow}>
            <Icon name="users" size={16} color={legacyAccent} />
            <Text style={styles.legacyMetaText}>
              {trip.businessTrip.capacity} traveler
              {trip.businessTrip.capacity === 1 ? "" : "s"} max
            </Text>
          </View>
        ) : null}

        {trip.description !== null && trip.description.trim().length > 0 ? (
          <View style={styles.legacyDescriptionWrap}>
            <CollapsibleDescription
              text={trip.description}
              testID="trip-preview-description"
            />
          </View>
        ) : null}

        {trip.days.length > 0 ? (
          <View style={styles.legacySection}>
            <Text style={styles.legacySectionLabel}>Day by day</Text>
            <View style={styles.legacyDaysList}>
              {trip.days.map((day: TripDay) => {
                const firstVideoIndex = day.media.findIndex(
                  (m) => m.type === "video",
                );
                const defaultKey =
                  firstVideoIndex >= 0 ? `${day.id}-${firstVideoIndex}` : null;
                return (
                  <View key={day.id} style={styles.legacyDayCard}>
                    <Text style={[styles.legacyDayOrdinal, { color: legacyAccent }]}>
                      DAY {day.ordinal}
                    </Text>
                    <Text style={styles.legacyDayTitle}>{day.title}</Text>
                    {day.narrative !== null &&
                    day.narrative.trim().length > 0 ? (
                      <Text style={styles.legacyDayNarrative}>
                        {day.narrative}
                      </Text>
                    ) : null}
                    {day.media.length > 0 ? (
                      <ScrollView
                        horizontal
                        showsHorizontalScrollIndicator={false}
                        contentContainerStyle={styles.legacyDayMediaRow}
                        accessibilityLabel={`Day ${day.ordinal} media gallery`}
                      >
                        {day.media.map((m, mi) => {
                          const key = `${day.id}-${mi}`;
                          const isActive =
                            activeVideoKey === null
                              ? key === defaultKey
                              : activeVideoKey === key;
                          return m.type === "video" ? (
                            <Pressable
                              key={key}
                              onPress={() =>
                                setActiveVideoKey((cur) =>
                                  cur === key ? null : key,
                                )
                              }
                              accessibilityRole="imagebutton"
                              accessibilityLabel={`Day ${day.ordinal} media ${mi + 1}, video`}
                              style={styles.legacyDayMediaTile}
                            >
                              <EventCoverMedia
                                mediaUrl={m.url}
                                mediaType="video"
                                autoplay
                                playbackActive={isActive}
                                muted
                                loop
                                radius={12}
                                height="100%"
                                width="100%"
                              />
                              {!isActive ? (
                                <View
                                  style={styles.legacyDayMediaPlayBadge}
                                  pointerEvents="none"
                                >
                                  <Icon name="play" size={12} color={color.text1} />
                                </View>
                              ) : null}
                            </Pressable>
                          ) : (
                            <OfferingRoutedImage
                              key={key}
                              source={{ uri: m.url }}
                              style={styles.legacyDayMediaTile}
                              resizeMode="cover"
                              accessibilityRole="image"
                              accessibilityLabel={`Day ${day.ordinal} media ${mi + 1}, image`}
                            />
                          );
                        })}
                      </ScrollView>
                    ) : null}
                  </View>
                );
              })}
            </View>
          </View>
        ) : null}

        {includedItems.length > 0 || excludedItems.length > 0 ? (
          <View style={styles.legacySection}>
            {includedItems.length > 0 ? (
              <>
                <Text style={styles.legacySectionLabel}>
                  What&rsquo;s included
                </Text>
                <View style={styles.legacyItemsList}>
                  {includedItems.map((i: TripInclusion) => (
                    <View key={i.id} style={styles.legacyItemRow}>
                      <Icon name="check" size={14} color={legacyAccent} />
                      <Text style={styles.legacyItemText}>{i.item}</Text>
                    </View>
                  ))}
                </View>
              </>
            ) : null}
            {excludedItems.length > 0 ? (
              <>
                <Text
                  style={[styles.legacySectionLabel, styles.legacyExcludedLabel]}
                >
                  What&rsquo;s NOT included
                </Text>
                <View style={styles.legacyItemsList}>
                  {excludedItems.map((i: TripInclusion) => (
                    <View key={i.id} style={styles.legacyItemRow}>
                      <Icon
                        name="close"
                        size={14}
                        color={color.text3}
                      />
                      <Text style={styles.legacyItemText}>{i.item}</Text>
                    </View>
                  ))}
                </View>
              </>
            ) : null}
          </View>
        ) : null}

        {tiers.length > 0 ? (
          <View style={styles.legacyPricingCard}>
            <View style={styles.legacyPricingList} testID="trip-preview-packages">
              {tiers.map((tier) => (
                <View
                  key={tier.id}
                  style={styles.legacyPricingRow}
                  testID={`trip-preview-package-${tier.ticketTypeId}`}
                >
                  <Text style={styles.legacyPricingTierName}>{tier.tierName}</Text>
                  <Text style={styles.legacyPricingPrice}>{formatPrice(tier)}</Text>
                </View>
              ))}
            </View>
            {showCta && onReserveTap !== undefined ? (
              <Pressable
                onPress={onReserveTap}
                accessibilityRole="button"
                accessibilityLabel={`Reserve your spot on ${trip.title}`}
                style={[styles.legacyReserveCta, { backgroundColor: legacyAccent }]}
                testID="trip-preview-reserve-cta"
              >
                <Text style={styles.legacyReserveCtaText}>Reserve my spot</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  // ---- foundation: lead/title/eyebrow ----
  leadBlock: {
    marginBottom: 4,
  },
  eyebrowLead: {
    fontSize: 11,
    fontWeight: "900",
    letterSpacing: 1.6,
    textTransform: "uppercase",
    marginBottom: 8,
  },
  title: {
    fontSize: 32,
    lineHeight: 35,
    fontWeight: "900",
    letterSpacing: -0.5,
  },
  // ---- meta chips ----
  metaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 16,
  },
  metaChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  metaChipText: {
    fontSize: 13,
    fontWeight: "600",
  },
  // ---- brand chip ----
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginTop: 18,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  brandTile: {
    width: 42,
    height: 42,
    borderRadius: 999,
    // ORCH-1138 FIX-3 — clip the media-aware EventCoverMedia (image/gif/video) to
    // the circular avatar (Android opaque-clip per ANDROID_GLASS_USES_OPAQUE_FALLBACK).
    overflow: "hidden",
    backgroundColor: color.canvas,
  },
  brandTextCol: {
    flexShrink: 1,
  },
  brandKicker: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1.2,
    textTransform: "uppercase",
  },
  brandName: {
    fontSize: 15,
    fontWeight: "800",
    marginTop: 1,
  },
  brandCta: {
    marginLeft: "auto",
    fontSize: 12,
    fontWeight: "800",
  },
  // ---- section / titles ----
  section: {
    marginTop: 24,
  },
  secTitle: {
    fontSize: 20,
    fontWeight: "900",
    letterSpacing: -0.3,
    marginBottom: 12,
  },
  // ---- route ----
  route: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 16,
    padding: 14,
    marginTop: 14,
  },
  routeLeg: {
    flex: 1,
    minWidth: 0,
  },
  routeLabel: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  routePlace: {
    fontSize: 14,
    fontWeight: "700",
    marginTop: 2,
  },
  routeArrow: {
    fontSize: 18,
  },
  // ---- about ----
  aboutWrap: {
    marginTop: 0,
  },
  // ---- itinerary ----
  itin: {
    position: "relative",
    paddingLeft: 30,
    marginTop: 4,
  },
  itinSpine: {
    position: "absolute",
    left: 9,
    top: 6,
    bottom: 6,
    width: 2,
  },
  day: {
    position: "relative",
    paddingBottom: 18,
  },
  dayDot: {
    position: "absolute",
    left: -30,
    top: 2,
    width: 20,
    height: 20,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  dayDotText: {
    fontSize: 10,
    fontWeight: "900",
  },
  dayCard: {
    borderRadius: 14,
    padding: 14,
  },
  dayHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  dayOrd: {
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  dayDate: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  dayTitle: {
    fontSize: 15,
    fontWeight: "800",
    marginTop: 4,
  },
  dayNarr: {
    fontSize: 13,
    lineHeight: 20,
    marginTop: 6,
  },
  showAllRow: {
    paddingVertical: 8,
  },
  showAllText: {
    fontSize: 14,
    fontWeight: "800",
  },
  // ---- map ----
  mapBlock: {
    height: 180,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginTop: 12,
    overflow: "hidden",
  },
  // static map image fills the card as a background; the accent pin + caption
  // pill overlay it (mockup `.map img` — width/height 100%, object-fit cover).
  mapImage: {
    ...StyleSheet.absoluteFillObject,
    opacity: 0.9,
  },
  mapCapPill: {
    position: "absolute",
    left: 12,
    bottom: 12,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  mapCap: {
    fontSize: 12,
    fontWeight: "700",
  },
  // ---- strips + refund ladder (mockup `.strip` / `.refund-ladder`) ----
  strip: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginTop: 14,
  },
  stripText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  refundLadder: {
    marginTop: 8,
  },
  rlRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
    paddingVertical: 7,
  },
  rlLabel: {
    flexShrink: 1,
    fontSize: 13,
  },
  rlPct: {
    fontSize: 13,
    fontWeight: "800",
  },
  // ---- desktop sticky panel ----
  deskPanel: {
    borderRadius: 22,
    overflow: "hidden",
  },
  deskAccent: {
    height: 4,
  },
  deskInner: {
    padding: 20,
  },
  deskPayWrap: {
    marginTop: 18,
  },
  // ===================== LEGACY styles (unchanged from pre-1138) =====================
  legacyHost: {
    backgroundColor: "transparent",
  },
  legacyBody: {
    padding: space[6],
    gap: space[2],
  },
  legacyTitle: {
    fontSize: type.title.fontSize,
    lineHeight: type.title.lineHeight,
    fontWeight: type.title.fontWeight,
    color: color.text1,
  },
  legacyBrandByline: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text2,
  },
  legacyMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    marginTop: space[1],
  },
  legacyMetaText: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    color: color.text1,
    flex: 1,
  },
  legacyDescriptionWrap: {
    marginTop: space[4],
  },
  legacySection: {
    marginTop: space[6],
    gap: space[2],
  },
  legacySectionLabel: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    fontWeight: "700",
    letterSpacing: 0.6,
    color: color.text2,
    textTransform: "uppercase",
  },
  legacyExcludedLabel: {
    marginTop: space[4],
  },
  legacyDaysList: {
    gap: space[2],
  },
  legacyDayCard: {
    padding: space[4],
    borderRadius: radiusTokens.md,
    backgroundColor: color.fill.tableHead,
    borderWidth: 1,
    borderColor: color.line,
    gap: space[1],
  },
  legacyDayOrdinal: {
    fontSize: type.caption.fontSize,
    fontWeight: "700",
    letterSpacing: 0.6,
    color: color.accent,
  },
  legacyDayTitle: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    fontWeight: "600",
    color: color.text1,
  },
  legacyDayNarrative: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text2,
  },
  legacyDayMediaRow: {
    flexDirection: "row",
    gap: space[2],
    marginTop: space[2],
    paddingVertical: 2,
  },
  legacyDayMediaTile: {
    width: 96,
    height: 96,
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    backgroundColor: Platform.select({
      android: color.canvas,
      default: color.fill.tile,
    }),
  },
  legacyDayMediaPlayBadge: {
    position: "absolute",
    left: 6,
    bottom: 6,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: scrim.modal,
  },
  legacyItemsList: {
    gap: space[1],
  },
  legacyItemRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
  },
  legacyItemText: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    color: color.text1,
    flex: 1,
  },
  legacyPricingCard: {
    marginTop: space[6],
    padding: space[6],
    borderRadius: radiusTokens.lg,
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.lineStrong,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[4],
  },
  legacyPricingList: {
    flex: 1,
    gap: space[4],
  },
  legacyPricingRow: {
    minWidth: 0,
  },
  legacyPricingTierName: {
    fontSize: type.small.fontSize,
    color: color.text2,
  },
  legacyPricingPrice: {
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: "700",
    color: color.text1,
    marginTop: 2,
  },
  legacyReserveCta: {
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    borderRadius: radiusTokens.md,
    backgroundColor: color.accent,
  },
  legacyReserveCtaText: {
    fontSize: type.body.fontSize,
    fontWeight: "700",
    color: color.text1,
  },
});

export default TripPreview;
