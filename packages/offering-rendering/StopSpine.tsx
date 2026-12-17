/**
 * StopSpine — ORCH-1183 [experience-standardize].
 *
 * THE ONE shared itinerary spine for the public experience page, rendered byte-
 * identically on buyer-web + business iOS/Android + consumer iOS/Android.
 * Converges the two forked spines:
 *   • web/business ExperiencePreview.StopSpine — image-only per-stop gallery.
 *   • consumer ConsumerExperienceDetailScreen inline spine — per-stop VIDEO support.
 * This shared spine PRESERVES the consumer's per-stop video (the gallery items carry
 * an explicit "image"|"video" type — the renderer never auto-detects), so no surface
 * regresses to image-only.
 *
 * Experiences are STOP/place-based (NOT day-based like trips → this is a NEW spine,
 * not trip's DayByDay). Each stop renders: a numbered dot (stopOrder+1), the
 * START HERE / THEN / END WITH label (by index), an optional start-time pill, the
 * place name + (privacy-aware) address + authored blurb, and the per-stop media
 * gallery. NEVER a per-stop price (ORCH-1151 — one combined all-in only).
 *
 * Pure-presentational, props-only, NO app-src imports (I-MOR-0827-PACKAGE-ISOLATION).
 */

import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { CountAwareGallery, type CountAwareGalleryItem } from "./CountAwareGallery";
import { Clock, MessageCircle } from "./LucideIcons";
import { StaticMapImage } from "./StaticMapFrame";
import { offeringSurfaceStyles, type ThemePalette } from "./themePalette";
import type { ExperienceOfferingStop } from "./experienceOfferingTypes";
import { experienceStopOffsetLabel } from "./experienceR3";
import { accentFill } from "./themeAccentStyle";
import {
  EXPERIENCE_ADDRESS_SHARED_AFTER_BOOK,
  EXPERIENCE_HOST_SENDS_MEETING_POINT,
  experienceStopGuestLines,
  stopLabelForIndex,
} from "./experienceStopAddress";

/** START HERE / THEN / END WITH from index + count (single owner: experienceStopAddress). */
export { stopLabelForIndex };

/**
 * issue #3281 Round 1 — copy when a stop's street address is withheld.
 * Same sentence family as events ("Address shared after you get tickets").
 * issue #3281 3d — the words now live in experienceStopAddress (one owner);
 * re-exported here for existing importers.
 */
export { EXPERIENCE_ADDRESS_SHARED_AFTER_BOOK };

export interface StopSpineProps {
  stops: ExperienceOfferingStop[];
  palette: ThemePalette;
  surface: ReturnType<typeof offeringSurfaceStyles>;
  /** Resolved bold font family (native bold). */
  fontFamily: string;
  variant: "phone" | "desktop";
  /**
   * Per-stop start-time → display label. The surface owns the device-locale 12h/24h
   * resolution (kept out of the pure package so tests can pin a clock). null → no
   * pill.
   */
  formatStopTime: (startTime: string | null) => string | null;
  /**
   * issue #3281 3d — the static map URL for one stop's small map tile, or null
   * for no tile. The spine asks only for a stop whose setting is "Show address"
   * (exact pin allowed) and that has coordinates: never for a withheld stop.
   * Omitted → no tiles.
   */
  stopMapUrl?: (stop: ExperienceOfferingStop) => string | null;
  /**
   * issue #4921 — a guest taps a stop photo: which stop (index in `stops`) and
   * which photo (index among that stop's IMAGES). Absent ⇒ photos are not
   * pressable, exactly as before.
   */
  onStopImagePress?: (stopIndex: number, imageIndex: number) => void;
  testID?: string;
}

/** issue #3281 3d — the tile's height (design: 96 px, inside the stop card). */
export const STOP_MAP_TILE_HEIGHT = 96;

export const StopSpine: React.FC<StopSpineProps> = ({
  stops,
  palette,
  surface,
  fontFamily,
  variant,
  formatStopTime,
  stopMapUrl,
  onStopImagePress,
  testID,
}) => {
  if (stops.length === 0) return null;
  return (
    <View style={styles.itin} testID={testID}>
      <View style={[styles.itinSpine, { backgroundColor: palette.accentWash }]} />
      {stops.map((stop, idx) => {
        // issue #3281 R3 — an authored wall-clock start wins; otherwise an
        // open-hours stop reads "about N min in" from its offset.
        const timePill =
          formatStopTime(stop.startTime) ??
          experienceStopOffsetLabel(stop.startOffsetMinutes);
        const media: CountAwareGalleryItem[] = stop.media.map((m) => ({
          url: m.url,
          type: m.type,
        }));
        const label = stopLabelForIndex(idx, stops.length);
        // issue #4420 audit — the dot shows the stop's place in the list the
        // guest sees, not the stored stop_order (which can start at 1 or skip
        // after a stop is removed, so the first stop read "2").
        const position = idx + 1;
        const guest = experienceStopGuestLines(stop);
        // issue #3281 3d — a small map for EVERY "Show address" stop; a
        // withheld stop (exactPin false) never asks for one.
        const tileUrl =
          stopMapUrl !== undefined && guest.exactPin && stop.lat !== null && stop.lng !== null
            ? stopMapUrl(stop)
            : null;
        const NoticeIcon =
          guest.notice === EXPERIENCE_HOST_SENDS_MEETING_POINT ? MessageCircle : Clock;
        return (
          <View key={stop.id} style={styles.stop}>
            <View style={[styles.stopDot, accentFill(palette)]}>
              <Text style={[styles.stopDotText, { color: palette.accentText }]}>
                {position}
              </Text>
            </View>
            <View style={[styles.stopCard, surface.card]}>
              <View style={styles.stopHead}>
                <Text style={[styles.stopOrd, { color: palette.accent }]}>{label}</Text>
                {timePill !== null && timePill.length > 0 ? (
                  <Text style={[styles.stopTime, surface.tertiaryText]}>{timePill}</Text>
                ) : null}
              </View>
              {stop.placeName !== null && stop.placeName.trim().length > 0 ? (
                <Text style={[styles.stopTitle, surface.primaryText, { fontFamily }]}>
                  {stop.placeName}
                </Text>
              ) : null}
              {/* issue #3281 3d — the guest's pre-booking lines follow the
                  stop's own setting: street (Show address), or the area and
                  the approved sentence (Share after booking / I'll send it).
                  No area known → the sentence alone (never invented). */}
              {guest.street !== null ? (
                <Text style={[styles.stopAddr, surface.tertiaryText]} numberOfLines={2}>
                  {guest.street}
                </Text>
              ) : null}
              {guest.area !== null ? (
                <Text style={[styles.stopAddr, surface.tertiaryText]} numberOfLines={1}>
                  {guest.area}
                </Text>
              ) : null}
              {guest.notice !== null ? (
                <View style={styles.noticeRow}>
                  <View style={styles.noticeIcon} testID={`stop-spine-notice-icon-${position}`}>
                    <NoticeIcon size={12} color={palette.tertiaryText} />
                  </View>
                  <Text
                    style={[styles.stopAddr, styles.noticeText, surface.tertiaryText]}
                    numberOfLines={2}
                    testID={`stop-spine-notice-${position}`}
                  >
                    {guest.notice}
                  </Text>
                </View>
              ) : null}
              {stop.description !== null && stop.description.trim().length > 0 ? (
                <Text style={[styles.stopBlurb, surface.secondaryText]}>
                  {stop.description}
                </Text>
              ) : null}
              {tileUrl !== null ? (
                <StaticMapImage
                  uri={tileUrl}
                  style={[styles.stopMap, { backgroundColor: palette.accentWash }]}
                  accessibilityLabel={`Map of ${stop.placeName ?? `stop ${position}`}`}
                  testID={`stop-spine-map-${position}`}
                />
              ) : null}
              {media.length > 0 ? (
                <View style={styles.stopGallery}>
                  <CountAwareGallery
                    items={media}
                    palette={palette}
                    variant={variant}
                    accessibilityLabelPrefix={`Stop ${position} media`}
                    onImagePress={
                      onStopImagePress !== undefined
                        ? (imageIndex) => onStopImagePress(idx, imageIndex)
                        : undefined
                    }
                  />
                </View>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  itin: { position: "relative", paddingLeft: 30, marginTop: 4 },
  itinSpine: { position: "absolute", left: 9, top: 6, bottom: 6, width: 2 },
  stop: { position: "relative", paddingBottom: 18 },
  stopDot: {
    position: "absolute",
    left: -30,
    top: 2,
    width: 20,
    height: 20,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  stopDotText: { fontSize: 10, fontWeight: "900" },
  stopCard: { borderRadius: 14, padding: 14 },
  stopHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  stopOrd: {
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  stopTime: { fontSize: 11, fontWeight: "700", letterSpacing: 0.4 },
  stopTitle: { fontSize: 15, fontWeight: "800", marginTop: 4 },
  stopAddr: { fontSize: 12, lineHeight: 17, marginTop: 3 },
  stopBlurb: { fontSize: 13, lineHeight: 20, marginTop: 8 },
  noticeRow: { flexDirection: "row", alignItems: "flex-start", gap: 5, marginTop: 3 },
  noticeIcon: { marginTop: 2 },
  noticeText: { marginTop: 0, flexShrink: 1 },
  stopMap: { marginTop: 10, height: STOP_MAP_TILE_HEIGHT, borderRadius: 10 },
  stopGallery: { marginTop: 12 },
});

export default StopSpine;
