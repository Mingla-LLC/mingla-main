// #4931: notification kinds sent to hosts and their teams in the Host app.
//
// Every link names its brand or its item. A link that would open whichever brand is on screen is
// never sent: without the brand's id there is no link and the app's own rule for the kind opens.
import { type Data, each, idIn, keyFor, linkTo, newsUnlessImportant, pictureOf, type PushKind, row, str, withShort } from "./types.ts";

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
  row("money", loud, { link, ...more });
const saleRow: Partial<PushKind> = { picture: eventPicture, group: perEvent };
const venueOrderRow: Partial<PushKind> = {
  link: venuePage("orders"),
  group: keyFor("venue", "venueId"),
  collapse: keyFor("venue_order", "orderId"),
};
const tillRow = row("orders", "pop", { link: venuePage("till"), group: keyFor("venue", "venueId") });
/** The app opens the door screen by itself; the stored link opens the event page instead. */
const doorRow = row("orders", "pop", { link: () => null, picture: eventPicture, group: perEvent });
const gigRow: Partial<PushKind> = { group: keyFor("contract", "contractId") };
const enquiryRow: Partial<PushKind> = {
  picture: guestPicture,
  group: keyFor("brand_enquiry", "conversationId"),
};

const rows: Record<string, PushKind> = {
  // ── Sales and orders ───────────────────────────────────────────────────────
  "business.order_paid": row("orders", "quiet", {
    ...saleRow,
    link: (d) => {
      const [eventId, orderId] = [idIn(d, "eventId"), idIn(d, "orderId")];
      return eventId && orderId ? `${HOST}event/${eventId}/orders/${orderId}` : listing(d);
    },
  }),
  "business.event_sold_out": row("orders", "pop", { ...saleRow, link: listing }),
  "business.low_inventory": row("orders", "quiet", { ...saleRow, link: listing, collapse: keyFor("low_inventory", "eventId") }),
  "business.refund_processed": row("money", "quiet", { link: (d) => listing(d) ?? payments(d), group: perEvent }),
  "business.cancel_refunds_released": row("money", "pop", { link: linkTo("eventId", (id) => `${HOST}event/${id}`), group: perEvent }),
  "business.meeting_point_due": row("orders", "pop", saleRow),
  "business.free_ticket_claimed": row("orders", "quiet", {
    ...saleRow,
    collapse: keyFor("free_ticket", "eventId"),
  }),
  ...each(["business.door_tap_not_completed", "business.door_tap_paid_unseen"], doorRow),

  // ── RSVPs ──────────────────────────────────────────────────────────────────
  "business.rsvp_new": row("orders", "quiet", { ...saleRow, link: rsvpGuests, collapse: keyFor("rsvp_new", "eventId") }),
  "business.rsvp_cancelled": row("orders", "quiet", { ...saleRow, link: rsvpGuests, collapse: keyFor("rsvp_cancelled", "eventId") }),
  "business.rsvp_approval_requested": row("orders", "pop", { ...saleRow, link: rsvpGuests, collapse: keyFor("rsvp_approval", "eventId") }),
  "business.rsvp_contribution_received": row("money", "quiet", { link: linkTo("eventId", (id) => `${HOST}rsvp/${id}`), group: perEvent }),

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
  ...each(["business.discount_limit_80", "business.discount_ended", "business.discount_needs_attention"], row("updates", "pop", {
    link: (d) => {
      const discount = idIn(d, "discountId");
      return brandPage(discount ? `/discounts?focus=${discount}` : "/discounts")(d);
    },
  })),

  // ── Chats ──────────────────────────────────────────────────────────────────
  "business.brand_group_message": row("chats", "pop", {
    picture: brandPicture,
    group: keyFor("brand_group", "conversationId"),
    // A mention keeps its own notification; the rest of the chat updates one.
    collapse: (d) => d.mentioned === true ? null : keyFor("brand_group", "conversationId")(d),
  }),
  "business.brand_guest_message": row("chats", "pop", {
    picture: guestPicture,
    group: keyFor("brand_guests", "conversationId"),
    collapse: keyFor("brand_guests", "conversationId"),
  }),
  ...each(["business.brand_enquiry_new", "business.brand_enquiry_message"], row("chats", "pop", enquiryRow)),
  ...each(
    ["business.support_message", "business.support_ticket_reply", "business.support_new_ticket"],
    row("updates", "pop", { group: keyFor("support", "ticketId") }),
  ),
  "business.support_status_changed": row("updates", "quiet", { group: keyFor("support", "ticketId") }),
  "business.support_product_update": row("updates", "quiet"),

  // ── Venues and stays ───────────────────────────────────────────────────────
  ...each(["business.venue_order_placed", "business.venue_order_unacknowledged"], row("orders", "pop", venueOrderRow)),
  ...each(
    ["business.venue_order_ready", "business.venue_till_paid_late", "business.venue_till_tap_paid_unseen", "business.venue_till_tap_not_completed"],
    tillRow,
  ),
  ...each(
    ["business.stay_request_received", "business.stay_reconciliation_attention", "business.stay_booking_confirmed"],
    row("orders", "pop", { link: venuePage("requests"), group: keyFor("venue", "venueId") }),
  ),
  // The same requests, under the kinds that still reach the team through the Explorer app.
  ...each(
    ["stay_request_action_needed", "stay_reconciliation_attention", "venue_request_received", "venue_request_action_needed"],
    row("orders", "pop", { link: venuePage("requests"), group: keyFor("venue", "venueId") }),
  ),
  ...each(
    ["business.claim_decision", "business.venue_claim_feedback"],
    row("updates", "pop", { link: venueListing }),
  ),
  "business.venue_details_change_decision": row("updates", "pop", { link: venuePage("settings") }),
  // Not a link any installed app opens better than its own rule; its ids are there for the next one.
  "business.new_review": row("updates", "quiet", { link: () => null }),
  "business.local.review_posted": row("updates", "quiet"),

  // ── Team ───────────────────────────────────────────────────────────────────
  "business.team_member_joined": row("updates", "quiet", { link: brandPage("/team") }),
  "business.brand_invite_pending": row("updates", "pop", { link: () => null, picture: brandPicture }),

  // ── Marketing, ads and creators ────────────────────────────────────────────
  ...each(
    ["business.ad_rejected", "business.ad_part_rejected", "business.ad_paused", "business.ad_credit_low", "business.ad_ended"],
    row("updates", "pop", { link: adLink }),
  ),
  ...each(
    ["business.ad_live", "business.ad_slow_sales", "business.ad_creative_tired", "business.ad_last_tickets"],
    row("updates", "quiet", { link: adLink }),
  ),
  // The forms and campaigns pages show whichever brand is open, so no link is made up for these.
  ...each(["business.blast_form_closed", "business.brand_form_reminder_held"], row("updates", "pop")),
  ...each([
    "business.gig.interest", "business.gig.accepted", "business.gig.counter", "business.gig.cancelled",
    "business.gig.declined_refunded", "business.gig.dispute", "business.gig.post_due_soon", "business.gig.post_missed",
    "business.gig.posts_submitted", "business.gig.script_ready", "business.gig.shoot_confirmed", "business.gig.video_ready",
  ], row("updates", "pop", gigRow)),
  ...each(["business.gig.auto_approved", "business.gig.posts_live", "business.gig.rate"], row("updates", "quiet", gigRow)),
  ...each(["business.referral.budget_reached", "business.referral.flagged"], row("money", "pop")),
  ...each(["business.referral.budget_80", "business.referral.sale"], row("money", "quiet")),
  "business.referral.member_joined": row("updates", "quiet"),

  // ── Website ────────────────────────────────────────────────────────────────
  "business.site_admin_requested": row("updates", "pop"),
  "business.site_plan_reminder": row("updates", "quiet"),
  "business.site_start_requested": row("updates", "pop", { link: brandPage("/website") }),
  "business.site_domain": row("updates", "pop", { link: brandPage("/website/addresses") }),
  "business.website_request_ready": row("updates", "pop", { group: keyFor("support", "ticketId") }),

  // ── Loyalty card (#5022) ───────────────────────────────────────────────────
  ...each([
    "business.loyalty_question",
    "business.loyalty_stopped_for_refusals",
    "business.loyalty_owed_nothing_on",
    "business.loyalty_brand_delete_waits",
  ], row("updates", "pop", { link: brandPage("/loyalty") })),

  // ── News from Mingla ───────────────────────────────────────────────────────
  ...each(
    ["business.community_announcement", "business.community_roadmap_updated"],
    { ...row("news", "quiet"), purpose: "promo" },
  ),
  // What Mingla staff send to everyone from Admin. It makes a sound, and the news channel never does.
  "business.mingla_update": row("updates", "pop", { purpose: "promo", stack: newsUnlessImportant }),
  // An alert the team built. Each one stands on its own in the list.
  "business.custom_alert": row("updates", "pop", { purpose: "promo", picture: (d) => eventPicture(d) ?? brandPicture(d) }),
};

function adLink(d: Data): string | null {
  const plan = idIn(d, "planId", "plan_id");
  return brandPage(plan ? `/ads/${plan}` : "/ads")(d);
}

// The line under the title in both apps: 32 characters or fewer.
export const hostKinds = withShort(rows, {
  "You made a sale": "business.order_paid",
  "Every spot is gone": "business.event_sold_out",
  "Only a few spots left": "business.low_inventory",
  "A refund went out": "business.refund_processed business.cancel_refunds_released",
  "Tell guests where to meet": "business.meeting_point_due",
  "A free ticket was claimed": "business.free_ticket_claimed",
  "A door payment needs a check": "business.door_tap_not_completed business.door_tap_paid_unseen",
  "A guest is coming": "business.rsvp_new",
  "A guest can’t make it": "business.rsvp_cancelled",
  "Waiting for your approval": "business.rsvp_approval_requested",
  "A guest chipped in": "business.rsvp_contribution_received",
  "Money is on its way": "business.payout_paid",
  "Payouts are running again": "business.payouts_resumed",
  "Your payout didn’t go through": "business.payout_failed stripe.payout_failed",
  "Your payout is running late": "business.payout_late",
  "Part of a payout was held back": "business.payout_debt_withheld",
  "Payouts are paused": "business.payouts_paused",
  "Your payment account changed": "business.account_status_changed stripe.account_deauthorized stripe.detach_completed stripe.partner_detach_completed",
  "Check your bank details": "stripe.bank_verification_failed",
  "Add a bank to get paid": "business.payout_waiting_for_bank stripe.payout_release_blocked_kyc",
  "Finish your payment set-up": "stripe.kyc_stall_reminder stripe.deadline_warning_7d stripe.deadline_warning_3d stripe.deadline_warning_1d",
  "A guest disputed a payment": "business.dispute_opened",
  "Send your answer": "business.dispute_action_needed",
  "A trip payment was missed": "business.installment_failed",
  "A trip booking is at risk": "business.installment_at_risk",
  "A refund was updated": "source_refund_brand_state",
  "Your share is in": "business.partner_first_split",
  "The brand has a new owner": "business.partner_transfer_completed",
  "Most uses are gone": "business.discount_limit_80",
  "This discount has ended": "business.discount_ended",
  "This discount needs attention": "business.discount_needs_attention",
  "A guest has a question": "business.loyalty_question",
  "New people are paused": "business.loyalty_stopped_for_refusals",
  "You owe rewards with nothing on": "business.loyalty_owed_nothing_on",
  "Your brand can’t be deleted yet": "business.loyalty_brand_delete_waits",
  "New messages in your team": "business.brand_group_message",
  "A guest sent a message": "business.brand_guest_message business.brand_enquiry_message",
  "A new question from a guest": "business.brand_enquiry_new",
  "The Mingla team replied": "business.support_message",
  "A host replied": "business.support_ticket_reply",
  "A host needs help": "business.support_new_ticket",
  "Your request was updated": "business.support_status_changed",
  "Something you asked for is here": "business.support_product_update",
  "A new order to make": "business.venue_order_placed",
  "This order is still waiting": "business.venue_order_unacknowledged",
  "Ready to take out": "business.venue_order_ready",
  "A till payment needs a check": "business.venue_till_paid_late business.venue_till_tap_paid_unseen business.venue_till_tap_not_completed",
  "Waiting for your answer": "business.stay_request_received",
  "A booking needs a check": "business.stay_reconciliation_attention stay_reconciliation_attention",
  "A new booking": "business.stay_booking_confirmed",
  "Your team has a request": "stay_request_action_needed venue_request_received venue_request_action_needed",
  "We’ve reviewed your venue": "business.claim_decision",
  "Your venue needs a few changes": "business.venue_claim_feedback",
  "We’ve reviewed your changes": "business.venue_details_change_decision",
  "A new review": "business.new_review business.local.review_posted",
  "New on your team": "business.team_member_joined",
  "Join this team": "business.brand_invite_pending",
  "Your ad needs a change": "business.ad_rejected business.ad_part_rejected",
  "Your ad is paused": "business.ad_paused",
  "Your ad credit is low": "business.ad_credit_low",
  "Your ad has ended": "business.ad_ended",
  "Your ad is live": "business.ad_live",
  "Your ad could do better": "business.ad_slow_sales business.ad_creative_tired",
  "Last tickets: push your ad": "business.ad_last_tickets",
  "Your form has closed": "business.blast_form_closed",
  "Your reminder is on hold": "business.brand_form_reminder_held",
  "A creator is interested": "business.gig.interest",
  "Your gig was updated": "business.gig.accepted business.gig.shoot_confirmed business.gig.auto_approved business.gig.posts_live",
  "A creator suggested a change": "business.gig.counter",
  "This gig is off": "business.gig.cancelled business.gig.declined_refunded",
  "There’s a problem with this gig": "business.gig.dispute",
  "A post is due soon": "business.gig.post_due_soon",
  "A post was missed": "business.gig.post_missed",
  "Ready for your review": "business.gig.posts_submitted business.gig.script_ready business.gig.video_ready",
  "Rate this creator": "business.gig.rate",
  "Your referral budget is used up": "business.referral.budget_reached",
  "Check a referral": "business.referral.flagged",
  "Your referral budget is low": "business.referral.budget_80",
  "You made a referral sale": "business.referral.sale",
  "New in your referral group": "business.referral.member_joined",
  "Your team needs your OK": "business.site_admin_requested",
  "Your website is waiting": "business.site_plan_reminder business.site_start_requested",
  "Your web address was updated": "business.site_domain",
  "Your website change is ready": "business.website_request_ready",
  "News from Mingla": "business.community_announcement business.community_roadmap_updated business.mingla_update business.custom_alert",
});
