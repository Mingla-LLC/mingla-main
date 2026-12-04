/**
 * Support thread route — META-ORCH-1104 Phase 1 (business requester).
 *
 * Mounts the platform-resolved <SupportThread> for the ticket id in the path.
 * One SupportThread on every platform (#4734); the keyboard behaviour is the Host
 * chat kit's, which reaches the native keyboard library only through the
 * platform-split wrappers (I-1104-NO-KBC-ON-WEB, §2.10).
 *
 * The route inherits the route-agnostic signed-out web firewall + auth-resolving
 * gate from app/_layout.tsx (ORCH-1100/1102/1103): a signed-out web user is
 * redirected to sign-in, never dead-ended (SPEC §5.2). RLS hides foreign tickets,
 * so a deep-link to another user's ticket renders the not-found state, not a
 * crash (SPEC T-1.7).
 *
 * Per SPEC §5.1.
 *
 * #4734: a push for staff opens `?mode=staff`. Until the staff check answers,
 * that open shows a loader and never the host view; if the check fails it shows
 * Retry and no composer; a person who is not staff gets the host view.
 */

// orch-strict-grep-allow safearea-on-fullscreen-routes — renders SupportThreadCore (SafeScreen); invalid-id fallback is center-anchored
// orch-strict-grep-allow fullscreen-route-must-scroll — the centred panes hold one sentence and one button, so they cannot outgrow the screen; the thread itself scrolls inside SupportThreadCore
import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";

import { useBusinessMediaTranslation } from "../../src/i18n";
import "../../src/i18n/supportRouteEnglish";

import { LazySupportThread } from "../../src/components/support/LazySupportScreens";
import {
  color,
} from "../../src/constants/designSystem";
import { useSupportStaff } from "../../src/hooks/useSupportStaff";

export default function SupportThreadRoute(): React.ReactElement {
  const { t } = useBusinessMediaTranslation();
  const params = useLocalSearchParams<{ ticketId?: string | string[]; mode?: string | string[] }>();
  const raw = params.ticketId;
  const ticketId = Array.isArray(raw) ? raw[0] : raw;
  const mode = Array.isArray(params.mode) ? params.mode[0] : params.mode;
  // #4382: the staff console opens threads with mode=staff. The flag only
  // changes the view for real staff; RLS still decides what is readable.
  const staff = useSupportStaff();
  const wantsStaff = mode === "staff";
  const staffMode = wantsStaff && staff.isStaff;

  if (typeof ticketId !== "string" || ticketId.length === 0) {
    return (
      <View style={styles.fallback}>
        <Text style={styles.fallbackText}>{t("chat.open_failed")}</Text>
      </View>
    );
  }

  if (wantsStaff && staff.isError && !staff.isStaff) {
    return (
      <View style={styles.fallback} testID="support-route-staff-error">
        <Text style={styles.fallbackText}>{t("chat.no_access")}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("media.retry")}
          onPress={staff.refetch}
          style={styles.retry}
          testID="support-route-staff-retry"
        >
          <Text style={styles.retryText}>{t("media.retry")}</Text>
        </Pressable>
      </View>
    );
  }

  if (wantsStaff && staff.isResolving) {
    return (
      <View style={styles.fallback} testID="support-route-staff-resolving">
        <ActivityIndicator color={color.text1} accessibilityLabel={t("chat.opening")} />
      </View>
    );
  }

  return <LazySupportThread ticketId={ticketId} staffMode={staffMode} />;
}

const styles = StyleSheet.create({
  fallback: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.card,
    padding: 24,
  },
  fallbackText: {
    color: color.text1,
    textAlign: "center",
  },
  retry: {
    marginTop: 16,
    minHeight: 40,
    paddingHorizontal: 20,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: color.lineStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  retryText: {
    color: color.text1,
    fontWeight: "600",
  },
});
