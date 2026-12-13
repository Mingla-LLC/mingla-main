/**
 * Event-detail screen status pill — extracted from app/event/[id]/index.tsx
 * (Cycle 17d Stage 2 §F.4).
 *
 * Renders 3 states: live (animated pulse), upcoming (accent), past (muted).
 *
 * issue #3645 — a cancelled event says CANCELLED. It used to fall into the
 * "past" state and read ENDED, which is a different thing: an ended event took
 * place.
 */

import React from "react";
import { StyleSheet, Text, View } from "react-native";

import {
  radius as radiusTokens,
  color,
} from "../../constants/designSystem";
import { Pill } from "../ui/Pill";

export type EventDetailStatus = "live" | "upcoming" | "past";

interface EventDetailHeroStatusPillProps {
  status: EventDetailStatus;
  /** #3645 — true when the event was cancelled. Wins over `status`. */
  cancelled?: boolean;
  /** issue #4677 C — upcoming between dates of a multi-date event. */
  betweenDates?: boolean;
  /** issue #3281 — every date is cancelled: never "UPCOMING". */
  noLiveDates?: boolean;
}

/** #3645 — the badge text for each state. */
export const eventDetailStatusLabel = (
  status: EventDetailStatus,
  cancelled: boolean,
  betweenDates = false,
  noLiveDates = false,
):
  | "CANCELLED"
  | "LIVE"
  | "UPCOMING"
  | "UPCOMING · NEXT DATE"
  | "DATES CANCELLED"
  | "ENDED" => {
  if (cancelled) return "CANCELLED";
  if (status === "live") return "LIVE";
  // Before the status: the event buckets as past while every date is cancelled.
  if (noLiveDates) return "DATES CANCELLED";
  if (status === "upcoming") {
    return betweenDates ? "UPCOMING · NEXT DATE" : "UPCOMING";
  }
  return "ENDED";
};

export const EventDetailHeroStatusPill: React.FC<
  EventDetailHeroStatusPillProps
> = ({ status, cancelled = false, betweenDates = false, noLiveDates = false }) => {
  if (cancelled) {
    return (
      <View style={styles.pastPill} testID="event-detail-status-cancelled">
        <Text style={styles.pastText}>
          {eventDetailStatusLabel(status, true)}
        </Text>
      </View>
    );
  }
  if (status === "upcoming" && noLiveDates) {
    return (
      <View style={styles.pastPill} testID="event-detail-status-dates-cancelled">
        <Text style={styles.pastText}>
          {eventDetailStatusLabel(status, false, false, true)}
        </Text>
      </View>
    );
  }
  if (status === "live") {
    return (
      <Pill variant="live" livePulse>
        <Text style={styles.text}>LIVE</Text>
      </Pill>
    );
  }
  if (status === "upcoming") {
    return (
      <Pill variant="accent">
        <Text style={styles.text}>
          {eventDetailStatusLabel(status, false, betweenDates)}
        </Text>
      </Pill>
    );
  }
  return (
    <View style={styles.pastPill}>
      <Text style={styles.pastText}>ENDED</Text>
    </View>
  );
};

const styles = StyleSheet.create({
  text: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.2,
    color: color.text1,
  },
  pastPill: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: radiusTokens.full,
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
  },
  pastText: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.2,
    color: color.text3,
  },
});
