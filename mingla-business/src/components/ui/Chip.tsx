/**
 * Chip — the filter / tag chip (#4420), on = the selected material with its rim.
 *
 * Its own module so a screen that needs only a chip never loads
 * `react-native-reanimated` through the animated status pill (#4490: the venue
 * availability screen). `Pill.tsx` re-exports it, so every existing
 * `import { Chip } from "../ui/Pill"` is unchanged.
 */

import React from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";

import { ChoiceTick } from "./Checkbox";
import {
  color,
  materials,
  radius as radiusTokens,
  space,
  type,
} from "../../constants/designSystem";

export interface ChipProps {
  label: string;
  selected?: boolean;
  disabled?: boolean;
  error?: boolean;
  count?: number;
  onPress?: () => void;
  testID?: string;
  style?: StyleProp<ViewStyle>;
  /**
   * #4736 D1 / D4 — "choice": a single choice in a money flow (payout
   * country, bank). Unselected = outline only; selected = paper fill, ink
   * label and a tick (16.6:1 vs unselected). Filters keep the default tone.
   */
  tone?: "filter" | "choice";
}

export const Chip: React.FC<ChipProps> = ({ label, selected = false, disabled = false, error = false, count, onPress, testID, style, tone = "filter" }) => {
  const isChoice = tone === "choice";
  return (
  <Pressable
    onPress={disabled ? undefined : onPress}
    disabled={disabled || onPress === undefined}
    accessibilityRole={onPress !== undefined ? (isChoice ? "radio" : "button") : "text"}
    accessibilityState={isChoice ? { checked: selected, selected, disabled } : { selected, disabled }}
    accessibilityLabel={count !== undefined ? `${label}, ${count}` : label}
    testID={testID}
    style={[
      chipStyles.chip,
      isChoice ? chipStyles.choice : null,
      selected ? (isChoice ? chipStyles.choiceOn : chipStyles.on) : null,
      error ? chipStyles.error : null,
      disabled ? chipStyles.disabled : null,
      style,
    ]}
  >
    {isChoice && selected ? <ChoiceTick size={14} testID={testID !== undefined ? `${testID}-tick` : undefined} /> : null}
    <Text
      style={[
        chipStyles.label,
        isChoice ? chipStyles.choiceLabel : null,
        selected ? (isChoice ? chipStyles.choiceLabelOn : chipStyles.labelOn) : null,
      ]}
      numberOfLines={1}
    >
      {label}
    </Text>
    {count !== undefined ? (
      <Text style={[chipStyles.count, selected ? chipStyles.countOn : null]}>{count}</Text>
    ) : null}
  </Pressable>
  );
};

const chipStyles = StyleSheet.create({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    minHeight: 36,
    paddingHorizontal: space[3],
    borderRadius: radiusTokens.full,
    backgroundColor: color.fill.tile,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    alignSelf: "flex-start",
  },
  on: {
    backgroundColor: materials.selected.solidFill,
    borderColor: materials.selected.rim.edge,
    borderTopColor: materials.selected.rim.top ?? materials.selected.rim.edge,
  },
  // #4736 D1 — the money-flow choice pill.
  choice: {
    minHeight: 44,
    backgroundColor: color.transparent,
    borderWidth: 1,
    borderColor: materials.selected.choice.outline,
  },
  choiceOn: {
    backgroundColor: materials.selected.choice.fill,
    borderColor: materials.selected.choice.edge,
  },
  choiceLabel: { color: color.text1 },
  choiceLabelOn: { color: color.textOnSelected, fontWeight: "700" },
  error: { borderColor: color.errorLine },
  disabled: { opacity: 0.4 },
  label: { ...type.chip, color: color.text2 },
  labelOn: { color: color.textStrong },
  count: { ...type.caption, color: color.text3 },
  countOn: { color: color.textSelectedChipMeta },
});
