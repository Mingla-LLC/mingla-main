// OfferingPremiumHeader — issue #4420, shared by #3281.
//
// The slim glass header: a frosted page-colour band that fades in once the
// cover has scrolled away (it also stops section headings colliding with
// the status bar), over the one chrome row. The pause control lives in the
// row, so nothing floats over the tickets. ParallaxCoverShell's premium frame
// mounts it, and so do the Explorer offering screens, which compose their own
// sheet around the cover (#3281). The caller owns the scroll: `solid` and
// `bandOpacity` come from premiumHeaderSolidAt.ts (usePremiumHeaderSolid).

import React from "react";
import {
  Animated,
  Platform,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import { OfferingChrome } from "./OfferingChrome";
import { desktopBlur } from "./OfferingGlassBar";
import {
  OfferingGlassBackdrop,
  glassBlurActive,
  glassFillAlpha,
  useOfferingGlass,
} from "./OfferingGlassContext";
import { ThemeEntranceAnimation } from "./ThemeEntranceAnimation";
import { type ResolvedTheme } from "./designTokens";
import {
  OFFERING_CHROME_Z,
  OFFERING_PREMIUM_HEADER_ROW,
} from "./offeringFrameMetrics";
import { boldFontFamily, hexToRgba, type ThemePalette } from "./themePalette";
import { useResponsiveLayout } from "./useResponsiveLayout";

// react-native-web honors `position: fixed`, which RN's ViewStyle omits.
type WebViewStyle = Omit<ViewStyle, "position"> & {
  position?: ViewStyle["position"] | "fixed";
};
const webStyle = (style: WebViewStyle): StyleProp<ViewStyle> =>
  style as StyleProp<ViewStyle>;

export interface OfferingPremiumHeaderProps {
  palette: ThemePalette;
  theme: ResolvedTheme;
  /** The theme motion's session key (its pause control sits in the row). */
  entranceAnimationKey: string;
  showMute: boolean;
  muted: boolean;
  onClose: () => void;
  onShare: () => void;
  onToggleMute: () => void;
  closeAccessibilityLabel?: string;
  hideCloseOnWeb?: boolean;
  /** true once the cover has scrolled away: the band shows, icons go plain. */
  solid: boolean;
  title: string | null;
  /** The band's and the title's opacity, following the scroll. */
  bandOpacity: Animated.Value | Animated.AnimatedInterpolation<number>;
  safeAreaTop: number;
  /** The header's testID (default "offering-glass-header"). */
  testID?: string;
  chromeTestID?: string;
}

export const OfferingPremiumHeader = ({
  palette,
  theme,
  entranceAnimationKey,
  showMute,
  muted,
  onClose,
  onShare,
  onToggleMute,
  closeAccessibilityLabel,
  hideCloseOnWeb = false,
  solid,
  title,
  bandOpacity,
  safeAreaTop,
  testID,
  chromeTestID,
}: OfferingPremiumHeaderProps) => {
  const { isDesktop, isWeb } = useResponsiveLayout();
  const glassMaterial = useOfferingGlass();
  const headerBlurred = glassBlurActive(glassMaterial, palette.glassTint);
  return (
    <View
      style={
        isWeb
          ? webStyle({ position: "fixed", top: 0, left: 0, right: 0, zIndex: OFFERING_CHROME_Z })
          : styles.headerNative
      }
      pointerEvents="box-none"
      testID={testID ?? "offering-glass-header"}
    >
      <Animated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          styles.band,
          {
            opacity: bandOpacity,
            borderBottomColor: palette.panelBorder,
            // No blur behind the band on native or mobile web, so it stays
            // near-opaque there; desktop web blurs what scrolls under it.
            // Phone web is fully opaque (issue #4420 audit): at 0.9 the
            // section heading and steppers scrolling under it ghosted through
            // beside the title (same rule as glassFillAlpha).
            // #4490 W3 fix 3 (W3-N26): native follows the one glass rule
            // (glassFillAlpha: Android always opaque, spec 06 §8; iOS opaque
            // unless a blur sits behind it). At 0.93 / 0.97 with no blur the
            // venue page's "Closed now / Opens 12:00" and price lines read
            // through the header beside the title at 375 pt.
            backgroundColor: palette.page.startsWith("#")
              ? hexToRgba(
                  palette.page,
                  // Phone web never blurs the band (desktopBlur(0) below), so it
                  // stays opaque whatever the material says; only desktop web
                  // lowers it, further when its blur is on (#4420 A-2).
                  Platform.OS === "web" ? (isDesktop ? (headerBlurred ? 0.72 : 0.78) : 1)
                    : glassFillAlpha({
                        platform: Platform.OS,
                        blurred: headerBlurred,
                        desktopWeb: false,
                      }),
                )
              : palette.page,
          },
          desktopBlur(isDesktop ? 1024 : 0),
        ]}
      >
        {/* The host app's injected blur (iOS), when it has one. */}
        <OfferingGlassBackdrop radius={0} tint={palette.glassTint} />
      </Animated.View>
      <View
        style={[
          styles.row,
          { paddingTop: (isDesktop ? 0 : safeAreaTop) + 8 },
          isDesktop ? styles.rowDesktop : null,
        ]}
        pointerEvents="box-none"
      >
        <OfferingChrome
          palette={palette}
          showMute={showMute}
          muted={muted}
          onClose={onClose}
          onShare={onShare}
          onToggleMute={onToggleMute}
          closeAccessibilityLabel={closeAccessibilityLabel}
          hideCloseOnWeb={hideCloseOnWeb}
          solid={solid}
          title={title}
          titleOpacity={bandOpacity}
          titleFontFamily={boldFontFamily(theme)}
          pauseSlot={
            <ThemeEntranceAnimation
              theme={theme}
              sessionKey={entranceAnimationKey}
              part="pauseButton"
              pauseTone={solid ? "plain" : "chrome"}
              pauseGlyphColor={solid ? palette.primaryText : "#FFFFFF"}
            />
          }
          testID={chromeTestID}
        />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  headerNative: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: OFFERING_CHROME_Z,
  },
  band: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  row: {
    paddingHorizontal: 16,
    paddingBottom: 8,
    minHeight: OFFERING_PREMIUM_HEADER_ROW,
  },
  rowDesktop: {
    paddingTop: 12,
    paddingHorizontal: 24,
    width: "100%",
    maxWidth: 1240,
    alignSelf: "center",
  },
});
