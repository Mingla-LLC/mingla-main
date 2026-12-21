-- MINGLA-INVARIANT: I-4912-EXPLORER-SAVE-NUDGE | issue #4912 | explorer_save_nudge_claim_due claims a person at most once per step (24 or 72 hours after sign-up), only inside that step's 24 hour window, only in their daytime, only while they have saved nothing and copy exists, and only when feature_flags.explorer_save_nudge is on or the account is a listed test account. Only a claimed row can be marked, and no browser role can read or write the nudge tables.
-- issue #4912 bundle C — nudge new explorers who haven't saved
-- (20290311004912_issue_4912_explorer_save_nudge.sql).
-- Run after the full migration chain on PostgreSQL 17, as supabase_admin.
-- Everything is rolled back. One transaction, so now() is one instant and the
-- window edges are exact. Two claims racing cannot be run here; the primary
-- key on (user_id, step) is what makes a second claim impossible, and N-7
-- tests that key and the advisory lock's presence.
--
--   N-1   objects: tables have RLS and no browser grants; sender functions are
--         SECURITY DEFINER, pinned search_path, service_role only; admin
--         functions are for authenticated, not anon
--   N-2   switch off: nobody but a listed test account is claimed, and
--         still_due is false for everyone else
--   N-3   no copy: nobody is claimed and no record is written
--   N-4   window edges: 24:00:00 and 47:59:59 in for step 24, 23:59:59 and
--         48:00:00 out; 72:00:00 and 95:59:59 in for step 72, 71:59:59 and
--         96:00:00 out; 60 h and 200 h never
--   N-5   stop signals, each alone: a saved card, a board save, a first
--         commitment (the app's activation mark, or the record itself: an
--         "I'm going", a ticket held, a paid order, a booking), an earlier
--         save since removed (the activity row); a journey row with no
--         activation, a card only seen or only swiped right, a "not going"
--         and an unpaid order do not stop
--   N-6   who: seed, not onboarded, unknown onboarding, Explorer side deleted,
--         staff/test accounts and an onboarding step under 6 hours ago are out
--   N-7   once only: a second claim returns nobody; the key refuses a second
--         row; the claim takes the advisory lock; a sent, skipped or failed
--         row is never claimed again however old, and never changes when the
--         person later saves or the window passes
--   N-8   daytime: hour 9 and 18 in, 8 and 19 out; the zone is the profile's
--         when valid, else the longitude's, else America/New_York; with GPS
--         off the chosen point decides the hour and the city, with GPS on the
--         last location does, and a chosen point alone is used
--   N-18  both messages: a person sent the first at 30 hours is claimed for
--         the second at 80 hours (a test account too, switch off), and a save
--         in between stops it
--   N-9   copy: the city's row wins, else the row for everyone else; limits
--         at exactly 65 / 180 / 120 / 2000 characters
--   N-10  push and email switches: push_enabled, the Marketing push chip,
--         email_enabled, suppressions by person and by address, any marketing
--         unsubscribe for the address whatever its case; a transactional
--         suppression and an SMS unsubscribe do not block email
--   N-11  mark: only a claimed row; sent needs a channel; a retry or an
--         abandoned claim is taken again after 31 minutes, not after 29,
--         with attempts counted; a row the run had no time for is taken at
--         once and not counted; an unknown push outcome bars email for good;
--         email_only bars push for good
--   N-12  closing: a claimed person who saves becomes skipped (saved); a
--         window that passes becomes failed (window_passed)
--   N-13  still_due: true when due; false after a save, after the Explorer
--         side is deleted, with the switch off, and for a row not claimed
--   N-14  limit: the window closing soonest first, whichever step; 0 is 1;
--         the limit is honoured and never more than 100
--   N-15  Admin: staff only (42501 for a non-staff person, revoked staff and
--         anon); copy validation, save, update, clear; counts cover 30 days;
--         test accounts by email, at most 20
--   N-16  the job and its registry row
--   N-17  deleting an account removes its records; deleting a city removes
--         its copy and blanks the record's city
--
-- Fails on revert: without the migration every block fails. With the flag
-- check removed N-2 fails; with either window bound moved N-4 fails; with any
-- has_saved arm removed N-5 fails; with the hour check removed N-8 fails; with
-- the state guard in mark removed N-11 fails.
\set ON_ERROR_STOP on

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %', p_msg; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

CREATE FUNCTION pg_temp.eq(p_got anyelement, p_want anyelement, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN RAISE EXCEPTION 'FAIL: % (got %, want %)', p_msg, p_got, p_want; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

CREATE FUNCTION pg_temp.u(p_tag text) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$$ SELECT md5('n4912:' || p_tag)::uuid $$;

-- A fixed-offset zone where it is p_hour o'clock right now.
CREATE FUNCTION pg_temp.zone_at(p_hour integer) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN o = 0 THEN 'Etc/GMT' WHEN o > 0 THEN 'Etc/GMT-' || o ELSE 'Etc/GMT+' || (-o) END
    FROM (SELECT ((p_hour - extract(hour FROM now() AT TIME ZONE 'UTC')::integer + 11 + 24) % 24) - 11 AS o) x
$$;

-- A longitude whose solar hour is p_hour right now (mid-hour, so rounding cannot tip it).
CREATE FUNCTION pg_temp.lng_at(p_hour integer) RETURNS double precision LANGUAGE sql STABLE AS $$
  SELECT ((((p_hour * 60 + 30) - (extract(hour FROM now() AT TIME ZONE 'UTC')::integer * 60
            + extract(minute FROM now() AT TIME ZONE 'UTC')::integer) + 720 + 1440) % 1440) - 720) / 4.0
$$;

-- Runs p_sql as p_user under p_role; answers its text result or ERR:<sqlstate>:<message>.
CREATE FUNCTION pg_temp.call(p_user uuid, p_role text, p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::text, ''), true);
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_user IS NULL THEN json_build_object('role', 'anon')::text
         ELSE json_build_object('sub', p_user, 'role', 'authenticated')::text END, true);
  BEGIN
    EXECUTE format('SET LOCAL ROLE %I', p_role);
    EXECUTE p_sql INTO v;
    RESET ROLE;
    RETURN v;
  EXCEPTION WHEN others THEN
    RESET ROLE;
    RETURN 'ERR:' || SQLSTATE || ':' || SQLERRM;
  END;
END $$;

BEGIN;

-- The claimer's own lock, so a job that fires now waits for this transaction.
SELECT pg_advisory_xact_lock(hashtext('issue_4912_explorer_save_nudge'));
LOCK TABLE public.explorer_save_nudge_sends IN SHARE ROW EXCLUSIVE MODE;

-- A person who signed up p_age ago, onboarded, where it is noon now.
CREATE FUNCTION pg_temp.person(p_tag text, p_age interval, p_email text DEFAULT NULL,
  p_onboarded boolean DEFAULT true, p_hour integer DEFAULT 12) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_email text := COALESCE(p_email, p_tag || '@n4912-people.com');
BEGIN
  INSERT INTO auth.users(id, email) VALUES (pg_temp.u(p_tag), v_email);
  INSERT INTO public.profiles(id, email, created_at, has_completed_onboarding, timezone)
  VALUES (pg_temp.u(p_tag), v_email, now() - p_age, p_onboarded, pg_temp.zone_at(p_hour))
  ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, created_at = EXCLUDED.created_at,
    has_completed_onboarding = EXCLUDED.has_completed_onboarding, timezone = EXCLUDED.timezone;
  RETURN pg_temp.u(p_tag);
END $$;

-- Claims, keeping every claimed row for the assertions that follow.
CREATE TEMP TABLE n4912_claims (run integer, pos bigint, doc jsonb) ON COMMIT DROP;
CREATE FUNCTION pg_temp.claim(p_run integer, p_limit integer DEFAULT 100) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE v jsonb; n integer;
BEGIN
  v := public.explorer_save_nudge_claim_due(p_limit);
  INSERT INTO n4912_claims SELECT p_run, o, e FROM jsonb_array_elements(v) WITH ORDINALITY AS x(e, o);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
CREATE FUNCTION pg_temp.got(p_run integer, p_tag text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT doc FROM n4912_claims WHERE run = p_run AND doc ->> 'userId' = pg_temp.u(p_tag)::text
$$;
CREATE FUNCTION pg_temp.sends(p_tag text, p_step integer) RETURNS public.explorer_save_nudge_sends LANGUAGE sql AS $$
  SELECT s FROM public.explorer_save_nudge_sends s WHERE s.user_id = pg_temp.u(p_tag) AND s.step = p_step
$$;
-- The address the claim gave the sender for a fixture person.
CREATE FUNCTION pg_temp.mail(p_tag text) RETURNS text LANGUAGE sql AS $$
  SELECT lower(btrim(COALESCE(NULLIF(btrim(p.email), ''), au.email)))
    FROM public.profiles p LEFT JOIN auth.users au ON au.id = p.id WHERE p.id = pg_temp.u(p_tag)
$$;
CREATE FUNCTION pg_temp.copy(p_city uuid, p_step integer, p_word text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.explorer_save_nudge_copy(city_id, step, push_title, push_body, email_subject, email_body)
  VALUES (p_city, p_step, p_word || ' title', p_word || ' body', p_word || ' subject', p_word || ' mail')
$$;

--------------------------------------------------------------------------------
-- N-1 objects
--------------------------------------------------------------------------------
DO $n1$
DECLARE r record;
BEGIN
  FOR r IN SELECT unnest(ARRAY['explorer_save_nudge_copy', 'explorer_save_nudge_sends',
                               'explorer_save_nudge_test_accounts']) AS t LOOP
    PERFORM pg_temp.ok((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = ('public.' || r.t)::regclass),
      'N-1 ' || r.t || ' has row level security');
    PERFORM pg_temp.eq((SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = r.t), 0::bigint,
      'N-1 ' || r.t || ' has no policy');
    PERFORM pg_temp.ok(NOT has_table_privilege('anon', 'public.' || r.t, 'SELECT,INSERT,UPDATE,DELETE')
      AND NOT has_table_privilege('authenticated', 'public.' || r.t, 'SELECT,INSERT,UPDATE,DELETE'),
      'N-1 ' || r.t || ' gives no browser role any access');
  END LOOP;
  FOR r IN SELECT p.oid, p.proname, p.prosecdef, p.proconfig FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('explorer_save_nudge_claim_due', 'explorer_save_nudge_mark',
                                'explorer_save_nudge_still_due', 'explorer_save_nudge_has_saved',
                                'explorer_save_nudge_email_only', 'explorer_save_nudge_email_allowed',
                                'explorer_save_nudge_push_allowed') LOOP  -- (hour_known and local_hour are plain helpers)
    PERFORM pg_temp.ok(r.prosecdef AND r.proconfig::text LIKE '%search_path=public, pg_temp%',
      'N-1 ' || r.proname || ' is SECURITY DEFINER with a pinned search_path');
    PERFORM pg_temp.ok(NOT has_function_privilege('anon', r.oid, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', r.oid, 'EXECUTE')
      AND has_function_privilege('service_role', r.oid, 'EXECUTE'),
      'N-1 ' || r.proname || ' is for the sender only');
  END LOOP;
  FOR r IN SELECT p.oid, p.proname, p.prosecdef FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('admin_explorer_save_nudge', 'admin_explorer_save_nudge_set_copy',
                                'admin_explorer_save_nudge_set_test_account') LOOP
    PERFORM pg_temp.ok(r.prosecdef AND has_function_privilege('authenticated', r.oid, 'EXECUTE')
      AND NOT has_function_privilege('anon', r.oid, 'EXECUTE'),
      'N-1 ' || r.proname || ' is for signed-in callers, not anon');
  END LOOP;
  PERFORM pg_temp.eq((SELECT is_enabled FROM public.feature_flags WHERE flag_key = 'explorer_save_nudge'), false,
    'N-1 the switch exists and is off');
  PERFORM pg_temp.ok(pg_get_functiondef('public.explorer_save_nudge_claim_due(integer)'::regprocedure)
      LIKE '%pg_advisory_xact_lock(hashtext(''issue_4912_explorer_save_nudge''))%',
    'N-7 the claim takes the advisory lock');
END $n1$;

--------------------------------------------------------------------------------
-- Fixture
--------------------------------------------------------------------------------
DO $fixture$
BEGIN
  PERFORM set_config('session_replication_role', 'replica', true);

  DELETE FROM public.explorer_save_nudge_copy;
  DELETE FROM public.explorer_save_nudge_test_accounts;

  INSERT INTO public.seeding_cities(id, google_place_id, name, country, center_lat, center_lng,
    bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng, is_live_for_consumers)
  VALUES (pg_temp.u('ca'), 'n4912-ca', 'Nudgeville4912', 'Testland', -59.5, 10.5, -60.0, 10.0, -59.0, 11.0, true),
         (pg_temp.u('cn'), 'n4912-cn', 'Notlive4912', 'Testland', -56.5, 10.5, -57.0, 10.0, -56.0, 11.0, false);

  -- Staff for the Admin gate.
  PERFORM pg_temp.person('staff', '40 days', 'staff@n4912-staff.com');
  PERFORM pg_temp.person('gone', '40 days', 'gone@n4912-staff.com');
  PERFORM pg_temp.person('plain', '40 days');
  INSERT INTO public.admin_users(email, role, status, accepted_at) VALUES
    ('staff@n4912-staff.com', 'admin', 'active', now()),
    ('gone@n4912-staff.com', 'admin', 'revoked', now());

  -- N-2: a listed test account (a test email, so "internal") and an ordinary person.
  PERFORM pg_temp.person('tester', '30 hours', 'test.tester@example.com');
  INSERT INTO public.explorer_save_nudge_test_accounts(user_id) VALUES (pg_temp.u('tester'));
  PERFORM pg_temp.person('ord', '30 hours');

  -- N-4 window edges.
  PERFORM pg_temp.person('e2359', interval '24 hours' - interval '1 second');
  PERFORM pg_temp.person('e24', '24 hours');
  PERFORM pg_temp.person('e4759', interval '48 hours' - interval '1 second');
  PERFORM pg_temp.person('e48', '48 hours');
  PERFORM pg_temp.person('e60', '60 hours');
  PERFORM pg_temp.person('e7159', interval '72 hours' - interval '1 second');
  PERFORM pg_temp.person('e72', '72 hours');
  PERFORM pg_temp.person('e9559', interval '96 hours' - interval '1 second');
  PERFORM pg_temp.person('e96', '96 hours');
  PERFORM pg_temp.person('e200', '200 hours');

  -- N-5 stop signals.
  PERFORM pg_temp.person('s_saved', '30 hours');
  INSERT INTO public.saved_card(profile_id, experience_id, card_data) VALUES (pg_temp.u('s_saved'), 'n4912-x', '{}');
  PERFORM pg_temp.person('s_board', '30 hours');
  INSERT INTO public.board_saved_cards(session_id, experience_id, card_data, saved_by)
  VALUES (pg_temp.u('sess'), 'n4912-x', '{}', pg_temp.u('s_board'));
  PERFORM pg_temp.person('s_other', '30 hours');  -- in the session, but somebody else completed the save
  PERFORM pg_temp.person('s_act', '30 hours');
  INSERT INTO public.person_journey(user_id, activated_at, activation_kind) VALUES (pg_temp.u('s_act'), now(), 'rsvp');
  PERFORM pg_temp.person('s_actnull', '30 hours');
  INSERT INTO public.person_journey(user_id, onboarding_furthest_step_at)
  VALUES (pg_temp.u('s_actnull'), now() - interval '6 hours');
  PERFORM pg_temp.person('s_ua', '30 hours');
  INSERT INTO public.user_activity(user_id, activity_type, title) VALUES (pg_temp.u('s_ua'), 'saved_card', 'x');
  PERFORM pg_temp.person('s_uaother', '30 hours');
  INSERT INTO public.user_activity(user_id, activity_type, title) VALUES (pg_temp.u('s_uaother'), 'joined_board', 'x');
  PERFORM pg_temp.person('s_em', '30 hours');
  INSERT INTO public.engagement_metrics(user_id, event_kind, container_key) VALUES (pg_temp.u('s_em'), 'saved', 'n4912');
  PERFORM pg_temp.person('s_seen', '30 hours');
  INSERT INTO public.engagement_metrics(user_id, event_kind, container_key) VALUES (pg_temp.u('s_seen'), 'seen_deck', 'n4912');

  -- Commitments, from the records themselves (no activation mark on any of these people).
  PERFORM pg_temp.person('s_rsvp', '30 hours');
  INSERT INTO public.event_rsvps(id, event_id, user_id, guest_name, rsvp_status, approval_status) VALUES (pg_temp.u('r1'), pg_temp.u('ev'), pg_temp.u('s_rsvp'), 'R One', 'going', 'pending');
  PERFORM pg_temp.person('s_rsvpno', '30 hours');
  INSERT INTO public.event_rsvps(id, event_id, user_id, guest_name, rsvp_status, approval_status) VALUES (pg_temp.u('r2'), pg_temp.u('ev'), pg_temp.u('s_rsvpno'), 'R Two', 'not_going', 'approved');
  PERFORM pg_temp.person('s_ticket', '30 hours');
  INSERT INTO public.tickets(id, order_id, ticket_type_id, event_id, qr_code, status, holder_user_id)
  VALUES (pg_temp.u('t1'), pg_temp.u('o0'), pg_temp.u('tt'), pg_temp.u('ev'), 'n4912-qr-1', 'valid', pg_temp.u('s_ticket'));
  PERFORM pg_temp.person('s_order', '30 hours');
  INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_email, buyer_name, buyer_phone_e164, payment_status, total_cents, currency)
  VALUES (pg_temp.u('o1'), pg_temp.u('ev'), pg_temp.u('s_order'), 's_order@n4912-people.com', 'S Order', '+447700900701', 'paid', 1000, 'NGN');
  PERFORM pg_temp.person('s_orderno', '30 hours');
  INSERT INTO public.orders(id, event_id, buyer_user_id, buyer_email, buyer_name, buyer_phone_e164, payment_status, total_cents, currency)
  VALUES (pg_temp.u('o2'), pg_temp.u('ev'), pg_temp.u('s_orderno'), 's_orderno@n4912-people.com', 'S No', '+447700900702', 'pending', 1000, 'NGN');
  PERFORM pg_temp.person('s_resv', '30 hours');
  INSERT INTO public.reservations(id, brand_id, venue_id, reserved_for, party_size, consumer_user_id)
  VALUES (pg_temp.u('v1'), pg_temp.u('brand'), pg_temp.u('venue'), now() + interval '2 days', 2, pg_temp.u('s_resv'));

  -- N-6 who.
  PERFORM pg_temp.person('x_seed', '30 hours');
  UPDATE public.profiles SET is_seed = true WHERE id = pg_temp.u('x_seed');
  PERFORM pg_temp.person('x_notonb', '30 hours', NULL, false);
  PERFORM pg_temp.person('x_nullonb', '30 hours', NULL, NULL);
  PERFORM pg_temp.person('x_deleted', '30 hours');
  UPDATE public.profiles SET explorer_deleted_at = now() WHERE id = pg_temp.u('x_deleted');
  PERFORM pg_temp.person('x_test', '30 hours', 'tester@example.com');
  PERFORM pg_temp.person('x_flag', '30 hours');
  INSERT INTO public.admin_internal_accounts(user_id, is_internal, reason, marked_by)
  VALUES (pg_temp.u('x_flag'), true, 'n4912 fixture', 'test');
  PERFORM pg_temp.person('x_onbnew', '30 hours');
  INSERT INTO public.person_journey(user_id, onboarding_furthest_step_at)
  VALUES (pg_temp.u('x_onbnew'), now() - interval '6 hours' + interval '1 second');

  -- N-8 daytime.
  PERFORM pg_temp.person('h8', '30 hours', NULL, true, 8);
  PERFORM pg_temp.person('h9', '30 hours', NULL, true, 9);
  PERFORM pg_temp.person('h18', '30 hours', NULL, true, 18);
  PERFORM pg_temp.person('h19', '30 hours', NULL, true, 19);
  PERFORM pg_temp.person('h3', '30 hours', NULL, true, 3);
  -- No zone: the longitude of the person's point decides.
  PERFORM pg_temp.person('lngday', '30 hours');
  UPDATE public.profiles SET timezone = NULL WHERE id = pg_temp.u('lngday');
  INSERT INTO public.user_map_settings(user_id, approximate_lat, approximate_lng)
  VALUES (pg_temp.u('lngday'), 1.0, pg_temp.lng_at(12));
  PERFORM pg_temp.person('lngnight', '30 hours');
  UPDATE public.profiles SET timezone = 'Not/AZone' WHERE id = pg_temp.u('lngnight');
  INSERT INTO public.user_map_settings(user_id, approximate_lat, approximate_lng)
  VALUES (pg_temp.u('lngnight'), 1.0, pg_temp.lng_at(2));
  -- A valid zone beats the longitude.
  PERFORM pg_temp.person('zonewins', '30 hours', NULL, true, 12);
  INSERT INTO public.user_map_settings(user_id, approximate_lat, approximate_lng)
  VALUES (pg_temp.u('zonewins'), 1.0, pg_temp.lng_at(2));
  -- Neither zone nor point: the hour is a guess (New York).
  PERFORM pg_temp.person('noclock', '30 hours');
  UPDATE public.profiles SET timezone = NULL WHERE id = pg_temp.u('noclock');
  -- Which point decides. City: the zone is set, so only the point's city is in question.
  PERFORM pg_temp.person('pt_a', '30 hours');   -- GPS off: the chosen point, not the last location
  INSERT INTO public.preferences(profile_id, use_gps_location, custom_lat, custom_lng) VALUES (pg_temp.u('pt_a'), false, -59.5, 10.5);
  INSERT INTO public.user_map_settings(user_id, approximate_lat, approximate_lng) VALUES (pg_temp.u('pt_a'), 1.0, 50.0);
  PERFORM pg_temp.person('pt_b', '30 hours');   -- GPS on: the last location, not the chosen point
  INSERT INTO public.preferences(profile_id, use_gps_location, custom_lat, custom_lng) VALUES (pg_temp.u('pt_b'), true, -59.5, 10.5);
  INSERT INTO public.user_map_settings(user_id, approximate_lat, approximate_lng) VALUES (pg_temp.u('pt_b'), 1.0, 50.0);
  PERFORM pg_temp.person('pt_c', '30 hours');   -- GPS on, no last location: the chosen point
  INSERT INTO public.preferences(profile_id, use_gps_location, custom_lat, custom_lng) VALUES (pg_temp.u('pt_c'), true, -59.5, 10.5);
  -- Hour: no zone, so the deciding point's longitude sets it.
  PERFORM pg_temp.person('pt_d', '30 hours');   -- GPS off: chosen point in daytime, last location at night
  UPDATE public.profiles SET timezone = NULL WHERE id = pg_temp.u('pt_d');
  INSERT INTO public.preferences(profile_id, use_gps_location, custom_lat, custom_lng) VALUES (pg_temp.u('pt_d'), false, 1.0, pg_temp.lng_at(12));
  INSERT INTO public.user_map_settings(user_id, approximate_lat, approximate_lng) VALUES (pg_temp.u('pt_d'), 1.0, pg_temp.lng_at(2));
  PERFORM pg_temp.person('pt_e', '30 hours');   -- GPS on: last location at night, chosen point in daytime
  UPDATE public.profiles SET timezone = NULL WHERE id = pg_temp.u('pt_e');
  INSERT INTO public.preferences(profile_id, use_gps_location, custom_lat, custom_lng) VALUES (pg_temp.u('pt_e'), true, 1.0, pg_temp.lng_at(12));
  INSERT INTO public.user_map_settings(user_id, approximate_lat, approximate_lng) VALUES (pg_temp.u('pt_e'), 1.0, pg_temp.lng_at(2));

  -- N-9 copy: a person in the city (chosen point, GPS off), at each step.
  PERFORM pg_temp.person('c_city24', '30 hours');
  INSERT INTO public.preferences(profile_id, use_gps_location, custom_lat, custom_lng)
  VALUES (pg_temp.u('c_city24'), false, -59.5, 10.5);
  PERFORM pg_temp.person('c_city72', '80 hours');
  INSERT INTO public.preferences(profile_id, use_gps_location, custom_lat, custom_lng)
  VALUES (pg_temp.u('c_city72'), false, -59.5, 10.5);
  PERFORM pg_temp.person('c_notlive', '30 hours');
  INSERT INTO public.preferences(profile_id, use_gps_location, custom_lat, custom_lng)
  VALUES (pg_temp.u('c_notlive'), false, -56.5, 10.5);

  -- N-10 switches.
  PERFORM pg_temp.person('p_pushoff', '30 hours');
  INSERT INTO public.notification_preferences(user_id, push_enabled) VALUES (pg_temp.u('p_pushoff'), false);
  PERFORM pg_temp.person('p_chip', '30 hours');
  INSERT INTO public.notification_channel_prefs(user_id, category_key, channel, enabled)
  VALUES (pg_temp.u('p_chip'), 'marketing', 'push', false);
  PERFORM pg_temp.person('p_mktfalse', '30 hours');  -- the legacy marketing column is not a switch here
  INSERT INTO public.notification_preferences(user_id, marketing) VALUES (pg_temp.u('p_mktfalse'), false);
  PERFORM pg_temp.person('p_emailoff', '30 hours');
  INSERT INTO public.notification_preferences(user_id, email_enabled) VALUES (pg_temp.u('p_emailoff'), false);
  PERFORM pg_temp.person('p_suppu', '30 hours');
  INSERT INTO public.channel_suppressions(user_id, channel, scope, reason)
  VALUES (pg_temp.u('p_suppu'), 'email', 'marketing', 'unsubscribe');
  PERFORM pg_temp.person('p_suppc', '30 hours', 'P_SuppC@N4912-People.com');
  INSERT INTO public.channel_suppressions(contact, channel, scope, reason)
  VALUES ('p_suppc@n4912-people.com', 'email', 'all', 'bounce');
  PERFORM pg_temp.person('p_suppsp', '30 hours');   -- a suppressed address stored with capitals and spaces
  INSERT INTO public.channel_suppressions(contact, channel, scope, reason)
  VALUES (' P_SuppSp@N4912-People.com ', 'email', 'marketing', 'unsubscribe');
  PERFORM pg_temp.person('p_suppsms', '30 hours');  -- the same address suppressed for texts only
  INSERT INTO public.channel_suppressions(contact, channel, scope, reason)
  VALUES ('p_suppsms@n4912-people.com', 'sms', 'all', 'stop_keyword');
  PERFORM pg_temp.person('p_supptx', '30 hours');
  INSERT INTO public.channel_suppressions(user_id, channel, scope, reason)
  VALUES (pg_temp.u('p_supptx'), 'email', 'transactional', 'manual');
  PERFORM pg_temp.person('p_unsub', '30 hours', 'P_Unsub@N4912-People.com');
  INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope)
  VALUES (' p_UNSUB@n4912-people.com ', 'email', 'global');
  PERFORM pg_temp.person('p_unsubbrand', '30 hours');
  INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope, brand_id)
  VALUES ('p_unsubbrand@n4912-people.com', 'all', 'brand', pg_temp.u('brand'));
  PERFORM pg_temp.person('p_unsubsms', '30 hours');
  INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope)
  VALUES ('p_unsubsms@n4912-people.com', 'sms', 'global');
  PERFORM pg_temp.person('p_bad', '30 hours', 'not-an-email');
  PERFORM pg_temp.person('p_authmail', '30 hours', 'Auth.Only@N4912-People.com');
  UPDATE public.profiles SET email = '  ' WHERE id = pg_temp.u('p_authmail');
  -- The profile's address and the sign-in address differ.
  PERFORM pg_temp.person('p_two', '30 hours', 'two.profile@n4912-people.com');
  UPDATE auth.users SET email = 'two.signin@n4912-people.com' WHERE id = pg_temp.u('p_two');
  PERFORM pg_temp.person('p_twou', '30 hours', 'twou.profile@n4912-people.com');
  UPDATE auth.users SET email = 'twou.signin@n4912-people.com' WHERE id = pg_temp.u('p_twou');
  INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope) VALUES ('twou.profile@n4912-people.com', 'email', 'global');
  PERFORM pg_temp.person('p_twoa', '30 hours', 'twoa.profile@n4912-people.com');
  UPDATE auth.users SET email = 'twoa.signin@n4912-people.com' WHERE id = pg_temp.u('p_twoa');
  INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope) VALUES ('twoa.signin@n4912-people.com', 'email', 'global');
  PERFORM pg_temp.person('p_nomail', '30 hours');
  UPDATE public.profiles SET email = NULL WHERE id = pg_temp.u('p_nomail');
  UPDATE auth.users SET email = NULL WHERE id = pg_temp.u('p_nomail');

  PERFORM set_config('session_replication_role', 'origin', true);
END $fixture$;

--------------------------------------------------------------------------------
-- N-3 no copy, then N-2 switch off
--------------------------------------------------------------------------------
DO $n3$
BEGIN
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'explorer_save_nudge';
  PERFORM pg_temp.eq(pg_temp.claim(1), 0, 'N-3 with no copy nobody is claimed');
  PERFORM pg_temp.eq((SELECT count(*) FROM public.explorer_save_nudge_sends), 0::bigint,
    'N-3 with no copy no record is written');
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'explorer_save_nudge';

  PERFORM pg_temp.copy(NULL, 24, 'everyone24');
  PERFORM pg_temp.copy(NULL, 72, 'everyone72');
  PERFORM pg_temp.copy(pg_temp.u('ca'), 24, 'city24');

  PERFORM pg_temp.eq(pg_temp.claim(2), 1, 'N-2 with the switch off only the test account is claimed');
  PERFORM pg_temp.ok(pg_temp.got(2, 'tester') IS NOT NULL, 'N-2 the claimed one is the test account, staff email and all');
  PERFORM pg_temp.ok(public.explorer_save_nudge_still_due(pg_temp.u('tester'), 24),
    'N-13 a claimed test account is still due with the switch off');
  DELETE FROM public.feature_flags WHERE flag_key = 'explorer_save_nudge';
  PERFORM pg_temp.eq(pg_temp.claim(3), 0, 'N-2 a missing switch row is off');
  INSERT INTO public.feature_flags(flag_key, is_enabled) VALUES ('explorer_save_nudge', true);
END $n3$;

--------------------------------------------------------------------------------
-- N-14 limit, then the main claim
--------------------------------------------------------------------------------
DO $main$
DECLARE v jsonb;
BEGIN
  -- e9559 (second message) and e4759 (first message) each have one second left.
  PERFORM pg_temp.eq(pg_temp.claim(4, 0), 1, 'N-14 a limit of 0 claims one');
  PERFORM pg_temp.eq(pg_temp.claim(5, 1), 1, 'N-14 a limit of 1 claims one');
  PERFORM pg_temp.ok((pg_temp.got(4, 'e9559') IS NOT NULL AND pg_temp.got(5, 'e4759') IS NOT NULL)
      OR (pg_temp.got(4, 'e4759') IS NOT NULL AND pg_temp.got(5, 'e9559') IS NOT NULL),
    'N-14 the two windows closing soonest go first, one from each step: neither step starves the other');
  PERFORM pg_temp.eq(pg_temp.claim(51, 2), 2, 'N-14 a limit of 2 claims two');
  PERFORM pg_temp.ok(pg_temp.got(51, 'c_city72') IS NOT NULL AND pg_temp.got(51, 'e24') IS NULL,
    'N-14 then by time left: the second message with 16 hours left before a first message with 24');
  UPDATE n4912_claims SET run = 5 WHERE run = 51;
  PERFORM pg_temp.claim(6);
  -- The claim hands people over in the order they should be worked: least time left first.
  PERFORM pg_temp.ok((SELECT count(*) > 20 AND bool_and(pos = want) FROM (
      SELECT c.pos, row_number() OVER (ORDER BY (c.doc ->> 'signedUpAt')::timestamptz
               + make_interval(hours => (c.doc ->> 'step')::integer + 24), (c.doc ->> 'userId')::uuid) AS want
        FROM n4912_claims c WHERE c.run = 6) o),
    'N-14 the claim lists people least time left first');
  -- From here "claimed" means in any of runs 4 to 6.
  UPDATE n4912_claims SET run = 6 WHERE run IN (4, 5);

  -- N-4
  PERFORM pg_temp.ok(pg_temp.got(6, 'e2359') IS NULL, 'N-4 23:59:59 after sign-up is too early');
  PERFORM pg_temp.eq((pg_temp.got(6, 'e24') ->> 'step')::integer, 24, 'N-4 exactly 24 hours is step 24');
  PERFORM pg_temp.eq((pg_temp.got(6, 'e4759') ->> 'step')::integer, 24, 'N-4 47:59:59 is still step 24');
  PERFORM pg_temp.ok(pg_temp.got(6, 'e48') IS NULL, 'N-4 exactly 48 hours is past step 24');
  PERFORM pg_temp.ok(pg_temp.got(6, 'e60') IS NULL, 'N-4 60 hours is between the steps');
  PERFORM pg_temp.ok(pg_temp.got(6, 'e7159') IS NULL, 'N-4 71:59:59 is too early for step 72');
  PERFORM pg_temp.eq((pg_temp.got(6, 'e72') ->> 'step')::integer, 72, 'N-4 exactly 72 hours is step 72');
  PERFORM pg_temp.eq((pg_temp.got(6, 'e9559') ->> 'step')::integer, 72, 'N-4 95:59:59 is still step 72');
  PERFORM pg_temp.ok(pg_temp.got(6, 'e96') IS NULL, 'N-4 exactly 96 hours is past step 72');
  PERFORM pg_temp.ok(pg_temp.got(6, 'e200') IS NULL, 'N-4 an old account is never claimed');
  PERFORM pg_temp.ok(pg_temp.got(6, 'ord') IS NOT NULL, 'N-2 with the switch on an ordinary person is claimed');

  -- N-5
  PERFORM pg_temp.ok(pg_temp.got(6, 's_saved') IS NULL, 'N-5 a saved card stops the nudge');
  PERFORM pg_temp.ok(pg_temp.got(6, 's_board') IS NULL, 'N-5 a board save they completed stops it');
  PERFORM pg_temp.ok(pg_temp.got(6, 's_other') IS NOT NULL, 'N-5 somebody else''s board save does not');
  PERFORM pg_temp.ok(pg_temp.got(6, 's_act') IS NULL, 'N-5 a first commitment stops it');
  PERFORM pg_temp.ok(pg_temp.got(6, 's_actnull') IS NOT NULL,
    'N-5 a journey row with no activation does not (and onboarding exactly 6 hours ago is old enough)');
  PERFORM pg_temp.ok(pg_temp.got(6, 's_ua') IS NULL, 'N-5 a save since removed stops it (activity row)');
  PERFORM pg_temp.ok(pg_temp.got(6, 's_uaother') IS NOT NULL, 'N-5 another kind of activity does not');
  PERFORM pg_temp.ok(pg_temp.got(6, 's_em') IS NOT NULL,
    'N-5 a right swipe alone does not: the app records it before the save is tried, so it is not proof of a save');
  PERFORM pg_temp.ok(pg_temp.got(6, 's_seen') IS NOT NULL, 'N-5 a card only seen does not');
  PERFORM pg_temp.ok(pg_temp.got(6, 's_rsvp') IS NULL, 'N-5 an "I''m going" stops it, with no activation mark');
  PERFORM pg_temp.ok(pg_temp.got(6, 's_rsvpno') IS NOT NULL, 'N-5 a "not going" does not');
  PERFORM pg_temp.ok(pg_temp.got(6, 's_ticket') IS NULL, 'N-5 a ticket held stops it');
  PERFORM pg_temp.ok(pg_temp.got(6, 's_order') IS NULL, 'N-5 a paid order stops it');
  PERFORM pg_temp.ok(pg_temp.got(6, 's_orderno') IS NOT NULL, 'N-5 an order never paid does not');
  PERFORM pg_temp.ok(pg_temp.got(6, 's_resv') IS NULL, 'N-5 a booking stops it');

  -- N-6
  PERFORM pg_temp.ok(pg_temp.got(6, 'x_seed') IS NULL, 'N-6 a seed account is out');
  PERFORM pg_temp.ok(pg_temp.got(6, 'x_notonb') IS NULL, 'N-6 not onboarded is out');
  PERFORM pg_temp.ok(pg_temp.got(6, 'x_nullonb') IS NULL, 'N-6 unknown onboarding is out');
  PERFORM pg_temp.ok(pg_temp.got(6, 'x_deleted') IS NULL, 'N-6 a deleted Explorer side is out');
  PERFORM pg_temp.ok(pg_temp.got(6, 'x_test') IS NULL, 'N-6 a test email is out');
  PERFORM pg_temp.ok(pg_temp.got(6, 'x_flag') IS NULL, 'N-6 an account flagged internal is out');
  PERFORM pg_temp.ok(pg_temp.got(6, 'x_onbnew') IS NULL, 'N-6 onboarding under 6 hours ago is out');

  -- N-8
  PERFORM pg_temp.ok(pg_temp.got(6, 'h8') IS NULL, 'N-8 08:00 is too early');
  PERFORM pg_temp.ok(pg_temp.got(6, 'h9') IS NOT NULL, 'N-8 09:00 is in');
  PERFORM pg_temp.ok(pg_temp.got(6, 'h18') IS NOT NULL, 'N-8 18:00 is in');
  PERFORM pg_temp.ok(pg_temp.got(6, 'h19') IS NULL, 'N-8 19:00 is too late');
  PERFORM pg_temp.ok(pg_temp.got(6, 'h3') IS NULL, 'N-8 the night is out');
  PERFORM pg_temp.ok(pg_temp.got(6, 'lngday') IS NOT NULL, 'N-8 no zone: daytime by longitude is in');
  PERFORM pg_temp.ok(pg_temp.got(6, 'lngnight') IS NULL, 'N-8 an invalid zone: night by longitude is out');
  PERFORM pg_temp.ok(pg_temp.got(6, 'zonewins') IS NOT NULL, 'N-8 a valid zone beats the longitude');
  PERFORM pg_temp.eq(pg_temp.got(6, 'noclock') IS NOT NULL,
    public.explorer_save_nudge_local_hour(now(), NULL, NULL) BETWEEN 9 AND 18,
    'N-8 no zone and no point: claimed only in New York''s daytime');
  PERFORM pg_temp.ok(pg_temp.got(6, 'noclock') IS NULL OR
    (NOT (pg_temp.got(6, 'noclock') ->> 'pushAllowed')::boolean AND (pg_temp.got(6, 'noclock') ->> 'emailAllowed')::boolean),
    'N-8 and then by email only: nobody is pushed at a guessed hour');
  PERFORM pg_temp.eq((pg_temp.got(6, 'lngday') ->> 'pushAllowed')::boolean, true, 'N-8 a point with no zone is enough to push');
  PERFORM pg_temp.eq(pg_temp.got(6, 'pt_a') ->> 'cityId', pg_temp.u('ca')::text, 'N-8 GPS off: the chosen point is the city');
  PERFORM pg_temp.ok(pg_temp.got(6, 'pt_b') -> 'cityId' = 'null'::jsonb, 'N-8 GPS on: the last location is the city, not the chosen point');
  PERFORM pg_temp.eq(pg_temp.got(6, 'pt_c') ->> 'cityId', pg_temp.u('ca')::text, 'N-8 GPS on with no last location: the chosen point');
  PERFORM pg_temp.ok(pg_temp.got(6, 'pt_d') IS NOT NULL, 'N-8 GPS off: the chosen point sets the hour (daytime there, night at the last location)');
  PERFORM pg_temp.ok(pg_temp.got(6, 'pt_e') IS NULL, 'N-8 GPS on: the last location sets the hour (night there, daytime at the chosen point)');
  PERFORM pg_temp.eq((SELECT count(*) FROM public.explorer_save_nudge_sends s WHERE s.user_id = pg_temp.u('h3')),
    0::bigint, 'N-8 a person in their night has no record, so nothing counts against them');

  -- N-9
  v := pg_temp.got(6, 'c_city24');
  PERFORM pg_temp.eq(v ->> 'pushTitle', 'city24 title', 'N-9 the city''s copy wins');
  PERFORM pg_temp.eq(v ->> 'cityId', pg_temp.u('ca')::text, 'N-9 the claim names the city');
  PERFORM pg_temp.eq(pg_temp.got(6, 'c_city72') ->> 'emailSubject', 'everyone72 subject',
    'N-9 a city with no copy for the step gets the copy for everyone else');
  PERFORM pg_temp.eq(pg_temp.got(6, 'c_notlive') ->> 'pushBody', 'everyone24 body',
    'N-9 a person in a city that is not live gets the copy for everyone else');
  PERFORM pg_temp.ok(pg_temp.got(6, 'c_notlive') -> 'cityId' = 'null'::jsonb, 'N-9 and has no city');
  v := pg_temp.got(6, 'ord');
  PERFORM pg_temp.ok(v ?& ARRAY['userId', 'step', 'cityId', 'signedUpAt', 'attempts', 'pushTitle', 'pushBody',
      'emailSubject', 'emailBody', 'email', 'pushAllowed', 'emailAllowed'], 'N-9 the claim carries every field the sender reads');
  PERFORM pg_temp.eq(v ->> 'signedUpAt',
    to_char((now() - interval '30 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'N-9 signedUpAt is UTC text');
  PERFORM pg_temp.eq((v ->> 'attempts')::integer, 1, 'N-9 the first claim is attempt 1');

  -- N-10
  PERFORM pg_temp.ok((v ->> 'pushAllowed')::boolean AND (v ->> 'emailAllowed')::boolean,
    'N-10 with no settings both push and email are allowed');
  PERFORM pg_temp.eq(v ->> 'email', 'ord@n4912-people.com', 'N-10 the email is the profile''s');
  PERFORM pg_temp.eq((pg_temp.got(6, 'p_pushoff') ->> 'pushAllowed')::boolean, false, 'N-10 push switched off');
  PERFORM pg_temp.eq((pg_temp.got(6, 'p_pushoff') ->> 'emailAllowed')::boolean, true, 'N-10 push off leaves email allowed');
  PERFORM pg_temp.eq((pg_temp.got(6, 'p_chip') ->> 'pushAllowed')::boolean, false, 'N-10 the Marketing push chip off');
  PERFORM pg_temp.eq((pg_temp.got(6, 'p_mktfalse') ->> 'pushAllowed')::boolean, true,
    'N-10 the old marketing column (no toggle in the app) does not block push');
  PERFORM pg_temp.eq((pg_temp.got(6, 'p_emailoff') ->> 'emailAllowed')::boolean, false, 'N-10 email switched off');
  PERFORM pg_temp.eq((pg_temp.got(6, 'p_suppu') ->> 'emailAllowed')::boolean, false, 'N-10 a suppression on the person');
  PERFORM pg_temp.eq((pg_temp.got(6, 'p_suppc') ->> 'emailAllowed')::boolean, false,
    'N-10 a suppression on the address, whatever the profile''s case');
  PERFORM pg_temp.eq((pg_temp.got(6, 'p_suppsp') ->> 'emailAllowed')::boolean, false,
    'N-10 a suppression stored with capitals and spaces');
  PERFORM pg_temp.eq((pg_temp.got(6, 'p_suppsms') ->> 'emailAllowed')::boolean, true,
    'N-10 a suppression for texts does not block email');
  PERFORM pg_temp.eq((pg_temp.got(6, 'p_supptx') ->> 'emailAllowed')::boolean, true,
    'N-10 a transactional suppression does not block this email');
  PERFORM pg_temp.eq((pg_temp.got(6, 'p_unsub') ->> 'emailAllowed')::boolean, false,
    'N-10 an unsubscribe for the address, whatever its case or spacing');
  PERFORM pg_temp.eq((pg_temp.got(6, 'p_unsubbrand') ->> 'emailAllowed')::boolean, false,
    'N-10 an unsubscribe from one brand also stops this email');
  PERFORM pg_temp.eq((pg_temp.got(6, 'p_unsubsms') ->> 'emailAllowed')::boolean, true,
    'N-10 an SMS unsubscribe does not');
  PERFORM pg_temp.eq((pg_temp.got(6, 'p_bad') ->> 'emailAllowed')::boolean, false, 'N-10 a malformed address');
  PERFORM pg_temp.eq(pg_temp.got(6, 'p_authmail') ->> 'email', 'auth.only@n4912-people.com',
    'N-10 a blank profile email falls back to the sign-in email, lower case');
  PERFORM pg_temp.eq(pg_temp.got(6, 'p_two') ->> 'email', 'two.profile@n4912-people.com',
    'N-10 when the two differ the profile''s address is used, not the sign-in one');
  PERFORM pg_temp.eq((pg_temp.got(6, 'p_twou') ->> 'emailAllowed')::boolean, false,
    'N-10 an unsubscribe on the profile''s address stops the email');
  PERFORM pg_temp.eq((pg_temp.got(6, 'p_twoa') ->> 'emailAllowed')::boolean, true,
    'N-10 an unsubscribe on the sign-in address alone does not: it is not the address written to');
  PERFORM pg_temp.eq((pg_temp.got(6, 'p_nomail') ->> 'emailAllowed')::boolean, false, 'N-10 no email at all');
  PERFORM pg_temp.ok(pg_temp.got(6, 'p_nomail') -> 'email' = 'null'::jsonb, 'N-10 and the claim carries none');

  -- N-7
  PERFORM pg_temp.eq(pg_temp.claim(7), 0, 'N-7 a second claim returns nobody');
  BEGIN
    INSERT INTO public.explorer_save_nudge_sends(user_id, step, state) VALUES (pg_temp.u('ord'), 24, 'claimed');
    PERFORM pg_temp.ok(false, 'N-7 a second record for a person and step must be refused');
  EXCEPTION WHEN unique_violation THEN
    PERFORM pg_temp.ok(true, 'N-7 the key refuses a second record for a person and step');
  END;
END $main$;

--------------------------------------------------------------------------------
-- N-11 mark, N-12 closing, N-13 still_due
--------------------------------------------------------------------------------
DO $mark$
DECLARE s public.explorer_save_nudge_sends;
BEGIN
  PERFORM pg_temp.ok(public.explorer_save_nudge_still_due(pg_temp.u('ord'), 24), 'N-13 a claimed person with no save is still due');
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_still_due(pg_temp.u('ord'), 72), 'N-13 a step that was not claimed is not due');
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_still_due(pg_temp.u('e200'), 24), 'N-13 a person never claimed is not due');

  BEGIN
    PERFORM public.explorer_save_nudge_mark(pg_temp.u('ord'), 24, 'sent', NULL, NULL);
    PERFORM pg_temp.ok(false, 'N-11 sent with no channel must be refused');
  EXCEPTION WHEN invalid_parameter_value THEN PERFORM pg_temp.ok(true, 'N-11 sent with no channel is refused');
  END;
  BEGIN
    PERFORM public.explorer_save_nudge_mark(pg_temp.u('ord'), 24, 'claimed', NULL, NULL);
    PERFORM pg_temp.ok(false, 'N-11 an unknown state must be refused');
  EXCEPTION WHEN invalid_parameter_value THEN PERFORM pg_temp.ok(true, 'N-11 an unknown state is refused');
  END;
  BEGIN
    PERFORM public.explorer_save_nudge_mark(pg_temp.u('ord'), 24, 'sent', 'sms', NULL);
    PERFORM pg_temp.ok(false, 'N-11 an unknown channel must be refused');
  EXCEPTION WHEN invalid_parameter_value THEN PERFORM pg_temp.ok(true, 'N-11 an unknown channel is refused');
  END;

  PERFORM pg_temp.ok(public.explorer_save_nudge_mark(pg_temp.u('ord'), 24, 'sent', 'push', NULL), 'N-11 a claimed row is marked sent');
  s := pg_temp.sends('ord', 24);
  PERFORM pg_temp.ok(s.state = 'sent' AND s.channel = 'push' AND s.finished_at IS NOT NULL, 'N-11 sent keeps its channel and time');
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_mark(pg_temp.u('ord'), 24, 'failed', NULL, 'late'), 'N-11 a row already sent cannot be marked again');
  PERFORM pg_temp.eq((pg_temp.sends('ord', 24)).state, 'sent', 'N-11 and it stays sent');
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_still_due(pg_temp.u('ord'), 24), 'N-13 a sent step is no longer due');
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_mark(pg_temp.u('e200'), 24, 'skipped', NULL, 'x'), 'N-11 a person with no record is not marked');

  -- retry
  PERFORM public.explorer_save_nudge_mark(pg_temp.u('e24'), 24, 'retry', NULL, 'push_provider_rate_limited');
  PERFORM public.explorer_save_nudge_mark(pg_temp.u('h9'), 24, 'retry', NULL, 'push_outcome_unknown');
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_mark(pg_temp.u('e24'), 24, 'sent', 'push', NULL),
    'N-11 a row handed back for retry cannot be marked until it is claimed again');
  PERFORM public.explorer_save_nudge_mark(pg_temp.u('p_two'), 24, 'retry', NULL, 'push_provider_rate_limited');  -- handed back just now
  UPDATE public.explorer_save_nudge_sends SET claimed_at = now() - interval '31 minutes'
   WHERE user_id IN (pg_temp.u('e24'), pg_temp.u('h9'));
  -- A row the run had no time for.
  PERFORM public.explorer_save_nudge_mark(pg_temp.u('pt_a'), 24, 'retry', NULL, 'run_budget');
  -- Email only from here on.
  PERFORM pg_temp.ok(public.explorer_save_nudge_email_only(pg_temp.u('pt_c'), 24, pg_temp.mail('pt_c')), 'N-11 a claimed row is barred from push');
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_email_only(pg_temp.u('ord'), 24, pg_temp.mail('ord')), 'N-11 a row that is not claimed is not barred (and nothing may be sent)');
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_email_only(pg_temp.u('e200'), 24, pg_temp.mail('e200')), 'N-11 nor is a person with no record');
  PERFORM public.explorer_save_nudge_mark(pg_temp.u('pt_c'), 24, 'retry', NULL, 'email_provider_unavailable');
  UPDATE public.explorer_save_nudge_sends SET claimed_at = now() - interval '31 minutes' WHERE user_id = pg_temp.u('pt_c');
  -- N-7 finished rows, however old: sent (ord, who also saves; p_mktfalse, who does not),
  -- skipped (s_seen, below), failed (c_notlive).
  PERFORM public.explorer_save_nudge_mark(pg_temp.u('p_mktfalse'), 24, 'sent', 'push', NULL);
  -- A row handed back is not "claimed": it cannot be barred or sent until it is claimed again.
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_email_only(pg_temp.u('p_two'), 24, pg_temp.mail('p_two')), 'N-11 a row handed back for retry is not barred from push');
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_still_due(pg_temp.u('p_two'), 24), 'N-13 a row handed back for retry is not due until it is claimed again');
  PERFORM public.explorer_save_nudge_mark(pg_temp.u('c_notlive'), 24, 'failed', NULL, 'push_provider_request_invalid');
  -- N-12 a row handed back whose owner then saves.
  PERFORM public.explorer_save_nudge_mark(pg_temp.u('p_chip'), 24, 'retry', NULL, 'push_provider_rate_limited');
  INSERT INTO public.saved_card(profile_id, experience_id, card_data) VALUES (pg_temp.u('p_chip'), 'n4912-chip', '{}');
  PERFORM public.explorer_save_nudge_mark(pg_temp.u('s_seen'), 24, 'skipped', 'email', 'no_channel');
  PERFORM pg_temp.ok((pg_temp.sends('s_seen', 24)).channel IS NULL, 'N-11 only a sent row keeps a channel');
  -- abandoned claims
  UPDATE public.explorer_save_nudge_sends SET claimed_at = now() - interval '29 minutes' WHERE user_id = pg_temp.u('h18');
  UPDATE public.explorer_save_nudge_sends SET claimed_at = now() - interval '31 minutes' WHERE user_id = pg_temp.u('lngday');
  -- N-12
  INSERT INTO public.saved_card(profile_id, experience_id, card_data) VALUES (pg_temp.u('e4759'), 'n4912-late', '{}');
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_still_due(pg_temp.u('e4759'), 24), 'N-13 a save after the claim ends it');
  UPDATE public.profiles SET created_at = now() - interval '48 hours' WHERE id = pg_temp.u('s_other');
  UPDATE public.profiles SET created_at = now() - interval '96 hours' WHERE id = pg_temp.u('e72');
  PERFORM public.explorer_save_nudge_mark(pg_temp.u('e72'), 72, 'retry', NULL, 'email_provider_500');

  UPDATE public.explorer_save_nudge_sends SET claimed_at = now() - interval '2 hours'
   WHERE user_id IN (pg_temp.u('ord'), pg_temp.u('s_seen'), pg_temp.u('c_notlive'), pg_temp.u('p_mktfalse'));
  -- ord also saves after being sent the first message.
  INSERT INTO public.saved_card(profile_id, experience_id, card_data) VALUES (pg_temp.u('ord'), 'n4912-ord', '{}');

  PERFORM pg_temp.eq(pg_temp.claim(8), 5,
    'N-11 taken again: two retries and an abandoned claim after 31 minutes, the email-only row, and the row the run had no time for');
  PERFORM pg_temp.ok(pg_temp.got(8, 'p_two') IS NULL, 'N-11 a row handed back just now waits its 30 minutes');
  PERFORM pg_temp.eq((pg_temp.got(8, 'pt_a') ->> 'attempts')::integer, 1, 'N-11 a row the run had no time for is taken at once and not counted');
  PERFORM pg_temp.eq((pg_temp.got(8, 'pt_c') ->> 'pushAllowed')::boolean, false, 'N-11 once an email was about to be tried the row may not push');
  PERFORM pg_temp.eq((pg_temp.got(8, 'pt_c') ->> 'emailAllowed')::boolean, true, 'N-11 but may email again');
  PERFORM pg_temp.ok((pg_temp.sends('ord', 24)).state = 'sent' AND (pg_temp.sends('ord', 24)).channel = 'push',
    'N-7 a sent row two hours old is not claimed again, and stays sent after the person saves');
  PERFORM pg_temp.ok(pg_temp.got(8, 'p_mktfalse') IS NULL AND (pg_temp.sends('p_mktfalse', 24)).state = 'sent'
      AND (pg_temp.sends('p_mktfalse', 24)).attempts = 1,
    'N-7 a person sent a message two hours ago, with nothing saved and the window still open, is not claimed again');
  PERFORM pg_temp.ok((pg_temp.sends('s_seen', 24)).state = 'skipped' AND (pg_temp.sends('s_seen', 24)).reason = 'no_channel',
    'N-7 a skipped row two hours old is not claimed again');
  PERFORM pg_temp.ok((pg_temp.sends('c_notlive', 24)).state = 'failed' AND (pg_temp.sends('c_notlive', 24)).reason = 'push_provider_request_invalid',
    'N-7 a failed row two hours old is not claimed again');
  PERFORM pg_temp.ok(pg_temp.got(8, 'ord') IS NULL AND pg_temp.got(8, 's_seen') IS NULL AND pg_temp.got(8, 'c_notlive') IS NULL,
    'N-7 none of the three is in the claim');
  PERFORM pg_temp.ok((pg_temp.sends('p_chip', 24)).state = 'skipped' AND (pg_temp.sends('p_chip', 24)).reason = 'saved',
    'N-12 a row handed back whose owner saved is closed as skipped (saved)');
  PERFORM pg_temp.eq((pg_temp.got(8, 'e24') ->> 'attempts')::integer, 2, 'N-11 a retry counts its attempts');
  PERFORM pg_temp.eq((pg_temp.got(8, 'e24') ->> 'emailAllowed')::boolean, true, 'N-11 an ordinary retry may still email');
  PERFORM pg_temp.eq((pg_temp.got(8, 'h9') ->> 'emailAllowed')::boolean, false, 'N-11 after an unknown push outcome the row may not email');
  PERFORM pg_temp.eq((pg_temp.got(8, 'h9') ->> 'pushAllowed')::boolean, true, 'N-11 but may push again');
  PERFORM pg_temp.ok(pg_temp.got(8, 'lngday') IS NOT NULL AND pg_temp.got(8, 'h18') IS NULL, 'N-11 31 minutes abandoned is taken, 29 is not');
  PERFORM pg_temp.eq((pg_temp.got(8, 'lngday') ->> 'emailAllowed')::boolean, false,
    'N-11 an abandoned claim may have pushed without recording it, so it may not email');
  PERFORM pg_temp.eq((pg_temp.got(8, 'lngday') ->> 'pushAllowed')::boolean, true, 'N-11 but may push again (the push key makes that safe)');
  PERFORM pg_temp.eq((pg_temp.got(8, 'e24') ->> 'emailAllowed')::boolean, true, 'N-11 a row handed back with a known answer is not barred');
  -- An unsubscribe after the claim stops the email at the last moment.
  PERFORM pg_temp.ok(public.explorer_save_nudge_email_only(pg_temp.u('p_twoa'), 24, pg_temp.mail('p_twoa')), 'N-11 a claimed person who may be emailed gets a yes');
  INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope) VALUES ('TwoA.Profile@n4912-people.com', 'email', 'global');
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_email_only(pg_temp.u('p_twoa'), 24, pg_temp.mail('p_twoa')), 'N-11 an unsubscribe since the claim turns it into a no');
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_email_only(pg_temp.u('p_emailoff'), 24, pg_temp.mail('p_emailoff')), 'N-11 a person with email switched off gets a no');
  -- The address changed after the claim: the email would go to the old one, so the answer is no.
  PERFORM pg_temp.ok(public.explorer_save_nudge_email_only(pg_temp.u('p_supptx'), 24, 'p_supptx@n4912-people.com'), 'N-11 the claimed address, unchanged, gets a yes');
  UPDATE public.profiles SET email = 'moved@n4912-people.com' WHERE id = pg_temp.u('p_supptx');
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_email_only(pg_temp.u('p_supptx'), 24, 'p_supptx@n4912-people.com'),
    'N-11 once the person''s address has changed, the old one is not written to');
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_email_only(pg_temp.u('p_supptx'), 24, NULL), 'N-11 no address is a no');
  -- A suppression stored untidily, added after the claim, stops the email at the last moment too.
  INSERT INTO public.channel_suppressions(contact, channel, scope, reason) VALUES (' P_UnsubSms@N4912-People.com', 'email', 'all', 'bounce');
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_email_only(pg_temp.u('p_unsubsms'), 24, pg_temp.mail('p_unsubsms')),
    'N-11 a suppression added since the claim, however it was typed, is a no');
  -- Push switched off after the claim.
  PERFORM pg_temp.ok(public.explorer_save_nudge_push_allowed(pg_temp.u('e24')) AND NOT public.explorer_save_nudge_push_allowed(pg_temp.u('p_pushoff'))
    AND NOT public.explorer_save_nudge_push_allowed(pg_temp.u('p_chip')), 'N-10 the push rule answers for a person on its own');
  INSERT INTO public.notification_preferences(user_id, push_enabled) VALUES (pg_temp.u('e24'), false);
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_push_allowed(pg_temp.u('e24')), 'N-10 and follows a switch made after the claim');
  DELETE FROM public.notification_preferences WHERE user_id = pg_temp.u('e24');
  PERFORM pg_temp.ok((pg_temp.sends('p_emailoff', 24)).no_push, 'N-11 and is barred from push all the same');
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_email_only(pg_temp.u('lngday'), 24, pg_temp.mail('lngday')) AND NOT (pg_temp.sends('lngday', 24)).no_push,
    'N-11 a row barred from email cannot become email only');
  PERFORM pg_temp.ok(public.explorer_save_nudge_email_allowed(pg_temp.u('ord'), 'ord@n4912-people.com')
    AND NOT public.explorer_save_nudge_email_allowed(pg_temp.u('ord'), NULL)
    AND NOT public.explorer_save_nudge_email_allowed(pg_temp.u('ord'), 'nope'),
    'N-10 the email rule answers for an address on its own');
  -- The email bar outlives another retry for another reason.
  PERFORM public.explorer_save_nudge_mark(pg_temp.u('h9'), 24, 'retry', NULL, 'push_provider_rate_limited');
  PERFORM public.explorer_save_nudge_mark(pg_temp.u('pt_c'), 24, 'retry', NULL, 'email_provider_500');
  UPDATE public.explorer_save_nudge_sends SET claimed_at = now() - interval '31 minutes'
   WHERE user_id IN (pg_temp.u('h9'), pg_temp.u('pt_c'));
  -- An abandoned claim that was already email only keeps its email (its key makes a resend safe).
  PERFORM public.explorer_save_nudge_email_only(pg_temp.u('pt_d'), 24, pg_temp.mail('pt_d'));
  UPDATE public.explorer_save_nudge_sends SET claimed_at = now() - interval '31 minutes' WHERE user_id = pg_temp.u('pt_d');
  PERFORM pg_temp.eq(pg_temp.claim(81), 3, 'N-11 all three are taken again');
  PERFORM pg_temp.ok((pg_temp.got(81, 'pt_d') ->> 'emailAllowed')::boolean AND NOT (pg_temp.got(81, 'pt_d') ->> 'pushAllowed')::boolean,
    'N-11 an abandoned email-only claim may email again and may not push');
  PERFORM pg_temp.eq((pg_temp.got(81, 'h9') ->> 'emailAllowed')::boolean, false, 'N-11 the email bar is for good');
  PERFORM pg_temp.eq((pg_temp.got(81, 'pt_c') ->> 'pushAllowed')::boolean, false, 'N-11 the push bar is for good');
  PERFORM pg_temp.eq((pg_temp.got(81, 'h9') ->> 'attempts')::integer, 3, 'N-11 every real attempt is counted');
  PERFORM pg_temp.ok((pg_temp.sends('e24', 24)).reason IS NULL, 'N-11 a claim clears the old reason');

  s := pg_temp.sends('e4759', 24);
  PERFORM pg_temp.ok(s.state = 'skipped' AND s.reason = 'saved', 'N-12 a claimed person who saved is closed as skipped (saved)');
  s := pg_temp.sends('s_other', 24);
  PERFORM pg_temp.ok(s.state = 'failed' AND s.reason = 'window_passed', 'N-12 a claim whose window passed is closed as failed');
  s := pg_temp.sends('e72', 72);
  PERFORM pg_temp.ok(s.state = 'failed' AND s.reason = 'window_passed', 'N-12 so is a retry whose window passed');
  PERFORM pg_temp.eq((pg_temp.sends('e9559', 72)).state, 'claimed', 'N-12 a claim one second inside its window stays open');
  -- A sent row whose window has passed stays sent.
  UPDATE public.profiles SET created_at = now() - interval '60 hours' WHERE id = pg_temp.u('p_pushoff');
  PERFORM public.explorer_save_nudge_mark(pg_temp.u('p_pushoff'), 24, 'sent', 'email', NULL);
  PERFORM pg_temp.claim(82);
  PERFORM pg_temp.ok((pg_temp.sends('p_pushoff', 24)).state = 'sent' AND (pg_temp.sends('p_pushoff', 24)).channel = 'email',
    'N-12 a sent row stays sent after its window passes');

  -- N-13 the rest
  PERFORM pg_temp.ok(public.explorer_save_nudge_still_due(pg_temp.u('e24'), 24), 'N-13 due again after the retry was claimed');
  UPDATE public.profiles SET explorer_deleted_at = now() WHERE id = pg_temp.u('e24');
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_still_due(pg_temp.u('e24'), 24), 'N-13 not due once the Explorer side is deleted');
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'explorer_save_nudge';
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_still_due(pg_temp.u('lngday'), 24), 'N-13 not due once the switch is off');
  PERFORM pg_temp.ok(public.explorer_save_nudge_still_due(pg_temp.u('tester'), 24), 'N-13 a test account stays due with the switch off');

  -- N-18 both messages. The test account, with the switch still off.
  PERFORM public.explorer_save_nudge_mark(pg_temp.u('tester'), 24, 'sent', 'push', NULL);
  UPDATE public.profiles SET created_at = now() - interval '80 hours' WHERE id = pg_temp.u('tester');
  PERFORM pg_temp.eq(pg_temp.claim(9), 1, 'N-18 with the switch off the test account alone is claimed again');
  PERFORM pg_temp.eq((pg_temp.got(9, 'tester') ->> 'step')::integer, 72, 'N-18 a test account sent the first message is claimed for the second');
  PERFORM pg_temp.eq(pg_temp.got(9, 'tester') ->> 'pushTitle', 'everyone72 title', 'N-18 with the second message''s words');
  PERFORM pg_temp.eq((SELECT count(*) FROM public.explorer_save_nudge_sends WHERE user_id = pg_temp.u('tester')), 2::bigint,
    'N-18 it has one record per message');
  PERFORM pg_temp.eq((pg_temp.sends('tester', 24)).state, 'sent', 'N-18 the first message''s record is untouched');
  PERFORM pg_temp.ok(public.explorer_save_nudge_still_due(pg_temp.u('tester'), 72), 'N-18 the second is due');
  INSERT INTO public.saved_card(profile_id, experience_id, card_data) VALUES (pg_temp.u('tester'), 'n4912-tester', '{}');
  PERFORM pg_temp.ok(NOT public.explorer_save_nudge_still_due(pg_temp.u('tester'), 72), 'N-18 a save before it is sent stops the second message');
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'explorer_save_nudge';
  -- An ordinary person: sent the first (h18, still claimed at 29 minutes), then 80 hours old.
  PERFORM public.explorer_save_nudge_mark(pg_temp.u('h18'), 24, 'sent', 'push', NULL);
  UPDATE public.profiles SET created_at = now() - interval '80 hours' WHERE id IN (pg_temp.u('h18'), pg_temp.u('ord'));
  PERFORM pg_temp.claim(10);
  PERFORM pg_temp.eq((pg_temp.got(10, 'h18') ->> 'step')::integer, 72, 'N-18 an ordinary person sent the first message is claimed for the second');
  PERFORM pg_temp.ok(pg_temp.got(10, 'ord') IS NULL AND pg_temp.sends('ord', 72) IS NULL,
    'N-18 a person who saved after the first message never gets a record for the second');
  PERFORM pg_temp.ok((pg_temp.sends('tester', 72)).state = 'skipped' AND (pg_temp.sends('tester', 72)).reason = 'saved',
    'N-18 and a second message claimed before the save is closed as skipped (saved)');

  -- N-14 never more than 100, whatever is asked.
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO auth.users(id, email)
  SELECT pg_temp.u('bulk' || g), 'bulk' || g || '@n4912-people.com' FROM generate_series(1, 105) g;
  INSERT INTO public.profiles(id, email, created_at, has_completed_onboarding, timezone)
  SELECT pg_temp.u('bulk' || g), 'bulk' || g || '@n4912-people.com', now() - interval '30 hours', true, pg_temp.zone_at(12)
    FROM generate_series(1, 105) g;
  PERFORM set_config('session_replication_role', 'origin', true);
  PERFORM pg_temp.eq(pg_temp.claim(11, 1000), 100, 'N-14 a limit of 1000 claims 100');
  PERFORM pg_temp.eq(pg_temp.claim(12, NULL), 5, 'N-14 the rest are claimed by the next run (no limit given is 25)');
END $mark$;

--------------------------------------------------------------------------------
-- N-8 the hour function, on fixed instants
--------------------------------------------------------------------------------
DO $hour$
BEGIN
  PERFORM pg_temp.eq(public.explorer_save_nudge_local_hour('2027-03-14 11:59:00+00', 'America/New_York', NULL), 7,
    'N-8 New York the morning daylight saving starts: 11:59 UTC is 07:59');
  PERFORM pg_temp.eq(public.explorer_save_nudge_local_hour('2027-03-13 13:00:00+00', 'America/New_York', NULL), 8,
    'N-8 the day before, 13:00 UTC is 08:00');
  PERFORM pg_temp.eq(public.explorer_save_nudge_local_hour('2027-01-01 03:45:00+00', 'Asia/Kolkata', 0), 9,
    'N-8 a half-hour zone: 03:45 UTC is 09:15 in Kolkata');
  PERFORM pg_temp.eq(public.explorer_save_nudge_local_hour('2027-01-01 20:30:00+00', NULL, 3.4), 20,
    'N-8 Lagos by longitude: 20:30 UTC is 20:44');
  PERFORM pg_temp.eq(public.explorer_save_nudge_local_hour('2027-01-01 15:30:00+00', 'America/Argentina/Buenos_Aires', 100), 12,
    'N-8 a three-part zone name is a zone: 15:30 UTC is 12:30 in Buenos Aires');
  PERFORM pg_temp.eq(public.explorer_save_nudge_local_hour('2027-01-01 12:00:00+00', 'UTC', 3.4), 12,
    'N-8 a name with no area (UTC) says nothing about where a person is: the longitude decides');
  PERFORM pg_temp.eq(public.explorer_save_nudge_local_hour('2027-01-01 12:00:00+00', '', 3.4), 12,
    'N-8 an empty zone falls to the longitude (Lagos 12:13), not to New York (07:00)');
  PERFORM pg_temp.eq(public.explorer_save_nudge_local_hour('2027-01-01 12:00:00+00', 'Nowhere/Land', 3.4), 12,
    'N-8 so does a zone that does not exist');
  PERFORM pg_temp.eq(public.explorer_save_nudge_local_hour('2027-01-01 12:00:00+00', 'x''; select 1', 3.4), 12,
    'N-8 and text that is not a zone name at all');
  PERFORM pg_temp.eq(public.explorer_save_nudge_local_hour('2027-07-10 20:20:00+00', 'Europe/Madrid', -3.7), 22,
    'N-8 a real zone is the clock on the wall (Madrid 22:20), not the sun (20:05)');
  PERFORM pg_temp.ok(public.explorer_save_nudge_hour_known('Africa/Lagos', NULL) AND public.explorer_save_nudge_hour_known(NULL, 3.4)
    AND public.explorer_save_nudge_hour_known('', -180) AND NOT public.explorer_save_nudge_hour_known(NULL, NULL)
    AND NOT public.explorer_save_nudge_hour_known('', NULL) AND NOT public.explorer_save_nudge_hour_known('UTC', 999)
    AND NOT public.explorer_save_nudge_hour_known('Nowhere/Land', NULL) AND public.explorer_save_nudge_hour_known('Nowhere/Land', 3.4),
    'N-8 the hour is known with a zone name or a usable longitude, and not otherwise');
  PERFORM pg_temp.eq(public.explorer_save_nudge_local_hour('2027-07-10 18:20:00+00', NULL, -3.7), 18,
    'N-8 by longitude the latest send hour (18:xx sun time) is 20:20 on Madrid''s clock: before 22:00');
  PERFORM pg_temp.eq(public.explorer_save_nudge_local_hour('2027-01-01 12:00:00+00', NULL, 180), 0,
    'N-8 the date line east: 12:00 UTC is 00:00');
  PERFORM pg_temp.eq(public.explorer_save_nudge_local_hour('2027-01-01 12:00:00+00', NULL, -180), 0,
    'N-8 the date line west: 12:00 UTC is 00:00');
  PERFORM pg_temp.eq(public.explorer_save_nudge_local_hour('2027-01-01 12:00:00+00', 'Nowhere/Land', 999), 7,
    'N-8 an invalid zone and an impossible longitude fall back to New York');
  PERFORM set_config('TimeZone', 'Pacific/Kiritimati', true);
  PERFORM pg_temp.eq(public.explorer_save_nudge_local_hour('2027-01-01 20:30:00+00', NULL, 3.4), 20,
    'N-8 the same answer whatever the session time zone');
  PERFORM set_config('TimeZone', 'UTC', true);
END $hour$;

--------------------------------------------------------------------------------
-- N-15 Admin
--------------------------------------------------------------------------------
DO $admin$
DECLARE v text; j jsonb; i integer;
  c_read constant text := 'SELECT public.admin_explorer_save_nudge()::text';
BEGIN
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('plain'), 'authenticated', c_read) LIKE 'ERR:42501:%', 'N-15 a non-staff person cannot read the page');
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('gone'), 'authenticated', c_read) LIKE 'ERR:42501:%', 'N-15 revoked staff cannot read the page');
  PERFORM pg_temp.ok(pg_temp.call(NULL, 'anon', c_read) LIKE 'ERR:42501:%', 'N-15 anon cannot read the page');
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('plain'), 'authenticated',
    $q$SELECT public.admin_explorer_save_nudge_set_copy(NULL, 24, 'a', 'b', 'c', 'd')::text$q$) LIKE 'ERR:42501:%',
    'N-15 a non-staff person cannot write copy');
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('plain'), 'authenticated',
    $q$SELECT public.admin_explorer_save_nudge_set_test_account('plain@n4912-people.com', true)::text$q$) LIKE 'ERR:42501:%',
    'N-15 a non-staff person cannot add a test account');
  PERFORM pg_temp.eq((SELECT push_title FROM public.explorer_save_nudge_copy WHERE city_id IS NULL AND step = 24),
    'everyone24 title', 'N-15 a refused write changed nothing');

  j := pg_temp.call(pg_temp.u('staff'), 'authenticated', c_read)::jsonb;
  PERFORM pg_temp.ok(j ?& ARRAY['on', 'cities', 'copy', 'counts', 'testAccounts'], 'N-15 staff read the page');
  PERFORM pg_temp.eq((j ->> 'on')::boolean, true, 'N-15 the page says the switch is on');
  UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'explorer_save_nudge';
  PERFORM pg_temp.eq((pg_temp.call(pg_temp.u('staff'), 'authenticated', c_read)::jsonb ->> 'on')::boolean, false,
    'N-15 and says it is off when it is off');
  UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'explorer_save_nudge';
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM jsonb_array_elements(j -> 'cities') c WHERE c ->> 'name' = 'Nudgeville4912')
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(j -> 'cities') c WHERE c ->> 'name' = 'Notlive4912'),
    'N-15 the page lists live cities only');
  PERFORM pg_temp.eq(jsonb_array_length(j -> 'copy'), 3, 'N-15 the page lists the copy');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM jsonb_array_elements(j -> 'testAccounts') t
    WHERE t ->> 'email' = 'test.tester@example.com'), 'N-15 the page lists the test accounts by email');

  -- validation
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('staff'), 'authenticated',
    $q$SELECT public.admin_explorer_save_nudge_set_copy(NULL, 48, 'a', 'b', 'c', 'd')::text$q$) LIKE 'ERR:22023:invalid_step%', 'N-15 a step other than 24 or 72 is refused');
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('staff'), 'authenticated',
    format($q$SELECT public.admin_explorer_save_nudge_set_copy(%L, 24, 'a', 'b', 'c', 'd')::text$q$, pg_temp.u('cn')))
    LIKE 'ERR:22023:city_not_live%', 'N-15 a city that is not live is refused');
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('staff'), 'authenticated',
    $q$SELECT public.admin_explorer_save_nudge_set_copy(NULL, 24, 'a', ' ', 'c', 'd')::text$q$) LIKE 'ERR:22023:copy_incomplete%', 'N-15 a part-filled set is refused');
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('staff'), 'authenticated',
    $q$SELECT public.admin_explorer_save_nudge_set_copy(NULL, 24, '', 'b', 'c', 'd')::text$q$) LIKE 'ERR:22023:copy_incomplete%', 'N-15 a blank title alone is refused');
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('staff'), 'authenticated',
    $q$SELECT public.admin_explorer_save_nudge_set_copy(NULL, 24, 'a', 'b', NULL, 'd')::text$q$) LIKE 'ERR:22023:copy_incomplete%', 'N-15 a blank subject alone is refused');
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('staff'), 'authenticated',
    $q$SELECT public.admin_explorer_save_nudge_set_copy(NULL, 24, 'a', 'b', 'c', '')::text$q$) LIKE 'ERR:22023:copy_incomplete%', 'N-15 a blank email text alone is refused');
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('staff'), 'authenticated',
    format($q$SELECT public.admin_explorer_save_nudge_set_copy(NULL, 24, %L, 'b', 'c', 'd')::text$q$, repeat('é', 66)))
    LIKE 'ERR:22023:copy_too_long%', 'N-15 a 66-character push title is refused');
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('staff'), 'authenticated',
    format($q$SELECT public.admin_explorer_save_nudge_set_copy(NULL, 24, 'a', %L, 'c', 'd')::text$q$, repeat('x', 181)))
    LIKE 'ERR:22023:copy_too_long%', 'N-15 a 181-character push body is refused');
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('staff'), 'authenticated',
    format($q$SELECT public.admin_explorer_save_nudge_set_copy(NULL, 24, 'a', 'b', %L, 'd')::text$q$, repeat('x', 121)))
    LIKE 'ERR:22023:copy_too_long%', 'N-15 a 121-character subject is refused');
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('staff'), 'authenticated',
    format($q$SELECT public.admin_explorer_save_nudge_set_copy(NULL, 24, 'a', 'b', 'c', %L)::text$q$, repeat('x', 2001)))
    LIKE 'ERR:22023:copy_too_long%', 'N-15 a 2001-character email body is refused');

  -- save at the exact limits (characters, not bytes), update, clear
  v := pg_temp.call(pg_temp.u('staff'), 'authenticated',
    format($q$SELECT public.admin_explorer_save_nudge_set_copy(%L, 72, %L, %L, %L, %L)::text$q$,
      pg_temp.u('ca'), '  ' || repeat('é', 65) || ' ', repeat('x', 180), repeat('x', 120), repeat('x', 2000)));
  PERFORM pg_temp.eq((v::jsonb ->> 'saved')::boolean, true, 'N-15 copy at exactly 65 / 180 / 120 / 2000 characters is saved');
  PERFORM pg_temp.ok((SELECT k.push_title = repeat('é', 65) AND k.updated_by = pg_temp.u('staff')
    FROM public.explorer_save_nudge_copy k WHERE k.city_id = pg_temp.u('ca') AND k.step = 72),
    'N-15 saved trimmed, with who saved it');
  v := pg_temp.call(pg_temp.u('staff'), 'authenticated',
    format($q$SELECT public.admin_explorer_save_nudge_set_copy(%L, 72, 'new', 'b', 'c', 'd')::text$q$, pg_temp.u('ca')));
  PERFORM pg_temp.eq((SELECT count(*) FROM public.explorer_save_nudge_copy k WHERE k.city_id = pg_temp.u('ca') AND k.step = 72),
    1::bigint, 'N-15 a second save replaces the row');
  PERFORM pg_temp.eq((SELECT k.push_title FROM public.explorer_save_nudge_copy k WHERE k.city_id = pg_temp.u('ca') AND k.step = 72),
    'new', 'N-15 with the new words');
  v := pg_temp.call(pg_temp.u('staff'), 'authenticated',
    $q$SELECT public.admin_explorer_save_nudge_set_copy(NULL, 72, 'again', 'b', 'c', 'd')::text$q$);
  PERFORM pg_temp.eq((SELECT count(*) FROM public.explorer_save_nudge_copy k WHERE k.city_id IS NULL AND k.step = 72),
    1::bigint, 'N-15 the copy for everyone else is replaced, not doubled');
  BEGIN
    PERFORM pg_temp.copy(NULL, 72, 'dupe');
    PERFORM pg_temp.ok(false, 'N-9 a second row for everyone else must be refused');
  EXCEPTION WHEN unique_violation THEN PERFORM pg_temp.ok(true, 'N-9 the table refuses a second row for everyone else');
  END;
  BEGIN
    INSERT INTO public.explorer_save_nudge_copy(step, push_title, push_body, email_subject, email_body)
    VALUES (24, repeat('x', 66), 'b', 'c', 'd');
    PERFORM pg_temp.ok(false, 'N-9 the table must refuse a 66-character title');
  EXCEPTION WHEN check_violation THEN PERFORM pg_temp.ok(true, 'N-9 the table itself refuses a 66-character title');
  END;
  v := pg_temp.call(pg_temp.u('staff'), 'authenticated',
    format($q$SELECT public.admin_explorer_save_nudge_set_copy(%L, 72, '', NULL, '  ', '')::text$q$, pg_temp.u('ca')));
  PERFORM pg_temp.eq((v::jsonb ->> 'cleared')::boolean, true, 'N-15 four empty fields clear the copy');
  PERFORM pg_temp.eq((SELECT count(*) FROM public.explorer_save_nudge_copy k WHERE k.city_id = pg_temp.u('ca') AND k.step = 72),
    0::bigint, 'N-15 the cleared row is gone');
  PERFORM pg_temp.eq((SELECT count(*) FROM public.explorer_save_nudge_copy k WHERE k.city_id IS NULL), 2::bigint,
    'N-15 clearing a city leaves the copy for everyone else');
  PERFORM pg_temp.eq((SELECT k.push_title FROM public.explorer_save_nudge_copy k WHERE k.city_id = pg_temp.u('ca') AND k.step = 24),
    'city24 title', 'N-15 clearing a city''s second message leaves its first');
  PERFORM pg_temp.call(pg_temp.u('staff'), 'authenticated',
    $q$SELECT public.admin_explorer_save_nudge_set_copy(NULL, 24, '', '', '', '')::text$q$);
  PERFORM pg_temp.ok((SELECT count(*) = 1 AND min(k.step) = 72 FROM public.explorer_save_nudge_copy k WHERE k.city_id IS NULL),
    'N-15 clearing the first message for everyone else leaves the second');

  -- counts: 30 days in, older out
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.explorer_save_nudge_sends(user_id, step, state, channel, claimed_at) VALUES
    (pg_temp.u('old1'), 72, 'sent', 'email', now() - interval '30 days' + interval '1 minute'),
    (pg_temp.u('old2'), 72, 'sent', 'email', now() - interval '30 days' - interval '1 minute');
  PERFORM set_config('session_replication_role', 'origin', true);
  j := pg_temp.call(pg_temp.u('staff'), 'authenticated', c_read)::jsonb;
  PERFORM pg_temp.eq((SELECT (c ->> 'n')::integer FROM jsonb_array_elements(j -> 'counts') c
    WHERE c ->> 'step' = '72' AND c ->> 'state' = 'sent' AND c ->> 'channel' = 'email'), 1,
    'N-15 the counts cover the last 30 days and no more');
  PERFORM pg_temp.eq((SELECT (c ->> 'n')::integer FROM jsonb_array_elements(j -> 'counts') c
    WHERE c ->> 'step' = '24' AND c ->> 'state' = 'sent' AND c ->> 'channel' = 'push'), 4,
    'N-15 the counts are by step, state and channel (ord, p_mktfalse, the test account and h18 were sent the first message by push)');
  PERFORM pg_temp.eq((SELECT (c ->> 'n')::integer FROM jsonb_array_elements(j -> 'counts') c
    WHERE c ->> 'step' = '24' AND c ->> 'state' = 'sent' AND c ->> 'channel' = 'email'), 1,
    'N-15 push and email are counted apart');

  -- test accounts
  v := pg_temp.call(pg_temp.u('staff'), 'authenticated',
    $q$SELECT public.admin_explorer_save_nudge_set_test_account('  PLAIN@n4912-people.com ', true)::text$q$);
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.explorer_save_nudge_test_accounts t
    WHERE t.user_id = pg_temp.u('plain') AND t.added_by = pg_temp.u('staff')), 'N-15 a test account is added by email, whatever its case');
  PERFORM pg_temp.call(pg_temp.u('staff'), 'authenticated',
    $q$SELECT public.admin_explorer_save_nudge_set_test_account('plain@n4912-people.com', true)::text$q$);
  PERFORM pg_temp.eq((SELECT count(*) FROM public.explorer_save_nudge_test_accounts WHERE user_id = pg_temp.u('plain')),
    1::bigint, 'N-15 adding twice keeps one row');
  -- An account is found by its profile address or its sign-in address.
  PERFORM pg_temp.call(pg_temp.u('staff'), 'authenticated',
    $q$SELECT public.admin_explorer_save_nudge_set_test_account('two.profile@n4912-people.com', true)::text$q$);
  PERFORM pg_temp.eq((SELECT count(*) FROM public.explorer_save_nudge_test_accounts WHERE user_id = pg_temp.u('p_two')), 1::bigint,
    'N-15 a test account is found by its profile address');
  PERFORM pg_temp.call(pg_temp.u('staff'), 'authenticated',
    $q$SELECT public.admin_explorer_save_nudge_set_test_account('two.signin@n4912-people.com', false)::text$q$);
  PERFORM pg_temp.eq((SELECT count(*) FROM public.explorer_save_nudge_test_accounts WHERE user_id = pg_temp.u('p_two')), 0::bigint,
    'N-15 and by its sign-in address');
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('staff'), 'authenticated',
    $q$SELECT public.admin_explorer_save_nudge_set_test_account('nobody@n4912-people.com', true)::text$q$) LIKE 'ERR:P0002:no_account%',
    'N-15 an email with no account is refused');
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('staff'), 'authenticated',
    $q$SELECT public.admin_explorer_save_nudge_set_test_account('', true)::text$q$) LIKE 'ERR:22023:%', 'N-15 an empty email is refused');
  PERFORM pg_temp.call(pg_temp.u('staff'), 'authenticated',
    $q$SELECT public.admin_explorer_save_nudge_set_test_account('plain@n4912-people.com', false)::text$q$);
  PERFORM pg_temp.eq((SELECT count(*) FROM public.explorer_save_nudge_test_accounts WHERE user_id = pg_temp.u('plain')),
    0::bigint, 'N-15 a test account is removed');
  PERFORM set_config('session_replication_role', 'replica', true);
  FOR i IN 1..19 LOOP
    INSERT INTO public.explorer_save_nudge_test_accounts(user_id) VALUES (pg_temp.u('fill' || i));
  END LOOP;
  PERFORM set_config('session_replication_role', 'origin', true);
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('staff'), 'authenticated',
    $q$SELECT public.admin_explorer_save_nudge_set_test_account('plain@n4912-people.com', true)::text$q$) LIKE 'ERR:22023:too_many_test_accounts%',
    'N-15 a twenty-first test account is refused');
  PERFORM pg_temp.ok(pg_temp.call(pg_temp.u('staff'), 'authenticated',
    $q$SELECT public.admin_explorer_save_nudge_set_test_account('test.tester@example.com', true)::text$q$) NOT LIKE 'ERR:%',
    'N-15 re-adding one of the twenty is not refused');
END $admin$;

--------------------------------------------------------------------------------
-- N-16 the job, N-17 deletes
--------------------------------------------------------------------------------
DO $job$
DECLARE c text; s text;
BEGIN
  SELECT j.command, j.schedule INTO c, s FROM cron.job j WHERE j.jobname = 'issue_4912_explorer_save_nudge';
  PERFORM pg_temp.eq(s, '*/10 * * * *', 'N-16 the job runs every 10 minutes');
  PERFORM pg_temp.ok(c LIKE '%SELECT net.http_post(%' AND c LIKE '%|| ''/functions/v1/explorer-save-nudge'',%' AND c LIKE '%name = ''supabase_url''%'
    AND c LIKE '%name = ''service_role_key''%' AND c LIKE '%timeout_milliseconds := 30000%',
    'N-16 it calls the sender with the Vault names and a 30 second limit');
  PERFORM pg_temp.ok((SELECT r.schedule = '*/10 * * * *' AND r.active AND r.class = 'C' AND NOT r.money
      AND r.owner_migration = '20290311004912_issue_4912_explorer_save_nudge.sql' AND r.status = 'live'
    FROM public.ops_cron_registry r WHERE r.jobname = 'issue_4912_explorer_save_nudge'),
    'N-16 it is in the scheduled-job registry');
END $job$;

DO $del$
BEGIN
  PERFORM pg_temp.ok((pg_temp.sends('c_city24', 24)).city_id = pg_temp.u('ca'), 'N-17 the record names the city');
  DELETE FROM public.seeding_cities WHERE id = pg_temp.u('ca');
  PERFORM pg_temp.ok((pg_temp.sends('c_city24', 24)).user_id IS NOT NULL AND (pg_temp.sends('c_city24', 24)).city_id IS NULL,
    'N-17 deleting a city keeps the record and blanks its city');
  PERFORM pg_temp.eq((SELECT count(*) FROM public.explorer_save_nudge_copy WHERE city_id = pg_temp.u('ca')), 0::bigint,
    'N-17 deleting a city removes its copy');
  PERFORM pg_temp.ok((SELECT count(*) = 1 AND bool_and(k.push_title = 'again') FROM public.explorer_save_nudge_copy k),
    'N-17 and it does not become the copy for everyone else: only the one saved for them is left');
  PERFORM pg_temp.ok((SELECT confdeltype = 'c' FROM pg_constraint
     WHERE conrelid = 'public.explorer_save_nudge_sends'::regclass AND contype = 'f' AND confrelid = 'auth.users'::regclass),
    'N-17 a record is deleted with its account');
  PERFORM pg_temp.ok((SELECT confdeltype = 'c' FROM pg_constraint
     WHERE conrelid = 'public.explorer_save_nudge_test_accounts'::regclass AND contype = 'f'
       AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = 'public.explorer_save_nudge_test_accounts'::regclass AND attname = 'user_id')]),
    'N-17 a test account row is deleted with its account');
END $del$;

ROLLBACK;
