-- MINGLA-INVARIANT: I-4943-CRON-HISTORY | issue #4943 | cron run history is purged to 2 days (hourly, #4943 B3 / D-14) by job issue_1647_cron_log_retention, and the issue_1777_brand_reach_refresh job's history always keeps at least 72 hours
\set ON_ERROR_STOP on
-- #4943 trim (20290305004943 .. 20290305044943), on the fully replayed schema.
-- Everything is rolled back.
--   T1  place_external_reviews.raw is gone
--   T2  the raw_google_data strip removes photos, reviews and regularOpeningHours
--       from ordinary places, keeps every other key, and leaves claimed and
--       business-authored places byte-for-byte unchanged; a re-run strips nothing;
--       the strip does not bump updated_at, an ordinary update still does
--   T3  the strip tools are not callable by anon or authenticated
--   T4  cron job issue_1647_cron_log_retention runs the purge with (2, 25000)
--       (TEST-MOD-APPROVED #4943: B3 20290311004943 moved the window from 3 to 2 days, decision D-14)
--   T5  the purge deletes other jobs' history past the retention, and the
--       brand reach refresh job keeps at least 72 h even at retention 1
--   T6  pg_repack is enabled when available. (The three leftover backup tables are NOT dropped here: each
--       has a place_pool_id column, so dropping them moves the #2099 pending-venue dependency seal and
--       would switch off the pending venue identity correction until a reviewed repin ships.)
-- FAILS-ON-REVERT: without the migrations T1, T3-T6 raise (column present, functions
-- missing, cron command still (14, 25000), job 80 history purged at retention 1).
BEGIN;
SET LOCAL client_min_messages = warning;

-- T1
DO $t1$
BEGIN
  IF to_regclass('public.place_external_reviews') IS NULL THEN
    RAISE EXCEPTION 'T1 setup: place_external_reviews does not exist';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.place_external_reviews'::regclass
             AND attname = 'raw' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'T1: place_external_reviews.raw still exists';
  END IF;
END;
$t1$;

-- T2
INSERT INTO public.place_pool (id, name, lat, lng, is_active, is_claimed, raw_google_data) VALUES
 ('49432000-0000-4000-8000-000000000001', 'T4943 plain', 1, 1, true, false,
  '{"displayName":{"text":"Plain"},"location":{"latitude":1},"types":["cafe"],"photos":[{"name":"p"}],"reviews":[{"r":1}],"regularOpeningHours":{"w":[1]}}'),
 ('49432000-0000-4000-8000-000000000002', 'T4943 claimed', 1, 1, true, true,
  '{"displayName":{"text":"Claimed"},"photos":[{"name":"p"}],"reviews":[{"r":1}],"regularOpeningHours":{"w":[1]}}'),
 ('49432000-0000-4000-8000-000000000003', 'T4943 authored', 1, 1, true, false,
  '{"source":"business_authored","photos":[{"name":"p"}],"regularOpeningHours":{"w":[1]}}'),
 ('49432000-0000-4000-8000-000000000004', 'T4943 diff', 1, 1, true, false,
  '{"business_claim_diff":{"archived_google":{"name":"Old"}},"reviews":[{"r":1}]}'),
 ('49432000-0000-4000-8000-000000000005', 'T4943 only photos', 1, 1, true, false,
  '{"photos":[{"name":"p"}]}');

-- Pin a known old updated_at without the trigger (insert path has no bump).
CREATE TEMP TABLE t4943_ids ON COMMIT DROP AS SELECT id FROM public.place_pool WHERE name LIKE 'T4943 %';
ALTER TABLE public.place_pool DISABLE TRIGGER update_place_pool_updated_at;
UPDATE public.place_pool SET updated_at = '2020-01-01 00:00:00+00' WHERE id IN (SELECT id FROM t4943_ids);
ALTER TABLE public.place_pool ENABLE TRIGGER update_place_pool_updated_at;

CREATE TEMP TABLE t4943_before ON COMMIT DROP AS
SELECT id, raw_google_data FROM public.place_pool WHERE name LIKE 'T4943 %';

DO $t2$
DECLARE
  v_after uuid;
  v_row record;
  v_total bigint := 0;
  v_rerun bigint := 0;
  v_guard integer := 0;
BEGIN
  LOOP
    SELECT * INTO v_row FROM public.issue_4943_strip_place_raw_batch(v_after, 500);
    EXIT WHEN v_row.last_id IS NULL;
    v_after := v_row.last_id; v_total := v_total + v_row.stripped;
    v_guard := v_guard + 1;
    IF v_guard > 100000 THEN RAISE EXCEPTION 'T2: batch loop never ended'; END IF;
  END LOOP;
  IF v_total < 2 THEN
    RAISE EXCEPTION 'T2: expected at least the 2 ordinary test places stripped, got %', v_total;
  END IF;

  IF (SELECT raw_google_data FROM public.place_pool WHERE id = '49432000-0000-4000-8000-000000000001')
     IS DISTINCT FROM '{"displayName":{"text":"Plain"},"location":{"latitude":1},"types":["cafe"]}'::jsonb THEN
    RAISE EXCEPTION 'T2: ordinary place not stripped to the slim shape: %',
      (SELECT raw_google_data FROM public.place_pool WHERE id = '49432000-0000-4000-8000-000000000001');
  END IF;
  IF (SELECT raw_google_data FROM public.place_pool WHERE id = '49432000-0000-4000-8000-000000000005')
     IS DISTINCT FROM '{}'::jsonb THEN
    RAISE EXCEPTION 'T2: photos-only place not stripped';
  END IF;
  IF EXISTS (
    SELECT 1 FROM t4943_before b JOIN public.place_pool p USING (id)
    WHERE b.id IN ('49432000-0000-4000-8000-000000000002','49432000-0000-4000-8000-000000000003',
                   '49432000-0000-4000-8000-000000000004')
      AND p.raw_google_data IS DISTINCT FROM b.raw_google_data) THEN
    RAISE EXCEPTION 'T2: a business-owned place was changed';
  END IF;
  IF (SELECT count(*) FROM public.place_pool
      WHERE jsonb_typeof(raw_google_data) = 'object'
        AND raw_google_data ?| ARRAY['photos','reviews','regularOpeningHours']
        AND NOT public.issue_4943_place_raw_is_protected(is_claimed, claimed_by, business_author_brand_id, raw_google_data)) <> 0 THEN
    RAISE EXCEPTION 'T2: an unprotected place still carries a stripped key';
  END IF;

  -- the strip does not bump updated_at, and leaves the setting off afterwards
  IF EXISTS (SELECT 1 FROM public.place_pool WHERE id IN (SELECT id FROM t4943_ids)
             AND updated_at <> '2020-01-01 00:00:00+00') THEN
    RAISE EXCEPTION 'T2: the strip bumped place_pool.updated_at';
  END IF;
  IF coalesce(current_setting('mingla.issue_4943_raw_strip', true), '') = 'on' THEN
    RAISE EXCEPTION 'T2: the strip left mingla.issue_4943_raw_strip on';
  END IF;
  UPDATE public.place_pool SET name = 'T4943 plain renamed' WHERE id = '49432000-0000-4000-8000-000000000001';
  IF (SELECT updated_at FROM public.place_pool WHERE id = '49432000-0000-4000-8000-000000000001')
     = '2020-01-01 00:00:00+00' THEN
    RAISE EXCEPTION 'T2: an ordinary update no longer bumps updated_at';
  END IF;

  v_after := NULL;
  LOOP
    SELECT * INTO v_row FROM public.issue_4943_strip_place_raw_batch(v_after, 5000);
    EXIT WHEN v_row.last_id IS NULL;
    v_after := v_row.last_id; v_rerun := v_rerun + v_row.stripped;
  END LOOP;
  IF v_rerun <> 0 THEN RAISE EXCEPTION 'T2: a re-run stripped % more rows', v_rerun; END IF;

  BEGIN
    PERFORM public.issue_4943_strip_place_raw_batch(NULL, 5001);
    RAISE EXCEPTION 'T2: batch size 5001 was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'issue #4943: batch size%' THEN RAISE; END IF;
  END;
END;
$t2$;

-- T3
DO $t3$
DECLARE v_fn text;
BEGIN
  IF to_regprocedure('public.issue_4943_strip_place_raw_all(integer,integer)') IS NULL THEN
    RAISE EXCEPTION 'T3: procedure issue_4943_strip_place_raw_all is missing';
  END IF;
  FOREACH v_fn IN ARRAY ARRAY['public.issue_4943_strip_place_raw_batch(uuid,integer)',
                              'public.issue_4943_strip_place_raw_all(integer,integer)',
                              'public.issue_1647_purge_cron_run_details(integer,integer)'] LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'T3: % is executable by anon or authenticated', v_fn;
    END IF;
  END LOOP;
END;
$t3$;

-- T4
DO $t4$
DECLARE v_cmd text;
BEGIN
  SELECT command INTO v_cmd FROM cron.job WHERE jobname = 'issue_1647_cron_log_retention';
  IF v_cmd IS NULL THEN RAISE EXCEPTION 'T4: cron job issue_1647_cron_log_retention is missing'; END IF;
  IF v_cmd !~ 'issue_1647_purge_cron_run_details\(\s*2\s*,\s*25000\s*\)' THEN
    RAISE EXCEPTION 'T4: retention job runs %, expected (2, 25000)', v_cmd;
  END IF;
END;
$t4$;

-- T5
DO $t5$
DECLARE
  v_reach bigint;
  v_other bigint;
BEGIN
  SELECT jobid INTO v_reach FROM cron.job WHERE jobname = 'issue_1777_brand_reach_refresh';
  SELECT jobid INTO v_other FROM cron.job WHERE jobname = 'issue_1647_cron_log_retention';
  IF v_reach IS NULL OR v_other IS NULL THEN
    RAISE EXCEPTION 'T5 setup: cron jobs missing (reach %, retention %)', v_reach, v_other;
  END IF;
  INSERT INTO cron.job_run_details (jobid, runid, job_pid, database, username, command, status, return_message, start_time, end_time)
  SELECT j, 949430000 + n, 0, 'postgres', 'postgres', 't4943', 'succeeded', 't4943',
         now() - make_interval(hours => h), now() - make_interval(hours => h)
  FROM (VALUES (v_reach, 1, 60), (v_reach, 2, 80), (v_other, 3, 60), (v_other, 4, 80), (v_reach, 5, 30), (v_other, 6, 30)) v(j, n, h);

  -- retention 3 days: 80 h old rows go for both jobs, 60 h rows stay
  PERFORM public.issue_1647_purge_cron_run_details(3, 10000000);
  IF (SELECT array_agg(runid - 949430000 ORDER BY runid) FROM cron.job_run_details WHERE command = 't4943')
     IS DISTINCT FROM ARRAY[1,3,5,6]::bigint[] THEN
    RAISE EXCEPTION 'T5: after retention 3 left %',
      (SELECT array_agg(runid - 949430000 ORDER BY runid) FROM cron.job_run_details WHERE command = 't4943');
  END IF;

  -- retention 1 day: other job's 60 h and 30 h rows go, the reach job keeps its 60 h and 30 h rows
  PERFORM public.issue_1647_purge_cron_run_details(1, 10000000);
  IF (SELECT array_agg(runid - 949430000 ORDER BY runid) FROM cron.job_run_details WHERE command = 't4943')
     IS DISTINCT FROM ARRAY[1,5]::bigint[] THEN
    RAISE EXCEPTION 'T5: after retention 1 left % (brand reach job must keep 72 h)',
      (SELECT array_agg(runid - 949430000 ORDER BY runid) FROM cron.job_run_details WHERE command = 't4943');
  END IF;
END;
$t5$;

-- T6
DO $t6$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_repack')
     AND NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_repack') THEN
    RAISE EXCEPTION 'T6: pg_repack is available but not enabled';
  END IF;
END;
$t6$;

ROLLBACK;
