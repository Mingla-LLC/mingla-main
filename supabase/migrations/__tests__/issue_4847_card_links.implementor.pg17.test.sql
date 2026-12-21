-- MINGLA-INVARIANT: I-4847-ONE-CITY-LIST | issue #4847 | every city list a lead is graded from is crm_region_choices(), identical to crm_config regions.
-- MINGLA-INVARIANT: I-4847-CARD-LINK-ONE-WRITER | issue #4847 | form_submissions/form_sessions/leads.crm_record_id, tool_report_cards.crm_record_id and creator_program_cards change only inside card_link_write.
-- MINGLA-INVARIANT: I-4847-CARD-LINK-LIVE | issue #4847 | a response is not linked only while no live, unarchived card in its link pipelines holds its email, phone or handle (card_links_drift() = 0).
-- MINGLA-INVARIANT: I-4847-CARD-LINK-NO-AUTOPICK | issue #4847 | two or more matching cards give two_match; only a person picks.
-- MINGLA-INVARIANT: I-4847-CARD-LINK-NO-NAME | issue #4847 | a name never adds a candidate.
-- MINGLA-INVARIANT: I-4847-CARD-MADE-GRADED | issue #4847 | a product-source card commits only with a main ICP, a region and a grade; card_make_graded is the only product maker.
-- MINGLA-INVARIANT: I-4847-ONLY-FORMS-TOOLS-PROGRAM-MAKE-CARDS | issue #4847 | book_call_leads, explorer_app_leads and form_sessions never make a card.
-- issue #4847 M60 (20290308104847_issue_4847_m60_card_links_graded.sql). Run after the full chain on PostgreSQL 17.
-- Every scenario ends with card_links_drift() count 0 and ungraded 0 (pg_temp.d0).
--
--   S-1  LIVE: a response with no card, then a Hosts card with the same email -> on_card, mirrors match (Dr Okon)
--   S-2  LIVE: a phone added to a card links; archive / unarchive, merge, identifier removal follow
--   S-3  NO-AUTOPICK / NO-NAME: two cards -> two_match, nothing made; a same-name card never links; Make a card makes a twin;
--        a by-hand pin survives rechecks and follows a merge
--   S-4  G-1: 4 of 5 answers -> needs_grading; the 5th answer and the city -> one graded card; "Somewhere else" -> needs_grading
--   S-5  G-1 guard: an ungraded product card is refused at commit (card_not_graded); an outreach card passes
--   S-6  G-2: a paid-host-demo form becomes a graded flow (guard passes, preset, use_flow); community_host and partner_org grade
--   S-7  Tools: no About -> needs_grading; tool_about_save -> graded card; pricing -> experience_host; a card is matched,
--        untouched; a repeat report makes no second card; G-3: graded but no About -> no card until About is saved
--   S-8  ONLY-FORMS-TOOLS-PROGRAM-MAKE-CARDS: bookings, Explorer sign-ups and sessions never make a card; creators-call links only
--   S-9  Programme: a join with grading missing -> needs_grading and listed; graded in the panel -> a Creators card; a member
--        already on a card is linked only
--   S-10 ONE-WRITER: a direct link write is refused; only card_link_write sets the writer switch
--   S-11 Catch-up: dry run writes nothing; real run links, never makes; pre-cutover -> response_only; a second run links none;
--        a by-hand link is untouched
--   S-12 Kill switch off: rechecks stop (drift > 0); on + catch-up -> 0; the Programme trigger still runs
--   S-13 Beta retired: the functions are gone, the summaries carry no beta key, the history table stays, no plan step names list_beta_leads
--   S-14 Grants: the table and the maker are closed; the Admin RPCs refuse without the area
--   S-15 flows_responses_list labels each source; needs_grading counts only needs_grading
--   S-16 one city list: the City step and the Grade block offer exactly crm_config regions; London and draft-city leads grade
--   S-9 also proves G-5: a Programme member's grading is pre-filled only where the profile states it (package turnaround)
--
-- FAILS-ON-REVERT: on the chain without M60 the suite fails at once (card_links missing).
BEGIN;
SET LOCAL client_min_messages = warning;

CREATE TEMP TABLE m60_results (seq serial, label text, ok boolean, detail text);
GRANT ALL ON m60_results TO PUBLIC;
GRANT ALL ON SEQUENCE m60_results_seq_seq TO PUBLIC;
CREATE FUNCTION pg_temp.chk(p_label text, p_got text, p_want text) RETURNS void LANGUAGE sql AS $fn$
  INSERT INTO m60_results (label, ok, detail) VALUES (p_label, p_got IS NOT DISTINCT FROM p_want, format('got %s, want %s', p_got, p_want))
$fn$;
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
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::text, ''), true);
  PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '' ELSE json_build_object('sub', p_user, 'role', 'authenticated')::text END, true);
END
$fn$;
-- Drift 0 and ungraded 0 after a scenario.
CREATE FUNCTION pg_temp.d0(p_label text) RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE v jsonb;
BEGIN
  v := public.card_links_drift(5);
  PERFORM pg_temp.chk(p_label || ': drift 0, ungraded 0', concat_ws('|', v->>'count', v->>'ungraded'), '0|0');
  IF (v->>'count')::integer > 0 THEN PERFORM pg_temp.chk(p_label || ': drift sample', (v->'sample')::text, '[]'); END IF;
END
$fn$;
-- A card added by a person (no product source): never covered by the grade check.
CREATE FUNCTION pg_temp.card(p_pipe text, p_name text, p_email text DEFAULT NULL, p_phone text DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $fn$
DECLARE v uuid;
BEGIN
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by)
  VALUES (p_pipe, p_name, public.crm_pipeline_def(p_pipe)->'stages'->0->>'id', p_name, 'm60-test', 'm60-test') RETURNING id INTO v;
  IF p_email IS NOT NULL THEN
    INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by) VALUES (v, 'email', p_email, public.crm_ident_key('email', p_email), 'm60-test');
  END IF;
  IF p_phone IS NOT NULL THEN
    INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by) VALUES (v, 'phone', p_phone, public.crm_ident_key('phone', p_phone), 'm60-test');
  END IF;
  RETURN v;
END
$fn$;
-- About you on a flow; returns the response id.
CREATE FUNCTION pg_temp.about(p_flow text, p_key uuid, p_email text, p_name text, p_phone text DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $fn$
DECLARE r jsonb;
BEGIN
  r := public.flows_step(jsonb_build_object('form_id', (SELECT id FROM public.forms WHERE key = p_flow), 'response_key', p_key, 'step_id', 'about_you',
    'entry_point', 'own_page', 'contact', jsonb_strip_nulls(jsonb_build_object('name', p_name, 'email', p_email, 'phone_e164', p_phone)),
    'answers', jsonb_build_object('business', p_name || ' Events'), 'page_path', '/schedule'));
  RETURN (r->>'response_id')::uuid;
END
$fn$;
CREATE FUNCTION pg_temp.step(p_flow text, p_key uuid, p_step text, p_answers jsonb) RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT public.flows_step(jsonb_build_object('form_id', (SELECT id FROM public.forms WHERE key = p_flow), 'response_key', p_key,
                                              'step_id', p_step, 'answers', p_answers))
$fn$;
CREATE FUNCTION pg_temp.state(p_table text, p_id uuid) RETURNS text LANGUAGE sql AS $fn$
  SELECT COALESCE((SELECT l.state FROM public.card_links l WHERE l.source_table = p_table AND l.source_id = p_id), 'none')
$fn$;
CREATE FUNCTION pg_temp.rec(p_table text, p_id uuid) RETURNS uuid LANGUAGE sql AS $fn$
  SELECT l.record_id FROM public.card_links l WHERE l.source_table = p_table AND l.source_id = p_id
$fn$;
CREATE FUNCTION pg_temp.made_graded_now() RETURNS text LANGUAGE plpgsql AS $fn$
BEGIN
  SET CONSTRAINTS card_made_graded_check IMMEDIATE;
  SET CONSTRAINTS card_made_graded_check DEFERRED;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  SET CONSTRAINTS card_made_graded_check DEFERRED;
  RETURN SQLSTATE || ' ' || SQLERRM;
END
$fn$;
GRANT EXECUTE ON FUNCTION pg_temp.chk(text, text, text), pg_temp.st(text), pg_temp.as_user(uuid) TO PUBLIC;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;

DO $t$
DECLARE
  v_admin constant uuid := '48476000-0000-4000-a000-000000000001';
  v_none  constant uuid := '48476000-0000-4000-a000-000000000002';
  v_cr1   constant uuid := '48476000-0000-4000-a000-000000000003';
  v_cr2   constant uuid := '48476000-0000-4000-a000-000000000004';
  v_lagos uuid; v_houston uuid; v_k uuid; v_s uuid; v_s2 uuid; v_c uuid; v_c2 uuid; v_c3 uuid; v_t uuid; v_t2 uuid; v_e uuid; v_e2 uuid;
  v_b uuid; v_n integer; v_n2 integer; r jsonb; v_cards integer; v_form uuid; v_ver uuid; v_txt text; v_eo jsonb;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_admin, 'm60-admin@mingla-fixture.org', now()), (v_none, 'm60-none@mingla-fixture.org', now()),
    (v_cr1, 'ada-creator@m60.example.org', now()), (v_cr2, 'bola-creator@m60.example.org', now());
  INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('m60-admin@mingla-fixture.org', 'admin', 'active', now());
  INSERT INTO public.seeding_cities (google_place_id, name, country, country_code, center_lat, center_lng, bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
  VALUES ('m60-lagos', 'Lagos', 'Nigeria', 'NG', 6.5, 3.4, 6.4, 3.3, 6.6, 3.5) RETURNING id INTO v_lagos;
  INSERT INTO public.seeding_cities (google_place_id, name, country, country_code, center_lat, center_lng, bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
  VALUES ('m60-houston', 'Houston', 'United States', 'US', 29.7, -95.3, 29.6, -95.4, 29.8, -95.2) RETURNING id INTO v_houston;
  -- Flows is switched on for this test (it ships off; the flow server step runs only while it is on).
  UPDATE public.ops_settings SET value = '{"on": true}'::jsonb WHERE key = 'flows_runtime_on';
  -- Baseline: whatever the chain holds is checked once.
  PERFORM public.card_links_catch_up(5000, false);
  PERFORM pg_temp.d0('S-0 baseline');
  v_eo := '{"eo_size":"a","eo_freq":"a","eo_tool":"a","next":"a","dec":"a"}'::jsonb;

  -- S-1 Dr Okon -----------------------------------------------------------------------------------------------
  v_k := gen_random_uuid();
  v_s := pg_temp.about('book-a-call-website', v_k, 'okon@m60.example.org', 'Dr Okon');
  PERFORM pg_temp.chk('S-1 the 6 Dec response waits: needs grading, no card', concat_ws('|', pg_temp.state('form_submissions', v_s),
    (SELECT crm_record_id IS NULL FROM public.form_submissions WHERE id = v_s)::text), 'needs_grading|true');
  v_c := pg_temp.card('hosts', 'Okon Adeyemi', 'okon@m60.example.org');
  PERFORM pg_temp.chk('S-1 a later Hosts card with the same email links it (LIVE)', pg_temp.state('form_submissions', v_s) || '|' || (pg_temp.rec('form_submissions', v_s) = v_c)::text, 'on_card|true');
  PERFORM pg_temp.chk('S-1 the response mirror matches', (SELECT crm_record_id FROM public.form_submissions WHERE id = v_s)::text, v_c::text);
  PERFORM pg_temp.chk('S-1 the person''s lead mirror matches', (SELECT crm_record_id FROM public.leads WHERE email_key = 'okon@m60.example.org')::text, v_c::text);
  PERFORM pg_temp.chk('S-1 History says why', (SELECT count(*)::text FROM public.crm_activity a WHERE a.record_id = v_c AND a.body LIKE 'Linked their % response from %: same email.'), '1');
  PERFORM pg_temp.d0('S-1');

  -- S-2 phone, archive, merge, identifier removal ---------------------------------------------------------------
  v_k := gen_random_uuid();
  v_s2 := pg_temp.about('book-a-call-website', v_k, 'tunde@m60.example.org', 'Tunde Bakare', '+2348031110001');
  v_c2 := pg_temp.card('hosts', 'Tunde B');
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by) VALUES (v_c2, 'phone', '+2348031110001', public.crm_ident_key('phone', '+2348031110001'), 'm60-test');
  PERFORM pg_temp.chk('S-2 a phone added to a card links', pg_temp.state('form_submissions', v_s2) || '|' || (pg_temp.rec('form_submissions', v_s2) = v_c2)::text, 'on_card|true');
  UPDATE public.crm_records SET archived_at = now(), archived_by = 'm60-test', archived_reason = 'test' WHERE id = v_c2;
  PERFORM pg_temp.chk('S-2 archived: the link goes', pg_temp.state('form_submissions', v_s2) || '|' || COALESCE((SELECT crm_record_id FROM public.form_submissions WHERE id = v_s2)::text, 'none'), 'needs_grading|none');
  UPDATE public.crm_records SET archived_at = NULL, archived_by = NULL, archived_reason = NULL WHERE id = v_c2;
  PERFORM pg_temp.chk('S-2 unarchived: linked again', pg_temp.state('form_submissions', v_s2), 'on_card');
  v_c3 := pg_temp.card('hosts', 'Tunde Bakare Hospitality');
  UPDATE public.crm_records SET merged_into_id = v_c3, archived_at = now(), archived_by = 'm60-test', archived_reason = 'merged' WHERE id = v_c2;
  PERFORM pg_temp.chk('S-2 merged: the response follows to the card it merged into', (pg_temp.rec('form_submissions', v_s2) = v_c3)::text, 'true');
  UPDATE public.crm_records SET merged_into_id = NULL, archived_at = NULL, archived_by = NULL, archived_reason = NULL WHERE id = v_c2;
  PERFORM pg_temp.chk('S-2 unmerged: back on the card that holds the phone', (pg_temp.rec('form_submissions', v_s2) = v_c2)::text, 'true');
  DELETE FROM public.crm_record_identifiers WHERE record_id = v_c2 AND kind = 'phone';
  PERFORM pg_temp.chk('S-2 the phone removed: unlinked', pg_temp.state('form_submissions', v_s2), 'needs_grading');
  UPDATE public.crm_records SET deleted_at = now(), deleted_by = 'm60-test' WHERE id IN (v_c2, v_c3);
  PERFORM pg_temp.d0('S-2');

  -- S-3 two matches, names, by hand -------------------------------------------------------------------------------
  v_c := pg_temp.card('hosts', 'Kemi One', 'kemi@m60.example.org');
  v_c2 := pg_temp.card('hosts', 'Kemi Two', 'kemi@m60.example.org');
  SELECT count(*) INTO v_cards FROM public.crm_records;
  v_k := gen_random_uuid();
  v_s := pg_temp.about('book-a-call-website', v_k, 'kemi@m60.example.org', 'Kemi Ade');
  PERFORM pg_temp.chk('S-3 two cards hold the email: two_match with both (NO-AUTOPICK)', pg_temp.state('form_submissions', v_s) || '|' ||
    (SELECT cardinality(candidates)::text FROM public.card_links WHERE source_table = 'form_submissions' AND source_id = v_s), 'two_match|2');
  PERFORM pg_temp.step('book-a-call-website', v_k, 'what_you_run', '{"icp":"events"}');
  PERFORM pg_temp.step('book-a-call-website', v_k, 'q_event_organizer', v_eo);
  PERFORM pg_temp.step('book-a-call-website', v_k, 'city', jsonb_build_object('city', v_lagos));
  PERFORM pg_temp.chk('S-3 two_match makes nothing, even fully graded', ((SELECT count(*) FROM public.crm_records) - v_cards)::text || '|' || pg_temp.state('form_submissions', v_s), '0|two_match');
  PERFORM pg_temp.as_user(v_admin);
  PERFORM public.flows_response_link_card('form_submissions', v_s, v_c2);
  PERFORM pg_temp.as_user(NULL);
  PERFORM pg_temp.chk('S-3 a person picks: by-hand link', (SELECT concat_ws('|', state, by_hand::text, (record_id = v_c2)::text) FROM public.card_links WHERE source_table = 'form_submissions' AND source_id = v_s), 'on_card|true|true');
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by) VALUES (v_c, 'phone', '+2348031110009', public.crm_ident_key('phone', '+2348031110009'), 'm60-test');
  PERFORM pg_temp.chk('S-3 the pin survives a recheck', (pg_temp.rec('form_submissions', v_s) = v_c2)::text, 'true');
  v_c3 := pg_temp.card('hosts', 'Kemi Merged');
  UPDATE public.crm_records SET merged_into_id = v_c3, archived_at = now(), archived_by = 'm60-test', archived_reason = 'merged' WHERE id = v_c2;
  PERFORM pg_temp.chk('S-3 the pin follows a merge', (SELECT concat_ws('|', state, by_hand::text, (record_id = v_c3)::text) FROM public.card_links WHERE source_table = 'form_submissions' AND source_id = v_s), 'on_card|true|true');
  -- A same-name card never links (NO-NAME); Make a card makes a twin.
  v_c := pg_temp.card('hosts', 'Zainab Musa');
  UPDATE public.crm_records SET business_name = 'Zainab Musa Events' WHERE id = v_c;
  v_k := gen_random_uuid();
  v_s2 := pg_temp.about('book-a-call-website', v_k, 'zainab@m60.example.org', 'Zainab Musa');
  PERFORM pg_temp.chk('S-3 a card with the same name only: not linked (NO-NAME)', pg_temp.state('form_submissions', v_s2), 'needs_grading');
  PERFORM pg_temp.step('book-a-call-website', v_k, 'what_you_run', '{"icp":"events"}');
  PERFORM pg_temp.step('book-a-call-website', v_k, 'q_event_organizer', v_eo);
  PERFORM pg_temp.step('book-a-call-website', v_k, 'city', jsonb_build_object('city', v_lagos));
  PERFORM pg_temp.chk('S-3 fully graded: a twin card, never the same-name card', (SELECT concat_ws('|', l.state, (l.record_id <> v_c)::text, (c.name_twin IS NOT NULL)::text, c.name)
     FROM public.card_links l JOIN public.crm_records c ON c.id = l.record_id WHERE l.source_table = 'form_submissions' AND l.source_id = v_s2), 'on_card|true|true|Zainab Musa');
  PERFORM pg_temp.chk('S-3 the made card is graded: ICP, city, grade', (SELECT concat_ws('|', i.icp, (c.region_id = v_lagos)::text, x.grade, c.source)
     FROM public.crm_records c JOIN public.crm_record_icps i ON i.record_id = c.id AND i.is_main JOIN public.crm_record_pipelines x ON x.record_id = c.id AND x.pipeline = 'hosts'
    WHERE c.id = pg_temp.rec('form_submissions', v_s2)), 'event_organizer|true|A|flow');
  PERFORM pg_temp.chk('S-3 commit check passes', pg_temp.made_graded_now(), 'ok');
  PERFORM pg_temp.d0('S-3');

  -- S-4 G-1: graded at the city, one transaction ----------------------------------------------------------------
  SELECT count(*) INTO v_cards FROM public.crm_records;
  v_k := gen_random_uuid();
  v_s := pg_temp.about('book-a-call-website', v_k, 'femi@m60.example.org', 'Femi Kuti');
  r := pg_temp.step('book-a-call-website', v_k, 'what_you_run', '{"icp":"events"}');
  PERFORM pg_temp.chk('S-4 events go to the event organiser questions', r->'next_step'->>'id', 'q_event_organizer');
  r := pg_temp.step('book-a-call-website', v_k, 'q_event_organizer', v_eo - 'dec');
  PERFORM pg_temp.chk('S-4 the graded step goes to the City step', r->'next_step'->>'id', 'city');
  PERFORM pg_temp.chk('S-4 4 of 5 answers: needs grading, no card', pg_temp.state('form_submissions', v_s) || '|' || ((SELECT count(*) FROM public.crm_records) - v_cards)::text, 'needs_grading|0');
  PERFORM pg_temp.step('book-a-call-website', v_k, 'q_event_organizer', v_eo);
  PERFORM pg_temp.chk('S-4 every answer but no city: still no card, city missing', (SELECT concat_ws('|', state, array_to_string(missing, ',')) FROM public.card_links WHERE source_table = 'form_submissions' AND source_id = v_s), 'needs_grading|city');
  r := pg_temp.step('book-a-call-website', v_k, 'city', jsonb_build_object('city', v_lagos));
  PERFORM pg_temp.chk('S-4 the city completes it: one graded card (MADE-GRADED)', pg_temp.state('form_submissions', v_s) || '|' || ((SELECT count(*) FROM public.crm_records) - v_cards)::text, 'on_card|1');
  PERFORM pg_temp.chk('S-4 the card has its ICP, region and grade', (SELECT concat_ws('|', i.icp, (c.region_id = v_lagos)::text, x.grade, (l.grade = x.grade)::text, s.card_action)
     FROM public.card_links l JOIN public.crm_records c ON c.id = l.record_id JOIN public.crm_record_icps i ON i.record_id = c.id AND i.is_main
     JOIN public.crm_record_pipelines x ON x.record_id = c.id AND x.pipeline = 'hosts' JOIN public.form_submissions s ON s.id = l.source_id
    WHERE l.source_table = 'form_submissions' AND l.source_id = v_s), 'event_organizer|true|A|true|made');
  PERFORM pg_temp.chk('S-4 route still runs after the city (grade A books)', r->'next_step'->>'id', 'book');
  v_k := gen_random_uuid();
  v_s := pg_temp.about('book-a-call-website', v_k, 'gbenga@m60.example.org', 'Gbenga Elsewhere');
  PERFORM pg_temp.step('book-a-call-website', v_k, 'what_you_run', '{"icp":"events"}');
  PERFORM pg_temp.step('book-a-call-website', v_k, 'q_event_organizer', v_eo);
  PERFORM pg_temp.step('book-a-call-website', v_k, 'city', '{"city":"elsewhere"}');
  PERFORM pg_temp.chk('S-4 Somewhere else: needs grading, no card', pg_temp.state('form_submissions', v_s) || '|' || COALESCE(pg_temp.rec('form_submissions', v_s)::text, 'none'), 'needs_grading|none');
  PERFORM pg_temp.chk('S-4 commit check passes', pg_temp.made_graded_now(), 'ok');
  PERFORM pg_temp.d0('S-4');

  -- S-5 G-1 guard ---------------------------------------------------------------------------------------------------
  PERFORM public.crm_record_create_core('hosts', '{"name":"Ungraded Flow Card","source":"flow","owners":[]}'::jsonb, 'flows@usemingla.com', 'flow-x');
  PERFORM pg_temp.chk('S-5 an ungraded product card is refused at commit', split_part(pg_temp.made_graded_now(), ' ', 2), 'card_not_graded');
  UPDATE public.crm_records SET deleted_at = now(), deleted_by = 'm60-test' WHERE name = 'Ungraded Flow Card';
  PERFORM public.crm_record_create_core('hosts', '{"name":"Outreach Card","source":"outreach","owners":[]}'::jsonb, 'flows@usemingla.com', 'flow-x');
  PERFORM pg_temp.chk('S-5 an outreach card passes', pg_temp.made_graded_now(), 'ok');
  PERFORM public.crm_record_create_core('hosts', '{"name":"Hand Inbound Card","source":"inbound","owners":[]}'::jsonb, 'm60-admin@mingla-fixture.org', NULL);
  PERFORM pg_temp.chk('S-5 a card a team member adds by hand passes', pg_temp.made_graded_now(), 'ok');
  PERFORM pg_temp.d0('S-5');

  -- S-6 G-2 ---------------------------------------------------------------------------------------------------------
  INSERT INTO public.forms (key, name, audience, status, draft, created_by, updated_by, kind, new_card_owner_rule, new_card_owner_email, use_flow)
  VALUES ('paid-host-demo-hotels-resorts', 'Hotels and resorts demo', 'host', 'draft',
          '{"schema":"flow/1","design":{"accent":"#eb7825"},"steps":[{"id":"about_you","type":"details","card":"hosts","fields":[{"key":"name","required":true},{"key":"email","required":true}],"next":"thanks"},{"id":"thanks","type":"page","blocks":[{"type":"heading","text":"Thanks"}]}]}'::jsonb,
          v_admin, v_admin, 'flow', 'person', 'm60-admin@mingla-fixture.org', false) RETURNING id INTO v_form;
  PERFORM public.flows_publish_system(v_form, (SELECT draft FROM public.forms WHERE id = v_form), 'test fixture');
  v_ver := public.flows_paid_demo_from_book_call('paid-host-demo-hotels-resorts', ARRAY['hotels','experiences'], 'hotels');
  PERFORM pg_temp.chk('S-6 the seeded version passed the guard and is live, use_flow on', (SELECT concat_ws('|', (live_version_id = v_ver)::text, use_flow::text, new_card_owner_rule) FROM public.forms WHERE id = v_form), 'true|true|person');
  PERFORM pg_temp.chk('S-6 What do you run? offers hotels and experiences, preset hotels', (SELECT concat_ws('|', st->'questions'->0->>'preset', (SELECT string_agg(a->>'key', ',') FROM jsonb_array_elements(st->'questions'->0->'answers') a))
     FROM public.form_versions v, jsonb_array_elements(v.definition->'steps') st WHERE v.id = v_ver AND st->>'id' = 'what_you_run'), 'hotels|hotels,experiences');
  PERFORM pg_temp.chk('S-6 its own look and About you are kept, Cards hosts', (SELECT concat_ws('|', v.definition->'design'->>'accent', st->>'card', jsonb_array_length(st->'fields')::text)
     FROM public.form_versions v, jsonb_array_elements(v.definition->'steps') st WHERE v.id = v_ver AND st->>'type' = 'details'), '#eb7825|hosts|2');
  UPDATE public.forms SET status = 'live' WHERE id = v_form;
  v_k := gen_random_uuid();
  v_s := pg_temp.about('paid-host-demo-hotels-resorts', v_k, 'hotelier@m60.example.org', 'Hotel Owner');
  PERFORM pg_temp.step('paid-host-demo-hotels-resorts', v_k, 'what_you_run', '{"icp":"hotels"}');
  PERFORM pg_temp.step('paid-host-demo-hotels-resorts', v_k, 'q_trip_stay_host', '{"ts_trips":"a","ts_price":"a","ts_pay":"a","next":"a","dec":"a"}');
  PERFORM pg_temp.step('paid-host-demo-hotels-resorts', v_k, 'city', jsonb_build_object('city', v_houston));
  PERFORM pg_temp.chk('S-6 a hotel lead makes a graded trip_stay_host card', (SELECT concat_ws('|', l.state, i.icp, (c.region_id = v_houston)::text, (x.grade IS NOT NULL)::text)
     FROM public.card_links l JOIN public.crm_records c ON c.id = l.record_id JOIN public.crm_record_icps i ON i.record_id = c.id AND i.is_main
     JOIN public.crm_record_pipelines x ON x.record_id = c.id AND x.pipeline = 'hosts' WHERE l.source_table = 'form_submissions' AND l.source_id = v_s), 'on_card|trip_stay_host|true|true');
  PERFORM pg_temp.chk('S-6 the person owner rule is kept', (SELECT o.owner_email FROM public.crm_record_owners o WHERE o.record_id = pg_temp.rec('form_submissions', v_s) LIMIT 1), 'm60-admin@mingla-fixture.org');
  v_k := gen_random_uuid();
  v_s := pg_temp.about('book-a-call-website', v_k, 'club@m60.example.org', 'Club Host');
  r := pg_temp.step('book-a-call-website', v_k, 'what_you_run', '{"icp":"community"}');
  PERFORM pg_temp.chk('S-6 a community goes to the community_host questions', r->'next_step'->>'id', 'q_community_host');
  PERFORM pg_temp.step('book-a-call-website', v_k, 'q_community_host', '{"ch_paid":"a","ch_members":"a","eo_freq":"a","next":"a","dec":"a"}');
  PERFORM pg_temp.step('book-a-call-website', v_k, 'city', jsonb_build_object('city', v_lagos));
  PERFORM pg_temp.chk('S-6 community_host grades', (SELECT i.icp FROM public.crm_record_icps i WHERE i.record_id = pg_temp.rec('form_submissions', v_s) AND i.is_main), 'community_host');
  v_k := gen_random_uuid();
  v_s := pg_temp.about('book-a-call-website', v_k, 'brand@m60.example.org', 'Brand Partner');
  r := pg_temp.step('book-a-call-website', v_k, 'what_you_run', '{"icp":"partner"}');
  PERFORM pg_temp.chk('S-6 a partner goes to the partner_org questions', r->'next_step'->>'id', 'q_partner_org');
  PERFORM pg_temp.step('book-a-call-website', v_k, 'q_partner_org', '{"po_bring":"a","po_sign":"a","next":"a","dec":"a","eo_freq":"a"}');
  PERFORM pg_temp.step('book-a-call-website', v_k, 'city', jsonb_build_object('city', v_lagos));
  PERFORM pg_temp.chk('S-6 partner_org grades', (SELECT i.icp FROM public.crm_record_icps i WHERE i.record_id = pg_temp.rec('form_submissions', v_s) AND i.is_main), 'partner_org');
  PERFORM pg_temp.chk('S-6 commit check passes', pg_temp.made_graded_now(), 'ok');
  PERFORM pg_temp.d0('S-6');

  -- S-7 tools -------------------------------------------------------------------------------------------------------
  SELECT count(*) INTO v_cards FROM public.crm_records;
  INSERT INTO public.tool_leads (tool, input, report, status, lane) VALUES ('events', '{"name":"Lantern Room","city":"Lagos","capacity":400,"ticket_price":5000}', '{"ok":true}', 'report_ready', 'web') RETURNING id INTO v_t;
  UPDATE public.tool_leads SET email = 'lantern@m60.example.org', status = 'gated_email', report_token = repeat('b', 32) WHERE id = v_t;
  PERFORM pg_temp.chk('S-7 an email without About: needs grading, no card', pg_temp.state('tool_leads', v_t) || '|' || ((SELECT count(*) FROM public.crm_records) - v_cards)::text, 'needs_grading|0');
  r := public.tool_about_questions(v_t, NULL);
  PERFORM pg_temp.chk('S-7 the About step pre-fills ICP, size and city', concat_ws('|', r->>'icp', r->'prefill'->>'eo_size', (r->>'city' = v_lagos::text)::text), 'event_organizer|a|true');
  PERFORM pg_temp.chk('S-7 an incomplete About is refused', split_part(pg_temp.st(format('SELECT public.tool_about_save(%L, %L)', v_t, '{"icp":"event_organizer","answers":{"eo_freq":"a"},"region_id":"' || v_lagos || '"}')), ' ', 2), 'about_incomplete');
  PERFORM public.tool_about_save(v_t, jsonb_build_object('icp', 'event_organizer', 'answers', '{"eo_freq":"b","eo_tool":"a","next":"a","dec":"b"}'::jsonb, 'region_id', v_lagos));
  PERFORM pg_temp.chk('S-7 complete: one graded Hosts card', (SELECT concat_ws('|', l.state, c.source, i.icp, (x.grade IS NOT NULL)::text, d.action)
     FROM public.card_links l JOIN public.crm_records c ON c.id = l.record_id JOIN public.crm_record_icps i ON i.record_id = c.id AND i.is_main
     JOIN public.crm_record_pipelines x ON x.record_id = c.id AND x.pipeline = 'hosts' JOIN public.tool_report_cards d ON d.tool_lead_id = l.source_id
    WHERE l.source_table = 'tool_leads' AND l.source_id = v_t), 'on_card|free_tool|event_organizer|true|made');
  INSERT INTO public.tool_leads (tool, input, report, status, lane) VALUES ('experiences', '{"name":"Clay Class","city":"Houston","events_per_month":10,"current_price":40,"currency":"USD"}', '{"ok":true}', 'report_ready', 'web') RETURNING id INTO v_t2;
  r := public.tool_about_questions(v_t2, NULL);
  PERFORM pg_temp.chk('S-7 pricing pre-fills experience_host, sessions and price', concat_ws('|', r->>'icp', r->'prefill'->>'ex_sessions', r->'prefill'->>'ex_price'), 'experience_host|b|b');
  v_c := pg_temp.card('hosts', 'Seyi Existing', 'seyi@m60.example.org');
  v_txt := (SELECT stage FROM public.crm_record_pipelines WHERE record_id = v_c AND pipeline = 'hosts');
  INSERT INTO public.tool_leads (tool, input, report, status, lane, email) VALUES ('venues', '{"name":"Seyi Bar","city":"Lagos"}', '{"ok":true}', 'gated_email', 'web', 'seyi@m60.example.org') RETURNING id INTO v_t2;
  PERFORM pg_temp.chk('S-7 an existing card is matched and untouched', concat_ws('|', pg_temp.state('tool_leads', v_t2), (pg_temp.rec('tool_leads', v_t2) = v_c)::text,
    ((SELECT stage FROM public.crm_record_pipelines WHERE record_id = v_c AND pipeline = 'hosts') = v_txt)::text, ((SELECT grade FROM public.crm_record_pipelines WHERE record_id = v_c AND pipeline = 'hosts') IS NULL)::text), 'on_card|true|true|true');
  SELECT count(*) INTO v_cards FROM public.crm_records;
  INSERT INTO public.tool_leads (tool, input, report, status, lane, email) VALUES ('events', '{"name":"Lantern Room","city":"Lagos","capacity":400}', '{"ok":true}', 'gated_email', 'web', 'lantern@m60.example.org') RETURNING id INTO v_t2;
  PERFORM pg_temp.chk('S-7 a repeat report makes no second card', ((SELECT count(*) FROM public.crm_records) - v_cards)::text || '|' || pg_temp.state('tool_leads', v_t2), '0|on_card');
  -- G-3 (an older page sends only the email): even with every answer graded, the tool's own path makes no card until
  -- About is saved; saving About makes it.
  SELECT count(*) INTO v_cards FROM public.crm_records;
  INSERT INTO public.tool_leads (tool, input, report, status, lane, email) VALUES ('events', '{"name":"Old Page Hall","city":"Lagos"}', '{"ok":true}', 'gated_email', 'web', 'oldpage@m60.example.org') RETURNING id INTO v_t2;
  PERFORM pg_temp.as_user(v_admin);
  PERFORM public.flows_response_grade('tool_leads', v_t2, 'event_organizer', '{"eo_size":"a","eo_freq":"b","eo_tool":"a","next":"a","dec":"b"}'::jsonb, v_lagos);
  PERFORM pg_temp.as_user(NULL);
  UPDATE public.tool_leads SET input = input || '{"capacity":300}'::jsonb WHERE id = v_t2;   -- the trigger runs the tool's path again
  PERFORM pg_temp.chk('S-7 G-3 no About: graded or not, the tool makes no card (About is missing)', concat_ws('|', pg_temp.state('tool_leads', v_t2),
    ((SELECT count(*) FROM public.crm_records) - v_cards)::text, (SELECT ('about' = ANY (missing))::text FROM public.card_links WHERE source_table = 'tool_leads' AND source_id = v_t2)), 'needs_grading|0|true');
  PERFORM public.tool_about_save(v_t2, jsonb_build_object('icp', 'event_organizer', 'answers', '{"eo_size":"a","eo_freq":"b","eo_tool":"a","next":"a","dec":"b"}'::jsonb, 'region_id', v_lagos));
  PERFORM pg_temp.chk('S-7 G-3 About saved: the card is made, graded', concat_ws('|', pg_temp.state('tool_leads', v_t2), ((SELECT count(*) FROM public.crm_records) - v_cards)::text), 'on_card|1');
  PERFORM pg_temp.chk('S-7 commit check passes', pg_temp.made_graded_now(), 'ok');
  PERFORM pg_temp.d0('S-7');

  -- S-8 doors that never make cards ----------------------------------------------------------------------------------
  SELECT count(*) INTO v_cards FROM public.crm_records;
  INSERT INTO public.book_call_leads (booking_key, audience, name, email, icp, call_at) VALUES ('m60-bk-1', 'host', 'Booker One', 'booker@m60.example.org', 'events', now() + interval '1 day') RETURNING id INTO v_b;
  INSERT INTO public.explorer_app_leads (name, email, city, interest, platform, source) VALUES ('Explorer One', 'explorer@m60.example.org', 'Lagos', ARRAY['events'], 'ios', 'explorer_marketing') RETURNING id INTO v_e;
  INSERT INTO public.form_sessions (form_id, form_version_id, session_key, answers, name, email, page_path, save_count, status, field_count, answered_count)
  VALUES ((SELECT id FROM public.forms WHERE key = 'book-a-call-website'), (SELECT live_version_id FROM public.forms WHERE key = 'book-a-call-website'),
          gen_random_uuid(), '{}'::jsonb, 'Session One', 'session@m60.example.org', '/schedule', 1, 'open', 4, 1) RETURNING id INTO v_s;
  PERFORM pg_temp.chk('S-8 a booking, a sign-up and a session make no card', concat_ws('|', pg_temp.state('book_call_leads', v_b), pg_temp.state('explorer_app_leads', v_e),
    pg_temp.state('form_sessions', v_s), ((SELECT count(*) FROM public.crm_records) - v_cards)::text), 'response_only|response_only|response_only|0');
  PERFORM public.forms_session_make_card(v_s);
  PERFORM pg_temp.chk('S-8 the session link step makes none either', ((SELECT count(*) FROM public.crm_records) - v_cards)::text, '0');
  -- The booking's line (#4339) is in its response's detail, as the retired Leads drawer showed it.
  PERFORM pg_temp.as_user(v_admin);
  PERFORM pg_temp.chk('S-8 a booking opens with its call and status',
    (SELECT concat_ws('|', (d->'booking'->>'call_at' IS NOT NULL)::text, d->'booking'->>'status') FROM public.flows_response_detail(v_b, 'book_call_leads') d), 'true|booked');
  PERFORM pg_temp.chk('S-8 its own "what do you run" pre-fills the ICP (booking door)',
    (SELECT d->'grading'->>'icp' FROM public.flows_response_detail(v_b, 'book_call_leads') d), 'event_organizer');
  PERFORM pg_temp.as_user(NULL);
  v_c := pg_temp.card('creators', 'Chi Creator', 'chi@m60.example.org');
  v_k := gen_random_uuid();
  v_s := pg_temp.about('creators-call', v_k, 'chi@m60.example.org', 'Chi Creator');
  v_s2 := pg_temp.about('creators-call', gen_random_uuid(), 'newcreator@m60.example.org', 'New Creator');
  PERFORM pg_temp.chk('S-8 creators-call links an existing Creators card and makes none (C-1)', concat_ws('|', pg_temp.state('form_submissions', v_s),
    (pg_temp.rec('form_submissions', v_s) = v_c)::text, pg_temp.state('form_submissions', v_s2), ((SELECT count(*) FROM public.crm_records) - v_cards)::text), 'on_card|true|response_only|1');
  PERFORM pg_temp.chk('S-8 Cards settings after the data step', (SELECT string_agg(f.key || '=' || public.card_flow_card(public.flows_live_version(f.id)), ',' ORDER BY f.key)
     FROM public.forms f WHERE f.key IN ('book-a-call-website','creators-call','locals-call')), 'book-a-call-website=hosts,creators-call=none,locals-call=none');
  PERFORM pg_temp.chk('S-8 a definition with a bad Cards value is refused', split_part(pg_temp.st(format(
    'INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by, publish_reason) VALUES (%L, 99, %L, repeat(''a'', 64), %L, ''t'')',
    v_form, jsonb_set((SELECT definition FROM public.form_versions WHERE id = v_ver), '{steps,0,card}', '"maybe"'), v_admin)), ' ', 2), 'publish_check_failed');
  PERFORM pg_temp.d0('S-8');

  -- S-9 the Programme -----------------------------------------------------------------------------------------------
  SELECT count(*) INTO v_cards FROM public.crm_records;
  INSERT INTO public.creator_profiles (creator_account_id, display_name, home_city_id) VALUES (v_cr1, 'Ada Creates', v_lagos);
  PERFORM pg_temp.chk('S-9 a join with grading missing: needs grading, no card', pg_temp.state('creator_profiles', v_cr1) || '|' || ((SELECT count(*) FROM public.crm_records) - v_cards)::text, 'needs_grading|0');
  -- G-5: the profile pre-fills only what it states. With no package there is nothing to pre-fill; a package with a
  -- 5-day turnaround pre-fills Turnaround (4 to 7 days, from the profile); the rest stays for a person.
  PERFORM pg_temp.chk('S-9 G-5 no package: nothing pre-filled, every answer missing',
    (SELECT concat_ws('|', g->>'icp', COALESCE(g->'answers'->>'ug_turn', '-'), jsonb_array_length(g->'missing')::text) FROM public.lead_grade_check('creator_profiles', v_cr1) g), 'ugc_one_off|-|5');
  INSERT INTO public.creator_packages (creator_account_id, format_key, platforms, price_minor, currency, turnaround_days)
  VALUES (v_cr1, 'first_timer_reaction', ARRAY['instagram'], 5000000, 'NGN', 5), (v_cr1, 'night_out_30', ARRAY['tiktok'], 6000000, 'NGN', 9);
  PERFORM pg_temp.chk('S-9 G-5 the quickest active package pre-fills Turnaround from the profile; the rest stays to grade',
    (SELECT concat_ws('|', g->'answers'->>'ug_turn', g->'from'->>'ug_turn', (g->'missing')::text, (g->>'region_id' = v_lagos::text)::text) FROM public.lead_grade_check('creator_profiles', v_cr1) g),
    'b|profile|["ug_port", "cr_fit", "cr_avail", "cr_rate"]|true');
  PERFORM pg_temp.as_user(v_admin);
  PERFORM pg_temp.chk('S-9 listed under New in the programme', (SELECT count(*)::text FROM jsonb_array_elements(public.creator_program_unlinked()) e WHERE (e->>'creator_id')::uuid = v_cr1), '1');
  PERFORM public.flows_response_grade('creator_profiles', v_cr1, 'ugc_one_off', '{"ug_port":"a","ug_turn":"a","cr_fit":"a","cr_avail":"a","cr_rate":"a"}'::jsonb, v_lagos);
  PERFORM pg_temp.chk('S-9 grading saved makes no card', ((SELECT count(*) FROM public.crm_records) - v_cards)::text, '0');
  r := public.flows_response_make_card('creator_profiles', v_cr1, gen_random_uuid());
  PERFORM pg_temp.as_user(NULL);
  PERFORM pg_temp.chk('S-9 the link says the card was made from this response', (SELECT matched_on FROM public.card_links WHERE source_table = 'creator_profiles' AND source_id = v_cr1), 'made');
  PERFORM pg_temp.chk('S-9 Make the card: a graded Creators card, source creator_program, mirrored', (SELECT concat_ws('|', c.pipeline, c.source, i.icp, (x.grade IS NOT NULL)::text, (m.record_id = c.id)::text)
     FROM public.crm_records c JOIN public.crm_record_icps i ON i.record_id = c.id AND i.is_main JOIN public.crm_record_pipelines x ON x.record_id = c.id AND x.pipeline = 'creators'
     JOIN public.creator_program_cards m ON m.creator_account_id = v_cr1 WHERE c.id = (r->>'record_id')::uuid), 'creators|creator_program|ugc_one_off|true|true');
  v_c := pg_temp.card('creators', 'Bola On A Card', 'bola-creator@m60.example.org');
  SELECT count(*) INTO v_cards FROM public.crm_records;
  INSERT INTO public.creator_profiles (creator_account_id, display_name, home_city_id) VALUES (v_cr2, 'Bola Shoots', v_lagos);
  PERFORM pg_temp.chk('S-9 a member already on a Creators card is linked only', concat_ws('|', pg_temp.state('creator_profiles', v_cr2), (pg_temp.rec('creator_profiles', v_cr2) = v_c)::text,
    ((SELECT count(*) FROM public.crm_records) - v_cards)::text, (SELECT (record_id = v_c)::text FROM public.creator_program_cards WHERE creator_account_id = v_cr2)), 'on_card|true|0|true');
  PERFORM pg_temp.chk('S-9 commit check passes', pg_temp.made_graded_now(), 'ok');
  PERFORM pg_temp.d0('S-9');

  -- S-10 ONE-WRITER ---------------------------------------------------------------------------------------------------
  PERFORM pg_temp.chk('S-10 a direct response link write is refused', split_part(pg_temp.st(format('UPDATE public.form_submissions SET crm_record_id = NULL WHERE id = %L', v_s)), ' ', 2), 'card_link_writer_only');
  PERFORM pg_temp.chk('S-10 a direct lead link write is refused', split_part(pg_temp.st('UPDATE public.leads SET crm_record_id = NULL, crm_pipeline = NULL WHERE crm_record_id IS NOT NULL'), ' ', 2), 'card_link_writer_only');
  PERFORM pg_temp.chk('S-10 a direct Programme mirror write is refused', split_part(pg_temp.st(format('DELETE FROM public.creator_program_cards WHERE creator_account_id = %L', v_cr2)), ' ', 2), 'card_link_writer_only');
  PERFORM pg_temp.chk('S-10 only card_link_write turns the writer switch on', (SELECT string_agg(p.proname, ',' ORDER BY p.proname) FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.prosrc LIKE '%set_config(''mingla.card_link_writer''%'), 'card_link_write');
  PERFORM pg_temp.d0('S-10');

  -- S-11 catch-up -----------------------------------------------------------------------------------------------------
  UPDATE public.ops_settings SET value = value || '{"on": false}'::jsonb WHERE key = 'card_links_recheck';
  v_c := pg_temp.card('hosts', 'Old Lead Card', 'oldlead@m60.example.org');
  INSERT INTO public.explorer_app_leads (name, email, city, interest, platform, source, created_at)
  VALUES ('Old Lead', 'oldlead@m60.example.org', 'Lagos', ARRAY['events'], 'ios', 'explorer_marketing', now() - interval '30 days') RETURNING id INTO v_e;
  INSERT INTO public.explorer_app_leads (name, email, city, interest, platform, source, created_at)
  VALUES ('Old Nobody', 'oldnobody@m60.example.org', 'Lagos', ARRAY['events'], 'ios', 'explorer_marketing', now() - interval '30 days') RETURNING id INTO v_e2;
  INSERT INTO public.form_submissions (form_id, form_version_id, lead_label, idempotency_key, email, name, answers, page_path, placement, ads_allowed, created_at)
  VALUES ((SELECT id FROM public.forms WHERE key = 'book-a-call-website'), (SELECT live_version_id FROM public.forms WHERE key = 'book-a-call-website'), 'host',
          gen_random_uuid(), 'oldsub@m60.example.org', 'Old Sub', '{}'::jsonb, '/schedule', 'form_page', false, now() - interval '30 days') RETURNING id INTO v_s;
  UPDATE public.ops_settings SET value = value || jsonb_build_object('on', true, 'since', now() - interval '1 day') WHERE key = 'card_links_recheck';
  SELECT count(*) INTO v_n FROM public.card_links;
  SELECT count(*) INTO v_cards FROM public.crm_records;
  r := public.card_links_catch_up(500, true);
  PERFORM pg_temp.chk('S-11 a dry run writes nothing', ((SELECT count(*) FROM public.card_links) - v_n)::text || '|' || (r->>'dry_run'), '0|true');
  PERFORM pg_temp.chk('S-11 the dry run counts the link to come', ((r->>'newly_linked')::integer >= 1)::text, 'true');
  r := public.card_links_catch_up(500, false);
  PERFORM pg_temp.chk('S-11 the real run links the old sign-up to the existing card', pg_temp.state('explorer_app_leads', v_e) || '|' || (pg_temp.rec('explorer_app_leads', v_e) = v_c)::text, 'on_card|true');
  PERFORM pg_temp.chk('S-11 pre-cutover rows that match nothing: response only, never needs grading', concat_ws('|', pg_temp.state('explorer_app_leads', v_e2), pg_temp.state('form_submissions', v_s),
    (SELECT pre_cutover::text FROM public.card_links WHERE source_table = 'form_submissions' AND source_id = v_s)), 'response_only|response_only|true');
  PERFORM pg_temp.chk('S-11 the catch-up never makes a card', ((SELECT count(*) FROM public.crm_records) - v_cards)::text, '0');
  PERFORM pg_temp.chk('S-11 the run is logged', (SELECT count(*)::text FROM public.crm_4847_move_items i WHERE i.run_id = (r->>'run_id')::uuid AND i.action = 'link_set' AND i.source_id = v_e), '1');
  PERFORM pg_temp.chk('S-11 nothing remains', r->>'remaining', '0');
  r := public.card_links_catch_up(500, false);
  PERFORM pg_temp.chk('S-11 a second run links none', r->>'newly_linked', '0');
  PERFORM pg_temp.chk('S-11 the by-hand link is untouched', (SELECT concat_ws('|', state, by_hand::text) FROM public.card_links WHERE source_table = 'form_submissions'
     AND source_id = (SELECT id FROM public.form_submissions WHERE email = 'kemi@m60.example.org' LIMIT 1)), 'on_card|true');
  PERFORM pg_temp.d0('S-11');

  -- S-12 kill switch --------------------------------------------------------------------------------------------------
  v_k := gen_random_uuid();
  v_s := pg_temp.about('book-a-call-website', v_k, 'switch@m60.example.org', 'Switch Person');
  UPDATE public.ops_settings SET value = value || '{"on": false}'::jsonb WHERE key = 'card_links_recheck';
  v_c := pg_temp.card('hosts', 'Switch Card', 'switch@m60.example.org');
  PERFORM pg_temp.chk('S-12 switch off: the recheck stops, drift shows it', pg_temp.state('form_submissions', v_s) || '|' || ((public.card_links_drift(5)->>'count')::integer > 0)::text, 'needs_grading|true');
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('48476000-0000-4000-a000-000000000005', 'cee-creator@m60.example.org', now());
  INSERT INTO public.creator_profiles (creator_account_id, display_name, home_city_id) VALUES ('48476000-0000-4000-a000-000000000005', 'Cee Films', v_lagos);
  PERFORM pg_temp.chk('S-12 the Programme trigger still runs', pg_temp.state('creator_profiles', '48476000-0000-4000-a000-000000000005'), 'needs_grading');
  UPDATE public.ops_settings SET value = value || '{"on": true}'::jsonb WHERE key = 'card_links_recheck';
  PERFORM public.card_links_catch_up(500, false);
  PERFORM pg_temp.chk('S-12 switch on and the catch-up: linked', pg_temp.state('form_submissions', v_s), 'on_card');
  PERFORM pg_temp.d0('S-12');

  -- S-13 beta retired -------------------------------------------------------------------------------------------------
  PERFORM pg_temp.chk('S-13 the retired functions are gone', concat_ws('|', to_regprocedure('public.crm_beta_lead_to_host(uuid)'), to_regprocedure('public.crm_beta_leads_list()'),
    to_regprocedure('public.admin_beta_leads_list()'), to_regprocedure('public.crm_4847_match_leads(boolean)'), to_regprocedure('public.crm_demo_create_record(uuid)'),
    to_regprocedure('public.admin_form_session_link_record(uuid,uuid)')), '');
  PERFORM pg_temp.chk('S-13 the history table stays', (to_regclass('public.beta_access_leads') IS NOT NULL)::text, 'true');
  PERFORM pg_temp.chk('S-13 a Work plan step cannot name the retired tool', (public.ops_plan_tools() @> ARRAY['list_beta_leads'])::text || '|' || (public.ops_plan_tools() @> ARRAY['team_summary','person'])::text, 'false|true');
  PERFORM pg_temp.as_user(v_admin);
  PERFORM pg_temp.chk('S-13 Home and Team carry no beta key', concat_ws('|', (public.crm_home_summary(NULL) ? 'beta_leads_new')::text, (public.crm_team_summary(NULL) ? 'beta_leads_new')::text,
    ((public.crm_team_pulse(now() - interval '7 days', now())->'now') ? 'beta_leads')::text), 'false|false|false');
  PERFORM pg_temp.as_user(NULL);
  PERFORM pg_temp.chk('S-13 the connector no longer lists beta leads', (position('list_beta_leads' IN pg_get_functiondef('public.team_agent_call(text,text,jsonb,text)'::regprocedure)) = 0)::text, 'true');

  -- S-14 grants -------------------------------------------------------------------------------------------------------
  PERFORM pg_temp.chk('S-14 the table is closed', concat_ws('|', has_table_privilege('anon', 'public.card_links', 'SELECT')::text, has_table_privilege('authenticated', 'public.card_links', 'SELECT')::text,
    has_table_privilege('authenticated', 'public.creator_program_cards', 'SELECT')::text), 'false|false|false');
  PERFORM pg_temp.chk('S-14 the maker, writer, resolver and grader are service role only', concat_ws('|',
    has_function_privilege('authenticated', 'public.card_make_graded(text,uuid,text,text,boolean,uuid)', 'EXECUTE')::text,
    has_function_privilege('authenticated', 'public.card_link_write(text,uuid,jsonb,boolean,text,text)', 'EXECUTE')::text,
    has_function_privilege('anon', 'public.card_link_resolve(text,uuid,uuid)', 'EXECUTE')::text,
    has_function_privilege('authenticated', 'public.lead_grade_check(text,uuid)', 'EXECUTE')::text,
    has_function_privilege('anon', 'public.card_links_catch_up(integer,boolean)', 'EXECUTE')::text,
    has_function_privilege('authenticated', 'public.tool_about_save(uuid,jsonb)', 'EXECUTE')::text), 'false|false|false|false|false|false');
  PERFORM pg_temp.as_user(v_none);
  PERFORM pg_temp.chk('S-14 the response RPCs refuse without the area', concat_ws('|',
    split_part(pg_temp.st(format('SELECT public.flows_response_make_card(''form_submissions'', %L, NULL)', v_s)), ' ', 1),
    split_part(pg_temp.st(format('SELECT public.flows_response_grade(''form_submissions'', %L, NULL, ''{}'', NULL)', v_s)), ' ', 1),
    split_part(pg_temp.st('SELECT public.flows_responses_list()'), ' ', 1),
    split_part(pg_temp.st('SELECT public.creator_program_unlinked()'), ' ', 1)), '42501|42501|42501|42501');
  PERFORM pg_temp.as_user(NULL);

  -- S-15 the one lead list --------------------------------------------------------------------------------------------
  PERFORM pg_temp.as_user(v_admin);
  r := public.flows_responses_list('{}'::jsonb, 200, 0);
  PERFORM pg_temp.chk('S-15 each source is labelled', (SELECT string_agg(DISTINCT e->>'source_label', ',' ORDER BY e->>'source_label') FROM jsonb_array_elements(r->'rows') e
     WHERE e->>'source' IN ('tool_leads','explorer_app_leads','book_call_leads','creator_profiles')), 'Book a call,Creator Programme,Explorer app sign-ups,Free tools');
  PERFORM pg_temp.chk('S-15 needs_grading counts only needs_grading', (r->'counts'->>'needs_grading')::integer::text,
    (SELECT count(*)::text FROM jsonb_array_elements(r->'rows') e WHERE e->>'card_state' = 'needs_grading'));
  r := public.flows_responses_list('{"status":"no_card","source":"free_tools"}'::jsonb, 200, 0);
  PERFORM pg_temp.chk('S-15 the old No card filter reads Needs grading; Source filters', (SELECT count(*) FILTER (WHERE e->>'source' <> 'tool_leads' OR e->>'card_state' <> 'needs_grading')::text FROM jsonb_array_elements(r->'rows') e), '0');
  r := public.flows_response_detail(v_t, 'tool_leads');
  PERFORM pg_temp.chk('S-15 a door response opens with its card', concat_ws('|', r->>'source_label', r->>'card_state', (r->'card'->>'id' IS NOT NULL)::text), 'Free tools|on_card|true');
  PERFORM pg_temp.as_user(NULL);
  PERFORM pg_temp.chk('S-15 commit check passes', pg_temp.made_graded_now(), 'ok');
  PERFORM pg_temp.d0('S-15');

  -- S-16 one city list (Seth, 19 Dec): every city a lead is graded from is the pipeline's own region list.
  INSERT INTO public.seeding_cities (google_place_id, name, country, country_code, center_lat, center_lng, bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng, is_live_for_consumers)
  VALUES ('m60-london', 'London', 'United Kingdom', 'GB', 51.5, -0.1, 51.4, -0.2, 51.6, 0.0, true),
         ('m60-uyo', 'Uyo', 'Nigeria', 'NG', 5.0, 7.9, 4.9, 7.8, 5.1, 8.0, false);
  -- The City step reads the list live (answers_from regions), so cities added after publishing are offered at once.
  PERFORM pg_temp.as_user(v_admin);
  PERFORM pg_temp.chk('S-16 crm_config regions are the one list', (public.crm_config()->'regions' = public.crm_region_choices())::text, 'true');
  PERFORM pg_temp.chk('S-16 the City step offers exactly the regions, in their order, then Somewhere else',
    (SELECT jsonb_agg(a->>'key' ORDER BY o) FROM public.form_versions v, public.forms f,
            jsonb_array_elements(public.flows_public_definition(v.definition, f.audience)->'steps') st,
            jsonb_array_elements(st->'questions'->0->'answers') WITH ORDINALITY t(a, o)
      WHERE f.key = 'book-a-call-website' AND v.id = public.flows_live_version(f.id) AND st->>'id' = 'city')::text,
    ((SELECT jsonb_agg(rr->>'id' ORDER BY o) FROM jsonb_array_elements(public.crm_config()->'regions') WITH ORDINALITY t(rr, o)) || '["elsewhere"]'::jsonb)::text);
  v_k := gen_random_uuid();
  v_s := pg_temp.about('book-a-call-website', v_k, 'amara@m60.example.org', 'Amara London');
  PERFORM pg_temp.chk('S-16 the Grade block offers exactly the regions, in their order',
    (SELECT jsonb_agg(c->>'id' ORDER BY o) FROM jsonb_array_elements(public.flows_response_detail(v_s, 'form_submissions')->'grading'->'city'->'choices') WITH ORDINALITY t(c, o))::text,
    (SELECT jsonb_agg(rr->>'id' ORDER BY o) FROM jsonb_array_elements(public.crm_config()->'regions') WITH ORDINALITY t(rr, o))::text);
  PERFORM pg_temp.as_user(NULL);
  PERFORM pg_temp.step('book-a-call-website', v_k, 'what_you_run', '{"icp":"events"}');
  PERFORM pg_temp.step('book-a-call-website', v_k, 'q_event_organizer', v_eo);
  PERFORM pg_temp.step('book-a-call-website', v_k, 'city', jsonb_build_object('city', (SELECT id FROM public.seeding_cities WHERE google_place_id = 'm60-london')));
  PERFORM pg_temp.chk('S-16 a London lead with every answer is a graded card in London',
    (SELECT concat_ws('|', l.state, (c.region_id = (SELECT id FROM public.seeding_cities WHERE google_place_id = 'm60-london'))::text, (x.grade IS NOT NULL)::text)
       FROM public.card_links l JOIN public.crm_records c ON c.id = l.record_id JOIN public.crm_record_pipelines x ON x.record_id = c.id AND x.pipeline = 'hosts'
      WHERE l.source_table = 'form_submissions' AND l.source_id = v_s), 'on_card|true|true');
  PERFORM pg_temp.as_user(v_admin);
  PERFORM pg_temp.chk('S-16 its City answer reads as the city, from the list', (SELECT l->>'answer' FROM jsonb_array_elements(public.flows_response_detail(v_s, 'form_submissions')->'answer_lines') l
     WHERE l->>'question' = 'City'), 'London, United Kingdom');
  PERFORM pg_temp.as_user(NULL);
  v_k := gen_random_uuid();
  v_s := pg_temp.about('book-a-call-website', v_k, 'ime@m60.example.org', 'Ime Uyo');
  PERFORM pg_temp.step('book-a-call-website', v_k, 'what_you_run', '{"icp":"events"}');
  PERFORM pg_temp.step('book-a-call-website', v_k, 'q_event_organizer', v_eo);
  PERFORM pg_temp.step('book-a-call-website', v_k, 'city', jsonb_build_object('city', (SELECT id FROM public.seeding_cities WHERE google_place_id = 'm60-uyo')));
  PERFORM pg_temp.chk('S-16 a lead in a draft city (Uyo) grades too',
    (SELECT concat_ws('|', l.state, (c.region_id = (SELECT id FROM public.seeding_cities WHERE google_place_id = 'm60-uyo'))::text)
       FROM public.card_links l JOIN public.crm_records c ON c.id = l.record_id WHERE l.source_table = 'form_submissions' AND l.source_id = v_s), 'on_card|true');
  PERFORM pg_temp.chk('S-16 no city list filters by country', (SELECT count(*)::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname IN ('flows_region_answers','lead_grading_json','tool_about_questions','crm_region_choices','crm_region_city_choices')
       AND strpos(p.prosrc, 'country_code IN (''NG''') > 0), '0');
  PERFORM pg_temp.d0('S-16');
END
$t$;

DO $r$
DECLARE v_fail integer; v_all integer; v_lines text;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO v_fail, v_all FROM m60_results;
  IF v_fail > 0 THEN
    SELECT string_agg(format('FAIL %s: %s', label, detail), E'\n' ORDER BY seq) INTO v_lines FROM m60_results WHERE NOT ok;
    RAISE EXCEPTION E'ISSUE-4847 M60: % of % checks failed\n%', v_fail, v_all, v_lines;
  END IF;
  RAISE WARNING 'ISSUE-4847 M60: % of % checks passed', v_all, v_all;
END
$r$;

ROLLBACK;
