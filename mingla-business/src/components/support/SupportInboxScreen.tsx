/**
 * #4734 SC-18 — the support queue as the Support tab of the Mingla team chat
 * home (`/team?tab=support`), beside Chats and Updates. No separate console
 * screen: `/support/inbox` redirects here. Rendered through the lazy support
 * chunk (#4382), so none of it joins the eager web `__common` chunk.
 *
 * Design section 05: an inbox you scan in one look. Header control: the
 * Available / Away pill. Then the owner chips (Mine, Unassigned, All, with
 * counts) and the status switch (Open, Pending, Resolved). Rows: who and when,
 * the subject, who has it, status always, priority only when High or Urgent,
 * and the needs-reply dot (D8).
 *
 * SC-21 (claim parity with the Admin desk): opening a row NEVER claims it.
 * Claim, Take over and the status / priority pickers live in the thread.
 *
 * The client gate is cosmetic: is_support_staff() RLS is the real boundary; a
 * non-staff viewer who forces here reads zero rows and sees "Not available".
 *
 * I-21: operator-side. NEVER imported by anon-tolerant buyer routes.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";

import { color, radius, space } from "../../constants/designSystem";
import { useAuth } from "../../context/AuthContext";
import { useSupportStaff } from "../../hooks/useSupportStaff";
import { useSupportQueue } from "../../hooks/useSupportQueue";
import { listSupportHolderNames, setSupportAvailable, type SupportQueueTicket } from "../../services/supportStaffService";
import { Button } from "../ui/Button";
import { Toast } from "../ui/Toast";
import { supportChatKit } from "./supportChatKit";
import { supportCopy } from "./supportRequestModel";
import {
  filterSupportQueue,
  heldByWords,
  supportNeedsReply,
  supportQueueCounts,
  type SupportOwnerFilter,
  type SupportStatusFilter,
} from "./staffInboxClaim";
import { describeUserFacingError } from "../../utils/paidPublishGuards";
import { AvatarLetters } from "../ui/AvatarLetters";

const INBOX_SCREEN = "support_staff_inbox";

export interface SupportInboxScreenProps {
  /** The Support tab's own count (Unassigned), for the team home's tab label. */
  onCounts?: (counts: { mine: number; unassigned: number }) => void;
}

const STATUS_WORDS: Record<string, string> = {
  new: "New",
  open: "Open",
  pending: "Pending",
  resolved: "Resolved",
  closed: "Closed",
};

function whoLine(ticket: SupportQueueTicket): string {
  if (ticket.origin === "staff") {
    return supportCopy("staff.staff_chip", { visibility: supportCopy(`staff.visibility_${ticket.visibility ?? "internal"}`) });
  }
  return ticket.requester_segment === "explorer" ? supportCopy("staff.explorer_chip") : supportCopy("staff.host_chip");
}

function initials(text: string): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "?") + (words[1]?.[0] ?? "")).toUpperCase();
}

export function SupportInboxScreen({ onCounts }: SupportInboxScreenProps): React.ReactElement {
  const router = useRouter();
  const { user } = useAuth();
  const myUserId = user?.id ?? null;
  const staff = useSupportStaff();
  const kit = supportChatKit();
  // The queue read fires only for an enabled staffer (RLS returns nothing to anyone else).
  const queue = useSupportQueue(staff.isStaff);

  const [owner, setOwner] = useState<SupportOwnerFilter>("all");
  const [status, setStatus] = useState<SupportStatusFilter>("open");
  const [available, setAvailable] = useState<boolean>(staff.available);
  const [availabilityBusy, setAvailabilityBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    setAvailable(staff.available);
  }, [staff.available]);

  const counts = useMemo(() => supportQueueCounts(queue.data, myUserId), [queue.data, myUserId]);
  useEffect(() => {
    onCounts?.({ mine: counts.mine, unassigned: counts.unassigned });
  }, [counts.mine, counts.unassigned, onCounts]);

  const tickets = useMemo(() => filterSupportQueue(queue.data, { owner, status }, myUserId), [queue.data, owner, status, myUserId]);
  // "Zara has this" on each row (first names only, never an email).
  const holderIds = useMemo(
    () => [...new Set(queue.data.map((t) => t.assigned_staff_id).filter((id): id is string => id !== null && id !== myUserId))].sort(),
    [queue.data, myUserId],
  );
  const holders = useQuery<Record<string, string>>({
    queryKey: ["support", "holders", holderIds.join(",")],
    enabled: staff.isStaff && holderIds.length > 0,
    staleTime: 60 * 1000,
    queryFn: () => listSupportHolderNames(holderIds),
  });
  const holderNames = holders.data ?? {};

  // Design 05: the pill switches, and the toast says what it means.
  const toggleAvailable = useCallback(async (): Promise<void> => {
    const next = !available;
    setAvailable(next);
    setAvailabilityBusy(true);
    try {
      const persisted = await setSupportAvailable(next);
      setAvailable(persisted);
      setToast(persisted ? "You're available. New chats can ping your phone." : "You're away. New chats won't ping you.");
    } catch (err) {
      setAvailable(!next); // never lie about shift state
      setToast(describeUserFacingError(err, { screen: INBOX_SCREEN, fallback: "Couldn't update your availability. Try again." }));
    } finally {
      setAvailabilityBusy(false);
    }
  }, [available]);

  // SC-21: a tap opens the staff view of the thread and claims nothing.
  const open = useCallback((ticket: SupportQueueTicket): void => {
    router.push(`/support/${ticket.id}?mode=staff` as never);
  }, [router]);

  if (staff.isResolving) {
    return <View style={styles.state}><ActivityIndicator color={color.text2} accessibilityLabel="Loading" /></View>;
  }
  if (!staff.isStaff) {
    return (
      <View style={styles.state} testID="support-inbox-denied">
        <Text style={styles.stateTitle}>Not available</Text>
        <Text style={styles.stateText}>Support is for the Mingla support rota. If you think you should have access, ask the Mingla team.</Text>
      </View>
    );
  }

  const ownerChips: { key: SupportOwnerFilter; label: string; n: number | null }[] = [
    { key: "mine", label: "Mine", n: counts.mine },
    { key: "unassigned", label: "Unassigned", n: counts.unassigned },
    { key: "all", label: "All", n: null },
  ];
  const statusChips: { key: SupportStatusFilter; label: string }[] = [
    { key: "open", label: "Open" },
    { key: "pending", label: "Pending" },
    { key: "resolved", label: "Resolved" },
  ];

  return (
    <View style={styles.flex} testID="support-inbox">
      <View style={styles.controls}>
        <View style={styles.chipRow}>
          {ownerChips.map((chip) => (
            <Pressable
              key={chip.key}
              accessibilityRole="button"
              accessibilityState={{ selected: owner === chip.key }}
              accessibilityLabel={chip.n ? `${chip.label}, ${chip.n}` : chip.label}
              onPress={() => setOwner(chip.key)}
              style={[styles.chip, owner === chip.key && styles.chipOn]}
              testID={`support-owner-${chip.key}`}
            >
              <Text style={[styles.chipText, owner === chip.key && styles.chipTextOn]}>{chip.n ? `${chip.label} ${chip.n}` : chip.label}</Text>
            </Pressable>
          ))}
          <View style={styles.flex} />
          <Pressable
            accessibilityRole="switch"
            accessibilityState={{ checked: available, disabled: availabilityBusy }}
            accessibilityLabel="Available for support"
            disabled={availabilityBusy}
            onPress={() => void toggleAvailable()}
            style={[styles.availPill, available ? styles.availOn : styles.availOff]}
            testID="support-available-pill"
          >
            <View style={[styles.availDot, available ? styles.availDotOn : styles.availDotOff]} />
            <Text style={styles.availText}>{available ? "Available" : "Away"}</Text>
          </Pressable>
        </View>
        <View style={styles.segment} accessibilityRole="tablist">
          {statusChips.map((chip) => (
            <Pressable
              key={chip.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: status === chip.key }}
              accessibilityLabel={chip.label}
              onPress={() => setStatus(chip.key)}
              style={[styles.segmentButton, status === chip.key && styles.segmentButtonOn]}
              testID={`support-status-${chip.key}`}
            >
              <Text style={[styles.segmentText, status === chip.key && styles.segmentTextOn]}>{chip.label}</Text>
            </Pressable>
          ))}
        </View>
      </View>

      {queue.isLoading ? (
        <View style={styles.state}><ActivityIndicator color={color.text2} accessibilityLabel="Loading the queue" /></View>
      ) : queue.isError ? (
        <View style={styles.state}>
          <Text style={styles.stateText}>We couldn&apos;t load the queue just now.</Text>
          <Button label="Try again" variant="secondary" onPress={() => void queue.refetch()} />
        </View>
      ) : tickets.length === 0 ? (
        <View style={styles.state}>
          {queue.data.length === 0 ? (
            <>
              <Text style={styles.stateTitle}>Queue&apos;s clear</Text>
              <Text style={styles.stateText}>New chats land here the moment someone reaches out.</Text>
            </>
          ) : (
            <>
              <Text style={styles.stateText}>Nothing matches these filters.</Text>
              <Button label="Clear filters" variant="secondary" onPress={() => { setOwner("all"); setStatus("open"); }} />
            </>
          )}
        </View>
      ) : (
        <ScrollView style={styles.flex} contentContainerStyle={styles.list}>
          {tickets.map((ticket) => {
            const mine = myUserId !== null && ticket.assigned_staff_id === myUserId;
            const who = whoLine(ticket);
            const holder = mine
              ? "You have this"
              : ticket.assigned_staff_id !== null
                ? heldByWords(holderNames[ticket.assigned_staff_id])
                : "Nobody has this yet";
            const unread = supportNeedsReply(ticket);
            const loud = ticket.priority === "high" || ticket.priority === "urgent";
            return (
              <Pressable
                key={ticket.id}
                accessibilityRole="button"
                accessibilityLabel={`${ticket.subject}. ${who}. ${holder}.${unread ? " Needs a reply." : ""}`}
                onPress={() => open(ticket)}
                style={({ pressed }) => [styles.row, pressed && styles.pressed]}
                testID={`support-row-${ticket.id}`}
              >
                <View style={styles.avatar}><AvatarLetters style={styles.avatarText}>{initials(ticket.subject)}</AvatarLetters></View>
                <View style={styles.rowCopy}>
                  <View style={styles.rowLine}>
                    <Text style={[styles.rowWho, unread && styles.rowWhoUnread]} numberOfLines={1}>{who}</Text>
                    <Text style={styles.rowTime}>{kit.chatTimeLabel(ticket.last_message_at)}</Text>
                  </View>
                  <Text style={styles.rowSubject} numberOfLines={1}>{ticket.subject}</Text>
                  <View style={styles.rowLine}>
                    <Text style={styles.rowHolder} numberOfLines={1}>{holder}</Text>
                    <View style={styles.tag}><Text style={styles.tagText}>{STATUS_WORDS[ticket.status] ?? ticket.status}</Text></View>
                    {loud ? <View style={[styles.tag, styles.tagLoud]}><Text style={styles.tagText}>{ticket.priority === "urgent" ? "Urgent" : "High"}</Text></View> : null}
                    {unread ? <View style={styles.dot} accessibilityLabel="Needs a reply" /> : null}
                  </View>
                </View>
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      <View style={styles.toastWrap} pointerEvents="box-none">
        <Toast visible={toast !== null} kind="info" message={toast ?? ""} onDismiss={() => setToast(null)} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pressed: { opacity: 0.7 },
  controls: { paddingHorizontal: space[4], paddingTop: space[2], gap: space[2] },
  chipRow: { flexDirection: "row", alignItems: "center", gap: space[2] },
  chip: { minHeight: 32, paddingHorizontal: 12, borderRadius: radius.full, borderWidth: 1, borderColor: color.line, justifyContent: "center" },
  chipOn: { backgroundColor: color.card3, borderColor: color.lineStrong },
  chipText: { color: color.text2, fontSize: 13, fontWeight: "600" },
  chipTextOn: { color: color.textStrong },
  availPill: { minHeight: 32, paddingHorizontal: 12, borderRadius: radius.full, flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1 },
  availOn: { backgroundColor: color.successTint, borderColor: color.success },
  availOff: { backgroundColor: color.fill.tile, borderColor: color.line },
  availDot: { width: 8, height: 8, borderRadius: 4 },
  availDotOn: { backgroundColor: color.successText },
  availDotOff: { backgroundColor: color.text4 },
  availText: { color: color.textStrong, fontSize: 13, fontWeight: "600" },
  segment: { flexDirection: "row", padding: 3, borderRadius: radius.full, backgroundColor: color.fill.tile },
  segmentButton: { flex: 1, minHeight: 32, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  segmentButtonOn: { backgroundColor: color.card3 },
  segmentText: { color: color.text2, fontSize: 13, fontWeight: "600" },
  segmentTextOn: { color: color.textStrong },
  list: { paddingVertical: space[2] },
  row: { minHeight: 72, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: space[4], paddingVertical: space[2] },
  avatar: { width: 52, height: 52, borderRadius: 26, backgroundColor: color.card3, alignItems: "center", justifyContent: "center" },
  avatarText: { color: color.textStrong, fontSize: 16, fontWeight: "700" },
  rowCopy: { flex: 1, minWidth: 0, gap: 2 },
  rowLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  rowWho: { flex: 1, color: color.text2, fontSize: 13 },
  rowWhoUnread: { color: color.textStrong, fontWeight: "700" },
  rowTime: { color: color.text3, fontSize: 12 },
  rowSubject: { color: color.textStrong, fontSize: 15, fontWeight: "600" },
  rowHolder: { flex: 1, color: color.text3, fontSize: 12 },
  tag: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.full, backgroundColor: color.fill.tile },
  tagLoud: { backgroundColor: color.errorTint },
  tagText: { color: color.text1, fontSize: 11, fontWeight: "700" },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: color.accent },
  state: { flex: 1, alignItems: "center", justifyContent: "center", gap: space[4], padding: space[7] },
  stateTitle: { color: color.text1, fontSize: 17, fontWeight: "700" },
  stateText: { color: color.text2, fontSize: 14, lineHeight: 20, textAlign: "center" },
  toastWrap: { position: "absolute", top: 8, left: 0, right: 0, zIndex: 100, elevation: 12 },
});
