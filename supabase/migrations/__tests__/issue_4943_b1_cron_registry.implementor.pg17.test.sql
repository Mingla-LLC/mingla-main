-- #4943 step B slice B1 (20290309204943, 20290309214943): every scheduled job is
-- registered, the 12 jobs that had no migration are rebuilt from migrations
-- exactly as production runs them, the broken hourly calendar reminder is three
-- inactive jobs, and each cron HTTP call's response is attributed to its job.
-- Runs after the full chain; BEGIN ... ROLLBACK.
--
-- MINGLA-INVARIANT: I-4943-B1-CRON-REGISTRY | issue #4943 | every cron.job name is in public.ops_cron_registry with the same schedule and on/off state, and every registry row marked live has its job (issue_4943_cron_registry_drift() is empty); on a stack without Vault rows only the pinned Vault-gated jobs may be absent.
-- MINGLA-INVARIANT: I-4943-B1-CRON-ADOPTED | issue #4943 | the jobs adopted from production (6 legacy still in use, gig timers, Gmail backfill and renew) exist after a rebuild from migrations with production's schedule and byte-identical command (md5 read from production 2026-12-20); the two adopted jobs for removed features (cleanup-stale-leaderboard-presence, expire-tag-along-requests) are removed by 20290311014943.
-- MINGLA-INVARIANT: I-4943-B1-REMINDERS-OFF | issue #4943 | notify-calendar-reminder-hourly is gone; notify-calendar-reminder-tomorrow/today/feedback exist INACTIVE and send reminderType tomorrow/today/feedback.
-- MINGLA-INVARIANT: I-4943-B1-RESPONSE-ATTRIBUTED | issue #4943 | every net.http_request_queue insert made from a pg_cron session is recorded with its backend pid (other sessions are not recorded); issue_4943_cron_response_health attributes it to the cron run on that pid and counts >=400 / timeout responses in a trailing streak; recording never blocks the request and waits at most 100 ms for a lock.
-- MINGLA-INVARIANT: I-4943-B1-PUSH-RECONCILE-TIMEOUT | issue #4943 | issue_4549_host_push_reconcile calls host-push-reconcile with timeout_milliseconds 55000 and an otherwise unchanged command.
--
-- FAILS-ON-REVERT: without 20290309214943 ADOPT-1 finds none of the 11 jobs and
-- REM-1 finds the reminder jobs missing; without 20290309204943 the registry,
-- drift function, trigger and health function do not exist (REG-0 raises).
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4943b1_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943B1 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

SELECT public.t4943b1_ok(
  to_regclass('public.ops_cron_registry') IS NOT NULL
  AND to_regclass('public.ops_cron_http_requests') IS NOT NULL
  AND to_regprocedure('public.issue_4943_cron_registry_drift()') IS NOT NULL
  AND to_regprocedure('public.issue_4943_cron_response_health(integer)') IS NOT NULL
  AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'net.http_request_queue'::regclass AND tgname = 'issue_4943_track_cron_http'),
  'REG-0 registry, drift check, request tracking trigger and response health exist');

-- ── Registry, both ways ────────────────────────────────────────────────────
-- Jobs whose owner migration schedules them only when Vault holds supabase_url
-- and service_role_key (true in production, false on a bare CI stack).
CREATE TEMP TABLE t4943b1_vault_gated(jobname text) ON COMMIT DROP;
INSERT INTO t4943b1_vault_gated VALUES
  ('issue_3720_product_avengers_reconcile'), ('issue_3872_creator_media_reaper'), ('issue_3872_discount_maintenance'),
  ('issue_3872_payee_payout_sweep'), ('issue_4114_chat_media_cleanup'), ('issue_4339_book_call_calendar_sync'),
  ('issue_4402_gig_payment_reconcile'), ('issue_4452_forms_automation_sender'), ('issue_4571_crm_cadence_sweep'),
  ('issue_4640_booking_lifecycle'), ('issue_4847_call_ai'), ('issue_4847_outreach_runner'),
  ('issue_4847_pressone_contacts'), ('issue_4847_recording_retry'), ('refresh_admin_place_pool_mv');

SELECT public.t4943b1_ok(
  NOT EXISTS (SELECT 1 FROM public.issue_4943_cron_registry_drift() d WHERE d.problem <> 'missing'),
  'REG-1 no live job is unregistered, and none runs on a schedule or active flag other than registered');

SELECT public.t4943b1_ok(
  NOT EXISTS (
    SELECT 1 FROM public.issue_4943_cron_registry_drift() d
    WHERE d.problem = 'missing'
      AND (EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'supabase_url')
           OR d.jobname NOT IN (SELECT jobname FROM t4943b1_vault_gated))),
  'REG-2 every registered job exists (only Vault-gated jobs may be absent, and only without Vault rows)');

SELECT public.t4943b1_ok(
  -- Floor, not an exact pin: later issues add jobs (each with its own registry row; drift catches a missing one).
  (SELECT count(*) FROM public.ops_cron_registry WHERE status = 'live') >= 119
  AND (SELECT count(*) FROM public.ops_cron_registry WHERE jobname = 'issue_4962_email_deliverability_evaluator') = 1
  AND NOT EXISTS (SELECT 1 FROM public.ops_cron_registry WHERE class = 'C' AND schedule !~ '^\S+( \S+){4}$'),
  'REG-3 registry holds at least 119 live jobs (incl. #4847 card links audit) and the #4962 evaluator; every class C job keeps a five-field clock');

-- Drift is caught: a hand-made job shows as unregistered, a registry row with
-- no job shows as missing, a changed schedule shows as a mismatch.
SELECT cron.schedule('t4943b1_hand_made', '*/7 * * * *', 'SELECT 1');
INSERT INTO public.ops_cron_registry(jobname, schedule, class, owner_migration) VALUES ('t4943b1_gone', '0 1 * * *', 'A', 'x.sql');
UPDATE public.ops_cron_registry SET schedule = '1 3 * * 0' WHERE jobname = 'cleanup-old-notifications';
SELECT public.t4943b1_ok(
  EXISTS (SELECT 1 FROM public.issue_4943_cron_registry_drift() WHERE jobname = 't4943b1_hand_made' AND problem = 'unregistered')
  AND EXISTS (SELECT 1 FROM public.issue_4943_cron_registry_drift() WHERE jobname = 't4943b1_gone' AND problem = 'missing')
  AND EXISTS (SELECT 1 FROM public.issue_4943_cron_registry_drift() WHERE jobname = 'cleanup-old-notifications' AND problem = 'schedule_mismatch'),
  'REG-4 the drift check names unregistered, missing and rescheduled jobs');

-- ── Adoption ───────────────────────────────────────────────────────────────
CREATE TEMP TABLE t4943b1_prod(jobname text, schedule text, md5 text) ON COMMIT DROP;
INSERT INTO t4943b1_prod VALUES
  -- #4943 B13 (20290315104943) changed only this command: the cleanup's delete no longer broadcasts.
  ('cleanup-old-notifications', '0 3 * * 0', '912d5639d58b62e625a6c9805e7ea35d'),
  ('notify-holiday-reminder-daily', '0 9 * * *', '71244e413b7fa2487d5c59790bb91a5f'),
  ('compute-engagement-scores-weekly', '0 6 * * 1', '19c837da88d8f2562a7b4b7af915f726'),
  ('notify-birthday-reminder-daily', '0 9 * * *', '5fb488c3e0157fb95f28ef9eecc1ea06'),
  ('orch_0558_match_telemetry_purge', '0 3 * * *', 'b8d3bfb534f8d8a63a9c0861769a4626'),
  ('issue_4402_gig_timers', '7-59/15 * * * *', 'c750b0d11e7d93545cb4f0108d1b7f4d'),
  ('issue_4847_gmail_backfill', '*/5 * * * *', '479bb636daba1c5a7cf95c20b3f681c7'),
  ('issue_4847_gmail_renew', '20 4 * * *', '56eeeb55e3f18d3c7e396c025f8eccdf');
SELECT public.t4943b1_ok(
  (SELECT count(*) FROM t4943b1_prod p JOIN cron.job j
     ON j.jobname = p.jobname AND j.schedule = p.schedule AND md5(j.command) = p.md5 AND j.active) = 8
  -- TEST-MOD-APPROVED #4943: the dead-feature removal (20290311014943) retires the two
  -- adopted jobs that only tended dropped tables (leaderboard presence, tag-along).
  AND NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname IN ('cleanup-stale-leaderboard-presence', 'expire-tag-along-requests'))
  AND NOT EXISTS (SELECT 1 FROM public.ops_cron_registry WHERE jobname IN ('cleanup-stale-leaderboard-presence', 'expire-tag-along-requests'))
  -- #4931: these three go from the minute runner now, at the time the team picks.
  AND NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname IN ('notify-lifecycle-daily', 'issue_3200_stripe_kyc_stall_reminder', 'brand-site-plan-reminders'))
  AND NOT EXISTS (SELECT 1 FROM public.ops_cron_registry WHERE jobname IN ('notify-lifecycle-daily', 'issue_3200_stripe_kyc_stall_reminder', 'brand-site-plan-reminders')),
  'ADOPT-1 the 8 adopted jobs still in use exist, active, with production''s schedule and byte-identical command; the 2 for removed features are gone');

SELECT public.t4943b1_ok(
  NOT EXISTS (SELECT 1 FROM cron.job WHERE command ~ 'eyJ[A-Za-z0-9_-]{10,}'),
  'ADOPT-2 no job command carries an inline key (Vault by name only)');

-- ── Calendar reminders ─────────────────────────────────────────────────────
SELECT public.t4943b1_ok(
  NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'notify-calendar-reminder-hourly')
  AND (SELECT count(*) FROM cron.job j
       WHERE (j.jobname, j.schedule) IN (('notify-calendar-reminder-tomorrow', '0 18 * * *'),
                                         ('notify-calendar-reminder-today', '0 8 * * *'),
                                         ('notify-calendar-reminder-feedback', '0 20 * * *'))
         AND NOT j.active
         AND j.command LIKE '%/functions/v1/notify-calendar-reminder''%'
         AND j.command LIKE '%"reminderType": "' || split_part(j.jobname, '-', 4) || '"%') = 3,
  'REM-1 hourly job gone; tomorrow/today/feedback exist INACTIVE, each sending its own reminderType');

-- ── Host push reconcile timeout ────────────────────────────────────────────
SELECT public.t4943b1_ok(
  NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4549_host_push_reconcile')
  OR (SELECT md5(command) = '11fb80ef5afc42fb8d5d265391a2ef0a' AND command LIKE '%timeout_milliseconds := 55000%' AND schedule = '*/30 * * * *'
        FROM cron.job WHERE jobname = 'issue_4549_host_push_reconcile'),
  'PUSH-1 host push reconcile waits up to 55000 ms, schedule unchanged');

-- ── Response attribution ───────────────────────────────────────────────────
-- Only pg_cron sessions are recorded: a call from this psql session first.
INSERT INTO net.http_request_queue(method, url, headers, body, timeout_milliseconds)
VALUES ('POST', 'http://127.0.0.1:9/functions/v1/t4943b1-app-call', '{}'::jsonb, NULL, 1000);
SELECT public.t4943b1_ok(
  NOT EXISTS (SELECT 1 FROM public.ops_cron_http_requests WHERE url LIKE '%t4943b1-app-call'),
  'RESP-0 a call from a non-cron session is not recorded');
SET LOCAL application_name = 'pg_cron';
SELECT public.t4943b1_ok(
  (SELECT p.proconfig @> ARRAY['lock_timeout=100ms'] FROM pg_proc p WHERE p.oid = 'public.issue_4943_track_cron_http_request()'::regprocedure),
  'RESP-0b the recorder waits at most 100 ms for a lock');
-- A cron run on THIS backend (as pg_cron records it), two requests that get 400,
-- then one request from a session with no cron run.
INSERT INTO cron.job_run_details(jobid, job_pid, database, username, command, status, start_time)
SELECT j.jobid, pg_backend_pid(), 'postgres', 'postgres', j.command, 'running', now() - interval '1 second'
FROM cron.job j WHERE j.jobname = 'issue_4402_gig_timers';

CREATE TEMP TABLE t4943b1_req(id bigint) ON COMMIT DROP;
WITH q AS (
  INSERT INTO net.http_request_queue(method, url, headers, body, timeout_milliseconds)
  VALUES ('POST', 'http://127.0.0.1:9/functions/v1/gig-timers', '{}'::jsonb, NULL, 1000),
         ('POST', 'http://127.0.0.1:9/functions/v1/gig-timers', '{}'::jsonb, NULL, 1000)
  RETURNING id)
INSERT INTO t4943b1_req SELECT id FROM q;

SELECT public.t4943b1_ok(
  (SELECT count(*) FROM public.ops_cron_http_requests r JOIN t4943b1_req t ON t.id = r.request_id
    WHERE r.pid = pg_backend_pid() AND r.url LIKE '%/functions/v1/gig-timers') = 2,
  'RESP-1 the trigger records each queued request with its backend pid');

INSERT INTO net._http_response(id, status_code, content_type, headers, content, timed_out, error_msg, created)
SELECT id, 400, 'application/json', '{}'::jsonb, '{"error":"reminderType must be ''tomorrow'', ''today'', or ''feedback''"}', false, NULL, now()
FROM t4943b1_req;

SELECT public.t4943b1_ok(
  EXISTS (SELECT 1 FROM public.issue_4943_cron_response_health(6) h
          WHERE h.jobname = 'issue_4402_gig_timers' AND h.source = 'cron'
            AND h.target = '/functions/v1/gig-timers'
            AND h.requests = 2 AND h.responded = 2 AND h.bad = 2 AND h.consecutive_bad = 2
            AND h.last_status = 400 AND h.last_error LIKE '%reminderType%'),
  'RESP-2 two 400s are attributed to the job that made them, with streak 2, status and error');

-- A later good response breaks the streak.
WITH q AS (
  INSERT INTO net.http_request_queue(method, url, headers, body, timeout_milliseconds)
  VALUES ('POST', 'http://127.0.0.1:9/functions/v1/gig-timers', '{}'::jsonb, NULL, 1000) RETURNING id)
INSERT INTO net._http_response(id, status_code, content_type, headers, content, timed_out, error_msg, created)
SELECT id, 200, 'application/json', '{}'::jsonb, '{"ok":true}', false, NULL, now() FROM q;
UPDATE public.ops_cron_http_requests SET at = at + interval '1 second'
WHERE request_id = (SELECT max(request_id) FROM public.ops_cron_http_requests);
SELECT public.t4943b1_ok(
  (SELECT consecutive_bad FROM public.issue_4943_cron_response_health(6)
    WHERE jobname = 'issue_4402_gig_timers' AND target = '/functions/v1/gig-timers') = 0,
  'RESP-3 a good response after bad ones resets the streak');

-- No cron run on the backend: the call is "other", never blamed on a job.
DELETE FROM cron.job_run_details WHERE job_pid = pg_backend_pid() AND status = 'running';
INSERT INTO net.http_request_queue(method, url, headers, body, timeout_milliseconds)
VALUES ('POST', 'http://127.0.0.1:9/functions/v1/notify-dispatch', '{}'::jsonb, NULL, 1000);
SELECT public.t4943b1_ok(
  EXISTS (SELECT 1 FROM public.issue_4943_cron_response_health(6)
          WHERE jobname = 'non-cron' AND source = 'other' AND target = '/functions/v1/notify-dispatch'),
  'RESP-4 a call with no cron run on its backend is reported as other, not as a job');

-- Recording never blocks the request.
ALTER TABLE public.ops_cron_http_requests ADD CONSTRAINT t4943b1_refuse CHECK (pid < 0) NOT VALID;
INSERT INTO net.http_request_queue(method, url, headers, body, timeout_milliseconds)
VALUES ('POST', 'http://127.0.0.1:9/functions/v1/gig-timers', '{}'::jsonb, NULL, 1000);
SELECT public.t4943b1_ok(
  (SELECT count(*) FROM net.http_request_queue WHERE url = 'http://127.0.0.1:9/functions/v1/gig-timers') = 4,
  'RESP-5 when recording fails the HTTP request is still queued');
ALTER TABLE public.ops_cron_http_requests DROP CONSTRAINT t4943b1_refuse;

-- ── Retention ─────────────────────────────────────────────────────────────
INSERT INTO public.ops_cron_http_requests(request_id, pid, url, at)
VALUES (-1, 1, 'old', now() - interval '25 hours'), (-2, 1, 'recent', now() - interval '23 hours');
SELECT public.issue_1647_purge_cron_run_details(3, 25000);
SELECT public.t4943b1_ok(
  NOT EXISTS (SELECT 1 FROM public.ops_cron_http_requests WHERE request_id = -1)
  AND EXISTS (SELECT 1 FROM public.ops_cron_http_requests WHERE request_id = -2),
  'RET-1 the 20-minute purge drops tracked requests older than 24 h and keeps the rest');

-- ── Access ────────────────────────────────────────────────────────────────
SELECT public.t4943b1_ok(
  NOT has_function_privilege('anon', 'public.issue_4943_cron_response_health(integer)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.issue_4943_cron_registry_drift()', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.issue_4943_cron_response_health(integer)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.issue_4943_cron_registry_drift()', 'EXECUTE')
  AND NOT has_table_privilege('anon', 'public.ops_cron_registry', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.ops_cron_http_requests', 'SELECT'),
  'ACL-1 the reads are service_role only');

ROLLBACK;
