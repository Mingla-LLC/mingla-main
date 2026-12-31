// MINGLA-INVARIANT: I-4931-SENT-TO-THE-PERSON | issue #4931 | The one list of Host kinds whose row names a brand the person may not be on: invited, taken off, on the door only, a partner, Mingla support. A new Host kind is decided in issue_4931_sent_to_the_person.
/**
 * #4931 — a Host kind can go to someone who is not on the brand it names. Their
 * list follows the brand that is open, so such a row would never show. Every
 * kind the server can send is decided here: a new one fails until it is.
 */
import { describe, expect, test } from "@jest/globals";

import { PUSH_KINDS } from "../../../../supabase/functions/_shared/push/pushKinds";
import { PERSON_KINDS, notificationInBrandScope, sentToThePerson } from "../brandEnquiryWaiting";

/** Sent only to people on the brand it names: its owner, its team or its venue staff. */
const ONLY_THE_BRANDS_PEOPLE = `
  business.account_status_changed business.ad_creative_tired business.ad_credit_low business.ad_ended
  business.ad_last_tickets business.ad_live business.ad_part_rejected business.ad_paused business.ad_rejected
  business.ad_slow_sales business.blast_form_closed business.booking_cancelled_by_guest
  business.brand_enquiry_message business.brand_enquiry_new business.brand_form_reminder_held
  business.brand_group_message business.brand_guest_message business.campaign_failed
  business.campaign_finished business.campaign_paused business.cancel_refunds_released business.claim_decision
  business.custom_alert business.daily_count business.discount_ended business.discount_limit_80
  business.discount_needs_attention business.dispute_action_needed business.dispute_due_soon
  business.dispute_lost business.dispute_opened business.dispute_won business.door_tap_not_completed
  business.door_tap_paid_unseen business.event_day business.event_removed business.event_sold_out
  business.free_ticket_claimed business.gig.accepted business.gig.auto_approved business.gig.cancelled
  business.gig.counter business.gig.declined_refunded business.gig.dispute business.gig.interest
  business.gig.post_due_soon business.gig.post_missed business.gig.posts_live business.gig.posts_submitted
  business.gig.rate business.gig.script_ready business.gig.shoot_confirmed business.gig.video_ready
  business.installment_at_risk business.installment_failed business.invite_declined business.listing_removed
  business.local.review_posted business.low_inventory business.loyalty_brand_delete_waits
  business.loyalty_owed_nothing_on business.loyalty_question business.loyalty_stopped_for_refusals
  business.meeting_point_due business.morning_after
  business.new_review business.order_paid business.payout_debt_withheld business.payout_failed
  business.payout_late business.payout_paid business.payout_waiting_for_bank business.payouts_paused
  business.payouts_resumed business.private_hire_request business.referral.budget_80
  business.referral.budget_reached business.referral.flagged business.referral.member_joined
  business.referral.sale business.refund_processed business.refund_stuck business.role_changed
  business.rsvp_approval_requested business.rsvp_cancelled business.rsvp_contribution_received
  business.rsvp_new business.site_admin_requested business.site_domain business.site_plan_reminder
  business.site_start_requested business.stay_booking_confirmed business.stay_reconciliation_attention
  business.stay_request_received business.table_booked business.table_cancelled business.table_requested
  business.team_member_joined business.venue_claim_feedback business.venue_details_change_decision
  business.venue_order_placed business.venue_order_ready business.venue_order_unacknowledged
  business.venue_till_paid_late business.venue_till_tap_not_completed business.venue_till_tap_paid_unseen
  business.website_request_ready
  stripe.account_deauthorized stripe.bank_verification_failed stripe.deadline_warning_1d
  stripe.deadline_warning_3d stripe.deadline_warning_7d stripe.detach_completed stripe.kyc_stall_reminder
  stripe.payout_failed stripe.payout_release_blocked_kyc
`.trim().split(/\s+/);

/** Saved with no brand, or with one only when the brand's team is told: shows on every brand by itself. */
const NAMES_NO_BRAND = `
  business.community_announcement business.community_answer business.community_new_reply
  business.community_roadmap_updated business.support_message business.support_product_update
  business.support_status_changed business.support_ticket_reply stripe.partner_detach_completed
`.trim().split(/\s+/);

describe("who a Host notification is for", () => {
  test("every kind is decided, once", () => {
    // Mingla's own news and Mingla team have a place of their own on every brand.
    const listed = Object.entries(PUSH_KINDS)
      .filter(([kind, row]) => /^(business|stripe)\./.test(kind) && !row.stack)
      .map(([kind]) => kind);
    expect([...PERSON_KINDS, ...ONLY_THE_BRANDS_PEOPLE, ...NAMES_NO_BRAND].sort()).toEqual(listed.sort());
  });

  test.each(PERSON_KINDS)("%s shows whichever brand is open, and with none", (type) => {
    for (const open of ["other", null]) expect(notificationInBrandScope({ type, brand_id: "theirs" }, open)).toBe(true);
  });

  test.each(ONLY_THE_BRANDS_PEOPLE)("%s shows only on its own brand", (type) => {
    for (const open of ["other", null]) expect(notificationInBrandScope({ type, brand_id: "theirs" }, open)).toBe(false);
    expect(notificationInBrandScope({ type, brand_id: "theirs" }, "theirs")).toBe(true);
  });

  test("a request the whole brand was told about stays that brand's", () => {
    const type = "business.support_new_ticket";
    expect(sentToThePerson({ type, data: { ticketId: "t" } })).toBe(true);
    expect(sentToThePerson({ type, data: { ticketId: "t", audience: "brand" } })).toBe(false);
  });
});
