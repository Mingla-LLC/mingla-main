import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { radius as radiusTokens, space, color } from "../../constants/designSystem";
import { isLargeText } from "../../constants/dynamicType";
import { AccountInviteSummaryCard } from "./AccountInviteSummaryCard";
import { useGuestRoster } from "../../hooks/useGuestRosterList";
import { useOfferingAccountInvites } from "../../hooks/useOfferingAccountInvites";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import type {
  GuestRosterFilter,
  GuestRosterActionPreview,
  GuestRosterPrimaryStatus,
  GuestRosterRow,
  GuestRosterSort,
} from "../../types/guestRoster";
import {
  checkInRosterRow,
  createGuestRosterRequestId,
  executeGuestRosterAction,
  rosterCheckInRefusalCopy,
  undoRosterCheckIn,
  previewGuestRosterAction,
  setGuestRosterRsvpApproval,
} from "../../services/guestRosterService";
import {
  isRetryableRsvpRpcFailure,
  rsvpRpcFailureCopy,
} from "../../services/rsvpRpcFailure";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { Input } from "../ui/Input";
import { Pill, type PillVariant } from "../ui/Pill";
import { ScreenHeader, type ScreenHeaderMenuItem } from "../ui/ScreenHeader";
import { useEventFreeTickets, useEventGuestCapacity } from "../../hooks/useEventFreeTickets";
import { guestFreeTagForOrders, guestsCapacityFooter } from "../../services/eventFreeTicketsDisplay";
import { FitSheet } from "../ui/FitSheet";
import { Sheet } from "../ui/Sheet";
import { bookedStartLine, formatBookedStart } from "../../utils/bookedStart";
import {
  inviteFailureIsOptOut,
  inviteResendAction,
  isInviteeRow,
  legacyReAddText,
  REMOVE_GUEST_STATUS_CHANGED,
  REMOVE_GUEST_TITLE,
  removeGuestBody,
  removeGuestDone,
  rosterCheckInPill,
  rosterInvitationLabel,
  rosterPaymentPill,
  rosterPhoneContact,
  rosterStatusDot,
  rosterStatusLabel,
  visibleRosterRows,
} from "../../utils/guestRosterPills";
import { nextToastEntryId, useToastStore } from "../ui/toastStore";
import { DoorLoyalty } from "../scanner/loyalty/DoorLoyalty";
import type { DoorLoyaltyGuest } from "../scanner/loyalty/DoorLoyaltySlot";
import type { ListWatch, SetListWatch } from "../scanner/loyalty/LoyaltyCardButton";
import { loadInvitePeopleStep } from "../invites/LazyInvitePeopleStep";
import type { PublicEventOccurrence } from "../../services/publicEventOccurrencesService";
import { GuestDayChips } from "./GuestDayChips";
import { AvatarLetters } from "../ui/AvatarLetters";

// #4764 — Remove and Text from my phone load the invite chunk on tap, so the
// invite services stay in that one on-intent chunk (see the end of
// InvitePeopleStep.tsx).
const loadInvitesKit = loadInvitePeopleStep;

// #4764 — the Remove confirmation (and its animation library) loads the first
// time a host asks to remove someone, not with the guest list.
const LazyConfirmDialog = React.lazy(() =>
  import("../ui/ConfirmDialog").then((m) => ({ default: m.ConfirmDialog })),
);

// #4931 D2: the one chip row. A count shows only once the summary has loaded; "Checked in"
// counts from summary.checkedIn (G5) and stays uncounted on a server without it.
const CHIP_FILTERS: ReadonlyArray<{ key: GuestRosterFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "confirmed", label: "Confirmed" },
  { key: "no_response", label: "Not responded" },
  { key: "needs_attention", label: "Needs attention" },
  { key: "checked_in", label: "Checked in" },
];

const FILTERS: ReadonlyArray<{ key: GuestRosterFilter; label: string }> = [
  { key: "all", label: "All guests" },
  { key: "no_response", label: "Not responded" },
  { key: "confirmed", label: "Confirmed" },
  { key: "needs_attention", label: "Needs attention" },
  { key: "delivery_failed", label: "Couldn't send" },
  { key: "awaiting_approval", label: "Waiting for you" },
  { key: "maybe", label: "Maybe" },
  { key: "checked_in", label: "Checked in" },
];

const SORTS: ReadonlyArray<{ key: GuestRosterSort; label: string }> = [
  { key: "action_priority", label: "Action priority" },
  { key: "recent_first", label: "Recent activity" },
  { key: "name_asc", label: "Name A–Z" },
  { key: "name_desc", label: "Name Z–A" },
];
/** issue #3281 item 7 — open-hours experiences only: sorted on the server. */
const BOOKED_START_SORT: { key: GuestRosterSort; label: string } = { key: "booked_start", label: "Booked start" };

const statusVariant = (status: GuestRosterPrimaryStatus): PillVariant => {
  if (status === "bought_ticket" || status === "going") return "live";
  if (status === "not_responded" || status === "awaiting_approval" || status === "waitlisted") return "warn";
  if (status === "invite_failed" || status === "denied" || status === "declined") return "error";
  if (status === "sending") return "info";
  if (status === "not_sent" || status === "suppressed_or_skipped") return "draft";
  return "accent";
};

// issue #3827 — a guest-list row reads "Guest list", not "Bought ticket".
export const rosterPrimaryLabel = (row: GuestRosterRow): string =>
  row.guestList === true && row.primaryStatus === "bought_ticket"
    ? "Guest list"
    : rosterStatusLabel(row.primaryStatus);

const initials = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

const relativeTime = (iso: string): string => {
  const value = Date.parse(iso);
  if (Number.isNaN(value)) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - value) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
};

const CountChip: React.FC<{
  label: string;
  count: number | null;
  selected: boolean;
  onPress: () => void;
}> = ({ label, count, selected, onPress }) => (
  <Pressable
    accessibilityRole="button"
    accessibilityState={{ selected }}
    accessibilityLabel={count === null ? label : `${label}, ${count}`}
    onPress={onPress}
    testID={`guest-roster-chip-${label}`}
    style={({ pressed }) => [styles.chip, selected && styles.chipOn, count === 0 && !selected && styles.chipZero, pressed && styles.pressed]}
  >
    <Text style={[styles.chipLabel, selected && styles.chipLabelOn]} numberOfLines={1}>{label}</Text>
    {count !== null ? <Text style={[styles.chipCount, selected && styles.chipCountOn]}>{count}</Text> : null}
  </Pressable>
);

const Avatar: React.FC<{ row: GuestRosterRow }> = ({ row }) => {
  if (row.avatarUrl !== null) {
    return <Image source={{ uri: row.avatarUrl }} style={styles.avatar} accessibilityLabel={`${row.displayName} avatar`} />;
  }
  return (
    <View style={styles.avatarFallback} accessibilityElementsHidden>
      <AvatarLetters style={styles.avatarText}>{initials(row.displayName)}</AvatarLetters>
    </View>
  );
};

/**
 * issue #3281 — the start(s) this guest booked on an open-hours experience,
 * in the event's time zone (UTC when unknown), or null. "Booked for Sat, Nov
 * 14, 7:30 PM"; several orders at different starts list each.
 */
export const rosterBookedLine = (
  row: Pick<GuestRosterRow, "bookedStarts">,
  timeZone: string | null | undefined,
): string | null => {
  const starts = row.bookedStarts ?? [];
  if (starts.length === 0) return null;
  if (starts.length === 1) return bookedStartLine(starts[0], timeZone);
  const whens = starts
    .map((start) => formatBookedStart(start, timeZone))
    .filter((when): when is string => when !== null);
  return whens.length === 0 ? null : `Booked for ${whens.join(" · ")}`;
};

// #4514 wave 3: the answers chip and the drawer's answers, loaded through the one
// forms lazy owner (never statically: it would pull the forms graph into this chunk).
const GuestAnswersChip = React.lazy(() =>
  import("../forms/formsOwner").then((m) => ({ default: m.GuestAnswersChip })),
);
const GuestAnswersPanel = React.lazy(() =>
  import("../forms/formsOwner").then((m) => ({ default: m.GuestAnswersPanel })),
);
// #4514 wave 4: "Ask guests to answer", through the same lazy owner.
const GuestFormRequestRow = React.lazy(() =>
  import("../forms/formsOwner").then((m) => ({ default: m.GuestFormRequestRow })),
);

const DOT_COLOR: Record<ReturnType<typeof rosterStatusDot>, string> = {
  success: color.success,
  warning: color.warning,
  errorText: color.errorText,
  text3: color.text3,
};

/**
 * #4931 D6 / G1: the check-in circle. Tapping it checks in everyone on the row who can come in now
 * (tickets and RSVP party, issue_4931_roster_check_in) and offers Undo for 5 s. A full row is a
 * status mark (no button).
 */
const CheckInCircle: React.FC<{ row: GuestRosterRow; busy: boolean; onCheckIn?: (row: GuestRosterRow) => void }> = ({ row, busy, onCheckIn }) => {
  if (row.party.activeTickets <= 0 && row.rsvpId === null) return null;
  const total = Math.max(row.party.activeTickets, row.party.size);
  const done = total > 0 && row.party.checkedIn >= total;
  if (done || onCheckIn === undefined) {
    return (
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={done ? "Checked in" : "Not checked in"}
        testID={`roster-check-in-${row.rosterKey}`}
        style={[styles.checkCircle, done && styles.checkCircleOn]}
      >
        {done ? <Text style={styles.checkTick}>✓</Text> : null}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Check in ${row.displayName}`}
      accessibilityState={{ busy, disabled: busy }}
      disabled={busy}
      onPress={() => onCheckIn(row)}
      hitSlop={7}
      testID={`roster-check-in-${row.rosterKey}`}
      style={styles.checkCircle}
    >
      {busy ? <ActivityIndicator size="small" color={color.text2} /> : null}
    </Pressable>
  );
};

const RosterRow: React.FC<{ row: GuestRosterRow; eventId: string; onPress: () => void; selectionMode: boolean; selected: boolean; timeZone: string | null; freeTag: string | null; checkInBusy?: boolean; onCheckIn?: (row: GuestRosterRow) => void; onOpenLoyalty: (row: GuestRosterRow) => void; setWatch: SetListWatch }> = ({ row, eventId, onPress, selectionMode, selected, timeZone, freeTag, checkInBusy = false, onCheckIn, onOpenLoyalty, setWatch }) => {
  const bookedLine = rosterBookedLine(row, timeZone);
  const invitationLabel = rosterInvitationLabel(row.invitationStatus);
  const partyText = row.party.size > 1 ? `${row.party.size} people` : "1 person";
  const sourceText = bookedLine ?? (row.viaLinkLabel ? `via ${row.viaLinkLabel}` : null);
  const metaParts = [rosterPrimaryLabel(row), sourceText, partyText].filter((part): part is string => part !== null);
  const paymentPill = rosterPaymentPill(row);
  const checkInPill = rosterCheckInPill(row);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: selectionMode ? selected : undefined, disabled: selectionMode && !row.canRemind && !row.canRetry }}
      accessibilityLabel={`${row.displayName}, ${rosterPrimaryLabel(row)}${invitationLabel !== null ? `, ${invitationLabel}` : ""}${bookedLine !== null ? `, ${bookedLine}` : ""}${freeTag !== null ? `, ${freeTag}` : ""}${paymentPill !== null ? `, ${paymentPill}` : ""}${checkInPill !== null ? `, ${checkInPill.label.toLowerCase()}` : ""}`}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      {selectionMode ? <Text style={styles.selectionMark} accessibilityElementsHidden>{selected ? "●" : "○"}</Text> : null}
      <Avatar row={row} />
      <View style={styles.rowMain}>
        <View style={styles.rowTitleLine}>
          <Text style={styles.rowName}>{row.displayName}</Text>
          <Text style={styles.rowTime} numberOfLines={1}>{relativeTime(row.latestActivityAt)}</Text>
        </View>
        <View style={styles.metaLine}>
          <View style={[styles.statusDot, { backgroundColor: DOT_COLOR[rosterStatusDot(row.primaryStatus)] }]} />
          <Text style={styles.rowMeta} numberOfLines={1} ellipsizeMode="tail" testID={bookedLine !== null ? "guest-roster-booked-start" : undefined}>
            {metaParts.join(" · ")}
          </Text>
        </View>
        {/* #5022 — their loyalty card again, once they're in. */}
        {selectionMode ? null : (
          <DoorLoyalty part="LoyaltyCardButton" eventId={eventId} guestName={row.displayName} isIn={row.party.checkedIn > 0} setWatch={setWatch} style={styles.rowLoyalty} onPress={() => onOpenLoyalty(row)} />
        )}
      </View>
      {selectionMode ? null : <CheckInCircle row={row} busy={checkInBusy} onCheckIn={onCheckIn} />}
    </Pressable>
  );
};

/**
 * #4764 — an invitee's actions. A phone row: "Resend by text" first, then
 * "Send by email", "Text from my phone" (never after an opt-out), "Remove from
 * guest list" and Cancel. Other rows: "Resend" and "Remove from guest list".
 * Resend maps Couldn't send to retry_delivery and Not responded to reminder.
 */
export const InviteeActions: React.FC<{
  row: GuestRosterRow;
  disabled: boolean;
  pending: boolean;
  onResend: (action: "reminder" | "retry_delivery", channels?: ("email" | "sms" | "push")[]) => void;
  onRemove: () => void;
  onTextFromMyPhone?: (phone: string) => void;
  onCancel: () => void;
}> = ({ row, disabled, pending, onResend, onRemove, onTextFromMyPhone, onCancel }) => {
  const action = inviteResendAction(row);
  const phone = rosterPhoneContact(row);
  const busy = disabled || pending;
  return (
    <View style={styles.actionButtons} testID={`invitee-actions-${row.rosterKey}`}>
      {action !== null && phone !== null ? (
        <>
          <Button variant="primary" label="Resend by text" wrapLabel disabled={busy} onPress={() => onResend(action, ["sms"])} />
          <Button variant="secondary" label="Send by email" wrapLabel disabled={busy} onPress={() => onResend(action, ["email"])} />
        </>
      ) : action !== null ? (
        <Button variant="primary" label="Resend" disabled={busy} onPress={() => onResend(action)} />
      ) : null}
      {phone !== null && onTextFromMyPhone !== undefined && !inviteFailureIsOptOut(row) ? (
        <Pressable accessibilityRole="link" onPress={() => onTextFromMyPhone(phone)} style={styles.inviteLink} testID="invitee-text-from-my-phone">
          <Text style={styles.inviteLinkText}>Text from my phone</Text>
        </Pressable>
      ) : null}
      <Button variant="ghost" label="Cancel" onPress={onCancel} />
      {/* #4931 D3: Remove is the last thing in the sheet, as danger text. */}
      <Button variant="destructiveOutline" label="Remove from guest list" wrapLabel disabled={busy} onPress={onRemove} testID="guest-roster-remove" />
      {disabled ? <Text style={styles.detailMuted}>Refresh the guest list before taking action.</Text> : null}
    </View>
  );
};

const Fact: React.FC<{ label: string; value: string; testID?: string }> = ({ label, value, testID }) => (
  <View style={styles.factRow}>
    <Text style={styles.factLabel} numberOfLines={1}>{label}</Text>
    <Text style={styles.factValue} numberOfLines={2} testID={testID}>{value}</Text>
  </View>
);

const GuestDetailSheet: React.FC<{
  row: GuestRosterRow | null;
  eventId: string;
  onClose: () => void;
  onOpenOrder: (orderId: string) => void;
  onOpenGuestListOrder: (orderId: string) => void;
  actionsDisabled: boolean;
  actionPending: boolean;
  onPreviewAction: (action: "reminder" | "retry_delivery", channels?: ("email" | "sms" | "push")[]) => void;
  onApproval: (decision: "approve" | "deny") => void;
  timeZone: string | null;
  freeTag: string | null;
  onRemove: () => void;
  onTextFromMyPhone?: (phone: string) => void;
}> = ({ row, eventId, freeTag, onClose, onOpenOrder, onOpenGuestListOrder, actionsDisabled, actionPending, onPreviewAction, onApproval, timeZone, onRemove, onTextFromMyPhone }) => (
  <Sheet visible={row !== null} onClose={onClose} snapPoint="full">
    {row !== null ? (
      <ScrollView contentContainerStyle={styles.detailContent}>
        <View style={styles.detailHero}>
          <Avatar row={row} />
          <View style={styles.detailIdentity}>
            <Text style={styles.detailName} numberOfLines={2}>{row.displayName}</Text>
            <View style={styles.metaLine}>
              <View style={[styles.statusDot, { backgroundColor: DOT_COLOR[rosterStatusDot(row.primaryStatus)] }]} />
              <Text style={styles.detailContact} numberOfLines={1}>{rosterPrimaryLabel(row)}</Text>
            </View>
          </View>
        </View>
        <View style={styles.factsCard} testID="guest-roster-facts">
          <Fact label="Party" value={`${row.party.size} ${row.party.size === 1 ? "person" : "people"}`} />
          {row.party.activeTickets > 0 ? (
            <Fact label="Checked in" value={`${Math.min(row.party.checkedIn, row.party.activeTickets)} of ${row.party.activeTickets}`} />
          ) : null}
          {rosterBookedLine(row, timeZone) !== null ? (
            <Fact label="Booked" value={rosterBookedLine(row, timeZone) ?? ""} testID="guest-roster-detail-booked-start" />
          ) : null}
          {row.viaLinkLabel ? <Fact label="How they're coming" value={`Via ${row.viaLinkLabel}`} /> : null}
          {row.contactLabel !== null ? <Fact label="Contact" value={row.contactLabel} /> : null}
          <View style={styles.detailPills}>
            {rosterInvitationLabel(row.invitationStatus) !== null ? (
              <Pill variant={row.invitationStatus === "invited" ? "info" : "draft"}>
                {rosterInvitationLabel(row.invitationStatus)}
              </Pill>
            ) : null}
            {/* #4830 — the offer's free tickets, from the server. */}
            {freeTag !== null ? <Pill variant="muted" testID={`roster-free-tag-${row.rosterKey}`}>{freeTag}</Pill> : null}
            {/* issue #3281 — the legacy screen's payment and check-in pills. */}
            {rosterPaymentPill(row) !== null ? <Pill variant="info" testID={`roster-payment-${row.rosterKey}`}>{rosterPaymentPill(row)}</Pill> : null}
            {rosterCheckInPill(row) !== null ? <Pill variant={rosterCheckInPill(row)?.variant ?? "draft"} testID={`roster-check-in-pill-${row.rosterKey}`}>{rosterCheckInPill(row)?.label}</Pill> : null}
            <React.Suspense fallback={null}>
              <GuestAnswersChip eventId={eventId} rsvpId={row.rsvpId} orderIds={row.orderIds} />
            </React.Suspense>
          </View>
        </View>
        <React.Suspense fallback={null}>
          <GuestAnswersPanel eventId={eventId} rsvpId={row.rsvpId} orderIds={row.orderIds} />
        </React.Suspense>
        {row.viaLinkLabel ? (
          <Text style={styles.truthNote}>
            {row.cameWithName ? `Added by ${row.cameWithName} · ` : ""}Via {row.viaLinkLabel}
          </Text>
        ) : null}
        {row.invitationStatus === "invited" ? (
          <Text style={styles.truthNote}>Invite sent. We can&apos;t confirm it was delivered or opened.</Text>
        ) : null}
        <Text style={styles.sectionTitle}>Invitation history</Text>
        {row.attempts.length === 0 ? (
          <Text style={styles.detailMuted}>No send attempt recorded.</Text>
        ) : row.attempts.map((attempt, index) => (
          <View key={`${attempt.channel}-${index}`} style={styles.attemptRow}>
            <Text style={styles.attemptChannel}>{attempt.channel.toUpperCase()}</Text>
            <Text style={styles.attemptStatus}>
              {attempt.providerAccepted ? "Sent" : attempt.status.replaceAll("_", " ")}
              {attempt.reason !== null ? ` · ${attempt.reason.replaceAll("_", " ")}` : ""}
            </Text>
          </View>
        ))}
        {/* #4931: party and check-in live in the facts card; only the RSVP state is left here. */}
        {row.rsvpStatus !== null ? (
          <>
            <Text style={styles.sectionTitle}>Party and admission</Text>
            <Text style={styles.detailBody}>
              RSVP: {row.rsvpStatus.replaceAll("_", " ")}
              {row.rsvpApprovalStatus !== null ? ` · ${row.rsvpApprovalStatus.replaceAll("_", " ")}` : ""}
            </Text>
          </>
        ) : null}
        {isInviteeRow(row) ? (
          <InviteeActions row={row} disabled={actionsDisabled} pending={actionPending}
            onResend={(action, channels) => onPreviewAction(action, channels)} onRemove={onRemove}
            onTextFromMyPhone={onTextFromMyPhone} onCancel={onClose} />
        ) : null}
        {!isInviteeRow(row) && (row.canRemind || row.canRetry || row.canApprove || row.canDeny) ? (
          <View style={styles.actionButtons}>
            {row.canRemind ? <Button variant="primary" label={actionPending ? "Checking reminder…" : "Preview reminder"} disabled={actionsDisabled || actionPending} onPress={() => onPreviewAction("reminder")} /> : null}
            {row.canRetry ? <Button variant="secondary" label={actionPending ? "Checking retry…" : "Preview delivery retry"} disabled={actionsDisabled || actionPending} onPress={() => onPreviewAction("retry_delivery")} /> : null}
            {row.canApprove ? <Button variant="primary" label={actionPending ? "Saving…" : "Approve RSVP"} disabled={actionsDisabled || actionPending} onPress={() => onApproval("approve")} /> : null}
            {row.canDeny ? <Button variant="secondary" label="Deny RSVP" disabled={actionsDisabled || actionPending} onPress={() => onApproval("deny")} /> : null}
            {actionsDisabled ? <Text style={styles.detailMuted}>Refresh the guest list before taking action.</Text> : null}
          </View>
        ) : null}
        {row.orderIds.length > 0 ? (
          <View style={styles.orderLinks}>
            <Text style={styles.sectionTitle}>Orders</Text>
            {row.orderIds.map((orderId, index) => (
              row.guestList === true ? (
                <Button
                  key={orderId}
                  variant="secondary"
                  label={row.orderIds.length > 1 ? `Open guest-list ticket ${index + 1}` : "Open guest-list ticket"}
                  onPress={() => onOpenGuestListOrder(orderId)}
                />
              ) : (
                <Button key={orderId} variant="secondary" label={`Open order ${index + 1}`} onPress={() => onOpenOrder(orderId)} />
              )
            ))}
          </View>
        ) : null}
      </ScrollView>
    ) : null}
  </Sheet>
);

export interface GuestRosterExperienceProps {
  eventId: string;
  onBack: () => void;
  onOpenOrder: (orderId: string) => void;
  /** issue #3827 — guest-list tickets open on the guest page, not the sales order. */
  onOpenGuestListOrder?: (orderId: string) => void;
  /** dayId: the day chip the host is on (issue #3281), null for every day. */
  onExport: (input: { filter: GuestRosterFilter; search: string; sort: GuestRosterSort; dayId: string | null }) => void;
  /** issue #3827 — set only when the viewer may add guests (ADD_COMP_GUEST). */
  onAddGuests?: () => void;
  onOpenPrivateLinks?: () => void;
  /** issue #3281 — the event's time zone for booked starts (UTC when unknown). */
  timeZone?: string | null;
  /**
   * issue #3281 — an open-hours experience: offer the "Booked start" sort and
   * say that search finds a booked time or date.
   */
  showBookedStarts?: boolean;
  /**
   * issue #3281 — the offering's headcount words, as on the legacy screen:
   * "Guests" for events, "Travelers" for trips, "Spots" for experiences.
   */
  headcount?: { title: string; plural: string; singular: string };
  /** issue #2160 / #3281 — a multi-day event's days, and the day shown. */
  occurrences?: readonly PublicEventOccurrence[];
  dayLabels?: ReadonlyMap<string, string>;
  dayFilter?: string | null;
  onSelectDay?: (dayId: string | null) => void;
  /**
   * issue #3827 — guests added before tickets existed, saved only on this
   * phone. Set only when there are some and the viewer may add guests.
   */
  legacyReAdd?: { count: number; onReAdd: () => void } | null;
  /** The empty roster's "Share event link" action. */
  emptyShare?: { label: string; onPress: () => void } | null;
  /** #4764 — "Invite guests": web header button, phone pinned footer. */
  onInviteGuests?: () => void;
  /** #4764 — the event is over: the button shows, disabled. */
  inviteGuestsDisabled?: boolean;
  /** #4764 — shown at the top of the list (the invite send progress card). */
  topSlot?: React.ReactNode;
  /** #4764 — the prefilled text for "Text from my phone". */
  textFromMyPhoneBody?: string | null;
}

const DEFAULT_HEADCOUNT = { title: "Guests", plural: "guests", singular: "guest" } as const;
const NO_OCCURRENCES: readonly PublicEventOccurrence[] = [];
const NO_LABELS: ReadonlyMap<string, string> = new Map();


export const GuestRosterExperience: React.FC<GuestRosterExperienceProps> = ({
  eventId,
  onBack,
  onOpenOrder,
  onOpenGuestListOrder,
  onExport,
  onAddGuests,
  onOpenPrivateLinks,
  timeZone,
  showBookedStarts,
  headcount = DEFAULT_HEADCOUNT,
  occurrences = NO_OCCURRENCES,
  dayLabels = NO_LABELS,
  dayFilter = null,
  onSelectDay,
  legacyReAdd,
  emptyShare,
  onInviteGuests,
  inviteGuestsDisabled = false,
  topSlot,
  textFromMyPhoneBody,
}) => {
  const insets = useSafeAreaInsets();
  const [watch, setWatch] = useState<ListWatch>({}); // #5022
  const { isWideDesktop } = useResponsiveLayout();
  const largeText = isLargeText(useWindowDimensions().fontScale);
  const [filter, setFilter] = useState<GuestRosterFilter>("all");
  const [sort, setSort] = useState<GuestRosterSort>("action_priority");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selected, setSelected] = useState<GuestRosterRow | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [bulkAction, setBulkAction] = useState<"reminder" | "retry_delivery" | null>(null);
  const [actionPreview, setActionPreview] = useState<GuestRosterActionPreview | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<GuestRosterRow | null>(null);
  // Stays mounted after the first open so the dialog can animate closed.
  const [removeDialogMounted, setRemoveDialogMounted] = useState(false);
  useEffect(() => { if (removeTarget !== null) setRemoveDialogMounted(true); }, [removeTarget]);
  const [removePending, setRemovePending] = useState(false);
  const executeRequest = useRef<{ previewId: string; clientRequestId: string } | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim().length > 0 ? search : ""), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const sorts = showBookedStarts === true ? [...SORTS, BOOKED_START_SORT] : SORTS;
  const effectiveSort: GuestRosterSort = sort === "booked_start" && showBookedStarts !== true ? "action_priority" : sort;
  // issue #3281 — a day applies only on a multi-day event that has that day.
  const effectiveDay = occurrences.length > 1 && dayFilter !== null && occurrences.some((o) => o.id === dayFilter)
    ? dayFilter : null;
  const query = useGuestRoster({ eventId, enabled: true, filter, search: debouncedSearch, sort: effectiveSort, dayId: effectiveDay });
  const data = query.data;
  // #4764 — removed invites are not shown anywhere in the app.
  const rows = useMemo(() => visibleRosterRows(data?.rows ?? []), [data?.rows]);
  const isWeb = Platform.OS === "web";
  const summary = data?.summary;
  // #3682 closeout — followers invited by account are listed in the card above
  // the roster (same cached query the card reads). When they exist, the empty
  // roster must not claim nobody was invited.
  const accountInvitedCount = useOfferingAccountInvites(eventId).data?.counts.invited ?? 0;
  // #4830 — the offer's free tickets per order, for each guest's Free tag.
  const freeTickets = useEventFreeTickets(eventId);
  // #4830 F4 — "3 guests. 2 of 500 places used; 1 free guest outside capacity."
  const capacityFooter = guestsCapacityFooter(useEventGuestCapacity(eventId).data);
  const filtering = search.trim().length > 0 || filter !== "all" || effectiveDay !== null;
  const dayHeadCounts = useMemo<ReadonlyMap<string, number>>(
    () => new Map(Object.entries(summary?.days ?? {})),
    [summary?.days],
  );
  const headcountForCount = useCallback(
    (count: number): string => (count === 1 ? headcount.singular : headcount.plural),
    [headcount.plural, headcount.singular],
  );

  useEffect(() => {
    if (data === undefined) return;
    if (selected !== null) {
      const current = data.rows.find((row) => row.rosterKey === selected.rosterKey) ?? null;
      if (current !== selected) setSelected(current);
    }
    setSelectedKeys((current) => {
      const allowed = new Set(data.rows.filter((row) => row.canRemind || row.canRetry).map((row) => row.rosterKey));
      const next = new Set(Array.from(current).filter((key) => allowed.has(key)));
      return next.size === current.size ? current : next;
    });
  }, [data, selected]);
  useEffect(() => {
    if (selectedKeys.size === 0) setBulkAction(null);
  }, [selectedKeys]);

  // #4931 D1: everything but search lives behind the header's menu; an item without its flag or handler is omitted.
  const menuItems = useMemo<ScreenHeaderMenuItem[]>(() => {
    const items: ScreenHeaderMenuItem[] = [];
    if (data?.canBulkActions === true) {
      items.push({ key: "select", label: selectionMode ? "Finish selecting" : "Select guests", icon: "check", onPress: () => { setSelectionMode((value) => !value); setSelectedKeys(new Set()); setBulkAction(null); } });
    }
    items.push({ key: "filter", label: "Filter and sort", icon: "filter", onPress: () => setFiltersOpen(true) });
    if (data?.canExport === true && !query.isStaleTruth) {
      items.push({ key: "export", label: "Export guest list", icon: "download", onPress: () => onExport({ filter, search: debouncedSearch, sort: effectiveSort, dayId: effectiveDay }) });
    }
    if (onAddGuests !== undefined) items.push({ key: "add", label: "Add a guest", icon: "plus", onPress: onAddGuests });
    if (onOpenPrivateLinks !== undefined) items.push({ key: "links", label: "Private links", icon: "link", onPress: onOpenPrivateLinks });
    if (onInviteGuests !== undefined && isWeb) items.push({ key: "invite", label: "Invite guests", icon: "plus", onPress: onInviteGuests, testID: "guest-roster-invite-guests" });
    return items;
  }, [data?.canBulkActions, data?.canExport, debouncedSearch, effectiveDay, effectiveSort, filter, isWeb, onAddGuests, onExport, onInviteGuests, onOpenPrivateLinks, query.isStaleTruth, selectionMode]);

  const refresh = useCallback(() => { query.refreshFromFirstPage(); }, [query]);
  // issue #3281 — load more survives a roster change (stale cursor) on its own.
  const loadMore = useCallback(() => { void query.loadMore(); }, [query]);
  const previewAction = useCallback(async (action: "reminder" | "retry_delivery", targetRows?: GuestRosterRow[], channelOverride?: ("email" | "sms" | "push")[]) => {
    const targets = targetRows ?? (selected === null ? [] : [selected]);
    if (targets.length === 0 || query.isStaleTruth || query.isOffline) return;
    setActionPending(true); setActionMessage(null);
    const channels = Array.from(new Set(targets.flatMap((target) => target.attempts)
      .filter((attempt) => action === "reminder" || (attempt.status === "failed" && attempt.retryable))
      .map((attempt) => attempt.channel)));
    try {
      const preview = await previewGuestRosterAction({ eventId, action, rosterKeys: targets.map((target) => target.rosterKey), channels: channelOverride ?? (channels.length > 0 ? channels : ["email"]) });
      executeRequest.current = { previewId: preview.previewId, clientRequestId: createGuestRosterRequestId() };
      setActionPreview(preview);
    } catch {
      setActionMessage("This guest's status changed or the action is no longer available. Refresh and try again.");
      query.refreshFromFirstPage();
    } finally { setActionPending(false); }
  }, [eventId, query, selected]);

  const toggleSelected = useCallback((row: GuestRosterRow) => {
    const action = row.canRemind ? "reminder" : row.canRetry ? "retry_delivery" : null;
    if (action === null || (bulkAction !== null && bulkAction !== action)) return;
    setBulkAction((current) => current ?? action);
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (next.has(row.rosterKey)) next.delete(row.rosterKey); else next.add(row.rosterKey);
      if (next.size === 0) setBulkAction(null);
      return next;
    });
  }, [bulkAction]);

  const executeAction = useCallback(async () => {
    if (actionPreview === null || query.isStaleTruth || query.isOffline) return;
    setActionPending(true); setActionMessage(null);
    const request = executeRequest.current?.previewId === actionPreview.previewId
      ? executeRequest.current
      : { previewId: actionPreview.previewId, clientRequestId: createGuestRosterRequestId() };
    executeRequest.current = request;
    try {
      await executeGuestRosterAction(request);
      setActionMessage("Sending now. The guest list updates once it's sent.");
      executeRequest.current = null;
      setActionPreview(null);
      setSelectedKeys(new Set()); setBulkAction(null); setSelectionMode(false);
      query.refreshFromFirstPage();
    } catch { setActionMessage("We couldn't confirm the queue result. Retry to check safely without creating a second send."); }
    finally { setActionPending(false); }
  }, [actionPreview, query]);

  const showToast = useCallback((kind: "success" | "info", message: string) => {
    const id = nextToastEntryId();
    useToastStore.getState().upsert({ id, kind, message, onDismiss: () => useToastStore.getState().remove(id) });
  }, []);

  const confirmRemove = useCallback(async () => {
    const target = removeTarget;
    if (target === null) return;
    setRemovePending(true);
    try {
      const { removeInvite } = await loadInvitesKit();
      await removeInvite({ eventId, rosterKey: target.rosterKey, clientRequestId: createGuestRosterRequestId() });
      showToast("success", removeGuestDone(target.displayName));
    } catch (error) {
      // InviteSendError lives in the invite chunk; match it by its name and code.
      const statusChanged = error instanceof Error && error.name === "InviteSendError"
        && (error as Error & { code?: unknown }).code === "status_changed";
      showToast("info", statusChanged
        ? REMOVE_GUEST_STATUS_CHANGED
        : "Couldn't remove this guest. Try again.");
    } finally {
      setRemovePending(false);
      setRemoveTarget(null);
      setSelected(null);
      query.refreshFromFirstPage();
    }
  }, [eventId, query, removeTarget, showToast]);

  // #4931 D6 / G1: tap the circle to check the row in; Undo for 5 s. A failure leaves the circle as it was.
  const [checkInKey, setCheckInKey] = useState<string | null>(null);
  // #5022 — the guest's loyalty card, once they're in.
  const [loyaltyFor, setLoyaltyFor] = useState<DoorLoyaltyGuest | null>(null);
  const handleCheckIn = useCallback(async (row: GuestRosterRow) => {
    if (checkInKey !== null) return;
    setCheckInKey(row.rosterKey);
    setLoyaltyFor(null); // The last guest's card goes before the next check-in starts.
    try {
      const outcome = await checkInRosterRow(eventId, row.rosterKey);
      if (outcome.result === "success" || outcome.result === "duplicate") setLoyaltyFor({ ref: row.rosterKey });
      if (outcome.result !== "success") {
        showToast("info", rosterCheckInRefusalCopy(outcome.result));
        return;
      }
      const checkInId = outcome.checkInId;
      const id = nextToastEntryId();
      useToastStore.getState().upsert({
        id,
        kind: "success",
        message: `${row.displayName} checked in`,
        autoDismissMs: 5000,
        onDismiss: () => useToastStore.getState().remove(id),
        testID: "roster-check-in-toast",
        ...(checkInId === null ? {} : {
          action: {
            label: "Undo",
            onPress: () => {
              useToastStore.getState().remove(id);
              setLoyaltyFor((now) => (now?.ref === row.rosterKey ? null : now));
              void undoRosterCheckIn(checkInId)
                .then(() => query.refreshFromFirstPage())
                .catch(() => showToast("info", "Couldn't undo. Try again from the guest's details."));
            },
          },
        }),
      });
    } catch {
      const id = nextToastEntryId();
      useToastStore.getState().upsert({ id, kind: "error", message: "Couldn't check in. Try again.", onDismiss: () => useToastStore.getState().remove(id) });
    } finally {
      setCheckInKey(null);
      query.refreshFromFirstPage();
    }
  }, [checkInKey, eventId, query, showToast]);

  const closePreview = useCallback(() => {
    executeRequest.current = null;
    setActionPreview(null);
  }, []);

  useEffect(() => {
    if (!query.isStaleTruth && !query.isOffline) return;
    executeRequest.current = null;
    setActionPreview(null);
  }, [query.isOffline, query.isStaleTruth]);

  const setApproval = useCallback(async (decision: "approve" | "deny") => {
    if (selected === null || query.isStaleTruth || query.isOffline) return;
    setActionPending(true); setActionMessage(null);
    try {
      await setGuestRosterRsvpApproval({ eventId, rosterKey: selected.rosterKey, decision, clientRequestId: createGuestRosterRequestId() });
      setActionMessage(decision === "approve" ? "RSVP approved." : "RSVP denied.");
      setSelected(null); query.refreshFromFirstPage();
    } catch (error) {
      // issue #3047 — this catch discarded the error entirely and asserted a
      // cause it had not checked: "The RSVP changed before this action." For the
      // TERMINAL 404 business_set_rsvp_guest_status returns in production today
      // that is simply false, and it invited an unbounded retry against a
      // function the server does not have. Read the real failure; only refetch
      // when a refetch could actually change the outcome.
      setActionMessage(
        rsvpRpcFailureCopy(error, decision === "approve" ? "approve this RSVP" : "decline this RSVP"),
      );
      if (isRetryableRsvpRpcFailure(error)) query.refreshFromFirstPage();
    }
    finally { setActionPending(false); }
  }, [eventId, query, selected]);

  const formRequestRow = (
    <React.Suspense fallback={null}>
      <GuestFormRequestRow eventId={eventId} />
    </React.Suspense>
  );

  return (
    <View style={[styles.host, { paddingTop: insets.top, backgroundColor: color.canvas }]} {...watch}>
      <ScreenHeader
        testID="guest-roster-header"
        leading="close"
        onLeadingPress={onBack}
        title={headcount.title}
        subtitle={query.isFetching ? "Refreshing…" : summary !== undefined ? `${summary.guests ?? summary.all} ${headcountForCount(summary.guests ?? summary.all)}` : undefined}
        live
        actions={[{ icon: "search", label: `Search ${headcount.plural}`, onPress: () => setSearchOpen((value) => !value), testID: "guest-roster-search" }]}
        menu={menuItems}
      />

      {largeText ? null : formRequestRow}

      {data !== undefined && (query.isStaleTruth || query.isOffline || query.isRefetchError) ? (
        <View style={styles.freshnessBanner} accessibilityRole="alert">
          <Text style={styles.freshnessTitle}>{query.isOffline ? "You're offline" : "Guest list may be out of date"}</Text>
          <Text style={styles.freshnessBody}>
            {query.isOffline ? "Last-known guests are shown. Reconnect, then refresh before taking action." : "Last-known guests are shown. Refresh before taking action."}
          </Text>
          <Button variant="secondary" label="Refresh" onPress={refresh} />
        </View>
      ) : null}

      {searchOpen ? (
        <View style={[styles.searchWrap, styles.searchOuter]}>
            <View style={styles.searchRow}>
              <View style={styles.searchField}>
                <Input value={search} onChangeText={setSearch} placeholder={showBookedStarts === true ? "Name, contact, order, or booked time (7:30 pm, Dec 10)" : "Name, permitted contact, or order reference"} variant="text" />
              </View>
              <Button variant="ghost" size="sm" label="Cancel" onPress={() => { setSearch(""); setSearchOpen(false); }} testID="guest-roster-search-cancel" />
            </View>
          </View>
      ) : null}

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.content, isWideDesktop && styles.contentDesktop, { paddingBottom: insets.bottom + 80 }]}
        refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={refresh} tintColor={color.accent} />}
        keyboardShouldPersistTaps="handled"
      >
        {/* #4931: a long form name in large text scrolls with the guests, so it cannot push them off the screen. */}
        {largeText ? formRequestRow : null}
        {!searchOpen ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow} testID="guest-roster-chips">
            {CHIP_FILTERS.map((chip) => (
              <CountChip key={chip.key} label={chip.label} selected={filter === chip.key}
                count={summary === undefined ? null : chip.key === "all" ? summary.all : chip.key === "confirmed" ? summary.confirmed : chip.key === "no_response" ? summary.notResponded : chip.key === "needs_attention" ? summary.needsAttention : chip.key === "checked_in" ? summary.checkedIn ?? null : null}
                onPress={() => setFilter(chip.key)} />
            ))}
          </ScrollView>
        ) : null}

        {topSlot ?? null}

        <AccountInviteSummaryCard eventId={eventId} />

        {onSelectDay !== undefined ? (
          <GuestDayChips
            occurrences={occurrences}
            dayLabels={dayLabels}
            dayHeadCounts={dayHeadCounts}
            dayFilter={effectiveDay}
            onSelectDay={onSelectDay}
            allAccessibilityLabel={`All ${headcount.plural}`}
            headcountLabelForCount={headcountForCount}
          />
        ) : null}

        {legacyReAdd !== null && legacyReAdd !== undefined && legacyReAdd.count > 0 ? (
          <View style={styles.legacyBanner} testID="issue-3827-legacy-comps-banner">
            <Text style={styles.legacyBannerText}>{legacyReAddText(legacyReAdd.count)}</Text>
            <Button
              label="Re-add"
              onPress={legacyReAdd.onReAdd}
              variant="secondary"
              size="sm"
              accessibilityLabel="Re-add the guests saved on this phone"
            />
          </View>
        ) : null}

        {query.isLoading ? (
          <View style={styles.stateCard} accessibilityRole="progressbar">
            <Text style={styles.stateTitle}>Loading guest status…</Text>
            <Text style={styles.stateBody}>Matching invitations, RSVPs, tickets, and outcomes.</Text>
          </View>
        ) : query.isError ? (
          <View style={styles.stateCard}>
            <EmptyState illustration="ticket" title="Couldn't load guests" description="Nothing has been changed. Check your connection and try again." cta={{ label: "Try again", onPress: refresh, variant: "primary" }} />
          </View>
        ) : data === undefined || rows.length === 0 ? (
          <View style={styles.stateCard}>
            <EmptyState
              illustration={filtering ? "search" : "ticket"}
              title={filtering ? `No matching ${headcount.plural}` : accountInvitedCount > 0 ? `No other ${headcount.plural} yet` : `No ${headcount.plural} yet`}
              description={filtering
                ? "Try a different search or filter."
                : accountInvitedCount > 0
                  ? "Followers invited through Mingla are listed above. RSVPs and ticket buyers will appear here as they arrive."
                  : "Invited people, RSVPs, and ticket buyers will appear here as real evidence arrives."}
              cta={filtering
                ? { label: "Clear filters", onPress: () => { setSearch(""); setFilter("all"); if (effectiveDay !== null) onSelectDay?.(null); }, variant: "secondary" }
                : emptyShare !== null && emptyShare !== undefined
                  ? { label: emptyShare.label, onPress: emptyShare.onPress, variant: "primary" }
                  : undefined}
            />
          </View>
        ) : (
          <View style={[styles.list, isWideDesktop && styles.listDesktop]}>
            <View style={styles.listCard}>
            {rows.map((row, index) => <React.Fragment key={row.rosterKey}>{index > 0 ? <View style={styles.separator} /> : null}<RosterRow row={row} eventId={eventId} checkInBusy={checkInKey === row.rosterKey} onCheckIn={(target) => void handleCheckIn(target)} onOpenLoyalty={(target) => setLoyaltyFor({ ref: target.rosterKey, opened: true })} setWatch={setWatch} timeZone={timeZone ?? null} freeTag={guestFreeTagForOrders(freeTickets.data, row.orderIds)} selectionMode={selectionMode} selected={selectedKeys.has(row.rosterKey)}
              onPress={() => { if (selectionMode) toggleSelected(row); else setSelected(row); }} /></React.Fragment>)}
            </View>
            {query.isFetchNextPageError ? (
              <View style={styles.loadMoreState} accessibilityRole="alert">
                <Text style={styles.detailMuted}>Couldn’t load more guests.</Text>
                <Button variant="secondary" label="Refresh list" onPress={refresh} />
              </View>
            ) : query.hasNextPage ? (
              <View style={styles.loadMoreState}>
                <Button variant="secondary" label={query.isFetchingNextPage ? "Loading more guests" : "Load more guests"}
                  disabled={query.isFetchingNextPage} onPress={loadMore} />
              </View>
            ) : null}
            {capacityFooter !== null ? (
              <Text style={styles.detailMuted} testID="guest-roster-capacity-footer">{capacityFooter}</Text>
            ) : null}
          </View>
        )}
      </ScrollView>

      <DoorLoyalty part="DoorLoyaltySlot" eventId={eventId} checkIn={loyaltyFor} onClose={() => setLoyaltyFor(null)} bottomInset={insets.bottom} />

      <FitSheet visible={filtersOpen} onClose={() => setFiltersOpen(false)}>
        <View style={styles.filterSheet}>
          <Text style={styles.sheetTitle}>Filter guests</Text>
          <View style={styles.optionWrap}>
            {FILTERS.map((item) => (
              <Pressable key={item.key} accessibilityRole="button" accessibilityLabel={`Filter guests by ${item.label}`} accessibilityState={{ selected: filter === item.key }} onPress={() => { setFilter(item.key); setFiltersOpen(false); }} style={[styles.option, filter === item.key && styles.optionSelected]}>
                <Text style={styles.optionText}>{item.label}</Text>
              </Pressable>
            ))}
          </View>
          <Text style={styles.sheetTitle}>Sort</Text>
          <View style={styles.optionWrap}>
            {sorts.map((item) => (
              <Pressable key={item.key} accessibilityRole="button" accessibilityLabel={`Sort guests by ${item.label}`} accessibilityState={{ selected: effectiveSort === item.key }} onPress={() => { setSort(item.key); setFiltersOpen(false); }} style={[styles.option, effectiveSort === item.key && styles.optionSelected]}>
                <Text style={styles.optionText}>{item.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      </FitSheet>

      <GuestDetailSheet row={selected} eventId={eventId} timeZone={timeZone ?? null} freeTag={selected === null ? null : guestFreeTagForOrders(freeTickets.data, selected.orderIds)} onClose={() => { setSelected(null); setActionPreview(null); setActionMessage(null); }} onOpenOrder={onOpenOrder}
        onOpenGuestListOrder={onOpenGuestListOrder ?? onOpenOrder}
        actionsDisabled={query.isStaleTruth || query.isOffline} actionPending={actionPending}
        onPreviewAction={(action, channels) => { void previewAction(action, undefined, channels); }} onApproval={(decision) => { void setApproval(decision); }}
        onRemove={() => { if (selected !== null) setRemoveTarget(selected); }}
        onTextFromMyPhone={textFromMyPhoneBody ? (phone) => { void loadInvitesKit().then((kit) => kit.openTextFromMyPhone(phone, textFromMyPhoneBody)); } : undefined} />
      {removeDialogMounted ? (
        <React.Suspense fallback={null}>
          <LazyConfirmDialog visible={removeTarget !== null} onClose={() => { if (!removePending) setRemoveTarget(null); }}
            onConfirm={() => confirmRemove()} title={REMOVE_GUEST_TITLE}
            description={removeTarget !== null ? removeGuestBody(removeTarget.displayName) : ""}
            confirmLabel="Remove" cancelLabel="Cancel" destructive confirmLoading={removePending}
            confirmTestID="guest-roster-remove-confirm" />
        </React.Suspense>
      ) : null}
      {onInviteGuests !== undefined && !isWeb && !selectionMode ? (
        <View style={[styles.inviteFooter, { paddingBottom: Math.max(insets.bottom, space[2]) }]} testID="guest-roster-invite-footer">
          <Button variant="primary" label="Invite guests" fullWidth disabled={inviteGuestsDisabled}
            onPress={onInviteGuests} testID="guest-roster-invite-guests" />
        </View>
      ) : null}
      {selectionMode && selectedKeys.size > 0 && bulkAction !== null ? (
        <View style={[styles.bulkBar, { paddingBottom: Math.max(insets.bottom, space[2]) }]} accessibilityRole="toolbar">
          <Text style={styles.bulkCount}>{selectedKeys.size} selected</Text>
          <Button variant="primary" label={bulkAction === "reminder" ? "Preview reminders" : "Preview retries"}
            disabled={query.isStaleTruth || query.isOffline || actionPending}
            onPress={() => { const rows = data?.rows.filter((row) => selectedKeys.has(row.rosterKey)) ?? []; void previewAction(bulkAction, rows); }} />
        </View>
      ) : null}
      <Sheet visible={actionPreview !== null} onClose={closePreview} snapPoint="half">
        {actionPreview !== null ? <View style={styles.filterSheet}>
          <Text style={styles.sheetTitle}>Confirm guest action</Text>
          <Text style={styles.detailBody}>{actionPreview.reachableCount} reachable · {actionPreview.suppressedCount} suppressed · {actionPreview.skippedCount} skipped</Text>
          <Text style={styles.detailBody}>Estimated cost: {actionPreview.currency === null ? "No paid channel cost" : `${actionPreview.currency} ${(actionPreview.estimatedCostMinor/100).toFixed(2)}`}</Text>
          <Button variant="primary" label={actionPending ? "Queueing…" : "Queue action"} disabled={actionPending || query.isStaleTruth || query.isOffline} onPress={() => { void executeAction(); }} />
          <Button variant="secondary" label="Cancel" disabled={actionPending} onPress={closePreview} />
        </View> : null}
      </Sheet>
      {actionMessage !== null ? <View style={styles.actionNotice} accessibilityRole="alert"><Text style={styles.detailBody}>{actionMessage}</Text></View> : null}
    </View>
  );
};

const styles = StyleSheet.create({
  host: { flex: 1 },
  searchWrap: { paddingBottom: space[1] },
  searchOuter: { paddingHorizontal: space[4] },
  searchRow: { flexDirection: "row", alignItems: "center", gap: space[2] },
  searchField: { flex: 1, minWidth: 0 },
  chipRow: { gap: space[2], paddingVertical: space[1] },
  chip: { minHeight: 34, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, borderRadius: radiusTokens.full, backgroundColor: color.fill.inset },
  chipOn: { backgroundColor: color.textStrong },
  chipZero: { opacity: 0.6 },
  chipLabel: { color: color.text1, fontSize: 14, fontWeight: "500" },
  chipLabelOn: { color: color.canvas },
  chipCount: { color: color.text3, fontSize: 14, fontWeight: "500", fontVariant: ["tabular-nums"] },
  chipCountOn: { color: color.canvas },
  listCard: { borderRadius: 18, backgroundColor: color.fill.tile, overflow: "hidden" },
  separator: { height: StyleSheet.hairlineWidth, backgroundColor: color.line, marginLeft: 66 },
  row: { minHeight: 64, flexDirection: "row", alignItems: "center", gap: 12, paddingTop: 10, paddingRight: 12, paddingBottom: 10, paddingLeft: 14 },
  rowLoyalty: { alignSelf: "flex-start", marginTop: space[2] },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  metaLine: { flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 },
  checkCircle: { width: 30, height: 30, borderRadius: 15, borderWidth: 1.5, borderColor: color.lineStrong, alignItems: "center", justifyContent: "center" },
  checkCircleOn: { backgroundColor: color.success, borderColor: color.success },
  checkTick: { color: color.textStrong, fontSize: 16, fontWeight: "800", lineHeight: 18 },
  factsCard: { borderRadius: 18, backgroundColor: color.fill.tile, padding: space[4], gap: space[3] },
  factRow: { flexDirection: "row", justifyContent: "space-between", gap: space[3] },
  factLabel: { color: color.text2, fontSize: 14, flexShrink: 0 },
  factValue: { color: color.text1, fontSize: 14, fontWeight: "600", flex: 1, textAlign: "right", minWidth: 0 },
  selectionMark: { color: color.textStrong, fontSize: 22, width: 24, textAlign: "center" },
  freshnessBanner: { marginHorizontal: space[4], marginBottom: space[2], padding: space[4], borderRadius: radiusTokens.md, borderWidth: StyleSheet.hairlineWidth, borderColor: color.warning, backgroundColor: color.warningTint, gap: space[1] },
  freshnessTitle: { color: color.text1, fontSize: 14, fontWeight: "800" },
  freshnessBody: { color: color.text2, fontSize: 13, lineHeight: 18 },
  scroll: { flex: 1 },
  content: { paddingHorizontal: space[4], gap: space[4] },
  contentDesktop: { width: "100%", maxWidth: 1180, alignSelf: "center", paddingHorizontal: space[7] },
  list: { gap: space[2] },
  listDesktop: { gap: space[2] },
  loadMoreState: { alignItems: "center", gap: space[2], paddingVertical: space[4] },
  avatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: color.fill.inset },
  avatarFallback: { width: 40, height: 40, borderRadius: 20, backgroundColor: color.accentLine, borderWidth: StyleSheet.hairlineWidth, borderColor: color.accentLine, alignItems: "center", justifyContent: "center" },
  avatarText: { color: color.text1, fontSize: 15, fontWeight: "800" },
  rowMain: { flex: 1, minWidth: 0, gap: 3 },
  rowTitleLine: { flexDirection: "row", alignItems: "center", gap: space[2], minWidth: 0 },
  rowName: { color: color.text1, fontSize: 15, lineHeight: 20, fontWeight: "600", flex: 1, minWidth: 0 },
  rowTime: { color: color.text3, fontSize: 12, flexShrink: 0 },
  rowContact: { color: color.text2, fontSize: 13 },
  rowMeta: { color: color.text2, fontSize: 13, flexShrink: 1, minWidth: 0 },
  pressed: { opacity: 0.72 },
  stateCard: { minHeight: 250, alignItems: "center", justifyContent: "center", padding: space[7] },
  stateTitle: { color: color.text1, fontSize: 17, fontWeight: "800", textAlign: "center" },
  stateBody: { color: color.text2, fontSize: 14, textAlign: "center", marginTop: space[1] },
  filterSheet: { padding: space[6], gap: space[4] },
  sheetTitle: { color: color.text1, fontSize: 18, fontWeight: "800" },
  optionWrap: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  option: { borderRadius: radiusTokens.full, borderWidth: StyleSheet.hairlineWidth, borderColor: color.line, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: color.fill.inset },
  optionSelected: { borderColor: color.accent, backgroundColor: color.accentLine },
  optionText: { color: color.text1, fontSize: 13, fontWeight: "700" },
  detailContent: { padding: space[6], paddingBottom: 80, gap: space[4] },
  detailHero: { flexDirection: "row", alignItems: "center", gap: space[4] },
  detailIdentity: { flex: 1, gap: 3 },
  detailName: { color: color.text1, fontSize: 17, lineHeight: 22, fontWeight: "600" },
  detailContact: { color: color.text2, fontSize: 14 },
  detailPills: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  truthNote: { color: color.text2, fontSize: 13, lineHeight: 19, padding: space[4], borderRadius: radiusTokens.md, backgroundColor: color.infoTint },
  sectionTitle: { color: color.text1, fontSize: 15, fontWeight: "800", marginTop: space[2] },
  detailMuted: { color: color.text3, fontSize: 14 },
  detailBody: { color: color.text2, fontSize: 14, lineHeight: 20 },
  attemptRow: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.line, paddingVertical: space[2], gap: 3 },
  attemptChannel: { color: color.text3, fontSize: 11, fontWeight: "800", letterSpacing: 0.8 },
  attemptStatus: { color: color.text2, fontSize: 14, textTransform: "capitalize" },
  orderLinks: { gap: space[2] },
  actionButtons: { gap: space[2], marginTop: space[2] },
  actionNotice: { position: "absolute", left: space[4], right: space[4], bottom: space[7], padding: space[4], borderRadius: radiusTokens.md, backgroundColor: color.fill.tile, borderWidth: StyleSheet.hairlineWidth, borderColor: color.line },
  bulkBar: { position: "absolute", left: 0, right: 0, bottom: 0, minHeight: 72, paddingHorizontal: space[4], paddingTop: space[2], flexDirection: "row", alignItems: "center", gap: space[4], backgroundColor: color.canvas, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line },
  bulkCount: { flex: 1, color: color.text1, fontSize: 14, fontWeight: "800" },
  legacyBanner: { gap: space[2], padding: space[4] - 2, borderRadius: radiusTokens.md, borderWidth: 1, borderColor: color.lineStrong, backgroundColor: color.fill.tabOn },
  legacyBannerText: { fontSize: 13, lineHeight: 18, color: color.text1 },
  inviteFooter: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: space[4], paddingTop: space[2], backgroundColor: color.canvas, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line },
  inviteLink: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start" },
  inviteLinkText: { fontSize: 14, fontWeight: "600", color: color.text1, textDecorationLine: "underline" },
});

export default GuestRosterExperience;
