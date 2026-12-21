/**
 * DETAILS — the practical section, for a place AND for a plan. Issue #1605 wave 4.
 *
 * ---------------------------------------------------------------------------
 * THE SPLIT THIS FILE ENDS
 *
 * This component has ALWAYS accepted `openingHours` and `website` and has NEVER
 * rendered either. The hours table rendered inside `ActionButtons`, under an
 * orange-tinted "Opening Hours" card, next to the Save and Schedule buttons; the
 * website rendered as a full-width #1f2937 "Policies & Reservations" slab in the
 * same component. Hours are a practical detail and a website is a link, so both
 * live here now, and the props stop being a lie.
 *
 * ---------------------------------------------------------------------------
 * A PLAN HAS NO ADDRESS, NO HOURS, NO PHONE AND NO WEBSITE
 *
 * Its STOPS do. So a plan's Details carries exactly two rows, both of which are
 * true statements about the plan itself:
 *
 *     Starts at   the first stop's address
 *     Ends near   the last stop's address, ONLY when it differs from the first
 *
 * Promoting the first stop's phone number to be "the plan's phone" is a lie
 * about what the number reaches, and Constitution 9 forbids it more cheaply than
 * any argument would. There is also no derived "best window": intersecting the
 * stops' opening hours produces a true sentence that is nonetheless wrong,
 * because it ignores the travel time between them.
 *
 * ---------------------------------------------------------------------------
 * NOTHING IS FAKED AND NOTHING IS GREYED OUT
 *
 * A place with no website and no phone renders Address and Hours and stops. No
 * em-dash, no "Not available", no disabled row. If it has no address and no
 * hours either, the section does not render AT ALL — and the rule above it goes
 * with it, because a rule with nothing under it is a rule to nowhere.
 */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { extractWeekdayText } from "../../utils/openingHoursUtils";
import { normalizeWebsiteUrl } from "../../utils/normalizeWebsiteUrl";
import { getUserLocale } from "../../utils/localeUtils";
import { useIsPlaceOpen } from "../../hooks/useIsPlaceOpen";
// #1703 — relative, like every other card-identity import in this tree: the CI
// guards import it under plain `node --test` with no `npm install`.
import { dialablePhone } from "../../../../packages/card-identity/phone.mjs";
import { FactRow, LinkRow, Section, present } from "./SpineParts";
import { SPINE } from "./spineTokens";
// issue #2468 — the ONE host effect that opens a maps deep link.
import { openPlaceDirections } from "./placeDirections";
import { useOpenInMaps, type OpenInMaps } from "../../hooks/useOpenInMaps";

export type PracticalOpeningHours =
  | string
  | { open_now?: boolean; weekday_text?: string[] }
  | {
      openNow?: boolean;
      periods?: unknown[];
      nextOpenTime?: string;
      nextCloseTime?: string;
      weekdayDescriptions?: string[];
    }
  | { lines?: string[] }
  | Record<string, string>
  | string[]
  | null;

interface PracticalDetailsSectionProps {
  address?: string;
  openingHours?: PracticalOpeningHours;
  phone?: string;
  /**
   * #1703 — ISO-3166-1 alpha-2, from `place_pool.country_code`. Optional and
   * honestly absent: without it the number is dialled exactly as it is today,
   * which is correct inside its own country and no worse anywhere else.
   */
  countryCode?: string | null;
  website?: string;
  /**
   * The venue's UTC offset. WITHOUT IT THE OPEN/CLOSED BADGE DOES NOT RENDER.
   *
   * `isPlaceOpenAt` shifts to venue-local time only when the offset is non-null
   * and otherwise falls back to the DEVICE clock, so a London user reading a
   * Lagos venue's hours got a badge computed against London time. A wrong badge
   * is worse than no badge: hiding it makes the missing input visible instead of
   * silently wrong. That is Constitution 9 applied to a derived value.
   */
  utcOffsetMinutes?: number | null;
  /** A plan's two rows. When present, the single-place rows are not rendered. */
  plan?: { startsAt?: string | null; endsNear?: string | null };
  /** Surfaces a failed `Linking` attempt instead of swallowing it (Constitution 3). */
  onLinkUnavailable: (what: string) => void;
  /**
   * #4347 wave 2 — the place's own coordinates. When present, the address row's
   * directions anchor on them (the address is only the label).
   */
  coordinates?: { lat: number; lng: number } | null;
}

export default function PracticalDetailsSection({
  address,
  openingHours,
  phone,
  countryCode,
  website,
  utcOffsetMinutes,
  plan,
  onLinkUnavailable,
  coordinates = null,
}: PracticalDetailsSectionProps): React.ReactElement | null {
  const { t } = useTranslation(["expanded_details", "cards", "common"]);
  const [showWeek, setShowWeek] = React.useState(false);
  // #4969 — iPhone asks Apple Maps or Google Maps (the shared chooser).
  const openInMaps = useOpenInMaps();

  // Hooks run unconditionally, above every early return.
  /*
    #1605 P1-5 — THE OFFSET DECIDES, NOT THE RETURN VALUE.

    The prop's docblock above has always promised "WITHOUT IT THE OPEN/CLOSED
    BADGE DOES NOT RENDER", and the render gate below was `isOpen !== null`,
    which does not deliver that promise: `isPlaceOpenAt` returns `null` only
    when the HOURS are missing, and falls back to the DEVICE clock (returning a
    confident boolean) when the OFFSET is missing. So the badge rendered
    everywhere the hours existed, computed against whatever clock the phone
    happened to be on. The gate now reads the offset itself.
  */
  const isOpenComputed = useIsPlaceOpen(openingHours ?? null, utcOffsetMinutes ?? null);
  const isOpen = utcOffsetMinutes != null ? isOpenComputed : null;
  const weekdayLines = React.useMemo(
    () => extractWeekdayText(openingHours ?? null) ?? [],
    [openingHours],
  );
  const todayName = React.useMemo(
    () => new Date().toLocaleDateString(getUserLocale(), { weekday: "long" }),
    [],
  );
  const todayLine = React.useMemo(
    () => weekdayLines.find((line) => line.startsWith(todayName)) ?? null,
    [weekdayLines, todayName],
  );

  const normalizedWebsite = normalizeWebsiteUrl(website);
  // #1703 — resolved once and read by both the row and the presence guard, so
  // the row cannot render for a number the link cannot be built from.
  const dialable = React.useMemo(
    () => (present(phone) ? dialablePhone(phone, countryCode ?? null) : null),
    [phone, countryCode],
  );
  const heading = t("expanded_details:action_buttons.details_heading", {
    defaultValue: "Details",
  });

  // ── A PLAN ────────────────────────────────────────────────────────────────
  if (plan) {
    const startsAt = present(plan.startsAt) ? plan.startsAt : null;
    // Rendered ONLY when it differs from the first — "Ends near" repeating the
    // start is not a second fact, it is the same fact twice.
    const endsNear =
      present(plan.endsNear) && plan.endsNear !== startsAt ? plan.endsNear : null;
    if (startsAt === null && endsNear === null) return null;

    return (
      <Section title={heading}>
        <FactRow
          first
          label={t("cards:expanded.starts_at", { defaultValue: "Starts at" })}
          value={startsAt}
          trailingIcon="open-outline"
          onPress={startsAt === null ? undefined : () => openMaps(openInMaps, startsAt, onLinkUnavailable, t, null)}
        />
        <FactRow
          first={startsAt === null}
          label={t("cards:expanded.ends_near", { defaultValue: "Ends near" })}
          value={endsNear}
          trailingIcon="open-outline"
          onPress={endsNear === null ? undefined : () => openMaps(openInMaps, endsNear, onLinkUnavailable, t, null)}
        />
      </Section>
    );
  }

  // ── A SINGLE PLACE ────────────────────────────────────────────────────────
  const hasAnything =
    present(address) || dialable !== null || weekdayLines.length > 0 || normalizedWebsite !== null;
  if (!hasAnything) return null;

  return (
    <Section title={heading}>
      <FactRow
        first
        label={t("expanded_details:action_buttons.address", { defaultValue: "Address" })}
        value={present(address) ? address : null}
        trailingIcon="open-outline"
        onPress={present(address) ? () => openMaps(openInMaps, address, onLinkUnavailable, t, coordinates) : undefined}
      />

      {weekdayLines.length > 0 ? (
        <View style={styles.hours}>
          <View style={styles.hoursHeader}>
            <Text style={styles.factLabel} numberOfLines={1}>
              {t("expanded_details:action_buttons.opening_hours")}
            </Text>
            <View style={styles.hoursBody}>
              {/* #1700 — no clamp; see SpineParts.FactRow. */}
              <Text style={styles.factValue}>
                {todayLine ?? weekdayLines[0]}
              </Text>
              {/*
                The badge renders IFF the offset is known. See the prop's
                docblock: five of six producers dropped it, so the badge was
                computed against the DEVICE clock almost everywhere.
              */}
              {isOpen !== null ? (
                <View style={[styles.badge, isOpen ? styles.badgeOpen : styles.badgeClosed]}>
                  <Text
                    style={[
                      styles.badgeText,
                      isOpen ? styles.badgeTextOpen : styles.badgeTextClosed,
                    ]}
                  >
                    {isOpen
                      ? t("expanded_details:action_buttons.open_now")
                      : t("expanded_details:action_buttons.closed")}
                  </Text>
                </View>
              ) : null}
            </View>
          </View>

          {showWeek
            ? weekdayLines.map((line) => {
                const isToday = line.startsWith(todayName);
                return (
                  <View key={line} style={styles.weekRow}>
                    {isToday ? <View style={styles.todayMarker} /> : <View style={styles.todaySpacer} />}
                    <Text
                      style={[styles.weekLine, isToday ? styles.weekLineToday : null]}
                      numberOfLines={1}
                    >
                      {line}
                    </Text>
                  </View>
                );
              })
            : null}

          {weekdayLines.length > 1 ? (
            <Pressable
              onPress={() => setShowWeek((v) => !v)}
              style={styles.showWeek}
              accessibilityRole="button"
              accessibilityState={{ expanded: showWeek }}
              accessibilityLabel={
                showWeek
                  ? t("expanded_details:action_buttons.show_less")
                  : t("expanded_details:action_buttons.show_all_hours")
              }
            >
              <Text style={styles.link}>
                {showWeek
                  ? t("expanded_details:action_buttons.show_less")
                  : t("expanded_details:action_buttons.show_all_hours")}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {/*
        #1703 — THE NUMBER NOW DIALS FROM OUTSIDE ITS OWN COUNTRY.

        This row used to build `tel:${phone.replace(/[^0-9+]/g, "")}` — the local
        digits, with the punctuation stripped. Every one of the 32,332 numbers we
        store is in LOCAL format and not one is international, so that url only
        connected while the caller stood in that country. Tapping a London pub
        from the United States dialled a US number that does not exist.

        `dialablePhone` composes the country code and drops the trunk prefix, and
        REFUSES rather than guesses: given a country it has no plan for, or digits
        that do not fit that country's plan, it returns the number unchanged and
        the row behaves exactly as it did before. A fabricated prefix would dial
        a stranger.
      */}
      <LinkRow
        label={t("expanded_details:action_buttons.phone", { defaultValue: "Phone" })}
        value={dialable === null ? null : dialable.display}
        url={dialable === null ? null : `tel:${dialable.tel}`}
        trailingIcon="call-outline"
        onUnavailable={() =>
          onLinkUnavailable(t("expanded_details:action_buttons.phone", { defaultValue: "Phone" }))
        }
      />

      {/*
        THIS ROW IS WHERE "POLICIES & RESERVATIONS" WENT. It was a full-width
        #1f2937 slab gated on `!!card.website` whose handler bailed when
        `normalizeWebsiteUrl` returned null — a visible dead button on any
        non-normalizable website. Gating on the NORMALIZED url is the fix: no
        url, no row.
      */}
      <LinkRow
        label={t("expanded_details:action_buttons.website", { defaultValue: "Website" })}
        value={normalizedWebsite === null ? null : displayHost(normalizedWebsite)}
        url={normalizedWebsite}
        trailingIcon="open-outline"
        onUnavailable={() =>
          onLinkUnavailable(
            t("expanded_details:action_buttons.website", { defaultValue: "Website" }),
          )
        }
      />
    </Section>
  );
}

/** `https://www.bar.com/menu` -> `bar.com`. A URL is not a label. */
function displayHost(url: string): string {
  const match = /^https?:\/\/(?:www\.)?([^/?#]+)/i.exec(url);
  return match ? match[1] : url;
}

function openMaps(
  openInMaps: OpenInMaps,
  address: string,
  onUnavailable: (what: string) => void,
  t: (key: string, opts?: Record<string, unknown>) => string,
  coordinates: { lat: number; lng: number } | null,
): void {
  /*
    #4347 wave 2 — through the sheet's ONE directions helper
    (`openPlaceDirections`), which anchors on the place's COORDINATES when the
    card carries them (the address is then only the label) and keeps the honest
    text path when it does not (a plan's start / end rows hold no coordinate).
    The ORCH-1148 / #1605 canOpenURL pre-flight and the failure toast are
    preserved: `preflight: true` + `onUnavailable`.
  */
  openPlaceDirections(
    openInMaps,
    { lat: coordinates?.lat ?? null, lng: coordinates?.lng ?? null, label: address },
    {
      preflight: true,
      onUnavailable: () =>
        onUnavailable(
          t("expanded_details:action_buttons.address", {
            defaultValue: "Address",
          }),
        ),
    },
  );
}

const styles = StyleSheet.create({
  hours: { borderTopWidth: 1, borderTopColor: SPINE.rule },
  hoursHeader: {
    minHeight: SPINE.factRowMinHeight,
    flexDirection: "row",
    // #1700 — see SpineParts.factRow.
    alignItems: "flex-start",
    gap: 12,
    paddingHorizontal: SPINE.gutter,
    paddingVertical: 10,
  },
  hoursBody: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  factLabel: {
    fontSize: SPINE.factLabelSize,
    fontWeight: "500",
    color: SPINE.factLabel,
    width: 118,
  },
  factValue: { fontSize: SPINE.factValueSize, fontWeight: "500", color: SPINE.factValue },
  badge: { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
  // 8.30:1 and 8.20:1. The shipped pair measured 2.20:1 and 3.09:1 — a green on
  // its own 0.15 tint is a tint on a tint, and it failed AA outright.
  badgeOpen: { backgroundColor: SPINE.openFill },
  badgeClosed: { backgroundColor: SPINE.closedFill },
  badgeText: { fontSize: 11, fontWeight: "600" },
  badgeTextOpen: { color: SPINE.openText },
  badgeTextClosed: { color: SPINE.closedText },
  weekRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: SPINE.gutter,
    paddingVertical: 3,
  },
  // Today is marked by a 3x16 bar AND a 600 weight — never by colour alone.
  todayMarker: { width: 3, height: 16, borderRadius: 2, backgroundColor: SPINE.link },
  todaySpacer: { width: 3, height: 16 },
  weekLine: { fontSize: 13, lineHeight: 20, color: SPINE.prose, flex: 1 },
  weekLineToday: { fontWeight: "600", color: SPINE.link },
  showWeek: {
    minHeight: SPINE.factRowMinHeight,
    justifyContent: "center",
    paddingHorizontal: SPINE.gutter,
  },
  link: { fontSize: 14, fontWeight: "600", color: SPINE.link },
});
