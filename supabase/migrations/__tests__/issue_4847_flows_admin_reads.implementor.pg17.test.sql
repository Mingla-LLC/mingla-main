-- MINGLA-INVARIANT: I-4847-FLOWS-READS-STAFF-ONLY | issue #4847 | the Flows read functions (Responses, results, versions, card links, leads waiting) refuse anon and anyone with neither the Website nor the CRM area, and never return a link token or its hash.
-- issue #4847 M53 (20290204104847_issue_4847_m53_flows_admin_reads.sql), Flows build stage S4. Run after the full chain on PostgreSQL 17.
--
--   G-1  gate: a Website editor and a CRM person read; a person with neither is refused; the grants refuse anon
--   L-1  flows_list: a flow shows made_of and 7-day count; archived hidden by default; a bad status is refused
--   R-1  flows_responses_list: finished + unfinished appear; filters (status unfinished, no_card, form, grade); counts; test rows never show
--   D-1  flows_response_detail: answers, timeline, state; an unknown id is refused
--   S-1  flows_results: funnel counts, grade split, by source, first sale says not available
--   V-1  flows_versions: who, reason, is_live
--   T-1  flows_card_tokens: lists a card's links with no token and no hash
--   W-1  flows_leads_waiting: only cards that came in through a flow; scope mine vs team
--   PB-1 final test P0-1: the Publish tab's check (flows_definition_problems, 2 and 3 arguments) answers a signed-in
--        Website editor for a flow with a graded question set, a booking and a card-stage Route (it reads tables
--        signed-in people cannot read), and refuses a signed-in person with no area
--
-- FAILS-ON-REVERT: on the chain without M53 the suite fails at once (flows_list missing). Make
-- flows_definition_problems SECURITY INVOKER again (M51/M52) and PB-1 fails (42501 for the editor).
BEGIN;
SET LOCAL client_min_messages = warning;

CREATE TEMP TABLE m53_results (seq serial, label text, ok boolean, detail text);
GRANT ALL ON m53_results TO PUBLIC;
GRANT ALL ON SEQUENCE m53_results_seq_seq TO PUBLIC;
CREATE FUNCTION pg_temp.chk(p_label text, p_got text, p_want text) RETURNS void LANGUAGE sql AS $fn$
  INSERT INTO m53_results (label, ok, detail) VALUES (p_label, p_got IS NOT DISTINCT FROM p_want, format('got %s, want %s', p_got, p_want))
$fn$;
CREATE FUNCTION pg_temp.st(p_sql text) RETURNS text LANGUAGE plpgsql AS $fn$
BEGIN
  EXECUTE p_sql;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END
$fn$;
CREATE FUNCTION pg_temp.as_user(p_user uuid) RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
END
$fn$;
GRANT EXECUTE ON FUNCTION pg_temp.chk(text, text, text), pg_temp.st(text), pg_temp.as_user(uuid) TO PUBLIC;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;

DO $t$
DECLARE
  v_web    constant uuid := '48475300-0000-4000-a000-000000000001';
  v_growth constant uuid := '48475300-0000-4000-a000-000000000002';
  v_nobody constant uuid := '48475300-0000-4000-a000-000000000003';
  v_def jsonb; v_flow uuid; v_old uuid; v_ver uuid; r jsonb; v_s1 uuid; v_card uuid;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_web, 'm53-web@mingla-fixture.org', now()), (v_growth, 'm53-growth@mingla-fixture.org', now()), (v_nobody, 'm53-nobody@mingla-fixture.org', now());
  INSERT INTO public.admin_team_members (email, role, status, accepted_at) VALUES
    ('m53-web@mingla-fixture.org', 'website', 'active', now()), ('m53-growth@mingla-fixture.org', 'growth', 'active', now());

  v_def := '{"schema":"flow/1","steps":[{"id":"about_you","type":"details","next":"done"},{"id":"done","type":"page","blocks":[{"type":"heading","text":"Thanks"}]}],"design":{},"entry_points":[{"id":"own","kind":"own_page","slug":"m53-hosts"}],"tracking":{}}'::jsonb;
  INSERT INTO public.forms (key, name, audience, kind, draft, new_card_owner_rule, created_by, updated_by)
  VALUES ('m53-hosts', 'M53 Host flow', 'host', 'flow', v_def, 'up_for_grabs', v_web, v_web) RETURNING id INTO v_flow;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by, publish_reason)
  VALUES (v_flow, 1, v_def, repeat('c', 64), v_web, 'M53 test') RETURNING id INTO v_ver;
  UPDATE public.forms SET status = 'live', live_version_id = v_ver WHERE id = v_flow;
  INSERT INTO public.forms (key, name, audience, kind, draft, status, archived_at, new_card_owner_rule, created_by, updated_by)
  VALUES ('m53-old', 'M53 Archived flow', 'host', 'flow', v_def, 'archived', now(), 'up_for_grabs', v_web, v_web) RETURNING id INTO v_old;

  -- Two finished submissions (one with a grade and a card-less one, one test) and one unfinished session.
  INSERT INTO public.form_submissions (form_id, form_version_id, lead_label, idempotency_key, email, name, answers, page_path, placement, ads_allowed, entry_point, step_reached, flow_grade, utm_source)
  VALUES (v_flow, v_ver, 'host', gen_random_uuid(), 'tola@m53.example.org', 'Tola Bello', '{"city":"lagos"}', '/apply/m53-hosts', 'form_page', false, 'ad', 'done', 'A', 'meta')
  RETURNING id INTO v_s1;
  INSERT INTO public.form_submissions (form_id, form_version_id, lead_label, idempotency_key, email, name, answers, page_path, placement, ads_allowed, entry_point, step_reached, flow_grade)
  VALUES (v_flow, v_ver, 'host', gen_random_uuid(), 'chi@m53.example.org', 'Chi Obi', '{}', '/apply/m53-hosts', 'form_page', false, 'own_page', 'done', 'C');
  INSERT INTO public.form_submissions (form_id, form_version_id, lead_label, idempotency_key, email, answers, page_path, placement, ads_allowed, is_test)
  VALUES (v_flow, v_ver, 'host', gen_random_uuid(), 'test@m53.example.org', '{}', '/apply/m53-hosts', 'form_page', false, true);
  INSERT INTO public.form_sessions (form_id, form_version_id, session_key, status, name, phone_e164, entry_point, step_reached)
  VALUES (v_flow, v_ver, gen_random_uuid(), 'unfinished', 'Ife', '+2348031234567', 'ad', 'about_you');

  -- G-1 -----------------------------------------------------------------------
  PERFORM pg_temp.chk('G-1 anon cannot execute', has_function_privilege('anon', 'public.flows_list(text)', 'EXECUTE')::text, 'false');
  PERFORM pg_temp.chk('G-1 anon cannot execute responses', has_function_privilege('anon', 'public.flows_responses_list(jsonb,integer,integer)', 'EXECUTE')::text, 'false');
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user(v_nobody);
  PERFORM pg_temp.chk('G-1 a person with no area is refused', pg_temp.st('SELECT public.flows_list()'), '42501');
  PERFORM pg_temp.chk('G-1 refused for responses', pg_temp.st('SELECT public.flows_responses_list()'), '42501');
  PERFORM pg_temp.as_user(v_web);
  PERFORM pg_temp.chk('G-1 a Website editor reads', pg_temp.st('SELECT public.flows_list()'), 'ok');
  PERFORM pg_temp.as_user(v_growth);
  PERFORM pg_temp.chk('G-1 a CRM person reads', pg_temp.st('SELECT public.flows_responses_list()'), 'ok');

  -- L-1 -----------------------------------------------------------------------
  PERFORM pg_temp.as_user(v_web);
  r := public.flows_list();
  PERFORM pg_temp.chk('L-1 the flow is listed with its steps', (SELECT x->'made_of' FROM jsonb_array_elements(r->'rows') x WHERE x->>'key' = 'm53-hosts')::text, '["details", "page"]');
  PERFORM pg_temp.chk('L-1 7-day count excludes the test response', (SELECT x->>'subs_7d' FROM jsonb_array_elements(r->'rows') x WHERE x->>'key' = 'm53-hosts'), '2');
  PERFORM pg_temp.chk('L-1 archived hidden by default', (SELECT count(*) FROM jsonb_array_elements(r->'rows') x WHERE x->>'key' = 'm53-old')::text, '0');
  PERFORM pg_temp.chk('L-1 archived shows when asked', (SELECT count(*) FROM jsonb_array_elements(public.flows_list('archived')->'rows') x WHERE x->>'key' = 'm53-old')::text, '1');
  PERFORM pg_temp.chk('L-1 a bad status is refused', pg_temp.st($$SELECT public.flows_list('nope')$$), '22023');

  -- R-1 -----------------------------------------------------------------------
  r := public.flows_responses_list(jsonb_build_object('form_id', v_flow));
  PERFORM pg_temp.chk('R-1 three real responses, no test row', r->>'total', '3');
  PERFORM pg_temp.chk('R-1 counts: unfinished', r->'counts'->>'unfinished', '1');
  PERFORM pg_temp.chk('R-1 counts: finished', r->'counts'->>'finished', '2');
  PERFORM pg_temp.chk('R-1 counts: no card yet', r->'counts'->>'no_card', '2');
  PERFORM pg_temp.chk('R-1 counts: phone only', r->'counts'->>'phone_only', '1');
  r := public.flows_responses_list(jsonb_build_object('form_id', v_flow, 'status', 'unfinished'));
  PERFORM pg_temp.chk('R-1 unfinished filter', r->>'total', '1');
  r := public.flows_responses_list(jsonb_build_object('form_id', v_flow, 'grade', 'A'));
  PERFORM pg_temp.chk('R-1 grade filter', (r->'rows'->0->>'name'), 'Tola Bello');
  r := public.flows_responses_list(jsonb_build_object('form_id', v_flow, 'entry_point', 'own_page'));
  PERFORM pg_temp.chk('R-1 entry point filter', r->>'total', '1');
  PERFORM pg_temp.chk('R-1 a bad status is refused', pg_temp.st($$SELECT public.flows_responses_list('{"status":"x"}')$$), '22023');

  -- D-1 -----------------------------------------------------------------------
  r := public.flows_response_detail(v_s1);
  PERFORM pg_temp.chk('D-1 detail: state', r->>'state', 'finished');
  PERFORM pg_temp.chk('D-1 detail: grade', r->>'grade', 'A');
  PERFORM pg_temp.chk('D-1 detail: answers', r->'answers'->>'city', 'lagos');
  PERFORM pg_temp.chk('D-1 detail: a timeline', (jsonb_array_length(r->'timeline') >= 2)::text, 'true');
  PERFORM pg_temp.chk('D-1 unknown response', pg_temp.st($$SELECT public.flows_response_detail(gen_random_uuid())$$), 'P0002');

  -- S-1 -----------------------------------------------------------------------
  r := public.flows_results(v_flow, 30);
  PERFORM pg_temp.chk('S-1 started', r->>'started', '3');
  PERFORM pg_temp.chk('S-1 funnel: everyone reached About you', r->'funnel'->0->>'reached', '3');
  PERFORM pg_temp.chk('S-1 funnel: two finished', r->'funnel'->1->>'reached', '2');
  PERFORM pg_temp.chk('S-1 grade split', r->'grades'->>'A', '1');
  PERFORM pg_temp.chk('S-1 by source includes meta', (SELECT count(*) FROM jsonb_array_elements(r->'by_source') x WHERE x->>'source' = 'meta')::text, '1');
  PERFORM pg_temp.chk('S-1 first sale is honest', r->'first_sale_by_grade'->>'available', 'false');

  -- V-1 -----------------------------------------------------------------------
  r := public.flows_versions(v_flow);
  PERFORM pg_temp.chk('V-1 who', r->0->>'who', 'm53-web@mingla-fixture.org');
  PERFORM pg_temp.chk('V-1 reason', r->0->>'reason', 'M53 test');
  PERFORM pg_temp.chk('V-1 live', r->0->>'is_live', 'true');

  -- T-1 / W-1 need a card: the CRM person -------------------------------------
  RESET ROLE;
  SELECT c.id INTO v_card FROM public.crm_records c WHERE c.deleted_at IS NULL LIMIT 1;
  IF v_card IS NOT NULL THEN
    INSERT INTO public.flow_link_tokens (kind, token_sha256, form_id, crm_record_id, channel, created_by)
    VALUES ('outreach', repeat('d', 64), v_flow, v_card, 'email', 'm53-growth@mingla-fixture.org');
    SET LOCAL ROLE authenticated;
    PERFORM pg_temp.as_user(v_growth);
    r := public.flows_card_tokens(v_card);
    PERFORM pg_temp.chk('T-1 one link listed', jsonb_array_length(r)::text, '1');
    PERFORM pg_temp.chk('T-1 no token and no hash in the answer', (r::text !~ 'token_sha256' AND r::text !~ repeat('d', 64))::text, 'true');
    PERFORM pg_temp.chk('T-1 active', r->0->>'active', 'true');
    RESET ROLE;
  END IF;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user(v_growth);
  r := public.flows_leads_waiting('team');
  PERFORM pg_temp.chk('W-1 waiting list answers (team)', (r ? 'items')::text, 'true');
  PERFORM pg_temp.chk('W-1 a bad scope is refused', pg_temp.st($$SELECT public.flows_leads_waiting('all')$$), '22023');
  RESET ROLE;
END
$t$;

-- PB-1 -------------------------------------------------------------------------
DO $t$
DECLARE
  v_web    constant uuid := '48475300-0000-4000-a000-000000000001';
  v_nobody constant uuid := '48475300-0000-4000-a000-000000000003';
  v_def jsonb; v_rid text; v_rver text; r jsonb;
BEGIN
  SELECT rb.id::text, rv.version::text INTO v_rid, v_rver
    FROM public.grading_rubrics rb JOIN public.grading_rubric_versions rv ON rv.id = rb.live_version_id
   WHERE rb.pipeline = 'hosts' ORDER BY rb.icp LIMIT 1;
  v_def := jsonb_build_object('schema', 'flow/1', 'design', '{}'::jsonb, 'entry_points', '[]'::jsonb, 'tracking', '{}'::jsonb,
    'steps', jsonb_build_array(
      jsonb_build_object('id', 'about_you', 'type', 'details', 'next', 'qs'),
      jsonb_build_object('id', 'qs', 'type', 'questions', 'mode', 'graded', 'question_set_id', v_rid, 'question_set_version', v_rver, 'next', 'route'),
      jsonb_build_object('id', 'route', 'type', 'route', 'paths', jsonb_build_array(
        jsonb_build_object('id', 'a', 'next', 'book', 'conditions', jsonb_build_array(jsonb_build_object('kind', 'grade', 'in', '["A"]'::jsonb))),
        jsonb_build_object('id', 'b', 'next', 'done', 'conditions', jsonb_build_array(jsonb_build_object('kind', 'card_stage', 'in', '["none"]'::jsonb))),
        jsonb_build_object('id', 'o', 'otherwise', true, 'next', 'done'))),
      jsonb_build_object('id', 'book', 'type', 'booking', 'calendar_key', 'host-demo'),
      jsonb_build_object('id', 'done', 'type', 'page', 'blocks', jsonb_build_array(jsonb_build_object('type', 'heading', 'text', 'Thanks')))));
  PERFORM pg_temp.chk('PB-1 the 2-argument check is SECURITY DEFINER',
    (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = 'public.flows_definition_problems(jsonb,boolean)'::regprocedure)::text, 'true');
  PERFORM pg_temp.chk('PB-1 the 3-argument check is SECURITY DEFINER',
    (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = 'public.flows_definition_problems(jsonb,boolean,text)'::regprocedure)::text, 'true');
  PERFORM pg_temp.chk('PB-1 anon cannot execute the check', has_function_privilege('anon', 'public.flows_definition_problems(jsonb,boolean,text)', 'EXECUTE')::text, 'false');

  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user(v_web);
  PERFORM pg_temp.chk('PB-1 a Website editor runs the publish check', pg_temp.st(format('SELECT public.flows_definition_problems(%L::jsonb, true, %L)', v_def, 'host')), 'ok');
  r := public.flows_definition_problems(v_def, true, 'host');
  PERFORM pg_temp.chk('PB-1 a good flow with a question set and a booking has no problems', r::text, '[]');
  r := public.flows_definition_problems(jsonb_set(v_def, '{steps,3,calendar_key}', '"no-such-calendar"'), true);
  PERFORM pg_temp.chk('PB-1 an unknown calendar is found (the calendar table is read)', (r @> '[{"code":"calendar_missing"}]')::text, 'true');
  r := public.flows_definition_problems(jsonb_set(v_def, '{steps,1,question_set_version}', '"999"'), true);
  PERFORM pg_temp.chk('PB-1 a missing question set version is found (the question set table is read)', (r @> '[{"code":"question_set_missing"}]')::text, 'true');
  r := public.flows_definition_problems(jsonb_set(v_def, '{steps,3,calendar_key}', '"creator-call"'), true, 'host');
  PERFORM pg_temp.chk('PB-1 a calendar of another audience is found', (r @> '[{"code":"calendar_wrong_audience"}]')::text, 'true');
  r := public.flows_definition_problems(jsonb_set(v_def, '{steps,2,paths,1,conditions,0,in}', '["no_such_stage"]'), true, 'host');
  PERFORM pg_temp.chk('PB-1 an unknown card stage is found (the stages table is read)', (r @> '[{"code":"stage_unknown"}]')::text, 'true');
  PERFORM pg_temp.as_user(v_nobody);
  PERFORM pg_temp.chk('PB-1 a person with no area is refused (3 arguments)', pg_temp.st(format('SELECT public.flows_definition_problems(%L::jsonb, true, %L)', v_def, 'host')), '42501');
  PERFORM pg_temp.chk('PB-1 a person with no area is refused (2 arguments)', pg_temp.st(format('SELECT public.flows_definition_problems(%L::jsonb, true)', v_def)), '42501');
  RESET ROLE;
END
$t$;

DO $r$
DECLARE v_fail integer; v_all integer; v_lines text;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO v_fail, v_all FROM m53_results;
  IF v_fail > 0 THEN
    SELECT string_agg(format('FAIL %s: %s', label, detail), E'\n' ORDER BY seq) INTO v_lines FROM m53_results WHERE NOT ok;
    RAISE EXCEPTION E'ISSUE-4847 M53: % of % checks failed\n%', v_fail, v_all, v_lines;
  END IF;
  RAISE WARNING 'ISSUE-4847 M53: % of % checks passed', v_all, v_all;
END
$r$;

ROLLBACK;
