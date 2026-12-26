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
  /** issue #3281 (bundle 7e) — the event has one date: "Date cancelled". */
  singleDate?: boolean;
}

/** #3645 — the badge text for each state. */
export const eventDetailStatusLabel = (
  status: EventDetailStatus,
  cancelled: boolean,
  betweenDates = false,
  noLiveDates = false,
  singleDate = false,
):
  | "Cancelled"
  | "Live"
  | "Upcoming"
  | "Upcoming · next date"
  | "Dates cancelled"
  | "Date cancelled"
  | "Ended" => {
  // #4931 D4: status pills are sentence case (I-4931-PILL-SENTENCE-CASE).
  if (cancelled) return "Cancelled";
  if (status === "live") return "Live";
  // Before the status: the event buckets as past while every date is cancelled.
  if (noLiveDates) return singleDate ? "Date cancelled" : "Dates cancelled";
  if (status === "upcoming") {
    return betweenDates ? "Upcoming · next date" : "Upcoming";
  }
  return "Ended";
};

export const EventDetailHeroStatusPill: React.FC<
  EventDetailHeroStatusPillProps
> = ({
  status,
  cancelled = false,
  betweenDates = false,
  noLiveDates = false,
  singleDate = false,
}) => {
  if (cancelled) {
    return (
      <View style={styles.pastPill} testID="event-detail-status-cancelled">
        <Text style={styles.pastText}>
          {eventDetailStatusLabel(status, true)}
        </Text>
      </View>
    );
  }
  if (status === "live") {
    return (
      <Pill variant="live" livePulse>
        {eventDetailStatusLabel(status, false)}
      </Pill>
    );
  }
  if (status === "upcoming") {
    return (
      <Pill variant="accent">
        {eventDetailStatusLabel(status, false, betweenDates)}
      </Pill>
    );
  }
  // issue #3281 — every date cancelled buckets as past and says why.
  return (
    <View style={styles.pastPill}>
      <Text style={styles.pastText}>
        {eventDetailStatusLabel(status, false, false, noLiveDates, singleDate)}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  // #4931 D4: the dot-less ended / cancelled label uses Pill's sentence-case 13/medium type.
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
    fontSize: 13,
    lineHeight: 16,
    fontWeight: "500",
    color: color.text3,
  },
});
