/**
 * #4599 — the "Your events" rows (approved design, 1 Dec 2026).
 *
 * One row per event: title, then `when`, a status chip, an outlined Hidden
 * chip and any extra dates; on the right the sold count and the place. Rows
 * are grouped Upcoming / Drafts / Past, 8 rows show, then "Show all N events"
 * reveals every sent row in place. A tap opens the event (or its draft
 * editor): the route is built here from the row's ref through
 * routeForEventRow, never taken from the server. Navigation is read-only, so
 * rows open even on an answered (superseded) card.
 *
 * Imported only by AriRenditionPreview (the lazy Ari chunk). No ScrollView or
 * FlatList (keyboard gate).
 */

import React, { useState } from "react";
import {
  Pressable,
  type PressableStateCallbackType,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Svg, { Path } from "react-native-svg";

import { color } from "../../../constants/designSystem";
import { routeForEventRow } from "../../../utils/routeForEventRow";
import { Icon } from "../../ui/Icon";
import { AriPremiumButton as Button } from "../AriPremiumButton";
import type {
  AriEventListGroupV1,
  AriEventListRowV1,
  AriRenditionActionV1,
} from "./ariRenditionProtocol";

/** Rows shown before "Show all". */
export const ARI_EVENT_LIST_VISIBLE_ROWS = 8;
const HIDDEN_SUFFIX = " · Hidden";

/** The action a row tap hands to the card's onAction (route from the ref). */
export function eventRowAction(row: AriEventListRowV1): AriRenditionActionV1 {
  return {
    id: `open-${row.id}`,
    label: "Open",
    style: "secondary",
    behavior: {
      type: "route",
      route: routeForEventRow({
        id: row.ref.id,
        event_type: row.ref.kind,
        status: row.ref.status,
      }),
    },
  };
}

function rowLabel(row: AriEventListRowV1): string {
  return `${[row.title, row.when, row.status_label, row.sold, row.place]
    .filter(Boolean)
    .join(", ")}. ${
    row.ref.status === "draft" ? "Opens the draft." : "Opens the event."
  }`;
}

/** Visible groups: the first `limit` rows, filling groups in order. */
function visibleGroups(
  groups: AriEventListGroupV1[],
  limit: number,
): AriEventListGroupV1[] {
  let left = limit;
  return groups.flatMap((group) => {
    if (left <= 0) return [];
    const rows = group.rows.slice(0, left);
    left -= rows.length;
    return [{ ...group, rows }];
  });
}

const EyeOff: React.FC = () => (
  <Svg
    width={12}
    height={12}
    viewBox="0 0 24 24"
    fill="none"
    stroke={color.text3}
    strokeWidth={2}
    strokeLinecap="round"
  >
    <Path d="M9.9 4.2A10 10 0 0 1 12 4c7 0 10 8 10 8a13 13 0 0 1-1.7 2.7M6.6 6.6A13.5 13.5 0 0 0 2 12s3 8 10 8a9.7 9.7 0 0 0 5.4-1.6" />
    <Path d="M2 2l20 20M14.1 14.1a3 3 0 0 1-4.2-4.2" />
  </Svg>
);

const pressedStyle = (state: PressableStateCallbackType): boolean =>
  state.pressed || (state as { hovered?: boolean }).hovered === true;

const EventRow: React.FC<{
  row: AriEventListRowV1;
  first: boolean;
  onOpen: (action: AriRenditionActionV1) => void;
}> = ({ row, first, onOpen }) => {
  const hidden = row.status_label.endsWith(HIDDEN_SUFFIX);
  const status = hidden
    ? row.status_label.slice(0, -HIDDEN_SUFFIX.length)
    : row.status_label;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={rowLabel(row)}
      testID={`ari-event-row-${row.id}`}
      onPress={() => onOpen(eventRowAction(row))}
      style={(state) => [
        styles.row,
        !first && styles.rowDivider,
        pressedStyle(state) && styles.rowPressed,
      ]}
    >
      <View style={styles.main}>
        <Text style={styles.title} numberOfLines={1}>
          {row.title}
        </Text>
        <View style={styles.meta}>
          {row.when ? <Text style={styles.metaText}>{row.when}</Text> : null}
          <View
            style={[
              styles.chip,
              status === "Live now" && styles.chipLive,
              status === "Cancelled" && styles.chipCancelled,
            ]}
          >
            <Text
              style={[
                styles.chipText,
                status === "Live now" && styles.chipTextLive,
                status === "Cancelled" && styles.chipTextCancelled,
              ]}
            >
              {status}
            </Text>
          </View>
          {hidden ? (
            <View style={[styles.chip, styles.chipHidden]}>
              <EyeOff />
              <Text style={[styles.chipText, styles.chipTextHidden]}>
                Hidden
              </Text>
            </View>
          ) : null}
          {row.when_extra ? (
            <Text style={styles.extraText}>{row.when_extra}</Text>
          ) : null}
        </View>
      </View>
      {row.sold || row.place ? (
        <View style={styles.side}>
          {row.sold ? (
            <Text style={styles.sold} numberOfLines={1}>
              {row.sold}
            </Text>
          ) : null}
          {row.place ? (
            <Text style={styles.place} numberOfLines={1}>
              {row.place}
            </Text>
          ) : null}
        </View>
      ) : null}
      <Icon name="chevR" size={16} color={color.text3} />
    </Pressable>
  );
};

export const AriEventListBlock: React.FC<{
  groups: AriEventListGroupV1[];
  total: number;
  onOpen: (action: AriRenditionActionV1) => void;
}> = ({ groups, total, onOpen }) => {
  const [expanded, setExpanded] = useState(false);
  const sent = groups.reduce((sum, group) => sum + group.rows.length, 0);
  const shown = expanded
    ? groups
    : visibleGroups(groups, ARI_EVENT_LIST_VISIBLE_ROWS);
  const more = total - sent;
  return (
    <View testID="ari-event-list">
      {shown.map((group, groupIndex) => (
        <View key={group.id} accessibilityLabel={group.label}>
          <Text
            style={[styles.groupLabel, groupIndex > 0 && styles.groupLabelGap]}
            accessibilityRole="header"
          >
            {group.label.toUpperCase()}
          </Text>
          {group.rows.map((row, rowIndex) => (
            <EventRow
              key={row.id}
              row={row}
              first={rowIndex === 0}
              onOpen={onOpen}
            />
          ))}
        </View>
      ))}
      {!expanded && sent > ARI_EVENT_LIST_VISIBLE_ROWS ? (
        <Button
          label={`Show all ${sent} events`}
          variant="ghost"
          size="md"
          fullWidth
          onPress={() => setExpanded(true)}
          accessibilityLabel={`Show all ${sent} events`}
          style={styles.showAll}
        />
      ) : null}
      {more > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${more} more in Events. Opens Events.`}
          onPress={() =>
            onOpen({
              id: "open-events",
              label: "Events",
              style: "secondary",
              behavior: { type: "route", route: "/(tabs)/hub/events" },
            })
          }
          style={(state) => [
            styles.moreRow,
            pressedStyle(state) && styles.rowPressed,
          ]}
        >
          <Text style={styles.moreText}>{`${more} more in Events`}</Text>
          <Icon name="chevR" size={16} color={color.text3} />
        </Pressable>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  groupLabel: {
    color: color.text3,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "600",
    letterSpacing: 0.6,
    marginBottom: 6,
  },
  groupLabelGap: { marginTop: 16 },
  row: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 8,
    marginHorizontal: -8,
    borderRadius: 12,
  },
  rowDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
  },
  rowPressed: { backgroundColor: color.fill.pressed },
  main: { flex: 1, minWidth: 0, gap: 3 },
  title: {
    color: color.text1,
    fontSize: 15,
    lineHeight: 21,
    fontWeight: "600",
  },
  meta: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 6,
    rowGap: 4,
  },
  metaText: { color: color.text2, fontSize: 13, lineHeight: 18 },
  extraText: { color: color.text3, fontSize: 13, lineHeight: 18 },
  chip: {
    height: 20,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    borderRadius: 999,
    backgroundColor: color.fill.tile,
  },
  chipLive: { backgroundColor: color.successTint },
  chipCancelled: { backgroundColor: color.errorTint },
  chipHidden: {
    backgroundColor: "transparent",
    borderWidth: 1,
    borderColor: color.lineStrong,
  },
  chipText: {
    color: color.text2,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "600",
  },
  chipTextLive: { color: color.successText },
  chipTextCancelled: { color: color.errorText },
  chipTextHidden: { color: color.text3 },
  side: {
    maxWidth: "40%",
    alignItems: "flex-end",
    gap: 3,
  },
  sold: {
    color: color.text2,
    fontSize: 13,
    lineHeight: 18,
    fontVariant: ["tabular-nums"],
  },
  place: { color: color.text3, fontSize: 12, lineHeight: 16 },
  showAll: { marginTop: 10, minHeight: 44 },
  moreRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 8,
    marginHorizontal: -8,
    marginTop: 4,
    borderRadius: 12,
  },
  moreText: { color: color.text2, fontSize: 13, lineHeight: 18 },
});
