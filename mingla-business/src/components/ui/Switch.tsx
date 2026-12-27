/**
 * Switch — #4420 Graphite Glass (spec §3.2). A binary toggle: paper knob on
 * a paper track when on, a muted track when off. 51×31 (the iOS switch
 * size) so the hit target is 44 with hitSlop. Controlled.
 */

import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";

import { color, radius, shadow } from "../../constants/designSystem";

export interface SwitchProps {
  value: boolean;
  onValueChange: (next: boolean) => void;
  disabled?: boolean;
  accessibilityLabel: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export const SWITCH_WIDTH = 51;
export const SWITCH_HEIGHT = 31;
const KNOB = 27;

export const Switch: React.FC<SwitchProps> = ({ value, onValueChange, disabled = false, accessibilityLabel, testID, style }) => (
  <Pressable
    onPress={() => {
      if (!disabled) onValueChange(!value);
    }}
    // Web: Space flips it as it does a checkbox, and does not scroll. react-native-web
    // presses on Space for a button only; Return already works.
    // @ts-expect-error -- web only, so react-native's types leave it out.
    onKeyDown={(event: React.KeyboardEvent) => {
      if (event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat && !disabled) onValueChange(!value);
    }}
    disabled={disabled}
    hitSlop={{ top: 7, bottom: 7, left: 0, right: 0 }}
    accessibilityRole="switch"
    accessibilityLabel={accessibilityLabel}
    accessibilityState={{ checked: value, disabled }}
    // react-native-web reads only the aria name of a switch's state.
    aria-checked={value}
    testID={testID}
    style={[
      styles.track,
      { backgroundColor: value ? color.paper : color.fill.step },
      disabled ? styles.disabled : null,
      style,
    ]}
  >
    <View
      style={[
        styles.knob,
        shadow.paper,
        { backgroundColor: value ? color.ink : color.text1, alignSelf: value ? "flex-end" : "flex-start" },
      ]}
    />
  </Pressable>
);

const styles = StyleSheet.create({
  track: {
    width: SWITCH_WIDTH,
    height: SWITCH_HEIGHT,
    borderRadius: radius.full,
    padding: 2,
    justifyContent: "center",
  },
  knob: { width: KNOB, height: KNOB, borderRadius: radius.full },
  disabled: { opacity: 0.4 },
});
