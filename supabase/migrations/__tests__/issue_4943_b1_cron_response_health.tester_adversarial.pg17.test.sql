-- #4943 B1 tester adversarial (pg17, run as supabase_admin after the full replay).
-- MINGLA-INVARIANT: I-4943-B1-RESPONSE-HEALTH-READ-BOUNDED | issue #4943 | the response-health read finishes
-- inside the PostgREST statement_timeout (8 s) at production volume (~88k cron run-history rows, ~5.3k
-- tracked requests per 6 h), and a pg_net timeout (status NULL, error_msg set, timed_out NULL) counts as bad.
-- Angle: production scale and production's real failure shape, not the happy path.
-- FAILS at 5ed6d1269e: PERF-1 is cancelled by the 8 s timeout (a LATERAL seq scan of
-- cron.job_run_details per tracked request; 24 s locally, ~10 min extrapolated on production's 405 MB table).
\set ON_ERROR_STOP 1
BEGIN;
DO $$
DECLARE v_job bigint; v_pid int := 4943001; v_req bigint := 9494300000; n bigint; r record;
BEGIN
  -- TIMEOUT-1: production's shape for job issue_4549_host_push_reconcile (2026-12-20): two runs, each answered
  -- by pg_net with status NULL, timed_out NULL, error_msg 'Timeout of 5000 ms reached...'.
  v_job := cron.schedule('t4943_adv_timeout_job', '0 0 1 1 *', 'SELECT 1');
  INSERT INTO cron.job_run_details(jobid, runid, job_pid, database, username, command, status, return_message, start_time, end_time)
  VALUES (v_job, nextval('cron.runid_seq'), v_pid, 'postgres', 'postgres', 'SELECT 1', 'succeeded', '1 row', now() - interval '40 minutes', now() - interval '40 minutes' + interval '1 second'),
         (v_job, nextval('cron.runid_seq'), v_pid + 1, 'postgres', 'postgres', 'SELECT 1', 'succeeded', '1 row', now() - interval '10 minutes', now() - interval '10 minutes' + interval '1 second');
  INSERT INTO public.ops_cron_http_requests(request_id, pid, url, at) VALUES
    (v_req, v_pid, 'https://x.supabase.co/functions/v1/host-push-reconcile', now() - interval '40 minutes'),
    (v_req + 1, v_pid + 1, 'https://x.supabase.co/functions/v1/host-push-reconcile', now() - interval '10 minutes');
  INSERT INTO net._http_response(id, status_code, content_type, headers, content, timed_out, error_msg, created) VALUES
    (v_req, NULL, NULL, NULL, NULL, NULL, 'Timeout of 5000 ms reached. Total time: 5000.8 ms', now() - interval '40 minutes'),
    (v_req + 1, NULL, NULL, NULL, NULL, NULL, 'Timeout of 5000 ms reached. Total time: 5000.9 ms', now() - interval '10 minutes');
  SELECT * INTO r FROM public.issue_4943_cron_response_health(6) h WHERE h.jobname = 't4943_adv_timeout_job';
  IF r.jobname IS NULL OR r.consecutive_bad <> 2 OR r.last_error NOT LIKE 'Timeout of 5000 ms%' THEN
    RAISE EXCEPTION 'T4943B1ADV FAIL: TIMEOUT-1 pg_net timeout rows must be attributed and counted bad (got %)', row_to_json(r);
  END IF;
  RAISE NOTICE 'PASS  TIMEOUT-1 a pg_net timeout (status NULL, error_msg set) is bad and attributed to its job';

  -- PERF-1: production volume.
  INSERT INTO cron.job_run_details(jobid, runid, job_pid, database, username, command, status, return_message, start_time, end_time)
  SELECT v_job, nextval('cron.runid_seq'), 5000000 + (g % 30000), 'postgres', 'postgres', 'SELECT 1', 'succeeded', '1 row',
         now() - g * interval '2.9 seconds', now() - g * interval '2.9 seconds' + interval '1 second'
  FROM generate_series(1, 88000) g;
  INSERT INTO public.ops_cron_http_requests(request_id, pid, url, at)
  SELECT v_req + 10 + g, 5000000 + (g % 30000), 'https://x.supabase.co/functions/v1/f' || (g % 60), now() - g * interval '4.1 seconds'
  FROM generate_series(1, 5300) g;
END $$;
ANALYZE cron.job_run_details;
ANALYZE public.ops_cron_http_requests;
SET LOCAL statement_timeout = '8s';
DO $$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM public.issue_4943_cron_response_health(6);
  RAISE NOTICE 'PASS  PERF-1 response health read at production volume finished under 8 s (% rows)', n;
EXCEPTION WHEN query_canceled THEN
  RAISE EXCEPTION 'T4943B1ADV FAIL: PERF-1 response health read did not finish inside the 8 s PostgREST timeout at production volume';
END $$;
ROLLBACK;
