-- MINGLA-INVARIANT: I-ARI-BATCH-BOUNDS | issue #4637 | A durable Ari batch contains 2-20 argument-bearing items and is writable only by the service role.
\set ON_ERROR_STOP on

BEGIN;

DO $test$
DECLARE
  v_user uuid := '46373000-0000-4000-8000-000000000001';
  v_brand uuid := '46373000-0000-4000-8050-000000000001';
  v_chat uuid := '46373000-0000-4000-8100-000000000001';
  v_pending uuid := '46373000-0000-4000-8200-000000000001';
  v_fourteen jsonb;
  v_twenty_one jsonb;
  v_payload jsonb;
  v_first jsonb;
  v_replay jsonb;
  v_claim text;
BEGIN
  IF has_function_privilege(
       'authenticated', 'public.ari_batch_items_valid(jsonb)', 'EXECUTE'
     ) OR NOT has_function_privilege(
       'service_role', 'public.ari_batch_items_valid(jsonb)', 'EXECUTE'
     ) OR has_function_privilege(
       'authenticated', 'public.ari_create_batch_discount(uuid,text,jsonb)', 'EXECUTE'
     ) OR NOT has_function_privilege(
       'service_role', 'public.ari_create_batch_discount(uuid,text,jsonb)', 'EXECUTE'
     ) OR has_function_privilege(
       'authenticated', 'public.ari_batch_pending_action_claim_for_confirm(uuid,uuid,jsonb)', 'EXECUTE'
     ) OR NOT has_function_privilege(
       'service_role', 'public.ari_batch_pending_action_claim_for_confirm(uuid,uuid,jsonb)', 'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'batch authority is not service-role-only';
  END IF;

  SELECT jsonb_agg(
    jsonb_build_object(
      'index', item_index - 1,
      'args', jsonb_build_object('code', 'ARI' || item_index),
      'status', CASE WHEN item_index = 5 THEN 'not_done' ELSE 'done' END,
      'result', CASE WHEN item_index = 1 THEN '{"discount_id":"fixture"}'::jsonb ELSE NULL END,
      'reason', CASE WHEN item_index = 5 THEN 'fixture failure' ELSE NULL END
    ) ORDER BY item_index
  )
  INTO v_fourteen
  FROM generate_series(1, 14) AS item_index;

  SELECT jsonb_agg(
    jsonb_build_object(
      'index', item_index - 1,
      'args', jsonb_build_object('code', 'TOO_MANY_' || item_index)
    )
    ORDER BY item_index
  )
  INTO v_twenty_one
  FROM generate_series(1, 21) AS item_index;

  INSERT INTO auth.users(id,email)
  VALUES (v_user,'issue4637-batch@example.test');
  INSERT INTO public.creator_accounts(id,email)
  VALUES (v_user,'issue4637-batch@example.test');
  INSERT INTO public.brands(
    id,account_id,name,slug,default_currency,payment_provider,payment_country,
    pricing_region,pricing_currency
  ) VALUES (
    v_brand,v_user,'Issue 4637 batch brand','issue-4637-batch-brand','USD',
    'stripe','US','US','USD'
  );
  INSERT INTO public.agent_conversations(id,user_id,title)
  VALUES (v_chat,v_user,'Batch fixture');

  INSERT INTO public.agent_pending_actions(
    id,user_id,conversation_id,tool_name,tool_args,status,source,
    server_proposed_at,batch_items
  ) VALUES (
    v_pending,v_user,v_chat,'create_discount','{}'::jsonb,'pending','ari',
    now(),v_fourteen
  );
  INSERT INTO public.agent_messages(
    id,conversation_id,user_id,role,content,tool_calls
  ) VALUES (
    '46373000-0000-4000-8300-000000000001',v_chat,v_user,'assistant',
    '{"text":"Review 14 discount codes"}'::jsonb,
    jsonb_build_object(
      'tool_name','create_discount',
      'args','{}'::jsonb,
      'pending_action_id',v_pending::text,
      'batch',jsonb_build_object('items','[]'::jsonb,'shared','[]'::jsonb)
    )
  );

  IF jsonb_array_length(
       (SELECT batch_items FROM public.agent_pending_actions WHERE id=v_pending)
     ) <> 14
     OR (SELECT batch_items->4->>'status'
         FROM public.agent_pending_actions WHERE id=v_pending) <> 'not_done'
     OR (SELECT batch_items->0->'result'->>'discount_id'
         FROM public.agent_pending_actions WHERE id=v_pending) <> 'fixture' THEN
    RAISE EXCEPTION '14-item batch progress did not persist intact';
  END IF;

  BEGIN
    UPDATE public.agent_pending_actions
    SET batch_items='[{"index":0,"args":{"code":"ONE"}}]'::jsonb
    WHERE id=v_pending;
    RAISE EXCEPTION 'one-item batch passed the database bound';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    UPDATE public.agent_pending_actions
    SET batch_items=v_twenty_one
    WHERE id=v_pending;
    RAISE EXCEPTION '21-item batch passed the database bound';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    UPDATE public.agent_pending_actions
    SET batch_items='[{"index":0,"args":{}},{"index":1,"status":"done"}]'::jsonb
    WHERE id=v_pending;
    RAISE EXCEPTION 'batch item without args passed the database shape guard';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  IF NOT public.ari_batch_items_valid(
       '[{"index":0,"args":{}},{"index":1,"args":{},"status":"done","result":{},"reason":null}]'::jsonb
     ) THEN
    RAISE EXCEPTION 'runtime batch progress fields were rejected';
  END IF;

  IF public.ari_batch_items_valid(
       '[{"index":1,"args":{}},{"index":0,"args":{}}]'::jsonb
     ) OR public.ari_batch_items_valid(
       '[{"index":0,"args":{},"status":"running"},{"index":1,"args":{}}]'::jsonb
     ) THEN
    RAISE EXCEPTION 'malformed batch progress passed the database shape guard';
  END IF;

  v_claim := public.ari_batch_pending_action_claim_for_confirm(
    v_pending,
    v_user,
    '{"__proposal_context":{"ari_batch_selected_indexes":[0,2,3]}}'::jsonb
  );
  IF v_claim <> 'claimed'
     OR (SELECT status FROM public.agent_pending_actions WHERE id=v_pending) <> 'executing'
     OR (SELECT tool_args#>'{__proposal_context,ari_batch_selected_indexes}'
         FROM public.agent_pending_actions WHERE id=v_pending) <> '[0,2,3]'::jsonb
     OR (SELECT tool_calls->'batch'
         FROM public.agent_messages
         WHERE tool_calls @> jsonb_build_object('pending_action_id',v_pending::text)) IS NULL THEN
    RAISE EXCEPTION 'batch claim did not preserve selection and presentation';
  END IF;

  v_payload := jsonb_build_object(
    'brandId',v_brand,'kind','code','code','ARI14','name','Promoter 14',
    'valueType','percent','valueBps',1000,'scopeKind','brand','source','ari'
  );
  v_first := public.ari_create_batch_discount(
    v_user, v_pending::text || ':13', v_payload
  );
  v_replay := public.ari_create_batch_discount(
    v_user, v_pending::text || ':13', v_payload
  );
  IF v_first IS DISTINCT FROM v_replay
     OR (SELECT count(*) FROM public.brand_discounts
         WHERE brand_id=v_brand AND code='ARI14') <> 1
     OR (SELECT count(*) FROM public.ari_batch_operation_receipts
         WHERE operation_key=v_pending::text || ':13') <> 1 THEN
    RAISE EXCEPTION 'batch operation did not replay exactly once';
  END IF;

  BEGIN
    PERFORM public.ari_create_batch_discount(
      v_user, v_pending::text || ':13', v_payload || '{"name":"Changed"}'::jsonb
    );
    RAISE EXCEPTION 'same operation key accepted different arguments';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'batch_operation_conflict' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    PERFORM public.ari_create_batch_discount(v_user, v_pending::text, v_payload);
    RAISE EXCEPTION 'batch operation accepted a non-item key';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'batch_operation_invalid' THEN
      RAISE;
    END IF;
  END;
END;
$test$;

ROLLBACK;
