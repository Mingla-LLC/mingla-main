/**
 * #4255 W5 — Mingla team in the Host app (rev 3 "Host app: Mingla team",
 * design contract v7 section 3): the chat list and Mentions, a new chat or
 * group, the staff-only settings group, and the screen a host who is not
 * staff sees. The thread lives in TeamThreadScreen.
 *
 * Every team route and the settings group load this one module lazily, so
 * none of it joins the bundle every Host app screen loads. Staff only: the
 * database refuses everyone else; these screens just say so kindly.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { FocusAnchor, FocusRow, useFocusRow } from "../ui/FocusRow";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { brandGroupChat } from "../../constants/brandGroupChatTokens";
import { color, radius, size, space, type } from "../../constants/designSystem";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import { teamChatKey } from "../../hooks/useBusinessNotifications";
import { supabase } from "../../services/supabase";
import {
  addTeamMembers,
  createTeamGroup,
  markAllWorkUpdatesRead,
  markTeamMentionRead,
  openOutside,
  openTeamDm,
  teamAdminUrl,
  type TeamMention,
  type TeamPerson,
  type TeamThread,
} from "../../services/teamChatService";
import { ScrollView } from "../../wrappers/SmartScrollView";
import { Icon } from "../ui/Icon";
import { FitSheet } from "../ui/FitSheet";
import { SafeScreen } from "../ui/SafeScreen";
import { Toast } from "../ui/Toast";
import { teamTime, useTeamText, type TeamT } from "./teamText";
import { PersonAvatar, TeamAccessGate, TeamAvatar, TeamHeader, TeamLockedScreen, useBack } from "./TeamCommon";
import { useSupportStaff } from "../../hooks/useSupportStaff";
import { teamHomeAccess } from "./teamHomeAccess";
import { LazySupportInboxScreen } from "../support/LazySupportScreens";
import { useTeamAccess, useTeamMentions, useTeamPeople, useTeamRealtime, useTeamThreads } from "./useTeamChat";
import { cardPeopleWords, filterWorkUpdates, localDay, localizeInstants, needsYou, workDueLabel, workUpdateCounts, type DueTone, type WorkUpdate, type WorkUpdateFilter } from "./workUpdates";

import { TeamThreadScreen } from "./TeamThreadScreen";
import { describeUserFacingError } from "../../utils/paidPublishGuards";
export { TeamLockedScreen } from "./TeamCommon";

function threadPreview(thread: TeamThread, t: TeamT): string {
  const last = thread.last_message;
  if (!last) return t("team.no_messages");
  const words = last.preview === "Photo" ? t("team.preview_photo") : last.preview === "Document" ? t("team.preview_document") : last.preview === "Link" ? t("team.preview_link") : last.preview ?? "";
  return `${last.author_name}: ${words}`;
}

function ThreadRow({ thread, onOpen }: { thread: TeamThread; onOpen: () => void }): React.ReactElement {
  const { t, language } = useTeamText();
  const unread = thread.unread > 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={unread ? t("team.thread_a11y_unread", { name: thread.title, count: thread.unread }) : thread.title}
      onPress={onOpen}
      style={({ pressed }) => [styles.threadRow, pressed && styles.pressed]}
      testID={`team-thread-${thread.id}`}
    >
      <TeamAvatar thread={thread} />
      <View style={styles.threadCopy}>
        <View style={styles.threadTop}>
          <Text style={[styles.threadName, unread && styles.bold]} numberOfLines={1}>{thread.title}</Text>
          {thread.kind !== "dm" ? <Text style={styles.memberCount}>{thread.member_count}</Text> : null}
          {thread.muted ? <Icon name="volumeOff" size={13} color={brandGroupChat.textMuted} /> : null}
        </View>
        <Text style={[styles.threadPreview, unread && styles.threadPreviewUnread]} numberOfLines={1}>{threadPreview(thread, t)}</Text>
      </View>
      <View style={styles.threadMeta}>
        <Text style={styles.threadTime}>{teamTime(thread.last_message?.at ?? thread.last_message_at, language)}</Text>
        {unread ? <View style={styles.unreadPill}><Text style={styles.unreadPillText}>{thread.unread > 99 ? "99+" : thread.unread}</Text></View> : null}
      </View>
    </Pressable>
  );
}

// ── Mingla team: Chats and Mentions ─────────────────────────────────────────

/**
 * #4255 rework (P3): the Chats and Mentions tab counts, the same two numbers
 * team_badge adds up for the M: chats with unread messages (muted chats left
 * out) and unread Admin mentions (team chat mentions live in their chats).
 */
export function teamTabCounts(
  threads: readonly Pick<TeamThread, "unread" | "muted">[],
  mentions: readonly Pick<TeamMention, "read_at" | "source_kind">[],
): { chats: number; mentions: number } {
  return {
    chats: threads.filter((x) => x.unread > 0 && !x.muted).length,
    mentions: mentions.filter((m) => m.read_at === null && m.source_kind !== "team_message").length,
  };
}

export function mentionKindLabel(mention: Pick<TeamMention, "kind" | "action"> & Partial<Pick<TeamMention, "source_kind" | "body_excerpt" | "decision">>, t: TeamT): string {
  // #4255 rework: the 09:00 "due and late" notice (ops_due_digest).
  if (mention.source_kind === "work_due") return t("team.kind_due");
  // #4255 Retest 2 (P3b): a decision is the server's per-person flag
  // (team_mentions.decision: the tag-change event, owners only), the same
  // flag Admin Messages groups decisions by; never the excerpt's words.
  if (mention.decision === true) return t("team.kind_decision");
  if (mention.kind === "mention") return t("team.kind_mention");
  if (mention.kind === "work_update") return t("team.kind_update");
  return t("team.kind_update");
}

const DUE_STYLE: Record<DueTone, { box: object; text: object }> = {
  over: { box: { backgroundColor: color.errorTint }, text: { color: color.errorText } },
  today: { box: { backgroundColor: color.warningTint }, text: { color: color.warning } },
  soon: { box: { backgroundColor: brandGroupChat.accentSoft }, text: { color: brandGroupChat.mentionText } },
  week: { box: { backgroundColor: brandGroupChat.strip }, text: { color: brandGroupChat.textPrimary } },
  later: { box: { backgroundColor: brandGroupChat.strip }, text: { color: brandGroupChat.textSecondary } },
  done: { box: { backgroundColor: color.successTint }, text: { color: color.success } },
  none: { box: {}, text: {} },
};

/** #4398: the due pill, the same words as the Admin board. */
function DuePill({ update }: { update: WorkUpdate }): React.ReactElement | null {
  const { t, language } = useTeamText();
  const due = workDueLabel(update.card ?? null, localDay(new Date().toISOString()) ?? "", t, language);
  if (due.tone === "none") return null;
  return (
    <View style={[styles.duePill, DUE_STYLE[due.tone].box]}>
      <Text style={[styles.duePillText, DUE_STYLE[due.tone].text]}>{due.text}</Text>
    </View>
  );
}

function MentionCard({ mention, highlighted, onOpen }: { mention: WorkUpdate; highlighted: boolean; onOpen: () => void }): React.ReactElement {
  const { t, language } = useTeamText();
  const unread = mention.read_at === null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${mentionKindLabel(mention, t)}: ${localizeInstants(mention.body_excerpt, language)}`}
      onPress={onOpen}
      style={({ pressed }) => [styles.mentionCard, highlighted && styles.mentionCardHighlighted, needsYou(mention) && unread && styles.mentionCardNeeds, pressed && styles.pressed]}
      testID={`team-mention-${mention.id}`}
    >
      <View style={styles.mentionTop}>
        <View style={[styles.dot, unread && styles.dotUnread]} />
        <Text style={styles.kindLabel}>{mentionKindLabel(mention, t)}</Text>
        <Text style={styles.mentionWho} numberOfLines={1}>{`${mention.actor_name} · ${teamTime(mention.created_at, language)}`}</Text>
      </View>
      {mention.body_excerpt ? <Text style={[styles.mentionQuote, unread && styles.bold]}>{localizeInstants(mention.body_excerpt, language)}</Text> : null}
      <DuePill update={mention} />
    </Pressable>
  );
}

/** #4398 (Q1 default): the card, read-only, with what changed and a way to Admin. */
function WorkCardSheet({ update, onClose, onOpenAdmin }: { update: WorkUpdate | null; onClose: () => void; onOpenAdmin: (u: WorkUpdate) => void }): React.ReactElement {
  const { t, language } = useTeamText();
  const card = update?.card ?? null;
  return (
    <FitSheet visible={update !== null} onClose={onClose} testID="team-card-sheet"
      header={update ? (
        <View style={[styles.sheetTop, styles.sheetHead]}>
          <Text style={styles.sheetCrumb} numberOfLines={2}>
            {card ? `#${card.number}${card.parent ? ` · ↳ #${card.parent.number} ${card.parent.title}` : ""}` : mentionKindLabel(update, t)}
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel={t("team.close")} onPress={onClose} hitSlop={8} style={styles.iconButton} testID="team-card-sheet-close">
            <Icon name="close" size={18} color={brandGroupChat.textPrimary} />
          </Pressable>
        </View>
      ) : null}
      footer={update ? (
        <View style={styles.sheetFoot}>
          <Pressable accessibilityRole="link" accessibilityLabel={t("team.open_admin")} onPress={() => onOpenAdmin(update)}
            style={({ pressed }) => [styles.openAdmin, pressed && styles.pressed]} testID="team-card-sheet-admin">
            <Text style={styles.openAdminText}>{t("team.open_admin")}</Text>
            <Icon name="externalLink" size={14} color={brandGroupChat.mineText} />
          </Pressable>
          <Text style={styles.footnote}>{t("team.sheet_read_only")}</Text>
        </View>
      ) : null}>
      {update ? (
        <View style={[styles.sheetBody, styles.sheetBodyAboveFoot]}>
          {card ? <Text style={styles.sheetTitle}>{card.title}</Text> : null}
          {card ? (
            <View style={styles.sheetMeta}>
              <DuePill update={update} />
              <Text style={styles.sheetPeople}>{cardPeopleWords(card, t)}</Text>
            </View>
          ) : null}
          <View style={styles.sheetChanged}>
            <Text style={styles.sheetChangedLabel}>{t("team.what_changed")}</Text>
            <Text style={styles.mentionQuote}>{localizeInstants(update.body_excerpt, language)}</Text>
          </View>
        </View>
      ) : null}
    </FitSheet>
  );
}

/**
 * The one Mingla team route (/team): the chat list and Mentions, a chat
 * (?thread=<id>), or a new chat, group or added people (?compose=chat|group|add).
 * One route keeps the router's list in the boot bundle short.
 */
export function TeamScreen(): React.ReactElement {
  const params = useLocalSearchParams<{ thread?: string; compose?: string }>();
  if (typeof params.compose === "string") return <TeamAccessGate>{(userId) => <TeamNewChat userId={userId} />}</TeamAccessGate>;
  if (typeof params.thread === "string") return <TeamThreadScreen />;
  return <TeamHomeGate />;
}

function TeamHomeGate(): React.ReactElement {
  const access = useTeamAccess();
  const support = useSupportStaff();
  const { t } = useTeamText();
  if (access.checking || support.isResolving) {
    return (
      <SafeScreen edges={["top", "bottom"]} style={styles.screen} testID="team-checking">
        <View style={styles.state}><ActivityIndicator color={color.text2} accessibilityLabel={t("team.loading")} /></View>
      </SafeScreen>
    );
  }
  const verdict = teamHomeAccess(access, support);
  if (verdict !== "locked" && access.userId !== null) {
    return <TeamHome userId={access.userId} supportStaff={support.isStaff} supportOnly={verdict === "support_only"} />;
  }
  // Not a teammate and not on the rota: the team check's own error and retry, or the lock.
  if (access.error) return <TeamAccessGate>{(userId) => <TeamHome userId={userId} supportStaff={false} supportOnly={false} />}</TeamAccessGate>;
  return <TeamLockedScreen />;
}

type TeamHomeTab = "chats" | "mentions" | "support";

function TeamHome({ userId, supportStaff, supportOnly }: { userId: string; supportStaff: boolean; supportOnly: boolean }): React.ReactElement {
  const { t } = useTeamText();
  const router = useRouter();
  const back = useBack();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ tab?: string; mention?: string }>();
  const { isWideDesktop } = useResponsiveLayout();
  const initialTab: TeamHomeTab = supportOnly || (supportStaff && params.tab === "support") ? "support" : params.tab === "mentions" ? "mentions" : "chats";
  const [tab, setTab] = useState<TeamHomeTab>(initialTab);
  const [supportCounts, setSupportCounts] = useState<{ mine: number; unassigned: number }>({ mine: 0, unassigned: 0 });
  const tabs: TeamHomeTab[] = supportOnly ? ["support"] : supportStaff ? ["chats", "support", "mentions"] : ["chats", "mentions"];
  const [find, setFind] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [filter, setFilter] = useState<WorkUpdateFilter>("all");  // #4398
  const [sheet, setSheet] = useState<WorkUpdate | null>(null);
  useEffect(() => {
    if (params.tab === "mentions" && !supportOnly) setTab("mentions");
    if (params.tab === "support" && supportStaff) setTab("support");
  }, [params.tab, params.mention, supportOnly, supportStaff]);

  // Support-only rota staff never read team chats or updates.
  const teamOn = !supportOnly;
  const threads = useTeamThreads(userId, teamOn);
  const mentions = useTeamMentions(userId, teamOn);
  const people = useTeamPeople(userId, teamOn && find.trim().length > 0);
  useTeamRealtime(userId, null, teamOn);

  const list = threads.data?.threads ?? [];
  // #4255 rework (P3): the tabs count exactly what the M badge counts.
  const mentionFocus = useFocusRow(params.mention ?? null); // #4931 — scroll to the tapped card
  const { chats: unreadChats, mentions: unreadMentions } = teamTabCounts(list, mentions.data ?? []);
  const query = find.trim().toLowerCase();
  const shownThreads = query ? list.filter((x) => x.title.toLowerCase().includes(query)) : list;
  const dmWith = new Set(list.filter((x) => x.kind === "dm").map((x) => x.other_user_id));
  const shownPeople = query ? (people.data ?? []).filter((p) => !p.me && !dmWith.has(p.user_id) && p.name.toLowerCase().includes(query)) : [];

  const dm = useMutation({
    mutationFn: (person: TeamPerson) => openTeamDm(person.user_id),
    onSuccess: (thread) => {
      void queryClient.invalidateQueries({ queryKey: teamChatKey(userId, "threads") });
      setFind("");
      router.push(`/team?thread=${thread.id}` as never);
    },
    onError: (error) => setToast(describeUserFacingError(error, { screen: "team_chat", fallback: t("team.try_again") })),
  });

  // #4398: a tap opens the read-only card sheet and marks the notice read.
  const openMention = useCallback(async (mention: WorkUpdate) => {
    setSheet(mention);
    if (mention.read_at !== null) return;
    try {
      await markTeamMentionRead(mention.id);
      void queryClient.invalidateQueries({ queryKey: teamChatKey(userId, "mentions") });
      void queryClient.invalidateQueries({ queryKey: teamChatKey(userId, "badge") });
    } catch (error) {
      setToast(describeUserFacingError(error, { screen: "team_chat", fallback: t("team.try_again") }));
    }
  }, [queryClient, t, userId]);
  const openAdmin = useCallback(async (mention: TeamMention) => {
    try {
      await openOutside(teamAdminUrl(mention));
    } catch {
      setToast(t("team.open_admin_failed"));
    }
  }, [t]);
  const markAll = useMutation({
    mutationFn: markAllWorkUpdatesRead,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: teamChatKey(userId, "mentions") });
      void queryClient.invalidateQueries({ queryKey: teamChatKey(userId, "badge") });
    },
    onError: (error) => setToast(describeUserFacingError(error, { screen: "team_chat", fallback: t("team.try_again") })),
  });
  const updates = (mentions.data ?? []) as WorkUpdate[];
  const counts = workUpdateCounts(updates);
  const shownUpdates = filterWorkUpdates(updates, filter);

  const chatsPane = (
        <ScrollView style={styles.flex} contentContainerStyle={styles.listContent} keyboardShouldPersistTaps="handled">
          <View style={styles.findRow}>
            <TextInput
              value={find}
              onChangeText={setFind}
              placeholder={t("team.find_placeholder")}
              placeholderTextColor={brandGroupChat.textMuted}
              style={styles.findInput}
              accessibilityLabel={t("team.find_placeholder")}
              autoCorrect={false}
              testID="team-find"
            />
            <Pressable accessibilityRole="button" accessibilityLabel={t("team.new_group")} onPress={() => router.push("/team?compose=group" as never)} style={styles.chipButton} testID="team-new-group">
              <Text style={styles.chipButtonText}>{t("team.new_group")}</Text>
            </Pressable>
          </View>
          {threads.isPending ? (
            <View style={styles.state}><ActivityIndicator color={color.text2} accessibilityLabel={t("team.loading")} /></View>
          ) : threads.isError ? (
            <View style={styles.state}>
              <Text style={styles.stateText}>{describeUserFacingError(threads.error, { screen: "team_chat", fallback: t("team.load_failed") })}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={t("team.retry")} onPress={() => void threads.refetch()} style={styles.chipButton}>
                <Text style={styles.chipButtonText}>{t("team.retry")}</Text>
              </Pressable>
            </View>
          ) : (
            <>
              {shownThreads.map((thread) => (
                <ThreadRow key={thread.id} thread={thread} onOpen={() => router.push(`/team?thread=${thread.id}` as never)} />
              ))}
              {shownPeople.map((person) => (
                <Pressable
                  key={person.user_id}
                  accessibilityRole="button"
                  accessibilityLabel={person.name}
                  disabled={dm.isPending}
                  onPress={() => dm.mutate(person)}
                  style={({ pressed }) => [styles.threadRow, pressed && styles.pressed]}
                >
                  <PersonAvatar name={person.name} id={person.user_id} size={38} />
                  <View style={styles.threadCopy}>
                    <Text style={styles.threadName} numberOfLines={1}>{person.name}</Text>
                    <Text style={styles.threadPreview} numberOfLines={1}>{t("team.direct_message")}</Text>
                  </View>
                  {dm.isPending && dm.variables?.user_id === person.user_id ? <ActivityIndicator color={color.text2} /> : null}
                </Pressable>
              ))}
              {query && people.isPending ? <View style={styles.state}><ActivityIndicator color={color.text2} /></View> : null}
              {shownThreads.length === 0 && shownPeople.length === 0 && !(query && people.isPending) ? (
                <View style={styles.state}><Text style={styles.stateText}>{query ? t("team.find_none", { query: find.trim() }) : t("team.empty_chats")}</Text></View>
              ) : null}
              <Text style={styles.footnote}>{t("team.sync_note")}</Text>
            </>
          )}
        </ScrollView>
  );
  const updatesPane = (
        <ScrollView ref={mentionFocus.scrollRef} style={styles.flex} contentContainerStyle={styles.listContent}>
          <FocusAnchor focus={mentionFocus} />
          {mentions.isPending ? (
            <View style={styles.state}><ActivityIndicator color={color.text2} accessibilityLabel={t("team.loading")} /></View>
          ) : mentions.isError ? (
            <View style={styles.state}>
              <Text style={styles.stateText}>{describeUserFacingError(mentions.error, { screen: "team_chat", fallback: t("team.load_failed") })}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={t("team.retry")} onPress={() => void mentions.refetch()} style={styles.chipButton}>
                <Text style={styles.chipButtonText}>{t("team.retry")}</Text>
              </Pressable>
            </View>
          ) : updates.length === 0 ? (
            <View style={styles.state}><Text style={styles.stateText}>{t("team.empty_mentions")}</Text></View>
          ) : (
            <>
              <View style={styles.filterRow}>
                {(["all", "needs", "mentions"] as const).map((key) => {
                  const label = key === "all" ? t("team.filter_all") : key === "needs" ? t("team.filter_needs") : t("team.tab_mentions");
                  const n = counts[key];
                  return (
                    <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: filter === key }} accessibilityLabel={n ? `${label}, ${n}` : label}
                      onPress={() => setFilter(key)} style={[styles.filterChip, filter === key && styles.filterChipOn]} testID={`team-filter-${key}`}>
                      <Text style={[styles.filterChipText, filter === key && styles.filterChipTextOn]}>{n ? `${label} ${n}` : label}</Text>
                    </Pressable>
                  );
                })}
                <Pressable accessibilityRole="button" accessibilityLabel={t("team.mark_all_read")} disabled={counts.all === 0 || markAll.isPending}
                  onPress={() => markAll.mutate()} style={[styles.markAll, (counts.all === 0 || markAll.isPending) && styles.disabled]} testID="team-mark-all-read">
                  <Text style={styles.markAllText}>{t("team.mark_all_read")}</Text>
                </Pressable>
              </View>
              {shownUpdates.length === 0 ? (
                <View style={styles.state}><Text style={styles.stateText}>{t("team.empty_filter")}</Text></View>
              ) : shownUpdates.map((mention) => (
                <FocusRow key={mention.id} id={mention.id} focus={mentionFocus}>
                  <MentionCard mention={mention} highlighted={params.mention === mention.id} onOpen={() => void openMention(mention)} />
                </FocusRow>
              ))}
            </>
          )}

          <Text style={styles.footnote}>{t("team.mentions_note")}</Text>
        </ScrollView>
  );

  // #4734 SC-18: Chats, Support and Updates. The Support tab's count is the
  // Unassigned chats (the ones nobody has), as on the Admin desk.
  const tabBar = (
    <View style={styles.segment} accessibilityRole="tablist">
      {tabs.map((key) => {
        const n = key === "chats" ? unreadChats : key === "mentions" ? unreadMentions : supportCounts.unassigned;
        const label = key === "chats" ? t("team.tab_chats") : key === "mentions" ? t("team.tab_updates") : t("team.tab_support");
        return (
          <Pressable
            key={key}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === key }}
            accessibilityLabel={n ? `${label}, ${n}` : label}
            onPress={() => setTab(key)}
            style={[styles.segmentButton, tab === key && styles.segmentButtonOn]}
            testID={`team-tab-${key}`}
          >
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} maxFontSizeMultiplier={1.2} style={[styles.segmentText, tab === key && styles.segmentTextOn]}>{n ? `${label} · ${n}` : label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
  // Mounted while the home is open so the tab's count stays live; shown only on its tab.
  const supportPane = supportStaff ? <LazySupportInboxScreen onCounts={setSupportCounts} /> : null;

  return (
    <SafeScreen edges={["top", "bottom"]} style={styles.screen} testID="team-home">
      <TeamHeader
        title={t("team.title")}
        onBack={back}
        right={(
          <Pressable accessibilityRole="button" accessibilityLabel={t("team.settings")} onPress={() => router.push("/account/notifications" as never)} hitSlop={6} style={styles.iconButton} testID="team-settings">
            <Icon name="settings" size={19} color={brandGroupChat.textPrimary} />
          </Pressable>
        )}
      />
      {/* #4420 kit (team-home, web): desktop shows Chats and Work updates
          side by side as two panels; the phone keeps the segmented switch. */}
      {supportStaff ? <View style={styles.segmentWrap}>{tabBar}</View> : null}
      {supportPane ? <View style={tab === "support" ? styles.flex : styles.hidden}>{supportPane}</View> : null}
      {tab === "support" ? null : isWideDesktop ? (
        <View style={styles.deskPanes}>
          <View style={styles.deskPane}>
            <Text style={styles.deskPaneTitle} accessibilityRole="header">{t("team.tab_chats")}</Text>
            {chatsPane}
          </View>
          <View style={styles.deskPane}>
            <Text style={styles.deskPaneTitle} accessibilityRole="header">
              {unreadMentions ? `${t("team.tab_updates")} · ${unreadMentions}` : t("team.tab_updates")}
            </Text>
            {updatesPane}
          </View>
        </View>
      ) : (
        <>
          {supportStaff ? null : tabBar}
          {tab === "chats" ? chatsPane : updatesPane}
        </>
      )}
      <WorkCardSheet update={sheet} onClose={() => setSheet(null)} onOpenAdmin={(u) => void openAdmin(u)} />
      <View style={styles.toastWrap} pointerEvents="box-none">
        <Toast visible={toast !== null} kind="error" message={toast ?? ""} onDismiss={() => setToast(null)} />
      </View>
    </SafeScreen>
  );
}

// ── New chat or group ───────────────────────────────────────────────────────

function TeamNewChat({ userId }: { userId: string }): React.ReactElement {
  const { t } = useTeamText();
  const router = useRouter();
  const back = useBack("/team");
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ compose?: string; thread?: string }>();
  const mode: "chat" | "group" | "add" = params.compose === "group" ? "group" : params.compose === "add" && typeof params.thread === "string" ? "add" : "chat";
  const group = mode !== "chat";
  const people = useTeamPeople(userId, true);
  const [name, setName] = useState("");
  const [find, setFind] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const others = useMemo(() => (people.data ?? []).filter((p) => !p.me && p.name.toLowerCase().includes(find.trim().toLowerCase())), [find, people.data]);

  const create = useMutation({
    mutationFn: async (ids: string[]): Promise<string> => {
      if (mode === "add") { await addTeamMembers(params.thread as string, ids); return params.thread as string; }
      return (mode === "group" ? await createTeamGroup(name.trim(), ids) : await openTeamDm(ids[0])).id;
    },
    onSuccess: (threadId) => {
      void queryClient.invalidateQueries({ queryKey: teamChatKey(userId, "threads") });
      void queryClient.invalidateQueries({ queryKey: teamChatKey(userId, "messages", threadId) });
      if (mode === "add") back();
      else router.replace(`/team?thread=${threadId}` as never);
    },
    onError: (error) => setToast(describeUserFacingError(error, { screen: "team_chat", fallback: t("team.try_again") })),
  });

  const choose = (person: TeamPerson): void => {
    if (!group) {
      if (!create.isPending) create.mutate([person.user_id]);
      return;
    }
    setPicked((current) => (current.includes(person.user_id) ? current.filter((id) => id !== person.user_id) : [...current, person.user_id]));
  };
  const canCreate = !create.isPending && (mode === "add" ? picked.length > 0 : name.trim().length > 0 && name.trim().length <= 80);
  const title = mode === "group" ? t("team.new_group_title") : mode === "add" ? t("team.add_people") : t("team.new_chat_title");
  const action = mode === "add" ? t("team.add_count", { n: picked.length }) : picked.length ? t("team.create_group_count", { n: picked.length }) : t("team.create_group");

  return (
    <SafeScreen edges={["top", "bottom"]} style={styles.screen} testID="team-new">
      <TeamHeader title={title} onBack={back} />
      <ScrollView style={styles.flex} contentContainerStyle={styles.listContent} keyboardShouldPersistTaps="handled">
        {mode === "group" ? (
          <TextInput
            value={name}
            onChangeText={setName}
            maxLength={80}
            placeholder={t("team.group_name")}
            placeholderTextColor={brandGroupChat.textMuted}
            style={styles.findInput}
            accessibilityLabel={t("team.group_name")}
            testID="team-group-name"
          />
        ) : null}
        <TextInput
          value={find}
          onChangeText={setFind}
          placeholder={t("team.find_teammate")}
          placeholderTextColor={brandGroupChat.textMuted}
          style={[styles.findInput, styles.findGap]}
          accessibilityLabel={t("team.find_teammate")}
          autoCorrect={false}
        />
        {people.isPending ? (
          <View style={styles.state}><ActivityIndicator color={color.text2} accessibilityLabel={t("team.loading")} /></View>
        ) : people.isError ? (
          <View style={styles.state}>
            <Text style={styles.stateText}>{describeUserFacingError(people.error, { screen: "team_chat", fallback: t("team.load_failed") })}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t("team.retry")} onPress={() => void people.refetch()} style={styles.chipButton}>
              <Text style={styles.chipButtonText}>{t("team.retry")}</Text>
            </Pressable>
          </View>
        ) : others.length === 0 ? (
          <View style={styles.state}><Text style={styles.stateText}>{t("team.no_teammates")}</Text></View>
        ) : others.map((person) => {
          const on = picked.includes(person.user_id);
          return (
            <Pressable
              key={person.user_id}
              accessibilityRole={group ? "checkbox" : "button"}
              accessibilityState={group ? { checked: on } : undefined}
              accessibilityLabel={group ? person.name : person.name}
              onPress={() => choose(person)}
              style={({ pressed }) => [styles.threadRow, pressed && styles.pressed]}
            >
              <PersonAvatar name={person.name} id={person.user_id} size={36} />
              <View style={styles.threadCopy}><Text style={styles.threadName} numberOfLines={1}>{person.name}</Text></View>
              {group ? <View style={[styles.check, on && styles.checkOn]}>{on ? <Icon name="check" size={14} color={brandGroupChat.mineText} /> : null}</View> : null}
            </Pressable>
          );
        })}
      </ScrollView>
      {group ? (
        <View style={styles.footerBar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={action}
            accessibilityState={{ disabled: !canCreate, busy: create.isPending }}
            disabled={!canCreate}
            onPress={() => create.mutate(picked)}
            style={[styles.primaryButton, !canCreate && styles.disabled]}
            testID="team-create-group"
          >
            {create.isPending ? <ActivityIndicator color={brandGroupChat.mineText} /> : <Text style={styles.primaryButtonText}>{action}</Text>}
          </Pressable>
        </View>
      ) : null}
      <View style={styles.toastWrap} pointerEvents="box-none">
        <Toast visible={toast !== null} kind="error" message={toast ?? ""} onDismiss={() => setToast(null)} />
      </View>
    </SafeScreen>
  );
}

// ── Settings: the staff-only group on the Notifications screen ──────────────

// #4255 fix-up: direct messages and group messages are switched apart
// (business.team_message, business.team_group_message). A group message only
// ever pushes (team chat lives in Mingla team, never the bell), so its row has
// a push switch alone.
type TeamPrefChannel = "inapp" | "push";
// #4255 rework: a DM never makes an in-app notice (it is read in its chat),
// so its row has the push switch alone (orchestrator decision, 11 Nov); "My
// cards due and late" is the 09:00 push (design contract). The group row's
// words follow its push switch (hintOn).
export const TEAM_PREF_ROWS: readonly {
  key: "business.team_mention" | "business.team_decision" | "business.team_message" | "business.team_group_message" | "business.team_due";
  label: "team.pref_mentions" | "team.pref_decisions" | "team.pref_messages" | "team.pref_group_messages" | "team.pref_due";
  hint: "team.pref_mentions_hint" | "team.pref_decisions_hint" | "team.pref_messages_hint" | "team.pref_group_messages_hint" | "team.pref_due_hint";
  hintOn?: "team.pref_group_messages_hint_on";
  channels: readonly TeamPrefChannel[];
}[] = [
  { key: "business.team_mention", label: "team.pref_mentions", hint: "team.pref_mentions_hint", channels: ["inapp", "push"] },
  { key: "business.team_decision", label: "team.pref_decisions", hint: "team.pref_decisions_hint", channels: ["inapp", "push"] },
  { key: "business.team_message", label: "team.pref_messages", hint: "team.pref_messages_hint", channels: ["push"] },
  { key: "business.team_group_message", label: "team.pref_group_messages", hint: "team.pref_group_messages_hint", hintOn: "team.pref_group_messages_hint_on", channels: ["push"] },
  { key: "business.team_due", label: "team.pref_due", hint: "team.pref_due_hint", channels: ["inapp", "push"] },
];
type TeamPrefKey = (typeof TEAM_PREF_ROWS)[number]["key"];
interface TeamPrefRow { category_key: string; channel: string; enabled: boolean }

/**
 * Whether a switch is on. No row means the category's default: in-app and
 * push on, except group message pushes, which stay off until switched on
 * (a group pushes only on a mention; team_chat_enqueue).
 */
export function teamPrefOn(rows: readonly TeamPrefRow[], key: TeamPrefKey, channel: TeamPrefChannel): boolean {
  const row = rows.find((r) => r.category_key === key && r.channel === channel);
  if (row) return row.enabled;
  return key !== "business.team_group_message";
}

/** The words under a setting, following its push switch (#4255 rework). */
export function teamPrefHintKey(row: (typeof TEAM_PREF_ROWS)[number], rows: readonly TeamPrefRow[]): (typeof TEAM_PREF_ROWS)[number]["hint"] | "team.pref_group_messages_hint_on" {
  return row.hintOn && teamPrefOn(rows, row.key, "push") ? row.hintOn : row.hint;
}

/** One set of settings for Admin and the Host app: notification_channel_prefs. */
export function TeamNotificationPrefs({ userId }: { userId: string }): React.ReactElement {
  const { t } = useTeamText();
  const queryClient = useQueryClient();
  const [toast, setToast] = useState<string | null>(null);
  const prefs = useQuery({
    queryKey: teamChatKey(userId, "prefs"),
    queryFn: async (): Promise<TeamPrefRow[]> => {
      const { data, error } = await supabase
        .from("notification_channel_prefs")
        .select("category_key, channel, enabled")
        .eq("user_id", userId)
        .in("category_key", TEAM_PREF_ROWS.map((r) => r.key));
      if (error) throw new Error(error.message || t("team.load_failed"));
      return (data ?? []) as TeamPrefRow[];
    },
    staleTime: 60 * 1000,
  });
  const save = useMutation({
    mutationFn: async ({ key, channel, on }: { key: TeamPrefKey; channel: TeamPrefChannel; on: boolean }): Promise<void> => {
      // Group message pushes off = back to the default (mentions only).
      const result = key === "business.team_group_message" && channel === "push" && !on
        ? await supabase.from("notification_channel_prefs").delete().eq("user_id", userId).eq("category_key", key).eq("channel", channel)
        : await supabase.from("notification_channel_prefs").upsert({ user_id: userId, category_key: key, channel, enabled: on, updated_at: new Date().toISOString() });
      if (result.error) throw new Error(result.error.message || t("team.save_failed"));
    },
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: teamChatKey(userId, "prefs") }); },
    onError: () => setToast(t("team.save_failed")),
  });
  const rows = prefs.data ?? [];
  const busy = prefs.isPending || save.isPending;
  // #4255 bundle budget: the device zone comes from the top bar's lazy chunk
  // (teamBadge.tsx). A static import here would share teamBadge between that
  // chunk and this one, and Metro would hoist it into the eager __common.
  const [zone, setZone] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    import("./teamBadge")
      .then((badgeModule) => { if (live) setZone(badgeModule.deviceTimeZone()); })
      .catch((err: unknown) => {
        // The line stays hidden; nothing for the person to do. Logged so a
        // broken chunk is seen.
        console.warn("[#4255] could not read the device time zone:", err instanceof Error ? err.message : String(err));
      });
    return () => { live = false; };
  }, []);
  return (
    <View style={styles.prefsCard} testID="team-prefs">
      <Text style={styles.prefsTitle}>{t("team.prefs_title")}</Text>
            {prefs.isError ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t("team.retry")} onPress={() => void prefs.refetch()} style={styles.chipButton}>
          <Text style={styles.chipButtonText}>{t("team.load_failed")}</Text>
        </Pressable>
      ) : null}
      <View style={styles.prefsHead}>
        <Text style={styles.prefsHeadLabel} />
        <Text style={styles.prefsCol}>{t("team.col_inapp")}</Text>
        <Text style={styles.prefsCol}>{t("team.col_push")}</Text>
      </View>
      {TEAM_PREF_ROWS.map((row) => (
        <View key={row.key} style={styles.prefsRow}>
          <View style={styles.flex}>
            <Text style={styles.prefsLabel}>{t(row.label)}</Text>
            <Text style={styles.prefsRowHint} testID={`team-pref-${row.key}-hint`}>{t(teamPrefHintKey(row, rows))}</Text>
          </View>
          {(["inapp", "push"] as const).map((channel) => {
            if (!row.channels.includes(channel)) return <View key={channel} style={styles.prefsSwitch} testID={`team-pref-${row.key}-${channel}-none`} />;
            const on = teamPrefOn(rows, row.key, channel);
            return (
              <View key={channel} style={styles.prefsSwitch}>
                <Switch
                  value={on}
                  disabled={busy || prefs.isError}
                  onValueChange={(next) => save.mutate({ key: row.key, channel, on: next })}
                  trackColor={{ false: color.fill.step, true: color.paper }}
                  thumbColor={color.textStrong}
                  accessibilityLabel={`${t(row.label)}: ${channel === "push" ? t("team.col_push") : t("team.col_inapp")}`}
                  accessibilityState={{ checked: on, disabled: busy }}
                  testID={`team-pref-${row.key}-${channel}`}
                />
              </View>
            );
          })}
        </View>
      ))}
      {/* #4255 rework 2 (P1): the zone quiet hours and the 09:00 notice use,
          saved from this device (teamBadge.tsx, team_set_my_timezone). */}
      {zone ? <Text style={styles.footnote} testID="team-prefs-timezone">{t("team.timezone_line", { zone })}</Text> : null}
      <Text style={styles.footnote}>{t("team.prefs_sync")}</Text>
      {toast ? (
        <Pressable accessibilityRole="button" accessibilityLabel={toast} onPress={() => setToast(null)}>
          <Text style={styles.prefsError}>{toast}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: brandGroupChat.screenBg },
  flex: { flex: 1 },
  deskPanes: { flex: 1, minHeight: 0, flexDirection: "row", gap: size.gutter, padding: space[6], paddingTop: space[4] },
  deskPane: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    paddingTop: space[5],
    gap: space[3],
    borderRadius: radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
    overflow: "hidden",
  },
  deskPaneTitle: { ...type.h2, color: color.text1, paddingHorizontal: space[4] },
  header: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: space[2], paddingHorizontal: space[4], borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: brandGroupChat.hairline },
  headerTitle: { flex: 1, color: brandGroupChat.textPrimary, fontSize: 17, fontWeight: "700" },
  headerRight: { flexDirection: "row", alignItems: "center", gap: space[1] },
  iconButton: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  pressed: { opacity: 0.7 },
  bold: { fontWeight: "700", color: brandGroupChat.textPrimary },
  disabled: { opacity: 0.45 },
  state: { padding: space[6], alignItems: "center", justifyContent: "center", gap: space[4] },
  stateText: { color: brandGroupChat.textSecondary, fontSize: 14, lineHeight: 20, textAlign: "center" },
  locked: { margin: space[6], marginTop: space[7], gap: space[2], alignItems: "center" },
  lockedTitle: { color: brandGroupChat.textPrimary, fontSize: 17, fontWeight: "700", textAlign: "center" },
  lockedBody: { color: brandGroupChat.textSecondary, fontSize: 14, lineHeight: 20, textAlign: "center", marginBottom: space[2] },
  chipButton: { minHeight: 36, paddingHorizontal: space[4], borderRadius: radius.full, borderWidth: 1, borderColor: brandGroupChat.hairline, backgroundColor: brandGroupChat.surfaceRaised, alignItems: "center", justifyContent: "center" },
  chipButtonText: { color: brandGroupChat.textPrimary, fontSize: 13, fontWeight: "600" },
  segmentWrap: { flexShrink: 0 },
  hidden: { display: "none" },
  segment: { flexDirection: "row", margin: space[4], marginBottom: space[2], padding: 3, gap: 3, borderRadius: radius.md, backgroundColor: brandGroupChat.surface },
  segmentButton: { flex: 1, minWidth: 0, paddingHorizontal: 4, minHeight: 34, borderRadius: radius.sm, alignItems: "center", justifyContent: "center" },
  segmentButtonOn: { backgroundColor: brandGroupChat.surfaceRaised },
  segmentText: { color: brandGroupChat.textSecondary, fontSize: 13, fontWeight: "500" },
  segmentTextOn: { color: brandGroupChat.textPrimary, fontWeight: "700" },
  listContent: { paddingHorizontal: space[4], paddingBottom: space[7], gap: space[1] },
  findRow: { flexDirection: "row", alignItems: "center", gap: space[2], marginBottom: space[2] },
  findInput: { flex: 1, minHeight: 40, borderRadius: radius.md, borderWidth: 1, borderColor: brandGroupChat.hairline, backgroundColor: brandGroupChat.surface, color: brandGroupChat.textPrimary, paddingHorizontal: space[4], fontSize: 14 },
  findGap: { marginTop: space[2], marginBottom: space[2], flex: 0 },
  threadRow: { minHeight: 64, flexDirection: "row", alignItems: "center", gap: space[4], paddingVertical: space[2] },
  threadCopy: { flex: 1, minWidth: 0, gap: 2 },
  threadTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  threadName: { flexShrink: 1, color: brandGroupChat.textPrimary, fontSize: 15, fontWeight: "600" },
  memberCount: { color: brandGroupChat.textMuted, fontSize: 12 },
  threadPreview: { color: brandGroupChat.textSoft, fontSize: 13 },
  threadPreviewUnread: { color: brandGroupChat.textSecondary },
  threadMeta: { alignItems: "flex-end", gap: 4 },
  threadTime: { color: brandGroupChat.textMuted, fontSize: 12 },
  unreadPill: { minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 6, backgroundColor: color.paper, alignItems: "center", justifyContent: "center" },
  unreadPillText: { color: brandGroupChat.mineText, fontSize: 11, fontWeight: "700" },
  avatar: { alignItems: "center", justifyContent: "center" },
  avatarText: { color: color.textStrong, fontSize: 15, fontWeight: "700" },
  avatarTextTeam: { color: brandGroupChat.screenBg, fontWeight: "800" },
  footnote: { color: brandGroupChat.textMuted, fontSize: 12, lineHeight: 17, paddingVertical: space[4] },
  mentionCard: { borderRadius: radius.md, borderWidth: 1, borderColor: brandGroupChat.hairline, backgroundColor: brandGroupChat.surface, padding: space[4], gap: space[2], marginBottom: space[2] },
  mentionCardHighlighted: { borderColor: color.paper },
  // #4398: Work updates
  mentionCardNeeds: { borderColor: brandGroupChat.accentSoft, backgroundColor: brandGroupChat.surfaceRaised },
  duePill: { alignSelf: "flex-start", borderRadius: radius.full, paddingHorizontal: 8, paddingVertical: 4 },
  duePillText: { fontSize: 12, fontWeight: "700" },
  filterRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[1], marginBottom: space[2] },
  filterChip: { minHeight: 36, paddingHorizontal: space[4], borderRadius: radius.full, borderWidth: 1, borderColor: brandGroupChat.hairline, alignItems: "center", justifyContent: "center" },
  filterChipOn: { backgroundColor: brandGroupChat.textPrimary, borderColor: brandGroupChat.textPrimary },
  filterChipText: { color: brandGroupChat.textSecondary, fontSize: 13, fontWeight: "600" },
  filterChipTextOn: { color: brandGroupChat.mineText },
  markAll: { marginLeft: "auto", minHeight: 36, paddingHorizontal: space[2], alignItems: "center", justifyContent: "center" },
  markAllText: { color: color.text1, fontSize: 13, fontWeight: "700" },
  sheetBody: { padding: space[4], gap: space[4] },
  // #4764: air between "What changed" and the foot's hairline.
  sheetBodyAboveFoot: { paddingBottom: space[3] },
  sheetFoot: { paddingTop: space[1], paddingHorizontal: space[4], paddingBottom: space[4], gap: space[4] },
  // #4764: the number and Close stay put while a long update scrolls.
  sheetHead: { paddingTop: space[4], paddingHorizontal: space[4] },
  sheetTop: { flexDirection: "row", alignItems: "center", gap: space[2] },
  sheetCrumb: { flex: 1, color: brandGroupChat.textSoft, fontSize: 12 },
  sheetTitle: { color: brandGroupChat.textPrimary, fontSize: 18, fontWeight: "700", lineHeight: 24 },
  sheetMeta: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[2] },
  sheetPeople: { color: brandGroupChat.textSecondary, fontSize: 13 },
  sheetChanged: { borderRadius: radius.md, backgroundColor: brandGroupChat.strip, padding: space[4], gap: 4 },
  sheetChangedLabel: { color: brandGroupChat.textPrimary, fontSize: 12, fontWeight: "700" },
  mentionTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: "transparent" },
  dotUnread: { backgroundColor: color.paper },
  kindLabel: { color: brandGroupChat.mentionText, backgroundColor: brandGroupChat.mentionBg, fontSize: 11, fontWeight: "700", paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, overflow: "hidden" },
  mentionWho: { flex: 1, color: brandGroupChat.textSoft, fontSize: 12 },
  mentionQuote: { color: brandGroupChat.textSecondary, fontSize: 14, lineHeight: 20 },
  openAdmin: { minHeight: 38, borderRadius: radius.sm, backgroundColor: brandGroupChat.textPrimary, flexDirection: "row", gap: 6, alignItems: "center", justifyContent: "center" },
  openAdminText: { color: brandGroupChat.mineText, fontSize: 14, fontWeight: "700" },
  check: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: brandGroupChat.textMuted, alignItems: "center", justifyContent: "center" },
  checkOn: { backgroundColor: color.paper, borderColor: color.paper },
  footerBar: { padding: space[4], borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: brandGroupChat.hairline },
  primaryButton: { minHeight: 48, borderRadius: radius.full, backgroundColor: color.paper, alignItems: "center", justifyContent: "center" },
  primaryButtonText: { color: brandGroupChat.mineText, fontSize: 15, fontWeight: "700" },
  toastWrap: { position: "absolute", top: 80, left: 0, right: 0, zIndex: 100, elevation: 12 },
  prefsCard: { borderRadius: radius.md, borderWidth: 1, borderColor: brandGroupChat.hairline, backgroundColor: brandGroupChat.surface, padding: space[4], gap: space[1] },
  prefsTitle: { color: brandGroupChat.textPrimary, fontSize: 15, fontWeight: "700" },
  prefsHint: { color: brandGroupChat.textSoft, fontSize: 12, lineHeight: 16, marginBottom: space[1] },
  prefsHead: { flexDirection: "row", alignItems: "center", paddingTop: space[1] },
  prefsHeadLabel: { flex: 1 },
  prefsCol: { width: 64, textAlign: "center", color: brandGroupChat.textMuted, fontSize: 11, fontWeight: "700", letterSpacing: 0.6 },
  prefsRow: { flexDirection: "row", alignItems: "center", paddingVertical: space[2], borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: brandGroupChat.hairline },
  prefsLabel: { color: brandGroupChat.textPrimary, fontSize: 14, fontWeight: "600" },
  prefsRowHint: { color: brandGroupChat.textSoft, fontSize: 12, lineHeight: 16 },
  prefsSwitch: { width: 64, alignItems: "center" },
  prefsError: { color: color.errorText, fontSize: 13, paddingTop: space[1] },
});
