/**
 * #4420 — Help & Support for Host iOS, Android and web. #4931: support only,
 * from every place that leads here, with the switch "Ari | A person". On a
 * computer it is one column at a comfortable width.
 *
 * Where it opens is decided by the pure resolver (helpSupportRoute.ts): a "Get
 * help" button opens a person; with no address, a person when a conversation is
 * open, otherwise Ari. An old announcement or Community address goes on to the
 * notifications list, where those messages are now.
 *
 * Bundle (spec 4.3, binding): this route statically imports only the shell (the
 * Support column frame and the resolver). Ari's chat and the support
 * conversation load through sibling lazy boundaries in LazySupportScreens.tsx.
 */

import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, View, useWindowDimensions } from "react-native";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQuery } from "@tanstack/react-query";

import { SupportColumn } from "../../src/components/support/SupportColumn";
import { hubCopy } from "../../src/components/support/helpSupportHubCopy";
import {
  entryNeedsConversationState,
  notificationsLinkFor,
  resolveHelpSupportEntry,
  type HelpSupportEntry,
  type HelpSupportRouteParams,
  type SupportMode,
} from "../../src/components/support/helpSupportRoute";
import { isOpenSupportStatus } from "../../src/components/support/supportStatus";
import { loadSupportScreens } from "../../src/components/support/LazySupportScreens";
import { DesktopCanvas } from "../../src/components/ui/DesktopCanvas";
import { HUGE_TEXT } from "../../src/components/ui/balancedText";
import { FitHeader } from "../../src/components/ui/FitHeader";
import { IconChrome } from "../../src/components/ui/IconChrome";
import { Toast } from "../../src/components/ui/Toast";
import { color, space } from "../../src/constants/designSystem";
import { useAuth } from "../../src/context/AuthContext";
import { useResponsiveLayout } from "../../src/hooks/useResponsiveLayout";
import {
  SUPPORT_TICKETS_DISABLED_KEY,
  SUPPORT_TICKETS_STALE_TIME_MS,
  supportTicketKeys,
} from "../../src/hooks/supportTicketKeys";

/** The support column at desktop: comfortable to read and type in. */
const SUPPORT_COLUMN_MAX = 720;

export default function SupportRoute(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { isWideDesktop } = useResponsiveLayout();
  const { isAuthReady, user } = useAuth();
  const params = useLocalSearchParams<{
    tab?: string | string[];
    mode?: string | string[];
    announcementId?: string | string[];
    new?: string | string[];
    section?: string | string[];
    communityPost?: string | string[];
  }>();
  const routeParams: HelpSupportRouteParams = params;
  const paramsKey = JSON.stringify(routeParams);
  const movedTo = notificationsLinkFor(routeParams);

  // The same cache entry as useSupportTickets (one key per entity); the list
  // itself comes from the support chunk, so the shell never imports the service.
  const userId = user?.id ?? null;
  const needsConversations = movedTo === null && entryNeedsConversationState(routeParams);
  const ticketsEnabled = isAuthReady && userId !== null && needsConversations;
  const tickets = useQuery({
    queryKey: ticketsEnabled && userId !== null ? supportTicketKeys.byUser(userId) : SUPPORT_TICKETS_DISABLED_KEY,
    enabled: ticketsEnabled,
    staleTime: SUPPORT_TICKETS_STALE_TIME_MS,
    queryFn: async () => (userId === null ? [] : (await loadSupportScreens()).listOwnSupportTickets(userId)),
  });

  const [entry, setEntry] = useState<HelpSupportEntry | null>(null);
  const [resolvedFor, setResolvedFor] = useState<string | null>(null);
  const [mode, setMode] = useState<SupportMode>("ari");
  const [toast, setToast] = useState({ visible: false, message: "" });

  // Resolve once per address, after the facts it depends on have answered
  // (a failed read counts as answered: the screen still opens somewhere useful).
  const conversationsSettled = !needsConversations ? true : !ticketsEnabled ? isAuthReady : !tickets.isLoading;
  useEffect(() => {
    if (movedTo !== null || !conversationsSettled || resolvedFor === paramsKey) return;
    const hasOpenConversation = (tickets.data ?? []).some(
      (ticket) => ticket.requester_user_id === userId && isOpenSupportStatus(ticket.status),
    );
    const next = resolveHelpSupportEntry({ params: routeParams, hasOpenConversation });
    setEntry(next);
    setMode(next.mode);
    setResolvedFor(paramsKey);
    // routeParams is described by paramsKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramsKey, movedTo, conversationsSettled, resolvedFor, tickets.data, userId]);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)/account" as never);
  }, [router]);

  const showToast = useCallback((message: string) => setToast({ visible: true, message }), []);
  const bottomInset = insets.bottom;

  // #4420 — desktop keeps the page header too (close + title).
  const header = (
    <FitHeader
      title={hubCopy("title")}
      titleStyle={styles.chromeTitle}
      align="center"
      left={<IconChrome icon="close" onPress={handleBack} accessibilityLabel={hubCopy("close")} />}
      right={<View style={styles.chromeRightSlot} />}
    />
  );
  // #4931 R4-1 — at the largest text the header alone can take half a small
  // phone, so it scrolls with the column instead of staying put.
  const headerScrolls = useWindowDimensions().fontScale >= HUGE_TEXT && !isWideDesktop && entry !== null;

  const support = entry ? (
    <SupportColumn
      key={resolvedFor ?? "entry"}
      mode={mode}
      onModeChange={setMode}
      showTitle={isWideDesktop}
      scrollingHeader={headerScrolls ? header : null}
      startNew={entry.startNew}
      onToast={showToast}
      bottomInset={bottomInset}
    />
  ) : null;

  if (movedTo !== null) return <Redirect href={movedTo as never} />;

  return (
    <DesktopCanvas>
      <View style={[styles.host, { paddingTop: insets.top }]}>
        {headerScrolls ? null : header}

        {entry === null ? (
          <View style={styles.opening} accessibilityRole="progressbar" accessibilityLabel={hubCopy("opening")}>
            <ActivityIndicator color={color.text2} />
          </View>
        ) : (
          <View style={[styles.body, isWideDesktop && styles.column]} testID="help-support-column">
            {support}
          </View>
        )}

        <View style={styles.toastWrap} pointerEvents="box-none">
          <Toast visible={toast.visible} kind="info" message={toast.message} onDismiss={() => setToast({ visible: false, message: "" })} />
        </View>
      </View>
    </DesktopCanvas>
  );
}

const styles = StyleSheet.create({
  host: { flex: 1, backgroundColor: color.canvas },
  chromeTitle: { fontSize: 17, fontWeight: "600", color: color.text1 },
  chromeRightSlot: { width: 36 },
  opening: { flex: 1, alignItems: "center", justifyContent: "center" },
  body: { flex: 1, minHeight: 0 },
  column: {
    width: "100%",
    maxWidth: SUPPORT_COLUMN_MAX,
    alignSelf: "center",
    marginBottom: space[4],
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    paddingTop: space[2],
  },
  toastWrap: { position: "absolute", top: 80, left: 0, right: 0, zIndex: 100, elevation: 12 },
});
