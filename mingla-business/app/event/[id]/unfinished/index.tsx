/**
 * /event/[id]/unfinished — #4928 S3 "Unfinished checkouts" (design §3, spec §4.5).
 *
 * Opened from the event's Unfinished tile (right after Orders, shown only while someone is
 * waiting). The route resolves the event and the caller's brand role, then hands the page to
 * its own on-demand chunk.
 */
import React, { useCallback, useEffect } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { unfinishedComposeHref } from "../../../../src/hooks/marketing/unfinishedComposeHref";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useHostShellTheme } from "../../../../src/hooks/useHostTheme";
import { useManagedEventRoute } from "../../../../src/hooks/useManagedEventRoute";
import { useCurrentBrandRole } from "../../../../src/hooks/useCurrentBrandRole";
// The rank checks come from the shared keys file: the page's hooks ride in its own chunk.
import {
  canReadUnfinished,
  canStopUnfinishedReminders,
} from "../../../../src/hooks/unfinishedCheckoutKeys";
import { Spinner } from "../../../../src/components/ui/Spinner";
import { ScrollView } from "../../../../src/wrappers/SmartScrollView";

const LazyUnfinishedCheckoutsScreen = React.lazy(() =>
  import("../../../../src/components/unfinished/UnfinishedCheckoutsScreen").then((m) => ({
    default: m.UnfinishedCheckoutsScreen,
  })),
);

export default function EventUnfinishedCheckoutsRoute(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const theme = useHostShellTheme();
  const params = useLocalSearchParams<{ id: string | string[] }>();
  const id = Array.isArray(params.id) ? (params.id[0] ?? null) : (params.id ?? null);
  const routeEvent = useManagedEventRoute(id);
  const event = routeEvent.event;
  const role = useCurrentBrandRole(event?.brandId ?? null);
  const roleReady = event !== null && !role.isLoading;
  const canRead = !role.isError && role.role !== null && canReadUnfinished(role.rank);

  useEffect(() => {
    if (routeEvent.replacementEventId !== null) {
      router.replace(`/event/${routeEvent.replacementEventId}/unfinished` as never);
    }
  }, [routeEvent.replacementEventId, router]);

  const handleBack = useCallback((): void => {
    if (router.canGoBack()) router.back();
    else if (id !== null) router.replace(`/event/${id}` as never);
  }, [id, router]);

  const openSettings = useCallback((): void => {
    if (id !== null) {
      router.push(`/event/${id}/edit?mode=edit-published&section=checkout-reminders` as never);
    }
  }, [id, router]);

  // S4 (D11-A): Message all / Message open the Blast composer aimed at people still waiting.
  const openMessage = useCallback(
    (personId: string | null): void => {
      const eventId = event?.serverEventId ?? event?.id ?? null;
      if (eventId === null) return;
      router.push(unfinishedComposeHref(eventId, personId) as never);
    },
    [event, router],
  );

  const loading = (
    <View style={styles.center}>
      <Spinner size={36} color={theme.spinner} />
    </View>
  );

  return (
    <View style={[styles.host, { paddingTop: insets.top, backgroundColor: theme.canvas }]}>
      {event === null && !routeEvent.isLoading ? (
        <ScrollView contentContainerStyle={styles.missingScroll} testID="unfinished-event-missing">
          <Text style={[styles.missing, { color: theme.text2 }]}>This event could not be found.</Text>
          <Pressable
            onPress={handleBack}
            accessibilityRole="button"
            accessibilityLabel="Back"
            style={[styles.back, { borderColor: theme.secondaryBorder, backgroundColor: theme.secondaryFill }]}
          >
            <Text style={[styles.backText, { color: theme.secondaryText }]} numberOfLines={1}>
              Back
            </Text>
          </Pressable>
        </ScrollView>
      ) : event === null ? (
        loading
      ) : (
        <React.Suspense fallback={loading}>
          <LazyUnfinishedCheckoutsScreen
            eventId={event.serverEventId ?? event.id}
            eventName={event.name}
            roleReady={roleReady}
            canRead={canRead}
            canEdit={!role.isError && canStopUnfinishedReminders(role.rank)}
            onBack={handleBack}
            onOpenSettings={openSettings}
            onMessage={canRead ? openMessage : undefined}
          />
        </React.Suspense>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  host: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16, padding: 24 },
  missingScroll: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: 16, padding: 24 },
  missing: { fontSize: 15, lineHeight: 22, textAlign: "center" },
  back: {
    height: 44,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  backText: { fontSize: 15, fontWeight: "600" },
});
