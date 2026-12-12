import React from "react";
import { Image, Platform, StyleSheet, View } from "react-native";
import { MINGLA_BUSINESS_LOGO } from "@mingla/brand-assets";

/**
 * #4420 — the Mingla Host lockup. The master is a 2000 square with the lockup
 * in the middle, so drawing the whole square in a 36 box left the mark about
 * 24 wide and soft. The frame below crops to the lockup's measured bounds
 * (x 307-1692, y 628-1371 of 2000). On web it draws the served vector master
 * (public/brand, byte-identical to packages/brand-assets per the #1001 parity
 * gate), so it is sharp at any density; native keeps the 2000px PNG master.
 *
 * #4764 Phase 1 — moved out of DesktopSidebar so the sign-in screen shows the
 * same logo.
 */
const LOGO_MASTER = 2000;
const LOGO_ART = { x: 307, y: 628, w: 1386, h: 744 } as const;
const LOGO_WEB_SOURCE = { uri: "/brand/mingla-business-logo.svg" };

/** Height of the cropped lockup at a given width. */
export const hostLogoHeight = (width: number): number => Math.round(LOGO_ART.h * (width / LOGO_ART.w));

export const HostLogo: React.FC<{ width: number; testID?: string }> = ({ width, testID }) => {
  const scale = width / LOGO_ART.w;
  const full = LOGO_MASTER * scale;
  // #4490 N63: if the served vector fails to load (a busy server, a cold
  // cache), fall back to the bundled PNG master so the box is never empty.
  const [webFailed, setWebFailed] = React.useState(false);
  const useWeb = Platform.OS === "web" && !webFailed;
  return (
    <View
      style={[styles.logoCrop, { width, height: hostLogoHeight(width) }]}
      accessibilityRole="image"
      accessibilityLabel="Mingla Host"
      testID={testID}
    >
      <Image
        source={useWeb ? LOGO_WEB_SOURCE : MINGLA_BUSINESS_LOGO}
        onError={useWeb ? () => setWebFailed(true) : undefined}
        style={{ position: "absolute", width: full, height: full, left: -LOGO_ART.x * scale, top: -LOGO_ART.y * scale }}
        resizeMode="contain"
        accessibilityIgnoresInvertColors
      />
    </View>
  );
};

const styles = StyleSheet.create({
  logoCrop: { overflow: "hidden" },
});
