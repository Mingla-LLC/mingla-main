/**
 * issue #2160 / #3281 — the per-day row for a multi-day event's guests.
 *
 * One owner for both guest screens: the legacy order list and the server
 * roster (GuestRosterExperience). Up to 7 dates render as a chip row; more
 * load the month-grouped GuestDaySelector on intent, so it stays out of the
 * web boot chunk. A single-date event renders nothing at all.
 */
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text } from "react-native";

import { color, space } from "../../constants/designSystem";
import type { PublicEventOccurrence } from "../../services/publicEventOccurrencesService";

const LazyGuestDaySelector = React.lazy(() =>
  import("./GuestDaySelector").then((module) => ({
    default: module.GuestDaySelector,
  })),
);

export interface GuestDayChipsProps {
  occurrences: readonly PublicEventOccurrence[];
  dayLabels: ReadonlyMap<string, string>;
  dayHeadCounts: ReadonlyMap<string, number>;
  dayFilter: string | null;
  onSelectDay: (dayId: string | null) => void;
  allAccessibilityLabel: string;
  headcountLabelForCount: (count: number) => string;
}

export const GuestDayChips: React.FC<GuestDayChipsProps> = ({
  occurrences,
  dayLabels,
  dayHeadCounts,
  dayFilter,
  onSelectDay,
  allAccessibilityLabel,
  headcountLabelForCount,
}) => {
  if (occurrences.length <= 1) return null;
  if (occurrences.length > 7) {
    return (
      <React.Suspense fallback={null}>
        <LazyGuestDaySelector
          occurrences={occurrences}
          dayLabels={dayLabels}
          dayHeadCounts={dayHeadCounts}
          dayFilter={dayFilter}
          onSelectDay={onSelectDay}
          allAccessibilityLabel={allAccessibilityLabel}
          headcountLabelForCount={headcountLabelForCount}
        />
      </React.Suspense>
    );
  }
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.dayChipScroll}
      contentContainerStyle={styles.dayChipRow}
      testID="issue-2160-day-chips"
    >
      <Pressable
        onPress={() => onSelectDay(null)}
        accessibilityRole="button"
        accessibilityState={{ selected: dayFilter === null }}
        accessibilityLabel={allAccessibilityLabel}
        testID="issue-2160-day-chip-all"
        style={[styles.dayChip, dayFilter === null ? styles.dayChipActive : null]}
      >
        <Text style={[styles.dayChipLabel, dayFilter === null ? styles.dayChipLabelActive : null]}>
          All
        </Text>
      </Pressable>
      {occurrences.map((occ) => {
        const label = dayLabels.get(occ.id);
        if (label === undefined) return null;
        const active = dayFilter === occ.id;
        const count = dayHeadCounts.get(occ.id) ?? 0;
        return (
          <Pressable
            key={occ.id}
            onPress={() => onSelectDay(active ? null : occ.id)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={`${label} — ${count} ${headcountLabelForCount(count)}`}
            testID={`issue-2160-day-chip-${occ.id}`}
            style={[styles.dayChip, active ? styles.dayChipActive : null]}
          >
            <Text style={[styles.dayChipLabel, active ? styles.dayChipLabelActive : null]}>
              {label} · {count}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  dayChipScroll: { flexGrow: 0, marginBottom: space[2] },
  dayChipRow: { flexDirection: "row", gap: space[1], paddingHorizontal: 16 },
  dayChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.inset,
  },
  dayChipActive: {
    borderColor: color.lineStrong,
    backgroundColor: color.fill.tabOn,
  },
  dayChipLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: color.textSelectedMeta,
  },
  dayChipLabelActive: { color: color.textStrong },
});
