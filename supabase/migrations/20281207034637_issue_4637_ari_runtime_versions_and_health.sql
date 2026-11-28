-- Issue #4637 — governed rollout rows for every Ari upgrade wave.
--
-- Every seed is deliberately inert: candidate version + draft rollout at 0%.
-- Reapplying never changes an operator-paused or rolled-back row.

BEGIN;

WITH seed(version_key, kind, config) AS (
  VALUES
    ('ari-4637-w1-tool-selection', 'toolset', '{"issue":4637,"slice":2}'::jsonb),
    ('ari-4637-w1-answers', 'combined', '{"issue":4637,"slice":2}'::jsonb),
    ('ari-4637-w1-flows', 'combined', '{"issue":4637,"slice":2}'::jsonb),
    ('ari-4637-w1-batch', 'combined', '{"issue":4637,"slice":3}'::jsonb),
    ('ari-4637-w1-memory', 'combined', '{"issue":4637,"slice":2}'::jsonb),
    ('ari-4637-w2-activity', 'policy', '{"issue":4637,"slice":4}'::jsonb),
    ('ari-4637-w2-latency', 'policy', '{"issue":4637,"slice":4}'::jsonb),
    ('ari-4637-w2-stream', 'combined', '{"issue":4637,"slice":5}'::jsonb),
    (
      'ari-4637-w2-routing',
      'model',
      '{"issue":4637,"slice":4,"daily_budget_micros":20000000,"deep_turns_per_brand_per_day":20,"deep_model":null}'::jsonb
    ),
    ('ari-4637-w3-shapes', 'combined', '{"issue":4637,"slice":6}'::jsonb)
)
INSERT INTO public.ari_runtime_versions (
  version_key,
  kind,
  status,
  config,
  config_digest
)
SELECT
  seed.version_key,
  seed.kind,
  'candidate',
  seed.config,
  encode(sha256(convert_to(seed.config::text, 'UTF8')), 'hex')
FROM seed
ON CONFLICT (version_key) DO NOTHING;

INSERT INTO public.ari_rollouts (
  runtime_version_id,
  rollout_key,
  status,
  audience,
  rollout_percent,
  rollback_version_id
)
SELECT
  candidate.id,
  'issue-4637-default',
  'draft',
  '{}'::jsonb,
  0,
  baseline.id
FROM public.ari_runtime_versions candidate
LEFT JOIN public.ari_runtime_versions baseline
  ON baseline.version_key = 'ari-legacy-baseline'
WHERE candidate.version_key IN (
  'ari-4637-w1-tool-selection',
  'ari-4637-w1-answers',
  'ari-4637-w1-flows',
  'ari-4637-w1-batch',
  'ari-4637-w1-memory',
  'ari-4637-w2-activity',
  'ari-4637-w2-latency',
  'ari-4637-w2-stream',
  'ari-4637-w2-routing',
  'ari-4637-w3-shapes'
)
ON CONFLICT (runtime_version_id, rollout_key) DO NOTHING;

COMMIT;
