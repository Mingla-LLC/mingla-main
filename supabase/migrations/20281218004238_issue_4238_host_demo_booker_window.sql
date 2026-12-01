-- Issue #4238 (wave 2): the host demo offers only times that suit the booker.
--
-- availability.booker_window = {start_minute, end_minute} is a window in the
-- BOOKER's own time zone: growth-tools-book offers a slot (and accepts a
-- booking) only when it starts at or after start_minute and ends at or before
-- end_minute that same day where the booker is. Absent = no booker window
-- (today's behaviour). Lagos bookers were offered times until about 02:00 their
-- time and 45 days out (real bookings at 22:20 and 01:20 Lagos).
--
--   1. A named CHECK: booker_window is absent, or an object with exactly
--      start_minute and end_minute, integers, 0 <= start < end <= 1440.
--   2. 'host-demo' only: booker_window 11:00-20:00 (660-1200) and
--      lookahead_days 14. creator-call and local-call are unchanged.
--   3. site_public_form (latest definition; replaces 20281217004238's): the
--      public form also carries after_submit.icp, the booking default's ICP,
--      only when it is one of the eight allowed values, so the booked nudge
--      speaks to the right business on the server. booking_defaults itself
--      stays private.
--
-- The edge function reads the profile per request, so this takes effect on
-- apply; the deployed function ignores an unknown key until the new code is
-- live, and the new code's built-in fallback for 'host-demo' matches this row.
--
-- ROLLBACK (manual):
--   UPDATE public.booking_scheduler_profiles
--      SET availability = (availability - 'booker_window') || '{"lookahead_days":45}'::jsonb, updated_at = now()
--    WHERE key = 'host-demo';
--   ALTER TABLE public.booking_scheduler_profiles DROP CONSTRAINT booking_scheduler_profiles_booker_window;
--   Restore site_public_form from 20281217004238_issue_4238_unfinished_forms.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.booking_scheduler_profiles
  ADD CONSTRAINT booking_scheduler_profiles_booker_window CHECK (
    NOT (availability ? 'booker_window')
    OR COALESCE((
      jsonb_typeof(availability->'booker_window') = 'object'
      AND (availability->'booker_window') - 'start_minute' - 'end_minute' = '{}'::jsonb
      AND jsonb_typeof(availability->'booker_window'->'start_minute') = 'number'
      AND jsonb_typeof(availability->'booker_window'->'end_minute') = 'number'
      AND (availability->'booker_window'->>'start_minute') ~ '^[0-9]{1,4}$'
      AND (availability->'booker_window'->>'end_minute') ~ '^[0-9]{1,4}$'
      AND (availability->'booker_window'->>'start_minute')::integer < (availability->'booker_window'->>'end_minute')::integer
      AND (availability->'booker_window'->>'end_minute')::integer <= 1440
    ), false));

UPDATE public.booking_scheduler_profiles
   SET availability = availability
         || jsonb_build_object('booker_window', jsonb_build_object('start_minute', 660, 'end_minute', 1200),
                               'lookahead_days', 14),
       updated_at = now()
 WHERE key = 'host-demo';

-- The public projection: 20281217004238's body plus after_submit.icp (an
-- allowed ICP value only). booking_defaults never leaves the server.
CREATE OR REPLACE FUNCTION public.site_public_form(p_def jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'v', p_def->'v',
    'audience', p_def->'audience',
    'fields', p_def->'fields',
    'design', p_def->'design',
    'own_page', p_def->'own_page',
    'prefill', p_def->'prefill',
    'ads', jsonb_build_object(
      'lead_on', p_def->'ads'->'lead_on',
      'goal', p_def->'ads'->'goal'),
    'after_submit', CASE
      WHEN jsonb_typeof(p_def->'after_submit') = 'object' THEN
        jsonb_strip_nulls(jsonb_build_object(
          'action', p_def->'after_submit'->'action',
          'scheduler_key', CASE WHEN p_def->'after_submit'->>'action' = 'book_call'
            THEN p_def->'after_submit'->'scheduler_key' END,
          'url', CASE WHEN p_def->'after_submit'->>'action' = 'link'
            THEN p_def->'after_submit'->'url' END,
          'icp', CASE WHEN jsonb_typeof(p_def->'after_submit'->'booking_defaults'->'icp') = 'string'
                       AND p_def->'after_submit'->'booking_defaults'->>'icp'
                           IN ('events','trips','experiences','restaurants','hotels','art','play','other')
            THEN p_def->'after_submit'->'booking_defaults'->'icp' END))
      ELSE NULL
    END,
    'capture', CASE WHEN p_def->'capture'->'unfinished' = 'true'::jsonb
      THEN jsonb_build_object('unfinished', true) END))
$$;
REVOKE ALL ON FUNCTION public.site_public_form(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.site_public_form(jsonb) TO service_role;

COMMENT ON CONSTRAINT booking_scheduler_profiles_booker_window ON public.booking_scheduler_profiles IS
  '#4238: availability.booker_window is absent, or {start_minute, end_minute} integers with 0 <= start < end <= 1440 (minutes in the booker''s own time zone).';

COMMIT;
