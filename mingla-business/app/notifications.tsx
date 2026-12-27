/**
 * Notifications route — META-ORCH-1074 Sub-C, #4931.
 *
 * Full screen, reached from the TopBar bell, from "News from Mingla" in Messages
 * and from links to announcements:
 *   /notifications               the list
 *   /notifications?open=news     with "From Mingla" open
 *   /notifications?update=<id>   with that announcement open
 *
 * I-21: operator-side route. Never imported by anon-tolerant buyer routes.
 */

import React, { useCallback, useMemo, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BusinessNotificationsScreen } from "../src/components/notifications/BusinessNotificationsScreen";
import { LazyPushOffBanner } from "../src/components/notifications/LazyPushOffBanner";
import { pushDataOf } from "../src/components/notifications/hostActions";
import { useTurnoutNetworkState } from "../src/components/ui/useTurnoutNetworkState";
import { color } from "../src/constants/designSystem";
import { useAuth } from "../src/context/AuthContext";
import type { BusinessNotification } from "../src/hooks/useBusinessNotifications";
import { useCurrentBrand } from "../src/hooks/useCurrentBrand";
import { useHostInbox } from "../src/hooks/useHostInbox";
import { openPushData } from "../src/services/pushOpen";
import { pushOpenDeps } from "../src/services/pushOpenDeps";

const first = (value: string | string[] | undefined): string | null =>
  (Array.isArray(value) ? value[0] : value) || null;

export default function NotificationsRoute(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{ update?: string | string[]; open?: string | string[] }>();
  const { user } = useAuth();
  // #4677 D — the list and its bulk actions follow the brand picked in the top
  // bar, like the bell (Mingla-wide alerts show on every brand).
  const brand = useCurrentBrand();
  const brandId = brand?.id ?? null;
  const inbox = useHostInbox(user?.id ?? null, brandId);
  const offline = useTurnoutNetworkState() === "offline";

  const update = first(params.update);
  const open = first(params.open);
  const arrival = useMemo(
    () => (update !== null || open === "news" ? { update } : null),
    [update, open],
  );

  const handleBack = useCallback((): void => {
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)/home" as never);
  }, [router]);

  // The same rules as a push tap: the item's brand first, then the exact item.
  // Back returns to this list, so nothing is closed.
  const handleGo = useCallback(
    async (row: BusinessNotification): Promise<void> => {
      await openPushData(pushDataOf(row), { ...pushOpenDeps(router), closeOnTop: () => {}, stay: true });
    },
    [router],
  );
  // Back from a row's screen, the host may have dealt with it. Opening the list asks by itself.
  const recheck = useRef(inbox.recheck);
  recheck.current = inbox.recheck;
  const opened = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (opened.current) recheck.current();
      opened.current = true;
    }, []),
  );
  const { teammate } = inbox;
  const handleOpenTeam = useCallback(
    (): void => router.push((teammate ? "/team" : "/team?tab=support") as never),
    [router, teammate],
  );
  const handleOpenSettings = useCallback(
    (): void => router.push("/account/notifications" as never),
    [router],
  );

  return (
    <View style={[styles.host, { paddingTop: insets.top }]}>
      <BusinessNotificationsScreen
        inbox={inbox}
        brandId={brandId}
        brandName={brand?.displayName ?? null}
        offline={offline}
        arrival={arrival}
        bottomInset={insets.bottom}
        // #4931 §5.7 — "Notifications are off" with its fix.
        banner={<LazyPushOffBanner testID="notifications-push-off-banner" />}
        onBack={handleBack}
        onGo={handleGo}
        onOpenTeam={handleOpenTeam}
        onOpenSettings={handleOpenSettings}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  host: { flex: 1, backgroundColor: color.canvas },
});
