/**
 * SupportThreadCore — one support request's conversation (#4382 Wave 4,
 * built on META-ORCH-1104 and #3720).
 *
 *   - A status banner says where the request stands and when Mingla
 *     promised the next update.
 *   - Messages show their screenshots; a tap opens the full-size viewer
 *     (signed links that last one hour).
 *   - The composer sends text and screenshots through `support-send`
 *     (timestamps, audit, reopen-on-reply and pushes happen server-side).
 *   - A closed request replaces the composer with "Start a new request".
 *   - Opened from the staff console (`staffMode`), the same thread shows
 *     internal notes and offers a Reply / Internal note switch.
 *
 * Realtime uses the web-safe `conversation:{id}` channel. The only
 * native-only primitive, the keyboard wrapper, is injected through
 * `KeyboardWrap` so this file never imports the native keyboard module
 * (I-1104-NO-KBC-ON-WEB).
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
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { showAlert } from "../ui/showAlert";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import {
  color,
  radius,
  space,
  type,
} from "../../constants/designSystem";
import { supabase } from "../../services/supabase";
import {
  HELP_AND_SUPPORT_ROUTE,
  HELP_SUPPORT_NEW_CONVERSATION_ROUTE,
  SUPPORT_HOST_FACING_AGENT,
} from "../../constants/supportHostFacing";
import { supportTicketKeys } from "../../hooks/supportTicketKeys";
import {
  SupportSendError,
  getOwnSupportTicket,
  getSupportProductStage,
  listSupportThread,
  sendSupportMessage,
  signSupportAttachments,
  uploadSupportImage,
  type SupportThreadMessage,
  type SupportTicket,
} from "../../services/supportService";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { KeyValue } from "../ui/KeyValue";
import { SafeScreen } from "../ui/SafeScreen";
import { ScrollView } from "../../wrappers/SmartScrollView";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import { SupportImageStrip, SupportImageViewer } from "./SupportMedia";
import { pickSupportImages, SupportPhotoAccessError } from "./supportImagePicker";
import {
  MAX_SUPPORT_IMAGES,
  addSupportImages,
  composerEnterSends,
  formatTicketNumber,
  isDesktopWebPointer,
  supportBannerTitle,
  supportComposerMode,
  supportCopy,
  supportMessageSenderLabel,
  supportProductBannerKeys,
  supportStatusBanner,
  supportSystemLine,
  supportTicketDetails,
  threadNearBottom,
  threadScrollAction,
  visibleSupportMessages,
  type SupportPickedImage,
  type SupportProductStage,
} from "./supportRequestModel";
import { describeUserFacingError } from "../../utils/paidPublishGuards";
import {
  claimSupportTicket,
  getSupportTicketHolder,
  getSupportRequesterName,
  listSupportHolderNames,
} from "../../services/supportStaffService";
import { SimpleConfirmDialog } from "../ui/SimpleConfirmDialog";
import { heldByWords, staffThreadReadOnly, takeOverTitle } from "./staffInboxClaim";

/**
 * Platform-injected keyboard wrapper. On native this is the
 * react-native-keyboard-controller KeyboardAvoidingView; on web it is a
 * passthrough Fragment.
 */
export interface KeyboardWrapProps {
  children: React.ReactNode;
}
export type KeyboardWrapComponent = React.ComponentType<KeyboardWrapProps>;

interface SupportThreadCoreProps {
  ticketId: string;
  KeyboardWrap: KeyboardWrapComponent;
  /** Opened from the staff console: show internal notes, send as staff. */
  staffMode?: boolean;
  /**
   * #4420 — inside Help & Support's "A person" pane: no route of its own, so
   * "back" opens the pane's past conversations and "Start a new request"
   * opens the pane's form. No details pane (the pane is already a column).
   */
  embedded?: SupportThreadEmbedding;
}

export interface SupportThreadEmbedding {
  onShowPast: () => void;
  onStartNew: () => void;
}

interface ThreadData {
  ticket: SupportTicket | null;
  messages: SupportThreadMessage[];
  signed: Record<string, string>;
  productStage: SupportProductStage | null;
  /** #4677: staff view only: who has this conversation, and their name. */
  holderId?: string | null;
  holderName?: string | null;
  /** #4677 polish: staff view only: the host's name, over the host's own messages. */
  requesterName?: string | null;
}

async function loadThread(ticketId: string, staffMode: boolean): Promise<ThreadData> {
  const ticket = await getOwnSupportTicket(ticketId);
  if (ticket === null) return { ticket: null, messages: [], signed: {}, productStage: null };
  let holderId: string | null = null;
  let holderName: string | null = null;
  let requesterName: string | null = null;
  if (staffMode) {
    requesterName = await getSupportRequesterName(ticket.requester_user_id);
    holderId = await getSupportTicketHolder(ticket.id);
    if (holderId !== null) holderName = (await listSupportHolderNames([holderId]))[holderId] ?? null;
  }
  const messages = await listSupportThread(ticket);
  const paths = messages.flatMap((message) =>
    message.attachments.filter((a) => a.kind === "image").map((a) => a.storage_path),
  );
  // A link that fails to sign shows as "couldn't load", never blocks the thread.
  let signed: Record<string, string> = {};
  try {
    signed = await signSupportAttachments(paths);
  } catch (err) {
    console.warn("[support] signing attachment links failed", err instanceof Error ? err.message : err);
  }
  // The Product banner is extra context: a failed read hides it, never blocks the thread.
  let productStage: SupportProductStage | null = null;
  if (ticket.visibility !== "internal") {
    try {
      productStage = await getSupportProductStage(ticket.id);
    } catch (err) {
      console.warn("[support] reading the Product stage failed", err instanceof Error ? err.message : err);
    }
  }
  return { ticket, messages, signed, productStage, holderId, holderName, requesterName };
}

export const SupportThreadCore: React.FC<SupportThreadCoreProps> = ({
  ticketId,
  KeyboardWrap,
  staffMode = false,
  embedded,
}) => {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { isWideDesktop } = useResponsiveLayout();
  const queryClient = useQueryClient();
  const threadKey = supportTicketKeys.thread(ticketId);

  const [composer, setComposer] = useState("");
  const [images, setImages] = useState<SupportPickedImage[]>([]);
  const [noteMode, setNoteMode] = useState(false);
  const [sending, setSending] = useState(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [viewerUrl, setViewerUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    supabase.auth.getUser().then(({ data }) => {
      if (active) setCurrentUserId(data.user?.id ?? null);
    });
    return () => {
      active = false;
    };
  }, []);

  const { data, isLoading, isError, error, refetch } = useQuery<ThreadData>({
    queryKey: threadKey,
    queryFn: () => loadThread(ticketId, staffMode),
    staleTime: 15 * 1000,
  });
  const ticket = data?.ticket ?? null;
  // #4677 round 2: staff-only system lines ("Reopened automatically") never reach the host.
  const messages = useMemo(() => visibleSupportMessages(data?.messages ?? [], staffMode), [data, staffMode]);
  const productStage = data?.productStage ?? null;
  const signed = data?.signed ?? {};

  const refresh = useCallback(async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: supportTicketKeys.thread(ticketId) });
  }, [queryClient, ticketId]);

  // #4677 round 2: the thread opens on the newest message and follows new
  // ones, unless the host has scrolled up to read history: then a "New
  // message" pill shows and takes them down.
  const scrollRef = useRef<{ scrollToEnd?: (options?: { animated?: boolean }) => void } | null>(null);
  const nearBottomRef = useRef(true);
  const seenCountRef = useRef<number | null>(null);
  const pendingScrollRef = useRef<"jump" | "scroll" | null>(null);
  const [newMessagePill, setNewMessagePill] = useState(false);
  useEffect(() => {
    seenCountRef.current = null;
    nearBottomRef.current = true;
    setNewMessagePill(false);
  }, [ticketId]);
  useEffect(() => {
    if (data === undefined) return;
    const newest = messages[messages.length - 1];
    const action = threadScrollAction({
      previousCount: seenCountRef.current,
      count: messages.length,
      nearBottom: nearBottomRef.current,
      newestIsMine: !!newest && newest.message_type !== "system" && newest.sender_id === currentUserId,
    });
    seenCountRef.current = messages.length;
    if (action === "jump" || action === "scroll") {
      pendingScrollRef.current = action;
      setNewMessagePill(false);
      // The content may already be laid out (no size change to wait for).
      requestAnimationFrame(() => scrollRef.current?.scrollToEnd?.({ animated: action === "scroll" }));
    } else if (action === "pill") {
      setNewMessagePill(true);
    }
  }, [data, messages, currentUserId]);
  const handleContentSizeChange = useCallback((): void => {
    const pending = pendingScrollRef.current;
    if (pending === null) return;
    pendingScrollRef.current = null;
    scrollRef.current?.scrollToEnd?.({ animated: pending === "scroll" });
  }, []);
  const handleThreadScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const near = threadNearBottom(e.nativeEvent);
    nearBottomRef.current = near;
    if (near) setNewMessagePill(false);
  }, []);
  const showNewest = useCallback((): void => {
    setNewMessagePill(false);
    nearBottomRef.current = true;
    scrollRef.current?.scrollToEnd?.({ animated: true });
  }, []);

  // #4677 round 2: desktop web, Enter sends and Shift+Enter is a new line.
  const desktopWeb = useMemo(
    () => isDesktopWebPointer(Platform.OS, typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia.bind(window) : undefined),
    [],
  );

  // Realtime — pure JS SDK channel (web-safe). New messages and status
  // changes on this ticket re-read the thread.
  const conversationId = ticket?.conversation_id ?? null;
  useEffect(() => {
    if (conversationId === null) return;
    const channel = supabase
      .channel(`conversation:${conversationId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "messages",
          filter: `conversation_id=eq.${conversationId}`,
        },
        () => {
          void refresh();
        },
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "support_tickets",
          // Not the primary key (ORCH-0931): the ticket's own conversation.
          filter: `conversation_id=eq.${conversationId}`,
        },
        () => {
          void refresh();
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [conversationId, ticketId, refresh]);

  const handleBack = useCallback((): void => {
    if (embedded) {
      embedded.onShowPast();
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace((staffMode ? "/support/inbox" : HELP_AND_SUPPORT_ROUTE) as never);
  }, [embedded, router, staffMode]);

  const handleStartNew = useCallback((): void => {
    if (embedded) {
      embedded.onStartNew();
      return;
    }
    router.replace(HELP_SUPPORT_NEW_CONVERSATION_ROUTE as never);
  }, [embedded, router]);

  const handleAddImages = useCallback(async (): Promise<void> => {
    try {
      const picked = await pickSupportImages(MAX_SUPPORT_IMAGES - images.length);
      if (picked.length === 0) return;
      const next = addSupportImages(images, picked);
      setImages(next.images);
      if (next.refusals.includes("too_many")) {
        showAlert(supportCopy("form.too_many_images", { max: MAX_SUPPORT_IMAGES }), undefined, undefined, { kind: "warn" });
      } else if (next.refusals.length > 0) {
        showAlert(
          next.refusals.includes("too_large") ? supportCopy("form.image_too_large") : supportCopy("form.image_type"),
          undefined,
          undefined,
          { kind: "warn" },
        );
      }
    } catch (err) {
      showAlert(
        err instanceof SupportPhotoAccessError
          ? supportCopy("form.photo_access_off")
          : supportCopy("form.pick_failed"),
      );
    }
  }, [images]);

  // #4677 retest P3-3: someone else's chat reads only, until Take over (which asks first).
  const readOnlyForStaff = staffMode && staffThreadReadOnly(data?.holderId ?? null, currentUserId);
  const [askTakeOver, setAskTakeOver] = useState(false);
  const [takingOver, setTakingOver] = useState(false);
  const handleTakeOver = useCallback(async (): Promise<void> => {
    if (ticket == null) return;
    setTakingOver(true);
    try {
      const res = await claimSupportTicket(ticket.id, { takeOver: true });
      setAskTakeOver(false);
      if (res.ok) {
        showAlert("You took this over. The host sees you joined.", undefined, undefined, { kind: "success" });
      } else {
        showAlert(
          res.code === "error" || !res.message
            ? describeUserFacingError(res.cause ?? null, { screen: "support_thread_core", fallback: "Couldn't take this over. Try again." })
            : res.message,
          undefined,
          undefined,
          { kind: "warn" },
        );
      }
      await refresh();
    } finally {
      setTakingOver(false);
    }
  }, [ticket, refresh]);

  const isInternalTicket = ticket?.visibility === "internal";
  const sendingNote = staffMode && (noteMode || isInternalTicket);

  const handleSend = useCallback(async (): Promise<void> => {
    const content = composer.trim();
    if ((content.length === 0 && images.length === 0) || ticket == null) return;
    setSending(true);
    try {
      const attachmentIds: string[] = [];
      for (const image of images) {
        attachmentIds.push(await uploadSupportImage(ticket.id, image, { isInternal: sendingNote }));
      }
      // #3720: support-send owns insert + last_message_at + audit + push.
      await sendSupportMessage(ticket.id, content, {
        attachmentIds,
        actorMode: staffMode ? "staff" : "requester",
        isInternal: sendingNote,
      });
      setComposer("");
      setImages([]);
      await refresh();
    } catch (err) {
      if (err instanceof SupportSendError && err.code === "ticket_closed") {
        showAlert(supportCopy("thread.banner_closed"), supportCopy("thread.closed_error"), undefined, { kind: "warn" });
        await refresh();
      } else {
        // The message is NOT silently dropped: the words stay in the box.
        showAlert(
          supportCopy("thread.not_sent_title"),
          describeUserFacingError(err, { screen: "support_thread_core", fallback: supportCopy("thread.not_sent_body") }),
        );
      }
    } finally {
      setSending(false);
    }
  }, [composer, images, ticket, staffMode, sendingNote, refresh]);

  const banner = ticket ? supportStatusBanner(ticket) : null;
  const composerMode = supportComposerMode(ticket?.status);
  const canSend = composer.trim().length > 0 || images.length > 0;
  const header = ticket
    ? [formatTicketNumber(ticket.ticket_number), ticket.topic ? supportCopy(`topic.${ticket.topic}`) : null]
        .filter(Boolean)
        .join(" · ")
    : "";

  // #4420 — on wide desktop the thread sits in its own pane with the
  // "Ticket" details pane beside it (mockup support-ticket__thread). Phone
  // and narrow web keep the single column.
  const showDetailsPane = isWideDesktop && ticket !== null && !isLoading && !isError && !embedded;
  const details = ticket !== null ? supportTicketDetails(ticket, { staffMode }) : [];
  const threadColumn = (
    <>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={embedded ? supportCopy("person.past") : supportCopy("thread.back")}
          onPress={handleBack}
          style={styles.iconButton}
        >
          <Icon name="chevL" size={20} color={color.text1} />
        </Pressable>
        <View style={styles.headerCopy}>
          <Text style={styles.title} numberOfLines={1}>
            {ticket?.subject ?? SUPPORT_HOST_FACING_AGENT}
          </Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            {header || supportCopy("thread.agent_line", { agent: SUPPORT_HOST_FACING_AGENT })}
            {staffMode && ticket?.origin === "staff"
              ? ` · ${supportCopy("staff.staff_chip", { visibility: supportCopy(`staff.visibility_${ticket.visibility ?? "person"}`) })}`
              : ""}
          </Text>
        </View>
        <View style={styles.iconButtonSpacer} />
      </View>

      {isLoading ? (
        <View style={styles.state}>
          <ActivityIndicator color={color.text1} />
        </View>
      ) : isError ? (
        <View style={styles.state}>
          <Text style={styles.stateText}>
            {describeUserFacingError(error, { screen: "support_thread_core", fallback: supportCopy("thread.load_error") })}
          </Text>
          <Button label={supportCopy("thread.retry")} onPress={() => void refetch()} variant="secondary" />
        </View>
      ) : ticket === null ? (
        <View style={styles.state}>
          <Text style={styles.stateText}>{supportCopy("thread.not_found")}</Text>
          <Button label={embedded ? supportCopy("person.past") : supportCopy("thread.back")} onPress={handleBack} variant="secondary" />
        </View>
      ) : (
        <>
          {banner !== null && !isInternalTicket ? (
            <View
              style={[
                styles.banner,
                banner.kind === "resolved" && styles.bannerResolved,
                banner.kind === "closed" && styles.bannerClosed,
              ]}
              accessibilityRole="summary"
            >
              <Text style={styles.bannerTitle}>{supportBannerTitle(banner.kind)}</Text>
              {banner.nextUpdateAt !== null ? (
                <Text style={styles.bannerBody}>
                  {supportCopy("thread.banner_next_update", { when: new Date(banner.nextUpdateAt).toLocaleString() })}
                </Text>
              ) : banner.kind === "resolved" && !staffMode ? (
                <Text style={styles.bannerBody}>{supportCopy("thread.banner_resolved_body")}</Text>
              ) : banner.kind === "closed" ? (
                <Text style={styles.bannerBody}>{supportCopy("thread.banner_closed_body")}</Text>
              ) : null}
            </View>
          ) : null}

          {productStage !== null && !isInternalTicket ? (
            <View style={[styles.banner, styles.bannerProduct]} accessibilityRole="summary">
              <Text style={styles.bannerTitle}>{supportCopy(supportProductBannerKeys(productStage).title)}</Text>
              <Text style={styles.bannerBody}>{supportCopy(supportProductBannerKeys(productStage).body)}</Text>
            </View>
          ) : null}

          <View style={styles.messagesWrap}>
            <ScrollView
              ref={scrollRef as never}
              style={styles.messages}
              contentContainerStyle={styles.messagesContent}
              showsVerticalScrollIndicator={false}
              onContentSizeChange={handleContentSizeChange}
              onScroll={handleThreadScroll}
              scrollEventThrottle={64}
            >
              {messages.length === 0 ? (
                <View style={styles.threadEmpty}>
                  <Text style={styles.threadEmptyText}>{supportCopy("thread.empty")}</Text>
                </View>
              ) : (
                messages.map((message) => {
                  if (message.message_type === "system") {
                    return (
                      <Text key={message.id} style={styles.systemLine} accessibilityRole="text">
                        {supportSystemLine(message.content)}
                      </Text>
                    );
                  }
                  const mine = message.sender_id === currentUserId && !message.is_internal;
                  const messageImages = message.attachments.filter((a) => a.kind === "image");
                  return (
                    <View
                      key={message.id}
                      style={[
                        styles.messageRow,
                        message.is_internal
                          ? styles.messageRowNote
                          : mine ? styles.messageRowMine : styles.messageRowOther,
                      ]}
                    >
                      {message.is_internal ? (
                        <Text style={styles.noteLabel}>{supportCopy("thread.internal_note")}</Text>
                      ) : !mine ? (
                        <Text style={styles.agentLabel}>
                          {supportMessageSenderLabel({
                            senderName: message.sender_display_name_snapshot,
                            senderRole: message.sender_role_snapshot,
                            senderId: message.sender_id,
                            requesterId: ticket?.requester_user_id ?? null,
                            requesterName: data?.requesterName ?? null,
                            staffMode,
                            agentLabel: SUPPORT_HOST_FACING_AGENT,
                          })}
                        </Text>
                      ) : null}
                      {message.content.length > 0 ? (
                        <Text style={[styles.messageText, mine && styles.messageTextMine]}>
                          {message.content}
                        </Text>
                      ) : null}
                      {messageImages.length > 0 ? (
                        <View style={styles.messageImages}>
                          {messageImages.map((attachment, index) => {
                            const url = signed[attachment.storage_path] ?? null;
                            return (
                              <Pressable
                                key={attachment.id}
                                onPress={() => url !== null && setViewerUrl(url)}
                                disabled={url === null}
                                accessibilityRole="imagebutton"
                                accessibilityLabel={supportCopy("thread.image_open", { index: index + 1 })}
                                style={styles.messageImage}
                              >
                                {url !== null ? (
                                  <Image source={{ uri: url }} style={styles.messageImageFill} resizeMode="cover" />
                                ) : (
                                  <Icon name="eye" size={16} color={color.text3} />
                                )}
                              </Pressable>
                            );
                          })}
                        </View>
                      ) : null}
                      <Text style={styles.messageMeta}>
                        {new Date(message.created_at).toLocaleString()}
                      </Text>
                    </View>
                  );
                })
              )}
            </ScrollView>
            {newMessagePill ? (
              <Pressable
                onPress={showNewest}
                accessibilityRole="button"
                accessibilityLabel={supportCopy("thread.new_message")}
                style={styles.newMessagePill}
                testID="support-thread-new-message"
              >
                <Icon name="chevD" size={14} color={color.ink} />
                <Text style={styles.newMessagePillText}>{supportCopy("thread.new_message")}</Text>
              </Pressable>
            ) : null}
          </View>

          {composerMode === "start_new" ? (
            <View style={[styles.closedBox, { paddingBottom: Math.max(insets.bottom, 0) + space[6] }]}>
              {!staffMode ? (
                <Button label={supportCopy("thread.start_new")} leadingIcon="plus" onPress={handleStartNew} />
              ) : (
                <Text style={styles.stateText}>{supportCopy("thread.banner_closed")}</Text>
              )}
            </View>
          ) : readOnlyForStaff ? (
            <View
              style={[styles.closedBox, { paddingBottom: Math.max(insets.bottom, 0) + space[6] }]}
              testID="support-staff-read-only"
            >
              <Text style={styles.stateText}>
                {`${heldByWords(data?.holderName)}. Take over to reply or add a note.`}
              </Text>
              <Button label="Take over" variant="secondary" onPress={() => setAskTakeOver(true)} />
            </View>
          ) : (
            <KeyboardWrap>
              <View style={[styles.composerWrap, { paddingBottom: Math.max(insets.bottom, 0) + space[6] }]}>
                {staffMode && !isInternalTicket ? (
                  <View style={styles.modeRow} accessibilityRole="radiogroup">
                    {([false, true] as const).map((note) => (
                      <Pressable
                        key={note ? "note" : "reply"}
                        onPress={() => setNoteMode(note)}
                        accessibilityRole="radio"
                        accessibilityLabel={note ? supportCopy("thread.mode_note") : supportCopy("thread.mode_reply")}
                        accessibilityState={{ selected: noteMode === note }}
                        style={[styles.modeChip, noteMode === note && (note ? styles.modeChipNote : styles.modeChipReply)]}
                      >
                        <Text style={styles.modeText}>
                          {note ? supportCopy("thread.mode_note") : supportCopy("thread.mode_reply")}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
                {images.length > 0 ? (
                  <SupportImageStrip
                    images={images}
                    onAdd={() => void handleAddImages()}
                    onRemove={(index) => setImages((prev) => prev.filter((_, i) => i !== index))}
                    disabled={sending}
                  />
                ) : null}
                <View style={[styles.composer, sendingNote && styles.composerNote]}>
                  <Pressable
                    onPress={() => void handleAddImages()}
                    disabled={sending || images.length >= MAX_SUPPORT_IMAGES}
                    accessibilityRole="button"
                    accessibilityLabel={supportCopy("thread.attach")}
                    style={styles.attachButton}
                  >
                    <Icon name="plus" size={18} color={color.text1} />
                  </Pressable>
                  <TextInput
                    value={composer}
                    onChangeText={setComposer}
                    placeholder={sendingNote ? supportCopy("thread.note_placeholder") : supportCopy("thread.composer_placeholder")}
                    placeholderTextColor={color.text3}
                    style={[styles.input, sendingNote && styles.inputNote]}
                    multiline
                    editable={!sending}
                    onKeyPress={(e) => {
                      const key = e as unknown as Parameters<typeof composerEnterSends>[0] & { preventDefault?: () => void };
                      if (!composerEnterSends(key, desktopWeb)) return;
                      key.preventDefault?.();
                      if (canSend && !sending) void handleSend();
                    }}
                    accessibilityLabel={sendingNote ? supportCopy("thread.mode_note") : supportCopy("thread.composer_placeholder")}
                  />
                  {/* #4420 round-3 item 6 — icon-only send inside the floating
                      field; dimmed until there is something to send. */}
                  <Pressable
                    onPress={() => void handleSend()}
                    disabled={!canSend || sending}
                    accessibilityRole="button"
                    accessibilityLabel={supportCopy("thread.send")}
                    accessibilityState={{ disabled: !canSend || sending, busy: sending }}
                    style={[styles.sendButton, !canSend && styles.sendButtonOff]}
                  >
                    {sending ? (
                      <ActivityIndicator size="small" color={color.ink} />
                    ) : (
                      <Icon name="send" size={18} color={canSend ? color.ink : color.text4} />
                    )}
                  </Pressable>
                </View>
              </View>
            </KeyboardWrap>
          )}
        </>
      )}
    </>
  );

  if (embedded) {
    return (
      <View style={styles.embedded} testID="support-thread-embedded">
        {threadColumn}
        <SupportImageViewer url={viewerUrl} onClose={() => setViewerUrl(null)} />
      </View>
    );
  }

  return (
    <SafeScreen style={[styles.screen, showDetailsPane && styles.screenDesktop]}>
      {showDetailsPane ? (
        <View style={styles.desktopRow}>
          <View style={styles.threadPane}>{threadColumn}</View>
          <View
            style={styles.detailsPane}
            accessibilityRole="summary"
            accessibilityLabel={supportCopy("details.title")}
            testID="support-ticket-details"
          >
            <Text style={styles.detailsTitle}>{supportCopy("details.title")}</Text>
            <KeyValue items={details} style={styles.detailsBody} />
          </View>
        </View>
      ) : (
        threadColumn
      )}
      <SupportImageViewer url={viewerUrl} onClose={() => setViewerUrl(null)} />
      {staffMode ? (
        <SimpleConfirmDialog
          visible={askTakeOver}
          onClose={() => setAskTakeOver(false)}
          onConfirm={() => void handleTakeOver()}
          title={takeOverTitle(data?.holderName)}
          description="They stop being the one on it. The team sees a note, and the host sees you joined."
          confirmLabel="Take over"
          confirmLoading={takingOver}
          testID="support-thread-take-over-dialog"
        />
      ) : null}
    </SafeScreen>
  );
};

const DETAILS_PANE_WIDTH = 340;

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: color.card,
  },
  embedded: {
    flex: 1,
  },
  screenDesktop: {
    backgroundColor: color.canvas,
  },
  desktopRow: {
    flex: 1,
    flexDirection: "row",
    gap: space[4],
    padding: space[4],
  },
  threadPane: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    borderRadius: radius.xl,
    backgroundColor: color.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
  },
  detailsPane: {
    width: DETAILS_PANE_WIDTH,
    borderRadius: radius.xl,
    backgroundColor: color.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    overflow: "hidden",
  },
  detailsTitle: {
    ...type.row,
    color: color.text1,
    paddingHorizontal: space[5],
    paddingVertical: space[4],
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.line,
  },
  detailsBody: {
    paddingHorizontal: space[5],
    paddingVertical: space[4],
    gap: space[3],
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingHorizontal: space[4],
    paddingVertical: space[4],
    borderBottomWidth: 1,
    borderBottomColor: color.line,
  },
  iconButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
  },
  iconButtonSpacer: {
    width: 40,
    height: 40,
  },
  headerCopy: {
    flex: 1,
  },
  title: {
    fontSize: 18,
    fontWeight: "700",
    color: color.text1,
  },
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
  stateText: {
    color: color.text1,
    textAlign: "center",
    lineHeight: 20,
  },
  banner: {
    marginHorizontal: space[4],
    marginTop: space[2],
    padding: space[4],
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.tabOn,
  },
  bannerResolved: {
    borderColor: color.line,
    backgroundColor: color.successTint,
  },
  bannerClosed: {
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  systemLine: {
    alignSelf: "center",
    fontSize: 12,
    fontStyle: "italic",
    color: color.text2,
    paddingVertical: space[1],
  },
  bannerProduct: {
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  bannerTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: color.text1,
  },
  bannerBody: {
    marginTop: 2,
    fontSize: 12,
    color: color.text2,
  },
  messagesWrap: {
    flex: 1,
  },
  messages: {
    flex: 1,
  },
  newMessagePill: {
    position: "absolute",
    bottom: space[2],
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    borderRadius: radius.full,
    backgroundColor: color.paper,
  },
  newMessagePillText: {
    fontSize: 12,
    fontWeight: "700",
    color: color.ink,
  },
  messagesContent: {
    padding: space[4],
    gap: space[2],
  },
  threadEmpty: {
    padding: space[6],
  },
  threadEmptyText: {
    color: color.text2,
    textAlign: "center",
    lineHeight: 20,
  },
  messageRow: {
    maxWidth: "84%",
    padding: space[4],
    borderRadius: radius.sm,
    borderWidth: 1,
  },
  messageRowMine: {
    alignSelf: "flex-end",
    backgroundColor: color.paper,
    borderColor: color.paper,
  },
  messageRowOther: {
    alignSelf: "flex-start",
    backgroundColor: color.fill.inset,
    borderColor: color.line,
  },
  messageRowNote: {
    alignSelf: "stretch",
    maxWidth: "100%",
    backgroundColor: color.warningTint,
    borderColor: color.warning,
    borderStyle: "dashed",
  },
  noteLabel: {
    marginBottom: space[1],
    fontSize: 11,
    fontWeight: "700",
    color: color.warning,
  },
  agentLabel: {
    marginBottom: space[1],
    fontSize: 12,
    fontWeight: "600",
    color: color.text1,
  },
  messageText: {
    color: color.text1,
    fontSize: 14,
    lineHeight: 20,
  },
  messageTextMine: {
    color: color.ink,
  },
  messageImages: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space[1],
    marginTop: space[2],
  },
  messageImage: {
    width: 72,
    height: 72,
    borderRadius: radius.xs,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.fill.inset,
  },
  messageImageFill: {
    width: "100%",
    height: "100%",
  },
  messageMeta: {
    marginTop: space[2],
    fontSize: 10,
    color: color.text3,
  },
  closedBox: {
    paddingHorizontal: space[4],
    paddingTop: space[4],
  },
  composerWrap: {
    gap: space[2],
    paddingHorizontal: space[4],
    paddingTop: space[4],
  },
  modeRow: {
    flexDirection: "row",
    gap: space[1],
  },
  modeChip: {
    paddingHorizontal: space[4],
    paddingVertical: space[1],
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.line,
  },
  modeChipReply: {
    backgroundColor: color.fill.tabOn,
    borderColor: color.lineStrong,
  },
  modeChipNote: {
    backgroundColor: color.warningTint,
    borderColor: color.warning,
  },
  modeText: {
    fontSize: 12,
    fontWeight: "600",
    color: color.text1,
  },
  // #4420 round-3 item 6 — a floating pill field: no bar behind it, attach
  // and send sit INSIDE the field.
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: space[1],
    padding: space[1],
    borderRadius: radius.xxl,
    backgroundColor: color.card2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
  },
  attachButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  sendButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.paper,
  },
  sendButtonOff: {
    backgroundColor: color.card3,
  },
  input: {
    flex: 1,
    minHeight: 40,
    maxHeight: 120,
    paddingHorizontal: space[2],
    paddingVertical: space[2] + 2,
    color: color.text1,
    backgroundColor: color.transparent,
  },
  inputNote: {},
  // Staff internal note: the pill itself carries the dashed amber edge.
  composerNote: {
    borderColor: color.warning,
    borderStyle: "dashed",
    borderWidth: 1,
  },
});

export default SupportThreadCore;
