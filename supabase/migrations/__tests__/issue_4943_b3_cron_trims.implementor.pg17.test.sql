-- #4943 step B slice B3 (20290311004943): cron history and idle-job trims.
-- BEGIN ... ROLLBACK on the fully replayed schema. The migration is re-run
-- through \ir first (it is idempotent), so suites that reset schedules earlier
-- in the same database cannot hide a missing change.
--
-- MINGLA-INVARIANT: I-4943-B3-TRIAL-KICK-AT-COMMIT | issue #4943 | a place_intelligence_runs row inserted as queued is promoted and gets exactly one worker kick (net.http_post to run-place-intelligence-trial) when its transaction commits, without waiting for the every-minute kick_pending_trial_runs job; a kick failure never fails the insert.
-- MINGLA-INVARIANT: I-4943-B3-TRIAL-IDLE-GUARD | issue #4943 | tg_kick_pending_trial_runs runs no recovery step while no run is queued, running or cancelling, no paused system run is due for auto-resume and no drift event is open; any one of those lets recovery run as before.
-- MINGLA-INVARIANT: I-4943-B3-CRON-TRIMS | issue #4943 | issue_1221_admin_refund_snapshot_cleanup runs hourly at :03, issue_1647_cron_log_retention runs hourly at :47 with a 2-day window, issue_2491_counter_shadow_observer is not scheduled, and ops_cron_registry matches all three.
--
--   B3-1  job schedules and the retention command after the migration
--   B3-2  the registry agrees (no drift row for the three jobs; observer row gone)
--   B3-3  idle: tg_kick_pending_trial_runs returns before recovery
--   B3-4  not idle (a stale running run): recovery runs as before
--   B3-5  a queued run inserted (constraint fired at statement end here via
--         SET CONSTRAINTS ... IMMEDIATE) is promoted and kicked once
--   B3-6  with no service key the insert still succeeds and the run stays queued
--
-- FAILS-ON-REVERT: without 20290311004943 the \ir is absent, B3-1 finds the old
-- schedules, B3-3 sees the recovery trap fire on an idle minute, and B3-5 finds
-- the run still queued with no request (and SET CONSTRAINTS names no trigger).
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL client_min_messages = warning;

\ir ../20290311004943_issue_4943_b3_cron_trims.sql

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943B3 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

-- B3-1
SELECT pg_temp.ok(
  NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_1221_admin_refund_snapshot_cleanup' AND schedule <> '3 * * * *')
  AND NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_1647_cron_log_retention'
                  AND (schedule <> '47 * * * *' OR command <> 'SELECT public.issue_1647_purge_cron_run_details(2, 25000)'))
  AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_1647_cron_log_retention' AND active)
  AND NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_2491_counter_shadow_observer'),
  'B3-1 snapshot cleanup hourly at :03, history purge hourly at :47 keeping 2 days, counter shadow observer unscheduled');

-- B3-2
SELECT pg_temp.ok(
  (SELECT schedule FROM public.ops_cron_registry WHERE jobname = 'issue_1221_admin_refund_snapshot_cleanup') = '3 * * * *'
  AND (SELECT schedule FROM public.ops_cron_registry WHERE jobname = 'issue_1647_cron_log_retention') = '47 * * * *'
  AND NOT EXISTS (SELECT 1 FROM public.ops_cron_registry WHERE jobname = 'issue_2491_counter_shadow_observer')
  AND NOT EXISTS (SELECT 1 FROM public.issue_4943_cron_registry_drift() d
                  WHERE d.jobname IN ('issue_1221_admin_refund_snapshot_cleanup', 'issue_1647_cron_log_retention',
                                      'issue_2491_counter_shadow_observer', 'issue_4943_minutely_kickers',
                                      'kick_pending_trial_runs')
                    AND d.problem <> 'missing'),
  'B3-2 ops_cron_registry carries the new schedules and drops the observer; no schedule drift for the changed jobs');

-- Trial-run fixtures: nothing active except what each step adds.
UPDATE public.place_intelligence_runs SET status = 'complete'
 WHERE status IN ('pending', 'queued', 'running', 'paused', 'cancelling');
UPDATE public.place_drift_queue_events SET handled_at = now() WHERE handled_at IS NULL;

CREATE TEMP TABLE t4943b3_trap (at timestamptz DEFAULT clock_timestamp());
-- tg_kick_pending_trial_runs runs as its owner (SECURITY DEFINER); let it write the trap.
GRANT ALL ON t4943b3_trap TO PUBLIC;
CREATE OR REPLACE FUNCTION public.place_intel_reap_stalled_runs()
RETURNS integer LANGUAGE plpgsql SET search_path TO 'public' AS $f$
BEGIN
  INSERT INTO pg_temp.t4943b3_trap DEFAULT VALUES;
  RETURN 0;
END $f$;

-- B3-3
DO $b33$
BEGIN
  PERFORM public.tg_kick_pending_trial_runs();
  PERFORM pg_temp.ok((SELECT count(*) FROM pg_temp.t4943b3_trap) = 0,
    'B3-3 an idle minute returns before any recovery step');
END
$b33$;

INSERT INTO public.seeding_cities (id, google_place_id, name, country, country_code, center_lat, center_lng,
  bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng, status)
VALUES
  ('49433000-0000-4000-a000-000000000001', 'gp-4943b3-1', 'B3 One', 'Testland', 'TL', 10, 10, 10, 10, 10.5, 10.5, 'draft'),
  ('49433000-0000-4000-a000-000000000002', 'gp-4943b3-2', 'B3 Two', 'Testland', 'TL', 11, 11, 11, 11, 11.5, 11.5, 'draft'),
  ('49433000-0000-4000-a000-000000000003', 'gp-4943b3-3', 'B3 Three', 'Testland', 'TL', 12, 12, 12, 12, 12.5, 12.5, 'draft');

-- B3-4: a stale running run is work, so recovery runs.
INSERT INTO public.place_intelligence_runs (id, city_id, city_name, mode, total_count, processed_count, status,
  estimated_cost_usd, estimated_minutes, prompt_version, model, created_at, started_at, last_progress_at,
  last_progress_count, last_kicked_at, last_heartbeat_at)
VALUES ('49433000-0000-4000-f000-000000000001', '49433000-0000-4000-a000-000000000001', 'B3 One', 'remainder',
  10, 1, 'running', 1, 1, 'v4', 'm', now(), now(), now(), 1, now(), now());
DO $b34$
BEGIN
  PERFORM public.tg_kick_pending_trial_runs();
  PERFORM pg_temp.ok((SELECT count(*) FROM pg_temp.t4943b3_trap) = 1,
    'B3-4 with a run in flight, recovery runs every minute as before');
END
$b34$;
UPDATE public.place_intelligence_runs SET status = 'complete' WHERE id = '49433000-0000-4000-f000-000000000001';

-- B3-6 first (no key): the insert must succeed and the run stays queued.
CREATE TEMP TABLE t4943b3_hidden_secrets AS
  SELECT id, name FROM vault.secrets WHERE name = 'service_role_key';
UPDATE vault.secrets SET name = 't4943b3_parked_' || id::text WHERE name = 'service_role_key';
SET CONSTRAINTS public.issue_4943_kick_new_trial_run IMMEDIATE;
INSERT INTO public.place_intelligence_runs (id, city_id, city_name, mode, total_count, processed_count, status,
  estimated_cost_usd, estimated_minutes, prompt_version, model, created_at)
VALUES ('49433000-0000-4000-f000-000000000002', '49433000-0000-4000-a000-000000000002', 'B3 Two', 'remainder',
  5, 0, 'queued', 1, 1, 'v4', 'm', now());
SELECT pg_temp.ok(
  (SELECT status FROM public.place_intelligence_runs WHERE id = '49433000-0000-4000-f000-000000000002') = 'queued',
  'B3-6 without a service key the queued insert succeeds and the run waits for the minute job');
UPDATE public.place_intelligence_runs SET status = 'complete' WHERE id = '49433000-0000-4000-f000-000000000002';
UPDATE vault.secrets s SET name = h.name FROM t4943b3_hidden_secrets h WHERE s.id = h.id;

-- B3-5: with a key, the insert is promoted and kicked once at commit time.
DO $key$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'service_role_key') THEN
    PERFORM vault.create_secret('t4943b3-key', 'service_role_key');
  END IF;
END
$key$;
CREATE TEMP TABLE t4943b3_before AS
  SELECT count(*) AS n FROM net.http_request_queue
  WHERE url LIKE '%/functions/v1/run-place-intelligence-trial' AND convert_from(body, 'UTF8') LIKE '%49433000-0000-4000-f000-000000000003%';
INSERT INTO public.place_intelligence_runs (id, city_id, city_name, mode, total_count, processed_count, status,
  estimated_cost_usd, estimated_minutes, prompt_version, model, created_at)
VALUES ('49433000-0000-4000-f000-000000000003', '49433000-0000-4000-a000-000000000003', 'B3 Three', 'remainder',
  5, 0, 'queued', 1, 1, 'v4', 'm', now());
SELECT pg_temp.ok(
  (SELECT status FROM public.place_intelligence_runs WHERE id = '49433000-0000-4000-f000-000000000003') = 'running'
  AND (SELECT started_at IS NOT NULL AND last_kicked_at IS NOT NULL
       FROM public.place_intelligence_runs WHERE id = '49433000-0000-4000-f000-000000000003')
  AND (SELECT count(*) FROM net.http_request_queue
       WHERE url LIKE '%/functions/v1/run-place-intelligence-trial'
         AND convert_from(body, 'UTF8') LIKE '%49433000-0000-4000-f000-000000000003%')
      - (SELECT n FROM t4943b3_before) = 1,
  'B3-5 a run inserted as queued is promoted and gets exactly one worker kick at commit time');

SELECT pg_temp.ok(
  (SELECT tgdeferrable AND tginitdeferred FROM pg_trigger
    WHERE tgname = 'issue_4943_kick_new_trial_run' AND tgrelid = 'public.place_intelligence_runs'::regclass)
  AND NOT has_function_privilege('anon', 'public.issue_4943_promote_queued_trial_runs()', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.issue_4943_promote_queued_trial_runs()', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.tg_kick_pending_trial_runs()', 'EXECUTE'),
  'B3-7 the kick trigger is deferred to commit, and the promote/kick functions are not callable by app roles');

ROLLBACK;
