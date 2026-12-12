/**
 * #4599 — AriOrb on Business web (design contract §5.1, §6 web constraint).
 *
 * Business web replaces Reanimated with a static stub, which is why Ari was
 * motionless on host.usemingla.com. This sibling animates the same seven
 * states (#4599: plus revise) with React Native Web's built-in keyframe style keys
 * (`animationKeyframes`, `animationDuration`, …): no new package, and it is
 * reached only from the lazy Ari route chunk. Reduced motion (the
 * `prefers-reduced-motion` media query, read through AccessibilityInfo) draws
 * the marks still.
 */

import React from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";

import { useReducedMotionNative } from "../../hooks/useReducedMotionNative";
import {
  ARI_ORB_DIM_OPACITY,
  ARI_ORB_REVISE_MS,
  ARI_ORB_REVISE_STATIC_OPACITY,
  ARI_ORB_STATE_LABEL,
  ariOrbColors,
  HALO_MULT_PX,
  SIZE_PX,
  type AriOrbProps,
  type AriOrbState,
} from "./ariOrbShared";

export {
  HALO_MULT_PX,
  SIZE_PX,
  type AriOrbProps,
  type AriOrbSize,
  type AriOrbState,
} from "./ariOrbShared";

/** RN Web keyframe style keys (not in React Native's ViewStyle type). */
type WebAnimation = ViewStyle & {
  animationKeyframes?: Record<string, Record<string, unknown>>[];
  animationDuration?: string;
  animationTimingFunction?: string;
  animationIterationCount?: string | number;
  animationDirection?: string;
  animationFillMode?: string;
};

const SINE = "cubic-bezier(0.37, 0, 0.63, 1)";
const OUT = "cubic-bezier(0.33, 1, 0.68, 1)";
const SETTLE = "cubic-bezier(0.34, 1.56, 0.64, 1)";
/** #4599 revise — motion.easings.inOut. */
const IN_OUT = "cubic-bezier(0.65, 0, 0.35, 1)";

const BREATH = [
  { "0%": { transform: "scale(1)" }, "100%": { transform: "scale(1.1)" } },
];
const RIPPLE = [
  {
    "0%": { transform: "scale(1)", opacity: 0.7 },
    "100%": { transform: "scale(1.45)", opacity: 0 },
  },
];
const BOB = [
  {
    "0%": { transform: "translateY(-0.75px)" },
    "100%": { transform: "translateY(0.75px)" },
  },
];
const SPIN = [
  {
    "0%": { transform: "rotate(0deg)" },
    "100%": { transform: "rotate(360deg)" },
  },
];
/** #4599 revise — the arc turns back, counter-clockwise. */
const SPIN_BACK = [
  {
    "0%": { transform: "rotate(0deg)" },
    "100%": { transform: "rotate(-360deg)" },
  },
];
/** #4599 revise — the core dips in step with the arc. */
const DIP = [
  {
    "0%": { opacity: 1 },
    "50%": { opacity: 0.85 },
    "100%": { opacity: 1 },
  },
];
const BEAT = [
  { "0%": { transform: "scale(1)" }, "100%": { transform: "scale(1.18)" } },
];
const RING_SETTLE = [
  {
    "0%": { transform: "scale(1.22)", opacity: 0.4 },
    "100%": { transform: "scale(1)", opacity: 0.7 },
  },
];
const CORE_SETTLE = [
  { "0%": { transform: "scale(0.7)" }, "100%": { transform: "scale(1)" } },
];
const SHAKE = [
  {
    "0%": { transform: "translateX(0)" },
    "25%": { transform: "translateX(2px)" },
    "50%": { transform: "translateX(-2px)" },
    "75%": { transform: "translateX(2px)" },
    "100%": { transform: "translateX(0)" },
  },
];

const loop = (
  keyframes: WebAnimation["animationKeyframes"],
  durationMs: number,
  timing: string,
  alternate: boolean,
): WebAnimation => ({
  animationKeyframes: keyframes,
  animationDuration: `${durationMs}ms`,
  animationTimingFunction: timing,
  animationIterationCount: "infinite",
  animationDirection: alternate ? "alternate" : "normal",
});

const once = (
  keyframes: WebAnimation["animationKeyframes"],
  durationMs: number,
  timing: string,
): WebAnimation => ({
  animationKeyframes: keyframes,
  animationDuration: `${durationMs}ms`,
  animationTimingFunction: timing,
  animationIterationCount: 1,
  animationFillMode: "both",
});

function partMotion(state: AriOrbState): {
  host?: WebAnimation;
  outer?: WebAnimation;
  middle?: WebAnimation;
  core?: WebAnimation;
} {
  switch (state) {
    case "listen":
      return { middle: loop(BREATH, 1200, SINE, true) };
    case "think":
      return {
        outer: loop(RIPPLE, 1600, OUT, false),
        core: loop(BOB, 800, SINE, true),
      };
    case "read":
      return { outer: loop(SPIN, 1100, "linear", false) };
    case "revise":
      return {
        outer: loop(SPIN_BACK, ARI_ORB_REVISE_MS, IN_OUT, false),
        core: loop(DIP, ARI_ORB_REVISE_MS, IN_OUT, false),
      };
    case "write":
      return { core: loop(BEAT, 500, SINE, true) };
    case "done":
      return {
        middle: once(RING_SETTLE, 360, SETTLE),
        core: once(CORE_SETTLE, 360, SETTLE),
      };
    case "error":
      return { host: once(SHAKE, 240, "linear") };
    case "idle":
    case "stopped":
      return {};
    default: {
      const unreachable: never = state;
      return unreachable;
    }
  }
}

const asStyle = (motionStyle: WebAnimation | undefined): ViewStyle | null =>
  motionStyle ?? null;

export const AriOrb: React.FC<AriOrbProps> = ({
  size = "md",
  state = "idle",
  dimmed = false,
  accessibilityLabel,
  decorative = false,
}) => {
  const dim = SIZE_PX[size];
  const halo = HALO_MULT_PX[size];
  const reduceMotion = useReducedMotionNative();
  const colors = ariOrbColors(state);
  const parts = reduceMotion ? {} : partMotion(state);
  return (
    <View
      // Remount the animated parts when the state changes so a one-shot
      // (done, error) plays from its first frame.
      key={state}
      style={[
        styles.host,
        { width: dim, height: dim, opacity: dimmed ? ARI_ORB_DIM_OPACITY : 1 },
        asStyle(parts.host),
      ]}
      accessibilityRole={decorative ? undefined : "image"}
      accessibilityLabel={
        decorative
          ? undefined
          : (accessibilityLabel ?? ARI_ORB_STATE_LABEL[state])
      }
      aria-hidden={decorative ? true : undefined}
    >
      <View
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
          state === "read" ? styles.readArc : null,
          state === "revise"
            ? reduceMotion
              ? styles.reviseArcStill
              : styles.readArc
            : null,
          asStyle(parts.outer),
        ]}
      />
      <View
        pointerEvents="none"
        style={[
          styles.middleRing,
          {
            width: dim,
            height: dim,
            borderRadius: dim / 2,
            borderColor: colors.ring,
          },
          asStyle(parts.middle),
        ]}
      />
      <View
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
          asStyle(parts.core),
        ]}
      />
    </View>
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
    opacity: 0.4,
    backgroundColor: "transparent",
  },
  readArc: {
    opacity: 0.9,
    borderBottomColor: "transparent",
    borderLeftColor: "transparent",
  },
  // #4599 revise, reduced motion: the arc stands still at 70 %.
  reviseArcStill: {
    opacity: ARI_ORB_REVISE_STATIC_OPACITY,
    borderBottomColor: "transparent",
    borderLeftColor: "transparent",
  },
  middleRing: {
    position: "absolute",
    borderWidth: 2,
    opacity: 0.7,
    backgroundColor: "transparent",
  },
  core: {
    position: "absolute",
    borderWidth: 1,
  },
});

export default AriOrb;
