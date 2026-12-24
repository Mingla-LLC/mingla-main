// #4931: notification kinds sent to hosts and their teams in the Host app.
//
// Every link names its brand or its item. A link that would open whichever brand is on screen is
// never sent: without the brand's id there is no link and the app's own rule for the kind opens.
import { type Data, each, idIn, keyFor, linkTo, pictureOf, type PushKind, row, str } from "./types.ts";

const HOST = "mingla-business://";
const eventPicture = pictureOf("event", "eventId");
const guestPicture = pictureOf("person", "actorId");
const brandPicture = pictureOf("brand", "brandId");
const perEvent = keyFor("event", "eventId");

/** A page of the brand this push is about; nothing at all when the brand is unknown. */
const brandPage = (page: string) => (d: Data) => {
  const id = idIn(d, "brandId");
  return id ? `${HOST}brand/${id}${page}` : null;
};
const payments = brandPage("/payments");
const addBank = brandPage("/payments/onboard");

/** The dashboard of a listing, by its kind. */
const listing = (d: Data) => {
  const id = idIn(d, "eventId");
  if (!id) return null;
  const kind = str(d, "eventKind");
  return `${HOST}${kind === "experience" || kind === "trip" || kind === "rsvp" ? kind : "event"}/${id}`;
};
const rsvpGuests = linkTo("eventId", (id) => `${HOST}rsvp/${id}/guests`);
const venuePage = (page: string) => linkTo("venueId", (id) => `${HOST}venue/${id}/${page}`);
const venueListing = (d: Data) => {
  const venue = idIn(d, "venueId");
  // The sender's own link also names the venue (and, for feedback, the part to look at).
  return str(d, "deepLink") ?? brandPage(venue ? `/listing?venue=${venue}` : "/listing")(d);
};

const money = (loud: PushKind["loud"], link: PushKind["link"], more: Partial<PushKind> = {}) =>
  row("money", loud, "wait", { link, ...more });
const saleRow: Partial<PushKind> = { picture: eventPicture, group: perEvent };
const venueOrderRow: Partial<PushKind> = {
  link: venuePage("orders"),
  group: keyFor("venue", "venueId"),
  collapse: keyFor("venue_order", "orderId"),
};
const tillRow = row("orders", "pop", "now", { link: venuePage("till"), group: keyFor("venue", "venueId") });
/** The app opens the door screen by itself; the stored link opens the event page instead. */
const doorRow = row("orders", "pop", "now", { link: () => null, picture: eventPicture, group: perEvent });
const gigRow: Partial<PushKind> = { group: keyFor("contract", "contractId") };
const enquiryRow: Partial<PushKind> = {
  picture: guestPicture,
  group: keyFor("brand_enquiry", "conversationId"),
};

export const hostKinds: Record<string, PushKind> = {
  // ── Sales and orders ───────────────────────────────────────────────────────
  "business.order_paid": row("orders", "quiet", "wait", {
    ...saleRow,
    link: (d) => {
      const [eventId, orderId] = [idIn(d, "eventId"), idIn(d, "orderId")];
      return eventId && orderId ? `${HOST}event/${eventId}/orders/${orderId}` : listing(d);
    },
  }),
  "business.event_sold_out": row("orders", "pop", "wait", { ...saleRow, link: listing }),
  "business.low_inventory": row("orders", "quiet", "wait", { ...saleRow, link: listing, collapse: keyFor("low_inventory", "eventId") }),
  "business.refund_processed": row("money", "quiet", "wait", { link: (d) => listing(d) ?? payments(d), group: perEvent }),
  "business.cancel_refunds_released": row("money", "pop", "wait", { link: linkTo("eventId", (id) => `${HOST}event/${id}`), group: perEvent }),
  "business.meeting_point_due": row("orders", "pop", "now", saleRow),
  "business.free_ticket_claimed": row("orders", "quiet", "wait", {
    ...saleRow,
    collapse: keyFor("free_ticket", "eventId"),
  }),
  ...each(["business.door_tap_not_completed", "business.door_tap_paid_unseen"], doorRow),

  // ── RSVPs ──────────────────────────────────────────────────────────────────
  "business.rsvp_new": row("orders", "quiet", "wait", { ...saleRow, link: rsvpGuests, collapse: keyFor("rsvp_new", "eventId") }),
  "business.rsvp_cancelled": row("orders", "quiet", "wait", { ...saleRow, link: rsvpGuests, collapse: keyFor("rsvp_cancelled", "eventId") }),
  "business.rsvp_approval_requested": row("orders", "pop", "wait", { ...saleRow, link: rsvpGuests, collapse: keyFor("rsvp_approval", "eventId") }),
  "business.rsvp_contribution_received": row("money", "quiet", "wait", { link: linkTo("eventId", (id) => `${HOST}rsvp/${id}`), group: perEvent }),

  // ── Money ──────────────────────────────────────────────────────────────────
  ...each(["business.payout_paid", "business.payouts_resumed"], money("pop", payments)),
  ...each([
    "business.payout_failed", "business.payout_late", "business.payout_debt_withheld", "business.payouts_paused",
    "business.account_status_changed", "stripe.payout_failed", "stripe.bank_verification_failed",
    "stripe.account_deauthorized", "stripe.detach_completed",
  ], money("pop", payments)),
  ...each([
    "business.payout_waiting_for_bank", "stripe.payout_release_blocked_kyc", "stripe.kyc_stall_reminder",
    "stripe.deadline_warning_7d", "stripe.deadline_warning_3d", "stripe.deadline_warning_1d",
  ], money("pop", addBank)),
  ...each(["business.dispute_opened", "business.dispute_action_needed"], money("pop", payments, { group: keyFor("dispute", "disputeId") })),
  // With the trip's id the app opens that trip's money page by itself, one step closer than any link.
  ...each(["business.installment_failed", "business.installment_at_risk"], money("pop", (d) => idIn(d, "eventId") ? null : payments(d))),
  // Refund updates reach the brand's managers through the Explorer app today.
  source_refund_brand_state: money("pop", payments),
  ...each(["business.partner_first_split", "business.partner_transfer_completed", "stripe.partner_detach_completed"],
    money("pop", () => `${HOST}partner/earnings`)),
  ...each(["business.discount_limit_80", "business.discount_ended", "business.discount_needs_attention"], row("updates", "pop", "wait", {
    link: (d) => {
      const discount = idIn(d, "discountId");
      return brandPage(discount ? `/discounts?focus=${discount}` : "/discounts")(d);
    },
  })),

  // ── Chats ──────────────────────────────────────────────────────────────────
  "business.brand_group_message": row("chats", "pop", "silent", {
    picture: brandPicture,
    group: keyFor("brand_group", "conversationId"),
    // A mention keeps its own notification; the rest of the chat updates one.
    collapse: (d) => d.mentioned === true ? null : keyFor("brand_group", "conversationId")(d),
  }),
  "business.brand_guest_message": row("chats", "pop", "silent", {
    picture: guestPicture,
    group: keyFor("brand_guests", "conversationId"),
    collapse: keyFor("brand_guests", "conversationId"),
  }),
  ...each(["business.brand_enquiry_new", "business.brand_enquiry_message"], row("chats", "pop", "silent", enquiryRow)),
  ...each(
    ["business.support_message", "business.support_ticket_reply", "business.support_new_ticket"],
    row("updates", "pop", "wait", { group: keyFor("support", "ticketId") }),
  ),
  "business.support_status_changed": row("updates", "quiet", "wait", { group: keyFor("support", "ticketId") }),
  "business.support_product_update": row("updates", "quiet", "wait"),

  // ── Venues and stays ───────────────────────────────────────────────────────
  ...each(["business.venue_order_placed", "business.venue_order_unacknowledged"], row("orders", "pop", "now", venueOrderRow)),
  ...each(
    ["business.venue_order_ready", "business.venue_till_paid_late", "business.venue_till_tap_paid_unseen", "business.venue_till_tap_not_completed"],
    tillRow,
  ),
  ...each(
    ["business.stay_request_received", "business.stay_reconciliation_attention", "business.stay_booking_confirmed"],
    row("orders", "pop", "wait", { link: venuePage("requests"), group: keyFor("venue", "venueId") }),
  ),
  // The same requests, under the kinds that still reach the team through the Explorer app.
  ...each(
    ["stay_request_action_needed", "stay_reconciliation_attention", "venue_request_received", "venue_request_action_needed"],
    row("orders", "pop", "wait", { link: venuePage("requests"), group: keyFor("venue", "venueId") }),
  ),
  ...each(
    ["business.claim_decision", "venue_claim_review", "venue_claim_feedback"],
    row("updates", "pop", "wait", { link: venueListing }),
  ),
  "business.venue_details_change_decision": row("updates", "pop", "wait", { link: venuePage("settings") }),
  // Not a link any installed app opens better than its own rule; its ids are there for the next one.
  "business.new_review": row("updates", "quiet", "wait", { link: () => null }),
  "business.local.review_posted": row("updates", "quiet", "wait"),

  // ── Team ───────────────────────────────────────────────────────────────────
  "business.team_member_joined": row("updates", "quiet", "wait", { link: brandPage("/team") }),
  "business.brand_invite_pending": row("updates", "pop", "wait", { link: () => null, picture: brandPicture }),

  // ── Marketing, ads and creators ────────────────────────────────────────────
  ...each(
    ["business.ad_rejected", "business.ad_part_rejected", "business.ad_paused", "business.ad_credit_low", "business.ad_ended"],
    row("updates", "pop", "wait", { link: adLink }),
  ),
  ...each(
    ["business.ad_live", "business.ad_slow_sales", "business.ad_creative_tired", "business.ad_last_tickets"],
    row("updates", "quiet", "wait", { link: adLink }),
  ),
  // The forms and campaigns pages show whichever brand is open, so no link is made up for these.
  ...each(["business.blast_form_closed", "business.brand_form_reminder_held"], row("updates", "pop", "wait")),
  ...each([
    "business.gig.interest", "business.gig.accepted", "business.gig.counter", "business.gig.cancelled",
    "business.gig.declined_refunded", "business.gig.dispute", "business.gig.post_due_soon", "business.gig.post_missed",
    "business.gig.posts_submitted", "business.gig.script_ready", "business.gig.shoot_confirmed", "business.gig.video_ready",
  ], row("updates", "pop", "wait", gigRow)),
  ...each(["business.gig.auto_approved", "business.gig.posts_live", "business.gig.rate"], row("updates", "quiet", "wait", gigRow)),
  ...each(["business.referral.budget_reached", "business.referral.flagged"], row("money", "pop", "wait")),
  ...each(["business.referral.budget_80", "business.referral.sale"], row("money", "quiet", "wait")),
  "business.referral.member_joined": row("updates", "quiet", "wait"),

  // ── Website ────────────────────────────────────────────────────────────────
  "business.site_admin_requested": row("updates", "pop", "wait"),
  "business.site_plan_reminder": row("updates", "quiet", "wait"),
  "business.site_start_requested": row("updates", "pop", "wait", { link: brandPage("/website") }),
  "business.site_domain": row("updates", "pop", "wait", { link: brandPage("/website/addresses") }),
  "business.website_request_ready": row("updates", "pop", "wait", { group: keyFor("support", "ticketId") }),

  // ── News from Mingla ───────────────────────────────────────────────────────
  ...each(
    ["business.community_announcement", "business.community_roadmap_updated", "business.mingla_update"],
    { ...row("news", "quiet", "wait"), purpose: "promo" },
  ),
};

function adLink(d: Data): string | null {
  const plan = idIn(d, "planId", "plan_id");
  return brandPage(plan ? `/ads/${plan}` : "/ads")(d);
}
