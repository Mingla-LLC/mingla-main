// #4931: notification kinds sent to people in the Explorer app.
//
// A row with no `link` keeps the sender's own link, which was run through the installed app's link
// code and opens the right place. The coverage test repeats that for every row.
import { type Data, each, idIn, keyFor, linkTo, newsUnlessImportant, pictureOf, type PushKind, row, str, withShort } from "./types.ts";

/** The other person's profile. */
const profile = (d: Data) => {
  const id = idIn(d, "userId", "actorId");
  return id ? `mingla://profile/${id}` : str(d, "deepLink");
};
const event = (id: string) => `mingla://event/${id}`;
const purchase = (kind: string, id: string) => `com.mingla.app.v2://purchases/${kind}/${id}`;
const purchaseLink = (kind: string, key: string) => linkTo(key, (id) => purchase(kind, id));
const requests = () => "mingla://connections?tab=requests";
const earnings = () => "mingla://earnings";

const eventPicture = pictureOf("event", "eventId");
const senderPicture = pictureOf("person", "actorId");
const brandPicture = pictureOf("brand", "brandId");
/** A person's photo, or the brand's when the brand is writing. */
const writerPicture = (d: Data) => senderPicture(d) ?? brandPicture(d);

const orderRow: Partial<PushKind> = {
  link: purchaseLink("order", "orderId"),
  picture: eventPicture,
  group: keyFor("event", "eventId"),
};
const rsvpRow: Partial<PushKind> = {
  link: (d) => {
    const rsvp = idIn(d, "registrationId");
    if (rsvp) return purchase("rsvp", rsvp);
    const id = idIn(d, "eventId");
    return id ? event(id) : null;
  },
  picture: eventPicture,
  group: keyFor("event", "eventId"),
};
const reservationRow: Partial<PushKind> = {
  link: purchaseLink("reservation", "reservation_id"),
  picture: brandPicture,
};
const venueBookingRow: Partial<PushKind> = {
  link: purchaseLink("venue_booking", "bookingId"),
  picture: brandPicture,
};
const waitlistRow: Partial<PushKind> = {
  link: purchaseLink("venue_waitlist", "waitlist_id"),
  picture: brandPicture,
};
const chatRow: Partial<PushKind> = {
  picture: writerPicture,
  group: keyFor("group", "conversationId"),
};
const planRow: Partial<PushKind> = {
  picture: senderPicture,
  group: keyFor("session", "sessionId"),
};
const personRow: Partial<PushKind> = { picture: senderPicture };

// No picture: a host's photo would name them on the lock screen of somebody who asked us not to.
const cardRow: Partial<PushKind> = {
  link: linkTo("cardId", (id) => `mingla://profile?loyalty=${id}`),
  group: keyFor("loyalty", "cardId"),
};

const rows: Record<string, PushKind> = {
  // ── Chats ──────────────────────────────────────────────────────────────────
  direct_message_received: row("chats", "pop", { picture: senderPicture, group: keyFor("dm", "conversationId") }),
  direct_card_message: row("chats", "pop", { picture: senderPicture, group: keyFor("dm", "conversationId") }),
  board_message_received: row("chats", "pop", { ...chatRow, collapse: keyFor("group", "conversationId") }),
  board_message_mention: row("chats", "pop", chatRow),
  board_card_message: row("chats", "pop", { picture: senderPicture, group: keyFor("card", "cardId") }),
  ...each(["message", "mention"], row("chats", "pop", {
    link: linkTo("conversationId", (id) => `mingla://messages/${id}`),
    group: keyFor("chat", "conversationId"),
  })),
  "explorer.brand_enquiry_reply": row("chats", "pop", {
    picture: brandPicture,
    group: keyFor("brand_enquiry", "conversationId"),
  }),

  // ── Friends and plans ──────────────────────────────────────────────────────
  friend_request_received: row("updates", "pop", { ...personRow, link: requests }),
  pair_request_received: row("updates", "pop", { ...personRow, link: requests }),
  friend_request_accepted: row("updates", "pop", { ...personRow, link: profile }),
  pair_request_accepted: row("updates", "pop", personRow),
  ...each(["paired_user_saved_card", "paired_user_visited"], row("updates", "quiet", { ...personRow, link: profile })),
  friend_going_to_event: row("updates", "quiet", { link: linkTo("eventId", event), picture: eventPicture }),
  ...each(["birthday_reminder", "holiday_reminder"], row("updates", "pop", {
    picture: pictureOf("person", "partnerId", "userId"),
  })),
  ...each(
    ["collaboration_invite_received", "session_card_locked", "session_plan_scheduled", "board_card_matched"],
    row("updates", "pop", { ...planRow, link: linkTo("sessionId", (id) => `mingla://session/${id}`) }),
  ),
  ...each(
    ["collaboration_invite_accepted", "collaboration_invite_declined", "session_member_joined", "session_member_left", "board_card_saved", "board_card_voted", "board_card_rsvp"],
    row("updates", "quiet", { ...planRow, link: linkTo("sessionId", (id) => `mingla://session/${id}`) }),
  ),
  // The plan's chat is gone, so there is nothing to open but the app.
  session_deleted: row("updates", "pop", { picture: senderPicture, link: () => "mingla://home" }),
  calendar_reminder_today: row("tickets", "pop"),
  calendar_reminder_tomorrow: row("tickets", "pop"),
  visit_feedback_prompt: row("updates", "quiet"),

  // ── Tickets and orders ─────────────────────────────────────────────────────
  buyer_purchase_confirmation: row("tickets", "pop", orderRow),
  // The reminder's own link also opens the ticket at the door.
  buyer_event_reminder: row("tickets", "pop", { picture: eventPicture, group: orderRow.group }),
  buyer_meeting_point_sent: row("tickets", "pop", orderRow),
  buyer_order_cancelled: row("orders", "pop", orderRow),
  ...each(["buyer_refund_issued", "buyer_refund_failed"], row("money", "pop", {
    link: (d) => {
      const order = idIn(d, "orderId");
      if (order) return purchase("order", order);
      const reservation = idIn(d, "reservation_id");
      return reservation ? purchase("reservation", reservation) : str(d, "deepLink");
    },
  })),
  source_refund_buyer_state: row("money", "pop", { link: purchaseLink("order", "orderId") }),
  payout_paid: row("money", "pop"),
  buyer_contribution_receipt: row("money", "quiet", { link: linkTo("eventId", event) }),
  ...each(
    ["installment_reminder", "installment_pay_link", "installment_approval_required"],
    row("money", "pop", { link: purchaseLink("order", "orderId") }),
  ),

  // ── RSVPs and invitations ──────────────────────────────────────────────────
  ...each(["rsvp_pass", "rsvp_approved", "rsvp_waitlist_promoted"], row("tickets", "pop", rsvpRow)),
  ...each(["rsvp_acknowledgement", "rsvp_denied", "rsvp_removed"], row("orders", "quiet", rsvpRow)),
  // To the person who invited them.
  rsvp_guest_released: row("orders", "quiet", { link: linkTo("eventId", event), picture: eventPicture }),
  rsvp_event_updated: row("orders", "pop", rsvpRow),
  // The event or one night is cancelled: their order, their RSVP, or the page the sender chose,
  // because a hidden event's page no longer opens.
  buyer_event_cancelled: row("tickets", "pop", {
    ...rsvpRow,
    link: (d) => {
      const order = idIn(d, "orderId");
      if (order) return purchase("order", order);
      return idIn(d, "registrationId") ? rsvpRow.link!(d) : str(d, "deepLink") ?? rsvpRow.link!(d);
    },
  }),
  offering_invitation: row("updates", "pop", { link: linkTo("eventId", event), picture: eventPicture }),
  brand_form_request: row("tickets", "pop", { picture: eventPicture }),
  waitlist_spot_open: row("tickets", "pop", { link: linkTo("eventId", event), picture: eventPicture }),
  attendance_claim_available: row("tickets", "quiet", orderRow),

  // ── Tables, stays and venue bookings ───────────────────────────────────────
  ...each(
    ["buyer_reservation_confirmed", "buyer_reservation_changed", "buyer_reservation_cancelled"],
    row("orders", "pop", reservationRow),
  ),
  // The reminder's own link also opens the booking at the door.
  buyer_reservation_reminder: row("tickets", "pop", { picture: brandPicture }),
  // No installed app can open a stay from a link, so these keep the app's own rule.
  ...each(
    ["stay_request_received", "stay_request_declined", "stay_reservation_confirmed", "stay_reservation_cancelled"],
    row("orders", "pop", { picture: brandPicture }),
  ),
  stay_payment_required: row("money", "pop"),
  stay_refund_state: row("money", "pop"),
  stay_reservation_reminder: row("tickets", "pop", { picture: brandPicture }),
  ...each(
    ["venue_booking_confirmed", "venue_booking_changed", "venue_booking_cancelled"],
    row("orders", "pop", venueBookingRow),
  ),
  ...each(["venue_request_declined", "venue_request_expired"], row("orders", "pop", venueBookingRow)),
  venue_visit_reminder: row("tickets", "pop", venueBookingRow),
  venue_hold_expiring: row("orders", "pop", venueBookingRow),
  ...each(
    ["venue_payment_required", "venue_balance_due", "venue_balance_overdue", "venue_refund_state"],
    row("money", "pop", { link: venueBookingRow.link }),
  ),
  venue_balance_paid: row("money", "quiet", { link: venueBookingRow.link }),
  venue_membership_renewal: row("money", "pop", { link: purchaseLink("venue_membership", "subscription_id") }),
  ...each(["venue_table_opened", "venue_waitlist_ready"], row("orders", "pop", waitlistRow)),

  // ── Creators, Locals and referrals ─────────────────────────────────────────
  ...each([
    "creator.gig.cancelled", "creator.gig.counter_answered", "creator.gig.dispute", "creator.gig.fix_requested",
    "creator.gig.offer", "creator.gig.offer_cancelled", "creator.gig.offer_expiring", "creator.gig.post_missed",
    "creator.gig.post_reminder", "creator.gig.posts_failed", "creator.gig.script_locked",
    "creator.gig.shoot_confirmed", "creator.gig.video_approved",
  ], row("updates", "pop", {
    link: linkTo("contractId", (id) => `mingla://creator/contract/${id}`),
    picture: brandPicture,
    group: keyFor("contract", "contractId"),
  })),
  "creator.gig.match": row("updates", "quiet"),
  "creator.gig.rate": row("updates", "quiet", { group: keyFor("contract", "contractId") }),
  "creator.gig.released": row("money", "pop", { group: keyFor("contract", "contractId") }),
  "creator.verify.state": row("updates", "pop"),
  // Several of these carry a Host link, which the Explorer app cannot open.
  ...each(
    ["creator.referral.sale", "creator.referral.tier_up", "creator.referral.invite", "creator.referral.reversed"],
    row("money", "quiet", { link: earnings }),
  ),
  "creator.referral.paid": row("money", "pop", { link: earnings }),
  "creator.referral.payout_failed": row("money", "pop", { link: earnings }),
  ...each(
    ["consumer.referral.claim", "consumer.referral.earned", "consumer.referral.voucher"],
    row("money", "quiet", { link: earnings }),
  ),
  "consumer.referral.paid": row("money", "pop", { link: earnings }),
  ...each(
    ["consumer.referral.payout_account_needed", "payee.payout_account_needed", "payee.payout_account_needs_attention"],
    // The senders' own link names a page no installed app has.
    row("money", "pop", { link: earnings }),
  ),
  ...each(
    ["consumer.local.application_update", "consumer.local.changes_requested", "consumer.local.pick_open", "consumer.local.pick_reminder", "consumer.local.submit_reminder"],
    row("updates", "pop"),
  ),
  "consumer.local.published": row("updates", "quiet"),
  "consumer.local.paid": row("money", "pop"),

  // ── Mingla: support, account and news ──────────────────────────────────────
  ...each(
    ["explorer.support_reply", "explorer.support_status_changed"],
    row("updates", "pop", { group: keyFor("support", "ticketId") }),
  ),
  "explorer.support_product_update": row("updates", "quiet"),
  onboarding_incomplete: row("updates", "quiet"),
  trial_ending: row("money", "quiet"),
  referral_credited: row("money", "quiet"),
  ...each(
    ["re_engagement", "re_engagement_3d", "re_engagement_7d", "weekly_digest", "explorer_save_nudge", "discover_city_plans_live", "community_announcement"],
    { ...row("news", "quiet"), purpose: "promo" },
  ),
  // What Mingla staff send to everyone from Admin. It makes a sound, and the news channel never does.
  mingla_updates: row("updates", "pop", { purpose: "promo", stack: newsUnlessImportant }),
  // An alert the team built. Each one stands on its own in the list.
  custom_alert: row("updates", "pop", { purpose: "promo", picture: (d) => eventPicture(d) ?? brandPicture(d) }),
  // The page these open comes from the names of the brand and the event, not from ids.
  ...each(["brand_offering_invite", "brand_campaign_push"], { ...row("news", "quiet", { picture: brandPicture }), purpose: "promo" }),

  // ── Loyalty cards (#5022) ──────────────────────────────────────────────────
  ...each(["loyalty_stamp_added", "loyalty_points_added"], row("updates", "quiet", cardRow)),
  ...each([
    "loyalty_reward_ready",
    "loyalty_cant_give",
    "loyalty_request_answered",
    "loyalty_points_taken_back",
    "loyalty_deal_worse",
    "loyalty_deal_worse_soon",
    "loyalty_closing",
    "loyalty_closing_30_days",
    "loyalty_closing_7_days",
    "loyalty_closing_cancelled",
    "loyalty_quiet_warning",
    "loyalty_paused",
    "loyalty_host_left",
  ], row("updates", "pop", cardRow)),
  loyalty_reward_ending: row("updates", "pop", { ...cardRow, purpose: "promo" }),
};

// The line under the title in both apps: 32 characters or fewer.
export const explorerKinds = withShort(rows, {
  "Stamp added": "loyalty_stamp_added",
  "Points added": "loyalty_points_added",
  "Your reward is ready": "loyalty_reward_ready",
  "Your reward ends soon": "loyalty_reward_ending",
  "Your reward is back": "loyalty_cant_give",
  "About your missing stamp": "loyalty_request_answered",
  "Your reward isn’t waiting": "loyalty_points_taken_back",
  "Your deal is changing": "loyalty_deal_worse",
  "Your deal changes soon": "loyalty_deal_worse_soon",
  "This program is ending": "loyalty_closing loyalty_closing_30_days loyalty_closing_7_days",
  "Good news": "loyalty_closing_cancelled",
  "Your card ends soon": "loyalty_quiet_warning",
  "Your card is paused": "loyalty_paused",
  "This host has left Mingla": "loyalty_host_left",
  "Sent you a message": "direct_message_received message",
  "Shared a card with you": "direct_card_message",
  "New messages in this chat": "board_message_received",
  "Mentioned you in a chat": "board_message_mention mention",
  "Commented on a card": "board_card_message",
  "Replied to your question": "explorer.brand_enquiry_reply",
  "Wants to be friends": "friend_request_received",
  "Wants to pair with you": "pair_request_received",
  "You’re friends now": "friend_request_accepted",
  "You’re paired now": "pair_request_accepted",
  "Saved a new place": "paired_user_saved_card",
  "Went somewhere new": "paired_user_visited",
  "See what they’re going to": "friend_going_to_event",
  "Plan something for them": "birthday_reminder",
  "Plan something together": "holiday_reminder",
  "Invited you to a plan": "collaboration_invite_received",
  "A pick is locked in": "session_card_locked",
  "The time is set": "session_plan_scheduled",
  "You all liked the same place": "board_card_matched",
  "Joined your plan": "collaboration_invite_accepted session_member_joined",
  "Can’t make your plan": "collaboration_invite_declined",
  "Left your plan": "session_member_left",
  "Something new in your plan": "board_card_saved board_card_voted board_card_rsvp",
  "This plan was removed": "session_deleted",
  "It’s today": "calendar_reminder_today",
  "It’s tomorrow": "calendar_reminder_tomorrow",
  "How was it?": "visit_feedback_prompt",
  "Your ticket is ready": "buyer_purchase_confirmation",
  "Coming up soon": "buyer_event_reminder",
  "See where to meet": "buyer_meeting_point_sent",
  "Your order was cancelled": "buyer_order_cancelled",
  "Your refund is on its way": "buyer_refund_issued",
  "Your refund needs attention": "buyer_refund_failed",
  "Your refund was updated": "source_refund_buyer_state stay_refund_state venue_refund_state",
  "Your money was sent": "payout_paid creator.gig.released creator.referral.paid consumer.referral.paid consumer.local.paid",
  "Thanks for chipping in": "buyer_contribution_receipt",
  "A payment is due": "installment_reminder installment_pay_link stay_payment_required venue_payment_required venue_balance_due",
  "Your bank needs your OK": "installment_approval_required",
  "Your pass is ready": "rsvp_pass",
  "You’re approved": "rsvp_approved",
  "You’re off the waitlist": "rsvp_waitlist_promoted",
  "Your reply is in": "rsvp_acknowledgement",
  "Your request wasn’t approved": "rsvp_denied",
  "You’re no longer on the list": "rsvp_removed",
  "Your guest can’t make it": "rsvp_guest_released",
  "The details changed": "rsvp_event_updated",
  "This event is cancelled": "buyer_event_cancelled",
  "You’re invited": "offering_invitation",
  "The host needs a few details": "brand_form_request",
  "A spot just opened": "waitlist_spot_open",
  "Claim your attendance": "attendance_claim_available",
  "Your booking is confirmed": "buyer_reservation_confirmed stay_reservation_confirmed venue_booking_confirmed",
  "Your booking changed": "buyer_reservation_changed venue_booking_changed",
  "Your booking was cancelled": "buyer_reservation_cancelled stay_reservation_cancelled venue_booking_cancelled",
  "Your booking is coming up": "buyer_reservation_reminder stay_reservation_reminder venue_visit_reminder",
  "Your request was sent": "stay_request_received",
  "Your request wasn’t accepted": "stay_request_declined venue_request_declined",
  "Your request ran out of time": "venue_request_expired",
  "Your hold ends soon": "venue_hold_expiring",
  "A payment is overdue": "venue_balance_overdue",
  "Your balance is paid": "venue_balance_paid",
  "Your membership renews soon": "venue_membership_renewal",
  "Your table is ready": "venue_table_opened venue_waitlist_ready",
  "This gig is off": "creator.gig.cancelled creator.gig.offer_cancelled",
  "Your gig was updated": "creator.gig.counter_answered creator.gig.script_locked creator.gig.shoot_confirmed creator.gig.video_approved",
  "There’s a problem with this gig": "creator.gig.dispute",
  "Your gig needs a change": "creator.gig.fix_requested creator.gig.posts_failed",
  "You have a new offer": "creator.gig.offer",
  "This offer ends soon": "creator.gig.offer_expiring",
  "You missed a post": "creator.gig.post_missed",
  "Your post is due": "creator.gig.post_reminder consumer.local.submit_reminder",
  "A gig that suits you": "creator.gig.match",
  "Rate this gig": "creator.gig.rate",
  "Your creator check was updated": "creator.verify.state",
  "You earned something": "creator.referral.sale consumer.referral.earned referral_credited",
  "You reached a new level": "creator.referral.tier_up",
  "You can earn with this host": "creator.referral.invite",
  "An earning was taken back": "creator.referral.reversed",
  "Your payout didn’t go through": "creator.referral.payout_failed",
  "Claim your reward": "consumer.referral.claim consumer.referral.voucher",
  "Tell us where to pay you": "consumer.referral.payout_account_needed payee.payout_account_needed",
  "Check your payout details": "payee.payout_account_needs_attention",
  "Your application was updated": "consumer.local.application_update",
  "Your pick needs a change": "consumer.local.changes_requested",
  "Choose your next pick": "consumer.local.pick_open consumer.local.pick_reminder",
  "Your pick is live": "consumer.local.published",
  "The Mingla team replied": "explorer.support_reply",
  "Your request was updated": "explorer.support_status_changed",
  "Something you asked for is here": "explorer.support_product_update",
  "Finish setting up": "onboarding_incomplete",
  "Your trial ends soon": "trial_ending",
  "See what’s on near you": "re_engagement re_engagement_3d re_engagement_7d weekly_digest discover_city_plans_live",
  "Still thinking about it?": "explorer_save_nudge",
  "News from Mingla": "community_announcement mingla_updates custom_alert",
  "From a host": "brand_offering_invite brand_campaign_push",
});
