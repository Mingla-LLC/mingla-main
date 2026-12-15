/**
 * #4882 — the time step on its own: the same "Time" heading, zone and
 * four-column slot grid (same calendar styles) as the shared picker's
 * date + time mode, for sheets that already know the day (Likes "Today" and
 * "This Weekend"). It replaces the phone's own clock dial, so every schedule
 * path picks a time the same way.
 *
 * It draws its own slots instead of importing `@mingla/calendar/TimeList`:
 * the time list belongs to the calendar's lazy chunk (#4523, gate
 * I-1047-BIZ-BUNDLE-BUDGET-DEFERRAL), and this grid is a few rows of buttons.
 * The rows lie flat (no ScrollView): the host sheet already scrolls, and a
 * nested list inside a scrolling sheet never gets the drag on Android.
 */
import React, { useMemo } from 'react';
import { Pressable, Text, View } from 'react-native';
import { createCalendarStyles } from '@mingla/calendar/styles';
import { formatTimezoneLabel } from '@mingla/calendar/core/labels';
import { todayInZone } from '@mingla/calendar/core/calendarDate';
import type { CalendarTokens, WallTime } from '@mingla/calendar/types';
import { Icon } from '../ui/Icon';
import { deviceTimeZone } from './explorerInlineCalendar';

const COLUMNS = 4;
const pad = (n: number): string => String(n).padStart(2, '0');

/** HH:mm slots on the step, from `min` (inclusive) to the end of the day. */
export function inlineTimeSlots(stepMinutes: number, min?: WallTime): WallTime[] {
  const slots: WallTime[] = [];
  for (let minutes = 0; minutes < 24 * 60; minutes += stepMinutes) {
    const slot = `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
    if (min !== undefined && slot < min) continue;
    slots.push(slot);
  }
  return slots;
}

export interface InlineTimeGridProps {
  value: WallTime | '';
  onChange: (time: WallTime) => void;
  heading: string;
  tokens: CalendarTokens;
  stepMinutes?: 5 | 15 | 30;
  /** Earliest slot offered (HH:mm); earlier slots are not shown. */
  min?: WallTime;
  /** Shown in place of the grid when `min` leaves no slots. */
  emptyText?: string;
  testID?: string;
}

export function InlineTimeGrid({
  value,
  onChange,
  heading,
  tokens,
  stepMinutes = 15,
  min,
  emptyText,
  testID = 'inline-time',
}: InlineTimeGridProps): React.ReactElement {
  const styles = useMemo(() => createCalendarStyles(tokens), [tokens]);
  const timeZone = deviceTimeZone();
  const tzLabel = formatTimezoneLabel(timeZone, todayInZone(timeZone), undefined);
  const rows = useMemo(() => {
    const slots = inlineTimeSlots(stepMinutes, min);
    const out: WallTime[][] = [];
    for (let i = 0; i < slots.length; i += COLUMNS) out.push(slots.slice(i, i + COLUMNS));
    return out;
  }, [stepMinutes, min]);
  return (
    <View testID={testID}>
      <View style={styles.timeHead}>
        <Text style={styles.sectionLabel}>{heading}</Text>
        <View style={styles.tzInline}>
          <Icon name="time-outline" size={14} color={tokens.textMuted} />
          <Text style={styles.tzLine} numberOfLines={1} testID={`${testID}-tz`}>
            {tzLabel}
          </Text>
        </View>
      </View>
      {rows.length > 0 ? (
        <View style={styles.timeWrap} testID={`${testID}-slot-list`}>
          {rows.map((row) => (
            <View key={row[0]} style={styles.timeRow}>
              {row.map((slot) => {
                const selected = slot === value;
                return (
                  <Pressable
                    key={slot}
                    accessibilityRole="button"
                    accessibilityLabel={slot}
                    accessibilityState={{ selected }}
                    onPress={() => onChange(slot)}
                    testID={`${testID}-slot-${slot}`}
                    style={[styles.timeItem, selected && styles.cellSelected]}
                  >
                    <Text style={[styles.cellText, selected && styles.cellTextSelected]}>{slot}</Text>
                  </Pressable>
                );
              })}
              {/* Keep the last row's slots the same width as the rows above. */}
              {Array.from({ length: COLUMNS - row.length }, (_, i) => (
                <View key={`pad-${i}`} style={styles.timeSpacer} />
              ))}
            </View>
          ))}
        </View>
      ) : (
        <Text style={[styles.tzLine, { paddingVertical: 12 }]} testID={`${testID}-empty`}>
          {emptyText}
        </Text>
      )}
    </View>
  );
}
