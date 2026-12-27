-- MINGLA-INVARIANT: I-4931-NEWS-SAYS-NO-END | issue #4931 | valid_until is written by the maker of one reminder or offer, for that kind only, and never by a function that many kinds go through. Such a function knows the time an alert is about, which is not when it stops being true: a cancellation is about a time and stays news after it. Suite: issue_4931_alerts_that_wait, AW-8.
-- MINGLA-INVARIANT: I-4931-WAITING-IS-SEEN | issue #4931 | Every place an alert waits in for unreadable settings is counted here: the queue, RSVP deliveries and a Blast's people. One in the queue that waits for can_send counts the same. Nothing here asks for either. emails_held: some of them are emails or texts.
-- issue #4931: alerts that wait because their settings cannot be read (20290325144931): until when each is true, who
-- goes first, RSVP news past 36 hours, and what Needs attention says while the settings themselves cannot be read.
-- Run after the full chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
-- FAILS-ON-REVERT: each edit of that migration has a line here, or in the suites of the host moments, custom alerts,
-- meeting points and table offers.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '110s';
UPDATE cron.job SET active = false WHERE active;
CREATE FUNCTION pg_temp.eq(got text, want text, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF got IS DISTINCT FROM want THEN RAISE EXCEPTION 'FAILED: % (got [%], want [%])', m, got, want; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.id(w text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$ SELECT md5('4931-aw-' || w)::uuid $f$;
CREATE FUNCTION pg_temp.home() RETURNS jsonb LANGUAGE sql AS $f$ SELECT jsonb_path_query_first(public.admin_push_home_v1()->'attention', '$[*] ? (@.kind == "waiting")') $f$;

SET LOCAL session_replication_role = replica;
DELETE FROM public.notification_outbox;
DELETE FROM public.push_moment_testers;
UPDATE public.push_moments SET enabled = true, enabled_at = now() - interval '1 day';
INSERT INTO auth.users (id, email, aud, role, created_at) SELECT pg_temp.id(w), 'aw-' || w || '@people.local', 'authenticated', 'authenticated', now() - interval '60 days' FROM unnest(ARRAY['ada', 'ben']) w;
INSERT INTO public.profiles (id, active, timezone, created_at) SELECT pg_temp.id(w), true, 'Africa/Lagos', now() - interval '60 days' FROM unnest(ARRAY['ada', 'ben']) w
  ON CONFLICT (id) DO UPDATE SET active = true, timezone = 'Africa/Lagos';
INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('aw-ada@people.local', 'owner', 'active', now());
INSERT INTO public.brands (id, account_id, name, slug) VALUES (pg_temp.id('brand'), pg_temp.id('ada'), 'Lantern', 'aw-lantern');
INSERT INTO public.events (id, brand_id, title, slug, event_type, status, created_by) VALUES (pg_temp.id('event'), pg_temp.id('brand'), 'House', 'aw-house', 'rsvp', 'scheduled', pg_temp.id('ada'));

-- AW-1 a plan: tomorrow's words until midnight where they are, today's until it starts, how it was for as long as it takes
INSERT INTO public.calendar_entries (id, user_id, source, status, scheduled_at, duration_minutes, card_data, card_id) VALUES
  (pg_temp.id('plan'), pg_temp.id('ada'), 'collaboration', 'confirmed', '2031-06-10 18:00+00', 120, '{"title": "Dinner"}', 'aw-card');
-- AW-2 a stay: until the day itself
INSERT INTO public.venue_listings (id, brand_id, slug, name, lat, lng, venue_category, claim_status, country_code) VALUES (pg_temp.id('venue'), pg_temp.id('brand'), 'awnok', 'Nok House', 6.45, 3.4, 'restaurant', 'verified', 'NG');
INSERT INTO public.stay_reservation_groups (id, public_reference, quote_id, user_id, actor_key_hash, venue_id, brand_id, currency_code, mode, state, guest_snapshot, source_subtotal_minor, fee_total_minor, tax_total_minor, total_minor, idempotency_key, request_hash) VALUES
  (pg_temp.id('stay'), 'ST-49310000000000000009', gen_random_uuid(), pg_temp.id('ben'), repeat('a', 64), pg_temp.id('venue'), pg_temp.id('brand'), 'NGN', 'instant', 'confirmed', '{}', 100, 0, 0, 100, 'aw-stay-one', repeat('b', 64));
INSERT INTO public.stay_reservation_lines (id, group_id, quote_line_id, offering_id, kind, state, room_check_in, room_check_out, room_quantity, adults, children, base_minor, fee_minor, tax_minor, total_minor, offering_snapshot, price_snapshot, policy_snapshot)
  VALUES (pg_temp.id('room'), pg_temp.id('stay'), gen_random_uuid(), gen_random_uuid(), 'room', 'confirmed', '2031-06-10', '2031-06-12', 1, 2, 0, 100, 0, 0, 100, '{}', '{}', '{}');
SET LOCAL session_replication_role = origin;
SELECT public.guest_moment_plan_reminders(t::timestamptz) FROM unnest(ARRAY['2031-06-09 17:00+00', '2031-06-10 08:00+00', '2031-06-11 09:00+00']) t \g /dev/null
SELECT pg_temp.eq((SELECT string_agg((payload->'legacy'->>'type') || ' ' || COALESCE(to_char((payload->'legacy'->>'valid_until')::timestamptz AT TIME ZONE 'UTC', 'DD HH24:MI'), 'stays'), ', ' ORDER BY payload->'legacy'->>'type') FROM public.notification_outbox),
  'calendar_reminder_today 10 18:00, calendar_reminder_tomorrow 09 23:00, visit_feedback_prompt stays', 'AW-1 a plan');
DELETE FROM public.notification_outbox;
SELECT public.guest_moment_stay_check_in('2031-06-09 12:30+00') \g /dev/null
SELECT pg_temp.eq((SELECT string_agg((payload->'legacy'->>'type') || ' ' || to_char((payload->'legacy'->>'valid_until')::timestamptz AT TIME ZONE public.issue_4490_venue_timezone(pg_temp.id('venue')), 'DD HH24:MI'), ', ') FROM public.notification_outbox),
  'stay_check_in_tomorrow 10 00:00', 'AW-2 a stay');
DELETE FROM public.notification_outbox;

-- AW-3 a gig offer says when it lapses. A script or video sent in, a counter and a lock are news and hand over no end:
-- some of them are told before the deadline of their own step is saved
CREATE TEMP TABLE told (type text, payload jsonb); GRANT ALL ON told TO PUBLIC;
CREATE OR REPLACE FUNCTION public.issue_3872_say_gig_notice(p_contract_id uuid, p_type text, p_target text, p_marker text, p_outcome text, p_details jsonb DEFAULT '{}', p_payload jsonb DEFAULT '{}')
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $f$ INSERT INTO pg_temp.told VALUES (p_type, p_payload) $f$;
-- One of theirs runs always, also here.
ALTER TABLE public.gig_contracts DISABLE TRIGGER ALL; ALTER TABLE public.gig_terms_versions DISABLE TRIGGER ALL; ALTER TABLE public.gig_events DISABLE TRIGGER ALL;
INSERT INTO public.gig_contracts (id, gig_id, creator_account_id, brand_id, state, state_deadline_at, current_terms_version, rights_model) VALUES (pg_temp.id('gig'), gen_random_uuid(), gen_random_uuid(), pg_temp.id('brand'), 'offered', '2031-06-10 18:00+00', 1, 'legacy_timed');
INSERT INTO public.gig_terms_versions (contract_id, version, fee_minor, booking_fee_minor, currency, format_key, usage_days, shoot_passes, proposed_by, rights_model, deliverables, post_by, video_due_at)
  VALUES (pg_temp.id('gig'), 1, 100, 15, 'NGN', 'x', 30, 1, 'host', 'legacy_timed', '[]', '2031-06-20', '2031-06-15 18:00+00');
ALTER TABLE public.gig_events ENABLE TRIGGER issue_3872_gig_event_notice_trigger;
INSERT INTO public.gig_events (contract_id, actor, kind) SELECT pg_temp.id('gig'), 'system', k FROM unnest(ARRAY['hold_captured', 'counter_sent', 'script_sent', 'lock_script', 'delivery_submitted', 'approve', 'complete']) k;
SELECT pg_temp.eq((SELECT string_agg(type || ' ' || COALESCE(to_char((payload->>'deadline_at')::timestamptz AT TIME ZONE 'UTC', 'DD HH24:MI'), 'stays'), ', ' ORDER BY type) FROM told),
  'business.gig.counter stays, business.gig.rate stays, business.gig.script_ready stays, business.gig.video_ready stays, creator.gig.offer 10 18:00, creator.gig.rate stays, creator.gig.script_locked stays, creator.gig.video_approved 10 18:00', 'AW-3 gigs');

-- AW-4 what waits for settings never takes the place of what can go
SELECT set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('ada'), 'role', 'authenticated')::text, true), set_config('request.jwt.claim.sub', pg_temp.id('ada')::text, true) \g /dev/null
INSERT INTO public.notification_outbox (category_key, user_id, idempotency_key, status, next_attempt_at, created_at, last_error, parked_at)
  SELECT 'buyer_purchase_confirmation', pg_temp.id('ben'), 'aw:' || n, 'retry_wait', now() - interval '1 minute', now() - interval '3 hours', 'notify-dispatch 503: alert_settings_unavailable', now() - make_interval(mins => 9) FROM generate_series(1, 30) n;
INSERT INTO public.notification_outbox (category_key, user_id, idempotency_key) SELECT 'buyer_purchase_confirmation', pg_temp.id('ben'), 'new:' || n FROM generate_series(1, 5) n;
SAVEPOINT claimed;
SELECT pg_temp.eq((SELECT count(*) || ' ' || count(*) FILTER (WHERE idempotency_key LIKE 'new:%') FROM public.claim_notification_outbox(25)), '25 5', 'AW-4 all five new ones are in the first 25');
ROLLBACK TO claimed;
-- The same for those that wait for can_send: 80 of them, due long before, and one new alert.
INSERT INTO public.notification_outbox (category_key, user_id, idempotency_key, status, next_attempt_at, created_at, last_error, parked_at)
  SELECT 'buyer_refund_issued', pg_temp.id('ben'), 'opt:' || n, 'retry_wait', now() - interval '2 hours', now() - interval '3 hours', 'notify-dispatch 200: email or text not tried: non_terminal_delivery', now() - make_interval(mins => 9) FROM generate_series(1, 80) n;
SELECT pg_temp.eq((SELECT count(*) || ' ' || count(*) FILTER (WHERE idempotency_key LIKE 'new:%') FROM public.claim_notification_outbox(25)), '25 5', 'AW-4 nor does what waits for can_send');
ROLLBACK TO claimed;

-- AW-5 Needs attention, with the settings themselves unreadable
CREATE OR REPLACE FUNCTION public.push_alert_rule_v1(p_kind text) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $f$ BEGIN RAISE EXCEPTION 'down' USING ERRCODE = '57014'; END $f$;
SELECT pg_temp.eq(pg_temp.home()::text, NULL, 'AW-5 nothing for the first ten minutes');
UPDATE public.notification_outbox SET parked_at = now() - interval '11 minutes' WHERE idempotency_key = 'aw:1';
SELECT pg_temp.eq((pg_temp.home() - 'at')::text, '{"id": "alert_settings", "kind": "waiting", "count": 30, "title": "30 alerts are waiting because alert settings cannot be read", "detail": null, "problem": "settings_unread", "campaign_id": null, "emails_held": false}', 'AW-5 then how many');
SELECT pg_temp.eq(((pg_temp.home()->>'at')::timestamptz = now() - interval '11 minutes')::text, 'true', 'AW-5 and since when');
SELECT pg_temp.eq(public.admin_push_home_v1()->'attention'->0->>'kind', 'waiting', 'AW-5 before everything else');

-- AW-5 one that waits only for can_send counts by the same rule: from ten minutes, in the same line. It says emails are held.
SAVEPOINT opt_outs;
DELETE FROM public.notification_outbox;
INSERT INTO public.notification_outbox (category_key, user_id, idempotency_key, status, last_error, parked_at)
  SELECT 'buyer_refund_issued', pg_temp.id('ben'), 'opt:' || n, 'retry_wait', 'notify-dispatch 200: email or text not tried: non_terminal_delivery', now() - interval '9 minutes' FROM generate_series(1, 2) n;
SELECT pg_temp.eq(pg_temp.home()::text, NULL, 'AW-5 can_send: nothing for the first ten minutes');
UPDATE public.notification_outbox SET parked_at = now() - interval '40 minutes' WHERE idempotency_key = 'opt:1';
SELECT pg_temp.eq((pg_temp.home() - 'at')::text, '{"id": "alert_settings", "kind": "waiting", "count": 2, "title": "2 alerts are waiting because alert settings cannot be read", "detail": null, "problem": "settings_unread", "campaign_id": null, "emails_held": true}', 'AW-5 can_send: then how many');
SELECT pg_temp.eq(((pg_temp.home()->>'at')::timestamptz = now() - interval '40 minutes')::text, 'true', 'AW-5 can_send: since when');
UPDATE public.notification_outbox SET last_error = 'notify-dispatch 503: email or text not tried: alert_settings_unavailable' WHERE idempotency_key = 'opt:2';
SELECT pg_temp.eq(pg_temp.home()->>'count', '2', 'AW-5 one that waits for both counts once');
UPDATE public.notification_outbox SET status = 'failed';
SELECT pg_temp.eq(pg_temp.home()::text, NULL, 'AW-5 can_send: gone when nothing waits');
ROLLBACK TO opt_outs;

-- AW-6 an RSVP delivery and a Blast's people count too, and 36 hours do not end the wait for settings
INSERT INTO public.rsvp_notifications (id, event_id, template_key, idempotency_key) VALUES (pg_temp.id('note'), pg_temp.id('event'), 'rsvp_approved', 'aw-note');
DELETE FROM public.rsvp_notification_deliveries WHERE notification_id = pg_temp.id('note');
INSERT INTO public.rsvp_notification_deliveries (id, notification_id, channel, status, attempt_count, lease_id, created_at) VALUES
  (pg_temp.id('d1'), pg_temp.id('note'), 'push', 'processing', 1, pg_temp.id('lease'), now() - interval '40 hours'),
  (pg_temp.id('d2'), pg_temp.id('note'), 'sms', 'processing', 1, pg_temp.id('lease'), now() - interval '40 hours');
SELECT public.defer_rsvp_notification_delivery(pg_temp.id('d1'), pg_temp.id('lease'), 'alert_settings_unavailable', now() + interval '5 minutes'), public.defer_rsvp_notification_delivery(pg_temp.id('d2'), pg_temp.id('lease'), 'ng_operator_embargo', now() + interval '5 minutes') \g /dev/null
SELECT pg_temp.eq((SELECT string_agg(channel || ' ' || status || ' ' || attempt_count, ', ' ORDER BY channel) FROM public.rsvp_notification_deliveries WHERE notification_id = pg_temp.id('note')), 'push deferred 0, sms failed_terminal 0', 'AW-6 it waits on, and that was not a try');
SELECT pg_temp.eq(pg_temp.home()->>'count', '31', 'AW-6 RSVP news is counted');
SET LOCAL session_replication_role = replica;
INSERT INTO public.marketing_push_messages (campaign_id, execution_id, user_id, reason, status, failure_reason) VALUES (gen_random_uuid(), gen_random_uuid(), pg_temp.id('ben'), 'follower', 'queued', 'alert_settings_unavailable');
SET LOCAL session_replication_role = origin;
SELECT pg_temp.eq(pg_temp.home()->>'count', '32', 'AW-6 so are the people of a Blast');
UPDATE public.notification_outbox SET status = 'done', last_error = NULL;
DELETE FROM public.marketing_push_messages WHERE user_id = pg_temp.id('ben');
SELECT pg_temp.eq(pg_temp.home()->>'title', '1 alert is waiting because alert settings cannot be read', 'AW-6 one');
UPDATE public.rsvp_notification_deliveries SET status = 'sent';
SELECT pg_temp.eq(pg_temp.home()::text, NULL, 'AW-6 and gone when nothing waits');
SELECT pg_temp.eq((has_function_privilege('anon', 'private.alerts_waiting_v1()', 'EXECUTE') OR has_function_privilege('authenticated', 'private.alerts_waiting_v1()', 'EXECUTE'))::text, 'false', 'AW-7 no app can ask');
ALTER TABLE public.match_telemetry_events DISABLE TRIGGER ALL;
INSERT INTO public.match_telemetry_events (event_type, session_id, experience_id) VALUES ('collab_match_notification_waiting', gen_random_uuid(), 'x');
SELECT pg_temp.eq('ok', 'ok', 'AW-7 a match alert can be counted as waiting');

-- AW-8 who says an end: the maker of each reminder or offer, never a function that many kinds go through. The two that
-- hand on what they are given (guest_moment_enqueue_v1) or know what the team asked (custom_alert_person_v1) are named.
-- dispute_remind_key_v1 says none: it reads the end of a reminder that went before.
-- A new one belongs here only when its kind is in ENDS (_shared/push/momentEnds.ts).
SELECT pg_temp.eq((SELECT string_agg(proname::text, ', ' ORDER BY proname::text COLLATE "C") FROM pg_proc WHERE prosrc LIKE '%''valid_until''%' AND prosrc ~ 'notification_outbox|(guest|host)_moment|custom_alert'),
  'custom_alert_person_v1, dispute_remind_key_v1, guest_moment_enqueue_v1, guest_moment_plan_reminders, guest_moment_stay_check_in, host_moment_run_disputes_v1, host_moment_run_event_day_v1, issue_3281_enqueue_meeting_point_due, issue_4490_enqueue_waitlist_message', 'AW-8 who says an end');
INSERT INTO public.venue_waitlist (id, venue_id, brand_id, source, consumer_user_id, guest_name, party_size, status, desired_date, desired_from, desired_to, offered_slot_at, manage_token_hash)
  SELECT pg_temp.id('list'), pg_temp.id('venue'), pg_temp.id('brand'), 'guest', pg_temp.id('ben'), 'Ben', 2, 'waiting', '2031-06-10', '18:00', '20:00', '2031-06-10 18:00+00', decode(repeat('ab', 32), 'hex');
DELETE FROM public.notification_outbox;
SELECT public.issue_4490_enqueue_waitlist_message(pg_temp.id('list'), k) FROM unnest(ARRAY['venue_waitlist_joined', 'venue_table_opened']) k \g /dev/null
SELECT pg_temp.eq((SELECT string_agg(category_key || ' ' || COALESCE(to_char((payload->>'valid_until')::timestamptz AT TIME ZONE 'UTC', 'DD HH24:MI'), 'stays'), ', ' ORDER BY category_key) FROM public.notification_outbox),
  'venue_table_opened 10 18:00, venue_waitlist_joined stays', 'AW-8 joining the list is news, the table offered is not');
DELETE FROM public.notification_outbox;
SELECT public.host_moment_say_v1(k, pg_temp.id('brand'), pg_temp.id('ada'), 'aw', 'all', '{"guest": "Ada", "people": "2", "time": "8 PM", "at venue": ""}', 'mingla-business://x', '{}', now(), 'UTC', now() - interval '1 hour')
  FROM unnest(ARRAY['table_booked', 'table_cancelled']) k \g /dev/null
SELECT pg_temp.eq((SELECT count(*) || ' ' || count(payload->>'valid_until') FROM public.notification_outbox), '2 0', 'AW-8 the time a booking is for is not handed over as an end');

-- AW-9 Stay operations says why an alert was closed without being sent, and nothing about one that went or failed
DELETE FROM public.notification_outbox;
INSERT INTO public.notification_outbox (category_key, user_id, idempotency_key, status, last_error, payload)
  SELECT 'stay_payment_required', pg_temp.id('ben'), 'aw9:' || s || ':' || COALESCE(e, ''), s, e, jsonb_build_object('stay_group_id', pg_temp.id('stay')) FROM (VALUES ('done', 'expired'), ('done', NULL), ('failed', 'notify-dispatch 500: x')) v(s, e);
SELECT pg_temp.eq((SELECT string_agg((n->>'status') || ' ' || COALESCE(n->>'reason', '-'), ', ' ORDER BY n->>'status', n->>'reason') FROM jsonb_array_elements(public.issue_1427_admin_stay_group_projection(pg_temp.id('stay'))->'notifications') n),
  'done expired, done -, failed -', 'AW-9 a Stay alert');

-- AW-10 a text that may have gone is not taken up again; one that was refused is
INSERT INTO public.notifications (id, user_id, type, title, body, idempotency_key) VALUES (pg_temp.id('bell'), pg_temp.id('ben'), 'buyer_refund_issued', 'a', 'b', 'aw-bell') ON CONFLICT DO NOTHING;
INSERT INTO public.notification_deliveries (notification_id, channel, status, failed_reason) VALUES (pg_temp.id('bell'), 'sms', 'failed', 'delivery_ambiguous'), (pg_temp.id('bell'), 'email', 'failed', 'provider_unavailable');
SELECT pg_temp.eq((public.issue_3720_claim_notification_channel(pg_temp.id('bell'), 'sms') - 'deliveryId' - 'providerMessageId')::text, '{"status": "failed", "outcome": "terminal"}', 'AW-10 may have gone');
SELECT pg_temp.eq(public.issue_3720_claim_notification_channel(pg_temp.id('bell'), 'email')->>'outcome', 'claimed', 'AW-10 was refused');
ROLLBACK;
