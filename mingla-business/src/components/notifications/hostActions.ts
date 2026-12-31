/**
 * #4931 — where a Host row goes and what its button says. The place comes from the
 * same rule a push tap uses, so a row and its push open the same screen. The name
 * comes from the place, so a new kind never gets a vague "Open".
 */
import type { BusinessNotification } from "../../hooks/useBusinessNotifications";
import type { BusinessPushData } from "../../services/businessNotificationRouting";
import { resolvePushOpen } from "../../services/pushTargets";
import { communityMarkdownToPlainText } from "../../utils/communityMarkdown";
import type { HostItem } from "./hostItems";

type Row = BusinessNotification;

/** The row as the push that announced it. It is this person's own, so nobody has to be checked. */
export function pushDataOf(row: Row): BusinessPushData {
  const data: BusinessPushData = { ...(row.data ?? {}), type: row.type };
  if (row.deep_link !== null) data.deepLink = row.deep_link;
  if (row.brand_id !== null) data.brandId = row.brand_id;
  delete data.notificationId;
  delete data.recipientId;
  delete data.recipient_id;
  return data;
}

const PLACES: readonly (readonly [RegExp, string])[] = [
  [/^\/event\/create/, "Create an event"],
  [/^\/event\/[^/]+\/orders\/./, "View order"],
  [/^\/event\/[^/]+\/orders/, "View orders"],
  [/^\/event\/[^/]+\/guests/, "See guests"],
  [/^\/event\/[^/]+\/door/, "Open door sales"],
  [/^\/event\/[^/]+\/scanner/, "Scan tickets"],
  [/^\/event\//, "Open event"],
  [/^\/rsvp\/[^/]+\/guests/, "Review guests"],
  [/^\/rsvp\/[^/]+\/scanner/, "Scan guests"],
  [/^\/rsvp\//, "Open RSVP"],
  [/^\/experience\//, "Open experience"],
  [/^\/trip\/[^/]+\/money/, "Open trip money"],
  [/^\/trip\//, "Open trip"],
  [/^\/brand\/[^/]+\/payments\/onboard/, "Finish set-up"],
  [/^\/brand\/[^/]+\/payments\/./, "See payout"],
  [/^\/brand\/[^/]+\/payments/, "Open payments"],
  [/^\/partner\/earnings/, "See earnings"],
  [/^\/venue\/[^/]+\/till/, "Open till"],
  [/^\/venue\/[^/]+\?module=orders/, "Open orders"],
  [/^\/venue\/[^/]+\?module=requests/, "Review request"],
  [/^\/venue\/[^/]+\?module=reviews/, "See reviews"],
  [/^\/venue\/[^/]+\?module=settings/, "Open venue settings"],
  [/^\/venue\//, "Open venue"],
  [/^\/brand\/[^/]+\/listing/, "Open listing"],
  [/^\/brand\/[^/]+\/team/, "Open team"],
  [/^\/brand\/[^/]+\/discounts\?/, "Open discount"],
  [/^\/brand\/[^/]+\/discounts/, "Open discounts"],
  [/^\/brand\/[^/]+\/website/, "Open website"],
  [/^\/brand\/[^/]+\/referrals/, "Open referrals"],
  [/^\/brand\/[^/]+\/loyalty/, "Open loyalty"],
  [/^\/brand\/[^/]+\/creators\/profile/, "Open creator"],
  [/^\/brand\/[^/]+\/creators\/./, "Open gig"],
  [/^\/brand\/[^/]+\/creators/, "Open creators"],
  [/^\/brand\//, "Open brand"],
  [/^\/\(tabs\)\/marketing\/ads\/./, "Open ad"],
  [/^\/\(tabs\)\/marketing\/ads/, "Open ads"],
  [/^\/\(tabs\)\/marketing\/people/, "See followers"],
  [/^\/\(tabs\)\/marketing/, "Open Marketing"],
  [/^\/messages$/, "Open messages"],
  [/^\/messages\//, "Open chat"],
  [/^\/team/, "Open in Mingla team"],
  [/^\/support\//, "Open request"],
  [/^\/account\/support/, "Open Help & Support"],
  [/^\/pending-brand-invite/, "See invitation"],
  [/^\/\(tabs\)\/account/, "Open account"],
];

const TEAM_WROTE: ReadonlySet<string> = new Set(["business.mingla_update", "business.custom_alert"]);

/** The opened row's button, or null when the row has no screen of its own. */
export function buttonFor(row: Row): string | null {
  // A message the team wrote carries its own button.
  const named = row.data?.button;
  if (TEAM_WROTE.has(row.type) && typeof named === "string" && named.trim() !== "" && pushDataOf(row).deepLink) {
    return named.trim();
  }
  const { target } = resolvePushOpen(pushDataOf(row));
  // Home is where everyone already is, and this list is where the row already is.
  if (/^\/(\(tabs\)\/home|notifications)/.test(target)) return null;
  // The account tab is what the link rules answer when they know no better place.
  if (/^\/\(tabs\)\/account/.test(target) && !/\(tabs\)\/account/.test(row.deep_link ?? "")) return null;
  if (row.type.startsWith("business.dispute_")) return "Message Mingla";
  return PLACES.find(([place]) => place.test(target))?.[1] ?? "See details";
}

/** A stack goes to the page about all of its rows. */
export function stackTarget(item: HostItem): { row: Row; button: string } | null {
  const { row } = item;
  const eventId = [row.data?.eventId, row.data?.event_id].find((id) => typeof id === "string");
  const kind = row.data?.eventKind ?? row.data?.event_kind;
  const page =
    row.type === "business.team_member_joined"
      ? null
      : row.type === "business.rsvp_new"
        ? `rsvp/${eventId}/guests`
        : kind === "experience" || kind === "trip"
          ? `${kind}/${eventId}`
          : row.type === "business.order_paid"
            ? kind === "rsvp" ? `rsvp/${eventId}` : `event/${eventId}/orders`
            : `event/${eventId}/guests`;
  if (page === null) {
    const button = buttonFor(row);
    return button === null ? null : { row, button };
  }
  // Only the event's own ids: a guest or an order would open one row's page.
  const whole: Row = {
    ...row,
    type: "business.stack",
    deep_link: `mingla-business://${page}`,
    data: { eventId },
  };
  const button = buttonFor(whole);
  return button === null ? null : { row: whole, button: button === "Review guests" ? "See guests" : button };
}

/** The whole message. An old announcement keeps its text, with its formatting marks, in its data. */
export function fullText(row: Row): string {
  const announced = row.type === "business.community_announcement" ? row.data?.body_md : null;
  return typeof announced === "string" && announced.trim() !== ""
    ? announced.split("\n").map(communityMarkdownToPlainText).join("\n").trim()
    : row.body;
}

/** "What you need to do", from a message the team wrote. */
export function todoOf(row: Row): string | null {
  const todo = row.data?.todo;
  return typeof todo === "string" && todo.trim() !== "" ? todo.trim() : null;
}

/** An old link names an announcement; its row carries the same id. */
export function isAnnouncement(row: Row, id: string): boolean {
  const own = row.data?.announcement_id ?? row.data?.announcementId;
  return typeof own === "string" && own.toLowerCase() === id.toLowerCase();
}
