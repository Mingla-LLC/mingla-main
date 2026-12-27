/**
 * Switch — #4420 Graphite Glass (spec §3.2). A binary toggle: paper knob on
 * a paper track when on, a muted track when off. 51×31 (the iOS switch
 * size) so the hit target is 44 with hitSlop. Controlled.
 *
 * `scheme="light"` (#4928) paints it for the Host light theme (paper cards), from the same
 * `color.paperUi` tokens LIGHT_THEME uses: an ink track and white knob when on (LIGHT_THEME's
 * primaryFill / primaryText, as dark's paper track and ink knob are DARK_THEME's), the paper line
 * when off. The default stays the dark look, unchanged for every existing caller.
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
  /** The Host theme scheme the switch sits on. Default "dark". */
  scheme?: "dark" | "light";
}

export const SWITCH_WIDTH = 51;
export const SWITCH_HEIGHT = 31;
const KNOB = 27;

/** Track and knob colours per scheme, on and off. Exported for the render tests. */
export const SWITCH_COLORS = {
  dark: { onTrack: color.paper, onKnob: color.ink, offTrack: color.fill.step, offKnob: color.text1 },
  light: {
    onTrack: color.paperUi.text1,
    onKnob: color.paperUi.card,
    offTrack: color.paperUi.line,
    offKnob: color.paperUi.card,
  },
} as const;

export const Switch: React.FC<SwitchProps> = ({
  value,
  onValueChange,
  disabled = false,
  accessibilityLabel,
  testID,
  style,
  scheme = "dark",
}) => {
  const palette = SWITCH_COLORS[scheme];
  const flip = (): void => {
    if (!disabled) onValueChange(!value);
  };
  return (
    <Pressable
      onPress={flip}
      // Web: Space flips it as it does a checkbox, and does not scroll. react-native-web
      // presses on Space for a button only; Return already works.
      // @ts-expect-error -- web only, so react-native's types leave it out.
      onKeyDown={(event: React.KeyboardEvent) => {
        if (event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) flip();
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
        { backgroundColor: value ? palette.onTrack : palette.offTrack },
        disabled ? styles.disabled : null,
        style,
      ]}
    >
      <View
        style={[
          styles.knob,
          shadow.paper,
          { backgroundColor: value ? palette.onKnob : palette.offKnob, alignSelf: value ? "flex-end" : "flex-start" },
        ]}
      />
    </Pressable>
  );
};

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
