-- MINGLA-INVARIANT: I-4847-FORM-MOVE-SAME-FOR-VISITORS | issue #4847 | a form moved to Flows keeps its id, slug, submissions, sessions and form version; while Flows is off (or the flow is not in use) site_public_forms serves it exactly as before, and its flow's About you asks the same fields in the same order with the same design.
-- MINGLA-INVARIANT: I-4847-FORM-MOVE-ALL-OR-NOTHING | issue #4847 | a form whose move would lose something stays kind 'form', unchanged, with its reason in flows_form_moves; the move is idempotent.
-- MINGLA-INVARIANT: I-4847-FLOWS-SWITCH-OFF | issue #4847 | ops_settings flows_runtime_on starts off, no RPC can write it, and while it is off no flow is served or answered.
-- issue #4847 M56 (20290207104847_issue_4847_m56_flows_migrate_forms.sql), Flows build stage S6. Run after the full chain on PostgreSQL 17.
--
--   S-1..S-3  The switch: off, no RPC writes it, Admin reads it (staff only)
--   M-1..M-9  A moved form: same id, key, version, slug, submissions and sessions; the same projection while off; the flow's
--             About you is the form's own fields (same order, words, design); books_as; refused while off; answered when on
--   L-1..L-2  Forms that would lose something stay forms, unchanged, with reasons (never half-moved)
--   I-1       A second run changes nothing
--   R-1..R-4  Runtime rules: old submissions stay form rows (lead source, no flow follow-up, old sessions kept), publish
--             of a moved form keeps the form version live
--   N-1..N-3  The new flows: /schedule (Route by grade, Start free, Welcome, never /start), Creators and Locals calls
--   N-5       final test P1-3: the new flows carry their old pages' words, never an empty design or the internal name
--   Q-1       scheduler_qualify never sends grade C to /start
--   MN-1..MN-3 final gate 3 P1-F4-3: a moved form's name is optional behind a link with a known card and required
--             otherwise; a refused answer names its field (fails on revert: the form_fields check without the card rule)
--
-- FAILS-ON-REVERT: on the chain without M56 the suite fails at once (flows_s6_migrate_forms missing).
BEGIN;
SET LOCAL client_min_messages = warning;

CREATE TEMP TABLE m56_results (seq serial, label text, ok boolean, detail text);
GRANT ALL ON m56_results TO PUBLIC;
GRANT ALL ON SEQUENCE m56_results_seq_seq TO PUBLIC;
CREATE FUNCTION pg_temp.chk(p_label text, p_got text, p_want text) RETURNS void LANGUAGE sql AS $fn$
  INSERT INTO m56_results (label, ok, detail) VALUES (p_label, p_got IS NOT DISTINCT FROM p_want, format('got %s, want %s', p_got, p_want))
$fn$;
CREATE FUNCTION pg_temp.st(p_sql text) RETURNS text LANGUAGE plpgsql AS $fn$
BEGIN
  EXECUTE p_sql;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLERRM;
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
  v_web   constant uuid := '48475600-0000-4000-a000-000000000001';
  c_sys   constant uuid := '48475600-0000-4000-a000-0000000000ff';
  v_fields jsonb; v_design jsonb; v_def jsonb; v_a uuid; v_av uuid; v_b uuid; v_bv uuid; v_c uuid; v_cv uuid; v_d uuid; v_e uuid; v_f uuid;
  v_before jsonb; v_after jsonb; v_r jsonb; v_snap1 text; v_snap2 text; v_x text; v_n integer; v_flowv uuid; v_sched jsonb; v_sub uuid;
  v_draft_c jsonb; v_ses uuid;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_web, 'm56-web@mingla-fixture.org', now());
  INSERT INTO public.admin_team_members (email, role, status, accepted_at) VALUES ('m56-web@mingla-fixture.org', 'website', 'active', now());

  -- S-1..S-3: the switch ---------------------------------------------------------------------------------------------
  PERFORM pg_temp.chk('S-1 the switch starts off', (SELECT value->>'on' FROM public.ops_settings WHERE key = 'flows_runtime_on'), 'false');
  PERFORM pg_temp.as_user(v_web);
  PERFORM pg_temp.chk('S-2 no RPC writes the switch',
    (pg_temp.st($$SELECT public.ops_setting_set('flows_runtime_on', '{"on": true}'::jsonb)$$) <> 'ok')::text, 'true');
  v_r := public.flows_switch_state();
  PERFORM pg_temp.chk('S-3 Admin reads it off, with who can switch it', (v_r->>'on') || '|' || (position('Seth' IN v_r->>'who') > 0)::text, 'false|true');

  -- Fixtures: forms as Forms made them ------------------------------------------------------------------------------
  v_fields := '[{"key":"name","type":"name","label":"Your name","required":true},
                {"key":"email","type":"email","label":"Email","required":true},
                {"key":"phone","type":"phone","label":"WhatsApp","required":false},
                {"key":"what","type":"single","label":"What do you host?","required":true,"options":["Parties","Dinners"]},
                {"key":"tips","type":"consent","label":"Send me tips. Optional.","required":false}]';
  v_design := '{"layout":"page","head":"Host with us","em":"tonight","send":"Send it","phone_steps":true}';
  v_def := jsonb_build_object('v', 1, 'audience', 'host', 'fields', v_fields, 'design', v_design,
             'own_page', jsonb_build_object('on', true, 'slug', 'm56-host-night', 'h', 'Host night'),
             'ads', jsonb_build_object('lead_on', true, 'goal', 'none'),
             'routing', jsonb_build_object('card', jsonb_build_object('on', true, 'pipeline', 'hosts'), 'owner', jsonb_build_object('mode', 'unassigned')),
             'after_submit', jsonb_build_object('action', 'thank_you'), 'capture', jsonb_build_object('unfinished', true));
  INSERT INTO public.forms (key, name, audience, status, draft, created_by, updated_by) VALUES ('m56-host-night', 'M56 host night', 'host', 'draft', v_def, c_sys, c_sys) RETURNING id INTO v_a;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by)
  VALUES (v_a, 1, v_def, encode(sha256(convert_to(v_def::text, 'UTF8')), 'hex'), c_sys) RETURNING id INTO v_av;
  UPDATE public.forms SET status = 'live', live_version_id = v_av WHERE id = v_a;
  INSERT INTO public.form_page_slugs (slug, form_id) VALUES ('m56-host-night', v_a);
  INSERT INTO public.form_submissions (form_id, form_version_id, lead_label, idempotency_key, email, name, answers, page_path, placement, ads_allowed)
  VALUES (v_a, v_av, 'host', gen_random_uuid(), 'ada@m56.example.org', 'Ada Obi', '{"name":"Ada Obi","email":"ada@m56.example.org","what":"Parties"}', '/apply/m56-host-night', 'form_page', false),
         (v_a, v_av, 'host', gen_random_uuid(), 'bola@m56.example.org', 'Bola Ade', '{"name":"Bola Ade","email":"bola@m56.example.org","what":"Dinners"}', '/apply/m56-host-night', 'form_page', false);
  SELECT id INTO v_sub FROM public.form_submissions WHERE form_id = v_a ORDER BY created_at LIMIT 1;
  UPDATE public.form_submissions SET updated_at = now() - interval '2 hours' WHERE form_id = v_a;
  INSERT INTO public.form_sessions (form_id, form_version_id, session_key, created_at, last_activity_at)
  VALUES (v_a, v_av, gen_random_uuid(), now() - interval '40 days', now() - interval '40 days') RETURNING id INTO v_ses;

  -- B: books a call (Host demo calendar, books as events).
  v_def := jsonb_build_object('v', 1, 'audience', 'host', 'fields', '[{"key":"name","type":"name","label":"Name","required":true},{"key":"email","type":"email","label":"Email","required":true}]'::jsonb,
             'ads', jsonb_build_object('lead_on', false, 'goal', 'call_booked'), 'routing', jsonb_build_object('card', jsonb_build_object('on', true, 'pipeline', 'hosts')),
             'after_submit', jsonb_build_object('action', 'book_call', 'scheduler_key', 'host-demo', 'booking_defaults', jsonb_build_object('icp', 'events')));
  INSERT INTO public.forms (key, name, audience, status, draft, created_by, updated_by) VALUES ('m56-book', 'M56 book', 'host', 'draft', v_def, c_sys, c_sys) RETURNING id INTO v_b;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by)
  VALUES (v_b, 1, v_def, encode(sha256(convert_to(v_def::text, 'UTF8')), 'hex'), c_sys) RETURNING id INTO v_bv;
  UPDATE public.forms SET status = 'live', live_version_id = v_bv WHERE id = v_b;

  -- C: grades inside the form (a qualifier field) -> stays a form.
  v_def := jsonb_build_object('v', 1, 'audience', 'host', 'fields', '[{"key":"name","type":"name","label":"Name","required":true},{"key":"email","type":"email","label":"Email","required":true},{"key":"q","type":"qualifier","label":"A few questions","required":true,"mode":"fixed","icp":"event_organizer"}]'::jsonb,
             'ads', jsonb_build_object('lead_on', true, 'goal', 'none'), 'routing', jsonb_build_object('card', jsonb_build_object('on', true)));
  INSERT INTO public.forms (key, name, audience, status, draft, created_by, updated_by) VALUES ('m56-graded', 'M56 graded', 'host', 'draft', v_def, c_sys, c_sys) RETURNING id INTO v_c;
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by)
  VALUES (v_c, 1, v_def, encode(sha256(convert_to(v_def::text, 'UTF8')), 'hex'), c_sys) RETURNING id INTO v_cv;
  UPDATE public.forms SET status = 'live', live_version_id = v_cv WHERE id = v_c;
  v_draft_c := v_def;
  -- D: email optional -> stays a form. E: a named rotation of owners -> stays a form. F: a draft never published -> moves.
  INSERT INTO public.forms (key, name, audience, status, draft, created_by, updated_by) VALUES
    ('m56-no-email', 'M56 no email', 'host', 'draft', jsonb_build_object('v', 1, 'audience', 'host', 'fields', '[{"key":"name","type":"name","label":"Name","required":true},{"key":"email","type":"email","label":"Email","required":false}]'::jsonb, 'ads', '{"lead_on":true,"goal":"none"}'::jsonb, 'routing', '{"card":{"on":false}}'::jsonb), c_sys, c_sys)
    RETURNING id INTO v_d;
  INSERT INTO public.forms (key, name, audience, status, draft, created_by, updated_by) VALUES
    ('m56-rotation', 'M56 rotation', 'host', 'draft', jsonb_build_object('v', 1, 'audience', 'host', 'fields', '[{"key":"email","type":"email","label":"Email","required":true}]'::jsonb, 'ads', '{"lead_on":true,"goal":"none"}'::jsonb, 'routing', '{"card":{"on":true},"owner":{"mode":"round_robin","emails":["a@usemingla.com","b@usemingla.com"]}}'::jsonb), c_sys, c_sys)
    RETURNING id INTO v_e;
  INSERT INTO public.forms (key, name, audience, status, draft, created_by, updated_by) VALUES
    ('m56-draft', 'M56 draft', 'creator', 'draft', jsonb_build_object('v', 1, 'audience', 'creator', 'fields', '[{"key":"email","type":"email","label":"Email","required":true}]'::jsonb, 'ads', '{"lead_on":true,"goal":"none"}'::jsonb, 'routing', '{"card":{"on":true}}'::jsonb), c_sys, c_sys)
    RETURNING id INTO v_f;

  v_before := public.site_public_forms()->(v_a::text);

  -- The move ------------------------------------------------------------------------------------------------------------
  v_r := public.flows_s6_migrate_forms();
  PERFORM pg_temp.chk('M-0 three moved (A, B, F), three left (C, D, E)', (v_r->>'moved') || '/' || (v_r->>'left_as_form'), '3/3');

  -- M-1: same row, same form version live, a flow version beside it, not in use.
  PERFORM pg_temp.chk('M-1 A is a flow with its id, key, form version and slug kept, not in use',
    (SELECT format('%s|%s|%s|%s|%s|%s', f.kind, f.key, f.live_version_id = v_av, f.flow_version_id IS NOT NULL, f.use_flow,
                   (SELECT s.slug FROM public.form_page_slugs s WHERE s.form_id = f.id AND s.is_current)) FROM public.forms f WHERE f.id = v_a),
    'flow|m56-host-night|t|t|f|m56-host-night');
  SELECT flow_version_id INTO v_flowv FROM public.forms WHERE id = v_a;
  -- M-2: About you is the form's own fields, same order and words; the design, own page and tracking are the form's.
  PERFORM pg_temp.chk('M-2 About you asks the same fields in the same order',
    ((SELECT definition->'steps'->0->'form_fields' FROM public.form_versions WHERE id = v_flowv) = v_fields)::text, 'true');
  PERFORM pg_temp.chk('M-3 same design, own page, tracking, ending; publish reason kept',
    (SELECT format('%s|%s|%s|%s|%s|%s', v.definition->'design' = v_design, v.definition->'own_page'->>'h', v.definition->'tracking'->>'lead_on',
                   v.definition->'steps'->1->>'type', v.definition->'entry_points'->0->>'slug', v.publish_reason LIKE 'Moved to Flows%')
       FROM public.form_versions v WHERE v.id = v_flowv),
    't|Host night|true|page|m56-host-night|t');
  -- M-4: history stays attached.
  PERFORM pg_temp.chk('M-4 submissions and sessions stay attached and listed in Responses',
    format('%s|%s|%s', (SELECT count(*) FROM public.form_submissions WHERE form_id = v_a), (SELECT count(*) FROM public.form_sessions WHERE id = v_ses AND form_id = v_a),
           (SELECT count(*) FROM public.flow_responses WHERE flow_id = v_a)), '2|1|3');
  -- M-5: what a visitor gets is unchanged while Flows is off.
  v_after := public.site_public_forms()->(v_a::text);
  -- TEST-MOD (retest 2 P3-3): the projection also carries "moved": true, a routing mark the page never shows (it lets
  -- /apply/<key> open the form while the site's content catches up with a switch-over). Everything a visitor gets is
  -- still byte-identical.
  PERFORM pg_temp.chk('M-5 the public projection is byte-identical while Flows is off', ((v_after - 'moved') = v_before)::text, 'true');
  PERFORM pg_temp.chk('M-5b a moved form served as the form is marked moved; a form that stayed a form is not',
    format('%s|%s', v_after->>'moved', public.site_public_forms()->(v_c::text)->>'moved'), 'true|');
  PERFORM pg_temp.chk('M-6 the form path answers it while off; the flow path refuses',
    public.flows_submit_mode(v_a) || '|' || pg_temp.st(format($$SELECT public.flows_step('{"response_key":"%s","form_id":"%s","step_id":"about_you","contact":{"email":"x@m56.example.org"}}'::jsonb)$$, gen_random_uuid(), v_a)),
    'form|flow_closed');
  -- B: Booking with its calendar and books as; Lead off stays off.
  PERFORM pg_temp.chk('M-7 B books the Host demo as events, Lead stays off',
    (SELECT format('%s|%s|%s|%s', v.definition->'steps'->1->>'type', v.definition->'steps'->1->>'calendar_key', v.definition->'steps'->1->>'books_as', v.definition->'tracking'->>'lead_on')
       FROM public.form_versions v JOIN public.forms f ON f.flow_version_id = v.id WHERE f.id = v_b), 'booking|host-demo|events|false');
  PERFORM pg_temp.chk('M-8 a draft never published moves as a draft flow (no version)',
    (SELECT format('%s|%s|%s|%s', kind, status, flow_version_id IS NULL, new_card_owner_rule) FROM public.forms WHERE id = v_f), 'flow|draft|t|up_for_grabs');

  -- L-1..L-2: never half-moved.
  PERFORM pg_temp.chk('L-1 C, D, E stay forms with their reasons',
    (SELECT string_agg(f.key || ':' || f.kind || ':' || m.reasons::text, ' ' ORDER BY f.key) FROM public.forms f JOIN public.flows_form_moves m ON m.form_id = f.id WHERE f.id IN (v_c, v_d, v_e)),
    'm56-graded:form:["grades_inside_the_form"] m56-no-email:form:["email_not_required"] m56-rotation:form:["owner_rotation_of_named_people"]');
  PERFORM pg_temp.chk('L-2 a form left as it is is untouched (draft, versions, rev)',
    (SELECT format('%s|%s|%s', draft = v_draft_c, (SELECT count(*) FROM public.form_versions WHERE form_id = v_c), draft_rev) FROM public.forms WHERE id = v_c), 't|1|1');
  v_r := public.flows_switch_state();
  PERFORM pg_temp.chk('L-3 Admin lists what was left and why', (SELECT count(*) FROM jsonb_array_elements(v_r->'left') e WHERE e->>'key' LIKE 'm56-%')::text, '3');

  -- I-1: a second run changes nothing.
  SELECT md5(string_agg(row_to_json(x)::text, '' ORDER BY x.id)) INTO v_snap1 FROM (
    SELECT f.id, f.kind, f.draft, f.draft_rev, f.live_version_id, f.flow_version_id, f.use_flow, f.moved_at, f.status, m.outcome, m.reasons, m.recorded_at,
           (SELECT count(*) FROM public.form_versions v WHERE v.form_id = f.id) AS versions
      FROM public.forms f LEFT JOIN public.flows_form_moves m ON m.form_id = f.id) x;
  v_r := public.flows_s6_migrate_forms();
  PERFORM public.flows_s6_make_flows();
  SELECT md5(string_agg(row_to_json(x)::text, '' ORDER BY x.id)) INTO v_snap2 FROM (
    SELECT f.id, f.kind, f.draft, f.draft_rev, f.live_version_id, f.flow_version_id, f.use_flow, f.moved_at, f.status, m.outcome, m.reasons, m.recorded_at,
           (SELECT count(*) FROM public.form_versions v WHERE v.form_id = f.id) AS versions
      FROM public.forms f LEFT JOIN public.flows_form_moves m ON m.form_id = f.id) x;
  PERFORM pg_temp.chk('I-1 a second run moves nothing and changes nothing', (v_r->>'moved') || '|' || (v_snap1 = v_snap2)::text, '0|true');

  -- R-1..R-4: the moved form's own rows keep the form rules.
  PERFORM pg_temp.chk('R-1 old submissions are form rows, lead source form',
    format('%s|%s', public.flows_is_flow_version((SELECT form_version_id FROM public.form_submissions WHERE id = v_sub)),
           COALESCE((SELECT e.source FROM public.lead_events e WHERE e.source_table = 'form_submissions' AND e.source_id = v_sub LIMIT 1), 'form')),
    'f|form');
  PERFORM public.flows_unfinished_sweep();
  PERFORM pg_temp.chk('R-2 no flow follow-up for the form''s own submissions', (SELECT count(*) FROM public.form_submissions WHERE form_id = v_a AND followed_up_at IS NOT NULL)::text, '0');
  PERFORM public.flows_anonymous_purge();
  PERFORM pg_temp.chk('R-3 the form''s old anonymous session is kept', (SELECT count(*) FROM public.form_sessions WHERE id = v_ses)::text, '1');
  PERFORM pg_temp.as_user(v_web);
  v_r := public.admin_flow_publish(v_a, (SELECT draft_rev FROM public.forms WHERE id = v_a), 'Check the move');
  PERFORM pg_temp.chk('R-4 publishing a moved flow keeps the form version live for visitors',
    (SELECT format('%s|%s', live_version_id = v_av, flow_version_id = (v_r->>'version_id')::uuid) FROM public.forms WHERE id = v_a), 't|t');

  -- Switched on locally (and A uses its flow): served as a flow, same fields and design, answered by the flow path.
  UPDATE public.ops_settings SET value = '{"on": true}'::jsonb WHERE key = 'flows_runtime_on';
  PERFORM pg_temp.chk('M-9a on, but A not in use yet: still the form', (public.site_public_forms()->(v_a::text)->>'kind') IS NULL || '', 'true');
  UPDATE public.forms SET use_flow = true WHERE id = v_a;
  v_after := public.site_public_forms()->(v_a::text);
  PERFORM pg_temp.chk('M-9b in use: a flow whose About you shows the form''s fields, same keys, order, words and design',
    format('%s|%s|%s|%s', v_after->>'kind',
      (SELECT string_agg(e->>'key' || '=' || (e->>'label'), ',' ORDER BY o) FROM jsonb_array_elements(v_after->'flow'->'steps'->0->'form_fields') WITH ORDINALITY t(e, o)),
      v_after->'flow'->'design' = v_design, v_after->'own_page'->>'h'),
    'flow|name=Your name,email=Email,phone=WhatsApp,what=What do you host?,tips=Send me tips. Optional.|t|Host night');
  PERFORM pg_temp.chk('M-9c the flow path checks the form''s own rules (a required choice missing)',
    pg_temp.st(format($$SELECT public.flows_step('{"response_key":"%s","form_id":"%s","step_id":"about_you","contact":{"email":"cara@m56.example.org","name":"Cara Eze"},"answers":{"name":"Cara Eze","email":"cara@m56.example.org"}}'::jsonb)$$, gen_random_uuid(), v_a)),
    'validation');
  v_r := public.flows_step(jsonb_build_object('response_key', gen_random_uuid(), 'form_id', v_a, 'step_id', 'about_you', 'entry_point', 'own_page',
           'contact', jsonb_build_object('email', 'cara@m56.example.org', 'name', 'Cara Eze'),
           'answers', jsonb_build_object('name', 'Cara Eze', 'email', 'cara@m56.example.org', 'what', 'Parties')));
  PERFORM pg_temp.chk('M-9d answered on the flow version, ending on the thank-you page, one Lead',
    format('%s|%s|%s', public.flows_is_flow_version((SELECT form_version_id FROM public.form_submissions WHERE id = (v_r->>'response_id')::uuid)),
           v_r->>'ending', v_r->>'lead_send'), 't|thank_you|true');

  -- MN-1..MN-3 (final gate 3 P1-F4-3): the moved form's name is optional when the link carries a known card (the page
  -- says "(optional)" then), and required otherwise; a refused answer names its field (the DETAIL the page marks).
  v_r := public.crm_record_create_core('hosts', jsonb_build_object('name', 'Femi Okoro', 'contact', 'Femi Okoro', 'channel', 'email', 'owners', '[]'::jsonb,
           'identifiers', '[{"kind":"email","value":"femi@m56.example.org"}]'::jsonb), 'seth.m56@example.test', NULL);
  v_x := public.flows_token_make('outreach', v_a, (v_r->'record'->>'id')::uuid, NULL, 'link', 'system:tool:m56', NULL)->>'token';
  v_r := public.flows_step(jsonb_build_object('response_key', gen_random_uuid(), 'form_id', v_a, 'step_id', 'about_you', 'entry_point', 'tool_report',
           'token', v_x, 'contact', jsonb_build_object('email', 'femi@m56.example.org'),
           'answers', jsonb_build_object('email', 'femi@m56.example.org', 'what', 'Dinners')));
  PERFORM pg_temp.chk('MN-1 a link with a known card: a blank name is accepted and the response is on that card',
    format('%s|%s', v_r->>'ending',
      (SELECT s.crm_record_id = (SELECT i.record_id FROM public.crm_record_identifiers i WHERE i.value_key = public.crm_ident_key('email', 'femi@m56.example.org') LIMIT 1)
         FROM public.form_submissions s WHERE s.id = (v_r->>'response_id')::uuid)), 'thank_you|t');
  BEGIN
    PERFORM public.flows_step(jsonb_build_object('response_key', gen_random_uuid(), 'form_id', v_a, 'step_id', 'about_you', 'entry_point', 'own_page',
      'contact', jsonb_build_object('email', 'gbenga@m56.example.org'), 'answers', jsonb_build_object('email', 'gbenga@m56.example.org', 'what', 'Dinners')));
    v_x := 'accepted';
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_x = PG_EXCEPTION_DETAIL;
    v_x := SQLERRM || '|' || v_x;
  END;
  PERFORM pg_temp.chk('MN-2 no link: the name is still required, and the refusal names the field', v_x, 'validation|field:name');
  BEGIN
    PERFORM public.flows_step(jsonb_build_object('response_key', gen_random_uuid(), 'form_id', v_a, 'step_id', 'about_you', 'entry_point', 'own_page',
      'contact', jsonb_build_object('email', 'cara@m56.example.org', 'name', 'Cara Eze'), 'answers', jsonb_build_object('name', 'Cara Eze', 'email', 'cara@m56.example.org')));
    v_x := 'accepted';
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_x = PG_EXCEPTION_DETAIL;
    v_x := SQLERRM || '|' || v_x;
  END;
  PERFORM pg_temp.chk('MN-3 a missing required choice names its own field', v_x, 'validation|field:what');

  -- N-1..N-3: the new flows.
  SELECT v.definition INTO v_sched FROM public.forms f JOIN public.form_versions v ON v.id = f.live_version_id WHERE f.key = 'book-a-call-website';
  PERFORM pg_temp.chk('N-1 /schedule flow: About you first, What do you run?, Route by grade to Booking, Start free and Welcome',
    format('%s|%s|%s|%s', v_sched->'steps'->0->>'type', v_sched->'steps'->1->>'title',
      (SELECT string_agg(p->>'next', ',' ORDER BY o) FROM jsonb_array_elements(v_sched->'steps') s, jsonb_array_elements(s->'paths') WITH ORDINALITY t(p, o) WHERE s->>'id' = 'route_grade'),
      (SELECT count(*) FROM jsonb_array_elements(v_sched->'steps') s WHERE s->>'mode' = 'graded') > 0),
    'details|What do you run?|book,start_free,welcome|t');
  PERFORM pg_temp.chk('N-2 Welcome has one Get started free button, and nothing points at /start',
    format('%s|%s', (SELECT b->>'label' || '>' || (b->'to'->>'link') FROM jsonb_array_elements(v_sched->'steps') s, jsonb_array_elements(s->'blocks') b WHERE s->>'id' = 'welcome' AND b->>'type' = 'button'),
           v_sched::text ~ 'usemingla\.com/start'), 'Get started free>https://usemingla.com/host/get|f');
  PERFORM pg_temp.chk('N-3 Creators and Locals calls book their own calendars in their own pipelines',
    (SELECT string_agg(f.key || ':' || f.audience || ':' || (v.definition->'steps'->1->>'calendar_key'), ' ' ORDER BY f.key)
       FROM public.forms f JOIN public.form_versions v ON v.id = f.live_version_id WHERE f.key IN ('creators-call', 'locals-call')),
    'creators-call:creator:creator-call locals-call:local:local-call');
  -- Final test P1-3: the new flows carry their old pages' words (never an empty design that falls back to the Creators
  -- application, never the internal name as the heading).
  PERFORM pg_temp.chk('N-5 /schedule flow look and heading are the old /schedule words',
    format('%s|%s|%s|%s|%s', v_sched->'design'->>'head', v_sched->'design'->>'em', v_sched->'design'->>'title',
           v_sched->'design'->'own_page'->>'h', v_sched->'design'->'own_page'->>'em'),
    'Book a call|with Mingla.|Book a call with Mingla|Grab 20 minutes|with Mingla.');
  PERFORM pg_temp.chk('N-5 Creators and Locals calls: "Talk to the … team." and their own heading',
    (SELECT string_agg(f.key || ':' || (v.definition->'design'->>'head') || ' ' || (v.definition->'design'->>'em') || ':' || (v.definition->'design'->'own_page'->>'h'), ' ' ORDER BY f.key)
       FROM public.forms f JOIN public.form_versions v ON v.id = f.live_version_id WHERE f.key IN ('creators-call', 'locals-call')),
    'creators-call:Talk to the Creators team.:Mingla Creators locals-call:Talk to the Locals team.:Mingla Locals');
  PERFORM pg_temp.chk('N-5 no new flow has an empty design or shows its internal name',
    (SELECT count(*) FROM public.forms f JOIN public.form_versions v ON v.id = f.live_version_id
      WHERE f.key IN ('book-a-call-website', 'creators-call', 'locals-call')
        AND (COALESCE(v.definition->'design', '{}'::jsonb) = '{}'::jsonb OR v.definition->'design'->'own_page'->>'h' = f.name))::text, '0');
  UPDATE public.ops_settings SET value = '{"on": false}'::jsonb WHERE key = 'flows_runtime_on';
  PERFORM pg_temp.chk('N-4 switched off: the /schedule flow is not served',
    (SELECT count(*) FROM jsonb_each(public.site_public_forms()) e WHERE e.value->>'key' = 'book-a-call-website')::text, '0');

  -- Q-1: grade C never goes to /start.
  PERFORM pg_temp.chk('Q-1 scheduler_qualify sends grade C to /host/get, never /start',
    format('%s|%s', pg_get_functiondef('public.scheduler_qualify(text,jsonb,uuid,text)'::regprocedure) ~ 'ELSE ''https://usemingla.com/start''',
                    position('usemingla.com/host/get' IN pg_get_functiondef('public.scheduler_qualify(text,jsonb,uuid,text)'::regprocedure)) > 0), 'f|t');
END;
$t$;

DO $r$
DECLARE r record; v_fail integer := 0; v_n integer := 0;
BEGIN
  FOR r IN SELECT * FROM m56_results ORDER BY seq LOOP
    v_n := v_n + 1;
    IF NOT r.ok THEN v_fail := v_fail + 1; RAISE WARNING 'FAIL % (%)', r.label, r.detail; END IF;
  END LOOP;
  RAISE WARNING 'RESULT % of % passed', v_n - v_fail, v_n;
  IF v_fail > 0 THEN RAISE EXCEPTION 'issue_4847_flows_migrate_forms: % failed', v_fail; END IF;
END;
$r$;
ROLLBACK;
