-- MINGLA-INVARIANT: I-ARI-BRIEF-ATOMIC-COMMIT | issue #4637 | The server-owned conversation brief and its brand provenance advance only inside the same CAS commit that stores Ari's assistant turn; omitted brief arguments preserve the prior brief, and assistant/activity timestamps remain database-clock owned.
\set ON_ERROR_STOP on
BEGIN;

DO $test$
DECLARE
  v_user uuid := '46372000-0000-4000-8000-000000000001';
  v_brand uuid := '46372000-0000-4000-8100-000000000001';
  v_chat uuid := '46372000-0000-4000-8200-000000000001';
  v_user_message_1 uuid := '46372000-0000-4000-8300-000000000001';
  v_user_message_2 uuid := '46372000-0000-4000-8300-000000000002';
  v_assistant_1 uuid := '46372000-0000-4000-8400-000000000001';
  v_assistant_2 uuid := '46372000-0000-4000-8400-000000000002';
  v_assistant_3 uuid := '46372000-0000-4000-8400-000000000003';
  v_assistant_4 uuid := '46372000-0000-4000-8400-000000000004';
  v_assistant_5 uuid := '46372000-0000-4000-8400-000000000005';
  v_attempt_1 uuid := '46372000-0000-4000-8500-000000000001';
  v_attempt_2 uuid := '46372000-0000-4000-8500-000000000002';
  v_turn_1 uuid := '46372000-0000-4000-8600-000000000001';
  v_turn_2 uuid := '46372000-0000-4000-8600-000000000002';
  v_old timestamptz := '2000-01-01T00:00:00Z';
  v_won boolean;
  v_idle jsonb := '{"schema_version":1,"status":"idle","active_task":null,"interruption_stack":[],"pending_question":null,"last_completed_step":null}'::jsonb;
BEGIN
  IF (SELECT count(*) FROM information_schema.columns
      WHERE table_schema='public' AND table_name='agent_conversations'
        AND column_name IN ('brief','brief_brand_id','brief_revision')) <> 3 THEN
    RAISE EXCEPTION 'M3 brief columns are missing';
  END IF;
  IF to_regprocedure('public.commit_agent_chat_assistant_turn(uuid,integer,uuid,uuid,bigint,jsonb,text,uuid,jsonb,jsonb,uuid,text,text,timestamptz)') IS NOT NULL
     OR to_regprocedure('public.commit_agent_task_assistant_turn(uuid,uuid,bigint,jsonb,text,uuid,jsonb,jsonb,uuid,text,text,timestamptz)') IS NOT NULL
     OR to_regprocedure('public.commit_agent_task_outcome(uuid,uuid,bigint,jsonb,text,uuid,timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'M3 left an ambiguous old RPC overload';
  END IF;
  IF has_column_privilege('authenticated','public.agent_conversations','brief','UPDATE')
     OR has_column_privilege('authenticated','public.agent_conversations','brief_brand_id','UPDATE')
     OR has_function_privilege(
       'authenticated',
       'public.commit_agent_chat_assistant_turn(uuid,integer,uuid,uuid,bigint,jsonb,text,uuid,jsonb,jsonb,uuid,text,text,timestamptz,jsonb,uuid)',
       'EXECUTE'
     ) OR has_function_privilege(
       'authenticated',
       'public.commit_agent_task_outcome(uuid,uuid,bigint,jsonb,text,uuid,timestamptz,jsonb,uuid)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'M3 brief authority leaked to authenticated';
  END IF;

  INSERT INTO auth.users(id,email)
  VALUES (v_user,'issue4637-brief@example.test');
  INSERT INTO public.creator_accounts(id,email)
  VALUES (v_user,'issue4637-brief@example.test');
  INSERT INTO public.brands(
    id,account_id,name,slug,default_currency,payment_provider,payment_country,
    pricing_region,pricing_currency
  ) VALUES (
    v_brand,v_user,'Issue 4637 brief','issue-4637-brief','USD','stripe','US','US','USD'
  );
  INSERT INTO public.agent_conversations(id,user_id,brand_id,title)
  VALUES (v_chat,v_user,v_brand,'Brief fixture');
  INSERT INTO public.agent_messages(
    id,conversation_id,user_id,role,content,client_turn_id,prompt_version,model_version
  ) VALUES (
    v_user_message_1,v_chat,v_user,'user','{"text":"first"}'::jsonb,
    v_turn_1,'tenant-v1','fixture'
  );
  INSERT INTO public.agent_turn_attempts(
    id,user_id,brand_id,conversation_id,user_message_id,client_turn_id,
    request_digest,manifest_digest,attempt_number,status,origin,
    accepted_at,started_at,updated_at
  ) VALUES (
    v_attempt_1,v_user,v_brand,v_chat,v_user_message_1,v_turn_1,
    repeat('a',64),repeat('b',64),1,'running','owner',
    clock_timestamp(),clock_timestamp(),clock_timestamp()
  );

  v_won := public.commit_agent_chat_assistant_turn(
    v_attempt_1,1,v_user,v_chat,0,v_idle,'brief one',v_assistant_1,
    '{"text":"one"}'::jsonb,NULL,v_turn_1,'tenant-v1','fixture',v_old,
    jsonb_build_object('schema_version',1,'brand',jsonb_build_object('id',v_brand,'name','Issue 4637 brief'),'done','[]'::jsonb,'requirements','[]'::jsonb),
    v_brand
  );
  IF NOT v_won OR NOT EXISTS (
    SELECT 1 FROM public.agent_conversations
    WHERE id=v_chat AND brief->'brand'->>'id'=v_brand::text
      AND brief_brand_id=v_brand AND brief_revision=1 AND task_state_revision=1
  ) THEN
    RAISE EXCEPTION 'chat RPC did not atomically write brief revision 1';
  END IF;
  IF (SELECT created_at FROM public.agent_messages WHERE id=v_assistant_1) <= v_old
     OR NOT EXISTS (
       SELECT 1 FROM public.agent_activity_events
       WHERE attempt_id=v_attempt_1 AND attempt_number=1 AND event_type='response_ready'
     ) THEN
    RAISE EXCEPTION 'chat RPC lost DB clock or activity behavior';
  END IF;

  v_won := public.commit_agent_task_assistant_turn(
    v_user,v_chat,1,v_idle,'brief two',v_assistant_2,
    '{"text":"two"}'::jsonb,NULL,NULL,'tenant-v1','fixture',v_old,
    jsonb_build_object('schema_version',1,'brand',jsonb_build_object('id',v_brand,'name','Issue 4637 brief'),'done',jsonb_build_array('two'),'requirements','[]'::jsonb),
    v_brand
  );
  IF NOT v_won OR NOT EXISTS (
    SELECT 1 FROM public.agent_conversations
    WHERE id=v_chat AND brief->'done'='["two"]'::jsonb
      AND brief_brand_id=v_brand AND brief_revision=2 AND task_state_revision=2
  ) THEN
    RAISE EXCEPTION 'task RPC did not atomically write brief revision 2';
  END IF;

  v_won := public.commit_agent_task_assistant_turn(
    v_user,v_chat,2,v_idle,'brief preserved',v_assistant_3,
    '{"text":"three"}'::jsonb,NULL,NULL,'tenant-v1','fixture',v_old
  );
  IF NOT v_won OR NOT EXISTS (
    SELECT 1 FROM public.agent_conversations
    WHERE id=v_chat AND brief->'done'='["two"]'::jsonb
      AND brief_brand_id=v_brand AND brief_revision=2 AND task_state_revision=3
  ) THEN
    RAISE EXCEPTION 'omitted task brief did not preserve the prior brief';
  END IF;

  INSERT INTO public.agent_messages(
    id,conversation_id,user_id,role,content,client_turn_id,prompt_version,model_version
  ) VALUES (
    v_user_message_2,v_chat,v_user,'user','{"text":"second"}'::jsonb,
    v_turn_2,'tenant-v1','fixture'
  );
  INSERT INTO public.agent_turn_attempts(
    id,user_id,brand_id,conversation_id,user_message_id,client_turn_id,
    request_digest,manifest_digest,attempt_number,status,origin,
    accepted_at,started_at,updated_at
  ) VALUES (
    v_attempt_2,v_user,v_brand,v_chat,v_user_message_2,v_turn_2,
    repeat('c',64),repeat('d',64),1,'running','owner',
    clock_timestamp(),clock_timestamp(),clock_timestamp()
  );
  v_won := public.commit_agent_chat_assistant_turn(
    v_attempt_2,1,v_user,v_chat,3,v_idle,'chat preserved',v_assistant_4,
    '{"text":"four"}'::jsonb,NULL,v_turn_2,'tenant-v1','fixture',v_old
  );
  IF NOT v_won OR NOT EXISTS (
    SELECT 1 FROM public.agent_conversations
    WHERE id=v_chat AND brief->'done'='["two"]'::jsonb
      AND brief_brand_id=v_brand AND brief_revision=2 AND task_state_revision=4
  ) THEN
    RAISE EXCEPTION 'omitted chat brief did not preserve the prior brief';
  END IF;

  v_won := public.commit_agent_task_assistant_turn(
    v_user,v_chat,4,v_idle,'bad brief skipped',v_assistant_5,
    '{"text":"five"}'::jsonb,NULL,NULL,'tenant-v1','fixture',v_old,
    jsonb_build_object(
      'schema_version',1,
      'brand',jsonb_build_object('id','46372000-0000-4000-8100-000000000099','name','Wrong brand'),
      'done',jsonb_build_array('must not replace'),
      'requirements','[]'::jsonb
    ),
    v_brand
  );
  IF NOT v_won OR NOT EXISTS (
    SELECT 1 FROM public.agent_conversations
    WHERE id=v_chat AND brief->'done'='["two"]'::jsonb
      AND brief_brand_id=v_brand AND brief_revision=2 AND task_state_revision=5
  ) OR NOT EXISTS (SELECT 1 FROM public.agent_messages WHERE id=v_assistant_5) THEN
    RAISE EXCEPTION 'invalid brief aborted the task turn or replaced prior facts';
  END IF;

  v_won := public.commit_agent_task_outcome(
    v_user,v_chat,5,v_idle,'outcome brief',v_assistant_5,v_old,
    jsonb_build_object(
      'schema_version',1,
      'brand',jsonb_build_object('id',v_brand,'name','Issue 4637 brief'),
      'done',jsonb_build_array('two','Created event'),
      'requirements','[]'::jsonb
    ),
    v_brand
  );
  IF NOT v_won OR NOT EXISTS (
    SELECT 1 FROM public.agent_conversations
    WHERE id=v_chat AND brief->'done'='["two", "Created event"]'::jsonb
      AND (brief ? 'waiting') = false
      AND brief_brand_id=v_brand AND brief_revision=3 AND task_state_revision=6
  ) THEN
    RAISE EXCEPTION 'terminal outcome did not advance done facts and clear waiting';
  END IF;
END;
$test$;

ROLLBACK;
