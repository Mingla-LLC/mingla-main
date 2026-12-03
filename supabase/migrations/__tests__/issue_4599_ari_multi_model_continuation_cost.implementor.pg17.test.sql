-- MINGLA-INVARIANT: I-ARI-CONTINUATION-KEEPS-PROVIDER-COST | issue #4599 | A confirmed proposal's continuation adds only its own priced delta to a turn another provider helped answer, and never reprices that turn at Gemini rates or replaces its pricing card.
\set ON_ERROR_STOP on
BEGIN;

DO $test$
DECLARE
  v_user uuid := '45990000-0000-4000-8000-000000000001';
  v_brand uuid := '45990000-0000-4000-8100-000000000001';
  v_chat uuid := '45990000-0000-4000-8200-000000000001';
  v_user_message uuid := '45990000-0000-4000-8300-000000000001';
  v_assistant_message uuid := '45990000-0000-4000-8400-000000000001';
  v_client_turn uuid := '45990000-0000-4000-8600-000000000001';
  v_pending uuid := '45990000-0000-4000-8700-000000000001';
  v_multi_card text := 'gemini-3.6-flash-2026-09-01+ai-models-2026-12';
BEGIN
  INSERT INTO auth.users(id,email)
  VALUES (v_user,'issue4599-meter@example.test');
  INSERT INTO public.creator_accounts(id,email)
  VALUES (v_user,'issue4599-meter@example.test');
  INSERT INTO public.brands(
    id,account_id,name,slug,default_currency,payment_provider,payment_country,
    pricing_region,pricing_currency
  ) VALUES (
    v_brand,v_user,'Issue 4599 meter','issue-4599-meter','USD','stripe','US','US','USD'
  );
  INSERT INTO public.agent_conversations(id,user_id,brand_id,title)
  VALUES (v_chat,v_user,v_brand,'Multi-model metering fixture');
  INSERT INTO public.agent_messages(
    id,conversation_id,user_id,role,content,client_turn_id,
    prompt_version,model_version
  ) VALUES
    (v_user_message,v_chat,v_user,'user','{"text":"hello"}'::jsonb,
     v_client_turn,'tenant-v1','fixture'),
    (v_assistant_message,v_chat,v_user,'assistant','{"text":"Hello."}'::jsonb,
     v_client_turn,'tenant-v1','gpt-6.2-sol');
  INSERT INTO public.agent_pending_actions(
    id,user_id,conversation_id,origin_client_turn_id,tool_name,tool_args,
    status,source,server_proposed_at
  ) VALUES (
    v_pending,v_user,v_chat,v_client_turn,'update_brand','{}'::jsonb,
    'executed','ari',clock_timestamp()
  );
  -- The owner turn was answered by OpenAI and priced exactly at the edge:
  -- 5,000 micros, far above what its tokens cost at the Gemini card.
  INSERT INTO public.ari_training_turns(
    archive_conversation_key,source_user_id,source_conversation_id,
    source_user_message_id,source_assistant_message_id,sanitized_user_text,
    sanitized_assistant_text,prompt_version,model_version,input_tokens,
    output_tokens,cached_input_tokens,thinking_tokens,model_calls,
    estimated_cost_micros,phase_ms,pricing_version,attempt_status
  ) VALUES (
    v_chat,v_user,v_chat,v_user_message,v_assistant_message,'hello','Hello.',
    'ari-system-fixture','gpt-6.2-sol',1000,300,0,200,1,5000,
    '{"followup_call":5}'::jsonb,v_multi_card,'completed'
  );

  IF NOT public.add_ari_pending_action_turn_metering(
    v_pending,v_user,100,30,0,5,1::smallint,
    '{"followup_call":7}'::jsonb,
    'gemini-3.6-flash-2026-09-01'
  ) THEN
    RAISE EXCEPTION 'continuation metering delta was not applied';
  END IF;

  IF (
    SELECT NOT (
      input_tokens = 1100 AND output_tokens = 330 AND thinking_tokens = 205
      AND model_calls = 2
      -- 5000 + ceil((100 * 3 + (30 + 5) * 15) / 4) = 5000 + 207
      AND estimated_cost_micros = 5207
      AND pricing_version = v_multi_card
      AND phase_ms->>'followup_call' = '12'
    )
    FROM public.ari_training_turns
    WHERE source_assistant_message_id = v_assistant_message
  ) THEN
    RAISE EXCEPTION 'a provider-priced turn was repriced by its continuation: %',
      (SELECT row_to_json(t) FROM (
        SELECT estimated_cost_micros, pricing_version
        FROM public.ari_training_turns
        WHERE source_assistant_message_id = v_assistant_message
      ) t);
  END IF;

  -- A replay of the same pending action still applies nothing.
  IF public.add_ari_pending_action_turn_metering(
    v_pending,v_user,100,30,0,5,1::smallint,
    '{"followup_call":7}'::jsonb,
    'gemini-3.6-flash-2026-09-01'
  ) THEN
    RAISE EXCEPTION 'continuation metering replay was applied twice';
  END IF;
END;
$test$;

ROLLBACK;
