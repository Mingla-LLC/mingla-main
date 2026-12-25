/**
 * #5023 — the two City report sheets: one event with its evidence, and "What we checked".
 * Both bodies scroll, so long web titles and a long source list always reach the last button.
 */
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { space, type } from "../../constants/designSystem";
import type { HostTheme } from "../../hooks/useHostTheme";
import type { CityReport, CityReportDate, CityReportItem, CityReportSelf } from "../../types/cityReport";
import {
  categoryLabel,
  itemWhen,
  itemWhere,
  lastCheckedLine,
  shortDate,
  whySentence,
} from "../../utils/cityReport";
import { itemLinks } from "../../utils/cityReportLinks";
import { ScrollView } from "../../wrappers/SmartScrollView";
import { Sheet } from "../ui/Sheet";
import { ItemPills, LinkRows, ReportButton, SourceRows } from "./cityReportParts";
import type { CityReportPalette } from "./cityReportTheme";

type Themed = { theme: HostTheme; palette: CityReportPalette };

export const PRIVATE_NOTE = "Private events and ones not listed online will not appear.";

/** The body of one event: the sheet on a phone, the side card on a wide desktop. */
export const CityReportEventDetail: React.FC<
  Themed & {
    item: CityReportItem;
    date: CityReportDate;
    self: CityReportSelf | null;
    city: string | null;
    hiding: boolean;
    /** Absent when there is no saved report to hide it from. */
    onHide?: (item: CityReportItem) => void;
  }
> = ({ theme, palette, item, date, self, city, hiding, onHide }) => {
  const facts: [string, string][] = [
    ["When", itemWhen(item, date)],
    ["Where", itemWhere(item, city)],
    ["Type", categoryLabel(item.category)],
    ["Tickets", item.price ?? "Not listed"],
  ];
  const links = itemLinks(item);
  return (
    <View style={styles.detail}>
      <View>
        <Text style={[styles.title, { color: theme.text1 }]} accessibilityRole="header">
          {item.title}
        </Text>
        <ItemPills theme={theme} palette={palette} item={item} self={self} />
      </View>
      <Text style={[styles.body, { color: theme.text1 }]} testID="city-report-why">
        {whySentence(item, date, self)}
      </Text>
      <View style={styles.facts}>
        {facts.map(([label, value]) => (
          <View key={label} style={styles.fact} accessible>
            <Text style={[styles.factLabel, { color: theme.text2 }]}>{label}</Text>
            <Text style={[styles.factValue, { color: theme.text1 }]}>{value}</Text>
          </View>
        ))}
      </View>
      {links.length === 0 ? null : (
        <View>
          <Text style={[styles.subhead, { color: theme.text1 }]}>Where we saw it</Text>
          <LinkRows theme={theme} links={links} />
        </View>
      )}
      {onHide === undefined || item.yours ? null : (
        <ReportButton
          theme={theme}
          palette={palette}
          label="Not competition for me"
          busy={hiding}
          onPress={() => onHide(item)}
          testID="city-report-hide"
        />
      )}
    </View>
  );
};

export const CityReportEventSheet: React.FC<
  Themed & {
    visible: boolean;
    onClose: () => void;
    item: CityReportItem | null;
    date: CityReportDate;
    self: CityReportSelf | null;
    city: string | null;
    hiding: boolean;
    onHide?: (item: CityReportItem) => void;
  }
> = ({ theme, palette, visible, onClose, item, ...detail }) => (
  <Sheet visible={visible} onClose={onClose} snapPoint={0.75} panelBackground={theme.field} testID="city-report-event-sheet">
    <ScrollView contentContainerStyle={styles.sheet} keyboardShouldPersistTaps="handled">
      {item === null ? null : <CityReportEventDetail theme={theme} palette={palette} item={item} {...detail} />}
      <ReportButton theme={theme} palette={palette} kind="quiet" label="Close" onPress={onClose} testID="city-report-event-close" />
    </ScrollView>
  </Sheet>
);

const checkedText = (report: CityReport, venue: boolean): string => {
  const city = report.city ?? "your city";
  const where =
    report.dates.length === 1
      ? `${shortDate(report.dates[0].date)} in ${city}`
      : venue
        ? `The next ${report.dates.length} days in ${city}`
        : `${report.dates.length} dates in ${city}`;
  const last = lastCheckedLine(report);
  return `${where}${last === null ? "" : `, ${last}`}. Mingla events are read each time you open this. An event on two sites is counted once in your report.`;
};

export const CityReportSourcesSheet: React.FC<
  Themed & {
    visible: boolean;
    onClose: () => void;
    report: CityReport;
    venue: boolean;
  }
> = ({ theme, palette, visible, onClose, report, venue }) => (
  <Sheet visible={visible} onClose={onClose} snapPoint={0.75} panelBackground={theme.field} testID="city-report-sources-sheet">
    <ScrollView contentContainerStyle={styles.sheet}>
      <Text style={[styles.title, { color: theme.text1 }]} accessibilityRole="header">
        What we checked
      </Text>
      <Text style={[styles.body, { color: theme.text2 }]}>{checkedText(report, venue)}</Text>
      <SourceRows theme={theme} sources={report.sources} several={report.dates.length > 1} />
      <Text style={[styles.body, { color: theme.text2 }]}>{PRIVATE_NOTE}</Text>
      <ReportButton theme={theme} palette={palette} kind="primary" label="Done" onPress={onClose} testID="city-report-sources-done" />
    </ScrollView>
  </Sheet>
);

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: space[5], paddingTop: space[3], paddingBottom: space[8], gap: space[4] },
  detail: { gap: space[4] },
  title: { ...type.h1, fontWeight: "700" },
  body: { ...type.small },
  facts: { gap: space[2] },
  fact: { flexDirection: "row", gap: space[3] },
  factLabel: { ...type.small, width: 76 },
  factValue: { ...type.small, flex: 1, minWidth: 0 },
  subhead: { ...type.row },
});
