-- Issue #4847 M6 automations (Spec 4/8 M6; Spec 5/8 E10 step (a); Spec 6/8 U5, U7;
-- design v21 S9, S16, S23, S24, S25, S37; Q4, Q27, Q28; Seth's v21 call 1).
--
-- Automations become their own records. The form tables are extended and
-- renamed, not duplicated (subtract before adding):
--   1. form_automations is renamed automations and gains id (the new key), name,
--      origin (pipeline | grading | forms | system), trigger, filters,
--      system_key and status. form_id becomes optional (one automation per form
--      at most). form_automation_versions, _runs and _sends keep their names and
--      gain automation_id, a card (record_id, pipeline), pause and override
--      columns, and the exact rendered copy of every send.
--   2. Every function that read form_automations reads automations (each one is
--      copied from its latest definition, edits marked #4847).
--   3. Card automations: stage entered, grade set and call outcome events go to
--      an outbox (outreach_events) and the outreach runner's step (a) starts one
--      run per card (runs_once_per_card). The runner ships off.
--   4. The send gate knows cards: the email goes to the card's email from the
--      card's main owner, at 10:00 in the card's city on a weekday when the flow
--      says so; a reply stops the card's sequences in both pipelines; a logged
--      call pauses them for 7 days (Q28, v21 call 1); a blank holds the send and
--      gives the main owner a "fill the field" task (S25.5).
--   5. System automations: the booking reminders (24 h, 2 h, 15 min) and the
--      two demo steps are system rows. Their words and timings are edited with a
--      reason; they can never be switched off (the database refuses, Q27).
--   6. Demo Work cards stop (Q4, S16): a booking no longer makes "Confirm new
--      demo" or "Reconfirm demo in 1 hour" Work cards. The two steps sit on the
--      host card as Next up items (Confirm demos) and the first ticks itself
--      when the host presses Confirm in a reminder email. Engineering cards are
--      untouched; the Work cards already open move in P7.
--   7. Six creator and Locals drafts and the "What we need" draft are seeded as
--      drafts (their words wait for Seth, S9.5).
--
-- INVARIANT system-automation-always-on: gate automations_system_always_on (and
--   automations_4847_no_system_delete); test
--   supabase/migrations/__tests__/issue_4847_automations.implementor.pg17.test.sql
-- INVARIANT automation-once-per-card: gate runs_once_per_card; same test.
-- INVARIANT automation-blank-never-sent: gate forms_hold_send (called by
--   forms-automation-sender before any POST); same test and
--   supabase/functions/forms-automation-sender/issue_4847_card_sender.implementor.test.ts
-- INVARIANT demo-steps-not-work-cards: gate issue_4640_create_work_card (makes no
--   card) and booking_lifecycle_start; same SQL test.
--
-- [TRANSITIONAL] public.form_automations stays as a view over automations (form
-- rows only, service role only) so the deployed forms-admin and the #4452 suites
-- keep reading it during the deploy window. Exit: drop the view once forms-admin
-- reads automations in production and the #4452 suites use the new name.
--
-- ROLLBACK (no down file; in order):
--   SELECT cron.unschedule(...) is not needed (no new job; the runner job is M10's).
--   DROP VIEW public.form_automations; restore every function below from
--   20280712024452_issue_4452_automations.sql, 20280725004452_issue_4452_flow_validator.sql,
--   20280714004452_issue_4452_tool_followups.sql, 20281206024640_issue_4640_host_demo_conversion.sql,
--   20290101134743_issue_4743_demo_cap_and_pickup.sql and 20290114074847_issue_4847_m10_alerts_next_up_history.sql;
--   DROP TABLE public.outreach_events; drop the added columns, indexes, constraints and triggers;
--   DELETE FROM automations WHERE form_id IS NULL; restore the PRIMARY KEY (form_id);
--   ALTER TABLE public.automations RENAME TO form_automations.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
ALTER TABLE public.form_automations RENAME TO automations;
ALTER TABLE public.automations RENAME CONSTRAINT form_automations_form_id_fkey TO automations_form_id_fkey;
ALTER TABLE public.automations
  ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN name text CHECK (name IS NULL OR (name = btrim(name) AND char_length(name) BETWEEN 1 AND 80)),
  ADD COLUMN origin text NOT NULL DEFAULT 'forms' CHECK (origin IN ('pipeline','grading','forms','system')),
  -- kind: form_submitted | stage_entered{pipeline,stage} | grade_set{pipeline,grade} | call_outcome{outcome}
  --       | booking{made|missed} | date{park_end|answer_stale|next_paid} | quiet{days} | sales{first_paid|no_sale_60d}
  ADD COLUMN trigger jsonb NOT NULL DEFAULT '{"kind":"form_submitted"}' CHECK (jsonb_typeof(trigger) = 'object' AND trigger ? 'kind'),
  ADD COLUMN filters jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(filters) = 'object'),     -- icp, country, grade, consent (S23.8)
  ADD COLUMN system_key text UNIQUE CHECK (system_key IS NULL OR system_key ~ '^[a-z][a-z0-9_]{2,39}$'),
  ADD COLUMN status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','on','off','failing')),
  ADD COLUMN failing_since timestamptz;
ALTER TABLE public.automations DROP CONSTRAINT form_automations_pkey, ADD PRIMARY KEY (id);
ALTER TABLE public.automations ALTER COLUMN form_id DROP NOT NULL;
CREATE UNIQUE INDEX automations_one_per_form ON public.automations (form_id) WHERE form_id IS NOT NULL;
-- "They reply" becomes a real stop (S23.17); unsubscribe stays always on.
ALTER TABLE public.automations DROP CONSTRAINT form_automations_stops_check,
  ADD CONSTRAINT automations_stops_unsub CHECK ((stops->>'unsub')::boolean IS TRUE);
ALTER TABLE public.automations ALTER COLUMN stops SET DEFAULT '{"booked":true,"replied":true,"unsub":true,"stage":true}'::jsonb;
ALTER TABLE public.automations ADD CONSTRAINT automations_origin_form CHECK ((origin = 'forms') = (form_id IS NOT NULL));
ALTER TABLE public.automations ADD CONSTRAINT automations_system_key_origin CHECK ((origin = 'system') = (system_key IS NOT NULL));

-- Backfill: the existing form automations keep their on/off; "replied" was
-- "coming soon" (stored false), so it starts on like every other stop.
UPDATE public.automations a
   SET name = left(f.name, 80), origin = 'forms',
       status = CASE WHEN a.enabled THEN 'on' WHEN a.live_version IS NULL THEN 'draft' ELSE 'off' END,
       stops = a.stops || '{"replied":true}'::jsonb
  FROM public.forms f WHERE f.id = a.form_id;

-- Q27: a system automation (booking reminders, demo steps) is always on.
ALTER TABLE public.automations ADD CONSTRAINT automations_system_always_on
  CHECK (system_key IS NULL OR (enabled AND status = 'on'));

-- Versions: the automation they belong to and the reason they were saved.
ALTER TABLE public.form_automation_versions
  ADD COLUMN automation_id uuid REFERENCES public.automations(id) ON DELETE RESTRICT,
  ADD COLUMN reason text CHECK (reason IS NULL OR char_length(reason) BETWEEN 1 AND 300);
ALTER TABLE public.form_automation_versions DISABLE TRIGGER form_automation_versions_no_update;
UPDATE public.form_automation_versions v SET automation_id = a.id FROM public.automations a WHERE a.form_id = v.form_id;
ALTER TABLE public.form_automation_versions ENABLE TRIGGER form_automation_versions_no_update;
ALTER TABLE public.form_automation_versions ALTER COLUMN automation_id SET NOT NULL, ALTER COLUMN form_id DROP NOT NULL;
ALTER TABLE public.form_automation_versions ADD CONSTRAINT form_automation_versions_automation_version UNIQUE (automation_id, version);

-- Runs: a card run has a record and a pipeline instead of a submission.
ALTER TABLE public.form_automation_runs
  ADD COLUMN automation_id uuid REFERENCES public.automations(id) ON DELETE RESTRICT,
  ADD COLUMN record_id uuid REFERENCES public.crm_records(id) ON DELETE CASCADE,
  ADD COLUMN pipeline text CHECK (pipeline IS NULL OR pipeline IN ('hosts','creators')),
  ADD COLUMN paused_until timestamptz, ADD COLUMN paused_by text,
  ADD COLUMN trigger_event jsonb;
UPDATE public.form_automation_runs r SET automation_id = a.id FROM public.automations a WHERE a.form_id = r.form_id;
ALTER TABLE public.form_automation_runs ALTER COLUMN automation_id SET NOT NULL,
  ALTER COLUMN submission_id DROP NOT NULL, ALTER COLUMN form_id DROP NOT NULL,
  ADD CONSTRAINT runs_subject CHECK (submission_id IS NOT NULL OR record_id IS NOT NULL),
  ADD CONSTRAINT runs_card_pipeline CHECK ((record_id IS NULL) = (pipeline IS NULL));
CREATE UNIQUE INDEX runs_once_per_card ON public.form_automation_runs (automation_id, record_id, pipeline)
  WHERE record_id IS NOT NULL;                                   -- "Once per card" (S23.8)
CREATE INDEX form_automation_runs_card_active ON public.form_automation_runs (record_id) WHERE status = 'active' AND record_id IS NOT NULL;
ALTER TABLE public.form_automation_runs DROP CONSTRAINT form_automation_runs_stop_reason_check,
  ADD CONSTRAINT form_automation_runs_stop_reason_check CHECK (stop_reason IS NULL OR stop_reason IN
    ('booked','unsubscribed','stage_moved','staff_stopped','form_archived','failed','replied','lost'));
ALTER TABLE public.form_automation_runs DROP CONSTRAINT form_automation_runs_time_zone_source_check,
  ADD CONSTRAINT form_automation_runs_time_zone_source_check CHECK (time_zone_source IN ('browser','fallback_utc','card_city'));

-- Sends: the exact copy, why a send is held, and who skipped it.
ALTER TABLE public.form_automation_sends
  ADD COLUMN rendered_html text CHECK (rendered_html IS NULL OR octet_length(rendered_html) <= 512000),   -- S25.8 exact copy
  ADD COLUMN rendered_subject text CHECK (rendered_subject IS NULL OR char_length(rendered_subject) <= 300),
  ADD COLUMN held_reason text CHECK (held_reason IS NULL OR char_length(held_reason) <= 300),              -- S25.5 blank holds
  ADD COLUMN skip_by text,
  ADD COLUMN step_overridden boolean NOT NULL DEFAULT false;
ALTER TABLE public.form_automation_sends DROP CONSTRAINT form_automation_sends_status_check,
  ADD CONSTRAINT form_automation_sends_status_check CHECK (status IN ('scheduled','sending','sent','skipped','failed','cancelled','held'));
ALTER TABLE public.form_automation_sends DROP CONSTRAINT form_automation_sends_skip_reason_check,
  ADD CONSTRAINT form_automation_sends_skip_reason_check CHECK (skip_reason IS NULL OR skip_reason IN
    ('no_consent','suppressed','unsubscribed','booked','stage_moved','step_removed','automation_paused','form_archived',
     'staff_stopped','test','replied','lost','person_skipped'));
ALTER TABLE public.form_automation_sends ADD CONSTRAINT form_automation_sends_held CHECK ((status = 'held') = (held_reason IS NOT NULL));
CREATE INDEX form_automation_sends_held ON public.form_automation_sends (run_id) WHERE status = 'held';

-- Card events for automations (E10 step (a)). Written by triggers, read by the runner.
CREATE TABLE public.outreach_events (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  record_id    uuid NOT NULL REFERENCES public.crm_records(id) ON DELETE CASCADE,
  pipeline     text NOT NULL CHECK (pipeline IN ('hosts','creators')),
  kind         text NOT NULL CHECK (kind IN ('stage_entered','grade_set','call_outcome')),
  detail       jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(detail) = 'object'),
  actor        text,
  activity_id  uuid,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  processed_at timestamptz,
  runs_started integer
);
CREATE INDEX outreach_events_todo ON public.outreach_events (id) WHERE processed_at IS NULL;
ALTER TABLE public.outreach_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.outreach_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.outreach_events TO service_role;

-- Reminder emails carry a Confirm link (the demo step ticks itself, S16.3).
ALTER TABLE public.booking_reminder_jobs ADD COLUMN confirm_token_sha256 text UNIQUE
  CHECK (confirm_token_sha256 IS NULL OR confirm_token_sha256 ~ '^[0-9a-f]{64}$');
ALTER TABLE public.book_call_leads ADD COLUMN host_confirmed_at timestamptz;
COMMENT ON COLUMN public.book_call_leads.host_confirmed_at IS
  'Issue #4847. When the booker pressed Confirm in a reminder email (booking_host_confirm). Ticks the "Confirm the booking" demo step.';

-- Next up gets demo steps (S16.3).
ALTER TABLE public.crm_alerts DROP CONSTRAINT crm_alerts_kind_check,
  ADD CONSTRAINT crm_alerts_kind_check CHECK (kind IN ('a_lead','missed_wa_call','park_return','answer_stale','follow_up','grade','task','demo_step'));

-- [TRANSITIONAL] the old name, form rows only (see the header). security_invoker,
-- and like the table it is the service role's only.
CREATE VIEW public.form_automations WITH (security_invoker = true) AS
  SELECT form_id, enabled, draft, draft_rev, live_version, stops, updated_by, updated_at
    FROM public.automations WHERE form_id IS NOT NULL;
REVOKE ALL ON public.form_automations FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.form_automations TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Table rules
-- ---------------------------------------------------------------------------
-- status and enabled say the same thing; whichever one a writer changes, the
-- other follows. A system row switched off fails automations_system_always_on.
CREATE FUNCTION public.automations_4847_status() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status AND NEW.enabled IS NOT DISTINCT FROM OLD.enabled THEN
    NEW.enabled := NEW.status IN ('on','failing');
  END IF;
  NEW.status := CASE WHEN NEW.enabled AND NEW.status = 'failing' THEN 'failing'
                     WHEN NEW.enabled THEN 'on'
                     WHEN NEW.live_version IS NULL THEN 'draft'
                     ELSE 'off' END;
  NEW.failing_since := CASE WHEN NEW.status = 'failing' THEN COALESCE(NEW.failing_since, now()) END;
  IF NEW.origin = 'forms' AND NEW.name IS NULL AND NEW.form_id IS NOT NULL THEN
    NEW.name := (SELECT left(f.name, 80) FROM public.forms f WHERE f.id = NEW.form_id);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER automations_4847_status BEFORE INSERT OR UPDATE ON public.automations
  FOR EACH ROW EXECUTE FUNCTION public.automations_4847_status();

CREATE FUNCTION public.automations_4847_no_system_delete() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF OLD.system_key IS NOT NULL THEN
    RAISE EXCEPTION 'system_always_on: Booking reminders and demo steps cannot be switched off or deleted. Change their words or timing instead.'
      USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER automations_4847_no_system_delete BEFORE DELETE ON public.automations
  FOR EACH ROW EXECUTE FUNCTION public.automations_4847_no_system_delete();

-- Older writers (the form RPCs, the #4452 suites) name the form only.
CREATE FUNCTION public.form_automation_4847_fill() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF NEW.automation_id IS NULL AND NEW.form_id IS NOT NULL THEN
    NEW.automation_id := (SELECT a.id FROM public.automations a WHERE a.form_id = NEW.form_id);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER form_automation_versions_4847_fill BEFORE INSERT ON public.form_automation_versions
  FOR EACH ROW EXECUTE FUNCTION public.form_automation_4847_fill();
CREATE TRIGGER form_automation_runs_4847_fill BEFORE INSERT ON public.form_automation_runs
  FOR EACH ROW EXECUTE FUNCTION public.form_automation_4847_fill();
REVOKE ALL ON FUNCTION public.automations_4847_status(), public.automations_4847_no_system_delete(),
  public.form_automation_4847_fill() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. The card an automation run is about
-- ---------------------------------------------------------------------------
-- One place that reads a card for an automation: who it is, where, and whose.
-- The main owner is the run pipeline's main owner (Q23); the email is the
-- card's first good email; the clock is the card's city (M10 crm_4847_card_zone).
CREATE FUNCTION public.automation_4847_card(p_record uuid, p_pipeline text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', c.id, 'name', c.name, 'contact', NULLIF(btrim(COALESCE(c.contact, '')), ''),
    'pipeline', COALESCE(p_pipeline, c.pipeline),
    'label', CASE COALESCE(p_pipeline, c.pipeline) WHEN 'creators' THEN 'creator' ELSE 'host' END,
    'email', (SELECT i.value FROM public.crm_record_identifiers i
               WHERE i.record_id = c.id AND i.kind = 'email' AND i.status = 'ok' ORDER BY i.created_at, i.id LIMIT 1),
    'city', (SELECT s.name FROM public.seeding_cities s WHERE s.id = c.region_id),
    'country', public.crm_4847_card_country(c.id),
    'zone', public.crm_4847_card_zone(c.id),
    'icp', (SELECT i.icp FROM public.crm_record_icps i WHERE i.record_id = c.id AND i.pipeline = COALESCE(p_pipeline, c.pipeline) AND i.is_main),
    'grade', x.grade, 'stage', x.stage, 'parked', x.parked_until IS NOT NULL,
    'paused_until', x.sequences_paused_until,
    'owner_email', o.owner_email,
    'owner_name', CASE WHEN o.owner_email IS NOT NULL THEN public.ops_name(o.owner_email) END,
    'consent', EXISTS (SELECT 1 FROM public.form_submissions s WHERE s.crm_record_id = c.id AND s.marketing_consent AND NOT s.is_test)
               OR EXISTS (SELECT 1 FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
                           WHERE d.record_id = c.id AND k.marketing_consent))
    FROM public.crm_records c
    LEFT JOIN public.crm_record_pipelines x ON x.record_id = c.id AND x.pipeline = COALESCE(p_pipeline, c.pipeline)
    LEFT JOIN LATERAL (SELECT ow.owner_email FROM public.crm_record_owners ow
                        WHERE ow.record_id = c.id AND COALESCE(ow.pipeline, c.pipeline) = COALESCE(p_pipeline, c.pipeline) AND ow.is_main
                        LIMIT 1) o ON true
   WHERE c.id = p_record AND c.deleted_at IS NULL
$$;
REVOKE ALL ON FUNCTION public.automation_4847_card(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.automation_4847_card(uuid, text) TO service_role;

-- The automation's live flow.
CREATE FUNCTION public.automation_4847_live_flow(p_automation uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT v.flow FROM public.automations a
    JOIN public.form_automation_versions v ON v.automation_id = a.id AND v.version = a.live_version
   WHERE a.id = p_automation
$$;
REVOKE ALL ON FUNCTION public.automation_4847_live_flow(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.automation_4847_live_flow(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Runs: start, plan, stop
-- ---------------------------------------------------------------------------
-- Copied from 20280712024452_issue_4452_automations.sql (forms_stop_run);
-- #4847: a reply and Lost map to their own skip reason.
CREATE OR REPLACE FUNCTION public.forms_stop_run(p_run_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  UPDATE public.form_automation_runs SET status = 'stopped', stop_reason = p_reason, ended_at = now()
   WHERE id = p_run_id AND status = 'active';
  UPDATE public.form_automation_sends SET status = 'cancelled',
         skip_reason = CASE WHEN p_reason IN ('booked','stage_moved','staff_stopped','form_archived','replied','lost') THEN p_reason  -- #4847
                            WHEN p_reason = 'unsubscribed' THEN 'unsubscribed' END,
         held_reason = NULL,                                                                                                -- #4847
         lease_until = NULL
   WHERE run_id = p_run_id AND status IN ('scheduled','sending','held');                                                    -- #4847 held
END;
$function$;

-- Copied from 20280712024452_issue_4452_automations.sql (forms_plan_next);
-- #4847 edits: the flow is read by automation_id; a card run has no
-- submission; a "task" step gives the card's owner a Next up item (S23.9);
-- a card run's stage step moves the run's pipeline only.
CREATE OR REPLACE FUNCTION public.forms_plan_next(p_run_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_run   public.form_automation_runs;
  v_sub   public.form_submissions;
  v_flow  jsonb;
  v_path  jsonb;
  v_kinds jsonb;
  v_i     integer;
  v_last  integer := -1;
  v_s     jsonb;
  v_due   timestamptz := now();
  v_form  public.forms;
  v_pipe  text;
  v_card  uuid;                  -- #4847
  v_test  boolean;               -- #4847
  v_home  text;                  -- #4847
BEGIN
  SELECT * INTO v_run FROM public.form_automation_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND OR v_run.status <> 'active' THEN RETURN jsonb_build_object('planned', false); END IF;
  -- Something already waiting (or held for a blank): nothing to plan.
  IF EXISTS (SELECT 1 FROM public.form_automation_sends WHERE run_id = p_run_id AND status IN ('scheduled','sending','held')) THEN
    RETURN jsonb_build_object('planned', false, 'pending', true);
  END IF;
  SELECT * INTO v_sub FROM public.form_submissions WHERE id = v_run.submission_id;
  SELECT * INTO v_form FROM public.forms WHERE id = v_run.form_id;
  v_flow := public.automation_4847_live_flow(v_run.automation_id);       -- #4847
  IF v_flow IS NULL THEN RETURN jsonb_build_object('planned', false); END IF;
  v_card := COALESCE(v_run.record_id, v_sub.crm_record_id);              -- #4847
  v_test := COALESCE(v_sub.is_test, false) OR v_run.test_recipient IS NOT NULL;
  v_kinds := public.forms_flow_kinds(v_flow);
  v_path := public.forms_walk_path(v_flow->'steps', p_run_id);
  -- The last passed step that still exists on this path.
  FOR v_i IN 0 .. jsonb_array_length(v_path) - 1 LOOP
    IF (v_path->v_i->>'id') = ANY (v_run.passed_step_ids) THEN v_last := v_i; END IF;
  END LOOP;
  FOR v_i IN v_last + 1 .. jsonb_array_length(v_path) - 1 LOOP
    v_s := v_path->v_i;
    CONTINUE WHEN (v_s->>'id') = ANY (v_run.passed_step_ids);
    IF v_s->>'type' = 'wait' THEN
      v_due := CASE WHEN v_test THEN v_due + interval '1 minute'
                    ELSE public.forms_next_local_time(v_due, v_run.time_zone, (v_s->>'n')::integer, v_s->>'unit',
                                                      (v_s->>'at10')::boolean, (v_s->>'skip_weekends')::boolean) END;
      v_run.passed_step_ids := v_run.passed_step_ids || (v_s->>'id');
      v_run.cursor_step_id := v_s->>'id';
    ELSIF v_s->>'type' = 'stage' THEN
      IF v_run.record_id IS NOT NULL THEN
        -- #4847: a card run moves its own pipeline, and only the home one is moved by this path.
        SELECT c.pipeline INTO v_home FROM public.crm_records c WHERE c.id = v_run.record_id;
        IF v_home = v_run.pipeline AND NOT v_test THEN
          BEGIN
            PERFORM public.forms_move_stage(v_run.record_id, v_s->>'stage', 'auto-' || left(v_run.automation_id::text, 8));
          EXCEPTION WHEN OTHERS THEN
            RAISE WARNING '[forms_plan_next] stage move failed run=% sqlstate=%', p_run_id, SQLSTATE;
          END;
        END IF;
      ELSE
        v_pipe := v_form.draft->'routing'->'card'->>'pipeline';
        IF v_sub.crm_record_id IS NOT NULL AND NOT v_sub.is_test THEN
          BEGIN
            PERFORM public.forms_move_stage(v_sub.crm_record_id, v_s->>'stage', 'form-' || v_form.key);
          EXCEPTION WHEN OTHERS THEN
            RAISE WARNING '[forms_plan_next] stage move failed run=% sqlstate=%', p_run_id, SQLSTATE;
          END;
        END IF;
      END IF;
      v_run.passed_step_ids := v_run.passed_step_ids || (v_s->>'id');
      v_run.cursor_step_id := v_s->>'id';
    ELSIF v_s->>'type' = 'task' THEN
      -- #4847 S23.9: a task for the card's owner, in their Next up, due after the step's hours.
      IF v_card IS NOT NULL AND NOT v_test THEN
        PERFORM public.crm_4847_alert_raise(v_card, COALESCE(v_run.pipeline, (SELECT c.pipeline FROM public.crm_records c WHERE c.id = v_card)),
          'task', left(COALESCE(NULLIF(btrim(v_s->>'title'), ''), v_s->>'name', 'Task'), 200),
          GREATEST(v_due, now()) + make_interval(hours => COALESCE(NULLIF(v_s->>'due_hours', '')::integer, 0)),
          'auto-task:' || p_run_id || ':' || (v_s->>'id'),
          jsonb_build_object('automation_id', v_run.automation_id, 'run_id', p_run_id, 'step_id', v_s->>'id',
                             'verb', COALESCE(v_s->>'verb', 'open')));
      END IF;
      v_run.passed_step_ids := v_run.passed_step_ids || (v_s->>'id');
      v_run.cursor_step_id := v_s->>'id';
    ELSE
      UPDATE public.form_automation_runs SET passed_step_ids = v_run.passed_step_ids, cursor_step_id = v_run.cursor_step_id
       WHERE id = p_run_id;
      INSERT INTO public.form_automation_sends (run_id, step_id, email_kind, due_at)
      VALUES (p_run_id, v_s->>'id', COALESCE(v_kinds->>(v_s->>'id'), 'confirmation'), GREATEST(v_due, now()))
      ON CONFLICT (run_id, step_id) DO NOTHING;
      RETURN jsonb_build_object('planned', true, 'step_id', v_s->>'id', 'due_at', GREATEST(v_due, now()));
    END IF;
  END LOOP;
  UPDATE public.form_automation_runs SET passed_step_ids = v_run.passed_step_ids, cursor_step_id = v_run.cursor_step_id,
         status = 'completed', ended_at = now()
   WHERE id = p_run_id;
  RETURN jsonb_build_object('planned', false, 'completed', true);
END;
$function$;

-- #4847: one run per card per automation (runs_once_per_card), in the card's
-- city clock (UTC when the card has no city).
CREATE FUNCTION public.automation_4847_start_card_run(p_automation uuid, p_record uuid, p_pipeline text, p_event jsonb)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_a public.automations; v_zone text; v_run uuid;
BEGIN
  SELECT * INTO v_a FROM public.automations WHERE id = p_automation;
  IF NOT FOUND OR NOT v_a.enabled OR v_a.live_version IS NULL OR v_a.origin NOT IN ('pipeline','grading') THEN RETURN NULL; END IF;
  v_zone := public.forms_valid_zone(public.crm_4847_card_zone(p_record));
  INSERT INTO public.form_automation_runs (automation_id, record_id, pipeline, started_version, time_zone, time_zone_source, trigger_event)
  VALUES (p_automation, p_record, p_pipeline, v_a.live_version, COALESCE(v_zone, 'UTC'),
          CASE WHEN v_zone IS NULL THEN 'fallback_utc' ELSE 'card_city' END, p_event)
  ON CONFLICT (automation_id, record_id, pipeline) WHERE record_id IS NOT NULL DO NOTHING
  RETURNING id INTO v_run;
  IF v_run IS NOT NULL THEN PERFORM public.forms_plan_next(v_run); END IF;
  RETURN v_run;
END;
$$;
REVOKE ALL ON FUNCTION public.automation_4847_start_card_run(uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.automation_4847_start_card_run(uuid, uuid, text, jsonb) TO service_role;

-- Does an event start this automation for this card? Trigger, then filters
-- (S23.8: ICP, country, grade). Consent is checked per send, not here.
CREATE FUNCTION public.automation_4847_matches(p_a public.automations, p_kind text, p_pipeline text, p_detail jsonb, p_card jsonb)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT p_a.trigger->>'kind' = p_kind
     AND COALESCE(p_a.trigger->>'pipeline', p_pipeline) = p_pipeline
     AND CASE p_kind
           WHEN 'stage_entered' THEN p_a.trigger->>'stage' = p_detail->>'stage'
           WHEN 'grade_set' THEN p_a.trigger->>'grade' = p_detail->>'grade'
           WHEN 'call_outcome' THEN p_a.trigger->>'outcome' = p_detail->>'outcome'
           ELSE false END
     AND (NOT (p_a.filters ? 'icp') OR p_a.filters->'icp' @> to_jsonb(COALESCE(p_card->>'icp', '')))
     AND (NOT (p_a.filters ? 'country') OR p_a.filters->'country' @> to_jsonb(COALESCE(p_card->>'country', '')))
     AND (NOT (p_a.filters ? 'grade') OR p_a.filters->'grade' @> to_jsonb(COALESCE(p_card->>'grade', '')))
$$;
REVOKE ALL ON FUNCTION public.automation_4847_matches(public.automations, text, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.automation_4847_matches(public.automations, text, text, jsonb, jsonb) TO service_role;

-- E10 step (a): events become runs. A stage move made "without automations"
-- (crm_record_move_stage p_skip_automations, logged in its audit row) starts
-- nothing. Each event is taken once (SKIP LOCKED), so two runners never double up.
CREATE FUNCTION public.automation_4847_process_events(p_limit integer DEFAULT 200) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE ev public.outreach_events; a public.automations; v_card jsonb; v_n integer; v_total integer := 0; v_run uuid;
BEGIN
  FOR ev IN SELECT * FROM public.outreach_events e WHERE e.processed_at IS NULL ORDER BY e.id
             LIMIT LEAST(GREATEST(COALESCE(p_limit, 200), 1), 1000) FOR UPDATE SKIP LOCKED LOOP
    v_n := 0;
    IF NOT (ev.kind = 'stage_entered' AND ev.activity_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM public.admin_audit_log l
               WHERE l.target_type = 'crm_record' AND l.target_id = ev.record_id::text
                 AND l.metadata->>'activity_id' = ev.activity_id::text AND l.metadata->>'automations' = 'skipped')) THEN
      v_card := public.automation_4847_card(ev.record_id, ev.pipeline);
      FOR a IN SELECT * FROM public.automations x
                WHERE x.enabled AND x.live_version IS NOT NULL AND x.origin IN ('pipeline','grading')
                ORDER BY x.id LOOP
        IF public.automation_4847_matches(a, ev.kind, ev.pipeline, ev.detail, v_card) THEN
          v_run := public.automation_4847_start_card_run(a.id, ev.record_id, ev.pipeline,
                     jsonb_build_object('kind', ev.kind, 'detail', ev.detail, 'by', ev.actor, 'at', ev.created_at, 'event_id', ev.id));
          IF v_run IS NOT NULL THEN v_n := v_n + 1; END IF;
        END IF;
      END LOOP;
    END IF;
    UPDATE public.outreach_events SET processed_at = clock_timestamp(), runs_started = v_n WHERE id = ev.id;
    v_total := v_total + v_n;
  END LOOP;
  RETURN v_total;
END;
$$;
REVOKE ALL ON FUNCTION public.automation_4847_process_events(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.automation_4847_process_events(integer) TO service_role;

-- The outbox writers. A stage move and a call outcome come from crm_activity
-- (every writer logs there); a grade from the card's pipeline row.
CREATE FUNCTION public.automation_4847_event_from_activity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_pipe text;
BEGIN
  v_pipe := COALESCE(NEW.pipeline, (SELECT c.pipeline FROM public.crm_records c WHERE c.id = NEW.record_id));
  IF v_pipe NOT IN ('hosts','creators') THEN RETURN NULL; END IF;
  IF NEW.kind = 'stage_move' THEN
    INSERT INTO public.outreach_events (record_id, pipeline, kind, detail, actor, activity_id)
    VALUES (NEW.record_id, v_pipe, 'stage_entered', jsonb_build_object('stage', NEW.to_stage, 'from', NEW.from_stage),
            COALESCE(NEW.actor_email, NEW.via, 'system'), NEW.id);
  ELSIF NEW.kind = 'touch' AND NEW.call_outcome IS NOT NULL THEN
    INSERT INTO public.outreach_events (record_id, pipeline, kind, detail, actor, activity_id)
    VALUES (NEW.record_id, v_pipe, 'call_outcome', jsonb_build_object('outcome', NEW.call_outcome),
            COALESCE(NEW.actor_email, NEW.via, 'system'), NEW.id);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER automation_4847_event_from_activity AFTER INSERT ON public.crm_activity
  FOR EACH ROW WHEN (NEW.kind = 'stage_move' OR (NEW.kind = 'touch' AND NEW.call_outcome IS NOT NULL))
  EXECUTE FUNCTION public.automation_4847_event_from_activity();

CREATE FUNCTION public.automation_4847_event_from_grade() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.grade IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.grade IS DISTINCT FROM OLD.grade) THEN
    INSERT INTO public.outreach_events (record_id, pipeline, kind, detail, actor)
    VALUES (NEW.record_id, NEW.pipeline, 'grade_set', jsonb_build_object('grade', NEW.grade, 'source', NEW.grade_source),
            COALESCE(NEW.graded_by, 'system'));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER automation_4847_event_from_grade AFTER INSERT OR UPDATE OF grade ON public.crm_record_pipelines
  FOR EACH ROW EXECUTE FUNCTION public.automation_4847_event_from_grade();

-- Seth's v21 call 1, S23.17, S33.8, Q28: a reply on the card stops its
-- sequences in both pipelines (when the automation stops on replies, the
-- default); a logged call where they were reached pauses them for 7 days in
-- both pipelines (no answer and a wrong number reach nobody, so they pause nothing).
CREATE FUNCTION public.automation_4847_on_touch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_run record; v_by text := COALESCE(NEW.actor_email, NEW.via, 'system');
BEGIN
  IF NEW.direction = 'inbound' THEN
    FOR v_run IN
      SELECT r.id FROM public.form_automation_runs r
        JOIN public.automations a ON a.id = r.automation_id
        LEFT JOIN public.form_submissions s ON s.id = r.submission_id
       WHERE r.status = 'active' AND r.test_recipient IS NULL
         AND (r.record_id = NEW.record_id OR s.crm_record_id = NEW.record_id)
         AND COALESCE((a.stops->>'replied')::boolean, true)
    LOOP
      UPDATE public.form_automation_sends SET skip_by = v_by
       WHERE run_id = v_run.id AND status IN ('scheduled','sending','held');
      PERFORM public.forms_stop_run(v_run.id, 'replied');
    END LOOP;
  ELSIF NEW.call_outcome IS NOT NULL AND NEW.call_outcome NOT IN ('no_answer','wrong_number') THEN
    UPDATE public.crm_record_pipelines
       SET sequences_paused_until = GREATEST(COALESCE(sequences_paused_until, now()), now() + interval '7 days')
     WHERE record_id = NEW.record_id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER automation_4847_on_touch AFTER INSERT ON public.crm_activity
  FOR EACH ROW WHEN (NEW.kind = 'touch') EXECUTE FUNCTION public.automation_4847_on_touch();
REVOKE ALL ON FUNCTION public.automation_4847_event_from_activity(), public.automation_4847_event_from_grade(),
  public.automation_4847_on_touch() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Sender: claim, gate, hold, finish
-- ---------------------------------------------------------------------------
-- Copied from 20280712024452_issue_4452_automations.sql (forms_claim_due_sends);
-- #4847: the automation is joined by id.
CREATE OR REPLACE FUNCTION public.forms_claim_due_sends(p_limit integer)
 RETURNS SETOF public.form_automation_sends
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  -- A lease that expired on its third attempt is a failure, not a fourth try.
  UPDATE public.form_automation_sends SET status = 'failed', lease_until = NULL,
         last_error = COALESCE(last_error, 'lease_expired')
   WHERE status = 'sending' AND lease_until < now() AND attempts >= 3;
  RETURN QUERY
  UPDATE public.form_automation_sends s SET status = 'sending', lease_until = now() + interval '10 minutes',
         attempts = s.attempts + 1
   WHERE s.id IN (
     SELECT x.id FROM public.form_automation_sends x
       JOIN public.form_automation_runs r ON r.id = x.run_id
       JOIN public.automations a ON a.id = r.automation_id                -- #4847
      WHERE ((x.status = 'scheduled' AND x.due_at <= now()) OR (x.status = 'sending' AND x.lease_until < now()))
        AND x.attempts < 3
        AND (a.enabled OR r.test_recipient IS NOT NULL)       -- paused: wait, do not cancel
      ORDER BY x.due_at
      LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)
      FOR UPDATE OF x SKIP LOCKED)
  RETURNING s.*;
END;
$function$;

-- Copied from 20280712024452_issue_4452_automations.sql (forms_send_gate);
-- #4847 edits: the automation is read by id; a card run (no submission) is
-- gated on its card: its email, a pause (Q28), Lost, its stage, unsubscribe,
-- and consent when the automation asks for it; a card with no email holds the
-- send (S25.5). The payload adds the card and its main owner (the sender).
CREATE OR REPLACE FUNCTION public.forms_send_gate(p_send_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_send public.form_automation_sends;
  v_run  public.form_automation_runs;
  v_sub  public.form_submissions;
  v_form public.forms;
  v_a    public.automations;
  v_flow jsonb;
  v_step jsonb;
  v_def  jsonb;
  v_first text;
  v_rec  public.crm_records;
  v_follow boolean;
  v_reason text;
  v_card_id uuid;                -- #4847
  v_card jsonb;                  -- #4847
  v_email text;                  -- #4847
  v_pause timestamptz;           -- #4847
BEGIN
  SELECT * INTO v_send FROM public.form_automation_sends WHERE id = p_send_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('action', 'cancel', 'reason', 'missing'); END IF;
  SELECT * INTO v_run FROM public.form_automation_runs WHERE id = v_send.run_id;
  SELECT * INTO v_sub FROM public.form_submissions WHERE id = v_run.submission_id;
  SELECT * INTO v_form FROM public.forms WHERE id = v_run.form_id;
  SELECT * INTO v_a FROM public.automations WHERE id = v_run.automation_id;       -- #4847
  v_follow := v_send.email_kind = 'follow_up';
  v_card_id := COALESCE(v_run.record_id, v_sub.crm_record_id);                   -- #4847
  IF v_card_id IS NOT NULL THEN
    v_card := public.automation_4847_card(v_card_id, COALESCE(v_run.pipeline, (SELECT c.pipeline FROM public.crm_records c WHERE c.id = v_card_id)));
  END IF;
  v_email := COALESCE(v_sub.email, lower(btrim(v_card->>'email')));               -- #4847

  -- 1. Run already over.
  IF v_run.status <> 'active' THEN
    UPDATE public.form_automation_sends SET status = 'cancelled', lease_until = NULL WHERE id = p_send_id;
    RETURN jsonb_build_object('action', 'cancel', 'reason', 'run_ended');
  END IF;
  -- 2. Form archived.
  IF v_form.status = 'archived' THEN
    PERFORM public.forms_stop_run(v_run.id, 'form_archived');
    RETURN jsonb_build_object('action', 'cancel', 'reason', 'form_archived');
  END IF;
  -- Editing a live flow: a step gone from the live version is cancelled.
  v_flow := public.automation_4847_live_flow(v_a.id);                               -- #4847
  v_step := public.forms_flow_find(v_flow->'steps', v_send.step_id);
  IF v_step IS NULL THEN
    UPDATE public.form_automation_sends SET status = 'cancelled', skip_reason = 'step_removed', lease_until = NULL WHERE id = p_send_id;
    PERFORM public.forms_plan_next(v_run.id);
    RETURN jsonb_build_object('action', 'cancel', 'reason', 'step_removed');
  END IF;
  -- No stale burst after a pause or an outage.
  IF v_send.due_at < now() - interval '72 hours' AND v_run.test_recipient IS NULL THEN
    UPDATE public.form_automation_sends SET status = 'skipped', skip_reason = 'automation_paused', lease_until = NULL WHERE id = p_send_id;
    UPDATE public.form_automation_runs SET passed_step_ids = passed_step_ids || v_send.step_id, cursor_step_id = v_send.step_id WHERE id = v_run.id;
    PERFORM public.forms_plan_next(v_run.id);
    RETURN jsonb_build_object('action', 'skip', 'reason', 'automation_paused');
  END IF;
  -- #4847 Q28 / v21 call 1: paused (a logged call, or a person paused this card's run).
  -- The send waits and goes when the pause ends; nothing is lost.
  IF v_send.email_kind <> 'team_alert' AND v_run.test_recipient IS NULL AND v_card_id IS NOT NULL THEN
    SELECT GREATEST(v_run.paused_until, max(x.sequences_paused_until)) INTO v_pause
      FROM public.crm_record_pipelines x WHERE x.record_id = v_card_id;
    IF v_pause > now() AND (v_follow OR v_run.record_id IS NOT NULL) THEN
      UPDATE public.form_automation_sends SET status = 'scheduled', due_at = v_pause, lease_until = NULL,
             attempts = GREATEST(attempts - 1, 0)
       WHERE id = p_send_id;
      RETURN jsonb_build_object('action', 'skip', 'reason', 'paused', 'until', v_pause);
    END IF;
  END IF;
  -- #4847: a card run stops when its card closes (Lost or Stopped).
  IF v_run.record_id IS NOT NULL AND v_card->>'stage' IN ('lost','passed') THEN
    UPDATE public.form_automation_sends SET status = 'skipped', skip_reason = 'lost', lease_until = NULL WHERE id = p_send_id;
    PERFORM public.forms_stop_run(v_run.id, 'lost');
    RETURN jsonb_build_object('action', 'skip', 'reason', 'lost');
  END IF;
  -- 3. Booked (follow-ups only). #4847: for a card run, a demo linked to the card after the run began.
  IF v_follow AND COALESCE((v_a.stops->>'booked')::boolean, true) AND (
       (v_sub.id IS NOT NULL AND EXISTS (
         SELECT 1 FROM public.book_call_leads k
          WHERE (lower(btrim(k.email)) = v_sub.email AND k.created_at >= v_run.started_at)
             OR k.form_submission_id = v_sub.id))
    OR (v_run.record_id IS NOT NULL AND v_run.trigger_event->>'kind' IS DISTINCT FROM 'booking' AND EXISTS (
         SELECT 1 FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
          WHERE d.record_id = v_run.record_id AND k.created_at >= v_run.started_at AND k.status IN ('booked','moved')))) THEN
    UPDATE public.form_automation_sends SET status = 'skipped', skip_reason = 'booked', lease_until = NULL WHERE id = p_send_id;
    PERFORM public.forms_stop_run(v_run.id, 'booked');
    RETURN jsonb_build_object('action', 'skip', 'reason', 'booked');
  END IF;
  -- 4. Stage moved past the first stage (A1: only with a CRM card; a move by this flow does not count).
  IF v_follow AND COALESCE((v_a.stops->>'stage')::boolean, true) AND v_sub.crm_record_id IS NOT NULL THEN
    SELECT * INTO v_rec FROM public.crm_records WHERE id = v_sub.crm_record_id;
    IF FOUND THEN
      v_first := public.crm_pipeline_def(v_rec.pipeline)->'stages'->0->>'id';
      IF v_rec.stage IS DISTINCT FROM v_first AND EXISTS (
           SELECT 1 FROM public.crm_activity ca
            WHERE ca.record_id = v_rec.id AND ca.kind = 'stage_move'
              AND ca.via IS DISTINCT FROM left('form-' || v_form.key, 40)) THEN
        UPDATE public.form_automation_sends SET status = 'skipped', skip_reason = 'stage_moved', lease_until = NULL WHERE id = p_send_id;
        PERFORM public.forms_stop_run(v_run.id, 'stage_moved');
        RETURN jsonb_build_object('action', 'skip', 'reason', 'stage_moved');
      END IF;
    END IF;
  END IF;
  -- #4847: a card run started by "stage entered" stops when the card leaves that stage.
  IF v_run.record_id IS NOT NULL AND COALESCE((v_a.stops->>'stage')::boolean, true)
     AND v_run.trigger_event->>'kind' = 'stage_entered'
     AND v_card->>'stage' IS DISTINCT FROM v_run.trigger_event->'detail'->>'stage' THEN
    UPDATE public.form_automation_sends SET status = 'skipped', skip_reason = 'stage_moved', lease_until = NULL WHERE id = p_send_id;
    PERFORM public.forms_stop_run(v_run.id, 'stage_moved');
    RETURN jsonb_build_object('action', 'skip', 'reason', 'stage_moved');
  END IF;
  -- #4847 S25.5: a card run with nowhere to send holds, and the owner is asked to fill it.
  IF v_send.email_kind <> 'team_alert' AND v_run.test_recipient IS NULL AND v_sub.id IS NULL AND COALESCE(v_email, '') = '' THEN
    RETURN public.forms_hold_send(p_send_id, ARRAY['email']);
  END IF;
  -- 5. Unsubscribed or suppressed (always on; team alerts are not checked against the person).
  IF v_send.email_kind <> 'team_alert' AND v_run.test_recipient IS NULL THEN
    IF (v_follow OR v_sub.id IS NULL) AND (
         EXISTS (SELECT 1 FROM public.marketing_unsubscribes u
                  WHERE lower(btrim(u.contact_email)) = v_email AND u.channel IN ('email','all')
                    AND u.scope IN ('global','account'))
      OR EXISTS (SELECT 1 FROM public.channel_suppressions c
                  WHERE lower(btrim(c.contact)) = v_email AND c.channel = 'email' AND c.scope IN ('marketing','all'))) THEN
      UPDATE public.form_automation_sends SET status = 'skipped', skip_reason = 'unsubscribed', lease_until = NULL WHERE id = p_send_id;
      PERFORM public.forms_stop_run(v_run.id, 'unsubscribed');
      RETURN jsonb_build_object('action', 'skip', 'reason', 'unsubscribed');
    END IF;
    IF NOT v_follow AND EXISTS (
         SELECT 1 FROM public.channel_suppressions c
          WHERE lower(btrim(c.contact)) = v_email AND c.channel = 'email'
            AND (c.scope = 'all' OR c.reason IN ('bounce','complaint'))) THEN
      UPDATE public.form_automation_sends SET status = 'skipped', skip_reason = 'suppressed', lease_until = NULL WHERE id = p_send_id;
      UPDATE public.form_automation_runs SET passed_step_ids = passed_step_ids || v_send.step_id, cursor_step_id = v_send.step_id WHERE id = v_run.id;
      PERFORM public.forms_plan_next(v_run.id);
      RETURN jsonb_build_object('action', 'skip', 'reason', 'suppressed');
    END IF;
  END IF;
  -- 6. Consent (follow-ups only; the run continues for its confirmations).
  -- #4847: a card run asks for consent only when its automation's filters say so.
  IF v_follow AND ((v_sub.id IS NOT NULL AND NOT v_sub.marketing_consent)
                   OR (v_sub.id IS NULL AND v_a.filters->>'consent' = 'required' AND NOT COALESCE((v_card->>'consent')::boolean, false))) THEN
    UPDATE public.form_automation_sends SET status = 'skipped', skip_reason = 'no_consent', lease_until = NULL WHERE id = p_send_id;
    UPDATE public.form_automation_runs SET passed_step_ids = passed_step_ids || v_send.step_id, cursor_step_id = v_send.step_id WHERE id = v_run.id;
    PERFORM public.forms_plan_next(v_run.id);
    RETURN jsonb_build_object('action', 'skip', 'reason', 'no_consent');
  END IF;

  SELECT definition INTO v_def FROM public.form_versions WHERE id = v_sub.form_version_id;
  RETURN jsonb_build_object(
    'action', 'send',
    'send_id', v_send.id, 'run_id', v_run.id, 'attempts', v_send.attempts, 'email_kind', v_send.email_kind,
    'step', v_step,
    -- §5.8: a test run goes only to the staff member who started it.
    'to', COALESCE(v_run.test_recipient, v_email),
    'is_test', COALESCE(v_sub.is_test, false),
    'person', CASE WHEN v_sub.id IS NOT NULL THEN
                jsonb_build_object('email', v_sub.email, 'name', v_sub.name, 'answers', v_sub.answers,
                                   'page', v_sub.page_path, 'spot', v_sub.spot_key, 'utm_source', v_sub.utm_source,
                                   'utm_campaign', v_sub.utm_campaign, 'label', v_sub.lead_label,
                                   'ads_allowed', v_sub.ads_allowed, 'click_source', v_sub.click_source,
                                   'time_zone', v_run.time_zone)
              ELSE                                                                                   -- #4847 a card run
                jsonb_build_object('email', v_email, 'name', v_card->>'contact', 'answers', '{}'::jsonb,
                                   'page', '', 'spot', NULL, 'utm_source', NULL, 'utm_campaign', NULL,
                                   'label', v_card->>'label', 'ads_allowed', false, 'click_source', NULL,
                                   'time_zone', v_run.time_zone) END,
    'form', CASE WHEN v_form.id IS NOT NULL THEN
              jsonb_build_object('id', v_form.id, 'key', v_form.key, 'name', v_form.name, 'audience', v_form.audience,
                                 'fields', v_def->'fields', 'icp', v_def->'design'->>'icp')
            ELSE                                                                                     -- #4847 a card run
              jsonb_build_object('id', NULL, 'key', 'auto-' || left(v_a.id::text, 8), 'name', COALESCE(v_a.name, 'Automation'),
                                 'audience', v_card->>'label', 'fields', '[]'::jsonb, 'icp', v_card->>'icp') END,
    'automation', jsonb_build_object('id', v_a.id, 'name', v_a.name, 'origin', v_a.origin),
    'card', CASE WHEN v_card IS NOT NULL THEN v_card - 'paused_until' - 'consent' END);
END;
$function$;

-- #4847 S25.5: a send with a blank is held, never sent with a gap. The card's
-- main owner gets a "Fill the field" Next up item; Sends shows why.
CREATE FUNCTION public.forms_hold_send(p_send_id uuid, p_fields text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_send public.form_automation_sends; v_run public.form_automation_runs; v_card uuid; v_pipe text;
        v_fields text := array_to_string(ARRAY(SELECT DISTINCT replace(replace(f, 'answers.', ''), '_', ' ') FROM unnest(p_fields) f ORDER BY 1), ', ');
        v_why text;
BEGIN
  SELECT * INTO v_send FROM public.form_automation_sends WHERE id = p_send_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'send_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_send.status NOT IN ('scheduled','sending') THEN RETURN jsonb_build_object('action', 'cancel', 'reason', 'not_pending'); END IF;
  IF COALESCE(v_fields, '') = '' THEN RAISE EXCEPTION 'fields_required' USING ERRCODE = '22023'; END IF;
  v_why := left('Held: ' || v_fields || ' is blank on the card. Fill it, then send.', 300);
  UPDATE public.form_automation_sends SET status = 'held', held_reason = v_why, lease_until = NULL WHERE id = p_send_id;
  SELECT * INTO v_run FROM public.form_automation_runs WHERE id = v_send.run_id;
  v_card := COALESCE(v_run.record_id, (SELECT s.crm_record_id FROM public.form_submissions s WHERE s.id = v_run.submission_id));
  IF v_card IS NOT NULL THEN
    v_pipe := COALESCE(v_run.pipeline, (SELECT c.pipeline FROM public.crm_records c WHERE c.id = v_card));
    PERFORM public.crm_4847_alert_raise(v_card, v_pipe, 'task', left('Fill the field: ' || v_fields || ', then send the email', 200), now(),
      'hold:' || p_send_id, jsonb_build_object('send_id', p_send_id, 'automation_id', v_run.automation_id, 'fields', to_jsonb(p_fields),
                                               'verb', 'fill_field'));
  END IF;
  RETURN jsonb_build_object('action', 'held', 'reason', 'blank', 'fields', to_jsonb(p_fields), 'why', v_why);
END;
$$;
REVOKE ALL ON FUNCTION public.forms_hold_send(uuid, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forms_hold_send(uuid, text[]) TO service_role;

-- Copied from 20280712024452_issue_4452_automations.sql (forms_finish_send);
-- #4847: a sent email keeps its exact rendered subject and HTML (S25.8).
DROP FUNCTION public.forms_finish_send(uuid, text, text, text, text);
CREATE FUNCTION public.forms_finish_send(p_send_id uuid, p_status text, p_skip_reason text, p_error text, p_provider_id text,
                                         p_html text DEFAULT NULL, p_subject text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_send public.form_automation_sends;
BEGIN
  SELECT * INTO v_send FROM public.form_automation_sends WHERE id = p_send_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'send_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_send.status <> 'sending' THEN RETURN jsonb_build_object('status', v_send.status, 'ignored', true); END IF;
  IF p_status = 'retry' AND v_send.attempts < 3 THEN
    -- 429, 5xx or network: back off 15 min, 1 h, 6 h.
    UPDATE public.form_automation_sends SET status = 'scheduled', lease_until = NULL, last_error = left(p_error, 300),
           due_at = now() + CASE v_send.attempts WHEN 1 THEN interval '15 minutes' WHEN 2 THEN interval '1 hour' ELSE interval '6 hours' END
     WHERE id = p_send_id;
    RETURN jsonb_build_object('status', 'scheduled');
  END IF;
  IF p_status = 'sent' THEN
    UPDATE public.form_automation_sends SET status = 'sent', sent_at = now(), lease_until = NULL,
           provider_message_id = left(p_provider_id, 200), last_error = NULL,
           rendered_html = p_html, rendered_subject = left(p_subject, 300)                -- #4847
     WHERE id = p_send_id;
  ELSE
    UPDATE public.form_automation_sends SET status = 'failed', lease_until = NULL, last_error = left(COALESCE(p_error, 'failed'), 300)
     WHERE id = p_send_id;
  END IF;
  UPDATE public.form_automation_runs SET passed_step_ids = passed_step_ids || v_send.step_id, cursor_step_id = v_send.step_id
   WHERE id = v_send.run_id AND NOT (v_send.step_id = ANY (passed_step_ids));
  PERFORM public.forms_plan_next(v_send.run_id);
  RETURN jsonb_build_object('status', CASE WHEN p_status = 'sent' THEN 'sent' ELSE 'failed' END);
END;
$function$;
REVOKE ALL ON FUNCTION public.forms_finish_send(uuid, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forms_finish_send(uuid, text, text, text, text, text, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. System automations: booking reminders and demo steps (Q27, S16)
-- ---------------------------------------------------------------------------
-- Words and timing live in each system row's live version; growth-tools-
-- booking-reminders reads them through booking_reminder_claim, not from code.
INSERT INTO public.automations (id, form_id, enabled, draft, draft_rev, live_version, stops, updated_by, name, origin, trigger, system_key, status)
SELECT s.id, NULL, true, s.flow, 1, 1, '{"booked":false,"replied":false,"unsub":true,"stage":false}'::jsonb,
       '00000000-0000-0000-0000-000000000000', s.name, 'system', s.trig, s.key, 'on'
  FROM (VALUES
    ('48470000-0000-4000-a000-000000000024'::uuid, 'booking_reminder_24h', 'Booking reminder: 24 hours before',
     '{"kind":"booking","on":"made"}'::jsonb,
     '{"v":1,"timing":{"minutes_before":1440},"steps":[{"id":"reminder","type":"email","name":"24 hours before","to":"person","from":"hosts","reply_to":"team","subject":"Your Mingla call is tomorrow","doc":[{"type":"paragraph","text":"Your Mingla call is about a day away."}],"show_answers":false}]}'::jsonb),
    ('48470000-0000-4000-a000-000000000002'::uuid, 'booking_reminder_2h', 'Booking reminder: 2 hours before',
     '{"kind":"booking","on":"made"}'::jsonb,
     '{"v":1,"timing":{"minutes_before":120},"steps":[{"id":"reminder","type":"email","name":"2 hours before","to":"person","from":"hosts","reply_to":"team","subject":"Your Mingla call starts in 2 hours","doc":[{"type":"paragraph","text":"Your Mingla call starts in about two hours."}],"show_answers":false}]}'::jsonb),
    ('48470000-0000-4000-a000-000000000015'::uuid, 'booking_reminder_15m', 'Booking reminder: 15 minutes before',
     '{"kind":"booking","on":"made"}'::jsonb,
     '{"v":1,"timing":{"minutes_before":15},"steps":[{"id":"reminder","type":"email","name":"15 minutes before","to":"person","from":"hosts","reply_to":"team","subject":"Your Mingla call starts in 15 minutes","doc":[{"type":"paragraph","text":"Your Mingla call starts in about 15 minutes."}],"show_answers":false}]}'::jsonb),
    ('48470000-0000-4000-a000-0000000000c1'::uuid, 'booking_confirmation', 'Demo step: confirm the booking',
     '{"kind":"booking","on":"made"}'::jsonb,
     '{"v":1,"timing":{"minutes_after":0},"steps":[{"id":"step","type":"task","name":"Confirm the booking","title":"Confirm the booking"}]}'::jsonb),
    ('48470000-0000-4000-a000-0000000000c2'::uuid, 'one_hour_confirmation', 'Demo step: reconfirm 1 hour before',
     '{"kind":"booking","on":"made"}'::jsonb,
     '{"v":1,"timing":{"minutes_before":60,"show_minutes_before":120},"steps":[{"id":"step","type":"task","name":"Reconfirm 1 hour before","title":"Reconfirm 1 hour before"}]}'::jsonb)
  ) s(id, key, name, trig, flow);
INSERT INTO public.form_automation_versions (form_id, version, flow, stops, published_by, automation_id, reason)
SELECT NULL, 1, a.draft, a.stops, '00000000-0000-0000-0000-000000000000', a.id, 'Seeded from the booking reminders and demo Work cards (#4847).'
  FROM public.automations a WHERE a.origin = 'system';

-- Drafts (S9.5): words wait for Seth's approval; nothing runs until a person
-- publishes and switches one on. The "What we need" words are the design's (S10).
INSERT INTO public.automations (form_id, enabled, draft, draft_rev, live_version, updated_by, name, origin, trigger, filters, status)
SELECT NULL, false, d.flow, 1, NULL, '00000000-0000-0000-0000-000000000000', d.name, 'pipeline', d.trig, '{}'::jsonb, 'draft'
  FROM (VALUES
    ('What we need', '{"kind":"stage_entered","pipeline":"hosts","stage":"setup"}'::jsonb,
     '{"v":1,"steps":[{"id":"wait-1h","type":"wait","n":1,"unit":"hours","at10":true,"skip_weekends":true},{"id":"what-we-need","type":"email","name":"What we need","to":"person","from":"owner","reply_to":"owner","subject":"Let''s get {card_name} live","doc":[{"type":"paragraph","text":"Hi {first_name}, thanks for today''s call. To build your page and your first event, we need five things. It takes about ten minutes.\nLogo, photos, menu or prices, team emails, and your first paid date.\nYour bank details go in the Mingla Host app, never by email. Questions? Reply here."}],"show_answers":false,"action_bar":"off"}]}'::jsonb),
    ('Creators: after the first message (draft)', '{"kind":"stage_entered","pipeline":"creators","stage":"contacted"}'::jsonb,
     '{"v":1,"steps":[{"id":"wait-2d","type":"wait","n":2,"unit":"days","at10":true,"skip_weekends":true},{"id":"nudge","type":"email","name":"Nudge","to":"person","from":"creators","reply_to":"owner","subject":"Draft: words wait for Seth","doc":[{"type":"paragraph","text":"Draft. The words for this email wait for Seth''s approval."}],"show_answers":false}]}'::jsonb),
    ('Creators: talking terms (draft)', '{"kind":"stage_entered","pipeline":"creators","stage":"negotiating"}'::jsonb,
     '{"v":1,"steps":[{"id":"terms","type":"email","name":"Terms","to":"person","from":"creators","reply_to":"owner","subject":"Draft: words wait for Seth","doc":[{"type":"paragraph","text":"Draft. The words for this email wait for Seth''s approval."}],"show_answers":false}]}'::jsonb),
    ('Creators: booked (draft)', '{"kind":"stage_entered","pipeline":"creators","stage":"booked"}'::jsonb,
     '{"v":1,"steps":[{"id":"welcome","type":"email","name":"Welcome","to":"person","from":"creators","reply_to":"owner","subject":"Draft: words wait for Seth","doc":[{"type":"paragraph","text":"Draft. The words for this email wait for Seth''s approval."}],"show_answers":false}]}'::jsonb),
    ('Locals: application received (draft)', '{"kind":"stage_entered","pipeline":"locals","stage":"applied"}'::jsonb,
     '{"v":1,"steps":[{"id":"received","type":"email","name":"Received","to":"person","from":"locals","reply_to":"team","subject":"Draft: words wait for Seth","doc":[{"type":"paragraph","text":"Draft. The words for this email wait for Seth''s approval."}],"show_answers":false}]}'::jsonb),
    ('Locals: shortlisted (draft)', '{"kind":"stage_entered","pipeline":"locals","stage":"shortlisted"}'::jsonb,
     '{"v":1,"steps":[{"id":"shortlisted","type":"email","name":"Shortlisted","to":"person","from":"locals","reply_to":"team","subject":"Draft: words wait for Seth","doc":[{"type":"paragraph","text":"Draft. The words for this email wait for Seth''s approval."}],"show_answers":false}]}'::jsonb),
    ('Locals: invitation (draft)', '{"kind":"stage_entered","pipeline":"locals","stage":"invitation_sent"}'::jsonb,
     '{"v":1,"steps":[{"id":"invited","type":"email","name":"Invited","to":"person","from":"locals","reply_to":"team","subject":"Draft: words wait for Seth","doc":[{"type":"paragraph","text":"Draft. The words for this email wait for Seth''s approval."}],"show_answers":false}]}'::jsonb)
  ) d(name, trig, flow);

CREATE FUNCTION public.automation_system_flow(p_key text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT public.automation_4847_live_flow(a.id) FROM public.automations a WHERE a.system_key = p_key $$;
REVOKE ALL ON FUNCTION public.automation_system_flow(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.automation_system_flow(text) TO service_role;

-- A reminder kind's due time from its system row (24h | 2h | 15m).
CREATE FUNCTION public.booking_4847_reminder_due(p_kind text, p_call timestamptz) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT p_call - make_interval(mins => COALESCE((public.automation_system_flow(
           CASE p_kind WHEN '24h' THEN 'booking_reminder_24h' WHEN '2h' THEN 'booking_reminder_2h' ELSE 'booking_reminder_15m' END)
           ->'timing'->>'minutes_before')::integer,
           CASE p_kind WHEN '24h' THEN 1440 WHEN '2h' THEN 120 ELSE 15 END))
$$;
REVOKE ALL ON FUNCTION public.booking_4847_reminder_due(text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_4847_reminder_due(text, timestamptz) TO service_role;

-- The two demo steps on the host card (S16.3), from the booking and its link.
-- "Confirm the booking" until the host confirms; "Reconfirm 1 hour before",
-- shown from 2 hours before and gone after the call (work_next_up).
CREATE FUNCTION public.crm_4847_demo_steps_sync(p_booking uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE b public.book_call_leads; v_rec uuid; v_pipe text; v_c jsonb; v_r jsonb; v_n integer := 0; v_due timestamptz; v_meta jsonb;
BEGIN
  SELECT * INTO b FROM public.book_call_leads k WHERE k.id = p_booking;
  IF NOT FOUND THEN RETURN 0; END IF;
  SELECT d.record_id, c.pipeline INTO v_rec, v_pipe FROM public.crm_record_demos d JOIN public.crm_records c ON c.id = d.record_id
   WHERE d.booking_id = b.id AND c.deleted_at IS NULL;
  IF v_rec IS NULL THEN RETURN 0; END IF;
  IF b.status IN ('cancelled','declined') THEN
    UPDATE public.crm_alerts a SET cleared_at = clock_timestamp(), cleared_by = 'system', clear_reason = 'The demo was cancelled or declined.'
     WHERE a.dedupe_key IN ('demo_confirm:' || b.id, 'demo_reconfirm:' || b.id) AND a.cleared_at IS NULL;
    RETURN 0;
  END IF;
  v_c := public.automation_system_flow('booking_confirmation');
  v_r := public.automation_system_flow('one_hour_confirmation');
  -- Confirm the booking.
  IF b.host_confirmed_at IS NULL THEN
    v_meta := jsonb_build_object('booking_id', b.id, 'step', 'confirm', 'call_at', b.call_at, 'verb', 'confirm_demo');
    v_due := LEAST(b.created_at + make_interval(mins => COALESCE((v_c->'timing'->>'minutes_after')::integer, 0)), b.call_at);
    IF public.crm_4847_alert_raise(v_rec, v_pipe, 'demo_step', COALESCE(v_c->'steps'->0->>'title', 'Confirm the booking'),
                                    v_due, 'demo_confirm:' || b.id, v_meta) IS NOT NULL THEN v_n := v_n + 1; END IF;
    UPDATE public.crm_alerts a SET meta = v_meta, due_by = v_due WHERE a.dedupe_key = 'demo_confirm:' || b.id AND a.cleared_at IS NULL;
  ELSE
    UPDATE public.crm_alerts a SET cleared_at = clock_timestamp(), cleared_by = 'system', clear_reason = 'The host confirmed in the reminder email.'
     WHERE a.dedupe_key = 'demo_confirm:' || b.id AND a.cleared_at IS NULL;
  END IF;
  -- Reconfirm 1 hour before (moves with the call).
  v_due := b.call_at - make_interval(mins => COALESCE((v_r->'timing'->>'minutes_before')::integer, 60));
  v_meta := jsonb_build_object('booking_id', b.id, 'step', 'reconfirm', 'call_at', b.call_at, 'verb', 'confirm_demo',
              'show_from', b.call_at - make_interval(mins => COALESCE((v_r->'timing'->>'show_minutes_before')::integer, 120)));
  IF public.crm_4847_alert_raise(v_rec, v_pipe, 'demo_step', COALESCE(v_r->'steps'->0->>'title', 'Reconfirm 1 hour before'),
                                  v_due, 'demo_reconfirm:' || b.id, v_meta) IS NOT NULL THEN v_n := v_n + 1; END IF;
  UPDATE public.crm_alerts a SET meta = v_meta, due_by = v_due WHERE a.dedupe_key = 'demo_reconfirm:' || b.id AND a.cleared_at IS NULL;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_demo_steps_sync(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_demo_steps_sync(uuid) TO service_role;

-- A demo linked to a card (at booking or later) gets its steps; unlinked, they go.
CREATE FUNCTION public.crm_4847_demo_steps_on_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE public.crm_alerts a SET cleared_at = clock_timestamp(), cleared_by = 'system', clear_reason = 'The demo was unlinked from this card.'
     WHERE a.record_id = OLD.record_id AND a.dedupe_key IN ('demo_confirm:' || OLD.booking_id, 'demo_reconfirm:' || OLD.booking_id)
       AND a.cleared_at IS NULL;
    RETURN NULL;
  END IF;
  PERFORM public.crm_4847_demo_steps_sync(NEW.booking_id);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_demo_steps_on_link() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_demo_steps_on_link AFTER INSERT OR DELETE ON public.crm_record_demos
  FOR EACH ROW EXECUTE FUNCTION public.crm_4847_demo_steps_on_link();

-- Copied from 20290101134743_issue_4743_demo_cap_and_pickup.sql (issue_4640_create_work_card);
-- #4847 Q4, S16: no demo Work card is made any more. The action is retired and
-- the step lives on the host card instead. The return stays NULL (no card).
CREATE OR REPLACE FUNCTION public.issue_4640_create_work_card(p_action_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE a public.booking_work_actions;
BEGIN
  SELECT * INTO a FROM public.booking_work_actions x WHERE x.id = p_action_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF a.card_id IS NOT NULL THEN RETURN a.card_id; END IF;    -- a card made before #4847 stays as it is (P7 moves it)
  UPDATE public.booking_work_actions SET state = 'cancelled', claimed_at = NULL, updated_at = now() WHERE id = a.id AND state <> 'cancelled';
  PERFORM public.crm_4847_demo_steps_sync(a.booking_id);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.issue_4640_create_work_card(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4640_create_work_card(uuid) TO service_role;

-- Copied from 20281206024640_issue_4640_host_demo_conversion.sql (booking_lifecycle_start);
-- #4847: reminder times come from the system automations; no Work actions or
-- cards; the demo steps go on the host card once the booking is linked.
CREATE OR REPLACE FUNCTION public.booking_lifecycle_start(p_booking_key text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE b public.book_call_leads; v_24 timestamptz; v_2 timestamptz; v_15 timestamptz;
BEGIN
  SELECT * INTO b FROM public.book_call_leads x WHERE x.booking_key=p_booking_key FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('started',false); END IF;
  v_24 := public.booking_4847_reminder_due('24h', b.call_at);
  v_2  := public.booking_4847_reminder_due('2h', b.call_at);
  v_15 := public.booking_4847_reminder_due('15m', b.call_at);
  INSERT INTO public.booking_reminder_jobs(booking_id,kind,due_at,state) VALUES
    (b.id,'24h',v_24,CASE WHEN v_24 > now() THEN 'pending' ELSE 'skipped' END),
    (b.id,'2h', v_2, CASE WHEN v_2  > now() THEN 'pending' ELSE 'skipped' END),
    (b.id,'15m',v_15,CASE WHEN v_15 > now() THEN 'pending' ELSE 'skipped' END)
  ON CONFLICT (booking_id,kind) DO NOTHING;
  PERFORM public.crm_4847_demo_steps_sync(b.id);
  RETURN jsonb_build_object('started',true,'booking_id',b.id,'immediate_card_id',NULL);
END $$;
REVOKE ALL ON FUNCTION public.booking_lifecycle_start(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_lifecycle_start(text) TO service_role;

-- Copied from 20281206024640_issue_4640_host_demo_conversion.sql (issue_4640_booking_changed);
-- #4847: reminder times come from the system automations and the demo steps
-- follow the booking. Work cards made before #4847 still close or move as before.
CREATE OR REPLACE FUNCTION public.issue_4640_booking_changed() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE a record; c public.ops_work_cards; v_before jsonb; v_col uuid; v_when text; v_label text; v_title text; v_team_zone text;
BEGIN
  IF NEW.call_at IS NOT DISTINCT FROM OLD.call_at AND NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
  IF NEW.status IN ('cancelled','declined') THEN
    UPDATE public.booking_reminder_jobs SET state='cancelled',claimed_at=NULL,updated_at=now() WHERE booking_id=NEW.id AND state IN ('pending','claimed');
    UPDATE public.booking_work_actions SET state='cancelled',claimed_at=NULL,updated_at=now() WHERE booking_id=NEW.id AND state IN ('pending','claimed');
    SELECT s.id INTO v_col FROM public.ops_work_statuses s WHERE s.grp='done' AND s.archived_at IS NULL ORDER BY s.position LIMIT 1;
    FOR a IN SELECT * FROM public.booking_work_actions x WHERE x.booking_id=NEW.id AND x.card_id IS NOT NULL LOOP
      SELECT * INTO c FROM public.ops_work_cards w WHERE w.id=a.card_id FOR UPDATE;
      IF FOUND AND c.status<>'done' THEN
        v_before:=public.ops_card_snapshot(c.id);
        UPDATE public.ops_work_cards w SET status='done',status_id=COALESCE(v_col,w.status_id),close_kind='system',
          close_reason='The demo was cancelled or declined in Google Calendar.',result='Closed automatically because the demo is no longer booked.',
          closed_at=now(),closed_by='system@usemingla.com',closed_via='system',working_by=NULL,working_via=NULL,
          revision=w.revision+1,updated_by='system@usemingla.com',updated_via='system',updated_at=now() WHERE w.id=c.id;
        PERFORM public.ops_card_event(c.id,'system@usemingla.com','system','closed','The linked demo was cancelled or declined.',v_before,public.ops_card_snapshot(c.id),c.revision,c.revision+1);
      END IF;
    END LOOP;
  ELSE
    -- #4847: each reminder's time is its system automation's timing.
    UPDATE public.booking_reminder_jobs SET due_at=public.booking_4847_reminder_due(kind, NEW.call_at),
      state=CASE WHEN public.booking_4847_reminder_due(kind, NEW.call_at)>now() THEN 'pending' ELSE 'skipped' END,
      claimed_at=NULL,sent_at=NULL,last_error=NULL,updated_at=now() WHERE booking_id=NEW.id AND state<>'cancelled';
    UPDATE public.booking_work_actions SET due_at=CASE automation_kind WHEN 'one_hour_confirmation' THEN NEW.call_at-interval '1 hour' ELSE due_at END,
      call_at=NEW.call_at,updated_at=now() WHERE booking_id=NEW.id AND state IN ('pending','claimed','created');
    SELECT s.time_zone INTO v_team_zone FROM public.booking_scheduler_profiles s WHERE s.key=NEW.scheduler_key;
    v_when:=to_char(NEW.call_at AT TIME ZONE COALESCE(NULLIF(NEW.booker_time_zone,''),'UTC'),'FMDay, FMDD Mon at HH24:MI')||' '||COALESCE(NULLIF(NEW.booker_time_zone,''),'UTC');
    v_label:=COALESCE(NULLIF(btrim(NEW.venue),''),NEW.name);
    FOR a IN SELECT * FROM public.booking_work_actions x WHERE x.booking_id=NEW.id AND x.card_id IS NOT NULL LOOP
      SELECT * INTO c FROM public.ops_work_cards w WHERE w.id=a.card_id FOR UPDATE;
      IF FOUND AND c.status<>'done' THEN
        v_before:=public.ops_card_snapshot(c.id);
        v_title:=left(CASE a.automation_kind WHEN 'booking_confirmation' THEN 'Confirm new demo — ' ELSE 'Reconfirm demo in 1 hour — ' END||v_label||' · '||v_when,160);
        UPDATE public.ops_work_cards w SET title=v_title,
          instructions=left(format('Call %s to confirm the %s Host demo. Phone: %s. Email: %s. What they run: %s. Social: %s. The video call starts %s.',
            NEW.name,CASE a.automation_kind WHEN 'booking_confirmation' THEN 'newly booked' ELSE 'one-hour' END,
            COALESCE(NEW.phone_e164,'missing'),NEW.email,COALESCE(NEW.icp,'unknown'),NEW.social_url,v_when),4000),
          due_on=(a.due_at AT TIME ZONE COALESCE(v_team_zone,'America/New_York'))::date,
          sprint_id=public.ops_sprint_ensure(public.ops_today(NULL)),revision=w.revision+1,
          updated_by='system@usemingla.com',updated_via='system',updated_at=now() WHERE w.id=c.id;
        PERFORM public.ops_card_event(c.id,'system@usemingla.com','system','updated','The linked demo moved; its confirmation time moved with it.',v_before,public.ops_card_snapshot(c.id),c.revision,c.revision+1);
      END IF;
    END LOOP;
  END IF;
  PERFORM public.crm_4847_demo_steps_sync(NEW.id);     -- #4847
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.issue_4640_booking_changed() FROM PUBLIC,anon,authenticated;

-- Copied from 20281206024640_issue_4640_host_demo_conversion.sql (booking_reminder_claim);
-- #4847: each claimed reminder carries its words from its system automation
-- and a fresh one-use Confirm token (only its sha256 is kept).
CREATE OR REPLACE FUNCTION public.booking_reminder_claim(p_limit integer DEFAULT 30) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v jsonb := '[]'::jsonb; r record; v_flow jsonb; v_token text;
BEGIN
  FOR r IN
    WITH due AS (SELECT j.id FROM public.booking_reminder_jobs j JOIN public.book_call_leads b ON b.id=j.booking_id
      WHERE (j.state='pending' OR (j.state='claimed' AND j.claimed_at<now()-interval '10 minutes'))
        AND j.due_at<=now() AND j.due_at>now()-interval '12 minutes' AND b.status IN ('booked','moved') AND b.call_at>now()
      ORDER BY j.due_at,j.id LIMIT LEAST(GREATEST(COALESCE(p_limit,30),1),100) FOR UPDATE OF j SKIP LOCKED)
    UPDATE public.booking_reminder_jobs j SET state='claimed',claimed_at=now(),updated_at=now() FROM due WHERE j.id=due.id
    RETURNING j.id,j.kind,j.booking_id
  LOOP
    v_flow := public.automation_system_flow(CASE r.kind WHEN '24h' THEN 'booking_reminder_24h' WHEN '2h' THEN 'booking_reminder_2h' ELSE 'booking_reminder_15m' END);
    v_token := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
    UPDATE public.booking_reminder_jobs SET confirm_token_sha256 = encode(sha256(convert_to(v_token,'UTF8')),'hex') WHERE id = r.id;
    SELECT v || jsonb_build_array(jsonb_build_object('id',r.id,'kind',r.kind,'booking_id',b.id,'name',b.name,'email',b.email,
      'call_at',b.call_at,'booker_time_zone',b.booker_time_zone,'meet_url',b.meet_url,'venue',b.venue,'audience',b.audience,
      'subject',v_flow->'steps'->0->>'subject','lead',v_flow->'steps'->0->'doc'->0->>'text',
      'confirm_token',CASE WHEN b.host_confirmed_at IS NULL THEN v_token END))
      INTO v FROM public.book_call_leads b WHERE b.id = r.booking_id;
  END LOOP;
  UPDATE public.booking_reminder_jobs SET state='skipped',updated_at=now() WHERE state='pending' AND due_at<=now()-interval '12 minutes';
  RETURN (SELECT COALESCE(jsonb_agg(e ORDER BY (e->>'call_at')::timestamptz, e->>'id'),'[]'::jsonb) FROM jsonb_array_elements(v) e);
END $$;
REVOKE ALL ON FUNCTION public.booking_reminder_claim(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.booking_reminder_claim(integer) TO service_role;

-- #4847 S16.3: the booker pressed Confirm in a reminder email. The demo step
-- "Confirm the booking" ticks itself and the card's History says so.
CREATE FUNCTION public.booking_host_confirm(p_token text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_job public.booking_reminder_jobs; b public.book_call_leads; v_rec uuid; v_was timestamptz;
BEGIN
  IF p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' THEN RETURN jsonb_build_object('ok', false, 'reason', 'bad_token'); END IF;
  SELECT * INTO v_job FROM public.booking_reminder_jobs j WHERE j.confirm_token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'unknown'); END IF;
  SELECT * INTO b FROM public.book_call_leads k WHERE k.id = v_job.booking_id FOR UPDATE;
  IF b.status NOT IN ('booked','moved') OR b.call_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_upcoming');
  END IF;
  v_was := b.host_confirmed_at;
  IF v_was IS NULL THEN
    UPDATE public.book_call_leads SET host_confirmed_at = clock_timestamp() WHERE id = b.id;
    SELECT d.record_id INTO v_rec FROM public.crm_record_demos d WHERE d.booking_id = b.id;
    IF v_rec IS NOT NULL THEN
      INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
      VALUES (v_rec, 'note', NULL, 'system', 'They confirmed the demo from the reminder email.', clock_timestamp(), clock_timestamp());
    END IF;
    PERFORM public.crm_4847_demo_steps_sync(b.id);
  END IF;
  RETURN jsonb_build_object('ok', true, 'already', v_was IS NOT NULL, 'first_name', split_part(btrim(b.name), ' ', 1),
                            'call_at', b.call_at, 'time_zone', b.booker_time_zone);
END;
$$;
REVOKE ALL ON FUNCTION public.booking_host_confirm(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_host_confirm(text) TO service_role;

-- ---------------------------------------------------------------------------
-- 7. The outreach runner's step (a)
-- ---------------------------------------------------------------------------
-- Copied from 20290114074847_issue_4847_m10_alerts_next_up_history.sql;
-- #4847 M6: step 'automations' (E10 (a)) turns card events into runs.
CREATE OR REPLACE FUNCTION public.outreach_runner_step(p_step text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_on boolean; v_n integer;
BEGIN
  SELECT COALESCE((s.value->>'on')::boolean, false) INTO v_on FROM public.ops_settings s WHERE s.key = 'outreach_runner';
  IF NOT COALESCE(v_on, false) THEN
    RETURN jsonb_build_object('step', p_step, 'skipped', 'off');
  END IF;
  v_n := CASE p_step
           WHEN 'automations' THEN public.automation_4847_process_events(200)     -- #4847 M6
           WHEN 'unpark' THEN public.crm_4847_park_returns()
           WHEN 'a_leads' THEN public.crm_4847_a_lead_sweep()
           WHEN 'stale_answers' THEN public.crm_4847_stale_answers()
         END;
  IF v_n IS NULL THEN
    RAISE EXCEPTION 'invalid_step: The runner steps are automations, unpark, a_leads and stale_answers.' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('step', p_step, 'done', v_n);
END;
$$;

-- ---------------------------------------------------------------------------
-- 8. Card automation flows (the builder's server check)
-- ---------------------------------------------------------------------------
-- The #4452 step shapes (forms_validate_flow) plus, for a card: email From the
-- card's owner, a Nigeria and a US version (S23.11), the task step (S23.9), and
-- the card tokens. Branches on a card read the last email only.
CREATE FUNCTION public.automation_validate_flow(p_flow jsonb, p_pipeline text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE v_err jsonb := '[]'::jsonb; v_ids text[]; v_bad jsonb; v_tok text;
BEGIN
  IF jsonb_typeof(p_flow) IS DISTINCT FROM 'object' OR jsonb_typeof(p_flow->'steps') IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object('path', '', 'code', 'bad_flow')));
  END IF;
  v_ids := public.forms_flow_step_ids(p_flow->'steps');
  IF cardinality(v_ids) > 30 THEN v_err := v_err || jsonb_build_object('path', 'steps', 'code', 'too_many_steps'); END IF;
  IF (SELECT count(DISTINCT i) FROM unnest(v_ids) i) <> cardinality(v_ids)
     OR EXISTS (SELECT 1 FROM unnest(v_ids) i WHERE i IS NULL OR i !~ '^[a-z0-9_-]{2,40}$') THEN
    v_err := v_err || jsonb_build_object('path', 'steps', 'code', 'duplicate_id');
  END IF;
  FOR v_bad IN
    WITH RECURSIVE walk(s) AS (
      SELECT e FROM jsonb_array_elements(p_flow->'steps') e
      UNION ALL
      SELECT e FROM walk w, jsonb_array_elements(
        CASE WHEN jsonb_typeof(w.s) = 'object' AND w.s->>'type' = 'branch'
             THEN (CASE WHEN jsonb_typeof(w.s->'yes') = 'array' THEN w.s->'yes' ELSE '[]'::jsonb END)
               || (CASE WHEN jsonb_typeof(w.s->'no') = 'array' THEN w.s->'no' ELSE '[]'::jsonb END)
             ELSE '[]'::jsonb END) e
    )
    SELECT s FROM walk
     WHERE (jsonb_typeof(s) = 'object' AND CASE s->>'type'
         WHEN 'email' THEN public.forms_text_ok(s->'name', 1, 60) AND s->>'to' = 'person'
              AND COALESCE(s->>'from', '') IN ('creators','locals','hosts','seth','owner')
              AND COALESCE(s->>'reply_to', '') IN ('team','owner')
              AND public.forms_text_ok(s->'subject', 1, 80)
              AND jsonb_typeof(s->'doc') = 'array'
              AND EXISTS (SELECT 1 FROM jsonb_path_query(s->'doc', 'strict $.**') t
                           WHERE jsonb_typeof(t) = 'string' AND public.forms_clean_text(t #>> '{}', true) <> '')
              AND jsonb_typeof(s->'show_answers') = 'boolean'
              AND (NOT (s ? 'versions') OR (jsonb_typeof(s->'versions') = 'object'
                   AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(s->'versions') k WHERE k NOT IN ('ng','us'))))
              AND (NOT (s ? 'action_bar') OR s->>'action_bar' IN ('auto','host','creator','local','off'))
         WHEN 'team' THEN public.forms_text_ok(s->'name', 1, 60)
              AND COALESCE(s->>'to', '') IN ('creators_inbox','locals_inbox','hosts_inbox','owner','seth')
              AND jsonb_typeof(s->'include_answers') = 'boolean'
         WHEN 'wait' THEN jsonb_typeof(s->'n') = 'number' AND (s->>'n') ~ '^[0-9]+$' AND (s->>'n')::integer BETWEEN 1 AND 60
              AND COALESCE(s->>'unit', '') IN ('hours','days','weeks')
              AND jsonb_typeof(s->'at10') = 'boolean' AND jsonb_typeof(s->'skip_weekends') = 'boolean'
         WHEN 'task' THEN public.forms_text_ok(s->'name', 1, 60) AND public.forms_text_ok(s->'title', 1, 120)
              AND (NOT (s ? 'due_hours') OR ((s->>'due_hours') ~ '^[0-9]+$' AND (s->>'due_hours')::integer BETWEEN 0 AND 720))
              AND (NOT (s ? 'verb') OR s->>'verb' IN ('call','whatsapp','ask_again','open'))
         WHEN 'branch' THEN jsonb_typeof(s->'cond') = 'object'
              AND COALESCE(s->'cond'->>'on', '') IN ('opened_last','clicked_last')
              AND COALESCE(s->'cond'->>'op', '') IN ('is','is_not')
              AND jsonb_typeof(s->'yes') = 'array' AND jsonb_typeof(s->'no') = 'array'
         WHEN 'stage' THEN p_pipeline IS NOT NULL
              AND EXISTS (SELECT 1 FROM jsonb_array_elements(public.crm_pipeline_def(p_pipeline)->'stages') st WHERE st->>'id' = s->>'stage')
         ELSE false END) IS NOT TRUE
  LOOP
    v_err := v_err || jsonb_build_object('path', 'steps', 'code', 'bad_step:' || COALESCE(v_bad->>'id', '?'));
  END LOOP;
  WITH texts AS (SELECT j #>> '{}' AS s FROM jsonb_path_query(p_flow, 'strict $.**') j WHERE jsonb_typeof(j) = 'string'),
       used AS (SELECT DISTINCT m[1] AS t FROM texts, regexp_matches(texts.s, '\{([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)?)\}', 'g') m)
  SELECT min(u.t) INTO v_tok FROM used u
   WHERE u.t NOT IN ('first_name','name','card_name','city','owner_name','owner_first_name');
  IF v_tok IS NOT NULL THEN v_err := v_err || jsonb_build_object('path', 'steps', 'code', 'unknown_token:' || v_tok); END IF;
  RETURN jsonb_build_object('ok', jsonb_array_length(v_err) = 0, 'errors', v_err);
END;
$$;
REVOKE ALL ON FUNCTION public.automation_validate_flow(jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.automation_validate_flow(jsonb, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9. Admin RPCs (Automations page, P5; reasons on every edit, Q15)
-- ---------------------------------------------------------------------------
-- Who may read and edit automations: everyone with the Hosts and Creators
-- area (crm_ctx); edits need a person and a reason.
CREATE FUNCTION public.automation_get(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; a public.automations;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO a FROM public.automations x WHERE x.id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'automation_not_found: That automation does not exist.' USING ERRCODE = 'P0002'; END IF;
  RETURN jsonb_build_object(
    'id', a.id, 'name', a.name, 'origin', a.origin, 'status', a.status, 'enabled', a.enabled,
    'system_key', a.system_key, 'can_switch_off', a.system_key IS NULL, 'form_id', a.form_id,
    'trigger', a.trigger, 'filters', a.filters, 'stops', a.stops, 'draft', a.draft, 'draft_rev', a.draft_rev,
    'live_version', a.live_version, 'live', public.automation_4847_live_flow(a.id),
    'versions', COALESCE((SELECT jsonb_agg(jsonb_build_object('version', fv.version, 'reason', fv.reason, 'at', fv.published_at) ORDER BY fv.version DESC)
                            FROM public.form_automation_versions fv WHERE fv.automation_id = a.id), '[]'::jsonb),
    -- S23.10: sent, opened and clicked per step (the last 30 days, test runs left out).
    'steps', COALESCE((SELECT jsonb_object_agg(x.step_id, jsonb_build_object('sent', x.sent, 'opened', x.opened, 'clicked', x.clicked,
                                                                             'held', x.held, 'waiting', x.waiting))
               FROM (SELECT s.step_id, count(*) FILTER (WHERE s.status = 'sent') sent,
                            count(*) FILTER (WHERE s.opened_at IS NOT NULL) opened,
                            count(*) FILTER (WHERE s.clicked_at IS NOT NULL) clicked,
                            count(*) FILTER (WHERE s.status = 'held') held,
                            count(*) FILTER (WHERE s.status = 'scheduled') waiting
                       FROM public.form_automation_sends s JOIN public.form_automation_runs r ON r.id = s.run_id
                      WHERE r.automation_id = a.id AND r.test_recipient IS NULL AND s.created_at > now() - interval '30 days'
                      GROUP BY s.step_id) x), '{}'::jsonb),
    'in_it_now', (SELECT count(*) FROM public.form_automation_runs r WHERE r.automation_id = a.id AND r.status = 'active'),
    'reminders', CASE WHEN a.system_key LIKE 'booking_reminder_%' THEN (
       SELECT jsonb_build_object('sent', count(*) FILTER (WHERE j.state = 'sent'), 'waiting', count(*) FILTER (WHERE j.state = 'pending'),
                                 'skipped', count(*) FILTER (WHERE j.state = 'skipped'), 'cancelled', count(*) FILTER (WHERE j.state = 'cancelled'))
         FROM public.booking_reminder_jobs j
        WHERE j.kind = CASE a.system_key WHEN 'booking_reminder_24h' THEN '24h' WHEN 'booking_reminder_2h' THEN '2h' ELSE '15m' END
          AND j.created_at > now() - interval '30 days') END);
END;
$$;
REVOKE ALL ON FUNCTION public.automation_get(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.automation_get(uuid) TO authenticated, service_role;

-- Q27: a system automation's words and timing change with a reason, as a new
-- version; it can never be switched off. Cards already waiting move with it.
CREATE FUNCTION public.automation_system_save(p_key text, p_words jsonb, p_timing jsonb, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; a public.automations; v_reason text; v_flow jsonb; v_step jsonb; v_ver integer; k text; v_min integer; v_max integer; v_kind text;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  SELECT * INTO a FROM public.automations x WHERE x.system_key = p_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'automation_not_found: That system automation does not exist.' USING ERRCODE = 'P0002'; END IF;
  v_flow := public.automation_4847_live_flow(a.id);
  v_step := v_flow->'steps'->0;
  -- Words: an email's subject and its line; a step's title.
  FOR k IN SELECT jsonb_object_keys(COALESCE(p_words, '{}'::jsonb)) LOOP
    IF v_step->>'type' = 'email' AND k = 'subject' AND public.forms_text_ok(p_words->'subject', 1, 80) THEN
      v_step := jsonb_set(v_step, '{subject}', to_jsonb(btrim(p_words->>'subject')));
    ELSIF v_step->>'type' = 'email' AND k = 'lead' AND public.forms_text_ok(p_words->'lead', 1, 400) THEN
      v_step := jsonb_set(v_step, '{doc}', jsonb_build_array(jsonb_build_object('type', 'paragraph', 'text', btrim(p_words->>'lead'))));
    ELSIF v_step->>'type' = 'task' AND k = 'title' AND public.forms_text_ok(p_words->'title', 1, 120) THEN
      v_step := jsonb_set(jsonb_set(v_step, '{title}', to_jsonb(btrim(p_words->>'title'))), '{name}', to_jsonb(left(btrim(p_words->>'title'), 60)));
    ELSE
      RAISE EXCEPTION 'system_words_only: You can change the subject and line of a reminder, or the title of a demo step, and their timing.'
        USING ERRCODE = '22023', DETAIL = k;
    END IF;
  END LOOP;
  -- Timing, inside sane bounds.
  FOR k IN SELECT jsonb_object_keys(COALESCE(p_timing, '{}'::jsonb)) LOOP
    IF NOT (v_flow->'timing' ? k) THEN
      RAISE EXCEPTION 'system_timing_only: That timing is not one this automation has.' USING ERRCODE = '22023', DETAIL = k;
    END IF;
    v_min := CASE k WHEN 'minutes_after' THEN 0 ELSE 5 END;
    v_max := CASE k WHEN 'minutes_after' THEN 1440 ELSE 10080 END;
    IF (p_timing->>k) !~ '^[0-9]+$' OR (p_timing->>k)::integer NOT BETWEEN v_min AND v_max THEN
      RAISE EXCEPTION '%', format('bad_timing: Pick between %s and %s minutes.', v_min, v_max) USING ERRCODE = '22023';
    END IF;
    v_flow := jsonb_set(v_flow, ARRAY['timing', k], to_jsonb((p_timing->>k)::integer));
  END LOOP;
  v_flow := jsonb_set(v_flow, '{steps,0}', v_step);
  SELECT COALESCE(max(fv.version), 0) + 1 INTO v_ver FROM public.form_automation_versions fv WHERE fv.automation_id = a.id;
  INSERT INTO public.form_automation_versions (form_id, version, flow, stops, published_by, automation_id, reason)
  VALUES (NULL, v_ver, v_flow, a.stops, auth.uid(), a.id, v_reason);
  UPDATE public.automations SET draft = v_flow, draft_rev = draft_rev + 1, live_version = v_ver, updated_by = auth.uid(), updated_at = now()
   WHERE id = a.id;
  -- Waiting reminders and demo steps follow the new timing.
  v_kind := CASE p_key WHEN 'booking_reminder_24h' THEN '24h' WHEN 'booking_reminder_2h' THEN '2h' WHEN 'booking_reminder_15m' THEN '15m' END;
  IF v_kind IS NOT NULL THEN
    UPDATE public.booking_reminder_jobs j SET due_at = public.booking_4847_reminder_due(j.kind, b.call_at), updated_at = now()
      FROM public.book_call_leads b
     WHERE b.id = j.booking_id AND j.kind = v_kind AND j.state = 'pending'
       AND public.booking_4847_reminder_due(j.kind, b.call_at) > now();
  ELSE
    PERFORM public.crm_4847_demo_steps_sync(b.id) FROM public.book_call_leads b
     WHERE b.call_at > now() AND b.status IN ('booked','moved')
       AND EXISTS (SELECT 1 FROM public.crm_record_demos d WHERE d.booking_id = b.id);
  END IF;
  PERFORM public.crm_4847_audit(v.actor_email, 'automation.system_save', 'automation', a.id::text,
    jsonb_build_object('system_key', p_key, 'version', v_ver, 'words', p_words, 'timing', p_timing), v_reason);
  RETURN jsonb_build_object('version', v_ver, 'flow', v_flow);
END;
$$;
REVOKE ALL ON FUNCTION public.automation_system_save(text, jsonb, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.automation_system_save(text, jsonb, jsonb, text) TO authenticated, service_role;

-- A card automation (Pipeline or Grading): make or change its draft.
CREATE FUNCTION public.automation_save(p_id uuid, p_name text, p_origin text, p_trigger jsonb, p_filters jsonb, p_flow jsonb,
                                       p_stops jsonb, p_expected_rev integer, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; a public.automations; v_reason text; v_check jsonb; v_stops jsonb; v_pipe text := p_trigger->>'pipeline'; v_id uuid;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  IF COALESCE(p_trigger->>'kind', '') NOT IN ('stage_entered','grade_set','call_outcome')
     OR (p_trigger->>'kind' = 'stage_entered' AND (v_pipe NOT IN ('hosts','creators')
         OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.crm_pipeline_def(v_pipe)->'stages') st WHERE st->>'id' = p_trigger->>'stage')))
     OR (p_trigger->>'kind' = 'grade_set' AND COALESCE(p_trigger->>'grade', '') NOT IN ('A','B','C'))
     OR (p_trigger->>'kind' = 'call_outcome' AND COALESCE(p_trigger->>'outcome', '') NOT IN
         ('no_answer','call_back','spoke_follow_up','wrong_number','not_interested','demo_booked')) THEN
    RAISE EXCEPTION 'bad_trigger: Pick what starts it: a stage, a grade or a call outcome.' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(p_origin, 'pipeline') NOT IN ('pipeline','grading') THEN
    RAISE EXCEPTION 'bad_origin: Form automations are edited in the form; system ones only change words and timing.' USING ERRCODE = '22023';
  END IF;
  v_check := public.automation_validate_flow(p_flow, v_pipe);
  IF NOT (v_check->>'ok')::boolean THEN
    RAISE EXCEPTION 'invalid_flow' USING ERRCODE = '22023', DETAIL = (v_check->'errors')::text;
  END IF;
  v_stops := jsonb_build_object('booked', COALESCE(p_stops->'booked' <> 'false'::jsonb, true),
                                'replied', COALESCE(p_stops->'replied' <> 'false'::jsonb, true), 'unsub', true,
                                'stage', COALESCE(p_stops->'stage' <> 'false'::jsonb, true));
  IF p_id IS NULL THEN
    INSERT INTO public.automations (form_id, enabled, draft, draft_rev, updated_by, name, origin, trigger, filters, stops)
    VALUES (NULL, false, p_flow, 1, auth.uid(), btrim(p_name), COALESCE(p_origin, 'pipeline'), p_trigger, COALESCE(p_filters, '{}'::jsonb), v_stops)
    RETURNING id INTO v_id;
  ELSE
    SELECT * INTO a FROM public.automations x WHERE x.id = p_id FOR UPDATE;
    IF NOT FOUND OR a.origin NOT IN ('pipeline','grading') THEN
      RAISE EXCEPTION 'automation_not_found: That automation is not a pipeline or grading automation.' USING ERRCODE = 'P0002';
    END IF;
    IF a.draft_rev <> p_expected_rev THEN RAISE EXCEPTION 'automation_draft_conflict' USING ERRCODE = 'PT409'; END IF;
    UPDATE public.automations SET name = btrim(p_name), origin = COALESCE(p_origin, a.origin), trigger = p_trigger,
           filters = COALESCE(p_filters, '{}'::jsonb), draft = p_flow, stops = v_stops, draft_rev = draft_rev + 1,
           updated_by = auth.uid(), updated_at = now()
     WHERE id = p_id;
    v_id := p_id;
  END IF;
  PERFORM public.crm_4847_audit(v.actor_email, 'automation.save', 'automation', v_id::text,
    jsonb_build_object('name', p_name, 'trigger', p_trigger), v_reason);
  RETURN jsonb_build_object('id', v_id, 'draft_rev', (SELECT draft_rev FROM public.automations WHERE id = v_id));
END;
$$;
REVOKE ALL ON FUNCTION public.automation_save(uuid, text, text, jsonb, jsonb, jsonb, jsonb, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.automation_save(uuid, text, text, jsonb, jsonb, jsonb, jsonb, integer, text) TO authenticated, service_role;

-- Saving makes a version: cards already in it keep what they were sent and get
-- new steps from their next step (S23.12, today's rule).
CREATE FUNCTION public.automation_publish(p_id uuid, p_expected_rev integer, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; a public.automations; v_reason text; v_check jsonb; v_ver integer;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  SELECT * INTO a FROM public.automations x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND OR a.origin NOT IN ('pipeline','grading') THEN
    RAISE EXCEPTION 'automation_not_found: That automation is not a pipeline or grading automation.' USING ERRCODE = 'P0002';
  END IF;
  IF a.draft_rev <> p_expected_rev THEN RAISE EXCEPTION 'automation_draft_conflict' USING ERRCODE = 'PT409'; END IF;
  v_check := public.automation_validate_flow(a.draft, a.trigger->>'pipeline');
  IF NOT (v_check->>'ok')::boolean THEN
    RAISE EXCEPTION 'invalid_flow' USING ERRCODE = '22023', DETAIL = (v_check->'errors')::text;
  END IF;
  SELECT COALESCE(max(fv.version), 0) + 1 INTO v_ver FROM public.form_automation_versions fv WHERE fv.automation_id = a.id;
  INSERT INTO public.form_automation_versions (form_id, version, flow, stops, published_by, automation_id, reason)
  VALUES (NULL, v_ver, a.draft, a.stops, auth.uid(), a.id, v_reason);
  UPDATE public.automations SET live_version = v_ver, updated_by = auth.uid(), updated_at = now() WHERE id = a.id;
  PERFORM public.crm_4847_audit(v.actor_email, 'automation.publish', 'automation', a.id::text, jsonb_build_object('version', v_ver), v_reason);
  RETURN jsonb_build_object('version', v_ver,
    'active_runs', (SELECT count(*) FROM public.form_automation_runs r WHERE r.automation_id = a.id AND r.status = 'active'));
END;
$$;
REVOKE ALL ON FUNCTION public.automation_publish(uuid, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.automation_publish(uuid, integer, text) TO authenticated, service_role;

-- On or off, with a reason. A system automation is refused (Q27); the
-- database refuses it too (automations_system_always_on).
CREATE FUNCTION public.automation_set_on(p_id uuid, p_on boolean, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; a public.automations; v_reason text;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  SELECT * INTO a FROM public.automations x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'automation_not_found: That automation does not exist.' USING ERRCODE = 'P0002'; END IF;
  IF a.system_key IS NOT NULL THEN
    RAISE EXCEPTION 'system_always_on: Booking reminders and demo steps cannot be switched off. Change their words or timing instead.'
      USING ERRCODE = '22023';
  END IF;
  IF p_on AND a.live_version IS NULL THEN
    RAISE EXCEPTION 'publish_automation_first: Save a version first, then switch it on.' USING ERRCODE = '22023';
  END IF;
  IF p_on AND a.form_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.forms f WHERE f.id = a.form_id AND f.status = 'archived') THEN
    RAISE EXCEPTION 'form_archived' USING ERRCODE = '22023';
  END IF;
  UPDATE public.automations SET enabled = p_on, updated_by = auth.uid(), updated_at = now() WHERE id = a.id;
  PERFORM public.crm_4847_audit(v.actor_email, CASE WHEN p_on THEN 'automation.on' ELSE 'automation.off' END, 'automation', a.id::text,
    jsonb_build_object('name', a.name), v_reason);
  RETURN jsonb_build_object('id', a.id, 'enabled', p_on, 'status', (SELECT status FROM public.automations WHERE id = a.id));
END;
$$;
REVOKE ALL ON FUNCTION public.automation_set_on(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.automation_set_on(uuid, boolean, text) TO authenticated, service_role;

-- S23.13, S23.14: every send with the card and, for a skip, stop or hold, why
-- in plain words. Booking reminders are listed with the system automations.
CREATE FUNCTION public.automation_sends(p_automation uuid DEFAULT NULL, p_record uuid DEFAULT NULL, p_limit integer DEFAULT 50)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_lim integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200); v_key text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT a.system_key INTO v_key FROM public.automations a WHERE a.id = p_automation;
  RETURN COALESCE((SELECT jsonb_agg(x.row ORDER BY x.at DESC) FROM (
    SELECT COALESCE(s.sent_at, s.due_at) AS at, jsonb_strip_nulls(jsonb_build_object(
             'id', s.id, 'kind', 'automation', 'automation_id', r.automation_id, 'automation', a.name, 'step_id', s.step_id,
             'record_id', COALESCE(r.record_id, fs.crm_record_id),
             'card', (SELECT c.name FROM public.crm_records c WHERE c.id = COALESCE(r.record_id, fs.crm_record_id)),
             'status', s.status, 'due_at', s.due_at, 'sent_at', s.sent_at, 'opened', s.opened_at IS NOT NULL,
             'clicked', s.clicked_at IS NOT NULL, 'has_copy', s.rendered_html IS NOT NULL, 'subject', s.rendered_subject,
             'why', CASE
                      WHEN s.status = 'held' THEN s.held_reason
                      WHEN s.skip_reason = 'no_consent' THEN 'No consent to marketing emails.'
                      WHEN s.skip_reason IN ('unsubscribed','suppressed') THEN 'They unsubscribed or the address bounced.'
                      WHEN s.skip_reason = 'replied' THEN 'They replied' || COALESCE(' (logged by ' || public.ops_name(s.skip_by) || ')', '') || '.'
                      WHEN s.skip_reason = 'booked' THEN 'They booked a call.'
                      WHEN s.skip_reason = 'stage_moved' THEN 'The card moved stage.'
                      WHEN s.skip_reason = 'lost' THEN 'The card was marked Lost.'
                      WHEN s.skip_reason IN ('staff_stopped','person_skipped') THEN 'Paused or stopped by ' || COALESCE(public.ops_name(s.skip_by), 'a person') || '.'
                      WHEN s.skip_reason = 'step_removed' THEN 'The step was taken out of the automation.'
                      WHEN s.skip_reason = 'automation_paused' THEN 'The automation was off when it was due.'
                      WHEN s.skip_reason = 'form_archived' THEN 'The form was archived.'
                      WHEN s.status = 'failed' THEN 'Sending failed: ' || COALESCE(s.last_error, 'unknown') || '.'
                    END)) AS row
      FROM public.form_automation_sends s
      JOIN public.form_automation_runs r ON r.id = s.run_id
      JOIN public.automations a ON a.id = r.automation_id
      LEFT JOIN public.form_submissions fs ON fs.id = r.submission_id
     WHERE r.test_recipient IS NULL
       AND (p_automation IS NULL OR r.automation_id = p_automation)
       AND (p_record IS NULL OR r.record_id = p_record OR fs.crm_record_id = p_record)
    UNION ALL
    SELECT COALESCE(j.sent_at, j.due_at), jsonb_strip_nulls(jsonb_build_object(
             'id', j.id, 'kind', 'booking_reminder', 'automation', 'Booking reminder: ' || j.kind, 'step_id', j.kind,
             'record_id', d.record_id, 'card', COALESCE((SELECT c.name FROM public.crm_records c WHERE c.id = d.record_id), b.name),
             'status', CASE j.state WHEN 'pending' THEN 'scheduled' WHEN 'claimed' THEN 'sending' ELSE j.state END,
             'due_at', j.due_at, 'sent_at', j.sent_at,
             'why', CASE j.state WHEN 'cancelled' THEN 'The call was cancelled.' WHEN 'skipped' THEN 'It was too late to send when it came due.' END))
      FROM public.booking_reminder_jobs j
      JOIN public.book_call_leads b ON b.id = j.booking_id
      LEFT JOIN public.crm_record_demos d ON d.booking_id = j.booking_id
     WHERE (p_automation IS NULL OR v_key = CASE j.kind WHEN '24h' THEN 'booking_reminder_24h' WHEN '2h' THEN 'booking_reminder_2h' ELSE 'booking_reminder_15m' END)
       AND (p_record IS NULL OR d.record_id = p_record)
    ORDER BY 1 DESC LIMIT v_lim) x), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.automation_sends(uuid, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.automation_sends(uuid, uuid, integer) TO authenticated, service_role;

-- S25.8 View email: the stored copy, exactly as it went.
CREATE FUNCTION public.automation_send_view(p_send uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; s public.form_automation_sends;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO s FROM public.form_automation_sends x WHERE x.id = p_send;
  IF NOT FOUND THEN RAISE EXCEPTION 'send_not_found: That email does not exist.' USING ERRCODE = 'P0002'; END IF;
  RETURN jsonb_build_object('id', s.id, 'status', s.status, 'subject', s.rendered_subject, 'html', s.rendered_html,
                            'sent_at', s.sent_at, 'held_reason', s.held_reason,
                            'stored', s.rendered_html IS NOT NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.automation_send_view(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.automation_send_view(uuid) TO authenticated, service_role;

-- After the field is filled: send the held email now (it is checked again).
CREATE FUNCTION public.automation_send_release(p_send uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; s public.form_automation_sends; r public.form_automation_runs;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  SELECT * INTO s FROM public.form_automation_sends x WHERE x.id = p_send FOR UPDATE;
  IF NOT FOUND OR s.status <> 'held' THEN RAISE EXCEPTION 'not_held: That email is not waiting for a field.' USING ERRCODE = '22023'; END IF;
  UPDATE public.form_automation_sends SET status = 'scheduled', held_reason = NULL, due_at = now(), attempts = 0 WHERE id = p_send;
  UPDATE public.crm_alerts a SET cleared_at = clock_timestamp(), cleared_by = v.actor_email, clear_reason = left(v_reason, 300)
   WHERE a.dedupe_key = 'hold:' || p_send AND a.cleared_at IS NULL;
  SELECT * INTO r FROM public.form_automation_runs x WHERE x.id = s.run_id;
  PERFORM public.crm_4847_audit(v.actor_email, 'automation.send_release', 'automation', r.automation_id::text,
    jsonb_build_object('send_id', p_send, 'record_id', r.record_id), v_reason);
  RETURN jsonb_build_object('id', p_send, 'status', 'scheduled');
END;
$$;
REVOKE ALL ON FUNCTION public.automation_send_release(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.automation_send_release(uuid, text) TO authenticated, service_role;

-- S25: the preview is filled exactly as the sender fills it (the same gate
-- payload, read without sending), from a picked card or the Harmattan Club
-- sample card (labelled Sample). forms-admin renders it with the sender's renderer.
CREATE FUNCTION public.automation_preview_context(p_automation uuid, p_step text, p_record uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; a public.automations; v_flow jsonb; v_step jsonb; v_card jsonb; v_pipe text; v_sample boolean := p_record IS NULL;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO a FROM public.automations x WHERE x.id = p_automation;
  IF NOT FOUND THEN RAISE EXCEPTION 'automation_not_found: That automation does not exist.' USING ERRCODE = 'P0002'; END IF;
  v_flow := COALESCE(a.draft, public.automation_4847_live_flow(a.id));
  v_step := public.forms_flow_find(v_flow->'steps', p_step);
  IF v_step IS NULL OR v_step->>'type' NOT IN ('email','team') THEN
    RAISE EXCEPTION 'step_not_found: Pick an email step.' USING ERRCODE = '22023';
  END IF;
  v_pipe := COALESCE(a.trigger->>'pipeline', 'hosts');
  IF v_sample THEN
    v_card := jsonb_build_object('id', NULL, 'name', 'Harmattan Club', 'contact', 'Tunde Bello', 'pipeline', v_pipe,
                                 'label', CASE v_pipe WHEN 'creators' THEN 'creator' ELSE 'host' END,
                                 'email', 'sample@harmattan.example', 'city', 'Lagos', 'country', 'NG', 'zone', 'Africa/Lagos',
                                 'icp', NULL, 'grade', 'A', 'stage', a.trigger->>'stage', 'parked', false,
                                 'owner_email', v.actor_email, 'owner_name', public.ops_name(v.actor_email));
  ELSE
    v_card := public.automation_4847_card(p_record, v_pipe) - 'paused_until' - 'consent';
    IF v_card IS NULL THEN RAISE EXCEPTION 'record_not_found: That card does not exist.' USING ERRCODE = 'P0002'; END IF;
  END IF;
  RETURN jsonb_build_object(
    'action', 'send', 'send_id', '00000000-0000-4000-8000-000000000000', 'run_id', 'preview', 'attempts', 1,
    'email_kind', COALESCE(public.forms_flow_kinds(v_flow)->>p_step, 'confirmation'),
    'step', v_step, 'to', v_card->>'email', 'is_test', false, 'sample', v_sample,
    'person', jsonb_build_object('email', v_card->>'email', 'name', v_card->>'contact', 'answers', '{}'::jsonb, 'page', '',
                                 'spot', NULL, 'utm_source', NULL, 'utm_campaign', NULL, 'label', v_card->>'label',
                                 'ads_allowed', false, 'click_source', NULL, 'time_zone', COALESCE(v_card->>'zone', 'UTC')),
    'form', jsonb_build_object('id', NULL, 'key', 'auto-' || left(a.id::text, 8), 'name', COALESCE(a.name, 'Automation'),
                               'audience', v_card->>'label', 'fields', '[]'::jsonb, 'icp', v_card->>'icp'),
    'automation', jsonb_build_object('id', a.id, 'name', a.name, 'origin', a.origin),
    'card', v_card);
END;
$$;
REVOKE ALL ON FUNCTION public.automation_preview_context(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.automation_preview_context(uuid, text, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 10. Every other function that read form_automations, copied from its latest
--     definition (20280712024452_issue_4452_automations.sql, 20280725004452_issue_4452_flow_validator.sql,
--     20280714004452_issue_4452_tool_followups.sql); #4847 M6: it reads automations. Nothing else changed.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admin_form_archive(p_form_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NOT public.forms_can_edit() THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  UPDATE public.forms SET status = 'archived', archived_at = now(), updated_by = auth.uid(), updated_at = now()
   WHERE id = p_form_id AND status <> 'archived';
  IF NOT FOUND AND NOT EXISTS (SELECT 1 FROM public.forms WHERE id = p_form_id) THEN
    RAISE EXCEPTION 'form_not_found' USING ERRCODE = 'P0002';
  END IF;
  -- Its own page closes (the slug stays reserved in history).
  UPDATE public.form_page_slugs SET is_current = false, retired_at = now() WHERE form_id = p_form_id AND is_current;
  -- Its automation pauses (M3; nothing new enters, scheduled sends wait).
  IF to_regclass('public.automations') IS NOT NULL THEN
    UPDATE public.automations SET enabled = false, updated_by = auth.uid(), updated_at = now() WHERE form_id = p_form_id;
  END IF;
  RETURN jsonb_build_object('status', 'archived');
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_form_publish(p_form_id uuid, p_expected_rev integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_f public.forms;
  v_check jsonb;
  v_failed jsonb := '[]'::jsonb;
  v_version integer;
  v_vid uuid;
  v_slug text;
  v_flow jsonb;
  v_has_follow boolean := false;
BEGIN
  IF NOT public.forms_can_edit() THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_f FROM public.forms WHERE id = p_form_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'form_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_f.status = 'archived' THEN RAISE EXCEPTION 'form_archived' USING ERRCODE = '22023'; END IF;
  IF v_f.draft_rev <> p_expected_rev THEN RAISE EXCEPTION 'form_draft_conflict' USING ERRCODE = 'PT409'; END IF;

  v_check := public.forms_validate_definition(v_f.draft);
  IF NOT (v_check->>'ok')::boolean THEN v_failed := v_failed || (v_check->'errors'); END IF;
  IF NOT public.forms_locked_ok(v_f.template, v_f.draft) THEN
    v_failed := v_failed || jsonb_build_object('path', 'fields', 'code', 'locked_field');
  END IF;
  -- The five design checks.
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_f.draft->'fields') f
                  WHERE f->>'type' = 'email' AND f->'required' = 'true'::jsonb) THEN
    v_failed := v_failed || jsonb_build_object('path', 'check', 'code', 'email_required');
  END IF;
  IF to_regclass('public.automations') IS NOT NULL THEN
    SELECT a.draft INTO v_flow FROM public.automations a WHERE a.form_id = p_form_id;
    v_has_follow := v_flow IS NOT NULL AND public.forms_flow_has_follow_up(v_flow);
  END IF;
  IF v_has_follow AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_f.draft->'fields') f WHERE f->>'type' = 'consent') THEN
    v_failed := v_failed || jsonb_build_object('path', 'check', 'code', 'consent_for_follow_ups');   -- R-4
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_f.draft->'fields') f WHERE f->>'type' = 'consent' AND f->'required' = 'true'::jsonb) THEN
    v_failed := v_failed || jsonb_build_object('path', 'check', 'code', 'consent_optional');
  END IF;
  IF COALESCE(v_f.draft->>'audience', '') NOT IN ('host','creator','local') THEN
    v_failed := v_failed || jsonb_build_object('path', 'check', 'code', 'lead_label_set');
  END IF;
  -- #4452 B22: "You sent yourself a test" only binds a flow that sends the person an email.
  IF v_f.tested_at IS NULL AND v_flow IS NOT NULL AND EXISTS (
       SELECT 1 FROM jsonb_each_text(public.forms_flow_kinds(v_flow)) k WHERE k.value IN ('confirmation', 'follow_up')) THEN
    v_failed := v_failed || jsonb_build_object('path', 'check', 'code', 'tested');
  END IF;
  IF jsonb_array_length(v_failed) > 0 THEN
    RAISE EXCEPTION 'publish_check_failed' USING ERRCODE = '22023', DETAIL = v_failed::text;
  END IF;

  SELECT COALESCE(max(version), 0) + 1 INTO v_version FROM public.form_versions WHERE form_id = p_form_id;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by)
  VALUES (p_form_id, v_version, v_f.draft, encode(sha256(convert_to(v_f.draft::text, 'UTF8')), 'hex'), auth.uid())
  RETURNING id INTO v_vid;
  UPDATE public.forms SET status = 'live', live_version_id = v_vid, updated_by = auth.uid(), updated_at = now()
   WHERE id = p_form_id;

  v_slug := CASE WHEN v_f.draft->'own_page'->'on' = 'true'::jsonb THEN v_f.draft->'own_page'->>'slug' END;
  IF v_slug IS NULL THEN
    UPDATE public.form_page_slugs SET is_current = false, retired_at = now() WHERE form_id = p_form_id AND is_current;
  ELSIF NOT EXISTS (SELECT 1 FROM public.form_page_slugs WHERE slug = v_slug AND form_id = p_form_id AND is_current) THEN
    IF EXISTS (SELECT 1 FROM public.form_page_slugs WHERE slug = v_slug AND form_id <> p_form_id) THEN
      RAISE EXCEPTION 'slug_taken' USING ERRCODE = '22023';
    END IF;
    UPDATE public.form_page_slugs SET is_current = false, retired_at = now() WHERE form_id = p_form_id AND is_current;
    INSERT INTO public.form_page_slugs (slug, form_id) VALUES (v_slug, p_form_id)
    ON CONFLICT (slug) DO UPDATE SET is_current = true, retired_at = NULL
      WHERE public.form_page_slugs.form_id = EXCLUDED.form_id;
  END IF;
  RETURN jsonb_build_object('version', v_version, 'slug', v_slug);
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_automation_get(p_form_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_a public.automations;
BEGIN
  IF NOT public.forms_can_view() THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_a FROM public.automations WHERE form_id = p_form_id;
  RETURN jsonb_build_object(
    'draft', COALESCE(v_a.draft, '{"v":1,"steps":[]}'::jsonb),
    'draft_rev', COALESCE(v_a.draft_rev, 0),
    'enabled', COALESCE(v_a.enabled, false),
    'stops', COALESCE(v_a.stops, '{"booked":true,"replied":true,"unsub":true,"stage":true}'::jsonb),
    'live_version', v_a.live_version,
    'kinds', public.forms_flow_kinds(COALESCE(v_a.draft, '{"v":1,"steps":[]}'::jsonb)),
    'steps', COALESCE((SELECT jsonb_object_agg(x.step_id, jsonb_build_object('sent', x.sent, 'opened', x.opened, 'clicked', x.clicked))
               FROM (SELECT s.step_id, count(*) FILTER (WHERE s.status = 'sent') sent,
                            count(*) FILTER (WHERE s.opened_at IS NOT NULL) opened,
                            count(*) FILTER (WHERE s.clicked_at IS NOT NULL) clicked
                       FROM public.form_automation_sends s JOIN public.form_automation_runs r ON r.id = s.run_id
                       JOIN public.form_submissions sub ON sub.id = r.submission_id
                      WHERE r.form_id = p_form_id AND s.created_at > now() - interval '30 days' AND NOT sub.is_test
                      GROUP BY s.step_id) x), '{}'::jsonb),
    'kpis', (SELECT jsonb_build_object(
               'in_flow', count(*) FILTER (WHERE r.status = 'active'),
               'sent', (SELECT count(*) FROM public.form_automation_sends s JOIN public.form_automation_runs r2 ON r2.id = s.run_id
                         WHERE r2.form_id = p_form_id AND s.status = 'sent' AND s.sent_at > now() - interval '30 days'),
               'opened_pct', (SELECT CASE WHEN count(*) FILTER (WHERE s.status = 'sent') = 0 THEN NULL
                                 ELSE round(100.0 * count(*) FILTER (WHERE s.opened_at IS NOT NULL) / count(*) FILTER (WHERE s.status = 'sent')) END
                                FROM public.form_automation_sends s JOIN public.form_automation_runs r2 ON r2.id = s.run_id
                               WHERE r2.form_id = p_form_id AND s.email_kind <> 'team_alert' AND s.created_at > now() - interval '30 days'),
               'stopped_booked', count(*) FILTER (WHERE r.stop_reason = 'booked'))
             FROM public.form_automation_runs r JOIN public.form_submissions sub ON sub.id = r.submission_id
            WHERE r.form_id = p_form_id AND r.started_at > now() - interval '30 days' AND NOT sub.is_test),
    'can_edit', public.forms_can_edit());
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_automation_publish(p_form_id uuid, p_expected_rev integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_a public.automations;
  v_f public.forms;
  v_live jsonb;
  v_check jsonb;
  v_ver integer;
BEGIN
  IF NOT public.forms_can_edit() THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_a FROM public.automations WHERE form_id = p_form_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'no_automation' USING ERRCODE = '22023'; END IF;
  IF v_a.draft_rev <> p_expected_rev THEN RAISE EXCEPTION 'automation_draft_conflict' USING ERRCODE = 'PT409'; END IF;
  SELECT * INTO v_f FROM public.forms WHERE id = p_form_id;
  -- F-3: re-checked against the live form.
  SELECT v.definition INTO v_live FROM public.form_versions v WHERE v.id = v_f.live_version_id;
  v_check := public.forms_validate_flow(v_a.draft, COALESCE(v_live, v_f.draft),
               COALESCE(COALESCE(v_live, v_f.draft)->'routing'->'card'->'on' = 'true'::jsonb, false));
  IF NOT (v_check->>'ok')::boolean THEN
    RAISE EXCEPTION 'invalid_flow' USING ERRCODE = '22023', DETAIL = (v_check->'errors')::text;
  END IF;
  SELECT COALESCE(max(version), 0) + 1 INTO v_ver FROM public.form_automation_versions WHERE form_id = p_form_id;
  INSERT INTO public.form_automation_versions (form_id, version, flow, stops, published_by)
  VALUES (p_form_id, v_ver, v_a.draft, v_a.stops, auth.uid());
  UPDATE public.automations SET live_version = v_ver, updated_by = auth.uid(), updated_at = now() WHERE form_id = p_form_id;
  RETURN jsonb_build_object('version', v_ver,
    'active_runs', (SELECT count(*) FROM public.form_automation_runs WHERE form_id = p_form_id AND status = 'active'));
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_automation_set_enabled(p_form_id uuid, p_enabled boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NOT public.forms_can_edit() THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  IF p_enabled AND NOT EXISTS (SELECT 1 FROM public.automations WHERE form_id = p_form_id AND live_version IS NOT NULL) THEN
    RAISE EXCEPTION 'publish_automation_first' USING ERRCODE = '22023';
  END IF;
  IF p_enabled AND EXISTS (SELECT 1 FROM public.forms WHERE id = p_form_id AND status = 'archived') THEN
    RAISE EXCEPTION 'form_archived' USING ERRCODE = '22023';
  END IF;
  UPDATE public.automations SET enabled = p_enabled, updated_by = auth.uid(), updated_at = now() WHERE form_id = p_form_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'no_automation' USING ERRCODE = '22023'; END IF;
  RETURN jsonb_build_object('enabled', p_enabled);
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_forms_list(p_status text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NOT public.forms_can_view() THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('draft','live','archived') THEN RAISE EXCEPTION 'bad_status' USING ERRCODE = '22023'; END IF;
  RETURN jsonb_build_object(
    'rows', COALESCE((SELECT jsonb_agg(x.row ORDER BY x.updated_at DESC) FROM (
      SELECT f.updated_at, jsonb_build_object(
        'id', f.id, 'key', f.key, 'name', f.name, 'status', f.status, 'audience', f.audience, 'template', f.template,
        'live_version', (SELECT v.version FROM public.form_versions v WHERE v.id = f.live_version_id),
        'fields', jsonb_array_length(COALESCE(f.draft->'fields', '[]'::jsonb)),
        'placements', COALESCE((SELECT jsonb_agg(jsonb_build_object('page_key', l.page_key, 'spot', b->>'spot', 'type', b->>'type'))
                                  FROM public.site_page_live l JOIN public.site_page_versions pv ON pv.id = l.version_id,
                                       jsonb_array_elements(COALESCE(pv.content->'blocks', '[]'::jsonb)) b
                                 WHERE b->>'form_id' = f.id::text), '[]'::jsonb),
        'own_page', (SELECT s.slug FROM public.form_page_slugs s WHERE s.form_id = f.id AND s.is_current),
        'subs_7d', (SELECT count(*) FROM public.form_submissions s WHERE s.form_id = f.id AND NOT s.is_test AND s.created_at > now() - interval '7 days'),
        'subs_prev_7d', (SELECT count(*) FROM public.form_submissions s WHERE s.form_id = f.id AND NOT s.is_test
                          AND s.created_at > now() - interval '14 days' AND s.created_at <= now() - interval '7 days'),
        'emails_waiting', (SELECT count(*) FROM public.form_automation_sends se JOIN public.form_automation_runs r ON r.id = se.run_id
                            WHERE r.form_id = f.id AND se.status = 'scheduled'),
        'booked_after_pct', (SELECT CASE WHEN count(*) = 0 THEN NULL ELSE round(100.0 * count(*) FILTER (WHERE EXISTS (
                                SELECT 1 FROM public.book_call_leads k WHERE k.form_submission_id = s.id
                                   OR (lower(btrim(k.email)) = s.email AND k.created_at >= s.created_at))) / count(*)) END
                               FROM public.form_submissions s WHERE s.form_id = f.id AND NOT s.is_test),
        'goes_to', CASE WHEN f.draft->'routing'->'card'->'on' = 'true'::jsonb
                        THEN 'Leads + ' || initcap(f.draft->'routing'->'card'->>'pipeline') ELSE 'Leads' END,
        'automation', (SELECT jsonb_build_object('enabled', a.enabled, 'live_version', a.live_version,
                                                 'emails', (SELECT count(*) FROM jsonb_each_text(public.forms_flow_kinds(a.draft)) k
                                                             WHERE k.value <> 'team_alert'))
                         FROM public.automations a WHERE a.form_id = f.id)) AS row
      FROM public.forms f WHERE p_status IS NULL OR f.status = p_status) x), '[]'::jsonb),
    'kpis', jsonb_build_object(
      'subs_7d', (SELECT count(*) FROM public.form_submissions s WHERE NOT s.is_test AND s.created_at > now() - interval '7 days'),
      'subs_prev_7d', (SELECT count(*) FROM public.form_submissions s WHERE NOT s.is_test
                        AND s.created_at > now() - interval '14 days' AND s.created_at <= now() - interval '7 days'),
      'live', (SELECT count(*) FROM public.forms WHERE status = 'live'),
      'emails_waiting', (SELECT count(*) FROM public.form_automation_sends WHERE status = 'scheduled')),
    'can_edit', public.forms_can_edit(),
    'is_admin', public.is_admin_user());
END;
$function$;

CREATE OR REPLACE FUNCTION public.forms_booking_stops_runs(p_email text, p_submission_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_run uuid;
  v_n integer := 0;
BEGIN
  FOR v_run IN
    SELECT r.id FROM public.form_automation_runs r JOIN public.form_submissions s ON s.id = r.submission_id
      JOIN public.automations a ON a.form_id = r.form_id
     WHERE r.status = 'active' AND COALESCE((a.stops->>'booked')::boolean, true)
       AND ((p_submission_id IS NOT NULL AND s.id = p_submission_id)
         OR (s.email = lower(btrim(COALESCE(p_email, ''))) AND r.started_at > now() - interval '30 days'))
  LOOP
    PERFORM public.forms_stop_run(v_run, 'booked');
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$function$;

CREATE OR REPLACE FUNCTION public.forms_start_test_run(p_form_id uuid, p_email text, p_answers jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_f public.forms;
  v_a public.automations;
  v_sub uuid;
  v_run uuid;
  v_email text := lower(btrim(p_email));
BEGIN
  SELECT * INTO v_f FROM public.forms WHERE id = p_form_id;
  SELECT * INTO v_a FROM public.automations WHERE form_id = p_form_id;
  IF v_f.live_version_id IS NULL OR v_a.live_version IS NULL THEN RAISE EXCEPTION 'publish_first' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.form_submissions (form_id, form_version_id, lead_label, idempotency_key, email, name, answers, page_path,
                                       placement, ads_allowed, marketing_consent, consent_text, consent_at, is_test)
  VALUES (p_form_id, v_f.live_version_id, v_f.audience, gen_random_uuid(), v_email, 'Ada Okafor',
          COALESCE(p_answers, '{}'::jsonb) || jsonb_build_object('email', v_email), '/creators', 'inline', false,
          true, '[test]', now(), true)
  RETURNING id INTO v_sub;
  INSERT INTO public.form_automation_runs (submission_id, form_id, started_version, time_zone, time_zone_source, test_recipient)
  VALUES (v_sub, p_form_id, v_a.live_version, 'UTC', 'fallback_utc', v_email)
  RETURNING id INTO v_run;
  PERFORM public.forms_plan_next(v_run);
  RETURN v_run;
END;
$function$;

CREATE OR REPLACE FUNCTION public.forms_start_run(p_submission_id uuid, p_time_zone text, p_tz_source text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_sub public.form_submissions;
  v_a public.automations;
  v_zone text := public.forms_valid_zone(p_time_zone);
  v_run uuid;
BEGIN
  SELECT * INTO v_sub FROM public.form_submissions WHERE id = p_submission_id;
  SELECT * INTO v_a FROM public.automations WHERE form_id = v_sub.form_id;
  IF NOT FOUND OR NOT v_a.enabled OR v_a.live_version IS NULL THEN RETURN NULL; END IF;
  INSERT INTO public.form_automation_runs (submission_id, form_id, started_version, time_zone, time_zone_source)
  VALUES (p_submission_id, v_sub.form_id, v_a.live_version, COALESCE(v_zone, 'UTC'),
          CASE WHEN v_zone IS NULL THEN 'fallback_utc' WHEN p_tz_source = 'browser' THEN 'browser' ELSE 'browser' END)
  ON CONFLICT (submission_id) DO NOTHING
  RETURNING id INTO v_run;
  IF v_run IS NOT NULL THEN PERFORM public.forms_plan_next(v_run); END IF;
  RETURN v_run;
END;
$function$;

-- Copied from 20280712024452_issue_4452_automations.sql (latest body); #4847 M6: automations, and replied is real.
CREATE OR REPLACE FUNCTION public.admin_automation_save_draft(p_form_id uuid, p_expected_rev integer, p_flow jsonb, p_stops jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_f public.forms;
  v_rev integer;
  v_check jsonb;
  v_stops jsonb;
BEGIN
  IF NOT public.forms_can_edit() THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_f FROM public.forms WHERE id = p_form_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'form_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_f.template = 'book_call_extra' THEN RAISE EXCEPTION 'uses_book_a_call_emails' USING ERRCODE = '22023'; END IF;
  v_check := public.forms_validate_flow(p_flow, v_f.draft, COALESCE(v_f.draft->'routing'->'card'->'on' = 'true'::jsonb, false));
  IF NOT (v_check->>'ok')::boolean THEN
    RAISE EXCEPTION 'invalid_flow' USING ERRCODE = '22023', DETAIL = (v_check->'errors')::text;
  END IF;
  -- Unsubscribe is always on. #4847 M6 (S23.17): "they reply" is a real stop now, on unless turned off.
  v_stops := jsonb_build_object('booked', COALESCE(p_stops->'booked' = 'true'::jsonb, true),
                                'replied', COALESCE(p_stops->'replied' <> 'false'::jsonb, true), 'unsub', true,
                                'stage', COALESCE(p_stops->'stage' = 'true'::jsonb, true));
  IF p_stops ? 'unsub' AND p_stops->'unsub' <> 'true'::jsonb THEN RAISE EXCEPTION 'unsub_always_on' USING ERRCODE = '22023'; END IF;
  SELECT draft_rev INTO v_rev FROM public.automations WHERE form_id = p_form_id FOR UPDATE;
  IF NOT FOUND THEN
    IF COALESCE(p_expected_rev, 0) <> 0 THEN RAISE EXCEPTION 'automation_draft_conflict' USING ERRCODE = 'PT409'; END IF;
    INSERT INTO public.automations (form_id, draft, stops, updated_by) VALUES (p_form_id, p_flow, v_stops, auth.uid());
    RETURN jsonb_build_object('draft_rev', 1);
  END IF;
  IF v_rev <> p_expected_rev THEN RAISE EXCEPTION 'automation_draft_conflict' USING ERRCODE = 'PT409'; END IF;
  UPDATE public.automations SET draft = p_flow, stops = v_stops, draft_rev = draft_rev + 1,
         updated_by = auth.uid(), updated_at = now()
   WHERE form_id = p_form_id;
  RETURN jsonb_build_object('draft_rev', v_rev + 1);
END;
$function$;

-- Copied from 20290114074847_issue_4847_m10_alerts_next_up_history.sql; #4847 M6: card runs' sends too.
CREATE OR REPLACE FUNCTION public.crm_history(p_record uuid, p_filter text DEFAULT 'all'::text, p_pipeline text DEFAULT NULL::text, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v record; c public.crm_records; v_filter text := COALESCE(p_filter, 'all'); v_lim integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
        v_before timestamptz := COALESCE(p_before, 'infinity'::timestamptz); v_rows jsonb; v_more boolean;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  IF v_filter NOT IN ('all','calls_messages','emails','changes','automations') THEN
    RAISE EXCEPTION 'invalid_filter: Show all, calls and messages, emails, changes or automations.' USING ERRCODE = '22023';
  END IF;
  IF p_pipeline IS NOT NULL THEN PERFORM public.crm_4847_check_pipeline(p_pipeline); END IF;

  WITH h AS (
    -- Activity: calls, messages, notes, stage moves, the created row.
    (SELECT a.occurred_at AS at, 'activity:' || a.id AS id, a.kind AS kind,
            CASE WHEN a.kind = 'touch' THEN 'calls_messages'
                 WHEN a.via = 'system' OR a.actor_email IS NULL THEN 'automations'
                 ELSE 'changes' END AS filter,
            CASE WHEN a.pipeline IS NOT NULL THEN a.pipeline WHEN a.kind = 'stage_move' THEN c.pipeline ELSE 'both' END AS pipe,
            jsonb_strip_nulls(jsonb_build_object(
              'what', CASE a.kind
                        WHEN 'created' THEN 'Card made'
                        WHEN 'stage_move' THEN format('%s stage: %s → %s', initcap(COALESCE(a.pipeline, c.pipeline)),
                                                      public.crm_stage_def(COALESCE(a.pipeline, c.pipeline), a.from_stage)->>'label',
                                                      public.crm_stage_def(COALESCE(a.pipeline, c.pipeline), a.to_stage)->>'label')
                        WHEN 'touch' THEN CASE WHEN a.call_outcome IS NOT NULL THEN 'Call: ' || replace(a.call_outcome, '_', ' ')
                                               ELSE initcap(a.direction) || ' ' || replace(a.channel, '_', ' ') END
                        ELSE 'Note' END,
              'detail', a.body, 'channel', a.channel, 'direction', a.direction, 'call_outcome', a.call_outcome,
              'duration_seconds', a.duration_seconds,
              'who', CASE WHEN a.actor_email IS NULL OR a.via = 'system' THEN 'Mingla' ELSE public.ops_name(a.actor_email) END,
              'via', a.via)) AS row
       FROM public.crm_activity a WHERE a.record_id = p_record AND a.occurred_at < v_before
      ORDER BY a.occurred_at DESC LIMIT v_lim + 1)
    UNION ALL
    -- Field edits with who and why (rows that only repeat an activity row are left out).
    (SELECT l.created_at, 'audit:' || l.id, 'change', 'changes',
            COALESCE(l.metadata->>'pipeline', 'both'),
            jsonb_strip_nulls(jsonb_build_object('what', replace(replace(l.action, 'crm.', ''), '_', ' '), 'reason', l.reason,
              'detail', l.metadata - 'via', 'who', public.ops_name(l.admin_email), 'via', l.metadata->>'via'))
       FROM public.admin_audit_log l
      WHERE l.target_type = 'crm_record' AND l.target_id = p_record::text AND l.created_at < v_before
        AND NOT (l.metadata ? 'activity_id')
        AND l.action NOT IN ('crm.stage_move','crm.stage_auto_live','crm.log_add','crm.record_create','crm.pipeline_add',
                             'crm.park','crm.unpark','crm.grade_by_hand','crm.demo_outcome')
      ORDER BY l.created_at DESC LIMIT v_lim + 1)
    UNION ALL
    -- Emails in and out (S28.6; full threads arrive with M8 in P6).
    (SELECT COALESCE(e.sent_at, e.created_at), 'email:' || e.id, 'email', 'emails', 'both',
            jsonb_strip_nulls(jsonb_build_object('what', initcap(e.direction) || ' email: ' || COALESCE(e.subject, '(no subject)'),
              'detail', e.snippet, 'direction', e.direction, 'mailbox', e.mailbox, 'who', public.ops_name(e.logged_by)))
       FROM public.crm_email_log e WHERE e.record_id = p_record AND COALESCE(e.sent_at, e.created_at) < v_before
      ORDER BY COALESCE(e.sent_at, e.created_at) DESC LIMIT v_lim + 1)
    UNION ALL
    -- Automation sends from the card's form submissions and (#4847 M6) the card's own runs.
    (SELECT COALESCE(s.sent_at, s.due_at, s.created_at), 'send:' || s.id, 'automation_send', 'automations', COALESCE(ru.pipeline, 'both'),
            jsonb_strip_nulls(jsonb_build_object('what', format('Automation email %s: %s', s.status, COALESCE(f.name, au.name)),
              'detail', COALESCE(s.held_reason, s.skip_reason), 'status', s.status, 'opened_at', s.opened_at, 'clicked_at', s.clicked_at,
              'who', 'Mingla', 'send_id', s.id, 'automation_id', ru.automation_id, 'has_copy', s.rendered_html IS NOT NULL))
       FROM public.form_automation_sends s
       JOIN public.form_automation_runs ru ON ru.id = s.run_id
       JOIN public.automations au ON au.id = ru.automation_id
       LEFT JOIN public.form_submissions fs ON fs.id = ru.submission_id
       LEFT JOIN public.forms f ON f.id = ru.form_id
      WHERE (fs.crm_record_id = p_record OR ru.record_id = p_record) AND ru.test_recipient IS NULL
        AND COALESCE(s.sent_at, s.due_at, s.created_at) < v_before
      ORDER BY COALESCE(s.sent_at, s.due_at, s.created_at) DESC LIMIT v_lim + 1)
    UNION ALL
    -- Next up items Mingla raised (who was told) and how they cleared.
    (SELECT al.created_at, 'alert:' || al.id, 'alert', 'automations', al.pipeline,
            jsonb_strip_nulls(jsonb_build_object('what', al.title, 'who', 'Mingla',
              'told', (SELECT jsonb_agg(public.ops_name(t)) FROM jsonb_array_elements_text(al.meta->'told') t),
              'cleared_at', al.cleared_at, 'cleared_by', CASE WHEN al.cleared_by = 'system' THEN 'Mingla' ELSE public.ops_name(al.cleared_by) END,
              'detail', al.clear_reason))
       FROM public.crm_alerts al WHERE al.record_id = p_record AND al.created_at < v_before
      ORDER BY al.created_at DESC LIMIT v_lim + 1)
  ), f AS (
    SELECT * FROM h
     WHERE (v_filter = 'all' OR h.filter = v_filter)
       AND (p_pipeline IS NULL OR h.pipe IN (p_pipeline, 'both'))
     ORDER BY h.at DESC, h.id DESC
     LIMIT v_lim + 1
  )
  SELECT COALESCE(jsonb_agg(f.row || jsonb_build_object('id', f.id, 'at', f.at, 'kind', f.kind, 'filter', f.filter,
                                                        'pipeline', CASE f.pipe WHEN 'both' THEN 'Both' ELSE initcap(f.pipe) END)
                            ORDER BY f.at DESC, f.id DESC) FILTER (WHERE f.rn <= v_lim), '[]'::jsonb),
         count(*) > v_lim
    INTO v_rows, v_more
    FROM (SELECT f.*, row_number() OVER (ORDER BY f.at DESC, f.id DESC) AS rn FROM f) f;
  RETURN jsonb_build_object('record_id', p_record, 'filter', v_filter, 'pipeline', p_pipeline, 'items', v_rows,
                            'next_before', CASE WHEN v_more THEN v_rows->-1->>'at' END);
END;
$function$;

-- Copied from 20290114074847_issue_4847_m10_alerts_next_up_history.sql; #4847 M6: Confirm demos (S16.3).
CREATE OR REPLACE FUNCTION public.work_next_up(p_owner text DEFAULT NULL::text, p_scope text DEFAULT 'mine'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v record; v_scope text := COALESCE(p_scope, 'mine'); v_who text; v_zone text; v_today date; v_now timestamptz := now();
  v_week_end date; v_sections jsonb := '[]'::jsonb; v_badge integer; v_items jsonb; v_key text; v_title text; v_verb text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v_scope NOT IN ('mine', 'person', 'team') THEN
    RAISE EXCEPTION 'invalid_scope: Show mine, a person''s or the team''s.' USING ERRCODE = '22023';
  END IF;
  v_who := CASE v_scope WHEN 'mine' THEN v.actor_email WHEN 'person' THEN lower(btrim(COALESCE(p_owner, ''))) END;
  IF v_scope = 'person' AND v_who = '' THEN
    RAISE EXCEPTION 'invalid_owner: Pick the person.' USING ERRCODE = '22023';
  END IF;
  SELECT s.time_zone INTO v_zone FROM public.outreach_person_settings s WHERE s.email = v.actor_email;
  v_zone := COALESCE(v_zone, 'Africa/Lagos');
  v_today := (v_now AT TIME ZONE v_zone)::date;
  v_week_end := v_today + (7 - extract(isodow FROM v_today)::integer);

  CREATE TEMP TABLE IF NOT EXISTS pg_temp.w4847_items (section text, item jsonb, due timestamptz, mine boolean, ord integer) ON COMMIT DROP;
  TRUNCATE pg_temp.w4847_items;

  -- Open pipeline rows with their owners (one place for "whose is it").
  CREATE TEMP TABLE IF NOT EXISTS pg_temp.w4847_rows (record_id uuid, pipeline text, stage text, grade text, parked boolean,
                                                      review text, owners text[], icp text, region uuid, brand uuid, went_live timestamptz,
                                                      due_on date, home boolean) ON COMMIT DROP;
  TRUNCATE pg_temp.w4847_rows;
  INSERT INTO pg_temp.w4847_rows
  SELECT x.record_id, x.pipeline, x.stage, x.grade, x.parked_until IS NOT NULL, x.review_state,
         COALESCE((SELECT array_agg(o.owner_email) FROM public.crm_record_owners o
                    WHERE o.record_id = x.record_id AND COALESCE(o.pipeline, c.pipeline) = x.pipeline), ARRAY[]::text[]),
         (SELECT i.icp FROM public.crm_record_icps i WHERE i.record_id = x.record_id AND i.pipeline = x.pipeline AND i.is_main),
         c.region_id, c.brand_id, c.went_live_at, CASE WHEN x.is_home THEN c.due_on END, x.is_home
    FROM public.crm_record_pipelines x
    JOIN public.crm_records c ON c.id = x.record_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
   WHERE x.stage NOT IN ('lost','passed');

  -- Open alerts, placed in their section.
  INSERT INTO pg_temp.w4847_items
  SELECT CASE a.kind WHEN 'a_lead' THEN 'new_a_leads' WHEN 'grade' THEN 'grade' WHEN 'answer_stale' THEN 'answers_stale'
                     WHEN 'park_return' THEN 'back_from_park' WHEN 'demo_step' THEN 'confirm_demos' ELSE 'follow_ups' END,  -- #4847 M6
         public.crm_4847_row(a.record_id, a.pipeline) || jsonb_build_object(
           'alert_id', a.id, 'kind', a.kind, 'what', a.title, 'due', a.due_by,
           'verb', CASE a.kind WHEN 'a_lead' THEN 'call' WHEN 'grade' THEN CASE WHEN r.icp IS NULL THEN 'pick_icp' ELSE 'grade' END
                               WHEN 'answer_stale' THEN 'ask_again' WHEN 'follow_up' THEN 'follow_up' WHEN 'demo_step' THEN 'confirm_demo' ELSE COALESCE(a.meta->>'verb', 'open') END,
           'meta', a.meta - 'told'),
         a.due_by,
         v_who IS NULL OR v_who = ANY (r.owners),
         CASE a.kind WHEN 'a_lead' THEN 1 ELSE 5 END
    FROM public.crm_alerts a JOIN pg_temp.w4847_rows r ON r.record_id = a.record_id AND r.pipeline = a.pipeline
   WHERE a.cleared_at IS NULL
     -- #4847 M6 S16.3: a demo step shows from its show_from time and drops off once the call has started.
     AND (a.kind <> 'demo_step' OR ((a.meta->>'show_from' IS NULL OR (a.meta->>'show_from')::timestamptz <= v_now)
                                   AND (a.meta->>'call_at' IS NULL OR (a.meta->>'call_at')::timestamptz > v_now)));

  -- S2.2: demos whose time has passed with no outcome (must clear in 2 hours).
  INSERT INTO pg_temp.w4847_items
  SELECT 'set_outcome', public.crm_4847_row(d.record_id, 'hosts') || jsonb_build_object(
           'kind', 'demo_outcome', 'booking_id', k.id, 'what', 'Set the demo outcome', 'due', k.call_at + interval '2 hours', 'verb', 'set_outcome'),
         k.call_at + interval '2 hours', v_who IS NULL OR v_who = ANY (r.owners), 2
    FROM public.crm_record_demos d
    JOIN public.book_call_leads k ON k.id = d.booking_id
    JOIN pg_temp.w4847_rows r ON r.record_id = d.record_id AND r.pipeline = 'hosts'
   WHERE d.outcome IS NULL AND k.call_at <= v_now AND k.status NOT IN ('cancelled','declined');

  -- S2.3, S22.1: cards with no grade that have left review (new leads after the
  -- cut-over), unless an item already asks; "Pick an ICP" when there is none.
  INSERT INTO pg_temp.w4847_items
  SELECT 'grade', public.crm_4847_row(r.record_id, r.pipeline) || jsonb_build_object(
           'kind', 'grade', 'what', CASE WHEN r.icp IS NULL THEN 'Pick an ICP, then grade' ELSE 'Grade this card' END,
           'due', NULL, 'verb', CASE WHEN r.icp IS NULL THEN 'pick_icp' ELSE 'grade' END),
         NULL, v_who IS NULL OR v_who = ANY (r.owners), 5
    FROM pg_temp.w4847_rows r
   WHERE r.grade IS NULL AND NOT r.parked AND r.review IS DISTINCT FROM 'needs_review'
     AND NOT EXISTS (SELECT 1 FROM pg_temp.w4847_items i WHERE i.section = 'grade'
                      AND (i.item->>'record_id')::uuid = r.record_id AND i.item->>'pipeline' = r.pipeline);

  -- S2.4: Reaching out with the next call today or earlier, not parked.
  INSERT INTO pg_temp.w4847_items
  SELECT 'calls_due', public.crm_4847_row(r.record_id, r.pipeline) || jsonb_build_object(
           'kind', 'call', 'what', COALESCE((SELECT c.next_action FROM public.crm_records c WHERE c.id = r.record_id), 'Call them'),
           'due', r.due_on, 'verb', 'call'),
         (r.due_on + time '23:59') AT TIME ZONE v_zone, v_who IS NULL OR v_who = ANY (r.owners), 3
    FROM pg_temp.w4847_rows r
   WHERE r.stage = 'contacted' AND r.home AND NOT r.parked AND r.due_on IS NOT NULL AND r.due_on <= v_today;

  -- S2.5: Setting up cards, to build or check.
  INSERT INTO pg_temp.w4847_items
  SELECT 'build_setup', public.crm_4847_row(r.record_id, r.pipeline) || jsonb_build_object(
           'kind', 'setup', 'what', 'Build or check their setup', 'due', NULL, 'verb', 'open'),
         NULL, v_who IS NULL OR v_who = ANY (r.owners), 6
    FROM pg_temp.w4847_rows r
   WHERE r.pipeline = 'hosts' AND r.stage = 'setup' AND NOT r.parked;

  -- S2.6: Live at day 7 or later with no paid order; Selling with no sale in 60 days.
  INSERT INTO pg_temp.w4847_items
  SELECT 'live_not_selling', public.crm_4847_row(r.record_id, r.pipeline) || jsonb_build_object(
           'kind', CASE WHEN r.stage = 'live' THEN 'live_not_selling' ELSE 'at_risk' END,
           'what', CASE WHEN r.stage = 'live' THEN format('Live %s days, nothing paid yet', (v_today - (r.went_live AT TIME ZONE v_zone)::date))
                        ELSE 'No sale in 60 days' END,
           'due', NULL, 'verb', 'call'),
         NULL, v_who IS NULL OR v_who = ANY (r.owners), 7
    FROM pg_temp.w4847_rows r
   WHERE r.pipeline = 'hosts' AND NOT r.parked AND r.brand IS NOT NULL
     AND ((r.stage = 'live' AND r.went_live IS NOT NULL AND r.went_live <= v_now - interval '7 days'
           AND NOT EXISTS (SELECT 1 FROM public.orders o JOIN public.events e ON e.id = o.event_id
                            WHERE e.brand_id = r.brand AND o.payment_status IN ('paid','partial_refund')))
       OR (r.stage = 'selling'
           AND NOT EXISTS (SELECT 1 FROM public.orders o JOIN public.events e ON e.id = o.event_id
                            WHERE e.brand_id = r.brand AND o.payment_status IN ('paid','partial_refund')
                              AND o.created_at >= v_now - interval '60 days')));

  -- S15.1: Up for grabs (owner is nobody), oldest first; any open item on such a
  -- card shows here, else the card itself. Cards still in Needs review wait for it.
  INSERT INTO pg_temp.w4847_items
  SELECT 'up_for_grabs', public.crm_4847_row(r.record_id, r.pipeline) || jsonb_build_object(
           'kind', 'unowned', 'what', COALESCE((SELECT a.title FROM public.crm_alerts a WHERE a.record_id = r.record_id AND a.pipeline = r.pipeline
                                                  AND a.cleared_at IS NULL ORDER BY a.due_by NULLS LAST LIMIT 1), 'Nobody owns this card'),
           'due', NULL, 'verb', 'pick_up', 'arrived_at', x.joined_at),
         NULL, false, 0
    FROM pg_temp.w4847_rows r JOIN public.crm_record_pipelines x ON x.record_id = r.record_id AND x.pipeline = r.pipeline
   WHERE cardinality(r.owners) = 0 AND NOT r.parked AND r.review IS DISTINCT FROM 'needs_review';

  -- S2.7: the person's Work cards due this week (person scopes only).
  IF v_who IS NOT NULL THEN
    INSERT INTO pg_temp.w4847_items
    SELECT 'work_cards_due', jsonb_build_object('kind', 'work_card', 'card_id', w.id, 'number', w.number, 'name', w.title,
             'what', 'Work card #' || w.number, 'due', w.due_on, 'status', w.status, 'verb', 'open',
             'hosts', (SELECT count(*) FROM public.ops_work_links l WHERE l.card_id = w.id AND l.kind = 'host')),
           (w.due_on + time '23:59') AT TIME ZONE v_zone, true, 8
      FROM public.ops_work_cards w
     WHERE w.archived_at IS NULL AND w.status IN ('todo','doing') AND w.due_on IS NOT NULL AND w.due_on <= v_week_end
       AND EXISTS (SELECT 1 FROM public.ops_work_people p WHERE p.card_id = w.id AND p.role = 'owner' AND p.email = v_who);
  END IF;

  FOR v_key, v_title IN SELECT * FROM (VALUES
      ('new_a_leads', 'New A leads'), ('up_for_grabs', 'Up for grabs'), ('confirm_demos', 'Confirm demos'), ('set_outcome', 'Set the outcome'),
      ('grade', 'Grade'), ('calls_due', 'Calls due today'), ('answers_stale', 'Answers gone stale'),
      ('back_from_park', 'Back from park'), ('follow_ups', 'Follow-ups'), ('build_setup', 'Build or check setup'),
      ('live_not_selling', 'Live not selling, at risk'), ('work_cards_due', 'Work cards due')) s(k, t) LOOP
    SELECT COALESCE(jsonb_agg(i.item ORDER BY i.due NULLS LAST, i.item->>'arrived_at', i.item->>'name'), '[]'::jsonb) INTO v_items
      FROM (SELECT * FROM pg_temp.w4847_items i WHERE i.section = v_key AND (i.section = 'up_for_grabs' OR i.mine)
             ORDER BY i.due NULLS LAST, i.item->>'arrived_at', i.item->>'name' LIMIT 100) i;
    v_sections := v_sections || jsonb_build_array(jsonb_build_object(
      'key', v_key, 'title', v_title,
      'count', (SELECT count(*) FROM pg_temp.w4847_items i WHERE i.section = v_key AND (i.section = 'up_for_grabs' OR i.mine)),
      'items', v_items));
  END LOOP;

  SELECT count(*) INTO v_badge FROM pg_temp.w4847_items i
   WHERE i.mine AND i.section <> 'up_for_grabs' AND i.due IS NOT NULL AND (i.due AT TIME ZONE v_zone)::date <= v_today;
  RETURN jsonb_build_object('today', v_today, 'time_zone', v_zone, 'scope', v_scope, 'owner', v_who,
                            'count', LEAST(v_badge, 99), 'count_capped', v_badge > 99, 'sections', v_sections);
END;
$function$;

-- ---------------------------------------------------------------------------
-- 11. Self-check (as the #3802 W1 self-check): no policy and no client grant
-- on any table this migration made or renamed; no function reads the old name.
-- ---------------------------------------------------------------------------
DO $check$
DECLARE v_t text;
BEGIN
  FOREACH v_t IN ARRAY ARRAY['public.automations','public.outreach_events','public.form_automation_versions',
                             'public.form_automation_runs','public.form_automation_sends','public.form_automations'] LOOP
    IF EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname || '.' || p.tablename = v_t)
       OR has_table_privilege('anon', v_t, 'SELECT') OR has_table_privilege('authenticated', v_t, 'SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION '#4847 M6 self-check: % has a policy or a client grant', v_t;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND p.prosrc ~ 'form_automations\M') THEN
    RAISE EXCEPTION '#4847 M6 self-check: a function still reads form_automations: %',
      (SELECT string_agg(p.oid::regprocedure::text, ', ') FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosrc ~ 'form_automations\M');
  END IF;
  IF (SELECT count(*) FROM public.automations WHERE origin = 'system' AND enabled AND status = 'on') <> 5 THEN
    RAISE EXCEPTION '#4847 M6 self-check: the five system automations are not all on';
  END IF;
END
$check$;

COMMIT;
