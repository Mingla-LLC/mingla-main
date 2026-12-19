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
-- 2. One kicker job instead of ten. Ten every-minute jobs did nothing but queue
--    one pg_net HTTP request each to an edge function. With
--    cron.use_background_workers off, each job opens its own database
--    connection every minute; when the database was busy those connections
--    timed out ("job startup timeout"). They become one job,
--    issue_4943_minutely_kickers, that reads the vault once and queues the same
--    ten requests (same function, headers, body and timeout as before), each in
--    its own sub-transaction so one failure cannot block the others. The job
--    fails (visibly, in cron run history) only when none could be queued.
--
-- Not changed: issue_1777_brand_reach_refresh (job 80, batch 60), the
-- brand_reach_dirty_queue triggers, and every job that does more than queue a
-- request.
--
-- MINGLA-INVARIANT: I-4943-CRON-SKIP-IF-RUNNING | issue #4943 | issue_4943_build_serving_tick returns without building while another session holds its advisory lock, so a slow tick is never overlapped by the next minute's tick.
-- MINGLA-INVARIANT: I-4943-ONE-KICKER | issue #4943 | the every-minute HTTP kicks run from the single issue_4943_minutely_kickers job; none of the ten kicker jobs it replaced stays scheduled, and each edge function it posts to is still posted to every minute.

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
  v_url text := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1);
  v_key text := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1);
  v_ok integer := 0;
BEGIN
    -- was cron job orch_0815_b_marketing_send
    BEGIN
      PERFORM net.http_post(url := v_url || '/functions/v1/marketing-send',
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
        body := '{}'::jsonb, timeout_milliseconds := 30000);
      v_ok := v_ok + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4943_minutely_kickers: marketing-send not queued: %', SQLERRM;
    END;
    -- was cron job orch_1161_notify_outbox_drain
    BEGIN
      PERFORM net.http_post(url := v_url || '/functions/v1/notify-outbox-drain',
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
        body := '{}'::jsonb, timeout_milliseconds := 30000);
      v_ok := v_ok + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4943_minutely_kickers: notify-outbox-drain not queued: %', SQLERRM;
    END;
    -- was cron job meta_orch_1270_cover_video_reaper
    BEGIN
      PERFORM net.http_post(url := v_url || '/functions/v1/event-cover-video-reaper',
        headers := jsonb_build_object('authorization', 'Bearer ' || v_key, 'content-type', 'application/json'),
        body := '{}'::jsonb, timeout_milliseconds := 60000);
      v_ok := v_ok + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4943_minutely_kickers: event-cover-video-reaper not queued: %', SQLERRM;
    END;
    -- was cron job issue_1447_rsvp_delivery_sweep
    BEGIN
      PERFORM net.http_post(url := v_url || '/functions/v1/rsvp-notify',
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
        body := '{}'::jsonb, timeout_milliseconds := 30000);
      v_ok := v_ok + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4943_minutely_kickers: rsvp-notify not queued: %', SQLERRM;
    END;
    -- was cron job issue_1770_brand_people_export_worker
    BEGIN
      PERFORM net.http_post(url := v_url || '/functions/v1/brand-people-export-worker',
        headers := jsonb_build_object('authorization', 'Bearer ' || v_key, 'content-type', 'application/json'),
        body := '{}'::jsonb, timeout_milliseconds := 5000);
      v_ok := v_ok + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4943_minutely_kickers: brand-people-export-worker not queued: %', SQLERRM;
    END;
    -- was cron job issue_1791_venue_order_escalation_sweep
    BEGIN
      PERFORM net.http_post(url := v_url || '/functions/v1/venue-order-escalation-sweep',
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
        body := '{}'::jsonb, timeout_milliseconds := 30000);
      v_ok := v_ok + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4943_minutely_kickers: venue-order-escalation-sweep not queued: %', SQLERRM;
    END;
    -- was cron job issue_1780_wizard_invite_dispatch
    BEGIN
      PERFORM net.http_post(url := v_url || '/functions/v1/offering-invite-dispatch',
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'x-mingla-internal-service-key', v_key),
        body := '{"mode":"wizard_worker"}'::jsonb, timeout_milliseconds := 30000);
      v_ok := v_ok + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4943_minutely_kickers: offering-invite-dispatch not queued: %', SQLERRM;
    END;
    -- was cron job issue_3720_brand_group_drive_provision
    BEGIN
      PERFORM net.http_post(url := v_url || '/functions/v1/brand-group-files',
        headers := jsonb_build_object('content-type', 'application/json', 'authorization', 'Bearer ' || v_key),
        body := '{"action":"provision_pending"}'::jsonb, timeout_milliseconds := 25000);
      v_ok := v_ok + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4943_minutely_kickers: brand-group-files not queued: %', SQLERRM;
    END;
    -- was cron job issue_3720_admin_email_campaign_drain
    BEGIN
      PERFORM net.http_post(url := v_url || '/functions/v1/admin-send-email',
        headers := jsonb_build_object('authorization', 'Bearer ' || v_key, 'content-type', 'application/json'),
        body := '{"action":"process_due"}'::jsonb, timeout_milliseconds := 60000);
      v_ok := v_ok + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4943_minutely_kickers: admin-send-email not queued: %', SQLERRM;
    END;
    -- was cron job issue_4271_door_pay_code_sweep
    BEGIN
      PERFORM net.http_post(url := v_url || '/functions/v1/door-pay-code',
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
        body := '{"action":"sweep"}'::jsonb, timeout_milliseconds := 55000);
      v_ok := v_ok + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4943_minutely_kickers: door-pay-code not queued: %', SQLERRM;
    END;
    IF v_ok = 0 THEN
      RAISE EXCEPTION 'issue_4943_minutely_kickers: no request could be queued';
    END IF;
END
$kicks$;
$kick$);

  -- The ten jobs it replaces, each by its literal name and only if it exists.
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'orch_0815_b_marketing_send' AND username = current_user) THEN
    PERFORM cron.unschedule('orch_0815_b_marketing_send');
  END IF;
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
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_3720_admin_email_campaign_drain' AND username = current_user) THEN
    PERFORM cron.unschedule('issue_3720_admin_email_campaign_drain');
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4271_door_pay_code_sweep' AND username = current_user) THEN
    PERFORM cron.unschedule('issue_4271_door_pay_code_sweep');
  END IF;
END
$migration$;
