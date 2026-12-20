-- #4943 step B slice B1, part 2 of 2: own the 12 jobs that had no migration,
-- and replace the broken calendar reminder job with three that are switched OFF.
--
-- 1. ADOPTION, UNCHANGED. Eleven production jobs had no definition in the repo
--    (eight legacy jobs whose migration was removed in 25818f5bf4, and
--    issue_4402_gig_timers / issue_4847_gmail_backfill / issue_4847_gmail_renew,
--    which were created by hand). Each is looked up by NAME:
--    * missing (a fresh stack): scheduled with exactly production's schedule and
--      command (read 2026-12-20; secrets are read from Vault by name, as in
--      production; no secret value is in this file);
--    * present and identical (production): nothing happens;
--    * present but different: this migration stops and names the job. It never
--      overwrites a live job it did not expect.
--    Each command's md5 is checked here against production's, so the text below
--    cannot drift from what runs today.
-- 2. CALENDAR REMINDERS (decision D-6). notify-calendar-reminder-hourly sends
--    {"source": "pg_cron"}; notify-calendar-reminder answers 400 to any body
--    without reminderType ('tomorrow' | 'today' | 'feedback'), so no reminder
--    has been sent by the scheduler since March 2026. It is unscheduled, and
--    three jobs take its place with the same call shape plus reminderType:
--      notify-calendar-reminder-tomorrow  18:00 UTC
--      notify-calendar-reminder-today     08:00 UTC
--      notify-calendar-reminder-feedback  20:00 UTC
--    All three are created INACTIVE: nobody gets a message until Seth approves
--    and someone runs, per job,
--      SELECT cron.alter_job(job_id := (SELECT jobid FROM cron.job WHERE jobname = '<name>'), active := true);
--      UPDATE public.ops_cron_registry SET active = true WHERE jobname = '<name>';
--    Re-applying never changes an existing reminder job (so it never switches
--    one back off).
-- 3. The registry follows: the hourly job's row goes, the three new rows come in.
--
-- Rollback: unschedule the three reminder jobs, delete their registry rows,
--   re-create notify-calendar-reminder-hourly ('15 * * * *', the old command:
--   the same call with body '{"source": "pg_cron"}'::jsonb) and its registry row.
--   The adopted jobs need no rollback (applying changed nothing about them).

DO $issue_4943_adopt$
DECLARE
  r record;
  v_jobid bigint;
  v_schedule text;
  v_command text;
BEGIN
  IF to_regclass('cron.job') IS NULL THEN
    RAISE NOTICE 'issue_4943: pg_cron is not installed; no jobs adopted';
    RETURN;
  END IF;

  FOR r IN
    SELECT * FROM (VALUES
    ('cleanup-old-notifications', '0 3 * * 0', E'\r\n    DELETE FROM public.notifications\r\n    WHERE (expires_at IS NOT NULL AND expires_at < NOW())\r\n       OR created_at < NOW() - INTERVAL \'90 days\';\r\n    ', '6767a09f883e6e4c5677598ab9ef7428'),
    ('notify-lifecycle-daily', '0 10 * * *', E'\r\n  SELECT net.http_post(\r\n    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'supabase_url\') || \'/functions/v1/notify-lifecycle\',\r\n    headers := jsonb_build_object(\r\n      \'Content-Type\', \'application/json\',\r\n      \'Authorization\', \'Bearer \' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'service_role_key\')\r\n    ),\r\n    body := \'{"source": "pg_cron"}\'::jsonb\r\n  );\r\n  ', 'eaea2d90f44ae97ab2ce740f84bcf737'),
    ('notify-holiday-reminder-daily', '0 9 * * *', E'\n  SELECT net.http_post(\n    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'supabase_url\') || \'/functions/v1/notify-holiday-reminder\',\n    headers := jsonb_build_object(\n      \'Content-Type\', \'application/json\',\n      \'Authorization\', \'Bearer \' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'service_role_key\')\n    ),\n    body := \'{}\'::jsonb\n  );\n  ', '71244e413b7fa2487d5c59790bb91a5f'),
    ('compute-engagement-scores-weekly', '0 6 * * 1', E'\n  SELECT net.http_post(\n    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'supabase_url\') || \'/functions/v1/compute-engagement-scores\',\n    headers := jsonb_build_object(\n      \'Content-Type\', \'application/json\',\n      \'Authorization\', \'Bearer \' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'service_role_key\')\n    ),\n    body := \'{"source": "pg_cron"}\'::jsonb\n  );\n  ', '19c837da88d8f2562a7b4b7af915f726'),
    ('notify-birthday-reminder-daily', '0 9 * * *', E'\n  SELECT net.http_post(\n    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'supabase_url\') || \'/functions/v1/notify-birthday-reminder\',\n    headers := jsonb_build_object(\n      \'Content-Type\', \'application/json\',\n      \'Authorization\', \'Bearer \' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'service_role_key\')\n    ),\n    body := \'{}\'::jsonb\n  );\n  ', '5fb488c3e0157fb95f28ef9eecc1ea06'),
    ('cleanup-stale-leaderboard-presence', '0 * * * *', E'DELETE FROM public.leaderboard_presence WHERE last_swipe_at < now() - interval \'24 hours\'', '162bd468aeb29e37e3c69909b610941c'),
    ('expire-tag-along-requests', '0 * * * *', E'UPDATE public.tag_along_requests SET status = \'expired\' WHERE status = \'pending\' AND expires_at < now()', '794dffd9a4d1fb3df7f6757ecb253d9f'),
    ('orch_0558_match_telemetry_purge', '0 3 * * *', E'DELETE FROM public.match_telemetry_events WHERE created_at < NOW() - INTERVAL \'30 days\'', 'b8d3bfb534f8d8a63a9c0861769a4626'),
    ('issue_4402_gig_timers', '7-59/15 * * * *', E'SELECT net.http_post(\n    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'supabase_url\' LIMIT 1) || \'/functions/v1/gig-timers\',\n    headers := jsonb_build_object(\'content-type\', \'application/json\', \'authorization\', \'Bearer \' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'service_role_key\' LIMIT 1)),\n    body := \'{}\'::jsonb,\n    timeout_milliseconds := 55000)', 'c750b0d11e7d93545cb4f0108d1b7f4d'),
    ('issue_4847_gmail_backfill', '*/5 * * * *', E'SELECT net.http_post(\n    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'supabase_url\' LIMIT 1) || \'/functions/v1/gmail-sync?mode=backfill\',\n    headers := jsonb_build_object(\'content-type\', \'application/json\', \'authorization\', \'Bearer \' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'service_role_key\' LIMIT 1)),\n    body := \'{}\'::jsonb,\n    timeout_milliseconds := 140000)', '479bb636daba1c5a7cf95c20b3f681c7'),
    ('issue_4847_gmail_renew', '20 4 * * *', E'SELECT net.http_post(\n    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'supabase_url\' LIMIT 1) || \'/functions/v1/gmail-sync?mode=renew\',\n    headers := jsonb_build_object(\'content-type\', \'application/json\', \'authorization\', \'Bearer \' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'service_role_key\' LIMIT 1)),\n    body := \'{}\'::jsonb,\n    timeout_milliseconds := 60000)', '56eeeb55e3f18d3c7e396c025f8eccdf')
    ) AS t(jobname, schedule, command, command_md5)
  LOOP
    IF md5(r.command) <> r.command_md5 THEN
      RAISE EXCEPTION 'issue_4943: adoption text for % does not match production (md5 %)', r.jobname, r.command_md5;
    END IF;
    v_jobid := NULL;
    SELECT j.jobid, j.schedule, j.command INTO v_jobid, v_schedule, v_command
    FROM cron.job j WHERE j.jobname = r.jobname ORDER BY j.jobid LIMIT 1;
    IF v_jobid IS NULL THEN
      PERFORM cron.schedule(r.jobname, r.schedule, r.command);
      RAISE NOTICE 'issue_4943: scheduled % (%)', r.jobname, r.schedule;
    ELSIF v_schedule IS DISTINCT FROM r.schedule OR md5(v_command) IS DISTINCT FROM r.command_md5 THEN
      RAISE EXCEPTION 'issue_4943: job % exists with a different schedule or command; not overwriting it', r.jobname;
    END IF;
  END LOOP;

  -- Calendar reminders.
  SELECT j.jobid INTO v_jobid FROM cron.job j
  WHERE j.jobname = 'notify-calendar-reminder-hourly' ORDER BY j.jobid LIMIT 1;
  IF v_jobid IS NOT NULL THEN
    PERFORM cron.unschedule(v_jobid);
    RAISE NOTICE 'issue_4943: unscheduled notify-calendar-reminder-hourly';
  END IF;

  FOR r IN
    SELECT * FROM (VALUES
    ('notify-calendar-reminder-tomorrow', '0 18 * * *', E'\n  SELECT net.http_post(\n    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'supabase_url\') || \'/functions/v1/notify-calendar-reminder\',\n    headers := jsonb_build_object(\n      \'Content-Type\', \'application/json\',\n      \'Authorization\', \'Bearer \' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'service_role_key\')\n    ),\n    body := \'{"reminderType": "tomorrow", "source": "pg_cron"}\'::jsonb\n  );\n  '),
    ('notify-calendar-reminder-today', '0 8 * * *', E'\n  SELECT net.http_post(\n    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'supabase_url\') || \'/functions/v1/notify-calendar-reminder\',\n    headers := jsonb_build_object(\n      \'Content-Type\', \'application/json\',\n      \'Authorization\', \'Bearer \' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'service_role_key\')\n    ),\n    body := \'{"reminderType": "today", "source": "pg_cron"}\'::jsonb\n  );\n  '),
    ('notify-calendar-reminder-feedback', '0 20 * * *', E'\n  SELECT net.http_post(\n    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'supabase_url\') || \'/functions/v1/notify-calendar-reminder\',\n    headers := jsonb_build_object(\n      \'Content-Type\', \'application/json\',\n      \'Authorization\', \'Bearer \' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = \'service_role_key\')\n    ),\n    body := \'{"reminderType": "feedback", "source": "pg_cron"}\'::jsonb\n  );\n  ')
    ) AS t(jobname, schedule, command)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM cron.job j WHERE j.jobname = r.jobname) THEN
      v_jobid := cron.schedule(r.jobname, r.schedule, r.command);
      PERFORM cron.alter_job(job_id := v_jobid, active := false);
      RAISE NOTICE 'issue_4943: scheduled % (%) INACTIVE', r.jobname, r.schedule;
    END IF;
  END LOOP;
END;
$issue_4943_adopt$;

DELETE FROM public.ops_cron_registry WHERE jobname = 'notify-calendar-reminder-hourly';

INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status) VALUES
  ('notify-calendar-reminder-tomorrow', '0 18 * * *', false, 'C', false, '20290309214943_issue_4943_adopt_unowned_cron_jobs.sql', 'live'),
  ('notify-calendar-reminder-today', '0 8 * * *', false, 'C', false, '20290309214943_issue_4943_adopt_unowned_cron_jobs.sql', 'live'),
  ('notify-calendar-reminder-feedback', '0 20 * * *', false, 'C', false, '20290309214943_issue_4943_adopt_unowned_cron_jobs.sql', 'live')
ON CONFLICT (jobname) DO NOTHING;
