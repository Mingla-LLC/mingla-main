/**
 * RsvpGoingConfirmDialog — ORCH-1163 [rsvp-shared-body] · FLOW A (§G).
 *
 * The shared, shell-agnostic Going-confirmation dialog. Tapping "Going" on the
 * public RSVP page (inline box OR floating dock) opens THIS centered overlay
 * before the write commits; "Confirm I'm going" runs onSubmit, "Cancel" dismisses.
 * Maybe / Not-going DO NOT open this dialog (they record directly).
 *
 * Package-isolated (I-MOR-0827-PACKAGE-ISOLATION): built over React-Native's native
 * <Modal> (works on react-native-web AND native RN), themed via ThemePalette ONLY —
 * NO designSystem import, NO app-src import. testID: orch-1163-rsvp-going-confirm-dialog.
 */

import React from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { boldFontFamily, type ThemePalette } from "./themePalette";
import { ThemeAccentGradientLayer } from "./ThemeAccentFill";
import { type ResolvedTheme } from "./designTokens";
import { accentFill, themeFontFace } from "./themeAccentStyle";

export interface RsvpGoingConfirmDialogProps {
  visible: boolean;
  palette: ThemePalette;
  theme: ResolvedTheme;
  brandDisplayName: string;
  eventName: string;
  dateLine: string;
  plusGuests: Array<{ name: string }>;
  /**
   * issue #4508 1.7 — one row per person brought: name or number, with
   * "Gets a text and a pass". Present ⇒ replaces the one-line "Bringing" text.
   */
  guestRows?: Array<{ key: string; label: string; line: string }>;
  submitting: boolean;
  errorText: string | null;
  /** issue #4508 — why the last confirm failed (see rsvpConfirmRecovery). */
  errorCode?: string | null;
  signedOut?: boolean;
  onJustMine?: () => void;
  onShareEvent?: () => void;
  /**
   * #3380 — optional fields the guest must fill before confirming (a signed-in
   * guest whose account has no phone). Rendered between the summary and the
   * error line. Absent ⇒ the dialog is unchanged.
   */
  contactSlot?: React.ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}

export const RSVP_CONFIRM_RECOVERY_COPY = {
  guest_limit:
    "We can't add more people from here today. Send yours now, then share the event with your friends.",
  offline: "We couldn't reach Mingla. Check your connection and try again.",
} as const;

/**
 * issue #4508 — a failure with its own words and way out: "guest_limit" (too
 * many people added today: send just mine, or share the event) or "offline"
 * (try again; nothing typed is lost). Null ⇒ `errorText` and Confirm.
 */
export const rsvpConfirmRecovery = (
  code: string | null,
  signedOutWithGuests: boolean,
): keyof typeof RSVP_CONFIRM_RECOVERY_COPY | null =>
  code === null
    ? null
    : code.includes("Failed to send a request")
      ? "offline"
      : signedOutWithGuests && code.includes("rsvp_guest_daily_cap")
        ? "guest_limit"
        : null;

export const RsvpGoingConfirmDialog: React.FC<RsvpGoingConfirmDialogProps> = ({
  visible,
  palette,
  theme,
  brandDisplayName,
  eventName,
  dateLine,
  plusGuests,
  guestRows,
  submitting,
  errorText: plainError,
  errorCode = null,
  signedOut = false,
  onJustMine,
  onShareEvent,
  contactSlot = null,
  onConfirm,
  onCancel,
}) => {
  const boldFamily = boldFontFamily(theme);
  const boldFace = themeFontFace(boldFamily);
  const recovery = rsvpConfirmRecovery(errorCode, signedOut && plusGuests.length > 0);
  const guestLimit = recovery === "guest_limit" && onJustMine !== undefined;
  const errorText =
    recovery !== null ? RSVP_CONFIRM_RECOVERY_COPY[recovery] : plainError;
  const confirmLabel = guestLimit
    ? "Send just mine"
    : recovery === "offline"
      ? "Try again"
      : "Confirm I'm going";
  const bringingLine =
    guestRows === undefined && plusGuests.length > 0
      ? `Bringing ${plusGuests.length}: ${plusGuests
          .map((g) => g.name)
          .filter((n) => n.trim().length > 0)
          .join(", ")}.`
      : null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onCancel}
      accessibilityViewIsModal
    >
      <Pressable
        style={styles.scrim}
        onPress={submitting ? undefined : onCancel}
        accessibilityLabel="Dismiss"
      >
        <Pressable
          style={[
            styles.card,
            { backgroundColor: palette.page, borderColor: palette.panelBorder },
          ]}
          onPress={() => undefined}
          testID="orch-1163-rsvp-going-confirm-dialog"
        >
          <Text style={[styles.title, { color: palette.primaryText, ...boldFace }]}>
            Confirm your RSVP
          </Text>
          <Text style={[styles.body, { color: palette.secondaryText }]}>
            You're telling {brandDisplayName} you're going to {eventName} on {dateLine}.
          </Text>
          {bringingLine !== null ? (
            <Text style={[styles.body, { color: palette.secondaryText }]}>
              {bringingLine}
            </Text>
          ) : null}

          {guestRows !== undefined && guestRows.length > 0 ? (
            <View
              style={[styles.guestRows, { borderColor: palette.panelBorder }]}
              testID="issue-4508-rsvp-confirm-guests"
            >
              {guestRows.map((row) => (
                <View key={row.key} style={styles.guestRow}>
                  <Text
                    style={[styles.guestLabel, { color: palette.primaryText, ...boldFace }]}
                    numberOfLines={1}
                  >
                    {row.label}
                  </Text>
                  <Text style={[styles.guestLine, { color: palette.secondaryText }]}>
                    {row.line}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}

          {contactSlot}

          {errorText !== null && errorText.length > 0 ? (
            <Text
              style={styles.errorText}
              accessibilityLiveRegion="assertive"
              testID="orch-1163-rsvp-going-confirm-error"
            >
              {errorText}
            </Text>
          ) : null}

          <Pressable
            onPress={submitting ? undefined : guestLimit ? onJustMine : onConfirm}
            disabled={submitting}
            accessibilityRole="button"
            accessibilityState={{ disabled: submitting }}
            accessibilityLabel={submitting ? "Confirming" : confirmLabel}
            style={[styles.primaryBtn, { ...accentFill(palette), opacity: submitting ? 0.7 : 1 }]}
            testID="orch-1163-rsvp-going-confirm-cta"
          >
            <ThemeAccentGradientLayer
              theme={theme}
              palette={palette}
              borderRadius={styles.primaryBtn.borderRadius}
            />
            {submitting ? (
              <ActivityIndicator color={palette.accentText} />
            ) : null}
            <Text style={[styles.primaryBtnText, { color: palette.accentText, ...boldFace }]}>
              {submitting ? "Confirming…" : confirmLabel}
            </Text>
          </Pressable>

          {guestLimit && onShareEvent !== undefined ? (
            <Pressable
              onPress={submitting ? undefined : onShareEvent}
              disabled={submitting}
              accessibilityRole="button"
              accessibilityLabel="Share the event"
              style={[styles.shareBtn, { borderColor: palette.panelBorder }]}
              testID="issue-4508-rsvp-confirm-share-event"
            >
              <Text style={[styles.shareBtnText, { color: palette.primaryText, ...boldFace }]}>
                Share the event
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            onPress={submitting ? undefined : onCancel}
            disabled={submitting}
            accessibilityRole="button"
            accessibilityLabel="Cancel"
            style={styles.secondaryBtn}
          >
            <Text style={[styles.secondaryBtnText, { color: palette.secondaryText }]}>
              Cancel
            </Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
};

const styles = StyleSheet.create({
  scrim: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  card: {
    width: "100%",
    maxWidth: 420,
    borderRadius: 20,
    borderWidth: 1,
    padding: 22,
  },
  title: { fontSize: 20, fontWeight: "900", letterSpacing: -0.3, marginBottom: 10 },
  body: { fontSize: 15, lineHeight: 21, marginBottom: 8 },
  guestRows: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: 4, marginBottom: 6 },
  guestRow: { paddingVertical: 8, gap: 2 },
  guestLabel: { fontSize: 15, fontWeight: "800" },
  guestLine: { fontSize: 13 },
  errorText: { color: "#e5484d", fontSize: 13, marginTop: 4, marginBottom: 4 },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 14,
    paddingVertical: 15,
    marginTop: 14,
  },
  primaryBtnText: { fontSize: 16, fontWeight: "900" },
  shareBtn: {
    minHeight: 48,
    borderWidth: 1,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 8,
  },
  shareBtnText: { fontSize: 15, fontWeight: "800" },
  secondaryBtn: { alignItems: "center", justifyContent: "center", paddingVertical: 12, marginTop: 4 },
  secondaryBtnText: { fontSize: 14, fontWeight: "700" },
});

export default RsvpGoingConfirmDialog;
