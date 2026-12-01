/**
 * PushComposeCard — #3682 wave 2; #4656 design. The push line of a campaign:
 * the host types straight into a notification-shaped bubble (brand title, the
 * message, the receive reason Mingla adds), so there is no separate preview. Push is free and unlimited;
 * it reaches Mingla accounts only and respects each guest's mute and push
 * switch for this brand.
 */
import React from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { color, composerSheetMinHeight, radius, space, type } from "../../constants/designSystem";

export const PUSH_BODY_MAX = 120;

export type PushAudienceReason = "follower" | "extended" | "book";

/** The line Mingla adds to every campaign push (never host-editable). */
export function pushReasonLine(reason: PushAudienceReason, brandName: string): string {
  if (reason === "extended") return `A friend of yours follows ${brandName}.`;
  if (reason === "book") return `You're on ${brandName}'s guest list.`;
  return `You follow ${brandName}.`;
}

export function pushBodyIssue(body: string): string | null {
  if (body.trim().length === 0) return "Write a short push message.";
  if (body.length > PUSH_BODY_MAX) return `Keep it to ${PUSH_BODY_MAX} characters.`;
  return null;
}

export interface PushComposeCardProps {
  body: string;
  onChangeBody: (next: string) => void;
  brandName: string;
  reason: PushAudienceReason;
  /** Shown instead of the editor note when push cannot reach this audience. */
  unavailableReason?: string | null;
  /** #4273 — "Filled in from your email · edit anytime" / "Edited by you". */
  autoFillLabel?: string | null;
  /** #4273 — the notification's title (the email subject). Absent shows the brand. */
  title?: string | null;
  /**
   * #4541 R4.2 — "+ Form" under the body (a static button that only calls
   * back). Absent: no button.
   */
  onAddForm?: () => void;
}

export function PushPreview({ body, brandName, reason, title, rendered }: {
  title?: string | null;
  body: string;
  brandName: string;
  reason: PushAudienceReason;
  /**
   * #4273 — a push exactly as sent (title and body already rendered, reason
   * line included). Shown as-is; nothing is re-appended.
   */
  rendered?: { title: string; body: string };
}) {
  if (rendered !== undefined) {
    return (
      <View
        style={styles.preview}
        accessible
        accessibilityLabel={`${rendered.title}. ${rendered.body}`}
        testID="push-preview"
      >
        <Text style={styles.previewApp}>MINGLA · now</Text>
        <Text style={styles.previewTitle} numberOfLines={1}>{rendered.title}</Text>
        <Text style={styles.previewBody} numberOfLines={3}>{rendered.body}</Text>
      </View>
    );
  }
  return (
    <View style={styles.preview} accessibilityLabel="Push preview" testID="push-preview">
      <Text style={styles.previewApp}>MINGLA · now</Text>
      <Text style={styles.previewTitle} numberOfLines={1}>{title && title.length > 0 ? title : brandName}</Text>
      <Text style={styles.previewBody} numberOfLines={3}>
        {`${body.trim().length > 0 ? body.trim() : "Your message"} ${pushReasonLine(reason, brandName)}`}
      </Text>
    </View>
  );
}

export const PushComposeCard: React.FC<PushComposeCardProps> = ({
  body,
  onChangeBody,
  brandName,
  reason,
  unavailableReason,
  autoFillLabel,
  title,
  onAddForm,
}) => {
  const remaining = PUSH_BODY_MAX - body.length;
  const shownTitle = title && title.length > 0 ? title : brandName;
  return (
    <View style={styles.host} testID="push-compose-card">
      <View style={styles.headerRow}>
        <Text style={styles.label}>PUSH · FREE</Text>
        {autoFillLabel ? (
          <Text style={styles.autoFill} testID="push-autofill-label" numberOfLines={1}>
            {autoFillLabel}
          </Text>
        ) : null}
      </View>
      {/* #4656 design — the host types straight into the notification, so what
          they write is what guests see. The reason line Mingla adds sits under
          the text, as it will on the phone. */}
      <View style={styles.bubble} testID="push-bubble">
        <View style={styles.appMark} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Text style={styles.appMarkText}>M</Text>
        </View>
        <View style={styles.bubbleText}>
          <View style={styles.bubbleHead}>
            <Text style={styles.bubbleTitle} numberOfLines={1}>{shownTitle}</Text>
            <Text style={styles.bubbleNow}>now</Text>
          </View>
          <TextInput
            value={body}
            onChangeText={onChangeBody}
            placeholder="Doors open at 9. New dates just added."
            placeholderTextColor={color.text3}
            multiline
            maxLength={PUSH_BODY_MAX + 40}
            accessibilityLabel="Push message"
            accessibilityHint={`${remaining} characters left`}
            style={styles.input}
          />
          <Text style={styles.reasonLine} numberOfLines={2}>{pushReasonLine(reason, brandName)}</Text>
        </View>
      </View>
      <View style={styles.footRow}>
        {onAddForm !== undefined ? (
          <Pressable
            onPress={onAddForm}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel="Add a form"
            style={({ pressed }) => [styles.chip, pressed ? styles.chipPressed : null]}
            testID="push-add-form"
          >
            <Text style={styles.chipLabel}>+ Form</Text>
          </Pressable>
        ) : <View />}
        <Text
          style={[styles.counter, remaining < 0 ? styles.counterOver : null]}
          testID="push-counter"
        >
          {remaining < 0 ? `${-remaining} over` : `${remaining} left`}
        </Text>
      </View>
      <Text style={styles.note}>
        {unavailableReason ?? "Mingla accounts only. Muted guests are skipped."}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  host: {
    minHeight: composerSheetMinHeight,
    marginHorizontal: space[4],
    marginTop: space[2],
    padding: space[4],
    gap: space[3],
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  headerRow: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: space[2] },
  label: { ...type.label, color: color.text3 },
  autoFill: { flexShrink: 1, color: color.text2, fontSize: 12, fontWeight: "600" },
  // The notification itself: the app mark, the title, the editable message.
  bubble: {
    flexDirection: "row",
    gap: space[3],
    padding: space[3],
    borderRadius: radius.lg,
    backgroundColor: color.fill.tabOn,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
  },
  appMark: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: color.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  appMarkText: { color: color.textStrong, fontSize: 16, fontWeight: "800" },
  bubbleText: { flex: 1, minWidth: 0, gap: 2 },
  bubbleHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: space[2] },
  bubbleTitle: { flexShrink: 1, color: color.text1, fontSize: 15, fontWeight: "700" },
  bubbleNow: { color: color.text3, fontSize: 13 },
  input: {
    minHeight: 66,
    paddingHorizontal: 0,
    paddingVertical: 0,
    color: color.text1,
    fontSize: 16,
    lineHeight: 22,
    textAlignVertical: "top",
  },
  reasonLine: { color: color.text2, fontSize: 13, lineHeight: 18 },
  footRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[2] },
  chip: {
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: space[3],
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
  },
  chipPressed: { opacity: 0.72 },
  chipLabel: { ...type.btnSm, color: color.text1 },
  counter: { ...type.label, color: color.text3 },
  counterOver: { color: color.warningText },
  note: { color: color.text3, fontSize: 12, lineHeight: 16 },
  // PushPreview (sent views and the phone preview) — unchanged look.
  preview: {
    borderRadius: radius.md,
    padding: space[2],
    backgroundColor: color.fill.pressed,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    gap: 2,
  },
  previewApp: { color: color.text3, fontSize: 11, fontWeight: "700" },
  previewTitle: { color: color.text1, fontSize: 14, fontWeight: "800" },
  previewBody: { color: color.text2, fontSize: 13, lineHeight: 18 },
});
