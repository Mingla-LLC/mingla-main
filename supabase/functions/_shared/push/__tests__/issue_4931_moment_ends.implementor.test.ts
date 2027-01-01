// MINGLA-INVARIANT: I-4931-NEWS-NEVER-EXPIRES | issue #4931 | Only a kind in this list may end: a reminder or an offer that is no use after a moment. News that something happened (booked, cancelled, sent in, approved, paid, refunded) is not here and goes however late. A time a sender adds to it is ignored. When in doubt a kind stays out: late is better than lost. issue_4931_moment_ends.implementor.test.ts holds the other kinds, so a new one has to be decided.
// issue #4931: which alerts end. Every kind that can be sent is here once: with its end and why in momentEnds.ts, or
// below as one that never ends. Decide a new kind by adding it to one of the two. When in doubt it never ends.
// FAILS-ON-REVERT: news that carries a time is dropped again when momentEnd reads valid_until for every kind, and the
// advert's credit warning never ends when its date is not read from its details.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { decideCreditLowNotice, sendHostAdNotices } from "../../hostAdNotices.ts";
import { endOfToday, KINDS_THAT_END, momentEnd } from "../momentEnds.ts";
import { PUSH_KINDS } from "../pushKinds.ts";

type Row = Record<string, unknown>;
const MADE = "2026-12-20T10:00:00.000Z";
const T = "2026-12-21T10:00:00.000Z";
const iso = (end: number | null) => end === null ? null : new Date(end).toISOString();
/** The end of an alert as the queue keeps it, in either of its two shapes. */
const end = (kind: string, data: Row = {}, old = false, made = MADE) =>
  iso(momentEnd(old
    ? { category_key: "legacy_quiet_hours_push", payload: { legacy: { type: kind, data } }, created_at: made }
    : { category_key: kind, payload: data, created_at: made }));

const NEVER_ENDS: Record<string, string> = {
  "Carries a time, but it is news, or still to be done after that time": `
    installment_reminder venue_request_action_needed admin.dispute admin.ticket_late business.gig.shoot_confirmed
    creator.gig.shoot_confirmed creator.gig.match creator.gig.script_locked creator.gig.video_approved
    business.gig.counter business.gig.script_ready business.gig.video_ready business.stay_request_received
    business.table_booked business.table_requested business.table_cancelled business.booking_cancelled_by_guest
    business.private_hire_request buyer_meeting_point_sent buyer_event_updated buyer_reservation_confirmed
    buyer_reservation_changed plan_moved session_plan_scheduled rsvp_waitlist_promoted rsvp_pass
    stripe.kyc_stall_reminder stay_reservation_reminder stay_request_action_needed`,
  "In doubt, so late rather than lost": `
    waitlist_spot_open business.ad_last_tickets business.low_inventory business.discount_limit_80
    business.venue_till_tap_not_completed business.door_tap_not_completed explorer_save_nudge offering_invitation
    brand_offering_invite brand_campaign_push`,
  "Someone wrote, asked, answered or did something": `
    direct_message_received direct_card_message board_message_received board_message_mention board_card_message message
    mention explorer.brand_enquiry_reply friend_request_received pair_request_received friend_request_accepted
    pair_request_accepted paired_user_saved_card paired_user_visited friend_going_to_event
    collaboration_invite_received session_card_locked board_card_matched collaboration_invite_accepted
    collaboration_invite_declined session_member_joined session_member_left board_card_saved board_card_voted
    board_card_rsvp session_deleted visit_feedback_prompt creator.referral.invite explorer.support_reply
    community_announcement business.brand_group_message business.brand_guest_message business.brand_enquiry_new
    business.brand_enquiry_message business.support_message business.support_ticket_reply business.new_review
    business.local.review_posted business.team_member_joined business.brand_invite_pending
    business.referral.member_joined business.community_announcement business.community_roadmap_updated
    business.team_message business.team_group_message business.team_mention ticket_from_friend ticket_claimed_by_friend
    group_join_request business.community_new_reply business.community_answer business.invite_declined
    admin.card_message admin.whatsapp_message admin.text_reply admin.creator_reply admin.ticket_note`,
  "Money": `
    buyer_purchase_confirmation buyer_refund_issued buyer_refund_failed source_refund_buyer_state payout_paid
    buyer_contribution_receipt installment_pay_link installment_approval_required stay_refund_state
    venue_balance_overdue venue_refund_state venue_balance_paid creator.gig.dispute creator.referral.sale
    creator.referral.tier_up creator.referral.reversed creator.referral.paid creator.referral.payout_failed
    consumer.referral.claim consumer.referral.earned consumer.referral.voucher consumer.referral.paid
    consumer.referral.payout_account_needed payee.payout_account_needed payee.payout_account_needs_attention
    consumer.local.paid referral_credited business.order_paid business.refund_processed
    business.cancel_refunds_released business.door_tap_paid_unseen business.rsvp_contribution_received
    business.payout_paid business.payouts_resumed business.payout_failed business.payout_late
    business.payout_debt_withheld business.payouts_paused stripe.payout_failed stripe.bank_verification_failed
    stripe.account_deauthorized stripe.detach_completed business.payout_waiting_for_bank
    stripe.payout_release_blocked_kyc business.dispute_opened business.dispute_action_needed
    business.installment_failed business.installment_at_risk source_refund_brand_state business.partner_first_split
    business.partner_transfer_completed stripe.partner_detach_completed business.discount_ended
    business.discount_needs_attention business.venue_till_paid_late business.venue_till_tap_paid_unseen
    business.gig.declined_refunded business.gig.dispute business.referral.budget_reached business.referral.flagged
    business.referral.budget_80 business.referral.sale installment_payment_failed business.refund_stuck
    business.dispute_won business.dispute_lost admin.payout_stuck`,
  "A booking, ticket, place or order": `
    buyer_order_cancelled rsvp_approved rsvp_acknowledgement rsvp_denied rsvp_removed rsvp_guest_released
    rsvp_event_updated buyer_event_cancelled attendance_claim_available buyer_reservation_cancelled
    stay_request_received stay_request_declined stay_reservation_confirmed stay_reservation_cancelled
    venue_booking_confirmed venue_booking_changed venue_booking_cancelled venue_request_declined venue_request_expired
    business.event_sold_out business.free_ticket_claimed business.rsvp_new business.rsvp_cancelled
    business.rsvp_approval_requested business.support_new_ticket business.venue_order_placed business.venue_order_ready
    business.stay_reconciliation_attention business.stay_booking_confirmed stay_reconciliation_attention
    venue_request_received business.venue_claim_feedback business.venue_details_change_decision venue_order_ready
    venue_order_cancelled followed_brand_event stay_request_expired rsvp_guest_pass_removed venue_membership_ended
    venue_membership_lapsed plan_cancelled business.event_removed admin.ticket_given admin.venue_claim`,
  "A gig, a Local or a creator": `
    creator.gig.cancelled creator.gig.counter_answered creator.gig.fix_requested creator.gig.offer_cancelled
    creator.gig.post_missed creator.gig.posts_failed creator.gig.rate creator.gig.released creator.verify.state
    consumer.local.application_update consumer.local.changes_requested consumer.local.published business.gig.interest
    business.gig.accepted business.gig.cancelled business.gig.post_missed business.gig.posts_submitted
    business.gig.auto_approved business.gig.posts_live business.gig.rate`,
  "What the team, an account, an ad or a site needs to know": `
    explorer.support_status_changed explorer.support_product_update business.account_status_changed
    business.support_status_changed business.support_product_update business.claim_decision business.ad_rejected
    business.ad_part_rejected business.ad_paused business.ad_ended business.ad_live business.ad_slow_sales
    business.ad_creative_tired business.blast_form_closed business.brand_form_reminder_held
    business.site_admin_requested business.site_plan_reminder business.site_start_requested business.site_domain
    business.website_request_ready business.mingla_update business.team_decision admin.product_signal_new
    business.listing_removed business.morning_after business.campaign_finished business.campaign_failed
    business.campaign_paused business.role_changed business.role_removed admin.content_tag admin.report
    admin.application admin.service_down admin.content_given admin.content_ready`,
  "Loyalty: the queue itself drops one that is no longer true or two days old (#5022)": `
    loyalty_stamp_added loyalty_points_added loyalty_reward_ready loyalty_reward_ending loyalty_cant_give
    loyalty_request_answered loyalty_points_taken_back loyalty_deal_worse loyalty_deal_worse_soon loyalty_closing
    loyalty_closing_30_days loyalty_closing_7_days loyalty_closing_cancelled loyalty_quiet_warning loyalty_paused
    loyalty_host_left business.loyalty_question business.loyalty_stopped_for_refusals business.loyalty_owed_nothing_on
    business.loyalty_brand_delete_waits`,
  "Written to be read whenever": `
    onboarding_incomplete re_engagement re_engagement_3d re_engagement_7d discover_city_plans_live mingla_updates`,
};
const never = Object.values(NEVER_ENDS).flatMap((kinds) => kinds.trim().split(/\s+/));

/** What the sender of each kind that ends puts in, and the end that means. */
const said: [Row, string] = [{ valid_until: T }, T];
const deadline: [Row, string] = [{ deadline_at: T }, T];
const nextDay: [Row, string] = [{}, T];
const picks: [Row, string] = [{ month: "2026-12-15" }, "2026-12-22T00:00:00.000Z"];
const stripe: [Row, string] = [{ current_deadline: Date.parse(T) / 1000 }, T];
const ENDS: Record<string, [Row, string]> = {
  buyer_event_reminder: [{ reserved_for: T }, T],
  buyer_reservation_reminder: [{ reserved_for: T }, T],
  event_reminder_guest: [{ startsAt: T }, T],
  venue_visit_reminder: [{ starts_at: T }, T],
  brand_form_request: [{ event_date: T }, T],
  stay_check_in_tomorrow: said,
  calendar_reminder_today: said,
  calendar_reminder_tomorrow: said,
  birthday_reminder: said,
  holiday_reminder: said,
  "business.event_day": said,
  "business.door_duty": said,
  "business.meeting_point_due": said,
  custom_alert: said,
  "business.custom_alert": said,
  venue_hold_expiring: [{ hold_until: T }, T],
  venue_payment_required: [{ hold_until: T }, T],
  venue_balance_due: [{ balance_due_at: T }, T],
  venue_membership_renewal: [{ grace_ends_on: "2026-12-21" }, "2026-12-22T12:00:00.000Z"],
  stay_payment_required: [{ payment_deadline: T }, T],
  trial_ending: said,
  "creator.gig.offer": deadline,
  "creator.gig.offer_expiring": deadline,
  "creator.gig.post_reminder": deadline,
  "business.gig.post_due_soon": deadline,
  "business.dispute_due_soon": said,
  "business.ad_credit_low": [{ details: { stops_on: "2026-12-21" } }, "2026-12-22T12:00:00.000Z"],
  "consumer.local.pick_open": picks,
  "consumer.local.pick_reminder": picks,
  "consumer.local.submit_reminder": [{}, "2027-01-04T00:00:00.000Z"],
  "stripe.deadline_warning_1d": stripe,
  "stripe.deadline_warning_3d": stripe,
  "stripe.deadline_warning_7d": stripe,
  venue_table_opened: said,
  venue_waitlist_ready: [{}, "2026-12-20T12:00:00.000Z"],
  "business.venue_order_unacknowledged": [{ escalationLevel: 1, unackedSeconds: 60 }, "2026-12-20T10:04:00.000Z"],
  "admin.morning_summary": nextDay,
  "business.daily_count": nextDay,
  "business.team_due": nextDay,
  weekly_digest: [{}, "2026-12-27T10:00:00.000Z"],
};

Deno.test("every kind is listed once: it ends, with a reason, or it never does", () => {
  const listed = [...Object.keys(KINDS_THAT_END), ...never];
  assertEquals(listed.filter((kind, i) => listed.indexOf(kind) !== i), [], "listed twice");
  assertEquals(Object.keys(PUSH_KINDS).filter((kind) => !listed.includes(kind)), [], "in neither list: does it end? See momentEnds.ts");
  assertEquals(listed.filter((kind) => !(kind in PUSH_KINDS)), [], "not a kind");
  for (const [kind, why] of Object.entries(KINDS_THAT_END)) assert(why.length > 9, `${kind} ends without a reason`);
  assertEquals(Object.keys(ENDS).sort(), Object.keys(KINDS_THAT_END).sort());
});

Deno.test("each kind that ends does so by its own detail, and not when that is missing or was over already", () => {
  for (const [kind, [data, at]] of Object.entries(ENDS)) {
    assertEquals([end(kind, data), end(kind, data, true)], [at, at], kind);
    if (Object.keys(data).length === 0 || kind === "business.venue_order_unacknowledged") continue;
    assertEquals(end(kind), null, `${kind} without its detail`);
    assertEquals(end(kind, data, false, "2027-02-01T00:00:00Z"), null, `${kind}, over before it was made`);
  }
  // The second nudge ends at the third. The third is the last one.
  assertEquals(end("business.venue_order_unacknowledged", { escalationLevel: 1, unackedSeconds: 900 }), null);
  assertEquals(end("business.venue_order_unacknowledged", { escalationLevel: 2, unackedSeconds: 300 }), "2026-12-20T10:05:00.000Z");
  assertEquals(end("business.venue_order_unacknowledged", { escalationLevel: 3, unackedSeconds: 600 }), null);
});

Deno.test("news goes however late, whatever times come with it", () => {
  const times = Object.assign({}, ...Object.values(ENDS).map(([data]) => data), { request_deadline: T, invite_expires_at: T });
  for (const kind of [...never, "venue_waitlist_joined", "constructor"]) {
    assertEquals([end(kind, times), end(kind, times, true)], [null, null], kind);
    assertEquals(momentEnd({ category_key: kind, payload: {}, valid_until: T, created_at: MADE }), null, kind);
  }
});

Deno.test("the credit warning of an advert ends with the day its credit runs out", async () => {
  const now = Date.parse(MADE);
  const notice = decideCreditLowNotice({
    brandId: "b",
    planId: "p",
    campaignId: "c",
    currency: "USD",
    remainingProviderCents: 1500,
    dailySpendCents: [1000, 1000, 1000],
    plannedDailyCents: 1000,
    hostPerProvider: 1,
    endsAtMs: now + 10 * 86_400_000,
    nowMs: now,
    freeCreditCents: 0,
    latestTopUpLedgerId: null,
    minTopUpPayCents: 500,
    formatMoney: (cents) => `$${cents / 100}`,
  })!;
  const rows: Row = {
    brand_team_members: [{ user_id: "u", role: "brand_owner" }],
    brands: { account_id: "u" },
    profiles: [{ id: "u", preferred_language: "en" }],
  };
  const db = {
    from: (table: string) => {
      const query: Row = {};
      for (const step of ["select", "eq", "is", "not", "in", "maybeSingle"]) query[step] = () => query;
      query.then = (done: (value: unknown) => unknown) => done({ data: rows[table], error: null });
      return query;
    },
  };
  const sent: Row[] = [];
  const keep = (message: unknown) => {
    sent.push(message as Row);
    return Promise.resolve();
  };
  // deno-lint-ignore no-explicit-any
  await sendHostAdNotices(db as any, [notice], keep as any);
  assertEquals(sent.length, 1);
  assertEquals(end("business.ad_credit_low", sent[0].data as Row, true), "2026-12-22T12:00:00.000Z");
});

Deno.test("a day ends at midnight where the person is", () => {
  assertEquals(endOfToday("Africa/Lagos", new Date("2026-12-20T22:30:00Z")), "2026-12-20T23:00:00.000Z");
  assertEquals(endOfToday("no/where", new Date("2026-12-20T22:30:00Z")), "2026-12-21T00:00:00.000Z");
});
