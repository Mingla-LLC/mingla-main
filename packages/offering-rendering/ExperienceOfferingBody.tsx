/**
 * ExperienceOfferingBody — ORCH-1183 [experience-standardize] (final META-ORCH-1166 leg).
 *
 * THE ONE shared, shell-agnostic body for the public EXPERIENCE page
 * (event_type='experience'). Rendered byte-identically on buyer-web + business
 * iOS/Android + consumer iOS/Android. Promotes the two forks — the web/business
 * `FoundationExperiencePreview` (ExperiencePreview.tsx) + the consumer hand-mirrored
 * body (ConsumerExperienceDetailScreen.tsx) — into ONE component. Mirrors
 * ORCH-1174's TripOfferingBody / ORCH-1167's EventOfferingBody / ORCH-1163's
 * RsvpOfferingBody.
 *
 * SHELL-AGNOSTIC (mandatory, gorhom-safe): this is a PURE CONTENT body. It hosts NO
 * scroll root and NO cover host. It returns a plain <View> of sections. It MUST NOT
 * render a ScrollView/BottomSheetScrollView, and NEVER wraps ParallaxCoverShell (the
 * surface owns the shell — re-wrapping re-triggers the ORCH-1016/1043 consumer scroll
 * freeze). Each surface composes its own scroll + parallax-cover scaffold AROUND it:
 *   • buyer-web + business native → inside ParallaxCoverShell (RN ScrollView).
 *   • consumer → inside BaseBottomSheet's gorhom BottomSheetScrollView.
 * The cover is a pinned sibling the surface owns; the floating/docked reserve bar is
 * the shared <TripReserveBar> the surface pins (a single all-in price — NO split,
 * NO installments, NO deposits; experiences are a single all-in charge).
 *
 * Experiences are STOP/place-based (the shared <StopSpine>, NOT trip's DayByDay),
 * carry ONE combined all-in price (ORCH-1151 sums the stops server-side → NEVER a
 * per-stop price), use the canonical 1–4 vibe ids, and a square cover by default
 * (coverAspectRatio={1}, ORCH-1153) — the surface owns the cover/aspect.
 *
 * Pure-presentational, props-only, NO app-src imports (I-MOR-0827-PACKAGE-ISOLATION).
 * All data via `data`/`brand`; all actions via `callbacks`.
 *
 * Section order:
 *   1.  Cover               (surface-pinned sibling — NOT here)
 *   2.  N-stop eyebrow + title (phone only; desktop renders them in the hero)
 *   3.  Meta chips          (location · dates · seats · start-time)
 *   4.  Vibe chips          (canonical intents)
 *   5.  Presented By        (brand cover + name + optional verified tick)
 *   6.  Availability strip  (open-daily hours — surface-injected child)
 *   7.  About               (collapsible)
 *   8.  The itinerary       (shared StopSpine)
 *   9.  Where you'll start  (stop-1 map — lat/lng-gated)
 *   10. Cancellation policy (#3284 — the shared OfferingRefundLadder, immediately
 *                            before the price card: the last content section
 *                            before this page's commitment block. Hidden when the
 *                            experience is ended or cancelled, when the read state
 *                            is unknown, and on a free experience)
 *   11. Price card          (ONE all-in price — phone inline)
 *       [all-in reassurance line — the price card's footnote]
 *       [dockedReserve — always the LAST child]
 *   12. Floating/docked bar (surface-pinned sibling — NOT here; docked passed in)
 *
 * The order is pinned by orch-3284-experience-section-order.mjs
 * (I-3284-CANONICAL-10-SECTION-ORDER).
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
  themeTextAccent,
  type ThemePalette,
} from "./themePalette";
import { ThemeAccentGradientLayer } from "./ThemeAccentFill";
import { type ResolvedTheme } from "./designTokens";
// #3372 — naira shows "₦", not "NGN", whatever the engine or locale (#3341 rule).
import { withCurrencyGlyph } from "./currencyGlyph";
import type { OfferingAddOnsSlot } from "./OfferingAddOnsBlock";
import { priceDecimals, priceFallbackDecimals } from "./priceDecimals";
import { EventCoverMedia } from "./EventCoverMedia";
import { STOP_MAP_TILE_HEIGHT, StopSpine } from "./StopSpine";
import { experienceStopGuestLines } from "./experienceStopAddress";
import {
  BadgeCheck,
  Calendar,
  Clock,
  MapPin,
  Users,
} from "./LucideIcons";
import {
  PresentedByFollowerCount,
  type FollowerCountLabels,
} from "./PresentedByFollowerCount";
// ORCH-1339 — cross-entity social-proof momentum (props-only; glyph cluster).
import { OfferingMomentum } from "./OfferingMomentum";
import { OfferingFactRows } from "./OfferingFactRows";
import { type SocialProofSummary } from "./socialProofTypes";

/**
 * #1708 — every row independently optional, and every VALUE pre-formatted by the
 * surface. The package does no unit conversion and no locale work: a number
 * formatted twice in two places is how "20.9 mi" and "33.6 km" end up on one
 * screen.
 */
export interface RightNowFacts {
  /** e.g. "Partly cloudy, 24°". Absent → no row. */
  readonly weather?: string | null;
  /** e.g. "12 min drive · 4.2 mi". Absent → no row (the web page has no viewer). */
  readonly travel?: string | null;
  /** e.g. "Usually busy". Absent → no row. */
  readonly busyness?: string | null;
  /**
   * TRUE when travel/busyness are computed rather than measured. NOT optional in
   * spirit: traffic was deleted from the place sheet for rendering a computed
   * figure unlabelled beside a real one, and this is the same number under a
   * different roof (Constitution 9).
   */
  readonly estimated?: boolean;
  /**
   * #4347 wave 3 — OPTIONAL wording a surface may supply (the consumer app's
   * "On the night", translated). Absent, the block reads exactly as before:
   * "Right now", Weather / Travel / Busyness and the estimate line — so the
   * public web page, which passes none of these, is unchanged.
   */
  readonly title?: string | null;
  readonly weatherLabel?: string | null;
  readonly travelLabel?: string | null;
  readonly busynessLabel?: string | null;
  /** Replaces the estimate line when present (e.g. "Leave by 5:35pm. …"). */
  readonly footnote?: string | null;
}
import { buildStaticMapUrl } from "./staticMapImage";
import { StaticMapImage } from "./StaticMapFrame";
import {
  experienceAvailabilityBanner as computeAvailabilityBanner,
  type AvailabilityBanner,
} from "./experienceAvailabilityBanner";
import type {
  ExperienceOfferingBrand,
  ExperienceOfferingCallbacks,
  ExperienceOfferingData,
  ExperienceOfferingTicket,
} from "./experienceOfferingTypes";
import {
  experienceOfferingOptions,
  experiencePriceBasisLabel,
} from "./experiencePriceBasis";
// #3284 — section 10: the shared refund ladder.
// #3284 [bundle budget] — the ladder loads in its own chunk (ORCH-1083); never
// import ./OfferingRefundLadder statically here.
import {
  LazyOfferingRefundLadder as OfferingRefundLadder,
  LazySaleAvailabilityText,
} from "./LazyOfferingRefundLadder";
import { accentFill, accentIcon, themeFontFace } from "./themeAccentStyle";

const ABOUT_COLLAPSE_THRESHOLD = 160;

if (
  Platform.OS === "android" &&
  UIManager.setLayoutAnimationEnabledExperimental !== undefined
) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

/**
 * THE ONE canonical experience vibe-id → label map (single owner). Collapses the
 * two forked maps (web ExperiencePreview INTENT_LABEL derived from
 * EXPERIENCE_INTENTS + consumer EXPERIENCE_INTENT_LABEL). The ids mirror the DB
 * CHECK `events_experience_intents_chk` (adventurous/first-date/romantic/group-fun).
 * Unknown ids drop (rule 9 — never render a raw id).
 */
export const EXPERIENCE_VIBE_LABELS: Readonly<Record<string, string>> = {
  adventurous: "Adventurous",
  "first-date": "First Dates",
  romantic: "Romantic",
  "group-fun": "Group Fun",
};

/** Map raw vibe ids → display labels (drops unknown ids). Single owner. */
export function experienceVibeLabels(ids: readonly string[]): string[] {
  return ids
    .map((id) => EXPERIENCE_VIBE_LABELS[id])
    .filter((label): label is string => typeof label === "string");
}

/**
 * ORCH-1186 Fix 1 — THE single adaptive availability banner, computed INSIDE the
 * shared body from the normalized data so EVERY surface (consumer + business/web)
 * shows identical, correct copy. Replaces the misleading "start" pill (soonest
 * occurrence start, wrong for open-daily) + the surface-only open-daily strip + the
 * fixed/single-date "dates" chip. The pure logic lives in the dep-free
 * `experienceAvailabilityBanner.ts` (deno-unit-tested); this thin wrapper adapts
 * the body's `ExperienceOfferingData` into that pure input.
 */
export function experienceAvailabilityBanner(
  data: ExperienceOfferingData,
): AvailabilityBanner | null {
  return computeAvailabilityBanner({
    openDaily: data.openDaily,
    occurrences: data.occurrences,
    timezone: data.timezone,
    bookable: data.bookable,
  });
}

/**
 * ONE combined all-in price label (WYSIWYP). NEVER a per-stop price. Displays the
 * server all-in (priceAllInCents) — never the bare base under an all-in caption
 * (orch-1153-no-bare-base). Free / no-ticket fall through.
 */
/** Format one option's all-in money + unit label (shared by headline + list). */
export function experienceOptionPriceLabel(t: ExperienceOfferingTicket): {
  label: string;
  isFree: boolean;
} {
  if (t.isFree || t.priceCents === 0) return { label: "Free", isFree: true };
  const cents =
    typeof t.saleAllInCents === "number" && t.saleAllInCents > 0
      ? t.saleAllInCents
      : typeof t.priceAllInCents === "number" && t.priceAllInCents > 0
        ? t.priceAllInCents
        : t.priceCents;
  const basisLabel = experiencePriceBasisLabel(t.priceBasis, t.blockMinutes);
  try {
    const money = withCurrencyGlyph(
      new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: t.currency || "USD",
        ...priceDecimals(cents / 100),
      }).format(cents / 100),
      t.currency,
    );
    return { label: `${money} ${basisLabel}`, isFree: false };
  } catch {
    return {
      label: `${(cents / 100).toFixed(priceFallbackDecimals(cents / 100))} ${t.currency} ${basisLabel}`,
      isFree: false,
    };
  }
}

export function experienceOptionListPriceLabel(
  t: ExperienceOfferingTicket,
): string | null {
  if (t.saleAllInCents == null) return null;
  const listCents = t.priceAllInCents ?? t.priceCents;
  if (listCents <= t.saleAllInCents) return null;
  return experienceOptionPriceLabel({
    ...t,
    saleAllInCents: null,
  }).label;
}

/**
 * issue #3281 — the headline price of the whole experience. A paid experience is
 * never "Free" because its first option is free (Kids 0 beside Adult): the same
 * rule as the Host's experienceHostPriceLabel (#4509), over the options a buyer
 * can pick (the readers drop hidden ones).
 *   - no paid option: the first option's label ("Free" for a free experience);
 *   - otherwise the lowest paid option's price, so every paid option equal
 *     shows that price. The caption beside it already reads "From" when there
 *     is more than one option, so the label carries no "From" of its own.
 */
export function experiencePriceLabel(data: ExperienceOfferingData): {
  label: string;
  isFree: boolean;
} {
  const t = data.ticket;
  if (t === null) return { label: "Pricing TBD", isFree: false };
  const paid = experienceOfferingOptions<ExperienceOfferingTicket>(data).filter(
    (option) => !option.isFree && option.priceCents > 0,
  );
  if (paid.length === 0) return experienceOptionPriceLabel(t);
  const shownCents = (option: ExperienceOfferingTicket): number =>
    typeof option.saleAllInCents === "number" && option.saleAllInCents > 0
      ? option.saleAllInCents
      : typeof option.priceAllInCents === "number" && option.priceAllInCents > 0
        ? option.priceAllInCents
        : option.priceCents;
  const lowest = paid.reduce((low, option) =>
    shownCents(option) < shownCents(low) ? option : low,
  );
  return { label: experienceOptionPriceLabel(lowest).label, isFree: false };
}

export interface ExperienceOfferingBodyProps {
  data: ExperienceOfferingData;
  brand: ExperienceOfferingBrand;
  palette: ThemePalette;
  theme: ResolvedTheme;
  callbacks: ExperienceOfferingCallbacks;
  variant: "phone" | "desktop";
  presentedByFollow?: React.ReactNode;
  /** #3682 — server count for the Presented-by card; unavailable stays hidden. */
  presentedByFollowerCount?: number | null;
  presentedByFollowerCountLoading?: boolean;
  presentedByFollowerCountLabels?: FollowerCountLabels;
  /**
   * Per-stop start-time → display label. The surface owns the device-locale 12h/24h
   * resolution (kept out of the pure package). undefined → no per-stop time pill.
   */
  formatStopTime?: (startTime: string | null) => string | null;
  /**
   * The "Open daily (hours)" availability strip — a surface-owned node injected
   * beneath the brand chip (route resolves the hours window). null → omitted.
   */
  availabilityBlock?: React.ReactNode | null;
  /**
   * The sold-out / ended / unavailable banner, a surface-owned node rendered above
   * the body content (after the meta/vibe chips). null → omitted.
   */
  stateBanner?: React.ReactNode | null;
  /**
   * Phone-only docked reserve node (the SAME <TripReserveBar variant="docked"> the
   * surface builds) — rendered as the LAST body child, flush. Desktop uses the
   * surface's sticky-panel reserve control instead.
   */
  dockedReserve?: React.ReactNode;
  /** Reduce-motion-aware collapse animation toggle. */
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
   * Issue #1708 — "RIGHT NOW": weather, travel and busyness for this experience's
   * location. Seth's decision of 2026-08-07, after the routing correction: a
   * business experience keeps its OWN page, and what crosses over from the place
   * sheet is the intelligence.
   *
   * IT IS DATA, NOT A NODE, and it is fetched by the SURFACE. This body is shared
   * with the public web offering page (I-PUBLIC-TRIP-OFFERING-ALL-SURFACE-PARITY),
   * and I-MOR-0827 forbids the package reaching into an app's services. So the
   * app fetches and this renders — which is also what lets each surface supply
   * only what it can honestly know.
   *
   * THE CROSS-SURFACE CONSEQUENCE, STATED RATHER THAN DISCOVERED LATER. Weather
   * needs only coordinates (Open-Meteo: no key, no login) and works everywhere.
   * The travel estimate needs the VIEWER's position, which the web page has never
   * asked for. So web supplies `weather` and `busyness` and omits `travel`, and
   * the row is ABSENT there rather than fabricated. Every row is independently
   * optional for exactly this reason.
   */
  rightNow?: RightNowFacts | null;
  /**
   * issue #4420 — true when the surface prints the title on its cover (the
   * premium ParallaxCoverShell frame). Absent ⇒ false (Explorer).
   */
  identityOnCover?: boolean;
  /**
   * issue #4420 — the inline "Book a time" decide area (date strip, times,
   * people), built by the surface from its shared reservation state. Absent
   * (Explorer, single-date experiences) ⇒ nothing renders.
   */
  reservePicker?: React.ReactNode;
  /** issue #3281 S2 — "Add at checkout:" under the ticket or each option; omitted shows none. */
  addOns?: OfferingAddOnsSlot | null;
  /**
   * issue #3281 — the page lets the buyer set counts and pick add-ons under
   * each option through `addOns` (no time picker to choose from). The option
   * card then shows on desktop too, whatever the options carry.
   */
  pickOnPage?: boolean;
  testID?: string;
}

export const ExperienceOfferingBody: React.FC<ExperienceOfferingBodyProps> = ({
  data,
  brand,
  palette,
  theme,
  callbacks,
  variant,
  // Explicit defaults keep these #3682 props typed even in the repository's
  // known shared-package React-resolution gap (tracked by the delta gate).
  presentedByFollow = undefined as React.ReactNode | undefined,
  presentedByFollowerCount = undefined as number | null | undefined,
  presentedByFollowerCountLoading = false,
  presentedByFollowerCountLabels = undefined as FollowerCountLabels | undefined,
  formatStopTime,
  availabilityBlock = null,
  stateBanner = null,
  dockedReserve,
  reduceMotion = false,
  socialProof = null,
  onSeeWhosGoing,
  // Annotated because this component destructures WITHOUT a props type (a
  // pre-existing shape in this file), so a bare `= null` default infers the
  // parameter as `null` and every field read narrows to `never`.
  rightNow = null as RightNowFacts | null,
  identityOnCover = false,
  reservePicker = undefined as React.ReactNode | undefined,
  addOns = null as OfferingAddOnsSlot | null,
  pickOnPage = false,
  testID,
}) => {
  const surface = offeringSurfaceStyles(palette);
  // issue #1023 — one accent-icon prop set (gradient stroke when themed).
  const accentIconProps = accentIcon(palette);
  const boldFamily = boldFontFamily(theme);
  const boldFace = themeFontFace(boldFamily);
  const isDesktop = variant === "desktop";
  const [aboutCollapsed, setAboutCollapsed] = useState<boolean>(true);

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

  const aboutText = (data.description ?? "").trim();
  const canCollapseAbout = aboutText.length > ABOUT_COLLAPSE_THRESHOLD;
  const aboutCollapsedNow = canCollapseAbout && aboutCollapsed;

  const stopCount = data.stops.length;
  // issue #3281 Round 1 — one stop reads as a whole experience (reachable once
  // Round 2 allows publishing a single stop). Keep the multi-stop eyebrow otherwise.
  const stopEyebrow =
    stopCount === 1
      ? "EXPERIENCE"
      : stopCount > 1
        ? `${stopCount}-stop experience`
        : null;

  const vibeLabels = experienceVibeLabels(data.intents);
  const { label: priceLabel, isFree } = experiencePriceLabel(data);
  const listPriceLabel =
    data.ticket === null ? null : experienceOptionListPriceLabel(data.ticket);
  // #3284 — section 10 gating (design part 1 §3.10). PAID uses the SAME rule as
  // experiencePriceLabel: a missing ticket or a free / zero-priced ticket is not
  // paid. Closed (ended or cancelled) and unknown render nothing.
  // Optional chaining on a required field on purpose: data mapped from a payload
  // cached by an older build must degrade to "unknown", never crash the page.
  const refundState = data.refundPolicyState;
  const refundReadStatus = refundState?.status ?? "unknown";
  const experienceIsPaid =
    data.ticket !== null &&
    !(data.ticket.isFree || data.ticket.priceCents === 0);
  const showRefundTerms =
    data.offeringClosed !== true &&
    experienceIsPaid &&
    (refundReadStatus === "set" || refundReadStatus === "none");
  const refundPolicy =
    refundState?.status === "set" ? refundState.policy : null;
  // ORCH-1186 Fix 1 — the ONE adaptive availability banner (computed in-body so
  // consumer + business/web render identical copy; closes the consumer gap).
  const availability = experienceAvailabilityBanner(data);

  // "Where you'll start" map (rule 9: no placeholder). issue #3281 3d — the
  // exact pin only for a stop whose setting is "Show address", and only the
  // first stop (the title says where the guest STARTS).
  const firstStop = data.stops[0];
  const mapStop =
    firstStop !== undefined &&
    firstStop.lat !== null &&
    firstStop.lng !== null &&
    experienceStopGuestLines(firstStop).exactPin
      ? firstStop
      : undefined;
  const mapUrl =
    mapStop !== undefined && mapStop.lat !== null && mapStop.lng !== null
      ? buildStaticMapUrl({
          lat: mapStop.lat,
          lng: mapStop.lng,
          accentHex: palette.accent,
          height: isDesktop ? 300 : 180,
        })
      : null;

  const resolveStopTime = formatStopTime ?? (() => null);

  // issue #3281 — every option a buyer can pick, each with its add-ons (Fix 6:
  // one option reads that option, never a separate default ticket).
  const offeringOptions = experienceOfferingOptions<ExperienceOfferingTicket>(data);
  const optionRows: React.ReactNode =
    offeringOptions.length > 1 ? (
      <View style={styles.optionsList} testID="experience-body-price-options">
        {offeringOptions.map((opt) => {
          const { label: optLabel } = experienceOptionPriceLabel(opt);
          const optListLabel = experienceOptionListPriceLabel(opt);
          return (
            <React.Fragment key={opt.ticketTypeId}>
              <View style={styles.optionRow}>
                <Text style={[styles.optionName, surface.primaryText]} numberOfLines={1}>
                  {opt.name}
                </Text>
                <View style={styles.optionMoneyPair}>
                  {optListLabel !== null ? (
                    <Text style={[styles.optionListPrice, surface.tertiaryText]}>
                      {optListLabel}
                    </Text>
                  ) : null}
                  <Text style={[styles.optionPrice, surface.secondaryText]}>{optLabel}</Text>
                </View>
              </View>
              {addOns && addOns(opt.ticketTypeId, opt.buyerExtras, opt.currency, palette, { ticketName: opt.name })}
            </React.Fragment>
          );
        })}
      </View>
    ) : offeringOptions.length === 1 && addOns ? (
      addOns(
        offeringOptions[0].ticketTypeId,
        offeringOptions[0].buyerExtras,
        offeringOptions[0].currency,
        palette,
        { ticketName: offeringOptions[0].name },
      )
    ) : null;
  const showDesktopOptionsCard =
    offeringOptions.length > 1 ||
    (addOns !== null && pickOnPage && offeringOptions.length > 0) ||
    (addOns !== null &&
      offeringOptions.some(
        (opt) => Array.isArray(opt.buyerExtras) && opt.buyerExtras.length > 0,
      ));

  return (
    <View testID={testID}>
      {/* (2) N-stop eyebrow + title — phone only (desktop renders them in the hero). */}
      {!isDesktop && !identityOnCover ? (
        <View style={styles.leadBlock} testID="experience-body-title">
          {stopEyebrow !== null ? (
            <Text style={[styles.eyebrowLead, { color: themeTextAccent(palette) }]}>
              {stopEyebrow}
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
        <View testID="experience-body-title" />
      )}

      {/* (3) Meta chips and (4) Vibe chips — issue #4420: the fact rows
          (where you meet · group size) and the quiet vibe tag line replace
          the meta and vibe chips. The
          dates and times live in the availability banner below (ORCH-1186). */}
      {data.cityCountry !== null || data.seatsLabel !== null || vibeLabels.length > 0 ? (
        <View testID="experience-body-meta">
          <OfferingFactRows
            palette={palette}
            theme={theme}
            testID="experience-body-facts"
            facts={[
              { key: "where", icon: "pin", value: data.cityCountry },
              { key: "who", icon: "people", value: data.seatsLabel },
            ]}
            tags={vibeLabels}
          />
          {vibeLabels.length > 0 ? <View testID="experience-body-vibes" /> : null}
        </View>
      ) : null}

      {/* state banner (sold-out / ended / unavailable) — surface-owned. */}
      {stateBanner !== null ? (
        <View testID="experience-body-state-banner">{stateBanner}</View>
      ) : null}

      {/* ORCH-1339 — cross-entity social proof; gates are SERVER-authoritative
          (D2); cluster is GLYPH-only until ORCH-1340. Mounts BETWEEN §4 vibe
          chips and §5 Presented-By, AFTER the state banner (banner stays ABOVE
          momentum; existing anchors unchanged — the 1183 order gate stays
          green). null payload → nothing renders (honest absence). */}
      {socialProof ? (
        <OfferingMomentum
          palette={palette}
          theme={theme}
          socialProof={socialProof}
          onSeeWhosGoing={onSeeWhosGoing}
          testID="orch-1339-momentum-experience"
        />
      ) : null}

      {/* (5) Presented By. */}
      <View style={styles.section} testID="experience-body-presented-by">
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
                  <ThemeAccentGradientLayer
                    theme={theme}
                    palette={palette}
                    borderRadius={999}
                  />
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
                testID="experience-presented-by-follower-count"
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

      {/* (6) Adaptive availability banner (ORCH-1186 Fix 1) — computed in-body from
          the normalized data so EVERY surface shows identical, correct copy. The
          surface-injected `availabilityBlock` is honored as a legacy override only
          if a surface still passes one (default null → the computed banner wins). */}
      {availabilityBlock !== null ? (
        <View testID="experience-body-availability">{availabilityBlock}</View>
      ) : availability !== null ? (
        <View
          style={[
            styles.availability,
            {
              backgroundColor: palette.accentWash,
              borderColor: palette.panelBorder,
            },
          ]}
          testID="experience-body-availability"
        >
          <Clock size={18} {...accentIconProps} />
          <View style={styles.availabilityTextCol}>
            <Text
              style={[
                styles.availabilityWhen,
                surface.primaryText,
                boldFace,
              ]}
            >
              {availability.primary}
            </Text>
            {availability.sub !== null ? (
              <Text
                style={[
                  styles.availabilitySub,
                  { color: palette.tertiaryText },
                ]}
              >
                {availability.sub}
              </Text>
            ) : null}
          </View>
        </View>
      ) : null}

      {/* (6a) issue #4420 — Book a time: the inline decide area, right under
          the availability line so the hours and the choice read together. */}
      {reservePicker !== undefined && reservePicker !== null ? (
        <View testID="experience-body-book-a-time">{reservePicker}</View>
      ) : null}

      {/*
        (6b) RIGHT NOW — #1708. Weather, travel and busyness for this location.

        Placed BEFORE About for the same reason it sits high on the place sheet:
        it answers "is it worth leaving the house", which is a decision the
        reader makes before they read the prose, not after.

        Every row is `rule 9` gated independently — see `RightNowFacts`. A
        surface that can honestly supply one row and not another supplies one row.
      */}
      {rightNow &&
      (rightNow.weather || rightNow.travel || rightNow.busyness) ? (
        <View style={styles.section} testID="experience-body-right-now">
          <Text
            style={[
              styles.secTitle,
              surface.primaryText,
              boldFace,
            ]}
          >
            {rightNow.title || "Right now"}
          </Text>
          {rightNow.weather ? (
            <View style={styles.rightNowRow}>
              <Text style={[styles.rightNowLabel, surface.secondaryText]}>
                {rightNow.weatherLabel || "Weather"}
              </Text>
              <Text style={[styles.rightNowValue, surface.primaryText]}>
                {rightNow.weather}
              </Text>
            </View>
          ) : null}
          {rightNow.travel ? (
            <View style={styles.rightNowRow}>
              <Text style={[styles.rightNowLabel, surface.secondaryText]}>
                {rightNow.travelLabel || "Travel"}
              </Text>
              <Text style={[styles.rightNowValue, surface.primaryText]}>
                {rightNow.travel}
              </Text>
            </View>
          ) : null}
          {rightNow.busyness ? (
            <View style={styles.rightNowRow}>
              <Text style={[styles.rightNowLabel, surface.secondaryText]}>
                {rightNow.busynessLabel || "Busyness"}
              </Text>
              <Text style={[styles.rightNowValue, surface.primaryText]}>
                {rightNow.busyness}
              </Text>
            </View>
          ) : null}
          {rightNow.footnote ? (
            <Text style={[styles.rightNowEstimated, surface.secondaryText]}>
              {rightNow.footnote}
            </Text>
          ) : null}
          {rightNow.estimated ? (rightNow.footnote ? null : (
            <Text style={[styles.rightNowEstimated, surface.secondaryText]}>
              Estimated from distance and typical patterns
            </Text>
          )) : null}
        </View>
      ) : null}

      {/* (7) About — collapsible (rule 9: only when present). */}
      {aboutText.length > 0 ? (
        <View style={styles.section} testID="experience-body-about">
          <Text
            style={[
              styles.secTitle,
              surface.primaryText,
              boldFace,
            ]}
          >
            About this experience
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

      {/* (8) The itinerary — shared StopSpine (REAL authored stops, rule 9).
          Visible title is "What you'll do" for a one-stop experience (#3281);
          the "(8) The itinerary" comment is the section-order gate anchor. */}
      {data.stops.length > 0 ? (
        <View style={styles.section} testID="experience-body-itinerary">
          <Text
            style={[
              styles.secTitle,
              surface.primaryText,
              boldFace,
            ]}
          >
            {stopCount === 1 ? "What you'll do" : "The itinerary"}
          </Text>
          <StopSpine
            stops={data.stops}
            palette={palette}
            surface={surface}
            fontFamily={boldFamily}
            variant={variant}
            formatStopTime={resolveStopTime}
            stopMapUrl={(stop) =>
              buildStaticMapUrl({
                lat: stop.lat,
                lng: stop.lng,
                accentHex: palette.accent,
                height: STOP_MAP_TILE_HEIGHT,
              })
            }
          />
        </View>
      ) : null}

      {/* (9) Where you'll start — stop-1 map (only when lat/lng present, rule 9). */}
      {mapStop !== undefined && mapUrl !== null ? (
        <View style={styles.section} testID="experience-body-map">
          <Text
            style={[
              styles.secTitle,
              surface.primaryText,
              boldFace,
            ]}
          >
            Where you&rsquo;ll start
          </Text>
          <StaticMapImage
            uri={mapUrl}
            style={[
              styles.mapBlock,
              surface.card,
              { height: isDesktop ? 300 : 180 },
            ]}
            accessibilityLabel={`Map of ${mapStop.placeName ?? "the first stop"}`}
            testID="experience-body-map"
          >
            {/* #4334 N-6 — one pin only: Google's marker (drawn by the proxy). */}
            {mapStop.placeName !== null ? (
              <View
                style={[styles.mapCapPill, { backgroundColor: palette.page }]}
              >
                <Text style={[styles.mapCap, surface.primaryText]}>
                  {mapStop.placeName}
                </Text>
              </View>
            ) : null}
          </StaticMapImage>
        </View>
      ) : null}

      {/* (10) Cancellation policy — shared OfferingRefundLadder (renders its own
          heading). #3284: immediately before the price card, never between the
          price and its footnote. The wrapper always mounts as the section-order
          gate anchor and has zero height when hidden. */}
      <View testID="experience-body-cancellation">
        {showRefundTerms ? (
          <OfferingRefundLadder
            policy={refundPolicy}
            offeringType="experience"
            isPaid={experienceIsPaid}
            hostName={brand.name}
            palette={palette}
            surface={surface}
            fontFamily={boldFamily}
            testID="experience-body-cancellation-ladder"
          />
        ) : null}
      </View>

      {/* (11) Price card — ONE combined all-in price (phone inline; desktop in panel).
          issue #3281 R2: when options.length > 1, list each option with its unit. */}
      {!isDesktop && data.ticket !== null ? (
        <View
          style={[styles.pricingCard, surface.card]}
          testID="experience-body-price-card"
        >
          <View style={styles.pricingHeadline}>
            <Text style={[styles.pricingLabel, surface.secondaryText]}>
              {isFree
                ? "Price"
                : experienceOfferingOptions(data).length > 1 ||
                    data.openDaily ||
                    data.occurrences.length > 1
                  ? "From"
                  : "Price"}
            </Text>
            <View style={styles.pricingMoneyPair}>
              {listPriceLabel !== null ? (
                <Text style={[styles.pricingListPrice, surface.tertiaryText]}>
                  {listPriceLabel}
                </Text>
              ) : null}
              <Text style={[styles.pricingPrice, surface.primaryText]}>
                {priceLabel}
              </Text>
            </View>
          </View>
          <LazySaleAvailabilityText
            active={listPriceLabel !== null}
            remaining={data.ticket?.saleRemaining}
            endsAt={data.ticket?.saleEndsAt}
            timezone={data.timezone}
            style={[styles.saleAvailability, { color: themeTextAccent(palette) }]}
          />
          {optionRows}
        </View>
      ) : null}

      {/* issue #3281 — desktop has no price card (the reserve panel prices it),
          so every option and the add-ons it comes with get their own card.
          Before this, a desktop buyer never saw an add-on at all. */}
      {isDesktop && showDesktopOptionsCard ? (
        <View
          style={[styles.pricingCard, surface.card]}
          testID="experience-body-options-card"
        >
          {optionRows}
        </View>
      ) : null}

      <Text style={[styles.reassure, { color: palette.tertiaryText }]}>
        All-in price — taxes and fees included.
      </Text>

      {/* The phone-only DOCKED reserve CTA — the SAME shared bar the surface builds,
          rendered as the LAST body child (flush, no void). */}
      {!isDesktop && dockedReserve !== undefined ? dockedReserve : null}
    </View>
  );
};

// ---- meta chip ----

const styles = StyleSheet.create({
  // #1708 — Right now. Label/value rows in the body's existing register; no new
  // colour, no accent, no icon badge. It is a fact list, not a feature.
  rightNowRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingVertical: 7,
  },
  rightNowLabel: { flex: 0, width: 84, fontSize: 13, lineHeight: 19 },
  rightNowValue: { flex: 1, fontSize: 14, fontWeight: "500", lineHeight: 19 },
  rightNowEstimated: { fontSize: 12.5, lineHeight: 18, marginTop: 4 },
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
  // ---- meta chips ----
  metaChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 8,
    maxWidth: "100%",
  },
  metaChipText: { fontSize: 13, fontWeight: "600", flexShrink: 1 },
  // ---- vibe chips ----
  // ---- availability banner (ORCH-1186 Fix 1) ----
  availability: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginTop: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  availabilityTextCol: { flexShrink: 1 },
  availabilityWhen: { fontSize: 15, fontWeight: "800" },
  availabilitySub: { fontSize: 12, marginTop: 2 },
  // ---- sections ----
  // issue #4420 — the premium rhythm: sections 34pt apart, headings in the
  // host's display face at 26pt (OfferingSectionTitle's metrics).
  section: { marginTop: 34 },
  secTitle: {
    fontSize: 26,
    fontWeight: "700",
    letterSpacing: -0.3,
    marginBottom: 14,
  },
  about: { fontSize: 15.5, lineHeight: 25 },
  aboutToggleRow: { flexDirection: "row", alignItems: "center", minHeight: 44 },
  aboutToggle: { fontSize: 14, fontWeight: "700" },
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
  // ---- map ----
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
  // ---- price card ----
  pricingCard: {
    marginTop: 24,
    padding: 18,
    borderRadius: 18,
    gap: 12,
  },
  pricingHeadline: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 12,
  },
  pricingLabel: { fontSize: 13 },
  pricingMoneyPair: { alignItems: "flex-end", gap: 2 },
  pricingListPrice: { fontSize: 13, textDecorationLine: "line-through" },
  saleAvailability: { fontSize: 12, fontWeight: "700", marginTop: 4 },
  // #3859 — system font guarantees currency-glyph coverage; host faces remain
  // on identity and headings, never on money where a fallback glyph can collide.
  pricingPrice: {
    fontSize: 24,
    fontWeight: "900",
    fontVariant: ["tabular-nums"],
  },
  optionsList: { gap: 8, marginTop: 4 },
  optionRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 12,
  },
  optionName: { flex: 1, fontSize: 14, fontWeight: "700" },
  optionMoneyPair: { alignItems: "flex-end", gap: 2 },
  optionListPrice: { fontSize: 11, textDecorationLine: "line-through" },
  optionPrice: {
    fontSize: 13,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  reassure: { fontSize: 12, marginTop: 20, lineHeight: 17 },
});

export default ExperienceOfferingBody;
