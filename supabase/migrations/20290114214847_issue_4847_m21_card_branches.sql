-- #4847 M21 (P7): branch steps in the card automation builder (S23, carried from P5).
--
-- A card automation (Automations page) may now split into Yes and No paths on:
--   opened_last / clicked_last   the last email of this run was opened / clicked (as before, #4452)
--   booked                       a demo was linked to the card since the run started (a card run reads the card)
--   replied                      an inbound touch or email on the card since the run started
--   uploads_done                 every item of the card's "What we need" upload link is done (S10)
--   grade                        the card's grade in the run's pipeline is A, B or C
-- Each condition is evaluated when the run reaches the branch (forms_walk_path), so a later reply or upload changes the
-- path from that point on. A form run (no card) reads replied, uploads_done and grade as false.
--
-- MINGLA-INVARIANT: I-CARD-BRANCH-READS-THE-CARD | issue #4847 | a card automation's branch is decided from the card's own
--   data at the moment the run reaches it. Test: issue_4847_card_branches.implementor.pg17.test.sql.
--
-- Rollback: re-run automation_validate_flow from 20290114084847_issue_4847_m6_automations.sql and forms_branch_true from
-- 20280712024452_issue_4452_automations.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- Copied from 20290114084847_issue_4847_m6_automations.sql; #4847 M21: the card branch conditions.
CREATE OR REPLACE FUNCTION public.automation_validate_flow(p_flow jsonb, p_pipeline text) RETURNS jsonb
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
              -- #4847 M21: a card branch reads the last email, a demo booked, a reply, the five uploads or the grade.
              AND COALESCE(s->'cond'->>'on', '') IN ('opened_last','clicked_last','booked','replied','uploads_done','grade')
              AND COALESCE(s->'cond'->>'op', '') IN ('is','is_not')
              AND (s->'cond'->>'on' <> 'grade' OR COALESCE(s->'cond'->>'value', '') IN ('A','B','C'))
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

-- Copied from 20280712024452_issue_4452_automations.sql; #4847 M21: booked reads the card on a card run; replied,
-- uploads_done and grade are new.
CREATE OR REPLACE FUNCTION public.forms_branch_true(p_cond jsonb, p_run_id uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_run public.form_automation_runs;
  v_sub public.form_submissions;
  v_val jsonb;
  v_has boolean;
  v_last public.form_automation_sends;
BEGIN
  SELECT * INTO v_run FROM public.form_automation_runs WHERE id = p_run_id;
  SELECT * INTO v_sub FROM public.form_submissions WHERE id = v_run.submission_id;
  CASE p_cond->>'on'
    WHEN 'answer' THEN
      v_val := v_sub.answers->(p_cond->>'field_key');
      v_has := CASE WHEN jsonb_typeof(v_val) = 'array' THEN v_val @> jsonb_build_array(p_cond->'value')
                    ELSE COALESCE(v_val = p_cond->'value', false) END;
    WHEN 'lead_label' THEN
      v_has := v_sub.lead_label = p_cond->>'value';
    WHEN 'booked' THEN
      v_has := CASE WHEN v_run.record_id IS NOT NULL THEN                                              -- #4847 M21: a card run
                 EXISTS (SELECT 1 FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
                          WHERE d.record_id = v_run.record_id AND k.created_at >= v_run.started_at AND k.status IN ('booked','moved'))
               ELSE EXISTS (SELECT 1 FROM public.book_call_leads k
                             WHERE lower(btrim(k.email)) = v_sub.email AND k.created_at >= v_run.started_at) END;
    -- #4847 M21: card runs only (a form run has no card yet: false).
    WHEN 'replied' THEN
      v_has := v_run.record_id IS NOT NULL AND (
        EXISTS (SELECT 1 FROM public.crm_activity a WHERE a.record_id = v_run.record_id AND a.kind = 'touch'
                   AND a.direction = 'inbound' AND a.occurred_at >= v_run.started_at)
        OR EXISTS (SELECT 1 FROM public.crm_email_log e WHERE e.record_id = v_run.record_id AND e.direction = 'inbound'
                      AND e.sent_at >= v_run.started_at));
    WHEN 'uploads_done' THEN
      v_has := v_run.record_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.crm_upload_tokens t WHERE t.record_id = v_run.record_id
           AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t.items) i WHERE NOT COALESCE((i->>'done')::boolean, false)));
    WHEN 'grade' THEN
      v_has := v_run.record_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.crm_record_pipelines x WHERE x.record_id = v_run.record_id
           AND x.pipeline = COALESCE(v_run.pipeline, (SELECT c.pipeline FROM public.crm_records c WHERE c.id = v_run.record_id))
           AND x.grade = p_cond->>'value');
    ELSE
      SELECT * INTO v_last FROM public.form_automation_sends s
       WHERE s.run_id = p_run_id AND s.status = 'sent' AND s.email_kind <> 'team_alert'
       ORDER BY s.sent_at DESC NULLS LAST LIMIT 1;
      v_has := CASE WHEN p_cond->>'on' = 'opened_last' THEN v_last.opened_at IS NOT NULL
                    ELSE v_last.clicked_at IS NOT NULL END;
  END CASE;
  IF p_cond->>'op' = 'is_not' THEN RETURN NOT COALESCE(v_has, false); END IF;
  RETURN COALESCE(v_has, false);
END;
$fn$;

COMMIT;
