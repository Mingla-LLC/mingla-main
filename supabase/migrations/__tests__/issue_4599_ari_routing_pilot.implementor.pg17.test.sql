-- MINGLA-INVARIANT: I-ARI-ROUTING-PILOT-GUARDED | issue #4599 | 20290111004599 changes nothing where no undeleted harmattanclub brand exists, turns the seeded ari-4637-w2-routing rollout into a 0% pilot for that one brand with the Balanced models where it does, refuses (leaving nothing behind) when the version or rollout is not as seeded, and stays controllable from the Improvement Lab.
\set ON_ERROR_STOP on

-- Runs after the full replay, in which the migration already ran with no
-- Harmattan brand (a no-op). The test runs the REAL file with \ir (it wraps
-- itself in BEGIN/COMMIT, so this script holds no outer transaction) and
-- restores every row it touches at the end (suite-owned reset).
--   P-0  the replay left the seeded draft untouched (no brand: no-op)
--   P-1  re-running with no active Harmattan brand (none, or only a deleted
--        twin beside other brands) is still a no-op and raises nothing
--   P-2  each state guard refuses with its own reason, leaving nothing behind
--   P-3  with the brand: pilot 0 %, exact audience, version pilot, others untouched
--   P-4  a second run refuses
--   P-5  the Improvement Lab can pause, resume and roll the pilot back; an
--        expand carries the models with the row (why the header forbids it);
--        the header's SQL kill switch leaves a rolled-back pilot alone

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
INSERT INTO t4599 SELECT 'rollout_seed', to_jsonb(pg_temp.rollout_row())::text;
INSERT INTO t4599 SELECT 'version_seed', to_jsonb(v)::text
  FROM public.ari_runtime_versions v WHERE v.version_key = 'ari-4637-w2-routing';

-- P-1a no Harmattan brand.
\set LAST_ERROR_MESSAGE ''
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
SELECT pg_temp.expect_refusal(coalesce(nullif(:'LAST_ERROR_MESSAGE', ''), 'no error'), 'no error');
SELECT pg_temp.assert_seeded_draft('P-1a');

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

-- P-1b other brands and only a deleted Harmattan twin: still a no-op.
\set LAST_ERROR_MESSAGE ''
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
SELECT pg_temp.expect_refusal(coalesce(nullif(:'LAST_ERROR_MESSAGE', ''), 'no error'), 'no error');
SELECT pg_temp.assert_seeded_draft('P-1b');

-- P-2 refusals. Each case: tamper, clear psql's last error, run the file with
-- stop off, turn stop back ON before asserting (so a failed assertion fails
-- the suite), undo the tamper, and check nothing was applied.

DO $brand$
DECLARE v_brand uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.brands (id, account_id, name, slug, default_currency)
  VALUES (v_brand, (SELECT val::uuid FROM t4599 WHERE key = 'owner'), 'Harmattan Club', 'HarmattanClub', 'GBP');
  INSERT INTO t4599 VALUES ('brand', v_brand::text);
END $brand$;

-- P-2b version config edited
UPDATE public.ari_runtime_versions SET config = config || '{"deep_model":"gemini-x"}' WHERE version_key = 'ari-4637-w2-routing';
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
\set ON_ERROR_STOP on
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded candidate%');
UPDATE public.ari_runtime_versions SET config = config || '{"deep_model":null}' WHERE version_key = 'ari-4637-w2-routing';
SELECT pg_temp.assert_seeded_draft('P-2b version config edited');

-- P-2c version kind not model
UPDATE public.ari_runtime_versions SET kind = 'combined' WHERE version_key = 'ari-4637-w2-routing';
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
\set ON_ERROR_STOP on
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded candidate%');
UPDATE public.ari_runtime_versions SET kind = 'model' WHERE version_key = 'ari-4637-w2-routing';
SELECT pg_temp.assert_seeded_draft('P-2c version kind not model');

-- P-2d version not candidate
UPDATE public.ari_runtime_versions SET status = 'draft' WHERE version_key = 'ari-4637-w2-routing';
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
\set ON_ERROR_STOP on
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded candidate%');
UPDATE public.ari_runtime_versions SET status = 'candidate' WHERE version_key = 'ari-4637-w2-routing';
SELECT pg_temp.assert_seeded_draft('P-2d version not candidate');

-- P-2e version row missing
UPDATE public.ari_runtime_versions SET version_key = 'ari-4637-w2-routing-moved' WHERE version_key = 'ari-4637-w2-routing';
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
\set ON_ERROR_STOP on
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded candidate%');
UPDATE public.ari_runtime_versions SET version_key = 'ari-4637-w2-routing' WHERE version_key = 'ari-4637-w2-routing-moved';
SELECT pg_temp.assert_seeded_draft('P-2e version row missing');

-- P-2f rollout paused
UPDATE public.ari_rollouts SET status = 'paused' WHERE id = (pg_temp.rollout_row()).id;
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
\set ON_ERROR_STOP on
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded draft%');
UPDATE public.ari_rollouts SET status = 'draft' WHERE id = (pg_temp.rollout_row()).id;
SELECT pg_temp.assert_seeded_draft('P-2f rollout paused');

-- P-2g rollout percent 5
UPDATE public.ari_rollouts SET rollout_percent = 5 WHERE id = (pg_temp.rollout_row()).id;
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
\set ON_ERROR_STOP on
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded draft%');
UPDATE public.ari_rollouts SET rollout_percent = 0 WHERE id = (pg_temp.rollout_row()).id;
SELECT pg_temp.assert_seeded_draft('P-2g rollout percent 5');

-- P-2h rollout audience not empty
UPDATE public.ari_rollouts SET audience = '{"brand_ids":[]}' WHERE id = (pg_temp.rollout_row()).id;
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
\set ON_ERROR_STOP on
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded draft%');
UPDATE public.ari_rollouts SET audience = '{}' WHERE id = (pg_temp.rollout_row()).id;
SELECT pg_temp.assert_seeded_draft('P-2h rollout audience not empty');

-- P-2i rollback target NULL
INSERT INTO t4599 SELECT 'rollback', rollback_version_id::text FROM pg_temp.rollout_row();
UPDATE public.ari_rollouts SET rollback_version_id = NULL WHERE id = (pg_temp.rollout_row()).id;
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
\set ON_ERROR_STOP on
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded draft%');
UPDATE public.ari_rollouts SET rollback_version_id = (SELECT val::uuid FROM t4599 WHERE key = 'rollback') WHERE id = (pg_temp.rollout_row()).id;
SELECT pg_temp.assert_seeded_draft('P-2i rollback target NULL');

-- P-2j rollback target not the legacy baseline
UPDATE public.ari_rollouts SET rollback_version_id = (SELECT id FROM public.ari_runtime_versions WHERE version_key = 'ari-4637-w2-routing') WHERE id = (pg_temp.rollout_row()).id;
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
\set ON_ERROR_STOP on
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded draft%');
UPDATE public.ari_rollouts SET rollback_version_id = (SELECT val::uuid FROM t4599 WHERE key = 'rollback') WHERE id = (pg_temp.rollout_row()).id;
SELECT pg_temp.assert_seeded_draft('P-2j rollback target not the legacy baseline');

-- P-2k legacy baseline missing
UPDATE public.ari_runtime_versions SET version_key = 'ari-legacy-baseline-moved' WHERE version_key = 'ari-legacy-baseline';
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
\set ON_ERROR_STOP on
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded draft%');
UPDATE public.ari_runtime_versions SET version_key = 'ari-legacy-baseline' WHERE version_key = 'ari-legacy-baseline-moved';
SELECT pg_temp.assert_seeded_draft('P-2k legacy baseline missing');

-- P-2l rollout row missing
UPDATE public.ari_rollouts SET rollout_key = 'issue-4599-moved' WHERE id = (pg_temp.rollout_row()).id;
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
\set ON_ERROR_STOP on
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded draft%');
UPDATE public.ari_rollouts SET rollout_key = 'issue-4637-default' WHERE rollout_key = 'issue-4599-moved' AND runtime_version_id = (SELECT id FROM public.ari_runtime_versions WHERE version_key = 'ari-4637-w2-routing');
SELECT pg_temp.assert_seeded_draft('P-2l rollout row missing');

-- P-2m another live rollout of the version
INSERT INTO public.ari_rollouts (runtime_version_id, rollout_key, status, audience, rollout_percent)
SELECT id, 'issue-4599-test-extra', 'paused', '{}', 0
  FROM public.ari_runtime_versions WHERE version_key = 'ari-4637-w2-routing';
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
\set ON_ERROR_STOP on
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%already live%');
DELETE FROM public.ari_rollouts WHERE rollout_key = 'issue-4599-test-extra';
SELECT pg_temp.assert_seeded_draft('P-2m another live rollout of the version');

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

-- P-4 a second run refuses and leaves the pilot as it was.
SELECT to_jsonb(pg_temp.rollout_row()) AS pilot_before \gset
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
\ir ../20290111004599_issue_4599_ari_routing_pilot.sql
\set ON_ERROR_STOP on
SELECT pg_temp.expect_refusal(:'LAST_ERROR_MESSAGE', '%is not the seeded candidate%');
SELECT pg_temp.expect_refusal(
  CASE WHEN to_jsonb(pg_temp.rollout_row()) = :'pilot_before'::jsonb THEN 'unchanged' END,
  'unchanged');

-- P-5 the Improvement Lab drives the migrated row.
DO $admin$
DECLARE v_admin uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, email) VALUES (v_admin, 'ari4599-admin@example.test');
  INSERT INTO public.admin_users (email, role, status) VALUES ('ari4599-admin@example.test', 'admin', 'active');
  INSERT INTO t4599 VALUES ('admin', v_admin::text);
END $admin$;

INSERT INTO t4599 SELECT 'rollout', (pg_temp.rollout_row()).id::text;
GRANT SELECT ON t4599 TO authenticated;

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
  -- authenticated cannot read the rollout tables; the id was stored above.
  SELECT val::uuid INTO v_id FROM t4599 WHERE key = 'rollout';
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
-- The header's SQL kill switch never touches a rolled-back pilot (a paused
-- row could be resumed by the Lab, bringing the models back).
DO $kill$
DECLARE v_count integer;
BEGIN
  UPDATE public.ari_rollouts r SET status = 'paused', updated_at = now()
    FROM public.ari_runtime_versions v
   WHERE r.runtime_version_id = v.id
     AND v.version_key = 'ari-4637-w2-routing'
     AND r.rollout_key = 'issue-4637-default'
     AND r.status IN ('pilot', 'expanding', 'active');
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 0 THEN RAISE EXCEPTION 'P-5 the kill switch must not touch a rolled-back pilot'; END IF;
END $kill$;
-- The Lab's writes (audit rows included) are proven; undo them.
ROLLBACK;

-- Cleanup: back to the replayed state for the suites after this one.
UPDATE public.ari_rollouts r
   SET status = seed.status, audience = seed.audience, rollout_percent = seed.rollout_percent,
       started_at = seed.started_at, updated_at = seed.updated_at
  FROM jsonb_populate_record(NULL::public.ari_rollouts,
         (SELECT val::jsonb FROM t4599 WHERE key = 'rollout_seed')) seed
 WHERE r.id = seed.id;
UPDATE public.ari_runtime_versions v
   SET status = seed.status, activated_at = seed.activated_at
  FROM jsonb_populate_record(NULL::public.ari_runtime_versions,
         (SELECT val::jsonb FROM t4599 WHERE key = 'version_seed')) seed
 WHERE v.id = seed.id;
DELETE FROM public.admin_users WHERE email = 'ari4599-admin@example.test';
DELETE FROM public.brands WHERE id IN (SELECT val::uuid FROM t4599 WHERE key IN ('brand', 'other', 'twin'));
DELETE FROM auth.users WHERE id IN (SELECT val::uuid FROM t4599 WHERE key IN ('owner', 'admin'));
SELECT pg_temp.assert_seeded_draft('cleanup');
DO $done$
BEGIN
  IF to_jsonb(pg_temp.rollout_row()) IS DISTINCT FROM (SELECT val::jsonb FROM t4599 WHERE key = 'rollout_seed')
     OR (SELECT to_jsonb(v) FROM public.ari_runtime_versions v WHERE v.version_key = 'ari-4637-w2-routing')
        IS DISTINCT FROM (SELECT val::jsonb FROM t4599 WHERE key = 'version_seed') THEN
    RAISE EXCEPTION 'cleanup: the routing version and rollout must equal their replayed rows exactly';
  END IF;
  IF pg_temp.others_fingerprint() IS DISTINCT FROM (SELECT val FROM t4599 WHERE key = 'others') THEN
    RAISE EXCEPTION 'cleanup: other Ari rows changed';
  END IF;
END $done$;
