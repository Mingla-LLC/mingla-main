/**
 * #4736 — the one tick, checkbox and terms row for every money flow.
 *
 * - `ChoiceTick`: a drawn tick (no svg runtime, so country lists and the
 *   setup flow stay free of the icon chunk).
 * - `Checkbox`: the 24×24 box. Off = 2px `controlOutline` frame (3.27:1);
 *   on = paper fill with an ink tick (D1). Never a plain white square.
 * - `TermsCheckboxRow`: the Organiser Terms row. The WHOLE row is the one
 *   control (min 64pt tall, role checkbox, aria-checked), with no nested
 *   button; "Read the full terms" is its own 44pt link below it. Once the
 *   terms are accepted it shows "You accepted the Organiser Terms ✓" as a
 *   static line, never a disabled empty box (the "tick doesn't respond" bug).
 */
import React from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { StyleProp, TextStyle, ViewStyle } from "react-native";

import { color, materials, radius, space, type } from "../../constants/designSystem";

const choice = materials.selected.choice;

export const ChoiceTick: React.FC<{ size?: number; tint?: string; testID?: string }> = ({
  size = 14,
  tint = color.textOnSelected,
  testID,
}) => (
  <View
    testID={testID}
    accessibilityElementsHidden
    importantForAccessibility="no-hide-descendants"
    style={[styles.tickBox, { width: size, height: size }]}
  >
    <View
      style={[
        styles.tickMark,
        {
          width: size * 0.42,
          height: size * 0.78,
          borderColor: tint,
          borderRightWidth: Math.max(2, Math.round(size / 6)),
          borderBottomWidth: Math.max(2, Math.round(size / 6)),
        },
      ]}
    />
  </View>
);

export const Checkbox: React.FC<{ checked: boolean; testID?: string }> = ({ checked, testID }) => (
  <View testID={testID} style={[styles.box, checked ? styles.boxOn : null]}>
    {checked ? <ChoiceTick size={14} testID={testID !== undefined ? `${testID}-tick` : undefined} /> : null}
  </View>
);

export interface TermsCheckboxRowProps {
  checked: boolean;
  onToggle: () => void;
  /** The terms are already accepted: show the accepted line, not a box. */
  accepted?: boolean;
  label: string;
  /** e.g. "You accepted the Organiser Terms". */
  acceptedLabel: string;
  /** "Read the full terms": its own link below the row. */
  readTermsLabel?: string;
  /** Screen-reader label for the link (defaults to `readTermsLabel`). */
  readTermsA11yLabel?: string;
  onReadTerms?: () => void;
  disabled?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
  labelStyle?: StyleProp<TextStyle>;
}

/** Web: a label click must toggle, never start a text selection. */
const noSelect = Platform.OS === "web" ? ({ userSelect: "none" } as unknown as TextStyle) : null;

/**
 * Web: react-native-web turns Space into a press only for button roles, so a
 * focused checkbox row ignored it. Toggle on Space (Enter and click already
 * press); preventDefault stops the page scrolling.
 */
const spaceKey = (onToggle: () => void, disabled: boolean) =>
  Platform.OS === "web"
    ? {
        onKeyDown: (e: { key?: string; preventDefault?: () => void }): void => {
          if (e.key !== " " && e.key !== "Spacebar") return;
          e.preventDefault?.();
          if (!disabled) onToggle();
        },
      }
    : null;

export const TermsCheckboxRow: React.FC<TermsCheckboxRowProps> = ({
  checked,
  onToggle,
  accepted = false,
  label,
  acceptedLabel,
  readTermsLabel,
  readTermsA11yLabel,
  onReadTerms,
  disabled = false,
  testID = "terms-row",
  style,
  labelStyle,
}) => (
  <View style={styles.wrap}>
    {accepted ? (
      <View
        testID={`${testID}-accepted`}
        accessible
        accessibilityRole="checkbox"
        accessibilityLabel={acceptedLabel}
        accessibilityState={{ checked: true, disabled: true }}
        aria-checked
        style={[styles.row, styles.rowAccepted, style]}
      >
        <View style={[styles.box, styles.boxOn]}>
          <ChoiceTick size={14} />
        </View>
        <Text style={[styles.label, noSelect, labelStyle]}>{acceptedLabel}</Text>
      </View>
    ) : (
      <Pressable
        testID={testID}
        accessibilityRole="checkbox"
        accessibilityLabel={label}
        accessibilityState={{ checked, disabled }}
        aria-checked={checked}
        disabled={disabled}
        onPress={onToggle}
        {...spaceKey(onToggle, disabled)}
        hitSlop={4}
        style={({ pressed }) => [
          styles.row,
          checked ? styles.rowOn : null,
          pressed && !disabled ? styles.rowPressed : null,
          disabled ? styles.rowDisabled : null,
          style,
        ]}
      >
        <Checkbox checked={checked} testID={`${testID}-box`} />
        <Text style={[styles.label, noSelect, labelStyle]} selectable={false}>
          {label}
        </Text>
      </Pressable>
    )}
    {readTermsLabel !== undefined && onReadTerms !== undefined ? (
      <Pressable
        testID={`${testID}-read`}
        accessibilityRole="link"
        accessibilityLabel={readTermsA11yLabel ?? readTermsLabel}
        onPress={onReadTerms}
        style={styles.readLink}
      >
        <Text style={styles.readLinkText}>{readTermsLabel}</Text>
      </Pressable>
    ) : null}
  </View>
);

const styles = StyleSheet.create({
  wrap: { gap: space[1] },
  tickBox: { alignItems: "center", justifyContent: "center" },
  tickMark: { transform: [{ rotate: "45deg" }], marginTop: -2 },
  box: {
    width: 24,
    height: 24,
    borderRadius: 7,
    borderWidth: 2,
    borderColor: choice.outline,
    alignItems: "center",
    justifyContent: "center",
  },
  boxOn: { backgroundColor: choice.fill, borderColor: choice.edge },
  row: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    paddingHorizontal: space[4],
    paddingVertical: space[3],
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.controlOutline,
  },
  rowOn: { borderColor: color.paper },
  rowAccepted: { borderColor: color.line, backgroundColor: color.fill.inset },
  rowPressed: { backgroundColor: color.fill.pressed },
  rowDisabled: { opacity: 0.5 },
  label: { flex: 1, fontSize: type.body.fontSize, lineHeight: type.body.lineHeight, color: color.text1 },
  readLink: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start", paddingHorizontal: space[1] },
  readLinkText: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    fontWeight: "600",
    color: color.text1,
    textDecorationLine: "underline",
  },
});

export default TermsCheckboxRow;
