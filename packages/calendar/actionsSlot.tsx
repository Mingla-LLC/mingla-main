/**
 * @mingla/calendar actions slot (#4832 rework 10). Lets a presenter pin the
 * surface's Clear / Done row OUTSIDE its scrolling body (a sheet's sticky
 * footer), so the commit control is on screen the moment the calendar opens,
 * however tall the grid and time list are.
 *
 * The surface still owns the draft and the commit: it only publishes what the
 * row needs (visibility, enabled state, labels and two stable handlers) through
 * `actionsSlot`, and stops drawing the row itself. The presenter renders
 * <CalendarActions> with the same buttons, labels, styles and testIDs.
 *
 * Eager-safe: this module imports no surface, grid, time list or keyboard code,
 * so the package's one lazy chunk stays lazy.
 */
import React, { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";

import { useCalendarConfig } from "./config";
import { createCalendarStyles, type CalendarStyles } from "./styles";
import type { CalendarConfig } from "./types";

export type CalendarActionsState = {
  /** The surface's testID; the buttons are `${testID}-clear` / `${testID}-done`. */
  testID: string;
  showClear: boolean;
  showDone: boolean;
  doneEnabled: boolean;
  clearLabel: string;
  doneLabel: string;
  onClear: () => void;
  onDone: () => void;
};

/** Receives the row's state from the surface; `null` when the surface unmounts. */
export type CalendarActionsSlot = (state: CalendarActionsState | null) => void;

/** The presenter's half: pass `slot` to the calendar, render `state` with <CalendarActions>. */
export function useCalendarActionsSlot(): { slot: CalendarActionsSlot; state: CalendarActionsState | null } {
  const [state, setState] = useState<CalendarActionsState | null>(null);
  return { slot: setState, state };
}

/** One Clear / Done button, shared by the surface's own row and <CalendarActions>. */
export function CalendarActionButton(props: {
  styles: CalendarStyles;
  testID: string;
  name: string;
  text: string;
  onPress: () => void;
  quiet?: boolean;
  disabled?: boolean;
}): React.ReactElement {
  const { styles } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.text}
      accessibilityState={{ disabled: props.disabled === true }}
      disabled={props.disabled}
      onPress={props.onPress}
      testID={`${props.testID}-${props.name}`}
      style={[
        styles.button,
        props.quiet === true ? styles.buttonQuiet : styles.buttonAccent,
        props.disabled === true && styles.buttonDisabled,
      ]}
    >
      <Text style={[styles.buttonText, props.quiet === true && styles.buttonTextQuiet]}>{props.text}</Text>
    </Pressable>
  );
}

/** The surface's Clear / Done row, drawn wherever the presenter pins it. */
export function CalendarActions(props: {
  state: CalendarActionsState | null;
  config?: CalendarConfig;
}): React.ReactElement | null {
  const config = useCalendarConfig(props.config);
  const styles = useMemo(() => createCalendarStyles(config.tokens), [config.tokens]);
  const { state } = props;
  if (state === null || (!state.showClear && !state.showDone)) return null;
  return (
    <View style={styles.footerButtons} testID={`${state.testID}-actions`}>
      {state.showClear ? (
        <CalendarActionButton styles={styles} testID={state.testID} name="clear" text={state.clearLabel} onPress={state.onClear} quiet />
      ) : null}
      {state.showDone ? (
        <CalendarActionButton
          styles={styles}
          testID={state.testID}
          name="done"
          text={state.doneLabel}
          onPress={state.onDone}
          disabled={!state.doneEnabled}
        />
      ) : null}
    </View>
  );
}
