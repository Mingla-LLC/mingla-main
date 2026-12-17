-- issue #4847 M53 (20290204104847_issue_4847_m53_flows_admin_reads.sql), Flows build stage S4 (Admin builder).
--
-- Read-only RPCs the Admin Flows screens need. No table, column or trigger is changed, so the #3802 counts stay as
-- they are: every new function here is named flows_* (no crm_ function or table is added). One existing read is
-- redefined (final test P2-1): crm_record_get also returns the card's grade.
--   flows_answer_lines(version, answers)   (internal) a response's answers as {question, answer} words (final test P2-3)
--   flows_did_not_book(...)                (internal) reached a Booking ending and did not book (final test P3)
--   flows_response_state(...)              (internal) retest P2-A: a flow response that stopped partway is not finished
--   flows_card_booking_since(card, since)  (internal) final gate 4: a demo booked on the response's card from any path
--   flows_step_word(version, step)         (internal) retest P2-B: a step in words, never its id
--   flows_icp_word(icp, choices)           (internal) retest P2-B: a host type in words, never its key
--
--   flows_read_gate()                  who may read: the Website area, or anyone who works the pipelines (CRM)
--   flows_list(p_status)               the Flows list: made of, shows on, 7-day numbers, status (forms and flows both)
--   flows_responses_list(filters,...)  Responses (gap 1): finished, unfinished, no card yet, phone only; over flow_responses
--   flows_response_detail(p_response)  one response: answers, timeline, grade, path, ad, card link
--   flows_results(p_form, p_days)      funnel by step, grade split, by source
--   flows_versions(p_form)             History: who, when, reason, definition (to compare and restore as a draft)
--   flows_card_tokens(p_record)        the outreach links issued for a card (never the token, never its hash)
--   flows_leads_waiting(p_scope)       Next up: open A-lead and follow-up alerts on cards that came in through a flow
--
-- Nothing here writes. Link issue and revoke already exist (M51: flow_token_issue, flow_token_revoke, CRM area, with a
-- reason and an audit entry); restoring a version as a draft uses admin_flow_save_draft (Website area, with a reason).
--
-- ROLLBACK:
--   DROP FUNCTION public.flows_leads_waiting(text), public.flows_card_tokens(uuid), public.flows_versions(uuid),
--     public.flows_results(uuid, integer), public.flows_response_detail(uuid), public.flows_responses_list(jsonb, integer, integer),
--     public.flows_list(text), public.flows_read_gate(), public.flows_answer_lines(uuid,jsonb),
--     public.flows_did_not_book(uuid,text,text,text), public.flows_response_state(uuid,text,text,text,timestamptz),
--     public.flows_card_booking_since(uuid,timestamptz),
--     public.flows_step_word(uuid,text), public.flows_icp_word(text,jsonb); re-run crm_record_get from 20290115064847.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.flows_read_gate() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501'; END IF;
  IF public.forms_can_view() THEN RETURN; END IF;
  BEGIN
    PERFORM public.crm_ctx();
    RETURN;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501';
END;
$fn$;
REVOKE ALL ON FUNCTION public.flows_read_gate() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.flows_read_gate() TO authenticated, service_role;

-- The Flows list. `made_of` is the step types in order (flows only); `shows_on` the entry point kinds.
CREATE FUNCTION public.flows_list(p_status text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v_rows jsonb; v_kpis jsonb;
BEGIN
  PERFORM public.flows_read_gate();
  IF p_status IS NOT NULL AND p_status NOT IN ('draft','live','paused','archived') THEN
    RAISE EXCEPTION 'bad_status' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(jsonb_agg(r ORDER BY r->>'updated_at' DESC), '[]'::jsonb) INTO v_rows FROM (
    SELECT jsonb_build_object(
      'id', f.id, 'key', f.key, 'name', f.name, 'kind', f.kind, 'status', f.status, 'audience', f.audience,
      'live_version', (SELECT v.version FROM public.form_versions v WHERE v.id = f.live_version_id),
      'made_of', CASE WHEN f.kind = 'flow' THEN
          (SELECT COALESCE(jsonb_agg(s.value->>'type' ORDER BY s.ord), '[]'::jsonb)
             FROM jsonb_array_elements(COALESCE(f.draft->'steps', '[]'::jsonb)) WITH ORDINALITY s(value, ord))
        ELSE NULL END,
      'shows_on', CASE WHEN f.kind = 'flow' THEN
          (SELECT COALESCE(jsonb_agg(DISTINCT e.value->>'kind'), '[]'::jsonb)
             FROM jsonb_array_elements(COALESCE(f.draft->'entry_points', '[]'::jsonb)) e(value))
        ELSE NULL END,
      'subs_7d', (SELECT count(*) FROM public.form_submissions s
                   WHERE s.form_id = f.id AND NOT s.is_test AND s.created_at >= now() - interval '7 days'),
      'owner_email', f.owner_email,
      'updated_at', f.updated_at
    ) AS r
    FROM public.forms f
    WHERE (p_status IS NULL AND f.status <> 'archived') OR f.status = p_status
  ) q;
  SELECT jsonb_build_object(
    'live', (SELECT count(*) FROM public.forms WHERE status = 'live'),
    'flows', (SELECT count(*) FROM public.forms WHERE kind = 'flow' AND status <> 'archived'),
    'responses_7d', (SELECT count(*) FROM public.form_submissions s WHERE NOT s.is_test AND s.created_at >= now() - interval '7 days'),
    'no_card_7d', (SELECT count(*) FROM public.form_submissions s WHERE NOT s.is_test AND s.crm_record_id IS NULL
                    AND s.created_at >= now() - interval '7 days')) INTO v_kpis;
  RETURN jsonb_build_object('rows', v_rows, 'kpis', v_kpis, 'can_edit', public.forms_can_edit());
END;
$fn$;

-- Responses. p_filters keys (all optional): status = all | finished | unfinished | no_card | phone_only,
-- form_id, grade (A | B | C), entry_point, from, to (timestamps). Test responses never show.
-- Retest P2-B: a host type ("What do you run?") in words: the step's own choice label, else the host type's label,
-- else the key in plain words. Internal.
CREATE FUNCTION public.flows_icp_word(p_icp text, p_choices jsonb) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(
    (SELECT NULLIF(btrim(ch->>'label'), '') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_choices) = 'array' THEN p_choices ELSE '[]'::jsonb END) ch
      WHERE ch->>'icp' = p_icp AND NULLIF(btrim(ch->>'label'), '') IS NOT NULL LIMIT 1),
    (SELECT i.label FROM public.crm_icps i WHERE i.id = p_icp ORDER BY (i.pipeline = 'hosts') DESC, i.position LIMIT 1),
    initcap(replace(p_icp, '_', ' ')))
$$;

-- Retest P2-B: a step in words for Path, the Timeline and History, read from the version the person answered: its own
-- title, a page's heading, else what kind of step it is. Never the step's id. Internal.
CREATE FUNCTION public.flows_step_word(p_version uuid, p_step text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT COALESCE(NULLIF(btrim(st->>'title'), ''),
                    (SELECT NULLIF(btrim(b->>'text'), '') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(st->'blocks') = 'array' THEN st->'blocks' ELSE '[]'::jsonb END) b
                      WHERE b->>'type' = 'heading' LIMIT 1),
                    CASE st->>'type' WHEN 'details' THEN 'About you' WHEN 'questions' THEN 'The questions' WHEN 'route' THEN 'Route'
                                     WHEN 'booking' THEN 'The booking' WHEN 'page' THEN 'A page' WHEN 'handoff' THEN 'The hand-off' END)
      FROM public.form_versions v,
           jsonb_array_elements(CASE WHEN jsonb_typeof(v.definition->'steps') = 'array' THEN v.definition->'steps' ELSE '[]'::jsonb END) st
     WHERE v.id = p_version AND st->>'id' = p_step LIMIT 1), 'A step no longer in the flow')
$$;

-- Final test P2-3: a response's answers in words: each question's own wording and the label of the answer chosen,
-- read from the flow version the person answered (a graded step's question set through flows_public_questions, so no
-- points or cut-offs). Contact fields are shown on their own; an answer the version does not describe is shown as its
-- plain text under its own key. Internal (called by flows_response_detail only).
CREATE FUNCTION public.flows_answer_lines(p_version uuid, p_answers jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_def jsonb; v_s jsonb; v_a jsonb; v_q jsonb; v_qs jsonb; v_val jsonb; v_out jsonb := '[]'::jsonb; v_seen text[] := '{}';
  v_k text; v_e record;
  c_details constant jsonb := '{"business": "Business or brand", "city": "City", "social": "Social"}';
BEGIN
  IF jsonb_typeof(p_answers) IS DISTINCT FROM 'object' THEN RETURN '[]'::jsonb; END IF;
  SELECT v.definition INTO v_def FROM public.form_versions v WHERE v.id = p_version;
  FOR v_s IN SELECT value FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_def->'steps') = 'array' THEN v_def->'steps' ELSE '[]'::jsonb END) LOOP
    v_a := p_answers->(v_s->>'id');
    CONTINUE WHEN jsonb_typeof(v_a) IS DISTINCT FROM 'object';
    v_seen := v_seen || (v_s->>'id');
    IF v_s->>'type' = 'questions' THEN
      v_qs := NULL;
      IF v_s->>'mode' = 'graded' THEN
        BEGIN
          v_qs := public.flows_public_questions(v_s->>'question_set_id', v_s->>'question_set_version');
        EXCEPTION WHEN OTHERS THEN v_qs := NULL;
        END;
      ELSE
        v_qs := v_s->'questions';
      END IF;
      FOR v_q IN SELECT value FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_qs) = 'array' THEN v_qs ELSE '[]'::jsonb END) LOOP
        v_val := v_a->(v_q->>'key');
        CONTINUE WHEN v_val IS NULL OR jsonb_typeof(v_val) = 'null';
        v_out := v_out || jsonb_build_object('question', COALESCE(NULLIF(v_q->>'wording', ''), v_q->>'key'),
          'answer', (SELECT string_agg(COALESCE((SELECT o->>'label' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_q->'answers') = 'array' THEN v_q->'answers' ELSE '[]'::jsonb END) o
                                                  WHERE o->>'key' = x.k LIMIT 1), x.k), ', ' ORDER BY x.n)
                       FROM (SELECT t.k, t.n FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(v_val) = 'array' THEN v_val ELSE jsonb_build_array(v_val) END)
                               WITH ORDINALITY t(k, n)) x));
        v_a := v_a - (v_q->>'key');
      END LOOP;
      -- Retest P2-B: "What do you run?" in words, never "icp: events".
      IF jsonb_typeof(v_a->'icp') = 'string' THEN
        v_out := v_out || jsonb_build_object('question', 'What do you run?', 'answer', public.flows_icp_word(v_a->>'icp', v_s->'choices'));
        v_a := v_a - 'icp';
      END IF;
    ELSIF v_s->>'type' = 'details' AND jsonb_typeof(v_s->'form_fields') = 'array' THEN
      FOR v_q IN SELECT value FROM jsonb_array_elements(v_s->'form_fields') LOOP
        v_val := v_a->(v_q->>'key');
        CONTINUE WHEN v_val IS NULL OR jsonb_typeof(v_val) = 'null' OR v_q->>'type' IN ('name', 'email', 'phone');
        v_out := v_out || jsonb_build_object('question', COALESCE(NULLIF(v_q->>'label', ''), v_q->>'key'),
          'answer', CASE WHEN jsonb_typeof(v_val) = 'array' THEN (SELECT string_agg(t, ', ') FROM jsonb_array_elements_text(v_val) t)
                         WHEN jsonb_typeof(v_val) = 'string' THEN v_val #>> '{}' ELSE v_val::text END);
        v_a := v_a - (v_q->>'key');
      END LOOP;
    ELSIF v_s->>'type' = 'details' THEN
      FOR v_k IN SELECT jsonb_object_keys(c_details) LOOP
        v_val := v_a->v_k;
        CONTINUE WHEN v_val IS NULL OR jsonb_typeof(v_val) = 'null';
        v_out := v_out || jsonb_build_object('question', c_details->>v_k,
          'answer', CASE WHEN jsonb_typeof(v_val) = 'string' THEN v_val #>> '{}'
                         WHEN jsonb_typeof(v_val) = 'object' THEN (SELECT string_agg(t.value, ' ') FROM jsonb_each_text(v_val) t)
                         ELSE v_val::text END);
      END LOOP;
      v_a := '{}'::jsonb;   -- name, email and phone are shown as the contact
    END IF;
    -- What the version does not describe: its own key, as plain text.
    FOR v_e IN SELECT key, value FROM jsonb_each(v_a) LOOP
      CONTINUE WHEN jsonb_typeof(v_e.value) IN ('null', 'object');
      v_out := v_out || jsonb_build_object('question', CASE v_e.key WHEN 'icp' THEN 'What do you run?' ELSE replace(v_e.key, '_', ' ') END,
        'answer', CASE WHEN jsonb_typeof(v_e.value) = 'array' THEN (SELECT string_agg(t, ', ') FROM jsonb_array_elements_text(v_e.value) t)
                       WHEN v_e.key = 'icp' THEN public.flows_icp_word(v_e.value #>> '{}', NULL)
                       ELSE v_e.value #>> '{}' END);
    END LOOP;
  END LOOP;
  -- Steps the version does not have (an answer kept from an older version): plain text under the answer's own key.
  FOR v_e IN SELECT key, value FROM jsonb_each(p_answers) WHERE NOT (key = ANY (v_seen)) LOOP
    IF jsonb_typeof(v_e.value) = 'object' THEN
      v_out := v_out || COALESCE((SELECT jsonb_agg(jsonb_build_object('question', CASE i.key WHEN 'icp' THEN 'What do you run?' ELSE replace(i.key, '_', ' ') END,
                                                                       'answer', CASE i.key WHEN 'icp' THEN public.flows_icp_word(i.value, NULL) ELSE i.value END))
                                    FROM jsonb_each_text(v_e.value) i WHERE i.value IS NOT NULL AND i.value !~ '^[\[{]'), '[]'::jsonb);
    ELSIF jsonb_typeof(v_e.value) <> 'null' THEN
      v_out := v_out || jsonb_build_object('question', CASE v_e.key WHEN 'icp' THEN 'What do you run?' ELSE replace(v_e.key, '_', ' ') END,
                                           'answer', CASE v_e.key WHEN 'icp' THEN public.flows_icp_word(v_e.value #>> '{}', NULL) ELSE v_e.value #>> '{}' END);
    END IF;
  END LOOP;
  RETURN v_out;
END;
$fn$;

-- Final test P3: a finished response whose ending is a Booking step with no booking did not book (Admin says so,
-- never "Finished"). Retest P2-A: callers pass the ending, else the step the person reached (a grade-A visitor who was
-- shown the calendar and left has no ending, and step_reached is the Booking step). Internal.
CREATE FUNCTION public.flows_did_not_book(p_version uuid, p_state text, p_ending text, p_booking_key text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT p_state = 'finished' AND p_booking_key IS NULL AND p_ending IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.form_versions v, jsonb_array_elements(CASE WHEN jsonb_typeof(v.definition->'steps') = 'array' THEN v.definition->'steps' ELSE '[]'::jsonb END) st
     WHERE v.id = p_version AND st->>'id' = p_ending AND st->>'type' = 'booking')
$$;

-- Retest P2-A: a flow response is its submission from About you on, so the view calls it finished; one that reached no
-- ending and made no booking stopped partway. It is "in_progress" for 30 minutes after its last step (the unfinished
-- sweep's wait), then "stopped". Forms (and responses on a form version) keep their state. Internal.
CREATE FUNCTION public.flows_response_state(p_version uuid, p_state text, p_ending text, p_booking_key text, p_last timestamptz) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_state = 'finished' AND p_ending IS NULL AND p_booking_key IS NULL
         AND COALESCE((SELECT v.definition->>'schema' = 'flow/1' FROM public.form_versions v WHERE v.id = p_version), false)
      THEN CASE WHEN p_last > now() - interval '30 minutes' THEN 'in_progress' ELSE 'stopped' END
    ELSE p_state END
$$;
-- Final gate 4 P3-F5-4: a booking from any path counts. A response with no booking of its own whose card got a demo
-- booked from the moment the response began (a teammate's Book it for them, the person booking another way) is booked:
-- this is that booking's key, which callers pass as the response's booking. Internal.
CREATE FUNCTION public.flows_card_booking_since(p_card uuid, p_since timestamptz) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT k.booking_key FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
   WHERE p_card IS NOT NULL AND d.record_id = p_card AND k.created_at >= p_since
   ORDER BY k.created_at, k.id LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.flows_card_booking_since(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_card_booking_since(uuid, timestamptz) TO service_role;

REVOKE ALL ON FUNCTION public.flows_answer_lines(uuid, jsonb), public.flows_did_not_book(uuid, text, text, text),
  public.flows_response_state(uuid, text, text, text, timestamptz), public.flows_step_word(uuid, text), public.flows_icp_word(text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flows_answer_lines(uuid, jsonb), public.flows_did_not_book(uuid, text, text, text),
  public.flows_response_state(uuid, text, text, text, timestamptz), public.flows_step_word(uuid, text), public.flows_icp_word(text, jsonb)
  TO service_role;

CREATE FUNCTION public.flows_responses_list(p_filters jsonb DEFAULT '{}'::jsonb, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_status text := COALESCE(NULLIF(p_filters->>'status', ''), 'all');
  v_form uuid; v_grade text := NULLIF(p_filters->>'grade', ''); v_entry text := NULLIF(p_filters->>'entry_point', '');
  v_from timestamptz; v_to timestamptz;
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200); v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_rows jsonb; v_total integer; v_counts jsonb;
BEGIN
  PERFORM public.flows_read_gate();
  IF v_status NOT IN ('all','finished','unfinished','no_card','phone_only') THEN RAISE EXCEPTION 'bad_status' USING ERRCODE = '22023'; END IF;
  IF v_grade IS NOT NULL AND v_grade NOT IN ('A','B','C') THEN RAISE EXCEPTION 'bad_grade' USING ERRCODE = '22023'; END IF;
  v_form := NULLIF(p_filters->>'form_id', '')::uuid;
  v_from := NULLIF(p_filters->>'from', '')::timestamptz;
  v_to := NULLIF(p_filters->>'to', '')::timestamptz;
  WITH base AS (
    -- Retest P2-A: eff_state is the response's real state (a flow stopped partway is not finished).
    -- Final gate 4 P3-F5-4: eff_booking is the response's own booking, else a demo booked on its card since it began.
    SELECT r.*, f.name AS flow_name, s.flow_grade, bk.eff_booking,
           public.flows_response_state(r.flow_version_id, r.state, r.ending, bk.eff_booking, r.last_activity_at) AS eff_state
      FROM public.flow_responses r
      JOIN public.forms f ON f.id = r.form_id
      LEFT JOIN public.form_submissions s ON s.id = r.submission_id
      CROSS JOIN LATERAL (SELECT COALESCE(r.booking_key, public.flows_card_booking_since(r.crm_record_id, r.created_at)) AS eff_booking) bk
     WHERE NOT r.is_test
       AND (v_form IS NULL OR r.form_id = v_form)
       AND (v_grade IS NULL OR s.flow_grade = v_grade)
       AND (v_entry IS NULL OR r.entry_point = v_entry)
       AND (v_from IS NULL OR r.created_at >= v_from)
       AND (v_to IS NULL OR r.created_at < v_to)
  ), sel AS (
    SELECT * FROM base b WHERE
          v_status = 'all'
       OR (v_status = 'finished' AND b.eff_state = 'finished')
       OR (v_status = 'unfinished' AND b.eff_state IN ('stopped','expired'))
       OR (v_status = 'no_card' AND b.state = 'finished' AND b.crm_record_id IS NULL)
       OR (v_status = 'phone_only' AND (b.email IS NULL OR b.email = '') AND b.phone_e164 IS NOT NULL)
  )
  SELECT
    (SELECT jsonb_build_object(
       'all', count(*),
       'finished', count(*) FILTER (WHERE eff_state = 'finished'),
       'unfinished', count(*) FILTER (WHERE eff_state IN ('stopped','expired')),
       'no_card', count(*) FILTER (WHERE state = 'finished' AND crm_record_id IS NULL),
       'phone_only', count(*) FILTER (WHERE (email IS NULL OR email = '') AND phone_e164 IS NOT NULL)) FROM base),
    (SELECT count(*) FROM sel),
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
       'response_id', x.response_id, 'response_kind', x.response_kind, 'form_id', x.form_id, 'flow_name', x.flow_name,
       'state', x.eff_state, 'came_back', x.came_back, 'name', x.name, 'email', x.email, 'phone_e164', x.phone_e164,
       'lead_label', x.lead_label, 'grade', x.flow_grade, 'entry_point', x.entry_point, 'step_reached', x.step_reached,
       'crm_record_id', x.crm_record_id, 'created_at', x.created_at, 'last_activity_at', x.last_activity_at,
       'did_not_book', x.eff_state <> 'in_progress' AND public.flows_did_not_book(x.flow_version_id, x.state, COALESCE(x.ending, x.step_reached), x.eff_booking)
     ) ORDER BY x.created_at DESC), '[]'::jsonb)
       FROM (SELECT * FROM sel ORDER BY created_at DESC LIMIT v_limit OFFSET v_offset) x)
  INTO v_counts, v_total, v_rows;
  RETURN jsonb_build_object('rows', v_rows, 'total', v_total, 'counts', v_counts, 'limit', v_limit, 'offset', v_offset);
END;
$fn$;

CREATE FUNCTION public.flows_response_detail(p_response uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE r public.flow_responses; v_name text; v_grade text; v_ad jsonb; v_pipe text; v_tl jsonb; v_state text; v_dnb boolean; v_bk text;
BEGIN
  PERFORM public.flows_read_gate();
  SELECT * INTO r FROM public.flow_responses x WHERE x.response_id = p_response;
  IF NOT FOUND THEN RAISE EXCEPTION 'response_not_found' USING ERRCODE = 'P0002'; END IF;
  -- Final gate 4 P3-F5-4: the response's own booking, else a demo booked on its card since it began (any path).
  v_bk := COALESCE(r.booking_key, public.flows_card_booking_since(r.crm_record_id, r.created_at));
  -- Retest P2-A: the real state, and Did not book for someone shown the calendar who left.
  v_state := public.flows_response_state(r.flow_version_id, r.state, r.ending, v_bk, r.last_activity_at);
  v_dnb := v_state <> 'in_progress' AND public.flows_did_not_book(r.flow_version_id, r.state, COALESCE(r.ending, r.step_reached), v_bk);
  SELECT f.name INTO v_name FROM public.forms f WHERE f.id = r.form_id;
  IF r.submission_id IS NOT NULL THEN
    SELECT s.flow_grade INTO v_grade FROM public.form_submissions s WHERE s.id = r.submission_id;
  END IF;
  SELECT x.ad INTO v_ad FROM public.form_sessions x WHERE x.id = r.session_id;
  IF r.crm_record_id IS NOT NULL THEN
    SELECT c.pipeline INTO v_pipe FROM public.crm_records c WHERE c.id = r.crm_record_id;
  END IF;
  v_tl := jsonb_build_array(jsonb_build_object('at', r.created_at, 'what', 'Started'));
  IF r.step_reached IS NOT NULL THEN
    -- Retest P2-B: the step in words, never its id.
    v_tl := v_tl || jsonb_build_array(jsonb_build_object('at', r.last_activity_at, 'what', 'Reached ' || public.flows_step_word(r.flow_version_id, r.step_reached)));
  END IF;
  IF v_dnb THEN
    v_tl := v_tl || jsonb_build_array(jsonb_build_object('at', r.last_activity_at, 'what', 'Reached the booking and did not book'));
  ELSIF v_state = 'finished' THEN
    v_tl := v_tl || jsonb_build_array(jsonb_build_object('at', r.finished_at, 'what', 'Finished'));
  ELSIF v_state IN ('stopped','expired') THEN
    v_tl := v_tl || jsonb_build_array(jsonb_build_object('at', r.last_activity_at, 'what', 'Left before finishing'));
  END IF;
  IF r.came_back THEN v_tl := v_tl || jsonb_build_array(jsonb_build_object('at', r.last_activity_at, 'what', 'Came back')); END IF;
  RETURN jsonb_build_object(
    'response_id', r.response_id, 'response_kind', r.response_kind, 'session_id', r.session_id, 'form_id', r.form_id, 'flow_name', v_name,
    'state', v_state, 'came_back', r.came_back, 'name', r.name, 'email', r.email, 'phone_e164', r.phone_e164,
    'lead_label', r.lead_label, 'grade', v_grade, 'answers', COALESCE(r.answers, '{}'::jsonb), 'path', COALESCE(r.path, '[]'::jsonb),
    -- Retest 2 (P4): Route is the server's own choice, never a step the person saw, so the Path leaves it out.
    'path_words', COALESCE((SELECT jsonb_agg(public.flows_step_word(r.flow_version_id, p.step) ORDER BY p.o)
                              FROM (SELECT CASE WHEN jsonb_typeof(e) = 'string' THEN e #>> '{}' ELSE COALESCE(e->>'step', e->>'id') END AS step, o
                                      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.path) = 'array' THEN r.path ELSE '[]'::jsonb END) WITH ORDINALITY t(e, o)) p
                             WHERE NOT EXISTS (SELECT 1 FROM public.form_versions v,
                                                 jsonb_array_elements(CASE WHEN jsonb_typeof(v.definition->'steps') = 'array' THEN v.definition->'steps' ELSE '[]'::jsonb END) st
                                                WHERE v.id = r.flow_version_id AND st->>'id' = p.step AND st->>'type' = 'route')), '[]'::jsonb),
    -- Retest 2 P2-RT2-1: the step they reached in words (Admin shows this, never step_reached, which is the step's id).
    'step_reached_word', CASE WHEN r.step_reached IS NOT NULL THEN public.flows_step_word(r.flow_version_id, r.step_reached) END,
    'step_reached', r.step_reached, 'ending', r.ending, 'booking_key', r.booking_key, 'entry_point', r.entry_point,
    'utm_source', r.utm_source, 'utm_medium', r.utm_medium, 'utm_campaign', r.utm_campaign, 'click_source', r.click_source,
    'ad', v_ad, 'crm_record_id', r.crm_record_id, 'card_pipeline', v_pipe, 'created_at', r.created_at,
    'last_activity_at', r.last_activity_at, 'timeline', v_tl,
    'did_not_book', v_dnb,
    'answer_lines', public.flows_answer_lines(r.flow_version_id, COALESCE(r.answers, '{}'::jsonb)));
END;
$fn$;

-- Results over the last p_days: funnel by step (a response counts at a step when it reached it or went past it),
-- the grade split, and by source. First sale by grade is not here: Mingla records no sale against a flow response yet
-- (open question on #4847), so the key is present with available = false instead of a made-up number.
CREATE FUNCTION public.flows_results(p_form uuid, p_days integer DEFAULT 30) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_days integer := LEAST(GREATEST(COALESCE(p_days, 30), 1), 365);
  v_def jsonb; v_steps jsonb; v_funnel jsonb; v_grades jsonb; v_src jsonb; v_total integer;
BEGIN
  PERFORM public.flows_read_gate();
  SELECT COALESCE(v.definition, f.draft) INTO v_def
    FROM public.forms f LEFT JOIN public.form_versions v ON v.id = f.live_version_id WHERE f.id = p_form;
  IF NOT FOUND THEN RAISE EXCEPTION 'flow_not_found' USING ERRCODE = 'P0002'; END IF;
  v_steps := COALESCE(v_def->'steps', '[]'::jsonb);
  SELECT count(*) INTO v_total FROM public.flow_responses r
   WHERE r.form_id = p_form AND NOT r.is_test AND r.created_at >= now() - make_interval(days => v_days);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('step_id', s.value->>'id', 'type', s.value->>'type', 'reached', c.n) ORDER BY s.ord), '[]'::jsonb)
    INTO v_funnel
    FROM jsonb_array_elements(v_steps) WITH ORDINALITY s(value, ord)
    CROSS JOIN LATERAL (
      SELECT count(*) AS n FROM public.flow_responses r
       WHERE r.form_id = p_form AND NOT r.is_test AND r.created_at >= now() - make_interval(days => v_days)
         AND (r.state = 'finished' OR COALESCE((SELECT t.ord2 FROM jsonb_array_elements(v_steps) WITH ORDINALITY t(value, ord2)
                                                  WHERE t.value->>'id' = r.step_reached), 0) >= s.ord)
    ) c;
  SELECT COALESCE(jsonb_object_agg(g, n), '{}'::jsonb) INTO v_grades FROM (
    SELECT COALESCE(s.flow_grade, 'none') AS g, count(*) AS n FROM public.form_submissions s
     WHERE s.form_id = p_form AND NOT s.is_test AND s.created_at >= now() - make_interval(days => v_days) GROUP BY 1) q;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('source', q.src, 'responses', q.n) ORDER BY q.n DESC), '[]'::jsonb) INTO v_src FROM (
    SELECT COALESCE(NULLIF(r.utm_source, ''), r.entry_point, 'direct') AS src, count(*) AS n FROM public.flow_responses r
     WHERE r.form_id = p_form AND NOT r.is_test AND r.created_at >= now() - make_interval(days => v_days) GROUP BY 1) q;
  RETURN jsonb_build_object('days', v_days, 'started', v_total, 'funnel', v_funnel, 'grades', v_grades, 'by_source', v_src,
    'first_sale_by_grade', jsonb_build_object('available', false));
END;
$fn$;

CREATE FUNCTION public.flows_versions(p_form uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v_rows jsonb; v_live uuid;
BEGIN
  PERFORM public.flows_read_gate();
  SELECT f.live_version_id INTO v_live FROM public.forms f WHERE f.id = p_form;
  IF NOT FOUND THEN RAISE EXCEPTION 'flow_not_found' USING ERRCODE = 'P0002'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', v.id, 'version', v.version, 'published_at', v.published_at, 'reason', v.publish_reason,
      'who', (SELECT u.email FROM auth.users u WHERE u.id = v.published_by), 'is_live', v.id = v_live,
      'definition', v.definition) ORDER BY v.version DESC), '[]'::jsonb) INTO v_rows
    FROM (SELECT * FROM public.form_versions x WHERE x.form_id = p_form ORDER BY x.version DESC LIMIT 30) v;
  RETURN v_rows;
END;
$fn$;

CREATE FUNCTION public.flows_card_tokens(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
BEGIN
  PERFORM public.crm_ctx();
  RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'id', t.id, 'kind', t.kind, 'form_id', t.form_id, 'flow_name', f.name, 'channel', t.channel,
      'created_at', t.created_at, 'expires_at', t.expires_at, 'used_at', t.used_at, 'revoked_at', t.revoked_at,
      'active', t.revoked_at IS NULL AND t.expires_at > now()) ORDER BY t.created_at DESC)
    FROM public.flow_link_tokens t JOIN public.forms f ON f.id = t.form_id
   WHERE t.crm_record_id = p_record), '[]'::jsonb);
END;
$fn$;

CREATE FUNCTION public.flows_leads_waiting(p_scope text DEFAULT 'mine') RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE v record; v_items jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF COALESCE(p_scope, 'mine') NOT IN ('mine', 'team') THEN RAISE EXCEPTION 'invalid_scope' USING ERRCODE = '22023'; END IF;
  SELECT COALESCE(jsonb_agg(i ORDER BY (i->>'due') NULLS LAST), '[]'::jsonb) INTO v_items FROM (
    SELECT public.crm_4847_row(a.record_id, a.pipeline) || jsonb_build_object(
             'kind', 'alert', 'alert_id', a.id, 'what', a.title, 'due', a.due_by, 'alert_kind', a.kind,
             'verb', CASE a.kind WHEN 'a_lead' THEN 'call' ELSE 'follow_up' END, 'from_flow', true) AS i
      FROM public.crm_alerts a
      JOIN public.crm_records c ON c.id = a.record_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
     WHERE a.cleared_at IS NULL AND a.kind IN ('a_lead', 'follow_up')
       AND EXISTS (SELECT 1 FROM public.form_submissions s JOIN public.forms f ON f.id = s.form_id
                    WHERE s.crm_record_id = a.record_id AND f.kind = 'flow' AND NOT s.is_test)
       AND (COALESCE(p_scope, 'mine') = 'team' OR EXISTS (SELECT 1 FROM public.crm_record_owners o
                                                           WHERE o.record_id = a.record_id AND o.owner_email = v.actor_email))
     LIMIT 150) q;
  RETURN jsonb_build_object('count', jsonb_array_length(v_items), 'items', v_items);
END;
$fn$;

REVOKE ALL ON FUNCTION public.flows_list(text), public.flows_responses_list(jsonb, integer, integer), public.flows_response_detail(uuid),
  public.flows_results(uuid, integer), public.flows_versions(uuid), public.flows_card_tokens(uuid), public.flows_leads_waiting(text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.flows_list(text), public.flows_responses_list(jsonb, integer, integer), public.flows_response_detail(uuid),
  public.flows_results(uuid, integer), public.flows_versions(uuid), public.flows_card_tokens(uuid), public.flows_leads_waiting(text)
  TO authenticated, service_role;
COMMENT ON FUNCTION public.flows_responses_list(jsonb, integer, integer) IS '#4847 M53: Flows > Responses over flow_responses; staff read (Website or CRM area).';
COMMENT ON FUNCTION public.flows_leads_waiting(text) IS '#4847 M53: Next up "Leads waiting": open A-lead and follow-up alerts on cards that came in through a flow.';

-- Copied from 20290115064847_issue_4847_m27_card_links_and_duplicates.sql (its latest definition); #4847 final test P2-1:
-- the record carries its grade (crm_record_pipelines), so the card never says "Not graded" for a graded card. Grants
-- are kept (CREATE OR REPLACE). A redefinition only: the #3802 counts are unchanged.
CREATE OR REPLACE FUNCTION public.crm_record_get(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v     record;
  v_rec public.crm_records;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = p_id AND c.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  RETURN jsonb_build_object(
    -- #4847 final test P2-1: the card's grade and how it was set (crm_record_pipelines, its home pipeline), as the board
    -- list already carries them, so a card opened from anywhere shows its grade.
    'record', public.crm_record_json(v_rec) || COALESCE((SELECT jsonb_build_object('grade', x.grade, 'grade_source', x.grade_source)
                                                FROM public.crm_record_pipelines x WHERE x.record_id = v_rec.id AND x.pipeline = v_rec.pipeline), '{}'::jsonb),
    -- #4847 M27: every brand and place on the card (the main one first), and its open possible duplicates.
    'links', public.crm_links_json(v_rec.id),
    'duplicates', public.crm_record_duplicates_json(v_rec),
    'activity', COALESCE((
      SELECT jsonb_agg(public.crm_activity_json(a) ORDER BY a.occurred_at DESC, a.created_at DESC, a.id)
      FROM (SELECT x.* FROM public.crm_activity x
             WHERE x.record_id = v_rec.id
             ORDER BY x.occurred_at DESC, x.created_at DESC, x.id
             LIMIT 200) a), '[]'::jsonb),
    'imports', public.crm_record_sources_json(v_rec.id),
    'undoable_activity_id', public.crm_undoable_activity(v_rec.id, v.actor_email),
    'files', public.ops_record_files_json(v_rec.id))  -- #4571 W3
    -- #4571 W4: the card's linked demos and, for a host, its scheduler token
    -- (Admin builds usemingla.com/schedule?for=<token> from it). The connector
    -- never passes the token on.
    || CASE WHEN v_rec.pipeline = 'hosts'
            THEN jsonb_build_object('demos', public.crm_record_demos_json(v_rec.id), 'schedule_token', v_rec.schedule_token)
            ELSE '{}'::jsonb END;
END;
$function$;

COMMIT;
