-- MINGLA-INVARIANT: I-4847-FLOW-RESPONSES-ARE-SUBMISSIONS | issue #4847 | flow_responses returns every form_submissions row once, with its own id and values, plus every session that never became a submission; no data moves.
-- MINGLA-INVARIANT: I-4847-FLOW-ROUTE-HAS-OTHERWISE | issue #4847 | a flow version cannot be stored unless every Route ends with Otherwise, every way ends on an ending, grade conditions follow a graded step and Route has no stage action.
-- MINGLA-INVARIANT: I-4847-FLOW-TOKEN-MASKED-ONLY | issue #4847 | flow_link_tokens keeps only a token hash, expires within 14 days, and is read only through the service-role masked preview; unknown, expired and revoked tokens read as nothing.
-- issue #4847 M51 (20290218104847_issue_4847_m51_flows_foundation.sql), Flows build stage S1. Run after the full chain on PostgreSQL 17.
--
--   G-1  grants: the token table and the Responses view have RLS / security_invoker and no anon or signed-in read; the preview is service role only
--   G-2  anon is refused for real: reading the table or the view, writing a token
--   R-1  flow_responses returns today's submissions unchanged (same rows, ids and values), unfinished sessions once, no double row for a linked session
--   R-2  the new response columns flow through; bad values are refused
--   S-1  crm_records.source accepts website, call, agent, qr, flow and still refuses junk; crm_vocab lists them
--   S-2  leads and lead_events accept 'flow' and refuse junk; the Leads filter accepts 'flow'
--   F-1  roles: a Website member creates a flow; a growth (CRM-only) member and a missing reason are refused; the audit row keeps the reason
--   F-2  drafts: stale rev PT409; a non-flow shape refused; the old form RPC cannot write a form definition onto a flow; a flow cannot turn back into a form
--   F-3  publish rules: Otherwise last, an ending on every way, grade only after a graded step, no stage action, a button needs a destination, the score stays hidden
--   F-4  publish: version n with its reason, live, own-page slug kept as history on a change; a direct version insert without a reason is refused
--   F-5  status changes and the owner rule (person needs a team member)
--   T-1  tokens: random 43-character tokens, only the hash stored, 14-day expiry; a Website-only member cannot issue
--   T-2  the masked preview ("Tolu B.", "+234 ••• 4418"), no raw details; unknown, malformed, expired and revoked read as NULL
--   T-3  outreach needs a card and a live flow; first use is stamped once; the mask helpers
--
-- FAILS-ON-REVERT: on the chain without M51 every block fails (missing objects); removing the Otherwise rule in
-- flows_definition_problems fails F-3; dropping the source widening fails S-1; removing the hash lookup or the expiry
-- filter in flow_token_preview fails T-2.
BEGIN;
SET LOCAL client_min_messages = warning;

CREATE TEMP TABLE m51_results (seq serial, label text, ok boolean, detail text);
GRANT ALL ON m51_results TO PUBLIC;
GRANT ALL ON SEQUENCE m51_results_seq_seq TO PUBLIC;
CREATE FUNCTION pg_temp.chk(p_label text, p_got text, p_want text) RETURNS void LANGUAGE sql AS $fn$
  INSERT INTO m51_results (label, ok, detail) VALUES (p_label, p_got IS NOT DISTINCT FROM p_want, format('got %s, want %s', p_got, p_want))
$fn$;
-- The SQLSTATE and message a statement raises, or 'ok'.
CREATE FUNCTION pg_temp.st(p_sql text) RETURNS text LANGUAGE plpgsql AS $fn$
BEGIN
  EXECUTE p_sql;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END
$fn$;
CREATE FUNCTION pg_temp.as_user(p_user uuid) RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
END
$fn$;
-- A Qualify and route flow (spec section 4): Details, graded Questions, Route (A/B, C, Otherwise), Booking, Page, Hand-off.
CREATE FUNCTION pg_temp.qualify_def(p_rubric uuid, p_version integer, p_slug text) RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT jsonb_build_object(
    'schema', 'flow/1',
    'steps', jsonb_build_array(
      -- [TEST-MOD #4847] M60: a published About you names its Cards setting (flows_versions_guard).
      jsonb_build_object('id', 'about_you', 'type', 'details', 'card', 'hosts', 'next', 'grade_q'),
      jsonb_build_object('id', 'grade_q', 'type', 'questions', 'mode', 'graded', 'question_set_id', p_rubric,
                         'question_set_version', p_version, 'next', 'route_1'),
      jsonb_build_object('id', 'route_1', 'type', 'route', 'paths', jsonb_build_array(
        jsonb_build_object('id', 'p_ab', 'conditions', '[{"kind":"grade","in":["A","B"]}]'::jsonb, 'next', 'book',
                           'actions', '[{"kind":"ad_event","event":"HostQualifiedLead"}]'::jsonb),
        jsonb_build_object('id', 'p_c', 'conditions', '[{"kind":"grade","in":["C"]}]'::jsonb, 'next', 'start_free'),
        jsonb_build_object('id', 'p_else', 'otherwise', true, 'next', 'start_free'))),
      jsonb_build_object('id', 'book', 'type', 'booking', 'calendar_key', 'host-demo'),
      jsonb_build_object('id', 'start_free', 'type', 'page', 'next', 'welcome',
                         'blocks', '[{"type":"heading","text":"Start free"},{"type":"button","label":"Open Mingla Host","to":{"handoff":"host_web"}}]'::jsonb),
      jsonb_build_object('id', 'welcome', 'type', 'handoff', 'target', 'host_web')),
    'design', '{"layout":"split"}'::jsonb,
    'entry_points', jsonb_build_array(jsonb_build_object('id', 'own', 'kind', 'own_page', 'slug', p_slug),
                                      '{"id":"meta","kind":"ad"}'::jsonb),
    'tracking', '{"lead_on":"details"}'::jsonb)
$fn$;
-- The codes flows_definition_problems returns for a publish check.
CREATE FUNCTION pg_temp.codes(p jsonb) RETURNS text LANGUAGE sql AS $fn$
  SELECT COALESCE(string_agg(DISTINCT e->>'code', ',' ORDER BY e->>'code'), '')
    FROM jsonb_array_elements(public.flows_definition_problems(p, true)) e
$fn$;
GRANT EXECUTE ON FUNCTION pg_temp.chk(text, text, text), pg_temp.st(text), pg_temp.as_user(uuid) TO PUBLIC;

ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;

DO $t$
DECLARE
  v_web    constant uuid := '48475100-0000-4000-a000-000000000001';
  v_growth constant uuid := '48475100-0000-4000-a000-000000000002';
  v_form uuid; v_ver uuid; v_flow uuid; v_rubric uuid; v_rv integer; v_card uuid;
  v_s1 uuid; v_s2 uuid; v_x1 uuid; v_x2 uuid; v_x3 uuid; v_n integer;
  v jsonb; v_def jsonb; v_rev integer; v_tok1 jsonb; v_tok2 jsonb; v_tok3 jsonb; v_prev jsonb; v_txt text;
BEGIN
  -- Fixtures ----------------------------------------------------------------
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_web, 'm51-web@mingla-fixture.org', now()), (v_growth, 'm51-growth@mingla-fixture.org', now());
  INSERT INTO public.admin_team_members (email, role, status, accepted_at) VALUES
    ('m51-web@mingla-fixture.org', 'website', 'active', now()), ('m51-growth@mingla-fixture.org', 'growth', 'active', now());
  SELECT rv.rubric_id, rv.version INTO v_rubric, v_rv FROM public.grading_rubric_versions rv ORDER BY rv.created_at, rv.id LIMIT 1;
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by)
  VALUES ('hosts', 'M51 Harmattan Club', 'prospect', 'Tolu Bakare, owner', 'm51-growth@mingla-fixture.org', 'm51-growth@mingla-fixture.org')
  RETURNING id INTO v_card;
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  VALUES (v_card, 'phone', '+2348031234418', public.crm_ident_key('phone', '+2348031234418'), 'm51-growth@mingla-fixture.org'),
         (v_card, 'email', 'tolu@harmattan-club.example', public.crm_ident_key('email', 'tolu@harmattan-club.example'), 'm51-growth@mingla-fixture.org');

  -- A form as it is today, with two submissions and three sessions.
  INSERT INTO public.forms (key, name, audience, draft, created_by, updated_by)
  VALUES ('m51-legacy-form', 'M51 legacy form', 'host', '{"fields":[]}'::jsonb, v_web, v_web) RETURNING id INTO v_form;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by)
  VALUES (v_form, 1, '{"fields":[]}'::jsonb, repeat('a', 64), v_web) RETURNING id INTO v_ver;
  INSERT INTO public.form_submissions (form_id, form_version_id, lead_label, idempotency_key, email, name, phone_e164, answers,
                                       page_path, placement, ads_allowed, crm_record_id)
  VALUES (v_form, v_ver, 'host', gen_random_uuid(), 'ada@m51.example', 'Ada Okafor', '+2348010000001', '{"icp":"Events"}', '/apply', 'form_page', true, v_card)
  RETURNING id INTO v_s1;
  INSERT INTO public.form_submissions (form_id, form_version_id, lead_label, idempotency_key, email, answers, page_path, placement, ads_allowed, is_test)
  VALUES (v_form, v_ver, 'host', gen_random_uuid(), 'bola@m51.example', '{}', '/', 'inline', false, true) RETURNING id INTO v_s2;
  INSERT INTO public.form_sessions (form_id, form_version_id, session_key, name, email, status, finished_at, submission_id, came_back)
  VALUES (v_form, v_ver, gen_random_uuid(), 'Ada Okafor', 'ada@m51.example', 'finished', now(), v_s1, true) RETURNING id INTO v_x1;
  INSERT INTO public.form_sessions (form_id, form_version_id, session_key, name, status)
  VALUES (v_form, v_ver, gen_random_uuid(), 'Chi Eze', 'open') RETURNING id INTO v_x2;
  INSERT INTO public.form_sessions (form_id, form_version_id, session_key, email, status, unfinished_at)
  VALUES (v_form, v_ver, gen_random_uuid(), 'dayo@m51.example', 'unfinished', now()) RETURNING id INTO v_x3;

  -- G-1 ----------------------------------------------------------------------
  PERFORM pg_temp.chk('G-1 token table RLS on', (SELECT relrowsecurity::text FROM pg_class WHERE oid = 'public.flow_link_tokens'::regclass), 'true');
  PERFORM pg_temp.chk('G-1 anon cannot read tokens', has_table_privilege('anon', 'public.flow_link_tokens', 'SELECT')::text, 'false');
  PERFORM pg_temp.chk('G-1 signed-in cannot read tokens', has_table_privilege('authenticated', 'public.flow_link_tokens', 'SELECT')::text, 'false');
  PERFORM pg_temp.chk('G-1 anon cannot read responses', has_table_privilege('anon', 'public.flow_responses', 'SELECT')::text, 'false');
  PERFORM pg_temp.chk('G-1 signed-in cannot read responses', has_table_privilege('authenticated', 'public.flow_responses', 'SELECT')::text, 'false');
  PERFORM pg_temp.chk('G-1 service role reads responses', has_table_privilege('service_role', 'public.flow_responses', 'SELECT')::text, 'true');
  PERFORM pg_temp.chk('G-1 the view is security_invoker',
    (SELECT COALESCE(bool_or(o = 'security_invoker=true'), false)::text FROM pg_class c, unnest(c.reloptions) o WHERE c.oid = 'public.flow_responses'::regclass), 'true');
  PERFORM pg_temp.chk('G-1 preview is security definer', (SELECT prosecdef::text FROM pg_proc WHERE oid = 'public.flow_token_preview(text)'::regprocedure), 'true');
  PERFORM pg_temp.chk('G-1 anon cannot preview', has_function_privilege('anon', 'public.flow_token_preview(text)', 'EXECUTE')::text, 'false');
  PERFORM pg_temp.chk('G-1 signed-in cannot preview', has_function_privilege('authenticated', 'public.flow_token_preview(text)', 'EXECUTE')::text, 'false');
  PERFORM pg_temp.chk('G-1 signed-in cannot issue as the system', has_function_privilege('authenticated', 'public.flow_token_issue_system(text,uuid,uuid,uuid,text)', 'EXECUTE')::text, 'false');
  PERFORM pg_temp.chk('G-1 anon cannot publish', has_function_privilege('anon', 'public.admin_flow_publish(uuid,integer,text)', 'EXECUTE')::text, 'false');
  PERFORM pg_temp.chk('G-1 the token writer is not callable by clients', has_function_privilege('authenticated', 'public.flows_token_make(text,uuid,uuid,uuid,text,text,text)', 'EXECUTE')::text, 'false');

  -- G-2 ----------------------------------------------------------------------
  SET LOCAL ROLE anon;
  PERFORM pg_temp.chk('G-2 anon select tokens refused', left(pg_temp.st('SELECT count(*) FROM public.flow_link_tokens'), 5), '42501');
  PERFORM pg_temp.chk('G-2 anon select responses refused', left(pg_temp.st('SELECT count(*) FROM public.flow_responses'), 5), '42501');
  -- Calling a SECURITY DEFINER function without EXECUTE is checked by privilege only (G-1): on the
  -- local supabase/postgres image that refusal path crashes the backend for every such function.
  PERFORM pg_temp.chk('G-2 anon cannot write tokens', left(pg_temp.st($q$INSERT INTO public.flow_link_tokens (kind, token_sha256, form_id, created_by) VALUES ('handoff', repeat('a', 64), gen_random_uuid(), 'x')$q$), 5), '42501');
  RESET ROLE;

  -- R-1 ----------------------------------------------------------------------
  SELECT count(*) INTO v_n FROM public.form_submissions s
   WHERE (SELECT count(*) FROM public.flow_responses r WHERE r.response_id = s.id AND r.response_kind = 'submission') <> 1;
  PERFORM pg_temp.chk('R-1 every submission appears exactly once', v_n::text, '0');
  PERFORM pg_temp.chk('R-1 submission rows = form_submissions rows',
    (SELECT count(*) FROM public.flow_responses WHERE response_kind = 'submission')::text, (SELECT count(*) FROM public.form_submissions)::text);
  SELECT count(*) INTO v_n FROM public.form_submissions s JOIN public.flow_responses r ON r.response_id = s.id
   WHERE (r.submission_id, r.form_id, r.flow_id, r.form_version_id, r.flow_version_id, r.email, r.name, r.phone_e164, r.answers,
          r.crm_record_id, r.is_test, r.lead_label, r.page_path, r.placement, r.created_at, r.routing_status)
         IS DISTINCT FROM
         (s.id, s.form_id, s.form_id, s.form_version_id, s.form_version_id, s.email, s.name, s.phone_e164, s.answers,
          s.crm_record_id, s.is_test, s.lead_label, s.page_path, s.placement, s.created_at, s.routing_status);
  PERFORM pg_temp.chk('R-1 every submission keeps its values', v_n::text, '0');
  PERFORM pg_temp.chk('R-1 the linked session is folded into its submission',
    (SELECT session_id::text || '|' || came_back::text || '|' || state FROM public.flow_responses WHERE response_id = v_s1), v_x1::text || '|true|finished');
  PERFORM pg_temp.chk('R-1 the linked session has no row of its own', (SELECT count(*) FROM public.flow_responses WHERE response_id = v_x1)::text, '0');
  PERFORM pg_temp.chk('R-1 an open session reads in_progress', (SELECT state || '|' || response_kind FROM public.flow_responses WHERE response_id = v_x2), 'in_progress|session');
  PERFORM pg_temp.chk('R-1 an unfinished session reads stopped', (SELECT state FROM public.flow_responses WHERE response_id = v_x3), 'stopped');
  PERFORM pg_temp.chk('R-1 total = submissions + sessions without one',
    (SELECT count(*) FROM public.flow_responses)::text,
    ((SELECT count(*) FROM public.form_submissions) + (SELECT count(*) FROM public.form_sessions WHERE submission_id IS NULL))::text);
  PERFORM pg_temp.chk('R-1 a test submission stays flagged', (SELECT is_test::text FROM public.flow_responses WHERE response_id = v_s2), 'true');

  -- R-2 ----------------------------------------------------------------------
  UPDATE public.form_submissions SET entry_point = 'ad', path = '["about_you","grade_q","route_1","book"]', step_reached = 'book',
         ending = 'book', booking_key = 'bk_m51_1' WHERE id = v_s1;
  UPDATE public.form_sessions SET entry_point = 'outreach_link', path = '["about_you"]', step_reached = 'grade_q' WHERE id = v_x2;
  PERFORM pg_temp.chk('R-2 submission flow columns', (SELECT entry_point || '|' || (path->>3) || '|' || ending || '|' || booking_key FROM public.flow_responses WHERE response_id = v_s1), 'ad|book|book|bk_m51_1');
  PERFORM pg_temp.chk('R-2 session flow columns', (SELECT entry_point || '|' || step_reached FROM public.flow_responses WHERE response_id = v_x2), 'outreach_link|grade_q');
  PERFORM pg_temp.chk('R-2 junk entry point refused', left(pg_temp.st(format($q$UPDATE public.form_submissions SET entry_point = 'billboard' WHERE id = %L$q$, v_s2)), 5), '23514');
  PERFORM pg_temp.chk('R-2 a path that is not a list refused', left(pg_temp.st(format($q$UPDATE public.form_sessions SET path = '{"a":1}' WHERE id = %L$q$, v_x3)), 5), '23514');

  -- S-1 ----------------------------------------------------------------------
  FOREACH v_txt IN ARRAY ARRAY['website','call','agent','qr','flow','scheduler'] LOOP
    PERFORM pg_temp.chk('S-1 card source accepted: ' || v_txt, pg_temp.st(format($q$UPDATE public.crm_records SET source = %L WHERE id = %L$q$, v_txt, v_card)), 'ok');
  END LOOP;
  PERFORM pg_temp.chk('S-1 junk card source refused', left(pg_temp.st(format($q$UPDATE public.crm_records SET source = 'billboard' WHERE id = %L$q$, v_card)), 5), '23514');
  PERFORM pg_temp.chk('S-1 crm_vocab lists the five new sources',
    (SELECT count(*)::text FROM jsonb_array_elements(public.crm_vocab()->'sources') e WHERE e->>'id' IN ('website','call','agent','qr','flow')), '5');
  -- [TEST-MOD #4847] M60 adds creator_program (a Programme join) to the CHECK and the vocabulary: 20.
  PERFORM pg_temp.chk('S-1 crm_vocab keeps every source the CHECK allows', (SELECT jsonb_array_length(public.crm_vocab()->'sources'))::text, '20');

  -- S-2 ----------------------------------------------------------------------
  PERFORM pg_temp.chk('S-2 a flow lead is accepted', pg_temp.st($q$INSERT INTO public.leads (email_key, primary_label, labels, sources, first_seen_at, last_seen_at)
    VALUES ('m51-lead@m51.example', 'host', ARRAY['host'], ARRAY['form','flow'], now(), now())$q$), 'ok');
  PERFORM pg_temp.chk('S-2 a junk lead source is refused', left(pg_temp.st($q$INSERT INTO public.leads (email_key, primary_label, labels, sources, first_seen_at, last_seen_at)
    VALUES ('m51-junk@m51.example', 'host', ARRAY['host'], ARRAY['billboard'], now(), now())$q$), 5), '23514');
  PERFORM pg_temp.chk('S-2 a flow lead event is accepted', pg_temp.st(format($q$INSERT INTO public.lead_events (lead_id, source, source_table, source_id, label, occurred_at)
    SELECT id, 'flow', 'form_submissions', %L, 'host', now() FROM public.leads WHERE email_key = 'm51-lead@m51.example'$q$, gen_random_uuid())), 'ok');
  PERFORM pg_temp.chk('S-2 a junk lead event source is refused', left(pg_temp.st(format($q$INSERT INTO public.lead_events (lead_id, source, source_table, source_id, label, occurred_at)
    SELECT id, 'billboard', 'form_submissions', %L, 'host', now() FROM public.leads WHERE email_key = 'm51-lead@m51.example'$q$, gen_random_uuid())), 5), '23514');
  PERFORM pg_temp.chk('S-2 the Leads filter takes flow', public.leads_filter_normalize('{"sources":["flow"]}')->'sources'->>0, 'flow');
  PERFORM pg_temp.chk('S-2 the Leads filter refuses junk', left(pg_temp.st($q$SELECT public.leads_filter_normalize('{"sources":["billboard"]}')$q$), 5), '22023');

  -- F-1 ----------------------------------------------------------------------
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user(v_growth);
  PERFORM pg_temp.chk('F-1 a CRM-only member cannot create a flow', left(pg_temp.st($q$SELECT public.admin_flow_create('M51 hosts flow', 'host', 'new flow')$q$), 5), '42501');
  PERFORM pg_temp.as_user(v_web);
  PERFORM pg_temp.chk('F-1 a reason is required', left(pg_temp.st($q$SELECT public.admin_flow_create('M51 hosts flow', 'host', '  ')$q$), 5), '22023');
  v := public.admin_flow_create('M51 Hosts apply', 'host', 'Paid demo ads move to a flow');
  v_flow := (v->>'id')::uuid;
  v_rev := (v->>'draft_rev')::integer;
  RESET ROLE;
  PERFORM pg_temp.chk('F-1 the flow is a form of kind flow, draft, up for grabs',
    (SELECT kind || '|' || status || '|' || new_card_owner_rule || '|' || owner_email FROM public.forms WHERE id = v_flow), 'flow|draft|up_for_grabs|m51-web@mingla-fixture.org');
  PERFORM pg_temp.chk('F-1 create is audited with its reason',
    (SELECT admin_email || '|' || reason FROM public.admin_audit_log WHERE action = 'flow.create' AND target_id = v_flow::text), 'm51-web@mingla-fixture.org|Paid demo ads move to a flow');

  -- F-2 ----------------------------------------------------------------------
  v_def := pg_temp.qualify_def(v_rubric, v_rv, 'm51-apply-hosts');
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user(v_web);
  v := public.admin_flow_save_draft(v_flow, v_rev, v_def, 'First draft');
  PERFORM pg_temp.chk('F-2 a good draft saves with no publish problems', (v->>'draft_rev') || '|' || (v->'problems')::text, (v_rev + 1)::text || '|[]');
  PERFORM pg_temp.chk('F-2 a stale rev is a conflict', left(pg_temp.st(format($q$SELECT public.admin_flow_save_draft(%L, %s, %L::jsonb, 'again')$q$, v_flow, v_rev, v_def)), 5), 'PT409');
  v_rev := v_rev + 1;
  PERFORM pg_temp.chk('F-2 a non-flow shape is refused', left(pg_temp.st(format($q$SELECT public.admin_flow_save_draft(%L, %s, '{"fields":[]}'::jsonb, 'x')$q$, v_flow, v_rev)), 5), '22023');
  PERFORM pg_temp.as_user(v_growth);
  PERFORM pg_temp.chk('F-2 a growth member cannot save', left(pg_temp.st(format($q$SELECT public.admin_flow_save_draft(%L, %s, %L::jsonb, 'x')$q$,
    v_flow, v_rev, v_def)), 5), '42501');
  PERFORM pg_temp.as_user(v_web);
  PERFORM pg_temp.chk('F-2 the old form RPC cannot put a form definition on a flow',
    (pg_temp.st(format($q$SELECT public.admin_form_save_draft(%L, %s, '{"fields":[]}'::jsonb)$q$, v_flow, v_rev)) <> 'ok')::text, 'true');
  RESET ROLE;
  PERFORM pg_temp.chk('F-2 the flow draft is untouched', (SELECT (draft = v_def)::text || '|' || draft_rev FROM public.forms WHERE id = v_flow), 'true|' || v_rev);
  PERFORM pg_temp.chk('F-2 a flow cannot become a form', left(pg_temp.st(format($q$UPDATE public.forms SET kind = 'form' WHERE id = %L$q$, v_flow)), 5), '22023');
  PERFORM pg_temp.chk('F-2 a form cannot hold a flow definition', left(pg_temp.st(format($q$UPDATE public.forms SET draft = %L::jsonb WHERE id = %L$q$, v_def, v_form)), 5), '22023');
  PERFORM pg_temp.chk('F-2 audience none is for flows only', left(pg_temp.st(format($q$UPDATE public.forms SET audience = 'none' WHERE id = %L$q$, v_form)), 5), '23514');

  -- F-3 ----------------------------------------------------------------------
  PERFORM pg_temp.chk('F-3 the Qualify and route flow passes', pg_temp.codes(v_def), '');
  PERFORM pg_temp.chk('F-3 a Route without Otherwise is blocked',
    pg_temp.codes(jsonb_set(v_def, '{steps,2,paths,2}', '{"id":"p_else","conditions":[{"kind":"grade","in":["C"]}],"next":"start_free"}')), 'route_needs_otherwise_last');
  PERFORM pg_temp.chk('F-3 Otherwise must be last',
    pg_temp.codes(jsonb_set(v_def, '{steps,2,paths,0,otherwise}', 'true')), 'route_needs_otherwise_last');
  PERFORM pg_temp.chk('F-3 a way that stops on Details has no ending',
    pg_temp.codes(jsonb_set(v_def, '{steps,0}', '{"id":"about_you","type":"details"}')), 'no_ending');
  PERFORM pg_temp.chk('F-3 a grade condition needs an earlier graded step',
    pg_temp.codes(jsonb_set(v_def, '{steps,1,mode}', '"plain"') || '{}'), 'grade_without_graded_step,questions_empty');
  PERFORM pg_temp.chk('F-3 Route cannot set the stage (gap 4)',
    pg_temp.codes(jsonb_set(v_def, '{steps,2,paths,0,actions}', '[{"kind":"set_stage","stage":"meeting"}]')), 'route_action_not_allowed');
  PERFORM pg_temp.chk('F-3 a stage action is refused even in a draft',
    (SELECT string_agg(e->>'code', ',') FROM jsonb_array_elements(public.flows_definition_problems(
       jsonb_set(v_def, '{steps,2,paths,0,actions}', '[{"kind":"set_stage"}]'), false)) e), 'route_action_not_allowed');
  PERFORM pg_temp.chk('F-3 a button needs a destination',
    pg_temp.codes(jsonb_set(v_def, '{steps,4,blocks,1,to}', '{}')), 'button_needs_destination');
  PERFORM pg_temp.chk('F-3 a next that points backwards is blocked',
    pg_temp.codes(jsonb_set(v_def, '{steps,4,next}', '"about_you"')), 'bad_next');
  PERFORM pg_temp.chk('F-3 the score stays hidden', pg_temp.codes(jsonb_set(v_def, '{design,show_score}', 'true')), 'score_shown');
  PERFORM pg_temp.chk('F-3 a missing calendar is blocked', pg_temp.codes(jsonb_set(v_def, '{steps,3,calendar_key}', '"no-such-calendar"')), 'calendar_missing');
  PERFORM pg_temp.chk('F-3 a missing question set version is blocked', pg_temp.codes(jsonb_set(v_def, '{steps,1,question_set_version}', '999')), 'question_set_missing');

  -- F-4 ----------------------------------------------------------------------
  INSERT INTO public.form_page_slugs (slug, form_id) VALUES ('m51-taken', v_form);
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user(v_web);
  PERFORM pg_temp.chk('F-4 publish needs a reason', left(pg_temp.st(format($q$SELECT public.admin_flow_publish(%L, %s, '')$q$, v_flow, v_rev)), 5), '22023');
  v := public.admin_flow_publish(v_flow, v_rev, 'Launch the hosts flow');
  RESET ROLE;
  PERFORM pg_temp.chk('F-4 version 1 with its reason', (SELECT version || '|' || publish_reason || '|' || (definition = v_def)::text FROM public.form_versions WHERE id = (v->>'version_id')::uuid), '1|Launch the hosts flow|true');
  PERFORM pg_temp.chk('F-4 the flow is live on that version', (SELECT status || '|' || (live_version_id::text = v->>'version_id')::text FROM public.forms WHERE id = v_flow), 'live|true');
  PERFORM pg_temp.chk('F-4 its own page slug', (SELECT slug FROM public.form_page_slugs WHERE form_id = v_flow AND is_current), 'm51-apply-hosts');
  PERFORM pg_temp.chk('F-4 publish is audited with its reason',
    (SELECT reason FROM public.admin_audit_log WHERE action = 'flow.publish' AND target_id = v_flow::text), 'Launch the hosts flow');
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user(v_web);
  v := public.admin_flow_save_draft(v_flow, v_rev, pg_temp.qualify_def(v_rubric, v_rv, 'm51-apply'), 'Shorter link');
  v_rev := v_rev + 1;
  v := public.admin_flow_publish(v_flow, v_rev, 'Shorter link');
  PERFORM pg_temp.chk('F-4 a slug taken by another form is refused',
    left(pg_temp.st(format($q$SELECT public.admin_flow_save_draft(%L, %s, %L::jsonb, 'x'), public.admin_flow_publish(%L, %s, 'x')$q$,
      v_flow, v_rev, pg_temp.qualify_def(v_rubric, v_rv, 'm51-taken'), v_flow, v_rev + 1)), 5), '22023');
  RESET ROLE;
  PERFORM pg_temp.chk('F-4 version 2; the old slug stays as history',
    (SELECT (v->>'version') || '|' || string_agg(slug || ':' || is_current::text, ',' ORDER BY slug) FROM public.form_page_slugs WHERE form_id = v_flow),
    '2|m51-apply:true,m51-apply-hosts:false');
  PERFORM pg_temp.chk('F-4 version 1 is unchanged', (SELECT publish_reason FROM public.form_versions WHERE form_id = v_flow AND version = 1), 'Launch the hosts flow');
  PERFORM pg_temp.chk('F-4 a flow version without a reason is refused', left(pg_temp.st(format(
    $q$INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by) VALUES (%L, 9, %L::jsonb, %L, %L)$q$,
    v_flow, v_def, repeat('b', 64), v_web)), 5), '22023');
  PERFORM pg_temp.chk('F-4 a broken flow version is refused even with a reason', left(pg_temp.st(format(
    $q$INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by, publish_reason) VALUES (%L, 9, %L::jsonb, %L, %L, 'r')$q$,
    v_flow, jsonb_set(v_def, '{steps,2,paths,2,otherwise}', 'false'), repeat('b', 64), v_web)), 5), '22023');
  PERFORM pg_temp.chk('F-4 an old form still publishes versions without a reason', pg_temp.st(format(
    $q$INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by) VALUES (%L, 2, '{"fields":[]}', %L, %L)$q$,
    v_form, repeat('c', 64), v_web)), 'ok');

  -- F-5 ----------------------------------------------------------------------
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user(v_web);
  PERFORM pg_temp.chk('F-5 live -> paused', public.admin_flow_set_status(v_flow, 'paused', 'Ads off for the weekend')->>'status', 'paused');
  PERFORM pg_temp.chk('F-5 paused -> live', public.admin_flow_set_status(v_flow, 'live', 'Ads back on')->>'status', 'live');
  PERFORM pg_temp.chk('F-5 live -> draft is refused', left(pg_temp.st(format($q$SELECT public.admin_flow_set_status(%L, 'draft', 'x')$q$, v_flow)), 5), '22023');
  PERFORM pg_temp.chk('F-5 owner rule person needs a person', left(pg_temp.st(format($q$SELECT public.admin_flow_save_settings(%L, '{"new_card_owner_rule":"person"}', 'x')$q$, v_flow)), 5), '22023');
  PERFORM pg_temp.chk('F-5 owner rule person needs a team member', left(pg_temp.st(format($q$SELECT public.admin_flow_save_settings(%L, '{"new_card_owner_rule":"person","new_card_owner_email":"stranger@m51.example"}', 'x')$q$, v_flow)), 5), '22023');
  PERFORM pg_temp.chk('F-5 owner rule person with a team member',
    public.admin_flow_save_settings(v_flow, '{"new_card_owner_rule":"person","new_card_owner_email":"m51-growth@mingla-fixture.org"}', 'Growth takes these')->>'new_card_owner_rule', 'person');
  PERFORM pg_temp.chk('F-5 country rotation', public.admin_flow_save_settings(v_flow, '{"new_card_owner_rule":"country_rotation"}', 'Rotate by country')->>'new_card_owner_rule', 'country_rotation');
  RESET ROLE;
  PERFORM pg_temp.chk('F-5 rotation clears the person', (SELECT new_card_owner_rule || '|' || COALESCE(new_card_owner_email, '-') FROM public.forms WHERE id = v_flow), 'country_rotation|-');
  PERFORM pg_temp.chk('F-5 settings are audited before and after',
    (SELECT (metadata->'before'->>'new_card_owner_rule') || '>' || (metadata->'after'->>'new_card_owner_rule') FROM public.admin_audit_log
      WHERE action = 'flow.save_settings' AND target_id = v_flow::text AND reason = 'Rotate by country'), 'person>country_rotation');

  -- T-1 ----------------------------------------------------------------------
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user(v_web);
  PERFORM pg_temp.chk('T-1 a Website-only member cannot issue a card link', left(pg_temp.st(format(
    $q$SELECT public.flow_token_issue('outreach', %L, %L, NULL, 'whatsapp', 'x')$q$, v_flow, v_card)), 5), '42501');
  PERFORM pg_temp.as_user(v_growth);
  v_tok1 := public.flow_token_issue('outreach', v_flow, v_card, NULL, 'whatsapp', 'Send the hosts flow');
  v_tok2 := public.flow_token_issue('outreach', v_flow, v_card, NULL, 'email', 'Send the hosts flow by email');
  PERFORM pg_temp.chk('T-1 outreach needs a card', left(pg_temp.st(format($q$SELECT public.flow_token_issue('outreach', %L, NULL, NULL, 'email', 'x')$q$, v_flow)), 5), '22023');
  PERFORM pg_temp.chk('T-1 a draft or unknown flow cannot be sent', left(pg_temp.st(format($q$SELECT public.flow_token_issue('outreach', %L, %L, NULL, 'email', 'x')$q$, v_form, v_card)), 5), '22023');
  RESET ROLE;
  PERFORM pg_temp.chk('T-1 tokens are 43 url-safe characters', ((v_tok1->>'token') ~ '^[A-Za-z0-9_-]{43}$' AND (v_tok2->>'token') ~ '^[A-Za-z0-9_-]{43}$')::text, 'true');
  PERFORM pg_temp.chk('T-1 two tokens differ', ((v_tok1->>'token') <> (v_tok2->>'token'))::text, 'true');
  PERFORM pg_temp.chk('T-1 only the hash is stored',
    (SELECT (token_sha256 = encode(sha256(convert_to(v_tok1->>'token', 'UTF8')), 'hex'))::text || '|'
          || (position((v_tok1->>'token') IN row_to_json(t)::text) = 0)::text FROM public.flow_link_tokens t WHERE id = (v_tok1->>'id')::uuid), 'true|true');
  PERFORM pg_temp.chk('T-1 the token expires in 14 days', (SELECT (expires_at - created_at)::text FROM public.flow_link_tokens WHERE id = (v_tok1->>'id')::uuid), '14 days');
  PERFORM pg_temp.chk('T-1 a longer expiry is refused', left(pg_temp.st(format($q$UPDATE public.flow_link_tokens SET expires_at = created_at + interval '15 days' WHERE id = %L$q$, v_tok1->>'id')), 5), '23514');
  PERFORM pg_temp.chk('T-1 issuing is audited with the reason and without the token',
    (SELECT admin_email || '|' || reason || '|' || (position((v_tok1->>'token') IN metadata::text) = 0)::text FROM public.admin_audit_log
      WHERE action = 'flow.token_issue' AND target_id = v_tok1->>'id'), 'm51-growth@mingla-fixture.org|Send the hosts flow|true');

  -- T-2 ----------------------------------------------------------------------
  SET LOCAL ROLE service_role;
  v_prev := public.flow_token_preview(v_tok1->>'token');
  PERFORM pg_temp.chk('T-2 masked name', v_prev->'masked'->>'name', 'Tolu B.');
  PERFORM pg_temp.chk('T-2 masked phone', v_prev->'masked'->>'phone', '+234 ••• 4418');
  PERFORM pg_temp.chk('T-2 masked email', v_prev->'masked'->>'email', 't•••@harmattan-club.example');
  PERFORM pg_temp.chk('T-2 the flow and kind', (v_prev->>'flow_key') || '|' || (v_prev->>'kind') || '|' || (v_prev->>'known_card'), 'm51-hosts-apply|outreach|true');
  PERFORM pg_temp.chk('T-2 no raw details or ids in the preview',
    (position('8031234418' IN v_prev::text) = 0 AND position('Bakare' IN v_prev::text) = 0 AND position('tolu@' IN v_prev::text) = 0
     AND position(v_card::text IN v_prev::text) = 0)::text, 'true');
  PERFORM pg_temp.chk('T-2 an unknown token reads as nothing', COALESCE(public.flow_token_preview(repeat('A', 43))::text, 'NULL'), 'NULL');
  PERFORM pg_temp.chk('T-2 a malformed token reads as nothing', COALESCE(public.flow_token_preview('not a token')::text, 'NULL'), 'NULL');
  PERFORM pg_temp.chk('T-2 the hash itself is not a key', COALESCE(public.flow_token_preview(
    (SELECT token_sha256 FROM public.flow_link_tokens WHERE id = (v_tok1->>'id')::uuid))::text, 'NULL'), 'NULL');
  RESET ROLE;
  UPDATE public.flow_link_tokens SET created_at = now() - interval '15 days', expires_at = now() - interval '1 day' WHERE id = (v_tok2->>'id')::uuid;
  SET LOCAL ROLE service_role;
  PERFORM pg_temp.chk('T-2 an expired token reads as nothing', COALESCE(public.flow_token_preview(v_tok2->>'token')::text, 'NULL'), 'NULL');
  RESET ROLE;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user(v_growth);
  PERFORM public.flow_token_revoke((v_tok1->>'id')::uuid, 'Wrong person');
  PERFORM pg_temp.chk('T-2 revoking twice is refused', left(pg_temp.st(format($q$SELECT public.flow_token_revoke(%L, 'again')$q$, v_tok1->>'id')), 5), 'P0002');
  RESET ROLE;
  SET LOCAL ROLE service_role;
  PERFORM pg_temp.chk('T-2 a revoked token reads as nothing', COALESCE(public.flow_token_preview(v_tok1->>'token')::text, 'NULL'), 'NULL');

  -- T-3 ----------------------------------------------------------------------
  v_tok3 := public.flow_token_issue_system('handoff', v_flow, v_card, NULL, NULL);
  PERFORM pg_temp.chk('T-3 the system issues a hand-off token', (public.flow_token_preview(v_tok3->>'token')->>'kind'), 'handoff');
  PERFORM pg_temp.chk('T-3 first use is stamped', public.flow_token_mark_used(v_tok3->>'token')::text, 'true');
  RESET ROLE;
  SELECT used_at::text INTO v_txt FROM public.flow_link_tokens WHERE id = (v_tok3->>'id')::uuid;
  SET LOCAL ROLE service_role;
  PERFORM public.flow_token_mark_used(v_tok3->>'token');
  PERFORM pg_temp.chk('T-3 a later use keeps the first time', (SELECT used_at::text FROM public.flow_link_tokens WHERE id = (v_tok3->>'id')::uuid), v_txt);
  PERFORM pg_temp.chk('T-3 a revoked token cannot be used', public.flow_token_mark_used(v_tok1->>'token')::text, 'false');
  RESET ROLE;
  PERFORM pg_temp.chk('T-3 mask: US number', public.flows_mask_phone('+14155550123'), '+1 ••• 0123');
  PERFORM pg_temp.chk('T-3 mask: UK number', public.flows_mask_phone('+447911123456'), '+44 ••• 3456');
  PERFORM pg_temp.chk('T-3 mask: one-word name', public.flows_mask_name('  Tolu  '), 'Tolu');
  PERFORM pg_temp.chk('T-3 mask: short phone gives nothing', COALESCE(public.flows_mask_phone('+234'), 'NULL'), 'NULL');
END
$t$;

SET CONSTRAINTS ALL IMMEDIATE;

DO $r$
DECLARE x record; v_fail integer := 0; v_all integer := 0;
BEGIN
  FOR x IN SELECT * FROM m51_results ORDER BY seq LOOP
    v_all := v_all + 1;
    IF x.ok THEN RAISE WARNING 'PASS %', x.label;
    ELSE v_fail := v_fail + 1; RAISE WARNING 'FAIL % (%)', x.label, x.detail; END IF;
  END LOOP;
  IF v_all < 100 THEN RAISE EXCEPTION 'ISSUE-4847 M51 recorded only % checks', v_all; END IF;
  IF v_fail > 0 THEN RAISE EXCEPTION 'ISSUE-4847 M51 FAIL: % of % checks failed', v_fail, v_all; END IF;
  RAISE WARNING 'ISSUE-4847 M51: % of % checks passed', v_all, v_all;
END
$r$;

ROLLBACK;
