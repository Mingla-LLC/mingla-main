/**
 * #4995 — the pass of a guest still waiting for the host's approval.
 *
 * A pending guest is not going yet: no QR and no Valid chip, the line
 * "Your pass appears here once <brand> approves you" where the QR goes, and
 * "Show at the door" visible but disabled. The server sends no pass code and,
 * when the host keeps the address back, no address for a pending row; this
 * screen never shows either. Once approved, the normal pass replaces it.
 */
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** True for an RSVP row the host has not approved, while its event is still on. */
export function isRsvpAwaitingApproval(
  row: { approvalStatus: string; status?: string } | null | undefined,
): boolean {
  return row !== null && row !== undefined && row.approvalStatus !== "approved" && row.status !== "cancelled";
}

/**
 * The Where row for a pending RSVP: the address when the host shows it to
 * everyone, else the venue name with "address shared once you're approved".
 */
export function pendingRsvpWhereLine(
  venueLine: string | null | undefined,
  venueName: string | null | undefined,
  t: Translate,
): string {
  const address = venueLine?.trim() ?? "";
  if (address.length > 0) return address;
  const venue = venueName?.trim() ?? "";
  return venue.length > 0
    ? t("ticket.addressAfterApproval", { venue })
    : t("ticket.addressAfterApprovalNoVenue");
}

export function PendingRsvpPass({
  brandName,
  attendeeName,
}: {
  brandName: string | null;
  attendeeName: string | null;
}): React.ReactElement {
  const { t } = useTranslation("purchases");
  const brand = brandName?.trim() ?? "";
  const body = brand.length > 0
    ? t("ticket.pendingBody", { brand })
    : t("ticket.pendingBodyNoBrand");
  return (
    <View style={styles.section} testID="issue-4995-pending-pass">
      <Text style={styles.sectionTitle}>{t("ticket.pendingTitle")}</Text>
      <View style={styles.card}>
        <View style={styles.chip}>
          <Text style={styles.chipText}>{t("ticket.pendingChip")}</Text>
        </View>
        <View style={styles.placeholder}>
          <Text style={styles.placeholderText}>{body}</Text>
        </View>
        {attendeeName ? (
          <Text numberOfLines={1} style={styles.attendee}>
            {attendeeName}
          </Text>
        ) : null}
      </View>
      <View
        accessible
        accessibilityRole="button"
        accessibilityState={{ disabled: true }}
        accessibilityLabel={t("ticket.showAtDoor")}
        style={[styles.doorButton, styles.doorButtonDisabled]}
        testID="issue-4995-pending-door"
      >
        <Text style={styles.doorButtonText}>{t("ticket.showAtDoor")}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: 32 },
  sectionTitle: { color: "#fff", fontSize: 19, fontWeight: "800" },
  card: {
    alignItems: "center",
    borderRadius: 24,
    backgroundColor: "#171a20",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.10)",
    padding: 18,
    marginTop: 14,
  },
  chip: {
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
    backgroundColor: "rgba(235,120,37,0.14)",
  },
  chipText: { color: "#eb7825", fontSize: 12, fontWeight: "800" },
  placeholder: {
    width: "100%",
    minHeight: 210,
    borderRadius: 18,
    backgroundColor: "rgba(255,255,255,0.06)",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    marginTop: 14,
  },
  placeholderText: {
    color: "rgba(255,255,255,0.72)",
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "700",
    textAlign: "center",
  },
  attendee: { color: "rgba(255,255,255,0.58)", fontSize: 13, marginTop: 12 },
  doorButton: {
    minHeight: 52,
    borderRadius: 16,
    backgroundColor: "#eb7825",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 16,
  },
  doorButtonDisabled: { opacity: 0.4 },
  doorButtonText: { color: "#fff", fontSize: 16, fontWeight: "800" },
});
