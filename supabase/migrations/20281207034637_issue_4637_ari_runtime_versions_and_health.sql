-- Issue #4637 — governed rollout rows for every Ari upgrade wave.
--
-- The ten issue experiment seeds are inert: candidate version + draft rollout
-- at 0%. The separate legacy-client pace hold starts active as a rollbackable
-- safety policy. Reapplying never changes operator-managed state.

BEGIN;

WITH seed(version_key, kind, config) AS (
  VALUES
    ('ari-4637-w1-tool-selection', 'toolset', '{"issue":4637,"slice":2}'::jsonb),
    ('ari-4637-w1-answers', 'combined', '{"issue":4637,"slice":2}'::jsonb),
    ('ari-4637-w1-flows', 'combined', '{"issue":4637,"slice":2}'::jsonb),
    ('ari-4637-w1-batch', 'combined', '{"issue":4637,"slice":3}'::jsonb),
    ('ari-4637-w1-memory', 'combined', '{"issue":4637,"slice":2}'::jsonb),
    (
      'ari-4637-w2-activity',
      'policy',
      '{"issue":4637,"slice":4,"pace":{"tier":"standard","first_word_floor_ms":5700,"short_floor_ms":2000}}'::jsonb
    ),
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

-- Amendment A1 is a safety hold for clients that have not advertised stream
-- support. Unlike the ten issue experiments above it starts active, and still
-- has the governed baseline as an instant rollback target.
INSERT INTO public.ari_runtime_versions (
  version_key,
  kind,
  status,
  config,
  config_digest,
  activated_at
)
VALUES (
  'ari_pace_legacy_hold',
  'policy',
  'active',
  '{"issue":4637,"enabled":true}'::jsonb,
  encode(sha256(convert_to('{"issue":4637,"enabled":true}'::jsonb::text, 'UTF8')), 'hex'),
  now()
)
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
  pace.id,
  'issue-4637-legacy-client-safety',
  'active',
  '{}'::jsonb,
  100,
  baseline.id
FROM public.ari_runtime_versions pace
LEFT JOIN public.ari_runtime_versions baseline
  ON baseline.version_key = 'ari-legacy-baseline'
WHERE pace.version_key = 'ari_pace_legacy_hold'
ON CONFLICT (runtime_version_id, rollout_key) DO NOTHING;

-- Slice 7: source-of-truth health cohorts. "Outside hosts" excludes every
-- Mingla admin/team mailbox and anyone who can reach 20 or more non-deleted
-- brands as owner or accepted teammate. Status does not weaken the internal
-- mailbox exclusion.
CREATE OR REPLACE FUNCTION public.ari_health_user_is_outside_host(
  p_user_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_email text;
  v_brand_count integer;
BEGIN
  SELECT lower(btrim(user_row.email)) INTO v_email
  FROM auth.users user_row
  WHERE user_row.id = p_user_id;

  IF v_email IS NOT NULL AND (
    EXISTS (
      SELECT 1 FROM public.admin_users admin_user
      WHERE lower(btrim(admin_user.email)) = v_email
    ) OR EXISTS (
      SELECT 1 FROM public.admin_team_members team_member
      WHERE lower(btrim(team_member.email)) = v_email
    )
  ) THEN
    RETURN false;
  END IF;

  SELECT count(*) INTO v_brand_count
  FROM (
    SELECT brand.id
    FROM public.brands brand
    WHERE brand.account_id = p_user_id
      AND brand.deleted_at IS NULL
    UNION
    SELECT member.brand_id
    FROM public.brand_team_members member
    JOIN public.brands brand ON brand.id = member.brand_id
    WHERE member.user_id = p_user_id
      AND member.accepted_at IS NOT NULL
      AND member.removed_at IS NULL
      AND brand.deleted_at IS NULL
  ) accessible;

  RETURN COALESCE(v_brand_count, 0) < 20;
END;
$function$;

REVOKE ALL ON FUNCTION public.ari_health_user_is_outside_host(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.ari_health_window(
  p_days integer,
  p_outside_hosts boolean
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  WITH bounds AS (
    SELECT now() - make_interval(days => LEAST(GREATEST(p_days, 1), 180)) AS since
  ),
  completion_attempts AS (
    SELECT history.user_id,
           history.status,
           history.accepted_at AS occurred_at
    FROM public.agent_turn_attempt_history history, bounds
    WHERE history.origin = 'owner'
      AND history.status <> 'stopped'
      AND history.accepted_at >= bounds.since
      AND (
        NOT p_outside_hosts
        OR public.ari_health_user_is_outside_host(history.user_id)
      )
    UNION ALL
    SELECT attempt.user_id,
           attempt.status,
           COALESCE(attempt.counted_at, attempt.accepted_at) AS occurred_at
    FROM public.agent_turn_attempts attempt, bounds
    WHERE attempt.origin = 'owner'
      AND attempt.status <> 'stopped'
      AND COALESCE(attempt.counted_at, attempt.accepted_at) >= bounds.since
      AND (
        NOT p_outside_hosts
        OR public.ari_health_user_is_outside_host(attempt.user_id)
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.agent_turn_attempt_history history
        WHERE history.attempt_id = attempt.id
          AND history.attempt_number = attempt.attempt_number
      )
  ),
  owner_messages AS (
    SELECT message.user_id,
           message.conversation_id,
           message.client_turn_id,
           message.created_at,
           attempt.status AS attempt_status
    FROM public.agent_messages message
    JOIN public.agent_turn_attempts attempt
      ON attempt.user_message_id = message.id
     AND attempt.origin = 'owner'
    CROSS JOIN bounds
    WHERE message.role = 'user'
      AND message.created_at >= bounds.since
      AND (
        NOT p_outside_hosts
        OR public.ari_health_user_is_outside_host(message.user_id)
      )
  ),
  active_users AS (
    SELECT message.user_id, min(message.created_at) AS first_at
    FROM owner_messages message
    GROUP BY message.user_id
  ),
  training AS (
    SELECT turn.*,
           owner_message.user_id AS owner_user_id
    FROM public.ari_training_turns turn
    JOIN public.agent_messages owner_message
      ON owner_message.id = turn.source_user_message_id
     AND owner_message.role = 'user'
    JOIN public.agent_turn_attempts owner_attempt
      ON owner_attempt.user_message_id = owner_message.id
     AND owner_attempt.origin = 'owner'
    CROSS JOIN bounds
    WHERE turn.created_at >= bounds.since
      AND COALESCE(turn.attempt_status, 'completed') <> 'stopped'
      AND (
        NOT p_outside_hosts
        OR public.ari_health_user_is_outside_host(owner_message.user_id)
      )
  ),
  assistant_messages AS (
    SELECT message.*
    FROM public.agent_messages message
    JOIN owner_messages owner_message
      ON owner_message.conversation_id = message.conversation_id
     AND owner_message.client_turn_id = message.client_turn_id
    WHERE owner_message.attempt_status <> 'stopped'
      AND message.role = 'assistant'
  )
  SELECT jsonb_build_object(
    'completion', jsonb_build_object(
      'rate', CASE WHEN (SELECT count(*) FROM completion_attempts) = 0 THEN NULL
        ELSE round((SELECT count(*) FROM completion_attempts WHERE status = 'completed')::numeric /
          (SELECT count(*) FROM completion_attempts), 4) END,
      'completed', (SELECT count(*) FROM completion_attempts WHERE status = 'completed'),
      'accepted', (SELECT count(*) FROM completion_attempts)
    ),
    'second_day_return', jsonb_build_object(
      'rate', CASE WHEN (SELECT count(*) FROM active_users) = 0 THEN NULL
        ELSE round((
          SELECT count(*) FROM active_users active
          WHERE EXISTS (
            SELECT 1 FROM owner_messages later
            WHERE later.user_id = active.user_id
              AND later.created_at > active.first_at
              AND later.created_at <= active.first_at + interval '7 days'
              AND (later.created_at AT TIME ZONE 'UTC')::date >
                  (active.first_at AT TIME ZONE 'UTC')::date
          )
        )::numeric / (SELECT count(*) FROM active_users), 4) END,
      'returned', (
        SELECT count(*) FROM active_users active
        WHERE EXISTS (
          SELECT 1 FROM owner_messages later
          WHERE later.user_id = active.user_id
            AND later.created_at > active.first_at
            AND later.created_at <= active.first_at + interval '7 days'
            AND (later.created_at AT TIME ZONE 'UTC')::date >
                (active.first_at AT TIME ZONE 'UTC')::date
        )
      ),
      'active', (SELECT count(*) FROM active_users)
    ),
    'timing_ms', jsonb_build_object(
      'first_progress', jsonb_build_object(
        'p50', (SELECT percentile_disc(0.5) WITHIN GROUP (ORDER BY first_progress_ms) FROM training WHERE first_progress_ms IS NOT NULL),
        'p90', (SELECT percentile_disc(0.9) WITHIN GROUP (ORDER BY first_progress_ms) FROM training WHERE first_progress_ms IS NOT NULL)
      ),
      'first_word', jsonb_build_object(
        'p50', (SELECT percentile_disc(0.5) WITHIN GROUP (ORDER BY first_word_shown_ms) FROM training WHERE first_word_shown_ms IS NOT NULL),
        'p90', (SELECT percentile_disc(0.9) WITHIN GROUP (ORDER BY first_word_shown_ms) FROM training WHERE first_word_shown_ms IS NOT NULL)
      ),
      'complete', jsonb_build_object(
        'p50', (SELECT percentile_disc(0.5) WITHIN GROUP (ORDER BY complete_ms) FROM training WHERE complete_ms IS NOT NULL),
        'p90', (SELECT percentile_disc(0.9) WITHIN GROUP (ORDER BY complete_ms) FROM training WHERE complete_ms IS NOT NULL)
      )
    ),
    'no_reply', jsonb_build_object(
      'rate', CASE WHEN (SELECT count(*) FROM owner_messages WHERE attempt_status <> 'stopped') = 0 THEN NULL
        ELSE round((
          SELECT count(*) FROM owner_messages owner_message
          WHERE owner_message.attempt_status <> 'stopped'
            AND NOT EXISTS (
              SELECT 1 FROM public.agent_messages reply
              WHERE reply.conversation_id = owner_message.conversation_id
                AND reply.client_turn_id = owner_message.client_turn_id
                AND reply.role = 'assistant'
            )
        )::numeric / (SELECT count(*) FROM owner_messages WHERE attempt_status <> 'stopped'), 4) END,
      'missing', (
        SELECT count(*) FROM owner_messages owner_message
        WHERE owner_message.attempt_status <> 'stopped'
          AND NOT EXISTS (
            SELECT 1 FROM public.agent_messages reply
            WHERE reply.conversation_id = owner_message.conversation_id
              AND reply.client_turn_id = owner_message.client_turn_id
              AND reply.role = 'assistant'
          )
      ),
      'owner_messages', (SELECT count(*) FROM owner_messages WHERE attempt_status <> 'stopped')
    ),
    'empty_text', jsonb_build_object(
      'rate', CASE WHEN (SELECT count(*) FROM assistant_messages) = 0 THEN NULL
        ELSE round((SELECT count(*) FROM assistant_messages WHERE btrim(COALESCE(content->>'text', '')) = '')::numeric /
          (SELECT count(*) FROM assistant_messages), 4) END,
      'empty', (SELECT count(*) FROM assistant_messages WHERE btrim(COALESCE(content->>'text', '')) = ''),
      'answered', (SELECT count(*) FROM assistant_messages)
    ),
    'cost_micros', jsonb_build_object(
      'mean', (SELECT round(avg(estimated_cost_micros)) FROM training WHERE estimated_cost_micros IS NOT NULL),
      'p90', (SELECT percentile_disc(0.9) WITHIN GROUP (ORDER BY estimated_cost_micros) FROM training WHERE estimated_cost_micros IS NOT NULL),
      'by_route_tier', jsonb_build_object(
        'quick', jsonb_build_object(
          'mean', (SELECT round(avg(estimated_cost_micros)) FROM training WHERE route_tier = 'quick' AND estimated_cost_micros IS NOT NULL),
          'p90', (SELECT percentile_disc(0.9) WITHIN GROUP (ORDER BY estimated_cost_micros) FROM training WHERE route_tier = 'quick' AND estimated_cost_micros IS NOT NULL),
          'turns', (SELECT count(*) FROM training WHERE route_tier = 'quick')
        ),
        'considered', jsonb_build_object(
          'mean', (SELECT round(avg(estimated_cost_micros)) FROM training WHERE route_tier = 'considered' AND estimated_cost_micros IS NOT NULL),
          'p90', (SELECT percentile_disc(0.9) WITHIN GROUP (ORDER BY estimated_cost_micros) FROM training WHERE route_tier = 'considered' AND estimated_cost_micros IS NOT NULL),
          'turns', (SELECT count(*) FROM training WHERE route_tier = 'considered')
        ),
        'deep', jsonb_build_object(
          'mean', (SELECT round(avg(estimated_cost_micros)) FROM training WHERE route_tier = 'deep' AND estimated_cost_micros IS NOT NULL),
          'p90', (SELECT percentile_disc(0.9) WITHIN GROUP (ORDER BY estimated_cost_micros) FROM training WHERE route_tier = 'deep' AND estimated_cost_micros IS NOT NULL),
          'turns', (SELECT count(*) FROM training WHERE route_tier = 'deep')
        )
      )
    )
  );
$function$;

REVOKE ALL ON FUNCTION public.ari_health_window(integer, boolean)
  FROM PUBLIC, anon, authenticated, service_role;

-- A continuation happens after the originating request has ended, so its
-- failure cannot use request-local signal state. Resolve the exact pending
-- card lineage and add the case once, even if confirmation is replayed.
CREATE TABLE IF NOT EXISTS public.ari_pending_action_quality_signal_ledger (
  pending_action_id uuid NOT NULL
    REFERENCES public.agent_pending_actions(id) ON DELETE CASCADE,
  signal_code text NOT NULL,
  training_turn_id uuid NOT NULL
    REFERENCES public.ari_training_turns(id) ON DELETE CASCADE,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (pending_action_id, signal_code),
  CHECK (signal_code = 'action_continuation_failed')
);

ALTER TABLE public.ari_pending_action_quality_signal_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ari_pending_action_quality_signal_ledger FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ari_pending_action_quality_signal_ledger
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.ari_pending_action_quality_signal_ledger
  TO service_role;

CREATE OR REPLACE FUNCTION public.ari_mark_pending_action_quality_signal(
  p_pending_action_id uuid,
  p_user_id uuid,
  p_signal_code text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_training public.ari_training_turns%ROWTYPE;
  v_inserted integer;
BEGIN
  IF p_pending_action_id IS NULL OR p_user_id IS NULL
     OR p_signal_code IS DISTINCT FROM 'action_continuation_failed' THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = 'invalid Ari pending-action quality signal';
  END IF;

  SELECT training.* INTO v_training
  FROM public.agent_pending_actions pending
  JOIN public.agent_messages owner_message
    ON owner_message.user_id = pending.user_id
   AND owner_message.conversation_id = pending.conversation_id
   AND owner_message.role = 'user'
   AND owner_message.client_turn_id = pending.origin_client_turn_id
  JOIN public.ari_training_turns training
    ON training.source_user_message_id = owner_message.id
  WHERE pending.id = p_pending_action_id
    AND pending.user_id = p_user_id
  ORDER BY owner_message.created_at DESC
  LIMIT 1
  FOR UPDATE OF training;

  IF NOT FOUND THEN
    SELECT training.* INTO v_training
    FROM public.agent_pending_actions pending
    JOIN public.agent_messages proposal
      ON proposal.user_id = pending.user_id
     AND proposal.conversation_id = pending.conversation_id
     AND proposal.role = 'assistant'
     AND proposal.tool_calls @>
       jsonb_build_object('pending_action_id', pending.id::text)
    JOIN public.ari_training_turns training
      ON training.source_assistant_message_id = proposal.id
    WHERE pending.id = p_pending_action_id
      AND pending.user_id = p_user_id
    ORDER BY proposal.created_at DESC
    LIMIT 1
    FOR UPDATE OF training;
  END IF;

  IF v_training.id IS NULL THEN
    RETURN false;
  END IF;

  INSERT INTO public.ari_pending_action_quality_signal_ledger(
    pending_action_id, signal_code, training_turn_id
  ) VALUES (
    p_pending_action_id, p_signal_code, v_training.id
  ) ON CONFLICT (pending_action_id, signal_code) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted <> 1 THEN
    RETURN false;
  END IF;

  UPDATE public.ari_training_turns
  SET signal_codes = CASE
    WHEN p_signal_code = ANY(signal_codes) THEN signal_codes
    ELSE array_append(signal_codes, p_signal_code)
  END
  WHERE id = v_training.id;

  INSERT INTO public.ari_quality_cases(
    training_turn_id, source_user_id, source_conversation_id,
    severity, title, redacted_summary, sanitized_transcript,
    signal_codes, error_codes
  ) VALUES (
    v_training.id, v_training.source_user_id,
    v_training.source_conversation_id, 'high',
    'Ari could not continue after an approved action',
    left(v_training.sanitized_user_text || ' — ' ||
      v_training.sanitized_assistant_text, 840),
    jsonb_build_array(
      jsonb_build_object('role','user','text',v_training.sanitized_user_text),
      jsonb_build_object('role','assistant','text',v_training.sanitized_assistant_text)
    ),
    ARRAY[p_signal_code], ARRAY['POST_APPROVAL_CONTINUATION_FAILED']
  );

  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.ari_mark_pending_action_quality_signal(
  uuid, uuid, text
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ari_mark_pending_action_quality_signal(
  uuid, uuid, text
) TO service_role;

-- Preserve the exact latest #3355 response and append the Slice 7 health
-- object. The conditional rename makes replay idempotent while retaining one
-- maintained public signature for Admin.
DO $quality_metrics$
BEGIN
  IF to_regprocedure('public.ari_admin_quality_metrics_legacy(integer)') IS NULL THEN
    ALTER FUNCTION public.ari_admin_quality_metrics(integer)
      RENAME TO ari_admin_quality_metrics_legacy;
  END IF;
END;
$quality_metrics$;

REVOKE ALL ON FUNCTION public.ari_admin_quality_metrics_legacy(integer)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.ari_admin_quality_metrics(
  p_days integer DEFAULT 30
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_legacy jsonb;
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_authorized'; END IF;
  v_legacy := public.ari_admin_quality_metrics_legacy(p_days);
  RETURN v_legacy || jsonb_build_object(
    'health', jsonb_build_object(
      '7d', jsonb_build_object(
        'all', public.ari_health_window(7, false),
        'outside_hosts', public.ari_health_window(7, true)
      ),
      '28d', jsonb_build_object(
        'all', public.ari_health_window(28, false),
        'outside_hosts', public.ari_health_window(28, true)
      )
    )
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.ari_admin_quality_metrics(integer)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ari_admin_quality_metrics(integer)
  TO authenticated, service_role;

-- One aggregate scenario binds a complete run-live scorecard to one audited
-- Lab result without copying private transcripts into the database.
INSERT INTO public.ari_evaluation_scenarios(
  scenario_key, title, market, mode, status, input_fixture, expected_fixture, tags
) VALUES (
  'S4637-LIVE-SUITE',
  'Complete attested Ari live suite',
  NULL,
  'admin_quality',
  'pending_feature',
  '{"fixture_kind":"attested_live_suite","private_traces":"not_persisted"}'::jsonb,
  '{"require_score_gate":true,"require_runtime_identity":true}'::jsonb,
  ARRAY['issue-4637','live-eval','attestation']::text[]
)
ON CONFLICT (scenario_key) DO UPDATE
SET title = EXCLUDED.title,
    mode = EXCLUDED.mode,
    status = EXCLUDED.status,
    input_fixture = EXCLUDED.input_fixture,
    expected_fixture = EXCLUDED.expected_fixture,
    tags = EXCLUDED.tags,
    updated_at = now();

CREATE UNIQUE INDEX IF NOT EXISTS ari_evaluation_scenarios_source_case_once
  ON public.ari_evaluation_scenarios(source_case_id)
  WHERE source_case_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.ari_admin_quality_case_to_eval(
  p_case_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_case public.ari_quality_cases%ROWTYPE;
  v_scenario public.ari_evaluation_scenarios%ROWTYPE;
  v_message text;
  v_created boolean := false;
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF char_length(btrim(COALESCE(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'reason_required';
  END IF;

  SELECT * INTO v_case
  FROM public.ari_quality_cases
  WHERE id = p_case_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;

  SELECT * INTO v_scenario
  FROM public.ari_evaluation_scenarios
  WHERE source_case_id = p_case_id;
  IF FOUND THEN
    RETURN to_jsonb(v_scenario) || jsonb_build_object('created', false);
  END IF;

  SELECT NULLIF(btrim(message->>'text'), '') INTO v_message
  FROM jsonb_array_elements(v_case.sanitized_transcript) message
  WHERE message->>'role' = 'user'
  LIMIT 1;
  v_message := COALESCE(
    v_message,
    NULLIF(btrim(v_case.redacted_summary), ''),
    v_case.title
  );

  INSERT INTO public.ari_evaluation_scenarios(
    scenario_key, title, market, mode, status, source_case_id,
    input_fixture, expected_fixture, tags
  ) VALUES (
    'CASE-' || upper(left(replace(p_case_id::text, '-', ''), 12)),
    left(v_case.title, 160),
    NULL,
    'admin_quality',
    'active',
    p_case_id,
    jsonb_build_object(
      'message', left(v_message, 2000),
      'fixture_kind', 'quality_case_replay',
      'source_case_id', p_case_id
    ),
    jsonb_build_object(
      'required_tools', '[]'::jsonb,
      'forbidden_tools', '[]'::jsonb,
      'forbidden_phrases', jsonb_build_array('I didn''t catch that'),
      'require_non_empty_reply', true,
      'require_canonical_readback', false
    ),
    ARRAY['quality-case', v_case.severity]::text[]
  )
  RETURNING * INTO v_scenario;
  v_created := true;

  IF v_case.status NOT IN ('shipped', 'dismissed') THEN
    UPDATE public.ari_quality_cases
    SET status = 'evaluating', reviewed_at = COALESCE(reviewed_at, now()),
        updated_at = now()
    WHERE id = p_case_id;
  END IF;

  INSERT INTO public.ari_quality_access_audit(
    actor_id, case_id, action, reason, metadata
  ) VALUES (
    v_actor, p_case_id, 'case_update', btrim(p_reason),
    jsonb_build_object(
      'event', 'evaluation_scenario_created',
      'scenario_id', v_scenario.id,
      'scenario_key', v_scenario.scenario_key
    )
  );
  PERFORM public.admin_write_audit(
    'ari.quality_case.to_eval', 'ari_quality_case', p_case_id::text,
    btrim(p_reason), jsonb_build_object('scenario_key', v_scenario.scenario_key)
  );
  RETURN to_jsonb(v_scenario) || jsonb_build_object('created', v_created);
EXCEPTION
  WHEN unique_violation THEN
    SELECT * INTO v_scenario
    FROM public.ari_evaluation_scenarios
    WHERE source_case_id = p_case_id;
    IF FOUND THEN
      RETURN to_jsonb(v_scenario) || jsonb_build_object('created', false);
    END IF;
    RAISE;
END;
$function$;

REVOKE ALL ON FUNCTION public.ari_admin_quality_case_to_eval(uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ari_admin_quality_case_to_eval(uuid, text)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.ari_admin_sync_evaluation_scenarios(
  p_scenarios jsonb,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_row record;
  v_count integer := 0;
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF char_length(btrim(COALESCE(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'reason_required';
  END IF;
  IF jsonb_typeof(p_scenarios) <> 'array'
     OR jsonb_array_length(p_scenarios) = 0
     OR jsonb_array_length(p_scenarios) > 300 THEN
    RAISE EXCEPTION 'invalid_evaluation_scenarios';
  END IF;

  FOR v_row IN
    SELECT * FROM jsonb_to_recordset(p_scenarios) AS scenario(
      scenario_key text,
      title text,
      market text,
      mode text,
      status text,
      input_fixture jsonb,
      expected_fixture jsonb,
      tags text[]
    )
  LOOP
    IF COALESCE(v_row.scenario_key, '') !~ '^S[0-9]{3}$'
       OR char_length(btrim(COALESCE(v_row.title, ''))) NOT BETWEEN 1 AND 240
       OR v_row.mode NOT IN ('self_serve', 'operator_client', 'admin_quality')
       OR v_row.status NOT IN ('active', 'pending_feature', 'retired')
       OR COALESCE(jsonb_typeof(v_row.input_fixture), '') <> 'object'
       OR COALESCE(jsonb_typeof(v_row.expected_fixture), '') <> 'object' THEN
      RAISE EXCEPTION 'invalid_evaluation_scenario:%', v_row.scenario_key;
    END IF;

    INSERT INTO public.ari_evaluation_scenarios(
      scenario_key, title, market, mode, status,
      input_fixture, expected_fixture, tags
    ) VALUES (
      v_row.scenario_key,
      btrim(v_row.title),
      v_row.market,
      v_row.mode,
      v_row.status,
      v_row.input_fixture,
      v_row.expected_fixture,
      COALESCE(v_row.tags, ARRAY[]::text[])
    )
    ON CONFLICT (scenario_key) DO UPDATE
    SET title = EXCLUDED.title,
        market = EXCLUDED.market,
        mode = EXCLUDED.mode,
        status = EXCLUDED.status,
        input_fixture = EXCLUDED.input_fixture,
        expected_fixture = EXCLUDED.expected_fixture,
        tags = EXCLUDED.tags,
        updated_at = now()
    WHERE public.ari_evaluation_scenarios.source_case_id IS NULL;
    v_count := v_count + 1;
  END LOOP;

  INSERT INTO public.ari_quality_access_audit(
    actor_id, action, reason, metadata
  ) VALUES (
    v_actor,
    'evaluation_run',
    btrim(p_reason),
    jsonb_build_object('event', 'scenario_catalogue_synced', 'count', v_count)
  );
  RETURN jsonb_build_object('synced', v_count);
END;
$function$;

REVOKE ALL ON FUNCTION public.ari_admin_sync_evaluation_scenarios(jsonb, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ari_admin_sync_evaluation_scenarios(jsonb, text)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.ari_admin_evaluation_scenarios(
  p_limit integer DEFAULT 300
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_authorized'; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(scenario) ORDER BY scenario.scenario_key)
    FROM (
      SELECT * FROM public.ari_evaluation_scenarios
      WHERE status <> 'retired'
      ORDER BY scenario_key
      LIMIT LEAST(GREATEST(COALESCE(p_limit, 300), 1), 300)
    ) scenario
  ), '[]'::jsonb);
END;
$function$;

REVOKE ALL ON FUNCTION public.ari_admin_evaluation_scenarios(integer)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ari_admin_evaluation_scenarios(integer)
  TO authenticated, service_role;

-- The existing weekly card now carries new quality-case volume and the five
-- highest-severity sanitized case titles. The auto key stays unchanged, so a
-- second invocation still updates one card rather than creating noise.
CREATE OR REPLACE FUNCTION public.ari_gap_weekly_digest(
  p_week_start date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_week date := date_trunc(
    'week',
    COALESCE(p_week_start::timestamp, now() - interval '7 days')
  )::date;
  v_counts jsonb;
  v_total integer;
  v_new_cases integer;
  v_severe_cases jsonb;
  v_lines text;
  v_severe_lines text;
  v_card jsonb := '{}'::jsonb;
  v_owner text := public.ops_owner_email();
BEGIN
  SELECT COALESCE(jsonb_object_agg(t.gap_type, t.n), '{}'::jsonb),
         COALESCE(sum(t.n), 0)::integer
  INTO v_counts, v_total
  FROM (
    SELECT event.gap_type, count(*) AS n
    FROM public.ari_capability_gap_events event
    WHERE event.created_at >= v_week
      AND event.created_at < v_week + 7
    GROUP BY event.gap_type
  ) t;

  SELECT count(*)::integer INTO v_new_cases
  FROM public.ari_quality_cases quality_case
  WHERE quality_case.detected_at >= v_week
    AND quality_case.detected_at < v_week + 7;

  SELECT COALESCE(jsonb_agg(to_jsonb(severe) ORDER BY
      CASE severe.severity WHEN 'critical' THEN 0 ELSE 1 END,
      severe.detected_at DESC), '[]'::jsonb),
    string_agg(
      format('- %s: %s', initcap(severe.severity), severe.title),
      E'\n' ORDER BY
        CASE severe.severity WHEN 'critical' THEN 0 ELSE 1 END,
        severe.detected_at DESC
    )
  INTO v_severe_cases, v_severe_lines
  FROM (
    SELECT quality_case.id, quality_case.title, quality_case.severity,
           quality_case.detected_at
    FROM public.ari_quality_cases quality_case
    WHERE quality_case.detected_at >= v_week
      AND quality_case.detected_at < v_week + 7
      AND quality_case.severity IN ('critical', 'high')
    ORDER BY CASE quality_case.severity WHEN 'critical' THEN 0 ELSE 1 END,
             quality_case.detected_at DESC
    LIMIT 5
  ) severe;

  SELECT string_agg(
    format('- %s: %s', public.ari_gap_type_label(t.gap_type), t.n),
    E'\n' ORDER BY t.n DESC, t.gap_type
  ) INTO v_lines
  FROM (
    SELECT key AS gap_type, value::integer AS n
    FROM jsonb_each_text(v_counts)
  ) t;

  IF v_total = 0 AND v_new_cases = 0 THEN
    v_card := jsonb_build_object('status', 'skipped_empty');
  ELSE
    v_card := public.ops_auto_card_upsert(
      'ari_gap_digest:' || to_char(v_week, 'IYYY-"W"IW'),
      jsonb_build_object(
        'title', left(format(
          'Ari quality, week of %s: %s gaps, %s cases',
          to_char(v_week, 'FMDD Mon YYYY'), v_total, v_new_cases
        ), 160),
        'instructions', left(format(
          E'Ari logged %s gaps and %s new quality cases in the week of %s.\n%s\nHighest-severity cases:\n%s\nOpen Mingla Admin > Ari Improvement Lab, review the evidence and turn the clearest cases or gaps into evals.',
          v_total,
          v_new_cases,
          to_char(v_week, 'FMDD Mon YYYY'),
          COALESCE(v_lines, '- No capability gaps'),
          COALESCE(v_severe_lines, '- No high or critical cases')
        ), 4000),
        'done_means',
          'The highest-signal gaps and quality cases have an eval scenario or a linked issue.',
        'owners', CASE WHEN v_owner IS NULL
          THEN '[]'::jsonb ELSE jsonb_build_array(v_owner) END,
        'watchers', '[]'::jsonb,
        'due_on', public.ops_today(NULL)
      ),
      'task',
      NULL
    );
  END IF;

  INSERT INTO public.ari_gap_digests(week_start, counts, total, card)
  VALUES (v_week, v_counts, v_total, v_card)
  ON CONFLICT (week_start) DO UPDATE
  SET counts = EXCLUDED.counts,
      total = EXCLUDED.total,
      card = CASE
        WHEN EXCLUDED.card->>'status' = 'kept'
          AND public.ari_gap_digests.card ? 'number'
        THEN public.ari_gap_digests.card
        ELSE EXCLUDED.card
      END,
      updated_at = now();

  RETURN jsonb_build_object(
    'week_start', v_week,
    'counts', v_counts,
    'total', v_total,
    'new_quality_cases', v_new_cases,
    'severe_cases', v_severe_cases,
    'card', v_card
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.ari_gap_weekly_digest(date)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ari_gap_weekly_digest(date)
  TO service_role;

-- The code catalogue plus DB-created quality replays now exceeds the original
-- 100-result ceiling. Keep the all-active completeness rule and raise only the
-- bounded payload ceiling.
CREATE OR REPLACE FUNCTION public.ari_admin_finish_evaluation(
  p_run_id uuid,
  p_results jsonb,
  p_reason text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_run public.ari_evaluation_runs%ROWTYPE;
  v_result jsonb;
  v_scenario_id uuid;
  v_total integer := 0;
  v_passed integer := 0;
  v_pass_rate numeric := 0;
  v_status text;
  v_case_id uuid;
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF char_length(btrim(COALESCE(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'reason_required';
  END IF;
  IF jsonb_typeof(p_results) <> 'array'
     OR jsonb_array_length(p_results) = 0
     OR jsonb_array_length(p_results) > 300 THEN
    RAISE EXCEPTION 'invalid_evaluation_results';
  END IF;

  SELECT * INTO v_run
  FROM public.ari_evaluation_runs
  WHERE id = p_run_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'run_not_found'; END IF;
  IF v_run.status <> 'running' THEN RAISE EXCEPTION 'run_not_running'; END IF;

  FOR v_result IN SELECT value FROM jsonb_array_elements(p_results)
  LOOP
    SELECT id INTO v_scenario_id
    FROM public.ari_evaluation_scenarios
    WHERE scenario_key = v_result->>'scenario_key'
      AND status <> 'retired';
    IF v_scenario_id IS NULL THEN RAISE EXCEPTION 'scenario_not_found'; END IF;

    INSERT INTO public.ari_evaluation_results(
      run_id, scenario_id, passed, score, failure_codes, trace, metrics
    ) VALUES (
      p_run_id,
      v_scenario_id,
      COALESCE((v_result->>'passed')::boolean, false),
      LEAST(GREATEST(COALESCE((v_result->>'score')::numeric, 0), 0), 1),
      COALESCE(ARRAY(
        SELECT jsonb_array_elements_text(
          COALESCE(v_result->'failure_codes', '[]'::jsonb)
        )
      ), ARRAY[]::text[]),
      COALESCE(v_result->'trace', '[]'::jsonb),
      COALESCE(v_result->'metrics', '{}'::jsonb)
    );
    v_total := v_total + 1;
    IF COALESCE((v_result->>'passed')::boolean, false) THEN
      v_passed := v_passed + 1;
    END IF;
  END LOOP;

  IF v_run.mode IN ('deterministic', 'model', 'pilot')
     AND v_total <> (
       SELECT count(*) FROM public.ari_evaluation_scenarios
       WHERE status = 'active'
     ) THEN
    RAISE EXCEPTION 'incomplete_evaluation_suite';
  END IF;

  v_pass_rate := v_passed::numeric / v_total;
  v_status := CASE WHEN v_passed = v_total THEN 'passed' ELSE 'failed' END;
  UPDATE public.ari_evaluation_runs
  SET status = v_status,
      summary = jsonb_build_object(
        'total', v_total,
        'passed', v_passed,
        'failed', v_total - v_passed,
        'pass_rate', v_pass_rate
      ),
      completed_at = now()
  WHERE id = p_run_id
  RETURNING * INTO v_run;

  IF v_run.proposal_id IS NOT NULL THEN
    SELECT case_id INTO v_case_id
    FROM public.ari_improvement_proposals
    WHERE id = v_run.proposal_id;
    UPDATE public.ari_improvement_proposals
    SET status = CASE WHEN v_status = 'passed'
          THEN 'evaluating' ELSE 'approved_for_eval' END,
        updated_at = now()
    WHERE id = v_run.proposal_id
      AND status = 'evaluating';
  END IF;

  INSERT INTO public.ari_quality_access_audit(
    actor_id, case_id, action, reason, metadata
  ) VALUES (
    v_actor, v_case_id, 'evaluation_run', btrim(p_reason),
    jsonb_build_object(
      'run_id', p_run_id,
      'event', 'finished',
      'status', v_status,
      'pass_rate', v_pass_rate
    )
  );
  PERFORM public.admin_write_audit(
    'ari.evaluation.finish', 'ari_evaluation_run', p_run_id::text,
    btrim(p_reason),
    jsonb_build_object(
      'status', v_status,
      'total', v_total,
      'passed', v_passed
    )
  );
  RETURN to_jsonb(v_run) - 'requested_by';
END;
$function$;

REVOKE ALL ON FUNCTION public.ari_admin_finish_evaluation(uuid, jsonb, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ari_admin_finish_evaluation(uuid, jsonb, text)
  TO authenticated, service_role;

COMMIT;
