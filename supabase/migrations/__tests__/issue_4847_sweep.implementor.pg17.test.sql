-- MINGLA-INVARIANT: I-FORMS-SWEEP-NEVER-BLOCKS-ON-ONE-SESSION | issue #4847 | forms_sessions_sweep handles each session in its own block that ends with SET CONSTRAINTS ALL IMMEDIATE, so a deferred check fails inside the block, the session is marked failed and the run still commits.
-- MINGLA-INVARIANT: I-FORMS-UNFINISHED-NO-DEFAULT-PERSON | issue #4847 | forms_session_make_card makes a pipeline card with the form's routing owner or nobody; its source names no person's address.
\set ON_ERROR_STOP on
-- #4847 P0 (F-1): executable PostgreSQL 17 proof, after the full migration replay.
-- [TEST-MOD #4847] M60 (spec: the unfinished sweep links only, it never makes a card). The people below are already on
-- cards (found by phone or email); the sweep links each session to its card with a follow-up, and a session that matches
-- no card stays a response. What the suite protects is unchanged: one session never blocks the run (W-1), no person by
-- default (W-7), the follow-up and its wording (W-2, W-3), the creator form's own pipeline (W-5), no retry (W-6), and a
-- submit closing the follow-up (W-8).
--
-- W-1  the deferred-check angle (the production failure): the first session's link breaks a DEFERRED constraint. After
--      the sweep, a top-level SET CONSTRAINTS ALL IMMEDIATE stands in for the cron COMMIT. It must not raise; the first
--      session is 'failed' with its error, the others are linked.
-- W-2  a phone session is linked to the Hosts card holding the phone, with a "WhatsApp them" Next up follow-up and a
--      History note; no Work card; no card is made.
-- W-3  an email-only session (name + valid email, no phone) is linked with an "Email them" follow-up; a person on no card
--      stays a response (no card); a name with neither phone nor email is no_contact.
-- W-4  the card keeps its own owners (a form's routing owner never changes a linked card).
-- W-5  a creator form's session links to the Creators card, never a Hosts one.
-- W-6  a second sweep adds nothing and does not retry the failed session.
-- W-7  source gates: the session linker names no person and makes no card; the sweep runs SET CONSTRAINTS ALL IMMEDIATE
--      inside its per-session block.
-- W-8  a submit notes the session's card and clears the follow-up.
--
-- FAILS-ON-REVERT: deleting the per-session SET CONSTRAINTS ALL IMMEDIATE from forms_sessions_sweep makes the top-level
-- SET CONSTRAINTS below raise the test's deferred breaker.

CREATE OR REPLACE FUNCTION pg_temp.w_assert(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $a$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN
    RAISE EXCEPTION 'issue #4847 sweep FAIL: %', p_label;
  END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$a$;

CREATE OR REPLACE FUNCTION pg_temp.w_save(p_form uuid, p_key uuid, p_answers jsonb)
RETURNS jsonb LANGUAGE sql AS $a$
  SELECT public.forms_session_save(jsonb_build_object(
    'form_id', p_form, 'session_key', p_key, 'answers', p_answers, 'page_path', '/host', 'placement', 'inline',
    'utm', jsonb_build_object('source', 'meta', 'campaign', 'w4847', 'content', 'video-b')))
$a$;

CREATE OR REPLACE FUNCTION pg_temp.w_phone(p_number text)
RETURNS jsonb LANGUAGE sql AS $a$ SELECT jsonb_build_object('country', 'NG', 'dial', '+234', 'number', p_number) $a$;

BEGIN;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;

-- A deferred check that breaks one session's link (its History note), standing in for any DEFERRABLE INITIALLY
-- DEFERRED rule a session's block can trip (F-1 was the Work card people rule). Rolled back.
CREATE FUNCTION public.w4847_deferred_breaker() RETURNS trigger LANGUAGE plpgsql AS $b$
BEGIN
  IF NEW.kind = 'note' AND NEW.body LIKE 'Started the form%' AND EXISTS (SELECT 1 FROM public.crm_records c WHERE c.id = NEW.record_id AND c.name = 'Deferred Breaker') THEN
    RAISE EXCEPTION 'w4847_deferred_breaker: this link breaks a deferred rule' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$b$;
CREATE CONSTRAINT TRIGGER w4847_deferred_breaker AFTER INSERT ON public.crm_activity
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.w4847_deferred_breaker();
-- The people the sessions belong to, already on cards (a Hosts card each, and a Creators card for the creator).
CREATE FUNCTION pg_temp.w_card(p_pipe text, p_name text, p_kind text, p_value text, p_owner text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql AS $a$
DECLARE r jsonb;
BEGIN
  r := public.crm_record_create_core(p_pipe, jsonb_build_object('name', p_name, 'contact', p_name, 'channel', 'whatsapp',
         'owners', CASE WHEN p_owner IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(p_owner) END,
         'identifiers', jsonb_build_array(jsonb_build_object('kind', p_kind, 'value', p_value))), 'w4847-seed@mingla-fixture.org', NULL);
  RETURN (r->'record'->>'id')::uuid;
END
$a$;

CREATE TEMP TABLE w_ids (k text PRIMARY KEY, id uuid);

DO $fx$
DECLARE
  v_actor uuid := '48470000-0000-4000-8000-000000000001';
  v_form  uuid := '48470000-0000-4000-8000-000000000010';
  v_ver   uuid := '48470000-0000-4000-8000-000000000011';
  v_own   uuid := '48470000-0000-4000-8000-000000000012';
  v_ownv  uuid := '48470000-0000-4000-8000-000000000013';
  v_cre   uuid := '48470000-0000-4000-8000-000000000014';
  v_crev  uuid := '48470000-0000-4000-8000-000000000015';
  v_ghost uuid := '48470000-0000-4000-8000-000000000016';
  v_ghv   uuid := '48470000-0000-4000-8000-000000000017';
  v_def   jsonb := public.forms_default_definition('host', NULL);
  v_cdef  jsonb;
BEGIN
  INSERT INTO public.admin_users(email, role, status) VALUES ('w4847-owner@mingla-fixture.org', 'admin', 'active')
  ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role, status = EXCLUDED.status;
  -- [TEST-MOD #4847] M60 (spec 4.4): a form links within its routing pipeline, so the creator form routes to Creators.
  v_cdef := v_def || '{"routing":{"card":{"on":true,"pipeline":"creators"}}}'::jsonb;
  INSERT INTO public.forms(id, key, name, audience, status, draft, created_by, updated_by) VALUES
    (v_form, 'w4847-host', 'Host demo W', 'host', 'draft', v_def, v_actor, v_actor),
    (v_own, 'w4847-owned', 'Host owned W', 'host', 'draft', v_def, v_actor, v_actor),
    (v_cre, 'w4847-creator', 'Creator W', 'creator', 'draft', v_cdef, v_actor, v_actor),
    (v_ghost, 'w4847-ghost', 'Host ghost owner W', 'host', 'draft', v_def, v_actor, v_actor);
  INSERT INTO public.form_versions(id, form_id, version, definition, definition_sha256, published_by) VALUES
    (v_ver, v_form, 1, v_def || '{"capture":{"unfinished":true}}', repeat('d', 64), v_actor),
    (v_ownv, v_own, 1, v_def || '{"capture":{"unfinished":true},"routing":{"card":{"on":true,"pipeline":"hosts"},"owner":{"mode":"person","emails":["w4847-owner@mingla-fixture.org"]}}}', repeat('e', 64), v_actor),
    (v_crev, v_cre, 1, v_cdef || '{"capture":{"unfinished":true}}', repeat('f', 64), v_actor),
    (v_ghv, v_ghost, 1, v_def || '{"capture":{"unfinished":true},"routing":{"card":{"on":true,"pipeline":"hosts"},"owner":{"mode":"person","emails":["not-on-team@mingla-fixture.org"]}}}', repeat('0', 64), v_actor);
  UPDATE public.forms SET status = 'live', live_version_id = v_ver WHERE id = v_form;
  UPDATE public.forms SET status = 'live', live_version_id = v_ownv WHERE id = v_own;
  UPDATE public.forms SET status = 'live', live_version_id = v_crev WHERE id = v_cre;
  UPDATE public.forms SET status = 'live', live_version_id = v_ghv WHERE id = v_ghost;
  INSERT INTO w_ids VALUES ('form', v_form), ('own', v_own), ('cre', v_cre), ('ghost', v_ghost);
  INSERT INTO w_ids VALUES
    ('c_breaker', pg_temp.w_card('hosts', 'Deferred Breaker', 'phone', '+2348010000001')),
    ('c_ngozi', pg_temp.w_card('hosts', 'Ngozi Good', 'phone', '+2348010000002')),
    ('c_emeka', pg_temp.w_card('hosts', 'Emeka Mail', 'email', 'emeka@emekaevents.ng')),
    ('c_ola', pg_temp.w_card('hosts', 'Ola Owned', 'phone', '+2348010000004', 'w4847-owner@mingla-fixture.org')),
    ('c_chioma', pg_temp.w_card('creators', 'Chioma Creator', 'phone', '+2348010000005'));

  -- The breaker first (oldest activity), then the sessions that must still get cards.
  PERFORM pg_temp.w_save(v_form, '48470000-0000-4000-8000-0000000000a1', jsonb_build_object('name', 'Deferred Breaker', 'phone', pg_temp.w_phone('0801 000 0001')));
  PERFORM pg_temp.w_save(v_form, '48470000-0000-4000-8000-0000000000a2', jsonb_build_object('name', 'Ngozi Good', 'phone', pg_temp.w_phone('0801 000 0002'), 'venue', 'Ngozi Hall'));
  PERFORM pg_temp.w_save(v_form, '48470000-0000-4000-8000-0000000000a3', jsonb_build_object('name', 'Emeka Mail', 'email', 'emeka@emekaevents.ng'));
  PERFORM pg_temp.w_save(v_own,  '48470000-0000-4000-8000-0000000000a4', jsonb_build_object('name', 'Ola Owned', 'phone', pg_temp.w_phone('0801 000 0004')));
  PERFORM pg_temp.w_save(v_ghost, '48470000-0000-4000-8000-0000000000a6', jsonb_build_object('name', 'Gbenga Ghost', 'phone', pg_temp.w_phone('0801 000 0006')));
  PERFORM pg_temp.w_save(v_form, '48470000-0000-4000-8000-0000000000a7', '{"name":"Nameonly Person"}');
  PERFORM pg_temp.w_save(v_form, '48470000-0000-4000-8000-0000000000a8', jsonb_build_object('name', 'Nobody Carded', 'email', 'nobody@carded-w.ng'));
  UPDATE public.form_sessions SET last_activity_at = now() - interval '45 minutes' WHERE session_key = '48470000-0000-4000-8000-0000000000a1';
  UPDATE public.form_sessions SET last_activity_at = now() - interval '40 minutes' WHERE form_id IN (v_form, v_own, v_ghost)
     AND session_key <> '48470000-0000-4000-8000-0000000000a1';
END
$fx$;

-- The creator form's definition may need creator fields; save through the same path.
DO $cr$
BEGIN
  PERFORM pg_temp.w_save((SELECT id FROM w_ids WHERE k = 'cre'), '48470000-0000-4000-8000-0000000000a5',
                         jsonb_build_object('name', 'Chioma Creator', 'phone', pg_temp.w_phone('0801 000 0005')));
  UPDATE public.form_sessions SET last_activity_at = now() - interval '40 minutes'
   WHERE session_key = '48470000-0000-4000-8000-0000000000a5';
END
$cr$;

CREATE TEMP TABLE w_run AS SELECT public.forms_sessions_sweep() AS v;

-- Stands in for the cron transaction's COMMIT. On the old code this raises (F-1).
SET CONSTRAINTS ALL IMMEDIATE;

DO $t$
DECLARE
  v jsonb := (SELECT v FROM w_run);
  s public.form_sessions;
  r public.crm_records;
  v_src text;
BEGIN
  RAISE NOTICE 'sweep: %', v;
  -- ── W-1 the deferred angle ──
  -- a1 breaker (failed), a2 a3 a4 a5 linked (noted), a6 a8 on no card, a7 no contact: eight marked.
  PERFORM pg_temp.w_assert((v->>'failed')::int = 1 AND (v->>'noted')::int = 4 AND (v->>'cards')::int = 0 AND (v->>'unfinished')::int = 8,
                           'W-1 one session failed, four linked, no card made, eight marked: ' || v::text);
  SELECT * INTO s FROM public.form_sessions WHERE session_key = '48470000-0000-4000-8000-0000000000a1';
  -- (Its link to the card was made as it was saved; the sweep's own block, the note and follow-up, is what failed.)
  PERFORM pg_temp.w_assert(s.status = 'unfinished' AND s.outcome = 'failed', 'W-1 the breaking session is marked failed');
  PERFORM pg_temp.w_assert(NOT EXISTS (SELECT 1 FROM public.crm_alerts a WHERE a.dedupe_key = 'follow_up:form_session:' || s.id::text),
                           'W-1 and its follow-up was rolled back with its block');
  PERFORM pg_temp.w_assert(s.last_error LIKE '23514: w4847_deferred_breaker%', 'W-1 its error is kept: ' || COALESCE(s.last_error, 'null'));
  PERFORM pg_temp.w_assert(s.last_error NOT LIKE '%+234%' AND s.last_error NOT LIKE '%0801%', 'W-1 the error holds no contact detail');
  PERFORM pg_temp.w_assert(NOT EXISTS (SELECT 1 FROM public.crm_activity a WHERE a.record_id = (SELECT id FROM w_ids WHERE k = 'c_breaker') AND a.kind = 'note' AND a.body LIKE 'Started the form%'),
                           'W-1 the failed link was rolled back with its block');
  PERFORM pg_temp.w_assert((SELECT outcome FROM public.form_sessions WHERE session_key = '48470000-0000-4000-8000-0000000000a2') = 'card_found',
                           'W-1 the next session in the same run was still linked');

  -- ── W-2 a phone session: linked, with its follow-up ──
  SELECT * INTO s FROM public.form_sessions WHERE session_key = '48470000-0000-4000-8000-0000000000a2';
  SELECT * INTO r FROM public.crm_records WHERE id = s.crm_record_id;
  PERFORM pg_temp.w_assert(r.id = (SELECT id FROM w_ids WHERE k = 'c_ngozi') AND r.pipeline = 'hosts'
                           AND (SELECT l.state FROM public.card_links l WHERE l.source_table = 'form_sessions' AND l.source_id = s.id) = 'on_card',
                           'W-2 linked to the Hosts card that holds the phone');
  PERFORM pg_temp.w_assert(NOT EXISTS (SELECT 1 FROM public.crm_records c WHERE c.source = 'unfinished_form'), 'W-2 the sweep makes no card');
  PERFORM pg_temp.w_assert(s.work_card_id IS NULL AND NOT EXISTS (SELECT 1 FROM public.ops_work_cards w WHERE w.auto_key LIKE 'form_unfinished:%'),
                           'W-2 no Work card is made');
  PERFORM pg_temp.w_assert(EXISTS (
      SELECT 1 FROM public.crm_alerts a WHERE a.record_id = r.id AND a.kind = 'follow_up' AND a.cleared_at IS NULL AND a.due_by IS NOT NULL
         AND a.title LIKE 'WhatsApp them: they stopped the Host demo W form at step%' AND a.dedupe_key = 'follow_up:form_session:' || s.id::text),
                           'W-2 the follow-up is a Next up item on the card');
  PERFORM pg_temp.w_assert(EXISTS (SELECT 1 FROM public.crm_activity a WHERE a.record_id = r.id AND a.kind = 'note' AND a.body LIKE 'Started the form ''Host demo W''%'),
                           'W-2 History says where they stopped');

  -- ── W-3 email only; on no card; no contact ──
  SELECT * INTO s FROM public.form_sessions WHERE session_key = '48470000-0000-4000-8000-0000000000a3';
  SELECT * INTO r FROM public.crm_records WHERE id = s.crm_record_id;
  PERFORM pg_temp.w_assert(s.outcome = 'card_found' AND r.id = (SELECT id FROM w_ids WHERE k = 'c_emeka')
                           AND EXISTS (SELECT 1 FROM public.crm_alerts a WHERE a.record_id = r.id AND a.kind = 'follow_up' AND a.title LIKE 'Email them:%'),
                           'W-3 an email-only session is linked with an Email them follow-up');
  SELECT * INTO s FROM public.form_sessions WHERE session_key = '48470000-0000-4000-8000-0000000000a8';
  PERFORM pg_temp.w_assert(s.crm_record_id IS NULL AND (SELECT l.state FROM public.card_links l WHERE l.source_table = 'form_sessions' AND l.source_id = s.id) <> 'on_card',
                           'W-3 a person on no card stays a response (no card)');
  PERFORM pg_temp.w_assert((SELECT outcome FROM public.form_sessions WHERE session_key = '48470000-0000-4000-8000-0000000000a7') = 'no_contact',
                           'W-3 a name with neither phone nor email still gets no card');

  -- ── W-4 owners ──
  SELECT * INTO s FROM public.form_sessions WHERE session_key = '48470000-0000-4000-8000-0000000000a4';
  PERFORM pg_temp.w_assert(s.crm_record_id = (SELECT id FROM w_ids WHERE k = 'c_ola')
                           AND (SELECT array_agg(owner_email) FROM public.crm_record_owners WHERE record_id = s.crm_record_id) = ARRAY['w4847-owner@mingla-fixture.org'],
                           'W-4 the linked card keeps its own owner');
  SELECT * INTO s FROM public.form_sessions WHERE session_key = '48470000-0000-4000-8000-0000000000a6';
  PERFORM pg_temp.w_assert(s.crm_record_id IS NULL AND s.outcome IS DISTINCT FROM 'failed',
                           'W-4 a session on no card (its form names an owner not on the team) is not a failure');

  -- ── W-5 creator form ──
  SELECT * INTO s FROM public.form_sessions WHERE session_key = '48470000-0000-4000-8000-0000000000a5';
  SELECT * INTO r FROM public.crm_records WHERE id = s.crm_record_id;
  PERFORM pg_temp.w_assert(r.id = (SELECT id FROM w_ids WHERE k = 'c_chioma') AND r.pipeline = 'creators',
                           'W-5 a creator form''s session links to the Creators card');

  -- ── W-7 source gates ──
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.forms_session_make_card(uuid)'::regprocedure;
  PERFORM pg_temp.w_assert(NOT EXISTS (
      SELECT 1 FROM regexp_matches(v_src, '([a-z0-9._%+-]+)@usemingla\.com', 'gi') m(x) WHERE lower(m.x[1]) NOT IN ('system', 'forms')),
    'W-7 forms_session_make_card names no person''s address');
  PERFORM pg_temp.w_assert(v_src NOT LIKE '%crm_record_create_core%' AND v_src NOT LIKE '%card_make_graded%',
    'W-7 forms_session_make_card makes no card');
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.forms_sessions_sweep()'::regprocedure;
  PERFORM pg_temp.w_assert(v_src ~ 'SET CONSTRAINTS ALL IMMEDIATE;[^;]*(;[^;]*){0,3}EXCEPTION WHEN others THEN',
    'W-7 the sweep ends each session block with SET CONSTRAINTS ALL IMMEDIATE');
END
$t$;

-- ── W-6 a second sweep ──
CREATE TEMP TABLE w_run2 AS SELECT public.forms_sessions_sweep() AS v;
SET CONSTRAINTS ALL IMMEDIATE;
DO $t2$
DECLARE v jsonb := (SELECT v FROM w_run2);
BEGIN
  PERFORM pg_temp.w_assert((v->>'unfinished')::int = 0 AND (v->>'cards')::int = 0 AND (v->>'failed')::int = 0,
                           'W-6 a second sweep adds nothing and does not retry the failed session: ' || v::text);
  PERFORM pg_temp.w_assert((SELECT count(*) FROM public.crm_records WHERE source = 'unfinished_form') = 0, 'W-6 still no card made by the sweep');
END
$t2$;

-- ── W-8 the submit closes the follow-up ──
DO $t3$
DECLARE
  v jsonb;
  s public.form_sessions;
BEGIN
  v := public.forms_submit_core(jsonb_build_object(
    'idempotency_key', '48470000-0000-4000-8000-0000000000a2', 'form_id', (SELECT id FROM w_ids WHERE k = 'form'),
    'email', 'ngozi@ngozihall.ng',
    'answers', jsonb_build_object('name', 'Ngozi Good', 'email', 'ngozi@ngozihall.ng', 'phone', pg_temp.w_phone('0801 000 0002'),
                                  'venue', 'Ngozi Hall', 'icp', 'Events', 'social', jsonb_build_object('platform', 'instagram', 'value', '@ngozihall')),
    'time_zone', 'Africa/Lagos', 'time_zone_source', 'browser', 'page_path', '/host', 'placement', 'inline',
    'utm', '{}'::jsonb, 'ads_allowed', false));
  SELECT * INTO s FROM public.form_sessions WHERE session_key = '48470000-0000-4000-8000-0000000000a2';
  PERFORM pg_temp.w_assert(s.status = 'finished', 'W-8 the submit finishes the session');
  PERFORM pg_temp.w_assert(EXISTS (SELECT 1 FROM public.crm_activity a WHERE a.record_id = s.crm_record_id AND a.kind = 'note' AND a.body LIKE 'Finished the form at %'),
                           'W-8 the linked card gets a Finished note');
  PERFORM pg_temp.w_assert(NOT EXISTS (SELECT 1 FROM public.crm_alerts a WHERE a.record_id = s.crm_record_id AND a.kind = 'follow_up' AND a.cleared_at IS NULL)
                           AND EXISTS (SELECT 1 FROM public.crm_alerts a WHERE a.record_id = s.crm_record_id AND a.kind = 'follow_up' AND a.clear_reason = 'They finished the form.'),
                           'W-8 the follow-up the sweep set is cleared');
END
$t3$;
SET CONSTRAINTS ALL IMMEDIATE;

ROLLBACK;
