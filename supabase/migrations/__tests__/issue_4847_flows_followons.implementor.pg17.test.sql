-- MINGLA-INVARIANT: I-4847-FLOW-PUBLIC-NO-SCORE | issue #4847 | the public projection of a live flow (site_public_forms) carries question wording and answer labels only: no points, cut-offs, rules, Route paths or conditions, grades or owner; an unpublished or paused flow is not served.
-- MINGLA-INVARIANT: I-4847-STAFF-BOOK-CRM-ONLY | issue #4847 | only a CRM-area staff member prepares or links a staff booking, never for a Do not contact card, and the link moves the card to Demo booked on the linked-demo proof with the staff member as actor.
-- issue #4847 M54 (20290221104847_issue_4847_m54_flows_followons.sql), Flows build stage S4b. Run after the full chain on PostgreSQL 17.
--
--   B-1..B-6  Book it for them: prepare (details carry over), refusals (no area, Do not contact, no email), link (Demo booked,
--             proof actor, History, audit), a public booking cannot be linked as a staff one, a booking with no social saves
--   Q-1..Q-2  Question sets: Save as a copy (reason required, new name, copied questions, books_as); reach (cards, flows)
--   F-1       First sale by grade
--   W-1       Will it send? (yes/no only; no pixel id, token or token name in the answer; the runner switch)
--   D-1       Draft saves: no reason, no audit row; publish still needs a reason
--   P-1       The public flow: questions and labels, no scoring data, no Route conditions; paused and draft not served
--   T-1       Masked prefill: masked only; unknown, other flow, used, expired, revoked give nothing; Not you? revokes
--   K-1       Books as: set with a reason; a flow booking carries it; a plain form's booking is not a flow booking
--
-- FAILS-ON-REVERT: on the chain without M54 the suite fails at once (flows_staff_book_prepare missing).
BEGIN;
SET LOCAL client_min_messages = warning;
-- #4847 S6 (M56): flows run only while Flows is switched on; this suite tests the flow runtime, so it switches it on
-- inside its own transaction (rolled back). On a chain without M56 the row does not exist and nothing changes.
UPDATE public.ops_settings SET value = '{"on": true}'::jsonb WHERE key = 'flows_runtime_on';

CREATE TEMP TABLE m54_results (seq serial, label text, ok boolean, detail text);
GRANT ALL ON m54_results TO PUBLIC;
GRANT ALL ON SEQUENCE m54_results_seq_seq TO PUBLIC;
CREATE FUNCTION pg_temp.chk(p_label text, p_got text, p_want text) RETURNS void LANGUAGE sql AS $fn$
  INSERT INTO m54_results (label, ok, detail) VALUES (p_label, p_got IS NOT DISTINCT FROM p_want, format('got %s, want %s', p_got, p_want))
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
  v_web    constant uuid := '48475400-0000-4000-a000-000000000001';
  v_growth constant uuid := '48475400-0000-4000-a000-000000000002';
  v_nobody constant uuid := '48475400-0000-4000-a000-000000000003';
  v_card uuid; v_dnc uuid; v_noemail uuid; v_bk uuid; v_pub uuid; r jsonb; v_n integer;
  v_rubric uuid; v_rv integer; v_icp text; v_def jsonb; v_flow uuid; v_ver uuid; v_paused uuid; v_draft uuid;
  v_tok jsonb; v_tok2 jsonb; v_sub uuid; v_form uuid; v_fver uuid; v_txt text; v_rev integer;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_web, 'm54-web@mingla-fixture.org', now()), (v_growth, 'm54-growth@mingla-fixture.org', now()), (v_nobody, 'm54-nobody@mingla-fixture.org', now());
  INSERT INTO public.admin_team_members (email, role, status, accepted_at) VALUES
    ('m54-web@mingla-fixture.org', 'website', 'active', now()), ('m54-growth@mingla-fixture.org', 'growth', 'active', now());

  -- Cards ---------------------------------------------------------------------
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by)
  VALUES ('hosts', 'Harmattan Club', 'contacted', 'Kemi Ade', 'm54', 'm54') RETURNING id INTO v_card;
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by) VALUES
    (v_card, 'email', 'kemi@harmattan-m54.example.org', public.crm_ident_key('email', 'kemi@harmattan-m54.example.org'), 'm54'),
    (v_card, 'phone', '+2348031234554', public.crm_ident_key('phone', '+2348031234554'), 'm54');
  INSERT INTO public.crm_records (pipeline, name, stage, stage_reason, contact, created_by, updated_by, contact_rule, contact_rule_reason, contact_rule_by, contact_rule_at)
  VALUES ('hosts', 'Lantern Room DNC', 'lost', 'no_response', 'Dnc Person', 'm54', 'm54', 'do_not_contact', 'asked', 'm54', now()) RETURNING id INTO v_dnc;
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  VALUES (v_dnc, 'email', 'dnc@m54-fixture.org', public.crm_ident_key('email', 'dnc@m54-fixture.org'), 'm54');
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by)
  VALUES ('hosts', 'Lantern Room No Email', 'contacted', 'Ope Noemail', 'm54', 'm54') RETURNING id INTO v_noemail;

  -- B-1..B-3 prepare ------------------------------------------------------------
  PERFORM pg_temp.chk('B-2 anon cannot prepare', has_function_privilege('anon', 'public.flows_staff_book_prepare(uuid)', 'EXECUTE')::text, 'false');
  PERFORM pg_temp.chk('B-2 anon cannot link', has_function_privilege('anon', 'public.flows_staff_book_link(uuid,text)', 'EXECUTE')::text, 'false');
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user(v_nobody);
  PERFORM pg_temp.chk('B-2 a person with no CRM area is refused', pg_temp.st(format('SELECT public.flows_staff_book_prepare(%L)', v_card)), '42501');
  PERFORM pg_temp.as_user(v_web);
  PERFORM pg_temp.chk('B-2 a Website editor (no CRM area) is refused', pg_temp.st(format('SELECT public.flows_staff_book_prepare(%L)', v_card)), '42501');
  PERFORM pg_temp.as_user(v_growth);
  r := public.flows_staff_book_prepare(v_card);
  PERFORM pg_temp.chk('B-1 the card''s details carry over', concat_ws('|', r->>'ok', r->>'name', r->>'business', r->>'email', r->>'phone'),
                      'true|Kemi Ade|Harmattan Club|kemi@harmattan-m54.example.org|+2348031234554');
  PERFORM pg_temp.chk('B-3 Do not contact is refused', public.flows_staff_book_prepare(v_dnc)->>'error', 'do_not_contact');
  PERFORM pg_temp.chk('B-3 no email is refused', public.flows_staff_book_prepare(v_noemail)->>'error', 'no_email');
  RESET ROLE;

  -- B-6 a staff booking with no social saves (the edge function writes it with the service role).
  INSERT INTO public.book_call_leads (booking_key, audience, icp, name, email, venue, call_at, status, source, phone_e164)
  VALUES ('gcal:m54-staff', 'host', 'events', 'Kemi Ade', 'kemi@harmattan-m54.example.org', 'Harmattan Club', now() + interval '3 days', 'booked', 'staff', '+2348031234554')
  RETURNING id INTO v_bk;
  PERFORM pg_temp.chk('B-6 a booking with no social is saved', (v_bk IS NOT NULL)::text, 'true');
  INSERT INTO public.book_call_leads (booking_key, audience, icp, name, email, venue, social_platform, social_url, call_at, status, source)
  VALUES ('gcal:m54-public', 'host', 'events', 'Kemi Ade', 'kemi@harmattan-m54.example.org', 'Harmattan Club', 'instagram', 'https://instagram.com/harmattan', now() + interval '4 days', 'booked', 'website')
  RETURNING id INTO v_pub;

  -- B-4..B-5 link ---------------------------------------------------------------
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user(v_nobody);
  PERFORM pg_temp.chk('B-2 no CRM area cannot link', pg_temp.st(format('SELECT public.flows_staff_book_link(%L, %L)', v_card, 'gcal:m54-staff')), '42501');
  PERFORM pg_temp.as_user(v_growth);
  PERFORM pg_temp.chk('B-5 a public booking cannot be linked as a staff booking', pg_temp.st(format('SELECT public.flows_staff_book_link(%L, %L)', v_card, 'gcal:m54-public')), '22023');
  PERFORM pg_temp.chk('B-3 a Do not contact card cannot be linked', pg_temp.st(format('SELECT public.flows_staff_book_link(%L, %L)', v_dnc, 'gcal:m54-staff')), '22023');
  r := public.flows_staff_book_link(v_card, 'gcal:m54-staff');
  RESET ROLE;
  PERFORM pg_temp.chk('B-4 linked and moved to Demo booked', concat_ws('|', r->>'linked', (SELECT stage FROM public.crm_records WHERE id = v_card)), 'true|meeting');
  PERFORM pg_temp.chk('B-4 the link names the staff member',
    (SELECT concat_ws('|', link_source, linked_by, linked_via) FROM public.crm_record_demos WHERE booking_id = v_bk), 'picked|m54-growth@mingla-fixture.org|staff_book');
  PERFORM pg_temp.chk('B-4 History: Demo booked by <staff> for <lead>',
    (SELECT count(*) FROM public.crm_activity WHERE record_id = v_card AND kind = 'note' AND body LIKE 'Demo booked by % for Kemi Ade:%' AND actor_email = 'm54-growth@mingla-fixture.org')::text, '1');
  PERFORM pg_temp.chk('B-4 audited with the staff member as actor',
    (SELECT count(*) FROM public.admin_audit_log WHERE action = 'flow.staff_book' AND target_id = v_card::text)::text, '1');
  PERFORM pg_temp.chk('B-4 the stage move is recorded for undo', (SELECT count(*) FROM public.crm_booking_moves WHERE booking_id = v_bk AND record_id = v_card)::text, '1');

  -- Q-1 Save as a copy --------------------------------------------------------------
  SELECT rb.id, rv.version, rb.icp INTO v_rubric, v_rv, v_icp FROM public.grading_rubrics rb
    JOIN public.grading_rubric_versions rv ON rv.id = rb.live_version_id WHERE rb.pipeline = 'hosts' ORDER BY rb.icp LIMIT 1;
  PERFORM pg_temp.chk('fixture: a live hosts question set', (v_rubric IS NOT NULL)::text, 'true');
  UPDATE public.crm_icps SET books_as = 'restaurants' WHERE pipeline = 'hosts' AND id = v_icp;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user(v_growth);
  PERFORM pg_temp.chk('Q-1 a copy needs a reason', pg_temp.st(format($$SELECT public.flows_question_set_copy('hosts', %L, 'M54 Copy', '')$$, v_icp)), '22023');
  r := public.flows_question_set_copy('hosts', v_icp, 'M54 Copy', 'Try a shorter set');
  RESET ROLE;
  PERFORM pg_temp.chk('Q-1 the copy is a new host type with its own saved set',
    (SELECT (rb.live_version_id IS NOT NULL)::text FROM public.grading_rubrics rb WHERE rb.pipeline = 'hosts' AND rb.icp = r->>'icp'), 'true');
  PERFORM pg_temp.chk('Q-1 the copy has the same questions',
    (SELECT (a.questions = b.questions)::text FROM public.grading_rubric_versions a, public.grading_rubric_versions b
      WHERE a.id = (SELECT live_version_id FROM public.grading_rubrics WHERE id = v_rubric)
        AND b.id = (SELECT live_version_id FROM public.grading_rubrics WHERE pipeline = 'hosts' AND icp = r->>'icp')), 'true');
  PERFORM pg_temp.chk('Q-1 the copy books as the source does', (SELECT books_as FROM public.crm_icps WHERE pipeline = 'hosts' AND id = r->>'icp'), 'restaurants');
  PERFORM pg_temp.chk('Q-1 the copy is audited', (SELECT count(*) FROM public.admin_audit_log WHERE action = 'crm.icp_add' AND target_id = 'hosts:' || (r->>'icp'))::text, '1');

  -- P-1 / Q-2 fixtures: a live flow asking this set, a paused one, a draft one --------------------
  v_def := jsonb_build_object('schema', 'flow/1', 'steps', jsonb_build_array(
      jsonb_build_object('id', 'about_you', 'type', 'details', 'next', 'grade_q', 'fields', jsonb_build_array(jsonb_build_object('key', 'email', 'required', true), jsonb_build_object('key', 'secret_note'))),
      jsonb_build_object('id', 'grade_q', 'type', 'questions', 'mode', 'graded', 'question_set_id', v_rubric, 'question_set_version', v_rv, 'next', 'route_1'),
      jsonb_build_object('id', 'route_1', 'type', 'route', 'paths', jsonb_build_array(
        jsonb_build_object('id', 'p_a', 'conditions', jsonb_build_array(jsonb_build_object('kind', 'grade', 'is', jsonb_build_array('A'))), 'next', 'book'),
        jsonb_build_object('id', 'p_else', 'otherwise', true, 'next', 'thanks'))),
      jsonb_build_object('id', 'book', 'type', 'booking', 'calendar_key', 'host-demo', 'owner_email', 'owner@m54.example.org'),
      jsonb_build_object('id', 'thanks', 'type', 'page', 'blocks', jsonb_build_array(jsonb_build_object('type', 'heading', 'text', 'Thanks', 'points', 9)))),
    'design', jsonb_build_object('layout', 'split'),
    'entry_points', jsonb_build_array(jsonb_build_object('id', 'own', 'kind', 'own_page', 'slug', 'm54-hosts', 'version', jsonb_build_object('head', 'Sell out', 'grade', 'A'))),
    'tracking', jsonb_build_object('lead_on', 'about_you'));
  INSERT INTO public.forms (key, name, audience, kind, draft, new_card_owner_rule, created_by, updated_by, owner_email)
  VALUES ('m54-hosts', 'M54 Host flow', 'host', 'flow', '{"schema":"flow/1","steps":[{"id":"about_you","type":"details"}],"design":{},"entry_points":[],"tracking":{}}'::jsonb, 'up_for_grabs', v_web, v_web, 'owner@m54.example.org') RETURNING id INTO v_flow;
  ALTER TABLE public.form_versions DISABLE TRIGGER USER;    -- the fixture's version is stored as-is (publish rules are M51's own suite)
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by, publish_reason)
  VALUES (v_flow, 1, v_def, repeat('e', 64), v_web, 'M54 test') RETURNING id INTO v_ver;
  ALTER TABLE public.form_versions ENABLE TRIGGER USER;
  UPDATE public.forms SET status = 'live', live_version_id = v_ver WHERE id = v_flow;
  INSERT INTO public.forms (key, name, audience, kind, draft, new_card_owner_rule, created_by, updated_by)
  VALUES ('m54-paused', 'M54 Paused flow', 'host', 'flow', '{"schema":"flow/1","steps":[{"id":"about_you","type":"details"}],"design":{},"entry_points":[],"tracking":{}}'::jsonb, 'up_for_grabs', v_web, v_web) RETURNING id INTO v_paused;
  ALTER TABLE public.form_versions DISABLE TRIGGER USER;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by, publish_reason)
  VALUES (v_paused, 1, v_def, repeat('f', 64), v_web, 'M54 test') RETURNING id INTO v_fver;
  ALTER TABLE public.form_versions ENABLE TRIGGER USER;
  UPDATE public.forms SET status = 'paused', live_version_id = v_fver WHERE id = v_paused;
  INSERT INTO public.forms (key, name, audience, kind, draft, new_card_owner_rule, created_by, updated_by)
  VALUES ('m54-draft', 'M54 Draft flow', 'host', 'flow', '{"schema":"flow/1","steps":[{"id":"about_you","type":"details"}],"design":{},"entry_points":[],"tracking":{}}'::jsonb, 'up_for_grabs', v_web, v_web) RETURNING id INTO v_draft;

  -- P-1 -----------------------------------------------------------------------------
  r := public.site_public_forms();
  PERFORM pg_temp.chk('P-1 the live flow is served as a flow', concat_ws('|', r->v_flow::text->>'kind', r->v_flow::text->'flow'->>'schema', r->v_flow::text->>'audience'), 'flow|flow/1|host');
  PERFORM pg_temp.chk('P-1 a paused flow is not served', (r ? v_paused::text)::text, 'false');
  PERFORM pg_temp.chk('P-1 a draft flow is not served', (r ? v_draft::text)::text, 'false');
  v_txt := (r->v_flow::text->'flow')::text;
  PERFORM pg_temp.chk('P-1 graded questions carry wording and answer labels',
    (jsonb_array_length(r->v_flow::text->'flow'->'steps'->1->'questions') > 0
     AND r->v_flow::text->'flow'->'steps'->1->'questions'->0 ? 'wording'
     AND r->v_flow::text->'flow'->'steps'->1->'questions'->0->'answers'->0 ? 'label')::text, 'true');
  PERFORM pg_temp.chk('P-1 no points, cut-offs, rules or grade actions', (v_txt !~ '"(points|points_override|cutoffs|rules|grade_actions|ng_band|us_band)"')::text, 'true');
  PERFORM pg_temp.chk('P-1 no Route paths or conditions, no grade, no owner', (v_txt !~ '"(paths|conditions|otherwise|grade|owner_email)"' AND v_txt !~ 'owner@m54')::text, 'true');
  PERFORM pg_temp.chk('P-1 the Route step is its id and type only', (r->v_flow::text->'flow'->'steps'->2)::text, '{"id": "route_1", "type": "route"}');
  PERFORM pg_temp.chk('P-1 unknown fields are dropped', (v_txt !~ 'secret_note')::text, 'true');
  PERFORM pg_temp.chk('P-1 page blocks, design and entry versions are served',
    concat_ws('|', r->v_flow::text->'flow'->'steps'->4->'blocks'->0->>'text', r->v_flow::text->'flow'->'design'->>'layout', r->v_flow::text->'flow'->'entry_points'->0->'version'->>'head'),
    'Thanks|split|Sell out');
  PERFORM pg_temp.chk('P-1 the graded step books as its host type', r->v_flow::text->'flow'->'steps'->1->>'books_as', 'restaurants');
  PERFORM pg_temp.chk('P-1 anon cannot read the projection directly', has_function_privilege('anon', 'public.flows_public_definition(jsonb,text)', 'EXECUTE')::text, 'false');

  -- Q-2 reach ------------------------------------------------------------------------
  INSERT INTO public.crm_record_icps (record_id, pipeline, icp, is_main, added_by) VALUES (v_card, 'hosts', v_icp, true, 'm54')
    ON CONFLICT (record_id, pipeline, icp) DO UPDATE SET is_main = true;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user(v_growth);
  r := public.flows_question_set_reach('hosts', v_icp);
  PERFORM pg_temp.chk('Q-2 reach counts the cards graded by the set (at least this one)', ((r->>'cards')::integer >= 1)::text, 'true');
  PERFORM pg_temp.chk('Q-2 reach counts the flows that ask it (live, paused)', (SELECT count(*) FROM jsonb_array_elements(r->'flow_list') x WHERE x->>'id' IN (v_flow::text, v_paused::text))::text, '2');
  PERFORM pg_temp.as_user(v_nobody);
  PERFORM pg_temp.chk('Q-2 no area is refused', pg_temp.st(format($$SELECT public.flows_question_set_reach('hosts', %L)$$, v_icp)), '42501');
  RESET ROLE;

  -- F-1 First sale by grade ------------------------------------------------------------
  INSERT INTO public.form_submissions (form_id, form_version_id, lead_label, idempotency_key, email, name, answers, page_path, placement, ads_allowed, flow_grade, crm_record_id)
  VALUES (v_flow, v_ver, 'host', gen_random_uuid(), 'kemi@harmattan-m54.example.org', 'Kemi Ade', '{}', '/apply/m54-hosts', 'form_page', false, 'A', v_card);
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by) VALUES ('hosts', 'M54 Seller', 'contacted', 'Sade Sells', 'm54', 'm54') RETURNING id INTO v_noemail;
  ALTER TABLE public.crm_record_pipelines DISABLE TRIGGER USER;    -- the fixture places the card at First sale (proof rules are M2's suite)
  UPDATE public.crm_record_pipelines SET stage = 'first_sale' WHERE record_id = v_noemail AND pipeline = 'hosts';
  ALTER TABLE public.crm_record_pipelines ENABLE TRIGGER USER;
  INSERT INTO public.form_submissions (form_id, form_version_id, lead_label, idempotency_key, email, name, answers, page_path, placement, ads_allowed, flow_grade, crm_record_id)
  VALUES (v_flow, v_ver, 'host', gen_random_uuid(), 'sade@m54.example.org', 'Sade Sells', '{}', '/apply/m54-hosts', 'form_page', false, 'A', v_noemail),
         (v_flow, v_ver, 'host', gen_random_uuid(), 'c@m54.example.org', 'Cee', '{}', '/apply/m54-hosts', 'form_page', false, 'C', v_card);
  INSERT INTO public.form_submissions (form_id, form_version_id, lead_label, idempotency_key, email, answers, page_path, placement, ads_allowed, flow_grade, crm_record_id, is_test)
  VALUES (v_flow, v_ver, 'host', gen_random_uuid(), 't@m54.example.org', '{}', '/apply/m54-hosts', 'form_page', false, 'A', v_noemail, true);
  -- [TEST-MOD #4847] M60: card_links is the one owner of a response's card, so a response is put on its card the way a
  -- person links it (by hand), never by writing crm_record_id into the row.
  PERFORM public.card_link_write('form_submissions', x.id,
                                 public.card_link_resolve('form_submissions', x.id, NULL) || jsonb_build_object('state', 'on_card', 'record_id', x.rec, 'candidates', jsonb_build_array(x.rec)),
                                 true, 'm54@mingla-fixture.org', 'm54')
     FROM (VALUES ((SELECT id FROM public.form_submissions WHERE email = 'kemi@harmattan-m54.example.org'), v_card),
                  ((SELECT id FROM public.form_submissions WHERE email = 'sade@m54.example.org'), v_noemail),
                  ((SELECT id FROM public.form_submissions WHERE email = 'c@m54.example.org'), v_card)) AS x(id, rec);
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user(v_web);
  r := public.flows_first_sale_by_grade(v_flow, 90);
  RESET ROLE;
  PERFORM pg_temp.chk('F-1 A: 2 responses, 1 reached First sale (the test row is left out)',
    (SELECT concat_ws('/', x->>'responses', x->>'first_sale') FROM jsonb_array_elements(r) x WHERE x->>'grade' = 'A'), '2/1');
  PERFORM pg_temp.chk('F-1 C: 1 response, none reached First sale',
    (SELECT concat_ws('/', x->>'responses', x->>'first_sale') FROM jsonb_array_elements(r) x WHERE x->>'grade' = 'C'), '1/0');

  -- W-1 Will it send? -------------------------------------------------------------------
  DELETE FROM public.ad_connections WHERE platform = 'meta' AND lane = 'consumer';
  INSERT INTO public.ad_connections (platform, lane, display_name, auth_kind, external_account_id, token_env_var, extra, status)
  VALUES ('meta', 'consumer', 'M54 Meta', 'system_user_token', 'act_m54', 'META_M54_SYSTEM_TOKEN', '{"pixel_id":"PIXEL5454"}'::jsonb, 'connected');
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user(v_web);
  r := public.flows_will_it_send();
  RESET ROLE;
  PERFORM pg_temp.chk('W-1 Meta pixel present', r->'meta'->>'pixel', 'true');
  PERFORM pg_temp.chk('W-1 no pixel id, token or token name is returned', (r::text !~ 'PIXEL5454' AND r::text !~ 'META_M54' AND r::text !~ 'act_m54')::text, 'true');
  PERFORM pg_temp.chk('W-1 CAPI token is a yes/no', jsonb_typeof(r->'meta'->'capi_token'), 'boolean');
  PERFORM pg_temp.chk('W-1 HostQualifiedLead follows the runner switch', r->'meta'->>'qualified_lead_on',
    COALESCE((SELECT (s.value->>'on')::boolean FROM public.ops_settings s WHERE s.key = 'outreach_runner'), false)::text);
  PERFORM pg_temp.chk('W-1 TikTok and Reddit are not set up', concat_ws('|', r->'tiktok'->>'set_up', r->'reddit'->>'set_up'), 'false|false');

  -- D-1 Draft saves -------------------------------------------------------------------------
  SELECT draft_rev INTO v_rev FROM public.forms WHERE id = v_draft;
  SELECT count(*) INTO v_n FROM public.admin_audit_log WHERE action = 'flow.save_draft' AND target_id = v_draft::text;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user(v_web);
  r := public.admin_flow_save_draft(v_draft, v_rev, '{"schema":"flow/1","steps":[{"id":"about_you","type":"details"}],"design":{},"entry_points":[],"tracking":{}}'::jsonb, NULL);
  PERFORM pg_temp.chk('D-1 a draft saves with no reason', r->>'draft_rev', (v_rev + 1)::text);
  r := public.admin_flow_save_draft(v_draft, v_rev + 1, '{"schema":"flow/1","steps":[{"id":"about_you","type":"details"}],"design":{},"entry_points":[],"tracking":{}}'::jsonb);
  PERFORM pg_temp.chk('D-1 the reason can be left out entirely', r->>'draft_rev', (v_rev + 2)::text);
  r := public.admin_flow_save_draft(v_draft, v_rev + 2, '{"schema":"flow/1","steps":[{"id":"about_you","type":"details"}],"design":{},"entry_points":[],"tracking":{}}'::jsonb, 'Restored version 1: wrong copy');
  PERFORM pg_temp.chk('D-1 a restore (a save with a reason) still saves', r->>'draft_rev', (v_rev + 3)::text);
  PERFORM pg_temp.chk('D-1 publish still needs a reason', pg_temp.st(format($$SELECT public.admin_flow_publish(%L, %s, '')$$, v_draft, v_rev + 3)), '22023');
  RESET ROLE;
  PERFORM pg_temp.chk('D-1 no audit row for the two draft saves, one for the restore',
    (SELECT count(*) FROM public.admin_audit_log WHERE action = 'flow.save_draft' AND target_id = v_draft::text)::text, (v_n + 1)::text);
  PERFORM pg_temp.chk('D-1 the restore''s reason is kept',
    (SELECT count(*) FROM public.admin_audit_log WHERE action = 'flow.save_draft' AND target_id = v_draft::text AND reason = 'Restored version 1: wrong copy')::text, '1');

  -- T-1 Masked prefill and Not you? ------------------------------------------------------------
  v_tok := public.flow_token_issue_system('outreach', v_flow, v_card, NULL, 'whatsapp');
  r := public.flows_public_preview(v_flow, v_tok->>'token');
  PERFORM pg_temp.chk('T-1 the preview is masked', concat_ws('|', r->>'kind', r->'masked'->>'name', r->'masked'->>'phone', r->'masked'->>'email'),
                      'outreach|Kemi A.|+234 ••• 4554|k•••@harmattan-m54.example.org');
  PERFORM pg_temp.chk('T-1 no raw contact in the preview', (r::text !~ 'kemi@' AND r::text !~ '8031234554' AND r::text !~ 'Ade')::text, 'true');
  PERFORM pg_temp.chk('T-1 another flow''s token gives nothing', (public.flows_public_preview(v_paused, v_tok->>'token') IS NULL)::text, 'true');
  PERFORM pg_temp.chk('T-1 an unknown token gives nothing', (public.flows_public_preview(v_flow, repeat('A', 43)) IS NULL)::text, 'true');
  PERFORM pg_temp.chk('T-1 a malformed token gives nothing', (public.flows_public_preview(v_flow, 'short') IS NULL)::text, 'true');
  PERFORM pg_temp.chk('T-1 anon cannot call the preview', has_function_privilege('anon', 'public.flows_public_preview(uuid,text)', 'EXECUTE')::text, 'false');
  PERFORM public.flow_token_mark_used(v_tok->>'token');
  PERFORM pg_temp.chk('T-1 a used token gives nothing', (public.flows_public_preview(v_flow, v_tok->>'token') IS NULL)::text, 'true');
  v_tok2 := public.flow_token_issue_system('outreach', v_flow, v_card, NULL, 'email');
  UPDATE public.flow_link_tokens SET created_at = now() - interval '15 days', expires_at = now() - interval '1 day' WHERE id = (v_tok2->>'id')::uuid;
  PERFORM pg_temp.chk('T-1 an expired token gives nothing', (public.flows_public_preview(v_flow, v_tok2->>'token') IS NULL)::text, 'true');
  v_tok2 := public.flow_token_issue_system('outreach', v_flow, v_card, NULL, 'email');
  PERFORM pg_temp.chk('T-1 Not you? for another flow does nothing', public.flows_public_not_you(v_paused, v_tok2->>'token')::text, 'false');
  PERFORM pg_temp.chk('T-1 Not you? revokes the token', public.flows_public_not_you(v_flow, v_tok2->>'token')::text, 'true');
  PERFORM pg_temp.chk('T-1 a revoked token gives nothing', (public.flows_public_preview(v_flow, v_tok2->>'token') IS NULL)::text, 'true');
  PERFORM pg_temp.chk('T-1 the revoke is recorded', (SELECT revoked_by FROM public.flow_link_tokens WHERE id = (v_tok2->>'id')::uuid), 'visitor (Not you?)');
  PERFORM pg_temp.chk('T-1 a second Not you? is a no-op', public.flows_public_not_you(v_flow, v_tok2->>'token')::text, 'false');

  -- K-1 Books as ------------------------------------------------------------------------------
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.as_user(v_growth);
  PERFORM pg_temp.chk('K-1 Books as needs a reason', pg_temp.st(format($$SELECT public.flows_host_type_books_as_set('hosts', %L, 'hotels', '')$$, v_icp)), '22023');
  PERFORM pg_temp.chk('K-1 Books as refuses a value the scheduler does not have', pg_temp.st(format($$SELECT public.flows_host_type_books_as_set('hosts', %L, 'spaceships', 'try')$$, v_icp)), '22023');
  r := public.flows_host_type_books_as_set('hosts', v_icp, 'hotels', 'They book as hotels');
  PERFORM pg_temp.chk('K-1 Books as reads back', public.flows_host_types_books_as('hosts')->>v_icp, 'hotels');
  PERFORM pg_temp.as_user(v_nobody);
  PERFORM pg_temp.chk('K-1 no area cannot set Books as', pg_temp.st(format($$SELECT public.flows_host_type_books_as_set('hosts', %L, 'hotels', 'x')$$, v_icp)), '42501');
  RESET ROLE;
  SELECT id INTO v_sub FROM public.form_submissions WHERE form_id = v_flow AND crm_record_id = v_card AND flow_grade = 'A' LIMIT 1;
  r := public.flows_booking_carry(v_sub);
  PERFORM pg_temp.chk('K-1 a flow booking is carried with its card''s Books as', concat_ws('|', r->>'is_flow', r->>'books_as'), 'true|hotels');
  SELECT f.id, f.live_version_id INTO v_form, v_fver FROM public.forms f WHERE f.kind = 'form' AND f.live_version_id IS NOT NULL LIMIT 1;
  IF v_form IS NOT NULL THEN
    INSERT INTO public.form_submissions (form_id, form_version_id, lead_label, idempotency_key, email, answers, page_path, placement, ads_allowed)
    VALUES (v_form, v_fver, 'host', gen_random_uuid(), 'plain@m54.example.org', '{}', '/apply/x', 'form_page', false) RETURNING id INTO v_sub;
    PERFORM pg_temp.chk('K-1 a plain form''s booking is not a flow booking', (public.flows_booking_carry(v_sub) IS NULL)::text, 'true');
  END IF;
  PERFORM pg_temp.chk('K-1 anon cannot read the carry', has_function_privilege('anon', 'public.flows_booking_carry(uuid)', 'EXECUTE')::text, 'false');
END
$t$;

DO $r$
DECLARE v_fail integer; v_all integer; v_lines text;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO v_fail, v_all FROM m54_results;
  IF v_fail > 0 THEN
    SELECT string_agg(format('FAIL %s: %s', label, detail), E'\n' ORDER BY seq) INTO v_lines FROM m54_results WHERE NOT ok;
    RAISE EXCEPTION E'ISSUE-4847 M54: % of % checks failed\n%', v_fail, v_all, v_lines;
  END IF;
  RAISE WARNING 'ISSUE-4847 M54: % of % checks passed', v_all, v_all;
END
$r$;

ROLLBACK;
