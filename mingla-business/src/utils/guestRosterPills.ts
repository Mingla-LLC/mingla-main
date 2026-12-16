/**
 * issue #3281 — the legacy guests screen's row pills and banner sentence, as
 * pure rules for the server roster (GuestRosterExperience) and its tests.
 */
import type { PillVariant } from "../components/ui/Pill";
import type { GuestRosterInvitationStatus, GuestRosterPrimaryStatus, GuestRosterRow } from "../types/guestRoster";
import { GUEST_ROSTER_INVITATION_LABELS, GUEST_ROSTER_PRIMARY_LABELS } from "../types/guestRoster";
import { PAYMENT_METHOD_PILLS } from "./paymentMethodLabels";

/**
 * issue #3281 — the legacy guests screen's check-in pill, from the server's
 * own counts: "Not checked in", "2 of 3 checked in", "All checked in", and
 * "Checked in" for a door sale (checked in when it is sold). null when the row
 * holds no live ticket (an RSVP, a refund), as on the legacy screen.
 */
export const rosterCheckInPill = (
  row: Pick<GuestRosterRow, "rosterKey" | "party" | "paymentMethods">,
): { label: string; variant: PillVariant } | null => {
  const live = row.party.activeTickets;
  const checked = Math.min(row.party.checkedIn, live);
  if (live <= 0) return null;
  if (checked === 0) return { label: "Not checked in", variant: "draft" };
  if (checked < live) return { label: `${checked} of ${live} checked in`, variant: "accent" };
  const doorOnly = row.rosterKey.startsWith("order:") && (row.paymentMethods ?? []).length > 0;
  return { label: doorOnly ? "Checked in" : "All checked in", variant: "info" };
};

/** issue #3281 — the door payment pill ("Cash", "Tap", …); null when online only. */
export const rosterPaymentPill = (row: Pick<GuestRosterRow, "paymentMethods">): string | null => {
  const labels = (row.paymentMethods ?? [])
    .map((method) => PAYMENT_METHOD_PILLS[method])
    .filter((label): label is string => typeof label === "string");
  return labels.length === 0 ? null : labels.join(" · ");
};

/** issue #3827 — the legacy screen's re-add sentence, unchanged. */
export const legacyReAddText = (count: number): string =>
  `${count} ${count === 1 ? "guest" : "guests"} you added before this update ${count === 1 ? "is" : "are"} saved only on this phone and ${count === 1 ? "has" : "have"} no ticket. Re-add them to send real tickets.`;

/**
 * issue #3281 (tester P0-1) — the export toast never presents a short file as
 * complete: the server's omitted count (biz_get_brand_people_export_job) is
 * named when anyone was left out.
 */
export const guestRosterExportReadyMessage = (omitted: unknown): string => {
  const n = typeof omitted === "number" && Number.isInteger(omitted) && omitted > 0 ? omitted : 0;
  return n === 0
    ? "Guest export ready."
    : `Guest export ready. ${n} ${n === 1 ? "guest is" : "guests are"} not in the file.`;
};

/**
 * #4764 — plain guest-list labels. Overrides the roster's raw status words
 * for the states a host meets on an invite list; every other status keeps its
 * label from GUEST_ROSTER_PRIMARY_LABELS.
 */
export const ROSTER_STATUS_LABEL_OVERRIDES: Readonly<Partial<Record<GuestRosterPrimaryStatus, string>>> = {
  invite_failed: "Couldn't send",
  suppressed_or_skipped: "Skipped",
  not_responded: "Not responded",
  not_sent: "Not sent",
  sending: "Sending",
  going: "Going",
  awaiting_approval: "Waiting for you",
  declined: "Can't go",
};

export const rosterStatusLabel = (status: GuestRosterPrimaryStatus): string =>
  ROSTER_STATUS_LABEL_OVERRIDES[status] ?? GUEST_ROSTER_PRIMARY_LABELS[status];

/** #4764 — the invitation pill words, matching the status labels above. */
export const rosterInvitationLabel = (status: GuestRosterInvitationStatus): string | null =>
  status === "failed" ? "Couldn't send"
    : status === "suppressed_or_skipped" ? "Skipped"
      : status === "not_sent" ? "Not sent"
        : GUEST_ROSTER_INVITATION_LABELS[status];

/** #4764 — removed invites stay in the server roster but never show in the app. */
export const visibleRosterRows = <T extends Pick<GuestRosterRow, "primaryStatus">>(rows: readonly T[]): T[] =>
  rows.filter((row) => row.primaryStatus !== "removed");

/** #4764 — an invitee row the host can resend to or remove (a Book person with an open invite). */
export const isInviteeRow = (row: Pick<GuestRosterRow, "rosterKey" | "primaryStatus">): boolean =>
  row.rosterKey.startsWith("person:") &&
  (row.primaryStatus === "invite_failed" || row.primaryStatus === "not_responded" ||
    row.primaryStatus === "not_sent" || row.primaryStatus === "suppressed_or_skipped");

/**
 * #4764 — "Resend": Couldn't send retries the failed delivery, Not responded
 * sends a reminder. null when neither applies (or the server says no).
 */
export const inviteResendAction = (
  row: Pick<GuestRosterRow, "primaryStatus" | "canRetry" | "canRemind">,
): "retry_delivery" | "reminder" | null => {
  if (row.primaryStatus === "invite_failed" && row.canRetry) return "retry_delivery";
  if (row.primaryStatus === "not_responded" && row.canRemind) return "reminder";
  return null;
};

const OPT_OUT_REASONS = new Set(["opted_out", "opt_out", "unsubscribed", "stop", "sms_opt_out", "suppressed"]);

/** #4764 — the last failure was an opt-out (STOP): never offer "Text from my phone". */
export const inviteFailureIsOptOut = (row: Pick<GuestRosterRow, "attempts">): boolean =>
  row.attempts.some((attempt) =>
    attempt.status === "suppressed" || (attempt.reason !== null && OPT_OUT_REASONS.has(attempt.reason)));

/** #4764 — a phone-looking contact label (E.164 or digits), for "Text from my phone". */
export const rosterPhoneContact = (row: Pick<GuestRosterRow, "contactLabel">): string | null => {
  const value = row.contactLabel?.trim() ?? "";
  return /^\+?[0-9 ()-]{7,}$/.test(value) ? value.replace(/[ ()-]/g, "") : null;
};

// [TRANSITIONAL] Exit condition: Seth approves the words on #4764.
export const REMOVE_GUEST_TITLE = "Remove guest?";
export const removeGuestBody = (name: string): string =>
  `${name}'s invite link stops working. They aren't notified.`;
export const REMOVE_GUEST_STATUS_CHANGED = "This guest's status changed, so they weren't removed. The list is up to date.";
export const removeGuestDone = (name: string): string => `${name} was removed from the guest list.`;

/** #4764 — Invite guests is disabled once the event is over (or cancelled). */
export const inviteGuestsDisabledFor = (status: string | null): boolean =>
  status === "past" || status === "cancelled";

/** #4931 D2: the dot colour a roster row's status line shows. Exhaustive: a new status is a compile error. */
export type RosterStatusDot = "success" | "warning" | "errorText" | "text3";

export const rosterStatusDot = (status: GuestRosterPrimaryStatus): RosterStatusDot => {
  switch (status) {
    case "bought_ticket":
    case "going":
    case "existing_rsvp":
    case "existing_buyer":
      return "success";
    case "awaiting_approval":
    case "waitlisted":
    case "maybe":
    case "sending":
    case "not_responded":
    case "not_sent":
    case "unlinked_guest":
      return "warning";
    case "invite_failed":
    case "denied":
    case "refunded":
    case "cancelled":
      return "errorText";
    case "declined":
    case "transferred":
    case "removed":
    case "suppressed_or_skipped":
      return "text3";
    default: {
      const unreachable: never = status;
      return unreachable;
    }
  }
};
