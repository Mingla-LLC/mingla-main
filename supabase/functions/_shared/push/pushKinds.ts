// #4931: one row per kind of notification. It decides where a tap lands, which picture shows,
// which Android category it sits in, what it stacks with and how loud it is.
//
// A sender names the kind and the item; it never writes its own link.

export * from "./kinds/types.ts";
import { type Data, type PushKind, str } from "./kinds/types.ts";
import { chatMomentsKinds } from "./kinds/chatMoments.ts";
import { explorerKinds } from "./kinds/explorer.ts";
import { guestMomentsKinds } from "./kinds/guestMoments.ts";
import { hostKinds } from "./kinds/host.ts";
import { hostMomentsKinds } from "./kinds/hostMoments.ts";
import { staffKinds } from "./kinds/staff.ts";
import { staffMomentsKinds } from "./kinds/staffMoments.ts";

export const PUSH_KINDS: Record<string, PushKind> = {
  ...explorerKinds,
  ...hostKinds,
  ...staffKinds,
  ...guestMomentsKinds,
  ...chatMomentsKinds,
  ...hostMomentsKinds,
  ...staffMomentsKinds,
};

/** A kind with no row still arrives, as a plain update. The coverage test keeps this unreachable. */
const FALLBACK: PushKind = { channel: "updates", purpose: "update", loud: "pop", night: "wait" };

export function pushKind(kind: string): PushKind {
  return Object.hasOwn(PUSH_KINDS, kind) ? PUSH_KINDS[kind] : FALLBACK;
}

/** The only kinds whose Accept and Decline buttons do something in the apps. */
export const KINDS_WITH_BUTTONS: ReadonlySet<string> = new Set([
  "friend_request_received",
  "pair_request_received",
  "collaboration_invite_received",
]);

/** The name the apps read, and the names older senders use for the same id. */
const ID_NAMES: ReadonlyArray<readonly [string, ...string[]]> = [
  ["brandId", "brand_id"],
  ["eventId", "event_id"],
  ["eventKind", "event_kind"],
  ["orderId", "order_id"],
  ["guestId", "guest_id", "rsvp_guest_id"],
  ["registrationId", "rsvp_id", "rsvpId"],
  ["conversationId", "conversation_id"],
  ["messageId", "message_id"],
  ["cardId", "card_id"],
  ["payoutId", "payout_id"],
  ["venueId", "venue_id"],
  ["venueOrderId", "venue_order_id"],
  ["contractId", "contract_id"],
  ["inviteId", "invitationId"],
  ["bookingId", "venue_group_id"],
  ["enquiryId", "enquiry_id"],
  ["ticketId", "ticket_id"],
  ["threadId", "thread_id"],
  ["userId", "accepterId"],
];

/** What a saved notification's `related_id` is called on the phone. */
const RELATED_ID_NAMES: Record<string, string> = {
  board_saved_card: "cardId",
  brand_invitation: "inviteId",
  card: "cardId",
  collaboration_invite: "inviteId",
  conversation: "conversationId",
  discount: "discountId",
  dispute: "disputeId",
  event: "eventId",
  friend_request: "requestId",
  message: "messageId",
  order: "orderId",
  order_installment: "installmentId",
  pair_request: "requestId",
  payee_payout: "payoutId",
  payout: "payoutId",
  support_ticket: "ticketId",
  venue: "venueId",
  venue_order: "venueOrderId",
};

/** The push data for a notify-dispatch payload: what the sender put in `data`, plus the ids and the
 *  link it passed beside it. The sender's own `data` always wins. */
export function dispatchPushData(input: {
  data: Data;
  type: string;
  notificationId: string | null;
  brandId?: unknown;
  actorId?: unknown;
  relatedId?: unknown;
  relatedType?: unknown;
  deepLink?: unknown;
}): Data {
  const beside: Data = { brandId: input.brandId, actorId: input.actorId, deepLink: input.deepLink };
  const related = typeof input.relatedType === "string" ? RELATED_ID_NAMES[input.relatedType] : undefined;
  if (related) beside[related] = input.relatedId;
  const out: Data = { ...input.data };
  for (const [name, value] of Object.entries(beside)) {
    if (typeof value === "string" && value && str(out, name) === null) out[name] = value;
  }
  return { ...out, notificationId: input.notificationId, type: input.type };
}

/** The data the phone receives: its kind, its ids under one set of names, and this kind's link. */
export function withPushLink(kind: string, data: Data): Data {
  const out: Data = { ...data, type: kind };
  for (const [name, ...older] of ID_NAMES) {
    if (str(out, name) !== null) continue;
    const id = str(out, ...older);
    if (id !== null) out[name] = id;
  }
  const row = pushKind(kind);
  if (row.link) {
    // Null means no link at all: the app's own rule for the kind beats a link that opens the wrong page.
    const link = row.link(out);
    if (link) out.deepLink = link;
    else delete out.deepLink;
  }
  return out;
}
