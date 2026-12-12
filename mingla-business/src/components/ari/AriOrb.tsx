/**
 * ORCH-0821 / #3355 / #4599 — AriOrb (three-ring kinetic identity), native.
 *
 * Ari's visual signature is deliberately simple: three crisp orange circles
 * without gradients, blur, glow, or spiritual imagery.
 *
 * #4599 — one `state` prop replaces `thinking: boolean` (design contract §5.1):
 *   idle     static
 *   listen   middle ring breathes 1 → 1.10, 1.2 s sine, alternate
 *   think    outer ghost ring 1 → 1.45 + fade, 1.6 s loop; core bobs ±0.75 px
 *   read     outer ring is a two-quadrant arc turning one way, 1.1 s linear
 *   revise   #4599: the arc turns BACK (counter-clockwise), 0.9 s inOut, and
 *            the core dips 1 → 0.85 → 1 in step ("going back over it")
 *   write    core beats 1 → 1.18, 0.5 s sine, alternate
 *   done     settles once (spring `settle`), then rests
 *   error    grey rings, red core, one ±2 px shake
 *   stopped  grey and still
 * Every loop is cancelled when the state changes. Reduced motion draws the
 * same marks still. The web build has its own CSS sibling (`AriOrb.web.tsx`)
 * because Business web stubs Reanimated.
 */

import React, { useEffect } from "react";
import { StyleSheet } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import { motion } from "../../constants/designSystem";
import {
  ARI_ORB_DIM_OPACITY,
  ARI_ORB_REVISE_MS,
  ARI_ORB_REVISE_STATIC_OPACITY,
  ARI_ORB_STATE_LABEL,
  ariOrbColors,
  HALO_MULT_PX,
  SIZE_PX,
  type AriOrbProps,
} from "./ariOrbShared";

export {
  HALO_MULT_PX,
  SIZE_PX,
  type AriOrbProps,
  type AriOrbSize,
  type AriOrbState,
} from "./ariOrbShared";

// Smooth, Apple-like easing — slower out, controlled in.
const PREMIUM_EASING = Easing.bezier(0.4, 0.0, 0.2, 1);
const SINE = Easing.inOut(Easing.sin);
/** #4599 revise — motion.easings.inOut, cubic-bezier(0.65, 0, 0.35, 1). */
const REVISE_EASING = Easing.bezier(0.65, 0, 0.35, 1);

export const AriOrb: React.FC<AriOrbProps> = ({
  size = "md",
  state = "idle",
  dimmed = false,
  accessibilityLabel,
  decorative = false,
}) => {
  const dim = SIZE_PX[size];
  const halo = HALO_MULT_PX[size];
  const reduceMotion = useReducedMotion();
  const colors = ariOrbColors(state);

  const entranceScale = useSharedValue(reduceMotion ? 1 : 0.7);
  const entranceOpacity = useSharedValue(reduceMotion ? 1 : 0);
  // One loop value (0..1) drives whichever state is live; `settle` drives the
  // one-shot done / error moves.
  const loop = useSharedValue(0);
  const settle = useSharedValue(1);

  useEffect(() => {
    if (reduceMotion) {
      entranceScale.value = 1;
      entranceOpacity.value = 1;
      return;
    }
    entranceScale.value = withSpring(1, motion.spring.entrance);
    entranceOpacity.value = withTiming(1, {
      duration: 300,
      easing: PREMIUM_EASING,
    });
    return (): void => {
      cancelAnimation(entranceScale);
      cancelAnimation(entranceOpacity);
    };
  }, [reduceMotion, entranceScale, entranceOpacity]);

  useEffect(() => {
    cancelAnimation(loop);
    cancelAnimation(settle);
    loop.value = 0;
    settle.value = 1;
    if (reduceMotion) return undefined;
    if (state === "listen") {
      loop.value = withRepeat(
        withTiming(1, { duration: 1200, easing: SINE }),
        -1,
        true,
      );
    } else if (state === "think") {
      loop.value = withRepeat(
        withTiming(1, { duration: 1600, easing: Easing.out(Easing.quad) }),
        -1,
        false,
      );
    } else if (state === "read") {
      loop.value = withRepeat(
        withTiming(1, { duration: 1100, easing: Easing.linear }),
        -1,
        false,
      );
    } else if (state === "revise") {
      loop.value = withRepeat(
        withTiming(1, { duration: ARI_ORB_REVISE_MS, easing: REVISE_EASING }),
        -1,
        false,
      );
    } else if (state === "write") {
      loop.value = withRepeat(
        withTiming(1, { duration: 500, easing: SINE }),
        -1,
        true,
      );
    } else if (state === "done") {
      settle.value = 0;
      settle.value = withSpring(1, motion.spring.settle);
    } else if (state === "error") {
      loop.value = withSequence(
        withTiming(1, { duration: 60 }),
        withTiming(-1, { duration: 60 }),
        withTiming(1, { duration: 60 }),
        withTiming(0, { duration: 60 }),
      );
    }
    return (): void => {
      cancelAnimation(loop);
      cancelAnimation(settle);
    };
  }, [loop, reduceMotion, settle, state]);

  const outerRingStyle = useAnimatedStyle(() => {
    const base = entranceOpacity.value;
    if (state === "think") {
      return {
        opacity: base * (0.7 - loop.value * 0.7),
        transform: [{ scale: entranceScale.value * (1 + loop.value * 0.45) }],
      };
    }
    if (state === "read") {
      return {
        opacity: base * 0.9,
        transform: [
          { scale: entranceScale.value },
          { rotate: `${loop.value * 360}deg` },
        ],
      };
    }
    if (state === "revise") {
      return {
        opacity: base * (reduceMotion ? ARI_ORB_REVISE_STATIC_OPACITY : 0.9),
        transform: [
          { scale: entranceScale.value },
          { rotate: `${loop.value * -360}deg` },
        ],
      };
    }
    if (state === "done") {
      return {
        opacity: base * (0.4 + settle.value * 0.1),
        transform: [
          { scale: entranceScale.value * (1.22 - settle.value * 0.22) },
        ],
      };
    }
    return {
      opacity: base * 0.4,
      transform: [{ scale: entranceScale.value }],
    };
  });

  const middleRingStyle = useAnimatedStyle(() => {
    const breathe = state === "listen" ? 1 + loop.value * 0.1 : 1;
    const settleScale = state === "done" ? 1.22 - settle.value * 0.22 : 1;
    const settleOpacity = state === "done" ? 0.4 + settle.value * 0.6 : 1;
    return {
      opacity: entranceOpacity.value * 0.7 * settleOpacity,
      transform: [{ scale: entranceScale.value * breathe * settleScale }],
    };
  });

  const coreStyle = useAnimatedStyle(() => {
    const beat = state === "write" ? 1 + loop.value * 0.18 : 1;
    const settleScale = state === "done" ? 0.7 + settle.value * 0.3 : 1;
    // 0.8 s bob inside the 1.6 s ripple: two sine periods per loop.
    const bob =
      state === "think" ? Math.sin(loop.value * Math.PI * 4) * 0.75 : 0;
    // #4599 revise — the core dips 1 → 0.85 → 1 once per arc turn.
    const dip =
      state === "revise" ? 1 - Math.sin(loop.value * Math.PI) * 0.15 : 1;
    return {
      opacity: entranceOpacity.value * dip,
      transform: [
        { translateY: bob },
        { scale: entranceScale.value * beat * settleScale },
      ],
    };
  });

  const hostShake = useAnimatedStyle(() => ({
    transform: [{ translateX: state === "error" ? loop.value * 2 : 0 }],
  }));

  return (
    <Animated.View
      style={[
        styles.host,
        { width: dim, height: dim, opacity: dimmed ? ARI_ORB_DIM_OPACITY : 1 },
        hostShake,
      ]}
      accessibilityRole={decorative ? undefined : "image"}
      accessibilityLabel={
        decorative
          ? undefined
          : (accessibilityLabel ?? ARI_ORB_STATE_LABEL[state])
      }
      accessibilityElementsHidden={decorative}
      importantForAccessibility={decorative ? "no-hide-descendants" : undefined}
    >
      <Animated.View
        pointerEvents="none"
        style={[
          styles.outerRing,
          {
            width: dim + halo * 2,
            height: dim + halo * 2,
            borderRadius: (dim + halo * 2) / 2,
            top: -halo,
            left: -halo,
            borderColor: colors.ring,
          },
          // §5.1 read — the outer ring is drawn as a two-quadrant arc.
          state === "read" || state === "revise" ? styles.readArc : null,
          outerRingStyle,
        ]}
      />
      <Animated.View
        pointerEvents="none"
        style={[
          styles.middleRing,
          {
            width: dim,
            height: dim,
            borderRadius: dim / 2,
            borderColor: colors.ring,
          },
          middleRingStyle,
        ]}
      />
      <Animated.View
        pointerEvents="none"
        style={[
          styles.core,
          {
            width: dim * 0.46,
            height: dim * 0.46,
            borderRadius: dim * 0.23,
            backgroundColor: colors.core,
            borderColor: colors.coreRim,
          },
          coreStyle,
        ]}
      />
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  host: {
    position: "relative",
    alignItems: "center",
    justifyContent: "center",
  },
  outerRing: {
    position: "absolute",
    borderWidth: 1.5,
    backgroundColor: "transparent",
  },
  readArc: {
    borderBottomColor: "transparent",
    borderLeftColor: "transparent",
  },
  middleRing: {
    position: "absolute",
    borderWidth: 2,
    backgroundColor: "transparent",
  },
  core: {
    position: "absolute",
    borderWidth: 1,
  },
});

export default AriOrb;
