/**
 * SendProgressBar — the 4 pt (list row) or 6 pt (report) bar under a paced
 * campaign's line. role progressbar, label "Sent 1,240 of 3,800". The fill eases
 * 600 ms as batches land; under reduced motion it jumps.
 */
import React, { useEffect, useRef } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";

import type { CampaignSendProgress } from "../../../services/marketing/emailDeliverabilityService";
import { progressBarA11y, progressFraction } from "../../../features/marketing/deliverabilityProgressCopy";
import { useDeliverabilityPalette } from "./deliverabilityPalette";
import { useReduceMotion } from "./useReduceMotion";
import type { HostScheme } from "../../../hooks/useHostTheme";

export interface SendProgressBarProps {
  progress: CampaignSendProgress;
  height?: number;
  scheme?: HostScheme;
  testID?: string;
}

export const SendProgressBar: React.FC<SendProgressBarProps> = ({
  progress,
  height = 4,
  scheme,
  testID = "send-progress-bar",
}) => {
  const palette = useDeliverabilityPalette(scheme);
  const reduce = useReduceMotion();
  const fraction = progressFraction(progress);
  const width = useRef(new Animated.Value(fraction)).current;
  useEffect(() => {
    if (reduce) {
      width.setValue(fraction);
      return;
    }
    Animated.timing(width, {
      toValue: fraction,
      duration: 600,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [fraction, reduce, width]);
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={progressBarA11y(progress)}
      accessibilityValue={{ min: 0, max: progress.total, now: progress.sent }}
      style={[styles.track, { height, backgroundColor: palette.progressTrack }]}
      testID={testID}
    >
      <Animated.View
        style={[
          styles.fill,
          {
            height,
            backgroundColor: palette.progressFill,
            width: width.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }),
          },
        ]}
        testID={`${testID}-fill`}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  track: { borderRadius: 999, overflow: "hidden", marginTop: 6, alignSelf: "stretch" },
  fill: { borderRadius: 999 },
});
