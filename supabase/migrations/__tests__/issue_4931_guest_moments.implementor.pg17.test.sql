-- MINGLA-INVARIANT: I-4931-GUEST-MOMENTS-OFF | issue #4931 | A guest moment with its switch off writes nothing; with a tester it reaches only that tester.
-- MINGLA-INVARIANT: I-4931-GUEST-MOMENTS-WHO | issue #4931 | Only the people it is about hear a moment, never the person who did it, and each hears it once.
-- issue #4931 — moments guests and buyers heard nothing about (20290317124931_issue_4931_guest_moments.sql).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '120s';
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.sign_in(u uuid) RETURNS text LANGUAGE sql AS
$f$ SELECT set_config('request.jwt.claim.sub', COALESCE(u::text, ''), true); SELECT set_config('request.jwt.claims', CASE WHEN u IS NULL THEN '' ELSE json_build_object('sub', u, 'role', 'authenticated')::text END, true); $f$;
-- id(n): people 1-20, everything else above.
CREATE FUNCTION pg_temp.id(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$f$ SELECT ('49312000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $f$;
CREATE TEMP TABLE people(n integer PRIMARY KEY, name text);
INSERT INTO people VALUES (1,'host'),(2,'ada'),(3,'ben'),(4,'cal'),(5,'dee'),(6,'eve'),(7,'fay'),(8,'gus'),(9,'mate');

-- What is waiting to be sent: "who type link", in order.
CREATE FUNCTION pg_temp.waiting() RETURNS text[] LANGUAGE sql AS
$f$ SELECT COALESCE(array_agg(p.name || ' ' || (o.payload->'legacy'->>'type') || ' ' || COALESCE(o.payload->'legacy'->>'deepLink', '-')
      ORDER BY p.name, o.payload->'legacy'->>'type', o.payload->'legacy'->>'deepLink'), '{}')
    FROM public.notification_outbox o JOIN people p ON pg_temp.id(p.n) = o.user_id
    WHERE o.category_key = 'legacy_quiet_hours_push' AND o.status IN ('pending', 'retry_wait') $f$;
-- Runs the steps with the switch off, for one tester, then on; undoes each. A trigger's own failure
-- is only a warning, so an empty answer where one is wanted is a failure here too.
CREATE FUNCTION pg_temp.run(p_moment text, p_mode text, p_tester integer, VARIADIC p_steps text[]) RETURNS text[] LANGUAGE plpgsql AS
$f$ DECLARE v text[]; s text; BEGIN
  BEGIN
    IF p_mode = 'on' THEN UPDATE public.push_moments SET enabled = true WHERE moment = p_moment; END IF;
    IF p_mode = 'tester' THEN INSERT INTO public.push_moment_testers (user_id) VALUES (pg_temp.id(p_tester)); END IF;
    FOREACH s IN ARRAY p_steps LOOP EXECUTE s; END LOOP;
    v := pg_temp.waiting();
    RAISE EXCEPTION 'undo' USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN RETURN v; END;
END $f$;
-- p_want is the full answer when on. The tester is the person in p_tester, who must be the only one.
CREATE FUNCTION pg_temp.moment(p_name text, p_moment text, p_tester integer, p_want text[], VARIADIC p_steps text[]) RETURNS void LANGUAGE plpgsql AS
$f$ DECLARE v text[]; v_one text := (SELECT name FROM people WHERE n = p_tester); BEGIN
  v := pg_temp.run(p_moment, 'on', NULL, VARIADIC p_steps);
  IF v IS DISTINCT FROM p_want THEN RAISE EXCEPTION 'FAILED: % on: got %', p_name, v; END IF;
  v := pg_temp.run(p_moment, 'off', NULL, VARIADIC p_steps);
  IF v <> '{}' THEN RAISE EXCEPTION 'FAILED: % off: got %', p_name, v; END IF;
  IF p_tester IS NOT NULL THEN
    v := pg_temp.run(p_moment, 'tester', p_tester, VARIADIC p_steps);
    IF v = '{}' OR v IS DISTINCT FROM ARRAY(SELECT x FROM unnest(p_want) x WHERE x LIKE v_one || ' %') THEN
      RAISE EXCEPTION 'FAILED: % tester only: got %', p_name, v; END IF;
  END IF;
  RAISE NOTICE 'ok %', p_name;
END $f$;
CREATE FUNCTION pg_temp.none(p_name text, p_moment text, VARIADIC p_steps text[]) RETURNS void LANGUAGE sql AS
$f$ SELECT pg_temp.moment(p_name, p_moment, NULL, '{}', VARIADIC p_steps) $f$;

-- ── Fixtures ────────────────────────────────────────────────────────────────
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, aud, role, created_at, last_sign_in_at)
  SELECT pg_temp.id(n), name || '@gm.test', 'authenticated', 'authenticated', now() - interval '60 days', now() FROM people;
INSERT INTO public.profiles (id, active, is_seed, has_completed_onboarding, timezone, created_at, updated_at)
  SELECT pg_temp.id(n), true, false, true, 'UTC', now() - interval '60 days', now() FROM people
  ON CONFLICT (id) DO UPDATE SET active = true, is_seed = false, has_completed_onboarding = true, timezone = 'UTC', created_at = excluded.created_at, updated_at = excluded.updated_at;
INSERT INTO public.account_claim_contacts (user_id, channel, value, verified_via)
  SELECT pg_temp.id(n), 'email', name || '@gm.test', 'email_code' FROM people WHERE name <> 'gus';
INSERT INTO public.brands (id, account_id, name, slug, default_currency, pricing_currency, payment_provider) VALUES
  (pg_temp.id(100), pg_temp.id(1), 'Night Brand', 'gm-night-brand', 'NGN', 'NGN', 'paystack'),
  (pg_temp.id(101), pg_temp.id(1), 'Card Brand', 'gm-card-brand', 'USD', 'USD', 'stripe');
-- 200 the event, 201 an RSVP, 202 a trip, 203 a cancelled event, 204 an RSVP still a draft
INSERT INTO public.events (id, brand_id, title, slug, event_type, status, visibility, timezone, currency, created_by) VALUES
  (pg_temp.id(200), pg_temp.id(100), 'Jazz Night', 'gm-jazz', 'event', 'scheduled', 'public', 'Africa/Lagos', 'NGN', pg_temp.id(1)),
  (pg_temp.id(201), pg_temp.id(100), 'House Party', 'gm-house', 'rsvp', 'scheduled', 'public', 'Africa/Lagos', 'NGN', pg_temp.id(1)),
  (pg_temp.id(202), pg_temp.id(101), 'Coast Trip', 'gm-trip', 'trip', 'scheduled', 'public', 'UTC', 'USD', pg_temp.id(1)),
  (pg_temp.id(203), pg_temp.id(100), 'Gone Night', 'gm-gone', 'event', 'cancelled', 'public', 'UTC', 'NGN', pg_temp.id(1)),
  (pg_temp.id(204), pg_temp.id(100), 'Draft Party', 'gm-draft', 'rsvp', 'draft', 'public', 'UTC', 'NGN', pg_temp.id(1));
-- 210/211 the event has two days
INSERT INTO public.event_dates (id, event_id, start_at, end_at, is_master, status, timezone) VALUES
  (pg_temp.id(210), pg_temp.id(200), now() + interval '24 hours', now() + interval '27 hours', true, 'active', 'Africa/Lagos'),
  (pg_temp.id(211), pg_temp.id(200), now() + interval '72 hours', now() + interval '75 hours', false, 'active', 'Africa/Lagos'),
  (pg_temp.id(212), pg_temp.id(201), now() + interval '24 hours', now() + interval '27 hours', true, 'active', 'Africa/Lagos'),
  (pg_temp.id(213), pg_temp.id(203), now() + interval '24 hours', now() + interval '27 hours', true, 'active', 'UTC'),
  (pg_temp.id(214), pg_temp.id(204), now() + interval '24 hours', now() + interval '27 hours', true, 'active', 'UTC');
INSERT INTO public.ticket_types (id, event_id, name, price_cents, currency) VALUES
  (pg_temp.id(220), pg_temp.id(200), 'General', 500000, 'NGN'), (pg_temp.id(221), pg_temp.id(202), 'Seat', 20000, 'USD'), (pg_temp.id(222), pg_temp.id(203), 'General', 500000, 'NGN');
-- 300 ada's order; 301 cal's refunded one; 302 the host's own; 303 fay's trip; 304 dee's on the cancelled event
INSERT INTO public.orders (id, event_id, buyer_user_id, buyer_email, buyer_phone_e164, total_cents, currency, payment_method, payment_status, source) VALUES
  (pg_temp.id(300), pg_temp.id(200), pg_temp.id(2), 'ada@gm.test', '+12025550102', 1500000, 'NGN', 'online_card', 'paid', 'online_checkout'),
  (pg_temp.id(301), pg_temp.id(200), pg_temp.id(4), 'cal@gm.test', '+12025550104', 500000, 'NGN', 'online_card', 'refunded', 'online_checkout'),
  (pg_temp.id(302), pg_temp.id(200), pg_temp.id(1), 'host@gm.test', '+12025550101', 500000, 'NGN', 'online_card', 'paid', 'online_checkout'),
  (pg_temp.id(303), pg_temp.id(202), pg_temp.id(7), 'fay@gm.test', '+12025550107', 20000, 'USD', 'online_card', 'paid', 'online_checkout'),
  (pg_temp.id(304), pg_temp.id(203), pg_temp.id(5), 'dee@gm.test', '+12025550105', 500000, 'NGN', 'online_card', 'paid', 'online_checkout');
-- ada holds one, sent one to ben (claimed), still has one to send; eve's was claimed and then cancelled;
-- fay holds a claimed one for the second day only
INSERT INTO public.tickets (id, order_id, ticket_type_id, event_id, qr_code, status, approval_status, transfer_state, holder_user_id, holder_email, holder_phone_e164, holder_name) VALUES
  (pg_temp.id(310), pg_temp.id(300), pg_temp.id(220), pg_temp.id(200), 'gm-310', 'valid', 'auto', 'none', NULL, NULL, NULL, NULL),
  (pg_temp.id(311), pg_temp.id(300), pg_temp.id(220), pg_temp.id(200), 'gm-311', 'valid', 'auto', 'claimed', pg_temp.id(3), 'ben@gm.test', '+12025550103', 'Ben B'),
  (pg_temp.id(312), pg_temp.id(300), pg_temp.id(220), pg_temp.id(200), 'gm-312', 'void', 'auto', 'claimed', pg_temp.id(6), 'eve@gm.test', '+12025550106', 'Eve E'),
  (pg_temp.id(313), pg_temp.id(300), pg_temp.id(220), pg_temp.id(200), 'gm-313', 'valid', 'auto', 'claimed', pg_temp.id(7), 'fay@gm.test', '+12025550107', 'Fay F'),
  (pg_temp.id(314), pg_temp.id(301), pg_temp.id(220), pg_temp.id(200), 'gm-314', 'void', 'auto', 'none', NULL, NULL, NULL, NULL),
  (pg_temp.id(315), pg_temp.id(302), pg_temp.id(220), pg_temp.id(200), 'gm-315', 'valid', 'auto', 'none', NULL, NULL, NULL, NULL),
  (pg_temp.id(316), pg_temp.id(304), pg_temp.id(222), pg_temp.id(203), 'gm-316', 'valid', 'auto', 'claimed', pg_temp.id(3), 'ben@gm.test', '+12025550103', 'Ben B');
INSERT INTO public.ticket_event_dates (ticket_id, event_date_id) VALUES (pg_temp.id(313), pg_temp.id(211));
-- RSVPs: cal is in, with ben claimed and an unclaimed plus-one; dee waits for approval; eve said no; gus is in on the draft
INSERT INTO public.event_rsvps (id, event_id, user_id, guest_name, guest_email, rsvp_status, approval_status) VALUES
  (pg_temp.id(400), pg_temp.id(201), pg_temp.id(4), 'Cal', 'cal@gm.test', 'going', 'approved'),
  (pg_temp.id(401), pg_temp.id(201), pg_temp.id(5), 'Dee', 'dee@gm.test', 'going', 'pending'),
  (pg_temp.id(402), pg_temp.id(201), pg_temp.id(6), 'Eve', 'eve@gm.test', 'not_going', 'approved'),
  (pg_temp.id(403), pg_temp.id(204), pg_temp.id(8), 'Gus', 'gus@gm.test', 'going', 'approved');
INSERT INTO public.event_rsvp_guests (id, rsvp_id, name, matched_user_id, claimed_at) VALUES
  (pg_temp.id(410), pg_temp.id(400), 'Ben', pg_temp.id(3), now()), (pg_temp.id(411), pg_temp.id(400), 'Fay', pg_temp.id(7), NULL),
  (pg_temp.id(412), pg_temp.id(401), 'Gus', pg_temp.id(8), now());
INSERT INTO public.venue_listings (id, brand_id, slug, name, lat, lng, venue_category, claim_status, country_code) VALUES
  (pg_temp.id(500), pg_temp.id(100), 'gmlagoon', 'The Lagoon', 6.45, 3.4, 'restaurant', 'verified', 'NG');
SET LOCAL session_replication_role = origin;

-- ── 0 who may call what ─────────────────────────────────────────────────────
SELECT pg_temp.ok((SELECT count(*) = 12 AND NOT bool_or(enabled) FROM public.push_moments WHERE moment IN ('event_changed_push','event_reminder_guests','instalment_failed_buyer','waitlist_spot_push','venue_order_update','ticket_sent_friend','refund_or_pass_cancelled','plan_reminders','followed_brand_event','membership_stay_updates','payee_payout_failed','finish_signup_come_back')), '0 twelve switches, all off');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_proc p, unnest(ARRAY['anon','authenticated']) r WHERE p.pronamespace = 'public'::regnamespace AND (p.proname LIKE 'guest\_moment%' OR p.proname = 'guest_lifecycle_nudges_v1') AND has_function_privilege(r, p.oid, 'EXECUTE')), '0 no app user can call any of it');
SELECT pg_temp.ok((SELECT array_agg(p.proname::text ORDER BY p.proname) = '{guest_lifecycle_nudges_v1,guest_moment_still_true_v1,guest_moments_tick_v1}' FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND (p.proname LIKE 'guest\_moment%' OR p.proname = 'guest_lifecycle_nudges_v1') AND has_function_privilege('service_role', p.oid, 'EXECUTE')), '0 the server can call the two runs and the last check only');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND (p.proname LIKE 'guest\_moment%' OR p.proname = 'guest_lifecycle_nudges_v1') AND NOT ('search_path=""' = ANY (p.proconfig))), '0 every function pins its search path');
SELECT pg_temp.ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.guest_moment_sends'::regclass) AND NOT has_table_privilege('authenticated', 'public.guest_moment_sends', 'SELECT') AND NOT has_table_privilege('service_role', 'public.guest_moment_sends', 'SELECT'), '0 the send record is closed');
SELECT pg_temp.ok(public.guest_moments_tick_v1() = '{"idle": true}' AND public.guest_lifecycle_nudges_v1() = '{"idle": true}', '0 all off: both runs do nothing');

-- ── 1 date, time or place changed ───────────────────────────────────────────
CREATE FUNCTION pg_temp.notice(k integer, at timestamptz DEFAULT now()) RETURNS void LANGUAGE sql AS
$f$ INSERT INTO public.event_edit_notices (id, event_id, brand_id, edited_by, source, state, created_at)
      VALUES (pg_temp.id(k), pg_temp.id(200), pg_temp.id(100), pg_temp.id(1), 'event', 'logged', at);
    INSERT INTO public.rsvp_notifications (event_id, template_key, idempotency_key, payload)
      SELECT pg_temp.id(200), 'buyer_event_updated', 'gm-notice:' || k || ':' || p.name, jsonb_build_object('event_id', pg_temp.id(200), 'noticeId', pg_temp.id(k), 'recipientEmail', p.name || '@gm.test')
      FROM people p WHERE p.name IN ('host', 'ada', 'ben', 'cal', 'dee', 'eve') $f$;
SELECT pg_temp.moment('1 the buyer and the friend holding a ticket hear it; the editor, a refunded buyer and a void ticket do not', 'event_changed_push', 2,
  ARRAY['ada buyer_event_updated mingla://purchases/order/' || pg_temp.id(300), 'ben buyer_event_updated mingla://event/' || pg_temp.id(200)], 'SELECT pg_temp.notice(600)');
SELECT pg_temp.none('1 a change made before the switch says nothing', 'event_changed_push', $$SELECT pg_temp.notice(600, now() - interval '1 minute')$$);
SELECT pg_temp.none('1 a cancelled event says nothing', 'event_changed_push', $$SET LOCAL session_replication_role = replica$$, $$UPDATE public.events SET status = 'cancelled' WHERE id = pg_temp.id(200)$$, $$SET LOCAL session_replication_role = origin$$, 'SELECT pg_temp.notice(600)');

-- ── 2 tomorrow, and in two hours ────────────────────────────────────────────
SELECT pg_temp.moment('2 day before: approved guests, a claimed plus-one and a sent ticket; not the buyer, pending, declined, unclaimed, void, other day, draft or cancelled', 'event_reminder_guests', 4,
  ARRAY['ben event_reminder_guest mingla://event/' || pg_temp.id(200), 'ben event_reminder_guest mingla://purchases/rsvp/' || pg_temp.id(410), 'cal event_reminder_guest mingla://purchases/rsvp/' || pg_temp.id(400)],
  'SELECT public.guest_moments_tick_v1()');
SELECT pg_temp.moment('2 the next five-minute run repeats nothing', 'event_reminder_guests', 4,
  ARRAY['ben event_reminder_guest mingla://event/' || pg_temp.id(200), 'ben event_reminder_guest mingla://purchases/rsvp/' || pg_temp.id(410), 'cal event_reminder_guest mingla://purchases/rsvp/' || pg_temp.id(400)],
  'SELECT public.guest_moments_tick_v1()', $$SELECT public.guest_moments_tick_v1(now() + interval '5 minutes')$$);
SELECT pg_temp.moment('2 a ticket for the second day is reminded for that day only', 'event_reminder_guests', 7,
  ARRAY['fay event_reminder_guest mingla://event/' || pg_temp.id(200)], $$SELECT public.guest_moments_tick_v1(now() + interval '48 hours')$$);
SELECT pg_temp.none('2 a cancelled day is not reminded', 'event_reminder_guests', $$UPDATE public.event_dates SET status = 'cancelled' WHERE id = pg_temp.id(211)$$, $$SELECT public.guest_moments_tick_v1(now() + interval '48 hours')$$);
SAVEPOINT two;
UPDATE public.push_moments SET enabled = true WHERE moment = 'event_reminder_guests';
SELECT public.guest_moments_tick_v1();
SELECT public.guest_moments_tick_v1(now() + interval '22 hours');
SELECT pg_temp.ok((SELECT count(*) = 6 AND count(*) FILTER (WHERE payload->'legacy'->>'ringAtNight' = 'true' AND payload->'legacy'->>'title' LIKE '% starts soon') = 3
  AND bool_and(payload->'legacy'->>'quietHoursRetry' = 'false') AND bool_and(payload->'legacy'->>'body' LIKE '%' || to_char((now() + interval '24 hours') AT TIME ZONE 'Africa/Lagos', 'FMHH12:MI AM') || '%')
  FROM public.notification_outbox WHERE payload->'legacy'->>'type' = 'event_reminder_guest'), '2 both reminders, only the two-hour one rings at night, in the event''s own time');
-- 2b asked again just before sending
CREATE FUNCTION pg_temp.still() RETURNS text LANGUAGE sql AS
$f$ SELECT string_agg(p.name || ' ' || public.guest_moment_still_true_v1(o.payload->'legacy'->>'type', p.id, o.payload->'legacy'->'data'), ', ' ORDER BY p.name, o.payload->'legacy'->'data'->>'ticketId' NULLS LAST)
      FROM public.notification_outbox o JOIN (SELECT name, pg_temp.id(n) id FROM people) p ON p.id = (o.payload->'legacy'->>'userId')::uuid
     WHERE o.payload->'legacy'->>'type' = 'event_reminder_guest' AND o.payload->'legacy'->>'ringAtNight' IS DISTINCT FROM 'true' $f$;
SELECT pg_temp.ok(pg_temp.still() = 'ben true, ben true, cal true', '2b nothing changed: all are sent');
SAVEPOINT still;
SET LOCAL session_replication_role = replica;
UPDATE public.events SET status = 'cancelled' WHERE id = pg_temp.id(200);
UPDATE public.event_rsvps SET rsvp_status = 'not_going' WHERE id = pg_temp.id(400);
SELECT pg_temp.ok(pg_temp.still() = 'ben false, ben false, cal false', '2b cancelled, or no longer going: none are');
ROLLBACK TO still;
SET LOCAL session_replication_role = replica;
UPDATE public.tickets SET status = 'void' WHERE id = pg_temp.id(311);
UPDATE public.event_rsvp_guests SET matched_user_id = pg_temp.id(7) WHERE id = pg_temp.id(410);
SELECT pg_temp.ok(pg_temp.still() = 'ben false, ben false, cal true', '2b only the person it stopped being true for');
SELECT pg_temp.ok(public.guest_moment_still_true_v1('followed_brand_event', pg_temp.id(2), jsonb_build_object('eventId', pg_temp.id(200)))
  AND NOT public.guest_moment_still_true_v1('followed_brand_event', pg_temp.id(2), jsonb_build_object('eventId', pg_temp.id(203)))
  AND public.guest_moment_still_true_v1('order_paid', pg_temp.id(2), '{}'), '2b a followed brand''s event must still be on; anything else is not asked');
ROLLBACK TO two;

-- ── 3 instalment failed ─────────────────────────────────────────────────────
SET LOCAL session_replication_role = replica;
INSERT INTO public.order_installments (id, order_id, ordinal, amount_cents, currency, due_at, provider, kind, status) VALUES
  (pg_temp.id(700), pg_temp.id(303), 1, 10000, 'USD', now(), 'stripe', 'scheduled', 'scheduled');
SET LOCAL session_replication_role = origin;
CREATE FUNCTION pg_temp.fail_instalment(r integer) RETURNS void LANGUAGE sql AS
$f$ UPDATE public.order_installments SET status = 'failed', failed_at = now(), failure_reason = 'card_declined', retry_count = r WHERE id = pg_temp.id(700) $f$;
SELECT pg_temp.moment('3 the buyer hears a failed card instalment once, even if it is recorded twice', 'instalment_failed_buyer', 7,
  ARRAY['fay installment_payment_failed mingla://purchases/order/' || pg_temp.id(303)], 'SELECT pg_temp.fail_instalment(1)', 'SELECT pg_temp.fail_instalment(2)');
SELECT pg_temp.moment('3 the next try, a day later, is told too', 'instalment_failed_buyer', 7,
  ARRAY['fay installment_payment_failed mingla://purchases/order/' || pg_temp.id(303), 'fay installment_payment_failed mingla://purchases/order/' || pg_temp.id(303)],
  'SELECT pg_temp.fail_instalment(1)', $$UPDATE public.guest_moment_sends SET created_at = now() - interval '1 day'$$, 'SELECT pg_temp.fail_instalment(2)');
SELECT pg_temp.none('3 the other provider already tells its buyers', 'instalment_failed_buyer', $$SET LOCAL session_replication_role = replica$$, $$UPDATE public.order_installments SET provider = 'paystack', currency = 'NGN' WHERE id = pg_temp.id(700)$$, $$SET LOCAL session_replication_role = origin$$, 'SELECT pg_temp.fail_instalment(1)');

-- ── 4 waitlist ──────────────────────────────────────────────────────────────
INSERT INTO public.waitlist_entries (id, event_id, ticket_type_id, email, status) VALUES
  (pg_temp.id(710), pg_temp.id(200), pg_temp.id(220), 'dee@gm.test', 'waiting'), (pg_temp.id(711), pg_temp.id(200), pg_temp.id(220), 'gus@gm.test', 'waiting'), (pg_temp.id(712), pg_temp.id(203), pg_temp.id(222), 'cal@gm.test', 'waiting');
SELECT pg_temp.moment('4 the person whose spot is held hears it; an unproven address and a cancelled event do not', 'waitlist_spot_push', 5,
  ARRAY['dee waitlist_spot_open mingla://event/' || pg_temp.id(200)], $$UPDATE public.waitlist_entries SET status = 'invited', invited_at = now() WHERE event_id IN (pg_temp.id(200), pg_temp.id(203))$$);
SELECT pg_temp.none('4 a spot given back takes its push back', 'waitlist_spot_push', $$UPDATE public.waitlist_entries SET status = 'invited', invited_at = now() WHERE id = pg_temp.id(710)$$, $$UPDATE public.waitlist_entries SET status = 'waiting', invited_at = NULL WHERE id = pg_temp.id(710)$$);

-- ── 5 food orders ───────────────────────────────────────────────────────────
SET LOCAL session_replication_role = replica;
INSERT INTO public.venue_order_sessions (id, brand_id, venue_id, currency, tab_state) VALUES (pg_temp.id(721), pg_temp.id(100), pg_temp.id(500), 'NGN', 'none');
INSERT INTO public.venue_orders (id, session_id, brand_id, venue_id, source, money_path, currency, subtotal_cents, effective_take_rate_bps, service_fee_bps, pass_mingla_fee, pass_service_fee, pass_tax, buyer_subtotal_cents, total_cents, idempotency_key, pickup_code, buyer_name, buyer_user_id, fulfillment_status, acknowledged_at, acknowledged_by_user_id)
  VALUES (pg_temp.id(720), pg_temp.id(721), pg_temp.id(100), pg_temp.id(500), 'guest_page', 'venue_collected', 'NGN', 1000, 0, 0, false, false, false, 1000, 1000, 'gm-venue-order-1', '42', 'Eve', pg_temp.id(6), 'in_progress', now(), pg_temp.id(1));
SET LOCAL session_replication_role = origin;
CREATE FUNCTION pg_temp.order_to(who integer, st text) RETURNS void LANGUAGE sql AS
$f$ SELECT pg_temp.sign_in(CASE WHEN who IS NOT NULL THEN pg_temp.id(who) END);
    UPDATE public.venue_orders SET fulfillment_status = st WHERE id = pg_temp.id(720); SELECT pg_temp.sign_in(NULL); $f$;
SELECT pg_temp.moment('5 ready', 'venue_order_update', 6, ARRAY['eve venue_order_ready mingla://purchases/venue_order/' || pg_temp.id(720)], $$SELECT pg_temp.order_to(1, 'ready')$$);
SELECT pg_temp.moment('5 cancelled by the venue; a ready push not sent yet is taken back', 'venue_order_update', 6, ARRAY['eve venue_order_cancelled mingla://purchases/venue_order/' || pg_temp.id(720)], $$SELECT pg_temp.order_to(1, 'ready')$$, $$SELECT pg_temp.order_to(1, 'cancelled')$$);
SELECT pg_temp.none('5 the guest cancelled it themselves', 'venue_order_update', $$SELECT pg_temp.order_to(NULL, 'cancelled')$$);
SELECT pg_temp.none('5 the guest works there and pressed it', 'venue_order_update', $$SELECT pg_temp.order_to(6, 'ready')$$);

-- ── 6 a ticket sent to a friend ─────────────────────────────────────────────
CREATE FUNCTION pg_temp.offer(friend text) RETURNS void LANGUAGE sql AS
$f$ UPDATE public.tickets SET transfer_state = 'offered', transfer_offered_at = now(), holder_email = friend || '@gm.test', holder_phone_e164 = '+12025550199', holder_name = 'Dee D', holder_sender_first_name = 'Ada' WHERE id = pg_temp.id(310) $f$;
CREATE FUNCTION pg_temp.take(friend integer) RETURNS void LANGUAGE sql AS
$f$ UPDATE public.tickets SET transfer_state = 'claimed', transfer_claimed_at = now(), holder_user_id = pg_temp.id(friend) WHERE id = pg_temp.id(310) $f$;
SELECT pg_temp.moment('6 the friend hears', 'ticket_sent_friend', 5, ARRAY['dee ticket_from_friend mingla://event/' || pg_temp.id(200)], $$SELECT pg_temp.offer('dee')$$);
SELECT pg_temp.moment('6 claimed: the sender hears, and the friend is no longer told', 'ticket_sent_friend', 2, ARRAY['ada ticket_claimed_by_friend mingla://purchases/order/' || pg_temp.id(300)], $$SELECT pg_temp.offer('dee')$$, 'SELECT pg_temp.take(5)');
SELECT pg_temp.none('6 taken back before it went out', 'ticket_sent_friend', $$SELECT pg_temp.offer('dee')$$, $$UPDATE public.tickets SET transfer_state = 'none', holder_email = NULL, holder_phone_e164 = NULL WHERE id = pg_temp.id(310)$$);
SELECT pg_temp.none('6 a friend with no proven account', 'ticket_sent_friend', $$SELECT pg_temp.offer('gus')$$);

-- ── 7 refund, trip booking, guest pass ──────────────────────────────────────
CREATE FUNCTION pg_temp.refund(ord integer, by_whom integer, st text) RETURNS void LANGUAGE sql AS
$f$ INSERT INTO public.refunds (id, order_id, amount_cents, currency, status, initiated_by) VALUES (pg_temp.id(730), pg_temp.id(ord), 500000, (SELECT currency FROM public.orders WHERE id = pg_temp.id(ord)), st, pg_temp.id(by_whom)) $f$;
SELECT pg_temp.moment('7 a refund that went through', 'refund_or_pass_cancelled', 2, ARRAY['ada buyer_refund_issued mingla://purchases/order/' || pg_temp.id(300)], $$SELECT pg_temp.refund(300, 1, 'pending')$$, $$UPDATE public.refunds SET status = 'succeeded' WHERE id = pg_temp.id(730)$$);
SELECT pg_temp.none('7 a refund still on its way', 'refund_or_pass_cancelled', $$SELECT pg_temp.refund(300, 1, 'pending')$$);
SELECT pg_temp.none('7 the other provider already tells its buyers', 'refund_or_pass_cancelled', $$SET LOCAL session_replication_role = replica$$, $$SELECT pg_temp.refund(303, 1, 'pending')$$, $$SET LOCAL session_replication_role = origin$$, $$UPDATE public.refunds SET status = 'succeeded' WHERE id = pg_temp.id(730)$$);
CREATE FUNCTION pg_temp.cancel_trip(by_whom integer) RETURNS void LANGUAGE sql AS
$f$ UPDATE public.orders SET cancelled_at = now(), cancelled_by = pg_temp.id(by_whom) WHERE id = pg_temp.id(303) $f$;
SELECT pg_temp.moment('7 the host cancelled a trip booking', 'refund_or_pass_cancelled', 7, ARRAY['fay buyer_order_cancelled mingla://purchases/order/' || pg_temp.id(303)], 'SELECT pg_temp.cancel_trip(1)');
SELECT pg_temp.none('7 the buyer cancelled their own', 'refund_or_pass_cancelled', 'SELECT pg_temp.cancel_trip(7)');
CREATE FUNCTION pg_temp.inbox(who integer, ty text, k text, l text, d jsonb) RETURNS void LANGUAGE sql AS
$f$ INSERT INTO public.notifications (user_id, type, title, body, data, brand_id, deep_link, idempotency_key) VALUES (pg_temp.id(who), ty, 'T', 'B', d, pg_temp.id(100), l, k) $f$;
SELECT pg_temp.moment('7 a cancelled guest pass', 'refund_or_pass_cancelled', 3, ARRAY['ben rsvp_guest_pass_removed mingla://event/' || pg_temp.id(201)], $$SELECT pg_temp.inbox(3, 'rsvp_guest_pass_removed', 'rsvp_guest_pass_removed:x', NULL, jsonb_build_object('eventId', pg_temp.id(201)))$$);

-- ── 8 plans with friends ────────────────────────────────────────────────────
SET LOCAL session_replication_role = replica;
INSERT INTO public.calendar_entries (id, user_id, source, status, scheduled_at, duration_minutes, card_data, card_id) VALUES
  (pg_temp.id(740), pg_temp.id(2), 'collaboration', 'confirmed', date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '10 days 19 hours', 120, '{"title":"Dinner"}', 'gm-card'),
  (pg_temp.id(741), pg_temp.id(3), 'collaboration', 'cancelled', date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '10 days 19 hours', 120, '{"title":"Dinner"}', 'gm-card'),
  (pg_temp.id(742), pg_temp.id(4), 'solo', 'confirmed', date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '10 days 19 hours', 120, '{"title":"Dinner"}', 'gm-card');
SET LOCAL session_replication_role = origin;
CREATE FUNCTION pg_temp.at(h integer) RETURNS jsonb LANGUAGE sql AS
$f$ SELECT public.guest_moments_tick_v1(date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '9 days' + make_interval(hours => h)) $f$;
SELECT pg_temp.moment('8 the evening before, the morning of and how was it; not a cancelled plan or one of your own', 'plan_reminders', 2,
  ARRAY['ada calendar_reminder_today mingla://calendar/' || pg_temp.id(740), 'ada calendar_reminder_tomorrow mingla://calendar/' || pg_temp.id(740), 'ada visit_feedback_prompt mingla://review/gm-card'],
  'SELECT pg_temp.at(12)', 'SELECT pg_temp.at(18)', 'SELECT pg_temp.at(19)', 'SELECT pg_temp.at(27)', 'SELECT pg_temp.at(34)', 'SELECT pg_temp.at(35)', 'SELECT pg_temp.at(44)', 'SELECT pg_temp.at(48)', 'SELECT pg_temp.at(58)', 'SELECT pg_temp.at(59)', 'SELECT pg_temp.at(80)');
SELECT pg_temp.none('8 nothing at midday the day before or in the middle of the night', 'plan_reminders', 'SELECT pg_temp.at(12)', 'SELECT pg_temp.at(27)');

-- ── 9 a followed brand ──────────────────────────────────────────────────────
SET LOCAL session_replication_role = replica;
-- ada, ben, dee and the team member follow; cal followed after it was published; dee said no to marketing
INSERT INTO public.brand_follows (user_id, brand_id, created_at) SELECT pg_temp.id(n), pg_temp.id(100), CASE WHEN n = 4 THEN now() ELSE now() - interval '9 days' END FROM people WHERE n IN (1, 2, 3, 4, 5, 9);
INSERT INTO public.brand_team_members (brand_id, user_id, role) VALUES (pg_temp.id(100), pg_temp.id(9), 'event_manager');
INSERT INTO public.notification_preferences (user_id, push_enabled, marketing) VALUES (pg_temp.id(5), true, false) ON CONFLICT (user_id) DO UPDATE SET marketing = false;
UPDATE public.ticket_types SET price_cents = 0 WHERE event_id = pg_temp.id(200);
UPDATE public.events SET published_at = now() - interval '20 minutes' WHERE id = pg_temp.id(200);
SET LOCAL session_replication_role = origin;
-- The switch was turned on an hour ago.
CREATE FUNCTION pg_temp.earlier() RETURNS void LANGUAGE sql AS $f$ UPDATE public.push_moments SET enabled_at = now() - interval '1 hour' WHERE enabled $f$;
SELECT pg_temp.moment('9 followers from before hear it; not the host, the team, a later follower or someone who turned news off', 'followed_brand_event', 2,
  ARRAY['ada followed_brand_event mingla://event/' || pg_temp.id(200), 'ben followed_brand_event mingla://event/' || pg_temp.id(200)], 'SELECT pg_temp.earlier()', 'SELECT public.guest_moments_tick_v1()', 'SELECT public.guest_moments_tick_v1()');
SELECT pg_temp.none('9 published before the switch', 'followed_brand_event', 'SELECT public.guest_moments_tick_v1()');
CREATE FUNCTION pg_temp.quiet_update(q text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN SET LOCAL session_replication_role = replica; EXECUTE q; SET LOCAL session_replication_role = origin; END $f$;
SELECT pg_temp.none('9 ' || w.name, 'followed_brand_event', 'SELECT pg_temp.earlier()', format('SELECT pg_temp.quiet_update(%L)', 'UPDATE public.events SET ' || w.sets || ' WHERE id = pg_temp.id(200)'), 'SELECT public.guest_moments_tick_v1()')
  FROM (VALUES ('unlisted', 'visibility = ''hidden'''), ('private', 'visibility = ''private'''), ('a draft', 'status = ''draft'''), ('cancelled', 'status = ''cancelled'''), ('deleted', 'deleted_at = now()'), ('published a minute ago', 'published_at = now() - interval ''1 minute''')) w(name, sets);
SELECT pg_temp.moment('9 two in one day is still one push', 'followed_brand_event', 2,
  ARRAY['ada followed_brand_event mingla://event/' || pg_temp.id(200), 'ben followed_brand_event mingla://event/' || pg_temp.id(200)], 'SELECT pg_temp.earlier()', 'SELECT public.guest_moments_tick_v1()',
  $$SELECT pg_temp.quiet_update('UPDATE public.events SET published_at = now() - interval ''19 minutes'' WHERE id = pg_temp.id(201)')$$, 'SELECT public.guest_moments_tick_v1()');
SELECT pg_temp.moment('9 the day after, the brand''s next one is told', 'followed_brand_event', 2,
  ARRAY['ada followed_brand_event mingla://event/' || pg_temp.id(200), 'ada followed_brand_event mingla://event/' || pg_temp.id(201), 'ben followed_brand_event mingla://event/' || pg_temp.id(200), 'ben followed_brand_event mingla://event/' || pg_temp.id(201)],
  'SELECT pg_temp.earlier()', 'SELECT public.guest_moments_tick_v1()', $$UPDATE public.guest_moment_sends SET created_at = now() - interval '25 hours'$$,
  $$SELECT pg_temp.quiet_update('UPDATE public.events SET published_at = now() - interval ''19 minutes'' WHERE id = pg_temp.id(201)')$$, 'SELECT public.guest_moments_tick_v1()');

-- ── 10 memberships and stays ────────────────────────────────────────────────
SELECT pg_temp.moment('10 a membership that ended or lapsed', 'membership_stay_updates', 2, ARRAY['ada venue_membership_ended mingla://m', 'ada venue_membership_lapsed mingla://m'],
  $$SELECT pg_temp.inbox(2, 'venue_membership_ended', 'venue-member:' || pg_temp.id(750) || ':none:venue_membership_ended:ended', 'mingla://m', '{"member_code":"SECRET"}')$$, $$SELECT pg_temp.inbox(2, 'venue_membership_lapsed', 'venue-member:' || pg_temp.id(750) || ':none:venue_membership_lapsed:-', 'mingla://m', '{}')$$);
SELECT pg_temp.none('10 the member who has just left knows', 'membership_stay_updates',
  $$SELECT pg_temp.quiet_update('INSERT INTO public.venue_membership_subscriptions (id, plan_id, brand_id, member_name, member_email, member_token_hash, qr_token_hash, start_on, terms, actor_key_hash, idempotency_key, request_hash, user_id, cancel_requested_by) VALUES (pg_temp.id(750), gen_random_uuid(), pg_temp.id(100), ''Ada'', ''ada@gm.test'', decode(repeat(''ab'', 32), ''hex''), repeat(''a'', 64), current_date, ''{}'', repeat(''a'', 64), ''gm-membership-1'', repeat(''a'', 64), pg_temp.id(2), ''member'')')$$,
  $$SELECT pg_temp.inbox(2, 'venue_membership_ended', 'venue-member:' || pg_temp.id(750) || ':none:venue_membership_ended:leaving', 'mingla://m', '{}')$$);
SET LOCAL session_replication_role = replica;
INSERT INTO public.stay_reservation_groups (id, public_reference, quote_id, user_id, actor_key_hash, venue_id, brand_id, currency_code, mode, state, guest_snapshot, source_subtotal_minor, fee_total_minor, tax_total_minor, total_minor, idempotency_key, request_hash) VALUES
  (pg_temp.id(760), 'ST-49310000000000000001', gen_random_uuid(), pg_temp.id(2), repeat('a', 64), pg_temp.id(500), pg_temp.id(100), 'NGN', 'instant', 'confirmed', '{}', 100, 0, 0, 100, 'gm-stay-one', repeat('b', 64)),
  (pg_temp.id(761), 'ST-49310000000000000002', gen_random_uuid(), pg_temp.id(3), repeat('a', 64), pg_temp.id(500), pg_temp.id(100), 'NGN', 'instant', 'cancelled', '{}', 100, 0, 0, 100, 'gm-stay-two', repeat('b', 64));
INSERT INTO public.stay_reservation_lines (id, group_id, quote_line_id, offering_id, kind, state, room_check_in, room_check_out, room_quantity, adults, children, base_minor, fee_minor, tax_minor, total_minor, offering_snapshot, price_snapshot, policy_snapshot)
  SELECT pg_temp.id(770 + g), pg_temp.id(760 + g), gen_random_uuid(), gen_random_uuid(), 'room', CASE g WHEN 0 THEN 'confirmed' ELSE 'cancelled' END, (now() AT TIME ZONE 'UTC')::date + 10, (now() AT TIME ZONE 'UTC')::date + 12, 1, 2, 0, 100, 0, 0, 100, '{}', '{}', '{}' FROM generate_series(0, 1) g;
SET LOCAL session_replication_role = origin;
SELECT pg_temp.moment('10 check-in is tomorrow, once, in the day; not for a cancelled stay', 'membership_stay_updates', 2, ARRAY['ada stay_check_in_tomorrow mingla://likes?tab=calendar'], 'SELECT pg_temp.at(3)', 'SELECT pg_temp.at(12)', 'SELECT pg_temp.at(13)');
SELECT pg_temp.none('10 nothing two days before, at night or on the day', 'membership_stay_updates', 'SELECT pg_temp.at(-12)', 'SELECT pg_temp.at(3)', 'SELECT pg_temp.at(36)');
SELECT pg_temp.moment('10 a stay request that ran out', 'membership_stay_updates', 2, ARRAY['ada stay_request_expired mingla://likes?tab=calendar'],
  $$INSERT INTO public.stay_reservation_events (group_id, event_type, actor_type, idempotency_key, safe_metadata) VALUES (pg_temp.id(760), 'stay_request_expired', 'service', 'gm-stay-expired', '{"priorState":"request_pending"}')$$);

-- ── 11 payouts ──────────────────────────────────────────────────────────────
INSERT INTO public.payee_payouts (id, payee_user_id, rail, currency, amount_minor, gross_share_minor, idempotency_key) VALUES (pg_temp.id(780), pg_temp.id(6), 'paystack', 'NGN', 500000, 500000, 'gm-payout-1');
SELECT pg_temp.moment('11 a payout that will not be tried again', 'payee_payout_failed', 6, ARRAY['eve payee.payout_account_needs_attention mingla://earnings'], $$UPDATE public.payee_payouts SET status = 'failed', attempt = 3, next_attempt_at = NULL WHERE id = pg_temp.id(780)$$);
SELECT pg_temp.none('11 one that will be tried again', 'payee_payout_failed', $$UPDATE public.payee_payouts SET status = 'failed', attempt = 1, next_attempt_at = now() + interval '1 hour' WHERE id = pg_temp.id(780)$$);
SELECT pg_temp.none('11 a referrer who already has the referral notice', 'payee_payout_failed',
  $$SELECT pg_temp.quiet_update('INSERT INTO public.referral_members (id, offer_id, brand_id, role, user_id, display_name, link_slug, code, status, display_name_source) VALUES (pg_temp.id(781), gen_random_uuid(), pg_temp.id(100), ''creator'', pg_temp.id(6), ''Eve'', ''evegm123'', ''EVEGM123'', ''active'', ''member'')')$$,
  $$SELECT pg_temp.quiet_update('INSERT INTO public.payee_shares (order_kind, order_id, payee_kind, member_id, payee_user_id, brand_id, rail, currency, gross_minor, mingla_fee_minor, net_minor, status, release_after, payout_id) VALUES (''ticket'', gen_random_uuid(), ''referral'', pg_temp.id(781), pg_temp.id(6), pg_temp.id(100), ''paystack'', ''NGN'', 500000, 25000, 475000, ''paid'', now(), pg_temp.id(780))')$$,
  $$UPDATE public.payee_payouts SET status = 'failed', attempt = 3, next_attempt_at = NULL WHERE id = pg_temp.id(780)$$);

-- ── 12 finish signing up, come back ─────────────────────────────────────────
-- ben never finished; cal has been away; dee has too but turned news off; the host never finished
-- Explorer but runs a brand; ada is active
SELECT pg_temp.quiet_update('UPDATE public.profiles SET has_completed_onboarding = false WHERE id IN (pg_temp.id(1), pg_temp.id(3))');
SELECT pg_temp.quiet_update('UPDATE public.profiles SET updated_at = now() - interval ''8 days'' WHERE id IN (pg_temp.id(4), pg_temp.id(5))');
SELECT pg_temp.quiet_update('UPDATE auth.users SET last_sign_in_at = now() - interval ''8 days'' WHERE id IN (pg_temp.id(4), pg_temp.id(5))');
SELECT pg_temp.moment('12 unfinished and away people, once a week', 'finish_signup_come_back', 3, ARRAY['ben onboarding_incomplete mingla://onboarding', 'cal re_engagement mingla://home'],
  'SELECT public.guest_lifecycle_nudges_v1()', 'SELECT public.guest_lifecycle_nudges_v1()', $$UPDATE public.guest_moment_sends SET created_at = now() - interval '6 days'$$, 'SELECT public.guest_lifecycle_nudges_v1()');
SAVEPOINT twelve;
UPDATE public.push_moments SET enabled = true WHERE moment = 'finish_signup_come_back';
DO $$ BEGIN FOR i IN 1..7 LOOP PERFORM public.guest_lifecycle_nudges_v1(); UPDATE public.guest_moment_sends SET created_at = created_at - interval '8 days'; END LOOP; END $$;
SELECT pg_temp.ok((SELECT count(*) = 8 AND count(DISTINCT user_id) = 2 FROM public.guest_moment_sends WHERE user_id IN (SELECT pg_temp.id(n) FROM people)), '12 it stops after four');
SELECT pg_temp.ok((SELECT bool_and(status = 'retry_wait' AND next_attempt_at > now()) AND count(DISTINCT next_attempt_at) > 1 FROM public.notification_outbox WHERE payload->'legacy'->>'type' IN ('onboarding_incomplete', 're_engagement')), '12 a batch is spread out');
ROLLBACK TO twelve;

-- ── 13 for all of them ──────────────────────────────────────────────────────
SELECT pg_temp.none('13 someone who deleted their account', 'ticket_sent_friend', $$SELECT pg_temp.quiet_update('UPDATE public.profiles SET explorer_deleted_at = now() WHERE id = pg_temp.id(5)')$$, $$SELECT pg_temp.offer('dee')$$);
SAVEPOINT thirteen;
UPDATE public.push_moments SET enabled = true WHERE moment = 'membership_stay_updates';
SELECT pg_temp.inbox(2, 'venue_membership_ended', 'gm-attach', 'mingla://m', '{"member_code":"SECRET","venue_id":"v"}');
SELECT pg_temp.ok((SELECT payload->'legacy'->>'quietHoursRetry' = 'true' AND payload->'legacy'->>'idempotencyKey' = 'gm-attach' AND payload::text NOT LIKE '%SECRET%' FROM public.notification_outbox WHERE idempotency_key = 'quiet_hours:gm-attach'), '13 a push for a message already in the inbox reuses it and carries only ids');
ROLLBACK TO thirteen;
SAVEPOINT broken;
UPDATE public.push_moments SET enabled = true WHERE moment IN ('waitlist_spot_push', 'event_reminder_guests');
ALTER TABLE public.guest_moment_sends RENAME TO guest_moment_sends_gone;
UPDATE public.waitlist_entries SET status = 'invited', invited_at = now() WHERE id = pg_temp.id(710);
SELECT pg_temp.ok((SELECT status = 'invited' FROM public.waitlist_entries WHERE id = pg_temp.id(710)), '13 a push that fails never stops the change it was about');
SELECT pg_temp.ok(public.guest_moments_tick_v1()->'errors'->>0 LIKE 'event_reminders: %', '13 the run says which part failed and carries on');
ROLLBACK TO broken;
ROLLBACK;
