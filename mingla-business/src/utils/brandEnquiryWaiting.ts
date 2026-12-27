/**
 * #4111 — the Messages badge and Home To-do rules for Customer enquiries.
 * #4677 D — plus the brand scope of the top bar's chat and bell badges.
 *
 * TopBar and Home run on every business-web visit, so this file is in the boot
 * chunk. It holds only those rules and imports types alone; the rest of the
 * display copy is in brandEnquiryDisplay.ts, loaded with the enquiry screens.
 */

import type {
  BrandEnquiryCounts,
  BrandEnquirySummary,
} from "../services/brandEnquiryList";

/** Enquiries that wait on the team: new or waiting, never possible spam. */
export function brandEnquiryNeedsReply(item: Pick<BrandEnquirySummary, "status" | "spam_flag">): boolean {
  return (item.status === "new" || item.status === "waiting") && !item.spam_flag;
}

/**
 * The speech-bubble badge (D4): Brand-group unread plus enquiries in
 * new|waiting. Enquiry cards in the Brand group are not unread messages
 * (20271223004111), so one enquiry is never counted twice.
 */
export function messagesBadgeCount(brandGroupUnread: number, counts: Pick<BrandEnquiryCounts, "needs_reply"> | null | undefined): number {
  const groups = Number.isFinite(brandGroupUnread) && brandGroupUnread > 0 ? Math.floor(brandGroupUnread) : 0;
  const enquiries = counts && Number.isFinite(counts.needs_reply) && counts.needs_reply > 0 ? Math.floor(counts.needs_reply) : 0;
  return groups + enquiries;
}

/**
 * #4677 D — Brand-group unread for the selected brand only. The chat badge
 * follows the brand picked in the top bar; another brand's groups are not
 * counted. No brand selected → 0 (nothing reads as that brand).
 */
export function brandGroupUnreadForBrand(
  groups: ReadonlyArray<{ brand_id: string; unread_count: number }>,
  brandId: string | null,
): number {
  if (brandId === null) return 0;
  let total = 0;
  for (const group of groups) {
    if (group.brand_id === brandId && Number.isFinite(group.unread_count) && group.unread_count > 0) {
      total += Math.floor(group.unread_count);
    }
  }
  return total;
}

/**
 * #4677 D — the bell's unread count for the brand picked in the top bar:
 * that brand's alerts plus account-level ones (brand_id null, e.g. Stripe).
 * Another brand's alerts are not counted.
 */
export function brandScopedUnreadCount(
  notifications: ReadonlyArray<ScopedNotification & { read_at: string | null }>,
  brandId: string | null,
): number {
  return notifications.filter((n) => n.read_at === null && notificationInBrandScope(n, brandId)).length;
}

/**
 * #4677 D — the ONE brand-scope rule for alerts, shared by the bell and the
 * notifications list: the selected brand's alerts plus Mingla-wide ones
 * (brand_id null), which show on every brand. #4931: so do the ones sent to the
 * person, below. Every other row of a brand they are not on stays out.
 */
export function notificationInBrandScope(n: ScopedNotification, brandId: string | null): boolean {
  return n.brand_id === null || n.brand_id === brandId || sentToThePerson(n);
}

interface ScopedNotification {
  brand_id: string | null;
  type?: string;
  data?: Record<string, unknown> | null;
}

/**
 * I-4931-SENT-TO-THE-PERSON (#4931): The one list of Host kinds whose row names a brand the person may not be on: invited, taken off, on the door only, a partner, Mingla support. A new Host kind is decided in issue_4931_sent_to_the_person.
 */
export const PERSON_KINDS: readonly string[] = [
  "business.brand_invite_pending",
  "business.role_removed",
  "business.door_duty",
  "business.partner_first_split",
  "business.partner_transfer_completed",
  "business.support_new_ticket",
];

/** Support also tells a whole brand's team about a request, under the same kind: that row is the brand's. */
export function sentToThePerson(n: Pick<ScopedNotification, "type" | "data">): boolean {
  return PERSON_KINDS.includes(n.type ?? "") && n.data?.audience !== "brand";
}

/** "now", "5m", "2h", "1d", "3w" — how long the guest has been waiting. */
export function brandEnquiryAge(fromIso: string, now: Date = new Date()): string {
  const from = new Date(fromIso).getTime();
  if (!Number.isFinite(from)) return "";
  const minutes = Math.max(0, Math.floor((now.getTime() - from) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return `${Math.floor(days / 7)}w`;
}

export interface BrandEnquiryTodo {
  id: string;
  label: string;
  sublabel: string;
  route: string;
}

export function brandEnquiryThreadRoute(enquiryId: string): string {
  return `/messages/enquiry/${enquiryId}`;
}

/** Home To-do (D4): one row per enquiry waiting on the team, oldest first. */
export function brandEnquiryTodos(items: readonly BrandEnquirySummary[], now: Date = new Date()): BrandEnquiryTodo[] {
  return items
    .filter(brandEnquiryNeedsReply)
    .slice()
    .sort((left, right) => left.last_guest_at.localeCompare(right.last_guest_at))
    .map((item) => {
      const age = brandEnquiryAge(item.last_guest_at, now);
      return {
        id: `brand_enquiry_${item.id}`,
        label: `Reply to ${item.guest_name}`,
        sublabel: ["Customer enquiry", item.topic_label, age].filter((part) => part.length > 0).join(" · "),
        route: brandEnquiryThreadRoute(item.id),
      };
    });
}
