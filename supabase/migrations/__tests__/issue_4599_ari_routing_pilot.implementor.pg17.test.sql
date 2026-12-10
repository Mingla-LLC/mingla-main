-- MINGLA-INVARIANT: I-ARI-ROUTING-PILOT-GUARDED | issue #4599 | 20290111004599 changes nothing where no harmattanclub brand exists, switches the seeded ari-4637-w2-routing draft to a 0% pilot for that one brand with the Balanced models where it does, refuses (leaving nothing behind) when the version or rollout is not as seeded, and stays controllable from the Improvement Lab.
\set ON_ERROR_STOP on

-- Runs after the full replay, in which the migration already ran with no
-- Harmattan brand (a no-op). The test runs the REAL file with \ir (it wraps
-- itself in BEGIN/COMMIT, so this script holds no outer transaction) and
-- restores every row it touches at the end (suite-owned reset).
--   P-0  the replay left the seeded draft untouched (no brand: no-op)
--   P-1  re-running with no brands at all is still a no-op
--   P-2  a missing (or only deleted) Harmattan brand and each state guard
--        refuse, leaving nothing behind
--   P-3  with the brand: pilot 0 %, exact audience, version pilot, others untouched
--   P-4  a second run refuses
--   P-5  the Improvement Lab can pause, resume and roll the pilot back; an
--        expand carries the models with the row (why the header forbids it)

CREATE TEMP TABLE t4599 (key text PRIMARY KEY, val text);

CREATE FUNCTION pg_temp.expect_refusal(p_error text, p_like text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_error IS NULL OR p_error NOT LIKE p_like THEN
    RAISE EXCEPTION 'expected the migration to refuse with %, got %', p_like, p_error;
  END IF;
END $$;

CREATE FUNCTION pg_temp.rollout_row() RETURNS public.ari_rollouts
LANGUAGE sql AS $$
  SELECT r.* FROM public.ari_rollouts r
    JOIN public.ari_runtime_versions v ON v.id = r.runtime_version_id
   WHERE v.version_key = 'ari-4637-w2-routing' AND r.rollout_key = 'issue-4637-default'
$$;

CREATE FUNCTION pg_temp.assert_seeded_draft(p_label text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE r public.ari_rollouts; v public.ari_runtime_versions;
BEGIN
  r := pg_temp.rollout_row();
  SELECT * INTO v FROM public.ari_runtime_versions WHERE version_key = 'ari-4637-w2-routing';
  IF r.id IS NULL OR r.status <> 'draft' OR r.audience <> '{}'::jsonb OR r.rollout_percent <> 0
     OR r.started_at IS NOT NULL OR v.status <> 'candidate' OR v.activated_at IS NOT NULL THEN
    RAISE EXCEPTION '% the routing rollout must still be the seeded draft, got rollout % % % and version %',
      p_label, r.status, r.rollout_percent, r.audience, v.status;
  END IF;
END $$;

-- Fingerprint of every Ari rollout and version row except the pilot's own.
CREATE FUNCTION pg_temp.others_fingerprint() RETURNS text
LANGUAGE sql AS $$
  SELECT md5(
    coalesce((SELECT string_agg(to_jsonb(r)::text, ',' ORDER BY r.id) FROM public.ari_rollouts r
               WHERE r.id <> (pg_temp.rollout_row()).id), '')
    || '|' ||
    coalesce((SELECT string_agg(to_jsonb(v)::text, ',' ORDER BY v.id) FROM public.ari_runtime_versions v
               WHERE v.version_key <> 'ari-4637-w2-routing'), '')
  )
$$;

-- P-0
DO $p0$
BEGIN
  IF EXISTS (SELECT 1 FROM public.brands WHERE lower(slug) = 'harmattanclub') THEN
    RAISE EXCEPTION 'P-0 the replay database must not hold a harmattanclub brand';
  END IF;
  PERFORM pg_temp.assert_seeded_draft('P-0');
END $p0$;
INSERT INTO t4599 VALUES ('others', pg_temp.others_fingerprint());

-- P-1 With no brands at all (the replay) the file is a no-op; earlier suites
-- in this lane may have left brands behind, and then a missing Harmattan
-- brand must refuse instead (P-2a proves that branch either way).
SELECT NOT EXISTS (SELECT 1 FROM public.brands) AS no_brands \gset
\if :no_brands
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
SELECT pg_temp.assert_seeded_draft('P-1');
\endif

-- Fixture: an unrelated brand and a soft-deleted Harmattan twin.
DO $fixture$
DECLARE v_owner uuid := gen_random_uuid(); v_other uuid := gen_random_uuid();
  v_twin uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, created_at, updated_at)
  VALUES (v_owner, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          'owner-4599@example.test', now(), now());
  INSERT INTO public.creator_accounts (id, created_at) VALUES (v_owner, now());
  INSERT INTO public.brands (id, account_id, name, slug, default_currency, deleted_at)
  VALUES (v_other, v_owner, 'Issue 4599 Other Brand', 'issue-4599-other-brand', 'GBP', NULL),
         (v_twin, v_owner, 'Harmattan Club (old)', 'harmattanclub', 'GBP', now());
  INSERT INTO t4599 VALUES ('owner', v_owner::text), ('other', v_other::text), ('twin', v_twin::text);
END $fixture$;

-- P-2 refusals. Each tamper is made, the file run, the tamper undone.
\set ON_ERROR_STOP off

-- a: brands exist but only a deleted Harmattan twin: a wrong target refuses.
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%no active brand with slug harmattanclub%');

\set ON_ERROR_STOP on
DO $brand$
DECLARE v_brand uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.brands (id, account_id, name, slug, default_currency)
  VALUES (v_brand, (SELECT val::uuid FROM t4599 WHERE key = 'owner'), 'Harmattan Club', 'HarmattanClub', 'GBP');
  INSERT INTO t4599 VALUES ('brand', v_brand::text);
END $brand$;
\set ON_ERROR_STOP off

UPDATE public.ari_runtime_versions SET kind = 'combined'
 WHERE version_key = 'ari-4637-w2-routing';
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded candidate%');
UPDATE public.ari_runtime_versions SET kind = 'model'
 WHERE version_key = 'ari-4637-w2-routing';

UPDATE public.ari_rollouts SET status = 'paused' WHERE id = (pg_temp.rollout_row()).id;
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded draft%');
UPDATE public.ari_rollouts SET status = 'draft' WHERE id = (pg_temp.rollout_row()).id;

UPDATE public.ari_rollouts SET rollout_percent = 5 WHERE id = (pg_temp.rollout_row()).id;
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded draft%');
UPDATE public.ari_rollouts SET rollout_percent = 0 WHERE id = (pg_temp.rollout_row()).id;

UPDATE public.ari_runtime_versions SET config = config || '{"deep_model":"gemini-x"}'
 WHERE version_key = 'ari-4637-w2-routing';
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded candidate%');
UPDATE public.ari_runtime_versions SET config = config || '{"deep_model":null}'
 WHERE version_key = 'ari-4637-w2-routing';

UPDATE public.ari_rollouts SET audience = '{"brand_ids":[]}'
 WHERE id = (pg_temp.rollout_row()).id;
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded draft%');
UPDATE public.ari_rollouts SET audience = '{}' WHERE id = (pg_temp.rollout_row()).id;

INSERT INTO t4599 SELECT 'rollback', rollback_version_id::text FROM pg_temp.rollout_row();
UPDATE public.ari_rollouts SET rollback_version_id = NULL WHERE id = (pg_temp.rollout_row()).id;
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded draft%');
UPDATE public.ari_rollouts SET rollback_version_id = (SELECT val::uuid FROM t4599 WHERE key = 'rollback')
 WHERE id = (pg_temp.rollout_row()).id;

INSERT INTO public.ari_rollouts (runtime_version_id, rollout_key, status, audience, rollout_percent)
SELECT id, 'issue-4599-test-extra', 'paused', '{}', 0
  FROM public.ari_runtime_versions WHERE version_key = 'ari-4637-w2-routing';
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%already live%');
DELETE FROM public.ari_rollouts WHERE rollout_key = 'issue-4599-test-extra';

\set ON_ERROR_STOP on
SELECT pg_temp.assert_seeded_draft('P-2');

-- P-3
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
DO $p3$
DECLARE r public.ari_rollouts; v public.ari_runtime_versions; v_brand text;
BEGIN
  SELECT val INTO v_brand FROM t4599 WHERE key = 'brand';
  r := pg_temp.rollout_row();
  SELECT * INTO v FROM public.ari_runtime_versions WHERE version_key = 'ari-4637-w2-routing';
  IF r.status <> 'pilot' OR r.rollout_percent <> 0 OR r.started_at IS NULL THEN
    RAISE EXCEPTION 'P-3 rollout must be a started 0%% pilot, got % %', r.status, r.rollout_percent;
  END IF;
  IF r.audience IS DISTINCT FROM jsonb_build_object(
       'brand_ids', jsonb_build_array(v_brand),
       'config', jsonb_build_object('models', '{
         "answer_quick": ["anthropic:claude-haiku-5-5"],
         "answer_considered": ["anthropic:claude-sonnet-5-5"],
         "answer_deep": ["anthropic:claude-opus-5-5", "openai:gpt-6.2-sol"],
         "guest_draft": ["anthropic:claude-sonnet-5-5"],
         "intent": ["openai:gpt-6-luna"],
         "claim_check": ["amazon:ergo-1.0", "openai:gpt-6.2-sol"],
         "cross_check": true}'::jsonb)) THEN
    RAISE EXCEPTION 'P-3 audience must list only the brand with the Balanced models, got %', r.audience;
  END IF;
  IF v.status <> 'pilot' OR v.activated_at IS NULL
     OR v.config IS DISTINCT FROM '{"issue":4637,"slice":4,"daily_budget_micros":20000000,"deep_turns_per_brand_per_day":20,"deep_model":null}'::jsonb THEN
    RAISE EXCEPTION 'P-3 version must be pilot with its seeded config unchanged, got % %', v.status, v.config;
  END IF;
  IF pg_temp.others_fingerprint() IS DISTINCT FROM (SELECT val FROM t4599 WHERE key = 'others') THEN
    RAISE EXCEPTION 'P-3 no other Ari rollout or version row may change';
  END IF;
END $p3$;

-- P-4
\set ON_ERROR_STOP off
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded candidate%');
\set ON_ERROR_STOP on
SELECT CASE WHEN (pg_temp.rollout_row()).status = 'pilot' THEN NULL
       ELSE pg_temp.expect_refusal('P-4 the refused rerun changed the pilot', 'never') END;

-- P-5 the Improvement Lab drives the migrated row.
DO $admin$
DECLARE v_admin uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, email) VALUES (v_admin, 'ari4599-admin@example.test');
  INSERT INTO public.admin_users (email, role, status) VALUES ('ari4599-admin@example.test', 'admin', 'active');
  INSERT INTO t4599 VALUES ('admin', v_admin::text);
END $admin$;

BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', (SELECT val FROM t4599 WHERE key = 'admin'), true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', json_build_object(
  'sub', (SELECT val FROM t4599 WHERE key = 'admin'),
  'email', 'ari4599-admin@example.test', 'role', 'authenticated')::text, true);
DO $lab$
DECLARE v_id uuid; v_out jsonb; v_proposals text;
BEGIN
  SELECT r.id INTO v_id FROM public.ari_rollouts r
    JOIN public.ari_runtime_versions v ON v.id = r.runtime_version_id
   WHERE v.version_key = 'ari-4637-w2-routing' AND r.rollout_key = 'issue-4637-default';
  v_out := public.ari_admin_control_rollout('pause', v_id, NULL, NULL, NULL, NULL, NULL, 'P-5 pause the pilot');
  IF v_out ->> 'status' <> 'paused' THEN RAISE EXCEPTION 'P-5 pause, got %', v_out ->> 'status'; END IF;
  v_out := public.ari_admin_control_rollout('resume', v_id, NULL, NULL, NULL, NULL, NULL, 'P-5 resume the pilot');
  IF v_out ->> 'status' <> 'pilot' OR (v_out -> 'audience') -> 'config' IS NULL THEN
    RAISE EXCEPTION 'P-5 resume must restore the pilot with its models, got %', v_out;
  END IF;
  -- Why the header says never press Expand: the models ride on the row.
  v_out := public.ari_admin_control_rollout('expand', v_id, NULL, 10, NULL, NULL, NULL, 'P-5 expand pin');
  IF v_out ->> 'status' <> 'expanding'
     OR (v_out -> 'audience' -> 'config' -> 'models') IS NULL THEN
    RAISE EXCEPTION 'P-5 expand keeps the models on the row, got %', v_out;
  END IF;
  v_out := public.ari_admin_control_rollout('rollback', v_id, NULL, NULL, NULL, NULL, NULL, 'P-5 roll the pilot back');
  IF v_out ->> 'status' <> 'rolled_back' OR (v_out ->> 'rollout_percent')::int <> 0 THEN
    RAISE EXCEPTION 'P-5 rollback, got %', v_out;
  END IF;
END $lab$;
RESET ROLE;
DO $lab_after$
BEGIN
  IF (SELECT status FROM public.ari_runtime_versions WHERE version_key = 'ari-4637-w2-routing') <> 'rolled_back'
     OR (SELECT status FROM public.ari_runtime_versions WHERE version_key = 'ari-legacy-baseline') <> 'active' THEN
    RAISE EXCEPTION 'P-5 rollback must retire the routing version and keep the baseline active';
  END IF;
END $lab_after$;
-- The Lab's writes (audit rows included) are proven; undo them.
ROLLBACK;

-- Cleanup: back to the replayed state for the suites after this one.
UPDATE public.ari_rollouts
   SET status = 'draft', audience = '{}', rollout_percent = 0, started_at = NULL
 WHERE id = (pg_temp.rollout_row()).id;
UPDATE public.ari_runtime_versions SET status = 'candidate', activated_at = NULL
 WHERE version_key = 'ari-4637-w2-routing';
DELETE FROM public.admin_users WHERE email = 'ari4599-admin@example.test';
DELETE FROM public.brands WHERE id IN (SELECT val::uuid FROM t4599 WHERE key IN ('brand', 'other', 'twin'));
DELETE FROM auth.users WHERE id IN (SELECT val::uuid FROM t4599 WHERE key IN ('owner', 'admin'));
SELECT pg_temp.assert_seeded_draft('cleanup');
DO $done$
BEGIN
  IF pg_temp.others_fingerprint() IS DISTINCT FROM (SELECT val FROM t4599 WHERE key = 'others') THEN
    RAISE EXCEPTION 'cleanup: other Ari rows changed';
  END IF;
END $done$;
