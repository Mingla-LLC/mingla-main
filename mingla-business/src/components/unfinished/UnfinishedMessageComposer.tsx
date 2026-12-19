/**
 * #4928 S4 — Message / Message all, in Blast (design §3 "Message all, in Blast", spec §4.9,
 * SC-F1, SC-F2).
 *
 * Opened by the Blast composer route when its link is `?audience=unfinished:{eventId}` (with
 * `&people={id}` for one person). The audience is locked: "To: Unfinished checkouts · {Event}",
 * with the counts-only quote's chips ("{n} still waiting", "{a} by push", ...). Only the methods
 * somebody on the list can get are offered, each preloaded with its "Finish your booking"
 * template; the host can edit every word, and a method they switch off falls to the next one on
 * the server (push, then email, then SMS). One clientRequestId per compose session is sent on
 * every try, so a retry continues the same send and nobody is messaged twice. Every refusal has
 * its own words; every person not sent to is said on the result.
 *
 * Contact is never read or shown here (D6-B, I-4928-HOST-NO-CONTACT): the quote is counts only.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { radius, space, type } from "../../constants/designSystem";
import { useHostShellTheme, type HostTheme } from "../../hooks/useHostTheme";
import { useSendUnfinishedMessage, useUnfinishedMessageQuote } from "../../hooks/useUnfinishedMessage";
import { newUuid } from "../../lib/secureId";
import {
  FINISH_BOOKING_TEMPLATE,
  finishSmsLength,
  SMS_SINGLE_LIMIT,
} from "../../services/marketing/finishBookingTemplate";
import {
  finishBookingDrafts,
  reachableFor,
  reachableMethods,
  UNFINISHED_METHOD_LABEL,
  UNFINISHED_METHOD_ORDER,
  UNFINISHED_METHOD_UNAVAILABLE,
  UnfinishedMessageError,
  type UnfinishedMessageDrafts,
  type UnfinishedMessageMethod,
  type UnfinishedMessageResult,
  unfinishedMethodsPayload,
} from "../../services/unfinishedMessageService";
import { ScrollView } from "../../wrappers/SmartScrollView";
import { KeyboardAvoidingView } from "../../wrappers/SmartKeyboardAvoidingView";
import { ComposerMethodRow } from "../marketing/ComposerMethodRow";
import { Icon } from "../ui/Icon";
import { Spinner } from "../ui/Spinner";
import { Toast } from "../ui/Toast";
import {
  COMPOSER_HINT,
  composerAudienceLabel,
  composerChips,
  composerLeftOutNote,
  droppedLines,
  quoteErrorMessage,
  sendErrorMessage,
  sentHeadline,
} from "./unfinishedMessageCopy";

export interface UnfinishedMessageComposerProps {
  eventId: string;
  /** One person (the sheet's Message), or null for everyone still waiting. */
  personId: string | null;
  /** The brand's name, for the SMS length count. */
  brandName: string | null;
  onBack: () => void;
}

const ORDER = UNFINISHED_METHOD_ORDER;
const METHOD_WORD = UNFINISHED_METHOD_LABEL;
/** The method tabs as the design names them: Email, SMS, "Push · free" (S4 test P3-4). */
const METHOD_TAB_LABEL = { push: "Push · free" } as const;

export const UnfinishedMessageComposer: React.FC<UnfinishedMessageComposerProps> = ({
  eventId,
  personId,
  brandName,
  onBack,
}) => {
  const theme = useHostShellTheme();
  const styles = useMemo(() => makeStyles(theme), [theme]);
  // ONE id per compose session: every try and every continuation reuses it (a replay).
  const [clientRequestId] = useState<string>(() => newUuid());
  const quote = useUnfinishedMessageQuote(eventId, personId, true);
  const [selected, setSelected] = useState<ReadonlySet<UnfinishedMessageMethod>>(new Set());
  const [active, setActive] = useState<UnfinishedMessageMethod>("email");
  const [drafts, setDrafts] = useState<UnfinishedMessageDrafts>(finishBookingDrafts);
  const [stage, setStage] = useState<"edit" | "review" | "done">("edit");
  const [result, setResult] = useState<UnfinishedMessageResult | null>(null);
  const [toast, setToast] = useState<{ kind: "success" | "error"; message: string } | null>(null);
  const seeded = useRef(false);

  const available = useMemo(() => (quote.data === undefined ? [] : reachableMethods(quote.data)), [quote.data]);
  // Turn on every method somebody can get, once, when the quote first arrives.
  useEffect(() => {
    if (seeded.current || quote.data === undefined) return;
    seeded.current = true;
    setSelected(new Set(available));
    if (available.length > 0) setActive(available[0]);
  }, [available, quote.data]);

  const send = useSendUnfinishedMessage(eventId, (error) => {
    const code = error instanceof UnfinishedMessageError ? error.code : "UNFINISHED_MESSAGE_FAILED";
    const partial = error instanceof UnfinishedMessageError ? error.partial : null;
    setStage("edit");
    setToast({ kind: "error", message: sendErrorMessage(code, partial) });
  });

  const unavailable = useMemo(() => {
    const out: Partial<Record<UnfinishedMessageMethod, string>> = {};
    for (const method of ORDER) if (!available.includes(method)) out[method] = UNFINISHED_METHOD_UNAVAILABLE[method];
    return out;
  }, [available]);

  const toggle = useCallback((method: UnfinishedMessageMethod): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(method)) {
        if (next.size === 1) return prev; // at least one method stays on
        next.delete(method);
      } else {
        next.add(method);
      }
      return next;
    });
  }, []);

  const resetTemplate = useCallback((): void => {
    setDrafts((prev) => ({ ...prev, [active]: finishBookingDrafts()[active] }));
  }, [active]);

  const review = useCallback((): void => {
    const built = unfinishedMethodsPayload(selected, drafts);
    if ("missing" in built) {
      setActive(built.missing);
      setToast({ kind: "error", message: `Add words to the ${METHOD_WORD[built.missing]} message before sending.` });
      return;
    }
    setStage("review");
  }, [drafts, selected]);

  const sendNow = useCallback((): void => {
    const built = unfinishedMethodsPayload(selected, drafts);
    if ("missing" in built) {
      setStage("edit");
      return;
    }
    send.mutate(
      { clientRequestId, eventId, personId, methods: built.methods },
      {
        onSuccess: (r) => {
          setResult(r);
          setStage("done");
        },
      },
    );
  }, [clientRequestId, drafts, eventId, personId, selected, send]);

  const header = (
    <View style={styles.header}>
      <Pressable
        onPress={onBack}
        accessibilityRole="button"
        accessibilityLabel="Back"
        hitSlop={8}
        style={styles.back}
        testID="unfinished-composer-back"
      >
        <Icon name="chevL" size={20} color={theme.text1} />
      </Pressable>
      <Text style={styles.title} numberOfLines={1}>
        New blast
      </Text>
    </View>
  );

  const toastView = (
    <Toast
      visible={toast !== null}
      kind={toast?.kind ?? "success"}
      message={toast?.message ?? ""}
      onDismiss={() => setToast(null)}
    />
  );

  // The result first: a send refreshes the quote, and everyone it reached is no longer
  // reachable (messaged in the last 24 hours), so the quote may now say nobody is left. The
  // result screen must not give way to it (S4 test P1-1).
  if (stage === "done" && result !== null) {
    return (
      <View style={styles.host} testID="unfinished-composer-done">
        {header}
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.resultTitle} testID="unfinished-composer-sent">
            {sentHeadline(result)}
          </Text>
          {droppedLines(result).map((line) => (
            <Text key={line} style={styles.note}>
              {line}
            </Text>
          ))}
          <Pressable
            onPress={onBack}
            accessibilityRole="button"
            accessibilityLabel="Done"
            style={styles.primary}
            testID="unfinished-composer-finish"
          >
            <Text style={styles.primaryText} numberOfLines={1}>
              Done
            </Text>
          </Pressable>
        </ScrollView>
        {toastView}
      </View>
    );
  }

  if (quote.isLoading) {
    return (
      <View style={styles.host} testID="unfinished-composer-loading">
        {header}
        <View style={styles.center}>
          <Spinner size={36} color={theme.spinner} />
        </View>
        {toastView}
      </View>
    );
  }

  if (quote.isError || quote.data === undefined) {
    // The quote is read by the host service (loaded on intent), which marks a rank refusal with
    // the same code the send uses.
    const forbidden = (quote.error as { code?: unknown } | null)?.code === "UNFINISHED_MESSAGE_FORBIDDEN";
    return (
      <View style={styles.host} testID="unfinished-composer-error">
        {header}
        <View style={styles.center}>
          <Text style={styles.centerText}>{quoteErrorMessage(forbidden)}</Text>
          {!forbidden ? (
            <Pressable
              onPress={() => void quote.refetch()}
              accessibilityRole="button"
              accessibilityLabel="Try again"
              style={styles.secondaryButton}
              testID="unfinished-composer-retry"
            >
              <Text style={styles.secondaryButtonText} numberOfLines={1}>
                Try again
              </Text>
            </Pressable>
          ) : null}
        </View>
        {toastView}
      </View>
    );
  }

  const q = quote.data;
  const audienceCard = (
    <View style={styles.audience} testID="unfinished-composer-audience">
      <Text style={styles.audienceKey}>To</Text>
      <Text style={styles.audienceValue} numberOfLines={2} testID="unfinished-composer-to">
        {composerAudienceLabel(q.eventTitle)}
      </Text>
      {q.personName !== null ? (
        <Text style={styles.audienceSub} numberOfLines={1} testID="unfinished-composer-person">
          {q.personName}
        </Text>
      ) : null}
      <View style={styles.chips}>
        {composerChips(q).map((chip) => (
          <View key={chip} style={styles.chip}>
            <Text style={styles.chipText} numberOfLines={1}>
              {chip}
            </Text>
          </View>
        ))}
      </View>
      {composerLeftOutNote(q) !== null ? (
        <Text style={styles.note} testID="unfinished-composer-left-out">
          {composerLeftOutNote(q)}
        </Text>
      ) : null}
    </View>
  );

  if (!q.flagOn || q.reachable === 0) {
    return (
      <View style={styles.host} testID="unfinished-composer-nobody">
        {header}
        <ScrollView contentContainerStyle={styles.content}>
          {audienceCard}
          <Text style={styles.centerText}>
            {!q.flagOn
              ? "Messaging unfinished checkouts is switched off right now."
              : "Nobody waiting can be messaged right now."}
          </Text>
        </ScrollView>
        {/* A refused send (the switch turned off, say) refreshes the quote into this screen: its
            toast must still be said here (S4 test P1-1). */}
        {toastView}
      </View>
    );
  }

  // Only the people the methods left on can reach (a method switched off falls to the next one;
  // a person reachable only by a method that is off is not sent to) — S4 test P2-3.
  const sendCount = reachableFor(q, selected);
  const draft = drafts[active];
  const setField = (field: "title" | "body", value: string): void =>
    setDrafts((d) => ({ ...d, [active]: { ...d[active], [field]: value } }));
  const smsLength = finishSmsLength(drafts.sms.body, brandName ?? "", q.eventTitle ?? "");
  // Email has a subject, push a title; a text is its body only. Limits match the server's.
  const titleLabel = active === "push" ? "Title" : "Subject";
  const bodyLimit = active === "push" ? 240 : active === "sms" ? 320 : 5000;
  const editor = (
    <View style={styles.editor} key={active}>
      {active !== "sms" ? (
        <TextInput
          value={draft.title}
          onChangeText={(value) => setField("title", value)}
          placeholder={titleLabel}
          placeholderTextColor={theme.text3}
          style={styles.subject}
          accessibilityLabel={`${METHOD_WORD[active]} ${titleLabel.toLowerCase()}`}
          maxLength={active === "push" ? 80 : 200}
          testID={`unfinished-composer-${active}-title`}
        />
      ) : null}
      <TextInput
        value={draft.body}
        onChangeText={(value) => setField("body", value)}
        placeholder={active === "sms" ? "Text message" : "Message"}
        placeholderTextColor={theme.text3}
        style={styles.body}
        multiline
        accessibilityLabel={`${METHOD_WORD[active]} message`}
        maxLength={bodyLimit}
        testID={`unfinished-composer-${active}-body`}
      />
      {active === "sms" ? (
        <Text
          style={[styles.note, smsLength > SMS_SINGLE_LIMIT && styles.warn]}
          testID="unfinished-composer-sms-length"
        >
          {`${smsLength}/${SMS_SINGLE_LIMIT} characters with the link and "Reply STOP to opt out."`}
        </Text>
      ) : null}
    </View>
  );

  return (
    <View style={styles.host} testID="unfinished-composer">
      {header}
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {audienceCard}
          <ComposerMethodRow
            selected={selected}
            active={active}
            onSelect={(kind) => setActive(kind)}
            onToggle={(kind) => toggle(kind)}
            unavailable={unavailable}
            labels={METHOD_TAB_LABEL}
          />
          <Pressable
            onPress={resetTemplate}
            accessibilityRole="button"
            accessibilityLabel={`Use the Finish your booking template for ${METHOD_WORD[active]}`}
            style={styles.template}
            testID="unfinished-composer-template"
          >
            <Text style={styles.templateKey}>Template</Text>
            <Text style={styles.templateValue} numberOfLines={1}>
              {`${FINISH_BOOKING_TEMPLATE.name} ›`}
            </Text>
          </Pressable>
          {editor}
          <Text style={styles.note}>{COMPOSER_HINT}</Text>
          {stage === "review" ? (
            <View style={styles.reviewCard} testID="unfinished-composer-review">
              <Text style={styles.reviewText} testID="unfinished-composer-review-text">
                {`Send to ${sendCount} ${sendCount === 1 ? "person" : "people"} by ${ORDER.filter((m) => selected.has(m))
                  .map((m) => METHOD_WORD[m])
                  .join(", ")}?`}
              </Text>
              <Pressable
                onPress={sendNow}
                disabled={send.isPending}
                accessibilityRole="button"
                accessibilityLabel="Send now"
                accessibilityState={{ disabled: send.isPending, busy: send.isPending }}
                style={({ pressed }) => [styles.primary, pressed && styles.pressed, send.isPending && styles.disabled]}
                testID="unfinished-composer-send"
              >
                {send.isPending ? (
                  <Spinner size={24} color={theme.primaryText} />
                ) : (
                  <Text style={styles.primaryText} numberOfLines={1}>
                    Send now
                  </Text>
                )}
              </Pressable>
              <Pressable
                onPress={() => setStage("edit")}
                disabled={send.isPending}
                accessibilityRole="button"
                accessibilityLabel="Keep editing"
                style={styles.secondaryButton}
                testID="unfinished-composer-keep-editing"
              >
                <Text style={styles.secondaryButtonText} numberOfLines={1}>
                  Keep editing
                </Text>
              </Pressable>
            </View>
          ) : null}
        </ScrollView>
        {stage === "edit" ? (
          <View style={styles.sticky}>
            <View style={styles.stickyColumn} testID="unfinished-composer-sticky">
              <Pressable
                onPress={review}
                accessibilityRole="button"
                accessibilityLabel="Review and send"
                style={({ pressed }) => [styles.primary, pressed && styles.pressed]}
                testID="unfinished-composer-review-button"
              >
                <Text style={styles.primaryText} numberOfLines={1}>
                  Review and send
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </KeyboardAvoidingView>
      {toastView}
    </View>
  );
};

/**
 * #4928 polish — one column for every step. The header, the scroll content and the sticky bar's
 * contents share the same max width and left edge on a wide screen, and every action button
 * (Review and send, Send now, Keep editing, Done) shares one width, centred in that column
 * (S4 test P3-4); on a phone they all run full width.
 */
const COLUMN = { maxWidth: 720, width: "100%", alignSelf: "center" } as const;
const ACTION = { alignSelf: "center", maxWidth: 480, width: "100%" } as const;

const makeStyles = (theme: HostTheme) =>
  StyleSheet.create({
    host: { flex: 1, backgroundColor: theme.canvas },
    flex: { flex: 1 },
    header: {
      flexDirection: "row",
      alignItems: "center",
      gap: space[2],
      paddingHorizontal: space[4],
      paddingVertical: space[3],
      ...COLUMN,
    },
    back: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
    title: { ...type.h2, color: theme.text1, flex: 1 },
    center: { flex: 1, alignItems: "center", justifyContent: "center", gap: space[4], padding: space[6] },
    centerText: { ...type.body, color: theme.text2, textAlign: "center" },
    content: { flexGrow: 1, paddingHorizontal: space[4], paddingBottom: space[10], gap: space[4], ...COLUMN },
    audience: {
      padding: space[4],
      gap: space[1],
      borderRadius: radius.lg,
      backgroundColor: theme.field,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.line,
    },
    audienceKey: { ...type.caption, color: theme.text3 },
    audienceValue: { ...type.row, color: theme.text1 },
    audienceSub: { ...type.caption, color: theme.text2 },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: space[2], marginTop: space[2] },
    chip: {
      paddingHorizontal: space[3],
      paddingVertical: space[1],
      borderRadius: radius.full,
      backgroundColor: theme.neutralFill,
    },
    chipText: { ...type.caption, color: theme.neutralText },
    note: { ...type.caption, color: theme.text3 },
    warn: { color: theme.errorText },
    template: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      minHeight: 44,
      paddingHorizontal: space[4],
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.line,
    },
    templateKey: { ...type.caption, color: theme.text3 },
    templateValue: { ...type.body, fontWeight: "600", color: theme.text1, flexShrink: 1 },
    editor: { gap: space[2] },
    subject: {
      minHeight: 44,
      borderRadius: radius.md,
      backgroundColor: theme.field,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.fieldBorder,
      paddingHorizontal: space[3],
      ...type.body,
      color: theme.text1,
    },
    body: {
      minHeight: 160,
      borderRadius: radius.md,
      backgroundColor: theme.field,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.fieldBorder,
      padding: space[3],
      textAlignVertical: "top",
      ...type.body,
      color: theme.text1,
    },
    reviewCard: {
      padding: space[4],
      gap: space[3],
      borderRadius: radius.lg,
      backgroundColor: theme.neutralFill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.line,
    },
    reviewText: { ...type.body, color: theme.text1 },
    resultTitle: { ...type.h2, color: theme.text1 },
    sticky: {
      paddingHorizontal: space[4],
      paddingTop: space[3],
      paddingBottom: space[4],
      backgroundColor: theme.canvas,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.line,
    },
    stickyColumn: { ...COLUMN },
    primary: {
      height: 52,
      borderRadius: radius.full,
      backgroundColor: theme.primaryFill,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: space[5],
      // Centred in the column on a wide screen (S4 test P3-4); full width on a phone.
      ...ACTION,
    },
    primaryText: { ...type.body, fontWeight: "600", color: theme.primaryText },
    secondaryButton: {
      height: 48,
      borderRadius: radius.full,
      borderWidth: 1,
      borderColor: theme.secondaryBorder,
      backgroundColor: theme.secondaryFill,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: space[5],
      // The same width as the primary button beside it, so the Review card's two buttons match.
      ...ACTION,
    },
    secondaryButtonText: { ...type.body, fontWeight: "600", color: theme.secondaryText },
    pressed: { opacity: 0.85 },
    disabled: { opacity: 0.6 },
  });

export default UnfinishedMessageComposer;
