/**
 * #4255 W5 — one Mingla team chat (the Mingla team group, a group or a DM):
 * messages, replies, reactions, edit and delete your own, @mentions
 * (@everyone in groups, owner and admins only: the database refuses anyone
 * else), photos, documents and links (rev 4), marked read as you read it,
 * live through realtime.
 *
 * Files follow rev 4: refused over 25 MB before upload, uploaded to the path
 * the database issued in team-files, posted only once every upload is done;
 * a failed upload keeps the words and shows Retry on its chip.
 *
 * #4734: the message list, bubble, composer and keyboard behaviour are the
 * Host chat kit's (hostChat/), loaded on intent by app/team/index.tsx. The list
 * is an inverted FlatList: the newest message stays above the composer and the
 * keyboard cannot hide it.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { showAlert } from "../ui/showAlert";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useFocusMessage } from "../../hooks/useFocusMessage";
import { useReadingChat } from "../../utils/activeChat";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { brandGroupChat } from "../../constants/brandGroupChatTokens";
import { color, radius, size, space } from "../../constants/designSystem";
import { teamChatKey } from "../../hooks/useBusinessNotifications";
import type { BrandGroupMediaRow } from "../../services/brandGroupMediaService";
import {
  addTeamFile,
  addTeamLink,
  checkTeamFile,
  deleteTeamMessage,
  editTeamMessage,
  markTeamRead,
  muteTeamThread,
  normalizeTeamLink,
  openOutside,
  postTeamGif,
  postTeamMessage,
  reactTeamMessage,
  removeTeamMember,
  renameTeamGroup,
  signTeamAttachment,
  teamLinkLabel,
  TEAM_MAX_ATTACHMENTS,
  TEAM_MAX_MESSAGE_CHARS,
  TEAM_PICK_OPTIONS,
  uploadTeamFile,
  type TeamAttachment,
  type TeamCheckedFile,
  type TeamMember,
  type TeamMessage,
} from "../../services/teamChatService";
import { useKeyboardHeight } from "../../wrappers/useKeyboardHeight";
import type { HostChatKit } from "../hostChat/hostChatKitType";
import { teamChatKit } from "./teamChatKit";
import type { HostChatMessageFacts, HostChatRow } from "../hostChat/hostChatRows";
import type { HostChatDelivery } from "../hostChat/HostChatBubble";
import type { HostChatOutboxItem } from "../hostChat/hostChatOutbox";
import { BrandGroupFileUploadSheet } from "../messages/BrandGroupFileUploadSheet";
import type { BrandGroupPickedFile } from "../messages/brandGroupFilePickerShared";
import type { ViewerRequest } from "../media/MediaViewer";
import { Icon } from "../ui/Icon";
import { SafeScreen } from "../ui/SafeScreen";
import { Sheet } from "../ui/Sheet";
import { Toast } from "../ui/Toast";
import { PersonAvatar, TeamAccessGate, TeamAvatar } from "./TeamCommon";
import { useTeamText, type TeamT } from "./teamText";
import { useTeamAccess, useTeamMessages, useTeamRealtime } from "./useTeamChat";
import { describeUserFacingError } from "../../utils/paidPublishGuards";
import { publicGiphyKey } from "../../services/giphyEventCoverService";
import { LazyGifMessage as GifMessage } from "@mingla/offering-rendering/gif/lazyChatMedia";
import { readGifRef, type GifRef } from "@mingla/offering-rendering/gif/gifRef";
import { GUEST_CHAT_MEDIA_PALETTE } from "../groupChat/guestChatMediaPalette";

const LazyMediaViewer = React.lazy(async () => {
  const module = await import("../media/MediaViewer");
  return { default: module.MediaViewer };
});

const QUICK_REACTIONS = ["👍", "❤️", "😂", "🎉", "🙏", "👀"];

export interface TeamTrayItem {
  key: string;
  kind: "image" | "document" | "link";
  name: string;
  status: "uploading" | "ready" | "failed";
  progress: number;
  error: string | null;
  attachmentId: string | null;
  path: string | null;
  file: TeamCheckedFile | null;
  url: string | null;
  previewUri: string | null;
}

function newKey(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * #4255 fix-up: @everyone is offered only to an owner or admin (team_badge
 * admin, the rule team_post enforces), and never in a DM.
 */
export function canMentionEveryone(admin: boolean, thread: { kind: string } | null): boolean {
  return admin && thread !== null && thread.kind !== "dm";
}

/** Which mentions the words still carry, and whether they mention everyone. */
export function mentionsInBody(body: string, picked: ReadonlyMap<string, string>, allowEveryone: boolean): { ids: string[]; everyone: boolean } {
  const ids: string[] = [];
  for (const [name, id] of picked) {
    if (body.includes(`@${name}`) && !ids.includes(id)) ids.push(id);
  }
  return { ids, everyone: allowEveryone && /(^|\s)@everyone\b/.test(body) };
}

function formatSize(bytes: number | null): string {
  if (!bytes || bytes < 1) return "";
  return bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`;
}

function docType(name: string): string {
  return (name.split(".").pop() ?? "FILE").toUpperCase().slice(0, 4);
}

export function TeamThreadScreen(): React.ReactElement {
  const params = useLocalSearchParams<{ thread?: string; focusMessageId?: string }>();
  const threadId = typeof params.thread === "string" ? params.thread : null;
  const focusMessageId = typeof params.focusMessageId === "string" ? params.focusMessageId : null;
  return <TeamAccessGate>{(userId) => <TeamThread userId={userId} threadId={threadId} focusMessageId={focusMessageId} />}</TeamAccessGate>;
}

function TeamImage({ userId, attachment, style }: { userId: string; attachment: TeamAttachment; style: StyleProp<ViewStyle> }): React.ReactElement {
  const signed = useQuery({
    queryKey: teamChatKey(userId, "file", attachment.id),
    queryFn: () => signTeamAttachment(attachment.id),
    staleTime: 4 * 60 * 1000,
  });
  return (
    <View style={[styles.imageBox, style]}>
      {signed.data ? <Image source={{ uri: signed.data }} style={styles.imageFill} resizeMode="cover" accessibilityIgnoresInvertColors /> : signed.isError ? <Icon name="flag" size={18} color={brandGroupChat.textMuted} /> : <ActivityIndicator color={color.text2} />}
    </View>
  );
}

/** #4734 gap 4: what a sent-but-not-yet-delivered team message carries. */
interface TeamOutboxPayload {
  body: string;
  mentions: string[];
  everyone: boolean;
  replyTo: TeamMessage | null;
  attachmentIds: string[];
  fileNames: string[];
}

const OUTBOX_PREFIX = "outbox:";

/** The outbox item drawn as your own bubble until the real message arrives. */
function outboxMessage(item: HostChatOutboxItem<TeamOutboxPayload>, threadId: string, userId: string): TeamMessage {
  const { payload } = item;
  return {
    id: `${OUTBOX_PREFIX}${item.key}`,
    thread_id: threadId,
    author_id: userId,
    author_name: "",
    body: payload.body.trim().length > 0 ? payload.body : payload.fileNames.join(", "),
    mentions: [],
    everyone: payload.everyone,
    reply_to: payload.replyTo
      ? { id: payload.replyTo.id, author_name: payload.replyTo.author_name, excerpt: payload.replyTo.body, deleted: payload.replyTo.deleted }
      : null,
    created_at: item.createdAt,
    edited_at: null,
    deleted: false,
    revision: 0,
    mine: true,
    reactions: [],
    attachments: [],
  };
}

function messageFacts(message: TeamMessage): HostChatMessageFacts {
  return { id: message.id, senderKey: message.author_id ?? message.id, createdAt: message.created_at, mine: message.mine, kind: "message" };
}

function TeamThread({ userId, threadId, focusMessageId }: { userId: string; threadId: string | null; focusMessageId: string | null }): React.ReactElement {
  const kit = teamChatKit();
  const { HostChatThread, HostChatComposer, HostChatKeyboardFrame } = kit;
  const { t, language } = useTeamText();
  const router = useRouter();
  const queryClient = useQueryClient();
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardHeight();
  const { query, messages, thread, members } = useTeamMessages(userId, threadId, threadId !== null);
  useTeamRealtime(userId, threadId, threadId !== null);
  useReadingChat(threadId); // #4931 — no banner for the chat on screen
  const messageIds = useMemo(() => messages.map((message) => message.id), [messages]);
  useFocusMessage({
    messageId: focusMessageId,
    loadedIds: messageIds,
    hasEarlier: Boolean(query.hasNextPage),
    loading: query.isPending || Boolean(query.isFetchingNextPage),
    loadEarlier: () => void query.fetchNextPage(),
  });

  const [body, setBody] = useState("");
  const [replyTo, setReplyTo] = useState<TeamMessage | null>(null);
  const [editing, setEditing] = useState<TeamMessage | null>(null);
  const [tray, setTray] = useState<TeamTrayItem[]>([]);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkText, setLinkText] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [renameText, setRenameText] = useState<string | null>(null);
  const [actionsFor, setActionsFor] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [viewer, setViewer] = useState<{ items: BrandGroupMediaRow[]; index: number } | null>(null);
  const pickedMentions = useRef(new Map<string, string>());
  const requestKey = useRef(newKey());
  const lastRead = useRef<string | null>(null);

  const refresh = useCallback(() => {
    if (!threadId) return;
    void queryClient.invalidateQueries({ queryKey: teamChatKey(userId, "messages", threadId) });
    void queryClient.invalidateQueries({ queryKey: teamChatKey(userId, "threads") });
    void queryClient.invalidateQueries({ queryKey: teamChatKey(userId, "badge") });
  }, [queryClient, threadId, userId]);

  const deliver = useCallback(async (payload: TeamOutboxPayload, key: string): Promise<string | null> => {
    if (!threadId) throw new Error("no_thread");
    const sent = await postTeamMessage({
      threadId,
      body: payload.body,
      mentions: payload.mentions,
      replyToId: payload.replyTo?.id ?? null,
      attachmentIds: payload.attachmentIds,
      everyone: payload.everyone,
      requestKey: key,
    });
    refresh();
    return sent.id;
  }, [refresh, threadId]);
  const arrivedIds = useMemo(() => new Set(messages.map((message) => message.id)), [messages]);
  const outbox = kit.useHostChatOutbox<TeamOutboxPayload>(deliver, arrivedIds);

  const fail = useCallback((error: unknown, fallback?: string) => {
    setToast(describeUserFacingError(error, { screen: "team_chat_thread", fallback: fallback ?? t("team.try_again") }));
  }, [t]);

  // #4969 (SC-1.4): GIFs from the shared picker, posted by GIPHY reference.
  const giphyKey = useMemo(() => publicGiphyKey(), []);
  const sendGif = useCallback(async (gif: GifRef): Promise<void> => {
    if (!threadId) return;
    try {
      await postTeamGif({ threadId, gif, replyToId: replyTo?.id ?? null, requestKey: newKey() });
      setReplyTo(null);
      refresh();
    } catch (error) {
      fail(error, "Couldn't send that GIF. Try again.");
    }
  }, [fail, refresh, replyTo, threadId]);

  // Read as you read it: once per newest message.
  const newestId = messages.length ? messages[messages.length - 1].id : null;
  useEffect(() => {
    if (!threadId || !thread || lastRead.current === (newestId ?? "empty")) return;
    lastRead.current = newestId ?? "empty";
    void markTeamRead(threadId).then(() => {
      void queryClient.invalidateQueries({ queryKey: teamChatKey(userId, "threads") });
      void queryClient.invalidateQueries({ queryKey: teamChatKey(userId, "badge") });
    }).catch(() => { lastRead.current = null; });
  }, [newestId, queryClient, thread, threadId, userId]);

  const memberNames = useMemo(() => members.map((m) => m.name), [members]);
  const { admin: isTeamAdmin } = useTeamAccess();
  const canEveryone = canMentionEveryone(isTeamAdmin, thread);

  // @mention suggestions for the word being typed at the end of the box.
  const mentionQuery = /(^|\s)@([^\s@]{0,40})$/.exec(body)?.[2] ?? null;
  const suggestions = useMemo(() => {
    if (mentionQuery === null) return [] as { id: string; name: string }[];
    const q = mentionQuery.toLowerCase();
    const people = members.filter((m: TeamMember) => m.user_id !== userId && m.name.toLowerCase().includes(q)).slice(0, 6).map((m) => ({ id: m.user_id, name: m.name }));
    return canEveryone && "everyone".startsWith(q) ? [{ id: "everyone", name: "everyone" }, ...people] : people;
  }, [canEveryone, members, mentionQuery, userId]);

  const chooseMention = (option: { id: string; name: string }): void => {
    setBody((current) => current.replace(/@([^\s@]{0,40})$/, `@${option.name} `));
    if (option.id !== "everyone") pickedMentions.current.set(option.name, option.id);
  };

  // ── Attachments ───────────────────────────────────────────────────────
  const patch = (key: string, next: Partial<TeamTrayItem>): void => {
    setTray((items) => items.map((item) => (item.key === key ? { ...item, ...next } : item)));
  };

  const upload = useCallback(async (item: TeamTrayItem): Promise<void> => {
    if (!threadId || !item.file) return;
    patch(item.key, { status: "uploading", progress: 0, error: null });
    try {
      let attachmentId = item.attachmentId;
      let path = item.path;
      if (!attachmentId || !path) {
        const added = await addTeamFile(threadId, item.file);
        attachmentId = added.attachment.id;
        path = added.path;
        patch(item.key, { attachmentId, path });
      }
      await uploadTeamFile(threadId, attachmentId, path, item.file, (fraction) => patch(item.key, { progress: fraction }));
      patch(item.key, { status: "ready", progress: 1 });
    } catch (error) {
      patch(item.key, { status: "failed", error: describeUserFacingError(error, { screen: "team_chat_thread", fallback: t("team.try_again") }) });
    }
  }, [t, threadId]);

  const onPicked = useCallback((files: BrandGroupPickedFile[]) => {
    const room = TEAM_MAX_ATTACHMENTS - tray.length;
    if (room <= 0) { setToast(t("team.too_many_files")); return; }
    const added: TeamTrayItem[] = [];
    for (const file of files.slice(0, room)) {
      try {
        const checked = checkTeamFile(file);
        added.push({ key: newKey(), kind: checked.kind, name: checked.name, status: "uploading", progress: 0, error: null, attachmentId: null, path: null, file: checked, url: null, previewUri: checked.kind === "image" ? file.uri : null });
      } catch (error) {
        fail(error);
      }
    }
    if (files.length > room) setToast(t("team.too_many_files"));
    setTray((items) => [...items, ...added]);
    for (const item of added) void upload(item);
  }, [fail, t, tray.length, upload]);

  const addLink = async (): Promise<void> => {
    if (!threadId) return;
    const url = normalizeTeamLink(linkText);
    if (!url) { setToast(t("team.link_invalid")); return; }
    if (tray.length >= TEAM_MAX_ATTACHMENTS) { setToast(t("team.too_many_files")); return; }
    const label = teamLinkLabel(url);
    const key = newKey();
    setTray((items) => [...items, { key, kind: "link", name: label.name, status: "uploading", progress: 0, error: null, attachmentId: null, path: null, file: null, url, previewUri: null }]);
    setLinkText("");
    setLinkOpen(false);
    try {
      const attachment = await addTeamLink(threadId, url, label.name);
      patch(key, { status: "ready", attachmentId: attachment.id, progress: 1 });
    } catch (error) {
      setTray((items) => items.filter((item) => item.key !== key));
      fail(error);
    }
  };

  // ── Send, edit, delete, react ─────────────────────────────────────────
  const uploading = tray.some((item) => item.status === "uploading");
  const failedUpload = tray.some((item) => item.status === "failed");
  const trimmed = body.trim();
  const canSend = !sending && !uploading && (editing ? trimmed.length > 0 : trimmed.length > 0 || tray.length > 0) && body.length <= TEAM_MAX_MESSAGE_CHARS;

  const send = async (): Promise<void> => {
    if (!threadId || !canSend) return;
    if (failedUpload) { setToast(t("team.retry_first")); return; }
    setSendError(null);
    if (!editing) {
      // #4734 gap 4: a new message shows in the thread at once ("Sending"); a
      // failed one stays there with "Not sent." and Retry (same request key).
      const found = mentionsInBody(body, pickedMentions.current, canEveryone);
      outbox.submit({
        body,
        mentions: found.ids,
        everyone: found.everyone,
        replyTo,
        attachmentIds: tray.map((item) => item.attachmentId).filter((id): id is string => typeof id === "string"),
        fileNames: tray.map((item) => item.name),
      }, requestKey.current);
      requestKey.current = newKey();
      setTray([]);
      setReplyTo(null);
      pickedMentions.current.clear();
      setBody("");
      return;
    }
    setSending(true);
    try {
      await editTeamMessage(editing.id, body, editing.revision);
      setEditing(null);
      setBody("");
      refresh();
    } catch (error) {
      // An edit keeps its words; the composer says it was not saved and offers Retry.
      setSendError(describeUserFacingError(error, { screen: "team_chat_thread", fallback: t("team.try_again") }));
      if (error && typeof error === "object" && "stale" in error && (error as { stale: boolean }).stale) refresh();
    } finally {
      setSending(false);
    }
  };

  const remove = (message: TeamMessage): void => {
    const go = (): void => {
      void deleteTeamMessage(message.id, message.revision).then(refresh).catch((error: unknown) => { fail(error); refresh(); });
    };
    if (Platform.OS === "web") {
      if (typeof window !== "undefined" && window.confirm(t("team.delete_confirm"))) go();
      return;
    }
    showAlert(t("team.delete"), t("team.delete_confirm"), [
      { text: t("team.cancel"), style: "cancel" },
      { text: t("team.delete"), style: "destructive", onPress: go },
    ]);
  };

  const react = (message: TeamMessage, emoji: string): void => {
    setActionsFor(null);
    const on = !message.reactions.some((r) => r.emoji === emoji && r.mine);
    void reactTeamMessage(message.id, emoji, on).then(refresh).catch(fail);
  };

  const openAttachment = (message: TeamMessage, attachment: TeamAttachment): void => {
    if (attachment.kind === "link" && attachment.url) { void openOutside(attachment.url).catch(fail); return; }
    if (attachment.kind === "image") {
      const images = messages.flatMap((m) => m.attachments.filter((a) => a.kind === "image").map((a) => ({ a, m })));
      const items: BrandGroupMediaRow[] = images.map(({ a, m }) => ({
        fileId: a.id, messageId: m.id, name: a.name, mime: a.mime ?? "image/jpeg", sizeBytes: a.size_bytes ?? 0, createdAt: a.created_at,
        senderDisplayName: m.author_name, senderRole: "", kind: "image", durationMs: null, width: a.width, height: a.height, thumbState: "none",
      }));
      setViewer({ items, index: Math.max(0, items.findIndex((item) => item.fileId === attachment.id)) });
      return;
    }
    void signTeamAttachment(attachment.id).then(openOutside).catch(fail);
  };

  // #4734 SC-5..7: a link in a message opens in the app, the store or a browser;
  // a failed open says so and the screen stays.
  const openLink = useCallback((url: string): void => {
    void kit.openHostChatLink(url, { push: (path) => router.push(path as never) }).catch(() => setToast(t("chat.link_failed")));
  }, [kit, router, t]);

  // #4734 gap 3 (D3): Copy in the bubble menu; a failed copy says so.
  const copy = (message: TeamMessage): void => {
    setActionsFor(null);
    void kit.copyHostChatText(message.body ?? "").then(
      () => setToast(t("chat.copied")),
      () => setToast(t("chat.copy_failed")),
    );
  };

  const shown = useMemo(
    () => (threadId ? [...messages, ...outbox.items.map((item) => outboxMessage(item, threadId, userId))] : messages),
    [messages, outbox.items, threadId, userId],
  );
  const deliveryOf = (message: TeamMessage): HostChatDelivery | null => {
    if (!message.id.startsWith(OUTBOX_PREFIX)) return null;
    const item = outbox.items.find((candidate) => `${OUTBOX_PREFIX}${candidate.key}` === message.id);
    if (!item || item.status === "delivered") return null;
    return item.status === "failed"
      ? { state: "failed", label: t("chat.not_sent"), retryLabel: t("media.retry"), onRetry: () => outbox.retry(item.key) }
      : { state: "sending", label: t("chat.sending") };
  };

  const rows = useMemo(() => kit.buildHostChatRows(shown, messageFacts, new Date(), language), [kit, language, shown]);
  const newestMessage = shown.length ? shown[shown.length - 1] : null;

  const renderRow = (row: HostChatRow<TeamMessage>): React.ReactElement | null => {
    if (row.type === "day") return <kit.HostChatDayLabel label={row.label} />;
    if (row.type !== "message") return null;
    const message = row.message;
    return (
      <TeamBubble
        kit={kit}
        userId={userId}
        message={message}
        row={row}
        names={memberNames}
        language={language}
        t={t}
        actionsOpen={actionsFor === message.id}
        onToggleActions={() => setActionsFor((current) => (current === message.id ? null : message.id))}
        onReact={(emoji) => react(message, emoji)}
        onReply={() => { setActionsFor(null); setEditing(null); setReplyTo(message); }}
        onEdit={() => { setActionsFor(null); setReplyTo(null); setEditing(message); setBody(message.body ?? ""); }}
        onDelete={() => { setActionsFor(null); remove(message); }}
        onCopy={() => copy(message)}
        delivery={deliveryOf(message)}
        onOpenAttachment={(attachment) => openAttachment(message, attachment)}
        onOpenLink={openLink}
      />
    );
  };

  const requestFor = useCallback(async (fileId: string): Promise<ViewerRequest> => ({ uri: await signTeamAttachment(fileId), headers: {} }), []);

  // ── Options: mute, rename, add people, leave ──────────────────────────
  const toggleMute = (): void => {
    if (!threadId || !thread) return;
    setOptionsOpen(false);
    void muteTeamThread(threadId, !thread.muted).then(refresh).catch(fail);
  };
  const saveRename = (): void => {
    if (!threadId || !thread || renameText === null) return;
    const next = renameText.trim();
    setRenameText(null);
    setOptionsOpen(false);
    if (!next || next === thread.title) return;
    void renameTeamGroup(threadId, next, thread.revision).then(refresh).catch((error: unknown) => { fail(error); refresh(); });
  };
  const leave = (): void => {
    if (!threadId) return;
    setOptionsOpen(false);
    void removeTeamMember(threadId, userId).then(() => {
      void queryClient.invalidateQueries({ queryKey: teamChatKey(userId, "threads") });
      router.replace("/team" as never);
    }).catch(fail);
  };

  const back = (): void => {
    if (router.canGoBack()) router.back();
    else router.replace("/team" as never);
  };

  const subtitle = !thread ? "" : thread.kind === "dm" ? t("team.direct_message") : t("team.people_count", { n: thread.member_count });

  if (!threadId || (query.isError && !thread)) {
    return (
      <SafeScreen edges={["top", "bottom"]} style={styles.screen} testID="team-thread-missing">
        <View style={styles.header}>
          <Pressable accessibilityRole="button" accessibilityLabel={t("team.back")} onPress={back} style={styles.iconButton}><Icon name="arrowL" size={20} color={brandGroupChat.textPrimary} /></Pressable>
          <Text style={styles.title}>{t("team.title")}</Text>
        </View>
        <View style={styles.state}>
          <Text style={styles.stateText}>{describeUserFacingError(query.error, { screen: "team_chat_thread", fallback: t("team.chat_missing") })}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={t("team.retry")} onPress={() => void query.refetch()} style={styles.chip}><Text style={styles.chipText}>{t("team.retry")}</Text></Pressable>
        </View>
      </SafeScreen>
    );
  }

  return (
    <SafeScreen
      edges={["top"]}
      // On web the app root already leaves room for the privacy strip; a
      // window-height screen would push the composer under it.
      style={styles.screen}
      testID="team-thread"
    >
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={t("team.back")} onPress={back} hitSlop={6} style={styles.iconButton}>
          <Icon name="arrowL" size={20} color={brandGroupChat.textPrimary} />
        </Pressable>
        {thread ? <TeamAvatar thread={thread} size={34} /> : null}
        <View style={styles.headerCopy}>
          <Text style={styles.title} numberOfLines={1}>{thread?.title ?? t("team.title")}</Text>
          <Text style={styles.subtitle} numberOfLines={1}>{thread?.muted ? `${subtitle} · ${t("team.muted")}` : subtitle}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={t("team.chat_options")} onPress={() => setOptionsOpen(true)} hitSlop={6} style={styles.iconButton} testID="team-thread-options">
          <Icon name="moreH" size={20} color={brandGroupChat.textPrimary} />
        </Pressable>
      </View>

      <HostChatKeyboardFrame>
        <HostChatThread
          rows={rows}
          renderRow={renderRow}
          status={query.isPending ? "loading" : "ready"}
          loadingLabel={t("team.loading")}
          retryLabel={t("team.retry")}
          onRetry={() => void query.refetch()}
          empty={<Text style={styles.stateText}>{t("team.empty_thread")}</Text>}
          hasMore={Boolean(query.hasNextPage)}
          loadingMore={query.isFetchingNextPage}
          onLoadEarlier={() => void query.fetchNextPage()}
          loadEarlierLabel={t("team.load_earlier")}
          newMessageLabel={t("chat.new_message")}
          newestMessageId={newestMessage?.id ?? null}
          newestIsMine={newestMessage?.mine ?? false}
          testID="team-message-scroll"
          focusMessageId={focusMessageId}
        />

        <HostChatComposer
          value={body}
          onChangeText={(next) => { setBody(next); if (sendError) setSendError(null); }}
          placeholder={thread ? t("team.message_placeholder", { name: thread.title }) : ""}
          accessibilityLabel={t("team.message")}
          sendLabel={editing ? t("team.save") : t("team.send")}
          canSend={canSend}
          sending={sending}
          onSend={() => void send()}
          sendIcon={editing ? "check" : "send"}
          maxLength={TEAM_MAX_MESSAGE_CHARS}
          keyboardHeight={keyboardHeight}
          bottomInset={insets.bottom}
          sendError={sendError ? { text: sendError, retryLabel: t("team.retry"), onRetry: () => void send() } : null}
          testID="team-composer"
          sendTestID="team-send"
          above={(
            <>
          {replyTo || editing ? (
                <View style={styles.contextBar}>
                  <View style={styles.contextAccent} />
                  <View style={styles.headerCopy}>
                    <Text style={styles.contextTitle} numberOfLines={1}>{editing ? t("team.editing") : t("team.replying_to", { name: replyTo?.author_name ?? "" })}</Text>
                    <Text style={styles.contextText} numberOfLines={1}>{(editing ?? replyTo)?.body ?? ""}</Text>
                  </View>
                  <Pressable accessibilityRole="button" accessibilityLabel={t("team.cancel")} onPress={() => { if (editing) setBody(""); setEditing(null); setReplyTo(null); }} hitSlop={8} style={styles.iconButton}>
                    <Icon name="close" size={16} color={brandGroupChat.textSoft} />
                  </Pressable>
                </View>
              ) : null}
              {tray.length ? (
                <View style={styles.tray} testID="team-tray">
                  {tray.map((item) => (
                    <View key={item.key} style={[styles.trayChip, item.status === "failed" && styles.trayChipFailed]}>
                      {item.previewUri ? <Image source={{ uri: item.previewUri }} style={styles.trayThumb} /> : <Text style={styles.trayType}>{item.kind === "link" ? "LINK" : docType(item.name)}</Text>}
                      <Text style={styles.trayName} numberOfLines={1}>{item.name}</Text>
                      {item.status === "uploading" ? <Text style={styles.trayMeta}>{`${Math.round(item.progress * 100)}%`}</Text> : null}
                      {item.status === "failed" ? (
                        <Pressable accessibilityRole="button" accessibilityLabel={`${t("team.retry")} ${item.name}`} onPress={() => void upload(item)} hitSlop={6}>
                          <Text style={styles.trayRetry}>{t("team.retry")}</Text>
                        </Pressable>
                      ) : null}
                      <Pressable accessibilityRole="button" accessibilityLabel={t("team.remove_file", { name: item.name })} onPress={() => setTray((items) => items.filter((x) => x.key !== item.key))} hitSlop={6}>
                        <Icon name="close" size={14} color={brandGroupChat.textSoft} />
                      </Pressable>
                    </View>
                  ))}
                </View>
              ) : null}
              {tray.some((item) => item.error) ? <Text style={styles.trayError}>{tray.find((item) => item.error)?.error}</Text> : null}
              {linkOpen ? (
                <View style={styles.linkRow}>
                  <TextInput
                    value={linkText}
                    onChangeText={setLinkText}
                    placeholder={t("team.link_placeholder")}
                    placeholderTextColor={brandGroupChat.textMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                    onSubmitEditing={() => void addLink()}
                    style={styles.linkInput}
                    accessibilityLabel={t("team.add_link")}
                    testID="team-link-input"
                  />
                  <Pressable accessibilityRole="button" accessibilityLabel={t("team.add")} onPress={() => void addLink()} style={styles.chip}><Text style={styles.chipText}>{t("team.add")}</Text></Pressable>
                </View>
              ) : null}
              {suggestions.length ? (
                <View style={styles.suggestions} accessibilityLabel={t("team.everyone")}>
                  {suggestions.map((option) => (
                    <Pressable key={option.id} accessibilityRole="button" accessibilityLabel={`@${option.name}`} onPress={() => chooseMention(option)} style={({ pressed }) => [styles.suggestion, pressed && styles.pressed]}>
                      {option.id === "everyone" ? <View style={styles.everyoneMark}><Icon name="users" size={14} color={brandGroupChat.textPrimary} /></View> : <PersonAvatar name={option.name} id={option.id} size={26} />}
                      <Text style={styles.suggestionText}>{option.id === "everyone" ? t("team.everyone") : option.name}</Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}
            </>
          )}
          leading={(
            <>
              <Pressable accessibilityRole="button" accessibilityLabel={t("team.attach_title")} disabled={Boolean(editing)} onPress={() => setPickerOpen(true)} hitSlop={4} style={[styles.attach, editing && styles.disabled]} testID="team-attach">
                <Icon name="plus" size={20} color={brandGroupChat.textSecondary} />
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={t("team.add_link")} disabled={Boolean(editing)} onPress={() => setLinkOpen((open) => !open)} hitSlop={4} style={[styles.attach, editing && styles.disabled]} testID="team-add-link">
                <Icon name="link" size={18} color={brandGroupChat.textSecondary} />
              </Pressable>
            </>
          )}
        />
      </HostChatKeyboardFrame>

      <BrandGroupFileUploadSheet
        visible={pickerOpen}
        conversationId={threadId}
        actorMode="brand"
        onClose={() => setPickerOpen(false)}
        onQueued={() => undefined}
        onPicked={onPicked}
        pickOptions={TEAM_PICK_OPTIONS}
        remaining={Math.max(1, TEAM_MAX_ATTACHMENTS - tray.length)}
        copy={{ title: t("team.attach_title"), subtitle: t("team.attach_hint"), camera: t("team.camera"), photos: t("team.photos"), files: t("team.documents"), close: t("team.close") }}
        gifApiKey={giphyKey}
        onPickGif={(gif) => void sendGif(gif)}
      />

      <Sheet
        visible={optionsOpen}
        onClose={() => {
          setOptionsOpen(false);
          setRenameText(null);
        }}
        // #4764: sized to its rows (title + Mute, plus Rename / Add people / Leave in a group).
        snapPoint={TEAM_OPTIONS_BASE + (thread?.kind === "group" ? 4 : 1) * TEAM_OPTIONS_ROW}
        testID="team-options-sheet"
      >
        <View style={styles.sheet}>
          <Text style={styles.sheetTitle}>{thread?.title ?? ""}</Text>
          <SheetButton
            label={thread?.muted ? t("team.unmute") : t("team.mute")}
            hint={t("team.mute_hint")}
            onPress={toggleMute}
          />
          {thread?.kind === "group" ? (
            <>
              {renameText === null ? (
                <SheetButton
                  label={t("team.rename")}
                  onPress={() => setRenameText(thread.title)}
                />
              ) : (
                <View style={styles.linkRow}>
                  <TextInput
                    value={renameText}
                    onChangeText={setRenameText}
                    maxLength={80}
                    style={styles.linkInput}
                    accessibilityLabel={t("team.group_name")}
                    autoFocus
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("team.save")}
                    onPress={saveRename}
                    style={styles.chip}
                  >
                    <Text style={styles.chipText}>{t("team.save")}</Text>
                  </Pressable>
                </View>
              )}
              <SheetButton
                label={t("team.add_people")}
                onPress={() => {
                  setOptionsOpen(false);
                  router.push(`/team?compose=add&thread=${threadId}` as never);
                }}
              />
              <SheetButton label={t("team.leave")} danger onPress={leave} />
            </>
          ) : null}
        </View>
      </Sheet>

      {viewer ? (
        <React.Suspense fallback={null}>
          <LazyMediaViewer
            visible
            items={viewer.items}
            initialIndex={viewer.index}
            requestFor={requestFor}
            onShowInChat={() => setViewer(null)}
            renderThumbnail={(item, style) => {
              const attachment = messages.flatMap((m) => m.attachments).find((a) => a.id === item.fileId);
              return attachment ? <TeamImage userId={userId} attachment={attachment} style={style} /> : null;
            }}
            onClose={() => setViewer(null)}
          />
        </React.Suspense>
      ) : null}

      <View style={styles.toastWrap} pointerEvents="box-none">
        <Toast visible={toast !== null} kind="error" message={toast ?? ""} onDismiss={() => setToast(null)} />
      </View>
    </SafeScreen>
  );
}

const TEAM_OPTIONS_ROW = 68;
const TEAM_OPTIONS_BASE = 140;

function SheetButton({ label, hint, danger, onPress }: { label: string; hint?: string; danger?: boolean; onPress: () => void }): React.ReactElement {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [styles.sheetButton, pressed && styles.pressed]}>
      <Text style={[styles.sheetButtonText, danger && styles.danger]}>{label}</Text>
      {hint ? <Text style={styles.sheetHint}>{hint}</Text> : null}
    </Pressable>
  );
}

function TeamBubble({
  kit, userId, message, row, names, language, t, actionsOpen, onToggleActions, onReact, onReply, onEdit, onDelete, onCopy, onOpenAttachment, onOpenLink, delivery,
}: {
  kit: HostChatKit;
  userId: string;
  message: TeamMessage;
  row: Extract<HostChatRow<TeamMessage>, { type: "message" }>;
  names: string[];
  language: string;
  t: TeamT;
  actionsOpen: boolean;
  onToggleActions: () => void;
  onReact: (emoji: string) => void;
  onReply: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onCopy: () => void;
  onOpenAttachment: (attachment: TeamAttachment) => void;
  onOpenLink: (url: string) => void;
  /** #4734 gap 4: an outbox bubble's "Sending" / "Not sent. Retry". */
  delivery: HostChatDelivery | null;
}): React.ReactElement {
  const { HostChatBubble, HostChatText } = kit;
  const id = message.author_id ?? message.id;
  const images = message.attachments.filter((a) => a.kind === "image");
  const others = message.attachments.filter((a) => a.kind !== "image");
  const mine = message.mine;
  const quote = message.reply_to ? (
    <View style={styles.quote}>
      <Text style={styles.quoteText} numberOfLines={2}>{message.reply_to.deleted ? t("team.reply_deleted", { name: message.reply_to.author_name }) : `${message.reply_to.author_name}: ${message.reply_to.excerpt ?? ""}`}</Text>
    </View>
  ) : null;
  // #4969: a GIF draws itself (its body is the "GIF" fallback).
  const gif = message.deleted ? null : readGifRef(message.gif);
  const text = message.deleted ? (
    <Text style={styles.deleted}>{t("team.deleted")}</Text>
  ) : gif ? (
    <GifMessage gif={gif} palette={GUEST_CHAT_MEDIA_PALETTE} maxWidth={260} testID={`team-gif-${message.id}`} />
  ) : message.body ? (
    <HostChatText
      text={message.body}
      mentionNames={[...names, ...message.mentions.map((m) => m.name)]}
      onOpenLink={onOpenLink}
      linkLabel={(url) => t("chat.open_link", { url })}
      style={mine ? styles.textMine : undefined}
      selectable
    />
  ) : null;
  const attachments = message.deleted ? null : (
    <>
      {images.length ? (
        <View style={styles.imageGrid}>
          {images.map((attachment) => (
            <Pressable key={attachment.id} accessibilityRole="imagebutton" accessibilityLabel={attachment.name} onPress={() => onOpenAttachment(attachment)} testID={`team-attachment-${attachment.id}`}>
              <TeamImage userId={userId} attachment={attachment} style={images.length === 1 ? styles.imageOne : styles.imageMany} />
              <Text style={styles.attMeta} numberOfLines={1}>{`${attachment.name} · ${formatSize(attachment.size_bytes)}`}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {others.map((attachment) => {
        const link = attachment.kind === "link" ? teamLinkLabel(attachment.url ?? "") : null;
        return (
          <Pressable
            key={attachment.id}
            accessibilityRole={link ? "link" : "button"}
            accessibilityLabel={link ? `${attachment.name}, ${link.host}` : attachment.name}
            onPress={() => onOpenAttachment(attachment)}
            style={({ pressed }) => [styles.attTile, pressed && styles.pressed]}
            testID={`team-attachment-${attachment.id}`}
          >
            <View style={[styles.attIcon, link && styles.attIconLink]}>
              <Text style={styles.attIconText}>{link ? (link.host.charAt(0) || "?").toUpperCase() : docType(attachment.name)}</Text>
            </View>
            <View style={styles.headerCopy}>
              <Text style={styles.attName} numberOfLines={1}>{attachment.name}</Text>
              <Text style={styles.attMeta} numberOfLines={1}>{link ? link.host : `${t("team.preview_document")} · ${formatSize(attachment.size_bytes)}`}</Text>
            </View>
          </Pressable>
        );
      })}
    </>
  );
  // An outbox bubble is not a message yet: no reactions or menu until it lands.
  const pending = message.id.startsWith(OUTBOX_PREFIX);
  const reactions = message.deleted || pending ? null : (
    <View style={styles.acts}>
      {message.reactions.map((reaction) => (
        <Pressable key={reaction.emoji} accessibilityRole="button" accessibilityLabel={`${reaction.emoji} ${reaction.count}`} accessibilityState={{ selected: reaction.mine }} onPress={() => onReact(reaction.emoji)} style={[styles.reaction, reaction.mine && styles.reactionMine]}>
          <Text style={styles.reactionText}>{`${reaction.emoji} ${reaction.count}`}</Text>
        </Pressable>
      ))}
      <Pressable accessibilityRole="button" accessibilityLabel={t("team.react")} accessibilityState={{ expanded: actionsOpen }} onPress={onToggleActions} hitSlop={4} style={styles.act}><Text style={styles.actText}>☺+</Text></Pressable>
    </View>
  );
  const actions = actionsOpen && !message.deleted ? (
    <View style={styles.actionsPanel}>
      <View style={styles.quickReactions}>
        {QUICK_REACTIONS.map((emoji) => (
          <Pressable key={emoji} accessibilityRole="button" accessibilityLabel={emoji} onPress={() => onReact(emoji)} style={styles.quickReaction}>
            <Text style={styles.quickReactionText}>{emoji}</Text>
          </Pressable>
        ))}
      </View>
      <View style={styles.acts}>
        <Pressable accessibilityRole="button" accessibilityLabel={t("team.reply")} onPress={onReply} hitSlop={4} style={styles.act}><Text style={styles.actText}>{t("team.reply")}</Text></Pressable>
        {message.body && !gif ? <Pressable accessibilityRole="button" accessibilityLabel={t("chat.copy")} onPress={onCopy} hitSlop={4} style={styles.act} testID={`team-copy-${message.id}`}><Text style={styles.actText}>{t("chat.copy")}</Text></Pressable> : null}
        {mine ? (
          <>
            {message.body && !gif ? <Pressable accessibilityRole="button" accessibilityLabel={t("team.edit")} onPress={onEdit} hitSlop={4} style={styles.act}><Text style={styles.actText}>{t("team.edit")}</Text></Pressable> : null}
            <Pressable accessibilityRole="button" accessibilityLabel={t("team.delete")} onPress={onDelete} hitSlop={4} style={styles.act}><Text style={styles.actText}>{t("team.delete")}</Text></Pressable>
          </>
        ) : null}
      </View>
    </View>
  ) : null;
  return (
    <HostChatBubble
      mine={mine}
      position={row.position}
      name={row.showName ? message.author_name : null}
      time={row.showTime ? kit.chatTimeLabel(message.created_at, new Date(), language) : null}
      timeSuffix={message.edited_at && !message.deleted ? t("team.edited") : null}
      avatar={row.showAvatar ? <PersonAvatar name={message.author_name} id={id} size={28} /> : undefined}
      reserveAvatar
      quote={quote}
      attachments={attachments}
      reactions={reactions}
      actions={pending ? null : actions}
      delivery={delivery}
      onPress={message.deleted || pending ? undefined : onToggleActions}
      testID={`team-message-${message.id}`}
    >
      {text}
    </HostChatBubble>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: brandGroupChat.screenBg },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.4 },
  danger: { color: color.errorText },
  header: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: space[2], paddingHorizontal: space[4], borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: brandGroupChat.hairline },
  headerCopy: { flex: 1, minWidth: 0 },
  title: { color: brandGroupChat.textPrimary, fontSize: 16, fontWeight: "700" },
  subtitle: { color: brandGroupChat.textSoft, fontSize: 12 },
  iconButton: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  state: { padding: space[6], alignItems: "center", gap: space[4] },
  stateText: { color: brandGroupChat.textSecondary, fontSize: 14, lineHeight: 20, textAlign: "center" },
  chip: { minHeight: 34, paddingHorizontal: space[4], borderRadius: radius.full, borderWidth: 1, borderColor: brandGroupChat.hairline, backgroundColor: brandGroupChat.surfaceRaised, alignItems: "center", justifyContent: "center" },
  chipText: { color: brandGroupChat.textPrimary, fontSize: 13, fontWeight: "600" },
  textMine: { color: brandGroupChat.mineBubbleText },
  actionsPanel: { gap: space[1], marginTop: 4, alignSelf: "flex-start" },
  deleted: { color: brandGroupChat.textMuted, fontSize: 14, fontStyle: "italic" },
  quote: { borderLeftWidth: 3, borderLeftColor: brandGroupChat.quoteBar, backgroundColor: brandGroupChat.quoteBg, borderRadius: 6, paddingHorizontal: space[2], paddingVertical: 4 },
  quoteText: { color: brandGroupChat.textSoft, fontSize: 12 },
  imageGrid: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  imageBox: { borderRadius: radius.md, overflow: "hidden", backgroundColor: brandGroupChat.surfaceRaised, alignItems: "center", justifyContent: "center" },
  imageFill: { width: "100%", height: "100%" },
  imageOne: { width: 220, height: 160 },
  imageMany: { width: 120, height: 96 },
  attTile: { flexDirection: "row", alignItems: "center", gap: space[2], padding: space[2], borderRadius: radius.md, borderWidth: 1, borderColor: brandGroupChat.hairline, backgroundColor: brandGroupChat.surface, maxWidth: 320 },
  attIcon: { width: 38, height: 38, borderRadius: radius.sm, backgroundColor: color.errorTint, alignItems: "center", justifyContent: "center" },
  attIconLink: { backgroundColor: color.infoTint },
  attIconText: { color: brandGroupChat.textPrimary, fontSize: 11, fontWeight: "800" },
  attName: { color: brandGroupChat.textPrimary, fontSize: 13, fontWeight: "600" },
  attMeta: { color: brandGroupChat.textSoft, fontSize: 11, maxWidth: 220 },
  acts: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[2] },
  act: { minHeight: 24, justifyContent: "center" },
  actText: { color: brandGroupChat.textMuted, fontSize: 12, fontWeight: "600" },
  reaction: { minHeight: 24, paddingHorizontal: 8, borderRadius: radius.full, borderWidth: 1, borderColor: brandGroupChat.hairline, justifyContent: "center" },
  reactionMine: { borderColor: color.lineStrong, backgroundColor: brandGroupChat.accentSoft },
  reactionText: { color: brandGroupChat.textPrimary, fontSize: 12 },
  quickReactions: { flexDirection: "row", gap: space[1], padding: 4, borderRadius: radius.full, backgroundColor: brandGroupChat.surfaceRaised, alignSelf: "flex-start" },
  quickReaction: { width: 34, height: 34, alignItems: "center", justifyContent: "center" },
  quickReactionText: { fontSize: 18 },
  contextBar: { flexDirection: "row", alignItems: "center", gap: space[2], padding: space[2], borderRadius: radius.md, backgroundColor: brandGroupChat.surface },
  contextAccent: { width: 3, alignSelf: "stretch", borderRadius: 2, backgroundColor: color.paper },
  contextTitle: { color: brandGroupChat.textPrimary, fontSize: 12, fontWeight: "700" },
  contextText: { color: brandGroupChat.textSoft, fontSize: 12 },
  tray: { flexDirection: "row", flexWrap: "wrap", gap: space[1] },
  trayChip: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: 220, paddingHorizontal: 8, paddingVertical: 4, borderRadius: radius.sm, borderWidth: 1, borderColor: brandGroupChat.hairline, backgroundColor: brandGroupChat.surface },
  trayChipFailed: { borderColor: color.errorText },
  trayThumb: { width: 24, height: 24, borderRadius: 4 },
  trayType: { color: brandGroupChat.textPrimary, fontSize: 10, fontWeight: "800" },
  trayName: { flexShrink: 1, color: brandGroupChat.textSecondary, fontSize: 12 },
  trayMeta: { color: brandGroupChat.textMuted, fontSize: 11 },
  trayRetry: { color: color.text1, fontSize: 12, fontWeight: "700" },
  trayError: { color: color.errorText, fontSize: 12 },
  linkRow: { flexDirection: "row", alignItems: "center", gap: space[2] },
  linkInput: { flex: 1, minHeight: 38, borderRadius: radius.md, borderWidth: 1, borderColor: brandGroupChat.hairline, backgroundColor: brandGroupChat.surface, color: brandGroupChat.textPrimary, paddingHorizontal: space[2], fontSize: 14 },
  suggestions: { borderRadius: radius.md, backgroundColor: brandGroupChat.surfaceRaised, paddingVertical: 4 },
  suggestion: { flexDirection: "row", alignItems: "center", gap: space[2], paddingHorizontal: space[2], minHeight: 40 },
  suggestionText: { color: brandGroupChat.textPrimary, fontSize: 14 },
  everyoneMark: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: brandGroupChat.mentionBg,
    alignItems: "center",
    justifyContent: "center",
  },
  attach: {
    width: 36,
    height: size.btn.phone,
    alignItems: "center",
    justifyContent: "center",
  },
  sheet: { gap: space[1], width: "100%" },
  sheetTitle: {
    color: brandGroupChat.textPrimary,
    fontSize: 16,
    fontWeight: "700",
    paddingBottom: space[1],
  },
  sheetButton: {
    minHeight: 48,
    justifyContent: "center",
    paddingVertical: space[1],
  },
  sheetButtonText: {
    color: brandGroupChat.textPrimary,
    fontSize: 15,
    fontWeight: "600",
  },
  sheetHint: { color: brandGroupChat.textSoft, fontSize: 12 },
  toastWrap: { position: "absolute", top: 80, left: 0, right: 0, zIndex: 100, elevation: 12 },
});
