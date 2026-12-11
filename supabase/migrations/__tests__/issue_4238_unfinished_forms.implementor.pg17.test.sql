-- MINGLA-INVARIANT: I-4238-UNFINISHED-ONE-CARD | issue #4238 (amended by #4847) | An unfinished form session makes a pipeline card only with a name and a phone or email, never a second card for a person already on the pipeline (a note instead), and its submit notes that card and clears the follow-up.
\set ON_ERROR_STOP on
-- #4238 unfinished form sessions: executable PostgreSQL 17 proof, after the full migration replay.
--
-- U-1  the contract: capture.unfinished is a boolean; the public projection carries it only when on.
-- U-2  grants: form_sessions has RLS and no client access; the save is service-role only.
-- U-3  save: switch off saves nothing; unknown keys are dropped; contact columns only when valid;
--      an invalid value keeps the last valid one; malformed or oversize input is 22023.
-- U-4  sweep: quiet 30 min -> unfinished; a valid name + phone -> one Hosts pipeline card at New
--      lead (#4847: never a Work card; owner the routing owner when on the team, else nobody);
--      a test, no contact or an existing pipeline match -> no card (the match gets a crm_activity
--      note); a second session of the same person is noted on that card; a second sweep adds nothing.
--      [#4847 changed U-4 to U-7: the sweep makes pipeline cards, not Work cards (Spec 4/8 M11, S19.11).]
-- U-5  submit: forms_submit_core with the session key finishes the session, links the submission and
--      closes the card; a session of the same phone on another device finishes too (came back);
--      a later save on a finished session is ignored.
-- U-6  retention: old unfinished sessions with no card, finished sessions after 90 days and sessions
--      whose card closed 30 days ago are deleted.
-- U-7  Admin reads: forms_can_view gate, stats, rows and the detail timeline.
--
-- FAILS-ON-REVERT: dropping the capture check in forms_session_save fails U-3; dropping the
-- phone/name guard or the open-card lookup in forms_sessions_sweep fails U-4; dropping the
-- form_submissions trigger fails U-5.

CREATE OR REPLACE FUNCTION pg_temp.u_assert(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $a$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN
    RAISE EXCEPTION 'issue #4238 unfinished forms FAIL: %', p_label;
  END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$a$;

CREATE OR REPLACE FUNCTION pg_temp.u_as(p_user uuid)
RETURNS void LANGUAGE plpgsql AS $a$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
END
$a$;

CREATE OR REPLACE FUNCTION pg_temp.u_state(p_sql text)
RETURNS text LANGUAGE plpgsql AS $a$
BEGIN
  EXECUTE p_sql;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END
$a$;

CREATE OR REPLACE FUNCTION pg_temp.u_save(p_form uuid, p_key uuid, p_answers jsonb, p_last text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql AS $a$
  SELECT public.forms_session_save(jsonb_build_object(
    'form_id', p_form, 'session_key', p_key, 'answers', p_answers, 'last_field', p_last,
    'page_path', '/host', 'placement', 'inline',
    'utm', jsonb_build_object('source', 'meta', 'campaign', 'hosts-lagos', 'content', 'video-a'),
    'ad', jsonb_build_object('click_source', 'meta', 'click_id', 'abcdefgh-1234', 'ip', '1.2.3.4')))
$a$;

CREATE OR REPLACE FUNCTION pg_temp.u_phone(p_number text)
RETURNS jsonb LANGUAGE sql AS $a$ SELECT jsonb_build_object('country', 'NG', 'dial', '+234', 'number', p_number) $a$;

BEGIN;
-- The hosted auth service owns email_confirmed_at; the replayed image has no such
-- column, and admin_team_can reads it (the issue_3802 suites add it the same way).
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;
DO $t$
DECLARE
  v_actor  uuid := '42380000-0000-4000-8000-000000000001';
  v_admin  uuid := '42380000-0000-4000-8000-000000000002';
  v_out    uuid := '42380000-0000-4000-8000-000000000003';
  v_form   uuid := '42380000-0000-4000-8000-000000000010';
  v_ver    uuid := '42380000-0000-4000-8000-000000000011';
  v_off    uuid := '42380000-0000-4000-8000-000000000012';
  v_offver uuid := '42380000-0000-4000-8000-000000000013';
  v_own    uuid := '42380000-0000-4000-8000-000000000014';
  v_ownver uuid := '42380000-0000-4000-8000-000000000015';
  k_ada    uuid := '42380000-0000-4000-8000-0000000000a1';
  k_ada2   uuid := '42380000-0000-4000-8000-0000000000a2';
  k_test   uuid := '42380000-0000-4000-8000-0000000000b1';
  k_name   uuid := '42380000-0000-4000-8000-0000000000c1';
  k_crm    uuid := '42380000-0000-4000-8000-0000000000d1';
  k_own    uuid := '42380000-0000-4000-8000-0000000000e1';
  k_old    uuid := '42380000-0000-4000-8000-0000000000f1';
  v_def    jsonb;
  v        jsonb;
  v_card   uuid;
  v_card2  uuid;
  v_rec    uuid;
  v_sub    uuid;
  v_state  text;
  s        public.form_sessions;
  v_sid    uuid;
BEGIN
  -- ── U-1 the contract ──
  v_def := public.forms_default_definition('host', NULL) - 'capture';   -- TEST-MOD #4847 U10: new Host forms save unfinished answers by default; this suite's "off" form switches it off
  PERFORM pg_temp.u_assert((public.forms_validate_definition(v_def || '{"capture":{"unfinished":true}}')->>'ok')::boolean, 'U-1 capture.unfinished true is valid');
  PERFORM pg_temp.u_assert((public.forms_validate_definition(v_def || '{"capture":{"unfinished":false}}')->>'ok')::boolean, 'U-1 capture.unfinished false is valid');
  PERFORM pg_temp.u_assert((public.forms_validate_definition(v_def || '{"capture":{"unfinished":"yes"}}')->'errors') @> '[{"code":"bad_capture"}]', 'U-1 a non-boolean switch is bad_capture');
  PERFORM pg_temp.u_assert((public.forms_validate_definition(v_def || '{"capture":{"other":true}}')->'errors') @> '[{"code":"bad_capture"}]', 'U-1 an unknown capture key is bad_capture');
  PERFORM pg_temp.u_assert((public.forms_validate_definition(v_def || '{"capture":[1]}')->'errors') @> '[{"code":"bad_capture"}]', 'U-1 a non-object capture is bad_capture');
  PERFORM pg_temp.u_assert((public.forms_validate_definition(v_def #- '{fields,2}')->'errors') @> '[{"code":"host_phone_required"}]', 'U-1 the #4640 host phone rule still applies');
  PERFORM pg_temp.u_assert(public.site_public_form(v_def || '{"capture":{"unfinished":true}}')->'capture' = '{"unfinished":true}'::jsonb, 'U-1 the public form carries the switch when on');
  PERFORM pg_temp.u_assert(NOT (public.site_public_form(v_def || '{"capture":{"unfinished":false}}') ? 'capture'), 'U-1 the public form omits the switch when off');

  -- ── U-2 grants ──
  PERFORM pg_temp.u_assert((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.form_sessions'::regclass), 'U-2 RLS on form_sessions');
  PERFORM pg_temp.u_assert((SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'form_sessions') = 0, 'U-2 no policies on form_sessions');
  PERFORM pg_temp.u_assert(NOT has_table_privilege('anon', 'public.form_sessions', 'SELECT,INSERT,UPDATE,DELETE')
                       AND NOT has_table_privilege('authenticated', 'public.form_sessions', 'SELECT,INSERT,UPDATE,DELETE'), 'U-2 anon and signed-in cannot touch form_sessions');
  PERFORM pg_temp.u_assert(NOT has_function_privilege('anon', 'public.forms_session_save(jsonb)', 'EXECUTE')
                       AND NOT has_function_privilege('authenticated', 'public.forms_session_save(jsonb)', 'EXECUTE'), 'U-2 the save is service-role only');
  PERFORM pg_temp.u_assert(NOT has_function_privilege('authenticated', 'public.forms_sessions_sweep()', 'EXECUTE'), 'U-2 the sweep is service-role only');
  PERFORM pg_temp.u_assert(NOT has_function_privilege('anon', 'public.admin_form_sessions(uuid,text)', 'EXECUTE'), 'U-2 anon cannot read sessions');
  PERFORM pg_temp.u_assert(EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'forms-sessions-sweep' AND schedule = '*/5 * * * *'), 'U-2 the sweep runs every 5 minutes');
  PERFORM pg_temp.u_assert(NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.contype = 'f' AND c.conrelid = 'public.form_sessions'::regclass
                                       AND c.confrelid::regclass::text LIKE 'crm\_%'), 'U-2 form_sessions takes no foreign key to a pipeline table (issue_3802 W1-12)');

  -- Fixtures: a live Host form with the switch on, one with it off, and one with a routing owner.
  INSERT INTO auth.users(id, email, email_confirmed_at) VALUES
    (v_admin, 'u4238-admin@mingla-fixture.org', now()), (v_out, 'u4238-out@mingla-fixture.org', now());
  INSERT INTO public.admin_users(email, role, status) VALUES ('u4238-admin@mingla-fixture.org', 'admin', 'active')
  ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role, status = EXCLUDED.status;
  INSERT INTO public.forms(id, key, name, audience, status, draft, created_by, updated_by) VALUES
    (v_form, 'u4238-host', 'Host demo', 'host', 'draft', v_def, v_actor, v_actor),
    (v_off, 'u4238-off', 'Host off', 'host', 'draft', v_def, v_actor, v_actor),
    (v_own, 'u4238-owned', 'Host owned', 'host', 'draft', v_def, v_actor, v_actor);
  INSERT INTO public.form_versions(id, form_id, version, definition, definition_sha256, published_by) VALUES
    (v_ver, v_form, 1, v_def || '{"capture":{"unfinished":true}}', repeat('a', 64), v_actor),
    (v_offver, v_off, 1, v_def, repeat('b', 64), v_actor),
    (v_ownver, v_own, 1, v_def || '{"capture":{"unfinished":true},"routing":{"card":{"on":true,"pipeline":"hosts"},"owner":{"mode":"person","emails":["u4238-admin@mingla-fixture.org"]}}}', repeat('c', 64), v_actor);
  UPDATE public.forms SET status = 'live', live_version_id = v_ver WHERE id = v_form;
  UPDATE public.forms SET status = 'live', live_version_id = v_offver WHERE id = v_off;
  UPDATE public.forms SET status = 'live', live_version_id = v_ownver WHERE id = v_own;

  -- ── U-3 save ──
  v := pg_temp.u_save(v_off, k_ada, '{"name":"Ada Okafor"}');
  PERFORM pg_temp.u_assert(v->>'saved' = 'false' AND v->>'reason' = 'off', 'U-3 the switch off saves nothing');
  PERFORM pg_temp.u_assert(NOT EXISTS (SELECT 1 FROM public.form_sessions WHERE form_id = v_off), 'U-3 no row for a form with the switch off');

  v := pg_temp.u_save(v_form, k_ada, '{"name":"  Ada Okafor ","email":"ada@","hacker":"x","consent":true}', 'name');
  PERFORM pg_temp.u_assert(v->>'saved' = 'true' AND v->'accepted' = '["name"]'::jsonb, 'U-3 only the valid name is accepted');
  SELECT * INTO s FROM public.form_sessions WHERE session_key = k_ada;
  PERFORM pg_temp.u_assert(s.answers = '{"name":"Ada Okafor"}'::jsonb, 'U-3 unknown keys, consent and invalid values are not stored');
  PERFORM pg_temp.u_assert(s.name = 'Ada Okafor' AND s.email IS NULL AND s.phone_e164 IS NULL AND s.status = 'open', 'U-3 contact columns only when valid');
  PERFORM pg_temp.u_assert(s.ad = '{"click_source":"meta","click_id":"abcdefgh-1234"}'::jsonb, 'U-3 ad context keeps click ids only (no ip)');
  PERFORM pg_temp.u_assert(s.utm_content = 'video-a' AND s.page_path = '/host' AND s.field_count = 6, 'U-3 utm, page and the field count are kept');

  v := pg_temp.u_save(v_form, k_ada, jsonb_build_object('name', 'Ada Okafor', 'email', 'ada@adaevents', 'phone', pg_temp.u_phone('0801 234 5678'), 'venue', 'Ada Hall'), 'venue');
  SELECT * INTO s FROM public.form_sessions WHERE session_key = k_ada;
  PERFORM pg_temp.u_assert(s.phone_e164 = '+2348012345678' AND s.phone_country = 'NG' AND s.contact_saved_at IS NOT NULL, 'U-3 a valid phone is stored as E.164 and the contact time is set');
  PERFORM pg_temp.u_assert(s.answered_count = 3 AND s.save_count = 2 AND s.last_field = 'venue', 'U-3 the second save upserts the same row');
  v := pg_temp.u_save(v_form, k_ada, jsonb_build_object('name', 'Ada Okafor', 'phone', pg_temp.u_phone('12'), 'venue', 'Ada Hall', 'email', 'ada@adaevents.ng'));
  SELECT * INTO s FROM public.form_sessions WHERE session_key = k_ada;
  PERFORM pg_temp.u_assert(s.phone_e164 = '+2348012345678' AND s.answers->>'phone' = '+2348012345678', 'U-3 an invalid phone mid-edit keeps the last valid one');
  PERFORM pg_temp.u_assert(s.email = 'ada@adaevents.ng' AND (SELECT count(*) FROM public.form_sessions WHERE form_id = v_form) = 1, 'U-3 one row per form and key');

  v_state := pg_temp.u_state($$SELECT public.forms_session_save('{"form_id":"42380000-0000-4000-8000-000000000010","session_key":"not-a-key","answers":{}}')$$);
  PERFORM pg_temp.u_assert(v_state = '22023', 'U-3 a malformed key is 22023');
  v_state := pg_temp.u_state($$SELECT public.forms_session_save('{"form_id":"42380000-0000-4000-8000-000000000010","session_key":"42380000-0000-4000-8000-0000000000aa","answers":[]}')$$);
  PERFORM pg_temp.u_assert(v_state = '22023', 'U-3 answers that are not an object are 22023');
  v_state := pg_temp.u_state(format($$SELECT public.forms_session_save(%L)$$, jsonb_build_object('form_id', v_form, 'session_key', '42380000-0000-4000-8000-0000000000ab', 'answers', jsonb_build_object('venue', repeat('x', 17000)))));
  PERFORM pg_temp.u_assert(v_state = '22023', 'U-3 answers over 16 KB are 22023');

  -- More sessions for the sweep.
  PERFORM pg_temp.u_save(v_form, k_test, jsonb_build_object('name', 'Tess Test', 'email', 'tess@example.com', 'phone', pg_temp.u_phone('0802 000 0001')));
  PERFORM pg_temp.u_save(v_form, k_name, '{"name":"Nnamdi Only"}');
  v_rec := (public.crm_record_create_core('hosts', jsonb_build_object('name', 'Chidi Venue', 'contact', 'chidi@chidivenue.ng', 'channel', 'email',
              'source', 'inbound', 'icp', 'community_host', 'owners', '[]'::jsonb,
              'identifiers', jsonb_build_array(jsonb_build_object('kind', 'phone', 'value', '+2348033334444'))),
            'seth@usemingla.com', NULL)->'record'->>'id')::uuid;
  PERFORM pg_temp.u_assert(v_rec IS NOT NULL, 'U-4 fixture: an existing Hosts pipeline record');
  PERFORM pg_temp.u_save(v_form, k_crm, jsonb_build_object('name', 'Chidi Okeke', 'phone', pg_temp.u_phone('0803 333 4444')));
  PERFORM pg_temp.u_save(v_own, k_own, jsonb_build_object('name', 'Ola Owned', 'phone', pg_temp.u_phone('0805 555 6666')));

  -- ── U-4 sweep ──
  UPDATE public.form_sessions SET last_activity_at = now() - interval '29 minutes';
  v := public.forms_sessions_sweep();
  PERFORM pg_temp.u_assert((v->>'unfinished')::int = 0, 'U-4 a session quiet for under 30 minutes stays open');
  UPDATE public.form_sessions SET last_activity_at = now() - interval '31 minutes';
  v := public.forms_sessions_sweep();
  PERFORM pg_temp.u_assert((v->>'unfinished')::int = 5 AND (v->>'cards')::int = 2 AND (v->>'noted')::int = 1, 'U-4 five sessions marked, two cards, one pipeline note: ' || v::text);
  SET CONSTRAINTS ALL IMMEDIATE;  -- #4847: the deferred checks fire now, as at the cron COMMIT
  SELECT * INTO s FROM public.form_sessions WHERE session_key = k_ada;
  v_card := s.crm_record_id;
  PERFORM pg_temp.u_assert(s.status = 'unfinished' AND s.outcome = 'card_made' AND v_card IS NOT NULL AND s.card_made_at IS NOT NULL
                           AND s.work_card_id IS NULL, 'U-4 a valid name and phone makes a pipeline card');
  -- #4847 P2 (M10): the follow-up and its due time are a Next up item (crm_alerts follow_up), not next_action/due_on.
  PERFORM pg_temp.u_assert((SELECT pipeline = 'hosts' AND stage = 'prospect' AND source = 'unfinished_form'
                              AND next_action IS NULL
                              AND contact = 'ada@adaevents.ng' AND source_detail->>'utm_content' = 'video-a'
                            FROM public.crm_records WHERE id = v_card)
                           AND EXISTS (SELECT 1 FROM public.crm_alerts a WHERE a.record_id = v_card AND a.kind = 'follow_up' AND a.cleared_at IS NULL
                                         AND a.title = 'WhatsApp them: they stopped the Host demo form at step 4 of 6'
                                         AND a.due_by BETWEEN now() AND now() + interval '2 hours'),
                           'U-4 the card: New lead, source, follow-up, contact, utm_content, due');
  PERFORM pg_temp.u_assert(EXISTS (SELECT 1 FROM public.crm_record_identifiers WHERE record_id = v_card AND value_key = '+2348012345678'),
                           'U-4 the card holds the WhatsApp number');
  PERFORM pg_temp.u_assert(NOT EXISTS (SELECT 1 FROM public.crm_record_owners WHERE record_id = v_card), 'U-4 with no routing owner, nobody owns the card (Up for grabs)');
  PERFORM pg_temp.u_assert(NOT EXISTS (SELECT 1 FROM public.ops_work_cards WHERE auto_key LIKE 'form_unfinished:%'), 'U-4 no Work card is made');
  PERFORM pg_temp.u_assert(EXISTS (SELECT 1 FROM public.crm_record_owners o JOIN public.form_sessions x ON x.crm_record_id = o.record_id
                                    WHERE x.session_key = k_own AND o.owner_email = 'u4238-admin@mingla-fixture.org'), 'U-4 the form''s routing owner owns the card');
  PERFORM pg_temp.u_assert((SELECT outcome = 'test' AND work_card_id IS NULL FROM public.form_sessions WHERE session_key = k_test), 'U-4 a test person gets no card');
  PERFORM pg_temp.u_assert((SELECT outcome = 'no_contact' AND work_card_id IS NULL FROM public.form_sessions WHERE session_key = k_name), 'U-4 a name without a phone gets no card');
  PERFORM pg_temp.u_assert((SELECT outcome = 'noted_existing' AND work_card_id IS NULL AND crm_record_id = v_rec FROM public.form_sessions WHERE session_key = k_crm), 'U-4 a pipeline match is linked, no card');
  PERFORM pg_temp.u_assert(EXISTS (SELECT 1 FROM public.crm_activity WHERE record_id = v_rec AND kind = 'note'
                                     AND body = 'Started the form ''Host demo'' on /host and stopped at 2 of 6.'), 'U-4 the pipeline record gets the note');
  v := public.forms_sessions_sweep();
  PERFORM pg_temp.u_assert((v->>'cards')::int = 0 AND (SELECT count(*) FROM public.crm_records WHERE source = 'unfinished_form') = 2, 'U-4 a second sweep makes no new card');

  -- The same person on another device: noted on the card the first session made.
  PERFORM pg_temp.u_save(v_form, k_ada2, jsonb_build_object('name', 'Ada O.', 'phone', pg_temp.u_phone('+234 801 234 5678')));
  UPDATE public.form_sessions SET last_activity_at = now() - interval '31 minutes' WHERE session_key = k_ada2;
  v := public.forms_sessions_sweep();
  PERFORM pg_temp.u_assert((v->>'noted')::int = 1 AND (v->>'cards')::int = 0, 'U-4 the same phone is noted on the card');
  PERFORM pg_temp.u_assert((SELECT crm_record_id = v_card AND outcome = 'noted_existing' FROM public.form_sessions WHERE session_key = k_ada2), 'U-4 one card per person');
  PERFORM pg_temp.u_assert((SELECT count(*) FROM public.crm_activity WHERE record_id = v_card AND kind = 'note' AND body LIKE 'Started the form%') = 2, 'U-4 the card gets a note');

  -- A name-only session that comes back with a number is looked at again.
  PERFORM pg_temp.u_save(v_form, k_name, jsonb_build_object('name', 'Nnamdi Only', 'phone', pg_temp.u_phone('0807 777 8888')));
  PERFORM pg_temp.u_assert((SELECT status = 'open' AND outcome IS NULL FROM public.form_sessions WHERE session_key = k_name), 'U-3 a no-contact session that gets a number opens again');

  -- ── U-7 Admin reads ──
  SELECT id INTO v_sid FROM public.form_sessions WHERE session_key = k_ada;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.u_as(v_out);
  v_state := pg_temp.u_state($$SELECT public.admin_form_sessions(NULL, NULL)$$);
  PERFORM pg_temp.u_assert(v_state = '42501', 'U-7 someone without forms access is refused');
  PERFORM pg_temp.u_as(v_admin);
  v := public.admin_form_sessions(v_form, NULL);
  PERFORM pg_temp.u_assert((v->'stats'->>'started_7d')::int = 4 AND (v->'stats'->>'left_with_contact_7d')::int = 3 AND (v->>'count')::int = 3,
                           'U-7 stats leave the test person out: ' || (v->'stats')::text);
  PERFORM pg_temp.u_assert(jsonb_array_length(v->'rows') = 4 AND (v->>'can_add_to_pipeline')::boolean, 'U-7 rows and the pipeline right');
  PERFORM pg_temp.u_assert(EXISTS (SELECT 1 FROM jsonb_array_elements(v->'rows') r WHERE r->>'name' = 'Ada Okafor' AND r->>'badge' = 'card_made' AND (r->>'crm_record_id')::uuid = v_card)
                       AND EXISTS (SELECT 1 FROM jsonb_array_elements(v->'rows') r WHERE r->>'name' = 'Chidi Okeke' AND r->>'badge' = 'noted_existing'), 'U-7 badges');
  v := public.admin_form_session_get(v_sid);
  PERFORM pg_temp.u_assert(v->'session'->>'phone' = '+2348012345678' AND jsonb_array_length(v->'fields') = 6 AND (v->'session'->>'crm_record_id')::uuid = v_card, 'U-7 the detail has answers, fields and the card');
  PERFORM pg_temp.u_assert((SELECT array_agg(e->>'kind' ORDER BY ord) FROM jsonb_array_elements(v->'timeline') WITH ORDINALITY AS t(e, ord))
                           @> ARRAY['opened','contact_saved','last_answer','marked_unfinished','card_made'], 'U-7 the timeline');
  RESET ROLE;

  -- ── U-5 submit finishes the session and closes the card ──
  v := public.forms_submit_core(jsonb_build_object(
    'idempotency_key', k_ada, 'form_id', v_form, 'email', 'ada@adaevents.ng',
    'answers', jsonb_build_object('name', 'Ada Okafor', 'email', 'ada@adaevents.ng', 'phone', pg_temp.u_phone('0801 234 5678'),
                                  'venue', 'Ada Hall', 'icp', 'Events', 'social', jsonb_build_object('platform', 'instagram', 'value', '@adahall')),
    'time_zone', 'Africa/Lagos', 'time_zone_source', 'browser', 'page_path', '/host', 'placement', 'inline',
    'utm', '{}'::jsonb, 'ads_allowed', false));
  v_sub := (v->>'submission_id')::uuid;
  SELECT * INTO s FROM public.form_sessions WHERE session_key = k_ada;
  PERFORM pg_temp.u_assert(s.status = 'finished' AND s.submission_id = v_sub AND s.finished_at IS NOT NULL AND s.came_back, 'U-5 the submit finishes its session');
  PERFORM pg_temp.u_assert(EXISTS (SELECT 1 FROM public.crm_activity WHERE record_id = v_card AND kind = 'note' AND body LIKE 'Finished the form at % UTC.')
                       AND NOT EXISTS (SELECT 1 FROM public.crm_alerts a WHERE a.record_id = v_card AND a.kind = 'follow_up' AND a.cleared_at IS NULL),  -- #4847 P2
                           'U-5 the card is noted "Finished the form at" and its follow-up is cleared');
  PERFORM pg_temp.u_assert((SELECT status = 'finished' AND came_back AND submission_id = v_sub FROM public.form_sessions WHERE session_key = k_ada2), 'U-5 the same phone on another device finishes too');
  v := pg_temp.u_save(v_form, k_ada, '{"name":"Changed Name"}');
  PERFORM pg_temp.u_assert(v->>'saved' = 'false' AND v->>'reason' = 'finished'
                       AND (SELECT name = 'Ada Okafor' FROM public.form_sessions WHERE session_key = k_ada), 'U-5 a finished session ignores later saves');

  -- ── U-6 retention ──
  PERFORM pg_temp.u_save(v_form, k_old, '{"name":"Old Visitor"}');
  UPDATE public.form_sessions SET status = 'unfinished', outcome = 'no_contact', unfinished_at = now() - interval '31 days',
         created_at = now() - interval '31 days', last_activity_at = now() - interval '31 days' WHERE session_key = k_old;
  UPDATE public.form_sessions SET finished_at = now() - interval '91 days' WHERE session_key = k_ada2;
  -- #4847: a session that made a pipeline card is kept 90 days.
  UPDATE public.form_sessions SET created_at = now() - interval '89 days' WHERE session_key = k_own;
  v := public.forms_sessions_sweep();
  PERFORM pg_temp.u_assert(EXISTS (SELECT 1 FROM public.form_sessions WHERE session_key = k_own), 'U-6 a pipeline-card session stays for 90 days');
  UPDATE public.form_sessions SET created_at = now() - interval '91 days' WHERE session_key = k_own;
  v := public.forms_sessions_sweep();
  PERFORM pg_temp.u_assert(NOT EXISTS (SELECT 1 FROM public.form_sessions WHERE session_key IN (k_old, k_ada2, k_own)), 'U-6 old sessions are deleted: ' || v::text);
  PERFORM pg_temp.u_assert(EXISTS (SELECT 1 FROM public.form_sessions WHERE session_key = k_ada) AND EXISTS (SELECT 1 FROM public.form_sessions WHERE session_key = k_crm), 'U-6 recent sessions stay');
END
$t$;
ROLLBACK;
