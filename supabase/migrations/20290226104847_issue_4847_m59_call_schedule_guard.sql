-- #4847 M59 (Flows PR, Seth 16 Dec): the call schedule refuses a member when no team lead is set.
--
-- Bug (live since M42/M43): crm_call_schedule_set checked
--   IF NOT (public.admin_team_role() IN ('owner','admin') OR v.actor_email = v_before->>'lead') THEN RAISE ...
-- With no lead set the right side is NULL, so for a member who is not the owner or an admin the whole test is NULL,
-- IF NOT NULL does not raise, and any CRM team member could change the call schedule. The same happened for a person
-- with no team role (admin_team_role() NULL).
--
-- Fix: the guard only. An unknown answer refuses:
--   IF NOT COALESCE(public.admin_team_role() IN ('owner','admin'), false) AND NOT COALESCE(v.actor_email = v_before->>'lead', false)
-- Everything else in the function is copied exactly from 20290115224847_issue_4847_m43_round_emails_booking_moves.sql
-- (its latest definition; M55 does not redefine it). Grants are kept as they are. No crm_ function or table is added
-- (#3802 counts unchanged: a redefinition only).
--
-- Invariant I-4847-CALL-SCHEDULE-NULL-REFUSES (#4847): crm_call_schedule_set refuses anyone who is not the owner, an admin
--   or the set team lead, including when no lead is set / issue_4847_call_schedule_guard.implementor.pg17.test.sql
--
-- Read-only probe: select value->>'lead' from public.ops_settings where key = 'call_schedule';   -- NULL in production today
-- Rollback: re-run the crm_call_schedule_set block from 20290115224847_issue_4847_m43_round_emails_booking_moves.sql.
BEGIN;

-- Copied from 20290115224847_issue_4847_m43_round_emails_booking_moves.sql; #4847 M59: the guard refuses an unknown answer.
CREATE OR REPLACE FUNCTION public.crm_call_schedule_set(p_patch jsonb, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v record; v_before jsonb := public.crm_call_schedule_cfg(); v_after jsonb; k text; v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_team jsonb; v_lead text;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  IF NOT COALESCE(public.admin_team_role() IN ('owner', 'admin'), false) AND NOT COALESCE(v.actor_email = v_before->>'lead', false) THEN
    RAISE EXCEPTION 'forbidden: Only the owner, an admin or the team lead can change the call schedule.' USING ERRCODE = '42501';
  END IF;
  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' THEN
    RAISE EXCEPTION 'invalid_setting: Nothing to change.' USING ERRCODE = '22023';
  END IF;
  FOR k IN SELECT jsonb_object_keys(p_patch) LOOP
    IF k NOT IN ('on', 'tasks_on', 'rounds', 'gap_days', 'park_days', 'daily_calls', 'lead', 'team', 'email_cap') THEN
      RAISE EXCEPTION 'invalid_setting: % is not a call schedule setting.', k USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF p_patch ? 'rounds' AND (p_patch->>'rounds')::integer NOT BETWEEN 1 AND 10 THEN RAISE EXCEPTION 'invalid_setting: Rounds are 1 to 10.' USING ERRCODE = '22023'; END IF;
  IF p_patch ? 'gap_days' AND (p_patch->>'gap_days')::integer NOT BETWEEN 1 AND 5 THEN RAISE EXCEPTION 'invalid_setting: The gap is 1 to 5 working days.' USING ERRCODE = '22023'; END IF;
  IF p_patch ? 'park_days' AND (p_patch->>'park_days')::integer NOT BETWEEN 15 AND 120 THEN RAISE EXCEPTION 'invalid_setting: Park is 15 to 120 days.' USING ERRCODE = '22023'; END IF;
  IF p_patch ? 'email_cap' AND (p_patch->>'email_cap')::integer NOT BETWEEN 5 AND 200 THEN RAISE EXCEPTION 'invalid_setting: Round emails a day are 5 to 200 per sender.' USING ERRCODE = '22023'; END IF;
  IF p_patch ? 'daily_calls' AND (p_patch->>'daily_calls')::integer NOT BETWEEN 1 AND 60 THEN RAISE EXCEPTION 'invalid_setting: Daily calls are 1 to 60.' USING ERRCODE = '22023'; END IF;
  IF p_patch ? 'team' THEN
    IF jsonb_typeof(p_patch->'team') <> 'array' OR jsonb_array_length(p_patch->'team') NOT BETWEEN 1 AND 20
       OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(p_patch->'team') e
                   WHERE NOT public.crm_engine_on_team(e)) THEN
      RAISE EXCEPTION 'invalid_setting: The team is 1 to 20 people on the Admin team.' USING ERRCODE = '22023';
    END IF;
    v_team := (SELECT jsonb_agg(DISTINCT lower(btrim(e))) FROM jsonb_array_elements_text(p_patch->'team') e);
  END IF;
  IF p_patch ? 'lead' AND jsonb_typeof(p_patch->'lead') <> 'null' THEN
    v_lead := lower(btrim(p_patch->>'lead'));
    IF NOT public.crm_engine_on_team(v_lead) THEN
      RAISE EXCEPTION 'invalid_setting: The lead is someone on the Admin team.' USING ERRCODE = '22023';
    END IF;
  END IF;
  -- Turning the schedule (or tasks) off asks why.
  IF ((p_patch ? 'on' AND NOT (p_patch->>'on')::boolean AND COALESCE((v_before->>'on')::boolean, false))
      OR (p_patch ? 'tasks_on' AND NOT (p_patch->>'tasks_on')::boolean AND COALESCE((v_before->>'tasks_on')::boolean, false)))
     AND (v_reason IS NULL OR char_length(v_reason) < 3) THEN
    RAISE EXCEPTION 'reason_required: Say why you are turning it off (the team sees it).' USING ERRCODE = '22023';
  END IF;
  v_after := (v_before - 'team') || (p_patch - 'team' - 'lead')
             || CASE WHEN p_patch ? 'lead' THEN jsonb_build_object('lead', v_lead) ELSE '{}'::jsonb END;
  IF p_patch ? 'on' AND NOT (p_patch->>'on')::boolean THEN
    v_after := v_after || jsonb_build_object('off_reason', v_reason, 'off_by', v.actor_email, 'off_at', now());
  ELSIF p_patch ? 'on' AND (p_patch->>'on')::boolean THEN
    v_after := v_after || jsonb_build_object('off_reason', NULL, 'off_by', NULL, 'off_at', NULL);
  END IF;
  INSERT INTO public.ops_settings (key, value, updated_by) VALUES ('call_schedule', v_after, v.actor_email)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now();
  -- The nightly sweep follows the switch (and the team); its cron job exists only while it is on.
  IF v_team IS NOT NULL THEN
    INSERT INTO public.ops_settings (key, value, updated_by) VALUES ('cadence_sweep', jsonb_build_object('mode', 'off', 'team', v_team), v.actor_email)
    ON CONFLICT (key) DO UPDATE SET value = public.ops_settings.value || jsonb_build_object('team', v_team), updated_by = EXCLUDED.updated_by, updated_at = now();
  END IF;
  IF p_patch ? 'on' THEN
    INSERT INTO public.ops_settings (key, value, updated_by)
    VALUES ('cadence_sweep', jsonb_build_object('mode', CASE WHEN (v_after->>'on')::boolean THEN 'apply' ELSE 'off' END), v.actor_email)
    ON CONFLICT (key) DO UPDATE SET value = public.ops_settings.value || jsonb_build_object('mode', CASE WHEN (v_after->>'on')::boolean THEN 'apply' ELSE 'off' END),
           updated_by = EXCLUDED.updated_by, updated_at = now();
    IF to_regnamespace('cron') IS NOT NULL THEN
      IF NOT (v_after->>'on')::boolean THEN
        IF EXISTS (SELECT 1 FROM cron.job j WHERE j.jobname = 'issue_4571_crm_cadence_sweep') THEN
          PERFORM cron.unschedule('issue_4571_crm_cadence_sweep');
        END IF;
      ELSIF NOT EXISTS (SELECT 1 FROM cron.job j WHERE j.jobname = 'issue_4571_crm_cadence_sweep') THEN
        PERFORM cron.schedule('issue_4571_crm_cadence_sweep', '0 20 * * 1-5', 'SELECT public.crm_cadence_sweep_cron()');
      END IF;
    END IF;
  END IF;
  PERFORM public.ops_log_write(v.actor_email, NULL, 'setting_changed', 'info', NULL, NULL, NULL,
    left(format('%s changed the call schedule%s.', public.ops_name(v.actor_email), COALESCE(': ' || v_reason, '')), 500),
    jsonb_build_object('key', 'call_schedule', 'before', v_before, 'after', v_after));
  -- Turning on dates the undated rounds now and re-works every card's action.
  IF p_patch ? 'on' AND (p_patch->>'on')::boolean AND NOT COALESCE((v_before->>'on')::boolean, false) THEN
    PERFORM public.crm_call_schedule_plan(false);
  END IF;
  RETURN public.crm_call_schedule_get();
END $$;
REVOKE ALL ON FUNCTION public.crm_call_schedule_set(jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_call_schedule_set(jsonb, text) TO authenticated, service_role;

COMMIT;
