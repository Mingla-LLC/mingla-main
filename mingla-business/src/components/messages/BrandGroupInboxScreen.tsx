/**
 * #4304 — the /messages inbox screen (support row, customer enquiries and the
 * brand list, one row per brand since #4420). The /messages route loads it on demand through the
 * Brand-group thread route's module, so the inbox list, tiles, thread model
 * and chat tokens ship in ONE lazy web chunk instead of the eager __common
 * boot chunk (bundle-baseline-movement). Only app/messages/[conversationId].tsx
 * may import this file statically.
 */
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";

import { SafeScreen } from "../ui/SafeScreen";
import { LazyPushOffBanner } from "../notifications/LazyPushOffBanner";
import { TopBar } from "../ui/TopBar";
import { Icon } from "../ui/Icon";
import { BrandGroupInboxList } from "./BrandGroupInboxList";
import { useBrandGuestChats } from "../../hooks/useBrandGuestChats";
import { useAuth } from "../../context/AuthContext";
import { useBrandGroups } from "../../hooks/useBrandGroups";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import { useSupportStaff } from "../../hooks/useSupportStaff";
import { brandEnquiryThreadRoute } from "../../utils/brandEnquiryWaiting";
import { brandInboxRowHref } from "../../utils/brandMessagesInbox";
import { useBusinessMediaTranslation } from "../../i18n";
import { brandGroupChat } from "../../constants/brandGroupChatTokens";
import { HELP_SUPPORT_ARI_ROUTE, HELP_SUPPORT_NEW_CONVERSATION_ROUTE, HELP_SUPPORT_NEWS_ROUTE } from "../../constants/supportHostFacing";
import { SUPPORT_TICKETS_DISABLED_KEY, SUPPORT_TICKETS_STALE_TIME_MS, supportTicketKeys } from "../../hooks/supportTicketKeys";
import { useCommunityUnreadCount } from "../../hooks/useCommunity";
import { loadSupportScreens } from "../support/LazySupportScreens";
import { color, space } from "../../constants/designSystem";
import { describeUserFacingError } from "../../utils/paidPublishGuards";


// #4111 — the enquiry list loads with this route, never in the boot chunk.
// Same module as the enquiry route's thread, so the two share one lazy chunk.
const LazyBrandEnquiryListSection = React.lazy(async () => ({
  default: (await import("./BrandEnquiryScreens")).BrandEnquiryListSection,
}));

const SUPPORT_STATUS_KEYS = new Set(["new", "open", "pending", "resolved", "closed"]);

/**
 * #4734 SC-19 / D10 / D15: Mingla Support, pinned at the top of Messages. The
 * one place a host (and a staffer asking for help) starts or finds a support
 * conversation: New conversation, each of their conversations, then Ask Ari
 * and News from Mingla. Account has no support rows any more.
 */
function MinglaSupportGroup(): React.ReactElement {
  const router = useRouter();
  const { t } = useBusinessMediaTranslation();
  const { user, isAuthReady } = useAuth();
  const userId = user?.id ?? null;
  const enabled = isAuthReady && userId !== null;
  const tickets = useQuery({
    queryKey: enabled && userId !== null ? supportTicketKeys.byUser(userId) : SUPPORT_TICKETS_DISABLED_KEY,
    enabled,
    staleTime: SUPPORT_TICKETS_STALE_TIME_MS,
    queryFn: async () => (userId === null ? [] : (await loadSupportScreens()).listOwnSupportTickets(userId)),
  });
  const { count: newsUnread } = useCommunityUnreadCount();
  const own = (tickets.data ?? []).filter((ticket) => ticket.requester_user_id === userId);
  const unread = own.filter((ticket) => ticket.last_sender_kind === "staff" && ticket.status !== "resolved" && ticket.status !== "closed").length;
  return (
    <View style={styles.group} testID="messages-mingla-support">
      <View style={styles.groupHead}>
        <Text style={styles.groupTitle} accessibilityRole="header">{unread ? t("messages.support_title_count", { count: unread }) : t("messages.support_title")}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("messages.support_new_a11y")}
          onPress={() => router.push(HELP_SUPPORT_NEW_CONVERSATION_ROUTE as never)}
          style={({ pressed }) => [styles.groupAction, pressed && styles.supportRowPressed]}
          testID="messages-support-new"
        >
          <Icon name="plus" size={14} color={brandGroupChat.textPrimary} />
          <Text style={styles.groupActionText}>{t("messages.support_new")}</Text>
        </Pressable>
      </View>
      {tickets.isError ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t("messages.support_load_failed_a11y")} onPress={() => void tickets.refetch()} style={styles.supportRow}>
          <Text style={styles.supportText}>{t("messages.support_load_failed")}</Text>
        </Pressable>
      ) : null}
      {own.map((ticket) => {
        const replied = ticket.last_sender_kind === "staff" && ticket.status !== "resolved" && ticket.status !== "closed";
        return (
          <Pressable
            key={ticket.id}
            accessibilityRole="button"
            accessibilityLabel={t(replied ? "messages.support_ticket_reply_a11y" : "messages.support_ticket_a11y", { subject: ticket.subject })}
            onPress={() => router.push(`/support/${ticket.id}` as never)}
            style={({ pressed }) => [styles.supportRow, pressed && styles.supportRowPressed]}
            testID={`messages-support-ticket-${ticket.id}`}
          >
            <View style={styles.supportIcon}><Text style={styles.supportMark}>M</Text></View>
            <View style={styles.supportCopy}>
              <Text style={[styles.supportTitle, replied && styles.supportTitleUnread]} numberOfLines={1}>{t("messages.support_title")}</Text>
              <Text style={styles.supportText} numberOfLines={1}>{ticket.subject}</Text>
            </View>
            <View style={styles.supportTag}><Text style={styles.supportTagText}>{SUPPORT_STATUS_KEYS.has(ticket.status) ? t(`messages.support_status_${ticket.status}`) : ticket.status}</Text></View>
            {replied ? <View style={styles.supportDot} accessibilityLabel={t("messages.support_new_reply")} /> : null}
          </Pressable>
        );
      })}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("messages.support_ask_ari")}
        onPress={() => router.push(HELP_SUPPORT_ARI_ROUTE as never)}
        style={({ pressed }) => [styles.supportRow, pressed && styles.supportRowPressed]}
        testID="messages-support-ari"
      >
        <View style={styles.supportIcon}><Text style={styles.supportMark}>A</Text></View>
        <View style={styles.supportCopy}>
          <Text style={styles.supportTitle}>{t("messages.support_ask_ari")}</Text>
          <Text style={styles.supportText} numberOfLines={1}>{t("messages.support_ask_ari_sub")}</Text>
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={newsUnread ? t("messages.support_news_unread_a11y", { count: newsUnread }) : t("messages.support_news")}
        onPress={() => router.push(HELP_SUPPORT_NEWS_ROUTE as never)}
        style={({ pressed }) => [styles.supportRow, pressed && styles.supportRowPressed]}
        testID="messages-support-news"
      >
        <View style={styles.supportIcon}><Text style={styles.supportMark}>N</Text></View>
        <View style={styles.supportCopy}>
          <Text style={[styles.supportTitle, newsUnread > 0 && styles.supportTitleUnread]}>{t("messages.support_news")}</Text>
          <Text style={styles.supportText} numberOfLines={1}>{t("messages.support_news_sub")}</Text>
        </View>
        {newsUnread > 0 ? <View style={styles.supportDot} /> : null}
      </Pressable>
    </View>
  );
}

/** Mingla Support + customer enquiries: everything above the brands. */
function MessagesInboxHeader(): React.ReactElement {
  const router = useRouter();
  return (
    <View style={styles.header}>
      <MinglaSupportGroup />
      {/* #4111 D4 — customer enquiries sit above the brands. */}
      {/* #4420: the enquiries sit on the same 16 gutter as the support row
          and the brand rows (they ran to the pane edge). */}
      <View style={styles.enquiries}>
        <React.Suspense fallback={null}>
          <LazyBrandEnquiryListSection onOpen={(item) => router.push(brandEnquiryThreadRoute(item.id) as never)} />
        </React.Suspense>
      </View>
    </View>
  );
}

/**
 * #4420 — one row per brand. The GUESTS section is gone: a brand's Guest chat
 * is the Guests side of its one thread (Team | Guests switcher), opened from
 * the brand's row.
 */
export function BrandGroupInboxScreen(): React.ReactElement {
  const router = useRouter();
  const { user } = useAuth();
  const { groups, loading, error, refresh } = useBrandGroups();
  const guestChats = useBrandGuestChats();
  const staff = useSupportStaff();
  const { isWideDesktop } = useResponsiveLayout();
  const { t } = useBusinessMediaTranslation();

  const list = (
    <BrandGroupInboxList
      groups={groups}
      guestChats={guestChats.chats}
      guestActivity={guestChats.activity}
      loading={loading}
      // #4677 A — one wording owner: never a server code on screen.
      error={
        error === null
          ? null
          : describeUserFacingError(error, {
              screen: "brand_group_inbox",
              fallback: "Couldn't load Brand groups",
            })
      }
      onRetry={() => {
        void refresh();
        void guestChats.refresh();
      }}
      viewerId={user?.id ?? null}
      isStaff={staff.isStaff}
      onOpen={(row) => router.push(brandInboxRowHref(row) as never)}
      header={<MessagesInboxHeader />}
    />
  );

  return (
    <SafeScreen edges={["top"]} style={styles.screen} testID="brand-groups-messages-index">
      <TopBar leftKind="back" title="Messages" onBack={() => router.back()} rightSlot={null} />
      {/* #4931 §5.7 — "Notifications are off" with its fix, inside the safe
          area and under the top bar (as on Home and Notifications). */}
      <LazyPushOffBanner testID="messages-push-off-banner" />
      {isWideDesktop ? (
        <View style={styles.desktop}>
          <View style={styles.desktopList}>{list}</View>
          <ScrollView style={styles.desktopEmptyScroll} contentContainerStyle={styles.desktopEmpty}>
            <Icon name="chat" size={36} color={brandGroupChat.textMuted} />
            <Text style={styles.desktopEmptyTitle}>{t("messages.desktop_empty_title")}</Text>
            <Text style={styles.desktopEmptyText}>{t("messages.desktop_empty_body")}</Text>
          </ScrollView>
        </View>
      ) : list}
    </SafeScreen>
  );
}

const styles = StyleSheet.create({
  screen: { backgroundColor: brandGroupChat.screenBg },
  header: { gap: space[2], paddingBottom: space[2] },
  supportRow: { minHeight: 64, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, borderRadius: 16, backgroundColor: brandGroupChat.accentSoft },
  supportRowPressed: { opacity: 0.75 },
  supportIcon: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: color.fill.tile },
  supportCopy: { flex: 1, minWidth: 0, gap: 2 },
  supportTitle: { color: brandGroupChat.textPrimary, fontSize: 15, fontWeight: "700" },
  supportText: { color: brandGroupChat.textSoft, fontSize: 13 },
  supportTitleUnread: { fontWeight: "800" },
  supportMark: { color: brandGroupChat.textPrimary, fontSize: 16, fontWeight: "800" },
  supportTag: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: color.fill.tile },
  supportTagText: { color: brandGroupChat.textSecondary, fontSize: 11, fontWeight: "700" },
  supportDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: brandGroupChat.accent },
  group: { gap: space[1], marginHorizontal: space[4] },
  groupHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: space[1] },
  groupTitle: { color: brandGroupChat.textSecondary, fontSize: 13, fontWeight: "700", letterSpacing: 0.3 },
  groupAction: { minHeight: 32, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, borderRadius: 999, backgroundColor: color.fill.tile },
  groupActionText: { color: brandGroupChat.textPrimary, fontSize: 13, fontWeight: "600" },
  desktop: { flex: 1, flexDirection: "row" },
  enquiries: { marginHorizontal: space[4] },
  // #4420 one-thread design: the inbox column is 360.
  desktopList: { width: 360, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: brandGroupChat.hairline },
  desktopEmptyScroll: { flex: 1 },
  desktopEmpty: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: space[2], padding: space[7] },
  desktopEmptyTitle: { color: brandGroupChat.textPrimary, fontSize: 18, fontWeight: "700" },
  desktopEmptyText: { color: brandGroupChat.textSoft, fontSize: 14, lineHeight: 20, maxWidth: 380, textAlign: "center" },
});
