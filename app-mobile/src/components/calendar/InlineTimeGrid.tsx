/**
 * #4882 — the time step on its own: the same "Time" heading, zone and
 * four-column slot grid as the shared picker's date + time mode, for sheets
 * that already know the day (Likes "Today" and "This Weekend"). It replaces
 * the phone's own clock dial, so every schedule path picks a time the same way.
 */
import React, { useMemo } from 'react';
import { Text, View } from 'react-native';
import { TimeList, timeSlots } from '@mingla/calendar/TimeList';
import { createCalendarStyles } from '@mingla/calendar/styles';
import { formatTimezoneLabel } from '@mingla/calendar/core/labels';
import { todayInZone } from '@mingla/calendar/core/calendarDate';
import type { CalendarTokens, WallTime } from '@mingla/calendar/types';
import { Icon } from '../ui/Icon';
import { deviceTimeZone } from './explorerInlineCalendar';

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
  /** False when the host sheet already scrolls (see TimeList `scrolls`). */
  scrolls?: boolean;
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
  scrolls = true,
  testID = 'inline-time',
}: InlineTimeGridProps): React.ReactElement {
  const styles = useMemo(() => createCalendarStyles(tokens), [tokens]);
  const timeZone = deviceTimeZone();
  const tzLabel = formatTimezoneLabel(timeZone, todayInZone(timeZone), undefined);
  const hasSlots = timeSlots(stepMinutes, min).length > 0;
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
      {hasSlots ? (
        <TimeList
          value={value}
          onChange={onChange}
          stepMinutes={stepMinutes}
          min={min}
          columns={4}
          scrolls={scrolls}
          styles={styles}
          testIDPrefix={`${testID}-slot`}
        />
      ) : (
        <Text style={[styles.tzLine, { paddingVertical: 12 }]} testID={`${testID}-empty`}>
          {emptyText}
        </Text>
      )}
    </View>
  );
}
