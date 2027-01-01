// #4931: the automatic alerts hosts get: what they say, when they go and what they open.
import { type Alert, ALWAYS, FIXED, group, MANY_LANGUAGES, type Outcomes } from "./types.ts";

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
    sale_closed: [
      "Date or event cancelled",
      "Door payment not finished",
      "A Tap to Pay sale for {event} was stopped because it's no longer on sale. No money was taken.",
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
    stripe: ["Paid by Stripe", "You got paid", "{amount} is on its way to your bank."],
  },
  "stripe.payout_failed": {
    account_closed: ["Bank account closed", "Stripe payout failed", "The payout bank account appears to be closed. Add a new bank account in Stripe."],
    account_frozen: ["Bank account frozen", "Stripe payout failed", "The payout bank account is frozen. Contact your bank or add a different account."],
    bank_account_restricted: ["Bank account can’t receive it", "Stripe payout failed", "The bank account cannot receive this payout. Re-verify or add a different bank account."],
    bank_ownership_changed: ["Bank account changed owner", "Stripe payout failed", "Stripe needs the updated bank ownership details before retrying this payout."],
    could_not_process: ["The bank couldn’t process it", "Stripe payout failed", "The bank could not process the payout. Check the bank details and retry from Stripe."],
    debit_not_authorized: ["The bank refused permission", "Stripe payout failed", "The bank rejected the transfer authorization. Re-verify the bank account in Stripe."],
    declined: ["The bank declined it", "Stripe payout failed", "The payout was declined by the bank. Check the bank details and contact your bank if needed."],
    insufficient_funds: ["Not enough money at the time", "Stripe payout failed", "Stripe could not complete the payout because funds were unavailable at processing time."],
    invalid_account_number: ["Wrong account number", "Stripe payout failed", "The bank account number is invalid. Update the payout bank account in Stripe."],
    incorrect_account_holder_name: ["Name doesn’t match the bank", "Stripe payout failed", "The account holder name does not match the bank record. Update the bank details in Stripe."],
    incorrect_account_holder_tax_id: ["Tax ID doesn’t match the bank", "Stripe payout failed", "The tax ID does not match the bank record. Update verification details in Stripe."],
    incorrect_account_type: ["Wrong kind of account", "Stripe payout failed", "The bank account type is not supported for payouts. Add a supported account in Stripe."],
    incorrect_routing_number: ["Wrong routing or sort code", "Stripe payout failed", "The routing or sort code is invalid. Update the bank details in Stripe."],
    no_account: ["Account not found", "Stripe payout failed", "The bank could not find this account. Add a valid payout bank account in Stripe."],
    other: ["Any other reason", "Stripe payout failed", "Stripe could not complete the payout. Check the payout details in Stripe."],
  },
  "stripe.bank_verification_failed": {
    all: ["Not accepted", "Bank verification failed", "Stripe could not verify the payout bank account. Re-verify it from Payments."],
  },
  "stripe.payout_release_blocked_kyc": {
    all: ["Waiting", "Finish Stripe verification", "Stripe needs updated account or bank details before this event payout can be released."],
  },
  "business.account_status_changed": {
    paused: ["Payments stopped", "Payments paused", "{brand}: Stripe paused payments. Tap to resolve."],
    back: ["Payments running again", "Payments back on", "{brand} can accept payments again."],
  },
  "stripe.account_deauthorized": {
    all: ["Disconnected in Stripe", "Stripe was disconnected", "Stripe notified us that this brand's payout account was disconnected."],
  },
  "stripe.detach_completed": {
    all: ["Removed in Mingla", "Stripe disconnected", "Stripe payouts have been disconnected for this brand."],
  },
  "stripe.partner_detach_completed": {
    all: ["Removed in Mingla", "Stripe disconnected", "Your partner Stripe account is no longer linked. Reconnect anytime from Partner Earnings."],
  },
  "business.dispute_opened": {
    stripe: ["Paid by Stripe", "Payment disputed", "A buyer disputed a {amount} payment. Open it to see what happens next. You answer in Stripe, with our help."],
    paystack: ["Paid by Paystack", "Payment disputed", "A buyer disputed a {amount} payment. Open it to see what happens next. We answer Paystack for you."],
  },
  "business.dispute_action_needed": {
    stripe: ["Paid by Stripe", "Send us your dispute proof", "Send your proof for the {amount} payment before {date}. We'll help you answer the dispute in Stripe."],
    paystack: ["Paid by Paystack", "Send us your dispute proof now", "Paystack gives 16 hours to answer the dispute on your {amount} payment. Send us your proof before then and we'll answer it."],
    again: ["Needs an answer again", "Send us your dispute proof again", "The dispute on your {amount} payment needs an answer again. Send us your proof before {time}."],
    again_no_date: ["Again, no date yet", "Send us your dispute proof again", "The dispute on your {amount} payment needs an answer again. Send us your proof as soon as you can."],
    // What an alert already on someone's list says once it changes (dispute_alert_now_v1).
    moved: ["The date changed", "Send us your dispute proof", "Send us your proof for the {amount} payment before {time}."],
    late: ["Too late to answer", "Time to answer has passed", "The time to answer the dispute on your {amount} payment ended on {time}. There's nothing to send now."],
    review: ["Answered", "Dispute answered", "The dispute on your {amount} payment was answered. The buyer's bank decides now."],
    won: ["Won", "Dispute won", "The {amount} payment stays with you."],
    lost: ["Lost", "Dispute lost", "The {amount} payment goes back to the buyer."],
    closed: ["Closed", "Dispute closed", "The dispute on your {amount} payment is closed. There's nothing to send now."],
    newer: ["A newer alert took over", "Dispute proof asked for", "The dispute on your {amount} payment has a newer alert. Open that one for the date."],
  },
  "business.installment_failed": {
    again: ["We try again", "Instalment didn't go through", "A {amount} instalment for {trip} didn't go through. We'll try again {on date}."],
    moved: [
      "Moved to later payments",
      "Missed payment moved to later payments",
      "A {amount} instalment for {trip} didn't go through, so it was moved to the traveler's later payments.",
    ],
  },
  "business.installment_at_risk": {
    all: ["Three missed", "Booking at risk", "{guest}'s booking for {trip} is at risk after 3 missed payments. Review it in Trip Money."],
  },
  "business.partner_first_split": {
    event: ["With the event’s name", "Your first split from {brand}!", "{amount} from {event}. Tap to see your ledger."],
    plain: ["Without it", "Your first split from {brand}!", "{amount}. Tap to see your ledger."],
  },
  "source_refund_brand_state": {
    processing: ["Being sent", "Refund operation update", "{source}: Your {amount} refund is processing."],
    attention: ["Someone has to do something", "Refund operation update", "{source}: Action is needed to continue your {amount} refund."],
    done: ["Sent", "Refund operation update", "{source}: Your {amount} refund has been processed."],
    delayed: ["Delayed, trying again", "Refund operation update", "{source}: Your {amount} refund is delayed. We’re retrying it."],
    review: ["Support has to look", "Refund operation update", "{source}: Your {amount} refund needs support review."],
    ticket_refunding_full: ["No ticket: refunding all of it", "Refund operation update", "{source}: A ticket couldn't be confirmed, so the buyer's payment of {amount} is being refunded in full."],
    ticket_refunding_part: ["No ticket: refunding part of it", "Refund operation update", "{source}: A ticket couldn't be confirmed, so {amount} of the buyer's payment is being refunded."],
    ticket_done_full: ["No ticket: all of it refunded", "Refund operation update", "{source}: A ticket couldn't be confirmed, so the buyer's payment of {amount} has been refunded in full."],
    ticket_done_part: ["No ticket: part of it refunded", "Refund operation update", "{source}: A ticket couldn't be confirmed, so {amount} of the buyer's payment has been refunded."],
    ticket_attention: ["No ticket: someone has to do something", "Refund operation update", "{source}: A ticket couldn't be confirmed. Action is needed to continue the buyer's {amount} refund."],
    ticket_delayed: ["No ticket: refund delayed", "Refund operation update", "{source}: A ticket couldn't be confirmed. The buyer's {amount} refund is delayed and is being retried."],
    ticket_review: ["No ticket: support has to look", "Refund operation update", "{source}: A ticket couldn't be confirmed. The buyer's {amount} refund needs support review."],
    gone_refunding_full: ["Sold out while paying: refunding all of it", "Refund operation update", "{source}: Tickets were no longer available when a payment was confirmed, so the buyer's payment of {amount} is being refunded in full."],
    gone_refunding_part: ["Sold out while paying: refunding part of it", "Refund operation update", "{source}: Tickets were no longer available when a payment was confirmed, so {amount} of the buyer's payment is being refunded."],
    gone_done_full: ["Sold out while paying: all of it refunded", "Refund operation update", "{source}: Tickets were no longer available when a payment was confirmed, so the buyer's payment of {amount} has been refunded in full."],
    gone_done_part: ["Sold out while paying: part of it refunded", "Refund operation update", "{source}: Tickets were no longer available when a payment was confirmed, so {amount} of the buyer's payment has been refunded."],
    tab_refunding: ["Tab already paid: refunding it", "Refund operation update", "{source}: A tab was already settled at the venue when the guest's phone payment arrived, so their {amount} is being refunded in full."],
    tab_done: ["Tab already paid: refunded", "Refund operation update", "{source}: A tab was already settled at the venue when the guest's phone payment arrived, so their {amount} has been refunded in full."],
    other: { label: "A sentence we can’t match", fixed: FIXED.refund },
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
    till_failed: ["At the Till", "A refund didn’t go through", "{check and venue}: the guest still needs {amount} back."],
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
      "Send us your proof for the {amount} payment before {time}, or the money may go back to the buyer.",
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
  // ── Reviews, Community, listings and the website ────────────────────────────
  "business.new_review": {
    rated: ["With stars", "New review", "{stars}★ — see what they said."],
    plain: ["Without stars", "New review", "A new review came in."],
  },
  "business.local.review_posted": {
    all: ["Posted", "A Mingla Local review is live", "An independent Local review was published for your claimed place. You can post one reply."],
  },
  "business.meeting_point_due": { all: ["Due soon", "{experience}", "Send the meeting point to {guest} for {when}"] },
  "business.community_new_reply": { all: ["A reply", "New Community reply", "Someone replied to \"{post}\""] },
  "business.community_answer": { all: ["Answered", "Mingla answered your question", "{post}"] },
  "business.listing_removed": {
    all: ["No message written", "Your listing was removed", "An admin removed your venue listing from Mingla."],
    message: ["With the message we wrote", "Your listing was removed", "{message}"],
  },
  "business.site_plan_reminder": { all: ["Not finished", "Finish your website", "{brand}: continue with Ari at {step}."] },
  "business.site_admin_requested": {
    all: ["Asked", "Your team needs you on the website", "{name} asked you to {step} for {brand}."],
  },
  "business.site_start_requested": {
    all: ["Asked", "Your team wants a website", "{name} asked you to start {brand}'s website. Open Build your website on your Home to-do list."],
  },
  "business.site_domain": {
    activated: ["It works", "Your website address is live", "{address} now opens your website."],
    misconfigured: ["It stopped working", "Your website address needs attention", "{address} is not pointing at your website any more. Open Website, then Your addresses, in Mingla Business to see the records to fix."],
    fallback: ["Back to the Mingla address", "Your website moved back to your Mingla address", "{address} could not be reached for 7 days, so your website is back on {Mingla address}. Fix the records, then make {address} your main address again."],
    mx_missing: ["Email records changed", "Your email records changed", "Your email records changed for {address}. We didn't touch them, but check with your email provider."],
  },
  // ── Ads ─────────────────────────────────────────────────────────────────────
  "business.ad_live": { all: ["Live", "Your ad is live", "{event} is now showing on {app}."] },
  "business.ad_rejected": {
    text_heavy: ["Too much text", "{app} didn't approve {which ads}", "The image has too much text. Use a photo with less writing on it."],
    alcohol: ["Alcohol", "{app} didn't approve {which ads}", "It shows or mentions alcohol. Take drinks out of the words and picture, or show it to adults only."],
    personal_attributes: ["Words about the reader", "{app} didn't approve {which ads}", "The words point at who the reader is. Describe the event instead of the person reading."],
    misleading: ["Promises too much", "{app} didn't approve {which ads}", "The words promise more than the event can give. Keep the words to what people will really get."],
    landing_page: ["The page didn’t open or match", "{app} didn't approve {which ads}", "The app couldn't open your page, or it didn't match the ad. Check the page is public and matches the ad."],
    low_quality: ["Poor picture or video", "{app} didn't approve {which ads}", "The video or photo quality is too low. Use a sharper video or photo."],
    prohibited: ["Not allowed there", "{app} didn't approve {which ads}", "It shows something the app doesn't allow. Remove that part of the picture or words."],
    identity: ["Needs proof of a name or image", "{app} didn't approve {which ads}", "The app needs proof you can use this name or image. Use your own brand name and photos you own."],
    other: ["No reason we know", "{app} didn't approve {which ads}", "{app} didn't approve {count} of your ads. Open the ad to see what to change."],
  },
  "business.ad_part_rejected": {
    text_heavy: ["Too much text", "{app} didn't approve {which ads}", "The image has too much text. Use a photo with less writing on it. Your other ads keep running."],
    alcohol: ["Alcohol", "{app} didn't approve {which ads}", "It shows or mentions alcohol. Take drinks out of the words and picture, or show it to adults only. Your other ads keep running."],
    personal_attributes: ["Words about the reader", "{app} didn't approve {which ads}", "The words point at who the reader is. Describe the event instead of the person reading. Your other ads keep running."],
    misleading: ["Promises too much", "{app} didn't approve {which ads}", "The words promise more than the event can give. Keep the words to what people will really get. Your other ads keep running."],
    landing_page: ["The page didn’t open or match", "{app} didn't approve {which ads}", "The app couldn't open your page, or it didn't match the ad. Check the page is public and matches the ad. Your other ads keep running."],
    low_quality: ["Poor picture or video", "{app} didn't approve {which ads}", "The video or photo quality is too low. Use a sharper video or photo. Your other ads keep running."],
    prohibited: ["Not allowed there", "{app} didn't approve {which ads}", "It shows something the app doesn't allow. Remove that part of the picture or words. Your other ads keep running."],
    identity: ["Needs proof of a name or image", "{app} didn't approve {which ads}", "The app needs proof you can use this name or image. Use your own brand name and photos you own. Your other ads keep running."],
    other: ["No reason we know", "{app} didn't approve {which ads}", "{app} didn't approve {count} of your ads. Open the ad to see what to change."],
  },
  "business.ad_paused": {
    sold_out: ["Sold out", "Your ad is paused", "{event} is sold out, so your ad stopped. Nothing more is spent."],
    credit_out: ["Out of credit", "Your ad is paused", "Your ad has used the credit set aside for it. Add budget to keep it running."],
    host: ["A teammate paused it", "Your ad is paused", "{name} paused your ad. You can turn it back on any time."],
    event_ended: ["The event ended", "Your ad is paused", "{event} has ended, so your ad stopped."],
    destination: ["The page isn’t public", "Your ad is paused", "Your page isn't public right now, so your ad stopped. Make it public to run it again."],
    safety: ["We couldn’t read the spend", "Your ad is paused", "We paused your ad for safety because we couldn't read its spend. We'll check again soon."],
    generic: ["Any other reason", "Your ad is paused", "Your ad stopped running. Open the ad to see why."],
  },
  "business.ad_credit_low": {
    all: ["Running low", "Ad credit is running low", "Your ad will stop on {date}, before its end date. Top up {amount} to keep it running to the end."],
  },
  "business.ad_ended": {
    returned: ["Credit left over", "Your ad has ended", "Spent {spend}. Results counted by Mingla: {results}. {amount} of unused credit is back in your balance."],
    nothing: ["Nothing left over", "Your ad has ended", "Spent {spend}. Results counted by Mingla: {results}. Nothing was left over."],
  },
  "business.ad_slow_sales": {
    all: ["Slow", "Sales are slower than expected", "{event} is selling fewer tickets than expected. Open the ad for ideas to pick it up."],
  },
  "business.ad_creative_tired": {
    all: ["Seen a lot", "Your ad is getting tired", "People on {app} have seen it a lot. Add a new video or photo to keep results up."],
  },
  "business.ad_last_tickets": {
    all: ["Few left", "Only a few tickets left", "Want your ad to say these are the last tickets for {event}? Open the ad to turn it on."],
  },
  // ── Gigs and referrals ──────────────────────────────────────────────────────
  "business.gig.interest": { all: ["A quote", "A creator is interested", "{creator} sent a quote for {gig}."] },
  "business.gig.accepted": {
    all: ["Accepted", "Creator offer accepted", "The creator accepted the terms. Plan the shoot next."],
  },
  "business.gig.counter": {
    all: ["A new price", "A creator sent a counter-offer", "Review the creator’s price before the offer window closes."],
  },
  "business.gig.cancelled": {
    host: ["The host cancelled", "Gig cancelled", "{amount} is on its way back to your payment. {open again}"],
    creator: ["The Creator cancelled", "{creator} cancelled the gig", "Your full refund of {amount} has started. {open again}"],
    upload: ["The video never came", "The video didn't arrive in time", "Your full refund has started. {open again}"],
  },
  "business.gig.declined_refunded": {
    all: ["Closed", "Creator offer closed", "The offer was declined or expired and the eligible refund was recorded. {open again}"],
  },
  "business.gig.dispute": {
    creator: ["The Creator gets it all", "Dispute decided", "Mingla decided: the creator gets the full fee."],
    refund: ["The host gets it all", "Dispute decided", "Mingla decided: you get a full refund."],
    split: ["Shared", "Dispute decided", "Mingla decided: {share} back to you, the creator gets {amount}."],
    update: ["Any other change", "Gig dispute updated", "The shared dispute timeline has a new update."],
  },
  "business.gig.post_due_soon": {
    all: ["Due soon", "The creator's posts are due soon", "If they don't post by {by when}, you're refunded in full automatically."],
  },
  "business.gig.post_missed": {
    refunded: ["Refunded", "The creator didn't post in time", "Your full refund has started. {open again}"],
    closed: ["Nothing was paid", "The creator missed the deadline", "Nothing was charged. {open again}"],
  },
  "business.gig.posts_submitted": {
    all: ["Posted", "The creator posted", "Mingla's team is checking the links. You'll hear when they pass."],
  },
  "business.gig.script_ready": {
    all: ["Ready", "Creator script ready", "Review the creator’s script. It will auto-lock after the review window."],
  },
  "business.gig.shoot_confirmed": {
    when: ["With a time", "Shoot time confirmed", "{shoot time}. Open the gig for the details."],
    plain: ["Without one", "Shoot time confirmed", "Open the gig for the details."],
  },
  "business.gig.video_ready": {
    all: ["Ready", "Creator video ready", "Review the submitted video before its auto-approval deadline."],
  },
  "business.gig.auto_approved": {
    script: ["The script", "Script auto-approved", "The review window ended and the script was locked automatically."],
    video: ["The video", "Video auto-approved", "The review window ended and the creator video was approved automatically."],
  },
  "business.gig.posts_live": { all: ["Live", "Creator posts verified", "The agreed posts are live and passed verification."] },
  "business.gig.rate": { all: ["Finished", "Rate this creator", "The day-30 check is complete. Share private feedback now."] },
  "business.referral.budget_reached": { all: ["Used up", "Referral budget reached", "{offer} has stopped earning new rewards."] },
  "business.referral.flagged": {
    all: ["Not credited", "Referral needs attention", "A referral was not credited because {reason}."],
  },
  "business.referral.budget_80": { all: ["80% used", "Referral budget is 80% used", "{offer} is close to its reward budget."] },
  "business.referral.sale": { all: ["A sale", "A referral made a sale", "{name} earned a reward from {offer}."] },
  "business.referral.member_joined": { all: ["Joined", "A promoter joined", "{name} accepted {offer}."] },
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
    ["business.new_review", "New review", "The moment it is posted", "The reviews"],
    ["business.local.review_posted", "A Local posted a review", "The moment it is posted", "The review"],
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
    ["business.meeting_point_due", "Tell guests where to meet", "Before the event, if no place is set", "The event"],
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
    ["business.payout_debt_withheld", "Part of a payout held back", instant, "Payments", { fixed: FIXED.unsent }],
    ["stripe.payout_failed", "Stripe payout failed", instant, "Payments"],
    ["stripe.bank_verification_failed", "Bank details not accepted", instant, "Payments"],
    ["stripe.payout_release_blocked_kyc", "Payout waiting for verification", "When a payout can’t be sent", "Payment set-up"],
    ["stripe.kyc_stall_reminder", "Finish Stripe verification", "Every day until it is done", "Payment set-up", {
      time: { zone: "Africa/Lagos", original: "11:15", options: ["09:00", "11:15", "14:00"] },
    }],
    ["stripe.deadline_warning_7d stripe.deadline_warning_3d stripe.deadline_warning_1d", "Stripe deadline coming up",
      "7, 3 and 1 days before, with the verification reminder", "Payment set-up"],
    ["business.account_status_changed", "Payment account changed", instant, "Payments"],
    ["stripe.account_deauthorized", "Payment account disconnected", instant, "Payments"],
    ["stripe.detach_completed", "Payment account removed", instant, "Payments"],
    ["stripe.partner_detach_completed", "Partner payment account removed", instant, "Partner earnings"],
    ["business.dispute_opened", "Dispute opened", instant, "Message Mingla"],
    ["business.dispute_action_needed", "Dispute needs an answer", instant, "Message Mingla"],
    ["business.dispute_due_soon", "Dispute reply due soon", "Before the reply is due", "Message Mingla", { moment: "dispute_due_soon" }],
    ["business.dispute_won", "Dispute won", "When it is decided", "Message Mingla", { moment: "dispute_won" }],
    ["business.dispute_lost", "Dispute lost", "When it is decided", "Message Mingla", { moment: "dispute_lost" }],
    ["business.refund_processed", "Refund sent", instant, "The event"],
    ["business.cancel_refunds_released", "Held refunds released", "When Mingla releases them", "The event"],
    ["business.refund_stuck", "Refund stuck", instant, "Payments", { moment: "refund_stuck" }],
    ["source_refund_brand_state", "Refund updated", "When a refund changes", "Payments"],
    ["business.installment_failed", "Guest’s card payment failed", instant, "The booking"],
    ["business.installment_at_risk", "Booking at risk", "When payments keep failing", "The booking"],
  ], ALWAYS),
  ...group("Money", [
    ["business.partner_first_split", "First partner earning", instant, "Partner earnings"],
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
      moment: "community_reply_push",
    }],
    ["business.community_answer", "Mingla answered your question", "The moment we do", "Notifications", {
      moment: "community_reply_push",
    }],
  ]),
  ...group("Growth", [
    ["business.site_plan_reminder", "Finish your website", "While a website is unfinished", "The website plan", {
      time: { zone: "Africa/Lagos", original: "15:37", options: ["10:00", "15:37", "18:00"] },
    }],
    ["business.site_admin_requested", "Website needs an OK", "When a teammate asks", "The website"],
    ["business.site_start_requested", "Website asked for", "When a teammate asks", "The website"],
    ["business.site_domain", "Web address updated", "When its status changes", "Web addresses"],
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
  // #5022
  ...group("Growth", [
    ["business.loyalty_question", "Missing stamp asked about", "When a guest asks, once a day", "The loyalty card"],
    ["business.loyalty_stopped_for_refusals", "New people paused on a loyalty card", "After three refused rewards in 30 days", "The loyalty card"],
    ["business.loyalty_owed_nothing_on", "Rewards owed with nothing on", "Once a month while it is so", "The loyalty card"],
    ["business.loyalty_brand_delete_waits", "Brand can’t be deleted yet", "When they try to delete it", "The loyalty card"],
  ], { fixed: FIXED.loyalty }),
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
  ], { languages: MANY_LANGUAGES }),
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
  ]),
];
