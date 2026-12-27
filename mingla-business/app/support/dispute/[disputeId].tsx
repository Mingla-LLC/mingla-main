/**
 * #4931: where a payment dispute alert opens. It finds the dispute's one conversation with Mingla and
 * goes there; with none to open, it goes to Message Mingla. It gives its place to them, so Back returns to
 * the alert. While it looks, and when it could not, Back is here too: opened cold there may be nothing under
 * it to swipe back to.
 */
// orch-strict-grep-allow fullscreen-route-must-scroll — one centred line and one button; a Back above them
import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";

import { useBusinessMediaTranslation } from "../../../src/i18n";
import "../../../src/i18n/supportRouteEnglish";

import { IconChrome } from "../../../src/components/ui/IconChrome";
import { SafeScreen } from "../../../src/components/ui/SafeScreen";
import { balancedProps, balancedStyle } from "../../../src/components/ui/balancedText";
import { color } from "../../../src/constants/designSystem";
import { HELP_SUPPORT_PERSON_ROUTE } from "../../../src/constants/supportHostFacing";
import { openDisputeTicket } from "../../../src/services/disputeTicketService";

export default function DisputeConversationRoute(): React.ReactElement {
  const { t } = useBusinessMediaTranslation();
  const router = useRouter();
  const params = useLocalSearchParams<{ disputeId?: string | string[] }>();
  const disputeId = Array.isArray(params.disputeId) ? params.disputeId[0] : params.disputeId;
  const ticket = useQuery({
    queryKey: ["support", "dispute", disputeId],
    queryFn: () => openDisputeTicket(disputeId as string),
    enabled: typeof disputeId === "string" && disputeId.length > 0,
    // Nothing is kept: a dispute without a conversation a moment ago may have one now.
    gcTime: 0,
    retry: 1,
  });

  if (!disputeId || ticket.data === null) return <Redirect href={HELP_SUPPORT_PERSON_ROUTE as never} />;
  if (ticket.data) return <Redirect href={`/support/${ticket.data}` as never} />;

  return (
    <SafeScreen edges={["top", "bottom"]} style={styles.screen}>
      <View style={styles.top}>
        <IconChrome
          icon="chevL"
          size={44}
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/messages"))}
          accessibilityLabel="Back"
          testID="dispute-conversation-back"
        />
      </View>
      <View style={styles.middle}>
        {ticket.isError ? (
          <>
            <Text {...balancedProps} style={[styles.text, balancedStyle]} accessibilityRole="alert">{t("chat.open_failed")}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("media.retry")}
              onPress={() => void ticket.refetch()}
              style={styles.retry}
              testID="dispute-conversation-retry"
            >
              <Text style={styles.retryText}>{t("media.retry")}</Text>
            </Pressable>
          </>
        ) : (
          <ActivityIndicator color={color.text1} accessibilityLabel={t("chat.opening")} />
        )}
      </View>
    </SafeScreen>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.card },
  top: { alignItems: "flex-start", paddingHorizontal: 16, paddingVertical: 8 },
  middle: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  text: { color: color.text1, textAlign: "center" },
  retry: {
    marginTop: 16,
    minHeight: 44,
    paddingHorizontal: 20,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: color.lineStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  retryText: { color: color.text1, fontWeight: "600" },
});
