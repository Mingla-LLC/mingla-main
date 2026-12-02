// orch-strict-grep-allow orch-0892 — horizontal MMS thumbnail row (image list), not keyboard-avoiding scroll; no keyboard insets/listeners
/**
 * SmsComposeCard — META-ORCH-1161 Sub-B.
 *
 * The SMS-channel body of the blast composer: a plain-text input, the truthful
 * SMS reach, and (#4656 design) one counter in plain words ("118 / 160 · 1 text
 * each") instead of the old Encoding / Per recipient box. The per-recipient
 * count still comes from the same estimate (GSM-7 160 vs UCS-2 70 per text);
 * totals and cost are on the Ready to send sheet. Twilio bills authoritatively
 * (Constitution #9).
 *
 * The smsAdapter appends "Reply STOP to opt out." server-side, so the brand
 * doesn't type it; the estimate accounts for it.
 *
 * ORCH-1282 — optional photo attach. #4656 — a number whose country has an
 * MMS price (US, CA) gets the photo inside the text; every other number,
 * Nigeria included, gets the words plus a "See the photo" link. The server
 * decides per recipient and prices it; the composer says so plainly. The
 * parent owns pick + upload; this card only renders the affordance +
 * thumbnail + remove.
 *
 * Accessibility: input + helper text labelled; counter is announced via the
 * field's accessibilityHint; attach + remove controls are labelled buttons.
 */

import React, { useMemo } from "react";
// orch-strict-grep-allow orch-0892 — horizontal MMS thumbnail row (image list), not keyboard-avoiding scroll; no keyboard insets/listeners
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import {
  color,
  composerSheetMinHeight,
  radius,
  scrim,
  space,
  type,
} from "../../constants/designSystem";
import { Icon } from "../ui/Icon";
import { smsBlastBodyWithFollow } from "../../utils/marketing/blastFollow";
import { estimateSmsCost, smsCounterLine } from "../../utils/smsCost";

// ORCH-1289 — Twilio MMS accepts up to 10 media items per message. Kept here as
// the default cap so a caller that omits `maxMedia` still gets the safe limit.
export const MMS_MAX_MEDIA = 10;

/** ORCH-1289 — one attached MMS photo, resolved for display by the parent. */
export interface SmsComposeMediaItem {
  /** Stable key for React + removal. */
  key: string;
  /** Display uri — verified public URL once uploaded, else the local preview. */
  uri: string | null;
  /** True while this item is still uploading (shows a spinner over the thumb). */
  uploading: boolean;
}

export interface SmsComposeCardProps {
  value: string;
  onChangeText: (text: string) => void;
  /** Truthful SMS reach from the audience resolver; null while loading. */
  reachableSms: number | null;
  /** #4273 — what to say when there is no number yet. */
  reachNote?: string;
  /**
   * Brand default currency (ISO 4217). #4656: the card shows no money (cost is on
   * the Ready to send sheet); kept so callers and the ratebook tests stay stable.
   */
  currencyCode: string;
  editable?: boolean;
  includeFollowCta?: boolean;
  onIncludeFollowCtaChange?: (value: boolean) => void;
  brandName?: string | null;
  brandSlug?: string | null;
  // ORCH-1282 / ORCH-1289 — MMS photo attach (additive; SMS-only callers unaffected).
  /** Owning brand id; attach is disabled until a brand is resolved. */
  brandId?: string | null;
  /** ORCH-1289 — every attached photo (verified URL or optimistic local preview). */
  media?: SmsComposeMediaItem[];
  /** ORCH-1289 — safe MMS media cap (Twilio: 10). */
  maxMedia?: number;
  /** True while ANY photo is uploading (drives the zero-state button label). */
  uploading?: boolean;
  /** Parent owns pick + upload (may append several at once). */
  onPickMedia?: () => void;
  /** Parent clears a single attachment by key. */
  onRemoveMedia?: (key: string) => void;
  /** #4273 — "Filled in from your email · edit anytime" / "Edited by you". */
  autoFillLabel?: string | null;
  /** #4273 — sits in a stack with other cards, so it takes its natural height. */
  stacked?: boolean;
  /**
   * #4541 R4.2 — "+ Form" under the body (a static button that only calls
   * back). Absent: no button.
   */
  onAddForm?: () => void;
  /**
   * #4656 — "+ Event" beside "+ Form": the parent opens the event picker and
   * adds the chosen event's link to the text. Absent: no button.
   */
  onAddEvent?: () => void;
  /**
   * #4541 R4.10 — text added after the body at send (a Blast form's
   * " Answer: {link}"), counted at its real length in the estimate.
   */
  appendedText?: string;
}

export const SmsComposeCard: React.FC<SmsComposeCardProps> = ({
  value,
  onChangeText,
  reachableSms,
  reachNote,
  editable = true,
  includeFollowCta = false,
  onIncludeFollowCtaChange,
  brandName = null,
  brandSlug = null,
  brandId = null,
  media = [],
  maxMedia = MMS_MAX_MEDIA,
  uploading = false,
  onPickMedia,
  onRemoveMedia,
  autoFillLabel = null,
  stacked = false,
  onAddForm,
  onAddEvent,
  appendedText = "",
}) => {
  const hasMedia = media.length > 0;
  const bodyForEstimate = useMemo(
    () =>
      smsBlastBodyWithFollow(
        value,
        brandName,
        includeFollowCta ? brandSlug : null,
      ) + appendedText,
    [value, brandName, brandSlug, includeFollowCta, appendedText],
  );
  const estimate = useMemo(
    () => estimateSmsCost(bodyForEstimate, reachableSms ?? 0, undefined, hasMedia),
    [bodyForEstimate, reachableSms, hasMedia],
  );

  const reachLabel = reachableSms === null
    ? reachNote ?? "Loading reach…"
    : `${reachableSms} can get this`;
  const counter = smsCounterLine(estimate);
  const canAddMore = media.length < maxMedia;
  const attachDisabled = brandId === null;
  const followOn = includeFollowCta === true;

  return (
    // #2262 — the SMS card IS the composer sheet with the subject row absent
    // (amendment D-0), so it carries the SAME testID. Without it the geometry
    // suite's SMS assertions resolved to null and its vacuity guard fired —
    // which is how the first harness ended up proving SC-2-Web-D's 285px dead
    // gap against a two-line fake instead of this card.
    <View
      style={[styles.host, stacked ? styles.hostStacked : null]}
      testID={stacked ? "composer-sms-card" : "composer-v2-sheet"}
    >
      <View style={styles.headerRow}>
        <Text style={styles.label}>TEXT MESSAGE</Text>
        <Text style={styles.reach} accessibilityLabel={reachLabel}>
          {reachLabel}
        </Text>
      </View>
      {autoFillLabel ? (
        <Text style={styles.autoFill} testID="sms-autofill-label">{autoFillLabel}</Text>
      ) : null}

      <TextInput
        style={[styles.input, stacked ? styles.inputStacked : null]}
        value={value}
        onChangeText={onChangeText}
        editable={editable}
        multiline
        placeholder="Type your text. Links become trackable Mingla links, and we add “Reply STOP to opt out.” for you."
        placeholderTextColor={color.text3}
        accessibilityLabel="SMS message body"
        accessibilityHint={counter.text}
        textAlignVertical="top"
      />

      {/* #4656 design — one quiet counter replaces the Encoding / Per recipient
          box. Totals and cost stay on the Ready to send sheet. */}
      <Text
        style={[styles.counter, counter.warn ? styles.counterWarn : null]}
        testID="sms-counter"
      >
        {counter.text}
      </Text>

      {/* ORCH-1282 / ORCH-1289 — attached photos (turns the blast into an MMS).
          Each thumbnail prefers the verified public URL once uploaded and shows
          a spinner while it uploads. */}
      {hasMedia ? (
        <View style={styles.mediaSection}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.thumbRow}
          >
            {media.map((item) => (
              <View key={item.key} style={styles.thumbWrap}>
                {item.uri !== null && item.uri.length > 0 ? (
                  <Image
                    source={{ uri: item.uri }}
                    style={styles.thumb}
                    resizeMode="cover"
                    accessibilityLabel="Attached photo"
                  />
                ) : (
                  <View style={styles.thumb} />
                )}
                {item.uploading ? (
                  <View style={styles.thumbOverlay}>
                    <ActivityIndicator size="small" color={color.text1} />
                  </View>
                ) : null}
                <Pressable
                  onPress={() => onRemoveMedia?.(item.key)}
                  accessibilityRole="button"
                  accessibilityLabel="Remove photo"
                  hitSlop={8}
                  style={({ pressed }) => [
                    styles.thumbRemove,
                    pressed ? styles.pressed : null,
                  ]}
                >
                  <Icon name="close" size={14} color={color.textStrong} />
                </Pressable>
              </View>
            ))}
            {canAddMore ? (
              <Pressable
                onPress={onPickMedia}
                disabled={attachDisabled}
                accessibilityRole="button"
                accessibilityLabel="Add another photo"
                accessibilityState={{ disabled: attachDisabled }}
                style={({ pressed }) => [
                  styles.thumbAdd,
                  attachDisabled ? styles.chipDisabled : null,
                  pressed && !attachDisabled ? styles.pressed : null,
                ]}
              >
                <Icon name="upload" size={18} color={color.text1} />
              </Pressable>
            ) : null}
          </ScrollView>
          <Text style={styles.mmsCaption}>
            {media.length}/{maxMedia} photos. US and Canadian numbers get the photo;
            other countries, Nigeria included, get a link to it. Each photo text
            counts as 3 of your monthly texts.
          </Text>
        </View>
      ) : null}

      <View style={styles.rule} />

      {/* #4656 design — one row of chips: + Event, + Form, + Photo, + Follow (the
          Follow link; its full name is the accessibility label). */}
      <View style={styles.chipRow} testID="sms-chip-row">
        {onAddEvent !== undefined ? (
          <Pressable
            onPress={onAddEvent}
            disabled={!editable}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel="Add an event link"
            style={({ pressed }) => [styles.chip, pressed ? styles.pressed : null]}
            testID="sms-add-event"
          >
            <Text style={styles.chipLabel}>+ Event</Text>
          </Pressable>
        ) : null}
        {onAddForm !== undefined ? (
          <Pressable
            onPress={onAddForm}
            disabled={!editable}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel="Add a form"
            style={({ pressed }) => [styles.chip, pressed ? styles.pressed : null]}
            testID="sms-add-form"
          >
            <Text style={styles.chipLabel}>+ Form</Text>
          </Pressable>
        ) : null}
        {!hasMedia && onPickMedia !== undefined ? (
          <Pressable
            onPress={onPickMedia}
            disabled={attachDisabled || uploading}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel="Add photos to this text"
            accessibilityState={{ disabled: attachDisabled || uploading }}
            style={({ pressed }) => [
              styles.chip,
              attachDisabled ? styles.chipDisabled : null,
              pressed && !attachDisabled ? styles.pressed : null,
            ]}
            testID="sms-add-photo"
          >
            {uploading ? <ActivityIndicator size="small" color={color.text2} /> : null}
            <Text style={styles.chipLabel}>{uploading ? "Uploading…" : "+ Photo"}</Text>
          </Pressable>
        ) : null}
        {onIncludeFollowCtaChange !== undefined ? (
          <Pressable
            onPress={() => onIncludeFollowCtaChange(!followOn)}
            disabled={!editable}
            hitSlop={4}
            accessibilityRole="switch"
            accessibilityLabel="Add a Follow link to this text"
            accessibilityHint="Adds a separate Mingla brand link. Off by default to keep the text short."
            accessibilityState={{ checked: followOn, disabled: !editable }}
            style={({ pressed }) => [
              styles.chip,
              followOn ? styles.chipOn : null,
              pressed ? styles.pressed : null,
            ]}
            testID="sms-follow-link"
          >
            <Text style={[styles.chipLabel, followOn ? null : styles.chipLabelQuiet]}>
              {followOn ? "✓ Follow" : "+ Follow"}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  /**
   * #2262 — the SMS card is the SAME SHEET as the email composer, with the
   * subject row absent (SMS has no subject). One `composerSheetMinHeight` (240)
   * across both channels, deliberately: a second SMS-specific floor would be
   * the same defect class that `PHONE_WEB_BODY_MIN_PX` vs `Math.max(120, ...)`
   * already was — two numbers for one idea. Because the subject row is absent
   * here, SMS simply gets MORE body out of the same floor.
   */
  host: {
    flex: 1,
    minHeight: composerSheetMinHeight,
    marginHorizontal: space[4],
    marginTop: space[2],
    padding: space[4],
    gap: space[2],
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
    overflow: "hidden",
  },
  // Sized by its content: a zero basis clipped the chip row off the bottom.
  hostStacked: { flexGrow: 0, flexShrink: 0, flexBasis: "auto", minHeight: composerSheetMinHeight },
  autoFill: { color: color.text1, fontSize: 11, fontWeight: "700" },
  /**
   * #4656 design — the heading never shrinks; the reach note takes the width
   * left, keeps a 12 px gap and wraps right-aligned. Without these the long
   * "Pick who gets this to see reach" ran straight into "TEXT MESSAGE" on a
   * narrow Android phone ("TEXT MESSAGEPick who…").
   */
  headerRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: space[3],
  },
  label: {
    ...type.label,
    color: color.text3,
    flexShrink: 0,
  },
  reach: {
    ...type.small,
    color: color.text2,
    flexShrink: 1,
    minWidth: 0,
    textAlign: "right",
  },
  /**
   * #2262 — the body claims the space the sheet has left rather than declaring
   * a `minHeight: 140` of its own inside a second bordered box. The sheet owns
   * the one visible boundary; `minHeight: 0` is the axis-scoped bound
   * I-AXIS-SCOPED-FLEX requires on the flexed axis.
   */
  input: {
    ...type.body,
    color: color.text1,
    flex: 1,
    minHeight: 0,
    paddingHorizontal: 0,
    paddingVertical: space[1],
  },
  inputStacked: { flex: 0, minHeight: 96 },
  // ORCH-1289 — horizontal thumbnail row for multi-photo MMS.
  mediaSection: {
    gap: space[1],
  },
  thumbRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingVertical: space[1],
  },
  thumbWrap: {
    width: 64,
    height: 64,
  },
  thumb: {
    width: 64,
    height: 64,
    borderRadius: radius.sm,
    backgroundColor: color.fill.tile,
  },
  thumbOverlay: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: scrim.modal,
  },
  thumbRemove: {
    position: "absolute",
    top: -6,
    right: -6,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: scrim.modal,
  },
  thumbAdd: {
    width: 64,
    height: 64,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: {
    opacity: 0.7,
  },
  // #4656 design — the counter, the rule and the chip row.
  counter: { ...type.label, color: color.text3, alignSelf: "flex-end" },
  counterWarn: { color: color.warningText },
  rule: { height: StyleSheet.hairlineWidth, backgroundColor: color.line },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  chip: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    // 10, not space[3]: four chips fit one row on a 393-402pt phone.
    paddingHorizontal: 10,
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
  },
  chipOn: { borderColor: color.lineStrong, backgroundColor: color.fill.tabOn },
  chipDisabled: { opacity: 0.5 },
  chipLabel: { ...type.btnSm, color: color.text1 },
  chipLabelQuiet: { color: color.text2 },
  mmsCaption: {
    ...type.label,
    color: color.text3,
  },
});
