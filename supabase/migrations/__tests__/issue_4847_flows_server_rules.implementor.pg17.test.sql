-- MINGLA-INVARIANT: I-4847-FLOW-MATCH-IDENTIFIER-FIRST | issue #4847 | a flow response matches a card by email or phone in its pipeline, then the other pipeline (a pipeline row, never a second card), before it makes one; a name alone never matches.
-- MINGLA-INVARIANT: I-4847-FLOW-NO-SCORE-TO-VISITOR | issue #4847 | flows_step never returns a grade, a score or a question set result.
-- MINGLA-INVARIANT: I-4847-LINKED-HISTORY-NOT-A-TRY | issue #4847 | linking a booking or a past call to a card never adds a call try and never auto-parks; a live call still counts.
-- MINGLA-INVARIANT: I-4847-FLOW-HAND-GRADE-KEPT | issue #4847 | a flow answer never overwrites a call or panel answer, and a grade set by hand is kept with a "re-scored" History note.
-- issue #4847 M52 (20290219104847_issue_4847_m52_flows_server_rules.sql), Flows build stage S2. Run after the full chain on PostgreSQL 17.
--
--   R-1  Route on the server: first match wins, Otherwise last; grade, answer, city, country, card stage, contact rule, entry point; no grade only reaches Otherwise
--   Q-1  Q1: About you needs an audience; a Booking calendar must be the flow's audience; a card-stage condition needs a live stage; a published flow cannot lose its audience
--   S-1  About you: the response (entry point, source_detail, path, step reached), a lead with source flow, a card at New lead owned by the flow's rule with the entry point as its source
--   S-2  no grade or score ever leaves flows_step
--   S-3  graded answers: A goes to the booking, saved on the card with source form; a skipped question has no grade and reaches Otherwise
--   S-4  the same person within 24 hours continues the same response; a test person gets no card
--   S-5  the hand-off: a token and the ending; the outreach link's first use is stamped
--   C-1  match by phone (same pipeline): no second card, the owner kept; C-2 the other pipeline adds a pipeline row; C-3 a name clash is a new card
--   C-4  Lost comes back to New lead with a follow up; C-5 parked is unparked with a follow up; C-6 Live gets a note only; C-7 Do not contact: a note, no alert, no run
--   G-1  a call answer is never overwritten; G-2 a hand grade is kept ("Re-scored"); G-3 came back as A, once per response; G-4 no C park at Demo booked
--   B-1  a flow booking links the host card (link_source flow) and moves it to Demo booked with its old stage kept; B-2 at Demo held: linked, no move;
--        B-3 no card: not linked; B-4 linking a booking is not a call try
--   H-1  linking six past no-answer calls adds no try and does not park; H-2 a live no-answer call still counts
--   U-1  a response stopped after About you gets one follow up; U-2 the session sweep never makes a second card for a flow; U-3 anonymous runs older than 30 days go
--   L-1  Leads count flow; History's Flows filter; admin_form_archive refuses a flow; duplicate copies a flow; the card json carries contact_rule
--   Q1   an automated re-score (connector) keeps a hand grade with a Re-scored note; a person's call answer changes it
--   Q2   a flow's first grade C parks a new card by the C rule; never at Demo booked
--   Q5   follow-up titles read "Follow up: stopped at step N of <flow>"
--   SOC  a flow booking keeps the booker's social as a card identifier
--   A-1  gbraid counts as a click for the ad subject; a grade made before the Lead's ad context is queued for HostQualifiedLead afterwards
--   BN-1 final test P2-5: the business name typed in About you shows on the host card it makes; a name already on a
--        matched card is never overwritten (fails on revert: drop the business_name fill in flows_card_for_response)
--   Q5 (retest P3) the unfinished sweep's History note says "at step N", never the step id
--   BN-2 retest P0-R1: two people with the same name and the same business but different emails both get a card
--        (no name match), the second card says why its business was not filled in, and a booking made inside the
--        second response links to that card (fails on revert: restore the unguarded business_name UPDATE)
--   BN-3 retest 2 P3-5: a card already titled "Name (their email)" that does not hold that email is never attached by
--        name: the response makes its own card holding its email, and the other card gains nothing (fails on revert:
--        restore the retry's ELSE branch taking any duplicate's existing card)
--   HW-1 retest 2 sweep: History says how they came in words ("(Meta ad)"), never the entry point's key ("(ad)")
--   TW-1..TW-7 final gate 3 P2-F4-4: same-name people each get a card titled by their real name (no phone, no mark; a
--        hidden twin mark in the key), returns land on their own card, the pair shows as a possible duplicate, every
--        reader shows the name only, and the name rule is unchanged for everyone else (fails on revert: restore the
--        bracketed and marked retry in flows_card_for_response)
--   US-1..US-4 final gate 3 follow-up, rewritten for M60: the unfinished-form sweep links only, so a name clash never
--        lands on the namesake's card and makes no card; only the sweep's system channel may ask for a twin
--
-- FAILS-ON-REVERT: on the chain without M52 the suite fails at once (flows_step missing). Proven by deleting single fix
-- lines (see the S2 report on #4847): the identifier-first match (C-1, C-3), the history gate on the call triggers (H-1),
-- the hand-grade switch in crm_4847_regrade (G-2), the Demo-booked park guard (G-4), the automated-source switch in
-- crm_4847_answers_save_core (Q1), the first-C park (Q2), the step title (Q5), the social identifier (SOC).
BEGIN;
SET LOCAL client_min_messages = warning;
-- #4847 S6 (M56): flows run only while Flows is switched on; this suite tests the flow runtime, so it switches it on
-- inside its own transaction (rolled back). On a chain without M56 the row does not exist and nothing changes.
UPDATE public.ops_settings SET value = '{"on": true}'::jsonb WHERE key = 'flows_runtime_on';

CREATE TEMP TABLE m52_results (seq serial, label text, ok boolean, detail text);
GRANT ALL ON m52_results TO PUBLIC;
GRANT ALL ON SEQUENCE m52_results_seq_seq TO PUBLIC;
CREATE FUNCTION pg_temp.chk(p_label text, p_got text, p_want text) RETURNS void LANGUAGE sql AS $fn$
  INSERT INTO m52_results (label, ok, detail) VALUES (p_label, p_got IS NOT DISTINCT FROM p_want, format('got %s, want %s', p_got, p_want))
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
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
END
$fn$;
-- [TEST-MOD #4847] M60 (G-1): a card is made only fully graded, with a seeding city. The flows here keep their shape;
-- About you carries the person's city (a seeding city id, as the City step stores it), so the card is made the moment the
-- graded step completes. A response that matches a card by email or phone links at About you, as before.
INSERT INTO public.seeding_cities (google_place_id, name, country, country_code, center_lat, center_lng, bbox_sw_lat, bbox_sw_lng, bbox_ne_lat, bbox_ne_lng)
VALUES ('m52-lagos', 'Lagos M52', 'Nigeria', 'NG', 6.5, 3.4, 6.4, 3.3, 6.6, 3.5);
CREATE FUNCTION pg_temp.city() RETURNS uuid LANGUAGE sql AS $fn$ SELECT id FROM public.seeding_cities WHERE google_place_id = 'm52-lagos' $fn$;
-- A card a person already holds for this email (added by hand), so About you links it at once.
CREATE FUNCTION pg_temp.card_for(p_name text, p_email text) RETURNS uuid LANGUAGE plpgsql AS $fn$
DECLARE v uuid;
BEGIN
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by)
  VALUES ('hosts', p_name, 'prospect', p_name, 'm52', 'm52') RETURNING id INTO v;
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  VALUES (v, 'email', p_email, public.crm_ident_key('email', p_email), 'm52');
  RETURN v;
END
$fn$;
-- [TEST-MOD #4847] M60 (G-1): the BN and TW flows gain a graded step (the event organiser question set) after About you,
-- and graded_step answers it with the top answers, so a response that matches no card makes its graded card as before.
CREATE FUNCTION pg_temp.eo() RETURNS public.grading_rubrics LANGUAGE sql AS $fn$
  SELECT r.* FROM public.grading_rubrics r WHERE r.pipeline = 'hosts' AND r.icp = 'event_organizer' $fn$;
CREATE FUNCTION pg_temp.with_grade(p jsonb) RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT jsonb_set(p, '{steps}', jsonb_build_array(jsonb_set(p->'steps'->0, '{next}', '"grade_q"'),
           jsonb_build_object('id', 'grade_q', 'type', 'questions', 'mode', 'graded', 'question_set_id', (pg_temp.eo()).id,
             'question_set_version', (SELECT rv.version FROM public.grading_rubric_versions rv WHERE rv.id = (pg_temp.eo()).live_version_id), 'next', 'done'))
         || (SELECT jsonb_agg(st ORDER BY o) FROM jsonb_array_elements(p->'steps') WITH ORDINALITY t(st, o) WHERE o > 1)) $fn$;
CREATE FUNCTION pg_temp.eo_top() RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT jsonb_object_agg(q->>'key', (SELECT a->>'key' FROM jsonb_array_elements(q->'answers') a ORDER BY (a->>'points')::integer DESC LIMIT 1))
    FROM jsonb_array_elements((SELECT rv.questions FROM public.grading_rubric_versions rv WHERE rv.id = (pg_temp.eo()).live_version_id)) q $fn$;
CREATE FUNCTION pg_temp.graded_step(p jsonb) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE r jsonb;
BEGIN
  r := public.flows_step(p || jsonb_build_object('answers', COALESCE(p->'answers', '{}'::jsonb) || jsonb_build_object('city', pg_temp.city())));
  PERFORM public.flows_step(jsonb_build_object('form_id', p->'form_id', 'response_key', p->'response_key', 'step_id', 'grade_q', 'answers', pg_temp.eo_top()));
  RETURN r;
END
$fn$;
-- One About you step.
CREATE FUNCTION pg_temp.about(p_form uuid, p_key uuid, p_name text, p_email text, p_phone text, p_entry text DEFAULT 'ad') RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT public.flows_step(jsonb_build_object('form_id', p_form, 'response_key', p_key, 'step_id', 'about_you', 'entry_point', p_entry,
    'contact', jsonb_strip_nulls(jsonb_build_object('name', p_name, 'email', p_email, 'phone_e164', p_phone,
                                                    'phone_country', CASE WHEN p_phone LIKE '+234%' THEN 'NG' END)),
    'answers', jsonb_build_object('city', pg_temp.city()),
    'utm', '{"source":"meta","campaign":"hosts-lagos"}'::jsonb, 'ad_set', 'lagos-hosts-1', 'click_source', 'meta', 'page_path', '/apply/m52'))
$fn$;
GRANT EXECUTE ON FUNCTION pg_temp.chk(text, text, text), pg_temp.st(text), pg_temp.as_user(uuid) TO PUBLIC;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;

DO $t$
DECLARE
  v_web    constant uuid := '48475200-0000-4000-a000-000000000001';
  v_growth constant uuid := '48475200-0000-4000-a000-000000000002';
  v_owner  constant text := 'm52-owner@mingla-fixture.org';
  v_rubric uuid; v_ver uuid; v_rv integer; v_icp text; v_a jsonb := '{}'::jsonb; v_c jsonb := '{}'::jsonb; v_skip jsonb;
  v_q jsonb; v_def jsonb; v_flow uuid; v_fver uuid; v_cflow uuid; v_cal text; v_ccal text;
  v_k1 uuid := gen_random_uuid(); v_k2 uuid; v_k3 uuid; r jsonb; v_sub uuid; v_card uuid; v_n integer; v_m integer; v_t text;
  v_old uuid; v_lost uuid; v_parked uuid; v_live uuid; v_dnc uuid; v_creator uuid; v_meet uuid; v_held uuid; v_bk uuid; v_call uuid;
  c public.crm_calls; v_tok jsonb; v_q1 uuid; v_q2 uuid; v_q3 uuid; v_s public.form_submissions; v_x uuid; v_hist jsonb; i integer;
BEGIN
  -- Fixtures ----------------------------------------------------------------
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_web, 'm52-web@mingla-fixture.org', now()), (v_growth, 'm52-growth@mingla-fixture.org', now());
  INSERT INTO public.admin_team_members (email, role, status, accepted_at) VALUES
    ('m52-web@mingla-fixture.org', 'website', 'active', now()), ('m52-growth@mingla-fixture.org', 'growth', 'active', now()),
    (v_owner, 'growth', 'active', now());
  -- A hosts question set where the best answers give A and the worst give C.
  FOR v_rubric, v_ver, v_rv, v_icp IN
      SELECT rb.id, rv.id, rv.version, rb.icp FROM public.grading_rubrics rb JOIN public.grading_rubric_versions rv ON rv.id = rb.live_version_id
       WHERE rb.pipeline = 'hosts' ORDER BY rb.icp LOOP
    v_a := '{}'::jsonb; v_c := '{}'::jsonb;
    FOR v_q IN SELECT q FROM jsonb_array_elements((SELECT x.questions FROM public.grading_rubric_versions x WHERE x.id = v_ver)) q LOOP
      v_a := v_a || jsonb_build_object(v_q->>'key', (SELECT a->>'key' FROM jsonb_array_elements(v_q->'answers') a ORDER BY (a->>'points')::integer DESC LIMIT 1));
      v_c := v_c || jsonb_build_object(v_q->>'key', (SELECT a->>'key' FROM jsonb_array_elements(v_q->'answers') a ORDER BY (a->>'points')::integer LIMIT 1));
    END LOOP;
    EXIT WHEN public.grading_score(v_a, v_ver)->>'grade' = 'A' AND public.grading_score(v_c, v_ver)->>'grade' = 'C'
         AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(v_a) k WHERE NOT EXISTS (SELECT 1 FROM public.grading_questions g WHERE g.key = k AND g.retired_at IS NULL));
    v_rubric := NULL;
  END LOOP;
  PERFORM pg_temp.chk('fixture: a hosts question set with A and C answers', (v_rubric IS NOT NULL)::text, 'true');
  v_skip := v_a - (SELECT k FROM jsonb_object_keys(v_a) k LIMIT 1);
  SELECT b.key INTO v_cal FROM public.booking_scheduler_profiles b WHERE b.audience = 'host' ORDER BY b.key LIMIT 1;
  SELECT b.key INTO v_ccal FROM public.booking_scheduler_profiles b WHERE b.audience = 'creator' ORDER BY b.key LIMIT 1;

  v_def := jsonb_build_object('schema', 'flow/1', 'steps', jsonb_build_array(
      jsonb_build_object('id', 'about_you', 'type', 'details', 'card', 'hosts', 'next', 'grade_q'),
      jsonb_build_object('id', 'grade_q', 'type', 'questions', 'mode', 'graded', 'question_set_id', v_rubric, 'question_set_version', v_rv, 'next', 'route_1'),
      jsonb_build_object('id', 'route_1', 'type', 'route', 'paths', jsonb_build_array(
        jsonb_build_object('id', 'p_live', 'conditions', '[{"kind":"card_stage","in":["live","first_sale","selling"]}]'::jsonb, 'next', 'start_free'),
        jsonb_build_object('id', 'p_ab', 'conditions', '[{"kind":"grade","in":["A","B"]}]'::jsonb, 'next', 'book'),
        jsonb_build_object('id', 'p_else', 'otherwise', true, 'next', 'start_free'))),
      jsonb_build_object('id', 'book', 'type', 'booking', 'calendar_key', v_cal),
      jsonb_build_object('id', 'start_free', 'type', 'page', 'next', 'welcome',
                         'blocks', '[{"type":"heading","text":"Start free"},{"type":"button","label":"Open Mingla Host","to":{"handoff":"host_web"}}]'::jsonb),
      jsonb_build_object('id', 'welcome', 'type', 'handoff', 'target', 'host_web')),
    'design', '{}'::jsonb, 'entry_points', '[{"id":"meta","kind":"ad"},{"id":"own","kind":"own_page","slug":"m52-hosts"}]'::jsonb, 'tracking', '{}'::jsonb);
  INSERT INTO public.forms (key, name, audience, kind, draft, new_card_owner_rule, new_card_owner_email, owner_email, created_by, updated_by)
  VALUES ('m52-hosts', 'M52 Host qualify', 'host', 'flow', v_def, 'person', v_owner, v_owner, v_web, v_web) RETURNING id INTO v_flow;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by, publish_reason)
  VALUES (v_flow, 1, v_def, repeat('b', 64), v_web, 'M52 test') RETURNING id INTO v_fver;
  UPDATE public.forms SET status = 'live', live_version_id = v_fver WHERE id = v_flow;

  -- R-1 ----------------------------------------------------------------------
  v_q := v_def->'steps'->2;
  PERFORM pg_temp.chk('R-1 grade A takes the A/B path', public.flows_route_pick(v_q, '{"grade":"A"}')->>'id', 'p_ab');
  PERFORM pg_temp.chk('R-1 grade C reaches Otherwise', public.flows_route_pick(v_q, '{"grade":"C"}')->>'id', 'p_else');
  PERFORM pg_temp.chk('R-1 no grade only reaches Otherwise', public.flows_route_pick(v_q, '{}')->>'id', 'p_else');
  PERFORM pg_temp.chk('R-1 first match wins (a Live card with A)', public.flows_route_pick(v_q, '{"grade":"A","card_stage":"live"}')->>'id', 'p_live');
  PERFORM pg_temp.chk('R-1 answer (multi-choice)', public.flows_condition_match('{"kind":"answer","key":"what","in":["events"]}', '{"answers":{"what":["food","events"]}}')::text, 'true');
  PERFORM pg_temp.chk('R-1 answer that was not given', public.flows_condition_match('{"kind":"answer","key":"what","in":["events"]}', '{"answers":{}}')::text, 'false');
  PERFORM pg_temp.chk('R-1 city ignores case', public.flows_condition_match('{"kind":"city","in":["Lagos"]}', '{"city":" lagos "}')::text, 'true');
  PERFORM pg_temp.chk('R-1 country', public.flows_condition_match('{"kind":"country","in":["ng"]}', '{"country":"NG"}')::text, 'true');
  PERFORM pg_temp.chk('R-1 entry point by source', public.flows_condition_match('{"kind":"entry_point","in":["outreach"]}', '{"entry_point":"outreach_link","source":"outreach"}')::text, 'true');
  PERFORM pg_temp.chk('R-1 no card is card stage none', public.flows_condition_match('{"kind":"card_stage","in":["none"]}', '{}')::text, 'true');
  PERFORM pg_temp.chk('R-1 contact rule none', public.flows_condition_match('{"kind":"contact_rule","in":["do_not_contact"]}', '{}')::text, 'false');

  -- Q-1 ----------------------------------------------------------------------
  PERFORM pg_temp.chk('Q-1 About you with no audience is refused',
    (public.flows_definition_problems(v_def, true, 'none') @> '[{"code":"details_needs_audience"}]')::text, 'true');
  PERFORM pg_temp.chk('Q-1 About you for Hosts is fine',
    (SELECT count(*) FROM jsonb_array_elements(public.flows_definition_problems(v_def, true, 'host')) e
      WHERE e->>'code' IN ('details_needs_audience','calendar_wrong_audience','stage_unknown'))::text, '0');
  IF v_ccal IS NOT NULL THEN
    PERFORM pg_temp.chk('Q-1 a creator flow cannot book the Host demo calendar',
      (public.flows_definition_problems(v_def, true, 'creator') @> '[{"code":"calendar_wrong_audience"}]')::text, 'true');
  END IF;
  PERFORM pg_temp.chk('Q-1 a retired or unknown stage blocks publishing',
    (public.flows_definition_problems(jsonb_set(v_def, '{steps,2,paths,0,conditions}', '[{"kind":"card_stage","in":["nope"]}]'), true, 'host')
       @> '[{"code":"stage_unknown"}]')::text, 'true');
  PERFORM pg_temp.chk('Q-1 a live flow with About you cannot lose its audience',
    split_part(pg_temp.st(format('UPDATE public.forms SET audience = %L WHERE id = %L', 'none', v_flow)), ' ', 2), 'details_needs_audience');

  -- S-1 ----------------------------------------------------------------------
  r := pg_temp.about(v_flow, v_k1, 'Tolu Bakare', 'tolu@harmattan-m52.org', '+2348031234401');
  SELECT * INTO v_s FROM public.form_submissions WHERE idempotency_key = v_k1;
  PERFORM pg_temp.chk('S-1 the response is made', (r->>'response_id')::uuid::text, v_s.id::text);
  PERFORM pg_temp.chk('S-1 next is the question set', r->'next_step'->>'id', 'grade_q');
  PERFORM pg_temp.chk('S-1 lead_send on About you', r->>'lead_send', 'true');
  PERFORM pg_temp.chk('S-1 entry point, path, step reached', concat_ws('|', v_s.entry_point, v_s.path::text, v_s.step_reached), 'ad|["about_you"]|grade_q');
  PERFORM pg_temp.chk('S-1 source_detail keeps utm, ad set and version', concat_ws('|', v_s.source_detail->'utm'->>'campaign', v_s.source_detail->>'ad_set', v_s.source_detail->>'version'),
                      'hosts-lagos|lagos-hosts-1|1');
  -- [TEST-MOD #4847] M60 (G-1): About you alone makes no card; the response waits as Needs grading until it is graded.
  PERFORM pg_temp.chk('S-1 About you alone: needs grading, no card yet',
    concat_ws('|', (SELECT l.state FROM public.card_links l WHERE l.source_table = 'form_submissions' AND l.source_id = v_s.id), (v_s.crm_record_id IS NULL)::text), 'needs_grading|true');
  PERFORM pg_temp.chk('S-1 the lead event source is flow', (SELECT string_agg(DISTINCT e.source, ',') FROM public.lead_events e WHERE e.source_id = v_s.id), 'flow');

  -- S-2 / S-3 ----------------------------------------------------------------
  r := public.flows_step(jsonb_build_object('form_id', v_flow, 'response_key', v_k1, 'step_id', 'grade_q', 'answers', v_a));
  PERFORM pg_temp.chk('S-3 grade A goes to the booking', r->'next_step'->>'id', 'book');
  PERFORM pg_temp.chk('S-2 no grade or score in the answer',
    (SELECT count(*) FROM jsonb_each(r) e WHERE e.key ~* 'grade|score|question' OR e.value::text ~* '"(A|B|C)"' AND e.key <> 'next_step')::text, '0');
  PERFORM pg_temp.chk('S-2 only the allowed keys', (SELECT string_agg(k, ',' ORDER BY k) FROM jsonb_object_keys(r) k), 'form_key,lead_label,lead_send,new_response,next_step,response_id');
  PERFORM pg_temp.chk('S-3 the response''s own grade is kept for staff', (SELECT flow_grade FROM public.form_submissions WHERE id = v_s.id), 'A');
  -- [TEST-MOD #4847] M60 (G-1): the card is made here, when the graded answers complete it (ICP, every answer, the city).
  SELECT * INTO v_s FROM public.form_submissions WHERE id = v_s.id;
  v_card := v_s.crm_record_id;
  PERFORM pg_temp.chk('S-3 a graded card is made at New lead, source flow', (SELECT cr.stage || '|' || cr.source || '|' || (cr.region_id = pg_temp.city())::text FROM public.crm_records cr WHERE cr.id = v_card), 'prospect|flow|true');
  PERFORM pg_temp.chk('S-3 owned by the flow''s person', (SELECT string_agg(o.owner_email, ',') FROM public.crm_record_owners o WHERE o.record_id = v_card), v_owner);
  PERFORM pg_temp.chk('S-3 card_action made', v_s.card_action, 'made');
  PERFORM pg_temp.chk('S-3 History note under Flows', (SELECT count(*) FROM public.crm_activity a WHERE a.record_id = v_card AND a.via = 'flow-m52-hosts' AND a.kind = 'note' AND a.body LIKE 'Came through the flow%')::text, '1');
  PERFORM pg_temp.chk('S-3 answers saved on the card with source form',
    (SELECT string_agg(DISTINCT a.source, ',') FROM public.crm_grade_answers a WHERE a.record_id = v_card AND a.pipeline = 'hosts'), 'form');
  PERFORM pg_temp.chk('S-3 the card is graded A', (SELECT grade FROM public.crm_record_pipelines WHERE record_id = v_card AND pipeline = 'hosts'), 'A');
  PERFORM pg_temp.chk('S-3 the route is on the path', (SELECT path::text FROM public.form_submissions WHERE id = v_s.id), '["about_you", "grade_q", "route_1"]');
  v_k2 := gen_random_uuid();
  PERFORM pg_temp.about(v_flow, v_k2, 'Ada Obi', 'ada@lantern-m52.org', NULL);
  r := public.flows_step(jsonb_build_object('form_id', v_flow, 'response_key', v_k2, 'step_id', 'grade_q', 'answers', v_skip));
  PERFORM pg_temp.chk('S-3 a skipped question: no grade, Otherwise', r->'next_step'->>'id', 'start_free');
  PERFORM pg_temp.chk('S-3 a skipped question: no response grade', (SELECT flow_grade FROM public.form_submissions WHERE idempotency_key = v_k2), NULL);
  PERFORM pg_temp.chk('S-3 adversarial: Route cannot be posted', split_part(pg_temp.st(format(
    'SELECT public.flows_step(%L::jsonb)', jsonb_build_object('form_id', v_flow, 'response_key', v_k2, 'step_id', 'route_1'))), ' ', 2), 'validation');

  -- S-4 ----------------------------------------------------------------------
  -- The edge stored the response's Lead (forms-submit setLeadEvent).
  UPDATE public.form_submissions SET lead_event_id = 'lead:form:' || id WHERE id = v_s.id;
  SELECT count(*) INTO v_n FROM public.crm_records;
  v_k3 := gen_random_uuid();
  r := pg_temp.about(v_flow, v_k3, 'Tolu Bakare', 'tolu@harmattan-m52.org', '+2348031234401');
  PERFORM pg_temp.chk('S-4 same person within 24 h: the same response', r->>'response_id', v_s.id::text);
  PERFORM pg_temp.chk('S-4 no second Lead for that response', r->>'lead_send', 'false');
  PERFORM pg_temp.chk('S-4 no second card', ((SELECT count(*) FROM public.crm_records) - v_n)::text, '0');
  r := pg_temp.about(v_flow, gen_random_uuid(), 'Test Person', 'test@usemingla.com', NULL);
  PERFORM pg_temp.chk('S-4 adversarial: a test person gets no card',
    (SELECT crm_record_id IS NULL AND is_test FROM public.form_submissions WHERE id = (r->>'response_id')::uuid)::text, 'true');

  -- S-5 ----------------------------------------------------------------------
  r := public.flows_step(jsonb_build_object('form_id', v_flow, 'response_key', v_k2, 'step_id', 'start_free'));
  PERFORM pg_temp.chk('S-5 the hand-off ends the way', r->>'ending', 'welcome');
  PERFORM pg_temp.chk('S-5 a hand-off token is issued', (r->>'handoff_token' ~ '^[A-Za-z0-9_-]{43}$')::text, 'true');
  PERFORM pg_temp.chk('S-5 the token is a hand-off for this response',
    (SELECT t.kind FROM public.flow_link_tokens t WHERE t.token_sha256 = encode(sha256(convert_to(r->>'handoff_token', 'UTF8')), 'hex')
       AND t.submission_id = (SELECT id FROM public.form_submissions WHERE idempotency_key = v_k2)), 'handoff');
  PERFORM pg_temp.chk('S-5 ended_at stamped', (SELECT (ended_at IS NOT NULL)::text || ending FROM public.form_submissions WHERE idempotency_key = v_k2), 'truewelcome');
  v_tok := public.flow_token_issue_system('outreach', v_flow, v_card, NULL, 'whatsapp');
  r := public.flows_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'grade_q', 'answers', v_a, 'token', v_tok->>'token'));
  PERFORM pg_temp.chk('S-5 a known door (outreach link) makes the response for its card',
    (SELECT crm_record_id FROM public.form_submissions WHERE id = (r->>'response_id')::uuid)::text, v_card::text);
  PERFORM pg_temp.chk('S-5 the link''s first use is stamped', (SELECT (used_at IS NOT NULL)::text FROM public.flow_link_tokens WHERE id = (v_tok->>'id')::uuid), 'true');

  -- C-1 to C-7 ---------------------------------------------------------------
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by)
  VALUES ('hosts', 'M52 Old card', 'contacted', 'Kemi Ade', 'm52', 'm52') RETURNING id INTO v_old;
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  VALUES (v_old, 'phone', '+2348031234402', public.crm_ident_key('phone', '+2348031234402'), 'm52');
  INSERT INTO public.crm_record_owners (record_id, owner_email, added_by) VALUES (v_old, 'm52-growth@mingla-fixture.org', 'm52');
  SELECT count(*) INTO v_n FROM public.crm_records;
  r := pg_temp.about(v_flow, gen_random_uuid(), 'Kemi Ade', 'kemi.new@m52-fixture.org', '+2348031234402');
  PERFORM pg_temp.chk('C-1 matched by phone', (SELECT crm_record_id || '|' || card_action FROM public.form_submissions WHERE id = (r->>'response_id')::uuid), v_old || '|matched');
  PERFORM pg_temp.chk('C-1 no second card', ((SELECT count(*) FROM public.crm_records) - v_n)::text, '0');
  PERFORM pg_temp.chk('C-1 the owner is kept', (SELECT string_agg(o.owner_email, ',') FROM public.crm_record_owners o WHERE o.record_id = v_old), 'm52-growth@mingla-fixture.org');

  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by)
  VALUES ('creators', 'M52 Creator', 'identified', 'Zee', 'm52', 'm52') RETURNING id INTO v_creator;
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  VALUES (v_creator, 'email', 'zee@m52-fixture.org', public.crm_ident_key('email', 'zee@m52-fixture.org'), 'm52');
  SELECT count(*) INTO v_n FROM public.crm_records;
  r := pg_temp.about(v_flow, gen_random_uuid(), 'Zee Okoro', 'zee@m52-fixture.org', NULL);
  -- [TEST-MOD #4847] M60 (spec 4.7): a response links only to cards in its own pipelines; a Creators card holding the email
  -- is not a Hosts card, so nothing is joined and no card is made until the response is graded.
  PERFORM pg_temp.chk('C-2 the other pipeline: no pipeline row, no second card, needs grading',
    concat_ws('|', (SELECT card_action FROM public.form_submissions WHERE id = (r->>'response_id')::uuid),
              COALESCE((SELECT stage FROM public.crm_record_pipelines WHERE record_id = v_creator AND pipeline = 'hosts'), 'none'),
              ((SELECT count(*) FROM public.crm_records) - v_n)::text), 'needs_grading|none|0');

  SELECT count(*) INTO v_n FROM public.crm_records;
  r := pg_temp.about(v_flow, gen_random_uuid(), 'Ada Obi', 'another.ada@m52-fixture.org', '+2348031239999');
  -- [TEST-MOD #4847] M60 (G-1): a name alone never matches; the new person waits as Needs grading (no card until graded).
  PERFORM pg_temp.chk('C-3 a name alone never matches: no link, needs grading', concat_ws('|', (SELECT card_action FROM public.form_submissions WHERE id = (r->>'response_id')::uuid),
                      ((SELECT count(*) FROM public.crm_records) - v_n)::text), 'needs_grading|0');

  INSERT INTO public.crm_records (pipeline, name, stage, stage_reason, contact, created_by, updated_by)
  VALUES ('hosts', 'M52 Lost card', 'lost', 'no_response', 'Lost Person', 'm52', 'm52') RETURNING id INTO v_lost;
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  VALUES (v_lost, 'email', 'lost@m52-fixture.org', public.crm_ident_key('email', 'lost@m52-fixture.org'), 'm52');
  r := pg_temp.about(v_flow, gen_random_uuid(), 'Lost Person', 'lost@m52-fixture.org', NULL);
  PERFORM pg_temp.chk('C-4 Lost comes back to New lead', (SELECT stage FROM public.crm_records WHERE id = v_lost), 'prospect');
  PERFORM pg_temp.chk('C-4 with a follow up', (SELECT count(*) FROM public.crm_alerts WHERE record_id = v_lost AND kind = 'follow_up' AND cleared_at IS NULL)::text, '1');

  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by)
  VALUES ('hosts', 'M52 Parked card', 'contacted', 'Parked Person', 'm52', 'm52') RETURNING id INTO v_parked;
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  VALUES (v_parked, 'email', 'parked@m52-fixture.org', public.crm_ident_key('email', 'parked@m52-fixture.org'), 'm52');
  UPDATE public.crm_record_pipelines SET parked_until = current_date + 30, parked_reason = 'm52' WHERE record_id = v_parked AND pipeline = 'hosts';
  r := pg_temp.about(v_flow, gen_random_uuid(), 'Parked Person', 'parked@m52-fixture.org', NULL);
  PERFORM pg_temp.chk('C-5 parked is unparked with a follow up',
    concat_ws('|', (SELECT parked_until IS NULL FROM public.crm_record_pipelines WHERE record_id = v_parked AND pipeline = 'hosts')::text,
              (SELECT count(*) FROM public.crm_alerts WHERE record_id = v_parked AND kind = 'follow_up')::text), 'true|1');

  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by, went_live_at, demo_rule_exempt_at)
  VALUES ('hosts', 'M52 Live card', 'first_sale', 'Live Person', 'm52', 'm52', now(), now()) RETURNING id INTO v_live;
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  VALUES (v_live, 'email', 'live@m52-fixture.org', public.crm_ident_key('email', 'live@m52-fixture.org'), 'm52');
  v_k3 := gen_random_uuid();
  PERFORM pg_temp.about(v_flow, v_k3, 'Live Person', 'live@m52-fixture.org', NULL);
  r := public.flows_step(jsonb_build_object('form_id', v_flow, 'response_key', v_k3, 'step_id', 'grade_q', 'answers', v_a));
  PERFORM pg_temp.chk('C-6 Live: a note only, the stage kept', concat_ws('|', (SELECT stage FROM public.crm_records WHERE id = v_live),
                      (SELECT card_action FROM public.form_submissions WHERE idempotency_key = v_k3)), 'first_sale|noted');
  PERFORM pg_temp.chk('C-6 Route sends a Live host to Start free, not a demo', r->'next_step'->>'id', 'start_free');
  PERFORM pg_temp.chk('C-6 a Live host is not "came back as A"', (SELECT count(*) FROM public.crm_alerts WHERE record_id = v_live AND dedupe_key LIKE 'a_lead_back:%')::text, '0');

  INSERT INTO public.crm_records (pipeline, name, stage, stage_reason, contact, created_by, updated_by, contact_rule, contact_rule_reason, contact_rule_by, contact_rule_at)
  VALUES ('hosts', 'M52 DNC card', 'lost', 'no_response', 'Dnc Person', 'm52', 'm52', 'do_not_contact', 'asked', 'm52', now()) RETURNING id INTO v_dnc;
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  VALUES (v_dnc, 'email', 'dnc@m52-fixture.org', public.crm_ident_key('email', 'dnc@m52-fixture.org'), 'm52');
  r := pg_temp.about(v_flow, gen_random_uuid(), 'Dnc Person', 'dnc@m52-fixture.org', NULL);
  PERFORM pg_temp.chk('C-7 Do not contact: a note, the stage kept, no alert, no run',
    concat_ws('|', (SELECT card_action FROM public.form_submissions WHERE id = (r->>'response_id')::uuid), (SELECT stage FROM public.crm_records WHERE id = v_dnc),
              (SELECT count(*) FROM public.crm_alerts WHERE record_id = v_dnc)::text, COALESCE(r->>'run_id', 'none')), 'noted|lost|0|none');
  PERFORM pg_temp.chk('C-7 the card json carries the rule (the sender stops)', public.automation_4847_card(v_dnc, 'hosts')->>'contact_rule', 'do_not_contact');

  -- G-1 to G-4 ---------------------------------------------------------------
  -- G-1: a call answer stays.
  v_k3 := gen_random_uuid();
  -- [TEST-MOD #4847] M60: a call answer lives on a card, so Bisi is on a card before the flow.
  PERFORM pg_temp.card_for('Bisi Call', 'bisi@m52-fixture.org');
  r := pg_temp.about(v_flow, v_k3, 'Bisi Call', 'bisi@m52-fixture.org', NULL);
  v_x := (SELECT crm_record_id FROM public.form_submissions WHERE idempotency_key = v_k3);
  PERFORM public.crm_4847_record_icp_set_core(v_x, 'hosts', ARRAY[v_icp], v_icp, 'm52');
  v_t := (SELECT k FROM jsonb_object_keys(v_a) k ORDER BY k LIMIT 1);
  PERFORM public.crm_4847_answers_save_core(v_x, 'hosts', jsonb_build_object(v_t, v_c->>v_t), 'call', NULL, 'm52-growth@mingla-fixture.org', NULL);
  PERFORM public.flows_step(jsonb_build_object('form_id', v_flow, 'response_key', v_k3, 'step_id', 'grade_q', 'answers', v_a));
  PERFORM pg_temp.chk('G-1 a call answer is never overwritten',
    (SELECT a.answer_key || '|' || a.source FROM public.crm_grade_answers a JOIN public.grading_questions q ON q.id = a.question_id
      WHERE a.record_id = v_x AND a.pipeline = 'hosts' AND q.key = v_t), (v_c->>v_t) || '|call');
  -- G-2: a grade set by hand is kept.
  v_k3 := gen_random_uuid();
  -- [TEST-MOD #4847] M60: a hand grade lives on a card, so this person is on a card before the flow.
  PERFORM pg_temp.card_for('Hand Graded', 'hand@m52-fixture.org');
  PERFORM pg_temp.about(v_flow, v_k3, 'Hand Graded', 'hand@m52-fixture.org', NULL);
  v_x := (SELECT crm_record_id FROM public.form_submissions WHERE idempotency_key = v_k3);
  PERFORM public.crm_4847_record_icp_set_core(v_x, 'hosts', ARRAY[v_icp], v_icp, 'm52');
  UPDATE public.crm_record_pipelines SET grade = 'A', grade_source = 'hand', grade_reason = 'met them' WHERE record_id = v_x AND pipeline = 'hosts';
  PERFORM public.flows_step(jsonb_build_object('form_id', v_flow, 'response_key', v_k3, 'step_id', 'grade_q', 'answers', v_c));
  PERFORM pg_temp.chk('G-2 the hand grade is kept', (SELECT grade || '|' || grade_source FROM public.crm_record_pipelines WHERE record_id = v_x AND pipeline = 'hosts'), 'A|hand');
  PERFORM pg_temp.chk('G-2 History says it was re-scored', (SELECT count(*) FROM public.crm_activity WHERE record_id = v_x AND body LIKE 'Re-scored: A → C%')::text, '1');
  PERFORM pg_temp.chk('G-2 the response itself is C (Route)', (SELECT flow_grade FROM public.form_submissions WHERE idempotency_key = v_k3), 'C');
  -- G-3: an older card that comes back as A, once per response.
  UPDATE public.crm_record_pipelines SET joined_at = now() - interval '30 days' WHERE record_id = v_old AND pipeline = 'hosts';
  v_k3 := gen_random_uuid();
  PERFORM pg_temp.about(v_flow, v_k3, 'Kemi Ade', 'kemi.new@m52-fixture.org', '+2348031234402');
  PERFORM public.flows_step(jsonb_build_object('form_id', v_flow, 'response_key', v_k3, 'step_id', 'grade_q', 'answers', v_a));
  PERFORM public.flows_step(jsonb_build_object('form_id', v_flow, 'response_key', v_k3, 'step_id', 'grade_q', 'answers', v_a));
  PERFORM pg_temp.chk('G-3 came back as A: one alert for the response', (SELECT count(*) FROM public.crm_alerts WHERE record_id = v_old AND dedupe_key LIKE 'a_lead_back:%')::text, '1');
  -- G-4: no C park at Demo booked; a drop at Reaching out still parks (unchanged rule).
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by) VALUES ('hosts', 'M52 Meeting card', 'contacted', 'Mo', 'm52', 'm52') RETURNING id INTO v_meet;
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by) VALUES ('hosts', 'M52 Reaching card', 'contacted', 'Re', 'm52', 'm52') RETURNING id INTO v_x;
  PERFORM public.crm_4847_record_icp_set_core(v_meet, 'hosts', ARRAY[v_icp], v_icp, 'm52');
  PERFORM public.crm_4847_record_icp_set_core(v_x, 'hosts', ARRAY[v_icp], v_icp, 'm52');
  PERFORM public.crm_4847_answers_save_core(v_meet, 'hosts', v_a, 'panel', NULL, 'm52', NULL);
  PERFORM public.crm_4847_answers_save_core(v_x, 'hosts', v_a, 'panel', NULL, 'm52', NULL);
  -- Demo booked the real way: a booked demo linked by a person (M43 moves the card).
  INSERT INTO public.book_call_leads (social_platform, social_url, icp, booking_key, audience, email, name, call_at, status, scheduler_key)
  VALUES ('instagram', 'https://instagram.com/m52', 'events', 'm52-bk-meet', 'host', 'mo@m52-fixture.org', 'Mo', now() + interval '1 day', 'booked', v_cal) RETURNING id INTO v_bk;
  INSERT INTO public.crm_record_demos (booking_id, record_id, link_source, linked_by) VALUES (v_bk, v_meet, 'picked', 'm52-growth@mingla-fixture.org');
  PERFORM pg_temp.chk('G-4 fixture: the card is at Demo booked', (SELECT stage FROM public.crm_records WHERE id = v_meet), 'meeting');
  PERFORM public.crm_4847_answers_save_core(v_meet, 'hosts', v_c, 'panel', NULL, 'm52', NULL);
  PERFORM public.crm_4847_answers_save_core(v_x, 'hosts', v_c, 'panel', NULL, 'm52', NULL);
  PERFORM pg_temp.chk('G-4 graded C at Demo booked: not parked',
    (SELECT grade || '|' || (parked_until IS NULL)::text FROM public.crm_record_pipelines WHERE record_id = v_meet AND pipeline = 'hosts'), 'C|true');
  PERFORM pg_temp.chk('G-4 contrast: A to C at Reaching out still parks',
    (SELECT (parked_until IS NOT NULL)::text FROM public.crm_record_pipelines WHERE record_id = v_x AND pipeline = 'hosts'), 'true');

  -- Q1: an automated source keeps a hand grade; a person's call answer changes it.
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by) VALUES ('hosts', 'M52 Q1 card', 'contacted', 'Qa', 'm52', 'm52') RETURNING id INTO v_q1;
  PERFORM public.crm_4847_record_icp_set_core(v_q1, 'hosts', ARRAY[v_icp], v_icp, 'm52');
  UPDATE public.crm_record_pipelines SET grade = 'A', grade_source = 'hand', grade_reason = 'met them' WHERE record_id = v_q1 AND pipeline = 'hosts';
  PERFORM public.crm_4847_answers_save_core(v_q1, 'hosts', v_c, 'connector', NULL, 'm52-growth@mingla-fixture.org', 'agent');
  PERFORM pg_temp.chk('Q1 the agent (connector) keeps the hand grade', (SELECT grade || '|' || grade_source FROM public.crm_record_pipelines WHERE record_id = v_q1 AND pipeline = 'hosts'), 'A|hand');
  PERFORM pg_temp.chk('Q1 with a Re-scored note', (SELECT count(*) FROM public.crm_activity WHERE record_id = v_q1 AND body LIKE 'Re-scored: A → C%')::text, '1');
  PERFORM public.crm_4847_answers_save_core(v_q1, 'hosts', v_c, 'transcript', NULL, 'm52-growth@mingla-fixture.org', NULL);
  PERFORM pg_temp.chk('Q1 a transcript suggestion keeps it too', (SELECT grade_source FROM public.crm_record_pipelines WHERE record_id = v_q1 AND pipeline = 'hosts'), 'hand');
  PERFORM public.crm_4847_answers_save_core(v_q1, 'hosts', v_c, 'call', NULL, 'm52-growth@mingla-fixture.org', NULL);
  PERFORM pg_temp.chk('Q1 adversarial: a person''s call answer changes it', (SELECT grade || '|' || grade_source FROM public.crm_record_pipelines WHERE record_id = v_q1 AND pipeline = 'hosts'), 'C|score');
  -- Q2: a flow's first grade C parks a new card; never at Demo booked.
  v_k3 := gen_random_uuid();
  PERFORM pg_temp.about(v_flow, v_k3, 'First Cee', 'firstc@m52-fixture.org', NULL);
  PERFORM public.flows_step(jsonb_build_object('form_id', v_flow, 'response_key', v_k3, 'step_id', 'grade_q', 'answers', v_c));
  -- [TEST-MOD #4847] M60: the card is made by the graded step (G-1), so it is read after it.
  v_q2 := (SELECT crm_record_id FROM public.form_submissions WHERE idempotency_key = v_k3);
  PERFORM pg_temp.chk('Q2 a new card''s first grade C from a flow parks it',
    (SELECT grade || '|' || (parked_until BETWEEN current_date + 1 AND current_date + 400)::text FROM public.crm_record_pipelines WHERE record_id = v_q2 AND pipeline = 'hosts'), 'C|true');
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by) VALUES ('hosts', 'M52 Q2 booked', 'contacted', 'Qb', 'm52', 'm52') RETURNING id INTO v_q3;
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  VALUES (v_q3, 'email', 'q2booked@m52-fixture.org', public.crm_ident_key('email', 'q2booked@m52-fixture.org'), 'm52');
  INSERT INTO public.book_call_leads (social_platform, social_url, icp, booking_key, audience, email, name, call_at, status, scheduler_key)
  VALUES ('instagram', 'https://instagram.com/m52', 'events', 'm52-bk-q2', 'host', 'q2booked@m52-fixture.org', 'Qb', now() + interval '1 day', 'booked', v_cal) RETURNING id INTO v_bk;
  INSERT INTO public.crm_record_demos (booking_id, record_id, link_source, linked_by) VALUES (v_bk, v_q3, 'picked', 'm52-growth@mingla-fixture.org');
  v_k3 := gen_random_uuid();
  PERFORM pg_temp.about(v_flow, v_k3, 'Booked Cee', 'q2booked@m52-fixture.org', NULL);
  PERFORM public.flows_step(jsonb_build_object('form_id', v_flow, 'response_key', v_k3, 'step_id', 'grade_q', 'answers', v_c));
  PERFORM pg_temp.chk('Q2 adversarial: at Demo booked a first C does not park',
    (SELECT stage FROM public.crm_records WHERE id = v_q3) || '|' || (SELECT grade || '|' || (parked_until IS NULL)::text FROM public.crm_record_pipelines WHERE record_id = v_q3 AND pipeline = 'hosts'), 'meeting|C|true');

  -- B-1 to B-4 ---------------------------------------------------------------
  v_sub := (SELECT id FROM public.form_submissions WHERE idempotency_key = v_k1);
  INSERT INTO public.book_call_leads (social_platform, social_url, icp, booking_key, audience, email, name, call_at, status, form_submission_id, scheduler_key)
  VALUES ('instagram', 'https://instagram.com/m52', 'events', 'm52-bk-1', 'host', 'tolu@harmattan-m52.org', 'Tolu Bakare', now() + interval '2 days', 'booked', v_sub, v_cal) RETURNING id INTO v_bk;
  PERFORM pg_temp.chk('B-1 the booking links the card through the flow',
    (SELECT record_id || '|' || link_source || '|' || linked_via || '|' || (linked_by IS NULL)::text FROM public.crm_record_demos WHERE booking_id = v_bk),
    v_card || '|flow|flow|true');
  PERFORM pg_temp.chk('B-1 the card moves to Demo booked', (SELECT stage FROM public.crm_records WHERE id = v_card), 'meeting');
  PERFORM pg_temp.chk('B-1 the stage it left is kept for undo', (SELECT from_stage || '|' || link_source FROM public.crm_booking_moves WHERE booking_id = v_bk), 'prospect|flow');
  PERFORM pg_temp.chk('B-1 the response keeps the booking key', (SELECT booking_key FROM public.form_submissions WHERE id = v_sub), 'm52-bk-1');
  PERFORM pg_temp.chk('SOC the booker''s social is kept on the card as an identifier',
    (SELECT count(*) FROM public.crm_record_identifiers WHERE record_id = v_card AND kind = 'handle' AND value = 'https://instagram.com/m52')::text, '1');
  PERFORM pg_temp.chk('B-4 linking a booking is not a call try', (SELECT call_tries::text || '|' || (parked_until IS NULL)::text FROM public.crm_record_pipelines WHERE record_id = v_card AND pipeline = 'hosts'), '0|true');
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by) VALUES ('hosts', 'M52 Held card', 'demo_held', 'He', 'm52', 'm52') RETURNING id INTO v_held;
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  VALUES (v_held, 'email', 'held@m52-fixture.org', public.crm_ident_key('email', 'held@m52-fixture.org'), 'm52');
  v_k3 := gen_random_uuid();
  PERFORM pg_temp.about(v_flow, v_k3, 'Held Person', 'held@m52-fixture.org', NULL);
  INSERT INTO public.book_call_leads (social_platform, social_url, icp, booking_key, audience, email, name, call_at, status, form_submission_id, scheduler_key)
  VALUES ('instagram', 'https://instagram.com/m52', 'events', 'm52-bk-2', 'host', 'held@m52-fixture.org', 'Held Person', now() + interval '3 days', 'booked',
          (SELECT id FROM public.form_submissions WHERE idempotency_key = v_k3), v_cal) RETURNING id INTO v_bk;
  PERFORM pg_temp.chk('B-2 at Demo held: linked, the stage kept, a call note',
    concat_ws('|', (SELECT count(*) FROM public.crm_record_demos WHERE booking_id = v_bk)::text, (SELECT stage FROM public.crm_records WHERE id = v_held),
              (SELECT count(*) FROM public.crm_activity WHERE record_id = v_held AND body LIKE 'Booked a call through the flow%a call, not a new demo%')::text), '1|demo_held|1');
  INSERT INTO public.book_call_leads (social_platform, social_url, icp, booking_key, audience, email, name, call_at, status, form_submission_id, scheduler_key)
  VALUES ('instagram', 'https://instagram.com/m52', 'events', 'm52-bk-3', 'host', 'test@usemingla.com', 'Test Person', now() + interval '3 days', 'booked',
          (SELECT id FROM public.form_submissions WHERE email = 'test@usemingla.com' AND form_id = v_flow LIMIT 1), v_cal) RETURNING id INTO v_bk;
  PERFORM pg_temp.chk('B-3 adversarial: no card, not linked (stays in Demos to link)', (SELECT count(*) FROM public.crm_record_demos WHERE booking_id = v_bk)::text, '0');

  -- H-1 / H-2 ----------------------------------------------------------------
  INSERT INTO public.crm_records (pipeline, name, stage, contact, created_by, updated_by) VALUES ('hosts', 'M52 History card', 'contacted', 'Hi', 'm52', 'm52') RETURNING id INTO v_x;
  FOR i IN 1 .. 6 LOOP
    INSERT INTO public.crm_calls (provider, provider_call_id, direction, counterpart_e164, started_at, answered, via, created_at, updated_at)
    VALUES ('pressone', 'm52-old-' || i, 'outbound', '+2348031230000', now() - make_interval(days => 40 - i), false, 'webhook',
            now() - make_interval(days => 40 - i), now() - make_interval(days => 40 - i))
    RETURNING * INTO c;
    -- crm_call_link's own steps (the card, then its one touch).
    UPDATE public.crm_calls SET record_id = v_x, pipeline = 'hosts' WHERE id = c.id RETURNING * INTO c;
    UPDATE public.crm_calls SET activity_id = public.crm_4847_call_touch(c) WHERE id = c.id;
  END LOOP;
  PERFORM pg_temp.chk('H-1 six past no-answer calls linked: no tries, not parked',
    (SELECT call_tries::text || '|' || (parked_until IS NULL)::text FROM public.crm_record_pipelines WHERE record_id = v_x AND pipeline = 'hosts'), '0|true');
  PERFORM pg_temp.chk('H-1 the calls are on History', (SELECT count(*) FROM public.crm_activity WHERE record_id = v_x AND call_outcome = 'no_answer')::text, '6');
  INSERT INTO public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  VALUES (v_x, 'phone', '+2348031235555', public.crm_ident_key('phone', '+2348031235555'), 'm52');
  r := public.crm_call_ingest('pressone', jsonb_build_object('call_id', 'm52-live-1', 'direction', 'outbound', 'number', '+2348031235555',
                                                             'started_at', now(), 'answered', false));
  PERFORM pg_temp.chk('H-2 a live no-answer call still counts', (SELECT call_tries::text FROM public.crm_record_pipelines WHERE record_id = v_x AND pipeline = 'hosts'), '1');

  -- U-1 to U-3 ---------------------------------------------------------------
  UPDATE public.form_submissions SET updated_at = now() - interval '1 hour' WHERE idempotency_key = v_k1;
  v_sub := (SELECT id FROM public.form_submissions WHERE idempotency_key = v_k1);
  UPDATE public.form_submissions SET ending = NULL WHERE id = v_sub;
  v_n := public.flows_unfinished_sweep();
  v_m := public.flows_unfinished_sweep();
  PERFORM pg_temp.chk('U-1 a stopped response gets one follow up',
    (SELECT count(*) FROM public.crm_alerts WHERE dedupe_key = 'follow_up:flow_stopped:' || v_sub)::text || '|' || (v_m = 0)::text, '1|true');
  PERFORM pg_temp.chk('Q5 the follow-up title names the step and the flow',
    (SELECT title FROM public.crm_alerts WHERE dedupe_key = 'follow_up:flow_stopped:' || v_sub), 'Follow up: stopped at step 2 of M52 Host qualify');  -- the person came back to About you (S-4): step 2 is next
  -- Retest P3: the History note says the step number, never the step's id.
  PERFORM pg_temp.chk('Q5 the History note names the step by number, not its id',
    (SELECT string_agg(a.body, ' | ') FROM public.crm_activity a JOIN public.form_submissions x ON x.id = v_sub AND a.record_id = x.crm_record_id
      WHERE a.body LIKE 'Stopped the flow%'), 'Stopped the flow ''M52 Host qualify'' at step 2.');
  INSERT INTO public.form_sessions (form_id, form_version_id, session_key, name, email, status, unfinished_at)
  VALUES (v_flow, v_fver, gen_random_uuid(), 'Tolu Bakare', 'tolu@harmattan-m52.org', 'unfinished', now()) RETURNING id INTO v_x;
  SELECT count(*) INTO v_n FROM public.crm_records;
  PERFORM pg_temp.chk('U-2 the session sweep finds the flow''s card', public.forms_session_make_card(v_x)::text, v_card::text);
  PERFORM pg_temp.chk('Q5 the session follow-up title too',
    (SELECT title FROM public.crm_alerts WHERE dedupe_key = 'follow_up:form_session:' || v_x), 'Follow up: stopped at step 1 of M52 Host qualify');
  PERFORM pg_temp.chk('U-2 no second card', ((SELECT count(*) FROM public.crm_records) - v_n)::text || '|' || (SELECT outcome FROM public.form_sessions WHERE id = v_x), '0|card_found');
  INSERT INTO public.form_sessions (form_id, form_version_id, session_key, status, created_at) VALUES
    (v_flow, v_fver, gen_random_uuid(), 'unfinished', now() - interval '31 days'),
    (v_flow, v_fver, gen_random_uuid(), 'unfinished', now() - interval '5 days');
  INSERT INTO public.form_sessions (form_id, form_version_id, session_key, email, status, created_at)
  VALUES (v_flow, v_fver, gen_random_uuid(), 'kept@m52-fixture.org', 'unfinished', now() - interval '31 days');
  PERFORM pg_temp.chk('U-3 only the old anonymous run is deleted', public.flows_anonymous_purge()::text, '1');

  -- L-1 ----------------------------------------------------------------------
  PERFORM pg_temp.chk('L-1 Leads count flow', (SELECT count(*) FILTER (WHERE fs_flow) > 0 FROM public.leads_filter_scan('{}'::jsonb))::text, 'true');
  PERFORM pg_temp.as_user(v_growth);
  v_hist := public.crm_history(v_card, 'flows', NULL, NULL, 50);
  PERFORM pg_temp.chk('L-1 History''s Flows filter shows the responses',
    (SELECT count(*) FILTER (WHERE it->>'kind' = 'flow') > 0 AND bool_and(it->>'filter' = 'flows') FROM jsonb_array_elements(v_hist->'items') it)::text, 'true');
  PERFORM pg_temp.as_user(v_web);
  PERFORM pg_temp.chk('L-1 admin_form_archive refuses a flow', split_part(pg_temp.st(format('SELECT public.admin_form_archive(%L)', v_flow)), ' ', 2), 'flow_use_set_status');
  r := public.admin_form_duplicate(v_flow);
  PERFORM pg_temp.chk('L-1 duplicate copies a flow as a draft flow, without its own page',
    (SELECT kind || '|' || status || '|' || (draft->'entry_points' @> '[{"kind":"own_page"}]')::text FROM public.forms WHERE id = (r->>'id')::uuid), 'flow|draft|false');

  -- A-1 ----------------------------------------------------------------------
  INSERT INTO public.ad_match_contexts (subject_type, subject_id, gbraid, surface, ad_tracking_opt_out)
  VALUES ('lead', 'form:' || (SELECT id FROM public.form_submissions WHERE idempotency_key = v_k1), 'GBRAIDabc123456', 'web', false);
  PERFORM pg_temp.chk('A-1 gbraid makes the card an ad card', (public.crm_4847_ad_subject(v_card)->>'subject_id' IS NOT NULL)::text, 'true');
  DELETE FROM public.crm_qualified_leads WHERE record_id = v_card;
  PERFORM pg_temp.chk('A-1 the A grade is queued for HostQualifiedLead once the context exists',
    public.flows_qualified_lead_queue((SELECT id FROM public.form_submissions WHERE idempotency_key = v_k1))::text || '|' ||
    public.flows_qualified_lead_queue((SELECT id FROM public.form_submissions WHERE idempotency_key = v_k1))::text, '1|0');
  PERFORM pg_temp.chk('A-1 adversarial: bad gbraid refused', left(pg_temp.st($q$INSERT INTO public.ad_match_contexts (subject_type, subject_id, gbraid, surface) VALUES ('lead', 'x-m52', 'bad id', 'web')$q$), 5), '23514');

  -- Grants -------------------------------------------------------------------
  PERFORM pg_temp.chk('grants: anon cannot run a step', has_function_privilege('anon', 'public.flows_step(jsonb)', 'EXECUTE')::text, 'false');
  PERFORM pg_temp.chk('grants: signed-in cannot run a step', has_function_privilege('authenticated', 'public.flows_step(jsonb)', 'EXECUTE')::text, 'false');
  PERFORM pg_temp.chk('grants: signed-in cannot make cards', has_function_privilege('authenticated', 'public.flows_card_for_response(uuid,uuid)', 'EXECUTE')::text, 'false');
END
$t$;

-- BN-1 -------------------------------------------------------------------------
DO $t$
DECLARE
  v_web constant uuid := '48475200-0000-4000-a000-000000000001';
  v_def jsonb; v_flow uuid; v_ver uuid; v_card uuid; v_k uuid := gen_random_uuid();
BEGIN
  v_def := pg_temp.with_grade('{"schema":"flow/1","steps":[{"id":"about_you","type":"details","card":"hosts","next":"done","fields":[{"key":"whatsapp"},{"key":"email"},{"key":"name"},{"key":"business"}]},{"id":"done","type":"page","blocks":[{"type":"heading","text":"Thanks"}]}],"design":{},"entry_points":[],"tracking":{}}'::jsonb);
  INSERT INTO public.forms (key, name, audience, kind, draft, new_card_owner_rule, created_by, updated_by)
  VALUES ('m52-bn', 'M52 business name', 'host', 'flow', v_def, 'up_for_grabs', v_web, v_web) RETURNING id INTO v_flow;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by, publish_reason)
  VALUES (v_flow, 1, v_def, repeat('f', 64), v_web, 'M52 BN test') RETURNING id INTO v_ver;
  UPDATE public.forms SET status = 'live', live_version_id = v_ver WHERE id = v_flow;
  PERFORM pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', v_k, 'step_id', 'about_you', 'entry_point', 'own_page',
    'contact', '{"name":"Kemi Adeyemi","email":"kemi@harmattan-bn.org"}'::jsonb, 'answers', '{"business":"Harmattan Club"}'::jsonb, 'page_path', '/schedule'));
  SELECT s.crm_record_id INTO v_card FROM public.form_submissions s WHERE s.form_id = v_flow AND s.email = 'kemi@harmattan-bn.org';
  PERFORM pg_temp.chk('BN-1 the About you business name is on the new host card',
    (SELECT c.business_name FROM public.crm_records c WHERE c.id = v_card), 'Harmattan Club');
  PERFORM pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'own_page',
    'contact', '{"name":"Kemi Adeyemi","email":"kemi@harmattan-bn.org"}'::jsonb, 'answers', '{"business":"Something Else"}'::jsonb, 'page_path', '/schedule'));
  PERFORM pg_temp.chk('BN-1 a matched card keeps the name it has',
    (SELECT c.business_name FROM public.crm_records c WHERE c.id = v_card), 'Harmattan Club');
END
$t$;

-- BN-2 -------------------------------------------------------------------------
DO $t$
DECLARE
  v_web constant uuid := '48475200-0000-4000-a000-000000000001';
  v_def jsonb; v_flow uuid; v_ver uuid; v_card1 uuid; v_card2 uuid; v_sub2 uuid; v_k2 uuid := gen_random_uuid();
  v_cal text; v_bk uuid; r jsonb;
BEGIN
  SELECT b.key INTO v_cal FROM public.booking_scheduler_profiles b WHERE b.audience = 'host' ORDER BY b.key LIMIT 1;
  v_def := pg_temp.with_grade('{"schema":"flow/1","steps":[{"id":"about_you","type":"details","card":"hosts","next":"done","fields":[{"key":"whatsapp"},{"key":"email"},{"key":"name"},{"key":"business"}]},{"id":"done","type":"page","blocks":[{"type":"heading","text":"Thanks"}]}],"design":{},"entry_points":[],"tracking":{}}'::jsonb);
  INSERT INTO public.forms (key, name, audience, kind, draft, new_card_owner_rule, created_by, updated_by)
  VALUES ('m52-bn2', 'M52 same name', 'host', 'flow', v_def, 'up_for_grabs', v_web, v_web) RETURNING id INTO v_flow;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by, publish_reason)
  VALUES (v_flow, 1, v_def, repeat('e', 64), v_web, 'M52 BN-2 test') RETURNING id INTO v_ver;
  UPDATE public.forms SET status = 'live', live_version_id = v_ver WHERE id = v_flow;
  PERFORM pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'own_page',
    'contact', '{"name":"Ada Okafor","email":"ada.one@harmattan-bn2.org","phone_e164":"+2348030000101","phone_country":"NG"}'::jsonb,
    'answers', '{"business":"Harmattan Club"}'::jsonb, 'page_path', '/schedule'));
  SELECT s.crm_record_id INTO v_card1 FROM public.form_submissions s WHERE s.form_id = v_flow AND s.email = 'ada.one@harmattan-bn2.org';
  r := pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', v_k2, 'step_id', 'about_you', 'entry_point', 'own_page',
    'contact', '{"name":"Ada Okafor","email":"ada.two@harmattan-bn2.org","phone_e164":"+2348030000202","phone_country":"NG"}'::jsonb,
    'answers', '{"business":"Harmattan Club"}'::jsonb, 'page_path', '/schedule'));
  SELECT s.id, s.crm_record_id INTO v_sub2, v_card2 FROM public.form_submissions s WHERE s.form_id = v_flow AND s.email = 'ada.two@harmattan-bn2.org';
  PERFORM pg_temp.chk('BN-2 the first Ada Okafor has a card with the business',
    (SELECT c.business_name FROM public.crm_records c WHERE c.id = v_card1), 'Harmattan Club');
  PERFORM pg_temp.chk('BN-2 the second Ada Okafor (another email) is routed, not failed',
    (SELECT routing_status FROM public.form_submissions WHERE id = v_sub2), 'routed');
  PERFORM pg_temp.chk('BN-2 the second response has its own card (a name alone never matches)',
    (v_card2 IS NOT NULL AND v_card2 <> v_card1)::text, 'true');
  PERFORM pg_temp.chk('BN-2 History on the second card says the business was not filled in',
    (SELECT count(*)::text FROM public.crm_activity a WHERE a.record_id = v_card2 AND a.body LIKE 'Said their business is Harmattan Club.%'), '1');
  INSERT INTO public.book_call_leads (social_platform, social_url, icp, booking_key, audience, email, name, call_at, status, form_submission_id, scheduler_key)
  VALUES ('instagram', 'https://instagram.com/m52bn2', 'events', 'm52-bk-bn2', 'host', 'ada.two@harmattan-bn2.org', 'Ada Okafor',
          now() + interval '2 days', 'booked', v_sub2, v_cal) RETURNING id INTO v_bk;
  PERFORM pg_temp.chk('BN-2 the booking inside the second response links that card',
    COALESCE((SELECT record_id::text FROM public.crm_record_demos WHERE booking_id = v_bk), 'no card linked'), COALESCE(v_card2::text, 'the response has no card'));
END
$t$;

-- BN-3 -------------------------------------------------------------------------
-- Retest 2 P3-5: the bracketed retry after a name clash must never land on a card by name. "Bea Adeyemi" exists, and
-- another Bea Adeyemi card exists under "Bea Adeyemi (bea.two@harmattan-bn3.org)" (M29 keeps the person as the title and
-- the bracketed name as its business: exactly what the retry would make) holding ANOTHER email. A response from Bea Adeyemi with
-- bea.two@harmattan-bn3.org matches neither by email or phone, so it is a new person: her own card, routed.
DO $t$
DECLARE
  v_web constant uuid := '48475200-0000-4000-a000-000000000001';
  v_def jsonb; v_flow uuid; v_ver uuid; v_first uuid; v_decoy uuid; v_card uuid; v_sub uuid; r jsonb;
BEGIN
  v_def := pg_temp.with_grade('{"schema":"flow/1","steps":[{"id":"about_you","type":"details","card":"hosts","next":"done","fields":[{"key":"whatsapp"},{"key":"email"},{"key":"name"}]},{"id":"done","type":"page","blocks":[{"type":"heading","text":"Thanks"}]}],"design":{},"entry_points":[],"tracking":{}}'::jsonb);
  INSERT INTO public.forms (key, name, audience, kind, draft, new_card_owner_rule, created_by, updated_by)
  VALUES ('m52-bn3', 'M52 bracketed name', 'host', 'flow', v_def, 'up_for_grabs', v_web, v_web) RETURNING id INTO v_flow;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by, publish_reason)
  VALUES (v_flow, 1, v_def, repeat('f', 64), v_web, 'M52 BN-3 test') RETURNING id INTO v_ver;
  UPDATE public.forms SET status = 'live', live_version_id = v_ver WHERE id = v_flow;
  r := public.crm_record_create_core('hosts', jsonb_build_object('name', 'Bea Adeyemi', 'contact', 'Bea Adeyemi', 'channel', 'email',
         'source', public.flows_entry_source('own_page'), 'owners', '[]'::jsonb,
         'identifiers', '[{"kind":"email","value":"bea.one@harmattan-bn3.org"}]'::jsonb), 'flows@usemingla.com', 'flow-m52-bn3');
  v_first := (r->'record'->>'id')::uuid;
  r := public.crm_record_create_core('hosts', jsonb_build_object('name', 'Bea Adeyemi (bea.two@harmattan-bn3.org)', 'contact', 'Bea Adeyemi', 'channel', 'email',
         'source', public.flows_entry_source('own_page'), 'owners', '[]'::jsonb,
         'identifiers', '[{"kind":"email","value":"bea.decoy@harmattan-bn3.org"}]'::jsonb), 'flows@usemingla.com', 'flow-m52-bn3');
  v_decoy := (r->'record'->>'id')::uuid;
  PERFORM pg_temp.chk('BN-3 both fixture cards exist', (v_first IS NOT NULL AND v_decoy IS NOT NULL)::text, 'true');
  PERFORM pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'ad',
    'contact', '{"name":"Bea Adeyemi","email":"bea.two@harmattan-bn3.org"}'::jsonb, 'answers', '{}'::jsonb, 'page_path', '/schedule'));
  SELECT s.id, s.crm_record_id INTO v_sub, v_card FROM public.form_submissions s WHERE s.form_id = v_flow AND s.email = 'bea.two@harmattan-bn3.org';
  PERFORM pg_temp.chk('BN-3 the response is routed to a card it made, never noted on an existing one',
    (SELECT routing_status || '/' || COALESCE(card_action, '-') FROM public.form_submissions WHERE id = v_sub), 'routed/made');
  PERFORM pg_temp.chk('BN-3 the response is not attached to the card titled with its name and email',
    (v_card IS DISTINCT FROM v_decoy)::text, 'true');
  PERFORM pg_temp.chk('BN-3 nor to the card with its name alone', (v_card IS DISTINCT FROM v_first)::text, 'true');
  PERFORM pg_temp.chk('BN-3 its card holds its email',
    (SELECT count(*)::text FROM public.crm_record_identifiers i WHERE i.record_id = v_card AND i.kind = 'email'
        AND i.value_key = public.crm_ident_key('email', 'bea.two@harmattan-bn3.org')), '1');
  PERFORM pg_temp.chk('BN-3 the other card gained no History from this response',
    (SELECT count(*)::text FROM public.crm_activity a WHERE a.record_id = v_decoy AND a.body LIKE '%M52 bracketed name%'), '0');
  PERFORM pg_temp.chk('HW-1 History names the way they came in words, never its key',
    (SELECT string_agg(a.body, ' | ') FROM public.crm_activity a WHERE a.record_id = v_card AND a.body LIKE 'Came through the flow%'),
    'Came through the flow ''M52 bracketed name'' (Meta ad).');
  PERFORM pg_temp.chk('BN-3 the other card gained no pipeline row or identifier',
    (SELECT count(*)::text FROM public.crm_record_identifiers i WHERE i.record_id = v_decoy), '1');
END
$t$;

-- TW-1..TW-7 -------------------------------------------------------------------
-- Final gate 3 P2-F4-4: two people with one name each keep their real name as the card title (never a phone or a random
-- mark); a hidden twin mark keeps the live-name key unique; a returning person still lands on her own card; staff see the
-- pair as a possible duplicate; the name rule is unchanged for everyone but a flow.
DO $t$
DECLARE
  v_web constant uuid := '48475200-0000-4000-a000-000000000001';
  v_def jsonb; v_flow uuid; v_ver uuid; v_first uuid; v_c1 uuid; v_c2 uuid; v_c3 uuid; r jsonb;
BEGIN
  v_def := pg_temp.with_grade('{"schema":"flow/1","steps":[{"id":"about_you","type":"details","card":"hosts","next":"done","fields":[{"key":"whatsapp"},{"key":"email"},{"key":"name"}]},{"id":"done","type":"page","blocks":[{"type":"heading","text":"Thanks"}]}],"design":{},"entry_points":[],"tracking":{}}'::jsonb);
  INSERT INTO public.forms (key, name, audience, kind, draft, new_card_owner_rule, created_by, updated_by)
  VALUES ('m52-tw', 'M52 twins', 'host', 'flow', v_def, 'up_for_grabs', v_web, v_web) RETURNING id INTO v_flow;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by, publish_reason)
  VALUES (v_flow, 1, v_def, repeat('f', 64), v_web, 'M52 TW test') RETURNING id INTO v_ver;
  UPDATE public.forms SET status = 'live', live_version_id = v_ver WHERE id = v_flow;
  r := public.crm_record_create_core('hosts', jsonb_build_object('name', 'Kemi Adebayo', 'contact', 'Kemi Adebayo', 'channel', 'email',
         'source', 'website', 'owners', '[]'::jsonb,
         'identifiers', '[{"kind":"email","value":"kemi.one@lantern-tw.org"}]'::jsonb), 'seth.tw@example.test', NULL);
  v_first := (r->'record'->>'id')::uuid;
  PERFORM pg_temp.chk('TW-0 the first Kemi card exists', (v_first IS NOT NULL)::text, 'true');

  -- TW-1 a second Kemi (another email and a phone): her own card, titled by her name only.
  PERFORM pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'own_page',
    'contact', '{"name":"Kemi Adebayo","email":"kemi.two@lantern-tw.org","phone_e164":"+2348030005501","phone_country":"NG"}'::jsonb,
    'answers', '{}'::jsonb, 'page_path', '/schedule'));
  SELECT s.crm_record_id INTO v_c1 FROM public.form_submissions s WHERE s.form_id = v_flow AND s.email = 'kemi.two@lantern-tw.org';
  PERFORM pg_temp.chk('TW-1 a second person with the name gets her own routed card',
    (SELECT routing_status || '/' || COALESCE(card_action, '-') FROM public.form_submissions WHERE form_id = v_flow AND email = 'kemi.two@lantern-tw.org')
      || '/' || (v_c1 IS DISTINCT FROM v_first)::text, 'routed/made/true');
  PERFORM pg_temp.chk('TW-1 her card''s title is her name only (no phone, no mark)', (SELECT name FROM public.crm_records WHERE id = v_c1), 'Kemi Adebayo');
  PERFORM pg_temp.chk('TW-1 only her card carries the hidden twin mark',
    (SELECT string_agg((name_twin IS NOT NULL)::text, ',' ORDER BY created_at) FROM public.crm_records WHERE id IN (v_first, v_c1)), 'false,true');

  -- TW-2 a third Kemi (email only): a third card, also titled by her name.
  PERFORM pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'ad',
    'contact', '{"name":"Kemi Adebayo","email":"kemi.three@lantern-tw.org"}'::jsonb, 'answers', '{}'::jsonb, 'page_path', '/schedule'));
  SELECT s.crm_record_id INTO v_c2 FROM public.form_submissions s WHERE s.form_id = v_flow AND s.email = 'kemi.three@lantern-tw.org';
  PERFORM pg_temp.chk('TW-2 two same-name newcomers never share a card, and every title is the name',
    (v_c2 IS NOT NULL AND v_c2 NOT IN (v_first, v_c1))::text || '|' ||
    (SELECT string_agg(DISTINCT name, ',') FROM public.crm_records WHERE id IN (v_first, v_c1, v_c2)), 'true|Kemi Adebayo');

  -- TW-3 the second Kemi comes back by phone (new email) and by email (other letters case, no phone): her own card.
  PERFORM pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'own_page',
    'contact', '{"name":"Kemi Adebayo","email":"kemi.new@lantern-tw.org","phone_e164":"+2348030005501","phone_country":"NG"}'::jsonb, 'answers', '{}'::jsonb, 'page_path', '/schedule'));
  PERFORM pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'own_page',
    'contact', '{"name":"Kemi A.","email":"KEMI.TWO@lantern-tw.org"}'::jsonb, 'answers', '{}'::jsonb, 'page_path', '/schedule'));
  PERFORM pg_temp.chk('TW-3 a returning person by phone or by email lands on her own card',
    (SELECT string_agg(DISTINCT s.crm_record_id::text, ',') FROM public.form_submissions s
      WHERE s.form_id = v_flow AND s.email IN ('kemi.two@lantern-tw.org', 'kemi.new@lantern-tw.org')), v_c1::text);
  PERFORM pg_temp.chk('TW-3 and makes no new card', (SELECT count(*)::text FROM public.crm_records WHERE name = 'Kemi Adebayo' AND deleted_at IS NULL), '3');

  -- TW-4 staff see "Possible duplicate": each twin pairs with its namesake (also a free-tool twin).
  PERFORM pg_temp.chk('TW-4 the twin pairs with the first Kemi as a possible duplicate',
    (SELECT string_agg(DISTINCT reason, ',') FROM public.crm_duplicate_candidates('hosts', v_c1) d WHERE v_first IN (d.a_id, d.b_id)), 'similar_name');
  PERFORM pg_temp.graded_step(jsonb_build_object('form_id', v_flow, 'response_key', gen_random_uuid(), 'step_id', 'about_you', 'entry_point', 'tool_report',
    'contact', '{"name":"Kemi Adebayo","email":"kemi.tool@lantern-tw.org"}'::jsonb, 'answers', '{}'::jsonb, 'page_path', '/tools/venues'));
  SELECT s.crm_record_id INTO v_c3 FROM public.form_submissions s WHERE s.form_id = v_flow AND s.email = 'kemi.tool@lantern-tw.org';
  PERFORM pg_temp.chk('TW-4 a free-tool twin still pairs with its namesake',
    (SELECT count(*)::text FROM public.crm_duplicate_candidates('hosts', v_c3) d WHERE v_first IN (d.a_id, d.b_id)), '1');

  -- TW-5 every reader shows the name only: the card and list json, the email tokens; the hidden mark is in none of them.
  PERFORM pg_temp.chk('TW-5 the card json and the list json carry the name, never the mark',
    (SELECT (public.crm_record_json(c)->>'name') || '|' || (public.crm_record_lite_json(c)->>'name') || '|'
            || (public.crm_record_json(c) ? 'name_twin')::text || '|' || (public.crm_record_lite_json(c) ? 'name_twin')::text
       FROM public.crm_records c WHERE c.id = v_c1), 'Kemi Adebayo|Kemi Adebayo|false|false');
  r := public.crm_4847_card_tokens(v_c1, 'hosts', NULL, NULL);
  PERFORM pg_temp.chk('TW-5 emails greet her as Kemi / Kemi Adebayo', (r->'values'->>'first_name') || '|' || (r->'values'->>'name'), 'Kemi|Kemi Adebayo');
  PERFORM pg_temp.chk('TW-5 no live card title carries a bracketed contact or a mark from a flow',
    (SELECT count(*)::text FROM public.crm_records WHERE deleted_at IS NULL AND name LIKE 'Kemi Adebayo (%'), '0');

  -- TW-6 the name rule is unchanged for everyone but a flow: a person adding the name again gets the duplicate answer;
  -- a person cannot ask for the twin mark; the table still refuses a second plain card with the name.
  r := public.crm_record_create_core('hosts', jsonb_build_object('name', 'Kemi Adebayo', 'owners', '[]'::jsonb), 'seth.tw@example.test', NULL);
  PERFORM pg_temp.chk('TW-6 a person adding the name gets the duplicate answer', (r->>'status') || '/' || (r->>'reason'), 'duplicate/name');
  PERFORM pg_temp.chk('TW-6 a person cannot ask for a twin',
    left(pg_temp.st($q$SELECT public.crm_record_create_core('hosts', '{"name":"Kemi Adebayo","name_twin":true,"owners":[]}'::jsonb, 'seth.tw@example.test', NULL)$q$), 5), '22023');
  PERFORM pg_temp.chk('TW-6 nor a flow-looking actor that is not the flow (no flow- channel)',
    left(pg_temp.st($q$SELECT public.crm_record_create_core('hosts', '{"name":"Kemi Adebayo","name_twin":true,"owners":[]}'::jsonb, 'flows@usemingla.com', NULL)$q$), 5), '22023');
  PERFORM pg_temp.chk('TW-6 the table refuses a second plain card with the name',
    left(pg_temp.st($q$INSERT INTO public.crm_records (pipeline, name, stage, created_by, updated_by) VALUES ('hosts', 'kemi adebayo', 'prospect', 'x', 'x')$q$), 5), '23505');
  -- TW-7 the hidden mark is not for anyone signed in to read or write directly.
  PERFORM pg_temp.chk('TW-7 signed-in people cannot write the mark',
    has_column_privilege('authenticated', 'public.crm_records', 'name_twin', 'UPDATE')::text || '|' || has_column_privilege('anon', 'public.crm_records', 'name_twin', 'SELECT')::text,
    'false|false');
END
$t$;

-- US-1..US-4 -------------------------------------------------------------------
-- Final gate 3 follow-up: the unfinished-form sweep's card for a person whose name another live card holds is titled by
-- the real name (never "Name (phone or email)"), carries the hidden twin mark, holds the person's contacts, is paired
-- as a possible duplicate, and never lands on the namesake's card. Only the sweep's system channel may ask for a twin.
DO $t$
DECLARE
  c_sys constant uuid := '48475200-0000-4000-a000-0000000000fe';
  v_def jsonb; v_form uuid; v_ver uuid; v_first uuid; v_ses uuid; v_card uuid; r jsonb;
BEGIN
  v_def := jsonb_build_object('v', 1, 'audience', 'host',
             'fields', '[{"key":"name","type":"name","label":"Your name","required":true},{"key":"email","type":"email","label":"Email","required":true},{"key":"phone","type":"phone","label":"WhatsApp","required":true}]'::jsonb,
             'ads', '{"lead_on":true,"goal":"none"}'::jsonb, 'routing', '{"card":{"on":true}}'::jsonb, 'capture', '{"unfinished":true}'::jsonb);
  INSERT INTO public.forms (key, name, audience, status, draft, created_by, updated_by) VALUES ('m52-us', 'M52 sweep twins', 'host', 'draft', v_def, c_sys, c_sys) RETURNING id INTO v_form;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by)
  VALUES (v_form, 1, v_def, encode(sha256(convert_to(v_def::text, 'UTF8')), 'hex'), c_sys) RETURNING id INTO v_ver;
  UPDATE public.forms SET status = 'live', live_version_id = v_ver WHERE id = v_form;
  r := public.crm_record_create_core('hosts', jsonb_build_object('name', 'Yemi Ade', 'contact', 'Yemi Ade', 'channel', 'email', 'owners', '[]'::jsonb,
         'identifiers', '[{"kind":"email","value":"yemi.one@lantern-us.org"}]'::jsonb), 'seth.us@example.test', NULL);
  v_first := (r->'record'->>'id')::uuid;
  INSERT INTO public.form_sessions (form_id, form_version_id, session_key, name, email, phone_e164, status, unfinished_at, answered_count, field_count, page_path)
  VALUES (v_form, v_ver, gen_random_uuid(), 'Yemi Ade', 'yemi.two@lantern-us.org', '+2348030006601', 'unfinished', now(), 2, 3, '/apply/m52-us') RETURNING id INTO v_ses;
  v_card := public.forms_session_make_card(v_ses);
  -- [TEST-MOD #4847] M60 (spec: the sweep links only, it never makes a card): an unfinished session whose name another
  -- card holds lands on no card at all (a name alone never matches), and the namesake's card gains nothing.
  PERFORM pg_temp.chk('US-1 the sweep never lands on the namesake''s card and makes none',
    (v_card IS NULL)::text || '|' || (SELECT (crm_record_id IS NULL)::text FROM public.form_sessions WHERE id = v_ses)
      || '|' || (SELECT count(*)::text FROM public.crm_records WHERE name = 'Yemi Ade' AND deleted_at IS NULL), 'true|true|1');
  PERFORM pg_temp.chk('US-2 the namesake''s card keeps only its own contacts',
    (SELECT count(*)::text FROM public.crm_record_identifiers WHERE record_id = v_first), '1');
  PERFORM pg_temp.chk('US-3 the session waits in Responses with no card (a classic form has no graded step: response only)',
    (SELECT l.state || '|' || (l.record_id IS NULL)::text FROM public.card_links l WHERE l.source_table = 'form_sessions' AND l.source_id = v_ses), 'response_only|true');
  PERFORM pg_temp.chk('US-4 a system actor on another channel cannot ask for a twin',
    left(pg_temp.st($q$SELECT public.crm_record_create_core('hosts', '{"name":"Yemi Ade","name_twin":true,"owners":[]}'::jsonb, 'system@usemingla.com', 'agent')$q$), 5), '22023');
END
$t$;

DO $r$
DECLARE v_fail integer; v_all integer; v_lines text;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO v_fail, v_all FROM m52_results;
  IF v_fail > 0 THEN
    SELECT string_agg(format('FAIL %s: %s', label, detail), E'\n' ORDER BY seq) INTO v_lines FROM m52_results WHERE NOT ok;
    RAISE EXCEPTION E'ISSUE-4847 M52: % of % checks failed\n%', v_fail, v_all, v_lines;
  END IF;
  RAISE WARNING 'ISSUE-4847 M52: % of % checks passed', v_all, v_all;
END
$r$;

ROLLBACK;
