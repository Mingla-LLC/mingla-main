-- MINGLA-INVARIANT: I-ARI-4637-ROLLOUTS-INERT | issue #4637 | Every delivery wave has exactly one candidate runtime and one draft zero-percent rollout; replay is idempotent and never overwrites an operator's runtime or rollout state.
\set ON_ERROR_STOP on
BEGIN;

DO $initial$
DECLARE
  v_keys text[] := ARRAY[
    'ari-4637-w1-tool-selection','ari-4637-w1-answers','ari-4637-w1-flows',
    'ari-4637-w1-batch','ari-4637-w1-memory','ari-4637-w2-activity',
    'ari-4637-w2-latency','ari-4637-w2-stream','ari-4637-w2-routing',
    'ari-4637-w3-shapes'
  ];
BEGIN
  IF (SELECT count(*) FROM public.ari_runtime_versions
      WHERE version_key=ANY(v_keys)) <> 10 THEN
    RAISE EXCEPTION 'M4 expected exactly ten runtime candidates';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.ari_runtime_versions
    WHERE version_key=ANY(v_keys)
      AND (status <> 'candidate'
        OR config_digest <> encode(sha256(convert_to(config::text,'UTF8')),'hex'))
  ) THEN
    RAISE EXCEPTION 'M4 runtime status or digest is wrong';
  END IF;
  IF (SELECT count(*) FROM public.ari_rollouts r
      JOIN public.ari_runtime_versions v ON v.id=r.runtime_version_id
      WHERE v.version_key=ANY(v_keys) AND r.rollout_key='issue-4637-default'
        AND r.status='draft' AND r.rollout_percent=0 AND r.audience='{}'::jsonb) <> 10 THEN
    RAISE EXCEPTION 'M4 rollouts are not exactly ten inert rows';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ari_runtime_versions
    WHERE version_key='ari-4637-w2-routing'
      AND config->>'daily_budget_micros'='20000000'
      AND config->>'deep_turns_per_brand_per_day'='20'
      AND config ? 'deep_model'
  ) THEN
    RAISE EXCEPTION 'M4 routing defaults are missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ari_runtime_versions
    WHERE version_key='ari-4637-w2-activity'
      AND config#>>'{pace,first_word_floor_ms}'='5700'
      AND config#>>'{pace,short_floor_ms}'='2000'
  ) THEN
    RAISE EXCEPTION 'M4 activity pace defaults are missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ari_rollouts r
    JOIN public.ari_runtime_versions v ON v.id=r.runtime_version_id
    WHERE v.version_key='ari_pace_legacy_hold'
      AND v.status='active' AND v.config->>'enabled'='true'
      AND r.rollout_key='issue-4637-legacy-client-safety'
      AND r.status='active' AND r.rollout_percent=100
      AND r.rollback_version_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'M4 legacy pace safety rollout is not active/rollbackable';
  END IF;
END;
$initial$;

UPDATE public.ari_runtime_versions
SET status='active', config=config || '{"operator_marker":"keep"}'::jsonb
WHERE version_key='ari-4637-w1-answers';
UPDATE public.ari_rollouts r
SET status='paused', rollout_percent=37,
    audience='{"brand_ids":["46370000-0000-4000-8000-000000000001"]}'::jsonb
FROM public.ari_runtime_versions v
WHERE r.runtime_version_id=v.id
  AND v.version_key='ari-4637-w1-answers'
  AND r.rollout_key='issue-4637-default';

COMMIT;
\ir ../20281207034637_issue_4637_ari_runtime_versions_and_health.sql

DO $replay$
BEGIN
  IF (SELECT count(*) FROM public.ari_runtime_versions
      WHERE version_key LIKE 'ari-4637-%') <> 10
     OR (SELECT status FROM public.ari_runtime_versions
         WHERE version_key='ari-4637-w1-answers') <> 'active'
     OR (SELECT config->>'operator_marker' FROM public.ari_runtime_versions
         WHERE version_key='ari-4637-w1-answers') <> 'keep' THEN
    RAISE EXCEPTION 'M4 replay mutated or duplicated runtime state';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ari_rollouts r
    JOIN public.ari_runtime_versions v ON v.id=r.runtime_version_id
    WHERE v.version_key='ari-4637-w1-answers'
      AND r.rollout_key='issue-4637-default' AND r.status='paused'
      AND r.rollout_percent=37
      AND r.audience->'brand_ids' ? '46370000-0000-4000-8000-000000000001'
  ) THEN
    RAISE EXCEPTION 'M4 replay overwrote operator rollout state';
  END IF;
END;
$replay$;

-- Restore the replay database because the migration's own COMMIT necessarily
-- ended the surrounding test transaction.
BEGIN;
UPDATE public.ari_runtime_versions
SET status='candidate',
    config=config-'operator_marker',
    config_digest=encode(sha256(convert_to((config-'operator_marker')::text,'UTF8')),'hex')
WHERE version_key='ari-4637-w1-answers';
UPDATE public.ari_rollouts r
SET status='draft', rollout_percent=0, audience='{}'::jsonb
FROM public.ari_runtime_versions v
WHERE r.runtime_version_id=v.id
  AND v.version_key='ari-4637-w1-answers'
  AND r.rollout_key='issue-4637-default';
COMMIT;
