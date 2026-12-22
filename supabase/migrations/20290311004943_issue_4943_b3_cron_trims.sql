-- #4943 step B slice B3: cron history and idle-job trims. Server only.
--
-- WHAT CHANGES (every job is found by NAME; ids differ between stacks)
-- 1. issue_4943_minutely_kickers: the 5,507-character DO block moves into
--    PROCEDURE private.issue_4943_minutely_kickers(). The job command becomes
--    `CALL private.issue_4943_minutely_kickers();`, so each cron.job_run_details
--    row stores ~45 bytes of command instead of 5.5 KB (1,440 runs a day). Same
--    eight kicks, same order, same headers, bodies and timeouts, same NOTICE per
--    kick, same per-kick COMMIT and the same final RAISE naming every kick that
--    could not be queued. The procedure is SECURITY INVOKER with no SET clause on
--    purpose: PostgreSQL allows COMMIT inside a procedure only then, and only
--    when CALL is the top-level statement (pg_cron runs it that way while
--    cron.use_background_workers is off). The procedure still refuses to run,
--    with a named error, if that setting is ever turned on.
-- 2. issue_1221_admin_refund_snapshot_cleanup: every 5 minutes -> hourly at :03.
--    Its snapshots carry their own expires_at and every reader filters on it;
--    the table held 0 rows on 2026-12-21.
-- 3. issue_1647_cron_log_retention: every 20 minutes -> hourly at :47, and the
--    run history window goes from 3 days to 2 (decision D-14). The brand reach
--    refresh job keeps its own 72-hour floor inside the purge function. One run
--    deletes at most 25,000 rows; ~23,000 runs a day are written, so hourly runs
--    keep up with a wide margin.
-- 4. kick_pending_trial_runs (every minute, Class C heartbeat recovery, stays
--    every minute): tg_kick_pending_trial_runs() returns before any recovery
--    work when nothing can be due: no run queued, running or cancelling, no
--    paused system run due for auto-resume, and no open drift event. Each of the
--    three recovery steps is a no-op in exactly that state, so the guard changes
--    cost, not behaviour. A new DEFERRED constraint trigger on
--    place_intelligence_runs promotes and kicks a run inserted as queued when its
--    transaction commits, so a new run starts within seconds instead of waiting
--    for the next minute. The promotion moved into
--    public.issue_4943_promote_queued_trial_runs(), shared by both paths; a kick
--    failure in the trigger only warns (the insert never fails because of it),
--    and the every-minute job still catches anything missed.
-- 5. issue_2491_counter_shadow_observer is unscheduled (decision D-9): nothing
--    reads ticket_type_counter_shadow_runs (no app, function, view or job;
--    checked in the repo and on production 2026-12-21). Its table and functions
--    stay, so the observer can be re-scheduled with one statement.
-- 6. public.ops_cron_registry follows: new schedules for 2 and 3, the observer
--    row removed, owner_migration set to this file for the jobs it changes.
--
-- NOT CHANGED: issue_1221_guest_token_scrub and issue_1221_attention_cleanup
-- (jobs 42 and 43) stay every 5 minutes. The read-only probe on 2026-12-21
-- did not prove every reader checks expiry itself: 42 scrubs plaintext guest
-- cancel tokens (not an expiry), and for 43 consume_source_refund_attention_
-- rate_limit, release_ and renew_source_refund_attention_submission do not read
-- attention_expires_at. Keep-warm (decision D-8) is changed in the keep-warm
-- edge function, not here.
--
-- ROLLBACK (as postgres), by name:
--   SELECT cron.alter_job(job_id := (SELECT jobid FROM cron.job WHERE jobname = 'issue_4943_minutely_kickers'),
--     command := <the $kick$ ... $kick$ text in 20290305134943_issue_4943_minutely_cron_guard_and_kickers.sql,
--                 unchanged on production as of 2026-12-21 (5,507 chars)>);
--   SELECT cron.alter_job(job_id := (SELECT jobid FROM cron.job WHERE jobname = 'issue_1221_admin_refund_snapshot_cleanup'),
--     schedule := '3,8,13,18,23,28,33,38,43,48,53,58 * * * *');
--   SELECT cron.alter_job(job_id := (SELECT jobid FROM cron.job WHERE jobname = 'issue_1647_cron_log_retention'),
--     schedule := '*/20 * * * *', command := 'SELECT public.issue_1647_purge_cron_run_details(3, 25000)');
--   SELECT cron.schedule('issue_2491_counter_shadow_observer', '9,24,39,54 * * * *',
--     'SELECT public.issue_2491_observe_counter_shadow();');
--   DROP TRIGGER issue_4943_kick_new_trial_run ON public.place_intelligence_runs;
--   re-apply tg_kick_pending_trial_runs() from 20280410034276_issue_4276_city_pipeline_conductor.sql;
--   then restore the matching ops_cron_registry rows (20290309204943 seed values).

-- ── 1. The minutely kicks as a procedure ────────────────────────────────────
CREATE OR REPLACE PROCEDURE private.issue_4943_minutely_kickers()
LANGUAGE plpgsql
AS $procedure$
DECLARE
  v_url text;
  v_key text;
  v_id bigint;
  v_failed text[] := ARRAY[]::text[];
BEGIN
  -- The per-kick COMMIT below needs pg_cron to run this as a top-level
  -- statement, which it does only with cron.use_background_workers off.
  IF current_setting('cron.use_background_workers', true) IS DISTINCT FROM 'off' THEN
    RAISE EXCEPTION 'issue_4943_minutely_kickers: requires cron.use_background_workers = off (per-kick COMMIT), found %',
      COALESCE(current_setting('cron.use_background_workers', true), '<unset>');
  END IF;
  v_url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1);
  v_key := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1);
  -- orch_1161_notify_outbox_drain (was its own job)
  BEGIN
    v_id := net.http_post(url := v_url || '/functions/v1/notify-outbox-drain',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
      body := '{}'::jsonb, timeout_milliseconds := 30000);
    RAISE NOTICE 'issue_4943_minutely_kickers: orch_1161_notify_outbox_drain queued request %', v_id;
  EXCEPTION WHEN OTHERS THEN
    v_failed := v_failed || format('orch_1161_notify_outbox_drain (%s)', SQLERRM);
  END;
  COMMIT;
  -- meta_orch_1270_cover_video_reaper (was its own job)
  BEGIN
    v_id := net.http_post(url := v_url || '/functions/v1/event-cover-video-reaper',
      headers := jsonb_build_object('authorization', 'Bearer ' || v_key, 'content-type', 'application/json'),
      body := '{}'::jsonb, timeout_milliseconds := 60000);
    RAISE NOTICE 'issue_4943_minutely_kickers: meta_orch_1270_cover_video_reaper queued request %', v_id;
  EXCEPTION WHEN OTHERS THEN
    v_failed := v_failed || format('meta_orch_1270_cover_video_reaper (%s)', SQLERRM);
  END;
  COMMIT;
  -- issue_1447_rsvp_delivery_sweep (was its own job)
  BEGIN
    v_id := net.http_post(url := v_url || '/functions/v1/rsvp-notify',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
      body := '{}'::jsonb, timeout_milliseconds := 30000);
    RAISE NOTICE 'issue_4943_minutely_kickers: issue_1447_rsvp_delivery_sweep queued request %', v_id;
  EXCEPTION WHEN OTHERS THEN
    v_failed := v_failed || format('issue_1447_rsvp_delivery_sweep (%s)', SQLERRM);
  END;
  COMMIT;
  -- issue_1770_brand_people_export_worker (was its own job)
  BEGIN
    v_id := net.http_post(url := v_url || '/functions/v1/brand-people-export-worker',
      headers := jsonb_build_object('authorization', 'Bearer ' || v_key, 'content-type', 'application/json'),
      body := '{}'::jsonb, timeout_milliseconds := 5000);
    RAISE NOTICE 'issue_4943_minutely_kickers: issue_1770_brand_people_export_worker queued request %', v_id;
  EXCEPTION WHEN OTHERS THEN
    v_failed := v_failed || format('issue_1770_brand_people_export_worker (%s)', SQLERRM);
  END;
  COMMIT;
  -- issue_1791_venue_order_escalation_sweep (was its own job)
  BEGIN
    v_id := net.http_post(url := v_url || '/functions/v1/venue-order-escalation-sweep',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
      body := '{}'::jsonb, timeout_milliseconds := 30000);
    RAISE NOTICE 'issue_4943_minutely_kickers: issue_1791_venue_order_escalation_sweep queued request %', v_id;
  EXCEPTION WHEN OTHERS THEN
    v_failed := v_failed || format('issue_1791_venue_order_escalation_sweep (%s)', SQLERRM);
  END;
  COMMIT;
  -- issue_1780_wizard_invite_dispatch (was its own job)
  BEGIN
    v_id := net.http_post(url := v_url || '/functions/v1/offering-invite-dispatch',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'x-mingla-internal-service-key', v_key),
      body := '{"mode":"wizard_worker"}'::jsonb, timeout_milliseconds := 30000);
    RAISE NOTICE 'issue_4943_minutely_kickers: issue_1780_wizard_invite_dispatch queued request %', v_id;
  EXCEPTION WHEN OTHERS THEN
    v_failed := v_failed || format('issue_1780_wizard_invite_dispatch (%s)', SQLERRM);
  END;
  COMMIT;
  -- issue_3720_brand_group_drive_provision (was its own job)
  BEGIN
    v_id := net.http_post(url := v_url || '/functions/v1/brand-group-files',
      headers := jsonb_build_object('content-type', 'application/json', 'authorization', 'Bearer ' || v_key),
      body := '{"action":"provision_pending"}'::jsonb, timeout_milliseconds := 25000);
    RAISE NOTICE 'issue_4943_minutely_kickers: issue_3720_brand_group_drive_provision queued request %', v_id;
  EXCEPTION WHEN OTHERS THEN
    v_failed := v_failed || format('issue_3720_brand_group_drive_provision (%s)', SQLERRM);
  END;
  COMMIT;
  -- issue_4271_door_pay_code_sweep (was its own job)
  BEGIN
    v_id := net.http_post(url := v_url || '/functions/v1/door-pay-code',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
      body := '{"action":"sweep"}'::jsonb, timeout_milliseconds := 55000);
    RAISE NOTICE 'issue_4943_minutely_kickers: issue_4271_door_pay_code_sweep queued request %', v_id;
  EXCEPTION WHEN OTHERS THEN
    v_failed := v_failed || format('issue_4271_door_pay_code_sweep (%s)', SQLERRM);
  END;
  COMMIT;
  IF cardinality(v_failed) > 0 THEN
    RAISE EXCEPTION 'issue_4943_minutely_kickers: % of 8 kicks not queued: %',
      cardinality(v_failed), array_to_string(v_failed, '; ');
  END IF;
END
$procedure$;

REVOKE ALL ON PROCEDURE private.issue_4943_minutely_kickers() FROM PUBLIC, anon, authenticated;

COMMENT ON PROCEDURE private.issue_4943_minutely_kickers() IS
  'Issue #4943 B3. The eight every-minute HTTP kicks of job issue_4943_minutely_kickers, each queued and COMMITted on its own; '
  'raises naming every kick not queued. Needs CALL as a top-level statement with cron.use_background_workers off.';

-- ── 4. Trial runs: guard the idle minute, kick new runs at commit ───────────
CREATE OR REPLACE FUNCTION public.issue_4943_promote_queued_trial_runs()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  q record;
  worker_url text;
  service_key text;
  running_count int;
  free_slots int;
  v_promoted integer := 0;
BEGIN
  worker_url := 'https://gqnoajqerqhnvulmnyvv.supabase.co/functions/v1/run-place-intelligence-trial';

  SELECT decrypted_secret INTO service_key
    FROM vault.decrypted_secrets
    WHERE name = 'service_role_key'
    LIMIT 1;

  IF service_key IS NULL THEN
    RAISE NOTICE 'issue_4943_promote_queued_trial_runs: service_role_key not in vault, skipping';
    RETURN 0;
  END IF;

  -- MAX_CONCURRENT_RUNS = 4. MUST stay in sync with the TS constant
  -- MAX_CONCURRENT_RUNS in supabase/functions/run-place-intelligence-trial/index.ts
  -- (ORCH-1032 S-2). Change one, change the other in the SAME PR.
  SELECT count(*) INTO running_count
    FROM public.place_intelligence_runs
    WHERE status = 'running';

  free_slots := 4 - running_count;   -- LITERAL 4 == MAX_CONCURRENT_RUNS (ORCH-1032 S-2)

  IF free_slots > 0 THEN
    FOR q IN
      SELECT id FROM public.place_intelligence_runs
      WHERE status = 'queued'
      ORDER BY created_at ASC                                       -- oldest queued first
      LIMIT free_slots
      FOR UPDATE SKIP LOCKED                                        -- never block a concurrent tick
    LOOP
      UPDATE public.place_intelligence_runs
        SET status = 'running',
            started_at = now(),
            last_kicked_at = now()
        WHERE id = q.id;
      PERFORM net.http_post(
        url := worker_url,
        body := jsonb_build_object('action', 'process_chunk', 'run_id', q.id),
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || service_key
        )
      );
      v_promoted := v_promoted + 1;
    END LOOP;
  END IF;
  RETURN v_promoted;
END;
$$;

REVOKE ALL ON FUNCTION public.issue_4943_promote_queued_trial_runs() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.issue_4943_promote_queued_trial_runs() IS
  'Issue #4943 B3. Promotes the oldest queued place intelligence runs into free slots (cap 4) and queues one worker kick each. '
  'Called by tg_kick_pending_trial_runs (every minute) and by the issue_4943_kick_new_trial_run trigger at commit.';

CREATE OR REPLACE FUNCTION public.tg_kick_pending_trial_runs()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r record;
  worker_url text;
  service_key text;
BEGIN
  -- #4943 B3: an idle minute costs index probes only. Each recovery step below
  -- is a no-op unless one of these rows exists, so returning here changes cost,
  -- not behaviour.
  IF NOT EXISTS (SELECT 1 FROM public.place_intelligence_runs
                  WHERE status IN ('queued', 'running', 'cancelling'))
     AND NOT EXISTS (SELECT 1 FROM public.place_intelligence_runs
                      WHERE status = 'paused'
                        AND mode IN ('drift_reeval', 'admin_reeval')
                        AND error_reason = 'review_provider_out_of_credits'
                        AND (next_auto_resume_at IS NULL OR next_auto_resume_at <= now()))
     AND NOT EXISTS (SELECT 1 FROM public.place_drift_queue_events WHERE handled_at IS NULL) THEN
    RETURN;
  END IF;

  -- Recovery must not be able to stop the kicker.
  BEGIN
    PERFORM public.place_intel_reap_stalled_runs();
    PERFORM public.place_intel_auto_resume_system_runs();
    PERFORM public.place_intel_requeue_skipped_drift();
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'place intelligence recovery failed: % %', SQLSTATE, SQLERRM;
  END;

  worker_url := 'https://gqnoajqerqhnvulmnyvv.supabase.co/functions/v1/run-place-intelligence-trial';

  SELECT decrypted_secret INTO service_key
    FROM vault.decrypted_secrets
    WHERE name = 'service_role_key'
    LIMIT 1;

  IF service_key IS NULL THEN
    RAISE NOTICE 'tg_kick_pending_trial_runs: service_role_key not in vault, skipping tick';
    RETURN;
  END IF;

  -- Queued runs into free slots (cap 4, MAX_CONCURRENT_RUNS), one kick each.
  PERFORM public.issue_4943_promote_queued_trial_runs();

  -- v3 patch (2026-05-06): WHERE includes 'cancelling' so the worker can observe the
  -- cancel signal and finalize. DO NOT regress (HG-3 / INV-P4). LIMIT 4 mirrors the
  -- cap. #4276: the 90-second stale filter stays, ordered by the last kick.
  FOR r IN
    SELECT id FROM public.place_intelligence_runs
    WHERE status IN ('running', 'cancelling')
      AND (last_heartbeat_at IS NULL OR last_heartbeat_at < now() - interval '90 seconds')
      AND (last_kicked_at IS NULL OR last_kicked_at < now() - interval '90 seconds')
    ORDER BY last_kicked_at ASC NULLS FIRST, created_at ASC
    LIMIT 4                                                          -- ORCH-1032: was 5; == MAX_CONCURRENT_RUNS
  LOOP
    UPDATE public.place_intelligence_runs SET last_kicked_at = now() WHERE id = r.id;
    PERFORM net.http_post(
      url := worker_url,
      body := jsonb_build_object(
        'action', 'process_chunk',
        'run_id', r.id
      ),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || service_key
      )
    );
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.tg_kick_pending_trial_runs() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.issue_4943_kick_new_trial_run()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Fires at COMMIT (deferred), after every row of the inserting transaction
  -- exists. A failure here must never fail the insert: the every-minute
  -- kick_pending_trial_runs job picks the run up anyway.
  BEGIN
    PERFORM public.issue_4943_promote_queued_trial_runs();
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'issue_4943: could not kick new trial run %: % %', NEW.id, SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.issue_4943_kick_new_trial_run() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS issue_4943_kick_new_trial_run ON public.place_intelligence_runs;
CREATE CONSTRAINT TRIGGER issue_4943_kick_new_trial_run
  AFTER INSERT ON public.place_intelligence_runs
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.status = 'queued')
  EXECUTE FUNCTION public.issue_4943_kick_new_trial_run();

-- ── 1-3, 5, 6. Jobs and the registry, by name ───────────────────────────────
DO $issue_4943_b3$
DECLARE
  v_jobid bigint;
BEGIN
  IF to_regclass('cron.job') IS NULL THEN
    RAISE NOTICE 'issue_4943 B3: pg_cron is not installed; no job changed';
    RETURN;
  END IF;

  SELECT jobid INTO v_jobid FROM cron.job WHERE jobname = 'issue_4943_minutely_kickers' ORDER BY jobid LIMIT 1;
  IF v_jobid IS NULL THEN
    RAISE NOTICE 'issue_4943 B3: issue_4943_minutely_kickers not found; command not changed';
  ELSE
    IF current_setting('cron.use_background_workers', true) IS DISTINCT FROM 'off' THEN
      RAISE EXCEPTION 'issue_4943 B3: CALL private.issue_4943_minutely_kickers() needs cron.use_background_workers = off; found %',
        COALESCE(current_setting('cron.use_background_workers', true), '<unset>');
    END IF;
    PERFORM cron.alter_job(job_id := v_jobid, command := 'CALL private.issue_4943_minutely_kickers();');
  END IF;

  v_jobid := NULL;
  SELECT jobid INTO v_jobid FROM cron.job WHERE jobname = 'issue_1221_admin_refund_snapshot_cleanup' ORDER BY jobid LIMIT 1;
  IF v_jobid IS NULL THEN
    RAISE NOTICE 'issue_4943 B3: issue_1221_admin_refund_snapshot_cleanup not found; schedule not changed';
  ELSE
    PERFORM cron.alter_job(job_id := v_jobid, schedule := '3 * * * *');
  END IF;

  v_jobid := NULL;
  SELECT jobid INTO v_jobid FROM cron.job WHERE jobname = 'issue_1647_cron_log_retention' ORDER BY jobid LIMIT 1;
  IF v_jobid IS NULL THEN
    RAISE NOTICE 'issue_4943 B3: issue_1647_cron_log_retention not found; schedule not changed';
  ELSE
    PERFORM cron.alter_job(job_id := v_jobid, schedule := '47 * * * *',
      command := 'SELECT public.issue_1647_purge_cron_run_details(2, 25000)');
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_2491_counter_shadow_observer') THEN
    PERFORM cron.unschedule('issue_2491_counter_shadow_observer');
  END IF;

END
$issue_4943_b3$;

-- ── 6. Registry (B1's table; drift check reads it) ─────────────────────────
INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status) VALUES
  ('issue_1221_admin_refund_snapshot_cleanup', '3 * * * *', true, 'A', false, '20290311004943_issue_4943_b3_cron_trims.sql', 'live'),
  ('issue_1647_cron_log_retention', '47 * * * *', true, 'A', false, '20290311004943_issue_4943_b3_cron_trims.sql', 'live'),
  ('issue_4943_minutely_kickers', '* * * * *', true, 'B', true, '20290311004943_issue_4943_b3_cron_trims.sql', 'live'),
  ('kick_pending_trial_runs', '* * * * *', true, 'B', false, '20290311004943_issue_4943_b3_cron_trims.sql', 'live')
ON CONFLICT (jobname) DO UPDATE SET
  schedule = EXCLUDED.schedule, active = EXCLUDED.active, class = EXCLUDED.class, money = EXCLUDED.money,
  owner_migration = EXCLUDED.owner_migration, status = EXCLUDED.status;
DELETE FROM public.ops_cron_registry WHERE jobname = 'issue_2491_counter_shadow_observer';

COMMENT ON FUNCTION public.issue_1647_purge_cron_run_details(integer, integer) IS
  'Issue #1647, #4943. Bounded retention for cron.job_run_details: deletes at most p_batch_limit '
  'finished runs older than p_retain_days per call (job issue_1647_cron_log_retention runs it hourly with 2, #4943 B3 / D-14). '
  'The issue_1777_brand_reach_refresh job always keeps at least 3 days. #4943 B1: also deletes at most p_batch_limit '
  'ops_cron_http_requests rows older than 24 hours. Returns the run-history row count.';
