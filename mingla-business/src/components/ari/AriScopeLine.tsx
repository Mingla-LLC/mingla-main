/**
 * #4599 one checked answer — the scope line (design: "Answer first, then
 * scope").
 *
 * When Ari checked only part of what the question covers, a quiet line under
 * the answer says so ("Checked Harmattan Club only") and, on the latest
 * answer, offers the rest as a real button ("Check all 76") that sends the
 * server's follow-up as the host's next message, through the same path as the
 * next-prompt chips. The scope comes from the server's read record
 * (`structured.scope`), never from Ari's wording.
 *
 * Layout: 13/18 500 text2, info-circle 14, padding 8 × 10, radius 12, 1 px
 * line border; 12 above (proseToCard), 10 below. Button: secondary pill, 36
 * high, 44 hit target.
 * Motion: after the answer reveal ends, opacity 0 → 1 and translateY 4 → 0,
 * 180 ms out; reduced motion: opacity only, 120 ms.
 */

import React, { useEffect, useRef } from "react";
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  ariThread,
  durations,
  radius,
  space,
} from "../../constants/designSystem";
import { useReducedMotionNative } from "../../hooks/useReducedMotionNative";
import { Info } from "./ariAnswerIcons";
import { ariOneAnswerTokens, useAriTheme } from "./ariTheme";
import {
  ariScopeButtonLabel,
  ariScopeText,
  type AriAnswerScope,
} from "./ariTurnModel";

const SCOPE_ENTER_MS = 180;
/** easings.out, built when used (some test doubles of react-native carry
 *  no Easing at module load). */
const easeOut = (): ((t: number) => number) => Easing.bezier(0.33, 1, 0.68, 1);
/** The 36 px pill reaches the 44 px target. */
const BUTTON_HIT_SLOP = { top: 4, bottom: 4, left: 4, right: 4 } as const;
/** The 36 px scope button (design spacing table). */
const SCOPE_BUTTON_H = 36;

export interface AriScopeLineProps {
  scope: AriAnswerScope;
  /** Only the latest answer offers "Check all N". */
  showButton: boolean;
  disabled?: boolean;
  /** Sends the follow-up as the host's next message. */
  onSend?: (message: string) => void;
  /** Animate in (a freshly revealed answer); history renders still. */
  animate?: boolean;
  /** Wait for the answer reveal to finish before entering. */
  enterDelayMs?: number;
}

export const AriScopeLine: React.FC<AriScopeLineProps> = ({
  scope,
  showButton,
  disabled = false,
  onSend,
  animate = false,
  enterDelayMs = 0,
}) => {
  const theme = useAriTheme();
  const reduced = useReducedMotionNative();
  const progress = useRef(new Animated.Value(animate ? 0 : 1)).current;
  useEffect(() => {
    if (!animate) {
      progress.setValue(1);
      return undefined;
    }
    const animation = Animated.timing(progress, {
      toValue: 1,
      delay: Math.max(0, enterDelayMs),
      duration: reduced ? durations.fast : SCOPE_ENTER_MS,
      easing: reduced ? Easing.linear : easeOut(),
      useNativeDriver: Platform.OS !== "web",
    });
    animation.start();
    return () => animation.stop();
  }, [animate, enterDelayMs, progress, reduced]);
  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [reduced ? 0 : 4, 0],
  });
  const text = ariScopeText(scope);
  const buttonLabel = ariScopeButtonLabel(scope);
  return (
    <Animated.View
      style={[
        styles.wrap,
        { borderColor: theme.line },
        { opacity: progress, transform: [{ translateY }] },
      ]}
      testID="ari-scope-line"
    >
      <View
        style={styles.icon}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Info size={ariOneAnswerTokens.scopeIcon} color={theme.text2} strokeWidth={2} />
      </View>
      <Text style={[styles.text, { color: theme.text2 }]} numberOfLines={2}>
        {text}
      </Text>
      {showButton && onSend ? (
        <Pressable
          onPress={() => onSend(scope.message)}
          disabled={disabled}
          hitSlop={BUTTON_HIT_SLOP}
          style={({ pressed }) => [
            styles.button,
            { borderColor: theme.lineStrong },
            pressed && styles.pressed,
            disabled && styles.disabled,
          ]}
          accessibilityRole="button"
          accessibilityLabel={`${buttonLabel} brands`}
          accessibilityState={{ disabled }}
          testID="ari-scope-check-all"
        >
          <Text
            style={[styles.buttonText, { color: theme.text1 }]}
            numberOfLines={1}
          >
            {buttonLabel}
          </Text>
        </Pressable>
      ) : null}
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  wrap: {
    marginTop: ariThread.proseToCard,
    // The action row below adds its own answerToActions (8); together 10.
    marginBottom: ariOneAnswerTokens.scopeBelow - ariThread.answerToActions,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingVertical: ariOneAnswerTokens.scopePadV,
    paddingHorizontal: ariOneAnswerTokens.scopePadH,
    borderRadius: ariOneAnswerTokens.scopeRadius,
    borderWidth: 1,
    alignSelf: "stretch",
    maxWidth: ariThread.bubbleMaxWidth,
  },
  icon: {
    width: ariOneAnswerTokens.scopeIcon,
    height: ariOneAnswerTokens.scopeIcon,
  },
  text: {
    flex: 1,
    minWidth: 0,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
  },
  button: {
    height: SCOPE_BUTTON_H,
    justifyContent: "center",
    paddingHorizontal: ariThread.chipPadH,
    borderRadius: radius.full,
    borderWidth: 1,
  },
  buttonText: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
  },
  pressed: {
    opacity: 0.7,
  },
  disabled: {
    opacity: 0.4,
  },
});

export default AriScopeLine;
