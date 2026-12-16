-- issue #4847 M53 (20290126104847_issue_4847_m53_flows_admin_reads.sql), Flows build stage S4 (Admin builder).
--
-- Read-only RPCs the Admin Flows screens need. No table, column, trigger or existing function is changed, so the
-- #3802 counts stay as they are: every function here is named flows_* (none is a crm_ function, no table is added).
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
--     public.flows_list(text), public.flows_read_gate();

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
    SELECT r.*, f.name AS flow_name, s.flow_grade
      FROM public.flow_responses r
      JOIN public.forms f ON f.id = r.form_id
      LEFT JOIN public.form_submissions s ON s.id = r.submission_id
     WHERE NOT r.is_test
       AND (v_form IS NULL OR r.form_id = v_form)
       AND (v_grade IS NULL OR s.flow_grade = v_grade)
       AND (v_entry IS NULL OR r.entry_point = v_entry)
       AND (v_from IS NULL OR r.created_at >= v_from)
       AND (v_to IS NULL OR r.created_at < v_to)
  ), sel AS (
    SELECT * FROM base b WHERE
          v_status = 'all'
       OR (v_status = 'finished' AND b.state = 'finished')
       OR (v_status = 'unfinished' AND b.state IN ('stopped','expired'))
       OR (v_status = 'no_card' AND b.state = 'finished' AND b.crm_record_id IS NULL)
       OR (v_status = 'phone_only' AND (b.email IS NULL OR b.email = '') AND b.phone_e164 IS NOT NULL)
  )
  SELECT
    (SELECT jsonb_build_object(
       'all', count(*),
       'finished', count(*) FILTER (WHERE state = 'finished'),
       'unfinished', count(*) FILTER (WHERE state IN ('stopped','expired')),
       'no_card', count(*) FILTER (WHERE state = 'finished' AND crm_record_id IS NULL),
       'phone_only', count(*) FILTER (WHERE (email IS NULL OR email = '') AND phone_e164 IS NOT NULL)) FROM base),
    (SELECT count(*) FROM sel),
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
       'response_id', x.response_id, 'response_kind', x.response_kind, 'form_id', x.form_id, 'flow_name', x.flow_name,
       'state', x.state, 'came_back', x.came_back, 'name', x.name, 'email', x.email, 'phone_e164', x.phone_e164,
       'lead_label', x.lead_label, 'grade', x.flow_grade, 'entry_point', x.entry_point, 'step_reached', x.step_reached,
       'crm_record_id', x.crm_record_id, 'created_at', x.created_at, 'last_activity_at', x.last_activity_at
     ) ORDER BY x.created_at DESC), '[]'::jsonb)
       FROM (SELECT * FROM sel ORDER BY created_at DESC LIMIT v_limit OFFSET v_offset) x)
  INTO v_counts, v_total, v_rows;
  RETURN jsonb_build_object('rows', v_rows, 'total', v_total, 'counts', v_counts, 'limit', v_limit, 'offset', v_offset);
END;
$fn$;

CREATE FUNCTION public.flows_response_detail(p_response uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE r public.flow_responses; v_name text; v_grade text; v_ad jsonb; v_pipe text; v_tl jsonb;
BEGIN
  PERFORM public.flows_read_gate();
  SELECT * INTO r FROM public.flow_responses x WHERE x.response_id = p_response;
  IF NOT FOUND THEN RAISE EXCEPTION 'response_not_found' USING ERRCODE = 'P0002'; END IF;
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
    v_tl := v_tl || jsonb_build_array(jsonb_build_object('at', r.last_activity_at, 'what', 'Reached ' || r.step_reached));
  END IF;
  IF r.state = 'finished' THEN
    v_tl := v_tl || jsonb_build_array(jsonb_build_object('at', r.finished_at, 'what', 'Finished'));
  ELSIF r.state IN ('stopped','expired') THEN
    v_tl := v_tl || jsonb_build_array(jsonb_build_object('at', r.last_activity_at, 'what', 'Left before finishing'));
  END IF;
  IF r.came_back THEN v_tl := v_tl || jsonb_build_array(jsonb_build_object('at', r.last_activity_at, 'what', 'Came back')); END IF;
  RETURN jsonb_build_object(
    'response_id', r.response_id, 'response_kind', r.response_kind, 'session_id', r.session_id, 'form_id', r.form_id, 'flow_name', v_name,
    'state', r.state, 'came_back', r.came_back, 'name', r.name, 'email', r.email, 'phone_e164', r.phone_e164,
    'lead_label', r.lead_label, 'grade', v_grade, 'answers', COALESCE(r.answers, '{}'::jsonb), 'path', COALESCE(r.path, '[]'::jsonb),
    'step_reached', r.step_reached, 'ending', r.ending, 'booking_key', r.booking_key, 'entry_point', r.entry_point,
    'utm_source', r.utm_source, 'utm_medium', r.utm_medium, 'utm_campaign', r.utm_campaign, 'click_source', r.click_source,
    'ad', v_ad, 'crm_record_id', r.crm_record_id, 'card_pipeline', v_pipe, 'created_at', r.created_at,
    'last_activity_at', r.last_activity_at, 'timeline', v_tl);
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

COMMIT;
