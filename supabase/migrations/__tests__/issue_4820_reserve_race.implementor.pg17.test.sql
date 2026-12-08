-- Issue #4820 (spec update 4, T-R7, T-R11, T-R12 "including when called
-- concurrently"): booking_reserve_slot under real sessions (dblink) at the
-- same moment. COMMITS its fixtures (a private scheduler profile on its own
-- calendar, three teammates) in a suite-owned database and removes them at
-- the end.
--
--   R-1 (T-R7)  setting 1, no teammates: two bookers reserve overlapping
--               times at once; exactly one holds.
--   R-2 (T-R11) setting 2, three free teammates: three bookers reserve the
--               same time at once; exactly two hold.
--   R-3 (T-R12) setting 2, candidates {A, B}: two at once both hold, on two
--               different teammates; candidates {A} only: exactly one holds.
--
-- INVARIANT reserve-slot-cap-and-unique-teammate: gate booking_reserve_slot advisory lock per calendar + overlap count + teammate overlap; test this file
--
-- FAILS-ON-REVERT: drop the pg_advisory_xact_lock in booking_reserve_slot ->
-- R-1 holds twice and R-2 holds three times (each session counts before the
-- other's hold is committed); drop the teammate-overlap NOT EXISTS -> R-3
-- picks the same teammate twice.
\set ON_ERROR_STOP on
CREATE EXTENSION IF NOT EXISTS dblink;

CREATE OR REPLACE FUNCTION pg_temp.qa4820_cleanup() RETURNS void
LANGUAGE plpgsql AS $fn$
BEGIN
  DELETE FROM public.booking_slot_holds WHERE scheduler_key = 'race-4820-rr';
  DELETE FROM public.booking_scheduler_teammates WHERE scheduler_key = 'race-4820-rr';
  DELETE FROM public.booking_scheduler_profiles WHERE key = 'race-4820-rr';
  DELETE FROM public.admin_team_members WHERE email LIKE '%.qa4820@test.local';
END $fn$;
SELECT pg_temp.qa4820_cleanup();

INSERT INTO public.booking_scheduler_profiles (key, name, audience, calendar_id, time_zone, notify_to, duration_minutes, availability, enabled)
VALUES ('race-4820-rr', 'Race 4820', 'host', 'race-4820@test.local', 'America/New_York', 'seth@usemingla.com', 20,
        '{"weekdays":[1,2,3,4,5],"start_minute":540,"end_minute":1020,"min_notice_minutes":0,"lookahead_days":14,"max_open_days":5}',
        false);
INSERT INTO public.admin_team_members (email, role, status, accepted_at) VALUES
  ('ana.qa4820@test.local', 'growth', 'active', now()),
  ('bo.qa4820@test.local', 'growth', 'active', now()),
  ('cy.qa4820@test.local', 'growth', 'active', now());

-- Runs n reservations at the same moment: session 1 holds the lock for a
-- second, the others queue behind it. Returns each session's answer.
CREATE OR REPLACE FUNCTION pg_temp.qa4820_race(p_starts text[], p_cands text[], p_tag text) RETURNS text[]
LANGUAGE plpgsql AS $fn$
DECLARE
  v_conn text := format('dbname=%s user=%s host=127.0.0.1 port=%s', current_database(), current_user, current_setting('port'));
  v_out text[] := '{}'; v_r text; i integer;
BEGIN
  FOR i IN 1..cardinality(p_starts) LOOP
    PERFORM dblink_connect(p_tag || i, v_conn);
  END LOOP;
  FOR i IN 1..cardinality(p_starts) LOOP
    PERFORM dblink_send_query(p_tag || i, format(
      $q$SELECT (public.booking_reserve_slot('race-4820-rr', %L::timestamptz, %L::timestamptz + interval '20 minutes', %L::text[], gen_random_uuid()))::text
              || CASE WHEN %L::boolean THEN (CASE WHEN pg_sleep(1) IS NULL THEN '' ELSE '' END) ELSE '' END$q$,
      p_starts[i], p_starts[i], p_cands, (i = 1)));
    IF i = 1 THEN PERFORM pg_sleep(0.3); END IF;
  END LOOP;
  FOR i IN 1..cardinality(p_starts) LOOP
    SELECT r INTO v_r FROM dblink_get_result(p_tag || i) AS t(r text);
    v_out := v_out || v_r;
    PERFORM dblink_disconnect(p_tag || i);
  END LOOP;
  RETURN v_out;
END $fn$;

-- R-1 (T-R7): setting 1, no teammates.
DO $race$
DECLARE v text[]; v_ok integer;
BEGIN
  v := pg_temp.qa4820_race(ARRAY['2031-09-01T15:00:00Z', '2031-09-01T15:10:00Z'], '{}', 'r1_');
  SELECT count(*) INTO v_ok FROM unnest(v) x WHERE (x::jsonb->>'ok')::boolean;
  IF v_ok <> 1 OR (SELECT count(*) FROM public.booking_slot_holds WHERE scheduler_key = 'race-4820-rr') <> 1 THEN
    RAISE EXCEPTION 'T4820 FAIL: R-1 expected exactly one hold at setting 1, got %', v;
  END IF;
  RAISE NOTICE 'PASS  R-1 (T-R7) two overlapping reservations at once, setting 1, no teammates: exactly one held';
END
$race$;

-- R-2 (T-R11): setting 2, three free teammates, three bookers at once.
DELETE FROM public.booking_slot_holds WHERE scheduler_key = 'race-4820-rr';
INSERT INTO public.booking_scheduler_teammates (scheduler_key, teammate_email, calendar_id) VALUES
  ('race-4820-rr', 'ana.qa4820@test.local', 'ana.qa4820@test.local'),
  ('race-4820-rr', 'bo.qa4820@test.local', 'bo.qa4820@test.local'),
  ('race-4820-rr', 'cy.qa4820@test.local', 'cy.qa4820@test.local');
UPDATE public.booking_scheduler_profiles SET max_concurrent_calls = 2 WHERE key = 'race-4820-rr';
DO $race$
DECLARE v text[]; v_ok integer; v_people integer;
BEGIN
  v := pg_temp.qa4820_race(ARRAY['2031-09-02T15:00:00Z', '2031-09-02T15:00:00Z', '2031-09-02T15:05:00Z'],
                           ARRAY['ana.qa4820@test.local', 'bo.qa4820@test.local', 'cy.qa4820@test.local'], 'r2_');
  SELECT count(*), count(DISTINCT x::jsonb->>'teammate') INTO v_ok, v_people FROM unnest(v) x WHERE (x::jsonb->>'ok')::boolean;
  IF v_ok <> 2 OR v_people <> 2 THEN
    RAISE EXCEPTION 'T4820 FAIL: R-2 expected exactly two holds on two teammates at setting 2, got %', v;
  END IF;
  RAISE NOTICE 'PASS  R-2 (T-R11) three bookers at once, setting 2: two held on two teammates, the 3rd refused';
END
$race$;

-- R-3 (T-R12): candidates {A, B} twice at once; then {A} twice at once.
DELETE FROM public.booking_slot_holds WHERE scheduler_key = 'race-4820-rr';
DO $race$
DECLARE v text[]; v_ok integer; v_people integer;
BEGIN
  v := pg_temp.qa4820_race(ARRAY['2031-09-03T15:00:00Z', '2031-09-03T15:00:00Z'],
                           ARRAY['ana.qa4820@test.local', 'bo.qa4820@test.local'], 'r3_');
  SELECT count(*), count(DISTINCT x::jsonb->>'teammate') INTO v_ok, v_people FROM unnest(v) x WHERE (x::jsonb->>'ok')::boolean;
  IF v_ok <> 2 OR v_people <> 2 THEN
    RAISE EXCEPTION 'T4820 FAIL: R-3 expected both held on different teammates, got %', v;
  END IF;
  DELETE FROM public.booking_slot_holds WHERE scheduler_key = 'race-4820-rr';
  v := pg_temp.qa4820_race(ARRAY['2031-09-04T15:00:00Z', '2031-09-04T15:00:00Z'], ARRAY['ana.qa4820@test.local'], 'r4_');
  SELECT count(*) INTO v_ok FROM unnest(v) x WHERE (x::jsonb->>'ok')::boolean;
  IF v_ok <> 1 THEN
    RAISE EXCEPTION 'T4820 FAIL: R-3 expected one hold with a single candidate, got %', v;
  END IF;
  RAISE NOTICE 'PASS  R-3 (T-R12) two at once never share a teammate; with one candidate only one holds';
END
$race$;

-- Cleanup: everything this suite committed.
SELECT pg_temp.qa4820_cleanup();
DO $c$
BEGIN
  IF EXISTS (SELECT 1 FROM public.booking_scheduler_profiles WHERE key = 'race-4820-rr')
     OR EXISTS (SELECT 1 FROM public.admin_team_members WHERE email LIKE '%.qa4820@test.local')
     OR EXISTS (SELECT 1 FROM public.booking_slot_holds WHERE scheduler_key = 'race-4820-rr') THEN
    RAISE EXCEPTION 'T4820 FAIL: cleanup left fixtures behind';
  END IF;
  RAISE NOTICE 'PASS  cleanup removed every fixture';
END
$c$;
