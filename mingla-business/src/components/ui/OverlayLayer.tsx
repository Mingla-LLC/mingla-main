/**
 * #4764 — the kit's overlay primitives, in one module to keep the eager web
 * bundle small.
 *
 * `OverlayLayer` is the kit's one transparent layer above the app window. Kit
 * pieces that must escape the view they are declared in (an anchored popover,
 * the top-dropdown TopSheet host, the Blast picker) sit on it instead of
 * opening React Native's bare `Modal` themselves. It draws NOTHING: no scrim,
 * no panel. The surface comes from `Material`, the backdrop from the caller.
 *
 * `Popover` is the kit's anchored popover (wide desktop web menus, the brand
 * menu): a full-screen tap-to-close catcher (no dim: a popover is not a
 * dialog) and the panel drawn with `Material kind="sheet"` plus the menu
 * shadow. Callers mount it only while open and pass the position.
 *
 * Screens never open a bare Modal (I-4764-OVERLAYS-USE-THE-KIT,
 * overlayKitOnly.issue4764.test.ts).
 */
import React from "react";
import { Modal as RNModal, Pressable, StyleSheet, View } from "react-native";

import { radius, shadow } from "../../constants/designSystem";

import { Material } from "./Material";

export interface OverlayLayerProps {
  visible: boolean;
  /** Android back button / iOS escape. */
  onRequestClose: () => void;
  /** Fires after the layer is fully gone (native). */
  onDismiss?: () => void;
  /** Draw under the Android status bar (full-height layers such as TopSheet). */
  statusBarTranslucent?: boolean;
  children: React.ReactNode;
}

export const OverlayLayer: React.FC<OverlayLayerProps> = (props) => (
  <RNModal transparent animationType="none" {...props} />
);

export interface PopoverProps {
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

export const Popover: React.FC<PopoverProps> = (p) => (
  <RNModal transparent animationType="none" visible onRequestClose={p.onClose}>
    <Pressable
      style={StyleSheet.absoluteFill}
      onPress={p.onClose}
      accessibilityLabel={p.closeLabel}
      accessibilityRole="button"
      testID={p.backdropTestID}
    />
    <View
      style={[
        { position: "absolute", borderRadius: radius.md, left: p.left, top: p.top, width: p.width, maxHeight: p.maxHeight },
        shadow.menu,
      ]}
      testID={p.testID}
    >
      <Material kind="sheet" radius={radius.md} style={p.surfaceStyle}>
        {p.children}
      </Material>
    </View>
  </RNModal>
);
