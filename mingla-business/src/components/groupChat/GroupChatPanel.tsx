import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useReadingChat } from "../../utils/activeChat";
import { showAlert } from "../ui/showAlert";
import { GuestChatTopArea } from "./GuestChatTopArea";
// Library-recommended primitive for sticky-composer-above-keyboard pattern.
// react-native-keyboard-controller is the canonical Mingla keyboard library
// per I-PROPOSED-KEYBOARD-LIBRARY-ONLY (ORCH-0892-C) — already a project dep.
// orch-strict-grep-allow orch-0892 — chat composer needs sticky-above-keyboard lift
import { KeyboardAvoidingView } from "../../wrappers/SmartKeyboardAvoidingView";
import { useSafeAreaInsets } from "react-native-safe-area-context";
// #1850 — the composer's lift is budgeted against the DERIVED Done-bar cost, not
// a hand-typed number. See the comment at the KeyboardAvoidingView below.
//
// #2649 — the `ScrollView` this used to also import is GONE, and its removal is
// the point rather than tidying. That specifier resolves to the wrapper's
// re-export of KeyboardAwareScrollView, which appended a `keyboardHeight + 1`
// spacer to this thread's content whenever the keyboard opened — measured at
// 335pt on iOS and 302.9dp on Android, buying nothing, because this screen's
// composer is a SIBLING of the thread, not a child, so there is no focused
// input inside it for the library to keep clear. Worse, that phantom content
// made `scrollToEnd` land ~351pt past the last message in blank space. The
// thread is now an inverted FlatList and needs neither.
import { DONE_BAR_OCCUPIED } from "../../wrappers/SmartScrollView";
// #1890 C-5 REWORK — the composer's bottom spacer comes from the shared
// occluder budget, which is where the rule "a lifted surface does not also
// budget for the screen edge it is no longer touching" is written down. Both
// platform variants export it, so this never reads `undefined`.
import { liftedBottomSpacer } from "../../wrappers/keyboardClearance";
// #1890 C-5 REWORK — the composer needs to know whether it is LIFTED, and the
// library-backed wrapper is the sanctioned source (orch-0892 forbids a bespoke
// Keyboard.addListener pair). Same hook AriChatScreen uses, and for the same
// reason: `onStart` carries the target height as the keyboard BEGINS moving, so
// the spacer swaps in the same frame the KeyboardAvoidingView starts lifting
// rather than an animation late.
import { useKeyboardHeight } from "../../wrappers/useKeyboardHeight";
import { useRouter } from "expo-router";
import { copyAddressText as copyTextToClipboard } from "../../utils/copyAddressText";

import { color, materials, radius, size, space } from "../../constants/designSystem";
import { useTouchFloor } from "../../hooks/useTouchFloor";
import { supabase } from "../../services/supabase";
import { getSessionUser } from "../../services/sessionUser";
import {
  countGuestReaders,
  listGuestChatReactions,
  markBrandGuestChatRead,
  postPlannerMessage,
  toggleBrandGuestReaction,
  type GuestChatReaction,
} from "../../services/groupChatService";
import {
  GuestChatMediaError,
  guestChatMediaErrorCopy,
  guestChatMediaKind,
  sendGuestChatGif,
  sendGuestChatMedia,
} from "../../services/groupChatMediaService";
import { publicGiphyKey } from "../../services/giphyEventCoverService";
import { CHAT_DOCUMENT_MIME_TYPES } from "@mingla/offering-rendering/chatFiles";
import { LazyGifPickerPanel as GifPickerPanel } from "@mingla/offering-rendering/gif/lazyChatMedia";
import { PdfPreviewHost } from "@mingla/offering-rendering/chatFiles/PdfPreviewHost";
import type { GifRef } from "@mingla/offering-rendering/gif/gifRef";
import { GUEST_CHAT_DOCUMENT_ACCEPT, GUEST_CHAT_MEDIA_PALETTE } from "./guestChatMediaPalette";
import type { BrandGroupPickedFile } from "../../services/brandGroupFilesService";
import { pickBrandGroupFiles } from "../messages/brandGroupFilePicker";
import { BrandGroupFilePermissionError } from "../messages/brandGroupFilePickerShared";
import { shrinkBrandGroupPickedFile } from "../messages/brandGroupImageShrink";
import { BrandGroupBubbleGestures } from "../messages/BrandGroupBubbleGestures";
import { BRAND_GROUP_REACTION_EMOJI } from "../../utils/brandGroupReactions";
import { guestTypingLine, useGuestChatTyping } from "../../hooks/useGuestChatTyping";
import { useSheetHandoff } from "../ui/useSheetHandoff";
import {
  activeMentionQuery,
  insertMention,
  mentionsStillInText,
  type GuestMention,
} from "./guestChatComposerModel";
import { useEventGroupChat } from "../../hooks/useEventGroupChat";
import { useEventGroupChatModeration } from "../../hooks/useEventGroupChatModeration";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Segmented } from "../ui/Pill";
import { Sheet } from "../ui/Sheet";
import { SafeScreen } from "../ui/SafeScreen";
import { GroupChatModerationSheet } from "./GroupChatModerationSheet";
import { useGuestChatMute } from "../../hooks/useGuestChatMute";
import { GroupChatMessageMedia } from "./GroupChatMessageMedia";
import { groupChatMediaKind } from "../../utils/groupChatMedia";
import { useBusinessMediaTranslation } from "../../i18n";
import {
  guestAudienceCount,
  guestAudienceLine,
  guestConfirmCopy,
  guestModeConfirmCopy,
  guestSendA11y,
  guestWho,
} from "../../utils/brandGuestAudience";
import type { BrandThreadSendTarget } from "../../utils/brandThreadSend";
import type { HostChatKit } from "../hostChat/hostChatKitType";
import { describeUserFacingError } from "../../utils/paidPublishGuards";
import { AvatarLetters } from "../ui/AvatarLetters";
// #4420: the on-intent Messages helpers, handed over by the lazy loaders once
// they resolve. Held here, in the Guest chat chunk, so this file never imports
// LazyGroupChatPanel back (a require cycle) and no eager module has to hold them.
type MessagesSupport = typeof import("../../i18n/brandMessagesEnglish");
let loadedSupport = null as unknown as MessagesSupport;
export const setMessagesSupport = (support: MessagesSupport): void => {
  loadedSupport = support;
};
const threadSupport = (): MessagesSupport => loadedSupport;

// #4734: the Host chat kit (message text with links, and the one chat time
// format), handed over by LazyGroupChatPanel's loader in the same step as the
// panel. Held here, in the Guest chat chunk: a holder two lazy chunks import is
// hoisted into the eager web `__common` chunk.
let loadedKit: HostChatKit | null = null;
export const installGroupChatKit = (kit: HostChatKit): void => {
  loadedKit = kit;
};
const groupChatKit = (): HostChatKit => {
  if (loadedKit === null) throw new Error("groupChatKit() read before the Guest chat loaded");
  return loadedKit;
};

/**
 * #4420 — the Guests side of a brand's one thread. The thread screen owns the
 * header, the Team | Guests switcher and the per-side drafts; this panel draws
 * the loud Guests treatment (band, Broadcast / Open chat, blue composer) below
 * it and sends only to the Guest chat.
 */
export interface GroupChatThreadBinding {
  /** The Guests draft, kept by the thread so it survives a switch to Team. */
  draft: string;
  onDraftChange: (value: string) => void;
  /** A send landed: the thread clears the draft it was sent from. */
  onSent: (target: BrandThreadSendTarget, text: string) => void;
  /** The first-send check was answered this thread open. */
  sendConfirmed: boolean;
  onSendConfirmed: () => void;
  /** The guest side was read (the inbox and switcher badges refresh). */
  onRead?: () => void;
  /** #4931: the message a tapped push named. */
  focusMessageId?: string | null;
  /** #4420 SC-15: message text with tappable links, from the thread. */
  renderText?: (content: string, mine: boolean) => React.ReactNode;
}

export interface GroupChatPanelProps {
  /** A listing: opens its brand's Guest chat (#4459). */
  eventId?: string;
  /** #4459: Messages → Guests opens by brand. */
  brandId?: string;
  /** #4459: the desktop Messages page shows the panel beside the inbox (no Back). */
  embedded?: boolean;
  /** #4420: rendered as the Guests side inside the brand's one thread (no own header). */
  thread?: GroupChatThreadBinding;
  /** #4420: a brand with a Guest chat but no Team chat says why Team is missing. */
  teamUnavailable?: boolean;
  /** #4931: the message to show, when there is no surrounding thread. */
  focusMessageId?: string | null;
}

export const GroupChatPanel: React.FC<GroupChatPanelProps> = ({ eventId, brandId, embedded = false, thread, teamUnavailable = false, focusMessageId = null }) => {
  const router = useRouter();
  const { t, language } = useBusinessMediaTranslation();
  const touchFloor = useTouchFloor();
  const kit = groupChatKit();
  const jumpLabel = t("messages.jump_latest");
  // #4734 SC-5..7: a link in a guest message opens in the app, the store or a
  // browser; a failed open says so and the chat stays.
  const openLink = (url: string): void => {
    void kit.openHostChatLink(url, { push: (path) => router.push(path as never) }).catch(() => {
      showAlert(t("chat.link_failed"), undefined, undefined, { kind: "warn" });
    });
  };
  const insets = useSafeAreaInsets();
  const chat = useEventGroupChat(eventId ?? null, brandId ?? null);
  const moderation = useEventGroupChatModeration(chat.conversation?.id ?? null);
  // #4459: the Guest chat speaks as its brand. Without a brand name (an older
  // or partial conversation row) the copy falls back to the plain wording
  // rather than printing "Message as undefined".
  const postingAs = chat.conversation?.name?.trim() || null;
  const brandName = postingAs ?? "your brand";
  // #4420: standalone (listing route, guests-only brand) keeps its own draft
  // and first-send check; inside the thread the thread keeps both.
  const [localDraft, setLocalDraft] = useState("");
  const [localConfirmed, setLocalConfirmed] = useState(false);
  const composer = thread ? thread.draft : localDraft;
  const setComposer = thread ? thread.onDraftChange : setLocalDraft;
  const sendConfirmed = thread ? thread.sendConfirmed : localConfirmed;
  const [sending, setSending] = useState(false);
  const [modeBusy, setModeBusy] = useState(false);
  const [moderationOpen, setModerationOpen] = useState(false);
  // #4931: delete lives in a per-message sheet (long press), not a bin in the list.
  const [messageSheet, setMessageSheet] = useState<(typeof chat.messages)[number] | null>(null);
  // #4931 D8: reply, reactions (as the brand), mentions; D7: + attach.
  const [replyTo, setReplyTo] = useState<(typeof chat.messages)[number] | null>(null);
  const [reactions, setReactions] = useState<Map<string, GuestChatReaction[]>>(new Map());
  const [reactionsNonce, setReactionsNonce] = useState(0);
  const [mentions, setMentions] = useState<GuestMention[]>([]);
  // #4969: close-then-open goes through the sheet's own onDismissed (iOS shows one native window at a time).
  const attach = useSheetHandoff();
  // #4969: GIF is step 2 inside the attach sheet itself (one window; design C).
  const [attachStep, setAttachStep] = useState<"menu" | "gif">("menu");
  const giphyKey = useMemo(() => publicGiphyKey(), []);
  const openAttach = (): void => {
    setAttachStep("menu");
    attach.open();
  };
  const [mediaSending, setMediaSending] = useState(0);
  const [seenBy, setSeenBy] = useState<number | null>(null);
  // #4420: Jump to latest (the inverted list's newest end is offset 0).
  const listRef = useRef<FlatList<(typeof chat.messages)[number]>>(null);
  const [farFromLatest, setFarFromLatest] = useState(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const broadcastOnly = chat.conversation?.is_broadcast_only ?? false;
  // #4420: N = members not on the team, exactly as membership says; unknown
  // (loading / failed) is never shown as 0.
  const guestCount = guestAudienceCount(moderation.participants ?? [], {
    loaded: moderation.loaded === true,
    error: moderation.error ?? null,
  });
  const conversationId = chat.conversation?.id ?? null;
  // Callers pass a new function each render, so it is read here and never re-runs the mark.
  const onReadRef = useRef(thread?.onRead);
  onReadRef.current = thread?.onRead;

  const keyboardHeight = useKeyboardHeight();

  useEffect(() => {
    getSessionUser().then(({ data }) => {
      setCurrentUserId(data.user?.id ?? null);
    });
  }, []);

  const sortedMessages = useMemo(
    () => chat.messages.slice().sort((a, b) => a.created_at.localeCompare(b.created_at)),
    [chat.messages],
  );

  // #2649 — the thread is an `inverted` FlatList, which paints data[0] at the
  // frame's bottom edge. Feeding it newest-first is what makes the thread open
  // on the NEWEST message and stay pinned there when the composer grows. Before
  // this, the panel had no scroll of any kind and opened on the OLDEST message
  // in every keyboard state — 692pt from the newest on iPhone 16.
  //
  // Deliberately NOT paired with a scrollToEnd: bottom-anchoring comes from
  // `inverted` alone. See the SmartScrollView import note for the trap that
  // rule exists to avoid.
  const invertedMessages = useMemo(() => sortedMessages.slice().reverse(), [sortedMessages]);

  // #4931 — no banner for this chat while it is on screen; show the message a push named.
  useReadingChat(chat.conversation?.id);
  const focusId = thread?.focusMessageId ?? focusMessageId;
  const focusedId = useRef<string | null>(null);
  useEffect(() => {
    if (focusId === null || focusId === undefined || focusedId.current === focusId) return;
    const index = invertedMessages.findIndex((message) => message.id === focusId);
    if (index < 0) return;
    focusedId.current = focusId;
    listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
  }, [focusId, invertedMessages]);

  // #4420: the team member has now seen the Guests side (inbox + switcher
  // badges). A failed mark only leaves a badge up, so it is logged. Marks once
  // when the chat has loaded, then once for each new newest message.
  const newestMessageId = sortedMessages[sortedMessages.length - 1]?.id ?? null;
  useEffect(() => {
    if (conversationId === null || chat.loading) return;
    let active = true;
    void (async () => {
      try {
        const result = await markBrandGuestChatRead(conversationId);
        if (result.error) throw new Error(result.error);
        if (active) onReadRef.current?.();
      } catch (err) {
        console.warn("[GroupChatPanel] could not mark the Guests side read", err);
      }
    })();
    return () => {
      active = false;
    };
  }, [chat.loading, conversationId, newestMessageId]);

  // #4931 D8 / G2: guests' reactions plus the brand's. A failed read only
  // hides the pills until the next one, so it is logged.
  const messageIdsKey = sortedMessages.map((m) => m.id).join(",");
  useEffect(() => {
    if (messageIdsKey.length === 0) return undefined;
    let active = true;
    listGuestChatReactions(messageIdsKey.split(","))
      .then((next) => {
        if (active) setReactions(next);
      })
      .catch((err: unknown) => console.warn("[GroupChatPanel] reactions read failed", err));
    return () => {
      active = false;
    };
  }, [messageIdsKey, reactionsNonce]);

  const teamIds = useMemo(
    () => new Set((moderation.participants ?? []).filter((p) => p.is_team).map((p) => p.user_id)),
    [moderation.participants],
  );
  // "Seen by n" under the brand's latest post: guests who read it.
  const latestBrandPostId = [...sortedMessages].reverse().find((m) => m.sender_kind === "brand")?.id ?? null;
  useEffect(() => {
    if (latestBrandPostId === null || moderation.loaded !== true) {
      setSeenBy(null);
      return undefined;
    }
    let active = true;
    void countGuestReaders(latestBrandPostId, teamIds).then((n) => {
      if (active) setSeenBy(n);
    });
    return () => {
      active = false;
    };
  }, [latestBrandPostId, teamIds, moderation.loaded]);

  // Typing shows in Open chat only, and the Host only listens (never sends).
  const typingIds = useGuestChatTyping(conversationId, !broadcastOnly, currentUserId);
  // #4931 N1: this team member's own mute for the chat (Chat settings).
  const mute = useGuestChatMute(conversationId);
  const typingLine = guestTypingLine(
    typingIds
      .map((id) => moderation.participants.find((p) => p.user_id === id && !p.is_team)?.display_name?.trim().split(/\s+/)[0] ?? null)
      .filter((name): name is string => Boolean(name)),
  );

  const reactAsBrand = async (messageId: string, emoji: string): Promise<void> => {
    const result = await toggleBrandGuestReaction(messageId, emoji);
    if (result.error) {
      showAlert("Couldn't react", result.error);
      return;
    }
    setReactionsNonce((n) => n + 1);
  };

  const copyText = async (text: string): Promise<void> => {
    try {
      await copyTextToClipboard(text);
    } catch (err) {
      showAlert("Couldn't copy", describeUserFacingError(err, { screen: "group_chat_panel", fallback: "Try again." }));
    }
  };

  const mentionQuery = activeMentionQuery(composer);
  const mentionMatches = mentionQuery === null
    ? []
    : (moderation.participants ?? [])
      .filter((p) => p.user_id !== currentUserId && (p.display_name ?? "").toLowerCase().includes(mentionQuery.toLowerCase()))
      .slice(0, 5);
  const pickMention = (userId: string, name: string): void => {
    setComposer(insertMention(composer, name));
    setMentions((prev) => (prev.some((m) => m.userId === userId) ? prev : [...prev, { userId, name }]));
  };

  // D7: photos (shrunk first), videos and GIFs, one at a time, as the brand.
  // #4969: documents too (checked by the server before guests see them).
  const sendMediaFilesNow = async (files: BrandGroupPickedFile[]): Promise<void> => {
    if (conversationId === null) return;
    const accepted = files.filter((file) => guestChatMediaKind(file.mimeType, file.name) !== null);
    if (accepted.length < files.length) showAlert("Some files weren't added", guestChatMediaErrorCopy("unsupported_type"));
    for (const file of accepted) {
      setMediaSending((n) => n + 1);
      try {
        const ready = guestChatMediaKind(file.mimeType, file.name) === "image" && file.mimeType !== "image/gif"
          ? await shrinkBrandGroupPickedFile(file)
          : file;
        await sendGuestChatMedia({ conversationId, file: ready, replyToId: replyTo?.id ?? null });
        setReplyTo(null);
      } catch (err) {
        showAlert(
          "Couldn't send that",
          err instanceof GuestChatMediaError ? guestChatMediaErrorCopy(err.code) : describeUserFacingError(err, { screen: "group_chat_panel", fallback: "Try again." }),
        );
      } finally {
        setMediaSending((n) => n - 1);
      }
    }
    await chat.refresh();
  };

  // #4931: a photo, video or file asks the same confirm as text, in Broadcast and in Open chat (once per thread open).
  const sendMediaFiles = async (files: BrandGroupPickedFile[]): Promise<void> => {
    if (conversationId === null || files.length === 0) return;
    if (!threadSupport().guestSendNeedsConfirm("guests", sendConfirmed)) {
      await sendMediaFilesNow(files);
      return;
    }
    const copy = guestConfirmCopy(t, guestCount, brandName, broadcastOnly);
    showAlert(copy.title, copy.description, [
      { text: copy.cancelLabel, style: "cancel" },
      {
        text: copy.confirmLabel,
        onPress: () => {
          if (thread) thread.onSendConfirmed();
          else setLocalConfirmed(true);
          void sendMediaFilesNow(files);
        },
      },
    ]);
  };

  // #4969: a GIF goes by reference (I-4969-GIF-BY-REFERENCE: nothing uploaded).
  const sendGifNow = async (gif: GifRef): Promise<void> => {
    if (conversationId === null) return;
    setMediaSending((n) => n + 1);
    try {
      await sendGuestChatGif({ conversationId, gif, replyToId: replyTo?.id ?? null });
      setReplyTo(null);
    } catch (err) {
      showAlert(
        "Couldn't send that GIF",
        err instanceof GuestChatMediaError ? guestChatMediaErrorCopy(err.code) : describeUserFacingError(err, { screen: "group_chat_panel", fallback: "Try again." }),
      );
    } finally {
      setMediaSending((n) => n - 1);
    }
    await chat.refresh();
  };

  // A GIF asks the same confirm as text and media (a native alert,
  // raised only after the attach sheet has gone: see the GIF step's onPick).
  const sendGif = (gif: GifRef): void => {
    if (conversationId === null) return;
    if (!threadSupport().guestSendNeedsConfirm("guests", sendConfirmed)) {
      void sendGifNow(gif);
      return;
    }
    const copy = guestConfirmCopy(t, guestCount, brandName, broadcastOnly);
    showAlert(copy.title, copy.description, [
      { text: copy.cancelLabel, style: "cancel" },
      {
        text: copy.confirmLabel,
        onPress: () => {
          if (thread) thread.onSendConfirmed();
          else setLocalConfirmed(true);
          void sendGifNow(gif);
        },
      },
    ]);
  };

  const pickFrom = async (source: "photos" | "camera" | "files"): Promise<void> => {
    try {
      // #4969: File picks documents only (the one chat list); photos and camera are unchanged.
      const picked = await pickBrandGroupFiles(
        source,
        source === "files" ? 1 : 10,
        source === "files" ? { documentMimes: CHAT_DOCUMENT_MIME_TYPES, accept: GUEST_CHAT_DOCUMENT_ACCEPT } : {},
      );
      if (picked.length > 0) await sendMediaFiles(picked);
    } catch (err) {
      if (err instanceof BrandGroupFilePermissionError) {
        showAlert(err.source === "camera" ? "Camera access is off" : "Photo access is off", "Allow access in device settings, then try again.", undefined, { kind: "warn" });
        return;
      }
      showAlert("Couldn't open that", describeUserFacingError(err, { screen: "group_chat_panel", fallback: "Try again." }));
    }
  };

  // #4420: the send goes to the Guest chat that was showing when Send was
  // pressed (captured once), never to the Team chat.
  const sendNow = async (target: BrandThreadSendTarget, content: string): Promise<void> => {
    setSending(true);
    try {
      const result = await threadSupport().dispatchBrandThreadSend(target, content, {
        team: () => Promise.reject(new Error("The Guests composer never sends to the Team chat.")),
        guests: (id, text) => postPlannerMessage(id, text, {
          replyToId: replyTo?.id ?? null,
          mentions: mentionsStillInText(mentions, text),
        }),
      });
      if (result.error) throw new Error(result.error);
      if (thread) thread.onSent(target, content);
      else setLocalDraft((current) => (current.trim() === content ? "" : current));
      setReplyTo(null);
      setMentions([]);
      await chat.refresh();
    } catch (err) {
      showAlert("Message failed", describeUserFacingError(err, { screen: "group_chat_panel", fallback: "Try again." }));
    } finally {
      setSending(false);
    }
  };

  const handleSend = () => {
    const content = composer.trim();
    const target = threadSupport().captureSendTarget("guests", conversationId);
    if (content.length === 0 || target === null || sending) return;
    if (!threadSupport().guestSendNeedsConfirm(target.side, sendConfirmed)) {
      void sendNow(target, content);
      return;
    }
    // #4420 decision 5: asked before the first guest message each thread open.
    const copy = guestConfirmCopy(t, guestCount, brandName, broadcastOnly);
    showAlert(copy.title, copy.description, [
      { text: copy.cancelLabel, style: "cancel" },
      {
        text: copy.confirmLabel,
        onPress: () => {
          if (thread) thread.onSendConfirmed();
          else setLocalConfirmed(true);
          void sendNow(target, content);
        },
      },
    ]);
  };

  // #4420 SC-14: Broadcast / Open chat is the announcements-only setting. It
  // asks first; a failed switch says so and the control stays where it was
  // (the value only ever comes from the server row).
  const applyBroadcast = async (value: boolean) => {
    setModeBusy(true);
    try {
      const result = await moderation.setBroadcastOnly(value);
      if (result.error) {
        showAlert(t("messages.mode_failed_title"), t("messages.mode_failed_body", { error: result.error, mode: broadcastOnly ? t("messages.mode_broadcast") : t("messages.mode_open") }));
        return;
      }
      await chat.refresh();
    } finally {
      setModeBusy(false);
    }
  };

  const handleToggleBroadcast = (value: boolean) => {
    if (value === broadcastOnly || modeBusy) return;
    const copy = guestModeConfirmCopy(t, value, guestCount, brandName);
    showAlert(copy.title, copy.description, [
      { text: t("messages.cancel"), style: "cancel" },
      { text: copy.confirmLabel, onPress: () => void applyBroadcast(value) },
    ]);
  };

  // #4459 — removing a guest is sticky (new bookings never add them back), so
  // it asks first, then offers Undo (restore).
  const handleRemoveParticipant = (userId: string) => {
    const name = moderation.participants.find((p) => p.user_id === userId)?.display_name ?? "This guest";
    showAlert(
      `Remove ${name}?`,
      "They leave this Guest chat and new bookings won't add them back. Their booking is unchanged.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: () => void (async () => {
            const result = await moderation.removeParticipant(userId);
            if (result.error) {
              showAlert("Could not remove guest", result.error);
              return;
            }
            showAlert(`${name} was removed`, "You can add them back.", [
              {
                text: "Undo",
                onPress: () => void (async () => {
                  const undo = await moderation.restoreParticipant(userId);
                  if (undo.error) showAlert("Could not add them back", undo.error);
                })(),
              },
              { text: "OK", style: "cancel" },
            ]);
          })(),
        },
      ],
    );
  };

  const handleDeleteMessage = async (messageId: string) => {
    const result = await moderation.deleteMessage(messageId);
    if (result.error) {
      showAlert("Could not delete message", result.error);
      return;
    }
    await chat.refresh();
  };

  const sendDisabled = composer.trim().length === 0 || sending || conversationId === null;
  const audience = guestAudienceLine(t, guestCount, brandName, broadcastOnly);

  // #4931 D8 chrome: no band and no audience chips. A 38pt Broadcast / Open chat switch, one hint line
  // under it, and the members and settings behind a "..." button (SC-14 keeps the confirm).
  const guestsBand = chat.conversation !== null ? (
    <View style={styles.modeBar} testID="brand-guests-modebar">
      <View style={styles.modeRow}>
        <Segmented
          style={styles.modeSeg}
          accessibilityLabel={t("messages.mode_a11y")}
          value={broadcastOnly ? "broadcast" : "open"}
          onChange={(key) => handleToggleBroadcast(key === "broadcast")}
          options={[
            { key: "broadcast", label: t("messages.mode_broadcast"), disabled: modeBusy, testID: "brand-guests-mode-broadcast" },
            { key: "open", label: t("messages.mode_open"), disabled: modeBusy, testID: "brand-guests-mode-open" },
          ]}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("messages.manage_a11y")}
          onPress={() => setModerationOpen(true)}
          style={[styles.modeManage, touchFloor > 0 && styles.touch44]}
          hitSlop={4}
          testID="brand-guests-manage"
        >
          <Icon name="moreH" size={18} color={color.text1} />
        </Pressable>
      </View>
      <Text style={styles.modeLine} testID="brand-guests-hint">
        {broadcastOnly ? "Only you post. Guests read." : "Guests can reply. Everyone sees replies."}
      </Text>
    </View>
  ) : null;

  const jumpButton = farFromLatest ? (
    <View style={styles.jumpWrap} pointerEvents="box-none">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={jumpLabel}
        onPress={() => {
          setFarFromLatest(false);
          listRef.current?.scrollToOffset({ offset: 0, animated: true });
        }}
        style={styles.jump}
        testID="brand-guests-jump-latest"
      >
        <Icon name="chevD" size={16} color={color.text1} />
        <Text style={styles.jumpText}>{jumpLabel}</Text>
      </Pressable>
    </View>
  ) : null;

  const composerBlock = (
        <View
          style={[
            styles.composer,
            {
              // #1890 C-5 REWORK — this is the composer's ONE bottom spacer,
              // and it must stay the only one: `styles.composer` carries
              // paddingHorizontal/paddingTop only, so this value alone stands
              // between the controls' bottom edge and the container's.
              // Lifted, the composer owes the promised visible gap and
              // nothing else.
              // #4420: inside the brand thread the thread's own keyboard
              // boundary lifts this composer, so it budgets like the Team
              // composer beside it (no second KeyboardAvoidingView).
              paddingBottom: thread
                ? liftedBottomSpacer(keyboardHeight > 0, Math.max(insets.bottom, space[2]))
                : liftedBottomSpacer(
                  keyboardHeight > 0,
                  Math.max(insets.bottom, 0) + space[6],
                ),
            },
          ]}
          testID="brand-guests-composer"
        >
          {typingLine !== null ? (
            <Text style={styles.typingLine} numberOfLines={1} testID="brand-guests-typing">{typingLine}</Text>
          ) : null}
          {replyTo !== null ? (
            <View style={styles.replyBar} testID="brand-guests-reply-bar">
              <View style={styles.replyBarCopy}>
                <Text style={styles.replyBarTitle} numberOfLines={1}>
                  {`Replying to ${replyTo.sender_kind === "brand" ? brandName : replyTo.sender_display_name_snapshot || "a guest"}`}
                </Text>
                <Text style={styles.replyBarText} numberOfLines={1}>{replyTo.content || (groupChatMediaKind(replyTo) === "file" ? replyTo.file_name ?? "File" : groupChatMediaKind(replyTo) !== "none" ? "Photo or video" : "")}</Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="Cancel reply" onPress={() => setReplyTo(null)} style={styles.replyBarClose} hitSlop={8} testID="brand-guests-reply-cancel">
                <Icon name="close" size={16} color={color.text2} />
              </Pressable>
            </View>
          ) : null}
          {mentionMatches.length > 0 ? (
            <View style={styles.mentionList} testID="brand-guests-mention-list">
              {mentionMatches.map((member) => (
                <Pressable
                  key={member.user_id}
                  accessibilityRole="button"
                  accessibilityLabel={`Mention ${member.display_name}`}
                  onPress={() => pickMention(member.user_id, member.display_name)}
                  style={styles.mentionRow}
                  testID={`brand-guests-mention-${member.user_id}`}
                >
                  <Text style={styles.mentionName} numberOfLines={1}>{member.display_name}</Text>
                  <Text style={styles.mentionMeta}>{member.is_team ? "Team" : "Guest"}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          <View style={styles.composerRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Add a photo, video or GIF"
              onPress={openAttach}
              disabled={conversationId === null}
              style={styles.attach}
              testID="brand-guests-attach"
            >
              {mediaSending > 0 ? <ActivityIndicator size="small" color={color.text1} /> : <Icon name="plus" size={20} color={color.text1} />}
            </Pressable>
            <View style={styles.field}>
              <TextInput
                value={composer}
                onChangeText={setComposer}
                placeholder={broadcastOnly ? (guestCount === null ? t("messages.placeholder_broadcast") : guestCount === 1 ? t("messages.placeholder_broadcast_single") : t("messages.placeholder_broadcast_count", { count: guestCount })) : t("messages.placeholder_open")}
                placeholderTextColor={color.text3}
                style={styles.input}
                multiline
                accessibilityLabel={audience}
                testID="brand-guests-input"
              />
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={guestSendA11y(t, guestCount, brandName, broadcastOnly)}
              accessibilityState={{ disabled: sendDisabled, busy: sending }}
              onPress={handleSend}
              disabled={sendDisabled}
              style={[styles.send, sendDisabled && styles.sendIdle]}
              testID="brand-guests-send"
            >
              {sending ? (
                <ActivityIndicator size="small" color={color.canvas} />
              ) : (
                <Icon name="send" size={18} color={color.canvas} />
              )}
            </Pressable>
          </View>
        </View>
  );

  const body = chat.loading ? (
    <View style={styles.state}>
      <ActivityIndicator color={color.text2} />
    </View>
  ) : chat.error ? (
    <View style={styles.state}>
      <Text style={styles.errorText}>{chat.error}</Text>
      <Button label="Retry" onPress={() => void chat.refresh()} variant="secondary" />
    </View>
  ) : chat.conversation === null ? (
    <View style={styles.state}>
      <Text style={styles.errorText}>{"Your brand's Guest chat isn't ready yet. Try again in a moment."}</Text>
    </View>
  ) : (
    <>
      {/* #2649 — virtualised and bottom-anchored. The `inverted` prop is the
          whole fix: the newest message is pinned to the frame's bottom edge
          by construction, so the composer can grow as much as the keyboard
          needs and the thread rides up with it. No keyboard height is read
          here, no listener is registered, and no scroll call holds it in
          place — which is why it also survives #1894. */}
      <FlatList
        ref={listRef}
        onScroll={(event) => setFarFromLatest(threadSupport().showsJumpToLatest(event.nativeEvent.contentOffset.y))}
        scrollEventThrottle={64}
        style={[styles.messages, styles.messagesGuests]}
        contentContainerStyle={styles.messagesContent}
        showsVerticalScrollIndicator={false}
        inverted
        onScrollToIndexFailed={({ index, averageItemLength }) => {
          listRef.current?.scrollToOffset({ offset: index * averageItemLength, animated: false });
        }}
        data={invertedMessages}
        keyExtractor={(message) => message.id}
        ListEmptyComponent={guestCount === 0 ? (
          <View style={styles.emptyGuests} testID="brand-guests-empty">
            <View style={styles.emptyIcon}><Icon name="megaphone" size={26} color={color.text2} /></View>
            <Text style={styles.emptyTitle}>{t("messages.empty_title")}</Text>
            <Text style={styles.emptyText}>{t("messages.empty_body")}</Text>
          </View>
        ) : null}
        renderItem={({ item: message }) => {
          // #4459: a brand post stores no sender; its author is team-only.
          const mine = message.sender_id === currentUserId ||
            (message.author_id != null && message.author_id === currentUserId);
          const blast = message.marketing_campaign_id !== null;
          // Team posts read as the brand (the team also sees who sent them);
          // guests by their own name.
          const fromBrand = message.sender_kind === "brand";
          // #4894: a post by Mingla staff reads "As {brand}" only.
          const senderLabel = fromBrand
            ? message.author_is_mingla_team === true
              ? t("messages.sender_as_brand_only", { brand: brandName })
              : t("messages.sender_as_brand", { brand: brandName, who: mine ? t("messages.by_you") : message.author_name ?? t("messages.by_teammate") })
            : mine
              ? null
              : message.sender_display_name_snapshot || t("messages.people_guest");
          // #4114 Wave 6: Explorer photos and videos are private-bucket
          // paths (signed in GroupChatMessageMedia); view once is never shown.
          const hasImage = groupChatMediaKind(message) !== "none";
          // #4969: a GIF's text is the "GIF" fallback for old apps; the GIF itself shows instead.
          const hasCaption = message.content.length > 0 && message.message_type !== "gif";
          const quoted = message.reply_to_id ? sortedMessages.find((m) => m.id === message.reply_to_id) ?? null : null;
          const pills = reactions.get(message.id) ?? [];
          return (
            <BrandGroupBubbleGestures onReply={() => setReplyTo(message)} onDoubleTap={() => void reactAsBrand(message.id, "❤️")}>
            <Pressable
              onLongPress={() => setMessageSheet(message)}
              delayLongPress={350}
              accessibilityRole="button"
              accessibilityLabel={`Message from ${fromBrand ? brandName : message.sender_display_name_snapshot || "a guest"}. Press and hold for options.`}
              accessibilityActions={[{ name: "longpress", label: "Message options" }]}
              onAccessibilityAction={() => setMessageSheet(message)}
              testID={`brand-guests-message-${message.id}`}
              style={[
                styles.messageRow,
                mine || fromBrand ? styles.messageRowMine : styles.messageRowOther,
                fromBrand && styles.messageRowBrand,
                blast && styles.messageRowBlast,
              ]}
            >
              {senderLabel ? (
                <Text style={styles.senderLabel} numberOfLines={1}>{senderLabel}</Text>
              ) : null}
              {message.reply_to_id ? (
                <View style={styles.quote} testID={`brand-guests-quote-${message.id}`}>
                  <Text style={styles.quoteText} numberOfLines={2}>
                    {quoted === null ? "Earlier message" : `${quoted.sender_kind === "brand" ? brandName : quoted.sender_display_name_snapshot || "Guest"}: ${quoted.content || "Photo or video"}`}
                  </Text>
                </View>
              ) : null}
              {hasImage ? <GroupChatMessageMedia message={message} mine={mine} onLongPress={() => setMessageSheet(message)} /> : null}
              {hasCaption ? (
                thread?.renderText ? (
                  <View style={hasImage ? styles.messageTextWithImage : null}>{thread.renderText(message.content, mine)}</View>
                ) : (
                  <kit.HostChatText
                    text={message.content}
                    onOpenLink={openLink}
                    linkLabel={(url) => t("chat.open_link", { url })}
                    // #4420 I1: native selection on web only (the OS callout fought the menu).
                    selectable={Platform.OS === "web"}
                    style={[
                      styles.messageText,
                      mine && styles.messageTextMine,
                      hasImage && styles.messageTextWithImage,
                    ]}
                  />
                )
              ) : null}
              {pills.length > 0 ? (
                <View style={styles.pills} testID={`brand-guests-reactions-${message.id}`}>
                  {pills.map((pill) => (
                    <Pressable
                      key={pill.emoji}
                      accessibilityRole="button"
                      accessibilityLabel={pill.brand ? `Remove the brand's ${pill.emoji}` : `React with ${pill.emoji} as the brand`}
                      onPress={() => void reactAsBrand(message.id, pill.emoji)}
                      style={[styles.pill, pill.brand && styles.pillBrand]}
                    >
                      <Text style={styles.pillText}>{`${pill.emoji} ${pill.count}`}</Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}
              <View style={styles.messageMetaRow}>
                <Text style={styles.messageMeta}>
                  {kit.chatTimeLabel(message.created_at, new Date(), language)}
                </Text>
                {message.id === latestBrandPostId && seenBy !== null && seenBy > 0 ? (
                  <Text style={styles.messageMeta} testID="brand-guests-seen-by">{`Seen by ${seenBy}`}</Text>
                ) : null}
              </View>
            </Pressable>
            </BrandGroupBubbleGestures>
          );
        }}
      />

      {/* ORCH-1165: lift the composer so the Done bar sits above it.
          #1850 — the literal 42 that used to sit here was KEYBOARD_TOOLBAR_HEIGHT,
          which is the bar's own height, NOT what it occupies above the keyboard.
          DONE_BAR_OCCUPIED is derived from the same inputs the library uses, so
          an OS or library bump moves it without anyone editing this line.
          #1890 C-5: this offset budgets exactly ONE thing — the occluder. The
          promised visible gap is the composer's own bottom spacer while it
          is lifted, so the two terms are added once, in different places,
          instead of one of them twice. */}
      {jumpButton}
      {thread ? composerBlock : (
        <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={DONE_BAR_OCCUPIED}>
          {composerBlock}
        </KeyboardAvoidingView>
      )}
    </>
  );

  const moderationSheet = (
    <GroupChatModerationSheet
      visible={moderationOpen}
      onClose={() => setModerationOpen(false)}
      broadcastOnly={broadcastOnly}
      participants={moderation.participants}
      loading={moderation.loading}
      onToggleBroadcastOnly={handleToggleBroadcast}
      onRemoveParticipant={handleRemoveParticipant}
      notificationsMuted={mute.muted}
      notificationsMuteSaving={mute.saving}
      notificationsMuteError={mute.error}
      onToggleNotificationsMuted={(value) => void mute.setMuted(value)}
    />
  );

  const sheetFromBrand = messageSheet !== null && messageSheet.sender_kind === "brand";
  const sheetGuestId = messageSheet !== null && !sheetFromBrand ? messageSheet.sender_id ?? null : null;
  const sheetGuestName = messageSheet?.sender_display_name_snapshot?.trim().split(/\s+/)[0] || "guest";
  const messageOptionsSheet = (
    <Sheet visible={messageSheet !== null} onClose={() => setMessageSheet(null)} snapPoint="half" testID="brand-guests-message-sheet">
      <View style={styles.sheetBody}>
        <View style={styles.reactRow} accessibilityLabel={`React as ${brandName}`}>
          {BRAND_GROUP_REACTION_EMOJI.map((emoji) => {
            const active = messageSheet !== null && (reactions.get(messageSheet.id) ?? []).some((r) => r.emoji === emoji && r.brand);
            return (
              <Pressable
                key={emoji}
                accessibilityRole="button"
                accessibilityLabel={active ? `Remove ${emoji}` : `React with ${emoji}`}
                accessibilityState={{ selected: active }}
                onPress={() => {
                  const id = messageSheet?.id;
                  setMessageSheet(null);
                  if (id !== undefined) void reactAsBrand(id, emoji);
                }}
                style={[styles.reactEmoji, active && styles.reactEmojiActive]}
                testID={`brand-guests-react-${emoji}`}
              >
                <Text style={styles.reactEmojiText}>{emoji}</Text>
              </Pressable>
            );
          })}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Reply"
          style={styles.sheetRow}
          testID="brand-guests-message-reply"
          onPress={() => {
            const target = messageSheet;
            setMessageSheet(null);
            if (target !== null) setReplyTo(target);
          }}
        >
          <Icon name="reply" size={20} color={color.text1} />
          <Text style={styles.sheetRowText}>Reply</Text>
        </Pressable>
        {messageSheet !== null && messageSheet.content.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Copy text"
            style={styles.sheetRow}
            testID="brand-guests-message-copy"
            onPress={() => {
              const text = messageSheet.content;
              setMessageSheet(null);
              void copyText(text);
            }}
          >
            <Icon name="copy" size={20} color={color.text1} />
            <Text style={styles.sheetRowText}>Copy</Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={sheetFromBrand ? "Unsend" : "Delete for everyone"}
          style={styles.sheetRow}
          testID="brand-guests-message-delete"
          onPress={() => {
            const id = messageSheet?.id;
            setMessageSheet(null);
            if (id !== undefined) void handleDeleteMessage(id);
          }}
        >
          <Icon name="trash" size={20} color={color.errorText} />
          <Text style={[styles.sheetRowText, styles.sheetRowDanger]}>{sheetFromBrand ? "Unsend" : "Delete for everyone"}</Text>
        </Pressable>
        {sheetGuestId !== null ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Remove ${sheetGuestName} from chat`}
            style={styles.sheetRow}
            testID="brand-guests-message-remove-guest"
            onPress={() => {
              const id = sheetGuestId;
              setMessageSheet(null);
              handleRemoveParticipant(id);
            }}
          >
            <Icon name="users" size={20} color={color.errorText} />
            <Text style={[styles.sheetRowText, styles.sheetRowDanger]} numberOfLines={1}>{`Remove ${sheetGuestName} from chat`}</Text>
          </Pressable>
        ) : null}
      </View>
    </Sheet>
  );

  const attachSheet = (
    <>
    {/* #4969 (D10): renders a sent PDF's first page (hidden; only while one is being sent). */}
    <PdfPreviewHost />
    <Sheet {...attach.sheetProps} snapPoint={attachStep === "gif" ? 0.72 : "half"} testID="brand-guests-attach-sheet">
      {attachStep === "gif" ? (
        <View style={styles.gifStep}>
          <GifPickerPanel
            apiKey={giphyKey}
            palette={GUEST_CHAT_MEDIA_PALETTE}
            onBack={() => setAttachStep("menu")}
            onClose={attach.close}
            // The sheet closes first; the send (and its confirm) waits for it to be gone.
            onPick={(gif) => attach.closeThen(() => sendGif(gif))}
            testID="brand-guests-gif-picker"
          />
        </View>
      ) : (
        <View style={styles.sheetBody}>
          <Pressable accessibilityRole="button" accessibilityLabel="Photos and videos" style={styles.sheetRow} onPress={() => attach.closeThen(() => void pickFrom("photos"))} testID="brand-guests-attach-photos">
            <Icon name="grid" size={20} color={color.text1} />
            <Text style={styles.sheetRowText}>Photos</Text>
          </Pressable>
          {Platform.OS !== "web" ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Camera" style={styles.sheetRow} onPress={() => attach.closeThen(() => void pickFrom("camera"))} testID="brand-guests-attach-camera">
              <Icon name="scan" size={20} color={color.text1} />
              <Text style={styles.sheetRowText}>Camera</Text>
            </Pressable>
          ) : null}
          {giphyKey !== null ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="GIF"
              style={styles.sheetRow}
              onPress={() => setAttachStep("gif")}
              testID="brand-guests-attach-gif"
            >
              <Icon name="sparkle" size={20} color={color.text1} />
              <Text style={styles.sheetRowText}>GIF</Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="File"
            style={styles.sheetRow}
            onPress={() => attach.closeThen(() => void pickFrom("files"))}
            testID="brand-guests-attach-file"
          >
            <Icon name="notebook" size={20} color={color.text1} />
            <Text style={styles.sheetRowText}>File</Text>
          </Pressable>
          <Text style={styles.sheetHelper}>Up to 10 photos or videos, or one file up to 25 MB</Text>
        </View>
      )}
    </Sheet>
    </>
  );

  // #4420: inside the brand's thread the thread owns the header and switcher.
  if (thread) {
    return (
      <View style={styles.threadRoot} testID="brand-guests-side">
        <GuestChatTopArea>{guestsBand}</GuestChatTopArea>
        {body}
        {moderationSheet}
        {messageOptionsSheet}
        {attachSheet}
      </View>
    );
  }

  return (
    <SafeScreen style={styles.screen}>
      <View style={styles.header}>
        {embedded ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back"
            onPress={() => router.back()}
            style={styles.iconButton}
          >
            <Icon name="arrowL" size={18} color={color.text1} />
          </Pressable>
        )}
        <View style={styles.headerCopy}>
          <Text style={styles.title} numberOfLines={1}>
            Guest chat
          </Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            {`${brandName} · ${guestCount === null ? "guests" : `${guestCount} ${guestCount === 1 ? "guest" : "guests"}`}`}
          </Text>
        </View>
        {/* #4931: members and settings live behind the mode bar's one ⋯ (also the only one in the embedded thread). */}
      </View>
      <GuestChatTopArea>
      {teamUnavailable ? (
        <View style={styles.teamUnavailable} testID="brand-guests-team-unavailable">
          <View accessibilityRole="tab" accessibilityState={{ disabled: true, selected: false }} accessibilityLabel={t("messages.team_unavailable_a11y", { reason: t("messages.team_unavailable") })} style={styles.teamUnavailablePill}>
            <Icon name="shield" size={13} color={color.text4} />
            <Text style={styles.teamUnavailablePillText}>{t("messages.team")}</Text>
          </View>
          <Text style={styles.teamUnavailableText}>{t("messages.team_unavailable")}</Text>
        </View>
      ) : null}
      {guestsBand}
      </GuestChatTopArea>
      {body}
      {moderationSheet}
      {messageOptionsSheet}
      {attachSheet}
    </SafeScreen>
  );
};

/**
 * #4420 design: People on the Guests side is the guest list (members not on
 * the team), names through the shared fallback ("Guest" when a member has no
 * name, #4508). Loaded with this chunk through LazyGroupChatPanel.
 */
export interface BrandGuestPeoplePanelProps {
  conversationId: string;
  onClose?: () => void;
}

export const BrandGuestPeoplePanel: React.FC<BrandGuestPeoplePanelProps> = ({ conversationId, onClose }) => {
  const { t } = useBusinessMediaTranslation();
  const roster = useEventGroupChatModeration(conversationId);
  const guests = (roster.participants ?? []).filter((member) => !member.is_team);
  const count = guestAudienceCount(roster.participants ?? [], { loaded: roster.loaded === true, error: roster.error ?? null });
  return (
    <View style={styles.peopleRoot} testID="brand-guests-people-panel">
      <View style={styles.peopleHead}>
        <View style={styles.headerCopy}>
          <Text style={styles.peopleTitle}>{t("messages.guests")}</Text>
          <Text style={styles.peopleSub}>{t("messages.people_guests_sub", { who: guestWho(t, count) })}</Text>
        </View>
        {onClose ? (
          <Pressable accessibilityRole="button" accessibilityLabel={t("messages.close")} onPress={onClose} style={styles.iconButton}>
            <Icon name="close" size={18} color={color.text1} />
          </Pressable>
        ) : null}
      </View>
      {roster.loading && !roster.loaded ? (
        <View style={styles.state}><ActivityIndicator color={color.text2} /></View>
      ) : roster.error ? (
        <View style={styles.state}>
          <Text style={styles.errorText}>{t("messages.people_guests_error")}</Text>
          <Button label={t("messages.try_again")} variant="secondary" onPress={() => void roster.refresh()} />
        </View>
      ) : guests.length === 0 ? (
        <View style={styles.state}><Text style={styles.errorText}>{t("messages.people_guests_none")}</Text></View>
      ) : (
        <FlatList
          data={guests}
          keyExtractor={(guest) => guest.user_id}
          contentContainerStyle={styles.peopleList}
          renderItem={({ item: guest }) => {
            const name = guest.display_name?.trim() || t("messages.people_guest");
            return (
              <View style={styles.peopleRow}>
                <View style={styles.peopleAvatar}><AvatarLetters style={styles.peopleAvatarText}>{name.charAt(0).toUpperCase()}</AvatarLetters></View>
                <View style={styles.headerCopy}>
                  <Text style={styles.peopleName} numberOfLines={1}>{name}</Text>
                  <Text style={styles.peopleMeta}>{t("messages.people_guest")}</Text>
                </View>
              </View>
            );
          }}
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: color.canvas,
  },
  threadRoot: { flex: 1, minHeight: 0 },
  peopleRoot: { flex: 1, minHeight: 0, backgroundColor: color.canvas },
  peopleHead: { minHeight: 66, flexDirection: "row", alignItems: "center", gap: space[2], paddingHorizontal: space[4], borderBottomWidth: 1, borderBottomColor: color.line },
  peopleTitle: { color: color.text1, fontSize: 17, lineHeight: 24, fontWeight: "600" },
  peopleSub: { marginTop: 2, color: color.text3, fontSize: 13 },
  peopleList: { paddingHorizontal: space[4], paddingBottom: space[6] },
  peopleRow: { minHeight: 60, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.line },
  peopleAvatar: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: color.fill.status },
  peopleAvatarText: { color: color.text2, fontSize: 14, fontWeight: "700" },
  peopleName: { color: color.text1, fontSize: 15, fontWeight: "600" },
  peopleMeta: { marginTop: 2, color: color.text2, fontSize: 13 },
  jumpWrap: { position: "relative", height: 0, zIndex: 4 },
  jump: { position: "absolute", right: space[4], bottom: space[2], minHeight: 36, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, borderRadius: radius.full, borderWidth: 1, borderColor: color.lineStrong, backgroundColor: color.card2 },
  jumpText: { color: color.text1, fontSize: 14, fontWeight: "600" },
  // #4931: graphite and paper, no blue. Mode bar: switch + one hint line.
  modeBar: { gap: space[1], paddingHorizontal: space[4], paddingVertical: space[1], borderBottomWidth: 1, borderBottomColor: color.line },
  modeRow: { flexDirection: "row", alignItems: "center", gap: space[2] },
  // No fixed height: the track is 38 around its 36 options, and grows with their 44 touch size in a phone browser.
  modeSeg: { flex: 1, minWidth: 0, padding: 1 },
  modeLine: { color: color.text3, fontSize: 13, lineHeight: 18 },
  touch44: { width: size.btn.md, height: size.btn.md, borderRadius: size.btn.md / 2 },
  modeManage: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: color.fill.inset, borderWidth: 1, borderColor: color.line },
  sheetBody: { paddingHorizontal: space[2], paddingBottom: space[4] },
  sheetRow: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: space[3], paddingHorizontal: space[3] },
  sheetRowText: { flexShrink: 1, fontSize: 16, color: color.text1 },
  sheetRowDanger: { color: color.errorText },
  sheetHelper: { fontSize: 13, color: color.text3, paddingHorizontal: space[3], paddingTop: space[2] },
  gifStep: { flex: 1, minHeight: 0, paddingHorizontal: space[4], paddingBottom: space[2] },
  messagesGuests: { backgroundColor: color.canvas },
  emptyGuests: { alignItems: "center", gap: space[2], paddingHorizontal: space[6], paddingVertical: space[7] },
  emptyIcon: { width: 64, height: 64, borderRadius: 20, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: color.lineStrong, backgroundColor: color.fill.status },
  emptyTitle: { color: color.text1, fontSize: 17, fontWeight: "600" },
  emptyText: { color: color.text2, fontSize: 14, lineHeight: 20, textAlign: "center", maxWidth: 380 },
  messageRowBrand: { backgroundColor: color.card3, borderColor: color.lineStrong },
  composerRow: { flexDirection: "row", alignItems: "flex-end", gap: space[2] },
  attach: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: color.fill.inset, borderWidth: 1, borderColor: color.line },
  replyBar: { flexDirection: "row", alignItems: "center", gap: space[2], paddingVertical: 6, paddingHorizontal: space[3], borderRadius: radius.md, backgroundColor: color.fill.inset },
  replyBarCopy: { flex: 1, minWidth: 0 },
  replyBarTitle: { color: color.text2, fontSize: 12, fontWeight: "600" },
  replyBarText: { color: color.text3, fontSize: 13 },
  replyBarClose: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  mentionList: { borderRadius: radius.md, borderWidth: 1, borderColor: color.line, backgroundColor: color.card2, overflow: "hidden" },
  mentionRow: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: space[2], paddingHorizontal: space[3] },
  mentionName: { flex: 1, minWidth: 0, color: color.text1, fontSize: 15 },
  mentionMeta: { color: color.text3, fontSize: 12 },
  typingLine: { color: color.text3, fontSize: 12 },
  quote: { marginBottom: 6, paddingLeft: 8, borderLeftWidth: 2, borderLeftColor: color.lineStrong },
  quoteText: { color: color.text3, fontSize: 12, lineHeight: 16 },
  pills: { flexDirection: "row", flexWrap: "wrap", gap: 4, marginTop: 6 },
  pill: { minHeight: 26, paddingHorizontal: 8, borderRadius: radius.full, justifyContent: "center", borderWidth: 1, borderColor: color.line, backgroundColor: color.fill.inset },
  pillBrand: { borderColor: color.lineStrong, backgroundColor: color.fill.status },
  pillText: { color: color.text1, fontSize: 12 },
  reactRow: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: space[2], paddingVertical: space[2] },
  reactEmoji: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  reactEmojiActive: { backgroundColor: color.fill.status },
  reactEmojiText: { fontSize: 24 },
  teamUnavailable: { flexDirection: "row", alignItems: "center", gap: space[2], paddingHorizontal: space[4], paddingVertical: space[2], borderBottomWidth: 1, borderBottomColor: color.line },
  teamUnavailablePill: { minHeight: 32, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, borderRadius: radius.full, borderWidth: 1, borderColor: color.line, opacity: 0.6 },
  teamUnavailablePillText: { color: color.text4, fontSize: 13, fontWeight: "600" },
  teamUnavailableText: { flex: 1, color: color.text3, fontSize: 13, lineHeight: 18 },
  senderLabel: {
    marginBottom: 4,
    fontSize: 11,
    fontWeight: "700",
    color: color.text3,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    borderBottomWidth: 1,
    borderBottomColor: color.line,
  },
  iconButton: {
    width: size.btn.md,
    height: size.btn.md,
    borderRadius: size.btn.md / 2,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
  },
  headerCopy: {
    flex: 1,
  },
  title: {
    fontSize: 18,
    fontWeight: "700",
    color: color.text1,
  },
  // #4459: "Posting as <Brand>" under the title.
  subtitle: {
    marginTop: 2,
    fontSize: 12,
    color: color.text3,
  },
  state: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: space[4],
    padding: space[6],
  },
  errorText: {
    color: color.text1,
    textAlign: "center",
  },
  messages: {
    flex: 1,
  },
  messagesContent: {
    padding: space[4],
    gap: space[2],
  },
  messageRow: {
    maxWidth: "84%",
    padding: space[4],
    borderRadius: radius.md,
    borderWidth: 1,
  },
  messageRowMine: {
    alignSelf: "flex-end",
    backgroundColor: color.card3,
    borderColor: color.lineStrong,
  },
  messageRowOther: {
    alignSelf: "flex-start",
    backgroundColor: color.fill.inset,
    borderColor: color.line,
  },
  messageRowBlast: {
    alignSelf: "center",
    backgroundColor: color.fill.pressed,
  },
  messageText: {
    color: color.text1,
    fontSize: 14,
    lineHeight: 20,
  },
  messageTextMine: {
    color: color.textStrong,
  },
  messageTextWithImage: {
    marginTop: space[2],
  },
  messageMetaRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: space[2],
    marginTop: space[2],
  },
  messageMeta: {
    fontSize: 10,
    color: color.text3,
  },
  composer: {
    // #4931: graphite composer (no blue wash or edge). Bottom inset + breathing room is applied inline.
    gap: space[2],
    paddingHorizontal: space[4],
    paddingTop: space[2],
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
    backgroundColor: color.canvas,
  },
  field: {
    flex: 1,
    flexDirection: "row",
    alignItems: "flex-end",
    minHeight: 42,
    paddingLeft: space[1],
    borderRadius: 21,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: materials.sheet.solidFill,
  },
  send: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.textStrong,
  },
  sendIdle: {
    opacity: 0.4,
  },
  input: {
    flex: 1,
    minHeight: 42,
    maxHeight: 120,
    paddingHorizontal: space[3],
    paddingTop: 10,
    paddingBottom: 10,
    fontSize: 16,
    color: color.text1,
  },
});

export default GroupChatPanel;
