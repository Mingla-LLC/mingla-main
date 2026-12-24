// #4931: the automatic alerts hosts get: what they say, when they go and what they open.
import { type Alert, ALWAYS, FIXED, group, type Outcomes } from "./types.ts";

const EVENT_TIMES = ["08:00", "09:00", "10:00", "before_doors"] as const;

export const hostWords = {
  // ── Sales and guests ───────────────────────────────────────────────────────
  "business.order_paid": {
    net: ["When the host’s share is known", "New sale", "{event}: you'll get {amount}, paid out about a day from now."],
    plain: ["When it isn’t known yet", "New sale", "{event}: sale paid. Open Mingla to see its payout."],
  },
  "business.event_sold_out": { all: ["Sold out", "Sold out 🎉", "{event} is sold out — nice work."] },
  "business.low_inventory": { all: ["Few left", "Almost gone", "{event}: only {left} left."] },
  "business.free_ticket_claimed": {
    one: ["One guest", "Free ticket", "{guest} got a free ticket to {event}"],
    many: ["Several guests", "{count} free tickets for {event}", "{guests} got free tickets"],
  },
  "business.rsvp_new": {
    one: ["One guest", "New RSVP", "{guest} is going to {event}"],
    many: ["Several guests", "{count} new RSVPs", "{guests} are going to {event}"],
  },
  "business.rsvp_approval_requested": {
    one: ["One guest", "RSVP to approve", "{guest} asked to join {event}"],
    many: ["Several guests", "{count} RSVPs to approve", "{guests} asked to join {event}"],
  },
  "business.rsvp_cancelled": {
    one: ["One guest", "RSVP cancelled", "{guest} can't make {event}"],
    many: ["Several guests", "{count} RSVPs cancelled", "{guests} can't make {event}"],
  },
  "business.rsvp_contribution_received": {
    all: ["A gift", "You got a gift 🎁", "{guest} chipped in {amount} to {event}."],
  },
  "business.discount_limit_80": { all: ["Almost used up", "Discount almost used up", "{discount} has {left} left."] },
  "business.discount_ended": { all: ["Ended", "Discount ended", "{discount} has ended ({reason})."] },
  "business.discount_needs_attention": {
    all: ["Needs attention", "A discount needs attention", "{discount} {problem}. Open Discounts to fix it."],
  },
  "business.venue_order_placed": {
    all: ["A new order", "New order · {place}", "{amount} · {items}. Tap to say you've got it."],
  },
  "business.venue_order_unacknowledged": {
    first: ["Two minutes in", "Order waiting · {place}", "{minutes} min and nobody has picked it up yet. Tap to acknowledge."],
    second: [
      "Five minutes in",
      "Nobody has seen this order · {place}",
      "{minutes} min unacknowledged. The guest has been told, and they can cancel for a full refund.",
    ],
    last: [
      "Ten minutes in",
      "Last alert · {place}",
      "{minutes} min unacknowledged. This is the final nudge — the order is still in your queue.",
    ],
    till_first: ["Till round, two minutes in", "Order waiting · {place}", "{minutes} min and the kitchen hasn't accepted it yet."],
    till_second: [
      "Till round, five minutes in",
      "Nobody has seen this order · {place}",
      "{minutes} min and nobody has accepted it. Print the ticket or call the kitchen.",
    ],
    sold_out: [
      "Something sold out after payment",
      "Sold out after payment · {place}",
      "{item} sold out after the guest paid, {minutes} min ago. Swap it or refund it.",
    ],
  },
  "business.venue_order_ready": { all: ["Ready", "Ready · {place}", "{station}: {items} to take out."] },
  "business.table_booked": { all: ["Booked", "Table booked", "{guest}, party of {people}. {time} {at venue}."] },
  "business.table_requested": { all: ["Requested", "Table requested", "{guest}, party of {people}. {time} {at venue}."] },
  "business.table_cancelled": { all: ["Cancelled", "Table cancelled", "{guest}, party of {people}. {time} {at venue}."] },
  "business.private_hire_request": {
    private_hire: ["Private hire", "Private hire request", "{venue intro} guest is waiting for your answer {on a booking}."],
    group_package: ["A group", "Group booking request", "{venue intro} guest is waiting for your answer {on a booking}."],
    other: ["Anything else", "Booking request", "{venue intro} guest is waiting for your answer {on a booking}."],
  },
  "business.booking_cancelled_by_guest": {
    stay: ["A stay", "Stay cancelled", "The guest cancelled {part of} booking {reference} {at venue}."],
    private_hire: ["Private hire", "Private hire cancelled", "The guest cancelled {part of} booking {reference} {at venue}."],
  },
  "business.stay_request_received": { all: ["A request", "Stay request", "{message}"] },
  "business.stay_reconciliation_attention": { all: ["Needs a check", "Stay needs attention", "{message}"] },
  "business.stay_booking_confirmed": {
    reference: ["With a booking number", "Stay booked", "Booking {reference} is confirmed."],
    plain: ["Without one", "Stay booked", "A stay booking is confirmed."],
  },
  "stay_request_action_needed": { all: ["A request", "Stay reservation update", "{message}"] },
  "stay_reconciliation_attention": { all: ["Needs a check", "Stay reservation update", "{message}"] },
  "venue_request_received": { all: ["Sent", "Request sent to {venue}", "{booking} {on date}."] },
  "venue_request_action_needed": {
    new: ["A new request", "New request to answer", "{booking} {on date}."],
    next: ["Next in line", "A request is next in line", "{booking} {on date}."],
  },
  // ── Event day ──────────────────────────────────────────────────────────────
  "business.event_day": {
    tickets: ["Tickets sold", "{event} is {today or tonight}", "Doors at {doors}. {tickets} sold."],
    none: ["Nothing sold yet", "{event} is {today or tonight}", "Doors at {doors}. No tickets sold yet."],
    rsvp: ["An RSVP event", "{event} is {today or tonight}", "Doors at {doors}. {people} going."],
  },
  "business.door_duty": { all: ["On the door", "You're on the door {today or tonight}", "{event}. Doors at {doors}."] },
  "business.morning_after": {
    sales_came: ["Money and check-ins", "How {event} went", "{sales} in sales. {came} of {guests} checked in. {payout due}"],
    sales_none: [
      "Money, no check-ins",
      "How {event} went",
      "{sales} in sales. {guests} expected, no check-ins recorded. {payout due}",
    ],
    came: ["Check-ins only", "How {event} went", "{came} of {guests} checked in."],
    none: ["No check-ins", "How {event} went", "{guests} expected, no check-ins recorded."],
  },
  "business.door_tap_not_completed": {
    all: [
      "Not finished",
      "Door payment not finished",
      "A Tap to Pay sale for {event} wasn't approved. No money was taken. Open door sales to take it again.",
    ],
  },
  "business.door_tap_paid_unseen": {
    all: [
      "Went through",
      "Door card payment went through",
      "A Tap to Pay payment for {event} went through. It's recorded in door sales. Don't take this payment again.",
    ],
  },
  "business.venue_till_paid_late": {
    all: ["Paid after cancelling", "A cancelled payment was paid", "Refund it or keep it as payment"],
  },
  "business.venue_till_tap_paid_unseen": {
    all: [
      "Went through",
      "Till card payment went through",
      "A Tap to Pay payment on the Till went through. It's on the check. Don't take this payment again.",
    ],
  },
  "business.venue_till_tap_not_completed": {
    all: [
      "Not finished",
      "Till payment not finished",
      "A Tap to Pay payment on the Till wasn't approved. No money was taken. Open the Till to take it again.",
    ],
  },
  // ── Money ──────────────────────────────────────────────────────────────────
  "business.payout_paid": {
    bank: ["Paid in Nigeria", "Paid to your bank", "{amount} reached your bank."],
    stripe: { label: "Paid by Stripe", fixed: FIXED.payment },
  },
  "business.payouts_resumed": {
    all: ["Running again", "Payouts resumed", "{brand}: payouts are back on. Money waiting for you will be sent."],
  },
  "business.payouts_paused": {
    all: [
      "Paused",
      "Payouts paused",
      "{brand}: payouts are paused. Your sales keep adding up and will be sent once payouts resume.",
    ],
  },
  "business.payout_failed": {
    all: [
      "Failed",
      "Payout couldn't be sent",
      "We couldn't send a payout to your bank. Check your bank details or contact support.",
    ],
  },
  "business.payout_late": {
    all: ["Late", "Payout late", "Your {amount} payout is late. That’s on us, and we’re on it. No action needed."],
  },
  "business.payout_waiting_for_bank": {
    all: [
      "No bank yet",
      "Add a bank to get paid",
      "A payout is ready to send, but Mingla is waiting until you add a bank account.",
    ],
  },
  "business.refund_processed": { all: ["Sent", "Refund processed", "{amount} refunded for {event}."] },
  "business.cancel_refunds_released": {
    all: ["Released", "Refunds are on their way", "{event}: Mingla has released the held refunds. Buyers are being refunded."],
  },
  "business.refund_stuck": {
    needs_attention: ["Someone has to act", "A refund is stuck", "{event intro} {amount} refund can't finish until someone acts on it."],
    failed: [
      "It didn’t go through",
      "A refund is stuck",
      "{event intro} {amount} refund didn't go through. Mingla support needs to look at it.",
    ],
  },
  "stripe.kyc_stall_reminder": {
    steps: ["When Stripe says what is missing", "Finish Stripe verification", "Stripe still needs you to {missing steps}."],
    plain: [
      "When it doesn’t",
      "Finish Stripe verification",
      "Stripe still needs information before payouts can be enabled.",
    ],
  },
  "stripe.deadline_warning_7d": {
    all: [
      "7, 3 and 1 days before",
      "Stripe deadline approaching for {brand}",
      "Stripe needs information within {days} to avoid payout restrictions.",
    ],
  },
  "business.dispute_due_soon": {
    all: [
      "Due soon",
      "Dispute reply due soon",
      "Reply about the {amount} payment by {time}, or it may go back to the buyer.",
    ],
  },
  "business.dispute_won": { all: ["Won", "You won a dispute", "The {amount} payment was decided in your favour."] },
  "business.dispute_lost": { all: ["Lost", "You lost a dispute", "The {amount} payment goes back to the buyer."] },
  "business.partner_transfer_completed": {
    all: [
      "Accepted",
      "{brand} accepted your invite",
      "{new owner} is now the owner. Keep creating events — you'll earn 0.15% on every ticket sold.",
    ],
  },
  // ── Messages ───────────────────────────────────────────────────────────────
  "business.brand_enquiry_new": {
    message: ["With a message", "New enquiry for {brand}", "{guest} · {topic}: {message}"],
    plain: ["Without one", "New enquiry for {brand}", "{guest} · {topic}"],
  },
  "business.brand_enquiry_message": {
    message: ["With a message", "{guest} replied", "{message}"],
    plain: ["Without one", "{guest} replied", "New message about {topic}"],
  },
  "business.brand_enquiry_nudge": { all: ["Waiting", "{guest} is waiting for a reply", "{brand} · {topic}"] },
  "business.support_message": {
    staff: ["Someone at Mingla replied", "{name} · Mingla Support", "{name} replied on: {subject}"],
    plain: ["Anything else", "Support reply", "New message on: {subject}"],
  },
  "business.support_status_changed": {
    opened: ["Mingla opened a request", "Mingla opened a request with you", "{subject}"],
    next_update: ["A time for the next update", "Update on {request}", "Mingla set a time for the next update: {subject}"],
    status: ["A new status", "{request} {status}", "{subject}"],
  },
  "business.support_product_update": { all: ["Fixed", "It's live", "What you reported is fixed: {subject}"] },
  "business.website_request_ready": {
    all: ["Ready", "Your website change is ready", "Have a look before you publish: {change}"],
  },
  // ── Growth ─────────────────────────────────────────────────────────────────
  "business.daily_count": { all: ["The count", "New at {brand}", "{counts} in the last day."] },
  "business.campaign_finished": {
    count: ["With a number", "Your campaign finished", "{campaign} went out: {messages}."],
    plain: ["Without one", "Your campaign finished", "{campaign} has finished sending."],
  },
  "business.campaign_failed": {
    all: ["Didn’t send", "Your campaign didn't send", "{campaign} couldn't be sent. Open it to see why."],
  },
  "business.campaign_paused": {
    paused: ["Paused", "Your campaign is paused", "{campaign} is waiting while email from your brand is checked."],
    stopped: ["Stopped", "Your campaign was stopped", "{campaign} was stopped before it finished sending."],
  },
  "business.blast_form_closed": {
    all: ["Not sent", "Blast not sent", "{campaign} wasn't sent because {form} is closed. Reopen the form, then send again."],
  },
  "business.brand_form_reminder_held": {
    event: ["For an event", "Reminder held", "The reminder for {form} on {event} wasn't sent because the form is closed."],
    plain: ["Without one", "Reminder held", "The reminder for {form} wasn't sent because the form is closed."],
  },
  "business.claim_decision": {
    approved: ["Approved", "Claim approved", "{venue} is yours. Tap to finish setup."],
    rejected: ["Not approved", "Claim update", "We couldn't approve your {venue} claim. Tap for next steps."],
    more: ["More details needed", "More info needed", "We need more information about {venue}."],
  },
  "business.venue_claim_feedback": {
    all: ["Changes needed", "Your venue listing needs a few updates", "{venue}: tap to see what to fix and re-submit."],
  },
  "business.venue_details_change_decision": {
    approved: ["Approved", "Venue details updated", "Mingla approved your changes. {venue} now shows the new details."],
    rejected: ["Not approved", "Venue details not changed", "Mingla didn't approve the changes to {venue}. Tap to see why."],
    reason: ["Not approved, with a reason", "Venue details not changed", "Mingla didn't approve the changes to {venue}: {reason}"],
  },
  "business.event_removed": {
    cancelled: ["Cancelled", "Mingla cancelled your event", "{event}"],
    cancelled_reason: ["Cancelled, with a reason", "Mingla cancelled your event", "{event}. Reason: {reason}"],
    removed: ["Removed", "Mingla removed your event", "{event}"],
    removed_reason: ["Removed, with a reason", "Mingla removed your event", "{event}. Reason: {reason}"],
  },
  "business.team_member_joined": {
    named: ["With a name", "Teammate joined", "{name} joined {brand} as {role}."],
    plain: ["Without one", "Teammate joined", "Someone joined {brand} as {role}."],
  },
  "business.role_changed": { all: ["Changed", "Your role changed", "You're now {role} at {brand}."] },
  "business.role_removed": { all: ["Removed", "You're no longer on the team", "You were removed from {brand}."] },
  "business.invite_declined": { all: ["Declined", "Invite declined", "{name} declined your invite to join {brand}."] },
  "business.community_roadmap_updated": {
    all: ["Updated", "Mingla roadmap updated", "See what’s new in Now, Next and Later."],
  },
} as const satisfies { readonly [alert: string]: Outcomes };

const instant = "The moment it happens";

export const hostAlerts: Alert[] = [
  ...group("Sales and guests", [
    ["business.order_paid", "New sale", "The moment a ticket sells", "The order"],
    ["business.event_sold_out", "Sold out", "When the last spot goes", "The event"],
    ["business.low_inventory", "Almost gone", "When one spot in ten is left", "The event"],
    ["business.free_ticket_claimed", "Free ticket claimed", "The moment it is claimed", "The guest list"],
    ["business.rsvp_new", "New RSVP", "The moment someone replies", "The guest list"],
    ["business.rsvp_approval_requested", "RSVP waiting for approval", "The moment someone asks", "The guest list"],
    ["business.rsvp_cancelled", "RSVP cancelled", "The moment a guest cancels", "The guest list"],
    ["business.rsvp_contribution_received", "A guest chipped in", instant, "The RSVP event"],
    ["business.discount_limit_80", "Discount almost used up", "When 80% of a code is used", "Discounts"],
    ["business.discount_ended", "Discount ended", "When a code runs out or its time is up", "Discounts"],
    ["business.discount_needs_attention", "Discount needs attention", "When a code stops working", "Discounts"],
    ["business.venue_order_placed", "New food order", "The moment it is paid", "Venue orders"],
    ["business.venue_order_unacknowledged", "Food order still waiting", "2, 5 and 10 minutes after the order", "Venue orders"],
    ["business.venue_order_ready", "Food order ready to take out", "When the kitchen marks it ready", "The Till"],
    ["business.table_booked", "Table booked", "The moment a guest books", "The venue", { moment: "table_booked" }],
    ["business.table_requested", "Table requested", "The moment a guest asks", "The venue", { moment: "table_requested" }],
    ["business.table_cancelled", "Table cancelled", "The moment a guest cancels", "The venue", { moment: "table_cancelled" }],
    ["business.private_hire_request", "Booking request waiting", "The moment a guest asks", "Venue requests", {
      moment: "private_hire_request",
    }],
    ["business.booking_cancelled_by_guest", "Booking cancelled by the guest", "The moment a guest cancels", "Venue requests", {
      moment: "booking_cancelled_by_guest",
    }],
    ["business.stay_request_received", "Stay request", "The moment a guest asks", "Venue requests"],
    ["business.stay_reconciliation_attention", "Stay needs a check", "When a payment or refund doesn’t match", "Venue requests"],
    ["business.stay_booking_confirmed", "Stay booked", "The moment it is confirmed", "Venue requests"],
    ["stay_request_action_needed", "Stay request, in the Explorer app", "The moment a guest asks", "Venue requests"],
    ["stay_reconciliation_attention", "Stay needs a check, in the Explorer app", "When a payment or refund doesn’t match", "Venue requests"],
    ["venue_request_received", "Booking request sent", "The moment it is sent", "Venue requests"],
    ["venue_request_action_needed", "Booking request to answer", "The moment a guest asks", "Venue requests"],
    ["business.new_review", "New review", "The moment it is posted", "The reviews", { fixed: FIXED.built }],
    ["business.local.review_posted", "A Local posted a review", "The moment it is posted", "The review", { fixed: FIXED.built }],
  ]),
  ...group("Event day", [
    ["business.event_day", "Your event is today", "On the day, where the event is", "The event", {
      moment: "event_day",
      time: { zone: "event", original: "09:00", options: EVENT_TIMES },
    }],
    ["business.door_duty", "You’re on the door", "On the day, to people scanning tickets", "The event", {
      moment: "door_duty",
      time: { zone: "event", original: "09:00", options: EVENT_TIMES },
    }],
    ["business.morning_after", "The morning after", "The morning after it ends", "The event", {
      moment: "morning_after",
      time: { zone: "event", original: "09:00", options: ["08:00", "09:00", "10:00", "12:00"] },
    }],
    ["business.meeting_point_due", "Tell guests where to meet", "Before the event, if no place is set", "The event", {
      fixed: FIXED.built,
    }],
    ["business.door_tap_not_completed", "Door payment not finished", "A few minutes after it stops", "Door sales"],
    ["business.door_tap_paid_unseen", "Door payment went through", "When the phone missed the answer", "Door sales"],
    ["business.venue_till_paid_late", "A cancelled Till payment was paid", instant, "The Till"],
    ["business.venue_till_tap_paid_unseen", "Till payment went through", "When the phone missed the answer", "The Till"],
    ["business.venue_till_tap_not_completed", "Till payment not finished", "A few minutes after it stops", "The Till"],
  ]),
  ...group("Money", [
    ["business.payout_paid", "Paid to your bank", "When the bank confirms it", "Payments"],
    ["business.payout_late", "Payout late", "When a payout misses its day", "Payments"],
    ["business.payout_failed", "Payout failed", instant, "Payments"],
    ["business.payouts_paused", "Payouts paused", "When Mingla pauses them", "Payments"],
    ["business.payouts_resumed", "Payouts running again", "When Mingla starts them again", "Payments"],
    ["business.payout_waiting_for_bank", "Add a bank to get paid", "When a payout has nowhere to go", "Payment set-up"],
    ["business.payout_debt_withheld", "Part of a payout held back", instant, "Payments", { fixed: FIXED.payment }],
    ["stripe.payout_failed", "Stripe payout failed", instant, "Payments", { fixed: FIXED.payment }],
    ["stripe.bank_verification_failed", "Bank details not accepted", instant, "Payments", { fixed: FIXED.payment }],
    ["stripe.payout_release_blocked_kyc", "Payout waiting for verification", "When a payout can’t be sent", "Payment set-up", {
      fixed: FIXED.payment,
    }],
    ["stripe.kyc_stall_reminder", "Finish Stripe verification", "Every day until it is done", "Payment set-up", {
      time: { zone: "Africa/Lagos", original: "11:15", options: ["09:00", "11:15", "14:00"] },
    }],
    ["stripe.deadline_warning_7d stripe.deadline_warning_3d stripe.deadline_warning_1d", "Stripe deadline coming up",
      "7, 3 and 1 days before, with the verification reminder", "Payment set-up"],
    ["business.account_status_changed", "Payment account changed", instant, "Payments", { fixed: FIXED.payment }],
    ["stripe.account_deauthorized", "Payment account disconnected", instant, "Payments", { fixed: FIXED.payment }],
    ["stripe.detach_completed", "Payment account removed", instant, "Payments", { fixed: FIXED.payment }],
    ["stripe.partner_detach_completed", "Partner payment account removed", instant, "Partner earnings", { fixed: FIXED.payment }],
    ["business.dispute_opened", "Dispute opened", instant, "Payments", { fixed: FIXED.payment }],
    ["business.dispute_action_needed", "Dispute needs an answer", instant, "Payments", { fixed: FIXED.payment }],
    ["business.dispute_due_soon", "Dispute reply due soon", "Before the reply is due", "Payments", { moment: "dispute_due_soon" }],
    ["business.dispute_won", "Dispute won", "When it is decided", "Payments", { moment: "dispute_won" }],
    ["business.dispute_lost", "Dispute lost", "When it is decided", "Payments", { moment: "dispute_lost" }],
    ["business.refund_processed", "Refund sent", instant, "The event"],
    ["business.cancel_refunds_released", "Held refunds released", "When Mingla releases them", "The event"],
    ["business.refund_stuck", "Refund stuck", instant, "Payments", { moment: "refund_stuck" }],
    ["source_refund_brand_state", "Refund updated", "When a refund changes", "Payments", { fixed: FIXED.payment }],
    ["business.installment_failed", "Guest’s card payment failed", instant, "The booking", { fixed: FIXED.payment }],
    ["business.installment_at_risk", "Booking at risk", "When payments keep failing", "The booking", { fixed: FIXED.payment }],
  ], ALWAYS),
  ...group("Money", [
    ["business.partner_first_split", "First partner earning", instant, "Partner earnings", { fixed: FIXED.payment }],
    ["business.partner_transfer_completed", "Brand handed over", "When the new owner accepts", "Partner earnings"],
  ]),
  ...group("Messages", [
    ["business.brand_enquiry_new", "New customer enquiry", "The moment it arrives", "The conversation"],
    ["business.brand_enquiry_message", "Customer replied", "The moment it arrives", "The conversation"],
    ["business.brand_enquiry_nudge", "Enquiry waiting for a reply", "A few hours after it arrives", "The conversation"],
    ["business.brand_guest_message", "Message from a guest", "The moment it arrives", "The conversation", { fixed: FIXED.person }],
    ["business.brand_group_message", "Message in your team chat", "The moment it arrives", "The conversation", {
      fixed: FIXED.person,
    }],
    ["business.support_message", "Mingla replied to you", "The moment we reply", "The request"],
    ["business.support_status_changed", "Your request changed", "When its status changes", "The request"],
    ["business.support_product_update", "What you reported is fixed", "When it goes live", "The request"],
    ["business.website_request_ready", "Website change ready", "When the team finishes it", "The website"],
    ["business.community_new_reply", "Someone replied to your post", "The moment they do", "Notifications", {
      fixed: FIXED.built,
      moment: "community_reply_push",
    }],
    ["business.community_answer", "Mingla answered your question", "The moment we do", "Notifications", {
      fixed: FIXED.built,
      moment: "community_reply_push",
    }],
  ]),
  ...group("Growth", [
    ["business.site_plan_reminder", "Finish your website", "While a website is unfinished", "The website plan", {
      fixed: FIXED.website,
      time: { zone: "Africa/Lagos", original: "15:37", options: ["10:00", "15:37", "18:00"] },
    }],
    ["business.site_admin_requested", "Website needs an OK", "When a teammate asks", "The website", { fixed: FIXED.website }],
    ["business.site_start_requested", "Website asked for", "When a teammate asks", "The website", { fixed: FIXED.website }],
    ["business.site_domain", "Web address updated", "When its status changes", "Web addresses", { fixed: FIXED.website }],
    ["business.daily_count", "Daily count", "9:00 AM where the host is, only if there is something", "The brand", {
      moment: "daily_count",
    }],
    ["business.campaign_finished", "Campaign finished", "When the last message goes", "Campaigns", { moment: "campaign_finished" }],
    ["business.campaign_failed", "Campaign didn’t send", instant, "Campaigns", { moment: "campaign_failed" }],
    ["business.campaign_paused", "Campaign paused or stopped", instant, "Campaigns", { moment: "campaign_paused" }],
    ["business.blast_form_closed", "Campaign held: form closed", "When its send time comes", "The form"],
    ["business.brand_form_reminder_held", "Form reminder held", "When its send time comes", "The form"],
    ["business.claim_decision", "Venue claim answered", "When Mingla decides", "The venue"],
    ["business.venue_claim_feedback", "Venue needs changes", "When Mingla asks for them", "The venue"],
    ["business.venue_details_change_decision", "Venue changes reviewed", "When Mingla decides", "Venue settings"],
    ["business.listing_removed", "Listing taken down", "When Mingla removes it", "The listing", {
      fixed: FIXED.built,
      moment: "listing_removed",
    }],
    ["business.event_removed", "Event taken down", "When Mingla removes or cancels it", "The event", { moment: "event_removed" }],
    ["business.team_member_joined", "New teammate", "When they accept", "The team"],
    ["business.brand_invite_pending", "Invite to a team", "When you are invited", "The invite", { fixed: FIXED.unsent }],
    ["business.role_changed", "Your role changed", instant, "The brand", { moment: "role_changed" }],
    ["business.role_removed", "Removed from a team", instant, "Your account", { moment: "role_removed" }],
    ["business.invite_declined", "Invite declined", "When they decline", "The team", { moment: "invite_declined" }],
    ["business.community_roadmap_updated", "Roadmap updated", "When Mingla publishes a change", "Notifications"],
  ]),
  ...group("Growth", [
    ["business.ad_live", "Ad is live", "When it starts", "Ads"],
    ["business.ad_rejected", "Ad not accepted", instant, "Ads"],
    ["business.ad_part_rejected", "Part of an ad not accepted", instant, "Ads"],
    ["business.ad_paused", "Ad paused", instant, "Ads"],
    ["business.ad_credit_low", "Ad credit low", "When little is left", "Ads"],
    ["business.ad_ended", "Ad ended", "When it stops", "Ads"],
    ["business.ad_slow_sales", "Ad could do better", "When sales are slow", "Ads"],
    ["business.ad_creative_tired", "Ad needs a new picture", "When people stop tapping", "Ads"],
    ["business.ad_last_tickets", "Last tickets: push your ad", "When few tickets are left", "Ads"],
  ], { fixed: FIXED.many }),
  ...group("Growth", [
    ["business.gig.interest", "A Creator is interested", instant, "The gig"],
    ["business.gig.accepted", "Creator accepted a gig", instant, "The gig"],
    ["business.gig.counter", "Creator suggested a change", instant, "The gig"],
    ["business.gig.cancelled", "Gig cancelled", instant, "The gig"],
    ["business.gig.declined_refunded", "Gig declined and refunded", instant, "The gig"],
    ["business.gig.dispute", "Problem with a gig", instant, "The gig"],
    ["business.gig.post_due_soon", "Creator’s post due soon", "Before it is due", "The gig"],
    ["business.gig.post_missed", "Creator missed a post", "When it was due", "The gig"],
    ["business.gig.posts_submitted", "Posts ready to check", instant, "The gig"],
    ["business.gig.script_ready", "Script ready to check", instant, "The gig"],
    ["business.gig.shoot_confirmed", "Shoot confirmed", instant, "The gig"],
    ["business.gig.video_ready", "Video ready to check", instant, "The gig"],
    ["business.gig.auto_approved", "Gig approved for you", "When the time to check runs out", "The gig"],
    ["business.gig.posts_live", "Creator’s posts are live", instant, "The gig"],
    ["business.gig.rate", "Rate a Creator", "When the gig ends", "The gig"],
    ["business.referral.budget_reached", "Referral budget used up", instant, "Referrals"],
    ["business.referral.flagged", "Referral to check", instant, "Referrals"],
    ["business.referral.budget_80", "Referral budget low", "When 80% is used", "Referrals"],
    ["business.referral.sale", "Sale from a referral", instant, "Referrals"],
    ["business.referral.member_joined", "New referral member", instant, "Referrals"],
  ], { fixed: FIXED.built }),
];
