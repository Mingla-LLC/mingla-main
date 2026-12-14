-- #4847 M20 (P7, U10): the Forms qualifier block (S20, S22.12 to S22.14).
--
-- A form may carry ONE field of type "qualifier" (Host and Creator forms only): it asks a grading rubric's
-- questions, either for one ICP (mode fixed, icp = the ICP's id) or after "what do you run" (mode ask).
--
--   forms_validate_definition / forms_validate_answers   the SQL mirror of formsContract.ts (I-4452-ONE-FORM-RULESET):
--     wrappers over whatever is current (the #4640 / #4238 pattern); the definition vectors in
--     issue_4452_forms_core T-1.9b and the answer vectors in issue_4847_forms_qualifier prove the same codes.
--   forms_4847_qualifier_public(field, audience)          the public form data for the block: the ICP(s) and each
--     one's live rubric questions (form wording, answer keys and labels). Never points, cut-offs or a grade.
--   site_public_form (copied from 20281218004238)        each qualifier field carries that block; STABLE now (it
--     reads the rubrics).
--   forms_4847_qualify_submission(submission, new_card)  the server scores a routed submission: the picked ICP
--     becomes the card's main ICP when the submission made the card or it has none, and the answers to that rubric's live questions are saved
--     (source form) and re-scored. Anything the rubric does not ask is ignored. Never blocks routing.
--   forms_route_submission (copied from M14)             calls it once the card is known.
--   forms_default_definition (wrapper)                   new Host and Creator forms save unfinished answers and
--     make a pipeline card by default (Q20).
--
-- MINGLA-INVARIANT: I-FORMS-QUALIFIER-SCORED-ON-SERVER | issue #4847 | a form's qualifier answers are scored only by the
--   server against the rubric's live version (points sent by a page are never read), and the visitor's page never
--   receives points or a grade. Test: issue_4847_forms_qualifier.implementor.pg17.test.sql.
--
-- Rollback: DROP FUNCTION forms_validate_definition(jsonb), forms_validate_answers(jsonb, jsonb, date) and rename the
-- *_pre_qualifier functions back; re-run site_public_form from 20281218004238_issue_4238_host_demo_booker_window.sql and
-- forms_route_submission from 20290114114847_issue_4847_m14_doors_rotation_scheduler.sql; DROP the forms_4847_* functions.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. The contract's SQL mirror
-- ---------------------------------------------------------------------------
ALTER FUNCTION public.forms_validate_definition(jsonb) RENAME TO forms_validate_definition_pre_qualifier;
CREATE FUNCTION public.forms_validate_definition(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_fields jsonb := CASE WHEN jsonb_typeof(p) = 'object' AND jsonb_typeof(p->'fields') = 'array' THEN p->'fields' END;
  v_base jsonb := p;
  v jsonb;
  v_err jsonb;
  v_f jsonb;
  v_i integer;
  v_q integer := 0;
  v_known text[] := ARRAY['name','email','phone','short','long','single','multi','dropdown','social','date','consent','qualifier'];
BEGIN
  -- The base rules see a qualifier as a plain text field (label, help, required, locked, options, show_if are shared).
  IF v_fields IS NOT NULL THEN
    v_base := jsonb_set(p, '{fields}', (
      SELECT COALESCE(jsonb_agg(CASE WHEN jsonb_typeof(f) = 'object' AND f->>'type' = 'qualifier'
                                     THEN (f - 'mode' - 'icp') || '{"type":"short"}'::jsonb ELSE f END ORDER BY o), '[]'::jsonb)
        FROM jsonb_array_elements(v_fields) WITH ORDINALITY t(f, o)));
  END IF;
  v := public.forms_validate_definition_pre_qualifier(v_base);
  v_err := COALESCE(v->'errors', '[]'::jsonb);
  IF v_fields IS NOT NULL AND jsonb_array_length(v_fields) BETWEEN 1 AND 40 THEN
    FOR v_f, v_i IN SELECT f, (o - 1)::integer FROM jsonb_array_elements(v_fields) WITH ORDINALITY t(f, o) LOOP
      CONTINUE WHEN jsonb_typeof(v_f) <> 'object' OR NOT (COALESCE(v_f->>'type', '') = ANY (v_known));
      IF v_f->>'type' = 'qualifier' THEN
        v_q := v_q + 1;
        IF p->>'audience' IS DISTINCT FROM 'host' AND p->>'audience' IS DISTINCT FROM 'creator' THEN
          v_err := v_err || jsonb_build_object('path', format('fields[%s].type', v_i), 'code', 'qualifier_audience');
        END IF;
        IF v_f->'mode' = '"fixed"'::jsonb THEN
          IF jsonb_typeof(v_f->'icp') IS DISTINCT FROM 'string' OR v_f->>'icp' !~ '^[a-z][a-z0-9_]{1,39}$' THEN
            v_err := v_err || jsonb_build_object('path', format('fields[%s].icp', v_i), 'code', 'bad_qualifier');
          END IF;
        ELSIF v_f->'mode' = '"ask"'::jsonb THEN
          IF v_f ? 'icp' THEN
            v_err := v_err || jsonb_build_object('path', format('fields[%s].icp', v_i), 'code', 'bad_qualifier');
          END IF;
        ELSE
          v_err := v_err || jsonb_build_object('path', format('fields[%s].mode', v_i), 'code', 'bad_qualifier');
        END IF;
      ELSIF v_f ? 'mode' OR v_f ? 'icp' THEN
        v_err := v_err || jsonb_build_object('path', format('fields[%s].mode', v_i), 'code', 'bad_qualifier');
      END IF;
    END LOOP;
    IF v_q > 1 AND NOT v_err @> '[{"path":"fields","code":"duplicate_singleton"}]'::jsonb THEN
      v_err := v_err || '{"path":"fields","code":"duplicate_singleton"}'::jsonb;
    END IF;
  END IF;
  RETURN jsonb_build_object('ok', jsonb_array_length(v_err) = 0, 'errors', v_err);
END;
$$;
REVOKE ALL ON FUNCTION public.forms_validate_definition(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forms_validate_definition(jsonb) TO authenticated, service_role;
COMMENT ON FUNCTION public.forms_validate_definition(jsonb) IS
  '#4847 U10: forms_validate_definition_pre_qualifier plus the qualifier block (one per form, Host or Creator, fixed to an ICP or asking).';

-- The SQL mirror of formsContract.ts qualifierOf: {icp, answers} or {code}.
CREATE FUNCTION public.forms_4847_qualifier_value(p_field jsonb, p_v jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_icp text; v_raw jsonb; v_ans jsonb := '{}'::jsonb; v_k text; v_a jsonb; v_n integer := 0;
BEGIN
  IF jsonb_typeof(p_v) IS DISTINCT FROM 'object' THEN RETURN '{"code":"invalid"}'::jsonb; END IF;
  IF p_field->'mode' = '"fixed"'::jsonb THEN
    IF p_v ? 'icp' AND jsonb_typeof(p_v->'icp') <> 'null' AND (p_v->'icp') IS DISTINCT FROM (p_field->'icp') THEN
      RETURN '{"code":"invalid"}'::jsonb;
    END IF;
    v_icp := CASE WHEN jsonb_typeof(p_field->'icp') = 'string' THEN p_field->>'icp' END;
  ELSIF p_v ? 'icp' AND jsonb_typeof(p_v->'icp') <> 'null' THEN
    IF jsonb_typeof(p_v->'icp') <> 'string' OR p_v->>'icp' !~ '^[a-z][a-z0-9_]{1,39}$' THEN RETURN '{"code":"invalid"}'::jsonb; END IF;
    v_icp := p_v->>'icp';
  END IF;
  v_raw := CASE WHEN NOT (p_v ? 'answers') OR jsonb_typeof(p_v->'answers') = 'null' THEN '{}'::jsonb ELSE p_v->'answers' END;
  IF jsonb_typeof(v_raw) <> 'object' THEN RETURN '{"code":"invalid"}'::jsonb; END IF;
  FOR v_k, v_a IN SELECT e.key, e.value FROM jsonb_each(v_raw) e LOOP
    v_n := v_n + 1;
    IF v_k !~ '^[a-z][a-z0-9_]{0,59}$' OR jsonb_typeof(v_a) <> 'string' OR (v_a #>> '{}') !~ '^[a-z0-9][a-z0-9_]{0,39}$' THEN
      RETURN '{"code":"invalid"}'::jsonb;
    END IF;
    v_ans := v_ans || jsonb_build_object(v_k, v_a);
  END LOOP;
  IF v_n > 20 THEN RETURN '{"code":"invalid"}'::jsonb; END IF;
  IF p_field->'required' = 'true'::jsonb AND (v_icp IS NULL OR v_n = 0) THEN RETURN '{"code":"required"}'::jsonb; END IF;
  RETURN jsonb_build_object('icp', v_icp, 'answers', v_ans);
END;
$$;
REVOKE ALL ON FUNCTION public.forms_4847_qualifier_value(jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forms_4847_qualifier_value(jsonb, jsonb) TO authenticated, service_role;

ALTER FUNCTION public.forms_validate_answers(jsonb, jsonb, date) RENAME TO forms_validate_answers_pre_qualifier;
CREATE FUNCTION public.forms_validate_answers(p_def jsonb, p_answers jsonb, p_today date) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_fields jsonb := CASE WHEN jsonb_typeof(p_def->'fields') = 'array' THEN p_def->'fields' ELSE '[]'::jsonb END;
  v_qkeys text[];
  v jsonb;
  v_err jsonb;
  v_vals jsonb;
  v_f jsonb;
  v_v jsonb;
  v_r jsonb;
BEGIN
  SELECT COALESCE(array_agg(f->>'key'), ARRAY[]::text[]) INTO v_qkeys
    FROM jsonb_array_elements(v_fields) f WHERE jsonb_typeof(f) = 'object' AND f->>'type' = 'qualifier';
  IF cardinality(v_qkeys) = 0 OR p_answers IS NULL OR jsonb_typeof(p_answers) <> 'object' OR octet_length(p_answers::text) > 20480 THEN
    RETURN public.forms_validate_answers_pre_qualifier(p_def, p_answers, p_today);
  END IF;
  -- The base rules without the qualifier fields and their answers.
  v := public.forms_validate_answers_pre_qualifier(
         jsonb_set(p_def, '{fields}', (SELECT COALESCE(jsonb_agg(f ORDER BY o), '[]'::jsonb)
                                          FROM jsonb_array_elements(v_fields) WITH ORDINALITY t(f, o)
                                         WHERE NOT (jsonb_typeof(f) = 'object' AND f->>'type' = 'qualifier'))),
         p_answers - v_qkeys, p_today);
  v_err := COALESCE(v->'errors', '[]'::jsonb);
  v_vals := '{}'::jsonb;
  FOR v_f IN SELECT f FROM jsonb_array_elements(v_fields) WITH ORDINALITY t(f, o) WHERE jsonb_typeof(f) = 'object' AND f->>'type' = 'qualifier' ORDER BY o LOOP
    CONTINUE WHEN NOT public.forms_field_visible(v_fields, v_f, p_answers);
    v_v := p_answers->(v_f->>'key');
    IF v_v IS NULL OR jsonb_typeof(v_v) = 'null'
       OR (jsonb_typeof(v_v) = 'string' AND public.forms_clean_text(v_v #>> '{}', false) = '')
       OR (jsonb_typeof(v_v) = 'array' AND jsonb_array_length(v_v) = 0) THEN
      IF v_f->'required' = 'true'::jsonb THEN v_err := v_err || jsonb_build_object('key', v_f->>'key', 'code', 'required'); END IF;
      CONTINUE;
    END IF;
    v_r := public.forms_4847_qualifier_value(v_f, v_v);
    IF v_r ? 'code' THEN v_err := v_err || jsonb_build_object('key', v_f->>'key', 'code', v_r->>'code');
    ELSE v_vals := v_vals || jsonb_build_object(v_f->>'key', v_r); END IF;
  END LOOP;
  IF jsonb_array_length(v_err) > 0 THEN
    RETURN jsonb_build_object('ok', false,
      'errors', (SELECT jsonb_agg(e ORDER BY e->>'key' COLLATE "C", e->>'code' COLLATE "C") FROM jsonb_array_elements(v_err) e),
      'values', '{}'::jsonb, 'email', NULL, 'name', NULL, 'first_name', NULL, 'phone_e164', NULL, 'phone_country', NULL, 'consent', false);
  END IF;
  RETURN jsonb_set(v, '{values}', COALESCE(v->'values', '{}'::jsonb) || v_vals);
END;
$$;
REVOKE ALL ON FUNCTION public.forms_validate_answers(jsonb, jsonb, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forms_validate_answers(jsonb, jsonb, date) TO authenticated, service_role;
COMMENT ON FUNCTION public.forms_validate_answers(jsonb, jsonb, date) IS
  '#4847 U10: forms_validate_answers_pre_qualifier plus the qualifier answer (forms_4847_qualifier_value, the mirror of qualifierOf).';

-- ---------------------------------------------------------------------------
-- 2. The public form data for the block (never points, cut-offs or a grade)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.forms_4847_qualifier_public(p_field jsonb, p_audience text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object('choices', COALESCE((
    SELECT jsonb_agg(jsonb_build_object('icp', i.id, 'label', i.label,
             'questions', (SELECT COALESCE(jsonb_agg(jsonb_build_object('key', q->>'key', 'wording', q->>'form_wording',
                                     'answers', (SELECT jsonb_agg(jsonb_build_object('key', a->>'key', 'label', a->>'label')) FROM jsonb_array_elements(q->'answers') a))
                                     ORDER BY (q->>'order')::integer), '[]'::jsonb)
                             FROM jsonb_array_elements(public.grading_4847_version_json(r.live_version_id)->'questions') q))
           ORDER BY i.position, i.id)
      FROM public.crm_icps i JOIN public.grading_rubrics r ON r.pipeline = i.pipeline AND r.icp = i.id AND r.live_version_id IS NOT NULL
     WHERE i.pipeline = CASE p_audience WHEN 'creator' THEN 'creators' ELSE 'hosts' END AND i.retired_at IS NULL
       AND (p_field->>'mode' = 'ask' OR i.id = p_field->>'icp')), '[]'::jsonb))
$$;
REVOKE ALL ON FUNCTION public.forms_4847_qualifier_public(jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forms_4847_qualifier_public(jsonb, text) TO service_role;

-- Copied from 20281218004238_issue_4238_host_demo_booker_window.sql; #4847 M20: a qualifier field carries its
-- block (STABLE: it reads the rubrics).
CREATE OR REPLACE FUNCTION public.site_public_form(p_def jsonb) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'v', p_def->'v',
    'audience', p_def->'audience',
    'fields', CASE WHEN jsonb_typeof(p_def->'fields') = 'array' THEN (                                 -- #4847 M20
      SELECT COALESCE(jsonb_agg(CASE WHEN jsonb_typeof(f) = 'object' AND f->>'type' = 'qualifier'
                                     THEN f || jsonb_build_object('qualifier', public.forms_4847_qualifier_public(f, p_def->>'audience'))
                                     ELSE f END ORDER BY o), '[]'::jsonb)
        FROM jsonb_array_elements(p_def->'fields') WITH ORDINALITY t(f, o)) ELSE p_def->'fields' END,
    'design', p_def->'design',
    'own_page', p_def->'own_page',
    'prefill', p_def->'prefill',
    'ads', jsonb_build_object(
      'lead_on', p_def->'ads'->'lead_on',
      'goal', p_def->'ads'->'goal'),
    'after_submit', CASE
      WHEN jsonb_typeof(p_def->'after_submit') = 'object' THEN
        jsonb_strip_nulls(jsonb_build_object(
          'action', p_def->'after_submit'->'action',
          'scheduler_key', CASE WHEN p_def->'after_submit'->>'action' = 'book_call'
            THEN p_def->'after_submit'->'scheduler_key' END,
          'url', CASE WHEN p_def->'after_submit'->>'action' = 'link'
            THEN p_def->'after_submit'->'url' END,
          'icp', CASE WHEN jsonb_typeof(p_def->'after_submit'->'booking_defaults'->'icp') = 'string'
                       AND p_def->'after_submit'->'booking_defaults'->>'icp'
                           IN ('events','trips','experiences','restaurants','hotels','art','play','other')
            THEN p_def->'after_submit'->'booking_defaults'->'icp' END))
      ELSE NULL
    END,
    'capture', CASE WHEN p_def->'capture'->'unfinished' = 'true'::jsonb
      THEN jsonb_build_object('unfinished', true) END))
$$;

-- ---------------------------------------------------------------------------
-- 3. The server scores a routed submission
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.forms_4847_qualify_submission(p_submission uuid, p_new_card boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE s public.form_submissions; v_def jsonb; f jsonb; v_val jsonb; v_pipe text; v_icp text; v_main text; rb public.grading_rubrics;
        v_q jsonb; v_keep jsonb := '{}'::jsonb; v_res jsonb; v_key text;
BEGIN
  SELECT * INTO s FROM public.form_submissions x WHERE x.id = p_submission;
  IF NOT FOUND OR s.crm_record_id IS NULL OR s.is_test THEN RETURN jsonb_build_object('status', 'skipped'); END IF;
  SELECT v.definition INTO v_def FROM public.form_versions v WHERE v.id = s.form_version_id;
  SELECT x INTO f FROM jsonb_array_elements(v_def->'fields') x WHERE x->>'type' = 'qualifier' LIMIT 1;
  IF f IS NULL THEN RETURN jsonb_build_object('status', 'no_qualifier'); END IF;
  v_val := s.answers->(f->>'key');
  IF jsonb_typeof(v_val) IS DISTINCT FROM 'object' THEN RETURN jsonb_build_object('status', 'not_answered'); END IF;
  v_pipe := CASE v_def->>'audience' WHEN 'creator' THEN 'creators' ELSE 'hosts' END;
  v_icp := COALESCE(CASE WHEN f->>'mode' = 'fixed' THEN f->>'icp' END, v_val->>'icp');
  IF v_icp IS NULL OR NOT EXISTS (SELECT 1 FROM public.crm_icps i WHERE i.pipeline = v_pipe AND i.id = v_icp AND i.retired_at IS NULL) THEN
    RETURN jsonb_build_object('status', 'unknown_icp');
  END IF;
  -- The picked ICP becomes the card's main one when this submission made the card (it beats the door's default) or
  -- the card has none; an existing card's ICP is never changed here.
  SELECT x.icp INTO v_main FROM public.crm_record_icps x WHERE x.record_id = s.crm_record_id AND x.pipeline = v_pipe AND x.is_main;
  IF v_main IS NULL OR (p_new_card AND v_main IS DISTINCT FROM v_icp) THEN
    PERFORM public.crm_4847_record_icp_set_core(s.crm_record_id, v_pipe, ARRAY[v_icp], v_icp, 'forms@usemingla.com');
    v_main := v_icp;
  END IF;
  -- Only answers to the questions of the card's main ICP's live rubric, with an answer that question has.
  SELECT * INTO rb FROM public.grading_rubrics r WHERE r.pipeline = v_pipe AND r.icp = v_main;
  IF rb.live_version_id IS NULL THEN RETURN jsonb_build_object('status', 'no_rubric', 'icp', v_main); END IF;
  FOR v_q IN SELECT q FROM jsonb_array_elements(public.grading_4847_version_json(rb.live_version_id)->'questions') q LOOP
    v_key := v_q->>'key';
    IF jsonb_typeof(v_val->'answers'->v_key) = 'string'
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_q->'answers') a WHERE a->>'key' = v_val->'answers'->>v_key) THEN
      v_keep := v_keep || jsonb_build_object(v_key, v_val->'answers'->>v_key);
    END IF;
  END LOOP;
  IF v_keep = '{}'::jsonb THEN RETURN jsonb_build_object('status', 'nothing_to_score', 'icp', v_main); END IF;
  v_res := public.crm_4847_answers_save_core(s.crm_record_id, v_pipe, v_keep, 'form', NULL, 'forms@usemingla.com',
             left('form-' || COALESCE((SELECT x.key FROM public.forms x WHERE x.id = s.form_id), 'form'), 40));
  RETURN jsonb_build_object('status', 'scored', 'icp', v_main, 'saved', v_res->'saved', 'grade', v_res->'grade');
END;
$$;
REVOKE ALL ON FUNCTION public.forms_4847_qualify_submission(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forms_4847_qualify_submission(uuid, boolean) TO service_role;

-- Copied from 20290114114847_issue_4847_m14_doors_rotation_scheduler.sql; #4847 M20: once the card is known, the
-- qualifier answers are scored (in its own sub-transaction: a scoring failure never blocks routing).
CREATE OR REPLACE FUNCTION public.forms_route_submission(p_submission_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_s public.form_submissions;
  v_f public.forms;
  v_def jsonb;
  v_card jsonb;
  v_pipeline text;
  v_owners jsonb := '[]'::jsonb;
  v_owner jsonb;
  v_pick text;
  v_fields jsonb;
  v_res jsonb;
  v_rec uuid;
  v_status text;
  v_icp text;
  v_idents jsonb;
  v_qual jsonb;                                         -- #4847 M20
BEGIN
  SELECT * INTO v_s FROM public.form_submissions WHERE id = p_submission_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'submission_not_found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_f FROM public.forms WHERE id = v_s.form_id;
  SELECT definition INTO v_def FROM public.form_versions WHERE id = v_s.form_version_id;
  v_card := v_def->'routing'->'card';
  IF v_s.is_test OR v_card->'on' IS DISTINCT FROM 'true'::jsonb THEN
    UPDATE public.form_submissions SET routing_status = 'lead_only', updated_at = now() WHERE id = p_submission_id;
    RETURN jsonb_build_object('routing_status', 'lead_only');
  END IF;
  v_pipeline := v_card->>'pipeline';
  v_owner := v_def->'routing'->'owner';
  IF v_owner->>'mode' = 'person' THEN
    v_owners := jsonb_build_array(lower(v_owner->'emails'->>0));
  ELSIF v_owner->>'mode' = 'round_robin' THEN
    -- #4847 M14: round robin reads the country's lead rotation (S38, the P2 rotation): paused
    -- people are skipped and two leads in one second go to two people. No country (no
    -- phone country and no Nigeria or US time zone): no owner, the card waits in Up for grabs (Q4).
    v_pick := public.crm_rotation_next(public.crm_4847_submission_country(v_s), false);
    v_owners := CASE WHEN v_pick IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(v_pick) END;
  END IF;
  -- #4847 M14: the ICP comes from the doors table (crm_icp_doors), not a list in code.
  v_icp := public.crm_4847_door_icp(CASE WHEN v_pipeline = 'creators' THEN 'form_creator' ELSE 'form_icp' END,
                                    COALESCE(v_s.answers->>'icp', ''), v_pipeline);
  v_idents := jsonb_build_array(jsonb_build_object('kind', 'email', 'value', v_s.email));
  IF v_s.phone_e164 IS NOT NULL THEN
    v_idents := v_idents || jsonb_build_object('kind', 'phone', 'value', v_s.phone_e164);
  END IF;
  v_fields := jsonb_build_object(
    'name', COALESCE(v_s.name, split_part(v_s.email, '@', 1)),
    'contact', v_s.email, 'channel', 'email',
    'source', 'inbound',
    'icp', v_icp, 'identifiers', v_idents, 'owners', v_owners);
  BEGIN
    v_res := public.crm_record_create_core(v_pipeline, v_fields, 'forms@usemingla.com', left('form-' || v_f.key, 40));
    IF v_res->>'status' = 'created' THEN
      v_rec := (v_res->'record'->>'id')::uuid;
      v_status := 'routed';
      INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
      VALUES (v_rec, 'note', 'forms@usemingla.com', left('form-' || v_f.key, 40),
              left(format('Came from the form ''%s'' on %s', v_f.name, v_s.page_path), 4000), now(), now());
    ELSE
      v_rec := (v_res->'existing'->>'id')::uuid;
      v_status := 'noted_existing';
      INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
      VALUES (v_rec, 'note', 'forms@usemingla.com', left('form-' || v_f.key, 40),
              left(format('Sent the form ''%s'' from %s', v_f.name, v_s.page_path), 4000), now(), now());
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- The submission still stands; staff can Add to pipeline from Leads.
    RAISE WARNING '[forms_route_submission] failed sub=% sqlstate=%', p_submission_id, SQLSTATE;
    UPDATE public.form_submissions SET routing_status = 'failed', updated_at = now() WHERE id = p_submission_id;
    RETURN jsonb_build_object('routing_status', 'failed');
  END;
  UPDATE public.form_submissions SET routing_status = v_status, crm_record_id = v_rec, updated_at = now()
   WHERE id = p_submission_id;
  -- A1.3: link the person's lead to the card (M5), unless it is already linked.
  IF to_regclass('public.leads') IS NOT NULL THEN
    UPDATE public.leads SET crm_record_id = v_rec, crm_pipeline = v_pipeline, updated_at = now()
     WHERE email_key = v_s.email AND crm_record_id IS NULL;
  END IF;
  -- #4847 M20: the qualifier answers, scored on the server.
  BEGIN
    v_qual := public.forms_4847_qualify_submission(p_submission_id, v_status = 'routed');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[forms_route_submission] qualifier not scored sub=% sqlstate=%', p_submission_id, SQLSTATE;
    v_qual := jsonb_build_object('status', 'failed');
  END;
  RETURN jsonb_build_object('routing_status', v_status, 'crm_record_id', v_rec, 'qualifier', v_qual->>'status');
END;
$fn$;
REVOKE ALL ON FUNCTION public.forms_route_submission(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forms_route_submission(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. New Host and Creator forms: unfinished answers saved and the pipeline card on by default (U10, Q20)
-- ---------------------------------------------------------------------------
-- Extends whatever forms_default_definition is current (the #4640 pattern). Locals keep both off (no Locals
-- pipeline in crm_records; the contract refuses a card on a Local form, R-25).
ALTER FUNCTION public.forms_default_definition(text, text) RENAME TO forms_default_definition_pre_4847;
CREATE FUNCTION public.forms_default_definition(p_audience text, p_template text) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN p_audience IN ('host','creator')
              THEN public.forms_default_definition_pre_4847(p_audience, p_template)
                   || jsonb_build_object('capture', jsonb_build_object('unfinished', true),
                                         'routing', jsonb_build_object('card', jsonb_build_object('on', true,
                                           'pipeline', CASE p_audience WHEN 'creator' THEN 'creators' ELSE 'hosts' END)))
              ELSE public.forms_default_definition_pre_4847(p_audience, p_template) END
$$;
REVOKE ALL ON FUNCTION public.forms_default_definition(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forms_default_definition(text, text) TO authenticated, service_role;
COMMENT ON FUNCTION public.forms_default_definition(text, text) IS
  '#4847 U10: forms_default_definition_pre_4847 plus, for Host and Creator forms, capture.unfinished on and the pipeline card on (Q20).';

COMMIT;
