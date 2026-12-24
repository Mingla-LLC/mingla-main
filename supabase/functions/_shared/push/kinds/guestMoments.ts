// #4931: notification kinds buyers and guests used to hear nothing about.
import { type Data, type PushKind, str, withShort } from "./types.ts";

const event = (data: Data) => {
  const id = str(data, "eventId");
  return id ? { of: "event" as const, id } : null;
};
const brand = (data: Data) => {
  const id = str(data, "brandId");
  return id ? { of: "brand" as const, id } : null;
};
const eventGroup = (data: Data) => {
  const id = str(data, "eventId");
  return id ? `event:${id}` : null;
};
const eventLink = (data: Data) => {
  const id = str(data, "eventId");
  return id ? `mingla://event/${id}` : null;
};
const order = (data: Data) => {
  const id = str(data, "venueOrderId");
  return id ? `venue-order:${id}` : null;
};
// Stays have no page of their own to open from a push; they are listed here.
const plans = () => "mingla://likes?tab=calendar";

const rows: Record<string, PushKind> = {
  // Tomorrow and in two hours. The later one replaces the earlier one.
  "event_reminder_guest": {
    channel: "tickets",
    purpose: "update",
    loud: "pop",
    link: (data) => {
      const pass = str(data, "guestId", "registrationId");
      return pass ? `mingla://purchases/rsvp/${pass}` : eventLink(data);
    },
    picture: event,
    group: eventGroup,
    collapse: (data) => {
      const id = str(data, "eventId");
      return id ? `event-reminder:${id}` : null;
    },
  },
  "ticket_from_friend": {
    channel: "tickets",
    purpose: "update",
    loud: "pop",
    link: eventLink,
    picture: event,
    group: eventGroup,
  },
  "ticket_claimed_by_friend": {
    channel: "tickets",
    purpose: "update",
    loud: "quiet",
    link: (data) => {
      const id = str(data, "orderId");
      return id ? `mingla://purchases/order/${id}` : null;
    },
    picture: event,
    group: eventGroup,
  },
  "venue_order_ready": {
    channel: "orders",
    purpose: "update",
    loud: "pop",
    link: (data) => {
      const id = str(data, "venueOrderId");
      return id ? `mingla://purchases/venue_order/${id}` : null;
    },
    picture: brand,
    group: order,
    collapse: order,
  },
  "venue_order_cancelled": {
    channel: "orders",
    purpose: "update",
    loud: "pop",
    link: (data) => {
      const id = str(data, "venueOrderId");
      return id ? `mingla://purchases/venue_order/${id}` : null;
    },
    picture: brand,
    group: order,
    collapse: order,
  },
  "followed_brand_event": {
    channel: "news",
    purpose: "promo",
    loud: "quiet",
    link: eventLink,
    picture: event,
    group: (data) => {
      const id = str(data, "brandId");
      return id ? `brand:${id}` : null;
    },
  },
  "stay_request_expired": {
    channel: "tickets",
    purpose: "update",
    loud: "pop",
    link: plans,
    picture: brand,
  },
  "stay_check_in_tomorrow": {
    channel: "tickets",
    purpose: "update",
    loud: "pop",
    link: plans,
    picture: brand,
  },
  // Saved to the inbox today without a push; the moment adds one.
  "buyer_event_updated": {
    channel: "tickets",
    purpose: "update",
    loud: "pop",
    picture: event,
    group: eventGroup,
  },
  "installment_payment_failed": {
    channel: "money",
    purpose: "update",
    loud: "pop",
    link: (data) => {
      const id = str(data, "orderId");
      return id ? `mingla://purchases/order/${id}` : str(data, "deepLink");
    },
  },
  "rsvp_guest_pass_removed": {
    channel: "tickets",
    purpose: "update",
    loud: "pop",
    link: eventLink,
    picture: event,
    group: eventGroup,
  },
  "venue_membership_ended": { channel: "updates", purpose: "update", loud: "pop", picture: brand },
  "venue_membership_lapsed": { channel: "updates", purpose: "update", loud: "pop", picture: brand },
};

// The line under the title in both apps: 32 characters or fewer.
export const guestMomentsKinds = withShort(rows, {
  "Coming up soon": "event_reminder_guest",
  "A friend sent you a ticket": "ticket_from_friend",
  "Your friend has their ticket": "ticket_claimed_by_friend",
  "Your order is ready": "venue_order_ready",
  "Your order was cancelled": "venue_order_cancelled",
  "New from a host you follow": "followed_brand_event",
  "Your request ran out of time": "stay_request_expired",
  "Check-in is tomorrow": "stay_check_in_tomorrow",
  "The details changed": "buyer_event_updated",
  "Your payment didn’t go through": "installment_payment_failed",
  "You’re no longer on the list": "rsvp_guest_pass_removed",
  "Your membership has ended": "venue_membership_ended venue_membership_lapsed",
});
