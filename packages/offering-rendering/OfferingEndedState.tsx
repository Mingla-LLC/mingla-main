// #4969 (items 6 + 7, design E) — the ended look shared by the experience and
// event pages: an "Ended" pill on the date row and a desaturated, dimmed hero
// (grayscale 0.55, brightness 0.8). Pure: react-native + this package only
// (I-MOR-0827-PACKAGE-ISOLATION). Shown only when the shared ended verdict
// (offeringCurrency / resolveEventAcquisitionState) says "ended".

import { StyleSheet, Text, View } from "react-native";

import type { ThemePalette } from "./themePalette";

// No direct "react" import (the package's typecheck roots cannot resolve it,
// see offeringRenderingReact.ts); plain typed function components.
export interface OfferingEndedPillProps {
  palette: ThemePalette;
  testID?: string;
}

export const OfferingEndedPill = ({
  palette,
  testID = "issue-4969-ended-pill",
}: OfferingEndedPillProps) => (
  <View style={styles.pill} testID={testID} accessibilityRole="text" accessibilityLabel="Ended">
    <Text style={[styles.pillText, { color: palette.tertiaryText }]}>Ended</Text>
  </View>
);

/**
 * Lay over a hero (absolute fill, no touches). Grayscale 0.55 via a grey
 * saturation-blend layer (works on iOS and Android, where `filter: grayscale`
 * is Android-only) and brightness 0.8 via a 20% black layer.
 */
export const OfferingEndedHeroVeil = ({
  testID = "issue-4969-ended-hero-veil",
}: { testID?: string }) => (
  <View style={StyleSheet.absoluteFill} pointerEvents="none" testID={testID}>
    <View style={[StyleSheet.absoluteFill, styles.desaturate]} />
    <View style={[StyleSheet.absoluteFill, styles.dim]} />
  </View>
);

const styles = StyleSheet.create({
  pill: {
    alignSelf: "flex-start",
    height: 16,
    paddingHorizontal: 7,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.06)",
    justifyContent: "center",
  },
  pillText: { fontSize: 11, fontWeight: "600" },
  desaturate: { backgroundColor: "#808080", mixBlendMode: "saturation", opacity: 0.55 },
  dim: { backgroundColor: "rgba(0,0,0,0.2)" },
});
