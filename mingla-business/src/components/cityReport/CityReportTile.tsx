/**
 * #5023 — the City report tile. Event, RSVP and experience pages show the night (or the busiest
 * date) with "The evening" curve; the venue overview leads with the week.
 *
 * It renders nothing until the first answer, and nothing at all when the server says `off` or
 * `online`, or when there is no location to look around. A failed read says so and offers a retry.
 */
import React, { useMemo } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { radius, space, type } from "../../constants/designSystem";
import type { HostTheme } from "../../hooks/useHostTheme";
import { useCityReport } from "../../hooks/useCityReport";
import { CityReportNotAllowedError } from "../../services/cityReportService";
import type { CityReport, CityReportDate } from "../../types/cityReport";
import {
  busiestDate,
  checkedLine,
  countedItems,
  curveInWords,
  datelessCopy,
  partFor,
  shortDate,
  summariseDates,
  tileCopy,
  weekHeadline,
} from "../../utils/cityReport";
import { cityReportHref } from "../../utils/cityReportLinks";
import type { CityReportKind } from "../../utils/cityReportRoute";
import { Icon } from "../ui/Icon";
import { CityReportCurve } from "./CityReportCurve";
import { CityGlyph, ReportButton } from "./cityReportParts";
import { cityReportPalette, useCityReportTheme } from "./cityReportTheme";

export interface CityReportTileProps {
  kind: CityReportKind;
  /** The server id of the event, RSVP, experience or venue. */
  id: string;
  brandId: string;
}

type Face = {
  title: string;
  sub: string;
  date: CityReportDate | null;
  selfTime: string | null;
  view: "night" | "dates";
};

/** What the tile says. Null = nothing to show. */
export const tileFace = (report: CityReport, kind: CityReportKind, nowMs: number): Face | null => {
  if (report.state === "off" || report.state === "online" || report.state === "no_location") return null;
  const dateless = datelessCopy(report);
  if (dateless !== null) {
    return { title: dateless.title, sub: dateless.body ?? "", date: null, selfTime: null, view: "night" };
  }
  if (kind === "venue") {
    const week = weekHeadline(report);
    return { title: week.title, sub: week.sub, date: null, selfTime: null, view: "night" };
  }
  if (report.dates.length === 0) return null;
  const rows = summariseDates(report, report.self);
  const top = report.dates.length > 1 && report.state !== "over" && report.state !== "first_scan" ? busiestDate(rows) : null;
  const date = top?.date ?? report.dates[0];
  const copy = tileCopy(report, date, report.self, nowMs);
  return {
    title: top === null ? copy.title : `${shortDate(date.date)} is your busiest date`,
    sub: copy.sub,
    date,
    selfTime: date.startTime ?? report.self?.startTime ?? null,
    view: report.dates.length > 1 ? "dates" : "night",
  };
};

export const CityReportTile: React.FC<CityReportTileProps> = ({ kind, id, brandId }) => {
  const theme = useCityReportTheme();
  const palette = useMemo(() => cityReportPalette(theme), [theme]);
  const router = useRouter();
  const request = useMemo(
    () => ({
      brandId,
      offeringId: kind === "venue" ? null : id,
      venueId: kind === "venue" ? id : null,
      place: null,
      dates: null,
    }),
    [brandId, id, kind],
  );
  const query = useCityReport(request);
  const report = query.data;

  if (report === undefined) {
    if (!query.isError || query.error instanceof CityReportNotAllowedError) return null;
    return (
      <View style={[styles.tile, styles.padded, tileColours(theme)]} testID="city-report-tile-error">
        <TileTop theme={theme} />
        <Text style={[styles.sub, { color: theme.text2 }]}>We could not load your City report.</Text>
        <ReportButton
          theme={theme}
          palette={palette}
          label="Try again"
          busy={query.isFetching}
          onPress={() => void query.refetch()}
          testID="city-report-tile-retry"
        />
      </View>
    );
  }

  const face = tileFace(report, kind, Date.now());
  if (face === null) return null;
  const items =
    face.date === null ? [] : countedItems(face.date, partFor(face.selfTime));
  const open = (): void => {
    router.push(cityReportHref({ kind, id, brandId, view: face.view }) as never);
  };
  return (
    <Pressable
      onPress={open}
      accessibilityRole="button"
      accessibilityLabel={`City report. ${face.title}. ${face.sub}${
        face.date === null ? "" : ` ${curveInWords(items, face.selfTime)}`
      }`}
      accessibilityHint="Opens the full report"
      style={({ pressed }) => [styles.tile, tileColours(theme), pressed ? styles.pressed : null]}
      testID="city-report-tile"
    >
      {kind === "venue" ? (
        <View style={styles.padded}>
          <View style={styles.venueTop}>
            <View style={[styles.well, { backgroundColor: palette.well }]}>
              <CityGlyph color={theme.text1} />
            </View>
            <View style={styles.grow}>
              <Text style={[styles.venueName, { color: theme.text1 }]}>City report</Text>
              <Text style={[styles.sub, { color: theme.text2 }]}>{checkedLine(report, Date.now())}</Text>
            </View>
            <Icon name="chevR" size={18} color={theme.text3} />
          </View>
          <Text style={[styles.say, { color: theme.text1 }]}>{face.title}</Text>
          <Text style={[styles.sub, { color: theme.text2 }]}>{face.sub}</Text>
        </View>
      ) : (
        <>
          <View style={[styles.padded, styles.noBottom]}>
            <TileTop theme={theme} chevron />
            <Text style={[styles.say, { color: theme.text1 }]}>{face.title}</Text>
            <Text style={[styles.sub, { color: theme.text2 }]}>{face.sub}</Text>
          </View>
          {face.date === null ? (
            <View style={styles.noCurve} />
          ) : (
            <View style={styles.curve}>
              <CityReportCurve items={items} selfTime={face.selfTime} theme={theme} palette={palette} />
            </View>
          )}
        </>
      )}
    </Pressable>
  );
};

const tileColours = (theme: HostTheme): { backgroundColor: string; borderColor: string } => ({
  backgroundColor: theme.field,
  borderColor: theme.line,
});

const TileTop: React.FC<{ theme: HostTheme; chevron?: boolean }> = ({ theme, chevron = false }) => (
  <View style={styles.top}>
    <CityGlyph color={theme.text2} />
    <Text style={[styles.topText, { color: theme.text2 }]}>City report</Text>
    {chevron ? <Icon name="chevR" size={18} color={theme.text3} /> : null}
  </View>
);

const styles = StyleSheet.create({
  tile: { borderRadius: radius.md, borderWidth: 1, overflow: "hidden", width: "100%" },
  padded: { padding: space[4], gap: space[1] },
  noBottom: { paddingBottom: 0 },
  pressed: { opacity: 0.85 },
  top: { flexDirection: "row", alignItems: "center", gap: space[2] },
  topText: { ...type.caption, flex: 1 },
  // Balanced on the web so a headline never leaves one lonely word on its last line.
  say: {
    ...type.h1,
    fontWeight: "700",
    marginTop: space[2],
    ...(Platform.OS === "web" ? ({ textWrap: "balance" } as object) : null),
  },
  sub: { ...type.small, ...(Platform.OS === "web" ? ({ textWrap: "pretty" } as object) : null) },
  curve: { marginTop: space[3], paddingBottom: space[3] },
  noCurve: { height: space[4] },
  venueTop: { flexDirection: "row", alignItems: "center", gap: space[3] },
  venueName: { ...type.row },
  well: { width: 36, height: 36, borderRadius: radius.xs, alignItems: "center", justifyContent: "center" },
  grow: { flex: 1, minWidth: 0 },
});

export default CityReportTile;
