-- MINGLA-INVARIANT: I-4912-EXPLORER-ACTIVATION-ONCE | issue #4912 | claim_explorer_activation sets person_journey.activated_at at most once per person, and only within 7 days of the earlier of the account's creation and the person's first Explorer (consumer) install; it returns claimed=true exactly once, so the app's PostHog `activated` event fires once per person whatever the device.
-- issue #4912 — an Explorer's activation is claimed once, on the server
-- (20290122004912_issue_4912_explorer_activation.sql).
-- Run after the full migration chain on PostgreSQL 17.
--
--   B-01  the function is SECURITY DEFINER with a pinned search_path,
--         authenticated only (not anon, not PUBLIC); the two columns and the
--         kind CHECK exist
--   A-1   a new person's first save is claimed (day 0) and recorded; a second
--         save, or a later RSVP, is already_activated and changes nothing
--   A-2   an old account on a new phone (fresh install) is outside_window
--   A-3   a new account whose first Explorer install was 10 days ago is
--         outside_window (the window is install-relative)
--   A-4   only Explorer installs count: an old Host (business) install does
--         not close a new person's window
--   A-5   6 days 23 hours after install is still claimed, as day 6
--   A-6   no profile -> no_profile; a bad kind and a signed-out call raise
--   A-7   an existing journey row (onboarding progress) keeps its columns
--   A-8   as the authenticated role it works; anon cannot call it
--   A-9   two claims in one transaction: one claimed, one already_activated
--   A-7b  a person who already has a journey row (every onboarded person):
--         claimed once, then already_activated, the first answer kept
--   A-10  the window edge: 7 days and a minute is out, 7 days less a minute is
--         in (from sign-up and from install)
--   A-11  running the migration again changes nothing (one CHECK, same grants)
--   R-1   two sessions at once (dblink, committed fixtures removed at the end):
--         one claimed, the other waits and is already_activated, for a new
--         journey row and for an existing one
--
-- Fails on revert: without the migration every block fails (the function and
-- columns do not exist).
\set ON_ERROR_STOP on
\getenv t4912_pw PGPASSWORD

-- Outside the transaction: R-1 below uses it after the ROLLBACK.
CREATE FUNCTION pg_temp.ea_assert(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %', p_msg; END IF;
  RAISE NOTICE 'PASS: %', p_msg;
END $$;

BEGIN;

-- A person whose account was made p_created_ago ago, with optional installs.
CREATE FUNCTION pg_temp.ea_person(p_created_ago interval) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users(id) VALUES (v);
  INSERT INTO public.profiles(id, created_at) VALUES (v, now() - p_created_ago);
  RETURN v;
END $$;

CREATE FUNCTION pg_temp.ea_install(p_user uuid, p_app text, p_ago interval) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.appsflyer_devices(user_id, appsflyer_uid, platform, app_id, app, af_status, install_time)
    VALUES (p_user, 'af-' || gen_random_uuid(), 'ios', 'id1', p_app, 'Non-organic', now() - p_ago);
END $$;

CREATE FUNCTION pg_temp.ea_claim(p_user uuid, p_kind text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  r := public.claim_explorer_activation(p_kind);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  RETURN r;
END $$;

-------------------------------------------------------------------------------
DO $b01$
DECLARE f record;
BEGIN
  SELECT p.prosecdef, p.proconfig INTO f FROM pg_proc p
   WHERE p.oid = 'public.claim_explorer_activation(text)'::regprocedure;
  PERFORM pg_temp.ea_assert(f.prosecdef AND f.proconfig @> ARRAY['search_path=public'],
    'B-01 SECURITY DEFINER with search_path=public');
  PERFORM pg_temp.ea_assert(
    has_function_privilege('authenticated', 'public.claim_explorer_activation(text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.claim_explorer_activation(text)', 'EXECUTE'),
    'B-01 authenticated may call it, anon may not');
  PERFORM pg_temp.ea_assert(NOT EXISTS (
      SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a
       WHERE p.oid = 'public.claim_explorer_activation(text)'::regprocedure AND a.grantee = 0),
    'B-01 no PUBLIC execute');
  PERFORM pg_temp.ea_assert((SELECT count(*) FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'person_journey'
       AND column_name IN ('activated_at', 'activation_kind')) = 2, 'B-01 both columns exist');
  PERFORM pg_temp.ea_assert(EXISTS (SELECT 1 FROM pg_constraint
     WHERE conname = 'person_journey_activation_kind_check'), 'B-01 the kind CHECK exists');
  BEGIN
    INSERT INTO public.person_journey(user_id, activation_kind) VALUES (pg_temp.ea_person('0'), 'swipe');
    RAISE EXCEPTION 'FAIL: B-01 a bad kind was stored';
  EXCEPTION WHEN check_violation THEN
    RAISE NOTICE 'PASS: B-01 the CHECK refuses an unknown kind';
  END;
END $b01$;

DO $a1$
DECLARE u uuid := pg_temp.ea_person(interval '1 hour'); r jsonb; j record;
BEGIN
  PERFORM pg_temp.ea_install(u, 'consumer', interval '2 hours');
  r := pg_temp.ea_claim(u, 'save');
  PERFORM pg_temp.ea_assert(r = '{"claimed": true, "days_since_install": 0}'::jsonb, 'A-1 the first save is claimed on day 0 (' || r::text || ')');
  SELECT * INTO j FROM public.person_journey WHERE user_id = u;
  PERFORM pg_temp.ea_assert(j.activated_at IS NOT NULL AND j.activation_kind = 'save', 'A-1 the claim is recorded');
  r := pg_temp.ea_claim(u, 'save');
  PERFORM pg_temp.ea_assert(r = '{"claimed": false, "reason": "already_activated"}'::jsonb, 'A-1 a second save is already_activated');
  r := pg_temp.ea_claim(u, 'rsvp');
  PERFORM pg_temp.ea_assert(r ->> 'reason' = 'already_activated'
    AND (SELECT activation_kind FROM public.person_journey WHERE user_id = u) = 'save'
    AND (SELECT activated_at FROM public.person_journey WHERE user_id = u) = j.activated_at,
    'A-1 a later RSVP changes nothing');
END $a1$;

DO $a2$
DECLARE u uuid := pg_temp.ea_person(interval '30 days'); r jsonb;
BEGIN
  PERFORM pg_temp.ea_install(u, 'consumer', interval '1 hour'); -- a new phone
  r := pg_temp.ea_claim(u, 'save');
  PERFORM pg_temp.ea_assert(r = '{"claimed": false, "reason": "outside_window"}'::jsonb, 'A-2 an old account on a new phone is outside the window');
  PERFORM pg_temp.ea_assert(NOT EXISTS (SELECT 1 FROM public.person_journey WHERE user_id = u AND activated_at IS NOT NULL),
    'A-2 nothing recorded');
END $a2$;

DO $a3$
DECLARE u uuid := pg_temp.ea_person(interval '1 hour'); r jsonb;
BEGIN
  PERFORM pg_temp.ea_install(u, 'consumer', interval '10 days');
  PERFORM pg_temp.ea_install(u, 'consumer', interval '1 hour');
  r := pg_temp.ea_claim(u, 'ticket');
  PERFORM pg_temp.ea_assert(r ->> 'reason' = 'outside_window', 'A-3 installed 10 days before sign-up is outside the window');
END $a3$;

DO $a4$
DECLARE u uuid := pg_temp.ea_person(interval '1 hour'); r jsonb;
BEGIN
  PERFORM pg_temp.ea_install(u, 'business', interval '40 days');
  r := pg_temp.ea_claim(u, 'reservation');
  PERFORM pg_temp.ea_assert((r ->> 'claimed')::boolean, 'A-4 a Host install does not close an Explorer window');
END $a4$;

DO $a5$
DECLARE u uuid := pg_temp.ea_person(interval '1 hour'); r jsonb;
BEGIN
  PERFORM pg_temp.ea_install(u, 'consumer', interval '6 days 23 hours');
  r := pg_temp.ea_claim(u, 'save');
  PERFORM pg_temp.ea_assert(r = '{"claimed": true, "days_since_install": 6}'::jsonb, 'A-5 day 6 is inside the window (' || r::text || ')');
END $a5$;

DO $a6$
DECLARE u uuid := gen_random_uuid(); r jsonb; v_person uuid := pg_temp.ea_person('0');
BEGIN
  INSERT INTO auth.users(id) VALUES (u);
  r := pg_temp.ea_claim(u, 'save');
  PERFORM pg_temp.ea_assert(r = '{"claimed": false, "reason": "no_profile"}'::jsonb, 'A-6 no profile');
  BEGIN
    PERFORM pg_temp.ea_claim(v_person, 'swipe');
    RAISE EXCEPTION 'FAIL: A-6 a bad kind was accepted';
  EXCEPTION WHEN raise_exception THEN
    PERFORM pg_temp.ea_assert(SQLERRM = 'invalid_kind', 'A-6 a bad kind raises invalid_kind');
  END;
  BEGIN
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM public.claim_explorer_activation('save');
    RAISE EXCEPTION 'FAIL: A-6 a signed-out call was accepted';
  EXCEPTION WHEN raise_exception THEN
    PERFORM pg_temp.ea_assert(SQLERRM = 'not_authenticated', 'A-6 a signed-out call raises not_authenticated');
  END;
END $a6$;

DO $a7$
DECLARE u uuid := pg_temp.ea_person(interval '1 hour'); j record;
BEGIN
  INSERT INTO public.person_journey(user_id, signup_source, onboarding_furthest_step, onboarding_furthest_step_key)
    VALUES (u, 'paid_ad', 4, 'preferences');
  PERFORM pg_temp.ea_claim(u, 'rsvp');
  SELECT * INTO j FROM public.person_journey WHERE user_id = u;
  PERFORM pg_temp.ea_assert(j.signup_source = 'paid_ad' AND j.onboarding_furthest_step = 4
    AND j.onboarding_furthest_step_key = 'preferences' AND j.activation_kind = 'rsvp',
    'A-7 the onboarding columns are kept');
END $a7$;

-- A-8: the real roles.
SELECT set_config('t4912.u8', pg_temp.ea_person(interval '1 hour')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('t4912.u8'), true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SET LOCAL ROLE authenticated;
SELECT set_config('t4912.r8', public.claim_explorer_activation('save')::text, true);
RESET ROLE;
DO $a8$
BEGIN
  PERFORM pg_temp.ea_assert((current_setting('t4912.r8')::jsonb ->> 'claimed')::boolean, 'A-8 claimed as the authenticated role');
END $a8$;
DO $a8b$
BEGIN
  EXECUTE 'SET LOCAL ROLE anon';
  BEGIN
    PERFORM public.claim_explorer_activation('save');
    RAISE EXCEPTION 'FAIL: A-8 anon could call it';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: A-8 anon is refused (%)', SQLSTATE;
  END;
  EXECUTE 'RESET ROLE';
END $a8b$;
SELECT set_config('request.jwt.claim.sub', '', true);

DO $a9$
DECLARE u uuid := pg_temp.ea_person(interval '1 hour'); r1 jsonb; r2 jsonb;
BEGIN
  r1 := pg_temp.ea_claim(u, 'save');
  r2 := pg_temp.ea_claim(u, 'ticket');
  PERFORM pg_temp.ea_assert((r1 ->> 'claimed')::boolean AND r2 ->> 'reason' = 'already_activated',
    'A-9 one claimed, the other already_activated');
END $a9$;

DO $a7b$
DECLARE u uuid := pg_temp.ea_person(interval '1 hour'); r jsonb; j record; j2 record;
BEGIN
  INSERT INTO public.person_journey(user_id, signup_source) VALUES (u, 'organic');
  r := pg_temp.ea_claim(u, 'save');
  PERFORM pg_temp.ea_assert((r ->> 'claimed')::boolean, 'A-7b an existing journey row is claimed');
  SELECT * INTO j FROM public.person_journey WHERE user_id = u;
  PERFORM pg_temp.ea_assert(j.activated_at IS NOT NULL AND j.activation_kind = 'save', 'A-7b the claim is recorded on it');
  r := pg_temp.ea_claim(u, 'ticket');
  SELECT * INTO j2 FROM public.person_journey WHERE user_id = u;
  PERFORM pg_temp.ea_assert(r ->> 'reason' = 'already_activated'
    AND j2.activated_at = j.activated_at AND j2.activation_kind = 'save',
    'A-7b a second claim is already_activated and keeps the first');
END $a7b$;

DO $a10$
DECLARE u uuid; r jsonb;
BEGIN
  u := pg_temp.ea_person(interval '7 days 1 minute');
  r := pg_temp.ea_claim(u, 'save');
  PERFORM pg_temp.ea_assert(r ->> 'reason' = 'outside_window', 'A-10 signed up 7 days and a minute ago: out');
  u := pg_temp.ea_person(interval '7 days' - interval '1 minute');
  r := pg_temp.ea_claim(u, 'save');
  PERFORM pg_temp.ea_assert(r = '{"claimed": true, "days_since_install": 6}'::jsonb, 'A-10 signed up 7 days less a minute ago: in, as day 6');
  u := pg_temp.ea_person(interval '1 minute');
  PERFORM pg_temp.ea_install(u, 'consumer', interval '7 days 1 minute');
  r := pg_temp.ea_claim(u, 'save');
  PERFORM pg_temp.ea_assert(r ->> 'reason' = 'outside_window', 'A-10 installed 7 days and a minute ago: out');
  u := pg_temp.ea_person(interval '1 minute');
  PERFORM pg_temp.ea_install(u, 'consumer', interval '7 days' - interval '1 minute');
  r := pg_temp.ea_claim(u, 'save');
  PERFORM pg_temp.ea_assert((r ->> 'claimed')::boolean, 'A-10 installed 7 days less a minute ago: in');
END $a10$;

-- A-11: the migration a second time, in this transaction.
SELECT set_config('t4912.acl', (SELECT proacl::text FROM pg_proc WHERE oid = 'public.claim_explorer_activation(text)'::regprocedure), true);
\ir ../20290122004912_issue_4912_explorer_activation.sql
DO $a11$
BEGIN
  PERFORM pg_temp.ea_assert((SELECT count(*) FROM pg_constraint
     WHERE conrelid = 'public.person_journey'::regclass AND conname LIKE 'person_journey_activation_kind%') = 1,
    'A-11 a second run keeps one kind CHECK');
  PERFORM pg_temp.ea_assert((SELECT proacl::text FROM pg_proc WHERE oid = 'public.claim_explorer_activation(text)'::regprocedure)
     = current_setting('t4912.acl'), 'A-11 a second run keeps the grants');
END $a11$;

ROLLBACK;

-------------------------------------------------------------------------------
-- R-1: two sessions at once. Fixtures are committed (another session must see
-- them) and removed at the end.
-------------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS dblink;
SELECT set_config('t4912.conn', format('host=127.0.0.1 port=%s dbname=%I user=%I password=%s',
  current_setting('port'), current_database(), current_user, :'t4912_pw'), false) IS NOT NULL AS conn_set;

CREATE FUNCTION pg_temp.r1_cleanup() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM public.person_journey WHERE user_id::text LIKE '4912ad00-0000-4000-a000-%';
  DELETE FROM public.profiles WHERE id::text LIKE '4912ad00-0000-4000-a000-%';
  DELETE FROM auth.users WHERE id::text LIKE '4912ad00-0000-4000-a000-%';
END $$;
SELECT pg_temp.r1_cleanup();
INSERT INTO auth.users(id) VALUES ('4912ad00-0000-4000-a000-000000000001'), ('4912ad00-0000-4000-a000-000000000002');
INSERT INTO public.profiles(id, created_at) VALUES
  ('4912ad00-0000-4000-a000-000000000001', now() - interval '1 hour'),
  ('4912ad00-0000-4000-a000-000000000002', now() - interval '1 hour');
-- Person 2 already has a journey row (the common case); person 1 has none.
INSERT INTO public.person_journey(user_id, signup_source) VALUES ('4912ad00-0000-4000-a000-000000000002', 'organic');

DO $r1$
DECLARE
  v_conn text := current_setting('t4912.conn');
  v_user text; v_one jsonb; v_two jsonb; v_busy integer; i integer;
  v_set text := $q$select set_config('request.jwt.claim.sub', %L, false)$q$;
  v_slow text := $q$select r::text, (pg_sleep(1) is null) from (select public.claim_explorer_activation('save') r offset 0) s$q$;
  v_fast text := $q$select public.claim_explorer_activation('rsvp')::text, true$q$;
BEGIN
  PERFORM dblink_connect('t4912_1', v_conn);
  PERFORM dblink_connect('t4912_2', v_conn);
  FOREACH v_user IN ARRAY ARRAY['4912ad00-0000-4000-a000-000000000001', '4912ad00-0000-4000-a000-000000000002'] LOOP
    FOR i IN 1..2 LOOP
      PERFORM * FROM dblink('t4912_' || i, format(v_set, v_user)) AS x(t text);
    END LOOP;
    PERFORM dblink_send_query('t4912_1', v_slow);
    PERFORM pg_sleep(0.3);
    PERFORM dblink_send_query('t4912_2', v_fast);
    PERFORM pg_sleep(0.3);
    v_busy := dblink_is_busy('t4912_2');
    SELECT (x.r)::jsonb INTO v_one FROM dblink_get_result('t4912_1') AS x(r text, slept boolean);
    PERFORM * FROM dblink_get_result('t4912_1') AS x(r text, slept boolean);
    SELECT (x.r)::jsonb INTO v_two FROM dblink_get_result('t4912_2') AS x(r text, ok boolean);
    PERFORM * FROM dblink_get_result('t4912_2') AS x(r text, ok boolean);
    PERFORM pg_temp.ea_assert(v_busy = 1, 'R-1 the second claim waits for the first (' || v_user || ')');
    PERFORM pg_temp.ea_assert((v_one ->> 'claimed')::boolean AND v_two ->> 'reason' = 'already_activated',
      'R-1 one claimed, the other already_activated (' || v_user || ': ' || v_one::text || ' / ' || v_two::text || ')');
    PERFORM pg_temp.ea_assert((SELECT activation_kind FROM public.person_journey WHERE user_id = v_user::uuid) = 'save',
      'R-1 the first claim is the one kept (' || v_user || ')');
  END LOOP;
  PERFORM dblink_disconnect('t4912_1');
  PERFORM dblink_disconnect('t4912_2');
END $r1$;

SELECT pg_temp.r1_cleanup();
