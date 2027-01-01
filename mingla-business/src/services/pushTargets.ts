/**
 * #4931 — where one Host push (or inbox row) opens, down to the exact item.
 *
 * Pure. Reads the ids in the push data by their contract names (camelCase),
 * falling back to the snake_case older senders put in the inbox row, and to
 * the ids inside the deep link. A missing id is never a dead end: the answer
 * falls back to `resolveBusinessNavTarget`, which every old shape still uses.
 *
 * NOT on the web boot path: only the tap handler (native only) and the
 * notifications screen's lazy chunk import it.
 */

import {
  resolveBusinessNavTarget,
  type BusinessPushData,
} from "./businessNotificationRouting";
import { HELP_SUPPORT_PERSON_ROUTE } from "../constants/supportHostFacing";

export interface PushItemCheck {
  table: "events" | "venue_listings";
  id: string;
}

export interface PushOpenPlan {
  /** expo-router path. */
  target: string;
  /** The brand the person must be in before the path means anything. */
  brandId: string | null;
  /** False for places that are not inside a brand (support, team, an invite). */
  needsBrand: boolean;
  /** An item that may have been deleted: read it before opening. */
  check: PushItemCheck | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCHEME = "mingla-business://";

interface Link {
  segments: string[];
  query: Record<string, string>;
}

function readLink(value: unknown): Link {
  if (typeof value !== "string" || !value.startsWith(SCHEME)) return { segments: [], query: {} };
  const [path, search = ""] = value.slice(SCHEME.length).split("?", 2);
  const query: Record<string, string> = {};
  for (const part of search.split("&")) {
    const [key, raw] = part.split("=", 2);
    if (key && raw) query[key] = raw;
  }
  return { segments: path.split("/").filter(Boolean), query };
}

const snake = (key: string): string => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** The first of `keys` holding a UUID, in either spelling. */
function idOf(data: BusinessPushData, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = data[key] ?? data[snake(key)];
    if (typeof value === "string" && UUID.test(value)) return value;
  }
  return null;
}

const uuid = (value: string | undefined): string | null => (value && UUID.test(value) ? value : null);

function withQuery(path: string, params: Record<string, string | null>): string {
  const query = Object.entries(params)
    .filter((entry): entry is [string, string] => entry[1] !== null)
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  if (query.length === 0) return path;
  return `${path}${path.includes("?") ? "&" : "?"}${query}`;
}

/** The exact path for this kind and these ids, or null to use the older routing. */
function exactTarget(type: string, data: BusinessPushData, link: Link, brandId: string | null): string | null {
  const [head, second, third, fourth] = link.segments;
  const eventId = idOf(data, "eventId") ?? (["event", "rsvp", "trip", "experience"].includes(head) ? uuid(second) : null);
  const venueId = idOf(data, "venueId") ?? (head === "venue" ? uuid(second) : null);
  const orderId = idOf(data, "orderId");
  const messageId = idOf(data, "messageId");
  const conversationId = idOf(data, "conversationId") ?? (head === "messages" ? uuid(second) : null);
  const kind = data.eventKind ?? data.event_kind;

  if (type.startsWith("business.gig.") || type === "business.local.review_posted") {
    if (!brandId) return null;
    const root = `/brand/${brandId}/creators`;
    const contractId = idOf(data, "contractId") ?? (third === "creators" && fourth === "contract" ? uuid(link.segments[4]) : null);
    if (contractId) return `${root}/contract/${contractId}`;
    const gigId = idOf(data, "gigId") ?? (link.segments[4] === "interest" ? uuid(fourth) : null);
    if (type === "business.gig.interest" && gigId) return `${root}/${gigId}/interest`;
    const creatorId = idOf(data, "creatorId");
    return creatorId ? `${root}/profile/${creatorId}` : root;
  }
  // #5022: every loyalty message opens the brand's loyalty page, whose to-do list leads on.
  if (type.startsWith("business.loyalty_")) return brandId ? `/brand/${brandId}/loyalty` : null;
  if (type.startsWith("business.referral.")) return brandId ? `/brand/${brandId}/referrals` : null;
  if (type.startsWith("business.discount_")) {
    const discountId = idOf(data, "discountId", "relatedId") ?? uuid(link.query.focus);
    return brandId && discountId ? `/brand/${brandId}/discounts?focus=${discountId}` : null;
  }
  if (type.startsWith("business.payout")) {
    if (!brandId) return null;
    const releaseId = idOf(data, "releaseId");
    return releaseId ? `/brand/${brandId}/payments/${releaseId}` : `/brand/${brandId}/payments`;
  }

  // #4931: a dispute opens its one conversation with Mingla. The id is the processor's own, not a UUID.
  // Without it, Message Mingla itself opens.
  if (type.startsWith("business.dispute_")) {
    const dispute = data.disputeId ?? data.dispute_id;
    return typeof dispute === "string" && /^[\w-]{1,120}$/.test(dispute) ? `/support/dispute/${dispute}` : HELP_SUPPORT_PERSON_ROUTE;
  }

  switch (type) {
    case "business.order_paid":
    case "business.refund_processed":
      return eventId && orderId && kind !== "rsvp" ? `/event/${eventId}/orders/${orderId}` : null;

    case "business.free_ticket_claimed": {
      if (!eventId) return null;
      if (kind === "experience" || kind === "trip") {
        return orderId ? `/event/${eventId}/orders/${orderId}` : null;
      }
      const raw = data.guestId ?? data.guest_id;
      if (typeof raw === "string" && /^(order|door)-[0-9a-f-]{36}$/i.test(raw)) {
        return `/event/${eventId}/guests/${raw}`;
      }
      return orderId ? `/event/${eventId}/guests/order-${orderId}` : null;
    }

    case "business.rsvp_new":
    case "business.rsvp_approval_requested":
    case "business.rsvp_cancelled": {
      const guest = idOf(data, "guestId", "registrationId", "rsvpId");
      return eventId ? withQuery(`/rsvp/${eventId}/guests`, { guest }) : null;
    }

    case "business.installment_failed":
    case "business.installment_at_risk":
      return eventId
        ? withQuery(`/trip/${eventId}/money`, { order: orderId, installment: idOf(data, "installmentId") })
        : null;

    case "business.claim_decision": {
      const venue = idOf(data, "venueId") ?? uuid(link.query.venue);
      return brandId && venue ? `/brand/${brandId}/listing?venue=${venue}` : null;
    }

    case "business.venue_order_placed":
    case "business.venue_order_unacknowledged": {
      const order = idOf(data, "venueOrderId", "orderId");
      return venueId ? withQuery(`/venue/${venueId}?module=orders`, { item: order }) : null;
    }

    case "business.venue_order_ready":
    case "business.venue_till_paid_late":
    case "business.venue_till_tap_paid_unseen":
    case "business.venue_till_tap_not_completed": {
      const check = idOf(data, "checkId", "saleId");
      return venueId ? withQuery(`/venue/${venueId}/till?checks=1`, { check }) : null;
    }

    // #5022: a Till refund that didn't go through opens its check. Every other
    // stuck refund opens its own link: the order, or the brand's payments.
    case "business.refund_stuck": {
      const till = head === "venue" && third === "till";
      const check = idOf(data, "checkId", "saleId") ?? (till ? uuid(fourth) : null);
      return venueId && (till || check) ? withQuery(`/venue/${venueId}/till?checks=1`, { check }) : null;
    }

    case "business.stay_request_received":
    case "business.stay_reconciliation_attention":
    case "business.stay_booking_confirmed":
      return venueId
        ? withQuery(`/venue/${venueId}?module=requests`, { item: idOf(data, "stayGroupId", "bookingId") })
        : null;

    case "business.new_review":
      return venueId ? `/venue/${venueId}?module=reviews` : null;

    case "business.door_tap_not_completed":
    case "business.door_tap_paid_unseen": {
      const saleId = idOf(data, "saleId");
      return eventId && saleId ? `/event/${eventId}/door/${saleId}` : null;
    }

    case "business.brand_guest_message":
    case "business.brand_group_message":
      return conversationId
        ? withQuery(`/messages/${conversationId}`, { focusMessageId: messageId })
        : null;

    case "business.brand_enquiry_new":
    case "business.brand_enquiry_message":
    case "business.brand_enquiry_nudge": {
      const enquiryId = idOf(data, "enquiryId");
      if (enquiryId) return withQuery(`/messages/enquiry/${enquiryId}`, { focusMessageId: messageId });
      return conversationId
        ? withQuery(`/messages/${conversationId}`, { focusMessageId: messageId })
        : null;
    }

    case "business.team_message":
    case "business.team_group_message": {
      const threadId = idOf(data, "threadId") ?? (head === "team" ? uuid(second) : null);
      return threadId ? withQuery(`/team?thread=${threadId}`, { focusMessageId: messageId }) : null;
    }

    case "business.brand_invite_pending": {
      const invite = idOf(data, "inviteId", "invitationId", "relatedId");
      return invite ? `/pending-brand-invite?invitationId=${invite}` : null;
    }

    // Someone who only works the door cannot open the event's own page.
    case "business.door_duty":
      return eventId ? `/${kind === "rsvp" ? "rsvp" : "event"}/${eventId}/scanner` : null;

    case "business.partner_first_split":
    case "business.partner_transfer_completed":
      return "/partner/earnings";

    default:
      return null;
  }
}

/** Creator, referral and loyalty links older app versions read as "the brand's page". */
function programLinkTarget(link: Link): string | null {
  const [head, brand, section, a, b] = link.segments;
  if (head !== "brand" || !uuid(brand)) return null;
  if (section === "referrals") return `/brand/${brand}/referrals`;
  if (section === "loyalty") return `/brand/${brand}/loyalty`;
  if (section !== "creators") return null;
  const root = `/brand/${brand}/creators`;
  if (a === "contract" && uuid(b)) return `${root}/contract/${b}`;
  if (a === "profile" && uuid(b)) return `${root}/profile/${b}`;
  if (uuid(a) && b === "interest") return `${root}/${a}/interest`;
  return root;
}

export const OUTSIDE_BRANDS = /^\/(support|account|notifications|team|pending-brand-invite|partner|\(tabs\)\/(home|account)|messages$)/;

/** The person our sender addressed this push to; older pushes name nobody. */
export function pushRecipientId(data: BusinessPushData): string | null {
  return idOf(data, "recipientId");
}

/** The older routing builds paths from raw values: give it only safe ids. */
function safeData(data: BusinessPushData): BusinessPushData {
  const safe: BusinessPushData = {};
  for (const [key, value] of Object.entries(data)) {
    if (/(Id|_id)$/.test(key) && typeof value === "string" && !/^[\w-]+$/.test(value)) continue;
    safe[key] = value;
  }
  return safe;
}

/** Where `data` opens, the brand it belongs to, and what to check first. */
export function resolvePushOpen(data: BusinessPushData): PushOpenPlan {
  const type = data.type ?? "";
  const link = readLink(data.deepLink);
  const named = idOf(data, "brandId") ?? (link.segments[0] === "brand" ? uuid(link.segments[1]) : null);
  const target =
    exactTarget(type, data, link, named) ??
    programLinkTarget(link) ??
    resolveBusinessNavTarget(safeData(data));
  const brandInPath = /^\/brand\/([^/?]+)/.exec(target)?.[1];
  const brandId = named ?? uuid(brandInPath);
  const item = /^\/(event|rsvp|trip|experience|venue)\/([^/?]+)/.exec(target);
  const check: PushItemCheck | null =
    item && UUID.test(item[2])
      ? { table: item[1] === "venue" ? "venue_listings" : "events", id: item[2] }
      : null;
  return { target, brandId, needsBrand: !OUTSIDE_BRANDS.test(target), check };
}
