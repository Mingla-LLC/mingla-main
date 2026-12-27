-- issue #4931: the words of the alerts the database starts itself, before and after they moved into
-- push_alerts (20290325014931, 20290325024931). The list below was recorded by running each function's
-- own old expression on these details. The rows the functions really queue are checked by
-- issue_4931_host_moments, issue_4931_guest_moments and issue_4931_chat_moments.
-- Run after the full chain on PostgreSQL 17, as supabase_admin.
-- FAILS-ON-REVERT: a changed original word fails W-1; a function with its own sentence again fails W-4.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '60s';
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;

CREATE TEMP TABLE said (kind text, outcome text, details jsonb, title text, body text);
INSERT INTO said VALUES
  ('business.booking_cancelled_by_guest', 'private_hire', '{"part of": "", "at venue": "", "reference": "STY-1042"}', 'Private hire cancelled', 'The guest cancelled booking STY-1042.'),
  ('business.booking_cancelled_by_guest', 'stay', '{"part of": "part of", "at venue": "at Lantern Room", "reference": "STY-1042"}', 'Stay cancelled', 'The guest cancelled part of booking STY-1042 at Lantern Room.'),
  ('business.campaign_failed', 'all', E'{"campaign": "\\"Detty\\""}', 'Your campaign didn''t send', '"Detty" couldn''t be sent. Open it to see why.'),
  ('business.campaign_finished', 'count', E'{"campaign": "\\"Detty\\"", "messages": "1 message"}', 'Your campaign finished', '"Detty" went out: 1 message.'),
  ('business.campaign_finished', 'count', E'{"campaign": "\\"Detty\\"", "messages": "412 messages"}', 'Your campaign finished', '"Detty" went out: 412 messages.'),
  ('business.campaign_finished', 'plain', E'{"campaign": "\\"Detty\\"", "messages": "0 messages"}', 'Your campaign finished', '"Detty" has finished sending.'),
  ('business.campaign_paused', 'paused', E'{"campaign": "\\"Detty\\""}', 'Your campaign is paused', '"Detty" is waiting while email from your brand is checked.'),
  ('business.campaign_paused', 'stopped', E'{"campaign": "\\"Detty\\""}', 'Your campaign was stopped', '"Detty" was stopped before it finished sending.'),
  ('business.daily_count', 'all', '{"brand": "Harmattan Club", "counts": "4 new followers, 2 form answers and 1 waitlist sign-up"}', 'New at Harmattan Club', '4 new followers, 2 form answers and 1 waitlist sign-up in the last day.'),
  ('business.dispute_due_soon', 'all', '{"time": "Mon 28 Dec, 5:00 PM", "amount": "₦25,000"}', 'Dispute reply due soon', 'Send us your proof for the ₦25,000 payment before Mon 28 Dec, 5:00 PM, or the money may go back to the buyer.'),
  ('business.dispute_lost', 'all', '{"amount": "₦25,000"}', 'You lost a dispute', 'The ₦25,000 payment goes back to the buyer.'),
  ('business.dispute_won', 'all', '{"amount": "₦25,000"}', 'You won a dispute', 'The ₦25,000 payment was decided in your favour.'),
  ('business.door_duty', 'all', '{"doors": "8:00 PM", "event": "Lantern Night", "today or tonight": "tonight"}', 'You''re on the door tonight', 'Lantern Night. Doors at 8:00 PM.'),
  ('business.event_day', 'none', '{"doors": "2:00 PM", "event": "Lantern Night", "tickets": "0 tickets", "today or tonight": "today"}', 'Lantern Night is today', 'Doors at 2:00 PM. No tickets sold yet.'),
  ('business.event_day', 'rsvp', '{"doors": "8:00 PM", "event": "Lantern Night", "people": "72 people", "today or tonight": "tonight"}', 'Lantern Night is tonight', 'Doors at 8:00 PM. 72 people going.'),
  ('business.event_day', 'tickets', '{"doors": "8:00 PM", "event": "Lantern Night", "tickets": "1 ticket", "today or tonight": "tonight"}', 'Lantern Night is tonight', 'Doors at 8:00 PM. 1 ticket sold.'),
  ('business.event_removed', 'cancelled', '{"event": "Lantern Night", "reason": ""}', 'Mingla cancelled your event', 'Lantern Night'),
  ('business.event_removed', 'cancelled_reason', '{"event": "Lantern Night", "reason": "a double booking"}', 'Mingla cancelled your event', 'Lantern Night. Reason: a double booking'),
  ('business.event_removed', 'removed', '{"event": "Your event", "reason": ""}', 'Mingla removed your event', 'Your event'),
  ('business.event_removed', 'removed_reason', '{"event": "Lantern Night", "reason": "a double booking"}', 'Mingla removed your event', 'Lantern Night. Reason: a double booking'),
  ('business.invite_declined', 'all', '{"name": "Ada Obi", "brand": "Harmattan Club"}', 'Invite declined', 'Ada Obi declined your invite to join Harmattan Club.'),
  ('business.morning_after', 'came', '{"came": "61", "event": "Lantern Night", "sales": "₦1,250,000", "guests": "72 guests", "payout due": "Payout due from Mon 28 Dec."}', 'How Lantern Night went', '61 of 72 guests checked in.'),
  ('business.morning_after', 'none', '{"came": "0", "event": "Lantern Night", "guests": "1 guest", "payout due": ""}', 'How Lantern Night went', '1 guest expected, no check-ins recorded.'),
  ('business.morning_after', 'sales_came', '{"came": "61", "event": "Lantern Night", "sales": "₦1,250,000", "guests": "72 guests", "payout due": "Payout due from Mon 28 Dec."}', 'How Lantern Night went', '₦1,250,000 in sales. 61 of 72 guests checked in. Payout due from Mon 28 Dec.'),
  ('business.morning_after', 'sales_none', '{"came": "0", "event": "Lantern Night", "sales": "₦1,250,000", "guests": "72 guests", "payout due": ""}', 'How Lantern Night went', '₦1,250,000 in sales. 72 guests expected, no check-ins recorded.'),
  ('business.private_hire_request', 'group_package', '{"venue intro": "A", "on a booking": ""}', 'Group booking request', 'A guest is waiting for your answer.'),
  ('business.private_hire_request', 'other', '{"venue intro": "Lantern Room: a", "on a booking": ""}', 'Booking request', 'Lantern Room: a guest is waiting for your answer.'),
  ('business.private_hire_request', 'private_hire', '{"venue intro": "Lantern Room: a", "on a booking": "on a ₦250,000 booking"}', 'Private hire request', 'Lantern Room: a guest is waiting for your answer on a ₦250,000 booking.'),
  ('business.refund_stuck', 'failed', '{"amount": "₦25,000", "event intro": "A"}', 'A refund is stuck', 'A ₦25,000 refund didn''t go through. Mingla support needs to look at it.'),
  ('business.refund_stuck', 'needs_attention', '{"amount": "₦25,000", "event intro": "Lantern Night: a"}', 'A refund is stuck', 'Lantern Night: a ₦25,000 refund can''t finish until someone acts on it.'),
  ('business.role_changed', 'all', '{"role": "an event manager", "brand": "Harmattan Club"}', 'Your role changed', 'You''re now an event manager at Harmattan Club.'),
  ('business.role_removed', 'all', '{"role": "an event manager", "brand": "Harmattan Club"}', 'You''re no longer on the team', 'You were removed from Harmattan Club.'),
  ('business.table_booked', 'all', '{"time": "Sat 26 Dec, 7:00 PM", "guest": "A guest", "people": "2", "at venue": ""}', 'Table booked', 'A guest, party of 2. Sat 26 Dec, 7:00 PM.'),
  ('business.table_cancelled', 'all', '{"time": "Sat 26 Dec, 7:00 PM", "guest": "Ada", "people": "4", "at venue": "at Lantern Room"}', 'Table cancelled', 'Ada, party of 4. Sat 26 Dec, 7:00 PM at Lantern Room.'),
  ('business.table_requested', 'all', '{"time": "Sat 26 Dec, 7:00 PM", "guest": "Ada", "people": "4", "at venue": "at Lantern Room"}', 'Table requested', 'Ada, party of 4. Sat 26 Dec, 7:00 PM at Lantern Room.'),
  ('buyer_event_updated', 'push', '{"event": "Lantern Night"}', 'Lantern Night has changed', 'The host updated the details. Check the date, time and place before you go.'),
  ('buyer_order_cancelled', 'trip', '{"event": "Obudu weekend"}', 'Your trip booking was cancelled', 'The host cancelled your booking for Obudu weekend. Open it to see what happens next.'),
  ('buyer_refund_issued', 'bank', '{"event": "Lantern Night", "amount": "₦25,000"}', 'Your refund is on its way', '₦25,000 for Lantern Night is going back to the way you paid. Banks can take a few days.'),
  ('calendar_reminder_today', 'friends', '{"plan": "Dinner", "at time": "at 7:00 PM"}', 'Today: Dinner', 'It''s on today at 7:00 PM. Have a good one.'),
  ('calendar_reminder_tomorrow', 'friends', '{"plan": "Dinner", "at time": "at 7:00 PM"}', 'Tomorrow: Dinner', 'Dinner is tomorrow at 7:00 PM.'),
  ('event_reminder_guest', 'soon', '{"when": "Sat 26 Dec, 7:00 PM", "event": "Lantern Night"}', 'Lantern Night starts soon', 'It starts Sat 26 Dec, 7:00 PM. Your pass is in Mingla.'),
  ('event_reminder_guest', 'tomorrow', '{"when": "Sat 26 Dec, 7:00 PM", "event": "Lantern Night"}', 'Lantern Night is coming up', 'It starts Sat 26 Dec, 7:00 PM. Your pass is in Mingla.'),
  ('followed_brand_event', 'all', '{"host": "Harmattan Club", "event": "Lantern Night"}', 'New from Harmattan Club', 'Lantern Night'),
  ('group_join_request', 'all', '{"name": "Ada", "group": "the group"}', 'Ada wants to join', 'Open the group to answer.'),
  ('installment_payment_failed', 'all', '{"event": "Lantern Night"}', 'Your payment didn''t go through', 'We couldn''t take your payment for Lantern Night. Open your booking to sort it out.'),
  ('onboarding_incomplete', 'all', '{}', 'You''re almost there', 'Finish setting up and start finding things to do.'),
  ('payee.payout_account_needs_attention', 'failed', '{"amount": "₦25,000"}', 'Your payout didn''t arrive', '₦25,000 couldn''t be sent. The money is still yours. Check your payout details.'),
  ('plan_cancelled', 'named', '{"name": "Ada", "plan": "Dinner"}', 'Dinner is off', 'Ada cancelled the plan.'),
  ('plan_cancelled', 'plain', '{"plan": "Dinner"}', 'Dinner is off', 'The plan was cancelled.'),
  ('plan_moved', 'named', '{"name": "Ada", "plan": "Dinner", "time": "Sat 26 Dec, 7:00 PM"}', 'New time for Dinner', 'Ada moved it to Sat 26 Dec, 7:00 PM.'),
  ('plan_moved', 'plain', '{"plan": "Dinner", "time": "Sat 26 Dec, 7:00 PM"}', 'New time for Dinner', 'It is now Sat 26 Dec, 7:00 PM.'),
  ('re_engagement', 'all', '{}', 'See what''s on near you', 'New places and events are waiting on Mingla.'),
  ('stay_check_in_tomorrow', 'all', '{"date": "Sat 26 Dec", "venue": "Lantern Room"}', 'Check-in is tomorrow', 'Your stay at Lantern Room starts Sat 26 Dec.'),
  ('stay_request_expired', 'no_reply', '{"venue": "Lantern Room"}', 'Your stay request ran out', 'Lantern Room didn''t reply in time. You can ask again or pick other dates.'),
  ('stay_request_expired', 'unpaid', '{"venue": "Lantern Room"}', 'Your stay request ran out', 'Your stay at Lantern Room wasn''t paid for in time, so the hold ended. You can ask again.'),
  ('ticket_claimed_by_friend', 'all', '{"name": "Ada", "event": "Lantern Night"}', 'Ada has your ticket', 'The ticket you sent for Lantern Night is in their Mingla account.'),
  ('ticket_from_friend', 'all', '{"name": "Ada", "event": "Lantern Night"}', 'Ada sent you a ticket', 'Lantern Night. Open Mingla to add it to your tickets.'),
  ('venue_order_cancelled', 'all', '{"venue": "Lantern Room"}', 'Your order was cancelled', 'Lantern Room cancelled your order. Ask the team there if you need a hand.'),
  ('venue_order_ready', 'code', '{"code": "4821", "venue": "Lantern Room"}', 'Your order is ready', 'Lantern Room has your order ready. Pickup code 4821.'),
  ('venue_order_ready', 'plain', '{"venue": "Lantern Room"}', 'Your order is ready', 'Lantern Room has your order ready.'),
  ('visit_feedback_prompt', 'friends', '{"plan": "Dinner", "at time": "at 7:00 PM"}', 'How was Dinner?', 'Leave a quick review. It helps us find you better plans.'),
  ('waitlist_spot_open', 'all', '{"event": "Lantern Night"}', 'A spot opened for Lantern Night', 'We''re holding it for you for 24 hours. Get your ticket before it goes.');

DO $w$
DECLARE r record; v jsonb;
BEGIN
  FOR r IN SELECT * FROM said LOOP
    v := public.push_say_v1(r.kind, r.outcome, r.details);
    PERFORM pg_temp.ok(v = jsonb_build_object('title', r.title, 'body', r.body), format('W-1 %s %s: %s', r.kind, r.outcome, v));
  END LOOP;
END $w$;

-- The same rules as fill() in _shared/push/alerts.ts, on the same examples.
SELECT pg_temp.ok(private.push_fill_v1(t, d::jsonb) IS NOT DISTINCT FROM w, 'W-2 ' || d) FROM (VALUES
  ('You''re in {for event}. Doors {time}.', '{"for event": "for Sundown", "time": "8 PM"}', 'You''re in for Sundown. Doors 8 PM.'),
  ('You''re in {for event}. Doors {time}.', '{"for event": "", "time": "8 PM"}', 'You''re in. Doors 8 PM.'),
  ('You''re in {for event}. Doors {time}.', '{"time": "8 PM"}', NULL),
  ('{name} said', '{"name": "{time} $& \\1"}', '{time} $& \1 said'),
  (E'{event}\n\n{date}\n\n{place}\n\nHosted by {host}', '{"event": "A", "date": "", "place": "", "host": "B"}', E'A\n\nHosted by B')) v(t, d, w);
DO $w$
BEGIN
  PERFORM public.push_say_v1('ticket_from_friend', 'all', '{"name": "Ada"}');
  RAISE EXCEPTION 'FAILED: W-3 a missing detail was sent';
EXCEPTION WHEN invalid_parameter_value THEN
  RAISE NOTICE 'ok W-3 a missing detail stops the message';
END $w$;

-- Only the two that pass on a notification someone else already worded may skip the words table.
SELECT pg_temp.ok((SELECT array_agg(proname::text ORDER BY proname) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
    AND prosrc ~ '(host_moment_tell_v1|guest_moment_enqueue_v1)\s*\(')
  = ARRAY['guest_moment_inbox_row', 'guest_moment_say_v1', 'host_moment_listing_v1', 'host_moment_say_v1'], 'W-4 every other alert names its outcome');
ROLLBACK;
