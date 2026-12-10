-- issue #4599 — Ari multi-model routing: pilot on Harmattan Club.
--
-- Turns the #4637 routing rollout ('ari-4637-w2-routing', rollout key
-- 'issue-4637-default') from its seeded draft into a pilot for ONE brand, the
-- Harmattan Club brand (slug 'harmattanclub'), with the "Balanced" model
-- routing chosen by engineering on #4599 (2026-12-10). For that brand only:
--
--   answer_quick       Claude Haiku 5.5                 then Gemini
--   answer_considered  Claude Sonnet 5.5                then Gemini
--   answer_deep        Claude Opus 5.5, GPT-6.2 Sol     then Gemini
--   guest_draft        Claude Sonnet 5.5                then Gemini
--   intent             GPT-6 Luna                       then Gemini
--   claim_check        Amazon Ergo 1.0, GPT-6.2 Sol     then Gemini
--   cross_check        on: the claim check comes from another provider than
--                      the one that wrote the answer
--
-- Every chain ends on the pinned Gemini model (_shared/ariModelRouting.ts), so
-- a provider outage, refusal or missing key falls back to today's path. A
-- provider with no key in ARI_MODEL_KEYS is skipped silently: acceptance is
-- the READ-BACK below (Harmattan answers written by a non-Gemini model, and
-- each provider's own calls), not this file running.
--
-- What else this switches on for that brand (#4637 slice 4, the same row):
-- difficulty tiers, the deep tier (at most 20 deep turns a day) and the spend
-- guard. daily_budget_micros (20,000,000 = $20) is ONE platform-wide budget
-- per UTC day over routed turns, checked when a turn starts (a soft cap: the
-- spend read is cached 60 s and a turn in flight finishes). When it is used
-- up, turns go back to Gemini at the quick tier; the brand is never locked
-- out.
--
-- Every other brand: unchanged. The rollout stays at 0 %, and only the brand
-- listed in audience.brand_ids is covered (_shared/ariRollout.ts).
--
-- KILL SWITCH. Preferred, because it is audited: Admin > Ari Improvement Lab,
-- this rollout ("Pilot 0%"): press Pause (Resume brings it back) or Rollback
-- (final). NEVER press "Expand": expanding a pilot carries these models to
-- that share of ALL brands. The same pause in SQL (service role; it never
-- touches a rolled-back pilot, which the Lab could otherwise resume). Either
-- takes effect within 15 s (agent-chat caches the rollout per isolate):
--
--   UPDATE public.ari_rollouts r SET status = 'paused', updated_at = now()
--     FROM public.ari_runtime_versions v
--    WHERE r.runtime_version_id = v.id
--      AND v.version_key = 'ari-4637-w2-routing'
--      AND r.rollout_key = 'issue-4637-default'
--      AND r.status IN ('pilot', 'expanding', 'active')
--   RETURNING r.id, r.status;
--
-- READ-BACK (service role; the apply path does not show NOTICEs).
-- 1. The switch: expect pilot, 0, the brand id and the models; version pilot.
--
--   SELECT r.status, r.rollout_percent, r.audience, v.status AS version_status
--     FROM public.ari_rollouts r
--     JOIN public.ari_runtime_versions v ON v.id = r.runtime_version_id
--    WHERE v.version_key = 'ari-4637-w2-routing'
--      AND r.rollout_key = 'issue-4637-default';
--
-- 2. After a few Harmattan Club Ari turns, the answers: 'non_gemini' counts
--    answers a Claude or GPT model actually wrote (model_version is stamped
--    with the model that wrote the answer; a turn that fell back keeps the
--    Gemini stamp). Zero there means the switch is on but no key works or
--    every call fails over.
--
--   SELECT count(*) AS answers,
--          count(*) FILTER (WHERE m.model_version ~ '^(claude|gpt|ergo)-') AS non_gemini
--     FROM public.agent_messages m
--     JOIN public.agent_conversations c ON c.id = m.conversation_id
--     JOIN public.brands b ON b.id = c.brand_id
--    WHERE lower(b.slug) = 'harmattanclub' AND b.deleted_at IS NULL
--      AND m.role = 'assistant' AND m.created_at >= now() - interval '1 day';
--
-- 3. Each provider's calls, so Ergo (claim checks only) is proven on its own.
--    Only this pilot calls anthropic and amazon; openai also serves other
--    features. A provider with failures and no ok calls is failing over.
--
--   SELECT service_key, count(*) FILTER (WHERE ok) AS ok,
--          count(*) FILTER (WHERE NOT ok) AS failed,
--          array_agg(DISTINCT http_status) FILTER (WHERE NOT ok) AS failed_statuses
--     FROM public.api_health_observations
--    WHERE service_key IN ('anthropic', 'openai', 'amazon')
--      AND observed_at >= now() - interval '1 day'
--    GROUP BY service_key;
--
-- 4. Cost, and that the switch reaches the brand ('covered'):
--
--   SELECT count(*) FILTER (WHERE 'ari-4637-w2-routing' = ANY (t.runtime_keys)) AS covered,
--          sum(t.estimated_cost_micros) AS cost_micros
--     FROM public.ari_training_turns t
--     JOIN public.agent_conversations c ON c.id = t.source_conversation_id
--     JOIN public.brands b ON b.id = c.brand_id
--    WHERE lower(b.slug) = 'harmattanclub' AND b.deleted_at IS NULL
--      AND t.created_at >= now() - interval '1 day';
--
-- Never edit or revert this file; change the pilot through the Lab or a later
-- migration with the same guards.
--
-- ENVIRONMENTS. A database with no active 'harmattanclub' brand (CI replay, a
-- local reset, staging, a branch) changes nothing and says so in a NOTICE,
-- so it never blocks the migrations after it there; in production the
-- READ-BACK above is what proves the switch. Where the brand exists the state
-- guard must pass or nothing is applied: the version and rollout exactly as
-- 20281207034637 seeded them, nothing else live for that version. Applied by
-- Seth with the guarded exact-file helper, which records it in the migration
-- ledger (a later db push would otherwise re-run it and be refused).
--
-- No grants change; both tables stay service-role only. Static SQL; one DO
-- block, so a refusal leaves nothing behind.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pilot$
DECLARE
  -- ari-models:begin (read by _shared/__tests__/issue_4599_ari_routing_pilot.test.ts)
  v_models constant jsonb := '{
    "answer_quick": ["anthropic:claude-haiku-5-5"],
    "answer_considered": ["anthropic:claude-sonnet-5-5"],
    "answer_deep": ["anthropic:claude-opus-5-5", "openai:gpt-6.2-sol"],
    "guest_draft": ["anthropic:claude-sonnet-5-5"],
    "intent": ["openai:gpt-6-luna"],
    "claim_check": ["amazon:ergo-1.0", "openai:gpt-6.2-sol"],
    "cross_check": true
  }'::jsonb;
  -- ari-models:end
  v_seeded_config constant jsonb :=
    '{"issue":4637,"slice":4,"daily_budget_micros":20000000,"deep_turns_per_brand_per_day":20,"deep_model":null}'::jsonb;
  v_brand_ids uuid[];
  v_version public.ari_runtime_versions%ROWTYPE;
  v_rollout public.ari_rollouts%ROWTYPE;
  v_baseline_id uuid;
BEGIN
  SELECT array_agg(b.id ORDER BY b.id) INTO v_brand_ids
    FROM public.brands b
   WHERE lower(b.slug) = 'harmattanclub' AND b.deleted_at IS NULL;

  IF v_brand_ids IS NULL THEN
    RAISE NOTICE 'issue #4599 routing pilot: no active brand with slug harmattanclub here; nothing changed';
    RETURN;
  END IF;
  IF cardinality(v_brand_ids) <> 1 THEN
    RAISE EXCEPTION 'issue #4599 routing pilot: slug harmattanclub matches % brands', cardinality(v_brand_ids);
  END IF;

  SELECT * INTO v_version FROM public.ari_runtime_versions
   WHERE version_key = 'ari-4637-w2-routing' FOR UPDATE;
  IF NOT FOUND OR v_version.kind <> 'model' OR v_version.status <> 'candidate'
     OR v_version.config IS DISTINCT FROM v_seeded_config THEN
    RAISE EXCEPTION 'issue #4599 routing pilot: version ari-4637-w2-routing is not the seeded candidate (status %, config %)',
      v_version.status, v_version.config;
  END IF;

  SELECT id INTO v_baseline_id FROM public.ari_runtime_versions
   WHERE version_key = 'ari-legacy-baseline';

  SELECT * INTO v_rollout FROM public.ari_rollouts
   WHERE runtime_version_id = v_version.id AND rollout_key = 'issue-4637-default'
   FOR UPDATE;
  IF NOT FOUND OR v_rollout.status <> 'draft' OR v_rollout.audience <> '{}'::jsonb
     OR v_rollout.rollout_percent <> 0
     OR v_rollout.rollback_version_id IS DISTINCT FROM v_baseline_id
     OR v_baseline_id IS NULL THEN
    RAISE EXCEPTION 'issue #4599 routing pilot: rollout issue-4637-default is not the seeded draft (status %, percent %, audience %)',
      v_rollout.status, v_rollout.rollout_percent, v_rollout.audience;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.ari_rollouts
     WHERE runtime_version_id = v_version.id AND id <> v_rollout.id
       AND status IN ('pilot', 'expanding', 'active', 'completed', 'paused')
  ) THEN
    RAISE EXCEPTION 'issue #4599 routing pilot: another rollout of ari-4637-w2-routing is already live';
  END IF;

  UPDATE public.ari_rollouts
     SET status = 'pilot',
         rollout_percent = 0,
         audience = jsonb_build_object(
           'brand_ids', jsonb_build_array(v_brand_ids[1]::text),
           'config', jsonb_build_object('models', v_models)
         ),
         started_at = COALESCE(started_at, now()),
         updated_at = now()
   WHERE id = v_rollout.id;

  -- Mirrors the Lab's create_pilot, so its Pause, Resume and Rollback behave
  -- as for any pilot. Runtime coverage reads the rollout row, not this status.
  UPDATE public.ari_runtime_versions
     SET status = 'pilot', activated_at = COALESCE(activated_at, now())
   WHERE id = v_version.id;

  RAISE NOTICE 'issue #4599 routing pilot: rollout % (ari-4637-w2-routing / issue-4637-default) is now pilot 0%% for brand % (harmattanclub)',
    v_rollout.id, v_brand_ids[1];
END
$pilot$;

COMMIT;
