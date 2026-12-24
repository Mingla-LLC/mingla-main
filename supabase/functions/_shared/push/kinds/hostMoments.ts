// #4931: notification kinds hosts used to hear nothing about.
//
// The database decides who hears and when: a row about something in the next 12 hours leaves at
// once even at night, everything else is held until 8 AM there. So kinds tied to a time say "now"
// here, meaning "do not hold it a second time".
import { type Data, type PushKind, str } from "./types.ts";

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
const booking: Omit<PushKind, "link" | "night"> = {
  channel: "orders",
  purpose: "update",
  loud: "pop",
  picture: brandPicture,
  group: keyed("venue", "venueId"),
  collapse: keyed("booking", "bookingId"),
};
const table: PushKind = { ...booking, night: "now", link: at("venue", "venueId") };

const money: PushKind = {
  channel: "money",
  purpose: "update",
  loud: "pop",
  night: "wait",
  link: at("brand", "brandId", "/payments"),
  group: keyed("money", "brandId"),
};
const dispute: PushKind = { ...money, collapse: keyed("dispute", "disputeId") };

const eventDay: PushKind = {
  channel: "updates",
  purpose: "update",
  loud: "pop",
  night: "now",
  link: eventLink,
  picture: eventPicture,
  group: keyed("event", "eventId"),
};
const campaign: PushKind = {
  channel: "updates",
  purpose: "update",
  loud: "pop",
  night: "wait",
  link: () => "mingla-business://(tabs)/marketing",
  picture: brandPicture,
  group: keyed("campaigns", "brandId"),
};
const team: PushKind = {
  channel: "updates",
  purpose: "update",
  loud: "pop",
  night: "wait",
  link: at("brand", "brandId"),
  picture: brandPicture,
};

export const hostMomentsKinds: Record<string, PushKind> = {
  "business.table_booked": table,
  "business.table_requested": table,
  "business.table_cancelled": table,
  "business.private_hire_request": { ...booking, night: "wait", link: at("venue", "venueId", "/requests") },
  "business.booking_cancelled_by_guest": { ...booking, night: "now", link: at("venue", "venueId", "/requests") },
  "business.refund_stuck": money,
  "business.dispute_due_soon": { ...dispute, night: "now" },
  "business.dispute_won": { ...dispute, loud: "quiet" },
  "business.dispute_lost": dispute,
  "business.listing_removed": { ...team, link: at("brand", "brandId", "/listing") },
  // No link here: the sender picks the event, or the brand when the event no longer opens.
  "business.event_removed": { ...team, link: undefined, picture: eventPicture },
  "business.event_day": eventDay,
  "business.door_duty": eventDay,
  "business.morning_after": { ...eventDay, loud: "quiet", night: "wait" },
  "business.campaign_finished": { ...campaign, loud: "quiet" },
  "business.campaign_failed": campaign,
  "business.campaign_paused": campaign,
  "business.role_changed": team,
  // They can no longer open the brand.
  "business.role_removed": { ...team, link: () => "mingla-business://(tabs)/account" },
  "business.invite_declined": { ...team, loud: "quiet", link: at("brand", "brandId", "/team") },
  "business.daily_count": { ...team, loud: "quiet" },
};
