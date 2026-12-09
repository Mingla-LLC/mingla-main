-- MINGLA-INVARIANT: I-4238-PUBLIC-FORM-ICP-ONLY | issue #4238 | site_public_form exposes after_submit.icp (an allowed ICP value only) and never after_submit.booking_defaults.
-- MINGLA-INVARIANT: I-4238-HOST-DEMO-BOOKER-WINDOW | issue #4238 | The host demo scheduler offers and accepts only times inside 11:00-20:00 in the booker's own time zone and at most 14 days ahead (#4820: 180 days, Seth 8 Dec 2026); availability.booker_window is absent or two integer minutes 0 <= start < end <= 1440.
\set ON_ERROR_STOP on
-- #4238 wave 2: the host demo's booker window (executable pg17 proof after the
-- full replay). The edge-side enforcement is proven by
-- supabase/functions/growth-tools-book/issue_4238_booker_window.implementor.test.ts.
BEGIN;
CREATE FUNCTION pg_temp.b_assert(p_ok boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $a$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #4238 booker window FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $a$;
CREATE FUNCTION pg_temp.b_state(p_sql text) RETURNS text LANGUAGE plpgsql AS $a$
BEGIN EXECUTE p_sql; RETURN 'ok'; EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE; END $a$;

DO $t$
DECLARE a jsonb;
BEGIN
  SELECT availability INTO a FROM public.booking_scheduler_profiles WHERE key = 'host-demo';
  PERFORM pg_temp.b_assert(a->'booker_window' = '{"start_minute":660,"end_minute":1200}'::jsonb, 'host-demo has the 11:00-20:00 booker window');
  -- [TEST-MOD] #4820: every scheduler looks 180 days ahead (20290108004820).
  PERFORM pg_temp.b_assert((a->>'lookahead_days')::int = 180, 'host-demo looks 180 days ahead');
  PERFORM pg_temp.b_assert((a->>'start_minute')::int = 300 AND (a->>'end_minute')::int = 1200 AND (a->>'min_notice_minutes')::int = 720
                           AND (a->>'max_open_days')::int = 120 /* [TEST-MOD] #4820 */ AND a->'weekdays' = '[1,2,3,4,5]'::jsonb, 'host-demo keeps its other availability');
  PERFORM pg_temp.b_assert((SELECT bool_and(NOT (availability ? 'booker_window') AND (availability->>'lookahead_days')::int = 180 /* [TEST-MOD] #4820 */)
                              FROM public.booking_scheduler_profiles WHERE key IN ('creator-call','local-call')), 'creator-call and local-call are unchanged');
  PERFORM pg_temp.b_assert(EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'booking_scheduler_profiles_booker_window'), 'the named check exists');
END $t$;

DO $t$
DECLARE v text;
BEGIN
  FOREACH v IN ARRAY ARRAY[
    '{"start_minute":1200,"end_minute":660}', '{"start_minute":660}', '{"start_minute":660,"end_minute":1500}',
    '{"start_minute":660.5,"end_minute":1200}', '{"start_minute":"660","end_minute":1200}',
    '{"start_minute":660,"end_minute":1200,"extra":1}', '[660,1200]', '"11:00"'] LOOP
    PERFORM pg_temp.b_assert(pg_temp.b_state(format(
      $q$UPDATE public.booking_scheduler_profiles SET availability = availability || jsonb_build_object('booker_window', %L::jsonb) WHERE key = 'creator-call'$q$, v)) = '23514',
      'a bad booker_window is refused: ' || v);
  END LOOP;
  PERFORM pg_temp.b_assert(pg_temp.b_state($q$UPDATE public.booking_scheduler_profiles SET availability = availability || '{"booker_window":{"start_minute":0,"end_minute":1440}}' WHERE key = 'creator-call'$q$) = 'ok', 'a whole-day window is accepted');
  PERFORM pg_temp.b_assert(pg_temp.b_state($q$UPDATE public.booking_scheduler_profiles SET availability = availability - 'booker_window' WHERE key = 'host-demo'$q$) = 'ok', 'removing the window is accepted');
END $t$;
DO $t$
DECLARE d jsonb := public.forms_default_definition('host', NULL) || '{"capture":{"unfinished":true}}'::jsonb; p jsonb; v text;
BEGIN
  FOREACH v IN ARRAY ARRAY['events','trips','experiences','restaurants','hotels','art','play','other'] LOOP
    p := public.site_public_form(d || jsonb_build_object('after_submit', jsonb_build_object('action','book_call','scheduler_key','host-demo','booking_defaults', jsonb_build_object('icp', v))));
    PERFORM pg_temp.b_assert(p->'after_submit'->>'icp' = v AND NOT (p->'after_submit' ? 'booking_defaults') AND p::text NOT LIKE '%booking_defaults%',
      'the public form carries icp ' || v || ' and never booking_defaults');
  END LOOP;
  p := public.site_public_form(d || '{"after_submit":{"action":"book_call","scheduler_key":"host-demo","booking_defaults":{"icp":"<script>"}}}'::jsonb);
  PERFORM pg_temp.b_assert(NOT (p->'after_submit' ? 'icp') AND p::text NOT LIKE '%booking_defaults%' AND p::text NOT LIKE '%script%', 'an unknown icp is not exposed');
  p := public.site_public_form(d || '{"after_submit":{"action":"book_call","scheduler_key":"host-demo","booking_defaults":{"icp":["events"]}}}'::jsonb);
  PERFORM pg_temp.b_assert(NOT (p->'after_submit' ? 'icp'), 'a non-string icp is not exposed');
  p := public.site_public_form(d || '{"after_submit":{"action":"book_call","scheduler_key":"host-demo"}}'::jsonb);
  PERFORM pg_temp.b_assert(p->'after_submit' = '{"action":"book_call","scheduler_key":"host-demo"}'::jsonb AND p->'capture' = '{"unfinished":true}'::jsonb, 'no default: no icp; capture still projected');
  PERFORM pg_temp.b_assert(jsonb_typeof(public.site_public_forms()) = 'object', 'site_public_forms still builds');
END $t$;
ROLLBACK;
