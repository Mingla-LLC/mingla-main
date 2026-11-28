-- Issue #3645 (18 Nov payments audit, item 5): a source refund that reached
-- failed_terminal ("needs support review") stays stopped.
--
-- Before this, nothing stopped it. claim_source_refund_operations hands out
-- every row whose financial_state is not 'reconciled', and the provider-event
-- recorder never moves next_retry_at, so a failed_terminal row was claimed on
-- the next 5-minute tick. The runner then failed at ensure_source_refund_attempt
-- ('attempt_not_allowed' for a failed_terminal leg), and
-- schedule_source_refund_retry recomputed financial_state with its trailing
-- ELSE 'pending' and overwrote last_error_code. That repeated forever, reopened
-- the obligation, and (claims are ORDER BY requested_at LIMIT 25) 25 such rows
-- would starve every newer refund. It already happened to a Stripe refund that
-- came back failed or canceled; the #3645 runner change stops a Paystack
-- refund the same way, so this lands first.
--
-- 1. Both claims skip a row with a failed_terminal leg. Admin's retry_terminal
--    moves those legs back to 'queued', so a person can still re-queue one.
-- 2. schedule_source_refund_retry leaves a row with a failed_terminal leg
--    exactly as it is.
-- 3. An index for the runner's retry-history read (refund, event type, time).
-- 4. issue_3645_flag_source_refund_stopped: the runner calls it before it
--    records a stop. It marks the refund for ops review, and it is also the
--    runner's proof that this migration is applied: edge functions deploy on
--    merge but migrations are applied by hand, and a stop recorded under the
--    OLD claim and retry functions would be reopened on the next tick (the
--    same readiness pattern as planV2SchemaAvailable). No function, no stop.
-- 5. Rows the old loop already reopened (a failed_terminal leg with
--    financial_state flipped back to 'pending') are put back to
--    failed_terminal and marked for review. 1 and 2 already stop them looping;
--    this keeps them visible, since Admin and the brand card read
--    financial_state. Nothing else on those rows moves.
-- 6. record_source_refund_provider_event: when a refund that was stopped is
--    retried by a person and then succeeds, the ticket session or RSVP
--    contribution it reverses now reads paid_reversed. Before, its success
--    branch matched only 'paid_reversal_pending', so the subject kept reading
--    failed_terminal after the money had gone back.
-- 7. admin_request_source_refund_action: Admin's Retry refund (retry_terminal)
--    clears the refund's provider_refund_id when it re-queues the buyer leg.
--    The failed refund stays on its own attempt row. Before, the new attempt's
--    refund could never replace it (the recorder keeps the first id), so a
--    bank-details recovery on the new refund would have read the old one.

-- 1a. Restated from 20270411002079_issue_2079_paystack_late_refund_identity.sql
--     (the latest definition). The ONLY change is the failed_terminal line.
CREATE OR REPLACE FUNCTION public.claim_source_refund_operations(
  p_worker_id text,p_limit integer,p_now timestamptz
) RETURNS SETOF public.source_refunds
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF char_length(COALESCE(p_worker_id,''))<3 OR p_limit<1 OR p_limit>25 THEN
    RAISE EXCEPTION 'invalid_claim';
  END IF;
  RETURN QUERY
  WITH candidates AS (
    SELECT id FROM public.source_refunds
    WHERE financial_state <> 'reconciled'
      AND buyer_state <> 'failed_terminal' AND fee_state <> 'failed_terminal'
      AND NOT (
        source_type='ticket_checkout_session'
        AND refund_kind='late_payment_no_value'
        AND (buyer_state='needs_attention' OR financial_state='needs_attention'
          OR (provider='paystack' AND paystack_transaction_id IS NULL)
          OR (provider='stripe' AND stripe_charge_id IS NULL))
      )
      AND (lease_owner IS NULL OR leased_at < p_now-interval '10 minutes')
      AND (next_retry_at IS NULL OR next_retry_at<=p_now)
    ORDER BY requested_at,id FOR UPDATE SKIP LOCKED LIMIT p_limit
  )
  UPDATE public.source_refunds sr SET lease_owner=p_worker_id,leased_at=p_now,updated_at=p_now
  FROM candidates c WHERE sr.id=c.id RETURNING sr.*;
END $$;
REVOKE ALL ON FUNCTION public.claim_source_refund_operations(text,integer,timestamptz)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_source_refund_operations(text,integer,timestamptz)
  TO service_role;

-- 1b. Restated from 20270710003391_issue_3391_venue_staff_cancel_refund.sql
--     (the latest definition). The ONLY change is the failed_terminal line.
CREATE OR REPLACE FUNCTION public.issue_3391_claim_source_refund_operation(
  p_refund_id uuid,
  p_worker_id text,
  p_now timestamptz DEFAULT now()
) RETURNS SETOF public.source_refunds
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  IF char_length(COALESCE(p_worker_id, '')) < 3 OR p_refund_id IS NULL THEN
    RAISE EXCEPTION 'invalid_claim';
  END IF;
  RETURN QUERY
  UPDATE public.source_refunds sr
     SET lease_owner = p_worker_id, leased_at = p_now, updated_at = p_now
   WHERE sr.id = p_refund_id
     AND sr.financial_state <> 'reconciled'
     AND sr.buyer_state <> 'failed_terminal' AND sr.fee_state <> 'failed_terminal'
     AND (sr.lease_owner IS NULL OR sr.leased_at < p_now - interval '10 minutes')
     AND (sr.next_retry_at IS NULL OR sr.next_retry_at <= p_now)
  RETURNING sr.*;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_3391_claim_source_refund_operation(uuid, text, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3391_claim_source_refund_operation(uuid, text, timestamptz)
  TO service_role;

-- 2. Restated from 20270131001221_issue_1221_source_refund_control_plane.sql
--    (the only definition). The ONLY change is the failed_terminal early
--    return: the lease is released and nothing else on the row moves.
CREATE OR REPLACE FUNCTION public.schedule_source_refund_retry(
  p_refund_id uuid,p_safe_reason_code text,p_now timestamptz DEFAULT now()
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v public.source_refunds%ROWTYPE; v_attempts integer;
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF p_safe_reason_code IS NULL OR p_safe_reason_code !~ '^[a-z0-9_]{3,80}$' THEN
    RAISE EXCEPTION 'invalid_reason_code';
  END IF;
  SELECT * INTO v FROM public.source_refunds WHERE id=p_refund_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'refund_not_found'; END IF;
  IF v.buyer_state='failed_terminal' OR v.fee_state='failed_terminal' THEN
    UPDATE public.source_refunds SET lease_owner=NULL,leased_at=NULL
    WHERE id=v.id RETURNING * INTO v;
    RETURN public.issue_1221_source_refund_summary(v);
  END IF;
  SELECT count(*)::integer INTO v_attempts
  FROM public.source_refund_attempts WHERE refund_id=v.id;
  UPDATE public.source_refunds SET
    buyer_state=CASE WHEN buyer_state IN ('queued','provider_pending')
      THEN 'failed_retryable' ELSE buyer_state END,
    fee_state=CASE WHEN fee_state IN ('queued','provider_pending')
      THEN 'failed_retryable' ELSE fee_state END,
    financial_state=CASE
      WHEN buyer_state='processed' AND fee_state IN ('processed','not_required') THEN 'reconciled'
      ELSE 'pending' END,
    last_error_code=p_safe_reason_code,
    next_retry_at=p_now+make_interval(secs=>least(3600,30*(2^least(v_attempts,7))::integer)),
    lease_owner=NULL,leased_at=NULL,updated_at=p_now
  WHERE id=v.id RETURNING * INTO v;
  INSERT INTO public.source_refund_events(
    refund_id,event_key,event_type,to_state,actor_type,safe_reason_code
  ) VALUES(
    v.id,'retry-scheduled:'||v.id||':'||extract(epoch from p_now)::bigint,
    'retry_scheduled','failed_retryable','system',p_safe_reason_code
  ) ON CONFLICT(event_key) DO NOTHING;
  RETURN public.issue_1221_source_refund_summary(v);
END $$;
REVOKE ALL ON FUNCTION public.schedule_source_refund_retry(uuid,text,timestamptz)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.schedule_source_refund_retry(uuid,text,timestamptz)
  TO service_role;

-- 3. The runner's retry-history read: one refund's retry_scheduled events
--    since its attempt began.
CREATE INDEX IF NOT EXISTS source_refund_events_issue_3645_retry_history_idx
  ON public.source_refund_events (refund_id, event_type, created_at);

-- 4. New. service_role only.
CREATE OR REPLACE FUNCTION public.issue_3645_flag_source_refund_stopped(
  p_refund_id uuid,p_safe_reason_code text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF p_safe_reason_code IS NULL OR p_safe_reason_code !~ '^[a-z0-9_]{3,80}$' THEN
    RAISE EXCEPTION 'invalid_reason_code';
  END IF;
  UPDATE public.source_refunds SET
    ops_status=CASE WHEN ops_status='escalated' THEN ops_status ELSE 'needs_review' END,
    updated_at=now()
  WHERE id=p_refund_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'refund_not_found'; END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.issue_3645_flag_source_refund_stopped(uuid,text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3645_flag_source_refund_stopped(uuid,text)
  TO service_role;

-- 5. The repair, narrow by construction: only rows with a failed_terminal leg
--    whose financial_state the old loop reopened. A function so the pg test
--    can prove it; run once here. Owner only (no grant).
CREATE OR REPLACE FUNCTION public.issue_3645_repair_reopened_terminal_source_refunds()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_count integer;
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  UPDATE public.source_refunds SET
    financial_state='failed_terminal',
    ops_status=CASE WHEN ops_status='escalated' THEN ops_status ELSE 'needs_review' END,
    lease_owner=NULL,leased_at=NULL,updated_at=now()
  WHERE (buyer_state='failed_terminal' OR fee_state='failed_terminal')
    AND financial_state='pending';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;
REVOKE ALL ON FUNCTION public.issue_3645_repair_reopened_terminal_source_refunds()
  FROM PUBLIC,anon,authenticated,service_role;
SELECT public.issue_3645_repair_reopened_terminal_source_refunds();

-- 6. Restated from 20270403001930_issue_1930_checkout_current_truth.sql (the
--    latest definition; the base it wraps is unchanged). The ONLY change is
--    that the two `processed` branches also match a subject left at
--    failed_terminal (ticket attempt: terminal_failed).
CREATE OR REPLACE FUNCTION public.record_source_refund_provider_event(
  p_refund_id uuid,p_leg_type text,p_attempt_no integer,p_event_key text,
  p_provider_event_type text,p_provider_event_id text,p_next_state text,
  p_amount_observed_cents integer,p_provider_operation_id text DEFAULT NULL,
  p_safe_reason_code text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_refund public.source_refunds%ROWTYPE; v_result jsonb;
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  SELECT * INTO v_refund FROM public.source_refunds WHERE id=p_refund_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'refund_not_found'; END IF;
  v_result:=public.issue_1930_record_source_refund_provider_event_base(
    p_refund_id,p_leg_type,p_attempt_no,p_event_key,p_provider_event_type,
    p_provider_event_id,p_next_state,p_amount_observed_cents,
    p_provider_operation_id,p_safe_reason_code);
  IF v_refund.source_type='ticket_checkout_session'
     AND p_leg_type='buyer_refund' AND p_next_state='processed' THEN
    UPDATE public.ticket_checkout_sessions SET reversal_state='paid_reversed',
      reversed_at=COALESCE(reversed_at,now()),updated_at=now()
    WHERE id=v_refund.subject_id AND reversal_state IN ('paid_reversal_pending','failed_terminal')
      AND order_id IS NULL;
    UPDATE public.ticket_checkout_provider_attempts SET state='paid_reversed',
      reversed_at=COALESCE(reversed_at,now()),updated_at=now()
    WHERE checkout_session_id=v_refund.subject_id AND state IN ('paid_reversal_pending','terminal_failed');
  ELSIF v_refund.source_type='ticket_checkout_session'
     AND p_leg_type='buyer_refund' AND p_next_state='failed_terminal' THEN
    UPDATE public.ticket_checkout_sessions SET reversal_state='failed_terminal',updated_at=now()
    WHERE id=v_refund.subject_id AND order_id IS NULL;
    UPDATE public.ticket_checkout_provider_attempts SET state='terminal_failed',updated_at=now()
    WHERE checkout_session_id=v_refund.subject_id AND state='paid_reversal_pending';
  ELSIF v_refund.source_type='rsvp_contribution'
     AND p_leg_type='buyer_refund' AND p_next_state='processed' THEN
    UPDATE public.event_rsvp_contributions SET reversal_state='paid_reversed',
      provider_attempt_state='paid_reversed',updated_at=now()
    WHERE id=v_refund.subject_id AND reversal_state IN ('paid_reversal_pending','failed_terminal');
  ELSIF v_refund.source_type='rsvp_contribution'
     AND p_leg_type='buyer_refund' AND p_next_state='failed_terminal' THEN
    UPDATE public.event_rsvp_contributions SET reversal_state='failed_terminal',
      provider_attempt_state='terminal_failed',updated_at=now()
    WHERE id=v_refund.subject_id;
  END IF;
  RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION public.record_source_refund_provider_event(
  uuid,text,integer,text,text,text,text,integer,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_source_refund_provider_event(
  uuid,text,integer,text,text,text,text,integer,text,text) TO service_role;

-- 7. Restated from 20270131001221_issue_1221_source_refund_control_plane.sql
--    (the only definition; its grants are unchanged by CREATE OR REPLACE). The
--    ONLY change is the provider_refund_id line in the retry_terminal branch.
CREATE OR REPLACE FUNCTION public.admin_request_source_refund_action(
  p_refund_id uuid,p_action text,p_reason text,p_actor_user_id uuid,p_actor_email text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v public.source_refunds%ROWTYPE; v_before jsonb; v_after jsonb;
BEGIN
  IF current_user NOT IN ('postgres','service_role') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF p_action NOT IN ('reconcile_provider','retry_terminal','escalate','resolve_ops') THEN
    RAISE EXCEPTION 'invalid_action';
  END IF;
  IF char_length(btrim(COALESCE(p_reason,''))) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'reason_required';
  END IF;
  SELECT * INTO v FROM public.source_refunds WHERE id=p_refund_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'refund_not_found'; END IF;
  v_before := public.issue_1221_source_refund_summary(v);
  IF p_action='retry_terminal' THEN
    IF v.buyer_state<>'failed_terminal' AND v.fee_state<>'failed_terminal' THEN
      RAISE EXCEPTION 'retry_not_allowed';
    END IF;
    UPDATE public.source_refunds SET
      active_buyer_attempt_no=active_buyer_attempt_no+
        CASE WHEN buyer_state='failed_terminal' THEN 1 ELSE 0 END,
      active_fee_attempt_no=active_fee_attempt_no+
        CASE WHEN fee_state='failed_terminal' THEN 1 ELSE 0 END,
      provider_refund_id=CASE WHEN buyer_state='failed_terminal' THEN NULL ELSE provider_refund_id END,
      buyer_state=CASE WHEN buyer_state='failed_terminal' THEN 'queued' ELSE buyer_state END,
      fee_state=CASE WHEN fee_state='failed_terminal' THEN 'queued' ELSE fee_state END,
      financial_state='pending',next_retry_at=now(),ops_note=p_reason,updated_at=now()
    WHERE id=v.id RETURNING * INTO v;
  ELSIF p_action='reconcile_provider' THEN
    UPDATE public.source_refunds SET next_retry_at=now(),ops_note=p_reason,updated_at=now()
    WHERE id=v.id RETURNING * INTO v;
  ELSIF p_action='escalate' THEN
    UPDATE public.source_refunds SET ops_status='escalated',ops_note=p_reason,updated_at=now()
    WHERE id=v.id RETURNING * INTO v;
  ELSE
    UPDATE public.source_refunds SET ops_status='resolved',ops_note=p_reason,updated_at=now()
    WHERE id=v.id RETURNING * INTO v;
  END IF;
  v_after := public.issue_1221_source_refund_summary(v);
  PERFORM public.admin_write_audit(
    'source_refund.'||p_action,'source_refund',v.id::text,p_reason,
    jsonb_build_object('before',v_before,'after',v_after),true,p_actor_email,p_actor_user_id
  );
  RETURN v_after;
END $$;
