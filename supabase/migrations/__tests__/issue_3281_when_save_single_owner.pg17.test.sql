\set ON_ERROR_STOP on

-- Issue #3281 (one-day-left events) — one owner for an event's dates.
-- Migration 20290107003281_issue_3281_when_save_single_owner.sql.
-- Run after the full migration chain on PostgreSQL 17. Everything rolls back.
--
-- MINGLA-INVARIANT: I-3281-WHEN-SAVE-SINGLE-OWNER | issue #3281 | every live When-save sets is_multi_date/is_recurring from the saved mode and rebuilds theme.business_event.whenMode/when/multiDates from event_dates.
-- MINGLA-INVARIANT: I-3281-UNSELLABLE-EVENTS-WATCHED | issue #3281 | ops_unsellable_published_events() lists on-sale events with no live date, single-date events with several live dates, and events whose saved whenMode disagrees with their columns; one live date beside cancelled ones is not listed.
--
-- Red before green: on the business_patch_event_when body before
-- 20290107003281, blocks s1 and s2 fail (is_multi_date and the copy keep two
-- days); s4..s6 fail because the repair and watch functions do not exist.

BEGIN;

CREATE FUNCTION pg_temp.ow_assert(p_ok boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #3281 one-owner FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $$;

CREATE FUNCTION pg_temp.ow_day(p_key text, p_offset integer) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('id', p_key, 'date', to_char(now() + (p_offset || ' days')::interval, 'YYYY-MM-DD'),
    'startTime', '18:00', 'endTime', '23:00',
    'overrides', jsonb_build_object('title', CASE WHEN p_key = 'md_b' THEN 'Night two' END,
      'description', NULL, 'venueName', NULL, 'address', NULL, 'onlineUrl', NULL));
$$;

CREATE FUNCTION pg_temp.ow_multi(p_dates jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('whenMode', 'multi_date', 'timezone', 'UTC', 'multiDates', p_dates);
$$;

CREATE FUNCTION pg_temp.ow_single(p_offset integer) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('whenMode', 'single', 'timezone', 'UTC',
    'when', jsonb_build_object('date', to_char(now() + (p_offset || ' days')::interval, 'YYYY-MM-DD'),
      'doorsOpen', '18:00', 'endsAt', '23:00'),
    -- the stale list a client may still send beside a single date
    'multiDates', jsonb_build_array(pg_temp.ow_day('md_a', 10), pg_temp.ow_day('md_b', 11)));
$$;

CREATE FUNCTION pg_temp.ow_copy(p_event uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT theme->'business_event' FROM public.events WHERE id = p_event;
$$;

-- A published free multi-date event (md_a, md_b, md_c) through the wizard's
-- publish, signed in as its owner.
CREATE FUNCTION pg_temp.ow_live(p_tag text, OUT o_event uuid, OUT o_user uuid) LANGUAGE plpgsql AS $$
DECLARE v_brand uuid := gen_random_uuid();
BEGIN
  o_user := gen_random_uuid(); o_event := gen_random_uuid();
  INSERT INTO auth.users (id) VALUES (o_user);
  INSERT INTO public.creator_accounts (id) VALUES (o_user);
  INSERT INTO public.brands (id, account_id, name, slug, payment_provider, default_currency)
    VALUES (v_brand, o_user, 'OW ' || p_tag, 'ow-' || p_tag || '-' || v_brand, 'stripe', 'GBP');
  UPDATE public.brand_team_members
     SET mingla_tos_version_accepted = '1.0', mingla_tos_accepted_at = now()
   WHERE brand_id = v_brand AND user_id = o_user;
  INSERT INTO public.events (id, brand_id, title, slug, event_type, status, visibility, timezone)
    VALUES (o_event, v_brand, 'OW ' || p_tag, 'ow-' || p_tag || '-' || o_event, 'event', 'draft', 'draft', 'UTC');
  PERFORM set_config('request.jwt.claim.sub', o_user::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM public.business_publish_event_draft(o_event, jsonb_build_object(
    'title', 'OW ' || p_tag, 'timezone', 'UTC', 'is_online', true, 'is_multi_date', true,
    'online_url', 'https://zoom.us/j/123456789',
    'theme', jsonb_build_object('business_draft', jsonb_build_object(
      'format', 'online', 'requestedVisibility', 'public', 'partyTypes', jsonb_build_array('festival'),
      'vibeTags', jsonb_build_array('exclusive', 'vibrant', 'artsy'),
      'whenMode', 'multi_date', 'multiDates', jsonb_build_array(
        pg_temp.ow_day('md_a', 10), pg_temp.ow_day('md_b', 11), pg_temp.ow_day('md_c', 12)),
      'tickets', jsonb_build_array(
        jsonb_build_object('name', 'All', 'isFree', true, 'price', 0, 'capacity', 50))))), NULL);
END $$;

-- s1: multi-date -> single keeps columns, copy and rows in step.
DO $s1$
DECLARE f record; v_copy jsonb;
BEGIN
  SELECT * INTO f FROM pg_temp.ow_live('single');
  PERFORM pg_temp.ow_assert((SELECT is_multi_date FROM public.events WHERE id = f.o_event)
    AND (SELECT count(*) FROM public.event_dates WHERE event_id = f.o_event) = 3, 's1 fixture: three dates, multi-date');
  PERFORM public.business_patch_event_when(f.o_event, pg_temp.ow_single(11), 'Make this a one-day event', NULL);
  v_copy := pg_temp.ow_copy(f.o_event);
  PERFORM pg_temp.ow_assert(NOT (SELECT is_multi_date FROM public.events WHERE id = f.o_event)
    AND NOT (SELECT is_recurring FROM public.events WHERE id = f.o_event),
    's1: is_multi_date is false after a save to one date');
  PERFORM pg_temp.ow_assert((SELECT count(*) FROM public.event_dates WHERE event_id = f.o_event) = 1,
    's1: one date row left');
  PERFORM pg_temp.ow_assert(v_copy->>'whenMode' = 'single'
    AND v_copy #>> '{when,date}' = to_char(now() + interval '11 days', 'YYYY-MM-DD')
    AND v_copy #>> '{when,doorsOpen}' = '18:00' AND v_copy #>> '{when,endsAt}' = '23:00'
    AND jsonb_typeof(v_copy->'multiDates') = 'null',
    's1: the copy says single on the kept date, with no stale day list (' || v_copy::text || ')');
  PERFORM pg_temp.ow_assert(NOT EXISTS (SELECT 1 FROM public.ops_unsellable_published_events() u WHERE u.event_id = f.o_event),
    's1: the watch does not flag it');
END $s1$;

-- s2: multi-date cut to one date (still saved as multi_date) — the copy has
-- exactly that date, and the watch does not flag it: one live date sells.
DO $s2$
DECLARE f record; v_copy jsonb;
BEGIN
  SELECT * INTO f FROM pg_temp.ow_live('down');
  PERFORM public.business_patch_event_when(f.o_event, pg_temp.ow_multi(jsonb_build_array(pg_temp.ow_day('md_b', 11))),
    'Keep the second night only', NULL);
  v_copy := pg_temp.ow_copy(f.o_event);
  PERFORM pg_temp.ow_assert(jsonb_array_length(v_copy->'multiDates') = 1
    AND v_copy #>> '{multiDates,0,id}' = 'md_b'
    AND v_copy #>> '{multiDates,0,date}' = to_char(now() + interval '11 days', 'YYYY-MM-DD')
    AND v_copy #>> '{multiDates,0,overrides,title}' = 'Night two',
    's2: the copy lists exactly the one date left, overrides kept (' || (v_copy->'multiDates')::text || ')');
  PERFORM pg_temp.ow_assert((SELECT is_multi_date FROM public.events WHERE id = f.o_event),
    's2: the saved mode (multi_date) is what the column says');
  PERFORM pg_temp.ow_assert(NOT EXISTS (SELECT 1 FROM public.ops_unsellable_published_events() u
      WHERE u.event_id = f.o_event),
    's2: the watch does not flag a multi-date event with one live date (it sells)');
END $s2$;

-- s3: multi-date 3 -> 2 keeps keys, rows and copy equal.
DO $s3$
DECLARE f record; v_copy jsonb;
BEGIN
  SELECT * INTO f FROM pg_temp.ow_live('two');
  PERFORM public.business_patch_event_when(f.o_event, pg_temp.ow_multi(jsonb_build_array(
    pg_temp.ow_day('md_a', 10), pg_temp.ow_day('md_c', 12))), 'Drop the middle night', NULL);
  v_copy := pg_temp.ow_copy(f.o_event);
  PERFORM pg_temp.ow_assert(v_copy->>'whenMode' = 'multi_date'
    AND (SELECT array_agg(x->>'id' ORDER BY x->>'date') FROM jsonb_array_elements(v_copy->'multiDates') x) = ARRAY['md_a', 'md_c']
    AND (SELECT array_agg(occurrence_key ORDER BY start_at) FROM public.event_dates WHERE event_id = f.o_event) = ARRAY['md_a', 'md_c'],
    's3: rows and copy both hold md_a and md_c');
  PERFORM pg_temp.ow_assert(NOT EXISTS (SELECT 1 FROM public.ops_unsellable_published_events() u WHERE u.event_id = f.o_event),
    's3: the watch does not flag a healthy two-date event');
END $s3$;

-- s4: the repair turns the Lagos shape (multi-date, one active row, stale
-- two-day copy) into single-date, and a second run does nothing.
DO $s4$
DECLARE f record; g record; v_copy jsonb; v_other_before jsonb; v_row_before record; v_row_after record;
BEGIN
  SELECT * INTO f FROM pg_temp.ow_live('lagos');
  -- Recreate production's broken state by hand: the dates were cut to md_c
  -- by the old body, which left the flag and the copy alone.
  DELETE FROM public.event_dates WHERE event_id = f.o_event AND occurrence_key <> 'md_c';
  UPDATE public.event_dates SET is_master = true WHERE event_id = f.o_event;
  PERFORM pg_temp.ow_assert(NOT EXISTS (SELECT 1 FROM public.ops_unsellable_published_events() u
      WHERE u.event_id = f.o_event),
    's4 fixture: one live date sells, so the watch does not list it');
  -- A healthy event that must not be touched.
  SELECT * INTO g FROM pg_temp.ow_live('bystander');
  v_other_before := (SELECT to_jsonb(e) - 'updated_at' FROM public.events e WHERE id = g.o_event);
  SELECT * INTO v_row_before FROM public.event_dates WHERE event_id = f.o_event;

  PERFORM pg_temp.ow_assert(public.issue_3281_repair_one_date_multi_events() >= 1, 's4: the repair updates the broken event');
  v_copy := pg_temp.ow_copy(f.o_event);
  SELECT * INTO v_row_after FROM public.event_dates WHERE event_id = f.o_event;
  PERFORM pg_temp.ow_assert(NOT (SELECT is_multi_date FROM public.events WHERE id = f.o_event)
    AND v_copy->>'whenMode' = 'single'
    AND v_copy #>> '{when,date}' = to_char(now() + interval '12 days', 'YYYY-MM-DD')
    AND jsonb_typeof(v_copy->'multiDates') = 'null',
    's4: the event is single-date on its one date (' || v_copy::text || ')');
  PERFORM pg_temp.ow_assert(to_jsonb(v_row_before) = to_jsonb(v_row_after), 's4: the date row is untouched');
  PERFORM pg_temp.ow_assert((SELECT to_jsonb(e) - 'updated_at' FROM public.events e WHERE id = g.o_event) = v_other_before,
    's4: a healthy multi-date event is untouched');
  PERFORM pg_temp.ow_assert(public.issue_3281_repair_one_date_multi_events() = 0, 's4: a second run changes nothing');
  PERFORM pg_temp.ow_assert(NOT EXISTS (SELECT 1 FROM public.ops_unsellable_published_events() u WHERE u.event_id = f.o_event),
    's4: the watch is clear after the repair');
END $s4$;

-- s5: the watch's other shapes, and what it leaves alone.
DO $s5$
DECLARE f record; g record; h record; v_past uuid;
BEGIN
  -- single-date with several live dates
  SELECT * INTO f FROM pg_temp.ow_live('several');
  UPDATE public.events SET is_multi_date = false WHERE id = f.o_event;
  PERFORM pg_temp.ow_assert(EXISTS (SELECT 1 FROM public.ops_unsellable_published_events() u
      WHERE u.event_id = f.o_event AND u.reason = 'single_date_several_dates' AND u.live_dates = 3)
    AND EXISTS (SELECT 1 FROM public.ops_unsellable_published_events() u
      WHERE u.event_id = f.o_event AND u.reason = 'copy_mode_differs'),
    's5: single-date with three live dates and a multi-date copy is flagged twice');
  -- a multi-date event whose dates have all ended is not on sale
  SELECT * INTO g FROM pg_temp.ow_live('ended');
  UPDATE public.event_dates SET start_at = start_at - interval '40 days', end_at = end_at - interval '40 days'
   WHERE event_id = g.o_event;
  DELETE FROM public.event_dates WHERE event_id = g.o_event AND occurrence_key <> 'md_a';
  PERFORM pg_temp.ow_assert(NOT EXISTS (SELECT 1 FROM public.ops_unsellable_published_events() u WHERE u.event_id = g.o_event),
    's5: an ended event is not listed');
  -- a draft is not listed
  SELECT * INTO h FROM pg_temp.ow_live('draft');
  DELETE FROM public.event_dates WHERE event_id = h.o_event AND occurrence_key <> 'md_a';
  UPDATE public.events SET status = 'draft' WHERE id = h.o_event;
  PERFORM pg_temp.ow_assert(NOT EXISTS (SELECT 1 FROM public.ops_unsellable_published_events() u WHERE u.event_id = h.o_event),
    's5: a draft is not listed');
END $s5$;

-- s5b (rework, P2-1): the watch matches what buyers are refused.
DO $s5b$
DECLARE f record; g record; h record; v_copy jsonb;
BEGIN
  -- One cancelled + one live date: sells, so not listed and not repaired.
  SELECT * INTO f FROM pg_temp.ow_live('onecancelled');
  DELETE FROM public.event_dates WHERE event_id = f.o_event AND occurrence_key = 'md_c';
  UPDATE public.event_dates SET status = 'cancelled', cancelled_at = now()
   WHERE event_id = f.o_event AND occurrence_key = 'md_a';
  PERFORM pg_temp.ow_assert(NOT EXISTS (SELECT 1 FROM public.ops_unsellable_published_events() u WHERE u.event_id = f.o_event),
    's5b: one cancelled + one live date is not listed');
  PERFORM public.issue_3281_repair_one_date_multi_events();
  PERFORM pg_temp.ow_assert((SELECT is_multi_date FROM public.events WHERE id = f.o_event),
    's5b: the repair leaves one cancelled + one live date as it is');
  -- Every date cancelled: no live date, listed.
  SELECT * INTO g FROM pg_temp.ow_live('nolive');
  UPDATE public.event_dates SET status = 'cancelled', cancelled_at = now() WHERE event_id = g.o_event;
  PERFORM pg_temp.ow_assert(EXISTS (SELECT 1 FROM public.ops_unsellable_published_events() u
      WHERE u.event_id = g.o_event AND u.reason = 'no_live_dates' AND u.live_dates = 0),
    's5b: an on-sale event with no live date is listed as no_live_dates');
  -- Column says single, copy says multi_date.
  SELECT * INTO h FROM pg_temp.ow_live('modediffers');
  DELETE FROM public.event_dates WHERE event_id = h.o_event AND occurrence_key <> 'md_a';
  UPDATE public.event_dates SET is_master = true WHERE event_id = h.o_event;
  UPDATE public.events SET is_multi_date = false WHERE id = h.o_event;
  PERFORM pg_temp.ow_assert(
    (SELECT array_agg(u.reason) FROM public.ops_unsellable_published_events() u WHERE u.event_id = h.o_event)
      = ARRAY['copy_mode_differs'],
    's5b: a saved mode that disagrees with the columns is listed as copy_mode_differs only');
  -- A healthy two-date event is not listed.
  PERFORM pg_temp.ow_assert(NOT EXISTS (SELECT 1 FROM public.ops_unsellable_published_events() u
      WHERE u.reason NOT IN ('no_live_dates', 'single_date_several_dates', 'copy_mode_differs')),
    's5b: the watch has only the three reasons');
END $s5b$;

-- s6: grants — only the service role reads the watch; no client calls the
-- repair or the copy builder.
DO $s6$
BEGIN
  PERFORM pg_temp.ow_assert(has_function_privilege('service_role', 'public.ops_unsellable_published_events()', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.ops_unsellable_published_events()', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.ops_unsellable_published_events()', 'EXECUTE'),
    's6: the watch is service_role only');
  PERFORM pg_temp.ow_assert(NOT has_function_privilege('authenticated', 'public.issue_3281_repair_one_date_multi_events()', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.issue_3281_repair_one_date_multi_events()', 'EXECUTE')
    AND NOT has_function_privilege('service_role', 'public.issue_3281_repair_one_date_multi_events()', 'EXECUTE'),
    's6: no API role can run the repair');
  PERFORM pg_temp.ow_assert(NOT has_function_privilege('authenticated',
      'public.issue_3281_when_snapshot_from_dates(uuid,text,jsonb,jsonb,text,jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('anon',
      'public.issue_3281_when_snapshot_from_dates(uuid,text,jsonb,jsonb,text,jsonb)', 'EXECUTE'),
    's6: no client can call the copy builder');
  PERFORM pg_temp.ow_assert(has_function_privilege('authenticated',
      'public.business_patch_event_when(uuid,jsonb,text,integer)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.business_patch_event_when(uuid,jsonb,text,integer)', 'EXECUTE'),
    's6: business_patch_event_when keeps its grants');
  PERFORM pg_temp.ow_assert(EXISTS (SELECT 1 FROM public.api_health_services WHERE service_key = 'unsellable_events')
    AND EXISTS (SELECT 1 FROM public.api_health_alert_state WHERE service_key = 'unsellable_events'),
    's6: the Admin tile and its alert state are registered');
END $s6$;

ROLLBACK;
