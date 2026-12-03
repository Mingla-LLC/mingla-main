-- Issue #4599 (Ari multi-model): a confirmed proposal's continuation no
-- longer reprices its originating turn at Gemini rates.
--
-- #4637's add_ari_pending_action_turn_metering recomputed the whole turn's
-- estimated_cost_micros from token totals at the Gemini card and replaced
-- pricing_version. Ari can now answer a turn with Claude, OpenAI or Amazon
-- Ergo, priced exactly at the edge (pricing_version "<gemini card>+ai-models-
-- <date>"); recomputing that turn from tokens would understate it and corrupt
-- later spend checks. Such a turn now keeps its cost and pricing card and adds
-- only the continuation's own delta. Gemini-only turns are unchanged.
--
-- Same signature, owner, security and grants as #4637; body otherwise
-- identical.

CREATE OR REPLACE FUNCTION public.add_ari_pending_action_turn_metering(
  p_pending_action_id uuid,
  p_user_id uuid,
  p_input_tokens integer,
  p_output_tokens integer,
  p_cached_input_tokens integer,
  p_thinking_tokens integer,
  p_model_calls smallint,
  p_phase_ms jsonb,
  p_pricing_version text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_training_turn_id uuid;
  v_inserted integer;
  v_phase_ms jsonb;
  v_phase_name text;
  v_phase_value integer;
BEGIN
  IF p_pending_action_id IS NULL OR p_user_id IS NULL
     OR p_input_tokens < 0 OR p_output_tokens < 0
     OR p_cached_input_tokens < 0 OR p_thinking_tokens < 0
     OR p_model_calls <= 0
     OR p_phase_ms IS NULL
     OR NOT public.ari_phase_ms_is_valid(p_phase_ms)
     OR NULLIF(btrim(p_pricing_version), '') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid Ari metering delta';
  END IF;

  -- New proposals carry an exact lineage key. It is propagated unchanged to
  -- every chained proposal created by agent-confirm-action.
  SELECT training.id INTO v_training_turn_id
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

  -- Compatibility for a first-generation proposal created before the lineage
  -- column shipped. This uses the exact proposal message containing the
  -- pending id; it deliberately does not guess for old chained cards.
  IF NOT FOUND THEN
    SELECT training.id INTO v_training_turn_id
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

  IF v_training_turn_id IS NULL THEN
    RETURN false;
  END IF;

  INSERT INTO public.ari_pending_action_metering_ledger(
    pending_action_id, training_turn_id, input_tokens, output_tokens,
    cached_input_tokens, thinking_tokens, model_calls, phase_ms,
    pricing_version
  ) VALUES (
    p_pending_action_id, v_training_turn_id, p_input_tokens, p_output_tokens,
    p_cached_input_tokens, p_thinking_tokens, p_model_calls, p_phase_ms,
    p_pricing_version
  ) ON CONFLICT (pending_action_id) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted <> 1 THEN
    RETURN false;
  END IF;

  SELECT phase_ms INTO v_phase_ms
  FROM public.ari_training_turns
  WHERE id = v_training_turn_id;
  FOR v_phase_name, v_phase_value IN
    SELECT phase.key, (phase.value #>> '{}')::integer
    FROM jsonb_each(p_phase_ms) AS phase(key, value)
  LOOP
    v_phase_ms := jsonb_set(
      v_phase_ms,
      ARRAY[v_phase_name],
      to_jsonb(
        COALESCE((v_phase_ms ->> v_phase_name)::integer, 0) + v_phase_value
      ),
      true
    );
  END LOOP;

  UPDATE public.ari_training_turns training
  SET input_tokens = COALESCE(training.input_tokens, 0) + p_input_tokens,
      output_tokens = COALESCE(training.output_tokens, 0) + p_output_tokens,
      cached_input_tokens = COALESCE(training.cached_input_tokens, 0)
        + p_cached_input_tokens,
      thinking_tokens = COALESCE(training.thinking_tokens, 0)
        + p_thinking_tokens,
      model_calls = COALESCE(training.model_calls, 0) + p_model_calls,
      -- A Gemini-only turn is recomputed once from aggregate token totals:
      -- adding separately-ceiled snapshots can overstate spend by one
      -- micro-dollar per continuation. A turn that another provider helped
      -- answer (#4599: its pricing_version names the ai-models card) was
      -- priced exactly at the edge and cannot be recomputed from tokens, so
      -- it keeps its cost and its pricing card, and gains only the
      -- continuation's own Gemini-priced delta.
      estimated_cost_micros = CASE
        WHEN training.pricing_version LIKE '%+ai-models-%' THEN
          COALESCE(training.estimated_cost_micros, 0) + ceil((
            p_input_tokens::numeric * 3
            + (p_output_tokens + p_thinking_tokens)::numeric * 15
          ) / 4)::bigint
        ELSE ceil((
          (COALESCE(training.input_tokens, 0) + p_input_tokens)::numeric * 3
          + (
            COALESCE(training.output_tokens, 0) + p_output_tokens
            + COALESCE(training.thinking_tokens, 0) + p_thinking_tokens
          )::numeric * 15
        ) / 4)::bigint
      END,
      phase_ms = v_phase_ms,
      pricing_version = CASE
        WHEN training.pricing_version LIKE '%+ai-models-%'
          THEN training.pricing_version
        ELSE p_pricing_version
      END
  WHERE training.id = v_training_turn_id;

  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.add_ari_pending_action_turn_metering(
  uuid, uuid, integer, integer, integer, integer, smallint, jsonb, text
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.add_ari_pending_action_turn_metering(
  uuid, uuid, integer, integer, integer, integer, smallint, jsonb, text
) TO service_role;
