import React, { useMemo, useRef } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import type { CalendarStyles } from "./styles";
import type { WallTime } from "./types";

export interface TimeListProps {
  value: WallTime | "";
  onChange: (time: WallTime) => void;
  stepMinutes?: 5 | 15 | 30;
  min?: WallTime;
  max?: WallTime;
  styles: CalendarStyles;
  testIDPrefix?: string;
  /** Beside the grid (wide datetime): as tall as the grid. */
  tall?: boolean;
  /** #4882: slots per row; every slot in a row is the same width. */
  columns?: number;
  /**
   * #4882: false lays the rows out flat for a host that already scrolls (a
   * scrolling sheet on Android hands a nested list's drag to the sheet, so the
   * inner list never moves). Default true: the list scrolls on its own.
   */
  scrolls?: boolean;
}

const pad = (n: number): string => String(n).padStart(2, "0");

export function timeSlots(step: number, min?: WallTime, max?: WallTime): WallTime[] {
  const slots: WallTime[] = [];
  for (let minutes = 0; minutes < 24 * 60; minutes += step) {
    const slot = `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
    if (min !== undefined && slot < min) continue;
    if (max !== undefined && slot > max) continue;
    slots.push(slot);
  }
  return slots;
}

/**
 * #4882: the slot the list opens on — the chosen time, or the last slot at or
 * before it when the chosen time is off the step (21:19 opens on 21:15).
 */
export function anchorSlot(slots: readonly WallTime[], value: WallTime | ""): WallTime | null {
  if (value === "" || slots.length === 0) return null;
  let anchor: WallTime = slots[0];
  for (const slot of slots) {
    if (slot > value) break;
    anchor = slot;
  }
  return anchor;
}

/** Scrollable HH:mm slots in rows of equal columns. Disabled slots are simply not offered. */
export function TimeList({ value, onChange, stepMinutes = 15, min, max, styles, testIDPrefix = "time", tall = false, columns = 4, scrolls = true }: TimeListProps): React.ReactElement {
  const slots = useMemo(() => timeSlots(stepMinutes, min, max), [stepMinutes, min, max]);
  const cols = Math.max(1, Math.floor(columns));
  const rows = useMemo(() => {
    const out: WallTime[][] = [];
    for (let i = 0; i < slots.length; i += cols) out.push(slots.slice(i, i + cols));
    return out;
  }, [slots, cols]);
  // #4882: open on the chosen time instead of 00:00. Scrolled once, when the
  // anchor's row first lays out, so a hand that scrolls afterwards wins.
  const anchor = anchorSlot(slots, value);
  const scrollRef = useRef<ScrollView | null>(null);
  const scrolledRef = useRef(false);
  const grid = (
      <View style={styles.timeWrap}>
        {rows.map((row) => {
          const holdsAnchor = anchor !== null && row.includes(anchor);
          return (
            <View
              key={row[0]}
              style={styles.timeRow}
              onLayout={
                holdsAnchor && scrolls
                  ? (event) => {
                      if (scrolledRef.current) return;
                      scrolledRef.current = true;
                      scrollRef.current?.scrollTo({ y: event.nativeEvent.layout.y, animated: false });
                    }
                  : undefined
              }
            >
              {row.map((slot) => {
                const selected = slot === value;
                return (
                  <Pressable
                    key={slot}
                    accessibilityRole="button"
                    accessibilityLabel={slot}
                    accessibilityState={{ selected }}
                    onPress={() => onChange(slot)}
                    testID={`${testIDPrefix}-${slot}`}
                    style={[styles.timeItem, selected && styles.cellSelected]}
                  >
                    <Text style={[styles.cellText, selected && styles.cellTextSelected]}>{slot}</Text>
                  </Pressable>
                );
              })}
              {/* Keep the last row's slots the same width as the rows above. */}
              {Array.from({ length: cols - row.length }, (_, i) => (
                <View key={`pad-${i}`} style={styles.timeSpacer} />
              ))}
            </View>
          );
        })}
      </View>
  );
  if (!scrolls) return <View testID={`${testIDPrefix}-list`}>{grid}</View>;
  return (
    <ScrollView
      ref={scrollRef}
      style={tall ? styles.timeListTall : styles.timeList}
      nestedScrollEnabled
      testID={`${testIDPrefix}-list`}
    >
      {grid}
    </ScrollView>
  );
}
