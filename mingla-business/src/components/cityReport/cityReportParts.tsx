/** #5023 — the small pieces every City report surface shares. */
import React from "react";
import { AccessibilityInfo, Linking, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { radius, space, type } from "../../constants/designSystem";
import type { HostTheme } from "../../hooks/useHostTheme";
import { openExternal } from "../../services/guestFunnelLink";
import type { CityReportItem, CityReportLink, CityReportSelf } from "../../types/cityReport";
import { isBigDraw, isSameCrowd, itemTime, itemWhere, type CityReportCopy } from "../../utils/cityReport";
import { Icon } from "../ui/Icon";
import type { CityReportPalette } from "./cityReportTheme";

type Themed = { theme: HostTheme; palette: CityReportPalette };

export const CityGlyph: React.FC<{ size?: number; color: string }> = ({ size = 20, color }) => (
  <Svg width={size} height={size} viewBox="0 0 24 24">
    <Path
      d="M3 21h18M5 21V8l6-4v17M11 10h8v11M8 11v0M8 15v0M15 14v0M15 17.5v0"
      fill="none"
      stroke={color}
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </Svg>
);

/** Opens a page we found, outside Mingla. https only; anything else is refused, not tried. */
export const openCityReportLink = (link: CityReportLink): void => {
  const failed = (): void =>
    AccessibilityInfo.announceForAccessibility("We couldn't open that page. Try again.");
  if (!/^https:\/\//i.test(link.url)) return failed();
  if (Platform.OS === "web") {
    try {
      openExternal(link.url);
    } catch {
      failed();
    }
    return;
  }
  void Linking.openURL(link.url).catch(failed);
};

export const ReportButton: React.FC<
  Themed & {
    label: string;
    onPress: () => void;
    kind?: "primary" | "secondary" | "quiet";
    compact?: boolean;
    busy?: boolean;
    accessibilityLabel?: string;
    testID?: string;
  }
> = ({ theme, label, onPress, kind = "secondary", compact = false, busy = false, accessibilityLabel, testID }) => (
  <Pressable
    onPress={onPress}
    disabled={busy}
    accessibilityRole="button"
    accessibilityLabel={accessibilityLabel ?? label}
    accessibilityState={busy ? { disabled: true, busy: true } : undefined}
    style={({ pressed }) => [
      styles.button,
      compact ? styles.buttonCompact : null,
      kind === "primary"
        ? { backgroundColor: theme.primaryFill }
        : kind === "secondary"
          ? { backgroundColor: theme.secondaryFill, borderWidth: 1, borderColor: theme.secondaryBorder }
          : null,
      pressed || busy ? styles.pressed : null,
    ]}
    testID={testID}
  >
    <Text style={[styles.buttonText, { color: kind === "primary" ? theme.primaryText : theme.secondaryText }]}>
      {label}
    </Text>
  </Pressable>
);

export const ReportCard: React.FC<{
  theme: HostTheme;
  title?: string;
  children: React.ReactNode;
  testID?: string;
}> = ({ theme, title, children, testID }) => (
  <View style={[styles.card, { backgroundColor: theme.field, borderColor: theme.line }]} testID={testID}>
    {title === undefined ? null : (
      <Text style={[styles.cardTitle, { color: theme.text1 }]} accessibilityRole="header">
        {title}
      </Text>
    )}
    {children}
  </View>
);

export const ReportNote: React.FC<{
  theme: HostTheme;
  copy: CityReportCopy;
  children?: React.ReactNode;
  testID?: string;
}> = ({ theme, copy, children, testID }) => (
  <View
    style={[styles.card, { backgroundColor: theme.field, borderColor: theme.line }]}
    accessibilityLiveRegion="polite"
    testID={testID}
  >
    <Text style={[styles.cardTitle, { color: theme.text1 }]}>{copy.title}</Text>
    {copy.body === null ? null : <Text style={[styles.body, { color: theme.text2 }]}>{copy.body}</Text>}
    {children}
  </View>
);

const CONFIDENCE_LABEL = {
  confirmed: "Confirmed",
  one_source: "One source",
  needs_check: "Needs a check",
  mingla: "On Mingla",
} as const;

export const itemLabels = (item: CityReportItem, self: CityReportSelf | null): string[] => [
  CONFIDENCE_LABEL[item.confidence],
  ...(item.yours ? ["Yours"] : []),
  ...(isBigDraw(item) ? ["Big draw"] : []),
  ...(isSameCrowd(item, self) ? ["Same crowd"] : []),
];

export const ItemPills: React.FC<Themed & { item: CityReportItem; self: CityReportSelf | null }> = ({
  item,
  self,
  palette,
}) => (
  <View style={styles.pills}>
    {itemLabels(item, self).map((label) => {
      const good = label === "Confirmed" || label === "On Mingla";
      const warn = label === "Needs a check" || label === "Big draw";
      return (
        <View
          key={label}
          style={[styles.pill, { backgroundColor: good ? palette.goodFill : warn ? palette.warnFill : palette.pillFill }]}
        >
          <Text style={[styles.pillText, { color: good ? palette.goodText : warn ? palette.warnText : palette.pillText }]}>
            {label}
          </Text>
        </View>
      );
    })}
  </View>
);

export const ItemRow: React.FC<
  Themed & {
    item: CityReportItem;
    self: CityReportSelf | null;
    city: string | null;
    selected?: boolean;
    last?: boolean;
    onPress: (item: CityReportItem) => void;
  }
> = ({ theme, palette, item, self, city, selected = false, last = false, onPress }) => (
  <Pressable
    onPress={() => onPress(item)}
    accessibilityRole="button"
    accessibilityLabel={`${item.title}, ${itemTime(item)}, ${itemWhere(item, city)}. ${itemLabels(item, self).join(", ")}`}
    accessibilityState={{ selected }}
    style={({ pressed }) => [
      styles.row,
      last ? null : { borderBottomWidth: 1, borderBottomColor: theme.line },
      selected ? [styles.selected, { backgroundColor: palette.well }] : null,
      pressed ? styles.pressed : null,
    ]}
    testID={`city-report-row-${item.key}`}
  >
    <Text style={[styles.time, { color: theme.text1 }]}>{itemTime(item)}</Text>
    <View style={styles.grow}>
      <Text style={[styles.rowTitle, { color: theme.text1 }]}>{item.title}</Text>
      <Text style={[styles.body, { color: theme.text2 }]}>{itemWhere(item, city)}</Text>
      <ItemPills theme={theme} palette={palette} item={item} self={self} />
    </View>
    <Icon name="chevR" size={18} color={theme.text3} />
  </Pressable>
);

export const LinkRows: React.FC<{ theme: HostTheme; links: readonly CityReportLink[] }> = ({ theme, links }) => (
  <View>
    {links.map((link, index) => (
      <Pressable
        key={`${link.url}-${index}`}
        onPress={() => openCityReportLink(link)}
        accessibilityRole="link"
        accessibilityLabel={`Open ${link.name}, outside Mingla`}
        style={({ pressed }) => [
          styles.line,
          index === links.length - 1 ? null : { borderBottomWidth: 1, borderBottomColor: theme.line },
          pressed ? styles.pressed : null,
        ]}
      >
        <Text style={[styles.lineText, { color: theme.text1 }]}>{link.name}</Text>
        <Text style={[styles.lineSide, { color: theme.text2 }]}>Open</Text>
      </Pressable>
    ))}
  </View>
);

export const SourceRows: React.FC<{
  theme: HostTheme;
  sources: readonly { name: string; count: number }[];
  /** The counts cover more than one date. */
  several: boolean;
}> = ({ theme, sources, several }) => (
  <View>
    {sources.length > 0 ? null : (
      <Text style={[styles.body, { color: theme.text2 }]}>
        {`No site has listed anything for ${several ? "these dates" : "this date"} yet.`}
      </Text>
    )}
    {sources.map((source, index) => (
      <View
        key={`${source.name}-${index}`}
        accessible
        style={[styles.line, index === sources.length - 1 ? null : { borderBottomWidth: 1, borderBottomColor: theme.line }]}
      >
        <Text style={[styles.lineText, { color: theme.text1 }]}>{source.name}</Text>
        <Text style={[styles.lineSide, { color: theme.text2 }]}>
          {source.count === 0
            ? `Nothing for ${several ? "these dates" : "this date"}`
            : `${source.count} event${source.count === 1 ? "" : "s"}${source.name === "Mingla" ? ", live" : ""}`}
        </Text>
      </View>
    ))}
  </View>
);

const styles = StyleSheet.create({
  button: {
    minHeight: 44,
    borderRadius: radius.sm,
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    alignItems: "center",
    justifyContent: "center",
  },
  buttonCompact: { alignSelf: "center" },
  buttonText: { ...type.btnSm, textAlign: "center" },
  pressed: { opacity: 0.7 },
  card: { borderRadius: radius.md, borderWidth: 1, padding: space[4], gap: space[2] },
  cardTitle: { ...type.row },
  body: { ...type.small },
  pills: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6 },
  pill: { borderRadius: radius.full, paddingHorizontal: 9, paddingVertical: 2 },
  pillText: { ...type.caption },
  row: { flexDirection: "row", alignItems: "center", gap: space[3], paddingVertical: space[3], minHeight: 44 },
  // The highlight reaches past the text, so the text itself stays in line with the other rows.
  selected: { marginHorizontal: -space[3], paddingHorizontal: space[3], borderRadius: radius.sm },
  time: { ...type.small, fontWeight: "600", width: 74 },
  grow: { flex: 1, minWidth: 0 },
  rowTitle: { ...type.row },
  line: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[3],
    paddingVertical: space[2],
  },
  lineText: { ...type.small, flexShrink: 1 },
  lineSide: { ...type.small, flexShrink: 1, textAlign: "right" },
});
