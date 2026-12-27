-- #4931: when the timed alerts go, one event left out of one, and the end of three daily timers.
--
--   1. The three event alerts read their time, their switch and their skips from push_alerts. The time
--      is the event's own. push_event_time_v1 is the one place that works it out; the schedule on
--      Admin's Push page uses it too, so it cannot show a time the sender would not use.
--   2. notify-lifecycle-daily, issue_3200_stripe_kyc_stall_reminder and brand-site-plan-reminders lose
--      their own cron jobs. The one-minute job that sends scheduled pushes (issue_4383_communications_due)
--      starts them once per Lagos day, at the saved time. They keep today's times until someone changes them.
--
-- Down path: restore host_moment_run_event_day_v1 and host_moment_run_morning_after_v1 as 20290325024931
-- left them and issue_4383_fire_due_communications as 20290325004931 left it; put the three jobs back
-- with cron.schedule from 20290309214943, 20270623003200 and 20280119182829, and their registry rows;
-- drop push_alerts.old_job.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Event alerts ---------------------------------------------------------------------------------

-- The moment a timed event alert goes for one date. p_at is the start, or the end for the morning after.
CREATE FUNCTION public.push_event_time_v1(p_alert text, p_at timestamptz, p_zone text)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN p_alert = 'business.morning_after' THEN
      -- The next morning; an event that ends in the small hours has its morning the same day.
      (date_trunc('day', x.at) + a.send_time::interval
        + CASE WHEN x.at::time >= LEAST(a.send_time::time, '09:00') THEN interval '1 day' ELSE interval '0' END) AT TIME ZONE p_zone
    WHEN a.send_time = 'before_doors' THEN p_at - interval '2 hours'
    ELSE LEAST((date_trunc('day', x.at) + a.send_time::interval) AT TIME ZONE p_zone, p_at - interval '2 hours') END
    FROM public.push_alerts a CROSS JOIN LATERAL (SELECT p_at AT TIME ZONE p_zone AS at) x
   WHERE a.id = p_alert AND a.time_zone = 'event'
$$;

-- The same, or null when it does not go: switched off, this date skipped, or due before it was switched on.
CREATE FUNCTION public.push_event_due_v1(p_alert text, p_event_date_id uuid, p_at timestamptz, p_zone text)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t FROM public.push_event_time_v1(p_alert, p_at, p_zone) t
   WHERE public.push_alert_on_v1(p_alert, t)
     AND NOT EXISTS (SELECT 1 FROM public.push_alert_skips s WHERE s.alert_id = p_alert AND s.event_date_id = p_event_date_id)
$$;

-- Who each one goes to, for the sender and the schedule alike.
CREATE FUNCTION public.host_moment_event_day_people_v1(p_brand_id uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.host_moment_people_v1(p_brand_id, ARRAY['brand_owner','brand_admin','event_manager','finance_manager','marketing_manager'])
$$;
CREATE FUNCTION public.host_moment_door_people_v1(p_brand_id uuid, p_event_id uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  -- Every owner, admin and event manager can scan every event, so only people put on the door count.
  SELECT x.u FROM (
    SELECT u FROM public.host_moment_people_v1(p_brand_id, ARRAY['scanner']) u
    UNION
    SELECT s.user_id FROM public.event_scanners s
     WHERE s.event_id = p_event_id AND s.removed_at IS NULL AND COALESCE(s.permissions->>'scan', 'true') <> 'false'
       AND NOT EXISTS (SELECT 1 FROM public.brand_team_members m WHERE m.brand_id = p_brand_id AND m.user_id = s.user_id
             AND ((m.removed_at IS NULL AND m.accepted_at IS NOT NULL AND m.role IN ('brand_owner','brand_admin','event_manager'))
               OR (m.removed_at >= s.assigned_at AND NOT EXISTS (SELECT 1 FROM public.brand_team_members a WHERE a.brand_id = m.brand_id
                     AND a.user_id = m.user_id AND a.accepted_at IS NOT NULL AND a.removed_at IS NULL))))
  ) x WHERE x.u NOT IN (SELECT public.host_moment_event_day_people_v1(p_brand_id))
$$;
CREATE FUNCTION public.host_moment_morning_after_people_v1(p_brand_id uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.host_moment_people_v1(p_brand_id, ARRAY['brand_owner','brand_admin','finance_manager','event_manager'])
$$;

-- 2. Alerts that go once a day --------------------------------------------------------------------

-- The alert's own cron job from before, until its first run here has asked whether that job went today.
ALTER TABLE public.push_alerts ADD COLUMN old_job bigint;

-- I-4931-TIMER-HANDOVER (#4931): On the day a daily alert moves here it still goes once. This migration can be open while its old job starts, and only the job log knows. So the first run asks the log, never in the minute the old job may be starting.

CREATE FUNCTION public.push_timers_tick_v1(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  a record;
  v_local timestamp := p_now AT TIME ZONE 'Africa/Lagos';
  v_ran text[] := '{}';
  v_failed text[] := '{}';
BEGIN
  FOR a IN SELECT x.id, x.is_on, x.old_job FROM public.push_alerts x
            WHERE x.time_zone = 'Africa/Lagos' AND v_local::time >= x.send_time::time
              AND NOT EXISTS (SELECT 1 FROM public.push_alert_runs r WHERE r.alert_id = x.id AND r.day = v_local::date)
              AND (x.old_job IS NULL OR date_trunc('minute', v_local)::time <> x.original_time::time)
  LOOP
    -- Each on its own: one that fails is tried again next minute and never holds up the others.
    BEGIN
      INSERT INTO public.push_alert_runs (alert_id, day, ran_at) VALUES (a.id, v_local::date, p_now) ON CONFLICT DO NOTHING;
      CONTINUE WHEN NOT FOUND;
      IF a.old_job IS NOT NULL THEN
        UPDATE public.push_alerts SET old_job = NULL WHERE id = a.id;
        CONTINUE WHEN EXISTS (SELECT 1 FROM cron.job_run_details d WHERE d.jobid = a.old_job
          AND ((d.start_time AT TIME ZONE 'Africa/Lagos')::date = v_local::date AND d.status <> 'failed'
            OR d.start_time IS NULL AND d.status IN ('starting', 'connecting', 'sending', 'running')));
      END IF;
      CASE a.id
        WHEN 'stripe.kyc_stall_reminder' THEN
          PERFORM net.http_post(
            url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1) || '/functions/v1/stripe-kyc-stall-reminder',
            headers := jsonb_build_object(
              'authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1),
              'content-type', 'application/json'),
            body := '{}'::jsonb, timeout_milliseconds := 60000);
        WHEN 're_engagement' THEN
          -- The same run also sends the trial and weekly notices, so it goes whatever the switch says.
          PERFORM net.http_post(
            url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url') || '/functions/v1/notify-lifecycle',
            headers := jsonb_build_object('Content-Type', 'application/json',
              'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key')),
            body := '{"source": "pg_cron"}'::jsonb);
        WHEN 'business.site_plan_reminder' THEN
          -- Off for the day still counts as the day's run: switching it on tonight sends nothing late.
          IF a.is_on THEN PERFORM public.brand_site_plan_reminder_sweep(); END IF;
        ELSE RAISE EXCEPTION 'push_timer_unknown:%', a.id;
      END CASE;
      v_ran := v_ran || a.id;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'push timer % failed (%): %', a.id, SQLSTATE, left(SQLERRM, 200);
      v_failed := v_failed || a.id;
    END;
  END LOOP;
  RETURN jsonb_build_object('ran', to_jsonb(v_ran), 'failed', to_jsonb(v_failed));
END $$;

REVOKE ALL ON FUNCTION public.push_event_time_v1(text, timestamptz, text), public.push_event_due_v1(text, uuid, timestamptz, text),
  public.host_moment_event_day_people_v1(uuid), public.host_moment_door_people_v1(uuid, uuid), public.host_moment_morning_after_people_v1(uuid),
  public.push_timers_tick_v1(timestamptz) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION pg_temp.issue_4931_edit() RETURNS void LANGUAGE plpgsql AS $edit$
DECLARE
  e record;
  v_def text;
BEGIN
  FOR e IN SELECT v.*, lead(v.sig) OVER (ORDER BY v.step) AS next_sig FROM (VALUES
    (1, 'public.host_moment_run_event_day_v1(timestamptz)',
$was$interval '15 hours'$was$,
$new$interval '17 hours'$new$),
    (2, 'public.host_moment_run_event_day_v1(timestamptz)',
$was$v_due timestamptz; v_doors$was$,
$new$v_due timestamptz; v_door_due timestamptz; v_doors$new$),
    (3, 'public.host_moment_run_event_day_v1(timestamptz)',
$was$    v_due := LEAST((date_trunc('day', v_local) + interval '9 hours') AT TIME ZONE v_zone, r.start_at - interval '2 hours');
    CONTINUE WHEN p_now < v_due;
$was$,
$new$    -- Each has its own time, switch and skips. Null: this one does not go for this date.
    v_due := public.push_event_due_v1('business.event_day', r.date_id, r.start_at, v_zone);
    v_door_due := public.push_event_due_v1('business.door_duty', r.date_id, r.start_at, v_zone);
    CONTINUE WHEN p_now < LEAST(v_due, v_door_due) OR COALESCE(v_due, v_door_due) IS NULL;
$new$),
    (4, 'public.host_moment_run_event_day_v1(timestamptz)',
$was$FOREACH v_user IN ARRAY v_team LOOP$was$,
$new$FOREACH v_user IN ARRAY CASE WHEN p_now >= v_due THEN v_team ELSE '{}'::uuid[] END LOOP$new$),
    (5, 'public.host_moment_run_event_day_v1(timestamptz)',
$was$    CONTINUE WHEN NOT public.push_moment_live_v1('door_duty');
    -- Every owner, admin and event manager can scan every event, so only people put on the door count.
    FOR v_user IN
      SELECT u FROM public.host_moment_people_v1(r.brand_id, ARRAY['scanner']) u WHERE u <> ALL (v_team)
      UNION
      SELECT s.user_id FROM public.event_scanners s
       WHERE s.event_id = r.event_id AND s.removed_at IS NULL AND COALESCE(s.permissions->>'scan', 'true') <> 'false'
         AND s.user_id <> ALL (v_team)
         AND NOT EXISTS (SELECT 1 FROM public.brand_team_members m WHERE m.brand_id = r.brand_id AND m.user_id = s.user_id
               AND ((m.removed_at IS NULL AND m.accepted_at IS NOT NULL AND m.role IN ('brand_owner','brand_admin','event_manager'))
                 OR (m.removed_at >= s.assigned_at AND NOT EXISTS (SELECT 1 FROM public.brand_team_members a WHERE a.brand_id = m.brand_id
                       AND a.user_id = m.user_id AND a.accepted_at IS NOT NULL AND a.removed_at IS NULL))))
    LOOP$was$,
$new$    CONTINUE WHEN v_door_due IS NULL OR p_now < v_door_due OR NOT public.push_moment_live_v1('door_duty');
    FOR v_user IN SELECT u FROM public.host_moment_door_people_v1(r.brand_id, r.event_id) u LOOP$new$),
    (6, 'public.host_moment_run_event_day_v1(timestamptz)',
$was$    v_team := ARRAY(SELECT u FROM public.host_moment_people_v1(r.brand_id,
      ARRAY['brand_owner','brand_admin','event_manager','finance_manager','marketing_manager']) u);$was$,
$new$    v_team := ARRAY(SELECT u FROM public.host_moment_event_day_people_v1(r.brand_id) u);$new$),
    (7, 'public.host_moment_run_event_day_v1(timestamptz)',
$was$v_link, v_data, v_due, v_zone, r.start_at, p_now);
    END LOOP;
  END LOOP;$was$,
$new$v_link, v_data, v_door_due, v_zone, r.start_at, p_now);
    END LOOP;
  END LOOP;$new$),
    (8, 'public.host_moment_run_morning_after_v1(timestamptz)',
$was$    v_due := (date_trunc('day', v_local) + interval '9 hours' + CASE WHEN v_local::time >= '09:00' THEN interval '1 day' ELSE interval '0' END) AT TIME ZONE v_zone;
    CONTINUE WHEN p_now < v_due OR$was$,
$new$    v_due := public.push_event_due_v1('business.morning_after', r.date_id, r.end_at, v_zone);
    CONTINUE WHEN v_due IS NULL OR p_now < v_due OR$new$),
    (9, 'public.host_moment_run_morning_after_v1(timestamptz)',
$was$  v_zone text; v_local timestamp; v_due$was$,
$new$  v_zone text; v_due$new$),
    (10, 'public.host_moment_run_morning_after_v1(timestamptz)',
$was$    v_local := r.end_at AT TIME ZONE v_zone;
$was$,
$new$$new$),
    (11, 'public.host_moment_run_morning_after_v1(timestamptz)',
$was$interval '34 hours'$was$,
$new$interval '37 hours'$new$),
    (12, 'public.issue_4383_fire_due_communications()',
$was$BEGIN
  -- Pushes.
$was$,
$new$BEGIN
  -- Alerts that go once a day at a Lagos time the team can change (#4931).
  BEGIN
    PERFORM public.push_timers_tick_v1(now());
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'push timers failed (%): %', SQLSTATE, left(SQLERRM, 200);
  END;

  -- Pushes.
$new$)
  ) AS v(step, sig, was, new) ORDER BY v.step LOOP
    v_def := COALESCE(v_def, pg_get_functiondef(e.sig::regprocedure));
    IF length(v_def) - length(replace(v_def, e.was, '')) <> length(e.was) THEN
      RAISE EXCEPTION '#4931: % changed since this was written (step %)', e.sig, e.step;
    END IF;
    v_def := replace(v_def, e.was, e.new);
    -- A function is replaced once, with all its edits in.
    IF e.next_sig IS DISTINCT FROM e.sig THEN
      EXECUTE v_def;
      v_def := NULL;
    END IF;
  END LOOP;
END
$edit$;
SELECT pg_temp.issue_4931_edit();
DROP FUNCTION pg_temp.issue_4931_edit();

-- A timer that already went today must not go again from its new place.
INSERT INTO public.push_alert_runs (alert_id, day)
SELECT a.id, (now() AT TIME ZONE 'Africa/Lagos')::date FROM public.push_alerts a
 WHERE a.time_zone = 'Africa/Lagos' AND (now() AT TIME ZONE 'Africa/Lagos')::time >= a.original_time::time;

UPDATE public.push_alerts a SET old_job = j.jobid FROM cron.job j
 WHERE a.time_zone = 'Africa/Lagos' AND j.jobname = CASE a.id WHEN 're_engagement' THEN 'notify-lifecycle-daily'
   WHEN 'stripe.kyc_stall_reminder' THEN 'issue_3200_stripe_kyc_stall_reminder' WHEN 'business.site_plan_reminder' THEN 'brand-site-plan-reminders' END;
SELECT cron.unschedule(j.jobid) FROM cron.job j
 WHERE j.jobname IN ('notify-lifecycle-daily', 'issue_3200_stripe_kyc_stall_reminder', 'brand-site-plan-reminders');
DELETE FROM public.ops_cron_registry WHERE jobname = 'notify-lifecycle-daily';
DELETE FROM public.ops_cron_registry WHERE jobname = 'issue_3200_stripe_kyc_stall_reminder';
DELETE FROM public.ops_cron_registry WHERE jobname = 'brand-site-plan-reminders';

COMMIT;
