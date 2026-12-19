-- Issue #4943 — brand circle reach refresh stops starving most brands.
--
-- Before: issue_1777_refresh_brand_reach_batch ordered every candidate scope by
-- COALESCE(dirty_at, expires_at). dirty_at is never cleared after a refresh, so
-- ready scopes about to expire were ordered by when they were last dirtied, not
-- by when they expire. With LIMIT 20 the same ~50 brands were refreshed every
-- minute while ~60 of 131 brands sat expired for hours and Hosts saw reach
-- "unavailable". Capacity was also short: 131 brands x 2 rings with a 5-minute
-- expiry need about 52 refreshes a minute, and the cron job asked for 20.
--
-- After:
--   * dirty and failed scopes still go first, oldest dirty_at first;
--   * ready scopes are ordered by expires_at, so the scope closest to (or
--     longest past) expiry is refreshed next and every brand takes its turn;
--   * p_limit may go up to 80, and cron job issue_1777_brand_reach_refresh runs
--     batch(60) every minute (about 10 s of work at ~170 ms per refresh, well
--     inside the unchanged 45 s budget).
-- Everything else in the batch is copied unchanged from 20290218004943: the
-- writer advisory lock, the queue drain, the once-per-opening re-dirty, the
-- circuit close test, the 45 s budget, the 8 s statement_timeout, grants and
-- owner.

BEGIN;

CREATE OR REPLACE FUNCTION public.issue_1777_refresh_brand_reach_batch(p_limit integer DEFAULT 20)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=public,pg_temp
AS $function$
DECLARE
  v_row record; v_done integer:=0; v_started timestamptz:=clock_timestamp(); v_opened timestamptz;
  v_redirtied timestamptz; v_writer boolean:=false; v_redirty_done boolean:=false; v_all uuid[];
BEGIN
  IF p_limit IS NULL OR p_limit<1 OR p_limit>80 THEN RAISE EXCEPTION 'circle_limit_invalid'; END IF;
  -- One writer at a time: an overlapping cron run skips the drain and the
  -- re-dirty and only refreshes rows the other run has not locked.
  v_writer:=pg_try_advisory_xact_lock(hashtextextended('issue_4943:brand_reach_queue_writer',0));
  IF v_writer THEN
    BEGIN
      PERFORM public.issue_4943_drain_brand_reach_queue(5000);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4943_brand_reach_queue_drain_failed: %',SQLSTATE;
    END;
  END IF;
  SELECT opened_at,redirtied_for INTO v_opened,v_redirtied FROM public.brand_reach_control WHERE singleton AND circuit_open;
  IF v_opened IS NOT NULL AND v_writer AND v_redirtied IS DISTINCT FROM v_opened THEN
    v_all:=array(SELECT id FROM public.brands WHERE deleted_at IS NULL ORDER BY id);
    PERFORM 1 FROM public.brand_reach_refresh_state s WHERE s.brand_id=ANY(v_all) ORDER BY s.brand_id FOR UPDATE;
    PERFORM public.issue_1777_mark_brand_reach_dirty(v_all,'both');
    v_redirty_done:=true;
  END IF;
  -- #4943 fairness: dirty/failed by dirty_at, ready by expires_at. dirty_at is
  -- never cleared after a refresh, so it must not order ready scopes.
  FOR v_row IN
    SELECT s.brand_id,x.scope FROM public.brand_reach_refresh_state s
    CROSS JOIN LATERAL (VALUES('follower',s.followers_status,s.followers_dirty_at,s.followers_expires_at),('extended',s.extended_status,s.extended_dirty_at,s.extended_expires_at)) x(scope,status,dirty_at,expires_at)
    WHERE x.status IN ('dirty','failed') OR (x.status='ready' AND x.expires_at<statement_timestamp()+interval '1 minute')
    ORDER BY CASE x.status WHEN 'dirty' THEN 0 WHEN 'failed' THEN 1 ELSE 2 END,
      CASE WHEN x.status='ready' THEN x.expires_at ELSE x.dirty_at END NULLS FIRST,
      s.brand_id,x.scope
    LIMIT p_limit FOR UPDATE OF s SKIP LOCKED
  LOOP
    EXIT WHEN clock_timestamp()-v_started>=interval '45 seconds';
    BEGIN
      PERFORM set_config('statement_timeout','8s',true);
      PERFORM public.issue_1777_refresh_brand_reach(v_row.brand_id,v_row.scope);
      v_done:=v_done+1;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END LOOP;
  IF v_opened IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM public.brand_reach_refresh_state s WHERE
      s.followers_status IN ('dirty','failed') OR s.extended_status IN ('dirty','failed') OR
      (s.followers_status='ready' AND s.followers_refreshed_at<v_opened) OR (s.extended_status='ready' AND s.extended_refreshed_at<v_opened)
  ) THEN UPDATE public.brand_reach_control SET circuit_open=false,opened_at=NULL,safe_reason_code=NULL,redirtied_for=NULL,updated_at=statement_timestamp() WHERE singleton; END IF;
  IF v_redirty_done THEN
    -- Recorded at the end so the control row is not held for the whole run.
    -- A re-opening during this run (new opened_at) is re-dirtied next run.
    UPDATE public.brand_reach_control SET redirtied_for=v_opened WHERE singleton AND circuit_open AND opened_at=v_opened;
  END IF;
  RETURN v_done;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_1777_refresh_brand_reach_batch(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_1777_refresh_brand_reach_batch(integer) TO service_role;
ALTER FUNCTION public.issue_1777_refresh_brand_reach_batch(integer) OWNER TO postgres;

-- Cron: the every-minute job asks for 60 scopes instead of 20. Looked up by
-- name and current command, never by a hard-coded job id. Static on purpose
-- (no dynamic SQL). A stack without the job (local) gets a NOTICE, no change.
DO $issue_4943_cron$
DECLARE
  v_jobid bigint;
  v_command text;
BEGIN
  IF to_regclass('cron.job') IS NULL THEN
    RAISE NOTICE 'issue_4943: pg_cron is not installed; issue_1777_brand_reach_refresh not rescheduled';
    RETURN;
  END IF;
  SELECT j.jobid,j.command INTO v_jobid,v_command
  FROM cron.job j
  WHERE j.jobname='issue_1777_brand_reach_refresh'
     OR j.command ~ 'issue_1777_refresh_brand_reach_batch\(\s*20\s*\)'
  ORDER BY (j.jobname='issue_1777_brand_reach_refresh') DESC,j.jobid
  LIMIT 1;
  IF v_jobid IS NULL THEN
    RAISE NOTICE 'issue_4943: cron job issue_1777_brand_reach_refresh not found; nothing to change';
  ELSIF v_command !~ 'issue_1777_refresh_brand_reach_batch' THEN
    RAISE NOTICE 'issue_4943: cron job % does not run the brand reach batch (%); left unchanged',v_jobid,v_command;
  ELSE
    PERFORM cron.alter_job(job_id := v_jobid, command := 'SELECT public.issue_1777_refresh_brand_reach_batch(60);');
  END IF;
END;
$issue_4943_cron$;

DO $catalog$
DECLARE v_fn regprocedure:='public.issue_1777_refresh_brand_reach_batch(integer)'::regprocedure;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=v_fn AND prosecdef AND pg_get_userbyid(proowner)='postgres' AND proconfig=ARRAY['search_path=public, pg_temp']) THEN RAISE EXCEPTION 'issue_4943_function_security:%',v_fn; END IF;
  IF has_function_privilege('anon',v_fn,'EXECUTE') OR has_function_privilege('authenticated',v_fn,'EXECUTE') THEN RAISE EXCEPTION 'issue_4943_function_grant_leaked:%',v_fn; END IF;
  IF (SELECT prosrc FROM pg_proc WHERE oid=v_fn) LIKE '%COALESCE(x.dirty_at,x.expires_at)%' THEN RAISE EXCEPTION 'issue_4943_refresh_order_still_by_dirty_at'; END IF;
END;
$catalog$;

COMMIT;
