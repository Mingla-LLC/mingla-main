/**
 * #5023 — City report while a host is still choosing the date. Event, RSVP and experience wizards
 * mount it on the first step where both a place and a date are known.
 *
 * It never blocks the step: nothing shows until there is an answer, a failure is one quiet line
 * with a retry, and tapping a date only changes what this card says, never the host's date.
 * A far date costs money to check, so one request holds three dates at most: the host's own, then
 * the same weekday a week either side.
 */
import React, { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { radius, space, type } from "../../constants/designSystem";
import { useCityReport } from "../../hooks/useCityReport";
import { CityReportNotAllowedError } from "../../services/cityReportService";
import type { CityReportPlace, CityReportRequest } from "../../types/cityReport";
import {
  chipDate,
  compareDates,
  countedItems,
  nightHeadline,
  partFor,
  plural,
  shortDate,
  todayIn,
} from "../../utils/cityReport";
import { computeActiveDates, type ActiveSchedule } from "../../utils/scheduleDateExpansion";
import { CityGlyph, ReportButton, ReportCard } from "./cityReportParts";
import { cityReportPalette, useCityReportTheme } from "./cityReportTheme";

export const WIZARD_DEBOUNCE_MS = 700;

export interface CityReportWizardCardProps {
  brandId: string | null;
  place: {
    city: string | null;
    countryCode: string | null;
    lat: number | null;
    lng: number | null;
    timezone: string | null;
  };
  /** The host's When answers, as the draft holds them. */
  schedule: ActiveSchedule;
  /** "HH:MM", or null when it is not set yet. */
  startTime: string | null;
}

/** The request for this draft, or null while a place, a date or a brand is missing. */
export const wizardRequest = (
  props: CityReportWizardCardProps,
  nowMs: number,
): CityReportRequest | null => {
  const { city, countryCode, lat, lng, timezone } = props.place;
  if (props.brandId === null || city === null || city.trim() === "" || lat === null || lng === null) return null;
  const dates = compareDates(computeActiveDates(props.schedule), todayIn(timezone, nowMs));
  if (dates.length === 0) return null;
  const place: CityReportPlace = { city: city.trim(), country_code: countryCode, lat, lng, timezone };
  return { brandId: props.brandId, offeringId: null, venueId: null, place, dates };
};

export const CityReportWizardCard: React.FC<CityReportWizardCardProps> = (props) => {
  const wanted = JSON.stringify(wizardRequest(props, Date.now()));
  // The first request waits too, so a host moving through quickly asks for nothing.
  const [settled, setSettled] = useState("null");
  useEffect(() => {
    if (wanted === settled) return undefined;
    const handle = setTimeout(() => setSettled(wanted), WIZARD_DEBOUNCE_MS);
    return () => clearTimeout(handle);
  }, [settled, wanted]);
  const request = useMemo(() => JSON.parse(settled) as CityReportRequest | null, [settled]);
  if (wanted === "null" || request === null) return null;
  return <WizardAnswer request={request} own={computeActiveDates(props.schedule)} startTime={props.startTime} />;
};

const WizardAnswer: React.FC<{
  request: CityReportRequest;
  own: readonly string[];
  startTime: string | null;
}> = ({ request, own, startTime }) => {
  const theme = useCityReportTheme();
  const palette = useMemo(() => cityReportPalette(theme), [theme]);
  const query = useCityReport(request);
  const [picked, setPicked] = useState<string | null>(null);
  const report = query.data;
  if (report === undefined) {
    if (!query.isError || query.error instanceof CityReportNotAllowedError) return null;
    return (
      <ReportCard theme={theme} testID="city-report-wizard-error">
        <Text style={[styles.body, { color: theme.text2 }]}>We could not check what else is on.</Text>
        <ReportButton theme={theme} palette={palette} label="Try again" busy={query.isFetching} onPress={() => void query.refetch()} />
      </ReportCard>
    );
  }
  if (report.state === "off" || report.state === "online" || report.state === "over" || report.dates.length === 0) {
    return null;
  }
  if (report.state === "no_location") {
    return (
      <ReportCard theme={theme} testID="city-report-wizard-card">
        <Text style={[styles.strong, { color: theme.text1 }]}>Add a location to see your city</Text>
      </ReportCard>
    );
  }
  const date =
    report.dates.find((entry) => entry.date === picked) ??
    report.dates.find((entry) => own.includes(entry.date)) ??
    report.dates[0];
  const timed = { ...date, startTime: date.startTime ?? startTime };
  const says = nightHeadline(report, timed, report.self, Date.now());
  return (
    <ReportCard theme={theme} testID="city-report-wizard-card">
      <View style={styles.top}>
        <View style={[styles.well, { backgroundColor: palette.well }]}>
          <CityGlyph color={theme.text1} />
        </View>
        <Text style={[styles.strong, styles.grow, { color: theme.text1 }]} accessibilityLiveRegion="polite" testID="city-report-wizard-says">
          {says.title}
        </Text>
      </View>
      {says.body === null ? null : (
        <Text style={[styles.body, { color: theme.text2 }]}>
          {report.state === "first_scan"
            ? "We are checking the city now. This should take a couple of minutes. You can carry on."
            : says.body}
        </Text>
      )}
      {report.dates.length < 2 ? null : (
        <>
          <Text style={[styles.body, { color: theme.text2 }]}>Tap a date to compare</Text>
          <View style={styles.dates}>
            {report.dates.map((entry) => {
              const on = entry.date === date.date;
              const n = countedItems(entry, partFor(entry.startTime ?? startTime)).length;
              const waiting = entry.coverage === "checking" || report.state === "first_scan";
              return (
                <Pressable
                  key={entry.date}
                  onPress={() => setPicked(entry.date)}
                  accessibilityRole="button"
                  accessibilityLabel={`${shortDate(entry.date)}, ${waiting ? "checking" : `${plural(n, "event")} on`}`}
                  accessibilityState={{ selected: on }}
                  style={({ pressed }) => [
                    styles.date,
                    on
                      ? { backgroundColor: palette.chipOnFill, borderColor: palette.chipOnFill }
                      : { borderColor: theme.secondaryBorder },
                    pressed ? styles.pressed : null,
                  ]}
                  testID={`city-report-wizard-${entry.date}`}
                >
                  <Text style={[styles.dateName, { color: on ? palette.chipOnText : theme.text1 }]}>{chipDate(entry.date)}</Text>
                  <Text style={[styles.dateCount, { color: on ? palette.chipOnText : theme.text2 }]}>
                    {waiting && n === 0 ? "Checking" : `${n} on`}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </>
      )}
    </ReportCard>
  );
};

const styles = StyleSheet.create({
  top: { flexDirection: "row", alignItems: "center", gap: space[3] },
  well: { width: 36, height: 36, borderRadius: radius.xs, alignItems: "center", justifyContent: "center" },
  grow: { flex: 1, minWidth: 0 },
  strong: { ...type.row },
  body: { ...type.small },
  dates: { flexDirection: "row", gap: space[2] },
  date: {
    flex: 1,
    minWidth: 0,
    minHeight: 52,
    borderRadius: radius.sm,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: space[2],
    paddingHorizontal: space[1],
  },
  dateName: { ...type.small, fontWeight: "600", textAlign: "center" },
  dateCount: { ...type.caption, fontWeight: "400", textAlign: "center" },
  pressed: { opacity: 0.7 },
});

export default CityReportWizardCard;
