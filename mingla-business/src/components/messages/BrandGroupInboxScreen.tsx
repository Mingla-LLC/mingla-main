/**
 * #4304 — the /messages inbox screen (support row, customer enquiries and the
 * brand list, one row per brand since #4420). The /messages route loads it on demand through the
 * Brand-group thread route's module, so the inbox list, tiles, thread model
 * and chat tokens ship in ONE lazy web chunk instead of the eager __common
 * boot chunk (bundle-baseline-movement). Only app/messages/[conversationId].tsx
 * may import this file statically.
 */
import React, { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type TextStyle } from "react-native";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";

import { SafeScreen } from "../ui/SafeScreen";
import { LazyPushOffBanner } from "../notifications/LazyPushOffBanner";
import { TopBar } from "../ui/TopBar";
import { FitHeader, FitLine } from "../ui/FitHeader";
import { IconChrome } from "../ui/IconChrome";
import { LARGE_TEXT } from "../ui/balancedText";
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
import { HELP_SUPPORT_ARI_ROUTE, HELP_SUPPORT_NEW_CONVERSATION_ROUTE, NOTIFICATIONS_NEWS_ROUTE } from "../../constants/supportHostFacing";
import { SUPPORT_TICKETS_DISABLED_KEY, SUPPORT_TICKETS_STALE_TIME_MS, supportTicketKeys } from "../../hooks/supportTicketKeys";
import { loadSupportScreens } from "../support/LazySupportScreens";
import { color, space, type } from "../../constants/designSystem";
import { describeUserFacingError } from "../../utils/paidPublishGuards";


// #4111 — the enquiry list loads with this route, never in the boot chunk.
// Same module as the enquiry route's thread, so the two share one lazy chunk.
const LazyBrandEnquiryListSection = React.lazy(async () => ({
  default: (await import("./BrandEnquiryScreens")).BrandEnquiryListSection,
}));

const SUPPORT_STATUS_KEYS = new Set(["new", "open", "pending", "resolved", "closed"]);

/** One line of a row. At large text it wraps between words, and nothing is cut. */
function RowLine({ text, style, large }: { text: string; style: TextStyle & { fontSize: number }; large: boolean }): React.ReactElement {
  return large ? <FitLine text={text} textStyle={style} /> : <Text style={style} numberOfLines={1}>{text}</Text>;
}

/** The letter in a row's square, which does not grow with the reader's text. */
const RowMark = ({ letter }: { letter: string }): React.ReactElement => (
  <View style={styles.supportIcon}><Text style={styles.supportMark} allowFontScaling={false}>{letter}</Text></View>
);

/**
 * #4734 SC-19 / D10 / D15: Mingla Support, pinned at the top of Messages. The
 * one place a host (and a staffer asking for help) starts or finds a support
 * conversation: New conversation, each of their conversations, then Ask Ari
 * and News from Mingla. Account has no support rows any more.
 *
 * #4931: a payment dispute belongs to the brand and has no requester, so it is
 * here for everyone the server shows it to. The list is the one My requests
 * reads (listOwnSupportTickets), so nobody sees one here that they don't there.
 * A teammate's ordinary request stays in My requests only.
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
  const own = (tickets.data ?? []).filter((ticket) => ticket.requester_user_id === userId || ticket.money_only === true);
  const large = useWindowDimensions().fontScale >= LARGE_TEXT;
  const row = [styles.supportRow, large && styles.supportRowTall];
  // #4931: a payment dispute says the line of its chat and of My requests, not the ticket's own status.
  const [disputeLine, setDisputeLine] = useState<Awaited<ReturnType<typeof loadSupportScreens>>["supportListLabel"] | null>(null);
  const hasDispute = own.some((ticket) => ticket.dispute_proof);
  useEffect(() => {
    if (!hasDispute) return;
    loadSupportScreens().then(
      (screens) => setDisputeLine(() => screens.supportListLabel),
      (error: unknown) => console.warn("[messages] support screens did not load:", error),
    );
  }, [hasDispute]);
  const unread = own.filter((ticket) => ticket.last_sender_kind === "staff" && ticket.status !== "resolved" && ticket.status !== "closed").length;
  return (
    <View style={styles.group} testID="messages-mingla-support">
      <View style={[styles.groupHead, large && styles.groupHeadLarge]}>
        <Text style={styles.groupTitle} accessibilityRole="header">{unread ? t("messages.support_title_count", { count: unread }) : t("messages.support_title")}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("messages.support_new_a11y")}
          onPress={() => router.push(HELP_SUPPORT_NEW_CONVERSATION_ROUTE as never)}
          style={({ pressed }) => [styles.groupAction, large && styles.groupActionLarge, pressed && styles.supportRowPressed]}
          testID="messages-support-new"
        >
          <Icon name="plus" size={14} color={brandGroupChat.textPrimary} />
          {large ? (
            <View style={styles.supportCopy}><FitLine text={t("messages.support_new")} textStyle={styles.groupActionText} /></View>
          ) : <Text style={styles.groupActionText}>{t("messages.support_new")}</Text>}
        </Pressable>
      </View>
      {tickets.isError ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t("messages.support_load_failed_a11y")} onPress={() => void tickets.refetch()} style={row}>
          <Text style={styles.supportText}>{t("messages.support_load_failed")}</Text>
        </Pressable>
      ) : null}
      {own.map((ticket) => {
        const replied = ticket.last_sender_kind === "staff" && ticket.status !== "resolved" && ticket.status !== "closed";
        const line = ticket.dispute_proof ? disputeLine?.(ticket) : undefined;
        const tag = ticket.dispute_proof ? null : (
          <View style={styles.supportTag}><Text style={styles.supportTagText}>{SUPPORT_STATUS_KEYS.has(ticket.status) ? t(`messages.support_status_${ticket.status}`) : ticket.status}</Text></View>
        );
        const label = t(replied ? "messages.support_ticket_reply_a11y" : "messages.support_ticket_a11y", { subject: ticket.subject });
        return (
          <Pressable
            key={ticket.id}
            accessibilityRole="button"
            accessibilityLabel={line ? `${label}. ${line}` : label}
            onPress={() => router.push(`/support/${ticket.id}` as never)}
            style={({ pressed }) => [row, line !== undefined && styles.supportRowTall, pressed && styles.supportRowPressed]}
            testID={`messages-support-ticket-${ticket.id}`}
          >
            <RowMark letter="M" />
            <View style={styles.supportCopy}>
              <RowLine text={t("messages.support_title")} style={replied ? { ...styles.supportTitle, ...styles.supportTitleUnread } : styles.supportTitle} large={large} />
              <RowLine text={ticket.subject} style={styles.supportText} large={large} />
              {line !== undefined ? <FitLine text={line} textStyle={styles.supportText} /> : null}
              {large && tag ? <View style={styles.tagUnder}>{tag}</View> : null}
            </View>
            {large ? null : tag}
            {replied ? <View style={styles.supportDot} accessibilityLabel={t("messages.support_new_reply")} /> : null}
          </Pressable>
        );
      })}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("messages.support_ask_ari")}
        onPress={() => router.push(HELP_SUPPORT_ARI_ROUTE as never)}
        style={({ pressed }) => [row, pressed && styles.supportRowPressed]}
        testID="messages-support-ari"
      >
        <RowMark letter="A" />
        <View style={styles.supportCopy}>
          <RowLine text={t("messages.support_ask_ari")} style={styles.supportTitle} large={large} />
          <RowLine text={t("messages.support_ask_ari_sub")} style={styles.supportText} large={large} />
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("messages.support_news")}
        onPress={() => router.push(NOTIFICATIONS_NEWS_ROUTE as never)}
        style={({ pressed }) => [row, pressed && styles.supportRowPressed]}
        testID="messages-support-news"
      >
        <RowMark letter="N" />
        <View style={styles.supportCopy}>
          <RowLine text={t("messages.support_news")} style={styles.supportTitle} large={large} />
          <RowLine text={t("messages.support_news_sub")} style={styles.supportText} large={large} />
        </View>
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
  const largeText = useWindowDimensions().fontScale >= LARGE_TEXT;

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
      // #4931 §5.7 — "Notifications are off" with its fix. In the list: at the
      // largest text it can be taller than the screen, and has to scroll.
      lead={<LazyPushOffBanner testID="messages-push-off-banner" />}
      header={<MessagesInboxHeader />}
    />
  );

  return (
    <SafeScreen edges={["top"]} style={styles.screen} testID="brand-groups-messages-index">
      {/* The bar has one height; at large text the title needs a line of its own. */}
      {largeText ? (
        <FitHeader
          title="Messages"
          titleStyle={styles.title}
          align="center"
          left={<IconChrome icon="chevL" size={36} onPress={() => router.back()} accessibilityLabel="Back" />}
          right={<View style={styles.titleRight} />}
        />
      ) : <TopBar leftKind="back" title="Messages" onBack={() => router.back()} rightSlot={null} />}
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
  title: { ...type.h2, color: color.text1 },
  titleRight: { width: 36 },
  header: { gap: space[2], paddingBottom: space[2] },
  supportRow: { minHeight: 64, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, borderRadius: 16, backgroundColor: brandGroupChat.accentSoft },
  supportRowTall: { paddingVertical: space[2] },
  supportRowPressed: { opacity: 0.75 },
  supportIcon: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: color.fill.tile },
  supportCopy: { flex: 1, minWidth: 0, gap: 2 },
  supportTitle: { color: brandGroupChat.textPrimary, fontSize: 15, fontWeight: "700" },
  supportText: { color: brandGroupChat.textSoft, fontSize: 13 },
  supportTitleUnread: { fontWeight: "800" },
  supportMark: { color: brandGroupChat.textPrimary, fontSize: 16, fontWeight: "800" },
  supportTag: { maxWidth: "100%", paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: color.fill.tile },
  tagUnder: { flexDirection: "row" },
  supportTagText: { color: brandGroupChat.textSecondary, fontSize: 11, fontWeight: "700" },
  supportDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: brandGroupChat.accent },
  group: { gap: space[1], marginHorizontal: space[4] },
  groupHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: space[1] },
  groupHeadLarge: { flexDirection: "column", alignItems: "stretch", gap: space[1] },
  groupTitle: { color: brandGroupChat.textSecondary, fontSize: 13, fontWeight: "700", letterSpacing: 0.3 },
  groupAction: { minHeight: 32, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, borderRadius: 999, backgroundColor: color.fill.tile },
  groupActionLarge: { minHeight: 44, paddingVertical: space[1], borderRadius: 16 },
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
