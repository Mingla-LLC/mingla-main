/**
 * #4111 D4/D7/D9 — one customer enquiry, as the brand team sees it.
 *
 * Reached from the Messages list, the Brand-group card, Home's To-do and a
 * push (all through /messages/enquiry/{id}, or /messages/{conversationId}
 * which resolves to the same screen). Text only: no Media, files or mentions
 * in this mode. Every read and write is an enquiry RPC, so scanner-only
 * members and Mingla staff (D8) get the "no access" state.
 */

import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useRouter, useLocalSearchParams } from "expo-router";
import { useReadingChat } from "../../utils/activeChat";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { color, radius, size, space, type } from "../../constants/designSystem";
import { useAuth } from "../../context/AuthContext";
import { brandEnquiryKeys } from "../../hooks/useBrandEnquiries";
import {
  blockBrandEnquirySender,
  getBrandEnquiryMuted,
  getBrandEnquiryThread,
  type BrandEnquiryThreadMessage,
  replyToBrandEnquiry,
  reportBrandEnquiry,
  setBrandEnquiryMuted,
  setBrandEnquiryStatus,
} from "../../services/brandEnquiriesService";
import { supabase } from "../../services/supabase";
import {
  brandEnquiryContactLine,
  brandEnquiryContextOpen,
  brandEnquiryContextSummary,
  brandEnquiryThreadSubtitle,
  brandEnquiryChannel,
  brandEnquiryStatusPill,
} from "../../utils/brandEnquiryDisplay";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import { KeyValue } from "../ui/KeyValue";
import { useKeyboardHeight } from "../../wrappers/useKeyboardHeight";
import { useBusinessMediaTranslation } from "../../i18n";
import type { HostChatMessageFacts, HostChatRow } from "../hostChat/kit";
import { enquiryChatKit } from "./enquiryChatKit";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Icon } from "../ui/Icon";
import { SafeScreen } from "../ui/SafeScreen";
import { HostShellInsetContext, HostShellTopContext } from "../ui/hostShellContext";
import { Toast } from "../ui/Toast";
import { messagesScreenWebSize } from "./webViewportPin";
import { BrandEnquiryStatusPill } from "./BrandEnquiryListSection";
import { describeUserFacingError } from "../../utils/paidPublishGuards";

export const BRAND_ENQUIRY_REPORT_REASONS: ReadonlyArray<{ key: string; label: string }> = [
  { key: "Spam or scam", label: "Spam or scam" },
  { key: "Abusive or harassing", label: "Abusive or harassing" },
  { key: "Something else", label: "Something else" },
];

type Busy = "reply" | "status" | "mute" | "block" | "report" | null;

/**
 * #4734 — what the chat kit needs to group an enquiry message. The brand
 * team's replies sit on the right (the viewer's side); the guest on the left;
 * a system line ("Marked resolved") is a quiet centred line.
 */
export function enquiryMessageFacts(message: BrandEnquiryThreadMessage): HostChatMessageFacts {
  const fromTeam = message.who === "brand";
  return {
    id: message.id,
    senderKey: message.mine ? "me" : `${message.who}:${message.display}`,
    createdAt: message.at,
    mine: fromTeam,
    kind: message.who === "system" ? "system" : "message",
  };
}

export function BrandEnquiryThreadScreen({ enquiryId }: { enquiryId: string }): React.ReactElement {
  const router = useRouter();
  const kit = enquiryChatKit();
  const { HostChatThread, HostChatComposer, HostChatKeyboardFrame, HostChatBubble, HostChatText } = kit;
  const { t, language } = useBusinessMediaTranslation();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const shellActive = useContext(HostShellInsetContext);
  const shellTop = useContext(HostShellTopContext);
  const { isWideDesktop } = useResponsiveLayout();
  const keyboardHeight = useKeyboardHeight();
  const queryClient = useQueryClient();
  const { user, isAuthReady } = useAuth();
  const userId = user?.id ?? null;
  const [composer, setComposer] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  const [spamRevealed, setSpamRevealed] = useState(false);
  const [blockOpen, setBlockOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [toast, setToast] = useState<{ visible: boolean; kind: "success" | "error"; message: string }>({
    visible: false,
    kind: "success",
    message: "",
  });

  const thread = useQuery({
    queryKey: userId ? brandEnquiryKeys.thread(userId, enquiryId) : (["brandEnquiries", "thread-disabled", enquiryId] as const),
    enabled: isAuthReady === true && userId !== null,
    queryFn: () => getBrandEnquiryThread(enquiryId),
    staleTime: 5_000,
  });
  const enquiry = thread.data?.enquiry ?? null;
  // #4931 — this person's own alerts for this enquiry; null shows no button.
  const muted = useQuery({
    queryKey: userId ? brandEnquiryKeys.muted(userId, enquiryId) : (["brandEnquiries", "muted-disabled", enquiryId] as const),
    enabled: isAuthReady === true && userId !== null,
    queryFn: () => getBrandEnquiryMuted(enquiryId),
    staleTime: 60_000,
  }).data ?? null;
  const conversationId = enquiry?.conversation_id ?? null;
  // #4931 — no banner for the chat on screen; a push may name a message.
  useReadingChat(enquiryId, conversationId);
  const focusParam = useLocalSearchParams<{ focusMessageId?: string }>().focusMessageId;

  const refetchThread = thread.refetch;
  const channelNonce = useRef(`${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
  useEffect(() => {
    if (!conversationId) return;
    const channel = supabase
      .channel(`brand-enquiry:${enquiryId}:${channelNonce.current}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "messages", filter: `conversation_id=eq.${conversationId}` },
        () => { void refetchThread(); },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "brand_enquiries", filter: `conversation_id=eq.${conversationId}` },
        () => { void refetchThread(); },
      )
      .subscribe();
    // An unsubscribe that rejects during socket teardown must not go unhandled.
    return () => { void Promise.resolve(supabase.removeChannel(channel)).catch(() => undefined); };
  }, [conversationId, enquiryId, refetchThread]);

  const settle = useCallback(async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: brandEnquiryKeys.all });
  }, [queryClient]);

  const fail = useCallback((cause: unknown, fallback: string): void => {
    setToast({ visible: true, kind: "error", message: describeUserFacingError(cause, { screen: "brand_enquiry_thread", fallback: fallback }) });
  }, []);

  // #4734 SC-5..7: a link opens in the app, the store or a browser; a failed
  // open says so and the screen stays.
  const openLink = useCallback((url: string): void => {
    void kit.openHostChatLink(url, { push: (path) => router.push(path as never) }).catch(() => {
      setToast({ visible: true, kind: "error", message: t("chat.link_failed") });
    });
  }, [kit, router, t]);

  async function send(): Promise<void> {
    const body = composer.trim();
    if (!body || busy !== null) return;
    setBusy("reply");
    try {
      await replyToBrandEnquiry(enquiryId, body);
      setComposer("");
      await settle();
    } catch (cause) {
      fail(cause, "Your reply wasn't sent. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function toggleResolved(): Promise<void> {
    if (!enquiry || busy !== null) return;
    setBusy("status");
    try {
      const action = enquiry.status === "resolved" ? "reopen" : "resolve";
      await setBrandEnquiryStatus(enquiryId, action);
      setToast({ visible: true, kind: "success", message: action === "resolve" ? "Marked resolved" : "Reopened" });
      await settle();
    } catch (cause) {
      fail(cause, "Couldn't update this enquiry. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function toggleMuted(): Promise<void> {
    if (muted === null || busy !== null) return;
    setBusy("mute");
    try {
      await setBrandEnquiryMuted(enquiryId, !muted);
      setToast({
        visible: true,
        kind: "success",
        message: muted ? "You'll get alerts for this enquiry again." : "Muted. You won't get alerts for this enquiry.",
      });
      await settle();
    } catch (cause) {
      fail(cause, "Couldn't change alerts for this enquiry. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function block(): Promise<void> {
    if (busy !== null) return;
    setBusy("block");
    try {
      await blockBrandEnquirySender(enquiryId);
      setBlockOpen(false);
      setToast({ visible: true, kind: "success", message: "Sender blocked. They can't message this brand again." });
      await settle();
    } catch (cause) {
      fail(cause, "Couldn't block this sender. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function report(reason: string): Promise<void> {
    if (busy !== null) return;
    setBusy("report");
    try {
      await reportBrandEnquiry(enquiryId, reason);
      setReportOpen(false);
      setToast({ visible: true, kind: "success", message: "Reported. Mingla will review this conversation." });
      await settle();
    } catch (cause) {
      fail(cause, "Couldn't report this enquiry. Try again.");
    } finally {
      setBusy(null);
    }
  }

  const contextOpen = useMemo(() => brandEnquiryContextOpen(enquiry?.context), [enquiry?.context]);
  const contextSummary = useMemo(() => brandEnquiryContextSummary(enquiry?.context), [enquiry?.context]);
  const collapsed = Boolean(enquiry?.spam_flag) && !spamRevealed;
  const contactLine = enquiry ? brandEnquiryContactLine(enquiry.guest) : "";
  const threadMessages = thread.data?.messages;
  const rows = useMemo(
    () => (collapsed || !threadMessages ? [] : kit.buildHostChatRows(threadMessages, enquiryMessageFacts, new Date(), language)),
    [collapsed, kit, language, threadMessages],
  );
  const newest = threadMessages && threadMessages.length ? threadMessages[threadMessages.length - 1] : null;

  const renderRow = (row: HostChatRow<BrandEnquiryThreadMessage>): React.ReactElement | null => {
    if (row.type === "day") return <kit.HostChatDayLabel label={row.label} />;
    if (row.type === "system") return <kit.HostChatSystemLine text={row.message.body} />;
    if (row.type !== "message") return null;
    const message = row.message;
    const fromTeam = message.who === "brand";
    const startsGroup = row.position === "solo" || row.position === "first";
    // The guest's name over their group; a teammate's over theirs; never "You".
    const name = startsGroup && !message.mine ? message.display : null;
    return (
      <HostChatBubble
        mine={fromTeam}
        position={row.position}
        name={name}
        time={row.showTime ? kit.chatTimeLabel(message.at, new Date(), language) : null}
        testID={`brand-enquiry-message-${message.id}`}
      >
        <HostChatText text={message.body} onOpenLink={openLink} selectable={Platform.OS === "web"} linkLabel={(url) => t("chat.open_link", { url })} />
      </HostChatBubble>
    );
  };

  return (
    <SafeScreen
      edges={["top"]}
      style={[
        styles.screen,
        // #4931: fills its slot in the desktop shell; on phones the visible
        // height under the shell's brand strip, capped clear of the Privacy &
        // ad choices strip (#4420), so the composer rides the keyboard.
        messagesScreenWebSize(windowHeight, shellActive, shellTop),
      ]}
      testID="brand-enquiry-thread"
    >
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back to Messages" onPress={() => router.back()} style={styles.iconButton}>
          <Icon name="arrowL" size={18} color={color.text1} />
        </Pressable>
        <View style={styles.headerCopy}>
          <View style={styles.titleLine}>
            <Text style={styles.title} numberOfLines={1}>{enquiry?.guest.name ?? "Customer enquiry"}</Text>
            <View style={styles.tag}><Text style={styles.tagText}>Customer enquiry</Text></View>
          </View>
          {enquiry ? (
            <Text style={styles.subtitle} numberOfLines={1}>
              {brandEnquiryThreadSubtitle({
                brandName: enquiry.brand_name,
                source: enquiry.source,
                channelLabel: enquiry.channel_label,
                emailConfirmed: enquiry.guest.email_confirmed === true,
              })}
            </Text>
          ) : null}
        </View>
        {enquiry ? <BrandEnquiryStatusPill status={enquiry.status} /> : null}
      </View>

      {thread.isPending && userId !== null ? (
        <View style={styles.state}><ActivityIndicator color={color.text2} /></View>
      ) : thread.isError || !thread.data || !enquiry ? (
        <View style={styles.state}>
          <Text style={styles.stateText}>
            {describeUserFacingError(thread.error, { screen: "brand_enquiry_thread", fallback: "We couldn't open this enquiry." })}
          </Text>
          <Button label={t("media.retry")} variant="secondary" onPress={() => void thread.refetch()} />
        </View>
      ) : (
        // #4420 kit (messages-enquiry__open, web): desktop is the conversation
        // beside an "Enquiry" summary card; the phone keeps one column.
        <View style={isWideDesktop ? styles.deskBody : styles.fill}>
        <View style={isWideDesktop ? styles.deskMain : styles.fill}>
          {/* #4734: the one Host chat list (inverted: the newest message sits
              on the composer, so the keyboard can never hide it) and the one
              keyboard frame round list and composer together. */}
          <HostChatKeyboardFrame>
            <HostChatThread
              rows={rows}
              renderRow={renderRow}
              status="ready"
              loadingLabel={t("chat.loading_enquiry")}
              retryLabel={t("media.retry")}
              newMessageLabel={t("chat.new_message")}
              loadEarlierLabel={t("chat.load_earlier")}
              onRetry={() => void thread.refetch()}
              newestMessageId={newest?.id ?? null}
              newestIsMine={newest?.mine ?? false}
              testID="brand-enquiry-message-list"
              focusMessageId={typeof focusParam === "string" ? focusParam : null}
              empty={collapsed ? (
                <View style={styles.spamCard} testID="brand-enquiry-spam-collapsed">
                  <View style={styles.contextCopy}>
                    <Text style={styles.contextTitle}>Possible spam</Text>
                    <Text style={styles.contextSummary}>{"Mingla's checks flagged this message. It's hidden until you choose to read it."}</Text>
                  </View>
                  <Button label="Show" variant="secondary" size="sm" onPress={() => setSpamRevealed(true)} accessibilityLabel="Show possible spam" testID="brand-enquiry-spam-show" />
                </View>
              ) : undefined}
              listTop={(
                <View style={styles.listTop}>
                  <View style={styles.contextCard} testID="brand-enquiry-context">
                    <View style={styles.contextCopy}>
                      <Text style={styles.kicker}>About</Text>
                      <Text style={styles.contextTitle} numberOfLines={2}>
                        {enquiry.context?.title?.trim() || enquiry.topic_label}
                      </Text>
                      <Text style={styles.contextSummary} numberOfLines={2}>
                        {[enquiry.context?.title?.trim() ? enquiry.topic_label : null, contextSummary || null].filter(Boolean).join(" · ")}
                      </Text>
                    </View>
                    {contextOpen ? (
                      <Button
                        label={contextOpen.label}
                        variant="secondary"
                        size="sm"
                        onPress={() => router.push(contextOpen.route as never)}
                        accessibilityLabel={contextOpen.label}
                        testID="brand-enquiry-context-open"
                      />
                    ) : null}
                  </View>

                  {contactLine ? (
                    <Text style={styles.contactLine} selectable testID="brand-enquiry-contact">{contactLine}</Text>
                  ) : null}

                  {enquiry.reported ? (
                    <View style={styles.note}><Text style={styles.noteText}>Reported to Mingla. The Mingla team can read this conversation while the report is open.</Text></View>
                  ) : null}
                </View>
              )}
              listBottom={(
                <View style={styles.actionRow}>
                  <Button
                    label={enquiry.status === "resolved" ? "Reopen" : "Mark resolved"}
                    variant="secondary"
                    size="sm"
                    loading={busy === "status"}
                    disabled={busy !== null}
                    onPress={() => void toggleResolved()}
                    testID="brand-enquiry-toggle-resolved"
                  />
                  {muted === null ? null : (
                    <Button
                      label={muted ? "Unmute" : "Mute"}
                      variant="secondary"
                      size="sm"
                      loading={busy === "mute"}
                      disabled={busy !== null}
                      onPress={() => void toggleMuted()}
                      accessibilityLabel={muted ? "Get alerts for this enquiry" : "Mute alerts for this enquiry"}
                      testID="brand-enquiry-mute"
                    />
                  )}
                  <Button label="Block sender" variant="secondary" size="sm" disabled={busy !== null} onPress={() => setBlockOpen(true)} testID="brand-enquiry-block" />
                  <Button
                    label={enquiry.reported ? "Reported" : "Report"}
                    variant="secondary"
                    size="sm"
                    disabled={busy !== null || enquiry.reported}
                    onPress={() => setReportOpen(true)}
                    testID="brand-enquiry-report"
                  />
                </View>
              )}
            />

            {collapsed ? null : (
              <HostChatComposer
                value={composer}
                onChangeText={setComposer}
                placeholder={`Reply as ${enquiry.brand_name}`}
                accessibilityLabel={`Reply as ${enquiry.brand_name}`}
                sendLabel="Send"
                canSend={composer.trim().length > 0 && busy === null}
                sending={busy === "reply"}
                onSend={() => void send()}
                editable={busy !== "reply"}
                maxLength={2000}
                keyboardHeight={keyboardHeight}
                bottomInset={insets.bottom}
                testID="brand-enquiry-composer"
                sendTestID="brand-enquiry-send"
              />
            )}
          </HostChatKeyboardFrame>
        </View>
        {isWideDesktop ? (
          <View style={styles.deskAside} testID="brand-enquiry-summary">
            <Text style={styles.asideTitle}>Enquiry</Text>
            <KeyValue
              items={[
                { key: "from", label: "From", value: enquiry.guest.name },
                { key: "brand", label: "Brand", value: enquiry.brand_name },
                { key: "source", label: "Source", value: brandEnquiryChannel(enquiry.source, enquiry.channel_label) },
                { key: "email", label: "Email", value: enquiry.guest.email_confirmed === true ? "Confirmed" : "Not confirmed yet" },
                { key: "status", label: "Status", value: brandEnquiryStatusPill(enquiry.status).label },
              ]}
            />
          </View>
        ) : null}
        </View>
      )}

      <ConfirmDialog
        visible={blockOpen}
        onClose={() => setBlockOpen(false)}
        onConfirm={() => block()}
        title={`Block ${enquiry?.guest.name ?? "this sender"}?`}
        description={`They won't be able to message ${enquiry?.brand_name ?? "this brand"} again, and this enquiry is marked resolved.`}
        confirmLabel="Block sender"
        destructive
        confirmLoading={busy === "block"}
        testID="brand-enquiry-block-dialog"
      />

      <Modal
        visible={reportOpen}
        onClose={() => setReportOpen(false)}
        testID="brand-enquiry-report-sheet"
      >
        <View style={styles.modalCard}>
          <Text style={styles.modalTitle}>Report this enquiry</Text>
          <Text style={styles.contextSummary}>
            Mingla can read a conversation only while a report is open.
          </Text>
          {BRAND_ENQUIRY_REPORT_REASONS.map((reason) => (
            <Button
              key={reason.key}
              label={reason.label}
              variant="secondary"
              fullWidth
              disabled={busy !== null}
              loading={busy === "report"}
              onPress={() => void report(reason.key)}
              testID={`brand-enquiry-report-${reason.key}`}
            />
          ))}
          <Button
            label="Cancel"
            variant="ghost"
            fullWidth
            onPress={() => setReportOpen(false)}
            disabled={busy === "report"}
          />
        </View>
      </Modal>

      <Toast
        visible={toast.visible}
        kind={toast.kind}
        message={toast.message}
        onDismiss={() => setToast((current) => ({ ...current, visible: false }))}
      />
    </SafeScreen>
  );
}

const styles = StyleSheet.create({
  screen: { backgroundColor: color.canvas },
  header: { flexDirection: "row", alignItems: "center", gap: space[2], paddingHorizontal: space[4], paddingVertical: space[4], borderBottomWidth: 1, borderBottomColor: color.line },
  iconButton: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: color.line, backgroundColor: color.fill.inset },
  headerCopy: { flex: 1, minWidth: 0 },
  titleLine: { flexDirection: "row", alignItems: "center", gap: space[2] },
  title: { flexShrink: 1, color: color.text1, fontSize: 18, fontWeight: "800" },
  tag: { borderRadius: 5, paddingHorizontal: 6, paddingVertical: 2, backgroundColor: color.warningTint, flexShrink: 0 },
  tagText: { color: color.warningText, fontSize: 10, fontWeight: "700", letterSpacing: 0.5, textTransform: "uppercase" },
  subtitle: { color: color.text3, fontSize: 12, marginTop: 2 },
  state: { flex: 1, alignItems: "center", justifyContent: "center", gap: space[4], padding: space[6] },
  stateText: { color: color.text2, textAlign: "center", lineHeight: 20 },
  fill: { flex: 1, minHeight: 0 },
  deskBody: { flex: 1, minHeight: 0, flexDirection: "row", gap: size.gutter, paddingRight: space[4], paddingBottom: space[4] },
  deskMain: { flex: 1, minWidth: 0, minHeight: 0 },
  deskAside: {
    width: 340,
    alignSelf: "flex-start",
    marginTop: space[4],
    padding: space[5],
    gap: space[4],
    borderRadius: radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  asideTitle: { ...type.h2, color: color.text1 },
  listTop: { gap: space[4], paddingBottom: space[4] },
  contextCard: { flexDirection: "row", alignItems: "center", gap: space[4], padding: space[4], borderRadius: radius.lg, borderWidth: 1, borderColor: color.line, backgroundColor: color.fill.inset },
  spamCard: { flexDirection: "row", alignItems: "center", gap: space[4], padding: space[4], borderRadius: radius.lg, borderWidth: 1, borderStyle: "dashed", borderColor: color.warning, backgroundColor: color.warningTint },
  contextCopy: { flex: 1, minWidth: 0, gap: 2 },
  kicker: { color: color.text3, fontSize: 11, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.6 },
  contextTitle: { color: color.text1, fontSize: 15, fontWeight: "700" },
  contextSummary: { color: color.text2, fontSize: 12, lineHeight: 17 },
  contactLine: { color: color.text2, fontSize: 13 },
  note: { padding: space[2], borderRadius: radius.md, backgroundColor: color.fill.tile },
  noteText: { color: color.text2, fontSize: 12 },
  actionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space[2],
    paddingTop: space[4],
  },
  modalCard: { width: "100%", gap: space[2] },
  modalTitle: { color: color.text1, fontSize: 17, fontWeight: "800" },
});
