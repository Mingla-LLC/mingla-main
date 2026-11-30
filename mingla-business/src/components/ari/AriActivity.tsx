/** Issue #3429 — event-backed Ari activity and terminal recovery. */

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  AlertCircle,
  ArrowUp,
  Cloud,
  Files,
  RotateCw,
  Search,
  Settings,
  Square,
} from "lucide-react-native";
import { AriOrb } from "./AriOrb";
import type { LucideIcon } from "lucide-react-native";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";

import {
  ariPalette,
  ariThread,
  color,
  materials,
  radius,
  space,
} from "../../constants/designSystem";
import type { AriActiveTurn } from "../../hooks/useAgentChat";
import type {
  AriActivityEvent,
  AriActivityEventType,
} from "../../services/ariTurnService";
import { captureAriTurnOutcome } from "../../services/ariPolishAnalytics";
import {
  ariActivityQueueDrainDelay,
  ariActivityTransitionDelay,
  nextAriActivityEvent,
} from "../../services/ariPaceChoreography";
import { ariWaitLabel } from "./ariWaitLabel";
import { activityLabelForEvent } from "./ariActivityLabel";

type VisiblePhase =
  | "sending"
  | Exclude<
      AriActivityEventType,
      | "accepted"
      | "response_ready"
      | "reconciliation_started"
      | "reconciliation_finished"
      | "stopped"
      | "failed"
    >;

const PHASES: Record<
  VisiblePhase,
  {
    label: string;
    /** #4420 round 3: Ari's own phases show the Ari orb, never a sparkle. */
    icon: LucideIcon | "orb";
    duration: number;
    motion: "translateY" | "opacity" | "scale" | "translateX" | "rotate";
  }
> = {
  sending: {
    label: "Sending your message…",
    icon: ArrowUp,
    duration: 900,
    motion: "translateY",
  },
  attachments_processing_started: {
    label: "Ari is reading your attachments…",
    icon: Files,
    duration: 1000,
    motion: "opacity",
  },
  model_started: {
    label: "Ari is thinking…",
    icon: "orb",
    duration: 1200,
    motion: "scale",
  },
  planning_started: {
    label: "Ari is building the plan…",
    icon: "orb",
    duration: 1000,
    motion: "scale",
  },
  research_started: {
    label: "Ari is checking public sources…",
    icon: Search,
    duration: 1200,
    motion: "translateX",
  },
  verification_started: {
    label: "Ari is verifying the result…",
    icon: Search,
    duration: 1000,
    motion: "opacity",
  },
  workspace_read_started: {
    label: "Ari is checking your workspace…",
    icon: Search,
    duration: 1200,
    motion: "translateX",
  },
  approved_action_started: {
    label: "Ari is working on the approved action…",
    icon: Settings,
    duration: 1600,
    motion: "rotate",
  },
  automated_retry_started: {
    label: "Ari is retrying…",
    icon: RotateCw,
    duration: 900,
    motion: "rotate",
  },
  finalizing_started: {
    label: "Ari is finishing up…",
    icon: "orb",
    duration: 800,
    motion: "opacity",
  },
};

const MotionIcon: React.FC<{ phase: VisiblePhase }> = ({ phase }) => {
  const reduced = useReducedMotion();
  const progress = useSharedValue(0);
  const config = PHASES[phase];
  const Icon = config.icon;

  useEffect(() => {
    cancelAnimation(progress);
    progress.value = 0;
    if (reduced) return;
    progress.value = withRepeat(
      withSequence(
        withTiming(1, {
          duration: config.duration / 2,
          easing: Easing.inOut(Easing.quad),
        }),
        withTiming(0, {
          duration: config.duration / 2,
          easing: Easing.inOut(Easing.quad),
        }),
      ),
      -1,
      false,
    );
    return () => cancelAnimation(progress);
  }, [config.duration, progress, reduced]);

  const animated = useAnimatedStyle(() => {
    const p = progress.value;
    if (config.motion === "opacity") return { opacity: 0.45 + p * 0.55 };
    if (config.motion === "scale")
      return { transform: [{ scale: 0.92 + p * 0.12 }] };
    if (config.motion === "translateX")
      return { transform: [{ translateX: -2 + p * 4 }] };
    if (config.motion === "rotate")
      return { transform: [{ rotate: `${p * 360}deg` }] };
    return { transform: [{ translateY: -p * 2 }] };
  });

  return (
    <Animated.View style={[styles.iconBox, animated]}>
      {Icon === "orb" ? (
        <AriOrb size="xs" thinking decorative />
      ) : (
        <Icon size={16} color={ariPalette.flame} strokeWidth={2} />
      )}
    </Animated.View>
  );
};

export const AriActivity: React.FC<{
  turn: AriActiveTurn;
  onStop: () => Promise<void> | void;
  onRetry: () => Promise<unknown> | void;
  onPlaybackComplete?: () => void;
  surface?: "main" | "website";
}> = ({ turn, onStop, onRetry, onPlaybackComplete, surface = "main" }) => {
  const [longWait, setLongWait] = useState(false);
  const [stopRequested, setStopRequested] = useState(false);
  const [waitDismissedUntil, setWaitDismissedUntil] = useState(0);
  const announcedEventId = useRef<string | null>(null);
  const orderedEvents = useMemo(
    () =>
      turn.events?.length
        ? [...turn.events].sort((left, right) => left.sequence - right.sequence)
        : turn.event
          ? [turn.event]
          : [],
    [turn.event, turn.events],
  );
  const [displayedEvent, setDisplayedEvent] = useState<AriActivityEvent | null>(
    orderedEvents[0] ?? null,
  );
  const displayedTurnId = useRef(turn.clientTurnId);
  const displayedAt = useRef(Date.now());
  const playbackCompleted = useRef(false);
  useEffect(() => {
    if (displayedTurnId.current !== turn.clientTurnId) {
      displayedTurnId.current = turn.clientTurnId;
      displayedAt.current = Date.now();
      playbackCompleted.current = false;
      setDisplayedEvent(orderedEvents[0] ?? null);
      return undefined;
    }
    if (!displayedEvent) {
      displayedAt.current = Date.now();
      setDisplayedEvent(orderedEvents[0] ?? null);
      return undefined;
    }
    const nextEvent = nextAriActivityEvent(orderedEvents, displayedEvent);
    if (!nextEvent) return undefined;
    const delay = ariActivityTransitionDelay({
      current: displayedEvent,
      next: nextEvent,
      currentShownAtMs: displayedAt.current,
      nowMs: Date.now(),
      sameTurn: true,
    });
    const apply = () => {
      displayedAt.current = Date.now();
      setDisplayedEvent(nextEvent);
    };
    if (delay === 0) {
      apply();
      return undefined;
    }
    const timer = setTimeout(apply, delay);
    return () => clearTimeout(timer);
  }, [displayedEvent, orderedEvents, turn.clientTurnId]);
  useEffect(() => {
    if (!turn.presentationTerminal || playbackCompleted.current) {
      return undefined;
    }
    if (nextAriActivityEvent(orderedEvents, displayedEvent)) return undefined;
    const delay = ariActivityQueueDrainDelay({
      current: displayedEvent,
      currentShownAtMs: displayedAt.current,
      nowMs: Date.now(),
      terminal: true,
    });
    const complete = () => {
      if (playbackCompleted.current) return;
      playbackCompleted.current = true;
      onPlaybackComplete?.();
    };
    if (!delay) {
      complete();
      return undefined;
    }
    const timer = setTimeout(complete, delay);
    return () => clearTimeout(timer);
  }, [
    displayedEvent,
    onPlaybackComplete,
    orderedEvents,
    turn.presentationTerminal,
  ]);
  const phase: VisiblePhase =
    displayedEvent?.event_type && displayedEvent.event_type in PHASES
      ? (displayedEvent.event_type as VisiblePhase)
      : "sending";
  // P2-7: "Reconnecting to Ari…" only while canonical reconciliation is real;
  // a pending Stop keeps the last truthful label.
  // #3355 P3: a reachable server still running the turn is "still thinking".
  const label = ariWaitLabel(
    turn,
    activityLabelForEvent(
      displayedEvent?.event_type ?? null,
      displayedEvent?.detail,
    ) ?? PHASES[phase].label,
  );
  const terminal =
    turn.delivery === "stopped" ||
    turn.delivery === "failed" ||
    (!!turn.accepted && !!turn.errorMessage && turn.delivery === "sent");

  useEffect(() => {
    setLongWait(false);
    setStopRequested(false);
    const remaining = Math.max(0, turn.startedAt + 15_000 - Date.now());
    const timer = setTimeout(() => {
      if (Date.now() >= waitDismissedUntil) setLongWait(true);
    }, remaining);
    return () => clearTimeout(timer);
  }, [turn.clientTurnId, turn.startedAt, waitDismissedUntil]);

  useEffect(() => {
    if (terminal) {
      AccessibilityInfo.announceForAccessibility(
        turn.errorMessage ?? "Ari stopped. Your message is still here.",
      );
      return;
    }
    const eventId = displayedEvent?.id ?? `${turn.clientTurnId}-${label}`;
    const timer = setTimeout(() => {
      if (announcedEventId.current === eventId) return;
      announcedEventId.current = eventId;
      AccessibilityInfo.announceForAccessibility(label);
    }, 500);
    return () => clearTimeout(timer);
  }, [
    displayedEvent?.id,
    label,
    terminal,
    turn.clientTurnId,
    turn.errorMessage,
  ]);

  const icon = useMemo(() => {
    if (turn.reconciling)
      return (
        <View style={styles.iconBox}>
          <Cloud size={16} color={ariPalette.flame} />
        </View>
      );
    if (turn.delivery === "stopped")
      return (
        <View style={styles.iconBox}>
          <Square size={16} color={ariPalette.flame} />
        </View>
      );
    if (terminal)
      return (
        <View style={styles.iconBox}>
          <AlertCircle size={16} color={ariPalette.flame} />
        </View>
      );
    return <MotionIcon phase={phase} />;
  }, [phase, terminal, turn.delivery, turn.reconciling]);

  if (terminal) {
    return (
      <View style={styles.callout} accessibilityRole="alert">
        <View style={styles.labelRow}>
          {icon}
          <Text style={styles.label}>{turn.errorMessage}</Text>
        </View>
        <Pressable
          style={styles.primaryAction}
          accessibilityRole="button"
          accessibilityLabel="Try again"
          onPress={() => void onRetry()}
        >
          <RotateCw size={16} color={color.ink} />
          <Text style={styles.primaryActionText}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.callout} accessibilityLiveRegion="polite">
      <View style={styles.labelRow}>
        {icon}
        <Text style={styles.label}>{label}</Text>
      </View>
      {!turn.stoppable ? null : longWait ? (
        <View style={styles.longWait}>
          <Text style={styles.longWaitText}>
            This is taking longer than usual. You can keep waiting or stop Ari.
          </Text>
          <View style={styles.actionRow}>
            <Pressable
              style={styles.secondaryAction}
              accessibilityRole="button"
              accessibilityLabel="Keep waiting"
              onPress={() => {
                setLongWait(false);
                setWaitDismissedUntil(Date.now() + 30_000);
              }}
            >
              <Text style={styles.secondaryActionText}>Keep waiting</Text>
            </Pressable>
            <Pressable
              style={[styles.primaryAction, stopRequested && styles.disabled]}
              accessibilityRole="button"
              accessibilityLabel={stopRequested ? "Stop requested" : "Stop Ari"}
              accessibilityState={{ disabled: stopRequested }}
              disabled={stopRequested}
              onPress={() => {
                setStopRequested(true);
                captureAriTurnOutcome({ surface, outcome: "cancelled" });
                void onStop();
              }}
            >
              <Square size={15} color={color.ink} />
              <Text style={styles.primaryActionText}>Stop Ari</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <Pressable
          style={[styles.stopControl, stopRequested && styles.disabled]}
          accessibilityRole="button"
          accessibilityLabel={
            stopRequested
              ? "Stop requested"
              : turn.accepted
                ? "Stop Ari"
                : "Stop sending"
          }
          accessibilityState={{ disabled: stopRequested }}
          disabled={stopRequested}
          onPress={() => {
            setStopRequested(true);
            void onStop();
          }}
        >
          <Text style={styles.stopText}>
            {turn.accepted ? "Stop Ari" : "Stop sending"}
          </Text>
        </Pressable>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  callout: {
    marginLeft: 24 + ariThread.orbGap,
    minHeight: ariThread.activityMinH,
    maxWidth: ariThread.bubbleMaxWidth,
    borderRadius: ariThread.bubbleRadius,
    borderTopLeftRadius: ariThread.bubbleTail,
    borderWidth: Platform.OS === "android" ? 0 : 1,
    borderColor: color.line,
    backgroundColor:
      Platform.OS === "android" ? materials.pane.solidFill : color.fill.tile,
    overflow: "hidden",
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    gap: space[2],
  },
  labelRow: {
    minHeight: 28,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
  },
  iconBox: {
    width: 16,
    height: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  label: {
    flex: 1,
    color: color.text1,
    fontSize: ariThread.labelFont,
    lineHeight: ariThread.labelLine,
    fontWeight: "500",
  },
  stopControl: {
    minWidth: 88,
    minHeight: 44,
    alignSelf: "flex-end",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space[2],
  },
  stopText: {
    color: color.text1,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
  },
  longWait: { gap: space[2] },
  longWaitText: { color: color.text2, fontSize: 14, lineHeight: 20 },
  actionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space[2],
    justifyContent: "flex-end",
  },
  secondaryAction: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: space[4],
  },
  secondaryActionText: {
    color: color.text1,
    fontSize: 14,
    fontWeight: "600",
  },
  primaryAction: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space[1],
    paddingHorizontal: space[4],
    borderRadius: radius.md,
    backgroundColor: color.paper,
  },
  primaryActionText: {
    color: color.ink,
    fontSize: 14,
    fontWeight: "700",
  },
  disabled: { opacity: 0.45 },
});

export default AriActivity;
