-- Issue #4637 Slice 3: exactly-once receipts for each row in an Ari batch.

BEGIN;

-- Slice 1 reserved the column with only the 2-20/args envelope. Execution now
-- owns the full durable shape: ordinal indexes cannot be reordered and only
-- terminal outcomes may be persisted. Unattempted rows omit status.
CREATE OR REPLACE FUNCTION public.ari_batch_items_valid(p_items jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT p_items IS NULL OR (
    jsonb_typeof(p_items) = 'array'
    AND jsonb_array_length(p_items) BETWEEN 2 AND 20
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(p_items) WITH ORDINALITY AS row(item, ordinal)
      WHERE jsonb_typeof(item) IS DISTINCT FROM 'object'
         OR jsonb_typeof(item->'args') IS DISTINCT FROM 'object'
         OR CASE
              WHEN jsonb_typeof(item->'index') IS DISTINCT FROM 'number'
                THEN true
              WHEN (item->>'index') !~ '^(0|[1-9][0-9]*)$'
                THEN true
              ELSE (item->>'index')::integer <> ordinal - 1
            END
         OR (
           item ? 'status'
           AND (
             jsonb_typeof(item->'status') IS DISTINCT FROM 'string'
             OR item->>'status' NOT IN ('done', 'not_done')
           )
         )
         OR (
           item ? 'reason'
           AND jsonb_typeof(item->'reason') NOT IN ('string', 'null')
         )
    )
  )
$function$;

CREATE TABLE IF NOT EXISTS public.ari_batch_operation_receipts (
  operation_key text PRIMARY KEY CHECK (
    operation_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:(0|[1-9]|1[0-9])$'
  ),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  tool_name text NOT NULL CHECK (tool_name = 'create_discount'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ari_batch_operation_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ari_batch_operation_receipts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ari_batch_operation_receipts
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.ari_batch_operation_receipts TO service_role;

CREATE OR REPLACE FUNCTION public.ari_create_batch_discount(
  p_actor uuid,
  p_operation_key text,
  p_payload jsonb
) RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_hash text;
  v_receipt public.ari_batch_operation_receipts%ROWTYPE;
  v_result jsonb;
BEGIN
  IF p_actor IS NULL
     OR p_operation_key IS NULL
     OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
     OR p_operation_key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:(0|[1-9]|1[0-9])$' THEN
    RAISE EXCEPTION 'batch_operation_invalid';
  END IF;

  v_hash := encode(
    extensions.digest(convert_to(p_payload::text, 'UTF8'), 'sha256'),
    'hex'
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_operation_key, 4637)
  );

  SELECT * INTO v_receipt
  FROM public.ari_batch_operation_receipts receipt
  WHERE receipt.operation_key = p_operation_key;
  IF FOUND THEN
    IF v_receipt.user_id IS DISTINCT FROM p_actor
       OR v_receipt.tool_name IS DISTINCT FROM 'create_discount'
       OR v_receipt.request_hash IS DISTINCT FROM v_hash THEN
      RAISE EXCEPTION 'batch_operation_conflict';
    END IF;
    RETURN v_receipt.result;
  END IF;

  v_result := public.issue_3872_upsert_discount(p_actor, 'create', p_payload);
  INSERT INTO public.ari_batch_operation_receipts(
    operation_key, user_id, tool_name, request_hash, result
  ) VALUES (
    p_operation_key, p_actor, 'create_discount', v_hash, v_result
  );
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.ari_create_batch_discount(uuid,text,jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ari_create_batch_discount(uuid,text,jsonb)
  TO service_role;

COMMENT ON TABLE public.ari_batch_operation_receipts IS
  '#4637 exact per-item receipt keyed by <pending_action_id>:<index>; the discount write and receipt commit in one transaction.';
COMMENT ON FUNCTION public.ari_create_batch_discount(uuid,text,jsonb) IS
  '#4637 service-only exactly-once discount-code writer for one confirmed batch row.';

-- The ordinary claim RPC replaces assistant tool_calls with the confirmed
-- args. A batch must preserve its server-built presentation atomically, or a
-- recovery reload could look like a single-item card.
CREATE OR REPLACE FUNCTION public.ari_batch_pending_action_claim_for_confirm(
  p_pending_action_id uuid,
  p_user_id uuid,
  p_tool_args jsonb
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_batch jsonb;
  v_answer text;
  v_restored integer;
BEGIN
  SELECT message.tool_calls->'batch'
  INTO v_batch
  FROM public.agent_messages message
  WHERE message.user_id = p_user_id
    AND message.role = 'assistant'
    AND message.tool_calls @> jsonb_build_object(
      'pending_action_id', p_pending_action_id::text
    )
  ORDER BY message.created_at DESC, message.id DESC
  LIMIT 1;

  IF v_batch IS NULL OR jsonb_typeof(v_batch) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'batch_presentation_missing';
  END IF;

  v_answer := public.agent_pending_action_claim_for_confirm(
    p_pending_action_id,
    p_user_id,
    p_tool_args,
    false
  );
  IF v_answer IS DISTINCT FROM 'claimed' THEN
    RETURN v_answer;
  END IF;

  UPDATE public.agent_messages message
  SET tool_calls = message.tool_calls || jsonb_build_object('batch', v_batch)
  WHERE message.user_id = p_user_id
    AND message.role = 'assistant'
    AND message.tool_calls @> jsonb_build_object(
      'pending_action_id', p_pending_action_id::text
    );
  GET DIAGNOSTICS v_restored = ROW_COUNT;
  IF v_restored < 1 THEN
    RAISE EXCEPTION 'batch_presentation_restore_failed';
  END IF;
  RETURN v_answer;
END;
$function$;

REVOKE ALL ON FUNCTION public.ari_batch_pending_action_claim_for_confirm(
  uuid,uuid,jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ari_batch_pending_action_claim_for_confirm(
  uuid,uuid,jsonb
) TO service_role;

COMMENT ON FUNCTION public.ari_batch_pending_action_claim_for_confirm(
  uuid,uuid,jsonb
) IS '#4637 service-only batch claim; preserves the batch presentation and confirmed selection in the same transaction.';

NOTIFY pgrst, 'reload schema';
COMMIT;
