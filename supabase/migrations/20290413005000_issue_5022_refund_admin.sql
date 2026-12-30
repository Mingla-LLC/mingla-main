-- #5022: Admin sees which venue a refund belongs to, whether it can be tried
-- again, and what a person still has to look at.

CREATE OR REPLACE FUNCTION public.admin_list_source_refund_operations(p_admin_user_id uuid, p_normalized_filters jsonb, p_normalized_filter_hash text, p_snapshot_id uuid DEFAULT NULL::uuid, p_next_ordinal integer DEFAULT 0, p_page_size integer DEFAULT NULL::integer)
 RETURNS TABLE(snapshot_id uuid, snapshot_created_at timestamp with time zone, snapshot_expires_at timestamp with time zone, item_count integer, page_size integer, items jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_snapshot public.admin_source_refund_query_snapshots%ROWTYPE; v_id uuid;
DECLARE v_count integer; v_items jsonb;
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF p_normalized_filters IS NULL OR jsonb_typeof(p_normalized_filters)<>'object'
     OR p_normalized_filter_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_filters';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_object_keys(p_normalized_filters) k
    WHERE k NOT IN ('sourceType','provider','buyerState','feeState','financialState',
      'webhookMatchStatus','opsStatus','brandId','createdFrom','createdTo','updatedFrom','updatedTo')
  ) THEN RAISE EXCEPTION 'invalid_filters'; END IF;
  IF (p_normalized_filters ? 'createdFrom')<>(p_normalized_filters ? 'createdTo')
     OR (p_normalized_filters ? 'updatedFrom')<>(p_normalized_filters ? 'updatedTo')
     OR (
       p_normalized_filters ? 'createdFrom' AND (
         (p_normalized_filters->>'createdFrom')::timestamptz>
           (p_normalized_filters->>'createdTo')::timestamptz
         OR (p_normalized_filters->>'createdTo')::timestamptz-
           (p_normalized_filters->>'createdFrom')::timestamptz>interval '366 days'
       )
     ) OR (
       p_normalized_filters ? 'updatedFrom' AND (
         (p_normalized_filters->>'updatedFrom')::timestamptz>
           (p_normalized_filters->>'updatedTo')::timestamptz
         OR (p_normalized_filters->>'updatedTo')::timestamptz-
           (p_normalized_filters->>'updatedFrom')::timestamptz>interval '366 days'
       )
     ) THEN RAISE EXCEPTION 'invalid_date_range'; END IF;
  IF p_snapshot_id IS NULL THEN
    IF p_next_ordinal<>0 OR p_page_size IS NULL OR p_page_size NOT BETWEEN 1 AND 100 THEN
      RAISE EXCEPTION 'invalid_page';
    END IF;
    v_id:=gen_random_uuid();
    WITH candidates AS MATERIALIZED (
      SELECT 'refund_operation'::text item_kind,sr.id item_id,sr.updated_at captured_at,
        jsonb_build_object(
          'operationId',sr.id,'brandId',sr.brand_id,'sourceType',sr.source_type,
          'sourceLabel',sr.subject_id,'amountCents',sr.buyer_refund_requested_cents,
          'currency',sr.currency,'provider',sr.provider,'buyerState',sr.buyer_state,
          'feeState',sr.fee_state,'financialState',sr.financial_state,
          -- #5022: which venue, and whether it was given back another way.
          'venueName',(SELECT NULLIF(btrim(l.name),'') FROM public.venue_listings l WHERE l.id=sr.venue_id),
          'sorted',sr.settled_elsewhere_at IS NOT NULL,
          'requestedAt',sr.requested_at,'updatedAt',sr.updated_at,'opsStatus',sr.ops_status
        ) safe_summary,
        CASE WHEN sr.financial_state='needs_attention' THEN 0
             WHEN sr.ops_status='escalated' THEN 1 ELSE 2 END priority
      FROM public.source_refunds sr
      WHERE NOT p_normalized_filters ? 'webhookMatchStatus'
        AND (NOT p_normalized_filters ? 'sourceType' OR sr.source_type IN (
          SELECT jsonb_array_elements_text(p_normalized_filters->'sourceType')
        ))
        AND (NOT p_normalized_filters ? 'provider' OR sr.provider IN (
          SELECT jsonb_array_elements_text(p_normalized_filters->'provider')
        ))
        AND (NOT p_normalized_filters ? 'buyerState' OR sr.buyer_state IN (
          SELECT jsonb_array_elements_text(p_normalized_filters->'buyerState')
        ))
        AND (NOT p_normalized_filters ? 'feeState' OR sr.fee_state IN (
          SELECT jsonb_array_elements_text(p_normalized_filters->'feeState')
        ))
        AND (NOT p_normalized_filters ? 'financialState' OR sr.financial_state IN (
          SELECT jsonb_array_elements_text(p_normalized_filters->'financialState')
        ))
        AND (NOT p_normalized_filters ? 'opsStatus' OR sr.ops_status IN (
          SELECT jsonb_array_elements_text(p_normalized_filters->'opsStatus')
        ))
        AND (NOT p_normalized_filters ? 'brandId' OR sr.brand_id=(p_normalized_filters->>'brandId')::uuid)
        AND (NOT p_normalized_filters ? 'createdFrom' OR sr.requested_at>=
          (p_normalized_filters->>'createdFrom')::timestamptz)
        AND (NOT p_normalized_filters ? 'createdTo' OR sr.requested_at<=
          (p_normalized_filters->>'createdTo')::timestamptz)
        AND (NOT p_normalized_filters ? 'updatedFrom' OR sr.updated_at>=
          (p_normalized_filters->>'updatedFrom')::timestamptz)
        AND (NOT p_normalized_filters ? 'updatedTo' OR sr.updated_at<=
          (p_normalized_filters->>'updatedTo')::timestamptz)
      UNION ALL
      SELECT 'provider_event_exception',pwe.id,pwe.created_at,
        jsonb_build_object(
          'exceptionId',pwe.id,'provider',pwe.provider,'providerEventType',pwe.provider_event_type,
          'matchStatus',pwe.match_status,'safeReasonCode',pwe.match_reason_code,
          'providerRefundId',pwe.provider_refund_id,
          'createdAt',pwe.created_at,'firstResponseDueAt',pwe.first_response_due_at
        ),0
      FROM public.payment_webhook_events pwe
      WHERE (pwe.match_status IN ('unmatched','mismatched')
        OR (pwe.match_status='matched' AND pwe.match_reason_code='provider_refund_failed'))
        AND NOT (
          p_normalized_filters ? 'sourceType'
          OR p_normalized_filters ? 'buyerState'
          OR p_normalized_filters ? 'feeState'
          OR p_normalized_filters ? 'financialState'
          OR p_normalized_filters ? 'opsStatus'
        )
        AND (NOT p_normalized_filters ? 'provider' OR pwe.provider IN (
          SELECT jsonb_array_elements_text(p_normalized_filters->'provider')
        ))
        AND (NOT p_normalized_filters ? 'webhookMatchStatus' OR pwe.match_status IN (
          SELECT jsonb_array_elements_text(p_normalized_filters->'webhookMatchStatus')
        ))
        AND (NOT p_normalized_filters ? 'createdFrom' OR pwe.created_at>=
          (p_normalized_filters->>'createdFrom')::timestamptz)
        AND (NOT p_normalized_filters ? 'createdTo' OR pwe.created_at<=
          (p_normalized_filters->>'createdTo')::timestamptz)
      LIMIT 10001
    ), numbered AS MATERIALIZED (
      SELECT item_kind,item_id,safe_summary,
        (row_number() OVER(ORDER BY priority,captured_at DESC,item_kind,item_id)-1)::integer ordinal,
        count(*) OVER()::integer total
      FROM candidates
    ), assert_bound AS (
      SELECT CASE WHEN COALESCE(max(total),0)>10000
        THEN public.issue_1221_raise_query_too_broad() ELSE COALESCE(max(total),0) END n
      FROM numbered
    ), inserted_snapshot AS (
      INSERT INTO public.admin_source_refund_query_snapshots(
        id,admin_user_id,normalized_filters,normalized_filter_hash,page_size,item_count,
        created_at,expires_at
      )
      SELECT v_id,p_admin_user_id,p_normalized_filters,p_normalized_filter_hash,
        p_page_size,n,statement_timestamp(),statement_timestamp()+interval '15 minutes'
      FROM assert_bound RETURNING *
    ), inserted_items AS (
      INSERT INTO public.admin_source_refund_query_snapshot_items(
        snapshot_id,ordinal,item_kind,item_id,safe_summary
      ) SELECT v_id,ordinal,item_kind,item_id,safe_summary FROM numbered RETURNING 1
    )
    SELECT * INTO v_snapshot FROM inserted_snapshot;
  ELSE
    IF p_page_size IS NOT NULL THEN RAISE EXCEPTION 'invalid_page'; END IF;
    SELECT * INTO v_snapshot FROM public.admin_source_refund_query_snapshots
    WHERE id=p_snapshot_id FOR SHARE;
    IF NOT FOUND OR v_snapshot.expires_at<=statement_timestamp() THEN
      RAISE EXCEPTION 'snapshot_expired';
    END IF;
    IF v_snapshot.admin_user_id<>p_admin_user_id
       OR v_snapshot.normalized_filters<>p_normalized_filters
       OR v_snapshot.normalized_filter_hash<>p_normalized_filter_hash THEN
      RAISE EXCEPTION 'snapshot_binding_mismatch';
    END IF;
    IF p_next_ordinal<0 OR p_next_ordinal>v_snapshot.item_count
       OR p_next_ordinal%v_snapshot.page_size<>0 THEN
      RAISE EXCEPTION 'invalid_cursor';
    END IF;
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'ordinal',i.ordinal,'itemKind',i.item_kind,'itemId',i.item_id,'safeSummary',i.safe_summary
  ) ORDER BY i.ordinal),'[]'::jsonb) INTO v_items
  FROM public.admin_source_refund_query_snapshot_items i
  WHERE i.snapshot_id=v_snapshot.id AND i.ordinal>=p_next_ordinal
    AND i.ordinal<p_next_ordinal+v_snapshot.page_size;
  RETURN QUERY SELECT v_snapshot.id,v_snapshot.created_at,v_snapshot.expires_at,
    v_snapshot.item_count,v_snapshot.page_size,v_items;
END $function$;

CREATE OR REPLACE FUNCTION public.admin_get_source_refund_operation(p_refund_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_result jsonb;
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  SELECT jsonb_build_object(
    'summary',public.issue_1221_source_refund_summary(sr)||jsonb_build_object(
      'venue_name',(SELECT NULLIF(btrim(l.name),'') FROM public.venue_listings l WHERE l.id=sr.venue_id),
      'retryable',public.issue_5022_refund_retryable(sr),
      'sorted',sr.settled_elsewhere_at IS NOT NULL,
      'card_closed',sr.source_type='venue_menu_order' AND public.issue_5022_card_refunds_closed(sr.source_id),
      'fee_question',public.issue_5022_refund_fee_question(sr),
      'ops_note',sr.ops_note),
    'timeline',COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'eventType',e.event_type,'legType',e.leg_type,'fromState',e.from_state,
        'toState',e.to_state,'amountCents',e.amount_observed_cents,
        'providerEventType',e.provider_event_type,'safeReasonCode',e.safe_reason_code,
        'actorType',e.actor_type,'createdAt',e.created_at
      ) ORDER BY e.created_at,e.id)
      FROM public.source_refund_events e WHERE e.refund_id=sr.id
    ),'[]'::jsonb),
    'allocations',COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'allocationType',a.allocation_type,'amountCents',a.amount_cents,
        'currency',a.currency,'state',a.state,'payoutReleaseId',a.payout_release_id,
        'payoutLedgerAdjustmentId',a.payout_ledger_adjustment_id
      ) ORDER BY a.allocation_type)
      FROM public.source_refund_ledger_allocations a WHERE a.refund_id=sr.id
    ),'[]'::jsonb),
    'attentionDeliveries',COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'generation',delivery.attention_generation,
        'deliveryId',delivery.id,
        'channel',delivery.channel,
        'status',delivery.status,
        'attempts',delivery.attempts,
        'nextAttemptAt',delivery.next_attempt_at,
        'lastSafeCode',delivery.last_safe_code,
        'contactRevision',delivery.recipient_revision,
        'emailConfigured',EXISTS(
          SELECT 1 FROM public.source_refund_notification_deliveries email_delivery
          WHERE email_delivery.refund_id=sr.id
            AND email_delivery.attention_generation=sr.attention_generation
            AND email_delivery.channel='email'
        ),
        'smsConfigured',EXISTS(
          SELECT 1 FROM public.source_refund_notification_deliveries sms_delivery
          WHERE sms_delivery.refund_id=sr.id
            AND sms_delivery.attention_generation=sr.attention_generation
            AND sms_delivery.channel='sms'
        ),
        'createdAt',delivery.created_at,
        'updatedAt',delivery.updated_at
      ) ORDER BY delivery.created_at,delivery.id)
      FROM public.source_refund_notification_deliveries delivery
      WHERE delivery.refund_id=sr.id
    ),'[]'::jsonb)
  ) INTO v_result FROM public.source_refunds sr WHERE sr.id=p_refund_id;
  IF v_result IS NULL THEN RAISE EXCEPTION 'refund_not_found'; END IF;
  RETURN v_result;
END $function$;
