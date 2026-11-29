-- MINGLA-INVARIANT: I-ARI-STREAM-STOP-PREFIX | issue #4637 | Cooperative Stop may publish only the already truth-gated streamed prefix for the exact stopped attempt; it never advances task state and only service_role may invoke the commit boundary.
\set ON_ERROR_STOP on
BEGIN;

DO $test$
DECLARE
  v_user uuid := '46370000-0000-4000-9000-000000000001';
  v_brand uuid := '46370000-0000-4000-9100-000000000001';
  v_chat uuid := '46370000-0000-4000-9200-000000000001';
  v_user_message uuid := '46370000-0000-4000-9300-000000000001';
  v_assistant_message uuid := '46370000-0000-4000-9400-000000000001';
  v_retry_assistant uuid := '46370000-0000-4000-9400-000000000002';
  v_failed_chat uuid := '46370000-0000-4000-9200-000000000002';
  v_failed_user_message uuid := '46370000-0000-4000-9300-000000000002';
  v_failed_assistant uuid := '46370000-0000-4000-9400-000000000003';
  v_failed_retry_assistant uuid := '46370000-0000-4000-9400-000000000004';
  v_failed_attempt uuid := '46370000-0000-4000-9500-000000000002';
  v_failed_client_turn uuid := '46370000-0000-4000-9600-000000000002';
  v_attempt uuid := '46370000-0000-4000-9500-000000000001';
  v_client_turn uuid := '46370000-0000-4000-9600-000000000001';
  v_revision bigint;
  v_state jsonb;
  v_failed_revision bigint;
  v_failed_state jsonb;
  v_won boolean;
BEGIN
  IF has_function_privilege(
       'authenticated',
       'public.commit_agent_chat_stopped_stream(uuid,integer,uuid,uuid,uuid,uuid,jsonb,text,text,timestamptz)',
       'EXECUTE'
     ) OR NOT has_function_privilege(
       'service_role',
       'public.commit_agent_chat_stopped_stream(uuid,integer,uuid,uuid,uuid,uuid,jsonb,text,text,timestamptz)',
       'EXECUTE'
     ) OR has_function_privilege(
       'authenticated',
       'public.retry_agent_chat_terminal_turn(uuid,integer,uuid,timestamptz)',
       'EXECUTE'
     ) OR NOT has_function_privilege(
       'service_role',
       'public.retry_agent_chat_terminal_turn(uuid,integer,uuid,timestamptz)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'stream-stop commit authority is not service-role-only';
  END IF;

  INSERT INTO auth.users(id,email)
  VALUES (v_user,'issue4637-stream-stop@example.test');
  INSERT INTO public.creator_accounts(id,email)
  VALUES (v_user,'issue4637-stream-stop@example.test');
  INSERT INTO public.brands(
    id,account_id,name,slug,default_currency,payment_provider,payment_country,
    pricing_region,pricing_currency
  ) VALUES (
    v_brand,v_user,'Issue 4637 stream stop','issue-4637-stream-stop',
    'USD','stripe','US','US','USD'
  );
  INSERT INTO public.agent_conversations(id,user_id,brand_id,title)
  VALUES (v_chat,v_user,v_brand,'Stream stop fixture');
  INSERT INTO public.agent_messages(
    id,conversation_id,user_id,role,content,client_turn_id,
    prompt_version,model_version
  ) VALUES (
    v_user_message,v_chat,v_user,'user','{"text":"hello"}'::jsonb,
    v_client_turn,'tenant-v1','fixture'
  );
  INSERT INTO public.agent_turn_attempts(
    id,user_id,brand_id,conversation_id,user_message_id,client_turn_id,
    request_digest,manifest_digest,attempt_number,status,origin,
    accepted_at,started_at,terminal_at,updated_at
  ) VALUES (
    v_attempt,v_user,v_brand,v_chat,v_user_message,v_client_turn,
    repeat('a',64),repeat('b',64),1,'stopped','owner',
    clock_timestamp(),clock_timestamp(),clock_timestamp(),clock_timestamp()
  );

  SELECT task_state_revision, task_state INTO v_revision, v_state
  FROM public.agent_conversations WHERE id = v_chat;

  v_won := public.commit_agent_chat_stopped_stream(
    v_attempt,1,v_user,v_chat,v_client_turn,v_assistant_message,
    '{"text":"Here is the safe prefix.","structured":{"stream":{"mode":"streamed","state":"stopped"}}}'::jsonb,
    'tenant-v1','fixture',clock_timestamp()
  );
  IF NOT v_won OR NOT EXISTS (
       SELECT 1 FROM public.agent_messages
       WHERE id = v_assistant_message AND role = 'assistant'
         AND content->>'text' = 'Here is the safe prefix.'
         AND content#>>'{structured,stream,state}' = 'stopped'
     ) OR (SELECT task_state_revision FROM public.agent_conversations WHERE id = v_chat) <> v_revision
       OR (SELECT task_state FROM public.agent_conversations WHERE id = v_chat) IS DISTINCT FROM v_state
       OR (SELECT status FROM public.agent_turn_attempts WHERE id = v_attempt) <> 'stopped'
  THEN
    RAISE EXCEPTION 'exact stopped attempt did not preserve its safe prefix without task-state mutation';
  END IF;

  IF NOT public.commit_agent_chat_stopped_stream(
    v_attempt,1,v_user,v_chat,v_client_turn,v_assistant_message,
    '{"text":"Here is the safe prefix.","structured":{"stream":{"mode":"streamed","state":"stopped"}}}'::jsonb,
    'tenant-v1','fixture',clock_timestamp()
  ) OR (SELECT count(*) FROM public.agent_messages
        WHERE conversation_id = v_chat AND role = 'assistant'
          AND client_turn_id = v_client_turn) <> 1 THEN
    RAISE EXCEPTION 'stream-stop commit is not idempotent';
  END IF;

  IF public.commit_agent_chat_stopped_stream(
    v_attempt,2,v_user,v_chat,v_client_turn,gen_random_uuid(),
    '{"text":"wrong attempt","structured":{"stream":{"mode":"streamed","state":"stopped"}}}'::jsonb,
    'tenant-v1','fixture',clock_timestamp()
  ) OR public.commit_agent_chat_stopped_stream(
    v_attempt,1,v_user,v_chat,v_client_turn,gen_random_uuid(),
    '{"text":"unsafe shape","structured":{"stream":{"mode":"streamed","state":"complete"}}}'::jsonb,
    'tenant-v1','fixture',clock_timestamp()
  ) THEN
    RAISE EXCEPTION 'stream-stop commit accepted a stale attempt or unsafe content shape';
  END IF;

  v_won := public.retry_agent_chat_terminal_turn(
    v_attempt,1,v_user,clock_timestamp()
  );
  IF NOT v_won OR EXISTS (
    SELECT 1 FROM public.agent_messages WHERE id=v_assistant_message
  ) OR (SELECT attempt_number FROM public.agent_turn_attempts WHERE id=v_attempt) <> 2
    OR (SELECT status FROM public.agent_turn_attempts WHERE id=v_attempt) <> 'accepted'
  THEN
    RAISE EXCEPTION 'retry did not atomically retire the stopped prefix and advance the attempt: won %, rows %, number %, status %',
      v_won,
      (SELECT count(*) FROM public.agent_messages WHERE id=v_assistant_message),
      (SELECT attempt_number FROM public.agent_turn_attempts WHERE id=v_attempt),
      (SELECT status FROM public.agent_turn_attempts WHERE id=v_attempt);
  END IF;

  IF public.commit_agent_chat_stopped_stream(
    v_attempt,1,v_user,v_chat,v_client_turn,v_assistant_message,
    '{"text":"late text","structured":{"stream":{"mode":"streamed","state":"stopped"}}}'::jsonb,
    'tenant-v1','fixture',clock_timestamp()
  ) OR EXISTS (SELECT 1 FROM public.agent_messages WHERE id=v_assistant_message) THEN
    RAISE EXCEPTION 'stale attempt published through the stopped-prefix boundary after retry';
  END IF;

  UPDATE public.agent_turn_attempts
  SET status='running',started_at=clock_timestamp(),updated_at=clock_timestamp()
  WHERE id=v_attempt AND attempt_number=2 AND status='accepted';
  v_won := public.commit_agent_chat_assistant_turn(
    v_attempt,2,v_user,v_chat,v_revision,v_state,'Retry completed.',
    v_retry_assistant,'{"text":"Complete retry."}'::jsonb,NULL,v_client_turn,
    'tenant-v1','fixture',clock_timestamp()
  );
  IF NOT v_won OR (SELECT status FROM public.agent_turn_attempts WHERE id=v_attempt) <> 'completed'
    OR (SELECT count(*) FROM public.agent_messages
        WHERE conversation_id=v_chat AND role='assistant'
          AND client_turn_id=v_client_turn) <> 1
    OR (SELECT content->>'text' FROM public.agent_messages
        WHERE id=v_retry_assistant) <> 'Complete retry.'
  THEN
    RAISE EXCEPTION 'retry could not replace the stopped prefix with one completed assistant row';
  END IF;

  -- A normal durable failure reply is terminal presentation too. Retry must
  -- retire it under the same lock; otherwise idempotent replay returns the old
  -- error row instead of executing attempt 2.
  INSERT INTO public.agent_conversations(id,user_id,brand_id,title)
  VALUES (v_failed_chat,v_user,v_brand,'Stream failure retry fixture');
  INSERT INTO public.agent_messages(
    id,conversation_id,user_id,role,content,client_turn_id,
    prompt_version,model_version
  ) VALUES (
    v_failed_user_message,v_failed_chat,v_user,'user','{"text":"try it"}'::jsonb,
    v_failed_client_turn,'tenant-v1','fixture'
  );
  INSERT INTO public.agent_turn_attempts(
    id,user_id,brand_id,conversation_id,user_message_id,client_turn_id,
    request_digest,manifest_digest,attempt_number,status,origin,
    accepted_at,started_at,updated_at
  ) VALUES (
    v_failed_attempt,v_user,v_brand,v_failed_chat,v_failed_user_message,
    v_failed_client_turn,repeat('c',64),repeat('d',64),1,'running','owner',
    clock_timestamp(),clock_timestamp(),clock_timestamp()
  );
  SELECT task_state_revision, task_state
  INTO v_failed_revision, v_failed_state
  FROM public.agent_conversations WHERE id = v_failed_chat;

  v_won := public.commit_agent_chat_failure_turn(
    v_failed_attempt,1,v_user,v_failed_chat,v_failed_client_turn,
    v_failed_assistant,
    '{"text":"Safe prefix. I could not finish.","structured":{"failure":{"v":1,"class":"model_unavailable","retryable":true,"changed_anything":false},"stream":{"mode":"streamed","state":"failed"}}}'::jsonb,
    'ACCEPTED_RESPONSE_FAILED','tenant-v1','fixture','running'
  );
  IF NOT v_won OR (SELECT status FROM public.agent_turn_attempts WHERE id=v_failed_attempt) <> 'failed'
    OR NOT EXISTS (SELECT 1 FROM public.agent_messages WHERE id=v_failed_assistant)
  THEN
    RAISE EXCEPTION 'failed stream fixture did not reach its durable terminal row';
  END IF;

  v_won := public.retry_agent_chat_terminal_turn(
    v_failed_attempt,1,v_user,clock_timestamp()
  );
  IF NOT v_won OR EXISTS (
      SELECT 1 FROM public.agent_messages WHERE id=v_failed_assistant
    ) OR (SELECT attempt_number FROM public.agent_turn_attempts WHERE id=v_failed_attempt) <> 2
      OR (SELECT status FROM public.agent_turn_attempts WHERE id=v_failed_attempt) <> 'accepted'
  THEN
    RAISE EXCEPTION 'retry left a durable failure assistant row behind';
  END IF;

  UPDATE public.agent_turn_attempts
  SET status='running',started_at=clock_timestamp(),updated_at=clock_timestamp()
  WHERE id=v_failed_attempt AND attempt_number=2 AND status='accepted';
  v_won := public.commit_agent_chat_assistant_turn(
    v_failed_attempt,2,v_user,v_failed_chat,v_failed_revision,v_failed_state,
    'Failure retry completed.',v_failed_retry_assistant,
    '{"text":"Completed after retry."}'::jsonb,NULL,v_failed_client_turn,
    'tenant-v1','fixture',clock_timestamp()
  );
  IF NOT v_won OR (SELECT status FROM public.agent_turn_attempts WHERE id=v_failed_attempt) <> 'completed'
    OR (SELECT count(*) FROM public.agent_messages
        WHERE conversation_id=v_failed_chat AND role='assistant'
          AND client_turn_id=v_failed_client_turn) <> 1
  THEN
    RAISE EXCEPTION 'retry of a failed stream could not complete with one canonical assistant row';
  END IF;
END;
$test$;

ROLLBACK;
