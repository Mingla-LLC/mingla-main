/**
 * OverviewMetricCard — single funnel-metric tile on the Marketing → Overview
 * tab (ORCH-0863). Per DESIGN §3.3.
 *
 * Container mirrors the Campaigns report `statCell` pattern at
 * campaigns/[id].tsx:436-446 — flexBasis 47% lets 4 tiles wrap into a
 * 2x2 grid on phone widths.
 */

import React from "react";
import {
  Platform,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import { color, materials, radius, space, type } from "../../constants/designSystem";

export type OverviewMetricTone = "default" | "warning";
/**
 * #4962 (D13): clicks lead. `hero` is the headline cell (a stronger border,
 * a bigger value); `quiet` is the dashed estimate row (Opened), full width.
 */
export type OverviewMetricEmphasis = "default" | "hero" | "quiet";
export type MetricMeasurementState = "measured" | "notMeasured" | "degraded";

export interface OverviewMetricCardProps {
  label: string;
  /**
   * #2510 — `null` means NOT TRACKED and renders an em-dash, never 0.
   * A campaign sent before the Resend webhook existed has no delivery events;
   * drawing "OPENED 0" would tell the organiser nobody read it, which is a
   * claim we have no evidence for. Constitution rule 9.
   */
  value: number | null;
  /** Optional percentage (0-100). Omitted when undefined; rendered as integer "12%". */
  percent?: number;
  /** Warning tone tints value + percentage when value > 0. */
  tone?: OverviewMetricTone;
  testID?: string;
  measurementState?: MetricMeasurementState;
  helper?: string;
  accessibilityLabel?: string;
  emphasis?: OverviewMetricEmphasis;
}

export const OverviewMetricCard: React.FC<OverviewMetricCardProps> = ({
  label,
  value,
  percent,
  tone = "default",
  testID,
  measurementState = value === null ? "notMeasured" : "measured",
  helper,
  accessibilityLabel,
  emphasis = "default",
}) => {
  const { width, fontScale } = useWindowDimensions();
  const useOneColumn = fontScale >= 1.6 || width - space[4] * 2 < 320;
  const applyWarning = tone === "warning" && value !== null && value > 0;
  const shownValue = value === null ? "—" : value.toLocaleString();
  const a11yValue = value === null ? "not tracked" : String(value);
  const valueColor = applyWarning ? color.warning : color.text1;
  const percentColor = applyWarning ? color.warning : color.text3;

  const pctLabel =
    typeof percent === "number" && Number.isFinite(percent)
      ? `${Math.round(percent)}%`
      : null;

  return (
    <View
      style={[
        styles.host,
        Platform.OS === "android" ? styles.hostAndroid : null,
        useOneColumn ? styles.hostOneColumn : null,
        emphasis === "hero" ? styles.hostHero : null,
        emphasis === "quiet" ? styles.hostQuiet : null,
      ]}
      testID={testID}
      accessible
      accessibilityLabel={
        accessibilityLabel ??
        (measurementState === "degraded"
          ? `${label}: temporarily unavailable while tracking catches up`
          : pctLabel !== null
            ? `${label}: ${a11yValue}, ${pctLabel}${applyWarning ? ", warning" : ""}`
            : `${label}: ${a11yValue}${applyWarning ? ", warning" : ""}`)
      }
    >
      <Text style={styles.label}>{label}</Text>
      <View style={styles.valueRow}>
        <Text
          style={[
            styles.value,
            emphasis === "hero" ? styles.valueHero : null,
            emphasis === "quiet" ? styles.valueQuiet : null,
            { color: emphasis === "quiet" && !applyWarning ? color.text2 : valueColor },
          ]}
        >
          {shownValue}
        </Text>
        {pctLabel !== null ? (
          <Text style={[styles.percent, { color: percentColor }]}>
            {pctLabel}
          </Text>
        ) : null}
      </View>
      {helper !== undefined ? (
        <Text style={styles.helper}>{helper}</Text>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  host: {
    flexBasis: "47%",
    flexGrow: 1,
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    borderRadius: radius.lg,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
    gap: 2,
  },
  hostAndroid: {
    backgroundColor: materials.pane.solidFill,
    borderColor: color.card2,
    elevation: 0,
  },
  hostOneColumn: {
    flexBasis: "100%",
  },
  hostHero: {
    flexGrow: 1.3,
    borderColor: color.lineStrong,
  },
  hostQuiet: {
    flexBasis: "100%",
    backgroundColor: "transparent",
    borderStyle: "dashed",
    borderColor: color.lineStrong,
  },
  valueHero: {
    ...type.title,
  },
  valueQuiet: {
    ...type.body,
    fontWeight: "600",
  },
  label: {
    ...type.label,
    color: color.text3,
  },
  valueRow: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: space[1],
  },
  value: {
    ...type.h1,
  },
  percent: {
    ...type.small,
  },
  helper: {
    ...type.caption,
    color: color.text3,
    marginTop: space[1],
  },
});
