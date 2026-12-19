/**
 * EmailHealthBanner — #4962. A calm yellow warning first, a pause banner only
 * if it keeps up. In-app only (D9): the host sees it here and nowhere else.
 *
 *  - warning: says what tripped (unsubscribes, bounces or spam reports), what
 *    to do, and offers "How to fix it" (tips expand in place, aria-expanded).
 *    It never names a guest, shows a threshold or another host.
 *  - held: "Email campaigns are paused while Mingla reviews {Brand}." with
 *    "Ticket emails, texts and push still go out." and a "Contact support"
 *    button (U2) that opens Messages. No email address, no phone number.
 *  - compact (composer): the pause banner without the reason paragraph.
 *
 * role "status" (not alert); entry fades and slides 6 pt in 260 ms, off under
 * reduced motion.
 */
import React, { useEffect, useRef, useState } from "react";
import { Animated, Easing, Pressable, StyleSheet, Text, View } from "react-native";

import { radius, space, type } from "../../../constants/designSystem";
import type { BrandEmailHealth } from "../../../services/marketing/emailDeliverabilityService";
import {
  HOLD_BUTTON,
  HOLD_REASON,
  HOLD_REASSURE,
  holdTitle,
  WARNING_BODY,
  WARNING_BUTTON,
  WARNING_TIPS,
  warningTitle,
} from "../../../features/marketing/deliverabilityCopy";
import { Icon } from "../../ui/Icon";
import type { HostScheme } from "../../../hooks/useHostTheme";
import { useDeliverabilityPalette } from "./deliverabilityPalette";
import { useReduceMotion } from "./useReduceMotion";

export interface EmailHealthBannerProps {
  health: BrandEmailHealth | null | undefined;
  brandName: string | null;
  onContactSupport: () => void;
  compact?: boolean;
  scheme?: HostScheme;
  testID?: string;
}

export const EmailHealthBanner: React.FC<EmailHealthBannerProps> = ({
  health,
  brandName,
  onContactSupport,
  compact = false,
  scheme,
  testID = "email-health-banner",
}) => {
  const palette = useDeliverabilityPalette(scheme);
  const reduce = useReduceMotion();
  const [tipsOpen, setTipsOpen] = useState(false);
  const enter = useRef(new Animated.Value(0)).current;
  const state = health?.state ?? "ok";
  useEffect(() => {
    if (state === "ok") return;
    if (reduce) {
      enter.setValue(1);
      return;
    }
    enter.setValue(0);
    Animated.timing(enter, { toValue: 1, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [state, reduce, enter]);

  if (health === null || health === undefined || state === "ok") return null;

  const motion = {
    opacity: enter,
    transform: [{ translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [-6, 0] }) }],
  };

  if (state === "held") {
    return (
      <Animated.View
        accessibilityRole="summary"
        accessibilityLiveRegion="polite"
        style={[styles.card, { backgroundColor: palette.holdFill, borderColor: palette.warnLine }, motion]}
        testID={`${testID}-held`}
      >
        <View style={[styles.tile, { backgroundColor: palette.tileFill }]}>
          <Icon name="pause" size={18} color={palette.warnTitle} />
        </View>
        <View style={styles.copy}>
          <Text style={[styles.title, { color: palette.warnTitle }]} testID={`${testID}-title`}>
            {holdTitle(brandName)}
          </Text>
          {compact ? null : <Text style={[styles.body, { color: palette.warnText }]}>{HOLD_REASON}</Text>}
          <Text style={[styles.body, { color: palette.warnText }]}>{HOLD_REASSURE}</Text>
          <Pressable
            onPress={onContactSupport}
            accessibilityRole="button"
            accessibilityLabel={HOLD_BUTTON}
            style={({ pressed }) => [
              styles.button,
              { backgroundColor: palette.primaryFill },
              pressed ? styles.pressed : null,
            ]}
            testID={`${testID}-contact-support`}
          >
            <Text style={[styles.buttonLabel, { color: palette.primaryText }]}>
              {HOLD_BUTTON}
            </Text>
          </Pressable>
        </View>
      </Animated.View>
    );
  }

  return (
    <Animated.View
      accessibilityRole="summary"
      accessibilityLiveRegion="polite"
      style={[styles.card, { backgroundColor: palette.warnFill, borderColor: palette.warnLine }, motion]}
      testID={`${testID}-warning`}
    >
      <View style={[styles.tile, { backgroundColor: palette.tileFill }]}>
        <Icon name="flag" size={18} color={palette.warnTitle} />
      </View>
      <View style={styles.copy}>
        <Text style={[styles.title, { color: palette.warnTitle }]} testID={`${testID}-title`}>
          {warningTitle(health.metric)}
        </Text>
        <Text style={[styles.body, { color: palette.warnText }]}>{WARNING_BODY}</Text>
        {tipsOpen ? (
          <View style={styles.tips} testID={`${testID}-tips`}>
            {WARNING_TIPS.map((tip) => (
              <Text key={tip} style={[styles.body, { color: palette.warnText }]}>
                {"•  "}
                {tip}
              </Text>
            ))}
          </View>
        ) : null}
        <Pressable
          onPress={() => setTipsOpen((open) => !open)}
          accessibilityRole="button"
          accessibilityLabel={WARNING_BUTTON}
          accessibilityState={{ expanded: tipsOpen }}
          style={({ pressed }) => [
            styles.button,
            styles.outline,
            { borderColor: palette.warnLine },
            pressed ? styles.pressed : null,
          ]}
          testID={`${testID}-how-to-fix`}
        >
          <Text style={[styles.buttonLabel, { color: palette.warnAction }]}>
            {WARNING_BUTTON}
          </Text>
        </Pressable>
      </View>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    gap: space[3],
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  tile: { width: 32, height: 32, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  copy: { flex: 1, minWidth: 0, gap: space[2] },
  title: { ...type.body, fontWeight: "700" },
  body: { ...type.small },
  tips: { gap: space[1] },
  button: {
    alignSelf: "flex-start",
    minHeight: 40,
    maxWidth: "100%",
    paddingHorizontal: space[4],
    paddingVertical: space[1],
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    marginTop: space[1],
  },
  outline: { borderWidth: 1 },
  buttonLabel: { ...type.small, fontWeight: "600" },
  pressed: { opacity: 0.85 },
});
