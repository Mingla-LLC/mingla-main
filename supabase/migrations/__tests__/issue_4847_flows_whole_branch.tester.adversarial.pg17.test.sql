-- MINGLA-INVARIANT: I-4847-FLOWS-NO-PUBLIC-DEFINER | issue #4847 | no SECURITY DEFINER function M51-M59 create is open to anon or PUBLIC, the public flow projection never carries scoring, and a switched-off flow is never served.
-- issue #4847 Flows, whole-branch tester pass (adversarial). Run after the full chain (M51 to M59) on PostgreSQL 17.
--
--   SD-1  no SECURITY DEFINER function created or replaced by M51-M59 is executable by anon or PUBLIC
--         (checked with has_function_privilege / the ACL, because the local pg17 image crashes on a denied call)
--   SD-2  every one of them that authenticated may run refuses a signed-in person with no team role
--         (called for real with NULL arguments: refused, or returns nothing; never returns data)
--   PJ-1  the public flow projection (site_public_forms) never carries points, cut-offs, grade rules or a score
--   PJ-2  flows_public_questions never carries points or cut-offs, for every live question set
--   URL-1 every link a flow token produces carries only the token and the entry point (no email, phone or name)
--   TB-1  the four tables M51-M59 create keep RLS on with no anon or signed-in table rights; the flow_responses view is
--         security_invoker and closed to anon and signed-in people
--   OFF-1 with the Flows switch off a live flow is not served and its session save is refused; switched on, it is served
--   PJ-3  with Flows switched on (every flow served) the public projection still carries no scoring and no route rules
--   MV-1  a moved form stays a form until its own use_flow is on, even with the global switch on
--   NY-1  "Not you": a token previews only masked details, only for its own flow; Not you revokes it, after which the
--         preview, Not you and mark-used all give nothing; a token for one flow cannot be revoked through another
--   M59-1 a CRM member who is not admin, with no team lead set, cannot change the call schedule
--   RT-1  both publish-check overloads (flows_definition_problems) are SECURITY DEFINER with an empty search_path
--   RT-2  a signed-in CRM member who is not a Website editor gets no publish check (42501, 2 and 3 arguments)
--   RT-3  a Website editor gets it (the live /schedule flow has nothing to fix); nobody signed in runs flows_answer_lines
--   RT-4  a response's graded answers come back as question wording and answer label only: no keys, no points
--   RT2-1 (retest 2) three people with the same name and business, each with their own email and phone: three cards, all
--         routed, each card holds only its own email (a name alone never merges two people)
--   RT2-2 a returning person matched by email (other letters case, another name, no phone) keeps her card and its business
--   RT2-3 a returning person matched by phone with a new email keeps her card; five responses make three cards
--   RT2-4 Unfinished and Did not book: booked = Finished; shown the calendar 2 h ago and left = Unfinished + Did not book
--         (detail, list row and the Unfinished filter); at the calendar 5 min ago = still going
--   RT3-1 (final gate) a newcomer whose name AND bracketed "Name (contact)" title are both taken by other cards gets her
--         own routed card holding her phone and email; the plain card and the decoys gain nothing
--   RT3-2 her email tokens greet her by name (first_name, name), never with the bracket or the random mark of the title
--   RT3-3 she comes back by phone (new email) and by email (other letters case, no phone): her own card both times
--   RT3-4 a second newcomer with the same name whose bracketed email title is taken: another card, never shared
--   RT3-5 flows_entry_word is closed to anon and signed-in people, and every entry point reads as words
--   RT3-6 the M56 "moved" mark is a lone boolean true, only on a moved flow served as its old form, and that entry is
--         otherwise exactly the form's own projection (no moved_at, use_flow, flow version or scoring rides along)
--   RT4-1 (final gate 4) only the flows actor on a flow- channel and the sweep's system actor on the system channel may set
--         the hidden twin mark (crm_records.name_twin), with the tools actor on a tool- channel and the lead-match data move
--         (final gate 4); 20 other actor and channel pairs (agents via claude or codex, a person, the forms actor, the tools
--         actor off its channel, letters case, a trailing space) are refused and write nothing
--   RT4-2 a signed-in owner's crm_record_create and crm_record_update refuse the mark; direct reads and writes are closed
--   RT4-3 with only a twin holding a name, a person adding the name again still gets the duplicate answer
--   RT4-4 a moved form's name is optional only behind a live outreach link of this flow to a live card: forged, expired,
--         revoked, other-flow and deleted-card links (and no link) keep it required (field:name) and attach nothing; behind
--         the live link a typed name is still checked
--   RT4-5 the running (M56) forms_session_make_card makes a twin and never brackets a contact
--   RT4-6 no view, publication or other function reads name_twin; the card, list and duplicate-check json never carry it
--   RT5-1 (final gate 4) a twin renamed (its person, or its name by any writer) onto a name and business another live card holds is
--         refused (duplicate_name) exactly as an ordinary card is; renamed onto a free name it is an ordinary card
--   RT5-2 a deleted twin is restored while its namesake is live, and keeps its hidden mark
--   RT5-3 a tool report's name clash makes her own card (plain name, business, mark), paired as a possible duplicate
--   RT5-4 a card titled "<name> (<their email>)" holding another email never receives a tool report (email or phone only)
--   RT5-5 the leads-into-cards data move makes a twin titled by the plain name, never "Name (email)"
--   RT5-6 site_public_form_now is exactly one moved form's entry of the public projection, and nothing for other keys
--   RT5-7 Did not book is cleared (Finished) once a demo is booked on the response's card from any path
--   RT6-1 (final gate 5) as anon, site_public_form_now is NULL or exactly the anonymous site_public_content entry for every
--         forms key and injection-shaped probe (archived, draft, never-moved and plain forms give NULL; no draft, scoring or
--         internal keys); it is plain STABLE SQL with no dynamic EXECUTE, granted only to anon, authenticated and service_role
--   RT6-2 a twin moved onto a business where its name is taken is refused in exactly an ordinary card's words; a
--         letters-case rename keeps the twin; a free business makes it an ordinary card
--   RT6-3 an ordinary live namesake still blocks a restore; with only a twin holding the name the card comes back
--   RT6-4 a demo booked on the card before the response began never clears Did not book
--
-- Statement order: the switch is OFF for SD-1, SD-2, PJ-1, PJ-2 and URL-1 (as shipped), then turned on in this
-- transaction only. Everything rolls back.
--
-- FAILS-ON-REVERT: drop the REVOKE on any M51-M59 SECURITY DEFINER function (Supabase's default privileges then
-- grant anon EXECUTE) and SD-1 fails; add "points" to flows_public_questions' projection and PJ-2 fails; remove the
-- flows_in_use check from flows_session_save and OFF-1 fails; drop the form_id match from flows_public_not_you and
-- NY-1 fails. Remove the forms_can_edit guard from flows_definition_problems and RT-2 fails. Restore M52's unguarded business_name
-- UPDATE and RT2-1 fails; drop flows_response_state from flows_responses_list / flows_response_detail and RT2-4 fails.
-- Restore the acccde5093 flows_card_for_response (ELSE takes any duplicate's card) and RT3-1 and RT3-4 fail (3 checks);
-- restore the acccde5093 site_public_forms (no mark) and RT3-6 fails twice; add moved_at to the mark and RT3-6 fails.
-- Final gate 4 (verified on a fresh replay of 787adb6764): drop the channel half of the crm_record_create_core twin gate and
-- RT4-1 fails; relax the moved form's name for any token string (not the looked-up card) and RT4-4 fails; restore the
-- 3686e80d30 flows_step and the suite stops at RT4-4 (validation); restore the 3b145b0fe4 forms_session_make_card and
-- RT4-5 fails; add a view over name_twin and RT4-6 fails.
-- Final gate 4 fixes (verified on a fresh replay of 16e7cc004e, each in a rolled-back transaction): drop the trigger
-- crm_4847_zz_twin_key and RT5-1 fails (4 checks) with RT5-2; restore the M29 crm_record_restore and RT5-2 fails; restore
-- the b2d22fc05d tool_report_card and RT5-3 (2 checks) and RT5-4 fail (the decoy gets the report: matched); restore the M18
-- crm_4847_match_leads and RT5-5 fails; restore the b2d22fc05d flows_responses_list / flows_response_detail and RT5-7
-- fails; drop site_public_form_now and the suite stops at RT5-6; restore the b2d22fc05d crm_record_create_core gate and
-- RT5-3, RT5-4 and RT5-5 fail.
-- Final gate 5 (verified on a fresh replay of 1bbae192d4, each in a rolled-back transaction): drop site_public_form_now's
-- status = 'live' filter and RT6-1 fails (an archived moved form is served); add moved_at to its entry and RT5-6 and RT6-1
-- fail; drop the trigger crm_4847_zz_twin_key and RT6-2 fails with RT5-1/RT5-2; restore the M29 crm_record_restore and
-- RT6-3 fails with RT5-2; make crm_record_restore skip its name check and RT6-3 fails; drop "since" from
-- flows_card_booking_since and RT6-4 fails.
BEGIN;
SET LOCAL client_min_messages = warning;
CREATE TEMP TABLE wb_results (seq serial, label text, ok boolean, detail text);
GRANT ALL ON wb_results TO PUBLIC; GRANT ALL ON SEQUENCE wb_results_seq_seq TO PUBLIC;
CREATE FUNCTION pg_temp.chk(p_label text, p_ok boolean, p_detail text) RETURNS void LANGUAGE sql AS $fn$
  INSERT INTO wb_results (label, ok, detail) VALUES (p_label, COALESCE(p_ok, false), p_detail)
$fn$;
CREATE FUNCTION pg_temp.st(p_sql text) RETURNS text LANGUAGE plpgsql AS $fn$
BEGIN
  EXECUTE p_sql;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END
$fn$;
-- [TEST-MOD #4847] M60 (G-1): a card is made only fully graded, with a seeding city. The About-you flows below gain a
-- graded step (the event organiser question set) after About you, and graded_step answers it with the top answers and a
-- seeding city, so a newcomer still gets her card from the flow and every name-and-identifier rule is checked as before.
INSERT INTO public.seeding_cities (google_place_id, name, country, country_code, center_lat, center_lng, bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
VALUES ('wb-lagos', 'Lagos WB', 'Nigeria', 'NG', 6.5, 3.4, 6.4, 3.3, 6.6, 3.5);
CREATE FUNCTION pg_temp.eo() RETURNS public.grading_rubrics LANGUAGE sql AS $fn$
  SELECT r.* FROM public.grading_rubrics r WHERE r.pipeline = 'hosts' AND r.icp = 'event_organizer' $fn$;
CREATE FUNCTION pg_temp.with_grade(p jsonb) RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT jsonb_set(p, '{steps}', jsonb_build_array(jsonb_set(p->'steps'->0, '{next}', '"grade_q"'),
           jsonb_build_object('id', 'grade_q', 'type', 'questions', 'mode', 'graded', 'question_set_id', (pg_temp.eo()).id,
             'question_set_version', (SELECT rv.version FROM public.grading_rubric_versions rv WHERE rv.id = (pg_temp.eo()).live_version_id),
             'next', p->'steps'->0->'next'))
         || (SELECT jsonb_agg(st ORDER BY o) FROM jsonb_array_elements(p->'steps') WITH ORDINALITY t(st, o) WHERE o > 1)) $fn$;
CREATE FUNCTION pg_temp.eo_top() RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT jsonb_object_agg(q->>'key', (SELECT a->>'key' FROM jsonb_array_elements(q->'answers') a ORDER BY (a->>'points')::integer DESC LIMIT 1))
    FROM jsonb_array_elements((SELECT rv.questions FROM public.grading_rubric_versions rv WHERE rv.id = (pg_temp.eo()).live_version_id)) q $fn$;
CREATE FUNCTION pg_temp.graded_step(p jsonb) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE r jsonb;
BEGIN
  r := public.flows_step(p || jsonb_build_object('answers', COALESCE(p->'answers', '{}'::jsonb)
         || jsonb_build_object('city', (SELECT id FROM public.seeding_cities WHERE google_place_id = 'wb-lagos'))));
  PERFORM public.flows_step(jsonb_build_object('form_id', p->'form_id', 'response_key', p->'response_key', 'step_id', 'grade_q', 'answers', pg_temp.eo_top()));
  RETURN r;
END
$fn$;
-- A tool report's About step answered in full (its pre-filled ICP, the top answers, the seeding city): the report is graded.
CREATE FUNCTION pg_temp.tool_about(p_lead uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE v_q jsonb; v_icp text; v_ans jsonb;
BEGIN
  v_q := public.tool_about_questions(p_lead, NULL);
  v_icp := COALESCE(v_q->>'icp', v_q->'icp_choices'->0->>'id');
  v_q := public.tool_about_questions(p_lead, v_icp);
  SELECT jsonb_object_agg(q->>'key', q->'answers'->0->>'key') INTO v_ans FROM jsonb_array_elements(v_q->'questions') q;
  RETURN public.tool_about_save(p_lead, jsonb_build_object('icp', v_icp, 'answers', v_ans,
           'region_id', (SELECT id FROM public.seeding_cities WHERE google_place_id = 'wb-lagos')));
END
$fn$;
CREATE FUNCTION pg_temp.jkeys(j jsonb) RETURNS SETOF text LANGUAGE sql AS $fn$
  WITH RECURSIVE t(v) AS (
    SELECT j
    UNION ALL
    SELECT x.c FROM t, LATERAL (
      SELECT value FROM jsonb_each(CASE WHEN jsonb_typeof(t.v) = 'object' THEN t.v END)
      UNION ALL SELECT value FROM jsonb_array_elements(CASE WHEN jsonb_typeof(t.v) = 'array' THEN t.v END)) x(c))
  SELECT k FROM t, jsonb_object_keys(CASE WHEN jsonb_typeof(t.v) = 'object' THEN t.v END) AS k
$fn$;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;

CREATE TEMP TABLE wb_fns AS
  SELECT p.oid, p.proname, pg_get_function_identity_arguments(p.oid) AS args, p.pronargs, p.proargtypes
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.prosecdef AND p.proname = ANY (ARRAY['admin_flow_create','admin_flow_publish','admin_flow_save_draft','admin_flow_save_settings','admin_flow_set_status','admin_form_archive','admin_form_duplicate','admin_leads_list','automation_4847_card','automation_4847_event_from_demo','automation_4847_matches','automation_save','crm_4847_ad_subject','crm_4847_answers_save_core','crm_4847_regrade','crm_call_schedule_set','crm_demo_set_outcome','crm_duplicate_candidates','crm_engine_book_move','crm_engine_close_reason','crm_history','crm_next_action_compute','crm_record_demos_json','crm_vocab','crm_zz_next_action_on_demo','demo_outcome_needing','flow_token_issue','flow_token_issue_system','flow_token_mark_used','flow_token_preview','flow_token_revoke','flows_actor_email','flows_anonymous_purge','flows_answer_lines','flows_answers_grade','flows_blank_definition','flows_booking_carry','flows_booking_link','flows_call_is_history','flows_card_for_response','flows_card_tokens','flows_condition_match','flows_definition_problems','flows_did_not_book','flows_entry_source','flows_icp_word','flows_first_sale_by_grade','flows_forms_guard','flows_grade_response','flows_host_type_books_as_set','flows_host_types_books_as','flows_in_use','flows_is_flow_version','flows_leads_waiting','flows_list','flows_live_version','flows_mask_email','flows_mask_name','flows_mask_phone','flows_note','flows_public_definition','flows_public_not_you','flows_public_preview','flows_public_questions','flows_qualified_lead_queue','flows_question_set_copy','flows_question_set_reach','flows_read_gate','flows_response_detail','flows_response_state','flows_responses_list','flows_results','flows_route_context','flows_route_pick','flows_runtime_on','flows_s6_call_definition','flows_s6_call_design','flows_s6_form_to_flow','flows_s6_make_flows','flows_s6_migrate_forms','flows_s6_schedule_definition','flows_session_save','flows_staff_book_link','flows_staff_book_prepare','flows_step','flows_step_number','flows_step_word','flows_submit_mode','flows_switch_state','flows_token_make','flows_unfinished_sweep','flows_versions','flows_versions_guard','flows_will_it_send','forms_flow_version_same_form','forms_session_make_card','gmail_ingest_message','lead_ingest','leads_filter_normalize','leads_filter_scan','scheduler_qualify','site_public_forms','tool_cards_settings_get','tool_cards_settings_set','tool_follow_on_lead_ok','tool_follow_on_link','tool_follow_on_set','tool_follow_ons_get','tool_report_card','tool_report_card_trigger','tool_report_link','tool_report_name','touches_apply','touches_card','touches_counts','touches_dry_run','touches_is_auto_reply','touches_lost_decide','touches_on_activity','touches_on_email','touches_rules_cfg','touches_rules_get','touches_rules_set','touches_summary']);
GRANT SELECT ON wb_fns TO PUBLIC;

DO $t$
DECLARE r record; v_bad text := ''; v_n int := 0;
BEGIN
  FOR r IN SELECT * FROM wb_fns LOOP
    v_n := v_n + 1;
    IF has_function_privilege('anon', r.oid, 'EXECUTE') THEN v_bad := v_bad || r.proname || '(' || r.args || ') anon; '; END IF;
    IF EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
               WHERE p.oid = r.oid AND a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN v_bad := v_bad || r.proname || ' PUBLIC; '; END IF;
  END LOOP;
  PERFORM pg_temp.chk('SD-1 no M51-M59 SECURITY DEFINER function is open to anon or PUBLIC (' || v_n || ' checked)', v_bad = '' AND v_n > 30, NULLIF(v_bad, ''));
END
$t$;

-- SD-2: a signed-in person with no team role.
DO $t$
DECLARE r record; v_sql text; v_out text; v_bad text := ''; v_n int := 0; v_user constant uuid := '48470000-7e57-4000-a000-0000000000a1';
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_user, 'wb-nobody@mingla-fixture.org', now()) ON CONFLICT DO NOTHING;
  PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated', 'email', 'wb-nobody@mingla-fixture.org')::text, true);
  FOR r IN SELECT * FROM wb_fns WHERE has_function_privilege('authenticated', oid, 'EXECUTE') LOOP
    v_n := v_n + 1;
    SELECT format('SELECT (public.%I(%s))::text', r.proname, COALESCE(string_agg('NULL::' || format_type(t, NULL), ', ' ORDER BY o), ''))
      INTO v_sql FROM unnest(r.proargtypes::oid[]) WITH ORDINALITY AS a(t, o);
    BEGIN
      EXECUTE 'SET LOCAL ROLE authenticated';
      EXECUTE v_sql INTO v_out;
      EXECUTE 'RESET ROLE';
      IF v_out IS NOT NULL AND v_out NOT IN ('[]', '{}', 'false', '0', 'null') AND v_out !~ '^\{"ok": ?false' AND v_out !~ '"error"' THEN
        v_bad := v_bad || r.proname || ' => ' || left(v_out, 80) || '; ';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      EXECUTE 'RESET ROLE';
      IF SQLSTATE NOT IN ('42501', '28000', 'P0001', '22023', '22004', '23502', 'PT403', 'PT401') THEN
        v_bad := v_bad || r.proname || ' raised ' || SQLSTATE || ' ' || left(SQLERRM, 60) || '; ';
      END IF;
    END;
  END LOOP;
  PERFORM pg_temp.chk('SD-2 every authenticated-callable M51-M59 function gives a no-role person nothing (' || v_n || ' called)', v_bad = '' AND v_n > 5, NULLIF(v_bad, ''));
END
$t$;

-- PJ-1 / PJ-2: scoring never leaves in the public projection.
DO $t$
DECLARE v jsonb; v_hit text; r record; v_bad text := ''; v_n int := 0;
BEGIN
  v := public.site_public_forms();
  SELECT string_agg(DISTINCT k, ',') INTO v_hit FROM pg_temp.jkeys(v) AS k
   WHERE k IN ('points', 'cutoffs', 'cutoff', 'cut_offs', 'score', 'grade_rules', 'rules', 'weights', 'grade_actions', 'scoring');
  PERFORM pg_temp.chk('PJ-1 site_public_forms carries no scoring keys', v IS NOT NULL AND v_hit IS NULL, v_hit);
  FOR r IN SELECT rb.pipeline || ':' || rb.icp AS key, rb.id::text AS rid, rv.version::text AS ver FROM public.grading_rubrics rb JOIN public.grading_rubric_versions rv ON rv.id = rb.live_version_id LOOP
    v_n := v_n + 1;
    BEGIN
      v := public.flows_public_questions(r.rid, r.ver);
    EXCEPTION WHEN OTHERS THEN v := NULL; END;
    SELECT string_agg(DISTINCT k, ',') INTO v_hit FROM pg_temp.jkeys(v) AS k WHERE k IN ('points', 'cutoffs', 'cutoff', 'score', 'grade_rules', 'weights', 'scoring');
    IF v_hit IS NOT NULL THEN v_bad := v_bad || r.key || ': ' || v_hit || '; '; END IF;
    IF COALESCE(jsonb_array_length(v), 0) = 0 THEN v_bad := v_bad || r.key || ': no questions came back; '; END IF;
  END LOOP;
  PERFORM pg_temp.chk('PJ-2 flows_public_questions carries no points or cut-offs (' || v_n || ' live question sets)', v_bad = '', NULLIF(v_bad, ''));
END
$t$;

-- URL-1: links made from a flow token carry no personal data.
DO $t$
DECLARE v_card uuid; v_flow uuid; v jsonb; v_txt text; v_bad text := '';
BEGIN
  SELECT id INTO v_flow FROM public.forms WHERE kind = 'flow' AND status = 'live' ORDER BY created_at LIMIT 1;
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by)
  VALUES ('hosts', 'Wb Probe Brand', 'prospect', 'Adaeze Probe', 'wb', 'wb') RETURNING id INTO v_card;
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  VALUES (v_card, 'email', 'adaeze.probe@mingla-fixture.org', public.crm_ident_key('email', 'adaeze.probe@mingla-fixture.org'), 'wb'),
         (v_card, 'phone', '+2348030009911', public.crm_ident_key('phone', '+2348030009911'), 'wb');
  v := public.flow_token_issue_system('outreach', v_flow, v_card, NULL, NULL);
  v_txt := v::text;
  IF v_txt ~* 'adaeze|probe@|8030009911|%40' THEN v_bad := v_bad || 'token issue output: ' || v_txt || '; '; END IF;
  IF COALESCE(v->>'url', v->>'link', '') <> '' AND COALESCE(v->>'url', v->>'link') !~ '^[^?]*\?(t=[A-Za-z0-9_-]+)(&ep=[a-z_]+)?(&[a-z_]+=[A-Za-z0-9_-]+)*$' THEN
    v_bad := v_bad || 'url shape: ' || COALESCE(v->>'url', v->>'link') || '; ';
  END IF;
  v := public.flows_public_preview(v_flow, v->>'token');
  IF v::text ~* 'adaeze.probe@|8030009911' THEN v_bad := v_bad || 'preview leaks raw contact; '; END IF;
  PERFORM pg_temp.chk('URL-1 a flow token link and its preview carry no raw email, phone or full name', v_flow IS NOT NULL AND v_bad = '', COALESCE(NULLIF(v_bad, ''), CASE WHEN v_flow IS NULL THEN 'no live flow' END));
END
$t$;

SELECT 'RESULT ' || CASE WHEN ok THEN 'PASS ' ELSE 'FAIL ' END || label || COALESCE(' :: ' || detail, '') FROM wb_results ORDER BY seq;

-- TB-1: the new tables and the view stay closed.
DO $t$
DECLARE r record; v_bad text := '';
BEGIN
  FOR r IN SELECT c.oid, c.relname, c.relkind, c.relrowsecurity, c.reloptions FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relname IN ('flows_form_moves', 'flow_link_tokens', 'tool_follow_ons', 'tool_report_cards', 'flow_responses') LOOP
    IF r.relkind = 'r' AND NOT r.relrowsecurity THEN v_bad := v_bad || r.relname || ' RLS off; '; END IF;
    IF r.relkind = 'v' AND NOT COALESCE('security_invoker=true' = ANY (r.reloptions), false) THEN v_bad := v_bad || r.relname || ' not security_invoker; '; END IF;
    IF has_table_privilege('anon', r.oid, 'SELECT') OR has_table_privilege('anon', r.oid, 'INSERT') OR has_table_privilege('anon', r.oid, 'UPDATE')
       OR has_table_privilege('anon', r.oid, 'DELETE') THEN v_bad := v_bad || r.relname || ' anon has rights; '; END IF;
    IF has_table_privilege('authenticated', r.oid, 'SELECT') OR has_table_privilege('authenticated', r.oid, 'INSERT')
       OR has_table_privilege('authenticated', r.oid, 'UPDATE') OR has_table_privilege('authenticated', r.oid, 'DELETE') THEN
      v_bad := v_bad || r.relname || ' authenticated has rights; ';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = r.relname
                AND (p.roles && ARRAY['anon', 'public']::name[])) THEN v_bad := v_bad || r.relname || ' has an anon/public policy; '; END IF;
  END LOOP;
  PERFORM pg_temp.chk('TB-1 the Flows tables and view are closed to anon and signed-in people', v_bad = '', NULLIF(v_bad, ''));
END
$t$;

-- M59-1: a non-admin CRM member with no team lead set is refused.
DO $t$
DECLARE v_member constant uuid := '48470000-7e57-4000-a000-0000000000b1'; v_got text;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_member, 'wb-member@mingla-fixture.org', now()) ON CONFLICT DO NOTHING;
  INSERT INTO public.admin_team_members (email, role, status, accepted_at) VALUES ('wb-member@mingla-fixture.org', 'growth', 'active', now());
  UPDATE public.ops_settings SET value = value - 'lead' WHERE key = 'call_schedule';
  PERFORM set_config('request.jwt.claim.sub', v_member::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated', 'email', 'wb-member@mingla-fixture.org')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_got := pg_temp.st($$SELECT public.crm_call_schedule_set('{"daily_calls": 13}'::jsonb, 'wb probe')$$);
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.chk('M59-1 a member who is not admin, with no lead set, is refused', v_got = '42501', 'got ' || v_got);
  PERFORM pg_temp.chk('M59-1 and the schedule did not change',
    COALESCE((SELECT value->>'daily_calls' FROM public.ops_settings WHERE key = 'call_schedule'), 'unset') <> '13', NULL);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
END
$t$;

-- OFF-1 / MV-1 / PJ-3: the switch.
DO $t$
DECLARE v_book uuid; v_moved uuid; v jsonb; v_got text; v_hit text; v_n int;
BEGIN
  SELECT id INTO v_book FROM public.forms WHERE key = 'book-a-call-website';
  SELECT id INTO v_moved FROM public.forms WHERE kind = 'flow' AND moved_at IS NOT NULL ORDER BY key LIMIT 1;
  UPDATE public.ops_settings SET value = jsonb_build_object('on', false) WHERE key = 'flows_runtime_on';
  v := public.site_public_forms();
  PERFORM pg_temp.chk('OFF-1 switch off: the /schedule flow is not served', NOT (v ? v_book::text), NULL);
  PERFORM pg_temp.chk('OFF-1 switch off: no flow is served at all',
    NOT EXISTS (SELECT 1 FROM jsonb_each(v) e WHERE e.value->>'kind' = 'flow'), NULL);
  PERFORM pg_temp.chk('OFF-1 switch off: a moved form is still served as its old form',
    v_moved IS NOT NULL AND (v ? v_moved::text) AND (v->v_moved::text->>'kind') IS DISTINCT FROM 'flow', v_moved::text);
  v_got := pg_temp.st(format($$SELECT public.flows_session_save(jsonb_build_object('response_key', gen_random_uuid(), 'form_id', %L::uuid,
             'contact', jsonb_build_object('email', 'wb-off@mingla-fixture.org')))$$, v_book));
  PERFORM pg_temp.chk('OFF-1 switch off: saving a session on the flow is refused', v_got = '22023', 'got ' || v_got);
  PERFORM pg_temp.chk('OFF-1 switch off: nothing was saved',
    NOT EXISTS (SELECT 1 FROM public.form_sessions WHERE email = 'wb-off@mingla-fixture.org'), NULL);

  UPDATE public.ops_settings SET value = jsonb_build_object('on', true) WHERE key = 'flows_runtime_on';
  v := public.site_public_forms();
  PERFORM pg_temp.chk('OFF-1 switch on: the /schedule flow is served as a flow', v->v_book::text->>'kind' = 'flow', v->v_book::text->>'kind');
  v_got := pg_temp.st(format($$SELECT public.flows_session_save(jsonb_build_object('response_key', gen_random_uuid(), 'form_id', %L::uuid,
             'contact', jsonb_build_object('email', 'wb-on@mingla-fixture.org')))$$, v_book));
  PERFORM pg_temp.chk('OFF-1 switch on: saving a session works', v_got = 'ok' AND EXISTS (SELECT 1 FROM public.form_sessions WHERE email = 'wb-on@mingla-fixture.org'), 'got ' || v_got);
  PERFORM pg_temp.chk('MV-1 switch on, use_flow off: the moved form is still its old form',
    (v->v_moved::text->>'kind') IS DISTINCT FROM 'flow', v->v_moved::text->>'kind');
  v_got := pg_temp.st(format($$SELECT public.flows_session_save(jsonb_build_object('response_key', gen_random_uuid(), 'form_id', %L::uuid))$$, v_moved));
  PERFORM pg_temp.chk('MV-1 switch on, use_flow off: a flow session on the moved form is refused', v_got = '22023', 'got ' || v_got);

  UPDATE public.forms SET use_flow = true WHERE kind = 'flow';
  v := public.site_public_forms();
  PERFORM pg_temp.chk('MV-1 use_flow on: the moved form is served as a flow', v->v_moved::text->>'kind' = 'flow', v->v_moved::text->>'kind');
  SELECT count(*) INTO v_n FROM jsonb_each(v) e WHERE e.value->>'kind' = 'flow';
  SELECT string_agg(DISTINCT k, ',') INTO v_hit FROM pg_temp.jkeys(v) AS k
   WHERE k IN ('points', 'cutoffs', 'cutoff', 'cut_offs', 'score', 'grade_rules', 'rules', 'weights', 'grade_actions', 'scoring', 'when', 'conditions', 'paths', 'grade');
  PERFORM pg_temp.chk('PJ-3 every flow served (' || v_n || '): no scoring or route rules in the public projection',
    v_n >= 7 AND v_hit IS NULL, COALESCE(v_hit, 'only ' || v_n || ' flows'));
END
$t$;

-- NY-1: masked prefill and "Not you".
DO $t$
DECLARE v_book uuid; v_other uuid; v_card uuid; v jsonb; v_tok text; v_got text;
BEGIN
  SELECT id INTO v_book FROM public.forms WHERE key = 'book-a-call-website';
  SELECT id INTO v_other FROM public.forms WHERE key = 'creators-call';
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by)
  VALUES ('hosts', 'Harmattan Club', 'prospect', 'Tolu Bankole', 'wb', 'wb') RETURNING id INTO v_card;
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  VALUES (v_card, 'email', 'tolu.bankole@mingla-fixture.org', public.crm_ident_key('email', 'tolu.bankole@mingla-fixture.org'), 'wb'),
         (v_card, 'phone', '+2348030004418', public.crm_ident_key('phone', '+2348030004418'), 'wb');
  v_tok := public.flow_token_issue_system('outreach', v_book, v_card, NULL, 'email')->>'token';
  v := public.flows_public_preview(v_book, v_tok);
  PERFORM pg_temp.chk('NY-1 the preview shows masked details only', v IS NOT NULL AND v ? 'masked'
    AND v::text !~* 'bankole|tolu\.bankole@|8030004418' AND v::text ~ '4418', v::text);
  PERFORM pg_temp.chk('NY-1 the preview carries no card id, flow key or expiry', NOT (v ?| ARRAY['known_card', 'flow_key', 'expires_at', 'crm_record_id']), v::text);
  PERFORM pg_temp.chk('NY-1 the token previews nothing through another flow', public.flows_public_preview(v_other, v_tok) IS NULL, NULL);
  PERFORM pg_temp.chk('NY-1 Not you through another flow does nothing', NOT public.flows_public_not_you(v_other, v_tok)
    AND public.flows_public_preview(v_book, v_tok) IS NOT NULL, NULL);
  PERFORM pg_temp.chk('NY-1 a malformed token previews nothing', public.flows_public_preview(v_book, left(v_tok, 42) || '!') IS NULL, NULL);
  PERFORM pg_temp.chk('NY-1 Not you on its own flow revokes it', public.flows_public_not_you(v_book, v_tok), NULL);
  PERFORM pg_temp.chk('NY-1 after Not you the preview is gone', public.flows_public_preview(v_book, v_tok) IS NULL, NULL);
  PERFORM pg_temp.chk('NY-1 after Not you a second Not you is refused', NOT public.flows_public_not_you(v_book, v_tok), NULL);
  PERFORM pg_temp.chk('NY-1 after Not you the token cannot be used', NOT public.flow_token_mark_used(v_tok), NULL);
  PERFORM pg_temp.chk('NY-1 the revoke is audited as the visitor',
    EXISTS (SELECT 1 FROM public.flow_link_tokens t WHERE t.token_sha256 = encode(sha256(convert_to(v_tok, 'UTF8')), 'hex')
             AND t.revoked_by = 'visitor (Not you?)'), NULL);
END
$t$;

-- RT-1..RT-4 (retest after rework, 17 Dec 2026): the publish check is definer now, so who may call it matters.
DO $t$
DECLARE
  v_growth constant uuid := '48470000-7e57-4000-a000-0000000000c1';
  v_web    constant uuid := '48470000-7e57-4000-a000-0000000000c2';
  v_def jsonb; v_live jsonb; v_ver uuid; v_qstep jsonb; v_qs jsonb; v_ans jsonb := '{}'::jsonb; v_in jsonb := '{}'::jsonb;
  v_lines jsonb; v_got2 text; v_got3 text; v_n int; v_bad text;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_growth, 'wb-growth@mingla-fixture.org', now()), (v_web, 'wb-web@mingla-fixture.org', now()) ON CONFLICT DO NOTHING;
  INSERT INTO public.admin_team_members (email, role, status, accepted_at) VALUES
    ('wb-growth@mingla-fixture.org', 'growth', 'active', now()), ('wb-web@mingla-fixture.org', 'website', 'active', now());
  SELECT v.id, v.definition INTO v_ver, v_live FROM public.forms f JOIN public.form_versions v ON v.id = f.live_version_id
   WHERE f.key = 'book-a-call-website';
  v_def := COALESCE(v_live, public.flows_blank_definition());

  -- RT-1: both overloads are SECURITY DEFINER with an empty search_path.
  SELECT count(*) INTO v_n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'flows_definition_problems' AND p.prosecdef AND p.proconfig @> ARRAY['search_path=""'];
  PERFORM pg_temp.chk('RT-1 both publish-check overloads are SECURITY DEFINER with search_path set', v_n = 2, 'got ' || v_n);

  -- RT-2: a signed-in team member who works the pipelines but is not a Website editor is refused (2 and 3 arguments).
  PERFORM set_config('request.jwt.claim.sub', v_growth::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_growth, 'role', 'authenticated', 'email', 'wb-growth@mingla-fixture.org')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_got2 := pg_temp.st(format('SELECT public.flows_definition_problems(%L::jsonb, true)', v_def));
  v_got3 := pg_temp.st(format('SELECT public.flows_definition_problems(%L::jsonb, true, %L)', v_def, 'host'));
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.chk('RT-2 a CRM member who is not a Website editor gets no publish check (2 args)', v_got2 = '42501', 'got ' || v_got2);
  PERFORM pg_temp.chk('RT-2 a CRM member who is not a Website editor gets no publish check (3 args)', v_got3 = '42501', 'got ' || v_got3);

  -- RT-3: the Website editor gets an answer (an array) for the live /schedule flow, and it finds nothing to fix.
  PERFORM set_config('request.jwt.claim.sub', v_web::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_web, 'role', 'authenticated', 'email', 'wb-web@mingla-fixture.org')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_got3 := (public.flows_definition_problems(v_def, true, 'host'))::text;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.chk('RT-3 a Website editor gets the publish check for the /schedule flow', v_live IS NOT NULL AND v_got3 = '[]', 'got ' || COALESCE(v_got3, 'null'));
  -- (ACL check, not a call: the local pg17 image crashes on a denied call, see SD-1)
  PERFORM pg_temp.chk('RT-3 signed-in people cannot call the internal answer and did-not-book readers',
    NOT has_function_privilege('authenticated', 'public.flows_answer_lines(uuid, jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.flows_did_not_book(uuid, text, text, text)', 'EXECUTE'), NULL);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);

  -- RT-4: the answer lines for a graded question set carry each question's words and the chosen label, never points.
  SELECT st INTO v_qstep FROM jsonb_array_elements(v_live->'steps') st WHERE st->>'type' = 'questions' AND st->>'mode' = 'graded' LIMIT 1;
  v_qs := public.flows_public_questions(v_qstep->>'question_set_id', v_qstep->>'question_set_version');
  SELECT jsonb_object_agg(q->>'key', q->'answers'->0->>'key') INTO v_ans FROM jsonb_array_elements(v_qs) q;
  v_in := jsonb_build_object(v_qstep->>'id', v_ans);
  v_lines := public.flows_answer_lines(v_ver, v_in);
  SELECT string_agg(k, ',') INTO v_bad FROM pg_temp.jkeys(v_lines) AS k WHERE k NOT IN ('question', 'answer');
  PERFORM pg_temp.chk('RT-4 one plain line per graded question, question and answer only',
    jsonb_array_length(v_qs) > 0 AND jsonb_array_length(v_lines) = jsonb_array_length(v_qs) AND v_bad IS NULL, COALESCE(v_bad, v_lines::text));
  PERFORM pg_temp.chk('RT-4 every line shows the answer label, never its key or points',
    NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_lines) l, jsonb_array_elements(v_qs) q
                 WHERE l->>'question' = q->>'wording' AND l->>'answer' IS DISTINCT FROM q->'answers'->0->>'label')
    AND v_lines::text !~* '"points"|cutoff', v_lines::text);
END
$t$;

-- RT2-1..RT2-4 (retest 2, 17 Dec 2026): card routing after the P0-R1 fix, and Unfinished / Did not book.
DO $t$
DECLARE
  v_web constant uuid := '48470000-7e57-4000-a000-0000000000d1';
  v_def jsonb; v_flow uuid; v_ver uuid; v_c1 uuid; v_c2 uuid; v_c3 uuid; v_c4 uuid; v_c5 uuid; v_s uuid; v_n int; r jsonb; v_row jsonb;
  v_booked uuid; v_left uuid; v_q uuid;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_web, 'wb-web2@mingla-fixture.org', now()) ON CONFLICT DO NOTHING;
  INSERT INTO public.admin_team_members (email, role, status, accepted_at) VALUES ('wb-web2@mingla-fixture.org', 'website', 'active', now());
  v_def := pg_temp.with_grade('{"schema":"flow/1","steps":[{"id":"about_you","type":"details","card":"hosts","next":"book","fields":[{"key":"whatsapp"},{"key":"email"},{"key":"name"},{"key":"business"}]},{"id":"book","type":"booking","calendar_key":"host-demo"},{"id":"done","type":"page","blocks":[{"type":"heading","text":"Thanks"}]}],"design":{},"entry_points":[],"tracking":{}}'::jsonb);
  INSERT INTO public.forms (key, name, audience, kind, draft, new_card_owner_rule, created_by, updated_by)
  VALUES ('wb-rt2-same-name', 'WB same name', 'host', 'flow', v_def, 'up_for_grabs', v_web, v_web) RETURNING id INTO v_flow;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by, publish_reason)
  VALUES (v_flow, 1, v_def, repeat('f', 64), v_web, 'WB RT2') RETURNING id INTO v_ver;
  UPDATE public.forms SET status = 'live', live_version_id = v_ver WHERE id = v_flow;

  -- RT2-1: three people called Ada Okafor at Harmattan Club, each with their own email and phone: three cards, all routed.
  PERFORM pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'own_page',
    'contact', '{"name":"Ada Okafor","email":"ada.a@rt2-harmattan.org","phone_e164":"+2348030007101","phone_country":"NG"}'::jsonb,
    'answers', '{"business":"Harmattan Club"}'::jsonb, 'page_path', '/schedule'));
  PERFORM pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'own_page',
    'contact', '{"name":"Ada Okafor","email":"ada.b@rt2-harmattan.org","phone_e164":"+2348030007202","phone_country":"NG"}'::jsonb,
    'answers', '{"business":"Harmattan Club"}'::jsonb, 'page_path', '/schedule'));
  PERFORM pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'own_page',
    'contact', '{"name":"Ada Okafor","email":"ada.c@rt2-harmattan.org","phone_e164":"+2348030007303","phone_country":"NG"}'::jsonb,
    'answers', '{"business":"Harmattan Club"}'::jsonb, 'page_path', '/schedule'));
  SELECT s.crm_record_id INTO v_c1 FROM public.form_submissions s WHERE s.form_id = v_flow AND s.email = 'ada.a@rt2-harmattan.org';
  SELECT s.crm_record_id INTO v_c2 FROM public.form_submissions s WHERE s.form_id = v_flow AND s.email = 'ada.b@rt2-harmattan.org';
  SELECT s.crm_record_id INTO v_c3 FROM public.form_submissions s WHERE s.form_id = v_flow AND s.email = 'ada.c@rt2-harmattan.org';
  SELECT count(*) INTO v_n FROM public.form_submissions s WHERE s.form_id = v_flow AND s.routing_status IS DISTINCT FROM 'routed';
  PERFORM pg_temp.chk('RT2-1 three same-name, same-business people are all routed', v_n = 0, v_n || ' not routed');
  PERFORM pg_temp.chk('RT2-1 three distinct cards (a name alone never merges two people)',
    v_c1 IS NOT NULL AND v_c2 IS NOT NULL AND v_c3 IS NOT NULL AND v_c1 <> v_c2 AND v_c2 <> v_c3 AND v_c1 <> v_c3,
    format('%s %s %s', v_c1, v_c2, v_c3));
  PERFORM pg_temp.chk('RT2-1 each card holds only its own email',
    (SELECT count(*) FROM public.crm_record_identifiers i WHERE i.record_id IN (v_c1, v_c2, v_c3) AND i.kind = 'email') = 3
    AND NOT EXISTS (SELECT 1 FROM public.crm_record_identifiers i WHERE i.record_id = v_c1 AND i.value_key <> public.crm_ident_key('email', 'ada.a@rt2-harmattan.org') AND i.kind = 'email'), NULL);

  -- RT2-2: the first Ada comes back with her email in other letters, another name and no phone: her own card.
  PERFORM pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'own_page',
    'contact', '{"name":"A. Okafor","email":"ADA.A@RT2-Harmattan.org"}'::jsonb, 'answers', '{"business":"Lantern Room"}'::jsonb, 'page_path', '/schedule'));
  SELECT s.crm_record_id INTO v_c4 FROM public.form_submissions s WHERE s.form_id = v_flow AND s.name = 'A. Okafor';
  PERFORM pg_temp.chk('RT2-2 a returning person matched by email keeps her card', v_c4 = v_c1, format('%s vs %s', v_c4, v_c1));
  PERFORM pg_temp.chk('RT2-2 her card''s business is not overwritten', (SELECT business_name FROM public.crm_records WHERE id = v_c1) = 'Harmattan Club', NULL);

  -- RT2-3: the second Ada comes back with a new email but her phone: her own card.
  PERFORM pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'own_page',
    'contact', '{"name":"Ada Okafor","email":"ada.new@rt2-harmattan.org","phone_e164":"+2348030007202","phone_country":"NG"}'::jsonb,
    'answers', '{"business":"Harmattan Club"}'::jsonb, 'page_path', '/schedule'));
  SELECT s.crm_record_id INTO v_c5 FROM public.form_submissions s WHERE s.form_id = v_flow AND s.email = 'ada.new@rt2-harmattan.org';
  PERFORM pg_temp.chk('RT2-3 a returning person matched by phone keeps her card', v_c5 = v_c2, format('%s vs %s', v_c5, v_c2));
  PERFORM pg_temp.chk('RT2-3 no extra card was made for the five responses',
    (SELECT count(DISTINCT s.crm_record_id) FROM public.form_submissions s WHERE s.form_id = v_flow) = 3, NULL);

  -- RT2-4: Unfinished and Did not book, as Admin reads them.
  SELECT s.id INTO v_booked FROM public.form_submissions s WHERE s.form_id = v_flow AND s.email = 'ada.a@rt2-harmattan.org';
  SELECT s.id INTO v_left FROM public.form_submissions s WHERE s.form_id = v_flow AND s.email = 'ada.b@rt2-harmattan.org';
  SELECT s.id INTO v_q FROM public.form_submissions s WHERE s.form_id = v_flow AND s.email = 'ada.c@rt2-harmattan.org';
  UPDATE public.form_submissions SET step_reached = 'book', booking_key = 'wb-rt2-booked', updated_at = now() - interval '2 hours' WHERE id = v_booked;
  UPDATE public.form_submissions SET step_reached = 'book', updated_at = now() - interval '2 hours' WHERE id = v_left;
  UPDATE public.form_submissions SET step_reached = 'book', updated_at = now() - interval '5 minutes' WHERE id = v_q;
  PERFORM set_config('request.jwt.claim.sub', v_web::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_web, 'role', 'authenticated', 'email', 'wb-web2@mingla-fixture.org')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  r := public.flows_response_detail(v_booked);
  PERFORM pg_temp.chk('RT2-4 a booked visitor is Finished and never Did not book', ((r->>'state') || '|' || (r->>'did_not_book')) = 'finished|false', r::text);
  r := public.flows_response_detail(v_left);
  PERFORM pg_temp.chk('RT2-4 shown the calendar two hours ago and left: Unfinished and Did not book', ((r->>'state') || '|' || (r->>'did_not_book')) = 'stopped|true', r::text);
  r := public.flows_response_detail(v_q);
  PERFORM pg_temp.chk('RT2-4 at the calendar five minutes ago: still going, not Did not book yet', ((r->>'state') || '|' || (r->>'did_not_book')) = 'in_progress|false', r::text);
  r := public.flows_responses_list(jsonb_build_object('form_id', v_flow, 'status', 'unfinished'));
  PERFORM pg_temp.chk('RT2-4 the Unfinished filter lists exactly who left',
    (SELECT string_agg(x->>'email', ',' ORDER BY x->>'email') FROM jsonb_array_elements(r->'rows') x) = 'ada.b@rt2-harmattan.org'
    AND (r->'counts'->>'unfinished') = '1', r::text);
  SELECT x INTO v_row FROM jsonb_array_elements(r->'rows') x LIMIT 1;
  PERFORM pg_temp.chk('RT2-4 the list row says Did not book', v_row->>'did_not_book' = 'true', v_row::text);
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
END
$t$;

-- RT3-1..RT3-5 (final gate, 17 Dec 2026): the name-only attach fix in M52, the "moved" mark in M56, the step in words.
DO $t$
DECLARE
  v_web constant uuid := '48470000-7e57-4000-a000-0000000000d1';
  v_def jsonb; v_flow uuid; v_ver uuid; v_plain uuid; v_d1 uuid; v_d2 uuid; v_c uuid; v_c2 uuid; v_n int; r jsonb; e record;
  v_bad text;
BEGIN
  v_def := pg_temp.with_grade('{"schema":"flow/1","steps":[{"id":"about_you","type":"details","card":"hosts","next":"route_a","fields":[{"key":"whatsapp"},{"key":"email"},{"key":"name"}]},{"id":"route_a","type":"route","paths":[{"id":"o","otherwise":true,"next":"done"}]},{"id":"done","type":"page","blocks":[{"type":"heading","text":"Thanks"}]}],"design":{},"entry_points":[],"tracking":{}}'::jsonb);
  INSERT INTO public.forms (key, name, audience, kind, draft, new_card_owner_rule, created_by, updated_by)
  VALUES ('wb-rt3-decoys', 'WB decoys', 'host', 'flow', v_def, 'up_for_grabs', v_web, v_web) RETURNING id INTO v_flow;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by, publish_reason)
  VALUES (v_flow, 1, v_def, repeat('f', 64), v_web, 'WB RT3') RETURNING id INTO v_ver;
  UPDATE public.forms SET status = 'live', live_version_id = v_ver WHERE id = v_flow;

  -- A plain "Tolu Bello" card, and two decoys titled "Tolu Bello (<contact>)" that hold OTHER contacts: one for the
  -- email the newcomer will type, one for her phone (the bracket uses the phone first).
  r := public.crm_record_create_core('hosts', jsonb_build_object('name', 'Tolu Bello', 'contact', 'Tolu Bello', 'channel', 'email',
         'source', public.flows_entry_source('own_page'), 'owners', '[]'::jsonb,
         'identifiers', '[{"kind":"email","value":"tolu.one@rt3-lantern.org"}]'::jsonb), 'flows@usemingla.com', 'flow-wb-rt3');
  v_plain := (r->'record'->>'id')::uuid;
  r := public.crm_record_create_core('hosts', jsonb_build_object('name', 'Tolu Bello (+2348030009909)', 'contact', 'Tolu Bello', 'channel', 'email',
         'source', public.flows_entry_source('own_page'), 'owners', '[]'::jsonb,
         'identifiers', '[{"kind":"email","value":"tolu.decoy1@rt3-lantern.org"}]'::jsonb), 'flows@usemingla.com', 'flow-wb-rt3');
  v_d1 := (r->'record'->>'id')::uuid;
  r := public.crm_record_create_core('hosts', jsonb_build_object('name', 'Tolu Bello (tolu.three@rt3-lantern.org)', 'contact', 'Tolu Bello', 'channel', 'email',
         'source', public.flows_entry_source('own_page'), 'owners', '[]'::jsonb,
         'identifiers', '[{"kind":"email","value":"tolu.decoy2@rt3-lantern.org"}]'::jsonb), 'flows@usemingla.com', 'flow-wb-rt3');
  v_d2 := (r->'record'->>'id')::uuid;
  PERFORM pg_temp.chk('RT3-0 the three fixture cards exist', v_plain IS NOT NULL AND v_d1 IS NOT NULL AND v_d2 IS NOT NULL, NULL);

  -- RT3-1: a new Tolu Bello whose phone's bracketed title is taken: her own card, holding her phone, never a decoy.
  PERFORM pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'qr',
    'contact', '{"name":"Tolu Bello","email":"tolu.two@rt3-lantern.org","phone_e164":"+2348030009909","phone_country":"NG"}'::jsonb,
    'answers', '{}'::jsonb, 'page_path', '/schedule'));
  SELECT s.crm_record_id INTO v_c FROM public.form_submissions s WHERE s.form_id = v_flow AND s.email = 'tolu.two@rt3-lantern.org';
  PERFORM pg_temp.chk('RT3-1 a new person whose bracketed title is taken gets her own routed card',
    (SELECT routing_status || '/' || COALESCE(card_action, '-') FROM public.form_submissions WHERE form_id = v_flow AND email = 'tolu.two@rt3-lantern.org') = 'routed/made'
    AND v_c NOT IN (v_plain, v_d1, v_d2), v_c::text);
  PERFORM pg_temp.chk('RT3-1 her card holds her phone and email; the decoys and the plain card gained neither',
    (SELECT count(*) FROM public.crm_record_identifiers i WHERE i.record_id = v_c) = 2
    AND (SELECT count(*) FROM public.crm_record_identifiers i WHERE i.record_id IN (v_plain, v_d1, v_d2)) = 3, NULL);
  -- RT3-2: emails greet her by her name, never with the bracket or the mark the title carries.
  r := public.crm_4847_card_tokens(v_c, 'hosts', NULL, NULL);
  PERFORM pg_temp.chk('RT3-2 the email tokens greet her as Tolu / Tolu Bello',
    ((r->'values'->>'first_name') || '|' || (r->'values'->>'name')) = 'Tolu|Tolu Bello', r->>'values');
  -- RT3-3: she comes back by phone (new email) and by email (no phone): her own card each time, no new card.
  PERFORM pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'own_page',
    'contact', '{"name":"Tolu Bello","email":"tolu.new@rt3-lantern.org","phone_e164":"+2348030009909","phone_country":"NG"}'::jsonb, 'answers', '{}'::jsonb, 'page_path', '/schedule'));
  PERFORM pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'own_page',
    'contact', '{"name":"T. Bello","email":"TOLU.TWO@rt3-lantern.org"}'::jsonb, 'answers', '{}'::jsonb, 'page_path', '/schedule'));
  PERFORM pg_temp.chk('RT3-3 a returning person by phone or by email lands on her own card',
    (SELECT string_agg(DISTINCT s.crm_record_id::text, ',') FROM public.form_submissions s WHERE s.form_id = v_flow) = v_c::text, v_c::text);
  -- RT3-4: a second newcomer with the decoy-2 email: her own card too (the bracket uses the email when no phone).
  PERFORM pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'ad',
    'contact', '{"name":"Tolu Bello","email":"tolu.three@rt3-lantern.org"}'::jsonb, 'answers', '{}'::jsonb, 'page_path', '/schedule'));
  SELECT s.crm_record_id INTO v_c2 FROM public.form_submissions s WHERE s.form_id = v_flow AND s.email = 'tolu.three@rt3-lantern.org';
  PERFORM pg_temp.chk('RT3-4 two different people with one name never share a card',
    v_c2 IS NOT NULL AND v_c2 NOT IN (v_c, v_plain, v_d1, v_d2)
    AND (SELECT count(*) FROM public.crm_activity a WHERE a.record_id IN (v_plain, v_d1, v_d2) AND a.body LIKE '%WB decoys%') = 0, v_c2::text);
  -- RT3-5: the step reached in words leaves Route out of the path; flows_entry_word is closed to visitors and members.
  UPDATE public.form_submissions SET path = '["about_you","route_a","done"]'::jsonb, step_reached = 'done'
   WHERE form_id = v_flow AND email = 'tolu.three@rt3-lantern.org';
  PERFORM pg_temp.chk('RT3-5 flows_entry_word is closed to anon and signed-in people',
    NOT has_function_privilege('anon', 'public.flows_entry_word(text)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.flows_entry_word(text)', 'EXECUTE'), NULL);
  PERFORM pg_temp.chk('RT3-5 every entry point reads as words in History',
    (SELECT string_agg(public.flows_entry_word(k), ',' ORDER BY k) FROM unnest(ARRAY['ad','qr','own_page','tool_report',NULL]) k)
      = 'Meta ad,own page,QR code,tool report,a link', NULL);

  -- RT3-6: the "moved" mark in the public projection is a lone boolean true, only on a moved flow served as its form,
  -- and that entry is otherwise exactly the form's own projection (nothing internal rides along).
  -- (PJ-3 above serves every flow; put the shipped moved forms back on their old form, as while a switch-over is pending.)
  UPDATE public.forms SET use_flow = false WHERE kind = 'flow' AND moved_at IS NOT NULL;
  v_bad := NULL;
  FOR e IN SELECT x.k, x.v, f.kind, f.moved_at, public.flows_in_use(f.id) AS in_use, lv.definition AS ldef, lv.version AS lver, f.key, f.name, f.template, f.id
             FROM jsonb_each(public.site_public_forms()) x(k, v) JOIN public.forms f ON f.id::text = x.k
             LEFT JOIN public.form_versions lv ON lv.id = f.live_version_id LOOP
    IF e.v ? 'moved' THEN
      IF e.v->'moved' <> 'true'::jsonb OR e.kind <> 'flow' OR e.moved_at IS NULL OR e.in_use THEN v_bad := COALESCE(v_bad, '') || ' mark:' || e.key; END IF;
      IF (e.v - 'moved') <> public.site_public_form(e.ldef) || jsonb_build_object('id', e.id, 'key', e.key, 'name', e.name, 'version', e.lver,
            'template', e.template, 'slug', (SELECT s.slug FROM public.form_page_slugs s WHERE s.form_id = e.id AND s.is_current)) THEN
        v_bad := COALESCE(v_bad, '') || ' extra:' || e.key; END IF;
      IF (e.v::text ~ '"(moved_at|use_flow|flow_version_id|points|cutoffs?|grade_rules)": ') THEN v_bad := COALESCE(v_bad, '') || ' leak:' || e.key; END IF;
    ELSIF e.kind = 'flow' AND e.moved_at IS NOT NULL AND NOT e.in_use THEN
      v_bad := COALESCE(v_bad, '') || ' unmarked:' || e.key;
    END IF;
  END LOOP;
  PERFORM pg_temp.chk('RT3-6 the moved mark is a lone true on moved forms served as forms, adding nothing else', v_bad IS NULL, v_bad);
  SELECT count(*) INTO v_n FROM jsonb_each(public.site_public_forms()) x(k, v) WHERE x.v ? 'moved';
  PERFORM pg_temp.chk('RT3-6 the shipped moved forms carry the mark (the check is not vacuous)', v_n > 0, v_n::text);
END
$t$;

-- RT4-1..RT4-6 (final gate 4, 17 Dec 2026): the hidden twin mark (M52 crm_records.name_twin) and the moved form's name
-- rule behind a link (M56 flows_step).
CREATE FUNCTION pg_temp.eq(p_label text, p_actual text, p_expected text) RETURNS void LANGUAGE sql AS $fn$
  SELECT pg_temp.chk(p_label, p_actual IS NOT DISTINCT FROM p_expected, 'got ' || COALESCE(p_actual, 'NULL') || ', expected ' || p_expected)
$fn$;
DO $t$
DECLARE
  v_owner constant uuid := '48470000-7e57-4000-a000-0000000004a1';
  r jsonb; v_x text; v_bad text := ''; v_n int := 0; v_before int; v_first uuid; v_tw uuid; v_card uuid; v_other uuid;
  v_dup jsonb; v_flow uuid; v_trips uuid; v_tok text; v_tok_exp text; v_tok_rev text; v_tok_trip text; v_tok_gone text; v_gone uuid;
  p record;
BEGIN
  r := public.crm_record_create_core('hosts', '{"name":"Adaeze Rt4","contact":"Adaeze Rt4","owners":[],"identifiers":[{"kind":"email","value":"adaeze.one@harmattan-rt4.org"}]}'::jsonb,
         'rt4.seed@example.test', NULL);
  v_first := (r->'record'->>'id')::uuid;

  -- RT4-1: only the flows actor on a flow- channel and the sweep's system actor on the system channel may set the mark.
  -- Every other actor and channel pair (agents are via claude or codex; a person is via NULL; the forms and tools actors
  -- have their own channels; letters case and spaces do not pass) is refused as an unknown field, and writes nothing.
  SELECT count(*) INTO v_before FROM public.crm_records WHERE name_key = public.crm_name_key('Adaeze Rt4');
  FOR p IN SELECT * FROM (VALUES ('flows@usemingla.com', 'claude'), ('flows@usemingla.com', 'codex'), ('flows@usemingla.com', 'system'),
                                 ('flows@usemingla.com', 'form-host-get'), ('flows@usemingla.com', 'tool-venues'), ('flows@usemingla.com', NULL),
                                 ('system@usemingla.com', 'claude'), ('system@usemingla.com', NULL), ('system@usemingla.com', 'flow-book-a-call-website'),
                                 -- [TEST-MOD #4847 final gate 4 P3-F5-7] was ('tools@usemingla.com', 'tool-venues'): the tools actor on
                                 -- its own tool- channel now makes twins (tool_report_card); on any other channel it is still refused.
                                 ('forms@usemingla.com', 'form-host-get'), ('tools@usemingla.com', 'flow-x'), ('tools@usemingla.com', 'system'),
                                 ('tools@usemingla.com', NULL), ('forms@usemingla.com', 'lead-matchx'), ('rt4-owner@mingla-fixture.org', NULL),
                                 ('rt4-owner@mingla-fixture.org', 'claude'), ('rt4-owner@mingla-fixture.org', 'flow-x'), ('FLOWS@usemingla.com', 'flow-x'),
                                 ('flows@usemingla.com ', 'flow-x'), ('System@usemingla.com', 'system')) AS t(actor, via) LOOP
    v_n := v_n + 1;
    v_x := pg_temp.st(format($q$SELECT public.crm_record_create_core('hosts', '{"name":"Adaeze Rt4","name_twin":true,"owners":[]}'::jsonb, %L, %L)$q$, p.actor, p.via));
    IF v_x <> '22023' THEN v_bad := v_bad || p.actor || '/' || COALESCE(p.via, 'NULL') || '=' || v_x || '; '; END IF;
  END LOOP;
  PERFORM pg_temp.chk('RT4-1 no other actor or channel can set the twin mark (' || v_n || ' pairs)',
    v_bad = '' AND (SELECT count(*) FROM public.crm_records WHERE name_key = public.crm_name_key('Adaeze Rt4')) = v_before, NULLIF(v_bad, ''));
  r := public.crm_record_create_core('hosts', '{"name":"Adaeze Rt4","contact":"Adaeze Rt4","name_twin":true,"owners":[]}'::jsonb, 'flows@usemingla.com', 'flow-rt4');
  v_tw := (r->'record'->>'id')::uuid;
  r := public.crm_record_create_core('hosts', '{"name":"Adaeze Rt4","contact":"Adaeze Rt4","name_twin":true,"owners":[]}'::jsonb, 'system@usemingla.com', 'system');
  PERFORM pg_temp.eq('RT4-1 the two system callers do get a twin titled by the plain name (the gate is not vacuous)',
    (SELECT string_agg(name || ':' || (name_twin IS NOT NULL)::text, ',' ORDER BY created_at) FROM public.crm_records WHERE id IN (v_tw, (r->'record'->>'id')::uuid)),
    'Adaeze Rt4:true,Adaeze Rt4:true');

  -- RT4-2: a signed-in owner cannot set or change the mark through the Admin RPCs, and nobody signed in reaches the column.
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_owner, 'rt4-owner@mingla-fixture.org', now()) ON CONFLICT DO NOTHING;
  INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('rt4-owner@mingla-fixture.org', 'owner', 'active', now()) ON CONFLICT DO NOTHING;
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'rt4-owner@mingla-fixture.org')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_x := pg_temp.st($q$SELECT public.crm_record_create('hosts', '{"name":"Ngozi Rt4","name_twin":true,"owners":[]}'::jsonb, 'rt4-create-1')$q$)
      || '|' || pg_temp.st(format($q$SELECT public.crm_record_update(%L::uuid, '{"name_twin":true}'::jsonb)$q$, v_first))
      || '|' || pg_temp.st(format($q$SELECT public.crm_record_update(%L::uuid, '{"name_twin":null}'::jsonb)$q$, v_tw))
      || '|' || pg_temp.st(format($q$UPDATE public.crm_records SET name_twin = gen_random_uuid() WHERE id = %L$q$, v_first))
      || '|' || pg_temp.st($q$SELECT count(name_twin) FROM public.crm_records$q$);
  v_dup := public.crm_duplicate_check('hosts', 'Adaeze Rt4', NULL);
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM pg_temp.eq('RT4-2 an owner''s create and update refuse the mark; direct reads and writes are closed',
    v_x || '|' || (SELECT count(*) FROM public.crm_records WHERE name = 'Ngozi Rt4')::text || '|' || (SELECT (name_twin IS NULL)::text FROM public.crm_records WHERE id = v_first)
        || '|' || (SELECT (name_twin IS NOT NULL)::text FROM public.crm_records WHERE id = v_tw),
    '22023|22023|22023|42501|42501|0|true|true');

  -- RT4-3: the old guard still holds for everyone else: with only a twin left holding the name (the first card deleted),
  -- a person adding the name again gets the duplicate answer, and the table still refuses a second plain card.
  UPDATE public.crm_records SET deleted_at = now(), deleted_by = 'rt4' WHERE id = v_first;
  r := public.crm_record_create_core('hosts', '{"name":"Adaeze Rt4","owners":[]}'::jsonb, 'rt4.seed@example.test', NULL);
  PERFORM pg_temp.eq('RT4-3 a person adding a name only twins hold gets the duplicate answer, never a new card',
    (r->>'status') || '/' || (r->>'reason'), 'duplicate/name');
  UPDATE public.crm_records SET deleted_at = NULL, deleted_by = NULL WHERE id = v_first;

  -- RT4-4: a moved form's name is optional only behind a live link to a live card of this flow. A forged, expired,
  -- revoked, other-flow or deleted-card link keeps the name required (validation, field:name) and attaches nothing.
  SELECT id INTO v_flow FROM public.forms WHERE key = 'tool-venues-followups';
  SELECT id INTO v_trips FROM public.forms WHERE key = 'tool-trips-followups';
  UPDATE public.forms SET use_flow = true WHERE id IN (v_flow, v_trips);
  r := public.crm_record_create_core('hosts', '{"name":"Femi Rt4","contact":"Femi Rt4","owners":[],"identifiers":[{"kind":"email","value":"femi@harmattan-rt4.org"}]}'::jsonb, 'rt4.seed@example.test', NULL);
  v_card := (r->'record'->>'id')::uuid;
  r := public.crm_record_create_core('hosts', '{"name":"Gone Rt4","contact":"Gone Rt4","owners":[]}'::jsonb, 'rt4.seed@example.test', NULL);
  v_gone := (r->'record'->>'id')::uuid;
  v_tok := public.flows_token_make('outreach', v_flow, v_card, NULL, 'link', 'system:rt4', NULL)->>'token';
  v_tok_exp := public.flows_token_make('outreach', v_flow, v_card, NULL, 'link', 'system:rt4', NULL)->>'token';
  v_tok_rev := public.flows_token_make('outreach', v_flow, v_card, NULL, 'link', 'system:rt4', NULL)->>'token';
  v_tok_trip := public.flows_token_make('outreach', v_trips, v_card, NULL, 'link', 'system:rt4', NULL)->>'token';
  v_tok_gone := public.flows_token_make('outreach', v_flow, v_gone, NULL, 'link', 'system:rt4', NULL)->>'token';
  UPDATE public.flow_link_tokens SET created_at = now() - interval '2 days', expires_at = now() - interval '1 minute' WHERE token_sha256 = encode(sha256(convert_to(v_tok_exp, 'UTF8')), 'hex');
  UPDATE public.flow_link_tokens SET revoked_at = now(), revoked_by = 'rt4' WHERE token_sha256 = encode(sha256(convert_to(v_tok_rev, 'UTF8')), 'hex');
  UPDATE public.crm_records SET deleted_at = now(), deleted_by = 'rt4' WHERE id = v_gone;
  v_bad := '';
  FOR p IN SELECT * FROM (VALUES ('forged', rpad('Zx', 43, 'q')), ('expired', v_tok_exp), ('revoked', v_tok_rev), ('other flow', v_tok_trip),
                                 ('deleted card', v_tok_gone), ('none', NULL)) AS t(label, tok) LOOP
    BEGIN
      PERFORM public.flows_step(jsonb_strip_nulls(jsonb_build_object('response_key', gen_random_uuid(), 'form_id', v_flow, 'step_id', 'about_you',
        'entry_point', 'tool_report', 'token', p.tok, 'contact', jsonb_build_object('email', 'intruder@lantern-rt4.org'),
        'answers', jsonb_build_object('email', 'intruder@lantern-rt4.org'))));
      v_x := 'accepted';
    EXCEPTION WHEN others THEN
      GET STACKED DIAGNOSTICS v_x = PG_EXCEPTION_DETAIL;
      v_x := SQLERRM || '|' || v_x;
    END;
    IF v_x <> 'validation|field:name' THEN v_bad := v_bad || p.label || '=' || v_x || '; '; END IF;
  END LOOP;
  PERFORM pg_temp.chk('RT4-4 a forged, expired, revoked, other-flow or deleted-card link keeps the name required',
    v_bad = '' AND NOT EXISTS (SELECT 1 FROM public.form_submissions WHERE email = 'intruder@lantern-rt4.org'), NULLIF(v_bad, ''));
  r := public.flows_step(jsonb_build_object('response_key', gen_random_uuid(), 'form_id', v_flow, 'step_id', 'about_you', 'entry_point', 'tool_report',
         'token', v_tok, 'contact', jsonb_build_object('email', 'femi@harmattan-rt4.org'), 'answers', jsonb_build_object('email', 'femi@harmattan-rt4.org')));
  PERFORM pg_temp.eq('RT4-4 the live link of this flow does make the name optional, on that card (not vacuous)',
    (r->>'ending') || '|' || ((SELECT crm_record_id FROM public.form_submissions WHERE id = (r->>'response_id')::uuid) = v_card)::text, 'thank_you|true');
  BEGIN
    PERFORM public.flows_step(jsonb_build_object('response_key', gen_random_uuid(), 'form_id', v_flow, 'step_id', 'about_you', 'entry_point', 'tool_report',
      'token', v_tok, 'contact', jsonb_build_object('email', 'femi@harmattan-rt4.org', 'name', 'F'), 'answers', jsonb_build_object('email', 'femi@harmattan-rt4.org', 'name', 'F')));
    v_x := 'accepted';
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_x = PG_EXCEPTION_DETAIL;
    v_x := SQLERRM || '|' || v_x;
  END;
  PERFORM pg_temp.eq('RT4-4 behind the link a typed name is still checked (one letter is refused on name)', v_x, 'validation|name');
  UPDATE public.forms SET use_flow = false WHERE id IN (v_flow, v_trips);

  -- RT4-5: [TEST-MOD #4847] M60: the unfinished sweep links only (it makes no card), so it never brackets a contact and
  -- never asks for a twin; the one card maker (card_make_graded) asks for the twin.
  PERFORM pg_temp.eq('RT4-5 the running forms_session_make_card makes no card and never brackets a contact; card_make_graded asks for a twin',
    (SELECT (pr.prosrc LIKE '%crm_record_create_core%')::text || '|' || (pr.prosrc LIKE '%format(''%s (%s)''%')::text
       FROM pg_proc pr WHERE pr.oid = 'public.forms_session_make_card(uuid)'::regprocedure)
    || '|' || (SELECT (pr.prosrc LIKE '%''name_twin'', true%')::text FROM pg_proc pr WHERE pr.proname = 'card_make_graded'), 'false|false|true');

  -- RT4-6: no reader carries the mark: no view or function outside the four that make or pair twins names the column,
  -- and the card readers' json has no name_twin key.
  SELECT string_agg(pr.proname, ',' ORDER BY pr.proname) INTO v_x FROM pg_proc pr JOIN pg_namespace n ON n.oid = pr.pronamespace
   WHERE n.nspname = 'public' AND pr.prosrc ILIKE '%name_twin%'
     -- [TEST-MOD #4847 final gate 4] was the first four names: the twin rename trigger (P3-F5-2), the restore pre-check
     -- (P3-F5-5) and the two other twin makers (P3-F5-7) name the column too; none of them returns it.
     AND pr.proname NOT IN ('crm_record_create_core', 'crm_duplicate_candidates', 'flows_card_for_response', 'forms_session_make_card',
                            'flows_twin_key', 'crm_record_restore', 'tool_report_card',
                            -- [TEST-MOD #4847] M60: crm_4847_match_leads is dropped; card_make_graded is the one card maker.
                            'card_make_graded',
                            -- [TEST-MOD-APPROVED #4959] the list upload's card maker (20290312004959) is a twin maker
                            -- like card_make_graded: on a name clash it asks crm_record_create_core for a twin through
                            -- the lead-match channel. It returns only an action word, never the column.
                            'admin_list_route_to_crm');
  PERFORM pg_temp.chk('RT4-6 only the twin makers and the duplicate pairing name the column; no view reads it',
    v_x IS NULL AND NOT EXISTS (SELECT 1 FROM information_schema.view_column_usage WHERE table_name = 'crm_records' AND column_name = 'name_twin')
    AND NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE schemaname = 'public' AND tablename = 'crm_records'), v_x);
  PERFORM pg_temp.chk('RT4-6 the card, list and duplicate-check json of a twin carry no name_twin',
    NOT EXISTS (SELECT 1 FROM public.crm_records c WHERE c.id = v_tw
                AND ('name_twin' IN (SELECT pg_temp.jkeys(public.crm_record_json(c))) OR 'name_twin' IN (SELECT pg_temp.jkeys(public.crm_record_lite_json(c)))))
    AND v_dup IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_temp.jkeys(v_dup) k WHERE k = 'name_twin'), left(v_dup::text, 200));
END
$t$;

-- RT5-1..RT5-7 (final gate 4 fixes, 17 Dec 2026): twin rename and restore (M52), Did not book after any booking (M53),
-- the one-form public read (M56), tool-report and leads-into-cards twins, and attach by email or phone only (M58).
DO $t$
DECLARE
  v_owner constant uuid := '48470000-7e57-4000-a000-0000000005a1';
  r jsonb; v_x text; v_a uuid; v_t uuid; v_t2 uuid; v_b uuid; v_tl uuid; v_tl2 uuid; v_card uuid; v_decoy uuid; v_plain uuid;
  v_form uuid; v_entry jsonb; v_now jsonb;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_owner, 'rt5-owner@mingla-fixture.org', now()) ON CONFLICT DO NOTHING;
  INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('rt5-owner@mingla-fixture.org', 'owner', 'active', now()) ON CONFLICT DO NOTHING;
  r := public.crm_record_create_core('hosts', '{"name":"Kemi Rt5","contact":"Kemi Rt5","business_name":"Harmattan Rt5","owners":[]}'::jsonb, 'rt5.seed@mingla-fixture.org', NULL);
  v_a := (r->'record'->>'id')::uuid;
  r := public.crm_record_create_core('hosts', '{"name":"Kemi Rt5","contact":"Kemi Rt5","business_name":"Harmattan Rt5","name_twin":true,"owners":[]}'::jsonb, 'flows@usemingla.com', 'flow-rt5');
  v_t := (r->'record'->>'id')::uuid;
  r := public.crm_record_create_core('hosts', '{"name":"Kemi Rt5","contact":"Kemi Rt5","business_name":"Harmattan Rt5","name_twin":true,"owners":[]}'::jsonb, 'flows@usemingla.com', 'flow-rt5');
  v_t2 := (r->'record'->>'id')::uuid;
  r := public.crm_record_create_core('hosts', '{"name":"Tolu Rt5","contact":"Tolu Rt5","business_name":"Harmattan Rt5","owners":[]}'::jsonb, 'rt5.seed@mingla-fixture.org', NULL);
  v_b := (r->'record'->>'id')::uuid;
  PERFORM pg_temp.eq('RT5-1 fixtures: two Kemi twins beside her card, and Tolu at the same business',
    (SELECT count(*) FILTER (WHERE name_twin IS NOT NULL) || '/' || count(*) FROM public.crm_records WHERE id IN (v_a, v_t, v_t2, v_b)), '2/4');

  -- RT5-1 (P3-F5-2): a twin renamed onto a name and business another live card holds is refused (duplicate_name), as an
  -- ordinary card is; renamed onto a free name it keeps the new name and is an ordinary card (the mark cleared).
  BEGIN
    PERFORM public.crm_4847_set_person_core(v_t, '{"person":"Tolu Rt5"}'::jsonb, 'rt5.seed@mingla-fixture.org', NULL);
    v_x := 'accepted';
  EXCEPTION WHEN others THEN v_x := SQLSTATE || '|' || split_part(SQLERRM, ':', 1);
  END;
  BEGIN
    PERFORM public.crm_4847_set_person_core(v_a, '{"person":"Tolu Rt5"}'::jsonb, 'rt5.seed@mingla-fixture.org', NULL);
    v_x := v_x || '|' || 'accepted';
  EXCEPTION WHEN others THEN v_x := v_x || '|' || SQLSTATE || '|' || split_part(SQLERRM, ':', 1);
  END;
  PERFORM pg_temp.eq('RT5-1 a twin renamed onto Tolu at the same business is refused exactly as an ordinary card is',
    v_x || '|' || (SELECT name || ':' || (name_twin IS NOT NULL)::text FROM public.crm_records WHERE id = v_t)
        || '|' || (SELECT count(*) FROM public.crm_records WHERE name_key = public.crm_name_key('Tolu Rt5') AND deleted_at IS NULL)::text,
    '22023|duplicate_name|22023|duplicate_name|Kemi Rt5:true|1');
  -- Any other writer that renames a card (crm_record_update's name, a data move) meets the same key: the table refuses it.
  v_x := pg_temp.st(format($q$UPDATE public.crm_records SET name = 'Tolu Rt5', contact = 'Tolu Rt5' WHERE id = %L$q$, v_t2));
  PERFORM pg_temp.eq('RT5-1 a twin renamed onto Tolu by any other writer is refused too (unique key)', v_x, '23505');
  r := public.crm_4847_set_person_core(v_t, '{"person":"Kemi Rt5 Ade"}'::jsonb, 'rt5.seed@mingla-fixture.org', NULL);
  PERFORM pg_temp.eq('RT5-1 a twin renamed onto a free name keeps it and is an ordinary card (mark cleared)',
    (SELECT name || ':' || (name_twin IS NULL)::text FROM public.crm_records WHERE id = v_t), 'Kemi Rt5 Ade:true');
  PERFORM pg_temp.eq('RT5-1 the cleared card follows the ordinary rule: a second Kemi Rt5 Ade at the same business is refused',
    pg_temp.st(format($q$UPDATE public.crm_records SET name = 'Kemi Rt5 Ade', contact = 'Kemi Rt5 Ade' WHERE id = %L$q$, v_t2)), '23505');

  -- RT5-2 (P3-F5-5): a deleted twin is restored while its namesake is live, and keeps its hidden mark.
  UPDATE public.crm_records SET deleted_at = now(), deleted_by = 'rt5' WHERE id = v_t2;
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'rt5-owner@mingla-fixture.org')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    r := public.crm_record_restore(v_t2);
    v_x := r->>'changed';
  EXCEPTION WHEN others THEN v_x := SQLSTATE || '|' || SQLERRM;
  END;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM pg_temp.eq('RT5-2 a deleted twin is restored beside its live namesake and keeps its mark',
    v_x || '|' || (SELECT (deleted_at IS NULL)::text || ':' || (name_twin IS NOT NULL)::text || ':' || name FROM public.crm_records WHERE id = v_t2)
        || '|' || (SELECT (deleted_at IS NULL)::text FROM public.crm_records WHERE id = v_a), 'true|true:true:Kemi Rt5|true');

  -- RT5-3 (P3-F5-7): a tool report whose person's name and business another card holds makes her own card, titled by the
  -- plain name with its business and the hidden mark; never "name (email)", and never the namesake's card.
  r := public.crm_record_create_core('hosts', '{"name":"femi.rt5","contact":"femi.rt5","business_name":"Lantern Rt5","owners":[],"identifiers":[{"kind":"email","value":"femi.other@harmattan-rt5.org"}]}'::jsonb, 'rt5.seed@mingla-fixture.org', NULL);
  v_plain := (r->'record'->>'id')::uuid;
  INSERT INTO public.tool_leads (tool, input, report, status, lane)
  VALUES ('venues', '{"name":"Lantern Rt5","city":"Lagos","website":"https://lantern-rt5.org"}'::jsonb, '{"ok": true}'::jsonb, 'report_ready', 'web') RETURNING id INTO v_tl;
  UPDATE public.tool_leads SET email = 'femi.rt5@lantern-rt5.org', status = 'gated_email', report_token = repeat('a', 32) WHERE id = v_tl;
  -- [TEST-MOD #4847] M60 (G-1): a report makes its card once its About step grades it.
  PERFORM pg_temp.tool_about(v_tl);
  SELECT d.crm_record_id INTO v_card FROM public.tool_report_cards d WHERE d.tool_lead_id = v_tl;
  PERFORM pg_temp.eq('RT5-3 a tool report''s name clash makes her own card: plain name, its business, the hidden mark',
    (SELECT d.action FROM public.tool_report_cards d WHERE d.tool_lead_id = v_tl) || '|' || (v_card <> v_plain)::text || '|'
      || (SELECT c.name || '|' || COALESCE(c.business_name, '-') || '|' || (c.name_twin IS NOT NULL)::text FROM public.crm_records c WHERE c.id = v_card)
      || '|' || (SELECT count(*) FROM public.crm_records c WHERE c.name LIKE 'femi.rt5 (%')::text,
    'made|true|femi.rt5|Lantern Rt5|true|0');
  PERFORM pg_temp.eq('RT5-3 staff see the pair as a possible duplicate',
    (SELECT count(*)::text FROM public.crm_duplicate_candidates('hosts', v_card) d WHERE v_plain IN (d.a_id, d.b_id) AND d.reason = 'similar_name'), '1');

  -- RT5-4 (suspected item, PRIVATE): a card whose title is exactly "<name> (<the reporter's email>)" but which holds another
  -- email never receives the report: only an email or phone (or a card id carried by a valid token) attaches.
  r := public.crm_record_create_core('hosts', '{"name":"ada.rt5","contact":"ada.rt5","business_name":"Lantern Rt5","owners":[],"identifiers":[{"kind":"email","value":"ada.owner@lantern-rt5.org"}]}'::jsonb, 'rt5.seed@mingla-fixture.org', NULL);
  r := public.crm_record_create_core('hosts', '{"name":"ada.rt5 (ada.rt5@harmattan-rt5.org)","owners":[],"identifiers":[{"kind":"email","value":"decoy@harmattan-rt5.org"}]}'::jsonb, 'rt5.seed@mingla-fixture.org', NULL);
  v_decoy := (r->'record'->>'id')::uuid;
  INSERT INTO public.tool_leads (tool, input, report, status, lane)
  VALUES ('venues', '{"name":"Lantern Rt5","city":"Lagos","website":"https://lantern-rt5.org"}'::jsonb, '{"ok": true}'::jsonb, 'report_ready', 'web') RETURNING id INTO v_tl2;
  UPDATE public.tool_leads SET email = 'ada.rt5@harmattan-rt5.org', status = 'gated_email', report_token = repeat('b', 32) WHERE id = v_tl2;
  PERFORM pg_temp.tool_about(v_tl2);   -- [TEST-MOD #4847] M60 (G-1)
  PERFORM pg_temp.eq('RT5-4 a decoy titled "name (their email)" never gets the report, its History or its follow-on',
    (SELECT d.action || '|' || (d.crm_record_id = v_decoy)::text FROM public.tool_report_cards d WHERE d.tool_lead_id = v_tl2)
      || '|' || (SELECT count(*) FROM public.crm_activity a WHERE a.record_id = v_decoy AND a.actor_email = 'tools@usemingla.com')::text
      || '|' || (SELECT count(*) FROM public.crm_record_identifiers i WHERE i.record_id = v_decoy AND i.value_key LIKE 'ada.rt5@%')::text,
    'made|false|0|0');

  -- RT5-5 [TEST-MOD #4847] M60 retires the leads-into-cards data move (spec 7: a lead is a response that waits for
  -- grading; it never becomes a card by itself). The function is gone and a lead whose name a card holds gets nothing.
  r := public.crm_record_create_core('hosts', '{"name":"Bisi Rt5","contact":"Bisi Rt5","owners":[]}'::jsonb, 'rt5.seed@mingla-fixture.org', NULL);
  INSERT INTO public.leads (email_key, name, primary_label, labels, sources, first_seen_at, last_seen_at)
  VALUES ('bisi.rt5@lantern-rt5.org', 'Bisi Rt5', 'host', ARRAY['host'], ARRAY['form'], now(), now());
  PERFORM pg_temp.eq('RT5-5 the data move is gone, and a lead whose name a card holds is never put on it or bracketed',
    (to_regprocedure('public.crm_4847_match_leads(boolean)') IS NULL)::text || '|'
      || COALESCE((SELECT l.crm_record_id::text FROM public.leads l WHERE l.email_key = 'bisi.rt5@lantern-rt5.org'), 'no card')
      || '|' || (SELECT count(*) FROM public.crm_records c WHERE c.name LIKE 'Bisi Rt5 (%')::text,
    'true|no card|0');

  -- RT5-6 (P2-F5-1): the one-form read is exactly that form's entry of the public projection (served as the form while it
  -- is not in use, as the flow once it is), one row, and nothing for any other key.
  SELECT id INTO v_form FROM public.forms WHERE key = 'tool-venues-followups';
  UPDATE public.forms SET use_flow = false WHERE id = v_form;
  v_entry := public.site_public_forms()->(v_form::text);
  v_now := public.site_public_form_now('tool-venues-followups');
  PERFORM pg_temp.chk('RT5-6 not in use: the one-form read is the projection''s own form entry (moved mark)',
    v_now IS NOT NULL AND v_now = v_entry AND v_now->>'moved' = 'true' AND v_now->>'kind' IS NULL, left(COALESCE(v_now::text, 'NULL'), 200));
  UPDATE public.ops_settings SET value = '{"on": true}'::jsonb WHERE key = 'flows_runtime_on';
  UPDATE public.forms SET use_flow = true WHERE id = v_form;
  v_entry := public.site_public_forms()->(v_form::text);
  v_now := public.site_public_form_now('tool-venues-followups');
  PERFORM pg_temp.chk('RT5-6 in use: the one-form read is the projection''s flow entry',
    v_now IS NOT NULL AND v_now = v_entry AND v_now->>'kind' = 'flow' AND NOT (v_now ? 'moved'), left(COALESCE(v_now::text, 'NULL'), 200));
  UPDATE public.forms SET use_flow = false WHERE id = v_form;
  PERFORM pg_temp.eq('RT5-6 nothing for a flow that was never a form, an unknown key or no key',
    COALESCE(public.site_public_form_now('book-a-call-website')::text, 'null') || '|' || COALESCE(public.site_public_form_now('nope')::text, 'null')
      || '|' || COALESCE(public.site_public_form_now(NULL)::text, 'null'), 'null|null|null');
  PERFORM pg_temp.eq('RT5-6 readable as site_public_content is (anon, signed in), a security definer with an empty search_path',
    has_function_privilege('anon', 'public.site_public_form_now(text)', 'EXECUTE')::text || '|'
      || has_function_privilege('authenticated', 'public.site_public_form_now(text)', 'EXECUTE')::text || '|'
      || (SELECT p.prosecdef::text || ':' || array_to_string(p.proconfig, ',') FROM pg_proc p WHERE p.oid = 'public.site_public_form_now(text)'::regprocedure),
    'true|true|true:search_path=""');
END
$t$;

-- RT5-7 (P3-F5-4): Did not book is cleared by a booking from any path (a teammate's Book it for them on the card).
DO $t$
DECLARE
  v_web constant uuid := '48470000-7e57-4000-a000-0000000005d1';
  v_def jsonb; v_flow uuid; v_ver uuid; v_left uuid; v_card uuid; v_bk uuid; r jsonb; v_before text;
BEGIN
  v_def := pg_temp.with_grade('{"schema":"flow/1","steps":[{"id":"about_you","type":"details","card":"hosts","next":"book","fields":[{"key":"whatsapp"},{"key":"email"},{"key":"name"}]},{"id":"book","type":"booking","calendar_key":"host-demo"}],"design":{},"entry_points":[],"tracking":{}}'::jsonb);
  INSERT INTO public.forms (key, name, audience, kind, draft, new_card_owner_rule, created_by, updated_by)
  VALUES ('wb-rt5-dnb', 'WB did not book', 'host', 'flow', v_def, 'up_for_grabs', v_web, v_web) RETURNING id INTO v_flow;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by, publish_reason)
  VALUES (v_flow, 1, v_def, repeat('e', 64), v_web, 'WB RT5') RETURNING id INTO v_ver;
  UPDATE public.forms SET status = 'live', live_version_id = v_ver, use_flow = true WHERE id = v_flow;
  UPDATE public.ops_settings SET value = '{"on": true}'::jsonb WHERE key = 'flows_runtime_on';
  r := pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'own_page',
    'contact', '{"name":"Ngozi Rt5","email":"ngozi.rt5@harmattan-rt5.org","phone_e164":"+2348030005599","phone_country":"NG"}'::jsonb,
    'answers', '{}'::jsonb, 'page_path', '/schedule'));
  SELECT s.id INTO v_left FROM public.form_submissions s WHERE s.form_id = v_flow AND s.email = 'ngozi.rt5@harmattan-rt5.org';
  SELECT crm_record_id INTO v_card FROM public.form_submissions WHERE id = v_left;
  UPDATE public.form_submissions SET step_reached = 'book', updated_at = now() - interval '2 hours', created_at = now() - interval '3 hours' WHERE id = v_left;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_web, 'wb-rt5-web@mingla-fixture.org', now()) ON CONFLICT DO NOTHING;
  INSERT INTO public.admin_team_members (email, role, status, accepted_at) VALUES ('wb-rt5-web@mingla-fixture.org', 'website', 'active', now());
  PERFORM set_config('request.jwt.claim.sub', v_web::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_web, 'role', 'authenticated', 'email', 'wb-rt5-web@mingla-fixture.org')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  r := public.flows_response_detail(v_left);
  v_before := (r->>'state') || '|' || (r->>'did_not_book');
  EXECUTE 'RESET ROLE';
  -- A teammate books the demo for her on her card (the booking and its link, as flows_staff_book_link writes them).
  INSERT INTO public.book_call_leads (booking_key, audience, icp, name, email, venue, call_at, status, source, phone_e164)
  VALUES ('gcal:wb-rt5-staff', 'host', 'events', 'Ngozi Rt5', 'ngozi.rt5@harmattan-rt5.org', 'Harmattan Rt5', now() + interval '3 days', 'booked', 'staff', '+2348030005599')
  RETURNING id INTO v_bk;
  INSERT INTO public.crm_record_demos (booking_id, record_id, link_source, linked_by, linked_via)
  VALUES (v_bk, v_card, 'picked', 'wb-rt5-web@mingla-fixture.org', 'staff_book') ON CONFLICT (booking_id) DO UPDATE SET record_id = EXCLUDED.record_id;
  EXECUTE 'SET LOCAL ROLE authenticated';
  r := public.flows_response_detail(v_left);
  v_before := v_before || '/' || (r->>'state') || '|' || (r->>'did_not_book');
  r := public.flows_responses_list(jsonb_build_object('form_id', v_flow, 'status', 'all'));
  v_before := v_before || '/' || (SELECT (x->>'state') || '|' || (x->>'did_not_book') FROM jsonb_array_elements(r->'rows') x WHERE (x->>'response_id')::uuid = v_left)
           || '/' || (r->'counts'->>'unfinished');
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM pg_temp.eq('RT5-7 left at the calendar reads Did not book until a teammate books her demo on the card; then Finished, in the detail and the list',
    v_before, 'stopped|true/finished|false/finished|false/0');
END
$t$;

-- RT6-1..RT6-6 (final gate 5, 17 Dec 2026): the anonymous one-form read, the twin rename and restore edges, and Did not
-- book after an earlier booking.
DO $t$
DECLARE
  v_owner constant uuid := '48470000-7e57-4000-a000-0000000006a1';
  r jsonb; v_x text; v_y text; v_a uuid; v_t uuid; v_b uuid; v_c uuid; v_d uuid; v_form uuid; v_bad text := ''; v_n int := 0;
  k record; v_all jsonb; v_one jsonb; v_hit text;
BEGIN
  -- RT6-1: site_public_form_now gives anon nothing site_public_content does not already give anon: for every key in
  -- forms (any status, kind or move state), as anon, it is NULL or exactly that form's entry of the anonymous content.
  -- Archived and draft moved forms, flows never moved, plain forms and injection-shaped keys give NULL.
  SELECT id INTO v_form FROM public.forms WHERE key = 'tool-venues-followups';
  -- A moved form taken down (archived) is never served, now or by the one-form read.
  UPDATE public.forms SET status = 'archived', archived_at = now() WHERE key = (SELECT key FROM public.forms WHERE moved_at IS NOT NULL AND id <> v_form ORDER BY key LIMIT 1);
  CREATE TEMP TABLE rt6_keys ON COMMIT DROP AS
    SELECT f.key, f.id, f.status, f.kind, (f.moved_at IS NOT NULL) AS moved FROM public.forms f
    UNION ALL SELECT x, NULL::uuid, 'probe', 'probe', false FROM unnest(ARRAY[
      $$tool-venues-followups' OR '1'='1$$, 'tool-%', '%', '', ' tool-venues-followups', 'TOOL-VENUES-FOLLOWUPS',
      $$tool-venues-followups'; DROP TABLE public.forms; --$$, repeat('x', 5000)]) x;
  GRANT SELECT ON rt6_keys TO PUBLIC;
  INSERT INTO rt6_keys SELECT f.key || '-archived-copy', NULL, 'probe', 'probe', false FROM public.forms f WHERE f.id = v_form;
  EXECUTE 'SET LOCAL ROLE anon';
  v_all := public.site_public_content()->'forms';
  FOR k IN SELECT * FROM rt6_keys LOOP
    v_n := v_n + 1;
    v_one := public.site_public_form_now(k.key);
    IF v_one IS NOT NULL THEN
      IF k.id IS NULL OR v_one IS DISTINCT FROM v_all->(k.id::text) THEN v_bad := v_bad || left(k.key, 40) || ' differs; '; END IF;
      IF NOT (k.status = 'live' AND k.kind = 'flow' AND k.moved) THEN v_bad := v_bad || left(k.key, 40) || ' (' || k.status || '/' || k.kind || ') served; '; END IF;
      SELECT string_agg(DISTINCT kk, ',') INTO v_hit FROM pg_temp.jkeys(v_one) kk
       WHERE kk IN ('points', 'cutoffs', 'cutoff', 'cut_offs', 'score', 'grade_rules', 'rules', 'weights', 'grade_actions', 'scoring',
                    'draft', 'moved_at', 'use_flow', 'flow_version_id', 'live_version_id', 'created_by', 'updated_by', 'new_card_owner_email', 'routing');
      IF v_hit IS NOT NULL THEN v_bad := v_bad || k.key || ' carries ' || v_hit || '; '; END IF;
    ELSIF k.status = 'live' AND k.kind = 'flow' AND k.moved THEN
      v_bad := v_bad || k.key || ' live moved form missing; ';
    END IF;
  END LOOP;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.chk('RT6-1 as anon the one-form read is NULL or exactly the anonymous content''s entry, for every key and probe (' || v_n || ')',
    v_bad = '' AND v_n > 10 AND (SELECT count(*) FROM rt6_keys WHERE status = 'live' AND kind = 'flow' AND moved) >= 2, NULLIF(v_bad, ''));
  PERFORM pg_temp.eq('RT6-1 the one-form read is plain SQL (no dynamic EXECUTE or format), STABLE, and grants only read roles',
    (SELECT (p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'sql'))::text || ':' || p.provolatile::text || ':'
            || (p.prosrc !~* '(execute|format\()')::text FROM pg_proc p WHERE p.oid = 'public.site_public_form_now(text)'::regprocedure)
      || '|' || (SELECT string_agg(DISTINCT a.grantee::regrole::text, ',' ORDER BY a.grantee::regrole::text)
                   FROM pg_proc p, LATERAL aclexplode(p.proacl) a WHERE p.oid = 'public.site_public_form_now(text)'::regprocedure AND a.privilege_type = 'EXECUTE'
                    AND a.grantee <> p.proowner),
    'true:s:true|anon,authenticated,service_role');

  -- RT6-2: a twin's business changed onto a name and business another live card holds is refused with the same words an
  -- ordinary card gets; onto a free business it is an ordinary card; a letters-case-only rename keeps the twin.
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_owner, 'rt6-owner@mingla-fixture.org', now()) ON CONFLICT DO NOTHING;
  INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('rt6-owner@mingla-fixture.org', 'owner', 'active', now()) ON CONFLICT DO NOTHING;
  r := public.crm_record_create_core('hosts', '{"name":"Kemi Rt6","contact":"Kemi Rt6","business_name":"Harmattan Rt6","owners":[]}'::jsonb, 'rt6.seed@mingla-fixture.org', NULL);
  v_a := (r->'record'->>'id')::uuid;
  r := public.crm_record_create_core('hosts', '{"name":"Kemi Rt6","contact":"Kemi Rt6","business_name":"Harmattan Rt6","name_twin":true,"owners":[]}'::jsonb, 'flows@usemingla.com', 'flow-rt6');
  v_t := (r->'record'->>'id')::uuid;
  r := public.crm_record_create_core('hosts', '{"name":"Kemi Rt6","contact":"Kemi Rt6","business_name":"Lantern Rt6","owners":[]}'::jsonb, 'rt6.seed@mingla-fixture.org', NULL);
  v_b := (r->'record'->>'id')::uuid;
  r := public.crm_record_create_core('hosts', '{"name":"Kemi Rt6","contact":"Kemi Rt6","business_name":"Other Rt6","owners":[]}'::jsonb, 'rt6.seed@mingla-fixture.org', NULL);
  v_c := (r->'record'->>'id')::uuid;
  BEGIN
    PERFORM public.crm_4847_set_person_core(v_t, '{"business_name":"Lantern Rt6"}'::jsonb, 'rt6.seed@mingla-fixture.org', NULL);
    v_x := 'accepted';
  EXCEPTION WHEN others THEN v_x := SQLSTATE || '|' || SQLERRM;
  END;
  BEGIN
    PERFORM public.crm_4847_set_person_core(v_c, '{"business_name":"Lantern Rt6"}'::jsonb, 'rt6.seed@mingla-fixture.org', NULL);
    v_y := 'accepted';
  EXCEPTION WHEN others THEN v_y := SQLSTATE || '|' || SQLERRM;
  END;
  PERFORM pg_temp.eq('RT6-2 a twin moved onto a business where its name is taken is refused, in exactly the words an ordinary card gets',
    split_part(v_x, ':', 1) || '|' || (v_x = v_y)::text || '|' || (SELECT business_name || ':' || (name_twin IS NOT NULL)::text FROM public.crm_records WHERE id = v_t),
    '22023|duplicate_name|true|Harmattan Rt6:true');
  r := public.crm_4847_set_person_core(v_t, '{"person":"kemi  RT6"}'::jsonb, 'rt6.seed@mingla-fixture.org', NULL);
  v_x := (SELECT (name_twin IS NOT NULL)::text FROM public.crm_records WHERE id = v_t);
  r := public.crm_4847_set_person_core(v_t, '{"business_name":"Free Rt6"}'::jsonb, 'rt6.seed@mingla-fixture.org', NULL);
  PERFORM pg_temp.eq('RT6-2 a letters-case rename keeps the twin; a free business makes it an ordinary card',
    v_x || '|' || (SELECT business_name || ':' || (name_twin IS NULL)::text FROM public.crm_records WHERE id = v_t), 'true|Free Rt6:true');

  -- RT6-3: restore edges. An ordinary deleted card whose name an ordinary live card holds is still refused (the guard is
  -- not loosened); a deleted twin restores beside its namesake (RT5-2); a deleted ordinary card whose name only a twin holds
  -- restores, and the twin keeps its mark.
  r := public.crm_record_create_core('hosts', '{"name":"Dayo Rt6","contact":"Dayo Rt6","business_name":"Harmattan Rt6","owners":[]}'::jsonb, 'rt6.seed@mingla-fixture.org', NULL);
  v_d := (r->'record'->>'id')::uuid;
  UPDATE public.crm_records SET deleted_at = now(), deleted_by = 'rt6' WHERE id = v_d;
  r := public.crm_record_create_core('hosts', '{"name":"Dayo Rt6","contact":"Dayo Rt6","business_name":"Harmattan Rt6","owners":[]}'::jsonb, 'rt6.seed@mingla-fixture.org', NULL);
  v_b := (r->'record'->>'id')::uuid;
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'rt6-owner@mingla-fixture.org')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    r := public.crm_record_restore(v_d);
    v_x := 'restored';
  EXCEPTION WHEN others THEN v_x := SQLSTATE || '|' || split_part(SQLERRM, ':', 1);
  END;
  EXECUTE 'RESET ROLE';
  -- Now the ordinary namesake goes and a twin takes its place; the deleted ordinary card may come back.
  UPDATE public.crm_records SET deleted_at = now(), deleted_by = 'rt6' WHERE id = v_b;
  r := public.crm_record_create_core('hosts', '{"name":"Dayo Rt6","contact":"Dayo Rt6","business_name":"Harmattan Rt6","name_twin":true,"owners":[]}'::jsonb, 'flows@usemingla.com', 'flow-rt6');
  v_c := (r->'record'->>'id')::uuid;
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    r := public.crm_record_restore(v_d);
    v_x := v_x || '|' || (r->>'changed');
  EXCEPTION WHEN others THEN v_x := v_x || '|' || SQLSTATE || '|' || split_part(SQLERRM, ':', 1);
  END;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM pg_temp.eq('RT6-3 an ordinary namesake still blocks a restore; with only a twin holding the name the card comes back and the twin keeps its mark',
    v_x || '|' || (SELECT (deleted_at IS NULL)::text FROM public.crm_records WHERE id = v_d) || '|' || (SELECT (name_twin IS NOT NULL)::text FROM public.crm_records WHERE id = v_c),
    '22023|duplicate_name|true|true|true');
EXCEPTION WHEN others THEN
  PERFORM pg_temp.chk('RT6-1..3 block raised', false, SQLSTATE || ' ' || SQLERRM);
END
$t$;

-- RT6-4: a demo booked on the card BEFORE the response began does not hide a fresh Did not book; one booked after it does.
DO $t$
DECLARE
  v_web constant uuid := '48470000-7e57-4000-a000-0000000006d1';
  v_def jsonb; v_flow uuid; v_ver uuid; v_left uuid; v_card uuid; v_bk uuid; r jsonb; v_s text;
BEGIN
  v_def := pg_temp.with_grade('{"schema":"flow/1","steps":[{"id":"about_you","type":"details","card":"hosts","next":"book","fields":[{"key":"whatsapp"},{"key":"email"},{"key":"name"}]},{"id":"book","type":"booking","calendar_key":"host-demo"}],"design":{},"entry_points":[],"tracking":{}}'::jsonb);
  INSERT INTO public.forms (key, name, audience, kind, draft, new_card_owner_rule, created_by, updated_by)
  VALUES ('wb-rt6-dnb', 'WB did not book 6', 'host', 'flow', v_def, 'up_for_grabs', v_web, v_web) RETURNING id INTO v_flow;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by, publish_reason)
  VALUES (v_flow, 1, v_def, repeat('f', 64), v_web, 'WB RT6') RETURNING id INTO v_ver;
  UPDATE public.forms SET status = 'live', live_version_id = v_ver, use_flow = true WHERE id = v_flow;
  UPDATE public.ops_settings SET value = '{"on": true}'::jsonb WHERE key = 'flows_runtime_on';
  r := pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'own_page',
    'contact', '{"name":"Chidi Rt6","email":"chidi.rt6@harmattan-rt6.org","phone_e164":"+2348030006699","phone_country":"NG"}'::jsonb,
    'answers', '{}'::jsonb, 'page_path', '/schedule'));
  SELECT s.id, s.crm_record_id INTO v_left, v_card FROM public.form_submissions s WHERE s.form_id = v_flow AND s.email = 'chidi.rt6@harmattan-rt6.org';
  UPDATE public.form_submissions SET step_reached = 'book', updated_at = now() - interval '2 hours', created_at = now() - interval '3 hours' WHERE id = v_left;
  -- An old demo on the same card, booked a month before this response began.
  INSERT INTO public.book_call_leads (booking_key, audience, icp, name, email, venue, call_at, status, source, phone_e164, created_at)
  VALUES ('gcal:wb-rt6-old', 'host', 'events', 'Chidi Rt6', 'chidi.rt6@harmattan-rt6.org', 'Harmattan Rt6', now() - interval '25 days', 'booked', 'staff', '+2348030006699', now() - interval '30 days')
  RETURNING id INTO v_bk;
  INSERT INTO public.crm_record_demos (booking_id, record_id, link_source, linked_by, linked_via)
  VALUES (v_bk, v_card, 'picked', 'wb-rt6-web@mingla-fixture.org', 'staff_book') ON CONFLICT (booking_id) DO UPDATE SET record_id = EXCLUDED.record_id;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_web, 'wb-rt6-web@mingla-fixture.org', now()) ON CONFLICT DO NOTHING;
  INSERT INTO public.admin_team_members (email, role, status, accepted_at) VALUES ('wb-rt6-web@mingla-fixture.org', 'website', 'active', now());
  PERFORM set_config('request.jwt.claim.sub', v_web::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_web, 'role', 'authenticated', 'email', 'wb-rt6-web@mingla-fixture.org')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  r := public.flows_response_detail(v_left);
  v_s := (r->>'state') || '|' || (r->>'did_not_book');
  r := public.flows_responses_list(jsonb_build_object('form_id', v_flow, 'status', 'all'));
  v_s := v_s || '/' || (SELECT (x->>'state') || '|' || (x->>'did_not_book') FROM jsonb_array_elements(r->'rows') x WHERE (x->>'response_id')::uuid = v_left);
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM pg_temp.eq('RT6-4 a demo booked before the response began does not clear Did not book (detail and list)', v_s, 'stopped|true/stopped|true');
END
$t$;

DO $r$
DECLARE v_fail integer; v_all integer; v_lines text;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO v_fail, v_all FROM wb_results;
  IF v_fail > 0 OR v_all = 0 THEN
    SELECT string_agg(format('FAIL %s: %s', label, detail), E'\n' ORDER BY seq) INTO v_lines FROM wb_results WHERE NOT ok;
    RAISE EXCEPTION E'ISSUE-4847 whole-branch tester: % of % checks failed\n%', v_fail, v_all, v_lines;
  END IF;
  RAISE WARNING 'ISSUE-4847 whole-branch tester: % of % checks passed', v_all, v_all;
END
$r$;

ROLLBACK;
