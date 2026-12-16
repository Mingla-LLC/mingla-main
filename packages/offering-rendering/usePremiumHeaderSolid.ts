// issue #3281 — the glass header's scroll state for a page that owns its own
// scroll view (the Explorer offering screens compose their gorhom sheet
// around the cover instead of mounting ParallaxCoverShell). The same rule as
// the shell's premium frame: premiumHeaderSolidAt.ts.

import React from "react";
import { Animated } from "react-native";

import { OFFERING_PREMIUM_HEADER_ROW } from "./offeringFrameMetrics";
import { premiumPhoneSolidAt, premiumSolidChange } from "./premiumHeaderSolidAt";

export interface PremiumHeaderSolidState {
  /** true once the cover has scrolled away (flips once per crossing). */
  solid: boolean;
  /** The band's and the title's opacity, following the scroll. */
  bandOpacity: Animated.AnimatedInterpolation<number>;
  /** The scroll offset the header turns solid past. */
  threshold: number;
  onScrollY: (y: number) => void;
  /** The cover spacer's height (the scroll content's first child). */
  onCoverHeight: (height: number) => void;
  /** The scroll view's own height. */
  onViewportHeight: (height: number) => void;
  /** The scroll content's height (onContentSizeChange). */
  onContentHeight: (height: number) => void;
}

export function usePremiumHeaderSolid(args: {
  safeAreaTop: number;
  /** How far the sheet overlaps the cover. */
  seam: number;
}): PremiumHeaderSolidState {
  const scrollY = React.useRef(new Animated.Value(0)).current;
  const lastY = React.useRef(0);
  const [solid, setSolid] = React.useState(false);
  const solidRef = React.useRef(false);
  const [coverHeight, setCoverHeight] = React.useState(0);
  const [viewportHeight, setViewportHeight] = React.useState(0);
  const [contentHeight, setContentHeight] = React.useState(0);
  const threshold = premiumPhoneSolidAt({
    coverHeight,
    seam: args.seam,
    headerHeight: args.safeAreaTop + OFFERING_PREMIUM_HEADER_ROW,
    viewportHeight,
    contentHeight,
  });
  const settle = React.useCallback(
    (y: number): void => {
      const next = premiumSolidChange(solidRef.current, y, threshold);
      if (next !== null) {
        solidRef.current = next;
        setSolid(next);
      }
    },
    [threshold],
  );
  const onScrollY = React.useCallback(
    (y: number): void => {
      lastY.current = y;
      scrollY.setValue(y);
      settle(y);
    },
    [scrollY, settle],
  );
  // A page that grows or shrinks moves the threshold without a scroll: the
  // icons follow the band at the offset the page is already at.
  React.useEffect(() => {
    settle(lastY.current);
  }, [settle]);
  const bandOpacity = React.useMemo(
    () =>
      scrollY.interpolate({
        inputRange: [Math.max(0, threshold - 60), threshold],
        outputRange: [0, 1],
        extrapolate: "clamp",
      }),
    [scrollY, threshold],
  );
  return {
    solid,
    bandOpacity,
    threshold,
    onScrollY,
    onCoverHeight: setCoverHeight,
    onViewportHeight: setViewportHeight,
    onContentHeight: setContentHeight,
  };
}
