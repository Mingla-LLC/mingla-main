/**
 * #4508 — the Where row in a ticket's Details for an approved RSVP: the street
 * address first, the host's own place name under it, and Open in Maps. When
 * Maps can open, the address is a link too and the button is the same orange
 * as on paid tickets, so both read as tappable.
 *
 * MINGLA-INVARIANT: I-4508-TICKET-MAPS-EXACT-PLACE | issue #4508 | Open in Maps on an RSVP ticket targets the host's exact pin and the street address, never the combined "place name · address" text, and shows only when the server sent the place (approved, in person) and the event is still on.
 */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";

// Deep path, not the barrel (the barrel pulls the video stack into tests).
import type { MapsOpenTarget } from "@mingla/offering-rendering/mapsDeepLink";
import type { ConsumerRsvpRow } from "../../services/calendarService";
import { Icon } from "../ui/Icon";

/** Where Open in Maps goes for this RSVP; null hides the button. */
export function rsvpMapsTarget(
  row: Pick<ConsumerRsvpRow, "approvalStatus" | "status" | "venue"> | null,
): MapsOpenTarget | null {
  const place = row?.venue.place ?? null;
  if (row === null || place === null || row.venue.isOnline) return null;
  if (row.approvalStatus !== "approved" || row.status === "cancelled") return null;
  return { label: place.streetAddress, geo: place.geo };
}

export function TicketWhereRow({
  streetAddress,
  placeName,
  onOpenMaps,
  divider,
}: {
  streetAddress: string;
  placeName: string | null;
  /** Null hides the button and leaves the address as plain text. */
  onOpenMaps: (() => void) | null;
  divider: boolean;
}): React.ReactElement {
  const { t } = useTranslation("purchases");
  return (
    <View style={[styles.block, divider && styles.divider]} testID="issue-4508-ticket-where">
      <View style={styles.row}>
        <Text style={styles.label}>{t("ticket.details.where")}</Text>
        <View style={styles.values}>
          {onOpenMaps !== null ? (
            <Pressable
              accessibilityHint={t("ticket.openInMaps")}
              accessibilityRole="link"
              hitSlop={{ top: 14, bottom: 4, left: 8, right: 8 }}
              onPress={onOpenMaps}
              style={({ pressed }) => pressed && styles.pressed}
              testID="issue-4508-ticket-address-link"
            >
              <Text style={[styles.street, styles.streetLink]}>{streetAddress}</Text>
            </Pressable>
          ) : (
            <Text selectable style={styles.street}>{streetAddress}</Text>
          )}
          {placeName !== null ? (
            <Text selectable style={styles.place}>{placeName}</Text>
          ) : null}
        </View>
      </View>
      {onOpenMaps !== null ? (
        <Pressable
          accessibilityRole="button"
          onPress={onOpenMaps}
          style={({ pressed }) => [styles.maps, pressed && styles.pressed]}
          testID="issue-4508-ticket-open-maps"
        >
          <Text style={styles.mapsText}>{t("ticket.openInMaps")}</Text>
          <Icon color="#ffffff" name="open-outline" size={17} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { paddingVertical: 14 },
  divider: { borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.08)" },
  row: { flexDirection: "row", justifyContent: "space-between", gap: 18 },
  label: { flex: 1, color: "rgba(255,255,255,0.55)", fontSize: 13 },
  values: { flex: 1.45, alignItems: "flex-end" },
  street: { color: "#fff", fontSize: 13, fontWeight: "700", textAlign: "right" },
  streetLink: { color: "#f8a35f", textDecorationLine: "underline" },
  place: { color: "rgba(255,255,255,0.55)", fontSize: 13, marginTop: 4, textAlign: "right" },
  maps: {
    minHeight: 48,
    borderRadius: 999,
    backgroundColor: "#eb7825",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginTop: 14,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  mapsText: { flexShrink: 1, color: "#ffffff", fontSize: 15, fontWeight: "800", textAlign: "center" },
  pressed: { opacity: 0.7 },
});
