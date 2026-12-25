/**
 * #5022 — a text field whose hint is never cut off.
 *
 * A native placeholder stays on one line (or stops at the field's height), so
 * with large text on a narrow phone its last words are lost. While the hint
 * fits, this is the plain field, untouched. When it needs more room, the same
 * words are drawn over the empty field on as many lines as they need, and the
 * field grows to hold them. Screen readers still read the native placeholder.
 */
import React, { forwardRef, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import type { LayoutChangeEvent, TextInputProps, TextStyle, ViewStyle } from "react-native";

export interface HintInputProps extends TextInputProps {
  /** For a host that draws the box itself: its usual height, and what the whole hint needs. */
  usualHeight?: number;
  onHintHeight?: (height: number) => void;
}

const size = (value: unknown): number => (typeof value === "number" ? value : 0);

export const HintInput = forwardRef<TextInput, HintInputProps>(function HintInput(
  { style, placeholder, placeholderTextColor, usualHeight, onHintHeight, ...input },
  ref,
) {
  const [needed, setNeeded] = useState(0);
  const look = (StyleSheet.flatten(style) ?? {}) as TextStyle;
  const rim = size(look.borderWidth);
  const padX = size(look.paddingHorizontal);
  const padY = size(look.paddingVertical);
  const tooTall = needed > (usualHeight ?? size(look.minHeight));
  const measure = (event: LayoutChangeEvent): void => {
    const height = Math.ceil(event.nativeEvent.layout.height) + 2 * (padY + rim);
    setNeeded(height);
    onHintHeight?.(height);
  };
  const box: ViewStyle | null = look.flex === undefined ? null : { flex: look.flex, height: look.height };
  const words: TextStyle = {
    fontFamily: look.fontFamily,
    fontSize: look.fontSize,
    fontWeight: look.fontWeight,
    lineHeight: look.lineHeight,
    letterSpacing: look.letterSpacing,
  };
  return (
    <View style={box}>
      <TextInput
        {...input}
        ref={ref}
        placeholder={placeholder}
        placeholderTextColor={tooTall ? "transparent" : placeholderTextColor}
        style={[style, tooTall ? { minHeight: needed } : null]}
      />
      {placeholder && !input.value ? (
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          aria-hidden
          style={[
            styles.hint,
            {
              paddingLeft: padX + rim,
              // Beside a country code there is little room: keep whole words whole.
              paddingRight: tooTall && usualHeight !== undefined ? 4 : padX + rim,
              paddingVertical: padY + rim,
            },
            input.multiline ? null : styles.middle,
            tooTall ? null : styles.unseen,
          ]}
        >
          <Text onLayout={measure} style={[words, { color: placeholderTextColor }]}>
            {placeholder}
          </Text>
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  hint: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  middle: { justifyContent: "center" },
  unseen: { opacity: 0 },
});
