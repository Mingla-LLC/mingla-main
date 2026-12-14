-- Issue #4847 M42: the call schedule runs on the server, late tasks reach the team lead, email replies
-- raise "They replied", and the Conversion view (Seth's decisions A and C, 13 Dec 2026).
--
--   1. The end of the call schedule PARKS the card for park_days (60) and it gets one more round when it
--      comes back; after that round the owner decides (park again, or Lost by hand with a reason). The
--      schedule never moves a card to Lost (decision A). Both paths: the nightly sweep (crm_cadence_sweep,
--      which also dates undated rounds within each person's daily calls) and a logged no-answer
--      (crm_4847_apply_call_outcome, which read 6 and 90 days before). Rounds, gap and park days come
--      from Work › Settings › Call schedule (ops_settings 'call_schedule').
--   2. crm_call_schedule_get / crm_call_schedule_set: on/off (turning off needs a reason; off stops new
--      rounds and emails, tasks already made stay), tasks on/off, rounds, gap, park, daily calls, team,
--      lead; the Last run lines (nightly sweep, the 5-minute runner); tomorrow's calls per person.
--      The owner, an admin or the team lead may change it.
--   3. The 5-minute runner gains two steps (outreach_runner_step): 'next_actions' (crm_engine_sweep:
--      every open host card's action re-worked, Work cards made, re-dated and closed, a first paid order
--      on a Live card moves it to First sale) and 'escalate' (crm_engine_escalate). Each run is kept in
--      crm_engine_runs so a stopped runner is visible.
--   4. Escalation (decision C): an action one working day overdue (Mon to Fri in the card's time zone;
--      due Friday -> told Monday 09:00) goes to the team lead as ONE grouped message per person per
--      morning at 09:00 (team_mentions 'work_due' + the admin.team_mention outbox, the existing path;
--      no new rail, no new secret). A task nobody owns goes to the lead the same morning. The row then
--      says "Lead told".
--   5. An inbound email on a host card raises "They replied" (crm_alerts 'follow_up', like WhatsApp in M9)
--      and tells the owner; an outbound touch clears it as before.
--   6. crm_conversion(days): per stage, cards now, overdue now, median days to the next stage and the
--      share that moves on (from the stage moves in History), for 30, 90 or all days.
--
-- Invariant I-CALL-SCHEDULE-NEVER-SENDS-TO-LOST (#4847): the end of the call schedule parks
--   the card (park_days) and gives one more round; nothing in the schedule moves a card to Lost.
--   Test: issue_4847_call_schedule_escalation.implementor.pg17.test.sql.
-- Invariant I-ESCALATION-ONE-MESSAGE-PER-PERSON-PER-DAY (#4847): crm_engine_escalate writes at
--   most one message per (lead, person, local day) (unique crm_engine_escalations_one_a_day). Same test.
--
-- Probe M42:
--   before: select to_regclass('public.crm_engine_runs');   -- NULL
--   after:  select count(*) from public.crm_engine_runs;     -- 0
-- Rollback (no down file; in order): restore crm_cadence_sweep from
--   20281130084571_issue_4571_w6c_cadence_sweep.sql, crm_4847_apply_call_outcome from
--   20290114044847_issue_4847_m3_record_pipelines.sql and outreach_runner_step from
--   20290114084847_issue_4847_m6_automations.sql; DROP TRIGGER crm_4847_email_reply_alert ON crm_email_log;
--   DROP the functions crm_engine_sweep, crm_engine_escalate, crm_engine_tell_at, crm_call_schedule_get,
--   crm_call_schedule_set, crm_call_schedule_plan, crm_4847_email_reply_alert, crm_conversion;
--   DROP TABLE crm_engine_escalations, crm_engine_runs; put back crm_cadence_sweep_actions_action_check
--   without 'parked' once no such row exists.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ───────────────────────────── runs and escalations ─────────────────────────────
CREATE TABLE public.crm_engine_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL CHECK (kind IN ('sweep', 'escalate', 'plan')),
  started_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  counts      jsonb NOT NULL DEFAULT '{}'::jsonb,
  error       text
);
CREATE INDEX crm_engine_runs_recent ON public.crm_engine_runs (kind, started_at DESC);
ALTER TABLE public.crm_engine_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_engine_runs FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_engine_runs TO service_role;

CREATE TABLE public.crm_engine_escalations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_email  text NOT NULL,
  person      text NOT NULL,                 -- the owner's email, or '' for tasks nobody owns
  day         date NOT NULL,
  record_ids  uuid[] NOT NULL,
  body        text NOT NULL,
  mention_id  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crm_engine_escalations_one_a_day UNIQUE (lead_email, person, day)
);
ALTER TABLE public.crm_engine_escalations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_engine_escalations FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_engine_escalations TO service_role;

ALTER TABLE public.crm_cadence_sweep_actions DROP CONSTRAINT crm_cadence_sweep_actions_action_check;
ALTER TABLE public.crm_cadence_sweep_actions ADD CONSTRAINT crm_cadence_sweep_actions_action_check
  CHECK (action IN ('lost', 'contacted', 'advance', 'parked', 'dated'));

-- ───────────────────────────── the call schedule's dates ─────────────────────────────
-- Undated rounds (Prospect and Reaching out cards the team owns, not parked) get a day: the next
-- working days, A first then B, C and ungraded, oldest first, within each person's daily calls
-- (weekly call target / 5, else the schedule's daily calls).
CREATE FUNCTION public.crm_call_schedule_plan(p_dry_run boolean DEFAULT true) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  cfg jsonb := public.crm_call_schedule_cfg(); v_team text[]; v_today date := (clock_timestamp() AT TIME ZONE 'Africa/Lagos')::date;
  r record; v_day date; v_cap integer; v_n integer := 0; v_load integer;
BEGIN
  v_team := ARRAY(SELECT lower(btrim(e)) FROM jsonb_array_elements_text(COALESCE(cfg->'team', '[]')) e);
  FOR r IN
    SELECT c.id, o.owner_email, x.grade
      FROM public.crm_records c
      JOIN public.crm_record_pipelines x ON x.record_id = c.id AND x.pipeline = 'hosts'
      JOIN LATERAL (SELECT o2.owner_email FROM public.crm_record_owners o2 WHERE o2.record_id = c.id AND COALESCE(o2.pipeline, c.pipeline) = 'hosts'
                     ORDER BY o2.is_main DESC, o2.added_at LIMIT 1) o ON true
     WHERE c.pipeline = 'hosts' AND c.deleted_at IS NULL AND c.archived_at IS NULL AND c.due_on IS NULL
       AND x.stage IN ('prospect', 'contacted') AND x.parked_until IS NULL AND o.owner_email = ANY (v_team)
     ORDER BY CASE x.grade WHEN 'A' THEN 1 WHEN 'B' THEN 2 WHEN 'C' THEN 3 ELSE 4 END, c.created_at, c.id
  LOOP
    v_cap := GREATEST(1, COALESCE((SELECT NULLIF(s.weekly_call_target, 0) / 5 FROM public.outreach_person_settings s WHERE s.email = r.owner_email),
                                  (cfg->>'daily_calls')::integer, 10));
    v_day := public.crm_4571_working_days_after(v_today, 1);
    LOOP
      SELECT count(*) INTO v_load FROM public.crm_records c2 JOIN public.crm_record_owners o3 ON o3.record_id = c2.id AND o3.owner_email = r.owner_email
       WHERE c2.pipeline = 'hosts' AND c2.due_on = v_day AND c2.stage IN ('prospect', 'contacted') AND c2.deleted_at IS NULL;
      EXIT WHEN v_load < v_cap OR v_day > v_today + 60;
      v_day := public.crm_4571_working_days_after(v_day, 1);
    END LOOP;
    IF NOT p_dry_run THEN
      UPDATE public.crm_records SET due_on = v_day, updated_by = 'system', updated_at = clock_timestamp() WHERE id = r.id AND due_on IS NULL;
    END IF;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.crm_call_schedule_plan(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_call_schedule_plan(boolean) TO service_role;

-- Copied from 20281130084571_issue_4571_w6c_cadence_sweep.sql; #4847 M42 (decision A): the end of the
-- schedule parks the card (park_days) and the card gets one more round; never Lost. Rounds and gap come
-- from the Call schedule; counting restarts after a park; undated rounds are dated (crm_call_schedule_plan).
CREATE OR REPLACE FUNCTION public.crm_cadence_sweep(p_dry_run boolean DEFAULT true, p_trigger text DEFAULT 'manual'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_cfg jsonb := public.crm_4571_cadence_config(); s_cfg jsonb := public.crm_call_schedule_cfg();
  v_team text[]; v_since date; v_today date := (clock_timestamp() AT TIME ZONE 'Africa/Lagos')::date;
  v_run uuid; r public.crm_records; x public.crm_record_pipelines; c jsonb; v_owner text;
  n_active integer := 0; n_lost integer := 0; n_contacted integer := 0; n_advance integer := 0; n_err integer := 0; n_skip integer := 0;
  n_parked integer := 0; n_dated integer := 0;
  v_overdue jsonb := '{}'::jsonb; v_reason text; v_next integer; v_due date; v_text text; v_status text; v_err text;
  v_act uuid; v_summary text; v_msg uuid; v_report_err text; v_card uuid; v_card_since date; v_rounds integer; v_need integer;
  v_gap integer := GREATEST(1, COALESCE((s_cfg->>'gap_days')::integer, 2)); v_park integer := GREATEST(1, COALESCE((s_cfg->>'park_days')::integer, 60));
BEGIN
  IF p_trigger NOT IN ('cron', 'manual') THEN
    RAISE EXCEPTION 'invalid_trigger: cron or manual.' USING ERRCODE = '22023';
  END IF;
  v_team := ARRAY(SELECT lower(btrim(e)) FROM jsonb_array_elements_text(COALESCE(v_cfg->'team', '[]')) e);
  v_since := (v_cfg->>'since')::date;
  v_rounds := GREATEST(1, COALESCE((s_cfg->>'rounds')::integer, 6));
  INSERT INTO public.crm_cadence_sweep_runs (today, dry_run, trigger, config)
  VALUES (v_today, p_dry_run, p_trigger, v_cfg || jsonb_build_object('call_schedule', s_cfg)) RETURNING id INTO v_run;

  FOR r IN
    SELECT y.* FROM public.crm_records y
      JOIN public.crm_record_pipelines p ON p.record_id = y.id AND p.pipeline = 'hosts' AND p.parked_until IS NULL
     WHERE y.pipeline = 'hosts' AND y.deleted_at IS NULL AND y.archived_at IS NULL
       AND y.stage IN ('prospect', 'contacted')
       AND EXISTS (SELECT 1 FROM public.crm_record_owners o WHERE o.record_id = y.id AND o.owner_email = ANY (v_team))
     ORDER BY y.id
  LOOP
    n_active := n_active + 1;
    SELECT * INTO x FROM public.crm_record_pipelines p WHERE p.record_id = r.id AND p.pipeline = 'hosts';
    -- After a park, the rounds count again from the park: one more round.
    v_card_since := CASE WHEN x.park_rounds >= 1 AND x.parked_at IS NOT NULL
                         THEN GREATEST(v_since, (x.parked_at AT TIME ZONE 'Africa/Lagos')::date) ELSE v_since END;
    v_need := CASE WHEN x.park_rounds >= 1 THEN 1 ELSE v_rounds END;
    c := public.crm_4571_cadence(r, v_card_since);

    IF (c->>'rounds_done')::integer >= v_need THEN
      IF x.park_rounds >= 1 THEN
        CONTINUE;   -- the one more round is done: the owner decides (park again, or Lost by hand)
      END IF;
      v_reason := format('No meeting after %s rounds (%s calls, %s emails): parked %s days, then one more round', v_need, c->>'calls', c->>'emails', v_park);
      v_status := 'planned'; v_err := NULL;
      IF NOT p_dry_run THEN
        BEGIN
          PERFORM public.crm_4847_park_core(r.id, 'hosts', v_today + v_park, v_reason, 'system', 'system');
          v_status := 'applied';
        EXCEPTION WHEN others THEN
          v_status := 'error'; v_err := SQLERRM;
        END;
      END IF;
      INSERT INTO public.crm_cadence_sweep_actions (run_id, record_id, record_name, action, from_stage, reason, cadence, status, error)
      VALUES (v_run, r.id, r.name, 'parked', r.stage, v_reason, c, v_status, v_err);
      n_parked := n_parked + 1;
      n_err := n_err + (v_status = 'error')::integer;
      CONTINUE;
    END IF;

    IF ((c->>'calls')::integer > 0 OR (c->>'emails')::integer > 0) AND r.stage = 'prospect' THEN
      v_status := 'planned'; v_err := NULL;
      IF NOT p_dry_run THEN
        BEGIN
          v_act := public.crm_4571_system_move(r.id, 'prospect', 'contacted', 'First cadence touch logged');
          v_status := CASE WHEN v_act IS NULL THEN 'skipped' ELSE 'applied' END;
        EXCEPTION WHEN others THEN
          v_status := 'error'; v_err := SQLERRM;
        END;
      END IF;
      INSERT INTO public.crm_cadence_sweep_actions (run_id, record_id, record_name, action, from_stage, to_stage, reason, cadence, status, error)
      VALUES (v_run, r.id, r.name, 'contacted', 'prospect', 'contacted', 'First cadence touch logged', c, v_status, v_err);
      n_contacted := n_contacted + 1;
      n_err := n_err + (v_status = 'error')::integer; n_skip := n_skip + (v_status = 'skipped')::integer;
    END IF;

    IF (c->>'last_touch_on')::date = v_today AND (r.due_on IS NULL OR r.due_on <= v_today) THEN
      v_next := LEAST((c->>'rounds_done')::integer + 1, v_need);
      v_due := public.crm_4571_working_days_after(v_today, v_gap);
      v_text := CASE WHEN (c->>'has_phone')::boolean
        THEN format('Round %s of %s: call from PressOne, then send email %s. %s calls and %s emails so far', v_next, v_need, v_next, c->>'calls', c->>'emails')
        ELSE format('Round %s of %s: send email %s and try to find a phone. %s emails so far', v_next, v_need, v_next, c->>'emails') END;
      v_status := 'planned'; v_err := NULL;
      IF NOT p_dry_run THEN
        BEGIN
          UPDATE public.crm_records SET due_on = v_due, next_action = left(v_text, 200), updated_by = 'system', updated_at = clock_timestamp()
           WHERE id = r.id AND deleted_at IS NULL AND archived_at IS NULL AND stage IN ('prospect', 'contacted');
          IF FOUND THEN
            v_status := 'applied';
            PERFORM public.crm_audit('system', 'crm.update', 'crm_record', r.id::text,
              jsonb_build_object('via', 'system', 'source', 'cadence_sweep',
                'before', jsonb_build_object('due_on', r.due_on, 'next_action', r.next_action),
                'after', jsonb_build_object('due_on', v_due, 'next_action', left(v_text, 200))));
          ELSE
            v_status := 'skipped';
          END IF;
        EXCEPTION WHEN others THEN
          v_status := 'error'; v_err := SQLERRM;
        END;
      END IF;
      INSERT INTO public.crm_cadence_sweep_actions (run_id, record_id, record_name, action, due_on, next_action, cadence, status, error)
      VALUES (v_run, r.id, r.name, 'advance', v_due, left(v_text, 200), c, v_status, v_err);
      n_advance := n_advance + 1;
      n_err := n_err + (v_status = 'error')::integer; n_skip := n_skip + (v_status = 'skipped')::integer;
    ELSIF r.due_on IS NOT NULL AND r.due_on < v_today
          AND ((c->>'last_touch_on') IS NULL OR (c->>'last_touch_on')::date < r.due_on) THEN
      SELECT min(o.owner_email) INTO v_owner FROM public.crm_record_owners o WHERE o.record_id = r.id;
      v_owner := COALESCE(v_owner, '?');
      v_overdue := jsonb_set(v_overdue, ARRAY[v_owner], to_jsonb(COALESCE((v_overdue->>v_owner)::integer, 0) + 1));
    END IF;
  END LOOP;

  -- Undated rounds get a day (dry run: counted only).
  BEGIN
    n_dated := public.crm_call_schedule_plan(p_dry_run);
  EXCEPTION WHEN others THEN
    n_err := n_err + 1;
  END;

  v_summary := format('%s sweep (%s): %s active cards; parked %s (one more round after %s days); Prospect->Contacted %s; next round dated %s; undated rounds dated %s; overdue by owner %s',
    v_today, CASE WHEN p_dry_run THEN 'dry run' ELSE 'APPLY' END, n_active, n_parked, v_park, n_contacted, n_advance, n_dated, v_overdue::text)
    || CASE WHEN n_err > 0 OR n_skip > 0 THEN format('; %s skipped (moved since), %s failed', n_skip, n_err) ELSE '' END;

  v_card := CASE WHEN COALESCE(v_cfg->>'report_card_id', '') ~* '^[0-9a-f-]{36}$' THEN (v_cfg->>'report_card_id')::uuid END;
  IF v_card IS NOT NULL THEN
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM public.ops_work_cards w WHERE w.id = v_card AND w.archived_at IS NULL) THEN
        RAISE EXCEPTION 'The report card is not on the board.';
      END IF;
      INSERT INTO public.ops_work_messages (card_id, author_email, via, body_md, request_key)
      VALUES (v_card, 'system@usemingla.com', 'system', 'Nightly cadence sweep: ' || v_summary, 'cadence-sweep-' || v_run::text)
      RETURNING id INTO v_msg;
    EXCEPTION WHEN others THEN
      v_report_err := SQLERRM;
    END;
  END IF;

  UPDATE public.crm_cadence_sweep_runs
     SET finished_at = clock_timestamp(), summary = left(v_summary, 2000), overdue = v_overdue, report_message_id = v_msg, report_error = v_report_err,
         counts = jsonb_build_object('active', n_active, 'lost', n_lost, 'parked', n_parked, 'contacted', n_contacted, 'advanced', n_advance,
                                     'dated', n_dated, 'skipped', n_skip, 'errors', n_err)
   WHERE id = v_run;
  RETURN jsonb_build_object('run_id', v_run, 'dry_run', p_dry_run, 'today', v_today, 'summary', v_summary,
    'counts', jsonb_build_object('active', n_active, 'lost', n_lost, 'parked', n_parked, 'contacted', n_contacted, 'advanced', n_advance,
                                 'dated', n_dated, 'skipped', n_skip, 'errors', n_err),
    'overdue', v_overdue, 'report_error', v_report_err);
END;
$function$;

-- Copied from 20290114044847_issue_4847_m3_record_pipelines.sql; #4847 M42 (decision A): the rounds and the
-- park length come from the Call schedule (were 6 and 90 days); after the one more round the card is not
-- parked again by itself: the owner decides.
CREATE OR REPLACE FUNCTION public.crm_4847_apply_call_outcome()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_pipe text; v_rec public.crm_records; v_tries smallint; v_today date := public.ops_today(NULL);
  v_next text; v_due date; v_act uuid; v_phones integer; cfg jsonb := public.crm_call_schedule_cfg(); v_rounds integer; v_park_rounds smallint;
BEGIN
  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = NEW.record_id AND c.deleted_at IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_pipe := COALESCE(NEW.pipeline, v_rec.pipeline);
  IF NOT EXISTS (SELECT 1 FROM public.crm_record_pipelines x WHERE x.record_id = NEW.record_id AND x.pipeline = v_pipe) THEN
    RETURN NULL;
  END IF;

  CASE NEW.call_outcome
    WHEN 'no_answer' THEN
      UPDATE public.crm_record_pipelines SET call_tries = call_tries + 1
       WHERE record_id = NEW.record_id AND pipeline = v_pipe RETURNING call_tries, park_rounds INTO v_tries, v_park_rounds;
      v_rounds := CASE WHEN v_park_rounds >= 1 THEN 1 ELSE GREATEST(1, COALESCE((cfg->>'rounds')::integer, 6)) END;
      IF v_tries >= v_rounds AND v_park_rounds = 0 THEN
        PERFORM public.crm_4847_park_core(NEW.record_id, v_pipe, v_today + GREATEST(1, COALESCE((cfg->>'park_days')::integer, 60)),
          format('No answer %s times. One more round when the card comes back.', v_tries), COALESCE(NEW.actor_email, 'system'), COALESCE(NEW.via, 'system'));
        v_next := format('Parked after %s calls with no answer; one more round when it comes back', v_tries);
        v_due := NULL;
      ELSIF v_tries >= v_rounds THEN
        v_next := 'Schedule finished: park again or mark Lost';
        v_due := v_today;
      ELSE
        v_due := public.crm_4571_working_days_after(v_today, GREATEST(1, COALESCE((cfg->>'gap_days')::integer, 2)));
        v_next := CASE WHEN v_tries >= 3 THEN format('No answer %s of %s: send a WhatsApp, then call again', v_tries, v_rounds)
                       ELSE format('No answer %s of %s: call again', v_tries, v_rounds) END;
      END IF;
    WHEN 'call_back' THEN
      v_due := public.crm_4571_working_days_after(v_today, 1);
      v_next := 'Call them back when they asked';
    WHEN 'spoke_follow_up' THEN
      v_due := public.crm_4571_working_days_after(v_today, 2);
      v_next := 'Send a WhatsApp recap of the call, then follow up';
      UPDATE public.crm_record_pipelines SET sequences_paused_until = GREATEST(COALESCE(sequences_paused_until, now()), now() + interval '7 days'),
             call_tries = 0
       WHERE record_id = NEW.record_id;
    WHEN 'wrong_number' THEN
      SELECT count(*) INTO v_phones FROM public.crm_record_identifiers i
       WHERE i.record_id = NEW.record_id AND i.kind = 'phone' AND i.bad_at IS NULL;
      v_due := v_today;
      v_next := CASE WHEN v_phones > 0 THEN 'Wrong number: try their other number' ELSE 'Wrong number: find another number, or mark Lost' END;
    WHEN 'not_interested' THEN
      v_due := v_today;
      v_next := 'Not interested: mark Lost or park them';
    WHEN 'demo_booked' THEN
      IF v_pipe = 'hosts' AND v_rec.pipeline = 'hosts' AND v_rec.stage <> 'meeting'
         AND public.crm_demo_stage_allowed(NEW.record_id, 'meeting')
         AND public.crm_stage_proof_allowed(NEW.record_id, 'meeting')
         AND (public.crm_stage_def('hosts', v_rec.stage)->>'pos')::integer < (public.crm_stage_def('hosts', 'meeting')->>'pos')::integer
         AND v_rec.stage <> 'lost' THEN
        UPDATE public.crm_records SET stage = 'meeting', updated_by = COALESCE(NEW.actor_email, 'system'), updated_at = clock_timestamp()
         WHERE id = NEW.record_id;
        INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, from_stage, to_stage, occurred_at, created_at, pipeline)
        VALUES (NEW.record_id, 'stage_move', NEW.actor_email, COALESCE(NEW.via, CASE WHEN NEW.actor_email IS NULL THEN 'system' END),
                'Demo booked on the call.', v_rec.stage, 'meeting', clock_timestamp(), clock_timestamp(), 'hosts')
        RETURNING id INTO v_act;
        v_next := NULL;
      ELSE
        v_next := 'Demo booked on the call: link the booking to the card';
        v_due := v_today;
      END IF;
    ELSE
      RETURN NULL;
  END CASE;

  IF v_pipe = v_rec.pipeline AND (v_next IS NOT NULL OR NEW.call_outcome = 'no_answer') THEN
    UPDATE public.crm_records SET next_action = left(v_next, 200), due_on = v_due, updated_at = clock_timestamp()
     WHERE id = NEW.record_id;
  END IF;
  RETURN NULL;
END;
$function$;

-- ───────────────────────────── the 5-minute sweep ─────────────────────────────
CREATE FUNCTION public.crm_engine_sweep(p_limit integer DEFAULT 5000) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_run uuid; v_start timestamptz := clock_timestamp(); r record; v_n integer := 0; v_err integer := 0; v_moved integer := 0;
  v_counts jsonb;
BEGIN
  INSERT INTO public.crm_engine_runs (kind, started_at) VALUES ('sweep', v_start) RETURNING id INTO v_run;
  -- A first paid order on a Live card moves it to First sale (the proof guard decides).
  FOR r IN SELECT c.id FROM public.crm_records c JOIN public.crm_record_pipelines x ON x.record_id = c.id AND x.pipeline = 'hosts'
            WHERE c.pipeline = 'hosts' AND x.stage = 'live' AND c.deleted_at IS NULL AND c.archived_at IS NULL AND public.crm_engine_paid(c.brand_id) LOOP
    IF public.crm_engine_move(r.id, ARRAY['live'], 'first_sale', 'their first paid order', NULL) THEN v_moved := v_moved + 1; END IF;
  END LOOP;
  FOR r IN
    SELECT q.record_id FROM (
      SELECT x.record_id, n.synced_at FROM public.crm_record_pipelines x
        JOIN public.crm_records c ON c.id = x.record_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
        LEFT JOIN public.crm_next_actions n ON n.record_id = x.record_id
       WHERE x.pipeline = 'hosts' AND x.stage NOT IN ('lost', 'passed')
      UNION
      SELECT n.record_id, n.synced_at FROM public.crm_next_actions n
       WHERE NOT EXISTS (SELECT 1 FROM public.crm_record_pipelines x JOIN public.crm_records c ON c.id = x.record_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
                          WHERE x.record_id = n.record_id AND x.pipeline = 'hosts' AND x.stage NOT IN ('lost', 'passed'))
      UNION
      SELECT w.engine_record_id, NULL FROM public.ops_work_cards w
       WHERE w.engine_record_id IS NOT NULL AND w.status <> 'done' AND w.archived_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.crm_next_actions n WHERE n.card_id = w.id)) q
     ORDER BY q.synced_at NULLS FIRST, q.record_id LIMIT GREATEST(1, p_limit)
  LOOP
    BEGIN
      PERFORM public.crm_next_action_sync(r.record_id);
      v_n := v_n + 1;
    EXCEPTION WHEN others THEN
      v_err := v_err + 1;
    END;
  END LOOP;
  v_counts := jsonb_build_object('cards', v_n, 'errors', v_err, 'first_sale', v_moved,
    'made', (SELECT COALESCE(jsonb_object_agg(k.a, k.n), '{}'::jsonb) FROM (
               SELECT split_part(w.engine_action_key, ':', 1) AS a, count(*) AS n FROM public.ops_work_cards w
                WHERE w.engine_record_id IS NOT NULL AND w.created_at >= now() GROUP BY 1) k),
    'closed', (SELECT count(*) FROM public.ops_work_cards w WHERE w.engine_record_id IS NOT NULL AND w.closed_at >= now()),
    'open_tasks', (SELECT count(*) FROM public.ops_work_cards w WHERE w.engine_record_id IS NOT NULL AND w.status <> 'done' AND w.archived_at IS NULL),
    'overdue', (SELECT count(*) FROM public.crm_next_actions n WHERE n.due_at < now() AND n.action NOT IN ('parked', 'none')));
  UPDATE public.crm_engine_runs SET finished_at = clock_timestamp(), counts = v_counts WHERE id = v_run;
  RETURN jsonb_build_object('run_id', v_run) || v_counts;
END $$;
REVOKE ALL ON FUNCTION public.crm_engine_sweep(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_engine_sweep(integer) TO service_role;

-- ───────────────────────────── escalation ─────────────────────────────
-- When the lead is told about a task: a working day after its due day, at 09:00 in its zone; a task
-- nobody owns, 09:00 on its due day (or the next working day). Due Friday -> Monday 09:00.
CREATE FUNCTION public.crm_engine_tell_at(p_due timestamptz, p_zone text, p_owned boolean) RETURNS timestamptz
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE WHEN p_due IS NULL THEN NULL
              WHEN p_owned THEN public.crm_engine_at(public.crm_4571_working_days_after((p_due AT TIME ZONE p_zone)::date, 1), time '09:00', p_zone)
              WHEN extract(isodow FROM (p_due AT TIME ZONE p_zone)::date) < 6 THEN public.crm_engine_at((p_due AT TIME ZONE p_zone)::date, time '09:00', p_zone)
              ELSE public.crm_engine_at(public.crm_4571_working_days_after((p_due AT TIME ZONE p_zone)::date, 1), time '09:00', p_zone) END
$$;
-- A plain SQL helper: service-role only, like every crm_ helper (the #3802 XA-1 catalog check).
REVOKE ALL ON FUNCTION public.crm_engine_tell_at(timestamptz, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_engine_tell_at(timestamptz, text, boolean) TO service_role;

CREATE FUNCTION public.crm_engine_escalate(p_now timestamptz DEFAULT now()) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  cfg jsonb := public.crm_call_schedule_cfg(); v_lead text := lower(btrim(COALESCE(public.crm_call_schedule_cfg()->>'lead', '')));
  v_run uuid; g record; v_uid uuid; v_id uuid; v_mention uuid; v_body text; v_n integer := 0; v_tasks integer := 0; v_day date;
  v_link text := 'https://admin.usemingla.com/#/work?view=next_up&scope=team&box=overdue';
BEGIN
  IF NOT COALESCE((cfg->>'tasks_on')::boolean, false) OR v_lead = '' THEN
    RETURN jsonb_build_object('skipped', CASE WHEN v_lead = '' THEN 'no_lead' ELSE 'tasks_off' END);
  END IF;
  INSERT INTO public.crm_engine_runs (kind, started_at) VALUES ('escalate', clock_timestamp()) RETURNING id INTO v_run;
  SELECT u.id INTO v_uid FROM auth.users u WHERE lower(btrim(u.email)) = v_lead ORDER BY u.created_at LIMIT 1;
  FOR g IN
    SELECT COALESCE(n.owner_email, '') AS person, array_agg(n.record_id ORDER BY n.due_at) AS ids,
           string_agg(format('%s · %s (%s)', n.title, COALESCE(c.name, 'a host'),
                             CASE WHEN (p_now AT TIME ZONE n.zone)::date - (n.due_at AT TIME ZONE n.zone)::date <= 1 THEN '1 day'
                                  ELSE ((p_now AT TIME ZONE n.zone)::date - (n.due_at AT TIME ZONE n.zone)::date) || ' days' END),
                      ' · ' ORDER BY n.due_at) AS lines,
           count(*) AS n, min(n.zone) AS zone
      FROM public.crm_next_actions n JOIN public.crm_records c ON c.id = n.record_id
     WHERE n.action NOT IN ('parked', 'none') AND n.lead_told_at IS NULL AND n.due_at IS NOT NULL AND n.makes_card
       AND public.crm_engine_tell_at(n.due_at, n.zone, n.owner_email IS NOT NULL) <= p_now
       AND extract(isodow FROM (p_now AT TIME ZONE n.zone)::date) < 6
       AND (p_now AT TIME ZONE n.zone)::time >= time '09:00'
     GROUP BY COALESCE(n.owner_email, '')
  LOOP
    v_day := (p_now AT TIME ZONE g.zone)::date;
    v_body := left(CASE WHEN g.person = '' THEN format('%s %s nobody owns: %s', g.n, CASE WHEN g.n = 1 THEN 'task' ELSE 'tasks' END, g.lines)
                        ELSE format('%s of %s''s actions %s a working day late: %s', g.n, public.ops_name(g.person),
                                    CASE WHEN g.n = 1 THEN 'is' ELSE 'are' END, g.lines) END, 280);
    INSERT INTO public.crm_engine_escalations (lead_email, person, day, record_ids, body)
    VALUES (v_lead, g.person, v_day, g.ids, v_body)
    ON CONFLICT ON CONSTRAINT crm_engine_escalations_one_a_day DO NOTHING
    RETURNING id INTO v_id;
    CONTINUE WHEN v_id IS NULL;   -- this person's message went this morning; the rest go tomorrow
    IF v_uid IS NOT NULL THEN
      INSERT INTO public.team_mentions (source_kind, source_id, actor_user_id, target_user_id, body_excerpt, deep_link, event_kind, push)
      VALUES ('work_due', v_id, NULL, v_uid, v_body, v_link, 'alert', true)
      ON CONFLICT (source_kind, source_id, target_user_id) DO NOTHING
      RETURNING id INTO v_mention;
      IF v_mention IS NOT NULL THEN
        INSERT INTO public.notification_outbox (category_key, user_id, country_code, payload, idempotency_key, status)
        VALUES ('admin.team_mention', v_uid, NULL,
          jsonb_build_object('title', CASE WHEN g.person = '' THEN 'Tasks nobody owns' ELSE public.ops_name(g.person) || '''s late tasks' END,
                             'body', v_body, 'mention_id', v_mention, 'source_kind', 'work_due', 'source_id', v_id, 'deep_link', v_link),
          'admin.team_mention:' || v_mention::text, 'pending')
        ON CONFLICT (idempotency_key) DO NOTHING;
        UPDATE public.crm_engine_escalations SET mention_id = v_mention WHERE id = v_id;
      END IF;
    END IF;
    UPDATE public.crm_next_actions SET lead_told_at = p_now, lead_told_to = v_lead WHERE record_id = ANY (g.ids);
    v_n := v_n + 1; v_tasks := v_tasks + g.n;
  END LOOP;
  UPDATE public.crm_engine_runs SET finished_at = clock_timestamp(), counts = jsonb_build_object('messages', v_n, 'tasks', v_tasks) WHERE id = v_run;
  RETURN jsonb_build_object('messages', v_n, 'tasks', v_tasks);
END $$;
REVOKE ALL ON FUNCTION public.crm_engine_escalate(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_engine_escalate(timestamptz) TO service_role;

-- Copied from 20290114084847_issue_4847_m6_automations.sql; #4847 M42: steps next_actions and escalate.
CREATE OR REPLACE FUNCTION public.outreach_runner_step(p_step text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_on boolean; v_n integer; v_out jsonb;
BEGIN
  SELECT COALESCE((s.value->>'on')::boolean, false) INTO v_on FROM public.ops_settings s WHERE s.key = 'outreach_runner';
  IF NOT COALESCE(v_on, false) THEN
    RETURN jsonb_build_object('step', p_step, 'skipped', 'off');
  END IF;
  IF p_step = 'next_actions' THEN
    v_out := public.crm_engine_sweep(5000);
    RETURN jsonb_build_object('step', p_step, 'done', COALESCE((v_out->>'cards')::integer, 0), 'counts', v_out);
  END IF;
  IF p_step = 'escalate' THEN
    v_out := public.crm_engine_escalate(now());
    RETURN jsonb_build_object('step', p_step, 'done', COALESCE((v_out->>'messages')::integer, 0)) || CASE WHEN v_out ? 'skipped' THEN jsonb_build_object('skipped', v_out->>'skipped') ELSE '{}'::jsonb END;
  END IF;
  v_n := CASE p_step
           WHEN 'automations' THEN public.automation_4847_process_events(200)     -- #4847 M6
           WHEN 'unpark' THEN public.crm_4847_park_returns()
           WHEN 'a_leads' THEN public.crm_4847_a_lead_sweep()
           WHEN 'stale_answers' THEN public.crm_4847_stale_answers()
         END;
  IF v_n IS NULL THEN
    RAISE EXCEPTION 'invalid_step: The runner steps are automations, unpark, a_leads, stale_answers, next_actions and escalate.' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('step', p_step, 'done', v_n);
END;
$function$;

-- ───────────────────────────── Work › Settings › Call schedule ─────────────────────────────
-- Someone on the Admin team (an admin user or a team member), active.
CREATE FUNCTION public.crm_engine_on_team(p_email text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.admin_users u WHERE lower(u.email) = lower(btrim(p_email)) AND u.status = 'active')
      OR EXISTS (SELECT 1 FROM public.admin_team_members m WHERE lower(m.email) = lower(btrim(p_email)) AND m.status = 'active')
$$;
REVOKE ALL ON FUNCTION public.crm_engine_on_team(text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.crm_call_schedule_get() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; cfg jsonb := public.crm_call_schedule_cfg(); v_tomorrow date := public.crm_4571_working_days_after((now() AT TIME ZONE 'Africa/Lagos')::date, 1);
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN jsonb_build_object(
    'config', cfg || jsonb_build_object('lead_name', CASE WHEN cfg->>'lead' IS NOT NULL THEN public.ops_name(cfg->>'lead') END,
                                        'off_by_name', CASE WHEN cfg->>'off_by' IS NOT NULL THEN public.ops_name(cfg->>'off_by') END),
    'team', COALESCE((SELECT jsonb_agg(jsonb_build_object('email', e, 'name', public.ops_name(e), 'lead', e = cfg->>'lead') ORDER BY e = cfg->>'lead' DESC, public.ops_name(e))
                        FROM jsonb_array_elements_text(COALESCE(cfg->'team', '[]')) e), '[]'::jsonb),
    'can_edit', v.via IS NULL AND (public.admin_team_role() IN ('owner', 'admin') OR v.actor_email = cfg->>'lead'),
    'runner_on', COALESCE((SELECT (s.value->>'on')::boolean FROM public.ops_settings s WHERE s.key = 'outreach_runner'), false),
    'nightly', (SELECT jsonb_build_object('at', x.started_at, 'dry_run', x.dry_run, 'counts', x.counts, 'summary', x.summary, 'error', x.error)
                  FROM public.crm_cadence_sweep_runs x ORDER BY x.started_at DESC LIMIT 1),
    'runner', (SELECT jsonb_build_object('at', x.started_at, 'counts', x.counts, 'error', x.error)
                 FROM public.crm_engine_runs x WHERE x.kind = 'sweep' ORDER BY x.started_at DESC LIMIT 1),
    'escalate', (SELECT jsonb_build_object('at', x.started_at, 'counts', x.counts)
                   FROM public.crm_engine_runs x WHERE x.kind = 'escalate' ORDER BY x.started_at DESC LIMIT 1),
    'round_emails', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'on', a.enabled AND a.status = 'on'))
                                FROM public.automations a WHERE a.origin = 'pipeline' AND a.trigger->>'kind' = 'call_outcome'
                                  AND a.trigger->>'outcome' = 'no_answer'), '[]'::jsonb),
    'tomorrow', jsonb_build_object('day', v_tomorrow,
      'people', COALESCE((SELECT jsonb_agg(jsonb_build_object('email', t.owner_email, 'name', COALESCE(public.ops_name(t.owner_email), 'No owner'),
                                   'count', t.n, 'rounds', t.rounds) ORDER BY t.owner_email NULLS LAST)
                            FROM (SELECT n.owner_email, count(*) AS n,
                                         (SELECT jsonb_object_agg(k.r, k.c) FROM (SELECT (n2.meta->>'round') AS r, count(*) AS c FROM public.crm_next_actions n2
                                            WHERE n2.action = 'call_round' AND n2.owner_email IS NOT DISTINCT FROM n.owner_email
                                              AND (n2.due_at AT TIME ZONE n2.zone)::date = v_tomorrow GROUP BY 1) k) AS rounds
                                    FROM public.crm_next_actions n
                                   WHERE n.action IN ('call_round', 'assign') AND (n.due_at AT TIME ZONE n.zone)::date = v_tomorrow
                                   GROUP BY n.owner_email) t), '[]'::jsonb)));
END $$;
REVOKE ALL ON FUNCTION public.crm_call_schedule_get() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_call_schedule_get() TO authenticated, service_role;

CREATE FUNCTION public.crm_call_schedule_set(p_patch jsonb, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v record; v_before jsonb := public.crm_call_schedule_cfg(); v_after jsonb; k text; v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_team jsonb; v_lead text;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  IF NOT (public.admin_team_role() IN ('owner', 'admin') OR v.actor_email = v_before->>'lead') THEN
    RAISE EXCEPTION 'forbidden: Only the owner, an admin or the team lead can change the call schedule.' USING ERRCODE = '42501';
  END IF;
  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' THEN
    RAISE EXCEPTION 'invalid_setting: Nothing to change.' USING ERRCODE = '22023';
  END IF;
  FOR k IN SELECT jsonb_object_keys(p_patch) LOOP
    IF k NOT IN ('on', 'tasks_on', 'rounds', 'gap_days', 'park_days', 'daily_calls', 'lead', 'team') THEN
      RAISE EXCEPTION 'invalid_setting: % is not a call schedule setting.', k USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF p_patch ? 'rounds' AND (p_patch->>'rounds')::integer NOT BETWEEN 1 AND 10 THEN RAISE EXCEPTION 'invalid_setting: Rounds are 1 to 10.' USING ERRCODE = '22023'; END IF;
  IF p_patch ? 'gap_days' AND (p_patch->>'gap_days')::integer NOT BETWEEN 1 AND 5 THEN RAISE EXCEPTION 'invalid_setting: The gap is 1 to 5 working days.' USING ERRCODE = '22023'; END IF;
  IF p_patch ? 'park_days' AND (p_patch->>'park_days')::integer NOT BETWEEN 15 AND 120 THEN RAISE EXCEPTION 'invalid_setting: Park is 15 to 120 days.' USING ERRCODE = '22023'; END IF;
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
        PERFORM cron.unschedule(j.jobid) FROM cron.job j WHERE j.jobname = 'issue_4571_crm_cadence_sweep';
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

-- ───────────────────────────── They replied, by email ─────────────────────────────
CREATE FUNCTION public.crm_4847_email_reply_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_pipe text; v_name text; v_owner text; v_alert uuid;
BEGIN
  SELECT r.pipeline, r.name INTO v_pipe, v_name FROM public.crm_records r WHERE r.id = NEW.record_id AND r.deleted_at IS NULL;
  IF v_pipe IS NULL THEN RETURN NULL; END IF;
  v_owner := (SELECT o.owner_email FROM public.crm_record_owners o WHERE o.record_id = NEW.record_id ORDER BY o.is_main DESC, o.added_at LIMIT 1);
  -- Once per unanswered stretch: keyed on the last email we sent them.
  v_alert := public.crm_4847_alert_raise(NEW.record_id, v_pipe, 'follow_up', left('They replied by email: ' || COALESCE(v_name, 'a host'), 200), now(),
               'email_reply:' || NEW.record_id || ':' || to_char(COALESCE(
                 (SELECT max(e.sent_at) FROM public.crm_email_log e WHERE e.record_id = NEW.record_id AND e.direction = 'outbound'),
                 'epoch'::timestamptz), 'YYYYMMDDHH24MISSUS'),
               jsonb_build_object('verb', 'reply', 'channel', 'email', 'email_log_id', NEW.id, 'thread_id', NEW.thread_id));
  IF v_alert IS NOT NULL AND v_owner IS NOT NULL THEN
    PERFORM public.crm_4847_alert_notify(v_alert, ARRAY[v_owner], 'Email from ' || COALESCE(v_name, 'a host'), COALESCE(NEW.subject, NEW.snippet, 'They replied.'));
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.crm_4847_email_reply_alert() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_email_reply_alert AFTER INSERT ON public.crm_email_log
  FOR EACH ROW WHEN (NEW.direction = 'inbound' AND NEW.record_id IS NOT NULL) EXECUTE FUNCTION public.crm_4847_email_reply_alert();

-- ───────────────────────────── Conversion ─────────────────────────────
CREATE FUNCTION public.crm_conversion(p_days integer DEFAULT 90) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_from timestamptz := CASE WHEN p_days IS NULL OR p_days <= 0 THEN '-infinity'::timestamptz ELSE now() - make_interval(days => p_days) END;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN (
  WITH moves AS (
    SELECT a.record_id, a.to_stage, a.from_stage, a.occurred_at FROM public.crm_activity a
      JOIN public.crm_records c ON c.id = a.record_id AND c.deleted_at IS NULL AND c.pipeline = 'hosts'
     WHERE a.kind = 'stage_move' AND COALESCE(a.pipeline, 'hosts') = 'hosts'
  ), entries AS (
    SELECT m.record_id, m.to_stage AS stage, m.occurred_at AS at_in,
           (SELECT min(m2.occurred_at) FROM moves m2 WHERE m2.record_id = m.record_id AND m2.from_stage = m.to_stage AND m2.occurred_at > m.occurred_at) AS at_out
      FROM moves m WHERE m.occurred_at >= v_from
    UNION ALL   -- a card created in a stage (no move into it) enters at creation
    SELECT c.id, 'prospect', c.created_at,
           (SELECT min(m2.occurred_at) FROM moves m2 WHERE m2.record_id = c.id AND m2.from_stage = 'prospect')
      FROM public.crm_records c WHERE c.pipeline = 'hosts' AND c.deleted_at IS NULL AND c.created_at >= v_from
       AND NOT EXISTS (SELECT 1 FROM moves m3 WHERE m3.record_id = c.id AND m3.to_stage = 'prospect')
  ), now_cards AS (
    SELECT x.stage, count(*) AS n FROM public.crm_record_pipelines x JOIN public.crm_records c ON c.id = x.record_id
     WHERE x.pipeline = 'hosts' AND c.deleted_at IS NULL AND c.archived_at IS NULL GROUP BY x.stage
  ), late AS (
    SELECT n.stage, count(*) AS n FROM public.crm_next_actions n WHERE n.due_at < now() AND n.action NOT IN ('parked', 'none') GROUP BY n.stage
  ), per AS (
    SELECT s.id AS stage, s.label, s.position, s.status,
           COALESCE((SELECT n FROM now_cards WHERE now_cards.stage = s.id), 0) AS cards,
           COALESCE((SELECT n FROM late WHERE late.stage = s.id), 0) AS overdue,
           (SELECT count(*) FROM entries e WHERE e.stage = s.id) AS entered,
           (SELECT count(*) FROM entries e WHERE e.stage = s.id AND e.at_out IS NOT NULL) AS moved,
           (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM e.at_out - e.at_in) / 86400.0)
              FROM entries e WHERE e.stage = s.id AND e.at_out IS NOT NULL) AS median_days
      FROM public.crm_stages s WHERE s.pipeline = 'hosts' AND s.kind = 'stage' AND s.retired_at IS NULL
  )
  SELECT jsonb_build_object('days', p_days, 'from', CASE WHEN v_from = '-infinity'::timestamptz THEN NULL ELSE v_from END,
    'overdue', (SELECT count(*) FROM public.crm_next_actions n WHERE n.due_at < now() AND n.action NOT IN ('parked', 'none')),
    'stuck', (SELECT p.stage FROM per p WHERE p.median_days IS NOT NULL AND p.stage NOT IN ('live','first_sale','selling') ORDER BY p.median_days DESC LIMIT 1),
    'prospect_to_selling', (SELECT CASE WHEN count(*) = 0 THEN NULL ELSE round(100.0 * count(*) FILTER (WHERE EXISTS (
                                    SELECT 1 FROM moves m WHERE m.record_id = c.id AND m.to_stage IN ('first_sale', 'selling'))) / count(*), 1) END
                              FROM public.crm_records c WHERE c.pipeline = 'hosts' AND c.deleted_at IS NULL
                                AND c.created_at >= now() - interval '90 days'),
    'stages', COALESCE((SELECT jsonb_agg(jsonb_build_object('stage', p.stage, 'label', p.label, 'legacy', p.status = 'legacy', 'cards', p.cards,
                                'overdue', p.overdue, 'entered', p.entered, 'moved', p.moved,
                                'median_days', CASE WHEN p.median_days IS NULL THEN NULL ELSE round(p.median_days::numeric, 1) END,
                                'moves_on', CASE WHEN p.entered = 0 THEN NULL ELSE round(100.0 * p.moved / p.entered) END) ORDER BY p.position)
                          FROM per p WHERE p.status <> 'legacy' OR p.cards > 0), '[]'::jsonb))
  );
END $$;
REVOKE ALL ON FUNCTION public.crm_conversion(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_conversion(integer) TO authenticated, service_role;

COMMIT;
