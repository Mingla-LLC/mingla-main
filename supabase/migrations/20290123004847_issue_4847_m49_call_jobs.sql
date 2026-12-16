-- #4847 M49: the two call jobs that were built but never scheduled.
--   issue_4847_recording_retry  every 5 minutes  -> call-recording-fetch (PressOne recordings into
--                               private storage; the function stores nothing unless
--                               ops_settings.storage.recording_ceiling_bytes leaves room).
--   issue_4847_call_ai          every 5 minutes, offset 2 -> call-transcribe (transcript and
--                               summary; the function does nothing unless ops_settings.call_ai.on).
-- Both functions refuse any caller but the scheduled one (service role), as the outreach runner does.
-- Before: select jobname from cron.job where jobname in ('issue_4847_recording_retry','issue_4847_call_ai');  -- none
-- After:  the same query returns both rows, active.
-- ROLLBACK (manual): select cron.unschedule('issue_4847_recording_retry'); select cron.unschedule('issue_4847_call_ai');

DO $cron$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'cron') THEN RETURN; END IF;
  IF to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') IS NULL THEN
    RAISE NOTICE '#4847 M49: pg_net unavailable; call jobs not scheduled'; RETURN;
  END IF;
  IF to_regclass('vault.decrypted_secrets') IS NULL
    OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'supabase_url')
    OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'service_role_key') THEN
    RAISE NOTICE '#4847 M49: runtime vault rows unavailable; call jobs not scheduled'; RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4847_recording_retry') THEN
    PERFORM cron.unschedule('issue_4847_recording_retry');
  END IF;
  PERFORM cron.schedule('issue_4847_recording_retry', '*/5 * * * *', $job$SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1) || '/functions/v1/call-recording-fetch',
    headers := jsonb_build_object('content-type', 'application/json', 'authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000)$job$);
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4847_call_ai') THEN
    PERFORM cron.unschedule('issue_4847_call_ai');
  END IF;
  PERFORM cron.schedule('issue_4847_call_ai', '2-59/5 * * * *', $job$SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1) || '/functions/v1/call-transcribe',
    headers := jsonb_build_object('content-type', 'application/json', 'authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000)$job$);
END
$cron$;
