-- Issue #4820 (main spec §4.1): anyone can book a call with Mingla up to
-- 180 days ahead, with at most 120 open days shown at once, on every
-- scheduler (host-demo, creator-call, local-call; Seth, 8 Dec 2026: the same
-- window for all three).
--
-- Data only. Idempotent: a second run updates 0 rows. Every other
-- availability key (booker_window, daily_cap_minutes, weekdays, hours,
-- notice) is kept by the jsonb merge. The table CHECK already allows
-- lookahead_days 1..180 and max_open_days 1..120 and is not changed.
--
-- Test: supabase/migrations/__tests__/issue_4820_booking_horizon.implementor.pg17.test.sql
BEGIN;
SET LOCAL lock_timeout = '10s';
UPDATE public.booking_scheduler_profiles
   SET availability = availability || '{"lookahead_days":180,"max_open_days":120}'::jsonb,
       updated_at = now()
 WHERE key IN ('host-demo','creator-call','local-call')
   AND (availability->'lookahead_days' IS DISTINCT FROM '180'::jsonb
     OR availability->'max_open_days'  IS DISTINCT FROM '120'::jsonb);
DO $$ BEGIN
  IF (SELECT count(*) FROM public.booking_scheduler_profiles
       WHERE key IN ('host-demo','creator-call','local-call')
         AND (availability->>'lookahead_days')::int = 180
         AND (availability->>'max_open_days')::int = 120) <> 3 THEN
    RAISE EXCEPTION 'issue_4820: expected 3 profiles at 180/120';
  END IF;
END $$;
COMMIT;
-- ROLLBACK (no down file):
-- UPDATE public.booking_scheduler_profiles SET availability = availability || '{"lookahead_days":14,"max_open_days":31}'::jsonb, updated_at = now() WHERE key = 'host-demo';
-- UPDATE public.booking_scheduler_profiles SET availability = availability || '{"lookahead_days":45,"max_open_days":31}'::jsonb, updated_at = now() WHERE key IN ('creator-call','local-call');
