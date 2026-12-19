-- Issue #4943 (step A2.6): every-minute cron jobs stop piling up.
--
-- 1. Skip-if-running guard. city_pipeline_tick runs the serving builder every
--    minute (mean 0.9 s, but up to 73 s while the database was stalled), so a
--    slow run overlapped the next minute's run and both competed for the same
--    rows. issue_4943_build_serving_tick now takes a transaction-scoped
--    advisory lock first and returns at once when another tick still holds it
--    (the same pattern issue_3197_reconcile_public_search and
--    issue_1777_refresh_brand_reach_batch already use). The job's command, the
--    error trapping and the builder budgets are unchanged.
-- 2. One kicker job instead of eight. Eight every-minute jobs did nothing but
--    queue one pg_net HTTP request each to an edge function. With
--    cron.use_background_workers off, each job opens its own database
--    connection every minute; when the database was busy those connections
--    timed out ("job startup timeout"). They become one job,
--    issue_4943_minutely_kickers, that queues the same eight requests (same
--    function, headers, body and timeout as before). pg_net only inserts a
--    queue row per request and its worker sends them asynchronously, each with
--    its own timeout, so one slow function never delays another. Each kick is
--    attempted in its own sub-transaction and COMMITted on its own, so a
--    failed kick never un-queues the others; after all eight are attempted
--    the run RAISEs naming every kick that could not be queued, so
--    cron.job_run_details shows the failure as the separate jobs did. Each
--    queued kick logs a NOTICE with its old job name and request id.
--    The per-kick COMMIT needs the command to run as a top-level statement,
--    which is how pg_cron runs it with cron.use_background_workers off (the
--    production setting, 19 Dec 2026). This migration refuses to run unless
--    that setting is off, and the job itself raises a named error on its
--    first run if the setting is ever turned on.
--    marketing-send (orch_0815_b_marketing_send) and the admin email campaign
--    drain (issue_3720_admin_email_campaign_drain) stay their own jobs on
--    purpose: campaign sending depends on them and keeps its own monitoring.
-- Not changed: issue_1777_brand_reach_refresh (job 80, batch 60), the
-- brand_reach_dirty_queue triggers, and every job that does more than queue a
-- request.
--
-- MINGLA-INVARIANT: I-4943-CRON-SKIP-IF-RUNNING | issue #4943 | issue_4943_build_serving_tick returns without building while another session holds its advisory lock, so a slow tick is never overlapped by the next minute's tick.
-- MINGLA-INVARIANT: I-4943-ONE-KICKER | issue #4943 | eight every-minute HTTP kicks run from the single issue_4943_minutely_kickers job, each queued and committed independently; a run in which any kick cannot be queued fails naming it while the others stay queued; marketing-send and the admin email campaign drain keep their own jobs.

CREATE OR REPLACE FUNCTION public.issue_4943_build_serving_tick()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  -- #4943: a tick that is still running keeps the lock; this one skips.
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('issue_4943:build_serving_tick', 0)) THEN
    RETURN;
  END IF;
  BEGIN
    PERFORM public.issue_4943_build_serving(300, interval '25 seconds');
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO public.serving_state (key, value, updated_at)
    VALUES ('places_last_error', pg_catalog.jsonb_build_object('sqlstate', SQLSTATE, 'message', SQLERRM, 'at', pg_catalog.now()), pg_catalog.now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
  END;
  BEGIN
    PERFORM public.issue_4943_build_discover(interval '15 seconds', 40);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO public.serving_state (key, value, updated_at)
    VALUES ('discover_last_error', pg_catalog.jsonb_build_object('sqlstate', SQLSTATE, 'message', SQLERRM, 'at', pg_catalog.now()), pg_catalog.now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
  END;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4943_build_serving_tick() FROM PUBLIC, anon, authenticated;

DO $migration$
BEGIN
  IF to_regnamespace('cron') IS NULL OR to_regnamespace('net') IS NULL OR to_regnamespace('vault') IS NULL THEN
    RAISE EXCEPTION 'issue_4943_minutely_kickers needs the cron, net and vault schemas';
  END IF;
  IF current_setting('cron.use_background_workers', true) IS DISTINCT FROM 'off' THEN
    RAISE EXCEPTION 'issue_4943_minutely_kickers needs cron.use_background_workers = off (each kick COMMITs on its own, which pg_cron allows only for top-level commands); found %',
      COALESCE(current_setting('cron.use_background_workers', true), '<unset>');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'supabase_url') THEN
    RAISE NOTICE 'vault secret supabase_url is missing: issue_4943_minutely_kickers will register but its http_post calls will fail until it is seeded';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'service_role_key') THEN
    RAISE NOTICE 'vault secret service_role_key is missing: issue_4943_minutely_kickers will register but its http_post calls will fail until it is seeded';
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4943_minutely_kickers' AND username = current_user) THEN
    PERFORM cron.unschedule('issue_4943_minutely_kickers');
  END IF;
  PERFORM cron.schedule('issue_4943_minutely_kickers', '* * * * *', $kick$
DO $kicks$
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
$kicks$;
$kick$);

  -- The eight jobs it replaces, each by its literal name and only if it exists.
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'orch_1161_notify_outbox_drain' AND username = current_user) THEN
    PERFORM cron.unschedule('orch_1161_notify_outbox_drain');
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'meta_orch_1270_cover_video_reaper' AND username = current_user) THEN
    PERFORM cron.unschedule('meta_orch_1270_cover_video_reaper');
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_1447_rsvp_delivery_sweep' AND username = current_user) THEN
    PERFORM cron.unschedule('issue_1447_rsvp_delivery_sweep');
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_1770_brand_people_export_worker' AND username = current_user) THEN
    PERFORM cron.unschedule('issue_1770_brand_people_export_worker');
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_1791_venue_order_escalation_sweep' AND username = current_user) THEN
    PERFORM cron.unschedule('issue_1791_venue_order_escalation_sweep');
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_1780_wizard_invite_dispatch' AND username = current_user) THEN
    PERFORM cron.unschedule('issue_1780_wizard_invite_dispatch');
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_3720_brand_group_drive_provision' AND username = current_user) THEN
    PERFORM cron.unschedule('issue_3720_brand_group_drive_provision');
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4271_door_pay_code_sweep' AND username = current_user) THEN
    PERFORM cron.unschedule('issue_4271_door_pay_code_sweep');
  END IF;
END
$migration$;
