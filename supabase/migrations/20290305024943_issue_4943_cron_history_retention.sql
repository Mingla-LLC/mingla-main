-- #4943: keep 3 days of cron run history instead of 14.
--
-- cron.job_run_details is purged every 20 minutes by job issue_1647_cron_log_retention.
-- No reader needs more than 24 hours (issue_1647_cron_job_health 6 h,
-- city_pipeline_mv_refresh_health 24 h, outreach_health 24 h,
-- issue_3197_assert_public_search_converged latest success).
--
-- The purge is global, so it gains one exception: the brand reach refresh job
-- (issue_1777_brand_reach_refresh) always keeps at least 3 days (72 h), even if
-- the general retention is lowered further later.
--
-- MINGLA-INVARIANT: I-4943-CRON-HISTORY | issue #4943 | cron run history is purged to 3 days by job issue_1647_cron_log_retention, and the issue_1777_brand_reach_refresh job's history always keeps at least 72 hours

CREATE OR REPLACE FUNCTION public.issue_1647_purge_cron_run_details(
  p_retain_days integer DEFAULT 3,
  p_batch_limit integer DEFAULT 25000
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_deleted bigint;
  -- #4943: jobs whose history is kept for at least this many days.
  c_floor_days constant integer := 3;
  v_floor_jobs bigint[];
BEGIN
  IF p_retain_days < 1 THEN
    RAISE EXCEPTION 'issue #1647: refusing to purge cron run history with retain_days=%', p_retain_days;
  END IF;
  SELECT coalesce(array_agg(j.jobid), '{}') INTO v_floor_jobs
  FROM cron.job j
  WHERE j.jobname = 'issue_1777_brand_reach_refresh';

  WITH doomed AS (
    SELECT d.ctid
    FROM cron.job_run_details d
    WHERE d.end_time IS NOT NULL
      AND d.end_time < now() - make_interval(days => p_retain_days)
      AND (d.jobid <> ALL (v_floor_jobs)
           OR d.end_time < now() - make_interval(days => GREATEST(p_retain_days, c_floor_days)))
    LIMIT GREATEST(p_batch_limit, 1)
  )
  DELETE FROM cron.job_run_details d
  USING doomed
  WHERE d.ctid = doomed.ctid;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_1647_purge_cron_run_details(integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.issue_1647_purge_cron_run_details(integer, integer) FROM anon;
REVOKE ALL ON FUNCTION public.issue_1647_purge_cron_run_details(integer, integer) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.issue_1647_purge_cron_run_details(integer, integer) TO service_role;

COMMENT ON FUNCTION public.issue_1647_purge_cron_run_details(integer, integer) IS
  'Issue #1647, #4943. Bounded retention for cron.job_run_details: deletes at most p_batch_limit '
  'finished runs older than p_retain_days per call (job issue_1647_cron_log_retention runs it with 3). '
  'The issue_1777_brand_reach_refresh job always keeps at least 3 days. Returns the row count.';

DO $issue_4943_cron$
DECLARE
  v_jobid bigint;
BEGIN
  IF to_regclass('cron.job') IS NULL THEN
    RAISE NOTICE 'issue_4943: pg_cron is not installed; cron history retention not changed';
    RETURN;
  END IF;
  SELECT j.jobid INTO v_jobid
  FROM cron.job j
  WHERE j.jobname = 'issue_1647_cron_log_retention'
  ORDER BY j.jobid
  LIMIT 1;
  IF v_jobid IS NULL THEN
    RAISE NOTICE 'issue_4943: cron job issue_1647_cron_log_retention not found; nothing to change';
  ELSE
    PERFORM cron.alter_job(job_id := v_jobid,
      command := 'SELECT public.issue_1647_purge_cron_run_details(3, 25000)');
  END IF;
END;
$issue_4943_cron$;
