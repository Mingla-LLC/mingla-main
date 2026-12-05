/**
 * #4736 — the one payout-country row, shared by every country picker (the
 * setup Country step's `PayoutCountryList` and the bank setup sheet's
 * `BrandStripeCountryPicker`). Selected = paper fill, ink text and a tick
 * (D1: 16.6:1 against an unselected row), so the choice never rests on a
 * faint grey wash alone. Role radio with `checked`, min 52pt tall.
 *
 * Text-only (a drawn tick, no svg) so the lists stay free of the icon chunk.
 */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { color, materials, space, type } from "../../constants/designSystem";
import { ChoiceTick } from "../ui/Checkbox";

export interface CountryChoiceRowProps {
  /** Flag emoji or the ISO code, shown first. */
  lead: string;
  /** True when `lead` is a code (smaller caps), false for a flag. */
  leadIsCode?: boolean;
  name: string;
  sublabel?: string | null;
  currency: string | null;
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
  testID?: string;
  rowRef?: React.Ref<View>;
}

export const CountryChoiceRow: React.FC<CountryChoiceRowProps> = ({
  lead,
  leadIsCode = false,
  name,
  sublabel = null,
  currency,
  selected,
  disabled = false,
  onPress,
  testID,
  rowRef,
}) => (
  <Pressable
    ref={rowRef}
    testID={testID}
    accessibilityRole="radio"
    accessibilityState={{ checked: selected, selected, disabled }}
    aria-checked={selected}
    accessibilityLabel={currency !== null ? `${name}, ${currency}` : name}
    disabled={disabled}
    onPress={onPress}
    style={({ pressed }) => [
      styles.row,
      pressed && !selected ? styles.rowPressed : null,
      selected ? styles.rowSelected : null,
      // Read-only lists dim the other rows; the current country stays full strength.
      disabled && !selected ? styles.rowDisabled : null,
    ]}
  >
    <Text style={[leadIsCode ? styles.code : styles.flag, selected ? styles.textOn : null]}>{lead}</Text>
    <View style={styles.nameCol}>
      <Text style={[styles.name, selected ? styles.nameOn : null]} numberOfLines={2}>{name}</Text>
      {sublabel !== null ? <Text style={[styles.sub, selected ? styles.textOn : null]}>{sublabel}</Text> : null}
    </View>
    {currency !== null ? <Text style={[styles.currency, selected ? styles.textOn : null]}>{currency}</Text> : null}
    <View style={styles.tickSlot}>
      {selected ? <ChoiceTick size={16} testID={testID !== undefined ? `${testID}-tick` : undefined} /> : null}
    </View>
  </Pressable>
);

const styles = StyleSheet.create({
  row: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    gap: space[2],
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.line,
  },
  rowPressed: { backgroundColor: color.fill.pressed },
  rowSelected: { backgroundColor: materials.selected.choice.fill, borderBottomColor: materials.selected.choice.edge },
  rowDisabled: { opacity: 0.45 },
  flag: { fontSize: 20, width: 28 },
  code: { fontSize: type.caption.fontSize, fontWeight: "700", letterSpacing: 1.2, minWidth: 28, color: color.text3 },
  nameCol: { flex: 1, minWidth: 0 },
  name: { fontSize: type.body.fontSize, lineHeight: type.body.lineHeight, color: color.text1 },
  nameOn: { color: color.textOnSelected, fontWeight: "700" },
  sub: { fontSize: type.caption.fontSize, lineHeight: type.caption.lineHeight, color: color.text3 },
  currency: { fontSize: type.small.fontSize, color: color.text3 },
  textOn: { color: color.textOnSelected },
  tickSlot: { width: 20, alignItems: "center" },
});

export default CountryChoiceRow;
