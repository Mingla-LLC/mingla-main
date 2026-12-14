/**
 * #4764 — the kit's one transparent layer above the app window.
 *
 * Kit pieces that must escape the view they are declared in (an anchored
 * popover, the top-dropdown TopSheet host) sit on this instead of opening
 * React Native's bare `Modal` themselves. It draws NOTHING: no scrim, no
 * panel. The surface comes from `Material`, the backdrop from the caller
 * (Modal / Sheet / Popover). Screens never use this directly; they use
 * Modal, Sheet, TopSheet, Menu or Popover
 * (I-4764-OVERLAYS-USE-THE-KIT, overlayKitOnly.issue4764.test.ts).
 */
import React from "react";
import { Modal as RNModal } from "react-native";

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

export const OverlayLayer: React.FC<OverlayLayerProps> = ({
  visible,
  onRequestClose,
  onDismiss,
  statusBarTranslucent,
  children,
}) => (
  <RNModal
    visible={visible}
    transparent
    animationType="none"
    statusBarTranslucent={statusBarTranslucent}
    onRequestClose={onRequestClose}
    onDismiss={onDismiss}
  >
    {children}
  </RNModal>
);
