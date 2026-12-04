-- #4743 race (20290101134743): two real sessions (dblink) ask for the last
-- minutes of one scheduler day at the same moment; exactly one is held.
-- COMMITS its fixture (a private scheduler profile) in a suite-owned database
-- and removes it at the end.
--
-- MINGLA-INVARIANT: I-4743-DAY-CAP-LOCK | issue #4743 | booking_cap_hold takes one advisory lock per scheduler day and recounts after it (VOLATILE, read committed), so two bookers cannot pass the daily cap together.
--
-- FAILS-ON-REVERT: drop the pg_advisory_xact_lock in booking_cap_hold, or mark
-- it STABLE (the recount then reuses the snapshot from before the wait) ->
-- R-1 sees two holds.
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

-- Cleanup: everything this suite committed.
DELETE FROM public.booking_day_holds WHERE scheduler_key = 'race-4743-cap';
DELETE FROM public.booking_scheduler_profiles WHERE key = 'race-4743-cap';
DO $c$
BEGIN
  IF EXISTS (SELECT 1 FROM public.booking_scheduler_profiles WHERE key = 'race-4743-cap') THEN
    RAISE EXCEPTION 'T4743 FAIL: cleanup left the race profile behind';
  END IF;
  RAISE NOTICE 'PASS  cleanup removed the race profile and its holds';
END
$c$;
