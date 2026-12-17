/**
 * ExperiencePreview — buyer-eye preview of a published experience. Used in:
 *   - Public buyer-anon route /exp/{brandSlug}/{experienceSlug} (FOUNDATION mode —
 *     immersive parallax cover + body-level fixed chrome + brand-themed palette +
 *     responsive desktop two-column sticky panel). ORCH-1183 [experience-standardize]
 *     rebuilds FOUNDATION mode onto the ONE shared @mingla/offering-rendering
 *     `ExperienceOfferingBody` (mirrors TripPreview's TripOfferingBody) — the
 *     hand-mirrored body sections (meta chips, vibe chips, brand chip, about,
 *     itinerary spine, map, price card) are RETIRED here in favor of the shared
 *     component, so web/business + consumer render byte-identically.
 *   - Wizard Step 5 review-before-publish (LEGACY mode — the framed inline
 *     preview; no shell, no chrome, no palette; byte-stable for the wizard caller).
 *
 * The mode is chosen by whether `palette` is provided:
 *   palette PRESENT → FOUNDATION mode (ParallaxCoverShell-composed full page).
 *   palette ABSENT  → LEGACY mode (the prior inline framed render, unchanged).
 *
 * Anon-tolerant: this component does NOT call useAuth. The public route passes the
 * resolved payload + palette/theme + chrome handlers; the wizard caller passes the
 * draft experience + currentBrand with NO palette.
 *
 * Constitution rule 9 — renders ONLY real wizard-authored fields. NO inclusions, NO
 * refund ladder, NO per-stop price, NO placeholder map.
 */

import React from "react";
import {
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";

// ORCH-1138 — scroll/layout handler aliases for the float→dock Reserve CTA,
// forwarded to ParallaxCoverShell (mirror TripPreview).
type ParallaxScrollHandler = (
  event: NativeSyntheticEvent<NativeScrollEvent>,
) => void;
type ParallaxLayoutHandler = (event: LayoutChangeEvent) => void;

import {
  radius as radiusTokens,
  color,
  space,
  type,
} from "../../constants/designSystem";
import {
  boldFontFamily,
  offeringSurfaceStyles,
  type ResolvedTheme,
  type ThemePalette,
} from "@mingla/offering-rendering";
import {
  ParallaxCoverShell,
  ExperienceOfferingBody,
  experiencePriceLabel,
  stopPhotoViewerRequest,
  type PhotoViewerRequest,
  useResponsiveLayout,
  type SocialProofSummary,
} from "@mingla/offering-rendering";
// issue #3281 S2 — each ticket/package/option's add-ons (EXPO_PUBLIC_FF_EXTRAS_ENABLED; off = no slot).
import { publicAddOnsSlot } from "../addOns/publicAddOnsSlot";
import type { OfferingAddOnsSlot } from "@mingla/offering-rendering/OfferingAddOnsBlock";
import { EventCoverMedia } from "../ui/EventCoverMedia";
// issue #4921 (delta 2): a stop photo opens full screen (Host preview + buyer web).
import { OfferingPhotoViewer } from "../media/LazyOfferingPhotoViewer";
import { Icon } from "../ui/Icon";
import { CollapsibleDescription } from "../offering/CollapsibleDescription";
import { formatExperienceDateSubline } from "../../utils/experienceDateSubline";
import {
  buildExperienceOfferingBrand,
  buildExperienceOfferingData,
} from "./experienceOfferingAdapter";
import { experienceStopGuestLines } from "@mingla/offering-rendering/experienceStopAddress";
import type {
  PublicExperience,
  PublicExperienceBrand,
} from "../../services/publicExperienceService";
// #3372 — naira shows "₦", not "NGN", in the experience preview (#3341 rule).
import { withCurrencyGlyph } from "@mingla/offering-rendering/currencyGlyph";
import { accentFill, themeFontFace } from "@mingla/offering-rendering/themeAccentStyle";

export interface ExperiencePreviewProps {
  experience: PublicExperience;
  brand: PublicExperienceBrand;
  /** Body padding override for framed parents (e.g. wizard). */
  contentPadding?: number;
  testID?: string;

  // ===================== ORCH-1138 FOUNDATION mode (all OPTIONAL) =====================
  /**
   * The resolved brand palette (createThemePalette). PRESENT ⇒ FOUNDATION mode:
   * ExperiencePreview composes the immersive ParallaxCoverShell. ABSENT ⇒ LEGACY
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
  /** sold-out / ended / unavailable pill, rendered above the body content. */
  stateBanner?: React.ReactNode | null;
  /** Desktop sticky-panel Reserve control + reassurance (route-owned). */
  reserveControl?: React.ReactNode;
  /** The "Open daily (hours)" availability strip (route-owned; null when N/A). */
  availabilityBlock?: React.ReactNode | null;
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
  /** The DOCKED Reserve CTA — LAST child of the PHONE body (route-owned). */
  dockedReserve?: React.ReactNode;
  /** issue #4420 — the inline "Book a time" picker (route-owned state). */
  reservePicker?: React.ReactNode;
  /** issue #3281 — the add-ons slot; omitted: the read-only list. */
  addOnsSlot?: OfferingAddOnsSlot | null;
  /** issue #3281 — the slot draws counts per option (no time picker). */
  addOnsPickOnPage?: boolean;
  /** Scroll-awareness passthrough so the route hides its floating pill. */
  onScroll?: ParallaxScrollHandler;
  onScrollViewLayout?: ParallaxLayoutHandler;
}

function hueFromId(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i += 1) {
    h = (h * 31 + id.charCodeAt(i)) | 0;
  }
  return Math.abs(h) % 360;
}

function formatFromPrice(experience: PublicExperience): string {
  const t = experience.ticket;
  if (t === null) return "Pricing TBD";
  if (t.isFree || t.priceCents === 0) return "Free";
  try {
    return withCurrencyGlyph(
      new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: t.currency || "USD",
      }).format(t.priceCents / 100),
      t.currency,
    );
  } catch {
    return `${(t.priceCents / 100).toFixed(2)} ${t.currency}`;
  }
}

// ORCH-1157 Round-8 [cross-type time audit] — device-locale-aware per-stop time.
// Device on 12h → "7:00 PM", device on 24h → "19:00", always carrying minutes.
// `locale` exists ONLY so tests can pin a clock (undefined → device/OS locale).
// Real-data-only: malformed → null. The surface owns this (the pure package stays
// locale-free); passed to the shared StopSpine via formatStopTime.
function formatStopTime(iso: string | null, locale?: string): string | null {
  if (iso === null) return null;
  const is24h =
    new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions()
      .hour12 === false;
  if (/^\d{2}:\d{2}/.test(iso)) {
    const [hh, mm] = iso.split(":");
    const h = Number(hh);
    const m = Number(mm);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    if (h < 0 || h > 23 || m < 0 || m > 59) return null;
    const d = new Date(2000, 0, 1, h, m, 0);
    return new Intl.DateTimeFormat(locale, {
      hour: is24h ? "2-digit" : "numeric",
      minute: "2-digit",
    })
      .format(d)
      .replace(/\bam\b/i, "AM")
      .replace(/\bpm\b/i, "PM");
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat(locale, {
    hour: is24h ? "2-digit" : "numeric",
    minute: "2-digit",
  })
    .format(d)
    .replace(/\bam\b/i, "AM")
    .replace(/\bpm\b/i, "PM");
}

export const ExperiencePreview: React.FC<ExperiencePreviewProps> = ({
  experience,
  brand,
  contentPadding = space[6],
  testID,
  palette,
  theme,
  muted = true,
  onToggleMute,
  onClose,
  onShare,
  stateBanner = null,
  reserveControl,
  availabilityBlock = null,
  onViewBrand,
  presentedByFollow,
  presentedByFollowerCount,
  presentedByFollowerCountLoading = false,
  contentBottomInset = 0,
  safeAreaTop = 0,
  socialProof = null,
  onSeeWhosGoing,
  dockedReserve,
  reservePicker,
  addOnsSlot = publicAddOnsSlot,
  addOnsPickOnPage = false,
  onScroll,
  onScrollViewLayout,
}) => {
  // FOUNDATION mode requires palette + theme + the chrome handlers.
  if (
    palette !== undefined &&
    theme !== undefined &&
    onClose !== undefined &&
    onShare !== undefined &&
    onToggleMute !== undefined
  ) {
    return (
      <FoundationExperiencePreview
        experience={experience}
        brand={brand}
        palette={palette}
        theme={theme}
        muted={muted}
        onToggleMute={onToggleMute}
        onClose={onClose}
        onShare={onShare}
        stateBanner={stateBanner}
        reserveControl={reserveControl}
        availabilityBlock={availabilityBlock}
        onViewBrand={onViewBrand}
        presentedByFollow={presentedByFollow}
        presentedByFollowerCount={presentedByFollowerCount}
        presentedByFollowerCountLoading={presentedByFollowerCountLoading}
        contentBottomInset={contentBottomInset}
        safeAreaTop={safeAreaTop}
        socialProof={socialProof}
        onSeeWhosGoing={onSeeWhosGoing}
        dockedReserve={dockedReserve}
        reservePicker={reservePicker}
        addOnsSlot={addOnsSlot}
        addOnsPickOnPage={addOnsPickOnPage}
        onScroll={onScroll}
        onScrollViewLayout={onScrollViewLayout}
        testID={testID}
      />
    );
  }

  // ===================== LEGACY mode (wizard Step-5 preview) =====================
  return (
    <LegacyExperiencePreview
      experience={experience}
      brand={brand}
      contentPadding={contentPadding}
      testID={testID}
    />
  );
};

// =====================================================================
// FOUNDATION mode — Direction A immersive page, now on the SHARED body.
// =====================================================================

const FoundationExperiencePreview: React.FC<{
  experience: PublicExperience;
  brand: PublicExperienceBrand;
  palette: ThemePalette;
  theme: ResolvedTheme;
  muted: boolean;
  onToggleMute: () => void;
  onClose: () => void;
  onShare: () => void;
  stateBanner: React.ReactNode | null;
  reserveControl?: React.ReactNode;
  availabilityBlock?: React.ReactNode | null;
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
  /** issue #4420 — the inline "Book a time" picker (route-owned state). */
  reservePicker?: React.ReactNode;
  /** issue #3281 — the add-ons slot; omitted: the read-only list. */
  addOnsSlot?: OfferingAddOnsSlot | null;
  /** issue #3281 — the slot draws counts per option (no time picker). */
  addOnsPickOnPage?: boolean;
  onScroll?: ParallaxScrollHandler;
  onScrollViewLayout?: ParallaxLayoutHandler;
  testID?: string;
}> = ({
  experience,
  brand,
  palette,
  theme,
  muted,
  onToggleMute,
  onClose,
  onShare,
  stateBanner,
  reserveControl,
  availabilityBlock = null,
  onViewBrand,
  presentedByFollow,
  presentedByFollowerCount,
  presentedByFollowerCountLoading,
  contentBottomInset,
  safeAreaTop,
  socialProof = null,
  onSeeWhosGoing,
  dockedReserve,
  reservePicker,
  addOnsSlot = publicAddOnsSlot,
  addOnsPickOnPage = false,
  onScroll,
  onScrollViewLayout,
  testID,
}) => {
  const { isDesktop } = useResponsiveLayout();
  // issue #4921 — the full-screen photo viewer (null = closed).
  const [photoViewer, setPhotoViewer] = React.useState<PhotoViewerRequest | null>(null);
  const surface = offeringSurfaceStyles(palette);
  const boldFamily = boldFontFamily(theme);
  const boldFace = themeFontFace(boldFamily);

  const data = buildExperienceOfferingData(experience);
  const offeringBrand = buildExperienceOfferingBrand(brand);
  const { label: priceLabel, isFree } = experiencePriceLabel(data);

  const coverType =
    experience.coverMediaType === "video"
      ? "video"
      : experience.coverMediaType === "gif"
        ? "gif"
        : experience.coverMediaUrl !== null
          ? "image"
          : null;

  // ---- brand chip (desktop sticky panel) ----
  const brandChip = (
    <View style={[styles.brandRow, surface.card]}>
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
      </View>
    </View>
  );

  // ---- desktop sticky booking panel ----
  const stickyPanel = isDesktop ? (
    <View style={[styles.deskPanel, surface.cardStrong]}>
      <View style={[styles.deskAccent, accentFill(palette)]} />
      <View style={styles.deskInner}>
        {brandChip}
        <View style={styles.deskPriceRow}>
          <Text style={[styles.pricingLabel, surface.secondaryText]}>
            {isFree ? "Price" : "From"}
          </Text>
          <Text style={[styles.pricingPrice, surface.primaryText, boldFace]}>
            {priceLabel}
          </Text>
        </View>
        {reserveControl}
      </View>
    </View>
  ) : null;

  // issue #4420 — the cover identity: stops · city eyebrow, the title in the
  // host font, and "Presented by <brand>".
  const coverIdentity = {
    eyebrow: [
      data.stops.length > 1 ? `${data.stops.length} stops` : "Experience",
      data.cityCountry,
    ],
    title: experience.title,
    presenter: brand.name.trim().length > 0 ? { name: brand.name, photo: null } : null,
  };

  // issue #4921 — the stop photos follow the cover and the gallery in the hero row
  // (the one owner is offeringHeroSequence.ts), the same order as Explorer.
  const heroStopMedia = data.stops.map((stop, stopIndex) => ({
    stopIndex,
    order: stop.stopOrder,
    media: stop.media,
  }));
  const handleStopImagePress = (stopIndex: number, imageIndex: number): void => {
    const stop = data.stops[stopIndex];
    if (stop === undefined) return;
    const request = stopPhotoViewerRequest(stop, stopIndex, imageIndex);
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
      coverMediaUrl={experience.coverMediaUrl}
      coverMediaType={coverType}
      // issue #868 [cover-gallery] — ADDITIONAL image/GIF gallery items.
      galleryImages={experience.coverGallery}
      heroStopMedia={heroStopMedia}
      heroAccessibilitySubject={experience.title}
      coverMediaAlt={experience.coverMediaAlt}
      entranceAnimationKey={`experience:${experience.id}`}
      muted={muted}
      onToggleMute={onToggleMute}
      showMute={coverType === "video"}
      onClose={onClose}
      onShare={onShare}
      // ORCH-1159 — hide the floating X on web (public experience page). Native keeps it.
      hideCloseOnWeb
      stickyPanel={stickyPanel}
      contentBottomInset={contentBottomInset}
      safeAreaTop={safeAreaTop}
      onScroll={onScroll}
      onScrollViewLayout={onScrollViewLayout}
      // ORCH-1153 BUG-2 — square (1/1) cover frees ~25% more viewport for the shorter
      // experience body. Trip/event/RSVP keep the 4/5 default.
      coverAspectRatio={1}
      testID={testID}
    >
      <ExperienceOfferingBody
        addOns={addOnsSlot}
        pickOnPage={addOnsPickOnPage}
        data={data}
        brand={offeringBrand}
        palette={palette}
        theme={theme}
        callbacks={{ onReserve: () => {}, onViewBrand }}
        presentedByFollow={presentedByFollow}
        presentedByFollowerCount={presentedByFollowerCount}
        presentedByFollowerCountLoading={presentedByFollowerCountLoading}
        variant={isDesktop ? "desktop" : "phone"}
        formatStopTime={(iso: string | null) => formatStopTime(iso)}
        onStopImagePress={handleStopImagePress}
        availabilityBlock={availabilityBlock}
        stateBanner={stateBanner}
        dockedReserve={!isDesktop ? dockedReserve : undefined}
        reservePicker={reservePicker}
        identityOnCover
        // ORCH-1339 — cross-entity social proof (route-fetched, props-only).
        socialProof={socialProof}
        // ORCH-1342 — web-only "See who's going" → install gate (route-wired).
        onSeeWhosGoing={onSeeWhosGoing}
        testID="orch-1183-experience-body"
      />
    </ParallaxCoverShell>
    <OfferingPhotoViewer request={photoViewer} onClose={() => setPhotoViewer(null)} />
    </>
  );
};

// =====================================================================
// LEGACY mode — the prior framed inline preview (wizard Step-5), unchanged.
// =====================================================================

const LegacyExperiencePreview: React.FC<{
  experience: PublicExperience;
  brand: PublicExperienceBrand;
  contentPadding: number;
  testID?: string;
}> = ({ experience, brand, contentPadding, testID }) => {
  const dateSubline = formatExperienceDateSubline({
    venueText: experience.venueText,
    dateStartIsos: experience.dates.map((d) => d.startAt),
    whenMode: experience.whenMode,
    recurrenceRule: experience.recurrenceRule,
    // issue #3281 — the experience's own clock, named, never the viewer's.
    timezone: experience.timezone,
  });

  const fromLabel = formatFromPrice(experience);
  const isFree =
    experience.ticket?.isFree === true ||
    (experience.ticket?.priceCents ?? 1) === 0;

  return (
    <View style={styles.host} testID={testID}>
      {/* Full-bleed cover hero (image / GIF / video via the shared media). */}
      <EventCoverMedia
        hue={hueFromId(experience.id)}
        mediaUrl={experience.coverMediaUrl}
        mediaType={experience.coverMediaType}
        radius={0}
        label=""
        height={240}
      />

      <View style={[styles.body, { padding: contentPadding }]}>
        <Text style={styles.legacyTitle}>{experience.title}</Text>
        <Text style={styles.brandByline}>by {brand.name}</Text>

        {/* Date-model block — one-time / recurring / multi-date. */}
        <View style={styles.whenCard}>
          <Icon name="calendar" size={16} color={color.accent} />
          <Text style={styles.whenText} numberOfLines={2}>
            {dateSubline}
          </Text>
        </View>

        {/* Description / narrative — ORCH-1117 collapsible (collapsed default). */}
        {experience.description !== null &&
        experience.description.trim().length > 0 ? (
          <View style={styles.descriptionWrap}>
            <CollapsibleDescription
              text={experience.description}
              testID="experience-preview-description"
            />
          </View>
        ) : null}

        {/* STOPS itinerary. */}
        {experience.stops.length > 0 ? (
          <View style={styles.legacySection}>
            <Text style={styles.sectionLabel}>
              {(experience.stops?.length ?? 0) === 1
                ? "What you'll do"
                : "The itinerary"}
            </Text>
            <View style={styles.stopsList}>
              {experience.stops.map((stop) => {
                const t = formatStopTime(stop.startTime);
                // issue #3281 3d — exactly the guest's pre-booking lines for
                // the stop's own setting (one owner: experienceStopGuestLines).
                const guest = experienceStopGuestLines(stop);
                return (
                  <View key={stop.id} style={styles.legacyStopCard}>
                    <Text style={styles.legacyStopOrder}>
                      STOP {stop.stopOrder + 1}
                    </Text>
                    <Text style={styles.legacyStopName}>{stop.placeName}</Text>
                    {guest.street !== null ? (
                      <Text style={styles.legacyStopAddress} numberOfLines={2}>
                        {guest.street}
                      </Text>
                    ) : null}
                    {guest.area !== null ? (
                      <Text style={styles.legacyStopAddress} numberOfLines={1}>
                        {guest.area}
                      </Text>
                    ) : null}
                    {guest.notice !== null ? (
                      <Text style={styles.legacyStopAddress} numberOfLines={2}>
                        {guest.notice}
                      </Text>
                    ) : null}
                    {t !== null && t.length > 0 ? (
                      <Text style={styles.legacyStopTime}>{t}</Text>
                    ) : null}
                  </View>
                );
              })}
            </View>
          </View>
        ) : null}

        {/* "From {price}". */}
        <View style={styles.legacyPricingCard}>
          <Text style={styles.pricingLabelLegacy}>{isFree ? "Price" : "From"}</Text>
          <Text style={styles.legacyPricingPrice}>{fromLabel}</Text>
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  // ---- foundation: hero ----
  // ---- brand chip (desktop sticky panel) ----
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  brandTile: {
    width: 42,
    height: 42,
    borderRadius: 999,
    overflow: "hidden",
    backgroundColor: color.canvas,
  },
  brandTextCol: { flexShrink: 1 },
  brandKicker: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1.2,
    textTransform: "uppercase",
  },
  brandName: { fontSize: 15, fontWeight: "800", marginTop: 1 },
  // ---- price (foundation) ----
  pricingLabel: { fontSize: 13 },
  pricingPrice: { fontSize: 24, fontWeight: "900" },
  // ---- desktop sticky panel ----
  deskPanel: { borderRadius: 22, overflow: "hidden" },
  deskAccent: { height: 4 },
  deskInner: { padding: 20 },
  deskPriceRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    marginTop: 18,
  },
  // ===================== LEGACY styles (unchanged) =====================
  host: { backgroundColor: "transparent" },
  body: { padding: space[6], gap: space[2] },
  legacyTitle: {
    fontSize: type.title.fontSize,
    lineHeight: type.title.lineHeight,
    fontWeight: type.title.fontWeight,
    color: color.text1,
  },
  brandByline: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text2,
  },
  whenCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    marginTop: space[4],
    padding: space[4],
    borderRadius: radiusTokens.md,
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.lineStrong,
  },
  whenText: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    color: color.text1,
    flex: 1,
  },
  descriptionWrap: { marginTop: space[4] },
  legacySection: { marginTop: space[6], gap: space[2] },
  sectionLabel: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    fontWeight: "700",
    letterSpacing: 0.6,
    color: color.text2,
    textTransform: "uppercase",
  },
  stopsList: { gap: space[2] },
  legacyStopCard: {
    padding: space[4],
    borderRadius: radiusTokens.md,
    backgroundColor: color.fill.tableHead,
    borderWidth: 1,
    borderColor: color.line,
    gap: space[1],
  },
  legacyStopOrder: {
    fontSize: type.caption.fontSize,
    fontWeight: "700",
    letterSpacing: 0.6,
    color: color.accent,
  },
  legacyStopName: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    fontWeight: "600",
    color: color.text1,
  },
  legacyStopAddress: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text2,
  },
  legacyStopTime: {
    fontSize: type.caption.fontSize,
    color: color.text3,
  },
  legacyPricingCard: {
    marginTop: space[6],
    padding: space[6],
    borderRadius: radiusTokens.lg,
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.lineStrong,
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space[4],
  },
  pricingLabelLegacy: {
    fontSize: type.small.fontSize,
    color: color.text2,
  },
  legacyPricingPrice: {
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: "700",
    color: color.text1,
  },
});

export default ExperiencePreview;
