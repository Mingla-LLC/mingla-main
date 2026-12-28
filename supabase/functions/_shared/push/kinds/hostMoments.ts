// #4931: notification kinds hosts used to hear nothing about.
//
// The database decides who hears, and says so the moment it happens.
import { type Data, idIn, type PushKind, str, withShort } from "./types.ts";

const at = (head: "brand" | "venue", id: "brandId" | "venueId", sub = "") => (data: Data) => {
  const value = str(data, id);
  // Without the id, the sender's own link stays.
  return value ? `mingla-business://${head}/${value}${sub}` : str(data, "deepLink");
};
const eventLink = (data: Data) => {
  const id = str(data, "eventId");
  return id ? `mingla-business://${str(data, "eventKind") === "rsvp" ? "rsvp" : "event"}/${id}` : str(data, "deepLink");
};
const brandPicture = (data: Data) => {
  const id = str(data, "brandId");
  return id ? { of: "brand" as const, id } : null;
};
const eventPicture = (data: Data) => {
  const id = str(data, "eventId");
  return id ? { of: "event" as const, id } : brandPicture(data);
};
const keyed = (name: string, id: string) => (data: Data) => {
  const value = str(data, id);
  return value ? `${name}:${value}` : null;
};

// The latest word on one booking replaces the one before it.
const booking: Omit<PushKind, "link"> = {
  channel: "orders",
  purpose: "update",
  loud: "pop",
  picture: brandPicture,
  group: keyed("venue", "venueId"),
  collapse: keyed("booking", "bookingId"),
};
const table: PushKind = { ...booking, link: at("venue", "venueId") };

const money: PushKind = {
  channel: "money",
  purpose: "update",
  loud: "pop",
  link: at("brand", "brandId", "/payments"),
  group: keyed("money", "brandId"),
};
const dispute: PushKind = { ...money, collapse: keyed("dispute", "disputeId") };

const eventDay: PushKind = {
  channel: "updates",
  purpose: "update",
  loud: "pop",
  link: eventLink,
  picture: eventPicture,
  group: keyed("event", "eventId"),
};
const campaign: PushKind = {
  channel: "updates",
  purpose: "update",
  loud: "pop",
  link: () => "mingla-business://(tabs)/marketing",
  picture: brandPicture,
  group: keyed("campaigns", "brandId"),
};
const team: PushKind = {
  channel: "updates",
  purpose: "update",
  loud: "pop",
  link: at("brand", "brandId"),
  picture: brandPicture,
};

const rows: Record<string, PushKind> = {
  "business.table_booked": table,
  "business.table_requested": table,
  "business.table_cancelled": table,
  "business.private_hire_request": { ...booking, link: at("venue", "venueId", "/requests") },
  "business.booking_cancelled_by_guest": { ...booking, link: at("venue", "venueId", "/requests") },
  "business.refund_stuck": {
    ...money,
    // #5022: a refund made at the Till opens its check, and one on a phone order
    // opens the order, where it can be sorted out.
    link: (data) => {
      const [venue, sale, order] = [idIn(data, "venueId"), idIn(data, "saleId"), idIn(data, "orderId")];
      if (venue && sale) return `mingla-business://venue/${venue}/till/${sale}`;
      return venue && order ? `mingla-business://venue/${venue}/orders/${order}` : at("brand", "brandId", "/payments")(data);
    },
  },
  "business.dispute_due_soon": { ...dispute },
  "business.dispute_won": { ...dispute, loud: "quiet" },
  "business.dispute_lost": dispute,
  "business.listing_removed": { ...team, link: at("brand", "brandId", "/listing") },
  // No link here: the sender picks the event, or the brand when the event no longer opens.
  "business.event_removed": { ...team, link: undefined, picture: eventPicture },
  "business.event_day": eventDay,
  "business.door_duty": eventDay,
  "business.morning_after": { ...eventDay, loud: "quiet" },
  "business.campaign_finished": { ...campaign, loud: "quiet" },
  "business.campaign_failed": campaign,
  "business.campaign_paused": campaign,
  "business.role_changed": team,
  // They can no longer open the brand.
  "business.role_removed": { ...team, link: () => "mingla-business://(tabs)/account" },
  "business.invite_declined": { ...team, loud: "quiet", link: at("brand", "brandId", "/team") },
  "business.daily_count": { ...team, loud: "quiet" },
};

// The line under the title in both apps: 32 characters or fewer.
export const hostMomentsKinds = withShort(rows, {
  "A new booking": "business.table_booked",
  "Waiting for your answer": "business.table_requested business.private_hire_request",
  "A booking was cancelled": "business.table_cancelled business.booking_cancelled_by_guest",
  "A refund is stuck": "business.refund_stuck",
  "Send your answer": "business.dispute_due_soon",
  "The money stays with you": "business.dispute_won",
  "The money went back to the guest": "business.dispute_lost",
  "Your listing was taken down": "business.listing_removed",
  "Your event was taken down": "business.event_removed",
  "Today’s the day": "business.event_day",
  "You’re on the door": "business.door_duty",
  "See how it went": "business.morning_after",
  "Your campaign has finished": "business.campaign_finished",
  "Your campaign didn’t send": "business.campaign_failed",
  "Your campaign is paused": "business.campaign_paused",
  "Your role changed": "business.role_changed",
  "You’re no longer on this team": "business.role_removed",
  "They won’t be joining": "business.invite_declined",
  "Here’s your day so far": "business.daily_count",
});
