/**
 * ORCH-0821 — StreamingText
 * Shows a thinking indicator while Ari is generating a response.
 * #4420 (Seth): no lone caret in an empty pill. Before the first token the
 * bubble holds three pulsing dots beside the thinking orb, and the row keeps
 * the thread's screen gutter (space[4]) so the orb never touches the edge. Buffered MVP — real word-by-word
 * streaming is a Phase 1.5 enhancement.
 */

import React, { useEffect } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";

import { ariPalette, ariThread, color, materials, space } from "../../constants/designSystem";
import { AriOrb } from "./AriOrb";

export interface StreamingTextProps {
  visible: boolean;
}

export const StreamingText: React.FC<StreamingTextProps> = ({ visible }) => {
  const reduceMotion = useReducedMotion();
  const opacity = useSharedValue(1);

  useEffect(() => {
    if (visible && !reduceMotion) {
      opacity.value = withRepeat(
        withTiming(0.2, { duration: 600, easing: Easing.inOut(Easing.cubic) }),
        -1,
        true,
      );
    } else {
      opacity.value = 1;
    }
    return (): void => {
      cancelAnimation(opacity);
    };
  }, [visible, reduceMotion, opacity]);

  const cursorStyle = useAnimatedStyle(() => ({ opacity: opacity.value }));

  if (!visible) return null;

  return (
    <View
      style={styles.row}
      accessibilityLiveRegion="polite"
      accessibilityRole="text"
      accessibilityLabel="Ari is thinking"
    >
      <View style={styles.orbWrap}>
        <AriOrb size="sm" state="think" decorative />
      </View>
      <View style={styles.bubble} testID="ari-thinking-dots">
        <Animated.View style={[styles.dot, cursorStyle]} />
        <Animated.View style={[styles.dot, styles.dotMid]} />
        <Animated.View style={[styles.dot, cursorStyle]} />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingHorizontal: space[4],
  },
  orbWrap: {
    marginTop: 2,
    marginRight: ariThread.orbGap, // 6 (matches ChatBubble)
  },
  bubble: {
    // Android opaque equivalent; iOS/web keep glass + hairline (matches ChatBubble).
    backgroundColor:
      Platform.OS === "android" ? materials.pane.solidFill : color.fill.inset,
    borderTopLeftRadius: ariThread.bubbleTail, // 4 tail
    borderTopRightRadius: ariThread.bubbleRadius, // 16
    borderBottomLeftRadius: ariThread.bubbleRadius,
    borderBottomRightRadius: ariThread.bubbleRadius,
    paddingHorizontal: ariThread.bubblePadH, // 12 (was 14)
    paddingVertical: ariThread.bubblePadV, // 8 (was 9)
    overflow: "hidden",
    ...(Platform.OS === "android"
      ? {}
      : { borderWidth: 1, borderColor: color.line }),
    minWidth: 36,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space[1],
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: ariPalette.cursor,
  },
  dotMid: {
    opacity: 0.6,
  },
});

export default StreamingText;
