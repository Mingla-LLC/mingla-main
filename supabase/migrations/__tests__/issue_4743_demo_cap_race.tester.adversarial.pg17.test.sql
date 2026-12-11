-- #4743 races (20290101134743): real sessions (dblink) at the same moment.
-- COMMITS its fixtures (a private scheduler profile, three teammates, one
-- demo booking with its Work cards) in a suite-owned database and removes them
-- at the end.
--
--   R-1  two bookers ask for the last minutes of one scheduler day: exactly
--        one is held.
--   R-2  two teammates press Pick up on the same demo: one takes it, the other
--        is refused (PT409 taken), one audit row.
--   R-3  two hand-ons with the same assigned_at: one wins, the other is
--        refused (PT409 changed_since).
--   R-4  the action builder (booking_work_finish) runs while Google moves the
--        demo (book_call_leads UPDATE, whose #4640 trigger updates
--        booking_work_actions): no deadlock, both finish. #4847 M6: the
--        builder now retires a pre-#4847 action instead of making a card.
--
-- MINGLA-INVARIANT: I-4743-DAY-CAP-LOCK | issue #4743 | booking_cap_hold takes one advisory lock per scheduler day and recounts after it (plpgsql, read committed: each statement after the lock sees the latest commits), so two bookers cannot pass the daily cap together.
--
-- FAILS-ON-REVERT: drop the pg_advisory_xact_lock in booking_cap_hold -> R-1
-- sees two holds. Drop FOR UPDATE in admin_demo_pick_up -> R-2 answers ok
-- twice; in admin_demo_hand_to -> R-3 answers ok twice. Lock the action
-- before the booking in issue_4640_create_work_card (the order before this
-- suite's fix) -> R-4 deadlocks (40P01).
\set ON_ERROR_STOP on
CREATE EXTENSION IF NOT EXISTS dblink;

-- A private profile: 20-minute calls, a 20-minute cap, so the first hold of a
-- day fills it.
DELETE FROM public.booking_day_holds WHERE scheduler_key = 'race-4743-cap';
DELETE FROM public.booking_scheduler_profiles WHERE key = 'race-4743-cap';
INSERT INTO public.booking_scheduler_profiles (key, name, audience, calendar_id, time_zone, notify_to, duration_minutes, availability, enabled)
VALUES ('race-4743-cap', 'Race 4743', 'host', 'environment-default', 'America/New_York', 'seth@usemingla.com', 20,
        '{"weekdays":[1,2,3,4,5],"start_minute":540,"end_minute":1020,"min_notice_minutes":0,"lookahead_days":14,"max_open_days":5,"daily_cap_minutes":20}',
        false);

-- R-1 two sessions hold the same day at the same moment: one wins.
-- R-1
DO $race$
DECLARE
  -- TCP loopback (trusted in the pg17 image); the unix socket asks supabase_admin for a password.
  v_conn text := format('dbname=%s user=%s host=127.0.0.1 port=%s', current_database(), current_user,
                        current_setting('port'));
  v_a text;
  v_b text;
  v_held integer;
BEGIN
  PERFORM dblink_connect('i4743_a', v_conn);
  PERFORM dblink_connect('i4743_b', v_conn);
  -- The two bookers' sessions format dates differently: the day lock must
  -- still be the same lock (its key never depends on DateStyle).
  PERFORM dblink_exec('i4743_a', $q$SET datestyle = 'ISO, MDY'$q$);
  PERFORM dblink_exec('i4743_b', $q$SET datestyle = 'SQL, DMY'$q$);
  -- Session A holds, then keeps its transaction (and the day lock) open for a second.
  PERFORM dblink_send_query('i4743_a', $q$
    SELECT (public.booking_cap_hold('race-4743-cap', '2031-06-03 15:00-04', '47439000-0000-4000-a000-00000000000a')->>'ok')
      || CASE WHEN pg_sleep(1) IS NULL THEN '' ELSE '' END
  $q$);
  PERFORM pg_sleep(0.3);
  PERFORM dblink_send_query('i4743_b', $q$
    SELECT public.booking_cap_hold('race-4743-cap', '2031-06-03 16:00-04', '47439000-0000-4000-a000-00000000000b')->>'ok'
  $q$);
  SELECT r INTO v_a FROM dblink_get_result('i4743_a') AS t(r text);
  SELECT r INTO v_b FROM dblink_get_result('i4743_b') AS t(r text);
  PERFORM dblink_disconnect('i4743_a');
  PERFORM dblink_disconnect('i4743_b');
  SELECT count(*) INTO v_held FROM public.booking_day_holds WHERE scheduler_key = 'race-4743-cap';
  IF v_held <> 1 OR (v_a = 'true') = (v_b = 'true') THEN
    RAISE EXCEPTION 'T4743 FAIL: R-1 expected exactly one hold, got A=% B=% held=%', v_a, v_b, v_held;
  END IF;
  RAISE NOTICE 'PASS  R-1 two bookers asked for the last 20 minutes at once; exactly one was held (A=% B=%)', v_a, v_b;
END
$race$;

-- ───── R-2 .. R-4: pick-up, hand-on and the card builder ─────
-- A helper that answers an error as text, so a refused call can be compared.
CREATE OR REPLACE FUNCTION public.qa4743_try(p_sql text) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v text;
BEGIN
  EXECUTE p_sql INTO v;
  RETURN v;
EXCEPTION WHEN others THEN
  RETURN 'ERR:' || sqlstate || ':' || sqlerrm;
END $fn$;
GRANT EXECUTE ON FUNCTION public.qa4743_try(text) TO authenticated;

CREATE OR REPLACE FUNCTION pg_temp.qa4743_cleanup() RETURNS void
LANGUAGE plpgsql AS $fn$
DECLARE v_cards uuid[];
BEGIN
  SELECT array_agg(a.card_id) INTO v_cards FROM public.booking_work_actions a
   WHERE a.booking_id::text LIKE '4743ad00-0000-4000-c000-%' AND a.card_id IS NOT NULL;
  DELETE FROM public.admin_audit_log WHERE target_id LIKE '4743ad00-0000-4000-c000-%';
  DELETE FROM public.booking_work_actions WHERE booking_id::text LIKE '4743ad00-0000-4000-c000-%';
  DELETE FROM public.ops_work_cards WHERE id = ANY (COALESCE(v_cards, ARRAY[]::uuid[]));
  DELETE FROM public.book_call_leads WHERE id::text LIKE '4743ad00-0000-4000-c000-%';
  DELETE FROM public.admin_team_members WHERE email LIKE '%.qa4743@test.local';
  DELETE FROM auth.users WHERE id::text LIKE '4743ad00-0000-4000-a000-%';
END $fn$;
SELECT pg_temp.qa4743_cleanup();

ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
  ('4743ad00-0000-4000-a000-000000000001', 'tao.qa4743@test.local', now()),
  ('4743ad00-0000-4000-a000-000000000002', 'kemi.qa4743@test.local', now()),
  ('4743ad00-0000-4000-a000-000000000003', 'ade.qa4743@test.local', now());
INSERT INTO public.admin_team_members (email, role, status, accepted_at) VALUES
  ('tao.qa4743@test.local', 'growth', 'active', now()),
  ('kemi.qa4743@test.local', 'growth', 'active', now()),
  ('ade.qa4743@test.local', 'growth', 'active', now());
INSERT INTO public.book_call_leads (id, booking_key, audience, name, email, venue, icp, call_at, social_platform, social_url,
                                    booker_time_zone, scheduler_key, status)
VALUES ('4743ad00-0000-4000-c000-000000000001', 'slot:qa4743-race1', 'host', 'Race Booker', 'race@private-mail.ng', 'Race Venue',
        'restaurants', now() + interval '3 days', 'instagram', 'https://instagram.com/qa4743', 'Africa/Lagos', 'host-demo', 'booked');
SELECT public.booking_lifecycle_start('slot:qa4743-race1') IS NOT NULL AS started;
-- #4847 M6 (Q4): a booking makes no demo Work actions now. Production still holds
-- actions made before the change; R-4 races one of those (it is retired, not built).
INSERT INTO public.booking_work_actions (booking_id, automation_kind, due_at, call_at, idempotency_key)
SELECT b.id, 'one_hour_confirmation', b.call_at - interval '1 hour', b.call_at, 'demo_hour:' || b.id
  FROM public.book_call_leads b WHERE b.id = '4743ad00-0000-4000-c000-000000000001';

DO $race$
DECLARE
  v_conn text := format('dbname=%s user=%s host=127.0.0.1 port=%s', current_database(), current_user, current_setting('port'));
  v_call text := '4743ad00-0000-4000-c000-000000000001';
  v_a text; v_b text; v_stamp text; v_n integer; v_action uuid; v_card uuid;
BEGIN
  -- Each session is a signed-in teammate.
  PERFORM dblink_connect('qa4743_a', v_conn);
  PERFORM dblink_connect('qa4743_b', v_conn);
  PERFORM dblink_exec('qa4743_a', $q$set "request.jwt.claim.sub" = '4743ad00-0000-4000-a000-000000000001'$q$);
  PERFORM dblink_exec('qa4743_a', $q$set "request.jwt.claim.email" = 'tao.qa4743@test.local'$q$);
  PERFORM dblink_exec('qa4743_a', $q$set "request.jwt.claims" = '{"sub":"4743ad00-0000-4000-a000-000000000001","email":"tao.qa4743@test.local","role":"authenticated"}'$q$);
  PERFORM dblink_exec('qa4743_b', $q$set "request.jwt.claim.sub" = '4743ad00-0000-4000-a000-000000000002'$q$);
  PERFORM dblink_exec('qa4743_b', $q$set "request.jwt.claim.email" = 'kemi.qa4743@test.local'$q$);
  PERFORM dblink_exec('qa4743_b', $q$set "request.jwt.claims" = '{"sub":"4743ad00-0000-4000-a000-000000000002","email":"kemi.qa4743@test.local","role":"authenticated"}'$q$);
  PERFORM dblink_exec('qa4743_a', 'set role authenticated');
  PERFORM dblink_exec('qa4743_b', 'set role authenticated');

  -- R-2: Tao picks up and keeps the transaction open for a second; Kemi presses Pick up meanwhile.
  PERFORM dblink_send_query('qa4743_a', format($q$select r || CASE WHEN pg_sleep(1) IS NULL THEN '' ELSE '' END
    from (select public.qa4743_try(%L) as r) x$q$, format('select public.admin_demo_pick_up(%L)::text', v_call)));
  PERFORM pg_sleep(0.3);
  PERFORM dblink_send_query('qa4743_b', format($q$select public.qa4743_try(%L)$q$, format('select public.admin_demo_pick_up(%L)::text', v_call)));
  SELECT r INTO v_a FROM dblink_get_result('qa4743_a') AS t(r text);
  PERFORM * FROM dblink_get_result('qa4743_a') AS t(r text);
  SELECT r INTO v_b FROM dblink_get_result('qa4743_b') AS t(r text);
  PERFORM * FROM dblink_get_result('qa4743_b') AS t(r text);
  SELECT count(*) INTO v_n FROM public.admin_audit_log WHERE action = 'demo.assign' AND target_id = v_call;
  IF v_a NOT LIKE '{%' OR v_b NOT LIKE 'ERR:PT409:taken:%' OR v_n <> 1
     OR (SELECT assigned_to FROM public.book_call_leads WHERE id = v_call::uuid) IS DISTINCT FROM 'tao.qa4743@test.local' THEN
    RAISE EXCEPTION 'T4743 FAIL: R-2 expected Tao ok, Kemi taken, one audit row; got A=% B=% audit=%', v_a, v_b, v_n;
  END IF;
  RAISE NOTICE 'PASS  R-2 two Pick ups at once: Tao takes it, Kemi is told it is taken, one audit row';

  -- R-3: both hand it on with the same assigned_at (the one their panels read).
  SELECT r->>'assigned_at' INTO v_stamp FROM public.book_call_leads k,
    LATERAL (SELECT to_jsonb(k.assigned_at) AS j) x, LATERAL (SELECT jsonb_build_object('assigned_at', x.j) AS r) y WHERE k.id = v_call::uuid;
  PERFORM dblink_send_query('qa4743_a', format($q$select r || CASE WHEN pg_sleep(1) IS NULL THEN '' ELSE '' END
    from (select public.qa4743_try(format('select public.admin_demo_hand_to(%%L, %%L, %%L)::text', %L, 'kemi.qa4743@test.local', %L)) as r) x$q$,
    v_call, v_stamp));
  PERFORM pg_sleep(0.3);
  PERFORM dblink_send_query('qa4743_b', format($q$select public.qa4743_try(format('select public.admin_demo_hand_to(%%L, %%L, %%L)::text', %L, 'ade.qa4743@test.local', %L))$q$,
    v_call, v_stamp));
  SELECT r INTO v_a FROM dblink_get_result('qa4743_a') AS t(r text);
  PERFORM * FROM dblink_get_result('qa4743_a') AS t(r text);
  SELECT r INTO v_b FROM dblink_get_result('qa4743_b') AS t(r text);
  PERFORM * FROM dblink_get_result('qa4743_b') AS t(r text);
  SELECT count(*) INTO v_n FROM public.admin_audit_log WHERE action = 'demo.assign' AND target_id = v_call;
  IF v_a NOT LIKE '{%' OR v_b NOT LIKE 'ERR:PT409:changed_since:%' OR v_n <> 2
     OR (SELECT assigned_to FROM public.book_call_leads WHERE id = v_call::uuid) IS DISTINCT FROM 'kemi.qa4743@test.local' THEN
    RAISE EXCEPTION 'T4743 FAIL: R-3 expected the first hand-on to win and the second changed_since; got A=% B=% audit=%', v_a, v_b, v_n;
  END IF;
  RAISE NOTICE 'PASS  R-3 two hand-ons with the same stamp: the first wins, the second is told it changed';

  PERFORM dblink_disconnect('qa4743_a');
  PERFORM dblink_disconnect('qa4743_b');
END
$race$;

-- R-4 setup, committed first so the two sessions do not wait on this one:
-- the one-hour action is due and claimed by the cron.
UPDATE public.booking_work_actions SET due_at = now() - interval '1 minute'
 WHERE booking_id = '4743ad00-0000-4000-c000-000000000001' AND automation_kind = 'one_hour_confirmation';
SELECT public.booking_work_claim(100) IS NOT NULL AS claimed;

-- R-4: the one-hour card is built while Google moves the demo. Session B
-- takes the booking row first and holds it (as calendar sync's UPDATE does),
-- then moves the call, so its #4640 trigger reaches for booking_work_actions;
-- session A builds the card meanwhile.
DO $race$
DECLARE
  v_conn text := format('dbname=%s user=%s host=127.0.0.1 port=%s', current_database(), current_user, current_setting('port'));
  v_call text := '4743ad00-0000-4000-c000-000000000001';
  v_a text; v_b text; v_action uuid; v_card uuid;
BEGIN
  SELECT id INTO v_action FROM public.booking_work_actions WHERE booking_id = v_call::uuid AND automation_kind = 'one_hour_confirmation';
  PERFORM dblink_connect('qa4743_a', v_conn);
  PERFORM dblink_connect('qa4743_b', v_conn);
  PERFORM dblink_send_query('qa4743_b', format($q$select public.qa4743_try(format(
    'with l as (select id from public.book_call_leads where id = %%L for update), s as (select pg_sleep(0.8) as z from l)
     update public.book_call_leads k set status = ''moved'', call_at = k.call_at + interval ''1 day''
       from s where k.id = %%L returning ''moved''', %L, %L))$q$, v_call, v_call));
  PERFORM pg_sleep(0.3);
  PERFORM dblink_send_query('qa4743_a', format($q$select public.qa4743_try(format('select public.booking_work_finish(%%L)::text', %L))$q$, v_action));
  SELECT r INTO v_b FROM dblink_get_result('qa4743_b') AS t(r text);
  PERFORM * FROM dblink_get_result('qa4743_b') AS t(r text);
  SELECT r INTO v_a FROM dblink_get_result('qa4743_a') AS t(r text);
  PERFORM * FROM dblink_get_result('qa4743_a') AS t(r text);
  PERFORM dblink_disconnect('qa4743_a');
  PERFORM dblink_disconnect('qa4743_b');
  SELECT card_id INTO v_card FROM public.booking_work_actions WHERE id = v_action;
  -- #4847 M6: no card is built; the old action is retired.
  IF v_a LIKE 'ERR:%' OR v_b IS DISTINCT FROM 'moved' OR v_card IS NOT NULL
     OR (SELECT status FROM public.book_call_leads WHERE id = v_call::uuid) <> 'moved'
     OR (SELECT state FROM public.booking_work_actions WHERE id = v_action) <> 'cancelled' THEN
    RAISE EXCEPTION 'T4743 FAIL: R-4 expected no deadlock, the move saved and the old action retired with no card; got builder=% move=% card=%', v_a, v_b, v_card;
  END IF;
  RAISE NOTICE 'PASS  R-4 the action builder and a Google move at once: no deadlock, the move saved, no card (#4847)';
END
$race$;

-- Cleanup: everything this suite committed.
SELECT pg_temp.qa4743_cleanup();
DROP FUNCTION public.qa4743_try(text);
DELETE FROM public.booking_day_holds WHERE scheduler_key = 'race-4743-cap';
DELETE FROM public.booking_scheduler_profiles WHERE key = 'race-4743-cap';
DO $c$
BEGIN
  IF EXISTS (SELECT 1 FROM public.booking_scheduler_profiles WHERE key = 'race-4743-cap')
     OR EXISTS (SELECT 1 FROM public.book_call_leads WHERE id::text LIKE '4743ad00-0000-4000-c000-%')
     OR EXISTS (SELECT 1 FROM public.admin_team_members WHERE email LIKE '%.qa4743@test.local')
     OR EXISTS (SELECT 1 FROM public.admin_audit_log WHERE target_id LIKE '4743ad00-0000-4000-c000-%')
     OR to_regprocedure('public.qa4743_try(text)') IS NOT NULL THEN
    RAISE EXCEPTION 'T4743 FAIL: cleanup left fixtures behind';
  END IF;
  RAISE NOTICE 'PASS  cleanup removed every fixture';
END
$c$;
