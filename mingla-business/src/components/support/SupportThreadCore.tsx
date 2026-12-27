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
 * Realtime uses the web-safe `conversation:{id}` channel.
 *
 * #4734: the message list, bubbles, composer and keyboard behaviour are the
 * Host chat kit's (hostChat/), loaded with the support screens by
 * LazySupportScreens. The list is an inverted FlatList, so the newest message
 * stays above the composer when the keyboard opens. This file never imports the
 * native keyboard module (I-1104-NO-KBC-ON-WEB): the kit reaches it only through
 * the platform-split wrappers.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useReadingChat } from "../../utils/activeChat";
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { showAlert } from "../ui/showAlert";
import { useBusinessMediaTranslation } from "../../i18n";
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
import { getSessionUser } from "../../services/sessionUser";
import {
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
import { useKeyboardHeight } from "../../wrappers/useKeyboardHeight";
import { supportChatKit } from "./supportChatKit";
import type { HostChatMessageFacts, HostChatRow } from "../hostChat/hostChatRows";
import type { HostChatDelivery } from "../hostChat/HostChatBubble";
import type { HostChatOutboxItem } from "../hostChat/hostChatOutbox";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import { SupportImageStrip, SupportImageViewer } from "./SupportMedia";
import { pickSupportImages, SupportPhotoAccessError } from "./supportImagePicker";
import { useOpenAfterSheetGone } from "./useOpenAfterSheetGone";
import { useSheetHandoff } from "../ui/useSheetHandoff";
import {
  MAX_SUPPORT_IMAGES,
  addSupportImages,
  composerEnterSends,
  disputeProofBanner,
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
  visibleSupportMessages,
  type SupportPickedImage,
  type SupportProductStage,
} from "./supportRequestModel";
import { LARGE_TEXT, balancedProps, balancedStyle } from "../ui/balancedText";
import { describeUserFacingError } from "../../utils/paidPublishGuards";
import {
  claimSupportTicket,
  setSupportTicketPriority,
  setSupportTicketStatus,
  type SupportFnResult,
  type SupportHandOffResult,
  getSupportTicketHolder,
  listSupportHostNames,
  listSupportHolderNames,
} from "../../services/supportStaffService";
import { SimpleConfirmDialog } from "../ui/SimpleConfirmDialog";
import { heldByWords, staffClaimBar, staffThreadReadOnly, takeOverTitle } from "./staffInboxClaim";
import { createSupportDeliver, failedSupportDelivery, type SupportDeliver, type SupportOutboxPayload, type SupportThreadView } from "./supportSendRetry";
import { SupportHandOffSheet } from "./SupportHandOffSheet";
import { SupportManageSheet } from "./SupportManageSheet";
import { supportQueueKeys } from "../../hooks/useSupportQueue";

/** #4734 SC-15: where Back goes with no history: the Support tab for staff, Messages for hosts. */
export const STAFF_SUPPORT_HOME = "/team?tab=support";
export const HOST_SUPPORT_HOME = "/messages";

interface SupportThreadCoreProps {
  ticketId: string;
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
  /** #4677 polish, #4931: the host team's names, over their messages. */
  hostNames?: Record<string, string>;
}

/** What stays above the messages grows with the reader's text only this far, so the messages keep their room. */
const PINNED_TEXT = { ...balancedProps, maxFontSizeMultiplier: 1.6 } as const;
/** A subject longer than this is set smaller: it can be a whole sentence, and it is shown whole. */
const LONG_SUBJECT = 60;

const OUTBOX_PREFIX = "outbox:";

function newOutboxKey(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** The outbox item drawn as your own bubble (or note) until the real message arrives. */
function outboxMessage(item: HostChatOutboxItem<SupportOutboxPayload>, userId: string | null): SupportThreadMessage {
  return {
    id: `${OUTBOX_PREFIX}${item.key}`,
    sender_id: userId,
    content: item.payload.content.length > 0 ? item.payload.content : item.payload.images.map((image) => image.name).join(", "),
    created_at: item.createdAt,
    is_internal: item.payload.note,
    message_type: null,
    sender_display_name_snapshot: null,
    sender_role_snapshot: null,
    attachments: [],
  };
}

/** What the lists show of a request: its words, its dot and its place. */
const listedFacts = (ticket: SupportTicket): string =>
  JSON.stringify([ticket.subject, ticket.status, ticket.last_sender_kind, ticket.last_message_at, ticket.dispute_proof]);

async function loadThread(ticketId: string, staffMode: boolean): Promise<ThreadData> {
  const ticket = await getOwnSupportTicket(ticketId);
  if (ticket === null) return { ticket: null, messages: [], signed: {}, productStage: null };
  let holderId: string | null = null;
  let holderName: string | null = null;
  if (staffMode) {
    holderId = await getSupportTicketHolder(ticket.id);
    if (holderId !== null) holderName = (await listSupportHolderNames([holderId]))[holderId] ?? null;
  }
  const messages = await listSupportThread(ticket);
  const hostNames = await listSupportHostNames(messages.flatMap((m) =>
    m.sender_id !== null && !m.sender_role_snapshot && !m.sender_display_name_snapshot ? [m.sender_id] : []));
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
  return { ticket, messages, signed, productStage, holderId, holderName, hostNames };
}

export const SupportThreadCore: React.FC<SupportThreadCoreProps> = ({
  ticketId,
  staffMode = false,
  embedded,
}) => {
  const kit = supportChatKit();
  const { HostChatThread, HostChatComposer, HostChatKeyboardFrame, HostChatText } = kit;
  const { t } = useBusinessMediaTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardHeight();
  const chrome = kit.hostChatChrome(keyboardHeight, Math.max(insets.bottom, space[2]));
  const { isWideDesktop } = useResponsiveLayout();
  const queryClient = useQueryClient();
  const threadKey = supportTicketKeys.thread(ticketId);

  useReadingChat(ticketId); // #4931 — no banner for the chat on screen
  const [composer, setComposer] = useState("");
  const [images, setImages] = useState<SupportPickedImage[]>([]);
  const [noteMode, setNoteMode] = useState(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [viewerUrl, setViewerUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getSessionUser().then(({ data }) => {
      if (active) setCurrentUserId(data.user?.id ?? null);
    });
    return () => {
      active = false;
    };
  }, []);

  const { data, dataUpdatedAt, isLoading, isError, error, refetch } = useQuery<ThreadData>({
    queryKey: threadKey,
    queryFn: () => loadThread(ticketId, staffMode),
    staleTime: 15 * 1000,
  });
  const ticket = data?.ticket ?? null;
  // #4677 round 2: staff-only system lines ("Reopened automatically") never reach the host.
  const messages = useMemo(() => visibleSupportMessages(data?.messages ?? [], staffMode), [data, staffMode]);
  const productStage = data?.productStage ?? null;
  const signed = data?.signed ?? {};

  const dataRef = useRef<ThreadData | undefined>(data);
  dataRef.current = data;

  // #4931: the lists (Help & Support, Messages with its dots and counts) stay mounted under this
  // screen. Whatever changed the request (a send, a status, Mingla, the bank), this thread's re-read
  // shows it, and lists that say something else are read again: once per change.
  useEffect(() => {
    if (ticket === null) return;
    const behind = (): boolean =>
      queryClient.getQueriesData<SupportTicket[]>({ queryKey: supportTicketKeys.all }).some(([, rows]) => {
        const row = rows?.find((candidate) => candidate.id === ticket.id);
        return row !== undefined && listedFacts(row) !== listedFacts(ticket);
      });
    // A cached thread can be older than the lists: its own re-read decides then.
    const listsReadAt = Math.max(0, ...queryClient.getQueryCache().findAll({ queryKey: supportTicketKeys.all }).map((query) => query.state.dataUpdatedAt));
    if (listsReadAt > dataUpdatedAt) return;
    void (async () => {
      // The second read is for lists that were already being read when the change came.
      for (let read = 0; read < 2 && dataRef.current?.ticket === ticket && behind(); read += 1) {
        await queryClient.invalidateQueries({ queryKey: supportTicketKeys.all }, { cancelRefetch: false });
      }
    })();
    // `ticket` keeps its identity until the request itself changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticket, queryClient]);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const refresh = useCallback(async (): Promise<void> => {
    const queryKey = supportTicketKeys.thread(ticketId);
    await queryClient.invalidateQueries({ queryKey });
    // Left before the send was through, or the re-read failed: nothing above compares the lists.
    if (!mounted.current || queryClient.getQueryState(queryKey)?.status === "error") {
      void queryClient.invalidateQueries({ queryKey: supportTicketKeys.all });
    }
  }, [queryClient, ticketId]);

  // #4734 gap 4: what you send shows at once; a failed send stays with Retry.
  // Every try sends the outbox key, so support-send posts it once; staff sends
  // ask the server to check who has the chat (D13). Photos are uploaded once.
  const currentUserIdRef = useRef<string | null>(currentUserId);
  currentUserIdRef.current = currentUserId;
  const supportDeliver: SupportDeliver = useMemo(() => {
    const view = (read: ThreadData | undefined): SupportThreadView => ({
      ticketId: read?.ticket?.id ?? null,
      holderId: read?.holderId ?? null,
    });
    return createSupportDeliver({
      staffMode,
      current: () => ({ seen: view(dataRef.current), userId: currentUserIdRef.current }),
      upload: (id, image, note) => uploadSupportImage(id, image, { isInternal: note }),
      // #3720: support-send owns insert + last_message_at + audit + push.
      send: async (id, content, attachmentIds, note, key) =>
        (await sendSupportMessage(id, content, {
          attachmentIds,
          actorMode: staffMode ? "staff" : "requester",
          isInternal: note,
          requestKey: `outbox:${key}`,
          holderCheck: staffMode,
        })).messageId,
      sent: refresh,
      failed: async (err) => {
        // A teammate took the chat: nothing was posted. The re-read shows who,
        // and the bubble offers Take over or Discard.
        if (err instanceof SupportSendError && err.code === "held_by_other") {
          await refresh();
          return false;
        }
        if (!(err instanceof SupportSendError && err.code === "ticket_closed")) return false;
        showAlert(supportCopy("thread.banner_closed"), supportCopy("thread.closed_error"), undefined, { kind: "warn" });
        await refresh();
        return true;
      },
    });
  }, [staffMode, refresh]);
  const arrivedIds = useMemo(() => new Set(messages.map((message) => message.id)), [messages]);
  const outbox = kit.useHostChatOutbox<SupportOutboxPayload>(supportDeliver, arrivedIds);
  const shown = useMemo(
    () => [...messages, ...outbox.items.map((item) => outboxMessage(item, currentUserId))],
    [messages, outbox.items, currentUserId],
  );
  const deliveryOf = (message: SupportThreadMessage): HostChatDelivery | null => {
    if (!message.id.startsWith(OUTBOX_PREFIX)) return null;
    const item = outbox.items.find((candidate) => `${OUTBOX_PREFIX}${candidate.key}` === message.id);
    if (!item || item.status === "delivered") return null;
    if (item.status !== "failed") return { state: "sending", label: supportCopy("thread.sending") };
    return failedSupportDelivery(
      staffMode && staffThreadReadOnly(data?.holderId ?? null, currentUserId),
      { notSent: supportCopy("thread.not_sent"), notSentHeld: t("chat.not_sent_held"), retry: supportCopy("thread.retry"), takeOver: t("chat.take_over"), discard: t("chat.discard") },
      { retry: () => outbox.retry(item.key), takeOver: () => setAskTakeOver(true), discard: () => outbox.discard(item.key) },
    );
  };

  // #4734: rows for the inverted list (newest first), grouped and day-separated.
  const rows = useMemo(
    () => kit.buildHostChatRows(shown, (message): HostChatMessageFacts => ({
      id: message.id,
      senderKey: message.sender_id ?? message.id,
      createdAt: message.created_at,
      mine: message.message_type !== "system" && !message.is_internal && message.sender_id === currentUserId,
      kind: message.message_type === "system" ? "system" : message.is_internal ? "note" : "message",
    }), new Date()),
    [kit, shown, currentUserId],
  );
  const newestMessage = shown.length > 0 ? shown[shown.length - 1] : null;
  const newestIsMine = newestMessage !== null && newestMessage.message_type !== "system" && !newestMessage.is_internal && newestMessage.sender_id === currentUserId;

  // #4734 SC-5..7: a link in a message opens in the app, the store or a browser;
  // a failed open says so and the thread stays.
  const openLink = useCallback((url: string): void => {
    void kit.openHostChatLink(url, { push: (path) => router.push(path as never) }).catch(() => {
      showAlert(t("chat.link_failed"), undefined, undefined, { kind: "warn" });
    });
  }, [kit, router, t]);

  // #4677 round 2: desktop web, Enter sends and Shift+Enter is a new line.
  const desktopWeb = useMemo(
    () => isDesktopWebPointer(Platform.OS, typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia.bind(window) : undefined),
    [],
  );

  // Realtime — pure JS SDK channel (web-safe). New messages and status
  // changes on this ticket re-read the thread.
  const conversationId = ticket?.conversation_id ?? null;
  const channelNonce = useRef(`${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
  useEffect(() => {
    if (conversationId === null) return;
    const channel = supabase
      .channel(`conversation:${conversationId}:${channelNonce.current}`)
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
    else router.replace((staffMode ? STAFF_SUPPORT_HOME : HOST_SUPPORT_HOME) as never);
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

  // #4734 SC-21: Claim is its own action (opening never claims). The reply
  // box stays open before claiming, and replying does not claim (D11).
  const claimBar = staffMode && ticket !== null ? staffClaimBar(data?.holderId ?? null, currentUserId, ticket.status) : "none";
  const [claiming, setClaiming] = useState(false);
  const surface = useCallback(async (res: SupportFnResult, okMessage: string, fallback: string): Promise<void> => {
    if (res.ok) {
      showAlert(okMessage, undefined, undefined, { kind: "success" });
    } else if (res.code === "held") {
      // Someone got there first: the bar turns into Take over after the re-read.
      showAlert(res.message ?? "Someone else has this.", undefined, undefined, { kind: "warn" });
    } else {
      showAlert(
        res.code === "error" || !res.message ? describeUserFacingError(res.cause ?? null, { screen: "support_thread_core", fallback }) : res.message,
        undefined,
        undefined,
        { kind: "warn" },
      );
    }
    await refresh();
  }, [refresh]);
  const handleClaim = useCallback(async (): Promise<void> => {
    if (ticket == null) return;
    setClaiming(true);
    try {
      await surface(await claimSupportTicket(ticket.id), "Claimed. You're on this one.", "Couldn't claim this chat. Try again.");
    } finally {
      setClaiming(false);
    }
  }, [ticket, surface]);

  // #4734 design 06/07: Manage (status and priority) in a sheet that closes on an outside tap.
  const [manageOpen, setManageOpen] = useState(false);
  const [manageBusy, setManageBusy] = useState(false);
  const changeStatus = useCallback(async (to: string): Promise<void> => {
    if (ticket == null || ticket.status === to) return;
    setManageBusy(true);
    try {
      await surface(await setSupportTicketStatus(ticket.id, to), `Moved to ${to}.`, "Couldn't change the status. Try again.");
    } finally {
      setManageBusy(false);
    }
  }, [ticket, surface]);
  const changePriority = useCallback(async (to: string): Promise<void> => {
    if (ticket == null || ticket.priority === to) return;
    setManageBusy(true);
    try {
      await surface(await setSupportTicketPriority(ticket.id, to), `Priority: ${to}.`, "Couldn't change the priority. Try again.");
    } finally {
      setManageBusy(false);
    }
  }, [ticket, surface]);

  // #4734 design 07: Hand to a teammate, from Manage, on a chat that is mine or nobody's.
  // #4969: the result alert waits for the hand-off sheet to be gone (iOS drops a second native window).
  const hand = useSheetHandoff();
  const canHand = staffMode && ticket !== null && ticket.status !== "closed" && (claimBar === "mine" || (data?.holderId ?? null) === null);
  // The Manage sheet must have really gone before this one opens (iOS drops a second native modal).
  const handAfterManage = useOpenAfterSheetGone(hand.open);
  const handSettled = useCallback((result: SupportHandOffResult): void => {
    if (result.ok) {
      hand.closeThen(() => showAlert(t("chat.hand_done", { name: result.name }), undefined, undefined, { kind: "success" }));
    } else if (result.code === "held") {
      hand.closeThen(() => showAlert(t("chat.hand_held", { name: result.holderName }), undefined, undefined, { kind: "warn" }));
    } else {
      showAlert(describeUserFacingError(result.cause ?? null, { screen: "support_thread_core", fallback: t("chat.hand_failed") }), undefined, undefined, { kind: "warn" });
      return;
    }
    void queryClient.invalidateQueries({ queryKey: supportQueueKeys.all });
    void refresh();
  }, [t, queryClient, refresh, hand.closeThen]);

  const isInternalTicket = ticket?.visibility === "internal";
  const sendingNote = staffMode && (noteMode || isInternalTicket);

  const handleSend = useCallback((): void => {
    const content = composer.trim();
    if ((content.length === 0 && images.length === 0) || ticket == null) return;
    // The words leave the box and show in the thread as "Sending"; a failed
    // send stays there with "Not sent." and Retry, so nothing is dropped.
    outbox.submit({ content, images, note: sendingNote }, newOutboxKey());
    setComposer("");
    setImages([]);
  }, [composer, images, ticket, sendingNote, outbox]);

  // #4931: when the time to send proof ends, the line over the chat stops asking, with the screen still open.
  const proofBefore = ticket?.dispute_proof?.before ?? null;
  const [, setProofEnded] = useState<string | null>(null);
  useEffect(() => {
    if (proofBefore === null) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = (): void => {
      const left = Date.parse(proofBefore) - Date.now();
      // A timer cannot be longer than this; it then waits again.
      if (left > 0) timer = setTimeout(wait, Math.min(left, 2 ** 31 - 1));
      else setProofEnded(proofBefore);
    };
    wait();
    return () => clearTimeout(timer);
  }, [proofBefore]);
  const proof = staffMode ? null : disputeProofBanner(ticket?.dispute_proof, messages);
  const banner = ticket ? supportStatusBanner(ticket, undefined, proof) : null;
  const composerMode = supportComposerMode(ticket?.status);
  const canSend = composer.trim().length > 0 || images.length > 0;
  const renderRow = (row: HostChatRow<SupportThreadMessage>): React.ReactElement | null => {
    if (row.type === "day") return <kit.HostChatDayLabel label={row.label} />;
    const message = row.message;
    if (row.type === "system") return <kit.HostChatSystemLine text={supportSystemLine(message.content)} />;
    const isNote = row.type === "note";
    const mine = !isNote && message.sender_id === currentUserId;
    const messageImages = message.attachments.filter((a) => a.kind === "image");
    return (
      <kit.HostChatBubble
        mine={mine}
        position={row.type === "message" ? row.position : "solo"}
        variant={isNote ? "note" : "message"}
        noteLabel={supportCopy("thread.internal_note")}
        name={row.type === "message" && row.showName
          ? supportMessageSenderLabel({
            senderName: message.sender_display_name_snapshot,
            senderRole: message.sender_role_snapshot,
            senderId: message.sender_id,
            requesterId: ticket?.requester_user_id ?? null,
            shared: ticket?.visibility === "brand",
            hostNames: data?.hostNames ?? {},
            staffMode,
            agentLabel: SUPPORT_HOST_FACING_AGENT,
          })
          : null}
        time={isNote || (row.type === "message" && row.showTime) ? kit.chatTimeLabel(message.created_at) : null}
        attachments={messageImages.length > 0 ? (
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
        delivery={deliveryOf(message)}
        testID={`support-message-${message.id}`}
      >
        {message.content.length > 0 ? <HostChatText text={message.content} onOpenLink={openLink} selectable={Platform.OS === "web"} linkLabel={(url) => t("chat.open_link", { url })} /> : null}
      </kit.HostChatBubble>
    );
  };

  const header = ticket
    ? [formatTicketNumber(ticket.ticket_number), ticket.topic ? supportCopy(`topic.${ticket.topic}`) : null]
        .filter(Boolean)
        .join(" · ")
    : "";

  // #4420 — on wide desktop the thread sits in its own pane with the
  // "Ticket" details pane beside it (mockup support-ticket__thread). Phone
  // and narrow web keep the single column.
  const showDetailsPane = isWideDesktop && ticket !== null && !isLoading && !isError && !embedded;
  const details = ticket !== null ? supportTicketDetails(ticket, { staffMode, proof }) : [];
  const subject = ticket?.subject ?? SUPPORT_HOST_FACING_AGENT;
  const largeText = useWindowDimensions().fontScale >= LARGE_TEXT;
  const headerCopy = (
    <View style={largeText ? null : styles.headerCopy}>
      <Text {...PINNED_TEXT} accessibilityRole="header" style={[styles.title, balancedStyle, subject.length > LONG_SUBJECT && styles.titleLong]}>
        {subject}
      </Text>
      <Text {...PINNED_TEXT} style={[styles.subtitle, balancedStyle]}>
        {header || supportCopy("thread.agent_line", { agent: SUPPORT_HOST_FACING_AGENT })}
        {staffMode && ticket?.origin === "staff"
          ? ` · ${supportCopy("staff.staff_chip", { visibility: supportCopy(`staff.visibility_${ticket.visibility ?? "person"}`) })}`
          : ""}
      </Text>
    </View>
  );
  const threadColumn = (
    <>
      <View style={styles.header}>
        <View style={styles.headerRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={embedded ? supportCopy("person.past") : supportCopy("thread.back")}
            onPress={handleBack}
            style={styles.iconButton}
            testID="support-thread-back"
          >
            <Icon name="chevL" size={20} color={color.text1} />
          </Pressable>
          {/* Large text: the words go under the buttons, where they have the whole width. */}
          {largeText ? <View style={styles.headerCopy} /> : headerCopy}
          {staffMode && ticket !== null ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Manage this chat"
              onPress={() => { handAfterManage.cancel(); setManageOpen(true); }}
              style={styles.iconButton}
              testID="support-thread-manage"
            >
              <Icon name="moreH" size={20} color={color.text1} />
            </Pressable>
          ) : null}
        </View>
        {/* While the host types they give their room to the message box: a long subject would push it off a small phone. */}
        {largeText && !chrome.collapseBanner ? headerCopy : null}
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
          {banner !== null && !isInternalTicket && !(staffMode && (banner.kind === "waiting_mingla" || banner.kind === "mingla_replied")) ? (
            <View
              style={[
                styles.statusLine,
                banner.kind === "resolved" && styles.statusLineResolved,
                banner.kind === "closed" && styles.statusLineClosed,
              ]}
              accessibilityRole="summary"
              testID="support-thread-status"
            >
              <Text {...PINNED_TEXT} style={[styles.statusTitle, balancedStyle]}>{supportBannerTitle(banner.kind)}</Text>
              {chrome.collapseBanner ? null : banner.nextUpdateAt !== null ? (
                <Text {...PINNED_TEXT} style={[styles.statusBody, balancedStyle]}>
                  {supportCopy("thread.banner_next_update", { when: kit.chatTimeLabel(banner.nextUpdateAt) })}
                </Text>
              ) : banner.kind === "resolved" && !staffMode ? (
                <Text {...PINNED_TEXT} style={[styles.statusBody, balancedStyle]}>{supportCopy("thread.banner_resolved_body")}</Text>
              ) : banner.kind === "closed" ? (
                <Text {...PINNED_TEXT} style={[styles.statusBody, balancedStyle]}>{supportCopy("thread.banner_closed_body")}</Text>
              ) : null}
            </View>
          ) : null}

          {productStage !== null && !isInternalTicket ? (
            <View style={[styles.statusLine, styles.statusLineProduct]} accessibilityRole="summary">
              <Text {...PINNED_TEXT} style={[styles.statusTitle, balancedStyle]}>{supportCopy(supportProductBannerKeys(productStage).title)}</Text>
              {chrome.collapseBanner ? null : (
                <Text {...PINNED_TEXT} style={[styles.statusBody, balancedStyle]}>{supportCopy(supportProductBannerKeys(productStage).body)}</Text>
              )}
            </View>
          ) : null}

          <HostChatKeyboardFrame>
            <HostChatThread<SupportThreadMessage>
              rows={rows}
              renderRow={renderRow}
              status="ready"
              loadingLabel={t("chat.opening")}
              retryLabel={supportCopy("thread.retry")}
              onRetry={() => void refetch()}
              empty={ticket?.status === "resolved" || ticket?.status === "closed" ? null : <Text style={styles.threadEmptyText}>{supportCopy("thread.empty")}</Text>}
              newestMessageId={newestMessage?.id ?? null}
              newestIsMine={newestIsMine}
              newMessageLabel={supportCopy("thread.new_message")}
              loadEarlierLabel={t("chat.load_earlier")}
              testID="support-thread"
            />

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
                <Text {...PINNED_TEXT} style={[styles.stateText, balancedStyle]}>
                  {`${heldByWords(data?.holderName)}. Take over to reply or add a note.`}
                </Text>
                <Button label="Take over" variant="secondary" onPress={() => setAskTakeOver(true)} />
              </View>
            ) : (
              <>
              {claimBar === "claim" ? (
                <View style={styles.claimBar} testID="support-claim-bar">
                  <Text {...PINNED_TEXT} style={[styles.claimText, balancedStyle]}>Nobody has this yet. You can reply first; claiming makes it yours.</Text>
                  <Button label="Claim" size="sm" variant="secondary" loading={claiming} onPress={() => void handleClaim()} testID="support-claim" />
                </View>
              ) : null}
              <HostChatComposer
                value={composer}
                onChangeText={setComposer}
                placeholder={sendingNote ? supportCopy("thread.note_placeholder") : supportCopy("thread.composer_placeholder")}
                accessibilityLabel={sendingNote ? supportCopy("thread.mode_note") : supportCopy("thread.composer_placeholder")}
                sendLabel={supportCopy("thread.send")}
                canSend={canSend}
                sending={false}
                onSend={handleSend}
                keyboardHeight={keyboardHeight}
                bottomInset={insets.bottom}
                note={sendingNote}
                editable
                onKeyPress={(e) => {
                  const key = e as unknown as Parameters<typeof composerEnterSends>[0] & { preventDefault?: () => void };
                  if (!composerEnterSends(key, desktopWeb)) return;
                  key.preventDefault?.();
                  if (canSend) handleSend();
                }}
                testID="support-thread-composer"
                above={(
                  <>
                    {staffMode && !isInternalTicket ? (
                      <View style={styles.modeRow} accessibilityRole="radiogroup">
                        {([false, true] as const).map((note) => (
                          <Pressable
                            key={note ? "note" : "reply"}
                            onPress={() => setNoteMode(note)}
                            accessibilityRole="radio"
                            accessibilityLabel={note ? supportCopy("thread.mode_note") : supportCopy("thread.mode_reply")}
                            accessibilityState={{ selected: noteMode === note }}
                            testID={note ? "support-mode-note" : "support-mode-reply"}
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
                        disabled={false}
                      />
                    ) : null}
                  </>
                )}
                leading={(
                  <Pressable
                    onPress={() => void handleAddImages()}
                    disabled={images.length >= MAX_SUPPORT_IMAGES}
                    accessibilityRole="button"
                    accessibilityLabel={supportCopy("thread.attach")}
                    style={styles.attachButton}
                  >
                    <Icon name="plus" size={18} color={color.text1} />
                  </Pressable>
                )}
              />
              </>
            )}
          </HostChatKeyboardFrame>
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
            <KeyValue items={details} style={styles.detailsBody} wrapValues />
          </View>
        </View>
      ) : (
        threadColumn
      )}
      <SupportImageViewer url={viewerUrl} onClose={() => setViewerUrl(null)} />
      {staffMode && ticket !== null ? (
        <SupportManageSheet
          visible={manageOpen}
          onClose={() => { handAfterManage.cancel(); setManageOpen(false); }}
          onDismissed={handAfterManage.onDismissed}
          holderWords={claimBar === "mine" ? "You have this" : claimBar === "claim" ? "Nobody has this yet" : heldByWords(data?.holderName)}
          status={ticket.status}
          priority={ticket.priority}
          manageBusy={manageBusy}
          onChangeStatus={changeStatus}
          onChangePriority={changePriority}
          showClaim={claimBar === "claim"}
          claiming={claiming}
          onClaim={handleClaim}
          canHand={canHand}
          onHand={() => {
            handAfterManage.request();
            setManageOpen(false);
          }}
          handLabel={t("chat.hand_title")}
        />
      ) : null}
      {canHand && ticket !== null ? (
        <SupportHandOffSheet {...hand.sheetProps} ticketId={ticket.id} onSettled={handSettled} />
      ) : null}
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
    gap: space[2],
    paddingHorizontal: space[4],
    paddingVertical: space[4],
    borderBottomWidth: 1,
    borderBottomColor: color.line,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
  },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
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
  titleLong: {
    fontSize: 15,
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
  threadEmptyText: {
    color: color.text2,
    textAlign: "center",
    lineHeight: 20,
  },
  statusLine: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[2],
    marginHorizontal: space[4],
    marginTop: space[2],
    paddingVertical: space[2],
    paddingHorizontal: space[3],
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.tabOn,
  },
  statusLineResolved: {
    borderColor: color.line,
    backgroundColor: color.successTint,
  },
  statusLineClosed: {
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  statusLineProduct: {
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  statusTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: color.text1,
  },
  statusBody: {
    flexShrink: 1,
    fontSize: 12,
    color: color.text2,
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
  claimBar: { flexDirection: "row", alignItems: "center", gap: space[2], paddingHorizontal: space[4], paddingVertical: space[2], borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line, backgroundColor: color.fill.tile },
  claimText: { flex: 1, color: color.text2, fontSize: 13, lineHeight: 18 },
  closedBox: {
    paddingHorizontal: space[4],
    paddingTop: space[4],
  },
  modeRow: {
    flexDirection: "row",
    // Large text: "Internal note" goes under "Reply" and wraps, never off the edge.
    flexWrap: "wrap",
    gap: space[1],
  },
  modeChip: {
    minHeight: 44,
    maxWidth: "100%",
    justifyContent: "center",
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
  attachButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
});

export default SupportThreadCore;
