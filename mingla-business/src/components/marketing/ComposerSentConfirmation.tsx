/**
 * ComposerSentConfirmation — full-screen overlay shown after Schedule /
 * Send-now succeeds. Explicit user-acknowledged dismissal (no auto-dismiss)
 * — the operator taps "View in Campaigns" (primary, navigates to the list)
 * or "Stay here" (secondary, just closes the overlay).
 *
 * Card uses a solid dark background (NOT the translucent profile tint)
 * so it reads as a confident "you're done" surface, not as a glass
 * peek-through.
 *
 * ORCH-0891 M3 — Premium animation per DESIGN_SPEC §7:
 *   1. Card slides up + fades in (260ms ease-out).
 *   2. Success icon scales 0.4 → 1.15 → 1.0 with spring-settle.
 *   3. Radial accent.warm pulse (single circle, 0.5 → 3.0 scale, 800ms)
 *      emanates from the icon centre.
 *   4. Title fades in (delayed 200ms after icon).
 *   5. CTAs fade in (delayed 400ms).
 *   6. Native haptic burst (Haptics.notificationAsync(Success)) on mount.
 *
 * Reduced motion fallback: skip all scale/pulse — just fade icon + copy
 * + CTAs at final values per WCAG SC 2.3.3.
 */

import React, { useEffect } from "react";
import {
  AccessibilityInfo,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Animated, {
  Easing,
  useReducedMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import * as Haptics from "expo-haptics";

import { Icon } from "../ui/Icon";
import { color, radius, scrim, space, type } from "../../constants/designSystem";
import {
  partialSendLine,
  sentChannelRow,
  sentGroupTitle,
  unpricedSmsLine,
  type SentChannelResult,
} from "../../services/marketing/campaignSendCopy";
import { CHANNEL_LABEL } from "./ChannelTabs";
import { HOLD_SAVED_BODY, HOLD_SAVED_TITLE } from "../../features/marketing/deliverabilityLabels";

export interface ComposerSentConfirmationProps {
  visible: boolean;
  isSendNow: boolean;
  /** Book send-now recipients held for their permitted local SMS window. */
  deferredRecipientCount?: number;
  /** Book recipients who became ineligible after the sealed confirmation. */
  skippedRecipientCount?: number;
  /** #3682 — send-now recipients the provider accepted. */
  deliveredRecipientCount?: number;
  /** #3682 — send-now recipients the provider turned down (partial send). */
  failedRecipientCount?: number;
  /** #4273 — texts skipped because Mingla can't text that country yet. */
  unpricedRecipientCount?: number;
  /**
   * #4972 — a send-now email the server paces (deliverabilityCopy.pacedSentNote):
   * it goes out gradually and says when it should finish, instead of "under a
   * minute". Null or absent keeps the usual copy.
   */
  pacedNote?: string | null;
  /**
   * #4972 — the send was saved while the brand's email is paused: it waits like a scheduled
   * send and goes out once the pause is lifted (deliverabilityCopy.HOLD_SAVED_*).
   */
  held?: boolean;
  /**
   * #4656 — one entry per method that went out. With two or more, the sheet
   * shows one row per method (Email · Sending now, SMS · Held) instead of one
   * sentence that could only describe the lead method.
   */
  channelResults?: readonly SentChannelResult[];
  /** Closes the overlay only — leaves the operator on the composer route. */
  onDismiss: () => void;
  /** Closes the overlay AND navigates to the campaigns list. */
  onViewInCampaigns: () => void;
}

export const ComposerSentConfirmation: React.FC<ComposerSentConfirmationProps> = ({
  visible,
  isSendNow,
  deferredRecipientCount = 0,
  skippedRecipientCount = 0,
  deliveredRecipientCount = 0,
  failedRecipientCount = 0,
  unpricedRecipientCount = 0,
  pacedNote = null,
  held = false,
  channelResults = [],
  onDismiss,
  onViewInCampaigns,
}) => {
  // Reanimated 4 ships `useReducedMotion` which reads the platform's
  // accessibility setting; on web it falls back to the prefers-reduced-
  // motion media query.
  const reducedMotion = useReducedMotion();

  const iconScale = useSharedValue(reducedMotion ? 1 : 0.4);
  const iconOpacity = useSharedValue(reducedMotion ? 1 : 0);
  const pulseScale = useSharedValue(0.5);
  const pulseOpacity = useSharedValue(reducedMotion ? 0 : 0.5);
  const copyOpacity = useSharedValue(reducedMotion ? 1 : 0);
  const ctaOpacity = useSharedValue(reducedMotion ? 1 : 0);

  useEffect(() => {
    if (!visible) {
      // Reset to entry state so a re-open re-animates from scratch.
      iconScale.value = reducedMotion ? 1 : 0.4;
      iconOpacity.value = reducedMotion ? 1 : 0;
      pulseScale.value = 0.5;
      pulseOpacity.value = reducedMotion ? 0 : 0.5;
      copyOpacity.value = reducedMotion ? 1 : 0;
      ctaOpacity.value = reducedMotion ? 1 : 0;
      return;
    }

    // Native-only haptic burst on mount. Per DESIGN_SPEC §7.1 step 4.
    if (Platform.OS !== "web") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      // Defensive: also announce the success for screen-reader users.
      AccessibilityInfo.announceForAccessibility(
        held ? "Campaign saved" : isSendNow ? "Campaign sent" : "Campaign scheduled",
      );
    }

    if (reducedMotion) {
      // Reduce-motion path: fade everything in over 200ms with no scale
      // or pulse. Per WCAG SC 2.3.3.
      iconOpacity.value = withTiming(1, { duration: 200 });
      copyOpacity.value = withTiming(1, { duration: 200 });
      ctaOpacity.value = withTiming(1, { duration: 200 });
      return;
    }

    // Icon: scale 0.4 → 1.15 → 1.0, opacity 0 → 1
    iconScale.value = withSequence(
      withTiming(1.15, {
        duration: 200,
        easing: Easing.bezier(0.33, 1, 0.68, 1),
      }),
      withSpring(1.0, { damping: 8, stiffness: 100 }),
    );
    iconOpacity.value = withTiming(1, { duration: 200 });

    // Radial pulse: scale 0.5 → 3.0, opacity 0.5 → 0 over 800ms
    pulseScale.value = withTiming(3.0, {
      duration: 800,
      easing: Easing.bezier(0.33, 1, 0.68, 1),
    });
    pulseOpacity.value = withTiming(0, { duration: 800 });

    // Copy and CTAs stagger in
    copyOpacity.value = withDelay(200, withTiming(1, { duration: 200 }));
    ctaOpacity.value = withDelay(400, withTiming(1, { duration: 200 }));
  }, [
    visible,
    reducedMotion,
    isSendNow,
    held,
    iconScale,
    iconOpacity,
    pulseScale,
    pulseOpacity,
    copyOpacity,
    ctaOpacity,
  ]);

  const iconAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: iconScale.value }],
    opacity: iconOpacity.value,
  }));
  const pulseAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pulseScale.value }],
    opacity: pulseOpacity.value,
  }));
  const copyAnimatedStyle = useAnimatedStyle(() => ({
    opacity: copyOpacity.value,
  }));
  const ctaAnimatedStyle = useAnimatedStyle(() => ({
    opacity: ctaOpacity.value,
  }));

  if (!visible) return null;
  const perChannel = channelResults.length >= 2;
  return (
    <View style={styles.host} pointerEvents="box-none">
      <View style={styles.card}>
        <View style={styles.iconStage}>
          <Animated.View
            pointerEvents="none"
            style={[styles.pulseRing, pulseAnimatedStyle]}
          />
          <Animated.View style={[styles.iconCircle, iconAnimatedStyle]}>
            <Icon name="check" size={36} color={color.successText} />
          </Animated.View>
        </View>
        <Animated.View style={[styles.copy, copyAnimatedStyle]}>
          <Text style={styles.title} testID="composer-sent-title">
            {perChannel
              ? sentGroupTitle(channelResults)
              : held
              ? HOLD_SAVED_TITLE
              : isSendNow && failedRecipientCount > 0
              ? "Partly sent."
              : isSendNow && deferredRecipientCount > 0
              ? "Sending started."
              : isSendNow
                ? "On the way."
                : "Scheduled."}
          </Text>
          {perChannel ? (
            <View style={styles.rows} testID="composer-sent-rows">
              {channelResults.map((result) => {
                const base = sentChannelRow(result);
                // #4972 — the paced email row says it goes out gradually and when.
                const row =
                  result.channel === "email" && pacedNote !== null && base.status === "Sending now"
                    ? { ...base, status: "Sending gradually", detail: pacedNote }
                    : base;
                return (
                  <View
                    key={result.channel}
                    style={styles.row}
                    testID={`composer-sent-row-${result.channel}`}
                  >
                    <View style={styles.rowHead}>
                      <Text style={styles.rowLabel}>{CHANNEL_LABEL[result.channel]}</Text>
                      <Text
                        style={[
                          styles.rowStatus,
                          row.tone === "held"
                            ? styles.rowStatusHeld
                            : row.tone === "warn"
                              ? styles.rowStatusWarn
                              : styles.rowStatusOk,
                        ]}
                      >
                        {row.status}
                      </Text>
                    </View>
                    <Text style={styles.rowDetail}>{row.detail}</Text>
                  </View>
                );
              })}
            </View>
          ) : (
          <Text style={styles.body} testID="composer-sent-body">
            {held
              ? HOLD_SAVED_BODY
              : isSendNow && failedRecipientCount > 0
              ? partialSendLine(deliveredRecipientCount, failedRecipientCount)
              : isSendNow && deferredRecipientCount > 0
              ? `${deferredRecipientCount} ${
                  deferredRecipientCount === 1 ? "recipient is" : "recipients are"
                } held for allowed local messaging hours. Mingla will send automatically when their window opens.`
              : isSendNow && pacedNote !== null
              ? pacedNote
              : isSendNow
              ? "Your campaign goes out in under a minute. Refresh Campaigns to watch the status flip to Sent."
              : "We'll fire it off at the time you picked."}
          </Text>
          )}
          {/* #4273 — one neutral line for every recipient sealed and not sent.
              It never says why: a reason could reveal that a contact belongs
              to someone the host only knows as a follower. */}
          {isSendNow && skippedRecipientCount > 0 ? (
            <Text style={styles.body}>
              {`${skippedRecipientCount} ${
                skippedRecipientCount === 1 ? "person" : "people"
              } couldn't be reached.`}
            </Text>
          ) : null}
          {/* #4273 — skipped before sending, with its own honest reason: the
              number's country, never who the person is. */}
          {unpricedRecipientCount > 0 ? (
            <Text style={styles.body} testID="composer-sent-unpriced">
              {unpricedSmsLine(unpricedRecipientCount)}
            </Text>
          ) : null}
        </Animated.View>
        <Animated.View style={[styles.ctaStack, ctaAnimatedStyle]}>
          <Pressable
            onPress={() => {
              if (Platform.OS !== "web") {
                void Haptics.selectionAsync();
              }
              onViewInCampaigns();
            }}
            accessibilityRole="button"
            accessibilityLabel="View in Campaigns"
            style={({ pressed }) => [
              styles.ctaBtn,
              pressed ? styles.ctaBtnPressed : null,
            ]}
          >
            <Text style={styles.ctaLabel}>View in Campaigns →</Text>
          </Pressable>
          <Pressable
            onPress={() => {
              if (Platform.OS !== "web") {
                void Haptics.selectionAsync();
              }
              onDismiss();
            }}
            accessibilityRole="button"
            accessibilityLabel="Stay on this screen"
            style={({ pressed }) => [
              styles.dismissBtn,
              pressed ? styles.dismissBtnPressed : null,
            ]}
          >
            <Text style={styles.dismissLabel}>Stay here</Text>
          </Pressable>
        </Animated.View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  host: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: scrim.modal,
    alignItems: "center",
    justifyContent: "center",
    padding: space[6],
    zIndex: 999,
  },
  card: {
    width: "100%",
    maxWidth: 360,
    padding: space[7],
    borderRadius: radius.xl,
    // Solid dark card — not the translucent profile tint. Operators need
    // this to feel like a definitive "done" confirmation, not a peek-
    // through panel that the composer is still half-visible behind.
    backgroundColor: color.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    alignItems: "center",
    gap: space[2],
  },
  // ORCH-0891 M3 — stage hosts both the radial pulse + the scale-in
  // icon circle. Pulse is absolutely positioned behind the icon.
  iconStage: {
    width: 72,
    height: 72,
    marginBottom: space[1],
    alignItems: "center",
    justifyContent: "center",
  },
  iconCircle: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: color.successTint,
    alignItems: "center",
    justifyContent: "center",
  },
  pulseRing: {
    position: "absolute",
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 2,
    borderColor: color.success,
  },
  ctaStack: {
    width: "100%",
    alignItems: "center",
  },
  // #4656 — the copy block spans the card and centres every line on one
  // axis; the title used to hug the left edge while the body was centred.
  copy: {
    width: "100%",
    alignItems: "center",
    gap: space[2],
  },
  title: {
    ...type.h1,
    color: color.text1,
    textAlign: "center",
  },
  body: {
    ...type.body,
    color: color.text2,
    textAlign: "center",
  },
  rows: {
    width: "100%",
    gap: space[2],
    marginTop: space[1],
  },
  row: {
    width: "100%",
    paddingVertical: space[3],
    paddingHorizontal: space[4],
    borderRadius: radius.md,
    backgroundColor: color.fill.inset,
    gap: 2,
  },
  rowHead: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: space[2],
  },
  rowLabel: {
    ...type.body,
    color: color.text1,
    fontWeight: "700",
  },
  rowStatus: {
    ...type.small,
    fontWeight: "700",
  },
  rowStatusOk: { color: color.successText },
  rowStatusHeld: { color: color.warning },
  rowStatusWarn: { color: color.warning },
  rowDetail: {
    ...type.small,
    color: color.text2,
  },
  ctaBtn: {
    marginTop: space[4],
    width: "100%",
    minHeight: 52,
    paddingHorizontal: space[6],
    borderRadius: radius.full,
    backgroundColor: color.paper,
    alignItems: "center",
    justifyContent: "center",
  },
  ctaBtnPressed: {
    opacity: 0.85,
  },
  ctaLabel: {
    ...type.body,
    color: color.ink,
    fontWeight: "700",
  },
  dismissBtn: {
    marginTop: space[1],
    minHeight: 44,
    paddingHorizontal: space[4],
    alignItems: "center",
    justifyContent: "center",
  },
  dismissBtnPressed: {
    opacity: 0.7,
  },
  dismissLabel: {
    ...type.small,
    color: color.text2,
    fontWeight: "500",
  },
});
