/**
 * PeopleEmailHealthCard — #4962. Two counts under the Your Book caption:
 * "Can't receive email" and "Opted out of email", plus one line saying what
 * Mingla does about bounced addresses. Counts only: never who, never who
 * complained (a spam report reads exactly like an unsubscribe). Hidden when
 * both counts are 0, while loading and when the read fails.
 */
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { radius, space, type } from "../../../constants/designSystem";
import { useBrandEmailListHealth } from "../../../hooks/marketing/useEmailDeliverability";
import type { HostScheme } from "../../../hooks/useHostTheme";
import {
  LIST_CELL_CANT_RECEIVE,
  LIST_CELL_OPTED_OUT,
  listHealthExplainer,
  listHealthGroupLabel,
} from "../../../features/marketing/deliverabilityCopy";
import { useDeliverabilityPalette, type DeliverabilityPalette } from "./deliverabilityPalette";

export interface PeopleEmailHealthCardProps {
  brandId: string | null | undefined;
  scheme?: HostScheme;
}

const Cell: React.FC<{ palette: DeliverabilityPalette; label: string; value: number; testID: string }> = ({
  palette,
  label,
  value,
  testID,
}) => (
  <View style={[styles.cell, { backgroundColor: palette.cellFill, borderColor: palette.line }]} testID={testID}>
    <Text style={[styles.cellLabel, { color: palette.text3 }]}>{label}</Text>
    <Text style={[styles.cellValue, { color: palette.text1 }]}>{value.toLocaleString()}</Text>
  </View>
);

export const PeopleEmailHealthCard: React.FC<PeopleEmailHealthCardProps> = ({ brandId, scheme }) => {
  const palette = useDeliverabilityPalette(scheme);
  const health = useBrandEmailListHealth(brandId);
  const data = health.data;
  if (data === undefined || (data.undeliverable === 0 && data.optedOut === 0)) return null;
  return (
    <View
      style={styles.host}
      accessible
      accessibilityLabel={listHealthGroupLabel(data.undeliverable, data.optedOut)}
      testID="people-email-health"
    >
      <View style={styles.row}>
        <Cell palette={palette} label={LIST_CELL_CANT_RECEIVE} value={data.undeliverable} testID="people-email-health-undeliverable" />
        <Cell palette={palette} label={LIST_CELL_OPTED_OUT} value={data.optedOut} testID="people-email-health-opted-out" />
      </View>
      {data.undeliverable > 0 ? (
        <Text style={[styles.note, { color: palette.text2 }]} testID="people-email-health-note">
          {listHealthExplainer(data.undeliverable)}
        </Text>
      ) : null}
    </View>
  );

};

const styles = StyleSheet.create({
  host: { gap: space[2] },
  row: { flexDirection: "row", gap: space[2] },
  cell: {
    flex: 1,
    minWidth: 0,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: space[3],
    paddingVertical: space[2],
    gap: 2,
  },
  cellLabel: { ...type.label },
  cellValue: { ...type.h1 },
  note: { ...type.small },
});
