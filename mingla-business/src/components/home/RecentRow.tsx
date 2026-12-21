import React, { useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { HUB_CARD_COVER_HEIGHT, RECENT_TILE_HEIGHT } from "../../constants/desktopLayout";
import {
  radius,
  color,
  space,
  type,
} from "../../constants/designSystem";
import type { BusinessRecentPointer } from "../../store/businessRecentStore";
import { formatCurrencyRound } from "../../utils/currency";
import { formatEventSoldLabel } from "../../utils/eventSalesSummary";
import { formatRelativeTime } from "../../utils/relativeTime";
import { formatRsvpGoingLabel } from "../../utils/rsvpHubMetrics";
import { formatOfferingMetric } from "../offering/offeringKind";
import { EventCoverMedia } from "../ui/EventCoverMedia";
import { Icon } from "../ui/Icon";
import { Pill } from "../ui/Pill";

const typeLabel = (row: BusinessRecentPointer): string =>
  row.entityType === "rsvp"
    ? "RSVP"
    : row.entityType[0].toUpperCase() + row.entityType.slice(1);

interface RecentMetricLine {
  label: string;
  /** 0-100 fill of the progress bar, or null when the item has no finite capacity. */
  pct: number | null;
  /** Revenue shown on the right, or null. */
  value: string | null;
}

const revenueText = (
  cents: number,
  currency: string | null,
  hideZero: boolean,
): string | null =>
  currency === null || (hideZero && cents <= 0)
    ? null
    : formatCurrencyRound(cents, currency, true);

/**
 * #4928 — the same sales line the item's Hub card shows, from the server's
 * `metrics`. Venues, drafts and rows without metrics show none.
 */
export const recentMetricLine = (
  row: BusinessRecentPointer,
): RecentMetricLine | null => {
  const m = row.metrics ?? null;
  if (m === null || row.status === "draft" || row.localDraft) return null;
  if (m.kind === "event") {
    return {
      label: formatEventSoldLabel({
        soldCount: m.soldCount,
        guestListCount: m.guestListCount,
        finiteCapacity: m.capacity,
      }),
      pct:
        m.capacity !== null
          ? Math.min(
              100,
              Math.round(((m.soldCount + m.guestListCount) / m.capacity) * 100),
            )
          : null,
      value: revenueText(m.revenueCents, m.currency, false),
    };
  }
  if (m.kind === "rsvp") {
    return {
      label: formatRsvpGoingLabel({
        kind: "live",
        goingCount: m.goingCount,
        capacity: m.rsvpCapacity,
      }),
      pct: null,
      value: null,
    };
  }
  if (m.kind === "experience") {
    return {
      label: formatOfferingMetric("experience", m.spotsSold),
      pct: null,
      value: revenueText(m.revenueCents, m.currency, true),
    };
  }
  return {
    label: formatOfferingMetric("trip", m.ticketsSoldCount),
    pct: null,
    value: revenueText(m.revenueCents, m.currency, true),
  };
};

const isLive = (row: BusinessRecentPointer): boolean => row.status === "live";

export function RecentRow({
  row,
  onPress,
  fixedHeight = false,
}: {
  row: BusinessRecentPointer;
  onPress: () => void;
  /**
   * #4969 — the desktop grid draws every tile at one fixed height
   * (RECENT_TILE_HEIGHT); the phone list stays content-driven (every line is a
   * single line, so it is constant anyway).
   */
  fixedHeight?: boolean;
}): React.ReactElement {
  const [focused, setFocused] = useState(false);
  const live = isLive(row);
  const status = live
    ? "Live"
    : row.status === "draft" || row.localDraft
      ? "Draft"
      : typeLabel(row);
  const metric = recentMetricLine(row);
  const opened = `Opened ${formatRelativeTime(row.lastOpenedAt)}`;
  return (
    <Pressable
      onPress={onPress}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      accessibilityRole="button"
      accessibilityLabel={`Open ${typeLabel(row)}: ${row.title?.trim() || "Title unavailable"}. ${status}. ${metric !== null ? `${metric.label}${metric.value !== null ? `, ${metric.value}` : ""}. ` : ""}${opened}.`}
      style={({ pressed }) => [
        styles.row,
        fixedHeight && styles.rowFixed,
        pressed && styles.rowPressed,
        Platform.OS === "web" && focused && styles.rowFocused,
      ]}
    >
      <EventCoverMedia
        hue={24}
        mediaUrl={row.coverUrl ?? null}
        posterUrl={row.coverPosterUrl ?? null}
        mediaType={row.coverType ?? null}
        radius={12}
        label=""
        height={HUB_CARD_COVER_HEIGHT}
        width={76}
      />
      <View style={styles.rowText}>
        <View style={styles.metaRow}>
          {live ? (
            <Pill variant="live">Live</Pill>
          ) : row.status === "draft" || row.localDraft ? (
            <Pill variant="draft">Draft</Pill>
          ) : null}
          <Text style={styles.type} numberOfLines={1}>{typeLabel(row)}</Text>
        </View>
        <Text style={styles.title} numberOfLines={1} ellipsizeMode="tail">
          {row.title?.trim() || "--"}
        </Text>
        {metric !== null ? (
          metric.pct !== null ? (
            <View style={styles.progressRow} testID="recent-metric-bar-row">
              <View style={styles.progressTrack}>
                <View
                  testID="recent-metric-bar-fill"
                  style={[styles.progressFill, { width: `${metric.pct}%` }]}
                />
              </View>
              <Text style={styles.progressLabel} testID="recent-metric-label" numberOfLines={1}>
                {metric.label}
              </Text>
            </View>
          ) : (
            <Text style={styles.subText} testID="recent-metric-label" numberOfLines={1}>
              {metric.label}
            </Text>
          )
        ) : null}
        <View style={styles.lastLine}>
          <Text style={styles.opened} numberOfLines={1}>{opened}</Text>
          {metric?.value != null ? (
            <Text style={styles.value} testID="recent-metric-value" numberOfLines={1}>
              {metric.value}
            </Text>
          ) : null}
        </View>
      </View>
      <View style={styles.chevron} pointerEvents="none">
        <Icon name="chevR" size={16} color={color.text3} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    position: "relative",
    minHeight: 84,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    padding: space[2],
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  // #4969 — exactly the shared height, never min: a row of tiles is one height.
  rowFixed: { height: RECENT_TILE_HEIGHT, minHeight: RECENT_TILE_HEIGHT },
  rowPressed: { opacity: 0.72 },
  chevron: { position: "absolute", top: space[2], right: space[2] },
  rowFocused: { borderColor: color.lineStrong, borderWidth: 2 },
  // Room for the chevron on the two top lines only (the last line runs to the edge).
  rowText: { flex: 1, minWidth: 0, justifyContent: "center", paddingRight: 22 },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    marginBottom: 2,
  },
  type: {
    color: color.text3,
    fontSize: type.label.fontSize,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  title: {
    color: color.text1,
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    fontWeight: "600",
  },
  progressRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    marginTop: space[1],
  },
  progressTrack: {
    flex: 1,
    height: 3,
    borderRadius: radius.full,
    backgroundColor: color.fill.pressed,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: radius.full,
    backgroundColor: color.accent,
  },
  progressLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: color.text2,
  },
  subText: {
    marginTop: space[1],
    fontSize: 11,
    color: color.text2,
  },
  lastLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    marginRight: -22,
  },
  value: {
    flexShrink: 0,
    color: color.text1,
    fontSize: 13,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  opened: {
    flex: 1,
    minWidth: 0,
    color: color.text2,
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
  },
});
