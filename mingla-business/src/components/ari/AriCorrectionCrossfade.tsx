/**
 * #4599 one checked answer — retires the amber "Corrected" chip. If a
 * streamed draft is ever swapped for the checked answer (`final.
 * replaces_streamed`, text-streaming mode only), the old words fade out while
 * the new ones fade in, in the same box, over 200 ms. Reduced motion: an
 * instant swap. Nothing is announced and no chip is shown: the done line and
 * trail carry what was fixed.
 */

import React, { useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, StyleSheet, View } from "react-native";

import { durations } from "../../constants/designSystem";
import { useReducedMotionNative } from "../../hooks/useReducedMotionNative";

export interface AriCorrectionCrossfadeProps {
  text: string;
  /** True once the streamed draft has been replaced by the checked answer. */
  replaced: boolean;
  render: (text: string) => React.ReactNode;
}

export const AriCorrectionCrossfade: React.FC<AriCorrectionCrossfadeProps> = ({
  text,
  replaced,
  render,
}) => {
  const reduced = useReducedMotionNative();
  const progress = useRef(new Animated.Value(1)).current;
  const shown = useRef(text);
  const running = useRef<Animated.CompositeAnimation | null>(null);
  const [previous, setPrevious] = useState<string | null>(null);

  useEffect(() => {
    if (text === shown.current) return;
    const old = shown.current;
    shown.current = text;
    running.current?.stop();
    if (!replaced || reduced || !old.trim()) {
      progress.setValue(1);
      setPrevious(null);
      return;
    }
    setPrevious(old);
    progress.setValue(0);
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: durations.normal,
      easing: Easing.linear,
      useNativeDriver: Platform.OS !== "web",
    });
    running.current = animation;
    animation.start(({ finished }) => {
      if (finished) setPrevious(null);
    });
  }, [progress, reduced, replaced, text]);

  useEffect(() => () => running.current?.stop(), []);

  if (previous === null) return <>{render(text)}</>;
  const fadeOut = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 0],
  });
  return (
    <View>
      <Animated.View style={{ opacity: progress }}>
        {render(text)}
      </Animated.View>
      <Animated.View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.overlay, { opacity: fadeOut }]}
      >
        {render(previous)}
      </Animated.View>
    </View>
  );
};

const styles = StyleSheet.create({
  overlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
  },
});

export default AriCorrectionCrossfade;
