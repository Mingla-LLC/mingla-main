/**
 * #4764 — the kit's anchored popover (wide desktop web menus, the brand menu).
 *
 * One transparent `OverlayLayer`, a full-screen tap-to-close catcher (no dim:
 * a popover is not a dialog), and the panel drawn with `Material kind="sheet"`
 * plus the menu shadow. Callers pass the position; the content is theirs.
 */
import React from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { radius, shadow } from "../../constants/designSystem";

import { Material } from "./Material";
import { OverlayLayer } from "./OverlayLayer";

export interface PopoverProps {
  visible: boolean;
  onClose: () => void;
  left: number;
  top: number;
  width: number;
  maxHeight?: number;
  /** Screen-reader label for the tap-outside catcher. */
  closeLabel: string;
  testID?: string;
  backdropTestID?: string;
  /** Extra style for the Material surface (padding, flexShrink). */
  surfaceStyle?: React.ComponentProps<typeof Material>["style"];
  children: React.ReactNode;
}

export const Popover: React.FC<PopoverProps> = ({
  visible,
  onClose,
  left,
  top,
  width,
  maxHeight,
  closeLabel,
  testID,
  backdropTestID,
  surfaceStyle,
  children,
}) => {
  if (!visible) return null;
  return (
    <OverlayLayer visible onRequestClose={onClose}>
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={onClose}
        accessibilityLabel={closeLabel}
        accessibilityRole="button"
        testID={backdropTestID}
      />
      <View
        style={[styles.popover, shadow.menu, { left, top, width, maxHeight }]}
        testID={testID}
      >
        <Material kind="sheet" radius={radius.md} style={surfaceStyle}>
          {children}
        </Material>
      </View>
    </OverlayLayer>
  );
};

const styles = StyleSheet.create({
  popover: { position: "absolute", borderRadius: radius.md },
});
