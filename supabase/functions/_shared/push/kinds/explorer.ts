// #4931: notification kinds sent to people in the Explorer app.
//
// A row with no `link` keeps the sender's own link, which was run through the installed app's link
// code and opens the right place. The coverage test repeats that for every row.
import { type Data, each, idIn, keyFor, linkTo, pictureOf, type PushKind, row, str } from "./types.ts";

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

export const explorerKinds: Record<string, PushKind> = {
  // ── Chats ──────────────────────────────────────────────────────────────────
  direct_message_received: row("chats", "pop", "silent", { picture: senderPicture, group: keyFor("dm", "conversationId") }),
  direct_card_message: row("chats", "pop", "silent", { picture: senderPicture, group: keyFor("dm", "conversationId") }),
  board_message_received: row("chats", "pop", "silent", { ...chatRow, collapse: keyFor("group", "conversationId") }),
  board_message_mention: row("chats", "pop", "silent", chatRow),
  board_card_message: row("chats", "pop", "silent", { picture: senderPicture, group: keyFor("card", "cardId") }),
  ...each(["message", "mention"], row("chats", "pop", "silent", {
    link: linkTo("conversationId", (id) => `mingla://messages/${id}`),
    group: keyFor("chat", "conversationId"),
  })),
  "explorer.brand_enquiry_reply": row("chats", "pop", "silent", {
    picture: brandPicture,
    group: keyFor("brand_enquiry", "conversationId"),
  }),

  // ── Friends and plans ──────────────────────────────────────────────────────
  friend_request_received: row("updates", "pop", "wait", { ...personRow, link: requests }),
  pair_request_received: row("updates", "pop", "wait", { ...personRow, link: requests }),
  friend_request_accepted: row("updates", "pop", "wait", { ...personRow, link: profile }),
  pair_request_accepted: row("updates", "pop", "wait", personRow),
  ...each(["paired_user_saved_card", "paired_user_visited"], row("updates", "quiet", "wait", { ...personRow, link: profile })),
  friend_going_to_event: row("updates", "quiet", "wait", { link: linkTo("eventId", event), picture: eventPicture }),
  ...each(["birthday_reminder", "holiday_reminder"], row("updates", "pop", "wait", {
    picture: pictureOf("person", "partnerId", "userId"),
  })),
  ...each(
    ["collaboration_invite_received", "session_card_locked", "session_plan_scheduled", "board_card_matched"],
    row("updates", "pop", "wait", { ...planRow, link: linkTo("sessionId", (id) => `mingla://session/${id}`) }),
  ),
  ...each(
    ["collaboration_invite_accepted", "collaboration_invite_declined", "session_member_joined", "session_member_left", "board_card_saved", "board_card_voted", "board_card_rsvp"],
    row("updates", "quiet", "wait", { ...planRow, link: linkTo("sessionId", (id) => `mingla://session/${id}`) }),
  ),
  // The plan's chat is gone, so there is nothing to open but the app.
  session_deleted: row("updates", "pop", "wait", { picture: senderPicture, link: () => "mingla://home" }),
  calendar_reminder_today: row("tickets", "pop", "now"),
  calendar_reminder_tomorrow: row("tickets", "pop", "wait"),
  visit_feedback_prompt: row("updates", "quiet", "wait"),

  // ── Tickets and orders ─────────────────────────────────────────────────────
  buyer_purchase_confirmation: row("tickets", "pop", "now", orderRow),
  // The reminder's own link also opens the ticket at the door.
  buyer_event_reminder: row("tickets", "pop", "now", { picture: eventPicture, group: orderRow.group }),
  buyer_meeting_point_sent: row("tickets", "pop", "now", orderRow),
  buyer_order_cancelled: row("orders", "pop", "wait", orderRow),
  ...each(["buyer_refund_issued", "buyer_refund_failed"], row("money", "pop", "wait", {
    link: (d) => {
      const order = idIn(d, "orderId");
      if (order) return purchase("order", order);
      const reservation = idIn(d, "reservation_id");
      return reservation ? purchase("reservation", reservation) : str(d, "deepLink");
    },
  })),
  source_refund_buyer_state: row("money", "pop", "wait", { link: purchaseLink("order", "orderId") }),
  payout_paid: row("money", "pop", "wait"),
  buyer_contribution_receipt: row("money", "quiet", "wait", { link: linkTo("eventId", event) }),
  ...each(
    ["installment_reminder", "installment_pay_link", "installment_approval_required"],
    row("money", "pop", "wait", { link: purchaseLink("order", "orderId") }),
  ),

  // ── RSVPs and invitations ──────────────────────────────────────────────────
  ...each(["rsvp_pass", "rsvp_approved", "rsvp_waitlist_promoted"], row("tickets", "pop", "wait", rsvpRow)),
  ...each(["rsvp_acknowledgement", "rsvp_denied", "rsvp_removed"], row("orders", "quiet", "wait", rsvpRow)),
  // To the person who invited them.
  rsvp_guest_released: row("orders", "quiet", "wait", { link: linkTo("eventId", event), picture: eventPicture }),
  rsvp_event_updated: row("orders", "pop", "now", rsvpRow),
  // The event or one night is cancelled: their order, their RSVP, or the event.
  buyer_event_cancelled: row("tickets", "pop", "now", {
    ...rsvpRow,
    link: (d) => idIn(d, "orderId") ? purchase("order", idIn(d, "orderId")!) : rsvpRow.link!(d),
  }),
  offering_invitation: row("updates", "pop", "wait", { link: linkTo("eventId", event), picture: eventPicture }),
  brand_form_request: row("tickets", "pop", "wait", { picture: eventPicture }),
  waitlist_spot_open: row("tickets", "pop", "now", { link: linkTo("eventId", event), picture: eventPicture }),
  attendance_claim_available: row("tickets", "quiet", "wait", orderRow),

  // ── Tables, stays and venue bookings ───────────────────────────────────────
  ...each(
    ["buyer_reservation_confirmed", "buyer_reservation_changed", "buyer_reservation_cancelled"],
    row("orders", "pop", "now", reservationRow),
  ),
  // The reminder's own link also opens the booking at the door.
  buyer_reservation_reminder: row("tickets", "pop", "now", { picture: brandPicture }),
  // No installed app can open a stay from a link, so these keep the app's own rule.
  ...each(
    ["stay_request_received", "stay_request_declined", "stay_reservation_confirmed", "stay_reservation_cancelled"],
    row("orders", "pop", "wait", { picture: brandPicture }),
  ),
  stay_payment_required: row("money", "pop", "wait"),
  stay_refund_state: row("money", "pop", "wait"),
  stay_reservation_reminder: row("tickets", "pop", "now", { picture: brandPicture }),
  ...each(
    ["venue_booking_confirmed", "venue_booking_changed", "venue_booking_cancelled"],
    row("orders", "pop", "now", venueBookingRow),
  ),
  ...each(["venue_request_declined", "venue_request_expired"], row("orders", "pop", "wait", venueBookingRow)),
  venue_visit_reminder: row("tickets", "pop", "now", venueBookingRow),
  venue_hold_expiring: row("orders", "pop", "now", venueBookingRow),
  ...each(
    ["venue_payment_required", "venue_balance_due", "venue_balance_overdue", "venue_refund_state"],
    row("money", "pop", "wait", { link: venueBookingRow.link }),
  ),
  venue_balance_paid: row("money", "quiet", "wait", { link: venueBookingRow.link }),
  venue_membership_renewal: row("money", "pop", "wait", { link: purchaseLink("venue_membership", "subscription_id") }),
  ...each(["venue_table_opened", "venue_waitlist_ready"], row("orders", "pop", "now", waitlistRow)),

  // ── Creators, Locals and referrals ─────────────────────────────────────────
  ...each([
    "creator.gig.cancelled", "creator.gig.counter_answered", "creator.gig.dispute", "creator.gig.fix_requested",
    "creator.gig.offer", "creator.gig.offer_cancelled", "creator.gig.offer_expiring", "creator.gig.post_missed",
    "creator.gig.post_reminder", "creator.gig.posts_failed", "creator.gig.script_locked",
    "creator.gig.shoot_confirmed", "creator.gig.video_approved",
  ], row("updates", "pop", "wait", {
    link: linkTo("contractId", (id) => `mingla://creator/contract/${id}`),
    picture: brandPicture,
    group: keyFor("contract", "contractId"),
  })),
  "creator.gig.match": row("updates", "quiet", "wait"),
  "creator.gig.rate": row("updates", "quiet", "wait", { group: keyFor("contract", "contractId") }),
  "creator.gig.released": row("money", "pop", "wait", { group: keyFor("contract", "contractId") }),
  "creator.verify.state": row("updates", "pop", "wait"),
  // Several of these carry a Host link, which the Explorer app cannot open.
  ...each(
    ["creator.referral.sale", "creator.referral.tier_up", "creator.referral.invite", "creator.referral.reversed"],
    row("money", "quiet", "wait", { link: earnings }),
  ),
  "creator.referral.paid": row("money", "pop", "wait", { link: earnings }),
  "creator.referral.payout_failed": row("money", "pop", "wait", { link: earnings }),
  ...each(
    ["consumer.referral.claim", "consumer.referral.earned", "consumer.referral.voucher"],
    row("money", "quiet", "wait", { link: earnings }),
  ),
  "consumer.referral.paid": row("money", "pop", "wait", { link: earnings }),
  ...each(
    ["consumer.referral.payout_account_needed", "payee.payout_account_needed", "payee.payout_account_needs_attention"],
    // The senders' own link names a page no installed app has.
    row("money", "pop", "wait", { link: earnings }),
  ),
  ...each(
    ["consumer.local.application_update", "consumer.local.changes_requested", "consumer.local.pick_open", "consumer.local.pick_reminder", "consumer.local.submit_reminder"],
    row("updates", "pop", "wait"),
  ),
  "consumer.local.published": row("updates", "quiet", "wait"),
  "consumer.local.paid": row("money", "pop", "wait"),

  // ── Mingla: support, account and news ──────────────────────────────────────
  ...each(
    ["explorer.support_reply", "explorer.support_status_changed"],
    row("updates", "pop", "wait", { group: keyFor("support", "ticketId") }),
  ),
  "explorer.support_product_update": row("updates", "quiet", "wait"),
  onboarding_incomplete: row("updates", "quiet", "wait"),
  trial_ending: row("money", "quiet", "wait"),
  referral_credited: row("money", "quiet", "wait"),
  ...each(
    ["re_engagement", "re_engagement_3d", "re_engagement_7d", "weekly_digest", "explorer_save_nudge", "discover_city_plans_live", "mingla_updates", "community_announcement"],
    { ...row("news", "quiet", "wait"), purpose: "promo" },
  ),
  // The page these open comes from the names of the brand and the event, not from ids.
  ...each(["brand_offering_invite", "brand_campaign_push"], { ...row("news", "quiet", "wait", { picture: brandPicture }), purpose: "promo" }),
};
