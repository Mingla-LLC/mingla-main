/**
 * #4764 — confirm "Text invites": preview bubble, count, allowance, consent,
 * Send (or Send on publish for a draft), over-limit split, Text from my phone.
 */
import React, { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "../../../components/ui/Button";
import { Sheet } from "../../../components/ui/Sheet";
import { radius, space } from "../../../constants/designSystem";
import { useHostTheme } from "../../../hooks/useHostTheme";
import { inviteTextAllowanceKey, useInviteTextAllowance } from "../../../hooks/useInviteTextAllowance";
import { InviteSendError, INVITE_TEXT_LIMIT_CODE } from "../../../services/offeringInviteSendService";
import { randomUuid } from "../../../utils/randomId";
import { deriveConfirmSheetState } from "./inviteConfirmModel";
import { trackInviteSend } from "./inviteSendTracker";
import { defaultSendDeps, sendSplitInvites } from "./sendTextInvites";
import {
  CANCEL,
  CONFIRM_TITLE,
  CONSENT_LINE,
  LEFT_AS_NOT_SENT,
  fromMyPhoneText,
  invitePreviewText,
  SEND_FAILED,
  TEXT_THE_REST_FROM_MY_PHONE,
} from "./textEveryoneCopy";
import { canOfferTextFromMyPhone, openTextFromMyPhone } from "./textFromMyPhone";

export type TextInvitesPerson = {
  brandPersonId: string;
  name: string;
  hasPhone: boolean;
  hasEmail: boolean;
  hasAccount: boolean;
  /** optional: only for "Text the rest from my phone". */
  phone?: string;
};

export type TextInvitesConfirmSheetProps = {
  visible: boolean;
  brandId: string;
  brandName: string;
  event: { id: string; name: string; dateLabel: string; isDraft: boolean };
  people: TextInvitesPerson[];
  onClose: () => void;
  /** Draft: called with clientRequestId "" (nothing sent; texts go out on publish). */
  onSent: (r: { clientRequestId: string; textCount: number; otherCount: number }) => void;
};

export function TextInvitesConfirmSheet(props: TextInvitesConfirmSheetProps): React.ReactElement {
  const t = useHostTheme();
  const qc = useQueryClient();
  const allowanceQ = useInviteTextAllowance(props.brandId, props.visible);
  const [emailRest, setEmailRest] = useState(true);
  const [pushRest, setPushRest] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [skipReasons, setSkipReasons] = useState<Record<string, number> | null>(null);
  const [showPhoneList, setShowPhoneList] = useState(false);

  const state = useMemo(
    () =>
      deriveConfirmSheetState({
        people: props.people,
        allowance: allowanceQ.data ?? null,
        isDraft: props.event.isDraft,
        eventName: props.event.name,
        emailRest,
        pushRest,
      }),
    [props.people, allowanceQ.data, props.event.isDraft, props.event.name, emailRest, pushRest],
  );

  const smsBody = invitePreviewText(props.brandName, props.event.name, props.event.dateLabel);
  const phoneBody = fromMyPhoneText(props.brandName, props.event.name, props.event.dateLabel);
  const smsIds = new Set(state.split.sms.ids);
  const restWithPhone = props.people.filter((p) => p.hasPhone && p.phone && !smsIds.has(p.brandPersonId));
  const offerPhone = canOfferTextFromMyPhone({ overLimitCount: state.split.overLimitCount, skipReasonCounts: skipReasons }) && restWithPhone.length > 0;

  const onSend = async (): Promise<void> => {
    if (props.event.isDraft) {
      props.onSent({ clientRequestId: "", textCount: state.split.textCount, otherCount: state.split.otherCount });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await sendSplitInvites(props.event.id, state.split, defaultSendDeps(randomUuid));
      setSkipReasons(r.skipReasonCounts);
      if (r.clientRequestId) trackInviteSend(props.event.id, r.clientRequestId);
      props.onSent({ clientRequestId: r.clientRequestId, textCount: r.textCount, otherCount: r.otherCount });
    } catch (e) {
      if (e instanceof InviteSendError && e.code === INVITE_TEXT_LIMIT_CODE) {
        // Never silent: re-read the allowance; the sheet re-derives the over-limit split.
        await qc.invalidateQueries({ queryKey: inviteTextAllowanceKey(props.brandId) });
        setSkipReasons({ [INVITE_TEXT_LIMIT_CODE]: 1 });
      } else {
        setError(SEND_FAILED);
      }
    } finally {
      setBusy(false);
    }
  };

  const toggleRow = (label: string, on: boolean, set: (v: boolean) => void, testID: string): React.ReactElement => (
    <Pressable
      onPress={() => set(!on)}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: on }}
      style={[s.row, { borderColor: t.line }]}
      testID={testID}
    >
      <Text style={[s.rowText, { color: t.text1 }]}>{label}</Text>
      <Text style={{ color: on ? t.text1 : t.text3 }}>{on ? "✓" : ""}</Text>
    </Pressable>
  );

  return (
    <Sheet visible={props.visible} onClose={props.onClose} snapPoint="full" testID="text-invites-confirm">
      <ScrollView contentContainerStyle={s.body}>
        <Text style={[s.title, { color: t.text1 }]}>{CONFIRM_TITLE}</Text>
        <View style={[s.bubble, { backgroundColor: t.secondaryFill }]}>
          <Text style={[s.bubbleText, { color: t.text1 }]}>{smsBody}</Text>
        </View>
        <Text style={[s.meta, { color: t.text1 }]}>{state.count}</Text>
        {state.allowance ? <Text style={[s.meta, { color: t.text2 }]}>{state.allowance}</Text> : null}
        {state.overLimit ? (
          <View style={s.group} testID="text-invites-over-limit">
            <Text style={[s.meta, { color: t.text1 }]}>{state.overLimit.line}</Text>
            <View style={[s.row, { borderColor: t.line }]}>
              <Text style={[s.rowText, { color: t.text1 }]}>{state.overLimit.textNow}</Text>
            </View>
            {toggleRow(state.overLimit.emailRest, emailRest, setEmailRest, "text-invites-email-rest")}
            {toggleRow(state.overLimit.pushRest, pushRest, setPushRest, "text-invites-push-rest")}
            <Text style={[s.note, { color: t.text2 }]}>{LEFT_AS_NOT_SENT}</Text>
          </View>
        ) : null}
        {state.publishNote ? <Text style={[s.note, { color: t.text2 }]}>{state.publishNote}</Text> : null}
        <Text style={[s.note, { color: t.text2 }]}>{CONSENT_LINE}</Text>
        {error ? <Text style={[s.note, { color: t.errorText }]}>{error}</Text> : null}
        <Button label={state.primaryLabel} onPress={onSend} loading={busy} disabled={busy || allowanceQ.isLoading} fullWidth testID="text-invites-send" />
        <Button label={CANCEL} variant="ghost" onPress={props.onClose} fullWidth testID="text-invites-cancel" />
        {offerPhone ? (
          <Pressable onPress={() => setShowPhoneList((v) => !v)} accessibilityRole="link" accessibilityLabel={TEXT_THE_REST_FROM_MY_PHONE} testID="text-invites-from-my-phone">
            <Text style={[s.link, { color: t.text1 }]}>{TEXT_THE_REST_FROM_MY_PHONE}</Text>
          </Pressable>
        ) : null}
        {offerPhone && showPhoneList
          ? restWithPhone.map((p) => (
              <Pressable key={p.brandPersonId} style={[s.row, { borderColor: t.line }]} onPress={() => void openTextFromMyPhone(p.phone as string, phoneBody)} accessibilityRole="button" accessibilityLabel={`Text ${p.name || p.phone}`}>
                <Text style={[s.rowText, { color: t.text1 }]} numberOfLines={1}>{p.name || p.phone}</Text>
                <Text style={{ color: t.text2 }}>Text</Text>
              </Pressable>
            ))
          : null}
      </ScrollView>
    </Sheet>
  );
}

const s = StyleSheet.create({
  body: { padding: space[5], gap: space[3] },
  title: { fontSize: 20, fontWeight: "600" },
  bubble: { borderRadius: radius.lg, padding: space[3] },
  bubbleText: { fontSize: 15, lineHeight: 21 },
  meta: { fontSize: 15 },
  note: { fontSize: 13, lineHeight: 18 },
  group: { gap: space[2] },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderBottomWidth: StyleSheet.hairlineWidth, minHeight: 48 },
  rowText: { fontSize: 15, flexShrink: 1 },
  link: { fontSize: 15, textAlign: "center", textDecorationLine: "underline", paddingVertical: space[2] },
});

export default TextInvitesConfirmSheet;
