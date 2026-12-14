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
import { routeForEventRow } from "../../../utils/routeForEventRow";
import { Icon } from "../../ui/Icon";
import { AriFactIcon, type AriFactIconName } from "../AriFactIcon";
import { AriPremiumButton as Button } from "../AriPremiumButton";
import { useAriTheme } from "../ariTheme";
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

/**
 * #4599 compact card (design section 6) — who can see a row. The server marks
 * a link-only event "Hidden" (stored "hidden" is the app's "unlisted"); a
 * guest-list event, when the server names it, gets the lock. "Anyone can find
 * it" is the normal case and has no badge.
 */
const ROW_VISIBILITY: readonly { suffix: string; words: string; icon: AriFactIconName }[] = [
  { suffix: HIDDEN_SUFFIX, words: "Link only", icon: "link" },
  { suffix: " · Guest list only", words: "Guest list only", icon: "lock" },
];

function splitStatus(label: string): { status: string; visibility: (typeof ROW_VISIBILITY)[number] | null } {
  for (const entry of ROW_VISIBILITY) {
    if (label.endsWith(entry.suffix)) {
      return { status: label.slice(0, -entry.suffix.length), visibility: entry };
    }
  }
  return { status: label, visibility: null };
}

/** "4 of 11 sold" → count "4" and rest "/11 sold"; anything else is shown whole. */
function soldParts(sold: string): { count: string; rest: string; ratio: number | null } {
  const match = /^([\d,]+) of ([\d,]+) (sold|claimed)$/.exec(sold);
  if (!match) return { count: "", rest: sold, ratio: null };
  const n = Number(match[1].replace(/,/g, ""));
  const total = Number(match[2].replace(/,/g, ""));
  return {
    count: match[1],
    rest: `/${match[2]} ${match[3]}`,
    ratio: total > 0 ? Math.min(1, Math.max(0, n / total)) : null,
  };
}

const pressedStyle = (state: PressableStateCallbackType): boolean =>
  state.pressed || (state as { hovered?: boolean }).hovered === true;

const EventRow: React.FC<{
  row: AriEventListRowV1;
  first: boolean;
  onOpen: (action: AriRenditionActionV1) => void;
}> = ({ row, first, onOpen }) => {
  const theme = useAriTheme();
  const { status, visibility } = splitStatus(row.status_label);
  const dot =
    row.ref.status === "cancelled"
      ? theme.dangerLine
      : row.ref.status === "live" || row.ref.status === "scheduled"
        ? theme.success
        : theme.text3;
  const meta = [status, row.when, row.place].filter(Boolean).join(" · ");
  const sold = row.sold ? soldParts(row.sold) : null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={rowLabel(row)}
      testID={`ari-event-row-${row.id}`}
      onPress={() => onOpen(eventRowAction(row))}
      style={(state) => [
        styles.row,
        !first && [styles.rowDivider, { borderTopColor: theme.line }],
        pressedStyle(state) && styles.rowPressed,
      ]}
    >
      <View style={styles.main}>
        <Text
          style={[
            styles.title,
            { color: theme.text1, textDecorationColor: theme.line },
          ]}
          numberOfLines={1}
        >
          {row.title}
        </Text>
        <View style={styles.meta}>
          <View style={[styles.dot, { backgroundColor: dot }]} testID="ari-event-row-dot" />
          <Text style={[styles.metaText, { color: theme.text2 }]} numberOfLines={1}>
            {row.when_extra ? `${meta} · ${row.when_extra}` : meta}
          </Text>
          {visibility ? (
            <View style={styles.visibility}>
              <AriFactIcon name={visibility.icon} size={12} color={theme.text2} />
              <Text style={[styles.metaText, { color: theme.text2 }]} numberOfLines={1}>
                {visibility.words}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
      {sold ? (
        <View style={styles.side}>
          <Text style={[styles.soldRest, { color: theme.text2 }]} numberOfLines={1}>
            {sold.count ? (
              <Text style={[styles.soldCount, { color: theme.text1 }]}>{sold.count}</Text>
            ) : null}
            {sold.rest}
          </Text>
          {sold.ratio !== null ? (
            <View style={[styles.meterTrack, { backgroundColor: theme.line }]}>
              <View
                style={[
                  styles.meterFill,
                  { backgroundColor: theme.text1, width: `${Math.round(sold.ratio * 100)}%` },
                ]}
              />
            </View>
          ) : null}
        </View>
      ) : row.ref.status === "draft" ? (
        <View style={styles.side}>
          <Text style={[styles.soldRest, { color: theme.text2 }]} numberOfLines={1}>
            No tickets yet
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
};

export const AriEventListBlock: React.FC<{
  groups: AriEventListGroupV1[];
  total: number;
  onOpen: (action: AriRenditionActionV1) => void;
}> = ({ groups, total, onOpen }) => {
  const theme = useAriTheme();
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
            style={[
              styles.groupLabel,
              { color: theme.text3 },
              groupIndex > 0 && styles.groupLabelGap,
            ]}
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
          <Text style={[styles.moreText, { color: theme.text2 }]}>{`${more} more in Events`}</Text>
          <Icon name="chevR" size={16} color={theme.text3} />
        </Pressable>
      ) : null}
    </View>
  );
};

// #4599 compact card (design section 6): rows 52 tall with a 44 px tap
// floor, one meta line cut with an ellipsis, a faint underline under the
// name, no chevron; pressing dims the row to 60%. Colours from the Ari theme.
const styles = StyleSheet.create({
  groupLabel: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "600",
    letterSpacing: 0.66,
    marginBottom: 4,
    marginTop: 4,
  },
  groupLabelGap: { marginTop: 12 },
  row: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 8,
    paddingHorizontal: 8,
    marginHorizontal: -8,
  },
  rowDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  rowPressed: { opacity: 0.6 },
  main: { flex: 1, minWidth: 0, gap: 2 },
  title: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: "600",
    textDecorationLine: "underline",
  },
  meta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    overflow: "hidden",
  },
  dot: { width: 6, height: 6, borderRadius: 3, flexShrink: 0 },
  metaText: { fontSize: 12, lineHeight: 16, flexShrink: 1 },
  visibility: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  side: {
    flexShrink: 0,
    alignItems: "flex-end",
  },
  soldCount: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  soldRest: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
    fontVariant: ["tabular-nums"],
  },
  meterTrack: {
    width: 64,
    height: 3,
    borderRadius: 2,
    marginTop: 5,
    overflow: "hidden",
  },
  meterFill: { height: "100%", opacity: 0.7 },
  showAll: { marginTop: 10, minHeight: 44 },
  moreRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 8,
    marginHorizontal: -8,
    marginTop: 4,
  },
  moreText: { fontSize: 13, lineHeight: 18 },
});
