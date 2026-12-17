import type { DoorPaymentMethod } from "./doorSales";

export type GuestRosterPrimaryStatus =
  | "bought_ticket"
  | "going"
  | "awaiting_approval"
  | "waitlisted"
  | "maybe"
  | "declined"
  | "denied"
  | "refunded"
  | "cancelled"
  | "transferred"
  | "not_responded"
  | "removed"
  | "existing_rsvp"
  | "existing_buyer"
  | "unlinked_guest"
  | "not_sent"
  | "sending"
  | "invite_failed"
  | "suppressed_or_skipped";

export type GuestRosterInvitationStatus =
  | "not_sent"
  | "sending"
  | "invited"
  | "failed"
  | "suppressed_or_skipped"
  | "removed"
  | "none";

export type GuestRosterFilter =
  | "all"
  | "needs_attention"
  | "no_response"
  | "confirmed"
  | "checked_in"
  | "not_checked_in"
  | "delivery_failed"
  | "removed"
  | "going"
  | "maybe"
  | "awaiting_approval"
  | "waitlisted"
  | "declined"
  | "denied"
  | "bought_ticket"
  | "refunded"
  | "cancelled"
  | "transferred";

export type GuestRosterSort =
  | "action_priority"
  | "name_asc"
  | "name_desc"
  | "recent_first"
  /** issue #3281 item 7 — earliest booked start first, guests with none last. */
  | "booked_start";

export interface GuestRosterChannelAttempt {
  channel: "email" | "sms" | "push";
  status: "queued" | "sending" | "sent" | "delivered" | "failed" | "suppressed";
  providerAccepted: boolean;
  retryable: boolean;
  reason: string | null;
  occurredAt: string | null;
}

export interface GuestRosterPartySummary {
  size: number;
  activeTickets: number;
  refundedTickets: number;
  transferredTickets: number;
  checkedIn: number;
}

export interface GuestRosterRow {
  rosterKey: string;
  personId: string | null;
  displayName: string;
  avatarUrl: string | null;
  contactLabel: string | null;
  primaryStatus: GuestRosterPrimaryStatus;
  invitationStatus: GuestRosterInvitationStatus;
  invitationLabel: string | null;
  attempts: GuestRosterChannelAttempt[];
  party: GuestRosterPartySummary;
  rsvpId: string | null;
  rsvpStatus: "going" | "not_going" | "waitlisted" | "maybe" | null;
  rsvpApprovalStatus: "pending" | "approved" | "denied" | null;
  orderIds: string[];
  /**
   * issue #3281 — the guest-chosen start(s) of this person's paid orders
   * (orders.booked_start_at), distinct and in order, from biz_guest_roster_list
   * itself; [] when none. Optional: a server without #3281 item 7 omits it.
   */
  bookedStarts?: string[];
  latestActivityAt: string;
  checkedIn: boolean;
  canRemind: boolean;
  canRetry: boolean;
  canApprove: boolean;
  canDeny: boolean;
  isExportable: boolean;
  /**
   * issue #3827 — every live ticket of this row is a guest-list (comp) ticket.
   * Absent on rows from before the #3827 roster re-emit; read as false.
   */
  guestList?: boolean;
  /** Issue #3827 — host-visible attribution for a private ticket link. */
  viaLinkLabel?: string | null;
  /** Issue #3827 — named guest's group lead, when this person came with one. */
  cameWithName?: string | null;
  /**
   * issue #3281 — the door payment methods of this row's orders (cash, manual,
   * card_reader, pay_code, tap_to_pay), [] for online-only rows. Optional: a
   * server before 20290113003281 omits it.
   */
  paymentMethods?: DoorPaymentMethod[];
  /** issue #3281 — the event days this row's passes name; [] = every day. */
  eventDateIds?: string[];
}

export interface GuestRosterSummary {
  all: number;
  notResponded: number;
  confirmed: number;
  needsAttention: number;
  invited: number;
  notSent: number;
  sending: number;
  inviteFailed: number;
  watermark: number;
  /** #4931 G5: rows with anyone checked in. Absent on older servers. */
  checkedIn?: number;
  /**
   * issue #3281 — the guest-count rule (#4830): live tickets (valid, used or
   * transferred) on paid or partly refunded orders, door sales once through
   * their order. Absent on older servers.
   */
  guests?: number;
  /**
   * issue #3281 — guests per event day by the same rule (event_dates.id -> count); a
   * ticket that names no day counts on every day. Absent on older servers.
   */
  days?: Record<string, number>;
  generatedAt: string;
}

export interface GuestRosterPage {
  rows: GuestRosterRow[];
  summary: GuestRosterSummary;
  nextCursor: Record<string, unknown> | null;
  staleAfter: string;
  canBulkActions: boolean;
  canExport: boolean;
}

export interface GuestRosterActionPreview {
  previewId: string;
  selectedCount: number;
  eligibleCount: number;
  reachableCount: number;
  suppressedCount: number;
  skippedCount: number;
  estimatedCostMinor: number;
  currency: string | null;
}

export const GUEST_ROSTER_PRIMARY_LABELS: Readonly<Record<GuestRosterPrimaryStatus, string>> = {
  bought_ticket: "Bought ticket",
  going: "Going",
  awaiting_approval: "Awaiting approval",
  waitlisted: "Waitlisted",
  maybe: "Maybe",
  declined: "Declined",
  denied: "Denied",
  refunded: "Refunded",
  cancelled: "Cancelled",
  transferred: "Transferred",
  not_responded: "Not responded",
  removed: "Removed",
  existing_rsvp: "Existing RSVP",
  existing_buyer: "Existing buyer",
  unlinked_guest: "Unlinked guest",
  not_sent: "Not sent yet",
  sending: "Sending",
  invite_failed: "Invite failed",
  suppressed_or_skipped: "Suppressed / skipped",
};

export const GUEST_ROSTER_INVITATION_LABELS: Readonly<Record<GuestRosterInvitationStatus, string | null>> = {
  not_sent: "Not sent yet",
  sending: "Sending",
  invited: "Invited",
  failed: "Invite failed",
  suppressed_or_skipped: "Suppressed / skipped",
  removed: "Removed",
  none: null,
};
