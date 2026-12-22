/**
 * ComposerReviewSheet — modal review of audience + preview thumbnail +
 * schedule time before tapping the final Schedule / Send now button.
 *
 * Renders INSIDE the parent composer Sheet (props-controlled visibility).
 */

import React from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { Sheet } from "../ui/Sheet";
import { color, radius, space, type } from "../../constants/designSystem";
import { formatSmsSendWindows } from "../../utils/marketing/smsSendWindow";
import type { PacedReviewBlock } from "../../features/marketing/deliverabilityComposerCopy";
import { LazyPacedSendReviewBlock as PacedSendReviewBlock } from "./deliverability/LazyDeliverability";

export interface ComposerReviewSheetProps {
  visible: boolean;
  /** #4969: fires once the sheet has really gone (the next window may then open). */
  onDismissed?: () => void;
  audienceName: string | null;
  recipientCount: number | null;
  subject: string;
  scheduledLabel: string;
  isSendNow: boolean;
  submitting: boolean;
  dismissDisabled?: boolean;
  onBack: () => void;
  onClose: () => void;
  onConfirm: () => void;
  /**
   * ORCH-1270 F-1 — SMS timing info note (all additive + optional; email and
   * every existing caller are unaffected). When `isSendNow && smsInfoNote`, an
   * always-on INFORMATIONAL note ("How SMS timing works") + a "Schedule for …"
   * secondary CTA render above the actions row. It is NOT a warning — it simply
   * explains that off-hours recipients are held and auto-sent in their next
   * morning window (nothing is lost). "Send now" stays primary (RC-1 defers
   * safely). Undefined ⇒ nothing changes.
   */
  smsInfoNote?: boolean;
  nextWindowLabel?: string;
  onScheduleForNextWindow?: () => void;
  /**
   * ORCH-1281 — channel-aware review row (all additive + optional; email and
   * every existing caller are unaffected). When `channelKind === "sms"` the
   * SUBJECT section is replaced with a MESSAGE section showing `messagePreview`
   * (the SMS wire body, first ~140 chars) and, when `hasMedia`, a "+ 1 photo
   * (MMS)" caption. Undefined / "email" ⇒ the existing SUBJECT section renders
   * verbatim.
   */
  channelKind?: "email" | "sms" | "push";
  messagePreview?: string;
  /** #4273 — the push line when push goes out alongside another method. */
  extraPushPreview?: string | null;
  hasMedia?: boolean;
  estimatedCostLabel?: string;
  selectedCount?: number;
  suppressedCount?: number;
  unavailableCount?: number;
  quoteExpiresAt?: string;
  audienceReason?: string;
  staleWarning?: boolean;
  disabledReason?: string | null;
  onRetryPreview?: () => void;
  retryDisabled?: boolean;
  staleDetail?: string;
  /** #3682 Wave 2.7 — remaining monthly allowance line (additive). */
  allowanceLabel?: string;
  /**
   * #3682 Wave 2.7 — 4th blast in a rolling week. When true, the primary CTA
   * becomes "Send anyway" until acknowledged; "Not now" dismisses via onBack.
   */
  weekBlastWarning?: boolean;
  /**
   * #4273 — every method this campaign goes out on (replaces "ALSO SENDING
   * BY"). Each row shows the server's reach, cost and monthly allowance for that
   * method; push is free. Absent on a plain buyer-list send, which has no quote.
   */
  sendingBy?: ReadonlyArray<ReviewChannelRow>;
  /** #4273 — each picked group, from the server's totals. */
  audienceGroups?: ReadonlyArray<{ key: string; name: string; detail: string }>;
  /**
   * #4273 — how many of the skipped can't be texted because Mingla can't text
   * their country yet (already worded). Absent when nobody was.
   */
  unpricedNote?: string;
  /**
   * #4962 — "Big send, sent gradually". Present only when the server's estimate
   * says this send will not fit today's room; absent for every small send, which
   * looks exactly as before.
   */
  pacedBlock?: PacedReviewBlock | null;
}

export interface ReviewChannelRow {
  key: string;
  label: string;
  reachLabel: string;
  costLabel: string;
  allowanceLabel?: string;
  error?: string | null;
  /** #4273 — a plain line under the method (e.g. texts skipped by country). */
  note?: string;
  /** #4273 P2-a — refresh this method's failed preview. */
  onRetry?: () => void;
}

export const ComposerReviewSheet: React.FC<ComposerReviewSheetProps> = ({
  visible,
  onDismissed,
  audienceName,
  recipientCount,
  subject,
  scheduledLabel,
  isSendNow,
  submitting,
  dismissDisabled = false,
  onBack,
  onClose,
  onConfirm,
  smsInfoNote,
  nextWindowLabel,
  onScheduleForNextWindow,
  channelKind,
  messagePreview,
  extraPushPreview,
  hasMedia,
  estimatedCostLabel,
  selectedCount,
  suppressedCount,
  unavailableCount,
  quoteExpiresAt,
  audienceReason,
  staleWarning,
  disabledReason,
  onRetryPreview,
  retryDisabled,
  staleDetail,
  allowanceLabel,
  weekBlastWarning,
  sendingBy,
  audienceGroups,
  unpricedNote,
  pacedBlock = null,
}) => {
  const showWeekWarning = weekBlastWarning === true;
  const ctaLabel = isSendNow ? "Send now" : "Schedule";
  const primaryLabel = showWeekWarning ? "Send anyway" : ctaLabel;
  const handleClose = dismissDisabled ? () => {} : onClose;
  // ORCH-1270 F-1 — always show the SMS timing info note on an SMS Send-now
  // review. Informational (not a warning): it tells the operator that off-hours
  // recipients are held and auto-sent in their next window, nothing is lost.
  const showSmsInfoNote = isSendNow && smsInfoNote === true;
  const scheduleForLabel = `Schedule for ${nextWindowLabel ?? ""}`.trim();
  return (
    <Sheet
      visible={visible}
      onClose={handleClose}
      onDismissed={onDismissed}
      dismissOnScrimTap={!dismissDisabled}
      snapPoint="half"
    >
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <Text style={styles.title}>Ready to send</Text>
        <Text style={styles.subtitle}>
          {selectedCount !== undefined
            ? "The price and reach below are locked to this preview. Nothing sends until you tap Send now."
            : "Review the details below. Mingla auto-skips suppressed contacts."}
        </Text>
        <View
          style={[
            styles.section,
            Platform.OS === "android" ? styles.sectionAndroid : null,
          ]}
        >
          <Text style={styles.label}>AUDIENCE</Text>
          <Text style={styles.value}>{audienceName ?? "—"}</Text>
          {audienceReason !== undefined ? (
            <Text style={styles.metaText}>{audienceReason}</Text>
          ) : null}
          {audienceGroups !== undefined && audienceGroups.length > 0 ? (
            <Text style={styles.metaText} testID="composer-review-audience-groups">
              {audienceGroups.map((group) => `${group.name} · ${group.detail}`).join("  |  ")}
            </Text>
          ) : null}
          {recipientCount !== null && selectedCount === undefined ? (
            <Text style={styles.metaText}>
              {/* #4962 D5 — the method, never "reachable". */}
              {recipientCount} {recipientCount === 1 ? "person" : "people"}{" "}
              {channelKind === "sms" ? "by text" : channelKind === "push" ? "on the app" : "by email"}
            </Text>
          ) : null}
          {estimatedCostLabel !== undefined && selectedCount === undefined ? (
            <Text style={styles.metaText}>{estimatedCostLabel}</Text>
          ) : null}
          {selectedCount !== undefined ? (
            <View style={styles.metricGrid}>
              <View style={styles.metricCard}>
                <Text style={styles.metricLabel}>SELECTED POOL</Text>
                <Text style={styles.metricValue}>{selectedCount}</Text>
              </View>
              <View style={styles.metricCard}>
                {/* #4962 D5 — the method's count, never "reachable". */}
                <Text style={styles.metricLabel}>
                  {channelKind === "sms" ? "BY TEXT" : channelKind === "push" ? "ON THE APP" : "BY EMAIL"}
                </Text>
                <Text style={styles.metricValue}>{recipientCount ?? "—"}</Text>
              </View>
              <View style={styles.metricCard}>
                <Text style={styles.metricLabel}>SKIPPED</Text>
                <Text style={styles.metricValue}>
                  {(suppressedCount ?? 0) + (unavailableCount ?? 0)}
                </Text>
              </View>
              <View style={styles.metricCard}>
                <Text style={styles.metricLabel}>ESTIMATED COST</Text>
                <Text style={styles.metricCost} numberOfLines={2}>
                  {estimatedCostLabel ?? "Not metered"}
                </Text>
              </View>
            </View>
          ) : null}
          {quoteExpiresAt !== undefined ? (
            <Text style={styles.metaText}>
              Preview refreshed just now · Valid for 5 minutes
            </Text>
          ) : null}
          {allowanceLabel !== undefined ? (
            <Text style={styles.metaText} testID="composer-review-allowance">
              {allowanceLabel}
            </Text>
          ) : null}
          {unpricedNote !== undefined ? (
            <Text style={styles.metaText} testID="composer-review-unpriced">
              {unpricedNote}
            </Text>
          ) : null}
          {selectedCount !== undefined ? (
            <Text style={styles.billingNote}>
              Suppressed and unavailable people are skipped automatically. You are charged only for people who get it.
            </Text>
          ) : null}
          {showWeekWarning ? (
            <Text
              accessibilityRole="alert"
              accessibilityLiveRegion="assertive"
              style={styles.warningText}
              testID="composer-review-week-warning"
            >
              {"You've sent 3 blasts in the last 7 days. Sending again can feel like too much to guests. Send anyway, or not now."}
            </Text>
          ) : null}
          {staleWarning === true ? (
            <Text
              accessibilityRole="alert"
              accessibilityLiveRegion="assertive"
              style={styles.errorText}
            >
              {staleDetail ?? "The audience or cost changed."} Review this
              refreshed preview, then confirm again.
            </Text>
          ) : null}
          {disabledReason ? (
            <Text style={styles.errorText}>{disabledReason}</Text>
          ) : null}
          {disabledReason && onRetryPreview ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Refresh preview"
              accessibilityState={{ disabled: retryDisabled === true }}
              disabled={retryDisabled === true}
              onPress={onRetryPreview}
            >
              <Text style={styles.scheduleForBtnLabel}>Refresh preview</Text>
            </Pressable>
          ) : null}
        </View>
        {sendingBy !== undefined && sendingBy.length > 0 ? (
          <View style={styles.section} testID="composer-review-sending-by">
            <Text style={styles.label}>SENDING BY</Text>
            {sendingBy.map((row) => (
              <View key={row.key} style={styles.channelRow}>
                <Text style={styles.value}>{row.label}</Text>
                <Text style={styles.metaText}>{`${row.reachLabel} · ${row.costLabel}`}</Text>
                {row.allowanceLabel !== undefined ? (
                  <Text style={styles.metaText}>{row.allowanceLabel}</Text>
                ) : null}
                {row.note !== undefined ? (
                  <Text style={styles.metaText} testID={`composer-review-note-${row.key}`}>{row.note}</Text>
                ) : null}
                {row.error ? <Text style={styles.errorText}>{row.error}</Text> : null}
                {row.error && row.onRetry !== undefined ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Refresh ${row.label} preview`}
                    disabled={submitting}
                    accessibilityState={{ disabled: submitting }}
                    onPress={row.onRetry}
                    testID={`composer-review-retry-${row.key}`}
                  >
                    <Text style={styles.scheduleForBtnLabel}>Refresh preview</Text>
                  </Pressable>
                ) : null}
              </View>
            ))}
            {sendingBy.length > 1 ? (
              <Text style={styles.metaText}>
                One campaign: it counts once toward your weekly blasts.
              </Text>
            ) : null}
          </View>
        ) : null}
        {channelKind === "push" ? (
          <View style={styles.section}>
            <Text style={styles.label}>PUSH MESSAGE</Text>
            <Text style={styles.value} numberOfLines={4}>
              {messagePreview !== undefined && messagePreview.length > 0
                ? messagePreview
                : "(no message)"}
            </Text>
          </View>
        ) : channelKind === "sms" ? (
          // ORCH-1281 — SMS has no subject line; show the actual message (wire
          // body incl. STOP footer) + an MMS-photo caption when attached.
          <View style={styles.section}>
            <Text style={styles.label}>MESSAGE</Text>
            <Text style={styles.value} numberOfLines={4}>
              {messagePreview !== undefined && messagePreview.length > 0
                ? messagePreview
                : "(no message)"}
            </Text>
            {hasMedia === true ? (
              <Text style={styles.metaText}>+ 1 photo (MMS)</Text>
            ) : null}
          </View>
        ) : (
          <View style={styles.section}>
            <Text style={styles.label}>SUBJECT</Text>
            <Text style={styles.value} numberOfLines={2}>
              {subject.length > 0 ? subject : "(no subject)"}
            </Text>
          </View>
        )}
        {extraPushPreview ? (
          <View style={styles.section}>
            <Text style={styles.label}>PUSH MESSAGE</Text>
            <Text style={styles.value} numberOfLines={4}>{extraPushPreview}</Text>
          </View>
        ) : null}
        <View style={styles.section}>
          <Text style={styles.label}>
            {isSendNow ? "DELIVERY" : "SCHEDULED FOR"}
          </Text>
          <Text style={styles.value}>
            {isSendNow && pacedBlock !== null ? pacedBlock.deliveryLabel : scheduledLabel}
          </Text>
        </View>
        {pacedBlock !== null ? <PacedSendReviewBlock block={pacedBlock} /> : null}
        {showSmsInfoNote ? (
          <View style={styles.infoSection}>
            <Text style={styles.infoTitle}>How SMS timing works</Text>
            <Text style={styles.infoBody}>
              {
                `Texts only send during each recipient's local hours (${formatSmsSendWindows()}). Anyone outside that window right now is automatically held and sent in their next morning window — nothing is lost. You can also schedule the whole blast for `
              }
              {nextWindowLabel ?? ""}
              {"."}
            </Text>
            {onScheduleForNextWindow !== undefined ? (
              <Pressable
                onPress={onScheduleForNextWindow}
                disabled={submitting}
                accessibilityRole="button"
                accessibilityLabel={scheduleForLabel}
                style={({ pressed }) => [
                  styles.scheduleForBtn,
                  pressed && !submitting ? styles.ghostBtnPressed : null,
                ]}
              >
                <Text style={styles.scheduleForBtnLabel}>
                  {scheduleForLabel}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        <View style={styles.actionsRow}>
          <Pressable
            onPress={onBack}
            disabled={submitting}
            accessibilityRole="button"
            accessibilityLabel={showWeekWarning ? "Not now" : "Back"}
            testID={showWeekWarning ? "composer-review-not-now" : undefined}
            style={({ pressed }) => [
              styles.ghostBtn,
              pressed ? styles.ghostBtnPressed : null,
            ]}
          >
            <Text style={styles.ghostBtnLabel}>
              {showWeekWarning ? "Not now" : "Back"}
            </Text>
          </Pressable>
          <Pressable
            onPress={onConfirm}
            disabled={submitting || disabledReason != null}
            accessibilityRole="button"
            accessibilityLabel={
              showWeekWarning
                ? "Send anyway"
                : staleWarning
                  ? `Confirm updated ${isSendNow ? "send" : "schedule"}`
                  : primaryLabel
            }
            accessibilityState={{
              disabled: submitting || disabledReason != null,
            }}
            testID="composer-review-primary"
            style={({ pressed }) => [
              styles.primaryBtn,
              pressed && !submitting && disabledReason == null
                ? styles.primaryBtnPressed
                : null,
              submitting || disabledReason != null
                ? styles.primaryBtnDisabled
                : null,
            ]}
          >
            <Text style={styles.primaryBtnLabel}>
              {submitting
                ? "Working…"
                : showWeekWarning
                  ? "Send anyway"
                  : staleWarning
                    ? `Confirm updated ${isSendNow ? "send" : "schedule"}`
                    : primaryLabel}
            </Text>
          </Pressable>
        </View>
      </ScrollView>
    </Sheet>
  );
};

const styles = StyleSheet.create({
  channelRow: { gap: 2, paddingTop: space[1] },
  scrollContent: {
    padding: space[4],
    gap: space[4],
    paddingBottom: space[7],
  },
  title: {
    ...type.h1,
    color: color.text1,
  },
  subtitle: {
    ...type.small,
    color: color.text2,
  },
  section: {
    gap: 4,
    paddingVertical: space[2],
    paddingHorizontal: space[4],
    borderRadius: radius.lg,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  sectionAndroid: {
    borderColor: color.lineStrong,
    backgroundColor: color.card,
  },
  label: {
    ...type.label,
    color: color.text3,
  },
  value: {
    ...type.body,
    color: color.text1,
    fontWeight: "500",
  },
  metaText: {
    ...type.small,
    color: color.text2,
  },
  metricGrid: {
    gap: space[2],
    paddingTop: space[2],
  },
  metricCard: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[4],
    padding: space[2],
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: Platform.OS === "android" ? color.card : color.fill.inset,
  },
  metricLabel: { ...type.label, color: color.text3 },
  metricValue: { ...type.h1, color: color.text1 },
  metricCost: {
    ...type.small,
    color: color.text1,
    fontWeight: "700",
    flexShrink: 1,
    textAlign: "right",
  },
  billingNote: { ...type.small, color: color.text2, paddingTop: space[2] },
  errorText: { ...type.small, color: color.errorText, fontWeight: "600" },
  warningText: { ...type.small, color: color.warningText, fontWeight: "600" },
  // ORCH-1270 F-1 — neutral SMS-timing INFO note (not a warning). Reuses the
  // plain section container shape + neutral border (no accent, no new tokens)
  // so it reads as a helpful heads-up, not an error.
  infoSection: {
    gap: space[2],
    paddingVertical: space[2],
    paddingHorizontal: space[4],
    borderRadius: radius.lg,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  infoTitle: {
    ...type.small,
    color: color.text1,
    fontWeight: "700",
  },
  infoBody: {
    ...type.small,
    color: color.text2,
  },
  scheduleForBtn: {
    minHeight: 44,
    paddingHorizontal: space[4],
    borderRadius: radius.full,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.inset,
    alignItems: "center",
    justifyContent: "center",
  },
  scheduleForBtnLabel: {
    ...type.small,
    fontWeight: "600",
    color: color.text1,
  },
  actionsRow: {
    flexDirection: "row",
    gap: space[2],
    marginTop: space[2],
  },
  ghostBtn: {
    minHeight: 48,
    paddingHorizontal: space[4],
    borderRadius: radius.full,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
    alignItems: "center",
    justifyContent: "center",
  },
  ghostBtnPressed: {
    opacity: 0.85,
  },
  ghostBtnLabel: {
    ...type.small,
    fontWeight: "600",
    color: color.text1,
  },
  primaryBtn: {
    flex: 1,
    minHeight: 48,
    paddingHorizontal: space[4],
    borderRadius: radius.full,
    // #4420: the one primary of the view is Paper with ink text.
    backgroundColor: color.paper,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryBtnPressed: {
    opacity: 0.85,
  },
  primaryBtnDisabled: {
    opacity: 0.6,
  },
  primaryBtnLabel: {
    ...type.body,
    color: color.ink,
    fontWeight: "600",
  },
});
