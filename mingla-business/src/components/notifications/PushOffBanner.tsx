/**
 * #4931 §5.7 — "Notifications are off" with the one fix for this phone's
 * state. Shown on Home, Chats and Notifications; hidden on web, when push is
 * working, and for 7 days after "Not now".
 */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { color, space, type } from "../../constants/designSystem";
import { Banner } from "../ui/Banner";
import { useAuth } from "../../context/AuthContext";
import { usePushHealth, type PushHealthState } from "../../hooks/usePushHealth";

export const PUSH_OFF_TITLE = "Notifications are off";
export const PUSH_OFF_BODY = "You won't hear about sales, RSVPs or guest messages.";

/** The button for each state that shows the banner; null = no banner. */
export function pushOffActionLabel(state: PushHealthState | null): string | null {
  switch (state) {
    case "never_asked":
      return "Turn on";
    case "denied":
      return "Open Settings";
    case "unsubscribed":
      return "Fix";
    case "unavailable_build":
      return "Update the app";
    case "ok":
    case "web":
    case null:
      return null;
    default: {
      const unreachable: never = state;
      return unreachable;
    }
  }
}

export interface PushOffBannerProps {
  testID?: string;
}

export const PushOffBanner: React.FC<PushOffBannerProps> = ({ testID = "push-off-banner" }) => {
  const { user } = useAuth();
  const health = usePushHealth(user?.id ?? null);
  const label = pushOffActionLabel(health.state);
  if (label === null || health.dismissed) return null;
  return (
    <View style={styles.wrap} testID={testID}>
      <Banner
        tone="warning"
        title={PUSH_OFF_TITLE}
        body={PUSH_OFF_BODY}
        action={{
          label: health.busy ? "Working…" : label,
          onPress: () => void health.act(),
          testID: `${testID}-action`,
        }}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Hide this for 7 days"
        onPress={() => void health.dismiss()}
        hitSlop={8}
        style={styles.dismiss}
        testID={`${testID}-dismiss`}
      >
        <Text style={styles.dismissLabel} numberOfLines={1}>Not now</Text>
      </Pressable>
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: {
    gap: space[1],
    paddingHorizontal: space[4],
    paddingTop: space[2],
  },
  dismiss: {
    alignSelf: "flex-end",
    minHeight: 32,
    justifyContent: "center",
    paddingHorizontal: space[2],
  },
  dismissLabel: { ...type.small, color: color.text2 },
});

export default PushOffBanner;
