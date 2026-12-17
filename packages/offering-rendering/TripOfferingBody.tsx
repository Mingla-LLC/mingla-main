/**
 * TripOfferingBody — META-ORCH-1174 Leg A [trip-page-standardize].
 *
 * Trip leg of META-ORCH-1166 (public offering-page single source of truth). THE ONE
 * shared, shell-agnostic body for the public TRIP page (event_type='trip'). Rendered
 * byte-identically on buyer-web + business iOS/Android + consumer iOS/Android.
 * Promotes the forked FoundationTripPreview (web/business) + ConsumerTripDetailScreen
 * hand-mirrored body (consumer) into ONE component. Mirrors ORCH-1167's
 * EventOfferingBody + ORCH-1163's RsvpOfferingBody.
 *
 * SHELL-AGNOSTIC (mandatory, gorhom-safe — SPEC §C.1/§E.2): this is a PURE CONTENT
 * body. It hosts NO scroll root and NO cover host. It returns a plain <View> of
 * sections 2→11; it MUST NOT render a ScrollView/BottomSheetScrollView. Each surface
 * composes its own scroll + parallax-cover scaffold AROUND this body:
 *   • buyer-web + business native → inside ParallaxCoverShell (RN ScrollView).
 *   • consumer → inside BaseBottomSheet's gorhom BottomSheetScrollView (the
 *     load-bearing ORCH-1016/1043 structure — never wrap ParallaxCoverShell here).
 * The cover (§1) is a pinned sibling the surface owns; the floating reserve button
 * (§12) is the shared <TripReserveBar variant="floating"> the surface pins (zIndex 6).
 *
 * Pure-presentational, props-only, NO app-src imports (I-MOR-0827-PACKAGE-ISOLATION).
 * All data via `data`/`brand`; all actions via `callbacks`; all buy-state via
 * `state` (the lifted useTripOfferingState — one owner, the inline box + bars agree).
 *
 * Seth-LOCKED canonical section order (SPEC §A.2):
 *   1.  Cover               (surface-pinned sibling — NOT here)
 *   2.  Event name (title)  (+ duration·destination eyebrow on phone)
 *   3.  Travel dates · Leaving-from · Destination — FULL-WIDTH PILLS
 *   4.  Pills row           (days&nights · spots-left · animated countdown)
 *   5.  Presented By        (brand cover + name + optional verified tick)
 *   6.  About               (collapsible — FOLDED here per Seth)
 *   7.  Itinerary           (shared DayByDay spine)
 *   8.  What's included / NOT
 *   9.  Cancellation policy (shared TripRefundLadder)
 *   10. Choose how you pay  (§10 reserve box — TripPaymentChoice + selection box)
 *   11. Where you'll be     (destination map — FOLDED here per Seth; lat/lng-gated)
 *   12. Floating button     (surface-pinned sibling — NOT here)
 */

import React, { useCallback, useState } from "react";
import {
  LayoutAnimation,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  UIManager,
  View,
} from "react-native";

import {
  boldFontFamily,
  offeringSurfaceStyles,
  type ThemePalette,
} from "./themePalette";
import { type ResolvedTheme } from "./designTokens";
import { EventCoverMedia } from "./EventCoverMedia";
import { ChipGroup, type Chip } from "./ChipGroup";
import { DayByDay } from "./DayByDay";
// #3284 — the ladder was renamed OfferingRefundLadder (it now renders on event and
// experience pages too). Imported under its trip name so this body is unchanged.
// #3284 [bundle budget] — the ladder loads in its own chunk (ORCH-1083); never
// import ./OfferingRefundLadder statically here.
import {
  LazyOfferingRefundLadder as TripRefundLadder,
  LazySaleAvailabilityText,
} from "./LazyOfferingRefundLadder";
import { TripPaymentChoice } from "./TripPaymentChoice";
import { TripCountdownPill } from "./TripCountdownPill";
import { OfferingFactRows } from "./OfferingFactRows";
import { OfferingSubLabel } from "./OfferingSectionTitle";
import { OfferingDotList } from "./OfferingDecideParts";
import {
  BadgeCheck,
  Calendar,
  Minus,
  Plane,
  Plus,
  Users,
} from "./LucideIcons";
import {
  PresentedByFollowerCount,
  type FollowerCountLabels,
} from "./PresentedByFollowerCount";
// ORCH-1339 — cross-entity social-proof momentum (props-only; glyph cluster).
import { OfferingMomentum } from "./OfferingMomentum";
import { type SocialProofSummary } from "./socialProofTypes";
import { buildStaticMapUrl } from "./staticMapImage";
import { StaticMapImage } from "./StaticMapFrame";
import type { OfferingAddOnsSlot } from "./OfferingAddOnsBlock";
import type {
  TripOfferingBrand,
  TripOfferingCallbacks,
  TripOfferingData,
  TripOfferingTier,
} from "./tripOfferingTypes";
// Issue #2829 W4 — the trip guide (added sections; absent guide → nothing new).
import {
  TRIP_GUIDE_ACTIVITY_LABEL,
  type TripOfferingGuide,
} from "./tripGuide";
import {
  projectTripSchedule,
  tripTierPriceLabel,
  tripTierListPriceLabel,
  type TripOfferingState,
  type TripPaymentPlanChoice,
} from "./useTripOfferingState";
import { accentFill, accentIcon, themeFontFace } from "./themeAccentStyle";

const ABOUT_COLLAPSE_THRESHOLD = 160;

// #4522 — one lazy owner for the public v2-plan disclosure. The feature stays
// out of eager Host web and the chunk is requested only for a tier with a plan.
const LazyTripPlanV2PublicSummary = React.lazy(
  () => import("./TripPlanV2PublicSummary"),
);

if (
  Platform.OS === "android" &&
  UIManager.setLayoutAnimationEnabledExperimental !== undefined
) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

export interface TripOfferingBodyProps {
  /**
   * Issue #2829 W4 — `guide` rides on the data each surface adapter builds
   * (pg_public_trip_guide → toTripOfferingGuide). Absent or null → the body
   * renders exactly as it did before the guide existed.
   */
  data: TripOfferingData & { guide?: TripOfferingGuide | null };
  brand: TripOfferingBrand;
  palette: ThemePalette;
  theme: ResolvedTheme;
  /** The SHARED buy-state machine (the §10 box + the bars all read it). */
  state: TripOfferingState;
  callbacks: TripOfferingCallbacks;
  variant: "phone" | "desktop";
  /**
   * issue #4921 — a guest taps a day photo: the day (index in `data.days`) and the
   * photo (index among that day's images). Absent ⇒ photos are not pressable.
   */
  onDayImagePress?: (dayIndex: number, imageIndex: number) => void;
  presentedByFollow?: React.ReactNode;
  /** #3682 — server count for the Presented-by card; unavailable stays hidden. */
  presentedByFollowerCount?: number | null;
  presentedByFollowerCountLoading?: boolean;
  presentedByFollowerCountLabels?: FollowerCountLabels;
  /**
   * The live pay-full/pay-over-time toggle value (the surface owns the useState).
   * Leg A back-compat: drives a SINGLE-package trip's toggle. Multi-package trips
   * use the per-tier `planChoiceByTier` map (each row owns its own toggle).
   */
  paymentPlanChoice: TripPaymentPlanChoice;
  onPaymentPlanChoiceChange: (value: TripPaymentPlanChoice) => void;
  /**
   * META-ORCH-1174 Leg B3 — the per-package selection `{ ticketTypeId → quantity }`
   * (the surface owns the useState). Absent → the box renders read-only (Leg-A
   * preview). The §10 stepper writes through `onChangeQuantity` (clamped by the
   * shared state). The §10 box + the floating bar read the SAME selection.
   */
  quantities?: Record<string, number>;
  onChangeQuantity?: (ticketTypeId: string, qty: number) => void;
  /**
   * META-ORCH-1174 Leg B3 — per-package pay-full/over-time choice (DEC-F). Only the
   * rows whose tier carries an installment plan render a toggle. Absent → every
   * plan row defaults to "full".
   */
  planChoiceByTier?: Record<string, TripPaymentPlanChoice>;
  onChangePlanChoice?: (
    ticketTypeId: string,
    value: TripPaymentPlanChoice,
  ) => void;
  /**
   * Phone-only docked reserve node (the SAME <TripReserveBar variant="docked"> the
   * surface builds) — passed in so it renders as the LAST body child, flush beneath
   * §10. Desktop uses the surface's sticky-panel reserve control instead.
   */
  dockedReserve?: React.ReactNode;
  /**
   * Reduce-motion-aware collapse animation toggle. The surface passes its resolved
   * reduce-motion flag so the About collapse skips the height settle when on.
   */
  reduceMotion?: boolean;
  /**
   * ORCH-1339 — the pg_public_social_proof payload (surface-fetched, props-only
   * per I-MOR-0827). null (default) → no momentum unit, zero layout shift.
   */
  socialProof?: SocialProofSummary | null;
  /**
   * ORCH-1340 — forwarded verbatim to the momentum unit's cluster. Present ⇒
   * pressable cluster + "See who's going" row; absent (default) ⇒ inert
   * cluster, no dead tap (ORCH-1341/1342 wire the per-surface handlers).
   */
  onSeeWhosGoing?: () => void;
  /**
   * issue #4420 — true when the surface prints the eyebrow + title on its
   * cover (the premium ParallaxCoverShell frame). Absent ⇒ false (Explorer).
   */
  identityOnCover?: boolean;
  /** issue #3281 S2 — "Add at checkout:" under each package; omitted shows none. */
  addOns?: OfferingAddOnsSlot | null;
  testID?: string;
}

export const TripOfferingBody: React.FC<TripOfferingBodyProps> = ({
  data,
  brand,
  palette,
  theme,
  state,
  callbacks,
  variant,
  onDayImagePress,
  presentedByFollow = undefined as React.ReactNode | undefined,
  presentedByFollowerCount = undefined as number | null | undefined,
  presentedByFollowerCountLoading = false,
  presentedByFollowerCountLabels = undefined as FollowerCountLabels | undefined,
  paymentPlanChoice,
  onPaymentPlanChoiceChange,
  quantities,
  onChangeQuantity,
  planChoiceByTier,
  onChangePlanChoice,
  dockedReserve,
  reduceMotion = false,
  socialProof = null,
  onSeeWhosGoing,
  identityOnCover = false,
  addOns = null,
  testID,
}) => {
  const surface = offeringSurfaceStyles(palette);
  // issue #1023 — one accent-icon prop set (gradient stroke when themed).
  const accentIconProps = accentIcon(palette);
  const boldFamily = boldFontFamily(theme);
  const boldFace = themeFontFace(boldFamily);
  const isDesktop = variant === "desktop";
  const [aboutCollapsed, setAboutCollapsed] = useState<boolean>(true);
  // Issue #2829 W4 — which guide FAQ answers are open (all closed at first).
  const [openFaqs, setOpenFaqs] = useState<Record<number, boolean>>({});
  const guide = data.guide ?? null;
  const toggleFaq = useCallback(
    (index: number): void => {
      if (!reduceMotion) {
        LayoutAnimation.configureNext(
          LayoutAnimation.create(
            200,
            LayoutAnimation.Types.easeInEaseOut,
            LayoutAnimation.Properties.opacity,
          ),
        );
      }
      setOpenFaqs((open) => ({ ...open, [index]: !open[index] }));
    },
    [reduceMotion],
  );

  const toggleAbout = useCallback((): void => {
    if (!reduceMotion) {
      LayoutAnimation.configureNext(
        LayoutAnimation.create(
          200,
          LayoutAnimation.Types.easeInEaseOut,
          LayoutAnimation.Properties.opacity,
        ),
      );
    }
    setAboutCollapsed((c) => !c);
  }, [reduceMotion]);

  const includedChips: Chip[] = data.inclusions
    .filter((i) => i.kind === "included")
    .map((i) => ({ label: i.item, variant: "yes" }));
  const excludedChips: Chip[] = data.inclusions
    .filter((i) => i.kind === "excluded")
    .map((i) => ({ label: i.item, variant: "no" }));

  const aboutText = (data.description ?? "").trim();
  const canCollapseAbout = aboutText.length > ABOUT_COLLAPSE_THRESHOLD;
  const aboutCollapsedNow = canCollapseAbout && aboutCollapsed;

  const eyebrow =
    data.durationLabel !== null
      ? `${data.durationLabel}${
          data.destinationCityCountry !== null
            ? ` · ${data.destinationCityCountry}`
            : ""
        }`
      : data.destinationCityCountry;

  // (3) ONE continuous route pill — "From {departure} → {destination}" (Leg A.3
  // bug #2). When only one leg resolves we render that single leg honestly
  // (rule 9 — never fabricate the missing side); null hides the route pill.
  const routeLabel: string | null =
    data.departureCityCountry !== null && data.destinationCityCountry !== null
      ? `From ${data.departureCityCountry} → ${data.destinationCityCountry}`
      : data.departureCityCountry !== null
        ? `From ${data.departureCityCountry}`
        : data.destinationCityCountry !== null
          ? data.destinationCityCountry
          : null;

  const mapUrl =
    data.destinationLat !== null && data.destinationLng !== null
      ? buildStaticMapUrl({
          lat: data.destinationLat,
          lng: data.destinationLng,
          accentHex: palette.accent,
          height: isDesktop ? 300 : 180,
        })
      : null;

  const reserveTappable = state.cta.tappable;
  // META-ORCH-1174 Leg B3 — the multi-select selector is ACTIVE when the surface
  // wires the selection state through (quantities + onChangeQuantity). When it does
  // NOT (a Leg-A caller that hasn't adopted multi-select yet), the box falls back to
  // the read-only single-tier preview — no regression, no dead UI.
  const selectorActive =
    quantities !== undefined && onChangeQuantity !== undefined;
  const sortedTiers = data.tiers;
  // The in-box selection summary line. With ≥1 selected → summed all-in (or due
  // today when any line pays over time). Nothing selected → the bare "—" placeholder.
  const summaryPriceLabel = selectorActive
    ? state.anyLineOnPlan
      ? state.summedDueTodayLabel
      : state.summedAllInLabel
    : state.cta.kind === "buy"
      ? state.barPriceLabel
      : state.cta.kind === "free"
        ? "Free"
        : null;
  const summaryRowLabel = selectorActive
    ? state.anyLineOnPlan
      ? "Due today"
      : "Total"
    : null;
  // The Reserve CTA wording. Selector active → reflect the summed total + open the
  // cart with the SELECTED LINES (DEC-B). Empty selection is still tappable (the
  // cart lets the buyer pick) but the CTA reads the bare verb.
  const reserveLabel = selectorActive
    ? state.totalSelectedQuantity === 0
      ? state.cta.kind === "unavailable"
        ? state.cta.title
        : "Reserve my spot"
      : summaryPriceLabel !== null && summaryPriceLabel !== "Free"
        ? `Reserve · ${summaryPriceLabel}`
        : "Reserve my spot"
    : state.cta.kind === "unavailable"
      ? state.cta.title
      : summaryPriceLabel !== null && summaryPriceLabel !== "Free"
        ? `Reserve · ${summaryPriceLabel}`
        : "Reserve my spot";

  const handleBoxReserve = (): void => {
    if (selectorActive) {
      callbacks.onReserve(undefined, state.selectedLines);
    } else {
      callbacks.onReserve();
    }
  };

  return (
    <View testID={testID}>
      {/* (2) Event name — phone shows eyebrow + title; desktop renders them in the
          surface hero, so the body title is phone-only. issue #4420 — in the
          premium frame the cover prints them (identityOnCover). */}
      {!isDesktop && !identityOnCover ? (
        <View style={styles.leadBlock} testID="trip-body-title">
          {eyebrow !== null && eyebrow.length > 0 ? (
            <Text style={[styles.eyebrowLead, surface.primaryText]}>
              {eyebrow}
            </Text>
          ) : null}
          <Text
            style={[
              styles.title,
              surface.primaryText,
              boldFace,
            ]}
          >
            {data.title}
          </Text>
        </View>
      ) : (
        <View testID="trip-body-title" />
      )}

      {/* (3)+(4) issue #4420 — the fact rows (when / where / who's going)
          replace the date + route pills and the meta chips; the route reads as
          pills under them, with the live booking countdown. */}
      <View testID="trip-body-route-pills">
        <OfferingFactRows
          palette={palette}
          theme={theme}
          testID="trip-body-facts"
          facts={[
            {
              key: "when",
              icon: "calendar",
              value: data.dateRangeLabel.length > 0 ? data.dateRangeLabel : null,
              detail: data.durationLabel,
            },
            {
              key: "where",
              icon: "pin",
              value:
                data.departureCityCountry !== null
                  ? `Leaves from ${data.departureCityCountry}`
                  : data.destinationCityCountry,
              detail:
                data.departureCityCountry !== null ? data.destinationCityCountry : null,
            },
            {
              key: "who",
              icon: "people",
              value: data.spotsLabel,
            },
          ]}
        />
        {/* issue #4420 — the route as pills under the facts, with the live
            booking countdown; the anchor always mounts (section-order gate). */}
        <View
          style={
            routeLabel !== null ||
            (data.bookingDeadlineIso !== null && !data.bookingsClosed)
              ? [styles.pillsRow, styles.routeRow]
              : null
          }
          testID="trip-body-meta-pills"
        >
          {data.departureCityCountry !== null ? (
            <RoutePill palette={palette} label={data.departureCityCountry} />
          ) : null}
          {data.departureCityCountry !== null &&
          data.destinationCityCountry !== null ? (
            <View style={[styles.routeDash, { backgroundColor: palette.tertiaryText }]} />
          ) : null}
          {data.destinationCityCountry !== null ? (
            <View testID="trip-body-route-pill">
              <RoutePill palette={palette} label={data.destinationCityCountry} />
            </View>
          ) : null}
          {data.bookingDeadlineIso !== null && !data.bookingsClosed ? (
            <TripCountdownPill
              deadlineIso={data.bookingDeadlineIso}
              palette={palette}
              fontFamily={boldFamily}
              testID="trip-body-countdown-pill"
            />
          ) : null}
        </View>
      </View>

      {/* ORCH-1339 — cross-entity social proof; gates are SERVER-authoritative
          (D2); cluster is GLYPH-only until ORCH-1340. Mounts BETWEEN §4 meta
          pills and §5 Presented-By (existing anchors unchanged — the §1 order
          gate stays green). null payload → nothing renders (honest absence). */}
      {socialProof ? (
        <OfferingMomentum
          palette={palette}
          theme={theme}
          socialProof={socialProof}
          onSeeWhosGoing={onSeeWhosGoing}
          testID="orch-1339-momentum-trip"
        />
      ) : null}

      {/* (5) Presented By. */}
      <View style={styles.section} testID="trip-body-presented-by">
        <View style={[styles.brandCard, surface.card]}>
          <Pressable
            onPress={callbacks.onViewBrand}
            disabled={callbacks.onViewBrand === undefined}
            accessibilityRole={
              callbacks.onViewBrand !== undefined ? "button" : undefined
            }
            accessibilityLabel={`View ${brand.name}`}
            style={styles.brandRow}
          >
            <View
              style={[
                styles.brandTile,
                brand.coverMediaUrl === null
                  ? accentFill(palette)
                  : null,
              ]}
            >
              {brand.coverMediaUrl !== null ? (
                <EventCoverMedia
                  mediaUrl={brand.coverMediaUrl}
                  mediaType={brand.coverMediaType}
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
              ) : (
                <View style={styles.brandInitialWrap}>
                  <Text
                    style={[
                      styles.brandInitial,
                      { color: palette.accentText, ...boldFace },
                    ]}
                  >
                    {(brand.name.trim()[0] ?? "•").toUpperCase()}
                  </Text>
                </View>
              )}
            </View>
            <View style={styles.brandTextCol}>
              <Text style={[styles.brandKicker, surface.tertiaryText]}>
                Presented by
              </Text>
              <View style={styles.brandNameRow}>
                <Text
                  style={[
                    styles.brandName,
                    surface.primaryText,
                    boldFace,
                  ]}
                >
                  {brand.name}
                </Text>
                {brand.verified ? (
                  <BadgeCheck size={15} {...accentIconProps} />
                ) : null}
              </View>
              <PresentedByFollowerCount
                count={presentedByFollowerCount}
                loading={presentedByFollowerCountLoading}
                labels={presentedByFollowerCountLabels}
                palette={palette}
                testID="trip-presented-by-follower-count"
              />
            </View>
            {presentedByFollow === undefined &&
            callbacks.onViewBrand !== undefined ? (
              <Text style={[styles.brandCta, { color: palette.accent }]}>
                View
              </Text>
            ) : null}
          </Pressable>
          {presentedByFollow !== undefined ? (
            <View style={styles.brandFollowSlot}>{presentedByFollow}</View>
          ) : null}
        </View>
      </View>

      {/* (6) About — collapsible, FOLDED here per Seth (after Presented-By). */}
      {aboutText.length > 0 ? (
        <View style={styles.section} testID="trip-body-about">
          <Text
            style={[
              styles.secTitle,
              surface.primaryText,
              boldFace,
            ]}
          >
            About this trip
          </Text>
          <Text
            style={[styles.about, surface.secondaryText]}
            numberOfLines={aboutCollapsedNow ? 3 : undefined}
            ellipsizeMode="tail"
          >
            {aboutText}
          </Text>
          {canCollapseAbout ? (
            <Pressable
              onPress={toggleAbout}
              accessibilityRole="button"
              accessibilityState={{ expanded: !aboutCollapsedNow }}
              accessibilityLabel={aboutCollapsedNow ? "Read more" : "Show less"}
              style={styles.aboutToggleRow}
            >
              <Text style={[styles.aboutToggle, { color: palette.accent }]}>
                {aboutCollapsedNow ? "Read more" : "Show less"}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {/* Issue #2829 W4 — guide: highlights, then the group size and how
          active the trip is. Each renders only when the host filled it. */}
      {guide !== null && guide.highlights.length > 0 ? (
        <View style={styles.section} testID="trip-body-guide-highlights">
          <Text
            style={[
              styles.secTitle,
              surface.primaryText,
              boldFace,
            ]}
          >
            Highlights
          </Text>
          {guide.highlights.map((highlight, index) => (
            <View key={`highlight-${index}`} style={styles.guideBulletRow}>
              <View
                style={[styles.guideBullet, accentFill(palette)]}
              />
              <Text style={[styles.guideBody, surface.secondaryText]}>
                {highlight}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {guide !== null &&
      (guide.groupSizeLabel !== null || guide.activityLevel !== null) ? (
        <View style={styles.pillsRow} testID="trip-body-guide-group">
          {guide.groupSizeLabel !== null ? (
            <MetaPill
              palette={palette}
              font={boldFamily}
              icon={<Users size={13} {...accentIconProps} />}
              label={guide.groupSizeLabel}
            />
          ) : null}
          {guide.activityLevel !== null ? (
            <MetaPill
              palette={palette}
              font={boldFamily}
              icon={<Plane size={13} {...accentIconProps} />}
              label={`${TRIP_GUIDE_ACTIVITY_LABEL[guide.activityLevel]} activity`}
            />
          ) : null}
        </View>
      ) : null}

      {/* (7) Itinerary — shared DayByDay spine. */}
      {data.days.length > 0 ? (
        <View style={styles.section} testID="trip-body-itinerary">
          <Text
            style={[
              styles.secTitle,
              surface.primaryText,
              boldFace,
            ]}
          >
            Day by day
          </Text>
          <DayByDay
            days={data.days}
            palette={palette}
            surface={surface}
            fontFamily={boldFamily}
            variant={variant}
            onDayImagePress={onDayImagePress}
          />
        </View>
      ) : null}

      {/* (8) What's included. (8) What's NOT included. — issue #4420: two
          quiet lists side by side (accent dots / hollow rings) instead of
          chip clouds; each keeps its own section and testID. */}
      {includedChips.length > 0 || excludedChips.length > 0 ? (
        <View
          style={[
            styles.section,
            includedChips.length > 0 && excludedChips.length > 0 ? styles.inclCols : null,
          ]}
        >
          {includedChips.length > 0 ? (
            <View style={styles.inclCol} testID="trip-body-included">
              <OfferingSubLabel palette={palette}>Included</OfferingSubLabel>
              <OfferingDotList
                palette={palette}
                kind="yes"
                items={includedChips.map((c) => c.label)}
              />
            </View>
          ) : null}
          {excludedChips.length > 0 ? (
            <View style={styles.inclCol} testID="trip-body-excluded">
              <OfferingSubLabel palette={palette}>Not included</OfferingSubLabel>
              <OfferingDotList
                palette={palette}
                kind="no"
                items={excludedChips.map((c) => c.label)}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Issue #2829 W4 — guide: what to prepare, good to know, questions. */}
      {guide !== null && guide.whatToPrepare !== null ? (
        <View style={styles.section} testID="trip-body-guide-prepare">
          <Text
            style={[
              styles.secTitle,
              surface.primaryText,
              boldFace,
            ]}
          >
            What to prepare
          </Text>
          <Text style={[styles.about, surface.secondaryText]}>
            {guide.whatToPrepare}
          </Text>
        </View>
      ) : null}
      {guide !== null && guide.goodToKnow !== null ? (
        <View style={styles.section} testID="trip-body-guide-good-to-know">
          <Text
            style={[
              styles.secTitle,
              surface.primaryText,
              boldFace,
            ]}
          >
            Good to know
          </Text>
          <Text style={[styles.about, surface.secondaryText]}>
            {guide.goodToKnow}
          </Text>
        </View>
      ) : null}
      {guide !== null && guide.faqs.length > 0 ? (
        <View style={styles.section} testID="trip-body-guide-faqs">
          <Text
            style={[
              styles.secTitle,
              surface.primaryText,
              boldFace,
            ]}
          >
            Questions
          </Text>
          {guide.faqs.map((faq, index) => {
            const open = openFaqs[index] === true;
            return (
              <View
                key={`faq-${index}`}
                style={[styles.guideFaq, { borderColor: palette.panelBorder }]}
              >
                <Pressable
                  onPress={() => toggleFaq(index)}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: open }}
                  accessibilityLabel={faq.question}
                  style={styles.guideFaqRow}
                  testID={`trip-body-guide-faq-${index}`}
                >
                  <Text
                    style={[
                      styles.guideFaqQuestion,
                      surface.primaryText,
                      boldFace,
                    ]}
                  >
                    {faq.question}
                  </Text>
                  {open ? (
                    <Minus size={16} {...accentIconProps} />
                  ) : (
                    <Plus size={16} {...accentIconProps} />
                  )}
                </Pressable>
                {open ? (
                  <Text style={[styles.guideAnswer, surface.secondaryText]}>
                    {faq.answer}
                  </Text>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}

      {/* (9) Cancellation policy — shared TripRefundLadder (renders its own heading). */}
      <View testID="trip-body-cancellation">
        <TripRefundLadder
          policy={data.refundPolicy}
          bookingDeadline={data.bookingDeadlineIso}
          palette={palette}
          surface={surface}
          fontFamily={boldFamily}
        />
      </View>

      {/* (10) Choose your package + how you pay — ONE merged §10 reserve box.
          META-ORCH-1174 Leg B3 [multi-package selector]: the single-tier slot is now
          N selectable PACKAGE ROWS (DEC-B/C/D). Each row: name + description + server
          ALL-IN price + remaining/sold-out + a quantity stepper. A row whose tier
          carries an installment plan offers its OWN Pay-in-full / Pay-over-time toggle
          (DEC-F). The summed all-in + summed due-today + the in-box Reserve CTA + the
          docked/floating bar ALL read the SAME shared `state` → never diverge. N=1
          renders exactly as Leg A (one row, the same toggle). */}
      <View style={styles.section} testID="trip-body-pay-box">
        <Text
          style={[
            styles.secTitle,
            surface.primaryText,
            boldFace,
          ]}
        >
          {data.tiers.length > 1 ? "Choose your package" : "Choose how you pay"}
        </Text>

        {state.selectedTier !== null ? (
          <View
            style={[styles.selectBox, surface.card]}
            testID="trip-body-select-box"
          >
            {selectorActive ? (
              <>
                {/* META-ORCH-1174 Leg B3 — N package rows. */}
                {sortedTiers.map((tier) => (
                  <React.Fragment key={tier.ticketTypeId}>
                  <TripPackageRow
                    tier={tier}
                    palette={palette}
                    surface={surface}
                    boldFamily={boldFamily}
                    quantity={quantities?.[tier.ticketTypeId] ?? 0}
                    disabled={data.bookable === false || state.isClosed}
                    onChange={(qty) => {
                      const clamped = state.clampQuantity(
                        tier.ticketTypeId,
                        qty,
                      );
                      onChangeQuantity?.(tier.ticketTypeId, clamped);
                    }}
                    planChoice={planChoiceByTier?.[tier.ticketTypeId] ?? "full"}
                    onChangePlanChoice={
                      onChangePlanChoice !== undefined
                        ? (v) => onChangePlanChoice(tier.ticketTypeId, v)
                        : undefined
                    }
                    currency={data.currency}
                    depositNonRefundable={
                      data.refundPolicy?.deposit_non_refundable === true
                    }
                  />
                  {addOns && addOns(tier.ticketTypeId, tier.buyerExtras, data.currency, palette, { ticketName: tier.tierName, quantity: quantities?.[tier.ticketTypeId] ?? 0 })}
                  </React.Fragment>
                ))}

                {/* Σ all-in / Σ due-today summary row (WYSIWYP). */}
                <View
                  style={[
                    styles.totalRow,
                    { borderTopColor: palette.panelBorder },
                  ]}
                >
                  <Text style={[styles.selectTierName, surface.secondaryText]}>
                    {summaryRowLabel ?? "Total"}
                  </Text>
                  <Text
                    style={[
                      styles.selectPrice,
                      surface.primaryText,
                      styles.moneyText,
                    ]}
                    testID="trip-body-select-total"
                  >
                    {summaryPriceLabel ?? "—"}
                  </Text>
                </View>
              </>
            ) : (
              <>
                {/* Leg-A fallback: the single-tier read-only preview + toggle. */}
                {state.projectedSchedule !== null &&
                state.isClosed === false ? (
                  <View style={styles.payChoiceWrap}>
                    <TripPaymentChoice
                      schedule={state.projectedSchedule}
                      currency={data.currency}
                      depositPct={0}
                      value={paymentPlanChoice}
                      onChange={onPaymentPlanChoiceChange}
                      palette={palette}
                      fontFamily={boldFamily}
                      testID="trip-body-payment-choice"
                    />
                  </View>
                ) : null}

                <View style={styles.selectRow}>
                  <Text
                    style={[
                      styles.selectTierName,
                      surface.primaryText,
                      boldFace,
                    ]}
                    numberOfLines={1}
                  >
                    {state.selectedTier.tierName}
                  </Text>
                  <Text
                    style={[
                      styles.selectPrice,
                      surface.primaryText,
                      styles.moneyText,
                    ]}
                    testID="trip-body-select-total"
                  >
                    {summaryPriceLabel ?? "—"}
                  </Text>
                </View>
                {addOns && addOns(state.selectedTier.ticketTypeId, state.selectedTier.buyerExtras, data.currency, palette, { ticketName: state.selectedTier.tierName })}
              </>
            )}

            <Pressable
              onPress={reserveTappable ? handleBoxReserve : undefined}
              disabled={!reserveTappable}
              accessibilityRole="button"
              accessibilityState={{ disabled: !reserveTappable }}
              accessibilityLabel={
                state.cta.kind === "unavailable"
                  ? state.cta.title
                  : "Reserve my spot"
              }
              style={[
                styles.boxProceed,
                reserveTappable
                  ? accentFill(palette)
                  : {
                      backgroundColor: palette.card,
                      borderColor: palette.panelBorder,
                      borderWidth: 1,
                    },
              ]}
              testID="trip-body-box-proceed"
            >
              <Text
                style={[
                  styles.boxProceedText,
                  {
                    color: reserveTappable
                      ? palette.accentText
                      : palette.tertiaryText,
                  },
                  summaryPriceLabel !== null && summaryPriceLabel !== "Free"
                    ? styles.moneyText
                    : boldFace,
                ]}
              >
                {reserveLabel}
              </Text>
            </Pressable>
            <Text style={[styles.reassure, { color: palette.tertiaryText }]}>
              All-in price. Taxes and fees included.
            </Text>
          </View>
        ) : null}
      </View>

      {/* (11) Where you'll be — destination map, FOLDED here per Seth (after §9/§10).
          Rule 9: only when real lat/lng resolve a proxy URL. */}
      {data.destinationLat !== null &&
      data.destinationLng !== null &&
      mapUrl !== null ? (
        <View style={styles.section} testID="trip-body-map">
          <Text
            style={[
              styles.secTitle,
              surface.primaryText,
              boldFace,
            ]}
          >
            Where you&rsquo;ll be
          </Text>
          <StaticMapImage
            uri={mapUrl}
            style={[
              styles.mapBlock,
              surface.card,
              { height: isDesktop ? 300 : 180 },
            ]}
            accessibilityLabel={`Map of ${data.destinationText ?? "the destination"}`}
            testID="trip-body-map"
          >
            <View
              style={[styles.mapCapPill, { backgroundColor: palette.page }]}
            >
              <Text style={[styles.mapCap, surface.primaryText]}>
                {data.destinationText ?? "Destination"}
              </Text>
            </View>
          </StaticMapImage>
        </View>
      ) : null}

      {/* The phone-only DOCKED reserve CTA — the SAME <TripReserveBar variant="docked">
          the surface builds, rendered as the LAST body child (flush, no void). */}
      {!isDesktop && dockedReserve !== undefined ? dockedReserve : null}
    </View>
  );
};

// ===========================================================================
// META-ORCH-1174 Leg B3 — TripPackageRow: ONE selectable package row in the §10
// box. name + description + server ALL-IN price + remaining/sold-out + a quantity
// stepper. A tier carrying an installment plan offers its own Pay-in-full / Pay-
// over-time toggle (DEC-F) — that choice flows per-line into the summed due-today.
// ===========================================================================

const TripPackageRow: React.FC<{
  tier: TripOfferingTier;
  palette: ThemePalette;
  surface: ReturnType<typeof offeringSurfaceStyles>;
  boldFamily: string;
  quantity: number;
  disabled: boolean;
  onChange: (qty: number) => void;
  planChoice: TripPaymentPlanChoice;
  onChangePlanChoice?: (value: TripPaymentPlanChoice) => void;
  currency: string;
  depositNonRefundable: boolean;
}> = ({
  tier,
  palette,
  surface,
  boldFamily,
  quantity,
  disabled,
  onChange,
  planChoice,
  onChangePlanChoice,
  currency,
  depositNonRefundable,
}) => {
  const isSoldOut =
    tier.isUnlimited === false &&
    tier.ticketsRemaining !== null &&
    tier.ticketsRemaining <= 0;
  // Cap: unlimited → 99; else the tier's own remaining (DEC-D per-package capacity).
  const cap = tier.isUnlimited
    ? 99
    : tier.ticketsRemaining === null
      ? 0
      : Math.max(0, tier.ticketsRemaining);
  const canIncrement = !disabled && !isSoldOut && quantity < cap;
  const canDecrement = quantity > 0;

  const remainingLabel = tier.isUnlimited
    ? "Available"
    : tier.ticketsRemaining === null
      ? "Available"
      : tier.ticketsRemaining <= 0
        ? "Sold out"
        : tier.ticketsRemaining <= 5
          ? `${tier.ticketsRemaining} left`
          : `${tier.ticketsRemaining} available`;
  const listPriceLabel = tripTierListPriceLabel(tier);

  const hasPlan =
    tier.installmentSchedule !== null && tier.installmentSchedule !== undefined;
  // Per-row pay-over-time projection (the row toggle reads it). Scaled by qty (≥1)
  // so the deposit preview reflects the line, not the unit.
  const projected =
    hasPlan && quantity > 0
      ? projectTripSchedule(tier, new Date(), quantity)
      : hasPlan
        ? projectTripSchedule(tier, new Date(), 1)
        : null;

  return (
    <View
      style={[
        styles.pkgRow,
        { borderBottomColor: palette.panelBorder },
        isSoldOut ? styles.pkgRowMuted : null,
      ]}
      testID={`trip-body-package-row-${tier.ticketTypeId}`}
    >
      <View style={styles.pkgHeaderRow}>
        <View style={styles.pkgTextCol}>
          <Text
            style={[
              styles.selectTierName,
              surface.primaryText,
              themeFontFace(boldFamily),
            ]}
            numberOfLines={2}
          >
            {tier.tierName}
          </Text>
          {tier.description !== null &&
          tier.description !== undefined &&
          tier.description.length > 0 ? (
            <Text
              style={[styles.pkgDesc, surface.secondaryText]}
              numberOfLines={2}
            >
              {tier.description}
            </Text>
          ) : null}
          <Text style={[styles.pkgCap, surface.tertiaryText]}>
            {remainingLabel}
          </Text>
          {tier.paymentPlanV2 !== null &&
          tier.paymentPlanV2 !== undefined ? (
            <React.Suspense fallback={null}>
              <LazyTripPlanV2PublicSummary
                tier={tier}
                palette={palette}
                depositNonRefundable={depositNonRefundable}
              />
            </React.Suspense>
          ) : null}
          <LazySaleAvailabilityText
            active={listPriceLabel !== null}
            remaining={tier.saleRemaining}
            endsAt={tier.saleEndsAt}
            style={[styles.pkgSaleAvailability, { color: palette.accent }]}
          />
        </View>

        <View style={styles.pkgRight}>
          {listPriceLabel !== null ? (
            <Text
              style={[
                styles.pkgListPrice,
                surface.tertiaryText,
                styles.moneyText,
              ]}
            >
              {listPriceLabel}
            </Text>
          ) : null}
          <Text
            style={[styles.pkgPrice, surface.primaryText, styles.moneyText]}
          >
            {tripTierPriceLabel(tier)}
          </Text>
          {isSoldOut ? (
            <View
              style={[
                styles.pkgSoldOut,
                {
                  backgroundColor: palette.card,
                  borderColor: palette.panelBorder,
                },
              ]}
            >
              <Text
                style={[styles.pkgSoldOutText, { color: palette.tertiaryText }]}
              >
                Sold out
              </Text>
            </View>
          ) : (
            <View style={styles.pkgStepper}>
              <Pressable
                onPress={
                  canDecrement ? () => onChange(quantity - 1) : undefined
                }
                disabled={!canDecrement}
                accessibilityRole="button"
                accessibilityLabel={`Remove one ${tier.tierName}`}
                style={[
                  styles.pkgStepBtn,
                  { borderColor: palette.panelBorder },
                  !canDecrement ? styles.pkgStepBtnDisabled : null,
                ]}
                testID={`trip-body-pkg-minus-${tier.ticketTypeId}`}
              >
                <Minus size={18} color={palette.primaryText} />
              </Pressable>
              <Text
                style={[
                  styles.pkgQty,
                  surface.primaryText,
                  themeFontFace(boldFamily),
                ]}
                accessibilityLabel={`${quantity} ${tier.tierName} selected`}
              >
                {quantity}
              </Text>
              <Pressable
                onPress={
                  canIncrement ? () => onChange(quantity + 1) : undefined
                }
                disabled={!canIncrement}
                accessibilityRole="button"
                accessibilityLabel={`Add one ${tier.tierName}`}
                // issue #4420 — the shared stepper look: ink-filled plus.
                style={[
                  styles.pkgStepBtn,
                  { backgroundColor: palette.primaryText, borderColor: palette.primaryText },
                  !canIncrement ? styles.pkgStepBtnDisabled : null,
                ]}
                testID={`trip-body-pkg-plus-${tier.ticketTypeId}`}
              >
                <Plus size={18} color={palette.page} />
              </Pressable>
            </View>
          )}
        </View>
      </View>

      {/* Per-package payment plan (DEC-F) — only when the tier carries a plan AND
          this line is selected, so the buyer chooses how to pay for THIS package. */}
      {hasPlan &&
      projected !== null &&
      quantity > 0 &&
      onChangePlanChoice !== undefined ? (
        <View style={styles.pkgPlanWrap}>
          <TripPaymentChoice
            schedule={projected}
            currency={currency}
            depositPct={0}
            value={planChoice}
            onChange={onChangePlanChoice}
            palette={palette}
            fontFamily={boldFamily}
            testID={`trip-body-pkg-plan-${tier.ticketTypeId}`}
          />
        </View>
      ) : null}
    </View>
  );
};

// Leg A.4 — the §4 meta pill: a COMPACT icon + label row (tighter padding/font
// than the §3 full-width pills) so days&nights + seats-left sit side-by-side on
// ONE line. The lucide icon replaces the prior leading emoji glyph.
const MetaPill: React.FC<{
  palette: ThemePalette;
  font: string;
  icon: React.ReactNode;
  label: string;
}> = ({ palette, font, icon, label }) => (
  <View
    style={[
      styles.pill,
      { backgroundColor: palette.accentWash, borderColor: palette.panelBorder },
    ]}
  >
    {icon}
    <Text
      style={[
        styles.pillText,
        { color: palette.primaryText, ...themeFontFace(font) },
      ]}
      numberOfLines={1}
    >
      {label}
    </Text>
  </View>
);

// issue #4420 — a city on the trip route ("Lagos — Accra"), quiet pill.
const RoutePill: React.FC<{ palette: ThemePalette; label: string }> = ({
  palette,
  label,
}: {
  palette: ThemePalette;
  label: string;
}) => (
  <View
    style={[
      styles.routePill,
      { backgroundColor: palette.card, borderColor: palette.panelBorder },
    ]}
  >
    <Text
      style={[styles.routePillText, { color: palette.primaryText }]}
      numberOfLines={1}
      ellipsizeMode="tail"
    >
      {label}
    </Text>
  </View>
);

const styles = StyleSheet.create({
  // issue #4420 — route pills under the fact rows.
  routePill: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  routePillText: { fontSize: 13.5, fontWeight: "700" },
  routeDash: { width: 14, height: 1, alignSelf: "center" },
  routeRow: { marginTop: 14 },
  leadBlock: { marginBottom: 4 },
  eyebrowLead: {
    fontSize: 11,
    fontWeight: "900",
    letterSpacing: 1.6,
    textTransform: "uppercase",
    marginBottom: 8,
  },
  // #3859 — no fixed lineHeight: the selected host font owns its native metrics.
  title: { fontSize: 32, fontWeight: "900", letterSpacing: -0.5 },
  // ---- §3 full-width pills ----
  // ---- §4 meta pills (Leg A.4: COMPACT icon+label row — tighter padding/font so
  //      days&nights + seats-left sit side-by-side on one line) ----
  pillsRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 12 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  pillText: { fontSize: 12, fontWeight: "700" },
  // ---- sections ----
  // issue #4420 — the premium rhythm: sections 34pt apart, headings in the
  // host's display face at 26pt (OfferingSectionTitle's metrics).
  section: { marginTop: 34 },
  // issue #4420 — Included / Not included side by side.
  inclCols: { flexDirection: "row", gap: 18 },
  inclCol: { flex: 1, minWidth: 0 },
  secTitle: {
    fontSize: 26,
    fontWeight: "700",
    letterSpacing: -0.3,
    marginBottom: 14,
  },
  about: { fontSize: 15.5, lineHeight: 25 },
  aboutToggleRow: { flexDirection: "row", alignItems: "center", minHeight: 44 },
  aboutToggle: { fontSize: 14, fontWeight: "700" },
  // Issue #2829 W4 — trip guide.
  guideBulletRow: { flexDirection: "row", alignItems: "flex-start", gap: 10, marginTop: 8 },
  guideBullet: { width: 6, height: 6, borderRadius: 3, marginTop: 9 },
  guideBody: { flex: 1, fontSize: 16, lineHeight: 23 },
  guideFaq: { borderTopWidth: 1, paddingVertical: 4 },
  guideFaqRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48 },
  guideFaqQuestion: { flex: 1, fontSize: 16, fontWeight: "700" },
  guideAnswer: { fontSize: 16, lineHeight: 23, paddingBottom: 12 },
  // ---- brand ----
  brandCard: {
    borderRadius: 16,
    overflow: "hidden",
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  brandFollowSlot: { marginTop: 12 },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  brandTile: {
    width: 42,
    height: 42,
    borderRadius: 999,
    overflow: "hidden",
    backgroundColor: "#1a1c20",
  },
  brandInitialWrap: { flex: 1, alignItems: "center", justifyContent: "center" },
  brandInitial: { fontSize: 18, fontWeight: "900" },
  brandTextCol: { flexShrink: 1, flexGrow: 1 },
  brandKicker: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1.2,
    textTransform: "uppercase",
  },
  brandNameRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 1,
  },
  brandName: { fontSize: 15, fontWeight: "800" },
  brandCta: { marginLeft: "auto", fontSize: 12, fontWeight: "800" },
  // ---- §10 box (ONE merged box: payment toggle + price row + reserve CTA) ----
  selectBox: { borderRadius: 18, padding: 18, marginTop: 4 },
  // The payment-plan toggle sits ATOP the price row inside the same box.
  payChoiceWrap: { marginBottom: 14 },
  selectRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 12,
  },
  selectTierName: { flexShrink: 1, fontSize: 15, fontWeight: "800" },
  selectPrice: { fontSize: 22, fontWeight: "900", letterSpacing: -0.4 },
  // #3859 — price strings use the system face for complete currency-glyph
  // coverage (notably U+20A6) and stable tabular digit spacing.
  moneyText: { fontVariant: ["tabular-nums"] },
  // ---- §10 Leg B3 package rows ----
  pkgRow: {
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  pkgRowMuted: { opacity: 0.7 },
  pkgHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  pkgTextCol: { flex: 1, minWidth: 0 },
  pkgDesc: { fontSize: 13, marginTop: 3, lineHeight: 18 },
  pkgCap: { fontSize: 12, fontWeight: "700", marginTop: 4 },
  pkgSaleAvailability: { fontSize: 12, fontWeight: "700", marginTop: 3 },
  pkgRight: { alignItems: "flex-end", gap: 8 },
  pkgListPrice: { fontSize: 12, textDecorationLine: "line-through" },
  pkgPrice: { fontSize: 15, fontWeight: "900" },
  pkgStepper: { flexDirection: "row", alignItems: "center", gap: 12 },
  pkgStepBtn: {
    width: 34,
    height: 34,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  pkgStepBtnDisabled: { opacity: 0.4 },
  pkgQty: {
    fontSize: 16,
    fontWeight: "900",
    minWidth: 18,
    textAlign: "center",
  },
  pkgSoldOut: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  pkgSoldOutText: { fontSize: 12, fontWeight: "800" },
  pkgPlanWrap: { marginTop: 12 },
  totalRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    borderTopWidth: 1,
    paddingTop: 14,
    marginTop: 4,
  },
  boxProceed: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 16,
    paddingVertical: 16,
    marginTop: 14,
  },
  boxProceedText: { fontSize: 16, fontWeight: "900" },
  reassure: {
    fontSize: 12,
    marginTop: 12,
    lineHeight: 17,
    textAlign: "center",
  },
  // ---- §11 map ----
  mapBlock: {
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    overflow: "hidden",
  },
  // #4334 F-1 — the caption pill sits top-left: Google's logo and "Map data
  // ©Google" own the bottom corners and must stay visible.
  mapCapPill: {
    position: "absolute",
    left: 12,
    top: 12,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  mapCap: { fontSize: 12, fontWeight: "700" },
});

export default TripOfferingBody;
