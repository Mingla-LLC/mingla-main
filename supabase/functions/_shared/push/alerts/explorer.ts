// #4931: the automatic alerts explorers get: what they say, when they go and what they open.
import { type Alert, ALWAYS, FIXED, group, MANY_LANGUAGES, type Outcomes } from "./types.ts";

export const explorerWords = {
  // ── Friends and plans ──────────────────────────────────────────────────────
  "friend_request_received": { all: ["A request", "{name} wants to connect", "Tap to accept or pass."] },
  "friend_request_accepted": {
    accepted: ["Accepted", "{name} accepted your request", "You're now connected — start planning together!"],
    invite: ["Joined from your invite", "{name} joined from your invite", "You're friends now. Say hi."],
  },
  "pair_request_received": {
    all: ["A request", "{name} wants to pair with you", "Accept to discover experiences for each other."],
  },
  "pair_request_accepted": {
    all: ["Accepted", "{name} accepted your pair request", "You're now paired — explore together!"],
  },
  "paired_user_saved_card": { all: ["Saved", "{name} found something for you", "They saved \"{place}\" — take a look."] },
  "paired_user_visited": { all: ["Visited", "{name} visited a place", "{name} visited {place}"] },
  "friend_going_to_event": { all: ["Going", "{name} is going to {event}", "{name} is going to {event}. Join them?"] },
  "birthday_reminder": {
    today: ["On the day", "Happy Birthday to {name}! 🎂", "Today's the day — make it special!"],
    tomorrow: ["The day before", "{name}'s birthday is tomorrow! 🎁", "Last chance to plan something special."],
    soon: ["Earlier", "{name}'s birthday is in {how long}!", "Start planning something special."],
  },
  "holiday_reminder": {
    person: ["For someone", "Tomorrow is {name}'s {holiday}!", "Don't forget to plan something special."],
    plain: ["For everyone", "Tomorrow: {holiday}", "Don't forget to plan something special."],
  },
  "collaboration_invite_received": {
    all: ["Invited", "{name} invited you to plan", "Join \"{plan}\" and start swiping together."],
  },
  "collaboration_invite_accepted": { all: ["Joined", "{name} is in!", "They joined \"{plan}.\" Time to plan."] },
  "collaboration_invite_declined": {
    all: ["Passed", "{name} can't make it", "They passed on \"{plan}.\" Invite someone else?"],
  },
  "session_card_locked": { all: ["Locked in", "{plan}", "{name} locked in {place}"] },
  "session_plan_scheduled": { all: ["Set", "{plan}", "Scheduled for {time}"] },
  "board_card_matched": { all: ["A match", "It's a match! 🎉", "There's been a match: {names} liked {place}"] },
  "calendar_reminder_today": {
    own: ["Your own plan", "Today: {plan}", "Enjoy your experience {at time}!"],
    friends: ["A plan with friends", "Today: {plan}", "It's on today {at time}. Have a good one."],
  },
  "calendar_reminder_tomorrow": {
    own: ["Your own plan", "Tomorrow: {plan}", "Don't forget — {plan} is tomorrow {at time}."],
    friends: ["A plan with friends", "Tomorrow: {plan}", "{plan} is tomorrow {at time}."],
  },
  "visit_feedback_prompt": {
    own: ["Your own plan", "How was {plan}?", "Leave a quick review — it helps your future recommendations."],
    friends: ["A plan with friends", "How was {plan}?", "Leave a quick review. It helps us find you better plans."],
  },
  "plan_cancelled": {
    named: ["When we know who", "{plan} is off", "{name} cancelled the plan."],
    plain: ["When we don’t", "{plan} is off", "The plan was cancelled."],
  },
  "plan_moved": {
    named: ["When we know who", "New time for {plan}", "{name} moved it to {time}."],
    plain: ["When we don’t", "New time for {plan}", "It is now {time}."],
  },
  "group_join_request": { all: ["A request", "{name} wants to join", "Open {group} to answer."] },
  // ── Tickets ────────────────────────────────────────────────────────────────
  "buyer_purchase_confirmation": {
    all: ["Bought", "You're in for {event}", "{host}: {date} at {time} - your tickets are in the Mingla app."],
  },
  "buyer_event_reminder": {
    day: ["With the full date", "{day}, {time} · {event}", "Tap for your {ticket or booking}."],
    soon: ["Two hours before", "Starting soon: {event}", "{host}: starts in 2h at {time} {place}."],
    tomorrow: ["The day before", "Tomorrow: {event}", "{host}: starts {time} {place}. See you there!"],
  },
  "event_reminder_guest": {
    soon: ["Two hours before", "{event} starts soon", "It starts {when}. Your pass is in Mingla."],
    tomorrow: ["The day before", "{event} is coming up", "It starts {when}. Your pass is in Mingla."],
  },
  "buyer_event_updated": {
    push: ["Date, time or place changed", "{event} has changed", "The host updated the details. Check the date, time and place before you go."],
    details: ["Other details changed", "Details changed: {event}", "The host changed the details of this event."],
    what: ["When we can say what changed", "Plans changed: {event}", "{host} changed the {what}. Open the page to see what is different."],
  },
  "buyer_event_cancelled": {
    plain: ["Without the details", "Cancelled: {event}", "The host has cancelled this event."],
    full: ["With the details", "Cancelled: {event and date}", "{what was cancelled} {about your money}"],
  },
  "buyer_meeting_point_sent": {
    sent: ["Sent", "Meeting point from {host}", "For {event} {on date}. Tap to see it."],
    updated: ["Changed", "Meeting point updated by {host}", "For {event} {on date}. Tap to see it."],
  },
  "buyer_order_cancelled": {
    all: ["An order", "Order cancelled", "{host}: your {event} order was cancelled; payment refunded."],
    trip: [
      "A trip",
      "Your trip booking was cancelled",
      "The host cancelled your booking for {event}. Open it to see what happens next.",
    ],
  },
  "ticket_from_friend": {
    all: ["Sent", "{name} sent you a ticket", "{event}. Open Mingla to add it to your tickets."],
  },
  "ticket_claimed_by_friend": {
    all: ["Claimed", "{name} has your ticket", "The ticket you sent for {event} is in their Mingla account."],
  },
  "waitlist_spot_open": {
    all: ["Open", "A spot opened for {event}", "We're holding it for you for 24 hours. Get your ticket before it goes."],
  },
  "followed_brand_event": { all: ["New event", "New from {host}", "{event}"] },
  "brand_form_request": {
    ask: ["The first time", "Questions from {host}", "{host} has a few questions {about event}. Tap to answer."],
    remind: ["A reminder", "Questions from {host}", "Still to answer: a few questions {about event}."],
  },
  "rsvp_pass": {
    all: ["Going", "You're going to {event}", "{event}\n\n{date}\n\n{place}\n\nHosted by {host}"],
    guest: ["Coming as a guest", "{name} is bringing you to {event}", "Your pass is waiting in the Mingla app."],
    waiting: ["Not opened yet", "Your pass for {event} is waiting", "{name} saved you a spot. Get your pass in the Mingla app."],
    waiting_plain: ["Not opened yet, without a name", "Your pass for {event} is waiting", "Your pass is waiting in the Mingla app."],
  },
  "rsvp_approved": {
    all: ["Approved", "You're approved: {event}", "The host approved your RSVP."],
    guest: ["Coming as a guest", "{name} is bringing you to {event}", "Your pass is waiting in the Mingla app."],
  },
  "rsvp_waitlist_promoted": {
    all: ["Off the waitlist", "You're in! {event}", "A spot opened, so your RSVP is in."],
    guest: ["Coming as a guest", "{name} is bringing you to {event}", "Your pass is waiting in the Mingla app."],
  },
  "rsvp_acknowledgement": { all: ["Your answer", "{your answer}: {event}", "{your answer}: {event}."] },
  "rsvp_denied": { all: ["Not approved", "RSVP update: {event}", "The host couldn't fit your RSVP this time."] },
  "rsvp_removed": { all: ["Removed", "Update: {event}", "The host removed you from this event."] },
  "rsvp_event_updated": {
    all: ["Without the details", "Plans changed: {event}", "The host updated this event."],
    what: ["When we can say what changed", "Plans changed: {event}", "{host} changed the {what}. Open the page to see what is different."],
  },
  "rsvp_guest_released": {
    not_them: [
      "Wrong number",
      "Your guest's spot is free",
      "The number ending {last four} said it isn't them {for event}. We won't text it again.",
    ],
    own: [
      "They replied themselves",
      "Your guest's spot is free",
      "{name} RSVPed {for event} on their own, so they don't need your spot.",
    ],
  },
  "rsvp_guest_pass_removed": {
    all: [
      "Cancelled",
      "Your guest pass was cancelled",
      "{name} is no longer bringing you {for event}, so your guest pass was cancelled. You can still RSVP yourself.",
    ],
  },
  // ── Money ──────────────────────────────────────────────────────────────────
  "buyer_refund_issued": {
    all: ["Sent", "Refund issued", "{host}: {amount} refunded, 5-10 days to appear."],
    bank: [
      "Sent in Nigeria",
      "Your refund is on its way",
      "{amount} for {event} is going back to the way you paid. Banks can take a few days.",
    ],
  },
  "buyer_refund_failed": {
    all: [
      "Failed",
      "Refund needs attention",
      "Your refund of {amount} did not complete. We’re working to resolve it. {your cancellation}",
    ],
  },
  "buyer_contribution_receipt": { all: ["Received", "Gift received 💛", "Your {amount} gift to {event} is in — thank you!"] },
  "installment_reminder": { all: ["Due", "Installment reminder", "{amount} for {event} is due {date}."] },
  "installment_payment_failed": {
    all: [
      "Failed",
      "Your payment didn't go through",
      "We couldn't take your payment for {event}. Open your booking to sort it out.",
    ],
  },
  "payee.payout_account_needs_attention": {
    failed: [
      "It didn’t arrive",
      "Your payout didn't arrive",
      "{amount} couldn't be sent. The money is still yours. Check your payout details.",
    ],
    details: [
      "Details need a check",
      "Fix your payout account",
      "We couldn't send your referral payout after three tries. Your money is still recorded—update your payout account to try again.",
    ],
  },
  "payee.payout_account_needed": {
    bank: ["Paid by Stripe", "Connect your payout account", "You have a {currency} referral reward waiting. Connect your bank payout account to receive it."],
    nigeria: ["Paid in Nigeria", "Connect your payout account", "You have a {currency} referral reward waiting. Connect your Nigerian bank account to receive it."],
  },
  "installment_pay_link": { all: ["Due", "Your next payment is due", "Your payment for {event} is due soon. Tap to pay securely."] },
  "installment_approval_required": {
    all: ["Needs an OK", "Approve your payment", "Your bank needs you to approve your payment for {event}."],
  },
  "source_refund_buyer_state": {
    processing: ["Being sent", "Refund update", "Your {amount} refund is processing."],
    attention: ["They have to do something", "Refund update", "Action is needed to continue your {amount} refund."],
    done: ["Sent", "Refund update", "Your {amount} refund has been processed."],
    delayed: ["Delayed, trying again", "Refund update", "Your {amount} refund is delayed. We’re retrying it."],
    review: ["Support has to look", "Refund update", "Your {amount} refund needs support review."],
    ticket_refunding_full: ["No ticket: refunding all of it", "Refund update", "We couldn't confirm your ticket, so we're refunding your payment of {amount} in full."],
    ticket_refunding_part: ["No ticket: refunding part of it", "Refund update", "We couldn't confirm your ticket, so we're refunding {amount} of your payment."],
    ticket_done_full: ["No ticket: all of it refunded", "Refund update", "We couldn't confirm your ticket, so your payment of {amount} has been refunded in full."],
    ticket_done_part: ["No ticket: part of it refunded", "Refund update", "We couldn't confirm your ticket, so {amount} of your payment has been refunded."],
    ticket_attention: ["No ticket: they have to do something", "Refund update", "We couldn't confirm your ticket. Action is needed to continue your {amount} refund."],
    ticket_delayed: ["No ticket: refund delayed", "Refund update", "We couldn't confirm your ticket. Your {amount} refund is delayed. We're retrying it."],
    ticket_review: ["No ticket: support has to look", "Refund update", "We couldn't confirm your ticket. Your {amount} refund needs support review."],
    gone_refunding_full: ["Sold out while paying: refunding all of it", "Refund update", "Tickets were no longer available by the time we confirmed your payment, so we're refunding your payment of {amount} in full."],
    gone_refunding_part: ["Sold out while paying: refunding part of it", "Refund update", "Tickets were no longer available by the time we confirmed your payment, so we're refunding {amount} of your payment."],
    gone_done_full: ["Sold out while paying: all of it refunded", "Refund update", "Tickets were no longer available by the time we confirmed your payment, so your payment of {amount} has been refunded in full."],
    gone_done_part: ["Sold out while paying: part of it refunded", "Refund update", "Tickets were no longer available by the time we confirmed your payment, so {amount} of your payment has been refunded."],
    tab_refunding: ["Tab already paid: refunding it", "Refund update", "Your tab was already settled at the venue, so we're refunding your phone payment of {amount} in full."],
    tab_done: ["Tab already paid: refunded", "Refund update", "Your tab was already settled at the venue, so your phone payment of {amount} has been refunded in full."],
    other: { label: "A sentence we can’t match", fixed: FIXED.refund },
  },
  // ── Venues, stays and memberships ──────────────────────────────────────────
  "buyer_reservation_confirmed": {
    day: ["With the full date", "Booked: {venue}", "{date}, {time}, {people} people."],
    plain: ["Without it", "Reservation confirmed", "{venue}: {date} {time}, party of {people}."],
  },
  "buyer_reservation_changed": {
    day: ["With the full date", "Booking changed: {venue}", "Now {date}, {time}, {people} people."],
    plain: ["Without it", "Reservation updated", "{venue}: now {date} {time}, party of {people}."],
  },
  "buyer_reservation_cancelled": {
    refund: ["The venue cancelled a paid one", "Reservation cancelled", "The venue cancelled your reservation. Your {amount} refund is on its way."],
    plain: ["Any other", "Reservation cancelled", "{venue}: your {date} reservation was cancelled."],
  },
  "buyer_reservation_reminder": {
    day: ["With the full date", "{day}, {time} · {venue}", "{people} people. Tap for your booking."],
    soon: ["Two hours before", "Reservation soon", "{venue}: in 2h at {time}, party of {people}."],
    tomorrow: ["The day before", "Reservation tomorrow", "{venue}: {time}, party of {people}."],
  },
  "stay_request_received": { all: ["Sent", "Stay reservation update", "{message}"] },
  "stay_request_declined": {
    all: ["Declined", "Stay request declined", "The property declined your Stay reservation request."],
  },
  "stay_request_expired": {
    unpaid: [
      "Not paid in time",
      "Your stay request ran out",
      "Your stay at {venue} wasn't paid for in time, so the hold ended. You can ask again.",
    ],
    no_reply: ["No reply in time", "Your stay request ran out", "{venue} didn't reply in time. You can ask again or pick other dates."],
  },
  "stay_payment_required": {
    deadline: ["With a deadline", "Your Stay is ready for payment", "Your Stay request was approved. Complete payment by {deadline}."],
    plain: ["Without one", "Your Stay is ready for payment", "Your Stay request was approved. Complete payment to confirm."],
  },
  "stay_reservation_confirmed": { all: ["Confirmed", "Stay confirmed", "Your selected Rooms and Places are confirmed."] },
  "stay_reservation_cancelled": {
    all: ["Cancelled", "Stay reservation cancelled", "Your selected Rooms and Places were cancelled."],
  },
  "stay_reservation_reminder": { all: ["Coming up", "Your Stay is coming up", "{message}"] },
  "stay_refund_state": {
    amount: ["Sent", "Stay refund update", "Your {amount} Stay refund has been issued."],
    plain: ["Anything else", "Stay refund update", "Your Stay refund status was updated."],
  },
  "stay_check_in_tomorrow": { all: ["Tomorrow", "Check-in is tomorrow", "Your stay at {venue} starts {date}."] },
  "venue_booking_confirmed": { all: ["Confirmed", "You're in at {venue}", "{booking} {on date} {for guests}. Your pass is ready."] },
  "venue_booking_changed": { all: ["Changed", "{venue} booking changed", "{booking} {on date}."] },
  "venue_booking_cancelled": { all: ["Cancelled", "{venue} booking cancelled", "{booking} {on date} is cancelled."] },
  "venue_request_declined": { all: ["Declined", "{venue} can't do that date", "{booking} {on date}."] },
  "venue_request_expired": { all: ["Ran out", "{venue}: request closed", "{booking} {on date}. Nothing was charged."] },
  "venue_visit_reminder": { all: ["Coming up", "{venue} {when}", "Your pass is in Purchases."] },
  "venue_hold_expiring": { all: ["Ending soon", "{venue}: your hold ends soon", "Pay {amount} to hold {booking} {on date}."] },
  "venue_payment_required": { all: ["Approved", "{venue} said yes", "Pay {amount} to hold {booking} {on date}."] },
  "venue_balance_due": {
    amount: ["With the amount", "{venue}: balance due", "{amount} left to pay {on date}."],
    plain: ["Without it", "{venue}: balance due", "Balance due {on date}."],
  },
  "venue_balance_overdue": {
    amount: ["With the amount", "{venue}: balance overdue", "{amount} left to pay {on date}."],
    plain: ["Without it", "{venue}: balance overdue", "Balance due {on date}."],
  },
  "venue_balance_paid": { all: ["Paid", "Payment received by {venue}", "{booking} {on date}."] },
  "venue_refund_state": { all: ["Sent", "Refund from {venue}", "{amount} is on its way back to you."] },
  "venue_table_opened": { all: ["Open", "A table opened at {venue}", "{date} {at time}. Book it now."] },
  "venue_waitlist_ready": { all: ["Ready", "Your table at {venue} is ready", "Please come to the host stand."] },
  "venue_order_ready": {
    code: ["With a pickup code", "Your order is ready", "{venue} has your order ready. Pickup code {code}."],
    plain: ["Without one", "Your order is ready", "{venue} has your order ready."],
  },
  "venue_order_cancelled": {
    all: ["Cancelled", "Your order was cancelled", "{venue} cancelled your order. Ask the team there if you need a hand."],
  },
  "venue_membership_renewal": {
    approval: ["Approved", "You're approved for {plan}", "Pay within 3 days to start at {venue}."],
    due: ["Due today", "Your {plan} payment is due", "Pay {amount} to keep your place at {venue}."],
    reminder_date: ["Late, with a date", "Reminder: pay for your {plan}", "Pay by {date} to keep your place."],
    reminder: ["Late, without one", "Reminder: pay for your {plan}", "Pay soon to keep your place."],
    restart: ["Starting again", "Start your {plan} again", "Pay {amount} from your member page."],
    renews: ["Renews soon", "Your {plan} renews {when}", "Pay {amount} to keep it. Tap to see your pass."],
    yearly: ["Yearly reminder", "Reminder: Your {plan} renews {when}", "Pay {amount} to keep it. Tap to see your pass."],
  },
  "venue_membership_paid": {
    first: ["The first time", "Welcome to {plan}", "Your member pass for {venue} is ready."],
    until: ["After that", "Your {plan} is paid", "Member until {date}."],
    plain: ["Without a date", "Your {plan} is paid", "Thank you."],
  },
  "venue_membership_lapsed": { all: ["Paused", "Your {plan} is paused", "Pay {amount} to start again at {venue}."] },
  "venue_membership_ended": {
    ended: ["Ended", "Your {plan} has ended", "Thank you, from {venue}."],
    leaving: ["Leaving, with a date", "You're leaving {plan}", "Your membership ends on {date}."],
    leaving_plain: ["Leaving, without one", "You're leaving {plan}", "{venue}"],
    declined: ["Not accepted", "Your {plan} request", "{venue} can't take you on this plan right now."],
  },
  // ── Mingla ─────────────────────────────────────────────────────────────────
  "explorer.support_reply": {
    reply: ["On a request", "Mingla replied", "New reply on {request}: {subject}"],
  },
  "explorer.support_status_changed": {
    opened: ["Mingla opened a request", "Mingla opened a request with you", "{subject}"],
    next_update: ["A time for the next update", "Update on {request}", "Mingla set a time for the next update: {subject}"],
    status: ["A new status", "{request} {status}", "{subject}"],
  },
  "explorer.support_product_update": { all: ["Fixed", "It's live", "What you reported is fixed: {subject}"] },
  "onboarding_incomplete": {
    all: ["Not finished", "You're almost there", "Finish setting up and start finding things to do."],
  },
  "re_engagement": { all: ["Come back", "See what's on near you", "New places and events are waiting on Mingla."] },
  "trial_ending": { all: ["Ending", "Your trial ends tomorrow", "Upgrade to keep pairing and collaboration features."] },
  "weekly_digest": {
    active: ["A busy week", "Your week on Mingla", "{saves}, {visits}, {connections} — nice week!"],
    quiet: ["A quiet week", "Your week on Mingla", "New experiences are waiting for you. Start your week fresh."],
  },
  "referral_credited": { all: ["Credited", "You earned a free month!", "{name} joined Mingla from your invite."] },
  // ── The app’s own alerts and new cities ─────────────────────────────────────
  "session_member_joined": {
    joined: ["They joined", "{name} joined the crew", "{plan} just got better — start planning together!"],
    added: ["Someone added them", "{name} added you to {plan}", "Open the chat to start planning together."],
    older: { label: "Sent by an app version we can’t match", fixed: FIXED.older },
  },
  "session_member_left": {
    all: ["They left", "{name} left {plan}", "The session is still going — keep planning!"],
    older: { label: "Sent by an app version we can’t match", fixed: FIXED.older },
  },
  "session_deleted": {
    all: ["Removed", "{plan} was deleted", "{name} deleted the board."],
    older: { label: "Sent by an app version we can’t match", fixed: FIXED.older },
  },
  "board_card_saved": {
    named: ["With the place’s name", "{name} saved a spot", "\"{place}\" was added to {plan}"],
    plain: ["Without it", "{name} saved a spot", "New experience added to {plan}"],
    older: { label: "Sent by an app version we can’t match", fixed: FIXED.older },
  },
  "board_card_voted": {
    yes: ["A yes", "{name} voted 👍", "on \"{place}\" in {plan}"],
    no: ["A no", "{name} voted 👎", "on \"{place}\" in {plan}"],
    yes_plain: ["A yes, no place name", "{name} voted 👍", "on a card in {plan}"],
    no_plain: ["A no, no place name", "{name} voted 👎", "on a card in {plan}"],
    older: { label: "Sent by an app version we can’t match", fixed: FIXED.older },
  },
  "board_card_rsvp": {
    named: ["With the place’s name", "{name} is in!", "RSVP'd to \"{place}\" in {plan}"],
    plain: ["Without it", "{name} is in!", "RSVP'd to an experience in {plan}"],
    older: { label: "Sent by an app version we can’t match", fixed: FIXED.older },
  },
  "discover_city_plans_live": {
    all: ["Plans are live", "{city} has plans now", "The first plans just went live on Mingla. Take a look."],
  },
  // ── Creators, referrals and Locals ──────────────────────────────────────────
  "creator.gig.offer": {
    all: ["An offer", "You have a creator offer", "A host sent terms. Review and respond within 48 hours."],
  },
  "creator.gig.offer_expiring": {
    all: ["Ends soon", "Creator offer expires soon", "Review this offer before its 48-hour response window closes."],
  },
  "creator.gig.offer_cancelled": {
    all: ["Withdrawn", "The host cancelled this offer", "Nothing more to do. You can keep applying to other gigs."],
  },
  "creator.gig.counter_answered": {
    accepted_price: ["Accepted, with more money held", "Your counter-offer was accepted", "The host accepted your price. Review the updated offer."],
    accepted: ["Accepted", "Your counter-offer was accepted", "Review the updated offer."],
    declined: ["Declined", "Your counter-offer was declined", "The original offer still stands until it expires."],
  },
  "creator.gig.cancelled": {
    expired: ["They never answered", "This offer expired", "You didn't answer in time."],
    host: ["The host cancelled", "The host cancelled this gig", "You keep {amount} for the work so far."],
    creator: ["They cancelled", "You cancelled this gig", "The host gets a full refund."],
    upload: ["The video never came", "This gig was cancelled", "The video wasn't uploaded by the deadline, so the host was refunded."],
  },
  "creator.gig.dispute": {
    creator: ["The Creator gets it all", "Dispute decided", "Mingla decided: you get the full fee."],
    refund: ["The host gets it all", "Dispute decided", "Mingla decided: the host gets a full refund."],
    split: ["Shared", "Dispute decided", "Mingla decided: {share} back to the host, you get {amount}."],
    update: ["Any other change", "Gig dispute updated", "The shared dispute timeline has a new update."],
  },
  "creator.gig.fix_requested": {
    all: ["Asked", "Technical fix requested", "The host requested an allowed sound or picture correction."],
  },
  "creator.gig.script_locked": {
    due: ["With a day to send the video", "Script locked", "The agreed script is locked. Film and upload by {by when}."],
    plain: ["Without one", "Script locked", "The agreed script is locked. Film and upload before the agreed due date."],
  },
  "creator.gig.shoot_confirmed": {
    when: ["With a time", "Shoot time confirmed", "{shoot time}. Open the gig for the details."],
    plain: ["Without one", "Shoot time confirmed", "Open the gig for the details."],
  },
  "creator.gig.video_approved": {
    all: ["Approved", "Your video is approved", "Post it by {by when} and add the links in Mingla."],
  },
  "creator.gig.post_reminder": {
    all: ["The day before", "Post your video by {by when}", "Add your live links in Mingla before then, or the gig is cancelled and the host is refunded."],
  },
  "creator.gig.post_missed": {
    refunded: ["The host was refunded", "This gig was cancelled", "The posts weren't added by the deadline, so the host was refunded."],
    closed: ["Nothing was paid", "This gig was closed", "The deadline passed."],
  },
  "creator.gig.posts_failed": {
    reason: ["With a reason", "Post check needs a fix", "One of your posts needs a fix: {reason}"],
    plain: ["Without one", "Post check needs a fix", "One or more agreed post checks failed. Open the contract to see the exact reason."],
  },
  "creator.gig.match": {
    all: ["New gigs", "New creator gigs near you", "New briefs match your city. Open Creator to review them."],
  },
  "creator.gig.rate": { all: ["Finished", "Rate this host", "The day-30 check is complete. Share private feedback now."] },
  "creator.verify.state": {
    verified: ["Approved", "Creator verification updated", "You’re a Mingla Creator. Hosts can now hire you."],
    review: ["Being checked", "Creator verification updated", "Mingla is reviewing your Creator profile."],
    needs_more: ["We need more", "Creator verification updated", "Mingla needs a little more from you. Open Creator setup to see what."],
    declined: ["Not approved", "Creator verification updated", "Your Creator application wasn’t approved. Open Creator setup to see why."],
    suspended: ["Paused", "Creator verification updated", "Your Creator profile is paused. Open Creator setup for details."],
    other: ["Anything else", "Creator verification updated", "Finish the remaining Creator setup steps."],
  },
  "creator.referral.sale": {
    all: ["A sale", "You earned a referral reward", "Your eligible referral to {offer} earned a reward."],
  },
  "creator.referral.tier_up": {
    all: ["A new level", "Your referral rate went up", "You reached {sales} sales and unlocked a {rate} reward rate."],
  },
  "creator.referral.reversed": {
    all: ["Changed", "Referral reward adjusted", "A refund or dispute changed one of your referral rewards."],
  },
  "consumer.referral.claim": {
    all: ["Changed", "Referral reward adjusted", "A refund or dispute changed one of your referral rewards."],
  },
  "consumer.referral.earned": {
    all: ["Earned", "You earned a referral reward", "Your eligible referral to {offer} earned a reward."],
  },
  "consumer.referral.voucher": {
    all: ["A voucher", "You unlocked a referral voucher", "Your referral voucher is ready for a future eligible order."],
  },
  "consumer.local.application_update": {
    agreement: ["Agreement to sign", "Your Mingla Local agreement is ready", "Review and sign the agreement in Mingla to activate your reserved Local seat."],
    accepted: ["They’re in", "You’re now a Mingla Local", "Your agreement is signed and your Local seat is active."],
    other: ["Any other change", "Mingla Local application updated", "Your application is now {status}."],
  },
  "consumer.local.changes_requested": {
    all: ["Changes needed", "Local review needs changes", "Open this month’s review to see the quality checklist and resubmit once."],
  },
  "consumer.local.pick_open": {
    all: ["Open", "Choose this month’s Local place", "Your independent place-pick window is open through the 7th."],
  },
  "consumer.local.pick_reminder": {
    all: ["Nothing picked yet", "Three days left to pick a place", "Choose an eligible place by the 7th to keep this month active."],
  },
  "consumer.local.submit_reminder": {
    all: ["Not sent yet", "Finish this month’s Local review", "Submit your disclosed review before month end. A three-day grace period follows."],
  },
  "consumer.local.published": {
    all: ["Live", "Your Local review is live", "Your independent review now appears on your profile and the place card."],
  },
  "creator.gig.released": { all: ["Sent", "Creator fee released", "Your gig fee is on its way to your payout account."] },
  "creator.referral.paid": {
    all: ["Sent", "Referral payout sent", "Your referral payout is on its way to your connected account."],
  },
  "creator.referral.payout_failed": {
    all: ["Failed", "Referral payout needs attention", "Mingla could not complete a referral payout. Check your payout account."],
  },
  "consumer.referral.paid": {
    all: ["Sent", "Referral payout sent", "Your referral payout is on its way to your connected account."],
  },
  "consumer.referral.payout_account_needed": {
    all: ["No account yet", "Connect an account to get paid", "Your referral reward is safe. Connect a payout account so Mingla can send it automatically."],
  },
  "consumer.local.paid": {
    all: ["Sent", "Mingla Local payment sent", "This month’s payment is on its way to your connected payout account."],
  },
} as const satisfies { readonly [alert: string]: Outcomes };

const instant = "The moment it happens";
const booked = "The booking";

export const explorerAlerts: Alert[] = group("Explorers", [
  // Tickets and events
  ["buyer_purchase_confirmation", "Ticket confirmed", "The moment they buy", "The ticket", ALWAYS],
  ["buyer_order_cancelled", "Order cancelled", instant, "The ticket", ALWAYS],
  ["buyer_event_cancelled", "Event cancelled", "When the host cancels it", "The ticket", ALWAYS],
  ["buyer_event_reminder", "Your event is coming up", "24 hours and 2 hours before", "The ticket"],
  ["event_reminder_guest", "Coming up, for guests", "24 hours and 2 hours before", "The pass", { moment: "event_reminder_guests" }],
  ["buyer_event_updated", "Event changed", "When the host changes it", "The ticket", { moment: "event_changed_push" }],
  ["buyer_meeting_point_sent", "Where to meet", "When the host sends it", "The ticket"],
  ["ticket_from_friend", "A friend sent a ticket", "The moment it is sent", "The event", { moment: "ticket_sent_friend" }],
  ["ticket_claimed_by_friend", "Friend has the ticket", "The moment they claim it", "The order", { moment: "ticket_sent_friend" }],
  ["waitlist_spot_open", "A spot opened", instant, "The event", { moment: "waitlist_spot_push" }],
  ["followed_brand_event", "New event from a host they follow", "15 minutes after it is published, once a day per host", "The event", {
    moment: "followed_brand_event",
  }],
  ["attendance_claim_available", "Claim your attendance", "After the event", "The order", { fixed: FIXED.unsent }],
  ["brand_form_request", "The host has questions", "When the host asks", "The form"],
  ["rsvp_pass", "RSVP pass ready", "The moment they are going", "The pass"],
  ["rsvp_approved", "RSVP approved", "When the host approves", "The pass"],
  ["rsvp_waitlist_promoted", "Off the RSVP waitlist", "When a spot opens", "The pass"],
  ["rsvp_acknowledgement", "RSVP answer saved", "The moment they answer", "The pass"],
  ["rsvp_denied", "RSVP not approved", "When the host decides", "The RSVP"],
  ["rsvp_removed", "Removed from an RSVP", instant, "The RSVP"],
  ["rsvp_event_updated", "RSVP event changed", "When the host changes it", "The pass"],
  ["rsvp_guest_released", "Guest’s spot is free", instant, "The event"],
  ["rsvp_guest_pass_removed", "Guest pass cancelled", instant, "The event", { moment: "refund_or_pass_cancelled" }],
  // Money
  ["buyer_refund_issued", "Refund sent", instant, "The order", ALWAYS],
  ["buyer_refund_failed", "Refund failed", instant, "The order", ALWAYS],
  ["source_refund_buyer_state", "Refund updated", "When a refund changes", "The order", ALWAYS],
  ["buyer_contribution_receipt", "Gift received", instant, "The event"],
  ["installment_reminder", "Payment due", "Before a payment is due", booked],
  ["installment_pay_link", "Link to pay", "When a payment needs a link", booked],
  ["installment_approval_required", "Bank needs an OK", "When the bank asks", booked],
  ["installment_payment_failed", "Card payment failed", instant, booked, { ...ALWAYS, moment: "instalment_failed_buyer" }],
  ["payout_paid", "Payout sent", "When the bank confirms it", "Earnings", { ...ALWAYS, fixed: FIXED.unsent }],
  ["payee.payout_account_needed", "Add payout details", "When a payout has nowhere to go", "Earnings", ALWAYS],
  ["payee.payout_account_needs_attention", "Payout failed", instant, "Earnings", { ...ALWAYS, moment: "payee_payout_failed" }],
  // Venues, stays and memberships
  ["buyer_reservation_confirmed", "Table booked", instant, booked],
  ["buyer_reservation_changed", "Table booking changed", instant, booked],
  ["buyer_reservation_cancelled", "Table booking cancelled", instant, booked],
  ["buyer_reservation_reminder", "Table coming up", "24 hours and 2 hours before", booked],
  ["stay_request_received", "Stay asked for", "The moment they ask", booked],
  ["stay_request_declined", "Stay declined", "When the venue decides", booked],
  ["stay_request_expired", "Stay request ran out", "When its time is up", booked, { moment: "membership_stay_updates" }],
  ["stay_payment_required", "Pay for a stay", "When the venue says yes", booked],
  ["stay_reservation_confirmed", "Stay confirmed", instant, booked],
  ["stay_reservation_cancelled", "Stay cancelled", instant, booked],
  ["stay_reservation_reminder", "Stay coming up", "Before it starts", booked],
  ["stay_check_in_tomorrow", "Check-in tomorrow", "The day before, from 10:00 AM where the venue is", booked, {
    moment: "membership_stay_updates",
  }],
  ["stay_refund_state", "Stay refund", "When a refund changes", booked, ALWAYS],
  ["venue_booking_confirmed", "Venue booking confirmed", instant, booked],
  ["venue_booking_changed", "Venue booking changed", instant, booked],
  ["venue_booking_cancelled", "Venue booking cancelled", instant, booked],
  ["venue_request_declined", "Venue request declined", "When the venue decides", booked],
  ["venue_request_expired", "Venue request ran out", "When its time is up", booked],
  ["venue_visit_reminder", "Venue visit coming up", "The day before and 2 hours before", booked],
  ["venue_hold_expiring", "Hold ends soon", "Before the hold ends", booked],
  ["venue_payment_required", "Pay for a venue booking", "When the venue says yes", booked],
  ["venue_balance_due", "Balance due", "Before it is due", booked],
  ["venue_balance_overdue", "Balance overdue", "After it was due", booked],
  ["venue_balance_paid", "Balance paid", instant, booked],
  ["venue_refund_state", "Venue refund", "When a refund changes", booked, ALWAYS],
  ["venue_table_opened", "A table opened", instant, "The waitlist"],
  ["venue_waitlist_ready", "Table ready", "When the host calls them", "The waitlist"],
  ["venue_order_ready", "Food order ready", "When the venue marks it ready", "The order", { moment: "venue_order_update" }],
  ["venue_order_cancelled", "Food order cancelled", instant, "The order", { moment: "venue_order_update" }],
  ["venue_membership_renewal", "Membership payment", "When a membership payment is due", "The membership"],
  ["venue_membership_paid", "Membership paid", instant, "The membership"],
  ["venue_membership_lapsed", "Membership paused", "When a payment is missed", "The membership", { moment: "membership_stay_updates" }],
  ["venue_membership_ended", "Membership ended", instant, "The membership", { moment: "membership_stay_updates" }],
  // Friends and plans
  ["friend_request_received", "Friend request", "The moment it is sent", "The request"],
  ["friend_request_accepted", "Friend request accepted", "The moment they accept", "Their profile"],
  ["pair_request_received", "Pair request", "The moment it is sent", "The request"],
  ["pair_request_accepted", "Pair request accepted", "The moment they accept", "Their profile"],
  ["paired_user_saved_card", "Pair saved a place", instant, "Their profile"],
  ["paired_user_visited", "Pair visited a place", instant, "Their profile"],
  ["friend_going_to_event", "A friend is going", "When a friend is going", "The event"],
  ["birthday_reminder", "Birthday coming up", "Before a birthday, and on the day", "Their profile"],
  ["holiday_reminder", "Holiday tomorrow", "The day before", "Their profile"],
  ["collaboration_invite_received", "Invited to a plan", "The moment they are invited", "The plan"],
  ["collaboration_invite_accepted", "Someone joined a plan", instant, "The plan"],
  ["collaboration_invite_declined", "Someone passed on a plan", instant, "The plan"],
  ["session_card_locked", "Place locked in", instant, "The plan"],
  ["session_plan_scheduled", "Plan has a time", instant, "The plan"],
  ["board_card_matched", "It’s a match", "When everyone likes one place", "The plan"],
  ["plan_cancelled", "Plan is off", instant, "The chat", { moment: "plan_cancelled_or_moved" }],
  ["plan_moved", "Plan has a new time", instant, "The chat", { moment: "plan_cancelled_or_moved" }],
  ["group_join_request", "Someone wants to join a group", "The moment they ask", "The chat", { moment: "group_join_request" }],
  ["calendar_reminder_today", "Plan today", "On the morning", "The plan"],
  ["calendar_reminder_tomorrow", "Plan tomorrow", "The evening before", "The plan"],
  ["visit_feedback_prompt", "How was it?", "After the plan", "The review"],
  ["session_member_joined", "Joined a plan", instant, "The plan"],
  ["session_member_left", "Left a plan", instant, "The plan"],
  ["session_deleted", "Plan removed", instant, "Explore"],
  ["board_card_saved", "Something added to a plan", instant, "The plan"],
  ["board_card_voted", "A vote on a plan", instant, "The plan"],
  ["board_card_rsvp", "An answer on a plan", instant, "The plan"],
  // Mingla
  ["explorer.support_reply", "Mingla replied", "The moment we reply", "The request"],
  ["explorer.support_status_changed", "Their request changed", "When its status changes", "The request"],
  ["explorer.support_product_update", "What they reported is fixed", "When it goes live", "The request"],
  ["onboarding_incomplete", "Finish signing up", "With Come back to Mingla, once a week at most", "Sign-up", {
    moment: "finish_signup_come_back",
  }],
  ["re_engagement re_engagement_3d re_engagement_7d", "Come back to Mingla", "Once a week at most", "Explore", {
    moment: "finish_signup_come_back",
    time: { zone: "Africa/Lagos", original: "11:00", options: ["11:00", "17:00", "19:00"] },
  }],
  ["trial_ending", "Trial ends tomorrow", "The day before, with Come back to Mingla", "Mingla+"],
  ["weekly_digest", "Your week on Mingla", "Once a week, with Come back to Mingla", "Explore"],
  ["referral_credited", "Free month earned", "When a friend joins", "Referrals"],
  ["explorer_save_nudge", "Still thinking about it?", "After they save something", "The place", { fixed: FIXED.nudge }],
  ["discover_city_plans_live", "New plans in their city", "When a city they asked for has plans", "Discover", { languages: MANY_LANGUAGES }],
]).concat(
  group("Messages", [
    ["direct_message_received message", "New message", "The moment it is sent", "The chat", { fixed: FIXED.person }],
    ["direct_card_message", "Shared card", "The moment it is sent", "The chat", { fixed: FIXED.person }],
    ["board_message_received", "Message in a plan", "The moment it is sent", "The chat", { fixed: FIXED.person }],
    ["board_message_mention mention", "Mentioned in a chat", "The moment it is sent", "The chat", { fixed: FIXED.person }],
    ["board_card_message", "Comment on a card", "The moment it is sent", "The card", { fixed: FIXED.person }],
    ["explorer.brand_enquiry_reply", "A host replied", "The moment they reply", "The chat", { fixed: FIXED.person }],
  ]),
  group("Growth", [
    ["offering_invitation", "Invited to an event", "When a host invites them", "The event", { fixed: FIXED.host }],
    ["brand_offering_invite", "A host’s invite", "When a host sends it", "The event", { fixed: FIXED.host }],
    ["brand_campaign_push", "A host’s campaign", "When a host sends it", "The host", { fixed: FIXED.host }],
  ]),
  // #5022
  group("Growth", [
    ["loyalty_stamp_added", "Loyalty stamp added", "When a visit is counted", "Their loyalty card"],
    ["loyalty_points_added", "Loyalty points added", "When a visit or payment is counted", "Their loyalty card"],
    ["loyalty_reward_ready", "Loyalty reward ready", instant, "Their loyalty card"],
    ["loyalty_reward_ending", "Loyalty reward ends soon", "Up to 7 days before", "Their loyalty card"],
    ["loyalty_cant_give", "Loyalty reward back on the card", "When staff couldn’t give it", "Their loyalty card"],
    ["loyalty_request_answered", "Missing stamp answered", "When the host answers", "Their loyalty card"],
    ["loyalty_points_taken_back", "Loyalty reward taken back", "When a refund takes its points", "Their loyalty card"],
    ["loyalty_deal_worse", "Loyalty deal changing", "When the host saves the change", "Their loyalty card"],
    ["loyalty_deal_worse_soon", "Loyalty deal changes soon", "7 days before", "Their loyalty card"],
    ["loyalty_closing", "Loyalty program ending", "When the host closes it", "Their loyalty card"],
    ["loyalty_closing_30_days", "Loyalty program ends in 30 days", "30 days before", "Their loyalty card"],
    ["loyalty_closing_7_days", "Loyalty program ends in 7 days", "7 days before", "Their loyalty card"],
    ["loyalty_closing_cancelled", "Loyalty program carries on", "When the host keeps it after all", "Their loyalty card"],
    ["loyalty_quiet_warning", "Loyalty card ends soon", "A month before 12 months without a visit", "Their loyalty card"],
    ["loyalty_paused", "Loyalty card paused", "When Mingla pauses the host", "Their loyalty card"],
    ["loyalty_host_left", "A host with a loyalty card left", instant, "Their loyalty card"],
  ], { fixed: FIXED.loyalty }),
  group("Growth", [
    ["creator.gig.offer", "New gig offer", instant, "The gig"],
    ["creator.gig.offer_expiring", "Gig offer ends soon", "Before it ends", "The gig"],
    ["creator.gig.offer_cancelled", "Gig offer withdrawn", instant, "The gig"],
    ["creator.gig.counter_answered", "Host answered a change", instant, "The gig"],
    ["creator.gig.cancelled", "Gig cancelled", instant, "The gig"],
    ["creator.gig.dispute", "Problem with a gig", instant, "The gig"],
    ["creator.gig.fix_requested", "Gig needs a change", instant, "The gig"],
    ["creator.gig.script_locked", "Script agreed", instant, "The gig"],
    ["creator.gig.shoot_confirmed", "Shoot confirmed", instant, "The gig"],
    ["creator.gig.video_approved", "Video approved", instant, "The gig"],
    ["creator.gig.post_reminder", "Post due", "Before it is due", "The gig"],
    ["creator.gig.post_missed", "Post missed", "When it was due", "The gig"],
    ["creator.gig.posts_failed", "Posts need a change", instant, "The gig"],
    ["creator.gig.match", "A gig that suits them", "When a gig fits", "The gig"],
    ["creator.gig.rate", "Rate a gig", "When the gig ends", "The gig"],
    ["creator.verify.state", "Creator check updated", instant, "The Creator page"],
    ["creator.referral.sale", "Sale from a referral", instant, "Earnings"],
    ["creator.referral.tier_up", "New referral level", instant, "Earnings"],
    ["creator.referral.invite", "Invited to earn with a host", "When a host invites them", "Earnings", { fixed: FIXED.unsent }],
    ["creator.referral.reversed", "Earning taken back", instant, "Earnings"],
    ["consumer.referral.claim", "Reward to claim", instant, "Earnings"],
    ["consumer.referral.earned", "Earned from a referral", instant, "Earnings"],
    ["consumer.referral.voucher", "Voucher to claim", instant, "Earnings"],
    ["consumer.local.application_update", "Local application updated", instant, "The Local page"],
    ["consumer.local.changes_requested", "Local’s pick needs a change", instant, "The Local page"],
    ["consumer.local.pick_open", "Time to choose a pick", "When picks open", "The Local page"],
    ["consumer.local.pick_reminder", "Reminder to choose a pick", "Before picks close", "The Local page"],
    ["consumer.local.submit_reminder", "Local’s post due", "Before it is due", "The Local page"],
    ["consumer.local.published", "Local’s pick is live", instant, "The review"],
  ]),
  group("Money", [
    ["creator.gig.released", "Creator paid for a gig", "When the money is sent", "The gig"],
    ["creator.referral.paid", "Creator paid for referrals", "When the money is sent", "Earnings"],
    ["creator.referral.payout_failed", "Creator’s payout failed", instant, "Earnings"],
    ["consumer.referral.paid", "Referrer paid", "When the money is sent", "Earnings"],
    ["consumer.referral.payout_account_needed", "Referrer needs payout details", "When a payout has nowhere to go", "Earnings"],
    ["consumer.local.paid", "Local paid", "When the money is sent", "The Local page"],
  ], ALWAYS),
);
